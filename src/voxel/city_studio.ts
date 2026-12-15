import { CityBuilder, air, brass, brick, cream, glass, iron, light, mint, oak, red, slate, smoked, steel, stone, tile, walnut } from './city_construction';
import { masonry } from './city_blocks';
import { lounge, planter, rack, rug, shelves, table, tree } from './city_furniture';
import { snap, type Parcel } from './city_survey';

/** The tunnel ceiling and court floor are ordinary supported slabs above a continuous cut. */
export function lowerHall(b: CityBuilder) {
  for (const [x, z, east, south] of [
    [93, 92, 99, 128],
    [86, 128, 106, 150],
  ]) {
    b.box(x, 0.8, z, east, 1.2, south, slate);
    b.box(x, 4.8, z, east, 5.2, south, stone);
    for (const side of [x, east - 0.2]) b.box(side, 1.2, z, side + 0.2, 4.8, south, cream);
    for (let station = z + 1; station < south; station += 4) {
      b.box(x, 4.4, station, east, 4.8, station + 0.4, iron);
      for (const side of [x + 0.2, east - 0.6]) {
        b.box(side, 1.2, station, side + 0.4, 4.8, station + 0.4, iron);
        b.box(side, 2.6, station - 0.2, side + 0.4, 3.2, station, light);
      }
      b.box(95, 4.2, station, 97, 4.4, station + 0.4, light);
    }
  }
  b.box(86, 1.2, 128, 93, 4.8, 128.2, slate);
  b.box(99, 1.2, 128, 106, 4.8, 128.2, slate);
  b.box(86, 1.2, 149.8, 106, 4.8, 150, slate);
  b.box(93, 1.2, 92, 99, 4.8, 92.2, slate);
  for (const x of [91, 94, 97, 100]) {
    for (const z of [131, 141]) {
      for (let i = 0; i < 6; i++) rack(b, x, 1.2, z + i * 1.2);
      b.box(x, 4.2, z, x + 1.2, 4.4, z + 7.2, iron);
      b.box(x + 0.2, 4, z, x + 0.4, 4.2, z + 7.2, light);
      for (let j = 0; j < 2; j++) b.post(x + 0.4, 4.4, z + 0.4 + j * 6, 4.8, 0.2, steel);
    }
  }
  b.stairs(86.8, 1.2, 130, steel);
  b.stairs(102, 1.2, 142, steel, true);
  b.stairs(94, 1.2, 94, steel);
}

function conference(b: CityBuilder, x: number, y: number, z: number) {
  for (const side of [z, z + 5.6]) {
    b.box(x, y, side, x + 7, y + 3.4, side + 0.2, smoked);
    for (let i = 0; i <= 6; i += 2) b.post(x + i, y, side, y + 3.6, 0.2, steel);
    b.box(x + 2, y + 0.8, side, x + 5.6, y + 2.8, side + 0.2, air);
  }
  b.box(x, y, z, x + 0.4, y + 3.6, z + 5.6, oak);
  b.box(x + 0.4, y + 1, z + 0.8, x + 0.6, y + 2.8, z + 4.8, stone);
  b.box(x + 0.4, y + 0.8, z + 0.8, x + 0.8, y + 1, z + 4.8, iron);
  for (const [h, length, color] of [
    [2.4, 2, slate],
    [2, 1, red],
    [1.6, 1.6, mint],
  ])
    b.box(x + 0.6, y + h, z + 1.4, x + 0.8, y + h + 0.2, z + 1.4 + length, color);
  for (const side of [z, z + 4]) b.box(x + 6.8, y, side, x + 7, y + 3.6, side + 1.8, smoked);
  b.box(x, y + 3.2, z, x + 7, y + 3.6, z + 5.8, stone);
  b.box(x + 2, y + 3, z + 2.6, x + 5, y + 3.2, z + 3, light);
  table(b, x + 3.6, y, z + 2.8, 3.6);
}

/** Two semi-circular flights about the archive, with continuous plaster stringers.
 * Rasterize radii instead of extruding a smooth mesh. */
