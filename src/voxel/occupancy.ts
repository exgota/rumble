/**
 * Compact GPU occupancy brickmap + albedo cascade for real-time voxel ray tracing.
 *
 * Level 2 (3.2 m): `table[chunkIndex]` = slot + 1 (0 = empty chunk) and `chunkAlbedo[chunkIndex]`.
 * Each slot in `pool` (SLOT_WORDS u32):
 *   [0, 2)    64-bit sub-brick mask: bit sb set when 4x4x4 sub-brick sb (0.8 m) holds any voxel
 *   [2, 130)  4096-bit voxel occupancy, sub-brick-major: word 2 + sb*2 + (b >> 5), bit b & 31
 *   [130,194) per-sub-brick albedo rgba8 (sRGB rgb, a = emissive strength) - albedo cascade level 0
 * sb = (lx>>2) + 4*((ly>>2) + 4*(lz>>2)), b = (lx&3) + 4*((ly&3) + 4*(lz&3)).
 *
 * Carving updates only the touched chunks (typically < 0.3 ms for a rocket crater) and records the
 * exact slot / table ranges the GPU backends must re-upload.
 */
import { CHUNK_COUNT, CHUNK_DIM, CHUNK_VOLUME, type VoxelWorld } from './world';
import { MATERIAL_TABLE_SIZE, VOXEL_MATERIAL_MASK, materialSpec } from './materials';

export const SLOT_MASK_OFFSET = 0;
export const SLOT_BITS_OFFSET = 2;
export const SLOT_ALBEDO_OFFSET = 130;
export const SLOT_WORDS = 194;

const LUT_WORD = new Uint16Array(CHUNK_VOLUME);
const LUT_BIT = new Uint32Array(CHUNK_VOLUME);
const LUT_SB = new Uint8Array(CHUNK_VOLUME);
for (let lz = 0; lz < CHUNK_DIM; lz++)
  for (let ly = 0; ly < CHUNK_DIM; ly++)
    for (let lx = 0; lx < CHUNK_DIM; lx++) {
      const li = lx + CHUNK_DIM * (ly + CHUNK_DIM * lz);
      const sb = (lx >> 2) + 4 * ((ly >> 2) + 4 * (lz >> 2));
      const b = (lx & 3) + 4 * ((ly & 3) + 4 * (lz & 3));
      LUT_SB[li] = sb;
      LUT_WORD[li] = SLOT_BITS_OFFSET + sb * 2 + (b >> 5);
      LUT_BIT[li] = (1 << (b & 31)) >>> 0;
    }

const MAT_R = new Uint8Array(MATERIAL_TABLE_SIZE);
const MAT_G = new Uint8Array(MATERIAL_TABLE_SIZE);
const MAT_B = new Uint8Array(MATERIAL_TABLE_SIZE);
const MAT_E = new Uint8Array(MATERIAL_TABLE_SIZE);
for (let m = 0; m < MATERIAL_TABLE_SIZE; m++) {
  const spec = materialSpec(m);
  MAT_R[m] = spec.rgb[0];
  MAT_G[m] = spec.rgb[1];
  MAT_B[m] = spec.rgb[2];
  MAT_E[m] = Math.min(255, Math.round(spec.emissive * 60));
}

export interface OccupancyUploads {
  /** Pool storage was reallocated: re-create and fully upload GPU pool. */
  poolReallocated: boolean;
  /** Dirty slots to upload (each SLOT_WORDS words at slot * SLOT_WORDS). */
  slots: number[];
  /** Inclusive dirty table index range, or null. */
  tableRange: [number, number] | null;
}

export interface OccupancyUpdateStats {
  chunks: number;
  ms: number;
}

export class VoxelOccupancyGrid {
  readonly table = new Uint32Array(CHUNK_COUNT);
  readonly chunkAlbedo = new Uint32Array(CHUNK_COUNT);
  pool: Uint32Array;
  capacity: number;
  /** One past the highest slot ever used. */
  highWater = 0;
  private readonly freeSlots: number[] = [];
  private readonly dirtySlots = new Set<number>();
  private tableMin = Number.POSITIVE_INFINITY;
  private tableMax = -1;
  private reallocated = true;
  lastUpdate: OccupancyUpdateStats = { chunks: 0, ms: 0 };

  constructor(initialCapacity = 8192) {
    this.capacity = initialCapacity;
    this.pool = new Uint32Array(initialCapacity * SLOT_WORDS);
  }

  get usedSlots(): number {
    return this.highWater - this.freeSlots.length;
  }

  get byteSize(): number {
    return this.pool.byteLength + this.table.byteLength + this.chunkAlbedo.byteLength;
  }

  private allocateSlot(): number {
    if (this.freeSlots.length > 0) return this.freeSlots.pop()!;
    if (this.highWater >= this.capacity) {
      const nextCapacity = Math.ceil(this.capacity * 1.5);
      const next = new Uint32Array(nextCapacity * SLOT_WORDS);
      next.set(this.pool);
      this.pool = next;
      this.capacity = nextCapacity;
      this.reallocated = true;
    }
    return this.highWater++;
  }

