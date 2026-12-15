/**
 * Double-ended California Street cable car (visdev_3 #05) at 5 cm voxels.
 *
 * Cable Car Museum roster: 30 ft 3 in x 8 ft x 10 ft 2 in (9.22 x 2.44 x 3.10 m). On the 5 cm
 * lattice the car is 9.2 x 2.4 x 3.1 m. Layout along Z (symmetric fore and aft):
 *   |z| < 2.1      enclosed centre cabin: vermilion lower panels, brass belt rail, cream sash-window band
 *   2.1 .. 4.4     open-sided end sections: outward-facing plank benches, brass grab poles
 *   4.4 .. 4.6     bowed end bulkheads: vermilion dash with warm headlamp, cream window wall, sign box
 * Running boards along both sides, clerestory roof with a raised monitor, gunmetal wheel trucks.
 *
 * Local axes: +X right, +Y up (y = 0 is the rail plane), +Z forward. Pivot = bottom centre.
 */
import { VoxelMat } from '../shared/v4_protocol';
import type { Vec3 } from '../shared/v4_protocol';
import type { VoxelVolume } from './sculpt';
import {
  type BoundedShape,
  ImplicitVoxelModel,
  boxShape,
  ellipsoidShape,
  frustumShape,
  metresToLocalVoxel,
  mirrorSymmetricShape,
  prismShape,
  shapeFromPredicate,
} from './assets_geometry';

export const CABLE_CAR_VOXEL_SIZE_M = 0.05;
export const CABLE_CAR_LENGTH_M = 9.2;
export const CABLE_CAR_WIDTH_M = 2.4;
export const CABLE_CAR_HEIGHT_M = 3.1;

const HALF_LENGTH = CABLE_CAR_LENGTH_M / 2;
const BODY_HALF_WIDTH = 1.1;
const CABIN_HALF_LENGTH = 2.1;
const END_WALL_Z = 4.4;
const FLOOR_TOP = 0.7;
const LETTERBOARD_BOTTOM = 2.5;
const ROOF_DECK_BOTTOM = 2.7;
const TRUCK_CENTRE_Z = 3.1;

/** Box authored in the +x/+z quadrant, folded to all four quadrants. */
const quadrantBox = (a: Vec3, b: Vec3): BoundedShape => mirrorSymmetricShape(boxShape(a, b), true, true);
/** Shape authored in the +x/+z quadrant, folded to all four quadrants. */
const quadrant = (shape: BoundedShape): BoundedShape => mirrorSymmetricShape(shape, true, true);

/** End-wall bow: the bulkheads curve back by one voxel toward the corners. */
const endWallBow = (ax: number): number => 0.1 * Math.min(1, (ax / BODY_HALF_WIDTH) ** 2);

