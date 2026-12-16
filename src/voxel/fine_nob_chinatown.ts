/**
 * Nob Hill and Chinatown architecture in 1/15 m cells, as shared copy-on-write templates
 * (`architectural_detail.ts`).
 *
 * Every template is drawn once, from the first lot that asks for it, and later lots with the same key
 * place the same `VoxelVolume`, turned by whole quarter turns where needed. Each template keeps the
 * 20 cm structure it dresses: walls, floors, roofs, stair treads and fire-escape platforms stay in
 * the world for collision, sight lines and structural damage, and a template never writes a cell
 * whose centre lies in a solid world voxel. Fine cells touch that structure, so none starts loose.
 *
 * Local axes of a facade template: x runs along the face as seen from the street, y is up and z
 * points out of the building. Cells z = 0..2 fill the outer 20 cm layer of the wall, which the lot
 * builder leaves empty; cells z >= 3 lie outside the lot line.
 */
import type { ArchitecturalKind, QuarterTurns } from './architectural_detail';
import {
  type CityBuilder,
  amber,
  black,
  brass,
  brick,
  clay,
  cream,
  glass,
  gold,
  iron,
  light,
  mint,
  oak,
  ochre,
  olive,
  pine,
  red,
  slate,
  steel,
  stone,
  terracotta,
  tile,
  trim,
  walnut,
  warm,
  coral,
  smoked,
} from './city_construction';
import { point, street } from './city_survey';
import { pedimentRiseCells } from './fine_facades';
import { VOXEL_MATERIAL_MASK } from './materials';
import { hash3 } from './noise';
import { VoxelVolume } from './sculpt';

/** Cells per metre. */
export const FINE_CELLS_PER_METRE = 15;
export const FINE_CELL_M = 1 / FINE_CELLS_PER_METRE;
/** Fine cells in one 20 cm world voxel. */
const PER_VOXEL = 3;

export const cells = (metres: number): number => Math.round(metres * FINE_CELLS_PER_METRE);

/** Camera distances beyond which the renderer drops a kind of template; the 20 cm structure stays. */
// Glass is opaque to the renderer, so an interior shows only through an open door: draw it near.
export const CULL_INTERIOR_M = 24;
export const CULL_FACADE_M = 360;
export const CULL_CHINATOWN_STREET_M = 360;
export const CULL_ALLEY_FACE_M = 360;
/** Fire escapes are part of the exterior silhouette. */
export const CULL_FIRE_ESCAPE_M = 360;
export const CULL_LANTERN_M = 360;
export const CULL_ROOFTOP_M = 360;

// ------------------------------------------------------------------------------------ placement

/** Where a template goes: the minimum survey corner of the placed (turned) volume. */
export interface FinePlacement {
  origin: [number, number, number];
  turns: QuarterTurns;
}

/** Placed cell (a, b, c) of local cell (x, y, z), as in `architectural_detail.placedCell`. */
function placedOf(turns: QuarterTurns, sx: number, sz: number, x: number, y: number, z: number): [number, number, number] {
  switch (turns) {
    case 1:
      return [z, y, sx - 1 - x];
    case 2:
      return [sx - 1 - x, y, sz - 1 - z];
    case 3:
      return [sz - 1 - z, y, x];
    default:
      return [x, y, z];
  }
}

/**
 * Draws into one template. `coarse` holds the world material whose voxel holds each local cell centre,
 * read from the first placement, and every write to such a cell is refused.
 */
export class FineCarver {
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
  constructor(
    readonly volume: VoxelVolume,
    readonly coarse: Uint8Array,
    /** World material at any local cell, inside the volume or not (the first placement's world). */
    readonly probe: (x: number, y: number, z: number) => number = () => 0,
  ) {
    this.sx = volume.sx;
    this.sy = volume.sy;
    this.sz = volume.sz;
  }

  index(x: number, y: number, z: number): number {
    return x + this.sx * (y + this.sy * z);
  }

  inside(x: number, y: number, z: number): boolean {
    return x >= 0 && y >= 0 && z >= 0 && x < this.sx && y < this.sy && z < this.sz;
  }

  /** World material at a local cell, 0 outside the volume or in air. */
  world(x: number, y: number, z: number): number {
    return this.inside(x, y, z) ? this.coarse[this.index(x, y, z)] : 0;
  }

  get(x: number, y: number, z: number): number {
    return this.inside(x, y, z) ? this.volume.data[this.index(x, y, z)] : 0;
  }

  set(x: number, y: number, z: number, material: number): void {
    if (!this.inside(x, y, z)) return;
    const n = this.index(x, y, z);
    if (this.coarse[n]) return;
    this.volume.data[n] = material;
  }

  /** Set a cell whatever the 20 cm world holds, for shared content that must not depend on its first placement. */
  place(x: number, y: number, z: number, material: number): void {
    if (this.inside(x, y, z)) this.volume.data[this.index(x, y, z)] = material;
  }

  /** Half-open box of local cells, clipped. Material 0 clears. */
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, material: number): void {
    const ax = Math.max(0, Math.min(x0, x1)), bx = Math.min(this.sx, Math.max(x0, x1));
    const ay = Math.max(0, Math.min(y0, y1)), by = Math.min(this.sy, Math.max(y0, y1));
    const az = Math.max(0, Math.min(z0, z1)), bz = Math.min(this.sz, Math.max(z0, z1));
    for (let z = az; z < bz; z++)
      for (let y = ay; y < by; y++)
        for (let x = ax; x < bx; x++) {
          const n = x + this.sx * (y + this.sy * z);
          if (!this.coarse[n]) this.volume.data[n] = material;
        }
  }

  /** A box whose material depends on the cell. */
  fill(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, material: (x: number, y: number, z: number) => number): void {
    const ax = Math.max(0, x0), bx = Math.min(this.sx, x1);
    const ay = Math.max(0, y0), by = Math.min(this.sy, y1);
    const az = Math.max(0, z0), bz = Math.min(this.sz, z1);
    for (let z = az; z < bz; z++)
      for (let y = ay; y < by; y++)
        for (let x = ax; x < bx; x++) {
          const n = x + this.sx * (y + this.sy * z);
          if (!this.coarse[n]) this.volume.data[n] = material(x, y, z);
        }
  }
}

const templatesByBuilder = new WeakMap<CityBuilder, Map<string, VoxelVolume>>();

/** World material whose voxel holds local cell (x, y, z) of a volume `sx` by `sz` at `placement`. */
function sampleWorld(b: CityBuilder, sx: number, sz: number, placement: FinePlacement, x: number, y: number, z: number): number {
  const [ox, oy, oz] = placement.origin;
  // Survey metres to world voxel index, as `CityBuilder.box` rounds.
  const voxel = (metres: number, offset: number) => Math.floor(metres * 5 + 1e-6) + offset;
  const [a, c, d] = placedOf(placement.turns, sx, sz, x, y, z);
  const value = b.world.get(voxel(ox + (a + 0.5) * FINE_CELL_M, 0), voxel(oy + (c + 0.5) * FINE_CELL_M, 20), voxel(oz + (d + 0.5) * FINE_CELL_M, 32));
  return value & VOXEL_MATERIAL_MASK;
}

/** World materials under every local cell of a volume placed at `placement`. */
function readCoarse(b: CityBuilder, sx: number, sy: number, sz: number, placement: FinePlacement): Uint8Array {
  const coarse = new Uint8Array(sx * sy * sz);
  for (let z = 0; z < sz; z++)
    for (let y = 0; y < sy; y++)
      for (let x = 0; x < sx; x++) coarse[x + sx * (y + sy * z)] = sampleWorld(b, sx, sz, placement, x, y, z);
  return coarse;
}

/** The template named `key`, drawn on first use against the 20 cm world around `placement`. */
export function fineTemplate(
  b: CityBuilder,
  key: string,
  dims: [number, number, number],
  placement: FinePlacement,
  draw: (carver: FineCarver) => void,
): VoxelVolume {
  let templates = templatesByBuilder.get(b);
  if (!templates) templatesByBuilder.set(b, (templates = new Map()));
  const cached = templates.get(key);
  if (cached) return cached;
  const [sx, sy, sz] = dims;
  const volume = new VoxelVolume(sx, sy, sz, FINE_CELL_M);
  draw(new FineCarver(volume, readCoarse(b, sx, sy, sz, placement), (x, y, z) => sampleWorld(b, sx, sz, placement, x, y, z)));
  templates.set(key, volume);
  return volume;
}

/** Place a template as a shared, copy-on-write detail. */
export function placeFine(
  b: CityBuilder,
  kind: ArchitecturalKind,
  volume: VoxelVolume,
  placement: FinePlacement,
  cullDistanceM?: number,
  houseId?: number,
): void {
  const [x, y, z] = placement.origin;
  b.world.architecturalDetails.push({
    kind,
    origin: point(x, y, z),
    volume,
    ...(houseId !== undefined ? { houseId } : {}),
    ...(placement.turns ? { quarterTurns: placement.turns } : {}),
    ...(cullDistanceM !== undefined ? { cullDistanceM } : {}),
    shared: true,
  });
}

export type FaceSide = 'north' | 'south' | 'east' | 'west';

/**
 * Placement of a facade template on one lot face. `edge` is the lot line of that face, `start` the
 * lowest survey coordinate the template covers along the face and `y` its bottom.
 */
export function facePlacement(side: FaceSide, edge: number, start: number, y: number, depthCells: number): FinePlacement {
  const outer = 0.2 - depthCells * FINE_CELL_M;
  switch (side) {
    case 'south':
      return { origin: [start, y, edge - 0.2], turns: 0 };
    case 'north':
      return { origin: [start, y, edge + outer], turns: 2 };
    case 'east':
      return { origin: [edge - 0.2, y, start], turns: 1 };
    default:
      return { origin: [edge + outer, y, start], turns: 3 };
  }
}

// ------------------------------------------------------------------------------------- materials

/** Material classes of the 20 cm world, as the dressing passes see them. */
const enum Coarse {
  Air = 0,
  Wall = 1,
  Window = 2,
  Other = 3,
}

const coarseClass = (material: number): Coarse => {
  if (!material) return Coarse.Air;
  if (material === glass || material === warm || material === smoked) return Coarse.Window;
  if (
    material === cream || material === mint || material === coral || material === ochre || material === slate ||
    material === terracotta || material === brick || material === clay || material === trim || material === stone
  )
    return Coarse.Wall;
  return Coarse.Other;
};

const pick = <T>(values: readonly T[], x: number, y: number, z: number, seed: number): T =>
  values[Math.floor(hash3(x, y, z, seed) * values.length) % values.length];

// ----------------------------------------------------------------------------- furniture pieces

type Facing = 'north' | 'south' | 'east' | 'west';

/**
 * A carved side chair `w` cells square: turned legs, a velvet seat, spindles and a crest rail. The
 * back stands on the side opposite `facing`.
 */
function sideChair(c: FineCarver, x: number, y: number, z: number, facing: Facing, cloth: number): void {
  const w = 7;
  // Local u across, v front-to-back (0 = front).
  const put = (u: number, h: number, v: number, m: number) => {
    switch (facing) {
      case 'north':
        return c.set(x + u, y + h, z + v, m);
      case 'south':
        return c.set(x + w - 1 - u, y + h, z + w - 1 - v, m);
      case 'east':
        return c.set(x + w - 1 - v, y + h, z + u, m);
      default:
        return c.set(x + v, y + h, z + w - 1 - u, m);
    }
  };
  for (const u of [0, w - 1]) for (const v of [0, w - 1]) for (let h = 0; h < 6; h++) put(u, h, v, h === 2 ? oak : walnut);
  for (let u = 0; u < w; u++) for (let v = 0; v < w; v++) put(u, 6, v, u === 0 || v === 0 || u === w - 1 || v === w - 1 ? walnut : cloth);
  for (let u = 1; u < w - 1; u++) for (let v = 1; v < w - 1; v++) put(u, 7, v, cloth);
  for (let h = 7; h < 17; h++) {
    put(0, h, w - 1, walnut);
    put(w - 1, h, w - 1, walnut);
    if (h < 15) for (const u of [2, 4]) put(u, h, w - 1, h % 3 === 1 || h > 12 ? oak : walnut);
  }
  for (let u = 0; u < w; u++) {
    put(u, 14, w - 1, walnut);
    if (u > 0 && u < w - 1) put(u, 15, w - 1, walnut);
    if (u === 3) put(u, 16, w - 1, brass);
  }
}

/** Button-tufted settee `length` cells long against a wall behind it (the side opposite `facing`). */
function settee(c: FineCarver, x: number, y: number, z: number, length: number, facing: Facing, cloth: number): void {
  const depth = 9;
  const put = (u: number, h: number, v: number, m: number) => {
    switch (facing) {
      case 'north':
        return c.set(x + u, y + h, z + v, m);
      case 'south':
        return c.set(x + length - 1 - u, y + h, z + depth - 1 - v, m);
      case 'east':
        return c.set(x + depth - 1 - v, y + h, z + u, m);
      default:
        return c.set(x + v, y + h, z + length - 1 - u, m);
    }
  };
  for (const u of [0, length - 1]) for (const v of [0, depth - 1]) for (let h = 0; h < 3; h++) put(u, h, v, walnut);
  for (let u = 0; u < length; u++)
    for (let v = 0; v < depth; v++) {
      put(u, 3, v, v === 0 || u === 0 || u === length - 1 ? walnut : cloth);
      put(u, 4, v, cloth);
      put(u, 5, v, u === 0 || u === length - 1 ? cloth : v < depth - 3 ? cloth : cloth);
    }
  // Arms with scrolled walnut caps.
  for (const u of [0, 1, length - 2, length - 1])
    for (let v = 0; v < depth - 2; v++) for (let h = 6; h < 9; h++) put(u, h, v, h === 8 && (u === 0 || u === length - 1) ? walnut : cloth);
  // Tufted back rising to an arched, carved crest.
  const middle = (length - 1) / 2;
  for (let u = 1; u < length - 1; u++) {
    const crest = 14 + Math.round(2.5 * (1 - Math.abs(u - middle) / middle));
    for (let h = 6; h <= crest; h++) {
      const tuft = (u + (h >> 1)) % 3 === 0 && h % 2 === 0 && h < crest - 1;
      put(u, h, depth - 1, h >= crest - 1 ? walnut : cloth);
      if (h < crest - 1) put(u, h, depth - 2, tuft ? brass : cloth);
    }
  }
  for (const u of [0, length - 1]) for (let h = 6; h < 15; h++) put(u, h, depth - 1, walnut);
}

/** Woven rug one cell thick: fringe, two borders, a dark field with medallions. */
function rugPattern(c: FineCarver, x0: number, y: number, z0: number, x1: number, z1: number, seed: number): void {
  const w = x1 - x0, d = z1 - z0;
  c.fill(x0, y, z0, x1, y + 1, z1, (x, _y, z) => {
    const u = x - x0, v = z - z0;
    const edge = Math.min(u, v, w - 1 - u, d - 1 - v);
    if (Math.min(u, w - 1 - u) === 0 && v % 2 === 0) return cream;
    if (edge <= 1) return brick;
    if (edge === 2) return ochre;
    if (edge === 3) return red;
    if (edge === 4) return ochre;
    const cu = (u - w / 2) / (w / 2), cv = (v - d / 2) / (d / 2);
    const ring = Math.abs(cu) + Math.abs(cv);
    if (ring < 0.28) return (u + v) % 2 ? red : ochre;
    if (Math.abs(ring - 0.5) < 0.06) return red;
    const motif = hash3(Math.floor(u / 3), Math.floor(v / 3), seed, 77);
    if ((u % 3 === 1 && v % 3 === 1 && motif < 0.45)) return motif < 0.2 ? cream : motif < 0.32 ? red : ochre;
    return black;
  });
}

/** Brass gasolier hanging from a ceiling at `top`: chain, body and four shaded arms. */
function gasolier(c: FineCarver, x: number, top: number, z: number, arms = 4): void {
  for (let h = top - 9; h < top; h++) c.set(x, h, z, brass);
  c.box(x - 1, top - 12, z - 1, x + 2, top - 9, z + 2, brass);
  c.set(x, top - 13, z, brass);
  const reach = 4;
  const directions: Array<[number, number]> = arms === 4 ? [[1, 0], [-1, 0], [0, 1], [0, -1]] : [[1, 1], [-1, 1], [1, -1], [-1, -1], [1, 0], [-1, 0]];
  for (const [dx, dz] of directions) {
    // Diagonal arms step along x then z so every cell shares a face with the last.
    for (let r = 1; r <= reach; r++) {
      c.set(x + dx * r, top - 11, z + dz * r, brass);
      if (dz !== 0) c.set(x + dx * r, top - 11, z + dz * (r - 1), brass);
    }
    const ax = x + dx * reach, az = z + dz * reach;
    c.set(ax, top - 12, az, brass);
    c.box(ax - 1, top - 15, az - 1, ax + 2, top - 12, az + 2, light);
  }
}

/** Shaded brass table lamp standing on `y`. */
function tableLamp(c: FineCarver, x: number, y: number, z: number): void {
  c.box(x - 1, y, z - 1, x + 2, y + 1, z + 2, brass);
  for (let h = y + 1; h < y + 6; h++) c.set(x, h, z, brass);
  c.box(x - 2, y + 6, z - 2, x + 3, y + 8, z + 3, ochre);
  c.box(x - 1, y + 8, z - 1, x + 2, y + 9, z + 2, ochre);
  c.set(x, y + 6, z, light);
  c.set(x, y + 7, z, light);
}

/** Gilt frame with a painted landscape, on a wall plane: `along` is the axis the picture spans. */
function painting(c: FineCarver, along: 'x' | 'z', a0: number, a1: number, y0: number, y1: number, depth: number, seed: number): void {
  for (let a = a0; a < a1; a++)
    for (let h = y0; h < y1; h++) {
      const u = a - a0, v = h - y0, w = a1 - a0, t = y1 - y0;
      const frame = Math.min(u, v, w - 1 - u, t - 1 - v);
      let m: number;
      if (frame === 0) m = brass;
      else if (frame === 1) m = (u + v) % 2 ? brass : ochre;
      else {
        const sky = v > t * 0.62;
        const tree = hash3(Math.floor(u / 2), 0, seed, 41) * t * 0.6 + t * 0.15;
        if (sky) m = v > t * 0.8 ? cream : hash3(u, v, seed, 5) < 0.5 ? cream : trim;
        else if (v < tree && (u * 7 + seed) % 5 !== 0) m = v < t * 0.3 ? olive : pine;
        else m = v < t * 0.25 ? ochre : olive;
        if (u === Math.floor(w * 0.6) && v > t * 0.25 && v < t * 0.42) m = cream;
      }
      if (along === 'x') c.set(a, h, depth, m);
      else c.set(depth, h, a, m);
    }
}

// ------------------------------------------------------------------------------ Victorian house

/** Lot and survey data a Victorian template needs. */
export interface VictorianLot {
  id: number;
  x: number;
  z: number;
  east: number;
  south: number;
  base: number;
  floors: number;
}

/**
 * The inside of a Victorian house and the trim on its side and rear walls, one shared template per
 * plan depth and storey count. The coarse house keeps its walls, partitions, floors, landing and
 * treads; this volume adds the woodwork of the Haas-Lilienthal rooms (refs 07 to 10): wainscot,
 * casings, picture rails, crown and coffered ceilings, a carved mantel with a marble surround and a
 * live fire, a dog-leg stair with nosed treads, a runner, turned balusters and a newel lamp, a
 * dining room with an oval table, carved chairs, a china cabinet and a gasolier, a parlour with a
 * tufted settee, a velvet armchair, a shaded lamp and a woven rug, and a kitchen with panelled
 * cabinets. Outside it adds corner boards, belt courses, window casings with hoods and sills,
 * a door surround and a bracketed cornice to the plain siding.
 */
export function victorianHouse(b: CityBuilder, lot: VictorianLot): void {
  const { x, z, east, south, base, floors, id } = lot;
  const front = south - 2;
  const depth = front - z;
  const sx = cells(east - x + 0.4);
  const sy = floors * 60;
  const sz = cells(depth + 0.2);
  const placement: FinePlacement = { origin: [x - 0.2, base, z - 0.2], turns: 0 };
  const volume = fineTemplate(b, `victorian:${depth}:${floors}`, [sx, sy, sz], placement, (c) => drawVictorian(c, floors, depth));
  placeFine(b, 'interior', volume, placement, CULL_INTERIOR_M, id);
}

