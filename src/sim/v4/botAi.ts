/**
 * Local duel bot for the `PLAY 1V BOT` fallback: a 60 Hz behavior tree that produces the same held
 * input a player would, so it obeys every movement and weapon rule, plus dynamic difficulty
 * adjustment (DDA) driven by the opponent's hit rate, speed and KO lead.
 *
 * Priority order each tick: escape danger (incoming shots, creaking facades, armed charges, the
 * bay edge), attack a visible target, blast the cover or supports of a hidden one, close the
 * distance with slide-hops and the grapple. Deterministic: every choice comes from `hashUnit3`.
 */
import type { LoadoutSlot, V4MatchPhase, V4WeaponId, Vec3 } from '../../shared/v4_protocol.ts';
import { APEX_TUNING, bodyCenter, eyePosition, horizontalSpeed } from './apex_movement.ts';
import { WEAPON_TUNING, ticksFor, type Projectile } from './combat_weapons.ts';
import { hashUnit3, type StateHasher } from './deterministic_random.ts';
import { NEUTRAL_INPUT, type C4Charge, type V4PlayerInput, type V4PlayerRuntime } from './simulation_types.ts';
import { voxelCenterX, voxelCenterY, voxelCenterZ, type StructureGenerator, type VoxelField } from './voxel_field.ts';
import { addScaledVec3, angleDifference, clamp, copyVec3, distanceVec3, dotVec3, forwardFlat, lengthVec3, normalizeVec3, rightFlat, scaleVec3, subtractVec3, viewDirection } from './vector_math.ts';

export const BOT_TUNING = {
  initialDifficulty: 0.45,
  minDifficulty: 0.1,
  maxDifficulty: 1,
  /** Difficulty is re-estimated once per window and moves at most this far. */
  adjustWindowSec: 1,
  maxStepPerWindow: 0.04,
  neutralHitRate: 0.25,
  // Each pair is the value at difficulty 0 and at difficulty 1.
  reactionSec: [0.55, 0.14],
  aimErrorRad: [0.11, 0.012],
  turnRadPerTick: [0.07, 0.24],
  leadFraction: [0.4, 1],
  evadeChance: [0.2, 0.9],
  triggerDuty: [0.4, 0.95],
  siegeIntervalSec: [3, 1.2],
  grappleIntervalSec: [6, 2.5],
  preferredRangeM: 14,
  sightRangeM: 60,
  siegeRangeM: 32,
  rocketMinRangeM: 4.5,
  chargeRangeM: 16,
  chargeClearanceM: 3.6,
  bayEdgeZ: -92,
} as const;

export type BotIntent = 'idle' | 'evade' | 'attack' | 'siege' | 'navigate';

/** What the bot may look at. It acts only through the input it returns. */
export interface BotWorld {
  readonly tick: number;
  readonly seed: number;
  readonly players: V4PlayerRuntime[];
  readonly match: { readonly phase: V4MatchPhase; readonly scores: [number, number] };
  readonly combat: { readonly projectiles: readonly Projectile[]; readonly charges: readonly C4Charge[] };
  readonly field: VoxelField;
  readonly generator: StructureGenerator;
  readonly fracture: { collapseWarnings(): { memberId: number; position: Vec3; dropTick: number }[] };
  groundHeightAt(x: number, z: number): number;
  isEnemy(a: number, b: number): boolean;
}

interface Aim {
  yaw: number;
  pitch: number;
}

interface Threat {
  away: Vec3;
  jump: boolean;
  grapple: boolean;
}

const scaled = (range: readonly [number, number], difficulty: number) => range[0] + (range[1] - range[0]) * difficulty;
const flatten = (vector: Vec3): Vec3 => normalizeVec3([vector[0], 0, vector[2]]);
const aimAlong = (offset: Vec3): Aim => ({ yaw: Math.atan2(-offset[0], -offset[2]), pitch: Math.atan2(offset[1], Math.max(0.05, Math.hypot(offset[0], offset[2]))) });

