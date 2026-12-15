/**
 * First-person weapon viewmodels after visdev_3 (#01-#04) and the visdev_1 foreground launcher.
 *
 * The six PvP weapons are sculpted on one 1.5 cm lattice and built as rigs: a body plus the
 * moving parts their hand-free animation needs (breech, shutter, magazine, bolt, drum, barrel,
 * claws, rings, vents, indicator lamps, casings). Every part shares the body's lattice and grip
 * pivot, so at rest the parts reassemble the weapon voxel for voxel, and the composite volume
 * (lobby prop, showcase table, turntable) is the stamped union of the parts shown at rest.
 *
 * Unified grounded industrial look: matte gunmetal frames, weathered brass bands and fittings,
 * terracotta painted housings, yellow-black hazard chevrons and warm amber indicators. Every
 * glowing voxel is EmberAmber or CybercabLightbarWarm: no cool or blue emissive anywhere. No hand
 * or arm is ever part of a viewmodel.
 *
 * Local axes are +X right, +Y up and +Z forward (muzzle). Weapons are framed from the lower right,
 * so +X is the flank the camera sees, the top and the rear face the eye, and casings leave to the
 * camera's right through the -X flank.
 *
 * The 2.5 cm structural winch (#02) is kept as a Solo Sandbox showcase asset.
 */
import { VoxelMat } from '../shared/v4_protocol';
import type { PvpWeaponId, Quat, Vec3 } from '../shared/v4_protocol';
import type { ViewmodelWeaponId } from './assets';
import { hash3 } from './noise';
import { VoxelVolume } from './sculpt';
import {
  type BoundedShape,
  type MaterialField,
  type PlacedVolume,
  type PrismOptions,
  ImplicitVoxelModel,
  boxShape,
  frustumShape,
  metresToLocalVoxel,
  capsuleShape,
  mirrorSymmetricShape,
  prismShape,
  ringBandField,
  rotatedShape,
  roundedBoxShape,
  shapeFromPredicate,
  stampVolume,
} from './assets_geometry';

/** Lattice of the structural winch. */
export const WINCH_VOXEL_SIZE_M = 0.025;
/** Lattice of all six PvP weapons. */
export const WEAPON_VOXEL_SIZE_M = 0.015;

const U = WINCH_VOXEL_SIZE_M;
const V = WEAPON_VOXEL_SIZE_M;
const OCTAGON = { sides: 8, rotationRad: 0 } as const;
/** Voxel centres sit on x = i V; y and z voxel corners sit on whole multiples of V. */
const LATTICE_ANCHOR: Vec3 = [-V / 2, 0, 0];

interface ViewmodelBuild {
  volume: VoxelVolume;
  pivot: Vec3;
}

/** One rigid piece of a weapon rig. */
export interface WeaponRigPart {
  name: string;
  volume: VoxelVolume;
  /** The grip centre in this part's local voxel units. Every part of a rig shares the grip. */
  pivot: Vec3;
  /** False for parts only an animation shows (hot fins, spent casings, lamps that light up). */
  restVisible: boolean;
}

/** A hinge or reference point of a rig, in metres from the grip centre. */
export interface WeaponRigAnchor {
  point: Vec3;
  /** Unit rotation axis for hinges; omitted for plain points. */
  axis?: Vec3;
}

export interface WeaponRig {
  id: PvpWeaponId;
  voxelSizeM: number;
  parts: WeaponRigPart[];
  /** Named anchors: always `muzzle`; hinges and ejection ports by part. */
  anchors: Record<string, WeaponRigAnchor>;
  /** The parts shown at rest, stamped into one volume, pivot at the grip. */
  composite: ViewmodelBuild;
}

// -----------------------------------------------------------------------------------------------
// Lattice sculpting
// -----------------------------------------------------------------------------------------------

/** Inclusive voxel index ranges to a box (i centred on voxel centres, j and k from corners). */
const cells = (i0: number, i1: number, j0: number, j1: number, k0: number, k1: number): BoundedShape =>
  boxShape([(i0 - 0.5) * V, j0 * V, k0 * V], [(i1 + 0.5) * V, (j1 + 1) * V, (k1 + 1) * V]);

/** Centre of voxel (i, j, k) in metres. */
const centre = (i: number, j: number, k: number): Vec3 => [i * V, (j + 0.5) * V, (k + 0.5) * V];

/** A part under construction, addressed in voxel indices on the 1.5 cm lattice. */
class LatticePart {
  readonly model = new ImplicitVoxelModel();
  constructor(readonly restVisible = true) {}

  block(i0: number, i1: number, j0: number, j1: number, k0: number, k1: number, material: MaterialField): this {
    this.model.add(cells(i0, i1, j0, j1, k0, k1), material);
    return this;
  }

  clear(i0: number, i1: number, j0: number, j1: number, k0: number, k1: number): this {
    this.model.subtract(cells(i0, i1, j0, j1, k0, k1));
    return this;
  }

  paint(shape: BoundedShape, material: MaterialField, only?: readonly number[]): this {
    this.model.paint(shape, material, only);
    return this;
  }

  add(shape: BoundedShape, material: MaterialField): this {
    this.model.add(shape, material);
    return this;
  }

  carve(shape: BoundedShape): this {
    this.model.subtract(shape);
    return this;
  }

  /** Prism along Z through voxel centres (ci, cj), radius in voxels, k inclusive. */
  rodZ(ci: number, cj: number, radius: number, k0: number, k1: number, material: MaterialField, options: PrismOptions = {}): this {
    return this.add(rodZShape(ci, cj, radius, k0, k1, options), material);
  }

