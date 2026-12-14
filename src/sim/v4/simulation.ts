/**
 * Rumble v4 deterministic simulation: multi-block San Francisco micro-voxel destruction, Apex
 * movement, live Cybercab and cable-car traffic, RIVALS 4-slot combat and physics-first KOs.
 *
 * Fixed 60 Hz step. `advance` accepts any render cadence and an input provider keyed by tick, so
 * a recorded per-tick input stream replays bit-identically at 60, 120, 144 or 240 Hz.
 */
import R from '@dimforge/rapier3d-compat';
import {
  DEFAULT_LOADOUT,
  SF_WORLD_BOUNDS,
  type KoCause,
  type LoadoutSlot,
  type PlayerLoadout,
  type Quat,
  type V4HudState,
  type V4MatchMode,
  type V4WeaponId,
  type Vec3,
} from '../../shared/v4_protocol.ts';
import {
  APEX_TUNING,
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
import { CombatSystem, SLOT_ORDER, WEAPON_RELOAD_SEC, ticksFor, weaponEntry, type CombatHost } from './combat_weapons.ts';
import { StateHasher, hashUnit3 } from './deterministic_random.ts';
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
import {
  BAY_WATER_SURFACE_Y,
  createCityLayout,
  flythroughCameraAt,
  isBayWater,
  type CityLayout,
  type SpawnPoint,
} from './terrain.ts';
import { CABLE_CAR_DIMENSIONS, CYBERCAB_DIMENSIONS, TrafficSystem, type TrafficEvent } from './traffic_ragdoll.ts';
import { CraterField, StructureGenerator, VoxelField } from './voxel_field.ts';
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
  rotateVec3,
  scaleVec3,
  subtractVec3,
  viewDirection,
} from './vector_math.ts';

export const KO_RULES = {
  maxHp: 100,
  maxShield: 50,
  shieldRegenDelaySec: 4,
  shieldRegenPerSec: 15,
  spawnProtectionSec: 1.5,
  /** Ragdoll impact speed (m/s) into a wall that KOs outright, and into the ground. */
  wallSlamKoSpeed: 15,
  groundSlamKoSpeed: 18,
  /** Ragdoll impacts above this speed chip HP. */
  slamDamageSpeed: 9,
  slamDamagePerMps: 7,
  /** Debris or vehicle speed (m/s) toward a player that crushes. */
  crushSpeed: 4,
  crushMinMassKg: 150,
  pinMinMassKg: 400,
  /** Feet this far below the bay surface is a ring-out. */
  ringOutDepth: 0.3,
} as const;

const MAX_EVENTS = 4096;
const MAX_TICKS_PER_ADVANCE = 12;
const CONTACT_PREDICTION_DISTANCE_M = 0.05;

export interface V4RosterEntry {
  name: string;
  team: 0 | 1;
  isBot: boolean;
}

export interface V4SimulationOptions {
  seed: number;
  mode: V4MatchMode;
  roster?: V4RosterEntry[];
  /** Skip the start overlay and go straight to the loadout picker. */
  autoBegin?: boolean;
  /** Bots act on their own (default true). */
  botsEnabled?: boolean;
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
  rotation: Quat;
  half: Vec3;
  velocity: Vec3;
  mass: number;
  creditPlayer: number;
  creditUntilTick: number;
  creditCause: KoCause;
}

