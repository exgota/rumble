import { detailBounds, placedCell, type QuarterTurns } from './architectural_detail';
import {
  type CityBuilder,
  brass,
  brick,
  cream,
  glass,
  gold,
  iron,
  oak,
  olive,
  pine,
  red,
  steel,
  stone,
  terracotta,
  walnut,
  warm,
} from './city_construction';
import { tree } from './city_furniture';
import { openings, parcels, point, snap, street } from './city_survey';
import { Sculptor, VoxelVolume } from './sculpt';

const resolution = 15;
function template(width: number, height: number, depth: number, draw: (brush: Sculptor) => void) {
  const volume = new VoxelVolume(width, height, depth, 1 / resolution);
  draw(new Sculptor(volume));
  return volume;
}

// Local +Z faces the customer. The mounting point is the centre of the rear edge.
const normals = [
  [0, 1],
  [1, 0],
  [0, -1],
  [-1, 0],
] as const;
function mount(builder: CityBuilder, volume: VoxelVolume, x: number, y: number, z: number, turn: QuarterTurns, distance: number) {
  const [dx, dz] = normals[turn];
  const width = volume.sx / resolution,
    depth = volume.sz / resolution;
  const left = x - (Math.abs(dz) * width) / 2 + Math.min(dx, 0) * depth;
  const north = z - (Math.abs(dx) * width) / 2 + Math.min(dz, 0) * depth;
  builder.world.architecturalDetails.push({
    kind: 'prop',
    origin: point(left, y, north),
    volume,
    quarterTurns: turn,
    shared: true,
    cullDistanceM: distance,
  });
}

// A contiguous installation occupies one renderer row. Keep independent street furniture
// separate so a blast never copies an entire block of unrelated objects.
function assemble(builder: CityBuilder, first: number) {
  const details = builder.world.architecturalDetails;
  if (details.length <= first + 1) return;
  const parts = details.splice(first);
  const bounds = parts.map(detailBounds);
  const origin = point(0, 0, 0);
  const size = [0, 0, 0];
  for (let axis = 0; axis < 3; axis++) {
    origin[axis] = Math.min(...bounds.map(([low]) => low[axis]));
    size[axis] = Math.round((Math.max(...bounds.map(([, high]) => high[axis])) - origin[axis]) * resolution);
  }
  const volume = new VoxelVolume(size[0], size[1], size[2], 1 / resolution);
  for (const part of parts) {
    const [left, bottom, rear] = part.origin.map((value, axis) => Math.round((value - origin[axis]) * resolution));
    const { sx, sy, data } = part.volume;
    for (let i = 0; i < data.length; i++) {
      if (!data[i]) continue;
      const [x, y, z] = placedCell(part, i % sx, Math.floor(i / sx) % sy, Math.floor(i / (sx * sy)));
      volume.setVoxel(left + x, bottom + y, rear + z, data[i]);
    }
  }
  details.push({ kind: 'prop', origin, volume, shared: true, cullDistanceM: parts[0].cullDistanceM });
}

// Five-row enamel lettering, read from the street.
const letters: Record<string, number[]> = {
  A: [2, 5, 7, 5, 5],
  B: [6, 5, 6, 5, 6],
  C: [7, 4, 4, 4, 7],
  D: [6, 5, 5, 5, 6],
  E: [7, 4, 6, 4, 7],
  F: [7, 4, 6, 4, 4],
  G: [7, 4, 5, 5, 7],
  H: [5, 5, 7, 5, 5],
  I: [7, 2, 2, 2, 7],
  K: [5, 5, 6, 5, 5],
  L: [4, 4, 4, 4, 7],
  M: [5, 7, 7, 5, 5],
  N: [5, 7, 7, 7, 5],
  O: [7, 5, 5, 5, 7],
  P: [7, 5, 7, 4, 4],
  R: [6, 5, 6, 5, 5],
  S: [7, 4, 7, 1, 7],
  T: [7, 2, 2, 2, 2],
  U: [5, 5, 5, 5, 7],
  W: [5, 5, 7, 7, 5],
  Y: [5, 5, 2, 2, 2],
  '1': [2, 6, 2, 2, 7],
  '8': [7, 5, 7, 5, 7],
};
function enamel(brush: Sculptor, title: string, centre: number, bottom: number, front: number, color: number) {
  const left = centre - title.length * 2;
  brush.box(left - 1, bottom, front, centre + title.length * 2 + 1, bottom + 7, front + 1, color);
  [...title].forEach((letter, index) =>
    letters[letter].forEach((bits, row) => {
      for (let column = 0; column < 3; column++) if (bits & (4 >> column)) brush.set(left + index * 4 + column, bottom + 5 - row, front, cream);
    })
  );
}

