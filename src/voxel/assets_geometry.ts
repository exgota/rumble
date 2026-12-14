/**
 * Implicit-solid modelling toolkit for the sculpted hero assets (Cybercab, cable car, crash-test
 * dummy, first-person viewmodels).
 *
 * Assets are described in metres as an ordered list of bounded implicit shapes (add, subtract,
 * repaint), rasterised at voxel centres on a lattice anchored at a chosen point, then cropped to
 * the tight solid bounding box. Everything here is deterministic: no randomness, only geometry.
 */
import type { Vec3 } from '../shared/v4_protocol';
import { VoxelVolume } from './sculpt';

/** Point-membership test in asset metres. */
export type PointPredicate = (x: number, y: number, z: number) => boolean;

/** Constant material id or a per-point material function (metres). */
export type MaterialField = number | ((x: number, y: number, z: number) => number);

/** Implicit solid with a conservative axis-aligned bounding box (metres). */
export interface BoundedShape {
  readonly contains: PointPredicate;
  readonly min: Vec3;
  readonly max: Vec3;
}

export type Axis = 'x' | 'y' | 'z';

const AXIS_INDEX: Record<Axis, number> = { x: 0, y: 1, z: 2 };

/** Perpendicular axis indices in cyclic order (x: y,z; y: z,x; z: x,y). */
const perpendicularAxes = (axis: Axis): [number, number] =>
  axis === 'x' ? [1, 2] : axis === 'y' ? [2, 0] : [0, 1];

export const clamp01 = (t: number): number => (t < 0 ? 0 : t > 1 ? 1 : t);

// ---------------------------------------------------------------------------------------------
// Primitive shapes
// ---------------------------------------------------------------------------------------------

export function shapeFromPredicate(min: Vec3, max: Vec3, contains: PointPredicate): BoundedShape {
  return { min, max, contains };
}

/** Axis-aligned box between two corners. */
export function boxShape(a: Vec3, b: Vec3): BoundedShape {
  const min: Vec3 = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])];
  const max: Vec3 = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])];
  return {
    min,
    max,
    contains: (x, y, z) => x >= min[0] && x <= max[0] && y >= min[1] && y <= max[1] && z >= min[2] && z <= max[2],
  };
}

/** Box with every edge bevelled by `chamfer` metres (45 degree chamfers). */
export function chamferedBoxShape(center: Vec3, half: Vec3, chamfer: number): BoundedShape {
  const [cx, cy, cz] = center;
  const [hx, hy, hz] = half;
  return {
    min: [cx - hx, cy - hy, cz - hz],
    max: [cx + hx, cy + hy, cz + hz],
    contains: (x, y, z) => {
      const ex = hx - Math.abs(x - cx);
      const ey = hy - Math.abs(y - cy);
      const ez = hz - Math.abs(z - cz);
      if (ex < 0 || ey < 0 || ez < 0) return false;
      return ex + ey >= chamfer && ey + ez >= chamfer && ex + ez >= chamfer;
    },
  };
}

/** Rounded box (signed-distance rounding of radius `radius`). */
export function roundedBoxShape(center: Vec3, half: Vec3, radius: number): BoundedShape {
  const [cx, cy, cz] = center;
  const [hx, hy, hz] = half;
  const r = Math.min(radius, hx, hy, hz);
  return {
    min: [cx - hx, cy - hy, cz - hz],
    max: [cx + hx, cy + hy, cz + hz],
    contains: (x, y, z) => {
      const qx = Math.max(Math.abs(x - cx) - (hx - r), 0);
      const qy = Math.max(Math.abs(y - cy) - (hy - r), 0);
      const qz = Math.max(Math.abs(z - cz) - (hz - r), 0);
      return qx * qx + qy * qy + qz * qz <= r * r && Math.abs(x - cx) <= hx && Math.abs(y - cy) <= hy && Math.abs(z - cz) <= hz;
    },
  };
}

export function ellipsoidShape(center: Vec3, radii: Vec3): BoundedShape {
  const [cx, cy, cz] = center;
  const [rx, ry, rz] = radii;
  return {
    min: [cx - rx, cy - ry, cz - rz],
    max: [cx + rx, cy + ry, cz + rz],
    contains: (x, y, z) => {
      const dx = (x - cx) / rx, dy = (y - cy) / ry, dz = (z - cz) / rz;
      return dx * dx + dy * dy + dz * dz <= 1;
    },
  };
}

