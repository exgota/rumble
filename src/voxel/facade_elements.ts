/**
 * Joinery and masonry of a house front: walls, double-hung sashes, hoods, raised panels,
 * colonnettes, string courses and the bracketed cornice.
 *
 * Elements are drawn either on a `Facet` (s along a face, n outward from its outer layer), so the
 * same window serves the flat wall and all three faces of an angled bay, or as mouldings that follow
 * the plan outline `FrontPlan.front(u, v)` and so mitre around the bays.
 */
import { VoxelMat } from '../shared/v4_protocol';
import { BAY_PROJECTION, WALL_FACE, type FacadeGrid } from './facade_grid';
import { hash3 } from './noise';

export interface BaySpan {
  u0: number;
  width: number;
  vBottom: number;
  vTop: number;
}

export interface FacadePalette {
  wall: VoxelMat;
  wallVariation: VoxelMat;
  coursing: 'brick' | 'clapboard' | 'smooth';
  trim: VoxelMat;
  sash: VoxelMat;
  panel: VoxelMat;
  frieze: VoxelMat;
  base: VoxelMat;
  baseVariation: VoxelMat;
  door: VoxelMat;
  doorPanel: VoxelMat;
}

export class FrontPlan {
  constructor(readonly width: number, readonly bays: readonly BaySpan[]) {}

  bayAt(u: number, v: number): BaySpan | undefined {
    return this.bays.find((bay) => u >= bay.u0 && u < bay.u0 + bay.width && v >= bay.vBottom && v < bay.vTop);
  }

  /** Outermost wall layer at column u, row v: the wall face, or the 45 degree bay outline. */
  front(u: number, v: number): number {
    const bay = this.bayAt(u, v);
    if (!bay) return WALL_FACE;
    return WALL_FACE + Math.min(BAY_PROJECTION, Math.min(u - bay.u0, bay.u0 + bay.width - 1 - u) + 1);
  }
}

export interface Facade {
  grid: FacadeGrid;
  plan: FrontPlan;
  palette: FacadePalette;
  seed: number;
}

/** A vertical face. `at` maps (s along the face, n outward) to grid (u, p). */
export interface Facet {
  length: number;
  at(s: number, n: number): [number, number];
}

export const flatFacet = (u0: number, length: number, face = WALL_FACE): Facet => ({
  length,
  at: (s, n) => [u0 + s, face + n],
});

/** The three faces of an angled bay, downhill return first. */
export function bayFacets(u0: number, width: number): [Facet, Facet, Facet] {
  const P = BAY_PROJECTION;
  return [
    { length: P, at: (s, n) => [u0 + s - n, WALL_FACE + 1 + s] },
    { length: width - 2 * P, at: (s, n) => [u0 + P + s, WALL_FACE + P + n] },
    { length: P, at: (s, n) => [u0 + width - 1 - s + n, WALL_FACE + 1 + s] },
  ];
}

export function put(facade: Facade, facet: Facet, s: number, v: number, n: number, material: number): void {
  const [u, p] = facet.at(s, n);
  facade.grid.set(u, v, p, material);
}

/** Fill s in [s0, s1), v in [v0, v1), n in [n0, n1) on a facet. */
export function slab(facade: Facade, facet: Facet, s0: number, s1: number, v0: number, v1: number, n0: number, n1: number, material: number): void {
  for (let s = s0; s < s1; s++) for (let v = v0; v < v1; v++) for (let n = n0; n < n1; n++) put(facade, facet, s, v, n, material);
}

// ------------------------------------------------------------------------------------- walls

function wallMaterial(facade: Facade, u: number, v: number): VoxelMat {
  const { wall, wallVariation, coursing } = facade.palette;
  if (coursing === 'brick') {
    // Running bond: 20 cm stretchers in one-cell courses, offset half a brick on alternate rows.
    const brick = Math.floor((2 * u + 3 * (v & 1)) / 6);
    return hash3(brick, v, 3, facade.seed) < 0.24 ? wallVariation : wall;
  }
  if (coursing === 'smooth') return hash3(u >> 3, v >> 2, 5, facade.seed) < 0.06 ? wallVariation : wall;
  return wall;
}

/** Three-cell wall shell following the plan, rows [v0, v1). `courseBase` aligns the clapboard laps. */
export function wallShell(facade: Facade, u0: number, u1: number, v0: number, v1: number, courseBase: number): void {
  const { grid, plan, palette } = facade;
  for (let u = u0; u < u1; u++)
    for (let v = v0; v < v1; v++) {
      const f = plan.front(u, v);
      const material = wallMaterial(facade, u, v);
      for (let p = f - 2; p <= f; p++) grid.set(u, v, p, material);
      // The lower edge of each 20 cm board stands proud and casts the lap shadow. Bays are panelled.
      if (palette.coursing === 'clapboard' && f === WALL_FACE && (((v - courseBase) % 3) + 3) % 3 === 0) grid.set(u, v, f + 1, material);
    }
}