  /** Prism along X through voxel centres (cj, ck), radius in voxels, i inclusive. */
  rodX(cj: number, ck: number, radius: number, i0: number, i1: number, material: MaterialField): this {
    return this.add(prismShape('x', [0, (cj + 0.5) * V, (ck + 0.5) * V], radius * V, (i0 - 0.5) * V, (i1 + 0.5) * V), material);
  }
}

function rodZShape(ci: number, cj: number, radius: number, k0: number, k1: number, options: PrismOptions = {}): BoundedShape {
  const scaled = { ...options, innerRadius: options.innerRadius === undefined ? undefined : options.innerRadius * V };
  return prismShape('z', [ci * V, (cj + 0.5) * V, 0], radius * V, k0 * V, (k1 + 1) * V, scaled);
}

/** Collects named parts and anchors, then rasterises them on the shared lattice. */
class RigBuilder {
  private readonly parts = new Map<string, LatticePart>();
  private readonly anchorsM: Record<string, WeaponRigAnchor> = {};

  part(name: string, restVisible = true): LatticePart {
    let part = this.parts.get(name);
    if (!part) {
      part = new LatticePart(restVisible);
      this.parts.set(name, part);
    }
    return part;
  }

  /** A part copied from another model where `keep` holds (splits one sculpt into moving pieces). */
  split(name: string, source: ImplicitVoxelModel, keep: (x: number, y: number, z: number) => boolean): LatticePart {
    const part = this.part(name);
    const { min, max } = source.additiveBounds();
    part.add(shapeFromPredicate(min, max, (x, y, z) => keep(x, y, z) && source.sample(x, y, z) !== 0), (x, y, z) => source.sample(x, y, z));
    return part;
  }

  anchor(name: string, point: Vec3, axis?: Vec3): void {
    this.anchorsM[name] = axis ? { point, axis } : { point };
  }

  build(id: PvpWeaponId, gripM: Vec3): WeaponRig {
    const placed: Array<{ name: string; placed: PlacedVolume; restVisible: boolean }> = [];
    for (const [name, part] of this.parts) {
      const raster = part.model.rasterize({ voxelSizeM: V, latticeAnchorM: LATTICE_ANCHOR });
      if (raster.volume.solidCount === 0) throw new Error(`Weapon ${id} part ${name} is empty`);
      placed.push({ name, placed: raster, restVisible: part.restVisible });
    }
    const parts: WeaponRigPart[] = placed.map(({ name, placed: p, restVisible }) => ({ name, volume: p.volume, pivot: metresToLocalVoxel(p, gripM), restVisible }));
    const anchors: Record<string, WeaponRigAnchor> = {};
    for (const [name, anchor] of Object.entries(this.anchorsM)) {
      anchors[name] = { ...anchor, point: [anchor.point[0] - gripM[0], anchor.point[1] - gripM[1], anchor.point[2] - gripM[2]] };
    }
    return { id, voxelSizeM: V, parts, anchors, composite: composeAtRest(placed.filter((entry) => entry.restVisible).map((entry) => entry.placed), gripM) };
  }
}

/** Stamp volumes that share a lattice into one, keeping their metre placement. */
function composeAtRest(placed: PlacedVolume[], gripM: Vec3): ViewmodelBuild {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  const dims = (p: PlacedVolume): Vec3 => [p.volume.sx, p.volume.sy, p.volume.sz];
  for (const p of placed)
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a], p.originM[a]);
      max[a] = Math.max(max[a], p.originM[a] + dims(p)[a] * V);
    }
  const size = [0, 1, 2].map((a) => Math.round((max[a] - min[a]) / V));
  const volume = new VoxelVolume(size[0], size[1], size[2], V);
  for (const p of placed) {
    const offset: Vec3 = [0, 1, 2].map((a) => Math.round((p.originM[a] - min[a]) / V)) as Vec3;
    stampVolume(volume, p.volume, offset);
  }
  return { volume, pivot: metresToLocalVoxel({ volume, originM: min }, gripM) };
}

// -----------------------------------------------------------------------------------------------
// Finishes
// -----------------------------------------------------------------------------------------------

/**
 * A surface finish: a base colour broken by sparse patches drawn out along the long axis, with rare
 * single-voxel nicks. Shares are surface fractions. On a held weapon each material id selects a
 * finish in the foreground shading branch, which supplies the continuous grain, patina and paint
 * chips; the ids keep near tones so the same weapon still reads calmly on the showcase table.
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

const TERRACOTTA = wornFinish(371, VoxelMat.PlasterTerracotta, [VoxelMat.BrickWarm, 0.12], [VoxelMat.MetalGunmetal, 0.03]);
const COPPER = wornFinish(381, VoxelMat.BrickWarm, [VoxelMat.MetalBrass, 0.12], [VoxelMat.WoodPlank, 0.06]);
const BRASS = wornFinish(391, VoxelMat.MetalBrass, [VoxelMat.WoodPlank, 0.06], [VoxelMat.MetalGunmetal, 0.03]);
const RUBBER = wornFinish(395, VoxelMat.DummyBlack, [VoxelMat.Asphalt, 0.2]);

/** Diagonal yellow-black stripes, two voxels wide, across the plane of axes u and v. */
function hazardStripes(u: 0 | 1 | 2, v: 0 | 1 | 2): MaterialField {
  return (x, y, z) => {
    const p = [x / V, y / V, z / V];
    const field = (Math.floor((Math.round(p[u]) + Math.floor(p[v])) / 2) & 1) === 0 ? HAZARD_YELLOW : HAZARD_BLACK;
    return typeof field === 'number' ? field : field(x, y, z);
  };
}