function canvas(brush: Sculptor, width: number, high: number, color: number) {
  for (let x = 0; x < width; x++) {
    const fabric = Math.floor(x / 5) % 2 ? (color === cream ? terracotta : cream) : color;
    for (let z = 0; z < 23; z++) {
      const y = high - Math.floor(z / 3);
      brush.box(x, y - 1, z, x + 1, y + 1, z + 1, fabric);
    }
    brush.box(x, high - (x % 5 === 0 ? 10 : 11), 22, x + 1, high - 7, 23, fabric);
  }
  for (const x of [1, width - 2]) {
    brush.box(x, high - 9, 0, x + 1, high, 1, iron);
    brush.box(x, high - 9, 0, x + 1, high - 8, 22, brass);
  }
}

function flowers(brush: Sculptor, left: number, y: number, z: number, width: number, finish: number) {
  brush.box(left + 1, y, z, left + width - 1, y + 5, z + 5, finish);
  brush.box(left, y + 4, z, left + width, y + 6, z + 6, finish);
  for (let x = 1; x < width - 1; x++) {
    const tip = y + 7 + ((x * 7) % 5);
    brush.box(left + x, y + 6, z + (x % 3), left + x + 1, tip, z + 5, x % 3 ? pine : olive);
    if (x % 3 === 1) brush.set(left + x, tip, z + 3, [gold, cream, red][(x % 5) % 3]);
  }
}

function bench(brush: Sculptor, left: number, floor: number, rear: number, width: number) {
  for (const x of [left + 2, left + width - 4]) {
    brush.box(x, floor, rear, x + 2, floor + 14, rear + 2, iron);
    brush.box(x, floor, rear + 5, x + 2, floor + 6, rear + 7, iron);
    brush.box(x, floor + 5, rear, x + 2, floor + 6, rear + 8, iron);
    brush.box(x, floor + 7, rear + 6, x + 1, floor + 10, rear + 7, iron);
    brush.box(x, floor + 10, rear, x + 1, floor + 11, rear + 7, brass);
  }
  for (let i = 0; i < 4; i++) {
    brush.box(left, floor + 6, rear + i * 2, left + width, floor + 7, rear + i * 2 + 2, i % 2 ? oak : walnut);
    brush.box(left, floor + 8 + i * 2, rear, left + width, floor + 9 + i * 2, rear + 1, oak);
  }
}

type District = (typeof openings)[number]['name'];
type Bay = 'flowers' | 'news' | 'cafe' | 'garden' | 'coffee' | 'muni' | 'utility' | 'trellis' | 'directory' | 'planter' | 'return';
const frontages: Record<District, Bay[]> = {
  north: ['flowers', 'news', 'flowers', 'news', 'flowers'],
  west: ['garden', 'cafe', 'garden', 'cafe', 'garden'],
  east: ['muni', 'muni', 'coffee', 'muni', 'muni'],
  south: ['trellis', 'utility', 'trellis', 'utility', 'trellis'],
};

