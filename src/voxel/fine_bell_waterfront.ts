/**
 * Bell Hall, the Embarcadero sawtooth cannery and Pier 8 at 1/15 m (6.67 cm), one brick course per cell.
 *
 * Every piece is a dense template built once in its own frame and placed by `place`: u runs across the
 * face to the viewer's right, y is up and d runs outward from a plan centre. Quarter turns about that
 * centre put the same template on the other faces, so the four clock faces, the four copper roof faces,
 * the four arcade quarters and the repeated pier bents each keep one volume on the GPU. Copy on write
 * separates a placement from its template only when a blast changes its cells.
 *
 * The 20 cm world under each piece is left in place: it carries collision, the structural members and
 * the collapse tiers. A template covers every coarse face it hides by at least one fine cell, so no
 * coarse face is coplanar with a fine one, and each template touches the solid it rests on, so its
 * cells are anchored and fall away when that structure breaks.
 */
import { VoxelMat } from '../shared/v4_protocol';
import { yieldFilledCells, type ArchitecturalDetail, type ArchitecturalKind, type QuarterTurns } from './architectural_detail';
import {
  CityBuilder,
  air,
  black,
  brass,
  brick,
  clay,
  concrete,
  cream,
  glass,
  iron,
  light,
  mint,
  oak,
  ochre,
  red,
  slate,
  smoked,
  steel,
  stone,
  terracotta,
  tile,
  trim,
  walnut,
  warm,
} from './city_construction';
import { hash3 } from './noise';
import { VoxelVolume } from './sculpt';
import { point, snap, surfaceElevation, industrialEntry, street, type Parcel } from './city_survey';

const CELLS = 15;
const CELL = 1 / CELLS;
const enamel: number = VoxelMat.CableCarCream;
const gilt: number = VoxelMat.CybercabGold;
const algae: number = VoxelMat.FoliageDeep;
const weed: number = VoxelMat.FoliageOlive;

/** Interiors, props and pier members are not drawn past these camera distances, metres. */
const INTERIOR_CULL_M = 40;
const PROP_CULL_M = 40;
const PIER_CULL_M = 360;
const CRANE_CULL_M = 360;
const CANOPY_CULL_M = 360;
const ROOF_CULL_M = 360;
/** Enclosed flights can drop out before the rooftop enclosure. */
const STAIR_CULL_M = 32;
const STAIR_HOUSE_CULL_M = 360;
const BELL_INTERIOR_CULL_M = 32;
const CANNERY_FLIGHT_CULL_M = 28;
const CRANE_ACCESS_CULL_M = 360;

// ------------------------------------------------------------------------------------ templates

/** A dense volume addressed in metres of its own frame: cell (i, j, k) has its centre at (u(i), y(j), d(k)). */
class Template {
  readonly volume: VoxelVolume;
  constructor(
    readonly u0: number,
    readonly y0: number,
    readonly d0: number,
    sx: number,
    sy: number,
    sz: number
  ) {
    this.volume = new VoxelVolume(sx, sy, sz, CELL);
  }

  static span(u0: number, u1: number, y0: number, y1: number, d0: number, d1: number) {
    return new Template(u0, y0, d0, Math.round((u1 - u0) * CELLS), Math.round((y1 - y0) * CELLS), Math.round((d1 - d0) * CELLS));
  }

  get sx() {
    return this.volume.sx;
  }
  get sy() {
    return this.volume.sy;
  }
  get sz() {
    return this.volume.sz;
  }
  u(i: number) {
    return this.u0 + (i + 0.5) * CELL;
  }
  y(j: number) {
    return this.y0 + (j + 0.5) * CELL;
  }
  d(k: number) {
    return this.d0 + (k + 0.5) * CELL;
  }
  /** First cell whose centre lies at or past the given coordinate. */
  i(u: number) {
    return Math.max(0, Math.min(this.sx, Math.round((u - this.u0) * CELLS)));
  }
  j(y: number) {
    return Math.max(0, Math.min(this.sy, Math.round((y - this.y0) * CELLS)));
  }
  k(d: number) {
    return Math.max(0, Math.min(this.sz, Math.round((d - this.d0) * CELLS)));
  }
  set(i: number, j: number, k: number, m: number) {
    this.volume.setVoxel(i, j, k, m);
  }
  get(i: number, j: number, k: number) {
    return this.volume.getVoxel(i, j, k);
  }
  /** Cells whose centres lie in the metre box [u0, u1) x [y0, y1) x [d0, d1). */
  box(u0: number, y0: number, d0: number, u1: number, y1: number, d1: number, m: number | ((i: number, j: number, k: number) => number)) {
    const i1 = this.i(u1),
      j1 = this.j(y1),
      k1 = this.k(d1);
    for (let k = this.k(d0); k < k1; k++)
      for (let j = this.j(y0); j < j1; j++)
        for (let i = this.i(u0); i < i1; i++) this.set(i, j, k, typeof m === 'number' ? m : m(i, j, k));
  }
  /** Solid count, for the report. */
  get solid() {
    return this.volume.solidCount;
  }
}

/** Placement statistics for the build log and the QA report. */
export const fineBellWaterfrontStatistics = { templates: new Set<VoxelVolume>(), placements: 0, templateBytes: 0, placedBytes: 0 };

interface Placement {
  turn?: QuarterTurns;
  cullDistanceM?: number;
  shared?: boolean;
  elevation?: number;
  houseId?: number;
}

/** Place a template about a plan centre (survey metres); turn t takes u, d to world (X, Z) by
 * t0 (u, d), t1 (d, -u), t2 (-u, -d), t3 (-d, u), the same lattice turn the renderer applies. */
function place(b: CityBuilder, t: Template, kind: ArchitecturalKind, centre: [number, number], options: Placement = {}) {
  const turn = options.turn ?? 0;
  const u1 = t.u0 + t.sx * CELL,
    d1 = t.d0 + t.sz * CELL;
  const [cx, cz] = centre;
  const [x, z] =
    turn === 0 ? [cx + t.u0, cz + t.d0] : turn === 1 ? [cx + t.d0, cz - u1] : turn === 2 ? [cx - u1, cz - d1] : [cx - d1, cz + t.u0];
  const lattice = (m: number) => Math.round(m * CELLS) / CELLS;
  const detail: ArchitecturalDetail = { kind, origin: point(lattice(x), t.y0 + (options.elevation ?? 0), lattice(z)), volume: t.volume };
  if (options.houseId !== undefined) detail.houseId = options.houseId;
  if (turn) detail.quarterTurns = turn;
  if (options.cullDistanceM !== undefined) detail.cullDistanceM = options.cullDistanceM;
  if (options.shared) detail.shared = true;
  b.world.architecturalDetails.push(detail);
  const statistics = fineBellWaterfrontStatistics;
  if (!statistics.templates.has(t.volume)) {
    statistics.templates.add(t.volume);
    statistics.templateBytes += t.volume.data.length;
  }
  statistics.placements++;
  statistics.placedBytes += t.volume.data.length;
  return detail;
}

/** Place a template that no other detail places, clearing its cells that earlier details already fill. */
function placeOwn(b: CityBuilder, t: Template, kind: ArchitecturalKind, centre: [number, number], options: Placement = {}) {
  const details = b.world.architecturalDetails;
  const detail = place(b, t, kind, centre, options);
  yieldFilledCells(detail, details.slice(0, -1));
  return detail;
}

/** Write a 20 cm box only where the world is still air, so posts and walls it meets keep their material. */
function fillAir(b: CityBuilder, x: number, y: number, z: number, east: number, top: number, south: number, m: number) {
  const edge = (metres: number) => Math.round(metres * 5 + 1e-7);
  for (let k = edge(z) + 32; k < edge(south) + 32; k++)
    for (let j = edge(y) + 20; j < edge(top) + 20; j++)
      for (let i = edge(x); i < edge(east); i++) if (b.world.get(i, j, k) === 0) b.world.set(i, j, k, m);
}

/** Material of the 20 cm voxel holding survey metres (x, y, z). */
const coarseAt = (b: CityBuilder, x: number, y: number, z: number) => b.world.get(Math.floor(x * 5), Math.floor(y * 5) + 20, Math.floor(z * 5) + 32);

/** Copy the filled cells of world-coordinate template `from` into the empty cells of `into`, which spans it. */
function copyInto(into: Template, from: Template) {
  const di = Math.round((from.u0 - into.u0) * CELLS),
    dj = Math.round((from.y0 - into.y0) * CELLS),
    dk = Math.round((from.d0 - into.d0) * CELLS);
  for (let k = 0; k < from.sz; k++)
    for (let j = 0; j < from.sy; j++)
      for (let i = 0; i < from.sx; i++) {
        const m = from.get(i, j, k);
        if (m && !into.get(i + di, j + dj, k + dk)) into.set(i + di, j + dj, k + dk, m);
      }
}

/** One template per key, built on first use. */
const templates = new Map<string, Template>();
function cached(key: string, build: () => Template) {
  let t = templates.get(key);
  if (!t) templates.set(key, (t = build()));
  return t;
}

const segmentDistance = (px: number, py: number, ax: number, ay: number, bx: number, by: number) => {
  const dx = bx - ax,
    dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
};

/** Is the 20 cm world solid at survey metres (x, y, z)? */
const solidAt = (b: CityBuilder, x: number, y: number, z: number) => b.world.get(Math.floor(x * 5), Math.floor(y * 5) + 20, Math.floor(z * 5) + 32) !== 0;

/** Red brick with clinker and warm bricks: one course per cell, three-cell stretchers. */
function brickTone(along: number, course: number, seed: number) {
  const n = hash3(Math.floor((along + (course & 1) * 2) / 3), course, seed, 71);
  return n < 0.86 ? brick : n < 0.97 ? clay : terracotta;
}

// ------------------------------------------------------------------------------------ Bell Hall

const BELL: [number, number] = [96, 88];
const DIAL_Y = 20.3;

/** Hour markers: Roman at the quarters, tapered batons between. Glyph rows count outward from the centre. */
const GLYPH_ROWS = 13;
const LETTER_WIDTH: Record<string, number> = { I: 4, V: 9, X: 9 };
const QUARTERS: Record<number, string> = { 0: 'XII', 3: 'III', 6: 'VI', 9: 'IX' };

function letterCell(letter: string, x: number, y: number) {
  const px = x + 0.5,
    py = y + 0.5;
  if (letter === 'I') return x === 1 || x === 2 || y === 0 || y === GLYPH_ROWS - 1;
  const serif = (y === GLYPH_ROWS - 1 || (letter === 'X' && y === 0)) && (x <= 2 || x >= 6);
  if (letter === 'V') return serif || segmentDistance(px, py, 1.2, 12.6, 4.5, 0.6) < 0.95 || segmentDistance(px, py, 7.8, 12.6, 4.5, 0.6) < 0.95;
  return serif || segmentDistance(px, py, 1.2, 12.6, 7.8, 0.4) < 0.95 || segmentDistance(px, py, 7.8, 12.6, 1.2, 0.4) < 0.95;
}

function numeralCell(text: string, gx: number, gy: number) {
  let x = gx;
  for (const letter of text) {
    const width = LETTER_WIDTH[letter];
    if (x >= 0 && x < width) return letterCell(letter, x, gy);
    x -= width + 1;
  }
  return false;
}
const numeralWidth = (text: string) => [...text].reduce((sum, letter) => sum + LETTER_WIDTH[letter], text.length - 1);

/** Half widths along each hand, by distance from the arbor. 0 is off the hand. */
function minuteHand(a: number) {
  if (a < -0.62 || a > 3.02) return 0;
  if (a < 0) return Math.max(0.05, a < -0.3 ? 0.13 * Math.sqrt(Math.max(0, 1 - ((a + 0.46) / 0.16) ** 2)) : 0.05);
  if (a < 2.7) return 0.085 - (0.04 * a) / 2.7;
  return (0.045 * (3.02 - a)) / 0.32 + 0.012;
}
function hourHand(a: number, b: number) {
  if (a < -0.45 || a > 2.08) return 0;
  if (a < 0) return 0.075;
  if (a < 1.25) return 0.11 - (0.03 * a) / 1.25;
  if (a < 1.82) {
    // A pierced spade: the lens is open along its axis.
    const lens = 0.08 + 0.17 * Math.sin((Math.PI * (a - 1.25)) / 0.57);
    return a > 1.37 && a < 1.7 && Math.abs(b) < 0.06 ? 0 : lens;
  }
  return (0.08 * (2.08 - a)) / 0.26 + 0.012;
}
const HOUR_ANGLE = (-55 * Math.PI) / 180;
const MINUTE_ANGLE = (60 * Math.PI) / 180;
const onHand = (u: number, v: number, angle: number, profile: (a: number, b: number) => number) => {
  const s = Math.sin(angle),
    c = Math.cos(angle);
  const a = u * s + v * c,
    b = u * c - v * s;
  const w = profile(a, b);
  return w > 0 && Math.abs(b) < w;
};

/** Depth (cells proud of the tower wall) and material of the clock in front of the stone face. */
function dial(u: number, v: number): [number, number] | null {
  const r = Math.hypot(u, v);
  if (r >= 4.1) return null;
  const angle = Math.atan2(u, v);
  if (r >= 3.9) return [7, stone];
  if (r >= 3.75) return [5, concrete];
  if (r >= 3.45) {
    if (r >= 3.68 || r < 3.52) return [8, brass];
    return [Math.floor(((angle + Math.PI) * r * CELLS) / 2) % 2 ? 9 : 8, brass];
  }
  if (r >= 3.33) return [7, iron];
  if (r < 0.16) return [10, brass];
  if (r < 0.26) return [9, black];
  if (onHand(u, v, MINUTE_ANGLE, minuteHand)) return [9, black];
  if (onHand(u, v, HOUR_ANGLE, hourHand)) return [8, black];
  if (r >= 3.24 && r < 3.3) return [7, black];
  if (r >= 2.95 && r < 3.27) {
    const minute = Math.round((angle * 30) / Math.PI);
    const off = Math.abs(r * Math.sin(angle - (minute * Math.PI) / 30));
    const five = minute % 5 === 0;
    if (off < (five ? 0.09 : 0.045) && r >= (five ? 2.95 : 3.04)) return [7, black];
  }
  if (r >= 2.05 && r < 2.98) {
    const hour = ((Math.round((angle * 6) / Math.PI) % 12) + 12) % 12;
    const phi = (hour * Math.PI) / 6;
    const across = u * Math.cos(phi) - v * Math.sin(phi);
    const out = u * Math.sin(phi) + v * Math.cos(phi);
    const text = QUARTERS[hour];
    if (text) {
      const width = numeralWidth(text);
      const gx = Math.floor(across * CELLS + width / 2),
        gy = Math.floor((out - 2.08) * CELLS);
      if (gy >= 0 && gy < GLYPH_ROWS && gx >= 0 && gx < width && numeralCell(text, gx, gy)) return [7, black];
    } else if (out > 2.3 && out < 2.95 && Math.abs(across) < 0.05 + 0.05 * (out - 2.3)) return [7, black];
  }
  return [6, enamel];
}

/**
 * One clock face of the tower, 13.2 to 25.2 m: ashlar wall with fluted end pilasters, the dial and its
 * moulded surround with four rosettes, an inscription tablet (or the roof door on the south face), a
 * dentil cornice under the copper eave. The face owns the corner column at its left end.
 */
function towerFace(door: boolean) {
  const t = Template.span(-6.6667, 6.0, 13.2, 25.2, 6.0, 6.6667);
  for (let j = 0; j < t.sy; j++)
    for (let i = 0; i < t.sx; i++) {
      const u = t.u(i),
        y = t.y(j),
        v = y - DIAL_Y;
      const course = Math.floor(j / 9);
      let front = 5,
        m = stone;
      if (j % 9 === 8 || (i + (course & 1) * 9) % 18 === 0) {
        front = 4;
        m = concrete;
      }
      // Rosettes and ribs in the spandrels around the dial.
      const r = Math.hypot(u, v);
      if (r >= 4.1 && Math.abs(u) < 5.2 && (Math.abs(r - 4.45) < 0.04 || Math.abs(r - 4.85) < 0.04)) [front, m] = [6, stone];
      for (const [cu, cv] of [
        [-4.25, 3.15],
        [4.25, 3.15],
        [-4.25, -3.15],
        [4.25, -3.15],
      ]) {
        const rho = Math.hypot(u - cu, v - cv);
        if (rho < 0.42) [front, m] = rho < 0.14 ? [8, brass] : [rho < 0.3 ? 7 : 6, stone];
      }
      const clock = dial(u, v);
      if (clock) [front, m] = clock;
      // Inscription tablet below the dial.
      if (!door && Math.abs(u) < 2.8 && y > 14.35 && y < 15.65) [front, m] = Math.abs(u) < 2.6 && y > 14.5 && y < 15.5 ? [5, concrete] : [7, stone];
      // Fluted end pilasters with bases and capitals.
      const pilaster = u >= 5.2 ? i - t.i(5.2) : u >= -6.0 && u < -5.2 ? i - t.i(-6.0) : -1;
      if (pilaster >= 0) {
        front = pilaster % 3 === 1 && pilaster > 0 && pilaster < 11 ? 6 : 7;
        m = stone;
        if (y < 15.0 || (y > 23.7 && y < 24.5)) front = y > 24.1 || y < 14.6 ? 8 : 7;
      }
      // Plinth and dentil cornice.
      if (y < 14.2) front = y < 13.4 || y > 13.95 ? 8 : 7;
      if (y >= 24.5) {
        const row = j - t.j(24.5);
        front = row < 3 ? 6 : row < 6 ? (i % 3 === 2 ? 7 : 8) : row < 10 ? 9 : 10;
        m = row === 6 ? concrete : stone;
      }
      if (y < 14.2 || y >= 24.5) m = y < 13.4 ? concrete : stone;
      if (door) {
        if (Math.abs(u) < 1.4 && y < 16.4) continue;
        if (Math.abs(u) < 1.6667 && y < 16.6) [front, m] = [Math.abs(u) < 1.5333 && y < 16.4667 ? 7 : 8, stone];
      }
      // Corner column: rusticated quoins on both of its outer faces.
      if (u < -6.0) {
        front = t.sz;
        m = stone;
      }
      for (let k = 0; k < front; k++) {
        const outer = u < -6.0 && (i === 0 || k === t.sz - 1);
        t.set(i, j, k, outer && j % 9 === 8 && y < 24.5 ? concrete : m);
      }
    }
  return t;
}

/** Outer line of the copper roof, metres from the tower axis: clear of the stepped 20 cm courses by a cell. */
const roofLine = (y: number) => 6.4 * (1 - (y - 25.2) / 13.2) + 0.5;

/** One face of the copper spire: standing seams every 80 cm, brass hip rolls, a brass gutter. The face
 * owns the plan wedge -d <= u < d, so four quarter turns close the pyramid without overlap. */
