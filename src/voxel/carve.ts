/**
 * Dynamic micro-voxel carving.
 *
 * Craters are jagged: the removal radius is perturbed by fractal noise and scaled by each
 * material's structural strength, so plaster and siding blow out wide while timber studs, floor
 * joists and steel rails survive deeper in (exposing the stud framing behind the plaster, as in
 * VisDev 2). Voxels in the rim are flagged scorched. After every carve, the solid voxels bordering
 * the crater are flood-filled (down-first DFS, capped) to find disconnected floating islands,
 * which are lifted out of the static world as `DynamicVoxelIslandDesc`.
 */
import {
  VOXEL_SIZE_M,
  VoxelMat,
  type DynamicVoxelIslandDesc,
  type VoxelCarveBeamOp,
  type VoxelCarveResult,
  type VoxelCarveSphereOp,
  type Vec3,
} from '../shared/v4_protocol';
import { VOXEL_FLAG_SCORCHED, VOXEL_MATERIAL_MASK, materialSpec } from './materials';
import { fbm3, hash3 } from './noise';
import { VoxelVolume } from './sculpt';
import {
  CHUNK_SHIFT,
  GRID_X,
  GRID_Y,
  GRID_Z,
  WORLD_ORIGIN,
  chunkIndexOf,
  chunkKeyOf,
  inGrid,
  type VoxelWorld,
} from './world';

export interface RemovedVoxelSample {
  position: Vec3;
  material: VoxelMat;
}

export interface VoxelCarveResultEx extends VoxelCarveResult {
  /** Chunk indices touched (same set as dirtyChunkKeys). */
  dirtyChunkIndices: number[];
  /** Sub-sampled removed voxels for cosmetic debris spawning. */
  removedSamples: RemovedVoxelSample[];
  /** Wall-clock carve + island extraction time. */
  ms: number;
}

export interface CarveOptions {
  /** Max voxels a flood fill may visit before the component is treated as anchored. */
  islandSearchCap?: number;
  /** Removed voxel sample stride for debris (1 = every voxel). */
  debrisSampleStride?: number;
  /** Next island id (mutated). */
  islandIdCounter?: { next: number };
}

const GROUND_MATERIALS = new Set<number>([
  VoxelMat.Asphalt,
  VoxelMat.WetAsphalt,
  VoxelMat.Sidewalk,
  VoxelMat.SteelRail,
  VoxelMat.LaneYellow,
]);

/** Voxels at or below this j (world y < -2.4 m) are bedrock anchors. */
const ANCHOR_J = 8;

const defaultIslandCounter = { next: 1 };

const materialResistance = (mat: number, opStrength: number, exposeStuds: boolean): number => {
  const spec = materialSpec(mat);
  let resist = Math.min(1.6, Math.max(0.22, Math.cbrt(opStrength / Math.max(0.05, spec.strength))));
  if (exposeStuds) {
    if (mat === VoxelMat.WoodStud) resist *= 0.42;
    else if (mat === VoxelMat.WoodPlank) resist *= 0.7;
  }
  if (mat === VoxelMat.SteelRail) resist *= 0.55;
  return resist;
};

interface CarveRegion {
  minI: number;
  minJ: number;
  minK: number;
  maxI: number;
  maxJ: number;
  maxK: number;
}

function finishCarve(
  world: VoxelWorld,
  region: CarveRegion,
  touched: Set<number>,
  removed: number,
  railBroken: boolean,
  samples: RemovedVoxelSample[],
  t0: number,
  options: CarveOptions,
): VoxelCarveResultEx {
  // Exposed studs: surviving WoodStud voxels in the crater region now adjacent to air.
  let exposedStudCount = 0;
  for (let k = region.minK; k <= region.maxK; k++)
    for (let j = region.minJ; j <= region.maxJ; j++)
      for (let i = region.minI; i <= region.maxI; i++) {
        if ((world.get(i, j, k) & VOXEL_MATERIAL_MASK) !== VoxelMat.WoodStud) continue;
        if (
          world.get(i + 1, j, k) === 0 ||
          world.get(i - 1, j, k) === 0 ||
          world.get(i, j + 1, k) === 0 ||
          world.get(i, j - 1, k) === 0 ||
          world.get(i, j, k + 1) === 0 ||
          world.get(i, j, k - 1) === 0
        )
          exposedStudCount++;
      }
  const detachedIslands = removed > 0 ? extractFloatingIslands(world, region, touched, options) : [];
  const dirtyChunkIndices = [...touched];
  return {
    voxelsRemoved: removed,
    dirtyChunkKeys: dirtyChunkIndices.map(chunkKeyOf),
    dirtyChunkIndices,
    detachedIslands,
    railBroken,
    exposedStudCount,
    removedSamples: samples,
    ms: performance.now() - t0,
  };
}