/**
 * Raked pistol grip three voxels wide hanging from (jTop, kRear), with a brass butt cap and a
 * trigger guard ahead of it. Returns the grip centre in metres: every rig's pivot.
 */
function pistolGripPart(p: LatticePart, kRear: number, jTop: number, rake = 0.24): Vec3 {
  const hinge: Vec3 = [0, jTop * V, kRear * V];
  p.add(rotatedShape(cells(-1, 1, jTop - 9, jTop, kRear, kRear + 4), 'x', rake, hinge), DARK_IRON);
  p.add(rotatedShape(cells(1, 1, jTop - 8, jTop - 2, kRear + 1, kRear + 3), 'x', rake, hinge), RUSTED_BRONZE);
  p.add(rotatedShape(cells(-1, 1, jTop - 10, jTop - 10, kRear - 1, kRear + 4), 'x', rake, hinge), BRASS);
  p.block(-1, 1, jTop - 4, jTop - 4, kRear + 4, kRear + 9, RAW_IRON);
  p.block(-1, 1, jTop - 4, jTop, kRear + 9, kRear + 9, RAW_IRON);
  p.block(0, 0, jTop - 3, jTop, kRear + 6, kRear + 6, VoxelMat.MetalBrass);
  const c = Math.cos(rake), s = Math.sin(rake);
  const dy = -4.5 * V, dz = 2.5 * V;
  return [0, hinge[1] + c * dy - s * dz, hinge[2] + s * dy + c * dz];
}

/** A round ring band in the XY plane about (0, cyM), radii in voxels, k inclusive. */
function ringShape(cyM: number, outer: number, inner: number, k0: number, k1: number): BoundedShape {
  return prismShape('z', [0, cyM, 0], outer * V, k0 * V, (k1 + 1) * V, { innerRadius: inner * V });
}

// -----------------------------------------------------------------------------------------------
// #01 Rocket Launcher (M7 Demolition Launcher), after the visdev_1 foreground.
// -----------------------------------------------------------------------------------------------

/**
 * Winch-lattice pistol grip kept for the launcher (its pivot is locked by the lobby framing) and
 * the winch. `top` is in 2.5 cm units. Returns the grip centre in metres.
 */
function pistolGrip(model: ImplicitVoxelModel, top: Vec3, lengthU: number, rakeRad: number): Vec3 {
  const [, ty, tz] = top;
  const ub = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): BoundedShape =>
    boxShape([x0 * U, y0 * U, z0 * U], [x1 * U, y1 * U, z1 * U]);
  const hinge: Vec3 = [0, ty * U, tz * U];
  model.add(rotatedShape(ub(-1, ty - lengthU, tz - 2, 1, ty + 0.5, tz + 1), 'x', rakeRad, hinge), VoxelMat.MetalGunmetal);
  model.add(rotatedShape(ub(-1.2, ty - lengthU - 1, tz - 2.4, 1.2, ty - lengthU, tz + 1.4), 'x', rakeRad, hinge), VoxelMat.MetalBrass);
  // Trigger guard (bottom bar + front bow) and brass trigger blade.
  model.add(ub(-1, ty - 4, tz + 1, 1, ty - 3, tz + 5), VoxelMat.MetalGunmetal);
  model.add(ub(-1, ty - 4, tz + 4, 1, ty, tz + 5), VoxelMat.MetalGunmetal);
  model.add(ub(-0.6, ty - 2, tz + 2, 0.6, ty, tz + 3), VoxelMat.MetalBrass);
  const d = (-lengthU / 2) * U;
  return [0, ty * U + Math.cos(rakeRad) * d, (tz - 0.5) * U + Math.sin(rakeRad) * d];
}

/** The locked visdev_1 launcher shell, sculpted into `m`. Returns the grip centre in metres. */
function sculptLauncherShell(m: ImplicitVoxelModel): Vec3 {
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
  // The rig cuts the muzzle bore that holds the loaded warhead.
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
  return grip;
}

/**
 * The launcher rig: the locked shell, its rear four slices as a sliding breech with an exhaust
 * bell and a hinged blast shutter, a loaded warhead in the muzzle bore and the spent tube the
 * reload throws out of the back.
 */
function buildRocketLauncherRig(): WeaponRig {
  const shell = new ImplicitVoxelModel();
  const gripM = sculptLauncherShell(shell);
  // Muzzle bore through the end plate, dark at the bottom so the warhead reads against it.
  shell.subtract(rodZShape(0, -0.5, 3.4, 33, 39));
  shell.add(rodZShape(0, -0.5, 3.4, 32, 32), RUBBER);

  const rig = new RigBuilder();
  const breechStartM = -40 * V;
  rig.split('body', shell, (_x, _y, z) => z >= breechStartM);
  const breech = rig.split('breech', shell, (_x, _y, z) => z < breechStartM);
  // The casing's rear face centre: the exhaust axis.
  const exhaust: Vec3 = [-0.5 * V, -1 * V, 0];
  breech.add(frustumShape('z', exhaust, 5.6 * V, 4.6 * V, -48 * V, -44 * V, { ...OCTAGON, innerRadius: 3.2 * V }), RAW_IRON);
  breech.paint(boxShape([-8 * V, -8 * V, -48 * V], [8 * V, 6 * V, -47 * V]), BRASS);
  breech.add(prismShape('z', exhaust, 3.2 * V, -44 * V, -43 * V), RUBBER);
  rig.part('shutter').add(prismShape('z', exhaust, 3.1 * V, -47 * V, -46 * V), hazardStripes(0, 1));
  rig.anchor('shutter', [exhaust[0], exhaust[1] + 3.2 * V, -46.5 * V], [1, 0, 0]);
  const spent = rig.part('spent', false);
  spent.add(prismShape('z', exhaust, 2.8 * V, -47 * V, -41 * V, OCTAGON), RAW_IRON);
  spent.add(prismShape('z', exhaust, 3.0 * V, -47 * V, -46 * V, OCTAGON), BRASS);
  rig.anchor('spent', [exhaust[0], exhaust[1], -44 * V]);

  // Loaded warhead: steel body in the bore, hazard band at the mouth, brass ogive, steel fuse tip.
  const axisY = 0;
  rig.part('warhead').add(
    shapeFromPredicate([-3.2 * V, axisY - 3.2 * V, 33 * V], [3.2 * V, axisY + 3.2 * V, 44 * V], (x, y, z) => {
      const k = z / V;
      const r = k <= 39 ? 3.0 : 3.0 * Math.sqrt(Math.max(0, 1 - ((k - 39) / 5.2) ** 2));
      return Math.hypot(x, y - axisY) <= r * V;
    }),
    (x, y, z) => {
      const k = Math.floor(z / V);
      if (k >= 43) return VoxelMat.MetalGunmetal;
      if (k >= 41) return VoxelMat.MetalBrass;
      if (k >= 39) return Math.floor((Math.atan2(y - axisY, x) / Math.PI) * 4 + 8) % 2 === 0 ? VoxelMat.LaneYellow : VoxelMat.DummyBlack;
      return VoxelMat.MetalGunmetal;
    },
  );
  rig.anchor('muzzle', [0, axisY, 44 * V]);
  return rig.build('rocket_launcher', gripM);
}

