/**
 * Authored structural damage for voxel buildings and detached slabs.
 *
 * These are geometry edits shaped to read as broken timber construction: ragged tears that leave
 * boards standing past the plaster, cracks that separate one solid part from another, connected
 * part extraction, and posed rubble. None of it is a stress or collapse simulation.
 */
import { VOXEL_SIZE_M, VoxelMat, type Quat, type Vec3 } from '../shared/v4_protocol';
import { VOXEL_FLAG_SCORCHED, VOXEL_MATERIAL_MASK } from './materials';
import { fbm3, hash3, mulberry32 } from './noise';
import { VoxelVolume, type VoxelSink } from './sculpt';
import { VoxelWorld, WORLD_ORIGIN } from './world';

export interface CellBounds {
  /** Inclusive lower cell. */
  min: [number, number, number];
  /** Exclusive upper cell. */
  max: [number, number, number];
}

export interface RemovedCell {
  x: number;
  y: number;
  z: number;
  material: number;
}

export interface FractureOptions {
  seed: number;
  /** Axis along which broken boards project past the fracture surface (0 x, 1 y, 2 z). */
  grainAxis: 0 | 1 | 2;
  /** Longest board end left standing past the surface, in cells. */
  splinterCells: number;
}

/** A loose piece with an explicit pose. `size` is the edge length before the per-material shape. */
export interface FragmentPose {
  position: Vec3;
  velocity: Vec3;
  rotation: Quat;
  size: number;
  material: number;
  resting: boolean;
  life: number;
  /** Ember brightness in (0, 1]. Omit for rubble. */
  ember?: number;
}

export interface SolidPart {
  volume: VoxelVolume;
  /** Lower cell of this part inside the source volume. */
  offset: [number, number, number];
  solid: number;
}

const isTimber = (material: number): boolean => material === VoxelMat.WoodStud || material === VoxelMat.WoodPlank;

const NEIGHBOURS: ReadonlyArray<[number, number, number]> = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

/** Char a share of the sound cells left facing a fresh break. Timber stays mostly readable. */
function charEdges(sink: VoxelSink, removed: readonly RemovedCell[], seed: number): void {
  for (const cell of removed) {
    for (const [dx, dy, dz] of NEIGHBOURS) {
      const x = cell.x + dx, y = cell.y + dy, z = cell.z + dz;
      const value = sink.getVoxel(x, y, z);
      if (!value || value & VOXEL_FLAG_SCORCHED) continue;
      const chance = isTimber(value & VOXEL_MATERIAL_MASK) ? 0.1 : 0.34;
      if (hash3(x, y, z, seed + 5) < chance) sink.setVoxel(x, y, z, value | VOXEL_FLAG_SCORCHED);
    }
  }
}

/**
 * Remove the cells that lie beyond a ragged surface. `penetration` is the number of cells a voxel
 * sits past that surface (zero or less is sound). Boards, two cells wide, each break at their own
 * length, so the edge reads as splintered lumber rather than a plane.
 */
export function fractureVoxels(
  sink: VoxelSink,
  bounds: CellBounds,
  penetration: (x: number, y: number, z: number) => number,
  options: FractureOptions,
): RemovedCell[] {
  const removed: RemovedCell[] = [];
  const [first, second] = [0, 1, 2].filter((axis) => axis !== options.grainAxis);
  for (let z = bounds.min[2]; z < bounds.max[2]; z++)
    for (let y = bounds.min[1]; y < bounds.max[1]; y++)
      for (let x = bounds.min[0]; x < bounds.max[0]; x++) {
        const value = sink.getVoxel(x, y, z);
        if (!value) continue;
        const depth = penetration(x, y, z);
        if (depth <= 0) continue;
        const material = value & VOXEL_MATERIAL_MASK;
        if (isTimber(material)) {
          const cell = [x, y, z];
          const length = hash3(cell[first] >> 1, cell[second], options.grainAxis, options.seed + 11);
          if (depth <= options.splinterCells * length * length) continue;
        }
        sink.setVoxel(x, y, z, 0);
        removed.push({ x, y, z, material });
      }
  charEdges(sink, removed, options.seed);
  return removed;
}

/**
 * Separate everything above a height field from everything below it. Every cell under the line that
 * touches the upper side is removed, so the two sides cannot share a face. Plaster and trim recede
 * a further ragged margin, leaving studs and rafters standing proud on both sides.
 */
