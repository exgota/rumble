/**
 * Builds one house front from its design: walls, bays, windows, mouldings, cornice, entrance and
 * garage, and reports the openings the 20 cm structure behind it has to leave clear.
 */
import { VoxelMat } from '../shared/v4_protocol';
import type { BayDesign, FrontDesign, WindowDesign } from './facade_designs';
import {
  band,
  bayFacets,
  bracket,
  colonnette,
  dentils,
  flatFacet,
  FrontPlan,
  hood,
  panelFrame,
  sashWindow,
  slab,
  wallShell,
  type Facade,
  type Facet,
  type Hanging,
} from './facade_elements';
import { baseVents, baseWall, entranceDoorway, entranceStairs, garageDoor, OPENING_HALF_WIDTH, type GroundRow } from './facade_entrance';
import { BAY_PROJECTION, FacadeGrid, PROJECTION_MAX, PROJECTION_MIN, WALL_FACE } from './facade_grid';
import { hash3 } from './noise';

/** 3.4 m storey pitch and first floor to roof, matching the 20 cm structure behind. */
const STOREY = 51;
const ROOF_ABOVE_FIRST_FLOOR = 162;
/** Highest row of the cornice above the roof line. */
const CORNICE_RISE = 17;
/** Corner boards, hoods and cornice returns reach this far past an exposed corner. */
const CORNER_OVERHANG = 9;
const SILL_HEIGHT = 12;

export interface LotFrame {
  /** Lot width in fine cells. */
  width: number;
  /** First floor row. */
  floor: number;
  ground: GroundRow;
  direction: 1 | -1;
  /** The downhill side wall faces a cross street. */
  exposedLow: boolean;
  seed: number;
}

export interface Opening {
  u0: number;
  u1: number;
  v0: number;
  v1: number;
}

export interface ComposedFront {
  grid: FacadeGrid;
  openings: Opening[];
}