function drawVictorian(c: FineCarver, floors: number, depth: number): void {
  // Survey metres east of the lot's west line and south of its rear line, to local cells.
  const X = (metres: number) => cells(metres + 0.2);
  const Z = (metres: number) => cells(metres + 0.2);
  const { sx, sz } = c;
  const westIn = X(0.4), eastIn = X(7.2), rearIn = Z(0.4);
  const frontLine = Z(depth); // first cell of the painted front
  const beamLine = Z(depth - 0.4); // front floor beam, h 51..57 of each storey
  const partitionA = Z(3.4), partitionB = Z(9.4);
  const stairX0 = X(0.6), stairX1 = X(4.0), stairZ0 = Z(3.6), stairZ1 = Z(9.4);
  const hallWallX = X(4.0);
  const doorX0 = X(4.2), doorX1 = X(5.8);
  const sideWindows = [Z(1.2), Z(depth - 2.4)];
  const rearWindow = [X(4.4), X(6.6)];
  const rearDoor = [X(1.0), X(2.8)];

  for (let level = 0; level < floors; level++) {
    const y0 = level * 60;
    const hasStair = true;
    const inStairs = (x: number, z: number) => x >= westIn && x < stairX1 && z >= stairZ0 && z < stairZ1;

    // ---- Wall dressing: base, wainscot, rails, window casings and crown follow the 20 cm walls.
    const wainscot = (x: number, z: number) => z < partitionA || (z >= partitionA && z < partitionB && x >= hallWallX);
    for (let z = rearIn; z < frontLine; z++)
      for (let x = westIn; x < eastIn; x++) {
        if (inStairs(x, z)) continue;
        for (let h = 0; h < 56; h++) {
          const y = y0 + h;
          if (c.world(x, y, z)) continue;
          const probeY = y0 + Math.min(h, 53);
          // Nearest wall in each of the four plan directions, up to three cells away.
          let best = 4, window = false, along: 'x' | 'z' = 'x';
          for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
            for (let d = 1; d <= 3; d++) {
              const kind = coarseClass(c.world(x + dx * d, probeY, z + dz * d));
              if (kind === Coarse.Air) continue;
              if (d < best && kind !== Coarse.Other) {
                best = d;
                window = kind === Coarse.Window;
                along = dx === 0 ? 'x' : 'z';
              }
              break;
            }
          }
          if (best > 3) continue;
          const u = along === 'x' ? x : z;
          // A cell facing glass stays clear; one beside glass becomes the casing.
          if (window) continue;
          let nearGlass = false;
          for (let k = -2; k <= 2 && !nearGlass && best === 1 && h < 51; k++)
            for (let j = -2; j <= 2 && !nearGlass; j++) {
              const nx = along === 'x' ? x + k : x, nz = along === 'z' ? z + k : z;
              const step = along === 'x' ? [0, 1] : [1, 0];
              for (const sign of [1, -1]) {
                const probe = c.world(nx + step[0] * sign * best, probeY + j, nz + step[1] * sign * best);
                if (coarseClass(probe) === Coarse.Window) nearGlass = true;
              }
            }
          let m = 0;
          if (nearGlass && best === 1) m = walnut;
          else if (h < 4 && best === 1) m = walnut;
          else if (h === 4 && best === 1) m = oak;
          else if (wainscot(x, z) && h < 16) {
            const stile = u % 15 < 2 || h < 6 || h === 13 || h === 14;
            if (h === 15 && best <= 2) m = walnut;
            else if (best === 1) m = stile ? walnut : oak;
            else if (best === 2 && stile && h >= 6) m = walnut;
          } else if (z < partitionA && h === 29 && best <= 2) m = walnut;
          else if (z < partitionA && h >= 30 && h <= 32 && best === 2 && u % 10 === 4) m = h === 31 ? mint : cream;
          else if (h === 44 && best === 1) m = walnut;
          else if (h >= 51) {
            const reach = Math.min(3, h - 50);
            if (best <= reach) m = trim;
          } else if (h === 50 && best === 1 && u % 2 === 0) m = trim;
          if (m) c.set(x, y, z, m);
        }
      }

    // ---- Ceiling: plaster in the joist layer, coffered over the dining room, medallions elsewhere.
    const ceiling = y0 + 56;
    for (let z = rearIn; z < frontLine; z++)
      for (let x = westIn; x < eastIn; x++) {
        if (hasStair && x >= stairX0 && x < stairX1 && z >= stairZ0 && z < stairZ1) continue;
        if (z >= beamLine) continue;
        if (c.world(x, ceiling, z)) continue;
        const dining = z < partitionA;
        const gx = (x - westIn) % 15, gz = (z - rearIn) % 15;
        const beam = dining && (gx < 2 || gz < 2);
        c.set(x, ceiling, z, dining && !beam ? pine : cream);
        if (beam) {
          c.set(x, ceiling - 1, z, walnut);
          c.set(x, ceiling - 2, z, walnut);
          if (gx < 2 && gz < 2) c.set(x, ceiling - 3, z, brass);
        }
      }

    // ---- Kitchen built-ins replacing the 20 cm counter.
    {
      const x0 = X(6.2), z0 = Z(4.4), z1 = Z(7.8);
      c.fill(x0, y0, z0, eastIn, y0 + 13, z1, (x, h, z) => {
        const v = h - y0;
        if (x === x0) return v < 1 ? walnut : (z - z0) % 8 === 0 || v === 12 || v === 1 ? walnut : (z - z0) % 8 === 4 && v === 9 ? brass : cream;
        return cream;
      });
      c.box(x0 - 1, y0 + 13, z0 - 1, eastIn, y0 + 14, z1 + 1, stone);
      const sink0 = Z(5.4), sink1 = Z(6.4);
      c.box(x0 + 3, y0 + 10, sink0, eastIn - 2, y0 + 14, sink1, steel);
      c.box(x0 + 4, y0 + 11, sink0 + 1, eastIn - 3, y0 + 14, sink1 - 1, 0);
      for (let h = 14; h < 18; h++) c.set(eastIn - 2, y0 + h, (sink0 + sink1) >> 1, brass);
      c.set(eastIn - 3, y0 + 17, (sink0 + sink1) >> 1, brass);
      c.set(eastIn - 4, y0 + 17, (sink0 + sink1) >> 1, brass);
      // Tiled splashback and glazed wall cabinets with plates.
      for (let z = z0; z < z1; z++) for (let h = 14; h < 28; h++) c.set(eastIn - 1, y0 + h, z, (z + h) % 2 ? cream : mint);
      const top0 = Z(5.0);
      c.fill(eastIn - 6, y0 + 30, top0, eastIn, y0 + 48, z1, (x, h, z) => {
        const v = h - y0, w = z - top0;
        const frame = x === eastIn - 6 && (w % 7 === 0 || v === 30 || v === 47 || v === 39);
        if (x === eastIn - 6) return frame ? walnut : v > 39 && w % 7 === 3 ? cream : glass;
        if (v === 39 || v === 30 || v === 47) return walnut;
        return x === eastIn - 1 ? walnut : v > 39 && v < 46 && w % 3 === 1 ? cream : 0;
      });
    }

    // ---- Fireplace on the parlour face of the hall partition (ref 08).
    {
      const back = partitionB + PER_VOXEL;
      const breast0 = X(5.0) - 3, breast1 = eastIn;
      const centre = (breast0 + breast1) >> 1;
      const face = back + 6;
      c.box(breast0, y0, back, breast1, y0 + 51, face, cream);
      for (let h = 51; h < 54; h++) c.box(breast0 - (h - 50), y0 + h, back, breast1, y0 + h + 1, face + (h - 50), trim);
      const l = centre - 15, r = centre + 15;
      // Marble surround with a recessed firebox, iron fireback, logs and embers.
      c.box(l + 3, y0, face, r - 3, y0 + 17, face + 1, ochre);
      const f0 = centre - 6, f1 = centre + 7;
      c.box(f0, y0 + 1, back + 1, f1, y0 + 12, face + 1, 0);
      c.box(f0, y0, back + 1, f1, y0 + 1, face + 1, black);
      c.box(f0, y0 + 1, back + 1, f1, y0 + 12, back + 2, iron);
      for (const [dx, h] of [[0, 11], [1, 11], [0, 10], [12, 11], [11, 11], [12, 10]]) c.box(f0 + dx, y0 + h, back + 1, f0 + dx + 1, y0 + h + 1, face + 1, ochre);
      for (const [z, h] of [[back + 2, 1], [back + 3, 1], [back + 3, 2], [back + 2, 3]])
        for (let x = f0 + 2; x < f1 - 2; x++) c.set(x, y0 + h, z, (x + h) % 4 === 0 ? amber : walnut);
      c.box(f0 + 3, y0 + 2, back + 4, f1 - 3, y0 + 3, back + 5, amber);
      c.box(f0 + 1, y0 + 1, face - 1, f1 - 1, y0 + 2, face, iron);
      // Fluted walnut pilasters with carved capitals, a panelled frieze and a moulded shelf.
      for (const p of [l, r - 3]) {
        c.box(p, y0, face, p + 3, y0 + 3, face + 3, walnut);
        for (let h = 3; h < 15; h++) {
          c.box(p, y0 + h, face, p + 3, y0 + h + 1, face + 1, walnut);
          c.set(p, y0 + h, face + 1, walnut);
          c.set(p + 2, y0 + h, face + 1, walnut);
        }
        c.box(p - 1, y0 + 15, face, p + 4, y0 + 18, face + 3, walnut);
        c.box(p, y0 + 16, face + 2, p + 3, y0 + 17, face + 3, brass);
      }
      c.box(l + 3, y0 + 17, face, r - 3, y0 + 18, face + 2, walnut);
      c.box(l, y0 + 18, face, r, y0 + 22, face + 2, walnut);
      c.box(l + 2, y0 + 19, face + 1, r - 2, y0 + 21, face + 2, 0);
      c.box(l + 2, y0 + 19, face, r - 2, y0 + 21, face + 1, walnut);
      for (let x = l; x < r; x += 2) c.set(x, y0 + 22, face + 2, oak);
      c.box(l - 1, y0 + 22, face, r + 1, y0 + 23, face + 3, walnut);
      c.box(l - 2, y0 + 23, face, r + 2, y0 + 24, face + 4, walnut);
      // Hearth slab, brass andirons and fender.
      c.box(l + 3, y0, face + 1, r - 3, y0 + 1, face + 8, ochre);
      c.box(l + 3, y0, face + 7, r - 3, y0 + 1, face + 8, walnut);
      for (const a of [f0 + 1, f1 - 2]) {
        c.box(a, y0 + 1, face + 1, a + 1, y0 + 5, face + 2, brass);
        c.box(a - 1, y0 + 5, face + 1, a + 2, y0 + 6, face + 2, brass);
        c.set(a, y0 + 6, face + 1, brass);
      }
      c.box(f0, y0 + 1, face + 5, f1, y0 + 2, face + 6, brass);
      // Overmantel landscape in a gilt frame, a mantel clock and two vases.
      painting(c, 'x', centre - 9, centre + 9, y0 + 29, y0 + 42, face, 3);
      c.box(centre - 2, y0 + 24, face + 1, centre + 3, y0 + 28, face + 3, brass);
      c.set(centre, y0 + 26, face + 3, cream);
      for (const v of [l + 1, r - 4]) {
        c.box(v, y0 + 24, face + 1, v + 3, y0 + 25, face + 3, cream);
        c.box(v, y0 + 25, face + 1, v + 3, y0 + 29, face + 3, black);
        c.box(v, y0 + 27, face + 1, v + 3, y0 + 28, face + 3, mint);
        c.box(v, y0 + 29, face + 1, v + 3, y0 + 30, face + 3, cream);
        c.set(v + 1, y0 + 26, face + 3, red);
      }
    }

    // ---- Stair woodwork over the 20 cm treads (ref 09).
    if (hasStair) drawVictorianStair(c, y0, { stairX0, stairX1, start: stairZ1, westIn, hallWallX, partitionB });
    if (level > 0) {
      // Balustrade around the well of the flight from the storey below.
      const y = y0;
      for (let z = stairZ0; z < stairZ1; z++) {
        const open = c.world(hallWallX, y + 5, z) === 0;
        if (!open) continue;
        if (z % 2 === 0) for (let h = 1; h < 14; h++) c.set(hallWallX, y + h, z, h % 4 === 0 ? oak : walnut);
        c.set(hallWallX, y + 14, z, walnut);
        c.set(hallWallX, y + 15, z, walnut);
      }
      for (let x = stairX0; x < X(2.2) + 1; x++) {
        if (x % 2 === 0) for (let h = 1; h < 14; h++) c.set(x, y + h, partitionB, h % 4 === 0 ? oak : walnut);
        c.set(x, y + 14, partitionB, walnut);
        c.set(x, y + 15, partitionB, walnut);
      }
    }

    // ---- Casings at the doors in the partitions and at the stair opening.
    for (const [line, faces] of [
      [partitionA, [partitionA - 1, partitionA + PER_VOXEL]],
      [partitionB, [partitionB - 1, partitionB + PER_VOXEL]],
    ] as const) {
      void line;
      for (const f of faces) {
        c.box(doorX0 - 3, y0, f, doorX0, y0 + 42, f + 1, walnut);
        c.box(doorX1, y0, f, doorX1 + 3, y0 + 42, f + 1, walnut);
        c.box(doorX0 - 3, y0 + 39, f, doorX1 + 3, y0 + 42, f + 1, walnut);
        c.box(doorX0 - 4, y0 + 42, f, doorX1 + 4, y0 + 44, f + 1, walnut);
        for (const p of [doorX0 - 2, doorX1 + 1]) c.set(p, y0 + 40, f, brass);
        c.box(doorX0 - 4, y0, f, doorX0 - 1, y0 + 6, f + 1, oak);
        c.box(doorX1 + 1, y0, f, doorX1 + 4, y0 + 6, f + 1, oak);
      }
    }
    {
      // The parlour side of the stair opening: cased, with a fretwork valance under the head.
      const f = partitionB + PER_VOXEL;
      c.box(westIn, y0, f, stairX0 + 1, y0 + 45, f + 1, walnut);
      c.box(stairX1 - 1, y0, f, hallWallX + PER_VOXEL, y0 + 45, f + 1, walnut);
      c.box(westIn, y0 + 42, f, hallWallX + PER_VOXEL, y0 + 45, f + 1, walnut);
      for (let x = stairX0 + 1; x < stairX1 - 1; x++)
        for (let h = 35; h < 42; h++) {
          // Two-cell-wide diagonals so the fretwork is face-connected to its rails.
          const lattice = h === 35 || h === 41 || (x + h) % 6 <= 1 || (x - h + 600) % 6 <= 1;
          if (lattice) c.set(x, y0 + h, f, (x + h) % 8 === 0 ? brass : walnut);
        }
    }
    if (level === 0) {
      const f = rearIn;
      c.box(rearDoor[0] - 3, y0, f, rearDoor[0], y0 + 42, f + 1, walnut);
      c.box(rearDoor[1], y0, f, rearDoor[1] + 3, y0 + 42, f + 1, walnut);
      c.box(rearDoor[0] - 3, y0 + 39, f, rearDoor[1] + 3, y0 + 43, f + 1, walnut);
    }

    // ---- Dining room (ref 10): oval table, carved chairs, rug, china cabinet, gasolier.
    {
      const tx = X(5.2), tz = Z(1.8);
      rugPattern(c, tx - 26, y0, rearIn + 4, tx + 24, partitionA - 4, 11 + level);
      for (let dz = -10; dz <= 10; dz++)
        for (let dx = -15; dx <= 15; dx++) {
          const r = (dx / 15.5) ** 2 + (dz / 10.5) ** 2;
          if (r > 1) continue;
          c.set(tx + dx, y0 + 11, tz + dz, r > 0.86 ? walnut : oak);
          if (r > 0.8 && r <= 1) c.set(tx + dx, y0 + 10, tz + dz, walnut);
        }
      c.box(tx - 1, y0 + 1, tz - 1, tx + 2, y0 + 11, tz + 2, walnut);
      c.box(tx - 2, y0 + 4, tz - 2, tx + 3, y0 + 6, tz + 3, walnut);
      for (const [dx, dz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
        for (let r = 1; r <= 5; r++) c.set(tx + dx * r, y0 + (r > 3 ? 0 : 1), tz + dz * r, walnut);
      }
      const cloth = red;
      sideChair(c, tx - 26, y0, tz - 3, 'east', cloth);
      sideChair(c, tx + 20, y0, tz - 3, 'west', cloth);
      for (const dx of [-11, 4]) {
        sideChair(c, tx + dx, y0, tz - 19, 'south', cloth);
        sideChair(c, tx + dx, y0, tz + 13, 'north', cloth);
      }
      gasolier(c, tx, y0 + 56, tz, 6);
      // China cabinet against the rear wall: panelled cupboards, open shelves of plates, a crown.
      const k0 = X(2.8) + 3, k1 = k0 + 18;
      c.fill(k0, y0, rearIn, k1, y0 + 41, rearIn + 7, (x, h, z) => {
        const v = h - y0, u = x - k0;
        if (v < 15) return z === rearIn + 6 && (u % 9 === 0 || v === 1 || v === 14) ? oak : z === rearIn + 6 && u % 9 === 4 && v === 9 ? brass : walnut;
        if (v === 15) return walnut;
        if (v >= 38) return v === 40 || z < rearIn + 6 ? walnut : 0;
        const post = u === 0 || u === 17 || u === 8 || u === 9;
        if (post || z === rearIn) return walnut;
        if (v === 23 || v === 30) return z < rearIn + 5 ? walnut : 0;
        if (z === rearIn + 1 && (v === 24 || v === 31 || v === 16) && u % 4 !== 0) return 0;
        if (z === rearIn + 1 && v > 15 && v < 37 && (v - 16) % 7 < 5 && (u % 4 === 1 || u % 4 === 2)) return (v - 16) % 7 === 2 ? mint : cream;
        return z === rearIn + 6 ? 0 : 0;
      });
      for (let x = k0; x < k1; x++) for (const [h, d] of [[36, 6], [37, 6]]) c.set(x, y0 + h, rearIn + d, (x - k0) % 9 === 4 ? 0 : walnut);
      painting(c, 'x', X(1.0), X(2.8), y0 + 22, y0 + 37, partitionA - 1, 9);
    }

    // ---- Stair hall: runner and a brass sconce.
    rugPattern(c, hallWallX + 6, y0, stairZ0 + 3, doorX1 - 2, stairZ1 - 3, 23 + level);
    c.box(hallWallX + PER_VOXEL, y0 + 29, Z(6.0), hallWallX + PER_VOXEL + 1, y0 + 33, Z(6.0) + 1, brass);
    c.set(hallWallX + PER_VOXEL + 1, y0 + 31, Z(6.0), light);

    // ---- Parlour (ref 07, 08): settee under the side window, velvet armchair, lamp, rug, drapes.
    {
      const p0 = partitionB + PER_VOXEL;
      rugPattern(c, X(1.4), y0, p0 + 8, X(4.6), frontLine - 4, 31 + level);
      settee(c, westIn, y0, p0 + 4, 28, 'east', coral);
      // Armchair beside the hearth (ref 08), facing into the room.
      {
        const ax = X(5.0), az = p0 + 16;
        c.box(ax, y0, az, ax + 9, y0 + 3, az + 9, walnut);
        c.box(ax, y0 + 3, az, ax + 9, y0 + 6, az + 9, red);
        c.box(ax, y0 + 6, az, ax + 2, y0 + 10, az + 9, red);
        c.box(ax + 7, y0 + 6, az, ax + 9, y0 + 10, az + 9, red);
        c.box(ax, y0 + 6, az, ax + 9, y0 + 17, az + 2, red);
        for (const a of [ax, ax + 8]) c.box(a, y0 + 10, az + 2, a + 1, y0 + 11, az + 9, walnut);
        for (const [a, d] of [[ax, az], [ax + 8, az], [ax, az + 8], [ax + 8, az + 8]]) c.set(a, y0, d, black);
      }
      // Round side table with a shaded brass lamp, and a fern in a brass pot by the front.
      {
        const sxp = westIn + 16, szp = frontLine - 7;
        c.box(sxp - 3, y0 + 9, szp - 3, sxp + 4, y0 + 10, szp + 4, walnut);
        c.box(sxp, y0, szp, sxp + 1, y0 + 9, szp + 1, walnut);
        c.box(sxp - 2, y0, szp - 2, sxp + 3, y0 + 1, szp + 3, walnut);
        tableLamp(c, sxp, y0 + 10, szp);
        const fx = eastIn - 5, fz = frontLine - 6;
        c.box(fx - 2, y0, fz - 2, fx + 3, y0 + 4, fz + 3, brass);
        // A central crown and eight arching fronds, each walked one face-step at a time.
        for (let h = 4; h < 9; h++) c.set(fx, y0 + h, fz, pine);
        const fronds: Array<[number, number]> = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
        fronds.forEach(([dx, dz], k) => {
          let px = fx, pz = fz, ph = 8 - (k % 2);
          for (let r = 1; r <= 4; r++) {
            const nh = ph + (r === 1 ? 1 : r === 2 ? 0 : -1);
            if (dx) c.set((px += dx), y0 + ph, pz, k % 3 ? pine : olive);
            if (dz) c.set(px, y0 + ph, (pz += dz), k % 3 ? pine : olive);
            c.set(px, y0 + nh, pz, r === 4 ? olive : pine);
            ph = nh;
          }
        });
      }
      // Drapes in the corners of the bay opening, on a brass rod.
      for (const [d0, d1] of [[westIn, westIn + 6], [eastIn - 6, eastIn]]) {
        for (let x = d0; x < d1; x++)
          for (let h = 1; h < 50; h++) {
            const fold = (x + Math.floor(h / 7)) % 2 === 0;
            for (const zz of fold ? [frontLine - 4, frontLine - 3, frontLine - 2] : [frontLine - 3, frontLine - 2]) c.set(x, y0 + h, zz, (x + h) % 5 === 0 ? terracotta : coral);
          }
      }
      c.box(westIn, y0 + 50, frontLine - 3, eastIn, y0 + 51, frontLine - 2, brass);
    }

    // ---- Outside: corner boards, belt courses, window casings with hoods, sills and a door surround.
    const outsideSide = (x0: number, x1: number, sideX: number) => {
      // Corner boards at the rear corner and at the front post.
      c.box(x0, y0, rearIn - 6, x1, y0 + 60, rearIn - 2, trim);
      c.box(x0, y0, frontLine - 6, x1, y0 + 60, frontLine, trim);
      if (level > 0) c.box(x0, y0 - 1, rearIn - 2, x1, y0 + 2, frontLine - 6, trim);
      for (const w0 of sideWindows) {
        const w1 = w0 + 24;
        c.box(x0, y0 + 15, w0 - 2, x1, y0 + 45, w0, trim);
        c.box(x0, y0 + 15, w1, x1, y0 + 45, w1 + 2, trim);
        c.box(x0, y0 + 45, w0 - 2, x1, y0 + 48, w1 + 2, trim);
        c.box(sideX, y0 + 48, w0 - 3, sideX + 3 - (sideX === 0 ? 0 : 0), y0 + 50, w1 + 3, trim);
        for (let k = 0; k < 4; k++) c.box(sideX, y0 + 50 + k, w0 + 2 + k * 3, sideX + 3, y0 + 51 + k, w1 - 2 - k * 3, trim);
        c.box(sideX, y0 + 12, w0 - 3, sideX + 3, y0 + 15, w1 + 3, trim);
        for (const br of [w0, w1 - 1]) c.box(x0, y0 + 9, br, x1, y0 + 12, br + 1, trim);
        // Meeting rail and the upper sash bar.
        c.box(x0 + (sideX === 0 ? 1 : 0), y0 + 29, w0, x1 - (sideX === 0 ? 0 : 1), y0 + 31, w1, trim);
        c.box(x0 + (sideX === 0 ? 1 : 0), y0 + 31, w0 + 11, x1 - (sideX === 0 ? 0 : 1), y0 + 45, w0 + 13, trim);
      }
      if (level === floors - 1) {
        // Frieze, brackets and a moulded cornice under the eaves.
        c.box(x0, y0 + 52, rearIn - 2, x1, y0 + 57, frontLine - 6, trim);
        for (let zz = rearIn; zz < frontLine - 8; zz += 12) c.box(sideX, y0 + 54, zz, sideX + 3, y0 + 58, zz + 2, walnut);
        c.box(sideX, y0 + 57, rearIn - 3, sideX + 3, y0 + 60, frontLine - 6, trim);
      }
    };
    outsideSide(1, 3, 0);
    outsideSide(sx - 3, sx - 1, sx - 3);
    {
      // Rear wall: corner boards from the side pass, casings, a door hood or a balconette.
      const z0 = 1, z1 = 3;
      if (level > 0) c.box(X(0), y0 - 1, z0, X(7.6), y0 + 2, z1, trim);
      const [r0, r1] = rearWindow;
      c.box(r0 - 2, y0 + 12, z0, r0, y0 + 45, z1, trim);
      c.box(r1, y0 + 12, z0, r1 + 2, y0 + 45, z1, trim);
      c.box(r0 - 3, y0 + 45, 0, r1 + 3, y0 + 49, z1, trim);
      c.box(r0 - 3, y0 + 9, 0, r1 + 3, y0 + 12, z1, trim);
      c.box(r0, y0 + 28, z0 + 1, r1, y0 + 30, z1, trim);
      const [d0, d1] = rearDoor;
      c.box(d0 - 3, y0, z0, d0, y0 + 42, z1, trim);
      c.box(d1, y0, z0, d1 + 3, y0 + 42, z1, trim);
      if (level === 0) {
        c.box(d0 - 4, y0 + 42, 0, d1 + 4, y0 + 45, z1, trim);
        for (let k = 0; k < 5; k++) c.box(d0 - 2 + k * 2, y0 + 45 + k, 0, d1 + 2 - k * 2, y0 + 46 + k, z1, k === 4 ? walnut : trim);
        for (const br of [d0 - 4, d1 + 2]) c.box(br, y0 + 37, 0, br + 2, y0 + 42, z1, walnut);
      } else {
        c.box(d0 - 3, y0 + 39, z0, d1 + 3, y0 + 42, z1, trim);
        c.box(d0 - 1, y0, 0, d1 + 1, y0 + 1, z1, iron);
        for (let xx = d0 - 1; xx < d1 + 1; xx++) {
          if ((xx - d0) % 2 === 0) for (let h = 1; h < 14; h++) c.set(xx, y0 + h, 0, iron);
          c.set(xx, y0 + 14, 0, iron);
          c.set(xx, y0 + 8, 0, (xx - d0) % 4 === 1 ? brass : iron);
        }
        for (const e of [d0 - 1, d1]) for (let h = 1; h < 15; h++) c.set(e, y0 + h, 1, iron);
      }
      if (level === floors - 1) {
        c.box(X(0) - 2, y0 + 52, 1, X(7.6) + 2, y0 + 57, 3, trim);
        for (let xx = X(0); xx < X(7.6); xx += 12) c.box(xx, y0 + 54, 0, xx + 2, y0 + 58, 3, walnut);
        c.box(X(0) - 3, y0 + 57, 0, X(7.6) + 3, y0 + 60, 3, trim);
      }
    }
  }
  void sz;
}

