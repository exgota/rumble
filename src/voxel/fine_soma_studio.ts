/**
 * SoMa AI Labs at 1/15 m (6.67 cm): Foundry Square curtain wall, glass and planted skybridges, the
 * light-court stair, conference pods and lounges, the vaulted research library and the B1 server hall
 * and service tunnel. Each builder returns one template volume in its own local frame; `city_studio.ts`
 * places the templates, usually several times, and keeps the thin 20 cm cores (glass planes, decks,
 * step and column cores) that carry collision, navigation and support behind them.
 *
 * Local frames: x is the long axis of the piece, y is up, z is depth. Every template edge that meets
 * a 20 cm core is a whole number of 20 cm voxels (3 fine cells) from the volume origin, so fine cells
 * and world voxels share one lattice. Where a fine assembly hides a core, it covers every face of the
 * core with at least one fine cell, so no 20 cm face shows. Measurements follow the reference photos
 * listed in research/references/sf_real_photos/INDEX.md, section 4.4.
 */
import { VoxelMat } from '../shared/v4_protocol';
import { hash3 } from './noise';
import { VoxelVolume } from './sculpt';

export const FINE_VOXEL_SIZE_M = 1 / 15;
const CELLS_PER_METRE = 15;
/** Fine cells along one edge of a 20 cm world voxel. */
const CELLS_PER_WORLD_VOXEL = 3;
const cells = (metres: number): number => Math.round(metres * CELLS_PER_METRE);

const ALUMINIUM = VoxelMat.MetalGunmetal;
const BLACK_STEEL = VoxelMat.DummyBlack;
const STAINLESS = VoxelMat.SteelRail;
const CEDAR = VoxelMat.WoodStud;
const WALNUT = VoxelMat.WoodPlank;
const PAINTED_WOOD = VoxelMat.WoodTrim;
const WHITE_PLASTER = VoxelMat.TransamericaStone;
const WARM_PLASTER = VoxelMat.PlasterCream;
const CONCRETE = VoxelMat.Sidewalk;
const GLASS = VoxelMat.GlassDark;
const AMBER_GLASS = VoxelMat.GlassWarmLit;
const LAMP = VoxelMat.CybercabLightbarWarm;
const LED = VoxelMat.EmberAmber;
const BRASS = VoxelMat.MetalBrass;
const BRICK = VoxelMat.BrickRed;
const WARM_BRICK = VoxelMat.BrickWarm;
const LEAF = VoxelMat.FoliageOlive;
const DEEP_LEAF = VoxelMat.FoliageDeep;
const CHARCOAL = VoxelMat.RoofSlate;
const ORANGE = VoxelMat.PlasterTerracotta;
const OCHRE = VoxelMat.PlasterOchre;
const CORAL = VoxelMat.PlasterCoral;
const MINT = VoxelMat.PlasterMint;
const CREAM = VoxelMat.CableCarCream;
const VERMILION = VoxelMat.CableCarVermilion;
const MUSTARD = VoxelMat.LaneYellow;

/** A dense fine volume with box, column and disc primitives in whole cells. Boxes are half open and clipped. */
class FineCanvas {
  readonly volume: VoxelVolume;
  constructor(
    readonly sx: number,
    readonly sy: number,
    readonly sz: number,
  ) {
    this.volume = new VoxelVolume(sx, sy, sz, FINE_VOXEL_SIZE_M);
  }

  fill(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, material: number): void {
    const ax = Math.max(0, Math.round(x0)),
      bx = Math.min(this.sx, Math.round(x1));
    const ay = Math.max(0, Math.round(y0)),
      by = Math.min(this.sy, Math.round(y1));
    const az = Math.max(0, Math.round(z0)),
      bz = Math.min(this.sz, Math.round(z1));
    const { data } = this.volume;
    for (let z = az; z < bz; z++)
      for (let y = ay; y < by; y++) {
        const row = this.sx * (y + this.sy * z);
        for (let x = ax; x < bx; x++) data[row + x] = material;
      }
  }

  put(x: number, y: number, z: number, material: number): void {
    this.volume.setVoxel(x, y, z, material);
  }

  get(x: number, y: number, z: number): number {
    return this.volume.getVoxel(x, y, z);
  }

  /** Vertical round shaft about a centre given in cells (cell centres sit at whole + 0.5). */
  shaft(cx: number, cz: number, radius: number, y0: number, y1: number, material: number): void {
    for (let z = Math.floor(cz - radius); z <= Math.ceil(cz + radius); z++)
      for (let x = Math.floor(cx - radius); x <= Math.ceil(cx + radius); x++)
        if (Math.hypot(x + 0.5 - cx, z + 0.5 - cz) < radius) this.fill(x, y0, z, x + 1, y1, z + 1, material);
  }

  /** Ellipsoid about a centre in cells; `shade` picks the material of each cell. */
  ellipsoid(cx: number, cy: number, cz: number, rx: number, ry: number, rz: number, shade: (x: number, y: number, z: number) => number): void {
    for (let z = Math.floor(cz - rz); z <= Math.ceil(cz + rz); z++)
      for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++)
        for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
          const d = ((x + 0.5 - cx) / rx) ** 2 + ((y + 0.5 - cy) / ry) ** 2 + ((z + 0.5 - cz) / rz) ** 2;
          if (d < 1) this.put(x, y, z, shade(x, y, z));
        }
  }

  /** Remove every piece that is not face-connected to a cell for which `anchor` holds. */
  keepConnected(anchor: (x: number, y: number, z: number) => boolean): void {
    const { sx, sy, sz } = this;
    const { data } = this.volume;
    const seen = new Uint8Array(data.length);
    const queue = new Int32Array(data.length);
    let count = 0;
    for (let z = 0; z < sz; z++)
      for (let y = 0; y < sy; y++)
        for (let x = 0; x < sx; x++) {
          const index = x + sx * (y + sy * z);
          if (data[index] && anchor(x, y, z)) {
            seen[index] = 1;
            queue[count++] = index;
          }
        }
    const layer = sx * sy;
    for (let head = 0; head < count; head++) {
      const index = queue[head];
      const x = index % sx,
        y = Math.floor(index / sx) % sy,
        z = Math.floor(index / layer);
      const visit = (next: number) => {
        if (data[next] && !seen[next]) {
          seen[next] = 1;
          queue[count++] = next;
        }
      };
      if (x > 0) visit(index - 1);
      if (x < sx - 1) visit(index + 1);
      if (y > 0) visit(index - sx);
      if (y < sy - 1) visit(index + sx);
      if (z > 0) visit(index - layer);
      if (z < sz - 1) visit(index + layer);
    }
    for (let i = 0; i < data.length; i++) if (data[i] && !seen[i]) data[i] = 0;
  }
}

// ------------------------------------------------------------------------------------- shared furniture

/** Task chair facing local -z when `facing` is -1 and +z when 1: five-star base, gas column, moulded shell. */
function taskChair(c: FineCanvas, cx: number, floor: number, cz: number, facing: number, shell: number): void {
  for (let arm = 0; arm < 5; arm++) {
    const angle = (arm * 2 * Math.PI) / 5 + 0.3;
    for (let r = 0; r <= 4; r++) c.put(Math.floor(cx + Math.cos(angle) * r), floor + 1, Math.floor(cz + Math.sin(angle) * r), BLACK_STEEL);
    c.put(Math.floor(cx + Math.cos(angle) * 4), floor, Math.floor(cz + Math.sin(angle) * 4), BLACK_STEEL);
  }
  c.fill(cx, floor + 1, cz, cx + 1, floor + 7, cz + 1, BLACK_STEEL);
  // Seat 0.47 m wide and 0.4 m deep at 0.47 m, back rising to 0.9 m with forward-turned wings.
  c.fill(cx - 3, floor + 7, cz - 3, cx + 4, floor + 8, cz + 4, shell);
  const back = facing < 0 ? cz + 4 : cz - 4;
  c.fill(cx - 3, floor + 7, back, cx + 4, floor + 14, back + 1, shell);
  for (const side of [cx - 3, cx + 3]) c.fill(side, floor + 8, Math.min(back, back + facing), side + 1, floor + 12, Math.max(back, back + facing) + 1, shell);
  c.fill(cx - 2, floor + 13, back, cx + 3, floor + 14, back + 1, BLACK_STEEL);
}

/** Amber blown-glass globe on a brass cord from `ceiling` (exclusive) down to `drop` cells. */
function globePendant(c: FineCanvas, cx: number, ceiling: number, cz: number, drop: number, radius: number): void {
  const centre = ceiling - drop;
  c.fill(cx, centre + radius - 1, cz, cx + 1, ceiling, cz + 1, BRASS);
  c.ellipsoid(cx + 0.5, centre, cz + 0.5, radius, radius * 0.92, radius, (x, y, z) =>
    Math.hypot(x + 0.5 - cx - 0.5, y + 0.5 - centre, z + 0.5 - cz - 0.5) < radius - 1.2 ? LAMP : AMBER_GLASS,
  );
}

/** A potted indoor plant: cream pot and a loose leaf crown, all leaves joined to the stem. */
function pottedPlant(c: FineCanvas, cx: number, floor: number, cz: number, height: number, seed: number): void {
  c.shaft(cx + 0.5, cz + 0.5, 3.2, floor, floor + 8, CREAM);
  c.fill(cx - 1, floor + 7, cz - 1, cx + 2, floor + 8, cz + 2, WALNUT);
  c.fill(cx, floor + 8, cz, cx + 1, floor + height, cz + 1, WALNUT);
  c.ellipsoid(cx + 0.5, floor + height - 3, cz + 0.5, 5, 6, 5, (x, y, z) => (hash3(x, y, z, seed) < 0.45 ? DEEP_LEAF : LEAF));
}

// ------------------------------------------------------------------------------------- curtain wall

/** A full-height opening in a curtain wall, in whole 2 m bays. */
export interface CurtainOpening {
  storey: number;
  firstBay: number;
  bays: number;
}

/**
 * Curtain wall on 2 m bays and 4 m storeys (photo 11: 1.5-2 m modules, 1-voxel mullions, glass
 * recessed 2-4 voxels). The template frame has local x along the wall, local z inward, z = 0 at
 * `outsideM` beyond the lot line. The 20 cm glass core sits 0.2-0.4 m inside the lot line.
 */
export const CURTAIN_WALL = {
  bayM: 2,
  storeyM: 4,
  /** Volume floor: 0.6 m below the ground-floor top at 5.2 m. */
  baseY: 4.6,
  outsideM: 0.6,
  depthM: 1.6,
  /** Glass core from lot line + 0.2 to + 0.4. */
  coreM: 0.2,
  /** Vision opening, measured from the floor top. */
  sillM: 1.2,
  headM: 3.2,
  /** Glass core height above each floor top: up to the next perimeter beam. */
  coreHeightM: 3.4,
  /** Round columns: the core voxel lies 0.6-0.8 m inside the lot line, first at 3 m then every 6 m. */
  columnDepthM: 0.6,
  columnFirstM: 3,
  columnSpacingM: 6,
  parapetM: 1,
} as const;

/** Bays that read as open vision panes: their glass core is cut away from sill to head. */
export const curtainVisionBay = (bay: number): boolean => bay % 3 === 1;

export const curtainOpeningCovers = (openings: readonly CurtainOpening[], storey: number, bay: number): boolean =>
  openings.some((opening) => opening.storey === storey && bay >= opening.firstBay && bay < opening.firstBay + opening.bays);

/** Start of each column core voxel along the wall, metres, for one storey. */
export function curtainColumnOffsets(lengthM: number, openings: readonly CurtainOpening[], storey: number): number[] {
  const offsets: number[] = [];
  for (let offset = CURTAIN_WALL.columnFirstM; offset + 0.2 <= lengthM; offset += CURTAIN_WALL.columnSpacingM)
    if (!curtainOpeningCovers(openings, storey, Math.floor(offset / CURTAIN_WALL.bayM))) offsets.push(offset);
  return offsets;
}

