/**
 * First-person weapon viewmodels in the design language of the visdev_1 foreground launcher.
 *
 * The six PvP weapons are sculpted on one 1 cm hero lattice and built as rigs: a body plus the
 * moving parts their hand-free animation needs (breech, shutter, bolt, magazine, drum, barrel,
 * latch, leaf sight, jaws, aperture ring, vent louvres, indicator lamps, casings). Every part
 * shares the body's lattice and grip pivot, so at rest the parts reassemble the weapon voxel for
 * voxel, and the composite volume (lobby prop, showcase table, turntable) is the stamped union of
 * the parts shown at rest. Lattice indices below are centimetres.
 *
 * One restrained four-tone family, after visdev_1: long square receivers in stepped plates, with
 * weathered gunmetal flanks, a warm brushed bronze-tan deck over steel terraces along the top, one
 * yellow-black chevron panel on the seen flank, and warm amber only where a part works (cutter
 * vents and filament, sling core, portal ring, lamps). Open rectangular rear sights and crisp front
 * posts, heavy stepped muzzles, few greebles. Every glowing voxel is EmberAmber or
 * CybercabLightbarWarm: no cool or blue emissive anywhere. No hand or arm is ever part of a
 * viewmodel, and every grip sits far enough back to hang below the screen at rest.
 *
 * Material ids are chosen for the held-weapon shading branch: RoofSlate is brushed steel,
 * MetalGunmetal and Asphalt are the darker gunmetal tones, MetalBrass with WoodStud patches is the
 * brushed bronze-tan, SteelRail is machined steel, BrickRed with WoodPlank is dark copper.
 * BrickWarm and PlasterTerracotta are never used here: the viewmodel branch renders them as
 * near-black enamel.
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
  /** False for parts only an animation shows (hot vent louvres, spent casings, lamps that light up). */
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

/** A fine mottle: patches one cell across and `streak` cells long, for brushed plate faces. */
function mottledFinish(salt: number, base: number, ...patches: ReadonlyArray<readonly [number, number]>): Finish {
  return (x, y, z) => {
    let draw = hash3(cellI(x), cellJ(y), Math.floor(cellK(z) / 3), salt);
    for (const [material, share] of patches) {
      draw -= share;
      if (draw < 0) return material;
    }
    return base;
  };
}

/** Blued steel: the lighter steel of the upper flanks. */
const STEEL = wornFinish(301, VoxelMat.RoofSlate, [VoxelMat.MetalGunmetal, 0.2], [VoxelMat.Asphalt, 0.04]);
/** Weathered gunmetal: the flanks, frames, rails and trim. */
const GUNMETAL = wornFinish(305, VoxelMat.MetalGunmetal, [VoxelMat.RoofSlate, 0.16], [VoxelMat.Asphalt, 0.12]);
/** Blackened iron for recesses, seams, bores and panel borders. */
const DARK_IRON = wornFinish(311, VoxelMat.Asphalt, [VoxelMat.MetalGunmetal, 0.2], [VoxelMat.DummyBlack, 0.12]);
const RUBBER = wornFinish(395, VoxelMat.DummyBlack, [VoxelMat.Asphalt, 0.2]);
/** Bright machined steel, kept to small working faces: bolts, electrodes, primers, pins. */
const MACHINED = wornFinish(315, VoxelMat.SteelRail, [VoxelMat.RoofSlate, 0.45]);
/** Warm brushed bronze-tan: the sun-catching deck plates along the top of every receiver. */
const BRONZE = mottledFinish(401, VoxelMat.WoodStud, [VoxelMat.PlasterCream, 0.07], [VoxelMat.MetalBrass, 0.12], [VoxelMat.RoofSlate, 0.04]);
/** The terraces stepping down from the deck: steel rubbed through to bronze-tan. */
const TERRACE = mottledFinish(405, VoxelMat.RoofSlate, [VoxelMat.MetalGunmetal, 0.18], [VoxelMat.WoodStud, 0.12], [VoxelMat.MetalBrass, 0.1]);
/** Brass worn dark: sling jaw tips, cartridge heads, the portal ring's inner lip. */
const WORN_BRASS = wornFinish(409, VoxelMat.MetalBrass, [VoxelMat.Asphalt, 0.24], [VoxelMat.WoodStud, 0.06]);
/** Dark oxidised copper: the sling's induction winding and the cutter's heat-tinted slats. */
const DARK_COPPER = wornFinish(381, VoxelMat.BrickRed, [VoxelMat.WoodPlank, 0.42], [VoxelMat.Asphalt, 0.16]);
const HAZARD_YELLOW = wornFinish(351, VoxelMat.LaneYellow, [VoxelMat.DummyYellow, 0.2], [VoxelMat.MetalGunmetal, 0.025]);
const HAZARD_BLACK = wornFinish(361, VoxelMat.DummyBlack, [VoxelMat.MetalGunmetal, 0.025]);
const EMBER = VoxelMat.EmberAmber;
const HOT = VoxelMat.CybercabLightbarWarm;

/** Yellow-black chevrons whose points face the eye: bands along Z bent back about row jc. */
function chevrons(jc: number, width = 3): Finish {
  return (x, y, z) => ((Math.floor((cellK(z) - Math.abs(cellJ(y) - jc)) / width) & 1) === 0 ? HAZARD_YELLOW : HAZARD_BLACK)(x, y, z);
}

// -----------------------------------------------------------------------------------------------
// VisDev 1 kit: the parts every weapon shares
// -----------------------------------------------------------------------------------------------

