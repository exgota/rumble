/**
 * Painted Ladies Victorian house builder at 0.2 m micro-voxel scale (the hero content of the
 * Upper California St canyon).
 *
 * Every house faces +X or -X and is built in a lot-local frame:
 *   u = cells along the frontage, increasing uphill (+Z); u = 0 is the downhill lot edge.
 *   a = cells into the lot from the frontage line (a = 0 touches the sidewalk).
 *   j = absolute world cell row.
 * World cell = (frontI + dir * a, j, k0 + u).
 *
 * Construction (for destruction): 1-cell plaster skin, 1-cell stud layer (WoodStud every other
 * cell, 0.4 m on centre, with sole/top plates at every floor line), 1-cell PlasterCream interior
 * skin. Floors are a WoodPlank slab over WoodStud joists every other cell. Interiors are hollow
 * rooms with partitions and simple furniture, so a blasted facade exposes framing and rooms.
 */
import { VoxelMat } from '../shared/v4_protocol';
import type { HouseStyle, VictorianHouseInfo } from './city_layout';
import { CityContext, edgeI, edgeK, lowerY, mm } from './city_grid';
import { SF_WORLD_BOUNDS } from '../shared/v4_protocol';

export type VictorianStyle = Exclude<HouseStyle, 'commercial'>;
export type ExposedSide = 'none' | 'low' | 'high';

export interface VictorianLotSpec {
  style: VictorianStyle;
  street: VictorianHouseInfo['street'];
  /** Frontage line x (metres, signed). */
  frontX: number;
  /** +1 when the lot extends toward +X from the frontage, -1 toward -X. */
  dir: 1 | -1;
  zMin: number;
  zMax: number;
  depthM: number;
  /** Side wall facing a cross street (u = 0 is the downhill side). */
  exposed: ExposedSide;
  plaster: VoxelMat;
  accent: VoxelMat;
  trim: VoxelMat;
  garage: boolean;
  /** Reduced detail skips furniture (back rows). */
  detail: 'full' | 'reduced';
  /** Turret on the exposed corner (corner_tower style only). */
  turret: boolean;
}

/** Storey pitch: 3.4 m. */
export const STOREY_CELLS = 17;
/** First floor sits 1.2 m above the highest ground of the lot. */
export const RAISE_CELLS = 6;
/** Facade setback from the frontage line (1.6 m): room for bays, planters and stoops. */
export const SETBACK_CELLS = 8;
const REAR_YARD_CELLS = 6;
/** Roof deck top above the first floor top (3 storeys, taller top storey + frieze zone). */
const ROOF_ABOVE_FIRST_FLOOR = 54;
const PORCH_WIDTH = 11;
const PORCH_ALCOVE_DEPTH = 6;
const ANGLED_BAY_WIDTH = 17;
const SQUARE_BAY_WIDTH = 15;
const BAY_PROJECTION = 4;
const TURRET_RADIUS = 8;
const WINDOW_W = 5;
const WINDOW_H = 9;

const AIR = VoxelMat.Air;

const enum Plane {
  Front = 0,
  Back = 1,
  Low = 2,
  High = 3,
}

interface FacadeLayout {
  bay?: { u0: number; width: number; angled: boolean };
  porch?: { u0: number };
  turret?: { centreU: number };
  /** Flat sash windows per floor (index 0..2): start cell and width. */
  windows: { s0: number; w: number }[][];
}

export function buildVictorianHouse(ctx: CityContext, spec: VictorianLotSpec): VictorianHouseInfo {
  return new VictorianBuilder(ctx, spec).build();
}

class VictorianBuilder {
  readonly W: number;
  readonly D: number;
  readonly S = SETBACK_CELLS;
  readonly B: number;
  readonly k0: number;
  readonly frontI: number;
  readonly dir: number;
  readonly g: Int32Array;
  readonly gMax: number;
  readonly gMin: number;
  readonly jF1: number;
  readonly jR: number;
  /** Floor slab top rows: floors 1..3, then the roof deck / attic floor. */
  readonly slabTops: number[];
  readonly plaster: VoxelMat;
  readonly accent: VoxelMat;
  readonly trim: VoxelMat;
  readonly salt: number;
  topJ = 0;
  layout!: FacadeLayout;

  constructor(
    readonly ctx: CityContext,
    readonly spec: VictorianLotSpec,
  ) {
    this.k0 = edgeK(spec.zMin);
    this.W = edgeK(spec.zMax) - this.k0;
    this.D = Math.round(spec.depthM * 5);
    this.B = this.D - REAR_YARD_CELLS;
    this.dir = spec.dir;
    this.frontI = spec.dir > 0 ? edgeI(spec.frontX) : edgeI(spec.frontX) - 1;
    this.g = new Int32Array(this.W);
    let gMax = -1;
    let gMin = 1 << 30;
    for (let u = 0; u < this.W; u++) {
      const gu = ctx.terrain.ground(this.k0 + u);
      this.g[u] = gu;
      if (gu > gMax) gMax = gu;
      if (gu < gMin) gMin = gu;
    }
    this.gMax = gMax;
    this.gMin = gMin;
    this.jF1 = gMax + RAISE_CELLS;
    this.jR = this.jF1 + ROOF_ABOVE_FIRST_FLOOR;
    this.slabTops = [this.jF1, this.jF1 + STOREY_CELLS, this.jF1 + 2 * STOREY_CELLS, this.jR];
    this.plaster = spec.plaster;
    this.accent = spec.accent;
    this.trim = spec.trim;
    this.salt = ctx.nextBuildingId();
  }

  // ---------------------------------------------------------------- primitives

  put(u: number, a: number, j: number, v: number): void {
    this.ctx.world.set(this.frontI + this.dir * a, j, this.k0 + u, v);
    if (v !== AIR && j >= this.topJ) this.topJ = j + 1;
  }

  get(u: number, a: number, j: number): number {
    return this.ctx.world.get(this.frontI + this.dir * a, j, this.k0 + u);
  }

  putP(plane: Plane, s: number, d: number, j: number, v: number): void {
    switch (plane) {
      case Plane.Front:
        this.put(s, this.S + d, j, v);
        break;
      case Plane.Back:
        this.put(s, this.B - 1 - d, j, v);
        break;
      case Plane.Low:
        this.put(d, s, j, v);
        break;
      default:
        this.put(this.W - 1 - d, s, j, v);
    }
  }

  getP(plane: Plane, s: number, d: number, j: number): number {
    switch (plane) {
      case Plane.Front:
        return this.get(s, this.S + d, j);
      case Plane.Back:
        return this.get(s, this.B - 1 - d, j);
      case Plane.Low:
        return this.get(d, s, j);
      default:
        return this.get(this.W - 1 - d, s, j);
    }
  }

  hash(u: number, a: number, j: number, salt: number): number {
    return this.ctx.hash(this.frontI + this.dir * a, j, this.k0 + u, salt + this.salt * 977);
  }

  brick(u: number, a: number, j: number): VoxelMat {
    return this.hash(u, a, j, 17) < 0.3 ? VoxelMat.BrickWarm : VoxelMat.BrickRed;
  }

  isSlabRow(j: number): boolean {
    for (const t of this.slabTops) if (j === t - 1) return true;
    return false;
  }

  isJoistRow(j: number): boolean {
    for (const t of this.slabTops) if (j === t - 2) return true;
    return false;
  }

  ring(u: number, a: number): number {
    return Math.min(u, this.W - 1 - u, a - this.S, this.B - 1 - a);
  }

