/**
 * Nob Hill and Chinatown architecture in 1/15 m cells, as shared copy-on-write templates
 * (`architectural_detail.ts`).
 *
 * Every template is drawn once, from the first lot that asks for it, and later lots with the same key
 * place the same `VoxelVolume`, turned by whole quarter turns where needed. Each template keeps the
 * 20 cm structure it dresses: walls, floors, roofs, stair treads and fire-escape platforms stay in
 * the world for collision, sight lines and structural damage, and a template never writes a cell
 * whose centre lies in a solid world voxel. Fine cells touch that structure, so none starts loose.
 *
 * Local axes of a facade template: x runs along the face as seen from the street, y is up and z
 * points out of the building. Cells z = 0..2 fill the outer 20 cm layer of the wall, which the lot
 * builder leaves empty; cells z >= 3 lie outside the lot line.
 */
import type { ArchitecturalKind, QuarterTurns } from './architectural_detail';
import {
  type CityBuilder,
  amber,
  black,
  brass,
  brick,
  clay,
  cream,
  glass,
  gold,
  iron,
  light,
  mint,
  oak,
  ochre,
  olive,
  pine,
  red,
  slate,
  steel,
  stone,
  terracotta,
  tile,
  trim,
  walnut,
  warm,
  coral,
  smoked,
} from './city_construction';
import { point } from './city_survey';
import { VOXEL_MATERIAL_MASK } from './materials';
import { hash3 } from './noise';
import { VoxelVolume } from './sculpt';

/** Cells per metre. */
export const FINE_CELLS_PER_METRE = 15;
export const FINE_CELL_M = 1 / FINE_CELLS_PER_METRE;
/** Fine cells in one 20 cm world voxel. */
const PER_VOXEL = 3;

export const cells = (metres: number): number => Math.round(metres * FINE_CELLS_PER_METRE);

/** Camera distances beyond which the renderer drops a kind of template; the 20 cm structure stays. */
// Glass is opaque to the renderer, so an interior shows only through an open door: draw it near.
export const CULL_INTERIOR_M = 12;
export const CULL_FACADE_M = 46;
export const CULL_CHINATOWN_STREET_M = 36;
export const CULL_ALLEY_FACE_M = 34;
/** A fire escape is open ironwork in a deep box; it draws only within an alley's length. */
export const CULL_FIRE_ESCAPE_M = 24;
export const CULL_LANTERN_M = 40;
export const CULL_ROOFTOP_M = 90;

// ------------------------------------------------------------------------------------ placement

/** Where a template goes: the minimum survey corner of the placed (turned) volume. */
export interface FinePlacement {
  origin: [number, number, number];
  turns: QuarterTurns;
}

/** Placed cell (a, b, c) of local cell (x, y, z), as in `architectural_detail.placedCell`. */
function placedOf(turns: QuarterTurns, sx: number, sz: number, x: number, y: number, z: number): [number, number, number] {
  switch (turns) {
    case 1:
      return [z, y, sx - 1 - x];
    case 2:
      return [sx - 1 - x, y, sz - 1 - z];
    case 3:
      return [sz - 1 - z, y, x];
    default:
      return [x, y, z];
  }
}

/**
 * Draws into one template. `coarse` holds the world material whose voxel holds each local cell centre,
 * read from the first placement, and every write to such a cell is refused.
 */
export class FineCarver {
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
  constructor(
    readonly volume: VoxelVolume,
    readonly coarse: Uint8Array,
    /** World material at any local cell, inside the volume or not (the first placement's world). */
    readonly probe: (x: number, y: number, z: number) => number = () => 0,
  ) {
    this.sx = volume.sx;
    this.sy = volume.sy;
    this.sz = volume.sz;
  }

  index(x: number, y: number, z: number): number {
    return x + this.sx * (y + this.sy * z);
  }

  inside(x: number, y: number, z: number): boolean {
    return x >= 0 && y >= 0 && z >= 0 && x < this.sx && y < this.sy && z < this.sz;
  }

  /** World material at a local cell, 0 outside the volume or in air. */
  world(x: number, y: number, z: number): number {
    return this.inside(x, y, z) ? this.coarse[this.index(x, y, z)] : 0;
  }

  get(x: number, y: number, z: number): number {
    return this.inside(x, y, z) ? this.volume.data[this.index(x, y, z)] : 0;
  }

  set(x: number, y: number, z: number, material: number): void {
    if (!this.inside(x, y, z)) return;
    const n = this.index(x, y, z);
    if (this.coarse[n]) return;
    this.volume.data[n] = material;
  }

  /** Set a cell whatever the 20 cm world holds, for shared content that must not depend on its first placement. */
  place(x: number, y: number, z: number, material: number): void {
    if (this.inside(x, y, z)) this.volume.data[this.index(x, y, z)] = material;
  }

  /** Half-open box of local cells, clipped. Material 0 clears. */
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, material: number): void {
    const ax = Math.max(0, Math.min(x0, x1)), bx = Math.min(this.sx, Math.max(x0, x1));
    const ay = Math.max(0, Math.min(y0, y1)), by = Math.min(this.sy, Math.max(y0, y1));
    const az = Math.max(0, Math.min(z0, z1)), bz = Math.min(this.sz, Math.max(z0, z1));
    for (let z = az; z < bz; z++)
      for (let y = ay; y < by; y++)
        for (let x = ax; x < bx; x++) {
          const n = x + this.sx * (y + this.sy * z);
          if (!this.coarse[n]) this.volume.data[n] = material;
        }
  }

  /** A box whose material depends on the cell. */
  fill(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, material: (x: number, y: number, z: number) => number): void {
    const ax = Math.max(0, x0), bx = Math.min(this.sx, x1);
    const ay = Math.max(0, y0), by = Math.min(this.sy, y1);
    const az = Math.max(0, z0), bz = Math.min(this.sz, z1);
    for (let z = az; z < bz; z++)
      for (let y = ay; y < by; y++)
        for (let x = ax; x < bx; x++) {
          const n = x + this.sx * (y + this.sy * z);
          if (!this.coarse[n]) this.volume.data[n] = material(x, y, z);
        }
  }
}

const templatesByBuilder = new WeakMap<CityBuilder, Map<string, VoxelVolume>>();

/** World material whose voxel holds local cell (x, y, z) of a volume `sx` by `sz` at `placement`. */
function sampleWorld(b: CityBuilder, sx: number, sz: number, placement: FinePlacement, x: number, y: number, z: number): number {
  const [ox, oy, oz] = placement.origin;
  // Survey metres to world voxel index, as `CityBuilder.box` rounds.
  const voxel = (metres: number, offset: number) => Math.floor(metres * 5 + 1e-6) + offset;
  const [a, c, d] = placedOf(placement.turns, sx, sz, x, y, z);
  const value = b.world.get(voxel(ox + (a + 0.5) * FINE_CELL_M, 0), voxel(oy + (c + 0.5) * FINE_CELL_M, 20), voxel(oz + (d + 0.5) * FINE_CELL_M, 32));
  return value & VOXEL_MATERIAL_MASK;
}

/** World materials under every local cell of a volume placed at `placement`. */
function readCoarse(b: CityBuilder, sx: number, sy: number, sz: number, placement: FinePlacement): Uint8Array {
  const coarse = new Uint8Array(sx * sy * sz);
  for (let z = 0; z < sz; z++)
    for (let y = 0; y < sy; y++)
      for (let x = 0; x < sx; x++) coarse[x + sx * (y + sy * z)] = sampleWorld(b, sx, sz, placement, x, y, z);
  return coarse;
}

/** The template named `key`, drawn on first use against the 20 cm world around `placement`. */
export function fineTemplate(
  b: CityBuilder,
  key: string,
  dims: [number, number, number],
  placement: FinePlacement,
  draw: (carver: FineCarver) => void,
): VoxelVolume {
  let templates = templatesByBuilder.get(b);
  if (!templates) templatesByBuilder.set(b, (templates = new Map()));
  const cached = templates.get(key);
  if (cached) return cached;
  const [sx, sy, sz] = dims;
  const volume = new VoxelVolume(sx, sy, sz, FINE_CELL_M);
  draw(new FineCarver(volume, readCoarse(b, sx, sy, sz, placement), (x, y, z) => sampleWorld(b, sx, sz, placement, x, y, z)));
  templates.set(key, volume);
  return volume;
}

/** Place a template as a shared, copy-on-write detail. */
export function placeFine(
  b: CityBuilder,
  kind: ArchitecturalKind,
  volume: VoxelVolume,
  placement: FinePlacement,
  cullDistanceM?: number,
  houseId?: number,
): void {
  const [x, y, z] = placement.origin;
  b.world.architecturalDetails.push({
    kind,
    origin: point(x, y, z),
    volume,
    ...(houseId !== undefined ? { houseId } : {}),
    ...(placement.turns ? { quarterTurns: placement.turns } : {}),
    ...(cullDistanceM !== undefined ? { cullDistanceM } : {}),
    shared: true,
  });
}

export type FaceSide = 'north' | 'south' | 'east' | 'west';

/**
 * Placement of a facade template on one lot face. `edge` is the lot line of that face, `start` the
 * lowest survey coordinate the template covers along the face and `y` its bottom.
 */
export function facePlacement(side: FaceSide, edge: number, start: number, y: number, depthCells: number): FinePlacement {
  const outer = 0.2 - depthCells * FINE_CELL_M;
  switch (side) {
    case 'south':
      return { origin: [start, y, edge - 0.2], turns: 0 };
    case 'north':
      return { origin: [start, y, edge + outer], turns: 2 };
    case 'east':
      return { origin: [edge - 0.2, y, start], turns: 1 };
    default:
      return { origin: [edge + outer, y, start], turns: 3 };
  }
}

// ------------------------------------------------------------------------------------- materials

/** Material classes of the 20 cm world, as the dressing passes see them. */
const enum Coarse {
  Air = 0,
  Wall = 1,
  Window = 2,
  Other = 3,
}

const coarseClass = (material: number): Coarse => {
  if (!material) return Coarse.Air;
  if (material === glass || material === warm || material === smoked) return Coarse.Window;
  if (
    material === cream || material === mint || material === coral || material === ochre || material === slate ||
    material === terracotta || material === brick || material === clay || material === trim || material === stone
  )
    return Coarse.Wall;
  return Coarse.Other;
};

const pick = <T>(values: readonly T[], x: number, y: number, z: number, seed: number): T =>
  values[Math.floor(hash3(x, y, z, seed) * values.length) % values.length];

// ----------------------------------------------------------------------------- furniture pieces

type Facing = 'north' | 'south' | 'east' | 'west';

/**
 * A carved side chair `w` cells square: turned legs, a velvet seat, spindles and a crest rail. The
 * back stands on the side opposite `facing`.
 */
function sideChair(c: FineCarver, x: number, y: number, z: number, facing: Facing, cloth: number): void {
  const w = 7;
  // Local u across, v front-to-back (0 = front).
  const put = (u: number, h: number, v: number, m: number) => {
    switch (facing) {
      case 'north':
        return c.set(x + u, y + h, z + v, m);
      case 'south':
        return c.set(x + w - 1 - u, y + h, z + w - 1 - v, m);
      case 'east':
        return c.set(x + w - 1 - v, y + h, z + u, m);
      default:
        return c.set(x + v, y + h, z + w - 1 - u, m);
    }
  };
  for (const u of [0, w - 1]) for (const v of [0, w - 1]) for (let h = 0; h < 6; h++) put(u, h, v, h === 2 ? oak : walnut);
  for (let u = 0; u < w; u++) for (let v = 0; v < w; v++) put(u, 6, v, u === 0 || v === 0 || u === w - 1 || v === w - 1 ? walnut : cloth);
  for (let u = 1; u < w - 1; u++) for (let v = 1; v < w - 1; v++) put(u, 7, v, cloth);
  for (let h = 7; h < 17; h++) {
    put(0, h, w - 1, walnut);
    put(w - 1, h, w - 1, walnut);
    if (h < 15) for (const u of [2, 4]) put(u, h, w - 1, h % 3 === 1 || h > 12 ? oak : walnut);
  }
  for (let u = 0; u < w; u++) {
    put(u, 14, w - 1, walnut);
    if (u > 0 && u < w - 1) put(u, 15, w - 1, walnut);
    if (u === 3) put(u, 16, w - 1, brass);
  }
}

/** Button-tufted settee `length` cells long against a wall behind it (the side opposite `facing`). */
function settee(c: FineCarver, x: number, y: number, z: number, length: number, facing: Facing, cloth: number): void {
  const depth = 9;
  const put = (u: number, h: number, v: number, m: number) => {
    switch (facing) {
      case 'north':
        return c.set(x + u, y + h, z + v, m);
      case 'south':
        return c.set(x + length - 1 - u, y + h, z + depth - 1 - v, m);
      case 'east':
        return c.set(x + depth - 1 - v, y + h, z + u, m);
      default:
        return c.set(x + v, y + h, z + length - 1 - u, m);
    }
  };
  for (const u of [0, length - 1]) for (const v of [0, depth - 1]) for (let h = 0; h < 3; h++) put(u, h, v, walnut);
  for (let u = 0; u < length; u++)
    for (let v = 0; v < depth; v++) {
      put(u, 3, v, v === 0 || u === 0 || u === length - 1 ? walnut : cloth);
      put(u, 4, v, cloth);
      put(u, 5, v, u === 0 || u === length - 1 ? cloth : v < depth - 3 ? cloth : cloth);
    }
  // Arms with scrolled walnut caps.
  for (const u of [0, 1, length - 2, length - 1])
    for (let v = 0; v < depth - 2; v++) for (let h = 6; h < 9; h++) put(u, h, v, h === 8 && (u === 0 || u === length - 1) ? walnut : cloth);
  // Tufted back rising to an arched, carved crest.
  const middle = (length - 1) / 2;
  for (let u = 1; u < length - 1; u++) {
    const crest = 14 + Math.round(2.5 * (1 - Math.abs(u - middle) / middle));
    for (let h = 6; h <= crest; h++) {
      const tuft = (u + (h >> 1)) % 3 === 0 && h % 2 === 0 && h < crest - 1;
      put(u, h, depth - 1, h >= crest - 1 ? walnut : cloth);
      if (h < crest - 1) put(u, h, depth - 2, tuft ? brass : cloth);
    }
  }
  for (const u of [0, length - 1]) for (let h = 6; h < 15; h++) put(u, h, depth - 1, walnut);
}

