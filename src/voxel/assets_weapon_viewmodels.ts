/**
 * First-person weapon viewmodels (visdev_3 #01-#04). The held tools use 2.5 cm voxels; the
 * foreground prop (#01) is painted at 1.5 cm after the visdev_1 establishing art.
 *
 * Unified grounded industrial look: matte gunmetal frames, weathered brass bands and fittings,
 * terracotta painted panels, warm amber indicators. No cool or blue emissives anywhere: every
 * glowing element is EmberAmber or CybercabLightbarWarm, and the foreground prop glows nowhere.
 *
 * Local axes are +X right, +Y up and +Z forward. The prop is framed from the lower right.
 * Its chevron panel faces the centre of the screen.
 *
 * Tool detail is authored on the 2.5 cm lattice (helpers take voxel units, U = 2.5 cm, with the
 * weapon axis on a voxel-corner line) so every one-voxel feature lands on voxel centres and stays
 * 6-connected; each asset rasterises to a single solid island.
 */
import { VoxelMat } from '../shared/v4_protocol';
import type { Vec3 } from '../shared/v4_protocol';
import type { ViewmodelWeaponId } from './assets';
import { hash3 } from './noise';
import type { VoxelVolume } from './sculpt';
import {
  type BoundedShape,
  type MaterialField,
  ImplicitVoxelModel,
  boxShape,
  capsuleShape,
  chamferedBoxShape,
  ellipsoidShape,
  metresToLocalVoxel,
  mirrorSymmetricShape,
  prismShape,
  ringBandField,
  rotatedShape,
  roundedBoxShape,
  shapeFromPredicate,
} from './assets_geometry';

export const VIEWMODEL_VOXEL_SIZE_M = 0.025;

/** One lattice step (metres). */
const U = VIEWMODEL_VOXEL_SIZE_M;
const OCTAGON = { sides: 8, rotationRad: 0 } as const;

interface ViewmodelBuild {
  volume: VoxelVolume;
  pivot: Vec3;
}

/** Axis-aligned box from voxel-unit corners. */
const ub = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): BoundedShape =>
  boxShape([x0 * U, y0 * U, z0 * U], [x1 * U, y1 * U, z1 * U]);

/** Voxel-unit point to metres. */
const um = (x: number, y: number, z: number): Vec3 => [x * U, y * U, z * U];

/**
 * Pistol grip (2 voxels wide, 3 deep) hanging from `top` (voxel units, grip rear-top hinge line),
 * raked back by `rakeRad`, with a brass butt cap and a trigger guard in front. Returns the grip
 * centre in metres (the viewmodel pivot).
 */
function pistolGrip(model: ImplicitVoxelModel, top: Vec3, lengthU: number, rakeRad: number): Vec3 {
  const [, ty, tz] = top;
  const hinge = um(0, ty, tz);
  model.add(rotatedShape(ub(-1, ty - lengthU, tz - 2, 1, ty + 0.5, tz + 1), 'x', rakeRad, hinge), VoxelMat.MetalGunmetal);
  model.add(rotatedShape(ub(-1.2, ty - lengthU - 1, tz - 2.4, 1.2, ty - lengthU, tz + 1.4), 'x', rakeRad, hinge), VoxelMat.MetalBrass);
  // Trigger guard (bottom bar + front bow) and brass trigger blade.
  model.add(ub(-1, ty - 4, tz + 1, 1, ty - 3, tz + 5), VoxelMat.MetalGunmetal);
  model.add(ub(-1, ty - 4, tz + 4, 1, ty, tz + 5), VoxelMat.MetalGunmetal);
  model.add(ub(-0.6, ty - 2, tz + 2, 0.6, ty, tz + 3), VoxelMat.MetalBrass);
  const d = (-lengthU / 2) * U;
  return [0, ty * U + Math.cos(rakeRad) * d, (tz - 0.5) * U + Math.sin(rakeRad) * d];
}

// -----------------------------------------------------------------------------------------------
// #01 M7 Demolition Launcher: an inert, purely pictorial prop after the visdev_1 foreground.
// -----------------------------------------------------------------------------------------------