  /** Upper California St carries the close-range ornament; back rows stay plain. */
  get ornate(): boolean {
    return this.spec.street === 'california';
  }

  /** Contrasting inset colour for panels, legible even where the lot accent equals its siding. */
  get panel(): VoxelMat {
    if (this.accent !== this.plaster) return this.accent;
    if (this.plaster === VoxelMat.PlasterCream) return VoxelMat.PlasterOchre;
    if (this.plaster === VoxelMat.PlasterMint) return VoxelMat.PlasterTerracotta;
    return VoxelMat.PlasterCream;
  }

  get timberFramed(): boolean {
    return this.spec.detail === 'full' && this.W >= 30;
  }

  // ---------------------------------------------------------------- build

  build(): VictorianHouseInfo {
    const { spec } = this;
    this.layout = this.computeLayout();
    this.buildShell();
    if (this.timberFramed) this.buildTimberFraming();
    this.buildFoundation();
    this.buildYards();
    this.buildCornerBoards();
    this.buildBeltCourses(Plane.Front, 0, this.W);
    if (spec.exposed !== 'none') this.buildBeltCourses(spec.exposed === 'low' ? Plane.Low : Plane.High, this.S, this.B);

    if (spec.style === 'queen_anne') this.buildGableRoof();
    else this.buildFlatRoof();

    this.buildFacadeWindows();
    this.buildRearWindows();
    if (spec.exposed !== 'none') this.buildExposedSideWindows();
    const { bay, porch, turret } = this.layout;
    if (bay) {
      if (spec.garage) this.buildGarage(bay.u0, bay.width);
      else this.buildPlanter(bay.u0, bay.width);
      if (bay.angled) this.buildAngledBay(bay.u0);
      else this.buildSquareBay(bay.u0);
    }
    if (porch) this.buildPorch(porch.u0);
    if (turret) this.buildTurret(turret.centreU);
    this.buildInterior();
    this.buildRooftopStructures();
    return this.info();
  }

  computeLayout(): FacadeLayout {
    const { W, spec } = this;
    if (W < 30) {
      const s0 = Math.floor(W / 2) - 2;
      const row = [{ s0, w: WINDOW_W }];
      return { windows: [row, row, row] };
    }
    const angled = spec.style !== 'stick_eastlake';
    const bayW = angled ? ANGLED_BAY_WIDTH : SQUARE_BAY_WIDTH;
    let bay0 = 2;
    let porch0 = W - PORCH_WIDTH - 2;
    const downhillEntry = spec.street === 'california' && spec.zMin >= 44 && !spec.turret &&
      ((spec.dir < 0 && spec.zMin >= 62) || spec.dir > 0 && spec.zMin < 55);
    if (downhillEntry) {
      porch0 = 2;
      bay0 = W - bayW - 2;
    }
    let turret: FacadeLayout['turret'];
    if (spec.turret && spec.exposed === 'low') {
      turret = { centreU: TURRET_RADIUS + 0.5 };
      bay0 = 2 * TURRET_RADIUS + 3;
    } else if (spec.turret && spec.exposed === 'high') {
      turret = { centreU: W - TURRET_RADIUS - 0.5 };
      porch0 = bay0 + bayW + 3;
    }
    const bayWindows = [
      { s0: bay0 + 2, w: WINDOW_W },
      { s0: bay0 + bayW - 7, w: WINDOW_W },
    ];
    const porchWindow = { s0: porch0 + 3, w: WINDOW_W };
    const gapStart = downhillEntry ? porch0 + PORCH_WIDTH : bay0 + bayW;
    const gap = (downhillEntry ? bay0 : porch0) - gapStart;
    const narrow: { s0: number; w: number }[] = [];
    if (gap >= 18 && !turret && spec.street === 'california') {
      narrow.push({ s0: gapStart + 2, w: WINDOW_W }, { s0: gapStart + gap - WINDOW_W - 2, w: WINDOW_W });
    } else if (gap >= 6 && !turret) narrow.push({ s0: gapStart + 2, w: 2 });
    return {
      bay: { u0: bay0, width: bayW, angled },
      porch: { u0: porch0 },
      turret,
      windows: [[...narrow], [porchWindow, ...narrow], [...bayWindows, porchWindow, ...narrow]],
    };
  }

  /** Exterior walls (skin / studs / interior skin) plus floor slabs and joists. */
  buildShell(): void {
    const { W, S, B, jF1, jR } = this;
    for (let j = jF1 - 2; j < jR; j++) {
      const slab = this.isSlabRow(j);
      const joist = this.isJoistRow(j);
      for (let a = S; a < B; a++) {
        const frontBack = a - S === 1 || B - 1 - a === 1;
        for (let u = 0; u < W; u++) {
          const r = Math.min(u, W - 1 - u, a - S, B - 1 - a);
          let m: number = AIR;
          if (r === 0) m = this.plaster;
          else if (r === 1) {
            if (slab || joist) m = VoxelMat.WoodStud;
            else {
              const side = u === 1 || u === W - 2;
              if (frontBack && side) m = VoxelMat.WoodStud;
              else if (frontBack) m = (u & 1) === 0 ? VoxelMat.WoodStud : AIR;
              else m = (a & 1) === 0 ? VoxelMat.WoodStud : AIR;
            }
          } else if (r === 2) m = slab ? VoxelMat.WoodPlank : joist ? VoxelMat.WoodStud : VoxelMat.PlasterCream;
          else if (slab) m = VoxelMat.WoodPlank;
          else if (joist && (a & 1) === 0) m = VoxelMat.WoodStud;
          if (m !== AIR) this.put(u, a, j, m);
        }
      }
    }
  }

  /**
   * Members that outlast plaster in a blast: front-wall blocking, braces, jack studs and doubled
   * headers, plus deeper joists under each front-room ceiling. Openings are cut later.
   */
  buildTimberFraming(): void {
    const { W, S, B } = this;
    const { windows, bay } = this.layout;
    const stud = VoxelMat.WoodStud;
    const wall = S + 1;
    for (let n = 0; n < 3; n++) {
      const jf = this.slabTops[n];
      const joistRow = this.slabTops[n + 1] - 2;
      const head = jf + 4 + WINDOW_H;
      for (let u = 2; u < W - 2; u++) this.put(u, wall, jf + 8, stud);
      for (let h = 0; h < joistRow - jf; h++) {
        this.put(2 + h, wall, jf + h, stud);
        this.put(W - 3 - h, wall, jf + h, stud);
      }
      for (const { s0, w } of windows[n]) {
        for (let u = s0 - 1; u <= s0 + w; u++) for (let j = head; j < head + 2; j++) this.put(u, wall, j, stud);
        for (const u of [s0 - 1, s0 + w]) for (let j = jf; j < head; j++) this.put(u, wall, j, stud);
      }
      if (bay) for (let u = bay.u0; u < bay.u0 + bay.width; u++) for (let j = head; j < head + 2; j++) this.put(u, wall, j, stud);
      // Deeper joists only across the front rooms that shear off; hidden framing is not free to mesh.
      for (let a = S + 4; a <= S + 20; a += 4) for (let u = 3; u < W - 3; u++) this.put(u, a, joistRow - 1, stud);
    }
  }

  /** Brick foundation from the sloped ground up to the first floor joists. */
  buildFoundation(): void {
    const { W, S, B, jF1 } = this;
    for (let a = S; a < B; a++)
      for (let u = 0; u < W; u++) {
        if (this.ring(u, a) > 1) continue;
        for (let j = this.g[u]; j < jF1 - 2; j++) this.put(u, a, j, this.brick(u, a, j));
      }
    // Water table: a protruding brick course where the foundation meets the siding.
    for (let u = 0; u < W; u++) this.putP(Plane.Front, u, -1, jF1 - 3, VoxelMat.BrickWarm);
  }

