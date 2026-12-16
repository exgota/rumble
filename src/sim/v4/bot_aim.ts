/**
 * Human-shaped aim: a perception delay, a frozen view until the reaction time passes, a
 * Fitts-timed flick that over- or undershoots, a spring-damper view with a turn cap, a focus cone
 * that tightens while tracking and widens on disturbance, and drift from continuous value noise.
 *
 * Sources: Quake III `BotAimAtEnemy` (worse up close, x0.7 after a reversal) and
 * `BotChangeViewAngles` (over-reaction view model); CS bot view spring (Booth, GDC 2004) and CS2
 * `AimFocusInitial` / `AimFocusDecay`; Looser, Cockburn and Savage (FPS aiming follows Fitts's law).
 */
import type { V4WeaponId, Vec3 } from '../../shared/v4_protocol.ts';
import { APEX_TUNING } from './apex_movement.ts';
import { WEAPON_TUNING } from './combat_weapons.ts';
import { hashUnit3, type StateHasher } from './deterministic_random.ts';
import type { BotTier } from './bot_policy.ts';
import { angleDifference, clamp, lengthVec3, smoothStep, subtractVec3 } from './vector_math.ts';

const DT = 1 / 60;
const DEG = Math.PI / 180;

export interface Aim {
  yaw: number;
  pitch: number;
}

export const aimAlong = (offset: Vec3): Aim => ({ yaw: Math.atan2(-offset[0], -offset[2]), pitch: Math.atan2(offset[1], Math.max(0.05, Math.hypot(offset[0], offset[2]))) });

/** Launch angle that reaches `target` with a gravity-bound projectile, or null when out of range. */
export function ballisticAim(origin: Vec3, target: Vec3, speed: number, gravity: number): Aim | null {
  const offset = subtractVec3(target, origin);
  const flat = Math.max(0.5, Math.hypot(offset[0], offset[2]));
  const squared = speed * speed;
  const discriminant = squared * squared - gravity * (gravity * flat * flat + 2 * offset[1] * squared);
  if (discriminant < 0) return null;
  return { yaw: aimAlong(offset).yaw, pitch: Math.atan((squared - Math.sqrt(discriminant)) / (gravity * flat)) };
}

export const AIM_TUNING = {
  /** Value-noise drift frequency (Hz). */
  driftHz: 1.2,
  /**
   * Reversal: the target's sideways velocity (across the bot's view) flips sign after peaking at
   * least this fast. Each one re-opens the cone, so tighter ADAD rhythms cost the bot more.
   */
  reversalSpeedMps: 2.4,
  /** Extra cone on a reversal, as a multiple of the tier's tracking floor, fading with this time constant (s). */
  reversalRefocus: 5,
  reversalRecoverSec: 0.25,
  /** Sideways speed that counts as moving in the new direction (m/s). */
  reversalConfirmMps: 1,
  /** Focus widening while the bot itself runs fast, and on taking a hit (degrees). */
  selfMotionWidenDegPerTick: 0.05,
  selfMotionSpeedMps: 6,
  flinchDeg: 1.5,
  /** Up close the cone grows by up to half (Quake III's worse-up-close rule). */
  closeRangeM: 4,
  /** Airborne, grappling or sliding targets: one capped multiplier (Uncharted, capped against exploits). */
  mobileTargetScale: 1.25,
  /** Flick overshoot as a fraction of the amplitude, Level 1 to Level 4. */
  overshootFraction: [0.15, 0.11, 0.08, 0.06],
  burstRounds: [3, 7],
  burstPauseSec: [0.15, 0.45],
  courtesyOffsetM: [0.8, 1.4],
  /** View spring used when nothing is being tracked. */
  idleOmega: 7,
} as const;

/** A smooth 1-D value-noise signal in [-1, 1]. */
function valueNoise(time: number, lane: number, index: number, seed: number) {
  const cell = Math.floor(time);
  const t = smoothStep(time - cell);
  const a = hashUnit3(index, cell, lane, seed) * 2 - 1;
  const b = hashUnit3(index, cell + 1, lane, seed) * 2 - 1;
  return a + (b - a) * t;
}

