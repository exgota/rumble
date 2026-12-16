/**
 * The renderer's San Francisco slice as a simulation city: its street and bay profile, spawns,
 * traffic loops and the shared voxel store.
 */
import { SF_WORLD_BOUNDS, VOXEL_SIZE_M, VoxelMat, type Vec3, type VoxelCarveOp } from '../../shared/v4_protocol.ts';
import type { CityDefinition } from '../../sim/v4/simulation.ts';
import type { CityLayout, SpawnPoint, TerrainProfile } from '../../sim/v4/terrain.ts';
import { CraterField, GRID_DIM_X, GRID_DIM_Y, GRID_DIM_Z, VoxelField, chunkKeyOf, type StructuralMemberDef } from '../../sim/v4/voxel_field.ts';
import { cabCircuit, constrainStreet, onRail, openings, ORIGIN_X, ORIGIN_Z, point, street, surfaceElevation, tramCircuit, water } from '../../voxel/city_survey.ts';
import { BAY_WATER_Y, type SanFranciscoCityLayout } from '../../voxel/city_layout.ts';
import type { VoxelWorld } from '../../voxel/world.ts';
import { SanFranciscoStructures } from './san_francisco_structures.ts';
import { SharedVoxelStore } from './shared_voxel_store.ts';

export const SAN_FRANCISCO_TERRAIN: TerrainProfile = {
  constrainStreet,
  elevationAt: (x, z) => surfaceElevation(x - ORIGIN_X, z - ORIGIN_Z),
  waterAt: (x, z) => water(x - ORIGIN_X, z - ORIGIN_Z),
  gradeAt: () => 0,
  crossGradeAt(x, z) {
    const a = x - ORIGIN_X,
      c = z - ORIGIN_Z;
    return surfaceElevation(a, c) === street(a) ? (street(a + 0.05) - street(a - 0.05)) * 10 : 0;
  },
  railAt(x, z) {
    const hit = tramCircuit.project(x - ORIGIN_X, z - ORIGIN_Z);
    return hit && onRail(hit.offset) ? { trackIndex: 0, railIndex: hit.offset < 0 ? 0 : 1, segmentIndex: Math.floor(hit.distance) } : null;
  },
  seawallZ: ORIGIN_Z,
  waterSurfaceY: BAY_WATER_Y,
  seabedY: -3.6,
  promenadeY: 2.8,
  trackCentersX: [],
  trackGaugeM: 1.08,
  trackMinZ: 0,
  trackMaxZ: tramCircuit.length,
};

export function openingPads(index: number): [SpawnPoint[], SpawnPoint[]] {
  const { x, z, horizontal, half } = openings[index];
  const end = (sign: number) =>
    [-3, 3].map((offset) => {
      const a = x + (horizontal ? sign * half : offset),
        c = z + (horizontal ? offset : sign * half);
      return { position: point(a, street(a), c), yaw: horizontal ? (sign * Math.PI) / 2 : sign < 0 ? Math.PI : 0 };
    });
  return [end(-1), end(1)];
}

export function createSanFranciscoSimulationLayout(seed: number, city: SanFranciscoCityLayout): CityLayout {
  const route = cabCircuit.route('Exchange north-south');
  const cableRoute = tramCircuit.route('Exchange east-west');
  return {
    seed,
    buildings: [],
    streets: [],
    // Survey coordinates. The two cylinders at the north pier are the authored chain pair.
    canisterRacks: [
      [164, 88], [168, 88], [171, 122], [154, 81], [154, 123],
      [120, 64], [120, 96], [118, 136], [72, 135], [72, 82],
      [76, 49], [116, 37], [68, 32], [40, 67], [44, 99],
    ].map(([x, z], id) => ({ id, position: point(x, (x >= 160 ? 2.8 : street(x)) + 0.38, z), yaw: 0 })),
    trafficRoutes: [route],
    cableRoute,
    transitElevationAt: (x) => street(x - ORIGIN_X),
    cableStart: tramCircuit.project(31, 112)!.distance,
    cabStarts: [cabCircuit.project(77.2, 91)!.distance, cabCircuit.project(120, 49)!.distance],
    teamSpawns: openingPads(seed & 3),
    soloSpawn: openingPads(1)[0][0],
    parkedCabs: city.placements.cybercabsParked.map(({ position, yawRad }) => ({ position, yaw: yawRad - Math.PI })),
    dummySpawns: city.placements.dummies.map(({ position }) => position),
    flythroughKeys: [
      [0, point(9, 16, 64), point(96, 10, 88)],
      [8, point(70, 32, 156), point(100, 8, 110)],
      [16, point(184, 24, 112), point(96, 16, 88)],
      [24, point(9, 16, 64), point(96, 10, 88)],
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
  }

  get(ix: number, iy: number, iz: number): number {
    if (ix < 0 || iy < 0 || iz < 0 || ix >= GRID_DIM_X || iy >= GRID_DIM_Y || iz >= GRID_DIM_Z) return VoxelMat.Air;
    return this.store.material(ix, iy, iz);
  }

  /** Parallel rays on an exact cell edge give the base DDA a 0 × infinity
   * crossing time. Trace from the middle of that same column, then restore
   * the true hit coordinates. No moving axis or occupied cell changes. */
  override raycast(origin: Vec3, direction: Vec3, maxDistance: number) {
    if (direction.every((component) => Math.abs(component) > 1e-12)) return super.raycast(origin, direction, maxDistance);
    const base = [SF_WORLD_BOUNDS.minX, SF_WORLD_BOUNDS.minY, SF_WORLD_BOUNDS.minZ];
    const start = origin.map((v, i) =>
      Math.abs(direction[i]) > 1e-12 ? v : base[i] + (Math.floor((v - base[i]) / VOXEL_SIZE_M) + 0.5) * VOXEL_SIZE_M
    ) as Vec3;
    const hit = super.raycast(start, direction, maxDistance);
    if (hit) hit.point = origin.map((v, i) => v + direction[i] * hit.distance) as Vec3;
    return hit;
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

  /** A hinged plank moves intact. Do not emit chips for every frame of its travel. */
  lowerDeckCell(x: number, y: number, z: number, delta: number, material: number) {
    this.store.place(x, y, z, VoxelMat.Air);
    this.store.place(x, y - delta, z, material);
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

  override afterCollapse() {
    this.store.settle();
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

  protected override excavationDepth(street: number, cut: number) {
    if (street <= SAN_FRANCISCO_TERRAIN.seabedY) return 0;
    return Math.max(0, street - Math.round((street - Math.min(3.2, cut)) * 5) / 5);
  }

  override groundHeightAt(x: number, z: number) {
    const depth = this.depthAt(x, z);
    if (!depth) return super.groundHeightAt(x, z);
    const a = (Math.floor(x * 5) + 0.5) / 5, c = (Math.floor(z * 5) + 0.5) / 5;
    return Math.round((surfaceElevation(a - ORIGIN_X, c - ORIGIN_Z) - depth) * 5) / 5;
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
