/**
 * Rumble v4 deterministic simulation: multi-block San Francisco micro-voxel destruction, Apex
 * movement, live Cybercab and cable-car traffic, two-weapon combat with a universal grapple and
 * C4 charges, physics-first KOs and local duel bots.
 *
 * Fixed 60 Hz step. `advance` accepts any render cadence and an input provider keyed by tick, so
 * a recorded per-tick input stream replays bit-identically at 60, 120, 144 or 240 Hz.
 */
import { islandContact, islandSupport } from './island_geometry.ts';
import R from '@dimforge/rapier3d-compat';
import {
  DEFAULT_LOADOUT,
  SF_WORLD_BOUNDS,
  type HitmarkerKind,
  type KoCause,
  type LoadoutSlot,
  type PlayerLoadout,
  type Quat,
  type V4HudState,
  type V4KoEvent,
  type V4MatchMode,
  type V4WeaponId,
  type Vec3,
} from '../../shared/v4_protocol.ts';
import {
  APEX_TUNING,
  applyKnockback,
  bodyCenter,
  bodyHeight,
  boxOverlapsSolid,
  createApexMover,
  eyePosition,
  horizontalSpeed,
  stepApexMovement,
  type MovementEnvironment,
  type MovementInput,
} from './apex_movement.ts';
import { DuelBot, type BotToyboxHooks } from './botAi.ts';
import type { BotTierId, MacroPolicyWeights } from './bot_policy.ts';
import { CANISTER_BLAST } from './canisters.ts';
import { overPier } from './environment_drops.ts';
import {
  CombatSystem,
  HITMARKER_ORDER,
  SLOT_ORDER,
  WEAPON_RELOAD_SEC,
  WEAPON_TUNING,
  thrownKey,
  ticksFor,
  weaponEntry,
  type CombatHost,
  type DamageOptions,
} from './combat_weapons.ts';
import { StateHasher } from './deterministic_random.ts';
import { FractureSystem } from './fracture.ts';
import { GroundPhysics } from './ground_physics.ts';
import { ColliderRegistry } from './physics_registry.ts';
import { MATCH_RULES, MatchDirector, type MatchHost } from './rivals_match.ts';
import {
  BUTTON_FIELDS,
  NEUTRAL_INPUT,
  type ButtonField,
  type CombatEvent,
  type V4PlayerInput,
  type V4PlayerRuntime,
  type V4RenderSnapshot,
  type V4SimEvent,
  type V4Telemetry,
} from './simulation_types.ts';
import { BAY_WATER_SURFACE_Y, createCityLayout, flythroughCameraAt, installTerrainProfile, isBayWater, type CityLayout, type SpawnPoint, type TerrainProfile } from './terrain.ts';
import { CABLE_CAR_DIMENSIONS, CYBERCAB_DIMENSIONS, TrafficSystem, type TrafficEvent } from './traffic_ragdoll.ts';
import { CraterField, StructureGenerator, VoxelField, type StructureSource } from './voxel_field.ts';
import {
  FIXED_STEP_SEC,
  TICKS_PER_SECOND,
  addScaledVec3,
  angleDifference,
  clamp,
  copyVec3,
  dotVec3,
  interpolateQuat,
  isFiniteVec3,
  lengthVec3,
  lerpVec3,
  normalizeVec3,
  rayIntersectsBox,
  rotateVec3,
  scaleVec3,
  subtractVec3,
  viewDirection,
} from './vector_math.ts';

export const KO_RULES = {
  maxHp: 100,
  /** Four shield ticks of ten. */
  maxShield: 40,
  shieldRegenDelaySec: 5,
  shieldRegenPerSec: 10,
  spawnProtectionSec: 1.5,
  /** A launched body hitting a wall this fast (m/s) is out; from `slamChipSpeed` it takes one chip. */
  slamInstantSpeed: 16,
  slamChipSpeed: 8,
  slamChipDamage: 25,
  /** A facade section or Cybercab closing this fast crushes a pinned player, else hurts and launches. */
  crushSpeed: 8,
  crushDamage: 40,
  crushLaunchSpeed: 10,
  /** A derailed cable car closing this fast is an instant KO. */
  cableCarKoSpeed: 12,
  crushMinSpanM: 2,
  crushMinMassKg: 150,
  crushRepeatSec: 0.5,
  /** Heavy bodies pressing down on a grounded player this long pin them. */
  pinMinMassKg: 400,
  pinHeldSec: 0.2,
} as const;

const MAX_EVENTS = 4096;
const MAX_TICKS_PER_ADVANCE = 12;
const CONTACT_PREDICTION_DISTANCE_M = 0.05;
/** How long HUD feedback stays in `hud()` output. */
const DAMAGE_NUMBER_TICKS = 60;
const HITMARKER_TICKS = 8;
const KO_EVENT_TICKS = 150;

export interface V4RosterEntry {
  name: string;
  team: 0 | 1;
  isBot: boolean;
  /** Bot seats: which named tier plays it (default `LEVEL 2`). */
  botTier?: BotTierId;
}

export interface V4SimulationOptions {
  seed: number;
  mode: V4MatchMode;
  roster?: V4RosterEntry[];
  /** Skip the start overlay and go straight to the loadout picker. */
  autoBegin?: boolean;
  /** Bots act on their own (default true). */
  botsEnabled?: boolean;
  /** Trained macro-policy weights for `LEVEL 4` bots (see `bot_policy.ts`). */
  botPolicy?: MacroPolicyWeights | null;
  /** A city with authored voxels. Without one the procedural California Street slice is built. */
  city?: CityDefinition;
}

/** Everything the simulation reads about the city it runs on. */
export interface CityDefinition {
  terrain: TerrainProfile;
  createLayout(seed: number): CityLayout;
  createVoxels(layout: CityLayout): { generator: StructureSource; field: VoxelField; craters: CraterField };
}

export type V4InputProvider = (tick: number) => readonly (V4PlayerInput | undefined)[];

let rapierReady: Promise<void> | null = null;
/** Initialize the Rapier WASM module once per process. */
export function initializePhysics() {
  rapierReady ??= R.init();
  return rapierReady;
}

function defaultRoster(mode: V4MatchMode): V4RosterEntry[] {
  switch (mode) {
    case 'solo':
      return [{ name: 'PLAYER', team: 0, isBot: false }];
    case '1v1':
      return [
        { name: 'PLAYER', team: 0, isBot: false },
        { name: 'RIVAL', team: 1, isBot: true },
      ];
    case '2v2':
      return [
        { name: 'PLAYER', team: 0, isBot: false },
        { name: 'RIVAL-A', team: 1, isBot: true },
        { name: 'ALLY', team: 0, isBot: true },
        { name: 'RIVAL-B', team: 1, isBot: true },
      ];
  }
}

interface CrushVolume {
  kind: 'island' | 'cybercab' | 'cable_car';
  id: number;
  center: Vec3;
  previousCenter: Vec3;
  rotation: Quat;
  half: Vec3;
  velocity: Vec3;
  mass: number;
  /** Longest side. */
  spanM: number;
  derailed: boolean;
  creditPlayer: number;
  creditUntilTick: number;
}

interface FrameLatch {
  buttons: Record<ButtonField, boolean>;
  selectSlot: LoadoutSlot | null;
  wheelSteps: number;
}

const emptyKosByCause = (): Record<KoCause, number> => ({ AIRSHOT: 0, WALL_SLAM: 0, FACADE_CRUSH: 0, CYBERCAB_CRUSH: 0, CABLE_CAR: 0, BAY_DUNK: 0, ELIMINATION: 0 });

export class V4Simulation implements CombatHost, MatchHost {
  readonly seed: number;
  readonly mode: V4MatchMode;
  readonly layout: CityLayout;
  readonly generator: StructureSource;
  readonly field: VoxelField;
  readonly craters: CraterField;
  readonly registry = new ColliderRegistry();
  world!: R.World;
  private eventQueue!: R.EventQueue;
  fracture!: FractureSystem;
  traffic!: TrafficSystem;
  ground!: GroundPhysics;
  readonly combat: CombatSystem;
  readonly match: MatchDirector;
  readonly players: V4PlayerRuntime[] = [];
  readonly bots = new Map<number, DuelBot>();
  readonly botsEnabled: boolean;
  private readonly botPolicy: MacroPolicyWeights | null;
  tick = 0;

  get liveTick() {
    return this.mode === 'solo' ? Math.max(0, this.tick - this.match.phaseStartTick) : this.match.clockTicks;
  }

  crushUnderLoad(point: Vec3, owner: number, speed: number) {
    for (const player of this.players) {
      const [x, y, z] = subtractVec3(player.mover.position, point);
      if (!player.alive || Math.abs(x) > 1.1 || Math.abs(z) > 1.5 || y < -0.4 || y > 2) continue;
      if (Math.abs(x) < 0.8 && Math.abs(z) < 1.2 && this.isPinned(player, [0, -1, 0])) {
        this.physicsKo(player, 'FACADE_CRUSH', speed, owner, this.tick + 240);
      } else {
        applyKnockback(player.mover, scaleVec3(normalizeVec3([x, 0.6, z]), KO_RULES.crushLaunchSpeed));
        this.damagePlayer(player.index, KO_RULES.crushDamage, owner, 'FACADE_CRUSH', point, { structural: true, impactSpeedMps: speed });
      }
    }
  }

