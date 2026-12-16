/**
 * Apex Legends / Titanfall 2 style movement controller for Rumble v4.
 *
 * Grounded in the Source movement model documented in
 * research/references/apex_movement_hud/apex_movement_numbers.md:
 *   - ground friction: drop = max(speed, stopSpeed) * friction * dt
 *   - air strafing: the added component along the wish direction is limited by a capped wish
 *     speed (Valve air cap 30 u/s = 0.57 m/s), acceleration uses the uncapped wish speed.
 * Apex-specific values (downhill slide impulse, lurch window, coyote time, grapple tension,
 * FOV spring) are not published; the values below are tuned assumptions and marked as such.
 *
 * The player is an axis-aligned box swept per axis against the micro-voxel field (so blasted
 * holes really are doorways) plus the analytic street surface (smooth 18% grade, craters).
 */
import type { ApexMovementState, V4KineticVisorSignals, Vec3 } from '../../shared/v4_protocol.ts';
import { SF_WORLD_BOUNDS, VOXEL_SIZE_M } from '../../shared/v4_protocol.ts';
import {
  addScaledVec3,
  angleDifference,
  clamp,
  copyVec3,
  forwardFlat,
  rightFlat,
  viewDirection,
} from './vector_math.ts';

/** Source unit to meters (1 u = 0.75 in). */
export const SOURCE_UNIT_M = 0.01905;

export const APEX_TUNING = {
  /** Source sv_gravity 800 u/s^2. */
  gravity: 800 * SOURCE_UNIT_M,
  /** HL2 walk 190 u/s (normal speed) ~= 3.6 m/s; Apex walk assumed slightly faster. */
  walkSpeed: 4.2,
  /** Assumption: Apex sprint ~7 m/s (HL2 sprint 320 u/s = 6.1 m/s). */
  sprintSpeed: 7.0,
  crouchSpeed: 2.6,
  groundAccelerate: 10,
  groundFriction: 6,
  /** Source sv_stopspeed 100 u/s. */
  stopSpeed: 100 * SOURCE_UNIT_M,
  airAccelerate: 10,
  /** Valve air cap 30 u/s. */
  airSpeedCap: 30 * SOURCE_UNIT_M,
  jumpSpeed: 5.9,
  coyoteTimeSec: 0.1,
  jumpBufferSec: 0.1,
  stepHeight: 0.45,
  halfWidth: 0.3,
  standHeight: 1.8,
  crouchHeight: 1.1,
  standEyeHeight: 1.62,
  crouchEyeHeight: 0.98,
  slideEyeHeight: 0.86,
  /** Slide entry: immediate burst (assumed) with an anti-spam cooldown. */
  slideMinStartSpeed: 5.0,
  slideBoost: 2.2,
  slideBoostCooldownSec: 1.6,
  /** Speed-proportional slide friction (1/s) and downhill gravity scale (assumed, tuned to Apex feel). */
  slideFriction: 0.42,
  slideSlopeGravityScale: 2.0,
  slideExitSpeed: 3.2,
  slideMaxSpeed: 17,
  slideSteerRate: 0.9,
  /** Lurch: redirect within a short window after takeoff (window and strength assumed). */
  lurchWindowSec: 0.25,
  lurchMinAngle: 0.3,
  lurchMaxAngle: 1.3,
  lurchStrength: 0.85,
  lurchSpeedPenalty: 0.94,
  lurchMaxCount: 4,
  /** Wall-running (Titanfall 2 feel, assumed). */
  wallrunMinSpeed: 4.2,
  wallrunSpeed: 8.2,
  wallrunMaxSpeed: 9.4,
  wallrunMaxSec: 1.6,
  wallrunGravityScale: 0.15,
  wallrunApproachDot: 0.62,
  wallJumpOut: 6.0,
  wallJumpUp: 6.2,
  wallKickWindowSec: 0.15,
  wallKickOut: 2.5,
  wallKickUp: 6.6,
  wallKickMinApproach: 2.5,
  /** Mantle reach and superglide. */
  mantleMinHeight: 0.5,
  mantleMaxHeight: 2.1,
  mantleDurationSec: 0.3,
  superglideWindowTicks: 3,
  superglideSpeed: 11,
  superglideUp: 3.6,
  /** Left-arm momentum grapple: 35 m reach, hold to swing for up to 2 s, no cooldown, misses cost nothing. */
  grappleRange: 35,
  grappleMinAnchorDistance: 3,
  grappleReelSpeed: 4.0,
  /** Pull along the rope (m/s^2). Strong enough to lift and drag at Pathfinder pace; S7's 500 u/s end threshold is ~9.5 m/s. */
  grapplePullAccel: 14.0,
  /** The pull stops adding speed once the body closes on the anchor this fast (assumed). */
  grappleMaxPullSpeed: 12.0,
  grappleSteerAccel: 4.0,
  grappleMinRope: 3,
  grappleMaxSec: 2.0,
  grappleArrivalDistance: 2.0,
  /** Gap a reeling grapple keeps between the body and a wall it pulls toward (m). */
  grappleWallClearance: 0.45,
  /** A ledge this far above the anchor still counts as the top the rope reaches for (m). */
  grappleLedgeReach: 1.2,
  /** Deceleration a reeling grapple applies to stop short of a wall ahead (m/s^2). */
  grappleWallBrake: 28,
  /**
   * A push of at least this delta-v is a launch: the body tumbles (visual only, control is never
   * taken away) and a wall hit inside the slam window can hurt.
   */
  launchThreshold: 10,
  tumbleSec: 0.35,
  slamWindowSec: 1.0,
  /** A launched body hitting a wall faster than this bounces back at `wallBounceScale` of its inward speed. */
  wallBounceMinSpeed: 8,
  wallBounceScale: 0.5,
  maxSpeed: 40,
  fovBoostMaxDeg: 8,
} as const;

const T = APEX_TUNING;
const MIN_X = SF_WORLD_BOUNDS.minX,
  MIN_Y = SF_WORLD_BOUNDS.minY,
  MIN_Z = SF_WORLD_BOUNDS.minZ;
const SUBSTEP = 0.09;
const EPS = 1e-5;

export interface MovementInput {
  moveForward: number;
  moveRight: number;
  yaw: number;
  pitch: number;
  jumpHeld: boolean;
  jumpPressed: boolean;
  crouchHeld: boolean;
  crouchPressed: boolean;
  sprintHeld: boolean;
  grappleHeld: boolean;
  grapplePressed: boolean;
}

export interface SolidRayHit {
  distance: number;
  point: Vec3;
  normal: Vec3;
}

export interface AnchorRayHit extends SolidRayHit {
  /** Current world point of an anchor on a moving vehicle or body, or null once it is gone. */
  follow: (() => Vec3 | null) | null;
}

/** What the movement controller needs from the world. */
export interface MovementEnvironment {
  constrainStreet?(position: Vec3, velocity: Vec3, radius: number): void;
  islandContact?(x: number, y: number, z: number, height: number): { depth: number; normal: Vec3 } | null;
  islandSupport?(x: number, y: number, z: number, drop: number): number;
  isSolidVoxel(ix: number, iy: number, iz: number): boolean;
  /** Street surface including craters (bay floor beyond the seawall). */
  groundHeightAt(x: number, z: number): number;
  /** First solid surface or vehicle along a ray, as a grapple anchor. */
  raycastAnchor(origin: Vec3, direction: Vec3, maxDistance: number): AnchorRayHit | null;
  /** Whether a grapple anchor still has something solid to hold. */
  isAnchorValid(point: Vec3): boolean;
}

export interface MovementImpact {
  /** Speed into the surface along its normal (m/s, positive). */
  speed: number;
  normal: Vec3;
  /** Inside the slam window that follows a launch. */
  launched: boolean;
  terrain: boolean;
}

export interface MovementReport {
  impacts: MovementImpact[];
  landedSpeed: number;
  jumped: boolean;
  slideStarted: boolean;
  slideBoosted: boolean;
  slideHop: boolean;
  wallrunStarted: boolean;
  wallKicked: boolean;
  wallJumped: boolean;
  mantleStarted: boolean;
  superglided: boolean;
  lurched: boolean;
  grappleLatched: boolean;
  grappleReleased: boolean;
  grappleBroke: boolean;
  unstuck: boolean;
}

export interface GrappleState {
  active: boolean;
  anchor: Vec3;
  /** A point just inside the latched surface, checked every tick to detect a destroyed anchor. */
  anchorProbe: Vec3;
  /** Set for anchors on vehicles and other moving bodies. */
  follow: (() => Vec3 | null) | null;
  ropeLength: number;
  timer: number;
  latchStart: Vec3;
  latchCount: number;
  maxHorizontalTravel: number;
  /** Seconds after the rope ends during which the body still brakes short of a wall ahead. */
  arrivalTimer: number;
}

