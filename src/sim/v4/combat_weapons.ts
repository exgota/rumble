/**
 * Weapons and combat for Rumble v4: the six PvP weapons (Rocket Launcher, Carbine, Thermal Cutter,
 * Frag Mortar, Gravity Sling, Portal Ring), the Solo Sandbox toys (Deep Bore, Faultline, Winch,
 * Vortex, Overhead Strike) and the two sticky C4 breach charges. Shared explosion and world ray
 * queries live here too.
 *
 * Every shot goes exactly where the center mark points: no spread, aim mode or movement penalty.
 * Everything runs inside the fixed 60 Hz tick and iterates entities in a stable order, so the
 * combat state is part of the deterministic replay hash.
 */
import { BlastCanister, CANISTER_BLAST, CanisterSystem, contactSpeed, type CanisterOwner, type ObjectTag } from './canisters.ts';
import { GantryCrane } from './environment_drops.ts';
import { islandCell } from './island_geometry.ts';
import R from '@dimforge/rapier3d-compat';
import {
  VOXEL_SIZE_M,
  WEAPON_CATALOG,
  type HitmarkerKind,
  type KoCause,
  type LoadoutSlot,
  type V4C4Event,
  type V4C4EventKind,
  type V4MatchMode,
  type Quat,
  type V4WeaponId,
  type Vec3,
} from '../../shared/v4_protocol.ts';
import { APEX_TUNING, addVelocity, applyKnockback, bodyCenter, bodyHeight, boxOverlapsSolid, eyePosition, placeMover, type MovementEnvironment } from './apex_movement.ts';
import type { StateHasher } from './deterministic_random.ts';
import type { FractureCause, FractureSystem, VoxelIsland } from './fracture.ts';
import { QUERY_DYNAMIC_GROUPS, type ColliderOwner, type ColliderRegistry } from './physics_registry.ts';
import type {
  C4Charge,
  ChargeMount,
  CombatEvent,
  PortalEnd,
  ProjectileKind,
  PropClass,
  SlingTarget,
  V4PlayerInput,
  V4PlayerRuntime,
  V4RenderSnapshot,
  WinchAnchor,
} from './simulation_types.ts';
import { ORDNANCE_DIMENSIONS, PROJECTILE_COLLISION_RADIUS_M } from './ordnance_dimensions.ts';
import { BAY_WATER_SURFACE_Y, isBayWater, streetSlopeAt } from './terrain.ts';
import {
  CABLE_CAR_DIMENSIONS,
  CYBERCAB_DIMENSIONS,
  type CableCar,
  type CrashTestDummy,
  type Cybercab,
  type TrafficEvent,
  type TrafficSystem,
} from './traffic_ragdoll.ts';
import {
  MATERIAL_PROPERTIES,
  voxelCenterX,
  voxelCenterY,
  voxelCenterZ,
  voxelIndexX,
  voxelIndexY,
  voxelIndexZ,
  voxelMinX,
  voxelMinY,
  voxelMinZ,
  type CraterField,
  type VoxelField,
} from './voxel_field.ts';
import {
  FIXED_STEP_SEC,
  TICKS_PER_SECOND,
  addScaledVec3,
  addVec3,
  clamp,
  copyVec3,
  crossVec3,
  distanceVec3,
  dotVec3,
  fromRapierRotation,
  fromRapierVector,
  lengthVec3,
  lerpVec3,
  normalizeVec3,
  pointSegmentDistance,
  quatMultiply,
  quatNormalize,
  rayIntersectsBox,
  rotateVec3,
  scaleVec3,
  subtractVec3,
  viewDirection,
} from './vector_math.ts';

export const WEAPON_TUNING = {
  rocket: {
    speed: 40,
    craterRadius: 1.6,
    strength: 3.0,
    blastRadius: 4,
    splashDamage: 85,
    knockback: 14,
    selfDamageMax: 20,
    /** Grounded direct hit: heavy damage and launch, but not a KO against 140 effective HP. */
    directDamage: 115,
    directKnockback: 14,
    lifetimeSec: 8,
    reloadShellSec: 0.65,
  },
  /** Seconds continuously clear of ground, walls and mantles before a direct hit is an airshot KO. */
  airshot: { minAirborneSec: 0.2 },
  carbine: {
    bodyDamage: 28,
    headDamage: 40,
    headHeightM: 0.32,
    range: 140,
    shieldBreakShove: 5,
    reloadSec: 1.35,
    /** A round removes the 20 cm cell it strikes: this radius reaches that cell's centre and no neighbour's. */
    holeRadiusM: 0.17,
    /** Fine-cell chip and scorch left by a round that does not yet remove the cell. */
    chipRadiusM: 0.12,
    /** Material strength up to which one round holes a cell, and up to which two rounds do. Stronger only sparks. */
    softStrength: 1.25,
    toughStrength: 3.0,
  },
  cutter: {
    range: 9,
    damage: 20,
    pulseSec: 0.08,
    /** Wide enough to take every 20 cm cell the beam line passes through (half a cell diagonal is 0.141 m). */
    cutRadius: 0.17,
    depthM: 0.6,
    strength: 3.5,
    maxHeatSec: 1.6,
    coolLockSec: 1.2,
    /** Heat gain while the beam bites nothing (punched through into open air). */
    idleHeatScale: 0.15,
    /** Punched through: the next pulses widen the hole round the last cut, up to this radius. */
    rimRadiusM: 0.42,
    rimBites: 5,
    /** Kerf spacing along a sweep between pulses, and the longest jump still cut as one slot. */
    sweepStepM: 0.12,
    sweepMaxM: 0.9,
  },
  mortar: {
    speed: 24,
    gravity: 15.24,
    restitution: 0.45,
    tangentialKeep: 0.7,
    fuseSec: 0.55,
    craterRadius: 2.0,
    strength: 4.2,
    blastRadius: 5,
    splashDamage: 100,
    knockback: 14,
    directDamage: 140,
    lifetimeSec: 8,
    reloadSec: 1.65,
  },
  portal: {
    range: 40,
    halfWidth: ORDNANCE_DIMENSIONS.portalAperture.halfWidthM,
    halfHeight: ORDNANCE_DIMENSIONS.portalAperture.halfHeightM,
    /** How far a footprint that overhangs an edge may slide onto solid wall, and the search step. */
    slideM: 0.8,
    slideStepM: 0.1,
    /** Footprint test depths: solid this far behind the plane, open air this far in front. */
    backingDepthM: 0.15,
    clearanceM: 0.15,
    exitScale: 1.15,
    reentryCooldownSec: 0.35,
    lifetimeSec: 12,
    creditSec: 4,
  },
  sling: {
    range: 14,
    minDistanceM: 2,
    maxDistanceM: 8,
    defaultDistanceM: 4,
    distanceStepM: 0.5,
    pavingLiftSec: 0.5,
    recoverSec: 0.45,
    /** Speed toward the target needed for a clean hit; slower contact only shoves. */
    cleanHitSpeed: 12,
    holdGain: 9,
    maxHoldSpeed: 30,
    creditSec: 4,
    thrownSec: 3,
    slabMassKg: 150,
    maxLiftMassKg: 12000,
    classes: {
      canister: { liftSec: 0.12, throwSpeed: 30, damage: 25 },
      sign: { liftSec: 0.15, throwSpeed: 32, damage: 75 },
      slab: { liftSec: 0.3, throwSpeed: 26, damage: 110 },
      cybercab: { liftSec: 0.55, throwSpeed: 20, damage: 140 },
    },
  },
  breachCharge: {
    slots: 2,
    sandboxMaxDeployed: 24,
    throwSpeed: 18,
    gravity: 9.81,
    armSec: 0.6,
    holdSec: 0.35,
    rechargeSec: 12,
    craterRadius: 1.2,
    strength: 5.5,
    blastRadius: 3,
    damage: 110,
    knockback: 14,
    selfDamageScale: 0.5,
    postRadius: 1.2,
    /** The shoot-to-defuse sphere: encloses the rendered brick and its detonator cap. */
    tabRadius: ORDNANCE_DIMENSIONS.breachCharge.hitRadiusM,
    flightSec: 6,
  },
  deepBore: { speed: 40, depthM: 3, boreRadius: 0.35, craterRadius: 2.4, strength: 4.5, blastRadius: 4, damage: 100, knockback: 14, lifetimeSec: 4 },
  faultline: { speed: 40, spreadRad: 0.1, craterRadius: 1.4, strength: 3.5, blastRadius: 3, damage: 60, knockback: 10, lifetimeSec: 4 },
  winch: { range: 40, stiffness: 6e4, maxForce: 6e5, lifetimeSec: 8, restFraction: 0.55, maxDeltaVPerTick: 1.5 },
  vortex: { range: 25, radius: 10, pullSec: 2.0, pullSpeed: 9, swirlSpeed: 6, flingSpeed: 26, flingLift: 6, damage: 15, maxRubble: 8 },
  airstrike: { range: 90, delaySec: 1.5, columnRadius: 3.2, beamRadius: 2.0, damage: 120, knockback: 22, blastRadius: 4.6 },
  /** Cybercab and cable car damage from rounds and cutter pulses (blasts wreck at once). */
  vehicle: {
    bulletDamage: 1,
    cutterDamage: 1.5,
    cabWreckDamage: 8,
    carDerailDamage: 30,
    bulletDentM: 0.12,
    cutterDentM: 0.17,
    /** Speed a round or pulse adds to a loose wreck at the point struck. */
    bulletShoveMps: 0.3,
    cutterShoveMps: 0.15,
    /** Spin (rad/s per unit blast strength at the blast centre) that tips a blasted Cybercab over. */
    blastSpin: 1.4,
  },
} as const;

const CATALOG_BY_ID = new Map(WEAPON_CATALOG.map((entry) => [entry.id, entry]));
export const weaponEntry = (id: V4WeaponId) => CATALOG_BY_ID.get(id)!;
export const SLOT_ORDER: readonly LoadoutSlot[] = ['primary', 'secondary'];
/** Seconds to reload: a whole magazine, except the launcher which loads one rocket at a time. */
export const WEAPON_RELOAD_SEC: Partial<Record<V4WeaponId, number>> = {
  rocket_launcher: WEAPON_TUNING.rocket.reloadShellSec,
  kinetic_carbine: WEAPON_TUNING.carbine.reloadSec,
  frag_mortar: WEAPON_TUNING.mortar.reloadSec,
};
export const DRAW_SEC = 0.22;
const DUMMY_MASS_KG = 70;

/** Seconds to ticks (rounded up, at least one). */
export const ticksFor = (seconds: number) => Math.max(1, Math.ceil(seconds * TICKS_PER_SECOND - 1e-9));
const copyQuat = (q: Quat): Quat => [q[0], q[1], q[2], q[3]];
/** A traversal that turns the view by more than this carries the turn onto stale input yaw. */
const PORTAL_YAW_CARRY_MIN_RAD = 0.35;
/** Longest a client may keep sending its pre-portal yaw before the carry lapses. */
const PORTAL_YAW_CARRY_SEC = 5;

/**
 * Footprint samples of a portal opening as (angle, fraction of the radius): the centre, an inner
 * ring and the rim. Rim samples lie about 12 cm apart, closer than one 20 cm cell, so no gap in the
 * backing can fall between two of them.
 */
const PORTAL_FOOTPRINT: readonly (readonly [number, number])[] = [
  [0, 0],
  ...Array.from({ length: 12 }, (_, k) => [(k * Math.PI) / 6, 0.6] as const),
  ...Array.from({ length: 48 }, (_, k) => [(k * Math.PI) / 24, 0.97] as const),
];
const quatConjugate = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];

export interface Projectile {
  id: number;
  kind: ProjectileKind;
  weapon: V4WeaponId;
  owner: number;
  /** Enemy whose portal turned this shot around, else -1. */
  redirectedBy: number;
  position: Vec3;
  previousPosition: Vec3;
  velocity: Vec3;
  gravity: number;
  spawnTick: number;
  expireTick: number;
  lastPortalTick: number;
  portalBoostSpent: boolean;
  /** Mortar shells: tick of the burst, set by the first bounce. */
  fuseTick: number;
}

/** A prop in flight from the Gravity Sling. */
export interface ThrownProp {
  owner: number;
  propClass: PropClass;
  untilTick: number;
  /** Players already hit by this throw. */
  hit: Set<number>;
}

interface WinchCable {
  id: number;
  owner: number;
  a: WinchAnchor;
  b: WinchAnchor;
  restLength: number;
  startTick: number;
  tensionN: number;
}

interface Vortex {
  id: number;
  owner: number;
  center: Vec3;
  startTick: number;
  stage: 'pull' | 'fling';
  rubbleReactivated: number;
  islands: number[];
  cabs: number[];
  dummies: number[];
  players: number[];
}

interface Airstrike {
  id: number;
  owner: number;
  position: Vec3;
  strikeTick: number;
}

export type WorldRayHitType = 'voxel' | 'ground' | 'water' | 'player' | 'body';

export interface WorldRayHit {
  type: WorldRayHitType;
  distance: number;
  point: Vec3;
  normal: Vec3;
  playerIndex: number;
  owner: ColliderOwner | CanisterOwner | { type: 'shackle' } | null;
  collider: R.Collider | null;
  material: number;
}

export interface RayQueryOptions {
  ignorePlayer?: number;
  /** Also skip this player's teammates. */
  ignoreAlliesOf?: number;
  players?: boolean;
  bodies?: boolean;
  water?: boolean;
  /** Skip one dynamic body (the prop a grappling player is carrying). */
  ignoreBody?: R.RigidBody | null;
  /**
   * Sweep a sphere of this radius instead of a ray (projectiles). Players are boxes grown by the
   * radius; voxels, street and bodies are tested by the centre ray and eight parallel rays round
   * the sphere's rim. `distance` is how far the centre travels before contact; `point` is the
   * contact itself.
   */
  radius?: number;
}

/** Rim rays of a swept sphere: eight directions round the circle perpendicular to travel. */
const SWEEP_RIM = Array.from({ length: 8 }, (_, index) => [Math.cos((index * Math.PI) / 4), Math.sin((index * Math.PI) / 4)] as const);

export interface DamageOptions {
  structural?: boolean;
  critical?: boolean;
  airshot?: boolean;
}

/** What weapons need from the simulation. */
export interface CombatHost {
  readonly layout: import('./terrain.ts').CityLayout;
  readonly liveTick: number;
  crushUnderLoad(point: Vec3, owner: number, speed: number): void;
  readonly tick: number;
  readonly mode: V4MatchMode;
  readonly seed: number;
  readonly world: R.World;
  readonly fracture: FractureSystem;
  readonly traffic: TrafficSystem;
  readonly field: VoxelField;
  readonly craters: CraterField;
  readonly registry: ColliderRegistry;
  readonly players: V4PlayerRuntime[];
  readonly trafficEmitter: { tick: number; emit(event: TrafficEvent): void };
  emitCombat(event: CombatEvent): void;
  markGroundDirty(x: number, z: number, radius: number): void;
  groundHeightAt(x: number, z: number): number;
  /** Apply HP/shield damage (team rules, credit and KO bookkeeping live in the host). */
  damagePlayer(victim: number, amount: number, attacker: number, cause: KoCause, source: Vec3, options?: DamageOptions): void;
  /** Record who last moved a player, for physics KO credit. */
  creditPlayer(victim: number, attacker: number): void;
  isEnemy(a: number, b: number): boolean;
}

interface ExplosionSpec {
  craterRadius: number;
  strength: number;
  blastRadius: number;
  damage: number;
  knockback: number;
  /** Damage the owner takes for a given unscaled amount. */
  selfDamage: (amount: number) => number;
  source: V4WeaponId | 'c4' | 'impact' | 'canister' | 'cybercab' | 'crane';
  cause: FractureCause;
  seed: number;
}

interface BodyRef {
  kind: 'island' | 'cybercab' | 'cable_car' | 'dummy' | 'canister';
  canister?: BlastCanister;
  body: R.RigidBody;
  mass: number;
  island?: VoxelIsland;
  cab?: Cybercab;
  car?: CableCar;
  dummy?: CrashTestDummy;
}

export const thrownKey = (kind: BodyRef['kind'], id: number) => `${kind}:${id}`;

export class CombatSystem {
  readonly projectiles: Projectile[] = [];
  readonly cables: WinchCable[] = [];
  readonly vortices: Vortex[] = [];
  readonly charges: C4Charge[] = [];
  readonly airstrikes: Airstrike[] = [];
  /** Props thrown by the Gravity Sling, keyed by `thrownKey`. */
  readonly thrown = new Map<string, ThrownProp>();
  /** Recent C4 events for HUD and audio (about the last second). */
  readonly c4Events: V4C4Event[] = [];
  private readonly boostedBodies = new Set<string>();
  /** Carbine rounds taken by a tough 20 cm cell that still stands, keyed by cell. */
  private readonly chipHits = new Map<number, number>();
  private readonly islandChips = new WeakMap<VoxelIsland, Map<number, number>>();
  /** Rounds and cutter pulses taken by each vehicle still on the road or rails, keyed by `thrownKey`. */
  private readonly vehicleDamage = new Map<string, number>();
  private nextId = 1;
  explosions = 0;
  portalTraversals = 0;
  lastPortalRatio = 0;

  canisters: CanisterSystem;
  crane: GantryCrane;
  activeObject: ObjectTag | undefined;
  trafficAuthority = true;
  localSeat = -1;
  reportHeat?: (cab: Cybercab, amount: number, charge: boolean, impact: boolean) => void;

  constructor(readonly host: CombatHost) {
    this.canisters = new CanisterSystem(host);
    this.crane = new GantryCrane(host);
  }

  reset() {
    this.canisters = new CanisterSystem(this.host);
    const previous = this.crane;
    this.crane = new GantryCrane(this.host);
    this.crane.onRelease = previous.onRelease;
    this.activeObject = undefined;
    this.projectiles.length = 0;
    this.cables.length = 0;
    this.vortices.length = 0;
    this.charges.length = 0;
    this.airstrikes.length = 0;
    this.thrown.clear();
    this.c4Events.length = 0;
    this.boostedBodies.clear();
    this.chipHits.clear();
    this.vehicleDamage.clear();
    this.nextId = 1;
    this.explosions = 0;
    this.portalTraversals = 0;
    this.lastPortalRatio = 0;
  }