function frontage(bay: Bay, width: number, height: number, floor: number, directory: string) {
  // Extend the skirt below the nominal datum on the downhill side. The backing is level at its cap.
  const top = height + 15;
  const fabric = bay === 'flowers' || bay === 'news' || bay === 'coffee';
  const depth = fabric ? 23 : bay === 'return' ? 3 : bay === 'muni' || bay === 'trellis' || bay === 'cafe' ? 21 : 14;
  return template(width, top + 12, depth, (brush) => {
    const middle = width / 2;
    const frame = fabric ? brass : iron;
    brush.box(0, 0, 0, width, top, 1, walnut);
    for (let y = 1; y < top; y += 3) brush.box(0, y, 1, width, y + 2, 2, oak);
    for (const x of [0, width - 2]) brush.box(x, 0, 0, x + 2, top + 1, 3, frame);
    brush.box(0, top - 1, 0, width, top + 1, 3, frame);
    if (bay === 'return') return;
    if (bay === 'planter') {
      flowers(brush, 0, top - 4, 2, width, terracotta);
      return;
    }
    if (fabric) {
      brush.box(2, 30, 1, width - 2, top - 1, 3, glass);
      canvas(brush, width, top + 9, bay === 'coffee' ? pine : red);
      enamel(brush, bay === 'coffee' ? 'COFFEE' : bay === 'news' ? 'NEWS' : 'FLOWERS', middle, top - 9, 3, brick);
      brush.box(1, 28, 2, width - 1, 30, 12, oak);
      for (const x of [2, width - 4]) brush.box(x, 0, 9, x + 2, 29, 11, brass);
      if (bay === 'flowers') {
        flowers(brush, 1, 30, 4, width - 2, terracotta);
        brush.box(1, 0, 10, width - 1, 21, 18, walnut);
        flowers(brush, 1, 21, 12, width - 2, terracotta);
      } else if (bay === 'news') {
        for (const y of [30, 37]) {
          for (let i = 0; i < 4; i++) {
            const x = 3 + 6 * i;
            brush.box(x, y, 3, x + 5, y + 6, 5, [red, gold, cream, pine][(i + y) % 4]);
            brush.box(x, y + 4, 5, x + 5, y + 5, 6, walnut);
          }
          brush.box(2, y, 2, width - 2, y + 1, 7, brass);
        }
      } else {
        brush.box(4, 30, 4, 14, 38, 10, steel).box(5, 32, 9, 13, 36, 11, iron);
        for (const x of [17, 22]) brush.box(x, 30, 6, x + 3, 34, 9, cream).box(x, 34, 6, x + 3, 35, 9, walnut);
      }
    } else if (bay === 'muni') {
      brush.box(2, 23, 1, width - 2, top, 3, glass);
      for (const x of [9, 19]) brush.box(x, 23, 3, x + 1, top, 4, iron);
      brush.box(0, top, 0, width, top + 2, depth, iron);
      for (let x = 0; x < width; x += 3) brush.box(x, top + 2, 0, x + 1, top + 3, depth, steel);
      enamel(brush, 'N', 6, top - 8, 3, red);
      enamel(brush, 'PIER', 19, top - 8, 3, pine);
      brush.box(1, 0, 2, width - 1, floor, 11, iron);
      bench(brush, 2, floor, 3, width - 4);
    } else if (bay === 'directory') {
      brush.box(3, 26, 2, width - 3, top - 2, 4, iron);
      enamel(brush, directory, middle, top - 10, 4, pine);
      for (const x of [5, middle + 1]) {
        brush.box(x, 28, 4, x + middle - 6, top - 11, 5, cream);
        for (let i = 0; i < 4; i++) brush.box(x + 2, 30 + i * 2, 5, x + middle - 9 - i, 31 + i * 2, 6, i ? walnut : red);
      }
      brush.box(0, top, 0, width, top + 2, 13, pine);
      flowers(brush, 1, 16, 2, width - 2, terracotta);
    } else if (bay === 'utility') {
      brush.box(3, 0, 2, width - 3, top - 4, 9, iron);
      for (const x of [4, 16]) {
        brush.box(x, 10, 9, x + 10, top - 5, 10, steel);
        for (let y = top - 15; y < top - 6; y += 2) brush.box(x + 1, y, 10, x + 9, y + 1, 11, iron);
        brush.box(x + 2, 27, 10, x + 3, 31, 11, brass);
      }
      enamel(brush, 'P8', middle, 32, 10, brick);
    } else {
      if (bay === 'cafe' || bay === 'trellis') {
        for (let x = 1; x < width; x += 4) brush.box(x, top, 0, x + 2, top + 2, depth, oak);
        brush.box(0, top - 2, depth - 3, width, top, depth - 1, iron);
        if (bay === 'cafe') {
          enamel(brush, 'CAFE', middle, top - 10, 2, pine);
          for (let z = 2; z < depth; z++) brush.box(0, 0, z, width, floor, z + 1, z % 3 ? oak : walnut);
          bench(brush, 2, floor, 2, width - 4);
          brush.box(14, floor, 14, 16, floor + 11, 16, iron).box(9, floor + 11, 10, 21, floor + 12, 20, cream);
        } else flowers(brush, 1, 22, 2, width - 2, iron);
      } else {
        flowers(brush, 1, 18, 2, width - 2, walnut);
        flowers(brush, 1, top - 5, 2, width - 2, iron);
        for (const x of [3, width - 6]) {
          brush.box(x, 0, 8, x + 2, 41, 10, brass).box(x, 35, 1, x + 2, 37, 9, iron);
          brush.box(x - 1, 41, 7, x + 3, 46, 11, warm).box(x - 1, 46, 7, x + 3, 47, 11, iron);
        }
      }
    }
  });
}