/** The foreground prop is painted on a finer lattice than the other held tools. */
export const LAUNCHER_VOXEL_SIZE_M = 0.015;
const V = LAUNCHER_VOXEL_SIZE_M;

/**
 * A surface finish: a base colour broken by sparse patches drawn out along the long axis, with rare
 * single-voxel nicks. Shares are surface fractions. On the held prop each material id selects a
 * finish in the foreground shading branch, which supplies the continuous grain, patina and paint
 * chips; the ids keep near tones so the same prop still reads calmly on the showcase table.
 */
function wornFinish(salt: number, base: number, ...patches: ReadonlyArray<readonly [number, number]>): MaterialField {
  return (x, y, z) => {
    const i = Math.round(x / V), j = Math.floor(y / V), k = Math.floor(z / V);
    let draw = hash3(i >> 1, j >> 1, Math.floor((k + 3 * (i >> 1)) / 7), salt);
    if (hash3(i, j, k, salt + 1) < 0.03) draw = hash3(k, i, j, salt + 2);
    for (const [material, share] of patches) {
      draw -= share;
      if (draw < 0) return material;
    }
    return base;
  };
}

// Aged gunmetal: Asphalt and MetalGunmetal. Brushed steel: RoofSlate. Weathered brass: MetalBrass.
// Brown bronze: WoodPlank. Chevron paint: LaneYellow and DummyBlack.
const DARK_IRON = wornFinish(301, VoxelMat.Asphalt, [VoxelMat.MetalGunmetal, 0.16], [VoxelMat.DummyBlack, 0.08]);
const FRAME_IRON = wornFinish(305, VoxelMat.Asphalt, [VoxelMat.DummyBlack, 0.22]);
const RAW_IRON = wornFinish(311, VoxelMat.MetalGunmetal, [VoxelMat.Asphalt, 0.28], [VoxelMat.RoofSlate, 0.06]);
const WORN_STEEL = wornFinish(321, VoxelMat.MetalGunmetal, [VoxelMat.RoofSlate, 0.3], [VoxelMat.Asphalt, 0.1]);
const RUSTED_BRONZE = wornFinish(331, VoxelMat.Asphalt, [VoxelMat.WoodPlank, 0.14], [VoxelMat.MetalGunmetal, 0.18]);
const AGED_TAN = wornFinish(341, VoxelMat.MetalBrass, [VoxelMat.WoodPlank, 0.05], [VoxelMat.MetalGunmetal, 0.03]);
/** Brushed steel where the edge of a brass plate has been rubbed bright, broken along its length. */
const PLATE_EDGE = wornFinish(347, VoxelMat.RoofSlate, [VoxelMat.MetalBrass, 0.22], [VoxelMat.MetalGunmetal, 0.14]);
const HAZARD_YELLOW = wornFinish(351, VoxelMat.LaneYellow, [VoxelMat.MetalGunmetal, 0.025]);
const HAZARD_BLACK = wornFinish(361, VoxelMat.DummyBlack, [VoxelMat.MetalGunmetal, 0.025]);

/** Chevrons two voxels wide whose points face the rear of the prop. */
const chevrons: MaterialField = (x, y, z) => {
  const j = Math.floor(y / V), k = Math.floor(z / V);
  const rise = Math.floor(Math.abs(j + 4.5));
  const stripe = Math.floor((k - rise) / 2) & 1;
  const field = stripe === 0 ? HAZARD_YELLOW : HAZARD_BLACK;
  return typeof field === 'number' ? field : field(x, y, z);
};