export function buildCableCarVolume(): { volume: VoxelVolume; pivot: Vec3 } {
  const model = new ImplicitVoxelModel();

  // --- Running gear: two trucks, each with two axles, at both ends. --------------------------
  for (const axleZ of [TRUCK_CENTRE_Z - 0.55, TRUCK_CENTRE_Z + 0.55]) {
    model.add(quadrant(prismShape('x', [0, 0.25, axleZ], 0.25, 0.5, 0.7)), VoxelMat.MetalGunmetal); // wheels on the rails (|x| = 0.6, city_ground RAIL_GAUGE_HALF_CELLS)
    model.add(quadrant(prismShape('x', [0, 0.25, axleZ], 0.07, 0, 0.85)), VoxelMat.MetalGunmetal); // axle + journal boxes
    model.add(quadrant(prismShape('x', [0, 0.25, axleZ], 0.1, 0.7, 0.85)), VoxelMat.MetalBrass); // brass journal caps
  }
  model.add(quadrantBox([0.7, 0.15, TRUCK_CENTRE_Z - 0.85], [0.8, 0.45, TRUCK_CENTRE_Z + 0.85]), VoxelMat.MetalGunmetal); // side frames
  model.add(quadrantBox([0, 0.4, TRUCK_CENTRE_Z - 0.75], [0.8, 0.5, TRUCK_CENTRE_Z + 0.75]), VoxelMat.MetalGunmetal); // bolster plate
  model.add(quadrantBox([0, 0.3, TRUCK_CENTRE_Z - 0.15], [0.3, 0.5, TRUCK_CENTRE_Z + 0.15]), VoxelMat.MetalGunmetal); // centre bearing
  model.add(quadrantBox([0, 0.1, 0], [0.1, 0.5, 0.6]), VoxelMat.MetalGunmetal); // grip shank housing through the slot

  // --- Underframe, floor, running boards, end fenders. ----------------------------------------
  model.add(quadrantBox([0, 0.5, 0], [1.0, 0.6, 4.4]), VoxelMat.MetalGunmetal);
  model.add(quadrantBox([0, 0.6, 0], [BODY_HALF_WIDTH, FLOOR_TOP, 4.4]), VoxelMat.WoodPlank);
  model.add(quadrantBox([1.1, 0.4, 0], [1.2, 0.5, 4.2]), (x, y, z) => (Math.floor(Math.abs(z) * 10) % 6 === 0 ? VoxelMat.WoodStud : VoxelMat.WoodPlank));
  for (const bz of [0.45, 1.45, 2.65, 3.75]) model.add(quadrantBox([1.0, 0.4, bz], [1.1, 0.6, bz + 0.1]), VoxelMat.MetalGunmetal); // board brackets
  model.add(quadrantBox([0, 0.4, 4.4], [0.9, 0.6, HALF_LENGTH]), VoxelMat.MetalGunmetal); // end fender / buffer

  // --- Enclosed centre cabin. ----------------------------------------------------------------
  const cabinSideField = (x: number, y: number, z: number): number => {
    if (y < 1.5) return (y > 0.8 && y < 0.9) || (y > 1.3 && y < 1.4) ? VoxelMat.CableCarCream : VoxelMat.CableCarVermilion;
    if (y < 1.6) return VoxelMat.MetalBrass;
    // Sash windows: 0.4 m panes on a 0.6 m pitch, sash bar at 2.0-2.1 m.
    const az = Math.abs(z);
    const pane = Math.floor((az - 0.1) / 0.6);
    const inPane = az > 0.1 && (az - 0.1) % 0.6 < 0.4 && pane < 3;
    if (inPane && y > 1.7 && y < 2.4) {
      if (y > 2.0 && y < 2.1) return VoxelMat.CableCarCream;
      // Deterministic warm-lit panes (interior lamps) on a few sashes per side.
      const side = x > 0 ? 1 : 0;
      const fore = z > 0 ? 1 : 0;
      const upper = y > 2.05 ? 1 : 0;
      const lit = (pane * 7 + side * 3 + fore * 5 + upper * 2) % 4 === 1;
      return lit ? VoxelMat.GlassWarmLit : VoxelMat.GlassDark;
    }
    return VoxelMat.CableCarCream;
  };
  model.add(quadrantBox([1.0, FLOOR_TOP, 0], [BODY_HALF_WIDTH, LETTERBOARD_BOTTOM, CABIN_HALF_LENGTH]), cabinSideField);
  // Cabin partitions with a central doorway into each open section.
  model.add(quadrantBox([0, FLOOR_TOP, 2.0], [1.0, LETTERBOARD_BOTTOM, CABIN_HALF_LENGTH]), (x, y) =>
    y < 1.5 ? VoxelMat.CableCarVermilion : VoxelMat.CableCarCream,
  );
  model.subtract(quadrantBox([0, FLOOR_TOP, 1.95], [0.4, 2.2, 2.15]));
  model.add(quadrantBox([0.4, FLOOR_TOP, 2.0], [0.5, 2.2, CABIN_HALF_LENGTH]), VoxelMat.WoodPlank); // door jambs
  model.add(quadrantBox([0.6, FLOOR_TOP, 0], [1.0, 1.1, 1.9]), VoxelMat.WoodPlank); // longitudinal interior benches

  // --- Open-sided end sections. ---------------------------------------------------------------
  model.add(quadrantBox([1.0, FLOOR_TOP, CABIN_HALF_LENGTH], [BODY_HALF_WIDTH, 1.1, END_WALL_Z]), (x, y) =>
    y > 0.8 && y < 0.9 ? VoxelMat.CableCarCream : VoxelMat.CableCarVermilion,
  ); // dash / kick panels below the benches
  model.add(quadrantBox([0.4, 1.1, 2.2], [BODY_HALF_WIDTH, 1.2, 4.3]), VoxelMat.WoodPlank); // outward-facing bench seats
  model.add(quadrantBox([0.4, FLOOR_TOP, 2.2], [0.5, 1.1, 4.3]), VoxelMat.CableCarVermilion); // bench risers
  model.add(quadrantBox([0.3, 1.2, 2.2], [0.4, 1.7, 4.3]), (x, y) => (Math.floor(y * 10 + 1e-6) % 2 === 0 ? VoxelMat.WoodPlank : VoxelMat.WoodStud)); // slatted backrests
  model.add(quadrantBox([0, FLOOR_TOP, 2.2], [0.3, 1.7, 4.3]), (x, y) => (y > 1.6 ? VoxelMat.CableCarVermilion : VoxelMat.CableCarCream)); // centre partition
  // Brass grab poles and the corner posts.
  for (const pz of [2.75, 3.45, 4.15]) {
    model.add(quadrant(prismShape('y', [1.05, 0, pz], 0.05, 1.2, LETTERBOARD_BOTTOM)), VoxelMat.MetalBrass);
  }
  model.add(quadrantBox([1.0, FLOOR_TOP, 2.1], [BODY_HALF_WIDTH, LETTERBOARD_BOTTOM, 2.2]), VoxelMat.CableCarVermilion);
  model.add(quadrantBox([1.0, FLOOR_TOP, 4.3], [BODY_HALF_WIDTH, LETTERBOARD_BOTTOM, END_WALL_Z]), VoxelMat.CableCarVermilion);
  model.add(quadrantBox([0.95, 2.3, 2.2], [1.05, 2.4, 4.3]), VoxelMat.MetalBrass); // overhead grab rail
  // Hanging gong bells over each grip station.
  model.add(quadrant(ellipsoidShape([0, 2.38, 3.55], [0.14, 0.15, 0.14])), VoxelMat.MetalBrass);
  model.add(quadrantBox([0, 2.45, 3.5], [0.05, ROOF_DECK_BOTTOM, 3.6]), VoxelMat.MetalGunmetal);

  // --- Bowed end bulkheads: vermilion dash, warm headlamp, cream window wall. ------------------
  const endWall = shapeFromPredicate([-BODY_HALF_WIDTH, FLOOR_TOP, -4.5], [BODY_HALF_WIDTH, LETTERBOARD_BOTTOM, 4.5], (x, y, z) => {
    const az = Math.abs(z);
    const bow = endWallBow(Math.abs(x));
    return az >= END_WALL_Z - bow && az <= 4.5 - bow;
  });
  model.add(endWall, (x, y) => {
    const ax = Math.abs(x);
    if (y < 1.6) return y > 0.8 && y < 0.9 ? VoxelMat.CableCarCream : VoxelMat.CableCarVermilion;
    if (y < 1.7) return VoxelMat.MetalBrass;
    const pane = (ax < 0.245 || (ax > 0.36 && ax < 0.90)) && y > 1.78 && y < 2.42;
    if (pane) return VoxelMat.GlassDark;
    if (ax > 0.97 || y < 1.76 || y > 2.45) return VoxelMat.MetalBrass;
    return VoxelMat.WoodPlank;
  });
  // Headlamp: warm lens in a brass bezel, proud of the dash.
  model.add(mirrorSymmetricShape(prismShape('z', [0, 1.25, 0], 0.23, 4.45, HALF_LENGTH), false, true), VoxelMat.MetalBrass);
  model.add(mirrorSymmetricShape(prismShape('z', [0, 1.25, 0], 0.155, 4.5, HALF_LENGTH), false, true), VoxelMat.GlassWarmLit);
  // Brass dash chevron trim either side of the headlamp.
  model.paint(
    shapeFromPredicate([-0.9, 0.9, -4.6], [0.9, 1.3, 4.6], (x, y, z) => {
      const ax = Math.abs(x);
      const az = Math.abs(z);
      if (az < 4.3 || ax < 0.3) return false;
      return Math.abs(y - (0.95 + (ax - 0.3) * 0.45)) < 0.06;
    }),
    VoxelMat.MetalBrass,
    [VoxelMat.CableCarVermilion],
  );

  // --- Letterboard, roof deck, clerestory monitor. -------------------------------------------
  model.add(quadrantBox([1.0, LETTERBOARD_BOTTOM, 0], [1.2, ROOF_DECK_BOTTOM, 4.5]), VoxelMat.CableCarVermilion);
  model.add(
    quadrant(
      shapeFromPredicate([0, LETTERBOARD_BOTTOM, 4.3], [1.2, ROOF_DECK_BOTTOM, 4.5], (x, y, z) => z <= 4.5 - endWallBow(x) && z >= 4.3 - endWallBow(x)),
    ),
    VoxelMat.CableCarVermilion,
  );
  model.add(
    quadrant(
      shapeFromPredicate([0, ROOF_DECK_BOTTOM, 0], [1.2, 2.9, 4.55], (x, y, z) => {
        // Crowned roof deck: 0.1 m at the eaves, 0.2 m at the centreline; rounded ends.
        const crown = x < 0.7 ? 2.9 : 2.8;
        return y < crown && z <= 4.55 - endWallBow(x) * 1.5;
      }),
    ),
    (x, y) => (y > 2.8 ? VoxelMat.RoofSlate : VoxelMat.WoodPlank),
  );
  model.add(quadrantBox([0, 2.9, 0], [0.6, 3.0, 3.7]), (x, y, z) => {
    const az = Math.abs(z);
    const vent = Math.abs(x) > 0.5 && az % 0.5 > 0.15 && az % 0.5 < 0.35;
    return vent ? VoxelMat.GlassDark : VoxelMat.CableCarCream;
  });
  model.add(
    quadrant(shapeFromPredicate([0, 3.0, 0], [0.7, 3.1, 3.85], (x, y, z) => z < 3.85 - Math.max(0, x - 0.4))),
    (x) => (Math.floor(Math.abs(x) * 10 + 1e-6) % 3 === 2 ? VoxelMat.WoodStud : VoxelMat.WoodPlank),
  );
  // Roof-mounted signal bell at each end (warning gong cover).
  model.add(quadrant(frustumShape('y', [0, 0, 4.05], 0.16, 0.06, 2.9, 3.1)), VoxelMat.MetalBrass);

  // --- Destination sign boxes above each end: cream face, dark frame, no text. ---------------
  model.add(quadrantBox([0, ROOF_DECK_BOTTOM, 4.3], [0.6, 3.1, HALF_LENGTH]), (x, y, z) => {
    const ax = Math.abs(x);
    const face = Math.abs(z) > 4.5 && ax < 0.5 && y > 2.8 && y < 3.0;
    return face ? VoxelMat.CableCarCream : VoxelMat.MetalGunmetal;
  });

  // Inset varnished frames, gold scroll panels and narrow brass edging.
  for (const height of [0.74, 1.47, 1.69, 2.48, 2.65]) {
    model.add(quadrantBox([0, height, 4.45], [1.06, height + 0.055, 4.52]), VoxelMat.MetalBrass);
  }
  for (const x of [0.29, 0.94]) {
    model.add(quadrantBox([x, 1.7, 4.4], [x + 0.055, 2.49, 4.51]), VoxelMat.CableCarCream);
  }
  model.paint(endWall, (x, y) => {
    const ax = Math.abs(x);
    if (y < 0.85 || y > 1.40 || ax < 0.38 || ax > 0.98) return VoxelMat.CableCarVermilion;
    const bevel = Math.abs(y - 1.13);
    return ax > 0.78 || bevel < 0.08 || (ax > 0.58 && bevel > 0.19) ? VoxelMat.MetalBrass : VoxelMat.CableCarVermilion;
  }, [VoxelMat.CableCarVermilion]);
  model.add(mirrorSymmetricShape(prismShape('z', [0, 1.18, 0], 0.15, 4.52, HALF_LENGTH), false, true), VoxelMat.MetalGunmetal);
  model.add(mirrorSymmetricShape(prismShape('z', [0, 1.18, 0], 0.085, 4.55, HALF_LENGTH), false, true), VoxelMat.CybercabLightbarWarm);
  const placed = model.rasterize({ voxelSizeM: CABLE_CAR_VOXEL_SIZE_M, latticeAnchorM: [0, 0, 0] });
  return { volume: placed.volume, pivot: metresToLocalVoxel(placed, [0, 0, 0]) };
}
