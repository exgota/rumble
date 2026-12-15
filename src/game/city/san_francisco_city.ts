/**
 * The renderer's San Francisco slice as a simulation city: its street and bay profile, spawns,
 * traffic loops and the shared voxel store.
 */
import { VOXEL_SIZE_M, VoxelMat, type Vec3, type VoxelCarveOp } from '../../shared/v4_protocol.ts';
import type { CityDefinition } from '../../sim/v4/simulation.ts';
import type { CityLayout, SpawnPoint, TerrainProfile, TrafficRoute } from '../../sim/v4/terrain.ts';
import {
  CraterField,
  GRID_DIM_X,
  GRID_DIM_Y,
  GRID_DIM_Z,
  VoxelField,
  chunkKeyOf,
  type StructuralMemberDef,
} from '../../sim/v4/voxel_field.ts';
import { RAIL_GAUGE_HALF_CELLS, RAIL_TERMINUS_Z, SurfaceKind, classifySurface } from '../../voxel/city_ground.ts';
import { BAY_WATER_Y, CALIFORNIA, SEGMENTS, californiaStreetSurfaceY, type SanFranciscoCityLayout } from '../../voxel/city_layout.ts';
import type { VoxelWorld } from '../../voxel/world.ts';
import { SanFranciscoStructures } from './san_francisco_structures.ts';
import { SharedVoxelStore } from './shared_voxel_store.ts';

const SEABED_Y = -3.6;
const CREST_Z = SEGMENTS.blockA[1];

export const SAN_FRANCISCO_TERRAIN: TerrainProfile = {
  elevationAt(x, z) {
    const surface = classifySurface(x, z);
    if (surface === SurfaceKind.Bay) return SEABED_Y;
    const raised = surface === SurfaceKind.Road || surface === SurfaceKind.Alley ? 0 : CALIFORNIA.curbRiseM;
    return californiaStreetSurfaceY(z) + raised;
  },
  gradeAt(_x, z) {
    if (z < SEGMENTS.seawallZ || z >= CREST_Z) return 0;
    return (californiaStreetSurfaceY(z + 0.05) - californiaStreetSurfaceY(z - 0.05)) / 0.1;
  },
  seawallZ: SEGMENTS.seawallZ,
  waterSurfaceY: BAY_WATER_Y,
  seabedY: SEABED_Y,
  promenadeY: californiaStreetSurfaceY(SEGMENTS.promenade[0]) + CALIFORNIA.curbRiseM,
  trackCentersX: CALIFORNIA.trackCentersX,
  trackGaugeM: 2 * RAIL_GAUGE_HALF_CELLS * VOXEL_SIZE_M,
  trackMinZ: RAIL_TERMINUS_Z,
  trackMaxZ: CREST_Z - 2,
};

/** Downhill and uphill Cybercab lanes on California Street. */
export const CYBERCAB_LANE_X = 4.15;
/** Sidewalk center line, clear of parked cars and the house setbacks. */
const SIDEWALK_X = 10.4;

const standing = (x: number, z: number, yaw: number): SpawnPoint => ({ position: [x, SAN_FRANCISCO_TERRAIN.elevationAt(x, z), z], yaw });

function uTurn(centerX: number, centerZ: number, radius: number, startAngle: number, endAngle: number): [number, number][] {
  return Array.from({ length: 7 }, (_, step) => {
    const angle = startAngle + ((endAngle - startAngle) * (step + 1)) / 8;
    return [centerX + Math.cos(angle) * radius, centerZ + Math.sin(angle) * radius];
  });
}

/** A two-lane loop along a cross street, keeping right. */
function crossStreetLoop(id: number, name: string, z: number): TrafficRoute {
  const half = 2.5,
    reach = 40;
  return {
    id,
    name,
    points: [
      [-reach, z + half],
      [reach, z + half],
      ...uTurn(reach, z, half, Math.PI / 2, -Math.PI / 2),
      [reach, z - half],
      [-reach, z - half],
      ...uTurn(-reach, z, half, -Math.PI / 2, -Math.PI * 1.5),
    ],
  };
}

