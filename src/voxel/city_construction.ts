import { VoxelMat, type Vec3 } from '../shared/v4_protocol';
import { VoxelWorld } from './world';
import { snap, street, type Parcel } from './city_survey';

export const air: number = VoxelMat.Air;
export const oak: number = VoxelMat.WoodStud;
export const walnut: number = VoxelMat.WoodPlank;
export const trim: number = VoxelMat.WoodTrim;
export const cream: number = VoxelMat.PlasterCream;
export const ochre: number = VoxelMat.PlasterOchre;
export const mint: number = VoxelMat.PlasterMint;
export const terracotta: number = VoxelMat.PlasterTerracotta;
export const slate: number = VoxelMat.PlasterSlate;
export const coral: number = VoxelMat.PlasterCoral;
export const steel: number = VoxelMat.SteelRail;
export const iron: number = VoxelMat.MetalGunmetal;
export const black: number = VoxelMat.DummyBlack;
export const brass: number = VoxelMat.MetalBrass;
export const glass: number = VoxelMat.GlassDark;
export const warm: number = VoxelMat.GlassWarmLit;
export const brick: number = VoxelMat.BrickRed;
export const clay: number = VoxelMat.BrickWarm;
export const stone: number = VoxelMat.TransamericaStone;
export const smoked: number = VoxelMat.TransamericaGlass;
export const tile: number = VoxelMat.RoofSlate;
export const red: number = VoxelMat.CableCarVermilion;
export const concrete: number = VoxelMat.Sidewalk;
export const light: number = VoxelMat.CybercabLightbarWarm;
export const amber: number = VoxelMat.EmberAmber;
export const pine: number = VoxelMat.FoliageDeep;
export const olive: number = VoxelMat.FoliageOlive;
export const gold: number = VoxelMat.LaneYellow;

/** All masonry ranges are half open in survey metres. Only the conversion to world cells rounds. */
export class CityBuilder {
  readonly world = new VoxelWorld();

  box(x: number, y: number, z: number, east: number, top: number, south: number, material: number) {
    // Decimal half-cells must round the same way at both edges of a thin post.
    const edge = (metres: number) => Math.round(metres * 5 + 1e-7);
    const first = edge(x),
      last = edge(east),
      low = edge(y) + 20,
      high = edge(top) + 20;
    for (let k = edge(z) + 32, end = edge(south) + 32; k < end; k++)
      for (let j = low; j < high; j++) for (let i = first; i < last; i++) this.world.set(i, j, k, material);
  }

  post(x: number, y: number, z: number, top: number, width: number, material: number) {
    this.box(x - width / 2, y, z - width / 2, x + width / 2, top, z + width / 2, material);
  }

  /** A stair-stepped brace. Sweeping between successive samples gives real face connections. */
  beam(from: Vec3, to: Vec3, width: number, material: number) {
    const count = Math.ceil(Math.max(...from.map((v, i) => Math.abs(v - to[i]))) * 5);
    const half = width / 2;
    let [x, y, z] = from;
    for (let i = 1; i <= count; i++) {
      const a = from[0] + ((to[0] - from[0]) * i) / count,
        b = from[1] + ((to[1] - from[1]) * i) / count,
        c = from[2] + ((to[2] - from[2]) * i) / count;
      this.box(
        Math.min(a, x) - half,
        Math.min(b, y) - half,
        Math.min(c, z) - half,
        Math.max(a, x) + half,
        Math.max(b, y) + half,
        Math.max(c, z) + half,
        material
      );
      x = a;
      y = b;
      z = c;
    }
  }

  /** Cure the uphill cut, expose a stepped downhill foundation. The actual room floor stays level. */
  floor(lot: Parcel, level: number, material: number) {
    const { x, z, east, south } = lot,
      y = lot.base + 4 * level;
    if (level === 0) {
      for (let i = x; i < east - 0.01; i += 0.2) {
        const bottom = snap(street(i + 0.1));
        if (bottom < y - 0.4) this.box(i, bottom, z, i + 0.2, y - 0.4, south, concrete);
      }
    }
    this.box(x, y - 0.2, z, east, y, south, material);
    for (let line = z; line < south - 0.01; line += 0.8) this.box(x, y - 0.4, line, east, y - 0.2, line + 0.2, walnut);
    for (const side of [x, east - 0.4]) this.box(side, y - 0.6, z, side + 0.4, y - 0.2, south, walnut);
    for (const side of [z, south - 0.4]) this.box(x, y - 0.6, side, east, y - 0.2, side + 0.4, walnut);
  }

  /** Two flights and a landing with a shared opening in the upper floor. */
  stairs(x: number, y: number, z: number, finish = oak, reverse = false) {
    const start = reverse ? z + 5.8 : z,
      sign = reverse ? -1 : 1;
    const tread = (a: number, b: number, lo: number, hi: number, height: number, depth: number) => {
      const first = start + sign * lo,
        last = start + sign * hi;
      this.box(a, height - depth, Math.min(first, last), b, height, Math.max(first, last), finish);
    };
    this.box(x, y + 3.4, z, x + 3.4, y + 4.01, z + 5.8, air);
    for (let i = 0; i < 10; i++) {
      tread(x, x + 1.6, i * 0.4, i * 0.4 + 0.4, y + 0.2 + i * 0.2, 0.4);
      tread(x + 1.8, x + 3.4, i * 0.4, i * 0.4 + 0.4, y + 4 - i * 0.2, 0.4);
      for (const side of [x, x + 3.2]) {
        const top = y + (side === x ? 0.2 + i * 0.2 : 4 - i * 0.2);
        if (i % 2 === 0) this.post(side + 0.1, top, start + sign * (i * 0.4 + 0.1), top + 1, 0.2, iron);
        tread(side, side + 0.2, i * 0.4, i * 0.4 + 0.4, top + 1.2, 0.4);
      }
    }
    tread(x, x + 3.4, 4, 5.8, y + 2, 0.4);
    for (const side of [x + 0.2, x + 3.2]) this.post(side, y, start + sign * 5.6, y + 2, 0.4, walnut);
  }

  railing(x: number, z: number, east: number, south: number, y: number, material = iron) {
    this.beam([x, y + 1, z], [east, y + 1, south], 0.2, material);
    const count = Math.max(1, Math.ceil(Math.hypot(east - x, south - z) / 1.2));
    for (let i = 0; i <= count; i++) this.post(x + ((east - x) * i) / count, y - 0.2, z + ((south - z) * i) / count, y + 1.2, 0.2, material);
  }

  /** Load-bearing arches, including the return of the intrados. */
  arch(x: number, y: number, z: number, radius: number, spring: number, alongZ: boolean, depth: number, material = iron) {
    for (let i = -radius; i < radius - 0.01; i += 0.2) {
      const top = y + spring + Math.sqrt(Math.max(0, radius * radius - (i + 0.1) ** 2));
      const a = alongZ ? x - depth / 2 : x + i,
        b = alongZ ? z + i : z - depth / 2;
      const c = a + (alongZ ? depth : 0.2),
        d = b + (alongZ ? 0.2 : depth);
      this.box(a, y, b, c, top, d, air);
      this.box(a, top, b, c, top + 0.4, d, material);
    }
    for (const side of [-1, 1])
      this.post(x + (alongZ ? 0 : side * (radius + 0.2)), y, z + (alongZ ? side * (radius + 0.2) : 0), y + spring + 0.4, 0.6, material);
  }
}