  /** Rear lawn and alley fence; front setback stays paved. */
  buildYards(): void {
    const { W, B, D } = this;
    for (let u = 0; u < W; u++) {
      const gu = this.g[u];
      for (let a = B; a < D; a++) {
        const h = this.hash(u, a, gu, 23);
        this.put(u, a, gu - 1, h < 0.3 ? VoxelMat.FoliageDeep : VoxelMat.FoliageOlive);
      }
      // Board fence along the alley, 1.6 m with a picket top.
      const top = (u & 3) === 0 ? 8 : 7;
      for (let j = gu; j < gu + top; j++) this.put(u, D - 1, j, VoxelMat.WoodPlank);
    }
    for (let a = B; a < D; a++)
      for (const u of [0, W - 1]) for (let j = this.g[u]; j < this.g[u] + 7; j++) this.put(u, a, j, VoxelMat.WoodPlank);
  }

  buildCornerBoards(): void {
    for (let j = this.jF1 - 2; j < this.jR; j++) {
      for (const u of [0, this.W - 1]) {
        this.putP(Plane.Front, u, 0, j, this.trim);
        if (this.ornate) this.putP(Plane.Front, u, -1, j, this.trim);
      }
    }
  }

  buildBeltCourses(plane: Plane, s0: number, s1: number): void {
    for (let n = 1; n < 3; n++) {
      const jf = this.slabTops[n];
      for (let s = s0; s < s1; s++) {
        for (let j = jf - 2; j < jf; j++) if (this.getP(plane, s, 0, j) === this.plaster) this.putP(plane, s, 0, j, this.accent);
        this.putP(plane, s, -1, jf - 1, this.trim);
        if (this.ornate && (s - s0) % 3 === 1) this.putP(plane, s, -1, jf - 2, this.trim);
      }
    }
  }

  // ---------------------------------------------------------------- roofs

  /** Italianate / Stick / corner houses: flat roof, bracketed cornice, parapet. */
  buildFlatRoof(): void {
    const { W, S, B, jR, spec } = this;
    // Roof deck (tar) over the attic joists.
    for (let a = S + 1; a < B - 1; a++) for (let u = 1; u < W - 1; u++) this.put(u, a, jR - 1, VoxelMat.RoofSlate);
    // Parapets: front rises with the cornice, sides and back 0.4 m.
    for (let a = S; a < B; a++)
      for (let u = 0; u < W; u++) {
        const r = this.ring(u, a);
        if (r > 0) continue;
        const exposedSide = (spec.exposed === 'low' && u === 0) || (spec.exposed === 'high' && u === W - 1);
        const h = a === S || exposedSide ? 4 : 2;
        for (let j = jR; j < jR + h; j++) this.put(u, a, j, this.plaster);
      }
    this.buildCornice(Plane.Front, 0, W);
    if (spec.exposed !== 'none') this.buildCornice(spec.exposed === 'low' ? Plane.Low : Plane.High, S, B);
    if (spec.style === 'stick_eastlake') {
      // False-front pediment and vertical stick boards.
      const c = Math.floor(W / 2);
      for (let h = 0; h < 6; h++)
        for (let s = c - 7 + h; s <= c + 6 - h; s++) {
          const edge = s === c - 7 + h || s === c + 6 - h || h === 0;
          this.putP(Plane.Front, s, 0, jR + 4 + h, edge ? this.trim : this.accent);
          this.putP(Plane.Front, s, 1, jR + 4 + h, this.plaster);
        }
      for (const s of [1, this.W - 2, Math.floor(W * 0.55), Math.floor(W * 0.55) + 4])
        for (let j = this.jF1; j < jR - 5; j++) if (this.getP(Plane.Front, s, 0, j) === this.plaster) this.putP(Plane.Front, s, 0, j, this.trim);
    }
  }

  /** Bracketed cornice with frieze and dentils along a wall plane. */
  buildCornice(plane: Plane, s0: number, s1: number): void {
    const { jR, trim, accent } = this;
    for (let s = s0; s < s1; s++) {
      for (let j = jR - 5; j < jR - 3; j++) if (this.getP(plane, s, 0, j) === this.plaster) this.putP(plane, s, 0, j, accent);
      if (this.ornate && (s - s0) % 6 >= 3) this.putP(plane, s, 0, jR - 4, this.panel);
      if ((s & 1) === 0) this.putP(plane, s, -1, jR - 3, trim);
      if ((s - s0) % 6 === 1) {
        for (let j = jR - 2; j <= jR; j++) this.putP(plane, s, -1, j, trim);
        for (let j = jR - 1; j <= jR; j++) this.putP(plane, s, -2, j, trim);
      }
      const corniceRow = jR + 1;
      for (let d = -3; d <= 0; d++) {
        this.putP(plane, s, d, corniceRow, trim);
        this.putP(plane, s, d, corniceRow + 1, trim);
      }
      for (let d = -2; d <= 0; d++) this.putP(plane, s, d, corniceRow + 2, trim);
    }
  }

  /** Queen Anne: front-facing 45 degree gable with stepped slate roof, rake trim and gable window. */
  buildGableRoof(): void {
    const { W, S, B, jR, trim, accent } = this;
    const half = Math.floor(W / 2);
    const m = (u: number): number => Math.min(u, W - 1 - u);
    // Eave band under the roof edge.
    for (let s = 0; s < W; s++) {
      for (let j = jR - 5; j < jR - 3; j++) if (this.getP(Plane.Front, s, 0, j) === this.plaster) this.putP(Plane.Front, s, 0, j, accent);
      for (let d = -2; d <= 0; d++) this.putP(Plane.Front, s, d, jR - 1, trim);
      this.putP(Plane.Front, s, -1, jR - 2, trim);
      if (!this.ornate) continue;
      // Panelled frieze, dentils and scrolled brackets under the eave.
      if (s % 6 >= 2 && s % 6 <= 4) for (let j = jR - 5; j < jR - 3; j++) this.putP(Plane.Front, s, 0, j, this.panel);
      if ((s & 1) === 0) this.putP(Plane.Front, s, -1, jR - 3, trim);
      if (s % 6 === 0) {
        this.putP(Plane.Front, s, -1, jR - 4, trim);
        this.putP(Plane.Front, s, -1, jR - 3, trim);
        this.putP(Plane.Front, s, -2, jR - 2, trim);
      }
    }
    // Gable walls (front and back): skin, studs, interior skin.
    for (let u = 0; u < W; u++) {
      const mu = m(u);
      for (let j = jR; j < jR + mu; j++) {
        const row = j - jR;
        const shingle = row % 3 === 2 ? trim : accent;
        this.put(u, S, j, shingle);
        this.put(u, S + 1, j, (u & 1) === 0 ? VoxelMat.WoodStud : AIR);
        this.put(u, S + 2, j, VoxelMat.PlasterCream);
        this.put(u, B - 1, j, this.plaster);
        this.put(u, B - 2, j, (u & 1) === 0 ? VoxelMat.WoodStud : AIR);
        this.put(u, B - 3, j, VoxelMat.PlasterCream);
      }
    }
    // Roof: two cells thick, overhanging the gable front by 2 cells and the back by 1.
    for (let a = S - 2; a <= B; a++)
      for (let u = 0; u < W; u++) {
        const mu = m(u);
        this.put(u, a, jR + mu, VoxelMat.RoofSlate);
        this.put(u, a, jR + mu + 1, VoxelMat.RoofSlate);
        // Rafters under the deck inside the attic every other cell.
        if (a > S + 2 && a < B - 3 && (a & 1) === 0 && mu > 0) this.put(u, a, jR + mu - 1, VoxelMat.WoodStud);
      }
    // Rake (barge) boards on the gable face and a finial at the apex.
    for (let u = 0; u < W; u++) {
      const mu = m(u);
      this.put(u, S - 1, jR + mu - 1, trim);
      this.put(u, S - 2, jR + mu - 1, trim);
      // Pendant teeth on the barge board.
      if (this.ornate && (u & 1) === 0 && mu > 1) this.put(u, S - 2, jR + mu - 2, trim);
    }
    for (let j = jR + half; j < jR + half + 4; j++) {
      this.put(half - 1, S - 2, j, trim);
      this.put(half, S - 2, j, trim);
    }
    // Very narrow infill roofs have no room above the attic floor for a sash.
    if (half < 12) return;
    // Gable window with pediment hood.
    this.sash(Plane.Front, half - 2, jR + 4, 4, 6, this.isLit(half, jR + 4), 'pediment');
    // Small flanking sashes make the triple gable window.
    if (this.ornate) for (const s0 of [half - 7, half + 5]) this.sash(Plane.Front, s0, jR + 4, 2, 4, this.isLit(s0, jR + 4));
    // Small vent oculus above it.
    if (half >= 15) {
      this.putP(Plane.Front, half - 1, 0, jR + 13, VoxelMat.GlassDark);
      this.putP(Plane.Front, half, 0, jR + 13, VoxelMat.GlassDark);
    }
  }

