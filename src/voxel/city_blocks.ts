/**
 * Masonry buildings for the San Francisco slice: Financial District commercial blocks (Block C),
 * Edwardian flats on the outer hill rows, the low plaza hall and background skyline towers.
 *
 * Same lot-local frame as the Victorian builder: u along +Z (uphill), a into the lot from the
 * frontage line, world cell = (frontI + dir * a, j, k0 + u). Facades are built to the frontage.
 */
import { VoxelMat } from '../shared/v4_protocol';
import type { VictorianHouseInfo } from './city_layout';
import { CityContext, edgeI, edgeK, lowerY, mm } from './city_grid';

export type MasonryStyle = 'commercial' | 'flats' | 'tower' | 'hall';

export interface MasonryBuildingSpec {
  style: MasonryStyle;
  street: VictorianHouseInfo['street'];
  frontX: number;
  dir: 1 | -1;
  zMin: number;
  zMax: number;
  depthM: number;
  storeys: number;
  groundStoreyCells: number;
  upperStoreyCells: number;
  facade: VoxelMat;
  /** Secondary facade material mixed in by hash (brick variation); same as facade for none. */
  facadeAlt: VoxelMat;
  trim: VoxelMat;
  glass: VoxelMat;
  litFraction: number;
  storefront: boolean;
  awning?: VoxelMat;
  cornice: 'heavy' | 'light';
  /** Treat all four walls as street facades (towers, hall); otherwise front plus exposed sides. */
  allSides: boolean;
  exposedLow: boolean;
  exposedHigh: boolean;
  windowW: number;
  pitch: number;
  /** Continuous glass ribbons instead of punched windows (modern towers). */
  ribbon: boolean;
  /** Floor slabs every N storeys (1 = every storey). */
  slabEvery: number;
  stackedBays: boolean;
  /** Inset crown over the top two storeys (towers). */
  crown: boolean;
}

const AIR = VoxelMat.Air;

const enum Plane {
  Front = 0,
  Back = 1,
  Low = 2,
  High = 3,
}

export function buildMasonryBuilding(ctx: CityContext, spec: MasonryBuildingSpec): VictorianHouseInfo {
  return new MasonryBuilder(ctx, spec).build();
}

class MasonryBuilder {
  readonly W: number;
  readonly D: number;
  readonly k0: number;
  readonly frontI: number;
  readonly dir: number;
  readonly g: Int32Array;
  readonly gMin: number;
  readonly gMax: number;
  readonly slabTops: number[] = [];
  readonly jR: number;
  readonly salt: number;
  readonly twoLayer: boolean;
  topJ = 0;
  builtSlabs: number[] = [];

  constructor(
    readonly ctx: CityContext,
    readonly spec: MasonryBuildingSpec,
  ) {
    this.k0 = edgeK(spec.zMin);
    this.W = edgeK(spec.zMax) - this.k0;
    this.D = Math.round(spec.depthM * 5);
    this.dir = spec.dir;
    this.frontI = spec.dir > 0 ? edgeI(spec.frontX) : edgeI(spec.frontX) - 1;
    this.g = new Int32Array(this.W);
    let gMin = 1 << 30;
    let gMax = -1;
    for (let u = 0; u < this.W; u++) {
      this.g[u] = ctx.terrain.ground(this.k0 + u);
      gMin = Math.min(gMin, this.g[u]);
      gMax = Math.max(gMax, this.g[u]);
    }
    this.gMin = gMin;
    this.gMax = gMax;
    const jF1 = gMax + 1;
    this.slabTops.push(jF1);
    let j = jF1 + spec.groundStoreyCells;
    for (let n = 1; n <= spec.storeys; n++) {
      this.slabTops.push(j);
      j += spec.upperStoreyCells;
    }
    this.jR = this.slabTops[spec.storeys];
    this.salt = ctx.nextBuildingId();
    this.twoLayer = spec.style !== 'tower';
  }

  put(u: number, a: number, j: number, v: number): void {
    this.ctx.world.set(this.frontI + this.dir * a, j, this.k0 + u, v);
    if (v !== AIR && j >= this.topJ) this.topJ = j + 1;
  }