function roofFace() {
  const reach = 7.0667;
  const t = Template.span(-reach, reach, 25.2, 39.6, 0, reach);
  for (let j = 0; j < t.sy; j++) {
    const y = t.y(j),
      D = roofLine(y);
    if (D < 0.05) continue;
    const eave = j < 4;
    for (let k = t.k(D - 0.2); k < t.sz; k++) {
      const d = t.d(k);
      if (d > D + 0.21) break;
      for (let i = 0; i < t.sx; i++) {
        const u = t.u(i);
        if (u < -d || u >= d) continue;
        const hip = Math.abs(u) > D - 0.2;
        const seam = Math.floor(u * CELLS + 1000) % 12 === 0;
        const top = eave ? D + 0.2 : hip ? D + 2 * CELL : seam ? D + CELL : D;
        if (d >= top) continue;
        t.set(i, j, k, eave || hip ? brass : mint);
      }
    }
  }
  return t;
}

/** Brass finial: a collar over the 20 cm post, a gilt orb, a spire and a weathervane arrow. */
function finial() {
  const t = Template.span(-0.6, 0.6, 38.2, 42.2, -0.6, 0.6);
  for (let j = 0; j < t.sy; j++)
    for (let k = 0; k < t.sz; k++)
      for (let i = 0; i < t.sx; i++) {
        const u = t.u(i),
          y = t.y(j),
          d = t.d(k);
        const rho = Math.hypot(u, d);
        let m = 0;
        if (y < 38.9333) m = Math.max(Math.abs(u), Math.abs(d)) < 0.34 ? (y > 38.75 ? gilt : brass) : 0;
        else if (y < 39.25) m = rho < 0.2 ? brass : 0;
        else if (Math.hypot(rho, y - 39.6) < 0.34) m = gilt;
        else if (y < 40.5) m = rho < 0.1 + (0.08 * (40.5 - y)) / 0.6 ? brass : 0;
        else if (Math.hypot(rho, y - 40.66) < 0.16) m = gilt;
        else if (y < 41.95) m = rho < 0.07 ? brass : 0;
        else m = rho < 0.04 && y < 42.15 ? gilt : 0;
        // Weathervane arrow across u.
        if (Math.abs(d) < 0.04 && Math.abs(y - 41.37) < 0.2) {
          if (Math.abs(u) < 0.5 && Math.abs(y - 41.37) < 0.04) m = brass;
          if (u > 0.3 && Math.abs(y - 41.37) < (0.55 - u) * 0.7) m = brass;
          if (u < -0.32 && u > -0.55 && Math.abs(y - 41.37) < 0.17 - (u + 0.55) * 0.3) m = brass;
        }
        if (m) t.set(i, j, k, m);
      }
  return t;
}

/** Projection of the horizontal bands, cells beyond the main face. */
function hallBands(y: number, along: number): [number, number] | null {
  if (y < 5.7333) return [3, concrete];
  if (y < 5.8667) return [2, stone];
  if (y >= 8.6 && y < 8.7333) return [2, stone];
  if (y >= 8.7333 && y < 9.2) return [3, concrete];
  if (y >= 9.2 && y < 9.4) return [4, stone];
  if (y >= 12.4 && y < 12.5333) return [2, stone];
  if (y >= 12.5333 && y < 12.7333) return [Math.floor(along * CELLS + 1000) % 3 === 0 ? 3 : 4, stone];
  if (y >= 12.7333 && y < 12.9333) return [5, stone];
  if (y >= 12.9333 && y < 13.1333) return [6, stone];
  if (y >= 13.1333 && y < 13.2) return [4, concrete];
  if (y >= 14.2 && y < 14.4) return [3, stone];
  return null;
}

/** Arcade elevation at `along` metres across one side; null where the arcade is open. */
function sideElevation(u: number, y: number): [number, number] | null {
  // Gateway through the parapet for the planted walk on the south side; a frame on the others.
  if (y >= 13.2) {
    if (Math.abs(u) < 2.0) return y >= 15.2 && y < 15.8 && Math.abs(u) < 2.6667 ? [y >= 15.6 ? 4 : 3, stone] : null;
    if (Math.abs(u) < 2.5333 || (y >= 15.2 && Math.abs(u) < 2.6667)) return y < 15.8 ? [y >= 15.6 ? 4 : 3, y >= 15.2 ? stone : concrete] : null;
    if (y >= 14.4) return null;
  }
  // Ground-floor grand arch and side arches.
  const grand = Math.hypot(u, Math.max(0, y - 7.8));
  if (Math.abs(u) < 2.4 && y < 7.8 + Math.sqrt(Math.max(0, 2.4 * 2.4 - u * u))) return null;
  for (const c of [-6, 6]) if (Math.abs(u - c) < 1.4 && y < 7.0 + Math.sqrt(Math.max(0, 1.96 - (u - c) ** 2))) return null;
  const band = hallBands(y, u);
  if (band) return band;
  if (y >= 13.2) {
    const panel = (Math.abs(u) % 4.4) > 0.5 && y > 13.4 && y < 14.0;
    return panel ? [Math.floor(u * CELLS + 1000) % 4 < 2 ? 1 : 0, stone] : [1, stone];
  }
  // Archivolts, keystones and imposts.
  if (y >= 7.8 && grand < 2.8 && grand >= 2.4) {
    if (Math.abs(u) < 0.2667 && y > 10.0) return [4, stone];
    const voussoir = Math.floor((Math.atan2(u, y - 7.8) * 20) / Math.PI + 100);
    return [Math.abs(Math.atan2(u, y - 7.8) * 20 / Math.PI + 100 - voussoir - 0.5) > 0.42 ? 1 : 2, stone];
  }
  if (Math.abs(u) >= 2.4 && Math.abs(u) < 2.9333 && y >= 7.5333 && y < 7.8) return [3, stone];
  for (const c of [-6, 6]) {
    const ring = Math.hypot(u - c, Math.max(0, y - 7.0));
    if (y >= 7.0 && ring >= 1.4 && ring < 1.7333) return Math.abs(u - c) < 0.2 ? [4, stone] : [2, stone];
    if (Math.abs(u - c) >= 1.4 && Math.abs(u - c) < 1.8 && y >= 6.8 && y < 7.0) return [3, stone];
  }
  // Upper arcade.
  for (const c of [-6, -2, 2, 6]) {
    const du = u - c;
    if (Math.abs(du) < 1.4 && y >= 9.7333 && y < 9.9333) return [3, stone];
    if (Math.abs(du) < 1.2 && y >= 9.9333 && y < 11.2 + Math.sqrt(Math.max(0, 1.44 - du * du))) return null;
    const ring = Math.hypot(du, Math.max(0, y - 11.2));
    if (y >= 11.2 && ring >= 1.2 && ring < 1.4667) return Math.abs(du) < 0.2 ? [4, stone] : [2, stone];
    if (Math.abs(du) >= 1.2 && Math.abs(du) < 1.4 && y >= 9.9333 && y < 11.2) return [1, stone];
  }
  // Fluted pilasters with bases and capitals on both floors.
  for (const c of [-8.4, -4, 4, 8.4]) {
    const p = Math.floor((u - (c - 0.4)) * CELLS);
    if (p < 0 || p >= 12) continue;
    if ((y >= 5.8667 && y < 6.2) || (y >= 9.4 && y < 9.7333)) return [3, stone];
    if ((y >= 7.9333 && y < 8.6) || (y >= 11.8 && y < 12.4)) return [y > 8.3 && y < 8.6 ? 4 : y > 12.2 ? 4 : 3, stone];
    return [p % 3 === 1 && p > 0 && p < 11 ? 1 : 2, stone];
  }
  // Rusticated ground floor, smooth ashlar above.
  const row = Math.floor((y - 5.2) * CELLS);
  if (y < 8.6) return row % 6 === 5 ? [-1, concrete] : [0, stone];
  return row % 9 === 8 || (Math.floor(u * CELLS + 1000) + (Math.floor(row / 9) & 1) * 9) % 18 === 0 ? [-1, concrete] : [0, stone];
}

/** The diagonal return: two arched, mullioned windows a floor between rusticated end piers. */
function diagonalElevation(s: number, y: number): [number, number] {
  const band = hallBands(y, s);
  if (y >= 13.2) return band ?? (y < 14.2 ? [1, stone] : [0, stone]);
  if (band) return band;
  if (Math.abs(s) > 3.2) return [Math.floor((y - 5.2) * CELLS) % 9 < 5 ? 3 : 2, stone];
  for (const c of [-1.5, 1.5])
    for (const [sill, spring] of [
      [6.0, 7.8],
      [9.9333, 11.4],
    ]) {
      const ds = s - c;
      const arch = Math.hypot(ds, Math.max(0, y - spring));
      if (Math.abs(ds) < 0.7 && y >= sill && arch < 0.7) {
        const mullion = Math.abs(ds) < 0.034 || Math.floor((y - sill) * CELLS) % 6 === 5;
        return mullion ? [-1, iron] : [-2, Math.floor((y - sill) * 3) % 4 === 3 ? warm : glass];
      }
      if (Math.abs(ds) < 0.9 && y >= sill && arch < 0.9) return [1, stone];
      if (Math.abs(ds) < 0.9667 && y >= sill - 0.2 && y < sill) return [2, stone];
    }
  const row = Math.floor((y - 5.2) * CELLS);
  if (y < 8.6) return row % 6 === 5 ? [-1, concrete] : [0, stone];
  return [0, stone];
}

/**
 * One quarter of the limestone arcade: a full side (u in [-9, 9)) and the diagonal return at its right
 * end. The quarter is a solid skin from inside the hall to beyond the 20 cm wall, so the arch reveals,
 * the inner face and the openings are all fine cells; openings stay inside the 20 cm openings.
 */
function hallQuarter() {
  const t = Template.span(-9, 14.9333, 5.2, 15.8, 9, 14.9333);
  const SIDE_FACE = 14.3333,
    SIDE_INNER = 12.9333,
    DIAGONAL_FACE = 23.7333,
    DIAGONAL_INNER = 21.9;
  for (let j = 0; j < t.sy; j++) {
    const y = t.y(j);
    for (let i = 0; i < t.sx; i++) {
      const u = t.u(i);
      const side = u < 9 ? sideElevation(u, y) : null;
      for (let k = 0; k < t.sz; k++) {
        const d = t.d(k);
        let m = 0;
        if (u < 9) {
          if (d < SIDE_INNER) continue;
          if (!side) {
            // A low balustrade stands in the reveal of each upper arch.
            if (y >= 9.9333 && y < 10.8 && y < 13 && d >= 13.6667 && d < 14.2 && isUpperArch(u)) {
              const rail = y < 10.0667 || y >= 10.6;
              if (rail || Math.floor(u * CELLS + 1000) % 4 < 2) m = stone;
            }
            if (m) t.set(i, j, k, m);
            continue;
          }
          const [p, material] = side;
          if (d >= SIDE_FACE + p * CELL) continue;
          m = d < 13.4 && y < 13.2 ? (y < 5.6 || (y >= 8.8 && y < 9.2) ? stone : cream) : material;
        } else {
          if (d < 9) continue;
          const n = u + d;
          if (n < DIAGONAL_INNER) continue;
          const s = (u - d) / Math.SQRT2;
          const [p, material] = diagonalElevation(s, y);
          if (y >= 14.4 && !hallBands(y, s)) continue;
          if (n >= DIAGONAL_FACE + p * CELL) continue;
          const pane = p < 0 && material !== concrete;
          m = n < 22.4 && !pane && y < 13.2 ? (y < 5.6 ? stone : cream) : material;
        }
        t.set(i, j, k, m);
      }
    }
  }
  return t;
}
const isUpperArch = (u: number) => [-6, -2, 2, 6].some((c) => Math.abs(u - c) < 1.2);

/** The three closed sides of the roof terrace fill the gateway of the shared quarter with a panelled
 * parapet over the 20 cm one; the south side stays open onto the planted walk. */
function terraceParapet() {
  const t = Template.span(-2.0, 2.0, 13.2, 14.4, 12.9333, 14.4667);
  for (let j = 0; j < t.sy; j++)
    for (let k = 0; k < t.sz; k++)
      for (let i = 0; i < t.sx; i++) {
        const u = t.u(i),
          y = t.y(j),
          d = t.d(k);
        const panel = Math.abs(u) < 1.8 && y > 13.4667 && y < 14.0;
        const face = y >= 14.2 ? 14.4667 : y >= 14.0 ? 14.4 : panel ? 14.2667 : 14.3333;
        if (d < face) t.set(i, j, k, y >= 14.0 ? stone : panel && Math.floor(u * CELLS + 1000) % 9 === 0 ? concrete : stone);
      }
  return t;
}

/**
 * Victorian cast-iron tram canopy: fluted columns with brackets over the 20 cm posts, a boarded soffit on
 * iron ribs, a dagger-board valance, a ribbed glass hip roof with cresting, a framed glass screen, slatted
 * benches and two hanging lanterns. `width` runs along u, the screen's length.
 */
function tramCanopy(width: number, depth: number) {
  const hu = width / 2,
    hd = depth / 2;
  const t = Template.span(-hu - 0.1333, hu + 0.1333, 5.2, 8.9333, -hd - 0.1333, hd + 0.1333);
  const posts = [
    [-hu + 0.4, -hd + 0.4],
    [hu - 0.4, -hd + 0.4],
    [-hu + 0.4, hd - 0.4],
    [hu - 0.4, hd - 0.4],
  ];
  for (let j = 0; j < t.sy; j++) {
    const y = t.y(j);
    for (let k = 0; k < t.sz; k++) {
      const d = t.d(k);
      for (let i = 0; i < t.sx; i++) {
        const u = t.u(i);
        let m = 0;
        const edgeU = hu - Math.abs(u),
          edgeD = hd - Math.abs(d);
        const edge = Math.min(edgeU, edgeD);
        // Columns, brackets.
        for (const [pu, pd] of posts) {
          const cu = Math.abs(u - pu) * CELLS,
            cd = Math.abs(d - pd) * CELLS;
          const shaft = cu < 5 && cd < 5 && cu + cd < 7.5;
          if (y < 5.4667) m = cu < 7 && cd < 7 ? iron : m;
          else if (y < 5.6667) m = cu < 6 && cd < 6 && cu + cd < 9 ? black : m;
          else if (y < 7.6) {
            if (shaft) m = (y > 6.4 && y < 6.5333) || (y > 7.3 && y < 7.4) ? brass : (Math.round(cu) + Math.round(cd)) % 3 === 0 && cu + cd > 5.5 ? black : iron;
          } else if (y < 7.9333) {
            const flare = 5 + (y - 7.6) * 12;
            if (cu < flare && cd < flare && cu + cd < flare * 1.5) m = iron;
          }
          // Quarter-round openwork brackets toward the canopy's middle, in both directions.
          for (const [along, across, sign] of [
            [u - pu, d - pd, -Math.sign(pu)],
            [d - pd, u - pu, -Math.sign(pd)],
          ]) {
            if (Math.abs(across) > 0.034 || along * sign < 0.3 || along * sign > 1.0 || y < 7.0 || y >= 7.9333) continue;
            const ring = Math.hypot(along * sign - 1.0, y - 7.0);
            const spoke = Math.abs(1.0 - along * sign - (y - 7.0)) < 0.075 && ring > 0.45 && ring < 0.72;
            if (Math.abs(ring - 0.7) < 0.05 || Math.abs(ring - 0.5) < 0.04 || spoke || (y > 7.86 && ring > 0.5)) m = iron;
          }
        }
        // Screen of framed glass panels over the slate wall, slatted benches each side.
        if (Math.abs(u) < hu - 0.9333 && d >= -0.0667 && d < 0.4667 && y < 7.9333) {
          const post = Math.floor((u + hu) * CELLS) % 18 < 2 || y > 7.5333 || y < 5.9333;
          m = post ? (y > 7.6 && y < 7.7333 ? brass : iron) : d < 0 || d >= 0.4 ? smoked : slate;
        }
        if (Math.abs(u) < hu - 0.5333 && d >= -0.4667 && d < 0.8667 && y < 6.6) {
          if (y < 5.8) {
            if (Math.abs(d - 0.2) > 0.4) m = Math.floor((u + hu) * CELLS) % 30 < 3 ? black : iron;
            else if (!m) m = iron;
          } else if (y < 5.9333 && (d < -0.0667 || d >= 0.4667)) m = Math.floor(Math.abs(d - 0.2) * CELLS) % 3 === 2 ? 0 : Math.floor((u + hu) * CELLS) % 30 < 3 ? black : walnut;
          else if (y >= 6.0 && (Math.abs(d + 0.1) < 0.034 || Math.abs(d - 0.5) < 0.034) && Math.floor((y - 6.0) * CELLS) % 3 !== 2) m = walnut;
        }
        // Lanterns under the soffit.
        for (const lu of [-hu / 2, hu / 2])
          for (const ld of [-hd / 2, hd / 2]) {
            const rho = Math.max(Math.abs(u - lu), Math.abs(d - ld));
            if (rho < 0.034 && y > 7.4 && y < 7.9333) m = iron;
            if (y > 6.9333 && y < 7.4 && rho < 0.18) m = rho > 0.12 ? ((y > 7.26 || y < 7.0) ? black : glass) : light;
            if (y >= 7.4 && y < 7.5333 && rho < 0.22 - (y - 7.4)) m = black;
          }
        // Soffit, perimeter beam, valance, fascia.
        if (y >= 7.9333 && y < 8.0 && edge > -0.1333) m = Math.floor((u + hu) * CELLS) % 9 === 0 ? iron : walnut;
        if (y >= 7.7333 && y < 7.9333 && edge > -0.0667 && edge < 0.2) m = iron;
        if (edge <= 0.0 && edge > -0.1333 && y >= 7.6 && y < 8.2667) {
          const along = Math.floor((edgeU < edgeD ? d : u) * CELLS + 1000) % 6;
          const tooth = 7.6 + Math.abs(along - 2.5) * 0.0667;
          m = y < 7.8 ? (y >= tooth ? black : 0) : y > 8.1333 ? brass : iron;
        }
        // Ribbed glass hip roof with brass cresting.
        if (y >= 8.2 && edge > -0.1333) {
          const rise = Math.min(0.6, 0.0667 + (edge + 0.1333) * 0.28);
          const ridge = rise >= 0.6 && edge < 1.9;
          if (y < 8.2 + rise) m = edge < 0.0667 ? iron : Math.floor((u + hu) * CELLS) % 12 === 0 || Math.floor((d + hd) * CELLS) % 12 === 0 ? iron : smoked;
          else if (ridge && y < 8.2 + rise + 0.1333 && Math.floor((u + hu) * CELLS) % 4 < 2) m = brass;
          else if (!ridge && y < 8.2 + rise + CELL && (Math.floor((u + hu) * CELLS) % 12 === 0 || Math.floor((d + hd) * CELLS) % 12 === 0)) m = iron;
        }
        if (m) t.set(i, j, k, m);
      }
    }
  }
  return t;
}