/** Launch angle that reaches `target` with a gravity-bound projectile, or null when out of range. */
function ballisticAim(origin: Vec3, target: Vec3, speed: number, gravity: number): Aim | null {
  const offset = subtractVec3(target, origin);
  const flat = Math.max(0.5, Math.hypot(offset[0], offset[2]));
  const squared = speed * speed;
  const discriminant = squared * squared - gravity * (gravity * flat * flat + 2 * offset[1] * squared);
  if (discriminant < 0) return null;
  return { yaw: aimAlong(offset).yaw, pitch: Math.atan((squared - Math.sqrt(discriminant)) / (gravity * flat)) };
}

export class DuelBot {
  difficulty: number = BOT_TUNING.initialDifficulty;
  intent: BotIntent = 'idle';
  private hitRate: number = BOT_TUNING.neutralHitRate;
  private speedSum = 0;
  private windowTicks = 0;
  private lastShotsFired = 0;
  private lastShotsHit = 0;
  private aimYaw = 0;
  private aimPitch = 0;
  private visibleTicks = 0;
  private strafeSign = 1;
  private grappleAim: Aim | null = null;
  private grappleTicks = 0;
  private grappleIntervalTicks = 0;
  private detonateTicks = 0;
  private chargeIntervalTicks = 0;
  private siegeIntervalTicks = 0;
  private slotLockTicks = 0;
  private progressMark: Vec3 = [0, 0, 0];
  private progressTicks = 0;
  private stuckCount = 0;
  private unstickTicks = 0;

  constructor(
    private readonly world: BotWorld,
    readonly index: number
  ) {}

  /** New map: forget the fight, keep what was learned about the opponent's skill. */
  reset() {
    this.intent = 'idle';
    this.speedSum = 0;
    this.windowTicks = 0;
    this.lastShotsFired = 0;
    this.lastShotsHit = 0;
    this.visibleTicks = 0;
    this.grappleAim = null;
    this.grappleTicks = this.grappleIntervalTicks = this.detonateTicks = 0;
    this.chargeIntervalTicks = this.siegeIntervalTicks = this.slotLockTicks = 0;
    this.progressTicks = this.stuckCount = this.unstickTicks = 0;
  }

  private random(bucket: number, salt: number) {
    return hashUnit3(this.index, bucket, salt, this.world.seed);
  }

  private bucket(seconds: number) {
    return Math.floor(this.world.tick / ticksFor(seconds));
  }

  // ---------------------------------------------------------------- difficulty
  private adjustDifficulty(self: V4PlayerRuntime) {
    const enemies = this.world.players.filter((player) => this.world.isEnemy(this.index, player.index));
    const opponent = enemies.find((player) => !player.isBot) ?? enemies[0];
    if (!opponent || this.world.match.phase !== 'live') return;
    this.speedSum += horizontalSpeed(opponent.mover);
    if (++this.windowTicks < ticksFor(BOT_TUNING.adjustWindowSec)) return;
    const speed = this.speedSum / this.windowTicks;
    this.windowTicks = 0;
    this.speedSum = 0;
    const fired = opponent.shotsFired - this.lastShotsFired;
    const hit = opponent.shotsHit - this.lastShotsHit;
    this.lastShotsFired = opponent.shotsFired;
    this.lastShotsHit = opponent.shotsHit;
    if (fired > 0) this.hitRate += (clamp(hit / fired, 0, 1) - this.hitRate) * 0.25;
    const lead = this.world.match.scores[opponent.team] - this.world.match.scores[self.team];
    const target = clamp(
      BOT_TUNING.initialDifficulty + (this.hitRate - BOT_TUNING.neutralHitRate) * 1.2 + clamp((speed - 5) / 8, -0.5, 1) * 0.2 + lead * 0.12,
      BOT_TUNING.minDifficulty,
      BOT_TUNING.maxDifficulty
    );
    this.difficulty += clamp(target - this.difficulty, -BOT_TUNING.maxStepPerWindow, BOT_TUNING.maxStepPerWindow);
  }

