/**
 * Multi-block San Francisco micro-voxel city generator (Rumble v4).
 *
 * Tight hill canyon -> flanking alleys -> wide waterfront boulevard:
 *   Upper California St Blocks A (z 44..80) and B (z -12..32) at 18% with flat cross streets,
 *   shoulder-to-shoulder Painted Ladies on both sides, back alleys, second and third Victorian rows
 *   on parallel streets, Edwardian flats on the outer rows; Block C Financial District commercial
 *   (8%); Transamerica Plaza with the pyramid, redwood grove, plaza hall and the reserved hero
 *   showcase; the Embarcadero boulevard, promenade and seawall (bay water is analytic, z < -100).
 *
 * Deterministic for a given seed (mulberry32 / hash3 only).
 *
 * Pose conventions in `layout.placements`:
 *   position = bottom-centre contact point on the voxel surface (metres).
 *   yawRad about +Y, 0 = facing +Z (uphill), PI = facing -Z (downhill).
 *   pitchRad: POSITIVE = NOSE UP. Facing +Z on an 18% block: +atan(0.18); facing -Z: -atan(0.18).
 *   (A rotation about the vehicle's local +X axis by the right-hand rule tilts a +Z nose DOWN, so
 *   build the quaternion with angle -pitchRad about local +X.)
 */
import { VoxelMat, type Vec3 } from '../shared/v4_protocol';
import { primeArchitecturalDetails } from './architectural_detail';
import {
  CALIFORNIA,
  PARCELS,
  SEGMENTS,
  californiaStreetSurfaceY,
  type CameraAnchor,
  type GroundPose,
  type SanFranciscoCityLayout,
  type WireSpan,
} from './city_layout';
import { buildMasonryBuilding, type MasonryBuildingSpec } from './city_blocks';
import { CityContext, mm } from './city_grid';
import { RAIL_TERMINUS_Z, buildGround } from './city_ground';
import {
  buildBollard,
  buildHydrant,
  buildLampPost,
  buildPalm,
  buildPromenadeRailing,
  buildRedwood,
  buildStreetTree,
  buildTrackBumper,
  buildUtilityPole,
  scatterRubble,
  wireSpan,
  type UtilityPole,
} from './city_furniture';
import { buildTransamericaPyramid } from './city_transamerica';
import { buildVictorianHouse, type ExposedSide, type VictorianStyle } from './city_victorian';
import { buildFineFacades } from './fine_facades';
import { mulberry32 } from './noise';
import { VoxelWorld } from './world';

export const TRANSAMERICA_CENTER = { x: -24, z: -68 } as const;
export const HERO_SHOWCASE_CENTER_XZ = { x: 18, z: -69 } as const;
export const HERO_SHOWCASE_HALF_EXTENTS: [number, number] = [10, 6];

const PASTELS: readonly VoxelMat[] = [
  VoxelMat.PlasterMint,
  VoxelMat.PlasterTerracotta,
  VoxelMat.PlasterOchre,
  VoxelMat.PlasterCream,
  VoxelMat.PlasterSlate,
  VoxelMat.PlasterCoral,
];

interface LotSlot {
  zMin: number;
  zMax: number;
  exposed: ExposedSide;
}

/** Lot subdivision of the two hill blocks (downhill to uphill). */
const HILL_LOTS: readonly LotSlot[] = [
  // Block B: corner (10.6 m), three 7.6 m lots, corner (10.6 m).
  { zMin: -12, zMax: -1.4, exposed: 'low' },
  { zMin: -1.4, zMax: 6.2, exposed: 'none' },
  { zMin: 6.2, zMax: 13.8, exposed: 'none' },
  { zMin: 13.8, zMax: 21.4, exposed: 'none' },
  { zMin: 21.4, zMax: 32, exposed: 'high' },
  // Block A: corner (10.6 m), three 7.6 m lots, a narrow infill at the world edge.
  { zMin: 44, zMax: 54.6, exposed: 'low' },
  { zMin: 54.6, zMax: 62.2, exposed: 'none' },
  { zMin: 62.2, zMax: 69.8, exposed: 'none' },
  { zMin: 69.8, zMax: 77.4, exposed: 'none' },
  { zMin: 77.4, zMax: 80, exposed: 'none' },
];