// ------------------------------------------------------------------------------ Victorian roof

/** Height of the parapet round a Victorian roof deck, survey metres above the roof. */
export const VICTORIAN_PARAPET_M = 1;
/**
 * The stair bulkhead on a Victorian roof, in survey metres east of the lot's west line and south
 * of its rear line: 40 cm walls round the well of the flight from the top storey, a door in the
 * south wall where that flight arrives, and a slab roof.
 */
export const VICTORIAN_BULKHEAD = { west: 0, east: 4.4, north: 3.2, south: 9.8, door: [2.4, 4.0], height: 2.6, doorHeight: 2.2 } as const;
/** The 20 cm core of the chimney stack: x0, x1, z0, z1 from the lot corner, and its top. */
export const VICTORIAN_CHIMNEY_CORE = [5.8, 6.2, 3.8, 4.2] as const;
export const VICTORIAN_CHIMNEY_CORE_TOP_M = 1.8;

/**
 * The roof of a Victorian house as one shared template per plan depth: a moulded coping, drip and
 * panelled inner face on the parapet, a slate-clad back to the false front following the pediment's
 * rake, a cornice, corner boards, door casings, a ceiling and a lamp on the stair bulkhead, and a
 * corbelled brick chimney with a stone cap and two clay flue pots.
 */
export function victorianRoof(b: CityBuilder, lot: VictorianLot & { roof: number }): void {
  const { x, z, east, south, roof, id } = lot;
  const depth = south - 2 - z;
  const placement: FinePlacement = { origin: [x - 0.2, roof, z - 0.2], turns: 0 };
  const volume = fineTemplate(b, `victorian-roof:${depth}`, [cells(east - x + 0.4), cells(3.2), cells(depth + 0.2)], placement, (c) => drawVictorianRoof(c, depth));
  placeFine(b, 'facade', volume, placement, CULL_ROOFTOP_M, id);
}

function drawVictorianRoof(c: FineCarver, depth: number): void {
  const X = (metres: number) => cells(metres + 0.2);
  const Z = X;
  const P = cells(VICTORIAN_PARAPET_M);
  const sideEnd = Z(depth - 0.8);
  const B = VICTORIAN_BULKHEAD;
  const nearBulkhead = (x: number, z: number) => x < X(B.east) + 2 && z >= Z(B.north) - 2 && z < Z(B.south) + 2;
  /** Parapet voxels, in cells: the rear wall and both side walls. */
  const parapet = (x: number, z: number) =>
    x >= X(0) && x < X(7.6) && z >= Z(0) && ((z < Z(0.4)) || (z < sideEnd && (x < X(0.4) || x >= X(7.2))));
  // ---- Parapet: drip band on both faces, flashing, rails and stiles on the deck face, a two-step coping.
  const directions = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
  for (let z = 0; z < c.sz; z++)
    for (let x = 0; x < c.sx; x++) {
      if (parapet(x, z) || nearBulkhead(x, z)) continue;
      for (const [dx, dz] of directions) {
        if (!parapet(x + dx, z + dz)) continue;
        // The deck lies away from the lot's rear and side lines.
        const deck = (dz === -1 && z >= Z(0.4)) || (dx === -1 && x < X(4)) || (dx === 1 && x >= X(4));
        const along = dx === 0 ? x : z;
        for (let y = 0; y < P; y++) {
          let m = 0;
          if (y === P - 2) m = trim;
          else if (deck && y < 2) m = tile;
          else if (deck && (y === 2 || y === P - 5)) m = trim;
          else if (deck && y > 2 && y < P - 5 && along % 15 === 7) m = trim;
          if (m) c.set(x, y, z, m);
        }
        break;
      }
    }
  for (let z = 0; z < c.sz; z++)
    for (let x = 0; x < c.sx; x++) {
      if (nearBulkhead(x, z)) continue;
      let edge = false;
      for (let dz = -1; dz <= 1 && !edge; dz++) for (let dx = -1; dx <= 1; dx++) if (parapet(x + dx, z + dz)) edge = true;
      if (edge) c.set(x, P, z, trim);
      if (parapet(x, z)) c.set(x, P + 1, z, trim);
    }
  // ---- The false front behind the pediment: a finished gable wall on the roof deck side. The
  // 6.67 cm tympanum is cream weatherboard with a moulded trim rake coping, a walnut shadow fillet,
  // a dentil course under the rake and a louvred attic roundel; the cornice returns one cell over
  // the deck as a drip. No bare slate slab and no 20 cm step in sight from the roof.
  const front = Z(depth);
  for (let u = 0; u < 114; u++) {
    const x = X(0) + u;
    const rise = pedimentRiseCells(u);
    for (let z = front - 4; z < front; z++) {
      for (let y = 0; y <= rise; y++) {
        let m = cream;
        if (y >= rise - 1) m = trim;
        else if (y === rise - 2) m = walnut;
        else if (z === front - 4 && y === rise - 4 && u % 3 === 0 && rise >= 10) m = trim;
        else if (z === front - 4 && y % 3 === 0) m = trim;
        c.set(x, y, z, m);
      }
    }
    if (rise >= 3) {
      c.set(x, rise, front - 5, tile);
      c.set(x, rise - 1, front - 5, trim);
      c.set(x, rise - 2, front - 5, trim);
      c.set(x, rise - 3, front - 5, walnut);
    }
  }
  // Louvered attic roundel on the gable face, centred on the 114-cell front.
  const rx = X(0) + 56;
  const ry = 9;
  for (let dy = -5; dy <= 5; dy++)
    for (let dx = -5; dx <= 5; dx++) {
      const r = Math.hypot(dx, dy);
      if (r > 4.8) continue;
      const m = r >= 3.6 ? trim : r > 3.1 ? walnut : (dy & 1) === 0 ? walnut : black;
      c.set(rx + dx, ry + dy, front - 5, m);
    }
  // ---- Stair bulkhead: slate cap and fascia over the slab, a dentilled cornice, corner boards,
  // door casings and a sill, and inside a plaster ceiling with a lamp.
  const bx0 = X(B.west), bx1 = X(B.east), bz0 = Z(B.north), bz1 = Z(B.south);
  const top = cells(B.height);
  c.box(bx0, top + 3, bz0 - 3, bx1 + 3, top + 4, bz1 + 3, tile);
  for (let y = top - 1; y < top + 3; y++) {
    for (let z = bz0 - 4; z < bz1 + 4; z++) c.set(bx1 + 3, y, z, trim);
    for (let x = bx0; x < bx1 + 4; x++) {
      c.set(x, y, bz0 - 4, trim);
      c.set(x, y, bz1 + 3, trim);
    }
  }
  for (let y = top - 4; y < top; y++) {
    const reach = y < top - 3 ? 1 : 2;
    for (let r = 0; r < reach; r++) {
      for (let z = bz0 - reach; z < bz1 + reach; z++) if (y > top - 4 || z % 3 === 0) c.set(bx1 + r, y, z, trim);
      for (let x = bx0; x < bx1 + reach; x++) {
        if (y > top - 4 || x % 3 === 0) {
          c.set(x, y, bz0 - 1 - r, trim);
          c.set(x, y, bz1 + r, trim);
        }
      }
    }
  }
  for (const z of [bz0 - 1, bz1]) for (let y = 0; y < top - 4; y++) for (let k = 0; k < 2; k++) c.set(bx1 - 1 - k, y, z, trim);
  for (const z of [bz0, bz1 - 1]) for (let y = 0; y < top - 4; y++) for (let k = 0; k < 2; k++) c.set(bx1, y, z + (z === bz0 ? k : -k), trim);
  const [door0, door1] = [X(B.door[0]), X(B.door[1])];
  const doorTop = cells(B.doorHeight);
  for (const z of [bz1, bz1 - 7]) {
    for (let y = 0; y < doorTop + 3; y++) for (const x of [door0 - 2, door0 - 1]) c.set(x, y, z, trim);
    for (let x = door0 - 3; x < door1 + (z === bz1 ? 2 : 0); x++) for (let y = doorTop; y < doorTop + 3; y++) c.set(x, y, z, trim);
    if (z === bz1) for (let y = 0; y < doorTop + 3; y++) for (const x of [door1, door1 + 1]) c.set(x, y, z, trim);
  }
  c.box(door0 - 2, 0, bz1, door1 + 2, 1, bz1 + 3, stone);
  c.box(bx0 + 6, top - 1, bz0 + 6, bx1 - 6, top, bz1 - 6, cream);
  const lampX = (bx0 + bx1) >> 1, lampZ = (bz0 + bz1) >> 1;
  for (let y = top - 4; y < top - 1; y++) c.set(lampX, y, lampZ, brass);
  c.box(lampX - 1, top - 6, lampZ - 1, lampX + 2, top - 4, lampZ + 2, light);
  // ---- Chimney.
  const [c0, , d0] = VICTORIAN_CHIMNEY_CORE;
  drawChimneyStack(c, X(c0 - 0.2), Z(d0 - 0.2), cells(VICTORIAN_CHIMNEY_CORE_TOP_M));
}

/**
 * A brick chimney stack round a 40 cm square 20 cm core whose top is `coreTop` cells up: running-bond
 * brick 20 cm thick, three corbelled courses, a stone cap and two clay flue pots, with slate
 * flashing at the roof. (sx0, sz0) is the stack's minimum cell; it is 12 cells square.
 */
function drawChimneyStack(c: FineCarver, sx0: number, sz0: number, coreTop: number): void {
  const sx1 = sx0 + 12, sz1 = sz0 + 12;
  const course = (x: number, y: number, z: number) => {
    const along = x < sx0 || x >= sx1 || x === sx0 || x === sx1 - 1 ? z : x;
    const brickIndex = Math.floor((along + (y % 2) * 2) / 4);
    return (brickIndex + y * 3) % 5 === 0 ? clay : (along + (y % 2) * 2) % 4 === 0 ? terracotta : brick;
  };
  const ring = (y: number, out: number) => {
    for (let z = sz0 - out; z < sz1 + out; z++)
      for (let x = sx0 - out; x < sx1 + out; x++) c.set(x, y, z, course(x, y, z));
  };
  for (let y = 0; y < coreTop - 6; y++) ring(y, 0);
  for (let y = coreTop - 6; y < coreTop - 4; y++) ring(y, 1);
  for (let y = coreTop - 4; y < coreTop - 1; y++) ring(y, 2);
  ring(coreTop - 1, 1);
  c.box(sx0 - 1, coreTop, sz0 - 1, sx1 + 1, coreTop + 2, sz1 + 1, stone);
  for (let z = sz0 - 1; z < sz1 + 1; z++) for (let x = sx0 - 1; x < sx1 + 1; x++) if (x < sx0 || x >= sx1 || z < sz0 || z >= sz1) c.set(x, 0, z, tile);
  const potZ = (sz0 + sz1) >> 1;
  for (const potX of [sx0 + 3, sx1 - 3]) {
    for (let y = coreTop + 2; y < coreTop + 10; y++)
      for (let dz = -2; dz < 2; dz++)
        for (let dx = -2; dx < 2; dx++) {
          const corner = (dx === -2 || dx === 1) && (dz === -2 || dz === 1);
          if (corner && y > coreTop + 3 && y < coreTop + 9) continue;
          const bore = (dx === -1 || dx === 0) && (dz === -1 || dz === 0);
          if (bore && y >= coreTop + 8) {
            if (y === coreTop + 8) c.set(potX + dx, y, potZ + dz, black);
            continue;
          }
          c.set(potX + dx, y, potZ + dz, y === coreTop + 6 || y === coreTop + 2 ? clay : terracotta);
        }
  }
}

interface StairPlan {
  stairX0: number;
  stairX1: number;
  /** Local z of the foot of the first flight, at the hall partition. */
  start: number;
  westIn: number;
  hallWallX: number;
  partitionB: number;
}

/**
 * The 20 cm dog-leg of `CityBuilder.stairs` (reversed) dressed in walnut: nosed treads, risers, a red
 * runner, a smooth plaster soffit under each flight, a wall string, turned balusters and rails on
 * the open sides, and a panelled newel with a lamp at the foot.
 */
function drawVictorianStair(c: FineCarver, y0: number, plan: StairPlan): void {
  const { stairX0, start: S } = plan;
  const flight1 = [stairX0, stairX0 + 24] as const;
  const flight2 = [stairX0 + 27, stairX0 + 51] as const;
  const runner = (x: number, x0: number) => {
    const u = x - x0;
    return u === 6 || u === 17 ? ochre : u > 6 && u < 17 ? red : 0;
  };
  for (let i = 0; i < 10; i++) {
    const T = 3 + 3 * i; // top of flight 1, step i
    const U = 60 - 3 * i; // top of flight 2, step i
    const z0 = S - 6 * i - 6, z1 = S - 6 * i;
    for (let x = flight1[0]; x < flight1[1]; x++) {
      const carpet = runner(x, flight1[0]);
      if (i < 9) for (let z = z0; z <= z1; z++) c.set(x, y0 + T, z, carpet || (z === z1 ? walnut : walnut));
      const below = i === 0 ? 0 : T - 3 + 1;
      for (let h = below; h < T; h++) c.set(x, y0 + h, z1, carpet || oak);
    }
    for (let x = flight2[0]; x < flight2[1]; x++) {
      const carpet = runner(x, flight2[0]);
      if (i > 0) for (let z = z0 - 1; z < z1; z++) c.set(x, y0 + U, z, carpet || walnut);
      const lower = i === 9 ? 30 : U - 3;
      for (let h = lower + 1; h < U; h++) c.set(x, y0 + h, z0 - 1, carpet || oak);
    }
  }
  // Soffits: lines under the lowest corners of each sawtooth, in cells (see the stair plan).
  for (let z = S - 60; z < S; z++) {
    const i = Math.floor((S - 1 - z) / 6);
    const bottom1 = 3 * i - 3;
    const line1 = Math.floor((S - 6 - z) / 2) - 3;
    for (let x = flight1[0]; x < flight1[1]; x++)
      for (let h = Math.max(0, line1 - 1); h < bottom1; h++) c.set(x, y0 + h, z, x === flight1[0] || x === flight1[1] - 1 ? walnut : cream);
    const bottom2 = 54 - 3 * i;
    const line2 = Math.floor((z - (S - 108)) / 2);
    for (let x = flight2[0]; x < flight2[1]; x++)
      for (let h = Math.max(0, line2 - 1); h < bottom2; h++) c.set(x, y0 + h, z, x === flight2[0] || x === flight2[1] - 1 ? walnut : cream);
    // Wall string beside flight 1, open strings on the inner side of both flights.
    const nose1 = 3 + Math.floor((S - z) / 2);
    for (let x = plan.westIn; x < flight1[0]; x++) for (let h = Math.max(0, line1 - 1); h < nose1 + 4; h++) c.set(x, y0 + h, z, walnut);
    for (let h = Math.max(0, line1 - 1); h < nose1 + 1; h++) c.set(flight1[1], y0 + h, z, walnut);
    const nose2 = 60 - Math.floor((S - 6 - z) / 2);
    for (let h = Math.max(0, line2 - 1); h < nose2 + 1; h++) c.set(flight2[0] - 1, y0 + h, z, walnut);
    // Turned balusters, two to a tread, and the rails.
    const onTread = (S - z) % 3 === 1;
    if (onTread) {
      for (let h = nose1 + 1; h < nose1 + 13; h++) c.set(flight1[1] + 1, y0 + h, z, h % 4 === 0 ? oak : walnut);
      for (let h = nose2 + 1; h < nose2 + 14; h++) c.set(flight2[0] - 1, y0 + h, z, h % 4 === 1 ? oak : walnut);
    }
    c.set(flight1[1], y0 + nose1 + 13, z, walnut);
    c.set(flight1[1] + 1, y0 + nose1 + 13, z, walnut);
    c.set(flight1[1] + 1, y0 + nose1 + 14, z, walnut);
    c.set(flight2[0] - 1, y0 + nose2 + 14, z, walnut);
    c.set(flight2[0] - 1, y0 + nose2 + 15, z, walnut);
    // A wall rail on brass brackets along the hall wall.
    c.set(flight2[1] - 1, y0 + nose2 + 13, z, walnut);
    if (z % 9 === 0) c.set(flight2[1] - 1, y0 + nose2 + 12, z, brass);
  }
  // Panelled newel at the foot of flight 1 with a bronze urn lamp (ref 09).
  const nx = flight1[1], nz = S - 5;
  for (let h = 0; h < 24; h++)
    for (let dx = 0; dx < 3; dx++)
      for (let dz = 0; dz < 3; dz++) {
        const panel = dx === 1 && dz === 1;
        c.set(nx + dx, y0 + h, nz + dz, h < 2 || h > 20 || h === 11 ? walnut : panel ? oak : walnut);
      }
  c.box(nx, y0 + 24, nz, nx + 3, y0 + 26, nz + 3, iron);
  c.box(nx + 1, y0 + 26, nz + 1, nx + 2, y0 + 29, nz + 2, brass);
  c.box(nx, y0 + 29, nz, nx + 3, y0 + 32, nz + 3, light);
  // Landing: plaster ceiling underneath and a balustrade on its open hall edge.
  const landing0 = S - 87, landing1 = S - 60;
  for (let z = landing0; z < landing1; z++) for (let x = flight1[0]; x < flight2[1]; x++) c.set(x, y0 + 23, z, cream);
  for (let z = landing0; z < landing1; z++) {
    if (c.world(plan.hallWallX, y0 + 5, z)) continue;
    if (z % 2 === 0) for (let h = 31; h < 44; h++) c.set(flight2[1] - 1, y0 + h, z, h % 4 === 0 ? oak : walnut);
    c.set(flight2[1] - 1, y0 + 44, z, walnut);
  }
}

// -------------------------------------------------------------------------------- paper lanterns

/**
 * A red paper lantern hanging from the cell above `top`: a brass hook and cap, a ribbed body lit from
 * inside, a brass foot and a gold tassel. `radius` 3 is a wall lantern, 4 a street lantern.
 */
function paperLantern(set: (x: number, y: number, z: number, m: number) => void, x: number, top: number, z: number, radius: 3 | 4): void {
  const body = radius === 4 ? 9 : 7;
  for (let h = top - 2; h <= top; h++) set(x, h, z, brass);
  for (let h = top - 2 - body; h < top - 2; h++) {
    const cap = h === top - 3 || h === top - 2 - body;
    const r = cap ? radius - 2 : h === top - 4 || h === top - 1 - body ? radius - 1 : radius;
    for (let dz = -radius; dz <= radius; dz++)
      for (let dx = -radius; dx <= radius; dx++) {
        const q = dx * dx + dz * dz;
        if (q > r * r + 1) continue;
        const shell = q > (r - 1) * (r - 1);
        set(x + dx, h, z + dz, cap ? brass : shell && (dx + dz + 16) % 3 !== 1 ? red : light);
      }
  }
  for (let h = top - 7 - body; h < top - 2 - body; h++) set(x, h, z, h === top - 7 - body ? red : gold);
}

// ---------------------------------------------------------------------------- commercial facades

/** Lot data a commercial facade needs. */
export interface CommercialLot {
  id: number;
  purpose: string;
  x: number;
  z: number;
  east: number;
  south: number;
  base: number;
  floors: number;
}

export const FACE_SIDES: readonly FaceSide[] = ['south', 'north', 'east', 'west'];

/** Window bays of one lot face in metres from the lot corner on the street viewer's left. */
export interface FaceLayout {
  side: FaceSide;
  /** Corner to corner along the face. */
  length: number;
  bays: Array<{ centre: number; half: number }>;
  /** Bay holding the street door at ground level. */
  entry: number;
}

const snapMetres = (metres: number) => Math.round(metres * 5) / 5;
/** South end of a commercial lot's stair landing, metres from its north line. */
const STAIR_END_M = 7.6;

/**
 * Bays of a face, laid out in the face's own frame so the shell behind it and a template shared by
 * the opposite face (turned half a turn) agree cell for cell.
 */
export function faceLayout(lot: CommercialLot, side: FaceSide): FaceLayout {
  const length = side === 'north' || side === 'south' ? lot.east - lot.x : lot.south - lot.z;
  const count = Math.max(2, Math.floor(length / 3));
  const bays = Array.from({ length: count }, (_, i) => ({
    centre: snapMetres(((i + 0.5) * length) / count),
    half: snapMetres(length / count / 2 - 0.6),
  }));
  let entry = Math.floor(count / 2);
  // A deep lot's stair climbs along its west wall from 1.8 m to 7.6 m: the west door opens past it.
  // Without a fire escape over the east alley, the east door takes the same bay counted from its own
  // corner, so the two side faces stay one template turned half a turn.
  const fireEscape = lot.purpose === 'shop' && lot.floors > 1;
  const turned = side === 'west' || (side === 'east' && !fireEscape);
  if (turned && lot.south - lot.z >= 10 && bays[entry].centre - 1.2 < STAIR_END_M) {
    const clear = bays.findIndex(({ centre }) => centre - 1.2 >= STAIR_END_M);
    entry = clear >= 0 ? clear : count - 1;
  }
  return { side, length, bays, entry };
}

/** Survey coordinate along the face axis of face-frame distance `u`. */
export function alongFace(lot: CommercialLot, side: FaceSide, u: number): number {
  switch (side) {
    case 'south':
      return lot.x + u;
    case 'north':
      return lot.east - u;
    case 'east':
      return lot.south - u;
    default:
      return lot.z + u;
  }
}

/** Survey box between face-frame distances `u0..u1`, heights `y0..y1` and outward offsets `o0..o1`. */
export function faceBox(lot: CommercialLot, side: FaceSide, u0: number, y0: number, u1: number, y1: number, o0: number, o1: number) {
  const a = alongFace(lot, side, u0), c = alongFace(lot, side, u1);
  const lo = Math.min(a, c), hi = Math.max(a, c);
  switch (side) {
    case 'south':
      return [lo, y0, lot.south + o0, hi, y1, lot.south + o1] as const;
    case 'north':
      return [lo, y0, lot.z - o1, hi, y1, lot.z - o0] as const;
    case 'east':
      return [lot.east + o0, y0, lo, lot.east + o1, y1, hi] as const;
    default:
      return [lot.x - o1, y0, lo, lot.x - o0, y1, hi] as const;
  }
}

