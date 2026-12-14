/**
 * Allocation-light vector and quaternion helpers for the Rumble v4 simulation.
 * Every function is pure and deterministic: identical inputs give bit-identical outputs.
 */
import type { Quat, Vec3 } from '../../shared/v4_protocol.ts';

/** Fixed simulation step (60 Hz). Rendering interpolates between fixed steps. */
export const FIXED_STEP_SEC = 1 / 60;
export const TICKS_PER_SECOND = 60;
export const IDENTITY_QUAT: Quat = [0, 0, 0, 1];

export interface RapierVector {
  x: number;
  y: number;
  z: number;
}

export interface RapierRotation {
  x: number;
  y: number;
  z: number;
  w: number;
}

export const vec3 = (x: number, y: number, z: number): Vec3 => [x, y, z];
export const copyVec3 = (a: Vec3): Vec3 => [a[0], a[1], a[2]];
export const addVec3 = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const subtractVec3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scaleVec3 = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const addScaledVec3 = (a: Vec3, b: Vec3, k: number): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
export const dotVec3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const crossVec3 = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const lengthVec3 = (a: Vec3) => Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
export const horizontalLength = (a: Vec3) => Math.sqrt(a[0] * a[0] + a[2] * a[2]);
export const distanceVec3 = (a: Vec3, b: Vec3) => {
  const dx = a[0] - b[0],
    dy = a[1] - b[1],
    dz = a[2] - b[2];
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
};
export const horizontalDistance = (a: Vec3, b: Vec3) => {
  const dx = a[0] - b[0],
    dz = a[2] - b[2];
  return Math.sqrt(dx * dx + dz * dz);
};
export const normalizeVec3 = (a: Vec3): Vec3 => {
  const len = lengthVec3(a);
  return len > 1e-9 ? [a[0] / len, a[1] / len, a[2] / len] : [0, 0, 0];
};
export const lerpVec3 = (a: Vec3, b: Vec3, t: number): Vec3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
export const clamp = (value: number, low = 0, high = 1) => (value < low ? low : value > high ? high : value);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smoothStep = (t: number) => {
  const c = clamp(t);
  return c * c * (3 - 2 * c);
};
export const isFiniteVec3 = (a: Vec3) => Number.isFinite(a[0]) && Number.isFinite(a[1]) && Number.isFinite(a[2]);
export const isFiniteQuat = (q: Quat) =>
  Number.isFinite(q[0]) && Number.isFinite(q[1]) && Number.isFinite(q[2]) && Number.isFinite(q[3]);

export const toRapierVector = (a: Vec3): RapierVector => ({ x: a[0], y: a[1], z: a[2] });
export const fromRapierVector = (a: RapierVector): Vec3 => [a.x, a.y, a.z];
export const toRapierRotation = (q: Quat): RapierRotation => ({ x: q[0], y: q[1], z: q[2], w: q[3] });
export const fromRapierRotation = (q: RapierRotation): Quat => [q.x, q.y, q.z, q.w];

/** Forward look direction. Yaw 0 faces -Z (downhill toward the Embarcadero), pitch is positive upward. */
export function viewDirection(yaw: number, pitch: number): Vec3 {
  const cp = Math.cos(pitch);
  return [-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp];
}

export function forwardFlat(yaw: number): Vec3 {
  return [-Math.sin(yaw), 0, -Math.cos(yaw)];
}

export function rightFlat(yaw: number): Vec3 {
  return [Math.cos(yaw), 0, -Math.sin(yaw)];
}

export function yawFromDirection(direction: Vec3) {
  return Math.atan2(-direction[0], -direction[2]);
}

export function quatFromAxisAngle(axis: Vec3, angle: number): Quat {
  const n = normalizeVec3(axis);
  const s = Math.sin(angle * 0.5);
  return [n[0] * s, n[1] * s, n[2] * s, Math.cos(angle * 0.5)];
}

export function quatMultiply(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

export function quatNormalize(q: Quat): Quat {
  const len = Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
  return len > 1e-12 ? [q[0] / len, q[1] / len, q[2] / len, q[3] / len] : [0, 0, 0, 1];
}

export function rotateVec3(q: Quat, v: Vec3): Vec3 {
  const [x, y, z, w] = q;
  const ix = 2 * (y * v[2] - z * v[1]),
    iy = 2 * (z * v[0] - x * v[2]),
    iz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * ix + y * iz - z * iy, v[1] + w * iy + z * ix - x * iz, v[2] + w * iz + x * iy - y * ix];
}

/** Yaw (around +Y) followed by pitch (around local +X). Used for vehicles following sloped streets. */
export function quatFromYawPitch(yaw: number, pitch: number): Quat {
  return quatMultiply(quatFromAxisAngle([0, 1, 0], yaw), quatFromAxisAngle([1, 0, 0], pitch));
}

/** Normalized lerp along the short arc. Adjacent 60 Hz orientations differ by small angles. */
export function interpolateQuat(a: Quat, b: Quat, t: number): Quat {
  const sign = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -1 : 1;
  return quatNormalize([
    a[0] + (b[0] * sign - a[0]) * t,
    a[1] + (b[1] * sign - a[1]) * t,
    a[2] + (b[2] * sign - a[2]) * t,
    a[3] + (b[3] * sign - a[3]) * t,
  ]);
}

/** Smallest signed difference between two angles, in (-PI, PI]. */
export function angleDifference(from: number, to: number) {
  let delta = (to - from) % (Math.PI * 2);
  if (delta > Math.PI) delta -= Math.PI * 2;
  if (delta <= -Math.PI) delta += Math.PI * 2;
  return delta;
}

/** Ray versus axis-aligned box (slab method). Returns entry distance or -1. */
export function rayIntersectsBox(origin: Vec3, direction: Vec3, min: Vec3, max: Vec3, maxDistance: number) {
  let tMin = 0,
    tMax = maxDistance;
  for (let axis = 0; axis < 3; axis++) {
    const d = direction[axis];
    if (Math.abs(d) < 1e-12) {
      if (origin[axis] < min[axis] || origin[axis] > max[axis]) return -1;
      continue;
    }
    let t1 = (min[axis] - origin[axis]) / d,
      t2 = (max[axis] - origin[axis]) / d;
    if (t1 > t2) {
      const swap = t1;
      t1 = t2;
      t2 = swap;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return -1;
  }
  return tMin;
}

/** Closest distance from point p to segment ab, and the segment parameter. */
export function pointSegmentDistance(p: Vec3, a: Vec3, b: Vec3) {
  const abx = b[0] - a[0],
    aby = b[1] - a[1],
    abz = b[2] - a[2];
  const lengthSquared = abx * abx + aby * aby + abz * abz;
  let t = lengthSquared > 1e-12 ? ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby + (p[2] - a[2]) * abz) / lengthSquared : 0;
  t = clamp(t);
  const dx = a[0] + abx * t - p[0],
    dy = a[1] + aby * t - p[1],
    dz = a[2] + abz * t - p[2];
  return { distance: Math.sqrt(dx * dx + dy * dy + dz * dz), t };
}
