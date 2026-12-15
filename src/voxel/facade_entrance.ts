/**
 * Ground storey of a house front: raised base, panelled garage door, stone stairs with brick or
 * stone cheek walls and a slender handrail, and the recessed entrance under an arched hood or a
 * pedimented portico.
 *
 * Stairs rise 20 cm per step on 27 cm treads, inside the 36 cm step limit of the player controller.
 */
import { VoxelMat } from '../shared/v4_protocol';
import { flatFacet, slab, type Facade } from './facade_elements';
import { PROJECTION_MAX, PROJECTION_MIN, WALL_FACE } from './facade_grid';
import { hash3 } from './noise';

/** First air row of the pavement or lot under column u. */
export type GroundRow = (u: number) => number;

export const OPENING_HALF_WIDTH = 10;
const SPRING_HEIGHT = 30;
const CROWN_HEIGHT = SPRING_HEIGHT + OPENING_HALF_WIDTH;
const STAIR_HALF_WIDTH = 12;
const CHEEK_WIDTH = 4;
/** Half width of the stairs with their cheek walls and newels. */
export const STAIR_REACH = STAIR_HALF_WIDTH + CHEEK_WIDTH + 1;
const RISER = 3;
const TREAD = 4;

export interface EntranceSpec {
  centre: number;
  /** Entrance floor row: everything below it is solid. */
  floor: number;
  style: 'arch' | 'portico';
  /** Cusped inner arch. */
  cusped?: boolean;
}

// ------------------------------------------------------------------------------------- base storey

export function baseWall(facade: Facade, u0: number, u1: number, floor: number, ground: GroundRow): void {
  const { grid, palette, seed } = facade;
  const brick = palette.base === VoxelMat.BrickRed || palette.base === VoxelMat.BrickWarm;
  for (let u = u0; u < u1; u++) {
    const g = ground(u);
    for (let v = g; v < floor - 5; v++) {
      const course = brick ? v : Math.floor((floor - v) / 5);
      const block = brick ? Math.floor((2 * u + 3 * (v & 1)) / 6) : Math.floor((u + 6 * (course & 1)) / 12);
      const material = hash3(block, course, 11, seed) < (brick ? 0.3 : 0.35) ? palette.baseVariation : palette.base;
      // Dressed stone carries a recessed joint between courses; brick stays flush.
      const face = !brick && (floor - v) % 5 === 0 ? WALL_FACE - 1 : WALL_FACE;
      for (let p = 0; p <= face; p++) grid.set(u, v, p, material);
    }
    // Water table where the base meets the first floor.
    for (let v = Math.max(g, floor - 5); v < floor; v++) {
      const reach = v === floor - 2 ? 3 : v === floor - 1 || v === floor - 3 ? 2 : 1;
      for (let p = 0; p <= WALL_FACE + reach; p++) grid.set(u, v, p, palette.trim);
    }
  }
}

/** Iron vent grilles low in the base, where it is tall enough to carry them. */
export function baseVents(facade: Facade, columns: readonly number[], floor: number, ground: GroundRow): void {
  const { grid, palette } = facade;
  for (const u0 of columns) {
    const v0 = ground(u0 + 7) + 4;
    if (v0 + 10 > floor - 6) continue;
    for (let u = u0; u < u0 + 8; u++)
      for (let v = v0; v < v0 + 6; v++) {
        const edge = u === u0 || u === u0 + 7 || v === v0 || v === v0 + 5;
        grid.set(u, v, WALL_FACE + 1, edge ? palette.trim : VoxelMat.Air);
        grid.set(u, v, WALL_FACE, edge ? palette.trim : u % 2 === 0 ? VoxelMat.MetalGunmetal : VoxelMat.Air);
        grid.set(u, v, WALL_FACE - 1, VoxelMat.DummyBlack);
      }
  }
}

