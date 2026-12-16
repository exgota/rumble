/**
 * Duel bot: produces the same held input a player would, so it obeys every movement and weapon
 * rule. Four named tiers (`LEVEL 1` to `LEVEL 4`) change what it knows how to do, never its health
 * or damage.
 *
 * Layers, each in its own file:
 * - `bot_perception.ts`: sight cone, hearing and memory. No reads of an unseen player's state.
 * - `bot_aim.ts`: reaction freeze, Fitts flick, spring-damper view, focus cone, value-noise drift,
 *   burst trigger and the first-shot courtesy miss.
 * - `bot_tactics.ts`: 5 Hz utility choice with inertia, softmax variety and anti-repetition.
 * - `bot_navigation.ts`: the walk / drop / grapple / breach graph and amortised A*.
 * - `bot_policy.ts`: tiers, the observation vector and the macro-policy seam for trained weights.
 *
 * This file is the motor layer: it turns the chosen macro action into movement, aim and trigger.
 * Deterministic: every choice comes from `hashUnit3`, and all state goes through `hashInto`.
 */
import type { LoadoutSlot, V4MatchPhase, V4WeaponId, Vec3 } from '../../shared/v4_protocol.ts';
import { APEX_TUNING, bodyCenter, eyePosition, horizontalSpeed } from './apex_movement.ts';
import { WEAPON_TUNING, ticksFor, type Projectile } from './combat_weapons.ts';
import { hashUnit3, type StateHasher } from './deterministic_random.ts';
import { BotAim, aimAlong, aimPointFor, ballisticAim, type Aim } from './bot_aim.ts';
import { BotNavigator, EDGE_BREACH, EDGE_DROP, EDGE_GRAPPLE, buildNavGraph, edgePointOf, nodePosition, type NavGraph } from './bot_navigation.ts';
import { BotPerception, PERCEPTION_TUNING, type EnemyMemory } from './bot_perception.ts';
import { BOT_TIERS, DEFAULT_BOT_TIER, OBSERVATION_SIZE, buildObservation, type BotTier, type BotTierId, type MacroAction, type MacroCandidate, type MacroPolicyWeights } from './bot_policy.ts';
import { BotTactics, MoveVariety, type CombatMove } from './bot_tactics.ts';
import { NEUTRAL_INPUT, type C4Charge, type CombatEvent, type V4PlayerInput, type V4PlayerRuntime, type V4SimEvent } from './simulation_types.ts';
import { isBayWater, type CityLayout } from './terrain.ts';
import { voxelCenterX, voxelCenterY, voxelCenterZ, type StructureSource, type VoxelField } from './voxel_field.ts';
import { addScaledVec3, angleDifference, clamp, copyVec3, distanceVec3, dotVec3, forwardFlat, horizontalDistance, lengthVec3, normalizeVec3, rightFlat, scaleVec3, subtractVec3, viewDirection } from './vector_math.ts';

export const BOT_TUNING = {
  /** The adaptive layer nudges a tier by at most this much, never across tiers (B11 bounded). */
  adaptLimit: 0.08,
  adjustWindowSec: 1,
  maxStepPerWindow: 0.01,
  neutralHitRate: 0.25,
  preferredRangeM: 14,
  siegeRangeM: 32,
  siegeIntervalSec: 1.6,
  rocketMinRangeM: 4.5,
  chargeRangeM: 16,
  chargeClearanceM: 3.6,
  /** Progress check window and the distance that counts as progress. */
  progressTicks: 45,
  /** Fewer nodes than this reachable on foot means the bot is sealed in. */
  trappedNodeCount: 8,
  /** A shield broken this recently forces the cover decision past any commitment. */
  freshBreakTicks: 60,
  progressM: 0.7,
  /** A path is re-planned this often, or when its edge fails. */
  replanSec: 0.5,
  coverSearchM: 18,
  flankRangeM: [10, 18] as const,
  perchSearchM: 30,
  barkCooldownSec: 4,
  breachAttempts: 4,
  breachGiveUpSec: 9,
} as const;

/** Sampled hiding spots: rings around the bot and directions per ring. */
const COVER_RINGS_M = [2, 3.5, 5, 6.5] as const;
const COVER_DIRECTIONS = 24;
/** Straight-run probes: [height above the feet, shoulder offset (-1, 0, 1)]. The low ray sits just above step height. */
const STRAIGHT_RUN_RAYS: readonly (readonly [number, number])[] = [
  [0.55, 0],
  [0.55, -1],
  [0.55, 1],
  [1.05, 0],
  [1.6, 0],
];
/** Breach blast heights relative to 0.9 m over the floor, per attempt, and the crouched-body clearance an opening needs (heights over the higher floor, offsets across the hole). */
const BREACH_AIM_OFFSETS_M = [0, 0.7, -0.3, 1.2] as const;
const BREACH_CLEARANCE_M = [0.45, 0.9, 1.4] as const;
const BREACH_CLEARANCE_SIDE_M = [-0.28, 0, 0.28] as const;
/** Points along a re-peek run (fractions of the way) that should still be out of the threat's sight. */
const RE_PEEK_RUN_CHECKS = [0.25, 0.5, 0.75] as const;
/** Take-cover variants at or above this are sampled spots, below are graph nodes. */
const COVER_POINT_VARIANT = 1_000_000;

/** Coarse intent, for the HUD and older checks. */
export type BotIntent = 'idle' | 'evade' | 'attack' | 'siege' | 'navigate' | 'cover' | 'flank' | 'breach';

export type BotBark = 'shield_down' | 'flanking' | 'reloading' | 'grabbing_canister' | 'lost_you' | 'breaching';

/**
 * Toybox props the bot can read once the toybox track lands. All optional: without a provider the
 * toybox actions are never candidates.
 */
export interface BotToyboxHooks {
  canisters(): readonly { id: number; position: Vec3; valve: Vec3; radiusM: number }[];
  ventingCabs(): readonly { id: number; position: Vec3; fuseSec: number }[];
  crane(): { shackle: Vec3; dropShadow: Vec3; dwelling: boolean } | null;
}

/** What the bot may look at. It acts only through the input it returns. */
export interface BotWorld {
  readonly tick: number;
  readonly seed: number;
  readonly players: V4PlayerRuntime[];
  readonly match: { readonly phase: V4MatchPhase; readonly scores: [number, number] };
  readonly combat: { readonly projectiles: readonly Projectile[]; readonly charges: readonly C4Charge[] };
  readonly field: VoxelField;
  readonly generator: StructureSource;
  readonly layout: CityLayout;
  readonly fracture: { collapseWarnings(): { memberId: number; position: Vec3; dropTick: number }[] };
  readonly toybox?: BotToyboxHooks | null;
  groundHeightAt(x: number, z: number): number;
  isEnemy(a: number, b: number): boolean;
  /** Cosmetic events (barks). Never part of the state hash. */
  emitCombat(event: CombatEvent): void;
}

export interface DuelBotOptions {
  tier?: BotTierId;
  policy?: MacroPolicyWeights | null;
}

interface Threat {
  away: Vec3;
  jump: boolean;
  grapple: boolean;
}

const flatten = (vector: Vec3): Vec3 => normalizeVec3([vector[0], 0, vector[2]]);
const ZERO: Vec3 = [0, 0, 0];

export class DuelBot {
  tier: BotTier;
  /** Adaptive offset inside the tier, in [-adaptLimit, adaptLimit]. */
  adapt = 0;
  intent: BotIntent = 'idle';
  readonly perception: BotPerception;
  readonly aim: BotAim;
  readonly tactics: BotTactics;
  readonly moves = new MoveVariety();
  readonly graph: NavGraph;
  readonly navigator: BotNavigator;
  policy: MacroPolicyWeights | null;
  private readonly observation = new Float32Array(OBSERVATION_SIZE);
  // adaptive layer
  private hitRate: number = BOT_TUNING.neutralHitRate;
  private windowTicks = 0;
  private lastShotsFired = 0;
  private lastShotsHit = 0;
  // target and motor state
  targetIndex = -1;
  private strafeSign = 1;
  private nextStrafeTick = 0;
  private slideTicks = 0;
  private crouchTicks = 0;
  private jumpQueued = false;
  private wallKickTicks = 0;
  private grappleAim: Aim | null = null;
  private grappleTicks = 0;
  private grappleIntervalTicks = 0;
  private grappleEdge = -1;
  private grappleStartTick = -1;
  private grappleShots = 0;
  private pathFailures = 0;
  private currentNode = -1;
  private readonly unreachable = new Map<number, number>();
  private slingshotArmed = false;
  private detonateTicks = 0;
  private chargeIntervalTicks = 0;
  private siegeIntervalTicks = 0;
  private slotLockTicks = 0;
  private progressMark: Vec3 = [0, 0, 0];
  private progressTicks = 0;
  private stuckStreak = 0;
  private unstickTicks = 0;
  private replanTick = 0;
  goalNode = -1;
  private goalPoint: Vec3 | null = null;
  /** Wants to move this tick (for stuck accounting). */
  wantsToMove = false;
  // cover and re-peek
  coverNode = -1;
  /** Where the bot is hiding: a sampled cover point or the cover node's position. */
  private coverPoint: Vec3 | null = null;
  /** The last sampled cover point, offered as variant `COVER_POINT_VARIANT + index`. */
  private sampledCover: { variant: number; point: Vec3 } | null = null;
  /** Where the bot stood when it broke for cover: the exit it came in by. */
  private coverEntry: Vec3 | null = null;
  private coverReachedTick = -1;
  /** Tick until which the bot holds a reached perch as overwatch before moving on. */
  private overwatchUntilTick = -1;
  /** Fewer than a handful of nodes reachable on foot: breach edges count as ways out. */
  private trapped = false;
  /** Nodes reachable when walls the bot can blow count as doors (breach tiers only). */
  private breachReach: Uint8Array | null = null;
  private breachReachBuffer = new Uint8Array(0);
  private rePeekNode = -1;
  private breakAnsweredTick = -1;
  /** A sampled re-peek spot (walked to in a straight line), and the last one offered. */
  private rePeekPoint: Vec3 | null = null;
  private rePeekHeading: Vec3 | null = null;
  private sampledPeek: { variant: number; point: Vec3 } | null = null;
  // breach execution
  private breachEdge = -1;
  private breachAttempts = 0;
  private breachStartTick = -1;
  /** The last breach edge the bot got through (each crossing counts once). */
  private traversedEdge = -1;
  // splash into carbine finish
  private rocketFiredTick = -1000;
  private lastHitOnTarget = -1000;
  // portal flank
  private portalStage = 0;
  private portalStartTick = -1;
  private portalTargets: [Vec3, Vec3] | null = null;
  // barks
  private readonly barkTicks = new Map<BotBark, number>();
  // decisions cached between 5 Hz evaluations
  private breachPlan: { edge: number; goal: number; saving: number; tick: number } | null = null;
  private lastHp = 0;
  /** Counters for verification and the HUD. */
  readonly stats = {
    thinkTicks: 0,
    breachShots: 0,
    breachesOpened: 0,
    breachTraversals: 0,
    splashFinishes: 0,
    slingshots: 0,
    portalFlanks: 0,
    coverRetreats: 0,
    rePeeks: 0,
    stuckRecoveries: 0,
    dodges: 0,
  };

  constructor(
    private readonly world: BotWorld,
    readonly index: number,
    options: DuelBotOptions = {}
  ) {
    this.tier = BOT_TIERS[options.tier ?? DEFAULT_BOT_TIER];
    this.policy = options.policy ?? null;
    this.perception = new BotPerception(world, index);
    this.aim = new BotAim(index, world.seed);
    this.tactics = new BotTactics(index, world.seed);
    this.graph = buildNavGraph(world);
    this.navigator = new BotNavigator(this.graph, (from, to) => this.clear(from, to));
  }

  setTier(tier: BotTierId) {
    this.tier = BOT_TIERS[tier];
  }

  /** Host migration: a new host seeds the bot from the room's copy of its tier and adaptation. */
  adopt(tier: BotTierId, adapt: number) {
    this.setTier(tier);
    this.adapt = clamp(adapt, -BOT_TUNING.adaptLimit, BOT_TUNING.adaptLimit);
  }

  /** New map: forget the fight and the damaged graph, keep the tier and adaptation. */
  reset() {
    this.intent = 'idle';
    this.windowTicks = 0;
    this.lastShotsFired = this.lastShotsHit = 0;
    this.perception.reset();
    this.aim.release();
    this.tactics.reset(this.world.tick);
    this.breakAnsweredTick = -1;
    this.navigator.reset();
    this.targetIndex = -1;
    this.grappleAim = null;
    this.grappleTicks = this.grappleIntervalTicks = this.detonateTicks = 0;
    this.chargeIntervalTicks = this.siegeIntervalTicks = this.slotLockTicks = 0;
    this.progressTicks = this.stuckStreak = this.unstickTicks = 0;
    this.goalNode = -1;
    this.goalPoint = null;
    this.coverNode = this.rePeekNode = this.breachEdge = this.traversedEdge = -1;
    this.breachPlan = null;
    this.portalStage = 0;
  }