  readonly toybox: BotToyboxHooks = {
    canisters: () =>
      [...this.combat.canisters.items.values()]
        .filter((item) => item.live && item.holder < 0)
        .map((item) => ({ id: item.id, position: item.position, valve: item.valve, radiusM: CANISTER_BLAST.blastRadius })),
    ventingCabs: () =>
      this.traffic.cabs
        .filter((cab) => cab.thermal === 'venting')
        .map((cab) => ({ id: cab.id, position: cab.position, fuseSec: Math.max(0, (cab.fuseTick - this.tick) / 60) })),
    crane: () => {
      const crane = this.combat.crane;
      if (!crane.enabled || !crane.armed) return null;
      const shackle = crane.shackle;
      return { shackle, dropShadow: [shackle[0], 2.8, shackle[2]], dwelling: overPier(shackle[2]) };
    },
  };
  private accumulator = 0;
  private readonly latch: FrameLatch[] = [];
  private lastFrameInputs: (V4PlayerInput | undefined)[] = [];
  private readonly events: V4SimEvent[] = [];
  private droppedEvents = 0;
  private nextDamageId = 1;
  private nextKoId = 1;
  private readonly teleported = new Set<number>();
  /** Last touch between a player and a heavy body, keyed `player:kind:id`. */
  private readonly contacts = new Map<string, { tick: number; pressTicks: number }>();
  /** Player whose movement step is running (their held prop is not a grapple anchor). */
  private movingPlayer = -1;
  private cityResetRequested = false;
  readonly trafficEmitter: { tick: number; emit(event: TrafficEvent): void };
  private readonly movementEnvironment: MovementEnvironment;
  readonly telemetryCounters = {
    nanOrInf: 0,
    underworld: 0,
    tunneling: 0,
    unstuck: 0,
    kosByCause: emptyKosByCause(),
    mapResets: 0,
    /** Debris speed-guard activations from maps already reset (see FractureSystem.velocityClamps). */
    debrisSpeedGuardBeforeReset: 0,
  };

  static async create(options: V4SimulationOptions) {
    await initializePhysics();
    return new V4Simulation(options);
  }

  private constructor(options: V4SimulationOptions) {
    this.seed = options.seed | 0;
    this.mode = options.mode;
    this.botsEnabled = options.botsEnabled ?? true;
    this.botPolicy = options.botPolicy ?? null;
    const city = options.city;
    installTerrainProfile(city?.terrain);
    if (city) {
      this.layout = city.createLayout(this.seed);
      ({ generator: this.generator, field: this.field, craters: this.craters } = city.createVoxels(this.layout));
    } else {
      this.layout = createCityLayout(this.seed);
      this.generator = new StructureGenerator(this.layout);
      this.field = new VoxelField(this.generator);
      this.craters = new CraterField();
    }
    this.trafficEmitter = { tick: 0, emit: (event) => this.pushEvent(event) };
    this.movementEnvironment = {
      constrainStreet: city?.terrain.constrainStreet,
      islandContact: (x, y, z, height) => {
        const player = this.players[this.movingPlayer];
        const held = player && this.combat.heldBody(player);
        let deepest = null;
        for (const island of this.fracture.islands) {
          if (island.body === held) continue;
          const hit = islandContact(island, x, y, z, height, APEX_TUNING.halfWidth);
          if (hit && (!deepest || hit.depth > deepest.depth)) deepest = hit;
        }
        return deepest;
      },
      islandSupport: (x, y, z, drop) => {
        const player = this.players[this.movingPlayer];
        return islandSupport(this.fracture.islands, x, y, z, APEX_TUNING.halfWidth, drop, player && this.combat.heldBody(player));
      },
      isSolidVoxel: (ix, iy, iz) => this.field.isSolidVoxel(ix, iy, iz),
      groundHeightAt: (x, z) => this.craters.groundHeightAt(x, z),
      raycastAnchor: (origin, direction, maxDistance) => {
        const mover = this.players[this.movingPlayer];
        const hit = this.combat.raycastWorld(origin, direction, maxDistance, { players: false, water: false, ignoreBody: mover ? this.combat.heldBody(mover) : null });
        if (!hit || hit.type === 'water') return null;
        const follow = hit.type === 'body' && hit.collider ? this.combat.grappleFollow(hit.collider, hit.point, hit.normal) : null;
        if (hit.type === 'body' && !follow) return null;
        return { distance: hit.distance, point: hit.point, normal: hit.normal, follow };
      },
      isAnchorValid: (point) => this.field.isSolidAt(point[0], point[1], point[2]) || point[1] <= this.craters.groundHeightAt(point[0], point[2]) + 0.05,
    };
    this.buildPhysics();
    this.combat = new CombatSystem(this);
    this.match = new MatchDirector(this, this.mode);
    const roster = options.roster ?? defaultRoster(this.mode);
    roster.forEach((entry, index) => {
      this.players.push(this.createPlayer(index, entry));
      this.latch.push(this.emptyFrameLatch());
      if (entry.isBot) this.bots.set(index, new DuelBot(this, index, { tier: entry.botTier, policy: this.botPolicy }));
    });
    for (const player of this.players) this.placeAtSpawn(player);
    if (options.autoBegin) this.begin();
  }

  // ---------------------------------------------------------------- construction and reset
  private buildPhysics() {
    this.world = new R.World({ x: 0, y: -9.81, z: 0 });
    this.world.timestep = FIXED_STEP_SEC;
    // Speculative contacts start 5 cm out (a quarter voxel). With Rapier's 2 mm default, falling
    // stories meet at 0.2-0.5 m per tick, sink deep into each other and get flung back out.
    this.world.integrationParameters.normalizedPredictionDistance = CONTACT_PREDICTION_DISTANCE_M;
    this.eventQueue = new R.EventQueue(true);
    this.registry.clear();
    this.fracture = new FractureSystem(this.world, this.generator, this.field, this.craters, this.registry, this.seed);
    this.fracture.createStaticColliders();
    this.fracture.vehicleVelocity = (owner) => {
      if (owner.type === 'cybercab') return this.traffic.cabs.find((cab) => cab.id === owner.index)?.velocity ?? null;
      if (owner.type === 'cable_car') return this.traffic.cableCars[owner.index]?.velocity ?? null;
      return null;
    };
    this.ground = new GroundPhysics(this.world, this.registry, this.craters);
    this.ground.build();
    this.traffic = new TrafficSystem(this.world, this.registry, this.layout, this.seed);
    this.traffic.spawnInitial(this.mode === 'solo');
  }

  /** Restore the pristine city: voxels, craters, rails, islands, traffic. Used on rematch and reset. */
  resetMap() {
    this.telemetryCounters.debrisSpeedGuardBeforeReset += this.fracture.velocityClamps;
    this.eventQueue.free();
    this.world.free();
    this.field.reset();
    this.craters.reset();
    this.buildPhysics();
    this.combat.reset();
    this.contacts.clear();
    for (const player of this.players) {
      player.portals = [null, null];
      player.nextPortal = 0;
      player.sling = null;
      player.winchAnchor = null;
      player.c4Slots = this.emptyChargeSlots();
    }
    for (const bot of this.bots.values()) bot.reset();
    this.telemetryCounters.mapResets++;
    this.pushEvent({ kind: 'map_reset', tick: this.tick });
  }

  /** Solo Sandbox "Reset City": a pristine street and a fresh spawn. */
  resetCity() {
    if (this.mode !== 'solo') return false;
    this.resetMap();
    for (const player of this.players) this.respawnPlayer(player.index);
    return true;
  }

  /** Release WASM memory. The simulation cannot be used afterwards. */
  dispose() {
    this.eventQueue.free();
    this.world.free();
  }

  private emptyFrameLatch(): FrameLatch {
    return { buttons: this.emptyButtons(), selectSlot: null, wheelSteps: 0 };
  }

  private emptyButtons() {
    return Object.fromEntries(BUTTON_FIELDS.map((field) => [field, false])) as Record<ButtonField, boolean>;
  }

  private emptyChargeSlots() {
    return Array.from({ length: WEAPON_TUNING.breachCharge.slots }, () => ({ chargeId: -1, rechargeTicks: 0 }));
  }