  get(u: number, a: number, j: number): number {
    return this.ctx.world.get(this.frontI + this.dir * a, j, this.k0 + u);
  }

  /** Plane frame for a wall: s along the wall, d = 0 skin, negative outward. */
  putP(plane: Plane, s: number, d: number, j: number, v: number, inset = 0): void {
    switch (plane) {
      case Plane.Front:
        this.put(s, inset + d, j, v);
        break;
      case Plane.Back:
        this.put(s, this.D - 1 - inset - d, j, v);
        break;
      case Plane.Low:
        this.put(inset + d, s, j, v);
        break;
      default:
        this.put(this.W - 1 - inset - d, s, j, v);
    }
  }

  planeLength(plane: Plane): number {
    return plane === Plane.Front || plane === Plane.Back ? this.W : this.D;
  }

  hash(u: number, a: number, j: number, salt: number): number {
    return this.ctx.hash(this.frontI + this.dir * a, j, this.k0 + u, salt + this.salt * 1013);
  }

  /** Brick facades mix two brick tones per cell; stone facades use the alternate as course lines. */
  facadeAt(u: number, a: number, j: number): VoxelMat {
    const { facade, facadeAlt } = this.spec;
    if (facadeAlt === facade) return facade;
    const brick = facade === VoxelMat.BrickRed || facade === VoxelMat.BrickWarm;
    if (brick) return this.hash(u, a, j, 5) < 0.32 ? facadeAlt : facade;
    return j % 5 === 0 ? facadeAlt : facade;
  }

  storeyHeight(n: number): number {
    return this.slabTops[n + 1] - this.slabTops[n];
  }

  build(): VictorianHouseInfo {
    const { spec } = this;
    const crownStart = spec.crown && spec.storeys > 4 ? this.slabTops[spec.storeys - 2] : this.jR;
    this.buildShell(0, this.W, 0, this.D, this.slabTops[0] - 1, crownStart, true);
    this.buildPlinth();
    if (crownStart < this.jR) {
      const inset = 6;
      this.buildShell(inset, this.W - inset, inset, this.D - inset, crownStart - 1, this.jR, false);
      for (let a = 0; a < this.D; a++) for (let u = 0; u < this.W; u++) this.put(u, a, crownStart - 1, VoxelMat.RoofSlate);
    }
    const planes: Plane[] = [Plane.Front];
    if (spec.allSides) planes.push(Plane.Back, Plane.Low, Plane.High);
    else {
      if (spec.exposedLow) planes.push(Plane.Low);
      if (spec.exposedHigh) planes.push(Plane.High);
    }
    const crownInset = crownStart < this.jR ? 6 : 0;
    for (const plane of planes) {
      this.buildFacade(plane, crownStart, crownInset);
      this.buildRoofline(plane, crownInset);
    }
    if (!spec.allSides) {
      // Alley-side rear wall: every other window bay, no pilasters or cornice.
      this.buildFacade(Plane.Back, crownStart, crownInset, true);
      this.buildRoofline(Plane.Back, 0, true);
    }
    if (spec.stackedBays) this.buildStackedBays();
    this.buildRoofDeck(crownInset);
    return this.info();
  }

  /** Box shell with floor slabs between rows [jLo, jHi). */
  buildShell(u0: number, u1: number, a0: number, a1: number, jLo: number, jHi: number, withSlabs: boolean): void {
    const { spec } = this;
    const slabMat = spec.style === 'tower' ? VoxelMat.Sidewalk : VoxelMat.WoodPlank;
    const slabRows = new Set<number>();
    const joistRows = new Set<number>();
    for (let n = 0; n <= spec.storeys; n++) {
      if (n !== 0 && n !== spec.storeys && n % spec.slabEvery !== 0) continue;
      const t = this.slabTops[n];
      slabRows.add(t - 1);
      if (spec.style === 'commercial' || spec.style === 'flats') joistRows.add(t - 2);
    }
    for (let j = jLo; j < jHi; j++) {
      const slab = slabRows.has(j);
      const joist = joistRows.has(j);
      if (slab && withSlabs) this.builtSlabs.push(j + 1);
      for (let a = a0; a < a1; a++)
        for (let u = u0; u < u1; u++) {
          const r = Math.min(u - u0, u1 - 1 - u, a - a0, a1 - 1 - a);
          let m: number = AIR;
          if (r === 0) m = this.facadeAt(u, a, j);
          else if (r === 1 && this.twoLayer) m = slab ? slabMat : VoxelMat.PlasterCream;
          else if (slab) m = slabMat;
          else if (joist && (a & 1) === 0) m = VoxelMat.WoodStud;
          else if (spec.style !== 'tower' && (u - u0) % 20 === 10 && (a - a0) % 20 === 10) m = VoxelMat.WoodStud; // columns
          if (m !== AIR) this.put(u, a, j, m);
        }
    }
  }

