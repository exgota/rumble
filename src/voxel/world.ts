/**
 * Sparse ~20 cm micro-voxel world: 16x16x16 chunks over the shared SF bounds.
 *
 * Voxel grid coordinates (i, j, k) are integer cells; world metres are
 * `origin + (i, j, k) * VOXEL_SIZE_M`. Chunk (cx, cy, cz) covers voxels [c*16, c*16 + 16).
 */
import {
  SF_WORLD_BOUNDS,
  VOXEL_CHUNK_DIM,
  VOXEL_SIZE_M,
  type Vec3,
} from '../shared/v4_protocol';
import type { ArchitecturalDetail } from './architectural_detail';
import type { VoxelSink } from './sculpt';

export const CHUNK_DIM = VOXEL_CHUNK_DIM;
export const CHUNK_SHIFT = 4;
export const CHUNK_MASK = CHUNK_DIM - 1;
export const CHUNK_VOLUME = CHUNK_DIM * CHUNK_DIM * CHUNK_DIM;

export const GRID_X = Math.round((SF_WORLD_BOUNDS.maxX - SF_WORLD_BOUNDS.minX) / VOXEL_SIZE_M); // 960
export const GRID_Y = Math.round((SF_WORLD_BOUNDS.maxY - SF_WORLD_BOUNDS.minY) / VOXEL_SIZE_M); // 500
export const GRID_Z = Math.round((SF_WORLD_BOUNDS.maxZ - SF_WORLD_BOUNDS.minZ) / VOXEL_SIZE_M); // 960

export const CHUNKS_X = Math.ceil(GRID_X / CHUNK_DIM); // 60
export const CHUNKS_Y = Math.ceil(GRID_Y / CHUNK_DIM); // 32
export const CHUNKS_Z = Math.ceil(GRID_Z / CHUNK_DIM); // 60
export const CHUNK_COUNT = CHUNKS_X * CHUNKS_Y * CHUNKS_Z;

export const WORLD_ORIGIN: Vec3 = [SF_WORLD_BOUNDS.minX, SF_WORLD_BOUNDS.minY, SF_WORLD_BOUNDS.minZ];

export const chunkIndexOf = (cx: number, cy: number, cz: number): number => cx + CHUNKS_X * (cy + CHUNKS_Y * cz);

export const chunkCoordsOf = (index: number): [number, number, number] => {
  const cx = index % CHUNKS_X;
  const rest = (index - cx) / CHUNKS_X;
  const cy = rest % CHUNKS_Y;
  const cz = (rest - cy) / CHUNKS_Y;
  return [cx, cy, cz];
};

export const chunkKeyOf = (index: number): string => chunkCoordsOf(index).join(',');

export const localIndex = (lx: number, ly: number, lz: number): number => lx + CHUNK_DIM * (ly + CHUNK_DIM * lz);

export class VoxelChunk {
  readonly voxels = new Uint8Array(CHUNK_VOLUME);
  solidCount = 0;
  /** Incremented on every voxel mutation. */
  version = 0;
  constructor(
    readonly index: number,
    readonly cx: number,
    readonly cy: number,
    readonly cz: number,
  ) {}
}

export const inGrid = (i: number, j: number, k: number): boolean =>
  i >= 0 && j >= 0 && k >= 0 && i < GRID_X && j < GRID_Y && k < GRID_Z;

export class VoxelWorld implements VoxelSink {
  /** Optional continuous street grade drawn over the pristine voxel ground. The grade runs along x:
   * `heights` holds the surface in millimetres at every x corner and `planes` the voxel row of the
   * ground's top face in every x column. Corners with x outside [first, end] and columns inside an
   * exclusion rectangle [i0, k0, i1, k1) keep their voxel heights. A stream without planes carries
   * no fitted grade. Occupancy, ray queries, structural support and holes remain voxel based. */
  road?: { first: number; end: number; heights: Int32Array; slots: number[]; planes?: ArrayLike<number>; exclusions?: number[] };
  /** Fine voxel volumes drawn over the 20 cm grid; see `architectural_detail.ts`. */
  architecturalDetails: ArchitecturalDetail[] = [];
  readonly chunks: (VoxelChunk | undefined)[] = new Array(CHUNK_COUNT);
  /** Chunks whose mesh / occupancy must be rebuilt. */
  readonly dirtyChunks = new Set<number>();
  /** Monotonic counter bumped on any mutation. */
  revision = 0;
  private solidTotal = 0;

  get solidVoxelCount(): number {
    return this.solidTotal;
  }

  get allocatedChunkCount(): number {
    let n = 0;
    for (const c of this.chunks) if (c && c.solidCount > 0) n++;
    return n;
  }

  /** Restore one complete, immutable-at-load chunk from material run lengths.
   * Once installed, the bytes are ordinary editable voxels. */
  restoreChunk(index: number, version: number, runs: Uint16Array): void {
    if (index >= CHUNK_COUNT || this.chunks[index]) throw new Error('Invalid or duplicate city chunk');
    const chunk = new VoxelChunk(index, ...chunkCoordsOf(index));
    let cursor = 0;
    for (let i = 0; i < runs.length; i++) {
      const run = runs[i];
      const count = (run >> 8) + 1;
      const material = run & 255;
      if (material) {
        chunk.voxels.fill(material, cursor, cursor + count);
        chunk.solidCount += count;
      }
      cursor += count;
    }
    if (cursor !== CHUNK_VOLUME) throw new Error('Incomplete city voxel runs');
    this.solidTotal += chunk.solidCount;
    chunk.version = version;
    this.chunks[index] = chunk;
  }