/** Woven rug one cell thick: fringe, two borders, a dark field with medallions. */
function rugPattern(c: FineCarver, x0: number, y: number, z0: number, x1: number, z1: number, seed: number): void {
  const w = x1 - x0, d = z1 - z0;
  c.fill(x0, y, z0, x1, y + 1, z1, (x, _y, z) => {
    const u = x - x0, v = z - z0;
    const edge = Math.min(u, v, w - 1 - u, d - 1 - v);
    if (Math.min(u, w - 1 - u) === 0 && v % 2 === 0) return cream;
    if (edge <= 1) return brick;
    if (edge === 2) return ochre;
    if (edge === 3) return red;
    if (edge === 4) return ochre;
    const cu = (u - w / 2) / (w / 2), cv = (v - d / 2) / (d / 2);
    const ring = Math.abs(cu) + Math.abs(cv);
    if (ring < 0.28) return (u + v) % 2 ? red : ochre;
    if (Math.abs(ring - 0.5) < 0.06) return red;
    const motif = hash3(Math.floor(u / 3), Math.floor(v / 3), seed, 77);
    if ((u % 3 === 1 && v % 3 === 1 && motif < 0.45)) return motif < 0.2 ? cream : motif < 0.32 ? red : ochre;
    return black;
  });
}

/** Brass gasolier hanging from a ceiling at `top`: chain, body and four shaded arms. */
function gasolier(c: FineCarver, x: number, top: number, z: number, arms = 4): void {
  for (let h = top - 9; h < top; h++) c.set(x, h, z, brass);
  c.box(x - 1, top - 12, z - 1, x + 2, top - 9, z + 2, brass);
  c.set(x, top - 13, z, brass);
  const reach = 4;
  const directions: Array<[number, number]> = arms === 4 ? [[1, 0], [-1, 0], [0, 1], [0, -1]] : [[1, 1], [-1, 1], [1, -1], [-1, -1], [1, 0], [-1, 0]];
  for (const [dx, dz] of directions) {
    // Diagonal arms step along x then z so every cell shares a face with the last.
    for (let r = 1; r <= reach; r++) {
      c.set(x + dx * r, top - 11, z + dz * r, brass);
      if (dz !== 0) c.set(x + dx * r, top - 11, z + dz * (r - 1), brass);
    }
    const ax = x + dx * reach, az = z + dz * reach;
    c.set(ax, top - 12, az, brass);
    c.box(ax - 1, top - 15, az - 1, ax + 2, top - 12, az + 2, light);
  }
}

/** Shaded brass table lamp standing on `y`. */
function tableLamp(c: FineCarver, x: number, y: number, z: number): void {
  c.box(x - 1, y, z - 1, x + 2, y + 1, z + 2, brass);
  for (let h = y + 1; h < y + 6; h++) c.set(x, h, z, brass);
  c.box(x - 2, y + 6, z - 2, x + 3, y + 8, z + 3, ochre);
  c.box(x - 1, y + 8, z - 1, x + 2, y + 9, z + 2, ochre);
  c.set(x, y + 6, z, light);
  c.set(x, y + 7, z, light);
}

/** Gilt frame with a painted landscape, on a wall plane: `along` is the axis the picture spans. */
function painting(c: FineCarver, along: 'x' | 'z', a0: number, a1: number, y0: number, y1: number, depth: number, seed: number): void {
  for (let a = a0; a < a1; a++)
    for (let h = y0; h < y1; h++) {
      const u = a - a0, v = h - y0, w = a1 - a0, t = y1 - y0;
      const frame = Math.min(u, v, w - 1 - u, t - 1 - v);
      let m: number;
      if (frame === 0) m = brass;
      else if (frame === 1) m = (u + v) % 2 ? brass : ochre;
      else {
        const sky = v > t * 0.62;
        const tree = hash3(Math.floor(u / 2), 0, seed, 41) * t * 0.6 + t * 0.15;
        if (sky) m = v > t * 0.8 ? cream : hash3(u, v, seed, 5) < 0.5 ? cream : trim;
        else if (v < tree && (u * 7 + seed) % 5 !== 0) m = v < t * 0.3 ? olive : pine;
        else m = v < t * 0.25 ? ochre : olive;
        if (u === Math.floor(w * 0.6) && v > t * 0.25 && v < t * 0.42) m = cream;
      }
      if (along === 'x') c.set(a, h, depth, m);
      else c.set(depth, h, a, m);
    }
}

// ------------------------------------------------------------------------------ Victorian house

/** Lot and survey data a Victorian template needs. */
export interface VictorianLot {
  id: number;
  x: number;
  z: number;
  east: number;
  south: number;
  base: number;
  floors: number;
}

/**
 * The inside of a Victorian house and the trim on its side and rear walls, one shared template per
 * plan depth and storey count. The coarse house keeps its walls, partitions, floors, landing and
 * treads; this volume adds the woodwork of the Haas-Lilienthal rooms (refs 07 to 10): wainscot,
 * casings, picture rails, crown and coffered ceilings, a carved mantel with a marble surround and a
 * live fire, a dog-leg stair with nosed treads, a runner, turned balusters and a newel lamp, a
 * dining room with an oval table, carved chairs, a china cabinet and a gasolier, a parlour with a
 * tufted settee, a velvet armchair, a shaded lamp and a woven rug, and a kitchen with panelled
 * cabinets. Outside it adds corner boards, belt courses, window casings with hoods and sills,
 * a door surround and a bracketed cornice to the plain siding.
 */
export function victorianHouse(b: CityBuilder, lot: VictorianLot): void {
  const { x, z, east, south, base, floors, id } = lot;
  const front = south - 2;
  const depth = front - z;
  const sx = cells(east - x + 0.4);
  const sy = floors * 60;
  const sz = cells(depth + 0.2);
  const placement: FinePlacement = { origin: [x - 0.2, base, z - 0.2], turns: 0 };
  const volume = fineTemplate(b, `victorian:${depth}:${floors}`, [sx, sy, sz], placement, (c) => drawVictorian(c, floors, depth));
  placeFine(b, 'interior', volume, placement, CULL_INTERIOR_M, id);
}

