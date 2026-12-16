import { VoxelMat } from '../../shared/v4_protocol';
import { buildGpuPalette, PALETTE_VEC4_PER_ENTRY } from '../../voxel/materials';

/** Cosmetic cubes have no world occupancy, fracture strength or simulation material. */
export function buildRenderPalette(): Float32Array {
  const palette = buildGpuPalette();
  palette.set([0.64, 0.62, 0.59, 0.96, 0, 0, 0, 0, 0, 0, 0, 0], VoxelMat.SmokePuff * PALETTE_VEC4_PER_ENTRY * 4);
  return palette;
}
