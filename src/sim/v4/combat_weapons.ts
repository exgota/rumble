/**
 * RIVALS 4-slot weapons for Rumble v4: all 13 WEAPON_CATALOG items, shared explosion and world
 * ray queries, Amber Portal traversal (1.15x exit speed), Gravity Sling, Structural Winch,
 * Debris Vortex, Remote C4, carvable Volumetric Smoke and the charge-gated Orbital Rod.
 *
 * Everything runs inside the fixed 60 Hz tick and iterates entities in a stable order, so the
 * combat state is part of the deterministic replay hash.
 */
import R from '@dimforge/rapier3d-compat';
import {
  WEAPON_CATALOG,
  type KoCause,
  type LoadoutSlot,
  type V4MatchMode,
  type V4WeaponId,
  type Vec3,
} from '../../shared/v4_protocol.ts';
import { APEX_TUNING, addVelocity, applyKnockback, bodyCenter, bodyHeight, boxOverlapsSolid, eyePosition, placeMover } from './apex_movement.ts';
import { hashUnit3, type StateHasher } from './deterministic_random.ts';
import type { FractureCause, FractureSystem, VoxelIsland } from './fracture.ts';
import { QUERY_DYNAMIC_GROUPS, type ColliderOwner, type ColliderRegistry } from './physics_registry.ts';
import type {
  CombatEvent,
  PlantedCharge,
  PortalEnd,
  ProjectileKind,
  SlingTarget,
  V4PlayerInput,
  V4PlayerRuntime,
  V4RenderSnapshot,
  WinchAnchor,
} from './simulation_types.ts';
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
import { voxelMinX, voxelMinY, voxelMinZ, type CraterField, type VoxelField } from './voxel_field.ts';
import {
  FIXED_STEP_SEC,
  TICKS_PER_SECOND,
  addScaledVec3,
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
  rayIntersectsBox,
  rotateVec3,
  scaleVec3,
  subtractVec3,
  viewDirection,
} from './vector_math.ts';

export const WEAPON_TUNING = {
  rocket: { speed: 42, radius: 3.2, strength: 3.0, damage: 62, knockback: 15, lift: 3.5, selfDamageScale: 0.3, lifetimeSec: 4, reloadSec: 1.6 },
  carbine: { damage: 14, range: 140, spreadRad: 0.011, chipRadius: 0.2, chipStrength: 1.3, knockback: 1.1, reloadSec: 1.8 },
  cutter: { range: 8, radius: 0.24, strength: 2.6, depthM: 1.0, damage: 8 },
  mortar: { speed: 27, loftRad: 0.32, gravity: 15.24, radius: 4.2, strength: 4.2, damage: 78, knockback: 17, lift: 5, lifetimeSec: 8, reloadSec: 2.2 },
  portal: { range: 60, radius: 1.1, exitScale: 1.15, reentryCooldownSec: 0.35, creditSec: 4 },
  sling: { range: 32, holdDistance: 4.5, throwSpeed: 46, maxHoldSec: 4, holdGain: 9, maxHoldSpeed: 30, creditSec: 5 },
  winch: { range: 40, stiffness: 6e4, maxForce: 6e5, lifetimeSec: 8, restFraction: 0.55, maxDeltaVPerTick: 1.5 },
  sledge: { range: 2.6, damage: 45, knockback: 17, lift: 5.5, carveRadius: 0.95, carveStrength: 2.4, coneCos: 0.8 },
  blade: { range: 3.2, damage: 30, knockback: 9.5, lift: 3, lunge: 6, boostSec: 3, carveRadius: 0.5, carveStrength: 1.6, coneCos: 0.8 },
  vortex: { range: 25, radius: 10, pullSec: 2.0, pullSpeed: 9, swirlSpeed: 6, flingSpeed: 26, flingLift: 6, damage: 15, maxRubble: 8 },
  charges: { range: 6, max: 3, radius: 2.7, strength: 5.5, damage: 90, knockback: 18, lift: 5, memberRadius: 2.2 },
  smoke: { range: 20, gridDim: 16, cellSizeM: 0.75, growSec: 1.5, lifeSec: 14, recoverPerSec: 0.25 },
  orbital: { range: 90, delaySec: 1.5, columnRadius: 3.2, beamRadius: 2.0, damage: 120, knockback: 22, blastRadius: 4.6, soloChargeSec: 8 },
} as const;

/** Maps a damage source onto the KoCause vocabulary of the protocol. */
const KO_CAUSE_BY_WEAPON: Record<V4WeaponId, KoCause> = {
  rocket_launcher: 'rocket',
  frag_mortar: 'rocket',
  demo_charges: 'rocket',
  kinetic_rifle: 'carbine',
  thermal_cutter: 'carbine',
  demo_sledge: 'melee',
  grapple_blade: 'melee',
  orbital_beacon: 'orbital',
  vortex_core: 'debris_crush',
  gravity_sling: 'debris_crush',
  structural_winch: 'debris_crush',
  portal_projector: 'portal_fling',
  smoke_canister: 'carbine',
};

const FRACTURE_CAUSE_BY_WEAPON: Partial<Record<V4WeaponId, FractureCause>> = {
  rocket_launcher: 'rocket',
  frag_mortar: 'mortar',
  kinetic_rifle: 'carbine',
  thermal_cutter: 'cutter',
  demo_sledge: 'sledge',
  grapple_blade: 'blade',
  demo_charges: 'charge',
  orbital_beacon: 'orbital',
  vortex_core: 'vortex',
};

const CATALOG_BY_ID = new Map(WEAPON_CATALOG.map((entry) => [entry.id, entry]));
export const weaponEntry = (id: V4WeaponId) => CATALOG_BY_ID.get(id)!;
export const SLOT_ORDER: readonly LoadoutSlot[] = ['primary', 'secondary', 'melee', 'utility'];
const AUTOMATIC: ReadonlySet<V4WeaponId> = new Set<V4WeaponId>(['kinetic_rifle', 'thermal_cutter', 'rocket_launcher']);
export const WEAPON_RELOAD_SEC: Partial<Record<V4WeaponId, number>> = {
  rocket_launcher: WEAPON_TUNING.rocket.reloadSec,
  kinetic_rifle: WEAPON_TUNING.carbine.reloadSec,
  frag_mortar: WEAPON_TUNING.mortar.reloadSec,
};
const SLOT_SWITCH_TICKS = 15;
const DUMMY_MASS_KG = 70;

/** Seconds to ticks (rounded up, at least one). */
export const ticksFor = (seconds: number) => Math.max(1, Math.ceil(seconds * TICKS_PER_SECOND - 1e-9));

export interface Projectile {
  id: number;
  kind: ProjectileKind;
  weapon: V4WeaponId;
  owner: number;
  position: Vec3;
  previousPosition: Vec3;
  velocity: Vec3;
  gravity: number;
  spawnTick: number;
  expireTick: number;
  lastPortalTick: number;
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

interface SmokeVolume {
  id: number;
  owner: number;
  center: Vec3;
  startTick: number;
  /** Shape (0..1) per cell at full growth. */
  shape: Float32Array;
  /** Remaining fraction per cell after carving (recovers slowly). */
  intact: Float32Array;
}

interface OrbitalBeacon {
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
  owner: ColliderOwner | null;
  collider: R.Collider | null;
  material: number;
}

export interface RayQueryOptions {
  ignorePlayer?: number;
  players?: boolean;
  bodies?: boolean;
  water?: boolean;
}

/** What weapons need from the simulation. */
export interface CombatHost {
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
  damagePlayer(victim: number, amount: number, attacker: number, cause: KoCause, source: Vec3, structural?: boolean): void;
  /** Record who last moved a player, for physics KO credit. */
  creditPlayer(victim: number, attacker: number, cause: KoCause): void;
  isEnemy(a: number, b: number): boolean;
}

interface ExplosionSpec {
  radius: number;
  strength: number;
  damage: number;
  knockback: number;
  lift: number;
  selfDamageScale: number;
  weapon: V4WeaponId | 'impact';
  seed: number;
}

interface BodyRef {
  kind: 'island' | 'cybercab' | 'cable_car' | 'dummy';
  body: R.RigidBody;
  mass: number;
  island?: VoxelIsland;
  cab?: Cybercab;
  car?: CableCar;
  dummy?: CrashTestDummy;
}

export class CombatSystem {
  readonly projectiles: Projectile[] = [];
  readonly cables: WinchCable[] = [];
  readonly vortices: Vortex[] = [];
  readonly smokes: SmokeVolume[] = [];
  readonly charges: PlantedCharge[] = [];
  readonly beacons: OrbitalBeacon[] = [];
  private nextId = 1;
  explosions = 0;
  portalTraversals = 0;
  lastPortalRatio = 0;

