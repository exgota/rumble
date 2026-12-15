/**
 * Cybercab volume at 5 cm for traffic or 2.5 cm for the foreground finish.
 *
 * Canon dimensions (manufacturer rider guide, research/references/cybercab_and_sf): overall width
 * 1,754 mm, overall height 1,408 mm, ground clearance 144 mm, step-in height 414 mm. Length is
 * unverified; this model uses 4.25 m (wheelbase 2.75 m, 0.70 m tyres). The body
 * follows design patent USD1151323: low short nose, steeply raked windshield flowing into one
 * uninterrupted roof sweep, high cut-off tail, one long door per side, triangular rear quarter
 * glass, flush surfaces, pronounced wheel arches and large aero disc wheels.
 *
 * The body is a signed-region solid: smooth monotone side-profile curves along Z, a superelliptic
 * plan outline (blunt rounded nose, squarer tail), lateral crown and tumblehome in each section.
 * The solid is hollowed to a 2-voxel skin, materials are assigned from an estimated surface normal
 * plus body-line rules, and the skin is then worked in relief: door shut lines, recessed lamp
 * channels, intake slats, diffuser fins, a sill ledge and fender cameras. The 2.5 cm build adds
 * what 5 cm cells are too coarse for: black gaskets around recessed side glass, arch lips, hatch
 * shut lines, roof channels, rounded tyre shoulders and dished wheel faces.
 *
 * Local axes: +X right, +Y up, +Z forward (nose). Grid z = 0 is the rear bumper face.
 */
import { VoxelMat } from '../shared/v4_protocol';
import type { Vec3 } from '../shared/v4_protocol';
import { VoxelVolume } from './sculpt';
import { MonotoneCubicProfile, clamp01 } from './assets_geometry';

export const CYBERCAB_VOXEL_SIZE_M = 0.05;
export const CYBERCAB_LENGTH_M = 4.25;
export const CYBERCAB_WIDTH_M = 1.754;
export const CYBERCAB_HEIGHT_M = 1.408;
export const CYBERCAB_GROUND_CLEARANCE_M = 0.144;
export const CYBERCAB_WHEEL_RADIUS_M = 0.35;
/** Axle stations measured from the rear bumper face. Wheelbase 2.75 m. */
export const CYBERCAB_REAR_AXLE_Z_M = 0.72;
export const CYBERCAB_FRONT_AXLE_Z_M = 3.47;

const L = CYBERCAB_LENGTH_M;
const MID_HALF_WIDTH = 0.83;
const FLARE_HALF_WIDTH = CYBERCAB_WIDTH_M / 2;
const ARCH_RADIUS = 0.405;
const ARCH_INNER_X = 0.4;
const TYRE_INNER_X = 0.625;
/** Voxels below this edge length carry the fine detail passes. */
const FINE_VOXEL_M = 0.04;
/** Wheel face radii: aero disc, then the bright rim lip (fine build), then tyre to the wheel radius. */
const DISC_RADIUS = 0.225;
const RIM_RADIUS = 0.255;

/** Roof / hood centreline height (z from rear face, metres). */
const TOP = new MonotoneCubicProfile([
  [0.0, 0.985],
  [0.15, 1.04],
  [0.5, 1.13],
  [1.0, 1.26],
  [1.5, 1.355],
  [1.95, 1.402],
  [2.2, 1.408],
  [2.45, 1.385],
  [2.75, 1.29],
  [3.0, 1.12],
  [3.22, 0.95],
  [3.32, 0.915],
  [3.55, 0.885],
  [3.8, 0.84],
  [4.0, 0.78],
  [4.14, 0.71],
  [4.22, 0.65],
  [4.25, 0.61],
]);

/** Underside height: 144 mm clearance between the bumpers, undercut nose and diffuser tail. */
const BOTTOM = new MonotoneCubicProfile([
  [0.0, 0.42],
  [0.06, 0.32],
  [0.2, 0.21],
  [0.4, 0.15],
  [3.85, 0.15],
  [4.05, 0.19],
  [4.17, 0.26],
  [4.25, 0.36],
]);

