/**
 * Shared voxel sculpting toolkit used by the SF city generator (on the sparse `VoxelWorld`) and the
 * hero asset builders (on dense local `VoxelVolume`s). All coordinates are integer voxel cells;
 * boxes are inclusive-min / exclusive-max.
 */
import type { DynamicVoxelIslandDesc, Quat, Vec3 } from '../shared/v4_protocol';
import { VOXEL_MATERIAL_MASK, materialSpec } from './materials';

export interface VoxelSink {
  getVoxel(x: number, y: number, z: number): number;
  setVoxel(x: number, y: number, z: number, value: number): void;
}

export type VoxelValue = number | ((x: number, y: number, z: number) => number);

const resolve = (value: VoxelValue, x: number, y: number, z: number): number =>
  typeof value === 'number' ? value : value(x, y, z);

/** Dense local voxel grid (entities, viewmodels, detached islands). Index = x + sx * (y + sy * z). */
export class VoxelVolume implements VoxelSink {
  readonly data: Uint8Array;
  constructor(
    readonly sx: number,
    readonly sy: number,
    readonly sz: number,
    readonly voxelSizeM: number,
  ) {
    this.data = new Uint8Array(sx * sy * sz);
  }

  inside(x: number, y: number, z: number): boolean {
    return x >= 0 && y >= 0 && z >= 0 && x < this.sx && y < this.sy && z < this.sz;
  }

  getVoxel(x: number, y: number, z: number): number {
    return this.inside(x, y, z) ? this.data[x + this.sx * (y + this.sy * z)] : 0;
  }

  setVoxel(x: number, y: number, z: number, value: number): void {
    if (this.inside(x, y, z)) this.data[x + this.sx * (y + this.sy * z)] = value;
  }

  get solidCount(): number {
    let n = 0;
    for (let i = 0; i < this.data.length; i++) if (this.data[i] !== 0) n++;
    return n;
  }

  /** Mirror the +X half onto the -X half (for bilaterally symmetric hero props). */
  mirrorX(): void {
    for (let z = 0; z < this.sz; z++)
      for (let y = 0; y < this.sy; y++)
        for (let x = 0; x < this.sx >> 1; x++) {
          const src = this.getVoxel(this.sx - 1 - x, y, z);
          if (src !== 0) this.setVoxel(x, y, z, src);
        }
  }

  massKg(): number {
    const cell = this.voxelSizeM ** 3;
    let kg = 0;
    for (let i = 0; i < this.data.length; i++) if (this.data[i] !== 0) kg += materialSpec(this.data[i]).density * cell;
    return kg;
  }

  toIslandDesc(
    islandId: number,
    position: Vec3,
    rotation: Quat = [0, 0, 0, 1],
    kind?: DynamicVoxelIslandDesc['kind'],
  ): DynamicVoxelIslandDesc {
    const voxels = new Uint8Array(this.data.length);
    for (let i = 0; i < voxels.length; i++) voxels[i] = this.data[i] & VOXEL_MATERIAL_MASK;
    return {
      islandId,
      voxelSizeM: this.voxelSizeM,
      dims: [this.sx, this.sy, this.sz],
      voxels,
      position,
      rotation,
      massKg: this.massKg(),
      kind,
    };
  }

  static fromIslandDesc(desc: DynamicVoxelIslandDesc): VoxelVolume {
    const v = new VoxelVolume(desc.dims[0], desc.dims[1], desc.dims[2], desc.voxelSizeM);
    v.data.set(desc.voxels);
    return v;
  }
}

/** Fluent sculpting helpers over any sink. */
export class Sculptor {
  constructor(readonly sink: VoxelSink) {}

  set(x: number, y: number, z: number, value: VoxelValue): this {
    this.sink.setVoxel(x, y, z, resolve(value, x, y, z));
    return this;
  }

  get(x: number, y: number, z: number): number {
    return this.sink.getVoxel(x, y, z);
  }