  private createPlayer(index: number, entry: V4RosterEntry): V4PlayerRuntime {
    const spawn = this.spawnFor(index, entry.team, 0);
    const player: V4PlayerRuntime = {
      index,
      name: entry.name,
      team: entry.team,
      isBot: entry.isBot,
      mover: createApexMover(spawn.position, spawn.yaw),
      previousPosition: copyVec3(spawn.position),
      hp: KO_RULES.maxHp,
      shield: KO_RULES.maxShield,
      maxHp: KO_RULES.maxHp,
      maxShield: KO_RULES.maxShield,
      lastDamagedTick: -100000,
      alive: true,
      respawnTicks: 0,
      spawnProtectionTicks: 0,
      loadout: { ...DEFAULT_LOADOUT },
      pendingPicks: [],
      pickerOpen: false,
      activeSlot: 'primary',
      drawTicks: 0,
      triggerReady: true,
      cooldownTicks: { primary: 0, secondary: 0 },
      cooldownTotalTicks: { primary: 1, secondary: 1 },
      holstered: new Map(),
      ammo: {},
      reloadTicks: { primary: 0, secondary: 0 },
      cutter: { heatSec: 0, lockTicks: 0, contactSec: 0, lastCut: null, idle: false, rimBites: 0 },
      sling: null,
      slingDistanceM: WEAPON_TUNING.sling.defaultDistanceM,
      slingRecoverTicks: 0,
      portals: [null, null],
      nextPortal: 0,
      portalExpireTick: -1,
      portalBoostSpent: false,
      winchAnchor: null,
      c4Slots: this.emptyChargeSlots(),
      c4HoldTicks: 0,
      c4HoldSpent: false,
      c4DetonateIntent: false,
      lastDamager: -1,
      lastDamagerTick: -100000,
      portalFlingCredit: -1,
      portalFlingUntilTick: -1,
      lastPortalTick: -100000,
      portalYawCarry: null,
      pendingKo: null,
      held: this.emptyButtons(),
      lastInput: { ...NEUTRAL_INPUT },
      damageEvents: [],
      hitmarker: null,
      comboTarget: -1,
      comboTotal: 0,
      comboTick: -100000,
      koEvent: null,
      shotsFired: 0,
      shotsHit: 0,
      stats: { kos: 0, deaths: 0, damageDealt: 0, voxelsDestroyed: 0 },
    };
    for (const slot of SLOT_ORDER) this.refillSlot(player, slot);
    return player;
  }

  /** Full magazine and no pending cooldown for one slot. */
  private refillSlot(player: V4PlayerRuntime, slot: LoadoutSlot) {
    const clip = weaponEntry(player.loadout[slot]).clipSize;
    if (clip) player.ammo[slot] = { current: clip, max: clip };
    else delete player.ammo[slot];
    player.reloadTicks[slot] = 0;
    player.cooldownTicks[slot] = 0;
  }

  /** Re-equip the slots whose weapon changed from `previous`. */
  private reequip(player: V4PlayerRuntime, previous: PlayerLoadout) {
    const changed = SLOT_ORDER.filter((slot) => previous[slot] !== player.loadout[slot]);
    if (changed.length === 0) return;
    for (const slot of changed) this.refillSlot(player, slot);
    this.combat.releasePlayer(player.index, false);
    player.triggerReady = false;
  }

  private spawnFor(index: number, team: 0 | 1, rotation: number): SpawnPoint {
    if (this.mode === 'solo') return this.layout.soloSpawn;
    const spawns = this.layout.teamSpawns[team];
    let slot = 0;
    for (let other = 0; other < index; other++) if (this.players[other]?.team === team) slot++;
    return spawns[(slot + rotation) % spawns.length];
  }

  private placeAtSpawn(player: V4PlayerRuntime) {
    const spawn = this.spawnFor(player.index, player.team, player.stats.deaths);
    const position: Vec3 = [spawn.position[0], Math.max(spawn.position[1], this.craters.groundHeightAt(spawn.position[0], spawn.position[2])) + 0.02, spawn.position[2]];
    let feet = position;
    for (let attempt = 0; attempt < 40; attempt++) {
      if (!boxOverlapsSolid(this.movementEnvironment, feet[0] - APEX_TUNING.halfWidth, feet[1], feet[2] - APEX_TUNING.halfWidth, feet[0] + APEX_TUNING.halfWidth, feet[1] + APEX_TUNING.standHeight, feet[2] + APEX_TUNING.halfWidth)) break;
      feet = [feet[0], feet[1] + 0.2, feet[2]];
    }
    player.mover = createApexMover(feet, spawn.yaw);
    player.previousPosition = copyVec3(feet);
    this.teleported.add(player.index);
  }

  /** MatchHost: full heal at the team spawn, last kit kept. */
  respawnPlayer(index: number) {
    const player = this.players[index];
    this.combat.releasePlayer(index, false);
    player.holstered.clear();
    player.alive = true;
    player.hp = player.maxHp;
    player.shield = player.maxShield;
    player.respawnTicks = 0;
    player.spawnProtectionTicks = ticksFor(KO_RULES.spawnProtectionSec);
    player.pendingKo = null;
    player.pickerOpen = this.mode === 'solo';
    player.lastDamager = -1;
    player.portalFlingCredit = -1;
    player.portalFlingUntilTick = -1;
    player.portalBoostSpent = false;
    player.activeSlot = 'primary';
    player.drawTicks = 0;
    player.cutter = { heatSec: 0, lockTicks: 0, contactSec: 0, lastCut: null, idle: false, rimBites: 0 };
    player.slingRecoverTicks = 0;
    for (const slot of SLOT_ORDER) this.refillSlot(player, slot);
    this.placeAtSpawn(player);
  }

  // ---------------------------------------------------------------- public controls
  /** Start overlay click. */
  begin() {
    this.match.begin();
  }

  /** One click in the two-weapon picker. Without a slot, the first click fills primary, the second secondary. */
  pickLoadout(playerIndex: number, weapon: V4WeaponId, slot?: LoadoutSlot) {
    const player = this.players[playerIndex];
    const previous = { ...player.loadout };
    if (!this.match.pick(player, weapon, slot)) return false;
    this.reequip(player, previous);
    return true;
  }

  /** Test and tooling hook: equip two different weapons at once. */
  setLoadout(playerIndex: number, loadout: PlayerLoadout) {
    if (loadout.primary === loadout.secondary) return false;
    const player = this.players[playerIndex];
    if (this.mode === 'solo') {
      for (const slot of SLOT_ORDER) player.holstered.set(player.loadout[slot], {
        ammo: player.ammo[slot], cooldown: player.cooldownTicks[slot],
        total: player.cooldownTotalTicks[slot], reload: player.reloadTicks[slot],
      });
    }
    player.loadout = { ...loadout };
    player.pendingPicks = [];
    this.combat.releasePlayer(playerIndex, false);
    for (const slot of SLOT_ORDER) {
      const saved = player.holstered.get(loadout[slot]);
      if (!saved) this.refillSlot(player, slot);
      else {
        player.holstered.delete(loadout[slot]);
        if (saved.ammo) player.ammo[slot] = saved.ammo;
        else delete player.ammo[slot];
        player.cooldownTicks[slot] = saved.cooldown;
        player.cooldownTotalTicks[slot] = saved.total;
        player.reloadTicks[slot] = saved.reload;
      }
    }
    return true;
  }

  requestRematch(playerIndex: number) {
    return this.match.requestRematch(playerIndex);
  }

  /** Test and tooling hook: teleport a player. */
  placePlayer(playerIndex: number, position: Vec3, yaw: number, velocity: Vec3 = [0, 0, 0], pitch = 0) {
    const player = this.players[playerIndex];
    player.mover = createApexMover(position, yaw);
    player.mover.velocity = copyVec3(velocity);
    player.mover.pitch = pitch;
    player.mover.grounded = false;
    player.mover.state = 'airborne';
    player.previousPosition = copyVec3(position);
    player.portalYawCarry = null;
    this.teleported.add(playerIndex);
  }

  // ---------------------------------------------------------------- CombatHost
  emitCombat(event: CombatEvent) {
    this.pushEvent(event);
  }

  private pushEvent(event: V4SimEvent) {
    if (this.events.length >= MAX_EVENTS) {
      this.events.shift();
      this.droppedEvents++;
    }
    this.events.push(event);
    // Bots hear shots, blasts and hits as they happen (perception, not omniscience).
    if (this.botsEnabled) for (const bot of this.bots.values()) bot.observe(event);
  }

  /**
   * Hand a seat to a bot of `tier`, or back to a human with null (online backfill and seat
   * takeover). The player keeps its body, score and stats.
   */
  setSeatBot(index: number, tier: BotTierId | null) {
    const player = this.players[index];
    if (!player) return;
    if (tier === null) {
      this.bots.delete(index);
      player.isBot = false;
      return;
    }
    const existing = this.bots.get(index);
    if (existing) existing.setTier(tier);
    else this.bots.set(index, new DuelBot(this, index, { tier, policy: this.botPolicy }));
    player.isBot = true;
  }

  drainEvents(): V4SimEvent[] {
    const fracture = this.fracture.drainEvents();
    // Fracture events are buffered per system; merge them in tick order.
    const all = [...this.events.splice(0, this.events.length), ...fracture];
    all.sort((a, b) => a.tick - b.tick);
    return all;
  }

