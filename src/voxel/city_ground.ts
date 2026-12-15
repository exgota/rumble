/**
 * Ground pass of the San Francisco city generator: terrain slab, California St roadway with
 * flush cable-car rails and cable slots, puddles, recessed-curb sidewalks, alleys, cross streets,
 * parallel streets, plaza paving, the Embarcadero boulevard, promenade and seawall.
 *
 * Every surface follows `californiaStreetSurfaceY(z)` quantised to 0.2 m cells.
 */
import { VoxelMat } from '../shared/v4_protocol';
import { CALIFORNIA, PARCELS, SEGMENTS, californiaStreetSurfaceY } from './city_layout';
import { CityContext, centreX, centreZ, edgeI, edgeK, lowerZ } from './city_grid';
import { fbm3 } from './noise';
import { GRID_X, GRID_Z, WORLD_ORIGIN } from './world';

export const enum SurfaceKind {
  Bay = 0,
  Road = 1,
  Sidewalk = 2,
  Lot = 3,
  Alley = 4,
  Plaza = 5,
  Median = 6,
  Promenade = 7,
}

/** Depth (cells) of each layer below the surface. */
const ASPHALT_CELLS = 4;
// Keep a real bearing course under the asphalt. The old 40 cm layer
// exposed the underside of the map when both rails were cut away.
const ROAD_SUBGRADE_CELLS = 12;
const SIDEWALK_CELLS = ASPHALT_CELLS + ROAD_SUBGRADE_CELLS;
const LOT_SLAB_CELLS = 3;
const PLAZA_SLAB_CELLS = 12;

/** Z extents of the cross-street roadway inside each intersection (local metres from the low edge). */
const CROSS_ROAD_LOCAL_MIN = 2.4;
const CROSS_ROAD_LOCAL_MAX = 9.6;
const MEDIAN_Z_MIN = -89;
const MEDIAN_Z_MAX = -87;
/** Median opening where California St meets the boulevard. */
const MEDIAN_GAP_HALF_M = 9;
/** Cable car rails end at the plaza terminus. */
export const RAIL_TERMINUS_Z = -76;
export const RAIL_GAUGE_HALF_CELLS = Math.round(CALIFORNIA.railOffsetM * 5);

/** Index of the cell that contains world x (cell centres never sit on the lattice). */
const cellContainingX = (x: number): number => Math.floor((x - WORLD_ORIGIN[0]) * 5);

/** Rail, slot and centre-line cell columns (i) across California St. */
export const TRACK_CELLS = CALIFORNIA.trackCentersX.map((x) => cellContainingX(x));
export const RAIL_CELLS = TRACK_CELLS.flatMap((c) => [c - RAIL_GAUGE_HALF_CELLS, c + RAIL_GAUGE_HALF_CELLS]);
const YELLOW_CELLS = [cellContainingX(-0.3), cellContainingX(0.3)];

/** Intersection local coordinate (0..12 m) or -1 when z is not inside a flat intersection. */
export function intersectionLocalZ(z: number): number {
  if (z >= SEGMENTS.intersection1[0] && z < SEGMENTS.intersection1[1]) return z - SEGMENTS.intersection1[0];
  if (z >= SEGMENTS.intersection2[0] && z < SEGMENTS.intersection2[1]) return z - SEGMENTS.intersection2[0];
  return -1;
}