/**
 * One section of a VisDev 1 receiver: upright gunmetal flanks from row j0, then `steps` terraces
 * that each step one cell in over two rows, then a bronze-tan deck two rows thick ending at row j1.
 * The lower edges are chamfered two cells and the end faces one, so abutting sections read as
 * separate stepped blocks. Returns the deck's half width.
 */
function deckedSection(p: LatticePart, half: number, j0: number, j1: number, k0: number, k1: number, steps = 2): number {
  const flankTop = j1 - 2 * steps - 2;
  p.add(bevelCells(-half, half, j0, flankTop, k0, k1, 0, 2, 1), GUNMETAL);
  for (let s = 0; s < steps; s++) {
    const w = half - 1 - s, j = flankTop + 1 + 2 * s;
    p.add(bevelCells(-w, w, j, j + 1, k0, k1, 0, 0, 1), TERRACE);
  }
  const deck = half - 1 - steps;
  p.add(bevelCells(-deck, deck, j1 - 1, j1, k0, k1, 0, 0, 1), BRONZE);
  return deck;
}

/** A dark seam right round a section at row k: the joint between two plates. */
function seam(p: LatticePart, k: number, reach = 14): void {
  p.paint(cells(-reach, reach, -reach, reach, k, k), DARK_IRON);
}

/** The hazard panel: chevrons on a plate one cell proud of the flank at column i, in a dark border. */
function chevronPanel(p: LatticePart, i: number, j0: number, j1: number, k0: number, k1: number, width = 3): void {
  p.block(i, i, j0, j1, k0, k1, DARK_IRON);
  p.tint(i, i, j0 + 1, j1 - 1, k0 + 1, k1 - 1, chevrons((j0 + j1) / 2, width));
}

/** Three stepped latch lugs along the flank at column i, the first at k0. */
function latchLugs(p: LatticePart, i: number, j: number, k0: number, pitch = 6): void {
  for (let n = 0; n < 3; n++) {
    const k = k0 + n * pitch;
    p.block(i, i, j - 2, j + 1, k, k + 3, GUNMETAL);
    p.block(i + 1, i + 1, j - 1, j + 1, k + 1, k + 2, STEEL);
    p.block(i + 1, i + 1, j + 1, j + 1, k + 1, k + 2, BRONZE);
  }
}

/** A tall open rectangular rear aperture sight standing on row j, its frame at k..k+1. */
function apertureSight(p: LatticePart, j: number, k: number, half: number, height: number): void {
  p.add(bevelCells(-half + 1, half - 1, j, j + 1, k - 2, k + 3, 0, 0, 1), GUNMETAL);
  p.block(-half, half, j + 2, j + height, k, k + 1, GUNMETAL).clear(-half + 2, half - 2, j + 4, j + height - 2, k, k + 1);
  p.tint(-half, half, j + height, j + height, k, k + 1, STEEL);
}

/** A crisp front post on row j at k: a base block, a three-cell blade and a cap. */
function frontPost(p: LatticePart, j: number, k: number, height: number): void {
  p.add(bevelCells(-3, 3, j, j + 1, k - 2, k + 3, 0, 0, 1), GUNMETAL);
  p.block(-1, 1, j + 2, j + height, k, k + 1, STEEL);
  p.block(-1, 1, j + height + 1, j + height + 1, k - 1, k + 2, GUNMETAL);
}

/**
 * Raked pistol grip five voxels wide hanging from (jTop, kRear): ribbed rubber wrap, finger
 * grooves, a gunmetal butt cap and a trigger guard. It sits behind the balance so that at rest it
 * hangs below the bottom of the screen. Returns the grip centre in metres: every rig's pivot.
 */
function pistolGripPart(p: LatticePart, kRear: number, jTop: number, rake = 0.24): Vec3 {
  const hinge: Vec3 = [0, jTop * V, kRear * V];
  const raked = (shape: BoundedShape): BoundedShape => rotatedShape(shape, 'x', rake, hinge);
  p.add(raked(bevelCellsY(-2, 2, jTop - 14, jTop, kRear, kRear + 6, 2)), GUNMETAL);
  // Rubber wrap proud of both flanks, grooved every other row.
  p.add(raked(shapeFromPredicate(cm(-3.5, jTop - 13, kRear + 1), cm(3.5, jTop - 1, kRear + 6), (x, y) => Math.abs(x) > 2.5 * V ? (Math.floor((y - hinge[1]) / V + 100) & 1) === 0 : true)), RUBBER);
  for (const drop of [4, 8, 12]) p.add(raked(cells(-1, 1, jTop - drop - 1, jTop - drop, kRear + 7, kRear + 7)), RUBBER);
  p.add(raked(cells(-2, 2, jTop - 2, jTop, kRear - 2, kRear - 1)), STEEL);
  p.add(raked(bevelCellsY(-3, 3, jTop - 16, jTop - 15, kRear - 1, kRear + 7, 1)), GUNMETAL);
  // Trigger guard and blade.
  p.block(-1, 1, jTop - 7, jTop - 6, kRear + 7, kRear + 14, GUNMETAL);
  p.block(-1, 1, jTop - 6, jTop, kRear + 13, kRear + 14, GUNMETAL);
  p.block(0, 0, jTop - 4, jTop - 1, kRear + 9, kRear + 9, MACHINED);
  p.block(0, 0, jTop - 4, jTop - 4, kRear + 8, kRear + 8, MACHINED);
  const c = Math.cos(rake), s = Math.sin(rake);
  const dy = -7.5 * V, dz = 3.5 * V;
  return [0, hinge[1] + c * dy - s * dz, hinge[2] + s * dy + c * dz];
}

// -----------------------------------------------------------------------------------------------
// #01 Rocket Launcher (M7 Demolition Launcher), after the visdev_1 foreground launcher.
// -----------------------------------------------------------------------------------------------