  /** Drop held props and tethers (KO, respawn, city reset). Portals optionally stay. */
  releasePlayer(index: number, clearPortals: boolean) {
    const player = this.host.players[index];
    this.dropProp(player);
    player.winchAnchor = null;
    player.c4HoldTicks = 0;
    player.c4HoldSpent = false;
    player.c4DetonateIntent = false;
    for (let i = this.cables.length - 1; i >= 0; i--) {
      const cable = this.cables[i];
      if (cable.owner === index || (cable.a.type === 'player' && cable.a.playerIndex === index) || (cable.b.type === 'player' && cable.b.playerIndex === index)) this.cables.splice(i, 1);
    }
    if (clearPortals) {
      player.portals = [null, null];
      player.nextPortal = 0;
    }
  }

  // ---------------------------------------------------------------- input
  /** Per-tick weapon logic for one player. `pressed` holds rising edges. */
  updatePlayer(player: V4PlayerRuntime, input: V4PlayerInput, pressed: Record<string, boolean>, allowAction: boolean) {
    this.advanceTimers(player, input);
    if (input.selectSlot && input.selectSlot !== player.activeSlot) this.selectSlot(player, input.selectSlot);
    else if (input.wheelSteps !== 0 && player.sling) {
      const t = WEAPON_TUNING.sling;
      player.slingDistanceM = clamp(player.slingDistanceM + input.wheelSteps * t.distanceStepM, t.minDistanceM, t.maxDistanceM);
    } else if (input.wheelSteps !== 0) this.selectSlot(player, player.activeSlot === 'primary' ? 'secondary' : 'primary');
    if (!input.fire) player.triggerReady = true;
    if (!player.alive || !allowAction) {
      this.dropProp(player);
      player.c4HoldTicks = 0;
      player.c4HoldSpent = false;
      player.c4DetonateIntent = false;
      return;
    }
    // G works with either mouse button held and never touches the weapon.
    this.updateBreachCharge(player, input);
    this.updateWeapon(player, input, pressed);
  }

  private advanceTimers(player: V4PlayerRuntime, input: V4PlayerInput) {
    const reload = (id: V4WeaponId, ammo: V4PlayerRuntime['ammo']['primary'], ticks: number) => {
      if (!ammo || ticks <= 0) return 0;
      if (ticks > 1) return ticks - 1;
      if (id !== 'rocket_launcher') ammo.current = ammo.max;
      else {
        ammo.current = Math.min(ammo.max, ammo.current + 1);
        if (ammo.current < ammo.max) return ticksFor(WEAPON_TUNING.rocket.reloadShellSec);
      }
      return 0;
    };
    for (const slot of SLOT_ORDER) {
      if (player.cooldownTicks[slot] > 0) player.cooldownTicks[slot]--;
      player.reloadTicks[slot] = reload(player.loadout[slot], player.ammo[slot], player.reloadTicks[slot]);
    }
    for (const [id, state] of player.holstered) {
      if (state.cooldown > 0) state.cooldown--;
      state.reload = reload(id, state.ammo, state.reload);
    }
    if (player.drawTicks > 0) player.drawTicks--;
    if (player.slingRecoverTicks > 0) player.slingRecoverTicks--;
    const cutter = player.cutter;
    const cutting = input.fire && player.alive && player.loadout[player.activeSlot] === 'thermal_cutter' && player.triggerReady;
    if (cutter.lockTicks > 0) {
      if (--cutter.lockTicks === 0) cutter.heatSec = 0;
    } else if (!cutting) cutter.heatSec = Math.max(0, cutter.heatSec - FIXED_STEP_SEC);
    if (!cutting) cutter.contactSec = 0;
    for (let index = 0; index < player.c4Slots.length; index++) {
      const slot = player.c4Slots[index];
      if (slot.rechargeTicks > 0 && --slot.rechargeTicks === 0) this.noteC4('recharged', -1, player.index, eyePosition(player.mover));
    }
  }

  private selectSlot(player: V4PlayerRuntime, slot: LoadoutSlot) {
    // Swapping ends a cut, drops a held prop gently and cancels unfinished reloads.
    this.dropProp(player);
    player.reloadTicks[player.activeSlot] = 0;
    player.cutter.contactSec = 0;
    player.activeSlot = slot;
    player.drawTicks = ticksFor(DRAW_SEC);
    player.triggerReady = false;
  }

  private updateWeapon(player: V4PlayerRuntime, input: V4PlayerInput, pressed: Record<string, boolean>) {
    const slot = player.activeSlot;
    const weapon = player.loadout[slot];
    const ammo = player.ammo[slot];
    if (pressed.reload) {
      if (weapon === 'portal_projector') player.nextPortal = player.nextPortal === 0 ? 1 : 0;
      else if (weapon === 'gravity_sling') this.dropProp(player);
    }
    if (player.drawTicks > 0) return;
    if (ammo && player.reloadTicks[slot] === 0 && (ammo.current <= 0 || (pressed.reload && ammo.current < ammo.max))) player.reloadTicks[slot] = ticksFor(WEAPON_RELOAD_SEC[weapon]!);
    if (weapon === 'gravity_sling') {
      this.updateSling(player, input, pressed);
      return;
    }
    if (weapon === 'thermal_cutter') {
      this.updateCutter(player, input);
      return;
    }
    const wants = weapon === 'kinetic_carbine' ? input.fire && player.triggerReady : pressed.fire;
    if (!wants || player.cooldownTicks[slot] > 0) return;
    if (ammo) {
      if (ammo.current <= 0) return;
      // A part-loaded launcher may fire and interrupt its reload; magazines must finish.
      if (player.reloadTicks[slot] > 0 && weapon !== 'rocket_launcher') return;
    }
    if (!this.fireWeapon(player, weapon)) return;
    const cooldown = ticksFor(weaponEntry(weapon).cooldownSec);
    player.cooldownTicks[slot] = cooldown;
    player.cooldownTotalTicks[slot] = cooldown;
    player.shotsFired++;
    player.spawnProtectionTicks = 0;
    if (ammo) {
      player.reloadTicks[slot] = 0;
      ammo.current--;
      if (ammo.current <= 0) player.reloadTicks[slot] = ticksFor(WEAPON_RELOAD_SEC[weapon]!);
    }
  }

  private fireWeapon(player: V4PlayerRuntime, weapon: V4WeaponId): boolean {
    const eye = eyePosition(player.mover);
    const direction = viewDirection(player.mover.yaw, player.mover.pitch);
    const muzzle = addScaledVec3(eye, direction, 0.6);
    switch (weapon) {
      case 'rocket_launcher':
        this.spawnProjectile('rocket', weapon, player.index, muzzle, scaleVec3(direction, WEAPON_TUNING.rocket.speed));
        break;
      case 'frag_mortar':
        // The mark shows the starting direction of the arc: no hidden loft.
        this.spawnProjectile('mortar_shell', weapon, player.index, muzzle, scaleVec3(direction, WEAPON_TUNING.mortar.speed));
        break;
      case 'deep_bore':
        this.spawnProjectile('deep_bore', weapon, player.index, muzzle, scaleVec3(direction, WEAPON_TUNING.deepBore.speed));
        break;
      case 'faultline':
        for (const offset of [-1, 0, 1]) {
          const spread = viewDirection(player.mover.yaw + offset * WEAPON_TUNING.faultline.spreadRad, player.mover.pitch);
          this.spawnProjectile('faultline_rocket', weapon, player.index, addScaledVec3(eye, spread, 0.6), scaleVec3(spread, WEAPON_TUNING.faultline.speed));
        }
        break;
      case 'kinetic_carbine':
        this.fireCarbine(player, eye, direction);
        break;
      case 'portal_projector':
        if (!this.placePortal(player, eye, direction)) return false;
        break;
      case 'winch':
        if (!this.attachWinch(player, eye, direction)) return false;
        break;
      case 'vortex_core':
        this.deployVortex(player, eye, direction);
        break;
      case 'airstrike': {
        const hit = this.raycastWorld(eye, direction, WEAPON_TUNING.airstrike.range, { ignorePlayer: player.index, players: false, water: false });
        if (!hit) return false;
        this.callAirstrike(player.index, hit.point);
        break;
      }
      default:
        return false;
    }
    this.host.emitCombat({ kind: 'weapon_fired', player: player.index, weapon, origin: eye, direction, tick: this.host.tick });
    return true;
  }

