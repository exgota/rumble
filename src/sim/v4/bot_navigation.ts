/**
 * Bot navigation graph and path search.
 *
 * Built once per city layout from the voxel field alone, so it works on any city: a grid of columns
 * over the play area, each scanned for standable levels (street, interior floor, roof). Edges:
 * - walk: chest and head rays clear and support under the line;
 * - drop: a fall of at most 6.5 m;
 * - grapple: an anchor ray from the lower node lands near the higher node (Quake III TFL_GRAPPLEHOOK);
 * - breach: a thin destructible wall (or two) is all that separates two nodes. A rocket, cutter or
 *   C4 opens it, and the bot then walks through. These are the shortcuts that let a bot cut through
 *   a building to flank a camper, escape a pinch or beat an opponent to the roof.
 *
 * At most 600 nodes, deterministic, cached by layout. Search is A* with Killzone 2's exposure cost
 * (length x (1 + exposure^3 x 4)), amortised over at most 64 node expansions per tick.
 */
import { SF_WORLD_BOUNDS, VOXEL_SIZE_M, type Vec3 } from '../../shared/v4_protocol.ts';
import { APEX_TUNING } from './apex_movement.ts';
import type { StateHasher } from './deterministic_random.ts';
import { isBayWater, type CityLayout } from './terrain.ts';
import { GRID_DIM_Y, voxelIndexX, voxelIndexY, voxelIndexZ, voxelMinY, type StructureSource, type VoxelField } from './voxel_field.ts';

export const NAV_TUNING = {
  maxNodes: 600,
  minSpacingM: 3.6,
  /** Ground columns aimed for before roofs are added. */
  targetColumns: 470,
  clearanceCells: 9,
  scanHeightM: 45,
  maxWalkRiseM: 1.2,
  maxDropM: 6.5,
  grappleRadiusColumns: 3,
  grappleMaxHorizontalM: 22,
  /** Taller climbs chain two ropes; the graph only stores what one rope plus a re-fire reaches. */
  grappleMaxRiseM: 15,
  grapplesPerRoof: 4,
  /** A breachable separation: at most this much solid along the chest line, in at most two walls. */
  breachMaxSolidM: 1.3,
  breachMaxWalls: 2,
  breachPenalty: 9,
  grappleCostScale: 0.7,
  grapplePenalty: 3,
  expansionsPerTick: 64,
  exposureNodesPerTick: 8,
  exposureRangeM: 70,
} as const;

export type NavNodeKind = 'ground' | 'interior' | 'roof';
export type NavEdgeKind = 'walk' | 'drop' | 'grapple' | 'breach';
const NODE_KINDS: readonly NavNodeKind[] = ['ground', 'interior', 'roof'];
export const EDGE_KINDS: readonly NavEdgeKind[] = ['walk', 'drop', 'grapple', 'breach'];
export const EDGE_WALK = 0,
  EDGE_DROP = 1,
  EDGE_GRAPPLE = 2,
  EDGE_BREACH = 3;

export interface NavGraph {
  readonly key: string;
  readonly count: number;
  readonly spacing: number;
  /** Feet position of each node. */
  readonly position: Float32Array;
  readonly kind: Uint8Array;
  /** Height above the terrain under the node. */
  readonly elevation: Float32Array;
  /** CSR adjacency: edges of node n are edgeStart[n] .. edgeStart[n + 1] - 1. */
  readonly edgeStart: Int32Array;
  readonly edgeFrom: Int32Array;
  readonly edgeTo: Int32Array;
  readonly edgeKind: Uint8Array;
  readonly edgeLength: Float32Array;
  /** Grapple anchor, or the near face of the wall a breach edge goes through. */
  readonly edgePoint: Float32Array;
  readonly breachEdges: Int32Array;
  readonly perches: Int32Array;
  /** Connected component over walk, drop and grapple edges (as if two-way); breach edges excluded. */
  readonly component: Int32Array;
  readonly bounds: { minX: number; minZ: number; columnsX: number; columnsZ: number };
  /** Node ids per 8 m cell, for nearest-node queries. */
  readonly cells: Map<number, number[]>;
  readonly buildMs: number;
}

export interface NavBuildWorld {
  readonly field: VoxelField;
  readonly generator: StructureSource;
  readonly layout: CityLayout;
  groundHeightAt(x: number, z: number): number;
}

const CELL_M = 8;
const cellKey = (x: number, z: number) => (Math.floor(x / CELL_M) + 512) * 4096 + (Math.floor(z / CELL_M) + 512);
const cache = new Map<string, NavGraph>();

