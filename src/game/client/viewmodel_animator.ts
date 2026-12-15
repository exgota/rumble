/**
 * Hand-free first-person weapon animation: no hands, no animation graph. One damped spring drives
 * everything, after Ryan Juckett's closed-form damped springs and David Rosen's procedural
 * animation talk (GDC 2014):
 *
 *   - the weapon's base pose: recoil kick and muzzle rise, look sway, walk bob, slide cant,
 *     airborne dip and landing thump, grapple sway, equip dip and settle;
 *   - every moving sub-part of the rig: breech, blast shutter, bolt, magazine, mortar drum,
 *     barrel, latch and leaf sight, cutter vent louvres, sling jaws, portal aperture ring and
 *     charge cell, each chasing a pose target that the reload walks through in three or four steps
 *     (unlatch, eject or vent, fresh ammo, lock).
 *
 * Critically damped springs (zeta 1) settle recoil and equip with no wobble. Underdamped springs
 * (zeta 0.55 to 0.75) give sway, landings, cants and latches a little overshoot, which reads as
 * heavy steel. The springs are solved exactly per frame, so the motion does not depend
 * on frame rate.
 *
 * Coordinates: the base pose is in camera space (x right, y up, z back) and rotates about the
 * grip. Part poses are in weapon space (+X right, +Y up, +Z muzzle) about each part's anchor.
 */
import type { PvpWeaponId, Quat, Vec3 } from '../../shared/v4_protocol';
import { CARBINE_CASING_POOL, CARBINE_COUNTER_PIPS, MORTAR_CHAMBER_COUNT, SLING_CHARGE_LAMPS, type WeaponRig } from '../../voxel/assets_weapon_viewmodels';

// ------------------------------------------------------------------------------------------ spring

/**
 * Second-order damped spring x'' = -omega^2 (x - target) - 2 zeta omega x', advanced with Juckett's
 * exact coefficients for the step (under-, critically and over-damped cases).
 */
export class DampedSpring {
  value: number;
  velocity = 0;
  target: number;

  constructor(
    public angularFrequency: number,
    public dampingRatio: number,
    initial = 0,
  ) {
    this.value = initial;
    this.target = initial;
  }

  step(seconds: number): number {
    const omega = this.angularFrequency;
    const zeta = this.dampingRatio;
    if (omega < 1e-4 || seconds <= 0) return this.value;
    let pp: number, pv: number, vp: number, vv: number;
    if (zeta > 1 + 1e-4) {
      const za = -omega * zeta;
      const zb = omega * Math.sqrt(zeta * zeta - 1);
      const z1 = za - zb, z2 = za + zb;
      const e1 = Math.exp(z1 * seconds), e2 = Math.exp(z2 * seconds);
      const e1Over = e1 / (2 * zb), e2Over = e2 / (2 * zb);
      const z1e1Over = z1 * e1Over, z2e2Over = z2 * e2Over;
      pp = e1Over * z2 - z2e2Over + e2;
      pv = -e1Over + e2Over;
      vp = (z1e1Over - z2e2Over + e2) * z2;
      vv = -z1e1Over + z2e2Over;
    } else if (zeta < 1 - 1e-4) {
      const omegaZeta = omega * zeta;
      const alpha = omega * Math.sqrt(1 - zeta * zeta);
      const decay = Math.exp(-omegaZeta * seconds);
      const cos = Math.cos(alpha * seconds), sin = Math.sin(alpha * seconds);
      const expSin = decay * sin, expCos = decay * cos;
      const expOmegaZetaSinOverAlpha = (decay * omegaZeta * sin) / alpha;
      pp = expCos + expOmegaZetaSinOverAlpha;
      pv = expSin / alpha;
      vp = -expSin * alpha - omegaZeta * expOmegaZetaSinOverAlpha;
      vv = expCos - expOmegaZetaSinOverAlpha;
    } else {
      const decay = Math.exp(-omega * seconds);
      const timeDecay = seconds * decay;
      const timeDecayOmega = timeDecay * omega;
      pp = timeDecayOmega + decay;
      pv = timeDecay;
      vp = -omega * timeDecayOmega;
      vv = -timeDecayOmega + decay;
    }
    const offset = this.value - this.target;
    this.value = offset * pp + this.velocity * pv + this.target;
    this.velocity = offset * vp + this.velocity * vv;
    return this.value;
  }