// ------------------------------------------------------------------------------------- mouldings

/** A level moulding following the plan, reaching `n` cells beyond the wall face. */
export function band(facade: Facade, u0: number, u1: number, v0: number, v1: number, n: number, material: number): void {
  const { grid, plan } = facade;
  for (let u = u0; u < u1; u++)
    for (let v = v0; v < v1; v++) {
      const f = plan.front(u, v);
      // Returns past the corner of the lot carry only the projecting part.
      for (let p = u < 0 ? 1 : f - 2; p <= f + n; p++) grid.set(u, v, p, material);
    }
}

/** A row of dentils: blocks two cells wide on a three-cell module, `n` proud of a one-cell bed. */
export function dentils(facade: Facade, u0: number, u1: number, v0: number, v1: number, n: number, material: number): void {
  const { grid, plan } = facade;
  for (let u = u0; u < u1; u++)
    for (let v = v0; v < v1; v++) {
      const f = plan.front(u, v);
      const reach = (((u % 3) + 3) % 3) < 2 ? n : 1;
      for (let p = u < 0 ? 1 : f - 2; p <= f + reach; p++) grid.set(u, v, p, material);
    }
}

/** A scrolled bracket, `width` cells wide, whose projection per row is `profile`, bottom first. */
export function bracket(facade: Facade, u0: number, v0: number, width: number, profile: readonly number[], material: number): void {
  const { grid, plan } = facade;
  for (let du = 0; du < width; du++)
    profile.forEach((n, row) => {
      // The scroll's outer cheeks sit one cell back from the centre rib.
      const reach = width > 2 && (du === 0 || du === width - 1) ? n - 1 : n;
      const f = plan.front(u0 + du, v0 + row);
      for (let p = f + 1; p <= f + reach; p++) grid.set(u0 + du, v0 + row, p, material);
    });
}

// ------------------------------------------------------------------------------------- windows

export type Hood = 'none' | 'cornice' | 'pediment';
export type Hanging = 'none' | 'drapes' | 'blind';

export interface SashSpec {
  s0: number;
  width: number;
  v0: number;
  height: number;
  casing?: number;
  hood?: Hood;
  hanging?: Hanging;
  lit?: boolean;
  /** Sill brackets and apron; off where a spandrel moulding already runs below. */
  apron?: boolean;
}

/**
 * Double-hung wood sash in a glazed reveal. The upper sash rides one cell forward of the lower one,
 * the glass sits 13-20 cm behind the casing face.
 */