/**
 * A long square receiver in stepped plates: a bronze-tan deck over three terraces and a gunmetal
 * flank carrying the yellow-black chevron panel, three latch lugs ahead of it, a taller riser block
 * with the open rectangular rear sight, a narrower stepped forward housing with the front post, and
 * a heavy ribbed octagonal muzzle collar holding the loaded warhead. The breech block slides back
 * on every shot and reload, the blast shutter swings open, and the reload throws the spent liner
 * out of the back.
 */
function buildRocketLauncherRig(): WeaponRig {
  const rig = new RigBuilder();
  const body = rig.part('body');
  const axisY = -1.5 * V;
  const axis: Vec3 = [0, axisY, 0];

  // Rear receiver: the long deck over the chevron flank, split into three plates.
  deckedSection(body, 9, -10, 7, -46, 4, 3);
  for (const k of [-30, -13]) body.clear(-5, 5, 7, 7, k, k).tint(-5, 5, 6, 6, k, k, DARK_IRON);
  chevronPanel(body, 10, -9, -1, -40, -5, 4);
  // Riser block carrying the rear aperture sight, three latch lugs on its flank.
  deckedSection(body, 9, -10, 9, 5, 22, 3);
  latchLugs(body, 10, -5, 7, 5);
  apertureSight(body, 10, 12, 6, 9);
  // Narrower forward housing: two plates, the front post near the muzzle.
  deckedSection(body, 7, -8, 5, 23, 57, 2);
  seam(body, 40, 8);
  frontPost(body, 6, 50, 6);
  // Heavy stepped muzzle block with two raised ribs, the deck's bronze-tan carried over its crown.
  body.add(bevelCells(-9, 9, -11, 8, 58, 67, 1, 1, 1), GUNMETAL);
  for (const k of [59, 63]) body.add(bevelCells(-10, 10, -12, 9, k, k + 1, 1, 1), STEEL);
  body.add(bevelCells(-8, 8, -10, 7, 68, 70, 1, 1), STEEL);
  body.paint(cells(-5, 5, 6, 9, 58, 70), BRONZE);
  body.carve(prismShape('z', axis, 5.4 * V, 50 * V, 70 * V));
  body.paint(prismShape('z', axis, 6.4 * V, 49 * V, 70 * V), DARK_IRON);
  // Under-rail and the grip, far back so it hangs below the screen.
  body.add(bevelCells(-3, 3, -12, -11, -26, 18, 0, 1, 1), GUNMETAL);
  const gripM = pistolGripPart(body, -36, -11);

  // Breech block: a stepped cap with the exhaust throat and side clamps.
  const breech = rig.part('breech');
  deckedSection(breech, 8, -9, 6, -54, -47, 2);
  seam(breech, -50, 9);
  for (const s of [1, -1]) breech.block(Math.min(9 * s, 10 * s), Math.max(9 * s, 10 * s), -6, -1, -53, -49, STEEL);
  breech.carve(prismShape('z', axis, 5 * V, -55 * V, -48 * V));
  breech.paint(prismShape('z', axis, 6 * V, -55 * V, -47 * V), DARK_IRON);
  rig.part('shutter').add(boxShape(cm(-5.5, -6.5, -56), cm(5.5, 3.5, -55)), chevrons(-2, 2));
  rig.anchor('shutter', [0, 3.5 * V, -55.5 * V], [1, 0, 0]);
  const spent = rig.part('spent', false);
  spent.add(prismShape('z', axis, 4.8 * V, -58 * V, -44 * V, OCTAGON), GUNMETAL);
  spent.add(prismShape('z', axis, 5.3 * V, -58 * V, -57 * V, OCTAGON), DARK_IRON);
  rig.anchor('spent', [0, axisY, -51 * V]);

  // Loaded warhead: gunmetal body in the bore, a chevron band, a bronze ogive and a steel fuse.
  rig.part('warhead').add(
    shapeFromPredicate(cm(-5, -7, 50), cm(5, 4, 71), (x, y, z) => {
      const k = z / V;
      const r = k <= 62 ? 4.6 : 4.6 * Math.sqrt(Math.max(0, 1 - ((k - 62) / 8.5) ** 2));
      return Math.hypot(x, y - axisY) <= r * V;
    }),
    (x, y, z) => {
      const k = cellK(z);
      if (k >= 69) return MACHINED(x, y, z);
      if (k >= 63) return BRONZE(x, y, z);
      if (k >= 59) return Math.floor((Math.atan2(y - axisY, x) / Math.PI) * 4 + 8) % 2 === 0 ? HAZARD_YELLOW(x, y, z) : HAZARD_BLACK(x, y, z);
      return GUNMETAL(x, y, z);
    },
  );
  rig.anchor('muzzle', [0, axisY, 70 * V]);
  return rig.build('rocket_launcher', gripM);
}

// -----------------------------------------------------------------------------------------------
// #02 Kinetic Carbine (K-18 Breacher)
// -----------------------------------------------------------------------------------------------

/** Ammo counter pips on the carbine's rear deck. */
export const CARBINE_COUNTER_PIPS = 5;
/** Casings in flight at once. */
export const CARBINE_CASING_POOL = 4;

/**
 * The launcher's receiver at carbine scale: a terraced bronze-tan deck over gunmetal flanks, a
 * compact chevron strip, an open bolt channel on the seen flank, the ammo counter in the rear deck,
 * the same open rear aperture and front post, a stepped perforated barrel shroud, a slotted muzzle
 * brake and an angled steel magazine ahead of the grip.
 */
