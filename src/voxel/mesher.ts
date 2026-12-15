/**
 * Greedy voxel mesher with hidden-face culling, per-corner ambient-occlusion baking, AO-aware
 * diagonal flipping, and material/emissive packing.
 *
 * Packed vertex (2 x u32, 4 vertices per quad, drawn with a shared quad index buffer):
 *   word0 = x | y << 10 | z << 19 | normalId << 29        (voxel-corner coordinates, y < 512)
 *   word1 = voxelByte | ao << 8 | street grade (per mille fall toward +X) << 10 | signed vertical millimetres << 20
 * normalId: 0 +X, 1 -X, 2 +Y, 3 -Y, 4 +Z, 5 -Z.
 * Entity volume meshes (meshVolume) instead carry a signed seven-bit normal in bits 10-30 of word1.
 */
import {
  WORLD_ORIGIN,
  CHUNK_DIM,
  CHUNK_MASK,
  CHUNK_SHIFT,
  CHUNKS_X,
  CHUNKS_Y,
  CHUNKS_Z,
  GRID_X,
  GRID_Z,
  chunkCoordsOf,
  chunkIndexOf,
  type VoxelWorld,
} from './world';
import { VOXEL_SIZE_M, VoxelMat } from '../shared/v4_protocol';
import type { VoxelVolume } from './sculpt';

export const WORDS_PER_VERTEX = 2;
export const VERTICES_PER_QUAD = 4;
export const WORDS_PER_QUAD = WORDS_PER_VERTEX * VERTICES_PER_QUAD;

/** Region = 4x4x4 chunks (12.8 m cube) batched into one draw. */
export const REGION_CHUNKS = 4;
export const REGIONS_X = Math.ceil(CHUNKS_X / REGION_CHUNKS);
export const REGIONS_Y = Math.ceil(CHUNKS_Y / REGION_CHUNKS);
export const REGIONS_Z = Math.ceil(CHUNKS_Z / REGION_CHUNKS);
export const REGION_COUNT = REGIONS_X * REGIONS_Y * REGIONS_Z;

export const regionIndexOf = (rx: number, ry: number, rz: number): number => rx + REGIONS_X * (ry + REGIONS_Y * rz);
export const regionOfChunk = (chunkIndex: number): number => {
  const [cx, cy, cz] = chunkCoordsOf(chunkIndex);
  return regionIndexOf(cx >> 2, cy >> 2, cz >> 2);
};
export const regionCoordsOf = (index: number): [number, number, number] => {
  const rx = index % REGIONS_X;
  const rest = (index - rx) / REGIONS_X;
  const ry = rest % REGIONS_Y;
  const rz = (rest - ry) / REGIONS_Y;
  return [rx, ry, rz];
};

class QuadWriter {
  words: Uint32Array;
  length = 0;
  constructor(initialQuads = 256) {
    this.words = new Uint32Array(initialQuads * WORDS_PER_QUAD);
  }
  reset(): void {
    this.length = 0;
  }
  ensure(extraWords: number): void {
    if (this.length + extraWords <= this.words.length) return;
    let cap = this.words.length * 2;
    while (cap < this.length + extraWords) cap *= 2;
    const next = new Uint32Array(cap);
    next.set(this.words.subarray(0, this.length));
    this.words = next;
  }
  push(w0: number, w1: number): void {
    this.words[this.length++] = w0 >>> 0;
    this.words[this.length++] = w1 >>> 0;
  }
  snapshot(): Uint32Array {
    return this.words.slice(0, this.length);
  }
}

const vertexAo = (side1: number, side2: number, corner: number): number =>
  side1 && side2 ? 0 : 3 - (side1 + side2 + corner);

let maskScratch = new Int32Array(64 * 64);

/**
 * Greedy-mesh a padded dense grid P of size (sx+2)(sy+2)(sz+2), index (x+1) + px*((y+1) + py*(z+1)).
 * (ox, oy, oz) is added to every emitted vertex coordinate.
 */
