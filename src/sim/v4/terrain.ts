/**
 * Multi-block San Francisco elevation and layout for Rumble v4.
 *
 * California Street runs along Z. The crest is at +Z, the street falls 18% through the
 * tight upper Painted Ladies canyon (block A), flattens at the Stockton cross street,
 * falls 18% again through block B, flattens at Grant Avenue, eases down past the brick
 * commercial block into the wide Transamerica Plaza, and ends at the Embarcadero
 * promenade where a seawall drops into the bay (Z < -98).
 *
 * Yaw 0 faces -Z, so "downhill" is the default facing for the crest spawn.
 * Everything is pure and deterministic. The only seed-dependent parts are facade
 * palettes and story counts; the street geometry is identical for every seed.
 */
import { SF_WORLD_BOUNDS, VOXEL_SIZE_M, VoxelMat, type Vec3 } from '../../shared/v4_protocol.ts';
import { DeterministicRandom } from './deterministic_random.ts';

/** (z, elevation) control points of the California Street profile, ascending in z. */
const STREET_PROFILE: readonly (readonly [number, number])[] = [
  [-98, 2.6], // Embarcadero seawall edge
  [-88, 2.6], // promenade (flat)
  [-50, 3.17], // Transamerica Plaza, 1.5%
  [-26, 5.57], // commercial descent, 10%
  [-16, 5.77], // Grant Avenue intersection, 2%
  [20, 12.25], // block B, 18%
  [30, 12.45], // Stockton Street intersection, 2%
  [66, 18.93], // block A, 18%
  [80, 19.21], // crest, 2%
];

/**
 * The ground, bay and cable-car track of one city. The procedural slice below is the default; a
 * city with its own voxel geometry installs its own profile before the simulation is built.
 */
export interface TerrainProfile {
  constrainStreet?(position: Vec3, velocity: Vec3, radius: number): void;
  /** Pristine ground surface (meters), bay floor beyond the seawall. */
  elevationAt(x: number, z: number): number;
  /** dY/dZ of that surface. */
  gradeAt(x: number, z: number): number;
  crossGradeAt?(x: number, z: number): number;
  waterAt?(x: number, z: number): boolean;
  railAt?(x: number, z: number): RailTrackHit | null;
  seawallZ: number;
  waterSurfaceY: number;
  seabedY: number;
  promenadeY: number;
  trackCentersX: readonly number[];
  trackGaugeM: number;
  trackMinZ: number;
  trackMaxZ: number;
}

function profileSegment(z: number) {
  for (let index = 1; index < STREET_PROFILE.length; index++) {
    if (z <= STREET_PROFILE[index][0]) return index;
  }
  return STREET_PROFILE.length - 1;
}

const PROCEDURAL_TERRAIN: TerrainProfile = {
  elevationAt(_x, z) {
    if (z < this.seawallZ) return this.seabedY;
    if (z >= STREET_PROFILE[STREET_PROFILE.length - 1][0]) return STREET_PROFILE[STREET_PROFILE.length - 1][1];
    const index = profileSegment(z);
    const [z0, y0] = STREET_PROFILE[index - 1];
    const [z1, y1] = STREET_PROFILE[index];
    return y0 + ((y1 - y0) * (z - z0)) / (z1 - z0);
  },
  gradeAt(_x, z) {
    if (z < this.seawallZ || z >= STREET_PROFILE[STREET_PROFILE.length - 1][0]) return 0;
    const index = profileSegment(z);
    const [z0, y0] = STREET_PROFILE[index - 1];
    const [z1, y1] = STREET_PROFILE[index];
    return (y1 - y0) / (z1 - z0);
  },
  seawallZ: -98,
  waterSurfaceY: 0,
  seabedY: -3.6,
  promenadeY: 2.6,
  /** Track centers. The uphill car uses -X, the downhill car +X (right-hand running). */
  trackCentersX: [-1.8, 1.8],
  /** 3 ft 6 in historic California Street gauge (see cybercab_sf_measurements.md; SFMTA lists 39 in). */
  trackGaugeM: 1.0668,
  trackMinZ: -86,
  trackMaxZ: 76,
};