/** Superellipsoid |dx|^p + |dy|^p + |dz|^p <= 1 (p = 2 ellipsoid, p -> large box). */
export function superellipsoidShape(center: Vec3, radii: Vec3, exponent: number): BoundedShape {
  const [cx, cy, cz] = center;
  const [rx, ry, rz] = radii;
  return {
    min: [cx - rx, cy - ry, cz - rz],
    max: [cx + rx, cy + ry, cz + rz],
    contains: (x, y, z) =>
      Math.abs((x - cx) / rx) ** exponent + Math.abs((y - cy) / ry) ** exponent + Math.abs((z - cz) / rz) ** exponent <= 1,
  };
}

/** 2D cross-section membership: round (sides = 0) or a regular polygon whose apothem is `radius`. */
function crossSectionContains(du: number, dv: number, radius: number, sides: number, rotationRad: number): boolean {
  if (sides < 3) return du * du + dv * dv <= radius * radius;
  const step = (Math.PI * 2) / sides;
  for (let k = 0; k < sides; k++) {
    const a = rotationRad + k * step;
    if (du * Math.cos(a) + dv * Math.sin(a) > radius) return false;
  }
  return true;
}

export interface PrismOptions {
  /** 0 = round, otherwise regular polygon side count (radius is the apothem). */
  sides?: number;
  /** Rotation of the polygon flats (radians). With 0, flats face the +u / +v axes for even counts. */
  rotationRad?: number;
  /** Hollow bore radius (round). */
  innerRadius?: number;
}

/**
 * Cylinder / polygonal prism along an axis. `center` is any point on the axis (its axial component
 * is ignored); the solid spans [from, to] along the axis.
 */
export function prismShape(axis: Axis, center: Vec3, radius: number, from: number, to: number, options: PrismOptions = {}): BoundedShape {
  return frustumShape(axis, center, radius, radius, from, to, options);
}

/** Cone frustum along an axis: radius r0 at `from`, r1 at `to` (linear), optional inner bore. */
export function frustumShape(axis: Axis, center: Vec3, r0: number, r1: number, from: number, to: number, options: PrismOptions = {}): BoundedShape {
  const a = AXIS_INDEX[axis];
  const [pu, pv] = perpendicularAxes(axis);
  const lo = Math.min(from, to), hi = Math.max(from, to);
  const rMax = Math.max(r0, r1) * (options.sides && options.sides >= 3 ? 1 / Math.cos(Math.PI / options.sides) : 1);
  const min: Vec3 = [0, 0, 0], max: Vec3 = [0, 0, 0];
  min[a] = lo; max[a] = hi;
  min[pu] = center[pu] - rMax; max[pu] = center[pu] + rMax;
  min[pv] = center[pv] - rMax; max[pv] = center[pv] + rMax;
  const sides = options.sides ?? 0;
  const rot = options.rotationRad ?? 0;
  const inner = options.innerRadius ?? 0;
  return {
    min,
    max,
    contains: (x, y, z) => {
      const p = [x, y, z];
      const s = p[a];
      if (s < lo || s > hi) return false;
      const t = hi > lo ? (s - from) / (to - from) : 0;
      const r = r0 + (r1 - r0) * clamp01(t);
      const du = p[pu] - center[pu], dv = p[pv] - center[pv];
      if (inner > 0 && du * du + dv * dv < inner * inner) return false;
      return crossSectionContains(du, dv, r, sides, rot);
    },
  };
}

/** Capsule (thick segment) between two points. */
export function capsuleShape(p0: Vec3, p1: Vec3, radius: number): BoundedShape {
  const d: Vec3 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
  const len2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2] || 1;
  return {
    min: [Math.min(p0[0], p1[0]) - radius, Math.min(p0[1], p1[1]) - radius, Math.min(p0[2], p1[2]) - radius],
    max: [Math.max(p0[0], p1[0]) + radius, Math.max(p0[1], p1[1]) + radius, Math.max(p0[2], p1[2]) + radius],
    contains: (x, y, z) => {
      const px = x - p0[0], py = y - p0[1], pz = z - p0[2];
      const t = clamp01((px * d[0] + py * d[1] + pz * d[2]) / len2);
      const ex = px - d[0] * t, ey = py - d[1] * t, ez = pz - d[2] * t;
      return ex * ex + ey * ey + ez * ez <= radius * radius;
    },
  };
}

/**
 * Fold a shape authored in the positive half-space of the chosen axes onto both sides: the shape
 * is evaluated at |x| and/or |z|, giving bilateral (x) and fore-aft (z) symmetry.
 */