function drawVictorian(c: FineCarver, floors: number, depth: number): void {
  // Survey metres east of the lot's west line and south of its rear line, to local cells.
  const X = (metres: number) => cells(metres + 0.2);
  const Z = (metres: number) => cells(metres + 0.2);
  const { sx, sz } = c;
  const westIn = X(0.4), eastIn = X(7.2), rearIn = Z(0.4);
  const frontLine = Z(depth); // first cell of the painted front
  const beamLine = Z(depth - 0.4); // front floor beam, h 51..57 of each storey
  const partitionA = Z(3.4), partitionB = Z(9.4);
  const stairX0 = X(0.6), stairX1 = X(4.0), stairZ0 = Z(3.6), stairZ1 = Z(9.4);
  const hallWallX = X(4.0);
  const doorX0 = X(4.2), doorX1 = X(5.8);
  const sideWindows = [Z(1.2), Z(depth - 2.4)];
  const rearWindow = [X(4.4), X(6.6)];
  const rearDoor = [X(1.0), X(2.8)];

  for (let level = 0; level < floors; level++) {
    const y0 = level * 60;
    const hasStair = true;
    const inStairs = (x: number, z: number) => x >= westIn && x < stairX1 && z >= stairZ0 && z < stairZ1;

    // ---- Wall dressing: base, wainscot, rails, window casings and crown follow the 20 cm walls.
    const wainscot = (x: number, z: number) => z < partitionA || (z >= partitionA && z < partitionB && x >= hallWallX);
    for (let z = rearIn; z < frontLine; z++)
      for (let x = westIn; x < eastIn; x++) {
        if (inStairs(x, z)) continue;
        for (let h = 0; h < 56; h++) {
          const y = y0 + h;
          if (c.world(x, y, z)) continue;
          const probeY = y0 + Math.min(h, 53);
          // Nearest wall in each of the four plan directions, up to three cells away.
          let best = 4, window = false, along: 'x' | 'z' = 'x';
          for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
            for (let d = 1; d <= 3; d++) {
              const kind = coarseClass(c.world(x + dx * d, probeY, z + dz * d));
              if (kind === Coarse.Air) continue;
              if (d < best && kind !== Coarse.Other) {
                best = d;
                window = kind === Coarse.Window;
                along = dx === 0 ? 'x' : 'z';
              }
              break;
            }
          }
          if (best > 3) continue;
          const u = along === 'x' ? x : z;
          // A cell facing glass stays clear; one beside glass becomes the casing.
          if (window) continue;
          let nearGlass = false;
          for (let k = -2; k <= 2 && !nearGlass && best === 1 && h < 51; k++)
            for (let j = -2; j <= 2 && !nearGlass; j++) {
              const nx = along === 'x' ? x + k : x, nz = along === 'z' ? z + k : z;
              const step = along === 'x' ? [0, 1] : [1, 0];
              for (const sign of [1, -1]) {
                const probe = c.world(nx + step[0] * sign * best, probeY + j, nz + step[1] * sign * best);
                if (coarseClass(probe) === Coarse.Window) nearGlass = true;
              }
            }
          let m = 0;
          if (nearGlass && best === 1) m = walnut;
          else if (h < 4 && best === 1) m = walnut;
          else if (h === 4 && best === 1) m = oak;
          else if (wainscot(x, z) && h < 16) {
            const stile = u % 15 < 2 || h < 6 || h === 13 || h === 14;
            if (h === 15 && best <= 2) m = walnut;
            else if (best === 1) m = stile ? walnut : oak;
            else if (best === 2 && stile && h >= 6) m = walnut;
          } else if (z < partitionA && h === 29 && best <= 2) m = walnut;
          else if (z < partitionA && h >= 30 && h <= 32 && best === 2 && u % 10 === 4) m = h === 31 ? mint : cream;
          else if (h === 44 && best === 1) m = walnut;
          else if (h >= 51) {
            const reach = Math.min(3, h - 50);
            if (best <= reach) m = trim;
          } else if (h === 50 && best === 1 && u % 2 === 0) m = trim;
          if (m) c.set(x, y, z, m);
        }
      }

    // ---- Ceiling: plaster in the joist layer, coffered over the dining room, medallions elsewhere.
    const ceiling = y0 + 56;
    for (let z = rearIn; z < frontLine; z++)
      for (let x = westIn; x < eastIn; x++) {
        if (hasStair && x >= stairX0 && x < stairX1 && z >= stairZ0 && z < stairZ1) continue;
        if (z >= beamLine) continue;
        if (c.world(x, ceiling, z)) continue;
        const dining = z < partitionA;
        const gx = (x - westIn) % 15, gz = (z - rearIn) % 15;
        const beam = dining && (gx < 2 || gz < 2);
        c.set(x, ceiling, z, dining && !beam ? pine : cream);
        if (beam) {
          c.set(x, ceiling - 1, z, walnut);
          c.set(x, ceiling - 2, z, walnut);
          if (gx < 2 && gz < 2) c.set(x, ceiling - 3, z, brass);
        }
      }

    // ---- Kitchen built-ins replacing the 20 cm counter.
    {
      const x0 = X(6.2), z0 = Z(4.4), z1 = Z(7.8);
      c.fill(x0, y0, z0, eastIn, y0 + 13, z1, (x, h, z) => {
        const v = h - y0;
        if (x === x0) return v < 1 ? walnut : (z - z0) % 8 === 0 || v === 12 || v === 1 ? walnut : (z - z0) % 8 === 4 && v === 9 ? brass : cream;
        return cream;
      });
      c.box(x0 - 1, y0 + 13, z0 - 1, eastIn, y0 + 14, z1 + 1, stone);
      const sink0 = Z(5.4), sink1 = Z(6.4);
      c.box(x0 + 3, y0 + 10, sink0, eastIn - 2, y0 + 14, sink1, steel);
      c.box(x0 + 4, y0 + 11, sink0 + 1, eastIn - 3, y0 + 14, sink1 - 1, 0);
      for (let h = 14; h < 18; h++) c.set(eastIn - 2, y0 + h, (sink0 + sink1) >> 1, brass);
      c.set(eastIn - 3, y0 + 17, (sink0 + sink1) >> 1, brass);
      c.set(eastIn - 4, y0 + 17, (sink0 + sink1) >> 1, brass);
      // Tiled splashback and glazed wall cabinets with plates.
      for (let z = z0; z < z1; z++) for (let h = 14; h < 28; h++) c.set(eastIn - 1, y0 + h, z, (z + h) % 2 ? cream : mint);
      const top0 = Z(5.0);
      c.fill(eastIn - 6, y0 + 30, top0, eastIn, y0 + 48, z1, (x, h, z) => {
        const v = h - y0, w = z - top0;
        const frame = x === eastIn - 6 && (w % 7 === 0 || v === 30 || v === 47 || v === 39);
        if (x === eastIn - 6) return frame ? walnut : v > 39 && w % 7 === 3 ? cream : glass;
        if (v === 39 || v === 30 || v === 47) return walnut;
        return x === eastIn - 1 ? walnut : v > 39 && v < 46 && w % 3 === 1 ? cream : 0;
      });
    }

    // ---- Fireplace on the parlour face of the hall partition (ref 08).
    {
      const back = partitionB + PER_VOXEL;
      const breast0 = X(5.0) - 3, breast1 = eastIn;
      const centre = (breast0 + breast1) >> 1;
      const face = back + 6;
      c.box(breast0, y0, back, breast1, y0 + 51, face, cream);
      for (let h = 51; h < 54; h++) c.box(breast0 - (h - 50), y0 + h, back, breast1, y0 + h + 1, face + (h - 50), trim);
      const l = centre - 15, r = centre + 15;
      // Marble surround with a recessed firebox, iron fireback, logs and embers.
      c.box(l + 3, y0, face, r - 3, y0 + 17, face + 1, ochre);
      const f0 = centre - 6, f1 = centre + 7;
      c.box(f0, y0 + 1, back + 1, f1, y0 + 12, face + 1, 0);
      c.box(f0, y0, back + 1, f1, y0 + 1, face + 1, black);
      c.box(f0, y0 + 1, back + 1, f1, y0 + 12, back + 2, iron);
      for (const [dx, h] of [[0, 11], [1, 11], [0, 10], [12, 11], [11, 11], [12, 10]]) c.box(f0 + dx, y0 + h, back + 1, f0 + dx + 1, y0 + h + 1, face + 1, ochre);
      for (const [z, h] of [[back + 2, 1], [back + 3, 1], [back + 3, 2], [back + 2, 3]])
        for (let x = f0 + 2; x < f1 - 2; x++) c.set(x, y0 + h, z, (x + h) % 4 === 0 ? amber : walnut);
      c.box(f0 + 3, y0 + 2, back + 4, f1 - 3, y0 + 3, back + 5, amber);
      c.box(f0 + 1, y0 + 1, face - 1, f1 - 1, y0 + 2, face, iron);
      // Fluted walnut pilasters with carved capitals, a panelled frieze and a moulded shelf.
      for (const p of [l, r - 3]) {
        c.box(p, y0, face, p + 3, y0 + 3, face + 3, walnut);
        for (let h = 3; h < 15; h++) {
          c.box(p, y0 + h, face, p + 3, y0 + h + 1, face + 1, walnut);
          c.set(p, y0 + h, face + 1, walnut);
          c.set(p + 2, y0 + h, face + 1, walnut);
        }
        c.box(p - 1, y0 + 15, face, p + 4, y0 + 18, face + 3, walnut);
        c.box(p, y0 + 16, face + 2, p + 3, y0 + 17, face + 3, brass);
      }
      c.box(l + 3, y0 + 17, face, r - 3, y0 + 18, face + 2, walnut);
      c.box(l, y0 + 18, face, r, y0 + 22, face + 2, walnut);
      c.box(l + 2, y0 + 19, face + 1, r - 2, y0 + 21, face + 2, 0);
      c.box(l + 2, y0 + 19, face, r - 2, y0 + 21, face + 1, walnut);
      for (let x = l; x < r; x += 2) c.set(x, y0 + 22, face + 2, oak);
      c.box(l - 1, y0 + 22, face, r + 1, y0 + 23, face + 3, walnut);
      c.box(l - 2, y0 + 23, face, r + 2, y0 + 24, face + 4, walnut);
      // Hearth slab, brass andirons and fender.
      c.box(l + 3, y0, face + 1, r - 3, y0 + 1, face + 8, ochre);
      c.box(l + 3, y0, face + 7, r - 3, y0 + 1, face + 8, walnut);
      for (const a of [f0 + 1, f1 - 2]) {
        c.box(a, y0 + 1, face + 1, a + 1, y0 + 5, face + 2, brass);
        c.box(a - 1, y0 + 5, face + 1, a + 2, y0 + 6, face + 2, brass);
        c.set(a, y0 + 6, face + 1, brass);
      }
      c.box(f0, y0 + 1, face + 5, f1, y0 + 2, face + 6, brass);
      // Overmantel landscape in a gilt frame, a mantel clock and two vases.
      painting(c, 'x', centre - 9, centre + 9, y0 + 29, y0 + 42, face, 3);
      c.box(centre - 2, y0 + 24, face + 1, centre + 3, y0 + 28, face + 3, brass);
      c.set(centre, y0 + 26, face + 3, cream);
      for (const v of [l + 1, r - 4]) {
        c.box(v, y0 + 24, face + 1, v + 3, y0 + 25, face + 3, cream);
        c.box(v, y0 + 25, face + 1, v + 3, y0 + 29, face + 3, black);
        c.box(v, y0 + 27, face + 1, v + 3, y0 + 28, face + 3, mint);
        c.box(v, y0 + 29, face + 1, v + 3, y0 + 30, face + 3, cream);
        c.set(v + 1, y0 + 26, face + 3, red);
      }
    }

    // ---- Stair woodwork over the 20 cm treads (ref 09).
    if (hasStair) drawVictorianStair(c, y0, { stairX0, stairX1, start: stairZ1, westIn, hallWallX, partitionB });
    if (level > 0) {
      // Balustrade around the well of the flight from the storey below.
      const y = y0;
      for (let z = stairZ0; z < stairZ1; z++) {
        const open = c.world(hallWallX, y + 5, z) === 0;
        if (!open) continue;
        if (z % 2 === 0) for (let h = 1; h < 14; h++) c.set(hallWallX, y + h, z, h % 4 === 0 ? oak : walnut);
        c.set(hallWallX, y + 14, z, walnut);
        c.set(hallWallX, y + 15, z, walnut);
      }
      for (let x = stairX0; x < X(2.2) + 1; x++) {
        if (x % 2 === 0) for (let h = 1; h < 14; h++) c.set(x, y + h, partitionB, h % 4 === 0 ? oak : walnut);
        c.set(x, y + 14, partitionB, walnut);
        c.set(x, y + 15, partitionB, walnut);
      }
    }

    // ---- Casings at the doors in the partitions and at the stair opening.
    for (const [line, faces] of [
      [partitionA, [partitionA - 1, partitionA + PER_VOXEL]],
      [partitionB, [partitionB - 1, partitionB + PER_VOXEL]],
    ] as const) {
      void line;
      for (const f of faces) {
        c.box(doorX0 - 3, y0, f, doorX0, y0 + 42, f + 1, walnut);
        c.box(doorX1, y0, f, doorX1 + 3, y0 + 42, f + 1, walnut);
        c.box(doorX0 - 3, y0 + 39, f, doorX1 + 3, y0 + 42, f + 1, walnut);
        c.box(doorX0 - 4, y0 + 42, f, doorX1 + 4, y0 + 44, f + 1, walnut);
        for (const p of [doorX0 - 2, doorX1 + 1]) c.set(p, y0 + 40, f, brass);
        c.box(doorX0 - 4, y0, f, doorX0 - 1, y0 + 6, f + 1, oak);
        c.box(doorX1 + 1, y0, f, doorX1 + 4, y0 + 6, f + 1, oak);
      }
    }
    {
      // The parlour side of the stair opening: cased, with a fretwork valance under the head.
      const f = partitionB + PER_VOXEL;
      c.box(westIn, y0, f, stairX0 + 1, y0 + 45, f + 1, walnut);
      c.box(stairX1 - 1, y0, f, hallWallX + PER_VOXEL, y0 + 45, f + 1, walnut);
      c.box(westIn, y0 + 42, f, hallWallX + PER_VOXEL, y0 + 45, f + 1, walnut);
      for (let x = stairX0 + 1; x < stairX1 - 1; x++)
        for (let h = 35; h < 42; h++) {
          // Two-cell-wide diagonals so the fretwork is face-connected to its rails.
          const lattice = h === 35 || h === 41 || (x + h) % 6 <= 1 || (x - h + 600) % 6 <= 1;
          if (lattice) c.set(x, y0 + h, f, (x + h) % 8 === 0 ? brass : walnut);
        }
    }
    if (level === 0) {
      const f = rearIn;
      c.box(rearDoor[0] - 3, y0, f, rearDoor[0], y0 + 42, f + 1, walnut);
      c.box(rearDoor[1], y0, f, rearDoor[1] + 3, y0 + 42, f + 1, walnut);
      c.box(rearDoor[0] - 3, y0 + 39, f, rearDoor[1] + 3, y0 + 43, f + 1, walnut);
    }

    // ---- Dining room (ref 10): oval table, carved chairs, rug, china cabinet, gasolier.
    {
      const tx = X(5.2), tz = Z(1.8);
      rugPattern(c, tx - 26, y0, rearIn + 4, tx + 24, partitionA - 4, 11 + level);
      for (let dz = -10; dz <= 10; dz++)
        for (let dx = -15; dx <= 15; dx++) {
          const r = (dx / 15.5) ** 2 + (dz / 10.5) ** 2;
          if (r > 1) continue;
          c.set(tx + dx, y0 + 11, tz + dz, r > 0.86 ? walnut : oak);
          if (r > 0.8 && r <= 1) c.set(tx + dx, y0 + 10, tz + dz, walnut);
        }
      c.box(tx - 1, y0 + 1, tz - 1, tx + 2, y0 + 11, tz + 2, walnut);
      c.box(tx - 2, y0 + 4, tz - 2, tx + 3, y0 + 6, tz + 3, walnut);
      for (const [dx, dz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
        for (let r = 1; r <= 5; r++) c.set(tx + dx * r, y0 + (r > 3 ? 0 : 1), tz + dz * r, walnut);
      }
      const cloth = red;
      sideChair(c, tx - 26, y0, tz - 3, 'east', cloth);
      sideChair(c, tx + 20, y0, tz - 3, 'west', cloth);
      for (const dx of [-11, 4]) {
        sideChair(c, tx + dx, y0, tz - 19, 'south', cloth);
        sideChair(c, tx + dx, y0, tz + 13, 'north', cloth);
      }
      gasolier(c, tx, y0 + 56, tz, 6);
      // China cabinet against the rear wall: panelled cupboards, open shelves of plates, a crown.
      const k0 = X(2.8) + 3, k1 = k0 + 18;
      c.fill(k0, y0, rearIn, k1, y0 + 41, rearIn + 7, (x, h, z) => {
        const v = h - y0, u = x - k0;
        if (v < 15) return z === rearIn + 6 && (u % 9 === 0 || v === 1 || v === 14) ? oak : z === rearIn + 6 && u % 9 === 4 && v === 9 ? brass : walnut;
        if (v === 15) return walnut;
        if (v >= 38) return v === 40 || z < rearIn + 6 ? walnut : 0;
        const post = u === 0 || u === 17 || u === 8 || u === 9;
        if (post || z === rearIn) return walnut;
        if (v === 23 || v === 30) return z < rearIn + 5 ? walnut : 0;
        if (z === rearIn + 1 && (v === 24 || v === 31 || v === 16) && u % 4 !== 0) return 0;
        if (z === rearIn + 1 && v > 15 && v < 37 && (v - 16) % 7 < 5 && (u % 4 === 1 || u % 4 === 2)) return (v - 16) % 7 === 2 ? mint : cream;
        return z === rearIn + 6 ? 0 : 0;
      });
      for (let x = k0; x < k1; x++) for (const [h, d] of [[36, 6], [37, 6]]) c.set(x, y0 + h, rearIn + d, (x - k0) % 9 === 4 ? 0 : walnut);
      painting(c, 'x', X(1.0), X(2.8), y0 + 22, y0 + 37, partitionA - 1, 9);
    }

    // ---- Stair hall: runner and a brass sconce.
    rugPattern(c, hallWallX + 6, y0, stairZ0 + 3, doorX1 - 2, stairZ1 - 3, 23 + level);
    c.box(hallWallX + PER_VOXEL, y0 + 29, Z(6.0), hallWallX + PER_VOXEL + 1, y0 + 33, Z(6.0) + 1, brass);
    c.set(hallWallX + PER_VOXEL + 1, y0 + 31, Z(6.0), light);

    // ---- Parlour (ref 07, 08): settee under the side window, velvet armchair, lamp, rug, drapes.
    {
      const p0 = partitionB + PER_VOXEL;
      rugPattern(c, X(1.4), y0, p0 + 8, X(4.6), frontLine - 4, 31 + level);
      settee(c, westIn, y0, p0 + 4, 28, 'east', coral);
      // Armchair beside the hearth (ref 08), facing into the room.
      {
        const ax = X(5.0), az = p0 + 16;
        c.box(ax, y0, az, ax + 9, y0 + 3, az + 9, walnut);
        c.box(ax, y0 + 3, az, ax + 9, y0 + 6, az + 9, red);
        c.box(ax, y0 + 6, az, ax + 2, y0 + 10, az + 9, red);
        c.box(ax + 7, y0 + 6, az, ax + 9, y0 + 10, az + 9, red);
        c.box(ax, y0 + 6, az, ax + 9, y0 + 17, az + 2, red);
        for (const a of [ax, ax + 8]) c.box(a, y0 + 10, az + 2, a + 1, y0 + 11, az + 9, walnut);
        for (const [a, d] of [[ax, az], [ax + 8, az], [ax, az + 8], [ax + 8, az + 8]]) c.set(a, y0, d, black);
      }
      // Round side table with a shaded brass lamp, and a fern in a brass pot by the front.
      {
        const sxp = westIn + 16, szp = frontLine - 7;
        c.box(sxp - 3, y0 + 9, szp - 3, sxp + 4, y0 + 10, szp + 4, walnut);
        c.box(sxp, y0, szp, sxp + 1, y0 + 9, szp + 1, walnut);
        c.box(sxp - 2, y0, szp - 2, sxp + 3, y0 + 1, szp + 3, walnut);
        tableLamp(c, sxp, y0 + 10, szp);
        const fx = eastIn - 5, fz = frontLine - 6;
        c.box(fx - 2, y0, fz - 2, fx + 3, y0 + 4, fz + 3, brass);
        // A central crown and eight arching fronds, each walked one face-step at a time.
        for (let h = 4; h < 9; h++) c.set(fx, y0 + h, fz, pine);
        const fronds: Array<[number, number]> = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
        fronds.forEach(([dx, dz], k) => {
          let px = fx, pz = fz, ph = 8 - (k % 2);
          for (let r = 1; r <= 4; r++) {
            const nh = ph + (r === 1 ? 1 : r === 2 ? 0 : -1);
            if (dx) c.set((px += dx), y0 + ph, pz, k % 3 ? pine : olive);
            if (dz) c.set(px, y0 + ph, (pz += dz), k % 3 ? pine : olive);
            c.set(px, y0 + nh, pz, r === 4 ? olive : pine);
            ph = nh;
          }
        });
      }
      // Drapes in the corners of the bay opening, on a brass rod.
      for (const [d0, d1] of [[westIn, westIn + 6], [eastIn - 6, eastIn]]) {
        for (let x = d0; x < d1; x++)
          for (let h = 1; h < 50; h++) {
            const fold = (x + Math.floor(h / 7)) % 2 === 0;
            for (const zz of fold ? [frontLine - 4, frontLine - 3, frontLine - 2] : [frontLine - 3, frontLine - 2]) c.set(x, y0 + h, zz, (x + h) % 5 === 0 ? terracotta : coral);
          }
      }
      c.box(westIn, y0 + 50, frontLine - 3, eastIn, y0 + 51, frontLine - 2, brass);
    }

    // ---- Outside: corner boards, belt courses, window casings with hoods, sills and a door surround.
    const outsideSide = (x0: number, x1: number, sideX: number) => {
      // Corner boards at the rear corner and at the front post.
      c.box(x0, y0, rearIn - 6, x1, y0 + 60, rearIn - 2, trim);
      c.box(x0, y0, frontLine - 6, x1, y0 + 60, frontLine, trim);
      if (level > 0) c.box(x0, y0 - 1, rearIn - 2, x1, y0 + 2, frontLine - 6, trim);
      for (const w0 of sideWindows) {
        const w1 = w0 + 24;
        c.box(x0, y0 + 15, w0 - 2, x1, y0 + 45, w0, trim);
        c.box(x0, y0 + 15, w1, x1, y0 + 45, w1 + 2, trim);
        c.box(x0, y0 + 45, w0 - 2, x1, y0 + 48, w1 + 2, trim);
        c.box(sideX, y0 + 48, w0 - 3, sideX + 3 - (sideX === 0 ? 0 : 0), y0 + 50, w1 + 3, trim);
        for (let k = 0; k < 4; k++) c.box(sideX, y0 + 50 + k, w0 + 2 + k * 3, sideX + 3, y0 + 51 + k, w1 - 2 - k * 3, trim);
        c.box(sideX, y0 + 12, w0 - 3, sideX + 3, y0 + 15, w1 + 3, trim);
        for (const br of [w0, w1 - 1]) c.box(x0, y0 + 9, br, x1, y0 + 12, br + 1, trim);
        // Meeting rail and the upper sash bar.
        c.box(x0 + (sideX === 0 ? 1 : 0), y0 + 29, w0, x1 - (sideX === 0 ? 0 : 1), y0 + 31, w1, trim);
        c.box(x0 + (sideX === 0 ? 1 : 0), y0 + 31, w0 + 11, x1 - (sideX === 0 ? 0 : 1), y0 + 45, w0 + 13, trim);
      }
      if (level === floors - 1) {
        // Frieze, brackets and a moulded cornice under the eaves.
        c.box(x0, y0 + 52, rearIn - 2, x1, y0 + 57, frontLine - 6, trim);
        for (let zz = rearIn; zz < frontLine - 8; zz += 12) c.box(sideX, y0 + 54, zz, sideX + 3, y0 + 58, zz + 2, walnut);
        c.box(sideX, y0 + 57, rearIn - 3, sideX + 3, y0 + 60, frontLine - 6, trim);
      }
    };
    outsideSide(1, 3, 0);
    outsideSide(sx - 3, sx - 1, sx - 3);
    {
      // Rear wall: corner boards from the side pass, casings, a door hood or a balconette.
      const z0 = 1, z1 = 3;
      if (level > 0) c.box(X(0), y0 - 1, z0, X(7.6), y0 + 2, z1, trim);
      const [r0, r1] = rearWindow;
      c.box(r0 - 2, y0 + 12, z0, r0, y0 + 45, z1, trim);
      c.box(r1, y0 + 12, z0, r1 + 2, y0 + 45, z1, trim);
      c.box(r0 - 3, y0 + 45, 0, r1 + 3, y0 + 49, z1, trim);
      c.box(r0 - 3, y0 + 9, 0, r1 + 3, y0 + 12, z1, trim);
      c.box(r0, y0 + 28, z0 + 1, r1, y0 + 30, z1, trim);
      const [d0, d1] = rearDoor;
      c.box(d0 - 3, y0, z0, d0, y0 + 42, z1, trim);
      c.box(d1, y0, z0, d1 + 3, y0 + 42, z1, trim);
      if (level === 0) {
        c.box(d0 - 4, y0 + 42, 0, d1 + 4, y0 + 45, z1, trim);
        for (let k = 0; k < 5; k++) c.box(d0 - 2 + k * 2, y0 + 45 + k, 0, d1 + 2 - k * 2, y0 + 46 + k, z1, k === 4 ? walnut : trim);
        for (const br of [d0 - 4, d1 + 2]) c.box(br, y0 + 37, 0, br + 2, y0 + 42, z1, walnut);
      } else {
        c.box(d0 - 3, y0 + 39, z0, d1 + 3, y0 + 42, z1, trim);
        c.box(d0 - 1, y0, 0, d1 + 1, y0 + 1, z1, iron);
        for (let xx = d0 - 1; xx < d1 + 1; xx++) {
          if ((xx - d0) % 2 === 0) for (let h = 1; h < 14; h++) c.set(xx, y0 + h, 0, iron);
          c.set(xx, y0 + 14, 0, iron);
          c.set(xx, y0 + 8, 0, (xx - d0) % 4 === 1 ? brass : iron);
        }
        for (const e of [d0 - 1, d1]) for (let h = 1; h < 15; h++) c.set(e, y0 + h, 1, iron);
      }
      if (level === floors - 1) {
        c.box(X(0) - 2, y0 + 52, 1, X(7.6) + 2, y0 + 57, 3, trim);
        for (let xx = X(0); xx < X(7.6); xx += 12) c.box(xx, y0 + 54, 0, xx + 2, y0 + 58, 3, walnut);
        c.box(X(0) - 3, y0 + 57, 0, X(7.6) + 3, y0 + 60, 3, trim);
      }
    }
  }
  void sz;
}