export const CALIFORNIA_STREET_GRADE = 0.18;
export const ROADWAY_HALF_WIDTH_M = 8.4;
export const SIDEWALK_OUTER_HALF_WIDTH_M = 11.6;
export const RAIL_HEAD_HALF_WIDTH_M = 0.1;
export const RAIL_SEGMENT_LENGTH_M = 1;
export const RAIL_LINE_COUNT = 4;
export const TRAFFIC_LANE_OFFSET_X = 5;

// Live bindings: `installTerrainProfile` reassigns these for the city being simulated.
let terrain = PROCEDURAL_TERRAIN;
export let BAY_SEAWALL_Z = terrain.seawallZ;
export let BAY_WATER_SURFACE_Y = terrain.waterSurfaceY;
export let BAY_SEABED_Y = terrain.seabedY;
export let PROMENADE_ELEVATION_Y = terrain.promenadeY;
export let CABLE_CAR_TRACK_CENTERS_X: readonly number[] = terrain.trackCentersX;
export let CABLE_CAR_TRACK_GAUGE_M = terrain.trackGaugeM;
export let TRACK_MIN_Z = terrain.trackMinZ;
export let TRACK_MAX_Z = terrain.trackMaxZ;
export let RAIL_SEGMENTS_PER_RAIL = 0;
/** Rail centerlines: [track 0 west rail, track 0 east rail, track 1 west rail, track 1 east rail]. */
export let RAIL_LINES_X: readonly number[] = [];

/**
 * Select the ground for the next simulation; with no argument, the procedural slice. The profile is
 * module state, so only one city can be simulated at a time in a page or process.
 */
export function installTerrainProfile(profile: TerrainProfile = PROCEDURAL_TERRAIN) {
  terrain = profile;
  BAY_SEAWALL_Z = profile.seawallZ;
  BAY_WATER_SURFACE_Y = profile.waterSurfaceY;
  BAY_SEABED_Y = profile.seabedY;
  PROMENADE_ELEVATION_Y = profile.promenadeY;
  CABLE_CAR_TRACK_CENTERS_X = profile.trackCentersX;
  CABLE_CAR_TRACK_GAUGE_M = profile.trackGaugeM;
  TRACK_MIN_Z = profile.trackMinZ;
  TRACK_MAX_Z = profile.trackMaxZ;
  RAIL_SEGMENTS_PER_RAIL = Math.ceil((TRACK_MAX_Z - TRACK_MIN_Z) / RAIL_SEGMENT_LENGTH_M);
  RAIL_LINES_X = CABLE_CAR_TRACK_CENTERS_X.flatMap((center) => [center - CABLE_CAR_TRACK_GAUGE_M / 2, center + CABLE_CAR_TRACK_GAUGE_M / 2]);
}
installTerrainProfile();

export type CityDistrict =
  | 'crest'
  | 'canyon_upper'
  | 'stockton_crossing'
  | 'canyon_lower'
  | 'grant_crossing'
  | 'commercial'
  | 'transamerica_plaza'
  | 'embarcadero'
  | 'bay';

export function districtAt(z: number): CityDistrict {
  if (z < BAY_SEAWALL_Z) return 'bay';
  if (z < -88) return 'embarcadero';
  if (z < -50) return 'transamerica_plaza';
  if (z < -26) return 'commercial';
  if (z < -16) return 'grant_crossing';
  if (z < 20) return 'canyon_lower';
  if (z < 30) return 'stockton_crossing';
  if (z < 66) return 'canyon_upper';
  return 'crest';
}

/** Pristine street elevation (meters). Bay floor beyond the seawall. Deterministic and seed-independent. */
export function streetElevationAt(x: number, z: number): number {
  return terrain.elevationAt(x, z);
}

export interface StreetSlope {
  /** Partial derivatives of elevation. Both horizontal axes may slope. */
  dYdX: number;
  dYdZ: number;
  gradePercent: number;
  /** Unit surface normal. */
  normal: Vec3;
  /** Horizontal unit vector pointing downhill (zero on flat ground). */
  downhill: Vec3;
}