  markGroundDirty(x: number, z: number, radius: number) {
    this.ground.markDirty(x, z, radius);
  }

  groundHeightAt(x: number, z: number) {
    return this.craters.groundHeightAt(x, z);
  }

  isEnemy(a: number, b: number) {
    if (a === b || a < 0 || b < 0) return false;
    if (this.mode === 'solo') return false;
    return this.players[a].team !== this.players[b].team;
  }

  creditPlayer(victim: number, attacker: number) {
    if (!this.isEnemy(victim, attacker)) return;
    const player = this.players[victim];
    player.lastDamager = attacker;
    player.lastDamagerTick = this.tick;
  }

  damagePlayer(victimIndex: number, amount: number, attackerIndex: number, cause: KoCause, source: Vec3, options: DamageOptions & { impactSpeedMps?: number } = {}) {
    const victim = this.players[victimIndex];
    if (!victim.alive || amount <= 0 || victim.pendingKo) return;
    const self = attackerIndex === victimIndex;
    if (attackerIndex >= 0 && !self && !this.isEnemy(attackerIndex, victimIndex)) return;
    if (victim.spawnProtectionTicks > 0 && !self) return;
    if (this.mode !== 'solo' && this.match.phase !== 'live') return;
    const shieldBefore = victim.shield;
    const dealt = Math.min(amount, victim.hp + victim.shield);
    const absorbed = Math.min(victim.shield, dealt);
    victim.shield -= absorbed;
    victim.hp = Math.max(0, victim.hp - (dealt - absorbed));
    victim.lastDamagedTick = this.tick;
    const shieldBroken = shieldBefore > 0 && victim.shield <= 0;
    const killed = victim.hp <= 0;
    const hit: HitmarkerKind = killed ? 'ko' : options.airshot ? 'airshot' : shieldBroken ? 'shield_break' : options.critical ? 'head' : 'body';
    const kind = killed ? 'ko' : shieldBroken ? 'shield_break' : options.structural ? 'structural' : 'hit';
    if (attackerIndex >= 0 && !self) {
      this.creditPlayer(victimIndex, attackerIndex);
      const attacker = this.players[attackerIndex];
      attacker.stats.damageDealt += dealt;
      if (cause === 'ELIMINATION' || cause === 'AIRSHOT') attacker.shotsHit++;
      if (attacker.comboTarget !== victimIndex || this.tick - attacker.comboTick > ticksFor(1.5)) attacker.comboTotal = 0;
      attacker.comboTarget = victimIndex;
      attacker.comboTotal += dealt;
      attacker.comboTick = this.tick;
      this.pushDamage(attacker, { amount: dealt, cumulative: attacker.comboTotal, kind, critical: options.critical ?? false, worldPos: bodyCenter(victim.mover) });
      this.pushHitmarker(attacker, hit);
    }
    const toSource = subtractVec3(source, victim.mover.position);
    const incoming = Math.hypot(toSource[0], toSource[2]) > 1e-3 ? angleDifference(victim.mover.yaw, Math.atan2(-toSource[0], -toSource[2])) : 0;
    this.pushDamage(victim, { amount: dealt, cumulative: dealt, kind, critical: options.critical ?? false, incomingAngleRad: incoming });
    this.pushEvent({ kind: 'damage', victim: victimIndex, attacker: attackerIndex, amount: dealt, cause, hit, shieldBroken, tick: this.tick });
    if (killed) this.queueKo(victim, cause, attackerIndex, options.impactSpeedMps ?? 0);
  }

  private pushDamage(
    player: V4PlayerRuntime,
    event: { amount: number; cumulative: number; kind: 'hit' | 'structural' | 'shield_break' | 'ko'; critical: boolean; worldPos?: Vec3; incomingAngleRad?: number }
  ) {
    player.damageEvents.push({ id: this.nextDamageId++, ...event, tick: this.tick, timestampMs: Math.round((this.tick * 1000) / TICKS_PER_SECOND) });
    while (player.damageEvents.length > 16) player.damageEvents.shift();
  }

  /** Keep the strongest hit of the last few ticks. */
  private pushHitmarker(player: V4PlayerRuntime, kind: HitmarkerKind) {
    const current = player.hitmarker;
    if (!current || this.tick - current.tick > HITMARKER_TICKS || HITMARKER_ORDER.indexOf(kind) >= HITMARKER_ORDER.indexOf(current.kind)) player.hitmarker = { kind, tick: this.tick };
  }

  /** Decide who scores a physics KO: portal owner, then the body's thrower, then the last hitter. */
  private resolveKiller(victim: V4PlayerRuntime, bodyCredit: number, bodyCreditUntil: number) {
    if (victim.portalFlingCredit >= 0 && victim.portalFlingUntilTick >= this.tick) return victim.portalFlingCredit;
    if (bodyCredit >= 0 && bodyCreditUntil >= this.tick && this.isEnemy(bodyCredit, victim.index)) return bodyCredit;
    if (victim.lastDamager >= 0 && this.tick - victim.lastDamagerTick <= ticksFor(MATCH_RULES.creditWindowSec)) return victim.lastDamager;
    return -1;
  }

  private queueKo(victim: V4PlayerRuntime, cause: KoCause, killer: number, impactSpeedMps: number) {
    if (victim.pendingKo || !victim.alive) return;
    victim.pendingKo = { cause, killer, impactSpeedMps };
  }

  /** An instant KO from the world: goes through any shield. */
  private physicsKo(victim: V4PlayerRuntime, cause: KoCause, impactSpeedMps = 0, bodyCredit = -1, bodyCreditUntil = -1) {
    if (victim.pendingKo || !victim.alive) return;
    const killer = this.resolveKiller(victim, bodyCredit, bodyCreditUntil);
    victim.hp = 0;
    victim.shield = 0;
    if (killer >= 0) this.pushHitmarker(this.players[killer], 'ko');
    this.queueKo(victim, cause, killer, impactSpeedMps);
  }

  private resolveKos() {
    let any = false;
    for (const victim of this.players) {
      const pending = victim.pendingKo;
      if (!pending) continue;
      any = true;
      victim.pendingKo = null;
      victim.alive = false;
      victim.hp = 0;
      victim.stats.deaths++;
      this.combat.releasePlayer(victim.index, false);
      this.combat.removeChargesOf(victim.index);
      const killer = pending.killer >= 0 && pending.killer !== victim.index ? this.players[pending.killer] : null;
      if (killer) {
        killer.stats.kos++;
        this.pushDamage(killer, { amount: 0, cumulative: killer.comboTotal, kind: 'ko', critical: false, worldPos: bodyCenter(victim.mover) });
      }
      this.telemetryCounters.kosByCause[pending.cause]++;
      const koEvent: V4KoEvent = {
        id: this.nextKoId++,
        tick: this.tick,
        cause: pending.cause,
        killerIndex: killer ? killer.index : -1,
        victimIndex: victim.index,
        killer: killer ? killer.name : 'San Francisco',
        victim: victim.name,
        impactSpeedMps: pending.impactSpeedMps,
      };
      for (const player of this.players) player.koEvent = koEvent;
      this.pushEvent({ kind: 'ko', victim: victim.index, killer: koEvent.killerIndex, cause: pending.cause, position: copyVec3(victim.mover.position), impactSpeedMps: pending.impactSpeedMps, tick: this.tick });
      this.match.onKo(victim, killer, pending.cause);
    }
    // Every KO of this tick is scored before a winner is decided.
    if (any) this.match.settleScores();
  }

  // ---------------------------------------------------------------- stepping
  /**
   * Advance by a render frame. `inputs` is either this frame's held input per player (button taps,
   * slot keys and wheel steps between ticks are latched) or a provider returning the recorded input
   * for a given tick.
   */
  advance(frameSec: number, inputs: readonly (V4PlayerInput | undefined)[] | V4InputProvider) {
    const provider = typeof inputs === 'function' ? inputs : null;
    if (!provider) {
      const frame = inputs as readonly (V4PlayerInput | undefined)[];
      this.lastFrameInputs = [...frame];
      frame.forEach((input, index) => {
        const latch = this.latch[index];
        if (!input || !latch) return;
        for (const field of BUTTON_FIELDS) if (input[field]) latch.buttons[field] = true;
        if (input.selectSlot) latch.selectSlot = input.selectSlot;
        latch.wheelSteps += input.wheelSteps;
      });
    }
    this.accumulator += Math.max(0, frameSec);
    let stepped = 0;
    while (this.accumulator >= FIXED_STEP_SEC - 1e-9 && stepped < MAX_TICKS_PER_ADVANCE) {
      this.accumulator -= FIXED_STEP_SEC;
      if (provider) this.step(provider(this.tick + 1));
      else {
        const latched = this.lastFrameInputs.map((input, index) => {
          if (!input) return input;
          const latch = this.latch[index];
          const merged = { ...input, selectSlot: latch.selectSlot, wheelSteps: latch.wheelSteps };
          for (const field of BUTTON_FIELDS) merged[field] = input[field] || latch.buttons[field];
          return merged;
        });
        for (let index = 0; index < this.latch.length; index++) this.latch[index] = this.emptyFrameLatch();
        this.step(latched);
      }
      stepped++;
    }
    if (stepped === MAX_TICKS_PER_ADVANCE) this.accumulator = Math.min(this.accumulator, FIXED_STEP_SEC);
    if (this.accumulator < 0) this.accumulator = 0;
    return { ticks: stepped, alpha: clamp(this.accumulator / FIXED_STEP_SEC, 0, 1) };
  }