function buildRocketLauncher(): ViewmodelBuild {
  const m = new ImplicitVoxelModel();
  // Inclusive voxel ranges: i is centred on the long axis (+i is the flank the camera sees), j and
  // k count from voxel corners. The prop spans k = -44 to k = 39.
  const block = (i0: number, i1: number, j0: number, j1: number, k0: number, k1: number, material: MaterialField): void => {
    m.add(boxShape([(i0 - 0.5) * V, j0 * V, k0 * V], [(i1 + 0.5) * V, (j1 + 1) * V, (k1 + 1) * V]), material);
  };
  const clear = (i0: number, i1: number, j0: number, j1: number, k0: number, k1: number): void => {
    m.subtract(boxShape([(i0 - 0.5) * V, j0 * V, k0 * V], [(i1 + 0.5) * V, (j1 + 1) * V, (k1 + 1) * V]));
  };

  // -- Near section: long casing with a flat aged plate, two stepped ledges and the chevron flank.
  block(-5, 4, -6, 3, -44, -10, DARK_IRON);
  block(-4, 4, 4, 4, -44, -11, RAW_IRON); // dark rim under the plate
  block(-4, 4, 5, 5, -44, -11, AGED_TAN);
  for (const i of [-4, 4]) block(i, i, 5, 5, -40, -11, PLATE_EDGE);
  block(-5, -5, 3, 4, -44, -11, RAW_IRON); // far-side lip of the plate
  block(5, 5, 2, 3, -38, -10, RUSTED_BRONZE); // upper ledge
  block(5, 6, 0, 1, -38, -10, RUSTED_BRONZE); // lower ledge
  block(5, 7, -8, -1, -37, -10, chevrons);
  block(5, 7, -9, -9, -38, -10, RAW_IRON); // lower rim of the flank
  // Stepped end frame behind the chevrons and the raised cap on the plate.
  block(5, 7, -9, 1, -40, -38, RAW_IRON);
  block(5, 6, 2, 3, -40, -39, RAW_IRON);
  block(-5, 5, 4, 6, -44, -41, RAW_IRON);
  block(5, 6, -7, -2, -44, -41, DARK_IRON);
  // Far-side flank and belly.
  block(-6, -6, -5, 1, -38, -12, RUSTED_BRONZE);
  block(-3, 3, -8, -7, -34, -12, DARK_IRON);

  // -- Transition: a stair of dark blocks climbing from the chevrons to the middle housing.
  block(-5, 7, -8, 2, -9, -7, DARK_IRON);
  block(-4, 6, 3, 4, -9, -7, RAW_IRON);
  block(-4, 5, 5, 5, -11, -7, DARK_IRON);
  block(-4, 4, 6, 6, -10, -7, RAW_IRON);
  block(8, 8, -6, -5, -9, -8, AGED_TAN); // small plate clip

  // -- Middle section: chamfered worn-steel cover, the square sight frame and its plinth.
  block(-5, 4, -6, 3, -6, 14, DARK_IRON);
  for (let step = 0; step < 5; step++) {
    block(2, 7 - step, step, step, -6, 13, step === 0 ? RAW_IRON : WORN_STEEL);
  }
  block(-4, 1, 4, 5, -6, 13, RAW_IRON);
  block(-4, -2, 6, 6, 1, 13, AGED_TAN);
  block(5, 6, -2, -1, -6, 13, RAW_IRON);
  block(5, 6, -6, -3, -6, 13, RUSTED_BRONZE);
  // Plinth and post.
  block(-3, 3, 6, 6, -7, -2, DARK_IRON);
  block(-3, 3, 7, 7, -6, -3, RAW_IRON);
  block(-2, 2, 8, 9, -6, -3, DARK_IRON);
  block(-1, 1, 10, 11, -5, -4, DARK_IRON);
  block(-4, -3, 8, 9, -6, -5, RAW_IRON);
  block(3, 4, 8, 8, -6, -5, AGED_TAN);
  // Hollow square frame.
  block(-3, 3, 12, 19, -5, -4, FRAME_IRON);
  clear(-2, 2, 14, 18, -5, -4);
  block(0, 0, 14, 14, -5, -5, RAW_IRON); // centre pin
  block(-4, -4, 13, 14, -5, -4, FRAME_IRON);
  block(4, 4, 12, 13, -5, -4, FRAME_IRON);
  // Low box ahead of the frame.
  block(-4, -1, 7, 8, 2, 8, DARK_IRON);
  block(-4, -1, 9, 9, 3, 7, RAW_IRON);

  // Row of worn tan studs along the visible flank, on a dark backing rail.
  block(7, 7, -4, -2, -6, 12, DARK_IRON);
  for (const k of [-3, 1, 5, 9]) {
    block(8, 9, -4, -3, k, k + 1, AGED_TAN);
    block(8, 8, -2, -2, k, k + 1, RUSTED_BRONZE);
  }
  block(6, 7, 0, 1, 12, 14, DARK_IRON); // boxed lug with a pale face
  block(8, 8, 0, 1, 12, 13, RAW_IRON);

  // -- Far section: heavy eight-sided shroud with ridged crown, then the end plate and second frame.
  for (let j = -7; j <= 6; j++) {
    const corner = Math.max(0, j - 2, -3 - j);
    const half = 6 - corner;
    block(-half, half, j, j, 15, 36, j >= 3 ? RAW_IRON : j >= -4 ? RUSTED_BRONZE : DARK_IRON);
  }
  block(7, 7, 1, 2, 15, 34, DARK_IRON);
  block(7, 7, -3, -2, 17, 34, RAW_IRON);
  for (const k of [16, 20, 24, 28]) {
    block(-4, 4, 7, 7, k, k + 1, DARK_IRON);
    block(3, 5, 6, 6, k, k + 1, DARK_IRON);
    block(4, 6, 4, 5, k, k + 1, DARK_IRON);
  }
  block(-3, 3, 7, 7, 30, 36, DARK_IRON);
  block(3, 4, 6, 6, 30, 36, DARK_IRON);
  for (const k of [31, 33, 35, 37]) block(5, 6, 6, 7, k, k, DARK_IRON); // toothed lip
  // End plate, stepped proud of the shroud.
  block(-6, 7, -9, 5, 36, 39, DARK_IRON);
  block(-5, 6, -8, 4, 39, 39, RAW_IRON);
  block(7, 8, -8, 4, 36, 38, RAW_IRON);
  clear(-2, 2, -2, 2, 39, 39); // shallow shadowed recess
  // Second square frame.
  block(-2, 2, 7, 8, 30, 35, RAW_IRON);
  block(-1, 1, 9, 10, 31, 34, FRAME_IRON);
  block(-2, 2, 11, 16, 32, 33, FRAME_IRON);
  clear(-1, 1, 12, 15, 32, 33);
  block(0, 0, 12, 12, 32, 32, RAW_IRON);

  // Preserve the original attachment pivot.
  const grip = pistolGrip(m, [0, -5, -5], 5, 0.26);
  m.add(boxShape([-0.025, -0.125, 0.25], [0.025, -0.075, 0.35]), DARK_IRON);
  m.add(roundedBoxShape([0, -0.19, 0.3], [0.025, 0.065, 0.03], 0.012), RAW_IRON);
  m.add(boxShape([-0.025, -0.275, 0.275], [0.025, -0.25, 0.325]), VoxelMat.MetalBrass);
  m.add(boxShape([-0.025, -0.125, -0.45], [0.025, -0.075, -0.3]), DARK_IRON);
  // Grip frame tying the foregrip mount and trigger housing to the casing.
  block(-2, 2, -8, -7, -10, -5, DARK_IRON);
  block(-1, 1, -8, -7, -5, -1, DARK_IRON);
  block(-1, 1, -8, -7, 14, 23, DARK_IRON);

  return finish(m, grip, V);
}