function buildKineticCarbineRig(): WeaponRig {
  const rig = new RigBuilder();
  const body = rig.part('body');
  deckedSection(body, 6, -6, 6, -30, 4, 2);
  // Stepped stock and ribbed rubber butt pad.
  deckedSection(body, 5, -8, 4, -44, -31, 1);
  body.add(bevelCells(-5, 5, -8, 4, -46, -45, 1, 1), RUBBER);
  for (let j = -7; j <= 3; j += 2) body.clear(-5, 5, j, j, -46, -46);
  chevronPanel(body, 7, -4, 0, -29, -14, 2);
  // Open bolt channel on the seen flank; ejection port on the far flank.
  body.clear(5, 6, -2, 0, -12, 0);
  body.tint(4, 4, -2, 0, -12, 0, DARK_IRON);
  body.clear(-6, -5, -2, 0, -8, -2);
  body.tint(-4, -4, -2, 0, -8, -2, DARK_IRON);
  // Ammo counter strip in the rear deck: five sockets lit by the pip parts.
  body.tint(-2, 2, 6, 6, -29, -19, RUBBER);
  for (let n = 0; n < CARBINE_COUNTER_PIPS; n++) body.clear(-1, 1, 6, 6, -28 + 2 * n, -28 + 2 * n);
  apertureSight(body, 7, -4, 4, 7);
  // Stepped perforated shroud, the barrel showing at its mouth.
  deckedSection(body, 5, -5, 4, 5, 30, 1);
  for (const s of [1, -1])
    for (let k = 8; k <= 25; k += 4) {
      body.clear(5 * s, 5 * s, -3, -2, k, k + 1);
      body.tint(4 * s, 4 * s, -3, -2, k, k + 1, DARK_IRON);
    }
  seam(body, 17, 6);
  body.rodZ(0, -1, 1.6, 30, 40, MACHINED);
  frontPost(body, 5, 26, 5);
  // Slotted muzzle brake.
  body.add(bevelCells(-3, 3, -4, 3, 40, 47, 1, 1, 1), STEEL);
  for (const k of [42, 45]) body.clear(2, 3, -2, 1, k, k).clear(-3, -2, -2, 1, k, k);
  body.carve(rodZShape(0, -1, 1.5, 38, 47));
  // Magazine well collar.
  body.add(bevelCells(-5, 5, -8, -7, -11, 1, 0, 1), STEEL);
  const gripM = pistolGripPart(body, -26, -7);

  // Angled steel magazine, ribbed, with a stepped base plate.
  const magazine = rig.part('magazine');
  const magHinge: Vec3 = [0, -7 * V, -5 * V];
  const raked = (shape: BoundedShape): BoundedShape => rotatedShape(shape, 'x', -0.22, magHinge);
  magazine.add(raked(bevelCellsY(-3, 3, -21, -8, -10, 0, 1)), GUNMETAL);
  for (let j = -19; j <= -10; j += 3) magazine.add(raked(cells(-4, 4, j, j, -9, -1)), DARK_IRON);
  magazine.add(raked(bevelCellsY(-4, 4, -23, -22, -11, 1, 1)), STEEL);
  magazine.add(raked(cells(-2, 2, -7, -7, -9, -1)), WORN_BRASS);
  rig.anchor('magazine', [0, -15 * V, -5 * V]);

  // Machined bolt carrier in the channel, a charging handle out of the seen flank.
  const bolt = rig.part('bolt');
  bolt.block(3, 5, -2, 0, -11, -1, MACHINED);
  bolt.block(5, 5, -1, -1, -10, -2, DARK_IRON);
  bolt.block(6, 7, -1, 0, -5, -4, GUNMETAL);
  bolt.block(8, 9, -2, 1, -6, -3, STEEL);

  for (let n = 0; n < CARBINE_COUNTER_PIPS; n++) rig.part(`pip${n}`).block(-1, 1, 6, 6, -28 + 2 * n, -28 + 2 * n, EMBER);
  for (let n = 0; n < CARBINE_CASING_POOL; n++) {
    const casing = rig.part(`casing${n}`, false);
    casing.block(-6, -5, -2, -1, -6, -4, WORN_BRASS);
    casing.block(-6, -5, -2, -1, -7, -7, MACHINED);
  }
  rig.anchor('eject', [-5.5 * V, -1 * V, -5.5 * V]);
  rig.anchor('muzzle', [0, -0.5 * V, 48 * V]);
  return rig.build('kinetic_carbine', gripM);
}

// -----------------------------------------------------------------------------------------------
// #03 Thermal Cutter: heavy industrial thermal lance.
// -----------------------------------------------------------------------------------------------

/** Louvre slat positions (k) in the cutter's dorsal vents. */
const CUTTER_VENT_SLATS = [-28, -25, -22, -19, -16, -13, -10];

/**
 * The family receiver with two rows of flush louvred vents let into the deck, which hinge open and
 * glow amber on overheat; a chevron panel on the seen flank; a wide stepped yoke; twin machined
 * emitter rails bending in to the electrodes over an amber filament; and a ribbed coolant cell
 * under the front.
 */
