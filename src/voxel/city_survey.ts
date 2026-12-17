/** Bell Exchange. Survey metres from the north-west corner. Y is the engine datum. */
import type { Vec3 } from '../shared/v4_protocol.ts';

export const WIDTH = 192;
export const DEPTH = 179.2;
export const ORIGIN_X = -96;
export const ORIGIN_Z = -105.6;
export const point = (x: number, y: number, z: number): Vec3 => [x + ORIGIN_X, y, z + ORIGIN_Z];
export const snap = (metres: number) => Math.round(metres * 5) / 5;
/** The street level, its 18% climb west of `west` to the crest and its 10% fall east of `east`. */
export const STREET_PROFILE = { level: 5.2, west: 60, westRun: 50, westGrade: 0.18, east: 132, eastRun: 24, eastGrade: 0.1 } as const;
const { level, west, westRun, westGrade, east, eastRun, eastGrade } = STREET_PROFILE;
export const street = (x: number) => level + Math.max(0, Math.min(westRun, west - x)) * westGrade - Math.min(eastRun, Math.max(0, x - east)) * eastGrade;
export const shoreline = (z: number) => (z < 60 ? WIDTH : z < 74 ? 160 + ((74 - z) * 32) / 14 : Math.max(148, Math.min(160, 316 - z)));
// Cross streets beyond these four frontages are scenery. The rest of the edge is open bay.
export const EAST_FRONTAGE_END = 60;
export const SOUTH_FRONTAGE_END = shoreline(DEPTH);
export function constrainStreet(position: Vec3, velocity: Vec3, radius: number) {
  const x = position[0] - ORIGIN_X, z = position[2] - ORIGIN_Z;
  const stop = (axis: 0 | 2, limit: number, sign: number) => {
    if ((position[axis] - limit) * sign <= 0) return;
    position[axis] = limit;
    if (velocity[axis] * sign > 0) velocity[axis] = 0;
  };
  stop(0, ORIGIN_X + radius, -1);
  stop(2, ORIGIN_Z + radius, -1);
  if (z < EAST_FRONTAGE_END) stop(0, ORIGIN_X + WIDTH - radius, 1);
  if (x < SOUTH_FRONTAGE_END) stop(2, ORIGIN_Z + DEPTH - radius, 1);
}
export const water = (x: number, z: number) => x >= shoreline(z) || z < 0 || z >= DEPTH;
export const basement = (x: number, z: number) => (x >= 93 && x < 99 && z >= 92 && z < 128) || (x >= 86 && x < 106 && z >= 128 && z < 150);
export const substrate = (x: number, z: number) => (water(x, z) ? -3.6 : basement(x, z) ? 0.8 : street(x));
export const hydrants = [
  [52, 60],
  [132, 50],
  [62, 130],
  [157, 114],
] as const;
export const openings = [
  { name: 'north', x: 96, z: 35, horizontal: true, half: 32 },
  { name: 'west', x: 47, z: 88, horizontal: false, half: 32 },
  { name: 'east', x: 135, z: 88, horizontal: false, half: 32 },
  { name: 'south', x: 96, z: 139, horizontal: true, half: 30 },
] as const;

type Corner = [number, number];
/** Clockwise in plan. Interchanging coordinates reverses the winding for the cab loop.
 * Paired tangent arcs keep the same 12 m radius all the way into the stations. */
function circuit(left: number, top: number, right: number, bottom: number, center: number, inset: number, swap: boolean) {
  const radius = 12,
    angle = Math.acos(1 - inset / (2 * radius)),
    run = 2 * radius * Math.sin(angle);
  const points: Corner[] = [];
  const add = (x: number, z: number) => points.push(swap ? [z, x] : [x, z]);
  const quarter = (x: number, z: number, start: number) => {
    for (let i = 1; i <= 40; i++) {
      const t = ((start + i / 40) * Math.PI) / 2;
      add(x + radius * Math.cos(t), z + radius * Math.sin(t));
    }
  };
  for (const sign of [1, -1]) {
    const z = sign === 1 ? top : bottom;
    const x = sign === 1 ? right - radius : left + radius;
    for (const outside of [-1, 1]) {
      const end = center + sign * outside * 8;
      for (let i = 0; i <= 40; i++) {
        const t = (angle * Math.min(i, 40 - i)) / 20;
        const along = radius * Math.sin(t),
          rise = radius * (1 - Math.cos(t));
        const entering = outside === -1 ? i <= 20 : i >= 20;
        add(end + sign * outside * (entering ? run - along : along), z + sign * (entering ? rise : inset - rise));
      }
    }
    add(x, z);
    quarter(x, z + sign * radius, sign === 1 ? -1 : 1);
    const nextZ = sign === 1 ? bottom - radius : top + radius;
    add(x + sign * radius, nextZ);
    quarter(x, nextZ, sign === 1 ? 0 : 2);
  }
  return points;
}