function layoutKey(world: NavBuildWorld) {
  const layout = world.layout;
  const parts: (string | number)[] = [world.generator.members.length];
  for (const b of layout.buildings) parts.push(b.kind, b.minX, b.maxX, b.minZ, b.maxZ, b.stories, b.baseY);
  for (const team of layout.teamSpawns) for (const spawn of team) parts.push(...spawn.position.map((v) => Math.round(v * 10)));
  for (const route of layout.trafficRoutes) parts.push(route.points.length, ...(route.points[0] ?? []));
  if (layout.cableRoute) parts.push(layout.cableRoute.points.length);
  return parts.join(',');
}

/** The play area: everything the layout places, padded, inside the voxel world. */
function playBounds(layout: CityLayout) {
  let minX = Infinity,
    maxX = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
  const add = (x: number, z: number) => {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  };
  for (const team of layout.teamSpawns) for (const spawn of team) add(spawn.position[0], spawn.position[2]);
  add(layout.soloSpawn.position[0], layout.soloSpawn.position[2]);
  for (const route of layout.trafficRoutes) for (const point of route.points) add(point[0], point[1]);
  if (layout.cableRoute) for (const point of layout.cableRoute.points) add(point[0], point[1]);
  for (const spawn of layout.dummySpawns) add(spawn[0], spawn[2]);
  for (const building of layout.buildings) if (building.kind !== 'retaining_wall') {
    add(building.minX, building.minZ);
    add(building.maxX, building.maxZ);
  }
  const pad = 6;
  return {
    minX: Math.max(SF_WORLD_BOUNDS.minX + 1, minX - pad),
    maxX: Math.min(SF_WORLD_BOUNDS.maxX - 1, maxX + pad),
    minZ: Math.max(SF_WORLD_BOUNDS.minZ + 1, minZ - pad),
    maxZ: Math.min(SF_WORLD_BOUNDS.maxZ - 1, maxZ + pad),
  };
}

interface Level {
  y: number;
  covered: boolean;
}

class GraphBuilder {
  readonly nodes: { x: number; y: number; z: number; kind: number; elevation: number; column: number }[] = [];
  readonly columnNodes = new Map<number, number[]>();
  readonly edges: { from: number; to: number; kind: number; length: number; point: Vec3 }[] = [];
  private readonly scratchDir: Vec3 = [0, 0, 0];

  constructor(private readonly world: NavBuildWorld) {}

  private solid(ix: number, iy: number, iz: number) {
    return this.world.field.isSolidVoxel(ix, iy, iz);
  }

  /** Standable levels in the column at (x, z): lowest first. */
  levels(x: number, z: number): Level[] {
    const ground = this.world.groundHeightAt(x, z);
    const ix = voxelIndexX(x),
      iz = voxelIndexZ(z);
    const start = Math.max(0, voxelIndexY(ground + 0.1));
    const top = Math.min(GRID_DIM_Y - 1, start + Math.round(NAV_TUNING.scanHeightM / VOXEL_SIZE_M));
    const need = NAV_TUNING.clearanceCells;
    const levels: Level[] = [];
    let supported = true,
      run = 0,
      runStart = start;
    for (let iy = start; iy <= top; iy++) {
      if (this.solid(ix, iy, iz)) {
        supported = true;
        run = 0;
        runStart = iy + 1;
        continue;
      }
      run++;
      if (supported && run === need) {
        levels.push({ y: voxelMinY(runStart), covered: false });
        supported = false;
      }
    }
    // Covered: anything solid within 8 m overhead of the level.
    for (let index = 0; index < levels.length; index++) {
      const base = voxelIndexY(levels[index].y) + need;
      const roofLimit = Math.min(top, base + 40);
      for (let iy = base; iy <= roofLimit; iy++)
        if (this.solid(ix, iy, iz)) {
          levels[index].covered = true;
          break;
        }
    }
    return levels;
  }

  /** The body (0.6 m square, 1.8 m tall) fits standing at this spot. */
  fits(x: number, y: number, z: number) {
    const iy0 = voxelIndexY(y + 0.05);
    for (const dx of [-0.25, 0, 0.25])
      for (const dz of [-0.25, 0, 0.25]) {
        const ix = voxelIndexX(x + dx),
          iz = voxelIndexZ(z + dz);
        for (let iy = iy0; iy < iy0 + NAV_TUNING.clearanceCells; iy++) if (this.solid(ix, iy, iz)) return false;
      }
    return true;
  }

