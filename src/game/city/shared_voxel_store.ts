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
import type { StructureSource } from '../../sim/v4/voxel_field.ts';
import {
  carveArchitecturalDetails,
  countVolumeReferences,
  DETAIL_BLOCK_SHIFT,
  detailBlocks,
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

/**
 * The coarse-cell occupancy a detail's fine volume produces, kept beside the volume so a carve
 * touching a handful of cells updates only those coarse cells instead of rescanning a room-sized
 * volume (millions of fine cells).
 */
interface FineLayout {
  sx: number;
  sy: number;
  sz: number;
  size: number;
  turns: number;
  originX: number;
  originY: number;
  originZ: number;
  base: number;
  sa: number;
  sb: number;
  sc: number;
  ix: Int32Array;
  iy: Int32Array;
  iz: Int32Array;
  firstX: Int32Array;
  firstY: Int32Array;
  firstZ: Int32Array;
  i0: number;
  j0: number;
  k0: number;
  ni: number;
  nj: number;
  nk: number;
  counts: Uint16Array;
  materials: Uint8Array;
  threshold: number;
  pristineKeys: number[];
  dirty: boolean;
  pristineCounts?: Uint16Array;
  pristineMaterials?: Uint8Array;
}

function axisFirsts(values: Int32Array, first: number, dims: number): Int32Array {
  const firsts = new Int32Array(dims + 1).fill(values.length);
  for (let cell = values.length - 1; cell >= 0; cell--) firsts[values[cell] - first] = cell;
  for (let n = dims - 1; n >= 0; n--) firsts[n] = Math.min(firsts[n], firsts[n + 1]);
  return firsts;
}

export class SharedVoxelStore {
  /** Cells removed since the last drain, for cosmetic debris. */
  removedSamples: RemovedVoxel[] = [];
  /** Fine volumes edited since the last drain, for the renderer to re-mesh. */
  // Local 4-cell brick coordinates, packed in x/y/z order. Merge all edits before publication.
  readonly editedBricks = new Map<VoxelVolume, { bricks: Set<number>; removed: number }>();

  private recordEdits(volume: VoxelVolume, cells: readonly number[], removed: boolean) {
    let edits = this.editedBricks.get(volume);
    if (!edits) this.editedBricks.set(volume, edits = { bricks: new Set(), removed: 0 });
    if (removed) edits.removed += cells.length;
    for (const index of cells) {
      const row = Math.floor(index / volume.sx);
      const x = index % volume.sx, y = row % volume.sy, z = Math.floor(row / volume.sy);
      edits.bricks.add((x >> 2) | ((y >> 2) << 10) | ((z >> 2) << 20));
    }
  }

  readonly changedDetails = new Set<ArchitecturalDetail>();
  /** Ground depth below the street at a world column; the crater field installs it. */
  craterDepthAt: (x: number, z: number) => number = () => 0;
  private readonly pristineChunks = new Map<number, Uint8Array>();
  private readonly pristineOverlay: (Uint8Array | undefined)[] = [];
  private readonly volumeReferences: Map<VoxelVolume, number>;
  private readonly clearScratch: number[] = [];
  /** The volume each detail had when the city was built, and the cells of each such volume. */
  private readonly pristineVolumes = new Map<ArchitecturalDetail, { volume: VoxelVolume; shared?: boolean }>();
  private readonly pristineCells = new Map<VoxelVolume, Uint8Array>();
  private readonly fineByChunk: (Map<number, FineCell> | undefined)[] = [];
  private readonly pristineFineByChunk: (Map<number, FineCell> | undefined)[] = [];
  private readonly dirtyFineChunks = new Set<number>();
  private readonly fineKeys = new Map<ArchitecturalDetail, number[]>();
  private readonly fineLayouts = new Map<ArchitecturalDetail, FineLayout>();
  /** Per-chunk material lookup mirroring the fine cell maps for fast voxel queries. */
  private readonly fineMaterialByChunk: (Uint8Array | undefined)[] = [];
  private readonly pristineFineMaterialByChunk: (Uint8Array | undefined)[] = [];
  /** Fine cells `clear` removed since the last settle or carve, which must check what they held. */
  private readonly clearedFine = new Map<ArchitecturalDetail, number[]>();

  constructor(readonly world: VoxelWorld) {
    this.volumeReferences = countVolumeReferences(world.architecturalDetails);
    for (const detail of world.architecturalDetails) {
      this.pristineVolumes.set(detail, { volume: detail.volume, shared: detail.shared });
      if (!this.pristineCells.has(detail.volume)) this.pristineCells.set(detail.volume, detail.volume.data.slice());
      this.downsample(detail);
    }
    for (let index = 0; index < this.fineByChunk.length; index++) {
      const cells = this.fineByChunk[index];
      if (cells) this.pristineFineByChunk[index] = new Map(cells);
      const chunk = this.fineMaterialByChunk[index];
      if (chunk) this.pristineFineMaterialByChunk[index] = chunk.slice();
    }
    this.dirtyFineChunks.clear();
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
    if (i < 0 || j < 0 || k < 0 || i >= GRID_X || j >= GRID_Y || k >= GRID_Z) return VoxelMat.Air;
    const chunkIndex = chunkIndexOf(i >> 4, j >> 4, k >> 4);
    const local = localIndex(i & 15, j & 15, k & 15);
    const chunk = this.world.chunks[chunkIndex];
    const raw = chunk ? chunk.voxels[local] : 0;
    let material = raw ? simulationMaterial(raw) : 0;
    if (!material) {
      const fineChunk = this.fineMaterialByChunk[chunkIndex];
      if (fineChunk) material = fineChunk[local];
    }
    return material === VoxelMat.WaterBay || material !== VoxelMat.Air && this.isGround(i, j, k) ? VoxelMat.Air : material;
  }

  /** What the simulation saw before anything was destroyed. */
  pristineMaterial(i: number, j: number, k: number): number {
    if (i < 0 || j < 0 || k < 0 || i >= GRID_X || j >= GRID_Y || k >= GRID_Z) return VoxelMat.Air;
    const chunkIndex = chunkIndexOf(i >> 4, j >> 4, k >> 4);
    const local = localIndex(i & 15, j & 15, k & 15);
    const overlay = this.pristineOverlay[chunkIndex];
    let raw: number;
    if (overlay) raw = overlay[local];
    else {
      const chunk = this.world.chunks[chunkIndex];
      raw = chunk ? chunk.voxels[local] : 0;
    }
    let material = raw ? simulationMaterial(raw) : 0;
    if (!material) {
      const fineChunk = this.pristineFineMaterialByChunk[chunkIndex];
      if (fineChunk) material = fineChunk[local];
    }
    const x = centerX(i),
      z = centerZ(k);
    return material === VoxelMat.WaterBay || material !== VoxelMat.Air && centerY(j) < streetElevationAt(x, z) + GROUND_TOLERANCE_M ? VoxelMat.Air : material;
  }

  private write(i: number, j: number, k: number, value: number) {
    const index = chunkIndexOf(i >> 4, j >> 4, k >> 4);
    if (!this.pristineChunks.has(index)) {
      const saved = this.world.chunks[index]?.voxels.slice() ?? new Uint8Array(CHUNK_VOLUME);
      this.pristineChunks.set(index, saved);
      this.pristineOverlay[index] = saved;
    }
    this.world.set(i, j, k, value);
  }

  private writeFineCell(i: number, j: number, k: number, material: number, detail: ArchitecturalDetail) {
    const index = chunkIndexOf(i >> 4, j >> 4, k >> 4);
    const local = localIndex(i & 15, j & 15, k & 15);
    let cells = this.fineByChunk[index];
    if (!cells) cells = this.fineByChunk[index] = new Map();
    cells.set(local, { material, detail });
    let chunk = this.fineMaterialByChunk[index];
    if (!chunk) chunk = this.fineMaterialByChunk[index] = new Uint8Array(CHUNK_VOLUME);
    chunk[local] = material;
    this.dirtyFineChunks.add(index);
  }

  private deleteFineCell(i: number, j: number, k: number) {
    const index = chunkIndexOf(i >> 4, j >> 4, k >> 4);
    const local = localIndex(i & 15, j & 15, k & 15);
    const cells = this.fineByChunk[index];
    if (cells) {
      cells.delete(local);
      if (cells.size === 0) this.fineByChunk[index] = undefined;
    }
    const chunk = this.fineMaterialByChunk[index];
    if (chunk) chunk[local] = 0;
    this.dirtyFineChunks.add(index);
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
    const chunkIndex = chunkIndexOf(i >> 4, j >> 4, k >> 4);
    const cell = this.fineByChunk[chunkIndex]?.get(localIndex(i & 15, j & 15, k & 15));
    if (!cell) return;
    this.deleteFineCell(i, j, k);
    const { detail } = cell;
    const { origin } = detail;
    const size = detail.volume.voxelSizeM;
    const { dims, base, strides } = placementOf(detail);
    const minX = SF_WORLD_BOUNDS.minX + i * VOXEL_SIZE_M,
      minY = SF_WORLD_BOUNDS.minY + j * VOXEL_SIZE_M,
      minZ = SF_WORLD_BOUNDS.minZ + k * VOXEL_SIZE_M;
    const a0 = Math.max(0, Math.ceil((minX - origin[0]) / size - 0.5)),
      a1 = Math.min(dims[0], Math.ceil((minX + VOXEL_SIZE_M - origin[0]) / size - 0.5));
    const b0 = Math.max(0, Math.ceil((minY - origin[1]) / size - 0.5)),
      b1 = Math.min(dims[1], Math.ceil((minY + VOXEL_SIZE_M - origin[1]) / size - 0.5));
    const c0 = Math.max(0, Math.ceil((minZ - origin[2]) / size - 0.5)),
      c1 = Math.min(dims[2], Math.ceil((minZ + VOXEL_SIZE_M - origin[2]) / size - 0.5));
    const cells = this.clearScratch;
    cells.length = 0;
    let data = detail.volume.data;
    for (let c = c0; c < c1; c++)
      for (let b = b0; b < b1; b++)
        for (let a = a0; a < a1; a++) {
          const index = base + a * strides[0] + b * strides[1] + c * strides[2];
          if (data[index]) cells.push(index);
        }
    if (!cells.length) return;
    data = exclusiveVolume(this.world, detail, this.volumeReferences).data;
    for (let n = 0; n < cells.length; n++) data[cells[n]] = 0;
    const cleared = this.clearedFine.get(detail);
    if (cleared) for (let n = 0; n < cells.length; n++) cleared.push(cells[n]);
    else this.clearedFine.set(detail, cells.slice());
    this.recordEdits(detail.volume, cells, true);
    this.changedDetails.add(cell.detail);
  }

  private layoutMatches(detail: ArchitecturalDetail, layout: FineLayout) {
    const volume = detail.volume;
    const origin = detail.origin;
    return (
      layout.sx === ((detail.quarterTurns ?? 0) % 2 ? volume.sz : volume.sx) &&
      layout.sy === volume.sy &&
      layout.sz === ((detail.quarterTurns ?? 0) % 2 ? volume.sx : volume.sz) &&
      layout.size === volume.voxelSizeM &&
      layout.turns === (detail.quarterTurns ?? 0) &&
      layout.originX === origin[0] &&
      layout.originY === origin[1] &&
      layout.originZ === origin[2]
    );
  }

  private buildLayout(detail: ArchitecturalDetail) {
    const { volume, origin } = detail;
    const size = volume.voxelSizeM;
    const { data } = volume;
    const { dims: [sx, sy, sz], base, strides: [sa, sb, sc] } = placementOf(detail);
    const cellsAlong = (count: number, start: number, toIndex: (value: number) => number) =>
      Int32Array.from({ length: count }, (_, cell) => toIndex(start + (cell + 0.5) * size));
    const ix = cellsAlong(sx, origin[0], indexX),
      iy = cellsAlong(sy, origin[1], indexY),
      iz = cellsAlong(sz, origin[2], indexZ);
    const i0 = ix[0],
      j0 = iy[0],
      k0 = iz[0];
    const ni = ix[sx - 1] - i0 + 1,
      nj = iy[sy - 1] - j0 + 1,
      nk = iz[sz - 1] - k0 + 1;
    const counts = new Uint16Array(ni * nj * nk);
    const materials = new Uint8Array(ni * nj * nk);
    const blocks = detailBlocks(detail);
    const blockCells = blocks.cells,
      blockNx = blocks.nx,
      blockPlane = blocks.nx * blocks.ny;
    for (let z = 0; z < sz; z++) {
      const blockZ = (z >> DETAIL_BLOCK_SHIFT) * blockPlane;
      for (let y = 0; y < sy; y++) {
        const row = base + y * sb + z * sc;
        const slotRow = ni * (iy[y] - j0 + nj * (iz[z] - k0)) - i0;
        const blockRow = blockZ + (y >> DETAIL_BLOCK_SHIFT) * blockNx;
        for (let x = 0; x < sx; x++) {
          const value = data[row + x * sa];
          if (!value) continue;
          blockCells[blockRow + (x >> DETAIL_BLOCK_SHIFT)] = 1;
          const slot = ix[x] + slotRow;
          counts[slot]++;
          materials[slot] = simulationMaterial(value);
        }
      }
    }
    blocks.primed = true;
    const threshold = Math.max(1, Math.ceil(FINE_FILL_FRACTION * (VOXEL_SIZE_M / size) ** 3));
    const keys: number[] = [];
    for (let slot = 0; slot < counts.length; slot++) {
      if (counts[slot] < threshold) continue;
      const i = i0 + (slot % ni),
        j = j0 + (Math.floor(slot / ni) % nj),
        k = k0 + Math.floor(slot / (ni * nj));
      if (i < 0 || j < 0 || k < 0 || i >= GRID_X || j >= GRID_Y || k >= GRID_Z) continue;
      const key = cellKey(i, j, k);
      this.writeFineCell(i, j, k, materials[slot], detail);
      keys.push(key);
    }
    const layout: FineLayout = {
      sx,
      sy,
      sz,
      size,
      turns: detail.quarterTurns ?? 0,
      originX: origin[0],
      originY: origin[1],
      originZ: origin[2],
      base,
      sa,
      sb,
      sc,
      ix,
      iy,
      iz,
      firstX: axisFirsts(ix, i0, ni),
      firstY: axisFirsts(iy, j0, nj),
      firstZ: axisFirsts(iz, k0, nk),
      i0,
      j0,
      k0,
      ni,
      nj,
      nk,
      counts,
      materials,
      threshold,
      pristineKeys: keys,
      dirty: false,
    };
    return { layout, keys };
  }

  /** Rebuild the 20 cm occupancy that one fine volume contributes. */
  private downsample(detail: ArchitecturalDetail) {
    const oldKeys = this.fineKeys.get(detail);
    if (oldKeys)
      for (const key of oldKeys) {
        const i = key % GRID_X;
        const rest = (key - i) / GRID_X;
        const j = rest % GRID_Y;
        const k = (rest - j) / GRID_Y;
        const cells = this.fineByChunk[chunkIndexOf(i >> 4, j >> 4, k >> 4)];
        if (cells?.get(localIndex(i & 15, j & 15, k & 15))?.detail === detail) this.deleteFineCell(i, j, k);
      }
    const { layout, keys } = this.buildLayout(detail);
    this.fineLayouts.set(detail, layout);
    this.fineKeys.set(detail, keys);
  }

  private markLayoutDirty(layout: FineLayout) {
    if (layout.dirty) return;
    layout.dirty = true;
    layout.pristineCounts = layout.counts.slice();
    layout.pristineMaterials = layout.materials.slice();
  }

  /** Recompute one coarse cell's fine-cell count and material from the current volume data. */
  private recomputeSlot(detail: ArchitecturalDetail, layout: FineLayout, slot: number) {
    const ni = layout.ni,
      nj = layout.nj;
    const si = slot % ni,
      rest = Math.floor(slot / ni),
      sj = rest % nj,
      sk = Math.floor(rest / nj);
    const a0 = layout.firstX[si],
      a1 = layout.firstX[si + 1],
      b0 = layout.firstY[sj],
      b1 = layout.firstY[sj + 1],
      c0 = layout.firstZ[sk],
      c1 = layout.firstZ[sk + 1];
    const data = detail.volume.data;
    const { base, sa, sb, sc } = layout;
    let count = 0,
      material = 0;
    for (let c = c0; c < c1; c++)
      for (let b = b0; b < b1; b++) {
        const row = base + b * sb + c * sc;
        for (let a = a0; a < a1; a++) {
          const value = data[row + a * sa];
          if (!value) continue;
          count++;
          material = simulationMaterial(value);
        }
      }
    layout.counts[slot] = count;
    layout.materials[slot] = material;
  }

  private updateLayoutSlots(detail: ArchitecturalDetail, layout: FineLayout, indices: readonly number[]) {
    const { sx, sy } = detail.volume;
    const layer = sx * sy;
    const turns = detail.quarterTurns ?? 0;
    const vsx = detail.volume.sx,
      vsz = detail.volume.sz;
    const ix = layout.ix,
      iy = layout.iy,
      iz = layout.iz;
    let slots: Set<number> | null = null;
    for (let n = 0; n < indices.length; n++) {
      const index = indices[n];
      const lx = index % sx,
        ly = Math.floor(index / sx) % sy,
        lz = Math.floor(index / layer);
      let pa: number, pb: number, pc: number;
      if (turns === 1) {
        pa = lz;
        pb = ly;
        pc = vsx - 1 - lx;
      } else if (turns === 2) {
        pa = vsx - 1 - lx;
        pb = ly;
        pc = vsz - 1 - lz;
      } else if (turns === 3) {
        pa = vsz - 1 - lz;
        pb = ly;
        pc = lx;
      } else {
        pa = lx;
        pb = ly;
        pc = lz;
      }
      const wi = ix[pa],
        wj = iy[pb],
        wk = iz[pc];
      const slot = wi - layout.i0 + layout.ni * (wj - layout.j0 + layout.nj * (wk - layout.k0));
      (slots ??= new Set()).add(slot);
    }
    if (!slots) return;
    this.markLayoutDirty(layout);
    for (const slot of slots) this.recomputeSlot(detail, layout, slot);
  }

  private applyLayoutKeys(detail: ArchitecturalDetail, layout: FineLayout) {
    const oldKeys = this.fineKeys.get(detail);
    const { counts, materials, threshold, ni, nj, nk, i0, j0, k0 } = layout;
    if (!oldKeys) {
      // A layout built for a detail that entered without a key list: apply every active slot.
      const keys: number[] = [];
      for (let slot = 0; slot < counts.length; slot++) {
        if (counts[slot] < threshold) continue;
        const i = i0 + (slot % ni),
          j = j0 + (Math.floor(slot / ni) % nj),
          k = k0 + Math.floor(slot / (ni * nj));
        if (i < 0 || j < 0 || k < 0 || i >= GRID_X || j >= GRID_Y || k >= GRID_Z) continue;
        const key = cellKey(i, j, k);
        this.writeFineCell(i, j, k, materials[slot], detail);
        keys.push(key);
      }
      this.fineKeys.set(detail, keys);
      return;
    }
    const keys: number[] = [];
    for (let n = 0; n < oldKeys.length; n++) {
      const key = oldKeys[n];
      const i = key % GRID_X;
      const rest = (key - i) / GRID_X;
      const j = rest % GRID_Y;
      const k = (rest - j) / GRID_Y;
      const slot = i >= i0 && i < i0 + ni && j >= j0 && j < j0 + nj && k >= k0 && k < k0 + nk ? i - i0 + ni * (j - j0 + nj * (k - k0)) : -1;
      const active = slot >= 0 && counts[slot] >= threshold;
      const chunkIndex = chunkIndexOf(i >> 4, j >> 4, k >> 4);
      const local = localIndex(i & 15, j & 15, k & 15);
      if (!active) {
        if (this.fineByChunk[chunkIndex]?.get(local)?.detail === detail) this.deleteFineCell(i, j, k);
        continue;
      }
      const material = materials[slot];
      const existing = this.fineByChunk[chunkIndex]?.get(local);
      if (!existing || existing.detail !== detail || existing.material !== material)
        this.writeFineCell(i, j, k, material, detail);
      keys.push(key);
    }
    this.fineKeys.set(detail, keys);
  }

  private updateClearedLayouts(cleared: ReadonlyMap<ArchitecturalDetail, readonly number[]>) {
    for (const [detail, indices] of cleared) {
      const layout = this.fineLayouts.get(detail);
      if (layout && this.layoutMatches(detail, layout)) this.updateLayoutSlots(detail, layout, indices);
    }
  }

  private refreshFine(details: readonly ArchitecturalDetail[], removedCells?: ReadonlyMap<ArchitecturalDetail, readonly number[]>) {
    for (const detail of details) {
      const layout = this.fineLayouts.get(detail);
      if (!layout || !this.layoutMatches(detail, layout)) {
        this.downsample(detail);
        this.changedDetails.add(detail);
        continue;
      }
      const removed = removedCells?.get(detail);
      if (removed) this.updateLayoutSlots(detail, layout, removed);
      this.applyLayoutKeys(detail, layout);
      this.changedDetails.add(detail);
    }
  }

  /** Fine craters and soot for a carve the 20 cm cells have already received. */
  finishCarve(op: VoxelCarveOp) {
    const cleared = this.takeClearedFine();
    const fine = carveArchitecturalDetails(this.world, op, cleared, this.volumeReferences);
    this.updateClearedLayouts(cleared);
    for (const [detail, indices] of fine.removedCells) this.recordEdits(detail.volume, indices, true);
    for (const [detail, indices] of fine.scorchedCells) this.recordEdits(detail.volume, indices, false);
    this.refreshFine(fine.changed, fine.removedCells);
    // Fine chips fly as rubble too, so a bullet pock in trim or plaster throws its own pieces.
    for (const sample of fine.samples) {
      if (this.removedSamples.length >= REMOVED_SAMPLE_LIMIT) break;
      this.removedSamples.push(sample);
    }
    if (op.kind === 'sphere' && op.strength >= 1.5) this.scorch(op.center, op.radiusM * 1.45, op.seed);
  }

  /** Drop fine pieces whose support was removed by a collapse rather than by a carve. */
  settle() {
    const cleared = this.takeClearedFine();
    const fine = settleArchitecturalDetails(this.world, cleared, this.volumeReferences);
    this.updateClearedLayouts(cleared);
    for (const [detail, indices] of fine.removedCells) this.recordEdits(detail.volume, indices, true);
    for (const [detail, indices] of fine.scorchedCells) this.recordEdits(detail.volume, indices, false);
    this.refreshFine(fine.changed, fine.removedCells);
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

  /** Extend the shallow street shell only where a crater exposes its floor or side walls. */
  excavate(x: number, z: number, depth: number) {
    const i = indexX(x), k = indexZ(z);
    const street = streetElevationAt(x, z);
    const bed = indexY(street - depth + GROUND_TOLERANCE_M) - 1;
    for (let j = indexY(street + GROUND_TOLERANCE_M); j > bed; j--) {
      const raw = this.world.get(i, j, k);
      if (!raw || centerY(j) > street + GROUND_TOLERANCE_M) continue;
      if (j % 2 === 0) this.sample(i, j, k, simulationMaterial(raw));
      this.write(i, j, k, VoxelMat.Air);
    }
    this.write(i, bed, k, (this.world.get(i, bed, k) || VoxelMat.Sidewalk) | VOXEL_FLAG_SCORCHED);
    for (const [a, c] of [[i - 1, k], [i + 1, k], [i, k - 1], [i, k + 1]]) {
      if (a < 0 || a >= GRID_X || c < 0 || c >= GRID_Z) continue;
      const top = streetElevationAt(centerX(a), centerZ(c)) - this.craterDepthAt(centerX(a), centerZ(c));
      for (let j = bed; centerY(j) < top + GROUND_TOLERANCE_M; j++)
        if (!this.world.get(a, j, c)) this.write(a, j, c, VoxelMat.Sidewalk);
    }
  }

  /** Restore the untouched city. */
  reset() {
    this.editedBricks.clear();
    for (const [index, voxels] of this.pristineChunks) {
      const [cx, cy, cz] = chunkCoordsOf(index);
      for (let n = 0; n < CHUNK_VOLUME; n++) {
        this.world.set((cx << 4) + (n & 15), (cy << 4) + ((n >> 4) & 15), (cz << 4) + (n >> 8), voxels[n]);
      }
      this.pristineOverlay[index] = undefined;
    }
    this.pristineChunks.clear();
    // Copies made by copy on write are dropped: each detail returns to the volume it was built with.
    for (const [detail, { volume, shared }] of this.pristineVolumes) {
      detail.volume = volume;
      if (shared) detail.shared = true;
      this.changedDetails.add(detail);
    }
    this.volumeReferences.clear();
    for (const [volume, count] of countVolumeReferences(this.world.architecturalDetails)) this.volumeReferences.set(volume, count);
    for (const [volume, cells] of this.pristineCells) volume.data.set(cells);
    for (const [detail, layout] of this.fineLayouts) {
      if (layout.dirty) {
        layout.counts.set(layout.pristineCounts!);
        layout.materials.set(layout.pristineMaterials!);
        layout.dirty = false;
        layout.pristineCounts = undefined;
        layout.pristineMaterials = undefined;
      }
      this.fineKeys.set(detail, layout.pristineKeys);
    }
    for (const index of this.dirtyFineChunks) {
      const src = this.pristineFineByChunk[index];
      if (src) this.fineByChunk[index] = new Map(src);
      else this.fineByChunk[index] = undefined;
      const srcMaterial = this.pristineFineMaterialByChunk[index];
      const dst = this.fineMaterialByChunk[index];
      if (srcMaterial) {
        if (dst) dst.set(srcMaterial);
        else this.fineMaterialByChunk[index] = srcMaterial.slice();
      } else if (dst) dst.fill(0);
    }
    this.dirtyFineChunks.clear();
    this.clearedFine.clear();
    primeArchitecturalDetails(this.world);
    this.removedSamples = [];
  }

  /** Visit changed chunks in ascending order, for state hashing. */
  forEachModifiedChunk(visit: (key: number, chunk: Uint8Array) => void) {
    for (const key of [...this.pristineChunks.keys()].sort((a, b) => a - b)) {
      visit(key, this.world.chunks[key]?.voxels ?? new Uint8Array(CHUNK_VOLUME));
    }
  }

  /**
   * Exact pristine solid counts for one structural member over its box, skipping empty cells per
   * 16^3 chunk before calling the generator. Mirrors FractureSystem.computeTotals.
   */
  countPristineMemberCells(memberId: number, box: Int32Array, generator: StructureSource) {
    const x0 = box[0],
      y0 = box[1],
      z0 = box[2],
      x1 = box[3],
      y1 = box[4],
      z1 = box[5];
    const layers = generator.members[memberId].vertical ? new Int32Array(y1 - y0) : null;
    let total = 0;
    const worldChunks = this.world.chunks;
    for (let cz = z0 >> 4; cz <= (z1 - 1) >> 4; cz++)
      for (let cy = y0 >> 4; cy <= (y1 - 1) >> 4; cy++)
        for (let cx = x0 >> 4; cx <= (x1 - 1) >> 4; cx++) {
          const chunkIndex = chunkIndexOf(cx, cy, cz);
          const rawChunk = this.pristineOverlay[chunkIndex] ?? worldChunks[chunkIndex]?.voxels;
          const fineChunk = this.pristineFineMaterialByChunk[chunkIndex];
          if (!rawChunk && !fineChunk) continue;
          const bx0 = Math.max(x0, cx << 4),
            bx1 = Math.min(x1, (cx + 1) << 4);
          const by0 = Math.max(y0, cy << 4),
            by1 = Math.min(y1, (cy + 1) << 4);
          const bz0 = Math.max(z0, cz << 4),
            bz1 = Math.min(z1, (cz + 1) << 4);
          for (let z = bz0; z < bz1; z++)
            for (let y = by0; y < by1; y++)
              for (let x = bx0; x < bx1; x++) {
                const local = localIndex(x & 15, y & 15, z & 15);
                if (!(rawChunk && rawChunk[local]) && !(fineChunk && fineChunk[local])) continue;
                const material = generator.classify(x, y, z);
                if (material !== VoxelMat.Air && generator.lastMember === memberId) {
                  total++;
                  if (layers) layers[y - y0]++;
                }
              }
        }
    return { total, layers };
  }
}
