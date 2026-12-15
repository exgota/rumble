import {
  CityBuilder,
  concrete,
  air,
  brass,
  brick,
  clay,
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
import { crate, lounge, rug, table } from './city_furniture';
import { snap, street, type Parcel } from './city_survey';

/** Recessed, divided lights between regularly spaced masonry piers. */
export function masonry(b: CityBuilder, lot: Parcel, wall: number, finish: number) {
  const { x, z, east, south, base, roof, floors, purpose } = lot;
  for (const parallel of [false, true]) {
    const start = parallel ? z : x,
      end = parallel ? south : east;
    const count = Math.max(2, Math.floor((end - start) / 3));
    for (const side of [-1, 1]) {
      const edge = parallel ? (side === 1 ? east : x) : side === 1 ? south : z;
      const face = (a: number, y: number, d: number, c: number, top: number, f: number, m: number) => {
        const lo = edge + (side === 1 ? d : -f),
          hi = edge + (side === 1 ? f : -d);
        if (parallel) b.box(lo, y, a, hi, top, c, m);
        else b.box(a, y, lo, c, top, hi, m);
      };
      face(start, base, -0.4, end, roof, 0, wall);
      for (let level = 0; level < floors; level++) {
        const y = base + level * 4;
        const shop = level === 0 && purpose === 'shop';
        face(start, y + 3.4, -0.4, end, y + 3.8, 0.2, finish);
        for (let i = 0; i < count; i++) {
          const center = snap(start + ((i + 0.5) * (end - start)) / count),
            half = snap(((end - start) / count) * 0.5 - 0.6);
          const entry = level === 0 && i === Math.floor(count / 2);
          if (entry) {
            face(center - 1.2, y, -0.6, center + 1.2, y + 2.8, 0.2, air);
            const outer = parallel ? edge : center;
            for (let step = 0; step < Math.round(5 * (base - street(outer))); step++) {
              face(center - 1.2, y - 0.4 - step * 0.2, step * 0.4, center + 1.2, y - 0.2 * step, step * 0.4 + 0.4, stone);
            }
          } else {
            const sill = y + (shop ? 0.4 : 1);
            face(center - half, sill, -0.4, center + half, y + 3, 0, air);
            face(center - half, sill, -0.4, center + half, y + 3, -0.2, (level + i) % 3 === 0 ? warm : glass);
            face(center - 0.2, sill, -0.4, center, y + 3, 0, finish);
            face(center - half, y + 2.4, -0.4, center + half, y + 2.6, 0, finish);
            face(center - half - 0.2, sill - 0.2, -0.2, center + half + 0.2, sill, 0.2, trim);
            face(center - half - 0.2, y + 3, -0.2, center + half + 0.2, y + 3.2, 0.2, finish);
          }
          if (shop && !parallel && side === 1) {
            const color = lot.id % 2 ? red : mint;
            for (let step = 0; step < 4; step++)
              face(center - half - 0.4, y + 3 - step * 0.2, step * 0.4, center + half + 0.4, y + 3.4 - step * 0.2, step * 0.4 + 0.4, color);
            for (let stripe = center - half - 0.4; stripe < center + half + 0.4; stripe += 0.4) face(stripe, y + 2.4, 1.4, stripe + 0.2, y + 2.8, 1.6, cream);
          }
        }
      }
      face(start, roof - 0.2, -0.4, end, roof + 0.2, 0.4, finish);
      face(start, roof + 0.2, -0.4, end, roof + 0.6, 0, wall);
      face(start, roof + 0.6, -0.4, end, roof + 0.8, 0.2, trim);
    }
  }
}

export function block(b: CityBuilder, lot: Parcel) {
  const { x, z, east, south, id, base, floors, roof, purpose } = lot;
  const market = purpose === 'shop',
    cafe = market || purpose === 'bakery';
  const wall = market ? [clay, cream, terracotta, ochre][id % 4] : [brick, clay, brick, slate][id % 4];
  const finish = market ? red : purpose === 'fish' ? mint : walnut;
  const wide = east - x > 10,
    deep = south - z >= 10;
  for (let level = 0; level <= floors; level++) b.floor(lot, level, level === floors ? concrete : oak);
  masonry(b, lot, wall, finish);
  for (let level = 0; level < floors; level++) {
    const y = base + level * 4;
    if (deep) b.stairs(x + 0.8, y, z + 1.8, market ? steel : oak);
    if (market && level > 0) {
      const end = east + 0.8;
      b.box(east, y - 0.2, z + 0.4, end + 0.8, y, z + 6.6, iron);
      b.railing(end + 0.8, z + 0.4, end + 0.8, z + 6.6, y, steel);
      b.box(east - 0.6, y, z + 1, east + 0.2, y + 2.6, z + 2.8, air);
      for (let step = 0; step < 20; step++) {
        const top = y - step * 0.2;
        b.box(east, top - 0.4, z + 2 + step * 0.4, east + 1.4, top, z + 2.4 + step * 0.4, steel);
      }
      b.beam([end + 0.6, y + 1, z + 2], [end + 0.6, y - 3, z + 10], 0.2, iron);
    }
    if (cafe && level === 0) {
      const counter = deep ? south - 3 : z + 1.6;
      b.box(x + 0.6, y, counter, x + 4.6, y + 1, counter + 0.8, walnut);
      b.box(x + 0.4, y + 1, counter - 0.2, x + 4.8, y + 1.2, counter + 1, stone);
      for (let i = 1; i < 4; i++) {
        b.post(x + i, y + 1.2, counter + 0.4, y + 1.6, 0.6, oak);
        b.post(x + i, y + 1.6, counter + 0.4, y + 1.8, 0.4, cream);
      }
      table(b, east - 2.6, y, south - 3, 2.4, false);
      if (wide && deep) table(b, east - 3, y, z + 3, 3, false);
    } else if (market) {
      rug(b, east - 5, y, south - 5, 4, 3, red);
      lounge(b, east - 4.6, y, south - 4, slate);
      if (wide) table(b, east - 3, y, z + 3);
    } else if (purpose === 'loft' || purpose === 'gallery') {
      if (wide) {
        table(b, east - 3, y, z + 3.2, 3, true, true);
        b.box(east - 5.4, y, z + 6, east - 0.4, y + 3.6, z + 6.2, cream);
        b.box(east - 4.8, y + 1.2, z + 5.8, east - 1, y + 2.8, z + 6, stone);
      }
      if (south - z > 10) lounge(b, x + 1, y, south - 4, [mint, slate, terracotta][id % 3]);
      if (east - x >= 10 && south - z >= 14) table(b, east - 3, y, south - 5, 3);
    } else {
      for (let i = x + 1; i < east - 2; i += 4) crate(b, i, y, south - 3);
      if (wide) table(b, east - 3.6, y, z + 2.8, 3.2, false);
    }
    for (let i = x + 5.6; i < east - 2; i += 5.6) {
      b.box(i, y + 3.4, z, i + 0.4, y + 3.8, south, walnut);
      for (let j = z + 4; j < south - 3; j += 6) b.post(i + 0.2, y, j, y + 3.6, 0.4, iron);
    }
  }
  if (purpose === 'fish' || purpose === 'sail') {
    for (let line = x; line < east; line += 1.6) b.box(line, roof, z, line + 1.4, roof + 0.2, south, mint);
  }
  b.box(east - 3, roof, z + 1, east - 1, roof + 1, z + 2.6, slate);
  for (let i = 0; i < 4; i++) b.box(east - 2.8 + i * 0.4, roof + 1, z + 1.2, east - 2.6 + i * 0.4, roof + 1.2, z + 2.4, iron);
}

export function tank(b: CityBuilder) {
  for (const x of [30, 34])
    for (const z of [49, 53]) {
      b.post(x, 18.2, z, 21, 0.4, walnut);
      b.beam([x, 18.4, z], [64 - x, 20.6, z], 0.2, oak);
      b.beam([x, 18.4, z], [x, 20.6, 102 - z], 0.2, oak);
    }
  b.box(29.6, 20.8, 48.6, 34.4, 21, 53.4, walnut);
  for (let i = -11; i < 11; i++)
    for (let j = -11; j < 11; j++) {
      const radius = Math.hypot(i + 0.5, j + 0.5);
      if (radius > 11) continue;
      const a = 32 + i * 0.2,
        c = 51 + j * 0.2;
      if (radius >= 9) {
        b.box(a, 21, c, a + 0.2, 24, c + 0.2, (i + j) % 3 ? oak : walnut);
        for (const y of [21.2, 22.6, 23.8]) b.box(a, y, c, a + 0.2, y + 0.2, c + 0.2, iron);
      }
      const y = snap(24.2 - radius * 0.02);
      b.box(a, y - 0.4, c, a + 0.2, y, c + 0.2, tile);
    }
}

export function lanterns(b: CityBuilder, x: number, z: number, east: number, south: number, y: number) {
  const count = Math.max(2, Math.round(Math.hypot(east - x, south - z) / 2.4));
  let previous: [number, number, number] = [x, y, z];
  for (let i = 1; i <= count; i++) {
    const t = i / count,
      a = x + t * (east - x),
      c = z + t * (south - z),
      h = y - 0.8 * Math.sin(t * Math.PI);
    b.beam(previous, [a, h, c], 0.2, iron);
    previous = [a, h, c];
    if (i === count) continue;
    b.post(a, h - 1.4, c, h, 0.2, brass);
    b.post(a, h - 1.2, c, h - 0.2, 0.6, red);
    b.post(a, h - 1, c, h - 0.4, 0.8, red);
    b.post(a, h - 1.2, c, h - 1, 0.4, light);
    b.post(a, h - 1.6, c, h - 1.2, 0.2, red);
  }
}

export function gate(b: CityBuilder, lot: Parcel) {
  b.floor(lot, 0, stone);
  for (const [a, c, e, d] of [
    [80, 24, 112, 28],
    [80, 42, 112, 46],
    [80, 28, 86, 42],
    [106, 28, 112, 42],
    [100, 38, 106, 42],
  ]) {
    for (const y of [9.2, 13.2]) {
      b.box(a, y - 0.4, c, e, y, d, walnut);
      b.box(a, y - 0.6, c, e, y - 0.4, d, red);
    }
    for (let i = a + 0.4; i < e; i += 3.8)
      for (const j of [c + 0.4, d - 0.4]) {
        b.post(i, 5.2, j, 13.2, 0.6, red);
        for (const y of [8.2, 12.2]) {
          b.post(i, y, j, y + 0.4, 1, brass);
          b.post(i, y + 0.4, j, y + 0.6, 1.6, mint);
        }
      }
    // Kicked corners, jade tile courses and a raised, brass-capped ridge.
    const horizontal = e - a > d - c;
    for (let i = -4; i < Math.round((e - a) * 5) + 4; i++)
      for (let j = -4; j < Math.round((d - c) * 5) + 4; j++) {
        const h = horizontal ? j : i,
          width = (horizontal ? d - c : e - a) * 5;
        const along = horizontal ? i : j,
          run = (horizontal ? e - a : d - c) * 5;
        const ridge = 1 - Math.abs(h + 0.5 - width / 2) / (width / 2 + 4);
        const kick = Math.max(0, 5 - Math.min(along, run - along)) ** 2 * 0.012;
        const top = snap(Math.min(16.2, 13.6 + ridge * (horizontal ? 1.6 : 1.2) + kick));
        b.box(a + i * 0.2, top - 0.4, c + j * 0.2, a + i * 0.2 + 0.2, top, c + j * 0.2 + 0.2, ridge > 0.94 ? brass : along % 5 === 0 ? slate : mint);
      }
  }
  for (const side of [80, 111.6]) {
    for (const z of [24, 40]) b.box(side, 5.2, z, side + 0.4, 12.8, z + 6, cream);
    b.box(side, 9.2, 30, side + 0.4, 12.8, 40, cream);
    for (let z = 30; z < 40; z += 2) b.box(side, 10, z, side + 0.4, 12, z + 1.4, warm);
  }
  for (const end of [24, 45.6]) {
    b.box(80, 5.2, end, 112, 12.8, end + 0.4, cream);
    for (let i = 81; i <= 109; i += 4) {
      b.box(i, 10, end, i + 2, 12, end + 0.4, warm);
      b.box(i + 0.8, 10, end, i + 1, 12, end + 0.4, red);
      if (i !== 93 && i !== 97) b.box(i, 6.2, end, i + 2, 8, end + 0.4, smoked);
    }
    b.arch(96, 5.2, end + 0.2, 3, 2.2, false, 1.2, red);
  }
  b.stairs(80.6, 5.2, 24.8, oak);
  b.stairs(108, 5.2, 39.4, oak, true);
  // Gallery brackets, vermilion columns and twin lantern rows shade the tea stalls.
  for (const edge of [23.6, 46.4]) {
    const outside = edge < 30 ? -1 : 1;
    for (const x of [81, 85, 89, 92, 100, 103, 107, 111]) {
      b.post(x, 5.2, edge, 13.4, 0.6, red);
      for (const y of [5.2, 8, 12]) b.post(x, y, edge, y + 0.4, 0.8, brass);
      b.beam([x, 7.6, edge], [x, 8.8, edge + outside * 1.2], 0.4, red);
    }
    for (const y of [9.2, 13.2]) {
      b.box(79.6, y - 0.4, edge - 1, 112.4, y, edge + 1, red);
      b.box(79.6, y, edge - 1, 112.4, y + 0.2, edge + 1, mint);
    }
    for (const x of [81, 100]) lanterns(b, x, edge + outside * 0.8, x + 11, edge + outside * 0.8, 9);
  }
  for (const z of [28, 42]) {
    b.railing(86, z, 106, z, 9.2, red);
    lanterns(b, 80, z, 112, z, 9);
    for (const x of [89, 102]) table(b, x, 5.2, z === 28 ? 26 : 44, 3.2, false);
  }
  for (const x of [86, 106]) b.railing(x, 28, x, 42, 9.2, red);
  for (const x of [100, 106]) for (const z of [38, 42]) b.post(x, 5.2, z, 9.2, 0.6, red);
  b.box(100, 5.2, 40, 105, 6.2, 41.2, walnut);
  b.box(99.8, 6.2, 39.8, 105.2, 6.4, 41.4, stone);
  for (const x of [101, 102, 103, 104]) b.post(x, 6.4, 40.4, 6.8, 0.6, oak);
  for (const z of [14, 20, 34, 39]) lanterns(b, z < 28 ? 145 : 148, z, z < 28 ? 150 : 152, z, 12);
  for (const z of [16, 22, 34, 40]) lanterns(b, 161, z, 167, z, 11);
  for (const x of [137, 144, 170, 176, 182]) lanterns(b, x, 27.6, x, 32.4, 11);
  for (const z of [33, 36, 39, 42]) lanterns(b, 162, z, 166, z, 10);
}