interface VictorianRow {
  street: 'california' | 'parallel';
  /** |x| of the frontage line. */
  frontAbsX: number;
  /** +1: lot extends away from x = 0; -1: toward x = 0. */
  outward: 1 | -1;
  detail: 'full' | 'reduced';
  turretChance: number;
}

const VICTORIAN_ROWS: readonly VictorianRow[] = [
  { street: 'california', frontAbsX: CALIFORNIA.frontageM, outward: 1, detail: 'full', turretChance: 1 },
  { street: 'parallel', frontAbsX: PARCELS.innerFront, outward: -1, detail: 'reduced', turretChance: 0.5 },
  { street: 'parallel', frontAbsX: PARCELS.outerFront, outward: 1, detail: 'reduced', turretChance: 0.5 },
];

export function buildSanFranciscoVoxelWorld(seed: number): { world: VoxelWorld; layout: SanFranciscoCityLayout } {
  const t0 = performance.now();
  const world = new VoxelWorld();
  const ctx = new CityContext(world, seed);
  const rng = mulberry32((seed ^ 0x5f3759df) >>> 0);

  buildGround(ctx);
  buildVictorianRows(ctx, rng);
  buildCommercialBlocks(ctx, rng);
  buildFlats(ctx, rng);
  buildDowntownTowers(ctx, rng);
  const transamerica = buildTransamericaPyramid(ctx, TRANSAMERICA_CENTER.x, TRANSAMERICA_CENTER.z);
  buildPlazaHall(ctx);
  const overheadWires = buildStreetFurniture(ctx);

  const terrain = ctx.terrain;
  const showcaseY = mm(terrain.groundY(HERO_SHOWCASE_CENTER_XZ.z));
  const heroCenter: Vec3 = [HERO_SHOWCASE_CENTER_XZ.x, showcaseY, HERO_SHOWCASE_CENTER_XZ.z];
  const establishingY = californiaStreetSurfaceY(74) + 1.7;
  const cameraAnchors: SanFranciscoCityLayout['cameraAnchors'] = {
    upperCaliforniaEstablishing: anchor([1.6, establishingY, 74], [-19, establishingY - 5, -40], 66),
    plazaWaterfrontWide: anchor([34, 24, -110], [-14, 34, -66], 64),
    heroShowcase: anchor([heroCenter[0] + 9, heroCenter[1] + 3.2, heroCenter[2] + 11], [heroCenter[0], heroCenter[1] + 1, heroCenter[2]], 50),
  };

  const layout: SanFranciscoCityLayout = {
    seed,
    buildMs: Math.round(performance.now() - t0),
    solidVoxelCount: world.solidVoxelCount,
    chunkCount: world.allocatedChunkCount,
    houses: ctx.houses,
    transamerica,
    placements: buildPlacements(ctx),
    overheadWires,
    cameraAnchors,
    heroShowcaseArea: { center: heroCenter, halfExtents: [...HERO_SHOWCASE_HALF_EXTENTS] as [number, number] },
  };
  // Fine fronts replace their 20 cm ones, so the counts are taken again.
  world.architecturalDetails.push(...buildFineFacades(world, layout));
  layout.solidVoxelCount = world.solidVoxelCount;
  layout.chunkCount = world.allocatedChunkCount;
  primeArchitecturalDetails(world);
  // Every generated chunk stays in world.dirtyChunks so the first mesh/occupancy pass sees it.
  return { world, layout };
}

const anchor = (position: Vec3, target: Vec3, fovDeg: number): CameraAnchor => ({
  position: position.map(mm) as Vec3,
  target: target.map(mm) as Vec3,
  fovDeg,
});

// ---------------------------------------------------------------------------------- Victorians

