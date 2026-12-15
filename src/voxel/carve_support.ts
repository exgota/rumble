/**
 * Private to `carve.ts`: the exposed-voxel scan and the 6-connected search for components that
 * no longer reach support.
 *
 * A component is supported when it holds a voxel at or below `ANCHOR_J`, holds a ground material,
 * or has more voxels than the search cap. All three are properties of the component alone, so a
 * supported component may be recognised by any route through it. Unsupported components are always
 * walked in one fixed depth-first order, which sets their voxel removal order.
 *
 * Voxels are read straight from chunk storage, and all working buffers are reused between carves.
 */
import { VoxelMat } from '../shared/v4_protocol';
import { VOXEL_MATERIAL_MASK } from './materials';
import { CHUNKS_X, CHUNKS_Y, CHUNKS_Z, CHUNK_COUNT, CHUNK_VOLUME, GRID_X, GRID_Y, GRID_Z, type VoxelWorld } from './world';

export interface CarveRegion {
  minI: number;
  minJ: number;
  minK: number;
  maxI: number;
  maxJ: number;
  maxK: number;
}

/** Voxels at or below this j (world y < -2.4 m) are bedrock anchors. */
const ANCHOR_J = 8;

const GROUND = new Uint8Array(VOXEL_MATERIAL_MASK + 1);
for (const material of [VoxelMat.Asphalt, VoxelMat.WetAsphalt, VoxelMat.Sidewalk, VoxelMat.SteelRail, VoxelMat.LaneYellow])
  GROUND[material] = 1;

/** Stands in for a neighbouring row that lies outside the grid or in an unallocated chunk. */
const AIR_ROW = new Uint8Array(16);

// Directions in depth-first push order, so that -Y is popped first and the walk dives to anchors.
// +Y, +X, -X, +Z, -Z, -Y
const STEP = new Int32Array([16, 1, -1, 256, -256, -16]);
const AXIS_SHIFT = new Int32Array([4, 0, 0, 8, 8, 4]);
const AXIS_EDGE = new Int32Array([15, 15, 0, 15, 0, 0]);
const WRAP = new Int32Array([-240, -15, 15, -3840, 3840, 240]);
const CHUNK_STEP = new Int32Array([CHUNKS_X, 1, -1, CHUNKS_X * CHUNKS_Y, -CHUNKS_X * CHUNKS_Y, -CHUNKS_X]);
const DOWN = 5;
const UNRESOLVED = -2;
const ABSENT = -1;

/** Surface voxels awaiting a support check, as `chunkIndex * 4096 + localIndex`. */
let seeds = new Int32Array(4096);
let seedCount = 0;

/* A node is `page * 4096 + localIndex`. A page holds the visit stamps of one chunk; pages are
 * handed out per search and the stamp arrays are pooled. */
const pageOfChunk = new Int32Array(CHUNK_COUNT);
let pageCount = 0;
let pageChunk = new Int32Array(64);
let pageBaseI = new Int32Array(64);
let pageBaseJ = new Int32Array(64);
let pageBaseK = new Int32Array(64);
let pageNeighbors = new Int32Array(64 * 6);
const pageVoxels: Uint8Array[] = [];
const pageStamps: Int32Array[] = [];
const RETAINED_PAGES = 1024;

let stack = new Int32Array(4096);
let trail = new Int32Array(4096);
let cells = new Int32Array(4096 * 3);
let values = new Uint8Array(4096);
/** Every walk takes a new serial, so stamps never need clearing between walks or searches. */
let serial = 0;
/** Stamps at or above this belong to the current search. */
let searchSerial = 0;

const grown = (buffer: Int32Array, length: number): Int32Array<ArrayBuffer> => {
  const next = new Int32Array(Math.max(length, buffer.length * 2));
  next.set(buffer);
  return next;
};

/**
 * Scan the region padded by one voxel, in k, j, i order. Returns the number of timber studs inside
 * the unpadded region that border air. When `collectSeeds` is set, also records every surface voxel
 * that is not itself support, for `forEachUnsupportedComponent`.
 */
