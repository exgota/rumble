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
import { lounge, rug, table } from './city_furniture';
import { ENTRY_FLIGHT_DEPTH_M, entryFlight, fineStairs, gateCourtFurniture, gateWindowLattices, industrialInterior, industrialStair } from './fine_bell_waterfront';
import { snap, street, type Parcel } from './city_survey';
import {
  COMMERCIAL_BULKHEAD,
  COMMERCIAL_CHIMNEY_CORE,
  FACE_SIDES,
  type FaceSide,
  GATE_EAVE_M,
  VICTORIAN_CHIMNEY_CORE_TOP_M,
  GATE_ROOFS,
  TANK,
  alongFace,
  commercialFacades,
  commercialInterior,
  commercialRoof,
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
            const steps = Math.round(5 * (base - street(outer)));
            if (parallel && steps > 0) {
              // On the east and west faces the street is level along the wall: a landing at the door
              // and a slim flight along the facade, 0.8 m deep, so the 4 m SoMa alleys keep 3.2 m
              // clear past a flight. The fine treads are the top 20 cm of each step (`entryFlight`).
              const ground = snap(Math.min(street(edge), street(edge + side * (ENTRY_FLIGHT_DEPTH_M + 0.2)))) - 0.2;
              const dir = center - 1.2 - 0.4 * (steps - 1) >= start + 0.4 ? -1 : 1;
              face(center - 1.2, ground, 0, center + 1.2, y - 0.2, ENTRY_FLIGHT_DEPTH_M, stone);
              for (let k = 1; k < steps; k++) {
                const a = dir < 0 ? center - 1.2 - 0.4 * k : center + 1.2 + 0.4 * (k - 1);
                face(a, ground, 0, a + 0.4, y - 0.2 * k - 0.2, ENTRY_FLIGHT_DEPTH_M, stone);
              }
              entryFlight(b, edge, center, y, steps, side as 1 | -1, dir);
            } else
              for (let step = 0; step < steps; step++) {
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
          entryThreshold(b, lot, side, centre);
        } else face(centre - half, y + (shop ? 0.4 : 1), centre + half, y + 3, -0.4, -0.2, (level + i) % 3 === 0 ? warm : glass);
      });
    }
  }
}

/**
 * A level stone threshold at a shop door on a sloping street. Downhill of the floor, stone steps
 * come down to the sidewalk; uphill of it, the sidewalk is cut back to a level stone landing at the
 * floor with a kerb along its sides and a step up to the sidewalk, so no door opens onto a slope.
 */
function entryThreshold(b: CityBuilder, lot: Parcel, side: FaceSide, centre: number) {
  const { base } = lot;
  const face = (u0: number, y0: number, u1: number, y1: number, o0: number, o1: number, m: number) =>
    b.box(...faceBox(lot, side, u0, y0, u1, y1, o0, o1), m);
  const ground = (u: number) => {
    const along = side === 'north' || side === 'south' ? alongFace(lot, side, u) : side === 'east' ? lot.east : lot.x;
    return snap(street(along));
  };
  const jambs = [ground(centre - 1.4), ground(centre + 1.4)];
  const low = Math.min(...jambs, ground(centre)),
    high = Math.max(...jambs);
  for (let step = 0; step < Math.round(5 * (base - low)); step++)
    face(centre - 1.4, base - 0.4 - step * 0.2, centre + 1.4, base - 0.2 * step, step * 0.4, step * 0.4 + 0.4, stone);
  if (high <= base) return;
  // The landing is a full door width plus a reveal on each side, 1.2 m deep, with a riser up to the
  // sidewalk at its outer edge where the walk stands two courses or more above the floor.
  face(centre - 1.6, base, centre + 1.6, high + 0.4, 0, 1.2, air);
  face(centre - 1.6, base - 0.4, centre + 1.6, base, 0, 1.2, stone);
  for (const u of [centre - 1.8, centre + 1.6]) if (ground(u + 0.1) > base) face(u, base - 0.4, u + 0.2, ground(u + 0.1), 0, 1.2, stone);
  if (high - base >= 0.4) face(centre - 1.6, base, centre + 1.6, base + 0.2, 1.0, 1.2, stone);
}