  /** Masonry plinth from the sloped ground up to the ground floor. */
  buildPlinth(): void {
    const jF1 = this.slabTops[0];
    for (let a = 0; a < this.D; a++)
      for (let u = 0; u < this.W; u++) {
        const r = Math.min(u, this.W - 1 - u, a, this.D - 1 - a);
        for (let j = this.g[u]; j < jF1 - 1; j++) {
          if (r <= 1) this.put(u, a, j, r === 0 ? this.spec.trim : this.facadeAt(u, a, j));
          else if (j === jF1 - 2) this.put(u, a, j, VoxelMat.Sidewalk);
        }
      }
  }

  buildFacade(plane: Plane, crownStart: number, crownInset: number, rear = false): void {
    const { spec } = this;
    const len = this.planeLength(plane);
    const margin = 3;
    const usable = len - 2 * margin;
    const bays = Math.max(1, Math.floor((usable + (spec.pitch - spec.windowW)) / spec.pitch));
    const span = bays * spec.pitch - (spec.pitch - spec.windowW);
    const first = margin + Math.floor((usable - span) / 2);
    const windowStarts: number[] = [];
    for (let b = 0; b < bays; b++) if (!rear || b % 2 === 0) windowStarts.push(first + b * spec.pitch);
    const glassDepth = this.twoLayer ? 1 : 0;

    for (let n = 0; n < spec.storeys; n++) {
      const jf = this.slabTops[n];
      const h = this.storeyHeight(n);
      const inCrown = jf >= crownStart;
      const inset = inCrown ? crownInset : 0;
      const sLo = inCrown ? crownInset : 0;
      const sHi = inCrown ? len - crownInset : len;
      if (n === 0 && spec.storefront && plane === Plane.Front) {
        this.buildStorefront(windowStarts, jf);
        continue;
      }
      if (spec.ribbon) {
        for (let s = sLo + 2; s < sHi - 2; s++)
          for (let j = jf + 3; j < jf + h - 3; j++) {
            const mullion = (s - sLo) % 4 === 0;
            const lit = this.hash(s, plane, Math.floor(s / 4) * 1000 + n, 7) < spec.litFraction;
            this.putP(plane, s, 0, j, mullion ? spec.facade : lit ? VoxelMat.GlassWarmLit : spec.glass, inset);
          }
        continue;
      }
      const jb = jf + (n === 0 ? 4 : 3);
      const wh = Math.max(6, h - (n === 0 ? 8 : 7));
      for (const s0 of windowStarts) {
        if (s0 < sLo + 1 || s0 + spec.windowW > sHi - 1) continue;
        const lit = this.hash(s0, plane, jb, 9) < spec.litFraction;
        const glass = lit ? VoxelMat.GlassWarmLit : spec.glass;
        const door = n === 0 && !spec.storefront && plane === Plane.Front && s0 === windowStarts[Math.floor(bays / 2)];
        for (let s = s0; s < s0 + spec.windowW; s++)
          for (let j = door ? jf : jb; j < jb + wh; j++) {
            const meet = !door && j === jb + Math.floor(wh / 2) && spec.style !== 'tower';
            this.putP(plane, s, 0, j, AIR, inset);
            if (glassDepth === 1) this.putP(plane, s, 1, j, door ? (j < jf + 8 ? VoxelMat.WoodPlank : VoxelMat.GlassWarmLit) : meet ? spec.trim : glass, inset);
            else this.putP(plane, s, 0, j, glass, inset);
          }
        if (spec.style !== 'tower') {
          for (let s = s0 - 1; s <= s0 + spec.windowW; s++) {
            this.putP(plane, s, -1, jb - 1, spec.trim, inset);
            this.putP(plane, s, -1, jb + wh, spec.trim, inset);
            this.putP(plane, s, 0, jb + wh, spec.trim, inset);
          }
          if (spec.style === 'commercial') for (let s = s0 - 1; s <= s0 + spec.windowW; s++) this.putP(plane, s, -1, jb + wh + 1, spec.trim, inset);
        }
      }
      // Storey band.
      if (spec.style !== 'tower') for (let s = sLo; s < sHi; s++) this.putP(plane, s, -1, jf - 1, spec.trim, inset);
    }
    // Pilasters between window bays on commercial and hall facades.
    if (!rear && (spec.style === 'commercial' || spec.style === 'hall')) {
      const top = crownStart < this.jR ? crownStart : this.jR - 4;
      for (let b = 0; b <= bays; b++) {
        const s = first + b * spec.pitch - Math.ceil((spec.pitch - spec.windowW) / 2) - 1;
        if (s < 0 || s + 1 >= len) continue;
        for (let j = this.slabTops[0]; j < top; j++) {
          this.putP(plane, s, -1, j, spec.trim === VoxelMat.WoodTrim ? spec.facade : spec.trim);
          this.putP(plane, s + 1, -1, j, spec.trim === VoxelMat.WoodTrim ? spec.facade : spec.trim);
        }
      }
    }
  }

