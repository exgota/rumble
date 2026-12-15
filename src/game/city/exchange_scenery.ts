import { VoxelMat, type Vec3 } from '../../shared/v4_protocol';
import { VoxelVolume } from '../../voxel/sculpt';
import type { VoxelWorld } from '../../voxel/world';
import type { RumbleV4Renderer } from '../../render/v4/renderer';
import { point, street } from '../../voxel/city_survey';

/** Outside the play boundary the horizon reuses the actual hollow shop blocks.
 * Solid curbs and retaining walls continue down to the waterline. */
export function extendCityView(renderer: RumbleV4Renderer, world: VoxelWorld) {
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
  function block(x: number, z: number, width: number, depth: number) {
    const volume = new VoxelVolume(width * 5, 84, depth * 5, 0.2);
    for (let k = 0; k < volume.sz; k++)
      for (let i = 0; i < volume.sx; i++) {
        const first = Math.round(street(x + i / 5) * 5) + 18;
        for (let j = 0; j < volume.sy; j++) {
          let material = j < 2 ? VoxelMat.Sidewalk : world.get(x * 5 + i, first + j, z * 5 + 32 + k);
          if (material === VoxelMat.CableCarVermilion) material = i < 110 ? VoxelMat.WoodPlank : i < 175 ? VoxelMat.PlasterSlate : VoxelMat.PlasterCream;
          if (material) volume.setVoxel(i, j, k, material);
        }
      }
    return volume;
  }
  const shops = block(126, 6, 60, 24);
  const foundation = new VoxelVolume(300, 78, 120, 0.2);
  for (let z = 0; z < 120; z++)
    for (let x = 0; x < 300; x++) {
      if (z !== 0 && z !== 119 && x !== 0 && x !== 299) continue;
      for (let y = 0; y < 78; y++) foundation.setVoxel(x, y, z, VoxelMat.BrickWarm);
    }
  function place(position: Vec3, yaw: number) {
    const rotation: [number, number, number, number] = [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
    renderer.addVoxelEntity(shops, { position, rotation, castsShadow: false });
    renderer.addVoxelEntity(foundation, { position: [position[0], position[1] - 15.6, position[2]], rotation, castsShadow: false });
  }
  for (let i = 0; i < 3; i++) {
    place(point(30 + 60 * i, i === 0 ? 10 : 4.8, -12), i === 1 ? Math.PI : 0);
    place(point(-12, 13.8, 29 + 60 * i), i === 1 ? -Math.PI / 2 : Math.PI / 2);
  }
  place(point(30, 10, 191.2), Math.PI);
  place(point(90, 4.8, 191.2), 0);
  place(point(204, 2.4, 30), -Math.PI / 2);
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