function buildThermalCutterRig(): WeaponRig {
  const rig = new RigBuilder();
  const body = rig.part('body');
  deckedSection(body, 6, -7, 7, -32, 2, 2);
  deckedSection(body, 5, -6, 5, -35, -33, 1);
  // Vent wells either side of the spine: a dark floor two rows down.
  for (const s of [1, -1]) {
    const [i0, i1] = s > 0 ? [1, 3] : [-3, -1];
    body.clear(i0, i1, 6, 7, -29, -6);
    body.tint(i0, i1, 5, 5, -29, -6, DARK_IRON);
  }
  chevronPanel(body, 7, -5, 0, -29, -10, 3);
  // Wide stepped yoke and the nozzle.
  deckedSection(body, 7, -9, 8, 3, 10, 3);
  body.rodZ(0, 0, 2.6, 11, 12, DARK_IRON, OCTAGON);
  // Coolant cell under the front: stepped end caps, ribs and a warm gauge lamp.
  body.add(bevelCells(-4, 4, -12, -8, -8, 6, 1, 1, 1), STEEL);
  for (const k of [-9, 7]) body.add(bevelCells(-5, 5, -13, -7, k, k, 1, 1), GUNMETAL);
  for (const k of [-5, -1]) body.tint(-5, 5, -13, -8, k, k, DARK_IRON);
  body.block(5, 5, -10, -10, 2, 3, EMBER);
  const gripM = pistolGripPart(body, -30, -8);

  // Glow under the vents, shown while the cutter runs hot.
  const glow = rig.part('vent_glow', false);
  for (const [i0, i1] of [[1, 3], [-3, -1]]) glow.block(i0, i1, 6, 6, -29, -6, EMBER).tint(i0 === 1 ? 2 : -2, i0 === 1 ? 2 : -2, 6, 6, -27, -8, HOT);

  // Louvre rows hinged along the spine. Cool: flush bronze-tan slats. Hot: heat-tinted copper slats
  // with glowing outer edges, shown while the cutter runs hot.
  const ventRow = (side: 1 | -1, hot: boolean): void => {
    const name = `vents_${side > 0 ? 'right' : 'left'}`;
    const part = rig.part(`${name}${hot ? '_hot' : ''}`, !hot);
    for (const k of CUTTER_VENT_SLATS) {
      const [i0, i1] = side > 0 ? [1, 3] : [-3, -1];
      part.block(i0, i1, 7, 7, k, k + 1, hot ? DARK_COPPER : BRONZE);
      if (hot) part.tint(3 * side, 3 * side, 7, 7, k, k + 1, EMBER);
    }
    rig.anchor(name, [side * 0.5 * V, 8 * V, 0], [0, 0, 1]);
  };
  for (const hot of [false, true]) {
    ventRow(1, hot);
    ventRow(-1, hot);
  }

  // Twin machined emitter rails off the yoke, clamped twice, bending in to the electrodes.
  const emitter = (name: string, side: 1 | -1): void => {
    const p = rig.part(name);
    const rows = (a: number, b: number): [number, number] => [Math.min(a * side, b * side), Math.max(a * side, b * side)];
    p.block(-1, 1, ...rows(5, 7), 11, 33, STEEL);
    p.tint(-1, 1, ...rows(7, 7), 11, 33, MACHINED);
    for (const k of [16, 24]) p.block(-2, 2, ...rows(4, 8), k, k + 1, GUNMETAL);
    p.tint(-1, 1, ...rows(5, 7), 29, 33, DARK_COPPER);
    p.block(-1, 1, ...rows(3, 6), 34, 35, GUNMETAL);
    p.block(-1, 1, ...rows(1, 3), 36, 37, MACHINED);
  };
  emitter('emitter_upper', 1);
  emitter('emitter_lower', -1);
  // Amber filament with a warm-white core along the beam line.
  const filament = rig.part('filament');
  filament.rodZ(0, 0, 1.0, 13, 36, EMBER);
  filament.rodZ(0, 0, 0.5, 14, 35, HOT);
  rig.anchor('muzzle', [0, 0.5 * V, 37 * V]);
  return rig.build('thermal_cutter', gripM);
}

// -----------------------------------------------------------------------------------------------
// #04 Frag Mortar: break-action six-chamber revolving mortar.
// -----------------------------------------------------------------------------------------------

/** Chambers in the mortar drum; the drum turns one chamber per shot. */
export const MORTAR_CHAMBER_COUNT = 6;
/** Chamber angles (radians) on the mortar drum, the first under the barrel. */
const MORTAR_CHAMBERS = Array.from({ length: MORTAR_CHAMBER_COUNT }, (_, n) => Math.PI / 2 + (n * Math.PI * 2) / MORTAR_CHAMBER_COUNT);
/** Radius of the chamber circle, in voxels. */
const MORTAR_PITCH_RADIUS = 5.8;

/**
 * The family receiver as a breech housing with a chevron cheek panel, a flip-up square leaf sight
 * and a hinged latch; a recoil shield low behind a heavy gunmetal six-chamber drum; and a
 * break-action barrel: a bronze-tan breech bridge over the drum, a stubby stepped steel tube with
 * reinforcing rings and a heavy muzzle collar.
 */
