/**
 * Architectural detail stored finer than the 20 cm world: house fronts, lamps, interiors and props.
 *
 * Each detail places a dense voxel volume on the world axes, turned a whole number of quarter turns
 * about +Y. Placed cell (a, b, c) covers `origin + (a, b, c) * s` up to `origin + (a + 1, b + 1, c + 1) * s`,
 * where s is the volume's `voxelSizeM` and `origin` is the minimum world corner of the placed volume.
 * One quarter turn takes local +X to world -Z and local +Z to world +X, so a turned volume still
 * lies exactly on its own cell lattice. Details are not part of the world's solid count, occupancy or
 * support search.
 *
 * Many details may share one `VoxelVolume` (a template). An edit never writes into a volume that
 * another detail uses or that is marked `shared`: the edited detail first receives its own copy
 * (copy on write), and its siblings keep the original cells and the GPU copy of them.
 *
 * Support: a fine cell is anchored when the 20 cm voxel holding its centre, or one of that voxel's
 * six face neighbours, is solid. After an edit, face-connected pieces of a volume that no longer
 * reach an anchored cell are removed. Support does not pass from one volume to another.
 */
import { VOXEL_SIZE_M, VoxelMat, type Quat, type Vec3, type VoxelCarveBeamOp, type VoxelCarveSphereOp } from '../shared/v4_protocol';
import { MATERIAL_TABLE_SIZE, VOXEL_FLAG_SCORCHED, VOXEL_MATERIAL_MASK, materialSpec } from './materials';
import { fbm3, hash3 } from './noise';
import { VoxelVolume } from './sculpt';
import { CHUNKS_X, CHUNKS_Y, CHUNKS_Z, CHUNK_SHIFT, WORLD_ORIGIN, chunkIndexOf, type VoxelWorld } from './world';

export type ArchitecturalKind = 'facade' | 'lamp' | 'interior' | 'district' | 'prop';
export type QuarterTurns = 0 | 1 | 2 | 3;

export interface ArchitecturalDetail {
  kind: ArchitecturalKind;
  /** Minimum world corner of the placed (turned) volume, metres. */
  origin: Vec3;
  /** Dense cells in local X, Y, Z order; `voxelSizeM` is the edge of one cell in metres. */
  volume: VoxelVolume;
  houseId?: number;
  /** Quarter turns about +Y. Omitted means 0. */
  quarterTurns?: QuarterTurns;
  /** Farthest camera distance, metres, at which the renderer draws or traces the volume. Omitted: always. */
  cullDistanceM?: number;
  /** The volume is a template: copy it before any edit even when this detail is its only user. */
  shared?: boolean;
}

/** Where the cells of a detail's volume lie on its world-aligned placed grid. */
export interface ArchitecturalPlacement {
  turns: QuarterTurns;
  /** Placed cell counts along world X, Y and Z. */
  dims: [number, number, number];
  /** Local data index of placed cell (a, b, c) is `base + a * strides[0] + b * strides[1] + c * strides[2]`. */
  base: number;
  strides: [number, number, number];
}

export function placementOf(detail: ArchitecturalDetail): ArchitecturalPlacement {
  const { sx, sy, sz } = detail.volume;
  const layer = sx * sy;
  switch (detail.quarterTurns ?? 0) {
    case 1:
      return { turns: 1, dims: [sz, sy, sx], base: sx - 1, strides: [layer, sx, -1] };
    case 2:
      return { turns: 2, dims: [sx, sy, sz], base: sx - 1 + layer * (sz - 1), strides: [-1, sx, -layer] };
    case 3:
      return { turns: 3, dims: [sz, sy, sx], base: layer * (sz - 1), strides: [-layer, sx, 1] };
    default:
      return { turns: 0, dims: [sx, sy, sz], base: 0, strides: [1, sx, layer] };
  }
}

