/**
 * Street furniture for the San Francisco slice: branched street trees in sidewalk planters,
 * cast-iron lamp posts with warm lanterns, hydrants, bollards, timber utility poles (wire spans are
 * returned for the renderer, never voxelised), boulevard palms, the plaza redwood grove, promenade
 * railing, cable-car terminus bumpers and loose curbside rubble.
 */
import { VoxelMat, type Vec3 } from '../shared/v4_protocol';
import { CALIFORNIA, SEGMENTS, type WireSpan } from './city_layout';
import { CityContext, lowerY, mm } from './city_grid';
import { buildFineLampPost } from './fine_lamps';
import { PLANE_BARK_MATERIAL } from './materials';
import { fbm3 } from './noise';
import { GRID_X, GRID_Y, type VoxelWorld } from './world';

/** Cell containing world x / z. */
const cellX = (x: number): number => Math.floor((x + 96) * 5);
const cellZ = (z: number): number => Math.floor((z + 112) * 5);

const cellKey = (i: number, j: number, k: number): number => i + GRID_X * (j + GRID_Y * k);
const FACE_KEY_OFFSETS = [1, -1, GRID_X, -GRID_X, GRID_X * GRID_Y, -GRID_X * GRID_Y];

/** Write only the cells face-connected to `root`, so that no twig or leaf starts out floating. */
function writeConnectedCells(world: VoxelWorld, cells: ReadonlyMap<number, VoxelMat>, root: number): void {
  const pending = [root];
  const reached = new Set(pending);
  while (pending.length > 0) {
    const key = pending.pop()!;
    world.set(key % GRID_X, Math.floor(key / GRID_X) % GRID_Y, Math.floor(key / (GRID_X * GRID_Y)), cells.get(key)!);
    for (const offset of FACE_KEY_OFFSETS) {
      const next = key + offset;
      if (!cells.has(next) || reached.has(next)) continue;
      reached.add(next);
      pending.push(next);
    }
  }
}

/** Visit a face-connected run of cells from `from` to `to`: each step moves along exactly one axis. */
function traceCells(from: Vec3, to: Vec3, visit: (i: number, j: number, k: number) => void): void {
  const cell: Vec3 = [from[0], from[1], from[2]];
  const span = [Math.abs(to[0] - from[0]), Math.abs(to[1] - from[1]), Math.abs(to[2] - from[2])];
  const taken = [0, 0, 0];
  visit(cell[0], cell[1], cell[2]);
  for (let step = span[0] + span[1] + span[2]; step > 0; step--) {
    let axis = 0;
    let earliest = Infinity;
    for (let a = 0; a < 3; a++) {
      if (taken[a] >= span[a]) continue;
      const crossing = (taken[a] + 0.5) / span[a];
      if (crossing < earliest) {
        earliest = crossing;
        axis = a;
      }
    }
    taken[axis]++;
    cell[axis] += Math.sign(to[axis] - from[axis]);
    visit(cell[0], cell[1], cell[2]);
  }
}

/** One rounded leaf mass at the end of a limb; radii are in cells. */
interface LeafCrown {
  centre: Vec3;
  radius: number;
  height: number;
}

/**
 * Sidewalk planter (0.8 m opening with a stone rim) and a broadleaf street tree: a 40 cm trunk
 * forking into limbs that carry one compact rounded crown, about 3 m across and 5.5 m tall.
 * California St trees get ragged, open-edged, dappled crowns; trees on other streets get fewer,
 * smoother lobes that mesh into far fewer quads.
 */
