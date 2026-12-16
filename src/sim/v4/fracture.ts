/**
 * Voxel carving and structural fracture bridge for Rumble v4.
 *
 * - `carveSphere` / `carveBeam` remove micro-voxels with jagged, material-aware edges
 *   (plaster gives way first, timber studs survive the crater rim and are counted as exposed),
 *   lower the street through the crater field, and break cable-car rail segments.
 * - Every structure voxel belongs to a structural member. Members fail on lost voxels, severed
 *   layers, impact impulses (debris, thrown Cybercabs) or winch overload.
 * - A failed member detaches as a Rapier rigid body carrying its voxels (`DynamicVoxelIslandDesc`).
 *   Members resting on it re-check their support; slabs that lose 60% of their supporting weight
 *   fall a few ticks later and lean toward the missing side, so collapses chain story by story.
 * - Settled islands retain their pose and local cells for movement and subsequent cuts.
 */
import { islandLocalPoint, partitionIsland } from './island_geometry.ts';
import R from '@dimforge/rapier3d-compat';
import {
  VOXEL_SIZE_M,
  VoxelMat,
  type DynamicVoxelIslandDesc,
  type Quat,
  type Vec3,
  type VoxelCarveBeamOp,
  type VoxelCarveResult,
  type VoxelCarveSphereOp,
} from '../../shared/v4_protocol.ts';
import { hashUnit3, type StateHasher } from './deterministic_random.ts';
import { ColliderRegistry, DEBRIS_GROUPS, type ColliderOwner, FRESH_DEBRIS_GROUPS, SOLID_OVERLAP_QUERY_GROUPS, STRUCTURE_GROUPS } from './physics_registry.ts';
import { RAIL_LINE_COUNT, RAIL_SEGMENTS_PER_RAIL, railTrackAt, streetElevationAt } from './terrain.ts';
import {
  CraterField,
  GRID_DIM_X,
  GRID_DIM_Y,
  GRID_DIM_Z,
  MATERIAL_PROPERTIES,
  StructureSource,
  VoxelField,
  chunkKeyLabel,
  isGlass,
  voxelCenterX,
  voxelCenterY,
  voxelCenterZ,
  voxelIndexX,
  voxelIndexY,
  voxelIndexZ,
  voxelMinX,
  voxelMinY,
  voxelMinZ,
  type StructuralMemberDef,
} from './voxel_field.ts';
import { FIXED_STEP_SEC, clamp, fromRapierRotation, fromRapierVector, isFiniteQuat, isFiniteVec3, pointSegmentDistance, rotateVec3 } from './vector_math.ts';

const AIR = VoxelMat.Air as number;
const VOXEL_VOLUME_M3 = VOXEL_SIZE_M * VOXEL_SIZE_M * VOXEL_SIZE_M;
const CASCADE_DELAY_TICKS = 5;
/** 0.6 s of cracking timber before a detached wall, floor or roof section drops. */
export const COLLAPSE_WARNING_TICKS = 36;
/** How long whoever broke a support keeps credit for what falls. */
const INSTIGATOR_CREDIT_TICKS = 240;
const FRESH_GRACE_TICKS = 12;
const SETTLE_QUIET_TICKS = 45;
const MAX_ACTIVE_ISLANDS = 220;
const MAX_RESTING_ISLANDS = 48;
const MAX_RESTING_BYTES = 16 * 1024 * 1024;
const MIN_RESTING_CELLS = 18;
const CONTACT_FORCE_THRESHOLD_N = 2.0e5;
/** Slower contacts are resting or sliding debris, not impacts (m/s). */
const MIN_IMPACT_SPEED = 3;
/**
 * Solver guard: no falling or blasted island in this map legitimately exceeds these speeds
 * (a 60 m drop reaches 34 m/s). Thrown islands (sling, vortex) carry credit and get the higher cap.
 */
const MAX_DEBRIS_SPEED = 40;
const MAX_THROWN_DEBRIS_SPEED = 60;
const MAX_DEBRIS_ANGULAR_SPEED = 8;
/**
 * Most speed (m/s) contact resolution may add to an island in one tick. Heavy stacked stories
 * (pyramid floors weigh 70-590 t) sink into each other and Rapier's depenetration then flings them
 * upward; Rapier 0.14's JS binding exposes no max corrective velocity, so the cap lives here.
 * Weapon pushes are applied before `capturePreStepVelocities` and are not limited.
 */
const MAX_CONTACT_SPEED_GAIN = 10;

/**
 * Load-bearing members (posts, piers, walls) are built to be broken: their voxels resist a blast
 * no more than this, whatever they are made of. Without the cap a strength-3 rocket can never
 * carve a gunmetal or brass pier (strength 3.5-4.0).
 */
const STRUCTURAL_RESISTANCE_CAP = 2.5;
/**
 * Horizontal support distance: the longest run, in 20 cm cells, that a voxel may hang sideways
 * (or up) from a load path straight down to the ground. A cell whose support a carve removed and
 * that now hangs further than this, while the pristine city held it within it, breaks off.
 */
const CANTILEVER_CELLS = 8;
/** Cells one support search may visit before it gives up and assumes the structure holds. */
const SUPPORT_SEARCH_BUDGET = 4000;
/** Support searches per carve, spread evenly over the cells that lost the cell below them. */
const SUPPORT_SEEDS_PER_CARVE = 24;
/** A broken-off chunk smaller than this crumbles to rubble instead of falling as a body. */
const CHUNK_CRUMBLE_CELLS = 8;
/** A broken-off chunk this large creaks for the 0.6 s collapse warning before it drops. */
const CHUNK_WARNING_CELLS = 90;
const GRID_PLANE = GRID_DIM_X * GRID_DIM_Y;
const cellKey = (x: number, y: number, z: number) => x + GRID_DIM_X * (y + GRID_DIM_Y * z);

/**
 * Open-addressing scratch tables for the support search: one cell can enter the 0-1 BFS
 * cost map at most once per pop, and a search returns before queuing more than
 * 1 + SUPPORT_SEARCH_BUDGET * 6 keys. Power-of-two size keeps probes to one mask.
 */
const SUPPORT_TABLE_SIZE = 1 << 16;
const SUPPORT_TABLE_MASK = SUPPORT_TABLE_SIZE - 1;
const SUPPORT_RESULT_CAPACITY = SUPPORT_SEARCH_BUDGET * 6 + 8;
/** Cross-seed bearing caches: up to SUPPORT_SEEDS_PER_CARVE * SUPPORT_SEARCH_BUDGET cells per face. */
const BEARING_TABLE_SIZE = 1 << 18;
const BEARING_TABLE_MASK = BEARING_TABLE_SIZE - 1;

/** Pristine per-member solid counts, shared across matches that rebuild the same city. */
interface StructuralBaseline {
  totalSolid: Int32Array;
  layerTotals: (Int32Array | null)[];
}
const structuralBaselines = new WeakMap<object, StructuralBaseline>();

interface SupportScratch {
  keys: Int32Array;
  costs: Int8Array;
  stamps: Uint32Array;
  resultsNow: Int32Array;
  resultsPristine: Int32Array;
  buckets: Int32Array[];
  bucketLen: Int32Array;
}

interface BearingScratch {
  keys: Int32Array;
  values: Uint8Array;
  stamps: Uint32Array;
}

/** Removed-voxel fraction at which a member gives way. */
const FAILURE_FRACTION: Record<StructuralMemberDef['kind'], number> = {
  foundation: 0.7,
  slab: 0.55,
  wall: 0.5,
  post: 0.55,
  roof: 0.6,
  pile: 0.5,
};

/** Impact impulse (N*s) a member absorbs before it fails. Stone (pyramid) members are 3x tougher. */
const IMPACT_STRENGTH: Record<StructuralMemberDef['kind'], number> = {
  foundation: 1.2e5,
  slab: 4.0e4,
  wall: 2.6e4,
  post: 1.6e4,
  roof: 3.5e4,
  pile: 1.8e4,
};

/** Static force (N) a winch must hold on a member to rip it out. */
const WINCH_CAPACITY: Record<StructuralMemberDef['kind'], number> = {
  foundation: 2.0e6,
  slab: 2.5e5,
  wall: 1.6e5,
  post: 1.0e5,
  roof: 2.0e5,
  pile: 1.2e5,
};

export type FractureCause = 'canister' | 'cybercab' | 'crane' | 'rocket' | 'mortar' | 'carbine' | 'cutter' | 'charge' | 'bore' | 'airstrike' | 'impact' | 'winch' | 'vortex' | 'collapse';

export interface VoxelIsland {
  islandId: number;
  desc: DynamicVoxelIslandDesc;
  body: R.RigidBody;
  colliders: R.Collider[];
  /** Collider shapes, kept for the fresh-overlap query. */
  shapes: R.Cuboid[];
  buildingId: number;
  memberIds: number[];
  originVoxel: [number, number, number];
  createdTick: number;
  quietTicks: number;
  settled: boolean;
  fresh: boolean;
  solidCount: number;
  settledTick: number;
  position: Vec3;
  rotation: Quat;
  previousPosition: Vec3;
  previousRotation: Quat;
  linearVelocity: Vec3;
  /** Player index credited for crushes while thrown (sling, vortex, winch), else -1. */
  creditPlayer: number;
  creditUntilTick: number;
  /** Player who broke the support that set this section falling, else -1. */
  instigator: number;
  instigatorUntilTick: number;
  /** A block ripped out of the pavement by the Gravity Sling. */
  pavingBlock: boolean;
  /** Identifies the hoisted pallet after landing, including after it loses voxels. */
  cargo?: boolean;
}

export type FractureEvent =
  | { kind: 'carve'; op: VoxelCarveSphereOp | VoxelCarveBeamOp; result: VoxelCarveResult; cause: FractureCause; tick: number }
  | {
      kind: 'island_detached';
      island: DynamicVoxelIslandDesc;
      /** World voxel index of island local voxel (0,0,0); renderers clear the static voxels listed in `island.voxels`. */
      originVoxel: [number, number, number];
      buildingId: number;
      memberIds: number[];
      cause: FractureCause;
      tick: number;
    }
  | { kind: 'island_settled'; islandId: number; position: Vec3; rotation: Quat; tick: number }
  | { kind: 'island_carved'; islandId: number; voxels: Uint8Array; tick: number }
  | { kind: 'island_removed'; islandId: number; tick: number }
  | { kind: 'rail_broken'; railIndex: number; trackIndex: number; segmentIndex: number; position: Vec3; tick: number }
  | { kind: 'collapse_cascade'; buildingId: number; story: number; position: Vec3; tick: number }
  | { kind: 'collapse_warning'; memberId: number; buildingId: number; story: number; position: Vec3; secondsUntilDrop: number; tick: number };