type FacadeStyle = 'edwardian' | 'gallery' | 'chinatown';

// ------------------------------------------------------------------------------------ lettering

/**
 * A 5 by 7 sign alphabet, one cell a pixel: seven rows of five bits each, top row first, the most
 * significant bit on the left. Every glyph is a standard dot-matrix capital.
 */
export const SIGN_FONT: Readonly<Record<string, readonly number[]>> = {
  A: [0b01110, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
  B: [0b11110, 0b10001, 0b10001, 0b11110, 0b10001, 0b10001, 0b11110],
  C: [0b01110, 0b10001, 0b10000, 0b10000, 0b10000, 0b10001, 0b01110],
  D: [0b11110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b11110],
  E: [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b11111],
  F: [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b10000],
  G: [0b01110, 0b10001, 0b10000, 0b10111, 0b10001, 0b10001, 0b01111],
  H: [0b10001, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
  I: [0b01110, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
  K: [0b10001, 0b10010, 0b10100, 0b11000, 0b10100, 0b10010, 0b10001],
  L: [0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b11111],
  M: [0b10001, 0b11011, 0b10101, 0b10101, 0b10001, 0b10001, 0b10001],
  N: [0b10001, 0b11001, 0b10101, 0b10011, 0b10001, 0b10001, 0b10001],
  O: [0b01110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
  P: [0b11110, 0b10001, 0b10001, 0b11110, 0b10000, 0b10000, 0b10000],
  R: [0b11110, 0b10001, 0b10001, 0b11110, 0b10100, 0b10010, 0b10001],
  S: [0b01111, 0b10000, 0b10000, 0b01110, 0b00001, 0b00001, 0b11110],
  T: [0b11111, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100],
  U: [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
  W: [0b10001, 0b10001, 0b10001, 0b10101, 0b10101, 0b10101, 0b01010],
  Y: [0b10001, 0b10001, 0b01010, 0b00100, 0b00100, 0b00100, 0b00100],
  ' ': [0, 0, 0, 0, 0, 0, 0],
};
/** Glyph pitch: five columns and a one-cell space. */
export const SIGN_PITCH = 6;
export const SIGN_ROWS = 7;

/** Width of `text` in cells, without the trailing space. */
export const signWidth = (text: string): number => text.length * SIGN_PITCH - 1;

/**
 * Calls `put(column, row)` for every lit pixel of `text`; column 0 is the left edge of the first
 * glyph and row 0 the bottom row. Throws on a character the alphabet lacks, so no sign can fall
 * back to an unreadable shape.
 */
export function eachSignPixel(text: string, put: (column: number, row: number) => void): void {
  [...text].forEach((character, index) => {
    const glyph = SIGN_FONT[character];
    if (!glyph) throw new Error(`sign alphabet lacks ${JSON.stringify(character)} in ${JSON.stringify(text)}`);
    glyph.forEach((bits, line) => {
      for (let column = 0; column < 5; column++) if (bits & (0b10000 >> column)) put(index * SIGN_PITCH + column, SIGN_ROWS - 1 - line);
    });
  });
}

/** What a Chinatown shop sells, by `id % 4`: its signboard, its blade sign and its interior. */
export const CHINATOWN_TRADES = [
  { board: 'TEA HOUSE', blade: 'TEA', trade: 'tea' },
  { board: 'MARKET', blade: 'FRUIT', trade: 'market' },
  { board: 'BAKERY', blade: 'CAKES', trade: 'bakery' },
  { board: 'DELI', blade: 'DELI', trade: 'deli' },
] as const;
export type ShopTrade = (typeof CHINATOWN_TRADES)[number]['trade'] | 'cafe' | 'roastery' | 'gallery';

/** The name lettered on a commercial lot's street faces. */
export function shopName(lot: { id: number; purpose: string }): string {
  if (lot.purpose === 'shop') return CHINATOWN_TRADES[lot.id % 4].board;
  if (lot.purpose === 'gallery') return 'GALLERY';
  return ['BAKERY', 'CAFE', 'ROASTERY'][lot.id % 3];
}

/** The trade that furnishes a commercial lot's ground floor. */
export function shopTrade(lot: { id: number; purpose: string }): ShopTrade {
  if (lot.purpose === 'shop') return CHINATOWN_TRADES[lot.id % 4].trade;
  if (lot.purpose === 'gallery') return 'gallery';
  return (['bakery', 'cafe', 'roastery'] as const)[lot.id % 3];
}

interface FaceDesign {
  style: FacadeStyle;
  /** Face length in cells, corner to corner. */
  length: number;
  floors: number;
  /** Bays in cells: centre and half width. */
  bays: Array<[number, number]>;
  entry: number;
  /** A glazed shopfront at street level. */
  shop: boolean;
  /** A street face (north or south) that carries awnings, balconies and blade signs. */
  street: boolean;
  wall: number;
  seed: number;
  /** Lettered on a street face's signboard; side faces carry ornament instead. */
  name: string;
}

/** Outward reach, in cells, of the deepest band that wraps a corner, per style. */
const CORNER_REACH: Record<FacadeStyle, number> = { edwardian: 6, gallery: 6, chinatown: 10 };
/** Outward reach of a street slab (awnings, balconies, blade signs) and of a side slab. */
const STREET_REACH: Record<FacadeStyle, number> = { edwardian: 13, gallery: 7, chinatown: 10 };
// Chinatown's alley faces stay shallow: rays cross the empty part of a fine volume's box cell by
// cell, and in a 4.4 m alley a deep box would hold most of the alley's air.
const SIDE_REACH: Record<FacadeStyle, number> = { edwardian: 7, gallery: 7, chinatown: 4 };
/** Rise above the roof line: parapet and coping. */
const PARAPET_CELLS = 14;

/**
 * Dresses one face of a commercial lot whose outer 20 cm wall layer the lot builder left empty.
 * Edwardian brick (refs: the brick terraces of the Bell Exchange key frame): rubbed-brick piers, stone
 * belt courses and quoins, double-hung sashes with divided upper lights, stone sills on corbels,
 * flat arches with keystones and segmental arches on the top floor, a bracketed and dentilled
 * cornice under a panelled parapet, and a timber shopfront with bulkheads, transom lights, a
 * lettered fascia and a striped awning. Chinatown (Grant Avenue): stucco with vermilion columns on
 * stone plinths, gold-lettered signboards, a jade-tiled pent eave on stepped brackets with upturned
 * ends, lattice transoms, wrought-iron balconies with hanging lanterns, a blade sign and a tiled
 * cornice.
 */
export function commercialFacades(b: CityBuilder, lot: CommercialLot, wall: number): void {
  const style: FacadeStyle = lot.purpose === 'shop' ? 'chinatown' : lot.purpose === 'gallery' ? 'gallery' : 'edwardian';
  const roof = lot.base + 4 * lot.floors;
  for (const side of FACE_SIDES) {
    const layout = faceLayout(lot, side);
    const street = side === 'north' || side === 'south';
    const extension = street ? CORNER_REACH[style] : 0;
    const depth = 3 + (street ? STREET_REACH : SIDE_REACH)[style];
    const design: FaceDesign = {
      style,
      length: cells(layout.length),
      floors: lot.floors,
      bays: layout.bays.map(({ centre, half }) => [cells(centre), cells(half)]),
      entry: layout.entry,
      shop: lot.purpose !== 'gallery',
      street,
      wall,
      seed: style === 'chinatown' ? lot.id : 0,
      name: street ? shopName(lot) : '',
    };
    // Along the face a street slab reaches past both corners to carry the mitred bands; a side slab
    // fits between the street slabs' corner columns.
    const start = street ? -extension * FINE_CELL_M : 0.2;
    const span = street ? design.length + 2 * extension : design.length - 2 * PER_VOXEL;
    const height = cells(roof - lot.base) + PARAPET_CELLS + (style === 'chinatown' ? 1 : 0);
    const minimum = Math.min(alongFace(lot, side, start), alongFace(lot, side, start + span * FINE_CELL_M));
    const edge = side === 'south' ? lot.south : side === 'north' ? lot.z : side === 'east' ? lot.east : lot.x;
    const placement = facePlacement(side, edge, minimum, lot.base, depth);
    const key = `face:${style}:${design.length}:${lot.floors}:${street}:${design.wall}:${design.seed % 4}:${span}:${design.name}:${design.entry}`;
    const volume = fineTemplate(b, key, [span, height, depth], placement, (c) => drawCommercialFace(c, design, street ? extension : -PER_VOXEL));
    // Chinatown's dense blocks drop their faces sooner, alley faces soonest, to keep the district
    // within the renderer's table of fine volumes.
    const cull = style !== 'chinatown' ? CULL_FACADE_M : street ? CULL_CHINATOWN_STREET_M : CULL_ALLEY_FACE_M;
    placeFine(b, 'facade', volume, placement, cull, lot.id);
  }
  if (style === 'chinatown' && lot.floors > 1) fireEscape(b, lot);
  commercialPlinth(b, lot, style === 'chinatown' ? CULL_CHINATOWN_STREET_M : CULL_FACADE_M);
}

/**
 * Where a street falls away below the ground floor, a rusticated granite plinth over the coarse
 * footing and floor joists, round all four faces: 6-cell courses with recessed bed joints, staggered
 * head joints and a weathered cap course under the facade. Door bays keep their stone steps and
 * landings. One volume per lot, so a lot costs one entity row.
 */
function commercialPlinth(b: CityBuilder, lot: CommercialLot, cull: number): void {
  const ground = Math.floor(5 * Math.min(street(lot.x), street(lot.east))) / 5;
  if (lot.base - ground < 0.2) return;
  // Three cells of margin round the footprint: two for the ashlar, one more for the cap.
  const M = 3;
  const sx = cells(lot.east - lot.x) + 2 * M, sy = cells(lot.base - ground), sz = cells(lot.south - lot.z) + 2 * M;
  const placement: FinePlacement = { origin: [lot.x - M * FINE_CELL_M, ground, lot.z - M * FINE_CELL_M], turns: 0 };
  // Door bays, as survey spans along each face, kept clear for their steps and landings.
  const doors = new Map<FaceSide, [number, number]>();
  for (const side of FACE_SIDES) {
    const layout = faceLayout(lot, side);
    const centre = layout.bays[layout.entry].centre;
    const a = alongFace(lot, side, centre - 2), c = alongFace(lot, side, centre + 2);
    doors.set(side, [Math.min(a, c), Math.max(a, c)]);
  }
  const volume = fineTemplate(b, `plinth:${lot.id}`, [sx, sy, sz], placement, (c) => {
    for (let z = 0; z < sz; z++)
      for (let x = 0; x < sx; x++) {
        const dx = x < M ? M - 1 - x : x >= sx - M ? x - (sx - M) : -1;
        const dz = z < M ? M - 1 - z : z >= sz - M ? z - (sz - M) : -1;
        if (dx < 0 && dz < 0) continue;
        const depth = Math.max(dx, dz);
        const street = dz >= dx;
        const side: FaceSide = street ? (z < M ? 'north' : 'south') : x < M ? 'west' : 'east';
        const along = street ? x : z;
        const metres = street ? lot.x + (x - M + 0.5) * FINE_CELL_M : lot.z + (z - M + 0.5) * FINE_CELL_M;
        const [lo, hi] = doors.get(side)!;
        if (metres > lo && metres < hi) continue;
        for (let y = sy - 1; y >= 0; y--) {
          if (c.probe(x, y, z)) break;
          const fromTop = sy - 1 - y;
          if (fromTop === 0) {
            c.set(x, y, z, trim);
            continue;
          }
          // Ashlar two cells proud, its bed and head joints recessed to the inner cell.
          const course = Math.floor((fromTop - 1) / 6);
          const joint = (fromTop - 1) % 6 === 5 || (along + course * 6) % 12 === 0;
          if (depth === 0 || (depth === 1 && !joint)) c.set(x, y, z, stone);
        }
      }
  });
  placeFine(b, 'facade', volume, placement, cull, lot.id);
}

/**
 * One face. `offset` is the cell index of the face corner in the slab: a street slab starts
 * `offset` cells before it, a side slab 3 cells after it (offset -3).
 */
function drawCommercialFace(c: FineCarver, d: FaceDesign, offset: number): void {
  const L = d.length;
  const top = 60 * d.floors;
  const lx = (u: number) => u + offset;
  /** Face box: along `u0..u1`, height `h0..h1`, outward `o0..o1` (o = -3..-1 is the wall layer). */
  const F = (u0: number, h0: number, o0: number, u1: number, h1: number, o1: number, m: number) => c.box(lx(u0), h0, o0 + 3, lx(u1), h1, o1 + 3, m);
  const at = (u: number, h: number, o: number, m: number) => c.set(lx(u), h, o + 3, m);
  const behind = (u: number, h: number) => c.probe(lx(u), h, -2);
  const corners = offset > 0;
  /**
   * A horizontal band `depth` cells proud of the wall, mitred round both corners of a street slab.
   * `material(u, h, k)` may vary it; k is the outward distance of the cell.
   */
  const band = (h0: number, h1: number, depth: number, material: (u: number, h: number, k: number) => number) => {
    for (let h = h0; h < h1; h++)
      for (let o = -3; o < depth; o++) {
        for (let u = 0; u < L; u++) {
          const m = material(u, h, o);
          if (m) at(u, h, o, m);
        }
        if (!corners) continue;
        for (let k = 0; k < Math.min(depth, offset); k++) {
          // Left corner: cell u = -1 - k is k cells beyond the side wall, and a cell beyond both
          // walls takes the larger distance (a mitre). The right corner mirrors it.
          const m = material(-1, h, Math.max(k, o));
          if (!m) continue;
          at(-1 - k, h, o, m);
          at(L + k, h, o, m);
        }
      }
  };
  const brickWall = d.wall === brick || d.wall === clay;
  const accentStone = d.style === 'chinatown' ? cream : stone;

  // ---- The wall layer, its openings read from the 20 cm shell behind it.
  F(0, 0, -3, L, top + 12, 0, d.wall);
  for (let u = 0; u < L; u++)
    for (let h = 0; h < top; h++) {
      const m = behind(u, h);
      if (!m) F(u, h, -3, u + 1, h + 1, 0, 0);
      else if (m === glass || m === warm) F(u, h, -3, u + 1, h + 1, 0, 0);
    }
  // Rubbed-brick piers and rustication: shallow recesses that read at a distance.
  if (d.style === 'gallery') {
    // A rusticated stone ground storey.
    for (let u = 0; u < L; u++) for (let h = 0; h < 58; h++) if (c.get(lx(u), h, 2)) F(u, h, -3, u + 1, h + 1, 0, h % 6 === 0 ? 0 : stone);
    for (let u = 0; u < L; u++) for (let h = 0; h < 58; h += 6) if (c.get(lx(u), h, 1)) at(u, h, -2, stone);
  }

  const sides = d.bays.map(([centre, half]) => [centre - half, centre + half] as const);
  // Bay boundaries: the corners and the piers between bays.
  const piers = [0, ...sides.slice(1).map(([left], i) => (sides[i][1] + left) >> 1), L];

  for (let level = 0; level < d.floors; level++) {
    const h0 = 60 * level;
    const ground = level === 0;
    d.bays.forEach(([centre, half], i) => {
      const [left, right] = sides[i];
      if (ground && i === d.entry) {
        drawEntry(centre, h0);
        return;
      }
      if (ground && d.shop) drawShopfront(left, right, centre, i);
      else drawWindow(left, right, centre, h0, level === d.floors - 1, i + level);
    });
    if (level > 0) {
      // Belt course at the floor line with a drip.
      if (d.style === 'chinatown') continue;
      band(h0 - 2, h0 + 2, 1, () => accentStone);
      band(h0 + 1, h0 + 2, 2, (_u, _h, k) => (k <= 1 ? accentStone : 0));
    }
  }
  if (d.style !== 'chinatown') {
    // Base course under a non-shop ground floor; under a shopfront the bulkheads carry it.
    if (!d.shop) band(0, 6, 1, (u, h) => (behind(Math.max(0, Math.min(L - 1, u)), h) ? stone : 0));
    drawEdwardianCornice();
    if (brickWall) drawQuoins();
  } else drawChinatown();

  function drawWindow(left: number, right: number, centre: number, h0: number, topFloor: boolean, n: number) {
    const s = h0 + 15, t = h0 + 45;
    const width = right - left;
    const arched = d.style === 'gallery' || topFloor;
    const rise = arched ? Math.max(3, Math.round(width / 6)) : 0;
    const head = (u: number) => t + (arched ? Math.round(rise * (1 - ((u + 0.5 - centre) / (width / 2)) ** 2)) : 0);
    const pane = n % 3 === 0 && d.seed % 2 === 0 ? warm : glass;
    const frame = d.style === 'chinatown' ? red : trim;
    for (let u = left; u < right; u++) {
      const hu = head(u);
      // Clear the opening up to the arch and glaze it against the coarse glass behind.
      F(u, s, -3, u + 1, hu, 0, 0);
      F(u, s, -3, u + 1, hu, -2, pane);
      for (let h = s; h < hu; h++) {
        const edge = u < left + 2 || u >= right - 2 || h < s + 2 || h >= hu - 2;
        const middle = (s + t) >> 1;
        const meeting = h === middle || h === middle - 1;
        const pair = width >= 27 && Math.abs(u + 0.5 - centre) < 1.6;
        // Divided upper lights: three to a sash.
        const lights = width >= 27 ? 6 : 3;
        const thirds = h > middle && Math.floor(((u - left) * lights) / width) !== Math.floor(((u + 1 - left) * lights) / width);
        const lattice = d.style === 'chinatown' && h >= t - 9 && h < hu - 2 && ((u + h) % 4 === 0 || (u - h + 400) % 4 === 0 || (u + h) % 4 === 1);
        if (edge || meeting || pair || thirds || lattice) at(u, h, -2, lattice && !edge && !pair ? (((u + h) >> 2) % 3 === 0 ? brass : red) : frame);
        if (pair) at(u, h, -1, frame);
      }
    }
    if (d.style === 'chinatown') {
      // Stucco surround one cell proud.
      for (let u = left - 2; u < right + 2; u++)
        for (let h = s - 2; h < head(Math.max(left, Math.min(right - 1, u))) + 2; h++) {
          const inside = u >= left && u < right && h >= s && h < head(u);
          if (!inside) at(u, h, 0, trim);
        }
      F(left - 3, s - 3, -3, right + 3, s - 1, 1, stone);
      return;
    }
    // Stone sill on two corbels.
    F(left - 2, s - 3, -3, right + 2, s, 1, stone);
    F(left - 2, s - 1, 1, right + 2, s, 2, 0);
    F(left - 2, s - 6, -3, left, s - 3, 0, stone);
    F(right, s - 6, -3, right + 2, s - 3, 0, stone);
    if (arched) {
      // Segmental arch of brick on edge, with a stone keystone.
      for (let u = left - 3; u < right + 3; u++) {
        const hu = head(Math.max(left, Math.min(right - 1, u)));
        const ring = u < left || u >= right ? t : hu;
        for (let h = ring; h < hu + 4; h++) at(u, h, -1, brickWall ? clay : stone);
        for (let h = ring; h < hu + 4; h++) at(u, h, 0, (u - left) % 5 === 0 ? 0 : brickWall ? clay : stone);
      }
      F(centre - 2, head(centre) - 1, -3, centre + 2, head(centre) + 6, 2, stone);
    } else {
      // Flat arch: a stone lintel with joints and a raised keystone.
      for (let u = left - 3; u < right + 3; u++) for (let h = t; h < t + 5; h++) at(u, h, 0, (u - centre) % 4 === 0 ? 0 : stone);
      F(left - 3, t, -3, right + 3, t + 5, 0, stone);
      F(centre - 2, t - 1, -3, centre + 2, t + 7, 2, stone);
    }
  }

  function drawShopfront(left: number, right: number, centre: number, i: number) {
    const chinatown = d.style === 'chinatown';
    const frame = chinatown ? red : walnut;
    const panel = chinatown ? brass : oak;
    // Bulkhead with a raised panel, display glass with a sash bar, a transom bar and prism lights.
    F(left, 0, -3, right, 9, -1, frame);
    F(left, 0, -1, right, 9, 0, 0);
    for (let u = left + 2; u < right - 2; u++) for (let h = 2; h < 7; h++) if (u === left + 2 || u === right - 3 || h === 2 || h === 6) at(u, h, -1, panel);
    F(left, 9, -3, right, 10, 0, trim);
    F(left, 10, -3, right, 36, -2, (i + d.seed) % 4 === 1 ? warm : glass);
    for (let u = left; u < right; u++)
      for (let h = 10; h < 36; h++) if (u < left + 2 || u >= right - 2 || (right - left >= 24 && Math.abs(u + 0.5 - centre) < 1)) at(u, h, -2, frame);
    F(left, 36, -3, right, 38, -1, frame);
    F(left, 38, -3, right, 45, -2, glass);
    for (let u = left; u < right; u++)
      for (let h = 38; h < 45; h++) {
        const bar = (u - left) % 5 === 0 || u === right - 1 || h === 44;
        const fret = chinatown && ((u + h) % 3 === 0);
        if (bar || fret) at(u, h, -2, chinatown && fret && !bar ? brass : frame);
      }
    if (!chinatown && d.street) awning(left, right);
  }

  function drawEntry(centre: number, h0: number) {
    const frame = d.style === 'chinatown' ? red : walnut;
    // Panelled jamb linings in the reveal, a casing, a glazed transom and a hood.
    const left = centre - 18, right = centre + 18;
    for (let h = h0; h < h0 + 42; h++)
      for (const u of [left, right - 1]) for (let o = -3; o < 0; o++) if (!behind(u, h) && !c.world(lx(u), h, o + 3)) at(u, h, o, frame);
    F(left - 3, h0, -3, left, h0 + 46, 1, frame);
    F(right, h0, -3, right + 3, h0 + 46, 1, frame);
    F(left - 3, h0 + 42, -3, right + 3, h0 + 46, 1, frame);
    F(left, h0 + 42, -3, right, h0 + 45, -2, glass);
    for (let u = left; u < right; u += 6) F(u, h0 + 42, -2, u + 1, h0 + 45, -1, frame);
    F(left - 4, h0 + 46, -3, right + 4, h0 + 48, 2, d.style === 'chinatown' ? brass : stone);
    if (d.style === 'gallery' && d.name) {
      // A carved stone name panel over the hood, framed in brass, the letters in bronze relief.
      const width = signWidth(d.name);
      const p0 = centre - (width >> 1) - 3, p1 = p0 + width + 6;
      F(p0, h0 + 48, -3, p1, h0 + 57, 1, stone);
      for (let u = p0; u < p1; u++) for (const h of [h0 + 48, h0 + 56]) at(u, h, 1, brass);
      for (let h = h0 + 48; h < h0 + 57; h++) for (const u of [p0, p1 - 1]) at(u, h, 1, brass);
      eachSignPixel(d.name, (column, row) => at(p0 + 3 + column, h0 + 49 + row, 1, iron));
    }
  }

  function awning(left: number, right: number) {
    // Striped canvas on iron arms, sloping from under the fascia, with a scalloped valance.
    const reach = 11;
    const slope = (k: number) => 46 - Math.round(k * 0.6);
    for (let u = left - 2; u < right + 2; u++) {
      const stripe = Math.floor((u - left + 2) / 4) % 2 === 0 ? red : cream;
      for (let k = 0; k <= reach; k++) {
        const h = slope(k);
        F(u, h, k, u + 1, h + 2, k + 1, stripe);
      }
      const h = slope(reach);
      F(u, h - (u % 4 < 2 ? 5 : 4), reach, u + 1, h, reach + 1, stripe);
      // Closed ends: each end column carries a canvas cheek down to the valance line, so the
      // awning reads as one finished hood over its bay from any angle along the street.
      if (u === left - 2 || u === right + 1)
        for (let k = 0; k < reach; k++) F(u, Math.max(36, slope(reach) - 4), k, u + 1, slope(k), k + 1, stripe);
    }
    for (const u of [left - 1, right]) {
      let last = 36;
      for (let k = 0; k <= reach - 1; k++) {
        const h = 36 + Math.round(k * 0.4);
        F(u, Math.min(last, h), k, u + 1, Math.max(last, h) + 1, k + 1, iron);
        last = h;
      }
    }
  }

  function drawEdwardianCornice() {
    // Fascia of the shopfront: a lettered board across the face under a moulded cap.
    if (d.shop) {
      // Timber pilasters with moulded bases and capitals between the shop bays.
      for (const p of piers) {
        F(Math.max(0, p - 3), 0, -3, Math.min(L, p + 3), 46, 1, walnut);
        F(Math.max(0, p - 4), 0, -3, Math.min(L, p + 4), 4, 2, walnut);
        F(Math.max(0, p - 4), 42, -3, Math.min(L, p + 4), 46, 2, trim);
      }
      band(46, 56, 1, () => walnut);
      band(56, 58, 2, () => trim);
      signboard(46, 56, 1, brass, walnut);
    }
    // Frieze, dentils, bed mould, corona and cymatium; modillions under the corona.
    band(top - 4, top - 2, 1, (u, _h, k) => (k < 0 || (u >= 0 ? u % 3 : k % 3) < 2 ? trim : 0));
    band(top - 2, top - 1, 2, () => trim);
    band(top - 1, top, 3, () => stone);
    band(top, top + 1, 4, () => stone);
    band(top + 1, top + 2, 5, () => trim);
    band(top + 2, top + 4, 6, () => trim);
    band(top + 4, top + 5, 5, () => stone);
    for (let u = 4; u < L - 4; u += 9) F(u, top - 4, -3, u + 2, top + 1, 4, trim);
    // Parapet panels over the bays and a stone coping.
    for (const [left, right] of sides) F(left, top + 7, -1, right, top + 10, 0, 0);
    band(top + 12, top + PARAPET_CELLS, 1, () => stone);
  }

  function drawQuoins() {
    // Alternating long and short stones at both corners, wrapping onto the side face.
    for (let h = 0; h < top; h += 6) {
      const long = (h / 6) % 2 === 0 ? 9 : 6;
      if (d.shop && h < 46) continue;
      F(0, h, -3, long, h + 5, 0, stone);
      F(L - long, h, -3, L, h + 5, 0, stone);
      if (corners)
        for (let o = -3; o < 1; o++) {
          F(-1, h, o, 0, h + 5, o + 1, stone);
          F(L, h, o, L + 1, h + 5, o + 1, stone);
        }
    }
  }

  /**
   * The board between `h0` and `h1`: on a street face the shop's name in relief, one cell proud and
   * centred on the face, with a brass rosette over each pier clear of the name; on a side face a
   * rosette over every pier and a raised panel moulding between them.
   */
  function signboard(h0: number, h1: number, o: number, m: number, panel: number) {
    const middle = (h0 + h1) >> 1;
    const width = d.name ? signWidth(d.name) : 0;
    const left = (L - width) >> 1;
    if (d.name) eachSignPixel(d.name, (column, row) => at(left + column, middle - 3 + row, o, m));
    const rosette = (u: number) => {
      for (const [du, dh] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) at(u + du, middle + dh, o, m);
      at(u, middle, o + 1, m);
    };
    for (const p of piers) {
      const u = Math.max(3, Math.min(L - 4, p));
      if (!d.name || u < left - 4 || u > left + width + 3) rosette(u);
    }
    if (d.name) return;
    for (let i = 0; i + 1 < piers.length; i++) {
      const u0 = Math.max(3, piers[i]) + 4, u1 = Math.min(L - 4, piers[i + 1]) - 4;
      if (u1 - u0 < 4) continue;
      for (let u = u0; u <= u1; u++) for (const h of [h0 + 2, h1 - 3]) at(u, h, o, panel === m ? trim : panel === walnut ? oak : m);
      for (let h = h0 + 2; h <= h1 - 3; h++) for (const u of [u0, u1]) at(u, h, o, panel === walnut ? oak : m);
    }
  }

  function drawChinatown() {
    // Vermilion columns on stone plinths at the corners and between the street-level bays.
    for (const p of piers) {
      const u0 = Math.max(0, p - 3), u1 = Math.min(L, p + 3);
      F(u0, 0, -3, u1, 52, 1, red);
      F(Math.max(0, p - 4), 0, -3, Math.min(L, p + 4), 5, 2, stone);
      F(u0, 40, -3, u1, 42, 2, brass);
      // Stepped dougong brackets carrying the eave; over the shop name the brass step under them
      // is left out so it cannot cap a letter.
      const nameWidth = d.name ? signWidth(d.name) : 0, nameLeft = (L - nameWidth) >> 1;
      const overName = d.name !== '' && u1 > nameLeft - 1 && u0 < nameLeft + nameWidth + 1;
      // Over the name the brackets reach less far, so from the pavement they do not hide it.
      if (!overName) F(u0, 52, -3, u1, 55, 2, brass);
      F(u0 - 1, 55, -3, u1 + 1, 58, overName ? 2 : d.street ? 4 : 3, red);
      F(u0 - 2, 58, -3, u1 + 2, 60, overName ? 3 : d.street ? 6 : 4, mint);
    }
    // Signboard: red with a brass border and gold characters.
    band(45, 56, 1, (_u, h, k) => (h === 45 || h === 55 ? brass : k === 0 || k < 0 ? red : 0));
    signboard(45, 56, 1, gold, red);
    const eave = (base: number, reach: number) => {
      // Jade tile pent roof: pans, raised cover ribs every fourth cell and upturned ends.
      band(base - 2, base + 14, reach, (u, h, k) => {
        // The upturned ends rise with the distance out, at most a cell per cell, so the tiles stay joined.
        const end = u < 0 ? 0 : Math.min(u, L - 1 - u);
        const lift = Math.round(Math.max(0, 1 - end / 14) ** 2 * 5 * Math.max(0, k) / reach);
        const crest = base + 7 - Math.floor(Math.max(0, k) * 0.65) + lift;
        if (k < 0) return h < base + 8 && h >= base ? red : 0;
        const rib = (u < 0 ? k : u) % 4 === 0;
        if (h > crest + (rib ? 1 : 0) || h < crest - 2) return 0;
        if (k === reach - 1 && h === crest - 2) return brass;
        return h === crest - 2 ? red : rib && h > crest - 1 ? mint : (u < 0 ? k : u) % 4 === 2 && h === crest - 1 ? tile : mint;
      });
    };
    if (d.floors > 1 && d.street) eave(56, 10);
    for (let level = 1; level < d.floors; level++) {
      const h0 = 60 * level;
      if (!d.street) continue;
      d.bays.forEach(([centre], i) => {
        const [left, right] = sides[i];
        balcony(left - 2, right + 2, centre, h0, i);
      });
    }
    // Blade sign on the left end of a street face, across the upper floors: the trade lettered
    // down it, each face reading correctly from its own side of the street.
    if (d.street && d.floors > 1) {
      const u0 = 3;
      const lo = 66, hi = 60 * d.floors - 8;
      for (let h = lo; h < hi; h++)
        for (let k = 1; k < 10; k++) {
          const border = h === lo || h === hi - 1 || k === 1 || k === 9;
          F(u0, h, k - 1, u0 + 2, h + 1, k, border ? brass : red);
        }
      const word = CHINATOWN_TRADES[d.seed % 4].blade;
      const pitch = SIGN_ROWS + 2;
      const letters = Math.min(word.length, Math.floor((hi - lo - 4) / pitch));
      const first = Math.round((lo + hi + letters * pitch - 2) / 2) - (SIGN_ROWS - 1);
      for (let n = 0; n < letters; n++)
        eachSignPixel(word[n], (column, row) => {
          const h = first - n * pitch + row;
          // Seen from the -u side the line reads outward (k rising); from the +u side, inward.
          at(u0, h, 2 + column, gold);
          at(u0 + 1, h, 6 - column, gold);
        });
      for (const h of [lo - 1, hi]) F(u0, h, -3, u0 + 2, h + 1, 10, iron);
    }
    // Tiled cornice, a red frieze with gilt studs and a parapet with a jade coping.
    band(top - 6, top, 1, (u, h, k) => (k === 0 && h === top - 3 && (u < 0 ? 0 : u % 4) === 1 ? brass : k < 0 ? red : 0));
    eave(top, d.street ? 8 : 4);
    band(top + 9, top + 12, 0, (_u, h) => (h === top + 10 ? brass : 0));
    band(top + 12, top + PARAPET_CELLS + 1, 1, (_u, h) => (h === top + 14 ? tile : mint));
  }

  function balcony(left: number, right: number, centre: number, h0: number, i: number) {
    const reach = 7;
    F(left, h0 - 1, -3, right, h0 + 1, reach, iron);
    for (let u = left; u < right; u++)
      for (let h = h0 + 1; h < h0 + 16; h++) {
        const post = (u - left) % 3 === 0 || u === right - 1;
        const rail = h === h0 + 1 || h === h0 + 15 || h === h0 + 8;
        if (post || rail) at(u, h, reach - 1, h === h0 + 8 && (u - left) % 3 === 1 ? brass : iron);
      }
    for (const u of [left, right - 1]) for (let k = 0; k < reach; k++) for (const h of [h0 + 8, h0 + 15]) at(u, h, k, iron);
    for (const u of [left, right - 1]) for (let k = 0; k < reach; k += 3) for (let h = h0 + 1; h < h0 + 15; h++) at(u, h, k, iron);
    // A paper lantern under the balcony on a short chain, unless it would hang over the shop name.
    const width = d.name ? signWidth(d.name) : 0;
    const left0 = (L - width) >> 1;
    const overName = d.name !== '' && h0 - 16 < 57 && centre > left0 - 5 && centre < left0 + width + 4;
    if (i % 2 === 0 && !overName) paperLantern((u, h, k, m) => at(u, h, k, m), centre, h0 - 2, 4, 3);
  }


}

/** The fire escape on the east face of a Chinatown shop, as its own shared volume beside the shallow alley face. */
function fireEscape(b: CityBuilder, lot: CommercialLot): void {
  // Cells: x 0 .. 2 are the wall layer and x 3 .. 25 the decks, ladder included; z runs south from the
  // first edging cell; y from 2.4 m under the lowest deck.
  const first = 3;
  const dims: [number, number, number] = [PER_VOXEL + 23, 60 * (lot.floors - 1) + 17, 106 - first];
  const placement: FinePlacement = { origin: [lot.east - 0.2, lot.base, lot.z + 0.2 + first * FINE_CELL_M], turns: 0 };
  const volume = fineTemplate(b, `fire-escape:${lot.floors}`, dims, placement, (c) =>
    drawFireEscape((x, y, z, m) => c.set(x + PER_VOXEL, y, z - first, m), lot.floors),
  );
  placeFine(b, 'facade', volume, placement, CULL_FIRE_ESCAPE_M, lot.id);
}

/**
 * Galvanized railings, stringers, handrails and wall brackets round the 20 cm fire-escape decks on the
 * east face of a Chinatown shop. Each deck is 1.4 m deep (z + 0.4 .. z + 7.2) and stays coarse for
 * footing; an upper deck reaches the one below by a 45 degree flight in its outer strip, and the lowest
 * deck carries a raised drop ladder at its north end, so nothing comes down to the alley or crosses the
 * storefront. `put` takes cells east of the lot line (x), up from the lot base (y) and south of the
 * lot's north line plus 20 cm (z).
 */
function drawFireEscape(put: (x: number, y: number, z: number, m: number) => void, floors: number): void {
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, m: number) => {
    for (let z = z0; z < z1; z++) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) put(x, y, z, m);
  };
  for (let level = 1; level < floors; level++) {
    const deck = 60 * level;
    const flight = level > 1;
    // Edging over the deck's outer face, a three-rail balustrade along it and across both ends.
    box(21, deck - 3, 3, 22, deck, 105, steel);
    box(0, deck - 3, 105, 22, deck, 106, steel);
    for (let z = 3; z < 105; z++)
      for (let h = deck; h < deck + 16; h++) {
        const rail = h === deck || h === deck + 8 || h === deck + 15;
        if (rail || (z - 3) % 4 === 0 || z === 104) put(20, h, z, steel);
      }
    for (const z of [3, 104])
      for (let x = 0; x < 20; x++) for (let h = deck; h < deck + 16; h++) if (h === deck + 8 || h === deck + 15 || x % 4 === 0) put(x, h, z, steel);
    // Raking wall brackets under the deck.
    for (const z of [9, 98])
      for (let x = 0; x < 21; x++) {
        const h = deck - 18 + Math.round((x * 15) / 21);
        box(x, h, z, x + 1, h + 2, z + 1, iron);
      }
    if (flight) {
      // A guard along the inner edge of the opening, open at its north end where the flight starts.
      for (let z = 45; z < 105; z++)
        for (let h = deck; h < deck + 16; h++) if (h === deck + 8 || h === deck + 15 || (z - 45) % 4 === 0) put(8, h, z, steel);
      // Stringers and handrails both sides of the flight.
      for (let z = 45; z < 105; z++) {
        const tread = deck - 3 * (Math.floor((z - 45) / 3) + 1);
        for (const x of [8, 21]) box(x, tread - 5, z, x + 1, tread + 1, z + 1, steel);
        const rail = deck + 11 - (z - 45);
        for (const x of [8, 21]) {
          if (rail < deck) box(x, rail, z, x + 1, rail + 2, z + 1, steel);
          if ((z - 45) % 6 === 1 && rail < deck) box(x, tread + 1, z, x + 1, rail, z + 1, steel);
        }
      }
    } else {
      // Drop ladder at the north end, raised 1.6 m above the shopfront.
      for (const z of [5, 14]) box(22, deck - 36, z, 23, deck + 16, z + 1, steel);
      for (let h = deck - 34; h < deck + 14; h += 4) box(22, h, 6, 23, h + 1, 14, iron);
      box(21, deck + 14, 5, 22, deck + 16, 15, steel);
    }
  }
}

// --------------------------------------------------------------------------------- Lantern Gate

/** A gate-hall roof as a survey rectangle [x, z, east, south]; the ridge runs along the longer side. */
export type RoofRectangle = readonly [number, number, number, number];

/** The ring of halls round the tea court, and the tea-stall roof in its south-east corner. */
export const GATE_ROOFS: readonly RoofRectangle[] = [
  [80, 24, 112, 28],
  [80, 42, 112, 46],
  [80, 28, 86, 42],
  [106, 28, 112, 42],
  [100, 38, 106, 42],
];
/** Eaves reach this far past each rectangle. */
export const GATE_EAVE_M = 0.8;
const GATE_ROOF_FOOT = 11.8;
/** Cull distance of the Lantern Gate's roofs and arcades. */
export const CULL_GATE_M = 360;
/** The court colonnade is enclosed by the halls and is seen only from the court or over a roof. */
export const CULL_COURT_M = 360;
const GATE_ROOF_TOP = 16.8;

/**
 * Height of the swept tile surface of a gate roof at survey (x, z), or -Infinity beyond its eaves: a
 * concave sweep from the eave to the ridge, with the eave corners kicked up at both ends.
 */
export function gateRoofSurface(rect: RoofRectangle, x: number, z: number): number {
  const [a, c, e, d] = rect;
  const horizontal = e - a > d - c;
  const width = horizontal ? d - c : e - a;
  const run = horizontal ? e - a : d - c;
  const across = horizontal ? z - c : x - a;
  const along = horizontal ? x - a : z - c;
  const o = GATE_EAVE_M;
  if (across < -o || across > width + o || along < -o || along > run + o) return -Infinity;
  const ridge = 1 - Math.abs(across - width / 2) / (width / 2 + o);
  const end = Math.min(along + o, run + o - along);
  const kick = Math.max(0, 1 - end / 2) ** 2 * 0.9 * (1 - ridge);
  return 13.4 + (horizontal ? 1.6 : 1.2) * ridge ** 1.6 + kick;
}

/** Top of the 20 cm roof core under the tiles of the voxel column at survey (x, z), its min corner. */
export function gateRoofCore(rect: RoofRectangle, x: number, z: number): number {
  let lowest = Infinity;
  for (const [u, v] of [[0, 0], [0.2, 0], [0, 0.2], [0.2, 0.2], [0.1, 0.1]]) lowest = Math.min(lowest, gateRoofSurface(rect, Math.min(x + u, x + 0.199), Math.min(z + v, z + 0.199)));
  return Math.floor((lowest - 0.2) * 5) / 5;
}

/**
 * Jade tile roofs of the gate halls over their 20 cm cores: pan tiles under raised cover ribs, a
 * brass-capped ridge with curled horns, round drip ends on a red fascia, rafter ends in the eaves and
 * stepped dougong brackets on every column.
 */
export function gateRoof(b: CityBuilder, rect: RoofRectangle): void {
  const [a, c, e, d] = rect;
  const o = GATE_EAVE_M;
  const placement: FinePlacement = { origin: [a - o, GATE_ROOF_FOOT, c - o], turns: 0 };
  const dims: [number, number, number] = [cells(e - a + 2 * o), cells(GATE_ROOF_TOP - GATE_ROOF_FOOT), cells(d - c + 2 * o)];
  const horizontal = e - a > d - c;
  const volume = fineTemplate(b, `gate-roof:${e - a}:${d - c}`, dims, placement, (carver) => {
    const [sx, sy, sz] = dims;
    const survey = (lx: number, lz: number) => [a - o + (lx + 0.5) * FINE_CELL_M, c - o + (lz + 0.5) * FINE_CELL_M] as const;
    const height = (y: number) => Math.round((y - GATE_ROOF_FOOT) * FINE_CELLS_PER_METRE);
    const width = horizontal ? d - c : e - a;
    const run = horizontal ? e - a : d - c;
    for (let lz = 0; lz < sz; lz++)
      for (let lx = 0; lx < sx; lx++) {
        const [x, z] = survey(lx, lz);
        const surface = gateRoofSurface(rect, x, z);
        if (surface === -Infinity) continue;
        const top = height(surface);
        // This roof's own core under the column. Tiles ignore other halls' cores, which cross the
        // shared template's first placement in places where its other placement is open sky.
        const vx = a - o + Math.floor(lx / PER_VOXEL) * 0.2, vz = c - o + Math.floor(lz / PER_VOXEL) * 0.2;
        const coreTop = gateRoofCore(rect, vx, vz);
        if (!Number.isFinite(coreTop)) continue;
        const core = height(coreTop) - 1;
        // The core is 40 cm deep; rafters and the eave fascia hang under it.
        const under = height(coreTop - 0.4);
        const across = horizontal ? z - c : x - a;
        const along = horizontal ? x - a : z - c;
        const t = horizontal ? lx : lz;
        const rib = t % 4 === 0;
        const ridge = Math.abs(across - width / 2) < 0.2;
        const eave = across < -o + 0.1 || across > width + o - 0.1;
        for (let h = core + 1; h <= top + (rib ? 1 : 0); h++) carver.place(lx, h, lz, h === top + 1 ? mint : (t % 4 === 2 && h === top ? tile : mint));
        if (eave) {
          carver.place(lx, top + 1, lz, rib ? brass : mint);
          for (let h = under - 2; h < under; h++) carver.set(lx, h, lz, red);
        }
        if (ridge) {
          const end = Math.min(along + o, run + o - along);
          const horn = end < 0.6 ? Math.round((0.6 - end) * 15) : 0;
          for (let h = top; h < top + 4 + horn; h++) carver.place(lx, h, lz, h >= top + 3 + horn ? brass : h === top + 2 ? red : tile);
        }
        // Rafter ends and a red soffit under the overhang.
        const overhang = across < 0 || across > width || along < 0 || along > run;
        if (overhang && !eave) carver.set(lx, under - 1, lz, t % 3 === 0 ? walnut : red);
      }
    // Wall lanterns under both long eaves, midway between the columns, hung from the rafters.
    for (let t = 2.3; t < (horizontal ? e - a : d - c) - 0.5; t += 3.8)
      for (const across of [-o / 2, (horizontal ? d - c : e - a) + o / 2]) {
        const [x, z] = horizontal ? [a + t, c + across] : [a + across, c + t];
        // Not under an eave that runs over a neighbouring hall.
        if (GATE_ROOFS.some((r) => r !== rect && x > r[0] - 0.3 && x < r[2] + 0.3 && z > r[1] - 0.3 && z < r[3] + 0.3)) continue;
        const lx = cells(x - (a - o)), lz = cells(z - (c - o));
        const vx = a - o + Math.floor(lx / PER_VOXEL) * 0.2, vz = c - o + Math.floor(lz / PER_VOXEL) * 0.2;
        const coreTop = gateRoofCore(rect, vx, vz);
        if (!Number.isFinite(coreTop)) continue;
        // The rafter row sits one cell under the 40 cm core.
        paperLantern((px, py, pz, m) => carver.set(px, py, pz, m), lx, height(coreTop - 0.4) - 2, lz, 3);
      }
    // Dougong on the columns: three stepped tiers under the hall's upper floor beam, kept inside the
    // hall's footprint so the floor slab above holds every arm whatever stands beside the hall.
    const inside = (lx: number, lz: number) => lx >= cells(o) && lx < sx - cells(o) && lz >= cells(o) && lz < sz - cells(o);
    for (let i = a + 0.4; i < e; i += 3.8)
      for (const j of [c + 0.4, d - 0.4]) {
        const [px, pz] = [cells(i - (a - o)), cells(j - (c - o))];
        const tiers: Array<[number, number, number]> = [
          [cells(12.0 - GATE_ROOF_FOOT), 7, brass],
          [cells(12.2 - GATE_ROOF_FOOT), 10, red],
          [cells(12.4 - GATE_ROOF_FOOT), 13, mint],
        ];
        for (const [h0, half, m] of tiers)
          for (let lz = pz - half; lz < pz + half; lz++)
            for (let lx = px - half; lx < px + half; lx++) {
              const arm = (Math.abs(lz + 0.5 - pz) < 3 || Math.abs(lx + 0.5 - px) < 3) && inside(lx, lz);
              if (!arm) continue;
              const tip = Math.abs(lx + 0.5 - px) > half - 2 || Math.abs(lz + 0.5 - pz) > half - 2;
              for (let h = h0; h < h0 + 3; h++) carver.set(lx, h, lz, tip && h === h0 + 2 ? brass : m);
            }
      }
  });
  placeFine(b, 'district', volume, placement, CULL_GATE_M);
}

/**
 * The arcade along one end of the gate hall, from the hall wall outwards: vermilion columns on stone
 * drums with brass rings and dougong, a jade-tiled pent roof with upturned ends over the arcade,
 * hanging lanterns with tassels between the columns, a portal with a lintel, carved corner brackets
 * and a gold-framed name board, and lattice frames on the hall windows. Drawn for the south end and
 * turned half a turn for the north end.
 */
export function gateArcade(b: CityBuilder, side: 'north' | 'south'): void {
  // South end: hall wall face at z 46, arcade to z 47.8. Survey x 79.2 .. 112.8, y 5.2 .. 14.8.
  const x0 = 79.2, wall = 46, depth = 28;
  const placement: FinePlacement =
    side === 'south' ? { origin: [x0, 5.2, wall], turns: 0 } : { origin: [x0, 5.2, 24 - depth * FINE_CELL_M], turns: 2 };
  const dims: [number, number, number] = [cells(33.6), cells(9.6), depth];
  const volume = fineTemplate(b, 'gate-arcade', dims, placement, (c) => {
    const X = (x: number) => cells(x - x0);
    const Z = (z: number) => cells(z - wall);
    const H = (y: number) => cells(y - 5.2);
    // Columns round a 20 cm core at the gallery line, z 46.4 .. 46.6.
    const columns = [81, 85, 89, 92, 100, 103, 107, 111];
    const zc = Z(46.5);
    for (const x of columns) {
      const xc = X(x + 0.1);
      for (let h = 0; h < H(13.2); h++) {
        const drum = h < 6;
        const ring = h === H(7.6) || h === H(7.6) + 1 || h === H(12.4) || h === H(12.4) + 1;
        const radius = drum ? 6 : ring ? 5 : 4.5;
        for (let dz = -6; dz <= 6; dz++)
          for (let dx = -6; dx <= 6; dx++) {
            // Octagonal section.
            if (Math.abs(dx) + Math.abs(dz) > radius * 1.42 || Math.abs(dx) > radius || Math.abs(dz) > radius) continue;
            c.set(xc + dx, h, zc + dz, drum ? (h === 5 ? brass : stone) : ring ? brass : red);
          }
      }
      // Dougong under the pent roof.
      const base = H(8.2);
      for (const [lift, half, m] of [[0, 6, brass], [3, 9, red], [6, 12, red]] as const) {
        c.box(xc - half, base + lift, zc - 3, xc + half + 1, base + lift + 3, zc + 4, m);
        c.box(xc - 3, base + lift, zc - half, xc + 4, base + lift + 3, zc + half + 1, m);
      }
    }
    // Pent roof on its 20 cm core (y 8.8 .. 9.0, z 45.4 .. 47.4): sweep, ribs, fascia, drip ends.
    for (let lx = 0; lx < dims[0]; lx++) {
      const x = x0 + (lx + 0.5) * FINE_CELL_M;
      if (x < 79.6 - 0.27 || x > 112.4 + 0.27) continue;
      const end = Math.min(x - 79.33, 112.67 - x);
      const lift = Math.max(0, 1 - end / 2) ** 2 * 0.45;
      for (let lz = 0; lz < Z(47.67); lz++) {
        const s = (lz + 0.5) * FINE_CELL_M; // out from the wall face
        const surface = 9.0 + 0.55 * Math.max(0, 1 - s / 1.67) ** 1.4 + lift * (s / 1.67);
        const top = H(surface) + 1;
        const rib = lx % 4 === 0;
        for (let h = H(9.0); h <= top + (rib ? 1 : 0); h++) c.set(lx, h, lz, lx % 4 === 2 && h === top ? tile : mint);
        if (lz >= Z(47.4) - 1) {
          c.set(lx, top + 1, lz, rib ? brass : mint);
          c.set(lx, H(9.0) - 1, lz, red);
          c.set(lx, H(9.0) - 2, lz, red);
        }
      }
      // A red beam with a brass bead under the outer edge of the core.
      for (let h = H(8.8) - 3; h < H(8.8); h++) c.set(lx, h, Z(47.4) - 1, h === H(8.8) - 3 ? brass : red);
    }
    // Lanterns between the columns, hung from the pent roof.
    const lanternAt = (x: number) => paperLantern((lx, h, lz, m) => c.set(lx, h, lz, m), X(x), H(8.8) - 1, Z(47.0), 4);
    for (let i = 0; i < columns.length - 1; i++) {
      const [l, r] = [columns[i], columns[i + 1]];
      if (l === 92) continue;
      for (let x = l + 1.4; x < r - 0.8; x += 1.4) lanternAt(x);
    }
    // Portal: jamb casings, a lintel, carved corner brackets, and the name board on the roof edge.
    const p0 = X(93), p1 = X(99);
    c.box(p0 - 4, 0, 0, p0, H(8.6), 3, red);
    c.box(p1, 0, 0, p1 + 4, H(8.6), 3, red);
    c.box(p0 - 4, H(8.0), 0, p1 + 4, H(8.8), 4, red);
    c.box(p0 - 4, H(8.0), 3, p1 + 4, H(8.0) + 1, 4, brass);
    // Corner brackets: solid red triangles pierced with fretwork, edged in brass.
    for (const [from, sign] of [[p0, 1], [p1 - 1, -1]] as const)
      for (let k = 0; k < 14; k++)
        for (let h = H(8.0) - 14 + k; h < H(8.0); h++) {
          const edge = k === 0 || h === H(8.0) - 14 + k;
          const hole = !edge && k > 1 && h < H(8.0) - 2 && (2 * k + h) % 4 === 0;
          if (!hole) c.set(from + sign * k, h, 1, edge ? brass : red);
        }
    const b0 = X(94.4), b1 = X(97.6), bt = H(9.9), bb = H(8.3), bz = Z(47.67);
    for (let x = b0; x < b1; x++)
      for (let h = bb; h < bt; h++) {
        const frame = x < b0 + 2 || x >= b1 - 2 || h < bb + 2 || h >= bt - 2;
        const inner = x < b0 + 3 || x >= b1 - 3 || h < bb + 3 || h >= bt - 3;
        c.set(x, h, bz, frame ? brass : inner ? red : tile);
        c.set(x, h, bz + 1, frame ? brass : inner ? red : tile);
      }
    // Four gilt characters, each a lattice of strokes.
    for (let g = 0; g < 4; g++) {
      const gx = b0 + 5 + g * 11;
      for (let col = 0; col < 9; col++)
        for (let row = 0; row < 14; row++) {
          const stroke = row === 0 || row === 13 || row === 6 || col === 4 || ((col === 0 || col === 8) && hash3(g, row, col, 41) > 0.3) || (row % 4 === 2 && hash3(g, row, col, 42) > 0.55);
          if (stroke && bb + 4 + row < bt - 3) c.set(gx + col, bb + 4 + row, bz + 2, gold);
        }
    }
    // Lattice frames on the hall windows behind the arcade.
    for (let x = 81; x <= 109; x += 4)
      for (const [y0, y1] of [[10, 12], [6.2, 8]] as const) {
        if (y0 < 9 && (x === 93 || x === 97)) continue;
        for (let lx = X(x); lx < X(x + 2); lx++)
          for (let h = H(y0); h < H(y1); h++) {
            const edge = lx < X(x) + 2 || lx >= X(x + 2) - 2 || h < H(y0) + 2 || h >= H(y1) - 2;
            const fret = (lx + h) % 4 === 0 || (lx - h + 400) % 4 === 0;
            if (edge || fret) c.set(lx, h, 0, edge ? red : (lx + h) % 8 === 0 ? brass : red);
          }
      }
  });
  placeFine(b, 'district', volume, placement, CULL_GATE_M);
}

// ----------------------------------------------------------------------------- lantern strings

/** A straight string of lanterns between two wall points at height `y`: [x0, z0, x1, z1, y]. */
export type LanternString = readonly [number, number, number, number, number];

/** Court columns stand at these survey x positions (their 20 cm cores run x .. x + 0.2). */
const GATE_COURT_COLUMNS: readonly number[] = Array.from({ length: 9 }, (_, i) => 80.4 + i * 3.8);

/**
 * The colonnade on the court side of the south hall: octagonal vermilion columns on stone drums,
 * with brass rings and a bracket beam under the gallery and the eave at each storey. Turned half a
 * turn for the north hall; the template is symmetric about the court so both rows line up with their
 * cores. Drawn without reference to the 20 cm world, so neither placement depends on the other.
 */
export function gateColonnade(b: CityBuilder, side: 'north' | 'south'): void {
  const x0 = 79.8, z0 = 41.8;
  const dims: [number, number, number] = [cells(31.8), cells(8.0), cells(1.0)];
  const placement: FinePlacement =
    side === 'south' ? { origin: [x0, 5.2, z0], turns: 0 } : { origin: [x0, 5.2, 27.2], turns: 2 };
  const volume = fineTemplate(b, 'gate-colonnade', dims, placement, (c) => {
    const H = (y: number) => cells(y - 5.2);
    const zc = 7;
    for (const x of GATE_COURT_COLUMNS) {
      const xc = cells(x - x0) + 1;
      for (const [floor, ceiling] of [[5.2, 8.6], [9.2, 12.6]] as const) {
        const h0 = H(floor), h1 = H(ceiling);
        for (let h = h0; h < h1; h++) {
          const drum = floor === 5.2 && h < h0 + 6;
          const ring = h === h1 - 5 || h === h1 - 4 || h === h0 + (drum ? 6 : 0);
          const radius = drum ? 6 : ring ? 5 : 4;
          for (let dz = -6; dz <= 6; dz++)
            for (let dx = -6; dx <= 6; dx++) {
              if (Math.abs(dx) + Math.abs(dz) > radius * 1.42 || Math.abs(dx) > radius || Math.abs(dz) > radius) continue;
              c.place(xc + dx, h, zc + dz, drum ? (h === h0 + 5 ? brass : stone) : ring ? brass : red);
            }
        }
        // Bracket beam (que ti) under the beam above: tapered red arms with a brass bead.
        for (let k = 0; k < 3; k++) {
          const half = 13 - k * 3;
          for (let dx = -half; dx <= half; dx++)
            for (let dz = -3; dz <= 3; dz++) c.place(xc + dx, h1 - 1 - k, zc + dz, k === 0 && Math.abs(dx) === half ? brass : red);
        }
        for (let dx = -10; dx <= 10; dx++) c.place(xc + dx, h1 - 4, zc - 4, brass);
      }
    }
  });
  placeFine(b, 'district', volume, placement, CULL_COURT_M);
}

/**
 * Paper lanterns on sagging wires across an alley or court, several strings to one template: a wire
 * with brass hooks at both walls, and red ribbed lanterns lit from inside, with brass caps and gold
 * tassels, every 1.2 to 1.6 m. Strings must be axis-aligned; their ends touch the 20 cm walls.
 */
export function lanternStrings(b: CityBuilder, strings: readonly LanternString[]): void {
  const pad = 0.4;
  const xs = strings.flatMap(([x0, , x1]) => [x0, x1]), zs = strings.flatMap(([, z0, , z1]) => [z0, z1]), ys = strings.map((s) => s[4]);
  const min: [number, number, number] = [Math.min(...xs) - pad, Math.min(...ys) - 2.6, Math.min(...zs) - pad];
  const max: [number, number, number] = [Math.max(...xs) + pad, Math.max(...ys) + 0.4, Math.max(...zs) + pad];
  const placement: FinePlacement = { origin: min, turns: 0 };
  const dims: [number, number, number] = [cells(max[0] - min[0]), cells(max[1] - min[1]), cells(max[2] - min[2])];
  const key = 'lanterns:' + strings.map((s) => s.map((v, i) => (v - (i === 4 ? min[1] : i % 2 ? min[2] : min[0])).toFixed(2)).join(',')).join('|');
  const volume = fineTemplate(b, key, dims, placement, (c) => {
    for (const [x0, z0, x1, z1, y] of strings) {
      const alongX = x1 !== x0;
      const length = alongX ? Math.abs(x1 - x0) : Math.abs(z1 - z0);
      const steps = cells(length);
      const count = Math.max(2, Math.round(length / 1.4));
      const at = (t: number): [number, number] => [cells(x0 + (alongX ? Math.sign(x1 - x0) * t : 0) - min[0]), cells(z0 + (alongX ? 0 : Math.sign(z1 - z0) * t) - min[2])];
      const sag = (t: number) => cells(y - min[1]) - Math.round(Math.sin((t / length) * Math.PI) * Math.min(0.6, length * 0.12) * FINE_CELLS_PER_METRE);
      let last = sag(0);
      for (let k = 0; k <= steps; k++) {
        const t = k * FINE_CELL_M;
        const [lx, lz] = at(t);
        const h = sag(t);
        for (let v = Math.min(h, last); v <= Math.max(h, last); v++) c.set(lx, v, lz, k < 2 || k > steps - 2 ? brass : iron);
        last = h;
      }
      for (let n = 1; n < count; n++) {
        const t = (n * length) / count;
        const [lx, lz] = at(t);
        paperLantern((x, y, z, m) => c.set(x, y, z, m), lx, sag(t) - 1, lz, 4);
      }
    }
  });
  placeFine(b, 'district', volume, placement, CULL_LANTERN_M);
}

// --------------------------------------------------------------------------------- water tank

/** Tank centre and radii in survey metres. */
export const TANK = { x: 32, z: 51, core: 1.8, staves: 2.27, floor: 21, top: 24 } as const;

/**
 * The bakery's rooftop water tank (ref: SF timber tanks on steel towers): 96 redwood staves with
 * grooved joints, six iron hoops with lugs, a shingled conical roof with a hatch and a brass finial,
 * plank decking, and a steel tower with cross-bracing, girts, turnbuckles and post caps. The 20 cm
 * posts, deck, tank core and roof disc stay for collision and cover.
 */
export function waterTank(b: CityBuilder): void {
  const x0 = TANK.x - 2.8, z0 = TANK.z - 2.8, y0 = 18.2;
  const placement: FinePlacement = { origin: [x0, y0, z0], turns: 0 };
  const dims: [number, number, number] = [84, 120, 84];
  const volume = fineTemplate(b, 'water-tank', dims, placement, (c) => {
    const H = (y: number) => cells(y - y0);
    const cx = 42, cz = 42;
    for (let lz = 0; lz < 84; lz++)
      for (let lx = 0; lx < 84; lx++) {
        const dx = lx + 0.5 - cx, dz = lz + 0.5 - cz;
        const r = Math.hypot(dx, dz) * FINE_CELL_M;
        const angle = Math.atan2(dz, dx);
        const stave = Math.floor(((angle + Math.PI) / (2 * Math.PI)) * 96);
        const groove = Math.abs(((angle + Math.PI) / (2 * Math.PI)) * 96 - stave - 0.5) > 0.42;
        // Staves from the deck to the roof disc, the outermost ring of cells grooved at the joints.
        if (r >= TANK.core && r < TANK.staves) {
          const outer = r >= TANK.staves - FINE_CELL_M;
          for (let h = H(TANK.floor); h < H(TANK.top); h++) {
            if (outer && groove) continue;
            c.set(lx, h, lz, stave % 5 === 0 ? walnut : oak);
          }
          // Hoops: iron bands proud of the staves, with lugs on one side.
          if (outer)
            for (const y of [21.25, 21.75, 22.3, 22.85, 23.35, 23.8]) {
              const h = H(y);
              c.set(lx, h, lz, iron);
            }
        }
        if (r >= TANK.staves && r < TANK.staves + FINE_CELL_M)
          for (const y of [21.25, 21.75, 22.3, 22.85, 23.35, 23.8]) {
            const h = H(y);
            c.set(lx, h, lz, iron);
            if (Math.abs(angle - 0.4) < 0.05) for (let k = -1; k <= 1; k++) c.set(lx, h + k, lz, brass);
          }
        // Conical roof of shingle courses from the eave to the finial, with raised hip lines.
        if (r < 2.55) {
          const surface = 24.2 + (2.55 - r) * 0.42;
          const top = H(surface);
          const course = Math.floor((2.55 - r) / 0.2);
          const hip = stave % 12 === 0;
          for (let h = H(24.2); h <= top + (hip ? 1 : 0); h++) c.set(lx, h, lz, h > top ? slate : course % 2 === 0 ? tile : slate);
          if (r > 2.4) c.set(lx, H(24.2) - 1, lz, walnut);
        }
      }
    // Brass finial on the apex.
    for (let h = H(25.2); h < H(25.2) + 9; h++) c.box(cx - (h < H(25.2) + 4 ? 1 : 0), h, cz - (h < H(25.2) + 4 ? 1 : 0), cx + 1, h + 1, cz + 1, brass);
    // Plank decking on the 20 cm deck (29.6 .. 34.4 square, top 21).
    for (let lz = 6; lz < 78; lz++) for (let lx = 6; lx < 78; lx++) if (Math.hypot(lx + 0.5 - cx, lz + 0.5 - cz) * FINE_CELL_M >= TANK.staves) c.set(lx, H(21), lz, lz % 4 === 0 ? walnut : oak);
    // Steel tower: post caps, girts between the posts and crossed rods with turnbuckles on each side.
    const posts = [[30, 49], [34, 49], [30, 53], [34, 53]].map(([x, z]) => [cells(x - x0), cells(z - z0)] as const);
    for (const [px, pz] of posts) c.box(px - 5, H(20.6), pz - 5, px + 5, H(20.8), pz + 5, steel);
    const sides: Array<[number, number, number, number]> = [
      [posts[0][0], posts[0][1], posts[1][0], posts[1][1]],
      [posts[2][0], posts[2][1], posts[3][0], posts[3][1]],
      [posts[0][0], posts[0][1], posts[2][0], posts[2][1]],
      [posts[1][0], posts[1][1], posts[3][0], posts[3][1]],
    ];
    for (const [ax, az, bx, bz] of sides) {
      const alongX = az === bz;
      const length = alongX ? bx - ax : bz - az;
      const offset = 4;
      for (const y of [18.6, 20.4]) for (let k = 3; k < length - 3; k++) c.box(alongX ? ax + k : ax - 1, H(y), alongX ? az - 1 : az + k, alongX ? ax + k + 1 : ax + 1, H(y) + 2, alongX ? az + 1 : az + k + 1, steel);
      for (const rising of [true, false]) {
        let last = -1;
        for (let k = offset; k < length - offset; k++) {
          const t = (k - offset) / (length - 2 * offset - 1);
          const h = H(18.6) + 2 + Math.round((rising ? t : 1 - t) * (H(20.4) - H(18.6) - 2));
          const lo = last < 0 ? h : Math.min(last, h), hi = last < 0 ? h : Math.max(last, h);
          for (let v = lo; v <= hi; v++) c.set(alongX ? ax + k : ax + (rising ? 1 : -1), v, alongX ? az + (rising ? 1 : -1) : az + k, iron);
          last = h;
          if (Math.abs(t - 0.5) < 0.04) c.box(alongX ? ax + k - 1 : ax - 1, h - 1, alongX ? az - 1 : az + k - 1, alongX ? ax + k + 2 : ax + 2, h + 2, alongX ? az + 2 : az + k + 2, brass);
        }
      }
    }
  });
  placeFine(b, 'district', volume, placement, CULL_ROOFTOP_M);
}

// ------------------------------------------------------------------- commercial roofs and rooms

/**
 * The stair bulkhead on a deep commercial lot's roof, survey metres from the lot's north-west
 * corner: 20 cm walls round the well of the flight from the top storey, which arrives heading
 * north, and a door in the east wall beside the arrival, under a slab roof.
 */
export const COMMERCIAL_BULKHEAD = { west: 0.4, east: 4.6, north: 0.4, south: 7.8, doorNorth: 0.6, doorSouth: 1.8, height: 2.6, doorHeight: 2.2 } as const;
/** The chimney core on a commercial roof: x0, x1 from the lot's east line, z0, z1 from its north line. */
export const COMMERCIAL_CHIMNEY_CORE = [-2, -1.6, 1.6, 2] as const;
/** Shop interiors show through open doors and from the street through shopfront doors. */
export const CULL_SHOP_INTERIOR_M = 28;
/** Rooftop stacks and bulkheads on the commercial blocks. */
export const CULL_COMMERCIAL_ROOF_M = 360;

/** The chimney stack and, on a deep lot, the stair bulkhead of a commercial roof: two shared templates. */
export function commercialRoof(b: CityBuilder, lot: CommercialLot, deep: boolean): void {
  const roof = lot.base + 4 * lot.floors;
  const [c0, , d0] = COMMERCIAL_CHIMNEY_CORE;
  const coreTop = cells(VICTORIAN_CHIMNEY_CORE_TOP_M);
  const stack: FinePlacement = { origin: [lot.east + c0 - 0.4, roof, lot.z + d0 - 0.4], turns: 0 };
  const chimney = fineTemplate(b, 'chimney-stack', [18, coreTop + 11, 18], stack, (c) => drawChimneyStack(c, 3, 3, coreTop));
  placeFine(b, 'facade', chimney, stack, CULL_COMMERCIAL_ROOF_M, lot.id);
  if (!deep) return;
  const B = COMMERCIAL_BULKHEAD;
  const placement: FinePlacement = { origin: [lot.x + B.west - 0.4, roof, lot.z + B.north - 0.4], turns: 0 };
  const dims: [number, number, number] = [cells(B.east - B.west + 0.8), cells(B.height + 0.6), cells(B.south - B.north + 0.8)];
  const volume = fineTemplate(b, 'commercial-bulkhead', dims, placement, drawCommercialBulkhead);
  placeFine(b, 'facade', volume, placement, CULL_COMMERCIAL_ROOF_M, lot.id);
}

/** Slate cap and fascia, a dentilled cornice, corner boards, door casings, a sill, a ceiling and a lamp. */
function drawCommercialBulkhead(c: FineCarver): void {
  const B = COMMERCIAL_BULKHEAD;
  const W = (metres: number) => cells(metres - B.west + 0.4);
  const N = (metres: number) => cells(metres - B.north + 0.4);
  const x0 = W(B.west), x1 = W(B.east), z0 = N(B.north), z1 = N(B.south);
  const top = cells(B.height);
  // Weatherboards and a louvered vent cover the exposed masonry between the corner boards.
  const openingStart = N(B.doorNorth), openingEnd = N(B.doorSouth);
  for (let y = 0; y < top - 1; y++) {
    const board = y < 2 ? stone : y % 3 === 2 ? trim : cream;
    for (let x = x0; x < x1; x++) {
      c.set(x, y, z0 - 1, board);
      c.set(x, y, z1, board);
      const offset = Math.abs(2 * x + 1 - x0 - x1);
      if (offset <= 19 && y >= 13 && y <= 28)
        c.set(x, y, z1 + 1, offset === 19 || y === 13 || y === 28 ? trim : y % 2 ? walnut : black);
    }
    for (let z = z0; z < z1; z++) {
      c.set(x0 - 1, y, z, board);
      if (z < openingStart || z >= openingEnd || y >= cells(B.doorHeight)) c.set(x1, y, z, board);
    }
  }
  c.box(x0 - 3, top + 3, z0 - 3, x1 + 3, top + 4, z1 + 3, tile);
  for (let y = top - 1; y < top + 4; y++)
    for (let z = z0 - 4; z < z1 + 4; z++)
      for (let x = x0 - 4; x < x1 + 4; x++) if (x === x0 - 4 || x === x1 + 3 || z === z0 - 4 || z === z1 + 3) c.set(x, y, z, y === top + 3 ? tile : trim);
  for (let y = top - 4; y < top - 1; y++)
    for (let z = z0 - 2; z < z1 + 2; z++)
      for (let x = x0 - 2; x < x1 + 2; x++) {
        const ring = Math.max(x0 - x, x - x1 + 1, z0 - z, z - z1 + 1);
        if (ring < 1) continue;
        const dentil = y === top - 4 ? (x + z) % 3 === 0 && ring === 1 : ring <= (y === top - 2 ? 2 : 1);
        if (dentil) c.set(x, y, z, trim);
      }
  for (const [cx, cz] of [[x0, z0], [x1 - 1, z0], [x0, z1 - 1], [x1 - 1, z1 - 1]])
    for (let y = 0; y < top - 4; y++)
      for (const [dx, dz] of [[cx === x0 ? -1 : 1, 0], [cx === x0 ? -1 : 1, cz === z0 ? -1 : 1], [0, cz === z0 ? -1 : 1]]) {
        c.set(cx + dx, y, cz + dz, trim);
      }
  const d0 = openingStart, d1 = openingEnd, doorTop = cells(B.doorHeight);
  for (const x of [x1, x1 - 4]) {
    for (let y = 0; y < doorTop + 3; y++) for (const z of [d0 - 2, d0 - 1, d1, d1 + 1]) c.set(x, y, z, trim);
    for (let y = doorTop; y < doorTop + 3; y++) for (let z = d0 - 2; z < d1 + 2; z++) c.set(x, y, z, trim);
  }
  c.box(x1, 0, d0 - 1, x1 + 3, 1, d1 + 1, stone);
  c.box(x0 + 3, top - 1, z0 + 3, x1 - 3, top, z1 - 3, cream);
  const lx = (x0 + x1) >> 1, lz = (z0 + z1) >> 1;
  for (let y = top - 4; y < top - 1; y++) c.set(lx, y, lz, brass);
  c.box(lx - 1, top - 6, lz - 1, lx + 2, top - 4, lz + 2, light);
}

/** How a commercial lot's builder laid out its storeys, for the fine interior to keep clear of. */
export interface InteriorPlan {
  /** Survey x, z of the interior columns that stand. */
  columns: ReadonlyArray<readonly [number, number]>;
  /** Ground-floor door positions: survey x for north and south faces, z for east and west. */
  doors: ReadonlyArray<{ side: FaceSide; at: number }>;
  /** The lot is deep enough for the dog-leg stair at its north-west corner. */
  deep: boolean;
}

/**
 * The furnished rooms of a commercial lot as one template: window casings, stools, muntins, blinds
 * and curtains against the 20 cm glazing, base and crown mouldings, cast-iron column casings,
 * pendant lamps and the furniture of the trade. A shop furnishes its ground floor, which is what the
 * street sees; the gallery furnishes every floor. The stair of a deep lot is a separate template,
 * the same for every lot of its height (`commercialStair`).
 *
 * A sparse volume costs a table word for every 4x4x4 brick of its box, so a box that also took the
 * empty upper storeys of a shop would cost as much again; the renderer's whole entity heap must fit
 * one 64 MiB WebGL2 texture.
 */
export function commercialInterior(b: CityBuilder, lot: CommercialLot, plan: InteriorPlan): void {
  const floors = lot.purpose === 'gallery' ? lot.floors : 1;
  const placement: FinePlacement = { origin: [lot.x + 0.4, lot.base, lot.z + 0.4], turns: 0 };
  const dims: [number, number, number] = [cells(lot.east - lot.x - 0.8), 60 * floors, cells(lot.south - lot.z - 0.8)];
  const volume = fineTemplate(b, `shop-interior:${lot.id}`, dims, placement, (c) => {
    for (let level = 0; level < floors; level++) drawShopStorey(c, lot, plan, level);
  });
  placeFine(b, 'interior', volume, placement, CULL_SHOP_INTERIOR_M, lot.id);
  if (plan.deep) commercialStair(b, lot);
}

/** Cells of the stair template's box beyond the flights, for the newel casings and the balustrades. */
const STAIR_BOX = { x: 56, z: 92 } as const;

/**
 * The dog-leg stair of a deep commercial lot on every storey: balusters and handrails on both edges
 * of each flight, the landing balustrade and its newels, the panelled casing of the post under the
 * landing and, above the ground floor, the balustrade round the well. Every deep lot builds the
 * same 20 cm stair at the same place, so lots of one height share the template.
 */
function commercialStair(b: CityBuilder, lot: CommercialLot): void {
  const placement: FinePlacement = { origin: [lot.x + 0.4, lot.base, lot.z + 0.4], turns: 0 };
  const L = (metres: number) => cells(metres - 0.4);
  const volume = fineTemplate(b, `shop-stair:${lot.floors}`, [L(0.8) + STAIR_BOX.x, 60 * lot.floors, L(1.8) + STAIR_BOX.z], placement, (c) => {
    for (let level = 0; level < lot.floors; level++) {
      const s = new Storey(c, 60 * level);
      dressCommercialStair(s, L(0.8), L(1.8));
      if (level > 0) wellBalustrade(s, L(0.8), L(1.8));
    }
  });
  placeFine(b, 'interior', volume, placement, CULL_SHOP_INTERIOR_M, lot.id);
}

type Rect = readonly [number, number, number, number];

/** A storey being furnished: its height offset, its cells and the floor areas already spoken for. */
class Storey {
  readonly taken: Rect[] = [];
  constructor(
    readonly c: FineCarver,
    readonly y0: number,
  ) {}
  get sx() {
    return this.c.sx;
  }
  get sz() {
    return this.c.sz;
  }
  /** True when the floor rectangle lies inside the room, clear of everything taken. */
  free(x0: number, z0: number, x1: number, z1: number): boolean {
    if (x0 < 0 || z0 < 0 || x1 > this.sx || z1 > this.sz) return false;
    return this.taken.every(([a, b, e, d]) => x1 <= a || x0 >= e || z1 <= b || z0 >= d);
  }
  take(x0: number, z0: number, x1: number, z1: number): void {
    this.taken.push([x0, z0, x1, z1]);
  }
  set(x: number, y: number, z: number, m: number): void {
    this.c.set(x, this.y0 + y, z, m);
  }
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, m: number): void {
    this.c.box(x0, this.y0 + y0, z0, x1, this.y0 + y1, z1, m);
  }
  /** World material at a storey cell, inside the template or beyond it. */
  world(x: number, y: number, z: number): number {
    return this.c.probe(x, this.y0 + y, z);
  }
}

type Wall = 'north' | 'south' | 'east' | 'west';

/** Cell beyond the room's edge in the wall `wall`, for the room cell at (along, z or x). */
function wallCell(s: Storey, wall: Wall, along: number): [number, number] {
  switch (wall) {
    case 'north':
      return [along, -1];
    case 'south':
      return [along, s.sz];
    case 'west':
      return [-1, along];
    default:
      return [s.sx, along];
  }
}

/** Room cell `depth` cells in from the wall `wall` at `along`. */
function roomCell(s: Storey, wall: Wall, along: number, depth: number): [number, number] {
  switch (wall) {
    case 'north':
      return [along, depth];
    case 'south':
      return [along, s.sz - 1 - depth];
    case 'west':
      return [depth, along];
    default:
      return [s.sx - 1 - depth, along];
  }
}

const isPane = (m: number) => m === glass || m === warm || m === smoked;
const WALLS: readonly Wall[] = ['north', 'south', 'west', 'east'];

/** Runs of a wall that are solid, unglazed masonry from `y0` to `y1` along the whole run. */
function blankRuns(s: Storey, wall: Wall, y0: number, y1: number): Array<[number, number]> {
  const length = wall === 'north' || wall === 'south' ? s.sx : s.sz;
  const runs: Array<[number, number]> = [];
  let start = -1;
  for (let a = 0; a <= length; a++) {
    let blank = a < length;
    for (let y = y0; blank && y < y1; y++) {
      const [x, z] = wallCell(s, wall, a);
      const m = s.world(x, y, z);
      if (!m || isPane(m)) blank = false;
    }
    if (blank && start < 0) start = a;
    if (!blank && start >= 0) {
      runs.push([start, a]);
      start = -1;
    }
  }
  return runs;
}

/** Casings, stools, aprons and muntins at the glazing; base and crown mouldings on blank wall. */
function dressWalls(s: Storey, wainscot: number, blindDrop: number, curtains: boolean): void {
  /** Pane extent in the wall cell column at (wx, wz) from height y: [bottom, top) of the opening. */
  const paneSpan = (wx: number, y: number, wz: number): [number, number] => {
    let bottom = y, top = y;
    while (bottom > -4 && isPane(s.world(wx, bottom - 1, wz))) bottom--;
    while (top < 64 && isPane(s.world(wx, top, wz))) top++;
    return [bottom, top];
  };
  for (const wall of WALLS) {
    const length = wall === 'north' || wall === 'south' ? s.sx : s.sz;
    for (let a = 0; a < length; a++)
      for (let y = 0; y < 52; y++) {
        const [wx, wz] = wallCell(s, wall, a);
        const m = s.world(wx, y, wz);
        const [x, z] = roomCell(s, wall, a, 0);
        const [x2, z2] = roomCell(s, wall, a, 1);
        if (s.world(x, y, z)) continue;
        if (isPane(m)) {
          // Within two cells of the opening's edge the cell is the casing; inside it, a muntin grid.
          let edge = false;
          for (let k = -2; k <= 2 && !edge; k++)
            for (let j = -2; j <= 2 && !edge; j++) {
              const [px, pz] = wallCell(s, wall, a + k);
              const n = s.world(px, y + j, pz);
              if (!isPane(n)) edge = true;
            }
          if (edge) s.set(x, y, z, walnut);
          else if (a % 12 === 6 || y % 12 === 6) s.set(x, y, z, trim);
          // A linen roller blind drawn `blindDrop` of the way down the sash, with an oak bottom rail;
          // with `curtains`, a gathered cafe curtain on a brass rod across the lower part.
          if (!edge) {
            const [bottom, top] = paneSpan(wx, y, wz);
            const height = top - bottom;
            const blind = Math.max(bottom, top - Math.round(height * blindDrop));
            const rod = bottom + Math.round(height * 0.38);
            if (y > blind) s.set(x2, y, z2, cream);
            else if (y === blind) s.set(x2, y, z2, oak);
            else if (curtains && y === rod) s.set(x2, y, z2, brass);
            else if (curtains && y < rod) s.set(x2, y, z2, a % 3 === 0 ? trim : cream);
          }
          continue;
        }
        if (!m) continue;
        const above = s.world(wx, y + 1, wz);
        if (isPane(above)) {
          // Stone stool under the sash, two cells deep, and an apron under it.
          s.set(x, y, z, stone);
          s.set(x2, y, z2, stone);
          continue;
        }
        if (isPane(s.world(wx, y + 2, wz)) || isPane(s.world(wx, y + 3, wz))) {
          s.set(x, y, z, walnut);
          continue;
        }
        if (y < 3) s.set(x, y, z, walnut);
        else if (y === 3) s.set(x, y, z, oak);
        else if (wainscot && y < wainscot) s.set(x, y, z, y === wainscot - 1 || a % 15 === 0 || y === 4 ? walnut : oak);
        else if (wainscot && y === wainscot) {
          s.set(x, y, z, walnut);
          s.set(x2, y, z2, walnut);
        } else if (y === 49) s.set(x, y, z, trim);
        else if (y === 50 || y === 51) {
          s.set(x, y, z, trim);
          s.set(x2, y, z2, trim);
        }
      }
  }
}

/** Fluted cast-iron casing with a moulded base and a bracketed capital round a 40 cm column core. */
function dressColumn(s: Storey, x0: number, z0: number): void {
  for (let y = 0; y < 54; y++)
    for (let dz = -2; dz < 8; dz++)
      for (let dx = -2; dx < 8; dx++) {
        const ring = Math.max(-dx, -dz, dx - 5, dz - 5);
        if (ring < 1) continue;
        const along = dx < 0 || dx > 5 ? dz : dx;
        if (y < 4) {
          if (ring <= (y < 2 ? 2 : 1)) s.set(x0 + dx, y, z0 + dz, y === 1 ? brass : iron);
        } else if (y >= 46) {
          if (ring <= (y < 48 ? 1 : 2)) s.set(x0 + dx, y, z0 + dz, y === 47 ? brass : iron);
        } else if (ring === 1 && along % 2 === 0) s.set(x0 + dx, y, z0 + dz, iron);
      }
}

/** A pendant lamp under the ceiling: a brass rod up to the first solid cell, a cap and a lit shade. */
function pendant(s: Storey, x: number, z: number, drop = 40): void {
  let top = drop + 3;
  while (top < 60 && !s.world(x, top, z)) top++;
  if (top >= 60) return;
  for (let y = drop + 3; y < top; y++) s.set(x, y, z, brass);
  s.box(x - 1, drop + 2, z - 1, x + 2, drop + 3, z + 2, brass);
  s.box(x - 2, drop, z - 2, x + 3, drop + 2, z + 3, light);
}

/**
 * Nosed oak treads, balusters and walnut handrails on both outer strings, a panelled stringer wall
 * between the flights and a balustrade on the landing, over the 20 cm dog-leg of `CityBuilder.stairs`
 * whose first flight starts at local (x0, s0).
 */
function dressCommercialStair(s: Storey, x0: number, s0: number): void {
  const nose1 = (z: number) => 3 + Math.floor((z - s0) / 2);
  const nose2 = (z: number) => 60 - Math.floor((z - s0 - 5) / 2);
  for (let i = 0; i < 10; i++) {
    const z = s0 + 6 * i;
    for (let x = x0; x < x0 + 24; x++) for (let k = 0; k < 6; k++) if (i < 9) s.set(x, 3 + 3 * i, z + k, k === 0 ? walnut : oak);
    if (i > 0) for (let x = x0 + 27; x < x0 + 51; x++) for (let k = 0; k < 6; k++) s.set(x, 60 - 3 * i, z + k, k === 5 ? walnut : oak);
  }
  for (let z = s0 + 54; z < s0 + 87; z++) for (let x = x0; x < x0 + 51; x++) s.set(x, 30, z, z === s0 + 86 ? walnut : oak);
  // Balusters two to a tread and a walnut rail fourteen cells over the nosing line, on both edges of
  // each flight; under the slab of the storey above, the rail of the upper flight stops.
  const CEILING = 57;
  for (let z = s0; z < s0 + 60; z++) {
    const n1 = nose1(z), n2 = nose2(z);
    const tread = (z - s0) % 3 === 1;
    for (const x of [x0 + 1, x0 + 22]) {
      for (let y = n1 + 1; y < n1 + 14; y++) if (tread) s.set(x, y, z, y % 4 === 0 ? oak : walnut);
      s.set(x, n1 + 14, z, walnut);
      s.set(x, n1 + 15, z, walnut);
    }
    if (z > s0 + 5 && n2 + 15 < CEILING)
      for (const x of [x0 + 29, x0 + 49]) {
        for (let y = n2 + 1; y < n2 + 14; y++) if (tread) s.set(x, y, z, y % 4 === 0 ? oak : walnut);
        s.set(x, n2 + 14, z, walnut);
        s.set(x, n2 + 15, z, walnut);
      }
  }
  // Landing balustrade on its open south edge, a newel at each end.
  for (let x = x0; x < x0 + 51; x++) {
    if ((x - x0) % 3 === 1) for (let y = 31; y < 44; y++) s.set(x, y, s0 + 86, y % 4 === 0 ? oak : walnut);
    s.set(x, 44, s0 + 86, walnut);
    s.set(x, 45, s0 + 86, walnut);
  }
  for (const x of [x0, x0 + 48])
    for (let y = 0; y < 48; y++) for (let dx = 0; dx < 3; dx++) for (let dz = 84; dz < 87; dz++) s.set(x + dx, y, s0 + dz, y > 44 ? brass : y % 12 === 0 ? oak : walnut);
  // The 20 cm post under the landing, cased as a panelled newel: an oak plinth, sunk panels on each
  // face between walnut stiles, and a moulded oak cap under the landing.
  const px = x0 + 33, pz = s0 + 81;
  for (let y = 0; y < 30; y++)
    for (let dz = -2; dz < 8; dz++)
      for (let dx = -2; dx < 8; dx++) {
        const ring = Math.max(-dx, -dz, dx - 5, dz - 5);
        if (ring < 1) continue;
        const along = dx < 0 || dx > 5 ? dz : dx;
        if (y < 4 || y >= 26) {
          if (ring <= (y < 2 || y >= 28 ? 2 : 1)) s.set(px + dx, y, pz + dz, oak);
        } else if (ring === 1) s.set(px + dx, y, pz + dz, along <= 0 || along >= 5 || y < 6 || y >= 24 || y === 15 ? walnut : oak);
      }
}

/** A balustrade round the well of the flight from the storey below, open where that flight arrives. */
function wellBalustrade(s: Storey, x0: number, s0: number): void {
  const east = x0 + 51, south = s0 + 87;
  for (let z = s0 + 6; z < south + 1; z++) {
    if ((z - s0) % 3 === 0) for (let y = 0; y < 14; y++) s.set(east, y, z, y % 4 === 0 ? oak : walnut);
    s.set(east, 14, z, walnut);
    s.set(east, 15, z, walnut);
  }
  for (let x = x0; x <= east; x++) {
    if ((x - x0) % 3 === 0) for (let y = 0; y < 14; y++) s.set(x, y, south, y % 4 === 0 ? oak : walnut);
    s.set(x, 14, south, walnut);
    s.set(x, 15, south, walnut);
  }
}

/** A round marble cafe table on an iron pedestal with two bentwood chairs, centred on (cx, cz). */
function cafeTable(s: Storey, cx: number, cz: number, chair = oak): void {
  for (let dz = -4; dz <= 4; dz++)
    for (let dx = -4; dx <= 4; dx++) {
      const r = Math.hypot(dx, dz);
      if (r <= 4.3) s.set(cx + dx, 11, cz + dz, r > 3.4 ? walnut : stone);
    }
  for (let y = 1; y < 11; y++) s.set(cx, y, cz, iron);
  for (let k = -2; k <= 2; k++) {
    s.set(cx + k, 0, cz, iron);
    s.set(cx, 0, cz + k, iron);
  }
  s.box(cx - 1, 9, cz - 1, cx + 2, 10, cz + 2, iron);
  sideChair(s.c, cx - 12, s.y0, cz - 3, 'east', chair);
  sideChair(s.c, cx + 6, s.y0, cz - 3, 'west', chair);
}

const CAFE_FOOTPRINT = [-13, -5, 14, 6] as const;

/** Bread, rolls and pastries on a shelf or in a case: loaves, rolls, croissants and baguettes. */
function breads(s: Storey, x0: number, x1: number, y: number, z0: number, z1: number, seed: number): void {
  for (let x = x0; x < x1; x += 4)
    for (let z = z0; z < z1; z += 4) {
      const kind = Math.floor(hash3(x, y, z, seed) * 4);
      if (kind === 0) s.box(x, y, z, x + 3, y + 2, z + 2, ochre);
      else if (kind === 1) {
        s.box(x, y, z, x + 2, y + 1, z + 2, amber);
        s.set(x, y + 1, z, ochre);
      } else if (kind === 2) {
        s.box(x, y, z, x + 3, y + 1, z + 1, cream);
        s.set(x + 1, y + 1, z, ochre);
      } else s.box(x, y, z, Math.min(x1, x + 4), y + 1, z + 1, amber);
    }
}

/**
 * A shop counter `x0..x1` long whose customer face is toward +z (`south`) or -z: a panelled walnut
 * front on a black plinth, a marble top and, on `show`, a brass-framed glass case of goods.
 */
function counter(s: Storey, x0: number, x1: number, z0: number, face: 'north' | 'south', show: 'bread' | 'deli' | 'tea' | 'none', body = walnut): void {
  const z1 = z0 + 9;
  const front = face === 'south' ? z1 - 1 : z0;
  for (let x = x0; x < x1; x++)
    for (let z = z0; z < z1; z++)
      for (let y = 0; y < 14; y++) {
        const plinth = y < 2 && z === front;
        const stile = (x - x0) % 12 === 0 || x === x1 - 1 || y === 2 || y === 13 || y === 8;
        s.set(x, y, z, plinth ? black : z === front && stile ? (body === walnut ? oak : brass) : body);
      }
  s.box(x0 - 1, 14, z0 - 1, x1 + 1, 15, z1 + 1, stone);
  if (show === 'none') return;
  const c0 = x0 + 2, c1 = x1 - 2, cz0 = z0 + 1, cz1 = z1 - 1;
  for (let x = c0; x < c1; x++)
    for (let z = cz0; z < cz1; z++)
      for (let y = 15; y < 23; y++) {
        const edge = x === c0 || x === c1 - 1;
        const outer = z === cz0 || z === cz1 - 1;
        if (y === 22 || (outer && (edge || y === 15))) s.set(x, y, z, brass);
        else if (y === 22 || outer || edge) s.set(x, y, z, glass);
      }
  for (let x = c0 + 1; x < c1 - 1; x++) for (let z = cz0 + 1; z < cz1 - 1; z++) s.set(x, 18, z, glass);
  if (show === 'bread') {
    breads(s, c0 + 1, c1 - 2, 15, cz0 + 1, cz1 - 2, x0);
    breads(s, c0 + 1, c1 - 2, 19, cz0 + 1, cz1 - 2, x0 + 7);
  } else {
    const goods = show === 'deli' ? [terracotta, red, gold, cream] : [mint, pine, ochre, brass];
    for (const y of [15, 19])
      for (let x = c0 + 1; x < c1 - 2; x += 3)
        for (let z = cz0 + 1; z < cz1 - 2; z += 3) s.box(x, y, z, x + 2, y + 2, z + 2, goods[Math.floor(hash3(x, y, z, 5) * goods.length)]);
  }
}

/**
 * A freestanding back counter along x from `x0` to `x1` at `z0`, 10 cells deep, served from +z:
 * panelled base cabinets with a marble top, a tiled splashback screen, two shelves of goods and, on
 * `machine`, an espresso machine with brass group heads and cups.
 */
function backCounter(s: Storey, x0: number, x1: number, z0: number, goods: 'bread' | 'jars' | 'tins' | 'tea', machine: boolean): void {
  for (let x = x0; x < x1; x++) {
    for (let y = 0; y < 13; y++)
      for (let z = z0 + 2; z < z0 + 10; z++) {
        const face = z === z0 + 9;
        const stile = (x - x0) % 10 === 0 || x === x1 - 1 || y === 12 || y === 1;
        s.set(x, y, z, y < 1 && face ? black : face && stile ? oak : walnut);
      }
    for (let z = z0 + 1; z < z0 + 11; z++) s.set(x, 13, z, stone);
    // The screen: walnut-backed, tiled on the serving side, with two open shelves.
    // The customers' side of the screen is panelled: oak stiles and rails round sunk walnut panels.
    for (let y = 0; y < 44; y++) {
      const stile = (x - x0) % 12 === 0 || x === x1 - 1 || y < 3 || y === 22 || y > 40;
      s.set(x, y, z0, walnut);
      if (stile) s.set(x, y, z0 - 1, oak);
    }
    for (let y = 14; y < 30; y++) s.set(x, y, z0 + 1, (Math.floor(x / 2) + Math.floor(y / 2)) % 2 ? cream : trim);
    for (const y of [32, 41]) for (let z = z0 + 1; z < z0 + 5; z++) s.set(x, y, z, oak);
    s.set(x, 44, z0, oak);
  }
  for (const x of [x0, x1 - 1]) for (let y = 14; y < 44; y++) for (let z = z0 + 1; z < z0 + 5; z++) s.set(x, y, z, walnut);
  for (const y of [33, 42])
    for (let x = x0 + 2; x < x1 - 3; x += 3) {
      const r = hash3(x, y, x0, 9);
      if (goods === 'bread') {
        for (const [dx, dz, dy] of [[0, 1, 0], [1, 1, 0], [0, 2, 0], [1, 2, 0], [0, 1, 1]]) if (dy === 0 || r > 0.3) s.set(x + dx, y + dy, z0 + dz, (dx + dz + dy) % 2 ? amber : ochre);
      } else {
        const colour = goods === 'jars' ? (r < 0.5 ? glass : warm) : goods === 'tea' ? [red, mint, gold, black][Math.floor(r * 4)] : [red, gold, mint, cream, terracotta][Math.floor(r * 5)];
        const tall = goods === 'tins' ? 3 : 4;
        s.box(x, y, z0 + 1, x + 2, y + tall, z0 + 3, colour);
        if (goods !== 'tins') s.box(x, y + tall, z0 + 1, x + 2, y + tall + 1, z0 + 3, goods === 'jars' ? brass : gold);
      }
    }
  if (machine) {
    const m0 = ((x0 + x1) >> 1) - 5;
    for (let x = m0; x < m0 + 10; x++)
      for (let y = 14; y < 23; y++)
        for (let z = z0 + 2; z < z0 + 9; z++) {
          const front = z === z0 + 8;
          const group = front && y >= 16 && y < 18 && (x - m0) % 4 === 2;
          s.set(x, y, z, group ? brass : y === 22 ? brass : front && y === 20 ? light : steel);
        }
    for (let x = m0 + 1; x < m0 + 9; x += 2) s.set(x, 23, z0 + 4, cream);
  }
}

/**
 * A framed painting `width` by `height` cells on a wall, the canvas one cell proud and the moulded
 * frame two: walnut outer moulding, a brass bead, and a composed scene by `subject`.
 */
function framedPainting(s: Storey, wall: Wall, a0: number, y0: number, width: number, height: number, subject: number): void {
  const put = (a: number, y: number, depth: number, m: number) => {
    const [x, z] = roomCell(s, wall, a, depth);
    s.set(x, y, z, m);
  };
  // The picture's own left-to-right runs along the wall as seen from inside the room.
  const mirror = wall === 'north' || wall === 'east';
  for (let i = 0; i < width; i++)
    for (let j = 0; j < height; j++) {
      const a = a0 + (mirror ? width - 1 - i : i), y = y0 + j;
      const ring = Math.min(i, j, width - 1 - i, height - 1 - j);
      if (ring === 0) {
        put(a, y, 0, walnut);
        put(a, y, 1, walnut);
        continue;
      }
      if (ring === 1) {
        put(a, y, 0, brass);
        continue;
      }
      put(a, y, 0, scene(subject, (i - 2) / (width - 4), (j - 2) / (height - 4), i, j));
    }
}

/** One cell of a small painted scene at (u, v), both 0..1, v up. */
function scene(subject: number, u: number, v: number, i: number, j: number): number {
  switch (subject % 4) {
    case 0: {
      // Bay at evening: sky, sun, a far shore, the water and a sail.
      const sail = Math.abs(u - 0.32) < (0.62 - v) * 0.5 && v > 0.3 && v < 0.62 && u > 0.32 - 0.12;
      if (sail && u <= 0.32) return cream;
      if (Math.abs(u - 0.33) < 0.05 && v > 0.22 && v <= 0.3) return walnut;
      if (Math.hypot(u - 0.72, v - 0.74) < 0.1) return gold;
      if (v > 0.62) return v > 0.85 ? mint : ochre;
      if (v > 0.5) return u > 0.5 ? olive : pine;
      return (i + 2 * j) % 7 === 0 ? cream : slate;
    }
    case 1: {
      // Hills and a red-roofed farmhouse under a pale sky.
      const ridge = 0.55 + 0.12 * Math.sin(u * 5.5);
      const near = 0.32 + 0.08 * Math.cos(u * 4 + 1);
      if (u > 0.58 && u < 0.78 && v > near && v < near + 0.16) return v > near + 0.11 ? red : cream;
      if (v < near) return Math.abs(v - (0.2 - 0.3 * (u - 0.5))) < 0.05 ? ochre : olive;
      if (v < ridge) return pine;
      return v > 0.85 ? mint : cream;
    }
    case 2: {
      // Still life: a mint vase of red and gold flowers and fruit on a table, a dark ground.
      if (v < 0.22) return v < 0.18 ? walnut : oak;
      if (Math.hypot(u - 0.42, (v - 0.34) * 1.3) < 0.14) return mint;
      if (Math.abs(u - 0.42) < 0.03 && v < 0.62) return pine;
      if (Math.hypot(u - 0.36, v - 0.68) < 0.07) return red;
      if (Math.hypot(u - 0.5, v - 0.72) < 0.07) return gold;
      if (Math.hypot(u - 0.42, v - 0.8) < 0.06) return red;
      if (Math.hypot(u - 0.75, v - 0.27) < 0.07) return ochre;
      if (Math.hypot(u - 0.86, v - 0.26) < 0.06) return red;
      return black;
    }
    default: {
      // A red bridge tower and its cables across the strait, under fog.
      const tower = Math.abs(u - 0.3) < 0.04 || Math.abs(u - 0.42) < 0.04;
      if (tower && v > 0.25 && v < 0.85 && u > 0.24 && u < 0.48) return red;
      if (u > 0.24 && u < 0.48 && (Math.abs(v - 0.62) < 0.025 || Math.abs(v - 0.8) < 0.025)) return red;
      const cable = 0.84 - 0.9 * (u - 0.44) * (1.4 - u);
      if (u > 0.44 && Math.abs(v - cable) < 0.025) return red;
      if (Math.abs(v - 0.38) < 0.025) return red;
      if (v < 0.3) return (i + j) % 6 === 0 ? cream : slate;
      return v > 0.7 ? cream : trim;
    }
  }
}

/** Hang paintings at eye level along every blank run of wall at least `minimum` cells long. */
function hangPaintings(s: Storey, walls: readonly Wall[], seed: number, minimum = 14, limit = 99): number {
  let hung = 0;
  for (const wall of walls)
    for (const [r0, r1] of blankRuns(s, wall, 14, 46)) {
      const length = r1 - r0 - 6;
      if (length < minimum) continue;
      const count = Math.max(1, Math.floor(length / 34));
      const width = Math.min(30, Math.floor(length / count) - 6);
      if (width < minimum - 2) continue;
      for (let k = 0; k < count && hung < limit; k++) {
        const a0 = r0 + 3 + Math.floor(((k + 0.5) * length) / count - width / 2) + 3;
        const [x, z] = roomCell(s, wall, a0, 0);
        const [x1, z1] = roomCell(s, wall, a0 + width - 1, 1);
        if (!s.free(Math.min(x, x1), Math.min(z, z1), Math.max(x, x1) + 1, Math.max(z, z1) + 1)) continue;
        const height = Math.round(width * 0.8);
        framedPainting(s, wall, a0, 31 - (height >> 1), width, Math.min(26, height), seed + hung++);
      }
    }
  return hung;
}

/** A stone plinth bearing a sculpture: a bronze abstract, a marble bust or stacked iron rings. */
function pedestal(s: Storey, cx: number, cz: number, kind: number): void {
  s.box(cx - 4, 0, cz - 4, cx + 4, 2, cz + 4, stone);
  s.box(cx - 3, 2, cz - 3, cx + 3, 15, cz + 3, cream);
  s.box(cx - 4, 15, cz - 4, cx + 4, 16, cz + 4, stone);
  switch (kind % 3) {
    case 0:
      for (let y = 16; y < 26; y++) {
        const r = 2 + Math.round(1.5 * Math.sin((y - 16) * 0.6));
        for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) if (dx * dx + dz * dz <= r * r) s.set(cx + dx, y, cz + dz, brass);
      }
      break;
    case 1:
      s.box(cx - 3, 16, cz - 2, cx + 4, 19, cz + 2, stone);
      s.box(cx - 1, 19, cz - 1, cx + 2, 20, cz + 1, stone);
      for (let y = 20; y < 26; y++) {
        const r = y < 22 || y > 24 ? 1.5 : 2.2;
        for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) if (dx * dx + dz * dz <= r * r) s.set(cx + dx, y, cz + dz, stone);
      }
      break;
    default:
      for (let ring = 0; ring < 3; ring++) {
        const y = 16 + ring * 4, r = 3 - ring * 0.7;
        for (let h = y; h < y + 3; h++)
          for (let dz = -3; dz <= 3; dz++)
            for (let dx = -3; dx <= 3; dx++) {
              const d = Math.hypot(dx, dz);
              if ((d <= r && d >= r - 1.2) || (dx === 0 && dz === 0)) s.set(cx + dx, h, cz + dz, ring === 1 ? brass : iron);
            }
      }
      // The spindle threads the three rings together.
      for (let y = 16; y < 27; y++) s.set(cx, y, cz, iron);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) s.set(cx + dx, 21, cz + dz, brass);
  }
}