  /** One fixed 60 Hz tick. */
  step(inputs: readonly (V4PlayerInput | undefined)[] = []) {
    this.tick++;
    const tick = this.tick;
    this.trafficEmitter.tick = tick;
    this.fracture.beginStep(tick);
    this.traffic.beginStep();
    this.match.update();

    for (const player of this.players) {
      player.previousPosition = copyVec3(player.mover.position);
      if (!player.alive) {
        if (player.respawnTicks > 0 && --player.respawnTicks === 0) this.respawnPlayer(player.index);
        continue;
      }
      if (player.spawnProtectionTicks > 0) player.spawnProtectionTicks--;
    }

    // Bots read the world as it stood at the start of the tick.
    const resolved = this.players.map((player) => {
      const bot = this.botsEnabled ? this.bots.get(player.index) : undefined;
      return bot ? bot.think() : inputs[player.index] ?? NEUTRAL_INPUT;
    });

    // Everyone moves before anyone shoots, so no player's index changes what a hit does this tick.
    const actions: { pressed: Record<string, boolean>; active: boolean }[] = [];
    for (const player of this.players) {
      const raw = resolved[player.index];
      const pressed: Record<string, boolean> = {};
      for (const field of BUTTON_FIELDS) {
        pressed[field] = raw[field] && !player.held[field];
        player.held[field] = raw[field];
      }
      player.lastInput = raw;
      if (pressed.switchLoadout) this.match.openQuickSwap(player);
      if (pressed.resetCity && this.mode === 'solo') this.cityResetRequested = true;
      const active = this.match.allowsAction(player);
      if (player.alive) {
        const movement: MovementInput = {
          moveForward: active ? clamp(raw.moveForward, -1, 1) : 0,
          moveRight: active ? clamp(raw.moveRight, -1, 1) : 0,
          yaw: raw.yaw,
          pitch: clamp(raw.pitch, -1.5, 1.5),
          jumpHeld: active && raw.jump,
          jumpPressed: active && pressed.jump,
          crouchHeld: active && raw.crouch,
          crouchPressed: active && pressed.crouch,
          sprintHeld: active && raw.sprint,
          grappleHeld: active && raw.grapple,
          grapplePressed: active && pressed.grapple,
        };
        if (this.combat.traversePlayerPortal(player)) this.teleported.add(player.index);
        movement.yaw = this.combat.movementYaw(player, raw.yaw);
        this.movingPlayer = player.index;
        stepApexMovement(player.mover, movement, this.movementEnvironment, FIXED_STEP_SEC);
        this.movingPlayer = -1;
        this.reportMovement(player);
      }
      actions.push({ pressed, active });
    }
    // Runs while down too, so C4 recharge timers keep counting.
    for (const player of this.players) this.combat.updatePlayer(player, resolved[player.index], actions[player.index].pressed, actions[player.index].active);

    this.combat.stepBeforePhysics();
    this.traffic.drive({
      tick,
      craterDepthAt: (x, z) => this.craters.depthAt(x, z),
      groundHeightAt: (x, z) => this.craters.groundHeightAt(x, z),
      isVoxelSolidAt: (x, y, z) => this.field.isSolidAt(x, y, z),
      isRailSegmentBroken: (railIndex, segmentIndex) => this.fracture.isRailSegmentBroken(railIndex, segmentIndex),
      railInstigator: (railIndex, segmentIndex) => this.fracture.railInstigator(railIndex, segmentIndex),
      playerPositions: this.players.filter((player) => player.alive).map((player) => player.mover.position),
      emit: (event) => this.pushEvent(event),
    });
    this.fracture.capturePreStepVelocities();
    this.world.step(this.eventQueue);
    this.eventQueue.drainContactForceEvents((event) => {
      const direction = event.maxForceDirection();
      this.fracture.onContactForce(event.collider1(), event.collider2(), event.totalForceMagnitude(), [direction.x, direction.y, direction.z]);
    });
    this.telemetryCounters.nanOrInf += this.fracture.endStep();
    this.telemetryCounters.nanOrInf += this.traffic.readPoses();
    this.traffic.crashIntoDebris(this.trafficEmitter);
    this.combat.stepAfterPhysics();
    this.physicsKoChecks();
    this.regenerate();
    this.resolveKos();
    this.ground.flush();
    this.integrityChecks();
    if (this.cityResetRequested) {
      this.cityResetRequested = false;
      this.resetCity();
    }
  }

  private reportMovement(player: V4PlayerRuntime) {
    const report = player.mover.report;
    const speed = horizontalSpeed(player.mover);
    const emit = (action: Extract<CombatEvent, { kind: 'movement' }>['action']) => this.pushEvent({ kind: 'movement', player: player.index, action, speed, tick: this.tick });
    if (report.jumped) {
      emit('jump');
      // A deliberate jump earns the portal exit boost back.
      player.portalBoostSpent = false;
    }
    if (report.slideStarted) emit('slide');
    if (report.slideHop) emit('slide_hop');
    if (report.wallrunStarted) emit('wallrun');
    if (report.wallKicked) emit('wall_kick');
    if (report.wallJumped) emit('wall_jump');
    if (report.mantleStarted) emit('mantle');
    if (report.superglided) emit('superglide');
    if (report.lurched) emit('lurch');
    if (report.grappleLatched) emit('grapple_latch');
    if (report.grappleReleased || report.grappleBroke) emit('grapple_release');
    if (report.landedSpeed > 6) emit('land');
    if (report.unstuck) this.telemetryCounters.unstuck++;
    // Wall slams after a launch. Landing never hurts.
    for (const impact of report.impacts) {
      if (!impact.launched || impact.normal[1] > 0.7 || !player.alive || player.pendingKo) continue;
      if (impact.speed >= KO_RULES.slamInstantSpeed) {
        this.physicsKo(player, 'WALL_SLAM', impact.speed);
        break;
      }
      if (impact.speed >= KO_RULES.slamChipSpeed && !player.mover.slamChipUsed) {
        player.mover.slamChipUsed = true;
        this.damagePlayer(player.index, KO_RULES.slamChipDamage, this.resolveKiller(player, -1, -1), 'WALL_SLAM', addScaledVec3(player.mover.position, impact.normal, -1), {
          structural: true,
          impactSpeedMps: impact.speed,
        });
      }
    }
  }

  private crushVolumes(): CrushVolume[] {
    const volumes: CrushVolume[] = [];
    for (const island of this.fracture.islands) {
      const key = thrownKey('island', island.islandId);
      // This tick's analytically timed deck impact already resolved its victims.
      if (island.cargo && island.createdTick === this.tick) continue;
      if (island.settled || (island.desc.massKg < KO_RULES.crushMinMassKg && !this.combat.thrown.has(key))) continue;
      const half: Vec3 = [(island.desc.dims[0] * 0.2) / 2, (island.desc.dims[1] * 0.2) / 2, (island.desc.dims[2] * 0.2) / 2];
      const credited = island.creditPlayer >= 0 && island.creditUntilTick >= this.tick;
      volumes.push({
        kind: 'island',
        id: island.islandId,
        center: island.position,
        previousCenter: island.previousPosition,
        rotation: island.rotation,
        half,
        velocity: island.linearVelocity,
        mass: island.desc.massKg,
        spanM: Math.max(half[0], half[1], half[2]) * 2,
        derailed: false,
        creditPlayer: credited ? island.creditPlayer : island.instigator,
        creditUntilTick: credited ? island.creditUntilTick : island.instigatorUntilTick,
      });
    }
    const cabHalfHeight = (CYBERCAB_DIMENSIONS.heightM - CYBERCAB_DIMENSIONS.groundClearanceM) / 2;
    const cabLift: Vec3 = [0, CYBERCAB_DIMENSIONS.groundClearanceM + cabHalfHeight, 0];
    for (const cab of this.traffic.cabs) {
      volumes.push({
        kind: 'cybercab',
        id: cab.id,
        center: addScaledVec3(cab.position, rotateVec3(cab.rotation, cabLift), 1),
        previousCenter: addScaledVec3(cab.previousPosition, rotateVec3(cab.previousRotation, cabLift), 1),
        rotation: cab.rotation,
        half: [CYBERCAB_DIMENSIONS.widthM / 2, cabHalfHeight, CYBERCAB_DIMENSIONS.lengthM / 2],
        velocity: cab.velocity,
        mass: CYBERCAB_DIMENSIONS.massKg,
        spanM: CYBERCAB_DIMENSIONS.lengthM,
        derailed: false,
        creditPlayer: cab.creditPlayer,
        creditUntilTick: cab.creditUntilTick,
      });
    }
    const carHalfHeight = CABLE_CAR_DIMENSIONS.heightM / 2;
    const carLift: Vec3 = [0, 0.18 + carHalfHeight, 0];
    for (const car of this.traffic.cableCars) {
      volumes.push({
        kind: 'cable_car',
        id: car.index,
        center: addScaledVec3(car.position, rotateVec3(car.rotation, carLift), 1),
        previousCenter: addScaledVec3(car.previousPosition, rotateVec3(car.previousRotation, carLift), 1),
        rotation: car.rotation,
        half: [CABLE_CAR_DIMENSIONS.widthM / 2, carHalfHeight, CABLE_CAR_DIMENSIONS.lengthM / 2],
        velocity: car.velocity,
        mass: CABLE_CAR_DIMENSIONS.massKg,
        spanM: CABLE_CAR_DIMENSIONS.lengthM,
        derailed: car.mode === 'derailed',
        creditPlayer: car.creditPlayer,
        creditUntilTick: car.creditUntilTick,
      });
    }
    return volumes;
  }