/** Surface classification of a ground column at world (x, z). */
export function classifySurface(x: number, z: number): SurfaceKind {
  const ax = Math.abs(x);
  if (z < SEGMENTS.seawallZ) return SurfaceKind.Bay;
  if (z < SEGMENTS.promenade[1]) return SurfaceKind.Promenade;
  if (z < SEGMENTS.boulevard[1]) return z >= MEDIAN_Z_MIN && z < MEDIAN_Z_MAX && ax >= MEDIAN_GAP_HALF_M ? SurfaceKind.Median : SurfaceKind.Road;
  if (z < SEGMENTS.plaza[1]) return ax < CALIFORNIA.roadHalfWidthM ? SurfaceKind.Road : SurfaceKind.Plaza;
  const zl = intersectionLocalZ(z);
  if (zl >= 0) {
    if (zl >= CROSS_ROAD_LOCAL_MIN && zl < CROSS_ROAD_LOCAL_MAX) return SurfaceKind.Road;
    if (ax < CALIFORNIA.roadHalfWidthM) return SurfaceKind.Road;
    if (ax >= PARCELS.innerCurb && ax < PARCELS.outerCurb) return SurfaceKind.Road;
    if ((ax >= PARCELS.nearAlley && ax < PARCELS.secondRow) || (ax >= PARCELS.farAlley && ax < PARCELS.outerRow)) return SurfaceKind.Alley;
    return SurfaceKind.Sidewalk;
  }
  if (ax < CALIFORNIA.roadHalfWidthM) return SurfaceKind.Road;
  if (ax < CALIFORNIA.frontageM) return SurfaceKind.Sidewalk;
  if (ax < PARCELS.nearAlley) return SurfaceKind.Lot;
  if (ax < PARCELS.secondRow) return SurfaceKind.Alley;
  if (z < SEGMENTS.blockC[1]) return SurfaceKind.Lot; // downtown tower lots
  if (ax < PARCELS.innerFront) return SurfaceKind.Lot;
  if (ax < PARCELS.innerCurb) return SurfaceKind.Sidewalk;
  if (ax < PARCELS.outerCurb) return SurfaceKind.Road;
  if (ax < PARCELS.outerFront) return SurfaceKind.Sidewalk;
  if (ax < PARCELS.farAlley) return SurfaceKind.Lot;
  if (ax < PARCELS.outerRow) return SurfaceKind.Alley;
  return SurfaceKind.Lot;
}

export interface GroundStatistics {
  roadTopCells: number;
  wetTopCells: number;
  californiaRoadTopCells: number;
  californiaWetTopCells: number;
}