export function greedyMeshPadded(
  P: Uint8Array,
  sx: number,
  sy: number,
  sz: number,
  ox: number,
  oy: number,
  oz: number,
  out: QuadWriter,
): void {
  const px = sx + 2;
  const py = sy + 2;
  const dims = [sx, sy, sz];
  const strides = [1, px, px * py];
  const pos = [0, 0, 0];
  const corner = [0, 0, 0];
  for (let d = 0; d < 3; d++) {
    const u = (d + 1) % 3;
    const v = (d + 2) % 3;
    const du = dims[u];
    const dv = dims[v];
    const su = strides[u];
    const sv = strides[v];
    if (maskScratch.length < du * dv) maskScratch = new Int32Array(du * dv);
    const mask = maskScratch;
    for (let sign = 1; sign >= -1; sign -= 2) {
      const normalId = d * 2 + (sign > 0 ? 0 : 1);
      const nOff = strides[d] * sign;
      for (let s = 0; s < dims[d]; s++) {
        // Build the face mask for this slice.
        let n = 0;
        let any = false;
        pos[d] = s;
        for (let iv = 0; iv < dv; iv++) {
          pos[v] = iv;
          for (let iu = 0; iu < du; iu++) {
            pos[u] = iu;
            const idx = pos[0] + 1 + (pos[1] + 1) * strides[1] + (pos[2] + 1) * strides[2];
            const a = P[idx];
            const b = idx + nOff;
            if (a === 0 || P[b] !== 0) {
              mask[n++] = 0;
              continue;
            }
            const smu = P[b - su] !== 0 ? 1 : 0;
            const spu = P[b + su] !== 0 ? 1 : 0;
            const smv = P[b - sv] !== 0 ? 1 : 0;
            const spv = P[b + sv] !== 0 ? 1 : 0;
            const cmm = P[b - su - sv] !== 0 ? 1 : 0;
            const cpm = P[b + su - sv] !== 0 ? 1 : 0;
            const cpp = P[b + su + sv] !== 0 ? 1 : 0;
            const cmp = P[b - su + sv] !== 0 ? 1 : 0;
            const ao0 = vertexAo(smu, smv, cmm);
            const ao1 = vertexAo(spu, smv, cpm);
            const ao2 = vertexAo(spu, spv, cpp);
            const ao3 = vertexAo(smu, spv, cmp);
            mask[n++] = a | (ao0 << 8) | (ao1 << 10) | (ao2 << 12) | (ao3 << 14);
            any = true;
          }
        }
        if (!any) continue;
        // Greedy merge identical keys into rectangles.
        const plane = s + (sign > 0 ? 1 : 0);
        for (let iv = 0; iv < dv; iv++) {
          for (let iu = 0; iu < du; ) {
            const key = mask[iu + iv * du];
            if (key === 0) {
              iu++;
              continue;
            }
            let w = 1;
            while (iu + w < du && mask[iu + w + iv * du] === key) w++;
            let h = 1;
            outer: while (iv + h < dv) {
              for (let k = 0; k < w; k++) if (mask[iu + k + (iv + h) * du] !== key) break outer;
              h++;
            }
            for (let hh = 0; hh < h; hh++) for (let k = 0; k < w; k++) mask[iu + k + (iv + hh) * du] = 0;
            const mat = key & 0xff;
            const ao = [(key >> 8) & 3, (key >> 10) & 3, (key >> 12) & 3, (key >> 14) & 3];
            // Corners in (u, v): c0 (iu, iv), c1 (iu+w, iv), c2 (iu+w, iv+h), c3 (iu, iv+h)
            const cu = [iu, iu + w, iu + w, iu];
            const cv = [iv, iv, iv + h, iv + h];
            let order = sign > 0 ? [0, 1, 2, 3] : [0, 3, 2, 1];
            if (ao[order[0]] + ao[order[2]] < ao[order[1]] + ao[order[3]]) order = [order[1], order[2], order[3], order[0]];
            out.ensure(WORDS_PER_QUAD);
            for (let c = 0; c < 4; c++) {
              const ci = order[c];
              corner[d] = plane;
              corner[u] = cu[ci];
              corner[v] = cv[ci];
              const x = corner[0] + ox;
              const y = corner[1] + oy;
              const z = corner[2] + oz;
              out.push(x | (y << 10) | (z << 19) | (normalId << 29), mat | (ao[ci] << 8));
            }
            iu += w;
          }
        }
      }
    }
  }
}