/** A broken-off chunk of cells (not a whole member) creaking toward its drop. */
interface PendingChunk {
  tick: number;
  createdTick: number;
  buildingId: number;
  warnedEmitted: boolean;
  cells: number[];
  position: Vec3;
  lean: Vec3;
  cause: FractureCause;
  instigator: number;
}

interface PendingCollapse {
  tick: number;
  memberId: number;
  lean: Vec3;
  cause: FractureCause;
  kick: number;
  /** The cracking-timber warning has been given; the section drops when `tick` is reached. */
  warned: boolean;
  instigator: number;
}

/** Walls, floors, roofs and whole tower tiers are big enough to need a warning before they drop. */
const needsWarning = (member: StructuralMemberDef) => member.kind === 'wall' || member.kind === 'slab' || member.kind === 'roof' || member.group >= 0;

export class FractureSystem {
  readonly islands: VoxelIsland[] = [];
  readonly islandById = new Map<number, VoxelIsland>();
  readonly brokenRails = new Uint8Array(RAIL_LINE_COUNT * RAIL_SEGMENTS_PER_RAIL);
  readonly events: FractureEvent[] = [];
  /** Rail segment index to the player who broke it. */
  private readonly railInstigators = new Map<number, number>();
  private readonly totalSolid: Int32Array;
  private readonly removed: Int32Array;
  private readonly layerTotals: (Int32Array | null)[];
  private readonly layerRemoved: (Int32Array | null)[];
  private readonly impactDamage: Float64Array;
  private readonly lastPunchTick: Int32Array;
  private readonly staticColliders: (R.Collider | null)[];
  private pending: PendingCollapse[] = [];
  private pendingChunks: PendingChunk[] = [];
  /** Cells that lost the cell beneath them (carves, falls) and still need a support search. */
  private supportSeeds: number[] = [];
  private supportChanged = false;
  /** Chunks broken off by the support search (warned or immediate). */
  chunksReleased = 0;
  private supportScratch: SupportScratch | null = null;
  private supportStamp = 0;
  private nowBearingScratch: BearingScratch | null = null;
  private nowBearingStamp = 0;
  private pristineBearingScratch: BearingScratch | null = null;
  /** Bumped whenever a member detaches, since pristine classifies detached members as air. */
  private pristineBearingEpoch = 1;
  private readonly hinges = new Map<number, { start: number; offsets: Int8Array }>();
  private readonly lowered = new Set<number>();
  private readonly islandLimit: number;
  private nextIslandId = 1;
  tick = 0;
  /** Pre-step velocity of non-island bodies (Cybercabs, cable cars, dummies), supplied by the simulation. */
  vehicleVelocity: ((owner: ColliderOwner) => Vec3 | null) | null = null;
  islandsDetached = 0;
  membersFailed = 0;
  railSegmentsBroken = 0;
  exposedStudsTotal = 0;
  cascadeEvents = 0;
  /** Times the solver guard capped an island's speed or one-tick speed gain. */
  velocityClamps = 0;
  droppedEvents = 0;

  constructor(
    readonly world: R.World,
    readonly generator: StructureSource,
    readonly field: VoxelField,
    readonly craters: CraterField,
    readonly registry: ColliderRegistry,
    readonly seed: number
  ) {
    const count = generator.members.length;
    this.islandLimit = 'islandLimit' in generator && typeof generator.islandLimit === 'number' ? generator.islandLimit : MAX_ACTIVE_ISLANDS;
    this.totalSolid = new Int32Array(count).fill(-1);
    this.removed = new Int32Array(count);
    this.layerTotals = new Array(count).fill(null);
    this.layerRemoved = new Array(count).fill(null);
    this.impactDamage = new Float64Array(count);
    this.lastPunchTick = new Int32Array(count).fill(-1000);
    this.staticColliders = new Array(count).fill(null);
  }

  private emit(event: FractureEvent) {
    if (this.events.length >= 2048) {
      this.events.shift();
      this.droppedEvents++;
    }
    this.events.push(event);
  }

  drainEvents(): FractureEvent[] {
    return this.events.splice(0, this.events.length);
  }

  /** One fixed cuboid per intact member so debris, vehicles and dummies land on buildings. */
  createStaticColliders() {
    for (const member of this.generator.members) {
      const box = member.colliderBox ?? member.box;
      const hx = ((box[3] - box[0]) * VOXEL_SIZE_M) / 2,
        hy = ((box[4] - box[1]) * VOXEL_SIZE_M) / 2,
        hz = ((box[5] - box[2]) * VOXEL_SIZE_M) / 2;
      if (hx <= 0 || hy <= 0 || hz <= 0) continue;
      const collider = this.world.createCollider(
        R.ColliderDesc.cuboid(hx, hy, hz)
          .setTranslation(voxelMinX(box[0]) + hx, voxelMinY(box[1]) + hy, voxelMinZ(box[2]) + hz)
          .setCollisionGroups(STRUCTURE_GROUPS)
          .setFriction(0.9)
      );
      this.staticColliders[member.id] = collider;
      this.registry.set(collider.handle, { type: 'member', memberId: member.id });
    }
  }

  isRailSegmentBroken(railIndex: number, segmentIndex: number) {
    if (segmentIndex < 0 || segmentIndex >= RAIL_SEGMENTS_PER_RAIL) return false;
    return this.brokenRails[railIndex * RAIL_SEGMENTS_PER_RAIL + segmentIndex] === 1;
  }

  railInstigator(railIndex: number, segmentIndex: number) {
    return this.railInstigators.get(railIndex * RAIL_SEGMENTS_PER_RAIL + segmentIndex) ?? -1;
  }

  private breakRail(x: number, z: number, depth: number, instigator: number) {
    if (depth < 0.12) return false;
    const rail = railTrackAt(x, z);
    if (!rail) return false;
    const index = rail.railIndex * RAIL_SEGMENTS_PER_RAIL + rail.segmentIndex;
    if (this.brokenRails[index]) return false;
    this.brokenRails[index] = 1;
    if (instigator >= 0) this.railInstigators.set(index, instigator);
    this.railSegmentsBroken++;
    this.emit({
      kind: 'rail_broken',
      railIndex: rail.railIndex,
      trackIndex: rail.trackIndex,
      segmentIndex: rail.segmentIndex,
      position: [x, streetElevationAt(x, z), z],
      tick: this.tick,
    });
    return true;
  }

  private computeTotals(memberId: number) {
    // The pristine solid count of a member depends only on the city it was built from, not on
    // damage. SharedVoxelStore-backed generators rebuild per match over the same store, so keep
    // one baseline per stable source instead of rescanning a whole slab box on every reset.
    const generator = this.generator;
    const store = (generator as { store?: object }).store;
    const cacheKey = store ?? generator;
    const memberCount = generator.members.length;
    let baseline = structuralBaselines.get(cacheKey);
    if (!baseline || baseline.totalSolid.length !== memberCount) {
      baseline = { totalSolid: new Int32Array(memberCount).fill(-1), layerTotals: new Array(memberCount).fill(null) };
      structuralBaselines.set(cacheKey, baseline);
    }
    const cachedTotal = baseline.totalSolid[memberId];
    if (cachedTotal >= 0) {
      this.totalSolid[memberId] = cachedTotal;
      const cachedLayers = baseline.layerTotals[memberId];
      this.layerTotals[memberId] = cachedLayers;
      this.layerRemoved[memberId] = cachedLayers ? new Int32Array(cachedLayers.length) : null;
      return;
    }
    const member = generator.members[memberId];
    const box = member.box;
    const height = box[4] - box[1];
    let layers: Int32Array | null;
    let total: number;
    const fast = store as { countPristineMemberCells?: (id: number, box: Int32Array, source: StructureSource) => { total: number; layers: Int32Array | null } } | undefined;
    if (fast?.countPristineMemberCells) {
      const result = fast.countPristineMemberCells(memberId, box, generator);
      total = result.total;
      layers = result.layers;
    } else {
      layers = member.vertical ? new Int32Array(height) : null;
      total = 0;
      for (let z = box[2]; z < box[5]; z++)
        for (let y = box[1]; y < box[4]; y++)
          for (let x = box[0]; x < box[3]; x++) {
            const material = generator.classify(x, y, z);
            if (material !== AIR && generator.lastMember === memberId) {
              total++;
              if (layers) layers[y - box[1]]++;
            }
          }
    }
    baseline.totalSolid[memberId] = total;
    baseline.layerTotals[memberId] = layers;
    this.totalSolid[memberId] = total;
    this.layerTotals[memberId] = layers;
    this.layerRemoved[memberId] = layers ? new Int32Array(height) : null;
  }

  private countRemoval(memberId: number, iy: number, touched: Set<number>) {
    if (this.totalSolid[memberId] < 0) this.computeTotals(memberId);
    this.removed[memberId]++;
    const layers = this.layerRemoved[memberId];
    if (layers) layers[iy - this.generator.members[memberId].box[1]]++;
    touched.add(memberId);
  }

  /** Fraction of a member's original voxels that are gone (0..1). */
  memberDamage(memberId: number) {
    const total = this.totalSolid[memberId];
    return total > 0 ? this.removed[memberId] / total : 0;
  }

  isMemberDetached(memberId: number) {
    return this.generator.detached[memberId] === 1;
  }

  private memberFailed(memberId: number) {
    const member = this.generator.members[memberId];
    const total = this.totalSolid[memberId];
    if (total <= 0) return false;
    if (this.removed[memberId] >= total * FAILURE_FRACTION[member.kind]) return true;
    const layers = this.layerRemoved[memberId],
      totals = this.layerTotals[memberId];
    if (layers && totals && (member.kind === 'post' || member.kind === 'pile' || member.kind === 'wall')) {
      // A post or pile two cells thick is cut through as surely as a wide one.
      const minimum = member.kind === 'wall' ? 3 : 2;
      for (let index = 0; index < layers.length; index++) {
        if (totals[index] >= minimum && layers[index] >= totals[index] * 0.8) return true;
      }
    }
    return false;
  }