// The plinth projects one fine cell past a roof corner. Keep the entire footprint
// beyond both surveyed curbs, including the tangent arcs at the ends of the stops.
export const TRAM_CANOPIES = [
  [89.6, 58, 102.4, 65.4],
  [89, 110.6, 103, 118],
  [68.6, 81, 73.4, 95],
  [118.6, 81, 123.4, 95],
] as const;

/** Fine Bell Hall: four clock faces, the copper spire, the finial, the arcade and the four tram canopies. */
export function bellHallDetail(b: CityBuilder) {
  const plain = cached('tower-face', () => towerFace(false));
  const entry = cached('tower-face-door', () => towerFace(true));
  const roof = cached('tower-roof', roofFace);
  const hall = cached('hall-quarter', hallQuarter);
  for (const turn of [0, 1, 2, 3] as QuarterTurns[]) {
    place(b, turn === 0 ? entry : plain, 'facade', BELL, { turn, shared: true });
    place(b, roof, 'facade', BELL, { turn, shared: true });
    place(b, hall, 'facade', BELL, { turn, shared: true });
  }
  place(b, cached('tower-finial', finial), 'facade', BELL);
  const parapet = cached('terrace-parapet', terraceParapet);
  for (const turn of [1, 2, 3] as QuarterTurns[]) place(b, parapet, 'facade', BELL, { turn, shared: true });
  for (const [x, z, east, south] of TRAM_CANOPIES) {
    const dx = snap(east - x), dz = snap(south - z);
    const canopy = cached(`canopy-${dx}-${dz}`, () => tramCanopy(Math.max(dx, dz), Math.min(dx, dz)));
    place(b, canopy, 'district', [(x + east) / 2, (z + south) / 2], {
      turn: dx > dz ? 0 : 1, shared: true, cullDistanceM: CANOPY_CULL_M,
    });
  }
  bellHallInterior(b);
}

// ------------------------------------------------------------------------------------ fine stairs

/** Finishes of the shared dog-leg stair. */
export type StairFinish = 'hall' | 'timber' | 'lacquer';
const STAIR_FINISHES: Record<StairFinish, { tread: number; nosing: number; riser: number; stringer: number; baluster: number; rail: number; spine: number }> = {
  hall: { tread: stone, nosing: brass, riser: concrete, stringer: concrete, baluster: iron, rail: brass, spine: stone },
  timber: { tread: walnut, nosing: oak, riser: trim, stringer: walnut, baluster: iron, rail: walnut, spine: trim },
  lacquer: { tread: walnut, nosing: brass, riser: red, stringer: red, baluster: red, rail: walnut, spine: red },
};

/** Guard sides of a stair opening on the upper floor: west (u < 0), east (u > 3.4), the start end and the far end. */
export const STAIR_GUARD = { west: 1, east: 2, start: 4, far: 8 } as const;

/**
 * The 3.4 x 5.8 m dog-leg of `CityBuilder.stairs` at 1/15 m: two 1.6 m flights of ten 0.2 m risers
 * either side of a solid spine, a 2 m landing on posts, closed risers and soffits, outer balustrades and
 * an optional guard on the upper floor around the opening. Tread tops sit on 20 cm rows, so the
 * occupancy the simulation derives from them is the same staircase the coarse builder made.
 * `reverse` starts the climb at d = 5.8 as `CityBuilder.stairs` does; the lanes keep their sides.
 */
function stairTemplate(finish: StairFinish, reverse: boolean, guards: number) {
  const f = STAIR_FINISHES[finish];
  const t = Template.span(-0.1333, 3.5333, 0, 5.0667, -0.1333, 5.9333);
  const topA = (d: number) => 0.2 * (Math.floor(d / 0.4) + 1);
  const topB = (d: number) => 4.0 - 0.2 * Math.floor(d / 0.4);
  const baluster = (along: number) => Math.floor(along * CELLS + 1e-6) % 3 === 0;
  const balustrade = (along: number, y: number, floor: number, rail: number) => {
    if (y < floor || y >= rail + 0.0667) return 0;
    if (y >= rail - 0.0667) return f.rail;
    return baluster(along) ? f.baluster : 0;
  };
  for (let k = 0; k < t.sz; k++) {
    const d = reverse ? 5.8 - t.d(k) : t.d(k);
    for (let i = 0; i < t.sx; i++) {
      const u = t.u(i);
      for (let j = 0; j < t.sy; j++) {
        const y = t.y(j);
        let m = 0;
        const inside = u > 0 && u < 3.4 && d > 0 && d < 5.8;
        if (inside && d < 4) {
          const lane = u < 1.6 ? 'A' : u > 1.8 ? 'B' : 'spine';
          if (lane === 'spine') {
            const top = Math.max(topA(d), topB(d)) + 1.0;
            if (y < top) m = y >= top - 0.1333 ? f.rail : f.spine;
          } else {
            const a = lane === 'A';
            const top = a ? topA(d) : topB(d);
            const step = (d * CELLS) % 6;
            const front = a ? step < 1 : step >= 5;
            const soffit = a ? 0.5 * d - 0.2 : 3.6 - 0.5 * d;
            if (y < top && y >= top - 0.1333) m = front ? f.nosing : f.tread;
            else if (front && y < top && y >= top - 0.3333) m = f.riser;
            else if (y >= soffit && y < soffit + 0.1333 && y < top) m = f.stringer;
            const outer = a ? u < 0.1333 : u > 3.2667;
            const inner = a ? u > 1.5333 : u < 1.8667;
            if (outer && y >= soffit && y < top) m = f.stringer;
            const rail = a ? 0.5 * d + 1.1 : 5.1 - 0.5 * d;
            if (outer && !m) m = balustrade(d, y, top, rail);
            if (inner && !m && Math.abs(y - rail) < 0.0667) m = f.rail;
          }
        } else if (inside) {
          // Landing slab, its outer balustrade and two posts at the far corners.
          if (y >= 1.7333 && y < 2.0) m = d > 5.6667 || u < 0.1333 || u > 3.2667 ? f.stringer : f.tread;
          const edge = d > 5.6667 || u < 0.1333 || u > 3.2667;
          if (edge && !m) m = balustrade(d > 5.6667 ? u : d, y, 2.0, 3.0);
          if (d > 5.6 && (u < 0.2 || u > 3.2) && y < 1.7333) m = f.stringer;
        } else if (y >= 4.0) {
          // Upper-floor guard around the opening, standing on the slab.
          const west = u < 0 && guards & STAIR_GUARD.west && d > -0.1333 && d < 5.9333;
          const east = u > 3.4 && guards & STAIR_GUARD.east && d > -0.1333 && d < 5.9333;
          const start = d < 0 && guards & STAIR_GUARD.start && u < 1.8;
          const far = d > 5.8 && guards & STAIR_GUARD.far;
          if (west || east) m = y < 4.0667 ? f.stringer : balustrade(d, y, 4.0, 4.9333);
          else if (start || far) m = y < 4.0667 ? f.stringer : balustrade(u, y, 4.0, 4.9333);
        }
        if (m) t.set(i, j, k, m);
      }
    }
  }
  return t;
}

/** A fine dog-leg stair at the corner (x, y, z) of `CityBuilder.stairs`: it opens the upper floor the same way. */
export function fineStairs(b: CityBuilder, x: number, y: number, z: number, finish: StairFinish, reverse = false, guards = 0, cullDistanceM = STAIR_CULL_M) {
  b.box(x, y + 3.4, z, x + 3.4, y + 4.01, z + 5.8, air);
  const t = cached(`stair-${finish}-${reverse ? 1 : 0}-${guards}`, () => stairTemplate(finish, reverse, guards));
  place(b, t, 'interior', [x, z], { elevation: y, shared: true, cullDistanceM });
}

/** Depth of the enclosed landing beyond the arrival end of a roof stair house, metres. */
const STAIR_HOUSE_LANDING = 1.2;

/**
 * A roof stair house over the 3.4 x 5.8 m opening at (x, roof, z): 6.67 cm walls on the roof slab, a
 * flat lid with a drip edge, and an enclosed landing 1.2 m deep beyond the arrival end with its door
 * in the side wall. Keeping the doorway off the arrival wall means no line from the stairwell below
 * or from the flight itself looks out at the sky: the shaft is roofed, walled and turned before the
 * door.
 */
function stairHouseTemplate(wall: number, lid: number, reverse: boolean) {
  const L = STAIR_HOUSE_LANDING;
  const t = reverse
    ? Template.span(-0.2667, 3.6667, 0, 2.8667, -0.2667, 5.8 + L + 0.2667)
    : Template.span(-0.2667, 3.6667, 0, 2.8667, -L - 0.2667, 6.0667);
  const height = 2.5333;
  const door0 = -1.0;
  const door1 = -0.2;
  for (let k = 0; k < t.sz; k++) {
    const d = reverse ? 5.8 - t.d(k) : t.d(k);
    for (let i = 0; i < t.sx; i++) {
      const u = t.u(i);
      const shell = u < 0 || u > 3.4 || d < -L || d > 5.8;
      for (let j = 0; j < t.sy; j++) {
        const y = t.y(j);
        let m = 0;
        if (y >= height) {
          m = y < height + 0.1333 ? lid : u < -0.2 || u > 3.6 || d < -L - 0.2 || d > 6.0 ? lid : 0;
        } else if (shell) {
          const east = u > 3.4;
          const door = east && d > door0 && d < door1 && y < 2.2;
          const jamb = east && ((d > door0 - 0.0667 && d <= door0) || (d >= door1 && d < door1 + 0.0667)) && y < 2.2667;
          const lintel = east && d > door0 - 0.0667 && d < door1 + 0.0667 && y >= 2.2 && y < 2.2667;
          if (door) m = y < 0.0667 ? concrete : 0;
          else if (jamb || lintel) m = trim;
          else m = y < 0.1333 || (y > 2.2667 && y < 2.4) ? concrete : wall;
        }
        if (m) t.set(i, j, k, m);
      }
    }
  }
  return t;
}

export function fineStairHouse(b: CityBuilder, x: number, roof: number, z: number, wall: number, reverse = false) {
  const t = cached(`stair-house-${wall}-${reverse ? 1 : 0}`, () => stairHouseTemplate(wall, tile, reverse));
  place(b, t, 'interior', [x, z], { elevation: roof, shared: true, cullDistanceM: STAIR_HOUSE_CULL_M });
}

// ------------------------------------------------------------------------------------ Bell Hall interior

/** One cell thick skin over the faces of chosen 20 cm members inside a template, styled by the member's
 * material; `normal` is the axis (0 x, 1 y, 2 z) of the member face the skin cell covers. */
function skinMembers(
  b: CityBuilder,
  t: Template,
  chosen: (m: number, x: number, y: number, z: number) => boolean,
  paint: (m: number, x: number, y: number, z: number, normal: number) => number
) {
  const offsets = [
    [CELL, 0, 0],
    [-CELL, 0, 0],
    [0, CELL, 0],
    [0, -CELL, 0],
    [0, 0, CELL],
    [0, 0, -CELL],
  ];
  for (let k = 0; k < t.sz; k++)
    for (let j = 0; j < t.sy; j++)
      for (let i = 0; i < t.sx; i++) {
        const x = t.u(i),
          y = t.y(j),
          z = t.d(k);
        if (coarseAt(b, x, y, z) !== 0 || t.get(i, j, k)) continue;
        for (const [dx, dy, dz] of offsets) {
          const m = coarseAt(b, x + dx, y + dy, z + dz);
          if (m && chosen(m, x + dx, y + dy, z + dz)) {
            t.set(i, j, k, paint(m, x, y, z, dx ? 0 : dy ? 1 : 2));
            break;
          }
        }
      }
}

/** Atrium bearings, collars, girders and corner posts get riveted iron and moulded brass skins, in the
 * empty cells of `t` (which spans x 89.6..102.6, z 81.6..94.6, y 5.2..13.0). */
function bellAtriumSkins(b: CityBuilder, t: Template) {
  const member = (x: number, z: number) => (x >= 89.6 && x < 102.6 && z >= 81.6 && z < 94.6 && !(x > 92 && x < 100 && z > 84 && z < 92));
  skinMembers(
    b,
    t,
    (m, x, y, z) => (m === iron || m === brass) && member(x, z) && y > 5.2,
    (m, x, y, z, normal) => {
      if (m === brass) return Math.floor(y * CELLS) % 6 === 0 ? gilt : brass;
      // Iron plate with a brass rivet every 40 cm in both directions across the face.
      const [a, c] = normal === 0 ? [y, z] : normal === 1 ? [x, z] : [x, y];
      const rivet = Math.floor(a * CELLS + 1e-6) % 6 === 3 && Math.floor(c * CELLS + 1e-6) % 6 === 3;
      return rivet ? brass : iron;
    }
  );
}

/** Gallery balustrade around the atrium void (x 89..103, z 81..95) at y 9.2: a stone plinth, iron
 * balusters every third cell and a brass rail at 1 m, with a dentil fascia over the slab edge. One
 * template per side, drawn in world metres, the corners owned by the west and east sides. */
function galleryBalustrade(side: 'north' | 'south' | 'west' | 'east') {
  const alongX = side === 'north' || side === 'south';
  const [x0, x1, z0, z1] = side === 'north' ? [88.7333, 103.2667, 80.7333, 81.0667] : side === 'south' ? [88.7333, 103.2667, 94.9333, 95.2667] : side === 'west' ? [88.7333, 89.0667, 80.7333, 95.2667] : [102.9333, 103.2667, 80.7333, 95.2667];
  const [ax0, ax1] = alongX ? [89.0667, 102.9333] : [80.7333, 95.2667];
  const t = Template.span(x0, x1, 8.6, 10.2, z0, z1);
  for (let k = 0; k < t.sz; k++)
    for (let i = 0; i < t.sx; i++) {
      const along = alongX ? t.u(i) : t.d(k);
      if (along < ax0 || along >= ax1) continue;
      const across = alongX ? t.d(k) : t.u(i);
      // Offset into the slab from the void edge: < 0 hangs over the void.
      const into = side === 'north' ? 81 - across : side === 'south' ? across - 95 : side === 'west' ? 89 - across : across - 103;
      for (let j = 0; j < t.sy; j++) {
        const y = t.y(j);
        let m = 0;
        if (into < 0) {
          if (y >= 8.6 && y < 9.2) m = y < 8.6667 || Math.floor(along * CELLS) % 3 === 0 ? stone : concrete;
          if (y >= 9.2 && y < 9.3333) m = stone;
        } else if (y >= 9.2 && y < 9.3333) m = stone;
        else if (y >= 10.0667 && y < 10.2) m = into > 0.2 ? 0 : brass;
        else if (y >= 9.3333 && y < 10.0667 && into > 0.0667 && into < 0.2) m = Math.floor(along * CELLS + 1e-6) % 3 === 0 ? iron : 0;
        if (y >= 9.2 && y < 9.3333 && into > 0.2) m = 0;
        if (m) t.set(i, j, k, m);
      }
    }
  return t;
}

/** The clock movement on the clock-room floor: a cast-iron frame with brass wheels, the leading-off
 * rod to a bevel box at dial height and the two rods that drive the north and south dials. */
function clockMovement() {
  const t = Template.span(94.6, 97.4, 13.2, 20.6, 82.6, 93.4);
  const c = 85.0;
  // Frame: two cast side plates on a stone plinth, joined by pillars.
  t.box(95.0, 13.2, c - 0.8, 97.0, 13.3333, c + 0.8, iron);
  for (const z of [c - 0.8, c + 0.6667])
    t.box(95.0, 13.3333, z, 97.0, 14.6, z + 0.1333, (i, j) => {
      const x = t.u(i),
        y = t.y(j);
      const window = z < c && Math.abs(x - 96) < 0.7 && y > 13.6 && y < 14.3;
      return window ? 0 : (j + i) % 11 === 0 ? brass : iron;
    });
  for (const x of [95.0, 96.8667]) for (const z of [c - 0.6667, c + 0.5333]) t.box(x, 13.3333, z, x + 0.1333, 14.6, z + 0.1333, black);
  t.box(95.0, 14.6, c - 0.8, 97.0, 14.6667, c + 0.8, iron);
  // Brass wheels between the plates and an arbor through each.
  const wheel = (cx: number, cy: number, r: number) => {
    for (let k = t.k(c - 0.6); k < t.k(c + 0.6667); k++)
      for (let j = t.j(cy - r); j < t.j(cy + r); j++)
        for (let i = t.i(cx - r); i < t.i(cx + r); i++) {
          const dx = t.u(i) - cx,
            dy = t.y(j) - cy;
          const rho = Math.hypot(dx, dy);
          const z = t.d(k);
          const plane = Math.abs(z - (c - 0.1)) < 0.034 || Math.abs(z - (c + 0.2333)) < 0.034;
          const angle = Math.atan2(dy, dx) + Math.PI;
          if (rho < 0.07) t.set(i, j, k, steel);
          else if (plane && rho < r) {
            const rim = rho > r - 0.0934;
            const tooth = rim ? Math.floor(angle * r * 30) % 2 === 0 || rho < r - 0.034 : Math.floor(angle * 3) % 2 === 0 || rho < 0.14;
            if (tooth) t.set(i, j, k, brass);
          }
        }
  };
  wheel(95.7, 14.0, 0.5);
  wheel(96.45, 13.85, 0.32);
  wheel(96.4, 14.3, 0.22);
  // Leading-off rod to the bevel box, then the north and south dial rods.
  t.box(95.9333, 14.6667, c - 0.0667, 96.0667, 20.2, c + 0.0667, steel);
  t.box(95.8, 20.1333, c - 0.2, 96.2, 20.5333, c + 0.2, (i, j) => (j % 2 ? brass : iron));
  t.box(95.9333, 20.2667, 82.6, 96.0667, 20.4, c - 0.2, steel);
  t.box(95.9333, 20.2667, c + 0.2, 96.0667, 20.4, 93.4, steel);
  for (const z of [89.2, 91.6]) t.box(95.8667, 20.2, z, 96.1333, 20.4667, z + 0.1333, brass);
  return t;
}