export class BotAim {
  yaw = 0;
  pitch = 0;
  private yawRate = 0;
  private pitchRate = 0;
  focusDeg = 0;
  /** Extra cone from the last target reversal; fades within a few hundred milliseconds. */
  reversalDeg = 0;
  /** The view holds still until this tick (the reaction time after a fresh sighting). */
  frozenUntilTick = -1;
  acquisitionTick = -1;
  acquiredIndex = -1;
  /** First tick the view moved after the latest acquisition, for verification. */
  firstMotionTick = -1;
  private flickOmega = 0;
  private flickUntilTick = -1;
  private flickStartTick = -1;
  private overshootYaw = 0;
  private overshootPitch = 0;
  private flickPending = false;
  private attackDelayTicks = 0;
  /** Carbine burst state. */
  private burstLeft = 0;
  private pauseUntilTick = -1;
  private burstIndex = 0;
  private lastShots = 0;
  /** The current burst lands beside the target on purpose. */
  courtesyActive = false;
  private courtesySide = 1;
  courtesyOffsetM = 0;
  /** Perceived velocity history for the reversal rule. */
  /** Sign of the target's last confirmed sideways motion, and its peak speed since then. */
  private lateralSign = 0;
  private lateralPeak = 0;
  private reversalCooldown = 0;
  reversals = 0;

  constructor(
    readonly index: number,
    private readonly seed: number
  ) {}

  private random(bucket: number, salt: number) {
    return hashUnit3(this.index * 131 + 7, bucket, salt, this.seed);
  }

  setView(yaw: number, pitch: number) {
    this.yaw = yaw;
    this.pitch = pitch;
    this.yawRate = this.pitchRate = 0;
  }

  release() {
    this.acquiredIndex = -1;
    this.frozenUntilTick = -1;
    this.flickPending = false;
    this.courtesyActive = false;
    this.burstLeft = 0;
  }

  /**
   * A fresh sighting: hold the view for the reaction time, then flick. `reactionTicks` already
   * includes any peripheral penalty.
   */
  acquire(tick: number, enemy: number, reactionTicks: number, tier: BotTier) {
    this.acquisitionTick = tick;
    this.acquiredIndex = enemy;
    this.frozenUntilTick = tick + reactionTicks;
    this.firstMotionTick = -1;
    this.flickPending = true;
    this.attackDelayTicks = Math.round(tier.attackDelaySec * 60);
    this.focusDeg = tier.focusInitialDeg;
    this.reversalDeg = 0;
    this.yawRate = this.pitchRate = 0;
    this.burstLeft = 0;
    this.pauseUntilTick = -1;
    this.lateralSign = 0;
    this.lateralPeak = 0;
    this.courtesyActive = this.random(tick, 11) < tier.courtesyMissChance;
    this.courtesySide = this.random(tick, 13) < 0.5 ? -1 : 1;
    const [low, high] = AIM_TUNING.courtesyOffsetM;
    this.courtesyOffsetM = low + (high - low) * this.random(tick, 17);
  }

  /** Earliest tick the trigger may be pulled on this acquisition. */
  get triggerOpenTick() {
    return this.frozenUntilTick + this.attackDelayTicks;
  }

  /** Begin the Fitts-timed flick toward `desired` once the reaction time has run out. */
  private startFlick(tick: number, desired: Aim, halfWidthRad: number, tier: BotTier) {
    const dy = angleDifference(this.yaw, desired.yaw);
    const dp = desired.pitch - this.pitch;
    const amplitude = Math.hypot(dy, dp);
    const id = Math.log2(amplitude / Math.max(0.004, 2 * halfWidthRad) + 1);
    const settle = Math.max(0.06, tier.flickSettleBaseSec * (0.4 + 0.12 * id));
    // 95% settle of a damped spring: about 3 / (zeta * omega).
    this.flickOmega = clamp(3 / (tier.springZeta * settle), tier.springOmega, 55);
    this.flickStartTick = tick;
    this.flickUntilTick = tick + Math.ceil(settle * 60);
    const fraction = AIM_TUNING.overshootFraction[tier.level - 1];
    const sign = this.random(tick, 19) < 0.72 ? 1 : -1;
    this.overshootYaw = dy * fraction * sign;
    this.overshootPitch = dp * fraction * sign;
    this.flickPending = false;
  }