export function buildGround(ctx: CityContext): GroundStatistics {
  const { world, terrain, seed } = ctx;
  world.road = {
    first: edgeI(-CALIFORNIA.roadHalfWidthM), end: edgeI(CALIFORNIA.roadHalfWidthM),
    heights: Int32Array.from({ length: GRID_Z + 1 }, (_, k) => Math.round(1000 * californiaStreetSurfaceY(lowerZ(k)))),
    slots: TRACK_CELLS,
  };
  const stats: GroundStatistics = { roadTopCells: 0, wetTopCells: 0, californiaRoadTopCells: 0, californiaWetTopCells: 0 };
  const puddleSeed = (seed * 31 + 11) | 0;
  const seawallFrontK = edgeK(SEGMENTS.seawallZ);
  const seawallBackK = seawallFrontK + 6;
  const plazaBandOriginI = edgeI(0);
  const plazaBandOriginK = edgeK(SEGMENTS.plaza[1]);

  const isRoadLike = (x: number, z: number): boolean => {
    const s = classifySurface(x, z);
    return s === SurfaceKind.Road || s === SurfaceKind.Alley;
  };

  for (let k = 0; k < GRID_Z; k++) {
    const z = centreZ(k);
    if (z < SEGMENTS.seawallZ) continue;
    const s = terrain.street(k);
    const g = s + 1;
    const zl = intersectionLocalZ(z);
    const onCaliforniaRails = z >= RAIL_TERMINUS_Z;
    for (let i = 0; i < GRID_X; i++) {
      const x = centreX(i);
      const ax = Math.abs(x);
      const kind = classifySurface(x, z);
      switch (kind) {
        case SurfaceKind.Road:
        case SurfaceKind.Alley: {
          const asphaltBase = kind === SurfaceKind.Road ? s - ASPHALT_CELLS : s - 3;
          const subBase = asphaltBase - ROAD_SUBGRADE_CELLS;
          for (let j = subBase; j < asphaltBase; j++) world.set(i, j, k, VoxelMat.Sidewalk);
          for (let j = asphaltBase; j < s - 1; j++) world.set(i, j, k, VoxelMat.Asphalt);
          const top = roadTopMaterial(ctx, i, k, x, z, ax, zl, kind, onCaliforniaRails, puddleSeed);
          if (top !== VoxelMat.Air) world.set(i, s - 1, k, top);
          stats.roadTopCells++;
          if (top === VoxelMat.WetAsphalt) stats.wetTopCells++;
          if (ax < CALIFORNIA.roadHalfWidthM && z >= SEGMENTS.plaza[0]) {
            stats.californiaRoadTopCells++;
            if (top === VoxelMat.WetAsphalt) stats.californiaWetTopCells++;
          }
          break;
        }
        case SurfaceKind.Sidewalk: {
          for (let j = g - SIDEWALK_CELLS; j < g - 1; j++) world.set(i, j, k, VoxelMat.Sidewalk);
          const curb =
            isRoadLike(x + 0.2, z) || isRoadLike(x - 0.2, z) || isRoadLike(x, z + 0.2) || isRoadLike(x, z - 0.2);
          const h = ctx.hash(i, 7, k, 101);
          let top: VoxelMat = VoxelMat.Sidewalk;
          if (curb) top = h < 0.72 ? VoxelMat.TransamericaStone : VoxelMat.Sidewalk;
          else if (h < 0.012) top = VoxelMat.TransamericaStone;
          // Broken paver joints every 1.2 m keep the sidewalk from reading as one flat slab.
          else if (k % 6 === 0 && h < 0.16) top = VoxelMat.TransamericaStone;
          world.set(i, g - 1, k, top);
          break;
        }
        case SurfaceKind.Lot: {
          for (let j = g - LOT_SLAB_CELLS; j < g; j++) world.set(i, j, k, VoxelMat.Sidewalk);
          break;
        }
        case SurfaceKind.Plaza: {
          for (let j = g - PLAZA_SLAB_CELLS; j < g - 1; j++) world.set(i, j, k, VoxelMat.Sidewalk);
          const bi = (((i - plazaBandOriginI) % 20) + 20) % 20;
          const bk = (((k - plazaBandOriginK) % 20) + 20) % 20;
          const curb = isRoadLike(x + 0.2, z) || isRoadLike(x - 0.2, z) || isRoadLike(x, z + 0.2) || isRoadLike(x, z - 0.2);
          const band = bi === 0 || bk === 0 || curb;
          const h = ctx.hash(i, 9, k, 103);
          world.set(i, g - 1, k, band || h < 0.012 ? VoxelMat.TransamericaStone : VoxelMat.Sidewalk);
          break;
        }
        case SurfaceKind.Median: {
          for (let j = s - ASPHALT_CELLS - ROAD_SUBGRADE_CELLS; j < g - 1; j++) world.set(i, j, k, VoxelMat.Sidewalk);
          const edge = z < MEDIAN_Z_MIN + 0.4 || z >= MEDIAN_Z_MAX - 0.4;
          const h = ctx.hash(i, 11, k, 105);
          world.set(i, g - 1, k, edge ? VoxelMat.TransamericaStone : h < 0.35 ? VoxelMat.FoliageDeep : VoxelMat.FoliageOlive);
          break;
        }
        case SurfaceKind.Promenade: {
          const seawall = k >= seawallFrontK && k < seawallBackK;
          const base = seawall ? 0 : g - PLAZA_SLAB_CELLS;
          for (let j = base; j < g - 1; j++) {
            let m: VoxelMat = VoxelMat.Sidewalk;
            if (seawall && k === seawallFrontK) {
              // Dressed stone face with darker mortar courses every 0.8 m and staggered joints.
              const course = Math.floor(j / 4);
              const joint = (i + (course & 1) * 4) % 8 === 0;
              m = j % 4 === 0 || joint ? VoxelMat.Sidewalk : VoxelMat.TransamericaStone;
            }
            world.set(i, j, k, m);
          }
          const band = Math.floor((z - SEGMENTS.seawallZ) / 1.0) % 2 === 0;
          const h = ctx.hash(i, 13, k, 107);
          let top: VoxelMat = band ? VoxelMat.Sidewalk : h < 0.5 ? VoxelMat.TransamericaStone : VoxelMat.Sidewalk;
          if (seawall && k < seawallFrontK + 2) top = VoxelMat.TransamericaStone; // coping
          world.set(i, g - 1, k, top);
          break;
        }
        default:
          break;
      }
    }
  }
  return stats;
}