export class V4Simulation implements CombatHost, MatchHost {
  readonly seed: number;
  readonly mode: V4MatchMode;
  readonly layout: CityLayout;
  readonly generator: StructureGenerator;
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
  readonly botsEnabled: boolean;
  tick = 0;
  private accumulator = 0;
  private readonly latch: Record<ButtonField, boolean>[] = [];
  private lastFrameInputs: (V4PlayerInput | undefined)[] = [];
  private readonly events: V4SimEvent[] = [];
  private droppedEvents = 0;
  private nextDamageId = 1;
  private readonly teleported = new Set<number>();
  readonly trafficEmitter: { tick: number; emit(event: TrafficEvent): void };
  private readonly movementEnvironment: MovementEnvironment;
  readonly telemetryCounters = {
    nanOrInf: 0,
    underworld: 0,
    tunneling: 0,
    unstuck: 0,
    kosByCause: { rocket: 0, debris_crush: 0, vehicle_crush: 0, wall_slam: 0, bay_ringout: 0, portal_fling: 0, carbine: 0, melee: 0, orbital: 0 } as Record<KoCause, number>,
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
    this.layout = createCityLayout(this.seed);
    this.generator = new StructureGenerator(this.layout);
    this.field = new VoxelField(this.generator);
    this.craters = new CraterField();
    this.trafficEmitter = { tick: 0, emit: (event) => this.pushEvent(event) };
    this.movementEnvironment = {
      isSolidVoxel: (ix, iy, iz) => this.field.isSolidVoxel(ix, iy, iz),
      groundHeightAt: (x, z) => this.craters.groundHeightAt(x, z),
      raycastSolid: (origin, direction, maxDistance) => {
        const hit = this.combat.raycastWorld(origin, direction, maxDistance, { players: false, bodies: false, water: false });
        return hit ? { distance: hit.distance, point: hit.point, normal: hit.normal } : null;
      },
      isAnchorValid: (point) => this.field.isSolidAt(point[0], point[1], point[2]) || point[1] <= this.craters.groundHeightAt(point[0], point[2]) + 0.05,
    };
    this.buildPhysics();
    this.combat = new CombatSystem(this);
    this.match = new MatchDirector(this, this.mode);
    const roster = options.roster ?? defaultRoster(this.mode);
    roster.forEach((entry, index) => {
      this.players.push(this.createPlayer(index, entry));
      this.latch.push(this.emptyLatch());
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
    this.traffic.spawnInitial();
  }

  /** Restore the pristine city: voxels, craters, rails, islands, traffic. Used on rematch. */
  resetMap() {
    this.telemetryCounters.debrisSpeedGuardBeforeReset += this.fracture.velocityClamps;
    this.eventQueue.free();
    this.world.free();
    this.field.reset();
    this.craters.reset();
    this.buildPhysics();
    this.combat.reset();
    for (const player of this.players) {
      player.portals = [null, null];
      player.sling = null;
      player.winchAnchor = null;
    }
    this.telemetryCounters.mapResets++;
    this.pushEvent({ kind: 'map_reset', tick: this.tick });
  }

  /** Release WASM memory. The simulation cannot be used afterwards. */
  dispose() {
    this.eventQueue.free();
    this.world.free();
  }

  private emptyLatch() {
    return Object.fromEntries(BUTTON_FIELDS.map((field) => [field, false])) as Record<ButtonField, boolean>;
  }

  private createPlayer(index: number, entry: V4RosterEntry): V4PlayerRuntime {
    const spawn = this.spawnFor(index, entry.team, 0);
    const slots = (value: number) => ({ primary: value, secondary: value, melee: value, utility: value });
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
      pickedSlots: new Set(),
      pickerOpen: false,
      activeSlot: 'primary',
      slotSwitchTicks: 0,
      cooldownTicks: slots(0),
      cooldownTotalTicks: slots(1),
      ammo: {},
      reloadTicks: {},
      idleFireTicks: 0,
      consecutiveShots: 0,
      orbitalCharge: 0,
      portals: [null, null],
      nextPortal: 0,
      winchAnchor: null,
      sling: null,
      lastDamager: -1,
      lastDamagerTick: -100000,
      lastDamageCause: 'rocket',
      portalFlingCredit: -1,
      portalFlingUntilTick: -1,
      lastPortalTick: -100000,
      pendingKo: null,
      held: this.emptyLatch(),
      lastInput: { ...NEUTRAL_INPUT },
      damageEvents: [],
      comboTarget: -1,
      comboTotal: 0,
      comboTick: -100000,
      stats: { kos: 0, deaths: 0, damageDealt: 0, voxelsDestroyed: 0 },
    };
    this.refreshAmmo(player);
    return player;
  }

  private refreshAmmo(player: V4PlayerRuntime) {
    player.ammo = {};
    player.reloadTicks = {};
    for (const slot of SLOT_ORDER) {
      const clip = weaponEntry(player.loadout[slot]).clipSize;
      if (clip) player.ammo[slot] = { current: clip, max: clip };
    }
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
    player.alive = true;
    player.hp = player.maxHp;
    player.shield = player.maxShield;
    player.respawnTicks = 0;
    player.spawnProtectionTicks = ticksFor(KO_RULES.spawnProtectionSec);
    player.pendingKo = null;
    player.lastDamager = -1;
    player.portalFlingCredit = -1;
    player.portalFlingUntilTick = -1;
    player.cooldownTicks = { primary: 0, secondary: 0, melee: 0, utility: 0 };
    player.activeSlot = 'primary';
    player.slotSwitchTicks = 0;
    this.refreshAmmo(player);
    this.placeAtSpawn(player);
  }

  // ---------------------------------------------------------------- public controls
  /** Start overlay click. */
  begin() {
    this.match.begin();
  }

  pickLoadout(playerIndex: number, weapon: V4WeaponId) {
    const player = this.players[playerIndex];
    const before = { ...player.loadout };
    const ok = this.match.pick(player, weapon);
    if (ok && (Object.keys(before) as LoadoutSlot[]).some((slot) => before[slot] !== player.loadout[slot])) this.refreshAmmo(player);
    return ok;
  }

  setLoadout(playerIndex: number, loadout: PlayerLoadout) {
    const player = this.players[playerIndex];
    player.loadout = { ...loadout };
    for (const slot of SLOT_ORDER) player.pickedSlots.add(slot);
    this.refreshAmmo(player);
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

  creditPlayer(victim: number, attacker: number, cause: KoCause) {
    if (!this.isEnemy(victim, attacker)) return;
    const player = this.players[victim];
    player.lastDamager = attacker;
    player.lastDamagerTick = this.tick;
    player.lastDamageCause = cause;
  }

  damagePlayer(victimIndex: number, amount: number, attackerIndex: number, cause: KoCause, source: Vec3, structural = false) {
    const victim = this.players[victimIndex];
    if (!victim.alive || amount <= 0 || victim.pendingKo) return;
    const self = attackerIndex === victimIndex;
    if (attackerIndex >= 0 && !self && !this.isEnemy(attackerIndex, victimIndex)) return;
    if (victim.spawnProtectionTicks > 0 && !self) return;
    if (this.mode !== 'solo' && this.match.phase !== 'live') return;
    const shieldBefore = victim.shield;
    const absorbed = Math.min(victim.shield, amount);
    victim.shield -= absorbed;
    victim.hp = Math.max(0, victim.hp - (amount - absorbed));
    victim.lastDamagedTick = this.tick;
    const shieldBroken = shieldBefore > 0 && victim.shield <= 0;
    if (attackerIndex >= 0 && !self) {
      this.creditPlayer(victimIndex, attackerIndex, cause);
      const attacker = this.players[attackerIndex];
      attacker.stats.damageDealt += amount;
      attacker.orbitalCharge = Math.min(1, attacker.orbitalCharge + amount / 450);
      if (attacker.comboTarget !== victimIndex || this.tick - attacker.comboTick > ticksFor(1.5)) attacker.comboTotal = 0;
      attacker.comboTarget = victimIndex;
      attacker.comboTotal += amount;
      attacker.comboTick = this.tick;
      this.pushDamage(attacker, {
        amount,
        cumulative: attacker.comboTotal,
        kind: victim.hp <= 0 ? 'ko' : shieldBroken ? 'shield_break' : structural ? 'structural' : 'hit',
        worldPos: bodyCenter(victim.mover),
      });
    }
    const toSource = subtractVec3(source, victim.mover.position);
    const incoming = Math.hypot(toSource[0], toSource[2]) > 1e-3 ? angleDifference(victim.mover.yaw, Math.atan2(-toSource[0], -toSource[2])) : 0;
    this.pushDamage(victim, { amount, cumulative: amount, kind: structural ? 'structural' : shieldBroken ? 'shield_break' : 'hit', incomingAngleRad: incoming });
    this.pushEvent({ kind: 'damage', victim: victimIndex, attacker: attackerIndex, amount, cause, shieldBroken, tick: this.tick });
    if (victim.hp <= 0) this.queueKo(victim, cause, attackerIndex);
  }

  private pushDamage(player: V4PlayerRuntime, event: { amount: number; cumulative: number; kind: 'hit' | 'structural' | 'shield_break' | 'ko'; worldPos?: Vec3; incomingAngleRad?: number }) {
    player.damageEvents.push({ id: this.nextDamageId++, ...event, timestampMs: Math.round((this.tick * 1000) / TICKS_PER_SECOND) });
    while (player.damageEvents.length > 16) player.damageEvents.shift();
  }

  /** Decide who scores a physics KO: portal owner, then the body's thrower, then the last hitter. */
  private resolveKiller(victim: V4PlayerRuntime, bodyCredit: number, bodyCreditUntil: number) {
    if (victim.portalFlingCredit >= 0 && victim.portalFlingUntilTick >= this.tick) return { killer: victim.portalFlingCredit, portal: true };
    if (bodyCredit >= 0 && bodyCreditUntil >= this.tick && this.isEnemy(bodyCredit, victim.index)) return { killer: bodyCredit, portal: false };
    if (victim.lastDamager >= 0 && this.tick - victim.lastDamagerTick <= ticksFor(MATCH_RULES.creditWindowSec)) return { killer: victim.lastDamager, portal: false };
    return { killer: -1, portal: false };
  }

  private queueKo(victim: V4PlayerRuntime, cause: KoCause, killer: number) {
    if (victim.pendingKo || !victim.alive) return;
    victim.pendingKo = { cause, killer };
  }

  private physicsKo(victim: V4PlayerRuntime, cause: KoCause, bodyCredit = -1, bodyCreditUntil = -1) {
    if (victim.pendingKo || !victim.alive) return;
    const { killer, portal } = this.resolveKiller(victim, bodyCredit, bodyCreditUntil);
    victim.hp = 0;
    victim.shield = 0;
    this.queueKo(victim, portal ? 'portal_fling' : cause, killer);
  }

  private resolveKos() {
    for (const victim of this.players) {
      const pending = victim.pendingKo;
      if (!pending) continue;
      victim.pendingKo = null;
      victim.alive = false;
      victim.hp = 0;
      victim.stats.deaths++;
      this.combat.releasePlayer(victim.index, false);
      const killer = pending.killer >= 0 && pending.killer !== victim.index ? this.players[pending.killer] : null;
      if (killer) {
        killer.stats.kos++;
        this.pushDamage(killer, { amount: 0, cumulative: killer.comboTotal, kind: 'ko', worldPos: bodyCenter(victim.mover) });
      }
      this.telemetryCounters.kosByCause[pending.cause]++;
      this.pushEvent({ kind: 'ko', victim: victim.index, killer: killer ? killer.index : -1, cause: pending.cause, position: copyVec3(victim.mover.position), tick: this.tick });
      this.match.onKo(victim, killer, pending.cause);
    }
  }

  // ---------------------------------------------------------------- stepping
  /**
   * Advance by a render frame. `inputs` is either this frame's held input per player (button taps
   * between ticks are latched) or a provider returning the recorded input for a given tick.
   */
  advance(frameSec: number, inputs: readonly (V4PlayerInput | undefined)[] | V4InputProvider) {
    const provider = typeof inputs === 'function' ? inputs : null;
    if (!provider) {
      const frame = inputs as readonly (V4PlayerInput | undefined)[];
      this.lastFrameInputs = [...frame];
      frame.forEach((input, index) => {
        if (!input || !this.latch[index]) return;
        for (const field of BUTTON_FIELDS) if (input[field]) this.latch[index][field] = true;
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
          const merged = { ...input };
          for (const field of BUTTON_FIELDS) merged[field] = input[field] || this.latch[index][field];
          return merged;
        });
        for (const latch of this.latch) for (const field of BUTTON_FIELDS) latch[field] = false;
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

    for (const player of this.players) {
      const raw = player.isBot && this.botsEnabled ? this.botInput(player) : inputs[player.index] ?? NEUTRAL_INPUT;
      const pressed: Record<string, boolean> = {};
      const released: Record<string, boolean> = {};
      for (const field of BUTTON_FIELDS) {
        pressed[field] = raw[field] && !player.held[field];
        released[field] = !raw[field] && player.held[field];
        player.held[field] = raw[field];
      }
      player.lastInput = raw;
      if (pressed.switchLoadout) this.match.openQuickSwap(player);
      if (!player.alive) continue;
      const active = this.match.allowsAction(player);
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
      stepApexMovement(player.mover, movement, this.movementEnvironment, FIXED_STEP_SEC);
      this.reportMovement(player);
      this.combat.updatePlayer(player, raw, pressed, released, active);
    }

    this.combat.stepBeforePhysics();
    this.traffic.drive({
      tick,
      craterDepthAt: (x, z) => this.craters.depthAt(x, z),
      groundHeightAt: (x, z) => this.craters.groundHeightAt(x, z),
      isVoxelSolidAt: (x, y, z) => this.field.isSolidAt(x, y, z),
      isRailSegmentBroken: (railIndex, segmentIndex) => this.fracture.isRailSegmentBroken(railIndex, segmentIndex),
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
  }

  private reportMovement(player: V4PlayerRuntime) {
    const report = player.mover.report;
    const speed = horizontalSpeed(player.mover);
    const emit = (action: Extract<CombatEvent, { kind: 'movement' }>['action']) => this.pushEvent({ kind: 'movement', player: player.index, action, speed, tick: this.tick });
    if (report.jumped) emit('jump');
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
    // Ragdoll slams: chip on hard hits, KO outright past the slam threshold.
    for (const impact of report.impacts) {
      if (!impact.ragdoll || !player.alive) continue;
      const ground = impact.normal[1] > 0.7;
      const limit = ground ? KO_RULES.groundSlamKoSpeed : KO_RULES.wallSlamKoSpeed;
      if (impact.speed >= limit) {
        this.physicsKo(player, 'wall_slam');
        break;
      }
      if (impact.speed > KO_RULES.slamDamageSpeed) {
        const { killer } = this.resolveKiller(player, -1, -1);
        this.damagePlayer(player.index, (impact.speed - KO_RULES.slamDamageSpeed) * KO_RULES.slamDamagePerMps, killer, 'wall_slam', addScaledVec3(player.mover.position, impact.normal, -1), true);
      }
    }
  }

  private crushVolumes(): CrushVolume[] {
    const volumes: CrushVolume[] = [];
    for (const island of this.fracture.islands) {
      if (island.settled || island.desc.massKg < KO_RULES.crushMinMassKg) continue;
      const half: Vec3 = [(island.desc.dims[0] * 0.2) / 2, (island.desc.dims[1] * 0.2) / 2, (island.desc.dims[2] * 0.2) / 2];
      volumes.push({ kind: 'island', id: island.islandId, center: island.position, rotation: island.rotation, half, velocity: island.linearVelocity, mass: island.desc.massKg, creditPlayer: island.creditPlayer, creditUntilTick: island.creditUntilTick, creditCause: island.creditCause === 'portal_fling' ? 'portal_fling' : 'debris_crush' });
    }
    const cabHalfHeight = (CYBERCAB_DIMENSIONS.heightM - CYBERCAB_DIMENSIONS.groundClearanceM) / 2;
    for (const cab of this.traffic.cabs) {
      const center = addScaledVec3(cab.position, rotateVec3(cab.rotation, [0, CYBERCAB_DIMENSIONS.groundClearanceM + cabHalfHeight, 0]), 1);
      volumes.push({ kind: 'cybercab', id: cab.id, center, rotation: cab.rotation, half: [CYBERCAB_DIMENSIONS.widthM / 2, cabHalfHeight, CYBERCAB_DIMENSIONS.lengthM / 2], velocity: cab.velocity, mass: CYBERCAB_DIMENSIONS.massKg, creditPlayer: cab.creditPlayer, creditUntilTick: cab.creditUntilTick, creditCause: cab.creditCause === 'portal_fling' ? 'portal_fling' : 'vehicle_crush' });
    }
    const carHalfHeight = CABLE_CAR_DIMENSIONS.heightM / 2;
    for (const car of this.traffic.cableCars) {
      const center = addScaledVec3(car.position, rotateVec3(car.rotation, [0, 0.18 + carHalfHeight, 0]), 1);
      volumes.push({ kind: 'cable_car', id: car.index, center, rotation: car.rotation, half: [CABLE_CAR_DIMENSIONS.widthM / 2, carHalfHeight, CABLE_CAR_DIMENSIONS.lengthM / 2], velocity: car.velocity, mass: CABLE_CAR_DIMENSIONS.massKg, creditPlayer: car.creditPlayer, creditUntilTick: car.creditUntilTick, creditCause: 'vehicle_crush' });
    }
    return volumes;
  }

  /** Crushes, push-out from moving bodies, bay ring-outs and out-of-world falls. */
  private physicsKoChecks() {
    const volumes = this.crushVolumes();
    const radius = APEX_TUNING.halfWidth + 0.05;
    for (const player of this.players) {
      if (!player.alive || player.pendingKo) continue;
      const mover = player.mover;
      const height = bodyHeight(mover);
      const samples: Vec3[] = [
        [mover.position[0], mover.position[1] + radius, mover.position[2]],
        [mover.position[0], mover.position[1] + height / 2, mover.position[2]],
        [mover.position[0], mover.position[1] + height - radius, mover.position[2]],
      ];
      for (const volume of volumes) {
        const reach = Math.max(volume.half[0], volume.half[1], volume.half[2]) * 1.8 + height;
        const dx = volume.center[0] - mover.position[0],
          dy = volume.center[1] - mover.position[1],
          dz = volume.center[2] - mover.position[2];
        if (dx * dx + dy * dy + dz * dz > reach * reach) continue;
        const inverse: Quat = [-volume.rotation[0], -volume.rotation[1], -volume.rotation[2], volume.rotation[3]];
        let deepest = 0;
        let pushNormal: Vec3 = [0, 1, 0];
        for (const sample of samples) {
          const local = rotateVec3(inverse, subtractVec3(sample, volume.center));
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
          if (penetration > deepest) {
            deepest = penetration;
            pushNormal = normalizeVec3(rotateVec3(volume.rotation, normalLocal));
          }
        }
        if (deepest <= 0) continue;
        const bodySpeed = lengthVec3(volume.velocity);
        const toward = bodySpeed > 1e-3 ? dotVec3(volume.velocity, pushNormal) / bodySpeed : 0;
        const crushing = bodySpeed >= KO_RULES.crushSpeed && toward > 0.3;
        const pinned = volume.mass >= KO_RULES.pinMinMassKg && volume.velocity[1] < -1.5 && pushNormal[1] < -0.5 && deepest > 0.25;
        if (crushing || pinned) {
          this.physicsKo(player, volume.kind === 'island' ? (volume.creditCause === 'portal_fling' ? 'portal_fling' : 'debris_crush') : volume.creditCause === 'portal_fling' ? 'portal_fling' : 'vehicle_crush', volume.creditPlayer, volume.creditUntilTick);
          break;
        }
        // Not a crush: step out of the body and match its motion along the contact normal.
        mover.position = addScaledVec3(mover.position, pushNormal, Math.min(deepest, 0.5));
        const into = dotVec3(subtractVec3(mover.velocity, volume.velocity), pushNormal);
        if (into < 0) mover.velocity = addScaledVec3(mover.velocity, pushNormal, -into);
      }
      if (player.pendingKo) continue;
      const feet = mover.position;
      if (isBayWater(feet[0], feet[2]) && feet[1] < BAY_WATER_SURFACE_Y - KO_RULES.ringOutDepth) {
        this.physicsKo(player, 'bay_ringout');
        continue;
      }
      if (feet[1] < SF_WORLD_BOUNDS.minY || Math.abs(feet[0]) > SF_WORLD_BOUNDS.maxX + 4 || feet[2] < SF_WORLD_BOUNDS.minZ - 4 || feet[2] > SF_WORLD_BOUNDS.maxZ + 4) this.physicsKo(player, 'bay_ringout');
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

  // ---------------------------------------------------------------- bots
  /** Deterministic duel bot: close distance, strafe, fire on sight, slide downhill, grapple when far. */
  private botInput(player: V4PlayerRuntime): V4PlayerInput {
    const input: V4PlayerInput = { ...NEUTRAL_INPUT, yaw: player.mover.yaw, pitch: 0 };
    if (!player.alive || this.match.phase !== 'live') return input;
    let target: V4PlayerRuntime | null = null,
      best = Infinity;
    for (const other of this.players) {
      if (!other.alive || !this.isEnemy(player.index, other.index)) continue;
      const distance = lengthVec3(subtractVec3(other.mover.position, player.mover.position));
      if (distance < best) {
        best = distance;
        target = other;
      }
    }
    const eye = eyePosition(player.mover);
    const goal = target ? bodyCenter(target.mover) : ([0, this.craters.groundHeightAt(0, 0) + 1, 0] as Vec3);
    const offset = subtractVec3(goal, eye);
    const flat = Math.hypot(offset[0], offset[2]);
    input.yaw = Math.atan2(-offset[0], -offset[2]);
    input.pitch = Math.atan2(offset[1], Math.max(0.1, flat));
    const wobble = hashUnit3(player.index, Math.floor(this.tick / 45), 3, this.seed);
    input.moveForward = flat > 14 ? 1 : flat > 6 ? 0.4 : -0.3;
    input.moveRight = wobble < 0.5 ? -0.8 : 0.8;
    input.sprint = flat > 8;
    input.jump = hashUnit3(player.index, Math.floor(this.tick / 20), 7, this.seed) > 0.93;
    input.crouch = player.mover.grounded && horizontalSpeed(player.mover) > 6.5 && hashUnit3(player.index, Math.floor(this.tick / 30), 11, this.seed) > 0.7;
    if (target && best < 55) {
      const direction = normalizeVec3(offset);
      const blocked = this.field.raycast(eye, direction, Math.max(0, lengthVec3(offset) - 0.6));
      const slot: LoadoutSlot = best < 3 ? 'melee' : 'primary';
      if (player.activeSlot !== slot) input.selectSlot = slot;
      input.fire = !blocked && hashUnit3(player.index, this.tick, 13, this.seed) > 0.35;
      input.quickUtility = !blocked && best < 18 && hashUnit3(player.index, Math.floor(this.tick / 60), 17, this.seed) > 0.97;
    }
    return input;
  }

  // ---------------------------------------------------------------- output
  get weatherPhase() {
    return this.match.weatherPhase();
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
          grappleAnchor: mover.grapple.active ? copyVec3(mover.grapple.anchor) : null,
        };
      }),
      islands: this.fracture.islands.map((island) => ({
        id: island.islandId,
        position: island.settled ? copyVec3(island.position) : lerpVec3(island.previousPosition, island.position, alpha),
        rotation: island.settled ? island.rotation : interpolateQuat(island.previousRotation, island.rotation, alpha),
        settled: island.settled,
      })),
      cybercabs: this.traffic.cabs.map((cab) => ({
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
      smokeVolumes: [],
      charges: [],
      beacons: [],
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
      const reload = player.reloadTicks[slot] ?? 0;
      slotCooldownFrac[slot] =
        reload > 0
          ? clamp(reload / ticksFor(WEAPON_RELOAD_SEC[player.loadout[slot]] ?? 1.5), 0, 1)
          : clamp(player.cooldownTicks[slot] / Math.max(1, player.cooldownTotalTicks[slot]), 0, 1);
    }
    const grapple = player.mover.grapple;
    const phase = this.mode === '2v2' && !player.alive && this.match.phase === 'live' ? 'ko_cam' : this.match.phase;
    return {
      mode: this.mode,
      phase,
      phaseTimeLeftSec: phase === 'ko_cam' && this.match.phase === 'live' ? player.respawnTicks / TICKS_PER_SECOND : this.match.phaseTimeLeftSec(),
      matchClockSec: this.match.clockTicks / TICKS_PER_SECOND,
      weatherPhase: this.match.weatherPhase(),
      hp: player.hp,
      maxHp: player.maxHp,
      shield: player.shield,
      maxShield: player.maxShield,
      speedMps: horizontalSpeed(player.mover),
      loadout: { ...player.loadout },
      activeSlot: player.activeSlot,
      slotCooldownFrac,
      slotAmmo: Object.fromEntries(Object.entries(player.ammo).map(([slot, ammo]) => [slot, { ...ammo! }])),
      grappleReadyFrac: clamp(grapple.cooldown / APEX_TUNING.grappleCooldownSec, 0, 1),
      grappleActive: grapple.active,
      orbitalChargeFrac: player.orbitalCharge,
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
      damageEvents: player.damageEvents.slice(),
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
      hasher.addNumber(player.orbitalCharge);
      hasher.addString(player.activeSlot);
      for (const slot of SLOT_ORDER) {
        hasher.addInteger(player.cooldownTicks[slot]);
        hasher.addString(player.loadout[slot]);
        hasher.addInteger(player.ammo[slot]?.current ?? -1);
      }
      hasher.addInteger(player.stats.kos);
      hasher.addInteger(player.stats.deaths);
      hasher.addNumber(player.stats.damageDealt);
    }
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
