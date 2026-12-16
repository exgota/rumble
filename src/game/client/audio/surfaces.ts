import { VoxelMat, type Vec3 } from '../../../shared/v4_protocol';
import { VoxelWorld } from '../../../voxel/world';
import { simulationMaterial, type SharedVoxelStore } from '../../city/shared_voxel_store';

export function materialCue(material: number) {
  switch (material) {
    case VoxelMat.BrickRed: case VoxelMat.BrickWarm: return 'brick';
    case VoxelMat.GlassDark: case VoxelMat.GlassWarmLit: case VoxelMat.TransamericaGlass: case VoxelMat.CybercabGlass: return 'glass';
    case VoxelMat.WoodTrim: case VoxelMat.WoodStud: case VoxelMat.WoodPlank: return 'wood';
    case VoxelMat.SteelRail: case VoxelMat.MetalBrass: case VoxelMat.MetalGunmetal: case VoxelMat.CybercabGold: return 'steel';
    case VoxelMat.Asphalt: case VoxelMat.WetAsphalt: case VoxelMat.LaneYellow: return 'asphalt';
    case VoxelMat.WaterBay: return 'splash';
    default: return 'stone';
  }
}

export function ground(store: SharedVoxelStore, [x, y, z]: Vec3) {
  if (store.craterDepthAt(x, z) > 0.08) return 'rubble';
  // Analytic street collision omits ground voxels. Sample the visible deck for the actual finish.
  for (const depth of [0.06, 0.24, 0.43]) {
    const cell = VoxelWorld.toVoxel(x, y - depth, z);
    const material = store.material(...cell) || simulationMaterial(store.world.get(...cell));
    if (material) return materialCue(material);
  }
  return 'stone';
}

export function contact(store: SharedVoxelStore, from: Vec3, to: Vec3) {
  const [x, y, z] = to;
  const length = Math.hypot(x - from[0], y - from[1], z - from[2]) || 1;
  const cell = VoxelWorld.toVoxel(x + (x - from[0]) * 0.04 / length, y + (y - from[1]) * 0.04 / length, z + (z - from[2]) * 0.04 / length);
  // The hit may already have removed the struck cell before the event queue drains.
  return materialCue(store.material(...cell) || store.pristineMaterial(...cell) || simulationMaterial(store.world.get(...cell)));
}