/** A bronze bell hung in an iron yoke on a two-step stone plinth, replacing the 20 cm centrepiece. */
function bellMonument() {
  const t = Template.span(94.2, 97.8, 5.2, 8.8, 86.2, 89.8);
  const [cx, cz] = [96, 88];
  t.box(94.4, 5.2, 86.4, 97.6, 5.4, 89.6, (i, j, k) => (Math.min(t.u(i) - 94.4, 97.6 - t.u(i), t.d(k) - 86.4, 89.6 - t.d(k)) < 0.0667 ? concrete : stone));
  t.box(94.8, 5.4, 86.8, 97.2, 5.6, 89.2, stone);
  t.box(94.9333, 5.6, 86.9333, 97.0667, 5.6667, 89.0667, gilt);
  // Yoke: two splayed iron legs, a crossbeam and brass bearing caps.
  for (const side of [-1, 1]) {
    for (let j = t.j(5.4); j < t.j(8.4); j++) {
      const y = t.y(j);
      const x = cx + side * (1.15 - (y - 5.6667) * 0.06);
      t.box(x - 0.1, y - 0.034, cz - 0.2667, x + 0.1, y + 0.034, cz + 0.2667, iron);
    }
    t.box(cx + side * 1.0 - 0.1333, 8.2667, cz - 0.1333, cx + side * 1.0 + 0.1333, 8.4667, cz + 0.1333, brass);
  }
  t.box(cx - 1.1333, 8.4, cz - 0.1333, cx + 1.1333, 8.6, cz + 0.1333, iron);
  // The bell: a hollow bronze shell, waist to lip, with gilt bands and a clapper.
  const radius = (h: number) => (h < 0.08 ? 0.82 - (0.08 - h) * 0.5 : h < 0.3 ? 0.82 - (h - 0.08) * 0.9 : h < 0.85 ? 0.62 - (h - 0.3) * 0.25 : 0.48 - (h - 0.85) * 1.6);
  const mouth = 6.25,
    crown = 7.85;
  for (let j = t.j(mouth); j < t.j(crown); j++) {
    const y = t.y(j),
      h = (y - mouth) / (crown - mouth);
    const r = radius(h);
    for (let k = t.k(cz - 0.9); k < t.k(cz + 0.9); k++)
      for (let i = t.i(cx - 0.9); i < t.i(cx + 0.9); i++) {
        const rho = Math.hypot(t.u(i) - cx, t.d(k) - cz);
        if (rho >= r || (rho < r - 0.14 && h < 0.94)) continue;
        const band = Math.abs(h - 0.12) < 0.03 || Math.abs(h - 0.7) < 0.025;
        t.set(i, j, k, band ? gilt : brass);
      }
  }
  t.box(cx - 0.1333, crown, cz - 0.1333, cx + 0.1333, 8.4, cz + 0.1333, iron);
  t.box(cx - 0.0667, 6.4, cz - 0.0667, cx + 0.0667, crown, cz + 0.0667, iron);
  t.box(cx - 0.1333, 6.4, cz - 0.1333, cx + 0.1333, 6.6, cz + 0.1333, black);
  return t;
}

/** Clock-room floor, atrium balustrade, bearing skins, the bell monument, four fine stairs and the two
 * roof stair houses. Runs after the coarse hall: it clears the 20 cm stairs and centrepiece it replaces. */
function bellHallInterior(b: CityBuilder) {
  // Clock room: a stone slab under the walls and the door, a fine parquet in its top 20 cm layer.
  fillAir(b, 90, 12.8, 82, 102, 13.0, 94, stone);
  // The movement stands on a stone plinth let into the parquet.
  fillAir(b, 95, 13.0, 84.2, 97, 13.2, 85.8, stone);
  for (const [x, z, east, south] of [
    [90, 82, 102, 82.6],
    [90, 93.4, 102, 94],
    [90, 82.6, 90.6, 93.4],
    [101.4, 82.6, 102, 93.4],
  ])
    fillAir(b, x, 13.0, z, east, 13.2, south, stone);
  const parquet = Template.span(90.6, 101.4, 13.0, 13.2, 82.6, 93.4);
  parquet.box(90.6, 13.0, 82.6, 101.4, 13.2, 93.4, (i, j, k) => {
    if (coarseAt(b, parquet.u(i), parquet.y(j), parquet.d(k))) return 0;
    if (j < 2) return walnut;
    const border = Math.min(i, k, parquet.sx - 1 - i, parquet.sz - 1 - k) < 3;
    if (border) return brass;
    const block = (Math.floor(i / 6) + Math.floor(k / 6)) & 1;
    return block ? ((k % 6 === 5) ? walnut : oak) : ((i % 6 === 5) ? walnut : oak);
  });
  // Parquet and movement share one volume, and so one renderer row; the parquet wins shared cells.
  const clockRoom = Template.span(90.6, 101.4, 13.0, 20.6, 82.6, 93.4);
  copyInto(clockRoom, parquet);
  copyInto(clockRoom, clockMovement());
  placeOwn(b, clockRoom, 'interior', [0, 0], { cullDistanceM: BELL_INTERIOR_CULL_M });
  // The coarse centrepiece and the 20 cm stairs give way to fine work.
  b.box(93.6, 5.2, 85.8, 98.4, 9.2, 90.2, air);
  for (const x of [84, 104]) {
    b.box(x, 5.2, 79, x + 3.4, 10.6, 84.8, air);
    b.box(x, 9.2, 91.4, x + 3.4, 14.6, 97.2, air);
    fineStairs(b, x, 5.2, 79, 'hall', false, STAIR_GUARD.west | STAIR_GUARD.east | STAIR_GUARD.start | STAIR_GUARD.far);
    fineStairs(b, x, 9.2, 91.4, 'hall', true, 0);
    fineStairHouse(b, x, 13.2, 91.4, stone, true);
  }
  // Monument, bearing skins and the four balustrade sides share one atrium volume: one renderer row.
  // Earlier work wins shared cells: the monument, then the skins, then the balustrade.
  const atrium = Template.span(88.7333, 103.2667, 5.2, 13.0, 80.7333, 95.2667);
  copyInto(atrium, bellMonument());
  bellAtriumSkins(b, atrium);
  for (const side of ['north', 'south', 'west', 'east'] as const) copyInto(atrium, galleryBalustrade(side));
  placeOwn(b, atrium, 'interior', [0, 0], { cullDistanceM: BELL_INTERIOR_CULL_M });
}

// ------------------------------------------------------------------------------------ cannery

const CANNERY: [number, number] = [135, 88];
/** Sawtooth bays: start x and length. The roof rises 1.4 m toward +x across each bay. */
const SAWTOOTH: [number, number][] = [
  [124, 7.4],
  [131.4, 7.2],
  [138.6, 7.4],
];
/** Exact roof line at survey x; the 20 cm courses lie at most 0.1 m above it. */
function sawtoothTop(x: number) {
  for (const [start, length] of SAWTOOTH) if (x >= start && x < start + length + 1e-6) return 13 + (1.4 * (x - start)) / length;
  return 13;
}

/** One steel-sash window bay of the cannery: a recessed multi-pane steel window behind a segmental
 * header arch, a granite sill, and the same window glazed on the inside face of the wall. */
function canneryWindow(du: number, y: number, sill: number): [number, number] | 'glass' | null {
  const top = sill + 2.0;
  if (y >= sill - 0.2 && y < sill && Math.abs(du) < 1.1333) return [7, concrete];
  if (Math.abs(du) < 1.0 && y >= sill && y < top) {
    // Segmental head: radius 2.006 through the jambs at sill + 1.733 and the crown at sill + 2.
    const head = sill + 2.0 - 2.006 + Math.sqrt(Math.max(0, 2.006 ** 2 - du * du));
    if (y < head - 0.0667) {
      if (Math.abs(du) >= 0.9333) return [3, brick];
      return 'glass';
    }
    const ring = Math.hypot(du, y - (sill + 2.0 - 2.006));
    if (ring < 2.006 + 0.4) return [6, Math.floor(Math.atan2(du, y) * 60) % 2 ? brick : clay];
  }
  if (Math.abs(du) < 1.4 && y >= sill + 1.6 && y < sill + 2.5) {
    const ring = Math.hypot(du, y - (sill + 2.0 - 2.006));
    if (ring >= 2.006 && ring < 2.006 + 0.4) return [6, Math.floor((Math.atan2(du, y - sill + 0.006) * 180) / Math.PI / 4) % 2 ? brick : clay];
  }
  return null;
}

/** Glazing of a window at its outer plane: steel sash, muntins, a few lit or open panes. */
function sashCell(du: number, y: number, sill: number, seed: number) {
  const col = Math.floor((du + 1.0) * CELLS),
    row = Math.floor((y - sill) * CELLS);
  if (col % 7 === 0 || row % 6 === 0 || Math.abs(du) > 0.8667) return black;
  const pane = hash3(Math.floor(col / 7), Math.floor(row / 6), seed, 5);
  return pane < 0.12 ? warm : pane < 0.16 ? smoked : glass;
}

/**
 * A cannery wall from inside face to outside: red brick in courses, segmental-arched steel windows in
 * every bay on both floors, brick piers, a light concrete belt course, a corbelled brick cornice and a
 * coped parapet; the z faces add the sawtooth gables, the loading opening and board sliding doors.
 * `length` is the face's run; `gable` gives world x for u (null on the long walls). `covers` are the
 * 20 cm sight screens standing in the loading door (u0, u1, bottom, top): each becomes a crate stack.
 */
function canneryWall(length: number, inner: number, outer: number, gable: ((u: number) => number) | null, covers: [number, number, number, number][] = []) {
  const half = length / 2;
  const corner = gable ? 0.6 : 0;
  const t = Template.span(-half - corner, half + corner, 3.6, gable ? 15.2 : 13.8, inner, outer);
  const wall = inner + 0.4667; // the 20 cm wall's outer face
  const bays = gable ? [-9.4, -6.2, -3.2, 0, 3.2, 6.2, 9.4] : Array.from({ length: 10 }, (_, n) => -14.4 + 3.2 * n);
  const piers = gable ? [-7.8, -4.7, -1.6, 1.6, 4.7, 7.8] : Array.from({ length: 9 }, (_, n) => -12.8 + 3.2 * n);
  const seed = gable ? 3 : 7;
  for (let i = 0; i < t.sx; i++) {
    const u = t.u(i);
    const cornerPier = Math.abs(u) > half;
    const x = gable ? gable(u) : 0;
    const roof = gable ? sawtoothTop(x) : 0;
    const top = gable ? roof + 0.3667 : 13.7333;
    for (let j = 0; j < t.sy; j++) {
      const y = t.y(j);
      if (y >= top + (cornerPier ? 0.2 : 0)) break;
      const course = j;
      let front = 5,
        m = brickTone(i, course, seed);
      let open = false,
        glazed = false;
      // Plinth, belt courses, cornice, parapet and coping.
      if (y < 5.2) [front, m] = [6, concrete];
      else if (y >= 8.1333 && y < 8.6667) [front, m] = [6, concrete];
      else if (y >= 12.1333 && y < 12.4) [front, m] = [6, concrete];
      else if (y >= 12.4 && y < 12.6) front = 7;
      else if (y >= 12.6 && y < 12.8) front = i % 3 === 2 ? 7 : 8;
      else if (y >= 12.8 && y < 13.0667) front = 9;
      else if (y >= 13.4 && y < 13.7333) [front, m] = [7, concrete];
      if (gable && y >= 13.7333) [front, m] = y >= roof + 0.1667 ? [7, concrete] : [5, brickTone(i, course, seed)];
      // Brick piers between bays.
      if (!(y >= 12.1333 && y < 13.7333) && y >= 5.2 && piers.some((p) => Math.abs(u - p) < 0.2667) && !(gable && y < 8.8 && Math.abs(u) < 8.2667)) front = 7;
      // Windows on both floors.
      for (const level of [4.8, 8.8]) {
        if (level === 4.8 && (gable ? Math.abs(u) < 8.4 : Math.abs(u) < 3.4)) continue;
        if (gable && level === 4.8 && Math.abs(u) > 8.2) continue;
        for (const c of bays) {
          const w = canneryWindow(u - c, y, level + 1);
          if (w === 'glass') {
            glazed = true;
            m = sashCell(u - c, y, level + 1, seed + Math.round(c * 5));
          } else if (w) [front, m] = w;
        }
      }
      // Ground openings: the loading door with its riveted girder and relieving arch, the board doors.
      if (gable) {
        if (Math.abs(u) < 8.0 && y < 8.3333) open = true;
        else if (Math.abs(u) < 8.2 && y >= 8.3333 && y < 9.0667) [front, m] = [8, (i + j) % 6 === 0 ? brass : iron];
        else if (Math.abs(u) >= 8.3333 && Math.abs(u) < 10.5333 && y < 8.2667) {
          const board = Math.floor((Math.abs(u) - 8.3333) * CELLS);
          const brace = Math.abs((y - 4.8) / 3.4667 - (Math.abs(u) - 8.3333) / 2.2) < 0.03;
          [front, m] = [board % 3 === 2 ? 6 : brace || y < 5.0 || y > 8.0 ? 8 : 7, brace || y < 5.0 || y > 8.0 ? walnut : mint];
          if (y < 5.0667 && board % 11 < 2) m = iron;
        } else if (Math.abs(u) >= 8.2 && Math.abs(u) < 10.8 && y >= 8.2667 && y < 8.4) [front, m] = [9, iron];
      } else {
        if (Math.abs(u) < 2.9333 && y < 8.3333) open = true;
        else if (Math.abs(u) < 3.4 && y >= 8.3333 && y < 8.8) [front, m] = [8, (i + j) % 6 === 0 ? brass : iron];
        else if (Math.abs(u) < 3.6) {
          const arch = Math.hypot(u, y + 0.53);
          if (y >= 8.8 && arch >= 9.33 && arch < 9.6) [front, m] = [6, Math.floor(u * CELLS) % 2 ? brick : clay];
        }
      }
      if (cornerPier) {
        front = t.sz - Math.round((wall - inner) * CELLS) + 9;
        if (y >= 12.1333 && y < 13.7333) front += 1;
        m = Math.floor(j / 5) % 2 ? brickTone(i, course, seed) : clay;
      }
      if (open) continue;
      const surface = wall + front * CELL;
      for (let k = 0; k < t.sz; k++) {
        const d = t.d(k);
        if (d >= surface) break;
        if (cornerPier && d < wall) continue;
        let cell = m;
        if (d < wall) {
          // Inside face: brick with a painted dado; windows glazed again on the inside.
          cell = glazed ? m : y < 6.0 ? cream : brickTone(i + 5, course, seed + 1);
          if (y >= 12.6 && !gable) cell = brickTone(i + 5, course, seed + 1);
        } else if (glazed && d >= wall + 0.1333) break;
        t.set(i, j, k, cell);
      }
    }
  }
  covers.forEach(([u0, u1, bottom, top], n) => {
    const width = (u1 - u0 + 0.1333) / 2,
      height = (top + 0.0667 - bottom) / 2;
    for (let tier = 0; tier < 2; tier++)
      for (let c = 0; c < 2; c++) crateCells(t, u0 - 0.0667 + c * width, bottom + tier * height, inner, width, height, n * 4 + tier * 2 + c, 0.9333);
  });
  return t;
}

/**
 * One sawtooth bay, gable to gable: corrugated roofing with a copper ridge roll, the steel clerestory,
 * boarded sheathing on purlins, six Howe trusses (timber chords and diagonals, iron rods with
 * turnbuckles, gusset plates) and five enamel pendant lamps.
 */
function canneryRoof(length: number) {
  const t = Template.span(0.1333, length + 0.1333, 11.4, 14.8, 0, 32);
  const trusses = [2.6667, 8, 13.3333, 18.6667, 24, 29.3333];
  const lamps = [5.3333, 10.6667, 16, 21.3333, 26.6667];
  const roofTop = (u: number) => 13.2 + (1.4 * u) / length;
  const sheath = (u: number) => 12.25 + (1.4 * u) / length;
  const panel = [0.3, length * 0.25, length * 0.5, length * 0.75, length - 0.2667];
  for (let k = 0; k < t.sz; k++) {
    const d = t.d(k);
    const truss = trusses.find((z) => Math.abs(d - z) < 0.1);
    const face = trusses.find((z) => Math.abs(Math.abs(d - z) - 0.1333) < 0.034);
    for (let i = 0; i < t.sx; i++) {
      const u = t.u(i);
      const roof = roofTop(u),
        under = sheath(u);
      const clerestory = u >= length;
      for (let j = 0; j < t.sy; j++) {
        const y = t.y(j);
        let m = 0;
        if (clerestory) {
          if (y >= 13.0 && y < roof + 0.1333) {
            const frame = k % 6 === 0 || Math.floor((y - 13.0) * CELLS) % 6 === 0 || y >= roof;
            m = frame ? (y >= roof ? mint : black) : hash3(Math.floor(k / 6), Math.floor((y - 13) * 2.5), Math.round(length * 10), 9) < 0.15 ? warm : glass;
          }
        } else if (y >= roof - 0.2 && y < roof + (u > length - 0.2667 ? CELL : 0)) {
          // Flush gunmetal seam caps every 60 cm: raised ribs would step with every course of the slope.
          m = u > length - 0.2667 ? mint : k % 9 === 0 ? iron : tile;
        } else if (u < length - 0.2667 && y >= under && y < roof - 0.2) {
          // Solid between the sheathing and the tiles, so neither stepped surface faces the hidden gap.
          m = tile;
        } else if (y >= under - 0.1333 && y < under) {
          m = oak;
        } else if (y < under - 0.1333 && y >= under - 0.2667 && Math.floor(u * CELLS) % 9 < 2) {
          m = walnut;
        } else if (u >= length - 0.2667 && y >= 12.7333 && y < roof - 0.2) {
          // End post and the inner glazing of the clerestory.
          m = u >= length - 0.0667 && y >= 13.0 ? (k % 6 === 0 || Math.floor((y - 13) * CELLS) % 6 === 0 ? black : glass) : y < 13.0 || k % 6 === 0 ? walnut : 0;
        }
        if (truss !== undefined && y < under - 0.1333 && y >= 11.9333) {
          // Howe truss members in the plane of the truss.
          const top = under - 0.1333;
          if (y >= 12.0 && y < 12.2) m = walnut;
          else if (y >= top - 0.2 && y < top) m = walnut;
          else if (u >= length - 0.2667) m = walnut;
          else {
            for (let p = 0; p < 4; p++)
              if (segmentDistance(u, y, panel[p], 12.1, panel[p + 1], sheath(panel[p + 1]) - 0.2) < 0.1) m = oak;
            for (let p = 1; p < 4; p++) {
              const du = Math.abs(u - panel[p]);
              if (du < 0.034 && Math.abs(d - truss) < 0.034) m = iron;
              if (du < 0.1 && Math.abs(y - (12.2 + top) / 2) < 0.1) m = black;
              if (du < 0.034 && y < 12.0) m = brass;
            }
          }
        }
        if (face !== undefined && !m && y >= 11.9333 && y < under - 0.1333)
          for (const p of panel.slice(1, 4)) if (Math.abs(u - p) < 0.0667 && (y < 12.2667 || y > sheath(p) - 0.4)) m = black;
        // Pendant lamps hung from the sheathing at mid bay.
        for (const z of lamps) {
          const rho = Math.hypot(u - length / 2, d - z);
          if (rho < 0.05 && y >= 11.8 && y < under - 0.1333) m = iron;
          const shade = 0.08 + (11.8 - y) * 1.1;
          if (y >= 11.5333 && y < 11.8 && rho < shade) m = y < 11.6 && rho < shade - 0.08 ? light : mint;
          if (y >= 11.4667 && y < 11.5333 && rho < 0.1) m = light;
        }
        if (m) t.set(i, j, k, m);
      }
    }
  }
  return t;
}