  /** Remove voxels inside a jagged sphere. */
  carveSphere(op: VoxelCarveSphereOp, cause: FractureCause, instigator = -1): VoxelCarveResult {
    const [cx, cy, cz] = op.center;
    const radius = op.radiusM;
    const reach = radius * 1.32;
    const dirty = new Set<number>();
    const touched = new Set<number>();
    const carved: number[] = [];
    let removedCount = 0,
      studs = 0;
    const x0 = Math.max(0, voxelIndexX(cx - reach)),
      x1 = Math.min(GRID_DIM_X - 1, voxelIndexX(cx + reach));
    const y0 = Math.max(0, voxelIndexY(cy - reach)),
      y1 = Math.min(GRID_DIM_Y - 1, voxelIndexY(cy + reach));
    const z0 = Math.max(0, voxelIndexZ(cz - reach)),
      z1 = Math.min(GRID_DIM_Z - 1, voxelIndexZ(cz + reach));
    const generator = this.generator;
    for (let iz = z0; iz <= z1; iz++) {
      const dz = voxelCenterZ(iz) - cz;
      for (let iy = y0; iy <= y1; iy++) {
        const dy = voxelCenterY(iy) - cy;
        for (let ix = x0; ix <= x1; ix++) {
          const dx = voxelCenterX(ix) - cx;
          const distanceSquared = dx * dx + dy * dy + dz * dz;
          if (distanceSquared > reach * reach) continue;
          const material = this.field.get(ix, iy, iz);
          if (material === AIR || material === VoxelMat.WaterBay) continue;
          const pristine = generator.classify(ix, iy, iz);
          const building = generator.lastBuilding,
            member = generator.lastMember;
          if (building >= 0 && generator.volumes[building].indestructible) continue;
          const jag = 0.78 + 0.34 * hashUnit3(ix, iy, iz, op.seed);
          const effective = radius * jag;
          const distance = Math.sqrt(distanceSquared);
          const glass = isGlass(material);
          if (distance >= (glass ? effective * 1.3 : effective)) continue;
          if (!glass) {
            const q = Math.min(1, distance / effective);
            const blast = op.strength * (1 - 0.65 * q * q);
            if (blast < this.carveResistance(material, member)) {
              if (material === VoxelMat.WoodStud && op.exposeStuds !== false) studs++;
              continue;
            }
          }
          const key = this.field.set(ix, iy, iz, AIR);
          if (key < 0) continue;
          dirty.add(key);
          removedCount++;
          carved.push(ix, iy, iz);
          if (member >= 0 && pristine === material) this.countRemoval(member, iy, touched);
        }
      }
    }
    if (cause !== 'crane') removedCount += this.carveIslands(op);
    this.field.voxelsRemoved += removedCount;
    this.exposedStudsTotal += studs;

    let railBroken = false;
    const street = streetElevationAt(cx, cz);
    if (cy - radius < street) {
      const penetration = clamp((op.strength - 1.0) / 2.5, 0, 1);
      this.craters.carveSphere(op.center, radius * 0.88, penetration, op.seed, (x, z, depth) => {
        if (this.breakRail(x, z, depth, instigator)) railBroken = true;
      });
    }
    this.field.afterCarve(op);
    const detachedIslands = this.evaluateTouched(touched, op.center, op.strength, cause, instigator);
    this.seedAbove(carved);
    detachedIslands.push(...this.releaseUnsupported(op.center, cause, instigator));
    const result: VoxelCarveResult = {
      voxelsRemoved: removedCount,
      dirtyChunkKeys: [...dirty].sort((a, b) => a - b).map(chunkKeyLabel),
      detachedIslands,
      railBroken,
      exposedStudCount: studs,
    };
    this.emit({ kind: 'carve', op, result, cause, tick: this.tick });
    return result;
  }

