/**
 * Fine fronts for the Victorians of the middle California St block: every full lot on both sides
 * except the one that collapses, and the cross-street walls of the two uphill corners. All are
 * composed from the 6.67 cm components and approved designs of the upper street.
 */
import { VOXEL_SIZE_M, VoxelMat } from '../shared/v4_protocol';
import type { ArchitecturalDetail } from './architectural_detail';
import { CALIFORNIA, type SanFranciscoCityLayout, type VictorianHouseInfo } from './city_layout';
import { CityContext, CityTerrain, edgeI, edgeJ, edgeK } from './city_grid';
import { buildVictorianHouse, type ExposedSide } from './city_victorian';
import { composeFront, type Opening } from './facade_composition';
import { frontDesign, type FrontDesign } from './facade_designs';
import type { FacadePalette } from './facade_elements';
import { CELLS_PER_WORLD_VOXEL, FINE_CELL_M, PROJECTION_MAX } from './facade_grid';
import { frameOpenings, removeCoarseFront, type LotCells } from './facade_structure';
import { VoxelVolume } from './sculpt';
import type { VoxelWorld } from './world';

/** First floor to roof slab top, world rows. */
const ROOF_ABOVE_FIRST_FLOOR = 54;
/** Rows above the roof slab that the tallest turret reaches. */
const TURRET_RISE = 40;
/** Side cornices reach this far past an exposed corner, 20 cm cells. */
const CORNER_RETURN_CELLS = 4;
/** Stud layer depth behind the frontage line, 20 cm cells. */
const STUD_DEPTH = 9;
/** Rear yard behind the back wall, 20 cm cells. */
const REAR_YARD_CELLS = 6;
/** A side wall is a front without a door: its entrance is composed far outside the grid. */
const NO_ENTRANCE: FrontDesign['entrance'] = { centre: -1000, style: 'arch' };

/** -1 west of California St, +1 east. */
type StreetSide = -1 | 1;

interface FrontLot {
  side: StreetSide;
  zMin: number;
  design: (palette: FacadePalette) => FrontDesign;
}

const approvedDesign = (side: StreetSide, zMin: number): FrontDesign => {
  const design = frontDesign(side, zMin);
  if (!design) throw new Error(`No approved front design at side ${side}, z ${zMin}`);
  return design;
};

/** An approved upper-street layout in this house's colours. */
const approved = (side: StreetSide, zMin: number, changes: Partial<FrontDesign> = {}) =>
  (palette: FacadePalette): FrontDesign => ({ ...approvedDesign(side, zMin), ...changes, palette });

/** The approved palette closest to the house's 20 cm plaster. */
function paletteFor(plaster: VoxelMat): FacadePalette {
  if (plaster === VoxelMat.PlasterOchre) return approvedDesign(-1, 54.6).palette;
  if (plaster === VoxelMat.PlasterCream) return approvedDesign(-1, 44).palette;
  if (plaster === VoxelMat.PlasterMint) return approvedDesign(1, 54.6).palette;
  if (plaster === VoxelMat.PlasterTerracotta || plaster === VoxelMat.PlasterCoral) return approvedDesign(-1, 69.8).palette;
  return approvedDesign(-1, 62.2).palette;
}

/**
 * The uphill west corner, the closest house to the collapse camera: two full-height angled bays beside
 * each other and a pedimented entrance bay at the corner. Positions are mirrored (u = 0 uphill).
 */
const cornerDesign = (palette: FacadePalette): FrontDesign => ({
  palette,
  bays: [
    { u0: 47, width: 50, firstFloor: 0, lastFloor: 2 },
    { u0: 102, width: 52, firstFloor: 0, lastFloor: 2 },
  ],
  windows: [
    { floor: 1, centre: 24, pair: true, hood: 'cornice' },
    { floor: 2, centre: 24, pair: true, hood: 'pediment' },
  ],
  entrance: { centre: 24, style: 'portico' },
  garage: [112, 144],
  vents: [62, 80],
  brackets: { spacing: 10 },
  crest: { centre: 24, halfWidth: 19 },
});

/** Cross-street wall of a corner house, u = 0 at the front corner: one angled bay and sash windows. */
const sideDesign = (palette: FacadePalette): FrontDesign => ({
  palette,
  bays: [{ u0: 14, width: 52, firstFloor: 1, lastFloor: 2 }],
  windows: [
    { floor: 0, centre: 40, pair: true, hood: 'cornice' },
    { floor: 0, centre: 96, pair: true, hood: 'cornice' },
    { floor: 1, centre: 96, pair: true, hood: 'cornice' },
    { floor: 2, centre: 96, pair: true, hood: 'pediment' },
    { floor: 0, centre: 140, hood: 'cornice' },
    { floor: 1, centre: 140, hood: 'cornice' },
    { floor: 2, centre: 140, hood: 'pediment' },
  ],
  entrance: NO_ENTRANCE,
  vents: [],
  brackets: { spacing: 12 },
});