/** A slatted gallery bench along x, `length` cells, on iron legs. */
function bench(s: Storey, x0: number, cz: number, length: number): void {
  for (const x of [x0 + 1, x0 + length - 3])
    for (let y = 0; y < 6; y++) for (let dz = -3; dz <= 3; dz++) if (y === 5 || Math.abs(dz) === 3) s.box(x, y, cz + dz, x + 2, y + 1, cz + dz + 1, iron);
  for (let dz = -3; dz <= 3; dz++) s.box(x0, 6, cz + dz, x0 + length, 7, cz + dz + 1, dz % 2 ? walnut : oak);
}

/** A freestanding display wall along z, plastered, with a painting on each face. */
function displayWall(s: Storey, cx: number, z0: number, length: number, seed: number): void {
  s.box(cx - 1, 0, z0, cx + 2, 2, z0 + length, walnut);
  s.box(cx - 1, 2, z0, cx + 2, 40, z0 + length, cream);
  s.box(cx - 2, 40, z0 - 1, cx + 3, 41, z0 + length + 1, walnut);
  const width = Math.min(26, length - 8), a0 = z0 + ((length - width) >> 1);
  for (const side of [-1, 1]) {
    const face = side < 0 ? cx - 2 : cx + 2;
    for (let i = 0; i < width; i++)
      for (let j = 0; j < 20; j++) {
        const ring = Math.min(i, j, width - 1 - i, 19 - j);
        const z = a0 + (side < 0 ? width - 1 - i : i), y = 20 + j;
        if (ring === 0) {
          s.set(face, y, z, walnut);
          s.set(face + side, y, z, walnut);
        } else s.set(face, y, z, ring === 1 ? brass : scene(seed + (side < 0 ? 0 : 1), (i - 2) / (width - 4), (j - 2) / 16, i, j));
      }
  }
}