  private random(bucket: number, salt: number) {
    return hashUnit3(this.index, bucket, salt, this.world.seed);
  }

  private get tick() {
    return this.world.tick;
  }

  clear(from: Vec3, to: Vec3) {
    const offset = subtractVec3(to, from);
    const distance = lengthVec3(offset);
    return distance < 0.5 || this.world.field.raycast(from, scaleVec3(offset, 1 / distance), distance - 0.3) === null;
  }

  /** Hearing, blasts on the graph, and hits the bot lands. Called for every simulation event. */
  observe(event: V4SimEvent) {
    const self = this.world.players[this.index];
    if (!self) return;
    this.perception.observe(event, self);
    const combat = event as CombatEvent;
    if (combat.kind === 'explosion') {
      this.navigator.markDisturbed(combat.position, combat.radius);
      if (combat.owner === this.index && this.breachEdge >= 0 && distanceVec3(combat.position, edgePointOf(this.graph, this.breachEdge)) < 3) this.breachAttempts++;
    } else if (combat.kind === 'damage' && combat.attacker === this.index && combat.victim === this.targetIndex) this.lastHitOnTarget = this.tick;
  }

  private bark(bark: BotBark) {
    const last = this.barkTicks.get(bark) ?? -100000;
    if (this.tick - last < BOT_TUNING.barkCooldownSec * 60) return;
    this.barkTicks.set(bark, this.tick);
    const self = this.world.players[this.index];
    this.world.emitCombat({ kind: 'bot_bark', player: this.index, bark, position: copyVec3(self.mover.position), tick: this.tick });
  }

  // ---------------------------------------------------------------- adaptive layer
  private adjust(self: V4PlayerRuntime) {
    const enemies = this.world.players.filter((player) => this.world.isEnemy(this.index, player.index));
    const opponent = enemies.find((player) => !player.isBot) ?? enemies[0];
    if (!opponent || this.world.match.phase !== 'live') return;
    if (++this.windowTicks < ticksFor(BOT_TUNING.adjustWindowSec)) return;
    this.windowTicks = 0;
    const fired = opponent.shotsFired - this.lastShotsFired;
    const hit = opponent.shotsHit - this.lastShotsHit;
    this.lastShotsFired = opponent.shotsFired;
    this.lastShotsHit = opponent.shotsHit;
    if (fired > 0) this.hitRate += (clamp(hit / fired, 0, 1) - this.hitRate) * 0.25;
    const lead = this.world.match.scores[opponent.team] - this.world.match.scores[self.team];
    const target = clamp((this.hitRate - BOT_TUNING.neutralHitRate) * 0.4 + lead * 0.02, -BOT_TUNING.adaptLimit, BOT_TUNING.adaptLimit);
    this.adapt += clamp(target - this.adapt, -BOT_TUNING.maxStepPerWindow, BOT_TUNING.maxStepPerWindow);
  }

  /** The tier with the adaptive nudge applied (reaction and focus only). */
  private effectiveTier(): BotTier {
    if (this.adapt === 0) return this.tier;
    const scale = 1 - this.adapt;
    return {
      ...this.tier,
      reactionSec: Math.max(0.2, this.tier.reactionSec * scale),
      focusInitialDeg: this.tier.focusInitialDeg * (1 - 2 * this.adapt),
      focusFloorDeg: this.tier.focusFloorDeg * (1 - 2 * this.adapt),
    };
  }

  // ---------------------------------------------------------------- threats (perception-gated)
  private findThreat(self: V4PlayerRuntime, tier: BotTier): Threat | null {
    const world = this.world;
    const position = self.mover.position;
    const center = bodyCenter(self.mover);
    for (const charge of world.combat.charges) {
      // A stuck charge is visible on the wall; only one within reach matters.
      if (charge.armed && world.isEnemy(this.index, charge.owner) && distanceVec3(charge.position, center) < 3.8 && this.perception.clear(eyePosition(self.mover), charge.position)) return { away: flatten(subtractVec3(center, charge.position)), jump: true, grapple: true };
    }
    for (const warning of world.fracture.collapseWarnings()) {
      if (warning.position[1] > position[1] - 1 && Math.hypot(warning.position[0] - position[0], warning.position[2] - position[2]) < 4) return { away: flatten(subtractVec3(center, warning.position)), jump: false, grapple: true };
    }
    if (tier.dodgeChance > 0) {
      for (const projectile of world.combat.projectiles) {
        if (!world.isEnemy(this.index, projectile.owner)) continue;
        const offset = subtractVec3(center, projectile.position);
        const squared = dotVec3(projectile.velocity, projectile.velocity);
        const time = squared > 1 ? dotVec3(offset, projectile.velocity) / squared : -1;
        if (time <= 0 || time > 0.6) continue;
        const miss = addScaledVec3(offset, projectile.velocity, -time);
        if (lengthVec3(miss) > 2.2) continue;
        // Only a shell it has watched for its reaction time, and only at the tier's rate.
        if (!this.perception.projectileNoticed(projectile, tier.reactionSec)) continue;
        if (this.random(projectile.id, 21) > tier.dodgeChance) continue;
        let side = flatten([-projectile.velocity[2], 0, projectile.velocity[0]]);
        if (dotVec3(side, miss) < 0) side = scaleVec3(side, -1);
        return { away: side, jump: true, grapple: false };
      }
    }
    // The bay: never walk off the seawall.
    for (const [dx, dz] of [[1.2, 0], [-1.2, 0], [0, 1.2], [0, -1.2]] as const) {
      if (isBayWater(position[0] + dx, position[2] + dz) && !isBayWater(position[0], position[2])) return { away: [-Math.sign(dx), 0, -Math.sign(dz)], jump: false, grapple: false };
    }
    if (isBayWater(position[0], position[2])) return { away: [0, 0, 1], jump: true, grapple: true };
    return null;
  }

  // ---------------------------------------------------------------- weapons
  private slotOf(self: V4PlayerRuntime, weapon: V4WeaponId): LoadoutSlot | null {
    return self.loadout.primary === weapon ? 'primary' : self.loadout.secondary === weapon ? 'secondary' : null;
  }

  private ammoIn(self: V4PlayerRuntime, slot: LoadoutSlot | null) {
    return slot ? self.ammo[slot]?.current ?? 1 : 0;
  }

  private select(self: V4PlayerRuntime, input: V4PlayerInput, slot: LoadoutSlot | null) {
    if (!slot || slot === self.activeSlot || this.slotLockTicks > 0) return false;
    input.selectSlot = slot;
    this.slotLockTicks = ticksFor(0.5);
    return true;
  }

  private chooseSlot(self: V4PlayerRuntime, distance: number, targetAirborne: boolean, targetHurt: boolean): LoadoutSlot {
    const rocket = this.slotOf(self, 'rocket_launcher');
    const carbine = this.slotOf(self, 'kinetic_carbine');
    // Rocket splash, then the carbine finishes a hurt target before it can recover (Level 4).
    if (this.tier.advancedPlays && rocket && carbine && this.tick - this.rocketFiredTick < 90 && targetHurt && this.ammoIn(self, carbine) > 0) return carbine;
    let preference: V4WeaponId[];
    if (targetAirborne && distance < 30) preference = ['rocket_launcher', 'kinetic_carbine'];
    else if (distance < 7) preference = ['thermal_cutter', 'kinetic_carbine', 'rocket_launcher'];
    else if (distance < 24 && (this.tier.advancedPlays || this.random(Math.floor(this.tick / 180), 31) < 0.5)) preference = ['rocket_launcher', 'kinetic_carbine', 'frag_mortar'];
    else preference = ['kinetic_carbine', 'frag_mortar', 'rocket_launcher'];
    for (const weapon of preference) {
      const slot = this.slotOf(self, weapon);
      if (slot && this.ammoIn(self, slot) > 0) return slot;
    }
    for (const weapon of ['kinetic_carbine', 'rocket_launcher', 'frag_mortar', 'thermal_cutter'] as V4WeaponId[]) {
      const slot = this.slotOf(self, weapon);
      if (slot) return slot;
    }
    return self.activeSlot;
  }

  /** Pull the trigger the way the weapon needs: a fresh press, a burst, or a held beam. */
  private trigger(self: V4PlayerRuntime, weapon: V4WeaponId, distance: number, onTarget: boolean) {
    const slot = self.activeSlot;
    if (self.drawTicks > 0 || (self.ammo[slot]?.current ?? 1) <= 0) {
      if ((self.ammo[slot]?.current ?? 1) <= 0) this.bark('reloading');
      return false;
    }
    if (weapon === 'kinetic_carbine') return this.aim.carbineTrigger(this.tick, self.shotsFired, onTarget);
    if (!onTarget) return false;
    if (weapon === 'thermal_cutter') return distance < WEAPON_TUNING.cutter.range && self.cutter.heatSec < 1.3 && self.cutter.lockTicks === 0;
    if (weapon === 'rocket_launcher' || weapon === 'frag_mortar') return !self.held.fire && self.cooldownTicks[slot] === 0;
    return false;
  }

  // ---------------------------------------------------------------- aim helpers
  /** Look at a fixed point with the tier's spring (pre-aim, siege, breach). */
  private lookAt(point: Vec3, eye: Vec3, tier: BotTier, precise: boolean) {
    const aim = aimAlong(subtractVec3(point, eye));
    this.aim.step(this.tick, aim, 0.03, tier, precise);
    return aim;
  }

  private lookAlong(direction: Vec3, tier: BotTier) {
    if (lengthVec3(direction) < 0.1) return;
    this.aim.step(this.tick, { yaw: aimAlong(direction).yaw, pitch: 0 }, 0.05, tier, false);
  }

  /** Engage a visible target: weapon, aim, trigger. Returns the target distance. */
  private fight(self: V4PlayerRuntime, memory: EnemyMemory, input: V4PlayerInput, tier: BotTier, tookDamage: boolean) {
    const target = this.world.players[memory.index];
    const eye = eyePosition(self.mover);
    const perceived = this.perception.perceived(memory);
    const velocity = this.perception.perceivedVelocity(memory);
    const distance = distanceVec3(eye, perceived);
    const mobile = !target.mover.grounded || target.mover.grapple.active || target.mover.sliding;
    const hurt = target.shield <= 0 && target.hp < 75;
    const airborne = target.mover.airborneSec >= WEAPON_TUNING.airshot.minAirborneSec;
    const wanted = this.chooseSlot(self, distance, airborne, hurt);
    if (wanted !== self.activeSlot && this.select(self, input, wanted) && this.tier.advancedPlays && this.tick - this.rocketFiredTick < 90) this.stats.splashFinishes++;
    const weapon = self.loadout[self.activeSlot];
    const feetY = perceived[1] - 0.9;
    const { point, aim: solved } = aimPointFor(weapon, eye, perceived, velocity, feetY, target.mover.grounded, this.aim.leadScale(this.tick, tier), tier.level >= 2, (x, z) => this.world.groundHeightAt(x, z));
    let aimPoint = point;
    let solution = solved;
    if (this.aim.courtesyActive && weapon === 'kinetic_carbine') {
      aimPoint = this.aim.courtesyPoint(eye, point);
      solution = aimAlong(subtractVec3(aimPoint, eye));
    }
    this.aim.updateFocus(this.tick, velocity, horizontalSpeed(self.mover), tookDamage, tier);
    const halfWidth = Math.atan2(APEX_TUNING.halfWidth + 0.05, Math.max(1, distance));
    if (!solution) {
      this.aim.step(this.tick, aimAlong(subtractVec3(perceived, eye)), halfWidth, tier, true);
      return distance;
    }
    const focus = this.aim.effectiveFocusRad(distance, mobile);
    const drift = this.aim.driftOffset(this.tick, focus);
    const desired: Aim = { yaw: solution.yaw + drift.yaw, pitch: solution.pitch + drift.pitch };
    this.aim.step(this.tick, desired, halfWidth, tier, true);
    const onTarget = this.aim.onTarget(this.tick, desired, halfWidth, tier);
    if (!input.selectSlot) {
      input.fire = this.trigger(self, weapon, distance, onTarget);
      if (input.fire && weapon === 'rocket_launcher' && !self.held.fire) this.rocketFiredTick = this.tick;
    }
    return distance;
  }