// -----------------------------------------------------------------------------------------------
// #02 Kinetic Carbine (K-18 Breacher): industrial bullpup.
// -----------------------------------------------------------------------------------------------

/** Ammo counter pips on the carbine's rear deck. */
export const CARBINE_COUNTER_PIPS = 5;
/** Casings in flight at once. */
export const CARBINE_CASING_POOL = 4;

function buildKineticCarbineRig(): WeaponRig {
  const rig = new RigBuilder();
  const body = rig.part('body');
  // Receiver and bullpup stock, long edges bevelled.
  body.block(-3, 3, -4, 4, -22, 6, DARK_IRON);
  for (const i of [-3, 3]) for (const j of [-4, 4]) body.clear(i, i, j, j, -22, 6);
  body.block(-2, 2, 5, 5, -21, 5, RAW_IRON); // top deck
  body.block(-3, 3, -4, 4, -23, -23, RUBBER); // butt pad
  // Painted housing panels, the rear one on the seen flank in hazard chevrons.
  body.block(4, 4, -3, 2, -21, -18, hazardStripes(1, 2));
  body.block(4, 4, -3, 2, -6, 4, TERRACOTTA);
  body.block(-4, -4, -3, 2, -21, 4, TERRACOTTA);
  // Bolt channel and the ejection port on the far (camera-right) flank.
  body.clear(-4, 1, 0, 2, -12, -2);
  body.block(-4, -4, -1, -1, -7, -1, BRASS); // port sill
  // Charging-handle slot above the front panel.
  body.clear(2, 4, 2, 2, -10, -1);
  // Side magazine well, a steel collar round a dark mouth.
  body.block(4, 4, -4, 3, -17, -7, RAW_IRON);
  body.block(4, 4, -3, 2, -16, -8, RUBBER);
  // Brass rail with cross slots, aperture rear sight on it.
  body.block(-1, 1, 6, 6, -10, 4, (_x, _y, z) => (Math.floor(z / V) & 1 ? VoxelMat.MetalGunmetal : VoxelMat.MetalBrass));
  body.block(-2, 2, 7, 7, -9, -6, FRAME_IRON);
  body.add(prismShape('z', [0, 10.5 * V, 0], 2.7 * V, -8 * V, -6 * V, { innerRadius: 1.3 * V }), FRAME_IRON);
  // Ammo counter housing: five pip sockets on the rear deck, lit by the pip parts.
  body.block(0, 2, 6, 6, -21, -11, RUBBER);
  for (let n = 0; n < CARBINE_COUNTER_PIPS; n++) body.clear(1, 1, 6, 6, -20 + 2 * n, -20 + 2 * n);
  // Vented octagonal barrel shroud with brass bands, the barrel showing through the vents.
  body.rodZ(0, 0, 3.6, 7, 22, RAW_IRON, OCTAGON);
  for (const k of [9, 12, 15, 18]) {
    body.clear(-1, 1, 2, 4, k, k + 1);
    body.clear(2, 4, -1, 1, k, k + 1);
  }
  for (const k of [7, 22]) body.rodZ(0, 0, 3.9, k, k, BRASS, OCTAGON);
  body.rodZ(0, 0, 1.5, 7, 28, VoxelMat.MetalGunmetal);
  body.block(-2, 2, -5, -4, 7, 16, DARK_IRON); // handguard
  // Muzzle brake with side ports and a brass ring.
  body.rodZ(0, 0, 2.5, 26, 29, RAW_IRON, OCTAGON);
  body.clear(2, 3, 0, 0, 27, 28).clear(-3, -2, 0, 0, 27, 28);
  body.rodZ(0, 0, 2.7, 25, 25, BRASS, OCTAGON);
  // Front post with protective ears.
  body.block(0, 0, 4, 8, 20, 21, RAW_IRON);
  for (const i of [-2, 2]) body.block(i, i, 4, 7, 20, 21, FRAME_IRON);
  const gripM = pistolGripPart(body, -3, -5);

  // Side magazine: steel box, brass ribs, brass cartridge noses along its top.
  const magazine = rig.part('magazine');
  magazine.block(5, 7, -3, 2, -16, -8, DARK_IRON);
  for (const k of [-15, -12, -9]) magazine.block(8, 8, -3, 2, k, k, BRASS);
  magazine.block(5, 8, -4, -4, -17, -7, RAW_IRON);
  for (let k = -15; k <= -9; k += 2) magazine.block(6, 6, 3, 3, k, k, VoxelMat.MetalBrass);
  rig.anchor('magazine', [6.5 * V, -1 * V, -12 * V]);

  // Bolt carrier in the channel, its brass charging handle out through the slot.
  const bolt = rig.part('bolt');
  bolt.block(-2, 1, 0, 2, -6, -2, WORN_STEEL);
  bolt.block(2, 4, 2, 2, -3, -2, RAW_IRON);
  bolt.block(5, 6, 2, 4, -3, -2, BRASS);
  bolt.block(7, 7, 3, 3, -3, -2, VoxelMat.MetalBrass);

  for (let n = 0; n < CARBINE_COUNTER_PIPS; n++) rig.part(`pip${n}`).block(1, 1, 6, 6, -20 + 2 * n, -20 + 2 * n, VoxelMat.EmberAmber);
  for (let n = 0; n < CARBINE_CASING_POOL; n++) {
    const casing = rig.part(`casing${n}`, false);
    casing.block(-4, -3, 1, 2, -4, -3, VoxelMat.MetalBrass);
    casing.block(-4, -3, 1, 2, -5, -5, AGED_TAN);
  }
  rig.anchor('eject', [-3.5 * V, 2 * V, -3.5 * V]);
  rig.anchor('muzzle', [0, 0.5 * V, 30 * V]);
  return rig.build('kinetic_carbine', gripM);
}