/** Beltline (lower edge of the side glass); rises toward the tail. */
const BELT = new MonotoneCubicProfile([
  [0.0, 1.07],
  [0.6, 1.02],
  [1.2, 0.96],
  [1.8, 0.915],
  [2.4, 0.89],
  [3.0, 0.88],
  [3.32, 0.88],
]);

/** Lateral crown drop at the body edge (roof and hood curvature across the car). */
const CROWN = new MonotoneCubicProfile([
  [0.0, 0.06],
  [1.0, 0.1],
  [2.2, 0.12],
  [3.0, 0.1],
  [3.32, 0.06],
  [4.25, 0.05],
]);

const COWL_Z = 3.32;
const ROOF_GLASS_REAR_Z = 1.0;

const bump = (d: number, reach: number): number => {
  const t = d / reach;
  return t * t < 1 ? (1 - t * t) * (1 - t * t) : 0;
};

function halfWidthAt(z: number, y: number): number {
  const flare = Math.max(bump(z - CYBERCAB_FRONT_AXLE_Z_M, 0.62), bump(z - CYBERCAB_REAR_AXLE_Z_M, 0.62));
  const belt = BELT.at(z);
  const fade = y < belt - 0.12 ? 1 : clamp01(1 - (y - (belt - 0.12)) / 0.12);
  return MID_HALF_WIDTH + (FLARE_HALF_WIDTH - MID_HALF_WIDTH) * flare * fade;
}

/** Section shrink factor: convex flush body side, lower tuck under the sills, greenhouse tumblehome. */
function sectionScale(y: number, z: number): number {
  const bottom = BOTTOM.at(z);
  const top = TOP.at(z);
  const belt = BELT.at(z);
  // Convex flush body side: widest at the shoulder, tucking toward the sill and the beltline.
  const shoulder = 0.6;
  const dy = y < shoulder ? (shoulder - y) / (shoulder - 0.15) : (Math.min(y, belt) - shoulder) / Math.max(0.1, belt - shoulder);
  let s = 1 - (y < shoulder ? 0.075 : 0.035) * dy * dy;
  const tuck = 0.1;
  if (y < bottom + tuck) {
    const t = (bottom + tuck - y) / tuck;
    s *= 1 - 0.05 * t * t;
  }
  if (y > belt && top > belt) {
    const t = clamp01((y - belt) / Math.max(0.05, top - belt));
    s *= 1 - 0.3 * Math.pow(t, 1.4);
  }
  return s;
}

/** Plan outline: superelliptic blunt nose and squarer tail. */
function planInside(xe: number, z: number, w: number): boolean {
  const u = xe / w;
  if (u > 1) return false;
  const noseLen = 0.5;
  if (z > L - noseLen) {
    const v = (z - (L - noseLen)) / noseLen;
    return Math.pow(u, 3) + Math.pow(v, 3) <= 1;
  }
  const tailLen = 0.26;
  if (z < tailLen) {
    const v = (tailLen - z) / tailLen;
    return Math.pow(u, 4) + Math.pow(v, 4) <= 1;
  }
  return true;
}

function topAt(ax: number, z: number): number {
  return TOP.at(z) - CROWN.at(z) * Math.pow(Math.min(1, ax / FLARE_HALF_WIDTH), 2.4);
}

function bodyInside(x: number, y: number, z: number): boolean {
  if (z < 0 || z > L) return false;
  if (y < BOTTOM.at(z)) return false;
  const ax = Math.abs(x);
  if (y > topAt(ax, z)) return false;
  const w = halfWidthAt(z, y);
  return planInside(ax / sectionScale(y, z), z, w);
}