function buildFragMortarRig(): WeaponRig {
  const rig = new RigBuilder();
  const body = rig.part('body');
  deckedSection(body, 7, -9, 6, -32, -12, 2);
  chevronPanel(body, 8, -7, -1, -30, -14, 3);
  // Rear plate and a ribbed rubber recoil buffer.
  body.add(bevelCells(-6, 6, -8, 5, -34, -33, 2, 2), GUNMETAL);
  body.rodZ(0, -1, 2.8, -36, -35, RUBBER);
  for (const k of [-36]) body.paint(rodZShape(0, -1, 2.9, k, k, { innerRadius: 1.6 }), DARK_IRON);
  // Half-disc recoil shield low behind the drum.
  const shieldTop = -2;
  body.add(shapeFromPredicate(cm(-10, -10, -11), cm(10, shieldTop, -9), (x, y) => Math.hypot(x / V, y / V - 0.5) <= 9.8), GUNMETAL);
  body.paint(shapeFromPredicate(cm(-10, -10, -11), cm(10, shieldTop, -9), (x, y) => Math.hypot(x / V, y / V - 0.5) > 8.8), STEEL);
  body.rodZ(0, 0, 2.8, -11, -9, STEEL);
  // Lower frame arm under the drum to the hinge knuckle.
  body.block(-3, 3, -14, -10, -10, 11, GUNMETAL);
  for (let k = -6; k <= 8; k += 4) body.tint(-3, 3, -14, -14, k, k + 1, DARK_IRON);
  body.rodX(-12, 11, 2.3, -4, 4, STEEL);
  // Leaf-sight base and latch seat on the deck.
  body.block(-3, 3, 7, 7, -17, -14, GUNMETAL);
  const gripM = pistolGripPart(body, -28, -10);
  rig.part('lamp').block(-1, 1, 7, 7, -26, -24, EMBER);

  // Six-chamber drum: a steel tube per chamber round a gunmetal core, dark bands across the lobes,
  // dark chamber mouths at the front and shell heads with primers at the rear.
  const drum = rig.part('drum');
  drum.rodZ(0, 0, 6.2, -7, 9, GUNMETAL);
  MORTAR_CHAMBERS.forEach((angle) => {
    const ci = MORTAR_PITCH_RADIUS * Math.cos(angle), cj = MORTAR_PITCH_RADIUS * Math.sin(angle);
    drum.rodZ(ci, cj, 3.4, -6, 8, STEEL);
    drum.rodZ(ci, cj, 2.9, -7, -7, GUNMETAL);
    drum.rodZ(ci, cj, 2.9, 9, 9, GUNMETAL);
    drum.carve(rodZShape(ci, cj, 2.2, 5, 9));
    drum.rodZ(ci, cj, 2.2, 5, 5, DARK_IRON);
    drum.rodZ(ci, cj, 2.7, -8, -8, WORN_BRASS, { innerRadius: 1.0 });
    drum.rodZ(ci, cj, 0.8, -8, -8, MACHINED);
  });
  for (const [k0, k1] of [[-5, -4], [6, 7]]) drum.paint(shapeFromPredicate(cm(-10, -10, k0), cm(10, 11, k1 + 1), (x, y) => Math.hypot(x / V, y / V - 0.5) > 7.4), DARK_IRON);
  drum.rodZ(0, 0, 1.6, -9, 10, MACHINED);
  drum.rodZ(0, 0, 2.6, -8, -8, GUNMETAL);
  rig.anchor('drum', [0, 0.5 * V, 0], [0, 0, 1]);

  // Break-action barrel: breech collar, bridge, yoke, stepped tube and muzzle collar.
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
  // The bronze-tan breech bridge over the drum, stepped like the receiver deck.
  barrel.block(-4, 4, 11, 11, -8, 10, TERRACE);
  barrel.block(-3, 3, 12, 13, -8, 10, BRONZE);
  barrel.block(-3, 3, 10, 13, -9, -9, GUNMETAL);
  barrel.rodZ(0, bj, 6.6, 12, 31, STEEL, OCTAGON);
  for (const k of [15, 21, 27]) barrel.rodZ(0, bj, 7.4, k, k + 1, GUNMETAL, OCTAGON);
  barrel.rodZ(0, bj, 8.4, 31, 36, GUNMETAL, OCTAGON);
  barrel.rodZ(0, bj, 9.0, 32, 33, STEEL, OCTAGON);
  barrel.rodZ(0, bj, 7.4, 37, 38, STEEL, OCTAGON);
  barrel.paint(cells(-3, 3, 12, 16, 31, 38), BRONZE);
  barrel.carve(rodZShape(0, bj, 4.4, 10, 38));
  // Rifling lands spiral down the bore wall.
  barrel.paint(rodZShape(0, bj, 5.6, 10, 38), (x, y, z) => {
    const t = z / V / 9 - (Math.atan2(y - bore[1], x) / (Math.PI * 2)) * 6;
    return t - Math.floor(t) < 0.5 ? DARK_IRON(x, y, z) : GUNMETAL(x, y, z);
  });
  barrel.add(bevelCellsY(-2, 2, -8, -1, 22, 27, 1), RUBBER);
  for (const j of [-7, -5, -3]) barrel.block(-3, 3, j, j, 23, 26, RUBBER);
  rig.anchor('barrel', [0, -11.5 * V, 11.5 * V], [1, 0, 0]);
  rig.anchor('muzzle', [0, bore[1], 39 * V]);

  // Hinged latch: lever over the drum that catches the bridge.
  const latch = rig.part('latch');
  latch.block(-1, 1, 7, 8, -12, -10, STEEL);
  latch.block(-2, 2, 9, 10, -12, -11, BRONZE);
  latch.block(-1, 1, 9, 10, -10, -10, MACHINED);
  rig.anchor('latch', [0, 7.5 * V, -11.5 * V], [1, 0, 0]);

  // Flip-up square leaf sight with an open aperture.
  const leaf = rig.part('leaf_sight');
  leaf.block(-3, 3, 8, 15, -16, -15, GUNMETAL).clear(-1, 1, 10, 13, -16, -15);
  leaf.tint(-3, 3, 15, 15, -16, -15, STEEL);
  rig.anchor('leaf_sight', [0, 8 * V, -15 * V], [1, 0, 0]);
  return rig.build('frag_mortar', gripM);
}

// -----------------------------------------------------------------------------------------------
// #05 Gravity Sling
// -----------------------------------------------------------------------------------------------

export const SLING_CLAWS = 3;
export const SLING_CHARGE_LAMPS = 3;

/** Angle of claw n about the barrel axis; claw 0 stands on top. */
const slingClawAngle = (n: number): number => (n * Math.PI * 2) / SLING_CLAWS;