interface StairPlan {
  stairX0: number;
  stairX1: number;
  /** Local z of the foot of the first flight, at the hall partition. */
  start: number;
  westIn: number;
  hallWallX: number;
  partitionB: number;
}

/**
 * The 20 cm dog-leg of `CityBuilder.stairs` (reversed) dressed in walnut: nosed treads, risers, a red
 * runner, a smooth plaster soffit under each flight, a wall string, turned balusters and rails on
 * the open sides, and a panelled newel with a lamp at the foot.
 */
function drawVictorianStair(c: FineCarver, y0: number, plan: StairPlan): void {
  const { stairX0, start: S } = plan;
  const flight1 = [stairX0, stairX0 + 24] as const;
  const flight2 = [stairX0 + 27, stairX0 + 51] as const;
  const runner = (x: number, x0: number) => {
    const u = x - x0;
    return u === 6 || u === 17 ? ochre : u > 6 && u < 17 ? red : 0;
  };
  for (let i = 0; i < 10; i++) {
    const T = 3 + 3 * i; // top of flight 1, step i
    const U = 60 - 3 * i; // top of flight 2, step i
    const z0 = S - 6 * i - 6, z1 = S - 6 * i;
    for (let x = flight1[0]; x < flight1[1]; x++) {
      const carpet = runner(x, flight1[0]);
      if (i < 9) for (let z = z0; z <= z1; z++) c.set(x, y0 + T, z, carpet || (z === z1 ? walnut : walnut));
      const below = i === 0 ? 0 : T - 3 + 1;
      for (let h = below; h < T; h++) c.set(x, y0 + h, z1, carpet || oak);
    }
    for (let x = flight2[0]; x < flight2[1]; x++) {
      const carpet = runner(x, flight2[0]);
      if (i > 0) for (let z = z0 - 1; z < z1; z++) c.set(x, y0 + U, z, carpet || walnut);
      const lower = i === 9 ? 30 : U - 3;
      for (let h = lower + 1; h < U; h++) c.set(x, y0 + h, z0 - 1, carpet || oak);
    }
  }
  // Soffits: lines under the lowest corners of each sawtooth, in cells (see the stair plan).
  for (let z = S - 60; z < S; z++) {
    const i = Math.floor((S - 1 - z) / 6);
    const bottom1 = 3 * i - 3;
    const line1 = Math.floor((S - 6 - z) / 2) - 3;
    for (let x = flight1[0]; x < flight1[1]; x++)
      for (let h = Math.max(0, line1 - 1); h < bottom1; h++) c.set(x, y0 + h, z, x === flight1[0] || x === flight1[1] - 1 ? walnut : cream);
    const bottom2 = 54 - 3 * i;
    const line2 = Math.floor((z - (S - 108)) / 2);
    for (let x = flight2[0]; x < flight2[1]; x++)
      for (let h = Math.max(0, line2 - 1); h < bottom2; h++) c.set(x, y0 + h, z, x === flight2[0] || x === flight2[1] - 1 ? walnut : cream);
    // Wall string beside flight 1, open strings on the inner side of both flights.
    const nose1 = 3 + Math.floor((S - z) / 2);
    for (let x = plan.westIn; x < flight1[0]; x++) for (let h = Math.max(0, line1 - 1); h < nose1 + 4; h++) c.set(x, y0 + h, z, walnut);
    for (let h = Math.max(0, line1 - 1); h < nose1 + 1; h++) c.set(flight1[1], y0 + h, z, walnut);
    const nose2 = 60 - Math.floor((S - 6 - z) / 2);
    for (let h = Math.max(0, line2 - 1); h < nose2 + 1; h++) c.set(flight2[0] - 1, y0 + h, z, walnut);
    // Turned balusters, two to a tread, and the rails.
    const onTread = (S - z) % 3 === 1;
    if (onTread) {
      for (let h = nose1 + 1; h < nose1 + 13; h++) c.set(flight1[1] + 1, y0 + h, z, h % 4 === 0 ? oak : walnut);
      for (let h = nose2 + 1; h < nose2 + 14; h++) c.set(flight2[0] - 1, y0 + h, z, h % 4 === 1 ? oak : walnut);
    }
    c.set(flight1[1], y0 + nose1 + 13, z, walnut);
    c.set(flight1[1] + 1, y0 + nose1 + 13, z, walnut);
    c.set(flight1[1] + 1, y0 + nose1 + 14, z, walnut);
    c.set(flight2[0] - 1, y0 + nose2 + 14, z, walnut);
    c.set(flight2[0] - 1, y0 + nose2 + 15, z, walnut);
    // A wall rail on brass brackets along the hall wall.
    c.set(flight2[1] - 1, y0 + nose2 + 13, z, walnut);
    if (z % 9 === 0) c.set(flight2[1] - 1, y0 + nose2 + 12, z, brass);
  }
  // Panelled newel at the foot of flight 1 with a bronze urn lamp (ref 09).
  const nx = flight1[1], nz = S - 5;
  for (let h = 0; h < 24; h++)
    for (let dx = 0; dx < 3; dx++)
      for (let dz = 0; dz < 3; dz++) {
        const panel = dx === 1 && dz === 1;
        c.set(nx + dx, y0 + h, nz + dz, h < 2 || h > 20 || h === 11 ? walnut : panel ? oak : walnut);
      }
  c.box(nx, y0 + 24, nz, nx + 3, y0 + 26, nz + 3, iron);
  c.box(nx + 1, y0 + 26, nz + 1, nx + 2, y0 + 29, nz + 2, brass);
  c.box(nx, y0 + 29, nz, nx + 3, y0 + 32, nz + 3, light);
  // Landing: plaster ceiling underneath and a balustrade on its open hall edge.
  const landing0 = S - 87, landing1 = S - 60;
  for (let z = landing0; z < landing1; z++) for (let x = flight1[0]; x < flight2[1]; x++) c.set(x, y0 + 23, z, cream);
  for (let z = landing0; z < landing1; z++) {
    if (c.world(plan.hallWallX, y0 + 5, z)) continue;
    if (z % 2 === 0) for (let h = 31; h < 44; h++) c.set(flight2[1] - 1, y0 + h, z, h % 4 === 0 ? oak : walnut);
    c.set(flight2[1] - 1, y0 + 44, z, walnut);
  }
}

// -------------------------------------------------------------------------------- paper lanterns

/**
 * A red paper lantern hanging from the cell above `top`: a brass hook and cap, a ribbed body lit from
 * inside, a brass foot and a gold tassel. `radius` 3 is a wall lantern, 4 a street lantern.
 */
function paperLantern(set: (x: number, y: number, z: number, m: number) => void, x: number, top: number, z: number, radius: 3 | 4): void {
  const body = radius === 4 ? 9 : 7;
  for (let h = top - 2; h <= top; h++) set(x, h, z, brass);
  for (let h = top - 2 - body; h < top - 2; h++) {
    const cap = h === top - 3 || h === top - 2 - body;
    const r = cap ? radius - 2 : h === top - 4 || h === top - 1 - body ? radius - 1 : radius;
    for (let dz = -radius; dz <= radius; dz++)
      for (let dx = -radius; dx <= radius; dx++) {
        const q = dx * dx + dz * dz;
        if (q > r * r + 1) continue;
        const shell = q > (r - 1) * (r - 1);
        set(x + dx, h, z + dz, cap ? brass : shell && (dx + dz + 16) % 3 !== 1 ? red : light);
      }
  }
  for (let h = top - 7 - body; h < top - 2 - body; h++) set(x, h, z, h === top - 7 - body ? red : gold);
}

// ---------------------------------------------------------------------------- commercial facades

/** Lot data a commercial facade needs. */
export interface CommercialLot {
  id: number;
  purpose: string;
  x: number;
  z: number;
  east: number;
  south: number;
  base: number;
  floors: number;
}

export const FACE_SIDES: readonly FaceSide[] = ['south', 'north', 'east', 'west'];

/** Window bays of one lot face in metres from the lot corner on the street viewer's left. */
export interface FaceLayout {
  side: FaceSide;
  /** Corner to corner along the face. */
  length: number;
  bays: Array<{ centre: number; half: number }>;
  /** Bay holding the street door at ground level. */
  entry: number;
}

const snapMetres = (metres: number) => Math.round(metres * 5) / 5;

