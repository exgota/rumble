/**
 * Shared cell arithmetic and terrain sampling for the San Francisco city generator.
 *
 * Conventions used by every `city_*.ts` module:
 * - Cell (i, j, k) covers world metres [origin + 0.2 * (i, j, k), origin + 0.2 * (i + 1, j + 1, k + 1)).
 * - "Edge" helpers return the index of the cell that starts at a metre coordinate lying on the
 *   0.2 m lattice, so a metre range [a, b) maps to cells [edge(a), edge(b)).
 * - `streetJ[k]` is the first air cell above the roadway surface in row k (the road's top voxel is
 *   `streetJ[k] - 1`). Raised ground (sidewalks, lots, plaza paving) tops out one cell higher.
 */
import { VOXEL_SIZE_M, type Vec3 } from '../shared/v4_protocol';
import { californiaStreetSurfaceY, type VictorianHouseInfo } from './city_layout';
import { hash3 } from './noise';
import { GRID_X, GRID_Y, GRID_Z, WORLD_ORIGIN, type VoxelWorld } from './world';

export const CELLS_PER_METRE = Math.round(1 / VOXEL_SIZE_M);

export const edgeI = (x: number): number => Math.round((x - WORLD_ORIGIN[0]) * CELLS_PER_METRE);
export const edgeJ = (y: number): number => Math.round((y - WORLD_ORIGIN[1]) * CELLS_PER_METRE);
export const edgeK = (z: number): number => Math.round((z - WORLD_ORIGIN[2]) * CELLS_PER_METRE);

export const centreX = (i: number): number => WORLD_ORIGIN[0] + (i + 0.5) * VOXEL_SIZE_M;
export const centreY = (j: number): number => WORLD_ORIGIN[1] + (j + 0.5) * VOXEL_SIZE_M;
export const centreZ = (k: number): number => WORLD_ORIGIN[2] + (k + 0.5) * VOXEL_SIZE_M;

export const lowerX = (i: number): number => WORLD_ORIGIN[0] + i * VOXEL_SIZE_M;
export const lowerY = (j: number): number => WORLD_ORIGIN[1] + j * VOXEL_SIZE_M;
export const lowerZ = (k: number): number => WORLD_ORIGIN[2] + k * VOXEL_SIZE_M;

export const clampInt = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** Quantised street profile (precomputed once per build). */
export class CityTerrain {
  readonly streetJ = new Int32Array(GRID_Z);

  constructor() {
    for (let k = 0; k < GRID_Z; k++) this.streetJ[k] = edgeJ(californiaStreetSurfaceY(centreZ(k)));
  }

  /** First air cell above the roadway in row k. */
  street(k: number): number {
    return this.streetJ[clampInt(k, 0, GRID_Z - 1)];
  }

  /** First air cell above raised ground (sidewalk, lot, plaza) in row k. */
  ground(k: number): number {
    return this.street(k) + 1;
  }

  /** Quantised roadway surface height (metres) at world z. */
  streetY(z: number): number {
    return lowerY(this.street(Math.floor((z - WORLD_ORIGIN[2]) * CELLS_PER_METRE)));
  }

  /** Quantised raised-ground surface height (metres) at world z. */
  groundY(z: number): number {
    return lowerY(this.ground(Math.floor((z - WORLD_ORIGIN[2]) * CELLS_PER_METRE)));
  }
}

/** Mutable state threaded through the generator passes. */
export class CityContext {
  readonly terrain = new CityTerrain();
  readonly houses: VictorianHouseInfo[] = [];
  private idCounter = 1;

  constructor(
    readonly world: VoxelWorld,
    readonly seed: number,
  ) {}

  nextBuildingId(): number {
    return this.idCounter++;
  }

  /** Deterministic per-cell hash in [0, 1) salted by the build seed and a feature salt. */
  hash(i: number, j: number, k: number, salt: number): number {
    return hash3(i, j, k, (this.seed * 7919 + salt) | 0);
  }
}

export const inWorldGrid = (i: number, j: number, k: number): boolean =>
  i >= 0 && j >= 0 && k >= 0 && i < GRID_X && j < GRID_Y && k < GRID_Z;

export const vec3 = (x: number, y: number, z: number): Vec3 => [x, y, z];

/** Round a metre value to millimetres (keeps layout JSON tidy and deterministic). */
export const mm = (v: number): number => Math.round(v * 1000) / 1000;
