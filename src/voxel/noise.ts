/** Deterministic hashing, RNG and value noise for procedural voxel generation and carving. */

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Integer hash of 3 ints + seed to [0, 1). */
export function hash3(x: number, y: number, z: number, seed = 0): number {
  let h = (Math.imul(x | 0, 0x8da6b343) ^ Math.imul(y | 0, 0xd8163841) ^ Math.imul(z | 0, 0xcb1ab31f) ^ Math.imul(seed | 0, 0x27d4eb2d)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

export function hash2(x: number, y: number, seed = 0): number {
  return hash3(x, y, 0x5bd1e995, seed);
}

const smooth = (t: number): number => t * t * (3 - 2 * t);

const hash3SeedTerm = (x: number, y: number, z: number, seedTerm: number): number => {
  let h = (Math.imul(x | 0, 0x8da6b343) ^ Math.imul(y | 0, 0xd8163841) ^ Math.imul(z | 0, 0xcb1ab31f) ^ seedTerm) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
};

/** Trilinear value noise in [0, 1). */
export function valueNoise3(x: number, y: number, z: number, seed = 0): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const zi = Math.floor(z);
  const xf = smooth(x - xi);
  const yf = smooth(y - yi);
  const zf = smooth(z - zi);
  // Fold the seed's multiplicative term out of the eight corner hashes; bit-identical to hash3.
  const seedTerm = Math.imul(seed | 0, 0x27d4eb2d);
  const c000 = hash3SeedTerm(xi, yi, zi, seedTerm);
  const c100 = hash3SeedTerm(xi + 1, yi, zi, seedTerm);
  const c010 = hash3SeedTerm(xi, yi + 1, zi, seedTerm);
  const c110 = hash3SeedTerm(xi + 1, yi + 1, zi, seedTerm);
  const c001 = hash3SeedTerm(xi, yi, zi + 1, seedTerm);
  const c101 = hash3SeedTerm(xi + 1, yi, zi + 1, seedTerm);
  const c011 = hash3SeedTerm(xi, yi + 1, zi + 1, seedTerm);
  const c111 = hash3SeedTerm(xi + 1, yi + 1, zi + 1, seedTerm);
  const x00 = c000 + (c100 - c000) * xf;
  const x10 = c010 + (c110 - c010) * xf;
  const x01 = c001 + (c101 - c001) * xf;
  const x11 = c011 + (c111 - c011) * xf;
  const y0 = x00 + (x10 - x00) * yf;
  const y1 = x01 + (x11 - x01) * yf;
  return y0 + (y1 - y0) * zf;
}

/** Fractal value noise in [0, 1). */
export function fbm3(x: number, y: number, z: number, octaves = 3, seed = 0): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let f = 1;
  for (let o = 0; o < octaves; o++) {
    sum += valueNoise3(x * f, y * f, z * f, seed + o * 101) * amp;
    norm += amp;
    amp *= 0.5;
    f *= 2.03;
  }
  return sum / norm;
}