  sample(bounds: ReturnType<typeof playBounds>, spacing: number) {
    const columnsX = Math.max(1, Math.floor((bounds.maxX - bounds.minX) / spacing));
    const columnsZ = Math.max(1, Math.floor((bounds.maxZ - bounds.minZ) / spacing));
    const third = spacing / 3;
    const offsets: [number, number][] = [
      [0, 0],
      [third, 0],
      [-third, 0],
      [0, third],
      [0, -third],
      [third, third],
      [-third, -third],
      [third, -third],
      [-third, third],
    ];
    const roofs: { x: number; y: number; z: number; elevation: number; column: number }[] = [];
    for (let cz = 0; cz < columnsZ; cz++) {
      for (let cx = 0; cx < columnsX; cx++) {
        const column = cx + cz * columnsX;
        const baseX = bounds.minX + (cx + 0.5) * spacing,
          baseZ = bounds.minZ + (cz + 0.5) * spacing;
        let placed = false;
        for (const [ox, oz] of offsets) {
          const x = baseX + ox,
            z = baseZ + oz;
          if (isBayWater(x, z)) continue;
          const levels = this.levels(x, z).filter((level) => this.fits(x, level.y, z));
          if (levels.length === 0) continue;
          const ground = this.world.groundHeightAt(x, z);
          const low = levels[0];
          this.addNode(x, low.y, z, low.covered ? 1 : 0, low.y - ground, column);
          const high = levels[levels.length - 1];
          if (levels.length > 1 && !high.covered && high.y > low.y + 2.5) roofs.push({ x, y: high.y, z, elevation: high.y - ground, column });
          placed = true;
          break;
        }
        if (!placed) {
          // A column fully inside solid mass (a pier deck, a roof with no street) may still hold a roof.
          const x = baseX,
            z = baseZ;
          if (isBayWater(x, z)) continue;
          const levels = this.levels(x, z).filter((level) => this.fits(x, level.y, z) && !level.covered);
          const high = levels[levels.length - 1];
          if (high) roofs.push({ x, y: high.y, z, elevation: high.y - this.world.groundHeightAt(x, z), column });
        }
      }
    }
    // Roofs fill whatever room is left, evenly thinned and in a fixed order.
    const room = NAV_TUNING.maxNodes - this.nodes.length;
    const stride = roofs.length > room ? roofs.length / Math.max(1, room) : 1;
    for (let index = 0, taken = 0; taken < room && Math.floor(index) < roofs.length; index += stride, taken++) {
      const roof = roofs[Math.floor(index)];
      this.addNode(roof.x, roof.y, roof.z, 2, roof.elevation, roof.column);
    }
    return { columnsX, columnsZ };
  }

  private addNode(x: number, y: number, z: number, kind: number, elevation: number, column: number) {
    if (this.nodes.length >= NAV_TUNING.maxNodes) return;
    const id = this.nodes.length;
    this.nodes.push({ x, y, z, kind, elevation, column });
    const list = this.columnNodes.get(column) ?? [];
    list.push(id);
    this.columnNodes.set(column, list);
  }

  rayClear(from: Vec3, to: Vec3) {
    const dx = to[0] - from[0],
      dy = to[1] - from[1],
      dz = to[2] - from[2];
    const distance = Math.hypot(dx, dy, dz);
    if (distance < 0.05) return true;
    const dir = this.scratchDir;
    dir[0] = dx / distance;
    dir[1] = dy / distance;
    dir[2] = dz / distance;
    return this.world.field.raycast(from, dir, distance) === null;
  }

  /** A body-wide corridor: rays at knee, chest and head, and chest rays 0.25 m to either side. */
  private bodyClear(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) {
    const dx = b.x - a.x,
      dz = b.z - a.z;
    const flat = Math.max(0.01, Math.hypot(dx, dz));
    const sx = (-dz / flat) * 0.25,
      sz = (dx / flat) * 0.25;
    return (
      this.rayClear([a.x, a.y + 1, a.z], [b.x, b.y + 1, b.z]) &&
      this.rayClear([a.x, a.y + 1.6, a.z], [b.x, b.y + 1.6, b.z]) &&
      this.rayClear([a.x, a.y + 0.6, a.z], [b.x, b.y + 0.6, b.z]) &&
      this.rayClear([a.x + sx, a.y + 1, a.z + sz], [b.x + sx, b.y + 1, b.z + sz]) &&
      this.rayClear([a.x - sx, a.y + 1, a.z - sz], [b.x - sx, b.y + 1, b.z - sz])
    );
  }

  /** Something to stand on along the way: terrain or voxels within 1.4 m under the line. */
  private supported(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) {
    for (const t of [0.25, 0.5, 0.75]) {
      const x = a.x + (b.x - a.x) * t,
        z = a.z + (b.z - a.z) * t,
        y = a.y + (b.y - a.y) * t;
      const ground = this.world.groundHeightAt(x, z);
      if (ground <= y + 0.6 && ground >= y - 1.4) continue;
      const ix = voxelIndexX(x),
        iz = voxelIndexZ(z);
      let found = false;
      for (let iy = voxelIndexY(y + 0.4); iy >= voxelIndexY(y - 1.4); iy--)
        if (this.solid(ix, iy, iz)) {
          found = true;
          break;
        }
      if (!found) return false;
    }
    return true;
  }

  private addEdge(from: number, to: number, kind: number, length: number, point: Vec3) {
    this.edges.push({ from, to, kind, length, point });
  }