  // ---------------------------------------------------------------- openings

  isLit(s: number, j: number): boolean {
    return this.hash(s, 0, j, 31) < 0.38;
  }

  /**
   * Tall sash window on a wall plane: WoodTrim frame flush with the skin, glass recessed one cell,
   * meeting rail at mid height, protruding sill and header (flat or stepped pediment).
   */
  sash(plane: Plane, s0: number, jb: number, w: number, h: number, lit: boolean, hood: 'flat' | 'pediment' | 'none' = 'flat'): void {
    const { trim } = this;
    const glass = lit ? VoxelMat.GlassWarmLit : VoxelMat.GlassDark;
    const mid = jb + Math.floor(h / 2);
    for (let s = s0 - 1; s <= s0 + w; s++)
      for (let j = jb - 1; j <= jb + h; j++) {
        const inside = s >= s0 && s < s0 + w && j >= jb && j < jb + h;
        if (inside) {
          this.putP(plane, s, 0, j, AIR);
          this.putP(plane, s, 1, j, j === mid ? trim : glass);
          this.putP(plane, s, 2, j, AIR);
        } else this.putP(plane, s, 0, j, trim);
      }
    for (let s = s0 - 2; s <= s0 + w + 1; s++) this.putP(plane, s, -1, jb - 1, trim);
    if (hood === 'none') return;
    for (let s = s0 - 1; s <= s0 + w; s++) this.putP(plane, s, -1, jb + h, trim);
    for (let s = s0 - 2; s <= s0 + w + 1; s++) this.putP(plane, s, -1, jb + h + 1, trim);
    if (hood === 'pediment') {
      for (let t = 1; s0 - 2 + 2 * t <= s0 + w + 1 - 2 * t; t++)
        for (let s = s0 - 2 + 2 * t; s <= s0 + w + 1 - 2 * t; s++) this.putP(plane, s, -1, jb + h + 1 + t, trim);
    }
  }

  /** Raised casing, sill corbels, keystone and inset apron panel around a street-facing sash. */
  dressWindow(plane: Plane, s0: number, jb: number, w: number, h: number): void {
    const { trim } = this;
    for (const s of [s0 - 1, s0 + w]) {
      for (let j = jb; j < jb + h; j++) this.putP(plane, s, -1, j, trim);
      this.putP(plane, s, -1, jb - 2, trim);
    }
    if (w < 3) return;
    for (let s = s0; s < s0 + w; s++) for (let j = jb - 3; j < jb - 1; j++) this.putP(plane, s, 0, j, this.panel);
    this.putP(plane, s0 + Math.floor(w / 2), -1, jb + h + 2, trim);
  }

  buildFacadeWindows(): void {
    const hood = this.spec.style === 'queen_anne' ? 'pediment' : 'flat';
    this.layout.windows.forEach((row, n) => {
      const jb = this.slabTops[n] + 4;
      for (const win of row) {
        const h = win.w <= 2 ? WINDOW_H : WINDOW_H;
        this.sash(Plane.Front, win.s0, jb, win.w, h, this.isLit(win.s0, jb), win.w <= 2 ? 'flat' : hood);
        if (this.ornate) this.dressWindow(Plane.Front, win.s0, jb, win.w, h);
      }
    });
  }

  buildRearWindows(): void {
    const { W } = this;
    if (W < 20) return;
    for (let n = 0; n < 3; n++) {
      const jb = this.slabTops[n] + 5;
      for (const s0 of [Math.floor(W * 0.25) - 2, Math.floor(W * 0.7) - 2]) this.sash(Plane.Back, s0, jb, 4, 8, this.isLit(s0 + 100, jb), 'none');
    }
  }

  buildExposedSideWindows(): void {
    const plane = this.spec.exposed === 'low' ? Plane.Low : Plane.High;
    const start = this.layout.turret ? this.S + 2 * TURRET_RADIUS + 2 : this.S + 6;
    const hood = this.spec.style === 'queen_anne' ? 'pediment' : 'flat';
    for (let n = 0; n < 3; n++) {
      const jb = this.slabTops[n] + 4;
      for (let s0 = start; s0 + WINDOW_W < this.B - 3; s0 += 12) {
        this.sash(plane, s0, jb, WINDOW_W, WINDOW_H, this.isLit(s0 + 300, jb), hood);
        if (this.ornate) this.dressWindow(plane, s0, jb, WINDOW_W, WINDOW_H);
      }
    }
  }

  // ---------------------------------------------------------------- bays

