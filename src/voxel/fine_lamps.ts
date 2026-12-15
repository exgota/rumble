/**
 * San Francisco cast-iron street lantern at 4 cm: stepped plinth, panelled pedestal, two-stage column, stacked
 * capital with four brackets, a flared eight-sided lantern of frosted glass and a ridged roof with
 * finial, 5.12 m above the sidewalk. Each post is its own destructible architectural detail.
 */
import { VoxelMat, type Vec3 } from '../shared/v4_protocol';
import { surfaceElevation, ORIGIN_X, ORIGIN_Z } from './city_survey';
import { CELLS_PER_METRE, CityContext, lowerY, mm } from './city_grid';
import { VoxelVolume } from './sculpt';
import { WORLD_ORIGIN } from './world';

export const LAMP_VOXEL_SIZE_M = 0.04;

/** Plan cells: 64 cm square, with the column axis on a cell corner line. */
const PLAN = 16;
/** Fine cells in one 20 cm world voxel. */
const CELLS_PER_WORLD_VOXEL = 5;

const IRON = VoxelMat.MetalGunmetal;
const SHADOW_IRON = VoxelMat.DummyBlack;

/**
 * One horizontal band of the post: `rows` cell layers of an eight-sided section `width` cells
 * across. `a` and `b` count outward from the axis (0 = the cell touching it) along x and z.
 */
interface Band {
  rows: number;
  width: number;
  material?: (a: number, b: number, row: number) => VoxelMat | 0;
}

/** Corner bevel by width: the sum a + b may not exceed `2 * (width / 2 - 1) - bevel`. */
const BEVEL: Record<number, number> = { 2: 0, 4: 1, 6: 2, 8: 2, 10: 2, 12: 2, 14: 2, 16: 4 };

const insideSection = (a: number, b: number, width: number): boolean => {
  const reach = width / 2 - 1;
  return a <= reach && b <= reach && a + b <= 2 * reach - BEVEL[width];
};

/** Shadowed panel down the middle of each face of the pedestal. */
const panelled =
  (width: number) =>
  (a: number, b: number): VoxelMat =>
    Math.max(a, b) === width / 2 - 1 && Math.min(a, b) === 0 ? SHADOW_IRON : IRON;

/**
 * Lantern glazing two cells thick, so that the flaring courses stay face-connected: a slender iron
 * post on each bevelled corner and a rail under the panes, frosted glass, a warm mantle glow behind
 * the middle of each face, and a mantle column that carries the roof if the glass is shot away.
 */
const glazing =
  (width: number, firstRow: number) =>
  (a: number, b: number, row: number): VoxelMat | 0 => {
    if (a === 0 && b === 0) return VoxelMat.CybercabLightbarWarm;
    if (insideSection(a, b, width - 4)) return 0;
    const reach = width / 2 - 1;
    const height = firstRow + row;
    if ((a === reach - 1 && b === reach - 1) || height === 0) return SHADOW_IRON;
    if (height >= 11) return VoxelMat.GlassWarmLit;
    return Math.min(a, b) <= 1 && height <= 8 ? VoxelMat.CybercabLightbarWarm : VoxelMat.WoodTrim;
  };

/** Dark roof panels between raised iron hips. */
const hipped = (a: number, b: number): VoxelMat => (a === b ? IRON : SHADOW_IRON);

/** Bottom to top. The rows sum to 128 cells. */
const BANDS: readonly Band[] = [
  // Stepped plinth and panelled pedestal.
  { rows: 3, width: 14 },
  { rows: 2, width: 12 },
  { rows: 2, width: 10 },
  { rows: 10, width: 8, material: panelled(8) },
  { rows: 2, width: 10 },
  { rows: 2, width: 8 },
  { rows: 2, width: 6 },
  { rows: 1, width: 8 },
  // Lower column, collar, slender upper column.
  { rows: 26, width: 6 },
  { rows: 1, width: 8 },
  { rows: 1, width: 6 },
  { rows: 31, width: 4 },
  // Capital: stacked rings and the neck that carries the lantern.
  { rows: 1, width: 6 },
  { rows: 2, width: 4 },
  { rows: 1, width: 8 },
  { rows: 2, width: 6 },
  { rows: 1, width: 8 },
  { rows: 4, width: 4 },
  { rows: 1, width: 6 },
  { rows: 1, width: 8 },
  { rows: 2, width: 10 },
  // Lantern body, flaring from 32 cm to 56 cm.
  { rows: 2, width: 8, material: glazing(8, 0) },
  { rows: 3, width: 10, material: glazing(10, 2) },
  { rows: 3, width: 12, material: glazing(12, 5) },
  { rows: 4, width: 14, material: glazing(14, 8) },
  // Head frame, overhanging eave, roof, vent and finial.
  { rows: 1, width: 14, material: () => SHADOW_IRON },
  { rows: 1, width: 16 },
  { rows: 2, width: 14, material: hipped },
  { rows: 1, width: 12, material: hipped },
  { rows: 1, width: 10, material: hipped },
  { rows: 2, width: 8, material: hipped },
  { rows: 2, width: 4 },
  { rows: 1, width: 8 },
  { rows: 2, width: 6 },
  { rows: 1, width: 4 },
  { rows: 4, width: 2 },
];