/**
 * Bays of a face, laid out in the face's own frame so the shell behind it and a template shared by
 * the opposite face (turned half a turn) agree cell for cell.
 */
export function faceLayout(lot: CommercialLot, side: FaceSide): FaceLayout {
  const length = side === 'north' || side === 'south' ? lot.east - lot.x : lot.south - lot.z;
  const count = Math.max(2, Math.floor(length / 3));
  const bays = Array.from({ length: count }, (_, i) => ({
    centre: snapMetres(((i + 0.5) * length) / count),
    half: snapMetres(length / count / 2 - 0.6),
  }));
  return { side, length, bays, entry: Math.floor(count / 2) };
}

/** Survey coordinate along the face axis of face-frame distance `u`. */
export function alongFace(lot: CommercialLot, side: FaceSide, u: number): number {
  switch (side) {
    case 'south':
      return lot.x + u;
    case 'north':
      return lot.east - u;
    case 'east':
      return lot.south - u;
    default:
      return lot.z + u;
  }
}

/** Survey box between face-frame distances `u0..u1`, heights `y0..y1` and outward offsets `o0..o1`. */
export function faceBox(lot: CommercialLot, side: FaceSide, u0: number, y0: number, u1: number, y1: number, o0: number, o1: number) {
  const a = alongFace(lot, side, u0), c = alongFace(lot, side, u1);
  const lo = Math.min(a, c), hi = Math.max(a, c);
  switch (side) {
    case 'south':
      return [lo, y0, lot.south + o0, hi, y1, lot.south + o1] as const;
    case 'north':
      return [lo, y0, lot.z - o1, hi, y1, lot.z - o0] as const;
    case 'east':
      return [lot.east + o0, y0, lo, lot.east + o1, y1, hi] as const;
    default:
      return [lot.x - o1, y0, lo, lot.x - o0, y1, hi] as const;
  }
}

type FacadeStyle = 'edwardian' | 'gallery' | 'chinatown';

interface FaceDesign {
  style: FacadeStyle;
  /** Face length in cells, corner to corner. */
  length: number;
  floors: number;
  /** Bays in cells: centre and half width. */
  bays: Array<[number, number]>;
  entry: number;
  /** A glazed shopfront at street level. */
  shop: boolean;
  /** A street face (north or south) that carries awnings, balconies and blade signs. */
  street: boolean;
  wall: number;
  seed: number;
}

/** Outward reach, in cells, of the deepest band that wraps a corner, per style. */
const CORNER_REACH: Record<FacadeStyle, number> = { edwardian: 6, gallery: 6, chinatown: 10 };
/** Outward reach of a street slab (awnings, balconies, blade signs) and of a side slab. */
const STREET_REACH: Record<FacadeStyle, number> = { edwardian: 13, gallery: 7, chinatown: 10 };
// Chinatown's alley faces stay shallow: rays cross the empty part of a fine volume's box cell by
// cell, and in a 4.4 m alley a deep box would hold most of the alley's air.
const SIDE_REACH: Record<FacadeStyle, number> = { edwardian: 7, gallery: 7, chinatown: 4 };
/** Rise above the roof line: parapet and coping. */
const PARAPET_CELLS = 14;

/**
 * Dresses one face of a commercial lot whose outer 20 cm wall layer the lot builder left empty.
 * Edwardian brick (refs: the brick terraces of the Bell Exchange key frame): rubbed-brick piers, stone
 * belt courses and quoins, double-hung sashes with divided upper lights, stone sills on corbels,
 * flat arches with keystones and segmental arches on the top floor, a bracketed and dentilled
 * cornice under a panelled parapet, and a timber shopfront with bulkheads, transom lights, a
 * lettered fascia and a striped awning. Chinatown (Grant Avenue): stucco with vermilion columns on
 * stone plinths, gold-lettered signboards, a jade-tiled pent eave on stepped brackets with upturned
 * ends, lattice transoms, wrought-iron balconies with hanging lanterns, a blade sign and a tiled
 * cornice.
 */
export function commercialFacades(b: CityBuilder, lot: CommercialLot, wall: number): void {
  const style: FacadeStyle = lot.purpose === 'shop' ? 'chinatown' : lot.purpose === 'gallery' ? 'gallery' : 'edwardian';
  const roof = lot.base + 4 * lot.floors;
  for (const side of FACE_SIDES) {
    const layout = faceLayout(lot, side);
    const street = side === 'north' || side === 'south';
    const extension = street ? CORNER_REACH[style] : 0;
    const depth = 3 + (street ? STREET_REACH : SIDE_REACH)[style];
    const design: FaceDesign = {
      style,
      length: cells(layout.length),
      floors: lot.floors,
      bays: layout.bays.map(({ centre, half }) => [cells(centre), cells(half)]),
      entry: layout.entry,
      shop: lot.purpose !== 'gallery',
      street,
      wall,
      seed: style === 'chinatown' ? lot.id : 0,
    };
    // Along the face a street slab reaches past both corners to carry the mitred bands; a side slab
    // fits between the street slabs' corner columns.
    const start = street ? -extension * FINE_CELL_M : 0.2;
    const span = street ? design.length + 2 * extension : design.length - 2 * PER_VOXEL;
    const height = cells(roof - lot.base) + PARAPET_CELLS + (style === 'chinatown' ? 1 : 0);
    const minimum = Math.min(alongFace(lot, side, start), alongFace(lot, side, start + span * FINE_CELL_M));
    const edge = side === 'south' ? lot.south : side === 'north' ? lot.z : side === 'east' ? lot.east : lot.x;
    const placement = facePlacement(side, edge, minimum, lot.base, depth);
    const key = `face:${style}:${design.length}:${lot.floors}:${street}:${design.wall}:${design.seed % 4}:${span}`;
    const volume = fineTemplate(b, key, [span, height, depth], placement, (c) => drawCommercialFace(c, design, street ? extension : -PER_VOXEL));
    // Chinatown's dense blocks drop their faces sooner, alley faces soonest, to keep the district
    // within the renderer's table of fine volumes.
    const cull = style !== 'chinatown' ? CULL_FACADE_M : street ? CULL_CHINATOWN_STREET_M : CULL_ALLEY_FACE_M;
    placeFine(b, 'facade', volume, placement, cull, lot.id);
  }
  if (style === 'chinatown' && lot.floors > 1) fireEscape(b, lot);
}

/**
 * One face. `offset` is the cell index of the face corner in the slab: a street slab starts
 * `offset` cells before it, a side slab 3 cells after it (offset -3).
 */