export function curtainWallTemplate(lengthM: number, extensionM: number, storeys: number, openings: readonly CurtainOpening[]): VoxelVolume {
  const start = cells(extensionM),
    length = cells(lengthM),
    bays = Math.round(lengthM / CURTAIN_WALL.bayM);
  const storey = cells(CURTAIN_WALL.storeyM);
  const roof = storeys * storey;
  const c = new FineCanvas(length + 2 * start, roof + 27, cells(CURTAIN_WALL.depthM));
  const lot = cells(CURTAIN_WALL.outsideM),
    core = lot + cells(CURTAIN_WALL.coreM),
    inner = core + CELLS_PER_WORLD_VOXEL;
  const { sx } = c;
  // Slab-edge spandrel bands, with a cedar sun lip under each upper floor.
  for (let level = 0; level <= storeys; level++) {
    const base = level * storey;
    c.fill(0, level === 0 ? 8 : base, lot - 3, sx, base + 11, lot, ALUMINIUM);
    if (level > 0 && level < storeys) {
      c.fill(0, base, lot - 7, sx, base + 2, lot, CEDAR);
      c.fill(0, base + 2, lot - 7, sx, base + 3, lot - 6, ALUMINIUM);
    }
  }
  // Parapet over its 20 cm core, cedar soffit under a projecting aluminium coping.
  c.fill(0, roof + 9, lot, sx, roof + 24, inner + 1, ALUMINIUM);
  c.fill(0, roof + 24, 0, sx, roof + 27, inner + 3, ALUMINIUM);
  c.fill(0, roof + 22, 0, sx, roof + 24, 1, ALUMINIUM);
  c.fill(0, roof + 23, 1, sx, roof + 24, lot - 3, CEDAR);
  // Mullions run from the plinth to the roof band; every other one carries a shallow fin.
  for (let bay = 0; bay <= bays; bay++) {
    const u = start + Math.min(bay * 30, length - 1);
    c.fill(u, 8, lot - 1, u + 1, roof + 11, core, ALUMINIUM);
    c.fill(u, 9, inner, u + 1, roof, inner + 1, ALUMINIUM);
    if (bay % 2 === 0) c.fill(u, 9, lot - 5, u + 1, roof, lot - 1, ALUMINIUM);
  }
  for (let level = 0; level < storeys; level++) {
    const floor = level * storey + 9,
      ceiling = floor + cells(CURTAIN_WALL.coreHeightM);
    const sill = floor + cells(CURTAIN_WALL.sillM),
      head = floor + cells(CURTAIN_WALL.headM);
    for (let bay = 0; bay < bays; bay++) {
      const u = start + bay * 30;
      if (curtainOpeningCovers(openings, level, bay)) {
        c.fill(u + 1, ceiling - 3, lot, u + 30, ceiling, inner + 1, ALUMINIUM);
        c.fill(u + 1, floor, lot, u + 30, floor + 1, inner + 1, STAINLESS);
        continue;
      }
      const vision = curtainVisionBay(bay);
      if (!vision) {
        c.fill(u + 15, floor, core - 2, u + 16, ceiling, core, ALUMINIUM);
        c.fill(u + 15, floor, inner, u + 16, ceiling, inner + 1, ALUMINIUM);
      }
      for (const row of [sill - 1, head]) {
        c.fill(u + 1, row, core - 2, u + 30, row + 1, core, ALUMINIUM);
        c.fill(u + 1, row, inner, u + 30, row + 1, inner + 1, ALUMINIUM);
      }
      if (vision) {
        // Line the cut in the 20 cm core: a 1-cell frame inside the opening on all four edges.
        const left = u + 3,
          right = u + 27;
        c.fill(left, sill, core - 1, left + 1, head, inner + 1, ALUMINIUM);
        c.fill(right - 1, sill, core - 1, right, head, inner + 1, ALUMINIUM);
        c.fill(left, sill, core - 1, right, sill + 1, inner + 1, ALUMINIUM);
        c.fill(left, head - 1, core - 1, right, head, inner + 1, ALUMINIUM);
      }
    }
    // Full-height openings: no slab band above the floor line and no mullions inside the opening.
    for (const opening of openings) {
      if (opening.storey !== level) continue;
      const u0 = start + opening.firstBay * 30,
        u1 = start + (opening.firstBay + opening.bays) * 30;
      c.fill(u0 + 1, floor, lot - 7, u1, floor + 3, lot, 0);
      for (let bay = opening.firstBay + 1; bay < opening.firstBay + opening.bays; bay++) {
        const u = start + bay * 30;
        c.fill(u, floor + 1, lot - 5, u + 1, ceiling - 3, inner + 1, 0);
      }
    }
    // Round plaster columns, 0.44 m across, up to the slab soffit, on a stainless shoe.
    for (const offset of curtainColumnOffsets(lengthM, openings, level)) {
      const cu = start + cells(offset) + 1.5,
        cz = lot + cells(CURTAIN_WALL.columnDepthM) + 1.5;
      c.shaft(cu, cz, 3.3, floor, floor + 66 - 9, WHITE_PLASTER);
      c.shaft(cu, cz, 3.9, floor, floor + 2, STAINLESS);
      c.shaft(cu, cz, 3.9, floor + 52, floor + 53, STAINLESS);
    }
  }
  return c.volume;
}

// ------------------------------------------------------------------------------------- skybridges

/** A straight glazed link: deck top falls linearly from `startTopM` to `endTopM` over `lengthM`. */
export interface SkybridgeSpecification {
  lengthM: number;
  widthM: number;
  startTopM: number;
  endTopM: number;
}

export const skybridgeLine = (spec: SkybridgeSpecification, t: number): number => spec.startTopM + ((spec.endTopM - spec.startTopM) * t) / spec.lengthM;

/** Top of the 20 cm deck in the voxel column starting `t` metres along: never above the visible floor. */
export function skybridgeCoarseTop(spec: SkybridgeSpecification, t: number): number {
  const low = Math.min(skybridgeLine(spec, t), skybridgeLine(spec, Math.min(spec.lengthM, t + 0.2)));
  return Math.floor(low * 5 + 1e-6) / 5;
}

/** Glass height of the 20 cm side cores above the coarse deck. */
export const SKYBRIDGE_GLASS_M = 2.4;

/** Lowest point of the template volume and its height, both on the 20 cm lattice. */
export function skybridgeExtent(spec: SkybridgeSpecification): { baseY: number; heightM: number } {
  const low = Math.min(spec.startTopM, spec.endTopM),
    high = Math.max(spec.startTopM, spec.endTopM);
  const baseY = Math.floor((low - 0.8) * 5 + 1e-6) / 5;
  return { baseY, heightM: Math.ceil((high + 2.8 - baseY) * 5 - 1e-6) / 5 };
}

/**
 * Glazed pedestrian skybridge: a box-girder fascia and soffit under a smooth fine floor, full-height
 * glass between 1 m mullions, a sloped oak handrail, an aluminium head band and a roof with a glazed
 * ridge and a warm linear light. The 20 cm deck and glass side cores run inside it. Local z: 0.2 m
 * margin, then the deck width.
 */
export function glassSkybridgeTemplate(spec: SkybridgeSpecification): VoxelVolume {
  const { baseY, heightM } = skybridgeExtent(spec);
  const length = cells(spec.lengthM),
    width = cells(spec.widthM);
  const c = new FineCanvas(length, cells(heightM), width + 6);
  const row = (y: number) => (y - baseY) * CELLS_PER_METRE;
  // Deck from local z 3 to 3 + width; 20 cm glass cores at [3, 6) and [width, width + 3).
  const near = 3,
    far = width;
  for (let x = 0; x < length; x++) {
    const t = (x + 0.5) / CELLS_PER_METRE;
    const line = skybridgeLine(spec, t);
    const coarse = skybridgeCoarseTop(spec, Math.floor(t * 5 + 1e-6) / 5);
    let floorTop = Math.ceil(row(line) - 1e-6);
    if (floorTop <= Math.round(row(coarse))) floorTop = Math.round(row(coarse)) + 1;
    const soffit = Math.floor(row(line - 0.63));
    const headLow = Math.floor(row(line + 2.2)),
      headHigh = Math.ceil(row(line + SKYBRIDGE_GLASS_M + 0.05)) + 1;
    // Floor: honed stone with a joint every 1.2 m.
    c.fill(x, floorTop - 1, near + 3, x + 1, floorTop, far, x % 18 === 0 ? ALUMINIUM : WHITE_PLASTER);
    // Box-girder fascia on both faces and the soffit under the deck.
    for (const [a, b] of [
      [0, near],
      [far + 3, far + 6],
    ])
      c.fill(x, soffit, a, x + 1, floorTop + 3, b, ALUMINIUM);
    c.fill(x, soffit, near, x + 1, soffit + 2, far + 3, ALUMINIUM);
    if (x % 30 < 2) c.fill(x, soffit - 2, near, x + 1, soffit, far + 3, ALUMINIUM);
    // Skirting inside the glass, head band over the glass tops, roof above.
    for (const side of [near + 3, far - 1]) c.fill(x, floorTop - 1, side, x + 1, floorTop + 3, side + 1, ALUMINIUM);
    for (const [a, b] of [
      [near - 1, near + 4],
      [far - 1, far + 4],
    ])
      c.fill(x, headLow, a, x + 1, headHigh, b, ALUMINIUM);
    c.fill(x, headHigh - 2, 0, x + 1, headHigh, far + 6, ALUMINIUM);
    c.fill(x, headHigh - 2, near + 9, x + 1, headHigh - 1, far - 6, x % 15 === 0 ? ALUMINIUM : GLASS);
    c.fill(x, headHigh - 3, near + 7, x + 1, headHigh - 2, near + 9, CEDAR);
    c.fill(x, headHigh - 3, far - 9, x + 1, headHigh - 2, far - 7, CEDAR);
    c.fill(x, headHigh - 3, (near + far) / 2 + 1, x + 1, headHigh - 2, (near + far) / 2 + 3, LAMP);
    // Mullions every metre on both glass faces, and a sloped oak handrail on the inside.
    if (x % 15 === 0)
      for (const side of [near - 1, near + 3, far - 1, far + 3]) c.fill(x, floorTop, side, x + 1, headLow, side + 1, ALUMINIUM);
    if (x % 15 === 0) for (const side of [near + 4, far - 2]) c.fill(x, floorTop + 12, side, x + 1, floorTop + 14, side + 1, STAINLESS);
    for (const side of [near + 5, far - 3]) c.fill(x, Math.round(row(line + 0.9)), side, x + 1, Math.round(row(line + 0.9)) + 2, side + 1, CEDAR);
  }
  return c.volume;
}

/** Deck top and the 20 cm planter cores of the planted Garden Bridge (all flat). */
export const GARDEN_BRIDGE = { baseY: 12.4, deckTopM: 13.2, deckDepthM: 0.4, planterM: 0.6, planterHeightM: 0.8, marginM: 0.4 } as const;

/**
 * Planted Garden Bridge (Salesforce Park language): cedar decking between two raised planters clad in
 * cedar battens with stone copings, grasses, shrubs and two small olive trees, a slim black-steel
 * balustrade on the planter edges, steel edge girders and a cedar soffit. Local x runs along the bridge.
 */
