import { CityBuilder, air, brass, brick, glass, iron, mint, oak, red, slate, smoked, steel, terracotta, trim, walnut } from './city_construction';
import { planter } from './city_furniture';
import { masonry } from './city_blocks';
import { links, snap, type Parcel } from './city_survey';
import { GALLERY_COLUMNS, PIER_CRATES, PIER_DECKS, canneryDetail, onHingedLeaf, pierDetail } from './fine_bell_waterfront';

export function cannery(b: CityBuilder, lot: Parcel) {
  masonry(b, lot, brick, iron);
  b.floor(lot, 0, slate);
  for (const z of [72, 103.6]) {
    b.box(127, 4.8, z - 0.4, 143, 8.4, z + 0.8, air);
    for (const x of [125, 143.4]) b.box(x, 4.8, z, x + 1.6, 8.2, z + 0.4, mint);
    b.box(130, 8.4, z - 0.4, 140, 9, z + 0.8, steel);
  }
  for (const side of [124, 145.6]) b.box(side - 0.4, 4.2, 85, side + 0.8, 8.4, 91, air);
  for (let bay = 0; bay < 3; bay++) {
    const x = snap(124 + (bay * 22) / 3),
      end = snap(124 + ((bay + 1) * 22) / 3);
    for (let i = x; i < end - 0.01; i += 0.2) {
      const y = snap(13 + (1.4 * (i - x)) / (end - x));
      b.box(i, y - 0.4, 72, i + 0.2, y, 104, mint);
      for (const z of [72, 103.6]) b.box(i, 12.8, z, i + 0.2, y, z + 0.4, brick);
    }
    b.box(end - 0.2, 12.8, 72, end, 14.4, 104, smoked);
    b.box(end - 0.4, 14.2, 72, end, 14.4, 104, steel);
  }
  // Catwalks, stairs and crate cores. Trusses, railings, hangers and the crates' faces are fine detail.
  for (const x of [125, 143]) {
    b.box(x, 8.4, 73, x + 2, 8.8, 103, iron);
    b.stairs(x === 125 ? 125 : 142, 4.8, 75, steel);
    // Past the stairwell the gallery stands on two columns.
    for (const z of GALLERY_COLUMNS) b.post(x === 125 ? 126.7 : 143.3, 4.8, z, 8.4, 0.2, iron);
  }
  b.box(125, 8.4, 99, 145, 8.8, 101, iron);
  for (const x of [125, 143])
    for (const z of [82, 92, 96, 100]) b.box(x, 4.8, z, x + 1.6, z === 92 ? 6.2 : 7.8, z + 1.6, oak);
  canneryDetail(b);
}