export interface ApexMover {
  position: Vec3;
  velocity: Vec3;
  yaw: number;
  pitch: number;
  state: ApexMovementState;
  grounded: boolean;
  groundedOnTerrain: boolean;
  crouched: boolean;
  sliding: boolean;
  eyeHeight: number;
  coyoteTimer: number;
  jumpBufferTimer: number;
  jumpedSinceGrounded: boolean;
  slideCooldown: number;
  slideHopArmed: boolean;
  lurchTimer: number;
  lurchReference: Vec3;
  lurchCount: number;
  wallrunTimer: number;
  wallrunActive: boolean;
  wallNormal: Vec3;
  wallrunCooldown: number;
  lastWallNormal: Vec3;
  wallContactTimer: number;
  wallContactNormal: Vec3;
  wallContactVelocity: Vec3;
  wallKickCooldown: number;
  mantleActive: boolean;
  mantleTimer: number;
  mantleDuration: number;
  mantleFrom: Vec3;
  mantleTo: Vec3;
  mantleForward: Vec3;
  mantleEntrySpeed: number;
  /** Visual tumble after a launch. */
  tumbleTimer: number;
  /** Time left in which a wall hit can slam. */
  slamTimer: number;
  /** The one-per-launch wall chip has been taken. */
  slamChipUsed: boolean;
  /** Seconds continuously clear of ground, walls and mantles (airshot eligibility). */
  airborneSec: number;
  grapple: GrappleState;
  previousYaw: number;
  previousPitch: number;
  visor: V4KineticVisorSignals;
  visorVelocity: { lagX: number; lagY: number; roll: number; fov: number };
  report: MovementReport;
  stats: {
    maxHorizontalSpeed: number;
    slideHops: number;
    slides: number;
    wallruns: number;
    wallrunTicks: number;
    wallKicks: number;
    wallJumps: number;
    mantles: number;
    superglides: number;
    lurches: number;
    grappleLatches: number;
    unstuckEvents: number;
  };
}

export function createApexMover(position: Vec3, yaw: number): ApexMover {
  return {
    position: copyVec3(position),
    velocity: [0, 0, 0],
    yaw,
    pitch: 0,
    state: 'grounded',
    grounded: true,
    groundedOnTerrain: true,
    crouched: false,
    sliding: false,
    eyeHeight: T.standEyeHeight,
    coyoteTimer: 0,
    jumpBufferTimer: 0,
    jumpedSinceGrounded: false,
    slideCooldown: 0,
    slideHopArmed: false,
    lurchTimer: 0,
    lurchReference: [0, 0, 0],
    lurchCount: 0,
    wallrunTimer: 0,
    wallrunActive: false,
    wallNormal: [0, 0, 0],
    wallrunCooldown: 0,
    lastWallNormal: [0, 0, 0],
    wallContactTimer: 0,
    wallContactNormal: [0, 0, 0],
    wallContactVelocity: [0, 0, 0],
    wallKickCooldown: 0,
    mantleActive: false,
    mantleTimer: 0,
    mantleDuration: 0,
    mantleFrom: [0, 0, 0],
    mantleTo: [0, 0, 0],
    mantleForward: [0, 0, 0],
    mantleEntrySpeed: 0,
    tumbleTimer: 0,
    slamTimer: 0,
    slamChipUsed: false,
    airborneSec: 0,
    grapple: {
      active: false,
      anchor: [0, 0, 0],
      anchorProbe: [0, 0, 0],
      follow: null,
      ropeLength: 0,
      timer: 0,
      latchStart: [0, 0, 0],
      latchCount: 0,
      arrivalTimer: 0,
      maxHorizontalTravel: 0,
    },
    previousYaw: yaw,
    previousPitch: 0,
    visor: { lagX: 0, lagY: 0, joltY: 0, rollDeg: 0, fovBoostDeg: 0, speedNorm: 0, movementState: 'grounded' },
    visorVelocity: { lagX: 0, lagY: 0, roll: 0, fov: 0 },
    report: emptyReport(),
    stats: {
      maxHorizontalSpeed: 0,
      slideHops: 0,
      slides: 0,
      wallruns: 0,
      wallrunTicks: 0,
      wallKicks: 0,
      wallJumps: 0,
      mantles: 0,
      superglides: 0,
      lurches: 0,
      grappleLatches: 0,
      unstuckEvents: 0,
    },
  };
}

function emptyReport(): MovementReport {
  return {
    impacts: [],
    landedSpeed: 0,
    jumped: false,
    slideStarted: false,
    slideBoosted: false,
    slideHop: false,
    wallrunStarted: false,
    wallKicked: false,
    wallJumped: false,
    mantleStarted: false,
    superglided: false,
    lurched: false,
    grappleLatched: false,
    grappleReleased: false,
    grappleBroke: false,
    unstuck: false,
  };
}

function resetReport(report: MovementReport) {
  report.impacts.length = 0;
  report.landedSpeed = 0;
  report.jumped = report.slideStarted = report.slideBoosted = report.slideHop = false;
  report.wallrunStarted = report.wallKicked = report.wallJumped = false;
  report.mantleStarted = report.superglided = report.lurched = false;
  report.grappleLatched = report.grappleReleased = report.grappleBroke = false;
  report.unstuck = false;
}

export const bodyHeight = (mover: ApexMover) => (mover.crouched || mover.sliding ? T.crouchHeight : T.standHeight);
export const eyePosition = (mover: ApexMover): Vec3 => [
  mover.position[0],
  mover.position[1] + mover.eyeHeight,
  mover.position[2],
];
export const bodyCenter = (mover: ApexMover): Vec3 => [
  mover.position[0],
  mover.position[1] + bodyHeight(mover) / 2,
  mover.position[2],
];
export const horizontalSpeed = (mover: ApexMover) => Math.hypot(mover.velocity[0], mover.velocity[2]);

const indexX = (x: number) => Math.floor((x - MIN_X) / VOXEL_SIZE_M);
const indexY = (y: number) => Math.floor((y - MIN_Y) / VOXEL_SIZE_M);
const indexZ = (z: number) => Math.floor((z - MIN_Z) / VOXEL_SIZE_M);

/** Any solid voxel inside the box [min, max]? */
export function boxOverlapsSolid(
  env: MovementEnvironment,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number
) {
  const x0 = indexX(minX + EPS),
    x1 = indexX(maxX - EPS);
  const y0 = indexY(minY + EPS),
    y1 = indexY(maxY - EPS);
  const z0 = indexZ(minZ + EPS),
    z1 = indexZ(maxZ - EPS);
  for (let iy = y0; iy <= y1; iy++)
    for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) if (env.isSolidVoxel(ix, iy, iz)) return true;
  return false;
}

function overlapsAt(env: MovementEnvironment, mover: ApexMover, x: number, y: number, z: number, height = bodyHeight(mover)) {
  return boxOverlapsSolid(env, x - T.halfWidth, y, z - T.halfWidth, x + T.halfWidth, y + height, z + T.halfWidth)
    || !!env.islandContact?.(x, y, z, height);
}

/** Highest solid voxel top within `maxDrop` below the feet, or -Infinity. */
function voxelSupportTop(env: MovementEnvironment, x: number, y: number, z: number, maxDrop: number) {
  const x0 = indexX(x - T.halfWidth + EPS),
    x1 = indexX(x + T.halfWidth - EPS);
  const z0 = indexZ(z - T.halfWidth + EPS),
    z1 = indexZ(z + T.halfWidth - EPS);
  const island = env.islandSupport?.(x, y, z, maxDrop) ?? -Infinity;
  const top = indexY(y + 0.02);
  const bottom = indexY(y - maxDrop);
  for (let iy = top; iy >= bottom; iy--) {
    const surface = MIN_Y + (iy + 1) * VOXEL_SIZE_M;
    if (surface > y + 0.021) continue;
    for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) if (env.isSolidVoxel(ix, iy, iz)) return Math.max(surface, island);
  }
  return island;
}

function supportHeight(env: MovementEnvironment, mover: ApexMover, maxDrop: number) {
  const terrain = env.groundHeightAt(mover.position[0], mover.position[2]);
  const voxel = voxelSupportTop(env, mover.position[0], mover.position[1], mover.position[2], maxDrop);
  return { height: Math.max(terrain, voxel), terrain: terrain >= voxel };
}

/**
 * Add a push to the speed already there (explosions, portals, thrown bodies, shield breaks).
 * A push of `launchThreshold` or more starts the visible tumble and the wall-slam window.
 */