  /** World metres to voxel cell. */
  static toVoxel(x: number, y: number, z: number): [number, number, number] {
    return [
      Math.floor((x - WORLD_ORIGIN[0]) / VOXEL_SIZE_M),
      Math.floor((y - WORLD_ORIGIN[1]) / VOXEL_SIZE_M),
      Math.floor((z - WORLD_ORIGIN[2]) / VOXEL_SIZE_M),
    ];
  }

  /** Voxel cell centre in world metres. */
  static toWorld(i: number, j: number, k: number): Vec3 {
    return [
      WORLD_ORIGIN[0] + (i + 0.5) * VOXEL_SIZE_M,
      WORLD_ORIGIN[1] + (j + 0.5) * VOXEL_SIZE_M,
      WORLD_ORIGIN[2] + (k + 0.5) * VOXEL_SIZE_M,
    ];
  }

  static voxelY(y: number): number {
    return Math.floor((y - WORLD_ORIGIN[1]) / VOXEL_SIZE_M);
  }

  chunkAt(index: number): VoxelChunk | undefined {
    return this.chunks[index];
  }

  get(i: number, j: number, k: number): number {
    if (!inGrid(i, j, k)) return 0;
    const chunk = this.chunks[chunkIndexOf(i >> CHUNK_SHIFT, j >> CHUNK_SHIFT, k >> CHUNK_SHIFT)];
    if (!chunk) return 0;
    return chunk.voxels[localIndex(i & CHUNK_MASK, j & CHUNK_MASK, k & CHUNK_MASK)];
  }

  getVoxel(i: number, j: number, k: number): number {
    return this.get(i, j, k);
  }

  setVoxel(i: number, j: number, k: number, value: number): void {
    this.set(i, j, k, value);
  }

  /** Returns the previous value. Marks the owning chunk (and touched neighbours) dirty. */
  set(i: number, j: number, k: number, value: number): number {
    if (!inGrid(i, j, k)) return 0;
    const cx = i >> CHUNK_SHIFT;
    const cy = j >> CHUNK_SHIFT;
    const cz = k >> CHUNK_SHIFT;
    const index = chunkIndexOf(cx, cy, cz);
    let chunk = this.chunks[index];
    if (!chunk) {
      if (value === 0) return 0;
      chunk = new VoxelChunk(index, cx, cy, cz);
      this.chunks[index] = chunk;
    }
    const lx = i & CHUNK_MASK;
    const ly = j & CHUNK_MASK;
    const lz = k & CHUNK_MASK;
    const li = localIndex(lx, ly, lz);
    const previous = chunk.voxels[li];
    if (previous === value) return previous;
    chunk.voxels[li] = value;
    if (previous === 0) {
      chunk.solidCount++;
      this.solidTotal++;
    } else if (value === 0) {
      chunk.solidCount--;
      this.solidTotal--;
    }
    chunk.version++;
    this.revision++;
    this.dirtyChunks.add(index);
    // The padded mesh reads diagonal neighbours for corner occlusion, too.
    const dx = lx === 0 && cx > 0 ? -1 : lx === CHUNK_MASK && cx + 1 < CHUNKS_X ? 1 : 0;
    const dy = ly === 0 && cy > 0 ? -1 : ly === CHUNK_MASK && cy + 1 < CHUNKS_Y ? 1 : 0;
    const dz = lz === 0 && cz > 0 ? -1 : lz === CHUNK_MASK && cz + 1 < CHUNKS_Z ? 1 : 0;
    if (dx) this.markDirty(cx + dx, cy, cz);
    if (dy) this.markDirty(cx, cy + dy, cz);
    if (dz) this.markDirty(cx, cy, cz + dz);
    if (dx && dy) this.markDirty(cx + dx, cy + dy, cz);
    if (dx && dz) this.markDirty(cx + dx, cy, cz + dz);
    if (dy && dz) this.markDirty(cx, cy + dy, cz + dz);
    if (dx && dy && dz) this.markDirty(cx + dx, cy + dy, cz + dz);
    return previous;
  }

  private markDirty(cx: number, cy: number, cz: number): void {
    const index = chunkIndexOf(cx, cy, cz);
    if (this.chunks[index]) this.dirtyChunks.add(index);
  }

  /** Fill an inclusive-exclusive voxel box. `value` may be a function of the cell. */
  fillBox(
    i0: number,
    j0: number,
    k0: number,
    i1: number,
    j1: number,
    k1: number,
    value: number | ((i: number, j: number, k: number) => number),
  ): void {
    const ai = Math.max(0, Math.min(i0, i1));
    const aj = Math.max(0, Math.min(j0, j1));
    const ak = Math.max(0, Math.min(k0, k1));
    const bi = Math.min(GRID_X, Math.max(i0, i1));
    const bj = Math.min(GRID_Y, Math.max(j0, j1));
    const bk = Math.min(GRID_Z, Math.max(k0, k1));
    const fn = typeof value === 'function';
    for (let k = ak; k < bk; k++)
      for (let j = aj; j < bj; j++)
        for (let i = ai; i < bi; i++) this.set(i, j, k, fn ? (value as (i: number, j: number, k: number) => number)(i, j, k) : (value as number));
  }

  /** Drop chunks that became empty (keeps memory compact after heavy carving). */
  compact(): void {
    for (let i = 0; i < this.chunks.length; i++) {
      const c = this.chunks[i];
      if (c && c.solidCount === 0) {
        this.chunks[i] = undefined;
        this.dirtyChunks.add(i);
      }
    }
  }

  takeDirtyChunks(): number[] {
    const list = [...this.dirtyChunks];
    this.dirtyChunks.clear();
    return list;
  }

  /** Highest solid voxel j in column (i, k), or -1. */
  columnTop(i: number, k: number, fromJ = GRID_Y - 1): number {
    for (let j = fromJ; j >= 0; j--) if (this.get(i, j, k) !== 0) return j;
    return -1;
  }
}