  // ---------------------------------------------------------------- movement helpers
  /** The wanted direction, bent around anything solid right ahead. */
  private steer(self: V4PlayerRuntime, wanted: Vec3): Vec3 {
    if (lengthVec3(wanted) < 0.1) return [0, 0, 0];
    const yaw = aimAlong(wanted).yaw;
    const chest: Vec3 = [self.mover.position[0], self.mover.position[1] + 1.0, self.mover.position[2]];
    for (const offset of [0, 0.6 * this.strafeSign, -0.6 * this.strafeSign, 1.3 * this.strafeSign, -1.3 * this.strafeSign]) {
      const direction = forwardFlat(yaw + offset);
      if (!this.world.field.raycast(chest, direction, 1.6)) return direction;
    }
    return flatten(wanted);
  }

  /** A surface up and along `yaw` worth hooking. */
  private findAnchor(self: V4PlayerRuntime, yaw: number): Aim | null {
    const eye = eyePosition(self.mover);
    for (const pitch of [0.55, 0.75, 0.35]) {
      for (const offset of [0, 0.45, -0.45, 0.9, -0.9]) {
        const hit = this.world.field.raycast(eye, viewDirection(yaw + offset, pitch), APEX_TUNING.grappleRange - 1);
        if (hit && hit.distance >= 6) return { yaw: yaw + offset, pitch };
      }
    }
    return null;
  }

  private requestGrapple(self: V4PlayerRuntime, direction: Vec3) {
    if (this.grappleIntervalTicks > 0 || this.grappleTicks > 0 || this.grappleAim || self.mover.grapple.active) return;
    const anchor = this.findAnchor(self, aimAlong(direction).yaw);
    if (!anchor) return;
    this.grappleAim = anchor;
    this.grappleIntervalTicks = ticksFor(2.5);
  }

  /** Human strafe cadence: change side on a skewed 0.35 to 1.4 s draw, with slides and hops mixed in. */
  private strafe(self: V4PlayerRuntime, input: V4PlayerInput, toward: Vec3, tookDamage: boolean, enemyAiming: boolean) {
    const tier = this.tier;
    const evasive = tier.level >= 3 && (tookDamage || enemyAiming) && this.tick >= this.nextStrafeTick - 18;
    if (this.tick >= this.nextStrafeTick || evasive) {
      const [low, high] = tier.strafeIntervalSec;
      const options: { kind: CombatMove; bucket: number; weight: number }[] = [];
      const draw = this.random(this.moves.history.length, 71);
      // Skewed toward short intervals, with the occasional long hold.
      const interval = low + (high - low) * Math.pow(draw, 1.7);
      const bucket = Math.min(3, Math.floor((interval - low) / ((high - low) / 4)));
      options.push({ kind: 'strafe_flip', bucket, weight: 1 });
      options.push({ kind: 'strafe_hold', bucket, weight: tier.level >= 2 ? 0.45 : 0.2 });
      const speed = horizontalSpeed(self.mover);
      if (tier.slideBreakChance > 0 && speed > APEX_TUNING.slideMinStartSpeed - 0.5) options.push({ kind: 'crouch_slide', bucket: 0, weight: tier.slideBreakChance * 3 });
      if (tier.level >= 2) options.push({ kind: 'jump_strafe', bucket: 0, weight: 0.12 * tier.level });
      if (tier.advancedPlays && speed > 4) options.push({ kind: 'slide_hop', bucket: 0, weight: 0.5 });
      if (tier.advancedPlays && this.wallBeside(self) !== 0) options.push({ kind: 'wall_kick', bucket: 0, weight: 0.6 });
      if (tier.level >= 3) options.push({ kind: 'crouch_peek', bucket: 0, weight: 0.15 });
      const move = this.moves.choose(this.tick, options, this.random(this.moves.history.length, 73));
      this.nextStrafeTick = this.tick + Math.max(12, Math.round(interval * 60));
      switch (move.kind) {
        case 'strafe_flip':
          this.strafeSign = -this.strafeSign;
          break;
        case 'strafe_hold':
          break;
        case 'crouch_slide':
          this.strafeSign = -this.strafeSign;
          this.slideTicks = 30;
          break;
        case 'jump_strafe':
          this.strafeSign = -this.strafeSign;
          this.jumpQueued = true;
          break;
        case 'slide_hop':
          this.slideTicks = 14;
          this.jumpQueued = true;
          break;
        case 'wall_kick':
          this.strafeSign = this.wallBeside(self) || this.strafeSign;
          this.wallKickTicks = 24;
          break;
        case 'crouch_peek':
          this.crouchTicks = 20;
          break;
      }
      if (evasive) this.stats.dodges++;
    }
    const side = scaleVec3([-toward[2], 0, toward[0]], this.strafeSign);
    return side;
  }

  /** +1 / -1 when a wall is within reach on the bot's right / left, else 0. */
  private wallBeside(self: V4PlayerRuntime) {
    const chest: Vec3 = [self.mover.position[0], self.mover.position[1] + 1, self.mover.position[2]];
    const right = rightFlat(this.aim.yaw);
    if (this.world.field.raycast(chest, right, 1.1)) return 1;
    if (this.world.field.raycast(chest, scaleVec3(right, -1), 1.1)) return -1;
    return 0;
  }

  // ---------------------------------------------------------------- path following
  private nodePos(node: number) {
    return nodePosition(this.graph, node);
  }

  private planTo(self: V4PlayerRuntime, goal: number, allowBreach: boolean) {
    if (goal < 0) return;
    const start = this.navigator.nearestNode(self.mover.position);
    this.goalNode = goal;
    this.goalPoint = this.nodePos(goal);
    this.navigator.beginSearch(start, goal, { allowBreach: allowBreach && this.tier.breachShortcuts && this.canBreach(self), allowGrapple: true });
    this.replanTick = this.tick + ticksFor(BOT_TUNING.replanSec * 4);
  }

  private canBreach(self: V4PlayerRuntime) {
    const rocket = this.slotOf(self, 'rocket_launcher');
    const mortar = this.slotOf(self, 'frag_mortar');
    return (rocket !== null && this.ammoIn(self, rocket) > 0) || (mortar !== null && this.ammoIn(self, mortar) > 0) || this.slotOf(self, 'thermal_cutter') !== null || self.c4Slots.some((slot) => slot.chargeId < 0 && slot.rechargeTicks === 0);
  }

  /** Follow the current path. Returns the wanted move direction. */
  private followPath(self: V4PlayerRuntime, input: V4PlayerInput, tier: BotTier, look: boolean): Vec3 {
    const navigator = this.navigator;
    const position = self.mover.position;
    if (navigator.isSearching) {
      if (navigator.continueSearch(this.tick) && !navigator.lastSearchFound && this.goalNode >= 0) {
        // No route: remember, and let tactics pick something else.
        this.unreachable.set(this.goalNode, this.tick + ticksFor(30));
        this.goalNode = -1;
        this.tactics.complete();
      }
      const toward = this.goalPoint ? flatten(subtractVec3(this.goalPoint, position)) : ZERO;
      if (look) this.lookAlong(toward, tier);
      return toward;
    }
    let edge = navigator.currentEdge;
    if (edge < 0) {
      if (!this.goalPoint) return ZERO;
      const toward = subtractVec3(this.goalPoint, position);
      if (Math.hypot(toward[0], toward[2]) < 1.2) return ZERO;
      if (look) this.lookAlong(toward, tier);
      return flatten(toward);
    }
    const graph = this.graph;
    // Skip ahead when the node after next is in plain walking view.
    if (this.tick % 10 === 0 && navigator.pathIndex + 1 < navigator.path.length) {
      const next = navigator.path[navigator.pathIndex + 1];
      if (graph.edgeKind[edge] === 0 && graph.edgeKind[next] === 0) {
        const after = this.nodePos(graph.edgeTo[next]);
        if (Math.abs(after[1] - position[1]) < 1 && horizontalDistance(after, position) < 12 && this.clear([position[0], position[1] + 1, position[2]], [after[0], after[1] + 1, after[2]])) {
          navigator.pathIndex++;
          edge = next;
        }
      }
    }
    const kind = graph.edgeKind[edge];
    const to = this.nodePos(graph.edgeTo[edge]);
    const from = this.nodePos(graph.edgeFrom[edge]);
    if (kind === EDGE_BREACH && !navigator.opened[edge]) return this.executeBreach(self, input, edge, from, to, tier);
    if (kind === EDGE_GRAPPLE) return this.executeGrapple(self, input, edge, from, to, tier);
    if (navigator.dirty[edge]) {
      navigator.dirty[edge] = 0;
      if (kind !== EDGE_DROP && !this.clear([from[0], from[1] + 1, from[2]], [to[0], to[1] + 1, to[2]])) this.failEdge(edge, 20);
    }
    let offset = subtractVec3(to, position);
    let horizontal = Math.hypot(offset[0], offset[2]);
    if (kind === EDGE_BREACH) {
      // Through the hole, not the wall beside it: line up on the blown point until past it.
      const hole = edgePointOf(graph, edge);
      const along = subtractVec3(to, from);
      const passed = dotVec3(subtractVec3(position, hole), along) > 0;
      // A blown hole is rarely door-height: duck through it rather than stand against the lintel.
      if (self.mover.grounded && horizontalDistance(position, hole) < 1.8) this.crouchTicks = Math.max(this.crouchTicks, 6);
      if (passed && horizontalDistance(position, hole) > 0.5 && this.traversedEdge !== edge) {
        this.traversedEdge = edge;
        this.stats.breachTraversals++;
      }
      if (!passed && horizontalDistance(position, hole) > 0.6) {
        const toward = flatten(subtractVec3(hole, position));
        if (look) this.lookAlong(toward, tier);
        if (hole[1] - position[1] > APEX_TUNING.stepHeight + 0.05 && horizontalDistance(position, hole) < 2 && self.mover.grounded && !self.held.jump) input.jump = true;
        return toward;
      }
    }
    // A rise over step height (a sill, a blown hole's lip, a porch): jump into the mantle.
    if (offset[1] > APEX_TUNING.stepHeight + 0.05 && horizontal < 2.4 && self.mover.grounded && !self.held.jump) input.jump = true;
    if (horizontal < 1.1 && Math.abs(offset[1]) < 1.8) {
      navigator.pathIndex++;
      this.breachEdge = -1;
    }
    const toward = flatten(offset);
    if (look) this.lookAlong(toward, tier);
    return toward;
  }

  private executeGrapple(self: V4PlayerRuntime, input: V4PlayerInput, edge: number, from: Vec3, to: Vec3, tier: BotTier): Vec3 {
    const position = self.mover.position;
    const navigator = this.navigator;
    if (Math.abs(position[1] - to[1]) < 1.2 && horizontalDistance(position, to) < 2.5) {
      navigator.pathIndex++;
      this.grappleEdge = -1;
      return flatten(subtractVec3(to, position));
    }
    const anchor = edgePointOf(this.graph, edge);
    if (this.grappleEdge !== edge) {
      if (self.mover.grounded && horizontalDistance(position, from) > 1.5) {
        const toward = flatten(subtractVec3(from, position));
        this.lookAlong(toward, tier);
        return toward;
      }
      this.grappleEdge = edge;
      this.grappleStartTick = this.tick;
      this.grappleShots = 0;
      this.slingshotArmed = tier.advancedPlays;
    }
    const elapsed = this.tick - this.grappleStartTick;
    // Back on the ground below after trying, or out of time: this rope does not work from here.
    const fellBack = this.grappleShots > 0 && elapsed > 50 && self.mover.grounded && !self.mover.grapple.active && position[1] < to[1] - 1.5;
    if (fellBack || elapsed > ticksFor(4.5) || (this.grappleShots === 0 && elapsed > ticksFor(1.5))) {
      this.failEdge(edge, 25);
      this.grappleEdge = -1;
      return ZERO;
    }
    // Fire, or re-fire in the air (misses cost nothing), whenever no rope is out below the top.
    if (!self.mover.grapple.active && !this.grappleAim && this.grappleTicks === 0 && !self.held.grapple && position[1] < to[1] - 0.6 && this.grappleShots < 3) {
      const eye = eyePosition(self.mover);
      const offset = subtractVec3(anchor, eye);
      const span = lengthVec3(offset);
      const hit = this.world.field.raycast(eye, scaleVec3(offset, 1 / span), span + 1.5);
      if (hit && distanceVec3(hit.point, anchor) < 2 && hit.distance >= APEX_TUNING.grappleMinAnchorDistance && hit.distance <= APEX_TUNING.grappleRange - 0.5) {
        this.grappleAim = aimAlong(offset);
        this.grappleShots++;
      } else if (self.mover.grounded) return flatten(subtractVec3(from, position));
    }
    // Hold the rope to the top, then (Level 4) jump off the release for a slingshot.
    if (self.mover.grapple.active && position[1] < to[1] + 0.5) this.grappleTicks = Math.max(this.grappleTicks, 2);
    if (this.slingshotArmed && !self.mover.grapple.active && this.grappleShots > 0 && elapsed > 20 && position[1] > to[1] - 2.2 && self.mover.velocity[1] > -1) {
      input.jump = !self.held.jump;
      this.slingshotArmed = false;
      this.stats.slingshots++;
    }
    return flatten(subtractVec3(to, position));
  }

