/**
 * Dynamic micro-voxel carving.
 *
 * Craters are jagged: the removal radius is perturbed by fractal noise and scaled by each
 * material's structural strength, so plaster and siding blow out wide while timber studs, floor
 * joists and steel rails survive deeper in (exposing the stud framing behind the plaster, as in
 * VisDev 2). Voxels in the rim are flagged scorched. After every carve, the solid voxels bordering
 * the crater are checked for a connection to support (`carve_support.ts`), and disconnected
 * floating islands are lifted out of the static world as `DynamicVoxelIslandDesc`.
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
import { MATERIAL_TABLE_SIZE, VOXEL_FLAG_SCORCHED, VOXEL_MATERIAL_MASK, materialSpec } from './materials';
import { hash3 } from './noise';
import { forEachUnsupportedComponent, scanExposedVoxels, type CarveRegion } from './carve_support';
import {
  CHUNKS_X,
  CHUNKS_Y,
  CHUNK_COUNT,
  CHUNK_SHIFT,
  GRID_X,
  GRID_Y,
  GRID_Z,
  WORLD_ORIGIN,
  chunkIndexOf,
  chunkKeyOf,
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

const defaultIslandCounter = { next: 1 };

/** Mass of one island voxel by material. */
const cellMassKg = new Float64Array(MATERIAL_TABLE_SIZE);
for (let mat = 0; mat < MATERIAL_TABLE_SIZE; mat++) cellMassKg[mat] = materialSpec(mat).density * VOXEL_SIZE_M ** 3;

const islandMassKg = (voxels: Uint8Array): number => {
  let mass = 0;
  for (let n = 0; n < voxels.length; n++) {
    const mat = voxels[n];
    if (mat !== 0) mass += cellMassKg[mat];
  }
  return mass;
};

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

/** `materialResistance` for the current carve, computed once per material met. */
const resistances = new Float64Array(MATERIAL_TABLE_SIZE);

/* Sphere jag is `(fbm3 - 0.5) * 0.9 + (hash3 - 0.5) * 0.28`. Both terms are bounded, and each noise
 * octave narrows the bound, so most voxels are decided before the full noise is known. */
const NOISE_NORM = 0.5 + 0.25 + 0.125;
const JAG_MIN = (0 - 0.5) * 0.9 + (0 - 0.5) * 0.28;
const JAG_MAX = (1 - 0.5) * 0.9 + (1 - 0.5) * 0.28;
const BEAM_JAG_MIN = (0 - 0.5) * 0.5;
const BEAM_JAG_MAX = (1 - 0.5) * 0.5;

const smooth = (t: number): number => t * t * (3 - 2 * t);

/**
 * One octave of `fbm3`, read along voxel rows. Neighbouring voxels share lattice cells, so corner
 * hashes are kept per lattice column. The arithmetic order matches `valueNoise3` bit for bit.
 */
class NoiseOctave {
  private corners = new Float64Array(0);
  private tags = new Int32Array(0);
  private scale = 0;
  private seed = 0;
  private origin = 0;
  private tag = 0;
  private yi = 0;
  private zi = 0;
  private yf = 0;
  private zf = 0;

  constructor(private readonly frequency: number) {}

  begin(scale: number, seed: number, minI: number, maxI: number): void {
    this.scale = scale;
    this.seed = seed;
    this.origin = Math.floor(minI * scale * this.frequency);
    const columns = Math.floor(maxI * scale * this.frequency) - this.origin + 2;
    if (this.tags.length < columns) {
      this.tags = new Int32Array(columns);
      this.corners = new Float64Array(columns * 4);
    }
    this.tags.fill(-1);
  }

  row(j: number, k: number): void {
    const y = j * this.scale * this.frequency;
    const z = k * this.scale * this.frequency;
    this.yi = Math.floor(y);
    this.zi = Math.floor(z);
    this.yf = smooth(y - this.yi);
    this.zf = smooth(z - this.zi);
    this.tag = this.yi * 65536 + this.zi;
  }