  /** Jump to a value at rest (a part that reappears somewhere else). */
  snap(value: number): void {
    this.value = value;
    this.velocity = 0;
  }
}

class SpringTriple {
  readonly x: DampedSpring;
  readonly y: DampedSpring;
  readonly z: DampedSpring;
  constructor(omega: number, zeta: number) {
    this.x = new DampedSpring(omega, zeta);
    this.y = new DampedSpring(omega, zeta);
    this.z = new DampedSpring(omega, zeta);
  }
  step(seconds: number): Vec3 {
    return [this.x.step(seconds), this.y.step(seconds), this.z.step(seconds)];
  }
  setTarget(target: Vec3): void {
    this.x.target = target[0];
    this.y.target = target[1];
    this.z.target = target[2];
  }
  kick(velocity: Vec3): void {
    this.x.velocity += velocity[0];
    this.y.velocity += velocity[1];
    this.z.velocity += velocity[2];
  }
  snap(value: Vec3): void {
    this.x.snap(value[0]);
    this.y.snap(value[1]);
    this.z.snap(value[2]);
  }
}

// ------------------------------------------------------------------------------------------ math

const IDENTITY: Quat = [0, 0, 0, 1];
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const smoothstep = (value: number, edge0: number, edge1: number) => {
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
};

export function axisAngle(axis: Vec3, angle: number): Quat {
  const s = Math.sin(angle / 2);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
}