function drawCommercialFace(c: FineCarver, d: FaceDesign, offset: number): void {
  const L = d.length;
  const top = 60 * d.floors;
  const lx = (u: number) => u + offset;
  /** Face box: along `u0..u1`, height `h0..h1`, outward `o0..o1` (o = -3..-1 is the wall layer). */
  const F = (u0: number, h0: number, o0: number, u1: number, h1: number, o1: number, m: number) => c.box(lx(u0), h0, o0 + 3, lx(u1), h1, o1 + 3, m);
  const at = (u: number, h: number, o: number, m: number) => c.set(lx(u), h, o + 3, m);
  const behind = (u: number, h: number) => c.probe(lx(u), h, -2);
  const corners = offset > 0;
  /**
   * A horizontal band `depth` cells proud of the wall, mitred round both corners of a street slab.
   * `material(u, h, k)` may vary it; k is the outward distance of the cell.
   */
  const band = (h0: number, h1: number, depth: number, material: (u: number, h: number, k: number) => number) => {
    for (let h = h0; h < h1; h++)
      for (let o = -3; o < depth; o++) {
        for (let u = 0; u < L; u++) {
          const m = material(u, h, o);
          if (m) at(u, h, o, m);
        }
        if (!corners) continue;
        for (let k = 0; k < Math.min(depth, offset); k++) {
          // Left corner: cell u = -1 - k is k cells beyond the side wall, and a cell beyond both
          // walls takes the larger distance (a mitre). The right corner mirrors it.
          const m = material(-1, h, Math.max(k, o));
          if (!m) continue;
          at(-1 - k, h, o, m);
          at(L + k, h, o, m);
        }
      }
  };
  const brickWall = d.wall === brick || d.wall === clay;
  const accentStone = d.style === 'chinatown' ? cream : stone;

  // ---- The wall layer, its openings read from the 20 cm shell behind it.
  F(0, 0, -3, L, top + 12, 0, d.wall);
  for (let u = 0; u < L; u++)
    for (let h = 0; h < top; h++) {
      const m = behind(u, h);
      if (!m) F(u, h, -3, u + 1, h + 1, 0, 0);
      else if (m === glass || m === warm) F(u, h, -3, u + 1, h + 1, 0, 0);
    }
  // Rubbed-brick piers and rustication: shallow recesses that read at a distance.
  if (d.style === 'gallery') {
    // A rusticated stone ground storey.
    for (let u = 0; u < L; u++) for (let h = 0; h < 58; h++) if (c.get(lx(u), h, 2)) F(u, h, -3, u + 1, h + 1, 0, h % 6 === 0 ? 0 : stone);
    for (let u = 0; u < L; u++) for (let h = 0; h < 58; h += 6) if (c.get(lx(u), h, 1)) at(u, h, -2, stone);
  }

  const sides = d.bays.map(([centre, half]) => [centre - half, centre + half] as const);
  // Bay boundaries: the corners and the piers between bays.
  const piers = [0, ...sides.slice(1).map(([left], i) => (sides[i][1] + left) >> 1), L];

  for (let level = 0; level < d.floors; level++) {
    const h0 = 60 * level;
    const ground = level === 0;
    d.bays.forEach(([centre, half], i) => {
      const [left, right] = sides[i];
      if (ground && i === d.entry) {
        drawEntry(centre, h0);
        return;
      }
      if (ground && d.shop) drawShopfront(left, right, centre, i);
      else drawWindow(left, right, centre, h0, level === d.floors - 1, i + level);
    });
    if (level > 0) {
      // Belt course at the floor line with a drip.
      if (d.style === 'chinatown') continue;
      band(h0 - 2, h0 + 2, 1, () => accentStone);
      band(h0 + 1, h0 + 2, 2, (_u, _h, k) => (k <= 1 ? accentStone : 0));
    }
  }
  if (d.style !== 'chinatown') {
    // Base course under a non-shop ground floor; under a shopfront the bulkheads carry it.
    if (!d.shop) band(0, 6, 1, (u, h) => (behind(Math.max(0, Math.min(L - 1, u)), h) ? stone : 0));
    drawEdwardianCornice();
    if (brickWall) drawQuoins();
  } else drawChinatown();

  function drawWindow(left: number, right: number, centre: number, h0: number, topFloor: boolean, n: number) {
    const s = h0 + 15, t = h0 + 45;
    const width = right - left;
    const arched = d.style === 'gallery' || topFloor;
    const rise = arched ? Math.max(3, Math.round(width / 6)) : 0;
    const head = (u: number) => t + (arched ? Math.round(rise * (1 - ((u + 0.5 - centre) / (width / 2)) ** 2)) : 0);
    const pane = n % 3 === 0 && d.seed % 2 === 0 ? warm : glass;
    const frame = d.style === 'chinatown' ? red : trim;
    for (let u = left; u < right; u++) {
      const hu = head(u);
      // Clear the opening up to the arch and glaze it against the coarse glass behind.
      F(u, s, -3, u + 1, hu, 0, 0);
      F(u, s, -3, u + 1, hu, -2, pane);
      for (let h = s; h < hu; h++) {
        const edge = u < left + 2 || u >= right - 2 || h < s + 2 || h >= hu - 2;
        const middle = (s + t) >> 1;
        const meeting = h === middle || h === middle - 1;
        const pair = width >= 27 && Math.abs(u + 0.5 - centre) < 1.6;
        // Divided upper lights: three to a sash.
        const lights = width >= 27 ? 6 : 3;
        const thirds = h > middle && Math.floor(((u - left) * lights) / width) !== Math.floor(((u + 1 - left) * lights) / width);
        const lattice = d.style === 'chinatown' && h >= t - 9 && h < hu - 2 && ((u + h) % 4 === 0 || (u - h + 400) % 4 === 0 || (u + h) % 4 === 1);
        if (edge || meeting || pair || thirds || lattice) at(u, h, -2, lattice && !edge && !pair ? (((u + h) >> 2) % 3 === 0 ? brass : red) : frame);
        if (pair) at(u, h, -1, frame);
      }
    }
    if (d.style === 'chinatown') {
      // Stucco surround one cell proud.
      for (let u = left - 2; u < right + 2; u++)
        for (let h = s - 2; h < head(Math.max(left, Math.min(right - 1, u))) + 2; h++) {
          const inside = u >= left && u < right && h >= s && h < head(u);
          if (!inside) at(u, h, 0, trim);
        }
      F(left - 3, s - 3, -3, right + 3, s - 1, 1, stone);
      return;
    }
    // Stone sill on two corbels.
    F(left - 2, s - 3, -3, right + 2, s, 1, stone);
    F(left - 2, s - 1, 1, right + 2, s, 2, 0);
    F(left - 2, s - 6, -3, left, s - 3, 0, stone);
    F(right, s - 6, -3, right + 2, s - 3, 0, stone);
    if (arched) {
      // Segmental arch of brick on edge, with a stone keystone.
      for (let u = left - 3; u < right + 3; u++) {
        const hu = head(Math.max(left, Math.min(right - 1, u)));
        const ring = u < left || u >= right ? t : hu;
        for (let h = ring; h < hu + 4; h++) at(u, h, -1, brickWall ? clay : stone);
        for (let h = ring; h < hu + 4; h++) at(u, h, 0, (u - left) % 5 === 0 ? 0 : brickWall ? clay : stone);
      }
      F(centre - 2, head(centre) - 1, -3, centre + 2, head(centre) + 6, 2, stone);
    } else {
      // Flat arch: a stone lintel with joints and a raised keystone.
      for (let u = left - 3; u < right + 3; u++) for (let h = t; h < t + 5; h++) at(u, h, 0, (u - centre) % 4 === 0 ? 0 : stone);
      F(left - 3, t, -3, right + 3, t + 5, 0, stone);
      F(centre - 2, t - 1, -3, centre + 2, t + 7, 2, stone);
    }
  }

  function drawShopfront(left: number, right: number, centre: number, i: number) {
    const chinatown = d.style === 'chinatown';
    const frame = chinatown ? red : walnut;
    const panel = chinatown ? brass : oak;
    // Bulkhead with a raised panel, display glass with a sash bar, a transom bar and prism lights.
    F(left, 0, -3, right, 9, -1, frame);
    F(left, 0, -1, right, 9, 0, 0);
    for (let u = left + 2; u < right - 2; u++) for (let h = 2; h < 7; h++) if (u === left + 2 || u === right - 3 || h === 2 || h === 6) at(u, h, -1, panel);
    F(left, 9, -3, right, 10, 0, trim);
    F(left, 10, -3, right, 36, -2, (i + d.seed) % 4 === 1 ? warm : glass);
    for (let u = left; u < right; u++)
      for (let h = 10; h < 36; h++) if (u < left + 2 || u >= right - 2 || (right - left >= 24 && Math.abs(u + 0.5 - centre) < 1)) at(u, h, -2, frame);
    F(left, 36, -3, right, 38, -1, frame);
    F(left, 38, -3, right, 45, -2, glass);
    for (let u = left; u < right; u++)
      for (let h = 38; h < 45; h++) {
        const bar = (u - left) % 5 === 0 || u === right - 1 || h === 44;
        const fret = chinatown && ((u + h) % 3 === 0);
        if (bar || fret) at(u, h, -2, chinatown && fret && !bar ? brass : frame);
      }
    if (!chinatown && d.street) awning(left, right);
  }

  function drawEntry(centre: number, h0: number) {
    const frame = d.style === 'chinatown' ? red : walnut;
    // Panelled jamb linings in the reveal, a casing, a glazed transom and a hood.
    const left = centre - 18, right = centre + 18;
    for (let h = h0; h < h0 + 42; h++)
      for (const u of [left, right - 1]) for (let o = -3; o < 0; o++) if (!behind(u, h) && !c.world(lx(u), h, o + 3)) at(u, h, o, frame);
    F(left - 3, h0, -3, left, h0 + 46, 1, frame);
    F(right, h0, -3, right + 3, h0 + 46, 1, frame);
    F(left - 3, h0 + 42, -3, right + 3, h0 + 46, 1, frame);
    F(left, h0 + 42, -3, right, h0 + 45, -2, glass);
    for (let u = left; u < right; u += 6) F(u, h0 + 42, -2, u + 1, h0 + 45, -1, frame);
    F(left - 4, h0 + 46, -3, right + 4, h0 + 48, 2, d.style === 'chinatown' ? brass : stone);
  }

  function awning(left: number, right: number) {
    // Striped canvas on iron arms, sloping from under the fascia, with a scalloped valance.
    const reach = 11;
    const slope = (k: number) => 46 - Math.round(k * 0.6);
    for (let u = left - 2; u < right + 2; u++) {
      const stripe = Math.floor((u - left + 2) / 4) % 2 === 0 ? red : cream;
      for (let k = 0; k <= reach; k++) {
        const h = slope(k);
        F(u, h, k, u + 1, h + 2, k + 1, stripe);
      }
      const h = slope(reach);
      F(u, h - (u % 4 < 2 ? 5 : 4), reach, u + 1, h, reach + 1, stripe);
    }
    for (const u of [left - 1, right]) {
      let last = 36;
      for (let k = 0; k <= reach - 1; k++) {
        const h = 36 + Math.round(k * 0.4);
        F(u, Math.min(last, h), k, u + 1, Math.max(last, h) + 1, k + 1, iron);
        last = h;
      }
    }
  }

  function drawEdwardianCornice() {
    // Fascia of the shopfront: a lettered board across the face under a moulded cap.
    if (d.shop) {
      // Timber pilasters with moulded bases and capitals between the shop bays.
      for (const p of piers) {
        F(Math.max(0, p - 3), 0, -3, Math.min(L, p + 3), 46, 1, walnut);
        F(Math.max(0, p - 4), 0, -3, Math.min(L, p + 4), 4, 2, walnut);
        F(Math.max(0, p - 4), 42, -3, Math.min(L, p + 4), 46, 2, trim);
      }
      band(46, 56, 1, () => walnut);
      band(56, 58, 2, () => trim);
      lettering(46, 56, 1, brass);
    }
    // Frieze, dentils, bed mould, corona and cymatium; modillions under the corona.
    band(top - 4, top - 2, 1, (u, _h, k) => (k < 0 || (u >= 0 ? u % 3 : k % 3) < 2 ? trim : 0));
    band(top - 2, top - 1, 2, () => trim);
    band(top - 1, top, 3, () => stone);
    band(top, top + 1, 4, () => stone);
    band(top + 1, top + 2, 5, () => trim);
    band(top + 2, top + 4, 6, () => trim);
    band(top + 4, top + 5, 5, () => stone);
    for (let u = 4; u < L - 4; u += 9) F(u, top - 4, -3, u + 2, top + 1, 4, trim);
    // Parapet panels over the bays and a stone coping.
    for (const [left, right] of sides) F(left, top + 7, -1, right, top + 10, 0, 0);
    band(top + 12, top + PARAPET_CELLS, 1, () => stone);
  }

  function drawQuoins() {
    // Alternating long and short stones at both corners, wrapping onto the side face.
    for (let h = 0; h < top; h += 6) {
      const long = (h / 6) % 2 === 0 ? 9 : 6;
      if (d.shop && h < 46) continue;
      F(0, h, -3, long, h + 5, 0, stone);
      F(L - long, h, -3, L, h + 5, 0, stone);
      if (corners)
        for (let o = -3; o < 1; o++) {
          F(-1, h, o, 0, h + 5, o + 1, stone);
          F(L, h, o, L + 1, h + 5, o + 1, stone);
        }
    }
  }

  /** Gold relief lettering, a block of strokes per character, centred on each bay. */
  function lettering(h0: number, h1: number, o: number, m: number) {
    const rows = h1 - h0 - 4;
    for (const [centre, half] of d.bays) {
      const glyphs = Math.max(2, Math.floor((half * 2 - 6) / 6));
      const start = centre - Math.floor((glyphs * 6 - 1) / 2);
      for (let g = 0; g < glyphs; g++)
        for (let col = 0; col < 4; col++)
          for (let row = 0; row < rows; row++) {
            const stem = col === 0 || col === 3 || row === 0 || row === rows - 1 || row === rows >> 1;
            if (stem && hash3(g + centre, row >> 1, col, d.seed + 7) > 0.3) at(start + g * 6 + col, h0 + 2 + row, o, m);
          }
    }
  }

  function drawChinatown() {
    // Vermilion columns on stone plinths at the corners and between the street-level bays.
    for (const p of piers) {
      const u0 = Math.max(0, p - 3), u1 = Math.min(L, p + 3);
      F(u0, 0, -3, u1, 52, 1, red);
      F(Math.max(0, p - 4), 0, -3, Math.min(L, p + 4), 5, 2, stone);
      F(u0, 40, -3, u1, 42, 2, brass);
      // Stepped dougong brackets carrying the eave.
      F(u0, 52, -3, u1, 55, 2, brass);
      F(u0 - 1, 55, -3, u1 + 1, 58, d.street ? 4 : 3, red);
      F(u0 - 2, 58, -3, u1 + 2, 60, d.street ? 6 : 4, mint);
    }
    // Signboard: red with a brass border and gold characters.
    band(45, 56, 1, (_u, h, k) => (h === 45 || h === 55 || k === 0 ? brass : red));
    lettering(45, 56, 1, gold);
    const eave = (base: number, reach: number) => {
      // Jade tile pent roof: pans, raised cover ribs every fourth cell and upturned ends.
      band(base - 2, base + 14, reach, (u, h, k) => {
        // The upturned ends rise with the distance out, at most a cell per cell, so the tiles stay joined.
        const end = u < 0 ? 0 : Math.min(u, L - 1 - u);
        const lift = Math.round(Math.max(0, 1 - end / 14) ** 2 * 5 * Math.max(0, k) / reach);
        const crest = base + 7 - Math.floor(Math.max(0, k) * 0.65) + lift;
        if (k < 0) return h < base + 8 && h >= base ? red : 0;
        const rib = (u < 0 ? k : u) % 4 === 0;
        if (h > crest + (rib ? 1 : 0) || h < crest - 2) return 0;
        if (k === reach - 1 && h === crest - 2) return brass;
        return h === crest - 2 ? red : rib && h > crest - 1 ? mint : (u < 0 ? k : u) % 4 === 2 && h === crest - 1 ? tile : mint;
      });
    };
    if (d.floors > 1 && d.street) eave(56, 10);
    for (let level = 1; level < d.floors; level++) {
      const h0 = 60 * level;
      if (!d.street) continue;
      d.bays.forEach(([centre], i) => {
        const [left, right] = sides[i];
        balcony(left - 2, right + 2, centre, h0, i);
      });
    }
    // Blade sign on the left end of a street face, across the upper floors.
    if (d.street && d.floors > 1) {
      const u0 = 3;
      const lo = 66, hi = 60 * d.floors - 8;
      for (let h = lo; h < hi; h++)
        for (let k = 1; k < 10; k++) {
          const border = h === lo || h === hi - 1 || k === 1 || k === 9;
          const glyph = !border && k > 2 && k < 8 && (h - lo) % 9 > 1 && hash3(k, h, d.seed, 3) > 0.35;
          F(u0, h, k - 1, u0 + 2, h + 1, k, border ? brass : glyph ? gold : red);
        }
      for (const h of [lo - 1, hi]) F(u0, h, -3, u0 + 2, h + 1, 10, iron);
    }
    // Tiled cornice, a red frieze with gilt studs and a parapet with a jade coping.
    band(top - 6, top, 1, (u, h, k) => (k === 0 && h === top - 3 && (u < 0 ? 0 : u % 4) === 1 ? brass : k < 0 ? red : 0));
    eave(top, d.street ? 8 : 4);
    band(top + 9, top + 12, 0, (_u, h) => (h === top + 10 ? brass : 0));
    band(top + 12, top + PARAPET_CELLS + 1, 1, (_u, h) => (h === top + 14 ? tile : mint));
  }

  function balcony(left: number, right: number, centre: number, h0: number, i: number) {
    const reach = 7;
    F(left, h0 - 1, -3, right, h0 + 1, reach, iron);
    for (let u = left; u < right; u++)
      for (let h = h0 + 1; h < h0 + 16; h++) {
        const post = (u - left) % 3 === 0 || u === right - 1;
        const rail = h === h0 + 1 || h === h0 + 15 || h === h0 + 8;
        if (post || rail) at(u, h, reach - 1, h === h0 + 8 && (u - left) % 3 === 1 ? brass : iron);
      }
    for (const u of [left, right - 1]) for (let k = 0; k < reach; k++) for (const h of [h0 + 8, h0 + 15]) at(u, h, k, iron);
    for (const u of [left, right - 1]) for (let k = 0; k < reach; k += 3) for (let h = h0 + 1; h < h0 + 15; h++) at(u, h, k, iron);
    // A paper lantern under the balcony on a short chain.
    if (i % 2 === 0) paperLantern((u, h, k, m) => at(u, h, k, m), centre, h0 - 2, 4, 3);
  }


}

/** The fire escape on the east face of a Chinatown shop, as its own shared volume beside the shallow alley face. */
function fireEscape(b: CityBuilder, lot: CommercialLot): void {
  // Cells: x 0 .. 2 are the wall layer and x 3 .. 27 the decks; z runs south from the first edging cell.
  const first = 3;
  const dims: [number, number, number] = [PER_VOXEL + 25, 60 * (lot.floors - 1) + 17, 147 - first];
  const placement: FinePlacement = { origin: [lot.east - 0.2, lot.base, lot.z + 0.2 + first * FINE_CELL_M], turns: 0 };
  const volume = fineTemplate(b, `fire-escape:${lot.floors}`, dims, placement, (c) =>
    drawFireEscape((x, y, z, m) => c.set(x + PER_VOXEL, y, z - first, m), lot.floors),
  );
  placeFine(b, 'facade', volume, placement, CULL_FIRE_ESCAPE_M, lot.id);
}

/**
 * Galvanized railings, stringers, handrails and wall brackets round the 20 cm fire-escape decks and
 * flights on the east face of a Chinatown shop, which stay coarse for footing. `put` takes cells east
 * of the lot line (x), up from the lot base (y) and south of the lot's north line plus 20 cm (z).
 */
function drawFireEscape(put: (x: number, y: number, z: number, m: number) => void, floors: number): void {
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, m: number) => {
    for (let z = z0; z < z1; z++) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) put(x, y, z, m);
  };
  for (let level = 1; level < floors; level++) {
    const deck = 60 * level;
    // Edging on the deck's outer face, a three-rail balustrade round its open sides.
    box(24, deck - 3, 3, 25, deck, 96, steel);
    for (let z = 3; z < 96; z++)
      for (let h = deck; h < deck + 16; h++) {
        const rail = h === deck || h === deck + 8 || h === deck + 15;
        if (rail || (z - 3) % 4 === 0 || z === 95) put(23, h, z, steel);
      }
    for (const z of [3, 95])
      for (let x = 0; x < 24; x++) for (let h = deck; h < deck + 16; h++) if (h === deck + 8 || h === deck + 15 || x % 4 === 0) put(x, h, z, steel);
    // Raking wall brackets under the deck.
    for (const z of [9, 90])
      for (let x = 0; x < 23; x++) {
        const h = deck - 18 + Math.round((x * 15) / 22);
        box(x, h, z, x + 1, h + 2, z + 1, iron);
      }
    // The flight below the deck: an outer stringer, a stepped handrail and a baluster per tread.
    for (let z = 97; z < 147; z++) {
      const tread = deck - 3 * Math.floor((z - 27) / 6);
      box(21, tread - 6, z, 22, tread, z + 1, steel);
      const rail = deck + 13 - Math.floor((z - 27) / 2);
      box(21, rail, z, 22, rail + 2, z + 1, steel);
      if ((z - 27) % 6 === 3) box(21, tread, z, 22, rail, z + 1, steel);
    }
  }
}