function pickDifferent(rng: () => number, options: readonly VoxelMat[], avoid: ReadonlyArray<VoxelMat | undefined>): VoxelMat {
  for (let attempt = 0; attempt < 16; attempt++) {
    const m = options[Math.floor(rng() * options.length) % options.length];
    if (!avoid.includes(m)) return m;
  }
  return options.find((m) => !avoid.includes(m)) ?? options[0];
}

function pickStyle(rng: () => number, previous: VictorianStyle | undefined, queenAnneShare: number): VictorianStyle {
  for (let attempt = 0; attempt < 8; attempt++) {
    const r = rng();
    const style: VictorianStyle = r < queenAnneShare ? 'queen_anne' : r < queenAnneShare + (1 - queenAnneShare) * 0.6 ? 'italianate' : 'stick_eastlake';
    if (style !== previous) return style;
  }
  return 'italianate';
}

function buildVictorianRows(ctx: CityContext, rng: () => number): void {
  const firstUpper = HILL_LOTS.findIndex((lot) => lot.zMin === SEGMENTS.blockA[0]);
  for (const row of VICTORIAN_ROWS) {
    for (const side of [-1, 1] as const) {
      let previousPlaster: VoxelMat | undefined;
      let previousStyle: VictorianStyle | undefined;
      for (const lot of HILL_LOTS) {
        const corner = lot.exposed !== 'none';
        const turret = corner && rng() < row.turretChance;
        const style: VictorianStyle = turret ? 'corner_tower' : corner ? 'italianate' : pickStyle(rng, previousStyle, row.street === 'california' ? 0.45 : 0.3);
        const plaster = pickDifferent(rng, PASTELS, [previousPlaster]);
        const accent = pickDifferent(rng, PASTELS, [plaster, previousPlaster]);
        const trim = plaster !== VoxelMat.PlasterCream && rng() < 0.3 ? VoxelMat.PlasterCream : VoxelMat.WoodTrim;
        const upper = row.street === 'california' && lot.zMin >= SEGMENTS.blockA[0];
        const frontage = side < 0
          ? [VoxelMat.PlasterCream, VoxelMat.PlasterOchre, VoxelMat.BrickWarm, VoxelMat.PlasterTerracotta, VoxelMat.PlasterCream]
          : [VoxelMat.PlasterTerracotta, VoxelMat.PlasterMint, VoxelMat.PlasterMint, VoxelMat.PlasterMint, VoxelMat.PlasterOchre];
        const color = upper ? frontage[HILL_LOTS.indexOf(lot) - firstUpper] : plaster;
        const house = buildVictorianHouse(ctx, {
          style: upper ? 'italianate' : style,
          street: row.street,
          frontX: side * row.frontAbsX,
          dir: (side * row.outward) as 1 | -1,
          zMin: lot.zMin,
          zMax: lot.zMax,
          depthM: CALIFORNIA.lotDepthM,
          exposed: lot.exposed,
          plaster: color,
          accent: !upper ? accent : color === VoxelMat.PlasterCream ? VoxelMat.PlasterOchre : color,
          trim: upper ? VoxelMat.WoodTrim : trim,
          garage: !turret && rng() < 0.4 && !upper,
          detail: row.detail,
          turret: turret && !upper,
        });
        ctx.houses.push(house);
        previousPlaster = plaster;
        previousStyle = style;
      }
    }
  }
}

// ---------------------------------------------------------------------------------- masonry

const BRICK_FACADES: ReadonlyArray<[VoxelMat, VoxelMat, VoxelMat]> = [
  [VoxelMat.BrickRed, VoxelMat.BrickWarm, VoxelMat.PlasterCream],
  [VoxelMat.BrickWarm, VoxelMat.BrickRed, VoxelMat.PlasterCream],
  [VoxelMat.PlasterCream, VoxelMat.TransamericaStone, VoxelMat.WoodTrim],
  [VoxelMat.PlasterOchre, VoxelMat.PlasterOchre, VoxelMat.PlasterCream],
];
const AWNINGS: readonly VoxelMat[] = [VoxelMat.PlasterTerracotta, VoxelMat.PlasterSlate, VoxelMat.PlasterMint, VoxelMat.BrickRed];