/**
 * Lots listed together share one volume. Neighbours away from the collapse are paired, because every
 * volume takes a row of the renderer's fixed entity table.
 */
const FRONT_VOLUMES: readonly (readonly FrontLot[])[] = [
  [
    { side: -1, zMin: -12, design: approved(-1, 44) },
    { side: -1, zMin: -1.4, design: approved(-1, 62.2, { crest: { centre: 84, halfWidth: 19 } }) },
  ],
  [{ side: -1, zMin: 6.2, design: approved(-1, 54.6, { garage: [18, 50], vents: [] }) }],
  [{ side: -1, zMin: 21.4, design: cornerDesign }],
  [{ side: 1, zMin: -12, design: approved(1, 44) }, { side: 1, zMin: -1.4, design: approved(1, 69.8) }],
  [{ side: 1, zMin: 6.2, design: approved(1, 62.2) }, { side: 1, zMin: 13.8, design: approved(1, 54.6) }],
  [{ side: 1, zMin: 21.4, design: approved(1, 44) }],
];

/** Uphill corners, whose cross-street walls face the view down the hill. */
const SIDE_WALLS: readonly { side: StreetSide; zMin: number }[] = [{ side: -1, zMin: 21.4 }, { side: 1, zMin: 21.4 }];

interface Build {
  world: VoxelWorld;
  layout: SanFranciscoCityLayout;
  terrain: CityTerrain;
}

export function buildBlockFronts(world: VoxelWorld, layout: SanFranciscoCityLayout): ArchitecturalDetail[] {
  const build: Build = { world, layout, terrain: new CityTerrain() };
  const fronts = FRONT_VOLUMES.map((lots) => mergeDetails(lots.map((lot) => buildFront(build, lot))));
  return [...fronts, ...SIDE_WALLS.map(({ side, zMin }) => buildSideWall(build, side, zMin))];
}

function houseAt({ layout }: Build, side: StreetSide, zMin: number): VictorianHouseInfo {
  const house = layout.houses.find(
    (h) => h.street === 'california' && h.facadeNormal[0] === -side && Math.abs(h.min[2] - zMin) < 0.01,
  );
  if (!house) throw new Error(`No house on side ${side} of California St at z ${zMin}`);
  return house;
}

const exposedSideOf = (house: VictorianHouseInfo): ExposedSide =>
  house.exposedSideNormal ? (house.exposedSideNormal[2] > 0 ? 'high' : 'low') : 'none';

/** The lot's near edge is the frontage line. */
const frontageX = (house: VictorianHouseInfo, side: StreetSide): number => (side > 0 ? house.min[0] : house.max[0]);

function lotCells({ terrain }: Build, house: VictorianHouseInfo, side: StreetSide): LotCells {
  const frontX = frontageX(house, side);
  const k0 = edgeK(house.min[2]);
  const floorJ = edgeJ(house.floorTopY[0]);
  return {
    frontI: side > 0 ? edgeI(frontX) : edgeI(frontX) - 1,
    direction: side,
    k0,
    width: edgeK(house.max[2]) - k0,
    floorJ,
    roofJ: floorJ + ROOF_ABOVE_FIRST_FLOOR,
    exposedLow: exposedSideOf(house) === 'low',
    groundJ: (u) => terrain.ground(k0 + u),
  };
}

function buildFront(build: Build, { side, zMin, design }: FrontLot): ArchitecturalDetail {
  const { world, layout } = build;
  const house = houseAt(build, side, zMin);
  const lot = lotCells(build, house, side);
  // Turrets, gables and false fronts stand in or behind the front wall layer, so those houses are
  // built again as flat-roofed Italianates before their front is replaced.
  if (house.style !== 'italianate') rebuildAsItalianate(build, house, lot);
  // The components frame an exposed corner at u = 0, so an uphill corner is composed mirrored.
  const mirrored = exposedSideOf(house) === 'high';
  removeCoarseFront(world, lot);
  if (mirrored) clearCells(world, lot, lot.width, lot.width + CORNER_RETURN_CELLS, 0, STUD_DEPTH, lot.roofJ + 20);

  const width = lot.width * CELLS_PER_WORLD_VOXEL;
  const along = (u: number): number => (mirrored ? width - 1 - u : u);
  const composed = composeFront(design(paletteFor(house.plaster)), {
    width,
    floor: lot.floorJ * CELLS_PER_WORLD_VOXEL,
    ground: (u) => lot.groundJ(Math.floor(along(u) / CELLS_PER_WORLD_VOXEL)) * CELLS_PER_WORLD_VOXEL,
    direction: lot.direction,
    exposedLow: lot.exposedLow || mirrored,
    seed: (layout.seed * 31 + house.id) | 0,
  });
  const openings = mirrored ? composed.openings.map((o) => ({ ...o, u0: width - o.u1, u1: width - o.u0 })) : composed.openings;
  frameOpenings(world, lot, openings);
  restoreStuds(world, lot, openings);

  const origin = composed.grid.origin(frontageX(house, side), zMin);
  // A mirrored grid starts at the lot's downhill edge; its corner overhang ends up uphill.
  if (mirrored) origin[2] = zMin;
  const volume = mirrored ? mirrorAlongFrontage(composed.grid.volume) : composed.grid.volume;
  return { kind: 'facade', origin, volume, houseId: house.id };
}