  /** An edge failed in use: avoid it for a while, re-plan, and give up on the goal after three. */
  private failEdge(edge: number, seconds: number) {
    this.navigator.blockedUntil[edge] = this.tick + ticksFor(seconds);
    this.replanTick = this.tick;
    if (++this.pathFailures >= 3 && this.goalNode >= 0) {
      this.unreachable.set(this.goalNode, this.tick + ticksFor(30));
      this.goalNode = -1;
      this.navigator.clearPath();
      this.tactics.complete();
    }
  }

  /** A goal the bot can plausibly reach: same component, not recently failed. */
  private reachable(node: number, throughWalls = false) {
    if (node < 0) return false;
    const until = this.unreachable.get(node);
    if (until !== undefined && until > this.tick) return false;
    if (throughWalls && this.breachReach) return this.currentNode < 0 || this.breachReach[node] === 1;
    const reach = this.navigator.reachableFrom;
    return this.currentNode < 0 || reach.length === 0 || reach[node] === 1;
  }

  /**
   * Blow the wall a breach edge goes through, then walk on. Rocket from a safe stand-off, the
   * cutter up close, or a thrown charge.
   */
  private executeBreach(self: V4PlayerRuntime, input: V4PlayerInput, edge: number, from: Vec3, to: Vec3, tier: BotTier): Vec3 {
    const navigator = this.navigator;
    const position = self.mover.position;
    const eye = eyePosition(self.mover);
    if (this.breachEdge !== edge) {
      this.breachEdge = edge;
      this.breachAttempts = 0;
      this.breachStartTick = this.tick;
    }
    this.intent = 'breach';
    // Blow a door, not a window: centre the blast about 0.9 m over the higher floor, then (if the
    // gap is still too small) a little higher or lower on the next attempts.
    const wall = edgePointOf(this.graph, edge);
    const floor = Math.max(from[1], to[1]);
    const point: Vec3 = [wall[0], floor + 0.9 + BREACH_AIM_OFFSETS_M[this.breachAttempts % BREACH_AIM_OFFSETS_M.length], wall[2]];
    // Open means a crouched body fits: clear at the shins, the chest and the head over the higher
    // floor, at both shoulders as well as the middle.
    const across = normalizeVec3([to[2] - from[2], 0, from[0] - to[0]]);
    const open = () => BREACH_CLEARANCE_SIDE_M.every((side) => BREACH_CLEARANCE_M.every((height) =>
      this.clear([from[0] + across[0] * side, floor + height, from[2] + across[2] * side], [to[0] + across[0] * side, floor + height, to[2] + across[2] * side])));
    if ((this.tick % 12 === 0 || navigator.dirty[edge]) && open()) {
      navigator.dirty[edge] = 0;
      navigator.opened[edge] = 1;
      // The way back is open too.
      for (let other = this.graph.edgeStart[this.graph.edgeTo[edge]]; other < this.graph.edgeStart[this.graph.edgeTo[edge] + 1]; other++) if (this.graph.edgeTo[other] === this.graph.edgeFrom[edge]) navigator.opened[other] = 1;
      this.stats.breachesOpened++;
      return flatten(subtractVec3(to, position));
    }
    if (this.breachAttempts >= BOT_TUNING.breachAttempts || this.tick - this.breachStartTick > ticksFor(BOT_TUNING.breachGiveUpSec)) {
      this.failEdge(edge, 20);
      this.breachEdge = -1;
      return ZERO;
    }
    const distance = distanceVec3(eye, point);
    const rocket = this.slotOf(self, 'rocket_launcher');
    const mortar = this.slotOf(self, 'frag_mortar');
    const cutter = this.slotOf(self, 'thermal_cutter');
    const launcher = rocket && this.ammoIn(self, rocket) > 0 ? rocket : mortar && this.ammoIn(self, mortar) > 0 ? mortar : null;
    const chargeReady = this.chargeIntervalTicks === 0 && self.c4Slots.some((slot) => slot.chargeId < 0 && slot.rechargeTicks === 0);
    const away = flatten(subtractVec3(position, point));
    if (launcher) {
      if (distance < 5.5) return away;
      if (distance > 14) return flatten(subtractVec3(point, position));
      if (this.select(self, input, launcher)) return ZERO;
      const aim = launcher === mortar ? ballisticAim(eye, point, WEAPON_TUNING.mortar.speed, WEAPON_TUNING.mortar.gravity) : aimAlong(subtractVec3(point, eye));
      if (!aim) return ZERO;
      this.aim.step(this.tick, aim, 0.03, tier, true);
      if (this.aim.angularError(aim) < 0.03 && self.drawTicks === 0 && !self.held.fire && self.cooldownTicks[self.activeSlot] === 0 && !input.selectSlot) {
        input.fire = true;
        this.stats.breachShots++;
        this.bark('breaching');
      }
      return ZERO;
    }
    if (cutter && distance < WEAPON_TUNING.cutter.range - 2) {
      if (this.select(self, input, cutter)) return ZERO;
      // Sweep a door: up and down across the wall.
      const sweep = Math.sin(this.tick * 0.12) * 0.7;
      const aim = aimAlong(subtractVec3([point[0], point[1] + sweep, point[2]], eye));
      this.aim.step(this.tick, aim, 0.05, tier, true);
      input.fire = self.cutter.heatSec < 1.3 && self.cutter.lockTicks === 0;
      if (this.tick % 30 === 0) this.stats.breachShots++;
      return distance > 3 ? flatten(subtractVec3(point, position)) : ZERO;
    }
    if (chargeReady && distance < 12) {
      const aim = ballisticAim(eye, point, WEAPON_TUNING.breachCharge.throwSpeed, WEAPON_TUNING.breachCharge.gravity);
      if (aim) {
        this.aim.step(this.tick, aim, 0.03, tier, true);
        if (this.aim.angularError(aim) < 0.04 && !self.held.breachCharge) {
          input.breachCharge = true;
          this.chargeIntervalTicks = ticksFor(4);
          this.stats.breachShots++;
          this.bark('breaching');
        }
      }
      return ZERO;
    }
    // Nothing to open it with: give up on this edge.
    this.failEdge(edge, 20);
    this.breachEdge = -1;
    return ZERO;
  }

  /** Room to pass crouched but not standing, just ahead or overhead. */
  private lowHeadroom(position: Vec3, moving: Vec3) {
    const field = this.world.field;
    const knees = APEX_TUNING.crouchHeight - 0.2;
    const head = APEX_TUNING.standHeight - 0.05;
    const direction = normalizeVec3(moving);
    if (field.raycast([position[0], position[1] + knees, position[2]], [0, 1, 0], head - knees) !== null) return true;
    return field.raycast([position[0], position[1] + knees, position[2]], direction, 0.9) === null && field.raycast([position[0], position[1] + head, position[2]], direction, 0.9) !== null;
  }

  private trackProgress(self: V4PlayerRuntime) {
    if (++this.progressTicks < BOT_TUNING.progressTicks) return;
    const moved = distanceVec3(self.mover.position, this.progressMark);
    this.progressMark = copyVec3(self.mover.position);
    this.progressTicks = 0;
    if (!this.wantsToMove || moved >= BOT_TUNING.progressM) {
      this.stuckStreak = 0;
      return;
    }
    this.stuckStreak++;
    this.stats.stuckRecoveries++;
    this.strafeSign = -this.strafeSign;
    this.unstickTicks = 24;
    const edge = this.navigator.currentEdge;
    if (edge >= 0 && this.graph.edgeKind[edge] !== EDGE_BREACH) this.failEdge(edge, 10);
    else this.replanTick = this.tick;
    if (this.stuckStreak >= 2) this.requestGrapple(self, forwardFlat(self.mover.yaw + (this.stuckStreak % 2 ? 0.8 : -0.8)));
  }

  // ---------------------------------------------------------------- facts and candidates
  private enemyAimingAtMe(self: V4PlayerRuntime, memory: EnemyMemory | null) {
    if (!memory?.visible) return false;
    const enemy = this.world.players[memory.index];
    const toMe = normalizeVec3(subtractVec3(bodyCenter(self.mover), eyePosition(enemy.mover)));
    return dotVec3(viewDirection(enemy.mover.yaw, enemy.mover.pitch), toMe) > Math.cos(0.08);
  }

  private threatEye(memory: EnemyMemory): Vec3 {
    if (memory.lastSeenTick >= 0 && memory.lastSeenTick >= memory.lastKnownTick - 1) return copyVec3(memory.lastSeenEye);
    return [memory.lastKnownPos[0], memory.lastKnownPos[1] + 1.62, memory.lastKnownPos[2]];
  }

  /** Killzone weighted sum over nearby nodes: hidden from the threat, close, not exposed on the way. */
  /**
   * Killzone-style hiding spot search: sample rings around the bot for a standable spot it can
   * run to in a straight line that the threat cannot see (head and chest), scored by the weighted
   * sum. Falls back to graph nodes when nothing close hides it.
   */
  private findCover(self: V4PlayerRuntime, memory: EnemyMemory): number {
    const sampled = this.sampleCoverPoint(self, memory);
    if (sampled) return sampled.variant;
    return this.findCoverNode(self, memory);
  }

  private sampleCoverPoint(self: V4PlayerRuntime, memory: EnemyMemory): { variant: number; point: Vec3 } | null {
    const position = self.mover.position;
    const eye = this.threatEye(memory);
    const warnings = this.world.fracture.collapseWarnings();
    const twist = this.random(this.perception.shieldBrokenTick, 0xc0) * ((Math.PI * 2) / COVER_DIRECTIONS);
    const found: { variant: number; point: Vec3; score: number }[] = [];
    for (let ring = 0; ring < COVER_RINGS_M.length; ring++) {
      const radius = COVER_RINGS_M[ring];
      for (let direction = 0; direction < COVER_DIRECTIONS; direction++) {
        const angle = twist + (direction / COVER_DIRECTIONS) * Math.PI * 2;
        const x = position[0] + Math.cos(angle) * radius;
        const z = position[2] + Math.sin(angle) * radius;
        // Standable floor within a step of the bot's height.
        const floorY = this.standHeight(x, z, position[1]);
        if (floorY === null) continue;
        const point: Vec3 = [x, floorY, z];
        const hidden = !this.clear(eye, [x, point[1] + 1.1, z]) && !this.clear(eye, [x, point[1] + 1.7, z]);
        if (!hidden) continue;
        // A straight run with no hurdle, and room to stand (or crouch) there.
        if (!this.straightRun(position, point)) continue;
        if (this.world.field.raycast([x, point[1] + 0.3, z], [0, 1, 0], 1.2)) continue;
        let score = 1 - 0.06 * radius;
        if (point[1] > eye[1] - 0.6) score += 0.2;
        if (distanceVec3(point, eye) < distanceVec3(position, eye) - 2) score -= 0.25;
        for (const warning of warnings) if (distanceVec3(warning.position, point) < 5) score -= 1;
        if (score > 0.3) found.push({ variant: COVER_POINT_VARIANT + ring * COVER_DIRECTIONS + direction, point, score });
      }
      // Levels 1 and 2 take the nearest ring that hides them; higher tiers weigh every ring.
      if (found.length && !this.tier.rePeekOtherExit) break;
    }
    found.sort((a, b) => b.score - a.score || a.variant - b.variant);
    if (this.tier.rePeekOtherExit) {
      // Prefer cover with a second exit to re-peek from (Killzone's hiding spot plus approach point).
      for (const candidate of found.slice(0, 4)) if (this.hasOtherExit(candidate.point, eye, position)) candidate.score += 0.35;
      found.sort((a, b) => b.score - a.score || a.variant - b.variant);
    }
    const best = found.length ? { variant: found[0].variant, point: found[0].point } : null;
    this.sampledCover = best;
    return best;
  }

  /** Is there an exposed spot a short run from `cover`, on the far side from where the bot comes in? */
  private hasOtherExit(cover: Vec3, eye: Vec3, from: Vec3) {
    const axis = flatten(subtractVec3(cover, eye));
    const lateral: Vec3 = [-axis[2], 0, axis[0]];
    const entrySide = Math.sign(dotVec3(subtractVec3(from, cover), lateral)) || 1;
    for (const radius of [1.8, 3.2]) {
      for (let direction = 0; direction < 8; direction++) {
        const angle = (direction / 8) * Math.PI * 2;
        const x = cover[0] + Math.cos(angle) * radius;
        const z = cover[2] + Math.sin(angle) * radius;
        if (Math.sign((x - cover[0]) * lateral[0] + (z - cover[2]) * lateral[2]) !== -entrySide) continue;
        const y = this.standHeight(x, z, cover[1]);
        if (y === null) continue;
        const exit: Vec3 = [x, y, z];
        if (this.clear(eye, [x, y + 1.1, z]) && this.clear(eye, [x, y + 1.6, z]) && this.straightRun(cover, exit)) return true;
      }
    }
    return false;
  }

