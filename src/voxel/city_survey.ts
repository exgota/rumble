/** Bell Exchange. Survey metres from the north-west corner. Y is the engine datum. */
import type { Vec3 } from '../shared/v4_protocol.ts';

export const WIDTH = 192;
export const DEPTH = 179.2;
export const ORIGIN_X = -96;
export const ORIGIN_Z = -105.6;
export const point = (x: number, y: number, z: number): Vec3 => [x + ORIGIN_X, y, z + ORIGIN_Z];
export const snap = (metres: number) => Math.round(metres * 5) / 5;
export const street = (x: number) => 5.2 + Math.max(0, Math.min(50, 60 - x)) * 0.18 - Math.min(24, Math.max(0, x - 132)) * 0.1;
export const shoreline = (z: number) => (z < 60 ? WIDTH : z < 74 ? 160 + ((74 - z) * 32) / 14 : Math.max(148, Math.min(160, 316 - z)));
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

export const tramCircuit = new TransitCircuit(circuit(12, 64, 154, 112, 96, 6, false));
export const cabCircuit = new TransitCircuit(circuit(10, 72, 166, 120, 88, 5.2, true));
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
lot('library', 40, 128, 58, 154, 2, 7.2, 2);
lot('loft', 38, 160, 56, 172, 1);
lot('loft', 60, 154, 66, 172, 2);
lot('studio', 78, 122, 114, 156, 3, 5.2, 1.4);
lot('cannery', 124, 72, 146, 104, 2, 4.8, 1.6);
lot('loft', 134, 128, 158, 144, 2);
lot('fish', 128, 148, 154, 158, 2, 4.2);
lot('sail', 128, 162, 146, 174, 1);
lot('bell', 82, 74, 110, 102, 2, 5.2, 27.6);

// Retain a level floor on the uphill side of a cut, leaving a stepped plinth downhill.
const cuts = Array.from({ length: 896 }, (_, row) => {
  const z = (row + 0.5) / 5;
  return parcels.filter((lot) => z >= lot.z && z < lot.south);
});
export function surfaceElevation(x: number, z: number) {
  const grade = substrate(x, z);
  const lot = cuts[Math.floor(z * 5)]?.find((lot) => x >= lot.x && x < lot.east);
  return lot ? Math.min(lot.base, grade) : grade;
}
