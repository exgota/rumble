/**
 * One voxel store for the renderer and the simulation. The renderer's `VoxelWorld` (20 cm cells
 * plus the fine facade and lamp volumes) is the only copy of the city: the simulation reads it,
 * carves it and stamps rubble into it, so what a player sees is what stops a rocket.
 *
 * Two views differ from the raw world:
 * - Ground cells are invisible to the simulation, which keeps its smooth analytic street and
 *   crater field. Craters excavate the matching ground cells so the pit is visible.
 * - A 20 cm cell mostly filled by fine facade cells counts as solid, because the generator
 *   removed the coarse front those cells replace.
 *
 * Fine volumes may be shared templates. Every write goes through `exclusiveVolume`, so the edited
 * detail gets its own copy and the others keep the template; the pristine cells are kept once per
 * template, not once per detail.
 */
import { SF_WORLD_BOUNDS, VOXEL_SIZE_M, VoxelMat, type Vec3, type VoxelCarveOp } from '../../shared/v4_protocol.ts';
import { streetElevationAt } from '../../sim/v4/terrain.ts';
import {
  carveArchitecturalDetails,
  exclusiveVolume,
  placementOf,
  primeArchitecturalDetails,
  settleArchitecturalDetails,
  type ArchitecturalDetail,
} from '../../voxel/architectural_detail.ts';
import type { VoxelVolume } from '../../voxel/sculpt.ts';
import { VOXEL_FLAG_SCORCHED, VOXEL_MATERIAL_MASK } from '../../voxel/materials.ts';
import { CHUNK_VOLUME, GRID_X, GRID_Y, GRID_Z, chunkCoordsOf, chunkIndexOf, localIndex, type VoxelWorld } from '../../voxel/world.ts';

/** A cell center this far above the street still belongs to the ground layer. */
const GROUND_TOLERANCE_M = 0.001;
/** Share of a 20 cm cell that fine cells must fill before the cell blocks players and shots. */
const FINE_FILL_FRACTION = 0.15;
const REMOVED_SAMPLE_LIMIT = 1500;

/** Renderer materials above the simulation's table, mapped to the closest gameplay material. */
const EXTENDED_MATERIALS: Record<number, VoxelMat> = {
  39: VoxelMat.MetalGunmetal,
  41: VoxelMat.WoodPlank,
  56: VoxelMat.CybercabGold,
  57: VoxelMat.DummyBlack,
  58: VoxelMat.CybercabLightbarWarm,
};

export function simulationMaterial(raw: number): number {
  const material = raw & VOXEL_MATERIAL_MASK;
  return material <= VoxelMat.WaterBay ? material : (EXTENDED_MATERIALS[material] ?? VoxelMat.Sidewalk);
}

export interface RemovedVoxel {
  position: Vec3;
  material: number;
}

const cellKey = (i: number, j: number, k: number) => i + GRID_X * (j + GRID_Y * k);
const centerX = (i: number) => SF_WORLD_BOUNDS.minX + (i + 0.5) * VOXEL_SIZE_M;
const centerY = (j: number) => SF_WORLD_BOUNDS.minY + (j + 0.5) * VOXEL_SIZE_M;
const centerZ = (k: number) => SF_WORLD_BOUNDS.minZ + (k + 0.5) * VOXEL_SIZE_M;
const indexX = (x: number) => Math.floor((x - SF_WORLD_BOUNDS.minX) / VOXEL_SIZE_M + 1e-9);
const indexY = (y: number) => Math.floor((y - SF_WORLD_BOUNDS.minY) / VOXEL_SIZE_M + 1e-9);
const indexZ = (z: number) => Math.floor((z - SF_WORLD_BOUNDS.minZ) / VOXEL_SIZE_M + 1e-9);

/** Wavelength, in 20 cm cells, of the noise that shapes a scorch patch's edge. */
const SCORCH_NOISE_CELLS = 4;

/** Smooth 3D value noise in [0, 1): a hashed lattice, trilinearly blended with a smoothstep. */
function latticeNoise(x: number, y: number, z: number, seed: number) {
  const x0 = Math.floor(x),
    y0 = Math.floor(y),
    z0 = Math.floor(z);
  const fx = x - x0,
    fy = y - y0,
    fz = z - z0;
  const sx = fx * fx * (3 - 2 * fx),
    sy = fy * fy * (3 - 2 * fy),
    sz = fz * fz * (3 - 2 * fz);
  const corner = (a: number, b: number, c: number) =>
    (((Math.imul(x0 + a, 73856093) ^ Math.imul(y0 + b, 19349663) ^ Math.imul(z0 + c, 83492791) ^ seed) >>> 0) % 1024) / 1024;
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  return lerp(
    lerp(lerp(corner(0, 0, 0), corner(1, 0, 0), sx), lerp(corner(0, 1, 0), corner(1, 1, 0), sx), sy),
    lerp(lerp(corner(0, 0, 1), corner(1, 0, 1), sx), lerp(corner(0, 1, 1), corner(1, 1, 1), sx), sy),
    sz
  );
}