  constructor(readonly host: CombatHost) {}

  reset() {
    this.projectiles.length = 0;
    this.cables.length = 0;
    this.vortices.length = 0;
    this.smokes.length = 0;
    this.charges.length = 0;
    this.beacons.length = 0;
    this.nextId = 1;
    this.explosions = 0;
    this.portalTraversals = 0;
    this.lastPortalRatio = 0;
  }

  /** Drop everything a player owns (respawn keeps portals; KO removes tethers and holds). */
  releasePlayer(index: number, clearPortals: boolean) {
    const player = this.host.players[index];
    player.sling = null;
    player.winchAnchor = null;
    for (let i = this.cables.length - 1; i >= 0; i--) {
      const cable = this.cables[i];
      if (cable.owner === index || (cable.a.type === 'player' && cable.a.playerIndex === index) || (cable.b.type === 'player' && cable.b.playerIndex === index)) this.cables.splice(i, 1);
    }
    for (const other of this.host.players) if (other.sling?.target.type === 'player' && other.sling.target.playerIndex === index) other.sling = null;
    if (clearPortals) player.portals = [null, null];
  }

  // ---------------------------------------------------------------- input
  /** Per-tick weapon logic for one player. `pressed` holds rising edges. */
  updatePlayer(player: V4PlayerRuntime, input: V4PlayerInput, pressed: Record<string, boolean>, released: Record<string, boolean>, allowFire: boolean) {
    for (const slot of SLOT_ORDER) if (player.cooldownTicks[slot] > 0) player.cooldownTicks[slot]--;
    for (const slot of SLOT_ORDER) {
      const reload = player.reloadTicks[slot];
      if (reload !== undefined && reload > 0) {
        player.reloadTicks[slot] = reload - 1;
        if (reload - 1 === 0) {
          const ammo = player.ammo[slot];
          if (ammo) ammo.current = ammo.max;
        }
      }
    }
    if (player.slotSwitchTicks > 0) player.slotSwitchTicks--;
    if (this.host.mode === 'solo') player.orbitalCharge = Math.min(1, player.orbitalCharge + 1 / (WEAPON_TUNING.orbital.soloChargeSec * TICKS_PER_SECOND));

    if (input.selectSlot && input.selectSlot !== player.activeSlot) {
      if (player.sling && player.activeSlot === 'secondary') this.throwSling(player);
      player.activeSlot = input.selectSlot;
      player.slotSwitchTicks = SLOT_SWITCH_TICKS;
    }
    if (!player.alive || !allowFire || player.mover.state === 'ragdoll') {
      if (player.sling && (!player.alive || player.mover.state === 'ragdoll')) player.sling = null;
      return;
    }
    if (pressed.detonate) this.detonateCharges(player);
    if (pressed.quickMelee) this.useSlot(player, 'melee', true, false);
    if (pressed.quickUtility) this.useSlot(player, 'utility', true, false);
    if (player.slotSwitchTicks > 0) return;

    const weapon = player.loadout[player.activeSlot];
    if (weapon === 'gravity_sling') {
      if (player.sling) {
        player.sling.heldTicks++;
        if (released.fire || !input.fire || player.sling.heldTicks >= ticksFor(WEAPON_TUNING.sling.maxHoldSec)) this.throwSling(player);
        else this.holdSling(player);
      } else if (pressed.fire) this.useSlot(player, player.activeSlot, true, false);
      return;
    }
    if (input.fire) this.useSlot(player, player.activeSlot, pressed.fire, true);
    else player.idleFireTicks++;
    if (!input.fire) player.consecutiveShots = 0;
  }

  private useSlot(player: V4PlayerRuntime, slot: LoadoutSlot, pressedNow: boolean, held: boolean) {
    const weapon = player.loadout[slot];
    if (held && !pressedNow && !AUTOMATIC.has(weapon)) return;
    if (player.cooldownTicks[slot] > 0) return;
    const ammo = player.ammo[slot];
    if (ammo && ammo.current <= 0) return;
    const fired = this.fireWeapon(player, weapon, slot);
    if (!fired) return;
    const cooldown = ticksFor(weaponEntry(weapon).cooldownSec);
    player.cooldownTicks[slot] = cooldown;
    player.cooldownTotalTicks[slot] = cooldown;
    player.idleFireTicks = 0;
    player.consecutiveShots++;
    if (ammo) {
      ammo.current--;
      if (ammo.current <= 0) player.reloadTicks[slot] = ticksFor(WEAPON_RELOAD_SEC[weapon] ?? 1.5);
    }
  }

  private fireWeapon(player: V4PlayerRuntime, weapon: V4WeaponId, slot: LoadoutSlot): boolean {
    const eye = eyePosition(player.mover);
    const direction = viewDirection(player.mover.yaw, player.mover.pitch);
    const tick = this.host.tick;
    switch (weapon) {
      case 'rocket_launcher': {
        const muzzle = addScaledVec3(eye, direction, 0.6);
        this.spawnProjectile('rocket', weapon, player.index, muzzle, scaleVec3(direction, WEAPON_TUNING.rocket.speed), 0, WEAPON_TUNING.rocket.lifetimeSec);
        break;
      }
      case 'frag_mortar': {
        const lofted = viewDirection(player.mover.yaw, clamp(player.mover.pitch + WEAPON_TUNING.mortar.loftRad, -1.4, 1.4));
        const muzzle = addScaledVec3(eye, lofted, 0.7);
        this.spawnProjectile('mortar_shell', weapon, player.index, muzzle, scaleVec3(lofted, WEAPON_TUNING.mortar.speed), WEAPON_TUNING.mortar.gravity, WEAPON_TUNING.mortar.lifetimeSec);
        break;
      }
      case 'kinetic_rifle':
        this.fireCarbine(player, eye, direction);
        break;
      case 'thermal_cutter':
        this.fireCutter(player, eye, direction);
        break;
      case 'portal_projector':
        if (!this.placePortal(player, eye, direction)) return false;
        break;
      case 'gravity_sling':
        if (!this.grabSling(player, eye, direction)) {
          player.cooldownTicks[slot] = ticksFor(0.2);
          return false;
        }
        break;
      case 'structural_winch':
        if (!this.attachWinch(player, eye, direction)) return false;
        break;
      case 'demo_sledge':
      case 'grapple_blade':
        this.swingMelee(player, weapon, eye, direction);
        break;
      case 'vortex_core':
        this.deployVortex(player, eye, direction);
        break;
      case 'demo_charges':
        if (!this.plantCharge(player, eye, direction)) return false;
        break;
      case 'smoke_canister':
        this.deploySmoke(player, eye, direction);
        break;
      case 'orbital_beacon':
        if (player.orbitalCharge < 1 || !this.placeBeacon(player, eye, direction)) return false;
        player.orbitalCharge = 0;
        break;
    }
    this.host.emitCombat({ kind: 'weapon_fired', player: player.index, weapon, origin: eye, direction, tick });
    return true;
  }