// -----------------------------------------------------------------------------------------------
// #02 Structural winch / cable puller
// -----------------------------------------------------------------------------------------------

function buildStructuralWinch(): ViewmodelBuild {
  const m = new ImplicitVoxelModel();
  // Drum axis along X through (y, z) = (0, 0).
  const drum: Vec3 = [0, 0, 0];

  // Cable drum: helical rope turns alternating timber and brass, gunmetal core.
  // Rope turns two voxels wide at r 4.6, separated by brass spacer rings recessed to r 4.1 so
  // every coil casts a groove.
  const isSpacer = (x: number): boolean => Math.floor(x / U + 9) % 3 === 2;
  m.add(
    shapeFromPredicate(um(-4, -4.6, -4.6), um(4, 4.6, 4.6), (x, y, z) => Math.hypot(y, z) / U <= (isSpacer(x) ? 4.1 : 4.6)),
    (x) => (isSpacer(x) ? VoxelMat.MetalBrass : VoxelMat.WoodStud),
  );
  m.paint(prismShape('x', drum, 2.6 * U, -4 * U, 4 * U), VoxelMat.MetalGunmetal);
  // Flanges with brass rims.
  for (const [x0, x1] of [
    [-5, -4],
    [4, 5],
  ])
    m.add(prismShape('x', drum, 5.7 * U, x0 * U, x1 * U), (x, y, z) => (Math.hypot(y, z) > 4.9 * U ? VoxelMat.MetalBrass : VoxelMat.MetalGunmetal));

  // Open gunmetal side frames: splayed A-legs to the skid, axle boss, and an upper hoop that
  // carries the tie bars, leaving the rope drum visible between the flanges.
  const segmentDistance = (py: number, pz: number, ay: number, az: number, by: number, bz: number): number => {
    const dy = by - ay, dz = bz - az;
    const t = Math.max(0, Math.min(1, ((py - ay) * dy + (pz - az) * dz) / (dy * dy + dz * dz)));
    return Math.hypot(py - ay - dy * t, pz - az - dz * t);
  };
  const plate = (x0: number, x1: number): BoundedShape =>
    shapeFromPredicate(um(x0, -9, -8), um(x1, 8, 8), (x, y, z) => {
      const yu = y / U, zu = z / U;
      const r = Math.hypot(yu, zu);
      const legs = segmentDistance(yu, zu, -8, -6, 0, 0) <= 1.1 || segmentDistance(yu, zu, -8, 6, 0, 0) <= 1.1;
      const hoop = yu >= -1 && r >= 5.9 && r <= 7.2;
      return yu >= -8 && (legs || hoop || r <= 2.2);
    });
  m.add(plate(-6, -5), VoxelMat.MetalGunmetal);
  m.add(plate(5, 6), VoxelMat.MetalGunmetal);
  m.add(ub(-7, -9, -8, 7, -8, 8), VoxelMat.MetalGunmetal); // base skid
  for (const sz of [-8, 7]) m.add(ub(-7, -10, sz, 7, -9, sz + 1), VoxelMat.MetalGunmetal); // skid runners
  for (const z of [-4, 4]) m.add(prismShape('x', um(0, 6, z), 1.1 * U, -6 * U, 6 * U), VoxelMat.MetalGunmetal); // tie bars
  m.add(ub(-1, 7, -5, 1, 8, 5), VoxelMat.MetalGunmetal); // carry handle
  m.add(ub(-1.5, 7, -2, 1.5, 8.6, 2), VoxelMat.MetalBrass); // handle grip sleeve
  m.add(prismShape('x', drum, 1.2 * U, -7 * U, 9 * U), VoxelMat.MetalGunmetal); // axle
  // Brass bolt heads on the plates.
  for (const [by, bz] of [
    [-7, -6],
    [-7, 5],
    [4, -5],
    [4, 4],
  ])
    m.add(mirrorSymmetricShape(ub(6, by, bz, 7, by + 1, bz + 1), true, false), VoxelMat.MetalBrass);

  // Brass spur gear (right side), meshing pinion on a plate bracket, crank arm and handle.
  const gear = (cy: number, cz: number, root: number, tip: number, teeth: number, x0: number, x1: number): BoundedShape =>
    shapeFromPredicate(um(x0, cy - tip, cz - tip), um(x1, cy + tip, cz + tip), (x, y, z) => {
      const ry = y / U - cy, rz = z / U - cz;
      const r = Math.hypot(ry, rz);
      if (r <= root) return true;
      if (r > tip) return false;
      const a = (Math.atan2(ry, rz) / (Math.PI * 2)) * teeth;
      return a - Math.floor(a) < 0.5;
    });
  m.add(gear(0, 0, 5.2, 6.8, 12, 6, 8), VoxelMat.MetalBrass);
  m.add(prismShape('x', drum, 1.8 * U, 8 * U, 9 * U), VoxelMat.MetalGunmetal); // gear hub
  m.add(ub(5, 3, -10, 6, 8, -3), VoxelMat.MetalGunmetal); // pinion bracket
  m.add(gear(6, -7, 2.2, 3.4, 7, 6, 8), VoxelMat.MetalBrass);
  m.add(prismShape('x', um(0, 6, -7), 1 * U, 5 * U, 9 * U), VoxelMat.MetalGunmetal); // pinion shaft
  m.add(ub(8, 5, -8, 9, 12, -6), VoxelMat.MetalGunmetal); // crank arm
  m.add(prismShape('x', um(0, 11, -7), 1.3 * U, 9 * U, 13 * U), VoxelMat.WoodStud); // crank handle
  m.add(prismShape('x', um(0, 11, -7), 1.6 * U, 13 * U, 14 * U), VoxelMat.MetalBrass);

  // Cable payout: rope run under the drum, fairlead with brass rollers, forged hook.
  m.add(ub(-1, -5, 0, 1, -3, 13), VoxelMat.WoodStud);
  m.add(ub(-3, -7, 8, 3, -1, 10), VoxelMat.MetalGunmetal);
  m.add(prismShape('x', um(0, -1.5, 9), 1 * U, -3.5 * U, 3.5 * U), VoxelMat.MetalBrass);
  m.add(prismShape('x', um(0, -6.5, 9), 1 * U, -3.5 * U, 3.5 * U), VoxelMat.MetalBrass);
  m.add(ub(-1.5, -6, 13, 1.5, -2, 15), VoxelMat.MetalBrass); // swivel block
  m.add(ub(-1, -10, 13, 1, -6, 15), VoxelMat.MetalGunmetal); // hook shank
  m.add(ub(-1, -12, 13, 1, -10, 19), VoxelMat.MetalGunmetal); // hook bowl
  m.add(ub(-1, -10, 17, 1, -7, 19), VoxelMat.MetalGunmetal); // hook tip
  m.add(ub(-1, -8, 18, 1, -7, 20), VoxelMat.MetalGunmetal); // hook barb

  // Tension lamps on the left plate.
  for (const z of [-2, 0]) m.add(ub(-7, 6, z, -6, 7, z + 2), VoxelMat.EmberAmber);

  const grip = pistolGrip(m, [0, -9, -1], 5, 0.22);
  return finish(m, grip);
}

