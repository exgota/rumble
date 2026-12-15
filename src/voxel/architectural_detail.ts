/**
 * Architectural detail stored finer than the 20 cm world: upper Painted Ladies fronts and lamps.
 *
 * Each detail is a dense voxel volume aligned with the world axes. Cell (x, y, z) covers
 * `origin + (x, y, z) * s` up to `origin + (x + 1, y + 1, z + 1) * s`, where s is the volume's
 * `voxelSizeM`. Details are not part of the world's solid count, occupancy or support search.
 *
 * Support: a fine cell is anchored when the 20 cm voxel holding its centre, or one of that voxel's
 * six face neighbours, is solid. After an edit, face-connected pieces of a volume that no longer
 * reach an anchored cell are removed. Support does not pass from one volume to another.
 */
import { VOXEL_SIZE_M, VoxelMat, type Vec3, type VoxelCarveBeamOp, type VoxelCarveSphereOp } from '../shared/v4_protocol';
import { MATERIAL_TABLE_SIZE, VOXEL_FLAG_SCORCHED, VOXEL_MATERIAL_MASK, materialSpec } from './materials';
import { fbm3, hash3 } from './noise';
import { VoxelVolume } from './sculpt';
import { CHUNKS_X, CHUNKS_Y, CHUNKS_Z, CHUNK_SHIFT, WORLD_ORIGIN, chunkIndexOf, type VoxelWorld } from './world';

export interface ArchitecturalDetail {
  kind: 'facade' | 'lamp';
  /** Minimum world corner of the volume, metres. */
  origin: Vec3;
  /** Dense cells in world X, Y, Z order; `voxelSizeM` is the edge of one cell in metres. */
  volume: VoxelVolume;
  houseId?: number;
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

/** Cell range [x0, x1) x [y0, y1) x [z0, z1). */
type CellRange = [number, number, number, number, number, number];

/** Cells whose centres lie inside a world box, or null when the box misses the volume. */
function cellRange(detail: ArchitecturalDetail, min: Vec3, max: Vec3): CellRange | null {
  const { origin, volume } = detail;
  const size = volume.voxelSizeM;
  const dims = [volume.sx, volume.sy, volume.sz];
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

interface CellEdit {
  range: CellRange;
  /** Indices of the cells removed by the edit itself. */
  removed: number[];
  materials: number[];
  scorched: boolean;
}

function carveSphereCells(detail: ArchitecturalDetail, op: VoxelCarveSphereOp): CellEdit | null {
  const radius = op.radiusM;
  const scorch = op.scorchRadiusM ?? radius * 1.45;
  // The reach of `carveSphere`: a whole number of world voxels beyond the widest crater or scorch.
  const reach = Math.ceil(Math.max(radius * 1.7, scorch) / VOXEL_SIZE_M + 1) * VOXEL_SIZE_M;
  const [cx, cy, cz] = op.center;
  const range = cellRange(detail, [cx - reach, cy - reach, cz - reach], [cx + reach, cy + reach, cz + reach]);
  if (!range) return null;
  const [x0, x1, y0, y1, z0, z1] = range;
  const { volume, origin } = detail;
  const { data, sx, sy } = volume;
  const size = volume.voxelSizeM;
  const seed = op.seed ?? 0;
  const exposeStuds = op.exposeStuds ?? true;
  const noiseScale = 0.42 / Math.max(1, radius / VOXEL_SIZE_M / 6);
  const grainSpan = Math.min(0.28 * radius, GRAIN_LIMIT_M);
  const edit: CellEdit = { range, removed: [], materials: [], scorched: false };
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
      for (let x = first; x < end; x++) {
        const index = x + sx * (y + sy * z);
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
            if (grainHash(material, px, py, pz, seed + 7) < chance) {
              data[index] = value | VOXEL_FLAG_SCORCHED;
              edit.scorched = true;
            }
            continue;
          }
        }
        data[index] = 0;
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
  const [ax, ay, az] = op.start;
  const ex = op.end[0] - ax, ey = op.end[1] - ay, ez = op.end[2] - az;
  // Clip the axis to the volume grown by the reach, so a long beam visits only nearby cells.
  let near = 0, far = 1;
  const dims = [volume.sx, volume.sy, volume.sz];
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
  const range = cellRange(detail, min, max);
  if (!range) return null;
  const [x0, x1, y0, y1, z0, z1] = range;
  const { data, sx, sy } = volume;
  const length2 = ex * ex + ey * ey + ez * ez || 1;
  const edit: CellEdit = { range, removed: [], materials: [], scorched: false };
  const resistances = new Float64Array(MATERIAL_TABLE_SIZE);
  for (let z = z0; z < z1; z++) {
    const pz = origin[2] + (z + 0.5) * size;
    for (let y = y0; y < y1; y++) {
      const py = origin[1] + (y + 0.5) * size;
      for (let x = x0; x < x1; x++) {
        const index = x + sx * (y + sy * z);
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
          data[index] = 0;
          edit.removed.push(index);
          edit.materials.push(material);
        } else if (distance < effective + BEAM_SCORCH_M && !(value & VOXEL_FLAG_SCORCHED)) {
          data[index] = value | VOXEL_FLAG_SCORCHED;
          edit.scorched = true;
        }
      }
    }
  }
  return edit;
}