  /** Floor height at (x, z) near `referenceY` (voxel floor or street), or null if not within a step. */
  private standHeight(x: number, z: number, referenceY: number): number | null {
    const voxel = this.world.field.raycast([x, referenceY + 1.4, z], [0, -1, 0], 3);
    const ground = this.world.groundHeightAt(x, z);
    const y = voxel ? Math.max(voxel.point[1], ground) : ground;
    return Math.abs(y - referenceY) <= 1.1 ? y : null;
  }

  /**
   * Can the bot run straight from `from` to `to` without a jump? Rays just above step height,
   * at the hip and at the head, the low one also at both shoulders.
   */
  private straightRun(from: Vec3, to: Vec3) {
    const offset = flatten(subtractVec3(to, from));
    const length = lengthVec3(offset);
    if (length < 0.1) return true;
    const side: Vec3 = [(-offset[2] / length) * 0.3, 0, (offset[0] / length) * 0.3];
    for (const [height, lateral] of STRAIGHT_RUN_RAYS) {
      const a: Vec3 = [from[0] + side[0] * lateral, from[1] + height, from[2] + side[2] * lateral];
      const b: Vec3 = [to[0] + side[0] * lateral, to[1] + height, to[2] + side[2] * lateral];
      if (!this.clear(a, b)) return false;
    }
    return true;
  }

  /**
   * Re-peek spot: within a short straight run of where the bot hides, with sight of the threat,
   * and (Level 3 and up) on the other side of the cover from where it ducked in.
   */
  private sampleRePeekPoint(self: V4PlayerRuntime, memory: EnemyMemory): { variant: number; point: Vec3 } | null {
    const position = self.mover.position;
    const eye = this.threatEye(memory);
    const entry = this.coverEntry ?? position;
    const axis = normalizeVec3(flatten(subtractVec3(position, eye)));
    const lateral: Vec3 = [-axis[2], 0, axis[0]];
    const entrySide = Math.sign(dotVec3(subtractVec3(entry, position), lateral)) || 1;
    const twist = this.random(this.coverReachedTick, 0xc1) * ((Math.PI * 2) / COVER_DIRECTIONS);
    let best: { variant: number; point: Vec3 } | null = null;
    let bestScore = -Infinity;
    for (let ring = 0; ring < COVER_RINGS_M.length; ring++) {
      const radius = COVER_RINGS_M[ring];
      for (let direction = 0; direction < COVER_DIRECTIONS; direction++) {
        const angle = twist + (direction / COVER_DIRECTIONS) * Math.PI * 2;
        const x = position[0] + Math.cos(angle) * radius;
        const z = position[2] + Math.sin(angle) * radius;
        const floorY = this.standHeight(x, z, position[1]);
        if (floorY === null) continue;
        const point: Vec3 = [x, floorY, z];
        if (!this.clear(eye, [x, point[1] + 1.6, z])) continue;
        if (!this.straightRun(position, point)) continue;
        // Stay hidden along the way, so the peek happens at the far end, not on the first step.
        let coveredRun = 0;
        for (const fraction of RE_PEEK_RUN_CHECKS) {
          const along: Vec3 = [position[0] + (x - position[0]) * fraction, position[1] + (point[1] - position[1]) * fraction + 1.1, position[2] + (z - position[2]) * fraction];
          if (!this.clear(eye, along)) coveredRun += 1 / RE_PEEK_RUN_CHECKS.length;
        }
        let score = -0.08 * radius + 0.45 * coveredRun;
        // The other exit means a real step across the threat's line, not a lean out the same edge.
        if (this.tier.rePeekOtherExit) score += clamp((-entrySide * dotVec3(subtractVec3(point, position), lateral)) / 1.5, -0.5, 1);
        if (point[1] > eye[1] - 0.6) score += 0.15;
        // Not straight back toward the threat.
        if (distanceVec3(point, eye) < distanceVec3(position, eye) - 2) score -= 0.3;
        if (score > bestScore) {
          bestScore = score;
          best = { variant: COVER_POINT_VARIANT + ring * COVER_DIRECTIONS + direction, point };
        }
      }
      if (best && (!this.tier.rePeekOtherExit || bestScore > 1.2)) break;
    }
    this.sampledPeek = best;
    return best;
  }

  private findCoverNode(self: V4PlayerRuntime, memory: EnemyMemory): number {
    const position = self.mover.position;
    const eye = this.threatEye(memory);
    const warnings = this.world.fracture.collapseWarnings();
    let best = -1,
      bestScore = -Infinity,
      checked = 0;
    for (const node of this.navigator.nodesNear(position, BOT_TUNING.coverSearchM)) {
      if (checked >= 12) break;
      const p = this.nodePos(node);
      if (Math.abs(p[1] - position[1]) > 2.5 || !this.reachable(node)) continue;
      const travel = horizontalDistance(p, position);
      if (travel < 1.5) continue;
      checked++;
      const hidden = !this.clear(eye, [p[0], p[1] + 1.1, p[2]]) && !this.clear(eye, [p[0], p[1] + 1.7, p[2]]);
      const direct = this.clear([position[0], position[1] + 1, position[2]], [p[0], p[1] + 1, p[2]]);
      let score = (hidden ? 1 : 0) - 0.05 * travel - (direct ? 0 : 0.35) - 0.5 * this.navigator.exposure[node];
      if (p[1] > eye[1] - 0.6) score += 0.2;
      for (const warning of warnings) if (distanceVec3(warning.position, p) < 5) score -= 1;
      // Running toward the threat to hide is a bad trade.
      if (distanceVec3(p, eye) < distanceVec3(position, eye) - 3) score -= 0.25;
      if (score > bestScore) {
        bestScore = score;
        best = node;
      }
    }
    return bestScore > 0.3 ? best : -1;
  }

  /** A node with sight of the threat, away from where the bot ducked in (the other exit). */
  private findRePeek(self: V4PlayerRuntime, memory: EnemyMemory): number {
    const position = self.mover.position;
    const eye = this.threatEye(memory);
    const entry = this.coverEntry ?? position;
    const axis = flatten(subtractVec3(position, eye));
    const lateral: Vec3 = [-axis[2], 0, axis[0]];
    const entrySide = Math.sign(dotVec3(subtractVec3(entry, position), lateral)) || 1;
    let best = -1,
      bestScore = -Infinity;
    let checked = 0;
    for (const node of this.navigator.nodesNear(position, 16)) {
      if (checked >= 12) break;
      const p = this.nodePos(node);
      if (Math.abs(p[1] - position[1]) > 3 || distanceVec3(p, entry) < 3 || !this.reachable(node)) continue;
      checked++;
      if (!this.clear(eye, [p[0], p[1] + 1.4, p[2]])) continue;
      const side = Math.sign(dotVec3(subtractVec3(p, position), lateral));
      let score = -0.05 * horizontalDistance(p, position);
      if (this.tier.rePeekOtherExit && side !== entrySide) score += 1;
      if (p[1] > eye[1]) score += 0.15;
      if (score > bestScore) {
        bestScore = score;
        best = node;
      }
    }
    return best;
  }

  /** A node 70 to 120 degrees around the enemy at 10 to 18 m; variant = side and angle bucket. */
  private findFlank(memory: EnemyMemory, self: V4PlayerRuntime): { node: number; variant: number } | null {
    const enemy = memory.lastKnownPos;
    const from = flatten(subtractVec3(self.mover.position, enemy));
    const [near, far] = BOT_TUNING.flankRangeM;
    const options: { node: number; variant: number; score: number }[] = [];
    for (const node of this.navigator.nodesNear(enemy, far)) {
      const p = this.nodePos(node);
      const d = horizontalDistance(p, enemy);
      if (d < near || Math.abs(p[1] - enemy[1]) > 6 || !this.reachable(node)) continue;
      const to = flatten(subtractVec3(p, enemy));
      const angle = Math.acos(clamp(dotVec3(from, to), -1, 1));
      if (angle < (70 * Math.PI) / 180 || angle > (120 * Math.PI) / 180) continue;
      const side = from[0] * to[2] - from[2] * to[0] > 0 ? 1 : 2;
      const bucket = Math.floor(((angle * 180) / Math.PI - 70) / 17);
      options.push({ node, variant: side * 10 + bucket, score: -this.navigator.exposure[node] - 0.02 * Math.abs(d - 14) });
    }
    if (options.length === 0) return null;
    // Spread choices across sides and angles; the tactics layer penalises repeats.
    options.sort((a, b) => b.score - a.score || a.node - b.node);
    const top = options.slice(0, 4);
    return top[Math.floor(this.random(this.tactics.decisions, 81) * top.length)];
  }

  private findPerch(self: V4PlayerRuntime, avoid: number): number {
    const position = self.mover.position;
    let best = -1,
      bestScore = -Infinity;
    for (const node of this.graph.perches) {
      if (node === avoid || !this.reachable(node)) continue;
      const p = this.nodePos(node);
      const d = horizontalDistance(p, position);
      if (d > BOT_TUNING.perchSearchM || p[1] < position[1] + 2.5) continue;
      const score = -d + this.random(node, 83) * 6;
      if (score > bestScore) {
        bestScore = score;
        best = node;
      }
    }
    return best;
  }

  /**
   * Patrol goal: the enemy team's spawn side (public map knowledge, as any player has it), a perch,
   * or a node in the middle of the play area.
   */
  private patrolGoal(self: V4PlayerRuntime): number {
    const layout = this.world.layout;
    const enemyTeam = self.team === 0 ? 1 : 0;
    const spawns = layout.teamSpawns[enemyTeam] ?? [];
    const all = [...layout.teamSpawns[0], ...layout.teamSpawns[1]];
    const center: Vec3 = all.length ? scaleVec3(all.reduce<Vec3>((sum, spawn) => [sum[0] + spawn.position[0], sum[1] + spawn.position[1], sum[2] + spawn.position[2]], [0, 0, 0]), 1 / all.length) : self.mover.position;
    const spread = Math.max(12, ...all.map((spawn) => horizontalDistance(spawn.position, center)));
    for (let attempt = 0; attempt < 6; attempt++) {
      const bucket = this.tick * 8 + attempt;
      const roll = this.random(bucket, 85);
      const pick = this.random(bucket, 86);
      let target: Vec3;
      if (roll < 0.45 && spawns.length > 0) target = spawns[Math.floor(pick * spawns.length)].position;
      else if (roll < 0.65 && this.tier.highGround && this.graph.perches.length > 0) target = this.nodePos(this.graph.perches[Math.floor(pick * this.graph.perches.length)]);
      else {
        const angle = pick * Math.PI * 2;
        const radius = spread * 0.75 * Math.sqrt(this.random(bucket, 87));
        target = [center[0] + Math.cos(angle) * radius, center[1], center[2] + Math.sin(angle) * radius];
      }
      const node = this.navigator.nearestNode(target, 24, false);
      if (this.reachable(node) && horizontalDistance(this.nodePos(node), self.mover.position) > 4) return node;
    }
    // Nothing sampled is reachable: walk to the farthest reachable node within 40 m.
    let best = -1;
    let bestDistance = 4;
    const reach = this.navigator.reachableFrom;
    for (let node = 0; node < this.graph.count; node++) {
      if (!reach[node] || !this.reachable(node)) continue;
      const d = horizontalDistance(this.nodePos(node), self.mover.position);
      if (d > bestDistance && d < 40) {
        best = node;
        bestDistance = d;
      }
    }
    return best;
  }

  /** Is there a breach edge on the best way to `goal` that saves real distance? */
  private planBreach(self: V4PlayerRuntime, goal: number): { edge: number; goal: number; saving: number; tick: number } | null {
    if (this.breachPlan && this.tick - this.breachPlan.tick < 120 && this.breachPlan.goal === goal) return this.breachPlan.edge >= 0 ? this.breachPlan : null;
    const start = this.navigator.nearestNode(self.mover.position);
    const probe = new BotNavigator(this.graph, (a, b) => this.clear(a, b));
    probe.opened.set(this.navigator.opened);
    probe.blockedUntil.set(this.navigator.blockedUntil);
    probe.exposure.set(this.navigator.exposure);
    const walking = probe.searchNow(start, goal, { allowBreach: false, allowGrapple: true }, this.tick) ? probe.pathCost : Infinity;
    const breaching = probe.searchNow(start, goal, { allowBreach: true, allowGrapple: true }, this.tick);
    let plan = { edge: -1, goal, saving: 0, tick: this.tick };
    if (breaching) {
      const edge = breaching.find((candidate) => this.graph.edgeKind[candidate] === EDGE_BREACH && !this.navigator.opened[candidate]);
      const saving = walking === Infinity ? 1 : (walking - probe.pathCost) / walking;
      if (edge !== undefined && saving > 0.25) plan = { edge, goal, saving, tick: this.tick };
    }
    this.breachPlan = plan;
    return plan.edge >= 0 ? plan : null;
  }