  /** Track the reversal rule and decay or widen the focus cone. Once per tick while engaged. */
  updateFocus(tick: number, perceivedVelocity: Vec3, selfSpeed: number, tookDamage: boolean, tier: BotTier) {
    if (this.reversalCooldown > 0) this.reversalCooldown--;
    // Sideways speed across the view (right is +).
    const lateral = perceivedVelocity[0] * Math.cos(this.yaw) - perceivedVelocity[2] * Math.sin(this.yaw);
    const sign = Math.abs(lateral) >= AIM_TUNING.reversalConfirmMps ? Math.sign(lateral) : 0;
    if (sign !== 0 && sign !== this.lateralSign) {
      if (this.lateralSign !== 0 && this.lateralPeak >= AIM_TUNING.reversalSpeedMps && this.reversalCooldown === 0) {
        this.reversalDeg = Math.max(this.reversalDeg, AIM_TUNING.reversalRefocus * tier.focusFloorDeg);
        this.reversalCooldown = 6;
        this.reversals++;
      }
      this.lateralSign = sign;
      this.lateralPeak = 0;
    }
    this.lateralPeak = Math.max(this.lateralPeak, Math.abs(lateral));
    const floor = tier.focusFloorDeg;
    this.focusDeg = floor + (this.focusDeg - floor) * Math.pow(tier.focusDecay, DT);
    this.reversalDeg *= Math.exp(-DT / AIM_TUNING.reversalRecoverSec);
    if (selfSpeed > AIM_TUNING.selfMotionSpeedMps) this.focusDeg = Math.min(tier.focusInitialDeg + floor, this.focusDeg + AIM_TUNING.selfMotionWidenDegPerTick);
    if (tookDamage) this.focusDeg += AIM_TUNING.flinchDeg;
  }

  /** The cone actually applied this tick, in radians. */
  effectiveFocusRad(distance: number, targetMobile: boolean) {
    let focus = this.focusDeg + this.reversalDeg;
    focus *= 1 + 0.5 * (1 - Math.min(distance, AIM_TUNING.closeRangeM) / AIM_TUNING.closeRangeM);
    if (targetMobile) focus *= AIM_TUNING.mobileTargetScale;
    return focus * DEG;
  }

  /** Continuous drift inside the cone: never steps (fixes the 0.3 s re-roll). */
  driftOffset(tick: number, focusRad: number): Aim {
    const time = (tick / 60) * AIM_TUNING.driftHz;
    return { yaw: focusRad * valueNoise(time, 23, this.index, this.seed), pitch: 0.6 * focusRad * valueNoise(time + 17.3, 29, this.index, this.seed) };
  }

  /** How far off the bot's own lead estimate is, as a multiplier. */
  leadScale(tick: number, tier: BotTier) {
    return tier.leadFraction * (1 + tier.offsetScale * valueNoise((tick / 60) * 0.7, 31, this.index, this.seed));
  }

  /**
   * One tick of the view spring toward `desired`. While frozen nothing moves. `tracking` picks the
   * tier's spring, otherwise a slow idle spring.
   */
  step(tick: number, desired: Aim, halfWidthRad: number, tier: BotTier, tracking: boolean) {
    if (tracking && tick < this.frozenUntilTick) {
      this.yawRate = this.pitchRate = 0;
      return;
    }
    if (tracking && this.flickPending) this.startFlick(tick, desired, halfWidthRad, tier);
    let omega = tracking ? tier.springOmega : AIM_TUNING.idleOmega;
    let targetYaw = desired.yaw,
      targetPitch = desired.pitch;
    if (tracking && tick < this.flickUntilTick) {
      omega = this.flickOmega;
      const progress = (tick - this.flickStartTick) / Math.max(1, this.flickUntilTick - this.flickStartTick);
      const carry = Math.max(0, 1 - progress / 0.6);
      targetYaw += this.overshootYaw * carry;
      targetPitch += this.overshootPitch * carry;
    }
    const zeta = tier.springZeta;
    const maxTurn = tier.maxTurnDegPerSec * DEG;
    const yawError = angleDifference(this.yaw, targetYaw);
    this.yawRate += (omega * omega * yawError - 2 * zeta * omega * this.yawRate) * DT;
    this.pitchRate += (omega * omega * (targetPitch - this.pitch) - 2 * zeta * omega * this.pitchRate) * DT;
    const rate = Math.hypot(this.yawRate, this.pitchRate);
    if (rate > maxTurn) {
      this.yawRate *= maxTurn / rate;
      this.pitchRate *= maxTurn / rate;
    }
    const beforeYaw = this.yaw,
      beforePitch = this.pitch;
    this.yaw += this.yawRate * DT;
    this.pitch = clamp(this.pitch + this.pitchRate * DT, -1.45, 1.45);
    if (tracking && this.firstMotionTick < 0 && this.acquiredIndex >= 0 && (this.yaw !== beforeYaw || this.pitch !== beforePitch)) this.firstMotionTick = tick;
  }

  /** Instant snap used for the grapple press (that aim is its own fast spring in a human too). */
  snap(aim: Aim) {
    this.yaw = aim.yaw;
    this.pitch = aim.pitch;
    this.yawRate = this.pitchRate = 0;
  }

  angularError(aim: Aim) {
    return Math.hypot(angleDifference(this.yaw, aim.yaw), aim.pitch - this.pitch);
  }