export function composeFront(design: FrontDesign, lot: LotFrame): ComposedFront {
  const { width, floor, ground } = lot;
  const floorLine = (n: number): number => floor + n * STOREY;
  const roof = floor + ROOF_ABOVE_FIRST_FLOOR;
  const uStart = lot.exposedLow ? -CORNER_OVERHANG : 0;
  let lowest = floor;
  for (let u = 0; u < width; u++) lowest = Math.min(lowest, ground(u));
  const crestRise = design.crest ? Math.round(design.crest.halfWidth * 0.55) + 4 : 0;
  const grid = new FacadeGrid(uStart, width, lowest, roof + CORNICE_RISE + crestRise, lot.direction);

  const bayBottom = (bay: BayDesign): number => floorLine(bay.firstFloor) - 6;
  const bayTop = (bay: BayDesign): number => (bay.lastFloor === 2 ? roof + CORNICE_RISE : floorLine(bay.lastFloor + 1) + 1);
  const plan = new FrontPlan(width, design.bays.map((bay) => ({ u0: bay.u0, width: bay.width, vBottom: bayBottom(bay), vTop: bayTop(bay) })));
  const facade: Facade = { grid, plan, palette: design.palette, seed: lot.seed };
  const { trim } = design.palette;
  const openings: Opening[] = [];
  const room = (key: number): { lit: boolean; hanging: Hanging } => {
    const pick = hash3(key, 7, 19, lot.seed);
    return {
      lit: hash3(key, 3, 23, lot.seed) < 0.24,
      hanging: pick < 0.4 ? 'drapes' : pick < 0.68 ? 'blind' : 'none',
    };
  };

  baseWall(facade, 0, width, floor, ground);
  wallShell(facade, 0, width, floor, roof, floor);
  for (const bay of design.bays) wallShell(facade, bay.u0, bay.u0 + bay.width, bayBottom(bay), floor, floor);

  // ------------------------------------------------------------------ bay floors and soffits
  for (const bay of design.bays) {
    for (let n = bay.firstFloor; n <= bay.lastFloor; n++) {
      const line = floorLine(n);
      const soffit = n === bay.firstFloor;
      for (let u = bay.u0; u < bay.u0 + bay.width; u++) {
        const f = plan.front(u, line - 1);
        for (let v = line - 6; v < line; v++)
          for (let p = 0; p < f - 2; p++) grid.set(u, v, p, soffit ? trim : VoxelMat.WoodPlank);
      }
    }
    // Ceiling over the top bay room.
    const ceiling = bay.lastFloor === 2 ? roof : floorLine(bay.lastFloor + 1) - 6;
    for (let u = bay.u0; u < bay.u0 + bay.width; u++) {
      const f = plan.front(u, ceiling);
      for (let v = ceiling; v < ceiling + 2; v++) for (let p = 0; p <= f; p++) grid.set(u, v, p, VoxelMat.RoofSlate);
    }
    // Moulded corbel under the bay; scrolled brackets where no garage lintel is below.
    const bottom = bayBottom(bay);
    const overGarage = bay.firstFloor === 0 && design.garage && bay.u0 < design.garage[1] && bay.u0 + bay.width > design.garage[0];
    for (let step = 1; step <= (overGarage ? 2 : 3); step++)
      for (let u = bay.u0; u < bay.u0 + bay.width; u++) {
        const reach = plan.front(u, bottom) - step * 3;
        for (let p = WALL_FACE + 1; p <= reach; p++) grid.set(u, bottom - step, p, trim);
      }
    if (!overGarage) {
      for (const u of [bay.u0 + 8, bay.u0 + bay.width - 11]) bracket(facade, u, bottom - 9, 3, [2, 3, 3, 4, 5, 7, 8, 9, 10], trim);
    }
  }

  // ------------------------------------------------------------------ bay windows
  design.bays.forEach((bay, bayIndex) => {
    const [low, front, high] = bayFacets(bay.u0, bay.width);
    for (let n = bay.firstFloor; n <= bay.lastFloor; n++) {
      const line = floorLine(n);
      const v0 = line + SILL_HEIGHT;
      const height = n === 2 ? 34 : 30;
      const head = v0 + height;
      openings.push({ u0: bay.u0 + 3, u1: bay.u0 + bay.width - 3, v0: line, v1: head + 2 });
      const spec = (key: number) => ({ v0, height, casing: 2, ...room(key) });
      for (const [side, facet] of [low, high].entries())
        sashWindow(facade, facet, { s0: 3, width: 7, ...spec(bayIndex * 100 + n * 10 + side) });
      const run = front.length;
      if (run >= 40) {
        const each = Math.floor((run - 16) / 2);
        sashWindow(facade, front, { s0: 6, width: each, ...spec(bayIndex * 100 + n * 10 + 2) });
        sashWindow(facade, front, { s0: run - 6 - each, width: each, ...spec(bayIndex * 100 + n * 10 + 3) });
      } else sashWindow(facade, front, { s0: 6, width: run - 12, ...spec(bayIndex * 100 + n * 10 + 2) });
      colonnette(facade, front, 1, v0, head + 2);
      colonnette(facade, front, run - 3, v0, head + 2);
      // Spandrel panels between the string course and the sill.
      panelFrame(facade, low, 2, low.length - 1, line + 2, line + 9);
      panelFrame(facade, high, 2, high.length - 1, line + 2, line + 9);
      panelFrame(facade, front, 3, run - 3, line + 2, line + 9);
      // Continuous sill course round the bay.
      band(facade, bay.u0, bay.u0 + bay.width, v0 - 1, v0, 1, trim);
    }
  });

  // ------------------------------------------------------------------ flat wall windows
  const flatWindow = (window: WindowDesign, index: number): void => {
    const line = floorLine(window.floor);
    const v0 = line + SILL_HEIGHT;
    const height = window.floor === 2 ? 32 : window.floor === 0 ? 27 : 30;
    const face = flatFacet(0, width);
    const lights = window.pair ? [window.centre - 15, window.centre + 2] : [window.centre - 8];
    const each = window.pair ? 13 : 16;
    lights.forEach((s0, n) => {
      sashWindow(facade, face, { s0, width: each, v0, height, ...room(900 + index * 4 + n) });
      openings.push({ u0: s0, u1: s0 + each, v0, v1: v0 + height });
    });
    const from = lights[0] - 2;
    const to = lights[lights.length - 1] + each + 2;
    hood(facade, face, from, to, v0 + height + 2, window.hood);
    if (window.pair) colonnette(facade, face, window.centre - 1, v0, v0 + height + 2);
    if (window.floor > 0) panelFrame(facade, face, from, to, line + 2, line + 9);
  };
  design.windows.forEach(flatWindow);

  // ------------------------------------------------------------------ string courses and corners
  for (const n of [1, 2]) {
    const line = floorLine(n);
    band(facade, uStart === 0 ? 0 : -2, width, line - 5, line - 4, 1, trim);
    dentils(facade, uStart === 0 ? 0 : -3, width, line - 4, line - 2, 3, trim);
    band(facade, uStart === 0 ? 0 : -3, width, line - 2, line - 1, 3, trim);
    band(facade, uStart === 0 ? 0 : -4, width, line - 1, line, 4, trim);
    band(facade, uStart === 0 ? 0 : -2, width, line, line + 1, 2, trim);
  }
  for (const u0 of [0, width - 4]) {
    const boards = flatFacet(u0, 4);
    slab(facade, boards, 0, 4, floor, roof - 10, 0, 2, trim);
    for (const n of [0, 1, 2]) {
      const line = floorLine(n);
      slab(facade, boards, 0, 4, line, line + 4, 0, 3, trim);
      const top = n === 2 ? roof - 10 : floorLine(n + 1) - 5;
      slab(facade, boards, 0, 4, top - 4, top, 0, 3, trim);
    }
  }

  // ------------------------------------------------------------------ cornice
  cornice(facade, design, uStart, width, roof);
  if (design.crest) crest(facade, design.crest.centre, design.crest.halfWidth, roof + CORNICE_RISE);

  // ------------------------------------------------------------------ ground storey
  const entrance = { ...design.entrance, floor };
  entranceDoorway(facade, entrance);
  openings.push({ u0: entrance.centre - OPENING_HALF_WIDTH - 3, u1: entrance.centre + OPENING_HALF_WIDTH + 3, v0: floor, v1: floor + 43 });
  entranceStairs(facade, entrance.centre, floor, ground);
  if (design.garage) garageDoor(facade, design.garage[0], design.garage[1], floor - 11, ground);
  baseVents(facade, design.vents, floor, ground);
  unifyHiddenBacks(facade);

  return { grid, openings };
}