export function multiplyQuat(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

/** Pitch (about x), then yaw (about y), then roll (about z), applied to the weapon in that order. */
function eulerQuat(pitch: number, yaw: number, roll: number): Quat {
  return multiplyQuat(multiplyQuat(axisAngle([0, 0, 1], roll), axisAngle([0, 1, 0], yaw)), axisAngle([1, 0, 0], pitch));
}

// ------------------------------------------------------------------------------------------ tuning

interface WeaponFeel {
  /** Grip position in camera space at rest (x right, y up, z back). */
  rest: Vec3;
  /**
   * Rest aim, radians: positive turns the muzzle toward the crosshair (left) and lifts it. Turning a
   * short, boxy weapon in shows its near flank and top; aimed straight ahead it shows its rear plate.
   */
  restYaw: number;
  restPitch: number;
  /** 0 (light) to 1 (heavy): slows the equip and deepens the settle. */
  weight: number;
  /** Peak recoil travel back (m) and muzzle rise (rad) of one shot. */
  kickBack: number;
  kickRise: number;
  /** Camera-space cant and nose lift held through a reload or overheat. */
  reloadRoll: number;
  reloadPitch: number;
}

/**
 * Rest framing after visdev_1: every receiver runs straight down the view from the lower right, its
 * long axis converging on the crosshair, the muzzle low and right of it, and the grip, which sits
 * at the back of each rig, hanging below the bottom of the screen. Rests are solved from each rig's
 * muzzle (metres from the grip) and a target muzzle position on screen.
 */
const FEEL: Record<PvpWeaponId, WeaponFeel> = {
  rocket_launcher: { rest: [0.33, -0.384, -0.356], restYaw: 0, restPitch: 0, weight: 1, kickBack: 0.07, kickRise: 0.06, reloadRoll: 0.26, reloadPitch: 0.06 },
  kinetic_carbine: { rest: [0.264, -0.369, -0.376], restYaw: 0, restPitch: 0, weight: 0.35, kickBack: 0.014, kickRise: 0.016, reloadRoll: -0.42, reloadPitch: 0.05 },
  thermal_cutter: { rest: [0.25, -0.37, -0.33], restYaw: 0, restPitch: 0, weight: 0.6, kickBack: 0.0025, kickRise: 0.003, reloadRoll: 0.26, reloadPitch: 0.08 },
  frag_mortar: { rest: [0.25, -0.444, -0.346], restYaw: 0, restPitch: 0, weight: 0.85, kickBack: 0.05, kickRise: 0.09, reloadRoll: 0.22, reloadPitch: 0.14 },
  gravity_sling: { rest: [0.25, -0.38, -0.34], restYaw: 0, restPitch: 0, weight: 0.7, kickBack: 0.035, kickRise: 0.035, reloadRoll: 0.2, reloadPitch: 0.06 },
  portal_projector: { rest: [0.285, -0.378, -0.556], restYaw: 0, restPitch: 0, weight: 0.5, kickBack: 0.022, kickRise: 0.03, reloadRoll: 0.2, reloadPitch: 0.06 },
};

/** Peak of a critically damped spring kicked with velocity v is v / (omega e). */
const kickFor = (peak: number, omega: number) => peak * omega * Math.E;

const RECOIL_OMEGA = 24;
const EQUIP_DIP_SECONDS = 0.11;
/** How far each cutter louvre row swings open from flush on overheat, radians. */
const CUTTER_VENT_OPEN = 1.1;
/** How long a Grav Sling shot holds its claws flared and its core flaring, seconds. */
const SLING_SHOT_FLARE_SECONDS = 0.3;

export interface ViewmodelMotion {
  /** Horizontal speed, m/s. */
  speed: number;
  verticalSpeed: number;
  grounded: boolean;
  sliding: boolean;
  wallrunning: boolean;
  grappling: boolean;
}

export interface ViewmodelWeaponState {
  rounds: number;
  capacity: number;
  /** 0..1 through a reload, or -1 when not reloading. */
  reloadProgress: number;
  /** 0 ready, 1 just fired (cooldown). */
  cooldown: number;
  cutterHeat: number;
  cutterOverheated: boolean;
  slingHolding: boolean;
  slingLift: number;
  portalNextEnd: 0 | 1;
}

export const STILL_MOTION: ViewmodelMotion = { speed: 0, verticalSpeed: 0, grounded: true, sliding: false, wallrunning: false, grappling: false };
export const READY_WEAPON: ViewmodelWeaponState = {
  rounds: 1,
  capacity: 1,
  reloadProgress: -1,
  cooldown: 0,
  cutterHeat: 0,
  cutterOverheated: false,
  slingHolding: false,
  slingLift: 0,
  portalNextEnd: 0,
};

/** A rigid part's pose relative to the rest pose: rotate about `about`, then translate. */
export interface PartPose {
  translation: Vec3;
  rotation: Quat;
  /** Rotation centre, metres from the grip in weapon space. */
  about: Vec3;
  visible: boolean;
}

interface Casing {
  age: number;
  position: Vec3;
  velocity: Vec3;
  spin: number;
  spinRate: number;
}

// ------------------------------------------------------------------------------------------ animator

export class ViewmodelAnimator {
  private target: PvpWeaponId;
  private current: PvpWeaponId;
  private clock = 0;
  private walkPhase = 0;
  private wasGrounded = true;
  private lastVerticalSpeed = 0;
  private lookX = 0;
  private lookY = 0;
  private lastFire = -10;
  private motion: ViewmodelMotion = STILL_MOTION;
  private weapon: ViewmodelWeaponState = READY_WEAPON;
  private previousReload = -1;

  // Base pose springs.
  private readonly recoil = new SpringTriple(RECOIL_OMEGA, 1);
  private readonly recoilTurn = new SpringTriple(RECOIL_OMEGA, 1);
  private readonly sway = new SpringTriple(10, 0.65);
  private readonly swayTurn = new SpringTriple(11, 0.62);
  private readonly bounce = new SpringTriple(13, 0.55);
  private readonly cant = new SpringTriple(9, 0.7);
  private readonly equipDip = new DampedSpring(26, 1, 0);
  private readonly settle = new SpringTriple(12, 0.58);
  private equipPending = false;
  private dipHeld = 0;
  /** Clock time at which the rising weapon lands its weight, or Infinity. */
  private settleAt = Infinity;
  private drumSpun = false;

  // Part springs, keyed by name; casings are simple ballistic bodies.
  private readonly parts = new Map<string, DampedSpring>();
  private readonly casings: Casing[] = Array.from({ length: CARBINE_CASING_POOL }, () => ({ age: 9, position: [0, 0, 0], velocity: [0, 0, 0], spin: 0, spinRate: 0 }));
  private nextCasing = 0;
  private spentAge = 9;
  private ringAngle = 0;
  private readonly ringSpin = new DampedSpring(3.5, 1, 0.6);
  private jitter = 0;

  constructor(initial: PvpWeaponId = 'rocket_launcher') {
    this.target = initial;
    this.current = initial;
  }

  /** The weapon on screen now; it trails `equipped` until the dip reaches its lowest point. */
  get shown(): PvpWeaponId {
    return this.current;
  }

  get equipped(): PvpWeaponId {
    return this.target;
  }

  equip(id: PvpWeaponId, immediate = false): void {
    if (immediate) {
      this.target = this.current = id;
      this.equipPending = false;
      this.equipDip.snap(0);
      this.equipDip.target = 0;
      this.resetParts();
      return;
    }
    if (id === this.target) return;
    this.target = id;
    this.equipPending = true;
    this.equipDip.target = 1;
    this.dipHeld = 0;
  }

  /** A shot left the weapon in the hands now. */
  fire(id: PvpWeaponId): void {
    if (id !== this.current) return;
    const feel = FEEL[id];
    this.lastFire = this.clock;
    const side = Math.sin(this.clock * 47.3);
    this.recoil.kick([0, kickFor(feel.kickBack * 0.12, RECOIL_OMEGA), kickFor(feel.kickBack, RECOIL_OMEGA)]);
    this.recoilTurn.kick([kickFor(feel.kickRise, RECOIL_OMEGA), kickFor(feel.kickRise * 0.18 * side, RECOIL_OMEGA), kickFor(feel.kickRise * 0.22 * side, RECOIL_OMEGA)]);
    switch (id) {
      case 'rocket_launcher':
        this.part('breech', 30, 1).velocity += kickFor(0.045, 30);
        this.part('shutter', 18, 0.6).velocity += 22;
        if (this.weapon.rounds > 1) this.part('warhead_slide', 16, 0.62).snap(0.22);
        break;
      case 'kinetic_carbine': {
        this.part('bolt', 55, 1).velocity += kickFor(0.05, 55);
        const casing = this.casings[this.nextCasing];
        this.nextCasing = (this.nextCasing + 1) % this.casings.length;
        const spread = Math.sin(this.clock * 91.7);
        casing.age = 0;
        casing.position = [0, 0, 0];
        casing.velocity = [-1.9 - 0.3 * spread, 1.5 + 0.4 * spread, -0.35];
        casing.spin = 0;
        casing.spinRate = 26 + 8 * spread;
        break;
      }
      case 'frag_mortar':
        this.part('drum', 22, 0.62).target += (Math.PI * 2) / MORTAR_CHAMBER_COUNT;
        break;
      case 'gravity_sling':
        // The claws snap wide open and the core flares as the field throws.
        this.part('claws', 16, 0.55).velocity += 16;
        this.part('core_push', 30, 0.5).velocity += 1.4;
        break;
      case 'portal_projector':
        this.ringSpin.velocity += 60;
        this.part('breech', 20, 0.55).velocity -= 6;
        break;
      case 'thermal_cutter':
        break;
    }
  }

  /** Mouse look in screen pixels this frame: the weapon lags the turn. */
  look(deltaX: number, deltaY: number): void {
    this.lookX = clamp(this.lookX + deltaX, -400, 400);
    this.lookY = clamp(this.lookY + deltaY, -400, 400);
  }

  update(seconds: number, motion: ViewmodelMotion, weapon: ViewmodelWeaponState): void {
    const dt = clamp(seconds, 0, 0.1);
    this.clock += dt;
    this.motion = motion;
    this.weapon = weapon;
    this.updateEquip(dt);
    this.updateMovement(dt);
    this.updateParts(dt);
  }

  private updateEquip(dt: number): void {
    const dip = this.equipDip.step(dt);
    if (this.equipPending && dip > 0.9) {
      this.dipHeld += dt;
      if (this.dipHeld >= 0.02) {
        this.current = this.target;
        this.equipPending = false;
        this.equipDip.target = 0;
        this.resetParts();
        this.settleAt = this.clock + 2.2 / this.riseFrequency();
      }
    }
    // Heavier weapons rise more slowly and land their weight with a deeper settle.
    this.equipDip.angularFrequency = this.equipPending ? 1 / EQUIP_DIP_SECONDS / 0.36 : this.riseFrequency();
    if (this.clock >= this.settleAt) {
      this.settleAt = Infinity;
      this.settle.kick([0, -0.3 * (0.3 + FEEL[this.current].weight), 0]);
    }
  }

  private riseFrequency(): number {
    return 26 - 12 * FEEL[this.current].weight;
  }

  private updateMovement(dt: number): void {
    const m = this.motion;
    const feel = FEEL[this.current];
    // Look sway: the weapon trails the turn and rolls into it.
    this.sway.setTarget([clamp(-this.lookX * 0.00009, -0.03, 0.03), clamp(this.lookY * 0.00009, -0.03, 0.03), 0]);
    this.swayTurn.setTarget([clamp(this.lookY * 0.0005, -0.08, 0.08), clamp(this.lookX * 0.0006, -0.1, 0.1), clamp(this.lookX * 0.0008, -0.12, 0.12)]);
    this.lookX *= Math.exp(-dt * 14);
    this.lookY *= Math.exp(-dt * 14);

    // Walk bob on the ground, none in a slide.
    const walking = m.grounded && !m.sliding ? clamp(m.speed / 7.5, 0, 1.4) : 0;
    this.walkPhase += dt * (5 + m.speed * 0.95) * (walking > 0.05 ? 1 : 0);
    // Landing thump: a downward kick sized by the fall.
    if (m.grounded && !this.wasGrounded) {
      const impact = clamp(-this.lastVerticalSpeed, 0, 16);
      this.bounce.kick([0, -0.05 * impact * (0.6 + 0.4 * feel.weight), 0]);
      this.cant.kick([-0.05 * impact, 0, 0]);
    }
    this.wasGrounded = m.grounded;
    this.lastVerticalSpeed = m.verticalSpeed;
    // Airborne: the weapon dips against a rise and lifts in a fall.
    this.bounce.setTarget([0, m.grounded ? 0 : clamp(-m.verticalSpeed * 0.0025, -0.025, 0.02), 0]);
    // Slide-hop cant, wall-run lean, grapple pull.
    const grappleSwing = m.grappling ? Math.sin(this.clock * 2.6) * 0.05 : 0;
    const reload = this.reloadPose();
    this.cant.setTarget([
      reload.pitch + (m.sliding ? -0.06 : 0) + (m.grappling ? -0.05 : 0),
      m.grappling ? 0.04 : 0,
      reload.roll + (m.sliding ? 0.24 : 0) + (m.wallrunning ? -0.12 : 0) + (m.grappling ? -0.1 + grappleSwing : 0),
    ]);
    this.recoil.step(dt);
    this.recoilTurn.step(dt);
    this.sway.step(dt);
    this.swayTurn.step(dt);
    this.bounce.step(dt);
    this.cant.step(dt);
    this.settle.step(dt);
  }

  /** Cant and lift held through a reload (or a cutter overheat), eased in and out. */
  private reloadPose(): { roll: number; pitch: number } {
    const feel = FEEL[this.current];
    const w = this.weapon;
    let amount = 0;
    if (this.current === 'thermal_cutter') amount = w.cutterOverheated ? 1 : 0;
    else if (w.reloadProgress >= 0) amount = smoothstep(w.reloadProgress, 0, 0.18) * (1 - smoothstep(w.reloadProgress, 0.82, 1));
    return { roll: feel.reloadRoll * amount, pitch: feel.reloadPitch * amount };
  }

  /** The weapon's camera-space pose about the grip: offset and rotation. */
  pose(): { offset: Vec3; rotation: Quat } {
    const feel = FEEL[this.current];
    const m = this.motion;
    const moving = clamp(m.speed / 4, 0, 1);
    const walking = m.grounded && !m.sliding ? clamp(m.speed / 7.5, 0, 1.4) : 0;
    const bobX = Math.sin(this.walkPhase) * 0.011 * walking;
    const bobY = -Math.abs(Math.cos(this.walkPhase)) * 0.012 * walking;
    const breathe = Math.sin(this.clock * 1.7) * 0.0024 * (1 - moving);
    const drift = Math.sin(this.clock * 0.63) * 0.0016 * (1 - moving);
    const dip = this.equipDip.value;
    const recoil = [this.recoil.x.value, this.recoil.y.value, this.recoil.z.value];
    const offset: Vec3 = [
      feel.rest[0] + this.sway.x.value + bobX + drift + dip * 0.06,
      feel.rest[1] + this.sway.y.value + bobY + breathe + this.bounce.y.value + this.settle.y.value - dip * 0.26 + recoil[1] + (m.sliding ? -0.02 : 0),
      feel.rest[2] + recoil[2] + (m.grappling ? 0.03 : 0),
    ];
    const pitch = feel.restPitch + this.recoilTurn.x.value + this.swayTurn.x.value + this.cant.x.value - dip * 0.75 + this.settle.y.value * 2;
    const yaw = feel.restYaw + this.recoilTurn.y.value + this.swayTurn.y.value + this.cant.y.value;
    const roll = this.recoilTurn.z.value + this.swayTurn.z.value + this.cant.z.value - dip * 0.35 + bobX * 1.5;
    // The weapon's +Z muzzle turned to face down the camera's -Z.
    const rotation = multiplyQuat(eulerQuat(pitch, yaw, roll), axisAngle([0, 1, 0], Math.PI));
    return { offset, rotation };
  }

  // -------------------------------------------------------------------------------------- parts

  private part(name: string, omega: number, zeta: number, initial = 0): DampedSpring {
    let spring = this.parts.get(name);
    if (!spring) {
      spring = new DampedSpring(omega, zeta, initial);
      this.parts.set(name, spring);
    }
    return spring;
  }

  private resetParts(): void {
    this.parts.clear();
    for (const casing of this.casings) casing.age = 9;
    this.spentAge = 9;
    this.previousReload = -1;
    this.drumSpun = false;
  }

  private updateParts(dt: number): void {
    const w = this.weapon;
    const p = w.reloadProgress;
    const started = p >= 0 && (this.previousReload < 0 || p < this.previousReload);
    this.previousReload = p;
    this.jitter = Math.sin(this.clock * 173.1) * Math.sin(this.clock * 61.7);
    switch (this.current) {
      case 'rocket_launcher': {
        const reloading = p >= 0;
        this.part('breech', 30, 1).target = reloading && p < 0.82 ? 0.055 * smoothstep(p, 0, 0.15) : 0;
        this.part('breech', 30, 1).dampingRatio = reloading && p >= 0.82 ? 0.55 : 1;
        this.part('shutter', 18, 0.6).target = reloading && p < 0.86 ? 1.25 : 0;
        if (started) this.spentAge = 9;
        if (reloading && p > 0.12 && this.spentAge > 5) this.spentAge = 0;
        if (reloading && p > 0.55 && p < 0.6) this.part('warhead_slide', 16, 0.62).snap(0.24);
        this.part('warhead_slide', 16, 0.62).target = 0;
        this.spentAge += dt;
        break;
      }
      case 'kinetic_carbine': {
        const bolt = this.part('bolt', 55, 1);
        bolt.target = p >= 0 && p > 0.72 && p < 0.9 ? 0.06 : 0;
        bolt.dampingRatio = p >= 0 && p >= 0.9 ? 0.6 : 1;
        const mag = this.part('mag_drop', 13, 0.62);
        if (p < 0) mag.target = 0;
        else if (p < 0.42) mag.target = p > 0.1 ? 1 : 0;
        else {
          if (mag.target === 1) mag.snap(1);
          mag.target = p > 0.48 ? 0 : 1;
        }
        for (const casing of this.casings) {
          if (casing.age > 1) continue;
          casing.age += dt;
          casing.velocity[1] -= 9.8 * dt;
          for (let a = 0; a < 3; a++) casing.position[a] += casing.velocity[a] * dt;
          casing.spin += casing.spinRate * dt;
        }
        break;
      }
      case 'thermal_cutter':
        // The louvres crack open as heat builds and swing wide open on overheat.
        this.part('vents', 11, 0.55).target = w.cutterOverheated ? 1 : 0.15 * smoothstep(w.cutterHeat, 0.4, 0.9);
        break;
      case 'frag_mortar': {
        const drum = this.part('drum', 22, 0.62);
        const barrel = this.part('barrel', 13, 0.6);
        const latch = this.part('latch', 24, 0.6);
        const leaf = this.part('leaf_sight', 14, 0.6);
        latch.target = p >= 0 && p > 0.02 && p < 0.86 ? -0.95 : 0;
        leaf.target = p >= 0 && p > 0.04 && p < 0.8 ? -1.35 : 0;
        if (p >= 0) {
          barrel.target = p > 0.06 && p < 0.84 ? 0.62 : 0;
          barrel.dampingRatio = p >= 0.84 ? 0.5 : 0.7;
          if (p > 0.24 && !this.drumSpun) {
            drum.target += Math.PI * 2;
            this.drumSpun = true;
          }
          drum.angularFrequency = p > 0.24 && p < 0.7 ? 9 : 22;
        } else {
          barrel.target = 0;
          this.drumSpun = false;
          drum.angularFrequency = 22;
        }
        break;
      }
      case 'gravity_sling': {
        const claws = this.part('claws', 16, 0.55);
        const shot = this.clock - this.lastFire < SLING_SHOT_FLARE_SECONDS;
        claws.target = shot ? 0.75 : w.slingHolding ? 0.42 + 0.07 * Math.sin(this.clock * 7) : w.slingLift > 0 ? 0.5 * w.slingLift : 0;
        this.part('core_push', 30, 0.5).target = 0;
        break;
      }
      case 'portal_projector': {
        this.ringSpin.target = w.cooldown > 0 ? 3 : 0.6;
        const spin = this.ringSpin.step(dt);
        this.ringAngle += spin * dt;
        // The charge cell pops up and back while the rings recharge, then slams home.
        const recharge = w.cooldown > 0 ? 1 - w.cooldown : 1;
        const breech = this.part('breech', 20, 0.55);
        breech.target = recharge > 0.02 && recharge < 0.72 ? 1 : 0;
        break;
      }
    }
    for (const spring of this.parts.values()) spring.step(dt);
  }

  /** Every rig part's pose this frame, in `rig.parts` order. */
  partPoses(rig: WeaponRig): PartPose[] {
    const w = this.weapon;
    const p = w.reloadProgress;
    const anchor = (name: string): Vec3 => rig.anchors[name]?.point ?? [0, 0, 0];
    const value = (name: string): number => this.parts.get(name)?.value ?? 0;
    const firing = this.clock - this.lastFire < 0.14;
    const still = (visible = true, about: Vec3 = [0, 0, 0]): PartPose => ({ translation: [0, 0, 0], rotation: IDENTITY, about, visible });
    const hinge = (name: string, angle: number): PartPose => {
      const a = rig.anchors[name];
      return { translation: [0, 0, 0], rotation: axisAngle(a.axis ?? [1, 0, 0], angle), about: a.point, visible: true };
    };
    return rig.parts.map((part): PartPose => {
      const name = part.name;
      switch (rig.id) {
        case 'rocket_launcher': {
          const breech = value('breech');
          if (name === 'breech') return { ...still(), translation: [0, 0, -breech] };
          if (name === 'shutter') return { ...hinge('shutter', value('shutter')), translation: [0, 0, -breech] };
          if (name === 'warhead') {
            const loaded = w.rounds > 0 || (p >= 0 && p > 0.55);
            return { ...still(loaded), translation: [0, 0, -value('warhead_slide')] };
          }
          if (name === 'spent') {
            const t = this.spentAge;
            if (t > 0.7) return still(false);
            // Thrown out of the open breech: back past the eye, right and down.
            const translation: Vec3 = [-0.9 * t, 0.6 * t - 4.9 * t * t, -1.6 * t - 0.06];
            return { translation, rotation: axisAngle([1, 0, 0], -5 * t), about: anchor('spent'), visible: true };
          }
          return still();
        }
        case 'kinetic_carbine': {
          if (name === 'bolt') return { ...still(), translation: [0, 0, -value('bolt')] };
          if (name === 'magazine') {
            const drop = value('mag_drop');
            const shown = p < 0 || p < 0.36 || p > 0.44;
            return { translation: [0.07 * drop, -0.16 * drop, 0.01 * drop], rotation: axisAngle([0, 0, 1], -0.5 * drop), about: anchor('magazine'), visible: shown };
          }
          const pip = /^pip(\d)$/.exec(name);
          if (pip) {
            const lit = p >= 0 ? Math.floor(p * CARBINE_COUNTER_PIPS + 0.001) : Math.ceil((w.rounds / Math.max(1, w.capacity)) * CARBINE_COUNTER_PIPS - 1e-6);
            return still(Number(pip[1]) < lit);
          }
          const casingMatch = /^casing(\d)$/.exec(name);
          if (casingMatch) {
            const casing = this.casings[Number(casingMatch[1])];
            if (!casing || casing.age > 0.6) return still(false);
            return { translation: [...casing.position] as Vec3, rotation: axisAngle([0.3, 0, 0.95], casing.spin), about: anchor('eject'), visible: true };
          }
          return still();
        }
        case 'thermal_cutter': {
          const hot = w.cutterOverheated || w.cutterHeat > 0.55;
          const vents = /^vents_(left|right)(_hot)?$/.exec(name);
          if (vents) {
            const side = vents[1] === 'right' ? 1 : -1;
            return { ...hinge(`vents_${vents[1]}`, side * CUTTER_VENT_OPEN * value('vents')), visible: Boolean(vents[2]) === hot };
          }
          if (name === 'vent_glow') return still(hot && (!w.cutterOverheated || Math.sin(this.clock * 23) > -0.2));
          const shake = firing ? 0.0022 * this.jitter : 0;
          if (name === 'emitter_upper') return { ...still(), translation: [shake * 0.5, shake, 0] };
          if (name === 'emitter_lower') return { ...still(), translation: [-shake * 0.5, -shake, 0] };
          if (name === 'filament') {
            // The filament dies on overheat and flickers back as it cools.
            const glow = w.cutterOverheated ? Math.sin(this.clock * 31) > 0.6 - w.cutterHeat : true;
            return still(glow);
          }
          return still();
        }
        case 'frag_mortar': {
          if (name === 'drum') return hinge('drum', value('drum'));
          if (name === 'barrel') return hinge('barrel', value('barrel'));
          if (name === 'latch') return hinge('latch', value('latch'));
          if (name === 'leaf_sight') return hinge('leaf_sight', value('leaf_sight'));
          if (name === 'lamp') return still(w.rounds > 0 && (this.clock * 2.2) % 1 < 0.55);
          return still();
        }
        case 'gravity_sling': {
          const claw = /^claw(\d)$/.exec(name);
          if (claw) return hinge(name, -value('claws'));
          const shot = this.clock - this.lastFire < SLING_SHOT_FLARE_SECONDS;
          const push = 0.6 * value('core_push');
          if (name === 'core') return { ...still(), translation: [0, 0, push + (w.slingHolding ? 0.005 * Math.sin(this.clock * 12) : 0)] };
          if (name === 'core_flare') return { ...still(shot || (w.slingHolding ? Math.sin(this.clock * 12) > -0.3 : w.slingLift > 0)), translation: [0, 0, push] };
          const lamp = /^charge(\d)$/.exec(name);
          if (lamp) return still(Number(lamp[1]) < Math.round((1 - w.cooldown) * SLING_CHARGE_LAMPS));
          return still();
        }
        case 'portal_projector': {
          if (name === 'aperture') return hinge('ring', this.ringAngle);
          if (name === 'breech') {
            const open = value('breech');
            return { ...hinge('breech', 0.5 * open), translation: [0, 0.012 * open, -0.05 * open] };
          }
          if (name === 'end0') return still(w.portalNextEnd === 0);
          if (name === 'end1') return still(w.portalNextEnd === 1);
          return still();
        }
      }
      return still();
    });
  }
}