function archDistance(y: number, z: number): number {
  const r = CYBERCAB_WHEEL_RADIUS_M;
  const zf = Math.abs(z - CYBERCAB_FRONT_AXLE_Z_M) < Math.abs(z - CYBERCAB_REAR_AXLE_Z_M) ? CYBERCAB_FRONT_AXLE_Z_M : CYBERCAB_REAR_AXLE_Z_M;
  const dz = z - zf;
  // Arch opening = semicircle above the axle, straight sides below it.
  const dy = y > r ? y - r : 0;
  return Math.hypot(dy, dz);
}

function inArchCut(ax: number, y: number, z: number): boolean {
  return ax > ARCH_INNER_X && archDistance(y, z) < ARCH_RADIUS;
}

export interface CybercabBuild {
  volume: VoxelVolume;
  /** Bottom centre at the tyre contact plane, local voxel units. */
  pivot: Vec3;
}

export function buildCybercabVolume(voxelSize = CYBERCAB_VOXEL_SIZE_M): CybercabBuild {
  const S = voxelSize;
  const GRID_X = Math.round(CYBERCAB_WIDTH_M / S);
  const GRID_Y = Math.round(CYBERCAB_HEIGHT_M / S);
  const GRID_Z = Math.round(L / S);
  const index = (i: number, j: number, k: number) => i + GRID_X * (j + GRID_Y * k);
  const n = GRID_X * GRID_Y * GRID_Z;
  const solid = new Uint8Array(n);
  // Cell centres negate exactly, so boundary tests resolve identically on both sides.
  const cx = (i: number): number => (i + 0.5 - GRID_X / 2) * S;
  const cy = (j: number): number => (j + 0.5) * S;
  const cz = (k: number): number => (k + 0.5) * S;

  // 1. Body mask minus wheel arches.
  for (let k = 0; k < GRID_Z; k++)
    for (let j = 0; j < GRID_Y; j++)
      for (let i = 0; i < GRID_X; i++) {
        const x = cx(i), y = cy(j), z = cz(k);
        if (bodyInside(x, y, z) && !inArchCut(Math.abs(x), y, z)) solid[index(i, j, k)] = 1;
      }

  const at = (mask: Uint8Array, i: number, j: number, k: number): number =>
    i < 0 || j < 0 || k < 0 || i >= GRID_X || j >= GRID_Y || k >= GRID_Z ? 0 : mask[index(i, j, k)];

  // 2. Two-voxel skin: erode twice (6-neighbourhood); the eroded core becomes the cabin void.
  const erode = (mask: Uint8Array): Uint8Array => {
    const out = new Uint8Array(n);
    for (let k = 0; k < GRID_Z; k++)
      for (let j = 0; j < GRID_Y; j++)
        for (let i = 0; i < GRID_X; i++) {
          if (!mask[index(i, j, k)]) continue;
          if (
            at(mask, i + 1, j, k) && at(mask, i - 1, j, k) && at(mask, i, j + 1, k) && at(mask, i, j - 1, k) && at(mask, i, j, k + 1) && at(mask, i, j, k - 1)
          )
            out[index(i, j, k)] = 1;
        }
    return out;
  };
  const core = erode(erode(solid));

  const volume = new VoxelVolume(GRID_X, GRID_Y, GRID_Z, S);
  const data = volume.data;

  // 3. Material assignment on the skin from estimated outward normals and body-line rules.
  for (let k = 0; k < GRID_Z; k++)
    for (let j = 0; j < GRID_Y; j++)
      for (let i = 0; i < GRID_X; i++) {
        const id = index(i, j, k);
        if (!solid[id] || core[id]) continue;
        let nx = 0, ny = 0, nz = 0;
        for (let dk = -2; dk <= 2; dk++)
          for (let dj = -2; dj <= 2; dj++)
            for (let di = -2; di <= 2; di++) {
              if (di * di + dj * dj + dk * dk > 6) continue;
              if (!at(solid, i + di, j + dj, k + dk)) {
                nx += di;
                ny += dj;
                nz += dk;
              }
            }
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl;
        ny /= nl;
        nz /= nl;
        data[id] = classifySkin(cx(i), cy(j), cz(k), nx, ny, nz, S);
      }

  // 4. Relief on the outer skin: gaskets, recessed glass, shut lines, lamp channels and trim.
  sculptExteriorRelief(volume, solid);

  // 5. Cabin interior: floor pan, dash and two forward-facing seats (hidden until carved).
  for (let k = 0; k < GRID_Z; k++)
    for (let j = 0; j < GRID_Y; j++)
      for (let i = 0; i < GRID_X; i++) {
        const id = index(i, j, k);
        if (!core[id]) continue;
        const x = cx(i), y = cy(j), z = cz(k), ax = Math.abs(x);
        let m = 0;
        if (y < 0.3 && z > 1.0 && z < 3.35) m = VoxelMat.MetalGunmetal;
        else if (z > 2.95 && z < 3.3 && y > 0.55 && y < 0.88) m = VoxelMat.MetalGunmetal;
        else if (ax > 0.1 && ax < 0.62 && z > 1.55 && z < 2.3 && y < 0.55) m = VoxelMat.RoofSlate;
        else if (ax > 0.1 && ax < 0.62 && z > 1.45 && z < 1.65 && y < 1.12) m = VoxelMat.RoofSlate;
        if (m) data[id] = m;
      }

  // 6. Wheels: black tyres, an aero disc with six dark slots, a hub cap and the axle stub.
  const r = CYBERCAB_WHEEL_RADIUS_M;
  for (const axleZ of [CYBERCAB_REAR_AXLE_Z_M, CYBERCAB_FRONT_AXLE_Z_M])
    for (let k = 0; k < GRID_Z; k++)
      for (let j = 0; j < GRID_Y; j++)
        for (let i = 0; i < GRID_X; i++) {
          const x = cx(i), y = cy(j), z = cz(k), ax = Math.abs(x);
          const d = Math.hypot(y - r, z - axleZ);
          if (ax < ARCH_INNER_X || d > r) continue;
          const id = index(i, j, k);
          let m = 0;
          if (ax >= TYRE_INNER_X) m = wheelMaterial(ax, d, Math.atan2(y - r, z - axleZ), S);
          else if (d < 0.09) m = VoxelMat.MetalGunmetal; // hub carrier / axle stub ties the wheel to the body
          if (m) data[id] = m;
        }

  return { volume, pivot: [GRID_X / 2, 0, GRID_Z / 2] };
}

