/**
 * Fine voxel grid of one house front, addressed in frontage coordinates.
 *
 *   u: cells along the frontage, increasing uphill (+Z); u = 0 is the downhill lot edge.
 *   v: absolute fine rows: 20 cm world row j covers v = 3j .. 3j + 2.
 *   p: projection, cells out toward the street from the face of the 20 cm stud layer. p = 0 touches
 *      it, so the 20 cm plaster skin this front replaces occupied p = 0 .. 2.
 */
import { SF_WORLD_BOUNDS, VOXEL_SIZE_M, type Vec3 } from '../shared/v4_protocol';
import { VoxelVolume } from './sculpt';

export const CELLS_PER_WORLD_VOXEL = 3;
export const FINE_CELL_M = VOXEL_SIZE_M / CELLS_PER_WORLD_VOXEL;

/** Deepest cell of the recessed entrance, behind the stud face. */
export const PROJECTION_MIN = -6;
/** Foot of the entrance stairs, one cell beyond the lot line. */
export const PROJECTION_MAX = 27;
/** Cells from the stud face to the lot line. */
const LOT_LINE_PROJECTION = 26;
/** Outermost layer of the main wall plane. */
export const WALL_FACE = 2;
/** Depth of the 45 degree bay windows beyond the wall face (0.8 m, inside the 3 ft limit). */
export const BAY_PROJECTION = 12;

export class FacadeGrid {
  readonly volume: VoxelVolume;

  constructor(
    readonly uStart: number,
    readonly uEnd: number,
    readonly vStart: number,
    readonly vEnd: number,
    /** +1 when the house extends toward +X from its frontage, -1 toward -X. */
    readonly direction: 1 | -1,
  ) {
    this.volume = new VoxelVolume(PROJECTION_MAX - PROJECTION_MIN + 1, vEnd - vStart, uEnd - uStart, FINE_CELL_M);
  }

  private index(u: number, v: number, p: number): number {
    if (u < this.uStart || u >= this.uEnd || v < this.vStart || v >= this.vEnd || p < PROJECTION_MIN || p > PROJECTION_MAX) return -1;
    const x = this.direction === 1 ? PROJECTION_MAX - p : p - PROJECTION_MIN;
    return x + this.volume.sx * (v - this.vStart + this.volume.sy * (u - this.uStart));
  }

  get(u: number, v: number, p: number): number {
    const index = this.index(u, v, p);
    return index < 0 ? 0 : this.volume.data[index];
  }

  /** Cells outside the volume are ignored. */
  set(u: number, v: number, p: number, material: number): void {
    const index = this.index(u, v, p);
    if (index >= 0) this.volume.data[index] = material;
  }

  /** Fill the half-open box [u0, u1) x [v0, v1) x [p0, p1). */
  fill(u0: number, u1: number, v0: number, v1: number, p0: number, p1: number, material: number): void {
    for (let u = u0; u < u1; u++) for (let v = v0; v < v1; v++) for (let p = p0; p < p1; p++) this.set(u, v, p, material);
  }

  /** Minimum world corner for a lot whose frontage line is at `frontX` and whose u = 0 is at `zMin`. */
  origin(frontX: number, zMin: number): Vec3 {
    const x = this.direction === 1
      ? frontX + (LOT_LINE_PROJECTION - PROJECTION_MAX) * FINE_CELL_M
      : frontX - (LOT_LINE_PROJECTION - PROJECTION_MIN + 1) * FINE_CELL_M;
    return [x, SF_WORLD_BOUNDS.minY + this.vStart * FINE_CELL_M, zMin + this.uStart * FINE_CELL_M];
  }
}