export function applyKnockback(mover: ApexMover, deltaV: Vec3) {
  mover.velocity[0] += deltaV[0];
  mover.velocity[1] += deltaV[1];
  mover.velocity[2] += deltaV[2];
  const magnitude = Math.hypot(deltaV[0], deltaV[1], deltaV[2]);
  // No position nudge: knockback lands between movement steps, where a lift could push a head
  // into a ceiling. Upward speed above 0.5 m/s already keeps ground snapping off.
  if (deltaV[1] > 0.5) mover.grounded = false;
  if (magnitude >= T.launchThreshold - 1e-6) {
    // A new hit redirects the flight without extending the flail.
    if (mover.tumbleTimer <= 0) mover.tumbleTimer = T.tumbleSec;
    mover.slamTimer = T.slamWindowSec;
    mover.slamChipUsed = false;
    mover.wallrunActive = false;
    mover.mantleActive = false;
    mover.sliding = false;
    mover.visor.joltY = Math.min(18, mover.visor.joltY + magnitude * 0.6);
  }
  clampSpeed(mover);
}

function clampSpeed(mover: ApexMover) {
  const speed = Math.hypot(mover.velocity[0], mover.velocity[1], mover.velocity[2]);
  if (speed > T.maxSpeed) {
    const k = T.maxSpeed / speed;
    mover.velocity[0] *= k;
    mover.velocity[1] *= k;
    mover.velocity[2] *= k;
  }
}

/** Teleport (spawn, portals, test placement). Clears transient movement state. */
export function placeMover(mover: ApexMover, position: Vec3, yaw: number, velocity: Vec3 = [0, 0, 0]) {
  mover.position = copyVec3(position);
  mover.velocity = copyVec3(velocity);
  mover.yaw = mover.previousYaw = yaw;
  mover.grounded = false;
  mover.state = 'airborne';
  mover.tumbleTimer = mover.slamTimer = 0;
  mover.wallrunActive = false;
  mover.mantleActive = false;
  mover.sliding = false;
  mover.crouched = false;
  if (mover.grapple.active) endGrapple(mover);
}

/** Advance one fixed tick. Returns the mover's report (reused object). */
export function stepApexMovement(mover: ApexMover, input: MovementInput, env: MovementEnvironment, dt: number) {
  const report = mover.report;
  resetReport(report);
  mover.coyoteTimer = Math.max(0, mover.coyoteTimer - dt);
  mover.jumpBufferTimer = Math.max(0, mover.jumpBufferTimer - dt);
  mover.slideCooldown = Math.max(0, mover.slideCooldown - dt);
  mover.lurchTimer = Math.max(0, mover.lurchTimer - dt);
  mover.wallrunCooldown = Math.max(0, mover.wallrunCooldown - dt);
  mover.wallContactTimer = Math.max(0, mover.wallContactTimer - dt);
  mover.wallKickCooldown = Math.max(0, mover.wallKickCooldown - dt);
  mover.tumbleTimer = Math.max(0, mover.tumbleTimer - dt);
  mover.slamTimer = Math.max(0, mover.slamTimer - dt);
  if (input.jumpPressed) mover.jumpBufferTimer = T.jumpBufferSec;
  mover.previousYaw = mover.yaw;
  mover.previousPitch = mover.pitch;
  mover.yaw = input.yaw;
  mover.pitch = clamp(input.pitch, -1.53, 1.53);

  resolvePenetration(mover, env, report);

  if (mover.mantleActive) {
    handleGrapple(mover, input, env, report);
    if (mover.grapple.active) mover.mantleActive = false;
    if (mover.mantleActive) {
      stepMantle(mover, input, env, dt, report);
      mover.airborneSec = 0;
    } else stepControlled(mover, { ...input, grapplePressed: false }, env, dt, report);
  } else {
    stepControlled(mover, input, env, dt, report);
  }
  env.constrainStreet?.(mover.position, mover.velocity, T.halfWidth);
  const speed = horizontalSpeed(mover);
  if (speed > mover.stats.maxHorizontalSpeed) mover.stats.maxHorizontalSpeed = speed;
  updateEyeHeight(mover);
  updateVisor(mover, input, dt);
  return report;
}

function resolvePenetration(mover: ApexMover, env: MovementEnvironment, report: MovementReport) {
  const [x, y, z] = mover.position;
  // Moving material can enter the capsule between ticks. Project along its actual contact
  // normal. Searching straight up through a toppled wall can teleport a player onto its roof.
  const height = bodyHeight(mover);
  const clearStatic = (p: Vec3) => !boxOverlapsSolid(env, p[0] - T.halfWidth, p[1], p[2] - T.halfWidth,
    p[0] + T.halfWidth, p[1] + height, p[2] + T.halfWidth);
  if (clearStatic(mover.position)) {
    for (let pass = 0, remaining = T.stepHeight; pass < 4 && remaining > EPS; pass++) {
      const contact = env.islandContact?.(...mover.position, height);
      if (!contact) return;
      const distance = Math.min(remaining, contact.depth + 0.001);
      const next = addScaledVec3(mover.position, contact.normal, distance);
      if (!clearStatic(next) || next[1] < env.groundHeightAt(next[0], next[2])) break;
      mover.position = next;
      remaining -= distance;
    }
    return;
  }
  for (let lift = 0.2; lift <= 2.4; lift += 0.2) {
    if (!overlapsAt(env, mover, x, y + lift, z)) {
      mover.position[1] = y + lift + EPS;
      report.unstuck = true;
      mover.stats.unstuckEvents++;
      return;
    }
  }
  for (const [ox, oz] of [
    [0.6, 0],
    [-0.6, 0],
    [0, 0.6],
    [0, -0.6],
    [1.2, 0],
    [-1.2, 0],
    [0, 1.2],
    [0, -1.2],
  ]) {
    if (!overlapsAt(env, mover, x + ox, y, z + oz)) {
      mover.position[0] = x + ox;
      mover.position[2] = z + oz;
      report.unstuck = true;
      mover.stats.unstuckEvents++;
      return;
    }
  }
}

function wishDirection(input: MovementInput, yaw: number): Vec3 {
  const forward = forwardFlat(yaw),
    right = rightFlat(yaw);
  let x = forward[0] * input.moveForward + right[0] * input.moveRight;
  let z = forward[2] * input.moveForward + right[2] * input.moveRight;
  const length = Math.hypot(x, z);
  if (length > 1) {
    x /= length;
    z /= length;
  }
  return [x, 0, z];
}

function stepControlled(mover: ApexMover, input: MovementInput, env: MovementEnvironment, dt: number, report: MovementReport) {
  const wish = wishDirection(input, mover.yaw);
  const wishLength = Math.hypot(wish[0], wish[2]);
  const wishUnit: Vec3 = wishLength > 1e-6 ? [wish[0] / wishLength, 0, wish[2] / wishLength] : [0, 0, 0];
  handleGrapple(mover, input, env, report);

  // Crouch / stand with headroom check.
  const wantsCrouch = input.crouchHeld;
  if (!wantsCrouch && (mover.crouched || mover.sliding)) {
    if (!overlapsAt(env, mover, mover.position[0], mover.position[1], mover.position[2], T.standHeight)) {
      mover.crouched = false;
      if (mover.sliding) mover.sliding = false;
    }
  } else if (wantsCrouch && !mover.crouched) {
    mover.crouched = true;
  }

  let jumpedThisTick = false;
  const canJump = mover.jumpBufferTimer > 0 && !mover.grapple.active;
  if (mover.grounded && mover.grapple.active) {
    // A taut line drags the body along the ground without ground friction.
    mover.jumpedSinceGrounded = false;
    if (canJump) {
      jump(mover, wishUnit, report);
      jumpedThisTick = true;
    }
  } else if (mover.grounded) {
    mover.jumpedSinceGrounded = false;
    mover.lurchCount = 0;
    if (canJump) {
      jump(mover, wishUnit, report);
      jumpedThisTick = true;
    } else {
      const speed = Math.hypot(mover.velocity[0], mover.velocity[2]);
      if (!mover.sliding && input.crouchPressed && speed >= T.slideMinStartSpeed) {
        startSlide(mover, report, true);
      }
      if (mover.sliding) slidePhysics(mover, wishUnit, env, dt);
      else groundMove(mover, input, wish, wishLength, dt);
    }
  } else {
    if (canJump && mover.coyoteTimer > 0 && !mover.jumpedSinceGrounded) {
      jump(mover, wishUnit, report);
      jumpedThisTick = true;
    } else {
      airMove(mover, input, env, wishUnit, wishLength, dt, report);
    }
  }

  // Gravity (reduced while wall-running).
  if (!mover.grounded || jumpedThisTick) {
    let scale = 1;
    if (mover.wallrunActive) scale = mover.wallrunTimer < 0.6 ? T.wallrunGravityScale : clamp(T.wallrunGravityScale + (mover.wallrunTimer - 0.6) * 0.45, 0, 0.6);
    mover.velocity[1] -= T.gravity * scale * dt;
  }
  if (mover.grapple.active) applyRope(mover, wishUnit, env, dt, report);
  else if (mover.grapple.arrivalTimer > 0) {
    // Momentum left over from a reel still stops at clearance instead of slamming the face.
    mover.grapple.arrivalTimer = Math.max(0, mover.grapple.arrivalTimer - dt);
    const wall = ropeWall(mover, env, mover.velocity[0], mover.velocity[2]);
    if (wall) holdClearance(mover, wall);
  }
  clampSpeed(mover);

  const wasGrounded = mover.grounded && !jumpedThisTick;
  const blocked = moveWithCollision(mover, env, dt, wasGrounded, report);

  // Wall contact for wall-kicks: remember the approach velocity for a short window.
  if (blocked.horizontal && !mover.grounded && !mover.wallrunActive && blocked.approachSpeed >= T.wallKickMinApproach) {
    mover.wallContactTimer = T.wallKickWindowSec;
    mover.wallContactNormal = blocked.normal;
    mover.wallContactVelocity = blocked.velocityBefore;
  }
  if (!mover.grounded && mover.wallContactTimer > 0 && mover.jumpBufferTimer > 0 && mover.wallKickCooldown <= 0 && !mover.grapple.active) {
    wallKick(mover, report);
  }

  // Mantle: airborne, pushing forward into a ledge.
  if (blocked.horizontal && !mover.grounded && !mover.wallrunActive && input.moveForward > 0.4 && mover.velocity[1] < 4.5 && !mover.grapple.active) {
    tryMantle(mover, env, report);
  }

  // Ground snapping and landing.
  groundContact(mover, input, env, wasGrounded, jumpedThisTick, report);
  const clear = !mover.grounded && !mover.wallrunActive && !mover.mantleActive && !blocked.horizontal;
  mover.airborneSec = clear ? mover.airborneSec + dt : 0;
  resolveState(mover, input);
  if (mover.wallrunActive) mover.stats.wallrunTicks++;
}