export function sashWindow(facade: Facade, facet: Facet, spec: SashSpec): void {
  const { trim, sash } = facade.palette;
  const { s0, width, v0, height } = spec;
  const casing = spec.casing ?? 2;
  const s1 = s0 + width;
  const v1 = v0 + height;
  const mid = v0 + Math.floor(height / 2);
  const glass = spec.lit ? VoxelMat.GlassWarmLit : VoxelMat.GlassDark;

  slab(facade, facet, s0, s1, v0, v1, -2, 5, VoxelMat.Air);
  for (let s = s0; s < s1; s++)
    for (let v = v0; v < v1; v++) {
      const stile = s === s0 || s === s1 - 1;
      if (v < mid) {
        put(facade, facet, s, v, -2, stile || v < v0 + 2 ? sash : glass);
        if (stile || v < v0 + 2) put(facade, facet, s, v, -1, sash);
      } else if (v === mid) {
        put(facade, facet, s, v, -2, sash);
        put(facade, facet, s, v, -1, sash);
      } else {
        put(facade, facet, s, v, -1, stile || v === v1 - 1 ? sash : glass);
        if (stile || v === v1 - 1) put(facade, facet, s, v, 0, sash);
      }
    }

  // Jamb and head liners, then the casing standing proud of the wall.
  slab(facade, facet, s0 - 1, s0, v0, v1 + 1, -2, 1, trim);
  slab(facade, facet, s1, s1 + 1, v0, v1 + 1, -2, 1, trim);
  slab(facade, facet, s0, s1, v1, v1 + 1, -2, 1, trim);
  slab(facade, facet, s0 - casing, s0, v0, v1 + casing, 1, 2, trim);
  slab(facade, facet, s1, s1 + casing, v0, v1 + casing, 1, 2, trim);
  slab(facade, facet, s0, s1, v1, v1 + casing, 1, 2, trim);
  // Ears where the head casing returns, and plinth blocks at the sill.
  for (const s of [s0 - casing, s1 + casing - 1]) {
    put(facade, facet, s, v1 + casing - 1, 2, trim);
    put(facade, facet, s, v0, 2, trim);
  }

  // Sill stool and apron.
  slab(facade, facet, s0 - casing - 1, s1 + casing + 1, v0 - 1, v0, -2, 3, trim);
  if (spec.apron ?? true) {
    slab(facade, facet, s0 - casing, s1 + casing, v0 - 2, v0 - 1, -2, 2, trim);
    put(facade, facet, s0 - casing, v0 - 3, 1, trim);
    put(facade, facet, s1 + casing - 1, v0 - 3, 1, trim);
  }

  hood(facade, facet, s0 - casing, s1 + casing, v1 + casing, spec.hood ?? 'none');

  const hanging = spec.hanging ?? 'none';
  // The rod behind the top rail carries the cloth.
  if (hanging !== 'none') slab(facade, facet, s0, s1, v1 - 1, v1, -3, -1, VoxelMat.PlasterCream);
  if (hanging === 'drapes') {
    for (let v = v0; v < v1; v++) {
      const gathered = v > v0 + height * 0.55 ? 3 : v > v0 + height * 0.3 ? 2 : 3;
      for (let t = 1; t <= gathered && 2 * t < width; t++) {
        put(facade, facet, s0 + t, v, -3, VoxelMat.PlasterCream);
        put(facade, facet, s1 - 1 - t, v, -3, VoxelMat.PlasterCream);
      }
    }
  } else if (hanging === 'blind') slab(facade, facet, s0, s1, mid + 3, v1, -3, -2, VoxelMat.PlasterCream);
}

/** Head moulding over a window or window pair, spanning casing edges [s0, s1) from row v. */
export function hood(facade: Facade, facet: Facet, s0: number, s1: number, v: number, style: Hood): void {
  const { trim, panel } = facade.palette;
  if (style === 'none') return;
  if (style === 'cornice') {
    slab(facade, facet, s0, s1, v, v + 1, 1, 2, panel);
    for (let s = s0; s < s1; s++) slab(facade, facet, s, s + 1, v + 1, v + 2, 1, (s - s0) % 3 < 2 ? 4 : 2, trim);
    slab(facade, facet, s0 - 2, s1 + 2, v + 2, v + 3, 0, 5, trim);
    slab(facade, facet, s0 - 1, s1 + 1, v + 3, v + 4, 0, 3, trim);
    return;
  }
  slab(facade, facet, s0 - 2, s1 + 2, v, v + 1, 0, 4, trim);
  const half = (s1 - s0 + 4) / 2;
  const rise = Math.max(3, Math.round(half * 0.36));
  for (let s = s0 - 2; s < s1 + 2; s++) {
    const fromEdge = Math.min(s - (s0 - 2), s1 + 1 - s);
    const top = Math.min(rise, Math.ceil(((fromEdge + 1) * rise) / half));
    for (let t = 1; t <= top; t++) slab(facade, facet, s, s + 1, v + t, v + t + 1, 0, t > top - 2 ? 4 : 2, t > top - 2 ? trim : panel);
  }
}

// ------------------------------------------------------------------------------------- panels and posts

/** Sunk panel: a raised moulding frame around a flush field. */
export function panelFrame(facade: Facade, facet: Facet, s0: number, s1: number, v0: number, v1: number): void {
  const { trim, panel } = facade.palette;
  for (let s = s0; s < s1; s++)
    for (let v = v0; v < v1; v++) {
      const edge = s === s0 || s === s1 - 1 || v === v0 || v === v1 - 1;
      put(facade, facet, s, v, 0, panel);
      put(facade, facet, s, v, 1, edge ? trim : VoxelMat.Air);
    }
}

/** Slender engaged colonnette, two cells wide, with a moulded base and capital. */
export function colonnette(facade: Facade, facet: Facet, s: number, v0: number, v1: number): void {
  const { trim } = facade.palette;
  slab(facade, facet, s, s + 2, v0, v1, 1, 3, trim);
  for (const from of [v0, v1 - 3]) slab(facade, facet, s - 1, s + 3, from, from + 1, 1, 4, trim);
  slab(facade, facet, s, s + 2, v0 + 1, v0 + 2, 1, 4, trim);
  slab(facade, facet, s - 1, s + 3, v1 - 1, v1, 1, 4, trim);
}