  /** Deepest overlap between a player and a body, as a push direction and distance. */
  private contactWith(player: V4PlayerRuntime, volume: CrushVolume) {
    const mover = player.mover;
    const radius = APEX_TUNING.halfWidth + 0.05;
    const height = bodyHeight(mover);
    if (volume.kind === 'island') {
      const island = this.fracture.islandById.get(volume.id);
      return island ? islandContact(island, ...mover.position, height, radius) : null;
    }
    const reach = Math.max(volume.half[0], volume.half[1], volume.half[2]) * 1.8 + height;
    const dx = volume.center[0] - mover.position[0],
      dy = volume.center[1] - mover.position[1],
      dz = volume.center[2] - mover.position[2];
    if (dx * dx + dy * dy + dz * dz > reach * reach) return null;
    const inverse: Quat = [-volume.rotation[0], -volume.rotation[1], -volume.rotation[2], volume.rotation[3]];
    let depth = 0;
    let normal: Vec3 = [0, 1, 0];
    for (const offsetY of [radius, height / 2, height - radius]) {
      const local = rotateVec3(inverse, subtractVec3([mover.position[0], mover.position[1] + offsetY, mover.position[2]], volume.center));
      const closest: Vec3 = [clamp(local[0], -volume.half[0], volume.half[0]), clamp(local[1], -volume.half[1], volume.half[1]), clamp(local[2], -volume.half[2], volume.half[2])];
      const offset = subtractVec3(local, closest);
      const distance = lengthVec3(offset);
      let penetration: number;
      let normalLocal: Vec3;
      if (distance > 1e-6) {
        if (distance >= radius) continue;
        penetration = radius - distance;
        normalLocal = scaleVec3(offset, 1 / distance);
      } else {
        // Sample inside the box: leave through the nearest face.
        const gaps = [volume.half[0] - Math.abs(local[0]), volume.half[1] - Math.abs(local[1]), volume.half[2] - Math.abs(local[2])];
        const axis = gaps[0] <= gaps[1] && gaps[0] <= gaps[2] ? 0 : gaps[1] <= gaps[2] ? 1 : 2;
        normalLocal = [0, 0, 0];
        normalLocal[axis] = local[axis] >= 0 ? 1 : -1;
        penetration = gaps[axis] + radius;
      }
      if (penetration > depth) {
        depth = penetration;
        normal = normalizeVec3(rotateVec3(volume.rotation, normalLocal));
      }
    }
    return depth > 0 ? { depth, normal } : null;
  }

  /** No room to be shoved: something solid (or the street under a falling slab) is behind. */
  private isPinned(player: V4PlayerRuntime, normal: Vec3) {
    const mover = player.mover;
    if (normal[1] < -0.6) return mover.grounded;
    const length = Math.hypot(normal[0], normal[2]);
    if (length < 0.3) return false;
    const x = mover.position[0] + (normal[0] / length) * 0.6,
      z = mover.position[2] + (normal[2] / length) * 0.6;
    const y = mover.position[1];
    if (this.craters.groundHeightAt(x, z) - y > APEX_TUNING.stepHeight + 0.1) return true;
    const half = APEX_TUNING.halfWidth;
    return boxOverlapsSolid(this.movementEnvironment, x - half, y + APEX_TUNING.stepHeight, z - half, x + half, y + bodyHeight(mover), z + half);
  }

  /** A Gravity Sling projectile meeting a player: swept, so a fast prop cannot skip past. */
  private thrownHit(player: V4PlayerRuntime, volume: CrushVolume) {
    const prop = this.combat.thrown.get(thrownKey(volume.kind, volume.id));
    if (!prop || !this.isEnemy(prop.owner, player.index) || prop.hit.has(player.index)) return false;
    const mover = player.mover;
    const speed = lengthVec3(volume.velocity);
    const toPlayer = normalizeVec3(subtractVec3(bodyCenter(mover), volume.previousCenter));
    if (dotVec3(volume.velocity, toPlayer) < WEAPON_TUNING.sling.cleanHitSpeed) return false;
    const radius = clamp(Math.min(volume.half[0], volume.half[2]), 0.2, 1);
    const min: Vec3 = [mover.position[0] - APEX_TUNING.halfWidth - radius, mover.position[1] - radius, mover.position[2] - APEX_TUNING.halfWidth - radius];
    const max: Vec3 = [mover.position[0] + APEX_TUNING.halfWidth + radius, mover.position[1] + bodyHeight(mover) + radius, mover.position[2] + APEX_TUNING.halfWidth + radius];
    const travel = subtractVec3(volume.center, volume.previousCenter);
    const length = lengthVec3(travel);
    const swept = length > 1e-6 && rayIntersectsBox(volume.previousCenter, scaleVec3(travel, 1 / length), min, max, length) >= 0;
    if (!swept && !this.contactWith(player, volume)) return false;
    prop.hit.add(player.index);
    const cause: KoCause = prop.propClass === 'cybercab' ? 'CYBERCAB_CRUSH' : prop.propClass === 'slab' ? 'FACADE_CRUSH' : 'ELIMINATION';
    const flat = normalizeVec3([volume.velocity[0], 0, volume.velocity[2]]);
    applyKnockback(mover, scaleVec3(normalizeVec3([flat[0], 0.35, flat[2]]), KO_RULES.crushLaunchSpeed));
    this.creditPlayer(player.index, prop.owner);
    this.damagePlayer(player.index, WEAPON_TUNING.sling.classes[prop.propClass].damage, prop.owner, cause, volume.previousCenter, { impactSpeedMps: speed });
    return true;
  }

