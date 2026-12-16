import { VoxelMat as Material } from '../shared/v4_protocol';
import type { HeroVoxelAsset } from './assets';
import { VoxelVolume } from './sculpt';

export function buildBlastCanister(): HeroVoxelAsset {
  const volume = new VoxelVolume(22, 38, 22, 0.02);
  for (let z = 0; z < 22; z++) for (let x = 0; x < 22; x++) {
    const u = x - 10.5, v = z - 10.5;
    const radius = Math.hypot(u, v);
    for (let y = 0; y < 38; y++) {
      const rim = y < 2 || y === 5 || y === 25;
      const width = rim ? 11 : y < 27 ? 10 : [9.8, 9, 8, 6.8, 5, 3.5][y - 27];
      if (y < 33 && radius <= width) {
        let material = y < 2 ? Material.MetalGunmetal : Material.CableCarVermilion;
        if (y >= 17 && y <= 21) {
          const chevron = Math.abs(Math.round(Math.atan2(u, v) * 10) + (21 - y)) % 8;
          material = chevron < 2 ? Material.BrickRed : Material.TransamericaStone;
        }
        if (y >= 8 && y <= 14 && Math.abs(u) + Math.abs(y - 11) < 4) material = Material.CableCarCream;
        if (Math.abs(u) < 1 && (y === 10 || y === 11 || y === 13)) material = Material.DummyBlack;
        volume.setVoxel(x, y, z, material);
      }
      if (y >= 33 && (radius < 2 || (y < 36 && Math.abs(u) < 2 && v > 0 && v < 5)
        || (y >= 36 && radius < 5 && (radius >= 3.6 || Math.min(Math.abs(u), Math.abs(v)) < 1)))) {
        volume.setVoxel(x, y, z, v > 3.5 && y === 34 ? Material.MetalGunmetal : Material.MetalBrass);
      }
    }
  }
  return { name: 'Blast Canister', volume, pivot: [11, 19, 11] };
}

/** Six braced timber crates on three skids. The steel binding runs over the top. */
export function buildCargoLoad(): HeroVoxelAsset {
  const volume = new VoxelVolume(40, 30, 60, 0.04);
  for (let z = 0; z < 60; z++) for (let x = 0; x < 40; x++) for (let y = 0; y < 30; y++) {
    const u = x % 20, v = z % 20;
    if (y < 5) {
      if (y === 4 || y === 0 || x < 4 || x >= 36 || Math.abs(x - 19.5) < 2) volume.setVoxel(x, y, z, y === 4 ? Material.WoodStud : Material.WoodPlank);
      continue;
    }
    const edge = Math.min(u, v, 19 - u, 19 - v);
    const brace = Math.abs((y - 6) * 0.8 - (u === 0 || u === 19 ? v : u)) < 1.5;
    const frame = (u < 2 || u > 17) && (v < 2 || v > 17) || y <= 6 || y >= 27;
    const band = (v === 9 || v === 10) && (x === 0 || x === 39 || y === 29);
    if (band) volume.setVoxel(x, y, z, Material.MetalGunmetal);
    else if (y < 29 && (edge > 0 || brace || frame)) {
      const label = u >= 6 && u <= 12 && y >= 16 && y < 21 && (z === 1 || z === 58);
      volume.setVoxel(x, y, z, label ? Material.WoodTrim : frame || brace ? Material.WoodStud : y % 5 === 2 ? Material.BrickRed : Material.WoodPlank);
    }
  }
  return { name: 'Cargo pallet', volume, pivot: [20, 15, 30] };
}

export function buildHoist(): HeroVoxelAsset {
  const volume = new VoxelVolume(20, 80, 20, 0.04);
  for (let y = 0; y < 80; y++) for (let z = 0; z < 20; z++) for (let x = 0; x < 20; x++) {
    const u = Math.abs(x - 9.5), v = Math.abs(z - 9.5);
    const block = y < 15 && u < 7 && v < 5;
    if (block || (u >= 3 && u < 5 && v < 1)) volume.setVoxel(x, y, z, block ? (y % 7 < 2 ? Material.DummyBlack : Material.MetalBrass) : Material.MetalGunmetal);
  }
  return { name: 'Shackle', volume, pivot: [10, 0, 10] };
}

export function buildLoadShadow(): HeroVoxelAsset {
  const volume = new VoxelVolume(80, 1, 120, 0.02);
  for (let z = 0; z < 120; z++) for (let x = 0; x < 80; x++) {
    const dx = Math.min(x, 79 - x), dz = Math.min(z, 119 - z);
    const stripe = Math.min(dx, dz) < 5 && (x + z) % 14 < 7;
    volume.setVoxel(x, 0, z, stripe ? Material.MetalBrass : Material.DummyBlack);
  }
  return { name: 'Drop footprint', volume, pivot: [40, 0, 60] };
}

export function buildVentJet(height: number): HeroVoxelAsset {
  const volume = new VoxelVolume(16, height, 12, 0.04);
  for (let y = 0; y < height; y++) for (let z = 0; z < 12; z++) for (let x = 0; x < 16; x++) {
    const width = 1.25 + y * 0.12;
    const distance = Math.hypot(x - 2 - Math.min(10, y * 0.85), z - 5 + Math.sin(y * 0.7));
    if (distance < width && (y < height - 7 || (x * 7 + y * 5 + z * 13) % 10 > y - height + 7))
      volume.setVoxel(x, y, z, y < 3 ? Material.EmberAmber : y < height * 0.6 ? Material.TransamericaStone : Material.PlasterSlate);
  }
  return { name: 'Battery vent', volume, pivot: [0, 0, 6] };
}