export function gardenBridgeTemplate(lengthM: number, widthM: number): VoxelVolume {
  const length = cells(lengthM),
    margin = cells(GARDEN_BRIDGE.marginM),
    width = cells(widthM);
  const c = new FineCanvas(length, 54, width + 2 * margin);
  const deck = cells(GARDEN_BRIDGE.deckTopM - GARDEN_BRIDGE.baseY),
    under = deck - cells(GARDEN_BRIDGE.deckDepthM);
  const planter = cells(GARDEN_BRIDGE.planterM),
    coping = deck + cells(GARDEN_BRIDGE.planterHeightM);
  const left = margin,
    right = margin + width;
  // Edge girders, downstand ribs, cedar soffit with walnut seams.
  for (const [a, b] of [
    [left - 3, left],
    [right, right + 3],
  ])
    c.fill(0, under - 4, a, length, deck + 2, b, ALUMINIUM);
  for (let x = 0; x < length; x++) c.fill(x, under - 2, left, x + 1, under, right, x % 4 === 3 ? WALNUT : CEDAR);
  for (let x = 0; x < length; x += 30) c.fill(x, under - 4, left, x + 2, under - 2, right, ALUMINIUM);
  // Decking boards across the walk.
  for (let x = 0; x < length; x++) {
    const board = Math.floor(x / 3);
    const tone = x % 3 === 2 ? WALNUT : hash3(board, 0, 0, 71) < 0.2 ? PAINTED_WOOD : CEDAR;
    c.fill(x, deck, left + planter, x + 1, deck + 1, right - planter, tone);
  }
  // Planters: cedar battens outside and in, stone coping, dark soil.
  for (const [inner, outer, sign] of [
    [left + planter, left, -1],
    [right - planter, right, 1],
  ]) {
    const low = Math.min(inner, outer),
      high = Math.max(inner, outer);
    c.fill(0, deck, low - 1, length, coping + 1, high + 1, CEDAR);
    for (let x = 0; x < length; x += 2) {
      c.fill(x, deck, sign < 0 ? low - 2 : high + 1, x + 1, coping, sign < 0 ? low - 1 : high + 2, WALNUT);
      c.fill(x, deck + 1, sign < 0 ? high + 1 : low - 2, x + 1, coping, sign < 0 ? high + 2 : low - 1, WALNUT);
    }
    c.fill(0, coping, low - 2, length, coping + 1, low + 1, WHITE_PLASTER);
    c.fill(0, coping, high - 1, length, coping + 1, high + 2, WHITE_PLASTER);
    c.fill(0, coping, low + 1, length, coping + 1, high - 1, WALNUT);
    // Black-steel balustrade on the outer coping: posts every metre, a mid rail and a cap rail.
    const edge = sign < 0 ? low - 2 : high + 1;
    for (let x = 1; x < length; x += 15) c.fill(x, coping + 1, edge, x + 1, coping + 10, edge + 1, BLACK_STEEL);
    c.fill(0, coping + 5, edge, length, coping + 6, edge + 1, BLACK_STEEL);
    c.fill(0, coping + 9, edge, length, coping + 11, edge + 1, BLACK_STEEL);
    // Grasses, flowering perennials, clipped shrubs and two small olive trees per bed.
    for (let x = 0; x < length; x++)
      for (let z = low + 1; z < high - 1; z++) {
        const sample = hash3(x, z, sign, 404);
        if (sample < 0.42) {
          const height = 2 + Math.floor(hash3(x, z, sign, 405) * 7);
          c.fill(x, coping + 1, z, x + 1, coping + 1 + height, z + 1, sample < 0.2 ? DEEP_LEAF : LEAF);
          if (sample < 0.035) c.put(x, coping + 1 + height, z, [OCHRE, CORAL, CREAM][Math.floor(hash3(x, z, 7, 406) * 3)]);
        }
      }
    for (let x = 12; x < length - 8; x += 22) {
      const r = 3.5 + hash3(x, sign, 0, 407) * 1.5;
      c.ellipsoid(x + 0.5, coping + 1 + r * 0.7, (low + high) / 2, r, r * 0.8, Math.min(r, (high - low) / 2 - 0.5), (a, b, d) => (hash3(a, b, d, 408) < 0.5 ? DEEP_LEAF : LEAF));
    }
    for (const x of sign < 0 ? [60, 210] : [135, 270]) {
      const z = Math.floor((low + high) / 2);
      c.fill(x, coping + 1, z, x + 1, coping + 14, z + 1, WALNUT);
      c.ellipsoid(x + 0.5, coping + 18, z + 0.5, 7, 5, 6, (a, b, d) => (hash3(a, b, d, 409) < 0.55 ? LEAF : DEEP_LEAF));
    }
  }
  c.keepConnected((x, y, z) => y <= coping);
  return c.volume;
}

// ------------------------------------------------------------------------------------- light court stair

/**
 * One full turn about the court centre: 40 steps of 0.2 m from 5.4 m, treads between radius 2.53 m
 * and 4.67 m, entered from the west at the ground floor, landing east at the first floor and west at
 * the second. `angle` is measured as in the original survey: 0 points west and rises through south.
 */
export const COURT_STAIR = { centreX: 96, centreZ: 139, firstTopM: 5.4, riseM: 0.2, steps: 40, innerM: 2.53, outerM: 4.67, coreInnerM: 2.8, coreOuterM: 4.4, baseY: 4.6, halfM: 4.8, heightM: 10.2 } as const;

export const courtStairAngle = (x: number, z: number): number => Math.atan2(z - COURT_STAIR.centreZ, x - COURT_STAIR.centreX) + Math.PI;
export const courtStairStep = (x: number, z: number): number =>
  Math.min(COURT_STAIR.steps - 1, Math.floor((COURT_STAIR.steps * courtStairAngle(x, z)) / (2 * Math.PI)));

/** Tread top of the 20 cm step core whose voxel starts at survey (x, z): the lowest fine tread above it. */
export function courtStairCoreTop(x: number, z: number): number | null {
  const radius = Math.hypot(x + 0.1 - COURT_STAIR.centreX, z + 0.1 - COURT_STAIR.centreZ);
  if (radius < COURT_STAIR.coreInnerM || radius > COURT_STAIR.coreOuterM) return null;
  const steps: number[] = [];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) steps.push(courtStairStep(x + (i + 0.5) / 15, z + (j + 0.5) / 15));
  const low = Math.min(...steps),
    high = Math.max(...steps);
  // A voxel on the west seam holds both the first and the last steps: keep its centre's step.
  const step = high - low > COURT_STAIR.steps / 2 ? courtStairStep(x + 0.1, z + 0.1) : low;
  return COURT_STAIR.firstTopM + COURT_STAIR.riseM * step;
}

const courtStairLanding = (angle: number): boolean => angle < 0.26 || angle > 2 * Math.PI - 0.26 || Math.abs(angle - Math.PI) < 0.26;

/**
 * Curving white plaster stair: smooth helicoid soffit and stringers, oak treads, an outer plaster
 * parapet with a recessed oak handrail, slim steel stanchions and an oak rail on the well side, and a
 * round cedar planter with grasses, a boulder and a small olive tree in the well (photo 12).
 */
export function courtStairTemplate(): VoxelVolume {
  const S = COURT_STAIR;
  const size = cells(2 * S.halfM);
  const c = new FineCanvas(size, cells(S.heightM), size);
  const x0 = S.centreX - S.halfM,
    z0 = S.centreZ - S.halfM;
  const row = (y: number) => (y - S.baseY) * CELLS_PER_METRE;
  const continuous = (angle: number) => S.firstTopM + S.riseM * ((S.steps * angle) / (2 * Math.PI));
  // The waist hides every 20 cm core under it: the largest gap between the smooth tread line and the
  // bottom of the 0.4 m core below it, plus one cell.
  let waist = 0;
  for (let i = 0; i < size; i++)
    for (let j = 0; j < size; j++) {
      const x = x0 + (i + 0.5) / 15,
        z = z0 + (j + 0.5) / 15;
      const top = courtStairCoreTop(Math.floor(x * 5) / 5, Math.floor(z * 5) / 5);
      if (top !== null) waist = Math.max(waist, continuous(courtStairAngle(x, z)) - (top - 0.4));
    }
  waist += 1 / 15;
  const floorRow = Math.round(row(5.2));
  for (let i = 0; i < size; i++)
    for (let j = 0; j < size; j++) {
      const x = x0 + (i + 0.5) / 15,
        z = z0 + (j + 0.5) / 15;
      const radius = Math.hypot(x - S.centreX, z - S.centreZ);
      const angle = courtStairAngle(x, z);
      if (radius >= S.innerM && radius <= S.outerM) {
        const step = courtStairStep(x, z);
        const tread = Math.round(row(S.firstTopM + S.riseM * step)) + 1;
        const smooth = continuous(angle);
        const soffit = Math.max(floorRow, Math.floor(row(smooth - waist)));
        c.fill(i, soffit, j, i + 1, tread - 1, j + 1, WHITE_PLASTER);
        c.put(i, tread - 1, j, CEDAR);
        if (radius > S.outerM - 0.2 && !courtStairLanding(angle)) {
          // Outer parapet: smooth helical top, recessed handrail slot with an oak rail.
          const top = Math.floor(row(smooth + 1.02));
          c.fill(i, tread, j, i + 1, top, j + 1, WHITE_PLASTER);
          if (radius < S.outerM - 0.12) {
            const rail = Math.floor(row(smooth + 0.86));
            c.fill(i, rail - 1, j, i + 1, rail + 2, j + 1, 0);
            c.put(i, rail, j, CEDAR);
          }
        } else if (radius < S.innerM + 0.1) {
          // Well side: plaster stringer edge, stanchions every 0.33 m of arc, oak rail on top.
          const top = Math.floor(row(smooth + 0.98));
          const arc = Math.floor((angle * S.innerM) / 0.33);
          const next = Math.floor(((angle + 0.03) * S.innerM) / 0.33);
          if (arc !== next) c.fill(i, tread, j, i + 1, top, j + 1, ALUMINIUM);
          c.fill(i, top, j, i + 1, top + 2, j + 1, CEDAR);
        }
      } else if (radius < 2.15) {
        // Well planter: cedar ring, soil, grasses.
        const planterTop = floorRow + 9;
        if (radius > 1.95) c.fill(i, floorRow, j, i + 1, planterTop, j + 1, (i + j) % 2 ? CEDAR : WALNUT);
        else {
          c.fill(i, floorRow, j, i + 1, planterTop - 1, j + 1, WALNUT);
          const sample = hash3(i, j, 5, 501);
          if (sample < 0.4) c.fill(i, planterTop - 1, j, i + 1, planterTop - 1 + 2 + Math.floor(hash3(i, j, 6, 502) * 9), j + 1, sample < 0.18 ? DEEP_LEAF : LEAF);
        }
      }
    }
  // Boulder and a small olive tree in the well.
  const mid = size / 2;
  const planterTop = floorRow + 9;
  c.ellipsoid(mid - 22, planterTop + 2, mid + 6, 6, 5, 6, (a, b, d) => (hash3(a >> 1, b >> 1, d >> 1, 503) < 0.5 ? CONCRETE : CHARCOAL));
  c.fill(mid + 21, planterTop - 1, mid - 5, mid + 23, planterTop + 40, mid - 3, WALNUT);
  c.fill(mid + 16, planterTop + 30, mid - 5, mid + 22, planterTop + 31, mid - 4, WALNUT);
  c.ellipsoid(mid + 20, planterTop + 46, mid - 4, 11, 8, 11, (a, b, d) => (hash3(a, b, d, 504) < 0.55 ? LEAF : DEEP_LEAF));
  c.keepConnected((x, y) => y <= floorRow + 1);
  return c.volume;
}

/** Balustrade round the light-court void on the first and second floors, from 0.4 m below the first floor. */
export const COURT_BALUSTRADE = { baseY: 8.8, storeys: 2, depthM: 0.4 } as const;

/** A stretch of balustrade left open for a stair landing: storey (0 first floor) and the range along it, metres. */
export interface BalustradeGap {
  storey: number;
  fromM: number;
  toM: number;
}

/**
 * Slab-edge balustrade over two storeys: a white plaster fascia that hides the 20 cm slab edge, a
 * stainless base channel, slim black-steel balusters every 0.2 m and a flat oak handrail on a steel
 * flat. Local z: cells 0-2 lie over the floor-edge voxel, cell 3 hangs over the void as the fascia.
 */
export function courtBalustradeTemplate(lengthM: number, gaps: readonly BalustradeGap[]): VoxelVolume {
  const c = new FineCanvas(cells(lengthM), STOREY + 24, cells(COURT_BALUSTRADE.depthM));
  for (let storey = 0; storey < COURT_BALUSTRADE.storeys; storey++) {
    const floor = storey * STOREY + 6;
    const open = (x: number) => gaps.some((gap) => gap.storey === storey && x >= cells(gap.fromM) && x < cells(gap.toM));
    for (let x = 0; x < c.sx; x++) {
      if (open(x)) continue;
      c.fill(x, floor - 6, 3, x + 1, floor + 1, 4, WHITE_PLASTER);
      c.fill(x, floor, 0, x + 1, floor + 1, 3, STAINLESS);
      if (x % 3 === 1) c.fill(x, floor + 1, 1, x + 1, floor + 15, 2, BLACK_STEEL);
      c.fill(x, floor + 14, 1, x + 1, floor + 15, 2, BLACK_STEEL);
      c.fill(x, floor + 15, 0, x + 1, floor + 16, 3, CEDAR);
    }
    // Terminal posts at the ends of each run.
    for (let x = 0; x < c.sx; x++) {
      const end = !open(x) && (x === 0 || x === c.sx - 1 || open(x - 1) || open(x + 1));
      if (end) c.fill(x, floor + 1, 0, x + 1, floor + 16, 3, BLACK_STEEL);
    }
  }
  return c.volume;
}