/** Pristine slope of the street surface at (x, z). */
export function streetSlopeAt(x: number, z: number): StreetSlope {
  const dYdZ = terrain.gradeAt(x, z);
  const dYdX = terrain.crossGradeAt?.(x, z) ?? 0;
  const grade = Math.hypot(dYdX, dYdZ);
  const inverse = 1 / Math.sqrt(1 + grade * grade);
  return {
    dYdX,
    dYdZ,
    gradePercent: grade * 100,
    normal: [dYdX ? -dYdX * inverse : 0, inverse, -dYdZ * inverse],
    downhill: grade > 1e-6 ? [dYdX ? -dYdX / grade : 0, 0, -dYdZ / grade] : [0, 0, 0],
  };
}

export interface RailTrackHit {
  trackIndex: number;
  railIndex: number;
  segmentIndex: number;
}

/** Which rail head (if any) lies under (x, z). */
export function railTrackAt(x: number, z: number): RailTrackHit | null {
  if (terrain.railAt) return terrain.railAt(x, z);
  if (z < TRACK_MIN_Z || z >= TRACK_MAX_Z) return null;
  for (let railIndex = 0; railIndex < RAIL_LINES_X.length; railIndex++) {
    if (Math.abs(x - RAIL_LINES_X[railIndex]) <= RAIL_HEAD_HALF_WIDTH_M) {
      return {
        trackIndex: railIndex >> 1,
        railIndex,
        segmentIndex: Math.floor((z - TRACK_MIN_Z) / RAIL_SEGMENT_LENGTH_M),
      };
    }
  }
  return null;
}

/** True when (x, z) lies on one of the four steel rail heads of the twin California Street tracks. */
export function isOnRailTrack(x: number, z: number): boolean {
  return railTrackAt(x, z) !== null;
}

/** True over open bay water beyond the Embarcadero seawall. */
export function isBayWater(x: number, z: number): boolean {
  if (terrain.waterAt) return terrain.waterAt(x, z);
  return z < BAY_SEAWALL_Z && z >= SF_WORLD_BOUNDS.minZ && x >= SF_WORLD_BOUNDS.minX && x <= SF_WORLD_BOUNDS.maxX;
}

export function isInsideWorld(x: number, y: number, z: number) {
  return (
    x >= SF_WORLD_BOUNDS.minX &&
    x <= SF_WORLD_BOUNDS.maxX &&
    y >= SF_WORLD_BOUNDS.minY &&
    y <= SF_WORLD_BOUNDS.maxY &&
    z >= SF_WORLD_BOUNDS.minZ &&
    z <= SF_WORLD_BOUNDS.maxZ
  );
}

/** Surface material of the ground layer, for voxel renderers. */
export function groundMaterialAt(x: number, z: number): VoxelMat {
  if (z < BAY_SEAWALL_Z) return VoxelMat.WaterBay;
  if (z < -50) return VoxelMat.Sidewalk; // plaza and promenade paving
  const ax = Math.abs(x);
  if (isOnRailTrack(x, z)) return VoxelMat.SteelRail;
  if (z >= TRACK_MIN_Z && z < TRACK_MAX_Z && ax >= 3.3 && ax < 3.5) return VoxelMat.LaneYellow;
  if (ax < 3.0 && z >= TRACK_MIN_Z && z < TRACK_MAX_Z) return VoxelMat.WetAsphalt;
  if (ax < ROADWAY_HALF_WIDTH_M) return VoxelMat.Asphalt;
  if (ax < SIDEWALK_OUTER_HALF_WIDTH_M) return VoxelMat.Sidewalk;
  const crossing = (z >= 20 && z < 30) || (z >= -26 && z < -16);
  if (crossing) return VoxelMat.Asphalt;
  return VoxelMat.Sidewalk;
}

export type BuildingKind = 'victorian_gable' | 'victorian_flat' | 'commercial_brick' | 'transamerica_pyramid' | 'pier_shed' | 'retaining_wall' | 'planter';

/** Which world direction the street-facing facade points. */
export type FacadeDirection = 'pos_x' | 'neg_x' | 'pos_z' | 'neg_z';