  /** Walk the chest line from a to b through solid voxels: total solid, wall count, all destructible? */
  private probeWall(a: Vec3, b: Vec3) {
    const generator = this.world.generator;
    const dx = b[0] - a[0],
      dy = b[1] - a[1],
      dz = b[2] - a[2];
    const distance = Math.hypot(dx, dy, dz);
    const steps = Math.ceil(distance / 0.1);
    let solidM = 0,
      walls = 0,
      inside = false,
      entry: Vec3 | null = null,
      exit: Vec3 | null = null;
    for (let step = 1; step < steps; step++) {
      const t = step / steps;
      const x = a[0] + dx * t,
        y = a[1] + dy * t,
        z = a[2] + dz * t;
      const ix = voxelIndexX(x),
        iy = voxelIndexY(y),
        iz = voxelIndexZ(z);
      if (this.solid(ix, iy, iz)) {
        const member = generator.memberAt(ix, iy, iz);
        if (member < 0 || generator.members[member]?.indestructible) return null;
        solidM += distance / steps;
        if (!inside) {
          walls++;
          inside = true;
          entry ??= [a[0] + dx * (t - 1 / steps), y, a[2] + dz * (t - 1 / steps)];
        }
        exit = [x, y, z];
      } else inside = false;
      if (solidM > NAV_TUNING.breachMaxSolidM || walls > NAV_TUNING.breachMaxWalls) return null;
    }
    if (!entry || !exit) return null;
    return { entry, exit, solidM, walls };
  }

  connect(columnsX: number, columnsZ: number) {
    const nodes = this.nodes;
    const neighborsOf = (column: number, radius: number) => {
      const cx = column % columnsX,
        cz = Math.floor(column / columnsX);
      const result: number[] = [];
      for (let dz = -radius; dz <= radius; dz++)
        for (let dx = -radius; dx <= radius; dx++) {
          const x = cx + dx,
            z = cz + dz;
          if (x < 0 || z < 0 || x >= columnsX || z >= columnsZ) continue;
          const list = this.columnNodes.get(x + z * columnsX);
          if (list) result.push(...list);
        }
      return result;
    };
    const chest = (n: { x: number; y: number; z: number }, h = 1.0): Vec3 => [n.x, n.y + h, n.z];
    for (let a = 0; a < nodes.length; a++) {
      const A = nodes[a];
      for (const b of neighborsOf(A.column, 1)) {
        if (b === a) continue;
        const B = nodes[b];
        const horizontal = Math.hypot(B.x - A.x, B.z - A.z);
        if (horizontal < 0.5) continue;
        const rise = B.y - A.y;
        const length = Math.hypot(horizontal, rise);
        if (Math.abs(rise) <= Math.max(NAV_TUNING.maxWalkRiseM, horizontal * 0.3)) {
          const clear = this.bodyClear(A, B);
          if (clear && this.supported(A, B)) {
            this.addEdge(a, b, EDGE_WALK, length, [B.x, B.y, B.z]);
            continue;
          }
          if (!clear && b > a) {
            const wall = this.probeWall(chest(A), chest(B));
            const head = wall && this.probeWall(chest(A, 1.6), chest(B, 1.6));
            if (wall && (head || this.rayClear(chest(A, 1.6), chest(B, 1.6)))) {
              this.addEdge(a, b, EDGE_BREACH, length, wall.entry);
              this.addEdge(b, a, EDGE_BREACH, length, wall.exit);
            }
          }
        } else if (-rise > NAV_TUNING.maxWalkRiseM && -rise <= NAV_TUNING.maxDropM) {
          // Off the edge, then down.
          const over: Vec3 = [B.x, A.y + 1.0, B.z];
          if (this.rayClear(chest(A), over) && this.rayClear(over, chest(B))) this.addEdge(a, b, EDGE_DROP, length, [B.x, B.y, B.z]);
        }
      }
    }
    // Grapple edges up to elevated nodes.
    for (let b = 0; b < nodes.length; b++) {
      const B = nodes[b];
      if (B.elevation < 2.5) continue;
      const options: { a: number; length: number; anchor: Vec3 }[] = [];
      for (const a of neighborsOf(B.column, NAV_TUNING.grappleRadiusColumns)) {
        const A = nodes[a];
        const rise = B.y - A.y;
        const horizontal = Math.hypot(B.x - A.x, B.z - A.z);
        if (rise < 2 || rise > NAV_TUNING.grappleMaxRiseM || horizontal > NAV_TUNING.grappleMaxHorizontalM) continue;
        const length = Math.hypot(horizontal, rise);
        if (length > APEX_TUNING.grappleRange - 3) continue;
        const eye: Vec3 = [A.x, A.y + 1.62, A.z];
        const pull = Math.min(0.8, horizontal * 0.5) / Math.max(0.1, horizontal);
        // The rope must catch within reach of the top so the bot can mantle over: try a few heights
        // across the edge and keep the highest hit that is still on this roof.
        let anchor: Vec3 | null = null;
        for (const lift of [0.7, 0.4, 0.15, -0.15, -0.45]) {
          const target: Vec3 = [B.x + (A.x - B.x) * pull, B.y + lift, B.z + (A.z - B.z) * pull];
          const dx = target[0] - eye[0],
            dy = target[1] - eye[1],
            dz = target[2] - eye[2];
          const span = Math.hypot(dx, dy, dz);
          const hit = this.world.field.raycast(eye, [dx / span, dy / span, dz / span], span + 1.5);
          if (!hit || hit.distance < APEX_TUNING.grappleMinAnchorDistance) continue;
          if (hit.point[1] < B.y - 0.9 || hit.point[1] > B.y + 0.35) continue;
          if (Math.hypot(hit.point[0] - B.x, hit.point[2] - B.z) > this.spacingHint * 1.3) continue;
          if (!anchor || hit.point[1] > anchor[1]) anchor = hit.point;
        }
        if (!anchor) continue;
        options.push({ a, length, anchor });
      }
      options.sort((p, q) => p.length - q.length || p.a - q.a);
      for (const option of options.slice(0, NAV_TUNING.grapplesPerRoof)) this.addEdge(option.a, b, EDGE_GRAPPLE, option.length, option.anchor);
    }
  }