/** Tyre, rim and disc of one wheel. `depth` counts voxel columns inward from the outer face. */
function wheelMaterial(ax: number, d: number, angle: number, S: number): number {
  const r = CYBERCAB_WHEEL_RADIUS_M;
  const depth = Math.floor((FLARE_HALF_WIDTH - ax) / S);
  const hub = d < 0.075 ? (d < 0.035 ? VoxelMat.CybercabGold : VoxelMat.MetalGunmetal) : 0;
  const slot = d > 0.11 && d < 0.205 && Math.cos(6 * angle) > 0.7;
  if (S >= FINE_VOXEL_M) {
    if (d > DISC_RADIUS) return VoxelMat.DummyBlack;
    if (depth > 0) return VoxelMat.MetalGunmetal;
    return hub || (slot ? VoxelMat.MetalGunmetal : VoxelMat.CybercabGold);
  }
  if (d > RIM_RADIUS) {
    if (depth === 0 && d > r - 0.03) return 0; // rounded shoulder
    return VoxelMat.DummyBlack;
  }
  if (depth === 0) return d > DISC_RADIUS ? VoxelMat.CybercabGold : hub; // rim lip proud of a dished disc
  if (slot) return depth === 1 ? 0 : VoxelMat.MetalGunmetal;
  return depth === 1 ? VoxelMat.CybercabGold : VoxelMat.DummyBlack;
}

/**
 * Relief passes over the classified skin. `solid` is the un-hollowed body mask; air connected to the
 * grid boundary is "outside", which keeps every pass off the cabin's inner faces.
 */