// -----------------------------------------------------------------------------------------------
// #03 Thermal Cutter: industrial plasma-torch shear.
// -----------------------------------------------------------------------------------------------

/** Heat-sink fin positions (k) on the cutter's top. */
const CUTTER_FINS = [-17, -15, -13, -11, -9, -7, -5];

function buildThermalCutterRig(): WeaponRig {
  const rig = new RigBuilder();
  const body = rig.part('body');
  body.block(-4, 4, -4, 4, -20, -2, DARK_IRON);
  for (const i of [-4, 4]) for (const j of [-4, 4]) body.clear(i, i, j, j, -20, -2);
  body.block(5, 5, -3, 2, -17, -4, TERRACOTTA);
  body.block(-5, -5, -3, 2, -17, -4, TERRACOTTA);
  body.block(-3, 3, 5, 5, -19, -3, RAW_IRON);
  body.block(-2, 2, 5, 5, -21, -19, VoxelMat.EmberAmber); // glowing grille under the vent hatch
  body.block(-3, 3, -4, 4, -21, -21, RAW_IRON);
  // Copper-wound coil chamber between steel flanges.
  body.rodZ(0, 0, 4.2, -1, 9, ringBandField('z', V, VoxelMat.BrickWarm, VoxelMat.MetalBrass), OCTAGON);
  for (const k of [-2, 10]) body.rodZ(0, 0, 5, k, k, RAW_IRON, OCTAGON);
  // Front yoke carrying the prongs, chevrons on its seen face, brass emitter nozzle.
  body.block(-2, 2, -6, 7, 10, 12, RAW_IRON);
  body.block(3, 3, -5, 6, 10, 12, hazardStripes(1, 2));
  body.rodZ(0, 0, 2, 11, 12, BRASS, OCTAGON);
  const gripM = pistolGripPart(body, -12, -5);

  // Heat-sink fins: brass when cool, copper and ember-hot when the cutter runs hot.
  const fins = rig.part('fins');
  const hot = rig.part('fins_hot', false);
  for (const k of CUTTER_FINS) {
    fins.block(-4, 4, 6, 9, k, k, (x, y, z) => (Math.floor(y / V) >= 9 ? VoxelMat.MetalBrass : AGED_TAN_AT(x, y, z)));
    hot.block(-4, 4, 6, 7, k, k, COPPER);
    hot.block(-4, 4, 8, 9, k, k, VoxelMat.EmberAmber);
  }
  // Vent hatch over the grille, hinged at its front edge.
  rig.part('vent').block(-3, 3, 6, 6, -21, -19, hazardStripes(0, 2));
  rig.anchor('vent', [0, 6 * V, -18 * V], [1, 0, 0]);

  // Twin copper-wound prongs bending in toward the beam line.
  const prong = (name: string, side: 1 | -1): void => {
    const p = rig.part(name);
    const jc = side > 0 ? 5 : -5;
    p.rodZ(0, jc, 1.3, 13, 28, RAW_IRON);
    for (let k = 14; k <= 26; k += 2) p.rodZ(0, jc, 1.95, k, k, COPPER);
    const row = (j: number): number => (side > 0 ? j : -j);
    p.block(-1, 1, Math.min(row(4), row(5)), Math.max(row(4), row(5)), 29, 30, BRASS);
    p.block(-1, 1, Math.min(row(3), row(4)), Math.max(row(3), row(4)), 31, 32, BRASS);
    p.block(0, 0, Math.min(row(2), row(3)), Math.max(row(2), row(3)), 33, 33, VoxelMat.MetalBrass);
  };
  prong('prong_upper', 1);
  prong('prong_lower', -1);
  // Amber filament with a warm-white core along the beam line.
  const filament = rig.part('filament');
  filament.rodZ(0, 0, 1.05, 13, 30, VoxelMat.EmberAmber);
  filament.rodZ(0, 0, 0.5, 14, 29, VoxelMat.CybercabLightbarWarm);
  rig.anchor('muzzle', [0, 0.5 * V, 32 * V]);
  return rig.build('thermal_cutter', gripM);
}