const touchChunk = (touched: Set<number>, i: number, j: number, k: number): void => {
  const cx = i >> CHUNK_SHIFT, cy = j >> CHUNK_SHIFT, cz = k >> CHUNK_SHIFT;
  touched.add(chunkIndexOf(cx, cy, cz));
  // Border voxels also dirty neighbours (faces + AO).
  const lx = i & 15, ly = j & 15, lz = k & 15;
  if (lx === 0 && cx > 0) touched.add(chunkIndexOf(cx - 1, cy, cz));
  if (lx === 15) touched.add(chunkIndexOf(cx + 1, cy, cz));
  if (ly === 0 && cy > 0) touched.add(chunkIndexOf(cx, cy - 1, cz));
  if (ly === 15) touched.add(chunkIndexOf(cx, cy + 1, cz));
  if (lz === 0 && cz > 0) touched.add(chunkIndexOf(cx, cy, cz - 1));
  if (lz === 15) touched.add(chunkIndexOf(cx, cy, cz + 1));
};

/** Carve a jagged sphere crater. */
export function carveSphere(world: VoxelWorld, op: VoxelCarveSphereOp, options: CarveOptions = {}): VoxelCarveResultEx {
  const t0 = performance.now();
  const cx = (op.center[0] - WORLD_ORIGIN[0]) / VOXEL_SIZE_M;
  const cy = (op.center[1] - WORLD_ORIGIN[1]) / VOXEL_SIZE_M;
  const cz = (op.center[2] - WORLD_ORIGIN[2]) / VOXEL_SIZE_M;
  const r = op.radiusM / VOXEL_SIZE_M;
  const scorch = (op.scorchRadiusM ?? op.radiusM * 1.45) / VOXEL_SIZE_M;
  const reach = Math.ceil(Math.max(r * 1.7, scorch) + 1);
  const region: CarveRegion = {
    minI: Math.max(0, Math.floor(cx - reach)),
    minJ: Math.max(0, Math.floor(cy - reach)),
    minK: Math.max(0, Math.floor(cz - reach)),
    maxI: Math.min(GRID_X - 1, Math.ceil(cx + reach)),
    maxJ: Math.min(GRID_Y - 1, Math.ceil(cy + reach)),
    maxK: Math.min(GRID_Z - 1, Math.ceil(cz + reach)),
  };
  const stride = Math.max(1, options.debrisSampleStride ?? 3);
  const touched = new Set<number>();
  const samples: RemovedVoxelSample[] = [];
  let removed = 0;
  let railBroken = false;
  const exposeStuds = op.exposeStuds ?? true;
  const noiseScale = 0.42 / Math.max(1, r / 6);
  for (let k = region.minK; k <= region.maxK; k++)
    for (let j = region.minJ; j <= region.maxJ; j++)
      for (let i = region.minI; i <= region.maxI; i++) {
        const v = world.get(i, j, k);
        if (v === 0) continue;
        const dx = i + 0.5 - cx, dy = j + 0.5 - cy, dz = k + 0.5 - cz;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d > reach) continue;
        const mat = v & VOXEL_MATERIAL_MASK;
        const jag = (fbm3(i * noiseScale, j * noiseScale, k * noiseScale, 3, op.seed) - 0.5) * 0.9 + (hash3(i, j, k, op.seed) - 0.5) * 0.28;
        const effective = r * (1 + jag) * materialResistance(mat, op.strength, exposeStuds);
        if (d < effective) {
          world.set(i, j, k, 0);
          touchChunk(touched, i, j, k);
          removed++;
          if (mat === VoxelMat.SteelRail) railBroken = true;
          if (removed % stride === 0) samples.push({ position: worldCenter(i, j, k), material: mat as VoxelMat });
        } else if (d < scorch * (1 + jag * 0.5) && !(v & VOXEL_FLAG_SCORCHED)) {
          // Exposed framing that survived inside the crater stays readable as timber: it chars
          // mostly at the outer rim and only speckles inside; skins and masonry scorch densely.
          const timber = exposeStuds && (mat === VoxelMat.WoodStud || mat === VoxelMat.WoodPlank);
          const chance = timber ? (d > r * 0.9 ? 0.55 : 0.16) : 0.85;
          if (hash3(i, k, j, op.seed + 7) < chance) {
            world.set(i, j, k, v | VOXEL_FLAG_SCORCHED);
            touchChunk(touched, i, j, k);
          }
        }
      }
  return finishCarve(world, region, touched, removed, railBroken, samples, t0, options);
}