// ------------------------------------------------------------------------------------- switchback stairs

/**
 * Two 1.6 m flights of ten 0.2 m risers and 0.4 m goings with a full-width half landing, inside a
 * 3.4 m by 5.8 m opening (the footprint of `CityBuilder.stairs`). The 20 cm tread cores stay for
 * walking; the template adds a 0.2 m margin round them.
 */
export const SWITCHBACK_STAIR = { widthM: 3.4, lengthM: 5.8, flightM: 1.6, wellM: 0.2, marginM: 0.2, steps: 10, riseM: 0.2, goingM: 0.4, landingM: 2 } as const;

export interface SwitchbackStairStyle {
  finish: 'timber' | 'steel';
  /** Flights run towards local -z (the survey `reverse`). */
  reverse: boolean;
  storeys: number;
  /** Guard rails round the opening on each upper floor. */
  upperGuards: boolean;
}

/**
 * Fine skin of a switchback stair: treads with nosings and risers over the 20 cm cores, sloped
 * stringers and soffits that hide the stepped core undersides, a fascia and soffit round the landing,
 * slim balusters with a sloped handrail on every free edge and, when asked, guards round the opening
 * in each upper floor.
 */
export function switchbackStairTemplate(style: SwitchbackStairStyle): VoxelVolume {
  const S = SWITCHBACK_STAIR;
  const margin = cells(S.marginM);
  const c = new FineCanvas(cells(S.widthM) + 2 * margin, style.storeys * STOREY + 18, cells(S.lengthM) + 2 * margin);
  const timber = style.finish === 'timber';
  const treadMaterial = timber ? CEDAR : STAINLESS,
    stringerMaterial = timber ? WALNUT : BLACK_STEEL,
    railMaterial = timber ? CEDAR : STAINLESS;
  // Local s runs along the flights from the start of the footprint; z is its mirror when reversed.
  const zOf = (s: number) => (style.reverse ? c.sz - 1 - (s + margin) : s + margin);
  const put = (x: number, y: number, s: number, m: number) => c.put(x + margin, y, zOf(s), m);
  const column = (x: number, y0: number, y1: number, s: number, m: number) => {
    for (let y = Math.max(0, y0); y < y1; y++) put(x, y, s, m);
  };
  const flight = cells(S.flightM),
    going = cells(S.goingM),
    rise = cells(S.riseM),
    run = S.steps * going,
    landingEnd = cells(S.lengthM),
    width = cells(S.widthM);
  const second = flight + cells(S.wellM);
  for (let storey = 0; storey < style.storeys; storey++) {
    const floor = storey * STOREY;
    // Smooth lines through the nosings (top) and under the stepped cores (soffit), rows per s cell.
    const up = (s: number) => floor + rise + (s * rise) / going,
      upSoffit = (s: number) => floor + (s * rise) / going - 2 * rise - 1;
    const down = (s: number) => floor + 2 * cells(S.landingM) + rise - (s * rise) / going,
      downSoffit = (s: number) => floor + 2 * cells(S.landingM) - 2 * rise - (s * rise) / going - 1;
    const flights: Array<[number, number, (s: number) => number, (s: number) => number, number]> = [
      [0, flight, up, upSoffit, 1],
      [second, width, down, downSoffit, -1],
    ];
    for (const [x0, x1, top, soffit, direction] of flights) {
      for (let s = -1; s <= run; s++) {
        const inRun = s >= 0 && s < run;
        const step = Math.floor(Math.max(0, Math.min(run - 1, s)) / going);
        const coreTop = direction > 0 ? floor + rise * (step + 1) : floor + 2 * cells(S.landingM) - rise * step;
        if (inRun) for (let x = x0; x < x1; x++) put(x, coreTop, s, (s % going === (direction > 0 ? 0 : going - 1)) && timber ? WALNUT : treadMaterial);
        // Riser plate in front of each core and its nosing.
        const front = direction > 0 ? s % going === going - 1 && s + 1 < run : s % going === 0 && s > 0;
        if (inRun && front) {
          const nextTop = direction > 0 ? floor + rise * (step + 2) : floor + 2 * cells(S.landingM) - rise * (step - 1);
          for (let x = x0; x < x1; x++) column(x, coreTop + 1, nextTop + 1, s, stringerMaterial);
        }
        if (s === -1 && direction > 0) for (let x = x0; x < x1; x++) column(x, floor, floor + rise + 1, s, stringerMaterial);
        // Stringers on both sides and a sloped soffit under the flight.
        const low = Math.max(floor, Math.floor(soffit(s + 0.5))),
          high = Math.ceil(top(s + 0.5)) + 2;
        for (const x of [x0 - 1, x1]) column(x, low, high, s, stringerMaterial);
        if (inRun) for (let x = x0; x < x1; x++) if (low > floor) put(x, low, s, timber ? WALNUT : BLACK_STEEL);
        // Balusters every third cell and a handrail 0.9 m over the nosing line.
        const rail = Math.round(top(s + 0.5) + cells(0.9));
        for (const x of [x0 - 1, x1]) {
          if (s % 3 === 1) column(x, high, rail, s, BLACK_STEEL);
          column(x, rail, rail + 2, s, railMaterial);
        }
      }
    }
    // Half landing: surface, fascia and soffit round the free edges, balusters and rail on the end.
    const landingTop = floor + cells(S.landingM);
    for (let s = run; s < landingEnd + 1; s++)
      for (let x = -1; x <= width; x++) {
        const edge = x === -1 || x === width || s === landingEnd;
        if (!edge) {
          put(x, landingTop, s, treadMaterial);
          put(x, landingTop - 7, s, timber ? WALNUT : BLACK_STEEL);
          continue;
        }
        column(x, landingTop - 7, landingTop + 2, s, stringerMaterial);
        const rail = landingTop + cells(0.9) + 1;
        if ((s + x) % 3 === 1) column(x, landingTop + 2, rail, s, BLACK_STEEL);
        column(x, rail, rail + 1, s, railMaterial);
      }
    // Guards round the opening in the floor above: both long sides and the landing end.
    if (style.upperGuards) {
      const upper = floor + STOREY;
      const guard = (x: number, s: number) => {
        if ((x + s) % 3 === 1) column(x, upper, upper + cells(0.95), s, BLACK_STEEL);
        column(x, upper + cells(0.95), upper + cells(0.95) + 1, s, railMaterial);
        put(x, upper, s, stringerMaterial);
      };
      for (let s = 0; s <= landingEnd; s++) {
        guard(-1, s);
        guard(width, s);
      }
      for (let x = 0; x < width; x++) guard(x, landingEnd);
    }
  }
  return c.volume;
}

// ------------------------------------------------------------------------------------- sightline screens

/**
 * The Bell Exchange sightline screens inside the studio (built by the street pass as plain 20 cm
 * boxes, which must stay for the sightline proof) get a fine skin: `archive` is a walnut archive
 * cabinet with cedar doors, raised walnut frames and brass pulls; `slats` is a cedar slatted partition
 * on a walnut backing. Both carry a stone coping with a planted trough on top.
 */
export interface ScreenCladding {
  style: 'archive' | 'slats';
  /** Template size and the clad boxes (x0, z0, x1, z1), metres from the template origin. */
  sizeM: readonly [number, number, number];
  boxes: ReadonlyArray<readonly [number, number, number, number]>;
  /** Top of the boxes above the template origin. */
  topM: number;
  /** Cells left bare, metres from the template origin (another assembly occupies them). */
  skip?: (x: number, y: number, z: number) => boolean;
}

export function screenCladdingTemplate(spec: ScreenCladding): VoxelVolume {
  const c = new FineCanvas(cells(spec.sizeM[0]), cells(spec.sizeM[1]), cells(spec.sizeM[2]));
  const top = cells(spec.topM);
  const skip = (x: number, y: number, z: number) => spec.skip?.((x + 0.5) / 15, (y + 0.5) / 15, (z + 0.5) / 15) ?? false;
  const put = (x: number, y: number, z: number, m: number) => {
    if (!skip(x, y, z)) c.put(x, y, z, m);
  };
  for (const box of spec.boxes) {
    const [x0, z0, x1, z1] = box.map(cells);
    // Faces: `along` runs along the face, `out` is the distance outside the box (1 or 2 cells).
    const face = (along: number, start: number, end: number, place: (a: number, y: number, out: number, m: number) => void) => {
      for (let a = start; a < end; a++) {
        const w = a - start;
        for (let y = 0; y < top; y++) {
          if (y < 3) {
            place(a, y, 1, CHARCOAL);
            continue;
          }
          if (spec.style === 'archive') {
            if (y >= top - 4) {
              place(a, y, 1, WALNUT);
              if (y === top - 2) place(a, y, 2, CEDAR);
              continue;
            }
            const door = w % 9;
            place(a, y, 1, door === 0 ? WALNUT : CEDAR);
            const frame = door === 0 || door === 1 || door === 8 || y < 5 || y >= top - 6;
            if (frame) place(a, y, 2, WALNUT);
            const handle = Math.floor(w / 9) % 2 ? 2 : 7;
            if (door === handle && y >= 14 && y < 20) place(a, y, 2, BRASS);
          } else {
            place(a, y, 1, WALNUT);
            if ((along + w) % 2 === 0 && y < top - 2) place(a, y, 2, CEDAR);
            if (y >= top - 2) place(a, y, 2, WHITE_PLASTER);
          }
        }
      }
    };
    face(0, z0 - 1, z1 + 1, (a, y, out, m) => put(x0 - out, y, a, m));
    face(0, z0 - 1, z1 + 1, (a, y, out, m) => put(x1 - 1 + out, y, a, m));
    face(1, x0, x1, (a, y, out, m) => put(a, y, z0 - out, m));
    face(1, x0, x1, (a, y, out, m) => put(a, y, z1 - 1 + out, m));
    // Coping over the box with a cedar trough of grasses and a few flowers.
    for (let x = x0 - 2; x < x1 + 2; x++)
      for (let z = z0 - 2; z < z1 + 2; z++) {
        put(x, top, z, WHITE_PLASTER);
        const inner = x >= x0 + 1 && x < x1 - 1 && z >= z0 + 1 && z < z1 - 1;
        const rim = x >= x0 && x < x1 && z >= z0 && z < z1 && !inner;
        if (rim) for (let y = top + 1; y < top + 4; y++) put(x, y, z, CEDAR);
        if (!inner) continue;
        put(x, top + 1, z, WALNUT);
        const sample = hash3(x, z, top, 611);
        if (sample < 0.5) {
          const height = 3 + Math.floor(hash3(x, z, 3, 612) * 8);
          for (let y = top + 2; y < top + 2 + height; y++) put(x, y, z, sample < 0.22 ? DEEP_LEAF : LEAF);
          if (sample < 0.04) put(x, top + 2 + height, z, [OCHRE, CORAL, CREAM][Math.floor(hash3(x, z, 9, 613) * 3)]);
        }
      }
  }
  return c.volume;
}

// ------------------------------------------------------------------------------------- studio rooms

/** Fine rows of one 4 m storey: floor top at row 9 of each 60, slab soffit at row 66. */
const STOREY = 60;
const FLOOR_ROW = 9;

/** Conference pod footprint inside its template, metres from the volume origin. */
export const CONFERENCE_POD = {
  sizeM: [7.6, 12.6, 6.4] as const,
  /** 20 cm cores: glass on the north, south and east sides, oak feature wall on the west. */
  glassWalls: [
    [0.2, 0.2, 7.4, 0.4],
    [0.2, 6.0, 7.4, 6.2],
    [7.2, 0.2, 7.4, 6.2],
  ] as const,
  featureWall: [0.2, 0.2, 0.4, 6.2] as const,
  /** Opening in the south glass core. */
  door: [5.4, 6.6] as const,
  doorHeightM: 2.4,
  coreHeightM: 3.4,
  /** Table pedestal core. */
  pedestal: [2.6, 3.0, 5.0, 3.4] as const,
  pedestalHeightM: 0.6,
};

/**
 * Glass conference pod stacked over three storeys (photo 13): black-steel framing over 20 cm glass
 * cores, a walnut-slatted feature wall with a framed magnetic whiteboard and marker tray, a timber
 * table on a solid pedestal with slender legs, eight task chairs, a warm linear pendant and a plant.
 */