export function piers(b: CityBuilder) {
  for (const [x, z, east, south] of PIER_DECKS) {
    // 20 cm planks, the size of real deck planks. Over the hinged leaves they stay the visible deck.
    for (let a = x; a < east - 0.01; a += 0.2) {
      const column = Math.round(a * 5);
      const hingeLine = [166, 169.8, 173.8].some((line) => Math.abs(a - line) < 0.1);
      if (onHingedLeaf(a + 0.1, z + 0.1) && hingeLine) {
        b.box(a, 2.4, z, a + 0.2, 2.8, south, iron);
        continue;
      }
      // Staggered 2.4 m boards in the fine deck's tones: mostly walnut, some oak, a few weathered grey.
      for (let c = z - (column % 4) * 0.6; c < south - 0.01; c += 2.4) {
        const tone = (column * 7 + Math.round(c * 5) * 3) % 11;
        b.box(a, 2.4, Math.max(z, c), a + 0.2, 2.8, Math.min(south, c + 2.4), tone < 6 ? walnut : tone < 9 ? oak : slate);
      }
    }
    for (const side of [z, south - 0.4]) b.box(x, 2, side, east, 2.4, side + 0.4, walnut);
    for (let a = x + 2; a < east; a += 4) {
      b.box(a - 0.4, 1.8, z, a + 0.4, 2.4, south, walnut);
      for (let c = z + 2; c < south; c += 6) {
        b.post(a, -3.6, c, 2.2, 0.8, walnut);
        b.post(a, 1.4, c, 1.8, 1, iron);
      }
    }
  }
  for (const x of [173.6, 178.4])
    for (const z of [94, 118]) {
      b.post(x, 2.8, z, 3.6, 1.4, iron);
      b.post(x, 3.6, z, 12, 0.8, terracotta);
      b.box(173, 10, z - 0.4, 179, 10.8, z + 0.4, terracotta);
      b.box(174.8, 10.4, z - 2, 177.2, 10.8, z + 2, iron);
    }
  for (const z of [89, 118]) {
    b.box(173.2, 2.8, z, 178.8, 3.2, z + 4, iron);
    for (let i = 0; i < 2; i++) b.stairs(174.2, 2.8 + i * 4, z - 1, steel);
    // A stair post carries the upper flight from the landing.
    b.post(177.5, 3.2, z + 0.1, 10, 0.2, iron);
  }
  b.box(174.4, 12, 103, 177.6, 12.6, 106, terracotta);
  b.post(176, 6.4, 104.6, 12.4, 0.2, iron);
  b.post(176, 6.2, 104.6, 6.6, 0.8, brass);
  b.box(173.6, 6.8, 117, 176, 9.6, 120, terracotta);
  b.box(173.6, 7.8, 117, 176, 9, 120, glass);
  for (const [x, z] of PIER_CRATES) b.box(x, 2.8, z, x + 1.6, 4.2, z + 1.6, oak);
  // Off the hinged leaves the fine boards are the top 20 cm of the deck wherever nothing stands on it.
  for (const [x, z, east, south] of PIER_DECKS)
    for (let a = x; a < east - 0.01; a += 0.2)
      for (let c = z; c < south - 0.01; c += 0.2) {
        const i = Math.round(a * 5),
          k = Math.round(c * 5) + 32;
        if (!onHingedLeaf(a + 0.1, c + 0.1) && !b.world.get(i, 34, k)) b.world.set(i, 33, k, air);
      }
  for (const [x, z] of [
    [166, 103],
    [165, 135],
    [181, 150],
    [173, 164],
  ]) {
    for (let i = -16; i <= 16; i++) {
      const width = snap(1.2 - 0.8 * (i / 16) ** 2);
      const a = z + i * 0.2;
      b.box(x - width, -1.4, a, x + width, -1, a + 0.2, walnut);
      for (const edge of [-width, width]) b.box(x + edge - 0.2, -1.2, a, x + edge + 0.2, -0.4, a + 0.2, oak);
      if (i % 8 === 0) b.box(x - width, -0.8, a, x + width, -0.6, a + 0.4, oak);
    }
    b.post(x, -1, z - 1.4, 0, 1.6, trim);
    b.post(x, 0, z - 1.4, 0.6, 1.2, smoked);
    b.post(x, 0.6, z - 1.4, 0.8, 1.6, red);
  }
  pierDetail(b);
}

/** Decks with separate four-metre truss bays and end seats. */
export function crossings(b: CityBuilder) {
  for (const [x, z, east, south, y, top, width, style] of links) {
    const horizontal = east !== x,
      length = horizontal ? east - x : south - z;
    const finish = style === 'crane' ? terracotta : style === 'glass' ? steel : iron;
    const section = (a: number, h: number, side: number): [number, number, number] => [
      x + (horizontal ? a : side),
      snap(y + ((top - y) * a) / length) + h,
      z + (horizontal ? side : a),
    ];
    const transform = (a: number, h: number, side: number, c: number, k: number, end: number, m: number) => {
      const from = section(a, h, side),
        to = section(c, k, end);
      b.box(...from, ...to, m);
    };
    for (let i = 0; i < length * 5; i++) {
      const t = i * 0.2;
      transform(t, -0.4, -width / 2, t + 0.2, 0, width / 2, style === 'garden' ? oak : steel);
      for (const side of [-width / 2, width / 2 - 0.2]) {
        transform(t, -0.6, side, t + 0.2, 0, side + 0.2, finish);
        transform(t, 0.8, side, t + 0.2, 1.2, side + 0.2, finish);
        if (style === 'glass') {
          if (i % 10 < 2) transform(t, 0, side, t + 0.2, 2.6, side + 0.2, smoked);
          transform(t, 2.2, side, t + 0.2, 2.6, side + 0.2, steel);
        }
        if (style === 'crane') transform(t, 1.4, side, t + 0.2, 1.8, side + 0.2, finish);
      }
      if (style === 'glass') transform(t, 2.4, -width / 2, t + 0.2, 2.8, width / 2, smoked);
    }
    for (let t = 0; t < length; t += 2) {
      for (const side of [-width / 2 + 0.1, width / 2 - 0.1]) {
        // The gantry walkway's Warren diagonals are fine detail.
        if (style !== 'crane') b.beam(section(t, t % 4 ? 1.2 : 0, side), section(t + 2, t % 4 ? 0 : 1.2, side), 0.2, finish);
        b.beam(section(t, -0.4, side), section(t, style === 'glass' ? 2.8 : 1.2, side), 0.2, finish);
      }
      if (style === 'glass') b.beam(section(t, 2.6, -width / 2), section(t, 2.6, width / 2), 0.2, steel);
    }
    if (style === 'garden') for (const edge of [94, 97]) for (let i = 0; i < 5; i++) planter(b, edge, 13.2, 102 + 4 * i, 1, 3.8);
  }
}