  private markTable(index: number): void {
    if (index < this.tableMin) this.tableMin = index;
    if (index > this.tableMax) this.tableMax = index;
  }

  /** Rebuild occupancy + albedo for the listed chunks. */
  updateChunks(world: VoxelWorld, chunkIndices: Iterable<number>): OccupancyUpdateStats {
    const t0 = performance.now();
    let count = 0;
    const sumR = new Uint32Array(64);
    const sumG = new Uint32Array(64);
    const sumB = new Uint32Array(64);
    const cnt = new Uint16Array(64);
    const emax = new Uint8Array(64);
    for (const ci of chunkIndices) {
      count++;
      const chunk = world.chunkAt(ci);
      const existing = this.table[ci];
      if (!chunk || chunk.solidCount === 0) {
        if (existing !== 0) {
          this.freeSlots.push(existing - 1);
          this.table[ci] = 0;
          this.chunkAlbedo[ci] = 0;
          this.markTable(ci);
        }
        continue;
      }
      let slot: number;
      if (existing === 0) {
        slot = this.allocateSlot();
        this.table[ci] = slot + 1;
        this.markTable(ci);
      } else slot = existing - 1;
      const base = slot * SLOT_WORDS;
      const pool = this.pool;
      pool.fill(0, base, base + SLOT_WORDS);
      sumR.fill(0);
      sumG.fill(0);
      sumB.fill(0);
      cnt.fill(0);
      emax.fill(0);
      const voxels = chunk.voxels;
      let maskLo = 0;
      let maskHi = 0;
      for (let li = 0; li < CHUNK_VOLUME; li++) {
        const v = voxels[li];
        if (v === 0) continue;
        const m = v & VOXEL_MATERIAL_MASK;
        const sb = LUT_SB[li];
        pool[base + LUT_WORD[li]] |= LUT_BIT[li];
        if (sb < 32) maskLo |= 1 << sb;
        else maskHi |= 1 << (sb - 32);
        // Scorched voxels darken the cascade too.
        const scorch = v & 0x40 ? 0.35 : 1;
        sumR[sb] += MAT_R[m] * scorch;
        sumG[sb] += MAT_G[m] * scorch;
        sumB[sb] += MAT_B[m] * scorch;
        cnt[sb]++;
        if (MAT_E[m] > emax[sb]) emax[sb] = MAT_E[m];
      }
      pool[base + SLOT_MASK_OFFSET] = maskLo >>> 0;
      pool[base + SLOT_MASK_OFFSET + 1] = maskHi >>> 0;
      let tr = 0, tg = 0, tb = 0, tn = 0, te = 0;
      for (let sb = 0; sb < 64; sb++) {
        const n = cnt[sb];
        if (n === 0) continue;
        const r = Math.round(sumR[sb] / n);
        const g = Math.round(sumG[sb] / n);
        const b = Math.round(sumB[sb] / n);
        pool[base + SLOT_ALBEDO_OFFSET + sb] = (r | (g << 8) | (b << 16) | (emax[sb] << 24)) >>> 0;
        tr += sumR[sb];
        tg += sumG[sb];
        tb += sumB[sb];
        tn += n;
        te = Math.max(te, emax[sb]);
      }
      this.chunkAlbedo[ci] = (Math.round(tr / tn) | (Math.round(tg / tn) << 8) | (Math.round(tb / tn) << 16) | (te << 24)) >>> 0;
      this.markTable(ci);
      this.dirtySlots.add(slot);
    }
    this.lastUpdate = { chunks: count, ms: performance.now() - t0 };
    return this.lastUpdate;
  }

  buildAll(world: VoxelWorld): OccupancyUpdateStats {
    const all: number[] = [];
    for (let i = 0; i < world.chunks.length; i++) if (world.chunks[i]) all.push(i);
    return this.updateChunks(world, all);
  }

  takeUploads(): OccupancyUploads {
    const uploads: OccupancyUploads = {
      poolReallocated: this.reallocated,
      slots: [...this.dirtySlots],
      tableRange: this.tableMax >= 0 ? [this.tableMin, this.tableMax] : null,
    };
    this.reallocated = false;
    this.dirtySlots.clear();
    this.tableMin = Number.POSITIVE_INFINITY;
    this.tableMax = -1;
    return uploads;
  }

  /** CPU reference query (tests / sim raycasts): is voxel (i, j, k) occupied? */
  occupied(i: number, j: number, k: number, chunkIndex: number): boolean {
    const slot = this.table[chunkIndex];
    if (slot === 0) return false;
    const li = (i & 15) + 16 * ((j & 15) + 16 * (k & 15));
    return (this.pool[(slot - 1) * SLOT_WORDS + LUT_WORD[li]] & LUT_BIT[li]) !== 0;
  }
}