export function buildStreetTree(ctx: CityContext, x: number, z: number, salt: number): void {
  const { world } = ctx;
  const ci = cellX(x);
  const ck = cellZ(z);
  const g = ctx.terrain.ground(ck);
  // Cut a well one course below the paving. Follow each riser on the steep blocks.
  for (let dk = -2; dk <= 2; dk++)
    for (let di = -2; di <= 2; di++) {
      const rim = Math.abs(di) === 2 || Math.abs(dk) === 2;
      const paving = ctx.terrain.ground(ck + dk) - 1;
      world.set(ci + di, paving, ck + dk, rim ? VoxelMat.TransamericaStone : VoxelMat.Air);
      if (!rim) world.set(ci + di, paving - 1, ck + dk, VoxelMat.WoodPlank);
    }
  const detailed = Math.abs(x) < CALIFORNIA.frontageM;
  const h = ctx.hash(ci, salt, ck, 201);
  const random = (index: number, feature: number): number => ctx.hash(ci + index * 31, salt, ck, feature);
  const seed = (ctx.seed * 13 + salt * 7) | 0;
  const forkJ = g + 9 + Math.floor(h * 4);

  const cells = new Map<number, VoxelMat>();
  const grow = (i: number, j: number, k: number, material: VoxelMat): void => {
    if (world.get(i, j, k) === 0) cells.set(cellKey(i, j, k), material);
  };
  for (let j = g - 1; j <= forkJ; j++)
    for (let di = -1; di <= 0; di++) for (let dk = -1; dk <= 0; dk++) cells.set(cellKey(ci + di, j, ck + dk), PLANE_BARK_MATERIAL);
  // Root flare.
  const turn = h < 0.5 ? 1 : 0;
  grow(ci - 2, g, ck - turn, PLANE_BARK_MATERIAL);
  grow(ci + 1, g, ck + turn - 1, PLANE_BARK_MATERIAL);
  grow(ci - turn, g, ck + 1, PLANE_BARK_MATERIAL);

  // A central mass with overlapping lobes and a crest: one rounded silhouette with a broken edge,
  // held clear of the facades and high enough to walk under.
  const heart: Vec3 = [ci - Math.round(random(0, 207)), forkJ + (detailed ? 11 : 9), ck - Math.round(random(0, 208))];
  const crowns: LeafCrown[] = [
    { centre: heart, radius: 5.4, height: 5 },
    { centre: [heart[0] + turn, heart[1] + 4, heart[2]], radius: 3.2, height: 2.8 },
  ];
  const lobeCount = detailed ? 7 : 3;
  for (let n = 0; n < lobeCount; n++) {
    const angle = h * Math.PI * 2 + (n / lobeCount) * Math.PI * 2 + (random(n, 202) - 0.5) * 0.5;
    const reach = detailed ? 3.2 + 2.45 * random(n, 204) : 3.6 + random(n, 204);
    const radius = (detailed ? 2.8 : 3.4) + random(n, 205) * 0.6;
    crowns.push({
      centre: [
        Math.round(heart[0] + Math.cos(angle) * reach),
        heart[1] + (detailed ? -3 + Math.floor(random(n, 206) * 8) : (n % 2) * 3 - 2),
        Math.round(heart[2] + Math.sin(angle) * reach),
      ],
      radius,
      height: radius * (detailed ? 1.15 : 0.85),
    });
  }
  // Limbs leave the trunk at staggered heights and end inside their crowns.
  crowns.forEach(({ centre }, n) => {
    const from: Vec3 = [centre[0] < ci ? ci - 1 : ci, forkJ - (n % 3), centre[2] < ck ? ck - 1 : ck];
    const elbow: Vec3 = [Math.round((from[0] + centre[0]) / 2), forkJ + 4 + (n % 3), Math.round((from[2] + centre[2]) / 2)];
    const branch = (i: number, j: number, k: number) => grow(i, j, k, PLANE_BARK_MATERIAL);
    if (n < 4) traceCells(from, elbow, branch);
    else traceCells(heart, elbow, branch);
    traceCells(elbow, centre, branch);
  });
  for (const { centre, radius, height } of crowns) {
    const across = Math.ceil(radius * 1.6);
    const up = Math.ceil(height * 1.6);
    for (let dj = -up; dj <= up; dj++)
      for (let dk = -across; dk <= across; dk++)
        for (let di = -across; di <= across; di++) {
          const d = Math.hypot(di / radius, dj / height, dk / radius);
          if (d > 1.6) continue;
          const i = centre[0] + di;
          const j = centre[1] + dj;
          const k = centre[2] + dk;
          const edge = detailed
            ? 1 + (fbm3(i * 0.42, j * 0.42, k * 0.42, 2, seed) - 0.5) * 1.2
            : 1 + (fbm3(i * 0.2, j * 0.2, k * 0.2, 1, seed) - 0.5) * 0.4;
          if (d > edge) continue;
          if (detailed && d > edge - 0.3 && ctx.hash(i, j, k, 203) < 0.16) continue;
          if (cells.has(cellKey(i, j, k))) continue;
          // Lit tops and shaded undersides, broken into clumps on California St.
          const dapple = detailed ? (fbm3(i * 0.33, j * 0.33, k * 0.33, 1, seed + 5) - 0.5) * 2.6 : 0;
          grow(i, j, k, dj / height + dapple > -0.35 ? VoxelMat.FoliageOlive : VoxelMat.FoliageDeep);
        }
  }
  writeConnectedCells(world, cells, cellKey(ci - 1, g - 1, ck - 1));
}