function sculptExteriorRelief(volume: VoxelVolume, solid: Uint8Array): void {
  const { sx, sy, sz, data } = volume;
  const S = volume.voxelSizeM;
  const fine = S < FINE_VOXEL_M;
  const at = (i: number, j: number, k: number): number => i + sx * (j + sy * k);
  const inGrid = (i: number, j: number, k: number): boolean => i >= 0 && j >= 0 && k >= 0 && i < sx && j < sy && k < sz;
  const cx = (i: number): number => (i + 0.5 - sx / 2) * S;
  const cy = (j: number): number => (j + 0.5) * S;
  const cz = (k: number): number => (k + 0.5) * S;
  const column = (x: number): number => Math.floor((x + (sx * S) / 2) / S);
  const row = (metres: number): number => Math.floor(metres / S);
  const faces = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const;

  const outside = new Uint8Array(data.length);
  const queue: number[] = [];
  const visit = (i: number, j: number, k: number): void => {
    const id = at(i, j, k);
    if (solid[id] || outside[id]) return;
    outside[id] = 1;
    queue.push(i, j, k);
  };
  for (let k = 0; k < sz; k++)
    for (let j = 0; j < sy; j++)
      for (let i = 0; i < sx; i++) if (i === 0 || j === 0 || k === 0 || i === sx - 1 || j === sy - 1 || k === sz - 1) visit(i, j, k);
  while (queue.length) {
    const k = queue.pop()!, j = queue.pop()!, i = queue.pop()!;
    for (const [di, dj, dk] of faces) if (inGrid(i + di, j + dj, k + dk)) visit(i + di, j + dj, k + dk);
  }
  const exposed = (i: number, j: number, k: number): boolean =>
    faces.some(([di, dj, dk]) => !inGrid(i + di, j + dj, k + dk) || outside[at(i + di, j + dj, k + dk)] === 1);

  // Black gaskets: exposed glass that touches exposed paint. A 5 cm gasket breaks into dashes, so
  // the coarse build keeps glass running straight to the paint.
  if (fine) {
    const gaskets: number[] = [];
    for (let k = 0; k < sz; k++)
      for (let j = 0; j < sy; j++)
        for (let i = 0; i < sx; i++) {
          if (data[at(i, j, k)] !== VoxelMat.CybercabGlass || cy(j) < BELT.at(cz(k)) - 0.02 || !exposed(i, j, k)) continue;
          let touchesPaint = false;
          for (let dk = -1; dk <= 1; dk++)
            for (let dj = -1; dj <= 1; dj++)
              for (let di = -1; di <= 1; di++)
                if (inGrid(i + di, j + dj, k + dk) && data[at(i + di, j + dj, k + dk)] === VoxelMat.CybercabGold && exposed(i + di, j + dj, k + dk))
                  touchesPaint = true;
          if (touchesPaint) gaskets.push(at(i, j, k));
        }
    for (const id of gaskets) data[id] = VoxelMat.DummyBlack;
  }

  /** First solid voxel met when walking in from the grid face along one axis, or -1. */
  const firstAlong = (length: number, fromHigh: boolean, idAt: (t: number) => number): number => {
    for (let n = 0; n < length; n++) {
      const t = fromHigh ? length - 1 - n : n;
      if (data[idAt(t)]) return t;
    }
    return -1;
  };

  // Side glass sits one voxel behind its frame.
  for (let k = 0; fine && k < sz; k++)
    for (let j = 0; j < sy; j++)
      for (const side of [-1, 1]) {
        const i = firstAlong(sx, side > 0, (t) => at(t, j, k));
        if (i < 0 || Math.abs(cx(i)) < 0.45 || data[at(i, j, k)] !== VoxelMat.CybercabGlass || cy(j) < BELT.at(cz(k))) continue;
        const inner = at(i - side, j, k);
        if (!data[inner]) continue;
        data[at(i, j, k)] = 0;
        data[inner] = VoxelMat.CybercabGlass;
      }

  // Single long door per side: one-voxel shut lines in the outermost lateral layer.
  for (let k = 0; k < sz; k++)
    for (let j = 0; j < sy; j++) {
      if (!isDoorSeam(cy(j), cz(k), S)) continue;
      for (const side of [-1, 1]) {
        const i = firstAlong(sx, side > 0, (t) => at(t, j, k));
        if (i >= 0) data[at(i, j, k)] = 0;
      }
    }

  /** Highest solid voxel of a vertical column, or -1. */
  const topOf = (i: number, k: number): number => firstAlong(sy, true, (t) => at(i, t, k));
  // Rear hatch and front compartment shut lines, then the two roof channels of the design patent.
  // Lines are laid out on the right half and mirrored by column index.
  const mirrored = (i: number): [number, number] => [i, sx - 1 - i];
  const groove = (i: number, k: number): void => {
    const j = topOf(i, k);
    if (j > 0 && data[at(i, j - 1, k)]) data[at(i, j, k)] = 0;
  };
  if (fine) {
    for (let i = Math.floor(sx / 2); i <= column(0.55); i++)
      for (const side of mirrored(i)) {
        groove(side, row(0.96));
        groove(side, row(3.38));
      }
    for (let k = row(3.38) + 1; k <= row(3.98); k++) for (const i of mirrored(column(0.55))) groove(i, k);
    for (let k = row(0.2); k <= row(2.3); k++)
      for (const i of mirrored(column(0.3))) {
        const j = topOf(i, k);
        if (j >= 0) data[at(i, j, k)] = VoxelMat.DummyBlack;
      }
  }

  /** Sink the front (+1) or rear (-1) voxel of a column one cell, leaving a black backing. */
  const recess = (i: number, j: number, end: 1 | -1, accepts: (material: number) => boolean): void => {
    const k = firstAlong(sz, end > 0, (t) => at(i, j, t));
    if (k < 0 || (end > 0 ? cz(k) < L - 0.6 : cz(k) > 0.4)) return;
    const behind = at(i, j, k - end);
    if (!accepts(data[at(i, j, k)]) || !data[behind]) return;
    data[at(i, j, k)] = 0;
    data[behind] = VoxelMat.DummyBlack;
  };
  const acceptAll = (): boolean => true;
  for (let i = 0; i < sx; i++) {
    const x = cx(i);
    for (let j = 0; j < sy; j++) {
      const y = cy(j);
      // Deep channels above and below both full-width lamp strips.
      if ((y > 0.5 && y < 0.55) || (y > 0.6 && y < 0.65)) recess(i, j, 1, (m) => m !== VoxelMat.CybercabLightbarWarm);
      if ((y > 0.79 && y <= 0.84) || (y >= 0.93 && y < 0.96)) recess(i, j, -1, (m) => m !== VoxelMat.EmberAmber);
      // Lower intake slats and diffuser fins.
      if (y > 0.2 && y < 0.34 && Math.abs(x) < 0.55 && Math.floor(y / 0.05) % 2 === 0) recess(i, j, 1, acceptAll);
      if (y > 0.2 && y < 0.4 && Math.abs(x) < 0.66 && Math.floor((Math.abs(x) + 0.05) / 0.11) % 2 === 1) recess(i, j, -1, acceptAll);
    }
  }

  /** Add one voxel proud of the body side. */
  const protrude = (j: number, k: number, material: number): void => {
    for (const side of [-1, 1]) {
      const i = firstAlong(sx, side > 0, (t) => at(t, j, k));
      if (i >= 0 && Math.abs(cx(i)) > 0.6 && inGrid(i + side, j, k)) data[at(i + side, j, k)] = material;
    }
  };
  // Sill ledge between the arches.
  for (let k = row(CYBERCAB_REAR_AXLE_Z_M + ARCH_RADIUS + 0.06); k < row(CYBERCAB_FRONT_AXLE_Z_M - ARCH_RADIUS - 0.06); k++)
    protrude(row(0.22), k, VoxelMat.DummyBlack);
  // Fender cameras: a dark blade with a forward lens.
  for (let k = row(3.03); k <= row(3.14); k++)
    for (let j = row(0.7); j <= row(0.75); j++) protrude(j, k, k === row(3.14) ? VoxelMat.CybercabGlass : VoxelMat.DummyBlack);
}