export function scanExposedVoxels(world: VoxelWorld, region: CarveRegion, collectSeeds: boolean): number {
  const chunks = world.chunks;
  const i0 = Math.max(0, region.minI - 1), i1 = Math.min(GRID_X - 1, region.maxI + 1);
  const j0 = Math.max(0, region.minJ - 1), j1 = Math.min(GRID_Y - 1, region.maxJ + 1);
  const k0 = Math.max(0, region.minK - 1), k1 = Math.min(GRID_Z - 1, region.maxK + 1);
  const rowStep = CHUNKS_X, layerStep = CHUNKS_X * CHUNKS_Y;
  const full = (index: number): boolean => chunks[index]?.solidCount === CHUNK_VOLUME;
  let studs = 0;
  seedCount = 0;
  for (let k = k0; k <= k1; k++) {
    const cz = k >> 4, lz = k & 15;
    for (let j = j0; j <= j1; j++) {
      const cy = j >> 4, ly = j & 15;
      const row = (ly << 4) | (lz << 8);
      const studRow = j >= region.minJ && j <= region.maxJ && k >= region.minK && k <= region.maxK;
      for (let cx = i0 >> 4; cx <= i1 >> 4; cx++) {
        const index = cx + rowStep * cy + layerStep * cz;
        const chunk = chunks[index];
        if (!chunk || chunk.solidCount === 0) continue;
        // Nothing is exposed in a full chunk surrounded by full chunks.
        if (
          chunk.solidCount === CHUNK_VOLUME &&
          cx > 0 && cx + 1 < CHUNKS_X && cy > 0 && cy + 1 < CHUNKS_Y && cz > 0 && cz + 1 < CHUNKS_Z &&
          full(index - 1) && full(index + 1) && full(index - rowStep) && full(index + rowStep) &&
          full(index - layerStep) && full(index + layerStep)
        )
          continue;
        const voxels = chunk.voxels;
        let above = AIR_ROW, below = AIR_ROW, front = AIR_ROW, back = AIR_ROW;
        let aboveAt = 0, belowAt = 0, frontAt = 0, backAt = 0;
        if (j + 1 < GRID_Y) {
          if (ly < 15) { above = voxels; aboveAt = row + 16; }
          else {
            const next = chunks[index + rowStep];
            if (next) { above = next.voxels; aboveAt = row - 240; }
          }
        }
        if (ly > 0) { below = voxels; belowAt = row - 16; }
        else if (cy > 0) {
          const next = chunks[index - rowStep];
          if (next) { below = next.voxels; belowAt = row + 240; }
        }
        if (k + 1 < GRID_Z) {
          if (lz < 15) { front = voxels; frontAt = row + 256; }
          else {
            const next = chunks[index + layerStep];
            if (next) { front = next.voxels; frontAt = row - 3840; }
          }
        }
        if (lz > 0) { back = voxels; backAt = row - 256; }
        else if (cz > 0) {
          const next = chunks[index - layerStep];
          if (next) { back = next.voxels; backAt = row + 3840; }
        }
        const west = cx > 0 ? chunks[index - 1] : undefined;
        const east = cx + 1 < CHUNKS_X ? chunks[index + 1] : undefined;
        const base = cx << 4;
        const last = Math.min(15, i1 - base);
        for (let lx = Math.max(0, i0 - base); lx <= last; lx++) {
          const value = voxels[row + lx];
          if (value === 0) continue;
          if (
            above[aboveAt + lx] !== 0 &&
            below[belowAt + lx] !== 0 &&
            front[frontAt + lx] !== 0 &&
            back[backAt + lx] !== 0 &&
            (lx > 0 ? voxels[row + lx - 1] : west ? west.voxels[row + 15] : 0) !== 0 &&
            (lx < 15 ? voxels[row + lx + 1] : east ? east.voxels[row] : 0) !== 0
          )
            continue;
          const material = value & VOXEL_MATERIAL_MASK;
          if (material === VoxelMat.WoodStud && studRow && base + lx >= region.minI && base + lx <= region.maxI) studs++;
          if (collectSeeds && j > ANCHOR_J && GROUND[material] === 0) {
            if (seedCount === seeds.length) seeds = grown(seeds, seedCount + 1);
            seeds[seedCount++] = index * CHUNK_VOLUME + row + lx;
          }
        }
      }
    }
  }
  return studs;
}