  private column(xi: number): number {
    const slot = xi - this.origin;
    const offset = slot * 4;
    if (this.tags[slot] !== this.tag) {
      this.tags[slot] = this.tag;
      this.corners[offset] = hash3(xi, this.yi, this.zi, this.seed);
      this.corners[offset + 1] = hash3(xi, this.yi + 1, this.zi, this.seed);
      this.corners[offset + 2] = hash3(xi, this.yi, this.zi + 1, this.seed);
      this.corners[offset + 3] = hash3(xi, this.yi + 1, this.zi + 1, this.seed);
    }
    return offset;
  }

  at(i: number): number {
    const x = i * this.scale * this.frequency;
    const xi = Math.floor(x);
    const xf = smooth(x - xi);
    const a = this.column(xi);
    const b = this.column(xi + 1);
    const c = this.corners;
    const x00 = c[a] + (c[b] - c[a]) * xf;
    const x10 = c[a + 1] + (c[b + 1] - c[a + 1]) * xf;
    const x01 = c[a + 2] + (c[b + 2] - c[a + 2]) * xf;
    const x11 = c[a + 3] + (c[b + 3] - c[a + 3]) * xf;
    const y0 = x00 + (x10 - x00) * this.yf;
    const y1 = x01 + (x11 - x01) * this.yf;
    return y0 + (y1 - y0) * this.zf;
  }
}

const octaves = [new NoiseOctave(1), new NoiseOctave(2.03), new NoiseOctave(2.03 * 2.03)];

const KEEP = 0;
const REMOVE = 1;
const SCORCH = 2;
const UNDECIDED = 3;

/** What happens to a sphere voxel whose jag lies in [low, high]. */
const sphereOutcome = (
  d: number,
  r: number,
  resist: number,
  scorch: number,
  scorched: boolean,
  low: number,
  high: number,
): number => {
  if (d < r * (1 + low) * resist) return REMOVE;
  if (d < r * (1 + high) * resist) return UNDECIDED;
  if (scorched) return KEEP;
  if (d < scorch * (1 + low * 0.5)) return SCORCH;
  return d < scorch * (1 + high * 0.5) ? UNDECIDED : KEEP;
};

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
  // Exposed studs: surviving WoodStud voxels in the crater region now adjacent to air. The same
  // pass collects the surface voxels that the support search starts from.
  const exposedStudCount = scanExposedVoxels(world, region, removed > 0);
  const detachedIslands = removed > 0 ? liftUnsupportedComponents(world, touched, options) : [];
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

/** Chunk indices already added to the current `touched` set. */
const touchedStamps = new Uint32Array(CHUNK_COUNT + CHUNKS_X * CHUNKS_Y);
let touchedSerial = 0;

const addChunk = (touched: Set<number>, index: number): void => {
  if (touchedStamps[index] === touchedSerial) return;
  touchedStamps[index] = touchedSerial;
  touched.add(index);
};

