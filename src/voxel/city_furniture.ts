/**
 * Street furniture for the San Francisco slice: street trees in sidewalk planters, cast-iron lamp
 * posts with warm lanterns, hydrants, bollards, timber utility poles (wire spans are returned for
 * the renderer, never voxelised), boulevard palms, the plaza redwood grove, promenade railing,
 * cable-car terminus bumpers and loose curbside rubble.
 */
import { VoxelMat, type Vec3 } from '../shared/v4_protocol';
import type { WireSpan } from './city_layout';
import { CityContext, lowerY, mm } from './city_grid';
import { fbm3 } from './noise';

/** Cell containing world x / z. */
const cellX = (x: number): number => Math.floor((x + 96) * 5);
const cellZ = (z: number): number => Math.floor((z + 112) * 5);

/** Sidewalk planter (0.8 m opening with a stone rim) and a broadleaf street tree. */
export function buildStreetTree(ctx: CityContext, x: number, z: number, salt: number): void {
  const { world } = ctx;
  const ci = cellX(x);
  const ck = cellZ(z);
  const g = ctx.terrain.ground(ck);
  // Planter: rim of light stone, soil-level ground cover inside.
  for (let dk = -2; dk <= 2; dk++)
    for (let di = -2; di <= 2; di++) {
      const rim = Math.abs(di) === 2 || Math.abs(dk) === 2;
      world.set(ci + di, g - 1, ck + dk, rim ? VoxelMat.TransamericaStone : VoxelMat.FoliageDeep);
    }
  const h = ctx.hash(ci, salt, ck, 201);
  const trunkTop = g + 14 + Math.floor(h * 4);
  for (let j = g - 1; j < trunkTop; j++)
    for (let di = 0; di < 2; di++) for (let dk = 0; dk < 2; dk++) world.set(ci + di - 1, j, ck + dk - 1, VoxelMat.WoodPlank);
  // Canopy: noise-perturbed ellipsoid blob, ~4 m across, olive with deep shade pockets.
  const rx = 10 + Math.floor(h * 2);
  const ry = 8;
  const cy = trunkTop + 5;
  const seed = (ctx.seed * 13 + salt * 7) | 0;
  // Branches from the trunk top into the canopy.
  for (let b = 0; b < 4; b++) {
    const ang = (b / 4) * Math.PI * 2 + h * 3;
    const ex = ci - 0.5 + Math.cos(ang) * rx * 0.6;
    const ez = ck - 0.5 + Math.sin(ang) * rx * 0.6;
    const steps = 8;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      world.set(Math.floor(ci - 0.5 + (ex - ci + 0.5) * t), Math.floor(trunkTop - 2 + 6 * t), Math.floor(ck - 0.5 + (ez - ck + 0.5) * t), VoxelMat.WoodPlank);
    }
  }
  for (let dj = -ry - 2; dj <= ry + 2; dj++)
    for (let dk = -rx - 2; dk <= rx + 2; dk++)
      for (let di = -rx - 2; di <= rx + 2; di++) {
        const nx = (di + 0.5) / rx;
        const ny = dj / ry;
        const nz = (dk + 0.5) / rx;
        const d = Math.sqrt(nx * nx + ny * ny + nz * nz);
        if (d > 1.25) continue;
        const i = ci + di;
        const j = cy + dj;
        const k = ck + dk;
        const n = fbm3(i * 0.28, j * 0.28, k * 0.28, 2, seed);
        if (d > 0.72 + 0.55 * (n - 0.35)) continue;
        if (ctx.hash(i, j, k, 203) < 0.12) continue;
        if (world.get(i, j, k) !== 0) continue;
        const shade = fbm3(i * 0.5, j * 0.5, k * 0.5, 1, seed + 5) + (dj < 0 ? 0.15 : -0.05);
        world.set(i, j, k, shade > 0.58 ? VoxelMat.FoliageDeep : VoxelMat.FoliageOlive);
      }
}