// ---------------------------------------------------------------------------------- support

/** The 20 cm voxels under one volume, and which of them can hold fine cells. */
interface SupportState {
  base: [number, number, number];
  dims: [number, number, number];
  /** Fine cell along an axis to world voxel offset from `base`. */
  offsets: [Int32Array, Int32Array, Int32Array];
  /** World voxel offset to the first fine cell in it, with one trailing end entry. */
  firsts: [Int32Array, Int32Array, Int32Array];
  anchors: Uint8Array;
  chunks: number[];
  /** Sum of the covering chunk versions when `anchors` was read. */
  signature: number;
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
  const base: [number, number, number] = [0, 0, 0];
  const dims: [number, number, number] = [0, 0, 0];
  const offsets = [] as unknown as SupportState['offsets'];
  const firsts = [] as unknown as SupportState['firsts'];
  [volume.sx, volume.sy, volume.sz].forEach((count, axis) => {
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
  const chunks: number[] = [];
  const limits = [CHUNKS_X, CHUNKS_Y, CHUNKS_Z];
  const span = [0, 1, 2].map((axis) => [
    Math.max(0, (base[axis] - 1) >> CHUNK_SHIFT),
    Math.min(limits[axis] - 1, (base[axis] + dims[axis]) >> CHUNK_SHIFT),
  ]);
  for (let cz = span[2][0]; cz <= span[2][1]; cz++)
    for (let cy = span[1][0]; cy <= span[1][1]; cy++)
      for (let cx = span[0][0]; cx <= span[0][1]; cx++) chunks.push(chunkIndexOf(cx, cy, cz));
  const state: SupportState = { base, dims, offsets, firsts, anchors: new Uint8Array(0), chunks, signature: signatureOf(world, chunks) };
  state.anchors = readAnchors(world, state);
  return state;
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

/** Remove every piece reachable from `seeds` that holds no anchored cell; `visit` sees each cell. */
function removeUnsupported(
  detail: ArchitecturalDetail,
  state: SupportState,
  seeds: readonly number[],
  visit: (index: number, material: number) => void,
): void {
  const { data, sx, sy, sz } = detail.volume;
  const layer = sx * sy;
  const [ox, oy, oz] = state.offsets;
  const [ni, nj] = state.dims;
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
      if (state.anchors[ox[x] + ni * (oy[y] + nj * oz[z])]) {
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
    for (let n = 0; n < length; n++) {
      const index = trail[n];
      visit(index, data[index] & VOXEL_MATERIAL_MASK);
      data[index] = 0;
    }
  }
}

/** Solid cells that an edit may have cut loose. */
function supportSeeds(world: VoxelWorld, detail: ArchitecturalDetail, edit: CellEdit | null): [SupportState, number[]] {
  const { data, sx, sy, sz } = detail.volume;
  const layer = sx * sy;
  const seeds: number[] = [];
  let state = supportStates.get(detail);
  if (!state) {
    supportStates.set(detail, (state = createSupportState(world, detail)));
    // Without an earlier reading, check every unanchored cell the edit could reach.
    if (edit) {
      const [x0, x1, y0, y1, z0, z1] = edit.range;
      const [ox, oy, oz] = state.offsets;
      const [ni, nj] = state.dims;
      for (let z = z0; z < z1; z++)
        for (let y = y0; y < y1; y++)
          for (let x = x0; x < x1; x++) {
            const index = x + sx * (y + sy * z);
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
            for (let x = fx[i]; x < fx[i + 1]; x++) if (data[x + sx * (y + sy * z)]) seeds.push(x + sx * (y + sy * z));
      }
      state.anchors = anchors;
      state.signature = signature;
    }
  }
  if (edit)
    for (const index of edit.removed) {
      const x = index % sx, y = Math.floor(index / sx) % sy, z = Math.floor(index / layer);
      if (y > 0 && data[index - sx]) seeds.push(index - sx);
      if (x > 0 && data[index - 1]) seeds.push(index - 1);
      if (x + 1 < sx && data[index + 1]) seeds.push(index + 1);
      if (z > 0 && data[index - layer]) seeds.push(index - layer);
      if (z + 1 < sz && data[index + layer]) seeds.push(index + layer);
      if (y + 1 < sy && data[index + sx]) seeds.push(index + sx);
    }
  return [state, seeds];
}

function editDetails(world: VoxelWorld, op: VoxelCarveSphereOp | VoxelCarveBeamOp | null): ArchitecturalCarveResult {
  const changed: ArchitecturalDetail[] = [];
  let samples: ArchitecturalCarveResult['samples'] = [];
  let removed = 0;
  /** Removed material not yet represented by a sample. The first removed cell is always sampled. */
  let unsampled = SAMPLE_VOLUME_M3;
  for (const detail of world.architecturalDetails) {
    const edit = !op ? null : op.kind === 'sphere' ? carveSphereCells(detail, op) : carveBeamCells(detail, op);
    const { volume, origin } = detail;
    const size = volume.voxelSizeM;
    const before = removed;
    const record = (index: number, material: number): void => {
      removed++;
      unsampled += size ** 3;
      if (unsampled < SAMPLE_VOLUME_M3) return;
      unsampled %= SAMPLE_VOLUME_M3;
      const x = index % volume.sx, y = Math.floor(index / volume.sx) % volume.sy, z = Math.floor(index / (volume.sx * volume.sy));
      samples.push({
        position: [origin[0] + (x + 0.5) * size, origin[1] + (y + 0.5) * size, origin[2] + (z + 0.5) * size],
        material: material as VoxelMat,
      });
    };
    edit?.removed.forEach((index, n) => record(index, edit.materials[n]));
    const [state, seeds] = supportSeeds(world, detail, edit);
    if (seeds.length) removeUnsupported(detail, state, seeds, record);
    if (removed > before || edit?.scorched) changed.push(detail);
  }
  if (samples.length > SAMPLE_LIMIT) {
    const stride = Math.ceil(samples.length / SAMPLE_LIMIT);
    samples = samples.filter((_, n) => n % stride === 0);
  }
  return { changed, removed, samples };
}

/**
 * Carve the fine details with the op the 20 cm world was just carved with, then drop the pieces left
 * without support. Call after `carveSphere` / `carveBeam`, so lost support is seen.
 */
export function carveArchitecturalDetails(world: VoxelWorld, op: VoxelCarveSphereOp | VoxelCarveBeamOp): ArchitecturalCarveResult {
  return editDetails(world, op);
}

/** Drop fine pieces whose support was removed by a 20 cm edit that was not a carve op. */
export function settleArchitecturalDetails(world: VoxelWorld): ArchitecturalCarveResult {
  return editDetails(world, null);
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

/** The solid fine cell holding a world point, if any. */
export function sampleArchitecturalDetails(world: VoxelWorld, position: Vec3): ArchitecturalSample | null {
  for (const detail of world.architecturalDetails) {
    const { volume, origin } = detail;
    const size = volume.voxelSizeM;
    const x = Math.floor((position[0] - origin[0]) / size);
    const y = Math.floor((position[1] - origin[1]) / size);
    const z = Math.floor((position[2] - origin[2]) / size);
    const value = volume.getVoxel(x, y, z);
    if (value)
      return { detail, cell: [x, y, z], material: (value & VOXEL_MATERIAL_MASK) as VoxelMat, scorched: (value & VOXEL_FLAG_SCORCHED) !== 0 };
  }
  return null;
}