function jump(mover: ApexMover, wishUnit: Vec3, report: MovementReport) {
  if (mover.sliding) {
    // Slide-hop: leave the ground crouched; landing with crouch held resumes the slide.
    mover.slideHopArmed = true;
    mover.sliding = false;
  }
  mover.velocity[1] = T.jumpSpeed;
  mover.grounded = false;
  mover.coyoteTimer = 0;
  mover.jumpBufferTimer = 0;
  mover.jumpedSinceGrounded = true;
  mover.lurchTimer = T.lurchWindowSec;
  mover.lurchReference = copyVec3(wishUnit);
  mover.lurchCount = 0;
  mover.position[1] += 0.02;
  report.jumped = true;
}

function startSlide(mover: ApexMover, report: MovementReport, allowBoost: boolean) {
  mover.sliding = true;
  mover.crouched = true;
  report.slideStarted = true;
  mover.stats.slides++;
  if (allowBoost && mover.slideCooldown <= 0) {
    const speed = Math.hypot(mover.velocity[0], mover.velocity[2]);
    if (speed > 1e-3) {
      const k = (speed + T.slideBoost) / speed;
      mover.velocity[0] *= k;
      mover.velocity[2] *= k;
    }
    mover.slideCooldown = T.slideBoostCooldownSec;
    report.slideBoosted = true;
    mover.visor.joltY = Math.min(18, mover.visor.joltY + 3);
  }
}

function terrainGradient(env: MovementEnvironment, x: number, z: number): [number, number] {
  const h = 0.3;
  return [
    (env.groundHeightAt(x + h, z) - env.groundHeightAt(x - h, z)) / (2 * h),
    (env.groundHeightAt(x, z + h) - env.groundHeightAt(x, z - h)) / (2 * h),
  ];
}

function slidePhysics(mover: ApexMover, wishUnit: Vec3, env: MovementEnvironment, dt: number) {
  let vx = mover.velocity[0],
    vz = mover.velocity[2];
  let speed = Math.hypot(vx, vz);
  if (speed < 1e-6) {
    mover.sliding = false;
    return;
  }
  let dx = vx / speed,
    dz = vz / speed;
  // Gentle steering toward the wish direction.
  if (wishUnit[0] !== 0 || wishUnit[2] !== 0) {
    const current = Math.atan2(dx, dz),
      target = Math.atan2(wishUnit[0], wishUnit[2]);
    const turn = clamp(angleDifference(current, target), -T.slideSteerRate * dt, T.slideSteerRate * dt);
    const angle = current + turn;
    dx = Math.sin(angle);
    dz = Math.cos(angle);
  }
  speed -= speed * T.slideFriction * dt;
  vx = dx * speed;
  vz = dz * speed;
  if (mover.groundedOnTerrain) {
    // Gravity along the slope: g * sin(theta) toward the downhill gradient, exaggerated for Apex feel.
    const [gx, gz] = terrainGradient(env, mover.position[0], mover.position[2]);
    const grade = Math.hypot(gx, gz);
    if (grade > 1e-4) {
      const sine = grade / Math.sqrt(1 + grade * grade);
      const accel = T.gravity * T.slideSlopeGravityScale * sine;
      vx -= (gx / grade) * accel * dt;
      vz -= (gz / grade) * accel * dt;
    }
  }
  speed = Math.hypot(vx, vz);
  if (speed > T.slideMaxSpeed) {
    vx *= T.slideMaxSpeed / speed;
    vz *= T.slideMaxSpeed / speed;
    speed = T.slideMaxSpeed;
  }
  mover.velocity[0] = vx;
  mover.velocity[2] = vz;
  if (speed < T.slideExitSpeed) mover.sliding = false;
}

function groundMove(mover: ApexMover, input: MovementInput, wish: Vec3, wishLength: number, dt: number) {
  let vx = mover.velocity[0],
    vz = mover.velocity[2];
  const speed = Math.hypot(vx, vz);
  if (speed > 0) {
    const control = Math.max(speed, T.stopSpeed);
    const drop = control * T.groundFriction * dt;
    const next = Math.max(0, speed - drop);
    vx *= next / speed;
    vz *= next / speed;
  }
  if (wishLength > 1e-6) {
    const sprinting = input.sprintHeld && input.moveForward > 0.3 && !mover.crouched;
    const target = (mover.crouched ? T.crouchSpeed : sprinting ? T.sprintSpeed : T.walkSpeed) * Math.min(1, wishLength);
    const ux = wish[0] / wishLength,
      uz = wish[2] / wishLength;
    const current = vx * ux + vz * uz;
    const add = target - current;
    if (add > 0) {
      const accel = Math.min(T.groundAccelerate * target * dt, add);
      vx += ux * accel;
      vz += uz * accel;
    }
  }
  mover.velocity[0] = vx;
  mover.velocity[2] = vz;
  mover.velocity[1] = 0;
}

function airMove(
  mover: ApexMover,
  input: MovementInput,
  env: MovementEnvironment,
  wishUnit: Vec3,
  wishLength: number,
  dt: number,
  report: MovementReport
) {
  // Wall-run continuation / start.
  if (mover.wallrunActive) {
    if (stepWallrun(mover, input, env, dt, report)) return;
  } else if (!mover.grapple.active) {
    tryStartWallrun(mover, input, env, report);
    if (mover.wallrunActive) return;
  }
  // Lurch / tap-strafe: rapid direction commands shortly after takeoff redirect momentum.
  if (mover.lurchTimer > 0 && wishLength > 0.2 && mover.lurchCount < T.lurchMaxCount) {
    const ref = mover.lurchReference;
    const refAngle = ref[0] === 0 && ref[2] === 0 ? null : Math.atan2(ref[0], ref[2]);
    const wishAngle = Math.atan2(wishUnit[0], wishUnit[2]);
    const change = refAngle === null ? 0 : Math.abs(angleDifference(refAngle, wishAngle));
    if (refAngle === null || change > T.lurchMinAngle) {
      const vx = mover.velocity[0],
        vz = mover.velocity[2];
      const speed = Math.hypot(vx, vz);
      if (speed > 0.5 && refAngle !== null) {
        const current = Math.atan2(vx, vz);
        const delta = clamp(angleDifference(current, wishAngle), -T.lurchMaxAngle, T.lurchMaxAngle) * T.lurchStrength;
        const angle = current + delta;
        const next = speed * T.lurchSpeedPenalty;
        mover.velocity[0] = Math.sin(angle) * next;
        mover.velocity[2] = Math.cos(angle) * next;
        mover.lurchCount++;
        mover.stats.lurches++;
        report.lurched = true;
      }
      mover.lurchReference = copyVec3(wishUnit);
    }
  }
  // Source air acceleration with the 30 u/s cap.
  if (wishLength > 1e-6 && !mover.grapple.active) {
    const wishSpeed = T.sprintSpeed * Math.min(1, wishLength);
    const current = mover.velocity[0] * wishUnit[0] + mover.velocity[2] * wishUnit[2];
    const add = Math.min(wishSpeed, T.airSpeedCap) - current;
    if (add > 0) {
      const accel = Math.min(T.airAccelerate * wishSpeed * dt, add);
      mover.velocity[0] += wishUnit[0] * accel;
      mover.velocity[2] += wishUnit[2] * accel;
    }
  }
}