/** Cast-iron lamp post (matte gunmetal) with a warm lantern, 4.4 m tall. */
export function buildLampPost(ctx: CityContext, x: number, z: number): void {
  const { world } = ctx;
  const ci = cellX(x);
  const ck = cellZ(z);
  const g = ctx.terrain.ground(ck);
  for (let j = g; j < g + 3; j++) for (let di = 0; di < 2; di++) for (let dk = 0; dk < 2; dk++) world.set(ci + di, j, ck + dk, VoxelMat.MetalGunmetal);
  const top = g + 19;
  for (let j = g + 3; j < top; j++) world.set(ci, j, ck, VoxelMat.MetalGunmetal);
  world.set(ci, g + 9, ck, VoxelMat.MetalBrass);
  // Lantern: base plate, glass cage with gunmetal corner posts, cap and finial.
  for (let di = -1; di <= 1; di++)
    for (let dk = -1; dk <= 1; dk++) {
      world.set(ci + di, top, ck + dk, VoxelMat.MetalGunmetal);
      const corner = Math.abs(di) === 1 && Math.abs(dk) === 1;
      for (let j = top + 1; j < top + 4; j++) world.set(ci + di, j, ck + dk, corner ? VoxelMat.MetalGunmetal : VoxelMat.CybercabLightbarWarm);
      world.set(ci + di, top + 4, ck + dk, VoxelMat.MetalGunmetal);
    }
  for (const [di, dk] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) world.set(ci + di, top + 5, ck + dk, VoxelMat.MetalGunmetal);
  world.set(ci, top + 5, ck, VoxelMat.MetalGunmetal);
  world.set(ci, top + 6, ck, VoxelMat.MetalBrass);
}

export function buildHydrant(ctx: CityContext, x: number, z: number): void {
  const { world } = ctx;
  const ci = cellX(x);
  const ck = cellZ(z);
  const g = ctx.terrain.ground(ck);
  for (let j = g; j < g + 3; j++) for (let di = 0; di < 2; di++) for (let dk = 0; dk < 2; dk++) world.set(ci + di, j, ck + dk, VoxelMat.MetalGunmetal);
  world.set(ci, g + 3, ck, VoxelMat.MetalBrass);
  world.set(ci + 1, g + 3, ck + 1, VoxelMat.MetalBrass);
  world.set(ci - 1, g + 1, ck, VoxelMat.MetalBrass);
  world.set(ci + 2, g + 1, ck + 1, VoxelMat.MetalBrass);
}

export function buildBollard(ctx: CityContext, x: number, z: number): void {
  const { world } = ctx;
  const ci = cellX(x);
  const ck = cellZ(z);
  const g = ctx.terrain.ground(ck);
  for (let j = g; j < g + 4; j++) world.set(ci, j, ck, VoxelMat.MetalGunmetal);
  world.set(ci, g + 4, ck, VoxelMat.MetalBrass);
}

export interface UtilityPole {
  x: number;
  z: number;
  /** Crossarm insulator attach points (metres): -X end, +X end. */
  armEnds: [Vec3, Vec3];
  /** Pole cap attach point. */
  cap: Vec3;
}

