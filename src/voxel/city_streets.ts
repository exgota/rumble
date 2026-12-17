import { VoxelMat } from '../shared/v4_protocol';
import { CityBuilder, concrete, cream, glass, iron, oak, red, slate, steel, stone, trim, walnut } from './city_construction';
import { CityContext } from './city_grid';
import { hydrant, planter, tree } from './city_furniture';
import { southEastSeawall } from './fine_bell_waterfront';
import {
  CAB_ROAD_HALF_WIDTH,
  cabCircuit,
  approachHeight,
  CREST_PAVING,
  CROSSWALKS,
  CURB_WIDTH,
  DEPTH,
  EAST_FRONTAGE_END,
  SOUTH_FRONTAGE_END,
  hydrants,
  onRail,
  openings,
  point,
  shoreline,
  snap,
  street,
  surfaceElevation,
  TRAM_ROAD_HALF_WIDTH,
  tramCircuit,
  water,
  WIDTH,
} from './city_survey';
import { TRAM_CANOPIES } from './fine_bell_waterfront';
import { buildFineLampPost } from './fine_lamps';

/** The surveyed street grade, which falls along x only, laid continuously over the voxel ground.
 * Columns whose ground sits on another plane (lot cuts, the basement, the bay) keep their voxels. */
function streetGrade() {
  const columns = WIDTH * 5;
  const plane = (x: number) => Math.round(street(x) * 5) + 20;
  const exclusions: number[] = [];
  for (let k = 0; k < DEPTH * 5; k++) {
    const z = (k + 0.5) / 5;
    const off = (i: number) => Math.round(surfaceElevation((i + 0.5) / 5, z) * 5) + 20 !== plane((i + 0.5) / 5);
    for (let i = 0; i < columns; i++) {
      if (!off(i)) continue;
      const first = i;
      while (i < columns && off(i)) i++;
      exclusions.push(first, k + 32, i, k + 33);
    }
  }
  return {
    first: 0,
    end: columns,
    heights: Int32Array.from({ length: columns + 1 }, (_, i) => Math.round(street(i / 5) * 1000)),
    planes: Int32Array.from({ length: columns }, (_, i) => plane((i + 0.5) / 5)),
    exclusions,
    slots: [],
  };
}

export function buildExchangeStreets(b: CityBuilder) {
  b.world.road = streetGrade();
  for (let k = 0; k < DEPTH * 5; k++)
    for (let i = 0; i < WIDTH * 5; i++) {
      const x = (i + 0.5) / 5,
        z = (k + 0.5) / 5;
      const y = Math.round(surfaceElevation(x, z) * 5) + 20;
      const put = (row: number, m: number) => b.world.set(i, row, k + 32, m);
      if (water(x, z)) {
        put(13, VoxelMat.WaterBay);
        continue;
      }
      const tram = tramCircuit.project(x, z),
        cab = cabCircuit.project(x, z);
      const track = Math.abs(tram?.offset ?? 9),
        lane = Math.abs(cab?.offset ?? 9);
      const quay = x >= shoreline(z) - 0.8 || water(x, z + 0.8);
      const edge = i === 0 || i === 959 || k === 0 || k === 895;
      const bottom =
        quay || edge
          ? 1
          : Math.min(
              y - 4,
              ...[
                [-0.2, 0],
                [0.2, 0],
                [0, -0.2],
                [0, 0.2],
              ].map(([dx, dz]) => Math.round(surfaceElevation(x + dx, z + dz) * 5) + 19)
            );
      for (let j = bottom; j < y - 1; j++) put(j, quay && j % 4 === 0 ? slate : concrete);
      let top = quay ? stone : concrete;
      const tramRoad = track < TRAM_ROAD_HALF_WIDTH,
        cabRoad = lane < CAB_ROAD_HALF_WIDTH;
      const crest = (margin: number) =>
        x >= CREST_PAVING.x - margin && x < CREST_PAVING.east + margin && z >= CREST_PAVING.z - margin && z < CREST_PAVING.south + margin;
      if (tramRoad || cabRoad || crest(0)) {
        // Zebra bars run with the traffic, 0.6 m wide. The shader paints the same bars, rails and
        // slot crisply on the pristine surface; these cells carry them into a crater's walls.
        const crosswalk = CROSSWALKS.some((crossing) =>
          crossing.loop === 'tram'
            ? tramRoad && Math.abs(x - crossing.x) < crossing.half && k % 6 < 3
            : cabRoad && Math.abs(z - crossing.z) < crossing.half && i % 6 < 3
        );
        top = crosswalk ? trim : VoxelMat.Asphalt;
        if (tramRoad && track < 0.14) top = iron;
        if (tramRoad && onRail(track)) top = steel;
      } else if (track < TRAM_ROAD_HALF_WIDTH + CURB_WIDTH || lane < CAB_ROAD_HALF_WIDTH + CURB_WIDTH || crest(CURB_WIDTH)) top = stone;
      put(y - 1, approachHeight(x, z) === undefined ? top : stone);
      // Concrete barriers with a striped cap meet the non-playable cross streets.
      if (i < 2 || k < 2 || (i >= WIDTH * 5 - 2 && z < EAST_FRONTAGE_END) ||
          (k >= DEPTH * 5 - 2 && x < SOUTH_FRONTAGE_END)) {
        for (let j = y; j < y + 5; j++) put(j, j === y + 4 ? ((i + k) % 8 < 4 ? VoxelMat.LaneYellow : iron) : concrete);
      }
    }
}

