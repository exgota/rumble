import {
  CityBuilder,
  air,
  brick,
  coral,
  cream,
  glass,
  mint,
  oak,
  ochre,
  slate,
  terracotta,
  tile,
  trim,
  walnut,
  warm,
} from './city_construction';
import { snap, street, type Parcel } from './city_survey';
import { paintedFront, pedimentRiseCells } from './fine_facades';
import {
  VICTORIAN_BULKHEAD,
  VICTORIAN_CHIMNEY_CORE,
  VICTORIAN_CHIMNEY_CORE_TOP_M,
  VICTORIAN_PARAPET_M,
  victorianHouse,
  victorianRoof,
} from './fine_nob_chinatown';

export const paints = [mint, coral, ochre, slate, cream, terracotta, mint, ochre, cream, coral, slate, mint, terracotta, cream, ochre];

export function victorian(b: CityBuilder, lot: Parcel) {
  const { id, x, z, east, south, base, roof, floors } = lot;
  const body = paints[id],
    accent = paints[(id + 4) % paints.length];
  const westDoor = id % 4 === 1;
  const front = south - 2;
  for (let level = 0; level <= floors; level++) {
    const y = base + 4 * level;
    b.floor({ ...lot, south: front }, level, level === floors ? tile : oak);
    // The fine ceiling replaces the joists inside the walls; the slab and edge beams stay.
    if (level > 0) b.box(x + 0.4, y - 0.4, z + 0.4, east - 0.4, y - 0.2, front - 0.4, air);
    if (level > 0) b.stairs(x + 0.6, y - 4, z + 3.6, oak, true);
    if (level === floors) break;
    for (let i = x + 0.4; i < east - 0.3; i += 1.6) b.box(i, y - 0.2, z, i + 0.2, y, front, walnut);
    for (const side of [x, east - 0.4]) {
      b.box(side, y, z, side + 0.4, y + 4, front, body);
      for (const window of [z + 1.2, front - 2.4]) {
        b.box(side, y + 1, window, side + 0.4, y + 3, window + 1.6, glass);
        b.box(side, y + 1.8, window, side + 0.4, y + 2, window + 1.6, trim);
      }
    }
    b.box(x, y, z, east, y + 4, z + 0.4, body);
    b.box(x + 1, y, z, x + 2.8, y + 2.6, z + 0.4, level === 0 ? air : warm);
    b.box(x + 4.4, y + 0.8, z, x + 6.6, y + 3, z + 0.4, glass);
    b.box(x + 5.4, y + 0.8, z, x + 5.6, y + 3, z + 0.4, trim);
    for (const line of [z + 3.4, z + 9.4]) {
      b.box(x + 0.4, y, line, x + 4.2, y + 3.6, line + 0.2, cream);
      b.box(x + 5.8, y, line, east - 0.4, y + 3.6, line + 0.2, cream);
      b.box(x + 0.4, y + 2.6, line, east - 0.4, y + 3.6, line + 0.2, cream);
    }
    // The flights terminate on opposite sides of the same landing.
    b.box(x + 0.6, y, z + 9.4, x + 4, y + 2.8, z + 9.6, air);
    // Leave a hall down the east side and open landings on each end of the stairs.
    b.box(x + 4, y, z + 4, x + 4.2, y + 3.6, z + 8, cream);
    // Kitchen, dining, parlour, hearth and stair woodwork are fine templates (`victorianHouse`).
    // Cornice and posts return into the side walls, supporting the fine front.
    b.box(x, y + 3.6, front - 0.2, east, y + 4, front + 0.2, trim);
    for (const side of [x, east - 0.4]) b.box(side, y, front - 0.2, side + 0.4, y + 4, front + 0.2, trim);
  }
  const door = x + (westDoor ? 1.4 : 6.2);
  const steps = Math.max(0, Math.round((base - snap(street(door))) * 5));
  for (let i = 0; i < steps; i++) b.box(door - 0.8, base - (i + 2) * 0.2, south - 0.6 + i * 0.4, door + 0.8, base - i * 0.2, south - 0.2 + i * 0.4, oak);
  // The flat roof is a deck: a panelled parapet round the rear and sides, a false front behind the
  // pediment following its rake, an enclosed stair bulkhead with a door onto the deck where the
  // flight from the top storey arrives, and a brick chimney stack. Copings, flashing, casings, the
  // corbelled stack and its flue pots are fine (`victorianRoof`).
  b.box(x, roof, z, east, roof + VICTORIAN_PARAPET_M, z + 0.4, body);
  for (const side of [x, east - 0.4]) b.box(side, roof, z, side + 0.4, roof + VICTORIAN_PARAPET_M, front - 0.8, body);
  for (let column = 0; column < 38; column++) {
    const rise = Math.min(...[0, 1, 2].map((cell) => pedimentRiseCells(3 * column + cell)));
    const height = Math.floor(rise / 3) * 0.2;
    if (height > 0) b.box(x + column * 0.2, roof, front - 0.2, x + column * 0.2 + 0.2, roof + height, front, body);
  }
  const { west, east: bulkheadEast, north, south: bulkheadSouth, door: bulkheadDoor, height } = VICTORIAN_BULKHEAD;
  b.box(x + west, roof, z + north, x + bulkheadEast, roof + height, z + bulkheadSouth, body);
  b.box(x + west + 0.4, roof, z + north + 0.4, x + bulkheadEast - 0.4, roof + height, z + bulkheadSouth - 0.4, air);
  b.box(x + bulkheadDoor[0], roof, z + bulkheadSouth - 0.4, x + bulkheadDoor[1], roof + VICTORIAN_BULKHEAD.doorHeight, z + bulkheadSouth, air);
  b.box(x + west, roof + height, z + north - 0.2, x + bulkheadEast + 0.2, roof + height + 0.2, z + bulkheadSouth + 0.2, tile);
  const [c0, c1, d0, d1] = VICTORIAN_CHIMNEY_CORE;
  b.box(x + c0, roof, z + d0, x + c1, roof + VICTORIAN_CHIMNEY_CORE_TOP_M, z + d1, brick);
  // The fine stair replaces the 20 cm rails and balusters; treads, landing and newels stay.
  for (let level = 1; level <= floors; level++) {
    const y = base + 4 * (level - 1),
      left = x + 0.6,
      start = z + 3.6 + 5.8;
    for (let i = 0; i < 10; i++)
      for (const side of [left, left + 3.2]) {
        const top = y + (side === left ? 0.2 + i * 0.2 : 4 - i * 0.2);
        b.box(side, top, start - i * 0.4 - 0.4, side + 0.2, top + 1.2, start - i * 0.4, air);
      }
  }
  paintedFront(b, lot, body, accent);
  victorianHouse(b, lot);
  victorianRoof(b, lot);
}