  private buildCandidates(self: V4PlayerRuntime, memory: EnemyMemory | null, facts: { visible: boolean; distance: number; sinceSeen: number; sinceKnown: number; shieldBroken: boolean; inCover: boolean }): MacroCandidate[] {
    const tier = this.tier;
    const candidates: MacroCandidate[] = [];
    const healthFrac = (self.hp + self.shield) / (self.maxHp + self.maxShield);
    const position = self.mover.position;
    if (memory && facts.visible) {
      const preferred = BOT_TUNING.preferredRangeM;
      const rangeFit = 1 - clamp(Math.abs(facts.distance - preferred) / preferred, 0, 1);
      candidates.push({ action: 'engage', variant: 0, score: 0.55 + 0.25 * healthFrac + 0.15 * rangeFit, forced: false, reason: 'target in sight' });
    }
    // Cover after a shield break (Level 1 only half the time, decided once per break).
    if (memory && self.shield <= 0 && self.hp < 70 && this.random(this.perception.shieldBrokenTick, 87) < tier.coverChance) {
      const holding = this.tactics.action === 'take_cover' && this.coverPoint !== null;
      const node = holding ? this.tactics.variant : this.findCover(self, memory);
      if (node >= 0) {
        // Low health under fire, or a shield that just broke: an answer the board forces.
        const fresh = this.tick - this.perception.shieldBrokenTick < BOT_TUNING.freshBreakTicks;
        const forced = (self.hp < 40 && facts.visible) || fresh;
        candidates.push({ action: 'take_cover', variant: node, score: self.hp < 40 ? 0.98 : facts.visible ? 0.95 : 0.9, forced, reason: self.hp < 40 && facts.visible ? 'low health under fire' : 'shield broken' });
      }
    }
    // Re-peek once the shield is back (or after 6 s in cover).
    if (memory && this.tactics.action === 're_peek' && !this.tactics.completed) {
      // A peek under way stays on offer until it lands (or times out), like any committed play.
      candidates.push({ action: 're_peek', variant: this.tactics.variant, score: 0.8, forced: false, reason: this.tactics.reason });
    } else if (memory && this.tactics.action === 'take_cover' && this.coverReachedTick >= 0 && (self.shield >= 30 || this.tick - this.coverReachedTick > 360)) {
      const node = this.sampleRePeekPoint(self, memory)?.variant ?? this.findRePeek(self, memory);
      if (node >= 0) candidates.push({ action: 're_peek', variant: node, score: 0.8, forced: false, reason: tier.rePeekOtherExit ? 'shield back, peek the other exit' : 'shield back' });
    }
    if (memory && !facts.visible) {
      const camping = this.perception.isStatic(memory) && facts.sinceKnown < 4;
      if (tier.flank && camping) {
        const flank = this.findFlank(memory, self);
        if (flank) candidates.push({ action: 'flank', variant: flank.variant * 1000 + flank.node, score: 0.7, forced: false, reason: 'enemy holding an angle' });
      }
      if (tier.breachShortcuts && camping && this.canBreach(self)) {
        const goal = this.navigator.nearestNode(memory.lastKnownPos, 20, false);
        const plan = goal >= 0 ? this.planBreach(self, goal) : null;
        if (plan) candidates.push({ action: 'breach_shortcut', variant: plan.edge, score: 0.66 + 0.2 * clamp(plan.saving, 0, 1), forced: false, reason: 'wall shortcut to the camper' });
      }
      if (tier.portalFlank && camping && this.slotOf(self, 'portal_projector')) candidates.push({ action: 'portal_flank', variant: 0, score: 0.68, forced: false, reason: 'portal behind a static enemy' });
      if (facts.sinceSeen <= PERCEPTION_TUNING.siegeMemorySec && facts.distance < BOT_TUNING.siegeRangeM) candidates.push({ action: 'siege', variant: 0, score: 0.5, forced: false, reason: 'blast the cover it hid behind' });
      if (facts.sinceKnown <= PERCEPTION_TUNING.forgetSec) {
        const node = this.navigator.nearestNode(memory.lastKnownPos, 16, false);
        if (this.reachable(node, true)) candidates.push({ action: 'investigate', variant: node, score: facts.sinceSeen <= PERCEPTION_TUNING.seenDecaySec ? 0.45 : 0.35, forced: false, reason: 'heard or lost it there' });
      }
    }
    if (tier.highGround) {
      const below = memory && memory.lastKnownPos[1] < position[1] - 4;
      const enemyBelow = memory && memory.lastKnownPos[1] + 4 <= position[1];
      const elevated = position[1] - this.world.groundHeightAt(position[0], position[2]) > 2.5;
      const wantHigh = memory ? memory.lastKnownPos[1] > position[1] + 4 || (!elevated && !facts.visible && facts.sinceKnown > 2) : !elevated;
      if (!below && !enemyBelow && wantHigh) {
        const perch = this.findPerch(self, this.tactics.action === 'high_ground' ? -1 : this.goalNode);
        if (perch >= 0) candidates.push({ action: 'high_ground', variant: perch, score: memory ? 0.6 : 0.42, forced: false, reason: 'take the high ground' });
      }
    }
    this.toyboxCandidates(self, memory, candidates);
    const nothingKnown = !memory || (!facts.visible && facts.sinceKnown > PERCEPTION_TUNING.forgetSec);
    if (nothingKnown || candidates.length === 0) {
      // Keep walking to the patrol goal already chosen until it is reached or dropped.
      const keep = this.tactics.action === 'patrol' && !this.tactics.completed && this.reachable(this.tactics.variant);
      const goal = keep ? this.tactics.variant : this.patrolGoal(self);
      if (goal >= 0) candidates.push({ action: 'patrol', variant: goal, score: nothingKnown ? 0.3 : 0.25, forced: false, reason: nothingKnown ? 'nothing known' : 'fallback' });
    }
    return candidates;
  }

  /** Toybox hooks: scored only when the world exposes props. */
  private toyboxCandidates(self: V4PlayerRuntime, memory: EnemyMemory | null, candidates: MacroCandidate[]) {
    const toybox = this.world.toybox;
    if (!toybox || !memory) return;
    const level = this.tier.toyboxLevel;
    const eye = eyePosition(self.mover);
    const enemy = memory.lastKnownPos;
    for (const canister of toybox.canisters()) {
      const nearEnemy = distanceVec3(canister.position, enemy) < 0.8 * canister.radiusM;
      const safe = distanceVec3(canister.position, self.mover.position) > 1.2 * canister.radiusM;
      if (level >= 1 && nearEnemy && safe && this.clear(eye, canister.position)) candidates.push({ action: 'shoot_canister', variant: canister.id, score: 0.85, forced: false, reason: 'enemy beside a canister' });
      else if (level >= 3 && this.slotOf(self, 'gravity_sling') && distanceVec3(canister.position, self.mover.position) < WEAPON_TUNING.sling.range && distanceVec3(enemy, self.mover.position) < 25) candidates.push({ action: 'sling_canister', variant: canister.id, score: 0.7, forced: false, reason: 'throw a canister' });
    }
    const crane = toybox.crane();
    if (level >= 2 && crane?.dwelling && horizontalDistance(crane.dropShadow, enemy) < 1.5) candidates.push({ action: 'drop_crane', variant: 0, score: 0.8, forced: false, reason: 'enemy under the crane' });
    if (level >= 3) for (const cab of toybox.ventingCabs()) if (distanceVec3(cab.position, enemy) < 6) candidates.push({ action: 'cook_cab', variant: cab.id, score: 0.7, forced: false, reason: 'enemy by a venting cab' });
  }

  private observationVector(self: V4PlayerRuntime, memory: EnemyMemory | null, facts: { visible: boolean; distance: number; sinceSeen: number; sinceKnown: number; inCover: boolean }) {
    const enemy = memory ? this.world.players[memory.index] : null;
    const has = (weapon: V4WeaponId) => (this.slotOf(self, weapon) ? 1 : 0);
    const active = self.ammo[self.activeSlot];
    return buildObservation(
      {
        self_health: self.hp / self.maxHp,
        self_shield: self.shield / Math.max(1, self.maxShield),
        self_speed: horizontalSpeed(self.mover) / 10,
        self_airborne: self.mover.grounded ? 0 : 1,
        target_visible: facts.visible ? 1 : 0,
        target_known: memory && facts.sinceSeen <= PERCEPTION_TUNING.siegeMemorySec ? 1 : 0,
        last_seen_age: Math.min(facts.sinceSeen, 15) / 15,
        target_distance: Math.min(facts.distance, 80) / 80,
        target_height: memory ? (memory.lastKnownPos[1] - self.mover.position[1]) / 20 : 0,
        target_health: enemy && facts.visible ? (enemy.hp + enemy.shield) / (enemy.maxHp + enemy.maxShield) : 1,
        target_static: memory && this.perception.isStatic(memory) ? 1 : 0,
        target_facing_self: this.enemyAimingAtMe(self, memory) ? 1 : 0,
        self_in_cover: facts.inCover ? 1 : 0,
        active_ammo: active ? active.current / active.max : 1,
        has_rocket: has('rocket_launcher'),
        has_carbine: has('kinetic_carbine'),
        has_portal: has('portal_projector'),
        has_sling: has('gravity_sling'),
        has_cutter: has('thermal_cutter'),
        has_mortar: has('frag_mortar'),
        charge_ready: self.c4Slots.some((slot) => slot.chargeId < 0 && slot.rechargeTicks === 0) ? 1 : 0,
        score_lead: (this.world.match.scores[self.team] - this.world.match.scores[self.team === 0 ? 1 : 0]) / 5,
        since_damaged: Math.min(5, (this.tick - Math.max(0, this.perception.damageTick)) / 60) / 5,
        incoming_threat: this.world.combat.projectiles.some((projectile) => this.world.isEnemy(this.index, projectile.owner)) ? 1 : 0,
        perch_available: this.graph.perches.length > 0 ? 1 : 0,
        breach_available: this.breachPlan && this.breachPlan.edge >= 0 ? 1 : 0,
        flank_available: this.tier.flank ? 1 : 0,
        tier_level: this.tier.level / 4,
        currentAction: this.tactics.action,
      },
      this.observation
    );
  }

  /** A new commitment: set its goal and plan. */
  private beginAction(self: V4PlayerRuntime, action: MacroAction, variant: number, memory: EnemyMemory | null) {
    this.navigator.clearPath();
    this.pathFailures = 0;
    this.grappleEdge = -1;
    this.goalNode = -1;
    this.goalPoint = null;
    this.portalStage = 0;
    this.overwatchUntilTick = -1;
    this.rePeekPoint = null;
    this.rePeekHeading = null;
    switch (action) {
      case 'take_cover':
        this.coverReachedTick = -1;
        // The side it ran in from is where it stood exposed when the retreat began.
        this.coverEntry = copyVec3(self.mover.position);
        this.stats.coverRetreats++;
        if (variant >= COVER_POINT_VARIANT && this.sampledCover?.variant === variant) {
          // A sampled spot in plain walking reach: run straight there.
          this.coverNode = -1;
          this.coverPoint = copyVec3(this.sampledCover.point);
        } else {
          this.coverNode = variant;
          this.coverPoint = this.nodePos(variant);
          this.planTo(self, variant, false);
        }
        this.bark('shield_down');
        break;
      case 're_peek':
        this.stats.rePeeks++;
        if (variant >= COVER_POINT_VARIANT && this.sampledPeek?.variant === variant) {
          this.rePeekNode = -1;
          this.rePeekPoint = copyVec3(this.sampledPeek.point);
        } else {
          this.rePeekNode = variant;
          this.rePeekPoint = null;
          this.planTo(self, variant, false);
        }
        break;
      case 'flank':
        this.planTo(self, variant % 1000, this.tier.breachShortcuts);
        this.bark('flanking');
        break;
      case 'breach_shortcut': {
        const goal = this.breachPlan?.goal ?? (memory ? this.navigator.nearestNode(memory.lastKnownPos, 20, false) : -1);
        this.planTo(self, goal, true);
        this.bark('flanking');
        break;
      }
      case 'high_ground':
      case 'investigate':
      case 'patrol':
        this.planTo(self, variant, this.trapped || (this.tier.breachShortcuts && action !== 'patrol'));
        break;
      case 'portal_flank':
        this.portalStartTick = this.tick;
        break;
      default:
        break;
    }
  }