function pageFor(world: VoxelWorld, chunkIndex: number): number {
  let page = pageOfChunk[chunkIndex];
  if (page < pageCount && pageChunk[page] === chunkIndex) return page;
  page = pageCount++;
  if (page === pageChunk.length) {
    pageChunk = grown(pageChunk, page + 1);
    pageBaseI = grown(pageBaseI, page + 1);
    pageBaseJ = grown(pageBaseJ, page + 1);
    pageBaseK = grown(pageBaseK, page + 1);
    pageNeighbors = grown(pageNeighbors, (page + 1) * 6);
  }
  if (page === pageStamps.length) pageStamps.push(new Int32Array(CHUNK_VOLUME));
  pageOfChunk[chunkIndex] = page;
  pageChunk[page] = chunkIndex;
  pageBaseI[page] = (chunkIndex % CHUNKS_X) << 4;
  pageBaseJ[page] = (Math.floor(chunkIndex / CHUNKS_X) % CHUNKS_Y) << 4;
  pageBaseK[page] = Math.floor(chunkIndex / (CHUNKS_X * CHUNKS_Y)) << 4;
  pageVoxels[page] = world.chunks[chunkIndex]!.voxels;
  pageNeighbors.fill(UNRESOLVED, page * 6, page * 6 + 6);
  return page;
}

/** Page of the adjoining chunk, or ABSENT when it is outside the grid or was never allocated. */
function neighborPage(world: VoxelWorld, page: number, direction: number): number {
  const slot = page * 6 + direction;
  let neighbor = pageNeighbors[slot];
  if (neighbor !== UNRESOLVED) return neighbor;
  const index = pageChunk[page];
  const x = index % CHUNKS_X;
  const y = Math.floor(index / CHUNKS_X) % CHUNKS_Y;
  const z = Math.floor(index / (CHUNKS_X * CHUNKS_Y));
  const inside =
    direction === 0 ? y + 1 < CHUNKS_Y :
    direction === 1 ? x + 1 < CHUNKS_X :
    direction === 2 ? x > 0 :
    direction === 3 ? z + 1 < CHUNKS_Z :
    direction === 4 ? z > 0 : y > 0;
  const next = index + CHUNK_STEP[direction];
  neighbor = inside && world.chunks[next] ? pageFor(world, next) : ABSENT;
  pageNeighbors[slot] = neighbor;
  return neighbor;
}

/** True when a neighbour is already known to be supported, or a solid column leads down to support.
 * The voxels of a successful column are stamped so later seeds stop early. */
function reachesSupportDirectly(world: VoxelWorld, seed: number, walk: number): boolean {
  const page = seed >>> 12, local = seed & 4095;
  const aboveInGrid = pageBaseJ[page] + ((local >> 4) & 15) + 1 < GRID_Y;
  for (let direction = 0; direction < 6; direction++) {
    if (direction === 0 && !aboveInGrid) continue;
    let q = page, n = local + STEP[direction];
    if (((local >> AXIS_SHIFT[direction]) & 15) === AXIS_EDGE[direction]) {
      q = neighborPage(world, page, direction);
      if (q === ABSENT) continue;
      n = local + WRAP[direction];
    }
    // Only supported voxels keep a current stamp while solid: unsupported ones have been removed.
    if (pageStamps[q][n] >= searchSerial && pageVoxels[q][n] !== 0) {
      pageStamps[page][local] = walk;
      return true;
    }
  }
  let p = page, at = local, length = 0;
  for (;;) {
    const value = pageVoxels[p][at];
    if (value === 0) return false;
    if (pageStamps[p][at] >= searchSerial) break;
    if (length === trail.length) trail = grown(trail, length + 1);
    trail[length++] = p * CHUNK_VOLUME + at;
    if (pageBaseJ[p] + ((at >> 4) & 15) <= ANCHOR_J || GROUND[value & VOXEL_MATERIAL_MASK] !== 0) break;
    if ((at & 240) !== 0) at -= 16;
    else {
      p = neighborPage(world, p, DOWN);
      if (p === ABSENT) return false;
      at += 240;
    }
  }
  for (let n = 0; n < length; n++) pageStamps[trail[n] >>> 12][trail[n] & 4095] = walk;
  return true;
}