/** Wrap the solid cores from openingCover without altering their collision or their sightline mask. */
export function buildCohesiveOpeningCover(builder: CityBuilder) {
  const panels = new Map<string, VoxelVolume>();
  function panel(bay: Bay, width: number, height: number, grade: number, district: District) {
    const directory = bay === 'directory' ? { north: 'MARKET', west: 'CAFE', east: 'MUNI', south: 'SOMA' }[district] : '';
    const floor = bay === 'muni' ? 16 : bay === 'cafe' ? Math.round(grade * resolution) + 3 : 0;
    const key = [bay, width, height, floor, directory].join('/');
    if (!panels.has(key)) panels.set(key, frontage(bay, width, height, floor, directory));
    return panels.get(key)!;
  }
  for (const { x, z, horizontal, half, name } of openings) {
    function wrap(along: number, across: number, length: number, breadth: number, height: number, bays: Bay[]) {
      const first = builder.world.architecturalDetails.length;
      const centreX = x + (horizontal ? along : across),
        centreZ = z + (horizontal ? across : along);
      const wide = horizontal ? length : breadth,
        deep = horizontal ? breadth : length;
      const datum = snap(street(centreX)) - 1;
      for (const turn of [0, 1, 2, 3] as const) {
        const [dx, dz] = normals[turn];
        const span = dx ? deep : wide;
        const faces: Bay[] = span < Math.max(wide, deep) ? ['return'] : bays;
        const width = span / faces.length;
        faces.forEach((bay, index) => {
          const offset = (index + 0.5) * width - span / 2;
          mount(
            builder,
            panel(bay, Math.round(width * resolution), height, snap(street(centreX + dz * offset)) - datum, name),
            centreX + (dx * wide) / 2 + dz * offset,
            datum,
            centreZ + (dz * deep) / 2 - dx * offset,
            turn,
            45
          );
        });
      }
      assemble(builder, first);
    }
    wrap(0, 0, 2, 10, 39, frontages[name]);
    for (const sign of [-1, 1])
      for (const side of [-1, 1]) {
        wrap(sign * 16, side * 6.2, 0.8, 3.2, 39, ['directory']);
        wrap(sign * (half - 1.6), side * 6.8, 2.8, 0.8, side < 0 ? 36 : 15, [side < 0 ? 'directory' : 'planter']);
      }
  }
}