/** Placed cell of local cell (x, y, z). */
export function placedCell(detail: ArchitecturalDetail, x: number, y: number, z: number): [number, number, number] {
  const { sx, sz } = detail.volume;
  switch (detail.quarterTurns ?? 0) {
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

/** Local cell of placed cell (a, b, c). */
export function localCell(detail: ArchitecturalDetail, a: number, b: number, c: number): [number, number, number] {
  const { sx, sz } = detail.volume;
  switch (detail.quarterTurns ?? 0) {
    case 1:
      return [sx - 1 - c, b, a];
    case 2:
      return [sx - 1 - a, b, sz - 1 - c];
    case 3:
      return [c, b, sz - 1 - a];
    default:
      return [a, b, c];
  }
}

/** Placed cell of a local data index. */
function placedCellOfIndex(detail: ArchitecturalDetail, index: number): [number, number, number] {
  const { sx, sy } = detail.volume;
  return placedCell(detail, index % sx, Math.floor(index / sx) % sy, Math.floor(index / (sx * sy)));
}

/** World centre of the cell at a local data index. */
export function cellCentre(detail: ArchitecturalDetail, index: number): Vec3 {
  const size = detail.volume.voxelSizeM;
  const [a, b, c] = placedCellOfIndex(detail, index);
  return [detail.origin[0] + (a + 0.5) * size, detail.origin[1] + (b + 0.5) * size, detail.origin[2] + (c + 0.5) * size];
}

/** World box [min, max] of a detail's placed volume. */
export function detailBounds(detail: ArchitecturalDetail): [Vec3, Vec3] {
  const { dims } = placementOf(detail);
  const size = detail.volume.voxelSizeM;
  const { origin } = detail;
  return [[...origin], [origin[0] + dims[0] * size, origin[1] + dims[1] * size, origin[2] + dims[2] * size]];
}

/** World box of local cells [min, max), as the placed cells they turn into. */
export function localBoxBounds(detail: ArchitecturalDetail, min: Vec3, max: Vec3): [Vec3, Vec3] {
  const first = placedCell(detail, min[0], min[1], min[2]);
  const last = placedCell(detail, max[0] - 1, max[1] - 1, max[2] - 1);
  const size = detail.volume.voxelSizeM;
  const low = [0, 0, 0] as Vec3, high = [0, 0, 0] as Vec3;
  for (let axis = 0; axis < 3; axis++) {
    low[axis] = detail.origin[axis] + Math.min(first[axis], last[axis]) * size;
    high[axis] = detail.origin[axis] + (Math.max(first[axis], last[axis]) + 1) * size;
  }
  return [low, high];
}

/** Rotation of the placed volume about +Y. */
export function quarterTurnRotation(turns: QuarterTurns): Quat {
  const half = (turns * Math.PI) / 4;
  return turns === 0 ? [0, 0, 0, 1] : turns === 2 ? [0, 1, 0, 0] : [0, Math.sin(half), 0, Math.cos(half)];
}

/**
 * Column-major matrix from local voxel coordinates (0..sx, 0..sy, 0..sz) to world metres. The
 * entries are exactly 0 or +-voxelSizeM, so turned cells land on the same lattice as unturned ones.
 */
export function placementMatrix(detail: ArchitecturalDetail): Float32Array {
  const { sx, sz, voxelSizeM: s } = detail.volume;
  const [ox, oy, oz] = detail.origin;
  const m = new Float32Array(16);
  m[5] = s;
  m[15] = 1;
  m[13] = oy;
  switch (detail.quarterTurns ?? 0) {
    case 1: // local x -> world -z, local z -> world +x
      m[2] = -s; m[8] = s; m[12] = ox; m[14] = oz + sx * s;
      break;
    case 2:
      m[0] = -s; m[10] = -s; m[12] = ox + sx * s; m[14] = oz + sz * s;
      break;
    case 3: // local x -> world +z, local z -> world -x
      m[2] = s; m[8] = -s; m[12] = ox + sz * s; m[14] = oz;
      break;
    default:
      m[0] = s; m[10] = s; m[12] = ox; m[14] = oz;
  }
  return m;
}

// ------------------------------------------------------------------------------ cell ownership

/** Lattice cell of a detail's minimum corner and the end of its placed extent, in its own cells. */
function latticeBox(detail: ArchitecturalDetail): { low: number[]; high: number[] } {
  const size = detail.volume.voxelSizeM;
  const dims = placementOf(detail).dims;
  const low = detail.origin.map((value) => Math.round(value / size));
  return { low, high: low.map((value, axis) => value + dims[axis]) };
}

/**
 * Clear the cells of `yielder` that any of `owners` already fills on the same lattice, so two volumes
 * never fill one cell (and never draw the same face). Edits `yielder.volume` in place: call it at
 * construction, on a volume no other detail places. Returns the cells cleared.
 */
export function yieldFilledCells(yielder: ArchitecturalDetail, owners: readonly ArchitecturalDetail[]): number {
  const mine = latticeBox(yielder);
  const placement = placementOf(yielder);
  const data = yielder.volume.data;
  let cleared = 0;
  for (const owner of owners) {
    if (owner === yielder || Math.abs(owner.volume.voxelSizeM - yielder.volume.voxelSizeM) > 1e-9) continue;
    const theirs = latticeBox(owner);
    const low = mine.low.map((value, axis) => Math.max(value, theirs.low[axis]));
    const high = mine.high.map((value, axis) => Math.min(value, theirs.high[axis]));
    if (low.some((value, axis) => value >= high[axis])) continue;
    const other = placementOf(owner);
    for (let c = low[2]; c < high[2]; c++)
      for (let b = low[1]; b < high[1]; b++)
        for (let a = low[0]; a < high[0]; a++) {
          const index = placement.base + (a - mine.low[0]) * placement.strides[0] + (b - mine.low[1]) * placement.strides[1] + (c - mine.low[2]) * placement.strides[2];
          if (!data[index]) continue;
          const theirIndex = other.base + (a - theirs.low[0]) * other.strides[0] + (b - theirs.low[1]) * other.strides[1] + (c - theirs.low[2]) * other.strides[2];
          if (owner.volume.data[theirIndex]) {
            data[index] = 0;
            cleared++;
          }
        }
  }
  return cleared;
}

// ------------------------------------------------------------------------------ copy on write

/** How many details place each volume. */
export function countVolumeReferences(details: readonly ArchitecturalDetail[]): Map<VoxelVolume, number> {
  const counts = new Map<VoxelVolume, number>();
  for (const detail of details) counts.set(detail.volume, (counts.get(detail.volume) ?? 0) + 1);
  return counts;
}

/** Copies made by copy on write since the page loaded, for diagnostics and tests. */
export const copyOnWriteStatistics = { copies: 0, bytes: 0 };

/**
 * The volume a detail may edit: its own when nothing else uses it, otherwise a fresh copy that
 * replaces `detail.volume`. Call before writing any cell. `references` is updated when given.
 */
export function exclusiveVolume(world: VoxelWorld, detail: ArchitecturalDetail, references?: Map<VoxelVolume, number>): VoxelVolume {
  const original = detail.volume;
  const users = references ? (references.get(original) ?? 0) : world.architecturalDetails.reduce((n, other) => n + (other.volume === original ? 1 : 0), 0);
  if (!detail.shared && users <= 1) return original;
  const copy = new VoxelVolume(original.sx, original.sy, original.sz, original.voxelSizeM);
  copy.data.set(original.data);
  detail.volume = copy;
  delete detail.shared;
  if (references) {
    references.set(original, users - 1);
    references.set(copy, 1);
  }
  copyOnWriteStatistics.copies++;
  copyOnWriteStatistics.bytes += copy.data.length;
  return copy;
}

export interface ArchitecturalCarveResult {
  /** Details whose cell bytes changed: removed or newly scorched. */
  changed: ArchitecturalDetail[];
  /** Removed fine cells, counted in each volume's own cell size. */
  removed: number;
  /** World centres of a sub-sample of the removed cells, for debris. */
  samples: { position: Vec3; material: VoxelMat }[];
}

export interface ArchitecturalSample {
  detail: ArchitecturalDetail;
  cell: [number, number, number];
  material: VoxelMat;
  scorched: boolean;
}

/** One debris sample per this much removed material. */
const SAMPLE_VOLUME_M3 = VOXEL_SIZE_M ** 3;
const SAMPLE_LIMIT = 384;
/** Beam and sphere rim scorch, the fine counterpart of 1.2 world voxels. */
const BEAM_SCORCH_M = 1.2 * VOXEL_SIZE_M;
/** Spacing of the sphere noise cache. The noise wavelength is several times longer. */
const NOISE_CELL_M = 0.1;
/** Largest peak-to-peak break-edge grain, metres. */
const GRAIN_LIMIT_M = 0.2;

/** Break-edge grain cell (x, y, z metres) by material: boards splinter long, glass shatters small. */
const GRAIN_M = new Float64Array(MATERIAL_TABLE_SIZE * 3);
for (let material = 0; material < MATERIAL_TABLE_SIZE; material++) GRAIN_M.set([0.16, 0.08, 0.16], material * 3);
for (const material of [VoxelMat.WoodStud, VoxelMat.WoodPlank, VoxelMat.WoodTrim]) GRAIN_M.set([0.05, 0.3, 0.05], material * 3);
for (const material of [VoxelMat.GlassDark, VoxelMat.GlassWarmLit]) GRAIN_M.set([0.05, 0.05, 0.05], material * 3);

const grainHash = (material: number, x: number, y: number, z: number, seed: number): number =>
  hash3(Math.floor(x / GRAIN_M[material * 3]), Math.floor(y / GRAIN_M[material * 3 + 1]), Math.floor(z / GRAIN_M[material * 3 + 2]), seed);

/** The same strength scaling as the 20 cm carve in `carve.ts`. */
function materialResistance(material: number, strength: number, exposeStuds: boolean): number {
  let resist = Math.min(1.6, Math.max(0.22, Math.cbrt(strength / Math.max(0.05, materialSpec(material).strength))));
  if (exposeStuds) {
    if (material === VoxelMat.WoodStud) resist *= 0.42;
    else if (material === VoxelMat.WoodPlank) resist *= 0.7;
  }
  if (material === VoxelMat.SteelRail) resist *= 0.55;
  return resist;
}

/** Placed cell range [a0, a1) x [b0, b1) x [c0, c1). */
type CellRange = [number, number, number, number, number, number];

/** Placed cells whose centres lie inside a world box, or null when the box misses the volume. */
function cellRange(detail: ArchitecturalDetail, dims: readonly number[], min: Vec3, max: Vec3): CellRange | null {
  const { origin, volume } = detail;
  const size = volume.voxelSizeM;
  const range: CellRange = [0, 0, 0, 0, 0, 0];
  for (let axis = 0; axis < 3; axis++) {
    const first = Math.max(0, Math.ceil((min[axis] - origin[axis]) / size - 0.5));
    const end = Math.min(dims[axis], Math.floor((max[axis] - origin[axis]) / size - 0.5) + 1);
    if (first >= end) return null;
    range[axis * 2] = first;
    range[axis * 2 + 1] = end;
  }
  return range;
}

/**
 * The cells an op removes or scorches, found without writing: the volume may be a template that
 * other details still show. `editDetails` writes them after copy on write.
 */
interface CellEdit {
  /** Placed cells the op could reach. */
  range: CellRange;
  /** Local data indices of the cells removed by the edit itself. */
  removed: number[];
  materials: number[];
  /** Local data indices of cells newly scorched. */
  scorched: number[];
}

function carveSphereCells(detail: ArchitecturalDetail, op: VoxelCarveSphereOp): CellEdit | null {
  const radius = op.radiusM;
  const scorch = op.scorchRadiusM ?? radius * 1.45;
  // The reach of `carveSphere`: a whole number of world voxels beyond the widest crater or scorch.
  const reach = Math.ceil(Math.max(radius * 1.7, scorch) / VOXEL_SIZE_M + 1) * VOXEL_SIZE_M;
  const [cx, cy, cz] = op.center;
  const placement = placementOf(detail);
  const range = cellRange(detail, placement.dims, [cx - reach, cy - reach, cz - reach], [cx + reach, cy + reach, cz + reach]);
  if (!range) return null;
  const [x0, x1, y0, y1, z0, z1] = range;
  const { volume, origin } = detail;
  const { data } = volume;
  const { base, strides: [sa, sb, sc] } = placement;
  const size = volume.voxelSizeM;
  const seed = op.seed ?? 0;
  const exposeStuds = op.exposeStuds ?? true;
  const noiseScale = 0.42 / Math.max(1, radius / VOXEL_SIZE_M / 6);
  const grainSpan = Math.min(0.28 * radius, GRAIN_LIMIT_M);
  const edit: CellEdit = { range, removed: [], materials: [], scorched: [] };
  const resistances = new Float64Array(MATERIAL_TABLE_SIZE);

  const lattice = (axis: number, cell: number): number => Math.floor((origin[axis] + (cell + 0.5) * size) / NOISE_CELL_M);
  const qx0 = lattice(0, x0), qy0 = lattice(1, y0), qz0 = lattice(2, z0);
  const nx = lattice(0, x1 - 1) - qx0 + 1, ny = lattice(1, y1 - 1) - qy0 + 1, nz = lattice(2, z1 - 1) - qz0 + 1;
  const noise = new Float32Array(nx * ny * nz).fill(Number.NaN);
  /** The 20 cm crater's noise field, so both craters bulge in the same places. */
  const jagAt = (px: number, py: number, pz: number): number => {
    const qx = Math.floor(px / NOISE_CELL_M), qy = Math.floor(py / NOISE_CELL_M), qz = Math.floor(pz / NOISE_CELL_M);
    const slot = qx - qx0 + nx * (qy - qy0 + ny * (qz - qz0));
    let value = noise[slot];
    if (Number.isNaN(value)) {
      const cell = (q: number, axis: number): number => ((q + 0.5) * NOISE_CELL_M - WORLD_ORIGIN[axis]) / VOXEL_SIZE_M - 0.5;
      value = noise[slot] = (fbm3(cell(qx, 0) * noiseScale, cell(qy, 1) * noiseScale, cell(qz, 2) * noiseScale, 3, seed) - 0.5) * 0.9;
    }
    return value;
  };

  for (let z = z0; z < z1; z++) {
    const pz = origin[2] + (z + 0.5) * size;
    for (let y = y0; y < y1; y++) {
      const py = origin[1] + (y + 0.5) * size;
      const span = reach * reach - (py - cy) ** 2 - (pz - cz) ** 2;
      if (span < 0) continue;
      const half = Math.sqrt(span);
      const first = Math.max(x0, Math.ceil((cx - half - origin[0]) / size - 0.5));
      const end = Math.min(x1, Math.floor((cx + half - origin[0]) / size - 0.5) + 1);
      const row = base + y * sb + z * sc;
      for (let x = first; x < end; x++) {
        const index = row + x * sa;
        const value = data[index];
        if (value === 0) continue;
        const px = origin[0] + (x + 0.5) * size;
        const distance = Math.sqrt((px - cx) ** 2 + (py - cy) ** 2 + (pz - cz) ** 2);
        const material = value & VOXEL_MATERIAL_MASK;
        const resist = resistances[material] || (resistances[material] = materialResistance(material, op.strength, exposeStuds));
        const scorched = (value & VOXEL_FLAG_SCORCHED) !== 0;
        // Inside the narrowest possible crater the noise cannot change the outcome.
        if (!(distance < (radius * 0.55 - grainSpan / 2) * resist)) {
          if (scorched && distance >= (radius * 1.45 + grainSpan / 2) * resist) continue;
          const jag = jagAt(px, py, pz);
          const grain = (grainHash(material, px, py, pz, seed + 31) - 0.5) * grainSpan;
          if (!(distance < (radius * (1 + jag) + grain) * resist)) {
            if (scorched || distance >= scorch * (1 + jag * 0.5)) continue;
            const timber = exposeStuds && (material === VoxelMat.WoodStud || material === VoxelMat.WoodPlank);
            const chance = timber ? (distance > radius * 0.9 ? 0.55 : 0.16) : 0.85;
            if (grainHash(material, px, py, pz, seed + 7) < chance) edit.scorched.push(index);
            continue;
          }
        }
        edit.removed.push(index);
        edit.materials.push(material);
      }
    }
  }
  return edit;
}

function carveBeamCells(detail: ArchitecturalDetail, op: VoxelCarveBeamOp): CellEdit | null {
  const radius = op.radiusM;
  // Widest cut (1.25 of the radius at resistance 1.6) plus the scorched rim.
  const reach = radius * 2 + BEAM_SCORCH_M;
  const { volume, origin } = detail;
  const size = volume.voxelSizeM;
  const placement = placementOf(detail);
  const { dims, base, strides: [sa, sb, sc] } = placement;
  const [ax, ay, az] = op.start;
  const ex = op.end[0] - ax, ey = op.end[1] - ay, ez = op.end[2] - az;
  // Clip the axis to the volume grown by the reach, so a long beam visits only nearby cells.
  let near = 0, far = 1;
  for (let axis = 0; axis < 3; axis++) {
    const start = op.start[axis], delta = op.end[axis] - start;
    const low = origin[axis] - reach, high = origin[axis] + dims[axis] * size + reach;
    if (delta === 0) {
      if (start < low || start > high) return null;
      continue;
    }
    const a = (low - start) / delta, b = (high - start) / delta;
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
  }
  if (near > far) return null;
  const min: Vec3 = [0, 0, 0], max: Vec3 = [0, 0, 0];
  for (let axis = 0; axis < 3; axis++) {
    const delta = op.end[axis] - op.start[axis];
    const a = op.start[axis] + delta * near, b = op.start[axis] + delta * far;
    min[axis] = Math.min(a, b) - reach;
    max[axis] = Math.max(a, b) + reach;
  }
  const range = cellRange(detail, dims, min, max);
  if (!range) return null;
  const [x0, x1, y0, y1, z0, z1] = range;
  const { data } = volume;
  const length2 = ex * ex + ey * ey + ez * ez || 1;
  const edit: CellEdit = { range, removed: [], materials: [], scorched: [] };
  const resistances = new Float64Array(MATERIAL_TABLE_SIZE);
  for (let z = z0; z < z1; z++) {
    const pz = origin[2] + (z + 0.5) * size;
    for (let y = y0; y < y1; y++) {
      const py = origin[1] + (y + 0.5) * size;
      const row = base + y * sb + z * sc;
      for (let x = x0; x < x1; x++) {
        const index = row + x * sa;
        const value = data[index];
        if (value === 0) continue;
        const px = origin[0] + (x + 0.5) * size;
        const t = Math.max(0, Math.min(1, ((px - ax) * ex + (py - ay) * ey + (pz - az) * ez) / length2));
        const distance = Math.hypot(px - ax - ex * t, py - ay - ey * t, pz - az - ez * t);
        const material = value & VOXEL_MATERIAL_MASK;
        const resist = resistances[material] || (resistances[material] = materialResistance(material, op.strength, false));
        if (distance >= radius * 1.25 * resist + BEAM_SCORCH_M) continue;
        let effective = radius * 0.75 * resist;
        if (!(distance < effective)) effective = radius * (1 + (grainHash(material, px, py, pz, 991) - 0.5) * 0.5) * resist;
        if (distance < effective) {
          edit.removed.push(index);
          edit.materials.push(material);
        } else if (distance < effective + BEAM_SCORCH_M && !(value & VOXEL_FLAG_SCORCHED)) edit.scorched.push(index);
      }
    }
  }
  return edit;
}

// ---------------------------------------------------------------------------------- support

/** The 20 cm voxels under one placed volume, and which of them can hold fine cells. */
interface SupportState {
  base: [number, number, number];
  dims: [number, number, number];
  /** Placed cell along a world axis to world voxel offset from `base`. */
  offsets: [Int32Array, Int32Array, Int32Array];
  /** World voxel offset to the first placed cell in it, with one trailing end entry. */
  firsts: [Int32Array, Int32Array, Int32Array];
  /**
   * Local cell along each local axis to its world voxel offset, already multiplied by the stride of
   * the world axis it turns into, so an anchor slot is `local[0][x] + local[1][y] + local[2][z]`.
   */
  local: [Int32Array, Int32Array, Int32Array];
  anchors: Uint8Array;
  chunks: number[];
  /** Sum of the covering chunk versions when `anchors` was read. */
  signature: number;
  /** The placement the state was built for. A changed turn or origin needs a new state. */
  turns: QuarterTurns;
  origin: Vec3;
}

const supportStates = new WeakMap<ArchitecturalDetail, SupportState>();

function signatureOf(world: VoxelWorld, chunks: readonly number[]): number {
  let sum = 0;
  for (const index of chunks) {
    const chunk = world.chunks[index];
    if (chunk) sum += chunk.version + 1;
  }
  return sum;
}

function readAnchors(world: VoxelWorld, { base, dims }: SupportState): Uint8Array {
  const anchors = new Uint8Array(dims[0] * dims[1] * dims[2]);
  let n = 0;
  for (let k = base[2]; k < base[2] + dims[2]; k++)
    for (let j = base[1]; j < base[1] + dims[1]; j++)
      for (let i = base[0]; i < base[0] + dims[0]; i++, n++)
        if (
          world.get(i, j, k) || world.get(i, j - 1, k) || world.get(i - 1, j, k) || world.get(i + 1, j, k) ||
          world.get(i, j, k - 1) || world.get(i, j, k + 1) || world.get(i, j + 1, k)
        )
          anchors[n] = 1;
  return anchors;
}

function createSupportState(world: VoxelWorld, detail: ArchitecturalDetail): SupportState {
  const { volume, origin } = detail;
  const size = volume.voxelSizeM;
  const placement = placementOf(detail);
  const base: [number, number, number] = [0, 0, 0];
  const dims: [number, number, number] = [0, 0, 0];
  const offsets = [] as unknown as SupportState['offsets'];
  const firsts = [] as unknown as SupportState['firsts'];
  placement.dims.forEach((count, axis) => {
    const voxelOf = (cell: number): number => Math.floor((origin[axis] + (cell + 0.5) * size - WORLD_ORIGIN[axis]) / VOXEL_SIZE_M);
    base[axis] = voxelOf(0);
    dims[axis] = voxelOf(count - 1) - base[axis] + 1;
    offsets[axis] = new Int32Array(count);
    firsts[axis] = new Int32Array(dims[axis] + 1).fill(count);
    for (let cell = count - 1; cell >= 0; cell--) {
      offsets[axis][cell] = voxelOf(cell) - base[axis];
      firsts[axis][offsets[axis][cell]] = cell;
    }
    for (let n = dims[axis] - 1; n >= 0; n--) firsts[axis][n] = Math.min(firsts[axis][n], firsts[axis][n + 1]);
  });
  const weights = [1, dims[0], dims[0] * dims[1]];
  const counts = [volume.sx, volume.sy, volume.sz];
  const local = counts.map((count, localAxis) => {
    const axis = axisOfLocal(placement.turns, localAxis);
    const table = new Int32Array(count);
    const at: [number, number, number] = [0, 0, 0];
    for (let cell = 0; cell < count; cell++) {
      at[localAxis] = cell;
      table[cell] = offsets[axis][placedCell(detail, at[0], at[1], at[2])[axis]] * weights[axis];
    }
    return table;
  }) as SupportState['local'];
  const chunks: number[] = [];
  const limits = [CHUNKS_X, CHUNKS_Y, CHUNKS_Z];
  const span = [0, 1, 2].map((axis) => [
    Math.max(0, (base[axis] - 1) >> CHUNK_SHIFT),
    Math.min(limits[axis] - 1, (base[axis] + dims[axis]) >> CHUNK_SHIFT),
  ]);
  for (let cz = span[2][0]; cz <= span[2][1]; cz++)
    for (let cy = span[1][0]; cy <= span[1][1]; cy++)
      for (let cx = span[0][0]; cx <= span[0][1]; cx++) chunks.push(chunkIndexOf(cx, cy, cz));
  const state: SupportState = {
    base, dims, offsets, firsts, local, anchors: new Uint8Array(0), chunks, signature: signatureOf(world, chunks),
    turns: placement.turns, origin: [...origin],
  };
  state.anchors = readAnchors(world, state);
  return state;
}

/** The world axis a local axis turns into. */
function axisOfLocal(turns: QuarterTurns, localAxis: number): number {
  return localAxis === 1 || turns % 2 === 0 ? localAxis : 2 - localAxis;
}

/* Walk buffers, reused between edits. Every walk takes a new serial, so stamps are never cleared. */
let stamps = new Int32Array(0);
let stack = new Int32Array(1024);
let trail = new Int32Array(1024);
let serial = 0;

const grown = (buffer: Int32Array, length: number): Int32Array<ArrayBuffer> => {
  const next = new Int32Array(Math.max(length, buffer.length * 2));
  next.set(buffer);
  return next;
};

/**
 * Remove every piece reachable from `seeds` that holds no anchored cell; `visit` sees each cell.
 * `writable` returns the cells to clear, copied first when the volume is shared.
 */
function removeUnsupported(
  detail: ArchitecturalDetail,
  state: SupportState,
  seeds: readonly number[],
  visit: (index: number, material: number) => void,
  writable: () => Uint8Array = () => detail.volume.data,
): void {
  let { data } = detail.volume;
  const { sx, sy, sz } = detail.volume;
  const layer = sx * sy;
  const [lx, ly, lz] = state.local;
  if (stamps.length < data.length) stamps = new Int32Array(data.length);
  if (serial > 0x40000000) {
    stamps.fill(0);
    serial = 0;
  }
  const searchSerial = serial + 1;
  for (const seed of seeds) {
    if (data[seed] === 0 || stamps[seed] >= searchSerial) continue;
    const walk = ++serial;
    let top = 0, length = 0, supported = false;
    const push = (index: number): void => {
      if (data[index] === 0 || stamps[index] === walk) return;
      // Cells of an earlier walk that are still solid are supported.
      if (stamps[index] >= searchSerial) {
        supported = true;
        return;
      }
      stamps[index] = walk;
      if (top === stack.length) stack = grown(stack, top + 1);
      stack[top++] = index;
      if (length === trail.length) trail = grown(trail, length + 1);
      trail[length++] = index;
    };
    push(seed);
    while (top > 0 && !supported) {
      const index = stack[--top];
      const x = index % sx, y = Math.floor(index / sx) % sy, z = Math.floor(index / layer);
      if (state.anchors[lx[x] + ly[y] + lz[z]]) {
        supported = true;
        break;
      }
      // Pushed last is walked first: down, toward the ground.
      if (y + 1 < sy) push(index + sx);
      if (x + 1 < sx) push(index + 1);
      if (x > 0) push(index - 1);
      if (z + 1 < sz) push(index + layer);
      if (z > 0) push(index - layer);
      if (y > 0) push(index - sx);
    }
    if (supported) continue;
    data = writable();
    for (let n = 0; n < length; n++) {
      const index = trail[n];
      visit(index, data[index] & VOXEL_MATERIAL_MASK);
      data[index] = 0;
    }
  }
}

function supportStateOf(world: VoxelWorld, detail: ArchitecturalDetail): [SupportState, boolean] {
  const state = supportStates.get(detail);
  const { origin } = detail;
  if (state && state.turns === (detail.quarterTurns ?? 0) && state.origin.every((value, axis) => value === origin[axis])) return [state, false];
  const created = createSupportState(world, detail);
  supportStates.set(detail, created);
  return [created, true];
}

/** Solid cells that an edit may have cut loose. Call after the edit's cells were written. */
function supportSeeds(world: VoxelWorld, detail: ArchitecturalDetail, edit: CellEdit | null): [SupportState, number[]] {
  const { data } = detail.volume;
  const { base: first, strides: [sa, sb, sc] } = placementOf(detail);
  const seeds: number[] = [];
  const [state, created] = supportStateOf(world, detail);
  if (created) {
    // Without an earlier reading, check every unanchored cell the edit could reach.
    if (edit) {
      const [x0, x1, y0, y1, z0, z1] = edit.range;
      const [ox, oy, oz] = state.offsets;
      const [ni, nj] = state.dims;
      for (let z = z0; z < z1; z++)
        for (let y = y0; y < y1; y++)
          for (let x = x0; x < x1; x++) {
            const index = first + x * sa + y * sb + z * sc;
            if (data[index] && !state.anchors[ox[x] + ni * (oy[y] + nj * oz[z])]) seeds.push(index);
          }
    }
  } else {
    const signature = signatureOf(world, state.chunks);
    if (signature !== state.signature) {
      const anchors = readAnchors(world, state);
      const [fx, fy, fz] = state.firsts;
      const [ni, nj] = state.dims;
      for (let n = 0; n < anchors.length; n++) {
        if (anchors[n] || !state.anchors[n]) continue;
        const i = n % ni, j = Math.floor(n / ni) % nj, k = Math.floor(n / (ni * nj));
        for (let z = fz[k]; z < fz[k + 1]; z++)
          for (let y = fy[j]; y < fy[j + 1]; y++)
            for (let x = fx[i]; x < fx[i + 1]; x++) {
              const index = first + x * sa + y * sb + z * sc;
              if (data[index]) seeds.push(index);
            }
      }
      state.anchors = anchors;
      state.signature = signature;
    }
  }
  if (edit) neighbourSeeds(detail, edit.removed, seeds);
  return [state, seeds];
}

/** The solid face neighbours of cells just cleared: the pieces those cells may have cut loose. */
function neighbourSeeds(detail: ArchitecturalDetail, removed: readonly number[], seeds: number[]): void {
  const { data, sx, sy, sz } = detail.volume;
  const layer = sx * sy;
  for (const index of removed) {
    const x = index % sx, y = Math.floor(index / sx) % sy, z = Math.floor(index / layer);
    if (y > 0 && data[index - sx]) seeds.push(index - sx);
    if (x > 0 && data[index - 1]) seeds.push(index - 1);
    if (x + 1 < sx && data[index + 1]) seeds.push(index + 1);
    if (z > 0 && data[index - layer]) seeds.push(index - layer);
    if (z + 1 < sz && data[index + layer]) seeds.push(index + layer);
    if (y + 1 < sy && data[index + sx]) seeds.push(index + sx);
  }
}

/** Fine cells cleared outside the carve ops, by detail, as volume indices. */
export type ClearedArchitecturalCells = ReadonlyMap<ArchitecturalDetail, readonly number[]>;

function editDetails(
  world: VoxelWorld,
  op: VoxelCarveSphereOp | VoxelCarveBeamOp | null,
  cleared?: ClearedArchitecturalCells,
): ArchitecturalCarveResult {
  const changed: ArchitecturalDetail[] = [];
  let samples: ArchitecturalCarveResult['samples'] = [];
  let removed = 0;
  /** Removed material not yet represented by a sample. The first removed cell is always sampled. */
  let unsampled = SAMPLE_VOLUME_M3;
  let references: Map<VoxelVolume, number> | null = null;
  const writable = (detail: ArchitecturalDetail): Uint8Array =>
    exclusiveVolume(world, detail, (references ??= countVolumeReferences(world.architecturalDetails))).data;
  for (const detail of world.architecturalDetails) {
    const edit = !op ? null : op.kind === 'sphere' ? carveSphereCells(detail, op) : carveBeamCells(detail, op);
    const size = detail.volume.voxelSizeM;
    const before = removed;
    const record = (index: number, material: number): void => {
      removed++;
      unsampled += size ** 3;
      if (unsampled < SAMPLE_VOLUME_M3) return;
      unsampled %= SAMPLE_VOLUME_M3;
      samples.push({ position: cellCentre(detail, index), material: material as VoxelMat });
    };
    if (edit && (edit.removed.length || edit.scorched.length)) {
      const data = writable(detail);
      for (const index of edit.scorched) data[index] |= VOXEL_FLAG_SCORCHED;
      for (const index of edit.removed) data[index] = 0;
      edit.removed.forEach((index, n) => record(index, edit.materials[n]));
    }
    const [state, seeds] = supportSeeds(world, detail, edit);
    const loose = cleared?.get(detail);
    if (loose) neighbourSeeds(detail, loose, seeds);
    if (seeds.length) removeUnsupported(detail, state, seeds, record, () => writable(detail));
    if (removed > before || edit?.scorched.length) changed.push(detail);
  }
  if (samples.length > SAMPLE_LIMIT) {
    const stride = Math.ceil(samples.length / SAMPLE_LIMIT);
    samples = samples.filter((_, n) => n % stride === 0);
  }
  return { changed, removed, samples };
}

/**
 * Carve the fine details with the op the 20 cm world was just carved with, then drop the pieces left
 * without support. Call after `carveSphere` / `carveBeam`, so lost support is seen. A detail whose
 * volume is shared gets its own copy before its first changed cell.
 */
export function carveArchitecturalDetails(
  world: VoxelWorld,
  op: VoxelCarveSphereOp | VoxelCarveBeamOp,
  cleared?: ClearedArchitecturalCells,
): ArchitecturalCarveResult {
  return editDetails(world, op, cleared);
}

/**
 * Drop fine pieces whose support was removed by a 20 cm edit that was not a carve op. `cleared`
 * names fine cells removed directly since the last settle: a piece they cut off from its anchors
 * is found even where no anchor changed under it.
 */
export function settleArchitecturalDetails(world: VoxelWorld, cleared?: ClearedArchitecturalCells): ArchitecturalCarveResult {
  return editDetails(world, null, cleared);
}

/** Record which 20 cm voxels support each detail. Call once the world and details are complete. */
export function primeArchitecturalDetails(world: VoxelWorld): void {
  for (const detail of world.architecturalDetails) supportStates.set(detail, createSupportState(world, detail));
}

/** Solid cells in pieces that reach no anchor. A newly built detail should have none. */
export function countUnsupportedCells(world: VoxelWorld, detail: ArchitecturalDetail): number {
  const { sx, sy, sz, voxelSizeM, data } = detail.volume;
  const volume = new VoxelVolume(sx, sy, sz, voxelSizeM);
  volume.data.set(data);
  const copy: ArchitecturalDetail = { ...detail, volume };
  const seeds: number[] = [];
  for (let index = 0; index < data.length; index++) if (data[index]) seeds.push(index);
  let count = 0;
  removeUnsupported(copy, createSupportState(world, copy), seeds, () => count++);
  return count;
}

/** The solid fine cell holding a world point, if any. `cell` is in the volume's local axes. */
export function sampleArchitecturalDetails(world: VoxelWorld, position: Vec3): ArchitecturalSample | null {
  for (const detail of world.architecturalDetails) {
    const { volume, origin } = detail;
    const size = volume.voxelSizeM;
    const { dims } = placementOf(detail);
    const a = Math.floor((position[0] - origin[0]) / size);
    const b = Math.floor((position[1] - origin[1]) / size);
    const c = Math.floor((position[2] - origin[2]) / size);
    if (a < 0 || b < 0 || c < 0 || a >= dims[0] || b >= dims[1] || c >= dims[2]) continue;
    const [x, y, z] = localCell(detail, a, b, c);
    const value = volume.getVoxel(x, y, z);
    if (value)
      return { detail, cell: [x, y, z], material: (value & VOXEL_MATERIAL_MASK) as VoxelMat, scorched: (value & VOXEL_FLAG_SCORCHED) !== 0 };
  }
  return null;
}
