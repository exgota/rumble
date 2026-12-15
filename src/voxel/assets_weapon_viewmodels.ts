/**
 * First-person weapon viewmodels after visdev_3 (#01-#04) and the visdev_1 foreground launcher.
 *
 * The six PvP weapons are sculpted on one 1 cm hero lattice and built as rigs: a body plus the
 * moving parts their hand-free animation needs (breech, shutter, bolt, magazine, drum, barrel,
 * latch, ladder sight, claws, rings, fins, indicator lamps, casings). Every part shares the body's
 * lattice and grip pivot, so at rest the parts reassemble the weapon voxel for voxel, and the
 * composite volume (lobby prop, showcase table, turntable) is the stamped union of the parts shown
 * at rest. Lattice indices below are centimetres.
 *
 * Unified grounded industrial look in three tones: brushed and matte gunmetal frames, weathered
 * and rubbed brass fittings, copper windings and pipes, terracotta painted cowlings,
 * yellow-black hazard chevrons and warm amber indicators. Every glowing voxel is EmberAmber or
 * CybercabLightbarWarm: no cool or blue emissive anywhere. No hand or arm is ever part of a
 * viewmodel.
 *
 * Material ids are chosen for the held-weapon shading branch: RoofSlate is brushed steel,
 * MetalGunmetal and Asphalt are the darker gunmetal tones, MetalBrass is aged brass and
 * CybercabGold its rubbed edges, BrickRed is terracotta paint and copper, PlasterCoral is the
 * bright crown of a copper winding. BrickWarm and PlasterTerracotta are never used here: the
 * viewmodel branch renders them as near-black enamel.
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
  capsuleShape,
  frustumShape,
  metresToLocalVoxel,
  mirrorSymmetricShape,
  prismShape,
  rotatedShape,
  shapeFromPredicate,
  stampVolume,
} from './assets_geometry';

/** Lattice of the structural winch. */
export const WINCH_VOXEL_SIZE_M = 0.025;
/** Hero lattice of all six PvP weapons: 1 cm. */
export const WEAPON_VOXEL_SIZE_M = 0.01;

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
// Lattice sculpting (indices in centimetres)
// -----------------------------------------------------------------------------------------------

const cellI = (x: number): number => Math.round(x / V);
const cellJ = (y: number): number => Math.floor(y / V + 1e-7);
const cellK = (z: number): number => Math.floor(z / V + 1e-7);

/** Inclusive voxel index ranges to a box (i centred on voxel centres, j and k from corners). */
const cells = (i0: number, i1: number, j0: number, j1: number, k0: number, k1: number): BoundedShape =>
  boxShape([(i0 - 0.5) * V, j0 * V, k0 * V], [(i1 + 0.5) * V, (j1 + 1) * V, (k1 + 1) * V]);

/** Centre of voxel (i, j, k) in metres. */
const centre = (i: number, j: number, k: number): Vec3 => [i * V, (j + 0.5) * V, (k + 0.5) * V];

/** A point given in centimetres (x on voxel centres, y and z continuous). */
const cm = (x: number, y: number, z: number): Vec3 => [x * V, y * V, z * V];

/**
 * A cell box whose four edges along Z are bevelled at 45 degrees: `top` cells off the two upper
 * edges, `bottom` off the two lower ones, and `ends` cells off the edges round the front and rear
 * faces.
 */
function bevelCells(i0: number, i1: number, j0: number, j1: number, k0: number, k1: number, top: number, bottom = top, ends = 0): BoundedShape {
  const box = cells(i0, i1, j0, j1, k0, k1);
  return shapeFromPredicate(box.min, box.max, (x, y, z) => {
    const i = cellI(x), j = cellJ(y), k = cellK(z);
    if (i < i0 || i > i1 || j < j0 || j > j1 || k < k0 || k > k1) return false;
    const side = Math.min(i - i0, i1 - i), up = j1 - j, down = j - j0;
    if (side + up < top || side + down < bottom) return false;
    if (ends > 0) {
      const end = Math.min(k - k0, k1 - k);
      if (end + side < ends || end + Math.min(up, down) < ends) return false;
    }
    return true;
  });
}

/** A cell box whose four vertical edges (along Y) are bevelled by `chamfer` cells. */
function bevelCellsY(i0: number, i1: number, j0: number, j1: number, k0: number, k1: number, chamfer: number): BoundedShape {
  const box = cells(i0, i1, j0, j1, k0, k1);
  return shapeFromPredicate(box.min, box.max, (x, y, z) => {
    const i = cellI(x), j = cellJ(y), k = cellK(z);
    if (i < i0 || i > i1 || j < j0 || j > j1 || k < k0 || k > k1) return false;
    return Math.min(i - i0, i1 - i) + Math.min(k - k0, k1 - k) >= chamfer;
  });
}

/** Prism along Z through voxel centres (ci, cj), radius in voxels, k inclusive. */
function rodZShape(ci: number, cj: number, radius: number, k0: number, k1: number, options: PrismOptions = {}): BoundedShape {
  const scaled = { ...options, innerRadius: options.innerRadius === undefined ? undefined : options.innerRadius * V };
  return prismShape('z', [ci * V, (cj + 0.5) * V, 0], radius * V, k0 * V, (k1 + 1) * V, scaled);
}

/** A round ring band in the XY plane about (0, cyM), radii in voxels, k inclusive. */
function ringShape(cyM: number, outer: number, inner: number, k0: number, k1: number): BoundedShape {
  return prismShape('z', [0, cyM, 0], outer * V, k0 * V, (k1 + 1) * V, { innerRadius: inner * V });
}

/**
 * A helical winding round an axis along Z through (ci, cyCm): a ridge between radii rIn and rOut
 * that climbs one `pitch` (cm) per turn, `duty` of each pitch solid.
 */
function helixZShape(ci: number, cyCm: number, rIn: number, rOut: number, k0: number, k1: number, pitch: number, duty: number): BoundedShape {
  return shapeFromPredicate(cm(ci - rOut - 1, cyCm - rOut - 1, k0), cm(ci + rOut + 1, cyCm + rOut + 1, k1 + 1), (x, y, z) => {
    const dx = x / V - ci, dy = y / V - cyCm;
    const r = Math.hypot(dx, dy);
    if (r < rIn || r > rOut) return false;
    const t = (z / V - k0) / pitch - Math.atan2(dy, dx) / (Math.PI * 2);
    return t - Math.floor(t) < duty;
  });
}