function courtStair(b: CityBuilder) {
  for (let i = -23; i < 23; i++)
    for (let j = -23; j < 23; j++) {
      const radius = Math.hypot(i + 0.5, j + 0.5);
      if (radius < 13 || radius > 23) continue;
      const angle = Math.atan2(j + 0.5, i + 0.5) + Math.PI;
      const step = Math.floor((40 * angle) / (Math.PI * 2));
      const top = 5.4 + step * 0.2,
        x = 96 + i * 0.2,
        z = 139 + j * 0.2;
      b.box(x, top - 0.6, z, x + 0.2, top, z + 0.2, stone);
      if (radius < 14.4 || radius > 21.6) {
        b.box(x, top, z, x + 0.2, top + 1, z + 0.2, stone);
        b.box(x, top + 1, z, x + 0.2, top + 1.2, z + 0.2, oak);
      }
    }
  for (const [x, y] of [
    [88, 5.2],
    [98.6, 9.2],
    [88, 13.2],
  ]) {
    const start = x,
      end = x === 88 ? 93.4 : 104;
    b.box(start, y - 0.4, 138, end, y, 140, stone);
    b.box(x === 88 ? 91.4 : 98.6, y, 138.8, x === 88 ? 93.4 : 100.6, y + 1.2, 139.2, air);
  }
  b.box(95, 5.2, 134, 97, 7.8, 144, oak);
  for (const side of [94.8, 97])
    for (let i = 0; i < 5; i++) {
      b.box(side, 5.4, 134 + i * 2, side + 0.2, 7.6, 135.6 + i * 2, walnut);
      b.box(side, 6.4, 134.6 + i * 2, side + 0.2, 6.6, 135 + i * 2, brass);
    }
}

export function studio(b: CityBuilder, lot: Parcel) {
  const { x, z, east, south } = lot;
  for (let floor = 0; floor <= 3; floor++) {
    const y = 5.2 + 4 * floor;
    b.floor(lot, floor, stone);
    if (floor > 0) {
      b.box(88, y - 0.6, 131, 104, y, 147, air);
      if (floor < 3) {
        for (const side of [88, 104])
          for (const [a, c] of [
            [131, 137.6],
            [140.4, 147],
          ])
            b.railing(side, a, side, c, y, oak);
        for (const side of [131, 147]) b.railing(88, side, 104, side, y, oak);
        for (const start of [131, 141]) b.box(85.6, y, start, 85.8, y + 1.6, start + 4, oak);
      }
    }
    if (floor === 3) break;
    for (const parallel of [true, false]) {
      const start = parallel ? z : x,
        end = parallel ? south : east;
      for (const edge of parallel ? [x, east] : [z, south]) {
        const sign = edge === x || edge === z ? 1 : -1;
        const strip = (a: number, c: number, d: number, h: number, top: number, m: number) => {
          const p = edge + sign * d;
          if (parallel) b.box(p - 0.1, y + h, a, p + 0.1, y + top, c, m);
          else b.box(a, y + h, p - 0.1, c, y + top, p + 0.1, m);
        };
        for (let i = 0; start + i * 1.6 < end - 0.01; i++) {
          const a = start + i * 1.6,
            c = Math.min(end, a + 1.6);
          const reveal = 0.2 + (i % 2) * 0.2;
          strip(a, c, reveal, 0, 3.8, i % 3 === 0 ? glass : smoked);
          strip(a, a + 0.2, reveal, 0, 4, steel);
          strip(a, c, 0.2, 3.4, 3.8, slate);
          strip(a, c, 0, 3.8, 4, stone);
          strip(a, c, reveal, 1, 1.2, steel);
          if (i % 3 === 1) strip(a + 0.2, c - 0.2, reveal, 1.2, 3.2, air);
        }
      }
    }
    for (const side of [80, 86, 106, 112])
      for (const line of [124, 130, 148, 154]) {
        if ((side <= 86 && line <= 130) || (side >= 106 && line >= 148)) continue;
        b.post(side, y, line, y + 3.8, 0.6, stone);
      }
    for (const a of [84, 90]) for (const c of [126, 132]) b.post(a, y, c, y + 3.8, 0.6, iron);
    conference(b, 79.2, y, 124.8);
    conference(b, 105.8, y, 148.6);
    lounge(b, 90, y, 149.4, floor % 2 ? slate : mint);
    lounge(b, 96, y, 149.4, cream);
    rug(b, 90, y, 152.2, 9, 2.6, slate);
    for (const a of [93, 101]) table(b, a, y, 126.2, 4.8);
    b.box(109, y, 124, 112, y + 1, 125, oak);
    b.box(108.8, y + 1, 123.8, 112.2, y + 1.2, 125.2, stone);
    if (floor > 0) for (const side of [80, 107]) table(b, side + 2, y, 135, 3);
  }
  for (let i = 0; i < 3; i++) b.stairs(80, 5.2 + 4 * i, 146, oak);
  for (const side of [78, 114]) b.box(side - 0.8, 5.2, 130, side + 0.8, 8.6, 147, air);
  for (const side of [122, 156]) b.box(94, 5.2, side - 0.8, 98, 8.6, side + 0.8, air);
  b.box(94, 13.2, 121.6, 98, 16.6, 122.8, air);
  b.box(77.6, 13.2, 146, 78.8, 16.6, 150, air);
  b.box(113.2, 13.2, 150, 114.4, 16.6, 154, air);
  for (const [a, c] of [
    [90, 133.4],
    [102, 144.6],
  ]) {
    b.post(a, 5.2, c, 5.8, 2, oak);
    tree(b, a, 5.8, c, 1.3);
  }
  courtStair(b);
  // Ridge rooflight with inset vents, an open middle and a planted terrace.
  for (const edge of [87.8, 103.8]) b.box(edge, 17, 131, edge + 0.4, 18.2, 147, smoked);
  for (const edge of [131, 146.8]) b.box(88, 17.2, edge, 104, 18.2, edge + 0.2, smoked);
  for (let i = 0; i < 10; i++)
    for (let j = 0; j < 10; j++) {
      const a = 88 + i * 1.6,
        c = 131 + j * 1.6;
      if (i >= 2 && i < 8 && j >= 2 && j < 8) continue;
      const top = i === 0 || i === 9 || j === 0 || j === 9 ? 18.4 : 18.6;
      b.box(a, top - 0.2, c, a + 1.6, top, c + 1.6, smoked);
      b.box(a, top - 0.4, c, a + 0.2, top, c + 1.6, steel);
      b.box(a, top - 0.4, c, a + 1.6, top, c + 0.2, steel);
    }
  for (const edge of [124, 153]) for (const a of [80, 91, 102]) planter(b, a, 17.2, edge, 9, 1.4);
  for (const side of [80, 110]) for (const c of [127, 138]) planter(b, side, 17.2, c, 1.6, 8);
  for (const a of [83, 88, 98, 104]) table(b, a, 17.2, 128, 2);
  for (const a of [86, 93, 100]) b.box(a, 17.2, 150, a + 4, 18.2, 152, slate);
  for (let j = 0; j < 7; j++) b.box(86, 17 + j * 0.2, 150 + j * 0.2, 90, 17.4 + j * 0.2, 150.2 + j * 0.2, iron);
}