export function conferencePodTemplate(storeys: number): VoxelVolume {
  const P = CONFERENCE_POD;
  const c = new FineCanvas(cells(P.sizeM[0]), storeys * STOREY + 6, cells(P.sizeM[2]));
  for (let level = 0; level < storeys; level++) {
    const floor = level * STOREY + FLOOR_ROW,
      top = floor + cells(P.coreHeightM);
    // Black-steel frames around each glass core: mullions every 1.2 m, sill and head on both faces.
    for (const [ax, az, bx, bz] of P.glassWalls) {
      const x0 = cells(ax),
        z0 = cells(az),
        x1 = cells(bx),
        z1 = cells(bz);
      const alongX = x1 - x0 > z1 - z0;
      const grow = (a0: number, a1: number, b0: number, b1: number, y0: number, y1: number) =>
        alongX ? c.fill(a0, y0, b0 - 1, a1, y1, b1 + 1, BLACK_STEEL) : c.fill(b0 - 1, y0, a0, b1 + 1, y1, a1, BLACK_STEEL);
      const [a0, a1, b0, b1] = alongX ? [x0, x1, z0, z1] : [z0, z1, x0, x1];
      grow(a0, a1, b0, b1, floor, floor + 2);
      grow(a0, a1, b0, b1, top - 1, top + 1);
      for (let a = a0; a <= a1; a += 18) grow(Math.min(a, a1 - 1), Math.min(a, a1 - 1) + 1, b0, b1, floor, top);
      grow(a0, a1, b0, b1, floor + 16, floor + 17);
    }
    // Door lining in the south core.
    const south = cells(P.glassWalls[1][1]);
    const doorLeft = cells(P.door[0]),
      doorRight = cells(P.door[1]),
      doorTop = floor + cells(P.doorHeightM);
    c.fill(doorLeft, floor, south - 1, doorRight, floor + 2, south + 4, 0);
    c.fill(doorLeft, floor, south - 1, doorLeft + 1, doorTop, south + 4, BLACK_STEEL);
    c.fill(doorRight - 1, floor, south - 1, doorRight, doorTop, south + 4, BLACK_STEEL);
    c.fill(doorLeft, doorTop - 1, south - 1, doorRight, doorTop, south + 4, BLACK_STEEL);
    c.fill(doorLeft + 1, floor + 1, south - 1, doorLeft + 2, floor + 2, south + 4, 0);
    c.fill(doorLeft - 2, floor + 15, south + 4, doorLeft - 1, floor + 21, south + 5, BRASS);
    // Feature wall: two-tone walnut slats on both faces of the oak core.
    const wall = cells(P.featureWall[0]);
    for (let z = cells(P.featureWall[1]) - 1; z < cells(P.featureWall[3]) + 1; z++) {
      c.fill(wall - 1, floor, z, wall, top + 1, z + 1, z % 2 ? WALNUT : CEDAR);
      c.fill(wall + 3, floor, z, wall + 4, top + 1, z + 1, z % 3 === 0 ? CEDAR : WALNUT);
    }
    // Magnetic whiteboard 4 m wide in an aluminium frame, marker tray, markers, notes and a sketch.
    const bx = wall + 4,
      b0 = 15,
      b1 = 78,
      lowEdge = floor + 13,
      highEdge = floor + 34;
    c.fill(bx, lowEdge, b0, bx + 1, highEdge, b1, STAINLESS);
    c.fill(bx + 1, lowEdge + 1, b0 + 1, bx + 2, highEdge - 1, b1 - 1, WHITE_PLASTER);
    c.fill(bx + 1, lowEdge - 1, b0 + 2, bx + 3, lowEdge, b1 - 2, STAINLESS);
    [VERMILION, BLACK_STEEL, LEAF, ORANGE].forEach((marker, n) => c.fill(bx + 2, lowEdge, b0 + 6 + n * 4, bx + 3, lowEdge + 1, b0 + 8 + n * 4, marker));
    const notes = [
      [b0 + 5, highEdge - 7, MUSTARD],
      [b0 + 9, highEdge - 7, CORAL],
      [b0 + 13, highEdge - 10, MINT],
      [b1 - 10, highEdge - 6, MUSTARD],
      [b1 - 14, highEdge - 9, OCHRE],
    ] as const;
    for (const [z, y, colour] of notes) c.fill(bx + 2, y, z, bx + 3, y + 3, z + 3, colour);
    for (let n = 0; n < 5; n++) c.fill(bx + 2, lowEdge + 3, b0 + 22 + n * 6, bx + 3, lowEdge + 5 + ((n * 5) % 11), b0 + 25 + n * 6, n % 2 ? VERMILION : BLACK_STEEL);
    for (let z = b0 + 20; z < b0 + 54; z++) c.put(bx + 2, lowEdge + 3, z, BLACK_STEEL);
    for (let n = 0; n < 12; n++) c.put(bx + 2, highEdge - 14 + Math.round(Math.sin(n * 0.7) * 2), b1 - 30 + n, LEAF);
    // Table: walnut top on a solid pedestal over its 20 cm core, slender black-steel legs.
    const [px0, pz0, px1, pz1] = P.pedestal.map(cells);
    const topRow = floor + 11;
    c.fill(px0 - 1, floor, pz0 - 1, px1 + 1, floor + cells(P.pedestalHeightM) + 1, pz1 + 1, CHARCOAL);
    c.fill(px0 - 1, floor + 10, pz0 - 1, px1 + 1, topRow - 1, pz1 + 1, CHARCOAL);
    const tx0 = px0 - 16,
      tx1 = px1 + 16,
      tz0 = pz0 - 6,
      tz1 = pz1 + 6;
    c.fill(tx0, topRow - 1, tz0, tx1, topRow, tz1, WALNUT);
    c.fill(tx0, topRow - 1, tz0, tx1, topRow, tz0 + 1, CEDAR);
    c.fill(tx0, topRow - 1, tz1 - 1, tx1, topRow, tz1, CEDAR);
    for (const x of [tx0 + 2, tx1 - 3]) for (const z of [tz0 + 2, tz1 - 3]) c.fill(x, floor, z, x + 1, topRow - 1, z + 1, BLACK_STEEL);
    c.fill((tx0 + tx1) >> 1, topRow, (tz0 + tz1) >> 1, ((tx0 + tx1) >> 1) + 2, topRow + 1, ((tz0 + tz1) >> 1) + 1, BRASS);
    // Eight chairs, four a side, alternating terracotta and ochre shells.
    for (let n = 0; n < 4; n++) {
      const x = tx0 + 9 + n * Math.floor((tx1 - tx0 - 18) / 3);
      taskChair(c, x, floor, tz0 - 6, 1, n % 2 ? OCHRE : ORANGE);
      taskChair(c, x, floor, tz1 + 5, -1, n % 2 ? ORANGE : OCHRE);
    }
    // Ceiling cap over the cores, warm linear pendant on two rods.
    c.fill(2, top, 2, c.sx - 1, top + 2, cells(P.glassWalls[1][3]) + 1, ALUMINIUM);
    c.fill(4, top - 1, 4, c.sx - 3, top, cells(P.glassWalls[1][1]) - 1, WHITE_PLASTER);
    const lx0 = tx0 + 4,
      lx1 = tx1 - 4,
      lz = (tz0 + tz1) >> 1;
    for (const x of [lx0 + 4, lx1 - 5]) c.fill(x, top - 10, lz, x + 1, top - 1, lz + 1, BLACK_STEEL);
    c.fill(lx0, top - 12, lz - 1, lx1, top - 10, lz + 2, BLACK_STEEL);
    c.fill(lx0 + 1, top - 12, lz, lx1 - 1, top - 11, lz + 1, LAMP);
    pottedPlant(c, c.sx - 10, floor, 12, 18, level);
  }
  return c.volume;
}

/** Studio lounge corner template size, metres. */
export const STUDIO_LOUNGE = {
  sizeM: [8.6, 12.6, 8.0] as const,
  /** 20 cm cores under the kitchen island and the communal table pedestal, metres from the origin. */
  cores: [
    [1.2, 1.2, 4.6, 1.8, 0.8],
    [1.4, 4.8, 5.0, 5.2, 0.6],
  ] as const,
};

/**
 * Open-studio corner over three storeys: a white quartz kitchen island with cedar slat front and brass
 * stools, a long walnut communal table on a pedestal with task chairs and two amber globe pendants,
 * a charcoal sofa on a rug with a cedar coffee table, and plants.
 */
export function studioLoungeTemplate(storeys: number): VoxelVolume {
  const L = STUDIO_LOUNGE;
  const c = new FineCanvas(cells(L.sizeM[0]), storeys * STOREY + 9, cells(L.sizeM[2]));
  for (let level = 0; level < storeys; level++) {
    const floor = level * STOREY + FLOOR_ROW,
      soffit = level * STOREY + 66;
    // Kitchen island over its core: quartz top, cedar slats, recessed black plinth, stools.
    const [ix0, iz0, ix1, iz1, ih] = L.cores[0];
    const x0 = cells(ix0) - 1,
      z0 = cells(iz0) - 1,
      x1 = cells(ix1) + 1,
      z1 = cells(iz1) + 1,
      islandTop = floor + cells(ih) + 2;
    c.fill(x0 + 1, floor, z0 + 1, x1 - 1, floor + 2, z1 - 1, BLACK_STEEL);
    for (let x = x0; x < x1; x++) c.fill(x, floor + 2, z0, x + 1, islandTop - 1, z1, x % 2 ? CEDAR : WALNUT);
    c.fill(x0 - 1, islandTop - 1, z0 - 1, x1 + 1, islandTop, z1 + 2, WHITE_PLASTER);
    for (let n = 0; n < 3; n++) {
      const sx = x0 + 8 + n * 16,
        sz = z1 + 6;
      c.fill(sx, floor, sz, sx + 1, floor + 10, sz + 1, BRASS);
      c.shaft(sx + 0.5, sz + 0.5, 2.6, floor, floor + 1, BRASS);
      c.shaft(sx + 0.5, sz + 0.5, 3.1, floor + 10, floor + 11, CEDAR);
    }
    // Communal table on its pedestal core with six task chairs and two globe pendants.
    const [tx0m, tz0m, tx1m, tz1m, th] = L.cores[1];
    const px0 = cells(tx0m) - 1,
      pz0 = cells(tz0m) - 1,
      px1 = cells(tx1m) + 1,
      pz1 = cells(tz1m) + 1;
    c.fill(px0, floor, pz0, px1, floor + cells(th) + 1, pz1, CHARCOAL);
    const topRow = floor + 11;
    c.fill(px0, floor + cells(th), pz0, px1, topRow - 1, pz1, CHARCOAL);
    const tx0 = px0 - 6,
      tx1 = px1 + 6,
      tz0 = pz0 - 6,
      tz1 = pz1 + 6;
    c.fill(tx0, topRow - 1, tz0, tx1, topRow, tz1, WALNUT);
    for (const x of [tx0 + 1, tx1 - 2]) for (const z of [tz0 + 1, tz1 - 2]) c.fill(x, floor, z, x + 1, topRow - 1, z + 1, BLACK_STEEL);
    for (let n = 0; n < 3; n++) {
      const x = tx0 + 10 + n * Math.floor((tx1 - tx0 - 20) / 2);
      taskChair(c, x, floor, tz0 - 6, 1, n % 2 ? CHARCOAL : ORANGE);
      taskChair(c, x, floor, tz1 + 5, -1, n % 2 ? ORANGE : CHARCOAL);
      if (level === 0 || n !== 1) c.fill(x - 1, topRow, tz0 + 3, x + 3, topRow + 1, tz0 + 6, n % 2 ? CREAM : BLACK_STEEL);
    }
    for (const x of [tx0 + 16, tx1 - 17]) globePendant(c, x, soffit, (tz0 + tz1) >> 1, 20, 4);
    // Sofa, rug and coffee table facing the court.
    const rugX0 = c.sx - 40,
      rugZ0 = 14,
      rugX1 = c.sx - 4,
      rugZ1 = c.sz - 12;
    for (let x = rugX0; x < rugX1; x++)
      for (let z = rugZ0; z < rugZ1; z++) {
        const edge = Math.min(x - rugX0, rugX1 - 1 - x, z - rugZ0, rugZ1 - 1 - z);
        c.put(x, floor, z, edge < 2 ? OCHRE : edge < 3 ? CREAM : (x + z) % 8 < 1 ? CREAM : CORAL);
      }
    sofaAlongZ(c, rugX1 - 15, floor + 1, rugZ0 + 20, rugZ1 - 20);
    c.fill(rugX0 + 6, floor + 1, rugZ0 + 34, rugX0 + 18, floor + 6, rugZ1 - 34, CEDAR);
    c.fill(rugX0 + 7, floor + 1, rugZ0 + 35, rugX0 + 17, floor + 5, rugZ1 - 35, WALNUT);
    pottedPlant(c, c.sx - 8, floor, 6, 24, 30 + level);
    pottedPlant(c, 5, floor, c.sz - 6, 20, 40 + level);
  }
  return c.volume;
}