/**
 * The family receiver with three amber charge bars let into the deck and a chevron panel on the
 * flank; a dark copper induction coil recessed in a cage of four bars between square flanges; an
 * emitter collar; and three heavy machined dark-steel clamping jaws, worn brass at the tips, round a
 * warm-amber emitter core.
 */
function buildGravitySlingRig(): WeaponRig {
  const rig = new RigBuilder();
  const axisY = -0.5 * V;
  const body = rig.part('body');
  deckedSection(body, 8, -9, 7, -34, -10, 3);
  deckedSection(body, 7, -8, 6, -37, -35, 2);
  chevronPanel(body, 9, -8, -2, -31, -14, 3);
  // Charge-bar sockets in the deck.
  for (const i of [-3, 0, 3]) {
    body.clear(i, i, 7, 7, -28, -15);
    body.tint(i, i, 6, 6, -28, -15, DARK_IRON);
  }
  // Dark copper induction coil recessed in a cage: square flanges, four bars, the deck bar on top.
  body.rodZ(0, -1, 5.8, -9, 13, DARK_IRON);
  body.add(helixZShape(0, -0.5, 5.6, 7.4, -8, 12, 2, 0.55), DARK_COPPER);
  for (const k of [-9, 13]) body.add(bevelCells(-9, 9, -10, 8, k, k, 3, 3), GUNMETAL);
  for (let n = 0; n < 4; n++) {
    const a = (n * Math.PI) / 2;
    body.add(prismShape('z', [Math.cos(a) * 8.2 * V, axisY + Math.sin(a) * 8.2 * V, 0], 1.6 * V, -8 * V, 13 * V, { sides: 4 }), n === 1 ? BRONZE : GUNMETAL);
  }
  // Emitter collar with three jaw mounts.
  body.rodZ(0, -1, 8.6, 14, 19, STEEL, { ...OCTAGON, innerRadius: 4.6 });
  body.rodZ(0, -1, 9.3, 18, 19, GUNMETAL, { ...OCTAGON, innerRadius: 6 });
  for (let n = 0; n < SLING_CLAWS; n++) body.add(rotatedShape(cells(-3, 3, 7, 10, 14, 18), 'z', slingClawAngle(n), [0, axisY, 0]), GUNMETAL);
  const gripM = pistolGripPart(body, -30, -10);
  for (let n = 0; n < SLING_CHARGE_LAMPS; n++) {
    const i = [-3, 0, 3][n];
    rig.part(`charge${n}`).block(i, i, 7, 7, -28, -15, EMBER);
  }

  // Warm core and the flare ring that pulses round it.
  const coreAt = 25.5 * V;
  rig.part('core')
    .add(shapeFromPredicate(cm(-4, -5, 21), cm(4, 4, 30), (x, y, z) => Math.hypot(x, y - axisY, z - coreAt) <= 3.9 * V), EMBER)
    .add(shapeFromPredicate(cm(-3, -4, 23), cm(3, 3, 28), (x, y, z) => Math.hypot(x, y - axisY, z - coreAt) <= 2.3 * V), HOT);
  rig.part('core_flare', false)
    .add(prismShape('z', [0, axisY, 0], 6.6 * V, 24 * V, 26 * V, { innerRadius: 5.2 * V }), EMBER)
    .add(prismShape('z', [0, axisY, 0], 1.0 * V, 19 * V, 32 * V), HOT);
  rig.anchor('core', [0, axisY, coreAt]);

  // Three heavy jaws, authored on top and turned 120 degrees apart: gunmetal knuckle, a machined
  // dark-steel arm with a ridge along its back, a steel elbow pin and a worn brass tooth hooked in.
  const centreLine = (k: number): number => (k < 19 ? 8.8 : k < 27 ? 8.8 + (k - 19) * 0.25 : k < 30 ? 10.8 - (k - 27) * 0.5 : 9.3 - (k - 30) * 0.95);
  const claw = shapeFromPredicate(cm(-3, -1, 15), cm(3, 13, 39), (x, y, z) => {
    const k = z / V, r = (y - axisY) / V;
    if (k < 15 || k > 38) return false;
    if (k > 36) return Math.abs(x) <= 1.51 * V && r >= 1.8 && r <= 4.6;
    const half = k < 27 ? 1.8 : 1.5;
    const wide = 2.01;
    const c = centreLine(k);
    if (Math.abs(x) <= wide * V && Math.abs(r - c) <= half) return true;
    return k >= 20 && k <= 26 && Math.abs(x) <= 1.01 * V && r > c && r <= c + 2.8;
  });
  const clawMaterial: MaterialField = (x, y, z) => {
    const k = z / V, r = (y - axisY) / V;
    if (k > 33) return WORN_BRASS(x, y, z);
    if (k >= 26 && k < 28) return MACHINED(x, y, z);
    if (k < 19) return GUNMETAL(x, y, z);
    return r > centreLine(k) + 1.6 ? GUNMETAL(x, y, z) : STEEL(x, y, z);
  };
  const elbow = prismShape('x', [0, axisY + 10.6 * V, 27.5 * V], 1.3 * V, -2.5 * V, 2.5 * V);
  for (let n = 0; n < SLING_CLAWS; n++) {
    const a = slingClawAngle(n);
    const part = rig.part(`claw${n}`);
    part.add(rotatedShape(claw, 'z', a, [0, axisY, 0]), clawMaterial);
    part.add(rotatedShape(elbow, 'z', a, [0, axisY, 0]), DARK_IRON);
    rig.anchor(`claw${n}`, [-Math.sin(a) * 8.8 * V, axisY + Math.cos(a) * 8.8 * V, 17 * V], [Math.cos(a), Math.sin(a), 0]);
  }
  rig.anchor('muzzle', [0, axisY, 32 * V]);
  return rig.build('gravity_sling', gripM);
}