export interface BuildingFootprint {
  id: number;
  kind: BuildingKind;
  label: string;
  district: CityDistrict;
  /** Footprint in meters. Every bound is a multiple of the 0.2 m voxel size. */
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  /** Ground-floor level. Below it a foundation (or pier piles) runs down to footingY. */
  baseY: number;
  footingY: number;
  stories: number;
  storyHeightM: number;
  roofHeightM: number;
  facing: FacadeDirection;
  facadeMaterial: VoxelMat;
  trimMaterial: VoxelMat;
  roofMaterial: VoxelMat;
}

export interface StreetRegion {
  name: string;
  kind: 'main_street' | 'cross_street' | 'alley' | 'outer_lane' | 'plaza' | 'promenade' | 'passage';
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface TrafficRoute {
  id: number;
  name: string;
  /** Closed loop of lane-center waypoints (x, z). Vehicles follow it continuously. */
  points: readonly (readonly [number, number])[];
}

export interface SpawnPoint {
  position: Vec3;
  yaw: number;
}

export interface CityLayout {
  seed: number;
  buildings: BuildingFootprint[];
  streets: StreetRegion[];
  trafficRoutes: TrafficRoute[];
  cableRoute?: TrafficRoute;
  transitElevationAt?(x: number, z: number): number;
  cableStart?: number;
  cabStarts?: number[];
  /** Team spawns: index 0 = crest team, index 1 = plaza team. */
  teamSpawns: [SpawnPoint[], SpawnPoint[]];
  soloSpawn: SpawnPoint;
  dummySpawns: Vec3[];
  /** Authored curbside spaces, separate from the circulating fleet. */
  parkedCabs?: SpawnPoint[];
  /** Fly-through keyframes for the live start overlay: [time s, camera position, look target]. */
  flythroughKeys: [number, Vec3, Vec3][];
}

const snap = (value: number) => Math.round(value / VOXEL_SIZE_M) * VOXEL_SIZE_M;
const snapDown = (value: number) => Math.floor(value / VOXEL_SIZE_M + 1e-6) * VOXEL_SIZE_M;
const snapUp = (value: number) => Math.ceil(value / VOXEL_SIZE_M - 1e-6) * VOXEL_SIZE_M;

const PLASTER_PALETTE: readonly VoxelMat[] = [
  VoxelMat.PlasterMint,
  VoxelMat.PlasterTerracotta,
  VoxelMat.PlasterOchre,
  VoxelMat.PlasterCream,
  VoxelMat.PlasterSlate,
  VoxelMat.PlasterCoral,
];

function elevationRange(minZ: number, maxZ: number) {
  let low = Infinity,
    high = -Infinity;
  for (let step = 0; step <= 16; step++) {
    const y = streetElevationAt(0, minZ + ((maxZ - minZ) * step) / 16);
    low = Math.min(low, y);
    high = Math.max(high, y);
  }
  return { low, high };
}

function uTurn(centerX: number, centerZ: number, radius: number, startAngle: number, endAngle: number) {
  const points: [number, number][] = [];
  for (let step = 1; step < 8; step++) {
    const angle = startAngle + ((endAngle - startAngle) * step) / 8;
    points.push([centerX + Math.cos(angle) * radius, centerZ + Math.sin(angle) * radius]);
  }
  return points;
}

function crossStreetRoute(id: number, name: string, centerZ: number): TrafficRoute {
  const half = 2.5;
  // Facing +X the right-hand side is +Z; facing -X it is -Z.
  return {
    id,
    name,
    points: [
      [-44, centerZ + half],
      [44, centerZ + half],
      ...uTurn(44, centerZ, half, Math.PI / 2, -Math.PI / 2),
      [44, centerZ - half],
      [-44, centerZ - half],
      ...uTurn(-44, centerZ, half, -Math.PI / 2, -Math.PI * 1.5),
    ],
  };
}

/** Deterministic city layout for a seed. Geometry is fixed; palettes and story counts vary. */
export function createCityLayout(seed: number): CityLayout {
  const random = new DeterministicRandom(seed ^ 0x5f0c17);
  const buildings: BuildingFootprint[] = [];
  const add = (building: Omit<BuildingFootprint, 'id' | 'baseY' | 'footingY' | 'district'> & { baseY?: number; footingY?: number }) => {
    const range = elevationRange(building.minZ, building.maxZ);
    buildings.push({
      ...building,
      id: buildings.length,
      district: districtAt((building.minZ + building.maxZ) / 2),
      minX: snap(building.minX),
      maxX: snap(building.maxX),
      minZ: snap(building.minZ),
      maxZ: snap(building.maxZ),
      baseY: building.baseY ?? snapUp(range.high + 0.2),
      footingY: building.footingY ?? snapDown(range.low - 0.4),
    });
  };

  // Painted Ladies canyon: two rows per side with a back alley between, mid-block passages.
  const blockLots: [string, number, number][] = [
    ['A', 58.4, 66],
    ['A', 50.8, 58.4],
    ['A', 37.6, 45.2],
    ['A', 30, 37.6],
    ['B', 12.4, 20],
    ['B', 4.8, 12.4],
    ['B', -8.4, -0.8],
    ['B', -16, -8.4],
    ['K', 70.4, 78],
  ];
  let lotNumber = 0;
  for (const [block, minZ, maxZ] of blockLots) {
    for (const side of [-1, 1] as const) {
      lotNumber++;
      const facing: FacadeDirection = side > 0 ? 'neg_x' : 'pos_x';
      const front = side * SIDEWALK_OUTER_HALF_WIDTH_M,
        back = side * 25.6;
      add({
        kind: 'victorian_gable',
        label: `Painted Lady ${block}${lotNumber}`,
        minX: Math.min(front, back),
        maxX: Math.max(front, back),
        minZ,
        maxZ,
        stories: 3,
        storyHeightM: 3.4,
        roofHeightM: 3.8,
        facing,
        facadeMaterial: PLASTER_PALETTE[random.integer(PLASTER_PALETTE.length)],
        trimMaterial: VoxelMat.WoodTrim,
        roofMaterial: VoxelMat.RoofSlate,
      });
      if (block === 'K') continue;
      // Second row across the back alley, flat roofs for rooftop grapple lanes.
      const rowFront = side * 44.4,
        rowBack = side * 30.4;
      add({
        kind: 'victorian_flat',
        label: `Alley Row ${block}${lotNumber}`,
        minX: Math.min(rowFront, rowBack),
        maxX: Math.max(rowFront, rowBack),
        minZ,
        maxZ,
        stories: random.next() < 0.5 ? 3 : 4,
        storyHeightM: 3.4,
        roofHeightM: 0.8,
        facing: side > 0 ? 'pos_x' : 'neg_x',
        facadeMaterial: random.next() < 0.4 ? VoxelMat.BrickWarm : PLASTER_PALETTE[random.integer(PLASTER_PALETTE.length)],
        trimMaterial: VoxelMat.WoodTrim,
        roofMaterial: VoxelMat.RoofSlate,
      });
    }
  }

  // Lower commercial block: brick storefronts.
  for (const [minZ, maxZ] of [
    [-34, -26],
    [-42, -34],
    [-50, -42],
  ] as const) {
    for (const side of [-1, 1] as const) {
      const front = side * SIDEWALK_OUTER_HALF_WIDTH_M,
        back = side * 27.6;
      add({
        kind: 'commercial_brick',
        label: `Brick Exchange ${side > 0 ? 'E' : 'W'}${-minZ}`,
        minX: Math.min(front, back),
        maxX: Math.max(front, back),
        minZ,
        maxZ,
        stories: random.next() < 0.5 ? 2 : 3,
        storyHeightM: 4.0,
        roofHeightM: 0.8,
        facing: side > 0 ? 'neg_x' : 'pos_x',
        facadeMaterial: random.next() < 0.5 ? VoxelMat.BrickRed : VoxelMat.BrickWarm,
        trimMaterial: VoxelMat.WoodTrim,
        roofMaterial: VoxelMat.RoofSlate,
      });
    }
  }

  // Transamerica Pyramid: tapered tiers over the plaza (scaled to the slice: 18 m base, 84 m tall).
  add({
    kind: 'transamerica_pyramid',
    label: 'Transamerica Pyramid',
    minX: -40,
    maxX: -22,
    minZ: -80,
    maxZ: -62,
    stories: 12,
    storyHeightM: 7,
    roofHeightM: 0,
    facing: 'pos_x',
    facadeMaterial: VoxelMat.TransamericaStone,
    trimMaterial: VoxelMat.TransamericaGlass,
    roofMaterial: VoxelMat.TransamericaStone,
  });

  // Embarcadero pier shed on wooden piles over the bay.
  add({
    kind: 'pier_shed',
    label: 'Embarcadero Pier Shed',
    minX: 16,
    maxX: 34,
    minZ: -110,
    maxZ: -98,
    baseY: PROMENADE_ELEVATION_Y,
    footingY: BAY_SEABED_Y,
    stories: 1,
    storyHeightM: 4.6,
    roofHeightM: 0.8,
    facing: 'pos_z',
    facadeMaterial: VoxelMat.WoodPlank,
    trimMaterial: VoxelMat.WoodTrim,
    roofMaterial: VoxelMat.RoofSlate,
  });

  // Plaza planters: low cover.
  for (const [minX, maxX, minZ, maxZ] of [
    [6, 12, -60, -58.4],
    [-12, -6, -70, -68.4],
    [8, 9.6, -80, -74],
    [-4, 4, -84.4, -83],
  ] as const) {
    add({
      kind: 'planter',
      label: 'Plaza Planter',
      minX,
      maxX,
      minZ,
      maxZ,
      stories: 1,
      storyHeightM: 1.2,
      roofHeightM: 0,
      facing: 'pos_z',
      facadeMaterial: VoxelMat.Sidewalk,
      trimMaterial: VoxelMat.FoliageOlive,
      roofMaterial: VoxelMat.FoliageDeep,
    });
  }

  // Retaining walls closing the slice: both flanks and the crest.
  for (const side of [-1, 1] as const) {
    add({
      kind: 'retaining_wall',
      label: 'Hillside Retaining Wall',
      minX: side > 0 ? 50 : -51.2,
      maxX: side > 0 ? 51.2 : -50,
      minZ: -88,
      maxZ: 80,
      stories: 1,
      storyHeightM: 14,
      roofHeightM: 0,
      facing: side > 0 ? 'neg_x' : 'pos_x',
      facadeMaterial: VoxelMat.BrickWarm,
      trimMaterial: VoxelMat.BrickRed,
      roofMaterial: VoxelMat.FoliageDeep,
    });
  }
  add({
    kind: 'retaining_wall',
    label: 'Crest Retaining Wall',
    minX: -50,
    maxX: 50,
    minZ: 78.8,
    maxZ: 80,
    stories: 1,
    storyHeightM: 10,
    roofHeightM: 0,
    facing: 'neg_z',
    facadeMaterial: VoxelMat.BrickWarm,
    trimMaterial: VoxelMat.BrickRed,
    roofMaterial: VoxelMat.FoliageDeep,
  });

  const streets: StreetRegion[] = [
    { name: 'California Street', kind: 'main_street', minX: -11.6, maxX: 11.6, minZ: -50, maxZ: 78.8 },
    { name: 'Stockton Street', kind: 'cross_street', minX: -50, maxX: 50, minZ: 20, maxZ: 30 },
    { name: 'Grant Avenue', kind: 'cross_street', minX: -50, maxX: 50, minZ: -26, maxZ: -16 },
    { name: 'West Back Alley', kind: 'alley', minX: -30.4, maxX: -25.6, minZ: -16, maxZ: 78.8 },
    { name: 'East Back Alley', kind: 'alley', minX: 25.6, maxX: 30.4, minZ: -16, maxZ: 78.8 },
    { name: 'West Outer Lane', kind: 'outer_lane', minX: -50, maxX: -44.4, minZ: -50, maxZ: 78.8 },
    { name: 'East Outer Lane', kind: 'outer_lane', minX: 44.4, maxX: 50, minZ: -50, maxZ: 78.8 },
    { name: 'Block A Passage', kind: 'passage', minX: -50, maxX: 50, minZ: 45.2, maxZ: 50.8 },
    { name: 'Block B Passage', kind: 'passage', minX: -50, maxX: 50, minZ: -0.8, maxZ: 4.8 },
    { name: 'Transamerica Plaza', kind: 'plaza', minX: -50, maxX: 50, minZ: -88, maxZ: -50 },
    { name: 'Embarcadero Promenade', kind: 'promenade', minX: -96, maxX: 96, minZ: -98, maxZ: -88 },
  ];

  const californiaLoop: TrafficRoute = {
    id: 0,
    name: 'California Street loop',
    points: [
      // Downhill (-Z) in the +X lane, U-turn on the plaza, uphill (+Z) in the -X lane, U-turn at the crest.
      [TRAFFIC_LANE_OFFSET_X, 74],
      [TRAFFIC_LANE_OFFSET_X, -82],
      ...uTurn(0, -82, TRAFFIC_LANE_OFFSET_X, 0, -Math.PI),
      [-TRAFFIC_LANE_OFFSET_X, -82],
      [-TRAFFIC_LANE_OFFSET_X, 74],
      ...uTurn(0, 74, TRAFFIC_LANE_OFFSET_X, Math.PI, 0),
    ],
  };
  const trafficRoutes = [californiaLoop, crossStreetRoute(1, 'Stockton Street loop', 25), crossStreetRoute(2, 'Grant Avenue loop', -21)];

  const crestY = streetElevationAt(0, 72);
  const plazaY = streetElevationAt(0, -76);
  return {
    seed,
    buildings,
    streets,
    trafficRoutes,
    teamSpawns: [
      [
        { position: [-3.4, crestY, 72], yaw: 0 },
        { position: [3.4, crestY, 72], yaw: 0 },
      ],
      [
        { position: [-3.4, plazaY, -76], yaw: Math.PI },
        { position: [3.4, plazaY, -76], yaw: Math.PI },
      ],
    ],
    soloSpawn: { position: [-6.4, crestY, 70], yaw: 0 },
    dummySpawns: [
      [-9.6, streetElevationAt(0, 42), 42],
      [9.8, streetElevationAt(0, 8), 8],
      [6.5, streetElevationAt(0, -36), -36],
      [4, streetElevationAt(0, -66), -66],
      [-9, streetElevationAt(0, -72), -72],
      [12, PROMENADE_ELEVATION_Y, -93],
    ],
    flythroughKeys: [
      [0, [0, crestY + 9, 79], [0, 12, 30]],
      [6, [-4, 17, 38], [3, 9, 5]],
      [12, [5, 12, 4], [-2, 6, -40]],
      [18, [-14, 22, -42], [-31, 40, -71]],
      [24, [8, 9, -90], [24, 4, -104]],
      [30, [0, crestY + 9, 79], [0, 12, 30]],
    ],
  };
}

/** Camera pose on the looping California Street fly-through behind the start overlay. */
export function flythroughCameraAt(layout: CityLayout, timeSec: number): { position: Vec3; target: Vec3 } {
  const keys = layout.flythroughKeys;
  const period = keys[keys.length - 1][0];
  const t = ((timeSec % period) + period) % period;
  let index = 1;
  while (index < keys.length - 1 && keys[index][0] < t) index++;
  const [t0, p0, l0] = keys[index - 1];
  const [t1, p1, l1] = keys[index];
  const f = (t - t0) / Math.max(1e-6, t1 - t0);
  const e = f * f * (3 - 2 * f);
  return {
    position: [p0[0] + (p1[0] - p0[0]) * e, p0[1] + (p1[1] - p0[1]) * e, p0[2] + (p1[2] - p0[2]) * e],
    target: [l0[0] + (l1[0] - l0[0]) * e, l0[1] + (l1[1] - l0[1]) * e, l0[2] + (l1[2] - l0[2]) * e],
  };
}