interface FineCell {
  material: number;
  detail: ArchitecturalDetail;
}

export class SharedVoxelStore {
  /** Cells removed since the last drain, for cosmetic debris. */
  removedSamples: RemovedVoxel[] = [];
  /** Fine volumes edited since the last drain, for the renderer to re-mesh. */
  readonly changedDetails = new Set<ArchitecturalDetail>();
  /** Ground depth below the street at a world column; the crater field installs it. */
  craterDepthAt: (x: number, z: number) => number = () => 0;
  private readonly pristineChunks = new Map<number, Uint8Array>();
  /** The volume each detail had when the city was built, and the cells of each such volume. */
  private readonly pristineVolumes = new Map<ArchitecturalDetail, { volume: VoxelVolume; shared?: boolean }>();
  private readonly pristineCells = new Map<VoxelVolume, Uint8Array>();
  private readonly fine = new Map<number, FineCell>();
  private readonly pristineFine = new Map<number, FineCell>();
  private readonly fineKeys = new Map<ArchitecturalDetail, number[]>();
  /** Fine cells `clear` removed since the last settle or carve, which must check what they held. */
  private readonly clearedFine = new Map<ArchitecturalDetail, number[]>();

  constructor(readonly world: VoxelWorld) {
    for (const detail of world.architecturalDetails) {
      this.pristineVolumes.set(detail, { volume: detail.volume, shared: detail.shared });
      if (!this.pristineCells.has(detail.volume)) this.pristineCells.set(detail.volume, detail.volume.data.slice());
      this.downsample(detail);
    }
    for (const [key, cell] of this.fine) this.pristineFine.set(key, cell);
  }

  get modifiedChunkCount() {
    return this.pristineChunks.size;
  }

  isGround(i: number, j: number, k: number) {
    const x = centerX(i),
      z = centerZ(k);
    return centerY(j) < streetElevationAt(x, z) - this.craterDepthAt(x, z) + GROUND_TOLERANCE_M;
  }

  /** What the simulation sees now. */
  material(i: number, j: number, k: number): number {
    const raw = this.world.get(i, j, k);
    const material = raw ? simulationMaterial(raw) : (this.fine.get(cellKey(i, j, k))?.material ?? VoxelMat.Air);
    return material === VoxelMat.WaterBay || material !== VoxelMat.Air && this.isGround(i, j, k) ? VoxelMat.Air : material;
  }

  /** What the simulation saw before anything was destroyed. */
  pristineMaterial(i: number, j: number, k: number): number {
    const chunk = this.pristineChunks.get(chunkIndexOf(i >> 4, j >> 4, k >> 4));
    const raw = chunk ? chunk[localIndex(i & 15, j & 15, k & 15)] : this.world.get(i, j, k);
    const material = raw ? simulationMaterial(raw) : (this.pristineFine.get(cellKey(i, j, k))?.material ?? VoxelMat.Air);
    const x = centerX(i),
      z = centerZ(k);
    return material === VoxelMat.WaterBay || material !== VoxelMat.Air && centerY(j) < streetElevationAt(x, z) + GROUND_TOLERANCE_M ? VoxelMat.Air : material;
  }

  private write(i: number, j: number, k: number, value: number) {
    const index = chunkIndexOf(i >> 4, j >> 4, k >> 4);
    if (!this.pristineChunks.has(index)) {
      this.pristineChunks.set(index, this.world.chunks[index]?.voxels.slice() ?? new Uint8Array(CHUNK_VOLUME));
    }
    this.world.set(i, j, k, value);
  }

  private sample(i: number, j: number, k: number, material: number) {
    if (this.removedSamples.length < REMOVED_SAMPLE_LIMIT) {
      this.removedSamples.push({ position: [centerX(i), centerY(j), centerZ(k)], material });
    }
  }