  /** Ground-floor shopfronts: bulkhead, warm-lit display glass, transom, blank sign band, awnings, doors. */
  buildStorefront(windowStarts: number[], jf: number): void {
    const { spec } = this;
    const awning = spec.awning ?? VoxelMat.PlasterTerracotta;
    windowStarts.forEach((s0, idx) => {
      const sL = s0 - 1;
      const sR = s0 + spec.windowW + 1;
      const lit = this.hash(s0, 0, jf, 11) < 0.7;
      const door = idx % 3 === 1;
      for (let s = sL; s < sR; s++) {
        for (let j = jf; j < jf + 21; j++) {
          const rel = j - jf;
          let outer: number = AIR;
          let inner: number = AIR;
          if (rel < 3) {
            outer = door && s >= s0 && s < s0 + 3 ? AIR : spec.trim;
            inner = door && s >= s0 && s < s0 + 3 ? AIR : VoxelMat.WoodPlank;
          } else if (rel < 16) {
            const mullion = (s - sL) % 4 === 0;
            if (door && s >= s0 && s < s0 + 3) inner = rel < 14 ? (rel > 8 ? VoxelMat.GlassWarmLit : VoxelMat.WoodPlank) : spec.trim;
            else inner = mullion ? VoxelMat.MetalGunmetal : lit ? VoxelMat.GlassWarmLit : VoxelMat.GlassDark;
          } else if (rel === 16) {
            outer = spec.trim;
            inner = spec.trim;
          } else if (rel < 19) {
            inner = lit ? VoxelMat.GlassWarmLit : VoxelMat.GlassDark;
          } else {
            outer = this.facadeAt(s, 0, j);
            inner = VoxelMat.PlasterCream;
          }
          this.put(s, 0, j, outer);
          this.put(s, 1, j, inner);
          if (rel < 19 && (inner === AIR || door)) this.put(s, 2, j, AIR);
        }
        // Awning sloping down and out, striped, with a valance.
        for (let d = 1; d <= 6; d++) {
          const row = jf + 20 - Math.floor((d - 1) / 2);
          const stripe = ((s - sL) >> 1) % 2 === 0 ? awning : VoxelMat.PlasterCream;
          this.put(s, -d, row, stripe);
          // Share a full face at each fold, rather than just a diagonal edge.
          if (d > 1 && d % 2 === 1) this.put(s, -d, row + 1, stripe);
          if (d === 6) this.put(s, -d, row - 1, stripe);
        }
      }
    });
    // Ground storey cornice band above the awnings.
    for (let s = 0; s < this.W; s++) {
      this.put(s, -1, jf + 21, spec.trim);
      this.put(s, 0, jf + 21, spec.trim);
    }
  }

