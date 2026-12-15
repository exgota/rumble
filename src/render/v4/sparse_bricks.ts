/**
 * Sparse storage of entity voxel volumes on the GPU heap.
 *
 * A volume is cut into 4 x 4 x 4 cell bricks. Its heap record is a brick table, one word per brick
 * in x-fastest order, followed by the payload of every brick holding a solid cell: 64 material
 * bytes (16 words) in x-fastest order. A table word of zero marks an empty brick; any other value is
 * the payload's word offset from the start of the record, so a record moves through the heap as one
 * copy. Facade, interior and arch volumes are mostly air inside their boxes, so the record is a
 * fraction of the dense grid, and `traceEntity` crosses an empty brick in one step.
 *
 * Spare payload slots can follow the occupied ones, for edits that put cells into an empty brick.
 */
import type { VoxelVolume } from '../../voxel/sculpt';

export const SPARSE_BRICK_EDGE = 4;
export const SPARSE_BRICK_CELLS = 64;
export const SPARSE_BRICK_WORDS = 16;

export function brickGridOf(volume: Pick<VoxelVolume, 'sx' | 'sy' | 'sz'>): [number, number, number] {
  return [(volume.sx + 3) >> 2, (volume.sy + 3) >> 2, (volume.sz + 3) >> 2];
}

/** Bricks of the volume that hold at least one solid cell, as 1 per brick in table order. */
function occupiedBricks(volume: VoxelVolume): { occupancy: Uint8Array; occupied: number } {
  const { sx, sy, sz, data } = volume;
  const [bx, by] = brickGridOf(volume);
  const occupancy = new Uint8Array(bx * by * ((sz + 3) >> 2));
  let i = 0;
  for (let z = 0; z < sz; z++) {
    const plane = (z >> 2) * by;
    for (let y = 0; y < sy; y++) {
      const row = (plane + (y >> 2)) * bx;
      for (let x = 0; x < sx; x++) if (data[i++] !== 0) occupancy[row + (x >> 2)] = 1;
    }
  }
  let occupied = 0;
  for (let b = 0; b < occupancy.length; b++) occupied += occupancy[b];
  return { occupancy, occupied };
}

/** Words the sparse record of `volume` takes without spare slots. */
export function sparseVolumeWords(volume: VoxelVolume): number {
  const { occupancy, occupied } = occupiedBricks(volume);
  return occupancy.length + occupied * SPARSE_BRICK_WORDS;
}

export interface SparseVolume {
  words: Uint32Array;
  /** Relative word offsets of the spare payload slots, all zero. */
  spare: number[];
  occupied: number;
}

/** Encode a volume as a sparse brick record with `spareBricks` empty payload slots at its end. */
export function encodeSparseVolume(volume: VoxelVolume, spareBricks = 0): SparseVolume {
  const { sx, sy, sz, data } = volume;
  const [bx, by] = brickGridOf(volume);
  const { occupancy, occupied } = occupiedBricks(volume);
  const tableWords = occupancy.length;
  const words = new Uint32Array(tableWords + (occupied + spareBricks) * SPARSE_BRICK_WORDS);
  let slot = tableWords;
  for (let b = 0; b < tableWords; b++) {
    if (!occupancy[b]) continue;
    words[b] = slot;
    slot += SPARSE_BRICK_WORDS;
  }
  const spare: number[] = [];
  for (let n = 0; n < spareBricks; n++, slot += SPARSE_BRICK_WORDS) spare.push(slot);
  // Little-endian bytes of each word, as both shader suites unpack them.
  const bytes = new Uint8Array(words.buffer);
  let i = 0;
  for (let z = 0; z < sz; z++) {
    const plane = (z >> 2) * by;
    const lz = (z & 3) << 4;
    for (let y = 0; y < sy; y++) {
      const row = (plane + (y >> 2)) * bx;
      const ly = lz | ((y & 3) << 2);
      for (let x = 0; x < sx; x++) {
        const m = data[i++];
        if (m !== 0) bytes[(words[row + (x >> 2)] << 2) + (ly | (x & 3))] = m;
      }
    }
  }
  return { words, spare, occupied };
}

/** Dense cells of a sparse record, in the volume's own x-fastest order. */
export function decodeSparseVolume(record: Uint32Array, volume: Pick<VoxelVolume, 'sx' | 'sy' | 'sz'>): Uint8Array {
  const { sx, sy, sz } = volume;
  const [bx, by] = brickGridOf(volume);
  const bytes = new Uint8Array(record.buffer, record.byteOffset, record.byteLength);
  const dense = new Uint8Array(sx * sy * sz);
  let i = 0;
  for (let z = 0; z < sz; z++) {
    const plane = (z >> 2) * by;
    const lz = (z & 3) << 4;
    for (let y = 0; y < sy; y++) {
      const row = (plane + (y >> 2)) * bx;
      const ly = lz | ((y & 3) << 2);
      for (let x = 0; x < sx; x++, i++) {
        const entry = record[row + (x >> 2)];
        if (entry !== 0) dense[i] = bytes[(entry << 2) + (ly | (x & 3))];
      }
    }
  }
  return dense;
}

/**
 * Gather brick (bx, by, bz) of `volume` into `out` (64 bytes, x-fastest). Returns whether any cell
 * is solid.
 */
export function gatherBrick(volume: VoxelVolume, bx: number, by: number, bz: number, out: Uint8Array): boolean {
  const { sx, sy, sz, data } = volume;
  out.fill(0);
  let solid = false;
  const x0 = bx << 2, y0 = by << 2, z0 = bz << 2;
  const x1 = Math.min(sx, x0 + 4), y1 = Math.min(sy, y0 + 4), z1 = Math.min(sz, z0 + 4);
  for (let z = z0; z < z1; z++)
    for (let y = y0; y < y1; y++) {
      const source = x0 + sx * (y + sy * z);
      const target = ((z - z0) << 4) | ((y - y0) << 2);
      for (let x = 0; x < x1 - x0; x++) {
        const m = data[source + x];
        if (m !== 0) {
          out[target | x] = m;
          solid = true;
        }
      }
    }
  return solid;
}