/** Sectional timber garage door with raised panels, a row of lights and a moulded surround. */
export function garageDoor(facade: Facade, u0: number, u1: number, top: number, ground: GroundRow): void {
  const { grid, palette } = facade;
  const { trim, door, doorPanel } = palette;
  const width = u1 - u0;
  for (let u = u0; u < u1; u++)
    for (let v = ground(u); v < top; v++) {
      for (let p = 0; p <= WALL_FACE + 5; p++) grid.set(u, v, p, VoxelMat.Air);
      const column = Math.floor(((u - u0) * 4) / width);
      const left = u0 + Math.ceil((column * width) / 4);
      const right = u0 + Math.ceil(((column + 1) * width) / 4) - 1;
      const fromTop = (top - 1 - v) % 8;
      const stile = u <= left || u >= right;
      const rail = fromTop === 0 || fromTop === 7;
      const lite = top - 1 - v > 0 && top - 1 - v < 7 && !stile;
      grid.set(u, v, 0, lite ? VoxelMat.GlassDark : door);
      if (stile || rail) grid.set(u, v, 1, doorPanel);
    }
  for (let u = u0 - 3; u < u1 + 3; u++) {
    const jamb = u < u0 || u >= u1;
    for (let v = jamb ? ground(u) : top; v < top + 3; v++) for (let p = 0; p <= WALL_FACE + 2; p++) grid.set(u, v, p, trim);
  }
  for (let u = u0 - 4; u < u1 + 4; u++) for (let p = 0; p <= WALL_FACE + 3; p++) grid.set(u, top + 3, p, trim);
  const middle = Math.floor((u0 + u1) / 2);
  for (let u = middle - 2; u < middle + 2; u++) for (let v = top - 1; v < top + 4; v++) grid.set(u, v, WALL_FACE + 4, trim);
}

// ------------------------------------------------------------------------------------- stairs

export function entranceStairs(facade: Facade, centre: number, floor: number, ground: GroundRow): void {
  const { grid, palette } = facade;
  let lowest = floor;
  for (let u = centre - STAIR_REACH; u < centre + STAIR_REACH; u++) lowest = Math.min(lowest, ground(u));
  const risers = Math.max(1, Math.ceil((floor - lowest) / RISER));
  const landingEdge = PROJECTION_MAX + 1 - TREAD * (risers - 1);
  const surface = (p: number): number => (p < landingEdge ? floor : floor - RISER * (Math.floor((p - landingEdge) / TREAD) + 1));
  // Nothing is placed inside the pavement, or behind p = 0 under the entrance floor, where the
  // 20 cm floor structure already stands.
  const set = (u: number, v: number, p: number, material: number): void => {
    if (v >= ground(u) && (p >= 0 || v >= floor)) grid.set(u, v, p, material);
  };

  for (let u = centre - STAIR_HALF_WIDTH; u < centre + STAIR_HALF_WIDTH; u++)
    for (let p = -4; p <= PROJECTION_MAX; p++) {
      const top = surface(p);
      // The upper treads cut into the base wall and its water table.
      if (p >= 0) for (let v = top; v < floor; v++) grid.set(u, v, p, VoxelMat.Air);
      for (let v = ground(u); v < top; v++) set(u, v, p, VoxelMat.Sidewalk);
      // Projecting stone nosing over the next riser down.
      if (p >= landingEdge && (p - landingEdge) % TREAD === 0) {
        const tread = surface(p - 1) - 1;
        if (tread >= ground(u)) set(u, tread, p, VoxelMat.TransamericaStone);
      }
    }

  const newelFrom = PROJECTION_MAX - 5;
  for (const side of [-1, 1] as const) {
    const inner = side < 0 ? centre - STAIR_HALF_WIDTH - 1 : centre + STAIR_HALF_WIDTH;
    const column = (t: number): number => inner + side * t;
    for (let t = 0; t < CHEEK_WIDTH; t++) {
      const u = column(t);
      for (let p = 0; p < newelFrom; p++) {
        const top = surface(p) + 8;
        for (let v = ground(u); v < top - 2; v++) set(u, v, p, palette.base);
        for (let v = Math.max(ground(u), top - 2); v < top; v++) set(u, v, p, VoxelMat.TransamericaStone);
      }
    }
    // Stone coping laps one cell outward.
    for (let p = WALL_FACE + 1; p < newelFrom; p++) set(column(CHEEK_WIDTH), surface(p) + 7, p, VoxelMat.TransamericaStone);
    // Square newel pier with a moulded cap at the pavement.
    const newelTop = surface(newelFrom) + 8;
    for (let t = -1; t <= CHEEK_WIDTH; t++) {
      const u = column(t);
      const core = t >= 0 && t < CHEEK_WIDTH;
      for (let p = newelFrom; p <= PROJECTION_MAX; p++) {
        if (core && p < PROJECTION_MAX) for (let v = ground(u); v < newelTop; v++) set(u, v, p, palette.base);
        for (let v = newelTop; v < newelTop + 2; v++) set(u, v, p, VoxelMat.TransamericaStone);
        if (core && p > newelFrom && p < PROJECTION_MAX) set(u, newelTop + 2, p, VoxelMat.TransamericaStone);
      }
    }
    // Iron handrail on slender posts, one metre above the treads.
    const rail = column(-1);
    let previous = surface(1) + 15;
    for (let p = 1; p < PROJECTION_MAX; p++) {
      const row = surface(p) + 15;
      for (let v = Math.min(row, previous); v <= Math.max(row, previous); v++) set(rail, v, p, VoxelMat.MetalGunmetal);
      if (p % 6 === 1 || p === PROJECTION_MAX - 1) {
        for (let v = surface(p); v < row; v++) set(rail, v, p, VoxelMat.MetalGunmetal);
        set(rail, row + 1, p, VoxelMat.MetalBrass);
      }
      previous = row;
    }
  }
}