/** Solid voxel columns at chest heights immediately beside the body, along the four axes. */
function findWall(mover: ApexMover, env: MovementEnvironment): Vec3 | null {
  const [x, y, z] = mover.position;
  const reach = T.halfWidth + 0.22;
  const vx = mover.velocity[0],
    vz = mover.velocity[2];
  const speed = Math.hypot(vx, vz);
  let best: Vec3 | null = null,
    bestDot = 2;
  for (const [ax, az] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const) {
    const px = x + ax * reach,
      pz = z + az * reach;
    const solid =
      env.isSolidVoxel(indexX(px), indexY(y + 0.7), indexZ(pz)) && env.isSolidVoxel(indexX(px), indexY(y + 1.3), indexZ(pz));
    if (!solid) continue;
    const normal: Vec3 = [-ax, 0, -az];
    const approach = speed > 1e-6 ? Math.abs((vx * normal[0] + vz * normal[2]) / speed) : 1;
    if (approach < bestDot) {
      bestDot = approach;
      best = normal;
    }
  }
  return best && bestDot < T.wallrunApproachDot ? best : null;
}

function tryStartWallrun(mover: ApexMover, input: MovementInput, env: MovementEnvironment, report: MovementReport) {
  const speed = Math.hypot(mover.velocity[0], mover.velocity[2]);
  if (speed < T.wallrunMinSpeed || input.moveForward < 0.2 || mover.velocity[1] < -7) return;
  const normal = findWall(mover, env);
  if (!normal) return;
  if (mover.wallrunCooldown > 0 && normal[0] === mover.lastWallNormal[0] && normal[2] === mover.lastWallNormal[2]) return;
  mover.wallrunActive = true;
  mover.wallrunTimer = 0;
  mover.wallNormal = normal;
  mover.lastWallNormal = normal;
  mover.velocity[1] = Math.max(mover.velocity[1], 0.6);
  alignWallrunVelocity(mover, Math.max(speed, T.wallrunSpeed));
  mover.stats.wallruns++;
  report.wallrunStarted = true;
}

function alignWallrunVelocity(mover: ApexMover, speed: number) {
  const n = mover.wallNormal;
  let tx = mover.velocity[0] - n[0] * (mover.velocity[0] * n[0] + mover.velocity[2] * n[2]);
  let tz = mover.velocity[2] - n[2] * (mover.velocity[0] * n[0] + mover.velocity[2] * n[2]);
  const length = Math.hypot(tx, tz);
  if (length < 1e-6) {
    const forward = forwardFlat(mover.yaw);
    tx = forward[0] - n[0] * (forward[0] * n[0] + forward[2] * n[2]);
    tz = forward[2] - n[2] * (forward[0] * n[0] + forward[2] * n[2]);
  }
  const unit = Math.hypot(tx, tz) || 1;
  mover.velocity[0] = (tx / unit) * speed - n[0] * 0.4;
  mover.velocity[2] = (tz / unit) * speed - n[2] * 0.4;
}

/** Returns true while the wall-run continues. */
function stepWallrun(mover: ApexMover, input: MovementInput, env: MovementEnvironment, dt: number, report: MovementReport) {
  mover.wallrunTimer += dt;
  const n = mover.wallNormal;
  const [x, y, z] = mover.position;
  const reach = T.halfWidth + 0.22;
  const stillWall =
    env.isSolidVoxel(indexX(x - n[0] * reach), indexY(y + 0.7), indexZ(z - n[2] * reach)) ||
    env.isSolidVoxel(indexX(x - n[0] * reach), indexY(y + 1.3), indexZ(z - n[2] * reach));
  if (mover.jumpBufferTimer > 0 && mover.wallKickCooldown <= 0) {
    // Wall jump: off the wall, up, keeping the run's tangential speed.
    mover.velocity[0] += n[0] * T.wallJumpOut;
    mover.velocity[2] += n[2] * T.wallJumpOut;
    mover.velocity[1] = T.wallJumpUp;
    endWallrun(mover);
    mover.jumpBufferTimer = 0;
    mover.wallKickCooldown = 0.2;
    mover.lurchTimer = T.lurchWindowSec;
    mover.lurchReference = [0, 0, 0];
    mover.lurchCount = 0;
    mover.stats.wallJumps++;
    report.wallJumped = true;
    report.jumped = true;
    return true;
  }
  if (!stillWall || mover.wallrunTimer > T.wallrunMaxSec || input.crouchPressed || input.moveForward <= 0) {
    endWallrun(mover);
    return false;
  }
  const speed = Math.hypot(mover.velocity[0], mover.velocity[2]);
  alignWallrunVelocity(mover, Math.min(T.wallrunMaxSpeed, Math.max(speed, T.wallrunSpeed) + 1.2 * dt));
  mover.velocity[1] = Math.max(mover.velocity[1], -1.5);
  return true;
}

function endWallrun(mover: ApexMover) {
  mover.wallrunActive = false;
  mover.wallrunCooldown = 0.4;
}

function wallKick(mover: ApexMover, report: MovementReport) {
  const n = mover.wallContactNormal;
  const v = mover.wallContactVelocity;
  const into = v[0] * n[0] + v[2] * n[2];
  // Reflect the approach velocity off the wall and push out.
  mover.velocity[0] = (v[0] - 2 * into * n[0]) * 0.95 + n[0] * T.wallKickOut;
  mover.velocity[2] = (v[2] - 2 * into * n[2]) * 0.95 + n[2] * T.wallKickOut;
  mover.velocity[1] = T.wallKickUp;
  mover.wallContactTimer = 0;
  mover.wallKickCooldown = 0.25;
  mover.jumpBufferTimer = 0;
  mover.lurchTimer = T.lurchWindowSec;
  mover.lurchReference = [0, 0, 0];
  mover.stats.wallKicks++;
  report.wallKicked = true;
  report.jumped = true;
  mover.visor.joltY = Math.min(18, mover.visor.joltY + 4);
}

function tryMantle(mover: ApexMover, env: MovementEnvironment, report: MovementReport) {
  const forward = forwardFlat(mover.yaw);
  const [x, y, z] = mover.position;
  const probeX = x + forward[0] * (T.halfWidth + 0.15),
    probeZ = z + forward[2] * (T.halfWidth + 0.15);
  // Ledge top: terrain wall (seawall, crater rim) or the top of a solid voxel run.
  let ledge = env.islandSupport?.(probeX, y + T.mantleMaxHeight, probeZ, T.mantleMaxHeight) ?? -Infinity;
  const terrain = env.groundHeightAt(probeX, probeZ);
  if (terrain - y >= T.mantleMinHeight && terrain - y <= T.mantleMaxHeight) ledge = terrain;
  const ix = indexX(probeX),
    iz = indexZ(probeZ);
  const start = indexY(y + 0.3),
    end = indexY(y + T.mantleMaxHeight);
  let sawSolid = false;
  for (let iy = start; iy <= end + 1; iy++) {
    const solid = env.isSolidVoxel(ix, iy, iz);
    if (solid) sawSolid = true;
    else if (sawSolid) {
      ledge = Math.max(ledge, MIN_Y + iy * VOXEL_SIZE_M);
      break;
    }
  }
  if (!Number.isFinite(ledge)) return;
  const rise = ledge - y;
  if (rise < T.mantleMinHeight || rise > T.mantleMaxHeight) return;
  const targetX = probeX + forward[0] * 0.25,
    targetZ = probeZ + forward[2] * 0.25;
  if (overlapsAt(env, mover, targetX, ledge + 0.01, targetZ, T.crouchHeight)) return;
  mover.mantleActive = true;
  mover.mantleTimer = 0;
  mover.mantleDuration = T.mantleDurationSec * (0.6 + 0.4 * (rise / T.mantleMaxHeight));
  mover.mantleFrom = copyVec3(mover.position);
  mover.mantleTo = [targetX, ledge + 0.01, targetZ];
  mover.mantleForward = forward;
  mover.mantleEntrySpeed = Math.hypot(mover.velocity[0], mover.velocity[2]);
  mover.velocity = [0, 0, 0];
  mover.wallrunActive = false;
  mover.stats.mantles++;
  report.mantleStarted = true;
}