/** Bucket segments once. Painting the rails and checking derailment use identical line projections. */
export class TransitCircuit {
  readonly offsets: number[] = [];
  readonly length: number;
  private readonly bins = new Map<number, number[]>();
  constructor(readonly points: Corner[]) {
    let distance = 0;
    points.forEach(([x, z], i) => {
      this.offsets.push(distance);
      const [endX, endZ] = points[(i + 1) % points.length];
      distance += Math.hypot(endX - x, endZ - z);
      for (let column = Math.floor((Math.min(x, endX) - 5) / 4); column <= Math.floor((Math.max(x, endX) + 5) / 4); column++) {
        for (let row = Math.floor((Math.min(z, endZ) - 5) / 4); row <= Math.floor((Math.max(z, endZ) + 5) / 4); row++) {
          const key = column + 64 * row;
          if (!this.bins.has(key)) this.bins.set(key, []);
          this.bins.get(key)!.push(i);
        }
      }
    });
    this.length = distance;
  }
  project(x: number, z: number) {
    let squared = 25,
      distance = 0,
      side = 0;
    const candidates = this.bins.get(Math.floor(x / 4) + 64 * Math.floor(z / 4));
    if (!candidates) return null;
    for (const i of candidates) {
      const [a, b] = this.points[i],
        [c, d] = this.points[(i + 1) % this.points.length];
      const dx = c - a,
        dz = d - b;
      const t = Math.max(0, Math.min(1, ((x - a) * dx + (z - b) * dz) / (dx * dx + dz * dz)));
      const error = (x - a - t * dx) ** 2 + (z - b - t * dz) ** 2;
      if (error >= squared) continue;
      squared = error;
      side = Math.sign((z - b) * dx - (x - a) * dz);
      distance = this.offsets[i] + t * ((this.offsets[i + 1] ?? this.length) - this.offsets[i]);
    }
    return squared < 25 ? { offset: Math.sqrt(squared) * side, distance } : null;
  }
  route(name: string) {
    return { id: 0, name, points: this.points.map(([x, z]): Corner => [x + ORIGIN_X, z + ORIGIN_Z]) };
  }
}

/** A transit loop: a rounded rectangle with a station inset at the centre of its two long sides.
 * With `swap` the plan's x and z are interchanged on the ground. */
export interface CircuitPlan {
  left: number;
  top: number;
  right: number;
  bottom: number;
  center: number;
  inset: number;
  swap: boolean;
}
export const CIRCUIT_RADIUS = 12;
export const TRAM_PLAN: CircuitPlan = { left: 12, top: 64, right: 154, bottom: 112, center: 96, inset: 6, swap: false };
export const CAB_PLAN: CircuitPlan = { left: 10, top: 72, right: 166, bottom: 120, center: 88, inset: 5.2, swap: true };
const plan = ({ left, top, right, bottom, center, inset, swap }: CircuitPlan) => circuit(left, top, right, bottom, center, inset, swap);
export const tramCircuit = new TransitCircuit(plan(TRAM_PLAN));
export const cabCircuit = new TransitCircuit(plan(CAB_PLAN));
/** Paved half widths either side of each loop's centreline, and the granite curb beyond. */
export const TRAM_ROAD_HALF_WIDTH = 3.6;
export const CAB_ROAD_HALF_WIDTH = 3;
export const CURB_WIDTH = 0.2;
/** Cable car track gauge (3 ft 6 in) between the rail heads' inner faces, centred on the cable slot. */
export const CABLE_GAUGE = 1.067;
/** The paved crest at the top of the hill, where the west loop turns. */
export const CREST_PAVING = { x: 1.2, z: 57.6, east: 15.6, south: 114 };
/** The crest siding that holds the lobby cable car. It leaves the crest's west edge on the lobby
 * axis (the heading of LOBBY_YAW in game_client.ts), then a single curve of `radius` joins the
 * tram loop's north straight where that straight leaves its corner, so both curves meet the
 * straight on a common tangent. */