// -----------------------------------------------------------------------------------------------
// #03 Gravity sling
// -----------------------------------------------------------------------------------------------

function buildGravitySling(): ViewmodelBuild {
  const m = new ImplicitVoxelModel();
  // Rear gunmetal housing with terracotta flank panels and a brass end cap.
  m.add(chamferedBoxShape(um(0, 0.5, -8.5), [4 * U, 4.5 * U, 3.5 * U], 1.5 * U), VoxelMat.MetalGunmetal);
  m.paint(ub(-5, -2, -11, 5, 3, -6), (x) => (Math.abs(x) > 3 * U ? VoxelMat.PlasterTerracotta : VoxelMat.MetalGunmetal));
  m.add(prismShape('z', [0, 0, 0], 3 * U, -13 * U, -12 * U, OCTAGON), VoxelMat.MetalBrass);

  // Copper / brass coil body between gunmetal flanges.
  m.add(prismShape('z', [0, 0, 0], 4.6 * U, -5 * U, 9 * U), ringBandField('z', U, VoxelMat.MetalBrass, VoxelMat.BrickWarm));
  m.paint(prismShape('z', [0, 0, 0], 3 * U, -5 * U, 9 * U), VoxelMat.MetalGunmetal);
  for (const z of [-5, 2, 9]) m.add(prismShape('z', [0, 0, 0], 5 * U, z * U, (z + 1) * U, OCTAGON), VoxelMat.MetalGunmetal);

  // Emitter collar around the glowing warm core.
  m.add(prismShape('z', [0, 0, 0], 4 * U, 10 * U, 12 * U, { ...OCTAGON, innerRadius: 2.2 * U }), VoxelMat.MetalGunmetal);
  m.add(ellipsoidShape(um(0, 0, 12.5), [2.7 * U, 2.7 * U, 2.7 * U]), VoxelMat.EmberAmber);
  m.add(prismShape('z', [0, 0, 0], 2 * U, 9 * U, 11 * U), VoxelMat.CybercabLightbarWarm);

  // Three articulated brass claw prongs (authored on the top prong, rotated 120 degrees apart).
  const prong: BoundedShape = shapeFromPredicate(um(-1, 2, 9), um(1, 7, 17), (x, y, z) => {
    const yu = y / U, zu = z / U;
    if (Math.abs(x) > U) return false;
    if (zu >= 9 && zu < 12) return yu >= 3 && yu < 5.5;
    if (zu >= 12 && zu < 14.5) return yu >= 4 && yu < 6.5;
    if (zu >= 14.5 && zu <= 17) return yu >= 2.2 && yu < 4.6 + (17 - zu) * 0.4;
    return false;
  });
  const knuckle = ub(-1.2, 3.8, 11.5, 1.2, 6, 13);
  for (let k = 0; k < 3; k++) {
    const a = (k * Math.PI * 2) / 3;
    m.add(rotatedShape(prong, 'z', a, [0, 0, 0]), VoxelMat.MetalBrass);
    m.add(rotatedShape(knuckle, 'z', a, [0, 0, 0]), VoxelMat.MetalGunmetal);
  }

  // Copper feed pipe arching over the coil, brass clamps.
  m.add(ub(-1, 4, -4, 1, 7, -2), VoxelMat.BrickWarm);
  m.add(ub(-1, 6, -4, 1, 8, 7), VoxelMat.BrickWarm);
  m.add(ub(-1, 4, 5, 1, 7, 7), VoxelMat.BrickWarm);
  for (const z of [-4, 5]) m.add(ub(-1.5, 4, z, 1.5, 5, z + 2), VoxelMat.MetalBrass);

  // Charge indicators on the left of the housing.
  for (const z of [-11, -9, -7]) m.add(ub(-5, 3, z, -4, 4, z + 1), VoxelMat.EmberAmber);

  const grip = pistolGrip(m, [0, -4, -8], 5, 0.24);
  return finish(m, grip);
}