/** Aged brass sampled as a value (for fields that mix it with a plain material). */
const AGED_TAN_AT = (x: number, y: number, z: number): number => (typeof AGED_TAN === 'number' ? AGED_TAN : AGED_TAN(x, y, z));

// -----------------------------------------------------------------------------------------------
// #04 Frag Mortar: break-top rotary four-drum demolition launcher.
// -----------------------------------------------------------------------------------------------

/** Chamber angles (radians) on the mortar drum. */
const MORTAR_CHAMBERS = [0.25, 0.75, 1.25, 1.75].map((turn) => turn * Math.PI);

function buildFragMortarRig(): WeaponRig {
  const rig = new RigBuilder();
  const body = rig.part('body');
  body.block(-4, 4, -6, 4, -24, -6, DARK_IRON);
  for (const i of [-4, 4]) for (const j of [-6, 4]) body.clear(i, i, j, j, -24, -6);
  body.block(5, 5, -4, 3, -21, -8, TERRACOTTA);
  body.block(-5, -5, -4, 3, -21, -8, TERRACOTTA);
  body.block(-3, 3, 5, 5, -23, -15, hazardStripes(0, 2));
  body.block(-3, 3, 5, 5, -14, -6, RAW_IRON);
  body.block(-4, 4, -6, 4, -25, -25, RUBBER);
  // Rear standing plate, latch catch for the top strap, lower cradle and hinge knuckle.
  body.block(-6, 6, -7, 9, -5, -4, DARK_IRON);
  body.block(-1, 1, 10, 10, -5, -3, BRASS);
  body.block(-4, 4, -9, -8, -5, 8, RAW_IRON);
  body.rodX(-8, 9, 1.4, -1, 1, BRASS);
  // Fuse lamp housing on the seen flank.
  body.block(6, 6, -1, 2, -13, -10, RAW_IRON);
  const gripM = pistolGripPart(body, -14, -7);
  rig.part('lamp').block(7, 7, 0, 1, -12, -11, VoxelMat.EmberAmber);

  // Rotary drum: steel end discs, spindle, four brass chambers with terracotta shell bases.
  const drum = rig.part('drum');
  drum.rodZ(0, 0, 3, -3, 8, RAW_IRON, OCTAGON);
  for (const k of [-3, 8]) drum.rodZ(0, 0, 7, k, k, RAW_IRON, OCTAGON);
  drum.rodZ(0, 0, 1.2, -3, 9, VoxelMat.MetalGunmetal);
  MORTAR_CHAMBERS.forEach((angle, n) => {
    const ci = 4.2 * Math.cos(angle), cj = 4.2 * Math.sin(angle);
    drum.rodZ(ci, cj, 2.4, -2, 7, n === 0 ? ringBandField('z', 2 * V, VoxelMat.LaneYellow, VoxelMat.MetalBrass) : BRASS);
    drum.carve(rodZShape(ci, cj, 1.8, 8, 8));
    drum.rodZ(ci, cj, 1.6, 7, 8, TERRACOTTA);
  });
  rig.anchor('drum', [0, 0.5 * V, 0], [0, 0, 1]);

  // Barrel assembly: banded octagonal tube with a dark bore, top strap over the drum, foregrip.
  const barrel = rig.part('barrel');
  barrel.rodZ(0, 0, 5.6, 10, 28, RAW_IRON, OCTAGON);
  barrel.paint(rodZShape(0, 0, 6.2, 13, 15), TERRACOTTA);
  barrel.paint(rodZShape(0, 0, 6.2, 23, 25), TERRACOTTA);
  barrel.paint(rodZShape(0, 0, 6.2, 18, 20), hazardStripes(0, 2));
  barrel.carve(rodZShape(0, 0, 3.6, 11, 29));
  barrel.rodZ(0, 0, 3.6, 10, 10, RUBBER);
  barrel.rodZ(0, 0, 6.3, 27, 28, BRASS, { ...OCTAGON, innerRadius: 3.6 });
  barrel.block(-2, 2, 8, 9, -3, 12, RAW_IRON);
  barrel.block(-2, 2, 6, 7, 10, 12, RAW_IRON);
  barrel.block(-2, 2, 10, 12, 10, 11, FRAME_IRON).clear(-1, 1, 11, 12, 10, 11);
  for (const i of [-3, 2]) barrel.block(i, i + 1, -9, -5, 9, 13, DARK_IRON);
  barrel.block(-1, 1, -12, -6, 16, 19, DARK_IRON);
  barrel.block(-1, 1, -13, -13, 15, 20, BRASS);
  rig.anchor('barrel', [0, -7.5 * V, 9.5 * V], [1, 0, 0]);
  rig.anchor('muzzle', [0, 0.5 * V, 29 * V]);
  return rig.build('frag_mortar', gripM);
}

// -----------------------------------------------------------------------------------------------
// #05 Grav Sling: three-prong magnetic claw.
// -----------------------------------------------------------------------------------------------

export const SLING_CLAWS = 3;
export const SLING_CHARGE_LAMPS = 3;