/** Timber deck boards, a steel channel edge and joists for one catwalk; steel posts with a timber cap
 * rail along both edges; iron hangers up to the trusses. `deck` gives the z ranges that carry boards. */
function gallery(x0: number, x1: number, z0: number, z1: number, deck: [number, number][], gaps: [number, number][], hangers: number[], alongX = false, floor = 8.2667) {
  const t = alongX ? Template.span(x0 - 0.1333, x1 + 0.1333, floor, 10.0, z0 - 0.0667, z1 + 0.0667) : Template.span(x0 - 0.2, x1 + 0.1333, floor, 12.0667, z0 - 0.0667, z1 + 0.0667);
  const edges = alongX ? [z0, z1] : [x0, x1];
  for (let k = 0; k < t.sz; k++) {
    const z = t.d(k);
    for (let i = 0; i < t.sx; i++) {
      const x = t.u(i);
      const across = alongX ? z : x,
        along = alongX ? x : z;
      const onDeck = deck.some(([a, b]) => along >= a && along < b);
      for (let j = t.j(8.2667); j < t.sy; j++) {
        const y = t.y(j);
        let m = 0;
        const edge = edges.find((e) => Math.abs(across - e) < 0.1333);
        if (onDeck) {
          if (y >= 8.8 && y < 8.8667 && Math.abs(across - (edges[0] + edges[1]) / 2) < (edges[1] - edges[0]) / 2) m = Math.floor((along - 70) * CELLS) % 4 === 3 ? walnut : oak;
          if (y >= 8.3333 && y < 8.9333 && edge !== undefined && Math.abs(across - edge) < 0.0667 + 1e-6 && Math.abs(across - edge) > 0) m = (across - edge) * (edge === edges[0] ? -1 : 1) > 0 ? iron : m;
          if (y >= 8.2667 && y < 8.4 && Math.floor((along - 70) * CELLS) % 9 < 2) m = iron;
        }
        // Railing on both edges, open at stairs and junctions.
        const open = gaps.some(([a, b]) => along >= a && along < b);
        if (edge !== undefined && !open && y >= 8.8667 && y < 9.9333) {
          const offset = Math.abs(across - edge);
          const post = Math.floor((along - 70) * CELLS) % 18 < 2;
          if (offset < 0.0667 && (post || Math.abs(y - 9.2) < 0.034 || Math.abs(y - 9.4667) < 0.034 || y < 8.9333)) m = post ? iron : y < 8.9333 ? walnut : steel;
          if (y >= 9.8 && offset < 0.1) m = walnut;
        }
        // Hangers rise from the outer side of each edge to the truss bottom chords.
        if (!alongX && !open && edge !== undefined && y >= 9.9333 && hangers.some((h) => Math.abs(along - h) < 0.0667) && Math.abs(across - edge) < 0.0667) m = iron;
        if (m) t.set(i, j, k, m);
      }
    }
  }
  return t;
}

/** Survey z of the steel columns under each cannery gallery, past the stairwell. */
export const GALLERY_COLUMNS = [88, 98.8];

/** A riveted steel column over a 20 cm post: base plate, shaft with rivet lines, a bracket cap. */
function columnCells(t: Template, cx: number, cz: number) {
  t.box(cx - 0.3334, 4.8, cz - 0.3334, cx + 0.3334, 8.4, cz + 0.3334, (i, j, k) => {
    const a = Math.abs(t.u(i) - cx),
      c = Math.abs(t.d(k) - cz),
      y = t.y(j);
    if (y < 4.9333) return a < 0.3334 && c < 0.3334 ? iron : 0;
    if (y < 5.0667) return a < 0.2667 && c < 0.2667 ? black : 0;
    if (y >= 8.0667) return a < 0.2 + (y - 8.0667) && c < 0.2 + (y - 8.0667) ? iron : 0;
    if (a >= 0.2 || c >= 0.2) return 0;
    return (a > 0.1334 || c > 0.1334) && Math.floor(y * CELLS) % 6 === 0 && (a < 0.034 || c < 0.034) ? brass : a > 0.1334 && c > 0.1334 ? 0 : iron;
  });
}

/** A wooden crate on its own: planked sides, corner battens, a lid, stencil bars on two faces. */
function crateCells(t: Template, x0: number, y0: number, z0: number, size: number, height: number, seed: number, depth = size) {
  const x1 = x0 + size,
    y1 = y0 + height,
    z1 = z0 + depth;
  const stencil = hash3(seed, 3, 1, 4) < 0.5 ? red : black;
  t.box(x0, y0, z0, x1, y1, z1, (i, j, k) => {
    const x = t.u(i),
      y = t.y(j),
      z = t.d(k);
    const sx = Math.min(x - x0, x1 - x),
      sz = Math.min(z - z0, z1 - z),
      sy = Math.min(y - y0, y1 - y);
    const shell = Math.min(sx, sz, sy) < 0.1334;
    if (!shell) return walnut;
    const corner = sx < 0.1334 && sz < 0.1334;
    if (corner || sy < 0.0667) return walnut;
    if (sx < 0.0667 || sz < 0.0667 || sy < 0.0667) {
      const faceAlong = sx < 0.0667 ? z - z0 : x - x0;
      const faceSize = sx < 0.0667 ? depth : size;
      const row = Math.floor((y - y0) * CELLS);
      if (Math.abs(y - (y0 + y1) / 2) < 0.1 && Math.abs(faceAlong - faceSize / 2) < faceSize * 0.28 && (sx < 0.0667) === (seed % 2 === 0)) return stencil;
      if (Math.abs(faceAlong - faceSize * 0.18) < 0.034 || Math.abs(faceAlong - faceSize * 0.82) < 0.034) return iron;
      return row % 3 === 2 ? walnut : hash3(row, seed, 2, 8) < 0.3 ? trim : oak;
    }
    return 0;
  });
  // Recess the board joints so the crates read as planked, still a cell outside their cores.
  for (let k = t.k(z0); k < t.k(z1); k++)
    for (let j = t.j(y0); j < t.j(y1); j++)
      for (let i = t.i(x0); i < t.i(x1); i++) {
        const x = t.u(i),
          y = t.y(j),
          z = t.d(k);
        const outer = Math.min(x - x0, x1 - x, z - z0, z1 - z) < 0.0667;
        if (outer && Math.floor((y - y0) * CELLS) % 3 === 2 && Math.min(x - x0, x1 - x, z - z0, z1 - z) > 0) {
          if (Math.min(x - x0, x1 - x) > 0.1334 && Math.min(z - z0, z1 - z) > 0.1334) t.set(i, j, k, 0);
        }
      }
}

/** A strapped barrel standing on the floor. */
function barrelCells(t: Template, x: number, y0: number, z: number, seed: number) {
  for (let j = t.j(y0); j < t.j(y0 + 0.8667); j++) {
    const y = t.y(j),
      h = (y - y0) / 0.8667;
    const radius = 0.26 + 0.05 * Math.sin(Math.PI * h);
    for (let k = t.k(z - 0.34); k < t.k(z + 0.34); k++)
      for (let i = t.i(x - 0.34); i < t.i(x + 0.34); i++) {
        const rho = Math.hypot(t.u(i) - x, t.d(k) - z);
        if (rho >= radius) continue;
        const hoop = Math.abs(h - 0.15) < 0.05 || Math.abs(h - 0.85) < 0.05 || Math.abs(h - 0.4) < 0.03;
        const stave = Math.floor(((Math.atan2(t.d(k) - z, t.u(i) - x) + Math.PI) * 16) / Math.PI);
        t.set(i, j, k, hoop ? iron : h > 0.94 ? (rho < radius - 0.07 ? walnut : oak) : (stave + seed) % 3 ? walnut : oak);
      }
  }
}

/** Packing table: a thick timber top, square legs, a lower shelf with stacked tins. */
function tableCells(t: Template, x0: number, z0: number, x1: number, z1: number, seed: number) {
  t.box(x0, 5.6667, z0, x1, 5.8, z1, (i) => (i % 4 === 3 ? walnut : oak));
  t.box(x0 + 0.0667, 5.5333, z0 + 0.0667, x1 - 0.0667, 5.6667, z1 - 0.0667, walnut);
  for (const x of [x0 + 0.0667, x1 - 0.2]) for (const z of [z0 + 0.0667, z1 - 0.2]) t.box(x, 4.8, z, x + 0.1334, 5.6667, z + 0.1334, walnut);
  t.box(x0 + 0.0667, 5.0667, z0 + 0.0667, x1 - 0.0667, 5.1333, z1 - 0.0667, oak);
  for (let n = 0; n < 6; n++) {
    const x = x0 + 0.25 + n * ((x1 - x0 - 0.5) / 5),
      z = z0 + 0.2 + hash3(n, seed, 1, 3) * (z1 - z0 - 0.4);
    t.box(x, 5.8, z, x + 0.1334, 5.8 + (1 + (n % 2)) * 0.1334, z + 0.1334, (i, j) => (j % 2 ? steel : red));
  }
}

/** Fine cannery: walls, sawtooth roof bays, galleries, the packing station over the east sight screen,
 * crate stacks over their 20 cm cores, barrels. */
export function canneryDetail(b: CityBuilder) {
  const long = cached('cannery-long', () => canneryWall(32, 10.5333, 11.6, null));
  // The east opening's sight screens in the loading doors: x 127.2-130.4 (y 5-7.8) and 139.6-142.8 (y 4-6.8).
  const west: [number, number] = [5, 7.8],
    east: [number, number] = [4, 6.8];
  const south = cached('cannery-south', () => canneryWall(22, 15.5333, 16.6, (u) => CANNERY[0] + u, [[-7.8, -4.6, ...west], [4.6, 7.8, ...east]]));
  const north = cached('cannery-north', () => canneryWall(22, 15.5333, 16.6, (u) => CANNERY[0] - u, [[-7.8, -4.6, ...east], [4.6, 7.8, ...west]]));
  place(b, long, 'facade', CANNERY, { turn: 1, shared: true });
  place(b, long, 'facade', CANNERY, { turn: 3, shared: true });
  place(b, south, 'facade', CANNERY);
  place(b, north, 'facade', CANNERY, { turn: 2 });
  for (const [start, length] of SAWTOOTH) {
    const roof = cached('cannery-roof-' + length, () => canneryRoof(length));
    place(b, roof, 'interior', [start, 72], { shared: true, cullDistanceM: ROOF_CULL_M });
  }
  const hangers = [74.6667, 80, 85.3333, 90.6667, 96, 101.3333];
  for (const x of [125, 143]) {
    const walk = gallery(x, x + 2, 73, 103, [
      [73, 75],
      [80.8, 103],
    ], [
      [74.8, 80.8],
      [98.8, 101.2],
    ], hangers, false, 4.8);
    crateStacks(walk, x);
    for (const z of GALLERY_COLUMNS) columnCells(walk, x === 125 ? 126.7 : 143.3, z);
    place(b, walk, 'interior', [0, 0], { cullDistanceM: INTERIOR_CULL_M });
    place(b, cached('cannery-flight', canneryFlight), 'interior', [x, 0], { shared: true, cullDistanceM: CANNERY_FLIGHT_CULL_M });
  }
  place(b, gallery(127, 143, 99, 101, [[127, 143]], [], [], true), 'interior', [0, 0], { cullDistanceM: INTERIOR_CULL_M });
  place(b, packingStation(), 'prop', [0, 0], { cullDistanceM: PROP_CULL_M });
}

/** The 10 x 2 x 2.8 m sight screen in the cannery (east opening) becomes a crate wall on pallets with
 * packing tables along it and barrels at its ends. Its 20 cm block stays as the collision core. */
function packingStation() {
  const t = Template.span(128.6667, 141.3333, 4.8, 7.8, 85.4, 90.6);
  // Pallets, then three tiers of crates over the core (x 130-140, z 87-89, up to 7.6).
  t.box(129.9333, 4.8, 86.9333, 140.0667, 4.9333, 89.0667, (i, j, k) => (k % 4 === 0 || i % 9 === 0 ? walnut : black));
  t.box(129.9333, 4.9333, 86.9333, 140.0667, 5.0, 89.0667, (i) => (i % 4 === 3 ? walnut : oak));
  let n = 0;
  for (let tier = 0; tier < 3; tier++) {
    const y0 = 5.0 + tier * 0.8889,
      height = tier === 2 ? 7.6667 - y0 : 0.8889;
    for (let c = 0; c < 10; c++) {
      const x = 129.9333 + c * 1.01333;
      crateCells(t, x, y0, 86.9333, 1.01333, height, n++, 1.0667);
      crateCells(t, x, y0, 88.0, 1.01333, height, n++, 1.0667);
    }
  }
  // Packing tables along both sides, barrels at the ends.
  tableCells(t, 130.4, 85.6, 134.2, 86.6, 1);
  tableCells(t, 135.8, 85.6, 139.6, 86.6, 2);
  tableCells(t, 130.4, 89.4, 134.2, 90.4, 3);
  tableCells(t, 135.8, 89.4, 139.6, 90.4, 4);
  for (const [x, z] of [
    [129.2, 87.4],
    [129.2, 88.6],
    [140.8, 87.4],
    [140.8, 88.6],
  ])
    barrelCells(t, x, 4.8, z, Math.round(x + z));
  return t;
}

/** Survey z of the crate stacks under each gallery; the stairwell foot and the respawn pad stay clear. */
export const CANNERY_CRATES = [92, 96, 100];

/**
 * Steep riveted steel stair from the cannery floor (4.8) to a gallery (8.8), climbing south along the
 * gallery line in twenty 0.2 m risers on 0.2667 m chequer-plate treads: channel stringers on base
 * plates, closed risers, a post-and-rail guard on both sides and a guard across the stairwell at the
 * gallery's north stub. Drawn with u across the gallery from its west edge and survey z.
 */
function canneryFlight() {
  const t = Template.span(0.0667, 1.9333, 4.8, 9.8667, 74.8667, 80.8667);
  const foot = 75.4667,
    run = 0.2667;
  const treadOf = (z: number) => Math.floor((z - foot) / run);
  for (let k = 0; k < t.sz; k++) {
    const z = t.d(k);
    for (let i = 0; i < t.sx; i++) {
      const u = t.u(i);
      for (let j = 0; j < t.sy; j++) {
        const y = t.y(j);
        let m = 0;
        if (z < 75) {
          // Guard across the stairwell on the north stub, standing on the gallery deck.
          if (u > 0.0667 && u < 1.9333 && y >= 8.8667 && y < 9.8667) {
            const post = Math.abs(u - 0.1) < 0.034 || Math.abs(u - 1.9) < 0.034 || Math.abs(u - 1.0) < 0.034;
            m = post || y >= 9.7333 ? iron : Math.abs(y - 9.3) < 0.034 ? steel : y < 8.9333 ? iron : 0;
          }
        } else if (z >= foot && z < 80.8) {
          const n = treadOf(z);
          const top = 4.8 + 0.2 * (n + 1);
          const line = 4.8 + 0.75 * (z - foot);
          const lane = u > 0.3333 && u < 1.6667;
          const stringer = (u > 0.2 && u < 0.3333) || (u > 1.6667 && u < 1.8);
          const front = (z - foot) % run < CELL;
          if (lane && y < top && y >= top - 0.1333) m = front ? iron : (i + k) % 3 === 0 ? iron : steel;
          else if (lane && front && y < top && y >= top - 0.2667) m = iron;
          else if (stringer && y >= Math.max(4.8, line - 0.2667) && y < line + 0.3333) {
            const rivet = Math.abs(y - line) < 0.034 && k % 4 === 0;
            m = rivet ? brass : iron;
          } else if (stringer && z < foot + 0.2667 && y < 4.8667) m = black;
          else if (stringer && y >= line + 0.3333) {
            // Guard: posts every 0.8 m, a knee rail and a handrail parallel to the pitch.
            const rail = line + 1.2;
            const post = (z - foot) % 0.8 < 2 * CELL && y < rail;
            if (Math.abs(y - rail) < 0.0667 || Math.abs(y - (line + 0.75)) < 0.0667 || post) m = y > rail - 0.0667 ? steel : iron;
          }
        }
        if (m) t.set(i, j, k, m);
      }
    }
  }
  return t;
}

/** Crates under one gallery: pairs stacked over their 20 cm cores and single crates, with barrels. */
function crateStacks(t: Template, x: number) {
  for (const z of CANNERY_CRATES) {
    crateCells(t, x - 0.0667, 4.8, z - 0.0667, 1.7333, 1.5333, Math.round(z + x));
    if (z !== 92) crateCells(t, x - 0.0667, 6.3333, z - 0.0667, 1.7333, 1.5333, Math.round(z + x) + 1);
  }
  for (const z of [84.4, 85.2, 90.6]) barrelCells(t, x + 0.6, 4.8, z, Math.round(z * 3));
  return t;
}

// ------------------------------------------------------------------------------------ Pier 8

/** Survey extents of the three timber piers: x, z, east, south. */
export const PIER_DECKS: [number, number, number, number][] = [
  [160, 80, 182, 96],
  [182, 76, 190, 102],
  [160, 116, 184, 126],
];
/**
 * The two lowering leaves of Pier 8 (fracture hinge members, x 166-174, z 80-96, y 0.2-3.8). Lowering
 * moves their 20 cm cells without a collapse event, so the fine occupancy the simulation derives would
 * stay behind as phantom solids. No fine cell is placed over a leaf from the cap beams up.
 */
export const onHingedLeaf = (x: number, z: number) => x >= 166 && x < 174 && z >= 79.9 && z < 96.1;
/** Survey corners of the crates on the piers. Their 20 cm cores are built in `piers`. */
export const PIER_CRATES: [number, number][] = [
  [161, 82],
  [180, 91],
  [186, 87],
  [166, 120],
];

/** Pile skin with rounded corners. `half` is in cells from the pile axis. */
const inPile = (cu: number, cd: number, half: number) => {
  if (cu >= half || cd >= half) return false;
  const r = half - 3;
  return cu <= r || cd <= r || (cu - r) ** 2 + (cd - r) ** 2 < 3.2 ** 2;
};

