/**
 * Seeded randomness, integer spatial noise, and state hashing for the v4 simulation.
 * Nothing here reads wall-clock time or Math.random, so replays are bit-identical.
 */

/** Mulberry32 pseudo-random generator. */
export class DeterministicRandom {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0 || 0x9e3779b9;
  }

  next() {
    let t = (this.state = (this.state + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  range(low: number, high: number) {
    return low + (high - low) * this.next();
  }

  integer(count: number) {
    return Math.floor(this.next() * count) % count;
  }
}

/** Integer lattice hash in [0, 1). Used for jagged crater edges and deterministic spread. */
export function hashUnit3(x: number, y: number, z: number, seed: number) {
  let h = (seed ^ 0x27d4eb2d) >>> 0;
  h = Math.imul(h ^ (x | 0), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13) ^ (y | 0), 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 16) ^ (z | 0), 0x27d4eb2f);
  h ^= h >>> 15;
  h = Math.imul(h, 0x165667b1);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

export function hashUnit1(value: number, seed: number) {
  return hashUnit3(value, 0x51ed, 0x2f1, seed);
}

/**
 * Two-lane FNV-1a hash over the exact IEEE-754 bits of the state, so any
 * last-bit drift between runs or render cadences changes the digest.
 */
export class StateHasher {
  private laneA = 0x811c9dc5;
  private laneB = 0x01000193 ^ 0x5bd1e995;
  private readonly scratch = new DataView(new ArrayBuffer(8));

  reset() {
    this.laneA = 0x811c9dc5;
    this.laneB = 0x01000193 ^ 0x5bd1e995;
  }

  private byte(value: number) {
    this.laneA = Math.imul(this.laneA ^ value, 0x01000193) >>> 0;
    this.laneB = Math.imul(this.laneB ^ value ^ 0xa5, 0x01000193) >>> 0;
  }

  addNumber(value: number) {
    // Canonicalize -0 so that it hashes like +0, and keep NaN observable.
    this.scratch.setFloat64(0, value === 0 ? 0 : value);
    for (let index = 0; index < 8; index++) this.byte(this.scratch.getUint8(index));
  }

  addInteger(value: number) {
    const v = value | 0;
    this.byte(v & 255);
    this.byte((v >>> 8) & 255);
    this.byte((v >>> 16) & 255);
    this.byte((v >>> 24) & 255);
  }

  addBoolean(value: boolean) {
    this.byte(value ? 1 : 0);
  }

  addString(value: string) {
    for (let index = 0; index < value.length; index++) this.addInteger(value.charCodeAt(index));
  }

  addVec3(value: readonly number[]) {
    for (let index = 0; index < value.length; index++) this.addNumber(value[index]);
  }

  digest() {
    return this.laneA.toString(16).padStart(8, '0') + this.laneB.toString(16).padStart(8, '0');
  }
}