// --------------------------------------------------------------------------------- Lantern Gate

/** A gate-hall roof as a survey rectangle [x, z, east, south]; the ridge runs along the longer side. */
export type RoofRectangle = readonly [number, number, number, number];

/** The ring of halls round the tea court, and the tea-stall roof in its south-east corner. */
export const GATE_ROOFS: readonly RoofRectangle[] = [
  [80, 24, 112, 28],
  [80, 42, 112, 46],
  [80, 28, 86, 42],
  [106, 28, 112, 42],
  [100, 38, 106, 42],
];
/** Eaves reach this far past each rectangle. */
export const GATE_EAVE_M = 0.8;
const GATE_ROOF_FOOT = 11.8;
/** Cull distance of the Lantern Gate's roofs and arcades. */
export const CULL_GATE_M = 50;
/** The court colonnade is enclosed by the halls and is seen only from the court or over a roof. */
export const CULL_COURT_M = 24;
const GATE_ROOF_TOP = 16.8;

/**
 * Height of the swept tile surface of a gate roof at survey (x, z), or -Infinity beyond its eaves: a
 * concave sweep from the eave to the ridge, with the eave corners kicked up at both ends.
 */
export function gateRoofSurface(rect: RoofRectangle, x: number, z: number): number {
  const [a, c, e, d] = rect;
  const horizontal = e - a > d - c;
  const width = horizontal ? d - c : e - a;
  const run = horizontal ? e - a : d - c;
  const across = horizontal ? z - c : x - a;
  const along = horizontal ? x - a : z - c;
  const o = GATE_EAVE_M;
  if (across < -o || across > width + o || along < -o || along > run + o) return -Infinity;
  const ridge = 1 - Math.abs(across - width / 2) / (width / 2 + o);
  const end = Math.min(along + o, run + o - along);
  const kick = Math.max(0, 1 - end / 2) ** 2 * 0.9 * (1 - ridge);
  return 13.4 + (horizontal ? 1.6 : 1.2) * ridge ** 1.6 + kick;
}

/** Top of the 20 cm roof core under the tiles of the voxel column at survey (x, z), its min corner. */
export function gateRoofCore(rect: RoofRectangle, x: number, z: number): number {
  let lowest = Infinity;
  for (const [u, v] of [[0, 0], [0.2, 0], [0, 0.2], [0.2, 0.2], [0.1, 0.1]]) lowest = Math.min(lowest, gateRoofSurface(rect, Math.min(x + u, x + 0.199), Math.min(z + v, z + 0.199)));
  return Math.floor((lowest - 0.2) * 5) / 5;
}

/**
 * Jade tile roofs of the gate halls over their 20 cm cores: pan tiles under raised cover ribs, a
 * brass-capped ridge with curled horns, round drip ends on a red fascia, rafter ends in the eaves and
 * stepped dougong brackets on every column.
 */
export function gateRoof(b: CityBuilder, rect: RoofRectangle): void {
  const [a, c, e, d] = rect;
  const o = GATE_EAVE_M;
  const placement: FinePlacement = { origin: [a - o, GATE_ROOF_FOOT, c - o], turns: 0 };
  const dims: [number, number, number] = [cells(e - a + 2 * o), cells(GATE_ROOF_TOP - GATE_ROOF_FOOT), cells(d - c + 2 * o)];
  const horizontal = e - a > d - c;
  const volume = fineTemplate(b, `gate-roof:${e - a}:${d - c}`, dims, placement, (carver) => {
    const [sx, sy, sz] = dims;
    const survey = (lx: number, lz: number) => [a - o + (lx + 0.5) * FINE_CELL_M, c - o + (lz + 0.5) * FINE_CELL_M] as const;
    const height = (y: number) => Math.round((y - GATE_ROOF_FOOT) * FINE_CELLS_PER_METRE);
    const width = horizontal ? d - c : e - a;
    const run = horizontal ? e - a : d - c;
    for (let lz = 0; lz < sz; lz++)
      for (let lx = 0; lx < sx; lx++) {
        const [x, z] = survey(lx, lz);
        const surface = gateRoofSurface(rect, x, z);
        if (surface === -Infinity) continue;
        const top = height(surface);
        // This roof's own core under the column. Tiles ignore other halls' cores, which cross the
        // shared template's first placement in places where its other placement is open sky.
        const vx = a - o + Math.floor(lx / PER_VOXEL) * 0.2, vz = c - o + Math.floor(lz / PER_VOXEL) * 0.2;
        const coreTop = gateRoofCore(rect, vx, vz);
        if (!Number.isFinite(coreTop)) continue;
        const core = height(coreTop) - 1;
        // The core is 40 cm deep; rafters and the eave fascia hang under it.
        const under = height(coreTop - 0.4);
        const across = horizontal ? z - c : x - a;
        const along = horizontal ? x - a : z - c;
        const t = horizontal ? lx : lz;
        const rib = t % 4 === 0;
        const ridge = Math.abs(across - width / 2) < 0.2;
        const eave = across < -o + 0.1 || across > width + o - 0.1;
        for (let h = core + 1; h <= top + (rib ? 1 : 0); h++) carver.place(lx, h, lz, h === top + 1 ? mint : (t % 4 === 2 && h === top ? tile : mint));
        if (eave) {
          carver.place(lx, top + 1, lz, rib ? brass : mint);
          for (let h = under - 2; h < under; h++) carver.set(lx, h, lz, red);
        }
        if (ridge) {
          const end = Math.min(along + o, run + o - along);
          const horn = end < 0.6 ? Math.round((0.6 - end) * 15) : 0;
          for (let h = top; h < top + 4 + horn; h++) carver.place(lx, h, lz, h >= top + 3 + horn ? brass : h === top + 2 ? red : tile);
        }
        // Rafter ends and a red soffit under the overhang.
        const overhang = across < 0 || across > width || along < 0 || along > run;
        if (overhang && !eave) carver.set(lx, under - 1, lz, t % 3 === 0 ? walnut : red);
      }
    // Wall lanterns under both long eaves, midway between the columns, hung from the rafters.
    for (let t = 2.3; t < (horizontal ? e - a : d - c) - 0.5; t += 3.8)
      for (const across of [-o / 2, (horizontal ? d - c : e - a) + o / 2]) {
        const [x, z] = horizontal ? [a + t, c + across] : [a + across, c + t];
        // Not under an eave that runs over a neighbouring hall.
        if (GATE_ROOFS.some((r) => r !== rect && x > r[0] - 0.3 && x < r[2] + 0.3 && z > r[1] - 0.3 && z < r[3] + 0.3)) continue;
        const lx = cells(x - (a - o)), lz = cells(z - (c - o));
        const vx = a - o + Math.floor(lx / PER_VOXEL) * 0.2, vz = c - o + Math.floor(lz / PER_VOXEL) * 0.2;
        const coreTop = gateRoofCore(rect, vx, vz);
        if (!Number.isFinite(coreTop)) continue;
        // The rafter row sits one cell under the 40 cm core.
        paperLantern((px, py, pz, m) => carver.set(px, py, pz, m), lx, height(coreTop - 0.4) - 2, lz, 3);
      }
    // Dougong on the columns: three stepped tiers under the hall's upper floor beam, kept inside the
    // hall's footprint so the floor slab above holds every arm whatever stands beside the hall.
    const inside = (lx: number, lz: number) => lx >= cells(o) && lx < sx - cells(o) && lz >= cells(o) && lz < sz - cells(o);
    for (let i = a + 0.4; i < e; i += 3.8)
      for (const j of [c + 0.4, d - 0.4]) {
        const [px, pz] = [cells(i - (a - o)), cells(j - (c - o))];
        const tiers: Array<[number, number, number]> = [
          [cells(12.0 - GATE_ROOF_FOOT), 7, brass],
          [cells(12.2 - GATE_ROOF_FOOT), 10, red],
          [cells(12.4 - GATE_ROOF_FOOT), 13, mint],
        ];
        for (const [h0, half, m] of tiers)
          for (let lz = pz - half; lz < pz + half; lz++)
            for (let lx = px - half; lx < px + half; lx++) {
              const arm = (Math.abs(lz + 0.5 - pz) < 3 || Math.abs(lx + 0.5 - px) < 3) && inside(lx, lz);
              if (!arm) continue;
              const tip = Math.abs(lx + 0.5 - px) > half - 2 || Math.abs(lz + 0.5 - pz) > half - 2;
              for (let h = h0; h < h0 + 3; h++) carver.set(lx, h, lz, tip && h === h0 + 2 ? brass : m);
            }
      }
  });
  placeFine(b, 'district', volume, placement, CULL_GATE_M);
}

/**
 * The arcade along one end of the gate hall, from the hall wall outwards: vermilion columns on stone
 * drums with brass rings and dougong, a jade-tiled pent roof with upturned ends over the arcade,
 * hanging lanterns with tassels between the columns, a portal with a lintel, carved corner brackets
 * and a gold-framed name board, and lattice frames on the hall windows. Drawn for the south end and
 * turned half a turn for the north end.
 */
export function gateArcade(b: CityBuilder, side: 'north' | 'south'): void {
  // South end: hall wall face at z 46, arcade to z 47.8. Survey x 79.2 .. 112.8, y 5.2 .. 14.8.
  const x0 = 79.2, wall = 46, depth = 28;
  const placement: FinePlacement =
    side === 'south' ? { origin: [x0, 5.2, wall], turns: 0 } : { origin: [x0, 5.2, 24 - depth * FINE_CELL_M], turns: 2 };
  const dims: [number, number, number] = [cells(33.6), cells(9.6), depth];
  const volume = fineTemplate(b, 'gate-arcade', dims, placement, (c) => {
    const X = (x: number) => cells(x - x0);
    const Z = (z: number) => cells(z - wall);
    const H = (y: number) => cells(y - 5.2);
    // Columns round a 20 cm core at the gallery line, z 46.4 .. 46.6.
    const columns = [81, 85, 89, 92, 100, 103, 107, 111];
    const zc = Z(46.5);
    for (const x of columns) {
      const xc = X(x + 0.1);
      for (let h = 0; h < H(13.2); h++) {
        const drum = h < 6;
        const ring = h === H(7.6) || h === H(7.6) + 1 || h === H(12.4) || h === H(12.4) + 1;
        const radius = drum ? 6 : ring ? 5 : 4.5;
        for (let dz = -6; dz <= 6; dz++)
          for (let dx = -6; dx <= 6; dx++) {
            // Octagonal section.
            if (Math.abs(dx) + Math.abs(dz) > radius * 1.42 || Math.abs(dx) > radius || Math.abs(dz) > radius) continue;
            c.set(xc + dx, h, zc + dz, drum ? (h === 5 ? brass : stone) : ring ? brass : red);
          }
      }
      // Dougong under the pent roof.
      const base = H(8.2);
      for (const [lift, half, m] of [[0, 6, brass], [3, 9, red], [6, 12, red]] as const) {
        c.box(xc - half, base + lift, zc - 3, xc + half + 1, base + lift + 3, zc + 4, m);
        c.box(xc - 3, base + lift, zc - half, xc + 4, base + lift + 3, zc + half + 1, m);
      }
    }
    // Pent roof on its 20 cm core (y 8.8 .. 9.0, z 45.4 .. 47.4): sweep, ribs, fascia, drip ends.
    for (let lx = 0; lx < dims[0]; lx++) {
      const x = x0 + (lx + 0.5) * FINE_CELL_M;
      if (x < 79.6 - 0.27 || x > 112.4 + 0.27) continue;
      const end = Math.min(x - 79.33, 112.67 - x);
      const lift = Math.max(0, 1 - end / 2) ** 2 * 0.45;
      for (let lz = 0; lz < Z(47.67); lz++) {
        const s = (lz + 0.5) * FINE_CELL_M; // out from the wall face
        const surface = 9.0 + 0.55 * Math.max(0, 1 - s / 1.67) ** 1.4 + lift * (s / 1.67);
        const top = H(surface) + 1;
        const rib = lx % 4 === 0;
        for (let h = H(9.0); h <= top + (rib ? 1 : 0); h++) c.set(lx, h, lz, lx % 4 === 2 && h === top ? tile : mint);
        if (lz >= Z(47.4) - 1) {
          c.set(lx, top + 1, lz, rib ? brass : mint);
          c.set(lx, H(9.0) - 1, lz, red);
          c.set(lx, H(9.0) - 2, lz, red);
        }
      }
      // A red beam with a brass bead under the outer edge of the core.
      for (let h = H(8.8) - 3; h < H(8.8); h++) c.set(lx, h, Z(47.4) - 1, h === H(8.8) - 3 ? brass : red);
    }
    // Lanterns between the columns, hung from the pent roof.
    const lanternAt = (x: number) => paperLantern((lx, h, lz, m) => c.set(lx, h, lz, m), X(x), H(8.8) - 1, Z(47.0), 4);
    for (let i = 0; i < columns.length - 1; i++) {
      const [l, r] = [columns[i], columns[i + 1]];
      if (l === 92) continue;
      for (let x = l + 1.4; x < r - 0.8; x += 1.4) lanternAt(x);
    }
    // Portal: jamb casings, a lintel, carved corner brackets, and the name board on the roof edge.
    const p0 = X(93), p1 = X(99);
    c.box(p0 - 4, 0, 0, p0, H(8.6), 3, red);
    c.box(p1, 0, 0, p1 + 4, H(8.6), 3, red);
    c.box(p0 - 4, H(8.0), 0, p1 + 4, H(8.8), 4, red);
    c.box(p0 - 4, H(8.0), 3, p1 + 4, H(8.0) + 1, 4, brass);
    // Corner brackets: solid red triangles pierced with fretwork, edged in brass.
    for (const [from, sign] of [[p0, 1], [p1 - 1, -1]] as const)
      for (let k = 0; k < 14; k++)
        for (let h = H(8.0) - 14 + k; h < H(8.0); h++) {
          const edge = k === 0 || h === H(8.0) - 14 + k;
          const hole = !edge && k > 1 && h < H(8.0) - 2 && (2 * k + h) % 4 === 0;
          if (!hole) c.set(from + sign * k, h, 1, edge ? brass : red);
        }
    const b0 = X(94.4), b1 = X(97.6), bt = H(9.9), bb = H(8.3), bz = Z(47.67);
    for (let x = b0; x < b1; x++)
      for (let h = bb; h < bt; h++) {
        const frame = x < b0 + 2 || x >= b1 - 2 || h < bb + 2 || h >= bt - 2;
        const inner = x < b0 + 3 || x >= b1 - 3 || h < bb + 3 || h >= bt - 3;
        c.set(x, h, bz, frame ? brass : inner ? red : tile);
        c.set(x, h, bz + 1, frame ? brass : inner ? red : tile);
      }
    // Four gilt characters, each a lattice of strokes.
    for (let g = 0; g < 4; g++) {
      const gx = b0 + 5 + g * 11;
      for (let col = 0; col < 9; col++)
        for (let row = 0; row < 14; row++) {
          const stroke = row === 0 || row === 13 || row === 6 || col === 4 || ((col === 0 || col === 8) && hash3(g, row, col, 41) > 0.3) || (row % 4 === 2 && hash3(g, row, col, 42) > 0.55);
          if (stroke && bb + 4 + row < bt - 3) c.set(gx + col, bb + 4 + row, bz + 2, gold);
        }
    }
    // Lattice frames on the hall windows behind the arcade.
    for (let x = 81; x <= 109; x += 4)
      for (const [y0, y1] of [[10, 12], [6.2, 8]] as const) {
        if (y0 < 9 && (x === 93 || x === 97)) continue;
        for (let lx = X(x); lx < X(x + 2); lx++)
          for (let h = H(y0); h < H(y1); h++) {
            const edge = lx < X(x) + 2 || lx >= X(x + 2) - 2 || h < H(y0) + 2 || h >= H(y1) - 2;
            const fret = (lx + h) % 4 === 0 || (lx - h + 400) % 4 === 0;
            if (edge || fret) c.set(lx, h, 0, edge ? red : (lx + h) % 8 === 0 ? brass : red);
          }
      }
  });
  placeFine(b, 'district', volume, placement, CULL_GATE_M);
}