/** Carve a jagged capsule (cutter beams, rail-guns, falling slabs). */
export function carveBeam(world: VoxelWorld, op: VoxelCarveBeamOp, options: CarveOptions = {}): VoxelCarveResultEx {
  const t0 = performance.now();
  const ax = (op.start[0] - WORLD_ORIGIN[0]) / VOXEL_SIZE_M;
  const ay = (op.start[1] - WORLD_ORIGIN[1]) / VOXEL_SIZE_M;
  const az = (op.start[2] - WORLD_ORIGIN[2]) / VOXEL_SIZE_M;
  const bx = (op.end[0] - WORLD_ORIGIN[0]) / VOXEL_SIZE_M;
  const by = (op.end[1] - WORLD_ORIGIN[1]) / VOXEL_SIZE_M;
  const bz = (op.end[2] - WORLD_ORIGIN[2]) / VOXEL_SIZE_M;
  const r = op.radiusM / VOXEL_SIZE_M;
  const reach = Math.ceil(r * 1.6 + 1);
  const region: CarveRegion = {
    minI: Math.max(0, Math.floor(Math.min(ax, bx) - reach)),
    minJ: Math.max(0, Math.floor(Math.min(ay, by) - reach)),
    minK: Math.max(0, Math.floor(Math.min(az, bz) - reach)),
    maxI: Math.min(GRID_X - 1, Math.ceil(Math.max(ax, bx) + reach)),
    maxJ: Math.min(GRID_Y - 1, Math.ceil(Math.max(ay, by) + reach)),
    maxK: Math.min(GRID_Z - 1, Math.ceil(Math.max(az, bz) + reach)),
  };
  const ex = bx - ax, ey = by - ay, ez = bz - az;
  const len2 = ex * ex + ey * ey + ez * ez || 1;
  const touched = new Set<number>();
  const samples: RemovedVoxelSample[] = [];
  const stride = Math.max(1, options.debrisSampleStride ?? 3);
  let removed = 0;
  let railBroken = false;
  for (let k = region.minK; k <= region.maxK; k++)
    for (let j = region.minJ; j <= region.maxJ; j++)
      for (let i = region.minI; i <= region.maxI; i++) {
        const v = world.get(i, j, k);
        if (v === 0) continue;
        const px = i + 0.5 - ax, py = j + 0.5 - ay, pz = k + 0.5 - az;
        const t = Math.max(0, Math.min(1, (px * ex + py * ey + pz * ez) / len2));
        const qx = px - ex * t, qy = py - ey * t, qz = pz - ez * t;
        const d = Math.sqrt(qx * qx + qy * qy + qz * qz);
        const mat = v & VOXEL_MATERIAL_MASK;
        const jag = (hash3(i, j, k, 991) - 0.5) * 0.5;
        const effective = r * (1 + jag) * materialResistance(mat, op.strength, false);
        if (d < effective) {
          world.set(i, j, k, 0);
          touchChunk(touched, i, j, k);
          removed++;
          if (mat === VoxelMat.SteelRail) railBroken = true;
          if (removed % stride === 0) samples.push({ position: worldCenter(i, j, k), material: mat as VoxelMat });
        } else if (d < effective + 1.2 && !(v & VOXEL_FLAG_SCORCHED)) {
          world.set(i, j, k, v | VOXEL_FLAG_SCORCHED);
          touchChunk(touched, i, j, k);
        }
      }
  return finishCarve(world, region, touched, removed, railBroken, samples, t0, options);
}

const worldCenter = (i: number, j: number, k: number): Vec3 => [
  WORLD_ORIGIN[0] + (i + 0.5) * VOXEL_SIZE_M,
  WORLD_ORIGIN[1] + (j + 0.5) * VOXEL_SIZE_M,
  WORLD_ORIGIN[2] + (k + 0.5) * VOXEL_SIZE_M,
];

const packKey = (i: number, j: number, k: number): number => i + GRID_X * (j + GRID_Y * k);

// Neighbour order pops -Y first from the DFS stack (pushed last), diving toward anchors.
const NEIGHBOURS: ReadonlyArray<[number, number, number]> = [
  [0, 1, 0],
  [1, 0, 0],
  [-1, 0, 0],
  [0, 0, 1],
  [0, 0, -1],
  [0, -1, 0],
];