export function createSanFranciscoSimulationLayout(seed: number, city: SanFranciscoCityLayout): CityLayout {
  const top = 72,
    bottom = -68;
  const crest = californiaStreetSurfaceY(top);
  return {
    seed,
    // Structures come from the voxel city, not from procedural footprints.
    buildings: [],
    streets: [],
    trafficRoutes: [
      {
        id: 0,
        name: 'California Street loop',
        points: [
          [CYBERCAB_LANE_X, top],
          [CYBERCAB_LANE_X, bottom],
          ...uTurn(0, bottom, CYBERCAB_LANE_X, 0, -Math.PI),
          [-CYBERCAB_LANE_X, bottom],
          [-CYBERCAB_LANE_X, top],
          ...uTurn(0, top, CYBERCAB_LANE_X, Math.PI, 0),
        ],
      },
      crossStreetLoop(1, 'Upper cross street loop', (SEGMENTS.intersection1[0] + SEGMENTS.intersection1[1]) / 2),
      crossStreetLoop(2, 'Lower cross street loop', (SEGMENTS.intersection2[0] + SEGMENTS.intersection2[1]) / 2),
    ],
    // Team 0 starts up the hill looking down it; team 1 starts below looking up.
    teamSpawns: [
      [standing(-SIDEWALK_X, 68, 0), standing(SIDEWALK_X, 56, 0), standing(-SIDEWALK_X, 46, 0)],
      [standing(SIDEWALK_X, 14, Math.PI), standing(-SIDEWALK_X, 24, Math.PI), standing(SIDEWALK_X, -6, Math.PI)],
    ],
    soloSpawn: standing(-SIDEWALK_X, 68, 0),
    // Two establishing-shot poses sit in the moving lanes. Use only the curbside spaces.
    parkedCabs: city.placements.cybercabsParked
      .filter(({ position }) => Math.abs(position[0]) > CYBERCAB_LANE_X + 2)
      .map(({ position, yawRad }) => standing(position[0], position[2], yawRad - Math.PI)),
    dummySpawns: city.placements.dummies.map((pose) => [...pose.position] as Vec3),
    flythroughKeys: [
      [0, [1.6, crest + 1.7, top], [-19, crest - 5, -40]],
      [8, [-4, 17, 30], [3, 7, -10]],
      [16, [-14, 22, -42], [-24, 30, -68]],
      [24, [1.6, crest + 1.7, top], [-19, crest - 5, -40]],
    ],
  };
}

/** The simulation's voxel field backed by the shared store instead of a copy-on-write overlay. */
export class SharedVoxelField extends VoxelField {
  constructor(
    readonly structures: SanFranciscoStructures,
    readonly store: SharedVoxelStore
  ) {
    super(structures);
  }

  get materializedChunkCount() {
    return this.store.modifiedChunkCount;
  }

  reset() {
    this.store.reset();
    this.structures.detached.fill(0);
    this.voxelsRemoved = 0;
    this.voxelsStamped = 0;
  }

  get(ix: number, iy: number, iz: number): number {
    if (ix < 0 || iy < 0 || iz < 0 || ix >= GRID_DIM_X || iy >= GRID_DIM_Y || iz >= GRID_DIM_Z) return VoxelMat.Air;
    return this.store.material(ix, iy, iz);
  }

  hasChunk() {
    return true;
  }

  set(ix: number, iy: number, iz: number, material: number) {
    if (ix < 0 || iy < 0 || iz < 0 || ix >= GRID_DIM_X || iy >= GRID_DIM_Y || iz >= GRID_DIM_Z) return -1;
    if (this.get(ix, iy, iz) === material || this.store.isGround(ix, iy, iz)) return -1;
    if (material === VoxelMat.Air) this.store.clear(ix, iy, iz);
    else this.store.place(ix, iy, iz, material);
    return chunkKeyOf(ix, iy, iz);
  }

  clearDetachedMember(member: StructuralMemberDef, dirty: Set<number>) {
    const box = member.box;
    for (let iz = box[2]; iz < box[5]; iz++)
      for (let iy = box[1]; iy < box[4]; iy++)
        for (let ix = box[0]; ix < box[3]; ix++) {
          if (this.structures.owner(ix, iy, iz) !== member.id || this.store.material(ix, iy, iz) === VoxelMat.Air) continue;
          this.store.clear(ix, iy, iz);
          dirty.add(chunkKeyOf(ix, iy, iz));
        }
  }

  afterCarve(op: VoxelCarveOp) {
    this.store.finishCarve(op);
  }

  forEachChunkSorted(visit: (key: number, chunk: Uint8Array) => void) {
    this.store.forEachModifiedChunk(visit);
  }
}

/** A crater field that also excavates the visible ground. */
class ExcavatingCraterField extends CraterField {
  constructor(private readonly store: SharedVoxelStore) {
    super();
    store.craterDepthAt = (x, z) => this.depthAt(x, z);
  }

  carveSphere(center: Vec3, radius: number, penetration: number, seed: number, onColumn?: (x: number, z: number, depth: number) => void) {
    return super.carveSphere(center, radius, penetration, seed, (x, z, depth) => {
      this.store.excavate(x, z, depth);
      onColumn?.(x, z, depth);
    });
  }
}

export interface SanFranciscoCity extends CityDefinition {
  store: SharedVoxelStore;
}

/**
 * Build the city definition once per loaded world. `store.reset()` returns the world to its
 * pristine state, so one definition serves every match and rematch.
 */
export function createSanFranciscoCity(world: VoxelWorld, layout: SanFranciscoCityLayout): SanFranciscoCity {
  const store = new SharedVoxelStore(world);
  return {
    store,
    terrain: SAN_FRANCISCO_TERRAIN,
    createLayout: (seed) => createSanFranciscoSimulationLayout(seed, layout),
    createVoxels: () => {
      store.reset();
      const generator = new SanFranciscoStructures(layout.houses, store);
      return { generator, field: new SharedVoxelField(generator, store), craters: new ExcavatingCraterField(store) };
    },
  };
}