const PADDED_CHUNK = CHUNK_DIM + 2;
const paddedScratch = new Uint8Array(PADDED_CHUNK * PADDED_CHUNK * PADDED_CHUNK);
const chunkWriter = new QuadWriter(4096);

const CELL_MM = VOXEL_SIZE_M * 1000;
const ORIGIN_MM = WORLD_ORIGIN[1] * 1000;

const exclusionMasks = new WeakMap<object, Uint8Array>();
/** Street paving: roadway, sidewalk, rails and slot iron, paint, granite curb and quay slate. */
const PAVING = new Uint8Array(64);
for (const material of [
  VoxelMat.Asphalt, VoxelMat.WetAsphalt, VoxelMat.Sidewalk, VoxelMat.SteelRail, VoxelMat.LaneYellow, VoxelMat.WoodTrim,
  VoxelMat.TransamericaStone, VoxelMat.MetalGunmetal, VoxelMat.PlasterSlate,
]) PAVING[material] = 1;

/** One byte per ground column: 1 where the street grade does not apply. Built once per descriptor,
 * in each thread that fits meshes. */
function exclusionMask(road: NonNullable<VoxelWorld['road']>): Uint8Array {
  let mask = exclusionMasks.get(road);
  if (mask) return mask;
  mask = new Uint8Array(GRID_X * GRID_Z);
  const rectangles = road.exclusions ?? [];
  for (let n = 0; n + 3 < rectangles.length; n += 4) {
    const i0 = Math.max(0, rectangles[n]), i1 = Math.min(GRID_X, rectangles[n + 2]);
    for (let k = Math.max(0, rectangles[n + 1]); k < Math.min(GRID_Z, rectangles[n + 3]); k++) mask.fill(1, k * GRID_X + i0, k * GRID_X + i1);
  }
  exclusionMasks.set(road, mask);
  return mask;
}

/** Lay the pristine ground on the continuous street grade. Only corners that sit on the ground's
 * original top plane move, by less than a voxel, so a 20 cm riser collapses onto the seam between
 * its two treads while crater floors, crater walls below the surface and everything standing on
 * the street keep their voxel heights. The correction lives in unused bits of the packed vertex,
 * so the main draw, depth prepass and sun all see the same surface. */
export function fitRoadSurface(road: NonNullable<VoxelWorld['road']>, words: Uint32Array): void {
  const planes = road.planes;
  if (!planes) return;
  const mask = exclusionMask(road);
  for (let i = 0; i < words.length; i += WORDS_PER_QUAD) {
    const normal = words[i] >>> 29;
    if (normal === 3) continue;
    const axis = normal >> 1;
    let x0 = 1023, x1 = 0, z0 = 1023, z1 = 0;
    for (let j = i; j < i + WORDS_PER_QUAD; j += 2) {
      const x = words[j] & 1023, z = (words[j] >>> 19) & 1023;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x);
      z0 = Math.min(z0, z); z1 = Math.max(z1, z);
    }
    const material = words[i + 1] & 63;
    let moved = false;
    for (let j = i; j < i + WORDS_PER_QUAD; j += 2) {
      const x = words[j] & 1023, y = (words[j] >>> 10) & 511, z = (words[j] >>> 19) & 1023;
      if (x < road.first || x > road.end) continue;
      // The column of the solid cell that owns this face, at this corner.
      const column = axis === 0 ? (normal === 0 ? x - 1 : x) : x === x0 ? x0 : x1 - 1;
      const row = axis === 2 ? (normal === 4 ? z - 1 : z) : z === z0 ? z0 : z1 - 1;
      if (column < 0 || column >= GRID_X || row < 0 || row >= GRID_Z || mask[column + row * GRID_X]) continue;
      // Treads are paving. A floor laid at street level inside a building stays level.
      const tread = y === planes[column] && (normal !== 2 || PAVING[material]);
      const riser = axis === 0 && y === planes[normal === 0 ? x : x - 1];
      if (!tread && !riser) continue;
      const delta = road.heights[x] - (ORIGIN_MM + y * CELL_MM);
      if (Math.abs(delta) > CELL_MM * 0.6) continue;
      words[j + 1] |= delta << 20;
      moved = true;
    }
    if (!moved || normal !== 2 || x1 === x0) continue;
    // Per mille fall toward +x across the tread, for the shading normal.
    const grade = Math.max(0, Math.min(1023, Math.round((1000 * (road.heights[x0] - road.heights[x1])) / (CELL_MM * (x1 - x0)))));
    for (let j = i + 1; j < i + WORDS_PER_QUAD; j += 2) words[j] |= grade << 10;
  }
}