/** Clear lot cells u in [u0, u1), a in [a0, a1), from the ground up to row `top`. */
function clearCells(world: VoxelWorld, lot: LotCells, u0: number, u1: number, a0: number, a1: number, top: number): void {
  for (let u = u0; u < u1; u++)
    for (let a = a0; a < a1; a++)
      for (let j = lot.groundJ(u); j < top; j++) world.set(lot.frontI + lot.direction * a, j, lot.k0 + u, VoxelMat.Air);
}

/** Clear the lot above ground, with the trim past its exposed corner, and build the house again. */
function rebuildAsItalianate({ world, layout }: Build, house: VictorianHouseInfo, lot: LotCells): void {
  const exposed = exposedSideOf(house);
  const depth = Math.round(CALIFORNIA.lotDepthM / VOXEL_SIZE_M);
  const from = exposed === 'low' ? -CORNER_RETURN_CELLS : 0;
  const to = exposed === 'high' ? lot.width + CORNER_RETURN_CELLS : lot.width;
  clearCells(world, lot, from, to, 0, depth, lot.roofJ + TURRET_RISE);
  const rebuilt = buildVictorianHouse(new CityContext(world, layout.seed), {
    style: 'italianate',
    street: house.street,
    frontX: frontageX(house, lot.direction),
    dir: lot.direction,
    zMin: house.min[2],
    zMax: house.max[2],
    depthM: CALIFORNIA.lotDepthM,
    exposed,
    plaster: house.plaster,
    accent: house.plaster === VoxelMat.PlasterCream ? VoxelMat.PlasterOchre : VoxelMat.PlasterCream,
    trim: house.trim,
    garage: false,
    detail: 'full',
    turret: false,
  });
  house.style = rebuilt.style;
  house.max = rebuilt.max;
}

const covered = (openings: readonly Opening[], u: number, j: number): boolean => {
  const n = CELLS_PER_WORLD_VOXEL;
  return openings.some((o) => u * n < o.u1 && (u + 1) * n > o.u0 && j * n < o.v1 && (j + 1) * n > o.v0);
};

/** The coarse porch and bay openings the new front does not use get their studs back. */
function restoreStuds(world: VoxelWorld, lot: LotCells, openings: readonly Opening[]): void {
  const i = lot.frontI + lot.direction * STUD_DEPTH;
  for (let u = 2; u < lot.width - 2; u += 2)
    for (let j = lot.floorJ; j < lot.roofJ - 2; j++)
      if (!covered(openings, u, j) && world.get(i, j, lot.k0 + u) === VoxelMat.Air) world.set(i, j, lot.k0 + u, VoxelMat.WoodStud);
}

/**
 * Replace the 20 cm cross-street wall of an uphill corner from behind the front wall to the back
 * corner. The volume is composed like a front, then turned so its frontage runs along world X.
 */