export function crackVolume(volume: VoxelVolume, height: (x: number, z: number) => number, seed: number): RemovedCell[] {
  const above = (x: number, y: number, z: number) => y >= height(x, z);
  const doomed: RemovedCell[] = [];
  for (let z = 0; z < volume.sz; z++)
    for (let y = 0; y < volume.sy; y++)
      for (let x = 0; x < volume.sx; x++) {
        const value = volume.getVoxel(x, y, z);
        if (!value) continue;
        const material = value & VOXEL_MATERIAL_MASK;
        const margin = 4.5 * Math.max(0, fbm3(x * 0.23, y * 0.31, z * 0.23, 3, seed) - 0.34) * 1.6;
        const recessed = !isTimber(material) && Math.abs(y - height(x, z)) <= margin;
        const severed = !above(x, y, z) && NEIGHBOURS.some(([dx, dy, dz]) =>
          volume.getVoxel(x + dx, y + dy, z + dz) !== 0 && above(x + dx, y + dy, z + dz));
        if (recessed || severed) doomed.push({ x, y, z, material });
      }
  for (const cell of doomed) volume.setVoxel(cell.x, cell.y, cell.z, 0);
  charEdges(volume, doomed, seed);
  return doomed;
}

/** Face-connected solid parts of a volume, largest first, each cropped to its own bounds. */
export function connectedParts(volume: VoxelVolume): SolidPart[] {
  const { sx, sy, sz } = volume;
  const seen = new Uint8Array(volume.data.length);
  const parts: SolidPart[] = [];
  const stack: number[] = [];
  for (let start = 0; start < volume.data.length; start++) {
    if (!volume.data[start] || seen[start]) continue;
    seen[start] = 1;
    stack.push(start);
    const cells: number[] = [];
    const min: [number, number, number] = [sx, sy, sz];
    const max: [number, number, number] = [0, 0, 0];
    while (stack.length) {
      const index = stack.pop()!;
      const x = index % sx, y = Math.floor(index / sx) % sy, z = Math.floor(index / (sx * sy));
      cells.push(x, y, z);
      min[0] = Math.min(min[0], x); min[1] = Math.min(min[1], y); min[2] = Math.min(min[2], z);
      max[0] = Math.max(max[0], x); max[1] = Math.max(max[1], y); max[2] = Math.max(max[2], z);
      for (const [dx, dy, dz] of NEIGHBOURS) {
        const nx = x + dx, ny = y + dy, nz = z + dz;
        if (!volume.inside(nx, ny, nz)) continue;
        const next = nx + sx * (ny + sy * nz);
        if (!volume.data[next] || seen[next]) continue;
        seen[next] = 1;
        stack.push(next);
      }
    }
    const part = new VoxelVolume(max[0] - min[0] + 1, max[1] - min[1] + 1, max[2] - min[2] + 1, volume.voxelSizeM);
    for (let i = 0; i < cells.length; i += 3)
      part.setVoxel(cells[i] - min[0], cells[i + 1] - min[1], cells[i + 2] - min[2], volume.getVoxel(cells[i], cells[i + 1], cells[i + 2]));
    parts.push({ volume: part, offset: min, solid: cells.length / 3 });
  }
  return parts.sort((a, b) => b.solid - a.solid);
}

const axisAngle = (x: number, y: number, z: number, angle: number): Quat => {
  const s = Math.sin(angle / 2) / (Math.hypot(x, y, z) || 1);
  return [x * s, y * s, z * s, Math.cos(angle / 2)];
};

const compose = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];

/** Framing lumber dominates a timber house's wreckage, with brick, lath, trim and slate mixed in. */
const RUBBLE_MIX: ReadonlyArray<[number, number]> = [
  [VoxelMat.WoodStud, 0.29], [VoxelMat.WoodPlank, 0.53], [VoxelMat.BrickRed, 0.62], [VoxelMat.BrickWarm, 0.7],
  [VoxelMat.PlasterTerracotta, 0.8], [VoxelMat.PlasterCream, 0.86], [VoxelMat.WoodTrim, 0.93], [VoxelMat.RoofSlate, 1],
];
const rubbleMaterial = (pick: number): number => (RUBBLE_MIX.find(([, limit]) => pick < limit) ?? RUBBLE_MIX[0])[0];

export interface RubbleHeap {
  /** Centre of the footprint in world metres. */
  x: number;
  z: number;
  radiusX: number;
  radiusZ: number;
  heightM: number;
  /** Highest surface the heap may rest on. */
  ceilingY: number;
  pieces: number;
  seed: number;
}

/**
 * A supported mound of broken material on whatever surface is below it (static voxels), dressed
 * with tilted boards and bricks (posed pieces). Cells are only added into air.
 */