/** Mesh one world chunk (with neighbour-aware culling and AO). Returns packed vertex words. */
export function meshWorldChunk(world: VoxelWorld, chunkIndex: number): Uint32Array {
  return meshChunkSnapshot(chunkIndex, snapshotChunk(world, chunkIndex, paddedScratch), world.road);
}

/** A complete one-cell halo keeps AO correct without sharing mutable world data with a worker. */
export function snapshotChunk(world: VoxelWorld, chunkIndex: number, P = new Uint8Array(PADDED_CHUNK ** 3)): Uint8Array<ArrayBuffer> {
  const chunk = world.chunkAt(chunkIndex);
  if (!chunk || chunk.solidCount === 0) return new Uint8Array(0);
  const [cx, cy, cz] = chunkCoordsOf(chunkIndex);
  P.fill(0);
  const bx = cx << CHUNK_SHIFT;
  const by = cy << CHUNK_SHIFT;
  const bz = cz << CHUNK_SHIFT;
  // Interior copy.
  const src = chunk.voxels;
  for (let z = 0; z < CHUNK_DIM; z++)
    for (let y = 0; y < CHUNK_DIM; y++) {
      const s = CHUNK_DIM * (y + CHUNK_DIM * z);
      const t = 1 + PADDED_CHUNK * (y + 1 + PADDED_CHUNK * (z + 1));
      P.set(src.subarray(s, s + CHUNK_DIM), t);
    }
  // Border shell from neighbours.
  for (let z = -1; z <= CHUNK_DIM; z++)
    for (let y = -1; y <= CHUNK_DIM; y++)
      for (let x = -1; x <= CHUNK_DIM; x++) {
        if (x >= 0 && x < CHUNK_DIM && y >= 0 && y < CHUNK_DIM && z >= 0 && z < CHUNK_DIM) continue;
        const value = world.get(bx + x, by + y, bz + z);
        if (value !== 0) P[x + 1 + PADDED_CHUNK * (y + 1 + PADDED_CHUNK * (z + 1))] = value;
      }
  return P;
}

export function meshChunkSnapshot(chunkIndex: number, P: Uint8Array, road: VoxelWorld['road']): Uint32Array {
  if (!P.length) return new Uint32Array(0);
  const [cx, cy, cz] = chunkCoordsOf(chunkIndex);
  const bx = cx << CHUNK_SHIFT, by = cy << CHUNK_SHIFT, bz = cz << CHUNK_SHIFT;
  chunkWriter.reset();
  greedyMeshPadded(P, CHUNK_DIM, CHUNK_DIM, CHUNK_DIM, bx, by, bz, chunkWriter);
  const words = chunkWriter.snapshot();
  if (road && bx <= road.end && bx + CHUNK_DIM >= road.first) fitRoadSurface(road, words);
  return words;
}

/** Mesh a dense local volume (entity / island / viewmodel) in local voxel coordinates. */
export function meshVolume(volume: VoxelVolume): Uint32Array {
  const { sx, sy, sz } = volume;
  if (sx > 1023 || sy > 511 || sz > 1023) throw new Error(`volume too large to pack: ${sx}x${sy}x${sz}`);
  const px = sx + 2;
  const py = sy + 2;
  const P = new Uint8Array(px * py * (sz + 2));
  for (let z = 0; z < sz; z++)
    for (let y = 0; y < sy; y++) {
      const s = sx * (y + sy * z);
      P.set(volume.data.subarray(s, s + sx), 1 + px * (y + 1 + py * (z + 1)));
    }
  const writer = new QuadWriter(1024);
  greedyMeshPadded(P, sx, sy, sz, 0, 0, 0, writer);
  const words = writer.snapshot();
  // Corner occupancy gives a geometric normal for curved hero surfaces. Keep the
  // actual voxel silhouette and hard material seams. Three signed seven-bit
  // components fit above the entity vertex's material and AO fields.
  for (let i = 0; i < words.length; i += 2) {
    const vertex = words[i];
    const x = (vertex & 1023), y = ((vertex >>> 10) & 511), z = ((vertex >>> 19) & 1023);
    let nx = 0, ny = 0, nz = 0;
    for (let k = 0; k <= 1; k++) for (let j = 0; j <= 1; j++) for (let u = 0; u <= 1; u++) {
      if (!P[x + u + px * (y + j + py * (z + k))]) continue;
      nx += 1 - u * 2; ny += 1 - j * 2; nz += 1 - k * 2;
    }
    words[i + 1] |= ((nx & 127) << 10) | ((ny & 127) << 17) | ((nz & 127) << 24);
  }
  return words;
}