function streetFurniture() {
  const bollard = template(6, 16, 6, (brush) => {
    brush.box(0, 0, 0, 6, 2, 6, iron).box(1, 2, 1, 5, 14, 5, iron);
    brush.box(1, 11, 1, 5, 12, 5, brass).box(0, 13, 0, 6, 15, 6, iron).box(1, 15, 1, 5, 16, 5, iron);
  });
  const guard = template(18, 17, 18, (brush) => {
    for (let i = 0; i < 18; i++) {
      for (let j = 0; j < 18; j++) {
        const radius = Math.max(Math.abs(i - 8.5), Math.abs(j - 8.5));
        if (radius >= 3.5 && (radius === 8.5 || radius === 4.5 || i % 2 === 0)) brush.set(i, 0, j, iron);
      }
    }
    for (const side of [4, 13]) {
      for (let i = 4; i <= 13; i += 3) {
        brush.box(side, 0, i, side + 1, 17, i + 1, iron);
        brush.box(i, 0, side, i + 1, 17, side + 1, iron);
      }
      for (const y of [4, 14, 15]) {
        brush.box(4, y, side, 14, y + 1, side + 1, y === 15 ? brass : iron);
        brush.box(side, y, 4, side + 1, y + 1, 14, y === 15 ? brass : iron);
      }
    }
  });
  const recycling = template(10, 17, 10, (brush) => {
    brush.box(1, 0, 1, 9, 16, 9, iron);
    for (let i = 1; i < 10; i += 2) {
      brush.box(i, 1, 0, i + 1, 13, 10, pine).box(0, 1, i, 10, 13, i + 1, pine);
    }
    for (const y of [1, 11, 15]) brush.box(0, y, 0, 10, y + 1, 10, pine);
    brush.box(1, 16, 1, 9, 17, 9, pine).box(2, 12, 9, 8, 14, 10, iron);
  });
  const papers = template(26, 18, 9, (brush) => {
    for (const x of [0, 9, 18]) {
      const paint = [red, pine, gold][x / 9];
      brush.box(x, 0, 0, x + 8, 2, 8, iron).box(x + 2, 2, 2, x + 6, 8, 6, paint);
      brush.box(x, 7, 0, x + 8, 18, 8, paint).box(x + 1, 9, 7, x + 7, 15, 8, cream);
      brush.box(x + 1, 13, 7, x + 7, 14, 8, iron).box(x + 2, 15, 8, x + 6, 16, 9, steel);
    }
  });
  const signal = template(39, 63, 8, (brush) => {
    brush.box(0, 0, 1, 6, 7, 7, iron).box(2, 7, 3, 4, 63, 5, iron);
    brush.box(1, 53, 3, 39, 55, 5, iron);
    enamel(brush, 'BELL', 13, 55, 4, pine);
    brush.box(32, 39, 2, 39, 54, 6, iron);
    for (const y of [40, 45, 50]) {
      brush.box(34, y, 6, 37, y + 3, 7, y === 45 ? warm : glass);
      brush.box(33, y + 3, 6, 38, y + 4, 8, iron);
    }
    brush.box(1, 32, 2, 9, 41, 6, iron).box(4, 35, 6, 7, 39, 7, gold).box(3, 36, 6, 4, 38, 7, gold);
  });
  const seating = template(28, 15, 8, (brush) => bench(brush, 0, 0, 0, 28));
  const bistro = template(30, 16, 14, (brush) => {
    brush.box(11, 0, 3, 19, 1, 11, iron).box(14, 1, 6, 16, 11, 8, iron);
    for (let x = 9; x < 21; x++) {
      const inset = Math.max(0, Math.abs(2 * x - 29) - 6) >> 1;
      brush.box(x, 11, 1 + inset, x + 1, 12, 13 - inset, cream);
    }
    brush.box(13, 12, 6, 15, 15, 8, terracotta).box(16, 12, 8, 18, 14, 10, cream);
    for (const x of [0, 22]) {
      for (const leg of [x, x + 7]) for (const z of [3, 10]) brush.box(leg, 0, z, leg + 1, 7, z + 1, iron);
      const back = x ? 29 : 0;
      brush.box(x, 6, 3, x + 8, 7, 11, oak);
      for (const z of [3, 10]) brush.box(back, 7, z, back + 1, 14, z + 1, iron);
      for (const y of [10, 13]) brush.box(back, y, 3, back + 1, y + 1, 11, walnut);
    }
  });
  return { bollard, guard, recycling, papers, signal, seating, bistro };
}