/** |x| of the lamp line along both California St curbs. */
const CALIFORNIA_LAMP_LINE_M = CALIFORNIA.roadHalfWidthM + 0.6;

/**
 * Cast-iron lamp post. The California St posts on the two upper blocks, seen close, are fine 4 cm
 * details (`fine_lamps.ts`). The rest are 20 cm voxels, 5.2 m: stepped plinth, collared shaft with a
 * ladder rest, and a lantern that widens from its neck into a glass body under an overhanging cap.
 */
export function buildLampPost(ctx: CityContext, x: number, z: number): void {
  if (z >= SEGMENTS.blockB[0] && Math.abs(Math.abs(x) - CALIFORNIA_LAMP_LINE_M) < 0.05) {
    buildFineLampPost(ctx, x, z);
    return;
  }
  const { world } = ctx;
  const ci = cellX(x);
  const ck = cellZ(z);
  const g = ctx.terrain.ground(ck);
  /** 3 x 3 layer around the shaft; `corners: false` leaves a rounded plus shape. */
  const layer = (j: number, material: VoxelMat, corners: boolean): void => {
    for (let di = -1; di <= 1; di++)
      for (let dk = -1; dk <= 1; dk++) if (corners || di === 0 || dk === 0) world.set(ci + di, j, ck + dk, material);
  };
  const top = g + 19;
  // Plinth, footed one cell down wherever the hill falls away beneath it.
  for (let di = -1; di <= 1; di++)
    for (let dk = -1; dk <= 1; dk++) if (world.get(ci + di, g - 1, ck + dk) === 0) world.set(ci + di, g - 1, ck + dk, VoxelMat.MetalGunmetal);
  layer(g, VoxelMat.MetalGunmetal, true);
  layer(g + 1, VoxelMat.MetalGunmetal, false);
  layer(g + 2, VoxelMat.MetalGunmetal, false);
  for (let j = g + 3; j <= top; j++) world.set(ci, j, ck, VoxelMat.MetalGunmetal);
  layer(g + 4, VoxelMat.MetalGunmetal, false);
  world.set(ci, g + 9, ck, VoxelMat.MetalBrass);
  world.set(ci - 1, top - 2, ck, VoxelMat.MetalGunmetal);
  world.set(ci + 1, top - 2, ck, VoxelMat.MetalGunmetal);
  layer(top + 1, VoxelMat.GlassWarmLit, false);
  layer(top + 2, VoxelMat.CybercabLightbarWarm, false);
  layer(top + 3, VoxelMat.GlassWarmLit, false);
  layer(top + 4, VoxelMat.MetalGunmetal, true);
  layer(top + 5, VoxelMat.MetalGunmetal, false);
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

/** Timber utility pole (~8.4 m) with two crossarms along X, gunmetal insulators and, on some, a transformer. */
export function buildUtilityPole(ctx: CityContext, x: number, z: number): UtilityPole {
  const { world } = ctx;
  const ci = cellX(x);
  const ck = cellZ(z);
  const g = ctx.terrain.ground(ck);
  const top = g + 42;
  for (let j = g - 1; j < top; j++) for (let di = 0; di < 2; di++) for (let dk = 0; dk < 2; dk++) world.set(ci + di, j, ck + dk, VoxelMat.WoodPlank);
  // Reflective band above head height.
  for (let di = 0; di < 2; di++) for (let dk = 0; dk < 2; dk++) world.set(ci + di, g + 9, ck + dk, VoxelMat.MetalBrass);
  const arm = top - 3;
  const lowerArm = arm - 5;
  for (let di = -5; di <= 6; di++) world.set(ci + di, arm, ck, VoxelMat.WoodPlank);
  for (let di = -3; di <= 4; di++) world.set(ci + di, lowerArm, ck, VoxelMat.WoodPlank);
  // Stepped braces: every cell shares a face with the pole, the arm or the previous step.
  for (const [offset, row] of [[1, arm - 2], [2, arm - 2], [2, arm - 1], [3, arm - 1], [1, lowerArm - 1]]) {
    world.set(ci - offset, row, ck, VoxelMat.WoodPlank);
    world.set(ci + 1 + offset, row, ck, VoxelMat.WoodPlank);
  }
  for (const di of [-5, -2, 3, 6]) world.set(ci + di, arm + 1, ck, VoxelMat.MetalGunmetal);
  for (const di of [-3, 4]) world.set(ci + di, lowerArm + 1, ck, VoxelMat.MetalGunmetal);
  world.set(ci, top, ck, VoxelMat.MetalGunmetal);
  // Rounded transformer can, bracketed to the pole, with a single bushing on its lid.
  if (ctx.hash(ci, 0, ck, 229) < 0.55) {
    for (let j = arm - 13; j < arm - 9; j++) {
      for (let di = 2; di <= 4; di++) world.set(ci + di, j, ck, VoxelMat.MetalGunmetal);
      world.set(ci + 3, j, ck - 1, VoxelMat.MetalGunmetal);
      world.set(ci + 3, j, ck + 1, VoxelMat.MetalGunmetal);
    }
    world.set(ci + 3, arm - 9, ck, VoxelMat.MetalGunmetal);
  }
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
    let previous: Vec3 = [tx, top, ck];
    for (let s = 0; s < len; s++) {
      const r = s;
      const droop = Math.floor((s * s) / 22) - Math.floor(s / 3);
      const fx = tx + 0.5 + Math.cos(ang) * r;
      const fz = ck + 0.5 + Math.sin(ang) * r;
      const fy = top + 1 - droop;
      const mat = s % 3 === 0 ? VoxelMat.FoliageDeep : VoxelMat.FoliageOlive;
      const joint: Vec3 = [Math.floor(fx), fy, Math.floor(fz)];
      traceCells(previous, joint, (i, j, k) => world.set(i, j, k, mat));
      previous = joint;
      if (s > 2 && s < len - 2) {
        // Leaflets either side of the rachis.
        const px = -Math.sin(ang);
        const pz = Math.cos(ang);
        for (const side of [-1, 1]) {
          const tip: Vec3 = [Math.floor(fx + side * px), fy - 1, Math.floor(fz + side * pz)];
          traceCells(joint, tip, (i, j, k) => world.set(i, j, k, VoxelMat.FoliageOlive));
        }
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
  const cells = new Map<number, VoxelMat>();
  for (let j = g - 1; j < g + height - 4; j++) for (let di = 0; di < 2; di++) for (let dk = 0; dk < 2; dk++) {
    cells.set(cellKey(ci + di, j, ck + dk), VoxelMat.WoodPlank);
  }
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
        if (world.get(i, j, k) !== 0 || cells.has(cellKey(i, j, k))) continue;
        cells.set(cellKey(i, j, k), n > 0.55 ? VoxelMat.FoliageOlive : VoxelMat.FoliageDeep);
      }
  }
  writeConnectedCells(world, cells, cellKey(ci, g - 1, ck));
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
    const ax = CALIFORNIA.roadHalfWidthM + (onSidewalk ? 0.3 + h1 * 2.6 : h2 * 0.7 - 0.8);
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
