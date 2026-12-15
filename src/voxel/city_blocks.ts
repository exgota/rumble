import {
  CityBuilder,
  concrete,
  air,
  brick,
  clay,
  cream,
  glass,
  iron,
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
import {
  FACE_SIDES,
  GATE_EAVE_M,
  GATE_ROOFS,
  TANK,
  alongFace,
  commercialFacades,
  faceBox,
  faceLayout,
  gateArcade,
  gateColonnade,
  gateRoof,
  gateRoofCore,
  lanternStrings,
  waterTank,
} from './fine_nob_chinatown';

/** Recessed, divided lights between regularly spaced masonry piers. */
export function masonry(b: CityBuilder, lot: Parcel, wall: number, finish: number) {
  const { x, z, east, south, base, roof, floors } = lot;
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
            const sill = y + 1;
            face(center - half, sill, -0.4, center + half, y + 3, 0, air);
            face(center - half, sill, -0.4, center + half, y + 3, -0.2, (level + i) % 3 === 0 ? warm : glass);
            face(center - 0.2, sill, -0.4, center, y + 3, 0, finish);
            face(center - half, y + 2.4, -0.4, center + half, y + 2.6, 0, finish);
            face(center - half - 0.2, sill - 0.2, -0.2, center + half + 0.2, sill, 0.2, trim);
            face(center - half - 0.2, y + 3, -0.2, center + half + 0.2, y + 3.2, 0.2, finish);
          }
        }
      }
      face(start, roof - 0.2, -0.4, end, roof + 0.2, 0.4, finish);
      face(start, roof + 0.2, -0.4, end, roof + 0.6, 0, wall);
      face(start, roof + 0.6, -0.4, end, roof + 0.8, 0.2, trim);
    }
  }
}

/**
 * The 20 cm structure behind the fine facades of a Nob Hill or Chinatown commercial lot: the inner
 * wall layer, glazed where the fine sashes go and open at the doors, with stone steps down to the
 * street. `clearFacadeLayer` empties the outer layer for the templates once the lot is built.
 */
function facadeShell(b: CityBuilder, lot: Parcel, wall: number) {
  const { base, roof, floors, purpose } = lot;
  for (const side of FACE_SIDES) {
    const layout = faceLayout(lot, side);
    const face = (u0: number, y0: number, u1: number, y1: number, o0: number, o1: number, m: number) =>
      b.box(...faceBox(lot, side, u0, y0, u1, y1, o0, o1), m);
    face(0, base, layout.length, roof + 0.8, -0.4, -0.2, wall);
    for (let level = 0; level < floors; level++) {
      const y = base + level * 4;
      const shop = level === 0 && purpose !== 'gallery';
      layout.bays.forEach(({ centre, half }, i) => {
        if (level === 0 && i === layout.entry) {
          face(centre - 1.2, y, centre + 1.2, y + 2.8, -0.6, 0.2, air);
          const outer = side === 'north' || side === 'south' ? alongFace(lot, side, centre) : side === 'east' ? lot.east : lot.x;
          for (let step = 0; step < Math.round(5 * (base - street(outer))); step++)
            face(centre - 1.2, y - 0.4 - step * 0.2, centre + 1.2, y - 0.2 * step, step * 0.4, step * 0.4 + 0.4, stone);
        } else face(centre - half, y + (shop ? 0.4 : 1), centre + half, y + 3, -0.4, -0.2, (level + i) % 3 === 0 ? warm : glass);
      });
    }
  }
}

function clearFacadeLayer(b: CityBuilder, lot: Parcel) {
  for (const side of FACE_SIDES) b.box(...faceBox(lot, side, 0, lot.base, faceLayout(lot, side).length, lot.roof + 1, -0.2, 0), air);
}