/** Sofa whose back is on the +x side and which faces -x, spanning z0..z1. */
function sofaAlongZ(c: FineCanvas, x: number, floor: number, z0: number, z1: number): void {
  for (const zz of [z0 + 1, z1 - 2]) for (const xx of [x + 1, x + 12]) c.fill(xx, floor, zz, xx + 1, floor + 2, zz + 1, WALNUT);
  c.fill(x, floor + 2, z0, x + 14, floor + 6, z1, CHARCOAL);
  c.fill(x + 10, floor + 6, z0, x + 14, floor + 12, z1, CHARCOAL);
  for (const zz of [z0, z1 - 2]) c.fill(x, floor + 6, zz, x + 14, floor + 9, zz + 2, CHARCOAL);
  for (let zz = z0 + 2; zz < z1 - 2; zz++) if ((zz - z0 - 2) % 10 === 9) c.fill(x + 1, floor + 6, zz, x + 10, floor + 7, zz + 1, BLACK_STEEL);
  c.fill(x + 7, floor + 7, z0 + 4, x + 10, floor + 11, z0 + 8, OCHRE);
  c.fill(x + 7, floor + 7, z1 - 8, x + 10, floor + 11, z1 - 4, CREAM);
}

// ------------------------------------------------------------------------------------- research library

/** Library bookcases: 0.6 m deep against the masonry, both floors, matching the masonry openings. */
export const LIBRARY_BOOKCASE = {
  depthM: 0.6,
  heightM: 8,
  baseY: 7.2,
  /** Masonry sill and head above each floor, and the head of the ground-floor entry. */
  sillM: 1,
  headM: 3,
  doorHeadM: 2.8,
  doorHalfM: 1.2,
};

/** One bookcase wall: its length, the masonry window centres along it and their half width, and the entry centre. */
export interface BookcaseWall {
  lengthM: number;
  windowCentresM: readonly number[];
  windowHalfM: number;
  /** Ground-floor entry: an arched doorway instead of a window. */
  doorCentreM: number;
}

const BOOK_BINDINGS = [ORANGE, BRICK, LEAF, CREAM, OCHRE, VERMILION, WALNUT, BLACK_STEEL, MINT, MUSTARD, CORAL, DEEP_LEAF, PAINTED_WOOD];

/** Fill one shelf run of books along z between `z0` and `z1` resting on row `y`, depth from `back`. */
function books(c: FineCanvas, back: number, y: number, z0: number, z1: number, clearance: number, seed: number): void {
  let z = z0;
  while (z < z1) {
    const sample = hash3(z, y, seed, 611);
    if (sample < 0.06) {
      z += 2;
      continue;
    }
    const run = 1 + Math.floor(hash3(z, y, seed, 612) * 3);
    const height = Math.min(clearance, 3 + Math.floor(hash3(z, y, seed, 613) * 2.2));
    const depth = 3 + (hash3(z, y, seed, 614) < 0.5 ? 1 : 0);
    const binding = BOOK_BINDINGS[Math.floor(hash3(z >> 1, y, seed, 615) * BOOK_BINDINGS.length)];
    for (let k = 0; k < run && z < z1; k++, z++) {
      c.fill(back, y, z, back + depth, y + height - (k === 1 && run === 3 ? 1 : 0), z + 1, binding);
      if (hash3(z, y, seed, 616) < 0.25) c.put(back + depth - 1, y + height - 2, z, BRASS);
    }
  }
}

/**
 * Floor-to-ceiling walnut bookcases on both floors (photo 14: shelf pitch 5 cells, depth 4-5 cells,
 * bays 13-15 cells), packed with books of mixed heights and bindings. Each window becomes an arched
 * brick reveal with a window seat, and the entry an arched doorway. Local x runs from the masonry
 * (x = 0) into the room and local z along the wall.
 */
export function libraryBookcaseTemplate(wall: BookcaseWall): VoxelVolume {
  const B = LIBRARY_BOOKCASE;
  const c = new FineCanvas(cells(B.depthM), cells(B.heightM), cells(wall.lengthM));
  const depth = c.sx;
  for (const level of [0, 1]) {
    const floor = level * 60,
      top = level === 0 ? 51 : 120;
    const openings = wall.windowCentresM.map((centre) => {
      const door = level === 0 && Math.abs(centre - wall.doorCentreM) < 0.01;
      const half = door ? B.doorHalfM : wall.windowHalfM;
      return { a: cells(centre - half), b: cells(centre + half), door };
    });
    const inOpening = (z: number) => openings.some(({ a, b }) => z >= a - 1 && z < b + 1);
    // Carcass: back panel, plinth, crown, uprights every 14 cells, shelves every 5 rows.
    for (let z = 0; z < c.sz; z++) {
      if (inOpening(z)) continue;
      c.fill(0, floor, z, 1, top, z + 1, WALNUT);
      c.fill(0, floor, z, depth - 1, floor + 2, z + 1, WALNUT);
      c.fill(0, top - 3, z, depth, top, z + 1, WALNUT);
      c.put(depth - 1, top - 2, z, CEDAR);
    }
    let bay = 0;
    for (let z = 0; z < c.sz; z++) {
      if (inOpening(z)) {
        bay = 0;
        continue;
      }
      if (bay % 14 === 0 || inOpening(z + 1) || inOpening(z - 1)) c.fill(0, floor, z, depth, top - 3, z + 1, WALNUT);
      bay++;
    }
    for (let y = floor + 2; y < top - 4; y += 5) {
      for (let z = 0; z < c.sz; z++) if (!inOpening(z)) c.fill(1, y, z, depth - 1, y + 1, z + 1, WALNUT);
      let z = 0;
      while (z < c.sz) {
        while (z < c.sz && (inOpening(z) || c.get(2, y + 1, z))) z++;
        const start = z;
        while (z < c.sz && !inOpening(z) && !c.get(2, y + 1, z)) z++;
        if (z > start) books(c, 1, y + 1, start, z, Math.min(4, top - 4 - y - 1), level * 97 + y);
      }
    }
    // Arched brick reveals with window seats, and the arched entry.
    for (const { a, b, door } of openings) {
      const centre = (a + b) / 2,
        half = (b - a) / 2;
      const sill = door ? floor : floor + cells(B.sillM),
        head = floor + cells(door ? B.doorHeadM : B.headM),
        spring = head - half;
      for (let z = a - 3; z < b + 3; z++) {
        const offset = Math.abs(z + 0.5 - centre);
        for (let y = Math.max(floor, sill - 1); y < top - 3; y++) {
          const outside = y < spring ? offset > half : Math.hypot(offset, y + 0.5 - spring) > half;
          const ring = y < spring ? offset > half + 2.5 : Math.hypot(offset, y + 0.5 - spring) > half + 2.5;
          if (!outside) continue;
          if (!ring || y >= spring) c.fill(0, y, z, 3, y + 1, z + 1, (y + (z >> 1)) % 3 ? BRICK : WARM_BRICK);
        }
        if (!door && offset < half + 3) {
          c.fill(0, floor + 2, z, depth, sill - 1, z + 1, WALNUT);
          c.fill(0, sill - 1, z, depth, sill, z + 1, CEDAR);
          c.fill(1, sill, z, depth - 1, sill + 2, z + 1, (z >> 2) % 2 ? VERMILION : BRICK);
        }
      }
      if (door) c.fill(0, floor, a - 3, 3, floor + 1, b + 3, CEDAR);
      c.fill(0, Math.max(floor, sill - 1), a - 3, 3, top - 3, a - 2, WHITE_PLASTER);
      c.fill(0, Math.max(floor, sill - 1), b + 2, 3, top - 3, b + 3, WHITE_PLASTER);
    }
    if (level === 0)
      for (let z = 0; z < c.sz; z++) if (!openings.some(({ a, b }) => z >= a - 3 && z < b + 3)) c.put(depth - 1, floor + 37, z, BRASS);
  }
  return c.volume;
}

/** The gallery opening and its 20 cm walnut kerb, metres from the template origin. */
export const LIBRARY_GALLERY = { sizeM: [12, 2.2, 18.8] as const, baseY: 10.4, opening: [0.4, 0.4, 11.6, 18.4] as const, floorTopM: 11.2, kerbM: 0.2 };

/**
 * Gallery round the reading-room well: moulded walnut slab fascia with dentils, turned walnut
 * balusters every 0.2 m on a base rail over the 20 cm kerb, a walnut handrail with a brass cap and
 * square newels at the corners. `gaps` are rectangles (metres from the origin, x0 z0 x1 z1) kept open
 * for the stairs.
 */
export function libraryGalleryTemplate(gaps: ReadonlyArray<readonly [number, number, number, number]>): VoxelVolume {
  const G = LIBRARY_GALLERY;
  const c = new FineCanvas(cells(G.sizeM[0]), cells(G.sizeM[1]), cells(G.sizeM[2]));
  const [ox0, oz0, ox1, oz1] = G.opening.map(cells);
  const floor = cells(G.floorTopM - G.baseY);
  // Each edge of the opening: its direction, the first cell of its 20 cm kerb and its extent.
  const edges: Array<[boolean, number, number, number]> = [
    [true, oz0 - 3, ox0 - 3, ox1 + 3],
    [true, oz1, ox0 - 3, ox1 + 3],
    [false, ox0 - 3, oz0 - 3, oz1 + 3],
    [false, ox1, oz0 - 3, oz1 + 3],
  ];
  for (const [alongX, kerb, a0, a1] of edges) {
    const box = (a: number, b: number, d0: number, d1: number, y0: number, y1: number, m: number) =>
      alongX ? c.fill(a, y0, kerb + d0, b, y1, kerb + d1, m) : c.fill(kerb + d0, y0, a, kerb + d1, y1, b, m);
    // Fascia under the slab edge, dentils, kerb casing and base rail.
    box(a0, a1, -1, 4, floor - 9, floor, WALNUT);
    for (let a = a0; a < a1; a += 3) box(a, a + 1, -2, -1, floor - 8, floor - 6, CEDAR);
    box(a0, a1, -2, -1, floor - 5, floor - 4, CEDAR);
    box(a0, a1, -1, 4, floor, floor + 4, WALNUT);
    // Turned balusters: square foot, slim shaft, a bulb and a collar.
    for (let a = a0 + 2; a < a1 - 2; a += 3) {
      box(a, a + 1, 1, 2, floor + 4, floor + 15, WALNUT);
      box(a, a + 1, 0, 3, floor + 6, floor + 8, WALNUT);
      box(a, a + 1, 0, 3, floor + 11, floor + 12, WALNUT);
    }
    box(a0, a1, 0, 3, floor + 15, floor + 17, WALNUT);
    box(a0, a1, 1, 2, floor + 17, floor + 18, BRASS);
  }
  for (const x of [ox0 - 4, ox1 - 1]) for (const z of [oz0 - 4, oz1 - 1]) c.fill(x, floor, z, x + 5, floor + 20, z + 5, WALNUT);
  for (const x of [ox0 - 4, ox1 - 1]) for (const z of [oz0 - 4, oz1 - 1]) c.fill(x + 1, floor + 20, z + 1, x + 4, floor + 22, z + 4, BRASS);
  // Stair openings: no kerb, balusters or fascia where a flight crosses the edge.
  for (const [x0, z0, x1, z1] of gaps) c.fill(cells(x0), 0, cells(z0), cells(x1), c.sy, cells(z1), 0);
  return c.volume;
}