export function heapRubble(world: VoxelWorld, heap: RubbleHeap): { voxels: number; fragments: FragmentPose[] } {
  const random = mulberry32(heap.seed);
  const [i0, , k0] = VoxelWorld.toVoxel(heap.x - heap.radiusX, 0, heap.z - heap.radiusZ);
  const [i1, , k1] = VoxelWorld.toVoxel(heap.x + heap.radiusX, 0, heap.z + heap.radiusZ);
  const ceiling = VoxelWorld.voxelY(heap.ceilingY);
  const tops: Vec3[] = [];
  let voxels = 0;
  for (let k = k0; k <= k1; k++)
    for (let i = i0; i <= i1; i++) {
      const [wx, , wz] = VoxelWorld.toWorld(i, 0, k);
      const reach = ((wx - heap.x) / heap.radiusX) ** 2 + ((wz - heap.z) / heap.radiusZ) ** 2;
      if (reach >= 1) continue;
      const ground = world.columnTop(i, k, ceiling);
      if (ground < 0 || ground >= ceiling) continue;
      const lump = fbm3(i * 0.24, 0.5, k * 0.24, 3, heap.seed);
      const height = Math.floor(((1 - reach) * heap.heightM * Math.max(0, lump * 2.6 - 0.55)) / VOXEL_SIZE_M);
      let top = ground;
      for (let j = ground + 1; j <= ground + height; j++) {
        if (world.get(i, j, k) !== 0) break;
        if (j > ground + height - 2 && hash3(i, j, k, heap.seed + 3) < 0.3) break;
        // Board-shaped runs of one material, alternating direction by course.
        const run = j & 1 ? hash3(i >> 2, j, k, heap.seed + 1) : hash3(i, j, k >> 2, heap.seed + 2);
        world.set(i, j, k, rubbleMaterial(run));
        voxels++;
        top = j;
      }
      if (top > ground || reach < 0.8) tops.push([wx, WORLD_ORIGIN[1] + (top + 1) * VOXEL_SIZE_M, wz]);
    }
  const fragments: FragmentPose[] = [];
  for (let n = 0; n < heap.pieces && tops.length; n++) {
    const top = tops[Math.floor(random() * tops.length)];
    const material = rubbleMaterial(random());
    const board = material === VoxelMat.WoodStud || material === VoxelMat.WoodPlank || material === VoxelMat.WoodTrim;
    const size = board ? 0.24 + random() ** 1.6 * 0.42 : 0.12 + random() ** 1.8 * 0.3;
    // Boards lie near flat with a few leaning; their long axis is local Y.
    const tip = board ? Math.PI / 2 + (random() - 0.5) * (random() < 0.2 ? 2.2 : 0.7) : (random() - 0.5) * 1.4;
    fragments.push({
      position: [top[0] + (random() - 0.5) * 0.24, top[1] + size * 0.2 + random() * random() * 0.28, top[2] + (random() - 0.5) * 0.24],
      velocity: [0, 0, 0],
      rotation: compose(axisAngle(0, 1, 0, random() * Math.PI * 2), axisAngle(1, 0, 0, tip)),
      size,
      material,
      resting: true,
      life: 3600,
    });
  }
  return { voxels, fragments };
}

/** Chips strung along a ballistic arc, densest and largest near the source. */
export function chipArc(from: Vec3, to: Vec3, riseM: number, count: number, materials: readonly number[], seed: number): FragmentPose[] {
  const random = mulberry32(seed);
  const fragments: FragmentPose[] = [];
  for (let n = 0; n < count && materials.length; n++) {
    const s = random() ** 1.35;
    const spread = 0.25 + s * 1.5;
    const scatter = (): number => (random() + random() - 1) * spread;
    const position: Vec3 = [
      from[0] + (to[0] - from[0]) * s + scatter(),
      from[1] + (to[1] - from[1]) * s + riseM * 4 * s * (1 - s) + scatter(),
      from[2] + (to[2] - from[2]) * s + scatter(),
    ];
    const material = materials[Math.floor(random() * materials.length)];
    fragments.push({
      position,
      velocity: [(to[0] - from[0]) * 1.3, (to[1] - from[1] + riseM * 4 * (1 - 2 * s)) * 1.3, (to[2] - from[2]) * 1.3],
      rotation: axisAngle(random() - 0.5, random() - 0.5, random() - 0.5, random() * Math.PI * 2),
      size: 0.055 + random() ** 2.6 * (0.34 - s * 0.18),
      material,
      resting: false,
      life: 6 + random() * 4,
    });
  }
  return fragments;
}

/** Hot specks streaking upward out of a fire. */
export function emberPlume(origin: Vec3, radiusM: number, heightM: number, count: number, seed: number): FragmentPose[] {
  const random = mulberry32(seed);
  const fragments: FragmentPose[] = [];
  for (let n = 0; n < count; n++) {
    const climb = random() ** 1.3;
    const spread = radiusM * (0.25 + climb * 1.1);
    const dx = (random() + random() - 1) * spread, dz = (random() + random() - 1) * spread;
    const velocity: Vec3 = [dx * 2.2 + (random() - 0.5) * 2, 4 + random() * 9, dz * 2.2 + (random() - 0.5) * 2];
    const length = Math.hypot(...velocity);
    const [x, y, z] = velocity.map((v) => v / length);
    fragments.push({
      position: [origin[0] + dx, origin[1] + climb * heightM + (random() - 0.5), origin[2] + dz],
      velocity,
      rotation: axisAngle(z, 0, -x, Math.acos(y)),
      size: 0.026 + random() ** 2 * 0.055,
      material: VoxelMat.EmberAmber,
      resting: false,
      life: 0.7 + random() * 1.1,
      ember: 0.03 + random() ** 3 * 0.22,
    });
  }
  return fragments;
}