/** Timber utility pole (~8.4 m) with a crossarm along X and gunmetal insulators. */
export function buildUtilityPole(ctx: CityContext, x: number, z: number): UtilityPole {
  const { world } = ctx;
  const ci = cellX(x);
  const ck = cellZ(z);
  const g = ctx.terrain.ground(ck);
  const top = g + 42;
  for (let j = g - 1; j < top; j++) for (let di = 0; di < 2; di++) for (let dk = 0; dk < 2; dk++) world.set(ci + di, j, ck + dk, VoxelMat.WoodPlank);
  const arm = top - 3;
  for (let di = -5; di <= 6; di++) world.set(ci + di, arm, ck, VoxelMat.WoodPlank);
  // Diagonal braces.
  for (let t = 1; t <= 3; t++) {
    world.set(ci - t, arm - 4 + t, ck, VoxelMat.WoodPlank);
    world.set(ci + 1 + t, arm - 4 + t, ck, VoxelMat.WoodPlank);
  }
  for (const di of [-5, -2, 3, 6]) world.set(ci + di, arm + 1, ck, VoxelMat.MetalGunmetal);
  world.set(ci, top, ck, VoxelMat.MetalGunmetal);
  // Transformer can on every pole for silhouette.
  for (let j = arm - 9; j < arm - 5; j++) for (let di = 2; di < 4; di++) for (let dk = 0; dk < 2; dk++) world.set(ci + di, j, ck + dk, VoxelMat.MetalGunmetal);
  const yArm = mm(lowerY(arm + 2));
  const xC = -96 + (ci + 0.5) * 0.2;
  const zC = mm(-112 + (ck + 0.5) * 0.2);
  return {
    x: mm(xC),
    z: zC,
    armEnds: [
      [mm(xC - 1.0), yArm, zC],
      [mm(xC + 1.2), yArm, zC],
    ],
    cap: [mm(xC + 0.1), mm(lowerY(top + 1)), zC],
  };
}

/** Catenary sag scaled with span length (0.4..0.8 m). */
export function wireSpan(a: Vec3, b: Vec3): WireSpan {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  return { a, b, sagM: mm(Math.min(0.8, Math.max(0.4, 0.4 + len * 0.016))) };
}

/** Canary palm for the Embarcadero median: leaning timber trunk and a crown of drooping fronds. */
export function buildPalm(ctx: CityContext, x: number, z: number, salt: number): void {
  const { world } = ctx;
  const ci = cellX(x);
  const ck = cellZ(z);
  const g = ctx.terrain.ground(ck);
  const h = ctx.hash(ci, salt, ck, 211);
  const height = 40 + Math.floor(h * 10);
  const lean = (h - 0.5) * 0.08;
  let tx = ci;
  for (let j = 0; j < height; j++) {
    tx = ci + Math.round(lean * j);
    for (let di = 0; di < 2; di++) for (let dk = 0; dk < 2; dk++) world.set(tx + di, g + j, ck + dk, j % 4 === 0 ? VoxelMat.WoodStud : VoxelMat.WoodPlank);
  }
  const top = g + height;
  for (let di = -1; di <= 2; di++) for (let dk = -1; dk <= 2; dk++) world.set(tx + di, top, ck + dk, VoxelMat.FoliageDeep);
  const fronds = 9;
  for (let f = 0; f < fronds; f++) {
    const ang = (f / fronds) * Math.PI * 2 + h * 5;
    const len = 12 + Math.floor(ctx.hash(f, salt, ck, 213) * 5);
    for (let s = 0; s < len; s++) {
      const r = s;
      const droop = Math.floor((s * s) / 22) - Math.floor(s / 3);
      const fx = tx + 0.5 + Math.cos(ang) * r;
      const fz = ck + 0.5 + Math.sin(ang) * r;
      const fy = top + 1 - droop;
      const mat = s % 3 === 0 ? VoxelMat.FoliageDeep : VoxelMat.FoliageOlive;
      world.set(Math.floor(fx), fy, Math.floor(fz), mat);
      if (s > 2 && s < len - 2) {
        // Leaflets either side of the rachis.
        const px = -Math.sin(ang);
        const pz = Math.cos(ang);
        world.set(Math.floor(fx + px), fy - 1, Math.floor(fz + pz), VoxelMat.FoliageOlive);
        world.set(Math.floor(fx - px), fy - 1, Math.floor(fz - pz), VoxelMat.FoliageOlive);
      }
    }
  }
}