function stepMantle(mover: ApexMover, input: MovementInput, env: MovementEnvironment, dt: number, report: MovementReport) {
  mover.mantleTimer += dt;
  const f = clamp(mover.mantleTimer / mover.mantleDuration);
  const rise = clamp(f / 0.7),
    advance = clamp((f - 0.7) / 0.3);
  const from = mover.mantleFrom,
    to = mover.mantleTo;
  mover.position = [from[0] + (to[0] - from[0]) * advance, from[1] + (to[1] - from[1]) * rise, from[2] + (to[2] - from[2]) * advance];
  mover.crouched = true;
  const remainingTicks = Math.round((mover.mantleDuration - mover.mantleTimer) / dt);
  if (remainingTicks <= T.superglideWindowTicks && input.jumpPressed && input.crouchHeld) {
    // Superglide: jump in the last frames of a mantle while crouched.
    const forward = mover.mantleForward;
    const speed = Math.max(T.superglideSpeed, mover.mantleEntrySpeed * 1.1);
    mover.position = copyVec3(to);
    mover.velocity = [forward[0] * speed, T.superglideUp, forward[2] * speed];
    mover.mantleActive = false;
    mover.grounded = false;
    mover.jumpedSinceGrounded = true;
    mover.jumpBufferTimer = 0;
    mover.stats.superglides++;
    report.superglided = true;
    report.jumped = true;
    mover.state = 'airborne';
    return;
  }
  if (f >= 1) {
    mover.mantleActive = false;
    mover.position = copyVec3(to);
    const forward = mover.mantleForward;
    mover.velocity = [forward[0] * 3, 0, forward[2] * 3];
    mover.grounded = true;
    mover.state = 'grounded';
  }
  if (mover.mantleActive) mover.state = 'grounded';
}

function handleGrapple(mover: ApexMover, input: MovementInput, env: MovementEnvironment, report: MovementReport) {
  const grapple = mover.grapple;
  // Releasing keeps every bit of momentum; no impulse is added or removed.
  if (grapple.active && !input.grappleHeld) {
    endGrapple(mover);
    report.grappleReleased = true;
  }
  // One attempt per fresh press. A miss costs nothing and there is no cooldown.
  if (!input.grapplePressed) return;
  const eye = eyePosition(mover);
  const direction = viewDirection(mover.yaw, mover.pitch);
  const hit = env.raycastAnchor(eye, direction, T.grappleRange);
  if (!hit || hit.distance < T.grappleMinAnchorDistance) return;
  grapple.active = true;
  grapple.anchor = copyVec3(hit.point);
  grapple.anchorProbe = [hit.point[0] - hit.normal[0] * 0.1, hit.point[1] - hit.normal[1] * 0.1, hit.point[2] - hit.normal[2] * 0.1];
  grapple.follow = hit.follow;
  grapple.ropeLength = hit.distance;
  grapple.timer = 0;
  grapple.latchStart = copyVec3(mover.position);
  grapple.maxHorizontalTravel = 0;
  grapple.latchCount++;
  mover.stats.grappleLatches++;
  mover.sliding = false;
  mover.wallrunActive = false;
  if (mover.grounded) {
    mover.grounded = false;
    mover.position[1] += 0.05;
    mover.velocity[1] = Math.max(mover.velocity[1], 2.5);
  }
  report.grappleLatched = true;
}

function endGrapple(mover: ApexMover) {
  mover.grapple.active = false;
  mover.grapple.follow = null;
  mover.grapple.arrivalTimer = GRAPPLE_ARRIVAL_SEC;
}

/** How long a released or arrived rope keeps braking the body short of the wall it was reeled at. */
const GRAPPLE_ARRIVAL_SEC = 0.6;

/** Pendulum rope: inextensible constraint plus a modest reel-in pull, not a rigid linear yank. */
function applyRope(mover: ApexMover, wishUnit: Vec3, env: MovementEnvironment, dt: number, report: MovementReport) {
  const grapple = mover.grapple;
  grapple.timer += dt;
  let held = true;
  if (grapple.follow) {
    const point = grapple.follow();
    if (point) grapple.anchor = point;
    else held = false;
  } else held = env.isAnchorValid(grapple.anchorProbe);
  const attach: Vec3 = [mover.position[0], mover.position[1] + 1.0, mover.position[2]];
  const dx = grapple.anchor[0] - attach[0],
    dy = grapple.anchor[1] - attach[1],
    dz = grapple.anchor[2] - attach[2];
  const distance = Math.hypot(dx, dy, dz);
  const travel = Math.hypot(mover.position[0] - grapple.latchStart[0], mover.position[2] - grapple.latchStart[2]);
  if (travel > grapple.maxHorizontalTravel) grapple.maxHorizontalTravel = travel;
  if (grapple.timer > T.grappleMaxSec || distance < T.grappleArrivalDistance || !held) {
    endGrapple(mover);
    report.grappleBroke = true;
    return;
  }
  let ux = dx / distance,
    uy = dy / distance,
    uz = dz / distance;
  // A facade between the body and the anchor: hold clearance, climb, and vault a ledge near the anchor.
  // Nearly under the anchor the rope points up; the wall that matters is the one the body is moving at.
  const wall = ropeWall(mover, env, ux, uz) ?? ropeWall(mover, env, mover.velocity[0], mover.velocity[2]);
  if (wall && wall.distance <= T.halfWidth + T.grappleWallClearance + 0.3) {
    const ledge = ledgeAbove(env, mover, wall, grapple.anchor[1] - T.grappleLedgeReach, grapple.anchor[1] + T.grappleLedgeReach);
    if (ledge !== null && ledge - mover.position[1] <= T.mantleMaxHeight && startMantle(mover, env, [wall.x, 0, wall.z], wall.distance, ledge, report)) {
      endGrapple(mover);
      report.grappleBroke = true;
      return;
    }
    if (attach[1] >= grapple.anchor[1] - 0.25) {
      // Level with an anchor that has no ledge above it: let go and drop clear of the wall.
      endGrapple(mover);
      report.grappleBroke = true;
      holdClearance(mover, wall);
      return;
    }
    ux = 0;
    uz = 0;
    uy = 1;
  }
  grapple.ropeLength = Math.max(T.grappleMinRope, Math.min(grapple.ropeLength, distance) - T.grappleReelSpeed * dt);
  const closing = mover.velocity[0] * ux + mover.velocity[1] * uy + mover.velocity[2] * uz;
  const pull = closing < T.grappleMaxPullSpeed ? Math.min(T.grapplePullAccel * dt, T.grappleMaxPullSpeed - closing) : 0;
  mover.velocity[0] += ux * pull + wishUnit[0] * T.grappleSteerAccel * dt;
  mover.velocity[1] += uy * pull;
  mover.velocity[2] += uz * pull + wishUnit[2] * T.grappleSteerAccel * dt;
  const predicted = distance - (mover.velocity[0] * ux + mover.velocity[1] * uy + mover.velocity[2] * uz) * dt;
  if (predicted > grapple.ropeLength) {
    // Remove the outward radial component (taut rope) and correct drift gently.
    const radial = mover.velocity[0] * ux + mover.velocity[1] * uy + mover.velocity[2] * uz;
    if (radial < 0) {
      mover.velocity[0] -= ux * radial;
      mover.velocity[1] -= uy * radial;
      mover.velocity[2] -= uz * radial;
    }
    const correction = Math.min(6, (predicted - grapple.ropeLength) * 4);
    mover.velocity[0] += ux * correction;
    mover.velocity[1] += uy * correction;
    mover.velocity[2] += uz * correction;
  }
  if (wall) holdClearance(mover, wall);
}

interface RopeWall {
  /** Unit horizontal direction toward the wall. */
  x: number;
  z: number;
  /** Horizontal distance from the body centre to the wall face (m). */
  distance: number;
}

/**
 * The wall a rope is dragging the body into: solid along the rope's horizontal direction, anywhere
 * from knee height to the top of the body, within half a body width plus `grappleWallClearance` plus the distance the
 * body needs to stop from its current approach speed.
 */
function ropeWall(mover: ApexMover, env: MovementEnvironment, ux: number, uz: number): RopeWall | null {
  const level = Math.hypot(ux, uz);
  if (level < 0.2) return null;
  const x = ux / level,
    z = uz / level;
  const approach = Math.max(0, mover.velocity[0] * x + mover.velocity[2] * z);
  const reach = T.halfWidth + T.grappleWallClearance + Math.min(4, (approach * approach) / (2 * T.grappleWallBrake) + approach / 60);
  const [px, py, pz] = mover.position;
  const top = bodyHeight(mover);
  for (let d = 0.1; d <= reach + 1e-9; d += 0.1) {
    for (let h = 0.3; h < top; h += VOXEL_SIZE_M) {
      if (env.isSolidVoxel(indexX(px + x * d), indexY(py + h), indexZ(pz + z * d))) return { x, z, distance: d };
    }
  }
  return null;
}