export function mirrorSymmetricShape(shape: BoundedShape, foldX: boolean, foldZ: boolean): BoundedShape {
  const ex = Math.max(Math.abs(shape.min[0]), Math.abs(shape.max[0]));
  const ez = Math.max(Math.abs(shape.min[2]), Math.abs(shape.max[2]));
  return {
    min: [foldX ? -ex : shape.min[0], shape.min[1], foldZ ? -ez : shape.min[2]],
    max: [foldX ? ex : shape.max[0], shape.max[1], foldZ ? ez : shape.max[2]],
    contains: (x, y, z) => {
      const fx = foldX ? Math.abs(x) : x;
      const fz = foldZ ? Math.abs(z) : z;
      return insideBounds(shape, fx, y, fz) && shape.contains(fx, y, fz);
    },
  };
}

/** Rotate a shape about `pivot` around a principal axis by `angleRad` (right-hand rule in xyz). */
export function rotatedShape(shape: BoundedShape, axis: Axis, angleRad: number, pivot: Vec3): BoundedShape {
  const c = Math.cos(angleRad), s = Math.sin(angleRad);
  const [pu, pv] = perpendicularAxes(axis);
  // forward rotation of (u, v): u' = c u - s v, v' = s u + c v
  const corners: Vec3[] = [];
  for (let i = 0; i < 8; i++) {
    const p: Vec3 = [i & 1 ? shape.max[0] : shape.min[0], i & 2 ? shape.max[1] : shape.min[1], i & 4 ? shape.max[2] : shape.min[2]];
    const du = p[pu] - pivot[pu], dv = p[pv] - pivot[pv];
    const q: Vec3 = [p[0], p[1], p[2]];
    q[pu] = pivot[pu] + c * du - s * dv;
    q[pv] = pivot[pv] + s * du + c * dv;
    corners.push(q);
  }
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const q of corners)
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a], q[a]);
      max[a] = Math.max(max[a], q[a]);
    }
  return {
    min,
    max,
    contains: (x, y, z) => {
      const p = [x, y, z];
      const du = p[pu] - pivot[pu], dv = p[pv] - pivot[pv];
      // inverse rotation
      p[pu] = pivot[pu] + c * du + s * dv;
      p[pv] = pivot[pv] - s * du + c * dv;
      return insideBounds(shape, p[0], p[1], p[2]) && shape.contains(p[0], p[1], p[2]);
    },
  };
}

const insideBounds = (s: BoundedShape, x: number, y: number, z: number): boolean =>
  x >= s.min[0] && x <= s.max[0] && y >= s.min[1] && y <= s.max[1] && z >= s.min[2] && z <= s.max[2];

// ---------------------------------------------------------------------------------------------
// Surface markings
// ---------------------------------------------------------------------------------------------

const isEven = (n: number): boolean => ((n % 2) + 2) % 2 === 0;

/**
 * Material field for the classic crash-test quadrant target: a disc split into four alternating
 * quadrants. `u`, `v` are the disc's in-plane axes; returns `colourA` on quadrants I and III.
 */
export function quadrantTargetField(
  center: Vec3,
  axisU: Axis,
  axisV: Axis,
  colourA: number,
  colourB: number,
): (x: number, y: number, z: number) => number {
  const iu = AXIS_INDEX[axisU], iv = AXIS_INDEX[axisV];
  return (x, y, z) => {
    const p = [x, y, z];
    const du = p[iu] - center[iu], dv = p[iv] - center[iv];
    return (du >= 0) === (dv >= 0) ? colourA : colourB;
  };
}

/** Diagonal hazard stripes (alternating every `period` metres along u + v). */
export function hazardStripeField(axisU: Axis, axisV: Axis, period: number, colourA: number, colourB: number): (x: number, y: number, z: number) => number {
  const iu = AXIS_INDEX[axisU], iv = AXIS_INDEX[axisV];
  return (x, y, z) => {
    const p = [x, y, z];
    const s = (p[iu] + p[iv]) / period;
    return isEven(Math.floor(s)) ? colourA : colourB;
  };
}

/** Alternating rings along an axis (coil windings, rope turns). */
export function ringBandField(axis: Axis, period: number, colourA: number, colourB: number, phase = 0): (x: number, y: number, z: number) => number {
  const ia = AXIS_INDEX[axis];
  return (x, y, z) => {
    const p = [x, y, z];
    return isEven(Math.floor((p[ia] - phase) / period + 1e-6)) ? colourA : colourB;
  };
}

// ---------------------------------------------------------------------------------------------
// Profile curves
// ---------------------------------------------------------------------------------------------

/**
 * Monotone piecewise-cubic Hermite interpolant (Fritsch-Carlson) through (t, value) knots. Never
 * overshoots between knots, which keeps sculpted body lines free of ripples.
 */