function openingCover(b: CityBuilder) {
  for (const { x, z, horizontal, half, name } of openings) {
    const cover = (a: number, c: number, length: number, width: number, height: number, material: number) => {
      const left = x + (horizontal ? a : c) - (horizontal ? length : width) / 2;
      const north = z + (horizontal ? c : a) - (horizontal ? width : length) / 2;
      const east = left + (horizontal ? length : width),
        south = north + (horizontal ? width : length);
      const top = snap(street(a === 0 ? x : (left + east) / 2) + height);
      b.box(left, street(east) - 0.2, north, east, top, south, material);
      b.box(left, top - 0.2, north, east, top, south, stone);
    };
    // The south cabinet ends inside the well, clear of the spiral's lower flight.
    if (name === 'south') cover(0, 1.6, 2, 6.8, 2.6, walnut);
    else cover(0, 0, 2, 10, 2.6, name === 'north' ? red : name === 'west' ? slate : cream);
    for (const sign of [-1, 1])
      for (const side of [-1, 1]) {
        cover(sign * 16, side * 6.2, 0.8, 3.2, 2.6, slate);
        cover(sign * (half - 1.6), side * 6.8, 2.8, 0.8, side < 0 ? 2.4 : 1, oak);
      }
  }
}

export function dressExchangeStreets(b: CityBuilder, seed: number) {
  openingCover(b);
  const context = new CityContext(b.world, seed);
  for (const [x, z] of hydrants) hydrant(b, x, snap(street(x)), z);
  for (const [x, z] of [
    [10, 25],
    [55, 25],
    [19, 44],
    [64, 60],
    [37, 99],
    [86, 60],
    [126, 48],
    [150, 76],
    [158, 115],
    [65, 125],
    [111, 159],
  ]) {
    const position = point(x, 0, z);
    buildFineLampPost(context, position[0], position[2]);
  }
  for (const [x, z] of [
    [5, 10],
    [5, 21],
    [5, 34],
    [5, 45],
    [5, 53],
    [64, 6],
    [66, 18],
    [19, 25],
    [38, 25],
    [23, 44],
    [42, 46],
    [54, 48],
    [61, 59],
    [18, 73],
    [31, 74],
    [55, 73],
    [20, 101],
    [34, 103],
    [60, 104],
    [82, 18],
    [108, 18],
    [126, 15],
    [126, 46],
    [148, 12],
    [164, 8],
    [188, 54],
    [155, 59],
    [149, 74],
    [150, 100],
    [11, 121],
    [24, 121],
    [39, 124],
    [52, 124],
    [63, 150],
    [35, 159],
    [82, 160],
    [96, 160],
    [109, 160],
    [126, 124],
    [126, 134],
    [126, 153],
    [153, 161],
  ]) {
    tree(b, x, snap(street(x)), z, 0.8);
  }
  for (const [x, z, east, south] of TRAM_CANOPIES) {
    const y = 5.2;
    for (const a of [x + 0.4, east - 0.4]) for (const c of [z + 0.4, south - 0.4]) b.post(a, y, c, y + 3, 0.4, iron);
    b.box(x, y + 2.8, z, east, y + 3, south, steel);
    for (let a = x + 0.4; a < east - 1; a += 2) b.box(a, y + 2.8, z + 0.4, a + 1.6, y + 3, south - 0.4, glass);
    const horizontal = east - x > south - z;
    const a = horizontal ? x + 1 : (x + east) / 2,
      c = horizontal ? (z + south) / 2 : z + 1;
    b.box(a, y, c, horizontal ? east - 1 : a + 0.4, y + 2.8, horizontal ? c + 0.4 : south - 1, slate);
    b.box(a - 0.4, y, c - 0.4, horizontal ? east - 1 : a + 0.8, y + 0.6, horizontal ? c + 0.8 : south - 1, oak);
  }
  for (const [x, z, length] of [
    [18, 58, 10],
    [22, 69, 10],
    [58, 69, 6],
    [26, 105, 9],
    [58, 105, 7],
    [125, 68, 3],
    [145, 58, 6],
    [125, 106, 3],
    [145, 118, 7],
    [78, 52, 2],
    [114, 48, 2],
    [98, 22, 3],
    [8, 116, 20],
    [120, 173, 13],
  ]) {
    for (let i = 0; i < length; i += 2) {
      const base = snap(street(x + i));
      b.box(x + i, street(x + i + 2) - 0.2, z, x + i + 2, base, z + 1.4, stone);
      planter(b, x + i, base, z, 2, 1.4);
    }
  }
  southEastSeawall(b);
}