/**
 * A cell whose only exposed face points back into the house is never seen from outside. Giving all of
 * them the wall colour lets the greedy mesher merge those faces instead of copying the front's trim.
 */
function unifyHiddenBacks({ grid, palette }: Facade): void {
  for (let u = grid.uStart; u < grid.uEnd; u++)
    for (let v = grid.vStart; v < grid.vEnd; v++)
      for (let p = PROJECTION_MIN; p <= PROJECTION_MAX; p++) {
        const material = grid.get(u, v, p);
        if (material === VoxelMat.Air || material === VoxelMat.GlassDark || material === VoxelMat.GlassWarmLit) continue;
        const backExposed = grid.get(u, v, p - 1) === VoxelMat.Air;
        const otherwiseBuried =
          grid.get(u - 1, v, p) !== VoxelMat.Air && grid.get(u + 1, v, p) !== VoxelMat.Air &&
          grid.get(u, v - 1, p) !== VoxelMat.Air && grid.get(u, v + 1, p) !== VoxelMat.Air &&
          grid.get(u, v, p + 1) !== VoxelMat.Air;
        if (backExposed && otherwiseBuried) grid.set(u, v, p, palette.wall);
      }
}

/** Architrave, panelled or garlanded frieze, dentils, scroll brackets, corona and parapet. */
function cornice(facade: Facade, design: FrontDesign, uStart: number, width: number, roof: number): void {
  const { grid, plan, palette } = facade;
  const { trim, frieze } = palette;
  const from = (reach: number): number => (uStart === 0 ? 0 : -reach);

  band(facade, from(1), width, roof - 10, roof - 9, 1, trim);
  band(facade, from(2), width, roof - 9, roof - 8, 2, trim);
  for (let u = 0; u < width; u++)
    for (let v = roof - 8; v < roof - 1; v++) {
      const f = plan.front(u, v);
      for (let p = f - 2; p <= f; p++) grid.set(u, v, p, frieze);
      grid.set(u, v, f + 1, VoxelMat.Air);
    }
  const proud = (u: number, v: number, material: number): void => {
    if (u >= 0 && u < width) grid.set(u, v, plan.front(u, v) + 1, material);
  };
  if (design.garland) {
    // Swags hung from rosettes, one every 14 cells.
    for (let u = 4; u < width - 4; u++) {
      const phase = ((u - 4) % 14) / 14;
      const sag = Math.round(3.4 * Math.sin(Math.PI * phase));
      proud(u, roof - 3 - sag, trim);
      if (sag >= 2) proud(u, roof - 4 - sag, trim);
      if ((u - 4) % 14 === 0) for (let v = roof - 7; v < roof - 1; v++) proud(u, v, trim);
      if ((u - 4) % 14 === 1 || (u - 4) % 14 === 13) for (let v = roof - 4; v < roof - 2; v++) proud(u, v, trim);
    }
  } else {
    for (let u = 6; u + 11 < width - 4; u += 15)
      for (let s = u; s < u + 11; s++)
        for (let v = roof - 7; v < roof - 2; v++) if (s === u || s === u + 10 || v === roof - 7 || v === roof - 3) proud(s, v, trim);
  }
  band(facade, from(1), width, roof - 1, roof, 1, trim);
  dentils(facade, from(3), width, roof, roof + 2, 3, trim);
  band(facade, from(2), width, roof + 2, roof + 3, 2, trim);
  band(facade, from(1), width, roof + 3, roof + 8, 1, palette.panel);

  const { spacing, paired } = design.brackets;
  const count = Math.max(1, Math.round((width - 6) / spacing));
  for (let n = 0; n <= count; n++) {
    const u = Math.round((n * (width - 3)) / count);
    const columns = paired ? [u - 2, u + 2] : [u];
    for (const column of columns)
      if (column >= 0 && column + 2 < width) bracket(facade, column, roof + 2, paired ? 2 : 3, [2, 2, 3, 4, 5, 5], trim);
  }
  // Bays carry their own brackets at both arrises.
  for (const bay of design.bays) {
    if (bay.lastFloor !== 2) continue;
    for (const u of [bay.u0 + BAY_PROJECTION - 1, bay.u0 + bay.width - BAY_PROJECTION - 2])
      bracket(facade, u, roof + 2, 3, [2, 2, 3, 4, 5, 5], trim);
  }
  band(facade, from(6), width, roof + 8, roof + 10, 6, trim);
  band(facade, from(7), width, roof + 10, roof + 11, 7, trim);
  band(facade, from(5), width, roof + 11, roof + 12, 5, VoxelMat.RoofSlate);
  wallShell(facade, 0, width, roof + 12, roof + 16, roof + 12);
  band(facade, from(1), width, roof + 16, roof + 17, 1, trim);
}