  spacingHint = 6;
}

export function buildNavGraph(world: NavBuildWorld): NavGraph {
  const key = layoutKey(world);
  const cached = cache.get(key);
  if (cached) return cached;
  const started = typeof performance !== 'undefined' ? performance.now() : 0;
  const bounds = playBounds(world.layout);
  const area = (bounds.maxX - bounds.minX) * (bounds.maxZ - bounds.minZ);
  const spacing = Math.max(NAV_TUNING.minSpacingM, Math.sqrt(area / NAV_TUNING.targetColumns));
  const builder = new GraphBuilder(world);
  builder.spacingHint = spacing;
  const { columnsX, columnsZ } = builder.sample(bounds, spacing);
  builder.connect(columnsX, columnsZ);
  const count = builder.nodes.length;
  const position = new Float32Array(count * 3);
  const kind = new Uint8Array(count);
  const elevation = new Float32Array(count);
  const cells = new Map<number, number[]>();
  const perches: number[] = [];
  builder.nodes.forEach((node, id) => {
    position[id * 3] = node.x;
    position[id * 3 + 1] = node.y;
    position[id * 3 + 2] = node.z;
    kind[id] = node.kind;
    elevation[id] = node.elevation;
    const keyOf = cellKey(node.x, node.z);
    const list = cells.get(keyOf) ?? [];
    list.push(id);
    cells.set(keyOf, list);
    if (node.elevation >= 3) perches.push(id);
  });
  const edges = [...builder.edges].sort((p, q) => p.from - q.from || p.to - q.to || p.kind - q.kind);
  const edgeStart = new Int32Array(count + 1);
  const edgeFrom = new Int32Array(edges.length);
  const edgeTo = new Int32Array(edges.length);
  const edgeKind = new Uint8Array(edges.length);
  const edgeLength = new Float32Array(edges.length);
  const edgePoint = new Float32Array(edges.length * 3);
  const breach: number[] = [];
  edges.forEach((edge, id) => {
    edgeStart[edge.from + 1]++;
    edgeFrom[id] = edge.from;
    edgeTo[id] = edge.to;
    edgeKind[id] = edge.kind;
    edgeLength[id] = edge.length;
    edgePoint.set(edge.point, id * 3);
    if (edge.kind === EDGE_BREACH) breach.push(id);
  });
  for (let n = 0; n < count; n++) edgeStart[n + 1] += edgeStart[n];
  const component = new Int32Array(count).fill(-1);
  {
    const neighbors: number[][] = Array.from({ length: count }, () => []);
    edges.forEach((edge) => {
      if (edge.kind === EDGE_BREACH) return;
      neighbors[edge.from].push(edge.to);
      neighbors[edge.to].push(edge.from);
    });
    let label = 0;
    for (let seed = 0; seed < count; seed++) {
      if (component[seed] >= 0) continue;
      const stack = [seed];
      component[seed] = label;
      while (stack.length) for (const next of neighbors[stack.pop()!]) if (component[next] < 0) {
        component[next] = label;
        stack.push(next);
      }
      label++;
    }
  }
  const graph: NavGraph = {
    key,
    count,
    spacing,
    position,
    kind,
    elevation,
    edgeStart,
    edgeFrom,
    edgeTo,
    edgeKind,
    edgeLength,
    edgePoint,
    breachEdges: Int32Array.from(breach),
    perches: Int32Array.from(perches),
    component,
    bounds: { minX: bounds.minX, minZ: bounds.minZ, columnsX, columnsZ },
    cells,
    buildMs: (typeof performance !== 'undefined' ? performance.now() : 0) - started,
  };
  cache.set(key, graph);
  return graph;
}