function isDoorSeam(y: number, z: number, S: number): boolean {
  const belt = BELT.at(z);
  const front = 3.02;
  const rear = 1.47 + 0.22 * (y - 0.3);
  if (y < 0.33 || y > belt + 0.01) return false;
  if (Math.abs(z - front) < S / 2) return true;
  if (Math.abs(z - rear) < S / 2) return true;
  return y < 0.38 && z > rear && z < front;
}

function classifySkin(x: number, y: number, z: number, nx: number, ny: number, nz: number, S: number): number {
  const ax = Math.abs(x);
  const top = topAt(ax, z);
  const belt = BELT.at(z);

  // Wheel-well liners.
  if (ax <= FLARE_HALF_WIDTH - 2 * S && archDistance(y, z) < ARCH_RADIUS + 0.1 && y < 0.95) return VoxelMat.DummyBlack;

  // Black lip around each wheel arch so the tyre reads against the body colour.
  const arch = archDistance(y, z);
  if (S < FINE_VOXEL_M && ax > 0.7 && y < 0.95 && Math.abs(nx) > 0.4 && arch >= ARCH_RADIUS && arch < ARCH_RADIUS + 0.035) return VoxelMat.DummyBlack;

  // Front: full-width warm lightbar along the hood leading edge over a dark recess.
  if (z > L - 0.6 && y > 0.55 && y < 0.6 && nz > 0.12 && ny < 0.8) return VoxelMat.CybercabLightbarWarm; // wraps the corners
  if (z > L - 0.6 && nz > 0.3) {
    if (y > 0.5 && y < 0.55) return VoxelMat.CybercabGlass;
    if (y < 0.33 && ax < 0.72) return VoxelMat.MetalGunmetal;
  }

  // Rear: full-width red-amber strip in a dark recess band, gunmetal diffuser below.
  if (z < 0.35 && y > 0.84 && y < 0.93 && nz < -0.15) return VoxelMat.EmberAmber; // wraps the corners
  if (z < 0.35 && nz < -0.3) {
    if ((y > 0.79 && y <= 0.84) || (y >= 0.93 && y < 0.96)) return VoxelMat.CybercabGlass;
    if (y < 0.4) return VoxelMat.MetalGunmetal;
  }

  // Dark lower rocker between the arches.
  if (ny < 0.6 && y < 0.3 && z > CYBERCAB_REAR_AXLE_Z_M + ARCH_RADIUS - 0.02 && z < CYBERCAB_FRONT_AXLE_Z_M - ARCH_RADIUS + 0.02 && ax > 0.55)
    return VoxelMat.MetalGunmetal;

  // Greenhouse.
  if (y > belt + 0.025 && z < COWL_Z + 0.02) {
    const greenhouseHalf = halfWidthAt(z, y) * sectionScale(y, z);
    // Windshield flowing into the glass roof, framed by slim A-pillars and roof rails.
    if (y > top - 0.1 && z > ROOF_GLASS_REAR_Z && ax < greenhouseHalf - 0.1 && (ny > 0.2 || nz > 0.25)) return VoxelMat.CybercabGlass;
    // Side glass: one long door window, slanted B-pillar, triangular rear quarter glass.
    const sideFacing = Math.abs(nx) > 0.5 && ny < 0.8;
    if (sideFacing && y < top - 0.05 && z > 0.3) {
      const pillar = 1.47 + 0.22 * (y - 0.3);
      if (Math.abs(z - (pillar + 0.04)) > 0.065) return VoxelMat.CybercabGlass;
      return VoxelMat.CybercabGold;
    }
  }

  return VoxelMat.CybercabGold;
}