function crest(facade: Facade, centre: number, halfWidth: number, base: number): void {
  const { palette } = facade;
  const face: Facet = flatFacet(centre - halfWidth, 2 * halfWidth);
  const rise = Math.round(halfWidth * 0.55);
  slab(facade, face, 0, 2 * halfWidth, base - 1, base + 1, -2, 3, palette.trim);
  for (let s = 0; s < 2 * halfWidth; s++) {
    const height = Math.ceil((Math.min(s + 1, 2 * halfWidth - s) / halfWidth) * rise);
    for (let t = 1; t <= height; t++) {
      const raking = t > height - 2;
      slab(facade, face, s, s + 1, base + t, base + t + 1, -2, raking ? 3 : 1, raking ? palette.trim : palette.panel);
    }
  }
  for (let du = -3; du <= 3; du++)
    for (let dv = -3; dv <= 3; dv++)
      if (Math.abs(du) + Math.abs(dv) <= 3 && Math.abs(du) + Math.abs(dv) >= 2)
        slab(facade, face, halfWidth + du, halfWidth + du + 1, base + 5 + dv, base + 6 + dv, 1, 2, palette.trim);
  slab(facade, face, halfWidth - 1, halfWidth + 1, base + rise, base + rise + 4, -1, 2, palette.trim);
}