  // ---------------------------------------------------------------- behaviours
  /** The target is behind cover: shoot or breach whatever holds it up, at its last-seen spot. */
  private siege(self: V4PlayerRuntime, memory: EnemyMemory, input: V4PlayerInput, tier: BotTier): Vec3 {
    this.intent = 'siege';
    const eye = eyePosition(self.mover);
    const lastSeen = memory.lastSeenPos;
    let toward = flatten(subtractVec3(lastSeen, self.mover.position));
    const body = bodyCenter(self.mover);
    const own = this.world.combat.charges.find((charge) => charge.owner === this.index && distanceVec3(charge.position, body) < BOT_TUNING.chargeClearanceM);
    if (own) toward = flatten(subtractVec3(body, own.position));
    const center: Vec3 = [lastSeen[0], lastSeen[1] + 1, lastSeen[2]];
    const offset = subtractVec3(center, eye);
    const block = this.world.field.raycast(eye, normalizeVec3(offset), lengthVec3(offset));
    const point = this.supportNear(lastSeen, eye) ?? block?.point ?? null;
    if (!point) {
      this.lookAt(center, eye, tier, false);
      return toward;
    }
    const range = distanceVec3(eye, point);
    const chargeReady = this.chargeIntervalTicks === 0 && self.c4Slots.some((slot) => slot.chargeId < 0 && slot.rechargeTicks === 0);
    const tooClose = range < BOT_TUNING.rocketMinRangeM;
    const useCharge = chargeReady && range < BOT_TUNING.chargeRangeM && (tooClose || this.random(Math.floor(this.tick / 120), 47) < 0.25 + 0.15 * tier.level);
    if (this.siegeIntervalTicks > 0 || (tooClose && !useCharge)) {
      this.lookAt(point, eye, tier, false);
      return toward;
    }
    let aim: Aim | null;
    if (useCharge) aim = ballisticAim(eye, point, WEAPON_TUNING.breachCharge.throwSpeed, WEAPON_TUNING.breachCharge.gravity);
    else {
      const rocket = this.slotOf(self, 'rocket_launcher');
      const mortar = this.slotOf(self, 'frag_mortar');
      const slot = rocket && this.ammoIn(self, rocket) > 0 ? rocket : mortar && this.ammoIn(self, mortar) > 0 ? mortar : null;
      if (!slot) {
        this.lookAt(point, eye, tier, false);
        return toward;
      }
      if (this.select(self, input, slot)) return toward;
      aim = slot === mortar ? ballisticAim(eye, point, WEAPON_TUNING.mortar.speed, WEAPON_TUNING.mortar.gravity) : aimAlong(subtractVec3(point, eye));
    }
    if (!aim) return toward;
    this.aim.step(this.tick, aim, 0.03, tier, true);
    if (this.aim.angularError(aim) > 0.05) return toward;
    if (useCharge) {
      if (self.held.breachCharge) return toward;
      input.breachCharge = true;
      this.chargeIntervalTicks = ticksFor(5);
    } else {
      if (self.drawTicks > 0 || self.held.fire || self.cooldownTicks[self.activeSlot] > 0) return toward;
      input.fire = true;
    }
    this.siegeIntervalTicks = ticksFor(BOT_TUNING.siegeIntervalSec * (1.3 - 0.1 * tier.level));
    return toward;
  }

  /** The nearest standing post or pile next to a point that the bot can see. */
  private supportNear(position: Vec3, eye: Vec3): Vec3 | null {
    let best: Vec3 | null = null,
      bestDistance = 5;
    const generator = this.world.generator;
    for (const member of generator.members) {
      if (member.indestructible || generator.detached[member.id] || (member.kind !== 'post' && member.kind !== 'pile')) continue;
      const dx = member.center[0] - position[0],
        dz = member.center[2] - position[2];
      if (dx * dx + dz * dz > 36) continue;
      const box = member.box;
      const point: Vec3 = [(voxelCenterX(box[0]) + voxelCenterX(box[3] - 1)) / 2, (voxelCenterY(box[1]) + voxelCenterY(box[4] - 1)) / 2, (voxelCenterZ(box[2]) + voxelCenterZ(box[5] - 1)) / 2];
      const distance = distanceVec3(point, position);
      if (distance < bestDistance && this.perception.clear(eye, point)) {
        best = point;
        bestDistance = distance;
      }
    }
    return best;
  }

  /** Hold G when an armed charge has an enemy beside it, or has waited long enough on cover. */
  private considerDetonation(self: V4PlayerRuntime) {
    if (this.detonateTicks > 0 || self.held.breachCharge) return;
    const center = bodyCenter(self.mover);
    for (const charge of this.world.combat.charges) {
      if (charge.owner !== this.index || !charge.armed || distanceVec3(charge.position, center) < 3.4) continue;
      // Only an enemy the bot can see counts as "beside the charge".
      const caught = this.perception.memories.some((memory) => memory?.visible && distanceVec3(bodyCenter(this.world.players[memory.index].mover), charge.position) < 2.6);
      if (caught || this.tick - charge.stuckTick > ticksFor(1.5)) {
        this.detonateTicks = ticksFor(WEAPON_TUNING.breachCharge.holdSec) + 2;
        return;
      }
    }
  }

  /** Portal flank: one end on a wall beside the bot, the other behind the enemy, then go through. */
  private portalFlank(self: V4PlayerRuntime, memory: EnemyMemory, input: V4PlayerInput, tier: BotTier): Vec3 {
    this.intent = 'flank';
    const slot = this.slotOf(self, 'portal_projector');
    const eye = eyePosition(self.mover);
    if (!slot || this.tick - this.portalStartTick > ticksFor(6)) {
      this.tactics.complete();
      return ZERO;
    }
    if (this.portalStage === 0) {
      // Pick both walls once.
      const near = this.findWallPoint(eye, self.mover.yaw, 3.5);
      const enemy = memory.lastKnownPos;
      const enemyForward = forwardFlat(memory.lastSeenYaw);
      let far: Vec3 | null = null;
      for (let step = 0; step < 8 && !far; step++) {
        const yaw = (step / 8) * Math.PI * 2;
        const direction = forwardFlat(yaw);
        if (dotVec3(enemyForward, direction) > 0.2) continue;
        const hit = this.world.field.raycast([enemy[0], enemy[1] + 1.5, enemy[2]], direction, 6);
        if (hit) far = hit.point;
      }
      if (!near || !far) {
        this.tactics.complete();
        return ZERO;
      }
      this.portalTargets = [near, far];
      this.portalStage = 1;
    }
    const targets = this.portalTargets!;
    if (this.portalStage <= 2) {
      if (this.select(self, input, slot)) return ZERO;
      const want = (this.portalStage - 1) as 0 | 1;
      if (self.portals[want]) {
        this.portalStage++;
        return ZERO;
      }
      if (self.nextPortal !== want) {
        input.reload = !self.held.reload;
        return ZERO;
      }
      const aim = aimAlong(subtractVec3(targets[want], eye));
      this.aim.step(this.tick, aim, 0.03, tier, true);
      if (this.aim.angularError(aim) < 0.04 && !self.held.fire && self.cooldownTicks[self.activeSlot] === 0 && self.drawTicks === 0) input.fire = true;
      return ZERO;
    }
    // Walk into the near end.
    const entry = self.portals[0];
    if (!entry || self.lastPortalTick > this.portalStartTick) {
      if (self.lastPortalTick > this.portalStartTick) this.stats.portalFlanks++;
      this.tactics.complete();
      return ZERO;
    }
    const toward = flatten(subtractVec3(entry.center, self.mover.position));
    this.lookAlong(toward, tier);
    return toward;
  }

  private findWallPoint(eye: Vec3, yaw: number, reach: number): Vec3 | null {
    for (const offset of [Math.PI / 2, -Math.PI / 2, 0, Math.PI]) {
      const hit = this.world.field.raycast(eye, forwardFlat(yaw + offset), reach);
      if (hit && Math.abs(hit.normal[1]) < 0.3) return hit.point;
    }
    return null;
  }

  /** Shoot a fixed prop point (canister valve, crane shackle, cab). */
  private shootPoint(self: V4PlayerRuntime, point: Vec3, input: V4PlayerInput, tier: BotTier) {
    const eye = eyePosition(self.mover);
    const splash = this.slotOf(self, 'rocket_launcher') ?? this.slotOf(self, 'frag_mortar');
    const slot = splash && this.ammoIn(self, splash) > 0 ? splash : this.slotOf(self, 'kinetic_carbine');
    if (slot && this.select(self, input, slot)) return;
    const weapon = self.loadout[self.activeSlot];
    const aim = weapon === 'frag_mortar' ? ballisticAim(eye, point, WEAPON_TUNING.mortar.speed, WEAPON_TUNING.mortar.gravity) : aimAlong(subtractVec3(point, eye));
    if (!aim) return;
    this.aim.step(this.tick, aim, 0.03, tier, true);
    if (this.aim.angularError(aim) < 0.03 && self.drawTicks === 0) input.fire = weapon === 'kinetic_carbine' ? true : !self.held.fire && self.cooldownTicks[self.activeSlot] === 0;
  }