function buildGravitySlingRig(): WeaponRig {
  const rig = new RigBuilder();
  const axisY = 0.5 * V;
  const body = rig.part('body');
  body.block(-5, 5, -5, 6, -22, -9, DARK_IRON);
  for (const i of [-5, 5]) for (const j of [-5, 6]) body.clear(i, i, j, j, -22, -9);
  body.block(6, 6, -3, 4, -20, -11, TERRACOTTA);
  body.block(-6, -6, -3, 4, -20, -11, TERRACOTTA);
  body.block(-4, 4, 7, 7, -21, -10, RAW_IRON);
  body.block(-4, 4, 7, 7, -21, -17, hazardStripes(0, 2));
  body.rodZ(0, 0, 4, -24, -23, BRASS, OCTAGON);
  // Charge lamp strip with three sockets.
  body.block(2, 4, 8, 8, -15, -9, RUBBER);
  for (let n = 0; n < SLING_CHARGE_LAMPS; n++) body.clear(3, 3, 8, 8, -14 + 2 * n, -14 + 2 * n);
  // Brass and copper coil body between steel flanges, copper feed pipe over it.
  body.rodZ(0, 0, 5.6, -8, 9, ringBandField('z', V, VoxelMat.MetalBrass, VoxelMat.BrickWarm), OCTAGON);
  for (const k of [-8, 0, 9]) body.rodZ(0, 0, 6.6, k, k, RAW_IRON, OCTAGON);
  body.block(-1, 1, 6, 8, -7, -6, COPPER).block(-1, 1, 6, 8, 6, 7, COPPER).block(-1, 1, 9, 10, -7, 7, COPPER);
  for (const k of [-4, 2]) body.block(-2, 2, 9, 9, k, k + 1, BRASS);
  // Emitter collar.
  body.rodZ(0, 0, 5.6, 10, 12, RAW_IRON, { ...OCTAGON, innerRadius: 3.4 });
  const gripM = pistolGripPart(body, -16, -6);
  for (let n = 0; n < SLING_CHARGE_LAMPS; n++) rig.part(`charge${n}`).block(3, 3, 8, 8, -14 + 2 * n, -14 + 2 * n, VoxelMat.EmberAmber);

  // Warm core and the flare ring that pulses round it while something is held.
  const core = rig.part('core');
  core.add(prismShape('z', [0, axisY, 0], 3.1 * V, 11 * V, 16 * V, OCTAGON), VoxelMat.EmberAmber);
  core.add(prismShape('z', [0, axisY, 0], 1.6 * V, 12 * V, 15 * V), VoxelMat.CybercabLightbarWarm);
  rig.part('core_flare', false).add(prismShape('z', [0, axisY, 0], 5.2 * V, 13 * V, 15 * V, { innerRadius: 4 * V }), VoxelMat.EmberAmber);
  rig.anchor('core', [0, axisY, 13.5 * V]);

  // Three claws, authored on top and turned 120 degrees apart: steel knuckle, brass arm, an
  // inward hook and a steel tooth.
  const claw: BoundedShape = shapeFromPredicate([-1.5 * V, axisY + 2 * V, 11 * V], [1.5 * V, axisY + 8 * V, 27 * V], (x, y, z) => {
    if (Math.abs(x) > 1.01 * V) return false;
    const r = (y - axisY) / V, k = z / V;
    if (k < 11) return false;
    if (k < 14) return r >= 5.7 && r < 7.6;
    if (k < 21) return r >= 5.6 && r < 7.6;
    if (k < 23) return r >= 4.6 && r < 6.6;
    if (k < 25) return r >= 3.6 && r < 5.6;
    if (k < 27) return r >= 2.6 && r < 4.6;
    return false;
  });
  const clawMaterial: MaterialField = (_x, y, z) => {
    const k = z / V;
    if (k < 14 || k >= 25) return typeof RAW_IRON === 'number' ? RAW_IRON : RAW_IRON(_x, y, z);
    return typeof BRASS === 'number' ? BRASS : BRASS(_x, y, z);
  };
  for (let n = 0; n < SLING_CLAWS; n++) {
    const angle = (n * Math.PI * 2) / SLING_CLAWS;
    rig.part(`claw${n}`).add(rotatedShape(claw, 'z', angle, [0, axisY, 0]), clawMaterial);
    rig.anchor(`claw${n}`, [-Math.sin(angle) * 6.3 * V, axisY + Math.cos(angle) * 6.3 * V, 12.5 * V], [Math.cos(angle), Math.sin(angle), 0]);
  }
  rig.anchor('muzzle', [0, axisY, 26 * V]);
  return rig.build('gravity_sling', gripM);
}

// -----------------------------------------------------------------------------------------------
// #06 Portal Ring: twin brass-rimmed aperture rings with amber arc coils.
// -----------------------------------------------------------------------------------------------

/** Ring centre height above the grip line, in voxels (row centre). */
const PORTAL_RING_ROW = 12;
const PORTAL_SEGMENTS = 8;