  /** Remove one cell, coarse and fine. */
  clear(i: number, j: number, k: number) {
    const material = this.material(i, j, k);
    if (material === VoxelMat.Air) return;
    this.sample(i, j, k, material);
    if (this.world.get(i, j, k)) this.write(i, j, k, VoxelMat.Air);
    this.clearFine(i, j, k);
  }

  place(i: number, j: number, k: number, material: number) {
    this.write(i, j, k, material);
  }

  private clearFine(i: number, j: number, k: number) {
    const key = cellKey(i, j, k);
    const cell = this.fine.get(key);
    if (!cell) return;
    this.fine.delete(key);
    const { detail } = cell;
    const { origin } = detail;
    const size = detail.volume.voxelSizeM;
    const { dims, base, strides } = placementOf(detail);
    const low = [SF_WORLD_BOUNDS.minX + i * VOXEL_SIZE_M, SF_WORLD_BOUNDS.minY + j * VOXEL_SIZE_M, SF_WORLD_BOUNDS.minZ + k * VOXEL_SIZE_M];
    const range = low.map((value, axis) => [
      Math.max(0, Math.ceil((value - origin[axis]) / size - 0.5)),
      Math.min(dims[axis], Math.ceil((value + VOXEL_SIZE_M - origin[axis]) / size - 0.5)),
    ]);
    const cells: number[] = [];
    let data = detail.volume.data;
    for (let c = range[2][0]; c < range[2][1]; c++)
      for (let b = range[1][0]; b < range[1][1]; b++)
        for (let a = range[0][0]; a < range[0][1]; a++) {
          const index = base + a * strides[0] + b * strides[1] + c * strides[2];
          if (data[index]) cells.push(index);
        }
    if (!cells.length) return;
    data = exclusiveVolume(this.world, detail).data;
    for (const index of cells) data[index] = 0;
    const cleared = this.clearedFine.get(detail);
    if (cleared) for (const index of cells) cleared.push(index);
    else this.clearedFine.set(detail, cells);
    this.changedDetails.add(cell.detail);
  }

  /** Rebuild the 20 cm occupancy that one fine volume contributes. */
  private downsample(detail: ArchitecturalDetail) {
    for (const key of this.fineKeys.get(detail) ?? []) if (this.fine.get(key)?.detail === detail) this.fine.delete(key);
    const { volume, origin } = detail;
    const size = volume.voxelSizeM;
    const { data } = volume;
    const { dims: [sx, sy, sz], base, strides: [sa, sb, sc] } = placementOf(detail);
    const cellsAlong = (count: number, start: number, toIndex: (value: number) => number) =>
      Int32Array.from({ length: count }, (_, cell) => toIndex(start + (cell + 0.5) * size));
    const ix = cellsAlong(sx, origin[0], indexX),
      iy = cellsAlong(sy, origin[1], indexY),
      iz = cellsAlong(sz, origin[2], indexZ);
    const ni = ix[sx - 1] - ix[0] + 1,
      nj = iy[sy - 1] - iy[0] + 1,
      nk = iz[sz - 1] - iz[0] + 1;
    const counts = new Uint16Array(ni * nj * nk);
    const materials = new Uint8Array(ni * nj * nk);
    for (let z = 0; z < sz; z++)
      for (let y = 0; y < sy; y++) {
        const row = base + y * sb + z * sc;
        const slotRow = ni * (iy[y] - iy[0] + nj * (iz[z] - iz[0])) - ix[0];
        for (let x = 0; x < sx; x++) {
          const value = data[row + x * sa];
          if (!value) continue;
          const slot = ix[x] + slotRow;
          counts[slot]++;
          materials[slot] = simulationMaterial(value);
        }
      }
    const threshold = Math.max(1, Math.ceil(FINE_FILL_FRACTION * (VOXEL_SIZE_M / size) ** 3));
    const keys: number[] = [];
    for (let slot = 0; slot < counts.length; slot++) {
      if (counts[slot] < threshold) continue;
      const i = ix[0] + (slot % ni),
        j = iy[0] + (Math.floor(slot / ni) % nj),
        k = iz[0] + Math.floor(slot / (ni * nj));
      if (i < 0 || j < 0 || k < 0 || i >= GRID_X || j >= GRID_Y || k >= GRID_Z) continue;
      const key = cellKey(i, j, k);
      this.fine.set(key, { material: materials[slot], detail });
      keys.push(key);
    }
    this.fineKeys.set(detail, keys);
  }

  private refreshFine(details: readonly ArchitecturalDetail[]) {
    for (const detail of details) {
      this.downsample(detail);
      this.changedDetails.add(detail);
    }
  }