function masonryDefaults(): Omit<MasonryBuildingSpec, 'style' | 'street' | 'frontX' | 'dir' | 'zMin' | 'zMax' | 'depthM' | 'storeys' | 'facade' | 'facadeAlt' | 'trim'> {
  return {
    groundStoreyCells: 22,
    upperStoreyCells: 19,
    glass: VoxelMat.GlassDark,
    litFraction: 0.35,
    storefront: false,
    cornice: 'heavy',
    allSides: false,
    exposedLow: false,
    exposedHigh: false,
    windowW: 5,
    pitch: 9,
    ribbon: false,
    slabEvery: 1,
    stackedBays: false,
    crown: false,
  };
}

function buildCommercialBlocks(ctx: CityContext, rng: () => number): void {
  const lots: ReadonlyArray<[number, number]> = [
    [-56, -45.2],
    [-45.2, -34.4],
    [-34.4, -24],
  ];
  for (const side of [-1, 1] as const) {
    lots.forEach(([zMin, zMax], idx) => {
      const [facade, facadeAlt, trim] = BRICK_FACADES[Math.floor(rng() * BRICK_FACADES.length) % BRICK_FACADES.length];
      // Keep the -X side low so the pyramid reads over it from the canyon.
      const storeys = side < 0 ? 4 + Math.floor(rng() * 2) : 4 + Math.floor(rng() * 4);
      ctx.houses.push(
        buildMasonryBuilding(ctx, {
          ...masonryDefaults(),
          style: 'commercial',
          street: 'california',
          frontX: side * CALIFORNIA.frontageM,
          dir: side,
          zMin,
          zMax,
          depthM: CALIFORNIA.lotDepthM,
          storeys,
          facade,
          facadeAlt,
          trim,
          storefront: true,
          awning: AWNINGS[Math.floor(rng() * AWNINGS.length) % AWNINGS.length],
          exposedLow: idx === 0,
          exposedHigh: idx === lots.length - 1,
        }),
      );
    });
  }
}

function buildFlats(ctx: CityContext, rng: () => number): void {
  const lots: ReadonlyArray<[number, number, ExposedSide]> = [
    [-12, 3, 'low'],
    [3, 18, 'none'],
    [18, 32, 'high'],
    [44, 62, 'low'],
    [62, 80, 'none'],
  ];
  for (const side of [-1, 1] as const) {
    let previous: VoxelMat | undefined;
    for (const [zMin, zMax, exposed] of lots) {
      const facade = pickDifferent(rng, PASTELS, [previous]);
      previous = facade;
      ctx.houses.push(
        buildMasonryBuilding(ctx, {
          ...masonryDefaults(),
          style: 'flats',
          street: 'alley',
          frontX: side * PARCELS.outerRow,
          dir: side,
          zMin,
          zMax,
          depthM: 96 - PARCELS.outerRow,
          storeys: 4 + Math.floor(rng() * 2),
          groundStoreyCells: 18,
          upperStoreyCells: 17,
          facade,
          facadeAlt: facade,
          trim: VoxelMat.WoodTrim,
          stackedBays: true,
          slabEvery: 2,
          exposedLow: exposed === 'low',
          exposedHigh: exposed === 'high',
        }),
      );
    }
  }
}