// ------------------------------------------------------------------------------------- doorway

export function entranceDoorway(facade: Facade, spec: EntranceSpec): void {
  const { grid, palette } = facade;
  const { trim, door, doorPanel } = palette;
  const { centre, floor, style } = spec;
  const arched = style === 'arch';
  const spring = floor + SPRING_HEIGHT;
  const crown = floor + CROWN_HEIGHT;
  const half = OPENING_HALF_WIDTH;
  /** Cells outside the clear opening; negative inside it. */
  const outside = (u: number, v: number): number => {
    const dx = u + 0.5 - centre;
    if (!arched) return Math.max(Math.abs(dx) - half, v + 0.5 - crown);
    return (v < spring ? Math.abs(dx) : Math.hypot(dx, v + 0.5 - spring)) - half;
  };

  for (let u = centre - half - 5; u < centre + half + 5; u++)
    for (let v = floor; v < crown + 5; v++) {
      const d = outside(u, v);
      const dx = u + 0.5 - centre;
      if (d < 0) {
        for (let p = PROJECTION_MIN; p <= PROJECTION_MAX; p++) grid.set(u, v, p, VoxelMat.Air);
        // Door, side lights and transom at the back of the recess.
        const leaf = Math.abs(dx) < 7;
        const head = floor + 32;
        if (v < head && leaf) {
          grid.set(u, v, -5, door);
          grid.set(u, v, -4, door);
          const across = Math.abs(dx) - 0.5;
          const up = v - floor;
          const field = across >= 1 && across <= 4 && ((up >= 3 && up <= 12) || (up >= 16 && up <= 28));
          const border = field && (across === 1 || across === 4 || up === 3 || up === 12 || up === 16 || up === 28);
          if (border) grid.set(u, v, -3, doorPanel);
          if (Math.abs(dx) < 0.6) grid.set(u, v, -3, trim);
        } else if (v === head || v === head + 1 || (v < head && Math.abs(dx) < 8)) {
          for (let p = -5; p <= -3; p++) grid.set(u, v, p, trim);
        } else {
          grid.set(u, v, -5, v > head ? VoxelMat.GlassWarmLit : VoxelMat.GlassDark);
          const muntin = v > head ? Math.abs(Math.abs(dx) - 4.5) < 0.6 || Math.abs(dx) < 0.6 : (v - floor) % 9 === 0;
          if (muntin) grid.set(u, v, -4, trim);
        }
      } else if (d < 2) {
        // Jambs and soffit of the recess.
        for (let p = -5; p <= WALL_FACE; p++) grid.set(u, v, p, trim);
      }
    }
  // Brass knob and letter plate.
  grid.set(centre + 4, floor + 14, -3, VoxelMat.MetalBrass);
  grid.set(centre + 4, floor + 15, -3, VoxelMat.MetalBrass);
  for (let u = centre - 3; u < centre; u++) grid.set(u, floor + 14, -3, VoxelMat.MetalBrass);

  if (arched) archedSurround(facade, spec, outside);
  else portico(facade, spec);
}