export const nodeKindOf = (graph: NavGraph, node: number): NavNodeKind => NODE_KINDS[graph.kind[node]];
export const nodePosition = (graph: NavGraph, node: number): Vec3 => [graph.position[node * 3], graph.position[node * 3 + 1], graph.position[node * 3 + 2]];
export const edgePointOf = (graph: NavGraph, edge: number): Vec3 => [graph.edgePoint[edge * 3], graph.edgePoint[edge * 3 + 1], graph.edgePoint[edge * 3 + 2]];

// ------------------------------------------------------------------ binary heap
class NodeHeap {
  private nodes = new Int32Array(64);
  private keys = new Float64Array(64);
  size = 0;

  clear() {
    this.size = 0;
  }

  push(node: number, key: number) {
    if (this.size === this.nodes.length) {
      const nodes = new Int32Array(this.size * 2);
      nodes.set(this.nodes);
      this.nodes = nodes;
      const keys = new Float64Array(this.size * 2);
      keys.set(this.keys);
      this.keys = keys;
    }
    let index = this.size++;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      // Ties break on node id so the order never depends on insertion history.
      if (this.keys[parent] < key || (this.keys[parent] === key && this.nodes[parent] < node)) break;
      this.nodes[index] = this.nodes[parent];
      this.keys[index] = this.keys[parent];
      index = parent;
    }
    this.nodes[index] = node;
    this.keys[index] = key;
  }

  pop() {
    const top = this.nodes[0];
    const lastNode = this.nodes[--this.size];
    const lastKey = this.keys[this.size];
    let index = 0;
    for (;;) {
      let child = index * 2 + 1;
      if (child >= this.size) break;
      if (child + 1 < this.size && (this.keys[child + 1] < this.keys[child] || (this.keys[child + 1] === this.keys[child] && this.nodes[child + 1] < this.nodes[child]))) child++;
      if (this.keys[child] > lastKey || (this.keys[child] === lastKey && this.nodes[child] > lastNode)) break;
      this.nodes[index] = this.nodes[child];
      this.keys[index] = this.keys[child];
      index = child;
    }
    this.nodes[index] = lastNode;
    this.keys[index] = lastKey;
    return top;
  }
}

export interface PathOptions {
  allowBreach: boolean;
  allowGrapple: boolean;
}

/**
 * One bot's view of the graph: per-edge damage state, the exposure map toward its threat, and an
 * amortised A* search.
 */
export class BotNavigator {
  /** Edge blocked (a path through it failed) until this tick. */
  readonly blockedUntil: Int32Array;
  /** Breach edge whose wall is already open: it walks like a corridor. */
  readonly opened: Uint8Array;
  /** Near a blast or collapse since last checked: re-validate before trusting. */
  readonly dirty: Uint8Array;
  readonly exposure: Float32Array;
  private exposureCursor = 0;
  threatEye: Vec3 | null = null;
  // A* state
  private readonly g: Float64Array;
  private readonly via: Int32Array;
  private readonly stamp: Int32Array;
  private readonly closed: Int32Array;
  private readonly heap = new NodeHeap();
  private searchId = 0;
  private searching = false;
  private searchGoal = -1;
  private searchStart = -1;
  private searchOptions: PathOptions = { allowBreach: false, allowGrapple: true };
  /** The finished path as edge ids, start to goal. */
  path: number[] = [];
  pathIndex = 0;
  pathGoal = -1;
  /** Result of the last finished search: true found, false none. */
  lastSearchFound = false;
  searchesCompleted = 0;
  expansionsTotal = 0;

  constructor(
    readonly graph: NavGraph,
    private readonly raycastClear: (from: Vec3, to: Vec3) => boolean
  ) {
    const edges = graph.edgeTo.length;
    this.blockedUntil = new Int32Array(edges);
    this.opened = new Uint8Array(edges);
    this.dirty = new Uint8Array(edges);
    this.exposure = new Float32Array(graph.count);
    this.g = new Float64Array(graph.count);
    this.via = new Int32Array(graph.count);
    this.stamp = new Int32Array(graph.count);
    this.closed = new Int32Array(graph.count);
  }

  reset() {
    this.blockedUntil.fill(0);
    this.opened.fill(0);
    this.dirty.fill(0);
    this.exposure.fill(0);
    this.path = [];
    this.pathIndex = 0;
    this.pathGoal = -1;
    this.searching = false;
  }