function buildDowntownTowers(ctx: CityContext, rng: () => number): void {
  interface TowerLot {
    x0: number;
    x1: number;
    zMin: number;
    zMax: number;
    street: 'cross' | 'plaza';
  }
  const lots: TowerLot[] = [];
  for (const side of [-1, 1] as const) {
    const flip = (a: number, b: number): [number, number] => (side > 0 ? [a, b] : [-b, -a]);
    const add = (a: number, b: number, zMin: number, zMax: number, street: TowerLot['street']): void => {
      const [x0, x1] = flip(a, b);
      lots.push({ x0, x1, zMin, zMax, street });
    };
    add(30, 46, -55, -42, 'cross');
    add(30, 46, -39, -26, 'cross');
    add(52, 70, -54, -28, 'cross');
    add(74, 94, -54, -30, 'cross');
    add(58, 76, -78, -60, 'plaza');
    add(80, 94, -76, -62, 'plaza');
  }
  const skins: ReadonlyArray<[VoxelMat, VoxelMat, boolean]> = [
    [VoxelMat.TransamericaStone, VoxelMat.TransamericaGlass, false],
    [VoxelMat.PlasterCream, VoxelMat.GlassDark, false],
    [VoxelMat.PlasterSlate, VoxelMat.TransamericaGlass, true],
    [VoxelMat.BrickWarm, VoxelMat.GlassDark, false],
    [VoxelMat.Sidewalk, VoxelMat.TransamericaGlass, true],
  ];
  for (const lot of lots) {
    const [facade, glass, ribbon] = skins[Math.floor(rng() * skins.length) % skins.length];
    const heightM = 30 + rng() * 40;
    // Step down toward the bay view corridor. Taller peripheral blocks frame
    // the pyramid from the water without crowding its silhouette from the hill.
    const distance = Math.min(Math.abs(lot.x0), Math.abs(lot.x1));
    const heightLimit = distance === 30 ? (lot.x0 > 0 ? (lot.zMax < -40 ? 9 : 7) : 15) : distance < 58 ? 12 : 18;
    const storeys = Math.min(heightLimit, Math.max(8, Math.round(heightM / 3.8)) + (distance >= 58 ? 4 : 0));
    ctx.houses.push(
      buildMasonryBuilding(ctx, {
        ...masonryDefaults(),
        style: 'tower',
        street: lot.street,
        frontX: lot.x0,
        dir: 1,
        zMin: lot.zMin,
        zMax: lot.zMax,
        depthM: lot.x1 - lot.x0,
        storeys,
        groundStoreyCells: 24,
        upperStoreyCells: 19,
        facade,
        facadeAlt: facade,
        trim: facade,
        glass,
        litFraction: 0.18,
        cornice: 'light',
        allSides: true,
        windowW: 3,
        pitch: 5,
        ribbon,
        slabEvery: 4,
        crown: true,
      }),
    );
  }
}

function buildPlazaHall(ctx: CityContext): void {
  ctx.houses.push(
    buildMasonryBuilding(ctx, {
      ...masonryDefaults(),
      style: 'hall',
      street: 'plaza',
      frontX: 32,
      dir: 1,
      zMin: -79,
      zMax: -59,
      depthM: 18,
      storeys: 3,
      groundStoreyCells: 24,
      upperStoreyCells: 20,
      facade: VoxelMat.PlasterCream,
      facadeAlt: VoxelMat.TransamericaStone,
      trim: VoxelMat.TransamericaStone,
      litFraction: 0.5,
      allSides: true,
      windowW: 6,
      pitch: 10,
      cornice: 'heavy',
    }),
  );
}

// ---------------------------------------------------------------------------------- furniture

/** Trees and lamp posts (z, metres) of the upper California St frontages, composed by hand. */
const COMPOSED_FRONTAGES: ReadonlyArray<{ block: readonly [number, number]; side: -1 | 1; trees: readonly number[]; lamps: readonly number[] }> = [
  // The near trunk stands inside the establishing view and each lantern clears the crowns.
  { block: SEGMENTS.blockA, side: -1, trees: [47.5, 55.6, 66.8], lamps: [52.8, 61.8] },
  { block: SEGMENTS.blockA, side: 1, trees: [47, 52.8, 73.6], lamps: [58.7, 66] },
  // The frontage of the house that collapses (z 13.8..21.4) stays open to the street.
  { block: SEGMENTS.blockB, side: -1, trees: [-4, 6.5, 29.4], lamps: [1.25, 11.75, 24.8] },
];