/** Ground-floor door positions of a lot: survey x for north and south faces, z for east and west. */
function entries(lot: Parcel, fine: boolean): Array<{ side: FaceSide; at: number }> {
  return FACE_SIDES.map((side) => {
    if (fine) {
      const layout = faceLayout(lot, side);
      return { side, at: alongFace(lot, side, layout.bays[layout.entry].centre) };
    }
    const parallel = side === 'east' || side === 'west';
    const start = parallel ? lot.z : lot.x,
      end = parallel ? lot.south : lot.east;
    const count = Math.max(2, Math.floor((end - start) / 3));
    return { side, at: snap(start + ((Math.floor(count / 2) + 0.5) * (end - start)) / count) };
  });
}

/** True where an interior column would stand in the way in from a street door. */
function blocksEntry(lot: Parcel, doors: Array<{ side: FaceSide; at: number }>, px: number, pz: number) {
  return doors.some(({ side, at }) => {
    const lateral = side === 'north' || side === 'south' ? Math.abs(px - at) : Math.abs(pz - at);
    const inward = side === 'north' ? pz - lot.z : side === 'south' ? lot.south - pz : side === 'west' ? px - lot.x : lot.east - px;
    return lateral < 1.8 && inward < 7.5;
  });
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
  const doors = entries(lot, fine);
  const columns: Array<[number, number]> = [];
  for (let level = 0; level < floors; level++) {
    const y = base + level * 4;
    if (deep && !fine) industrialStair(b, lot, level);
    else if (deep) {
      b.stairs(x + 0.8, y, z + 1.8, market ? steel : oak);
      // In the fine lots the balusters, rails and handrails are fine (`commercialInterior` places
      // the stair template); the treads, landing and newels stay for footing.
      if (fine)
        for (let i = 0; i < 10; i++)
          for (const side of [x + 0.8, x + 4]) {
            const top = y + (side === x + 0.8 ? 0.2 + i * 0.2 : 4 - i * 0.2);
            b.box(side, top, z + 1.8 + i * 0.4, side + 0.2, top + 1.2, z + 2.2 + i * 0.4, air);
          }
      // The landing's west newel would stand in the way in from the west door; the east one carries it.
      if (fine) b.box(x + 0.8, y, z + 7.2, x + 1.2, y + 1.6, z + 7.6, air);
    }
    if (market && level > 0) {
      // A 1.4 m deck at each upper storey; an upper deck reaches the one below by a 45 degree flight
      // in its outer strip. Decks and treads stay coarse for footing; railings, stringers, brackets
      // and the lowest deck's drop ladder are fine (`drawFireEscape`).
      b.box(east, y - 0.2, z + 0.4, east + 1.4, y, z + 7.2, iron);
      b.box(east - 0.6, y, z + 1, east + 0.2, y + 2.6, z + 2.8, air);
      if (level > 1) {
        b.box(east + 0.6, y - 0.2, z + 3, east + 1.4, y, z + 7, air);
        for (let step = 0; step < 20; step++) {
          const top = y - 0.2 * (step + 1);
          b.box(east + 0.6, top - 0.4, z + 3 + 0.2 * step, east + 1.4, top, z + 3.2 + 0.2 * step, steel);
        }
      }
    }
    if (fine) {
      // Counters, cases, tables, shelves, paintings and lamps are fine (`commercialInterior`), on
      // the ground floor of a shop and every floor of the gallery; a shop's upper storeys stand empty.
    } else if (cafe && level === 0) {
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
    } else {
      // Loft, fish and sail storeys are dressed at 1/15 m.
      industrialInterior(b, lot, level);
    }
    for (let i = x + 5.6; i < east - 2; i += 5.6) {
      b.box(i, y + 3.4, z, i + 0.4, y + 3.8, south, walnut);
      // No column stands in the way in from a street door: the beam spans that bay unpropped.
      for (let j = z + 4; j < south - 3; j += 6)
        if (!blocksEntry(lot, doors, i + 0.2, j)) {
          b.post(i + 0.2, y, j, y + 3.6, 0.4, iron);
          if (level === 0) columns.push([i + 0.2, j]);
        }
    }
  }
  if (purpose === 'fish' || purpose === 'sail') {
    // Closed mint deck under raised standing-seam battens: no open gaps between slats.
    for (let line = x; line < east; line += 1.6) b.box(line, roof, z, Math.min(east, line + 1.6), roof + 0.2, south, mint);
    for (let line = x; line < east - 0.01; line += 1.6) b.box(line, roof + 0.2, z, Math.min(east, line + 0.2), roof + 0.4, south, mint);
    // The seams stop around the roof stair house.
    if (deep) b.box(x + 0.4, roof, z + 0.4, x + 4.6, roof + 0.4, z + 8, air);
  }
  if (fine) {
    // The flight from the top storey arrives in an enclosed bulkhead with a door onto the roof,
    // beside a brick chimney stack; their mouldings, casings, corbels and pots are fine (`commercialRoof`).
    if (deep) {
      const { west, east: e, north, south: s, doorNorth, doorSouth, height, doorHeight } = COMMERCIAL_BULKHEAD;
      b.box(x + west, roof, z + north, x + e, roof + height, z + s, wall);
      b.box(x + west + 0.2, roof, z + north + 0.2, x + e - 0.2, roof + height, z + s - 0.2, air);
      b.box(x + e - 0.2, roof, z + doorNorth, x + e, roof + doorHeight, z + doorSouth, air);
      b.box(x + west - 0.2, roof + height, z + north - 0.2, x + e + 0.2, roof + height + 0.2, z + s + 0.2, concrete);
    }
    const [c0, c1, d0, d1] = COMMERCIAL_CHIMNEY_CORE;
    b.box(east + c0, roof, z + d0, east + c1, roof + VICTORIAN_CHIMNEY_CORE_TOP_M, z + d1, brick);
  } else {
    // A roof vent at the south end, clear of the stair house.
    b.box(east - 3, roof, south - 2.6, east - 1, roof + 1, south - 1, slate);
    for (let i = 0; i < 4; i++) b.box(east - 2.8 + i * 0.4, roof + 1, south - 2.4, east - 2.6 + i * 0.4, roof + 1.2, south - 1.2, iron);
  }
  if (fine) {
    clearFacadeLayer(b, lot);
    // Each fire-escape deck bears on an iron ledger let into the cleared layer, back to the inner wall.
    if (market) for (let level = 1; level < floors; level++) b.box(east - 0.2, base + level * 4 - 0.2, z + 0.4, east, base + level * 4, z + 7.2, iron);
    commercialFacades(b, lot, wall);
    commercialInterior(b, lot, { columns, doors, deep });
    commercialRoof(b, lot, deep);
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

const STAIR_GUARD_ALL = 15;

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
  // The hall stairs are enclosed; a short cull keeps the court poses inside the renderer row budget.
  fineStairs(b, 80.8, 5.2, 24.8, 'lacquer', false, STAIR_GUARD_ALL, 22);
  fineStairs(b, 107.8, 5.2, 39.4, 'lacquer', true, STAIR_GUARD_ALL, 22);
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
  for (const z of [28, 42]) b.railing(86, z, 106, z, 9.2, red);
  for (const x of [86, 106]) b.railing(x, 28, x, 42, 9.2, red);
  for (const x of [100, 106]) for (const z of [38, 42]) b.post(x, 5.2, z, 9.2, 0.6, red);
  // The tea bar, its stools and the court tea tables are fine; so are the 2F window lattices.
  gateCourtFurniture(b);
  gateWindowLattices(b);
  // Lantern strings over the lantern alley and across the street between the shop rows, wall to wall
  // below the lower roof of each pair. The other alleys carry wall lanterns on their facades.
  lanternStrings(b, [[161.8, 36.1, 166.2, 36.1, 9.2], [161.8, 39.1, 166.2, 39.1, 10.2], [161.8, 42.1, 166.2, 42.1, 9.2]]);
  lanternStrings(b, [[137.1, 27.8, 137.1, 32.2, 11], [144.1, 27.8, 144.1, 32.2, 11]]);
  lanternStrings(b, [[170.1, 27.8, 170.1, 32.2, 10.2], [176.1, 27.8, 176.1, 32.2, 10.2], [182.1, 27.8, 182.1, 32.2, 10.2]]);
}
