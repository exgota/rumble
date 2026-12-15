import type { Vec3 } from '../shared/v4_protocol';
import type { HeroVoxelAsset } from './assets';
import { ImplicitVoxelModel, capsuleShape, ellipsoidShape, metresToLocalVoxel, superellipsoidShape } from './assets_geometry';
import { Appearance } from './materials';

/** Camera-space hand pair, in the same local coordinates as the held prop.
 * The cuffs, thumb pads, bent fingers and wrists are separate solid shapes.
 * Render only as a first-person attachment, never as part of a dropped item. */
export function buildFirstPersonHands(): HeroVoxelAsset {
  const model = new ImplicitVoxelModel();
  const sleeve = (elbow: Vec3, wrist: Vec3) => {
    const axis = wrist.map((x, i) => x - elbow[i]) as Vec3;
    const point = (t: number): Vec3 => [elbow[0] + axis[0] * t, elbow[1] + axis[1] * t, elbow[2] + axis[2] * t];
    model.add(capsuleShape(elbow, point(0.74), 0.080), Appearance.Canvas);
    model.add(capsuleShape(point(0.67), point(0.79), 0.084), Appearance.Cuff);
    model.add(capsuleShape(point(0.78), point(0.85), 0.072), Appearance.Canvas);
    model.add(capsuleShape(point(0.84), wrist, 0.060), Appearance.Skin);
  };

  sleeve([0.414, -0.269, 0.215], [0.131, -0.123, 0.322]);
  sleeve([-0.23, -0.21, -0.24], [-0.070, -0.066, -0.064]);
  model.add(capsuleShape([0.131, -0.123, 0.322], [0.055, -0.067, 0.398], 0.063), Appearance.Skin);
  for (const side of [1, -1]) {
    const z = side === 1 ? 0.442 : 0.006;
    const y = side === 1 ? -0.041 : 0.00;
    model.add(superellipsoidShape([side * 0.055, y, z - 0.025], [0.040, 0.073, 0.069], 2.6), Appearance.Skin);
    model.add(ellipsoidShape([side * 0.057, y - 0.025, z - 0.057], [0.051, 0.057, 0.062]), Appearance.Skin);
    for (let i = 0; i < 4; i++) {
      const joint = y + 0.042 - i * 0.029;
      const reach = z + 0.050 - Math.abs(1 - i) * 0.006;
      const radius = 0.017 - i * 0.001;
      model.add(capsuleShape([side * 0.061, joint, z + 0.014], [side * 0.029, joint - 0.002, reach], radius + 0.003), Appearance.Skin);
      model.add(capsuleShape([side * 0.028, joint, reach], [-side * 0.028, joint + 0.002, reach + 0.002], radius), Appearance.Finger);
      model.add(capsuleShape([-side * 0.028, joint, reach], [-side * 0.045, joint + 0.005, z + 0.01], radius), Appearance.Skin);
    }
    model.add(ellipsoidShape([side * 0.034, y + 0.022, z - 0.057], [0.056, 0.05, 0.035]), Appearance.Skin);
    model.add(capsuleShape([side * 0.037, y + 0.044, z - 0.066], [-side * 0.028, y + 0.059, z - 0.047], 0.023), Appearance.Skin);
    model.add(capsuleShape([-side * 0.028, y + 0.059, z - 0.047], [-side * 0.044, y + 0.065, z - 0.012], 0.019), Appearance.Finger);
  }
  const placed = model.rasterize({ voxelSizeM: 0.0125 });
  return { name: 'first_person_hands', volume: placed.volume, pivot: metresToLocalVoxel(placed, [0, 0, 0]) };
}