function buildStreetFurniture(ctx: CityContext): WireSpan[] {
  const wires: WireSpan[] = [];
  const curb = CALIFORNIA.roadHalfWidthM;
  const poleX = curb + 0.6;
  const treeX = curb + 1.25;
  const poles: UtilityPole[] = [];
  const poleAt = (x: number, z: number): UtilityPole => {
    const p = buildUtilityPole(ctx, x, z);
    poles.push(p);
    return p;
  };
  // California St pole line on the +X curb (VisDev 2) and a pair of corner poles on the -X curb at
  // the upper intersection. Spans follow the curbs and none crosses the roadway, so the view down
  // the hill and the air above the collapse stay open.
  const east = [78, 69.6, 43, 33, 10, -13].map((z) => poleAt(poleX, z));
  const west = [43, 33].map((z) => poleAt(-poleX, z));
  for (let n = 0; n + 1 < east.length; n++) {
    wires.push(wireSpan(east[n].armEnds[0], east[n + 1].armEnds[0]));
    wires.push(wireSpan(east[n].armEnds[1], east[n + 1].armEnds[1]));
  }
  wires.push(wireSpan(west[0].armEnds[0], west[1].armEnds[0]));

  // Cross-street pole lines (along X) on the downhill sidewalk of each intersection. They start
  // behind the building line; a span from the corner pole would lie across the horizon.
  for (const zCross of [33, -23]) {
    for (const side of [-1, 1] as const) {
      let previous: UtilityPole | undefined;
      for (const ax of [20, 36, 60, 84]) {
        const p = poleAt(side * ax, zCross);
        if (previous) wires.push(wireSpan(previous.cap, p.cap));
        previous = p;
      }
    }
  }
  const nearPole = (x: number, z: number): boolean => poles.some((p) => Math.abs(p.x - x) < 2 && Math.abs(p.z - z) < 1.8);

  // Street trees and lamp posts along California St.
  const blocks: ReadonlyArray<readonly [number, number]> = [SEGMENTS.blockA, SEGMENTS.blockB, SEGMENTS.blockC];
  let salt = 1;
  for (const [zLo, zHi] of blocks) {
    for (const side of [-1, 1] as const) {
      const composed = COMPOSED_FRONTAGES.find(({ block, side: frontage }) => block[0] === zLo && frontage === side);
      if (composed) {
        for (const z of composed.trees) buildStreetTree(ctx, side * treeX, z, salt++);
        for (const z of composed.lamps) buildLampPost(ctx, side * poleX, z);
        continue;
      }
      for (let z = zLo + 3 + (side > 0 ? 0 : 5); z < zHi - 2; z += 10.5) {
        if (!nearPole(side * treeX, z)) buildStreetTree(ctx, side * treeX, z, salt++);
        const lz = z + 5.25;
        if (lz < zHi - 1.5 && !nearPole(side * poleX, lz)) buildLampPost(ctx, side * poleX, lz);
      }
    }
  }
  // A tree shades the east corner, between the final lamp and the crosswalk.
  buildStreetTree(ctx, treeX, 29.8, 302);
  // Parallel streets.
  for (const [zLo, zHi] of [SEGMENTS.blockA, SEGMENTS.blockB]) {
    for (const side of [-1, 1] as const) {
      for (const ax of [PARCELS.innerCurb - 1, PARCELS.outerCurb + 1]) {
        for (let z = zLo + 4 + (ax > PARCELS.outerCurb ? 6 : 0); z < zHi - 3; z += 12) {
          buildStreetTree(ctx, side * ax, z, salt++);
          if (z + 6 < zHi - 2) buildLampPost(ctx, side * (ax > PARCELS.outerCurb ? PARCELS.outerCurb + 0.6 : PARCELS.innerCurb - 0.6), z + 6);
        }
      }
    }
  }
  // Hydrants at each California St corner.
  for (const side of [-1, 1] as const) for (const z of [30.6, 45.4, -10.6, -25.4]) buildHydrant(ctx, side * (curb + 0.9), z);

  // Plaza: lamps on the plaza edges, bollards protecting the plaza from the roadway.
  for (const side of [-1, 1] as const) {
    for (let z = SEGMENTS.plaza[0] + 1.2; z < SEGMENTS.plaza[1] - 0.6; z += 2.4) buildBollard(ctx, side * (curb + 0.7), z);
    for (const z of [-58, -79]) buildLampPost(ctx, side * (curb + 1.4), z);
  }
  for (const x of [-56, -40, 40, 56]) buildLampPost(ctx, x, -57.6);
  // Redwood grove west of the pyramid.
  let redwoodSalt = 1;
  for (let gz = -77; gz <= -59; gz += 4.5)
    for (let gx = -48; gx <= -39; gx += 4.5) {
      const jx = (ctx.hash(gx * 10, 1, gz * 10, 241) - 0.5) * 2.4;
      const jz = (ctx.hash(gx * 10, 2, gz * 10, 243) - 0.5) * 2.4;
      buildRedwood(ctx, gx + jx, gz + jz, redwoodSalt++);
    }
  // Embarcadero: median palms, promenade bollards and seawall railing.
  let palmSalt = 1;
  for (let x = -90; x <= 90; x += 12) if (Math.abs(x) > 10) buildPalm(ctx, x, -88, palmSalt++);
  for (let x = -94.5; x < 95; x += 3) buildBollard(ctx, x, -96.3);
  buildPromenadeRailing(ctx, SEGMENTS.seawallZ + 0.3);
  // Cable car terminus bumpers.
  for (const x of CALIFORNIA.trackCentersX) buildTrackBumper(ctx, x, RAIL_TERMINUS_Z - 0.8);
  // Loose curbside rubble below the swept top block.
  scatterRubble(ctx, [SEGMENTS.blockB, SEGMENTS.blockC], 46);
  return wires;
}