export const CREST_SIDING = { heading: 0.2496, radius: 65 } as const;
/** Zebra crossings: the loop each one crosses and the centre and half length of its bars. */
export const CROSSWALKS = [
  { loop: 'tram', x: 47, half: 3 },
  { loop: 'tram', x: 135, half: 3 },
  { loop: 'cab', z: 35, half: 3 },
  { loop: 'cab', z: 139, half: 3 },
] as const;
export const onRail = (offset: number) => Math.abs(Math.abs(offset) - 0.54) <= 0.112;
export const links = [
  [96, 102, 96, 122, 13.2, 13.2, 4, 'garden'],
  [58, 148, 78, 148, 15.2, 13.2, 4, 'glass'],
  [114, 152, 128, 152, 13.2, 12.2, 3.2, 'glass'],
  [112, 26, 128, 26, 13.2, 12.6, 2.4, 'iron'],
  [176, 96, 176, 116, 10.8, 10.8, 2.4, 'crane'],
  [64, 56, 64, 76, 13.2, 13.2, 2.4, 'iron'],
] as const;

type Purpose = 'victorian' | 'bakery' | 'gallery' | 'gate' | 'shop' | 'loft' | 'library' | 'studio' | 'cannery' | 'fish' | 'sail' | 'bell';
export interface Parcel {
  id: number;
  purpose: Purpose;
  x: number;
  z: number;
  east: number;
  south: number;
  floors: number;
  base: number;
  roof: number;
  peak: number;
}
export const parcels: Parcel[] = [];
function lot(purpose: Purpose, x: number, z: number, east: number, south: number, floors: number, base = snap(street((x + east) / 2)), rise = 0) {
  const roof = snap(base + 4 * floors);
  parcels.push({ id: parcels.length, purpose, x, z, east, south, floors, base, roof, peak: snap(roof + rise) });
}
for (const [row, stories] of [
  [8, [3, 3, 2, 3, 2, 3, 3]],
  [28, [2, 3, 3, 2, 3, 2]],
  [80, [3, 2]],
] as const) {
  stories.forEach((levels, index) => {
    const x = (row === 80 ? 20 : 8) + 8 * index;
    lot('victorian', x, row, x + 7.6, row + (row === 80 ? 16 : 14), levels, undefined, 1.6);
  });
}
lot('bakery', 8, 46, 22, 56, 2);
lot('bakery', 26, 46, 38, 56, 2, 10.2);
lot('bakery', 56, 46, 66, 56, 2);
lot('gallery', 56, 76, 66, 100, 2);
lot('gate', 80, 24, 112, 46, 2, 5.2, 3);
for (const [x, z, east, south, floors] of [
  [80, 50, 94, 56, 1],
  [98, 50, 112, 56, 1],
  [128, 8, 146, 28, 3],
  [150, 8, 162, 24, 2],
  [166, 12, 184, 28, 3],
  [134, 32, 148, 42, 2],
  [152, 28, 162, 44, 3],
  [166, 32, 188, 46, 2],
  [144, 48, 160, 56, 1],
  [164, 50, 184, 62, 2],
])
  lot('shop', x, z, east, south, floors);
lot('loft', 6, 126, 18, 146, 3);
lot('loft', 22, 126, 36, 148, 2);
lot('loft', 8, 154, 32, 172, 2);
lot('library', 40, 128, 58, 154, 2, 7.2, 4.2);
lot('loft', 38, 160, 56, 172, 1);
lot('loft', 60, 154, 66, 172, 2);
lot('studio', 78, 122, 114, 156, 3, 5.2, 1.4);
lot('cannery', 124, 72, 146, 104, 2, 4.8, 1.6);
lot('loft', 134, 128, 158, 144, 2);
lot('fish', 128, 148, 154, 158, 2, 4.2);
lot('sail', 128, 162, 146, 174, 1);
lot('bell', 82, 74, 110, 102, 2, 5.2, 27.6);

export type FaceSide = 'north' | 'south' | 'east' | 'west';
export interface CommercialLot {
  id: number;
  purpose: string;
  x: number;
  z: number;
  east: number;
  south: number;
  base: number;
  floors: number;
}

export const FACE_SIDES: readonly FaceSide[] = ['south', 'north', 'east', 'west'];

/** Window bays of one lot face in metres from the lot corner on the street viewer's left. */
export interface FaceLayout {
  side: FaceSide;
  /** Corner to corner along the face. */
  length: number;
  bays: Array<{ centre: number; half: number }>;
  /** Bay holding the street door at ground level. */
  entry: number;
}

/** South end of a commercial lot's stair landing, metres from its north line. */
const STAIR_END_M = 7.6;