  // ---------------------------------------------------------------- tick
  think(): V4PlayerInput {
    const world = this.world;
    const self = world.players[this.index];
    const input: V4PlayerInput = { ...NEUTRAL_INPUT, yaw: self.mover.yaw, pitch: self.mover.pitch };
    this.stats.thinkTicks++;
    this.adjust(self);
    if (!self.alive || world.match.phase !== 'live') {
      this.intent = 'idle';
      this.aim.setView(self.mover.yaw, 0);
      this.aim.release();
      this.grappleTicks = this.detonateTicks = 0;
      this.grappleAim = null;
      this.grappleEdge = -1;
      this.navigator.clearPath();
      this.coverNode = -1;
      this.coverPoint = null;
      this.wantsToMove = false;
      input.pitch = 0;
      this.lastHp = self.hp + self.shield;
      return input;
    }
    if (this.grappleIntervalTicks > 0) this.grappleIntervalTicks--;
    if (this.chargeIntervalTicks > 0) this.chargeIntervalTicks--;
    if (this.siegeIntervalTicks > 0) this.siegeIntervalTicks--;
    if (this.slotLockTicks > 0) this.slotLockTicks--;
    const tier = this.effectiveTier();
    const tookDamage = self.hp + self.shield < this.lastHp;
    this.lastHp = self.hp + self.shield;

    // Perception and the acquisition gate.
    this.perception.update(self, this.aim.yaw, tier);
    const memory = this.perception.pickTarget(self, this.targetIndex);
    this.targetIndex = memory ? memory.index : -1;
    if (memory?.visible && (this.aim.acquiredIndex !== memory.index || this.aim.acquisitionTick !== memory.acquisitionTick)) {
      const reaction = tier.reactionSec + (memory.peripheral ? PERCEPTION_TUNING.peripheralReactionSec : 0);
      this.aim.acquire(memory.acquisitionTick, memory.index, Math.round(reaction * 60), tier);
    } else if (!memory?.visible && this.aim.acquiredIndex >= 0 && (!memory || this.perception.secondsSinceSeen(memory) > PERCEPTION_TUNING.trackingGraceSec)) this.aim.release();
    this.navigator.threatEye = memory ? this.threatEye(memory) : null;
    if (memory) this.navigator.updateExposure((a, b) => this.clear(a, b));

    const eye = eyePosition(self.mover);
    const visible = !!memory?.visible;
    const distance = memory ? distanceVec3(eye, memory.lastKnownPos) : Infinity;
    const sinceSeen = memory ? this.perception.secondsSinceSeen(memory) : Infinity;
    const sinceKnown = memory ? this.perception.secondsSinceKnown(memory) : Infinity;
    const inCover = memory ? !visible && !this.clear(this.threatEye(memory), bodyCenter(self.mover)) : false;

    // Decide at 5 Hz.
    // A shield break is answered on the next tick, not at the next 5 Hz slot.
    const freshBreak = this.perception.shieldBrokenTick > this.breakAnsweredTick;
    if (freshBreak) this.breakAnsweredTick = this.perception.shieldBrokenTick;
    if (this.tactics.shouldDecide(this.tick) || freshBreak) {
      this.currentNode = this.navigator.nearestNode(self.mover.position);
      // Walking reach first; a bot sealed in (a room it blew its way into, a cut-off roof) counts
      // the walls it can blow as ways out, and plans through them.
      const walkReach = this.navigator.computeReachable(this.currentNode, this.tick, false);
      let reachCount = 0;
      for (let node = 0; node < walkReach.length && reachCount < BOT_TUNING.trappedNodeCount; node++) reachCount += walkReach[node];
      this.trapped = reachCount < BOT_TUNING.trappedNodeCount && this.tier.breachShortcuts && this.canBreach(self);
      // Breach tiers also know which nodes a blown wall would open up (investigate, flank).
      this.breachReach = null;
      if (this.tier.breachShortcuts && this.canBreach(self)) {
        const withBreach = this.navigator.computeReachable(this.currentNode, this.tick, true);
        this.breachReach = this.breachReachBuffer.length === withBreach.length ? this.breachReachBuffer : (this.breachReachBuffer = new Uint8Array(withBreach.length));
        this.breachReach.set(withBreach);
        if (!this.trapped) this.navigator.computeReachable(this.currentNode, this.tick, false);
      }
      const facts = { visible, distance, sinceSeen, sinceKnown, shieldBroken: this.perception.shieldBrokenTick >= 0 && this.tick - this.perception.shieldBrokenTick < 600, inCover };
      const candidates = this.buildCandidates(self, memory, facts);
      const observation = this.observationVector(self, memory, facts);
      if (this.tactics.decide(this.tick, candidates, this.tier, observation, this.tier.level === 4 ? this.policy : null)) this.beginAction(self, this.tactics.action, this.tactics.variant, memory);
    }
    if (this.tick >= this.replanTick && this.goalNode >= 0 && !this.navigator.isSearching) this.planTo(self, this.goalNode, this.trapped || this.tactics.action === 'breach_shortcut' || (this.tier.breachShortcuts && this.tactics.action !== 'patrol'));

    // Execute.
    let wanted: Vec3 = ZERO;
    let aimed = false;
    this.wantsToMove = true;
    const action = this.tactics.action;
    switch (action) {
      case 'engage': {
        this.intent = 'attack';
        if (memory && visible) {
          const target = world.players[memory.index];
          const d = this.fight(self, memory, input, tier, tookDamage);
          aimed = true;
          const toward = flatten(subtractVec3(target.mover.position, self.mover.position));
          const weapon = self.loadout[self.activeSlot];
          const preferred = weapon === 'thermal_cutter' ? 5 : weapon === 'rocket_launcher' ? 13 : BOT_TUNING.preferredRangeM;
          const approach = d > preferred + 4 ? 1 : d < preferred - 5 ? -0.7 : 0;
          const side = this.strafe(self, input, toward, tookDamage, this.enemyAimingAtMe(self, memory));
          wanted = flatten(addScaledVec3(side, toward, approach));
        } else if (memory && sinceSeen < 0.6) {
          // Just lost it behind something: hold the angle a moment before re-deciding.
          this.lookAt(this.threatEye(memory), eye, tier, true);
          aimed = true;
          this.wantsToMove = false;
        } else {
          this.wantsToMove = false;
          this.tactics.complete();
        }
        break;
      }
      case 'take_cover': {
        this.intent = 'cover';
        const reached = this.coverPoint !== null && horizontalDistance(this.coverPoint, self.mover.position) < (this.coverNode >= 0 ? 1.3 : 0.7);
        if (reached && this.coverReachedTick < 0) this.coverReachedTick = this.tick;
        if (this.coverReachedTick >= 0 && !(this.goalNode >= 0 && this.navigator.currentEdge >= 0)) {
          this.wantsToMove = false;
          wanted = ZERO;
        } else if (this.coverNode < 0 && this.coverPoint) {
          wanted = flatten(subtractVec3(this.coverPoint, self.mover.position));
          if (!visible) this.lookAlong(wanted, tier);
        } else wanted = this.followPath(self, input, tier, !visible);
        if (memory && visible) {
          this.fight(self, memory, input, tier, tookDamage);
          aimed = true;
        } else if (memory && tier.punishRePeek) {
          this.lookAt(this.threatEye(memory), eye, tier, true);
          aimed = true;
        }
        break;
      }
      case 're_peek':
      case 'flank':
      case 'high_ground':
      case 'breach_shortcut':
      case 'investigate':
      case 'patrol': {
        this.intent = action === 'flank' || action === 're_peek' ? 'flank' : action === 'breach_shortcut' ? 'breach' : 'navigate';
        const look = !(memory && (visible || (sinceSeen < 8 && tier.level >= 3)));
        if (action === 're_peek' && this.rePeekPoint) {
          // Run out to the spot and a step past it until the threat is in view (or 1.5 s pass).
          const toward = flatten(subtractVec3(this.rePeekPoint, self.mover.position));
          if (lengthVec3(toward) > 0.6) this.rePeekHeading = normalizeVec3(toward);
          wanted = this.rePeekHeading ?? toward;
          if (this.tick - this.tactics.startedTick > ticksFor(1.5)) this.tactics.complete();
        } else wanted = this.followPath(self, input, tier, look);
        if (memory && visible) {
          this.fight(self, memory, input, tier, tookDamage);
          aimed = true;
          if (action === 're_peek' || action === 'investigate') this.tactics.complete();
        } else if (memory && sinceSeen < 8 && tier.level >= 3 && !aimed && this.breachEdge < 0) {
          // Pre-aim the corner it was last seen at, leading where it was heading (Level 4).
          const lead = tier.advancedPlays ? 0.5 : 0;
          const corner = addScaledVec3(this.threatEye(memory), [memory.lastSeenVel[0], 0, memory.lastSeenVel[2]], lead);
          this.lookAt(corner, eye, tier, false);
          aimed = true;
        }
        const arrived = this.goalNode >= 0 && !this.navigator.isSearching && this.navigator.currentEdge < 0 && this.goalPoint && horizontalDistance(this.goalPoint, self.mover.position) < 2;
        if (arrived && action === 'high_ground' && !visible) {
          // Hold the perch as overwatch for a few seconds, sweeping the approaches, before moving on.
          if (this.overwatchUntilTick < 0) this.overwatchUntilTick = this.tick + Math.round(60 * (3 + 4 * this.random(this.tick, 0x0e7)));
          this.wantsToMove = false;
          wanted = ZERO;
          if (!aimed) {
            const sweep = this.aim.yaw + Math.sin(this.tick * 0.025 + this.index) * 0.35;
            this.aim.step(this.tick, { yaw: sweep, pitch: -0.12 }, 0.05, tier, false);
            aimed = true;
          }
          if (this.tick >= this.overwatchUntilTick) this.tactics.complete();
        } else if (arrived) {
          if (action === 'investigate' && memory && !visible) {
            memory.lastKnownTick = -1;
            this.bark('lost_you');
          }
          this.tactics.complete();
        }
        if (action === 'breach_shortcut' && this.stats.breachTraversals > 0 && this.breachEdge < 0 && this.navigator.pathIndex >= this.navigator.path.length) this.tactics.complete();
        if (this.goalNode < 0 && !this.navigator.isSearching && !(action === 're_peek' && this.rePeekPoint)) this.tactics.complete();
        break;
      }
      case 'portal_flank':
        wanted = memory ? this.portalFlank(self, memory, input, tier) : ZERO;
        aimed = true;
        break;
      case 'siege':
        if (memory) {
          wanted = this.siege(self, memory, input, tier);
          aimed = true;
        }
        break;
      case 'shoot_canister':
      case 'drop_crane':
      case 'cook_cab':
      case 'sling_canister': {
        const toybox = world.toybox;
        const point =
          action === 'drop_crane'
            ? toybox?.crane()?.shackle
            : action === 'cook_cab'
              ? toybox?.ventingCabs().find((cab) => cab.id === this.tactics.variant)?.position
              : toybox?.canisters().find((canister) => canister.id === this.tactics.variant)?.[this.tier.level === 4 ? 'valve' : 'position'];
        if (point) {
          if (action === 'sling_canister') this.bark('grabbing_canister');
          this.shootPoint(self, point, input, tier);
          aimed = true;
        } else this.tactics.complete();
        this.wantsToMove = false;
        break;
      }
    }

    // A hit from somewhere unseen: turn toward it at once.
    if (!aimed && this.perception.damageSource && this.tick - this.perception.damageTick < 30) {
      this.lookAt([this.perception.damageSource[0], this.perception.damageSource[1] + 1.4, this.perception.damageSource[2]], eye, tier, false);
      aimed = true;
    }
    if (!aimed && lengthVec3(wanted) < 0.1) this.aim.step(this.tick, { yaw: this.aim.yaw, pitch: 0 }, 0.05, tier, false);

    const threat = this.findThreat(self, tier);
    if (threat) {
      this.intent = 'evade';
      wanted = threat.away;
      this.wantsToMove = true;
      if (threat.jump && !self.held.jump) input.jump = true;
      if (threat.grapple) this.requestGrapple(self, threat.away);
    }

    // Sampled cover and re-peek runs were checked straight and clear: no steering around.
    const straight = !threat && ((action === 're_peek' && this.rePeekPoint !== null) || (action === 'take_cover' && this.coverNode < 0 && this.coverPoint !== null));
    let moving = straight ? (lengthVec3(wanted) < 0.1 ? ZERO : normalizeVec3(flatten(wanted))) : this.steer(self, wanted);
    if (lengthVec3(moving) < 0.5) this.wantsToMove = false;
    this.trackProgress(self);
    if (this.unstickTicks > 0) {
      this.unstickTicks--;
      moving = scaleVec3(rightFlat(this.aim.yaw), this.strafeSign);
      input.jump = !self.held.jump && this.unstickTicks % 12 === 0;
    }

    // Combat movement extras queued by the strafe chooser.
    if (this.jumpQueued && !self.held.jump && self.mover.grounded) {
      input.jump = true;
      this.jumpQueued = false;
    }
    if (this.slideTicks > 0) {
      this.slideTicks--;
      input.crouch = true;
    }
    if (this.crouchTicks > 0) {
      this.crouchTicks--;
      input.crouch = true;
    }
    // Duck under a low lintel (a blown hole, a collapsed slab) instead of pressing into it.
    const ducking = lengthVec3(moving) > 0.5 && this.lowHeadroom(self.mover.position, moving);
    if (ducking) input.crouch = true;
    if (this.wallKickTicks > 0) {
      this.wallKickTicks--;
      if (this.wallKickTicks === 8 && !self.held.jump) input.jump = true;
    }

    // Slide-hop down hills while travelling.
    const speed = horizontalSpeed(self.mover);
    const position = self.mover.position;
    const downhill = world.groundHeightAt(position[0] + moving[0], position[2] + moving[2]) < world.groundHeightAt(position[0], position[2]) - 0.08;
    if (downhill && speed > 5.5 && this.intent !== 'attack') {
      input.crouch = true;
      if (self.mover.sliding && !self.held.jump && this.random(Math.floor(this.tick / 24), 53) < 0.5) input.jump = true;
    }

    // The grapple press uses the aim of the tick it happens on.
    if (this.grappleAim) {
      const aim = this.grappleAim;
      this.aim.snap({ yaw: this.aim.yaw + clamp(angleDifference(this.aim.yaw, aim.yaw), -0.35, 0.35), pitch: this.aim.pitch + clamp(aim.pitch - this.aim.pitch, -0.35, 0.35) });
      if (this.aim.angularError(aim) < 0.02 && !self.held.grapple) {
        this.aim.snap(aim);
        this.grappleAim = null;
        this.grappleTicks = ticksFor(0.8);
        input.fire = false;
      }
    }
    if (this.grappleTicks > 0) {
      this.grappleTicks--;
      input.grapple = true;
    }

    this.considerDetonation(self);
    if (this.detonateTicks > 0) {
      this.detonateTicks--;
      input.breachCharge = true;
    }

    input.yaw = this.aim.yaw;
    input.pitch = clamp(this.aim.pitch, -1.45, 1.45);
    input.moveForward = dotVec3(moving, forwardFlat(this.aim.yaw));
    input.moveRight = dotVec3(moving, rightFlat(this.aim.yaw));
    input.sprint = input.moveForward > 0.4;
    // Crouch only means something on the ground (slides, peeks); never hold it through a mantle.
    if (self.mover.mantleActive || (!self.mover.grounded && !self.mover.sliding && !ducking)) input.crouch = false;
    return input;
  }

  hashInto(hasher: StateHasher) {
    hasher.addString(this.tier.id);
    hasher.addNumber(this.adapt);
    hasher.addNumber(this.hitRate);
    hasher.addInteger(this.targetIndex);
    hasher.addInteger(this.strafeSign);
    hasher.addInteger(this.nextStrafeTick);
    hasher.addInteger(this.grappleTicks);
    hasher.addInteger(this.detonateTicks);
    hasher.addInteger(this.goalNode);
    hasher.addInteger(this.coverNode);
    hasher.addInteger(this.breakAnsweredTick);
    if (this.rePeekPoint) hasher.addVec3(this.rePeekPoint);
    if (this.coverPoint) hasher.addVec3(this.coverPoint);
    hasher.addInteger(this.breachEdge);
    hasher.addInteger(this.breachAttempts);
    hasher.addInteger(this.traversedEdge);
    hasher.addInteger(this.stuckStreak);
    hasher.addInteger(this.moves.history.length);
    this.perception.hashInto(hasher);
    this.aim.hashInto(hasher);
    this.tactics.hashInto(hasher);
    this.navigator.hashInto(hasher);
  }
}