/** Row of the first bracket step, at the foot of the neck below the lantern. */
const BRACKET_ROW = BANDS.slice(0, 17).reduce((rows, band) => rows + band.rows, 0);

function buildPrototype(): VoxelVolume {
  const height = BANDS.reduce((rows, band) => rows + band.rows, 0);
  const volume = new VoxelVolume(PLAN, height, PLAN, LAMP_VOXEL_SIZE_M);
  /** Set the four mirrored cells at distances (a, b) from the axis. */
  const quadrants = (a: number, y: number, b: number, material: VoxelMat): void => {
    const half = PLAN / 2;
    for (const x of [half + a, half - 1 - a]) for (const z of [half + b, half - 1 - b]) volume.setVoxel(x, y, z, material);
  };
  let y = 0;
  for (const band of BANDS) {
    for (let row = 0; row < band.rows; row++, y++)
      for (let a = 0; a < band.width / 2; a++)
        for (let b = 0; b < band.width / 2; b++) {
          if (!insideSection(a, b, band.width)) continue;
          const material = band.material ? band.material(a, b, row) : IRON;
          if (material !== 0) quadrants(a, y, b, material);
        }
  }
  // Four stepped brackets curling from the neck out to the lantern seat.
  for (const [rise, from, to] of [
    [0, 2, 2],
    [1, 2, 3],
    [2, 3, 3],
    [3, 3, 4],
    [4, 4, 4],
    [5, 4, 4],
  ]) {
    for (let out = from; out <= to; out++) {
      quadrants(out, BRACKET_ROW + rise, 0, IRON);
      quadrants(0, BRACKET_ROW + rise, out, IRON);
    }
  }
  return volume;
}

let prototype: VoxelVolume | undefined;

/**
 * Stand one post with its axis at (x, z). The plinth rests on the highest sidewalk row under it;
 * where the hill falls away, the footing continues down to the pavement, so nothing floats.
 */
export function buildFineLampPost(ctx: CityContext, x: number, z: number): void {
  const shape = (prototype ??= buildPrototype());
  const s = LAMP_VOXEL_SIZE_M;
  // Snapped to the 4 cm world lattice, so no cell centre falls on a 20 cm voxel boundary.
  const snap = (value: number, start: number): number => start + Math.round((value - (PLAN * s) / 2 - start) / s) * s;
  const corner: [number, number] = [snap(x, WORLD_ORIGIN[0]), snap(z, WORLD_ORIGIN[2])];
  /** Plan columns covered by the plinth, each with the first air row above the sidewalk. */
  const columns: Array<{ cx: number; cz: number; ground: number }> = [];
  for (let cz = 0; cz < PLAN; cz++)
    for (let cx = 0; cx < PLAN; cx++) {
      if (shape.getVoxel(cx, 0, cz) === 0) continue;
      columns.push({
        cx,
        cz,
        ground: Math.round(
          (surfaceElevation(corner[0] + (cx + 0.5) * s - ORIGIN_X, corner[1] + (cz + 0.5) * s - ORIGIN_Z) - WORLD_ORIGIN[1]) * CELLS_PER_METRE
        ),
      });
    }
  const datum = Math.max(...columns.map((column) => column.ground));
  const footing = (datum - Math.min(...columns.map((column) => column.ground))) * CELLS_PER_WORLD_VOXEL;

  const volume = new VoxelVolume(PLAN, shape.sy + footing, PLAN, s);
  for (let cz = 0; cz < PLAN; cz++) volume.data.set(shape.data.subarray(cz * PLAN * shape.sy, (cz + 1) * PLAN * shape.sy), PLAN * (footing + volume.sy * cz));
  for (const { cx, cz, ground } of columns) for (let y = footing - (datum - ground) * CELLS_PER_WORLD_VOXEL; y < footing; y++) volume.setVoxel(cx, y, cz, IRON);

  const origin: Vec3 = [mm(corner[0]), mm(lowerY(datum) - footing * s), mm(corner[1])];
  ctx.world.architecturalDetails.push({ kind: 'lamp', origin, volume });
}