  /** Cornice, frieze, brackets and parapet along the top of a facade plane. */
  buildRoofline(plane: Plane, crownInset: number, plain = false): void {
    const { spec, jR } = this;
    const len = this.planeLength(plane);
    const inset = crownInset;
    const sLo = crownInset;
    const sHi = len - crownInset;
    const parapet = plain ? 2 : spec.cornice === 'heavy' ? 4 : 2;
    for (let s = sLo; s < sHi; s++) {
      for (let j = jR; j < jR + parapet; j++) {
        this.putP(plane, s, 0, j, this.facadeAt(s, plane, j), inset);
        if (this.twoLayer) this.putP(plane, s, 1, j, VoxelMat.PlasterCream, inset);
      }
      if (plain) continue;
      if (spec.cornice === 'heavy') {
        for (let j = jR - 4; j < jR - 2; j++) this.putP(plane, s, 0, j, spec.trim, inset);
        if ((s & 1) === 0) this.putP(plane, s, -1, jR - 2, spec.trim, inset);
        if ((s - sLo) % 4 === 2) {
          for (let j = jR - 2; j <= jR; j++) this.putP(plane, s, -1, j, spec.trim, inset);
          for (let j = jR - 1; j <= jR; j++) this.putP(plane, s, -2, j, spec.trim, inset);
          this.putP(plane, s, -3, jR, spec.trim, inset);
        }
        for (let d = -4; d <= 0; d++) {
          this.putP(plane, s, d, jR + 1, spec.trim, inset);
          this.putP(plane, s, d, jR + 2, spec.trim, inset);
        }
        for (let d = -3; d <= 0; d++) this.putP(plane, s, d, jR + 3, spec.trim, inset);
      } else {
        for (let d = -1; d <= 0; d++) this.putP(plane, s, d, jR + parapet - 1, spec.trim, inset);
      }
    }
  }

  /** Flat roof deck with mechanical boxes / water tanks. */
  buildRoofDeck(crownInset: number): void {
    const { spec, jR } = this;
    const i0 = crownInset + 1;
    const u1 = this.W - crownInset - 1;
    const a1 = this.D - crownInset - 1;
    for (let a = i0; a < a1; a++) for (let u = i0; u < u1; u++) this.put(u, a, jR - 1, VoxelMat.RoofSlate);
    if (spec.style === 'commercial' || spec.style === 'hall') this.buildRoofTankAndSkylights(i0, u1, a1);
    const boxes = spec.style === 'tower' ? 2 : 1;
    for (let b = 0; b < boxes; b++) {
      const bu = i0 + 3 + Math.floor(this.hash(b, 1, 1, 21) * Math.max(1, u1 - i0 - 14));
      const ba = i0 + 3 + Math.floor(this.hash(b, 2, 2, 23) * Math.max(1, a1 - i0 - 14));
      const h = spec.style === 'tower' ? 12 : 7;
      for (let u = bu; u < Math.min(u1 - 1, bu + 9); u++)
        for (let a = ba; a < Math.min(a1 - 1, ba + 9); a++)
          for (let j = jR; j < jR + h; j++) {
            const vent = j === jR + h - 1 && ((u + a) & 1) === 0;
            this.put(u, a, j, vent ? VoxelMat.MetalGunmetal : spec.style === 'tower' ? VoxelMat.MetalGunmetal : VoxelMat.WoodPlank);
          }
    }
  }