/** A tiered produce stand of crates, x0..x0+length along x, the low side toward +z. */
function produceStand(s: Storey, x0: number, z0: number, length: number): void {
  const fruit = [red, olive, ochre, gold, terracotta, pine];
  for (let tier = 0; tier < 3; tier++) {
    const z = z0 + (2 - tier) * 5, y = tier * 5;
    for (let x = x0; x < x0 + length; x += 8) {
      const colour = fruit[Math.floor(hash3(x, tier, z0, 3) * fruit.length)];
      // Each tier's crates stand on a walnut stand that reaches the floor.
      for (let dx = 0; dx < 7; dx++) for (let dz = 0; dz < 5; dz++) for (let h = 0; h < y; h++) if (dx === 0 || dx === 6 || dz === 4 || h === 0) s.set(x + dx, h, z + dz, walnut);
      for (let dx = 0; dx < 7; dx++)
        for (let dz = 0; dz < 5; dz++)
          for (let h = 0; h < 5; h++) {
            const side = dx === 0 || dx === 6 || dz === 0 || dz === 4;
            if (h < 4) s.set(x + dx, y + h, z + dz, side ? (h % 2 ? oak : walnut) : walnut);
            else if (!side) s.set(x + dx, y + h, z + dz, (dx + dz) % 3 === 0 ? colour : colour === red ? terracotta : colour);
          }
    }
  }
}