/**
 * One cell of a pile bent: tarred timber piles with marine growth and iron collars over the 20 cm posts, the
 * cap beam, X bracing on the +u faces and a waler on the -u faces. Each pile, with the half braces and
 * half walers next to it, is a piece of its own, and so is the cap beam, so a cut pile or a lowered
 * leaf drops only what it carried. `u` is across the bent, `d` along it from the pier edge.
 */
function bentCell(u: number, y: number, d: number, piles: number[], depth: number, seed: number) {
  let m = 0;
  if (y >= 1.7333) return Math.abs(u) < 0.5334 && d >= -0.0667 && d < depth + 0.0667 ? (piles.some((p) => Math.abs(d - p) < 0.0667) && Math.abs(y - 2.07) < 0.07 ? brass : walnut) : 0;
  if (y >= 1.6667) return 0;
  for (const p of piles) {
    const cu = Math.abs(u) * CELLS,
      cd = Math.abs(d - p) * CELLS;
    const collar = y >= 1.2667;
    const strap = Math.abs(y - 0.4) < 0.034 || Math.abs(y + 0.6) < 0.034;
    if (!inPile(cu, cd, collar ? 9 : strap ? 8.5 : 8)) continue;
    const outer = !inPile(cu, cd, collar ? 8 : 7);
    // Marine growth up to a ragged tide line that varies around the pile, not cell by cell, so the
    // skin stays a few long staves and bands.
    const sector = Math.round(Math.atan2(u, d - p) * 6);
    const tide = -0.7 + 0.2 * hash3(sector, Math.round(p * 5), seed, 5);
    if (collar || strap) m = outer && collar && Math.round(cu + cd) % 5 === 0 && y > 1.4 && y < 1.6 ? brass : iron;
    else if (!outer) m = walnut;
    else if (y < tide) m = y < tide - 0.3 ? algae : weed;
    else m = sector % 3 === 0 ? black : walnut;
  }
  for (let n = 0; n + 1 < piles.length; n++) {
    const a = piles[n] + 0.45,
      c = piles[n + 1] - 0.45,
      mid = (piles[n] + piles[n + 1]) / 2;
    if (d < a - 0.1 || d > c + 0.1 || Math.abs(d - mid) < 0.0667) continue;
    if (u >= 0.5334 && u < 0.7333) {
      const crossing = Math.min(segmentDistance(d, y, a, -0.9, c, 1.3), segmentDistance(d, y, a, 1.3, c, -0.9));
      if (crossing < 0.12) m = Math.abs(d - mid) < 0.2 && Math.abs(y - 0.2) < 0.1 ? (u > 0.6667 ? brass : iron) : oak;
    } else if (u < -0.5334 && u > -0.7333 && y >= 0.1333 && y < 0.4) m = y < 0.2 ? walnut : oak;
  }
  return m;
}

/**
 * Everything of one pier in one volume: weathered plank decking with a timber wheel guard on the water
 * edges, cast-iron bollards with coiled rope, the pile bents underneath and the crates on top. Over the
 * hinge leaves each 20 cm column of boards is its own piece, so the boards over a lowered column drop.
 */
function pierStructure(b: CityBuilder, [x0, z0, x1, z1]: [number, number, number, number], seed: number) {
  const t = Template.span(x0 - 0.0667, x1 + 0.0667, -1.2667, 4.4, z0 - 0.0667, z1 + 0.0667);
  const solidColumn = (x: number, z: number) => solidAt(b, x, 2.5, z) || solidAt(b, x, 2.2, z);
  /** Does open water lie beyond the deck edge nearest to (x, z)? */
  const exposed = (x: number, z: number) => {
    const ox = x < x0 + 0.2 ? x0 - 0.1 : x > x1 - 0.2 ? x1 + 0.1 : x;
    const oz = z < z0 + 0.2 ? z0 - 0.1 : z > z1 - 0.2 ? z1 + 0.1 : z;
    return !solidColumn(ox, oz);
  };
  const hinged = (x: number, z = (z0 + z1) / 2) => seed === 0 && onHingedLeaf(x, z);
  const bollards: [number, number][] = [];
  for (let x = x0 + 1; x < x1; x += 4)
    for (const [z, edge] of [
      [z0 + 0.3333, z0],
      [z1 - 0.3333, z1],
    ])
      if (!hinged(x - 0.4) && !hinged(x + 0.4) && exposed(x, edge)) bollards.push([x, z]);
  for (let z = z0 + 3; z < z1 - 1; z += 4)
    for (const [x, edge] of [
      [x0 + 0.3333, x0],
      [x1 - 0.3333, x1],
    ])
      if (exposed(edge, z)) bollards.push([x, z]);
  const piles: number[] = [];
  for (let c = z0 + 2; c < z1; c += 6) piles.push(c - z0);
  const bents: number[] = [];
  for (let a = x0 + 2; a < x1; a += 4) bents.push(a);
  const crates = PIER_CRATES.filter(([x, z]) => x >= x0 && x < x1 && z >= z0 && z < z1);
  for (const [x, z] of crates) crateCells(t, x - 0.0667, 2.8, z - 0.0667, 1.7333, 1.5333, Math.round(x + z));
  for (let k = 0; k < t.sz; k++) {
    const z = t.d(k);
    for (let i = 0; i < t.sx; i++) {
      const x = t.u(i);
      const column = Math.floor(Math.round((x - x0) * CELLS - 0.5) / 3);
      const lane = (((Math.round((x - x0) * CELLS - 0.5)) % 3) + 3) % 3;
      const leaf = hinged(x, z);
      const outside = x < x0 || x >= x1 || z < z0 || z >= z1;
      const rim = Math.min(x - x0, x1 - x, z - z0, z1 - z);
      const run = 2.4 + 1.6 * hash3(column, seed, 0, 2);
      const offset = hash3(column, seed, 1, 2) * run;
      const piece = Math.floor((z - z0 + offset) / run);
      const butt = (z - z0 + offset) % run < CELL;
      const tone = hash3(column, piece, seed, 3);
      const plank = tone < 0.62 ? walnut : tone < 0.86 ? concrete : tile;
      const edgeWater = outside || rim < 0.2 ? exposed(x, z) : false;
      const guard = !outside && rim < 0.2 && edgeWater;
      const bent = bents.find((a) => Math.abs(x - a) < 0.7333);
      for (let j = 0; j < t.sy; j++) {
        if (t.get(i, j, k)) continue;
        const y = t.y(j);
        let m = 0;
        if (leaf && y >= 1.7333) break;
        if (bent !== undefined && y < 2.4) m = bentCell(x - bent, y, z - z0, piles, z1 - z0, seed * 31 + bent);
        // Three rows of boards are the top of the deck; the 20 cm layer below carries them.
        if (outside) {
          if (y >= 1.9333 && y < 2.8667 && edgeWater) m = Math.floor((x + z) * CELLS) % 9 === 0 || y < 2.0 ? black : walnut;
        } else if (y >= 2.6 && y < 2.7333) m = y < 2.6667 ? walnut : plank;
        else if (y >= 2.7333 && y < 2.8) m = lane === 2 || butt ? (plank === walnut ? tile : walnut) : plank;
        else if (guard && y >= 2.8 && y < 3.0) m = rim < 0.1334 ? (y >= 2.9333 ? oak : walnut) : 0;
        if (y >= 2.8)
          for (const [bx, bz] of bollards) {
            const rho = Math.hypot(x - bx, z - bz);
            if (y < 3.0667 && rho < 0.14 + (y < 2.8667 ? 0.06 : 0)) m = black;
            if (y >= 3.0667 && y < 3.2 && rho < 0.21) m = y >= 3.1333 ? iron : black;
            if (hash3(Math.round(bx), Math.round(bz), seed, 6) < 0.45 && y < 2.9333) {
              const sign = bz < (z0 + z1) / 2 ? 1 : -1;
              const coil = Math.hypot(x - bx, z - bz - 0.5 * sign);
              if (coil < 0.3 && coil > 0.08 && Math.floor(coil * CELLS) % 2 === 0 && lane !== 2 && !butt) m = oak;
            }
          }
        if (m) t.set(i, j, k, m);
      }
    }
  }
  return t;
}

/** One gantry A-frame: laced box legs over the 20 cm posts, a riveted top girder, slender X bracing.
 * The north frame also carries the operator's cab: panelled walls, a glazed band, a roof. */
function craneFrame(cab: boolean) {
  const t = cab ? Template.span(-3.4, 3.4, 2.8, 12.1333, -1.0667, 2.0667) : Template.span(-3.4, 3.4, 2.8, 12.1333, -0.8, 0.8);
  for (let j = 0; j < t.sy; j++) {
    const y = t.y(j);
    for (let k = 0; k < t.sz; k++) {
      const d = t.d(k);
      for (let i = 0; i < t.sx; i++) {
        const u = t.u(i);
        let m = 0;
        for (const leg of [-2.4, 2.4]) {
          const a = Math.abs(u - leg),
            c = Math.abs(d);
          if (y < 3.6667 && a < 0.7667 && c < 0.7667) m = y > 3.5333 && (i + k) % 3 === 0 ? brass : iron;
          else if (a < 0.4667 && c < 0.4667) {
            const skin = a >= 0.4 || c >= 0.4;
            const angle = a >= 0.3334 && c >= 0.3334;
            const lace = Math.abs(((y * CELLS) % 12) - (skin && a >= 0.4 ? (d + 0.4667) * CELLS * 0.9 : (u - leg + 0.4667) * CELLS * 0.9)) < 1.2;
            m = !skin ? iron : angle || lace || Math.floor(y * CELLS) % 30 < 2 ? red : black;
          }
        }
        // Top girder with rivet rows and stiffeners.
        if (Math.abs(u) < 3.0667 && y >= 9.9333 && y < 10.8667 && Math.abs(d) < 0.4667) {
          const skin = Math.abs(d) >= 0.4 || y < 10.0 || y >= 10.8;
          m = !skin ? iron : (Math.abs(y - 10.08) < 0.034 || Math.abs(y - 10.72) < 0.034) && i % 3 === 0 ? brass : i % 6 === 0 ? black : red;
        }
        // X bracing in the frame plane.
        if (Math.abs(d) < 0.0667 && y > 3.6667 && y < 9.9333) {
          const brace = Math.min(segmentDistance(u, y, -2.0, 3.8, 2.0, 9.8), segmentDistance(u, y, 2.0, 3.8, -2.0, 9.8));
          if (brace < 0.0667 || (Math.abs(y - 6.8) < 0.0667 && Math.abs(u) < 2.0)) m = red;
          if (Math.abs(u) < 0.12 && Math.abs(y - 6.8) < 0.12) m = black;
        }
        if (cab && u >= -2.4667 && u < 0.0667 && d >= -1.0667 && y >= 6.7333 && y < 9.8) {
          const edge = Math.min(u + 2.4667, 0.0667 - u, d + 1.0667, 2.0667 - d);
          if (y >= 9.6) m = y >= 9.7333 ? (edge < 0.2 ? m : iron) : black;
          else if (edge < 0.0667) m = y >= 7.7333 && y < 9.0667 ? (Math.floor((u + d) * CELLS + 1000) % 8 === 0 ? black : glass) : y < 6.8667 || Math.floor((u + d) * CELLS + 1000) % 12 === 0 ? black : red;
          else if (y < 6.8) m = iron;
        }
        if (m) t.set(i, j, k, m);
      }
    }
  }
  return t;
}

/** The walkway girder between the frames: Warren side trusses, riveted I beams, a checker plate deck,
 * rail beams onto both frames, and the trolley. Survey frame: u = x - 176, d = z. Expansion joints at
 * z 96, 106 and 116 separate the two link sections, which fall on their own, from the frame ends. */
function craneGirder() {
  const t = Template.span(-2.0667, 2.0667, 10.1333, 12.7333, 91.9333, 120.0667);
  for (let k = 0; k < t.sz; k++) {
    const z = t.d(k);
    if ([96, 106, 116].some((joint) => z > joint && z < joint + CELL)) continue;
    const onLink = z >= 96 && z < 116;
    for (let j = 0; j < t.sy; j++) {
      const y = t.y(j);
      for (let i = 0; i < t.sx; i++) {
        const u = t.u(i);
        let m = 0;
        const a = Math.abs(u);
        if (onLink) {
          const phase = (k - t.k(96)) % 30;
          const upright = phase < 2 || phase === 29;
          const flange = y < 10.2667 || (y >= 10.6667 && y < 10.8667);
          if (a < 1.0667 && y >= 10.3333 && y < 10.8667) m = y < 10.8 ? iron : k % 4 === 0 ? iron : steel;
          if (a >= 0.9333 && a < 1.3333) {
            const web = a >= 1.0667 && a < 1.2;
            if (y < 10.8667 && (flange || web || upright)) m = flange ? red : iron;
            if ((j === 2 || j === 7) && phase % 5 === 2 && a < 1.2667) m = brass;
            // Slender diagonals carry the upper running rails. The outer plates
            // span the full flange width only at panel points.
            const rise = (y - 10.8667) / 1.4;
            const slope = Math.floor((z - 96) / 2) % 2 ? 1 - rise : rise;
            const diagonal = rise >= 0 && rise <= 1 && Math.abs(slope - phase / 30) < 0.065;
            const rail = (y >= 11.8 && y < 11.9333) || (y >= 12.2667 && y < 12.4667);
            if (y >= 10.8667 && y < 12.4667 && ((web && (diagonal || rail)) || (upright && a >= 1 && a < 1.2667))) m = red;
            if (y >= 12.4667 && y < 12.6 && a >= 1 && a < 1.2667) m = steel;
          }
          // Trolley on the top chords.
          if (z >= 102.9333 && z < 105.9333 && a < 1.6667 && y >= 11.9333 && y < 12.7333) {
            const wheel = Math.abs(a - 1.1) < 0.2 && Math.abs(((z - 102.9333) % 1.5) - 0.75) < 0.3 && y < 12.3;
            m = wheel ? black : y >= 12.6 ? iron : a > 1.5333 ? black : red;
          }
        } else if (a < 1.2667 && y >= 10.3333 && y < 10.8667) m = a > 1.1333 || y < 10.4 ? red : iron;
        if (m) t.set(i, j, k, m);
      }
    }
  }
  return t;
}

/** Hoist ropes over the 20 cm post, a sheave block and a forged hook. */
function craneHook() {
  const t = Template.span(-0.5333, 0.5333, 7.2, 12.0, -0.5333, 0.5333);
  for (let j = 0; j < t.sy; j++)
    for (let k = 0; k < t.sz; k++)
      for (let i = 0; i < t.sx; i++) {
        const u = t.u(i),
          y = t.y(j) - 1.8,
          d = t.d(k);
        let m = 0;
        if (y >= 7.0667 && Math.abs(u) < 0.1667 && Math.abs(d) < 0.1667) m = Math.abs(u) > 0.1 && Math.abs(d) > 0.1 ? 0 : steel;
        if (y >= 6.1333 && y < 7.0667 && Math.abs(u) < 0.4667 && Math.abs(d) < 0.4667) m = Math.abs(d) > 0.4 ? (Math.hypot(u, y - 6.6) < 0.36 ? red : black) : brass;
        if (y < 6.1333 && Math.abs(d) < 0.0667) {
          const hook = Math.abs(Math.hypot(u - 0.08, y - 5.78) - 0.2) < 0.06 && !(u > 0.12 && y > 5.8);
          if (hook || (Math.abs(u) < 0.0667 && y > 5.9)) m = brass;
        }
        if (m) t.set(i, j, k, m);
      }
  return t;
}

/** Fine Pier 8: the three piers, the gantry crane and its hook. */
export function pierDetail(b: CityBuilder) {
  PIER_DECKS.forEach((pier, n) => place(b, pierStructure(b, pier, n), 'district', [0, 0], { cullDistanceM: PIER_CULL_M }));
  place(b, cached('crane-frame', () => craneFrame(false)), 'district', [176, 94], { cullDistanceM: CRANE_CULL_M });
  place(b, cached('crane-frame-cab', () => craneFrame(true)), 'district', [176, 118], { cullDistanceM: CRANE_CULL_M });
  place(b, craneGirder(), 'district', [176, 0], { cullDistanceM: CRANE_CULL_M });
  place(b, craneHook(), 'prop', [176, 104.6], { cullDistanceM: CRANE_CULL_M });
  placeOwn(b, craneStairTower(), 'district', [0, 0], { cullDistanceM: CRANE_ACCESS_CULL_M });
  placeOwn(b, craneLadder(), 'district', [0, 0], { cullDistanceM: CRANE_ACCESS_CULL_M });
}

/** Footings of the crane stair tower: one 20 cm steel pad under each column, laid on the pier deck. */
export const CRANE_STAIR_FOOTINGS: [number, number][] = [175.0, 178.6].flatMap((x) => [86.4, 87.8, 91.8, 92.8].map((z) => [x, z] as [number, number]));

/**
 * Access stair to the crane walkway on pier 0, inside the gantry's north bay: four steel flights of ten
 * 0.2 m risers round a braced tower of eight columns, two lanes (west climbing south, east climbing
 * north) joined by landings at 4.8 and 8.8 (north) and 6.8 (south). The last flight lands on the
 * girder deck stub at 10.8. Chequer-plate treads, channel stringers, rails on every open side.
 */
