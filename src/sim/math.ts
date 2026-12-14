import type { Quat, Vec3 } from '../shared/contracts.ts';

export const STEP = 1 / 60;
export const GRAVITY = 19;
export const ZERO: Vec3 = [0, 0, 0];
export const IDENTITY: Quat = [0, 0, 0, 1];

export const vector = ([x, y, z]: Vec3) => ({ x, y, z });
export const tuple = ({ x, y, z }: { x: number; y: number; z: number }): Vec3 => [x, y, z];
export const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const length = (a: Vec3) => Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
export const unit = (a: Vec3) => scale(a, 1 / Math.max(1e-8, length(a)));
export const mix = (a: Vec3, b: Vec3, t: number): Vec3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

export function rotate([x, y, z, w]: Quat, [a, b, c]: Vec3): Vec3 {
  const i = 2 * (y * c - z * b),
    j = 2 * (z * a - x * c),
    k = 2 * (x * b - y * a);
  return [a + w * i + y * k - z * j, b + w * j + z * i - x * k, c + w * k + x * j - y * i];
}

// Normalized lerp takes the short arc. At 60 Hz the adjacent angles are small.
export function interpolateRotation(a: Quat, b: Quat, t: number): Quat {
  const s = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -t : t;
  const x = a[0] * (1 - t) + b[0] * s,
    y = a[1] * (1 - t) + b[1] * s;
  const z = a[2] * (1 - t) + b[2] * s,
    w = a[3] * (1 - t) + b[3] * s;
  const inverse = 1 / Math.sqrt(x * x + y * y + z * z + w * w);
  return [x * inverse, y * inverse, z * inverse, w * inverse];
}