  /** Remove voxels inside a capsule (thermal cutter, Deep Bore, overhead strike). Cuts clean edges through studs. */
  carveBeam(op: VoxelCarveBeamOp, cause: FractureCause, instigator = -1): VoxelCarveResult {
    const { start, end } = op;
    const radius = op.radiusM;
    const dirty = new Set<number>();
    const touched = new Set<number>();
    const carved: number[] = [];
    let removedCount = 0;
    const x0 = Math.max(0, voxelIndexX(Math.min(start[0], end[0]) - radius)),
      x1 = Math.min(GRID_DIM_X - 1, voxelIndexX(Math.max(start[0], end[0]) + radius));
    const y0 = Math.max(0, voxelIndexY(Math.min(start[1], end[1]) - radius)),
      y1 = Math.min(GRID_DIM_Y - 1, voxelIndexY(Math.max(start[1], end[1]) + radius));
    const z0 = Math.max(0, voxelIndexZ(Math.min(start[2], end[2]) - radius)),
      z1 = Math.min(GRID_DIM_Z - 1, voxelIndexZ(Math.max(start[2], end[2]) + radius));
    const generator = this.generator;
    const point: Vec3 = [0, 0, 0];
    for (let iz = z0; iz <= z1; iz++) {
      point[2] = voxelCenterZ(iz);
      for (let iy = y0; iy <= y1; iy++) {
        point[1] = voxelCenterY(iy);
        for (let ix = x0; ix <= x1; ix++) {
          point[0] = voxelCenterX(ix);
          const { distance } = pointSegmentDistance(point, start, end);
          if (distance > radius * 1.08) continue;
          const material = this.field.get(ix, iy, iz);
          if (material === AIR || material === VoxelMat.WaterBay) continue;
          const pristine = generator.classify(ix, iy, iz);
          const building = generator.lastBuilding,
            member = generator.lastMember;
          if (building >= 0 && generator.volumes[building].indestructible) continue;
          if (distance > radius * (0.94 + 0.12 * hashUnit3(ix, iy, iz, 0x5eed))) continue;
          if (op.strength < this.carveResistance(material, member) * 0.5) continue;
          const key = this.field.set(ix, iy, iz, AIR);
          if (key < 0) continue;
          dirty.add(key);
          removedCount++;
          carved.push(ix, iy, iz);
          if (member >= 0 && pristine === material) this.countRemoval(member, iy, touched);
        }
      }
    }
    removedCount += this.carveIslands(op);
    this.field.voxelsRemoved += removedCount;
    let railBroken = false;
    const endStreet = streetElevationAt(end[0], end[2]);
    if (end[1] - radius < endStreet && op.strength > 2) {
      this.craters.carveSphere(end, radius * 1.4, 1, 0x0b17, (x, z, depth) => {
        if (this.breakRail(x, z, depth, instigator)) railBroken = true;
      });
    }
    this.field.afterCarve(op);
    const center: Vec3 = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2, (start[2] + end[2]) / 2];
    const detachedIslands = this.evaluateTouched(touched, center, 1.5, cause, instigator);
    this.seedAbove(carved);
    detachedIslands.push(...this.releaseUnsupported(center, cause, instigator));
    const result: VoxelCarveResult = {
      voxelsRemoved: removedCount,
      dirtyChunkKeys: [...dirty].sort((a, b) => a - b).map(chunkKeyLabel),
      detachedIslands,
      railBroken,
      exposedStudCount: 0,
    };
    this.emit({ kind: 'carve', op, result, cause, tick: this.tick });
    return result;
  }

  /** Blast resistance of a structure cell: load-bearing members are capped (STRUCTURAL_RESISTANCE_CAP). */
  private carveResistance(material: number, member: number) {
    const strength = MATERIAL_PROPERTIES[material].strength;
    if (member < 0) return strength;
    const def = this.generator.members[member];
    return def && !def.indestructible ? Math.min(strength, STRUCTURAL_RESISTANCE_CAP) : strength;
  }

  /**
   * Break off what a carve left hanging. The cells directly above removed cells lost the cell
   * that carried them; each (up to SUPPORT_SEEDS_PER_CARVE) searches for a load path to the
   * ground. Where none lies within CANTILEVER_CELLS of sideways or upward run, but the pristine
   * city had one, every cell the search reached breaks off: small pieces drop at once, larger
   * chunks creak for COLLAPSE_WARNING_TICKS first. Cut-through posts, fascias over a blown-out
   * corner and facade above a gutted ground floor fall instead of hovering; balconies, cornices
   * and floor slabs that the pristine city already held some other way are left alone.
   */
  private releaseUnsupported(source: Vec3, cause: FractureCause, instigator: number): DynamicVoxelIslandDesc[] {
    if (this.supportSeeds.length === 0) return [];
    const field = this.field;
    const candidates: number[] = [];
    const seen = new Set<number>();
    for (const key of this.supportSeeds) {
      if (seen.has(key)) continue;
      seen.add(key);
      const x = key % GRID_DIM_X,
        rest = (key - x) / GRID_DIM_X,
        y = rest % GRID_DIM_Y,
        z = (rest - y) / GRID_DIM_Y;
      if (field.get(x, y, z) !== AIR) candidates.push(key);
    }
    this.supportSeeds = [];
    if (candidates.length === 0) return [];
    candidates.sort((a, b) => a - b);
    // The field cannot change during the candidate searches, so the current-city bearing cache
    // stays valid for every seed in this carve.
    this.nowBearingStamp = (this.nowBearingStamp + 1) >>> 0;
    if (this.nowBearingStamp === 0) {
      this.nowBearingScratch?.stamps.fill(0);
      this.nowBearingStamp = 1;
    }
    const stride = Math.max(1, candidates.length / SUPPORT_SEEDS_PER_CARVE);
    const falling = new Set<number>();
    for (let pick = 0; pick < candidates.length; pick += stride) {
      const seed = candidates[Math.floor(pick)];
      if (falling.has(seed)) continue;
      const now = this.searchSupport(seed, false);
      if (now === null) continue;
      if (this.searchSupport(seed, true) !== null) continue;
      for (let index = 0; index < now.length; index++) falling.add(now[index]);
    }
    if (falling.size === 0) return [];
    const islands: DynamicVoxelIslandDesc[] = [];
    for (const chunk of connectedChunks(falling)) {
      let sx = 0,
        sy = 0,
        sz = 0;
      for (const key of chunk) {
        const x = key % GRID_DIM_X,
          rest = (key - x) / GRID_DIM_X,
          y = rest % GRID_DIM_Y,
          z = (rest - y) / GRID_DIM_Y;
        sx += voxelCenterX(x);
        sy += voxelCenterY(y);
        sz += voxelCenterZ(z);
      }
      const position: Vec3 = [sx / chunk.length, sy / chunk.length, sz / chunk.length];
      const lean = horizontalDirection(position, source);
      this.chunksReleased++;
      if (chunk.length >= CHUNK_WARNING_CELLS) {
        const tick = this.tick + COLLAPSE_WARNING_TICKS;
        this.pendingChunks.push({
          tick,
          createdTick: this.tick,
          buildingId: this.buildingAt(chunk[0]),
          warnedEmitted: false,
          cells: chunk,
          position,
          lean,
          cause,
          instigator,
        });
        this.cascadeEvents++;
        // The warning event is emitted in endStep so a named member of the same building that
        // starts creaking this tick suppresses a duplicate memberId -1 overhang warning.
        continue;
      }
      const island = this.detachChunk(chunk, lean, cause, 0.8, instigator);
      if (island) islands.push(island.desc);
    }
    return islands;
  }

  /** Where the most recent island started, for the lean of whatever it leaves hanging. */
  private lastFallSource(): Vec3 {
    const last = this.islands[this.islands.length - 1];
    return last ? last.position : [0, 0, 0];
  }

  /** Seed the support search with the cell above each listed cell (x, y, z triples) that is not itself listed. */
  private seedAbove(cells: number[]) {
    if (cells.length === 0) return;
    const listed = new Set<number>();
    for (let index = 0; index < cells.length; index += 3) listed.add(cellKey(cells[index], cells[index + 1], cells[index + 2]));
    for (let index = 0; index < cells.length; index += 3) {
      const y = cells[index + 1] + 1;
      if (y >= GRID_DIM_Y) continue;
      const key = cellKey(cells[index], y, cells[index + 2]);
      if (!listed.has(key)) this.supportSeeds.push(key);
    }
  }

  private buildingAt(key: number) {
    const x = key % GRID_DIM_X,
      rest = (key - x) / GRID_DIM_X,
      y = rest % GRID_DIM_Y,
      z = (rest - y) / GRID_DIM_Y;
    this.generator.classify(x, y, z);
    return this.generator.lastBuilding;
  }

  /**
   * 0-1 breadth-first search for a load path from `seed` to the ground: a step down is free,
   * a step sideways or up costs one cell of run, and no path may run more than CANTILEVER_CELLS.
   * Returns null when supported (or when the budget runs out, which counts as supported), else
   * every cell reached. `pristine` searches the city as built (minus members already fallen).
   */
  private searchSupport(seed: number, pristine: boolean): Int32Array | null {
    const generator = this.generator,
      field = this.field,
      craters = this.craters;
    if (!this.supportScratch) {
      const buckets: Int32Array[] = [];
      for (let index = 0; index <= CANTILEVER_CELLS; index++) buckets.push(new Int32Array(SUPPORT_RESULT_CAPACITY));
      this.supportScratch = {
        keys: new Int32Array(SUPPORT_TABLE_SIZE),
        costs: new Int8Array(SUPPORT_TABLE_SIZE),
        stamps: new Uint32Array(SUPPORT_TABLE_SIZE),
        resultsNow: new Int32Array(SUPPORT_RESULT_CAPACITY),
        resultsPristine: new Int32Array(SUPPORT_RESULT_CAPACITY),
        buckets,
        bucketLen: new Int32Array(CANTILEVER_CELLS + 1),
      };
    }
    if (!this.nowBearingScratch)
      this.nowBearingScratch = {
        keys: new Int32Array(BEARING_TABLE_SIZE),
        values: new Uint8Array(BEARING_TABLE_SIZE),
        stamps: new Uint32Array(BEARING_TABLE_SIZE),
      };
    if (!this.pristineBearingScratch)
      this.pristineBearingScratch = {
        keys: new Int32Array(BEARING_TABLE_SIZE),
        values: new Uint8Array(BEARING_TABLE_SIZE),
        stamps: new Uint32Array(BEARING_TABLE_SIZE),
      };
    const scratch = this.supportScratch;
    const keys = scratch.keys,
      costs = scratch.costs,
      stamps = scratch.stamps;
    let stamp = (this.supportStamp = (this.supportStamp + 1) >>> 0);
    if (stamp === 0) {
      stamps.fill(0);
      stamp = this.supportStamp = 1;
    }
    const bucketLen = scratch.bucketLen;
    bucketLen.fill(0);
    const results = pristine ? scratch.resultsPristine : scratch.resultsNow;
    let outCount = 0;
    let seedSlot = (Math.imul(seed, 0x9e3779b1) >>> 16) & SUPPORT_TABLE_MASK;
    while (stamps[seedSlot] === stamp) seedSlot = (seedSlot + 1) & SUPPORT_TABLE_MASK;
    keys[seedSlot] = seed;
    costs[seedSlot] = 0;
    stamps[seedSlot] = stamp;
    results[outCount++] = seed;
    scratch.buckets[0][bucketLen[0]++] = seed;
    const nowTable = this.nowBearingScratch,
      pristineTable = this.pristineBearingScratch;
    const nowStamp = this.nowBearingStamp,
      pristineEpoch = this.pristineBearingEpoch;
    // Glass and foliage fill openings; they carry nothing.
    const bearing = (material: number) => material !== AIR && !isGlass(material) && material !== VoxelMat.FoliageOlive && material !== VoxelMat.FoliageDeep;
    let visited = 0;
    for (let run = 0; run <= CANTILEVER_CELLS; run++) {
      const bucket = scratch.buckets[run];
      for (let head = 0; head < bucketLen[run]; head++) {
        const key = bucket[head];
        let curSlot = (Math.imul(key, 0x9e3779b1) >>> 16) & SUPPORT_TABLE_MASK;
        while (stamps[curSlot] === stamp && keys[curSlot] !== key) curSlot = (curSlot + 1) & SUPPORT_TABLE_MASK;
        if (stamps[curSlot] !== stamp || costs[curSlot] !== run) continue;
        if (++visited > SUPPORT_SEARCH_BUDGET) return null;
        const x = key % GRID_DIM_X,
          rest = (key - x) / GRID_DIM_X,
          y = rest % GRID_DIM_Y,
          z = (rest - y) / GRID_DIM_Y;
        const cx = voxelCenterX(x),
          cz = voxelCenterZ(z);
        const ground = pristine ? streetElevationAt(cx, cz) : craters.groundHeightAt(cx, cz);
        if (voxelMinY(y) <= ground + VOXEL_SIZE_M * 0.5) return null;
        // Down first (free), then the four sides and up (one cell of run each).
        for (let step = 0; step < 6; step++) {
          let nx = x,
            ny = y,
            nz = z;
          if (step === 0) ny--;
          else if (step === 1) nx--;
          else if (step === 2) nx++;
          else if (step === 3) nz--;
          else if (step === 4) nz++;
          else ny++;
          if (nx < 0 || ny < 0 || nz < 0 || nx >= GRID_DIM_X || ny >= GRID_DIM_Y || nz >= GRID_DIM_Z) continue;
          const next = step === 0 ? run : run + 1;
          if (next > CANTILEVER_CELLS) continue;
          const neighbor = step === 0 ? key - GRID_DIM_X : step === 1 ? key - 1 : step === 2 ? key + 1 : step === 3 ? key - GRID_PLANE : step === 4 ? key + GRID_PLANE : key + GRID_DIM_X;
          let neighborSlot = (Math.imul(neighbor, 0x9e3779b1) >>> 16) & SUPPORT_TABLE_MASK;
          let known = -1;
          while (stamps[neighborSlot] === stamp) {
            if (keys[neighborSlot] === neighbor) {
              known = costs[neighborSlot];
              break;
            }
            neighborSlot = (neighborSlot + 1) & SUPPORT_TABLE_MASK;
          }
          if (known >= 0 && known <= next) continue;
          // Direct mapping bounds lookup cost even when an epoch spans thousands of edits.
          // A collision evicts an entry, never a support edge.
          const table = pristine ? pristineTable : nowTable;
          const epoch = pristine ? pristineEpoch : nowStamp;
          const slot = (Math.imul(neighbor, 0x9e3779b1) >>> 14) & BEARING_TABLE_MASK;
          let solid: boolean;
          if (table.stamps[slot] === epoch && table.keys[slot] === neighbor) solid = table.values[slot] === 1;
          else {
            solid = bearing(pristine ? generator.classify(nx, ny, nz) : field.get(nx, ny, nz));
            table.keys[slot] = neighbor;
            table.values[slot] = solid ? 1 : 0;
            table.stamps[slot] = epoch;
          }
          if (!solid) continue;
          if (known < 0) {
            keys[neighborSlot] = neighbor;
            costs[neighborSlot] = next;
            stamps[neighborSlot] = stamp;
            results[outCount++] = neighbor;
          } else costs[neighborSlot] = next;
          const length = bucketLen[next];
          if (length >= SUPPORT_RESULT_CAPACITY) return null;
          scratch.buckets[next][length] = neighbor;
          bucketLen[next] = length + 1;
        }
      }
    }
    return results.subarray(0, outCount);
  }

  /** Turn a set of loose cells (any owners) into one island now, counting the loss against their members. */
  private detachChunk(cells: number[], lean: Vec3, cause: FractureCause, kick: number, instigator: number): VoxelIsland | null {
    const generator = this.generator;
    const found: number[] = [];
    const touched = new Set<number>();
    const dirty = new Set<number>();
    for (const key of [...cells].sort((a, b) => a - b)) {
      const x = key % GRID_DIM_X,
        rest = (key - x) / GRID_DIM_X,
        y = rest % GRID_DIM_Y,
        z = (rest - y) / GRID_DIM_Y;
      const material = this.field.get(x, y, z);
      if (material === AIR || material === VoxelMat.WaterBay) continue;
      const pristine = generator.classify(x, y, z);
      const owner = generator.lastMember;
      const building = generator.lastBuilding;
      if (building >= 0 && generator.volumes[building].indestructible) continue;
      const changed = this.field.set(x, y, z, AIR);
      if (changed < 0) continue;
      dirty.add(changed);
      found.push(x, y, z, material, owner);
      if (owner >= 0 && pristine === material) this.countRemoval(owner, y, touched);
    }
    if (found.length === 0) return null;
    this.supportChanged = true;
    const lifted: number[] = [];
    for (let index = 0; index < found.length; index += 5) lifted.push(found[index], found[index + 1], found[index + 2]);
    this.seedAbove(lifted);
    // A sliver crumbles: the cleared cells already fly as cosmetic rubble.
    if (found.length / 5 < CHUNK_CRUMBLE_CELLS) {
      this.evaluateTouched(touched, [voxelCenterX(found[0]), voxelCenterY(found[1]), voxelCenterZ(found[2])], 1, 'collapse', instigator);
      return null;
    }
    const island = this.createIsland(found, [], lean, cause, kick);
    if (island && instigator >= 0) {
      island.instigator = instigator;
      island.instigatorUntilTick = this.tick + INSTIGATOR_CREDIT_TICKS;
    }
    // What the chunk carried away may fail its members in turn, and so on up the building.
    if (island) this.evaluateTouched(touched, island.position, 1, 'collapse', instigator);
    return island;
  }

  private evaluateTouched(touched: Set<number>, source: Vec3, strength: number, cause: FractureCause, instigator: number) {
    const islands: DynamicVoxelIslandDesc[] = [];
    const ordered = [...touched].sort((a, b) => a - b);
    for (const memberId of ordered) {
      if (this.generator.detached[memberId] || !this.memberFailed(memberId)) continue;
      const member = this.generator.members[memberId];
      const lean = horizontalDirection(member.center, source);
      const kick = clamp(strength * 0.9, 0.5, 6);
      const island = this.detachMember(memberId, lean, cause, kick, instigator);
      if (island) islands.push(island.desc);
    }
    return islands;
  }

  /** Fail a member (impact, winch, airstrike). Walls and floors creak for 0.6 s before dropping. */
  failMember(memberId: number, lean: Vec3, cause: FractureCause, kick = 1.5, instigator = -1) {
    if (this.generator.detached[memberId]) return null;
    return this.detachMember(memberId, lean, cause, kick, instigator);
  }

  /** True once a member has dropped or is creaking toward a drop. */
  isFailing(memberId: number) {
    return this.generator.detached[memberId] === 1 || this.pending.some((entry) => entry.memberId === this.collapseKey(memberId));
  }

  /** True when a named member of `buildingId` is already creaking or failing this tick. */
  private buildingHasPendingCollapse(buildingId: number) {
    for (const entry of this.pending) {
      const member = this.generator.members[entry.memberId];
      if (member && member.buildingId === buildingId) return true;
    }
    return false;
  }

  /** Every section currently creaking. */
  collapseWarnings() {
    return [
      ...this.pending
        .filter((entry) => entry.warned)
        .map((entry) => ({ memberId: entry.memberId, position: this.generator.members[entry.memberId].center, dropTick: entry.tick })),
      ...this.pendingChunks
        .filter((entry) => !this.buildingHasPendingCollapse(entry.buildingId))
        .map((entry) => ({ memberId: -1, position: entry.position, dropTick: entry.tick })),
    ];
  }

  /** A grouped tower tier creaks and drops as one section. */
  private collapseKey(memberId: number) {
    const group = this.generator.members[memberId].group;
    return group >= 0 ? group : memberId;
  }

  /**
   * Detach a member (or its whole group) into a dynamic island and propagate the loss of
   * support to everything resting on it.
   */
  private detachMember(memberId: number, lean: Vec3, cause: FractureCause, kick: number, instigator: number): VoxelIsland | null {
    const member = this.generator.members[memberId];
    if (member.indestructible || isAnchored(member) || this.generator.detached[memberId]) return null;
    if (needsWarning(member)) {
      this.schedule(this.collapseKey(memberId), this.tick + COLLAPSE_WARNING_TICKS, lean, cause, kick, true, instigator);
      return null;
    }
    return this.dropMember(memberId, lean, cause, kick, instigator);
  }

  /** Turn the member (or its whole group) into an island now. */
  private dropMember(memberId: number, lean: Vec3, cause: FractureCause, kick: number, instigator: number): VoxelIsland | null {
    const generator = this.generator;
    const member = generator.members[memberId];
    if (member.indestructible || isAnchored(member) || generator.detached[memberId]) return null;
    const ids: number[] = [];
    if (member.group >= 0) {
      for (let id = member.group; id < generator.members.length && generator.members[id].group === member.group; id++) {
        if (!generator.detached[id]) ids.push(id);
      }
    } else ids.push(memberId);
    const island = this.extractIsland(ids, lean, cause, kick);
    if (island && instigator >= 0) {
      island.instigator = instigator;
      island.instigatorUntilTick = this.tick + INSTIGATOR_CREDIT_TICKS;
    }
    for (const id of ids) {
      this.membersFailed++;
      const collider = this.staticColliders[id];
      if (collider) {
        this.registry.delete(collider.handle);
        this.world.removeCollider(collider, true);
        this.staticColliders[id] = null;
      }
    }
    for (const id of ids) this.propagateSupportLoss(id, lean, cause, instigator);
    return island;
  }

  private propagateSupportLoss(memberId: number, lean: Vec3, cause: FractureCause, instigator: number) {
    const generator = this.generator;
    for (const dependentId of generator.members[memberId].dependents) {
      if (generator.detached[dependentId] || this.lowered.has(dependentId)) continue;
      const dependent = generator.members[dependentId];
      if (dependent.supportRule === 'single' || !dependent.supporters.includes(memberId)) {
        this.detachMember(dependentId, lean, 'collapse', 0.4, instigator);
        continue;
      }
      if (dependent.supportRule !== 'fraction') continue;
      let total = 0,
        remaining = 0;
      const all: Vec3 = [0, 0, 0],
        kept: Vec3 = [0, 0, 0];
      for (const supporterId of dependent.supporters) {
        const supporter = generator.members[supporterId];
        const weight = supporter.supportWeight;
        total += weight;
        all[0] += supporter.center[0] * weight;
        all[2] += supporter.center[2] * weight;
        if (!generator.detached[supporterId]) {
          remaining += weight;
          kept[0] += supporter.center[0] * weight;
          kept[2] += supporter.center[2] * weight;
        }
      }
      // A rectangular frame with just two adjacent bearings left pivots over that edge.
      const edgeLoss =
        dependent.supporters.length === 4 &&
        total === 4 &&
        remaining === 2 &&
        Math.hypot(all[0] / total - kept[0] / remaining, all[2] / total - kept[2] / remaining) > 0.1;
      if (total <= 0 || (remaining >= total * 0.4 && !edgeLoss)) continue;
      let direction: Vec3 = lean;
      if (remaining > 0) {
        const tilt: Vec3 = [all[0] / total - kept[0] / remaining, 0, all[2] / total - kept[2] / remaining];
        const length = Math.hypot(tilt[0], tilt[2]);
        if (length > 0.05) direction = [tilt[0] / length, 0, tilt[2] / length];
      }
      const warned = needsWarning(dependent);
      this.schedule(
        this.collapseKey(dependentId),
        this.tick + (warned ? COLLAPSE_WARNING_TICKS : CASCADE_DELAY_TICKS),
        direction,
        cause,
        0.6,
        warned,
        instigator
      );
    }
  }

  private schedule(memberId: number, tick: number, lean: Vec3, cause: FractureCause, kick: number, warned: boolean, instigator: number) {
    if (this.pending.some((entry) => entry.memberId === memberId)) return;
    this.pending.push({ tick, memberId, lean, cause, kick, warned, instigator });
    this.pending.sort((a, b) => a.tick - b.tick || a.memberId - b.memberId);
    this.cascadeEvents++;
    const member = this.generator.members[memberId];
    if (warned) {
      const secondsUntilDrop = (tick - this.tick) * FIXED_STEP_SEC;
      this.emit({
        kind: 'collapse_warning',
        memberId,
        buildingId: member.buildingId,
        story: member.story,
        position: member.center,
        secondsUntilDrop,
        tick: this.tick,
      });
    } else this.emit({ kind: 'collapse_cascade', buildingId: member.buildingId, story: member.story, position: member.center, tick });
  }

  /** Rip a 0.8 x 0.4 x 0.8 m block out of the pavement for the Gravity Sling. */
  createPavingBlock(point: Vec3): VoxelIsland {
    const dims: [number, number, number] = [4, 2, 4];
    const voxels = new Uint8Array(dims[0] * dims[1] * dims[2]).fill(VoxelMat.Sidewalk);
    const half: Vec3 = [(dims[0] * VOXEL_SIZE_M) / 2, (dims[1] * VOXEL_SIZE_M) / 2, (dims[2] * VOXEL_SIZE_M) / 2];
    const center: Vec3 = [point[0], this.craters.groundHeightAt(point[0], point[2]) + half[1] + 0.05, point[2]];
    const mass = voxels.length * MATERIAL_PROPERTIES[VoxelMat.Sidewalk].density * VOXEL_VOLUME_M3;
    this.craters.carveSphere([point[0], center[1] - half[1], point[2]], 0.6, 0.6, (this.seed + this.nextIslandId * 977) | 0);
    return this.createLooseBlock(center, dims, voxels, half, mass, true);
  }

  warnHoist(position: Vec3, secondsUntilDrop: number) {
    this.emit({ kind: 'collapse_warning', memberId: -1, buildingId: -1, story: -1, position, secondsUntilDrop, tick: this.tick });
  }

  createCargoLoad(center: Vec3, owner: number, speed: number) {
    const dims: Vec3 = [8, 6, 12];
    const voxels = new Uint8Array(8 * 6 * 12).fill(VoxelMat.WoodPlank);
    const load = this.createLooseBlock(center, dims, voxels, [0.8, 0.6, 1.2], 2400, false);
    load.cargo = true;
    load.previousPosition = [center[0], center[1] + speed / 60, center[2]];
    load.linearVelocity = [0, -speed, 0];
    load.body.setLinvel({ x: 0, y: -speed, z: 0 }, true);
    load.creditPlayer = owner;
    load.creditUntilTick = this.tick + 240;
    return load;
  }

  private createLooseBlock(center: Vec3, dims: Vec3, voxels: Uint8Array, half: Vec3, mass: number, pavingBlock: boolean) {
    const body = this.world.createRigidBody(
      R.RigidBodyDesc.dynamic().setTranslation(center[0], center[1], center[2]).setLinearDamping(0.05).setAngularDamping(0.25).setCanSleep(true)
    );
    const islandId = this.nextIslandId++;
    const collider = this.world.createCollider(
      R.ColliderDesc.cuboid(half[0], half[1], half[2])
        .setMass(mass)
        .setFriction(0.85)
        .setRestitution(0.05)
        .setCollisionGroups(DEBRIS_GROUPS)
        .setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS)
        .setContactForceEventThreshold(CONTACT_FORCE_THRESHOLD_N),
      body
    );
    this.registry.set(collider.handle, { type: 'island', islandId });
    const desc: DynamicVoxelIslandDesc = {
      islandId,
      voxelSizeM: VOXEL_SIZE_M,
      dims,
      voxels,
      position: center,
      rotation: [0, 0, 0, 1],
      massKg: mass,
      kind: 'debris',
    };
    const originVoxel: [number, number, number] = [
      voxelIndexX(center[0] - half[0] + 0.01),
      voxelIndexY(center[1] - half[1] + 0.01),
      voxelIndexZ(center[2] - half[2] + 0.01),
    ];
    const island: VoxelIsland = {
      islandId,
      desc,
      body,
      colliders: [collider],
      shapes: [new R.Cuboid(half[0], half[1], half[2])],
      buildingId: -1,
      memberIds: [],
      originVoxel,
      createdTick: this.tick,
      quietTicks: 0,
      settled: false,
      fresh: false,
      solidCount: voxels.length,
      settledTick: -1,
      position: [center[0], center[1], center[2]],
      rotation: [0, 0, 0, 1],
      previousPosition: [center[0], center[1], center[2]],
      previousRotation: [0, 0, 0, 1],
      linearVelocity: [0, 0, 0],
      creditPlayer: -1,
      creditUntilTick: 0,
      instigator: -1,
      instigatorUntilTick: 0,
      pavingBlock,
    };
    this.islands.push(island);
    this.islandById.set(islandId, island);
    this.islandsDetached++;
    this.emit({ kind: 'island_detached', island: desc, originVoxel, buildingId: -1, memberIds: [], cause: 'impact', tick: this.tick });
    return island;
  }

  private extractIsland(ids: number[], lean: Vec3, cause: FractureCause, kick: number): VoxelIsland | null {
    const generator = this.generator;
    const idSet = new Set(ids);
    let bx0 = Infinity,
      by0 = Infinity,
      bz0 = Infinity,
      bx1 = -Infinity,
      by1 = -Infinity,
      bz1 = -Infinity;
    for (const id of ids) {
      const box = generator.members[id].box;
      bx0 = Math.min(bx0, box[0]);
      by0 = Math.min(by0, box[1]);
      bz0 = Math.min(bz0, box[2]);
      bx1 = Math.max(bx1, box[3]);
      by1 = Math.max(by1, box[4]);
      bz1 = Math.max(bz1, box[5]);
    }
    // Gather voxels with their owners.
    const found: number[] = [];
    for (let z = bz0; z < bz1; z++)
      for (let y = by0; y < by1; y++)
        for (let x = bx0; x < bx1; x++) {
          const pristine = generator.classify(x, y, z);
          const owner = generator.lastMember;
          if (owner < 0 || !idSet.has(owner)) continue;
          const material = this.field.get(x, y, z);
          if (material === AIR || (material !== pristine && pristine !== AIR)) continue;
          found.push(x, y, z, material, owner);
        }
    const dirty = new Set<number>();
    for (const id of ids) {
      generator.detached[id] = 1;
      this.field.clearDetachedMember(generator.members[id], dirty);
    }
    if (ids.length > 0) {
      this.pristineBearingEpoch = (this.pristineBearingEpoch + 1) >>> 0;
      if (this.pristineBearingEpoch === 0) {
        this.pristineBearingScratch?.stamps.fill(0);
        this.pristineBearingEpoch = 1;
      }
    }
    if (found.length === 0) return null;
    this.supportChanged = true;
    const lifted: number[] = [];
    for (let index = 0; index < found.length; index += 5) lifted.push(found[index], found[index + 1], found[index + 2]);
    this.seedAbove(lifted);
    return this.createIsland(found, ids, lean, cause, kick);
  }

  /**
   * A dynamic island from gathered cells (`found` holds x, y, z, material, owner per cell; the
   * cells are already cleared from the field). Only occupied runs become colliders.
   */
  private createIsland(found: number[], ids: number[], lean: Vec3, cause: FractureCause, kick: number): VoxelIsland | null {
    const generator = this.generator;
    let firstOwner = ids[0] ?? -1;
    let tx0 = Infinity,
      ty0 = Infinity,
      tz0 = Infinity,
      tx1 = -Infinity,
      ty1 = -Infinity,
      tz1 = -Infinity;
    for (let index = 0; index < found.length; index += 5) {
      const x = found[index],
        y = found[index + 1],
        z = found[index + 2],
        owner = found[index + 4];
      if (!ids.length && owner >= 0 && (firstOwner < 0 || owner < firstOwner)) firstOwner = owner;
      tx0 = Math.min(tx0, x);
      ty0 = Math.min(ty0, y);
      tz0 = Math.min(tz0, z);
      tx1 = Math.max(tx1, x + 1);
      ty1 = Math.max(ty1, y + 1);
      tz1 = Math.max(tz1, z + 1);
    }
    const dims: [number, number, number] = [tx1 - tx0, ty1 - ty0, tz1 - tz0];
    const voxels = new Uint8Array(dims[0] * dims[1] * dims[2]);
    let mass = 0;
    for (let index = 0; index < found.length; index += 5) {
      const x = found[index] - tx0,
        y = found[index + 1] - ty0,
        z = found[index + 2] - tz0;
      voxels[x + dims[0] * (y + dims[1] * z)] = found[index + 3];
      mass += MATERIAL_PROPERTIES[found[index + 3]].density * VOXEL_VOLUME_M3;
    }
    const center: Vec3 = [
      voxelMinX(tx0) + (dims[0] * VOXEL_SIZE_M) / 2,
      voxelMinY(ty0) + (dims[1] * VOXEL_SIZE_M) / 2,
      voxelMinZ(tz0) + (dims[2] * VOXEL_SIZE_M) / 2,
    ];
    // Big slabs and walls topple slowly; spinning a 13 m wall at debris rates sweeps it metres
    // through its neighbors before the first contact.
    const spinScale = 1 / Math.max(1, (Math.max(dims[0], dims[1], dims[2]) * VOXEL_SIZE_M) / 3);
    const swirl = (hashUnit3(tx0, ty0, tz0, this.seed) - 0.5) * 0.8 * spinScale;
    const tip = (0.9 + kick * 0.25) * spinScale;
    const linear: Vec3 = [lean[0] * (1.2 + kick), -1.0 + kick * 0.25, lean[2] * (1.2 + kick)];
    const angular: Vec3 = [lean[2] * tip, swirl, -lean[0] * tip];
    const body = this.world.createRigidBody(
      R.RigidBodyDesc.dynamic()
        .setTranslation(center[0], center[1], center[2])
        .setLinvel(linear[0], linear[1], linear[2])
        .setAngvel({ x: angular[0], y: angular[1], z: angular[2] })
        .setLinearDamping(0.05)
        .setAngularDamping(0.25)
        .setCanSleep(true)
    );
    const islandId = this.nextIslandId++;
    const colliders: R.Collider[] = [];
    const shapes: R.Cuboid[] = [];
    const buildingId = firstOwner >= 0 ? generator.members[firstOwner].buildingId : -1;
    const desc: DynamicVoxelIslandDesc = {
      islandId,
      voxelSizeM: VOXEL_SIZE_M,
      dims,
      voxels,
      position: center,
      rotation: [0, 0, 0, 1],
      massKg: mass,
      kind: mass < 400 ? 'debris' : 'building_slab',
    };
    const island: VoxelIsland = {
      islandId,
      desc,
      body,
      colliders,
      shapes,
      buildingId,
      memberIds: ids,
      originVoxel: [tx0, ty0, tz0],
      createdTick: this.tick,
      quietTicks: 0,
      settled: false,
      fresh: true,
      solidCount: found.length / 5,
      settledTick: -1,
      position: [center[0], center[1], center[2]],
      rotation: [0, 0, 0, 1],
      previousPosition: [center[0], center[1], center[2]],
      previousRotation: [0, 0, 0, 1],
      linearVelocity: linear,
      creditPlayer: -1,
      creditUntilTick: 0,
      instigator: -1,
      instigatorUntilTick: 0,
      pavingBlock: false,
    };
    this.rebuildIslandColliders(island);
    this.islands.push(island);
    this.islandById.set(islandId, island);
    this.islandsDetached++;
    this.emit({
      kind: 'island_detached',
      island: desc,
      originVoxel: [tx0, ty0, tz0],
      buildingId,
      memberIds: ids,
      cause,
      tick: this.tick,
    });
    return island;
  }

  /** Impact from a dynamic body against a static member (Rapier contact force event). */
  onContactForce(handleA: number, handleB: number, totalForce: number, direction: Vec3) {
    const a = this.registry.get(handleA),
      b = this.registry.get(handleB);
    if (!a || !b) return;
    let memberId = -1,
      otherHandle = -1;
    if (a.type === 'member' && b.type !== 'member' && b.type !== 'ground') {
      memberId = a.memberId;
      otherHandle = handleB;
    } else if (b.type === 'member' && a.type !== 'member' && a.type !== 'ground') {
      memberId = b.memberId;
      otherHandle = handleA;
    }
    if (memberId < 0 || this.generator.detached[memberId]) return;
    const member = this.generator.members[memberId];
    if (member.indestructible || isAnchored(member)) return;
    const impulse = totalForce * FIXED_STEP_SEC;
    const strength = IMPACT_STRENGTH[member.kind] * (member.group >= 0 ? 3 : 1);
    if (impulse < strength * 0.05) return;
    const other = this.world.getCollider(otherHandle);
    const body = other?.parent();
    const position: Vec3 = body ? fromRapierVector(body.translation()) : member.center;
    // Rapier reports forces after the solver has absorbed the hit, so judge the impact by the
    // body's velocity before this step. Debris resting or sliding against a wall never adds damage;
    // without this gate, piles leaning on a neighbor accumulate damage and level the block.
    const before = this.preStepVelocity(otherHandle) ?? (body ? fromRapierVector(body.linvel()) : direction);
    const speed = Math.hypot(before[0], before[1], before[2]);
    if (speed < MIN_IMPACT_SPEED) return;
    this.impactDamage[memberId] += impulse;
    let lean = horizontalDirection(before, [0, 0, 0]);
    if (lean[0] === 0 && lean[2] === 0) lean = horizontalDirection(member.center, position);
    if (this.impactDamage[memberId] >= strength) {
      this.failMember(memberId, lean, 'impact', clamp(impulse / strength, 0.3, 1.5));
      return;
    }
    if (impulse >= strength * 0.3 && this.tick - this.lastPunchTick[memberId] >= 8) {
      this.lastPunchTick[memberId] = this.tick;
      const box = member.box;
      const point: Vec3 = [
        clamp(position[0], voxelMinX(box[0]), voxelMinX(box[3])),
        clamp(position[1], voxelMinY(box[1]), voxelMinY(box[4])),
        clamp(position[2], voxelMinZ(box[2]), voxelMinZ(box[5])),
      ];
      this.carveSphere(
        {
          kind: 'sphere',
          center: point,
          radiusM: clamp(impulse / strength, 0.5, 1.2),
          strength: 2.2,
          seed: (this.tick * 131 + memberId) | 0,
          exposeStuds: true,
        },
        'impact'
      );
    }
  }

  /** Velocity of a collider's body at the start of the tick (islands here, vehicles via `vehicleVelocity`). */
  private preStepVelocity(handle: number): Vec3 | null {
    const owner = this.registry.get(handle);
    if (!owner) return null;
    if (owner.type === 'island') return this.islandById.get(owner.islandId)?.linearVelocity ?? null;
    return this.vehicleVelocity ? this.vehicleVelocity(owner) : null;
  }

  /** Static winch tension on a member; returns true when it rips out. */
  loadMember(memberId: number, force: number, direction: Vec3) {
    if (this.generator.detached[memberId]) return false;
    const member = this.generator.members[memberId];
    if (member.indestructible) return false;
    if (force < WINCH_CAPACITY[member.kind] * (member.group >= 0 ? 3 : 1)) return false;
    this.failMember(memberId, horizontalDirection(direction, [0, 0, 0]), 'winch', 2);
    return this.isFailing(memberId);
  }

  /** Fail every member whose box intersects a vertical column (overhead strike), splitting towers. */
  failColumn(x: number, z: number, radius: number, bottomY: number, bias: Vec3, instigator = -1) {
    const failed: number[] = [];
    for (const member of this.generator.members) {
      if (this.generator.detached[member.id] || member.indestructible || isAnchored(member)) continue;
      const box = member.box;
      if (voxelMinY(box[4]) < bottomY) continue;
      const nx = clamp(x, voxelMinX(box[0]), voxelMinX(box[3])),
        nz = clamp(z, voxelMinZ(box[2]), voxelMinZ(box[5]));
      if (Math.hypot(nx - x, nz - z) > radius) continue;
      failed.push(member.id);
    }
    for (const id of failed) {
      const member = this.generator.members[id];
      const away = horizontalDirection(member.center, [x, 0, z]);
      const lean = horizontalDirection([away[0] + bias[0], 0, away[2] + bias[2]], [0, 0, 0]);
      this.failMember(id, lean, 'airstrike', 3, instigator);
    }
    return failed.length;
  }

  /** Member id of the structure voxel at a world point, or -1. */
  memberAtPoint(point: Vec3) {
    const id = this.generator.memberAt(voxelIndexX(point[0]), voxelIndexY(point[1]), voxelIndexZ(point[2]));
    return id >= 0 && !this.generator.detached[id] ? id : -1;
  }

  reactivateIsland(island: VoxelIsland) {
    if (!island.settled) return;
    island.settled = false;
    island.quietTicks = 0;
    island.body.setBodyType(R.RigidBodyType.Dynamic, true);
  }

  private rebuildIslandColliders(island: VoxelIsland) {
    for (const collider of island.colliders) {
      this.registry.delete(collider.handle);
      this.world.removeCollider(collider, true);
    }
    island.colliders.length = island.shapes.length = 0;
    partitionIsland(island.desc, (center, half, count) => {
      const collider = this.world.createCollider(
        R.ColliderDesc.cuboid(...half).setTranslation(...center)
          .setMass(island.desc.massKg * count / island.solidCount)
          .setFriction(0.85).setRestitution(0.05)
          .setCollisionGroups(island.fresh ? FRESH_DEBRIS_GROUPS : DEBRIS_GROUPS)
          .setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS)
          .setContactForceEventThreshold(CONTACT_FORCE_THRESHOLD_N),
        island.body
      );
      this.registry.set(collider.handle, { type: 'island', islandId: island.islandId });
      island.colliders.push(collider);
      island.shapes.push(new R.Cuboid(...half));
    });
  }

  /** Clip the operation to local voxel bounds, then apply the same falloff and material rules as the city. */
  private carveIslands(op: VoxelCarveSphereOp | VoxelCarveBeamOp) {
    let total = 0;
    for (const island of [...this.islands]) {
      const { dims, voxels, voxelSizeM: size } = island.desc;
      const start = islandLocalPoint(island, op.kind === 'sphere' ? op.center : op.start);
      const end = op.kind === 'sphere' ? start : islandLocalPoint(island, op.end);
      const reach = op.radiusM * (op.kind === 'sphere' ? 1.32 : 1.08);
      const low = start.map((a, i) => Math.max(0, Math.floor((Math.min(a, end[i]) - reach) / size + dims[i] / 2)));
      const high = start.map((a, i) => Math.min(dims[i], Math.ceil((Math.max(a, end[i]) + reach) / size + dims[i] / 2)));
      if (low.some((a, i) => a >= high[i])) continue;
      const before = island.solidCount;
      for (let z = low[2]; z < high[2]; z++) for (let y = low[1]; y < high[1]; y++) for (let x = low[0]; x < high[0]; x++) {
        const index = x + dims[0] * (y + dims[1] * z);
        const material = voxels[index];
        if (!material) continue;
        const local: Vec3 = [(x + 0.5 - dims[0] / 2) * size, (y + 0.5 - dims[1] / 2) * size, (z + 0.5 - dims[2] / 2) * size];
        const { distance } = pointSegmentDistance(local, start, end);
        if (distance > reach) continue;
        const seed = op.kind === 'sphere' ? op.seed : 0x5eed;
        const noise = hashUnit3(x + island.originVoxel[0], y + island.originVoxel[1], z + island.originVoxel[2], seed);
        const resistance = Math.min(STRUCTURAL_RESISTANCE_CAP, MATERIAL_PROPERTIES[material].strength);
        if (op.kind === 'sphere') {
          const radius = op.radiusM * (0.78 + 0.34 * noise);
          if (isGlass(material) ? distance >= 1.3 * radius :
              distance >= radius || op.strength * (1 - 0.65 * (distance / radius) ** 2) < resistance) continue;
        } else if (distance > op.radiusM * (0.94 + 0.12 * noise) || op.strength < resistance * 0.5) continue;
        voxels[index] = AIR;
        island.solidCount--;
        island.desc.massKg -= MATERIAL_PROPERTIES[material].density * VOXEL_VOLUME_M3;
      }
      if (before === island.solidCount) continue;
      total += before - island.solidCount;
      if (!island.solidCount) this.removeIsland(island);
      else {
        this.rebuildIslandColliders(island);
        this.emit({ kind: 'island_carved', islandId: island.islandId, voxels, tick: this.tick });
      }
    }
    if (total) this.world.updateSceneQueries();
    return total;
  }

  private settle(island: VoxelIsland) {
    island.settled = true;
    island.body.setLinvel({ x: 0, y: 0, z: 0 }, false);
    island.body.setAngvel({ x: 0, y: 0, z: 0 }, false);
    island.body.setBodyType(R.RigidBodyType.Fixed, false);
    if (island.fresh) {
      island.fresh = false;
      for (const collider of island.colliders) collider.setCollisionGroups(DEBRIS_GROUPS);
    }
    island.settledTick = this.tick;
    island.linearVelocity = [0, 0, 0];
    this.emit({ kind: 'island_settled', islandId: island.islandId, position: island.position, rotation: island.rotation, tick: this.tick });
  }

  private removeIsland(island: VoxelIsland) {
    for (const collider of island.colliders) this.registry.delete(collider.handle);
    this.world.removeRigidBody(island.body);
    this.islandById.delete(island.islandId);
    const index = this.islands.indexOf(island);
    if (index >= 0) this.islands.splice(index, 1);
    this.emit({ kind: 'island_removed', islandId: island.islandId, tick: this.tick });
  }

  /** Record each moving island's velocity right before the Rapier step, after weapon pushes. */
  capturePreStepVelocities() {
    for (const island of this.islands) if (!island.settled) island.linearVelocity = fromRapierVector(island.body.linvel());
  }

  /** Lower the two pier leaves around the surviving outer bents. Shift only surviving
   * columns, preserving player-made holes and the same grid for movement and rendering. */
  private advanceHinges() {
    for (const [id, hinge] of this.hinges) {
      const member = this.generator.members[id];
      const [x0, y0, z0, x1, y1, z1] = member.box;
      const sign = (member as StructuralMemberDef & { hinge: number }).hinge;
      const progress = Math.min(1, (this.tick - hinge.start) / 24);
      const drop = 1.6 * progress * progress;
      for (let x = x0; x < x1; x++) {
        const along = sign > 0 ? x - x0 + 0.5 : x1 - x - 0.5;
        const offset = Math.round((drop * along) / (x1 - x0) / VOXEL_SIZE_M);
        const delta = offset - hinge.offsets[x - x0];
        if (delta <= 0) continue;
        hinge.offsets[x - x0] = offset;
        for (let z = z0; z < z1; z++)
          for (let y = y0 + delta; y < y1; y++) {
            const material = this.field.get(x, y, z);
            if (!material || material === VoxelMat.WaterBay) continue;
            if ('lowerDeckCell' in this.field && typeof this.field.lowerDeckCell === 'function') {
              this.field.lowerDeckCell(x, y, z, delta, material);
              this.supportChanged = true;
            } else {
              this.field.set(x, y, z, AIR);
              this.field.set(x, y - delta, z, material);
            }
          }
      }
      const collider = this.staticColliders[id];
      const angle = -sign * Math.atan(drop / 4);
      collider?.setTranslation({ x: member.center[0], y: 2.6 - drop / 2, z: member.center[2] });
      collider?.setRotation({ x: 0, y: 0, z: Math.sin(angle / 2), w: Math.cos(angle / 2) });
      if (progress === 1) this.hinges.delete(id);
    }
  }

  /** Copy body transforms before the Rapier step so snapshots can interpolate. */
  beginStep(tick: number) {
    this.tick = tick;
    for (const island of this.islands) {
      island.previousPosition = island.position;
      island.previousRotation = island.rotation;
    }
  }

  /** After the Rapier step: cascades, fresh grace, settling, culling. Returns NaN count. */
  endStep(): number {
    let invalid = 0;
    this.advanceHinges();
    while (this.pending.length > 0 && this.pending[0].tick <= this.tick) {
      const entry = this.pending.shift()!;
      if (this.generator.detached[entry.memberId]) continue;
      const member = this.generator.members[entry.memberId];
      if ('hinge' in member && !this.lowered.has(member.id) && member.supporters.filter((id) => this.generator.detached[id]).length >= 2) {
        this.lowered.add(member.id);
        this.hinges.set(member.id, { start: this.tick, offsets: new Int8Array(member.box[3] - member.box[0]) });
        continue;
      }
      this.hinges.delete(member.id);
      if (entry.warned) this.dropMember(entry.memberId, entry.lean, entry.cause, entry.kick, entry.instigator);
      else this.detachMember(entry.memberId, entry.lean, entry.cause, entry.kick, entry.instigator);
    }
    for (const chunk of this.pendingChunks) {
      if (chunk.warnedEmitted) continue;
      chunk.warnedEmitted = true;
      if (this.buildingHasPendingCollapse(chunk.buildingId)) continue;
      this.emit({
        kind: 'collapse_warning',
        memberId: -1,
        buildingId: chunk.buildingId,
        story: -1,
        position: chunk.position,
        secondsUntilDrop: (chunk.tick - chunk.createdTick) * FIXED_STEP_SEC,
        tick: chunk.createdTick,
      });
    }
    while (this.pendingChunks.length > 0 && this.pendingChunks[0].tick <= this.tick) {
      const chunk = this.pendingChunks.shift()!;
      this.detachChunk(chunk.cells, chunk.lean, chunk.cause, 0.6, chunk.instigator);
    }
    // Whatever just fell may have carried the support of what stood on it.
    if (this.supportSeeds.length > 0) this.releaseUnsupported(this.lastFallSource(), 'collapse', -1);
    if (this.supportChanged) {
      this.field.afterCollapse();
      this.supportChanged = false;
    }
    let active = 0;
    for (let index = this.islands.length - 1; index >= 0; index--) {
      const island = this.islands[index];
      if (island.settled) continue;
      const position = fromRapierVector(island.body.translation());
      const rotation = fromRapierRotation(island.body.rotation());
      const velocity = fromRapierVector(island.body.linvel());
      if (!isFiniteVec3(position) || !isFiniteQuat(rotation) || !isFiniteVec3(velocity)) {
        invalid++;
        this.removeIsland(island);
        continue;
      }
      island.position = position;
      island.rotation = rotation;
      const speed = Math.hypot(velocity[0], velocity[1], velocity[2]);
      const before = island.linearVelocity;
      const speedBefore = Math.hypot(before[0], before[1], before[2]);
      const speedCap = Math.min(
        island.creditUntilTick >= this.tick ? MAX_THROWN_DEBRIS_SPEED : MAX_DEBRIS_SPEED,
        Math.max(speedBefore, 1) + MAX_CONTACT_SPEED_GAIN
      );
      if (speed > speedCap) {
        const scale = speedCap / speed;
        velocity[0] *= scale;
        velocity[1] *= scale;
        velocity[2] *= scale;
        island.body.setLinvel({ x: velocity[0], y: velocity[1], z: velocity[2] }, true);
        this.velocityClamps++;
      }
      const spin = island.body.angvel();
      const spinSpeed = Math.hypot(spin.x, spin.y, spin.z);
      if (spinSpeed > MAX_DEBRIS_ANGULAR_SPEED) {
        const scale = MAX_DEBRIS_ANGULAR_SPEED / spinSpeed;
        island.body.setAngvel({ x: spin.x * scale, y: spin.y * scale, z: spin.z * scale }, true);
      }
      island.linearVelocity = velocity;
      if (island.fresh && this.tick - island.createdTick >= FRESH_GRACE_TICKS && !this.overlapsSolid(island)) {
        island.fresh = false;
        for (const collider of island.colliders) collider.setCollisionGroups(DEBRIS_GROUPS);
      }
      if (position[1] < -12 || Math.abs(position[0]) > 130 || position[2] < -140 || position[2] > 110) {
        this.removeIsland(island);
        continue;
      }
      const angular = island.body.angvel();
      const quiet =
        velocity[0] * velocity[0] + velocity[1] * velocity[1] + velocity[2] * velocity[2] < 0.04 &&
        angular.x * angular.x + angular.y * angular.y + angular.z * angular.z < 0.04;
      island.quietTicks = quiet ? island.quietTicks + 1 : 0;
      if (island.creditUntilTick < this.tick && (island.quietTicks >= SETTLE_QUIET_TICKS || island.body.isSleeping())) {
        this.settle(island);
        continue;
      }
      active++;
    }
    // Leave rows for fine architecture, off-map city views, traffic and fountains.
    const limit = this.islandLimit;
    if (active > limit) {
      const movers = this.islands.filter((island) => !island.settled).sort((a, b) => a.createdTick - b.createdTick || a.islandId - b.islandId);
      // Capacity pressure must never freeze flying pieces in mid-air.
      movers.sort((a, b) => Number(a.solidCount >= MIN_RESTING_CELLS) - Number(b.solidCount >= MIN_RESTING_CELLS));
      for (let index = 0; index < active - limit; index++) this.removeIsland(movers[index]);
    }
    const resting = this.islands.filter((island) => island.settled);
    let bytes = resting.reduce((sum, island) => sum + island.desc.voxels.byteLength, 0);
    if (resting.length > MAX_RESTING_ISLANDS || bytes > MAX_RESTING_BYTES) {
      resting.sort((a, b) => Number(a.solidCount >= MIN_RESTING_CELLS) - Number(b.solidCount >= MIN_RESTING_CELLS)
        || a.settledTick - b.settledTick || a.islandId - b.islandId);
      for (let i = 0; resting.length - i > MAX_RESTING_ISLANDS || bytes > MAX_RESTING_BYTES; i++) {
        bytes -= resting[i].desc.voxels.byteLength;
        this.removeIsland(resting[i]);
      }
    }
    return invalid;
  }

  /** Re-test a known obstruction at its current pose. Collider identities change on a recut. */
  private readonly blockers = new WeakMap<VoxelIsland, { part: R.Collider; other: R.Collider }>();

  private overlapsSolid(island: VoxelIsland) {
    const previous = this.blockers.get(island);
    if (previous) {
      const index = island.colliders.indexOf(previous.part);
      if (index >= 0 && previous.other.isValid() &&
          previous.other.intersectsShape(island.shapes[index], previous.part.translation(), previous.part.rotation())) return true;
      this.blockers.delete(island);
    }
    if (!island.colliders.length) return false;

    // One broad phase per island. Circumscribed spheres enclose the boxes at every orientation.
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    const parts = island.colliders.map((part, index) => {
      const center = part.translation();
      const shape = island.shapes[index];
      const half = shape.halfExtents;
      const radius = Math.hypot(half.x, half.y, half.z);
      x0 = Math.min(x0, center.x - radius);
      y0 = Math.min(y0, center.y - radius);
      z0 = Math.min(z0, center.z - radius);
      x1 = Math.max(x1, center.x + radius);
      y1 = Math.max(y1, center.y + radius);
      z1 = Math.max(z1, center.z + radius);
      return { part, shape, center, radius };
    });
    const candidates: R.Collider[] = [];
    this.world.collidersWithAabbIntersectingAabb(
      { x: (x0 + x1) / 2, y: (y0 + y1) / 2, z: (z0 + z1) / 2 },
      { x: (x1 - x0) / 2, y: (y1 - y0) / 2, z: (z1 - z0) / 2 },
      (other) => {
        const groups = other.collisionGroups();
        if (((groups >>> 16) & SOLID_OVERLAP_QUERY_GROUPS) && (groups & (SOLID_OVERLAP_QUERY_GROUPS >>> 16)) &&
            other.parent() !== island.body) candidates.push(other);
        return true;
      }
    );
    candidates.sort((a, b) => a.handle - b.handle);
    for (const other of candidates) {
      const position = other.translation();
      const half = other.halfExtents();
      const extent = Math.hypot(half.x, half.y, half.z);
      for (const { part, shape, center, radius } of parts) {
        if ((position.x - center.x) ** 2 + (position.y - center.y) ** 2 + (position.z - center.z) ** 2 > (extent + radius) ** 2) continue;
        if (other.intersectsShape(shape, center, part.rotation())) {
          this.blockers.set(island, { part, other });
          return true;
        }
      }
    }
    return false;
  }

  get activeIslandCount() {
    let count = 0;
    for (const island of this.islands) if (!island.settled) count++;
    return count;
  }

  get pendingCollapseCount() {
    return this.pending.length + this.pendingChunks.length;
  }

  hashInto(hasher: StateHasher) {
    hasher.addInteger(this.field.voxelsRemoved);
    hasher.addInteger(this.field.materializedChunkCount);
    hasher.addNumber(this.craters.checksum);
    hasher.addInteger(this.railSegmentsBroken);
    hasher.addInteger(this.membersFailed);
    hasher.addInteger(this.pending.length);
    hasher.addInteger(this.pendingChunks.length);
    hasher.addInteger(this.chunksReleased);
    hasher.addInteger(this.islands.length);
    for (const island of this.islands) {
      hasher.addInteger(island.islandId);
      hasher.addVec3(island.position);
      hasher.addVec3(island.rotation);
      hasher.addBoolean(island.settled);
      hasher.addInteger(island.solidCount);
      hasher.addBoolean(!!island.cargo);
      if (island.cargo) {
        hasher.addVec3(island.linearVelocity);
        hasher.addInteger(island.creditPlayer);
        hasher.addInteger(island.creditUntilTick);
        hasher.addInteger(island.instigator);
        hasher.addInteger(island.instigatorUntilTick);
      }
    }
  }
}