const touchChunk = (touched: Set<number>, i: number, j: number, k: number): void => {
  const cx = i >> CHUNK_SHIFT, cy = j >> CHUNK_SHIFT, cz = k >> CHUNK_SHIFT;
  addChunk(touched, chunkIndexOf(cx, cy, cz));
  // Border voxels also dirty neighbours (faces + AO).
  const lx = i & 15, ly = j & 15, lz = k & 15;
  if (lx === 0 && cx > 0) addChunk(touched, chunkIndexOf(cx - 1, cy, cz));
  if (lx === 15) addChunk(touched, chunkIndexOf(cx + 1, cy, cz));
  if (ly === 0 && cy > 0) addChunk(touched, chunkIndexOf(cx, cy - 1, cz));
  if (ly === 15) addChunk(touched, chunkIndexOf(cx, cy + 1, cz));
  if (lz === 0 && cz > 0) addChunk(touched, chunkIndexOf(cx, cy, cz - 1));
  if (lz === 15) addChunk(touched, chunkIndexOf(cx, cy, cz + 1));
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
  for (let o = 0; o < 3; o++) octaves[o].begin(noiseScale, (op.seed ?? 0) + o * 101, region.minI, region.maxI);
  resistances.fill(0);
  touchedSerial++;
  for (let k = region.minK; k <= region.maxK; k++) {
    const dz = k + 0.5 - cz;
    for (let j = region.minJ; j <= region.maxJ; j++) {
      const dy = j + 0.5 - cy;
      // Visit only the part of the row that can lie within reach.
      const span = reach * reach - dy * dy - dz * dz;
      if (span < -1) continue;
      const half = Math.sqrt(Math.max(0, span)) + 1;
      const first = Math.max(region.minI, Math.floor(cx - 0.5 - half));
      const last = Math.min(region.maxI, Math.ceil(cx - 0.5 + half));
      for (let o = 0; o < 3; o++) octaves[o].row(j, k);
      const row = ((j & 15) << 4) | ((k & 15) << 8);
      for (let chunkX = first >> CHUNK_SHIFT; chunkX <= last >> CHUNK_SHIFT; chunkX++) {
        const chunk = world.chunks[chunkIndexOf(chunkX, j >> CHUNK_SHIFT, k >> CHUNK_SHIFT)];
        if (!chunk || chunk.solidCount === 0) continue;
        const base = chunkX << CHUNK_SHIFT;
        const end = Math.min(last, base + 15);
        for (let i = Math.max(first, base); i <= end; i++) {
          const v = chunk.voxels[row + i - base];
          if (v === 0) continue;
          const dx = i + 0.5 - cx;
          const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (d > reach) continue;
          const mat = v & VOXEL_MATERIAL_MASK;
          const resist = resistances[mat] || (resistances[mat] = materialResistance(mat, op.strength, exposeStuds));
          const scorched = (v & VOXEL_FLAG_SCORCHED) !== 0;
          let outcome = sphereOutcome(d, r, resist, scorch, scorched, JAG_MIN, JAG_MAX);
          if (outcome === UNDECIDED) {
            const grain = (hash3(i, j, k, op.seed) - 0.5) * 0.28;
            let sum = 0;
            for (let o = 0; outcome === UNDECIDED; o++) {
              sum += octaves[o].at(i) * (o === 0 ? 0.5 : o === 1 ? 0.25 : 0.125);
              const ceiling = o === 0 ? sum + 0.25 + 0.125 : o === 1 ? sum + 0.125 : sum;
              outcome = sphereOutcome(
                d, r, resist, scorch, scorched,
                (sum / NOISE_NORM - 0.5) * 0.9 + grain,
                (ceiling / NOISE_NORM - 0.5) * 0.9 + grain,
              );
            }
          }
          if (outcome === REMOVE) {
            world.set(i, j, k, 0);
            touchChunk(touched, i, j, k);
            removed++;
            if (mat === VoxelMat.SteelRail) railBroken = true;
            if (removed % stride === 0) samples.push({ position: worldCenter(i, j, k), material: mat as VoxelMat });
          } else if (outcome === SCORCH) {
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
  resistances.fill(0);
  touchedSerial++;
  for (let k = region.minK; k <= region.maxK; k++)
    for (let j = region.minJ; j <= region.maxJ; j++) {
      const row = ((j & 15) << 4) | ((k & 15) << 8);
      for (let chunkX = region.minI >> CHUNK_SHIFT; chunkX <= region.maxI >> CHUNK_SHIFT; chunkX++) {
        const chunk = world.chunks[chunkIndexOf(chunkX, j >> CHUNK_SHIFT, k >> CHUNK_SHIFT)];
        if (!chunk || chunk.solidCount === 0) continue;
        const base = chunkX << CHUNK_SHIFT;
        const end = Math.min(region.maxI, base + 15);
        for (let i = Math.max(region.minI, base); i <= end; i++) {
          const v = chunk.voxels[row + i - base];
          if (v === 0) continue;
          const px = i + 0.5 - ax, py = j + 0.5 - ay, pz = k + 0.5 - az;
          const t = Math.max(0, Math.min(1, (px * ex + py * ey + pz * ez) / len2));
          const qx = px - ex * t, qy = py - ey * t, qz = pz - ez * t;
          const d = Math.sqrt(qx * qx + qy * qy + qz * qz);
          const mat = v & VOXEL_MATERIAL_MASK;
          const resist = resistances[mat] || (resistances[mat] = materialResistance(mat, op.strength, false));
          const widest = r * (1 + BEAM_JAG_MAX) * resist;
          if (d >= widest + 1.2) continue;
          const scorched = (v & VOXEL_FLAG_SCORCHED) !== 0;
          if (scorched && d >= widest) continue;
          // Inside the narrowest possible radius the jag cannot change the outcome.
          let effective = r * (1 + BEAM_JAG_MIN) * resist;
          if (!(d < effective)) effective = r * (1 + (hash3(i, j, k, 991) - 0.5) * 0.5) * resist;
          if (d < effective) {
            world.set(i, j, k, 0);
            touchChunk(touched, i, j, k);
            removed++;
            if (mat === VoxelMat.SteelRail) railBroken = true;
            if (removed % stride === 0) samples.push({ position: worldCenter(i, j, k), material: mat as VoxelMat });
          } else if (d < effective + 1.2 && !scorched) {
            world.set(i, j, k, v | VOXEL_FLAG_SCORCHED);
            touchChunk(touched, i, j, k);
          }
        }
      }
    }
  return finishCarve(world, region, touched, removed, railBroken, samples, t0, options);
}

const worldCenter = (i: number, j: number, k: number): Vec3 => [
  WORLD_ORIGIN[0] + (i + 0.5) * VOXEL_SIZE_M,
  WORLD_ORIGIN[1] + (j + 0.5) * VOXEL_SIZE_M,
  WORLD_ORIGIN[2] + (k + 0.5) * VOXEL_SIZE_M,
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
  scanExposedVoxels(world, region, true);
  return liftUnsupportedComponents(world, touched, options);
}

/** Lift every unsupported component reachable from the last scanned surface. */
function liftUnsupportedComponents(world: VoxelWorld, touched: Set<number>, options: CarveOptions): DynamicVoxelIslandDesc[] {
  const counter = options.islandIdCounter ?? defaultIslandCounter;
  const islands: DynamicVoxelIslandDesc[] = [];
  touchedSerial++;
  forEachUnsupportedComponent(world, options.islandSearchCap ?? 60000, (cells, values, count) => {
    islands.push(liftIsland(world, touched, counter.next++, cells, values, count));
  });
  return islands;
}

/**
 * Move one component out of the world. Builds the descriptor `VoxelVolume.toIslandDesc` would, in a
 * single pass: dense x, y, z order with the scorch flag stripped.
 */
function liftIsland(
  world: VoxelWorld,
  touched: Set<number>,
  islandId: number,
  cells: Int32Array,
  values: Uint8Array,
  count: number,
): DynamicVoxelIslandDesc {
  let minI = GRID_X, minJ = GRID_Y, minK = GRID_Z, maxI = 0, maxJ = 0, maxK = 0;
  for (let c = 0; c < count * 3; c += 3) {
    const ci = cells[c], cj = cells[c + 1], ck = cells[c + 2];
    if (ci < minI) minI = ci;
    if (ci > maxI) maxI = ci;
    if (cj < minJ) minJ = cj;
    if (cj > maxJ) maxJ = cj;
    if (ck < minK) minK = ck;
    if (ck > maxK) maxK = ck;
  }
  const sx = maxI - minI + 1, sy = maxJ - minJ + 1, sz = maxK - minK + 1;
  const voxels = new Uint8Array(sx * sy * sz);
  for (let n = 0, c = 0; n < count; n++, c += 3) {
    const ci = cells[c], cj = cells[c + 1], ck = cells[c + 2];
    voxels[ci - minI + sx * (cj - minJ + sy * (ck - minK))] = values[n] & VOXEL_MATERIAL_MASK;
    world.set(ci, cj, ck, 0);
    touchChunk(touched, ci, cj, ck);
  }
  return {
    islandId,
    voxelSizeM: VOXEL_SIZE_M,
    dims: [sx, sy, sz],
    voxels,
    position: [
      WORLD_ORIGIN[0] + (minI + sx / 2) * VOXEL_SIZE_M,
      WORLD_ORIGIN[1] + (minJ + sy / 2) * VOXEL_SIZE_M,
      WORLD_ORIGIN[2] + (minK + sz / 2) * VOXEL_SIZE_M,
    ],
    rotation: [0, 0, 0, 1],
    massKg: islandMassKg(voxels),
    kind: count > 400 ? 'building_slab' : 'debris',
  };
}