  // ---------------------------------------------------------------- perception
  private selectTarget(self: V4PlayerRuntime) {
    let target: V4PlayerRuntime | null = null,
      best = Infinity;
    for (const other of this.world.players) {
      if (!other.alive || !this.world.isEnemy(this.index, other.index)) continue;
      const distance = distanceVec3(other.mover.position, self.mover.position);
      if (distance < best) {
        best = distance;
        target = other;
      }
    }
    return target;
  }

  private lineOfSight(from: Vec3, to: Vec3) {
    const offset = subtractVec3(to, from);
    const distance = lengthVec3(offset);
    return distance < 0.8 || this.world.field.raycast(from, scaleVec3(offset, 1 / distance), distance - 0.6) === null;
  }

  private findThreat(self: V4PlayerRuntime): Threat | null {
    const world = this.world;
    const position = self.mover.position;
    const center = bodyCenter(self.mover);
    for (const charge of world.combat.charges) {
      if (charge.armed && world.isEnemy(this.index, charge.owner) && distanceVec3(charge.position, center) < 3.8) return { away: flatten(subtractVec3(center, charge.position)), jump: true, grapple: true };
    }
    for (const warning of world.fracture.collapseWarnings()) {
      if (warning.position[1] > position[1] - 1 && Math.hypot(warning.position[0] - position[0], warning.position[2] - position[2]) < 4) return { away: flatten(subtractVec3(center, warning.position)), jump: false, grapple: true };
    }
    for (const projectile of world.combat.projectiles) {
      if (!world.isEnemy(this.index, projectile.owner)) continue;
      const offset = subtractVec3(center, projectile.position);
      const squared = dotVec3(projectile.velocity, projectile.velocity);
      const time = squared > 1 ? dotVec3(offset, projectile.velocity) / squared : -1;
      if (time <= 0 || time > 0.6) continue;
      const miss = addScaledVec3(offset, projectile.velocity, -time);
      if (lengthVec3(miss) > 2.2 || this.random(projectile.id, 21) > scaled(BOT_TUNING.evadeChance, this.difficulty)) continue;
      let side = flatten([-projectile.velocity[2], 0, projectile.velocity[0]]);
      if (dotVec3(side, miss) < 0) side = scaleVec3(side, -1);
      return { away: side, jump: true, grapple: false };
    }
    if (position[2] < BOT_TUNING.bayEdgeZ) return { away: [0, 0, 1], jump: false, grapple: true };
    return null;
  }

  // ---------------------------------------------------------------- navigation
  /** The wanted direction, bent around anything solid right ahead. */
  private steer(self: V4PlayerRuntime, wanted: Vec3): Vec3 {
    if (lengthVec3(wanted) < 0.1) return [0, 0, 0];
    const yaw = aimAlong(wanted).yaw;
    const chest: Vec3 = [self.mover.position[0], self.mover.position[1] + 1.0, self.mover.position[2]];
    for (const offset of [0, 0.7 * this.strafeSign, -0.7 * this.strafeSign, 1.5 * this.strafeSign, -1.5 * this.strafeSign]) {
      const direction = forwardFlat(yaw + offset);
      if (!this.world.field.raycast(chest, direction, 2)) return direction;
    }
    return scaleVec3(wanted, -1);
  }