export function library(b: CityBuilder, lot: Parcel) {
  masonry(b, lot, brick, walnut);
  b.floor(lot, 0, oak);
  b.floor(lot, 1, walnut);
  b.box(43.4, 10.6, 132, 54.6, 11.2, 150, air);
  for (const side of [43.4, 54.6]) b.railing(side, 132, side, 150, 11.2, brass);
  for (const side of [132, 150]) b.railing(43.4, side, 54.6, side, 11.2, brass);
  for (const y of [7.2, 11.2]) {
    for (const side of [40.6, 56.8]) for (const start of [132, 143, 147]) shelves(b, side, y, start, start === 132 ? 7 : 4, 4, start + side);
    for (const a of [41, 51]) shelves(b, a, y, 129, 2.4, 4, a);
    for (const side of [41.4, 55.4]) for (const c of [133, 137, 142]) b.box(side, y, c, side + 1.2, y + 0.8, c + 1.8, oak);
  }
  for (let a = 44.6; a < 54; a += 6) {
    rug(b, a - 0.8, 7.2, 133, 4.4, 15, red);
    for (let c = 135; c < 149; c += 5) table(b, a + 1.4, 7.4, c, 3.6, true, true);
  }
  b.stairs(41, 7.2, 145, oak);
  b.box(43.2, 11.2, 145, 43.8, 12.6, 150.4, air);
  b.box(54.6, 14.8, 145, 58, 15.2, 153, oak);
  b.stairs(54.4, 11.2, 145.8, oak, true);
  b.box(57.4, 15.2, 146, 58.4, 17.2, 150, air);
  for (let i = 0; i < 90; i++) {
    const x = 40 + i * 0.2,
      t = (i - 44.5) / 45;
    const y = snap(15.4 + 1.8 * Math.sqrt(1 - t * t));
    const glazing = Math.abs(t) < 0.22 || Math.abs(Math.abs(t) - 0.62) < 0.12;
    b.box(x, y - 0.4, 128, x + 0.2, y, 154, glazing ? smoked : tile);
    for (const side of [128, 153.6]) b.box(x, 15.2, side, x + 0.2, y, side + 0.4, brick);
    for (const c of [129, 134, 139, 144, 149, 153]) b.box(x, y - 0.8, c, x + 0.2, y, c + 0.4, walnut);
    if (Math.abs(t) < 0.045) b.box(x, y - 0.4, 129, x + 0.2, y, 153, air);
  }
  for (const c of [129, 134, 139, 144, 149, 153]) {
    b.box(40, 14.8, c, 58, 15.2, c + 0.4, walnut);
    b.beam([41, 14.8, c], [45, 16.4, c], 0.4, oak);
    b.beam([57, 14.8, c], [53, 16.4, c], 0.4, oak);
    b.post(49, 13.2, c, 15, 0.2, iron);
    b.post(49, 13, c, 13.4, 1.2, light);
  }
}