function buildSideWall(build: Build, side: StreetSide, zMin: number): ArchitecturalDetail {
  const { world, layout, terrain } = build;
  const house = houseAt(build, side, zMin);
  const lot = lotCells(build, house, side);
  const depth = Math.round(CALIFORNIA.lotDepthM / VOXEL_SIZE_M);
  /** 20 cm cells from the front stud layer to the back wall. */
  const length = depth - REAR_YARD_CELLS - STUD_DEPTH;
  // The wall skin is the last column of the lot; side cornices stand just past it.
  clearCells(world, lot, lot.width - 1, lot.width + CORNER_RETURN_CELLS, STUD_DEPTH, STUD_DEPTH + length, lot.roofJ + 20);

  const width = length * CELLS_PER_WORLD_VOXEL;
  const groundRow = Math.min(lot.groundJ(lot.width - 1), terrain.ground(lot.k0 + lot.width)) * CELLS_PER_WORLD_VOXEL;
  const composed = composeFront(sideDesign(paletteFor(house.plaster)), {
    width,
    floor: lot.floorJ * CELLS_PER_WORLD_VOXEL,
    ground: () => groundRow,
    direction: lot.direction,
    exposedLow: false,
    seed: (layout.seed * 37 + house.id) | 0,
  });
  frameSideOpenings(world, lot, length, composed.openings);

  const { grid } = composed;
  const rows = grid.vEnd - grid.vStart;
  let reach = 0;
  for (let u = 0; u < width; u++)
    for (let v = grid.vStart; v < grid.vEnd; v++)
      for (let p = reach + 1; p <= PROJECTION_MAX; p++) if (grid.get(u, v, p)) reach = p;
  // One extra column at the front corner closes the cornice where it turns onto the street front.
  const volume = new VoxelVolume(width + 1, rows, reach + 1, FINE_CELL_M);
  for (let u = -1; u < width; u++) {
    const x = side > 0 ? u + 1 : width - 1 - u;
    for (let v = grid.vStart; v < grid.vEnd; v++)
      for (let p = u < 0 ? 3 : 0; p <= reach; p++) volume.setVoxel(x, v - grid.vStart, p, grid.get(Math.max(0, u), v, p));
  }

  const cornerX = frontageX(house, side) + side * STUD_DEPTH * VOXEL_SIZE_M;
  const originX = side > 0 ? cornerX - FINE_CELL_M : cornerX - width * FINE_CELL_M;
  // Projection 0 touches the outer face of the side stud layer.
  const originZ = house.max[2] - VOXEL_SIZE_M;
  const originY = grid.origin(frontageX(house, side), zMin)[1];
  return { kind: 'facade', origin: [originX, originY, originZ], volume, houseId: house.id };
}

/** `frameOpenings` for a side wall: s counts 20 cm cells back from the front stud layer. */
function frameSideOpenings(world: VoxelWorld, lot: LotCells, length: number, openings: readonly Opening[]): void {
  const studK = lot.k0 + lot.width - 2;
  const plasterK = studK - 1;
  for (let s = 0; s < length; s++) {
    const i = lot.frontI + lot.direction * (STUD_DEPTH + s);
    for (let j = lot.floorJ; j < lot.roofJ - 2; j++) {
      if (covered(openings, s, j)) {
        world.set(i, j, studK, VoxelMat.Air);
        world.set(i, j, plasterK, VoxelMat.Air);
        continue;
      }
      const stud = world.get(i, j, studK);
      const jamb = covered(openings, s - 1, j) || covered(openings, s + 1, j) || covered(openings, s, j - 1) || covered(openings, s, j - 2);
      if (stud === VoxelMat.GlassDark || stud === VoxelMat.GlassWarmLit || (stud === VoxelMat.Air && (jamb || (s & 1) === 0)))
        world.set(i, j, studK, VoxelMat.WoodStud);
      if (world.get(i, j, plasterK) === VoxelMat.Air) world.set(i, j, plasterK, VoxelMat.PlasterCream);
    }
  }
}

/** The same cells with the frontage (volume Z) running the other way. */
function mirrorAlongFrontage(volume: VoxelVolume): VoxelVolume {
  const { sx, sy, sz, data } = volume;
  const mirrored = new VoxelVolume(sx, sy, sz, volume.voxelSizeM);
  const layer = sx * sy;
  for (let z = 0; z < sz; z++) mirrored.data.set(data.subarray(z * layer, (z + 1) * layer), (sz - 1 - z) * layer);
  return mirrored;
}

/** One volume holding several that lie on the same cell lattice. A lone volume keeps its house id. */
function mergeDetails(parts: ArchitecturalDetail[]): ArchitecturalDetail {
  if (parts.length === 1) return parts[0];
  const size = parts[0].volume.voxelSizeM;
  const origin = parts[0].origin.map((_, axis) => Math.min(...parts.map((part) => part.origin[axis]))) as [number, number, number];
  const placed = parts.map((part) => ({
    volume: part.volume,
    at: part.origin.map((value, axis) => Math.round((value - origin[axis]) / size)),
  }));
  const extent = (axis: number): number =>
    Math.max(...placed.map(({ volume, at }) => at[axis] + [volume.sx, volume.sy, volume.sz][axis]));
  const merged = new VoxelVolume(extent(0), extent(1), extent(2), size);
  for (const { volume, at } of placed)
    for (let z = 0; z < volume.sz; z++)
      for (let y = 0; y < volume.sy; y++)
        for (let x = 0; x < volume.sx; x++) {
          const value = volume.getVoxel(x, y, z);
          if (value) merged.setVoxel(x + at[0], y + at[1], z + at[2], value);
        }
  return { kind: 'facade', origin, volume: merged };
}