  /** Fine craters and soot for a carve the 20 cm cells have already received. */
  finishCarve(op: VoxelCarveOp) {
    const fine = carveArchitecturalDetails(this.world, op, this.takeClearedFine());
    this.refreshFine(fine.changed);
    // Fine chips fly as rubble too, so a bullet pock in trim or plaster throws its own pieces.
    for (const sample of fine.samples) {
      if (this.removedSamples.length >= REMOVED_SAMPLE_LIMIT) break;
      this.removedSamples.push(sample);
    }
    if (op.kind === 'sphere' && op.strength >= 1.5) this.scorch(op.center, op.radiusM * 1.45, op.seed);
  }

  /** Drop fine pieces whose support was removed by a collapse rather than by a carve. */
  settle() {
    this.refreshFine(settleArchitecturalDetails(this.world, this.takeClearedFine()).changed);
  }

  private takeClearedFine() {
    const cleared = new Map(this.clearedFine);
    this.clearedFine.clear();
    return cleared;
  }

  /**
   * Char the solid cells around a blast. Appearance only: the material is unchanged. The charred
   * patch is one irregular blob: its edge wanders with a 0.8 m value noise, so neighbouring cells
   * agree. Independent per-cell odds would leave a checkerboard of black and bare tiles.
   */
  private scorch(center: Vec3, radius: number, seed: number) {
    for (let k = indexZ(center[2] - radius); k <= indexZ(center[2] + radius); k++)
      for (let j = indexY(center[1] - radius); j <= indexY(center[1] + radius); j++)
        for (let i = indexX(center[0] - radius); i <= indexX(center[0] + radius); i++) {
          const raw = this.world.get(i, j, k);
          if (!raw || raw & VOXEL_FLAG_SCORCHED) continue;
          const distance = Math.hypot(centerX(i) - center[0], centerY(j) - center[1], centerZ(k) - center[2]) / radius;
          const edge = 0.58 + 0.42 * latticeNoise(i / SCORCH_NOISE_CELLS, j / SCORCH_NOISE_CELLS, k / SCORCH_NOISE_CELLS, seed);
          if (distance < edge) this.write(i, j, k, raw | VOXEL_FLAG_SCORCHED);
        }
  }

  /** Excavate one ground column down to a crater depth, keeping the lowest ground cell. */
  excavate(x: number, z: number, depth: number) {
    const i = indexX(x),
      k = indexZ(z);
    const street = streetElevationAt(centerX(i), centerZ(k));
    const floor = street - depth + GROUND_TOLERANCE_M;
    let j = indexY(street + GROUND_TOLERANCE_M);
    for (; j > 0 && centerY(j) >= floor; j--) {
      if (!this.world.get(i, j - 1, k)) break;
      const raw = this.world.get(i, j, k);
      if (!raw) continue;
      if (j % 2 === 0) this.sample(i, j, k, simulationMaterial(raw));
      this.write(i, j, k, VoxelMat.Air);
    }
    const bed = this.world.get(i, j, k);
    if (bed) this.write(i, j, k, bed | VOXEL_FLAG_SCORCHED);
  }

  /** Restore the untouched city. */
  reset() {
    for (const [index, voxels] of this.pristineChunks) {
      const [cx, cy, cz] = chunkCoordsOf(index);
      for (let n = 0; n < CHUNK_VOLUME; n++) {
        this.world.set((cx << 4) + (n & 15), (cy << 4) + ((n >> 4) & 15), (cz << 4) + (n >> 8), voxels[n]);
      }
    }
    this.pristineChunks.clear();
    // Copies made by copy on write are dropped: each detail returns to the volume it was built with.
    for (const [detail, { volume, shared }] of this.pristineVolumes) {
      detail.volume = volume;
      if (shared) detail.shared = true;
      this.changedDetails.add(detail);
    }
    for (const [volume, cells] of this.pristineCells) volume.data.set(cells);
    this.fine.clear();
    this.clearedFine.clear();
    for (const [key, cell] of this.pristineFine) this.fine.set(key, cell);
    primeArchitecturalDetails(this.world);
    this.removedSamples = [];
  }

  /** Visit changed chunks in ascending order, for state hashing. */
  forEachModifiedChunk(visit: (key: number, chunk: Uint8Array) => void) {
    for (const key of [...this.pristineChunks.keys()].sort((a, b) => a - b)) {
      visit(key, this.world.chunks[key]?.voxels ?? new Uint8Array(CHUNK_VOLUME));
    }
  }
}