  /** A surface up and along `yaw` worth hooking. */
  private findAnchor(self: V4PlayerRuntime, yaw: number): Aim | null {
    const eye = eyePosition(self.mover);
    for (const pitch of [0.45, 0.65, 0.3]) {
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
    this.grappleIntervalTicks = ticksFor(scaled(BOT_TUNING.grappleIntervalSec, this.difficulty));
  }

  private trackProgress(self: V4PlayerRuntime, wantsToMove: boolean) {
    if (++this.progressTicks < 45) return;
    const moved = distanceVec3(self.mover.position, this.progressMark);
    this.progressMark = copyVec3(self.mover.position);
    this.progressTicks = 0;
    if (!wantsToMove || moved >= 0.8) {
      this.stuckCount = 0;
      return;
    }
    this.stuckCount++;
    this.strafeSign = -this.strafeSign;
    this.unstickTicks = 30;
    if (this.stuckCount >= 2) this.requestGrapple(self, forwardFlat(self.mover.yaw));
  }

  // ---------------------------------------------------------------- weapons
  private slotOf(self: V4PlayerRuntime, weapon: V4WeaponId): LoadoutSlot | null {
    return self.loadout.primary === weapon ? 'primary' : self.loadout.secondary === weapon ? 'secondary' : null;
  }

  private chooseSlot(self: V4PlayerRuntime, distance: number, targetAirborne: boolean): LoadoutSlot {
    let preference: V4WeaponId[];
    if (targetAirborne && distance < 30) preference = ['rocket_launcher', 'kinetic_carbine'];
    else if (distance < 8) preference = ['thermal_cutter', 'kinetic_carbine', 'rocket_launcher'];
    else if (distance < 22 && this.random(this.bucket(3), 31) < 0.5) preference = ['rocket_launcher', 'kinetic_carbine', 'frag_mortar'];
    else preference = ['kinetic_carbine', 'frag_mortar', 'rocket_launcher'];
    for (const weapon of preference) {
      const slot = this.slotOf(self, weapon);
      if (slot && (self.ammo[slot]?.current ?? 1) > 0) return slot;
    }
    return self.activeSlot;
  }

  private aimAtTarget(self: V4PlayerRuntime, target: V4PlayerRuntime, weapon: V4WeaponId): Aim | null {
    const eye = eyePosition(self.mover);
    const center = bodyCenter(target.mover);
    const lead = scaled(BOT_TUNING.leadFraction, this.difficulty);
    const predict = (time: number): Vec3 => {
      const velocity = target.mover.velocity;
      const point: Vec3 = [center[0] + velocity[0] * time * lead, center[1], center[2] + velocity[2] * time * lead];
      if (!target.mover.grounded) point[1] += velocity[1] * time * lead - 0.5 * APEX_TUNING.gravity * time * time * lead;
      point[1] = Math.max(point[1], this.world.groundHeightAt(point[0], point[2]) + 0.2);
      return point;
    };
    const distance = distanceVec3(eye, center);
    switch (weapon) {
      case 'rocket_launcher': {
        const point = predict(distance / WEAPON_TUNING.rocket.speed);
        // A skilled shot at a grounded target goes at the feet for the splash.
        if (target.mover.grounded && this.difficulty > 0.35) point[1] = target.mover.position[1] + 0.35;
        return aimAlong(subtractVec3(point, eye));
      }
      case 'frag_mortar':
        return ballisticAim(eye, predict(distance / WEAPON_TUNING.mortar.speed), WEAPON_TUNING.mortar.speed, WEAPON_TUNING.mortar.gravity);
      case 'kinetic_carbine':
        if (this.difficulty > 0.75) return aimAlong(subtractVec3([center[0], target.mover.position[1] + 1.65, center[2]], eye));
        return aimAlong(subtractVec3(center, eye));
      default:
        return aimAlong(subtractVec3(center, eye));
    }
  }

  private turnToward(aim: Aim, rate: number) {
    this.aimYaw += clamp(angleDifference(this.aimYaw, aim.yaw), -rate, rate);
    this.aimPitch += clamp(aim.pitch - this.aimPitch, -rate, rate);
  }

  private alignedWith(aim: Aim, tolerance: number) {
    return Math.abs(angleDifference(this.aimYaw, aim.yaw)) < tolerance && Math.abs(aim.pitch - this.aimPitch) < tolerance;
  }

  /** Pull the trigger the way the weapon needs: a fresh press, or a held burst. */
  private trigger(self: V4PlayerRuntime, weapon: V4WeaponId, distance: number) {
    const slot = self.activeSlot;
    if (self.drawTicks > 0 || (self.ammo[slot]?.current ?? 1) <= 0) return false;
    const duty = scaled(BOT_TUNING.triggerDuty, this.difficulty);
    if (weapon === 'kinetic_carbine') return this.world.tick % 40 < duty * 40;
    if (weapon === 'thermal_cutter') return distance < WEAPON_TUNING.cutter.range && self.cutter.heatSec < 1.3 && self.cutter.lockTicks === 0;
    return !self.held.fire && self.cooldownTicks[slot] === 0 && this.random(this.bucket(0.5), 37) < duty;
  }

  // ---------------------------------------------------------------- behaviors
  private attack(self: V4PlayerRuntime, target: V4PlayerRuntime, distance: number, input: V4PlayerInput): Vec3 {
    this.intent = 'attack';
    const airborne = target.mover.airborneSec >= WEAPON_TUNING.airshot.minAirborneSec;
    if (this.slotLockTicks === 0) {
      const slot = this.chooseSlot(self, distance, airborne);
      if (slot !== self.activeSlot) {
        input.selectSlot = slot;
        this.slotLockTicks = ticksFor(1);
      }
    }
    const weapon = self.loadout[self.activeSlot];
    const aim = this.aimAtTarget(self, target, weapon);
    if (aim) {
      const error = scaled(BOT_TUNING.aimErrorRad, this.difficulty);
      const wobbled: Aim = {
        yaw: aim.yaw + (this.random(this.bucket(0.3), 5) - 0.5) * 2 * error,
        pitch: aim.pitch + (this.random(this.bucket(0.3), 7) - 0.5) * error,
      };
      this.turnToward(wobbled, scaled(BOT_TUNING.turnRadPerTick, this.difficulty));
      const reacted = this.visibleTicks >= ticksFor(scaled(BOT_TUNING.reactionSec, this.difficulty));
      if (!input.selectSlot && reacted && this.alignedWith(wobbled, 0.06)) input.fire = this.trigger(self, weapon, distance);
    }
    // Keep the preferred range while strafing.
    if (this.random(this.bucket(0.9), 41) < 0.3 && this.world.tick % ticksFor(0.9) === 0) this.strafeSign = -this.strafeSign;
    const toward = flatten(subtractVec3(target.mover.position, self.mover.position));
    const preferred = weapon === 'thermal_cutter' ? 5 : BOT_TUNING.preferredRangeM;
    const approach = distance > preferred + 4 ? 1 : distance < preferred - 5 ? -0.7 : 0;
    const side = scaleVec3([-toward[2], 0, toward[0]], this.strafeSign);
    input.jump = !self.held.jump && this.random(this.bucket(0.5), 43) < 0.12 * this.difficulty;
    return flatten(addScaledVec3(side, toward, approach));
  }

  /** The target is behind cover: shoot or breach whatever holds it up. */
  private siege(self: V4PlayerRuntime, target: V4PlayerRuntime, input: V4PlayerInput): Vec3 {
    this.intent = 'siege';
    const eye = eyePosition(self.mover);
    let toward = flatten(subtractVec3(target.mover.position, self.mover.position));
    // Step clear of its own charge so it can set it off.
    const body = bodyCenter(self.mover);
    const own = this.world.combat.charges.find((charge) => charge.owner === this.index && distanceVec3(charge.position, body) < BOT_TUNING.chargeClearanceM);
    if (own) toward = flatten(subtractVec3(body, own.position));
    const center = bodyCenter(target.mover);
    const offset = subtractVec3(center, eye);
    const block = this.world.field.raycast(eye, normalizeVec3(offset), lengthVec3(offset));
    const point = this.supportNear(target.mover.position, eye) ?? block?.point ?? null;
    if (!point) return toward;
    const range = distanceVec3(eye, point);
    const charges = WEAPON_TUNING.breachCharge;
    const chargeReady = this.chargeIntervalTicks === 0 && self.c4Slots.some((slot) => slot.chargeId < 0 && slot.rechargeTicks === 0);
    // Cover too close for a rocket takes a charge.
    const tooClose = range < BOT_TUNING.rocketMinRangeM;
    const useCharge = chargeReady && range < BOT_TUNING.chargeRangeM && (tooClose || this.random(this.bucket(2), 47) < 0.25 + 0.5 * this.difficulty);
    if (this.siegeIntervalTicks > 0 || (tooClose && !useCharge)) return toward;
    let aim: Aim | null;
    if (useCharge) aim = ballisticAim(eye, point, charges.throwSpeed, charges.gravity);
    else {
      const rocket = this.slotOf(self, 'rocket_launcher');
      const mortar = this.slotOf(self, 'frag_mortar');
      const slot = rocket && (self.ammo[rocket]?.current ?? 0) > 0 ? rocket : mortar && (self.ammo[mortar]?.current ?? 0) > 0 ? mortar : null;
      if (!slot) return toward;
      if (slot !== self.activeSlot) {
        input.selectSlot = slot;
        this.slotLockTicks = ticksFor(1);
        return toward;
      }
      aim = slot === mortar ? ballisticAim(eye, point, WEAPON_TUNING.mortar.speed, WEAPON_TUNING.mortar.gravity) : aimAlong(subtractVec3(point, eye));
    }
    if (!aim) return toward;
    this.turnToward(aim, scaled(BOT_TUNING.turnRadPerTick, this.difficulty));
    if (!this.alignedWith(aim, 0.05)) return toward;
    if (useCharge) {
      // A one-tick tap of G throws.
      if (self.held.breachCharge) return toward;
      input.breachCharge = true;
      this.chargeIntervalTicks = ticksFor(5);
    } else {
      if (self.drawTicks > 0 || self.held.fire || self.cooldownTicks[self.activeSlot] > 0) return toward;
      input.fire = true;
    }
    this.siegeIntervalTicks = ticksFor(scaled(BOT_TUNING.siegeIntervalSec, this.difficulty));
    return toward;
  }

  /** The nearest standing post or pile next to the target that the bot can see. */
  private supportNear(position: Vec3, eye: Vec3): Vec3 | null {
    let best: Vec3 | null = null,
      bestDistance = 5;
    const generator = this.world.generator;
    for (const member of generator.members) {
      if (member.indestructible || generator.detached[member.id] || (member.kind !== 'post' && member.kind !== 'pile')) continue;
      const box = member.box;
      const point: Vec3 = [(voxelCenterX(box[0]) + voxelCenterX(box[3] - 1)) / 2, (voxelCenterY(box[1]) + voxelCenterY(box[4] - 1)) / 2, (voxelCenterZ(box[2]) + voxelCenterZ(box[5] - 1)) / 2];
      const distance = distanceVec3(point, position);
      if (distance < bestDistance && this.lineOfSight(eye, point)) {
        best = point;
        bestDistance = distance;
      }
    }
    return best;
  }

  /** Hold G when an armed charge has an opponent beside it, or has waited long enough on cover. */
  private considerDetonation(self: V4PlayerRuntime) {
    if (this.detonateTicks > 0 || self.held.breachCharge) return;
    const center = bodyCenter(self.mover);
    for (const charge of this.world.combat.charges) {
      if (charge.owner !== this.index || !charge.armed || distanceVec3(charge.position, center) < 3.4) continue;
      const caught = this.world.players.some((other) => other.alive && this.world.isEnemy(this.index, other.index) && distanceVec3(bodyCenter(other.mover), charge.position) < 2.6);
      if (caught || this.world.tick - charge.stuckTick > ticksFor(2)) {
        this.detonateTicks = ticksFor(WEAPON_TUNING.breachCharge.holdSec) + 2;
        return;
      }
    }
  }

  think(): V4PlayerInput {
    const world = this.world;
    const self = world.players[this.index];
    const input: V4PlayerInput = { ...NEUTRAL_INPUT, yaw: self.mover.yaw, pitch: self.mover.pitch };
    this.adjustDifficulty(self);
    if (!self.alive || world.match.phase !== 'live') {
      this.intent = 'idle';
      this.aimYaw = self.mover.yaw;
      this.aimPitch = 0;
      this.visibleTicks = this.grappleTicks = this.detonateTicks = 0;
      this.grappleAim = null;
      input.pitch = 0;
      return input;
    }
    if (this.grappleIntervalTicks > 0) this.grappleIntervalTicks--;
    if (this.chargeIntervalTicks > 0) this.chargeIntervalTicks--;
    if (this.siegeIntervalTicks > 0) this.siegeIntervalTicks--;
    if (this.slotLockTicks > 0) this.slotLockTicks--;

    const target = this.selectTarget(self);
    const eye = eyePosition(self.mover);
    const distance = target ? distanceVec3(eye, bodyCenter(target.mover)) : Infinity;
    const visible = target !== null && this.lineOfSight(eye, bodyCenter(target.mover));
    this.visibleTicks = visible ? this.visibleTicks + 1 : 0;
    const threat = this.findThreat(self);

    let wanted: Vec3;
    if (target && visible && distance < BOT_TUNING.sightRangeM) wanted = this.attack(self, target, distance, input);
    else if (target && distance < BOT_TUNING.siegeRangeM) wanted = this.siege(self, target, input);
    else {
      this.intent = 'navigate';
      // With nobody to chase, drift back toward the middle of the street.
      wanted = flatten(subtractVec3(target ? target.mover.position : [0, 0, 0], self.mover.position));
      this.turnToward({ yaw: aimAlong(wanted).yaw, pitch: 0 }, 0.12);
      if (distance > 24) this.requestGrapple(self, wanted);
    }
    if (threat) {
      // Escaping replaces where the legs go; the aim and trigger above still apply.
      this.intent = 'evade';
      wanted = threat.away;
      if (threat.jump && !self.held.jump) input.jump = true;
      if (threat.grapple) this.requestGrapple(self, threat.away);
    }

    const direction = this.steer(self, wanted);
    this.trackProgress(self, lengthVec3(direction) > 0.5);
    let moving = direction;
    if (this.unstickTicks > 0) {
      this.unstickTicks--;
      moving = scaleVec3(rightFlat(self.mover.yaw), this.strafeSign);
      input.jump = !self.held.jump;
    }

    // Slide-hop down the hill: slide while it is fast and falling away, hop before it dies.
    const speed = horizontalSpeed(self.mover);
    const position = self.mover.position;
    const downhill = world.groundHeightAt(position[0] + moving[0], position[2] + moving[2]) < world.groundHeightAt(position[0], position[2]) - 0.08;
    if (downhill && speed > 5.5 && this.intent !== 'attack') {
      input.crouch = true;
      if (self.mover.sliding && !self.held.jump && this.random(this.bucket(0.4), 53) < 0.5) input.jump = true;
    }

    // The grapple press uses the aim of the tick it happens on.
    if (this.grappleAim) {
      this.turnToward(this.grappleAim, 0.5);
      if (this.alignedWith(this.grappleAim, 0.25) && !self.held.grapple) {
        this.aimYaw = this.grappleAim.yaw;
        this.aimPitch = this.grappleAim.pitch;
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

    input.yaw = this.aimYaw;
    input.pitch = clamp(this.aimPitch, -1.45, 1.45);
    input.moveForward = dotVec3(moving, forwardFlat(this.aimYaw));
    input.moveRight = dotVec3(moving, rightFlat(this.aimYaw));
    input.sprint = input.moveForward > 0.4;
    return input;
  }

  hashInto(hasher: StateHasher) {
    hasher.addNumber(this.difficulty);
    hasher.addNumber(this.hitRate);
    hasher.addNumber(this.aimYaw);
    hasher.addNumber(this.aimPitch);
    hasher.addInteger(this.visibleTicks);
    hasher.addInteger(this.strafeSign);
    hasher.addInteger(this.grappleTicks);
    hasher.addInteger(this.detonateTicks);
  }
}