function archedSurround(facade: Facade, spec: EntranceSpec, outside: (u: number, v: number) => number): void {
  const { grid, palette } = facade;
  const { trim, panel } = palette;
  const { centre, floor } = spec;
  const spring = floor + SPRING_HEIGHT;
  const crown = floor + CROWN_HEIGHT;
  const half = OPENING_HALF_WIDTH;

  // Moulded archivolt and carved spandrels.
  for (let u = centre - half - 3; u < centre + half + 3; u++)
    for (let v = spring; v < crown + 4; v++) {
      const d = outside(u, v);
      if (d < 0) continue;
      const reach = d < 1.2 ? 2 : d < 2.6 ? 1 : d < 3.8 ? 3 : 0;
      grid.set(u, v, WALL_FACE, reach ? trim : panel);
      for (let p = WALL_FACE + 1; p <= WALL_FACE + reach; p++) grid.set(u, v, p, trim);
      if (reach === 0) grid.set(u, v, WALL_FACE + 1, VoxelMat.Air);
    }
  for (const side of [-1, 1] as const) {
    const cu = centre + side * (half - 1) - (side < 0 ? 1 : 0);
    const cv = crown - 2;
    for (let du = -2; du <= 2; du++)
      for (let dv = -2; dv <= 2; dv++)
        if (Math.abs(du) + Math.abs(dv) <= 2 && outside(cu + du, cv + dv) >= 3.8)
          grid.set(cu + du, cv + dv, WALL_FACE + (du === 0 && dv === 0 ? 2 : 1), trim);
  }
  // Keystone.
  for (let u = centre - 2; u < centre + 2; u++)
    for (let v = crown - 1; v < crown + 4; v++) for (let p = WALL_FACE; p <= WALL_FACE + (v > crown ? 5 : 4); p++) grid.set(u, v, p, trim);
  if (spec.cusped) {
    // Cusps hanging inside the arch, spaced round the curve. Each is rastered from the archivolt to
    // its tip in single face-to-face steps, so none of it floats.
    for (let n = 1; n < 10; n++) {
      const angle = (n * Math.PI) / 10;
      const cell = (radius: number): [number, number] =>
        [Math.floor(centre + Math.cos(angle) * radius), Math.floor(spring + Math.sin(angle) * radius)];
      let [u, v] = cell(half + 0.6);
      const [tipU, tipV] = cell(half - 1.8);
      for (;;) {
        for (let p = WALL_FACE - 1; p <= WALL_FACE + 1; p++) grid.set(u, v, p, trim);
        if (u === tipU && v === tipV) break;
        if (Math.abs(tipU - u) >= Math.abs(tipV - v)) u += Math.sign(tipU - u);
        else v += Math.sign(tipV - v);
      }
    }
  }

  for (const side of [-1, 1] as const) {
    const u0 = side < 0 ? centre - half - 6 : centre + half + 2;
    // Fluted pilaster on a plinth, with a two-step capital.
    for (let u = u0 - 1; u < u0 + 5; u++) {
      const shaft = u >= u0 && u < u0 + 4;
      const flute = u === u0 + 1 || u === u0 + 2;
      for (let v = floor; v < spring; v++) {
        const plinth = v < floor + 4;
        const capital = v >= spring - 3;
        if (!shaft && !plinth && !capital) continue;
        const reach = plinth ? (v < floor + 3 ? 4 : 3) : capital ? (v === spring - 1 ? 5 : 4) : flute && v > floor + 5 && v < spring - 5 ? 2 : 3;
        for (let p = WALL_FACE; p <= WALL_FACE + reach; p++) grid.set(u, v, p, trim);
      }
    }
    // Console bracket carrying the hood.
    for (let v = spring; v < crown + 4; v++) {
      const t = (v - spring) / (crown + 3 - spring);
      const reach = v < spring + 3 ? 4 : 2 + Math.round(t * t * 6);
      for (let u = u0; u < u0 + 4; u++) {
        const rib = u === u0 + 1 || u === u0 + 2;
        for (let p = WALL_FACE; p <= WALL_FACE + (rib ? reach : reach - 1); p++) grid.set(u, v, p, trim);
      }
    }
  }
  // Entablature and hood.
  const u0 = centre - half - 8;
  const u1 = centre + half + 8;
  const rows: ReadonlyArray<[number, number, number]> = [[0, 3, 0], [1, 2, 1], [2, 7, 0], [3, 8, -1], [4, 6, 0], [5, 4, 0]];
  for (const [row, reach, inset] of rows)
    for (let u = u0 - (inset < 0 ? 1 : 0) + (inset > 0 ? 1 : 0); u < u1 + (inset < 0 ? 1 : 0) - (inset > 0 ? 1 : 0); u++) {
      const n = row === 2 && (u - u0) % 3 === 2 ? 3 : reach;
      for (let p = WALL_FACE; p <= WALL_FACE + n; p++) grid.set(u, crown + 4 + row, p, trim);
    }
}