  /** Angled bay (45 degree returns), floors 1-2, with sash windows on all three faces and a mini cornice. */
  buildAngledBay(b0: number): void {
    const { S, trim, plaster } = this;
    const P = BAY_PROJECTION;
    const BW = ANGLED_BAY_WIDTH;
    const jBot = this.slabTops[0] - 2;
    const floors = this.spec.street === 'california' && this.spec.zMin >= 44 ? 3 : 2;
    const jTop = this.slabTops[floors] - 2;
    const lo = (t: number): number => b0 + t;
    const hi = (t: number): number => b0 + BW - t; // exclusive
    this.openFacadeBehindBay(b0 + 2, b0 + BW - 2, floors);
    for (let j = jBot; j < jTop; j++) {
      const slab = this.isSlabRow(j);
      const joist = this.isJoistRow(j);
      const floor = Math.min(floors - 1, Math.floor((j - jBot) / STOREY_CELLS));
      const jf = this.slabTops[floor];
      const winRow = j >= jf + 4 && j < jf + 4 + WINDOW_H;
      const midRow = j === jf + 4 + Math.floor(WINDOW_H / 2);
      const sillRow = j === jf + 3;
      const headRow = j === jf + 4 + WINDOW_H;
      const belt = floor > 0 && j < jf;
      for (let t = 1; t <= P; t++) {
        const a = S - t;
        for (let u = lo(t); u < hi(t); u++) {
          const diag = u < lo(t) + 2 || u >= hi(t) - 2;
          const frontOuter = t === P;
          const frontInner = t === P - 1 && u >= lo(P) && u < hi(P);
          const wall = diag || frontOuter || frontInner;
          if (!wall) {
            if (j === jBot) this.put(u, a, j, trim);
            else if (slab) this.put(u, a, j, VoxelMat.WoodPlank);
            else if (joist && (u & 1) === 0) this.put(u, a, j, VoxelMat.WoodStud);
            else this.put(u, a, j, AIR);
            continue;
          }
          let m: number = plaster;
          if (belt || sillRow || headRow || j === jBot) m = trim;
          if (frontOuter && (u === lo(P) || u === hi(P) - 1)) m = trim; // corner posts
          if (diag && t === 1) m = trim; // posts where the bay meets the facade
          const apron = this.ornate && j > jf && j < jf + 3;
          if (apron && ((frontOuter && u >= lo(P) + 2 && u < hi(P) - 2) || (diag && (t === 2 || t === 3)))) m = this.panel;
          if (winRow && !(frontOuter && (u === lo(P) || u === hi(P) - 1)) && !(diag && t === 1)) {
            const frontWin = u >= lo(P) + 2 && u < hi(P) - 2;
            if (frontOuter) m = frontWin ? AIR : trim;
            else if (frontInner) m = frontWin ? (midRow ? trim : this.bayGlass(floor)) : trim;
            else if (diag && (t === 2 || t === 3)) m = midRow ? trim : this.bayGlass(floor);
          }
          this.put(u, a, j, m);
        }
      }
    }
    // Projecting pilasters and recessed spandrel panels on the upper street.
    if (floors === 3) {
      for (let floor = 0; floor < floors; floor++) {
        const base = this.slabTops[floor];
        for (let u = lo(P); u < hi(P); u++) {
          const end = u === lo(P) || u === hi(P) - 1;
          if (end) for (let j = base + 4; j <= base + 13; j++) this.put(u, S - P - 1, j, trim);
          for (let j = base + 13; j <= base + 14; j++) this.put(u, S - P - 1, j, j === base + 13 ? trim : this.accent);
          this.put(u, S - P - 2, base + 14, trim);
          this.put(u, S - P - 1, base + 1, end ? trim : this.panel);
          this.put(u, S - P - 1, base + 2, trim);
        }
      }
    }
    // Dentil band under each floor line of the two-storey bays (the taller bays carry pilasters).
    if (this.ornate && floors === 2) this.buildBayDentils(lo(P), hi(P), floors);
    // Protruding sills around the bay outline.
    for (let floor = 0; floor < floors; floor++) {
      const jSill = this.slabTops[floor] + 3;
      for (let t = 1; t <= P + 1; t++)
        for (const u of [lo(t) - 1, hi(t)]) this.put(u, S - t, jSill, trim);
      for (let u = lo(P) - 1; u < hi(P) + 1; u++) this.put(u, S - P - 1, jSill, trim);
    }
    // Mini cornice and slate cap.
    for (let t = 1; t <= P + 1; t++)
      for (let u = lo(t) - 1; u < hi(t) + 1; u++) {
        this.put(u, S - t, jTop, trim);
        this.put(u, S - t, jTop + 1, trim);
      }
    for (let t = 1; t <= P; t++) for (let u = lo(t); u < hi(t); u++) this.put(u, S - t, jTop + 2, VoxelMat.RoofSlate);
    // Bracket brackets under the cornice at the three corners.
    for (const u of [lo(P), hi(P) - 1]) this.put(u, S - P - 1, jTop - 1, trim);
    if (!this.spec.garage) {
      // Corbelled base.
      for (let t = 1; t <= P - 1; t++) for (let u = lo(t) + 1; u < hi(t) - 1; u++) this.put(u, S - t, jBot - 1, trim);
      for (let t = 1; t <= P - 2; t++) for (let u = lo(t) + 2; u < hi(t) - 2; u++) this.put(u, S - t, jBot - 2, trim);
    }
  }

  /** Squared Stick-Eastlake bay with a pair of front windows and narrow side lights. */
  buildSquareBay(b0: number): void {
    const { S, trim, plaster } = this;
    const P = BAY_PROJECTION;
    const BW = SQUARE_BAY_WIDTH;
    const jBot = this.slabTops[0] - 2;
    const jTop = this.slabTops[2] - 2;
    this.openFacadeBehindBay(b0 + 1, b0 + BW - 1);
    const frontWins = [
      [b0 + 2, b0 + 6],
      [b0 + 9, b0 + 13],
    ];
    for (let j = jBot; j < jTop; j++) {
      const slab = this.isSlabRow(j);
      const joist = this.isJoistRow(j);
      const floor = j >= this.slabTops[1] - 2 ? 1 : 0;
      const jf = this.slabTops[floor];
      const winRow = j >= jf + 4 && j < jf + 4 + WINDOW_H;
      const midRow = j === jf + 4 + Math.floor(WINDOW_H / 2);
      const band = j === jf + 3 || j === jf + 4 + WINDOW_H || (j >= this.slabTops[1] - 2 && j < this.slabTops[1]) || j === jBot;
      for (let t = 1; t <= P; t++) {
        const a = S - t;
        for (let u = b0; u < b0 + BW; u++) {
          const side = u === b0 || u === b0 + BW - 1;
          const frontOuter = t === P;
          const frontInner = t === P - 1 && !side;
          if (!(side || frontOuter || frontInner)) {
            if (j === jBot) this.put(u, a, j, trim);
            else if (slab) this.put(u, a, j, VoxelMat.WoodPlank);
            else if (joist && (u & 1) === 0) this.put(u, a, j, VoxelMat.WoodStud);
            else this.put(u, a, j, AIR);
            continue;
          }
          let m: number = band ? trim : plaster;
          const post = side && (t === 1 || t === P);
          if (post) m = trim;
          if (this.ornate && !post && j > jf && j < jf + 3 && (side || (frontOuter && frontWins.some(([x0, x1]) => u >= x0 && u < x1))))
            m = this.panel;
          if (winRow && !post) {
            const inWin = frontWins.some(([x0, x1]) => u >= x0 && u < x1);
            if (frontOuter && !side) m = inWin ? AIR : trim;
            else if (frontInner) m = inWin ? (midRow ? trim : this.bayGlass(floor)) : trim;
            else if (side) m = midRow ? trim : this.bayGlass(floor);
          }
          this.put(u, a, j, m);
        }
      }
    }
    if (this.ornate) this.buildBayDentils(b0, b0 + BW, 2);
    for (let floor = 0; floor < 2; floor++) {
      const jSill = this.slabTops[floor] + 3;
      for (let u = b0 - 1; u <= b0 + BW; u++) this.put(u, S - P - 1, jSill, trim);
      for (let t = 1; t <= P; t++) {
        this.put(b0 - 1, S - t, jSill, trim);
        this.put(b0 + BW, S - t, jSill, trim);
      }
    }
    for (let t = 1; t <= P + 1; t++)
      for (let u = b0 - 1; u <= b0 + BW; u++) {
        this.put(u, S - t, jTop, trim);
        this.put(u, S - t, jTop + 1, trim);
      }
    for (let t = 1; t <= P; t++) for (let u = b0; u < b0 + BW; u++) this.put(u, S - t, jTop + 2, VoxelMat.RoofSlate);
    for (let u = b0; u < b0 + BW; u += 3) this.put(u, S - P - 1, jTop - 1, trim);
  }