  // ---------------------------------------------------------------- ray queries
  /**
   * Closest hit along a ray (or, with `options.radius`, a swept sphere) against voxels, the
   * crater-aware street, bay water, players and bodies.
   */
  raycastWorld(origin: Vec3, direction: Vec3, maxDistance: number, options: RayQueryOptions = {}): WorldRayHit | null {
    const radius = options.radius ?? 0;
    let best = this.raycastCore(origin, direction, maxDistance, options, radius);
    if (radius <= 0) return best;
    // Any axis not parallel to travel gives the rim's plane.
    const helper: Vec3 = Math.abs(direction[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const u = normalizeVec3(crossVec3(direction, helper));
    const v = crossVec3(direction, u);
    const rim: RayQueryOptions = { ...options, players: false };
    for (const [a, b] of SWEEP_RIM) {
      const start = addScaledVec3(addScaledVec3(origin, u, a * radius), v, b * radius);
      const hit = this.raycastCore(start, direction, best ? best.distance : maxDistance, rim, 0);
      if (hit && (!best || hit.distance < best.distance)) best = hit;
    }
    return best;
  }

  private raycastCore(origin: Vec3, direction: Vec3, maxDistance: number, options: RayQueryOptions, grow: number): WorldRayHit | null {
    let best: WorldRayHit | null = null;
    const voxel = this.host.field.raycast(origin, direction, maxDistance);
    if (voxel) {
      best = { type: 'voxel', distance: voxel.distance, point: voxel.point, normal: voxel.normal, playerIndex: -1, owner: null, collider: null, material: voxel.material };
    }
    const groundLimit = best ? best.distance : maxDistance;
    const ground = this.raycastGround(origin, direction, groundLimit, options.water !== false);
    if (ground && (!best || ground.distance < best.distance)) best = ground;
    if (options.players !== false) {
      const limit = best ? best.distance : maxDistance;
      const allies = options.ignoreAlliesOf;
      for (const player of this.host.players) {
        if (!player.alive || player.index === options.ignorePlayer) continue;
        if (allies !== undefined && allies >= 0 && player.index !== allies && !this.host.isEnemy(allies, player.index)) continue;
        const m = player.mover;
        const h = bodyHeight(m);
        const distance = rayIntersectsBox(
          origin,
          direction,
          [m.position[0] - APEX_TUNING.halfWidth - grow, m.position[1] - grow, m.position[2] - APEX_TUNING.halfWidth - grow],
          [m.position[0] + APEX_TUNING.halfWidth + grow, m.position[1] + h + grow, m.position[2] + APEX_TUNING.halfWidth + grow],
          limit
        );
        if (distance >= 0 && (!best || distance < best.distance)) {
          best = { type: 'player', distance, point: addScaledVec3(origin, direction, distance), normal: scaleVec3(direction, -1), playerIndex: player.index, owner: null, collider: null, material: 0 };
        }
      }
    }
    if (options.bodies !== false) {
      if (this.crane.enabled && this.crane.armed) {
        const center = this.crane.shackle;
        const offset = subtractVec3(center, origin);
        const along = dotVec3(direction, offset);
        const discriminant = 0.25 ** 2 - dotVec3(offset, offset) + along ** 2;
        if (along >= 0 && discriminant >= 0) {
          const distance = Math.max(0, along - Math.sqrt(discriminant));
          if (distance <= (best?.distance ?? maxDistance)) {
            const point = addScaledVec3(origin, direction, distance);
            best = { type: 'body', distance, point, normal: normalizeVec3(subtractVec3(point, center)), playerIndex: -1, owner: { type: 'shackle' }, collider: null, material: 0 };
          }
        }
      }
      const limit = best ? best.distance : maxDistance;
      if (limit > 1e-4) {
        const hit = this.host.world.castRayAndGetNormal(
          new R.Ray({ x: origin[0], y: origin[1], z: origin[2] }, { x: direction[0], y: direction[1], z: direction[2] }),
          limit,
          true,
          undefined,
          QUERY_DYNAMIC_GROUPS,
          undefined,
          options.ignoreBody ?? undefined
        );
        if (hit && (!best || hit.timeOfImpact < best.distance)) {
          const owner = this.host.registry.get(hit.collider.handle) ?? null;
          if (owner && owner.type !== 'ground' && owner.type !== 'member') {
            best = {
              type: 'body',
              distance: hit.timeOfImpact,
              point: addScaledVec3(origin, direction, hit.timeOfImpact),
              normal: [hit.normal.x, hit.normal.y, hit.normal.z],
              playerIndex: -1,
              owner,
              collider: hit.collider,
              material: 0,
            };
          }
        }
      }
    }
    return best;
  }

  /** March the crater-aware street height field (and the bay surface). */
  private raycastGround(origin: Vec3, direction: Vec3, maxDistance: number, water: boolean): WorldRayHit | null {
    const step = 0.25;
    const host = this.host;
    let previous = 0;
    const below = (t: number) => {
      const x = origin[0] + direction[0] * t,
        y = origin[1] + direction[1] * t,
        z = origin[2] + direction[2] * t;
      if (water && isBayWater(x, z) && y <= BAY_WATER_SURFACE_Y) return true;
      return y <= host.groundHeightAt(x, z);
    };
    if (below(0)) return null;
    for (let t = step; t <= maxDistance + step; t += step) {
      const sample = Math.min(t, maxDistance);
      if (below(sample)) {
        let low = previous,
          high = sample;
        for (let iteration = 0; iteration < 8; iteration++) {
          const mid = (low + high) / 2;
          if (below(mid)) high = mid;
          else low = mid;
        }
        const point = addScaledVec3(origin, direction, high);
        const inWater = water && isBayWater(point[0], point[2]) && point[1] <= BAY_WATER_SURFACE_Y + 1e-3 && point[1] > host.groundHeightAt(point[0], point[2]) + 1e-3;
        return {
          type: inWater ? 'water' : 'ground',
          distance: high,
          point,
          normal: inWater ? [0, 1, 0] : copyVec3(streetSlopeAt(point[0], point[2]).normal),
          playerIndex: -1,
          owner: null,
          collider: null,
          material: 0,
        };
      }
      previous = sample;
      if (sample >= maxDistance) break;
    }
    return null;
  }

  private bodyRef(owner: WorldRayHit['owner']): BodyRef | null {
    if (!owner) return null;
    switch (owner.type) {
      case 'canister':
        return this.targetBody({ type: 'canister', canisterId: owner.id });
      case 'island':
        return this.targetBody({ type: 'island', islandId: owner.islandId });
      case 'cybercab':
        return this.targetBody({ type: 'cybercab', cabId: owner.index });
      case 'cable_car':
        return this.carBody(owner.index);
      case 'dummy':
        return this.targetBody({ type: 'dummy', dummyIndex: owner.index });
      default:
        return null;
    }
  }

  private carBody(index: number): BodyRef | null {
    const car = this.host.traffic.cableCars[index];
    return car ? { kind: 'cable_car', body: car.body, mass: CABLE_CAR_DIMENSIONS.massKg, car } : null;
  }

  private targetBody(target: SlingTarget): BodyRef | null {
    const traffic = this.host.traffic;
    switch (target.type) {
      case 'canister': {
        const canister = this.canisters.items.get(target.canisterId);
        return canister?.live ? { kind: 'canister', body: canister.body, mass: 18, canister } : null;
      }
      case 'island': {
        const island = this.host.fracture.islandById.get(target.islandId);
        return island ? { kind: 'island', body: island.body, mass: island.desc.massKg, island } : null;
      }
      case 'cybercab': {
        const cab = traffic.cabs.find((candidate) => candidate.id === target.cabId);
        return cab ? { kind: 'cybercab', body: cab.body, mass: CYBERCAB_DIMENSIONS.massKg, cab } : null;
      }
      case 'dummy': {
        const dummy = traffic.dummies[target.dummyIndex];
        return dummy ? { kind: 'dummy', body: dummy.parts[0].body, mass: DUMMY_MASS_KG, dummy } : null;
      }
    }
  }

  /** Make a body dynamic and push it (wrecking cabs, derailing cars, launching dummies, waking rubble). */
  private pushBody(ref: BodyRef, deltaV: Vec3, owner: number, reason: 'blast' | 'sling' | 'vortex' | 'impact', spin: Vec3 = [0, 0, 0]) {
    const host = this.host;
    const env = host.trafficEmitter;
    const creditUntil = host.tick + ticksFor(WEAPON_TUNING.sling.creditSec);
    switch (ref.kind) {
      case 'canister':
        ref.canister!.free(owner, host.tick);
        break;
      case 'island': {
        const island = ref.island!;
        if (island.settled) host.fracture.reactivateIsland(island);
        if (island.body.bodyType() !== R.RigidBodyType.Dynamic) return;
        const v = island.body.linvel();
        island.body.setLinvel({ x: v.x + deltaV[0], y: v.y + deltaV[1], z: v.z + deltaV[2] }, true);
        if (owner >= 0) {
          island.creditPlayer = owner;
          island.creditUntilTick = creditUntil;
        }
        break;
      }
      case 'cybercab': {
        const cab = ref.cab!;
        host.traffic.wreckCab(cab, deltaV, reason, env, spin);
        if (owner >= 0) {
          cab.creditPlayer = owner;
          cab.creditUntilTick = creditUntil;
        }
        break;
      }
      case 'cable_car': {
        const car = ref.car!;
        host.traffic.derail(car, 'blast', deltaV, env);
        if (owner >= 0) {
          car.creditPlayer = owner;
          car.creditUntilTick = creditUntil;
        }
        break;
      }
      case 'dummy': {
        const dummy = ref.dummy!;
        host.traffic.launchDummy(dummy, deltaV, env);
        if (owner >= 0) {
          dummy.creditPlayer = owner;
          dummy.creditUntilTick = creditUntil;
        }
        break;
      }
    }
  }

  // ---------------------------------------------------------------- projectiles
  private spawnProjectile(kind: ProjectileKind, weapon: V4WeaponId, owner: number, position: Vec3, velocity: Vec3) {
    const lifetime =
      kind === 'mortar_shell'
        ? WEAPON_TUNING.mortar.lifetimeSec
        : kind === 'deep_bore'
          ? WEAPON_TUNING.deepBore.lifetimeSec
          : kind === 'faultline_rocket'
            ? WEAPON_TUNING.faultline.lifetimeSec
            : WEAPON_TUNING.rocket.lifetimeSec;
    this.projectiles.push({
      id: this.nextId++,
      kind,
      weapon,
      owner,
      redirectedBy: -1,
      position: copyVec3(position),
      previousPosition: copyVec3(position),
      velocity: copyVec3(velocity),
      gravity: kind === 'mortar_shell' ? WEAPON_TUNING.mortar.gravity : 0,
      spawnTick: this.host.tick,
      expireTick: this.host.tick + ticksFor(lifetime),
      lastPortalTick: -1000,
      portalBoostSpent: false,
      fuseTick: -1,
    });
  }

  /** Fire a projectile from an arbitrary origin (tests and tools). */
  launchProjectile(kind: 'rocket' | 'mortar_shell', owner: number, position: Vec3, velocity: Vec3) {
    this.spawnProjectile(kind, kind === 'rocket' ? 'rocket_launcher' : 'frag_mortar', owner, position, velocity);
  }

  private stepProjectiles() {
    const host = this.host;
    for (let index = 0; index < this.projectiles.length; ) {
      const projectile = this.projectiles[index];
      projectile.previousPosition = copyVec3(projectile.position);
      if (projectile.fuseTick >= 0 && host.tick >= projectile.fuseTick) {
        this.projectiles.splice(index, 1);
        this.burst(projectile, projectile.position, [0, 1, 0], -1);
        continue;
      }
      projectile.velocity[1] -= projectile.gravity * FIXED_STEP_SEC;
      const travel = scaleVec3(projectile.velocity, FIXED_STEP_SEC);
      const length = lengthVec3(travel);
      const direction = length > 1e-9 ? scaleVec3(travel, 1 / length) : ([0, -1, 0] as Vec3);
      // Portals first: a projectile crossing a linked ring continues from the other ring.
      if (this.tryProjectilePortal(projectile, direction, length)) {
        index++;
        continue;
      }
      // The owner cannot touch their own shot for the first few ticks; allies never block it.
      const grace = host.tick - projectile.spawnTick < 6 && projectile.redirectedBy < 0 ? projectile.owner : -1;
      const radius = PROJECTILE_COLLISION_RADIUS_M[projectile.kind];
      const hit = this.raycastWorld(projectile.position, direction, length, { ignorePlayer: grace, ignoreAlliesOf: projectile.owner, water: true, radius });
      if (this.defuseAlong(projectile.position, direction, hit ? hit.distance : length, projectile.owner, radius)) {
        this.projectiles.splice(index, 1);
        continue;
      }
      if (hit) {
        if (hit.type === 'water') {
          this.projectiles.splice(index, 1);
          host.emitCombat({ kind: 'explosion', position: hit.point, radius: 0, strength: 0, owner: projectile.owner, source: projectile.weapon, tick: host.tick });
          continue;
        }
        if (projectile.kind === 'mortar_shell' && hit.type !== 'player') {
          this.bounce(projectile, hit, addScaledVec3(projectile.position, direction, hit.distance), radius);
          index++;
          continue;
        }
        this.projectiles.splice(index, 1);
        if (projectile.kind === 'deep_bore' && hit.type !== 'player') this.bore(projectile, hit.point, direction);
        else {
          if (hit.type === 'player') this.directHit(projectile, hit.playerIndex, hit.point, direction);
          // A direct rocket ruptures the shell this tick. Only neighbours use the chain delay.
          if (hit.owner?.type === 'canister' && (this.localSeat < 0 || projectile.owner === this.localSeat)) {
            const item = this.canisters.items.get(hit.owner.id);
            if (item?.live) this.canisters.strike(item, projectile.owner, 120, false);
          }
          this.burst(projectile, hit.point, hit.normal, hit.type === 'player' && hit.playerIndex !== projectile.owner ? hit.playerIndex : -1);
        }
        continue;
      }
      projectile.position = addScaledVec3(projectile.position, direction, length);
      const p = projectile.position;
      if (host.tick >= projectile.expireTick || p[1] < -10 || p[1] > 140 || Math.abs(p[0]) > 140 || p[2] < -160 || p[2] > 120) {
        this.projectiles.splice(index, 1);
        continue;
      }
      index++;
    }
  }

  /** Reflect a shell off what its sphere touched, leaving the sphere just clear of the surface. */
  private bounce(projectile: Projectile, hit: WorldRayHit, centre: Vec3, radius: number) {
    const t = WEAPON_TUNING.mortar;
    const n = normalizeVec3(hit.normal);
    const into = dotVec3(projectile.velocity, n);
    const tangential = addScaledVec3(projectile.velocity, n, -into);
    projectile.velocity = addScaledVec3(scaleVec3(tangential, t.tangentialKeep), n, -Math.min(0, into) * t.restitution);
    const clearance = dotVec3(subtractVec3(centre, hit.point), n);
    projectile.position = addScaledVec3(centre, n, Math.max(0, radius + 0.01 - clearance));
    if (projectile.fuseTick < 0) {
      projectile.fuseTick = this.host.tick + ticksFor(t.fuseSec);
      this.host.emitCombat({ kind: 'mortar_bounce', projectileId: projectile.id, position: copyVec3(projectile.position), tick: this.host.tick });
    }
  }

  /** Whoever a shot's damage and KO should be credited to, against one victim. */
  private attackerFor(projectile: Projectile, victim: number) {
    return projectile.redirectedBy >= 0 && this.host.isEnemy(projectile.redirectedBy, victim) ? projectile.redirectedBy : projectile.owner;
  }

  /** Damage and launch for a projectile touching a player. Splash is skipped for this victim. */
  private directHit(projectile: Projectile, victimIndex: number, point: Vec3, direction: Vec3) {
    const host = this.host;
    if (victimIndex === projectile.owner) return;
    const victim = host.players[victimIndex];
    const attacker = this.attackerFor(projectile, victimIndex);
    if (!host.isEnemy(attacker, victimIndex)) return;
    const airshot = victim.mover.airborneSec >= WEAPON_TUNING.airshot.minAirborneSec - 1e-9;
    const launch = normalizeVec3([direction[0], Math.max(0, direction[1]) + 0.25, direction[2]]);
    const speed = projectile.kind === 'mortar_shell' ? WEAPON_TUNING.mortar.knockback : WEAPON_TUNING.rocket.directKnockback;
    applyKnockback(victim.mover, scaleVec3(launch, speed));
    host.creditPlayer(victimIndex, attacker);
    const damage =
      projectile.kind === 'mortar_shell'
        ? WEAPON_TUNING.mortar.directDamage
        : projectile.kind === 'faultline_rocket'
          ? WEAPON_TUNING.faultline.damage
          : WEAPON_TUNING.rocket.directDamage;
    if (airshot) host.damagePlayer(victimIndex, victim.hp + victim.shield, attacker, 'AIRSHOT', point, { airshot: true });
    else host.damagePlayer(victimIndex, damage, attacker, 'ELIMINATION', point);
  }

  private burst(projectile: Projectile, point: Vec3, normal: Vec3, directVictim: number) {
    const seed = (projectile.id * 7919 + this.host.seed) | 0;
    const self = (maximum: number) => (amount: number) => Math.min(maximum, amount);
    const half = (amount: number) => amount * 0.4;
    let spec: ExplosionSpec;
    if (projectile.kind === 'mortar_shell') {
      const t = WEAPON_TUNING.mortar;
      spec = { craterRadius: t.craterRadius, strength: t.strength, blastRadius: t.blastRadius, damage: t.splashDamage, knockback: t.knockback, selfDamage: half, source: 'frag_mortar', cause: 'mortar', seed };
    } else if (projectile.kind === 'faultline_rocket') {
      const t = WEAPON_TUNING.faultline;
      spec = { craterRadius: t.craterRadius, strength: t.strength, blastRadius: t.blastRadius, damage: t.damage, knockback: t.knockback, selfDamage: half, source: 'faultline', cause: 'rocket', seed };
    } else if (projectile.kind === 'deep_bore') {
      const t = WEAPON_TUNING.deepBore;
      spec = { craterRadius: t.craterRadius, strength: t.strength, blastRadius: t.blastRadius, damage: t.damage, knockback: t.knockback, selfDamage: half, source: 'deep_bore', cause: 'bore', seed };
    } else {
      const t = WEAPON_TUNING.rocket;
      spec = { craterRadius: t.craterRadius, strength: t.strength, blastRadius: t.blastRadius, damage: t.splashDamage, knockback: t.knockback, selfDamage: self(t.selfDamageMax), source: 'rocket_launcher', cause: 'rocket', seed };
    }
    // Cut the hole from just inside the surface; measure damage from just outside it.
    this.explode(addScaledVec3(point, normal, -0.15), addScaledVec3(point, normal, 0.1), spec, projectile.owner, directVictim, projectile.redirectedBy);
  }

  /** Deep Bore: drill three metres along the flight path, then detonate inside. */
  private bore(projectile: Projectile, entry: Vec3, direction: Vec3) {
    const host = this.host;
    const t = WEAPON_TUNING.deepBore;
    const end = addScaledVec3(entry, direction, t.depthM);
    const result = host.fracture.carveBeam({ kind: 'beam', start: addScaledVec3(entry, direction, -0.2), end, radiusM: t.boreRadius, strength: 7 }, 'bore', projectile.owner);
    this.creditDestruction(projectile.owner, result.voxelsRemoved);
    this.burst(projectile, end, scaleVec3(direction, -0.01), -1);
  }

  // ---------------------------------------------------------------- explosions
  /** Shared blast: carve, crater, damage, knockback, wake/wreck/derail/launch bodies. */
  private explode(carveCenter: Vec3, origin: Vec3, spec: ExplosionSpec, owner: number, directVictim = -1, redirectedBy = -1) {
    const host = this.host;
    this.explosions++;
    if (this.localSeat < 0 || owner === this.localSeat || spec.cause === 'cybercab') {
      const releaser = this.localSeat >= 0 && spec.cause === 'cybercab' ? this.localSeat : owner;
      this.canisters.blast(origin, spec.blastRadius, releaser);
      this.crane.blast(origin, releaser);
    }
    const result = host.fracture.carveSphere(
      { kind: 'sphere', center: copyVec3(carveCenter), radiusM: spec.craterRadius, strength: spec.strength, seed: spec.seed, exposeStuds: true },
      spec.cause,
      owner
    );
    host.markGroundDirty(carveCenter[0], carveCenter[2], spec.craterRadius * 1.2);
    this.creditDestruction(owner, result.voxelsRemoved);
    host.emitCombat({ kind: 'explosion', position: copyVec3(origin), radius: spec.craterRadius, blastRadius: spec.blastRadius, strength: spec.strength, owner, source: spec.source, tick: host.tick });

    // Players: damage and push fall evenly to zero at the blast radius; intact cover blocks both.
    for (const player of host.players) {
      if (!player.alive || player.index === directVictim) continue;
      const item = this.activeObject?.[0] === 1 ? this.canisters.items.get(this.activeObject[1]) : undefined;
      const held = item?.holder === player.index;
      const direct = item?.directVictim === player.index;
      const mover = player.mover;
      const height = bodyHeight(mover);
      const closest: Vec3 = [
        clamp(origin[0], mover.position[0] - APEX_TUNING.halfWidth, mover.position[0] + APEX_TUNING.halfWidth),
        clamp(origin[1], mover.position[1], mover.position[1] + height),
        clamp(origin[2], mover.position[2] - APEX_TUNING.halfWidth, mover.position[2] + APEX_TUNING.halfWidth),
      ];
      const distance = distanceVec3(closest, origin);
      if (!held && distance >= spec.blastRadius) continue;
      const offset = subtractVec3(bodyCenter(mover), origin);
      const reach = lengthVec3(offset);
      const direction = reach > 1e-4 ? scaleVec3(offset, 1 / reach) : ([0, 1, 0] as Vec3);
      if (!held && reach > 0.6 && host.field.raycast(origin, direction, reach - 0.4) !== null) continue;
      const credited = item && item.thrower >= 0 && !host.isEnemy(owner, player.index) && host.isEnemy(item.thrower, player.index) ? item.thrower : owner;
      const self = player.index === credited;
      const attacker = !self && redirectedBy >= 0 && host.isEnemy(redirectedBy, player.index) ? redirectedBy : credited;
      // A redirected shot can come back and hurt whoever fired it.
      const redirectedSelf = self && redirectedBy >= 0 && host.isEnemy(redirectedBy, owner);
      if (!self && attacker >= 0 && !host.isEnemy(attacker, player.index)) continue;
      const falloff = held || direct ? 1 : 1 - distance / spec.blastRadius;
      if (direct && item && host.isEnemy(item.thrower, player.index)) host.damagePlayer(player.index, 25, item.thrower, 'ELIMINATION', origin);
      if (item && item.portalOwner >= 0 && host.isEnemy(item.portalOwner, player.index)) {
        player.portalFlingCredit = item.portalOwner;
        player.portalFlingUntilTick = host.tick + ticksFor(WEAPON_TUNING.portal.creditSec);
      }
      applyKnockback(mover, scaleVec3(direction, spec.knockback * falloff));
      if (!self && attacker >= 0) host.creditPlayer(player.index, attacker);
      if (redirectedSelf) host.creditPlayer(player.index, redirectedBy);
      const damage = self && !redirectedSelf ? spec.selfDamage(spec.damage * falloff) : spec.damage * falloff;
      if (damage > 0.5) host.damagePlayer(player.index, damage, redirectedSelf ? redirectedBy : attacker, 'ELIMINATION', origin);
    }

    // Bodies: blast impulse; driving cabs wreck, running cable cars derail on heavy blasts.
    let woken = 0;
    for (const island of [...host.fracture.islands]) {
      const distance = distanceVec3(island.position, origin);
      if (distance > spec.blastRadius) continue;
      if (island.settled) {
        if (distance > spec.blastRadius * 0.4 || island.desc.massKg > 2500 || woken >= 6) continue;
        woken++;
      }
      const falloff = clamp(1 - distance / spec.blastRadius, 0, 1);
      const away = normalizeVec3(subtractVec3(island.position, origin));
      const speed = (spec.strength * 4 * falloff * 600) / Math.max(600, island.desc.massKg * 0.5);
      this.pushBody({ kind: 'island', body: island.body, mass: island.desc.massKg, island }, [away[0] * speed, away[1] * speed + 2 * falloff, away[2] * speed], owner, 'blast');
    }
    // Vehicles: distance to the body, not its centre, so a blast at either end of a car counts.
    const vehicleSpin = WEAPON_TUNING.vehicle.blastSpin;
    for (const cab of host.traffic.cabs) {
      if (this.activeObject?.[0] === 2 && this.activeObject[1] === cab.id) continue;
      const near = this.vehicleSurfacePoint(cab.position, cab.rotation, CYBERCAB_DIMENSIONS.lengthM, CYBERCAB_DIMENSIONS.widthM, CYBERCAB_DIMENSIONS.heightM, origin);
      if (near.distance > spec.blastRadius * 1.25) continue;
      if (cab.mode === 'driving' && near.distance > spec.blastRadius) continue;
      const falloff = clamp(1 - near.distance / (spec.blastRadius * 1.25), 0, 1);
      const away = normalizeVec3(subtractVec3(cab.position, origin));
      const speed = spec.strength * 3.2 * (0.3 + 0.7 * falloff);
      // Tip the cab over the side away from the blast.
      const spin = scaleVec3(normalizeVec3(crossVec3([0, 1, 0], [away[0], 0, away[2]])), spec.strength * vehicleSpin * falloff);
      const ref: BodyRef = { kind: 'cybercab', body: cab.body, mass: CYBERCAB_DIMENSIONS.massKg, cab };
      this.pushBody(ref, [away[0] * speed, Math.max(2, away[1] * speed + 3 * falloff + 1.5), away[2] * speed], owner, 'blast', spin);
      this.addHeat(cab, spec.strength * falloff * 0.4, owner);
      this.noteVehicleBlast('cybercab', cab.id, near.point, origin, spec, falloff);
    }
    for (const car of host.traffic.cableCars) {
      const near = this.vehicleSurfacePoint(car.position, car.rotation, CABLE_CAR_DIMENSIONS.lengthM, CABLE_CAR_DIMENSIONS.widthM, CABLE_CAR_DIMENSIONS.heightM, origin);
      if (near.distance > spec.blastRadius) continue;
      const falloff = clamp(1 - near.distance / spec.blastRadius, 0, 1);
      this.noteVehicleBlast('cable_car', car.index, near.point, origin, spec, falloff);
      // A close rocket or any heavier charge throws a running car off its rails; a far one only scars it.
      if (car.mode !== 'derailed' && spec.strength * falloff < 1.4 && spec.strength < 4) continue;
      const away = normalizeVec3(subtractVec3(car.position, origin));
      const speed = spec.strength * 1.1 * falloff;
      this.pushBody({ kind: 'cable_car', body: car.body, mass: CABLE_CAR_DIMENSIONS.massKg, car }, [away[0] * speed, 1.5 * falloff, away[2] * speed], owner, 'blast');
    }
    for (const dummy of host.traffic.dummies) {
      const distance = distanceVec3(dummy.parts[0].position, origin);
      if (distance > spec.blastRadius) continue;
      const falloff = clamp(1 - distance / spec.blastRadius, 0, 1);
      const away = normalizeVec3(subtractVec3(dummy.parts[0].position, origin));
      const speed = spec.knockback * 1.1 * falloff;
      this.pushBody({ kind: 'dummy', body: dummy.parts[0].body, mass: DUMMY_MASS_KG, dummy }, [away[0] * speed, away[1] * speed * 0.6 + 4 * falloff + 2, away[2] * speed], owner, 'blast');
    }
  }

  /**
   * The point of a vehicle's body nearest a blast: its long axis is a segment, its cross-section a
   * box of the given width and height. `distance` is from the blast to that point.
   */
  private vehicleSurfacePoint(position: Vec3, rotation: Quat, length: number, width: number, height: number, origin: Vec3) {
    const forward = rotateVec3(rotation, [0, 0, 1]);
    const upward = rotateVec3(rotation, [0, 1, 0]);
    const mid = addScaledVec3(position, upward, height / 2);
    const half = Math.max(0, length / 2 - width / 2);
    const a = addScaledVec3(mid, forward, -half),
      b = addScaledVec3(mid, forward, half);
    const { t } = pointSegmentDistance(origin, a, b);
    const axis = lerpVec3(a, b, t);
    const offset = subtractVec3(origin, axis);
    const reach = lengthVec3(offset);
    const skin = Math.min(width, height) / 2;
    const point = reach > skin ? addScaledVec3(axis, offset, skin / reach) : copyVec3(origin);
    return { point, distance: Math.max(0, reach - skin) };
  }

  /** Tell the client to tear and scorch a vehicle's body where a blast reached it. */
  private noteVehicleBlast(vehicle: 'cybercab' | 'cable_car', id: number, point: Vec3, origin: Vec3, spec: ExplosionSpec, falloff: number) {
    const direction = normalizeVec3(subtractVec3(point, origin));
    // A blast tears a ragged hole but leaves the vehicle readable as itself.
    const radius = Math.min(0.7, spec.craterRadius * (0.2 + 0.4 * falloff));
    this.host.emitCombat({ kind: 'vehicle_hit', vehicle, id, point: copyVec3(point), direction: lengthVec3(direction) > 0.5 ? direction : [0, -1, 0], radius, cause: 'blast', tick: this.host.tick });
  }

  private creditDestruction(owner: number, voxels: number) {
    const player = this.host.players[owner];
    if (player) player.stats.voxelsDestroyed += voxels;
  }

  // ---------------------------------------------------------------- hitscan and beams
  private fireCarbine(player: V4PlayerRuntime, eye: Vec3, direction: Vec3) {
    const host = this.host;
    const t = WEAPON_TUNING.carbine;
    const options: RayQueryOptions = { ignorePlayer: player.index, ignoreAlliesOf: player.index };
    const traced = this.traceThroughPortals(eye, direction, t.range, options);
    const hit = traced.hit;
    // Only the first leg can strike a charge: rounds through a portal are reported from the exit.
    const firstLeg = traced.segments[0];
    const defused = this.defuseAlong(eye, direction, distanceVec3(firstLeg.from, firstLeg.to), player.index);
    const struck = defused ? 'charge' : !hit || hit.type === 'water' ? 'none' : hit.type;
    for (const [index, leg] of traced.segments.entries()) {
      const last = index === traced.segments.length - 1;
      host.emitCombat({ kind: 'hitscan', player: player.index, weapon: 'kinetic_carbine', from: leg.from, to: leg.to, hit: last ? struck : 'none', tick: host.tick });
      if (defused) break;
    }
    if (defused || !hit) return;
    if (this.strikeObject(hit, traced.direction, t.bodyDamage, player.index)) return;
    const shot = traced.direction;
    if (hit.type === 'player') {
      const victim = host.players[hit.playerIndex];
      if (!host.isEnemy(player.index, victim.index)) return;
      const critical = hit.point[1] > victim.mover.position[1] + bodyHeight(victim.mover) - t.headHeightM;
      const shieldBefore = victim.shield;
      host.damagePlayer(victim.index, critical ? t.headDamage : t.bodyDamage, player.index, 'ELIMINATION', eye, { critical });
      // Breaking the shield adds one shove along the shot.
      if (shieldBefore > 0 && victim.shield <= 0) {
        applyKnockback(victim.mover, scaleVec3(shot, t.shieldBreakShove));
        host.creditPlayer(victim.index, player.index);
      }
    } else if (hit.type === 'body') {
      const ref = this.bodyRef(hit.owner);
      if (ref && (ref.kind === 'cybercab' || ref.kind === 'cable_car')) this.strikeVehicle(ref, hit.point, shot, 'bullet', player.index);
      else if (ref?.island) this.chipVoxel(player.index, hit, shot, ref.island);
      else if (ref && ref.kind === 'dummy') this.pushBody(ref, scaleVec3(shot, 3), player.index, 'impact');
      else if (ref && ref.body.bodyType() === R.RigidBodyType.Dynamic) ref.body.applyImpulseAtPoint({ x: shot[0] * 60, y: shot[1] * 60, z: shot[2] * 60 }, { x: hit.point[0], y: hit.point[1], z: hit.point[2] }, true);
    } else if (hit.type === 'voxel') this.chipVoxel(player.index, hit, shot);
  }

  /**
   * A carbine round on a destructible surface. Soft material (plaster, glass, slate, foliage) loses
   * the 20 cm cell it struck at once; tough material (brick, timber, stone, paving) is pocked and
   * scorched by the first round and loses the cell to the second. Fine 6.67 cm facade cells around
   * the impact chip away on every round. Metal only sparks. A burst walks through a wall one cell
   * at a time, so half a magazine opens a hole to see and shoot through.
   */
  private chipVoxel(owner: number, hit: WorldRayHit, direction: Vec3, island?: VoxelIsland) {
    const host = this.host;
    const t = WEAPON_TUNING.carbine;
    const inside = addScaledVec3(hit.point, direction, 0.05);
    const ix = voxelIndexX(inside[0]),
      iy = voxelIndexY(inside[1]),
      iz = voxelIndexZ(inside[2]);
    const cell = island ? islandCell(island, addScaledVec3(hit.point, hit.normal, -0.001)) : -1;
    if (island && cell < 0) return;
    const material = island ? island.desc.voxels[cell] : host.field.get(ix, iy, iz) || hit.material;
    const strength = MATERIAL_PROPERTIES[material]?.strength ?? 1;
    const needed = strength <= t.softStrength ? 1 : strength <= t.toughStrength ? 2 : 0;
    const key = island ? cell : ix + 4096 * (iy + 4096 * iz);
    const chips = island ? this.islandChips.get(island) ?? new Map<number, number>() : this.chipHits;
    if (island) this.islandChips.set(island, chips);
    const count = (chips.get(key) ?? 0) + 1;
    const seed = (host.tick * 31 + owner * 7 + count) | 0;
    let removed = 0;
    if (needed > 0 && count >= needed) {
      chips.delete(key);
      let center: Vec3 = [voxelCenterX(ix), voxelCenterY(iy), voxelCenterZ(iz)];
      if (island) {
        const { dims: [width, height, depth], voxelSizeM } = island.desc;
        center = addVec3(island.position, rotateVec3(island.rotation, [
          (cell % width + 0.5 - width / 2) * voxelSizeM,
          (Math.floor(cell / width) % height + 0.5 - height / 2) * voxelSizeM,
          (Math.floor(cell / (width * height)) + 0.5 - depth / 2) * voxelSizeM,
        ]));
      }
      removed = host.fracture.carveSphere({ kind: 'sphere', center, radiusM: t.holeRadiusM, strength: Math.max(3, strength + 1), seed, exposeStuds: false, scorchRadiusM: t.holeRadiusM * 1.6 }, 'carbine', owner).voxelsRemoved;
    } else {
      if (needed > 0) chips.set(key, count);
      // Below the cell's strength: the 20 cm cell stays, fine cells chip and the face is pocked.
      const pock = needed > 0 ? Math.max(1.5, strength * 0.75) : 1.2;
      removed = host.fracture.carveSphere({ kind: 'sphere', center: addScaledVec3(hit.point, direction, 0.02), radiusM: t.chipRadiusM, strength: pock, seed, exposeStuds: false, scorchRadiusM: t.chipRadiusM * 1.5 }, 'carbine', owner).voxelsRemoved;
    }
    this.creditDestruction(owner, removed);
  }

  private updateCutter(player: V4PlayerRuntime, input: V4PlayerInput) {
    const t = WEAPON_TUNING.cutter;
    const cutter = player.cutter;
    if (!input.fire || !player.triggerReady || cutter.lockTicks > 0) {
      cutter.lastCut = null;
      cutter.idle = false;
      cutter.rimBites = 0;
      return;
    }
    player.spawnProtectionTicks = 0;
    // A beam that has burned through into open air barely heats: the overheat is for cutting.
    cutter.heatSec += FIXED_STEP_SEC * (cutter.idle ? t.idleHeatScale : 1);
    cutter.contactSec += FIXED_STEP_SEC;
    while (cutter.contactSec >= t.pulseSec - 1e-9) {
      cutter.contactSec -= t.pulseSec;
      this.cutterPulse(player);
    }
    if (cutter.heatSec >= t.maxHeatSec - 1e-9) {
      cutter.lockTicks = ticksFor(t.coolLockSec);
      cutter.contactSec = 0;
      cutter.lastCut = null;
      this.host.emitCombat({ kind: 'cutter_overheated', player: player.index, tick: this.host.tick });
    }
  }

  /**
   * One cutter pulse: a molten capsule through the struck surface, `depthM` deep, wide enough to
   * take every 20 cm cell the beam crosses. When the aim has moved along the same surface since the
   * last pulse, the kerf between the two points is cut too, so a sweep leaves a continuous slot and
   * tracing an outline drops a door out of a wall.
   */
  private cutterPulse(player: V4PlayerRuntime) {
    const host = this.host;
    const t = WEAPON_TUNING.cutter;
    const eye = eyePosition(player.mover);
    const direction = viewDirection(player.mover.yaw, player.mover.pitch);
    const traced = this.traceThroughPortals(eye, direction, t.range, { ignorePlayer: player.index, ignoreAlliesOf: player.index, water: false });
    const hit = traced.hit;
    const firstLeg = traced.segments[0];
    const defused = this.defuseAlong(eye, direction, distanceVec3(firstLeg.from, firstLeg.to), player.index);
    const struck = defused ? 'charge' : hit ? (hit.type === 'water' ? 'none' : hit.type) : 'none';
    for (const [index, leg] of traced.segments.entries()) {
      const last = index === traced.segments.length - 1;
      host.emitCombat({ kind: 'hitscan', player: player.index, weapon: 'thermal_cutter', from: leg.from, to: leg.to, hit: last ? struck : 'none', tick: host.tick });
      if (defused) break;
    }
    player.shotsFired++;
    const previous = player.cutter.lastCut;
    player.cutter.lastCut = null;
    player.cutter.idle = false;
    if (!defused && (!hit || hit.type === 'water')) {
      // Punched through a wall into open air: bite the rim of the hole wider for a few pulses so a
      // held beam opens a gap a body can see through, then idle without heating to overheat.
      if (previous && player.cutter.rimBites < t.rimBites) {
        player.cutter.rimBites++;
        const radius = t.cutRadius + ((t.rimRadiusM - t.cutRadius) * player.cutter.rimBites) / t.rimBites;
        const start = addScaledVec3(previous.point, traced.direction, -0.1);
        const removed = host.fracture.carveBeam({ kind: 'beam', start, end: addScaledVec3(previous.point, traced.direction, t.depthM), radiusM: radius, strength: t.strength }, 'cutter', player.index).voxelsRemoved;
        this.creditDestruction(player.index, removed);
        player.cutter.lastCut = previous;
        if (removed > 0) return;
      }
      player.cutter.idle = true;
      return;
    }
    if (defused || !hit) return;
    player.cutter.rimBites = 0;
    if (this.strikeObject(hit, traced.direction, t.damage, player.index)) return;
    const beam = traced.direction;
    if (hit.type === 'player') {
      if (host.isEnemy(player.index, hit.playerIndex)) host.damagePlayer(hit.playerIndex, t.damage, player.index, 'ELIMINATION', eye);
      return;
    }
    if (hit.type === 'body' && hit.owner?.type !== 'island') {
      const ref = this.bodyRef(hit.owner);
      if (ref && (ref.kind === 'cybercab' || ref.kind === 'cable_car')) this.strikeVehicle(ref, hit.point, beam, 'cutter', player.index);
      return;
    }
    if (hit.type !== 'voxel' && hit.type !== 'ground' && hit.owner?.type !== 'island') return;
    let removed = 0;
    const cut = (point: Vec3) => {
      const start = addScaledVec3(point, beam, -0.1);
      const finish = addScaledVec3(point, beam, t.depthM);
      removed += host.fracture.carveBeam({ kind: 'beam', start, end: finish, radiusM: t.cutRadius, strength: t.strength }, 'cutter', player.index).voxelsRemoved;
    };
    if (previous && (hit.type === 'voxel' || hit.owner?.type === 'island') && dotVec3(previous.normal, hit.normal) > 0.9) {
      const gap = distanceVec3(previous.point, hit.point);
      if (gap > t.sweepStepM && gap <= t.sweepMaxM) {
        const steps = Math.min(8, Math.ceil(gap / t.sweepStepM));
        for (let step = 1; step < steps; step++) cut(lerpVec3(previous.point, hit.point, step / steps));
      }
    }
    cut(hit.point);
    if (hit.type === 'ground') host.markGroundDirty(hit.point[0], hit.point[2], 1.5);
    else player.cutter.lastCut = { point: copyVec3(hit.point), normal: copyVec3(hit.normal) };
    this.creditDestruction(player.index, removed);
  }

  // ---------------------------------------------------------------- vehicles
  /**
   * A round or cutter pulse on a Cybercab or cable car: the client dents and burns its voxel body
   * where it was struck; accumulated damage wrecks a driving cab or derails a running car, and a
   * wreck already loose is shoved by each hit.
   */
  private strikeVehicle(ref: BodyRef, point: Vec3, direction: Vec3, cause: 'bullet' | 'cutter', owner: number) {
    const host = this.host;
    const t = WEAPON_TUNING.vehicle;
    const cab = ref.kind === 'cybercab' ? ref.cab! : null;
    const car = ref.kind === 'cable_car' ? ref.car! : null;
    const key = cab ? thrownKey('cybercab', cab.id) : thrownKey('cable_car', car!.index);
    const total = (this.vehicleDamage.get(key) ?? 0) + (cause === 'bullet' ? t.bulletDamage : t.cutterDamage);
    this.vehicleDamage.set(key, total);
    host.emitCombat({
      kind: 'vehicle_hit',
      vehicle: cab ? 'cybercab' : 'cable_car',
      id: cab ? cab.id : car!.index,
      point: copyVec3(point),
      direction: copyVec3(direction),
      radius: cause === 'bullet' ? t.bulletDentM : t.cutterDentM,
      cause,
      tick: host.tick,
    });
    const loose = cab ? cab.mode === 'wrecked' : car!.mode === 'derailed';
    if (!loose) {
      const limit = cab ? t.cabWreckDamage : t.carDerailDamage;
      if (total >= limit) this.pushBody(ref, [direction[0] * 2.5, 1.5, direction[2] * 2.5], owner, cab ? 'impact' : 'blast');
      return;
    }
    if (cab) this.addHeat(cab, cause === 'bullet' ? 0.06 : 0.15, owner);
    const shove = (cause === 'bullet' ? t.bulletShoveMps : t.cutterShoveMps) * ref.mass;
    ref.body.applyImpulseAtPoint({ x: direction[0] * shove, y: direction[1] * shove, z: direction[2] * shove }, { x: point[0], y: point[1], z: point[2] }, true);
  }

  // ---------------------------------------------------------------- portals
  /**
   * Portal Ring shot. The whole elliptical opening must lie flat on solid backing with open air in
   * front: nine points (centre and eight round the rim) are tested. A footprint that hangs past a
   * roof edge or corner slides up to `slideM` onto the wall; one that cannot fit fizzles.
   * Returns false only when the shot met nothing to strike.
   */
  private placePortal(player: V4PlayerRuntime, eye: Vec3, direction: Vec3) {
    const host = this.host;
    const hit = this.raycastWorld(eye, direction, WEAPON_TUNING.portal.range, { ignorePlayer: player.index, players: false, bodies: false, water: false });
    if (!hit) return false;
    const end = player.nextPortal;
    const fitted = hit.type === 'voxel' || hit.type === 'ground' ? this.fitPortal(player, hit.point, hit.normal) : null;
    if (!fitted) {
      host.emitCombat({ kind: 'portal_rejected', player: player.index, end, position: copyVec3(hit.point), normal: copyVec3(hit.normal), tick: host.tick });
      return true;
    }
    this.setPortal(player.index, end, fitted, hit.normal);
    return true;
  }

  /** The in-plane axes of a portal on a surface with normal `n`: wall rings stand upright. */
  private portalAxes(player: V4PlayerRuntime, n: Vec3) {
    const reference: Vec3 = Math.abs(n[1]) > 0.7 ? viewDirection(player.mover.yaw, 0) : [0, 1, 0];
    const right = normalizeVec3(crossVec3(reference, n));
    const up = normalizeVec3(crossVec3(n, right));
    return { right, up };
  }

  /** Lift a wall ring so its lower rim clears the street. */
  private standOnStreet(center: Vec3, n: Vec3) {
    if (Math.abs(n[1]) > 0.7) return center;
    const half = WEAPON_TUNING.portal.halfHeight;
    const ground = this.host.groundHeightAt(center[0], center[2]);
    if (center[1] - half < ground + 0.02) center[1] = ground + half + 0.02;
    return center;
  }

  /** A surface point (on the plane of the hit) where the whole opening fits, nearest first, or null. */
  fitPortal(player: V4PlayerRuntime, point: Vec3, normal: Vec3): Vec3 | null {
    const n = normalizeVec3(normal);
    if (lengthVec3(n) < 0.5) return null;
    const t = WEAPON_TUNING.portal;
    const { right, up } = this.portalAxes(player, n);
    const candidates: { du: number; dv: number; d2: number }[] = [];
    const steps = Math.round(t.slideM / t.slideStepM);
    for (let i = -steps; i <= steps; i++)
      for (let j = -steps; j <= steps; j++) {
        const du = i * t.slideStepM,
          dv = j * t.slideStepM;
        const d2 = du * du + dv * dv;
        if (d2 <= t.slideM * t.slideM + 1e-9) candidates.push({ du, dv, d2 });
      }
    // Nearest first; ties prefer a vertical slide (off a roof edge) over a sideways one.
    candidates.sort((a, b) => a.d2 - b.d2 || Math.abs(a.du) - Math.abs(b.du) || a.dv - b.dv || a.du - b.du);
    for (const { du, dv } of candidates) {
      const center = this.standOnStreet(addScaledVec3(addScaledVec3(point, right, du), up, dv), n);
      if (this.portalFootprintClear(center, n, right, up)) return center;
    }
    return null;
  }

  /**
   * The footprint test over `PORTAL_FOOTPRINT` (the nine-point grid of centre and rim octants,
   * densified so a window or gap between samples is still found). Each point needs solid backing
   * just behind the plane and open air just in front.
   */
  portalFootprintClear(center: Vec3, n: Vec3, right: Vec3, up: Vec3) {
    const host = this.host;
    const t = WEAPON_TUNING.portal;
    const floor = n[1] > 0.7;
    for (const [angle, reach] of PORTAL_FOOTPRINT) {
      const s = addScaledVec3(addScaledVec3(center, right, Math.cos(angle) * t.halfWidth * reach), up, Math.sin(angle) * t.halfHeight * reach);
      const behind = addScaledVec3(s, n, -t.backingDepthM);
      const ahead = addScaledVec3(s, n, t.clearanceM);
      const groundBehind = host.groundHeightAt(behind[0], behind[2]);
      const backed = host.field.isSolidAt(behind[0], behind[1], behind[2]) || (floor && Math.abs(s[1] - host.groundHeightAt(s[0], s[2])) < 0.3) || behind[1] <= groundBehind;
      if (!backed) return false;
      if (host.field.isSolidAt(ahead[0], ahead[1], ahead[2]) || ahead[1] < host.groundHeightAt(ahead[0], ahead[2]) - 0.02) return false;
    }
    return true;
  }

  /** Place one end of a player's portal pair, centred at `point` on a surface (tests and the network). */
  setPortal(playerIndex: number, end: 0 | 1, point: Vec3, normal: Vec3): PortalEnd | null {
    const host = this.host;
    const player = host.players[playerIndex];
    const n = normalizeVec3(normal);
    if (lengthVec3(n) < 0.5) return null;
    const t = WEAPON_TUNING.portal;
    const { right, up } = this.portalAxes(player, n);
    // A wall ring stands on the street so that a player can walk straight through.
    const center = this.standOnStreet(addScaledVec3(point, n, 0.05), n);
    const portal: PortalEnd = { center, normal: n, right, up, halfWidth: t.halfWidth, halfHeight: t.halfHeight, probe: addScaledVec3(center, n, -0.15), placedTick: host.tick };
    player.portals[end] = portal;
    player.nextPortal = end === 0 ? 1 : 0;
    player.portalExpireTick = host.tick + ticksFor(t.lifetimeSec);
    host.emitCombat({ kind: 'portal_placed', player: playerIndex, end, center: portal.center, normal: n, tick: host.tick });
    return portal;
  }

  private stepPortalLifetimes() {
    const host = this.host;
    for (const player of host.players) {
      for (const end of [0, 1] as const) {
        const portal = player.portals[end];
        if (!portal) continue;
        const probe = portal.probe;
        const expired = host.tick >= player.portalExpireTick;
        const mounted = host.field.isSolidAt(probe[0], probe[1], probe[2]) || probe[1] <= host.groundHeightAt(probe[0], probe[2]) + 0.05;
        if (!expired && mounted) continue;
        player.portals[end] = null;
        host.emitCombat({ kind: 'portal_closed', player: player.index, end, reason: expired ? 'expired' : 'mount_destroyed', tick: host.tick });
      }
    }
  }

  /**
   * Carry a vector through a linked pair: coordinates in the entry's (right, up, normal) frame
   * come out in the exit's frame turned half a turn about its up axis, so what goes into the
   * entry's face leaves the exit's face. A proper rotation: lengths and handedness are kept.
   */
  static portalDirection(entry: PortalEnd, exit: PortalEnd, v: Vec3): Vec3 {
    const x = dotVec3(v, entry.right),
      y = dotVec3(v, entry.up),
      z = dotVec3(v, entry.normal);
    return addScaledVec3(addScaledVec3(scaleVec3(exit.right, -x), exit.up, y), exit.normal, -z);
  }

  /** A point near the entry plane, carried to the same place relative to the exit. */
  static portalPoint(entry: PortalEnd, exit: PortalEnd, p: Vec3): Vec3 {
    return addVec3(exit.center, CombatSystem.portalDirection(entry, exit, subtractVec3(p, entry.center)));
  }

  /** The rotation `portalDirection` applies, as a quaternion (for bodies). */
  static portalRotation(entry: PortalEnd, exit: PortalEnd): Quat {
    const c0 = CombatSystem.portalDirection(entry, exit, [1, 0, 0]),
      c1 = CombatSystem.portalDirection(entry, exit, [0, 1, 0]),
      c2 = CombatSystem.portalDirection(entry, exit, [0, 0, 1]);
    // Columns c0, c1, c2 of the rotation matrix; element (row r, column c) is c<c>[r].
    const m00 = c0[0], m01 = c1[0], m02 = c2[0];
    const m10 = c0[1], m11 = c1[1], m12 = c2[1];
    const m20 = c0[2], m21 = c1[2], m22 = c2[2];
    const trace = m00 + m11 + m22;
    let q: Quat;
    if (trace > 0) {
      const s = Math.sqrt(trace + 1) * 2;
      q = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, s / 4];
    } else if (m00 > m11 && m00 > m22) {
      const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
      q = [s / 4, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
    } else if (m11 > m22) {
      const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
      q = [(m01 + m10) / s, s / 4, (m12 + m21) / s, (m02 - m20) / s];
    } else {
      const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
      q = [(m02 + m20) / s, (m12 + m21) / s, s / 4, (m10 - m01) / s];
    }
    return quatNormalize(q);
  }

  /**
   * Exit velocity: the velocity carried through the pair's frames, times `scale`. A grazing entry
   * still leaves the exit face at a fifth of its speed or more, so it cannot skim back into the wall.
   */
  static portalExitVelocity(velocity: Vec3, entry: PortalEnd, exit: PortalEnd, scale: number) {
    const speed = lengthVec3(velocity);
    if (speed < 1e-6) return { velocity: scaleVec3(exit.normal, 0.5), speedIn: 0, speedOut: 0.5 };
    let direction = normalizeVec3(CombatSystem.portalDirection(entry, exit, velocity));
    const along = dotVec3(direction, exit.normal);
    if (along < 0.2) direction = normalizeVec3(addScaledVec3(direction, exit.normal, 0.2 - along));
    const speedOut = speed * scale;
    return { velocity: scaleVec3(direction, speedOut), speedIn: speed, speedOut };
  }

  private portalPairs() {
    const pairs: { owner: number; entry: PortalEnd; exit: PortalEnd }[] = [];
    for (const player of this.host.players) {
      const [a, b] = player.portals;
      if (!a || !b) continue;
      pairs.push({ owner: player.index, entry: a, exit: b }, { owner: player.index, entry: b, exit: a });
    }
    return pairs;
  }

  /** Inside the elliptical opening (grown by `margin` metres). */
  private insideOpening(point: Vec3, portal: PortalEnd, margin = 0) {
    const offset = subtractVec3(point, portal.center);
    const u = dotVec3(offset, portal.right) / (portal.halfWidth + margin);
    const v = dotVec3(offset, portal.up) / (portal.halfHeight + margin);
    return u * u + v * v <= 1;
  }

  /** Keep an in-plane offset inside the opening, `inset` metres from its rim. */
  private clampToOpening(offset: Vec3, portal: PortalEnd, inset: number): Vec3 {
    const u = dotVec3(offset, portal.right),
      v = dotVec3(offset, portal.up);
    const a = Math.max(0.05, portal.halfWidth - inset),
      b = Math.max(0.05, portal.halfHeight - inset);
    const k = Math.hypot(u / a, v / b);
    const s = k > 1 ? 1 / k : 1;
    return addScaledVec3(scaleVec3(portal.right, u * s), portal.up, v * s);
  }

  private tryProjectilePortal(projectile: Projectile, direction: Vec3, length: number) {
    if (this.host.tick - projectile.lastPortalTick < ticksFor(WEAPON_TUNING.portal.reentryCooldownSec)) return false;
    for (const { owner, entry, exit } of this.portalPairs()) {
      const s0 = dotVec3(subtractVec3(projectile.position, entry.center), entry.normal);
      const s1 = s0 + dotVec3(direction, entry.normal) * length;
      if (!(s0 > 0 && s1 <= 0)) continue;
      const t = s0 / (s0 - s1);
      const crossing = addScaledVec3(projectile.position, direction, length * t);
      if (!this.insideOpening(crossing, entry)) continue;
      const mapped = CombatSystem.portalExitVelocity(projectile.velocity, entry, exit, projectile.portalBoostSpent ? 1 : WEAPON_TUNING.portal.exitScale);
      // The same spot of the opening, carried across; the remaining travel this tick is dropped.
      projectile.position = addScaledVec3(CombatSystem.portalPoint(entry, exit, crossing), exit.normal, 0.3);
      projectile.previousPosition = copyVec3(projectile.position);
      projectile.velocity = mapped.velocity;
      projectile.lastPortalTick = this.host.tick;
      projectile.portalBoostSpent = true;
      if (owner !== projectile.owner && this.host.isEnemy(owner, projectile.owner)) projectile.redirectedBy = owner;
      this.noteTraversal('projectile', projectile.id, owner, mapped.speedIn, mapped.speedOut);
      return true;
    }
    return false;
  }

  /**
   * A hitscan ray (carbine, cutter) that enters a linked opening before it meets anything else
   * continues from the exit. Returns the ray segments travelled and the final hit.
   */
  private traceThroughPortals(origin: Vec3, direction: Vec3, range: number, options: RayQueryOptions) {
    let from = origin,
      dir = direction,
      left = range;
    const segments: { from: Vec3; to: Vec3 }[] = [];
    for (let pass = 0; pass < 3; pass++) {
      let hit = this.raycastWorld(from, dir, left, options);
      // The valve sphere extends above the top of the physical cylinder.
      for (const item of this.canisters.items.values()) {
        if (!item.live) continue;
        const center = item.valve;
        const offset = subtractVec3(center, from);
        const along = dotVec3(offset, dir);
        const discriminant = 0.09 ** 2 - dotVec3(offset, offset) + along ** 2;
        if (along < 0 || discriminant < 0) continue;
        const distance = Math.max(0, along - Math.sqrt(discriminant));
        if (distance >= (hit?.distance ?? left)) continue;
        const point = addScaledVec3(from, dir, distance);
        hit = { type: 'body', distance, point, normal: normalizeVec3(subtractVec3(point, center)),
          playerIndex: -1, owner: { type: 'canister', kind: 'canister', id: item.id }, collider: item.collider, material: 0 };
      }
      let through: { entry: PortalEnd; exit: PortalEnd; t: number } | null = null;
      for (const { entry, exit } of this.portalPairs()) {
        const facing = -dotVec3(dir, entry.normal);
        if (facing <= 1e-4) continue;
        const t = dotVec3(subtractVec3(from, entry.center), entry.normal) / facing;
        if (t <= 1e-3 || t > (hit ? hit.distance + 0.06 : left) || (through && t >= through.t)) continue;
        if (!this.insideOpening(addScaledVec3(from, dir, t), entry)) continue;
        through = { entry, exit, t };
      }
      if (!through) {
        segments.push({ from, to: hit ? hit.point : addScaledVec3(from, dir, left) });
        return { hit, segments, direction: dir, origin: from };
      }
      const crossing = addScaledVec3(from, dir, through.t);
      segments.push({ from, to: crossing });
      left -= through.t;
      from = addScaledVec3(CombatSystem.portalPoint(through.entry, through.exit, crossing), through.exit.normal, 0.02);
      dir = normalizeVec3(CombatSystem.portalDirection(through.entry, through.exit, dir));
    }
    return { hit: null, segments, direction: dir, origin: from };
  }

  private noteTraversal(entity: 'player' | 'projectile' | 'body', id: number, owner: number, speedIn: number, speedOut: number) {
    this.portalTraversals++;
    this.lastPortalRatio = speedOut / Math.max(1e-9, speedIn);
    this.host.emitCombat({ kind: 'portal_traversal', entity, id, owner, speedIn, speedOut, tick: this.host.tick });
  }

  /**
   * Player traversal, run just before the movement step: the AABB will reach the opening this
   * tick while moving into it. Checking first lets floor and wall rings swallow the player before
   * voxel collision stops them. An obstructed exit rejects the transit. Position, velocity and view
   * are all carried through the pair's frames.
   */
  traversePlayerPortal(player: V4PlayerRuntime) {
    const host = this.host;
    if (!player.alive || host.tick - player.lastPortalTick < ticksFor(WEAPON_TUNING.portal.reentryCooldownSec)) return false;
    const mover = player.mover;
    const height = bodyHeight(mover);
    for (const { owner, entry, exit } of this.portalPairs()) {
      const closingSpeed = -dotVec3(mover.velocity, entry.normal);
      if (closingSpeed < 0.3) continue;
      const center = bodyCenter(mover);
      const s = dotVec3(subtractVec3(center, entry.center), entry.normal);
      const extent = Math.abs(entry.normal[0]) * APEX_TUNING.halfWidth + Math.abs(entry.normal[1]) * (height / 2) + Math.abs(entry.normal[2]) * APEX_TUNING.halfWidth;
      if (s > extent + 0.08 + closingSpeed * FIXED_STEP_SEC || s < -0.6) continue;
      const onPlane = addScaledVec3(center, entry.normal, -s);
      if (!this.insideOpening(onPlane, entry)) continue;
      const exitExtent = Math.abs(exit.normal[0]) * APEX_TUNING.halfWidth + Math.abs(exit.normal[1]) * (height / 2) + Math.abs(exit.normal[2]) * APEX_TUNING.halfWidth;
      const across = this.clampToOpening(CombatSystem.portalDirection(entry, exit, subtractVec3(onPlane, entry.center)), exit, 0.3);
      const exitCenter = this.portalExitCenter(addScaledVec3(addVec3(exit.center, across), exit.normal, exitExtent + 0.12), exit, height);
      if (!exitCenter) continue;
      const mapped = CombatSystem.portalExitVelocity(mover.velocity, entry, exit, player.portalBoostSpent ? 1 : WEAPON_TUNING.portal.exitScale);
      // The view turns with the pair, as walking through a doorway into another street.
      const look = CombatSystem.portalDirection(entry, exit, viewDirection(mover.yaw, mover.pitch));
      const level = Math.hypot(look[0], look[2]);
      const yaw = level > 0.05 ? Math.atan2(-look[0], -look[2]) : Math.abs(mapped.velocity[0]) + Math.abs(mapped.velocity[2]) > 0.2 ? Math.atan2(-mapped.velocity[0], -mapped.velocity[2]) : mover.yaw;
      const pitch = clamp(Math.atan2(look[1], Math.max(level, 1e-6)), -1.45, 1.45);
      const turn = Math.atan2(Math.sin(yaw - mover.yaw), Math.cos(yaw - mover.yaw));
      // Until the client's own view catches up, its input still faces the old street; carry the turn.
      player.portalYawCarry = Math.abs(turn) > PORTAL_YAW_CARRY_MIN_RAD ? { fromYaw: mover.yaw, turn, untilTick: host.tick + ticksFor(PORTAL_YAW_CARRY_SEC) } : null;
      placeMover(mover, [exitCenter[0], exitCenter[1] - height / 2, exitCenter[2]], yaw, mapped.velocity);
      mover.pitch = pitch;
      player.previousPosition = copyVec3(mover.position);
      player.lastPortalTick = host.tick;
      player.portalBoostSpent = true;
      if (owner !== player.index && host.isEnemy(owner, player.index)) {
        player.portalFlingCredit = owner;
        player.portalFlingUntilTick = host.tick + ticksFor(WEAPON_TUNING.portal.creditSec);
        host.creditPlayer(player.index, owner);
      }
      this.noteTraversal('player', player.index, owner, mapped.speedIn, mapped.speedOut);
      return true;
    }
    return false;
  }

  /**
   * Where a player leaving `exit` may stand: the mapped spot first, then pushed further out along
   * the normal (up to 1.5 m) and stepped up (up to 0.75 m) onto a planter, bench or stoop in front
   * of the wall, nearest first. Null when every candidate is blocked.
   */
  private portalExitCenter(start: Vec3, exit: PortalEnd, height: number): Vec3 | null {
    const host = this.host;
    const halfWidth = APEX_TUNING.halfWidth;
    const candidates: { push: number; lift: number }[] = [];
    for (let push = 0; push <= 1.5 + 1e-9; push += 0.25) for (let lift = 0; lift <= 0.75 + 1e-9; lift += 0.25) candidates.push({ push, lift });
    candidates.sort((a, b) => a.push + a.lift * 1.5 - (b.push + b.lift * 1.5) || a.push - b.push);
    for (const { push, lift } of candidates) {
      const center = addScaledVec3(start, exit.normal, push);
      const feet: Vec3 = [center[0], center[1] - height / 2 + lift, center[2]];
      const ground = host.groundHeightAt(feet[0], feet[2]);
      if (feet[1] < ground - 0.45) continue;
      // A stepped-up spot must stand on something (within a quarter metre), not hang in the air.
      if (lift > 0 && feet[1] - ground > 0.26 && !boxOverlapsSolid(this.movementSolid, feet[0] - halfWidth, feet[1] - 0.26, feet[2] - halfWidth, feet[0] + halfWidth, feet[1] - 0.01, feet[2] + halfWidth)) continue;
      if (boxOverlapsSolid(this.movementSolid, feet[0] - halfWidth, feet[1], feet[2] - halfWidth, feet[0] + halfWidth, feet[1] + height, feet[2] + halfWidth)) continue;
      return [feet[0], feet[1] + height / 2, feet[2]];
    }
    return null;
  }

  /** The yaw a player's movement should face this tick: their input, turned by a portal they just crossed. */
  movementYaw(player: V4PlayerRuntime, inputYaw: number) {
    const carry = player.portalYawCarry;
    if (!carry) return inputYaw;
    const stale = Math.abs(Math.atan2(Math.sin(inputYaw - carry.fromYaw), Math.cos(inputYaw - carry.fromYaw))) < PORTAL_YAW_CARRY_MIN_RAD;
    if (this.host.tick > carry.untilTick || !stale) {
      player.portalYawCarry = null;
      return inputYaw;
    }
    return inputYaw + carry.turn;
  }

  /** Wrecked cabs, loose rubble and dummy torsos crossing an opening keep momentum, spin and attitude. */
  private stepBodyPortals() {
    const host = this.host;
    const pairs = this.portalPairs();
    if (pairs.length === 0) return;
    const until = host.tick + ticksFor(WEAPON_TUNING.portal.creditSec);
    const visit = (key: string, position: Vec3, previous: Vec3, body: R.RigidBody, id: number, snap: (target: Vec3, rotation: Quat) => void, credit: (owner: number) => void, reach = 0.4) => {
      for (const { owner, entry, exit } of pairs) {
        const s0 = dotVec3(subtractVec3(previous, entry.center), entry.normal);
        const s1 = dotVec3(subtractVec3(position, entry.center), entry.normal);
        if (!(s0 > 0 && s1 <= reach)) continue;
        const onPlane = addScaledVec3(position, entry.normal, -s1);
        if (!this.insideOpening(onPlane, entry, 0.6)) continue;
        const velocity = fromRapierVector(body.linvel());
        if (-dotVec3(velocity, entry.normal) < 0.5) continue;
        const mapped = CombatSystem.portalExitVelocity(velocity, entry, exit, this.boostedBodies.has(key) ? 1 : WEAPON_TUNING.portal.exitScale);
        this.boostedBodies.add(key);
        const across = this.clampToOpening(CombatSystem.portalDirection(entry, exit, subtractVec3(onPlane, entry.center)), exit, 0);
        const target = addScaledVec3(addVec3(exit.center, across), exit.normal, 2.2);
        const turn = CombatSystem.portalRotation(entry, exit);
        const rotation = quatNormalize(quatMultiply(turn, fromRapierRotation(body.rotation())));
        const spin = CombatSystem.portalDirection(entry, exit, fromRapierVector(body.angvel()));
        body.setTranslation({ x: target[0], y: target[1], z: target[2] }, true);
        body.setRotation({ x: rotation[0], y: rotation[1], z: rotation[2], w: rotation[3] }, true);
        body.setLinvel({ x: mapped.velocity[0], y: mapped.velocity[1], z: mapped.velocity[2] }, true);
        body.setAngvel({ x: spin[0], y: spin[1], z: spin[2] }, true);
        // Both ends of the interpolation pair move together, so renderers never blend across the opening.
        snap(target, rotation);
        credit(owner);
        this.noteTraversal('body', id, owner, mapped.speedIn, mapped.speedOut);
        return;
      }
    };
    for (const item of this.canisters.items.values()) {
      if (!item.live || item.holder >= 0 || item.puppet >= 0 || !item.body.isDynamic()) continue;
      visit(thrownKey('canister', item.id), item.position, item.previousPosition, item.body, item.id, (point) => {
        item.previousPosition = point;
        item.incoming = fromRapierVector(item.body.linvel());
      }, owner => { item.portalOwner = owner; });
    }
    for (const island of host.fracture.islands) {
      if (island.settled || island.desc.massKg > 5000) continue;
      const snap = (target: Vec3, rotation: Quat) => {
        island.position = copyVec3(target);
        island.previousPosition = copyVec3(target);
        island.rotation = copyQuat(rotation);
        island.previousRotation = copyQuat(rotation);
      };
      visit(thrownKey('island', island.islandId), island.position, island.previousPosition, island.body, island.islandId, snap, (owner) => {
        island.linearVelocity = fromRapierVector(island.body.linvel());
        if (island.cargo && island.creditUntilTick >= host.tick) {
          // Preserve the releaser and retain the portal seat as secondary credit.
          island.instigator = owner;
          island.instigatorUntilTick = until;
        } else island.creditPlayer = owner;
        island.creditUntilTick = until;
      }, island.cargo ? 0.65 : 0.4);
    }
    for (const cab of host.traffic.cabs) {
      if (cab.mode !== 'wrecked' || cab.puppet >= 0) continue;
      const snap = (target: Vec3, rotation: Quat) => {
        cab.position = copyVec3(target);
        cab.previousPosition = copyVec3(target);
        cab.rotation = copyQuat(rotation);
        cab.previousRotation = copyQuat(rotation);
      };
      visit(thrownKey('cybercab', cab.id), cab.position, cab.previousPosition, cab.body, cab.id, snap, (owner) => {
        if (!this.thrown.has(thrownKey('cybercab', cab.id)) && cab.thermal !== 'venting') cab.creditPlayer = owner;
        cab.creditUntilTick = until;
        cab.incoming = [0, 0, 0];
      }, 1.85);
    }
    for (const dummy of host.traffic.dummies) {
      if (dummy.mode !== 'ragdoll') continue;
      const torso = dummy.parts[0];
      const snap = (target: Vec3, rotation: Quat) => {
        // Limbs follow the torso across, keeping their offsets turned with it.
        const turn = quatMultiply(rotation, quatConjugate(torso.rotation));
        for (const part of dummy.parts) {
          if (part === torso) continue;
          const offset = rotateVec3(turn, subtractVec3(part.position, torso.position));
          const placed = addVec3(target, offset);
          const partRotation = quatNormalize(quatMultiply(turn, part.rotation));
          const v = rotateVec3(turn, fromRapierVector(part.body.linvel()));
          part.body.setTranslation({ x: placed[0], y: placed[1], z: placed[2] }, true);
          part.body.setRotation({ x: partRotation[0], y: partRotation[1], z: partRotation[2], w: partRotation[3] }, true);
          part.body.setLinvel({ x: v[0], y: v[1], z: v[2] }, true);
          part.position = placed;
          part.previousPosition = copyVec3(placed);
          part.rotation = partRotation;
          part.previousRotation = copyQuat(partRotation);
        }
        torso.position = copyVec3(target);
        torso.previousPosition = copyVec3(target);
        torso.rotation = copyQuat(rotation);
        torso.previousRotation = copyQuat(rotation);
      };
      visit(thrownKey('dummy', dummy.index), torso.position, torso.previousPosition, torso.body, dummy.index, snap, (owner) => {
        dummy.creditPlayer = owner;
        dummy.creditUntilTick = until;
      });
    }
  }

  private readonly movementSolid: MovementEnvironment = {
    isSolidVoxel: (ix, iy, iz) => this.host.field.isSolidVoxel(ix, iy, iz),
    groundHeightAt: (x, z) => this.host.groundHeightAt(x, z),
    raycastAnchor: () => null,
    isAnchorValid: () => true,
  };

  // ---------------------------------------------------------------- gravity sling
  private updateSling(player: V4PlayerRuntime, input: V4PlayerInput, pressed: Record<string, boolean>) {
    const sling = player.sling;
    if (!sling) {
      if (pressed.fire && player.slingRecoverTicks === 0) this.startLift(player);
      return;
    }
    if (!input.fire) {
      if (sling.liftTicks > 0) this.dropProp(player);
      else this.throwProp(player);
      return;
    }
    if (sling.liftTicks > 0) {
      if (sling.target && !this.targetBody(sling.target)) {
        player.sling = null;
        return;
      }
      if (--sling.liftTicks > 0) return;
      this.finishLift(player);
    }
    this.holdProp(player);
  }

  private propClassFor(ref: BodyRef): PropClass {
    if (ref.canister) return 'canister';
    if (ref.kind === 'cybercab') return 'cybercab';
    if (ref.kind === 'dummy' || ref.island?.pavingBlock) return 'sign';
    return ref.mass < WEAPON_TUNING.sling.slabMassKg ? 'sign' : 'slab';
  }

  private startLift(player: V4PlayerRuntime) {
    const host = this.host;
    const t = WEAPON_TUNING.sling;
    const eye = eyePosition(player.mover);
    const direction = viewDirection(player.mover.yaw, player.mover.pitch);
    // Live players are never grabbed, so the ray ignores them entirely.
    const hit = this.raycastWorld(eye, direction, t.range, { players: false, water: false });
    if (!hit) return;
    let target: SlingTarget | null = null;
    if (hit.type === 'body') {
      const ref = this.bodyRef(hit.owner);
      if (ref?.canister && ref.canister.holder < 0 && ref.canister.puppet < 0) target = { type: 'canister', canisterId: ref.canister.id };
      else if (ref?.kind === 'island' && ref.mass <= t.maxLiftMassKg) target = { type: 'island', islandId: ref.island!.islandId };
      else if (ref?.kind === 'cybercab') target = { type: 'cybercab', cabId: ref.cab!.id };
      else if (ref?.kind === 'dummy') target = { type: 'dummy', dummyIndex: ref.dummy!.index };
    }
    if (target) {
      const propClass = this.propClassFor(this.targetBody(target)!);
      const ticks = ticksFor(t.classes[propClass].liftSec);
      player.sling = { target, pavingPoint: null, propClass, liftTicks: ticks, liftTotalTicks: ticks };
    } else if (hit.type === 'ground') {
      const ticks = ticksFor(t.pavingLiftSec);
      player.sling = { target: null, pavingPoint: copyVec3(hit.point), propClass: 'sign', liftTicks: ticks, liftTotalTicks: ticks };
    }
  }

  private finishLift(player: V4PlayerRuntime) {
    const host = this.host;
    const sling = player.sling!;
    if (!sling.target) {
      const island = host.fracture.createPavingBlock(sling.pavingPoint!);
      host.markGroundDirty(island.position[0], island.position[2], 1.5);
      sling.target = { type: 'island', islandId: island.islandId };
      host.emitCombat({ kind: 'paving_lifted', player: player.index, position: copyVec3(island.position), tick: host.tick });
    }
    const ref = this.targetBody(sling.target);
    if (!ref) {
      player.sling = null;
      return;
    }
    if (ref.cab) this.thrown.delete(thrownKey('cybercab', ref.cab.id));
    if (ref.canister) {
      if (ref.canister.holder >= 0 || ref.canister.puppet >= 0) { player.sling = null; return; }
      ref.canister.holder = player.index;
      ref.canister.thrower = -1;
      this.thrown.delete(thrownKey('canister', ref.canister.id));
      for (const charge of this.charges) this.disarmMovingCharge(charge);
    }
    this.pushBody(ref, [0, 1, 0], player.index, 'sling');
    host.emitCombat({ kind: 'sling_grab', player: player.index, target: sling.target, tick: host.tick });
  }

  /** The prop a player is carrying, once lifted. */
  heldBody(player: V4PlayerRuntime) {
    const sling = player.sling;
    return sling && sling.liftTicks === 0 && sling.target ? this.targetBody(sling.target)?.body ?? null : null;
  }

  private holdProp(player: V4PlayerRuntime) {
    const sling = player.sling;
    if (!sling?.target) return;
    const t = WEAPON_TUNING.sling;
    const ref = this.targetBody(sling.target);
    if (!ref || ref.body.bodyType() !== R.RigidBodyType.Dynamic) {
      player.sling = null;
      return;
    }
    // Big props hang farther out by their own reach, and never drag on the street.
    const reach = ref.kind === 'cybercab' ? CYBERCAB_DIMENSIONS.lengthM / 2 : ref.island ? Math.min(2, (Math.max(...ref.island.desc.dims) * VOXEL_SIZE_M) / 2) : 0;
    const hold = addScaledVec3(eyePosition(player.mover), viewDirection(player.mover.yaw, player.mover.pitch), player.slingDistanceM + reach);
    hold[1] = Math.max(hold[1], this.host.groundHeightAt(hold[0], hold[2]) + 0.4 + reach * 0.5);
    // The center of mass rides the center mark, so a throw leaves from where the player is aiming.
    const desired = scaleVec3(subtractVec3(hold, fromRapierVector(ref.body.worldCom())), t.holdGain);
    const speed = lengthVec3(desired);
    const limited = speed > t.maxHoldSpeed ? scaleVec3(desired, t.maxHoldSpeed / speed) : desired;
    ref.body.setLinvel({ x: limited[0], y: limited[1], z: limited[2] }, true);
    const angular = ref.body.angvel();
    ref.body.setAngvel({ x: angular.x * 0.9, y: angular.y * 0.9, z: angular.z * 0.9 }, true);
    if (ref.island) ref.island.creditUntilTick = Math.max(ref.island.creditUntilTick, this.host.tick + 2);
  }

  private throwProp(player: V4PlayerRuntime) {
    const sling = player.sling;
    if (!sling?.target) return;
    player.sling = null;
    player.slingRecoverTicks = ticksFor(WEAPON_TUNING.sling.recoverSec);
    const t = WEAPON_TUNING.sling;
    const ref = this.targetBody(sling.target);
    if (!ref || ref.body.bodyType() !== R.RigidBodyType.Dynamic) return;
    const direction = viewDirection(player.mover.yaw, player.mover.pitch);
    const speed = t.classes[sling.propClass].throwSpeed;
    if (ref.canister) {
      ref.canister.holder = -1;
      ref.canister.thrower = player.index;
      ref.canister.open(player.index, this.host.tick);
    }
    if (ref.cab) ref.cab.thrownImpact = false;
    this.pushBody(ref, [0, 0, 0], player.index, 'sling');
    ref.body.setLinvel({ x: direction[0] * speed, y: direction[1] * speed, z: direction[2] * speed }, true);
    const key = thrownKey(ref.kind, sling.target.type === 'canister' ? sling.target.canisterId : sling.target.type === 'island' ? sling.target.islandId : sling.target.type === 'cybercab' ? sling.target.cabId : sling.target.dummyIndex);
    this.thrown.set(key, { owner: player.index, propClass: sling.propClass, untilTick: this.host.tick + ticksFor(t.thrownSec), hit: new Set() });
    this.boostedBodies.delete(key);
    player.shotsFired++;
    player.spawnProtectionTicks = 0;
    this.host.emitCombat({ kind: 'sling_throw', player: player.index, target: sling.target, tick: this.host.tick });
  }

  /** Let go without throwing (swap, KO, R, or releasing before the lift completes). */
  private dropProp(player: V4PlayerRuntime) {
    const sling = player.sling;
    if (!sling) return;
    player.sling = null;
    if (!sling.target || sling.liftTicks > 0) return;
    const ref = this.targetBody(sling.target);
    if (ref?.canister) {
      ref.canister.holder = -1;
      for (const charge of this.charges) {
        if (charge.mount?.type === 'canister' && charge.mount.canisterId === ref.canister.id) charge.stuckTick = this.host.tick;
      }
    }
    if (ref && ref.body.bodyType() === R.RigidBodyType.Dynamic) {
      const v = player.mover.velocity;
      ref.body.setLinvel({ x: v[0] * 0.3, y: 0, z: v[2] * 0.3 }, true);
    }
    this.host.emitCombat({ kind: 'sling_drop', player: player.index, target: sling.target, tick: this.host.tick });
  }

  // ---------------------------------------------------------------- structural winch
  private attachWinch(player: V4PlayerRuntime, eye: Vec3, direction: Vec3) {
    const host = this.host;
    const hit = this.raycastWorld(eye, direction, WEAPON_TUNING.winch.range, { ignorePlayer: player.index, water: false });
    if (!hit) return false;
    let anchor: WinchAnchor;
    if (hit.type === 'player') anchor = { type: 'player', playerIndex: hit.playerIndex };
    else if (hit.type === 'body') {
      const ref = this.bodyRef(hit.owner);
      if (!ref || ref.canister) return false;
      const local = this.toLocal(ref.body, hit.point);
      if (ref.kind === 'island') anchor = { type: 'island', islandId: ref.island!.islandId, local };
      else if (ref.kind === 'cybercab') anchor = { type: 'cybercab', cabId: ref.cab!.id, local };
      else if (ref.kind === 'cable_car') anchor = { type: 'cable_car', carIndex: ref.car!.index, local };
      else anchor = { type: 'dummy', dummyIndex: ref.dummy!.index, local };
    } else if (hit.type === 'voxel') {
      const memberId = host.fracture.memberAtPoint(addScaledVec3(hit.point, direction, 0.1));
      anchor = memberId >= 0 ? { type: 'member', memberId, point: hit.point } : { type: 'ground', point: hit.point };
    } else anchor = { type: 'ground', point: hit.point };
    host.emitCombat({ kind: 'winch_attach', player: player.index, position: hit.point, tick: host.tick });
    if (!player.winchAnchor) {
      player.winchAnchor = anchor;
      return true;
    }
    const first = player.winchAnchor;
    player.winchAnchor = null;
    const a = this.anchorPoint(first),
      b = this.anchorPoint(anchor);
    if (!a || !b) return true;
    for (let index = this.cables.length - 1; index >= 0; index--) if (this.cables[index].owner === player.index) this.cables.splice(index, 1);
    this.cables.push({ id: this.nextId++, owner: player.index, a: first, b: anchor, restLength: distanceVec3(a, b) * WEAPON_TUNING.winch.restFraction, startTick: host.tick, tensionN: 0 });
    return true;
  }

  private toLocal(body: R.RigidBody, point: Vec3): Vec3 {
    const position = fromRapierVector(body.translation());
    const rotation = fromRapierRotation(body.rotation());
    const inverse: [number, number, number, number] = [-rotation[0], -rotation[1], -rotation[2], rotation[3]];
    return rotateVec3(inverse, subtractVec3(point, position));
  }

  private toWorld(body: R.RigidBody, local: Vec3): Vec3 {
    return addScaledVec3(fromRapierVector(body.translation()), rotateVec3(fromRapierRotation(body.rotation()), local), 1);
  }

  private anchorBody(anchor: WinchAnchor | ChargeMount): BodyRef | null {
    switch (anchor.type) {
      case 'canister':
        return this.targetBody(anchor);
      case 'island':
        return this.targetBody({ type: 'island', islandId: anchor.islandId });
      case 'cybercab':
        return this.targetBody({ type: 'cybercab', cabId: anchor.cabId });
      case 'cable_car':
        return this.carBody(anchor.carIndex);
      case 'dummy':
        return this.targetBody({ type: 'dummy', dummyIndex: anchor.dummyIndex });
      default:
        return null;
    }
  }

  private anchorPoint(anchor: WinchAnchor): Vec3 | null {
    switch (anchor.type) {
      case 'member':
      case 'ground':
        return anchor.point;
      case 'player': {
        const player = this.host.players[anchor.playerIndex];
        return player.alive ? bodyCenter(player.mover) : null;
      }
      default: {
        const ref = this.anchorBody(anchor);
        return ref ? this.toWorld(ref.body, anchor.local) : null;
      }
    }
  }

  /** A grapple hook on a vehicle or loose prop rides along with it. */
  grappleFollow(collider: R.Collider, point: Vec3, normal: Vec3): (() => Vec3 | null) | null {
    const owner = this.host.registry.get(collider.handle);
    if (!owner || owner.type === 'ground' || owner.type === 'member') return null;
    const ref = this.bodyRef(owner);
    if (!ref) return null;
    const local = this.toLocal(ref.body, point);
    const body = ref.body;
    const cell = ref.island ? islandCell(ref.island, addScaledVec3(point, normal, -0.001)) : -1;
    return () => (body.isValid() && (!ref.island || ref.island.desc.voxels[cell]) ? this.toWorld(body, local) : null);
  }

  /** A member that ripped out became an island: re-anchor the cable to it. */
  private followDetachedMember(anchor: WinchAnchor): WinchAnchor {
    if (anchor.type !== 'member' || !this.host.fracture.generator.detached[anchor.memberId]) return anchor;
    for (const island of this.host.fracture.islands) {
      if (island.memberIds.includes(anchor.memberId)) return { type: 'island', islandId: island.islandId, local: this.toLocal(island.body, anchor.point) };
    }
    return { type: 'ground', point: anchor.point };
  }

  private stepWinches() {
    const host = this.host;
    const t = WEAPON_TUNING.winch;
    for (let index = this.cables.length - 1; index >= 0; index--) {
      const cable = this.cables[index];
      cable.a = this.followDetachedMember(cable.a);
      cable.b = this.followDetachedMember(cable.b);
      const a = this.anchorPoint(cable.a),
        b = this.anchorPoint(cable.b);
      if (!a || !b || host.tick - cable.startTick > ticksFor(t.lifetimeSec)) {
        this.cables.splice(index, 1);
        host.emitCombat({ kind: 'winch_snap', player: cable.owner, position: a ?? b ?? [0, 0, 0], tick: host.tick });
        continue;
      }
      const span = subtractVec3(b, a);
      const distance = lengthVec3(span);
      const stretch = distance - cable.restLength;
      if (distance > cable.restLength * 3 + 10) {
        this.cables.splice(index, 1);
        host.emitCombat({ kind: 'winch_snap', player: cable.owner, position: a, tick: host.tick });
        continue;
      }
      const force = clamp(t.stiffness * stretch, 0, t.maxForce);
      cable.tensionN = force;
      if (force <= 0 || distance < 1e-4) continue;
      const direction = scaleVec3(span, 1 / distance);
      this.applyTension(cable, cable.a, a, direction, force);
      this.applyTension(cable, cable.b, b, scaleVec3(direction, -1), force);
    }
  }

  private applyTension(cable: WinchCable, anchor: WinchAnchor, point: Vec3, direction: Vec3, force: number) {
    const host = this.host;
    const t = WEAPON_TUNING.winch;
    if (anchor.type === 'member') {
      if (!host.fracture.isFailing(anchor.memberId) && host.fracture.loadMember(anchor.memberId, force, direction)) host.emitCombat({ kind: 'winch_rip', player: cable.owner, position: point, tick: host.tick });
      return;
    }
    if (anchor.type === 'ground') return;
    if (anchor.type === 'player') {
      const player = host.players[anchor.playerIndex];
      const deltaV = Math.min(t.maxDeltaVPerTick, (force / 85) * FIXED_STEP_SEC);
      addVelocity(player.mover, scaleVec3(direction, deltaV));
      player.mover.grounded = false;
      if (anchor.playerIndex !== cable.owner) host.creditPlayer(anchor.playerIndex, cable.owner);
      return;
    }
    const ref = this.anchorBody(anchor);
    if (!ref) return;
    if (ref.kind === 'cybercab' && ref.cab!.mode === 'driving') {
      if (force < 2e4) return;
      this.pushBody(ref, [0, 0.5, 0], cable.owner, 'impact');
    }
    if (ref.kind === 'cable_car' && ref.car!.mode !== 'derailed') {
      if (force < 1.2e5) return;
      this.pushBody(ref, [0, 0.5, 0], cable.owner, 'impact');
    }
    if (ref.kind === 'dummy' && ref.dummy!.mode !== 'ragdoll') this.pushBody(ref, [0, 1, 0], cable.owner, 'impact');
    if (ref.island?.settled) host.fracture.reactivateIsland(ref.island);
    if (ref.body.bodyType() !== R.RigidBodyType.Dynamic) return;
    const impulse = Math.min(force * FIXED_STEP_SEC, ref.mass * t.maxDeltaVPerTick);
    ref.body.applyImpulseAtPoint({ x: direction[0] * impulse, y: direction[1] * impulse, z: direction[2] * impulse }, { x: point[0], y: point[1], z: point[2] }, true);
    if (ref.island) {
      ref.island.creditPlayer = cable.owner;
      ref.island.creditUntilTick = host.tick + ticksFor(2);
    }
  }

  // ---------------------------------------------------------------- vortex
  private deployVortex(player: V4PlayerRuntime, eye: Vec3, direction: Vec3) {
    const range = WEAPON_TUNING.vortex.range;
    const hit = this.raycastWorld(eye, direction, range, { ignorePlayer: player.index, players: false, water: false });
    const center = hit ? addScaledVec3(hit.point, hit.normal, 0.6) : addScaledVec3(eye, direction, range * 0.5);
    center[1] = Math.max(center[1], this.host.groundHeightAt(center[0], center[2]) + 1.6);
    this.vortices.push({ id: this.nextId++, owner: player.index, center, startTick: this.host.tick, stage: 'pull', rubbleReactivated: 0, islands: [], cabs: [], dummies: [], players: [] });
    this.host.emitCombat({ kind: 'vortex_spawn', player: player.index, position: center, tick: this.host.tick });
  }

  private stepVortices() {
    const host = this.host;
    const t = WEAPON_TUNING.vortex;
    for (let index = this.vortices.length - 1; index >= 0; index--) {
      const vortex = this.vortices[index];
      const age = host.tick - vortex.startTick;
      if (age >= ticksFor(t.pullSec)) {
        this.flingVortex(vortex);
        this.vortices.splice(index, 1);
        continue;
      }
      const pull = (position: Vec3, mass: number): Vec3 | null => {
        const offset = subtractVec3(vortex.center, position);
        const distance = lengthVec3(offset);
        if (distance > t.radius) return null;
        const inward = distance > 1e-4 ? scaleVec3(offset, 1 / distance) : ([0, 1, 0] as Vec3);
        const tangent = normalizeVec3(crossVec3([0, 1, 0], inward));
        const scale = Math.min(1, Math.sqrt(4000 / Math.max(1, mass)));
        const strength = clamp(distance / 2, 0.15, 1) * scale;
        return [
          inward[0] * t.pullSpeed * strength + tangent[0] * t.swirlSpeed * scale,
          inward[1] * t.pullSpeed * strength + 1.6 * scale,
          inward[2] * t.pullSpeed * strength + tangent[2] * t.swirlSpeed * scale,
        ];
      };
      for (const island of host.fracture.islands) {
        if (island.settled) {
          if (vortex.rubbleReactivated >= t.maxRubble || island.desc.massKg > 3000 || distanceVec3(island.position, vortex.center) > t.radius * 0.6) continue;
          host.fracture.reactivateIsland(island);
          vortex.rubbleReactivated++;
        }
        const desired = pull(island.position, island.desc.massKg);
        if (!desired) continue;
        if (!vortex.islands.includes(island.islandId)) vortex.islands.push(island.islandId);
        const v = island.body.linvel();
        island.body.setLinvel({ x: v.x + (desired[0] - v.x) * 0.15, y: v.y + (desired[1] - v.y) * 0.15, z: v.z + (desired[2] - v.z) * 0.15 }, true);
        island.creditPlayer = vortex.owner;
        island.creditUntilTick = host.tick + ticksFor(3);
      }
      for (const cab of host.traffic.cabs) {
        const desired = pull(cab.position, CYBERCAB_DIMENSIONS.massKg);
        if (!desired) continue;
        if (cab.mode === 'driving') host.traffic.wreckCab(cab, [0, 2, 0], 'vortex', host.trafficEmitter);
        if (!vortex.cabs.includes(cab.id)) vortex.cabs.push(cab.id);
        const v = cab.body.linvel();
        cab.body.setLinvel({ x: v.x + (desired[0] - v.x) * 0.12, y: v.y + (desired[1] - v.y) * 0.12, z: v.z + (desired[2] - v.z) * 0.12 }, true);
        cab.creditPlayer = vortex.owner;
        cab.creditUntilTick = host.tick + ticksFor(3);
      }
      for (const dummy of host.traffic.dummies) {
        const desired = pull(dummy.parts[0].position, DUMMY_MASS_KG);
        if (!desired) continue;
        if (dummy.mode !== 'ragdoll') host.traffic.launchDummy(dummy, [0, 3, 0], host.trafficEmitter);
        if (!vortex.dummies.includes(dummy.index)) vortex.dummies.push(dummy.index);
        const body = dummy.parts[0].body;
        const v = body.linvel();
        body.setLinvel({ x: v.x + (desired[0] - v.x) * 0.2, y: v.y + (desired[1] - v.y) * 0.2, z: v.z + (desired[2] - v.z) * 0.2 }, true);
      }
      for (const player of host.players) {
        if (!player.alive || !host.isEnemy(vortex.owner, player.index)) continue;
        const desired = pull(bodyCenter(player.mover), 85);
        if (!desired) continue;
        if (!vortex.players.includes(player.index)) vortex.players.push(player.index);
        const v = player.mover.velocity;
        player.mover.velocity = lerpVec3(v, desired, 0.12);
        player.mover.grounded = false;
        host.creditPlayer(player.index, vortex.owner);
      }
    }
  }

  private flingVortex(vortex: Vortex) {
    const host = this.host;
    const t = WEAPON_TUNING.vortex;
    const outward = (position: Vec3): Vec3 => {
      const flat = normalizeVec3([position[0] - vortex.center[0], 0, position[2] - vortex.center[2]]);
      return lengthVec3(flat) < 0.5 ? [0, 0, -1] : flat;
    };
    const until = host.tick + ticksFor(5);
    for (const id of vortex.islands) {
      const island = host.fracture.islandById.get(id);
      if (!island || island.body.bodyType() !== R.RigidBodyType.Dynamic) continue;
      const out = outward(island.position);
      const speed = t.flingSpeed * Math.min(1, Math.sqrt(3000 / Math.max(1, island.desc.massKg)));
      island.body.setLinvel({ x: out[0] * speed, y: t.flingLift, z: out[2] * speed }, true);
      island.creditPlayer = vortex.owner;
      island.creditUntilTick = until;
    }
    for (const id of vortex.cabs) {
      const cab = host.traffic.cabs.find((candidate) => candidate.id === id);
      if (!cab || cab.mode !== 'wrecked') continue;
      const out = outward(cab.position);
      cab.body.setLinvel({ x: out[0] * t.flingSpeed * 0.8, y: t.flingLift, z: out[2] * t.flingSpeed * 0.8 }, true);
      cab.creditPlayer = vortex.owner;
      cab.creditUntilTick = until;
    }
    for (const index of vortex.dummies) {
      const dummy = host.traffic.dummies[index];
      const out = outward(dummy.parts[0].position);
      host.traffic.launchDummy(dummy, [out[0] * t.flingSpeed * 0.6, t.flingLift, out[2] * t.flingSpeed * 0.6], host.trafficEmitter);
    }
    for (const index of vortex.players) {
      const player = host.players[index];
      if (!player.alive) continue;
      const out = outward(bodyCenter(player.mover));
      applyKnockback(player.mover, [out[0] * 14, 5, out[2] * 14]);
      host.creditPlayer(index, vortex.owner);
      host.damagePlayer(index, t.damage, vortex.owner, 'ELIMINATION', vortex.center);
    }
    host.emitCombat({ kind: 'vortex_fling', player: vortex.owner, position: vortex.center, tick: host.tick });
  }

  // ---------------------------------------------------------------- C4 breach charges
  private noteC4(event: V4C4EventKind, chargeId: number, owner: number, position: Vec3) {
    const tick = this.host.tick;
    this.c4Events.push({ id: this.nextId++, kind: event, chargeId, owner, position: copyVec3(position), tick });
    while (this.c4Events.length > 32 || (this.c4Events.length > 0 && tick - this.c4Events[0].tick > TICKS_PER_SECOND)) this.c4Events.shift();
    this.host.emitCombat({ kind: 'c4', event, chargeId, player: owner, position: copyVec3(position), tick });
  }

  private updateBreachCharge(player: V4PlayerRuntime, input: V4PlayerInput) {
    const holdTicks = ticksFor(WEAPON_TUNING.breachCharge.holdSec);
    if (input.breachCharge) {
      // Decided at the press. With a charge already out, a long hold detonates and never throws.
      // With none out, holding only aims the throw.
      if (player.c4HoldTicks === 0) player.c4DetonateIntent = this.charges.some((charge) => charge.owner === player.index);
      player.c4HoldTicks++;
      const armed = this.charges.some((charge) => charge.owner === player.index && charge.armed);
      if (player.c4DetonateIntent && !player.c4HoldSpent && armed && player.c4HoldTicks >= holdTicks) {
        player.c4HoldSpent = true;
        this.detonateCharges(player);
      }
      return;
    }
    const detonateHold = player.c4DetonateIntent && player.c4HoldTicks >= holdTicks;
    if (player.c4HoldTicks > 0 && !player.c4HoldSpent && !detonateHold) this.throwCharge(player);
    player.c4HoldTicks = 0;
    player.c4HoldSpent = false;
    player.c4DetonateIntent = false;
  }

  private throwCharge(player: V4PlayerRuntime) {
    const t = WEAPON_TUNING.breachCharge;
    let slot = -1;
    if (this.host.mode === 'solo') {
      const owned = this.charges.filter((charge) => charge.owner === player.index);
      if (owned.length >= t.sandboxMaxDeployed) this.charges.splice(this.charges.indexOf(owned[0]), 1);
    } else {
      slot = player.c4Slots.findIndex((candidate) => candidate.chargeId < 0 && candidate.rechargeTicks === 0);
      if (slot < 0) return;
    }
    const eye = eyePosition(player.mover);
    const direction = viewDirection(player.mover.yaw, player.mover.pitch);
    // Thrown by the left hand, along the center mark.
    const position = addScaledVec3(eye, direction, 0.45);
    const charge: C4Charge = { id: this.nextId++, owner: player.index, slot, position, velocity: scaleVec3(direction, t.throwSpeed), mount: null, thrownTick: this.host.tick, stuckTick: -1, armed: false };
    this.charges.push(charge);
    if (slot >= 0) player.c4Slots[slot].chargeId = charge.id;
    player.spawnProtectionTicks = 0;
    this.noteC4('thrown', charge.id, player.index, position);
  }

  /** Remove a charge and start its slot's recharge timer. */
  private removeCharge(index: number) {
    const [charge] = this.charges.splice(index, 1);
    const slot = this.host.players[charge.owner]?.c4Slots[charge.slot];
    if (slot && slot.chargeId === charge.id) {
      slot.chargeId = -1;
      slot.rechargeTicks = ticksFor(WEAPON_TUNING.breachCharge.rechargeSec);
    }
    return charge;
  }

  /** On KO every deployed charge is removed and its timer starts. */
  removeChargesOf(owner: number) {
    for (let index = this.charges.length - 1; index >= 0; index--) if (this.charges[index].owner === owner) this.removeCharge(index);
  }

  /**
   * Shoot the charge: the first enemy charge whose defuse sphere the ray (or a swept sphere of
   * `radius`) touches before `maxDistance` is disabled.
   */
  private defuseAlong(origin: Vec3, direction: Vec3, maxDistance: number, attacker: number, radius = 0) {
    const host = this.host;
    const reach = WEAPON_TUNING.breachCharge.tabRadius + radius;
    let best = -1,
      bestDistance = maxDistance + reach;
    const end = addScaledVec3(origin, direction, bestDistance);
    for (let index = 0; index < this.charges.length; index++) {
      const charge = this.charges[index];
      if (host.mode !== 'solo' && !host.isEnemy(attacker, charge.owner)) continue;
      const { distance, t } = pointSegmentDistance(charge.position, origin, end);
      if (distance <= reach && t * bestDistance <= maxDistance + 0.05 && t * bestDistance <= bestDistance) {
        best = index;
        bestDistance = t * bestDistance;
        break;
      }
    }
    if (best < 0) return false;
    const charge = this.removeCharge(best);
    this.noteC4('defused', charge.id, charge.owner, charge.position);
    return true;
  }

  /** Detonate every armed charge of this player together. */
  detonateCharges(player: V4PlayerRuntime) {
    const host = this.host;
    const t = WEAPON_TUNING.breachCharge;
    const ready: C4Charge[] = [];
    for (let index = this.charges.length - 1; index >= 0; index--) {
      if (this.charges[index].owner === player.index && !this.disarmMovingCharge(this.charges[index]) && this.charges[index].armed) ready.unshift(this.removeCharge(index));
    }
    for (const charge of ready) {
      // Charges on posts and piles drop what they hold up.
      for (const member of host.fracture.generator.members) {
        if (member.indestructible || host.fracture.generator.detached[member.id] || (member.kind !== 'post' && member.kind !== 'pile')) continue;
        const box = member.box;
        const nx = clamp(charge.position[0], voxelMinX(box[0]), voxelMinX(box[3]));
        const ny = clamp(charge.position[1], voxelMinY(box[1]), voxelMinY(box[4]));
        const nz = clamp(charge.position[2], voxelMinZ(box[2]), voxelMinZ(box[5]));
        if (Math.hypot(nx - charge.position[0], ny - charge.position[1], nz - charge.position[2]) > t.postRadius) continue;
        const lean = normalizeVec3([member.center[0] - charge.position[0], 0, member.center[2] - charge.position[2]]);
        host.fracture.failMember(member.id, lean, 'charge', 2.5, player.index);
      }
      const mount = charge.mount;
      if (mount?.type === 'canister') {
        const item = this.canisters.items.get(mount.canisterId);
        if (item?.live) {
          item.credit(player.index, host.tick);
          this.canisters.schedule('canister', item.id, host.tick);
        }
      } else if (mount?.type === 'cybercab') {
        const ref = this.targetBody(mount);
        if (ref?.cab) {
          this.pushBody(ref, [0, 0, 0], player.index, 'blast');
          this.addHeat(ref.cab, 1, player.index, true);
        }
      } else if (mount?.type === 'shackle') this.crane.strike(40, player.index);
      this.noteC4('detonated', charge.id, charge.owner, charge.position);
      this.explode(
        charge.position,
        charge.position,
        { craterRadius: t.craterRadius, strength: t.strength, blastRadius: t.blastRadius, damage: t.damage, knockback: t.knockback, selfDamage: (amount) => amount * t.selfDamageScale, source: 'c4', cause: 'charge', seed: (charge.id * 104729 + host.seed) | 0 },
        charge.owner
      );
    }
  }

  private stepCharges() {
    const host = this.host;
    const t = WEAPON_TUNING.breachCharge;
    for (let index = 0; index < this.charges.length; ) {
      const charge = this.charges[index];
      const mount = charge.mount;
      if (mount) {
        if (mount.type === 'shackle') {
          if (this.crane.armed) charge.position = this.crane.shackle;
          else charge.mount = null;
        } else if (mount.type === 'surface') {
          const probe = mount.probe;
          const held = host.field.isSolidAt(probe[0], probe[1], probe[2]) || probe[1] <= host.groundHeightAt(probe[0], probe[2]) + 0.05;
          if (!held) {
            charge.mount = null;
            charge.velocity = [0, 0, 0];
            charge.thrownTick = host.tick;
          }
        } else {
          const ref = this.anchorBody(mount);
          if (ref) charge.position = this.toWorld(ref.body, mount.local);
          else {
            charge.mount = null;
            charge.velocity = [0, 0, 0];
            charge.thrownTick = host.tick;
          }
        }
        this.disarmMovingCharge(charge);
        if (charge.mount && !charge.armed && host.tick - charge.stuckTick >= ticksFor(t.armSec)) {
          charge.armed = true;
          this.noteC4('armed', charge.id, charge.owner, charge.position);
        }
        index++;
        continue;
      }
      charge.velocity[1] -= t.gravity * FIXED_STEP_SEC;
      const travel = scaleVec3(charge.velocity, FIXED_STEP_SEC);
      const length = lengthVec3(travel);
      if (length > 1e-9) {
        const direction = scaleVec3(travel, 1 / length);
        // Charges never stick to living players.
        const hit = this.raycastWorld(charge.position, direction, length, { players: false, water: true });
        if (hit && hit.type !== 'water') {
          charge.position = addScaledVec3(hit.point, hit.normal, ORDNANCE_DIMENSIONS.breachCharge.surfaceStandoffM);
          charge.velocity = [0, 0, 0];
          charge.stuckTick = host.tick;
          const ref = hit.type === 'body' ? this.bodyRef(hit.owner) : null;
          if (hit.owner?.type === 'shackle') charge.mount = { type: 'shackle' };
          else if (ref) {
            const local = this.toLocal(ref.body, charge.position);
            charge.mount = ref.canister ? { type: 'canister', canisterId: ref.canister.id, local } :
              ref.kind === 'island'
                ? { type: 'island', islandId: ref.island!.islandId, local }
                : ref.kind === 'cybercab'
                  ? { type: 'cybercab', cabId: ref.cab!.id, local }
                  : ref.kind === 'cable_car'
                    ? { type: 'cable_car', carIndex: ref.car!.index, local }
                    : { type: 'dummy', dummyIndex: ref.dummy!.index, local };
          } else charge.mount = { type: 'surface', probe: addScaledVec3(hit.point, hit.normal, -0.1) };
          this.noteC4('stuck', charge.id, charge.owner, charge.position);
          index++;
          continue;
        }
        charge.position = addScaledVec3(charge.position, direction, length);
        const lost = hit?.type === 'water' || host.tick - charge.thrownTick > ticksFor(t.flightSec) || charge.position[1] < -10;
        if (lost) {
          this.removeCharge(index);
          continue;
        }
      }
      index++;
    }
  }

  // ---------------------------------------------------------------- overhead strike
  /** Mark an overhead strike point (weapon use and tests). */
  callAirstrike(owner: number, position: Vec3) {
    const strike: Airstrike = { id: this.nextId++, owner, position: copyVec3(position), strikeTick: this.host.tick + ticksFor(WEAPON_TUNING.airstrike.delaySec) };
    this.airstrikes.push(strike);
    this.host.emitCombat({ kind: 'airstrike_marked', player: owner, position: strike.position, tick: this.host.tick });
    return strike;
  }

  private stepAirstrikes() {
    const host = this.host;
    const t = WEAPON_TUNING.airstrike;
    for (let index = 0; index < this.airstrikes.length; ) {
      const strike = this.airstrikes[index];
      if (strike.strikeTick > host.tick) {
        index++;
        continue;
      }
      this.airstrikes.splice(index, 1);
      const [x, , z] = strike.position;
      const ground = host.groundHeightAt(x, z);
      // Lean split sections toward the bay (-Z) so towers fall into the water.
      host.fracture.failColumn(x, z, t.columnRadius, ground - 1, [0, 0, -1.4], strike.owner);
      const beam = host.fracture.carveBeam({ kind: 'beam', start: [x, 95, z], end: [x, ground - 0.4, z], radiusM: t.beamRadius, strength: 6 }, 'airstrike', strike.owner);
      this.creditDestruction(strike.owner, beam.voxelsRemoved);
      this.explode(
        [x, ground + 0.4, z],
        [x, ground + 0.4, z],
        { craterRadius: t.blastRadius, strength: 5, blastRadius: t.blastRadius * 1.6, damage: t.damage, knockback: t.knockback, selfDamage: (amount) => amount * 0.5, source: 'airstrike', cause: 'airstrike', seed: (strike.id * 15485863 + host.seed) | 0 },
        strike.owner
      );
      host.emitCombat({ kind: 'airstrike_impact', player: strike.owner, position: [x, ground, z], tick: host.tick });
    }
  }

  // ---------------------------------------------------------------- step
  private strikeObject(hit: WorldRayHit, direction: Vec3, damage: number, owner: number) {
    if (hit.owner?.type === 'shackle') this.crane.strike(damage, owner);
    else if (hit.owner?.type === 'canister') {
      const item = this.canisters.items.get(hit.owner.id)!;
      // The physical cylinder surrounds the narrower brass valve.
      const valve = pointSegmentDistance(item.valve, addScaledVec3(hit.point, direction, -0.12), addScaledVec3(hit.point, direction, 0.45));
      this.canisters.strike(item, owner, damage, valve.distance <= 0.09);
    } else return false;
    return true;
  }

  private disarmMovingCharge(charge: C4Charge) {
    if (charge.mount?.type !== 'canister') return false;
    const item = this.canisters.items.get(charge.mount.canisterId);
    if (item?.live && !item.moving) {
      if (!item.body.isDynamic() || item.body.isSleeping()) return false;
      let supported = false;
      this.host.world.contactPairsWith(item.collider, other => {
        this.host.world.contactPair(item.collider, other, manifold => {
          if (manifold.numSolverContacts()) supported = true;
        });
      });
      if (supported) return false;
    }
    charge.armed = false;
    charge.stuckTick = this.host.tick;
    return true;
  }

  private addHeat(cab: Cybercab, amount: number, owner: number, charge = false, impact = false) {
    if (cab.thermal === 'burnt' || amount <= 0) return;
    // A replayed remote rocket has its own heat report from the shooter.
    if (this.localSeat >= 0 && owner !== this.localSeat && this.activeObject?.[0] !== 2) return;
    if (!this.trafficAuthority && owner === this.localSeat) this.reportHeat?.(cab, amount, charge, impact);
    this.host.traffic.heatCab(cab, amount, owner, this.host.tick, charge);
  }

  private stepImpacts() {
    const { tick, world, players, traffic } = this.host;
    for (const item of this.canisters.items.values()) {
      if (!item.live || item.openedTick < 0 || item.puppet >= 0) continue;
      let detonate = tick - item.openedTick >= 150;
      if (item.holder < 0) {
        if (item.portalOwner < 0 || distanceVec3(item.position, item.previousPosition) > 1e-6)
          detonate ||= contactSpeed(world, item.collider, item.incoming) >= 9;
        const travel = subtractVec3(item.position, item.previousPosition);
        const direction = normalizeVec3(travel);
        const length = lengthVec3(travel);
        if (length > 1e-6 && lengthVec3(item.incoming) >= 9 && this.host.field.raycast(item.previousPosition, direction, length + 0.22)) detonate = true;
        const thrown = this.thrown.get(thrownKey('canister', item.id));
        for (const player of players) {
          if (!player.alive || player.index === item.thrower || thrown?.hit.has(player.index)) continue;
          const mover = player.mover;
          const [x, y, z] = mover.position;
          const half = APEX_TUNING.halfWidth + 0.22;
          if (rayIntersectsBox(item.previousPosition, direction, [x - half, y - 0.38, z - half], [x + half, y + bodyHeight(mover) + 0.38, z + half], length) < 0) continue;
          if (lengthVec3(subtractVec3(item.incoming, mover.velocity)) >= 9) {
            item.directVictim = player.index;
            detonate = true;
            break;
          }
          if (thrown) {
            thrown.hit.add(player.index);
            this.host.damagePlayer(player.index, 25, thrown.owner, 'ELIMINATION', item.position);
          }
        }
      }
      if (detonate) this.canisters.schedule('canister', item.id, tick);
    }
    for (const cab of traffic.cabs) {
      if (cab.thermal === 'burnt') continue;
      const thrown = this.thrown.get(thrownKey('cybercab', cab.id));
      if (thrown && !cab.thrownImpact) {
        let speed = contactSpeed(world, cab.collider, cab.incoming);
        for (const player of players) {
          if (!player.alive || player.index === thrown.owner) continue;
          const center = addVec3(cab.position, rotateVec3(cab.rotation, [0, 0.75, 0]));
          const offset = rotateVec3(quatConjugate(cab.rotation), subtractVec3(bodyCenter(player.mover), center));
          if (Math.abs(offset[0]) < 1.2 && Math.abs(offset[1]) < 1.4 && Math.abs(offset[2]) < 2.1)
            speed = Math.max(speed, lengthVec3(subtractVec3(cab.incoming, player.mover.velocity)));
        }
        if (speed >= 9) {
          cab.thrownImpact = true;
          if (cab.thermal === 'venting' && tick - cab.ventTick >= 60) {
            cab.fuseTick = tick;
            if (!this.trafficAuthority) this.reportHeat?.(cab, 0, false, true);
          } else if (speed >= 14) this.addHeat(cab, 0.5, thrown.owner);
        }
      }
      if (cab.thermal === 'venting' && this.trafficAuthority) this.canisters.schedule('cybercab', cab.id, cab.fuseTick);
    }
  }

  private drainDetonations() {
    const { tick, seed, traffic } = this.host;
    const pending = this.canisters.pendingDetonations;
    while (pending.length && pending[0].tick <= tick) {
      const { kind, id } = pending.shift()!;
      const item = kind === 'canister' ? this.canisters.items.get(id) : undefined;
      const cab = kind === 'cybercab' ? traffic.cabs.find(candidate => candidate.id === id) : undefined;
      if (item ? !item.live : !cab || cab.thermal !== 'venting' || !this.trafficAuthority) continue;
      const source = item ?? cab!;
      const owner = tick <= source.creditUntilTick ? source.creditPlayer : -1;
      const center = source.position;
      if (item) {
        // Exclude the origin from the chain scan, retaining its holder for damage attribution.
        item.respawnTick = tick + 1800;
        this.activeObject = [1, id];
      } else if (cab) {
        this.burnCab(cab);
        this.activeObject = [2, id];
      }
      const blast = item ? CANISTER_BLAST : { craterRadius: 1.8, strength: 4, blastRadius: 6, damage: 110, knockback: 18 };
      this.explode(center, center, { ...blast, selfDamage: amount => amount * 0.5, source: kind, cause: kind, seed: seed ^ tick ^ id }, owner);
      this.activeObject = undefined;
      if (item) {
        this.canisters.consume(id, tick);
        this.thrown.delete(thrownKey('canister', id));
        this.boostedBodies.delete(thrownKey('canister', id));
      }
    }
  }

  burnCab(cab: Cybercab) {
    if (cab.thermal === 'burnt') return;
    cab.thermal = 'burnt';
    cab.heat = 1;
    cab.fuseTick = this.host.tick;
    for (const player of this.host.players) {
      const target = player.sling?.target;
      if (target?.type === 'cybercab' && target.cabId === cab.id) player.sling = null;
    }
    cab.puppet = -1;
    this.thrown.delete(thrownKey('cybercab', cab.id));
    cab.body.setBodyType(R.RigidBodyType.Dynamic, true);
    this.host.traffic.wreckCab(cab, [0, 0, 0], 'blast', this.host.trafficEmitter);
    // Reverse the incoming fall, so even a hard downward throw launches the hulk.
    const velocity = cab.body.linvel();
    cab.body.setLinvel({ x: velocity.x, y: 9, z: velocity.z }, true);
    cab.body.setAngvel({ x: 3, y: 0, z: 0 }, true);
    cab.velocity = fromRapierVector(cab.body.linvel());
  }

  canisterSnapshots(alpha: number) {
    return [...this.canisters.items.values()].filter(item => item.live).map(item => ({
      id: item.id, position: lerpVec3(item.previousPosition, item.position, alpha),
      rotation: fromRapierRotation(item.body.rotation()), open: item.openedTick >= 0,
    }));
  }

  /** Tethers and vortices push bodies before the Rapier step. */
  stepBeforePhysics() {
    this.stepWinches();
    this.stepVortices();
    this.canisters.beforePhysics();
    for (const cab of this.host.traffic.cabs) cab.incoming = fromRapierVector(cab.body.linvel());
  }

  /** Runs after the Rapier step and after player movement. */
  stepAfterPhysics() {
    this.stepProjectiles();
    this.stepPortalLifetimes();
    const load = this.crane.step();
    this.stepBodyPortals();
    if (load && !this.boostedBodies.has(thrownKey('island', load.islandId))) this.crane.land(load);
    this.stepCharges();
    this.stepAirstrikes();
    this.stepImpacts();
    this.drainDetonations();
    for (const [key, prop] of this.thrown) if (this.host.tick > prop.untilTick) this.thrown.delete(key);
  }

  // ---------------------------------------------------------------- output
  snapshotInto(snapshot: V4RenderSnapshot, alpha: number) {
    for (const projectile of this.projectiles)
      snapshot.projectiles.push({ id: projectile.id, kind: projectile.kind, position: lerpVec3(projectile.previousPosition, projectile.position, alpha), velocity: copyVec3(projectile.velocity) });
    for (const player of this.host.players)
      player.portals.forEach((portal, end) => {
        if (portal)
          snapshot.portals.push({
            owner: player.index,
            end: end as 0 | 1,
            center: copyVec3(portal.center),
            normal: copyVec3(portal.normal),
            up: copyVec3(portal.up),
            halfWidth: portal.halfWidth,
            halfHeight: portal.halfHeight,
          });
      });
    for (const cable of this.cables) {
      const a = this.anchorPoint(cable.a),
        b = this.anchorPoint(cable.b);
      if (a && b) snapshot.winchCables.push({ id: cable.id, a, b, tensionN: cable.tensionN });
    }
    for (const vortex of this.vortices)
      snapshot.vortices.push({ id: vortex.id, center: copyVec3(vortex.center), radius: WEAPON_TUNING.vortex.radius, stage: vortex.stage, ageSec: (this.host.tick - vortex.startTick) / TICKS_PER_SECOND });
    for (const charge of this.charges) snapshot.charges.push({ id: charge.id, owner: charge.owner, position: copyVec3(charge.position), stuck: charge.mount !== null, armed: charge.armed });
    for (const strike of this.airstrikes) snapshot.airstrikes.push({ id: strike.id, owner: strike.owner, position: copyVec3(strike.position), secondsLeft: (strike.strikeTick - this.host.tick) / TICKS_PER_SECOND });
  }

  hashInto(hasher: StateHasher) {
    this.canisters.hashInto(hasher);
    if (this.activeObject) {
      hasher.addInteger(this.activeObject[0]);
      hasher.addInteger(this.activeObject[1]);
    }
    this.crane.hashInto(hasher);
    hasher.addBoolean(this.trafficAuthority);
    hasher.addInteger(this.localSeat);
    for (const key of this.boostedBodies) hasher.addString(key);
    hasher.addInteger(this.nextId);
    hasher.addInteger(this.explosions);
    hasher.addInteger(this.portalTraversals);
    for (const projectile of this.projectiles) {
      hasher.addInteger(projectile.id);
      hasher.addVec3(projectile.position);
      hasher.addVec3(projectile.velocity);
      hasher.addInteger(projectile.fuseTick);
    }
    for (const cable of this.cables) hasher.addNumber(cable.tensionN);
    for (const vortex of this.vortices) hasher.addInteger(vortex.islands.length + vortex.cabs.length * 100);
    for (const charge of this.charges) {
      hasher.addVec3(charge.position);
      hasher.addBoolean(charge.armed);
      hasher.addInteger(charge.stuckTick);
      hasher.addString(charge.mount?.type ?? '');
      if (charge.mount?.type === 'canister') {
        hasher.addInteger(charge.mount.canisterId);
        hasher.addVec3(charge.mount.local);
      }
    }
    for (const [key, prop] of this.thrown) {
      hasher.addString(key);
      hasher.addInteger(prop.owner);
      hasher.addInteger(prop.untilTick);
      hasher.addString(prop.propClass);
      hasher.addInteger(prop.hit.size);
      for (const victim of prop.hit) hasher.addInteger(victim);
    }
    hasher.addInteger(this.airstrikes.length);
    hasher.addInteger(this.chipHits.size);
    for (const [key, damage] of this.vehicleDamage) {
      hasher.addString(key);
      hasher.addNumber(damage);
    }
  }
}

/** Hit feedback strength, strongest last. */
export const HITMARKER_ORDER: readonly HitmarkerKind[] = ['body', 'head', 'shield_break', 'airshot', 'ko'];