// -----------------------------------------------------------------------------------------------
// #06 Portal Projector
// -----------------------------------------------------------------------------------------------

/** Apothems of the portal aperture frame, in voxels. */
const PORTAL_FRAME_OUTER = 12.5;
const PORTAL_FRAME_INNER = 9;
/** Height of the frame's centre above the bore line, in centimetres: it stands proud of the receiver. */
const PORTAL_RING_RISE = 5;
/** Segments of the rotating inner ring. */
const PORTAL_RING_SEGMENTS = 16;

/** Apothem of a regular octagon with flats on the axes. */
const octagonApothem = (x: number, y: number): number => Math.max(Math.abs(x), Math.abs(y), (Math.abs(x) + Math.abs(y)) / Math.SQRT2);

/**
 * The family receiver and stock with a chevron panel and a pop-up charge cell on the deck, a stepped
 * emitter block, and a machined octagonal aperture frame coaxial with the bore, carried on two side
 * stabiliser rails: a steel face, a dark brass inner lip, four clamp lugs and, set back inside it,
 * a turning ring of warm-amber segments between dark brass spacers.
 */
function buildPortalProjectorRig(): WeaponRig {
  const rig = new RigBuilder();
  const body = rig.part('body');
  deckedSection(body, 6, -7, 6, -30, 0, 2);
  chevronPanel(body, 7, -5, 0, -27, -12, 3);
  // Stepped stock and butt pad.
  deckedSection(body, 5, -8, 4, -42, -31, 1);
  body.add(bevelCells(-5, 5, -8, 4, -44, -43, 1, 1), RUBBER);
  // Charge-cell cradle on the deck.
  for (const i of [-3, 3]) body.block(i, i, 7, 8, -25, -9, GUNMETAL);
  // Emitter block and its nozzle.
  deckedSection(body, 7, -8, 7, 1, 8, 2);
  body.add(prismShape('z', [0, 0, 0], 3 * V, 9 * V, 11 * V, OCTAGON), DARK_IRON);
  body.add(prismShape('z', [0, 0, 0], 1.2 * V, 11 * V, 12 * V, OCTAGON), MACHINED);
  // Side stabiliser rails from the receiver into the frame.
  for (const s of [1, -1]) {
    const [i0, i1] = s > 0 ? [8, 9] : [-9, -8];
    body.block(i0, i1, -2, 1, -10, 13, STEEL);
    body.tint(i0, i1, 1, 1, -10, 13, BRONZE);
    body.block(i0, i1, -3, 2, -10, -9, GUNMETAL);
    body.block(7 * s, 7 * s, -2, 1, -10, -9, GUNMETAL);
  }
  // The aperture frame.
  const cy = PORTAL_RING_RISE * V;
  const frame = shapeFromPredicate(cm(-14, PORTAL_RING_RISE - 14, 14), cm(14, PORTAL_RING_RISE + 14, 19), (x, y) => {
    const a = octagonApothem(x / V, (y - cy) / V);
    return a <= PORTAL_FRAME_OUTER && a >= PORTAL_FRAME_INNER;
  });
  body.add(frame, (x, y, z) => {
    const a = octagonApothem(x / V, (y - cy) / V);
    if (a < PORTAL_FRAME_INNER + 1.2) return WORN_BRASS(x, y, z);
    if (cellK(z) === 18 || a > PORTAL_FRAME_OUTER - 0.8) return MACHINED(x, y, z);
    return GUNMETAL(x, y, z);
  });
  body.paint(cells(-4, 4, PORTAL_RING_RISE + 10, PORTAL_RING_RISE + 14, 14, 18), BRONZE);
  for (let n = 0; n < 4; n++) {
    const a = Math.PI / 4 + (n * Math.PI) / 2;
    const at: Vec3 = [Math.cos(a) * 11.6 * V, cy + Math.sin(a) * 11.6 * V, 0];
    body.add(rotatedShape(boxShape([at[0] - 2 * V, at[1] - 1.5 * V, 13 * V], [at[0] + 2 * V, at[1] + 1.5 * V, 19 * V]), 'z', a + Math.PI / 2, at), STEEL);
  }
  const gripM = pistolGripPart(body, -22, -8);
  rig.part('end0').block(8, 8, -5, -5, 3, 3, EMBER);
  rig.part('end1', false).block(8, 8, -5, -5, 6, 6, EMBER);

  // Turning inner ring: amber segments between dark brass spacers, set back in the frame.
  const segment = (x: number, y: number): number => ((Math.floor((Math.atan2(y - cy, x) / (Math.PI * 2)) * PORTAL_RING_SEGMENTS) % PORTAL_RING_SEGMENTS) + PORTAL_RING_SEGMENTS) % PORTAL_RING_SEGMENTS;
  rig.part('aperture').add(prismShape('z', [0, cy, 0], 9.3 * V, 15 * V, 17 * V, { innerRadius: 8.1 * V }), (x, y, z) => (segment(x, y) % 4 === 3 ? WORN_BRASS(x, y, z) : EMBER));

  // Pop-up charge cell in the cradle, an amber window band in its middle.
  const breech = rig.part('breech');
  breech.rodZ(0, 8, 2.4, -24, -10, STEEL);
  for (const k of [-25, -9]) breech.rodZ(0, 8, 2.7, k, k, GUNMETAL);
  breech.paint(rodZShape(0, 8, 2.5, -19, -16), EMBER);
  rig.anchor('breech', [0, 7 * V, -9.5 * V], [1, 0, 0]);
  rig.anchor('ring', [0, cy, 0], [0, 0, 1]);
  rig.anchor('muzzle', [0, cy, 19 * V]);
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