  /** Crushes, push-out from moving bodies, bay dunks and out-of-world falls. */
  private physicsKoChecks() {
    const volumes = this.crushVolumes();
    // Props still in a sling only shove others, and never their carrier; swinging one is not a weapon.
    const carried = new Map<string, number>();
    for (const player of this.players) {
      const target = player.sling?.target;
      if (!target || player.sling!.liftTicks > 0) continue;
      if (target.type === 'island') carried.set(thrownKey('island', target.islandId), player.index);
      else if (target.type === 'cybercab') carried.set(thrownKey('cybercab', target.cabId), player.index);
    }
    for (const player of this.players) {
      if (!player.alive || player.pendingKo) continue;
      const mover = player.mover;
      for (const volume of volumes) {
        const propKey = thrownKey(volume.kind, volume.id);
        if (carried.get(propKey) === player.index) continue;
        // The thrower is not shoved by their own prop as it leaves the sling.
        if (this.combat.thrown.get(propKey)?.owner === player.index) continue;
        if (this.thrownHit(player, volume)) continue;
        const contact = this.contactWith(player, volume);
        if (!contact) continue;
        const { depth, normal } = contact;
        const closing = dotVec3(volume.velocity, normal);
        const harmless = carried.has(propKey) || this.combat.thrown.has(propKey);
        const key = `${player.index}:${volume.kind}:${volume.id}`;
        const previous = this.contacts.get(key);
        const fresh = !previous || this.tick - previous.tick > ticksFor(KO_RULES.crushRepeatSec);
        const pressing = volume.mass >= KO_RULES.pinMinMassKg && normal[1] < -0.5 && depth > 0.2 && mover.grounded;
        const pressTicks = pressing ? (previous && this.tick - previous.tick === 1 ? previous.pressTicks : 0) + 1 : 0;
        this.contacts.set(key, { tick: this.tick, pressTicks });
        const large = volume.kind !== 'island' || volume.spanM >= KO_RULES.crushMinSpanM;
        const cause: KoCause = volume.kind === 'island' ? 'FACADE_CRUSH' : volume.kind === 'cybercab' ? 'CYBERCAB_CRUSH' : 'CABLE_CAR';
        if (!harmless && volume.derailed && closing >= KO_RULES.cableCarKoSpeed) {
          this.physicsKo(player, 'CABLE_CAR', closing, volume.creditPlayer, volume.creditUntilTick);
          break;
        }
        if (!harmless && pressTicks >= ticksFor(KO_RULES.pinHeldSec)) {
          this.physicsKo(player, cause, Math.max(0, closing), volume.creditPlayer, volume.creditUntilTick);
          break;
        }
        if (!harmless && large && closing >= KO_RULES.crushSpeed && fresh) {
          if (this.isPinned(player, normal)) {
            this.physicsKo(player, cause, closing, volume.creditPlayer, volume.creditUntilTick);
            break;
          }
          const away = Math.hypot(normal[0], normal[2]) > 0.3 ? normal : volume.velocity;
          const flat = normalizeVec3([away[0], 0, away[2]]);
          applyKnockback(mover, scaleVec3(normalizeVec3([flat[0], 0.35, flat[2]]), KO_RULES.crushLaunchSpeed));
          this.damagePlayer(player.index, KO_RULES.crushDamage, this.resolveKiller(player, volume.creditPlayer, volume.creditUntilTick), cause, volume.center, { structural: true, impactSpeedMps: closing });
        }
        // Step out of the body and match its motion along the contact normal.
        this.shoveOutOfBody(mover, scaleVec3(normal, Math.min(depth, 0.5)));
        const into = dotVec3(subtractVec3(mover.velocity, volume.velocity), normal);
        if (into < 0) mover.velocity = addScaledVec3(mover.velocity, normal, -into);
      }
      if (player.pendingKo) continue;
      this.movementEnvironment.constrainStreet?.(mover.position, mover.velocity, APEX_TUNING.halfWidth);
      const feet = mover.position;
      // In the bay once the hips are under the surface.
      if (isBayWater(feet[0], feet[2]) && feet[1] + bodyHeight(mover) / 2 < BAY_WATER_SURFACE_Y) {
        this.physicsKo(player, 'BAY_DUNK');
        continue;
      }
      if (feet[1] < SF_WORLD_BOUNDS.minY || Math.abs(feet[0]) > SF_WORLD_BOUNDS.maxX + 4 || feet[2] < SF_WORLD_BOUNDS.minZ - 4 || feet[2] > SF_WORLD_BOUNDS.maxZ + 4)
        this.physicsKo(player, isBayWater(feet[0], feet[2]) ? 'BAY_DUNK' : 'ELIMINATION');
    }
    if (this.contacts.size > 64) for (const [key, contact] of this.contacts) if (this.tick - contact.tick > ticksFor(KO_RULES.crushRepeatSec)) this.contacts.delete(key);
  }

  /**
   * Move a player out of a physics body by `offset`, never into a voxel wall: the whole offset when
   * the body clears, else each axis that does. A wreck pressed against a player at a wall pins them
   * there instead of pushing them into the masonry. A player already inside solid takes the whole
   * offset, as the movement step's own unstick handles the rest.
   */
  private shoveOutOfBody(mover: V4PlayerRuntime['mover'], offset: Vec3) {
    const height = bodyHeight(mover);
    const half = APEX_TUNING.halfWidth;
    const clear = (p: Vec3) => !boxOverlapsSolid(this.movementEnvironment, p[0] - half, p[1], p[2] - half, p[0] + half, p[1] + height, p[2] + half);
    const whole = addScaledVec3(mover.position, offset, 1);
    if (clear(whole) || !clear(mover.position)) {
      mover.position = whole;
      return;
    }
    for (const axis of [1, 0, 2]) {
      const moved = copyVec3(mover.position);
      moved[axis] += offset[axis];
      if (clear(moved)) mover.position = moved;
    }
  }

  private regenerate() {
    const delay = ticksFor(KO_RULES.shieldRegenDelaySec);
    for (const player of this.players) {
      if (!player.alive || player.pendingKo) continue;
      if (this.tick - player.lastDamagedTick >= delay && player.shield < player.maxShield) player.shield = Math.min(player.maxShield, player.shield + KO_RULES.shieldRegenPerSec * FIXED_STEP_SEC);
    }
  }

  /** NaN/Inf, underworld and tunneling detectors. Recovers the player so a bug never softlocks a match. */
  private integrityChecks() {
    for (const player of this.players) {
      if (!player.alive) continue;
      const mover = player.mover;
      if (!isFiniteVec3(mover.position) || !isFiniteVec3(mover.velocity)) {
        this.telemetryCounters.nanOrInf++;
        this.placeAtSpawn(player);
        continue;
      }
      const eye = eyePosition(mover);
      const ground = this.craters.groundHeightAt(eye[0], eye[2]);
      if (!isBayWater(eye[0], eye[2]) && eye[1] < ground - 0.05) {
        this.telemetryCounters.underworld++;
        mover.position[1] = ground + 0.02;
        mover.velocity[1] = Math.max(0, mover.velocity[1]);
      }
      if (this.teleported.has(player.index)) continue;
      const moved = lengthVec3(subtractVec3(mover.position, player.previousPosition));
      const allowed = APEX_TUNING.maxSpeed * FIXED_STEP_SEC * 1.2 + 0.7;
      const height = bodyHeight(mover);
      const embedded = boxOverlapsSolid(this.movementEnvironment, mover.position[0] - APEX_TUNING.halfWidth + 0.02, mover.position[1] + 0.02, mover.position[2] - APEX_TUNING.halfWidth + 0.02, mover.position[0] + APEX_TUNING.halfWidth - 0.02, mover.position[1] + height - 0.02, mover.position[2] + APEX_TUNING.halfWidth - 0.02);
      if (moved > allowed || embedded) this.telemetryCounters.tunneling++;
    }
    this.teleported.clear();
  }

  // ---------------------------------------------------------------- output
  get weatherPhase() {
    return this.match.weatherPhase();
  }

  private collapseWarnings() {
    return this.fracture.collapseWarnings().map((warning) => ({ id: warning.memberId, position: copyVec3(warning.position), secondsLeft: Math.max(0, (warning.dropTick - this.tick) / TICKS_PER_SECOND) }));
  }

  snapshot(alpha = clamp(this.accumulator / FIXED_STEP_SEC, 0, 1)): V4RenderSnapshot {
    const snapshot: V4RenderSnapshot = {
      tick: this.tick,
      alpha,
      timeSec: (this.tick + alpha) / TICKS_PER_SECOND,
      weatherPhase: this.match.weatherPhase(this.tick + alpha),
      mode: this.mode,
      phase: this.match.phase,
      players: this.players.map((player) => {
        const mover = player.mover;
        const position = lerpVec3(player.previousPosition, mover.position, alpha);
        return {
          index: player.index,
          name: player.name,
          team: player.team,
          alive: player.alive,
          position,
          eye: [position[0], position[1] + mover.eyeHeight, position[2]],
          yaw: mover.yaw,
          pitch: mover.pitch,
          velocity: copyVec3(mover.velocity),
          movementState: mover.state,
          crouched: mover.crouched || mover.sliding,
          hp: player.hp,
          shield: player.shield,
          activeSlot: player.activeSlot,
          activeWeapon: player.loadout[player.activeSlot],
          loadout: { ...player.loadout },
          leftArmGrappleActive: mover.grapple.active,
          grappleAnchor: mover.grapple.active ? copyVec3(mover.grapple.anchor) : null,
        };
      }),
      islands: this.fracture.islands.map((island) => ({
        id: island.islandId,
        position: island.settled ? copyVec3(island.position) : lerpVec3(island.previousPosition, island.position, alpha),
        rotation: island.settled ? island.rotation : interpolateQuat(island.previousRotation, island.rotation, alpha),
        settled: island.settled,
      })),
      canisters: this.combat.canisterSnapshots(alpha),
      crane: this.combat.crane.pose(),
      cybercabs: this.traffic.cabs.map((cab) => ({
        thermal: cab.thermal,
        fuseTick: cab.fuseTick,
        id: cab.id,
        position: lerpVec3(cab.previousPosition, cab.position, alpha),
        rotation: interpolateQuat(cab.previousRotation, cab.rotation, alpha),
        mode: cab.mode,
        braking: cab.braking,
        speed: lengthVec3(cab.velocity),
      })),
      cableCars: this.traffic.cableCars.map((car) => ({
        id: car.index,
        position: lerpVec3(car.previousPosition, car.position, alpha),
        rotation: interpolateQuat(car.previousRotation, car.rotation, alpha),
        mode: car.mode,
        speed: lengthVec3(car.velocity),
      })),
      dummies: this.traffic.dummies.map((dummy) => ({
        index: dummy.index,
        mode: dummy.mode,
        parts: dummy.parts.map((part, id) => ({
          id,
          position: lerpVec3(part.previousPosition, part.position, alpha),
          rotation: interpolateQuat(part.previousRotation, part.rotation, alpha),
          halfExtents: copyVec3(part.halfExtents),
        })),
      })),
      projectiles: [],
      portals: [],
      winchCables: [],
      vortices: [],
      charges: [],
      airstrikes: [],
      collapseWarnings: this.collapseWarnings(),
      craterCount: this.craters.craterCount,
      flythroughCamera: this.match.phase === 'flythrough_start' ? flythroughCameraAt(this.layout, (this.tick - this.match.phaseStartTick + alpha) / TICKS_PER_SECOND) : null,
    };
    this.combat.snapshotInto(snapshot, alpha);
    return snapshot;
  }