/**
 * Keep the body from closing on the wall: approach no faster than it can still stop at the
 * clearance gap, and a gentle push out if already too near.
 */
function holdClearance(mover: ApexMover, wall: RopeWall) {
  const into = mover.velocity[0] * wall.x + mover.velocity[2] * wall.z;
  const gap = Math.max(0, wall.distance - T.halfWidth - T.grappleWallClearance);
  const allowed = Math.sqrt(2 * T.grappleWallBrake * gap);
  if (into > allowed) {
    mover.velocity[0] -= wall.x * (into - allowed);
    mover.velocity[2] -= wall.z * (into - allowed);
  }
  const short = T.halfWidth + T.grappleWallClearance * 0.6 - wall.distance;
  if (short > 0) {
    mover.velocity[0] -= wall.x * short * 8;
    mover.velocity[2] -= wall.z * short * 8;
  }
}

/**
 * Top of the wall face at `wall` between `minY` and `maxY`: the lowest solid top with crouching
 * headroom above it and room to stand just past the face. Null if none.
 */
function ledgeAbove(env: MovementEnvironment, mover: ApexMover, wall: RopeWall, minY: number, maxY: number): number | null {
  const ix = indexX(mover.position[0] + wall.x * (wall.distance + 0.1)),
    iz = indexZ(mover.position[2] + wall.z * (wall.distance + 0.1));
  const headroom = Math.ceil(T.crouchHeight / VOXEL_SIZE_M);
  let sawSolid = false;
  for (let iy = indexY(mover.position[1] + 0.3); MIN_Y + iy * VOXEL_SIZE_M <= maxY; iy++) {
    if (env.isSolidVoxel(ix, iy, iz)) {
      sawSolid = true;
      continue;
    }
    if (!sawSolid) continue;
    let open = true;
    for (let k = 1; k < headroom && open; k++) open = !env.isSolidVoxel(ix, iy + k, iz);
    const top = MIN_Y + iy * VOXEL_SIZE_M;
    const standX = mover.position[0] + wall.x * (wall.distance + 0.45),
      standZ = mover.position[2] + wall.z * (wall.distance + 0.45);
    if (open && top >= minY && !overlapsAt(env, mover, standX, top + 0.01, standZ, T.crouchHeight)) return top;
    sawSolid = false;
  }
  return null;
}

/** Begin a mantle onto `ledge`, over a wall `distance` ahead along `forward`. False if the top is blocked. */
function startMantle(mover: ApexMover, env: MovementEnvironment, forward: Vec3, distance: number, ledge: number, report: MovementReport) {
  const rise = ledge - mover.position[1];
  if (rise < 0) return false;
  const targetX = mover.position[0] + forward[0] * (distance + 0.45),
    targetZ = mover.position[2] + forward[2] * (distance + 0.45);
  if (overlapsAt(env, mover, targetX, ledge + 0.01, targetZ, T.crouchHeight)) return false;
  mover.mantleActive = true;
  mover.mantleTimer = 0;
  mover.mantleDuration = T.mantleDurationSec * (0.6 + 0.4 * Math.min(1, rise / T.mantleMaxHeight));
  mover.mantleFrom = copyVec3(mover.position);
  mover.mantleTo = [targetX, ledge + 0.01, targetZ];
  mover.mantleForward = forward;
  mover.mantleEntrySpeed = Math.hypot(mover.velocity[0], mover.velocity[2]);
  mover.velocity = [0, 0, 0];
  mover.wallrunActive = false;
  mover.stats.mantles++;
  report.mantleStarted = true;
  return true;
}

interface BlockInfo {
  horizontal: boolean;
  normal: Vec3;
  approachSpeed: number;
  velocityBefore: Vec3;
}

function moveWithCollision(mover: ApexMover, env: MovementEnvironment, dt: number, wasGrounded: boolean, report: MovementReport): BlockInfo {
  const info: BlockInfo = { horizontal: false, normal: [0, 0, 0], approachSpeed: 0, velocityBefore: [0, 0, 0] };
  const launched = mover.slamTimer > 0;
  for (const axis of [0, 2] as const) {
    const delta = mover.velocity[axis] * dt;
    if (delta === 0) continue;
    const result = sweepHorizontal(mover, env, axis, delta, wasGrounded && !launched);
    if (result.blocked) {
      const speed = Math.abs(mover.velocity[axis]);
      const normal: Vec3 = axis === 0 ? [-Math.sign(delta), 0, 0] : [0, 0, -Math.sign(delta)];
      if (speed > info.approachSpeed) {
        info.horizontal = true;
        info.normal = normal;
        info.approachSpeed = speed;
        info.velocityBefore = [mover.velocity[0], 0, mover.velocity[2]];
      }
      if (speed > 1 && report.impacts.length < 4) report.impacts.push({ speed, normal, launched, terrain: result.terrain });
      // Sideways speed is kept; a launched body rebounds off the wall.
      mover.velocity[axis] = launched && speed >= T.wallBounceMinSpeed ? -mover.velocity[axis] * T.wallBounceScale : 0;
    }
  }
  const dy = mover.velocity[1] * dt;
  if (dy !== 0) {
    const blocked = sweepVertical(mover, env, dy);
    if (blocked) {
      if (dy < 0) {
        const speed = -mover.velocity[1];
        report.landedSpeed = Math.max(report.landedSpeed, speed);
        mover.velocity[1] = 0;
        mover.grounded = true;
      } else {
        mover.velocity[1] = 0;
      }
    }
  }
  return info;
}

function sweepHorizontal(mover: ApexMover, env: MovementEnvironment, axis: 0 | 2, delta: number, allowStep: boolean) {
  const sign = Math.sign(delta);
  let remaining = Math.abs(delta);
  while (remaining > 1e-9) {
    const step = Math.min(remaining, SUBSTEP);
    const previous = mover.position[axis];
    mover.position[axis] = previous + step * sign;
    const [x, y, z] = mover.position;
    // Terrain walls (seawall, crater rims) block when taller than a step, or when stepping up onto
    // them would put the head into an overhang (out of a crater dug under a low balcony).
    const ground = env.groundHeightAt(x, z);
    const terrainWall = ground - y > T.stepHeight + 0.1 || (ground > y + EPS && overlapsAt(env, mover, x, ground, z));
    if (terrainWall) {
      mover.position[axis] = previous;
      return { blocked: true, terrain: true };
    }
    if (overlapsAt(env, mover, x, y, z)) {
      if (allowStep) {
        const surface = env.islandSupport?.(x, y + T.stepHeight, z, T.stepHeight) ?? -Infinity;
        if (surface > y && surface <= y + T.stepHeight && !overlapsAt(env, mover, x, surface + EPS, z) &&
            !overlapsAt(env, mover, axis === 0 ? previous : x, surface + EPS, axis === 2 ? previous : z)) {
          mover.position[1] = surface + EPS;
          remaining -= step;
          continue;
        }
        let stepped = false;
        for (let lift = 0.2; lift <= T.stepHeight + 1e-6; lift += 0.2) {
          if (!overlapsAt(env, mover, x, y + lift, z) && !overlapsAt(env, mover, mover.position[0] - (axis === 0 ? step * sign : 0), y + lift, mover.position[2] - (axis === 2 ? step * sign : 0))) {
            mover.position[1] = y + lift + EPS;
            stepped = true;
            break;
          }
        }
        if (stepped) {
          remaining -= step;
          continue;
        }
      }
      if (env.islandContact?.(x, y, z, bodyHeight(mover))) {
        mover.position[axis] = previous;
        return { blocked: true, terrain: false };
      }
      // Snap flush against the voxel face.
      const half = T.halfWidth;
      if (sign > 0) {
        const face = mover.position[axis] + half;
        const index = Math.floor(((face - (axis === 0 ? MIN_X : MIN_Z)) / VOXEL_SIZE_M));
        mover.position[axis] = (axis === 0 ? MIN_X : MIN_Z) + index * VOXEL_SIZE_M - half - EPS;
      } else {
        const face = mover.position[axis] - half;
        const index = Math.floor((face - (axis === 0 ? MIN_X : MIN_Z)) / VOXEL_SIZE_M);
        mover.position[axis] = (axis === 0 ? MIN_X : MIN_Z) + (index + 1) * VOXEL_SIZE_M + half + EPS;
      }
      if (overlapsAt(env, mover, mover.position[0], mover.position[1], mover.position[2]) || (mover.position[axis] - previous) * sign < -1e-6) {
        mover.position[axis] = previous;
      }
      return { blocked: true, terrain: false };
    }
    remaining -= step;
  }
  return { blocked: false, terrain: false };
}