  /** Timber water tank on a steel stand plus a row of skylights (commercial roofs). */
  buildRoofTankAndSkylights(i0: number, u1: number, a1: number): void {
    const { jR } = this;
    const cu = i0 + 8 + Math.floor(this.hash(3, 3, 3, 29) * Math.max(1, u1 - i0 - 16));
    const ca = a1 - 10;
    const r = 6;
    for (const [du, da] of [
      [-4, -4],
      [3, -4],
      [-4, 3],
      [3, 3],
    ])
      for (let j = jR; j < jR + 6; j++) this.put(cu + du, ca + da, j, VoxelMat.MetalGunmetal);
    for (let a = ca - r; a <= ca + r; a++)
      for (let u = cu - r; u <= cu + r; u++) {
        const d = Math.hypot(u + 0.5 - cu, a + 0.5 - ca);
        if (d > r) continue;
        this.put(u, a, jR + 6, VoxelMat.WoodPlank);
        for (let j = jR + 7; j < jR + 16; j++) if (d > r - 1) this.put(u, a, j, (j - jR) % 4 === 0 ? VoxelMat.MetalGunmetal : VoxelMat.WoodPlank);
        for (let h = 0; h < 4; h++) if (d <= r - 0.5 - h * 1.6) this.put(u, a, jR + 16 + h, VoxelMat.RoofSlate);
      }
    for (let u = i0 + 4; u < u1 - 4; u += 7)
      for (let du = 0; du < 4; du++)
        for (let a = i0 + 4; a < i0 + 10; a++) {
          const edge = du === 0 || du === 3 || a === i0 + 4 || a === i0 + 9;
          this.put(u + du, a, jR, VoxelMat.WoodPlank);
          this.put(u + du, a, jR + 1, edge ? VoxelMat.WoodPlank : VoxelMat.GlassDark);
        }
  }

  /** Edwardian stacked square bays (flats) from the second storey to the roof. */
  buildStackedBays(): void {
    const { spec } = this;
    const bw = 15;
    const P = 3;
    const starts: number[] = [];
    for (let s = 6; s + bw < this.W - 4; s += bw + 9) starts.push(s);
    for (const b0 of starts) {
      for (let n = 1; n < spec.storeys; n++) {
        const jf = this.slabTops[n];
        const h = this.storeyHeight(n);
        const jb = jf + 3;
        const wh = h - 7;
        for (let j = jf - 2; j < jf + h - 2; j++) {
          const winRow = j >= jb && j < jb + wh;
          for (let d = 1; d <= P; d++)
            for (let s = b0; s < b0 + bw; s++) {
              const side = s === b0 || s === b0 + bw - 1;
              const front = d === P;
              if (!(side || front)) {
                this.put(s, -d, j, j === jf - 1 ? VoxelMat.WoodPlank : AIR);
                continue;
              }
              let m: number = this.facadeAt(s, -d, j);
              if (j === jf - 2 || j === jf - 1 || j === jb - 1 || j === jb + wh) m = spec.trim;
              if (winRow) {
                const post = side && (d === P || d === 1);
                const frontPost = front && ((s - b0) % 5 === 0 || s === b0 + bw - 1);
                if (post || frontPost) m = spec.trim;
                else m = this.hash(s, n, b0, 27) < spec.litFraction ? VoxelMat.GlassWarmLit : spec.glass;
              }
              this.put(s, -d, j, m);
            }
          if (winRow) for (let s = b0 + 1; s < b0 + bw - 1; s++) for (let a = 0; a < 2; a++) this.put(s, a, j, AIR);
        }
      }
      // Bay cornice cap.
      for (let d = 0; d <= P + 1; d++) for (let s = b0 - 1; s <= b0 + bw; s++) this.put(s, -d, this.jR - 2, spec.trim);
    }
  }

  info(): VictorianHouseInfo {
    const { spec, frontI, dir, D } = this;
    const iFar = frontI + dir * (D - 1);
    const xMin = Math.min(frontI, iFar);
    const xMax = Math.max(frontI, iFar) + 1;
    const toX = (i: number): number => -96 + i * 0.2;
    const floors = [...new Set(this.builtSlabs)].sort((p, q) => p - q);
    return {
      id: this.salt,
      style: 'commercial',
      street: spec.street,
      min: [mm(toX(xMin)), mm(lowerY(this.gMin)), mm(spec.zMin)],
      max: [mm(toX(xMax)), mm(lowerY(this.topJ)), mm(spec.zMax)],
      facadeNormal: [-dir, 0, 0],
      exposedSideNormal: spec.exposedLow ? [0, 0, -1] : spec.exposedHigh ? [0, 0, 1] : undefined,
      floorTopY: floors.map((j) => mm(lowerY(j))),
      storeyHeightM: mm(spec.upperStoreyCells * 0.2),
      plaster: spec.facade,
      trim: spec.trim,
    };
  }
}