  /** Nearest node at about the same height with a clear chest line, else the nearest at all. */
  nearestNode(position: Vec3, maxDistance = 14, requireClear = true): number {
    const graph = this.graph;
    let best = -1,
      bestScore = Infinity,
      fallback = -1,
      fallbackScore = Infinity;
    const cx = Math.floor(position[0] / CELL_M),
      cz = Math.floor(position[2] / CELL_M);
    const reach = Math.ceil(maxDistance / CELL_M);
    for (let dz = -reach; dz <= reach; dz++)
      for (let dx = -reach; dx <= reach; dx++) {
        const list = graph.cells.get((cx + dx + 512) * 4096 + (cz + dz + 512));
        if (!list) continue;
        for (const node of list) {
          const x = graph.position[node * 3],
            y = graph.position[node * 3 + 1],
            z = graph.position[node * 3 + 2];
          const horizontal = Math.hypot(x - position[0], z - position[2]);
          const rise = Math.abs(y - position[1]);
          if (horizontal > maxDistance) continue;
          const score = horizontal + rise * 3;
          if (score < fallbackScore) {
            fallbackScore = score;
            fallback = node;
          }
          if (rise > 2.2 || score >= bestScore) continue;
          if (requireClear && !this.raycastClear([position[0], position[1] + 1, position[2]], [x, y + 1, z])) continue;
          bestScore = score;
          best = node;
        }
      }
    return best >= 0 ? best : fallback;
  }

  /** Nodes within `radius` of a point, nearest first. */
  nodesNear(position: Vec3, radius: number): number[] {
    const graph = this.graph;
    const found: [number, number][] = [];
    const cx = Math.floor(position[0] / CELL_M),
      cz = Math.floor(position[2] / CELL_M);
    const reach = Math.ceil(radius / CELL_M);
    for (let dz = -reach; dz <= reach; dz++)
      for (let dx = -reach; dx <= reach; dx++) {
        const list = graph.cells.get((cx + dx + 512) * 4096 + (cz + dz + 512));
        if (!list) continue;
        for (const node of list) {
          const d = Math.hypot(graph.position[node * 3] - position[0], graph.position[node * 3 + 1] - position[1], graph.position[node * 3 + 2] - position[2]);
          if (d <= radius) found.push([d, node]);
        }
      }
    found.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    return found.map((entry) => entry[1]);
  }

  /** Nodes reachable from `start` right now (directed, honouring blocked edges); breach edges only when allowed. */
  readonly reachableFrom: Uint8Array = new Uint8Array(0);
  private reachStart = -1;
  private reachTick = -1;
  private reachAllowBreach = false;