/** Reading-room template: two rugs with three tables each, metres from the template origin. */
export const LIBRARY_READING = { sizeM: [10.8, 2, 15.4] as const, baseY: 7.2, tableXM: [2.4, 8.4] as const, tableZM: [2.2, 7.2, 12.2] as const };

/**
 * Patterned rugs, oak reading tables with turned legs and walnut aprons, spindle-back chairs, open
 * books and brass library lamps with amber shades (photo 14).
 */
export function libraryReadingRoomTemplate(): VoxelVolume {
  const R = LIBRARY_READING;
  const c = new FineCanvas(cells(R.sizeM[0]), cells(R.sizeM[1]), cells(R.sizeM[2]));
  for (const centre of R.tableXM) {
    const rx0 = cells(centre - 2.2),
      rx1 = cells(centre + 2.2),
      rz0 = 3,
      rz1 = c.sz - 3;
    for (let x = rx0; x < rx1; x++)
      for (let z = rz0; z < rz1; z++) {
        const edge = Math.min(x - rx0, rx1 - 1 - x, z - rz0, rz1 - 1 - z);
        const u = (x - rx0) % 12,
          v = (z - rz0) % 12;
        const diamond = Math.abs(u - 5.5) + Math.abs(v - 5.5);
        const colour =
          edge < 2 ? BRICK : edge < 3 ? OCHRE : edge < 5 ? VERMILION : edge < 6 ? CREAM : diamond < 2 ? OCHRE : diamond < 3 ? CREAM : diamond > 9 ? BRICK : VERMILION;
        c.put(x, 0, z, colour);
      }
    for (const zc of R.tableZM) {
      const x0 = cells(centre - 1.8),
        x1 = cells(centre + 1.8),
        z0 = cells(zc - 0.6),
        z1 = cells(zc + 0.6);
      const top = 11;
      c.fill(x0, top - 1, z0, x1, top, z1, CEDAR);
      c.fill(x0 + 2, top - 3, z0 + 2, x1 - 2, top - 1, z0 + 3, WALNUT);
      c.fill(x0 + 2, top - 3, z1 - 3, x1 - 2, top - 1, z1 - 2, WALNUT);
      for (const x of [x0 + 2, x1 - 4])
        for (const z of [z0 + 2, z1 - 4]) {
          c.fill(x, 1, z, x + 2, top - 1, z + 2, WALNUT);
          c.fill(x, 4, z, x + 2, 5, z + 2, CEDAR);
        }
      for (let n = 0; n < 3; n++) {
        const x = x0 + 9 + n * 18;
        for (const side of [-1, 1]) {
          const z = side < 0 ? z0 - 6 : z1 + 5;
          for (const dx of [-3, 3]) for (const dz of [-2, 2]) c.fill(x + dx, 1, z + dz, x + dx + 1, 7, z + dz + 1, WALNUT);
          c.fill(x - 3, 7, z - 3, x + 4, 8, z + 4, CEDAR);
          const back = side < 0 ? z - 3 : z + 3;
          for (let dx = -3; dx <= 3; dx += 2) c.fill(x + dx, 8, back, x + dx + 1, 14, back + 1, WALNUT);
          c.fill(x - 3, 14, back, x + 4, 15, back + 1, WALNUT);
          if ((n + side) % 2 === 0) {
            const bz = side < 0 ? z0 + 3 : z1 - 6;
            c.fill(x - 2, top, bz, x + 3, top + 1, bz + 3, CREAM);
            c.put(x, top, bz + 1, BLACK_STEEL);
          }
        }
      }
      // Two brass lamps per table with amber glass shades and a lit core.
      for (const x of [x0 + 12, x1 - 13]) {
        const z = (z0 + z1) >> 1;
        c.fill(x - 1, top, z - 1, x + 2, top + 1, z + 2, BRASS);
        c.fill(x, top + 1, z, x + 1, top + 7, z + 1, BRASS);
        c.fill(x - 2, top + 7, z - 1, x + 3, top + 9, z + 2, AMBER_GLASS);
        c.fill(x - 1, top + 7, z, x + 2, top + 8, z + 1, LAMP);
      }
    }
  }
  return c.volume;
}

/** Vault bay module: three 4.2 m bays from a gable, spanning the 17.2 m nave. */
export const LIBRARY_VAULT = {
  sizeM: [17.2, 3.6, 12.6] as const,
  baseY: 13.8,
  /** Nave centre from the template origin, springing and rise of the barrel crown (survey 15.4 + 1.8). */
  centreM: 8.6,
  halfSpanM: 9,
  springM: 15.4,
  riseM: 1.8,
  /** 20 cm roof shell is 0.4 m thick and lies 0.1 m either side of the smooth curve. */
  shellM: 0.4,
  ribsM: [4.2, 8.4] as const,
  /** Lunette in the gable: semi-ellipse about the nave centre. */
  lunette: { halfWidthM: 3.6, heightM: 1.3, sillM: 15.2 },
  /** Glazed strips in the roof shell, as |t| bands of the barrel parameter. */
  glazing: (t: number) => Math.abs(t) < 0.22 || Math.abs(Math.abs(t) - 0.62) < 0.12,
};

/** Smooth barrel crown height over survey offset `dx` from the nave centre. */
export const libraryVaultCurve = (dx: number): number => {
  const t = dx / LIBRARY_VAULT.halfSpanM;
  return LIBRARY_VAULT.springM + LIBRARY_VAULT.riseM * Math.sqrt(Math.max(0, 1 - t * t));
};

/**
 * Vaulted ceiling under the 20 cm roof shell: a smooth cream barrel with framed rooflights over the
 * glazed shell strips, arched walnut ribs on brick corbels with iron tie rods, a moulded cornice along
 * both walls, a brick lunette ring with a radiating oak fan at the gable, and brass pendants with
 * amber globes at the bay centres.
 */
export function libraryVaultTemplate(): VoxelVolume {
  const V = LIBRARY_VAULT;
  const c = new FineCanvas(cells(V.sizeM[0]), cells(V.sizeM[1]), cells(V.sizeM[2]));
  const row = (y: number) => (y - V.baseY) * CELLS_PER_METRE;
  const ribs = [...V.ribsM.map(cells), c.sz - 3];
  for (let x = 0; x < c.sx; x++) {
    const dx = (x + 0.5) / 15 - V.centreM;
    const t = dx / V.halfSpanM;
    const curve = libraryVaultCurve(dx);
    // The skin's top cell lies wholly below the lowest 20 cm shell cell over this column.
    const skinTop = Math.floor(row(curve - 0.2 - V.shellM)) - 1;
    const skin0 = Math.max(row(15.2), skinTop - 2);
    const glazed = V.glazing(t);
    for (let z = 0; z < c.sz; z++) {
      const nearRib = ribs.some((r) => z >= r - 1 && z < r + 4);
      if (glazed && !nearRib) {
        // Rooflight frame: purlins every 0.53 m across the opening and a lining up to the shell.
        if (z % 8 === 0) c.fill(x, skin0, z, x + 1, skinTop + 2, z + 1, ALUMINIUM);
        continue;
      }
      c.fill(x, skin0, z, x + 1, skinTop + 1, z + 1, WARM_PLASTER);
    }
    // Rooflight edges: a lining that closes the skin against the shell.
    if (glazed !== V.glazing(((x + 1.5) / 15 - V.centreM) / V.halfSpanM) || glazed !== V.glazing(((x - 0.5) / 15 - V.centreM) / V.halfSpanM))
      c.fill(x, skin0 - 1, 0, x + 1, skinTop + 3, c.sz, WALNUT);
    // Ribs: 4 cells wide (2 at the split module end), 7 cells deep, following the barrel.
    for (const r of ribs) {
      const z0 = Math.max(0, r - 1),
        z1 = Math.min(c.sz, r + 4);
      const bottom = Math.max(row(15.2) + 3, skin0 - 7);
      c.fill(x, bottom, z0, x + 1, skinTop + 2, z1, WALNUT);
      c.fill(x, bottom, z0, x + 1, bottom + 1, z1, CEDAR);
    }
  }
  // Cornice along both walls over the bookcase crowns, brick rib bases, an iron tie rod across each rib.
  for (const x of [0, c.sx - 9]) {
    c.fill(x, row(15.2), 0, x + 9, row(15.2) + 3, c.sz, WALNUT);
    c.fill(x === 0 ? 0 : x + 2, row(15.2) + 3, 0, x === 0 ? 7 : x + 9, row(15.2) + 4, c.sz, CEDAR);
    for (const r of ribs) c.fill(x, row(15.2) + 3, Math.max(0, r - 2), x + 9, row(15.2) + 7, Math.min(c.sz, r + 5), BRICK);
  }
  for (const r of ribs) c.fill(9, row(15.2) + 5, r + 1, c.sx - 9, row(15.2) + 6, r + 2, ALUMINIUM);
  // Gable band: a cedar edge where the barrel meets the brick gable.
  for (let x = 0; x < c.sx; x++) {
    const skinTop = Math.floor(row(libraryVaultCurve((x + 0.5) / 15 - V.centreM) - 0.2 - V.shellM)) - 1;
    c.fill(x, skinTop - 2, 0, x + 1, skinTop + 1, 1, CEDAR);
  }
  // Gable lunette ring and fan (local z = 0 lies against the gable).
  const { halfWidthM, heightM, sillM } = V.lunette;
  for (let x = 0; x < c.sx; x++)
    for (let y = row(sillM); y < c.sy; y++) {
      const dx = (x + 0.5) / 15 - V.centreM,
        dy = (y + 0.5) / 15 + V.baseY - sillM;
      const e = Math.hypot(dx / halfWidthM, dy / heightM);
      const inside = e < 1;
      const ring = !inside && Math.hypot(dx / (halfWidthM + 0.25), dy / (heightM + 0.25)) < 1;
      if (ring) c.fill(x, y, 0, x + 1, y + 1, 3, (Math.floor(Math.atan2(dy, dx) * 9) & 1) ? BRICK : WARM_BRICK);
      else if (inside && (Math.abs(Math.sin(Math.atan2(dy, dx * (heightM / halfWidthM)) * 4)) < 0.12 || e > 0.93 || dy < 0.07))
        c.fill(x, y, 0, x + 1, y + 1, 2, CEDAR);
      else if (inside) c.fill(x, y, 0, x + 1, y + 1, 1, 0);
    }
  // Brass pendants with amber globes at each bay centre.
  for (const z of [cells(2.1), cells(6.3), cells(10.5)]) {
    const x = cells(V.centreM) - 1;
    const ceiling = Math.floor(row(libraryVaultCurve(0) - 0.2 - V.shellM)) - 1;
    // A purlin across the ridge rooflight carries the pendant cord.
    for (let px = 0; px < c.sx; px++) if (Math.abs((px + 0.5) / 15 - V.centreM) < V.halfSpanM * 0.3) c.put(px, ceiling, z, ALUMINIUM);
    globePendant(c, x, ceiling, z, 14, 4);
    for (const side of [-8, 8]) {
      c.fill(x + Math.min(0, side), ceiling - 14, z, x + Math.max(0, side) + 1, ceiling - 13, z + 1, BRASS);
      globePendant(c, x + side, ceiling - 13, z, 4, 3);
    }
  }
  return c.volume;
}

// ------------------------------------------------------------------------------------- B1 server hall

/** Server block: four rack rows of ten 0.6 m racks under cable trays, 11.2 m by 11 m. */
export const SERVER_BLOCK = {
  sizeM: [11.2, 3.6, 11] as const,
  baseY: 1.2,
  /** Rack rows: x start of each 1.2 m deep row; the racks run from z 2.0 to 8.0. */
  rowsXM: [0.6, 3.6, 6.6, 9.6] as const,
  rackZM: [2, 8] as const,
  /** 20 cm core of each row: 0.2 m inset from the cabinet faces, 2.0 m tall. */
  coreInsetM: 0.2,
  coreHeightM: 2.2,
};

/**
 * Perforated matte-black 48U cabinets with fine U-rails and amber micro-LED strips, blanking panels,
 * overhead ladder trays with cable bundles on threaded hangers, warm linear aisle lights and a raised
 * floor of 0.6 m tiles with perforated tiles in the cold aisles.
 */