  buildBayDentils(u0: number, u1: number, floors: number): void {
    for (let floor = 0; floor < floors; floor++)
      for (let u = u0; u < u1; u += 2) this.put(u, this.S - BAY_PROJECTION - 1, this.slabTops[floor] + 14, this.trim);
  }

  bayGlass(floor: number): VoxelMat {
    return this.hash(floor, 0, 0, 41) < 0.45 ? VoxelMat.GlassWarmLit : VoxelMat.GlassDark;
  }

  /** Open each room to its bay while retaining the floor headers. */
  openFacadeBehindBay(u0: number, u1: number, floors = 2): void {
    for (let n = 0; n < floors; n++) {
      const jf = this.slabTops[n];
      for (let j = jf; j < jf + 13; j++) for (let a = this.S; a < this.S + 3; a++) for (let u = u0; u < u1; u++) this.put(u, a, j, AIR);
    }
  }

  /** Garage door in the tall downhill foundation under the bay. */
  buildGarage(b0: number, bw: number): void {
    const { S, jF1, trim, accent } = this;
    const u0 = b0 + 2;
    const u1 = b0 + bw - 2;
    const top = jF1 - 3;
    for (let u = u0 - 1; u <= u1; u++) {
      const gu = this.g[Math.max(0, Math.min(this.W - 1, u))];
      for (let j = gu; j <= top; j++) {
        const inside = u >= u0 && u < u1 && j < top;
        if (inside) {
          this.put(u, S, j, AIR);
          this.put(u, S + 1, j, (j - gu) % 3 === 2 ? accent : trim);
        } else this.put(u, S, j, trim);
      }
    }
  }

  /** Brick planter box with shrubs in front of a bay. */
  buildPlanter(b0: number, bw: number): void {
    for (let u = b0 + 1; u < b0 + bw - 1; u++) {
      const gu = this.g[u];
      for (let a = 1; a < 3; a++) {
        const edge = u === b0 + 1 || u === b0 + bw - 2 || a === 1;
        this.put(u, a, gu, edge ? VoxelMat.BrickWarm : VoxelMat.FoliageDeep);
        if (!edge && this.hash(u, a, gu, 47) < 0.8) {
          this.put(u, a, gu + 1, VoxelMat.FoliageOlive);
          if (this.hash(u, a, gu, 49) < 0.35) this.put(u, a, gu + 2, VoxelMat.FoliageDeep);
        }
      }
    }
  }

  // ---------------------------------------------------------------- porch

  /** Recessed arched porch with entry door, columns and stepped stairs with side railings. */
  buildPorch(p0: number): void {
    const { S, jF1, trim, plaster } = this;
    const PW = PORCH_WIDTH;
    const uL = p0 + 1;
    const uR = p0 + PW - 1; // exclusive
    const back = S + PORCH_ALCOVE_DEPTH;
    const aLand = S + 4;
    let gStair = 1 << 30;
    for (let u = p0; u < p0 + PW; u++) gStair = Math.min(gStair, this.g[u]);
    const rise = jF1 - gStair;
    const tread = Math.max(1, Math.min(2, Math.floor((aLand + 1) / Math.max(1, rise))));
    const surface = (a: number): number => (a >= aLand ? jF1 : jF1 - (Math.floor((aLand - a - 1) / tread) + 1));
    const c = p0 + PW / 2;
    const openTop = (u: number): number => {
      const x = (u + 0.5 - c) / (PW / 2 - 1);
      return 11 + Math.round(3 * Math.sqrt(Math.max(0, 1 - x * x)));
    };

    // Clear the alcove and the stair path through the facade.
    for (let u = uL; u < uR; u++) {
      const top = jF1 + openTop(u);
      for (let a = 0; a < back; a++) {
        const s0 = Math.max(this.g[u], surface(a));
        const ceiling = a < S ? s0 : a < S + 3 ? top : jF1 + 15;
        for (let j = s0; j < ceiling; j++) this.put(u, a, j, AIR);
      }
      // Arch edge and keystone.
      this.put(u, S, top, trim);
    }
    this.put(Math.floor(c), S - 1, jF1 + openTop(Math.floor(c)), trim);
    this.put(Math.floor(c), S - 1, jF1 + openTop(Math.floor(c)) + 1, trim);
    // Alcove side walls and back wall with door and transom.
    for (let a = S + 3; a < back; a++)
      for (let j = this.gMin; j < jF1 + 15; j++) {
        this.put(p0, a, j, j < jF1 - 2 ? this.brick(p0, a, j) : plaster);
        this.put(p0 + PW - 1, a, j, j < jF1 - 2 ? this.brick(p0 + PW - 1, a, j) : plaster);
      }
    const d0 = p0 + 3;
    const d1 = p0 + 8;
    for (let u = p0; u < p0 + PW; u++)
      for (let j = jF1 - 2; j < jF1 + 15; j++) {
        const door = u >= d0 && u < d1 && j >= jF1 && j < jF1 + 11;
        const transom = u >= d0 && u < d1 && j === jF1 + 12;
        const frame = u >= d0 - 1 && u <= d1 && j >= jF1 && j <= jF1 + 13 && !door && !transom;
        this.put(u, back, j, door || transom ? AIR : frame ? trim : plaster);
        this.put(u, back + 1, j, door ? VoxelMat.WoodPlank : transom ? VoxelMat.GlassWarmLit : (u & 1) === 0 ? VoxelMat.WoodStud : AIR);
        this.put(u, back + 2, j, door || transom ? AIR : VoxelMat.PlasterCream);
      }
    // Door knob plate.
    this.put(d1 - 2, back + 1, jF1 + 5, VoxelMat.MetalBrass);
    // Landing deck and stairs.
    for (let u = uL; u < uR; u++) {
      for (let a = 0; a < back; a++) {
        const top = surface(a);
        if (top <= this.g[u]) continue;
        for (let j = this.g[u]; j < top - 1; j++) this.put(u, a, j, VoxelMat.BrickWarm);
        this.put(u, a, top - 1, a >= aLand ? VoxelMat.WoodPlank : VoxelMat.Sidewalk);
      }
    }
    // Cheek walls with balusters and a stepped hand rail.
    let bottomA = aLand;
    for (let a = aLand - 1; a >= 0; a--) if (surface(a) > gStair) bottomA = a;
    for (const u of [p0, p0 + PW - 1]) {
      for (let a = bottomA; a < S; a++) {
        const top = surface(a);
        for (let j = this.g[u]; j <= top; j++) this.put(u, a, j, this.ornate && j === top ? trim : this.brick(u, a, j));
        const railTop = top + 4;
        if ((a & 1) === 0 || a === bottomA) for (let j = top + 1; j < railTop; j++) this.put(u, a, j, trim);
        this.put(u, a, railTop, trim);
        if (a === bottomA) {
          this.put(u, a, railTop + 1, trim);
          this.put(u, a, railTop + 2, VoxelMat.WoodTrim);
        }
      }
      // Porch column on the cheek wall at the facade line, with a capital.
      const base = surface(S - 1) + 1;
      for (let j = base; j < jF1 + 13; j++) this.put(u, S - 1, j, trim);
      for (let du = -1; du <= 1; du++) {
        this.put(u + du, S - 1, jF1 + 13, trim);
        this.put(u + du, S - 2, jF1 + 13, trim);
      }
    }
    // Porch light (warm lantern) beside the door.
    this.put(d0 - 2, back - 1, jF1 + 8, VoxelMat.GlassWarmLit);
    if (this.ornate) this.buildPortico(p0, surface(S - 1) + 1);
  }