/** Depth-first walk from the seed. Returns the component size, with its nodes left in `trail` in
 * visit order, or -1 as soon as it is known to be supported. */
function walkComponent(world: VoxelWorld, seed: number, walk: number, cap: number): number {
  pageStamps[seed >>> 12][seed & 4095] = walk;
  stack[0] = seed;
  let top = 1, visited = 1, length = 0;
  while (top > 0) {
    const node = stack[--top];
    const page = node >>> 12, local = node & 4095;
    if (length === trail.length) trail = grown(trail, length + 1);
    trail[length++] = node;
    const j = pageBaseJ[page] + ((local >> 4) & 15);
    if (j <= ANCHOR_J || GROUND[pageVoxels[page][local] & VOXEL_MATERIAL_MASK] !== 0 || visited > cap) return -1;
    if (top + 6 > stack.length) stack = grown(stack, top + 6);
    for (let direction = 0; direction < 6; direction++) {
      if (direction === 0 && j + 1 >= GRID_Y) continue;
      let q = page, n = local + STEP[direction];
      if (((local >> AXIS_SHIFT[direction]) & 15) === AXIS_EDGE[direction]) {
        q = neighborPage(world, page, direction);
        if (q === ABSENT) continue;
        n = local + WRAP[direction];
      }
      if (pageVoxels[q][n] === 0) continue;
      const stamps = pageStamps[q];
      const stamp = stamps[n];
      if (stamp === walk) continue;
      if (stamp >= searchSerial) return -1;
      stamps[n] = walk;
      stack[top++] = q * CHUNK_VOLUME + n;
      visited++;
    }
  }
  return length;
}

/**
 * Visit each unsupported component reachable from the scanned seeds, in seed order. `cellList`
 * holds `count` (i, j, k) triples and `valueList` the matching voxel bytes; both are only valid
 * during the call. The visitor must remove every listed voxel from the world before returning.
 */
export function forEachUnsupportedComponent(
  world: VoxelWorld,
  cap: number,
  visit: (cellList: Int32Array, valueList: Uint8Array, count: number) => void,
): void {
  if (serial > 0x40000000) {
    for (const stamps of pageStamps) stamps.fill(0);
    serial = 0;
  }
  searchSerial = serial + 1;
  pageCount = 0;
  for (let s = 0; s < seedCount; s++) {
    const chunkIndex = seeds[s] >>> 12, local = seeds[s] & 4095;
    // An earlier component may have taken this voxel with it.
    if (world.chunks[chunkIndex]!.voxels[local] === 0) continue;
    const page = pageFor(world, chunkIndex);
    if (pageStamps[page][local] >= searchSerial) continue;
    const seed = page * CHUNK_VOLUME + local;
    const walk = ++serial;
    if (reachesSupportDirectly(world, seed, walk)) continue;
    const count = walkComponent(world, seed, walk, cap);
    if (count < 0) continue;
    if (values.length < count) {
      const capacity = Math.max(count, values.length * 2);
      cells = new Int32Array(capacity * 3);
      values = new Uint8Array(capacity);
    }
    for (let c = 0; c < count; c++) {
      const node = trail[c], at = node & 4095, owner = node >>> 12;
      cells[c * 3] = pageBaseI[owner] + (at & 15);
      cells[c * 3 + 1] = pageBaseJ[owner] + ((at >> 4) & 15);
      cells[c * 3 + 2] = pageBaseK[owner] + (at >> 8);
      values[c] = pageVoxels[owner][at];
    }
    visit(cells, values, count);
  }
  // Drop world references and cap the pooled stamp storage.
  pageVoxels.length = 0;
  if (pageStamps.length > RETAINED_PAGES) pageStamps.length = RETAINED_PAGES;
  pageCount = 0;
}