function craneStairTower() {
  const t = Template.span(175.0, 178.8, 2.8, 11.8667, 86.4, 93.0667);
  type Flight = { x0: number; x1: number; y0: number; north: boolean };
  const flights: Flight[] = [
    { x0: 177.0, x1: 178.6, y0: 2.8, north: true },
    { x0: 175.2, x1: 176.8, y0: 4.8, north: false },
    { x0: 177.0, x1: 178.6, y0: 6.8, north: true },
    { x0: 175.2, x1: 176.8, y0: 8.8, north: false },
  ];
  const landings: [number, number, number][] = [
    [86.6, 88.0, 4.8],
    [86.6, 88.0, 8.8],
    [92.0, 93.0667, 6.8],
  ];
  const columns = CRANE_STAIR_FOOTINGS.map(([x, z]) => [x, z + (z === 92.8 ? 0.0667 : 0)]);
  for (let k = 0; k < t.sz; k++) {
    const z = t.d(k);
    for (let i = 0; i < t.sx; i++) {
      const x = t.u(i);
      const column = columns.some(([cx, cz]) => x >= cx && x < cx + 0.2 && z >= cz && z < cz + 0.2);
      for (let j = 0; j < t.sy; j++) {
        const y = t.y(j);
        let m = 0;
        if (column && y < 11.6) m = y < 2.8667 ? black : Math.floor(y * CELLS) % 9 === 0 ? brass : iron;
        for (const f of flights) {
          if (m || x < f.x0 || x >= f.x1 || z < 88 || z >= 92) continue;
          const s = f.north ? 92 - z : z - 88;
          const top = f.y0 + 0.2 * (Math.floor(s / 0.4) + 1);
          const line = f.y0 + 0.5 * s;
          const front = s % 0.4 < CELL;
          const lane = x > f.x0 + 0.1333 && x < f.x1 - 0.1333;
          if (lane && y < top && y >= top - 0.1333) m = front ? black : (i + k) % 3 === 0 ? iron : steel;
          else if (lane && front && y < top && y >= top - 0.2667) m = iron;
          else if (!lane && y >= Math.max(2.8, line - 0.2) && y < line + 0.2667) m = Math.abs(y - line) < 0.034 && k % 4 === 0 ? brass : iron;
          else if (!lane && y >= line + 0.2667) {
            const rail = line + 1.1;
            const post = s % 0.8 < 2 * CELL && y < rail;
            if (Math.abs(y - rail) < 0.0667 || Math.abs(y - (line + 0.7)) < 0.0667 || post) m = y > rail - 0.0667 ? steel : iron;
          }
        }
        for (const [z0, z1, top] of landings) {
          if (m || z < z0 || z >= z1 || x < 175.2 || x >= 178.6) continue;
          if (y < top && y >= top - 0.1333) m = (i + k) % 3 === 0 ? iron : steel;
          else if (y < top - 0.1333 && y >= top - 0.3333 && (x < 175.3333 || x > 178.4667 || z < z0 + 0.1333 || z > z1 - 0.1333)) m = iron;
          else if (y >= top && y < top + 1.1667) {
            const outer = z0 < 90 ? z < z0 + 0.1333 : z > z1 - 0.1333;
            const side = x < 175.3333 || x > 178.4667;
            if (outer || side) {
              const along = outer ? x : z;
              const post = (along * CELLS) % 12 < 2;
              if (y >= top + 1.0333 || Math.abs(y - (top + 0.6)) < 0.034 || post || y < top + 0.0667) m = y >= top + 1.0333 ? steel : iron;
            }
          }
        }
        // The last tread meets the girder stub; a plate closes the joint.
        if (!m && x > 175.3333 && x < 176.6667 && z >= 91.8 && z < 92 && y >= 10.6667 && y < 10.8) m = steel;
        // Cross bracing on the east face and below the first landing on the north face.
        if (!m && x >= 178.6667 && x < 178.8) {
          for (const [ya, yb] of [[2.8, 6.8], [6.8, 10.8]] as [number, number][]) {
            if (y < ya || y >= yb || z < 88.2 || z >= 91.8) continue;
            const a = (z - 88.2) / 3.6;
            if (Math.abs(y - (ya + a * (yb - ya))) < 0.1 || Math.abs(y - (yb - a * (yb - ya))) < 0.1) m = iron;
          }
        }
        if (!m && z >= 86.4 && z < 86.5333 && y >= 3.0 && y < 4.5333 && x >= 175.2 && x < 178.6) {
          const a = (x - 175.2) / 3.4;
          if (Math.abs(y - (3.0 + a * 1.5333)) < 0.1 || Math.abs(y - (4.5333 - a * 1.5333)) < 0.1) m = iron;
        }
        if (m) t.set(i, j, k, m);
      }
    }
  }
  return t;
}

/** A caged service ladder up the east leg of the pier-2 gantry frame. */
function craneLadder() {
  const t = Template.span(178.8, 179.8, 2.8, 10.6667, 117.4, 118.6);
  for (let k = 0; k < t.sz; k++) {
    const z = t.d(k);
    for (let i = 0; i < t.sx; i++) {
      const x = t.u(i);
      for (let j = 0; j < t.sy; j++) {
        const y = t.y(j);
        let m = 0;
        const rail = x >= 179.2 && x < 179.3333 && (Math.abs(z - 117.6333) < 0.067 || Math.abs(z - 118.3667) < 0.067);
        if (rail) m = y < 2.8667 ? black : steel;
        if (x >= 179.2 && x < 179.3333 && z > 117.7 && z < 118.3 && Math.floor((y - 2.8) * CELLS) % 4 === 3) m = iron;
        if (x < 179.2 && (Math.abs(z - 117.6333) < 0.067 || Math.abs(z - 118.3667) < 0.067) && Math.floor((y - 2.8) * CELLS) % 18 === 9) m = iron;
        if (y > 5.0) {
          const rho = Math.hypot(x - 179.2667, z - 118);
          const hoop = Math.floor((y - 5) * CELLS) % 12 < 2 && rho > 0.37 && rho < 0.5 && x > 179.2;
          const strap = rho > 0.37 && rho < 0.5 && x > 179.2667 && (Math.abs(z - 118) < 0.034 || Math.abs(Math.abs(z - 118) - 0.3) < 0.034);
          if (hoop || strap) m = iron;
        }
        if (m) t.set(i, j, k, m);
      }
    }
  }
  return t;
}

// ------------------------------------------------------------------------ freight buildings

/** The masonry shell has a 40 cm wall, with openings spaced at roughly three metres.
 * Use the original bay centres (including the off-centre door on even bay counts).
 * The inner wall and recessed glazing remain part of the destructible structure. */
export function industrialFacade(b: CityBuilder, lot: Parcel) {
  const { x, z, east, south, base, floors, roof, purpose } = lot;
  const faces = [
    [x, south, east - x, 0],
    [east, south, south - z, 1],
    [east, z, east - x, 2],
    [x, z, south - z, 3],
  ] as const;
  for (const [a, c, length, turn] of faces) {
    const reverse = turn === 1 || turn === 2;
    const count = Math.max(2, Math.floor(length / 3));
    const spacing = length / count;
    const half = snap(spacing / 2 - 0.6);
    const entry = industrialEntry(lot, turn === 3, count);
    const centre = (bay: number) => snap((bay + 0.5) * spacing);
    // Replace the projecting belts, sills and outer bars. Keep the steps, floors
    // and the strip of masonry behind every pilaster and lintel.
    const strip = (start: number, bottom: number, end: number, top: number, depth: number) => {
      if (turn === 0) b.box(x + start, bottom, south + depth, x + end, top, south + 0.4, 0);
      if (turn === 1) b.box(east + depth, bottom, z + start, east + 0.4, top, z + end, 0);
      if (turn === 2) b.box(x + start, bottom, z - 0.4, x + end, top, z - depth, 0);
      if (turn === 3) b.box(x - 0.4, bottom, z + start, x - depth, top, z + end, 0);
    };
    strip(0, base, length, roof + 0.8, 0);
    for (let level = 0; level < floors; level++) {
      for (let bay = 0; bay < count; bay++) {
        if (!level && bay === entry) continue;
        const mid = centre(bay);
        strip(mid - half, base + level * 4 + 1, mid + half, base + level * 4 + 3, -0.2);
      }
    }
    const flight = (turn === 1 && base > street(east)) || (turn === 3 && base > street(x));
    const key = [purpose, length, floors, entry, reverse, flight, lot.id % 2].join('-');
    const wall = cached(key, () => {
      const height = floors * 4;
      const t = Template.span(0, length, 0, height + 1, -CELL, 7 * CELL);
      const waterfront = purpose !== 'loft';
      const accent = purpose === 'fish' ? mint : purpose === 'sail' ? red : lot.id % 2 ? walnut : iron;
      const masonry = (i: number, j: number) => {
        if (purpose === 'sail') return j % 5 === 0 ? stone : cream;
        if (purpose === 'fish') return j % 8 === 0 ? concrete : stone;
        return brickTone(i, j, length);
      };
      for (let i = 0; i < t.sx; i++) {
        const along = reverse ? length - t.u(i) : t.u(i);
        const bay = Math.floor(along / spacing);
        const distance = Math.abs(along - centre(bay));
        const pier = Math.min(along % spacing, spacing - (along % spacing));
        for (let j = 0; j < t.sy; j++) {
          const level = Math.floor(j / 60);
          const row = j % 60;
          const door = !level && bay === entry;
          let m = masonry(i, j), depth = 1;
          if (level === floors) {
            // Corbel table, recessed parapet panels and limestone coping.
            if (row < 3) [m, depth] = [accent, 7];
            else if (row < 5) [m, depth] = [stone, 5];
            else if (row >= 12) [m, depth] = [row === 12 ? accent : trim, row === 12 ? 4 : 5];
            else if (pier < 0.32 || row === 5 || row === 11) [m, depth] = [stone, 3];
          } else if (pier < 0.23) {
            [m, depth] = row < 9 || row >= 49 ? [stone, 5] : [waterfront ? accent : masonry(i, j), 3];
          } else if (row >= 51) {
            [m, depth] = row < 55 && i % 6 < 3 ? [stone, 4] : row === 55 || row >= 58 ? [trim, 5] : [accent, 3];
          } else if (door && distance < 1.2 && row < 42) {
            continue;
          } else if (door && distance < 1.4 && row < 47) {
            [m, depth] = row === 43 && i % 5 === 0 ? [brass, 5] : [accent, 4];
          } else if (!door && distance < half && row >= 15 && row < 45) {
            // Steel factory lights in three rows, with a paired centre stile.
            const bar = distance < CELL || Math.abs(distance - half / 2) < CELL / 2;
            const frame = distance > half - CELL || row === 15 || row === 44;
            if (frame || bar || row === 25 || row === 35) [m, depth] = [accent, frame ? 3 : 1];
            else [m, depth] = [(level + bay) % 3 ? glass : warm, 0];
          } else if (!door && distance < half + 0.2 && row >= 12 && row < 49) {
            if (row < 15) [m, depth] = [trim, row === 12 ? 3 : 5];
            else if (row >= 45) [m, depth] = [distance < 0.13 ? trim : stone, distance < 0.13 ? 5 : 3];
            else [m, depth] = [accent, 2];
          } else if (row < 6) [m, depth] = [row === 5 ? accent : stone, 2];
          // Leave the full 80 cm clear between the handrail and the facade.
          if (flight && j < 36) depth = 0;
          for (let k = 0; k <= depth; k++) t.set(i, j, k, m);
        }
      }
      return t;
    });
    place(b, wall, 'facade', [a, c], { turn, shared: true, elevation: base, houseId: lot.id, cullDistanceM: 360 });
  }
}

// ------------------------------------------------------------------------ service crossings

/** Projecting ashlar corbels with steel bearing pads under the studio links.
 * The points of support are set into the walls, beneath the studio deck cut. */
export function bridgeBearings(b: CityBuilder, x: number, z: number, length: number, width: number, y: number, top: number, horizontal: boolean) {
  const t = Template.span(-0.2, length + 0.2, Math.min(y, top) - 2, Math.max(y, top) - 0.4, -width / 2 - 0.2, width / 2 + 0.2);
  for (const far of [false, true]) {
    const height = far ? top : y;
    for (const sign of [-1, 1]) {
      const centre = sign * (width / 2 - 0.2);
      for (let row = 0; row < 18; row++) {
        const reach = (6 + Math.floor(row / 3) * 2) * CELL;
        const level = height - 1.8 + row * CELL;
        const radius = row >= 15 ? 0.4 : 0.3333;
        t.box(far ? length - reach : -0.2, level, centre - radius, far ? length + 0.2 : reach, level + CELL, centre + radius,
          row >= 16 ? iron : row === 15 ? trim : row % 3 === 0 ? concrete : stone);
      }
    }
  }
  place(b, t, 'district', [x, z], { turn: horizontal ? 0 : 3 });
}

/** Steel stringers, transverse sleepers and open lattice sides. Local u follows the
 * span. The oak wear course and the soffit both clear the snapped supporting slab. */
export function serviceBridge(b: CityBuilder, x: number, z: number, length: number, width: number, y: number, top: number, horizontal: boolean) {
  const half = width / 2;
  const t = Template.span(0, length, Math.min(y, top) - 2, Math.max(y, top) + 1.4, -half - 0.2, half + 0.2);
  for (let i = 0; i < t.sx; i++) {
    const u = t.u(i);
    const edge = Math.min(i, t.sx - 1 - i);
    const line = y + (top - y) * u / length;
    const deck = Math.round(line * CELLS) / CELLS;
    const phase = i % 30;
    const upright = phase < 2 || edge < 2;
    const crossbeam = phase < 3 || edge < 3;
    const slice = (low: number, left: number, high: number, right: number, material: number) =>
      t.box(u - CELL / 2, deck + low, left, u + CELL / 2, deck + high, right, material);
    // Three cells of tread and a closed soffit keep the coarse slab inside on a grade.
    slice(-CELL, -half, 2 * CELL, half, i % 4 === 0 ? walnut : oak);
    slice(-0.6, -half, -0.4, half, iron);
    if (crossbeam) slice(-0.7333, -half, -0.6, half, steel);
    for (const side of [-1, 1]) {
      const beam = side * (half - CELL);
      const member = (bottom: number, upper: number, radius: number, material: number) =>
        slice(bottom * CELL, beam - radius * CELL, upper * CELL, beam + radius * CELL, material);
      // Rolled I section, bolted splice plates and cap angles.
      member(-11, -9, 3, steel);
      member(-9, 0, crossbeam ? 2 : 1, iron);
      member(0, 3, 3, steel);
      if (phase === 0 || phase === 2 || phase % 6 === 3) {
        for (const row of [-8, -2]) member(row, row + 1, crossbeam ? 3 : 2, brass);
      }
      // Open diamond lattice in two-metre bays, capped with a varnished rail.
      member(3, 5, 1, iron);
      member(17, 19, 2, iron);
      member(19, 20, 2, walnut);
      if (upright) member(3, 19, 2, steel);
      else {
        const rise = (phase % 15) * 12 / 15;
        for (const diagonal of [rise, 12 - rise]) member(4 + diagonal, 6 + diagonal, 1, steel);
      }
      // Stepped bearing stones lock the outer web into the end wall. The
      // triangular steel knee reaches out to the second floor beam.
      if (edge < 17) {
        member(-13, -11, 4, stone);
        member(-14, -13, 4, trim);
        member(-29 + edge, -13, 2, iron);
        if (edge < 7) member(-30, -14, 4, edge < 5 ? stone : steel);
        if (edge % 4 === 1) member(-12, -11, 4, brass);
      }
    }
  }
  place(b, t, 'district', [x, z], { turn: horizontal ? 0 : 3 });
}

// ------------------------------------------------------------------------ SoMa and waterfront lots

/** Depth of an entry flight out from the wall, metres: slim enough that a 4 m SoMa alley keeps
 * 3.2 m clear past a flight on one side. */
export const ENTRY_FLIGHT_DEPTH_M = 0.8;

/**
 * Stone treads, cheek and rail of an entry flight that runs along a facade: a landing in front of the
 * door at the floor, then `steps - 1` steps of 0.2 m down to the street, 0.8 m out from the wall. The
 * 20 cm core under it stops 20 cm short of each tread top; three fine rows make the top, so the derived
 * occupancy is the same staircase. Drawn with u along the wall in the direction of descent (or against
 * it when mirrored), d out from the wall face and y from the floor.
 */
function entryFlightTemplate(steps: number, mirror: boolean) {
  const D = ENTRY_FLIGHT_DEPTH_M;
  const end = 1.2 + 0.4 * (steps - 1);
  const t = mirror ? Template.span(-end - 0.0667, 1.2667, -0.2 * steps - 0.4, 1.1333, 0, D + 0.0667) : Template.span(-1.2667, end + 0.0667, -0.2 * steps - 0.4, 1.1333, 0, D + 0.0667);
  const topAt = (u: number) => (u < 1.2 ? 0 : -0.2 * Math.min(steps - 1, Math.floor((u - 1.2) / 0.4) + 1));
  const railed = steps > 2;
  for (let i = 0; i < t.sx; i++) {
    const u = mirror ? -t.u(i) : t.u(i);
    if (u > end + 0.0667) continue;
    const top = topAt(Math.max(-1.2, Math.min(u, end - 0.01)));
    const front = u >= 1.2 && (u - 1.2) % 0.4 > 0.4 - CELL - 1e-6;
    const landingEdge = u < 1.2 && u > 1.1333;
    const railY = u < 1.2 ? 0.9667 : 0.9667 - 0.5 * (u - 1.2);
    for (let k = 0; k < t.sz; k++) {
      const d = t.d(k);
      for (let j = 0; j < t.sy; j++) {
        const y = t.y(j);
        let m = 0;
        const cheek = d > D || u < -1.2;
        if (!cheek && u < end && y < top && y >= top - 0.2) m = front || landingEdge || d > D - 0.0667 ? concrete : stone;
        else if (cheek && y < top) m = Math.floor((y + 4) * CELLS) % 6 === 0 ? concrete : stone;
        else if (cheek && railed && y >= top && y < railY + 0.0667) {
          const along = d > D ? u : d;
          const post = Math.floor((along + 2) * CELLS + 1e-6) % 9 < 2;
          if (y >= railY - 0.0667 || post || y < top + 0.0667) m = y >= railY - 0.0667 ? walnut : iron;
        }
        if (m) t.set(i, j, k, m);
      }
    }
  }
  return t;
}

/** Fine dressing of an entry flight built by `masonry` along an east or west face. */
export function entryFlight(b: CityBuilder, edge: number, centre: number, base: number, steps: number, side: 1 | -1, dir: 1 | -1) {
  const mirror = side === 1 ? dir === 1 : dir === -1;
  const t = cached(`entry-flight-${steps}-${mirror ? 1 : 0}`, () => entryFlightTemplate(steps, mirror));
  place(b, t, 'facade', [edge, centre], { turn: side === 1 ? 1 : 3, elevation: base, shared: true, cullDistanceM: 360 });
}

/** A loft work corner: a walnut desk on steel trestles with a brass lamp and papers, two chairs, and a
 * steel-framed shelving divider of books. Drawn from the lot's north-east inner corner (x west, z south). */