  /** Arched spandrel, turned posts and bracketed canopy. Everything over the stair stays above head height. */
  buildPortico(p0: number, base: number): void {
    const { W, S, jF1, trim } = this;
    const PW = PORCH_WIDTH;
    const centre = p0 + Math.floor(PW / 2);
    const radius = (PW - 2) / 2;
    for (let u = p0 + 1; u < p0 + PW - 1; u++) {
      const arch = jF1 + 9 + Math.round(Math.sqrt(radius * radius - (u - centre) * (u - centre)));
      for (let j = arch; j <= jF1 + 14; j++) this.put(u, S - 1, j, j === arch ? trim : this.panel);
    }
    for (const [u, outward] of [
      [p0, -1],
      [p0 + PW - 1, 1],
    ]) {
      this.put(u, S - 1, jF1 + 14, trim);
      // Square plinth, mid collar and stepped capital bracket.
      for (const j of [base, base + 1, jF1 + 4]) {
        this.put(u, S - 2, j, trim);
        this.put(u + outward, S - 1, j, trim);
      }
      this.put(u, S - 2, jF1 + 11, trim);
      this.put(u, S - 2, jF1 + 12, trim);
    }
    this.put(centre, S - 2, jF1 + 13, trim);
    this.put(centre, S - 2, jF1 + 14, trim);
    for (let u = Math.max(0, p0 - 1); u <= Math.min(W - 1, p0 + PW); u++) {
      if ((u & 1) === 0) this.put(u, S - 2, jF1 + 14, trim);
      for (let a = S - 3; a < S; a++) {
        if (a > S - 3) this.put(u, a, jF1 + 15, trim);
        this.put(u, a, jF1 + 16, trim);
        if (a > S - 3) this.put(u, a, jF1 + 17, VoxelMat.RoofSlate);
      }
    }
  }

  // ---------------------------------------------------------------- turret

  /** Round corner turret from the foundation to a conical slate roof with a brass finial. */
  buildTurret(centreU: number): void {
    const { S, jF1, jR, trim, plaster } = this;
    const R = TURRET_RADIUS;
    const ac = S + 4;
    const jTop = jR + 12;
    const cone = 18;
    const u0 = Math.floor(centreU - R - 2);
    const u1 = Math.ceil(centreU + R + 2);
    const a0 = Math.floor(ac - R - 2);
    const a1 = Math.ceil(ac + R + 2);
    const gLow = this.gMin;
    for (let a = a0; a <= a1; a++)
      for (let u = u0; u <= u1; u++) {
        if (u < 0 || u >= this.W || a < 0) continue;
        const du = u + 0.5 - centreU;
        const da = a + 0.5 - ac;
        const d = Math.hypot(du, da);
        if (d > R + 1.5) continue;
        const theta = Math.atan2(da, du);
        const sector = ((theta / (Math.PI / 4)) % 1 + 1) % 1;
        const outside = a < S;
        const gu = this.g[u];
        for (let j = gu; j < jTop + 3; j++) {
          if (d <= R) {
            if (j < jF1 - 2) {
              if (d > R - 2) this.put(u, a, j, this.brick(u, a, j));
              continue;
            }
            if (j >= jTop) {
              this.put(u, a, j, trim);
              continue;
            }
            const slab = this.isSlabRow(j) || j === jR - 1;
            const joist = this.isJoistRow(j);
            if (d > R - 1) {
              let m: number = plaster;
              const floor = j >= jR ? 3 : j >= this.slabTops[2] ? 2 : j >= this.slabTops[1] ? 1 : 0;
              const jf = floor === 3 ? jR : this.slabTops[floor];
              const winRow = j >= jf + 4 && j < jf + 4 + WINDOW_H;
              const band = j === jf + 3 || j === jf + 4 + WINDOW_H || j === jf - 1 || j === jf - 2;
              if (band) m = trim;
              if (winRow && (outside || floor === 3)) m = sector > 0.22 && sector < 0.78 ? (j === jf + 4 + 4 ? trim : this.turretGlass(floor)) : trim;
              this.put(u, a, j, m);
            } else if (d > R - 2) {
              this.put(u, a, j, slab ? VoxelMat.WoodPlank : VoxelMat.PlasterCream);
            } else {
              this.put(u, a, j, slab ? VoxelMat.WoodPlank : joist && (a & 1) === 0 ? VoxelMat.WoodStud : AIR);
            }
          } else if (d <= R + 1) {
            // Protruding sills and floor-line bands around the drum.
            if (j < jF1 - 2) continue;
            const floor = j >= jR ? 3 : j >= this.slabTops[2] ? 2 : j >= this.slabTops[1] ? 1 : 0;
            const jf = floor === 3 ? jR : this.slabTops[floor];
            if ((j === jf + 3 || j === jf - 1) && (outside || floor === 3)) this.put(u, a, j, trim);
            if (j >= jTop && j < jTop + 3) this.put(u, a, j, trim);
          } else if (j === jTop + 1 || j === jTop + 2) this.put(u, a, j, trim);
        }
        // Conical slate roof.
        for (let h = 0; h < cone; h++) {
          const r = (R + 1.6) * (1 - h / cone);
          if (d <= r && d > r - 2.2) this.put(u, a, jTop + 3 + h, VoxelMat.RoofSlate);
        }
      }
    const fu = Math.floor(centreU);
    for (let j = jTop + 3 + cone - 2; j < jTop + 3 + cone + 3; j++) this.put(fu, ac, j, VoxelMat.MetalBrass);
    this.put(fu, ac, jTop + 3 + cone + 1, VoxelMat.MetalBrass);
    void gLow;
  }

  turretGlass(floor: number): VoxelMat {
    return this.hash(floor, 7, 0, 43) < 0.5 ? VoxelMat.GlassWarmLit : VoxelMat.GlassDark;
  }

  // ---------------------------------------------------------------- interiors

  buildInterior(): void {
    const { W, S, B, spec } = this;
    if (W < 24) return;
    const interiorDepth = B - S - 6;
    const aP = S + 3 + Math.floor(interiorDepth * 0.45);
    const uP = Math.floor(W * 0.55);
    for (let n = 0; n < 3; n++) {
      const jf = this.slabTops[n];
      const clear = this.slabTops[n + 1] - 2 - jf;
      const doorU = Math.floor(W / 2) + 2 + ((n * 7) % 5);
      // Cross partition (along u) with a doorway.
      for (let u = 3; u < W - 3; u++)
        for (let j = jf; j < jf + clear; j++) {
          const door = u >= doorU && u < doorU + 4 && j < jf + 11;
          if (!door) this.put(u, aP, j, VoxelMat.PlasterCream);
        }
      // Long partition (along a) splitting the back rooms.
      for (let a = aP + 1; a < B - 3; a++)
        for (let j = jf; j < jf + clear; j++) {
          const door = a >= aP + 5 && a < aP + 9 && j < jf + 11;
          if (!door) this.put(uP, a, j, VoxelMat.PlasterCream);
        }
      if (this.timberFramed) this.buildPartitionStuds(jf, clear, doorU, aP, uP);
      if (spec.detail === 'full') this.buildFurniture(n, jf, aP, uP);
    }
  }