/** A tea table lacquered red with four round stools. */
function teaTable(s: Storey, cx: number, cz: number): void {
  for (let dz = -5; dz <= 5; dz++)
    for (let dx = -5; dx <= 5; dx++) {
      const r = Math.hypot(dx, dz);
      if (r <= 5.2) s.set(cx + dx, 10, cz + dz, r > 4.3 ? brass : red);
    }
  for (const [dx, dz] of [[-3, -3], [3, -3], [-3, 3], [3, 3]]) for (let y = 0; y < 10; y++) s.set(cx + dx, y, cz + dz, walnut);
  s.box(cx - 1, 11, cz - 1, cx + 1, 13, cz + 1, cream);
  s.set(cx + 1, 11, cz, mint);
  for (const [dx, dz] of [[-9, 0], [9, 0], [0, -9], [0, 9]]) {
    for (let y = 0; y < 6; y++) for (const [ex, ez] of [[-1, -1], [1, 1], [-1, 1], [1, -1]]) if (y < 5) s.set(cx + dx + ex, y, cz + dz + ez, walnut);
    for (let ez = -2; ez <= 2; ez++) for (let ex = -2; ex <= 2; ex++) if (ex * ex + ez * ez <= 5) s.set(cx + dx + ex, 5, cz + dz + ez, red);
  }
}