  computeReachable(start: number, tick: number, allowBreach: boolean) {
    const graph = this.graph;
    if (start === this.reachStart && allowBreach === this.reachAllowBreach && tick - this.reachTick < 60) return this.reachableFrom;
    this.reachAllowBreach = allowBreach;
    const seen = this.reachableFrom.length === graph.count ? this.reachableFrom : new Uint8Array(graph.count);
    (this as { reachableFrom: Uint8Array }).reachableFrom = seen;
    seen.fill(0);
    this.reachStart = start;
    this.reachTick = tick;
    if (start < 0) return seen;
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const node = stack.pop()!;
      for (let edge = graph.edgeStart[node]; edge < graph.edgeStart[node + 1]; edge++) {
        if (this.blockedUntil[edge] > tick) continue;
        if (graph.edgeKind[edge] === EDGE_BREACH && !this.opened[edge] && !allowBreach) continue;
        const next = graph.edgeTo[edge];
        if (!seen[next]) {
          seen[next] = 1;
          stack.push(next);
        }
      }
    }
    return seen;
  }

  /** Blasts and collapses: every edge touching a node near the blast must be re-checked. */
  markDisturbed(center: Vec3, radius: number) {
    const graph = this.graph;
    for (const node of this.nodesNear(center, radius + graph.spacing * 1.5)) {
      for (let edge = graph.edgeStart[node]; edge < graph.edgeStart[node + 1]; edge++) this.dirty[edge] = 1;
    }
  }

  /** Exposure toward the threat's eye, a few nodes per tick, round robin. */
  updateExposure(raycastClear: (from: Vec3, to: Vec3) => boolean) {
    const graph = this.graph;
    if (!this.threatEye || graph.count === 0) return;
    const eye = this.threatEye;
    for (let step = 0; step < NAV_TUNING.exposureNodesPerTick; step++) {
      const node = this.exposureCursor;
      this.exposureCursor = (this.exposureCursor + 1) % graph.count;
      const chest: Vec3 = [graph.position[node * 3], graph.position[node * 3 + 1] + 1.1, graph.position[node * 3 + 2]];
      const far = Math.hypot(chest[0] - eye[0], chest[2] - eye[2]) > NAV_TUNING.exposureRangeM;
      this.exposure[node] = far ? 0 : raycastClear(eye, chest) ? 1 : 0;
    }
  }

  edgeCost(edge: number, options: PathOptions, tick: number) {
    const graph = this.graph;
    if (this.blockedUntil[edge] > tick) return Infinity;
    const kind = graph.edgeKind[edge];
    let cost = graph.edgeLength[edge];
    if (kind === EDGE_GRAPPLE) {
      if (!options.allowGrapple) return Infinity;
      cost = cost * NAV_TUNING.grappleCostScale + NAV_TUNING.grapplePenalty;
    } else if (kind === EDGE_BREACH && !this.opened[edge]) {
      if (!options.allowBreach) return Infinity;
      cost += NAV_TUNING.breachPenalty;
    }
    const exposure = this.exposure[graph.edgeTo[edge]];
    return cost * (1 + exposure * exposure * exposure * 4);
  }

  /** Start a search; it runs inside `continueSearch` over the next ticks. */
  beginSearch(start: number, goal: number, options: PathOptions) {
    this.searchId++;
    this.searching = start >= 0 && goal >= 0;
    this.searchStart = start;
    this.searchGoal = goal;
    this.searchOptions = options;
    this.heap.clear();
    if (!this.searching) {
      this.lastSearchFound = false;
      return;
    }
    this.g[start] = 0;
    this.via[start] = -1;
    this.stamp[start] = this.searchId;
    this.heap.push(start, this.heuristic(start, goal));
  }

  get isSearching() {
    return this.searching;
  }

  private heuristic(node: number, goal: number) {
    const p = this.graph.position;
    return Math.hypot(p[node * 3] - p[goal * 3], p[node * 3 + 1] - p[goal * 3 + 1], p[node * 3 + 2] - p[goal * 3 + 2]) * 0.6;
  }

  /** Expand up to the per-tick budget. Returns true when the search finished this call. */
  continueSearch(tick: number, budget: number = NAV_TUNING.expansionsPerTick): boolean {
    if (!this.searching) return false;
    const graph = this.graph;
    const goal = this.searchGoal;
    for (let expanded = 0; expanded < budget; expanded++) {
      if (this.heap.size === 0) {
        this.finish(false);
        return true;
      }
      const node = this.heap.pop();
      if (this.closed[node] === this.searchId) continue;
      this.closed[node] = this.searchId;
      this.expansionsTotal++;
      if (node === goal) {
        this.finish(true);
        return true;
      }
      const base = this.g[node];
      for (let edge = graph.edgeStart[node]; edge < graph.edgeStart[node + 1]; edge++) {
        const cost = this.edgeCost(edge, this.searchOptions, tick);
        if (cost === Infinity) continue;
        const next = graph.edgeTo[edge];
        if (this.closed[next] === this.searchId) continue;
        const g = base + cost;
        if (this.stamp[next] === this.searchId && this.g[next] <= g) continue;
        this.stamp[next] = this.searchId;
        this.g[next] = g;
        this.via[next] = edge;
        this.heap.push(next, g + this.heuristic(next, goal));
      }
    }
    return false;
  }

  /** Run a search to completion now (tests and one-off planning). */
  searchNow(start: number, goal: number, options: PathOptions, tick: number) {
    this.beginSearch(start, goal, options);
    while (this.searching) this.continueSearch(tick, 4096);
    return this.lastSearchFound ? this.path : null;
  }

  /** Cost of the last finished path, Infinity when none. */
  pathCost = Infinity;

  private finish(found: boolean) {
    this.searching = false;
    this.lastSearchFound = found;
    this.searchesCompleted++;
    if (!found) {
      this.path = [];
      this.pathCost = Infinity;
      return;
    }
    const path: number[] = [];
    for (let node = this.searchGoal; node !== this.searchStart; ) {
      const edge = this.via[node];
      if (edge < 0) break;
      path.push(edge);
      node = this.graph.edgeFrom[edge];
    }
    path.reverse();
    this.path = path;
    this.pathIndex = 0;
    this.pathGoal = this.searchGoal;
    this.pathCost = this.g[this.searchGoal];
  }

  clearPath() {
    this.path = [];
    this.pathIndex = 0;
    this.pathGoal = -1;
    this.searching = false;
  }

  get currentEdge() {
    return this.pathIndex < this.path.length ? this.path[this.pathIndex] : -1;
  }

  hashInto(hasher: StateHasher) {
    hasher.addInteger(this.path.length);
    for (const edge of this.path) hasher.addInteger(edge);
    hasher.addInteger(this.pathIndex);
    hasher.addInteger(this.pathGoal);
    hasher.addBoolean(this.searching);
    hasher.addInteger(this.searchId);
    hasher.addInteger(this.exposureCursor);
    let opened = 0,
      blocked = 0;
    for (let index = 0; index < this.opened.length; index++) {
      opened += this.opened[index] * (index + 1);
      blocked += this.blockedUntil[index] > 0 ? index + 1 : 0;
    }
    hasher.addInteger(opened);
    hasher.addInteger(blocked);
  }
}