// ----------------------------------------------------------------------------- lantern strings

/** A straight string of lanterns between two wall points at height `y`: [x0, z0, x1, z1, y]. */
export type LanternString = readonly [number, number, number, number, number];

/** Court columns stand at these survey x positions (their 20 cm cores run x .. x + 0.2). */
const GATE_COURT_COLUMNS: readonly number[] = Array.from({ length: 9 }, (_, i) => 80.4 + i * 3.8);

/**
 * The colonnade on the court side of the south hall: octagonal vermilion columns on stone drums,
 * with brass rings and a bracket beam under the gallery and the eave at each storey. Turned half a
 * turn for the north hall; the template is symmetric about the court so both rows line up with their
 * cores. Drawn without reference to the 20 cm world, so neither placement depends on the other.
 */
export function gateColonnade(b: CityBuilder, side: 'north' | 'south'): void {
  const x0 = 79.8, z0 = 41.8;
  const dims: [number, number, number] = [cells(31.8), cells(8.0), cells(1.0)];
  const placement: FinePlacement =
    side === 'south' ? { origin: [x0, 5.2, z0], turns: 0 } : { origin: [x0, 5.2, 27.2], turns: 2 };
  const volume = fineTemplate(b, 'gate-colonnade', dims, placement, (c) => {
    const H = (y: number) => cells(y - 5.2);
    const zc = 7;
    for (const x of GATE_COURT_COLUMNS) {
      const xc = cells(x - x0) + 1;
      for (const [floor, ceiling] of [[5.2, 8.6], [9.2, 12.6]] as const) {
        const h0 = H(floor), h1 = H(ceiling);
        for (let h = h0; h < h1; h++) {
          const drum = floor === 5.2 && h < h0 + 6;
          const ring = h === h1 - 5 || h === h1 - 4 || h === h0 + (drum ? 6 : 0);
          const radius = drum ? 6 : ring ? 5 : 4;
          for (let dz = -6; dz <= 6; dz++)
            for (let dx = -6; dx <= 6; dx++) {
              if (Math.abs(dx) + Math.abs(dz) > radius * 1.42 || Math.abs(dx) > radius || Math.abs(dz) > radius) continue;
              c.place(xc + dx, h, zc + dz, drum ? (h === h0 + 5 ? brass : stone) : ring ? brass : red);
            }
        }
        // Bracket beam (que ti) under the beam above: tapered red arms with a brass bead.
        for (let k = 0; k < 3; k++) {
          const half = 13 - k * 3;
          for (let dx = -half; dx <= half; dx++)
            for (let dz = -3; dz <= 3; dz++) c.place(xc + dx, h1 - 1 - k, zc + dz, k === 0 && Math.abs(dx) === half ? brass : red);
        }
        for (let dx = -10; dx <= 10; dx++) c.place(xc + dx, h1 - 4, zc - 4, brass);
      }
    }
  });
  placeFine(b, 'district', volume, placement, CULL_COURT_M);
}

/**
 * Paper lanterns on sagging wires across an alley or court, several strings to one template: a wire
 * with brass hooks at both walls, and red ribbed lanterns lit from inside, with brass caps and gold
 * tassels, every 1.2 to 1.6 m. Strings must be axis-aligned; their ends touch the 20 cm walls.
 */
export function lanternStrings(b: CityBuilder, strings: readonly LanternString[]): void {
  const pad = 0.4;
  const xs = strings.flatMap(([x0, , x1]) => [x0, x1]), zs = strings.flatMap(([, z0, , z1]) => [z0, z1]), ys = strings.map((s) => s[4]);
  const min: [number, number, number] = [Math.min(...xs) - pad, Math.min(...ys) - 2.6, Math.min(...zs) - pad];
  const max: [number, number, number] = [Math.max(...xs) + pad, Math.max(...ys) + 0.4, Math.max(...zs) + pad];
  const placement: FinePlacement = { origin: min, turns: 0 };
  const dims: [number, number, number] = [cells(max[0] - min[0]), cells(max[1] - min[1]), cells(max[2] - min[2])];
  const key = 'lanterns:' + strings.map((s) => s.map((v, i) => (v - (i === 4 ? min[1] : i % 2 ? min[2] : min[0])).toFixed(2)).join(',')).join('|');
  const volume = fineTemplate(b, key, dims, placement, (c) => {
    for (const [x0, z0, x1, z1, y] of strings) {
      const alongX = x1 !== x0;
      const length = alongX ? Math.abs(x1 - x0) : Math.abs(z1 - z0);
      const steps = cells(length);
      const count = Math.max(2, Math.round(length / 1.4));
      const at = (t: number): [number, number] => [cells(x0 + (alongX ? Math.sign(x1 - x0) * t : 0) - min[0]), cells(z0 + (alongX ? 0 : Math.sign(z1 - z0) * t) - min[2])];
      const sag = (t: number) => cells(y - min[1]) - Math.round(Math.sin((t / length) * Math.PI) * Math.min(0.6, length * 0.12) * FINE_CELLS_PER_METRE);
      let last = sag(0);
      for (let k = 0; k <= steps; k++) {
        const t = k * FINE_CELL_M;
        const [lx, lz] = at(t);
        const h = sag(t);
        for (let v = Math.min(h, last); v <= Math.max(h, last); v++) c.set(lx, v, lz, k < 2 || k > steps - 2 ? brass : iron);
        last = h;
      }
      for (let n = 1; n < count; n++) {
        const t = (n * length) / count;
        const [lx, lz] = at(t);
        paperLantern((x, y, z, m) => c.set(x, y, z, m), lx, sag(t) - 1, lz, 4);
      }
    }
  });
  placeFine(b, 'district', volume, placement, CULL_LANTERN_M);
}

// --------------------------------------------------------------------------------- water tank

/** Tank centre and radii in survey metres. */
export const TANK = { x: 32, z: 51, core: 1.8, staves: 2.27, floor: 21, top: 24 } as const;

/**
 * The bakery's rooftop water tank (ref: SF timber tanks on steel towers): 96 redwood staves with
 * grooved joints, six iron hoops with lugs, a shingled conical roof with a hatch and a brass finial,
 * plank decking, and a steel tower with cross-bracing, girts, turnbuckles and post caps. The 20 cm
 * posts, deck, tank core and roof disc stay for collision and cover.
 */
export function waterTank(b: CityBuilder): void {
  const x0 = TANK.x - 2.8, z0 = TANK.z - 2.8, y0 = 18.2;
  const placement: FinePlacement = { origin: [x0, y0, z0], turns: 0 };
  const dims: [number, number, number] = [84, 120, 84];
  const volume = fineTemplate(b, 'water-tank', dims, placement, (c) => {
    const H = (y: number) => cells(y - y0);
    const cx = 42, cz = 42;
    for (let lz = 0; lz < 84; lz++)
      for (let lx = 0; lx < 84; lx++) {
        const dx = lx + 0.5 - cx, dz = lz + 0.5 - cz;
        const r = Math.hypot(dx, dz) * FINE_CELL_M;
        const angle = Math.atan2(dz, dx);
        const stave = Math.floor(((angle + Math.PI) / (2 * Math.PI)) * 96);
        const groove = Math.abs(((angle + Math.PI) / (2 * Math.PI)) * 96 - stave - 0.5) > 0.42;
        // Staves from the deck to the roof disc, the outermost ring of cells grooved at the joints.
        if (r >= TANK.core && r < TANK.staves) {
          const outer = r >= TANK.staves - FINE_CELL_M;
          for (let h = H(TANK.floor); h < H(TANK.top); h++) {
            if (outer && groove) continue;
            c.set(lx, h, lz, stave % 5 === 0 ? walnut : oak);
          }
          // Hoops: iron bands proud of the staves, with lugs on one side.
          if (outer)
            for (const y of [21.25, 21.75, 22.3, 22.85, 23.35, 23.8]) {
              const h = H(y);
              c.set(lx, h, lz, iron);
            }
        }
        if (r >= TANK.staves && r < TANK.staves + FINE_CELL_M)
          for (const y of [21.25, 21.75, 22.3, 22.85, 23.35, 23.8]) {
            const h = H(y);
            c.set(lx, h, lz, iron);
            if (Math.abs(angle - 0.4) < 0.05) for (let k = -1; k <= 1; k++) c.set(lx, h + k, lz, brass);
          }
        // Conical roof of shingle courses from the eave to the finial, with raised hip lines.
        if (r < 2.55) {
          const surface = 24.2 + (2.55 - r) * 0.42;
          const top = H(surface);
          const course = Math.floor((2.55 - r) / 0.2);
          const hip = stave % 12 === 0;
          for (let h = H(24.2); h <= top + (hip ? 1 : 0); h++) c.set(lx, h, lz, h > top ? slate : course % 2 === 0 ? tile : slate);
          if (r > 2.4) c.set(lx, H(24.2) - 1, lz, walnut);
        }
      }
    // Brass finial on the apex.
    for (let h = H(25.2); h < H(25.2) + 9; h++) c.box(cx - (h < H(25.2) + 4 ? 1 : 0), h, cz - (h < H(25.2) + 4 ? 1 : 0), cx + 1, h + 1, cz + 1, brass);
    // Plank decking on the 20 cm deck (29.6 .. 34.4 square, top 21).
    for (let lz = 6; lz < 78; lz++) for (let lx = 6; lx < 78; lx++) if (Math.hypot(lx + 0.5 - cx, lz + 0.5 - cz) * FINE_CELL_M >= TANK.staves) c.set(lx, H(21), lz, lz % 4 === 0 ? walnut : oak);
    // Steel tower: post caps, girts between the posts and crossed rods with turnbuckles on each side.
    const posts = [[30, 49], [34, 49], [30, 53], [34, 53]].map(([x, z]) => [cells(x - x0), cells(z - z0)] as const);
    for (const [px, pz] of posts) c.box(px - 5, H(20.6), pz - 5, px + 5, H(20.8), pz + 5, steel);
    const sides: Array<[number, number, number, number]> = [
      [posts[0][0], posts[0][1], posts[1][0], posts[1][1]],
      [posts[2][0], posts[2][1], posts[3][0], posts[3][1]],
      [posts[0][0], posts[0][1], posts[2][0], posts[2][1]],
      [posts[1][0], posts[1][1], posts[3][0], posts[3][1]],
    ];
    for (const [ax, az, bx, bz] of sides) {
      const alongX = az === bz;
      const length = alongX ? bx - ax : bz - az;
      const offset = 4;
      for (const y of [18.6, 20.4]) for (let k = 3; k < length - 3; k++) c.box(alongX ? ax + k : ax - 1, H(y), alongX ? az - 1 : az + k, alongX ? ax + k + 1 : ax + 1, H(y) + 2, alongX ? az + 1 : az + k + 1, steel);
      for (const rising of [true, false]) {
        let last = -1;
        for (let k = offset; k < length - offset; k++) {
          const t = (k - offset) / (length - 2 * offset - 1);
          const h = H(18.6) + 2 + Math.round((rising ? t : 1 - t) * (H(20.4) - H(18.6) - 2));
          const lo = last < 0 ? h : Math.min(last, h), hi = last < 0 ? h : Math.max(last, h);
          for (let v = lo; v <= hi; v++) c.set(alongX ? ax + k : ax + (rising ? 1 : -1), v, alongX ? az + (rising ? 1 : -1) : az + k, iron);
          last = h;
          if (Math.abs(t - 0.5) < 0.04) c.box(alongX ? ax + k - 1 : ax - 1, h - 1, alongX ? az - 1 : az + k - 1, alongX ? ax + k + 2 : ax + 2, h + 2, alongX ? az + 2 : az + k + 2, brass);
        }
      }
    }
  });
  placeFine(b, 'district', volume, placement, CULL_ROOFTOP_M);
}