export function block(b: CityBuilder, lot: Parcel) {
  const { x, z, east, south, id, base, floors, roof, purpose } = lot;
  const market = purpose === 'shop',
    cafe = market || purpose === 'bakery';
  const wall = market ? [clay, cream, terracotta, ochre][id % 4] : [brick, clay, brick, slate][id % 4];
  const finish = market ? red : purpose === 'fish' ? mint : walnut;
  const wide = east - x > 10,
    deep = south - z >= 10;
  // Nob Hill and Chinatown lots wear fine facades; the SoMa and waterfront lots keep 20 cm masonry.
  const fine = cafe || purpose === 'gallery';
  for (let level = 0; level <= floors; level++) b.floor(lot, level, level === floors ? concrete : oak);
  if (fine) facadeShell(b, lot, wall);
  else masonry(b, lot, wall, finish);
  for (let level = 0; level < floors; level++) {
    const y = base + level * 4;
    if (deep) b.stairs(x + 0.8, y, z + 1.8, market ? steel : oak);
    if (market && level > 0) {
      const end = east + 0.8;
      // Deck, door and flight stay coarse for footing; railings and brackets are fine (`drawFireEscape`).
      b.box(east, y - 0.2, z + 0.4, end + 0.8, y, z + 6.6, iron);
      b.box(east - 0.6, y, z + 1, east + 0.2, y + 2.6, z + 2.8, air);
      for (let step = 0; step < 20; step++) {
        const top = y - step * 0.2;
        b.box(east, top - 0.4, z + 2 + step * 0.4, east + 1.4, top, z + 2.4 + step * 0.4, steel);
      }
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
  if (fine) {
    clearFacadeLayer(b, lot);
    // Each fire-escape deck bears on an iron ledger let into the cleared layer, back to the inner wall.
    if (market) for (let level = 1; level < floors; level++) b.box(east - 0.2, base + level * 4 - 0.2, z + 0.4, east, base + level * 4, z + 6.6, iron);
    commercialFacades(b, lot, wall);
  }
}

/** The 20 cm core of the bakery's water tank: tower posts, deck, a solid tank and a roof disc. */
export function tank(b: CityBuilder) {
  for (const x of [30, 34]) for (const z of [49, 53]) b.post(x, 18.2, z, 21, 0.4, walnut);
  b.box(29.6, 20.8, 48.6, 34.4, 21, 53.4, walnut);
  for (let i = -12; i < 12; i++)
    for (let j = -12; j < 12; j++) {
      const radius = Math.hypot(i + 0.5, j + 0.5) * 0.2;
      const a = TANK.x + i * 0.2,
        c = TANK.z + j * 0.2;
      if (radius < TANK.core) b.box(a, TANK.floor, c, a + 0.2, TANK.top, c + 0.2, oak);
      if (radius < 2.3) b.box(a, TANK.top, c, a + 0.2, TANK.top + 0.2, c + 0.2, tile);
    }
  waterTank(b);
}

export function gate(b: CityBuilder, lot: Parcel) {
  b.floor(lot, 0, stone);
  for (const rect of GATE_ROOFS) {
    const [a, c, e, d] = rect;
    for (const y of [9.2, 13.2]) {
      b.box(a, y - 0.4, c, e, y, d, walnut);
      b.box(a, y - 0.6, c, e, y - 0.4, d, red);
    }
    // Outer posts stay 60 cm in the hall walls; the court rows of the long halls are 20 cm cores
    // under the fine colonnade (`gateColonnade`).
    const long = e - a > d - c;
    for (let i = a + 0.4; i < e; i += 3.8)
      for (const j of [c + 0.4, d - 0.4]) {
        const court = long && (c < 30 ? j > c + 1 : j < d - 1);
        if (!court) b.post(i, 5.2, j, 13.2, 0.6, red);
        else if (c < 30) b.box(i, 5.2, 27.6, i + 0.2, 13.2, 27.8, red);
        else b.box(i, 5.2, 42.2, i + 0.2, 13.2, 42.4, red);
      }
    // The 20 cm core of the swept roof; the jade tiles, ridge and dougong are fine (`gateRoof`).
    for (let i = 0; i < Math.round((e - a + 2 * GATE_EAVE_M) * 5); i++)
      for (let j = 0; j < Math.round((d - c + 2 * GATE_EAVE_M) * 5); j++) {
        const x = a - GATE_EAVE_M + i * 0.2,
          z = c - GATE_EAVE_M + j * 0.2;
        const top = gateRoofCore(rect, x, z);
        if (Number.isFinite(top)) b.box(x, top - 0.4, z, x + 0.2, top, z + 0.2, mint);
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
    // The portal under the arcade; its lintel, brackets and name board are fine (`gateArcade`).
    b.box(93, 5.2, end - 0.4, 99, 8.6, end + 0.8, air);
  }
  b.stairs(80.6, 5.2, 24.8, oak);
  b.stairs(108, 5.2, 39.4, oak, true);
  // Arcades along both ends: 20 cm column cores and pent-roof cores under fine columns, tiles,
  // dougong, lanterns and the portal (`gateArcade`), the south drawn and the north turned to it.
  for (const edge of [23.6, 46.4]) {
    const south = edge > 30;
    for (const x of [81, 85, 89, 92, 100, 103, 107, 111]) b.box(south ? x : x - 0.2, 5.2, south ? 46.4 : 23.4, south ? x + 0.2 : x, 13.2, south ? 46.6 : 23.6, red);
    b.box(79.6, 8.8, edge - 1, 112.4, 9, edge + 1, red);
    gateArcade(b, south ? 'south' : 'north');
  }
  for (const side of ['south', 'north'] as const) gateColonnade(b, side);
  for (const rect of GATE_ROOFS) gateRoof(b, rect);
  for (const z of [28, 42]) {
    b.railing(86, z, 106, z, 9.2, red);
    for (const x of [89, 102]) table(b, x, 5.2, z === 28 ? 26 : 44, 3.2, false);
  }
  for (const x of [86, 106]) b.railing(x, 28, x, 42, 9.2, red);
  for (const x of [100, 106]) for (const z of [38, 42]) b.post(x, 5.2, z, 9.2, 0.6, red);
  b.box(100, 5.2, 40, 105, 6.2, 41.2, walnut);
  b.box(99.8, 6.2, 39.8, 105.2, 6.4, 41.4, stone);
  for (const x of [101, 102, 103, 104]) b.post(x, 6.4, 40.4, 6.8, 0.6, oak);
  // Lantern strings over the lantern alley and across the street between the shop rows, wall to wall
  // below the lower roof of each pair. The other alleys carry wall lanterns on their facades.
  lanternStrings(b, [[161.8, 36.1, 166.2, 36.1, 9.2], [161.8, 39.1, 166.2, 39.1, 10.2], [161.8, 42.1, 166.2, 42.1, 9.2]]);
  lanternStrings(b, [[137.1, 27.8, 137.1, 32.2, 11], [144.1, 27.8, 144.1, 32.2, 11]]);
  lanternStrings(b, [[170.1, 27.8, 170.1, 32.2, 10.2], [176.1, 27.8, 176.1, 32.2, 10.2], [182.1, 27.8, 182.1, 32.2, 10.2]]);
}
