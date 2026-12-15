import { VoxelMat, type Vec3 } from '../../shared/v4_protocol';
import { VoxelVolume } from '../../voxel/sculpt';
import type { RumbleV4Renderer } from '../../render/v4/renderer';
import { point } from '../../voxel/city_survey';

/**
 * Outside the play boundary each horizon block is one 20 cm massing volume (granite podium and the
 * buildings on it) with a 1/15 m street wall in front of it, the side that faces the city. All blocks
 * share the two volumes, so the horizon costs two meshes and two rows per block.
 */
export function extendCityView(renderer: RumbleV4Renderer) {
  const bay = new VoxelVolume(960, 1, 960, 0.2);
  bay.data.fill(VoxelMat.WaterBay);
  for (const [x, z] of [
    [0, 0],
    [192, 0],
    [0, 192],
    [192, 192],
    [-192, 0],
    [-192, 192],
  ]) {
    renderer.addVoxelEntity(bay, { position: [x, -1.42, z], castsShadow: false });
  }
  const massing = horizonMassing();
  const street = horizonStreetWall();
  function place(position: Vec3, yaw: number) {
    const rotation: [number, number, number, number] = [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
    renderer.addVoxelEntity(massing, { position: [position[0], position[1] - PODIUM_M, position[2]], rotation, castsShadow: false });
    // The street wall's back cell sits one cell inside the massing's front face.
    const front = HORIZON_DEPTH_M / 2;
    renderer.addVoxelEntity(street, {
      position: [position[0] + front * Math.sin(yaw), position[1], position[2] + front * Math.cos(yaw)],
      pivot: [street.sx / 2, STREET_WALL_BELOW_M * FINE, 1],
      rotation,
      castsShadow: false,
    });
  }
  // Every block turns its street wall toward the city.
  for (let i = 0; i < 3; i++) {
    place(point(30 + 60 * i, i === 0 ? 10 : 4.8, -12), 0);
    place(point(-12, 13.8, 29 + 60 * i), Math.PI / 2);
  }
  place(point(30, 10, 191.2), Math.PI);
  place(point(90, 4.8, 191.2), Math.PI);
  place(point(204, 2.4, 30), -Math.PI / 2);
}

const FINE = 15;
const PODIUM_M = 15.6;
const HORIZON_DEPTH_M = 24;
const STREET_WALL_BELOW_M = 2;
/** Eight buildings of 7.6 and 7.4 m across each 60 m block: storeys above the shopfront, wall colour, fire escape. */
const LOTS: { width: number; storeys: number; colour: number; escape: boolean; pediment: boolean }[] = [
  { width: 7.6, storeys: 3, colour: VoxelMat.PlasterMint, escape: false, pediment: true },
  { width: 7.4, storeys: 2, colour: VoxelMat.PlasterOchre, escape: true, pediment: false },
  { width: 7.6, storeys: 3, colour: VoxelMat.PlasterCream, escape: false, pediment: false },
  { width: 7.4, storeys: 2, colour: VoxelMat.PlasterCoral, escape: false, pediment: true },
  { width: 7.6, storeys: 3, colour: VoxelMat.PlasterSlate, escape: true, pediment: false },
  { width: 7.4, storeys: 3, colour: VoxelMat.PlasterTerracotta, escape: false, pediment: true },
  { width: 7.6, storeys: 2, colour: VoxelMat.PlasterMint, escape: false, pediment: false },
  { width: 7.4, storeys: 3, colour: VoxelMat.PlasterCream, escape: true, pediment: false },
];
const SHOPFRONT_M = 4.6;
const STOREY_M = 3.4;
/** Height of a building's cornice top above the street, metres. */
const cornice = (storeys: number) => SHOPFRONT_M + STOREY_M * storeys + 1.2;

/** Tar and gravel on alternate lots, pale membrane on the others, each with a walkway of pavers to
 * the bulkhead and seams every two metres. */
function roofCover(lot: number, rx: number, z: number) {
  const tar = lot % 2 === 0;
  if (rx >= 11 && rx < 14 && z < 40) return tar ? VoxelMat.Sidewalk : VoxelMat.RoofSlate;
  if (z % 10 === 0) return tar ? VoxelMat.MetalGunmetal : VoxelMat.Sidewalk;
  return tar ? VoxelMat.RoofSlate : VoxelMat.Sidewalk;
}

function hash(a: number, b: number, c: number) {
  const n = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453;
  return n - Math.floor(n);
}

/** 20 cm massing: a rusticated granite podium, then each building's walls with sash windows on the
 * sides and back, a parapet and roof furniture. The street side is covered by the street wall. */
function horizonMassing() {
  const sx = 298,
    sy = Math.round((PODIUM_M + cornice(3)) * 5),
    sz = HORIZON_DEPTH_M * 5;
  const volume = new VoxelVolume(sx, sy, sz, 0.2);
  const { data } = volume;
  const podium = PODIUM_M * 5;
  const set = (x: number, y: number, z: number, m: number) => (data[x + sx * (y + sy * z)] = m);
  let start = -1;
  for (const [n, lot] of LOTS.entries()) {
    const x0 = Math.max(0, start),
      x1 = Math.min(sx, Math.round(start + lot.width * 5));
    start += lot.width * 5;
    const top = podium + Math.round((cornice(lot.storeys) - 0.8) * 5);
    for (let z = 0; z < sz; z++)
      for (let x = x0; x < x1; x++) {
        const shell = x === 0 || x === sx - 1 || z === 0 || z === sz - 1;
        const along = x === 0 || x === sx - 1 ? z : x;
        for (let y = 0; y < top; y++) {
          let m: number = VoxelMat.TransamericaStone;
          if (y < podium) {
            // Rusticated courses, with arched vaults on the bay sides.
            if (shell && y % 4 === 3) m = VoxelMat.Sidewalk;
            const bay = along % 30;
            if (shell && y < podium - 8 && y > 6 && bay > 9 && bay < 21 && Math.hypot(bay - 15, Math.max(0, y - (podium - 20))) < 6) m = VoxelMat.DummyBlack;
          } else {
            m = lot.colour;
            const level = y - podium;
            const storey = Math.floor((level - SHOPFRONT_M * 5) / (STOREY_M * 5));
            const inStorey = (level - SHOPFRONT_M * 5) % (STOREY_M * 5);
            if (shell && level >= SHOPFRONT_M * 5 && storey < lot.storeys && inStorey >= 4 && inStorey < 14 && along % 9 >= 3 && along % 9 < 7)
              m = hash(along, y >> 3, lot.colour) < 0.2 ? VoxelMat.GlassWarmLit : VoxelMat.GlassDark;
            if (shell && level < SHOPFRONT_M * 5) m = level < 3 ? VoxelMat.TransamericaStone : along % 12 < 9 && level < 18 ? VoxelMat.GlassDark : VoxelMat.WoodPlank;
            if (y >= top - 2 && shell) m = VoxelMat.WoodTrim;
            if (y === top - 1 && !shell && x > x0 && x < x1 - 1 && z > 0 && z < sz - 1) m = roofCover(n, x - x0, z);
          }
          set(x, y, z, m);
        }
        // Parapet ring, a light well, a skylight, a rooftop bulkhead and a water tank on some roofs.
        const edge = x === x0 || x === x1 - 1 || z === 0 || z === sz - 1;
        if (edge) set(x, top, z, VoxelMat.WoodTrim);
        const rx = x - x0,
          lotWidth = x1 - x0;
        if (rx >= lotWidth - 10 && rx < lotWidth - 1 && z >= 24 && z < 38)
          for (let y = top - 10; y < top; y++) set(x, y, z, y === top - 10 ? VoxelMat.RoofSlate : 0);
        if (rx >= 6 && rx < lotWidth - 14 && z >= 62 && z < 74)
          set(x, top, z, rx === 6 || rx === lotWidth - 15 || z === 62 || z === 73 || (z - 62) % 4 === 0 ? VoxelMat.MetalGunmetal : VoxelMat.GlassDark);
        const bulkhead = rx >= 8 && rx < 18 && z >= 40 && z < 52;
        if (bulkhead) for (let y = top; y < top + 12; y++) set(x, y, z, y > top + 10 ? VoxelMat.MetalGunmetal : VoxelMat.BrickRed);
        if (lot.storeys === 3 && Math.hypot(rx - 24, z - 80) < 5)
          for (let y = top; y < Math.min(sy, top + 22); y++) {
            const r = Math.hypot(rx - 24, z - 80);
            if (y < top + 8 ? Math.abs(rx - 24) > 3 && Math.abs(z - 80) > 3 ? false : (rx - 24) % 3 === 0 || (z - 80) % 3 === 0 : r < 4.6)
              set(x, y, z, y < top + 8 ? VoxelMat.MetalGunmetal : y > top + 19 ? VoxelMat.WoodPlank : (y - top) % 4 === 0 ? VoxelMat.MetalGunmetal : VoxelMat.WoodStud);
          }
      }
  }
  return volume;
}

/** The street side of a horizon block at 1/15 m: granite base, cast-iron shopfronts with transoms and
 * signboards, canted bay windows, hooded sash windows, bracketed cornices, pediments and fire escapes. */
function horizonStreetWall() {
  const sx = 60 * FINE,
    sy = (STREET_WALL_BELOW_M + cornice(3) + 0.8) * FINE,
    sz = 15;
  const volume = new VoxelVolume(sx, Math.round(sy), sz, 1 / FINE);
  const { data } = volume;
  const height = volume.sy;
  const base = STREET_WALL_BELOW_M * FINE;
  const set = (x: number, y: number, z: number, m: number) => {
    if (x >= 0 && x < sx && y >= 0 && y < height && z >= 0 && z < sz) data[x + sx * (y + height * z)] = m;
  };
  /** Fill depth cells 0..front-1 at (x, y). */
  const column = (x: number, y: number, front: number, m: number) => {
    for (let z = 0; z < Math.min(front, sz); z++) set(x, y, z, m);
  };
  const trim = VoxelMat.WoodTrim,
    iron = VoxelMat.DummyBlack,
    glass = VoxelMat.GlassDark,
    lit = VoxelMat.GlassWarmLit,
    wood = VoxelMat.WoodPlank,
    stone = VoxelMat.TransamericaStone;
  let start = 0;
  LOTS.forEach((lot, n) => {
    const w = Math.round(lot.width * FINE),
      x0 = start;
    start += w;
    const top = Math.round(cornice(lot.storeys) * FINE);
    const bay = Math.round(w * 0.62),
      flat = Math.round(w * 0.2);
    for (let i = 0; i < w; i++) {
      const x = x0 + i;
      const pier = i < 6 || i >= w - 6 || Math.abs(i - w / 2 + 14) < 3;
      for (let j = 0; j < base + top + (lot.pediment ? 12 : 0); j++) {
        const level = j - base;
        let front = 4,
          m: number = lot.colour;
        if (level < 0) {
          // Granite base course.
          front = j % 9 === 8 || i % 18 === 0 ? 5 : 6;
          m = j % 9 === 8 ? VoxelMat.Sidewalk : stone;
        } else if (level < SHOPFRONT_M * FINE) {
          // Cast-iron shopfront.
          if (pier) [front, m] = [level < 6 ? 7 : level > 62 ? 8 : 6, iron];
          else if (level < 9) [front, m] = [5, i % 12 === 0 ? trim : wood];
          else if (level < 51) {
            const door = i >= 10 && i < 28;
            if (door) [front, m] = level < 45 ? [1, level > 21 && i > 12 && i < 26 ? glass : wood] : [2, trim];
            else [front, m] = i % 20 === 0 ? [3, iron] : [2, hash(x, n, 3) < 0.3 ? lit : glass];
          } else if (level < 60) [front, m] = i % 8 === 0 || level === 51 ? [4, iron] : [3, glass];
          else [front, m] = level === 60 || level === 68 ? [7, trim] : [6, Math.abs(level - 64) < 2 && i % 4 < 3 && i > 30 && i < w - 30 ? trim : VoxelMat.WoodPlank];
        } else if (level < top - 18) {
          const floor = Math.floor((level - SHOPFRONT_M * FINE) / (STOREY_M * FINE));
          const inFloor = (level - SHOPFRONT_M * FINE) % (STOREY_M * FINE);
          // Belt course between storeys.
          if (inFloor < 3) [front, m] = [inFloor === 1 ? 6 : 5, trim];
          // Hooded sash window to the left.
          const fi = i - flat;
          if (fi >= -2 && fi < 19 && inFloor >= 10 && inFloor < 46) {
            if (fi < 0 || fi >= 17 || inFloor < 12 || inFloor >= 44) [front, m] = [6, trim];
            else [front, m] = inFloor === 28 || fi === 8 ? [4, trim] : [2, hash(x, floor, 7) < 0.25 ? lit : glass];
          }
          if (fi >= -4 && fi < 21 && inFloor >= 46 && inFloor < 50) [front, m] = [inFloor > 47 ? 8 : 7, trim];
          if (fi >= -3 && fi < 20 && inFloor >= 8 && inFloor < 10) [front, m] = [7, trim];
          // Canted bay: a 1.8 m front face projecting 0.6 m, angled sides back to the wall.
          const bi = Math.abs(i - bay);
          if (bi < 23) {
            const depth = bi < 14 ? 13 : 13 - (bi - 13);
            const face = bi < 14 ? i - bay + 13 : bi - 13;
            let bm: number = lot.colour,
              bf = depth;
            const window = inFloor >= 10 && inFloor < 44 && (bi < 12 || (bi > 15 && bi < 21));
            if (window) {
              const edge = inFloor < 12 || inFloor >= 42 || (bi < 14 && (face < 2 || face > 24));
              bm = edge ? trim : inFloor === 27 ? trim : hash(x, floor, 11) < 0.25 ? lit : glass;
              bf = edge ? depth : depth - 1;
            }
            if (inFloor < 4 || inFloor >= 50) bm = trim;
            if (bi >= 22 || (bi === 13 || bi === 14)) bm = trim;
            [front, m] = [bf, bm];
          }
          // Fire escape: landings at every storey, railings, a drop ladder.
          if (lot.escape && fi >= -6 && fi < 23) {
            if (inFloor < 2) [front, m] = [14, iron];
            else if (inFloor < 16 && (fi === -6 || fi === 22)) column(x, j, 14, iron);
            else if ((inFloor === 15 || inFloor === 8) && front < 14) for (let z = 13; z < 14; z++) set(x, j, z, iron);
            if (fi === 2 && inFloor >= 2) set(x, j, 12, iron);
          }
        } else if (level < top) {
          // Bracketed cornice and parapet.
          const c = level - (top - 18);
          if (c < 3) [front, m] = [5, trim];
          else if (c < 8) [front, m] = [i % 9 < 2 ? 10 : 6, i % 9 < 2 ? trim : lot.colour];
          else if (c < 10) [front, m] = [i % 3 === 0 ? 9 : 10, trim];
          else if (c < 12) [front, m] = [12, trim];
          else if (c < 16) [front, m] = [4, lot.colour];
          else [front, m] = [6, trim];
        } else {
          // Pediment over the parapet.
          const p = level - top;
          const half = w / 2 - 8;
          const reach = half * (1 - p / 12);
          if (Math.abs(i - w / 2) > reach) continue;
          [front, m] = Math.abs(i - w / 2) > reach - 3 || p < 2 ? [6, trim] : [4, lot.colour];
        }
        column(x, j, front, m);
      }
    }
  });
  return volume;
}

/** Turbulent water column with a dense core and a spray of detached outer droplets. */
export function jetVolume() {
  const volume = new VoxelVolume(16, 150, 16, 0.1);
  for (let y = 0; y < 150; y++) {
    const radius = 1.8 + (2 * y) / 150;
    for (let i = -7; i <= 7; i++)
      for (let j = -7; j <= 7; j++) {
        const distance = Math.hypot(i + 0.4 * Math.sin(y * 0.31), j + 0.3 * Math.cos(y * 0.28));
        const noise = Math.abs(Math.sin(i * 41 + y * 13 + j * 22) * 1547) % 1;
        if (distance < radius + noise || (noise > 0.94 && distance < radius * 2)) {
          volume.setVoxel(i + 8, y, j + 8, noise > 0.75 ? VoxelMat.TransamericaStone : VoxelMat.WaterBay);
        }
      }
  }
  return volume;
}