function buildPortalProjectorRig(): WeaponRig {
  const rig = new RigBuilder();
  const cy = (PORTAL_RING_ROW + 0.5) * V;
  const body = rig.part('body');
  body.block(-3, 3, -6, -1, -18, 8, DARK_IRON);
  for (const i of [-3, 3]) for (const j of [-6, -1]) body.clear(i, i, j, j, -18, 8);
  body.block(4, 4, -5, -2, -15, 2, TERRACOTTA);
  body.block(-4, -4, -5, -2, -15, 2, TERRACOTTA);
  body.block(-2, 2, 0, 0, -17, -4, RAW_IRON);
  body.block(-2, 2, 0, 0, -17, -13, hazardStripes(0, 2));
  // Skeletal stock and rubber butt pad.
  body.block(-1, 1, -3, -1, -30, -19, RAW_IRON);
  body.add(capsuleShape(centre(0, -12, -30), centre(0, -6, -19), 1.1 * V), RAW_IRON);
  body.block(-2, 2, -13, -1, -31, -31, RUBBER);
  // Yoke posts and brass collar under the rings, brass nozzle at the front of the receiver.
  for (const i of [-5, 4]) body.block(i, i + 1, -1, 3, -1, 8, RAW_IRON);
  body.block(-5, 5, 0, 0, -1, 8, BRASS);
  body.rodZ(0, -4, 1.6, 9, 12, BRASS, OCTAGON);
  // End lamp housings on the seen flank.
  body.block(5, 5, -4, -2, -13, -8, RUBBER);
  const gripM = pistolGripPart(body, -10, -7);
  rig.part('end0').block(6, 6, -3, -3, -12, -11, VoxelMat.EmberAmber);
  rig.part('end1', false).block(6, 6, -3, -3, -10, -9, VoxelMat.EmberAmber);

  const segmentOf = (x: number, y: number): number => ((Math.floor((Math.atan2(y - cy, x) / (Math.PI * 2)) * PORTAL_SEGMENTS + PORTAL_SEGMENTS) % PORTAL_SEGMENTS) + PORTAL_SEGMENTS) % PORTAL_SEGMENTS;
  const ringFace = (rimBrass: boolean): MaterialField => (x, y, z) => {
    const r = Math.hypot(x, y - cy) / V;
    if (r > 9.1 || (rimBrass && r < 7.3)) return typeof BRASS === 'number' ? BRASS : BRASS(x, y, z);
    const iron = segmentOf(x, y) % 2 === 0 ? RAW_IRON : DARK_IRON;
    return typeof iron === 'number' ? iron : iron(x, y, z);
  };
  const rear = rig.part('ring_rear');
  rear.add(ringShape(cy, 10, 6.5, -1, 2), ringFace(false));
  const front = rig.part('ring_front');
  front.add(ringShape(cy, 10, 6.5, 5, 8), ringFace(true));
  front.carve(ringShape(cy, 7.3, 6.5, 6, 8));
  front.add(ringShape(cy, 7.3, 6.5, 6, 7), VoxelMat.EmberAmber);
  for (let n = 0; n < PORTAL_SEGMENTS; n++) {
    const a = ((n + 0.5) / PORTAL_SEGMENTS) * Math.PI * 2;
    front.add(prismShape('z', [Math.cos(a) * 8.3 * V, cy + Math.sin(a) * 8.3 * V, 0], 1.15 * V, 9 * V, 10 * V), VoxelMat.EmberAmber);
    rear.add(prismShape('z', [Math.cos(a) * 8.3 * V, cy + Math.sin(a) * 8.3 * V, 0], 1.0 * V, -2 * V, -1 * V), BRASS);
  }
  // Amber arc coils bridging the rings, each capped in brass where it meets them.
  const arcs = rig.part('arcs');
  for (let n = 0; n < PORTAL_SEGMENTS; n++) {
    const a = (n / PORTAL_SEGMENTS) * Math.PI * 2;
    const at: Vec3 = [Math.cos(a) * 8.2 * V, cy + Math.sin(a) * 8.2 * V, 0];
    arcs.add(prismShape('z', at, 1.2 * V, 3 * V, 5 * V), (_x, _y, z) => (Math.floor(z / V) === 4 ? VoxelMat.EmberAmber : VoxelMat.MetalBrass));
  }
  rig.anchor('ring', [0, cy, 0], [0, 0, 1]);
  rig.anchor('muzzle', [0, cy, 10 * V]);
  return rig.build('portal_projector', gripM);
}

// -----------------------------------------------------------------------------------------------
// Structural winch / cable puller (2.5 cm, Solo Sandbox showcase asset)
// -----------------------------------------------------------------------------------------------

/** Winch-lattice box from 2.5 cm voxel-unit corners. */
const ub = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): BoundedShape =>
  boxShape([x0 * U, y0 * U, z0 * U], [x1 * U, y1 * U, z1 * U]);

/** Winch-lattice voxel-unit point to metres. */
const um = (x: number, y: number, z: number): Vec3 => [x * U, y * U, z * U];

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
  return finishWinch(m, grip);
}

function finishWinch(model: ImplicitVoxelModel, gripM: Vec3): ViewmodelBuild {
  const placed = model.rasterize({ voxelSizeM: WINCH_VOXEL_SIZE_M, latticeAnchorM: [0, 0, 0] });
  return { volume: placed.volume, pivot: metresToLocalVoxel(placed, gripM) };
}

// -----------------------------------------------------------------------------------------------
// Entry points
// -----------------------------------------------------------------------------------------------

const RIG_BUILDERS: Record<PvpWeaponId, () => WeaponRig> = {
  rocket_launcher: buildRocketLauncherRig,
  kinetic_carbine: buildKineticCarbineRig,
  thermal_cutter: buildThermalCutterRig,
  frag_mortar: buildFragMortarRig,
  gravity_sling: buildGravitySlingRig,
  portal_projector: buildPortalProjectorRig,
};

const rigCache = new Map<PvpWeaponId, WeaponRig>();

/** The animated rig of a PvP weapon. Built once and shared: treat it as immutable. */
export function buildWeaponRig(id: PvpWeaponId): WeaponRig {
  let rig = rigCache.get(id);
  if (!rig) {
    rig = RIG_BUILDERS[id]();
    rigCache.set(id, rig);
  }
  return rig;
}

/** One volume per weapon (the rest pose for PvP weapons), pivot at the main grip. */
export function buildWeaponViewmodelVolume(id: ViewmodelWeaponId): ViewmodelBuild {
  return id === 'structural_winch' ? buildStructuralWinch() : buildWeaponRig(id).composite;
}

/** Rotate a weapon-local vector by a unit quaternion (x, y, z, w). */
export function rotateByQuat(q: Quat, v: Vec3): Vec3 {
  const [x, y, z, w] = q;
  const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}