export interface MeshRebuildStats {
  chunksMeshed: number;
  regionsRebuilt: number;
  ms: number;
  quads: number;
}

/** Caches per-chunk meshes and concatenates them into 4x4x4-chunk region batches. */
export class WorldMeshCache {
  readonly chunkMeshes = new Map<number, Uint32Array>();
  readonly regionMeshes: (Uint32Array | undefined)[] = new Array(REGION_COUNT);
  readonly regionQuads = new Uint32Array(REGION_COUNT);
  readonly regionVersion = new Uint32Array(REGION_COUNT);
  private readonly regionChunks: Set<number>[] = Array.from({ length: REGION_COUNT }, () => new Set<number>());
  totalQuads = 0;

  constructor(private readonly assembleRegions = true) {}

  /** Re-mesh the given chunks and rebuild their regions. */
  rebuild(world: VoxelWorld, chunkIndices: Iterable<number>, prepared?: ReadonlyMap<number, Uint32Array>): MeshRebuildStats {
    const t0 = performance.now();
    const touchedRegions = new Set<number>();
    let meshed = 0;
    for (const ci of chunkIndices) {
      const words = prepared?.get(ci) ?? meshWorldChunk(world, ci);
      const previous = this.chunkMeshes.get(ci);
      if (previous) this.totalQuads -= previous.length / WORDS_PER_QUAD;
      const region = regionOfChunk(ci);
      if (words.length > 0) {
        this.chunkMeshes.set(ci, words);
        this.regionChunks[region].add(ci);
        this.totalQuads += words.length / WORDS_PER_QUAD;
      } else {
        this.chunkMeshes.delete(ci);
        this.regionChunks[region].delete(ci);
      }
      touchedRegions.add(region);
      meshed++;
    }
    for (const region of touchedRegions) {
      let total = 0;
      for (const ci of this.regionChunks[region]) total += this.chunkMeshes.get(ci)!.length;
      this.regionQuads[region] = total / WORDS_PER_QUAD;
      if (total === 0 || !this.assembleRegions) {
        this.regionMeshes[region] = undefined;
      } else {
        const merged = new Uint32Array(total);
        let offset = 0;
        for (const ci of this.regionChunks[region]) {
          const m = this.chunkMeshes.get(ci)!;
          merged.set(m, offset);
          offset += m.length;
        }
        this.regionMeshes[region] = merged;
      }
      this.regionVersion[region]++;
    }
    return { chunksMeshed: meshed, regionsRebuilt: touchedRegions.size, ms: performance.now() - t0, quads: this.totalQuads };
  }

  /** Mesh every allocated chunk of the world. */
  rebuildAll(world: VoxelWorld): MeshRebuildStats {
    const all: number[] = [];
    for (let i = 0; i < world.chunks.length; i++) if (world.chunks[i] || this.chunkMeshes.has(i)) all.push(i);
    world.dirtyChunks.clear();
    return this.rebuild(world, all);
  }

  /** World-space AABB (voxel units) of a region. */
  static regionBoundsVoxels(region: number): [number, number, number, number, number, number] {
    const [rx, ry, rz] = regionCoordsOf(region);
    const s = REGION_CHUNKS * CHUNK_DIM;
    return [rx * s, ry * s, rz * s, (rx + 1) * s, (ry + 1) * s, (rz + 1) * s];
  }
}

export { chunkIndexOf, CHUNK_MASK };
