/**
 * The 20 cm side of a fine front: remove the coarse front it supersedes and reframe the stud and
 * plaster layers behind it around the new openings.
 *
 * Lot-local coarse cells follow `city_victorian.ts`: u along the frontage (u = 0 downhill), a into
 * the lot from the frontage line, j the absolute world row. The coarse front occupied a = 0..8
 * (stairs, planters, bays, skin); studs stand at a = 9 and the interior plaster skin at a = 10.
 */
import { VoxelMat } from '../shared/v4_protocol';
import type { Opening } from './facade_composition';
import { CELLS_PER_WORLD_VOXEL } from './facade_grid';
import type { VoxelWorld } from './world';

const STUD_DEPTH = 9;
const PLASTER_DEPTH = 10;
/** Side walls and their studs stay untouched. */
const SIDE_WALL_CELLS = 2;
/** Corner cornices and belt courses of the 20 cm house reach this far round an exposed corner. */
const CORNER_RETURN_CELLS = 4;

export interface LotCells {
  frontI: number;
  direction: 1 | -1;
  k0: number;
  width: number;
  /** First floor row and roof slab top, world rows. */
  floorJ: number;
  roofJ: number;
  exposedLow: boolean;
  /** First air row above the lot in column u. */
  groundJ: (u: number) => number;
}

export function removeCoarseFront(world: VoxelWorld, lot: LotCells): void {
  const from = lot.exposedLow ? -CORNER_RETURN_CELLS : 0;
  for (let u = from; u < lot.width; u++)
    for (let a = 0; a < STUD_DEPTH; a++)
      for (let j = lot.groundJ(u); j < lot.roofJ + 20; j++) world.set(lot.frontI + lot.direction * a, j, lot.k0 + u, VoxelMat.Air);
}

export function frameOpenings(world: VoxelWorld, lot: LotCells, openings: readonly Opening[]): void {
  const n = CELLS_PER_WORLD_VOXEL;
  const open = (u: number, j: number): boolean =>
    openings.some((o) => u * n < o.u1 && (u + 1) * n > o.u0 && j * n < o.v1 && (j + 1) * n > o.v0);
  // Cells beside and above an opening carry it: jambs on both sides and a two-row header.
  const jamb = (u: number, j: number): boolean => open(u - 1, j) || open(u + 1, j) || open(u, j - 1) || open(u, j - 2);
  for (let u = SIDE_WALL_CELLS; u < lot.width - SIDE_WALL_CELLS; u++) {
    const i9 = lot.frontI + lot.direction * STUD_DEPTH;
    const i10 = lot.frontI + lot.direction * PLASTER_DEPTH;
    const k = lot.k0 + u;
    // A sill under every ground floor opening closes the slot between the porch and the floor.
    if (open(u, lot.floorJ) && world.get(i9, lot.floorJ - 1, k) === VoxelMat.Air) world.set(i9, lot.floorJ - 1, k, VoxelMat.Sidewalk);
    for (let j = lot.floorJ; j < lot.roofJ - 2; j++) {
      if (open(u, j)) {
        world.set(i9, j, k, VoxelMat.Air);
        world.set(i10, j, k, VoxelMat.Air);
        continue;
      }
      const stud = world.get(i9, j, k);
      // Old window glass and the gaps of old openings become framing again.
      if (stud === VoxelMat.GlassDark || stud === VoxelMat.GlassWarmLit || (stud === VoxelMat.Air && jamb(u, j)))
        world.set(i9, j, k, VoxelMat.WoodStud);
      if (world.get(i10, j, k) === VoxelMat.Air) world.set(i10, j, k, VoxelMat.PlasterCream);
    }
  }
}