/** Two slender columns standing on the cheek walls, carrying a pedimented porch roof. */
function portico(facade: Facade, spec: EntranceSpec): void {
  const { grid, palette } = facade;
  const { trim, panel } = palette;
  const { centre, floor } = spec;
  const crown = floor + CROWN_HEIGHT;
  const half = OPENING_HALF_WIDTH;
  const face = flatFacet(0, 0);
  // Door casing.
  slab(facade, face, centre - half - 3, centre - half, floor, crown + 3, 0, 2, trim);
  slab(facade, face, centre + half, centre + half + 3, floor, crown + 3, 0, 2, trim);
  slab(facade, face, centre - half, centre + half, crown, crown + 3, 0, 2, trim);

  const front = 13;
  for (const side of [-1, 1] as const) {
    const u = side < 0 ? centre - STAIR_HALF_WIDTH - 4 : centre + STAIR_HALF_WIDTH + 1;
    // Plinth down to the cheek wall, then a turned shaft between moulded base and capital.
    for (let v = floor; v < crown + 1; v++) {
      const block = v < floor + 9 || v >= crown - 2;
      const collar = v === floor + 10 || v === crown - 4;
      for (let du = -1; du < 4; du++)
        for (let dp = -1; dp < 4; dp++) {
          const inShaft = du >= 0 && du < 3 && dp >= 0 && dp < 3 && !(du !== 1 && dp !== 1 && !block);
          const inBlock = block || collar;
          if (inShaft || (inBlock && (collar || v < floor + 2 || v >= crown - 1 || (du >= 0 && du < 3 && dp >= 0 && dp < 3))))
            grid.set(u + du, v, front - 3 + dp, trim);
        }
    }
    // Matching pilaster against the wall.
    slab(facade, face, u, u + 3, floor, crown + 1, 0, 3, trim);
  }

  const u0 = centre - STAIR_HALF_WIDTH - 5;
  const u1 = centre + STAIR_HALF_WIDTH + 5;
  // Architrave, frieze, dentils and cornice; the porch ceiling stays open behind them.
  for (let u = u0; u < u1; u++)
    for (let p = WALL_FACE; p <= front + 1; p++) {
      const nose = p >= front - 2 || u < u0 + 4 || u >= u1 - 4;
      if (nose) {
        grid.set(u, crown + 1, p, trim);
        grid.set(u, crown + 2, p, trim);
        grid.set(u, crown + 3, p, panel);
        grid.set(u, crown + 4, p, (u + p) % 3 < 2 ? trim : panel);
      }
      grid.set(u, crown + 5, p, trim);
    }
  for (let u = u0 - 1; u < u1 + 1; u++) for (let p = WALL_FACE; p <= front + 3; p++) grid.set(u, crown + 6, p, trim);
  // Triangular pediment with raking cornice.
  const span = u1 - u0 + 2;
  for (let u = u0 - 1; u < u1 + 1; u++) {
    const fromEdge = Math.min(u - (u0 - 1), u1 - u);
    const height = Math.round((fromEdge / (span / 2)) * 9);
    for (let t = 0; t <= height; t++) {
      const raking = t >= height - 1;
      for (let p = WALL_FACE; p <= front + (raking ? 2 : -1); p++) grid.set(u, crown + 7 + t, p, raking ? (t === height ? VoxelMat.RoofSlate : trim) : panel);
    }
  }
  for (let du = -2; du <= 2; du++)
    for (let dv = -2; dv <= 2; dv++) if (Math.abs(du) + Math.abs(dv) <= 2) grid.set(centre + du, crown + 10 + dv, front, trim);
}