/**
 * Bays of a face, laid out in the face's own frame so the shell behind it and a template shared by
 * the opposite face (turned half a turn) agree cell for cell.
 */
export function faceLayout(lot: CommercialLot, side: FaceSide): FaceLayout {
  const length = side === 'north' || side === 'south' ? lot.east - lot.x : lot.south - lot.z;
  const count = Math.max(2, Math.floor(length / 3));
  const bays = Array.from({ length: count }, (_, i) => ({
    centre: snap(((i + 0.5) * length) / count),
    half: snap(length / count / 2 - 0.6),
  }));
  let entry = Math.floor(count / 2);
  // A deep lot's stair climbs along its west wall from 1.8 m to 7.6 m: the west door opens past it.
  // Without a fire escape over the east alley, the east door takes the same bay counted from its own
  // corner, so the two side faces stay one template turned half a turn.
  const fireEscape = lot.purpose === 'shop' && lot.floors > 1;
  const turned = side === 'west' || (side === 'east' && !fireEscape);
  if (turned && lot.south - lot.z >= 10 && bays[entry].centre - 1.2 < STAIR_END_M) {
    const clear = bays.findIndex(({ centre }) => centre - 1.2 >= STAIR_END_M);
    entry = clear >= 0 ? clear : count - 1;
  }
  return { side, length, bays, entry };
}

/** Survey coordinate along the face axis of face-frame distance `u`. */
export function alongFace(lot: CommercialLot, side: FaceSide, u: number): number {
  switch (side) {
    case 'south':
      return lot.x + u;
    case 'north':
      return lot.east - u;
    case 'east':
      return lot.south - u;
    default:
      return lot.z + u;
  }
}

/** A short industrial lot needs its west doorway beyond the stair landing. */
export function industrialEntry(lot: Parcel, west: boolean, count: number) {
  const middle = Math.floor(count / 2);
  if (!west || !['loft', 'fish', 'sail'].includes(lot.purpose)) return middle;
  const spacing = (lot.south - lot.z) / count;
  return Math.min(count - 1, Math.max(middle, Math.ceil((STAIR_END_M + 1) / spacing - 0.5)));
}

// Cut or raise each approach on the street lattice. Both the grade exclusions and movement
// sample these same treads. On a steep cross street, continue until both jambs meet grade.
const approaches = new Map<number, number>();
const approachKey = (x: number, z: number) => Math.floor(z * 5) * 1024 + Math.floor(x * 5);
export const approachHeight = (x: number, z: number) => approaches.get(approachKey(x, z));
for (const lot of parcels) {
  const industrial = ['loft', 'fish', 'sail'].includes(lot.purpose);
  if (!industrial && !['bakery', 'gallery', 'shop'].includes(lot.purpose)) continue;
  for (const side of FACE_SIDES) {
    const layout = faceLayout(lot, side);
    if (industrial && (side !== 'west' || street(lot.x) <= lot.base)) continue;
    const entry = industrial ? industrialEntry(lot, true, layout.bays.length) : layout.entry;
    const at = alongFace(lot, side, layout.bays[entry].centre);
    const parallel = side === 'east' || side === 'west';
    const edge = side === 'west' ? lot.x : side === 'east' ? lot.east : side === 'south' ? lot.south : lot.z;
    const sign = side === 'west' || side === 'north' ? -1 : 1;
    for (let row = 0; row < 18; row++) {
      const outward = edge + sign * (row + 0.5) / 5;
      const rise = Math.max(0, row - 1) * (industrial ? 0.4 : 0.2);
      let joined = true;
      for (let column = -7; column < 7; column++) {
        const along = at + (column + 0.5) / 5;
        const x = parallel ? outward : along, z = parallel ? along : outward;
        const grade = snap(street(x));
        const top = snap(Math.max(lot.base - rise, Math.min(lot.base + rise, grade)));
        if (top !== grade) joined = false;
        approaches.set(approachKey(x, z), top);
      }
      if (joined) break;
    }
  }
}

// Retain a level floor on the uphill side of a cut, leaving a stepped plinth downhill.
const cuts = Array.from({ length: 896 }, (_, row) => {
  const z = (row + 0.5) / 5;
  return parcels.filter((lot) => z >= lot.z && z < lot.south);
});
export function surfaceElevation(x: number, z: number) {
  const approach = approachHeight(x, z);
  if (approach !== undefined) return approach;
  const grade = substrate(x, z);
  const lot = cuts[Math.floor(z * 5)]?.find((lot) => x >= lot.x && x < lot.east);
  return lot ? Math.min(lot.base, grade) : grade;
}