/** A part under construction, addressed in voxel indices on the 1 cm lattice. */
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

  /** Recolour solid cells of a box. */
  tint(i0: number, i1: number, j0: number, j1: number, k0: number, k1: number, material: MaterialField): this {
    this.model.paint(cells(i0, i1, j0, j1, k0, k1), material);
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

  /** Prism along Y through voxel centres (ci, ck), radius in voxels, j inclusive. */
  rodY(ci: number, ck: number, radius: number, j0: number, j1: number, material: MaterialField): this {
    return this.add(prismShape('y', [ci * V, 0, (ck + 0.5) * V], radius * V, j0 * V, (j1 + 1) * V), material);
  }

  /** A bent pipe through points given in centimetres, a brass collar at every bend. */
  pipe(points: readonly Vec3[], radius: number, material: MaterialField, collar?: MaterialField): this {
    for (let n = 1; n < points.length; n++) this.add(capsuleShape(cm(...points[n - 1]), cm(...points[n]), radius * V), material);
    if (collar !== undefined) for (let n = 1; n < points.length - 1; n++) this.add(capsuleShape(cm(...points[n]), cm(...points[n]), (radius + 0.7) * V), collar);
    return this;
  }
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
 * chips.
 */
function wornFinish(salt: number, base: number, ...patches: ReadonlyArray<readonly [number, number]>): (x: number, y: number, z: number) => number {
  return (x, y, z) => {
    const i = cellI(x), j = cellJ(y), k = cellK(z);
    let draw = hash3(i >> 1, j >> 1, Math.floor((k + 3 * (i >> 1)) / 7), salt);
    if (hash3(i, j, k, salt + 1) < 0.03) draw = hash3(k, i, j, salt + 2);
    for (const [material, share] of patches) {
      draw -= share;
      if (draw < 0) return material;
    }
    return base;
  };
}

type Finish = (x: number, y: number, z: number) => number;

/** Brushed steel: the light gunmetal of the main bodies. */
const STEEL = wornFinish(301, VoxelMat.RoofSlate, [VoxelMat.MetalGunmetal, 0.2], [VoxelMat.Asphalt, 0.04]);
/** Matte gunmetal: frames, rails, rings and trim. */
const GUNMETAL = wornFinish(305, VoxelMat.MetalGunmetal, [VoxelMat.RoofSlate, 0.16], [VoxelMat.Asphalt, 0.12]);
/** Blackened iron for recesses, vent floors and grooves. */
const DARK_IRON = wornFinish(311, VoxelMat.Asphalt, [VoxelMat.MetalGunmetal, 0.2], [VoxelMat.DummyBlack, 0.12]);
const RUBBER = wornFinish(395, VoxelMat.DummyBlack, [VoxelMat.Asphalt, 0.2]);
/** Bright machined steel: bolts, spindles, bolt carriers, teeth. */
const MACHINED = wornFinish(315, VoxelMat.SteelRail, [VoxelMat.RoofSlate, 0.18]);
/** Weathered brass: tarnished metal broken by rubbed gold. */
const BRASS = wornFinish(391, VoxelMat.MetalBrass, [VoxelMat.PlasterOchre, 0.34], [VoxelMat.WoodPlank, 0.05]);
/** Rubbed bright brass for lips, caps and bolt heads. */
const BRASS_BRIGHT = wornFinish(393, VoxelMat.PlasterOchre, [VoxelMat.MetalBrass, 0.22]);
/** Oxidised copper pipes: red-brown copper with rubbed orange and dark patina. */
const COPPER = wornFinish(381, VoxelMat.BrickRed, [VoxelMat.WoodStud, 0.24], [VoxelMat.WoodPlank, 0.14]);
/** Painted terracotta housings, chipped to the metal at the edges. */
const TERRACOTTA = wornFinish(371, VoxelMat.BrickRed, [VoxelMat.WoodPlank, 0.05], [VoxelMat.MetalGunmetal, 0.04]);
/** Glazed ceramic insulators. */
const CERAMIC = wornFinish(385, VoxelMat.TransamericaStone, [VoxelMat.CableCarCream, 0.35]);
const HAZARD_YELLOW = wornFinish(351, VoxelMat.LaneYellow, [VoxelMat.DummyYellow, 0.2], [VoxelMat.MetalGunmetal, 0.025]);
const HAZARD_BLACK = wornFinish(361, VoxelMat.DummyBlack, [VoxelMat.MetalGunmetal, 0.025]);
const LENS = VoxelMat.GlassDark;
const EMBER = VoxelMat.EmberAmber;
const HOT = VoxelMat.CybercabLightbarWarm;

/** A copper winding: a rubbed orange crown on the ridge and darker copper on its flanks. */
function windingFinish(ci: number, cyCm: number, crown: number): Finish {
  return (x, y, z) => (Math.hypot(x / V - ci, y / V - cyCm) >= crown ? (hash3(cellI(x), cellJ(y), cellK(z), 383) < 0.55 ? VoxelMat.WoodStud : VoxelMat.BrickRed) : COPPER(x, y, z));
}

/** Diagonal yellow-black stripes `width` voxels wide across the plane of axes u and v. */
function hazardStripes(u: 0 | 1 | 2, v: 0 | 1 | 2, width = 3): Finish {
  return (x, y, z) => {
    const p = [cellI(x), cellJ(y), cellK(z)];
    return ((Math.floor((p[u] + p[v]) / width) & 1) === 0 ? HAZARD_YELLOW : HAZARD_BLACK)(x, y, z);
  };
}

/** Chevrons round a tube: stripes along Z that bend back about the row through cyCm. */
function chevronBand(cyCm: number, width = 3): Finish {
  return (x, y, z) => {
    const rise = Math.abs(y / V - cyCm) * 0.9;
    return ((Math.floor((cellK(z) + rise) / width) & 1) === 0 ? HAZARD_YELLOW : HAZARD_BLACK)(x, y, z);
  };
}

/** Steel above a row, gunmetal below it. */
const twoTone = (splitCm: number, upper: Finish = STEEL, lower: Finish = GUNMETAL): Finish => (x, y, z) => (y / V >= splitCm ? upper(x, y, z) : lower(x, y, z));

/** A raised bolt head (one cell) or a 2 x 2 hex head. */
function bolt(p: LatticePart, i: number, j: number, k: number, material: MaterialField = BRASS_BRIGHT): void {
  p.block(i, i, j, j, k, k, material);
}

/**
 * Raked pistol grip five voxels wide hanging from (jTop, kRear): ribbed rubber wrap, finger
 * grooves, a brass butt cap and a trigger guard with a brass blade. Returns the grip centre in
 * metres: every rig's pivot.
 */
function pistolGripPart(p: LatticePart, kRear: number, jTop: number, rake = 0.24): Vec3 {
  const hinge: Vec3 = [0, jTop * V, kRear * V];
  const raked = (shape: BoundedShape): BoundedShape => rotatedShape(shape, 'x', rake, hinge);
  p.add(raked(bevelCellsY(-2, 2, jTop - 14, jTop, kRear, kRear + 6, 2)), GUNMETAL);
  // Rubber wrap proud of both flanks, grooved every other row.
  p.add(raked(shapeFromPredicate(cm(-3.5, jTop - 13, kRear + 1), cm(3.5, jTop - 1, kRear + 6), (x, y) => Math.abs(x) > 2.5 * V ? (Math.floor((y - hinge[1]) / V + 100) & 1) === 0 : true)), RUBBER);
  // Finger grooves on the front strap.
  for (const drop of [4, 8, 12]) p.add(raked(cells(-1, 1, jTop - drop - 1, jTop - drop, kRear + 7, kRear + 7)), RUBBER);
  // Beaver-tail tang and brass butt cap.
  p.add(raked(cells(-2, 2, jTop - 2, jTop, kRear - 2, kRear - 1)), STEEL);
  p.add(raked(bevelCellsY(-3, 3, jTop - 16, jTop - 15, kRear - 1, kRear + 7, 1)), BRASS);
  // Trigger guard and blade.
  p.block(-1, 1, jTop - 7, jTop - 6, kRear + 7, kRear + 14, GUNMETAL);
  p.block(-1, 1, jTop - 6, jTop, kRear + 13, kRear + 14, GUNMETAL);
  p.block(0, 0, jTop - 4, jTop - 1, kRear + 9, kRear + 9, BRASS_BRIGHT);
  p.block(0, 0, jTop - 4, jTop - 4, kRear + 8, kRear + 8, BRASS_BRIGHT);
  const c = Math.cos(rake), s = Math.sin(rake);
  const dy = -7.5 * V, dz = 3.5 * V;
  return [0, hinge[1] + c * dy - s * dz, hinge[2] + s * dy + c * dz];
}

// -----------------------------------------------------------------------------------------------
// #01 Rocket Launcher (M7 Demolition Launcher), after visdev_3 #01 and the visdev_1 foreground.
// -----------------------------------------------------------------------------------------------

/**
 * Stepped cylindrical launcher: a flared exhaust bell and brass breech collar at the back, a rear
 * tube banded in hazard chevrons under a recessed optic, terracotta side cowlings with vent slots,
 * an octagonal middle housing with brass bands and louvres, a forward barrel under a ribbed heat
 * shield, iron sights and a flared muzzle holding the loaded warhead. The breech slides back on
 * every shot and reload, the blast shutter swings open, and the reload throws the spent tube out
 * of the back.
 */
function buildRocketLauncherRig(): WeaponRig {
  const rig = new RigBuilder();
  const body = rig.part('body');
  const axis: Vec3 = [0, 0.5 * V, 0];

  // Rear tube with stepped rings and a chevron band.
  body.rodZ(0, 0, 7.5, -58, -15, STEEL);
  body.rodZ(0, 0, 8.5, -58, -56, GUNMETAL);
  body.rodZ(0, 0, 8.3, -37, -36, GUNMETAL);
  body.add(rodZShape(0, 0, 8.2, -52, -41, { innerRadius: 6.5 }), chevronBand(0.5));
  body.rodZ(0, 0, 8.6, -53, -53, BRASS);
  body.rodZ(0, 0, 8.6, -40, -40, BRASS);

  // Terracotta side cowlings: gunmetal trim, four vent slots, brass bolts.
  for (const s of [1, -1]) {
    const inner = 6 * s, outer = 10 * s;
    body.add(bevelCells(Math.min(inner, outer), Math.max(inner, outer), -6, 6, -38, -6, 2, 2, 2), TERRACOTTA);
    body.paint(cells(outer, outer, -6, -6, -38, -6), GUNMETAL);
    body.paint(cells(outer, outer, 6, 6, -38, -6), GUNMETAL);
    for (const j of [-3, -1, 1, 3]) {
      body.clear(outer, outer, j, j, -33, -13);
      body.tint(outer - s, outer - s, j, j, -33, -13, DARK_IRON);
    }
    for (const j of [-4, 4]) for (const k of [-36, -8]) bolt(body, outer + s, j, k);
  }

  // Octagonal middle housing: brass bands, raised terracotta top panel, louvres on both flats.
  body.rodZ(0, 0, 10, -14, 17, twoTone(0.5), OCTAGON);
  for (const k of [-14, 16]) body.rodZ(0, 0, 10.8, k, k + 1, BRASS, OCTAGON);
  body.block(-5, 5, 11, 11, -10, 12, TERRACOTTA);
  body.tint(-5, 5, 11, 11, -10, -10, GUNMETAL).tint(-5, 5, 11, 11, 12, 12, GUNMETAL);
  for (const i of [-4, 4]) for (const k of [-9, 11]) bolt(body, i, 12, k);
  for (const s of [1, -1])
    for (let k = -9; k <= 12; k += 3) {
      body.clear(10 * s, 10 * s, -4, 5, k, k);
      body.tint(9 * s, 9 * s, -4, 5, k, k, DARK_IRON);
    }
  // Diagonal-flat bolts.
  for (const [i, j] of [[7, 8], [-7, 8], [7, -8], [-7, -8]]) for (const k of [-11, 14]) bolt(body, i, j, k, MACHINED);

  // Forward barrel under a ribbed heat shield, brass band and flared octagonal muzzle.
  body.rodZ(0, 0, 6.5, 18, 54, STEEL);
  for (let k = 20; k <= 47; k += 3)
    body.add(shapeFromPredicate(cm(-8, -1, k), cm(8, 9, k + 1), (x, y) => y / V >= -0.5 && Math.hypot(x / V, y / V - 0.5) <= 8 && Math.hypot(x / V, y / V - 0.5) > 6.4), GUNMETAL);
  for (const s of [1, -1]) body.block(7 * s, 7 * s, 0, 1, 20, 48, GUNMETAL);
  body.rodZ(0, 0, 7.4, 50, 52, BRASS);
  body.add(frustumShape('z', axis, 7.6 * V, 9.2 * V, 53 * V, 62 * V, { ...OCTAGON, innerRadius: 5.6 * V }), STEEL);
  body.add(prismShape('z', axis, 9.7 * V, 60 * V, 62 * V, { ...OCTAGON, innerRadius: 6.4 * V }), BRASS_BRIGHT);
  for (let n = 0; n < 4; n++) {
    const a = (n * Math.PI) / 2 + Math.PI / 4;
    body.add(prismShape('z', [Math.cos(a) * 9.4 * V, 0.5 * V + Math.sin(a) * 9.4 * V, 0], 1.1 * V, 55 * V, 58 * V), MACHINED);
  }
  body.carve(rodZShape(0, 0, 5.6, 45, 62));
  body.rodZ(0, 0, 5.6, 45, 45, RUBBER);

  // Recessed rear optic on the tube: hooded objective, rubber eyecup with an amber reticle, brass turrets.
  body.block(-2, 2, 8, 8, -40, -24, GUNMETAL);
  body.add(bevelCells(-3, 3, 9, 15, -40, -24, 2, 1, 1), GUNMETAL);
  body.tint(-3, 3, 9, 9, -40, -24, STEEL);
  body.rodZ(0, 12, 3.6, -23, -19, STEEL, { innerRadius: 2.4 });
  body.rodZ(0, 12, 3.9, -20, -19, BRASS_BRIGHT, { innerRadius: 2.6 });
  body.rodZ(0, 12, 2.4, -23, -23, LENS);
  body.rodZ(0, 12, 3.3, -44, -41, RUBBER, { innerRadius: 2 });
  body.rodZ(0, 12, 2, -42, -42, LENS);
  body.block(0, 0, 12, 12, -43, -43, EMBER);
  body.rodX(12, -32, 1.7, 4, 5, BRASS);
  body.rodY(0, -32, 1.7, 16, 17, BRASS);
  body.block(0, 0, 18, 18, -32, -32, MACHINED);

  // Square rear aperture frame on the housing, protected front post on the barrel.
  body.block(-3, 3, 12, 12, -13, -12, GUNMETAL);
  body.block(-3, 3, 13, 19, -13, -12, GUNMETAL).clear(-2, 2, 14, 18, -13, -12);
  body.block(0, 0, 14, 15, -13, -13, MACHINED);
  body.block(-2, 2, 7, 8, 45, 48, STEEL);
  body.block(0, 0, 9, 13, 46, 47, GUNMETAL);
  for (const i of [-2, 2]) body.block(i, i, 9, 12, 45, 48, GUNMETAL);

  // Ribbed foregrip under the housing, under-rail to the trigger frame, raked pistol grip.
  body.block(-2, 2, -11, -11, 6, 12, GUNMETAL);
  body.rodY(0, 9, 2.2, -18, -12, RUBBER);
  for (const j of [-17, -15, -13]) body.rodY(0, 9, 2.6, j, j, GUNMETAL);
  body.rodY(0, 9, 2.8, -20, -19, BRASS);
  body.block(-2, 2, -9, -8, -28, -6, GUNMETAL);
  const gripM = pistolGripPart(body, -17, -10, 0.26);

  // Breech: brass collar with locking lugs and machined bolts, flared exhaust bell.
  const breech = rig.part('breech');
  breech.rodZ(0, 0, 9, -66, -59, BRASS, OCTAGON);
  breech.rodZ(0, 0, 9.3, -63, -63, DARK_IRON, OCTAGON);
  for (let n = 0; n < 8; n++) {
    const a = (n * Math.PI) / 4;
    breech.add(prismShape('z', [Math.cos(a) * 7.2 * V, 0.5 * V + Math.sin(a) * 7.2 * V, 0], 1.0 * V, -67 * V, -66 * V), MACHINED);
  }
  for (const s of [1, -1]) breech.block(Math.min(8 * s, 11 * s), Math.max(8 * s, 11 * s), -2, 3, -62, -58, GUNMETAL);
  breech.add(frustumShape('z', axis, 9.6 * V, 7.6 * V, -75 * V, -66 * V, { ...OCTAGON, innerRadius: 5.6 * V }), STEEL);
  breech.add(prismShape('z', axis, 9.9 * V, -75 * V, -73 * V, { ...OCTAGON, innerRadius: 6.6 * V }), BRASS);
  breech.rodZ(0, 0, 5.6, -67, -66, RUBBER);
  rig.part('shutter').add(prismShape('z', axis, 5.3 * V, -72 * V, -71 * V), hazardStripes(0, 1, 2));
  rig.anchor('shutter', [0, 6 * V, -71.5 * V], [1, 0, 0]);
  const spent = rig.part('spent', false);
  spent.add(prismShape('z', axis, 5 * V, -76 * V, -62 * V, OCTAGON), STEEL);
  spent.add(prismShape('z', axis, 5.4 * V, -76 * V, -75 * V, OCTAGON), BRASS);
  rig.anchor('spent', [0, 0.5 * V, -69 * V]);

  // Loaded warhead: gunmetal body in the bore, hazard band at the mouth, brass ogive, steel fuse.
  rig.part('warhead').add(
    shapeFromPredicate(cm(-5.2, -5, 46), cm(5.2, 6, 70), (x, y, z) => {
      const k = z / V;
      const r = k <= 58 ? 5 : 5 * Math.sqrt(Math.max(0, 1 - ((k - 58) / 11.5) ** 2));
      return Math.hypot(x, y - axis[1]) <= r * V;
    }),
    (x, y, z) => {
      const k = cellK(z);
      if (k >= 67) return MACHINED(x, y, z);
      if (k >= 61) return BRASS_BRIGHT(x, y, z);
      if (k >= 57) return Math.floor((Math.atan2(y - axis[1], x) / Math.PI) * 4 + 8) % 2 === 0 ? VoxelMat.LaneYellow : VoxelMat.DummyBlack;
      return GUNMETAL(x, y, z);
    },
  );
  rig.anchor('muzzle', [0, axis[1], 69 * V]);
  return rig.build('rocket_launcher', gripM);
}

// -----------------------------------------------------------------------------------------------
// #02 Kinetic Carbine (K-18 Breacher): industrial bullpup.
// -----------------------------------------------------------------------------------------------

/** Ammo counter pips on the carbine's rear deck. */
export const CARBINE_COUNTER_PIPS = 5;
/** Casings in flight at once. */
export const CARBINE_CASING_POOL = 4;

/**
 * Bevelled two-tone receiver with panel seams, a terracotta accent plate and a hazard plate on
 * the seen flank, a machined bolt cycling in an open channel, a milled rail carrying an aperture
 * sight and a compact optic, a perforated barrel shroud with an exposed brass gas tube, a ribbed
 * handguard, a slotted muzzle brake and an angled ribbed magazine with a brass ammo window.
 */
function buildKineticCarbineRig(): WeaponRig {
  const rig = new RigBuilder();
  const body = rig.part('body');
  body.add(bevelCells(-4, 4, -5, 5, -32, 3, 2, 1, 1), twoTone(0.5));
  // Panel seams along both flanks.
  for (const s of [1, -1]) {
    body.clear(4 * s, 4 * s, -1, -1, -31, 2);
    body.tint(3 * s, 3 * s, -1, -1, -31, 2, DARK_IRON);
    body.clear(4 * s, 4 * s, -4, 4, -20, -20);
    body.tint(3 * s, 3 * s, -4, 4, -20, -20, DARK_IRON);
  }
  // Ribbed rubber butt pad.
  body.add(bevelCells(-4, 4, -5, 5, -34, -33, 2, 1), RUBBER);
  for (let j = -4; j <= 4; j += 2) body.clear(-4, 4, j, j, -34, -34);
  // Hazard plate, terracotta accent plate with brass bolts on the seen flank; brass plate on the far one.
  body.block(5, 5, -3, 3, -31, -24, hazardStripes(1, 2, 2));
  body.block(5, 5, -4, 0, -19, -2, TERRACOTTA);
  for (const j of [-4, 0]) for (const k of [-19, -2]) bolt(body, 6, j, k);
  body.block(-5, -5, -4, 0, -19, -8, BRASS);
  for (const j of [-4, 0]) for (const k of [-19, -8]) bolt(body, -6, j, k, MACHINED);
  // Open bolt channel on the seen flank; ejection port and brass sill on the far flank.
  body.clear(3, 4, 1, 3, -16, -2);
  body.tint(2, 2, 1, 3, -16, -2, DARK_IRON);
  body.clear(-4, -3, 1, 3, -11, -5);
  body.tint(-2, -2, 1, 3, -11, -5, DARK_IRON);
  body.block(-5, -5, 0, 0, -12, -4, BRASS_BRIGHT);
  // Ammo counter strip on the rear deck: five sockets lit by the pip parts.
  body.block(-2, 2, 6, 6, -31, -21, RUBBER);
  for (let n = 0; n < CARBINE_COUNTER_PIPS; n++) body.clear(-1, 1, 6, 6, -30 + 2 * n, -30 + 2 * n);
  // Milled rail: aperture rear sight, two clamps and a compact optic with an amber reticle.
  body.block(-2, 2, 6, 6, -19, 2, GUNMETAL);
  for (let k = -19; k <= 1; k += 3) body.block(-2, 2, 7, 7, k, k + 1, STEEL);
  body.block(-1, 1, 8, 9, -18, -16, GUNMETAL);
  body.add(prismShape('z', [0, 12.5 * V, 0], 3.6 * V, -18 * V, -16 * V, { innerRadius: 1.6 * V }), GUNMETAL);
  body.tint(-3, 3, 15, 16, -18, -16, BRASS);
  for (const k of [-10, -4]) body.block(-2, 2, 8, 9, k, k + 1, GUNMETAL);
  body.rodZ(0, 11, 2.6, -12, -1, GUNMETAL);
  for (const k of [-12, -1]) body.rodZ(0, 11, 3.0, k, k, BRASS_BRIGHT);
  body.rodZ(0, 11, 1.6, -13, -13, LENS);
  body.block(0, 0, 11, 11, -13, -13, EMBER);
  body.rodX(11, -7, 1.2, 3, 3, BRASS);
  // Perforated barrel shroud, brass end bands, the machined barrel showing through.
  body.add(
    shapeFromPredicate(cm(-5, -5, 4), cm(5, 6, 33), (x, y, z) => {
      const dx = x / V, dy = y / V - 0.5;
      const r = Math.hypot(dx, dy);
      if (r > 4.6 || r < 3.2) return false;
      const k = cellK(z);
      if (k >= 6 && k <= 29 && (k - 6) % 4 < 2) {
        const s = (Math.atan2(dy, dx) / (Math.PI * 2)) * 10 + ((k - 6) % 8 < 4 ? 0 : 0.5);
        if (s - Math.floor(s) > 0.28 && s - Math.floor(s) < 0.72) return false;
      }
      return true;
    }),
    STEEL,
  );
  for (const k of [3, 32]) body.rodZ(0, 0, 5, k, k + 1, BRASS, OCTAGON);
  body.rodZ(0, 0, 3.2, 4, 4, DARK_IRON);
  body.rodZ(0, 0, 1.6, 3, 37, MACHINED);
  // Exposed brass gas tube with clamps, gas block and protected front post.
  body.rodZ(0, 6, 1.0, 1, 30, BRASS_BRIGHT);
  for (const k of [9, 19]) body.block(-1, 1, 5, 7, k, k + 1, GUNMETAL);
  body.add(bevelCells(-2, 2, 3, 8, 30, 33, 1), STEEL);
  body.block(0, 0, 9, 12, 31, 32, GUNMETAL);
  for (const i of [-2, 2]) body.block(i, i, 9, 11, 31, 32, GUNMETAL);
  // Ribbed handguard under the shroud.
  body.add(bevelCells(-3, 3, -7, -5, 4, 28, 0, 1), GUNMETAL);
  for (let k = 6; k <= 26; k += 3) body.block(-2, 2, -8, -8, k, k, DARK_IRON);
  // Slotted muzzle brake with a brass collar.
  body.rodZ(0, 0, 3.5, 34, 44, STEEL, OCTAGON);
  body.rodZ(0, 0, 3.9, 34, 35, BRASS, OCTAGON);
  for (const k of [37, 40]) body.clear(2, 4, -1, 1, k, k + 1).clear(-4, -2, -1, 1, k, k + 1).clear(-1, 1, 2, 4, k, k + 1);
  body.carve(rodZShape(0, 0, 1.4, 36, 44));
  // Magazine well collar.
  body.add(bevelCells(-4, 4, -7, -6, -29, -15, 0, 1), STEEL);
  const gripM = pistolGripPart(body, -8, -6);

  // Angled ribbed magazine with a brass cartridge window on the seen flank.
  const magazine = rig.part('magazine');
  const magHinge: Vec3 = [0, -6 * V, -22 * V];
  const raked = (shape: BoundedShape): BoundedShape => rotatedShape(shape, 'x', -0.22, magHinge);
  magazine.add(raked(bevelCellsY(-3, 3, -20, -7, -28, -17, 1)), GUNMETAL);
  for (let j = -19; j <= -9; j += 2) magazine.add(raked(cells(-4, 4, j, j, -27, -18)), DARK_IRON);
  magazine.carve(raked(cells(3, 4, -17, -9, -24, -21)));
  magazine.add(raked(cells(3, 3, -17, -9, -24, -21)), (x, y, z) => ((cellJ(y - magHinge[1]) & 1) === 0 ? BRASS_BRIGHT(x, y, z) : DARK_IRON(x, y, z)));
  magazine.add(raked(bevelCellsY(-4, 4, -22, -21, -29, -16, 1)), RUBBER);
  magazine.add(raked(cells(-2, 2, -6, -6, -27, -18)), BRASS);
  rig.anchor('magazine', [0, -14 * V, -22.5 * V]);

  // Machined bolt carrier in the channel, brass charging handle out of the seen flank.
  const bolt_ = rig.part('bolt');
  bolt_.block(0, 3, 1, 3, -14, -4, MACHINED);
  bolt_.block(3, 3, 2, 2, -13, -5, DARK_IRON);
  bolt_.block(4, 6, 2, 3, -7, -6, GUNMETAL);
  bolt_.block(7, 8, 1, 4, -8, -5, BRASS_BRIGHT);

  for (let n = 0; n < CARBINE_COUNTER_PIPS; n++) rig.part(`pip${n}`).block(-1, 1, 6, 6, -30 + 2 * n, -30 + 2 * n, EMBER);
  for (let n = 0; n < CARBINE_CASING_POOL; n++) {
    const casing = rig.part(`casing${n}`, false);
    casing.block(-4, -3, 1, 2, -9, -7, BRASS_BRIGHT);
    casing.block(-4, -3, 1, 2, -10, -10, BRASS);
  }
  rig.anchor('eject', [-3.5 * V, 2 * V, -8.5 * V]);
  rig.anchor('muzzle', [0, 0.5 * V, 45 * V]);
  return rig.build('kinetic_carbine', gripM);
}

// -----------------------------------------------------------------------------------------------
// #03 Thermal Cutter: heavy industrial plasma-arc torch.
// -----------------------------------------------------------------------------------------------

/** Heat-sink fin positions (k) along the cutter's spine. */
const CUTTER_FINS = [-29, -25, -21, -17, -13, -9, -5];
/** Rest lean of each fin row away from the spine, radians. */
const CUTTER_FIN_LEAN = 0.28;

/**
 * A two-tone housing with terracotta cowlings whose vent slots show the amber plasma coil inside,
 * ribbed copper coolant pipes along both flanks, two rows of hinged dorsal heat-sink fins that
 * flare open and glow on overheat, a copper coil chamber, a hazard-striped yoke and twin extended
 * cutter prongs with ceramic and brass insulator rings, and an angled fuel cell underneath.
 */
function buildThermalCutterRig(): WeaponRig {
  const rig = new RigBuilder();
  const body = rig.part('body');
  body.add(bevelCells(-5, 5, -6, 7, -33, 0, 3, 2, 1), twoTone(1.5));
  body.carve(rodZShape(0, 0, 4.4, -28, -4));
  for (const s of [1, -1]) {
    // Terracotta cowling, its vent slots cut through to the coil.
    body.block(6 * s, 6 * s, -5, 5, -30, -2, TERRACOTTA);
    for (const [j, k] of [[-5, -30], [5, -30], [-5, -2], [5, -2]]) body.clear(6 * s, 6 * s, j, j, k, k);
    for (const k of [-26, -23, -20, -17, -14, -11, -8]) body.clear(Math.min(5 * s, 6 * s), Math.max(5 * s, 6 * s), -3, 3, k, k);
    for (const j of [-4, 4]) for (const k of [-29, -3]) bolt(body, 7 * s, j, k);
    // Ribbed copper coolant pipe on brackets, bending into the coil chamber.
    body.rodZ(8 * s, 5, 1.3, -31, 9, COPPER);
    for (let k = -30; k <= 8; k += 3) body.rodZ(8 * s, 5, 1.9, k, k, BRASS);
    for (const k of [-26, -12, 2]) body.block(Math.min(6 * s, 7 * s), Math.max(6 * s, 7 * s), 4, 6, k, k + 1, GUNMETAL);
    body.pipe([[8 * s, 5.5, 9.5], [6 * s, 4.5, 13]], 1.3, COPPER);
    body.rodZ(8 * s, 5, 1.8, -32, -32, BRASS_BRIGHT);
  }
  // Rear plate: grille and bolts.
  body.block(-4, 4, -5, 6, -34, -34, GUNMETAL);
  for (let j = -4; j <= 5; j += 2) body.tint(-3, 3, j, j, -34, -34, DARK_IRON);
  for (const i of [-4, 4]) for (const j of [-5, 6]) bolt(body, i, j, -35, MACHINED);
  // Dorsal spine between the fin rows with a recessed glowing heat channel.
  body.block(-1, 1, 8, 8, -31, -2, STEEL);
  body.block(0, 0, 9, 9, -30, -3, EMBER);
  for (const i of [-1, 1]) body.block(i, i, 9, 9, -31, -2, BRASS);
  // Copper coil chamber between bolted steel flanges.
  body.rodZ(0, 0, 4, 1, 12, DARK_IRON);
  body.add(helixZShape(0, 0.5, 4, 6.2, 1, 12, 2, 0.55), windingFinish(0, 0.5, 5.4));
  for (const k of [0, 13]) body.rodZ(0, 0, 7, k, k, STEEL, OCTAGON);
  for (let n = 0; n < 8; n++) {
    const a = (n * Math.PI) / 4 + Math.PI / 8;
    for (const k of [-1, 14]) body.add(prismShape('z', [Math.cos(a) * 6 * V, 0.5 * V + Math.sin(a) * 6 * V, 0], 0.9 * V, k * V, (k + 1) * V), MACHINED);
  }
  // Yoke: hazard stripes on the seen face, brass nozzle.
  body.add(bevelCells(-3, 3, -8, 9, 14, 17, 1, 1, 1), STEEL);
  body.tint(3, 3, -7, 8, 14, 17, hazardStripes(1, 2, 2));
  body.rodZ(0, 0, 2, 17, 19, BRASS_BRIGHT, OCTAGON);
  // Angled fuel cell under the front: brass caps, hazard band, gauge and feed.
  const fuelHinge: Vec3 = [0, -10 * V, -6 * V];
  const tilted = (shape: BoundedShape): BoundedShape => rotatedShape(shape, 'x', 0.12, fuelHinge);
  body.add(tilted(prismShape('z', [0, -10.5 * V, 0], 3.6 * V, -6 * V, 12 * V, OCTAGON)), GUNMETAL);
  for (const [k0, k1] of [[-7, -5], [11, 13]]) body.add(tilted(prismShape('z', [0, -10.5 * V, 0], 4.1 * V, k0 * V, k1 * V, OCTAGON)), BRASS);
  body.paint(tilted(prismShape('z', [0, -10.5 * V, 0], 3.8 * V, 2 * V, 5 * V)), hazardStripes(0, 2, 2));
  body.add(tilted(prismShape('x', [0, -10.5 * V, 8.5 * V], 1.6 * V, 3.5 * V, 4.5 * V)), BRASS_BRIGHT);
  body.add(tilted(cells(4, 4, -11, -11, 8, 8)), EMBER);
  body.block(-1, 1, -7, -6, 6, 9, BRASS);
  const gripM = pistolGripPart(body, -26, -6);

  // Plasma coil glowing inside the housing, seen through the vent slots.
  const coil = rig.part('plasma_coil');
  coil.rodZ(0, 0, 2.6, -28, -4, HOT);
  coil.add(helixZShape(0, 0.5, 2.4, 4.3, -28, -4, 2.5, 0.5), EMBER);

  // Two rows of dorsal heat-sink fins, hinged along the spine. Cool: steel with brass crowns. Hot:
  // copper with ember crowns, shown while the cutter runs hot.
  const finRow = (side: 1 | -1, hot: boolean): void => {
    const part = rig.part(`fins_${side > 0 ? 'right' : 'left'}${hot ? '_hot' : ''}`, !hot);
    const hinge: Vec3 = [side * 1.5 * V, 9 * V, 0];
    for (const k of CUTTER_FINS) {
      const plate = shapeFromPredicate(cm(side > 0 ? 1.5 : -6.5, 9, k), cm(side > 0 ? 6.5 : -1.5, 17, k + 1), (x, y) => {
        const out = Math.abs(x) / V - 1.5, up = y / V - 9;
        return out >= 0 && up >= 0 && up <= 7.5 - out * 0.6;
      });
      part.add(rotatedShape(plate, 'z', -side * CUTTER_FIN_LEAN, hinge), (x, y, z) => {
        const out = Math.abs(x) / V, up = y / V - 9;
        const crown = up + out * 0.35 > 6.2;
        if (hot) return crown ? (up + out * 0.35 > 7.1 ? HOT : EMBER) : COPPER(x, y, z);
        return crown ? BRASS_BRIGHT(x, y, z) : STEEL(x, y, z);
      });
    }
    rig.anchor(`fins_${side > 0 ? 'right' : 'left'}`, hinge, [0, 0, 1]);
  };
  for (const hot of [false, true]) {
    finRow(1, hot);
    finRow(-1, hot);
  }

  // Twin prongs with ceramic and brass insulator rings, bending in to brass electrodes.
  const prong = (name: string, side: 1 | -1): void => {
    const p = rig.part(name);
    const jc = side > 0 ? 6 : -6;
    p.rodZ(0, jc, 1.5, 17, 40, STEEL);
    for (const k of [19, 25, 31]) p.rodZ(0, jc, 2.7, k, k + 1, CERAMIC);
    for (const k of [22, 28, 34, 37]) p.rodZ(0, jc, 2.2, k, k, BRASS);
    const row = (j: number): number => j * side;
    const span = (a: number, b: number): [number, number] => [Math.min(row(a), row(b)), Math.max(row(a), row(b))];
    p.block(-1, 1, ...span(4, 7), 41, 42, BRASS);
    p.block(-1, 1, ...span(2, 5), 43, 44, BRASS_BRIGHT);
    p.block(0, 0, ...span(1, 3), 45, 46, BRASS_BRIGHT);
  };
  prong('prong_upper', 1);
  prong('prong_lower', -1);
  // Amber filament with a warm-white core along the beam line.
  const filament = rig.part('filament');
  filament.rodZ(0, 0, 1.0, 18, 45, EMBER);
  filament.rodZ(0, 0, 0.5, 19, 44, HOT);
  rig.anchor('muzzle', [0, 0.5 * V, 46 * V]);
  return rig.build('thermal_cutter', gripM);
}

// -----------------------------------------------------------------------------------------------
// #04 Frag Mortar: break-action six-chamber revolving mortar.
// -----------------------------------------------------------------------------------------------

/** Chambers in the mortar drum; the drum turns one chamber per shot. */
export const MORTAR_CHAMBER_COUNT = 6;
/** Chamber angles (radians) on the mortar drum, the first under the barrel. */
const MORTAR_CHAMBERS = Array.from({ length: MORTAR_CHAMBER_COUNT }, (_, n) => Math.PI / 2 + (n * Math.PI * 2) / MORTAR_CHAMBER_COUNT);
/** Radius of the chamber circle and of each chamber, in voxels. */
const MORTAR_PITCH_RADIUS = 5.8;

/**
 * A terracotta breech housing with raised gunmetal rails, brass nameplates, a fuse lamp, a flip-up
 * ladder sight and a hinged latch; a half-disc recoil shield low behind an oversized lobed
 * six-chamber drum whose brass shell bases show at the rear; and a break-action barrel on a slim
 * yoke: breech collar, top strap, ribbed recoil collar, a rifled bore that flares to a brass muzzle
 * ring, and an underslung grip.
 */
function buildFragMortarRig(): WeaponRig {
  const rig = new RigBuilder();
  const body = rig.part('body');
  body.add(bevelCells(-6, 6, -9, 7, -32, -11, 4, 2, 1), TERRACOTTA);
  body.paint(cells(-6, 6, -9, -8, -32, -11), GUNMETAL);
  body.paint(cells(-6, 6, -9, 7, -32, -32), GUNMETAL);
  for (const s of [1, -1]) {
    body.block(7 * s, 7 * s, 2, 3, -30, -13, GUNMETAL);
    body.block(7 * s, 7 * s, -6, -2, -27, -17, BRASS);
    body.tint(7 * s, 7 * s, -4, -4, -25, -19, DARK_IRON);
    for (const j of [-6, -2]) for (const k of [-27, -17]) bolt(body, 8 * s, j, k, MACHINED);
  }
  body.block(-3, 3, 8, 8, -31, -25, hazardStripes(0, 2, 2));
  body.block(-2, 2, 8, 8, -23, -19, DARK_IRON);
  // Rear face: a gunmetal back plate framing a brass-rimmed terracotta inset with corner bolts, and
  // a round ribbed rubber recoil buffer on a brass collar, so the face the player sees is not a slab.
  body.add(bevelCells(-6, 6, -9, 7, -33, -33, 4, 2), GUNMETAL);
  body.paint(cells(-4, 4, -7, 5, -33, -33), BRASS);
  body.paint(cells(-3, 3, -6, 4, -33, -33), TERRACOTTA);
  for (const i of [-5, 5]) for (const j of [-8, 6]) bolt(body, i, j, -34, BRASS);
  body.rodZ(0, -1, 3.6, -34, -34, BRASS);
  body.rodZ(0, -1, 2.8, -36, -34, RUBBER);
  for (const k of [-36, -34]) body.paint(rodZShape(0, -1, 2.9, k, k, { innerRadius: 1.6 }), DARK_IRON);
  body.rodZ(0, -1, 1.1, -37, -36, MACHINED);
  // Half-disc recoil shield low behind the drum, a brass rim and spindle bearing.
  const shieldTop = -2;
  body.add(shapeFromPredicate(cm(-10, -10, -11), cm(10, shieldTop, -9), (x, y) => Math.hypot(x / V, y / V - 0.5) <= 9.8), GUNMETAL);
  body.paint(shapeFromPredicate(cm(-10, -10, -11), cm(10, shieldTop, -9), (x, y) => Math.hypot(x / V, y / V - 0.5) > 8.6), BRASS);
  body.rodZ(0, 0, 2.8, -11, -9, BRASS);
  body.block(-2, 2, -1, 1, -11, -9, GUNMETAL);
  // Lower frame arm under the drum to the brass hinge knuckle.
  body.block(-3, 3, -14, -10, -10, 11, GUNMETAL);
  for (let k = -6; k <= 8; k += 4) body.tint(-3, 3, -14, -14, k, k + 1, DARK_IRON);
  body.rodX(-12, 11, 2.3, -4, 4, BRASS);
  // Ladder-sight base and latch seat on top.
  body.block(-3, 3, 8, 8, -17, -13, GUNMETAL);
  body.block(-2, 2, 8, 8, -11, -7, STEEL);
  const gripM = pistolGripPart(body, -26, -9);
  rig.part('lamp').block(-1, 1, 9, 9, -22, -20, EMBER);

  // Lobed six-chamber drum: a tube per chamber round a gunmetal core, brass bands across the
  // lobes, dark chamber mouths at the front and brass shell bases with primers at the rear.
  const drum = rig.part('drum');
  drum.rodZ(0, 0, 6.2, -7, 9, GUNMETAL);
  MORTAR_CHAMBERS.forEach((angle) => {
    const ci = MORTAR_PITCH_RADIUS * Math.cos(angle), cj = MORTAR_PITCH_RADIUS * Math.sin(angle);
    drum.rodZ(ci, cj, 3.4, -6, 8, STEEL);
    drum.rodZ(ci, cj, 2.9, -7, -7, GUNMETAL);
    drum.rodZ(ci, cj, 2.9, 9, 9, GUNMETAL);
    drum.carve(rodZShape(ci, cj, 2.2, 5, 9));
    drum.rodZ(ci, cj, 2.2, 5, 5, DARK_IRON);
    drum.rodZ(ci, cj, 2.7, -8, -8, BRASS, { innerRadius: 2.0 });
    drum.rodZ(ci, cj, 2.0, -8, -8, BRASS_BRIGHT);
    drum.rodZ(ci, cj, 0.6, -9, -9, MACHINED);
  });
  for (const [k0, k1] of [[-5, -4], [6, 7]]) drum.paint(shapeFromPredicate(cm(-10, -10, k0), cm(10, 11, k1 + 1), (x, y) => Math.hypot(x / V, y / V - 0.5) > 7.4), BRASS);
  drum.rodZ(0, 0, 1.6, -9, 10, MACHINED);
  drum.rodZ(0, 0, 2.6, -8, -8, BRASS);
  rig.anchor('drum', [0, 0.5 * V, 0], [0, 0, 1]);

  // Break-action barrel on a slim yoke.
  const barrel = rig.part('barrel');
  const bj = MORTAR_PITCH_RADIUS;
  const bore: Vec3 = [0, (bj + 0.5) * V, 0];
  barrel.rodZ(0, bj, 7.6, 10, 12, GUNMETAL, OCTAGON);
  for (let n = 0; n < 8; n++) {
    const a = (n * Math.PI) / 4 + Math.PI / 8;
    barrel.add(prismShape('z', [Math.cos(a) * 6.4 * V, bore[1] + Math.sin(a) * 6.4 * V, 0], 0.9 * V, 13 * V, 14 * V), MACHINED);
  }
  barrel.block(-2, 2, -13, 0, 10, 12, GUNMETAL);
  barrel.block(-2, 2, -13, -10, 13, 13, GUNMETAL);
  barrel.add(bevelCells(-2, 2, 11, 12, -8, 10, 1, 0), STEEL);
  barrel.block(-2, 2, 10, 12, -9, -9, BRASS);
  barrel.rodZ(0, bj, 6.2, 12, 32, STEEL);
  for (const k of [14, 16, 18, 20]) barrel.rodZ(0, bj, 7.2, k, k, GUNMETAL);
  barrel.rodZ(0, bj, 7.4, 22, 23, BRASS);
  barrel.paint(rodZShape(0, bj, 6.6, 25, 29), TERRACOTTA);
  barrel.add(frustumShape('z', bore, 6.2 * V, 8.8 * V, 32 * V, 39 * V), STEEL);
  barrel.rodZ(0, bj, 9.2, 38, 39, BRASS_BRIGHT, { innerRadius: 5.5 });
  barrel.carve(rodZShape(0, bj, 4.2, 10, 33));
  barrel.carve(frustumShape('z', bore, 4.2 * V, 6.4 * V, 33 * V, 40 * V));
  // Rifling lands spiral down the bore wall.
  barrel.paint(rodZShape(0, bj, 5.6, 10, 33), (x, y, z) => {
    const t = z / V / 9 - (Math.atan2(y - bore[1], x) / (Math.PI * 2)) * 6;
    return t - Math.floor(t) < 0.5 ? DARK_IRON(x, y, z) : GUNMETAL(x, y, z);
  });
  barrel.add(bevelCellsY(-2, 2, -8, -1, 22, 27, 1), RUBBER);
  for (const j of [-7, -5, -3]) barrel.block(-3, 3, j, j, 23, 26, RUBBER);
  barrel.block(-3, 3, -9, -9, 21, 28, BRASS);
  rig.anchor('barrel', [0, -11.5 * V, 11.5 * V], [1, 0, 0]);
  rig.anchor('muzzle', [0, bore[1], 39 * V]);

  // Hinged latch: lever over the drum that catches the barrel's top strap.
  const latch = rig.part('latch');
  latch.block(-1, 1, 9, 9, -12, -7, STEEL);
  latch.block(-2, 2, 10, 10, -12, -11, BRASS_BRIGHT);
  latch.block(-1, 1, 10, 11, -8, -7, MACHINED);
  rig.anchor('latch', [0, 9.5 * V, -11.5 * V], [1, 0, 0]);

  // Flip-up ladder sight: two rails, brass rungs, an aperture slide.
  const ladder = rig.part('ladder');
  for (const i of [-2, 2]) ladder.block(i, i, 9, 18, -15, -15, GUNMETAL);
  for (const j of [11, 14]) ladder.block(-2, 2, j, j, -15, -15, BRASS);
  ladder.block(-2, 2, 18, 18, -15, -15, GUNMETAL);
  ladder.block(-1, 1, 16, 16, -16, -14, BRASS_BRIGHT);
  rig.anchor('ladder', [0, 9 * V, -14.5 * V], [1, 0, 0]);
  return rig.build('frag_mortar', gripM);
}

// -----------------------------------------------------------------------------------------------
// #05 Gravity Sling, after visdev_3 #03.
// -----------------------------------------------------------------------------------------------

export const SLING_CLAWS = 3;
export const SLING_CHARGE_LAMPS = 3;

/** Angle of claw n about the barrel axis; claw 0 stands on top. */
const slingClawAngle = (n: number): number => (n * Math.PI * 2) / SLING_CLAWS;

/**
 * An octagonal rear housing with terracotta cowlings and three dorsal amber charge bars, a copper
 * induction coil wound between bolted brass flanges, an arched copper feed pipe over the top, a
 * pressure manifold and gauge on the seen flank, and three heavy articulated claws of gunmetal and
 * brass round a suspended warm-amber grav core.
 */
function buildGravitySlingRig(): WeaponRig {
  const rig = new RigBuilder();
  const axisY = 0.5 * V;
  const body = rig.part('body');
  body.rodZ(0, 0, 8, -34, -8, twoTone(0.5), OCTAGON);
  // Rear cap: brass flange, bolted gunmetal plate, a pressure dial with an amber needle.
  body.rodZ(0, 0, 8.7, -36, -35, BRASS, OCTAGON);
  body.rodZ(0, 0, 7, -37, -37, GUNMETAL, OCTAGON);
  for (let n = 0; n < 8; n++) {
    const a = (n * Math.PI) / 4 + Math.PI / 8;
    body.add(prismShape('z', [Math.cos(a) * 5.6 * V, 0.5 * V + Math.sin(a) * 5.6 * V, 0], 0.9 * V, -38 * V, -37 * V), BRASS_BRIGHT);
  }
  body.rodZ(0, 0, 3.6, -38, -38, BRASS_BRIGHT);
  body.rodZ(0, 0, 2.8, -38, -38, CERAMIC);
  body.block(0, 0, 0, 2, -39, -39, EMBER);
  body.block(-1, 1, 0, 0, -39, -39, DARK_IRON);
  for (const s of [1, -1]) {
    body.block(9 * s, 9 * s, -4, 5, -31, -11, TERRACOTTA);
    for (const [j, k] of [[-4, -31], [5, -31], [-4, -11], [5, -11]]) body.clear(9 * s, 9 * s, j, j, k, k);
    for (const j of [-2, 0, 2]) {
      body.clear(9 * s, 9 * s, j, j, -27, -15);
      body.tint(8 * s, 8 * s, j, j, -27, -15, DARK_IRON);
    }
    for (const j of [-3, 4]) for (const k of [-30, -12]) bolt(body, 10 * s, j, k);
  }
  // Dorsal charge-bar sockets with brass end caps.
  body.block(-5, 5, 9, 9, -28, -14, DARK_IRON);
  for (const i of [-3, 0, 3]) {
    body.clear(i, i, 9, 9, -27, -15);
    body.block(i, i, 9, 10, -28, -28, BRASS_BRIGHT).block(i, i, 9, 10, -14, -14, BRASS_BRIGHT);
  }
  // Copper induction coil between bolted brass flanges, a gunmetal mid flange.
  body.rodZ(0, 0, 6.6, -7, 13, DARK_IRON);
  body.add(helixZShape(0, 0.5, 6.4, 8.6, -7, 13, 2, 0.55), windingFinish(0, 0.5, 7.8));
  for (const k of [-8, 14]) body.rodZ(0, 0, 9.6, k, k, BRASS, OCTAGON);
  body.rodZ(0, 0, 9.0, 2, 3, GUNMETAL, OCTAGON);
  for (let n = 0; n < 8; n++) {
    const a = (n * Math.PI) / 4 + Math.PI / 8;
    for (const k of [-9, 15]) body.add(prismShape('z', [Math.cos(a) * 8.4 * V, axisY + Math.sin(a) * 8.4 * V, 0], 0.9 * V, k * V, (k + 1) * V), MACHINED);
  }
  // Arched copper feed pipe over the top with brass collars and feet.
  body.pipe([[0, 8.5, -29], [0, 13, -26], [0, 15, -18], [0, 15, -4], [0, 13, 4], [0, 10, 9]], 1.3, COPPER, BRASS);
  body.block(-1, 1, 9, 9, -30, -28, BRASS);
  // Pressure manifold and gauge on the seen flank; a copper pipe on the far flank.
  for (const jc of [-2, 3]) {
    body.rodZ(11, jc, 1.1, -31, 10, STEEL);
    for (const k of [-22, -6, 6]) body.rodZ(11, jc, 1.7, k, k, BRASS);
  }
  body.add(bevelCells(10, 12, -4, 5, -12, -6, 1), GUNMETAL);
  body.rodX(1, -9, 2.5, 13, 13, BRASS_BRIGHT);
  body.rodX(1, -9, 1.8, 13, 13, CERAMIC);
  body.block(13, 13, 1, 2, -9, -9, EMBER);
  body.rodZ(-10, 2, 1.2, -31, 9, COPPER);
  for (const k of [-24, -12]) body.block(-10, -9, 1, 3, k, k + 1, GUNMETAL);
  // Emitter collar with three claw mounts.
  body.rodZ(0, 0, 8.6, 15, 19, STEEL, { ...OCTAGON, innerRadius: 4.6 });
  body.rodZ(0, 0, 9.3, 18, 19, BRASS_BRIGHT, { ...OCTAGON, innerRadius: 6 });
  for (let n = 0; n < SLING_CLAWS; n++) {
    const a = slingClawAngle(n);
    body.add(rotatedShape(cells(-3, 3, 7, 10, 14, 18), 'z', a, [0, axisY, 0]), GUNMETAL);
  }
  const gripM = pistolGripPart(body, -24, -9);
  for (let n = 0; n < SLING_CHARGE_LAMPS; n++) {
    const i = [-3, 0, 3][n];
    rig.part(`charge${n}`).block(i, i, 9, 10, -27, -15, EMBER);
  }

  // Warm core and the flare ring that pulses round it.
  const coreAt = 25.5 * V;
  rig.part('core')
    .add(shapeFromPredicate(cm(-4, -4, 21), cm(4, 5, 30), (x, y, z) => Math.hypot(x, y - axisY, z - coreAt) <= 3.9 * V), EMBER)
    .add(shapeFromPredicate(cm(-3, -3, 23), cm(3, 4, 28), (x, y, z) => Math.hypot(x, y - axisY, z - coreAt) <= 2.3 * V), HOT);
  rig.part('core_flare', false)
    .add(prismShape('z', [0, axisY, 0], 6.6 * V, 24 * V, 26 * V, { innerRadius: 5.2 * V }), EMBER)
    .add(prismShape('z', [0, axisY, 0], 1.0 * V, 19 * V, 32 * V), HOT);
  rig.anchor('core', [0, axisY, coreAt]);

  // Three heavy claws, authored on top and turned 120 degrees apart: gunmetal knuckle and ribbed
  // arm, machined elbow pin, brass finger and a machined tooth hooked toward the core.
  const centreLine = (k: number): number => (k < 19 ? 8.8 : k < 27 ? 8.8 + (k - 19) * 0.25 : k < 30 ? 10.8 - (k - 27) * 0.5 : 9.3 - (k - 30) * 0.95);
  const claw = shapeFromPredicate(cm(-3, 0, 15), cm(3, 13, 39), (x, y, z) => {
    const k = z / V, r = (y - axisY) / V;
    if (k < 15 || k > 38) return false;
    if (k > 36) return Math.abs(x) <= 1.01 * V && r >= 1.8 && r <= 4.6;
    const half = k < 27 ? 1.7 : 1.3;
    const wide = k < 27 ? 2.01 : 1.01;
    const c = centreLine(k);
    if (Math.abs(x) <= wide * V && Math.abs(r - c) <= half) return true;
    // Ridge along the arm's back.
    return k >= 20 && k <= 26 && Math.abs(x) <= 0.51 * V && r > c && r <= c + 2.8;
  });
  const clawMaterial: MaterialField = (x, y, z) => {
    const k = z / V, r = (y - axisY) / V;
    if (k > 36 || (k >= 26 && k < 28)) return MACHINED(x, y, z);
    if (k < 19) return GUNMETAL(x, y, z);
    if (k < 26) return r > centreLine(k) + 1.6 ? GUNMETAL(x, y, z) : BRASS(x, y, z);
    return BRASS_BRIGHT(x, y, z);
  };
  const elbow = prismShape('x', [0, axisY + 10.6 * V, 27.5 * V], 1.3 * V, -2.5 * V, 2.5 * V);
  for (let n = 0; n < SLING_CLAWS; n++) {
    const a = slingClawAngle(n);
    const part = rig.part(`claw${n}`);
    part.add(rotatedShape(claw, 'z', a, [0, axisY, 0]), clawMaterial);
    part.add(rotatedShape(elbow, 'z', a, [0, axisY, 0]), BRASS);
    rig.anchor(`claw${n}`, [-Math.sin(a) * 8.8 * V, axisY + Math.cos(a) * 8.8 * V, 17 * V], [Math.cos(a), Math.sin(a), 0]);
  }
  rig.anchor('muzzle', [0, axisY, 32 * V]);
  return rig.build('gravity_sling', gripM);
}

// -----------------------------------------------------------------------------------------------
// #06 Portal Ring Projector, after visdev_3 #04.
// -----------------------------------------------------------------------------------------------

/** Ring centre height above the grip line, in centimetres (row centre). */
const PORTAL_RING_ROW = 17;
/** Ring radii in voxels. */
const PORTAL_RING_OUTER = 14;
const PORTAL_RING_INNER = 9;
const PORTAL_SEGMENTS = 8;

/**
 * An industrial breech housing with terracotta louvred panels and a pop-up brass charge cell, a
 * cradle and rear struts carrying two counter-rotating emitter rings, copper conduits feeding the
 * rear ring, and on the front ring eight bolted radial clamp blocks with amber pads round a
 * recessed amber inner energy ring. Amber arc coils bridge the rings.
 */
function buildPortalProjectorRig(): WeaponRig {
  const rig = new RigBuilder();
  const cy = (PORTAL_RING_ROW + 0.5) * V;
  const body = rig.part('body');
  body.add(bevelCells(-5, 5, -8, 2, -30, 2, 2, 1, 1), twoTone(-2.5));
  for (const s of [1, -1]) {
    body.block(6 * s, 6 * s, -6, 0, -27, -5, TERRACOTTA);
    for (const [j, k] of [[-6, -27], [0, -27], [-6, -5], [0, -5]]) body.clear(6 * s, 6 * s, j, j, k, k);
    for (const k of [-23, -20, -17, -14, -11]) {
      body.clear(6 * s, 6 * s, -5, -1, k, k);
      body.tint(5 * s, 5 * s, -5, -1, k, k, DARK_IRON);
    }
    for (const j of [-5, -1]) for (const k of [-26, -6]) bolt(body, 7 * s, j, k);
  }
  body.block(-3, 3, 3, 3, -30, -27, hazardStripes(0, 2, 2));
  // Charge-cell cradle on the deck.
  body.block(-3, 3, 3, 3, -26, -9, DARK_IRON);
  for (const i of [-3, 3]) body.block(i, i, 4, 5, -26, -9, GUNMETAL);
  // Skeletal stock and ribbed butt pad.
  body.block(-1, 1, -3, -1, -44, -31, STEEL);
  body.add(capsuleShape(centre(0, -13, -44), centre(0, -6, -31), 1.2 * V), STEEL);
  body.add(bevelCells(-2, 2, -14, -1, -46, -45, 1), RUBBER);
  body.block(-1, 1, -10, -9, -41, -37, BRASS);
  // Cradle saddle cupping the rings, rear struts, nozzle.
  body.add(
    shapeFromPredicate(cm(-7, 2, -4), cm(7, 8, 10), (x, y) => Math.hypot(x, y - cy) > (PORTAL_RING_OUTER + 0.3) * V),
    GUNMETAL,
  );
  for (const s of [1, -1]) {
    body.add(capsuleShape(cm(3 * s, 3.5, -11), cm(9 * s, 10.5, -4), 1.2 * V), STEEL);
    bolt(body, 9 * s, 10, -5, BRASS_BRIGHT);
  }
  body.rodZ(0, -4, 1.6, 3, 6, BRASS, OCTAGON);
  // Copper conduits from the housing into the rear ring.
  for (const s of [1, -1]) {
    body.pipe([[2 * s, 3, -21], [2 * s, 6.5, -15], [6 * s, 8, -9], [7.5 * s, 9.5, -4]], 1.2, COPPER, BRASS_BRIGHT);
    body.rodZ(2 * s, 3, 1.8, -22, -21, BRASS);
  }
  // End lamp housing.
  body.block(4, 5, 3, 4, -8, -4, RUBBER);
  const gripM = pistolGripPart(body, -14, -9);
  rig.part('end0').block(6, 6, 4, 4, -7, -7, EMBER);
  rig.part('end1', false).block(6, 6, 4, 4, -5, -5, EMBER);

  const angleOf = (x: number, y: number): number => Math.atan2(y - cy, x);
  const segment = (x: number, y: number, count: number): number => ((Math.floor((angleOf(x, y) / (Math.PI * 2)) * count) % count) + count) % count;
  const radial = (x: number, y: number): number => Math.hypot(x, y - cy) / V;
  /** A radial clamp block authored on top of the ring, turned to `angle`. */
  const clampBlock = (shape: BoundedShape, angle: number): BoundedShape => rotatedShape(shape, 'z', angle - Math.PI / 2, [0, cy, 0]);

  // Front ring: brass rim, gunmetal and steel segments, recessed amber energy segments, clamp blocks.
  const front = rig.part('ring_front');
  front.add(ringShape(cy, PORTAL_RING_OUTER, PORTAL_RING_INNER, 4, 8), (x, y, z) => {
    const r = radial(x, y);
    if (r > PORTAL_RING_OUTER - 1) return BRASS_BRIGHT(x, y, z);
    if (r < PORTAL_RING_INNER + 1.2) return segment(x, y, 16) % 2 === 0 ? EMBER : GUNMETAL(x, y, z);
    return segment(x, y, PORTAL_SEGMENTS) % 2 === 0 ? STEEL(x, y, z) : GUNMETAL(x, y, z);
  });
  front.carve(shapeFromPredicate(cm(-10.5, 6, 4), cm(10.5, 29, 9), (x, y) => radial(x, y) < PORTAL_RING_INNER + 1 && segment(x, y, 16) % 2 === 0));
  front.carve(shapeFromPredicate(cm(-14, 3, 8), cm(14, 32, 9), (x, y) => {
    const r = radial(x, y);
    return r > 11.6 && r < 12.4;
  }));
  for (let n = 0; n < PORTAL_SEGMENTS; n++) {
    const a = ((n + 0.5) / PORTAL_SEGMENTS) * Math.PI * 2;
    front.add(clampBlock(cells(-2, 2, 29, 32, 3, 9), a), STEEL);
    front.add(clampBlock(cells(-1, 1, 30, 31, 10, 10), a), EMBER);
    front.add(clampBlock(cells(0, 0, 33, 33, 5, 7), a), BRASS_BRIGHT);
    front.add(clampBlock(cells(-2, 2, 29, 29, 9, 9), a), BRASS);
  }
  // Rear ring: gunmetal and brass segments, steel bore, offset clamp blocks with bolts.
  const rear = rig.part('ring_rear');
  rear.add(ringShape(cy, PORTAL_RING_OUTER - 0.5, PORTAL_RING_INNER, -3, 1), (x, y, z) => {
    const r = radial(x, y);
    if (r > PORTAL_RING_OUTER - 1.5) return BRASS(x, y, z);
    if (r < PORTAL_RING_INNER + 1) return STEEL(x, y, z);
    return segment(x, y, PORTAL_SEGMENTS) % 2 === 0 ? GUNMETAL(x, y, z) : BRASS(x, y, z);
  });
  for (let n = 0; n < PORTAL_SEGMENTS; n++) {
    const a = (n / PORTAL_SEGMENTS) * Math.PI * 2;
    rear.add(clampBlock(cells(-2, 2, 29, 31, -4, 1), a), GUNMETAL);
    rear.add(clampBlock(cells(0, 0, 32, 32, -2, -1), a), BRASS_BRIGHT);
  }
  // Amber arc coils bridging the rings, capped in brass where they meet them.
  const arcs = rig.part('arcs');
  for (let n = 0; n < PORTAL_SEGMENTS; n++) {
    const a = ((n + 0.5) / PORTAL_SEGMENTS) * Math.PI * 2;
    const at: Vec3 = [Math.cos(a) * 11.5 * V, cy + Math.sin(a) * 11.5 * V, 0];
    arcs.add(prismShape('z', at, 1.3 * V, 1 * V, 4 * V), (_x, _y, z) => (cellK(z) === 2 ? HOT : cellK(z) === 3 ? EMBER : VoxelMat.MetalBrass));
  }
  // Pop-up brass charge cell on the cradle, an amber window band in its middle.
  const breech = rig.part('breech');
  breech.rodZ(0, 5, 2.6, -25, -10, BRASS);
  for (const k of [-26, -10]) breech.rodZ(0, 5, 2.9, k, k, MACHINED);
  breech.paint(rodZShape(0, 5, 2.7, -19, -16), EMBER);
  breech.block(-1, 1, 8, 8, -23, -22, BRASS_BRIGHT);
  rig.anchor('breech', [0, 5.5 * V, -9.5 * V], [1, 0, 0]);
  rig.anchor('ring', [0, cy, 0], [0, 0, 1]);
  rig.anchor('muzzle', [0, cy, 10 * V]);
  return rig.build('portal_projector', gripM);
}

// -----------------------------------------------------------------------------------------------
// Winch-lattice pistol grip (2.5 cm units), used by the structural winch.
// -----------------------------------------------------------------------------------------------

/** Winch pistol grip. `top` is in 2.5 cm units. Returns the grip centre in metres. */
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