function sweepVertical(mover: ApexMover, env: MovementEnvironment, delta: number) {
  const sign = Math.sign(delta);
  let remaining = Math.abs(delta);
  const height = bodyHeight(mover);
  while (remaining > 1e-9) {
    const step = Math.min(remaining, SUBSTEP);
    const previous = mover.position[1];
    mover.position[1] = previous + step * sign;
    if (overlapsAt(env, mover, mover.position[0], mover.position[1], mover.position[2], height)) {
      if (env.islandContact?.(mover.position[0], mover.position[1], mover.position[2], height)) {
        // The hit is not on the street lattice. Bracket the last clear capsule position.
        let clear = previous, blocked = mover.position[1];
        for (let i = 0; i < 12; i++) {
          const middle = (clear + blocked) / 2;
          if (overlapsAt(env, mover, mover.position[0], middle, mover.position[2], height)) blocked = middle;
          else clear = middle;
        }
        mover.position[1] = clear;
        return true;
      }
      if (sign < 0) {
        const index = Math.floor((mover.position[1] - MIN_Y) / VOXEL_SIZE_M);
        mover.position[1] = MIN_Y + (index + 1) * VOXEL_SIZE_M + EPS;
      } else {
        const top = mover.position[1] + height;
        const index = Math.floor((top - MIN_Y) / VOXEL_SIZE_M);
        mover.position[1] = MIN_Y + index * VOXEL_SIZE_M - height - EPS;
      }
      if (overlapsAt(env, mover, mover.position[0], mover.position[1], mover.position[2], height)) mover.position[1] = previous;
      return true;
    }
    remaining -= step;
  }
  return false;
}

function groundContact(
  mover: ApexMover,
  input: MovementInput,
  env: MovementEnvironment,
  wasGrounded: boolean,
  jumped: boolean,
  report: MovementReport
) {
  const terrain = env.groundHeightAt(mover.position[0], mover.position[2]);
  const voxel = voxelSupportTop(env, mover.position[0], mover.position[1], mover.position[2], 0.5);
  const support = Math.max(terrain, voxel);
  const onTerrain = terrain >= voxel;
  const rising = mover.velocity[1] > 0.5;
  const gap = mover.position[1] - support;
  let landed = false;
  if (gap < 0) {
    // Below the terrain surface (moved onto a slope or into a rising street): lift to it.
    if (mover.velocity[1] < 0) report.landedSpeed = Math.max(report.landedSpeed, -mover.velocity[1]);
    mover.position[1] = support;
    if (mover.velocity[1] < 0) mover.velocity[1] = 0;
    landed = mover.velocity[1] <= 0.5;
  } else if (!rising && !jumped && (gap <= 0.04 || (wasGrounded && gap <= 0.5 && mover.velocity[1] <= 0.1))) {
    // Stay glued to slopes and step down small ledges while running.
    mover.position[1] = support;
    if (mover.velocity[1] < 0) {
      if (!wasGrounded) report.landedSpeed = Math.max(report.landedSpeed, -mover.velocity[1]);
      mover.velocity[1] = 0;
    }
    landed = true;
  }
  const previouslyGrounded = mover.grounded;
  mover.grounded = landed || (mover.grounded && !rising && !jumped && gap <= 0.04);
  mover.groundedOnTerrain = onTerrain;
  if (mover.grounded) {
    if (!wasGrounded) {
      // Landing.
      mover.wallrunActive = false;
      mover.visor.joltY = Math.min(18, mover.visor.joltY + clamp(report.landedSpeed * 1.1, 0, 14));
      const speed = Math.hypot(mover.velocity[0], mover.velocity[2]);
      if (input.crouchHeld && speed >= T.slideMinStartSpeed - 0.5 && !mover.sliding) {
        if (mover.slideHopArmed) {
          mover.stats.slideHops++;
          report.slideHop = true;
        }
        startSlide(mover, report, mover.slideCooldown <= 0);
      }
      mover.slideHopArmed = false;
    }
    if (mover.jumpBufferTimer > 0 && !jumped && !wasGrounded) {
      // Buffered jump fires on the landing tick.
      jump(mover, [0, 0, 0], report);
      mover.velocity[1] = T.jumpSpeed;
    }
  } else if (previouslyGrounded && !jumped) {
    mover.coyoteTimer = T.coyoteTimeSec;
  }
}

function resolveState(mover: ApexMover, input: MovementInput) {
  const speed = Math.hypot(mover.velocity[0], mover.velocity[2]);
  if (mover.tumbleTimer > 0) mover.state = 'ragdoll';
  else if (mover.grapple.active) mover.state = 'grappling';
  else if (mover.wallrunActive) {
    const right = rightFlat(mover.yaw);
    const wallOnRight = mover.wallNormal[0] * right[0] + mover.wallNormal[2] * right[2] < 0;
    mover.state = wallOnRight ? 'wallrun_right' : 'wallrun_left';
  } else if (!mover.grounded) mover.state = 'airborne';
  else if (mover.sliding) mover.state = 'sliding';
  else if (input.sprintHeld && input.moveForward > 0.3 && speed > 5) mover.state = 'sprinting';
  else mover.state = 'grounded';
}

function spring(value: number, velocity: number, target: number, stiffness: number, dt: number) {
  const damping = 2 * Math.sqrt(stiffness);
  const acceleration = stiffness * (target - value) - damping * velocity;
  const nextVelocity = velocity + acceleration * dt;
  return [value + nextVelocity * dt, nextVelocity];
}

function updateVisor(mover: ApexMover, input: MovementInput, dt: number) {
  const visor = mover.visor;
  const state = mover.visorVelocity;
  const yawRate = angleDifference(mover.previousYaw, mover.yaw) / dt;
  const pitchRate = (mover.pitch - mover.previousPitch) / dt;
  [visor.lagX, state.lagX] = spring(visor.lagX, state.lagX, clamp(-yawRate * 6, -24, 24), 90, dt);
  [visor.lagY, state.lagY] = spring(visor.lagY, state.lagY, clamp(pitchRate * 6, -18, 18), 90, dt);
  visor.joltY *= Math.exp(-dt * 12);
  if (visor.joltY < 0.01) visor.joltY = 0;
  const speed = Math.hypot(mover.velocity[0], mover.velocity[1], mover.velocity[2]);
  const horizontal = Math.hypot(mover.velocity[0], mover.velocity[2]);
  let rollTarget = -input.moveRight * 2.5 * clamp(horizontal / T.sprintSpeed);
  if (mover.state === 'wallrun_right') rollTarget = -11;
  else if (mover.state === 'wallrun_left') rollTarget = 11;
  else if (mover.state === 'sliding') rollTarget = 4 - input.moveRight * 2;
  else if (mover.state === 'grappling') {
    const right = rightFlat(mover.yaw);
    rollTarget = clamp((mover.velocity[0] * right[0] + mover.velocity[2] * right[2]) * 0.6, -8, 8);
  } else if (mover.state === 'ragdoll') rollTarget = clamp(mover.velocity[0] * 1.5, -20, 20);
  [visor.rollDeg, state.roll] = spring(visor.rollDeg, state.roll, rollTarget, 60, dt);
  let fovTarget = clamp((horizontal - T.sprintSpeed) / (16 - T.sprintSpeed)) * T.fovBoostMaxDeg;
  if (mover.state === 'sliding') fovTarget += 2;
  if (mover.state === 'grappling') fovTarget += 3;
  fovTarget = clamp(fovTarget, 0, T.fovBoostMaxDeg);
  [visor.fovBoostDeg, state.fov] = spring(visor.fovBoostDeg, state.fov, fovTarget, 40, dt);
  visor.fovBoostDeg = clamp(visor.fovBoostDeg, 0, T.fovBoostMaxDeg);
  visor.speedNorm = clamp(speed / 20);
  visor.movementState = mover.state;
}

function updateEyeHeight(mover: ApexMover) {
  const target = mover.sliding ? T.slideEyeHeight : mover.crouched ? T.crouchEyeHeight : T.standEyeHeight;
  mover.eyeHeight += (target - mover.eyeHeight) * 0.35;
}

/** Add velocity without a launch (sustained forces such as winch and vortex pulls). */
export function addVelocity(mover: ApexMover, delta: Vec3) {
  mover.velocity = addScaledVec3(mover.velocity, delta, 1);
  clampSpeed(mover);
}