  /** Stud layer behind each partition's plaster face: plates, 0.8 m studs and framed doorways. */
  buildPartitionStuds(jf: number, clear: number, doorU: number, aP: number, uP: number): void {
    const { W, B } = this;
    const stud = VoxelMat.WoodStud;
    for (let u = 3; u < W - 3; u++)
      for (let j = jf; j < jf + clear; j++) {
        const door = u >= doorU && u < doorU + 4 && j < jf + 11;
        const jamb = u === doorU - 1 || u === doorU + 4;
        const header = u >= doorU && u < doorU + 4 && j === jf + 11;
        if (!door && (jamb || header || (u & 3) === 0 || j === jf || j === jf + clear - 1)) this.put(u, aP + 1, j, stud);
      }
    for (let a = aP + 2; a < B - 3; a++)
      for (let j = jf; j < jf + clear; j++) {
        const door = a >= aP + 5 && a < aP + 9 && j < jf + 11;
        const jamb = a === aP + 4 || a === aP + 9;
        if (!door && (jamb || (a & 3) === 0 || j === jf || j === jf + clear - 1)) this.put(uP + 1, a, j, stud);
      }
  }

  buildFurniture(n: number, jf: number, aP: number, uP: number): void {
    const { W, B, accent } = this;
    const pick = this.hash(n, 3, jf, 53);
    // Sofa against the front side of the cross partition.
    const sofaU = 5 + Math.floor(pick * 6);
    for (let u = sofaU; u < sofaU + 8; u++)
      for (let a = aP - 3; a < aP; a++) {
        this.put(u, a, jf, accent);
        if (a === aP - 1) {
          this.put(u, a, jf + 1, accent);
          this.put(u, a, jf + 2, accent);
        } else this.put(u, a, jf + 1, VoxelMat.PlasterCream);
      }
    // Table with legs.
    const tu = Math.min(W - 9, sofaU + 2);
    const ta = aP - 10;
    for (let u = tu; u < tu + 5; u++) for (let a = ta; a < ta + 4; a++) this.put(u, a, jf + 3, VoxelMat.WoodPlank);
    for (const [u, a] of [
      [tu, ta],
      [tu + 4, ta],
      [tu, ta + 3],
      [tu + 4, ta + 3],
    ])
      for (let j = jf; j < jf + 3; j++) this.put(u, a, j, VoxelMat.WoodPlank);
    // Back rooms: bed on upper floors, kitchen counter on the ground floor; a bookshelf.
    if (n > 0) {
      for (let u = 4; u < 11; u++)
        for (let a = B - 14; a < B - 4; a++) {
          this.put(u, a, jf, VoxelMat.WoodPlank);
          this.put(u, a, jf + 1, VoxelMat.WoodPlank);
          this.put(u, a, jf + 2, a < B - 12 ? VoxelMat.PlasterCream : VoxelMat.WoodTrim);
        }
      for (let j = jf; j < jf + 6; j++) for (let u = 4; u < 11; u++) this.put(u, B - 4, j, VoxelMat.WoodPlank);
    } else {
      for (let u = 3; u < uP - 1; u++) for (let j = jf; j < jf + 5; j++) this.put(u, B - 4, j, j === jf + 4 ? VoxelMat.PlasterCream : VoxelMat.WoodPlank);
    }
    for (let u = uP + 2; u < Math.min(W - 3, uP + 8); u++)
      for (let j = jf; j < jf + 10; j++) this.put(u, B - 4, j, (j - jf) % 3 === 2 ? VoxelMat.WoodPlank : j % 2 === 0 ? VoxelMat.BrickWarm : VoxelMat.WoodPlank);
  }

  // ---------------------------------------------------------------- rooftop

  /** Chimneys, water tanks and roof hatches: rooftop grapple-lane cover. */
  buildRooftopStructures(): void {
    const { W, S, B, jR, spec } = this;
    if (W < 24) return;
    const flat = spec.style !== 'queen_anne';
    const chimneyA = S + 18 + Math.floor(this.hash(1, 1, 1, 61) * 14);
    const roofAt = (u: number): number => (flat ? jR : jR + Math.min(u, W - 1 - u) + 2);
    const stacks = flat ? [1, W - 4] : [3];
    for (const cu of stacks) {
      const base = flat ? jR - 1 : jR;
      const top = roofAt(cu + 1) + (flat ? 8 : 6);
      for (let u = cu; u < cu + 3; u++)
        for (let a = chimneyA; a < chimneyA + 3; a++) for (let j = base; j < top; j++) this.put(u, a, j, this.brick(u, a, j));
      for (let u = cu - 1; u < cu + 4; u++) for (let a = chimneyA - 1; a < chimneyA + 4; a++) if (u >= 0 && u < W) this.put(u, a, top, VoxelMat.BrickRed);
      this.put(cu + 1, chimneyA + 1, top, AIR);
    }
    if (!flat) return;
    const pick = this.hash(2, 2, 2, 63);
    if (pick < 0.35) {
      // Timber water tank on short legs.
      const cu = W / 2;
      const ca = B - 14;
      const r = 5;
      for (const [du, da] of [
        [-3, -3],
        [2, -3],
        [-3, 2],
        [2, 2],
      ])
        for (let j = jR; j < jR + 4; j++) this.put(Math.floor(cu + du), Math.floor(ca + da), j, VoxelMat.WoodStud);
      for (let a = Math.floor(ca - r); a <= Math.ceil(ca + r); a++)
        for (let u = Math.floor(cu - r); u <= Math.ceil(cu + r); u++) {
          const d = Math.hypot(u + 0.5 - cu, a + 0.5 - ca);
          if (d > r) continue;
          this.put(u, a, jR + 4, VoxelMat.WoodPlank);
          for (let j = jR + 5; j < jR + 12; j++) if (d > r - 1) this.put(u, a, j, (j - jR) % 3 === 0 ? VoxelMat.MetalGunmetal : VoxelMat.WoodPlank);
          this.put(u, a, jR + 12, VoxelMat.RoofSlate);
          if (d <= r - 3) this.put(u, a, jR + 13, VoxelMat.RoofSlate);
        }
    } else if (pick < 0.8) {
      // Roof hatch / skylight box.
      const hu = Math.floor(W * 0.45);
      const ha = S + 30;
      for (let u = hu; u < hu + 5; u++)
        for (let a = ha; a < ha + 5; a++) {
          const edge = u === hu || u === hu + 4 || a === ha || a === ha + 4;
          this.put(u, a, jR, VoxelMat.WoodPlank);
          this.put(u, a, jR + 1, edge ? VoxelMat.WoodPlank : VoxelMat.GlassDark);
        }
    }
  }

  // ---------------------------------------------------------------- metadata

  info(): VictorianHouseInfo {
    const { spec, frontI, dir, D } = this;
    const iNear = frontI;
    const iFar = frontI + dir * (D - 1);
    const xMin = Math.min(iNear, iFar);
    const xMax = Math.max(iNear, iFar) + 1;
    const toX = (i: number): number => -96 + i * 0.2;
    const zMax = Math.min(spec.zMax, SF_WORLD_BOUNDS.maxZ);
    const info: VictorianHouseInfo = {
      id: this.salt,
      style: spec.style,
      street: spec.street,
      min: [mm(toX(xMin)), mm(lowerY(this.gMin)), mm(spec.zMin)],
      max: [mm(toX(xMax)), mm(lowerY(this.topJ)), mm(zMax)],
      facadeNormal: [-dir, 0, 0],
      floorTopY: this.slabTops.map((j) => mm(lowerY(j))),
      storeyHeightM: mm(STOREY_CELLS * 0.2),
      plaster: spec.plaster,
      trim: spec.trim,
    };
    if (spec.exposed !== 'none') info.exposedSideNormal = [0, 0, spec.exposed === 'low' ? -1 : 1];
    return info;
  }
}