export function dressUrbanCohesion(builder: CityBuilder, seed: number) {
  buildCohesiveOpeningCover(builder);
  const { bollard, guard, recycling, papers, signal, seating, bistro } = streetFurniture();
  function place(volume: VoxelVolume, x: number, z: number, turn: QuarterTurns = 0, range = 48) {
    const [dx, dz] = normals[turn];
    const offset = volume.sz / (2 * resolution);
    mount(builder, volume, x - dx * offset, snap(street(x)), z - dz * offset, turn, range);
  }

  // Street trees in dressExchangeStreets plus the bakery curb. The opening clears the 40 cm trunk.
  function treeLine(positions: number[][]) {
    const first = builder.world.architecturalDetails.length;
    for (const [x, z] of positions) place(guard, x, z);
    assemble(builder, first);
  }
  treeLine([
    [5, 10],
    [5, 21],
    [5, 34],
    [5, 45],
    [5, 53],
  ]);
  tree(builder, 16, snap(street(16)), 59, 0.72);
  const bakeryCorner = builder.world.architecturalDetails.length;
  place(guard, 16, 59);
  place(signal, 14.4, 59.2, 3, 48);
  assemble(builder, bakeryCorner);
  treeLine([
    [19, 25],
    [38, 25],
  ]);
  treeLine([
    [18, 73],
    [31, 74],
  ]);
  treeLine([
    [20, 101],
    [34, 103],
  ]);
  treeLine([
    [11, 121],
    [24, 121],
  ]);
  treeLine([
    [39, 124],
    [52, 124],
  ]);
  treeLine([
    [42, 46],
    [54, 48],
  ]);
  treeLine([
    [126, 124],
    [126, 134],
  ]);
  treeLine([
    [82, 160],
    [96, 160],
    [109, 160],
  ]);
  treeLine([
    [149, 74],
    [150, 100],
  ]);
  for (const [x, z] of [
    [64, 6],
    [66, 18],
    [23, 44],
    [61, 59],
    [55, 73],
    [60, 104],
    [82, 18],
    [108, 18],
    [126, 15],
    [126, 46],
    [148, 15],
    [164, 8],
    [188, 54],
    [155, 59],
    [63, 150],
    [35, 159],
    [126, 157],
    [153, 161],
  ])
    place(guard, x, z);

  for (const [x, z, turn] of [
    [84, 59, 0],
    [149, 59, 0],
    [150, 117, 2],
  ] as const)
    place(signal, x, z, turn, 45);
  for (const [x, z, turn] of [
    [6, 51, 1],
    [119, 92, 3],
    [150, 81, 3],
    [77, 150, 3],
    [85, 160, 2],
    [111, 160, 2],
    [158, 122, 3],
  ] as const)
    place(seating, x, z, turn, 45);
  for (const [x, z, turn] of [
    [107, 60, 0],
    [163, 41, 1],
    [114, 159, 2],
    [149, 98, 3],
  ] as const) {
    const first = builder.world.architecturalDetails.length;
    place(papers, x, z, turn);
    const [dx, dz] = normals[turn];
    place(recycling, x + dz * 1.5, z - dx * 1.5);
    assemble(builder, first);
  }
  const bakeryPatio = builder.world.architecturalDetails.length;
  place(papers, 9, 57);
  place(recycling, 10.5, 57);
  // The downhill chair spans one 20 cm riser. Carry its feet through to the lower tread.
  const patio = template(30, 19, 14, (brush) => {
    for (let z = 0; z < bistro.sz; z++)
      for (let x = 0; x < bistro.sx; x++) {
        for (let y = 0; y < bistro.sy; y++) brush.set(x, y + 3, z, bistro.getVoxel(x, y, z));
        if (bistro.getVoxel(x, 0, z)) brush.box(x, 0, z, x + 1, 3, z + 1, iron);
      }
  });
  mount(builder, patio, 12, snap(street(12)) - 0.2, 57 - 7 / resolution, 0, 48);
  place(bollard, 13.6, 59.4);
  place(bollard, 10.6, 59.4);
  assemble(builder, bakeryPatio);
  // Short runs at the curb returns, hall apron, studio and pier heads.
  for (const [x, z, turn, count] of [
    [80, 76, 1, 3],
    [112, 94, 1, 3],
    [79, 158, 0, 4],
    [158, 80, 1, 2],
    [158, 93, 1, 2],
    [93, 136, 0, 3],
  ]) {
    const first = builder.world.architecturalDetails.length;
    for (let i = 0; i < count; i++) place(bollard, x + (turn ? 0 : 3 * i), z + (turn ? 3 * i : 0));
    assemble(builder, first);
  }

  for (const [x, z, turn] of [
    [81.8, 57, 0],
    [147, 79, 1],
    [132, 159, 0],
  ] as const)
    place(bistro, x, z, turn, 45);

  const awnings = [terracotta, pine, brick, cream].map((color) => template(45, 13, 23, (brush) => canvas(brush, 45, 12, color)));
  for (const row of [8, 28, 80]) {
    const first = builder.world.architecturalDetails.length;
    for (const lot of parcels) {
      if (lot.z !== row || lot.purpose !== 'victorian') continue;
      const door = lot.x + (lot.id % 4 === 1 ? 1.4 : 6.2);
      const steps = Math.round((lot.base - snap(street(door))) * 5);
      if (steps > 0) for (const side of [-1, 1]) mount(builder, cheek, door + side * 0.9, lot.base - 1, lot.south - 0.6, 0, 45);
    }
    assemble(builder, first);
  }
  for (const lot of parcels) {
    if (!['bakery', 'shop', 'fish', 'cannery', 'gallery'].includes(lot.purpose)) continue;
    // Shops already have a structural south canopy. Use the other elevations for individual shades.
    if (lot.purpose === 'shop' && ![80, 166].includes(lot.x)) continue;
    const turns: QuarterTurns[] = lot.purpose === 'shop' ? [3] : lot.purpose === 'cannery' ? [1] : [0];
    for (const turn of turns) {
      const [dx, dz] = normals[turn];
      const start = dx ? lot.z : lot.x,
        end = dx ? lot.south : lot.east;
      const count = Math.floor((end - start) / 3);
      const first = builder.world.architecturalDetails.length;
      for (let index = 0; index < count; index++) {
        const centre = snap(start + ((index + 0.5) * (end - start)) / count);
        const x = dx ? (dx > 0 ? lot.east : lot.x) : centre,
          z = dz ? (dz > 0 ? lot.south : lot.z) : centre;
        if (lot.purpose === 'cannery' && z > 83 && z < 93) continue;
        if (street(x) > lot.base + 0.4) continue;
        mount(builder, awnings[(lot.id + seed + turn) & 3], x, lot.base + 2.4, z, turn, 75);
      }
      assemble(builder, first);
    }
  }
}

// A two-riser run with a continuous nosing rail, grouped balusters and a brass newel cap.
const cheek = template(4, 30, 12, (brush) => {
  for (let z = 0; z < 12; z++) {
    const tread = z < 6 ? 15 : 12;
    brush.box(0, 0, z, 4, tread + 3, z + 1, stone);
    if (z % 2 === 0) brush.box(1, tread + 3, z, 2, 29 - (z >> 2), z + 1, iron);
    brush.box(1, 27 - (z >> 2), z, 3, 29 - (z >> 2), z + 1, iron);
  }
  brush.box(1, 13, 10, 3, 27, 12, iron).box(0, 27, 9, 4, 29, 12, brass);
});