function loftWorkCorner() {
  const t = Template.span(-5.4, -0.6, 0, 2.2667, 1.6, 6.4);
  const bindings = [red, mint, slate, cream, walnut, terracotta, iron, trim];
  // Desk.
  t.box(-3.4, 0.7333, 2.4, -0.8, 0.8, 3.4, (i) => (i % 5 === 0 ? oak : walnut));
  for (const x of [-3.2667, -1.0667]) {
    t.box(x, 0, 2.5333, x + 0.1333, 0.7333, 2.6667, steel);
    t.box(x, 0, 3.1333, x + 0.1333, 0.7333, 3.2667, steel);
    t.box(x, 0.3333, 2.6667, x + 0.1333, 0.4, 3.1333, steel);
  }
  t.box(-3.2, 0.8, 2.6, -2.6, 0.8667, 3.0, trim);
  t.box(-1.4, 0.8, 2.6, -1.3333, 1.3333, 2.6667, brass);
  t.box(-1.4, 1.2667, 2.6667, -1.3333, 1.3333, 2.9333, brass);
  t.box(-1.4667, 1.1333, 2.8667, -1.2667, 1.2667, 3.0667, brass);
  // Chairs on the south side of the desk.
  for (const x of [-2.8, -1.6]) {
    t.box(x, 0.4, 3.6667, x + 0.5333, 0.4667, 4.2, oak);
    for (const dx of [0, 0.4667]) for (const dz of [3.6667, 4.1333]) t.box(x + dx, 0, dz, x + dx + 0.0667, 0.4, dz + 0.0667, iron);
    t.box(x, 0.4667, 4.1333, x + 0.5333, 0.9333, 4.2, oak);
  }
  // Shelving divider: four steel uprights, five shelves, books.
  for (const x of [-5.4, -3.8, -2.2, -0.7333]) t.box(x, 0, 6.0, x + 0.1333, 2.2, 6.4, iron);
  for (let n = 0; n < 5; n++) {
    const y = 0.1333 + n * 0.5;
    t.box(-5.4, y, 6.0, -0.6, y + 0.0667, 6.4, walnut);
    if (n === 4) continue;
    for (let i = t.i(-5.2667); i < t.i(-0.7333); i++) {
      const seed = hash3(i, n, 7, 9);
      if (seed < 0.18) continue;
      const height = 0.2667 + Math.floor(seed * 3) * 0.0667;
      for (let j = t.j(y + 0.0667); j < t.j(y + 0.0667 + height); j++) for (let k = t.k(6.0667); k < t.k(6.3333); k++) t.set(i, j, k, bindings[Math.floor(seed * 97) % bindings.length]);
    }
  }
  return t;
}

/** A loft sitting corner: a rug, a three-seat sofa, a low walnut table and a standard lamp. Drawn from
 * the lot's south-west inner corner (x east, z north). */
function loftSittingCorner(cloth: number) {
  const t = Template.span(0.8, 4.6667, 0, 1.6, -4.4, -0.8);
  t.box(0.8, 0, -4.4, 4.4, 0.0667, -1.0, (i, j, k) => {
    const x = t.u(i),
      z = t.d(k);
    const edge = Math.min(x - 0.8, 4.4 - x, z + 4.4, -1.0 - z);
    return edge < 0.1334 ? red : edge < 0.2667 ? ochre : (i + k) % 6 === 0 ? cream : terracotta;
  });
  // Sofa against the south: base, back, arms, cushions.
  t.box(1.0, 0.0667, -2.0, 3.8, 0.2667, -1.1333, walnut);
  t.box(1.0, 0.2667, -1.3333, 3.8, 0.8667, -1.1333, cloth);
  for (const x of [1.0, 3.6]) t.box(x, 0.2667, -2.0, x + 0.2, 0.6667, -1.1333, cloth);
  for (let n = 0; n < 3; n++) t.box(1.2 + n * 0.8 + 0.0334, 0.2667, -2.0, 1.2 + (n + 1) * 0.8 - 0.0334, 0.4667, -1.3333, cloth);
  t.box(1.3333, 0.4667, -1.4667, 1.8, 0.8, -1.3333, ochre);
  t.box(3.0, 0.4667, -1.4667, 3.4667, 0.8, -1.3333, cream);
  // Low table and lamp.
  t.box(1.6, 0.3333, -3.4, 3.2, 0.4, -2.6, walnut);
  for (const x of [1.6667, 3.0667]) for (const z of [-3.3333, -2.7333]) t.box(x, 0.0667, z, x + 0.0667, 0.3333, z + 0.0667, walnut);
  t.box(4.2, 0.0667, -1.6, 4.4667, 0.1333, -1.3333, iron);
  t.box(4.3, 0.1333, -1.5, 4.3667, 1.3333, -1.4333, iron);
  t.box(4.1333, 1.3333, -1.6667, 4.5333, 1.6, -1.2667, (i, j) => (j % 2 ? trim : cream));
  return t;
}

/** Fish market counters along the south wall: steel counters with ice beds and the catch, a scale,
 * and stacked fish crates between them. Drawn from the lot's south-west inner corner. */
function fishCounters(length: number) {
  const t = Template.span(4.8, length - 0.8, 0, 1.4, -2.8, -0.6);
  for (let x = 5.0; x + 2.6 <= length - 1.0; x += 4.4) {
    t.box(x, 0, -2.6, x + 2.6, 0.8, -1.6, (i, j, k) => (j === 0 || i % 13 === 0 ? iron : steel));
    t.box(x + 0.0667, 0.8, -2.5333, x + 2.5333, 0.9333, -1.6667, enamel);
    for (let n = 0; n < 7; n++) {
      const fx = x + 0.2 + n * 0.32,
        fz = -2.3333 + (n % 2) * 0.2667;
      t.box(fx, 0.9333, fz, fx + 0.2667, 1.0, fz + 0.1333, n % 3 === 0 ? terracotta : n % 3 === 1 ? concrete : slate);
      t.box(fx + 0.2667, 0.9333, fz + 0.0334, fx + 0.3333, 1.0, fz + 0.1, black);
    }
    t.box(x + 2.0, 0.9333, -1.8667, x + 2.4, 1.0667, -1.6667, brass);
    t.box(x + 2.1333, 1.0667, -1.8667, x + 2.2667, 1.3333, -1.8, brass);
    if (x + 4.4 + 2.6 <= length - 1.0) {
      for (const y0 of [0, 0.6]) {
        crateCells(t, x + 2.9333, y0, -2.4667, 0.8667, 0.6, Math.round(x + y0 * 5), 0.8667);
        t.box(x + 3.0, y0 + 0.0667, -2.4, x + 3.7333, y0 + 0.5333, -1.6667, walnut);
      }
    }
  }
  return t;
}

/** Sail loft: a long cutting table with a canvas bolt unrolled on it, rope coils and a bolt rack.
 * Drawn from the lot's south-west inner corner. */
function sailLoft(length: number) {
  const t = Template.span(5.0, length - 0.8, 0, 1.8, -4.2, -0.6);
  const x1 = Math.min(length - 1.4, 14);
  t.box(5.4, 0.8, -3.4, x1, 0.8667, -2.0, (i) => (i % 9 === 0 ? walnut : oak));
  for (let x = 5.5333; x < x1 - 0.1; x += 2.2) for (const z of [-3.3333, -2.1333]) t.box(x, 0, z, x + 0.1333, 0.8, z + 0.1333, walnut);
  t.box(5.6, 0.8667, -3.2667, x1 - 0.4, 0.9333, -2.1333, cream);
  t.box(5.6, 0.9333, -3.3333, 5.8667, 1.2, -2.0667, enamel);
  for (let x = 6.4; x < x1 - 0.5; x += 1.6) t.box(x, 0.8667, -3.2667, x + 0.0667, 0.9333, -2.1333, red);
  // Rope coils on the floor.
  for (const [cx, cz] of [[6.2, -1.2], [7.4, -1.1]] as [number, number][])
    for (let j = 0; j < 3; j++)
      for (let k = t.k(cz - 0.4); k < t.k(cz + 0.4); k++)
        for (let i = t.i(cx - 0.4); i < t.i(cx + 0.4); i++) {
          const rho = Math.hypot(t.u(i) - cx, t.d(k) - cz);
          if (rho < 0.38 && rho > 0.12 && Math.floor(rho * CELLS + j) % 2 === 0) t.set(i, j, k, oak);
          else if (rho < 0.38 && rho > 0.12 && j === 0) t.set(i, j, k, walnut);
        }
  // Bolt rack on the wall side: a steel frame holding canvas rolls.
  const rx = Math.min(length - 3.0, 16);
  for (const x of [rx, rx + 1.8]) t.box(x, 0, -1.0, x + 0.1333, 1.8, -0.7333, iron);
  for (let n = 0; n < 3; n++) {
    const y = 0.3 + n * 0.5;
    t.box(rx, y, -1.0, rx + 1.9333, y + 0.0667, -0.7333, iron);
    t.box(rx + 0.1333, y + 0.0667, -0.9333, rx + 1.8, y + 0.3333, -0.8, n === 1 ? red : enamel);
  }
  return t;
}

/** Loft, fish and sail dressing for one storey of a 20 cm lot. */
export function industrialInterior(b: CityBuilder, lot: Parcel, level: number) {
  const { x, z, east, south, purpose, id } = lot;
  const y = lot.base + 4 * level;
  const options = { elevation: y, shared: true, cullDistanceM: 30 };
  if (purpose === 'loft') {
    if (east - x > 10) place(b, cached('loft-work', loftWorkCorner), 'interior', [east, z], options);
    if (south - z > 10) {
      const cloth = [mint, slate, terracotta][id % 3];
      place(b, cached(`loft-sitting-${cloth}`, () => loftSittingCorner(cloth)), 'interior', [x + (south - z <= 12 ? 1.6 : 0), south], options);
    }
  } else if (purpose === 'fish') {
    place(b, cached(`fish-counters-${east - x}`, () => fishCounters(east - x)), 'interior', [x, south], options);
  } else if (purpose === 'sail') {
    place(b, cached(`sail-loft-${east - x}`, () => sailLoft(east - x)), 'interior', [x, south], options);
  }
}

/** Thin standing seams on a closed deck. Leave the existing parapet, vent and stair house clear. */
export function industrialRoof(b: CityBuilder, lot: Parcel, deep: boolean) {
  const { x, z, east, south, roof } = lot;
  const t = Template.span(x + 0.4, east - 0.4, roof, roof + 4 * CELL, z + 0.4, south - 0.4);
  for (let k = 0; k < t.sz; k++) for (let i = 0; i < t.sx; i++) {
    const u = t.u(i), d = t.d(k);
    if (deep && u < x + 4.6 && d < z + 8) continue;
    if (u > east - 3 && u < east - 1 && d > south - 2.6 && d < south - 1) continue;
    const seam = (i + 6) % 24 === 0;
    for (let j = 0; j < (seam ? 4 : 3); j++) t.set(i, j, k, mint);
  }
  placeOwn(b, t, 'facade', [0, 0], { houseId: lot.id, cullDistanceM: 360 });
}

/** Interior stair of a 20 cm lot, the roof flight arriving in a stair house. */
export function industrialStair(b: CityBuilder, lot: Parcel, level: number) {
  const { x, z, roof, floors, purpose } = lot;
  const y = lot.base + 4 * level;
  const top = level === floors - 1;
  fineStairs(b, x + 0.8, y, z + 1.8, 'timber', false, top ? 0 : STAIR_GUARD.west | STAIR_GUARD.east | STAIR_GUARD.far);
  if (top) fineStairHouse(b, x + 0.8, roof, z + 1.8, purpose === 'loft' ? brick : concrete);
}

/**
 * A lacquered lattice over each 2F window of the Lantern Gate halls, on the faces the halls and the
 * street see: a red frame, a lattice of bars on a four-cell grid with the warm panel showing between.
 * `windows` are [u0, u1] spans along the wall; the wall plane is at `plane` with the faces at plane
 * and plane + 0.4 (x walls run along z, end walls along x).
 */
/** Draw one lattice row (a hall side or end wall) into the shared gate lattice template, world coordinates. */
function drawGateLattice(t: Template, alongX: boolean, plane: number, from: number, to: number, windows: [number, number][]) {
  for (let k = 0; k < t.sz; k++)
    for (let i = 0; i < t.sx; i++) {
      const along = alongX ? t.u(i) : t.d(k);
      const across = alongX ? t.d(k) : t.u(i);
      if (along < from || along >= to || across < plane - 0.0667 || across >= plane + 0.4667) continue;
      if (across > plane && across < plane + 0.4) continue;
      const w = windows.find(([a, c]) => along > a - 0.0667 && along < c + 0.0667);
      if (!w) continue;
      for (let j = 0; j < t.sy; j++) {
        const y = t.y(j);
        const frame = along < w[0] + 0.0667 || along > w[1] - 0.0667 || y < 10.0667 || y > 11.9333;
        const cell = Math.floor((along - w[0]) * CELLS + 1e-6),
          row = Math.floor((y - 10) * CELLS + 1e-6);
        const lattice = cell % 4 === 0 || row % 4 === 0 || (cell + row) % 8 === 2;
        if (frame || lattice) t.set(i, j, k, frame && (y < 9.9334 || y > 12.0666) ? walnut : red);
      }
    }
}

/** Red lattices in the upper hall windows: both sides and both ends in one volume, so one renderer row. */
export function gateWindowLattices(b: CityBuilder) {
  const t = Template.span(79.9333, 112.0667, 9.8667, 12.1333, 23.9333, 46.0667);
  const sideWindows: [number, number][] = [30, 32, 34, 36, 38].map((z) => [z, z + 1.4]);
  for (const side of [80, 111.6]) drawGateLattice(t, false, side, 29.8, 39.6, sideWindows);
  const endWindows: [number, number][] = [81, 85, 89, 93, 97, 101, 105, 109].map((x) => [x, x + 2]);
  for (const end of [24, 45.6]) drawGateLattice(t, true, end, 80.8, 111.2, endWindows);
  placeOwn(b, t, 'interior', [0, 0], { cullDistanceM: 360 });
}

/** The court's tea bar with stools and four tea tables with stools, at 1/15 m, in one volume. */
export function gateCourtFurniture(b: CityBuilder) {
  const t = Template.span(87.2, 105.4, 5.2, 6.6, 24.8, 45.2);
  t.box(100.0, 5.2, 40.0, 105.0, 6.2, 41.2, (i, j, k) => {
    const x = t.u(i),
      y = t.y(j),
      z = t.d(k);
    if (y < 5.3333) return black;
    const panel = (x - 100) % 1.0 < 0.0667 || y > 6.0667 || y < 5.4;
    return panel ? red : Math.abs(z - 40.0) < 0.07 && (x * CELLS) % 6 < 1 ? brass : walnut;
  });
  t.box(99.8, 6.2, 39.8, 105.2, 6.3333, 41.4, (i, j, k) => (Math.min(t.u(i) - 99.8, 105.2 - t.u(i), t.d(k) - 39.8, 41.4 - t.d(k)) < 0.0667 ? walnut : stone));
  for (let n = 0; n < 4; n++) {
    const x = 100.6 + n * 1.1;
    t.box(x, 6.3333, 40.6, x + 0.1333, 6.4667, 40.8667, (i, j) => (j % 2 ? brass : enamel));
  }
  // Stools in front of the bar (north side).
  for (let n = 0; n < 4; n++) {
    const x = 100.8 + n * 1.1;
    t.box(x - 0.1667, 5.8, 39.6, x + 0.2, 5.8667, 39.9333, red);
    t.box(x - 0.0334, 5.2, 39.7333, x + 0.0667, 5.8, 39.8, iron);
  }
  // Tea tables, each with six round stools, about plan centres on the court floor (y 5.2).
  for (const cz of [26, 44])
    for (const cx of [89, 102]) {
      const y = 5.2;
      t.box(cx - 1.6, y + 0.6667, cz - 0.5333, cx + 1.6, y + 0.7333, cz + 0.5333, (i) => ((i - t.i(cx - 1.6)) % 8 === 0 ? red : walnut));
      for (const x of [-1.4667, 1.3333]) for (const z of [-0.4, 0.2667]) t.box(cx + x, y, cz + z, cx + x + 0.1333, y + 0.6667, cz + z + 0.1333, red);
      for (const x of [-1.0, 0.0, 1.0])
        for (const z of [-0.9, 0.9]) {
          for (let k = t.k(cz + z - 0.2); k < t.k(cz + z + 0.2); k++)
            for (let i = t.i(cx + x - 0.2); i < t.i(cx + x + 0.2); i++)
              if (Math.hypot(t.u(i) - cx - x, t.d(k) - cz - z) < 0.2) for (let j = t.j(y + 0.3333); j < t.j(y + 0.4); j++) t.set(i, j, k, walnut);
          t.box(cx + x - 0.0667, y, cz + z - 0.0667, cx + x + 0.0667, y + 0.3333, cz + z + 0.0667, red);
        }
      for (const x of [-0.8, 0.6]) t.box(cx + x, y + 0.7333, cz - 0.1, cx + x + 0.2, y + 0.8667, cz + 0.1, enamel);
    }
  placeOwn(b, t, 'interior', [0, 0], { cullDistanceM: 40 });
}

/**
 * South-east seawall: along the diagonal shore (x + z = 316, z 156..168) and the straight quay at x 148
 * (z 168..179.2), a granite face from the water to the paving that hides the 20 cm stepping, a coping
 * that overhangs the water by a cell, and an iron rail with brass caps set back on the coping.
 */
function seawallTemplate(b: CityBuilder, x0: number, x1: number, z0: number, z1: number) {
  const t = Template.span(x0, x1, -1.2, 5.0, z0, z1);
  // Signed distance inland from the analytic shoreline, metres.
  const inland = (x: number, z: number) => (z < 168 ? (316 - x - z) / Math.SQRT2 : 148 - x);
  const along = (x: number, z: number) => (z < 168 ? (z - x) / Math.SQRT2 : z);
  for (let k = 0; k < t.sz; k++) {
    const z = t.d(k);
    if (z < 156 || z >= 179.2) continue;
    for (let i = 0; i < t.sx; i++) {
      const x = t.u(i);
      const s = inland(x, z);
      if (s < -0.1667 || s >= 0.4) continue;
      const a = along(x, z);
      // Paving height at the quay, sampled a little inland.
      const top = Math.round(surfaceElevation(x + (z < 168 ? -0.3 : -0.3), z + (z < 168 ? -0.3 : 0)) * 5) / 5;
      for (let j = 0; j < t.sy; j++) {
        const y = t.y(j);
        let m = 0;
        if (y < top) {
          // Face: only where the 20 cm quay leaves water or air in front of the smooth line.
          if (s < 0.0667 && !solidAt(b, x, y, z)) {
            const course = Math.floor((y + 1.2) * CELLS / 4);
            m = y < -1.0 ? algae : (Math.floor(a * CELLS / 9) + course) % 2 === 0 && Math.floor((y + 1.2) * CELLS) % 4 === 0 ? concrete : course % 5 === 0 ? tile : stone;
          }
        } else if (y < top + 0.1333) m = s < -0.1 ? concrete : stone;
        else if (s > 0.0667 && s < 0.2 && y < top + 1.1333) {
          const post = Math.floor(a * CELLS + 1e-6) % 18 < 2;
          const rail = y >= top + 1.0 || Math.abs(y - (top + 0.6)) < 0.0667;
          if (post || rail) m = post && y >= top + 1.0667 ? brass : iron;
        }
        if (m) t.set(i, j, k, m);
      }
    }
  }
  return t;
}

export function southEastSeawall(b: CityBuilder) {
  placeOwn(b, seawallTemplate(b, 147.4, 160.6, 155.8, 168.2), 'district', [0, 0], { cullDistanceM: 360 });
  placeOwn(b, seawallTemplate(b, 147.4, 148.6, 168.2, 179.2), 'district', [0, 0], { cullDistanceM: 360 });
}