export class MonotoneCubicProfile {
  private readonly ts: number[];
  private readonly vs: number[];
  private readonly ms: number[];

  constructor(knots: ReadonlyArray<readonly [number, number]>) {
    const sorted = [...knots].sort((a, b) => a[0] - b[0]);
    this.ts = sorted.map((k) => k[0]);
    this.vs = sorted.map((k) => k[1]);
    const n = sorted.length;
    const d: number[] = [];
    for (let i = 0; i < n - 1; i++) d.push((this.vs[i + 1] - this.vs[i]) / (this.ts[i + 1] - this.ts[i]));
    const m: number[] = new Array(n).fill(0);
    m[0] = d[0] ?? 0;
    m[n - 1] = d[n - 2] ?? 0;
    for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
    for (let i = 0; i < n - 1; i++) {
      if (d[i] === 0) {
        m[i] = 0;
        m[i + 1] = 0;
        continue;
      }
      const a = m[i] / d[i], b = m[i + 1] / d[i];
      const h = a * a + b * b;
      if (h > 9) {
        const tau = 3 / Math.sqrt(h);
        m[i] = tau * a * d[i];
        m[i + 1] = tau * b * d[i];
      }
    }
    this.ms = m;
  }

  at(t: number): number {
    const ts = this.ts, n = ts.length;
    if (t <= ts[0]) return this.vs[0];
    if (t >= ts[n - 1]) return this.vs[n - 1];
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (ts[mid] <= t) lo = mid;
      else hi = mid;
    }
    const h = ts[hi] - ts[lo];
    const s = (t - ts[lo]) / h;
    const s2 = s * s, s3 = s2 * s;
    return (
      (2 * s3 - 3 * s2 + 1) * this.vs[lo] + (s3 - 2 * s2 + s) * h * this.ms[lo] + (-2 * s3 + 3 * s2) * this.vs[hi] + (s3 - s2) * h * this.ms[hi]
    );
  }
}

// ---------------------------------------------------------------------------------------------
// Rasterisation
// ---------------------------------------------------------------------------------------------

type LayerOperation = 'add' | 'subtract' | 'paint';

interface ModelLayer {
  operation: LayerOperation;
  shape: BoundedShape;
  material: MaterialField;
  /** For 'paint': only repaint voxels whose current material is in this set (empty = any solid). */
  onlyMaterials: ReadonlySet<number> | null;
}

export interface RasterizeOptions {
  voxelSizeM: number;
  /** A point that lies on a voxel corner of the lattice (metres). Default origin. */
  latticeAnchorM?: Vec3;
  /** Optional explicit bounds; defaults to the union of the additive layers' bounds. */
  boundsMinM?: Vec3;
  boundsMaxM?: Vec3;
  /** Crop to the tight solid bounding box (default true). */
  crop?: boolean;
}

/** A rasterised asset: dense volume plus the metre position of its voxel-grid origin corner. */
export interface PlacedVolume {
  volume: VoxelVolume;
  originM: Vec3;
}

/** Ordered implicit-solid model. Later layers override earlier ones. */
export class ImplicitVoxelModel {
  private readonly layers: ModelLayer[] = [];

  add(shape: BoundedShape, material: MaterialField): this {
    this.layers.push({ operation: 'add', shape, material, onlyMaterials: null });
    return this;
  }

  subtract(shape: BoundedShape): this {
    this.layers.push({ operation: 'subtract', shape, material: 0, onlyMaterials: null });
    return this;
  }

  /** Recolour existing solid voxels inside `shape` (optionally only those of given materials). */
  paint(shape: BoundedShape, material: MaterialField, onlyMaterials?: readonly number[]): this {
    this.layers.push({ operation: 'paint', shape, material, onlyMaterials: onlyMaterials ? new Set(onlyMaterials) : null });
    return this;
  }

  /** Evaluate the model at a point (metres). Returns the voxel byte (0 = air). */
  sample(x: number, y: number, z: number): number {
    let v = 0;
    for (const layer of this.layers) {
      const s = layer.shape;
      if (x < s.min[0] || x > s.max[0] || y < s.min[1] || y > s.max[1] || z < s.min[2] || z > s.max[2]) continue;
      if (layer.operation === 'paint' && v === 0) continue;
      if (layer.operation === 'paint' && layer.onlyMaterials && !layer.onlyMaterials.has(v)) continue;
      if (layer.operation === 'subtract' && v === 0) continue;
      if (!s.contains(x, y, z)) continue;
      if (layer.operation === 'subtract') v = 0;
      else v = typeof layer.material === 'number' ? layer.material : layer.material(x, y, z);
    }
    return v;
  }