// ---------------------------------------------------------------------------------- placements

function gradeAt(z: number): number {
  return (californiaStreetSurfaceY(z + 0.5) - californiaStreetSurfaceY(z - 0.5)) / 1.0;
}

function buildPlacements(ctx: CityContext): SanFranciscoCityLayout['placements'] {
  const t = ctx.terrain;
  const onRoad = (x: number, z: number, yaw: number): GroundPose => {
    const grade = gradeAt(z);
    const facingUphill = Math.abs(yaw) < 1e-6;
    const pitch = Math.atan(grade) * (facingUphill ? 1 : -1);
    return { position: [mm(x), mm(californiaStreetSurfaceY(z)), mm(z)], yawRad: mm(yaw), pitchRad: mm(pitch) };
  };
  const onGround = (x: number, z: number, yaw: number): GroundPose => ({ position: [mm(x), mm(t.groundY(z)), mm(z)], yawRad: mm(yaw) });
  const parkedX = CALIFORNIA.roadHalfWidthM - 0.877 - 0.25;
  const cybercabsParked: GroundPose[] = [
    // +X curb: downhill traffic side, facing -Z.
    ...[52, 64.5, 74, -2, 12, 26, -40].map((z) => onRoad(z === 64.5 ? 5.46 : parkedX, z, Math.PI)),
    // -X curb: uphill traffic side, facing +Z.
    ...[48, 66.3, 4, 18, -48].map((z) => onRoad(z === 66.3 ? -5.06 : -parkedX, z, 0)),
  ];
  const laneX = 4.15;
  const cybercabsDriving: GroundPose[] = [onRoad(laneX, 57, Math.PI), onRoad(laneX, 27, Math.PI), onRoad(-laneX, 38, 0), onRoad(-laneX, 4, 0), onRoad(laneX, -38, Math.PI)];
  const cableCars: GroundPose[] = [
    onRoad(CALIFORNIA.trackCentersX[1], 20, Math.PI),
    onRoad(CALIFORNIA.trackCentersX[0], 59.8, 0),
    onRoad(CALIFORNIA.trackCentersX[0], -70, 0),
  ];
  const dummies: GroundPose[] = [
    onGround(-CALIFORNIA.roadHalfWidthM - 2.2, 58, Math.PI / 2),
    onGround(CALIFORNIA.roadHalfWidthM + 1.9, 15, -Math.PI / 2),
    onGround(12, -60, Math.PI),
    onGround(-2, -98, 0),
  ];
  return { cybercabsParked, cybercabsDriving, cableCars, dummies };
}