/** Foundations, retaining walls and piles sit in the ground: they lose voxels but never detach. */
export function isAnchored(member: StructuralMemberDef) {
  return member.supportRule === 'ground';
}

/** Split a set of cell keys into face-connected chunks, each sorted, in ascending order of first cell. */
function connectedChunks(cells: Set<number>): number[][] {
  const chunks: number[][] = [];
  const left = new Set(cells);
  for (const start of [...cells].sort((a, b) => a - b)) {
    if (!left.has(start)) continue;
    left.delete(start);
    const chunk = [start];
    for (let head = 0; head < chunk.length; head++) {
      const key = chunk[head];
      for (const neighbor of [key - 1, key + 1, key - GRID_DIM_X, key + GRID_DIM_X, key - GRID_PLANE, key + GRID_PLANE]) {
        if (!left.has(neighbor)) continue;
        left.delete(neighbor);
        chunk.push(neighbor);
      }
    }
    chunks.push(chunk.sort((a, b) => a - b));
  }
  return chunks;
}

/** Unit horizontal direction from `from` toward `to`; zero vector when coincident. */
export function horizontalDirection(to: Vec3, from: Vec3): Vec3 {
  const dx = to[0] - from[0],
    dz = to[2] - from[2];
  const length = Math.hypot(dx, dz);
  return length > 1e-6 ? [dx / length, 0, dz / length] : [0, 0, 0];
}