function roadTopMaterial(
  ctx: CityContext,
  i: number,
  k: number,
  x: number,
  z: number,
  ax: number,
  zl: number,
  kind: SurfaceKind,
  onCaliforniaRails: boolean,
  puddleSeed: number,
): VoxelMat {
  const california = ax < CALIFORNIA.roadHalfWidthM && z >= SEGMENTS.plaza[0];
  if (california && onCaliforniaRails) {
    if (RAIL_CELLS.includes(i)) return VoxelMat.SteelRail;
    if (TRACK_CELLS.includes(i)) return VoxelMat.Air; // one-voxel-deep cable slot
  }
  if (california && zl >= 0) {
    // Continental crosswalk bars across California St on both sides of each intersection.
    const crossing = (zl >= 0.4 && zl < 2.2) || (zl >= 9.8 && zl < 11.6);
    if (crossing && Math.floor((x + CALIFORNIA.roadHalfWidthM) / 0.6) % 2 === 0) return VoxelMat.Sidewalk;
  }
  if (!california && zl >= 0 && ax >= CALIFORNIA.roadHalfWidthM + 0.4 && ax < CALIFORNIA.frontageM - 0.4) {
    // Crosswalk across each cross street, continuing the California St sidewalks.
    if (Math.floor(zl / 0.6) % 2 === 0) return VoxelMat.Sidewalk;
  }
  if (california && zl < 0 && z >= RAIL_TERMINUS_Z && YELLOW_CELLS.includes(i)) return VoxelMat.LaneYellow;
  if (kind === SurfaceKind.Road && z >= SEGMENTS.boulevard[0] && z < SEGMENTS.boulevard[1]) {
    // Boulevard: double centre line beside the planted median is implied by the median itself;
    // dashed lane lines every 3.4 m from the median.
    const dz = Math.abs(z + 88);
    if ((Math.abs(dz - 4.4) < 0.1 || Math.abs(dz - 7.8) < 0.1) && Math.floor(x / 1.2) % 3 === 0) return VoxelMat.Sidewalk;
  }
  // Puddle mask: fractal noise, biased toward the gutters and around the rails.
  let bias = 0;
  if (california) {
    if (ax > 5.6) bias += 0.12;
    const trackDist = Math.min(Math.abs(x - CALIFORNIA.trackCentersX[0]), Math.abs(x - CALIFORNIA.trackCentersX[1]));
    if (trackDist < 0.9) bias += 0.09;
  } else if (kind === SurfaceKind.Alley) {
    bias += 0.04;
  }
  const n = fbm3(x * 0.3, 0.37, z * 0.3, 3, puddleSeed) + (ctx.hash(i, 3, k, 109) - 0.5) * 0.05 + bias;
  if (n > 0.615) return VoxelMat.WetAsphalt;
  // Alleys: clustered concrete repair patches rather than per-cell speckle.
  if (kind === SurfaceKind.Alley && fbm3(x * 0.45, 2.1, z * 0.45, 2, puddleSeed + 7) > 0.7) return VoxelMat.Sidewalk;
  return VoxelMat.Asphalt;
}