/** A run of open shelving against a blank wall: oak boards on walnut uprights, filled with goods. */
function shelving(s: Storey, wall: Wall, a0: number, a1: number, goods: 'books' | 'jars' | 'produce' | 'tins'): void {
  const put = (a: number, y: number, depth: number, m: number) => {
    const [x, z] = roomCell(s, wall, a, depth);
    s.set(x, y, z, m);
  };
  for (let a = a0; a < a1; a++) {
    const upright = (a - a0) % 15 === 0 || a === a1 - 1;
    for (let y = 0; y < 44; y++) for (let d = 0; d < 6; d++) if (upright || (y % 11 === 1 && d > 0) || d === 0) put(a, y, d, upright ? walnut : d === 0 ? walnut : oak);
    if (upright) continue;
    for (const shelf of [2, 13, 24, 35]) {
      const r = hash3(a, shelf, a0, 21);
      if (goods === 'books') {
        const tall = 6 + Math.floor(r * 4);
        const colour = [red, pine, slate, ochre, walnut, mint, black, terracotta][Math.floor(r * 8)];
        if (r < 0.92) for (let y = shelf; y < shelf + tall; y++) for (let d = 1; d < 5; d++) put(a, y, d, colour);
      } else if (goods === 'produce') {
        const colour = [red, olive, ochre, gold, terracotta][Math.floor(hash3(Math.floor(a / 5), shelf, a0, 4) * 5)];
        for (let d = 1; d < 5; d++) put(a, shelf, d, (a + d) % 4 === 0 ? walnut : colour);
        if ((a + shelf) % 2) put(a, shelf + 1, 2, colour);
      } else if ((a - a0) % 3 !== 0) {
        const colour = goods === 'jars' ? (r < 0.6 ? glass : warm) : [red, gold, mint, cream, terracotta][Math.floor(r * 5)];
        const tall = goods === 'jars' ? 5 : 4;
        for (let y = shelf; y < shelf + tall; y++) for (let d = 2; d < 5; d++) put(a, y, d, colour);
        if (goods === 'jars') for (let d = 2; d < 5; d++) put(a, shelf + tall, d, brass);
      }
    }
  }
}

/** The largest blank run on any wall at least `length` long whose floor strip `depth` deep is free. */
function wallSpot(s: Storey, walls: readonly Wall[], length: number, depth: number, top: number): { wall: Wall; a0: number } | null {
  for (const wall of walls)
    for (const [r0, r1] of blankRuns(s, wall, 0, top)) {
      for (let a0 = r0 + 2; a0 + length <= r1 - 2; a0 += 3) {
        const [x, z] = roomCell(s, wall, a0, 0);
        const [x1, z1] = roomCell(s, wall, a0 + length - 1, depth - 1);
        const rect: Rect = [Math.min(x, x1), Math.min(z, z1), Math.max(x, x1) + 1, Math.max(z, z1) + 1];
        if (s.free(...rect)) {
          s.take(...rect);
          return { wall, a0 };
        }
      }
    }
  return null;
}

/** Every free spot for a piece `w` by `d` cells on a grid, scanned from the room's centre outward. */
function floorSpots(s: Storey, w: number, d: number, count: number, margin = 6): Array<[number, number]> {
  const spots: Array<[number, number]> = [];
  const candidates: Array<[number, number, number]> = [];
  for (let z = margin; z + d <= s.sz - margin; z += 6)
    for (let x = margin; x + w <= s.sx - margin; x += 6) candidates.push([Math.hypot(x + w / 2 - s.sx / 2, z + d / 2 - s.sz / 2), x, z]);
  candidates.sort((a, b) => a[0] - b[0]);
  for (const [, x, z] of candidates) {
    if (spots.length >= count) break;
    if (!s.free(x - 3, z - 3, x + w + 3, z + d + 3)) continue;
    s.take(x - 3, z - 3, x + w + 3, z + d + 3);
    spots.push([x, z]);
  }
  return spots;
}

function drawShopStorey(c: FineCarver, lot: CommercialLot, plan: InteriorPlan, level: number): void {
  const s = new Storey(c, 60 * level);
  const L = (metres: number) => cells(metres - 0.4);
  const { sx, sz } = s;
  // ---- Areas kept clear: the stair and its approaches and the street doors.
  if (plan.deep) s.take(0, 0, L(4.6), L(8.2));
  if (level === 0)
    for (const { side, at } of plan.doors) {
      const along = side === 'north' || side === 'south' ? L(at - lot.x) : L(at - lot.z);
      const lo = along - 22, hi = along + 22;
      if (side === 'north') s.take(lo, 0, hi, 54);
      else if (side === 'south') s.take(lo, sz - 54, hi, sz);
      else if (side === 'west') s.take(0, lo, 54, hi);
      else s.take(sx - 54, lo, sx, hi);
    }
  for (const [px, pz] of plan.columns) s.take(L(px - lot.x) - 9, L(pz - lot.z) - 9, L(px - lot.x) + 9, L(pz - lot.z) + 9);

  // Only the gallery furnishes its upper floors, as more gallery.
  const trade = shopTrade(lot);
  // A gallery keeps its blinds drawn for the paintings; elsewhere they are half down over cafe curtains.
  const gallery = trade === 'gallery';
  dressWalls(s, gallery || trade === 'tea' ? 14 : 0, gallery ? 1 : 0.4, !gallery);
  for (const [px, pz] of plan.columns) dressColumn(s, L(px - lot.x - 0.2), L(pz - lot.z - 0.2));
  const seed = lot.id * 7 + level;

  switch (trade) {
    case 'bakery':
    case 'cafe':
    case 'roastery':
    case 'deli':
    case 'tea':
    case 'market': {
      // The counter and the back bar behind it stand as an island where the floor allows (shop
      // walls are glazed bay to bay); tables fill the rest of the floor.
      const goods = trade === 'tea' ? 'tea' : trade === 'deli' || trade === 'market' ? 'tins' : trade === 'roastery' ? 'jars' : 'bread';
      const show = trade === 'tea' ? 'tea' : trade === 'deli' ? 'deli' : trade === 'market' ? 'none' : 'bread';
      // The longest island the floor takes, round the stair, the door approaches and the columns.
      let spot: [number, number] | undefined, length = 0;
      for (const margin of [8, 4])
        for (const run of [66, 54, 42, 33])
          if (!spot && run <= sx - 48) [spot] = floorSpots(s, (length = run), 34, 1, margin);
      if (spot) {
        const [x, z] = spot;
        backCounter(s, x, x + length, z, goods, trade === 'cafe' || trade === 'roastery' || trade === 'bakery');
        counter(s, x + 6, x + length - 6, z + 25, 'south', show, trade === 'tea' ? red : walnut);
      }
      if (trade === 'market') {
        for (const [x, z] of floorSpots(s, 32, 15, 3)) produceStand(s, x, z, 32);
        const shelf = wallSpot(s, ['east', 'west', 'north', 'south'], 60, 8, 46);
        if (shelf) shelving(s, shelf.wall, shelf.a0, shelf.a0 + 60, 'produce');
      } else if (trade === 'tea') {
        for (const [x, z] of floorSpots(s, 22, 22, 4)) teaTable(s, x + 11, z + 11);
        const shelf = wallSpot(s, ['east', 'west', 'north', 'south'], 45, 8, 46);
        if (shelf) shelving(s, shelf.wall, shelf.a0, shelf.a0 + 45, 'jars');
      } else {
        const [w, d] = [CAFE_FOOTPRINT[2] - CAFE_FOOTPRINT[0], CAFE_FOOTPRINT[3] - CAFE_FOOTPRINT[1]];
        for (const [x, z] of floorSpots(s, w, d, trade === 'cafe' ? 5 : 3)) cafeTable(s, x - CAFE_FOOTPRINT[0], z - CAFE_FOOTPRINT[1], trade === 'deli' ? red : oak);
        if (trade === 'deli' || trade === 'roastery') {
          const shelf = wallSpot(s, ['east', 'west', 'north', 'south'], 45, 8, 46);
          if (shelf) shelving(s, shelf.wall, shelf.a0, shelf.a0 + 45, trade === 'deli' ? 'tins' : 'jars');
        }
      }
      hangPaintings(s, WALLS, seed, 14, 4);
      break;
    }
    case 'gallery': {
      // Freestanding display walls down the middle, plinths beside them, a bench, and the walls hung.
      const cx = sx >> 1;
      for (let z = L(9); z + 40 < sz - 20; z += 66)
        if (s.free(cx - 4, z - 2, cx + 5, z + 42)) {
          displayWall(s, cx, z, 40, seed + z);
          s.take(cx - 4, z - 2, cx + 5, z + 42);
        }
      let k = 0;
      for (const [x, z] of floorSpots(s, 9, 9, 3, 18)) pedestal(s, x + 4, z + 4, seed + k++);
      for (const [x, z] of floorSpots(s, 30, 8, 1, 12)) bench(s, x, z + 4, 30);
      hangPaintings(s, WALLS, seed, 12);
      break;
    }
  }
  for (let x = 30; x < sx - 20; x += 45) for (let z = 30; z < sz - 20; z += 45) if (!plan.deep || x > L(4.8) || z > L(8.4)) pendant(s, x, z);
}