  /** HUD view for one player. Render-side numbers (fps, frame time, backend) come from the client. */
  hud(playerIndex: number, render: { fps: number; frameMs: number; backend: 'webgpu' | 'webgl2' } = { fps: 0, frameMs: 0, backend: 'webgpu' }): V4HudState {
    const player = this.players[playerIndex];
    const enemyTeam = player.team === 0 ? 1 : 0;
    const slotCooldownFrac = {} as Record<LoadoutSlot, number>;
    for (const slot of SLOT_ORDER) {
      const reload = player.reloadTicks[slot];
      slotCooldownFrac[slot] =
        reload > 0 ? clamp(reload / ticksFor(WEAPON_RELOAD_SEC[player.loadout[slot]] ?? 1), 0, 1) : clamp(player.cooldownTicks[slot] / Math.max(1, player.cooldownTotalTicks[slot]), 0, 1);
    }
    const down = !player.alive && this.match.phase === 'live';
    const phase = down ? 'ko_cam' : this.match.phase;
    const charge = WEAPON_TUNING.breachCharge;
    const cutter = player.cutter;
    const sling = player.sling;
    const grapple = player.mover.grapple;
    const hitmarker = player.hitmarker;
    const koEvent = player.koEvent;
    return {
      mode: this.mode,
      phase,
      phaseTimeLeftSec: down ? player.respawnTicks / TICKS_PER_SECOND : this.match.phaseTimeLeftSec(),
      matchClockSec: this.match.clockTicks / TICKS_PER_SECOND,
      weatherPhase: this.match.weatherPhase(),
      hp: player.hp,
      maxHp: player.maxHp,
      shield: player.shield,
      maxShield: player.maxShield,
      speedMps: horizontalSpeed(player.mover),
      loadout: { ...player.loadout },
      activeSlot: player.activeSlot,
      activeWeapon: player.loadout[player.activeSlot],
      slotCooldownFrac,
      slotAmmo: Object.fromEntries(Object.entries(player.ammo).map(([slot, ammo]) => [slot, { ...ammo! }])),
      cutterHeatFrac: clamp(cutter.heatSec / WEAPON_TUNING.cutter.maxHeatSec, 0, 1),
      cutterOverheated: cutter.lockTicks > 0,
      slingHoldDistanceM: player.slingDistanceM,
      slingLiftFrac: sling ? 1 - sling.liftTicks / sling.liftTotalTicks : 0,
      slingHolding: sling !== null && sling.liftTicks === 0,
      portalNextEnd: player.nextPortal,
      leftArmGrappleActive: grapple.active,
      grappleAnchor: grapple.active ? copyVec3(grapple.anchor) : null,
      c4ChargesAvailable: this.mode === 'solo' ? charge.slots : player.c4Slots.filter((slot) => slot.chargeId < 0 && slot.rechargeTicks === 0).length,
      c4Cooldowns: player.c4Slots.map((slot) => slot.rechargeTicks / TICKS_PER_SECOND),
      c4ArmedPositions: this.combat.charges.filter((candidate) => candidate.owner === player.index && candidate.armed).map((candidate) => copyVec3(candidate.position)),
      c4DetonateHoldProgress: player.c4DetonateIntent ? clamp(player.c4HoldTicks / ticksFor(charge.holdSec), 0, 1) : 0,
      c4Events: this.combat.c4Events.filter((event) => this.tick - event.tick <= TICKS_PER_SECOND),
      damageNumbers: player.damageEvents.filter((event) => this.tick - event.tick <= DAMAGE_NUMBER_TICKS),
      hitmarkerKind: hitmarker && this.tick - hitmarker.tick <= HITMARKER_TICKS ? hitmarker.kind : null,
      koEvent: koEvent && this.tick - koEvent.tick <= KO_EVENT_TICKS ? { ...koEvent } : null,
      collapseWarning06s: this.collapseWarnings(),
      canQuickSwapLoadout: this.match.canSwap(player),
      scoreSelf: this.match.scores[player.team],
      scoreEnemy: this.match.scores[enemyTeam],
      koTarget: this.match.koTarget,
      rematchReadyCount: this.match.rematchReadyCount,
      rematchTotalCount: this.players.length,
      winnerLabel: this.match.winnerTeam < 0 ? null : this.match.winnerTeam === player.team ? 'VICTORY' : 'DEFEAT',
      stats: { ...player.stats },
      fps: render.fps,
      frameMs: render.frameMs,
      backend: render.backend,
      killFeed: this.match.killFeed.slice(),
      visor: { ...player.mover.visor },
    };
  }

  /** Deterministic digest of the whole simulation state. */
  stateHash() {
    const hasher = new StateHasher();
    hasher.addInteger(this.tick);
    this.match.hashInto(hasher);
    for (const player of this.players) {
      const mover = player.mover;
      hasher.addVec3(mover.position);
      hasher.addVec3(mover.velocity);
      hasher.addNumber(mover.yaw);
      hasher.addNumber(mover.pitch);
      hasher.addString(mover.state);
      hasher.addBoolean(mover.grounded);
      hasher.addBoolean(mover.grapple.active);
      hasher.addVec3(mover.grapple.anchor);
      hasher.addNumber(player.hp);
      hasher.addNumber(player.shield);
      hasher.addBoolean(player.alive);
      hasher.addInteger(player.respawnTicks);
      hasher.addString(player.activeSlot);
      hasher.addInteger(player.nextPortal);
      hasher.addNumber(player.slingDistanceM);
      if (player.sling?.target?.type === 'canister') {
        hasher.addInteger(player.sling.target.canisterId);
        hasher.addInteger(player.sling.liftTicks);
      }
      hasher.addNumber(player.cutter.heatSec);
      for (const slot of SLOT_ORDER) {
        hasher.addInteger(player.cooldownTicks[slot]);
        hasher.addString(player.loadout[slot]);
        hasher.addInteger(player.ammo[slot]?.current ?? -1);
      }
      for (const [id, state] of player.holstered) {
        hasher.addString(id);
        hasher.addInteger(state.ammo?.current ?? -1);
        hasher.addInteger(state.cooldown);
        hasher.addInteger(state.reload);
      }
      for (const slot of player.c4Slots) {
        hasher.addInteger(slot.chargeId);
        hasher.addInteger(slot.rechargeTicks);
      }
      hasher.addInteger(player.stats.kos);
      hasher.addInteger(player.stats.deaths);
      hasher.addNumber(player.stats.damageDealt);
    }
    for (const bot of this.bots.values()) bot.hashInto(hasher);
    this.fracture.hashInto(hasher);
    this.traffic.hashInto(hasher);
    this.combat.hashInto(hasher);
    return hasher.digest();
  }

  telemetry(): V4Telemetry {
    return {
      seed: this.seed,
      tick: this.tick,
      nan_or_inf_events: this.telemetryCounters.nanOrInf,
      camera_underworld_events: this.telemetryCounters.underworld,
      tunneling_events: this.telemetryCounters.tunneling,
      unstuck_events: this.telemetryCounters.unstuck,
      debris_speed_guard_events: this.telemetryCounters.debrisSpeedGuardBeforeReset + this.fracture.velocityClamps,
      voxels_removed_total: this.field.voxelsRemoved,
      islands_detached: this.fracture.islandsDetached,
      islands_active: this.fracture.activeIslandCount,
      members_failed: this.fracture.membersFailed,
      cascade_events: this.fracture.cascadeEvents,
      craters: this.craters.craterCount,
      rail_segments_broken: this.fracture.railSegmentsBroken,
      cable_car_derailments: this.traffic.cableCarDerailments,
      cybercabs_moving: this.traffic.movingCabCount,
      cybercabs_wrecked: this.traffic.cabsWrecked,
      dummy_launches: this.traffic.dummyLaunches,
      dummy_recoveries: this.traffic.dummyRecoveries,
      explosions: this.combat.explosions,
      portal_traversals: this.combat.portalTraversals,
      kos_by_cause: { ...this.telemetryCounters.kosByCause },
      dropped_events: this.droppedEvents + this.fracture.droppedEvents,
      materialized_chunks: this.field.materializedChunkCount,
      ground_tile_rebuilds: this.ground.tileRebuilds,
    };
  }

  /** View direction of a player (tests and tools). */
  aimOf(playerIndex: number) {
    const mover = this.players[playerIndex].mover;
    return viewDirection(mover.yaw, mover.pitch);
  }
}