/**
 * Find solid components around a carved region that no longer connect to ground, lift them out
 * of the world and return them as island descriptors (positioned at their grid centre).
 */
export function extractFloatingIslands(
  world: VoxelWorld,
  region: CarveRegion,
  touched: Set<number>,
  options: CarveOptions = {},
): DynamicVoxelIslandDesc[] {
  const cap = options.islandSearchCap ?? 60000;
  const counter = options.islandIdCounter ?? defaultIslandCounter;
  const anchored = new Set<number>();
  const islandVoxels = new Set<number>();
  const islands: DynamicVoxelIslandDesc[] = [];
  const pad = 1;
  for (let k = region.minK - pad; k <= region.maxK + pad; k++)
    for (let j = region.minJ - pad; j <= region.maxJ + pad; j++)
      for (let i = region.minI - pad; i <= region.maxI + pad; i++) {
        if (!inGrid(i, j, k)) continue;
        const v = world.get(i, j, k);
        if (v === 0) continue;
        const key = packKey(i, j, k);
        if (anchored.has(key) || islandVoxels.has(key)) continue;
        // Only seed from voxels exposed to air (crater boundary).
        if (
          world.get(i + 1, j, k) !== 0 &&
          world.get(i - 1, j, k) !== 0 &&
          world.get(i, j + 1, k) !== 0 &&
          world.get(i, j - 1, k) !== 0 &&
          world.get(i, j, k + 1) !== 0 &&
          world.get(i, j, k - 1) !== 0
        )
          continue;
        const visited = new Set<number>([key]);
        const stack: number[] = [i, j, k];
        const component: number[] = [];
        let isAnchored = false;
        while (stack.length > 0) {
          const ck = stack.pop()!;
          const cj = stack.pop()!;
          const ci = stack.pop()!;
          component.push(ci, cj, ck);
          const cv = world.get(ci, cj, ck);
          if (cj <= ANCHOR_J || GROUND_MATERIALS.has(cv & VOXEL_MATERIAL_MASK) || visited.size > cap) {
            isAnchored = true;
            break;
          }
          for (const [di, dj, dk] of NEIGHBOURS) {
            const ni = ci + di, nj = cj + dj, nk = ck + dk;
            if (!inGrid(ni, nj, nk) || world.get(ni, nj, nk) === 0) continue;
            const nkey = packKey(ni, nj, nk);
            if (anchored.has(nkey)) {
              isAnchored = true;
              break;
            }
            if (visited.has(nkey)) continue;
            visited.add(nkey);
            stack.push(ni, nj, nk);
          }
          if (isAnchored) break;
        }
        if (isAnchored) {
          for (const vk of visited) anchored.add(vk);
          continue;
        }
        // Floating island: gather full component (visited == component when not anchored).
        let minI = Infinity, minJ = Infinity, minK = Infinity, maxI = -Infinity, maxJ = -Infinity, maxK = -Infinity;
        for (let c = 0; c < component.length; c += 3) {
          minI = Math.min(minI, component[c]);
          maxI = Math.max(maxI, component[c]);
          minJ = Math.min(minJ, component[c + 1]);
          maxJ = Math.max(maxJ, component[c + 1]);
          minK = Math.min(minK, component[c + 2]);
          maxK = Math.max(maxK, component[c + 2]);
        }
        const vol = new VoxelVolume(maxI - minI + 1, maxJ - minJ + 1, maxK - minK + 1, VOXEL_SIZE_M);
        for (let c = 0; c < component.length; c += 3) {
          const ci = component[c], cj = component[c + 1], ck = component[c + 2];
          vol.setVoxel(ci - minI, cj - minJ, ck - minK, world.get(ci, cj, ck));
          islandVoxels.add(packKey(ci, cj, ck));
        }
        for (let c = 0; c < component.length; c += 3) {
          const ci = component[c], cj = component[c + 1], ck = component[c + 2];
          world.set(ci, cj, ck, 0);
          touchChunk(touched, ci, cj, ck);
        }
        const position: Vec3 = [
          WORLD_ORIGIN[0] + (minI + vol.sx / 2) * VOXEL_SIZE_M,
          WORLD_ORIGIN[1] + (minJ + vol.sy / 2) * VOXEL_SIZE_M,
          WORLD_ORIGIN[2] + (minK + vol.sz / 2) * VOXEL_SIZE_M,
        ];
        const voxelCount = component.length / 3;
        islands.push(vol.toIslandDesc(counter.next++, position, [0, 0, 0, 1], voxelCount > 400 ? 'building_slab' : 'debris'));
      }
  return islands;
}