// -----------------------------------------------------------------------------------------------
// #04 Portal ring projector
// -----------------------------------------------------------------------------------------------

function buildPortalProjector(): ViewmodelBuild {
  const m = new ImplicitVoxelModel();
  // Regular octagonal ring in the XY plane (flats facing the axes and diagonals), centred above
  // the receiver: 3-voxel band, 4 voxels deep, alternating brass / gunmetal segments, warm inner
  // emitter rim recessed between brass lips, and a warm pad on the front of every segment.
  const cy = 10;
  const outer = 8, inner = 5;
  const z0 = 3, z1 = 7;
  const octagonApothem = (xu: number, yu: number): number => Math.max(Math.abs(xu), Math.abs(yu), (Math.abs(xu) + Math.abs(yu)) / Math.SQRT2);
  const sideOf = (xu: number, yu: number): number => ((Math.round(Math.atan2(yu, xu) / (Math.PI / 4)) % 8) + 8) % 8;
  m.add(
    shapeFromPredicate(um(-outer, cy - outer, z0), um(outer, cy + outer, z1), (x, y) => {
      const a = octagonApothem(x / U, y / U - cy);
      return a <= outer && a >= inner;
    }),
    (x, y, z) => {
      const xu = x / U, yu = y / U - cy;
      const a = octagonApothem(xu, yu);
      const zu = z / U;
      if (a < inner + 1) return zu > z0 + 1 && zu < z1 - 1 ? VoxelMat.EmberAmber : VoxelMat.MetalBrass;
      return sideOf(xu, yu) % 2 === 0 ? VoxelMat.MetalGunmetal : VoxelMat.MetalBrass;
    },
  );
  // Recess the emitter rim one voxel so the brass lips frame it.
  m.subtract(
    shapeFromPredicate(um(-inner - 1, cy - inner - 1, z0 + 1), um(inner + 1, cy + inner + 1, z1 - 1), (x, y) => {
      const a = octagonApothem(x / U, y / U - cy);
      return a < inner + 0.6 && a >= inner;
    }),
  );
  m.add(
    shapeFromPredicate(um(-inner - 1, cy - inner - 1, z0 + 1), um(inner + 1, cy + inner + 1, z1 - 1), (x, y) => {
      const a = octagonApothem(x / U, y / U - cy);
      return a < inner + 1.6 && a >= inner + 0.6;
    }),
    VoxelMat.EmberAmber,
  );
  // Warm pad on the front face of each segment (2 x 2, outer cells of the band, proud by one voxel).
  const pads: Array<[number, number, number, number]> = [
    [6, -1, 8, 1],
    [-8, -1, -6, 1],
    [-1, 6, 1, 8],
    [-1, -8, 1, -6],
    [4, 4, 6, 6],
    [-6, 4, -4, 6],
    [4, -6, 6, -4],
    [-6, -6, -4, -4],
  ];
  for (const [x0, y0, x1, y1] of pads) m.add(ub(x0, cy + y0, z1, x1, cy + y1, z1 + 1), VoxelMat.EmberAmber);

  // Yoke posts and brass collar under the ring.
  for (const sx of [-1, 1]) m.add(ub(sx > 0 ? 1 : -3, -1, z0, sx > 0 ? 3 : -1, cy - outer + 1, z1), VoxelMat.MetalGunmetal);
  m.add(ub(-3.5, 1, z0 - 0.5, 3.5, 2, z1 + 0.5), VoxelMat.MetalBrass);

  // Receiver with terracotta panels, amber charge lamps, skeletal stock and rubber butt pad.
  m.add(ub(-2, -4, -9, 2, -1, 9), VoxelMat.MetalGunmetal);
  m.paint(ub(-2, -3, -7, 2, -2, 3), (x) => (Math.abs(x) > U ? VoxelMat.PlasterTerracotta : VoxelMat.MetalGunmetal));
  m.add(prismShape('z', um(0, -2.5, 0), 1.2 * U, 9 * U, 11 * U), VoxelMat.MetalBrass); // emitter nozzle
  for (const z of [-6, -4, -2]) m.add(ub(-3, -2, z, -2, -1, z + 1), VoxelMat.EmberAmber);
  m.add(ub(-1, -3, -19, 1, -1, -9), VoxelMat.MetalGunmetal); // stock top bar
  m.add(capsuleShape(um(0, -9, -18.5), um(0, -4, -10), 1.05 * U), VoxelMat.MetalGunmetal); // stock strut
  m.add(roundedBoxShape(um(0, -5, -19.5), [1.5 * U, 4.5 * U, 0.5 * U], 0.4 * U), VoxelMat.DummyBlack); // butt pad

  const grip = pistolGrip(m, [0, -4, -3], 5, 0.22);
  return finish(m, grip);
}

function finish(model: ImplicitVoxelModel, gripM: Vec3, voxelSizeM = VIEWMODEL_VOXEL_SIZE_M): ViewmodelBuild {
  // The finer prop centres a voxel column on the long axis; the 2.5 cm tools put a corner line there.
  const latticeAnchorM: Vec3 = voxelSizeM === VIEWMODEL_VOXEL_SIZE_M ? [0, 0, 0] : [-voxelSizeM / 2, 0, 0];
  const placed = model.rasterize({ voxelSizeM, latticeAnchorM });
  return { volume: placed.volume, pivot: metresToLocalVoxel(placed, gripM) };
}

export function buildWeaponViewmodelVolume(id: ViewmodelWeaponId): ViewmodelBuild {
  switch (id) {
    case 'rocket_launcher':
      return buildRocketLauncher();
    case 'structural_winch':
      return buildStructuralWinch();
    case 'gravity_sling':
      return buildGravitySling();
    case 'portal_projector':
      return buildPortalProjector();
  }
}