export function serverRackBlockTemplate(): VoxelVolume {
  const K = SERVER_BLOCK;
  const c = new FineCanvas(cells(K.sizeM[0]), cells(K.sizeM[1]), cells(K.sizeM[2]));
  const rowStarts = K.rowsXM.map(cells);
  const rack0 = cells(K.rackZM[0]),
    rack1 = cells(K.rackZM[1]);
  const coldAisle = (x: number) => rowStarts.some((start, n) => n % 2 === 1 && x >= start + 18 && x < (rowStarts[n + 1] ?? c.sx));
  // Raised floor.
  for (let x = 0; x < c.sx; x++)
    for (let z = 0; z < c.sz; z++) {
      const seam = x % 9 === 0 || z % 9 === 0;
      const perforated = coldAisle(x) && x % 3 === 1 && z % 3 === 1 && !seam;
      c.put(x, 0, z, seam ? ALUMINIUM : perforated ? CHARCOAL : CONCRETE);
    }
  const height = 34;
  for (const [n, start] of rowStarts.entries()) {
    const facesWest = n % 2 === 0;
    // Cabinet shells: 9-cell racks with a 1-cell black seam between neighbours.
    for (let z = rack0; z < rack1; z++) {
      const local = (z - rack0) % 9;
      const seam = local === 0;
      for (let x = start; x < start + 18; x++) {
        const face = x === start || x === start + 17;
        for (let y = 1; y < height + 1; y++) {
          const topCap = y >= height - 1;
          if (!face && !topCap && z !== rack0 && z !== rack1 - 1) continue;
          let material = BLACK_STEEL;
          if (face && !seam && !topCap && y > 2) {
            const front = facesWest ? x === start : x === start + 17;
            if (front) {
              // Perforated mesh door between black stiles, server bezel lines every 3 rows, a
              // handle and sparse amber status lights.
              if (local === 1 || local === 8) material = BLACK_STEEL;
              else if (local === 7 && y % 3 === 1 && hash3(z, y, n, 701) < 0.3) material = LED;
              else material = y % 3 === 0 ? BLACK_STEEL : CHARCOAL;
              if (local === 2 && y >= 14 && y < 20) material = STAINLESS;
            } else {
              // Rear: blanking panels and vertical cable looms.
              material = local === 3 || local === 5 ? ((y >> 2) % 3 ? BLACK_STEEL : OCHRE) : CHARCOAL;
            }
          }
          if (material) c.put(x, y, z, material);
        }
      }
    }
    // Ladder tray over the row, hung from the slab on threaded rods, with cable bundles.
    const trayY = 42;
    for (const x of [start + 2, start + 15]) c.fill(x, trayY, rack0 - 6, x + 1, trayY + 2, rack1 + 6, ALUMINIUM);
    for (let z = rack0 - 6; z < rack1 + 6; z += 3) c.fill(start + 2, trayY, z, start + 16, trayY + 1, z + 1, ALUMINIUM);
    for (let x = start + 4; x < start + 14; x += 2) c.fill(x, trayY + 1, rack0 - 6, x + 1, trayY + 2, rack1 + 6, (x >> 1) % 3 ? BLACK_STEEL : OCHRE);
    for (const z of [rack0 - 5, (rack0 + rack1) >> 1, rack1 + 4]) for (const x of [start + 2, start + 15]) c.fill(x, trayY + 2, z, x + 1, c.sy, z + 1, STAINLESS);
    for (let z = rack0; z < rack1; z += 9) c.fill(start + 8, height + 1, z + 4, start + 10, trayY, z + 5, BLACK_STEEL);
  }
  // Warm linear lights over each aisle.
  for (const x of [cells(2.7), cells(5.7), cells(8.7)])
    for (let z = 6; z < c.sz - 6; z += 45) {
      c.fill(x - 2, c.sy - 6, z, x + 3, c.sy - 5, z + 36, ALUMINIUM);
      c.fill(x - 1, c.sy - 7, z, x + 2, c.sy - 6, z + 36, LAMP);
      for (const zz of [z + 4, z + 31]) c.fill(x, c.sy - 5, zz, x + 1, c.sy, zz + 1, STAINLESS);
    }
  return c.volume;
}

/** Service tunnel template, metres from its origin: clear width 5.6 m between 20 cm walls. */
export const SERVICE_TUNNEL = {
  sizeM: [6, 3.6, 35.8] as const,
  baseY: 1.2,
  wallM: 0.2,
  /** Rib stations along z from the origin (every 4 m, as the hall frames) and the stretch kept clear for the street stair. */
  ribsZM: [0.8, 4.8, 8.8, 12.8, 16.8, 20.8, 24.8, 28.8, 32.8] as const,
  stairZM: [1.6, 8] as const,
};

/**
 * Ribbed architectural-concrete service tunnel: board-formed wall linings, segmental concrete arch ribs
 * every 4 m with a recessed warm linear light in each soffit, warm bulkhead lights between ribs, a
 * ceiling light channel and a polished concrete floor with saw-cut joints.
 */
export function serviceTunnelTemplate(): VoxelVolume {
  const T = SERVICE_TUNNEL;
  const c = new FineCanvas(cells(T.sizeM[0]), cells(T.sizeM[1]), cells(T.sizeM[2]));
  const wall = cells(T.wallM);
  const left = wall,
    right = c.sx - wall;
  const [stair0, stair1] = T.stairZM.map(cells);
  const clearOfStair = (z: number) => z < stair0 || z >= stair1;
  for (let z = 0; z < c.sz; z++) {
    // Floor with joints every 1.2 m.
    c.fill(left, 0, z, right, 1, z + 1, z % 18 === 0 ? ALUMINIUM : CONCRETE);
    // Board-formed linings, boards 2 cells tall in two tones.
    for (let y = 0; y < c.sy - 1; y++) {
      const tone = hash3(y >> 1, z >> 4, 0, 801) < 0.5 ? CONCRETE : WHITE_PLASTER;
      const joint = y % 6 === 5 ? CONCRETE : tone;
      c.put(left, y, z, joint);
      c.put(right - 1, y, z, joint);
    }
    if (clearOfStair(z)) {
      c.fill(left, c.sy - 1, z, right, c.sy, z + 1, z % 18 === 0 ? CHARCOAL : CONCRETE);
      const mid = c.sx >> 1;
      c.fill(mid - 2, c.sy - 1, z, mid + 2, c.sy, z + 1, 0);
      c.fill(mid - 1, c.sy - 1, z, mid + 1, c.sy, z + 1, LAMP);
    }
  }
  // Elliptical arch ribs: 0.4 m deep, springing at 1.6 m and rising to the slab.
  const span = (right - left) / 2;
  const spring = cells(1.6),
    crown = c.sy - 3;
  for (const zm of T.ribsZM) {
    const z0 = cells(zm);
    if (!clearOfStair(z0) || !clearOfStair(z0 + 6)) continue;
    for (let x = left; x < right; x++) {
      const offset = Math.abs(x + 0.5 - c.sx / 2) / span;
      const soffit = Math.round(spring + (crown - spring) * Math.sqrt(Math.max(0, 1 - offset * offset)));
      c.fill(x, soffit, z0, x + 1, c.sy, z0 + 6, CONCRETE);
      if (x <= left + 1 || x >= right - 2) c.fill(x, 0, z0, x + 1, c.sy, z0 + 6, CONCRETE);
      // Recessed warm strip along the flat crown of the soffit.
      if (soffit === crown) c.fill(x, soffit, z0 + 2, x + 1, soffit + 1, z0 + 4, LAMP);
    }
    for (const x of [left, right - 1]) c.fill(x, 0, z0 - 1, x + 1, c.sy, z0, CHARCOAL);
  }
  // Warm bulkhead lights between ribs on both walls.
  for (let k = 0; k + 1 < T.ribsZM.length; k++) {
    const z = cells((T.ribsZM[k] + T.ribsZM[k + 1]) / 2 + 0.2);
    if (!clearOfStair(z)) continue;
    for (const [x, out] of [
      [left + 1, 1],
      [right - 2, -1],
    ]) {
      c.fill(x, 30, z - 3, x + 1, 35, z + 4, BRASS);
      c.fill(x + out, 31, z - 2, x + out + 1, 34, z + 3, AMBER_GLASS);
      c.fill(x + out, 32, z - 1, x + out + 1, 33, z + 2, LAMP);
    }
  }
  return c.volume;
}

// ------------------------------------------------------------------------------------- roof terrace

/**
 * The ridge rooflight over the light court (16.4 x 16.4 m at 87.8, 130.8 survey, base on the roof
 * slab): a steel curb on the slab, a glazed ring that rises 1 m to a coaming round the open middle,
 * glazing bars every 0.53 m with purlins between, and a guard rail on the coaming. Frame: x east,
 * y up from the roof, z south, from the north-west corner of the curb.
 */
export function studioRooflightTemplate(): VoxelVolume {
  const side = cells(16.4);
  const c = new FineCanvas(side, cells(2.6), side);
  const curb = cells(0.2),
    ring = cells(3.2) + curb,
    rise = cells(1.0);
  for (let z = 0; z < side; z++)
    for (let x = 0; x < side; x++) {
      const edge = Math.min(x, z, side - 1 - x, side - 1 - z);
      if (edge >= ring) continue;
      if (edge < curb) {
        c.fill(x, 0, z, x + 1, cells(0.3333), z + 1, edge === 0 ? BLACK_STEEL : ALUMINIUM);
        continue;
      }
      const along = edge === Math.min(x, side - 1 - x) ? z : x;
      const height = cells(0.3333) + Math.round(((edge - curb) * rise) / (ring - curb));
      const bar = along % 8 === 0;
      const purlin = (edge - curb) % 16 === 0;
      const coaming = edge >= ring - 3;
      if (coaming) {
        c.fill(x, height - 2, z, x + 1, height + 2, z + 1, ALUMINIUM);
        // Guard rail on the coaming: posts every 1.2 m, a mid rail and a top rail at 1 m.
        if (edge === ring - 2) {
          const post = along % 18 < 2;
          for (let y = height + 2; y < height + 2 + cells(1.0); y++) {
            const top = y >= height + cells(1.0);
            const mid = y === height + 2 + cells(0.5);
            if (post || top || mid) c.put(x, y, z, top ? STAINLESS : BLACK_STEEL);
          }
        }
      } else c.fill(x, height - 1, z, x + 1, height + 1, z + 1, bar || purlin ? BLACK_STEEL : (Math.floor(along / 8) + Math.floor((edge - curb) / 16)) % 3 ? GLASS : AMBER_GLASS);
    }
  return c.volume;
}

/**
 * Planted beds of the studio roof terrace in one volume, so the whole terrace is one renderer row.
 * Each bed is [x, z, width, depth] in metres from the volume's north-west corner; the volume spans
 * widthM x depthM. A bed has a concrete lip, a plaster kerb, walnut soil and mounded leaves with a
 * few flowers.
 */
export function studioTerracePlantingTemplate(widthM: number, depthM: number, beds: readonly (readonly [number, number, number, number])[], seed: number): VoxelVolume {
  const c = new FineCanvas(cells(widthM), cells(0.8), cells(depthM));
  for (const [bx, bz, bw, bd] of beds) {
    const ox = cells(bx),
      oz = cells(bz),
      bedX = cells(bw),
      bedZ = cells(bd);
    for (let z = 0; z < bedZ; z++)
      for (let x = 0; x < bedX; x++) {
        const gx = ox + x,
          gz = oz + z;
        const rim = Math.min(x, z, bedX - 1 - x, bedZ - 1 - z);
        if (rim < 2) {
          c.put(gx, 0, gz, rim === 0 ? CONCRETE : WHITE_PLASTER);
          continue;
        }
        c.put(gx, 0, gz, WALNUT);
        const clump = hash3(Math.floor(gx / 5), Math.floor(gz / 5), seed, 41);
        const n = hash3(gx, gz, seed, 42);
        const mound = Math.max(0, Math.min(rim - 1, 4)) + Math.round(clump * 5 + n * 2);
        for (let y = 1; y <= Math.min(mound, c.sy - 1); y++) {
          const top = y === Math.min(mound, c.sy - 1);
          const flower = top && hash3(gx, gz, seed, 43) < 0.06;
          c.put(gx, y, gz, flower ? (clump < 0.5 ? ORANGE : CREAM) : (y + Math.floor(clump * 4)) % 3 ? LEAF : DEEP_LEAF);
        }
      }
  }
  return c.volume;
}