  // ---------------------------------------------------------------- ray queries
  /** Closest hit along a ray against voxels, the crater-aware street, bay water, players and bodies. */
  raycastWorld(origin: Vec3, direction: Vec3, maxDistance: number, options: RayQueryOptions = {}): WorldRayHit | null {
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
      for (const player of this.host.players) {
        if (!player.alive || player.index === options.ignorePlayer) continue;
        const m = player.mover;
        const h = bodyHeight(m);
        const distance = rayIntersectsBox(
          origin,
          direction,
          [m.position[0] - APEX_TUNING.halfWidth, m.position[1], m.position[2] - APEX_TUNING.halfWidth],
          [m.position[0] + APEX_TUNING.halfWidth, m.position[1] + h, m.position[2] + APEX_TUNING.halfWidth],
          limit
        );
        if (distance >= 0 && (!best || distance < best.distance)) {
          best = { type: 'player', distance, point: addScaledVec3(origin, direction, distance), normal: scaleVec3(direction, -1), playerIndex: player.index, owner: null, collider: null, material: 0 };
        }
      }
    }
    if (options.bodies !== false) {
      const limit = best ? best.distance : maxDistance;
      if (limit > 1e-4) {
        const hit = this.host.world.castRayAndGetNormal(
          new R.Ray({ x: origin[0], y: origin[1], z: origin[2] }, { x: direction[0], y: direction[1], z: direction[2] }),
          limit,
          true,
          undefined,
          QUERY_DYNAMIC_GROUPS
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

  private bodyRef(owner: ColliderOwner | null): BodyRef | null {
    if (!owner) return null;
    const traffic = this.host.traffic;
    switch (owner.type) {
      case 'island': {
        const island = this.host.fracture.islandById.get(owner.islandId);
        return island ? { kind: 'island', body: island.body, mass: island.desc.massKg, island } : null;
      }
      case 'cybercab': {
        const cab = traffic.cabs.find((candidate) => candidate.id === owner.index);
        return cab ? { kind: 'cybercab', body: cab.body, mass: CYBERCAB_DIMENSIONS.massKg, cab } : null;
      }
      case 'cable_car': {
        const car = traffic.cableCars[owner.index];
        return car ? { kind: 'cable_car', body: car.body, mass: CABLE_CAR_DIMENSIONS.massKg, car } : null;
      }
      case 'dummy': {
        const dummy = traffic.dummies[owner.index];
        return dummy ? { kind: 'dummy', body: dummy.parts[0].body, mass: DUMMY_MASS_KG, dummy } : null;
      }
      default:
        return null;
    }
  }

  /** Make a body dynamic and push it (wrecking cabs, derailing cars, launching dummies, waking rubble). */
  private pushBody(ref: BodyRef, deltaV: Vec3, owner: number, reason: 'blast' | 'sling' | 'vortex' | 'impact') {
    const host = this.host;
    const env = host.trafficEmitter;
    const creditUntil = host.tick + ticksFor(WEAPON_TUNING.sling.creditSec);
    switch (ref.kind) {
      case 'island': {
        const island = ref.island!;
        if (island.settled) host.fracture.reactivateIsland(island);
        if (island.body.bodyType() !== R.RigidBodyType.Dynamic) return;
        const v = island.body.linvel();
        island.body.setLinvel({ x: v.x + deltaV[0], y: v.y + deltaV[1], z: v.z + deltaV[2] }, true);
        if (owner >= 0) {
          island.creditPlayer = owner;
          island.creditUntilTick = creditUntil;
          island.creditCause = 'debris_crush';
        }
        break;
      }
      case 'cybercab': {
        const cab = ref.cab!;
        host.traffic.wreckCab(cab, deltaV, reason, env);
        if (owner >= 0) {
          cab.creditPlayer = owner;
          cab.creditUntilTick = creditUntil;
          cab.creditCause = 'vehicle_crush';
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
  private spawnProjectile(kind: ProjectileKind, weapon: V4WeaponId, owner: number, position: Vec3, velocity: Vec3, gravity: number, lifetimeSec: number) {
    this.projectiles.push({
      id: this.nextId++,
      kind,
      weapon,
      owner,
      position: copyVec3(position),
      previousPosition: copyVec3(position),
      velocity: copyVec3(velocity),
      gravity,
      spawnTick: this.host.tick,
      expireTick: this.host.tick + ticksFor(lifetimeSec),
      lastPortalTick: -1000,
    });
  }

  /** Fire a projectile from an arbitrary origin (tests, bots). */
  launchProjectile(kind: ProjectileKind, owner: number, position: Vec3, velocity: Vec3) {
    const weapon: V4WeaponId = kind === 'rocket' ? 'rocket_launcher' : 'frag_mortar';
    this.spawnProjectile(kind, weapon, owner, position, velocity, kind === 'rocket' ? 0 : WEAPON_TUNING.mortar.gravity, kind === 'rocket' ? WEAPON_TUNING.rocket.lifetimeSec : WEAPON_TUNING.mortar.lifetimeSec);
  }

  private stepProjectiles() {
    const host = this.host;
    for (let index = 0; index < this.projectiles.length; ) {
      const projectile = this.projectiles[index];
      projectile.previousPosition = copyVec3(projectile.position);
      projectile.velocity[1] -= projectile.gravity * FIXED_STEP_SEC;
      const travel = scaleVec3(projectile.velocity, FIXED_STEP_SEC);
      const length = lengthVec3(travel);
      const direction = length > 1e-9 ? scaleVec3(travel, 1 / length) : [0, -1, 0] as Vec3;
      // Portals first: a projectile crossing a linked ring continues from the other ring.
      if (this.tryProjectilePortal(projectile, direction, length)) {
        index++;
        continue;
      }
      const grace = host.tick - projectile.spawnTick < 6 ? projectile.owner : -1;
      const hit = this.raycastWorld(projectile.position, direction, length, { ignorePlayer: grace, water: true });
      this.carveSmokeAlong(projectile.position, addScaledVec3(projectile.position, direction, hit ? hit.distance : length), projectile.kind === 'rocket' ? 1.6 : 1.2);
      if (hit) {
        projectile.position = hit.point;
        this.projectiles.splice(index, 1);
        if (hit.type === 'water') {
          host.emitCombat({ kind: 'explosion', position: hit.point, radius: 0, strength: 0, owner: projectile.owner, source: projectile.weapon, tick: host.tick });
          continue;
        }
        const point = addScaledVec3(hit.point, hit.normal, -0.15);
        const spec = projectile.kind === 'rocket' ? this.rocketSpec(projectile) : this.mortarSpec(projectile);
        if (hit.type === 'player') host.damagePlayer(hit.playerIndex, spec.damage * 0.25, projectile.owner, 'rocket', hit.point);
        this.explode(point, spec, projectile.owner);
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

  private rocketSpec(projectile: Projectile): ExplosionSpec {
    const t = WEAPON_TUNING.rocket;
    return { radius: t.radius, strength: t.strength, damage: t.damage, knockback: t.knockback, lift: t.lift, selfDamageScale: t.selfDamageScale, weapon: 'rocket_launcher', seed: projectile.id * 7919 + this.host.seed };
  }

  private mortarSpec(projectile: Projectile): ExplosionSpec {
    const t = WEAPON_TUNING.mortar;
    return { radius: t.radius, strength: t.strength, damage: t.damage, knockback: t.knockback, lift: t.lift, selfDamageScale: 0.3, weapon: 'frag_mortar', seed: projectile.id * 7919 + this.host.seed };
  }

  // ---------------------------------------------------------------- explosions
  /** Shared blast: carve, crater, damage, knockback, wake/wreck/derail/launch bodies, clear smoke. */
  explode(center: Vec3, spec: ExplosionSpec, owner: number) {
    const host = this.host;
    this.explosions++;
    const cause = spec.weapon === 'impact' ? 'impact' : FRACTURE_CAUSE_BY_WEAPON[spec.weapon] ?? 'rocket';
    const result = host.fracture.carveSphere(
      { kind: 'sphere', center: copyVec3(center), radiusM: spec.radius, strength: spec.strength, seed: spec.seed | 0, exposeStuds: true },
      cause
    );
    host.markGroundDirty(center[0], center[2], spec.radius * 1.2);
    if (owner >= 0 && owner < host.players.length) this.creditDestruction(owner, result.voxelsRemoved);
    host.emitCombat({ kind: 'explosion', position: copyVec3(center), radius: spec.radius, strength: spec.strength, owner, source: spec.weapon, tick: host.tick });
    const koCause: KoCause = spec.weapon === 'impact' ? 'debris_crush' : KO_CAUSE_BY_WEAPON[spec.weapon];

    // Players: falloff damage plus knockback; partial cover halves the push.
    const reach = spec.radius * 1.6;
    for (const player of host.players) {
      if (!player.alive) continue;
      const target = bodyCenter(player.mover);
      const offset = subtractVec3(target, center);
      const distance = lengthVec3(offset);
      if (distance > reach) continue;
      const falloff = clamp(1 - distance / reach, 0, 1);
      const direction = distance > 1e-4 ? scaleVec3(offset, 1 / distance) : ([0, 1, 0] as Vec3);
      const blocked = distance > 0.5 && host.field.raycast(center, direction, distance - 0.4) !== null;
      const cover = blocked ? 0.4 : 1;
      const self = player.index === owner;
      const enemy = owner >= 0 && host.isEnemy(owner, player.index);
      const knock = spec.knockback * falloff * cover;
      const deltaV: Vec3 = [direction[0] * knock, direction[1] * knock * 0.6 + spec.lift * falloff * cover, direction[2] * knock];
      if (self || enemy || owner < 0) {
        applyKnockback(player.mover, deltaV, !self || knock > 12);
        if (enemy) host.creditPlayer(player.index, owner, koCause);
      }
      const damage = spec.damage * falloff * cover * (self ? spec.selfDamageScale : 1);
      if (damage > 0.5 && (self || enemy || owner < 0)) host.damagePlayer(player.index, damage, owner, koCause, center);
    }

    // Bodies: blast impulse; driving cabs wreck, running cable cars derail on heavy blasts.
    let woken = 0;
    for (const island of [...host.fracture.islands]) {
      const distance = distanceVec3(island.position, center);
      if (distance > spec.radius * 2) continue;
      if (island.settled) {
        if (distance > spec.radius * 0.8 || island.desc.massKg > 2500 || woken >= 6) continue;
        woken++;
      }
      const falloff = clamp(1 - distance / (spec.radius * 2), 0, 1);
      const away = normalizeVec3(subtractVec3(island.position, center));
      const speed = (spec.strength * 4 * falloff * 600) / Math.max(600, island.desc.massKg * 0.5);
      this.pushBody({ kind: 'island', body: island.body, mass: island.desc.massKg, island }, [away[0] * speed, away[1] * speed + 2 * falloff, away[2] * speed], owner, 'blast');
    }
    for (const cab of host.traffic.cabs) {
      const distance = distanceVec3(cab.position, center);
      if (distance > spec.radius * 1.6) continue;
      if (cab.mode === 'driving' && distance > spec.radius * 1.2) continue;
      const falloff = clamp(1 - distance / (spec.radius * 1.6), 0, 1);
      const away = normalizeVec3(subtractVec3(cab.position, center));
      const speed = spec.strength * 3.2 * falloff;
      this.pushBody({ kind: 'cybercab', body: cab.body, mass: CYBERCAB_DIMENSIONS.massKg, cab }, [away[0] * speed, Math.max(2, away[1] * speed + 3 * falloff), away[2] * speed], owner, 'blast');
    }
    for (const car of host.traffic.cableCars) {
      const distance = distanceVec3(car.position, center);
      if (distance > spec.radius * 1.3) continue;
      if (car.mode !== 'derailed' && spec.strength < 4) continue;
      const falloff = clamp(1 - distance / (spec.radius * 1.3), 0, 1);
      const away = normalizeVec3(subtractVec3(car.position, center));
      const speed = spec.strength * 1.1 * falloff;
      this.pushBody({ kind: 'cable_car', body: car.body, mass: CABLE_CAR_DIMENSIONS.massKg, car }, [away[0] * speed, 1.5 * falloff, away[2] * speed], owner, 'blast');
    }
    for (const dummy of host.traffic.dummies) {
      const distance = distanceVec3(dummy.parts[0].position, center);
      if (distance > spec.radius * 1.6) continue;
      const falloff = clamp(1 - distance / (spec.radius * 1.6), 0, 1);
      const away = normalizeVec3(subtractVec3(dummy.parts[0].position, center));
      const speed = spec.knockback * 1.1 * falloff;
      this.pushBody({ kind: 'dummy', body: dummy.parts[0].body, mass: DUMMY_MASS_KG, dummy }, [away[0] * speed, away[1] * speed * 0.6 + spec.lift * falloff + 2, away[2] * speed], owner, 'blast');
    }
    for (const smoke of this.smokes) this.carveSmokeSphere(smoke, center, spec.radius * 1.4);
  }

  private creditDestruction(owner: number, voxels: number) {
    const player = this.host.players[owner];
    player.stats.voxelsDestroyed += voxels;
    player.orbitalCharge = Math.min(1, player.orbitalCharge + voxels / 25000);
  }

  // ---------------------------------------------------------------- hitscan and beams
  private fireCarbine(player: V4PlayerRuntime, eye: Vec3, direction: Vec3) {
    const host = this.host;
    const t = WEAPON_TUNING.carbine;
    const bloom = t.spreadRad * (1 + Math.min(player.consecutiveShots, 8) * 0.15) * (player.mover.grounded ? 1 : 1.3);
    const u = hashUnit3(host.tick, player.index, player.consecutiveShots, host.seed) * 2 - 1;
    const v = hashUnit3(player.consecutiveShots, host.tick, player.index + 17, host.seed) * 2 - 1;
    const aim = viewDirection(player.mover.yaw + u * bloom, player.mover.pitch + v * bloom);
    const hit = this.raycastWorld(eye, aim, t.range, { ignorePlayer: player.index });
    const end = hit ? hit.point : addScaledVec3(eye, aim, t.range);
    this.carveSmokeAlong(eye, end, 0.5);
    host.emitCombat({ kind: 'hitscan', player: player.index, weapon: 'kinetic_rifle', from: eye, to: end, hit: hit ? (hit.type === 'water' ? 'none' : hit.type === 'ground' ? 'ground' : hit.type) : 'none', tick: host.tick });
    if (!hit) return;
    if (hit.type === 'player') {
      if (host.isEnemy(player.index, hit.playerIndex)) {
        host.damagePlayer(hit.playerIndex, t.damage, player.index, 'carbine', eye);
        addVelocity(host.players[hit.playerIndex].mover, scaleVec3(aim, t.knockback));
      }
    } else if (hit.type === 'body') {
      const ref = this.bodyRef(hit.owner);
      if (ref && ref.kind === 'dummy') this.pushBody(ref, scaleVec3(aim, 3), player.index, 'impact');
      else if (ref && ref.body.bodyType() === R.RigidBodyType.Dynamic) ref.body.applyImpulseAtPoint({ x: aim[0] * 60, y: aim[1] * 60, z: aim[2] * 60 }, { x: hit.point[0], y: hit.point[1], z: hit.point[2] }, true);
    } else if (hit.type === 'voxel') {
      const result = host.fracture.carveSphere(
        { kind: 'sphere', center: addScaledVec3(hit.point, aim, 0.08), radiusM: t.chipRadius, strength: t.chipStrength, seed: (host.tick * 31 + player.index) | 0, exposeStuds: false },
        'carbine'
      );
      this.creditDestruction(player.index, result.voxelsRemoved);
    }
  }

  private fireCutter(player: V4PlayerRuntime, eye: Vec3, direction: Vec3) {
    const host = this.host;
    const t = WEAPON_TUNING.cutter;
    const hit = this.raycastWorld(eye, direction, t.range, { ignorePlayer: player.index, water: false });
    const end = hit ? hit.point : addScaledVec3(eye, direction, t.range);
    host.emitCombat({ kind: 'hitscan', player: player.index, weapon: 'thermal_cutter', from: eye, to: end, hit: hit ? (hit.type === 'water' ? 'none' : hit.type) : 'none', tick: host.tick });
    this.carveSmokeAlong(eye, end, 0.6);
    if (!hit) return;
    if (hit.type === 'player') {
      if (host.isEnemy(player.index, hit.playerIndex)) host.damagePlayer(hit.playerIndex, t.damage, player.index, 'carbine', eye);
      return;
    }
    if (hit.type === 'body') {
      const ref = this.bodyRef(hit.owner);
      if (ref?.kind === 'cybercab' && ref.cab!.mode === 'driving') this.pushBody(ref, [0, 1, 0], player.index, 'impact');
      return;
    }
    if (hit.type === 'voxel' || hit.type === 'ground') {
      const start = addScaledVec3(hit.point, direction, -0.1);
      const finish = addScaledVec3(hit.point, direction, t.depthM);
      const result = host.fracture.carveBeam({ kind: 'beam', start, end: finish, radiusM: t.radius, strength: t.strength }, 'cutter');
      if (hit.type === 'ground') host.markGroundDirty(hit.point[0], hit.point[2], 1.5);
      this.creditDestruction(player.index, result.voxelsRemoved);
    }
  }

  // ---------------------------------------------------------------- melee
  private swingMelee(player: V4PlayerRuntime, weapon: 'demo_sledge' | 'grapple_blade', eye: Vec3, direction: Vec3) {
    const host = this.host;
    const t = weapon === 'demo_sledge' ? WEAPON_TUNING.sledge : WEAPON_TUNING.blade;
    if (weapon === 'grapple_blade') {
      addVelocity(player.mover, scaleVec3(direction, WEAPON_TUNING.blade.lunge));
      player.mover.momentumBoostTimer = WEAPON_TUNING.blade.boostSec;
    }
    let best = -1,
      bestDistance = Infinity;
    for (const other of host.players) {
      if (!other.alive || !host.isEnemy(player.index, other.index)) continue;
      const offset = subtractVec3(bodyCenter(other.mover), eye);
      const distance = lengthVec3(offset);
      if (distance > t.range + 0.5 || distance < 1e-4) continue;
      if (dotVec3(offset, direction) / distance < t.coneCos) continue;
      if (host.field.raycast(eye, scaleVec3(offset, 1 / distance), Math.max(0, distance - 0.4))) continue;
      if (distance < bestDistance) {
        best = other.index;
        bestDistance = distance;
      }
    }
    let hitSomething = false;
    if (best >= 0) {
      const victim = host.players[best];
      const flat = normalizeVec3([direction[0], 0, direction[2]]);
      applyKnockback(victim.mover, [flat[0] * t.knockback, t.lift, flat[2] * t.knockback]);
      host.creditPlayer(best, player.index, 'melee');
      host.damagePlayer(best, t.damage, player.index, 'melee', eye);
      hitSomething = true;
    } else {
      const hit = this.raycastWorld(eye, direction, t.range, { ignorePlayer: player.index, water: false });
      if (hit?.type === 'body') {
        const ref = this.bodyRef(hit.owner);
        if (ref) {
          const speed = (t.knockback * 80) / Math.max(80, ref.mass * 0.25);
          this.pushBody(ref, [direction[0] * speed, Math.max(1, direction[1] * speed + 2), direction[2] * speed], player.index, 'impact');
          hitSomething = true;
        }
      } else if (hit && (hit.type === 'voxel' || hit.type === 'ground')) {
        const result = host.fracture.carveSphere(
          { kind: 'sphere', center: addScaledVec3(hit.point, direction, 0.3), radiusM: t.carveRadius, strength: t.carveStrength, seed: (host.tick * 17 + player.index * 3) | 0, exposeStuds: true },
          weapon === 'demo_sledge' ? 'sledge' : 'blade'
        );
        if (hit.type === 'ground') host.markGroundDirty(hit.point[0], hit.point[2], 1.5);
        this.creditDestruction(player.index, result.voxelsRemoved);
        hitSomething = result.voxelsRemoved > 0;
      }
    }
    host.emitCombat({ kind: 'melee_swing', player: player.index, weapon, hit: hitSomething, tick: host.tick });
  }

  // ---------------------------------------------------------------- portals
  private placePortal(player: V4PlayerRuntime, eye: Vec3, direction: Vec3) {
    const hit = this.raycastWorld(eye, direction, WEAPON_TUNING.portal.range, { ignorePlayer: player.index, players: false, bodies: false, water: false });
    if (!hit || (hit.type !== 'voxel' && hit.type !== 'ground')) return false;
    return this.setPortal(player.index, player.nextPortal, hit.point, hit.normal) !== null;
  }

  /** Place one end of a player's portal pair on a surface (weapon use and tests). */
  setPortal(playerIndex: number, end: 0 | 1, point: Vec3, normal: Vec3): PortalEnd | null {
    const player = this.host.players[playerIndex];
    const n = normalizeVec3(normal);
    if (lengthVec3(n) < 0.5) return null;
    const portal: PortalEnd = { center: addScaledVec3(point, n, 0.05), normal: n, radius: WEAPON_TUNING.portal.radius, placedTick: this.host.tick };
    player.portals[end] = portal;
    player.nextPortal = end === 0 ? 1 : 0;
    this.host.emitCombat({ kind: 'portal_placed', player: playerIndex, end, center: portal.center, normal: n, tick: this.host.tick });
    return portal;
  }

  /** Exit velocity: the into-portal component leaves along the exit normal, tangential motion carries over, speed x1.15. */
  static portalExitVelocity(velocity: Vec3, inNormal: Vec3, outNormal: Vec3) {
    const speed = lengthVec3(velocity);
    if (speed < 1e-6) return { velocity: scaleVec3(outNormal, 0.5), speedIn: 0, speedOut: 0.5 };
    const into = -dotVec3(velocity, inNormal);
    const tangential = addScaledVec3(velocity, inNormal, into);
    const projected = addScaledVec3(tangential, outNormal, -dotVec3(tangential, outNormal));
    const along = Math.max(into, 0.2 * speed);
    const direction = normalizeVec3(addScaledVec3(projected, outNormal, along));
    const speedOut = speed * WEAPON_TUNING.portal.exitScale;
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

  private tryProjectilePortal(projectile: Projectile, direction: Vec3, length: number) {
    if (this.host.tick - projectile.lastPortalTick < ticksFor(WEAPON_TUNING.portal.reentryCooldownSec)) return false;
    for (const { owner, entry, exit } of this.portalPairs()) {
      const s0 = dotVec3(subtractVec3(projectile.position, entry.center), entry.normal);
      const s1 = s0 + dotVec3(direction, entry.normal) * length;
      if (!(s0 > 0 && s1 <= 0)) continue;
      const t = s0 / (s0 - s1);
      const crossing = addScaledVec3(projectile.position, direction, length * t);
      if (distanceVec3(crossing, entry.center) > entry.radius) continue;
      const mapped = CombatSystem.portalExitVelocity(projectile.velocity, entry.normal, exit.normal);
      projectile.position = addScaledVec3(exit.center, exit.normal, 0.3);
      projectile.velocity = mapped.velocity;
      projectile.lastPortalTick = this.host.tick;
      this.portalTraversals++;
      this.lastPortalRatio = mapped.speedOut / Math.max(1e-9, mapped.speedIn);
      this.host.emitCombat({ kind: 'portal_traversal', entity: 'projectile', id: projectile.id, owner, speedIn: mapped.speedIn, speedOut: mapped.speedOut, tick: this.host.tick });
      return true;
    }
    return false;
  }

  /**
   * Player traversal, run just before the movement step: the AABB will reach the ring disk this
   * tick while moving into it. Checking first lets floor and wall rings swallow the player before
   * voxel collision stops them.
   */
  traversePlayerPortal(player: V4PlayerRuntime) {
    const host = this.host;
    const pairs = this.portalPairs();
    if (pairs.length === 0) return false;
    const cooldown = ticksFor(WEAPON_TUNING.portal.reentryCooldownSec);
    {
      if (!player.alive || host.tick - player.lastPortalTick < cooldown) return false;
      const mover = player.mover;
      const height = bodyHeight(mover);
      for (const { owner, entry, exit } of pairs) {
        const closingSpeed = -dotVec3(mover.velocity, entry.normal);
        if (closingSpeed < 0.3) continue;
        const center = bodyCenter(mover);
        const s = dotVec3(subtractVec3(center, entry.center), entry.normal);
        const extent = Math.abs(entry.normal[0]) * APEX_TUNING.halfWidth + Math.abs(entry.normal[1]) * (height / 2) + Math.abs(entry.normal[2]) * APEX_TUNING.halfWidth;
        if (s > extent + 0.08 + closingSpeed * FIXED_STEP_SEC || s < -0.6) continue;
        const planar = addScaledVec3(subtractVec3(center, entry.center), entry.normal, -s);
        if (lengthVec3(planar) > entry.radius) continue;
        const mapped = CombatSystem.portalExitVelocity(mover.velocity, entry.normal, exit.normal);
        const exitExtent = Math.abs(exit.normal[0]) * APEX_TUNING.halfWidth + Math.abs(exit.normal[1]) * (height / 2) + Math.abs(exit.normal[2]) * APEX_TUNING.halfWidth;
        let exitCenter = addScaledVec3(exit.center, exit.normal, exitExtent + 0.12);
        for (let attempt = 0; attempt < 8; attempt++) {
          const feet = [exitCenter[0], exitCenter[1] - height / 2, exitCenter[2]];
          if (!boxOverlapsSolid(this.movementSolid, feet[0] - APEX_TUNING.halfWidth, feet[1], feet[2] - APEX_TUNING.halfWidth, feet[0] + APEX_TUNING.halfWidth, feet[1] + height, feet[2] + APEX_TUNING.halfWidth)) break;
          exitCenter = addScaledVec3(exitCenter, exit.normal, 0.25);
        }
        const yaw = Math.abs(mapped.velocity[0]) + Math.abs(mapped.velocity[2]) > 0.2 ? Math.atan2(-mapped.velocity[0], -mapped.velocity[2]) : mover.yaw;
        const pitch = mover.pitch;
        placeMover(mover, [exitCenter[0], exitCenter[1] - height / 2, exitCenter[2]], yaw, mapped.velocity);
        mover.pitch = pitch;
        player.previousPosition = copyVec3(mover.position);
        player.lastPortalTick = host.tick;
        if (owner !== player.index) {
          player.portalFlingCredit = owner;
          player.portalFlingUntilTick = host.tick + ticksFor(WEAPON_TUNING.portal.creditSec);
          host.creditPlayer(player.index, owner, 'portal_fling');
        }
        this.portalTraversals++;
        this.lastPortalRatio = mapped.speedOut / Math.max(1e-9, mapped.speedIn);
        host.emitCombat({ kind: 'portal_traversal', entity: 'player', id: player.index, owner, speedIn: mapped.speedIn, speedOut: mapped.speedOut, tick: host.tick });
        return true;
      }
    }
    return false;
  }

  /** Wrecked cabs, loose rubble and dummy torsos crossing a ring. */
  private stepBodyPortals() {
    const host = this.host;
    const pairs = this.portalPairs();
    if (pairs.length === 0) return;
    const visit = (position: Vec3, previous: Vec3, body: R.RigidBody, id: number, credit: (owner: number) => void) => {
      for (const { owner, entry, exit } of pairs) {
        const s0 = dotVec3(subtractVec3(previous, entry.center), entry.normal);
        const s1 = dotVec3(subtractVec3(position, entry.center), entry.normal);
        if (!(s0 > 0 && s1 <= 0.4)) continue;
        const planar = addScaledVec3(subtractVec3(position, entry.center), entry.normal, -s1);
        if (lengthVec3(planar) > entry.radius * 1.4) continue;
        const velocity = fromRapierVector(body.linvel());
        if (-dotVec3(velocity, entry.normal) < 0.5) continue;
        const mapped = CombatSystem.portalExitVelocity(velocity, entry.normal, exit.normal);
        const target = addScaledVec3(exit.center, exit.normal, 2.2);
        body.setTranslation({ x: target[0], y: target[1], z: target[2] }, true);
        body.setLinvel({ x: mapped.velocity[0], y: mapped.velocity[1], z: mapped.velocity[2] }, true);
        credit(owner);
        this.portalTraversals++;
        this.lastPortalRatio = mapped.speedOut / Math.max(1e-9, mapped.speedIn);
        host.emitCombat({ kind: 'portal_traversal', entity: 'body', id, owner, speedIn: mapped.speedIn, speedOut: mapped.speedOut, tick: host.tick });
        return true;
      }
      return false;
    };
    const until = host.tick + ticksFor(WEAPON_TUNING.portal.creditSec);
    for (const island of host.fracture.islands) {
      if (island.settled || island.desc.massKg > 5000) continue;
      visit(island.position, island.previousPosition, island.body, island.islandId, (owner) => {
        island.creditPlayer = owner;
        island.creditUntilTick = until;
        island.creditCause = 'portal_fling';
      });
    }
    for (const cab of host.traffic.cabs) {
      if (cab.mode !== 'wrecked') continue;
      visit(cab.position, cab.previousPosition, cab.body, cab.id, (owner) => {
        cab.creditPlayer = owner;
        cab.creditUntilTick = until;
        cab.creditCause = 'portal_fling';
      });
    }
  }

  private readonly movementSolid = {
    isSolidVoxel: (ix: number, iy: number, iz: number) => this.host.field.isSolidVoxel(ix, iy, iz),
    groundHeightAt: (x: number, z: number) => this.host.groundHeightAt(x, z),
    raycastSolid: () => null,
    isAnchorValid: () => true,
  };

  // ---------------------------------------------------------------- gravity sling
  private grabSling(player: V4PlayerRuntime, eye: Vec3, direction: Vec3) {
    const host = this.host;
    const hit = this.raycastWorld(eye, direction, WEAPON_TUNING.sling.range, { ignorePlayer: player.index, water: false });
    if (!hit) return false;
    let target: SlingTarget | null = null;
    if (hit.type === 'player') {
      if (!host.isEnemy(player.index, hit.playerIndex)) return false;
      target = { type: 'player', playerIndex: hit.playerIndex };
      host.creditPlayer(hit.playerIndex, player.index, 'debris_crush');
    } else if (hit.type === 'body') {
      const ref = this.bodyRef(hit.owner);
      if (!ref) return false;
      this.pushBody(ref, [0, 2, 0], player.index, 'sling');
      if (ref.kind === 'island') target = { type: 'island', islandId: ref.island!.islandId };
      else if (ref.kind === 'cybercab') target = { type: 'cybercab', cabId: ref.cab!.id };
      else if (ref.kind === 'cable_car') target = { type: 'cable_car', carIndex: ref.car!.index };
      else target = { type: 'dummy', dummyIndex: ref.dummy!.index };
    } else if (hit.type === 'voxel') {
      // Loose rubble stamped into the field is still an island underneath: wake the one nearest the hit.
      let nearest: VoxelIsland | null = null,
        nearestDistance = 3;
      for (const island of host.fracture.islands) {
        if (!island.settled) continue;
        const distance = distanceVec3(island.position, hit.point);
        if (distance < nearestDistance && island.desc.massKg <= 12000) {
          nearest = island;
          nearestDistance = distance;
        }
      }
      if (!nearest) return false;
      this.pushBody({ kind: 'island', body: nearest.body, mass: nearest.desc.massKg, island: nearest }, [0, 2, 0], player.index, 'sling');
      target = { type: 'island', islandId: nearest.islandId };
    }
    if (!target) return false;
    player.sling = { target, heldTicks: 0 };
    host.emitCombat({ kind: 'sling_grab', player: player.index, target, tick: host.tick });
    return true;
  }

  private slingBody(target: SlingTarget): BodyRef | null {
    const traffic = this.host.traffic;
    switch (target.type) {
      case 'island': {
        const island = this.host.fracture.islandById.get(target.islandId);
        return island ? { kind: 'island', body: island.body, mass: island.desc.massKg, island } : null;
      }
      case 'cybercab': {
        const cab = traffic.cabs.find((candidate) => candidate.id === target.cabId);
        return cab ? { kind: 'cybercab', body: cab.body, mass: CYBERCAB_DIMENSIONS.massKg, cab } : null;
      }
      case 'cable_car': {
        const car = traffic.cableCars[target.carIndex];
        return car ? { kind: 'cable_car', body: car.body, mass: CABLE_CAR_DIMENSIONS.massKg, car } : null;
      }
      case 'dummy': {
        const dummy = traffic.dummies[target.dummyIndex];
        return dummy ? { kind: 'dummy', body: dummy.parts[0].body, mass: DUMMY_MASS_KG, dummy } : null;
      }
      default:
        return null;
    }
  }

  private holdSling(player: V4PlayerRuntime) {
    const sling = player.sling!;
    const t = WEAPON_TUNING.sling;
    const eye = eyePosition(player.mover);
    const direction = viewDirection(player.mover.yaw, player.mover.pitch);
    if (sling.target.type === 'player') {
      const victim = this.host.players[sling.target.playerIndex];
      if (!victim.alive) {
        player.sling = null;
        return;
      }
      const hold = addScaledVec3(eye, direction, t.holdDistance);
      const offset = subtractVec3(hold, bodyCenter(victim.mover));
      const desired = scaleVec3(offset, t.holdGain);
      const speed = lengthVec3(desired);
      victim.mover.velocity = speed > t.maxHoldSpeed ? scaleVec3(desired, t.maxHoldSpeed / speed) : desired;
      victim.mover.grounded = false;
      if (victim.mover.state !== 'ragdoll') {
        victim.mover.state = 'ragdoll';
        victim.mover.ragdollTimer = APEX_TUNING.ragdollMinSec;
      }
      return;
    }
    const ref = this.slingBody(sling.target);
    if (!ref || ref.body.bodyType() !== R.RigidBodyType.Dynamic) {
      player.sling = null;
      return;
    }
    const hold = addScaledVec3(eye, direction, t.holdDistance + (ref.kind === 'cable_car' ? 6 : ref.kind === 'cybercab' ? 2.5 : 1.5));
    const offset = subtractVec3(hold, fromRapierVector(ref.body.translation()));
    const desired = scaleVec3(offset, t.holdGain);
    const speed = lengthVec3(desired);
    const limited = speed > t.maxHoldSpeed ? scaleVec3(desired, t.maxHoldSpeed / speed) : desired;
    ref.body.setLinvel({ x: limited[0], y: limited[1], z: limited[2] }, true);
    const angular = ref.body.angvel();
    ref.body.setAngvel({ x: angular.x * 0.9, y: angular.y * 0.9, z: angular.z * 0.9 }, true);
    if (ref.island) ref.island.creditUntilTick = Math.max(ref.island.creditUntilTick, this.host.tick + 2);
  }

  private throwSling(player: V4PlayerRuntime) {
    const sling = player.sling;
    if (!sling) return;
    player.sling = null;
    const t = WEAPON_TUNING.sling;
    const direction = viewDirection(player.mover.yaw, player.mover.pitch);
    if (sling.target.type === 'player') {
      const victim = this.host.players[sling.target.playerIndex];
      if (victim.alive) {
        victim.mover.velocity = [0, 0, 0];
        applyKnockback(victim.mover, [direction[0] * 24, direction[1] * 24 + 4, direction[2] * 24]);
        this.host.creditPlayer(victim.index, player.index, 'debris_crush');
      }
    } else {
      const ref = this.slingBody(sling.target);
      if (ref && ref.body.bodyType() === R.RigidBodyType.Dynamic) {
        const speed = t.throwSpeed * Math.min(1, Math.sqrt(3500 / Math.max(1, ref.mass)));
        ref.body.setLinvel({ x: direction[0] * speed, y: direction[1] * speed + 2, z: direction[2] * speed }, true);
        this.pushBody(ref, [0, 0, 0], player.index, 'sling');
      }
    }
    this.host.emitCombat({ kind: 'sling_throw', player: player.index, target: sling.target, tick: this.host.tick });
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
      if (!ref) return false;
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

  private anchorBody(anchor: WinchAnchor): BodyRef | null {
    switch (anchor.type) {
      case 'island':
        return this.slingBody({ type: 'island', islandId: anchor.islandId });
      case 'cybercab':
        return this.slingBody({ type: 'cybercab', cabId: anchor.cabId });
      case 'cable_car':
        return this.slingBody({ type: 'cable_car', carIndex: anchor.carIndex });
      case 'dummy':
        return this.slingBody({ type: 'dummy', dummyIndex: anchor.dummyIndex });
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

  /** A member that ripped out became an island: re-anchor the cable to it. */
  private followDetachedMember(anchor: WinchAnchor): WinchAnchor {
    if (anchor.type !== 'member' || !this.host.fracture.isMemberDetached(anchor.memberId)) return anchor;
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
    const env = host.trafficEmitter;
    if (anchor.type === 'member') {
      if (host.fracture.loadMember(anchor.memberId, force, direction)) host.emitCombat({ kind: 'winch_rip', player: cable.owner, position: point, tick: host.tick });
      return;
    }
    if (anchor.type === 'ground') return;
    if (anchor.type === 'player') {
      const player = host.players[anchor.playerIndex];
      const deltaV = Math.min(t.maxDeltaVPerTick, (force / 85) * FIXED_STEP_SEC);
      addVelocity(player.mover, scaleVec3(direction, deltaV));
      player.mover.grounded = false;
      if (anchor.playerIndex !== cable.owner) host.creditPlayer(anchor.playerIndex, cable.owner, 'debris_crush');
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
  private aimPoint(player: V4PlayerRuntime, eye: Vec3, direction: Vec3, range: number) {
    const hit = this.raycastWorld(eye, direction, range, { ignorePlayer: player.index, players: false, water: false });
    return hit ? addScaledVec3(hit.point, hit.normal, 0.6) : addScaledVec3(eye, direction, range * 0.5);
  }

  private deployVortex(player: V4PlayerRuntime, eye: Vec3, direction: Vec3) {
    const center = this.aimPoint(player, eye, direction, WEAPON_TUNING.vortex.range);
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
        cab.creditCause = 'vehicle_crush';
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
        host.creditPlayer(player.index, vortex.owner, 'debris_crush');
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
      island.creditCause = 'debris_crush';
    }
    for (const id of vortex.cabs) {
      const cab = host.traffic.cabs.find((candidate) => candidate.id === id);
      if (!cab || cab.mode !== 'wrecked') continue;
      const out = outward(cab.position);
      cab.body.setLinvel({ x: out[0] * t.flingSpeed * 0.8, y: t.flingLift, z: out[2] * t.flingSpeed * 0.8 }, true);
      cab.creditPlayer = vortex.owner;
      cab.creditUntilTick = until;
      cab.creditCause = 'vehicle_crush';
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
      host.creditPlayer(index, vortex.owner, 'debris_crush');
      host.damagePlayer(index, t.damage, vortex.owner, 'debris_crush', vortex.center);
    }
    host.emitCombat({ kind: 'vortex_fling', player: vortex.owner, position: vortex.center, tick: host.tick });
  }

  // ---------------------------------------------------------------- C4
  private plantCharge(player: V4PlayerRuntime, eye: Vec3, direction: Vec3) {
    const host = this.host;
    const hit = this.raycastWorld(eye, direction, WEAPON_TUNING.charges.range, { ignorePlayer: player.index, players: false, water: false });
    if (!hit) return false;
    const owned = this.charges.filter((charge) => charge.owner === player.index);
    if (owned.length >= WEAPON_TUNING.charges.max) this.charges.splice(this.charges.indexOf(owned[0]), 1);
    let attachedIsland = -1;
    let attachedLocal: Vec3 = [0, 0, 0];
    if (hit.type === 'body' && hit.owner?.type === 'island') {
      const island = host.fracture.islandById.get(hit.owner.islandId);
      if (island) {
        attachedIsland = island.islandId;
        attachedLocal = this.toLocal(island.body, hit.point);
      }
    }
    const charge: PlantedCharge = { id: this.nextId++, owner: player.index, position: addScaledVec3(hit.point, hit.normal, 0.05), attachedIsland, attachedLocal, plantedTick: host.tick, detonateTick: -1 };
    this.charges.push(charge);
    host.emitCombat({ kind: 'charge_planted', player: player.index, position: charge.position, tick: host.tick });
    return true;
  }

  /** Plant a satchel at an exact point (tests and bots). */
  plantChargeAt(owner: number, position: Vec3) {
    const charge: PlantedCharge = { id: this.nextId++, owner, position: copyVec3(position), attachedIsland: -1, attachedLocal: [0, 0, 0], plantedTick: this.host.tick, detonateTick: -1 };
    this.charges.push(charge);
    return charge;
  }

  detonateCharges(player: V4PlayerRuntime) {
    let stagger = 0;
    for (const charge of this.charges) {
      if (charge.owner !== player.index || charge.detonateTick >= 0) continue;
      charge.detonateTick = this.host.tick + stagger;
      stagger += 3;
    }
  }

  private stepCharges() {
    const host = this.host;
    const t = WEAPON_TUNING.charges;
    for (let index = 0; index < this.charges.length; ) {
      const charge = this.charges[index];
      if (charge.attachedIsland >= 0) {
        const island = host.fracture.islandById.get(charge.attachedIsland);
        if (island) charge.position = this.toWorld(island.body, charge.attachedLocal);
      }
      if (charge.detonateTick < 0 || charge.detonateTick > host.tick) {
        index++;
        continue;
      }
      this.charges.splice(index, 1);
      // Satchels on piers and posts drop whole members, so a few charges can bring down a block.
      for (const member of host.fracture.generator.members) {
        if (member.indestructible || host.fracture.isMemberDetached(member.id)) continue;
        const box = member.box;
        const nx = clamp(charge.position[0], voxelMinX(box[0]), voxelMinX(box[3]));
        const ny = clamp(charge.position[1], voxelMinY(box[1]), voxelMinY(box[4]));
        const nz = clamp(charge.position[2], voxelMinZ(box[2]), voxelMinZ(box[5]));
        if (Math.hypot(nx - charge.position[0], ny - charge.position[1], nz - charge.position[2]) > t.memberRadius) continue;
        if (member.kind === 'post' || member.kind === 'pile' || member.kind === 'wall') {
          const lean = normalizeVec3([member.center[0] - charge.position[0], 0, member.center[2] - charge.position[2]]);
          host.fracture.failMember(member.id, lean, 'charge', 2.5);
        }
      }
      this.explode(charge.position, { radius: t.radius, strength: t.strength, damage: t.damage, knockback: t.knockback, lift: t.lift, selfDamageScale: 0.3, weapon: 'demo_charges', seed: charge.id * 104729 + host.seed }, charge.owner);
      host.emitCombat({ kind: 'charge_detonated', player: charge.owner, position: charge.position, tick: host.tick });
    }
  }

  // ---------------------------------------------------------------- smoke
  private deploySmoke(player: V4PlayerRuntime, eye: Vec3, direction: Vec3) {
    const t = WEAPON_TUNING.smoke;
    const center = this.aimPoint(player, eye, direction, t.range);
    center[1] = Math.max(center[1], this.host.groundHeightAt(center[0], center[2]) + (t.gridDim * t.cellSizeM) / 2 - 1.5);
    const count = t.gridDim ** 3;
    const shape = new Float32Array(count);
    const half = (t.gridDim * t.cellSizeM) / 2;
    const id = this.nextId++;
    for (let z = 0; z < t.gridDim; z++)
      for (let y = 0; y < t.gridDim; y++)
        for (let x = 0; x < t.gridDim; x++) {
          const dx = (x + 0.5) * t.cellSizeM - half,
            dy = (y + 0.5) * t.cellSizeM - half,
            dz = (z + 0.5) * t.cellSizeM - half;
          const r = Math.sqrt(dx * dx + dy * dy * 1.6 + dz * dz) / half;
          const jitter = 0.85 + 0.3 * hashUnit3(x, y, z, id * 92821 + this.host.seed);
          shape[x + t.gridDim * (y + t.gridDim * z)] = clamp((1 - r) * 1.6 * jitter, 0, 1);
        }
    this.smokes.push({ id, owner: player.index, center, startTick: this.host.tick, shape, intact: new Float32Array(count).fill(1) });
    this.host.emitCombat({ kind: 'smoke_deployed', player: player.index, position: center, tick: this.host.tick });
  }

  private carveSmokeSphere(smoke: SmokeVolume, point: Vec3, radius: number) {
    const t = WEAPON_TUNING.smoke;
    const half = (t.gridDim * t.cellSizeM) / 2;
    let carved = false;
    for (let z = 0; z < t.gridDim; z++)
      for (let y = 0; y < t.gridDim; y++)
        for (let x = 0; x < t.gridDim; x++) {
          const cell: Vec3 = [smoke.center[0] - half + (x + 0.5) * t.cellSizeM, smoke.center[1] - half + (y + 0.5) * t.cellSizeM, smoke.center[2] - half + (z + 0.5) * t.cellSizeM];
          if (distanceVec3(cell, point) > radius) continue;
          smoke.intact[x + t.gridDim * (y + t.gridDim * z)] = 0;
          carved = true;
        }
    return carved;
  }

  private carveSmokeAlong(from: Vec3, to: Vec3, radius: number) {
    if (this.smokes.length === 0) return;
    const t = WEAPON_TUNING.smoke;
    const half = (t.gridDim * t.cellSizeM) / 2;
    for (const smoke of this.smokes) {
      const { distance } = pointSegmentDistance(smoke.center, from, to);
      if (distance > half * 1.8) continue;
      let carved = false;
      for (let z = 0; z < t.gridDim; z++)
        for (let y = 0; y < t.gridDim; y++)
          for (let x = 0; x < t.gridDim; x++) {
            const cell: Vec3 = [smoke.center[0] - half + (x + 0.5) * t.cellSizeM, smoke.center[1] - half + (y + 0.5) * t.cellSizeM, smoke.center[2] - half + (z + 0.5) * t.cellSizeM];
            if (pointSegmentDistance(cell, from, to).distance > radius) continue;
            smoke.intact[x + t.gridDim * (y + t.gridDim * z)] = 0;
            carved = true;
          }
      if (carved) this.host.emitCombat({ kind: 'smoke_carved', from: copyVec3(from), to: copyVec3(to), radius, tick: this.host.tick });
    }
  }

  private stepSmoke() {
    const t = WEAPON_TUNING.smoke;
    const recover = t.recoverPerSec * FIXED_STEP_SEC;
    for (let index = this.smokes.length - 1; index >= 0; index--) {
      const smoke = this.smokes[index];
      if (this.host.tick - smoke.startTick >= ticksFor(t.lifeSec)) {
        this.smokes.splice(index, 1);
        continue;
      }
      const intact = smoke.intact;
      for (let cell = 0; cell < intact.length; cell++) if (intact[cell] < 1) intact[cell] = Math.min(1, intact[cell] + recover);
    }
  }

  /** Density field of a smoke volume at the current tick (growth, fade and carving applied). */
  smokeDensity(smoke: SmokeVolume) {
    const t = WEAPON_TUNING.smoke;
    const age = (this.host.tick - smoke.startTick) / TICKS_PER_SECOND;
    const grow = clamp(age / t.growSec, 0, 1);
    const fade = clamp((t.lifeSec - age) / 2, 0, 1);
    const density = new Float32Array(smoke.shape.length);
    for (let cell = 0; cell < density.length; cell++) density[cell] = smoke.shape[cell] * smoke.intact[cell] * grow * fade;
    return density;
  }

  // ---------------------------------------------------------------- orbital rod
  private placeBeacon(player: V4PlayerRuntime, eye: Vec3, direction: Vec3) {
    const hit = this.raycastWorld(eye, direction, WEAPON_TUNING.orbital.range, { ignorePlayer: player.index, players: false, water: false });
    if (!hit) return false;
    this.callOrbital(player.index, hit.point);
    return true;
  }

  /** Mark an orbital strike point (weapon use and tests). */
  callOrbital(owner: number, position: Vec3) {
    const beacon: OrbitalBeacon = { id: this.nextId++, owner, position: copyVec3(position), strikeTick: this.host.tick + ticksFor(WEAPON_TUNING.orbital.delaySec) };
    this.beacons.push(beacon);
    this.host.emitCombat({ kind: 'orbital_beacon', player: owner, position: beacon.position, tick: this.host.tick });
    return beacon;
  }

  private stepBeacons() {
    const host = this.host;
    const t = WEAPON_TUNING.orbital;
    for (let index = 0; index < this.beacons.length; ) {
      const beacon = this.beacons[index];
      if (beacon.strikeTick > host.tick) {
        index++;
        continue;
      }
      this.beacons.splice(index, 1);
      const [x, , z] = beacon.position;
      const ground = host.groundHeightAt(x, z);
      // Lean split sections toward the bay (-Z) so towers fall into the water.
      host.fracture.failColumn(x, z, t.columnRadius, ground - 1, [0, 0, -1.4]);
      const beam = host.fracture.carveBeam({ kind: 'beam', start: [x, 95, z], end: [x, ground - 0.4, z], radiusM: t.beamRadius, strength: 6 }, 'orbital');
      this.creditDestruction(beacon.owner, beam.voxelsRemoved);
      this.explode([x, ground + 0.4, z], { radius: t.blastRadius, strength: 5, damage: t.damage, knockback: t.knockback, lift: 8, selfDamageScale: 0.5, weapon: 'orbital_beacon', seed: beacon.id * 15485863 + host.seed }, beacon.owner);
      host.emitCombat({ kind: 'orbital_strike', player: beacon.owner, position: [x, ground, z], tick: host.tick });
    }
  }

  // ---------------------------------------------------------------- step
  /** Advance projectiles, tethers, vortices, charges, smoke and beacons. Runs before the Rapier step. */
  stepBeforePhysics() {
    this.stepWinches();
    this.stepVortices();
  }

  /** Runs after the Rapier step and after player movement. */
  stepAfterPhysics() {
    this.stepProjectiles();
    this.stepBodyPortals();
    this.stepCharges();
    this.stepBeacons();
    this.stepSmoke();
  }

  // ---------------------------------------------------------------- output
  snapshotInto(snapshot: V4RenderSnapshot, alpha: number) {
    for (const projectile of this.projectiles)
      snapshot.projectiles.push({ id: projectile.id, kind: projectile.kind, position: lerpVec3(projectile.previousPosition, projectile.position, alpha), velocity: copyVec3(projectile.velocity) });
    for (const player of this.host.players)
      player.portals.forEach((portal, end) => {
        if (portal) snapshot.portals.push({ owner: player.index, end: end as 0 | 1, center: copyVec3(portal.center), normal: copyVec3(portal.normal), radius: portal.radius });
      });
    for (const cable of this.cables) {
      const a = this.anchorPoint(cable.a),
        b = this.anchorPoint(cable.b);
      if (a && b) snapshot.winchCables.push({ id: cable.id, a, b, tensionN: cable.tensionN });
    }
    for (const vortex of this.vortices)
      snapshot.vortices.push({ id: vortex.id, center: copyVec3(vortex.center), radius: WEAPON_TUNING.vortex.radius, stage: vortex.stage, ageSec: (this.host.tick - vortex.startTick) / TICKS_PER_SECOND });
    for (const smoke of this.smokes)
      snapshot.smokeVolumes.push({
        id: smoke.id,
        center: copyVec3(smoke.center),
        radius: (WEAPON_TUNING.smoke.gridDim * WEAPON_TUNING.smoke.cellSizeM) / 2,
        ageSec: (this.host.tick - smoke.startTick) / TICKS_PER_SECOND,
        cellSizeM: WEAPON_TUNING.smoke.cellSizeM,
        gridDim: WEAPON_TUNING.smoke.gridDim,
        density: this.smokeDensity(smoke),
      });
    for (const charge of this.charges) snapshot.charges.push({ id: charge.id, owner: charge.owner, position: copyVec3(charge.position) });
    for (const beacon of this.beacons) snapshot.beacons.push({ id: beacon.id, owner: beacon.owner, position: copyVec3(beacon.position), secondsLeft: (beacon.strikeTick - this.host.tick) / TICKS_PER_SECOND });
  }

  hashInto(hasher: StateHasher) {
    hasher.addInteger(this.nextId);
    hasher.addInteger(this.explosions);
    hasher.addInteger(this.portalTraversals);
    for (const projectile of this.projectiles) {
      hasher.addInteger(projectile.id);
      hasher.addVec3(projectile.position);
      hasher.addVec3(projectile.velocity);
    }
    for (const cable of this.cables) hasher.addNumber(cable.tensionN);
    for (const vortex of this.vortices) hasher.addInteger(vortex.islands.length + vortex.cabs.length * 100);
    for (const charge of this.charges) hasher.addVec3(charge.position);
    for (const smoke of this.smokes) {
      let sum = 0;
      for (let cell = 0; cell < smoke.intact.length; cell++) sum += smoke.intact[cell];
      hasher.addNumber(sum);
    }
    hasher.addInteger(this.beacons.length);
  }
}
