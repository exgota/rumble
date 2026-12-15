/**
 * San Francisco multi-block slice: shared layout constants, the California St elevation profile,
 * and the metadata contract returned by `buildSanFranciscoVoxelWorld`.
 *
 * Axes: +X across California St (east-west is irrelevant here), +Y up, +Z uphill. The street
 * descends toward -Z: Upper California St canyon (top, z = 80) -> two 18% blocks broken by flat
 * intersections -> lower Financial District block -> Transamerica Plaza -> Embarcadero boulevard
 * -> seawall -> bay (z < -100).
 */
import type { Quat, Vec3, VoxelMat } from '../shared/v4_protocol';

export const CALIFORNIA = {
  /** Nearest cell to the DataSF curb survey at Powell–Stockton (17.65 m total). */
  roadHalfWidthM: 8.8,
  /** Building frontage line |x|. */
  frontageM: 12.4,
  /** Sidewalk curb rise above road surface. */
  curbRiseM: 0.2,
  /** Cable car track centre lines (x). */
  trackCentersX: [-1.7, 1.7] as const,
  /** Rail centre offset from track centre (gauge ~1.0 m centre-to-centre). */
  railOffsetM: 0.54,
  /** Lot frontage (25 ft) and depth. */
  lotFrontageM: 7.6,
  lotDepthM: 14.0,
  alleyWidthM: 4.0,
} as const;

// Parcel edges and the parallel street follow the measured centre street.
// Keep the buildable lot depth, the rear alley and the playable side road intact.
const nearAlley = CALIFORNIA.frontageM + CALIFORNIA.lotDepthM;
const secondRow = nearAlley + CALIFORNIA.alleyWidthM;
const innerFront = secondRow + CALIFORNIA.lotDepthM;
const innerCurb = innerFront + 2;
const outerCurb = innerCurb + 8;
const outerFront = outerCurb + 2;
const farAlley = outerFront + CALIFORNIA.lotDepthM;
export const PARCELS = {
  nearAlley, secondRow, innerFront, innerCurb, outerCurb, outerFront, farAlley,
  outerRow: farAlley + CALIFORNIA.alleyWidthM,
} as const;

/** Z spans (min, max) of each segment, downhill order. */
export const SEGMENTS = {
  blockA: [44, 80] as const, // 18% grade
  intersection1: [32, 44] as const, // flat
  blockB: [-12, 32] as const, // 18% grade
  intersection2: [-24, -12] as const, // flat
  blockC: [-56, -24] as const, // 8% grade, Financial District
  plaza: [-80, -56] as const, // Transamerica Plaza (flat)
  boulevard: [-96, -80] as const, // The Embarcadero
  promenade: [-100, -96] as const,
  seawallZ: -100,
} as const;

export const BAY_WATER_Y = -1.2;
export const PLAZA_Y = 0.4;

/** Continuous street/terrain surface height (world metres) as a function of z. */
export function californiaStreetSurfaceY(z: number): number {
  if (z >= 44) return 10.88 + (Math.min(z, 80) - 44) * 0.18;
  if (z >= 32) return 10.88;
  if (z >= -12) return 2.96 + (z + 12) * 0.18;
  if (z >= -24) return 2.96;
  if (z >= -56) return PLAZA_Y + (z + 56) * 0.08;
  return PLAZA_Y;
}

/** Ground pose: position is the bottom-centre contact point, yaw about +Y (0 = facing +Z). */
export interface GroundPose {
  position: Vec3;
  yawRad: number;
  /** Optional pitch about local +X (follows the street grade for vehicles on the hill). */
  pitchRad?: number;
}

export interface WireSpan {
  a: Vec3;
  b: Vec3;
  sagM: number;
}

export interface CameraAnchor {
  position: Vec3;
  target: Vec3;
  fovDeg: number;
}

export type HouseStyle = 'queen_anne' | 'italianate' | 'stick_eastlake' | 'corner_tower' | 'commercial';

export interface VictorianHouseInfo {
  id: number;
  style: HouseStyle;
  /** Street the facade faces. */
  street: 'california' | 'alley' | 'parallel' | 'cross' | 'plaza';
  /** Lot AABB in world metres (includes porch/stairs, excludes sidewalk). */
  min: Vec3;
  max: Vec3;
  /** Unit outward normal of the main facade. */
  facadeNormal: Vec3;
  /** Exposed side wall at an intersection (normal), if any. */
  exposedSideNormal?: Vec3;
  /** World y of the top surface of each floor slab, ground floor first. */
  floorTopY: number[];
  /** Interior storey height (m). */
  storeyHeightM: number;
  plaster: VoxelMat;
  trim: VoxelMat;
}

export interface SanFranciscoCityLayout {
  seed: number;
  buildMs: number;
  solidVoxelCount: number;
  chunkCount: number;
  houses: VictorianHouseInfo[];
  transamerica: { baseCenter: Vec3; baseSizeM: number; heightM: number };
  /** Static entity placement suggestions for scenes (dynamic hero entities are not voxelised into the world). */
  placements: {
    cybercabsParked: GroundPose[];
    cybercabsDriving: GroundPose[];
    cableCars: GroundPose[];
    dummies: GroundPose[];
  };
  overheadWires: WireSpan[];
  cameraAnchors: {
    upperCaliforniaEstablishing: CameraAnchor;
    plazaWaterfrontWide: CameraAnchor;
    heroShowcase: CameraAnchor;
  };
  /** Open plaza area reserved for the hero showcase lineup (world metres, y = ground). */
  heroShowcaseArea: { center: Vec3; halfExtents: [number, number] };
}

/** Hero asset: a dense local volume plus its pose pivot (local voxel units). */
export interface HeroPivot {
  /** Local voxel-space point mapped to the entity's world position (usually bottom centre). */
  pivot: Vec3;
}

export const IDENTITY_QUAT: Quat = [0, 0, 0, 1];