  additiveBounds(): { min: Vec3; max: Vec3 } {
    const min: Vec3 = [Infinity, Infinity, Infinity];
    const max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const layer of this.layers) {
      if (layer.operation !== 'add') continue;
      for (let a = 0; a < 3; a++) {
        min[a] = Math.min(min[a], layer.shape.min[a]);
        max[a] = Math.max(max[a], layer.shape.max[a]);
      }
    }
    return { min, max };
  }

  rasterize(options: RasterizeOptions): PlacedVolume {
    const size = options.voxelSizeM;
    const anchor = options.latticeAnchorM ?? [0, 0, 0];
    const bounds = this.additiveBounds();
    const bMin = options.boundsMinM ?? bounds.min;
    const bMax = options.boundsMaxM ?? bounds.max;
    const i0: number[] = [], dims: number[] = [];
    for (let a = 0; a < 3; a++) {
      const lo = Math.floor((bMin[a] - anchor[a]) / size + 1e-6);
      const hi = Math.ceil((bMax[a] - anchor[a]) / size - 1e-6);
      i0.push(lo);
      dims.push(Math.max(1, hi - lo));
    }
    const originM: Vec3 = [anchor[0] + i0[0] * size, anchor[1] + i0[1] * size, anchor[2] + i0[2] * size];
    const volume = new VoxelVolume(dims[0], dims[1], dims[2], size);
    for (let k = 0; k < dims[2]; k++) {
      const z = originM[2] + (k + 0.5) * size;
      for (let j = 0; j < dims[1]; j++) {
        const y = originM[1] + (j + 0.5) * size;
        for (let i = 0; i < dims[0]; i++) {
          const x = originM[0] + (i + 0.5) * size;
          const v = this.sample(x, y, z);
          if (v !== 0) volume.data[i + dims[0] * (j + dims[1] * k)] = v;
        }
      }
    }
    return options.crop === false ? { volume, originM } : cropPlacedVolume({ volume, originM });
  }
}

/** Crop a placed volume to its tight solid bounding box (keeps metre placement exact). */
function cropPlacedVolume(placed: PlacedVolume): PlacedVolume {
  const v = placed.volume;
  let x0 = v.sx, y0 = v.sy, z0 = v.sz, x1 = -1, y1 = -1, z1 = -1;
  for (let z = 0; z < v.sz; z++)
    for (let y = 0; y < v.sy; y++)
      for (let x = 0; x < v.sx; x++) {
        if (v.data[x + v.sx * (y + v.sy * z)] === 0) continue;
        if (x < x0) x0 = x;
        if (y < y0) y0 = y;
        if (z < z0) z0 = z;
        if (x > x1) x1 = x;
        if (y > y1) y1 = y;
        if (z > z1) z1 = z;
      }
  if (x1 < 0) return placed;
  const out = new VoxelVolume(x1 - x0 + 1, y1 - y0 + 1, z1 - z0 + 1, v.voxelSizeM);
  for (let z = z0; z <= z1; z++)
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) out.data[x - x0 + out.sx * (y - y0 + out.sy * (z - z0))] = v.data[x + v.sx * (y + v.sy * z)];
  const s = v.voxelSizeM;
  return { volume: out, originM: [placed.originM[0] + x0 * s, placed.originM[1] + y0 * s, placed.originM[2] + z0 * s] };
}

/** Convert a metre point to local voxel units of a placed volume (voxel-corner coordinates). */
export function metresToLocalVoxel(placed: PlacedVolume, pointM: Vec3): Vec3 {
  const s = placed.volume.voxelSizeM;
  const r = (n: number): number => Math.round(n * 1e4) / 1e4;
  return [r((pointM[0] - placed.originM[0]) / s), r((pointM[1] - placed.originM[1]) / s), r((pointM[2] - placed.originM[2]) / s)];
}

/**
 * Copy `source` into `target` at an integer voxel offset (air in the source never overwrites).
 * Used to compose multi-part assets (the dummy rest pose) into one preview volume.
 */
export function stampVolume(target: VoxelVolume, source: VoxelVolume, offset: Vec3): void {
  for (let z = 0; z < source.sz; z++)
    for (let y = 0; y < source.sy; y++)
      for (let x = 0; x < source.sx; x++) {
        const v = source.data[x + source.sx * (y + source.sy * z)];
        if (v !== 0) target.setVoxel(x + offset[0], y + offset[1], z + offset[2], v);
      }
}