/** Tall narrow coast redwood (plaza grove). */
export function buildRedwood(ctx: CityContext, x: number, z: number, salt: number): void {
  const { world } = ctx;
  const ci = cellX(x);
  const ck = cellZ(z);
  const g = ctx.terrain.ground(ck);
  const h = ctx.hash(ci, salt, ck, 221);
  const height = 60 + Math.floor(h * 25);
  for (let j = g - 1; j < g + height - 4; j++) for (let di = 0; di < 2; di++) for (let dk = 0; dk < 2; dk++) world.set(ci + di, j, ck + dk, VoxelMat.WoodPlank);
  const seed = (ctx.seed * 17 + salt) | 0;
  const crownBase = 12;
  for (let dj = crownBase; dj < height; dj++) {
    const t = (dj - crownBase) / (height - crownBase);
    const r = 1.5 + 7.5 * (1 - t) * (0.85 + 0.15 * Math.sin(dj * 0.9));
    const R = Math.ceil(r) + 1;
    for (let dk = -R; dk <= R + 1; dk++)
      for (let di = -R; di <= R + 1; di++) {
        const d = Math.hypot(di - 0.5, dk - 0.5);
        if (d > r) continue;
        const i = ci + di;
        const j = g + dj;
        const k = ck + dk;
        const n = fbm3(i * 0.35, j * 0.5, k * 0.35, 2, seed);
        if (d > r * (0.55 + 0.6 * n)) continue;
        if (world.get(i, j, k) !== 0) continue;
        world.set(i, j, k, n > 0.55 ? VoxelMat.FoliageOlive : VoxelMat.FoliageDeep);
      }
  }
}

/** Promenade railing along the seawall coping: gunmetal posts every 2 m, top and mid rails. */
export function buildPromenadeRailing(ctx: CityContext, zRail: number): void {
  const { world } = ctx;
  const ck = cellZ(zRail);
  const g = ctx.terrain.ground(ck);
  for (let i = 0; i < 960; i++) {
    if (i % 10 === 0) for (let j = g; j < g + 5; j++) world.set(i, j, ck, VoxelMat.MetalGunmetal);
    world.set(i, g + 5, ck, VoxelMat.MetalGunmetal);
    world.set(i, g + 2, ck, VoxelMat.MetalGunmetal);
  }
}

/** Gunmetal buffer stop with brass cap across one cable-car track at the plaza terminus. */
export function buildTrackBumper(ctx: CityContext, trackX: number, z: number): void {
  const { world } = ctx;
  const ci = cellX(trackX);
  const ck = cellZ(z);
  const s = ctx.terrain.street(ck);
  for (let di = -4; di <= 4; di++)
    for (let dk = 0; dk < 3; dk++)
      for (let j = s; j < s + 4; j++) {
        const face = dk === 0;
        world.set(ci + di, j, ck + dk, j === s + 3 && face ? VoxelMat.MetalBrass : VoxelMat.MetalGunmetal);
      }
}

/** Loose 1-2 voxel brick and concrete bits near the curbs. */
export function scatterRubble(ctx: CityContext, zRanges: ReadonlyArray<readonly [number, number]>, count: number): void {
  const { world } = ctx;
  let placed = 0;
  let attempt = 0;
  while (placed < count && attempt < count * 8) {
    attempt++;
    const h1 = ctx.hash(attempt, 1, 2, 231);
    const h2 = ctx.hash(attempt, 3, 4, 233);
    const h3 = ctx.hash(attempt, 5, 6, 235);
    const range = zRanges[Math.floor(h1 * zRanges.length) % zRanges.length];
    const z = range[0] + (range[1] - range[0]) * h2;
    const side = h3 < 0.5 ? -1 : 1;
    const onSidewalk = h3 > 0.25 && h3 < 0.75;
    const ax = onSidewalk ? 7.3 + h1 * 2.6 : 6.2 + h2 * 0.7;
    const i = cellX(side * ax);
    const k = cellZ(z);
    const base = onSidewalk ? ctx.terrain.ground(k) : ctx.terrain.street(k);
    if (world.get(i, base, k) !== 0) continue;
    const mat = ctx.hash(attempt, 7, 8, 237) < 0.6 ? VoxelMat.BrickRed : VoxelMat.Sidewalk;
    world.set(i, base, k, mat);
    if (ctx.hash(attempt, 9, 10, 239) < 0.35) world.set(i + 1, base, k, mat);
    placed++;
  }
}