  /** The bot believes it is on target: inside the tier-widened half width, trigger window open. */
  onTarget(tick: number, aim: Aim, halfWidthRad: number, tier: BotTier) {
    if (tick < this.triggerOpenTick) return false;
    const skill = (tier.level - 1) / 3;
    return this.angularError(aim) < halfWidthRad * (1 + 0.6 * (1 - skill));
  }

  /**
   * Carbine trigger: bursts of 3 to 7 rounds with 0.15 to 0.45 s pauses from the hash, so no two
   * bots and no two bursts share a rhythm (replaces the `tick % 40` metronome).
   */
  carbineTrigger(tick: number, shotsFired: number, wantsToShoot: boolean) {
    const fired = shotsFired - this.lastShots;
    this.lastShots = shotsFired;
    if (this.burstLeft > 0 && fired > 0) {
      this.burstLeft = Math.max(0, this.burstLeft - fired);
      if (this.burstLeft === 0) {
        const [low, high] = AIM_TUNING.burstPauseSec;
        this.pauseUntilTick = tick + Math.round((low + (high - low) * this.random(this.burstIndex, 37)) * 60);
        // The courtesy miss is one burst long.
        this.courtesyActive = false;
      }
    }
    if (!wantsToShoot || tick < this.pauseUntilTick) return false;
    if (this.burstLeft === 0) {
      const [low, high] = AIM_TUNING.burstRounds;
      this.burstIndex++;
      this.burstLeft = low + Math.floor((high - low + 1) * this.random(this.burstIndex, 41));
    }
    return true;
  }

  /** Where the courtesy burst goes: beside the target, across the line of fire. */
  courtesyPoint(eye: Vec3, target: Vec3): Vec3 {
    const dx = target[0] - eye[0],
      dz = target[2] - eye[2];
    const flat = Math.max(0.1, Math.hypot(dx, dz));
    const side = this.courtesySide * this.courtesyOffsetM;
    return [target[0] + (-dz / flat) * side, target[1] - 0.3, target[2] + (dx / flat) * side];
  }

  hashInto(hasher: StateHasher) {
    hasher.addNumber(this.yaw);
    hasher.addNumber(this.pitch);
    hasher.addNumber(this.yawRate);
    hasher.addNumber(this.pitchRate);
    hasher.addNumber(this.focusDeg);
    hasher.addNumber(this.reversalDeg);
    hasher.addInteger(this.frozenUntilTick);
    hasher.addInteger(this.acquiredIndex);
    hasher.addInteger(this.flickUntilTick);
    hasher.addInteger(this.burstLeft);
    hasher.addInteger(this.pauseUntilTick);
    hasher.addBoolean(this.courtesyActive);
    hasher.addInteger(this.reversals);
    hasher.addInteger(this.lateralSign);
    hasher.addNumber(this.lateralPeak);
  }
}

/**
 * Where to point for each weapon, from perceived position and velocity only (no true-velocity
 * reads). `leadScale` is the tier's lead fraction with its own estimation error.
 */
export function aimPointFor(weapon: V4WeaponId, eye: Vec3, center: Vec3, velocity: Vec3, feetY: number, grounded: boolean, leadScale: number, splashFeet: boolean, groundAt: (x: number, z: number) => number): { point: Vec3; aim: Aim | null } {
  const distance = lengthVec3(subtractVec3(center, eye));
  const predict = (time: number): Vec3 => {
    const t = time * leadScale;
    const point: Vec3 = [center[0] + velocity[0] * t, center[1], center[2] + velocity[2] * t];
    if (!grounded) point[1] += velocity[1] * t - 0.5 * APEX_TUNING.gravity * t * t;
    point[1] = Math.max(point[1], groundAt(point[0], point[2]) + 0.2);
    return point;
  };
  switch (weapon) {
    case 'rocket_launcher': {
      const point = predict(distance / WEAPON_TUNING.rocket.speed + 0.1);
      if (grounded && splashFeet) point[1] = feetY + 0.3;
      return { point, aim: aimAlong(subtractVec3(point, eye)) };
    }
    case 'frag_mortar': {
      const point = predict(distance / WEAPON_TUNING.mortar.speed + 0.1);
      return { point, aim: ballisticAim(eye, point, WEAPON_TUNING.mortar.speed, WEAPON_TUNING.mortar.gravity) };
    }
    default: {
      // Hitscan: lead only the 100 ms the bot's own perception runs behind.
      const point = predict(0.1);
      return { point, aim: aimAlong(subtractVec3(point, eye)) };
    }
  }
}