  /** Solid box [x0, x1) x [y0, y1) x [z0, z1). Bounds may be given in any order. */
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, value: VoxelValue): this {
    const ax = Math.min(x0, x1), bx = Math.max(x0, x1);
    const ay = Math.min(y0, y1), by = Math.max(y0, y1);
    const az = Math.min(z0, z1), bz = Math.max(z0, z1);
    for (let z = az; z < bz; z++)
      for (let y = ay; y < by; y++)
        for (let x = ax; x < bx; x++) this.sink.setVoxel(x, y, z, resolve(value, x, y, z));
    return this;
  }

  /** Box shell of the given wall thickness (interior left untouched). */
  shell(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, thickness: number, value: VoxelValue): this {
    for (let z = z0; z < z1; z++)
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const edge =
            x < x0 + thickness || x >= x1 - thickness || y < y0 + thickness || y >= y1 - thickness || z < z0 + thickness || z >= z1 - thickness;
          if (edge) this.sink.setVoxel(x, y, z, resolve(value, x, y, z));
        }
    return this;
  }

  /** Replace only cells currently matching `predicate`. */
  paintBox(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    predicate: (current: number, x: number, y: number, z: number) => boolean,
    value: VoxelValue,
  ): this {
    for (let z = Math.min(z0, z1); z < Math.max(z0, z1); z++)
      for (let y = Math.min(y0, y1); y < Math.max(y0, y1); y++)
        for (let x = Math.min(x0, x1); x < Math.max(x0, x1); x++) {
          const current = this.sink.getVoxel(x, y, z);
          if (predicate(current, x, y, z)) this.sink.setVoxel(x, y, z, resolve(value, x, y, z));
        }
    return this;
  }

  /** Clear a box to air. */
  clear(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): this {
    return this.box(x0, y0, z0, x1, y1, z1, 0);
  }

  /** Ellipsoid centred at (cx, cy, cz) (cell-centre space, fractional allowed). */
  ellipsoid(cx: number, cy: number, cz: number, rx: number, ry: number, rz: number, value: VoxelValue, onlyEmpty = false): this {
    for (let z = Math.floor(cz - rz); z <= Math.ceil(cz + rz); z++)
      for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++)
        for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
          const dx = (x + 0.5 - cx) / rx;
          const dy = (y + 0.5 - cy) / ry;
          const dz = (z + 0.5 - cz) / rz;
          if (dx * dx + dy * dy + dz * dz <= 1) {
            if (onlyEmpty && this.sink.getVoxel(x, y, z) !== 0) continue;
            this.sink.setVoxel(x, y, z, resolve(value, x, y, z));
          }
        }
    return this;
  }

  /**
   * Cylinder along an axis ('x' | 'y' | 'z'). (c0, c1) are the centre coordinates on the two
   * perpendicular axes in cyclic order (x: y,z; y: z,x; z: x,y); [from, to) spans the axis.
   */
  cylinder(axis: 'x' | 'y' | 'z', c0: number, c1: number, radius: number, from: number, to: number, value: VoxelValue, innerRadius = 0): this {
    const r2 = radius * radius;
    const ir2 = innerRadius * innerRadius;
    for (let a = Math.min(from, to); a < Math.max(from, to); a++)
      for (let p = Math.floor(c0 - radius); p <= Math.ceil(c0 + radius); p++)
        for (let q = Math.floor(c1 - radius); q <= Math.ceil(c1 + radius); q++) {
          const dp = p + 0.5 - c0;
          const dq = q + 0.5 - c1;
          const d2 = dp * dp + dq * dq;
          if (d2 > r2 || d2 < ir2) continue;
          if (axis === 'x') this.sink.setVoxel(a, p, q, resolve(value, a, p, q));
          else if (axis === 'y') this.sink.setVoxel(q, a, p, resolve(value, q, a, p));
          else this.sink.setVoxel(p, q, a, resolve(value, p, q, a));
        }
    return this;
  }

  /** Thick 3D line (capsule) between two cell-space points. */
  line(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, radius: number, value: VoxelValue): this {
    const minX = Math.floor(Math.min(x0, x1) - radius), maxX = Math.ceil(Math.max(x0, x1) + radius);
    const minY = Math.floor(Math.min(y0, y1) - radius), maxY = Math.ceil(Math.max(y0, y1) + radius);
    const minZ = Math.floor(Math.min(z0, z1) - radius), maxZ = Math.ceil(Math.max(z0, z1) + radius);
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
    const len2 = dx * dx + dy * dy + dz * dz || 1;
    const r2 = radius * radius;
    for (let z = minZ; z <= maxZ; z++)
      for (let y = minY; y <= maxY; y++)
        for (let x = minX; x <= maxX; x++) {
          const px = x + 0.5 - x0, py = y + 0.5 - y0, pz = z + 0.5 - z0;
          const t = Math.max(0, Math.min(1, (px * dx + py * dy + pz * dz) / len2));
          const ex = px - dx * t, ey = py - dy * t, ez = pz - dz * t;
          if (ex * ex + ey * ey + ez * ez <= r2) this.sink.setVoxel(x, y, z, resolve(value, x, y, z));
        }
    return this;
  }

  /** Generic predicate fill over a box: sets `value` wherever `inside(x, y, z)` is true. */
  fill(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    inside: (x: number, y: number, z: number) => boolean,
    value: VoxelValue,
  ): this {
    for (let z = Math.min(z0, z1); z < Math.max(z0, z1); z++)
      for (let y = Math.min(y0, y1); y < Math.max(y0, y1); y++)
        for (let x = Math.min(x0, x1); x < Math.max(x0, x1); x++)
          if (inside(x, y, z)) this.sink.setVoxel(x, y, z, resolve(value, x, y, z));
    return this;
  }
}
