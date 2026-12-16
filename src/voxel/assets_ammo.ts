/**
 * Ordnance in flight and in the world, sculpted on the same 1.5 cm lattice as the weapons:
 * rocket warheads, mortar shells, sticky C4 bricks, portal discs and rims, carbine tracer
 * slugs, molten slag, slag streaks, the glowing cut, embers and the Grav Sling's grasp filaments.
 *
 * Sizes come from ORDNANCE_DIMENSIONS, the table the simulation's swept collision reads, so the
 * silhouette a player dodges is the sphere that hits. Every glowing voxel is EmberAmber or
 * CybercabLightbarWarm: no cool or blue emissive anywhere.
 *
 * Local axes: +Z is the direction of flight (rockets, shells, tracers, discs) or, for the C4 brick,
 * +Y is the surface normal. Every pivot is the ordnance centre (the collision sphere centre), so a
 * lamp asset given the same transform as its host lands exactly on it.
 */
import { VoxelMat, type Vec3 } from '../shared/v4_protocol';
import { ORDNANCE_DIMENSIONS, ORDNANCE_VOXEL_SIZE_M } from '../sim/v4/ordnance_dimensions';
import type { HeroVoxelAsset } from './assets';
import { hash3 } from './noise';
import { type BoundedShape, type MaterialField, ImplicitVoxelModel, boxShape, metresToLocalVoxel, prismShape, shapeFromPredicate } from './assets_geometry';

const V = ORDNANCE_VOXEL_SIZE_M;
/** Voxel centres on whole multiples of V on every axis: odd widths stay symmetric about 0. */
const LATTICE_ANCHOR: Vec3 = [-V / 2, -V / 2, -V / 2];

export const ORDNANCE_ASSET_NAMES = [
  'rocket',
  'faultline_rocket',
  'deep_bore',
  'mortar_shell',
  'mortar_shell_lamp',
  'breach_charge',
  'breach_charge_lamp',
  'portal_disc',
  'portal_rim_a_0',
  'portal_rim_a_1',
  'portal_rim_a_2',
  'portal_rim_a_3',
  'portal_rim_b_0',
  'portal_rim_b_1',
  'portal_rim_b_2',
  'portal_rim_b_3',
  'carbine_tracer',
  'molten_slag',
  'slag_streak',
  'cut_glow',
  'ember_spark',
  'grasp_filament',
] as const;

export type OrdnanceAssetName = (typeof ORDNANCE_ASSET_NAMES)[number];

/** Opening sizes of the portal rim as it expands, as fractions of the full rim. */
export const PORTAL_RIM_STAGES = [0.14, 0.34, 0.64, 1] as const;
/** Length of one grasp-filament link, laid end to end along a Grav Sling tether arc. */
export const GRASP_FILAMENT_LINK_M = 10 * V;

/** Inclusive voxel-centre index box. */
const cells = (i0: number, i1: number, j0: number, j1: number, k0: number, k1: number): BoundedShape =>
  boxShape([(i0 - 0.5) * V, (j0 - 0.5) * V, (k0 - 0.5) * V], [(i1 + 0.5) * V, (j1 + 0.5) * V, (k1 + 0.5) * V]);

/** Prism along Z about the origin axis; radius in voxels; k inclusive. */
const rodZ = (radius: number, k0: number, k1: number, inner = 0, sides = 0): BoundedShape =>
  prismShape('z', [0, 0, 0], radius * V, (k0 - 0.5) * V, (k1 + 0.5) * V, { innerRadius: inner * V, sides });

/** A finish: a base material with sparse patches (shares are surface fractions). */
function finish(salt: number, base: number, ...patches: ReadonlyArray<readonly [number, number]>): MaterialField {
  return (x, y, z) => {
    let draw = hash3(Math.round(x / V) >> 1, Math.round(y / V) >> 1, Math.round(z / V) >> 2, salt);
    for (const [material, share] of patches) {
      draw -= share;
      if (draw < 0) return material;
    }
    return base;
  };
}

const IRON = finish(501, VoxelMat.MetalGunmetal, [VoxelMat.Asphalt, 0.3]);
const DARK = finish(503, VoxelMat.Asphalt, [VoxelMat.DummyBlack, 0.25], [VoxelMat.MetalGunmetal, 0.1]);
const CHARCOAL = finish(507, VoxelMat.DummyBlack, [VoxelMat.Asphalt, 0.35]);
const BRASS = finish(509, VoxelMat.MetalBrass, [VoxelMat.WoodPlank, 0.06]);
const TERRACOTTA = finish(511, VoxelMat.PlasterTerracotta, [VoxelMat.BrickWarm, 0.15]);
/** Yellow-black sectors round the Z axis (a hazard band on a round body). */
const hazardRing = (sectors: number): MaterialField => (x, y) =>
  Math.floor(((Math.atan2(y, x) / (Math.PI * 2)) * sectors + sectors) % sectors) % 2 === 0 ? VoxelMat.LaneYellow : VoxelMat.DummyBlack;

function place(name: OrdnanceAssetName, model: ImplicitVoxelModel): HeroVoxelAsset {
  const placed = model.rasterize({ voxelSizeM: V, latticeAnchorM: LATTICE_ANCHOR });
  if (placed.volume.solidCount === 0) throw new Error(`Ordnance ${name} is empty`);
  return { name, volume: placed.volume, pivot: metresToLocalVoxel(placed, [0, 0, 0]) };
}

// ----------------------------------------------------------------------------------------------- rockets

/**
 * Rocket warhead, 36 voxels nose to nozzle: brass ogive nose, gunmetal body with a hazard band,
 * four tail fins spanning 11 voxels, and an amber thruster core in a steel nozzle at the back.
 */
function rocket(variant: 'rocket' | 'faultline_rocket' | 'deep_bore'): ImplicitVoxelModel {
  const m = new ImplicitVoxelModel();
  const { lengthM, bodyDiameterM, finSpanM } = ORDNANCE_DIMENSIONS.rocket;
  const half = Math.round(lengthM / V / 2); // 18
  const radius = bodyDiameterM / V / 2; // 3.5
  const fin = Math.floor(finSpanM / V / 2); // 5
  const tail = -half, noseStart = half - 9;
  m.add(rodZ(radius, tail + 2, noseStart - 1, 0, 8), variant === 'faultline_rocket' ? TERRACOTTA : IRON);
  // Ogive nose (steel drill point on the deep bore).
  m.add(
    shapeFromPredicate([-radius * V, -radius * V, (noseStart - 0.5) * V], [radius * V, radius * V, (half - 0.5) * V], (x, y, z) => {
      const t = (z / V - (noseStart - 0.5)) / 9;
      return Math.hypot(x, y) <= radius * V * Math.sqrt(Math.max(0, 1 - t * t)) + 0.2 * V;
    }),
    variant === 'deep_bore' ? IRON : (x, y, z) => (Math.round(z / V) >= half - 2 ? VoxelMat.MetalGunmetal : BRASS_AT(x, y, z)),
  );
  m.paint(rodZ(radius + 1, noseStart - 4, noseStart - 3), hazardRing(8));
  m.paint(rodZ(radius + 1, noseStart - 1, noseStart - 1), BRASS);
  // Four tail fins, raked at the leading edge.
  for (let k = tail + 1; k <= tail + 9; k++) {
    const reach = k <= tail + 6 ? fin : fin - (k - (tail + 6));
    if (reach <= radius) continue;
    for (const s of [-1, 1]) {
      m.add(cells(0, 0, s > 0 ? 3 : -reach, s > 0 ? reach : -3, k, k), DARK);
      m.add(cells(s > 0 ? 3 : -reach, s > 0 ? reach : -3, 0, 0, k, k), DARK);
    }
  }
  // Nozzle ring with the thruster core recessed in it.
  m.add(rodZ(radius, tail, tail + 1, 2.1, 8), IRON);
  m.add(rodZ(2.1, tail + 1, tail + 1), VoxelMat.EmberAmber);
  m.add(rodZ(1.1, tail + 1, tail + 1), VoxelMat.CybercabLightbarWarm);
  return m;
}

const BRASS_AT = (x: number, y: number, z: number): number => (typeof BRASS === 'number' ? BRASS : BRASS(x, y, z));

// ----------------------------------------------------------------------------------------------- mortar

/** Banded canister: terracotta body, brass bands, rounded steel ends and a fuse housing. */
function mortarShell(): ImplicitVoxelModel {
  const m = new ImplicitVoxelModel();
  const { lengthM, diameterM } = ORDNANCE_DIMENSIONS.mortarShell;
  const half = Math.floor(lengthM / V / 2); // 6
  const radius = diameterM / V / 2; // 4.5
  m.add(rodZ(radius, -half + 1, half - 1), TERRACOTTA);
  for (const k of [-half + 1, 0, half - 1]) m.paint(rodZ(radius + 1, k, k), BRASS);
  m.add(rodZ(radius - 1, -half, -half), IRON);
  m.add(rodZ(radius - 1, half, half), IRON);
  m.add(rodZ(1.6, half, half), VoxelMat.DummyBlack); // fuse housing, the lamp sits in it
  return m;
}

function mortarShellLamp(): ImplicitVoxelModel {
  const half = Math.floor(ORDNANCE_DIMENSIONS.mortarShell.lengthM / V / 2);
  return new ImplicitVoxelModel().add(cells(0, 0, 0, 0, half + 1, half + 1), VoxelMat.EmberAmber);
}

// ----------------------------------------------------------------------------------------------- C4

/**
 * Sticky breach charge, +Y off the surface: a matte charcoal brick wrapped in a hazard band and
 * brass straps, a brass detonator cap with copper leads, and a socket for the armed lamp.
 */
function breachCharge(): ImplicitVoxelModel {
  const m = new ImplicitVoxelModel();
  const { widthM, thicknessM, depthM } = ORDNANCE_DIMENSIONS.breachCharge;
  const hi = Math.floor(widthM / V / 2), hj = Math.floor(thicknessM / V / 2), hk = Math.floor(depthM / V / 2); // 12, 4, 9
  m.add(cells(-hi, hi, -hj, hj, -hk, hk), CHARCOAL);
  // Bevel the long top edges one voxel.
  for (const k of [-hk, hk]) m.subtract(cells(-hi, hi, hj, hj, k, k));
  for (const i of [-hi, hi]) m.subtract(cells(i, i, hj, hj, -hk, hk));
  // Hazard band round the middle, brass straps either side of it.
  m.paint(cells(-hi, hi, -hj, hj, -2, 2), (x, _y, z) => (Math.floor((Math.round(x / V) + Math.round(z / V) + 40) / 2) % 2 === 0 ? VoxelMat.LaneYellow : VoxelMat.DummyBlack));
  for (const i of [-8, 8]) m.paint(cells(i - 1, i, -hj, hj, -hk, hk), BRASS);
  // Detonator cap, three voxels proud, with the lamp socket and two copper leads.
  m.add(cells(-3, 3, hj + 1, hj + 2, -2, 2), BRASS);
  m.add(cells(-2, 2, hj + 3, hj + 3, -1, 1), VoxelMat.MetalBrass);
  m.subtract(cells(0, 0, hj + 3, hj + 3, 0, 0));
  m.add(cells(-6, -4, hj + 1, hj + 1, 0, 0), VoxelMat.BrickWarm);
  m.add(cells(4, 6, hj + 1, hj + 1, 0, 0), VoxelMat.BrickWarm);
  return m;
}

function breachChargeLamp(): ImplicitVoxelModel {
  const hj = Math.floor(ORDNANCE_DIMENSIONS.breachCharge.thicknessM / V / 2);
  return new ImplicitVoxelModel().add(cells(0, 0, hj + 3, hj + 3, 0, 0), VoxelMat.EmberAmber).add(cells(-1, 1, hj + 4, hj + 4, -1, 1), VoxelMat.EmberAmber);
}

// ----------------------------------------------------------------------------------------------- portals

/** Octagon apothem of a point in the XY plane. */
const apothem = (x: number, y: number): number => Math.max(Math.abs(x), Math.abs(y), (Math.abs(x) + Math.abs(y)) / Math.SQRT2);

/** The spinning disc a Portal Ring shot throws: brass ring, gunmetal segments, amber pads. */
function portalDisc(): ImplicitVoxelModel {
  const m = new ImplicitVoxelModel();
  const outer = ORDNANCE_DIMENSIONS.portalDisc.diameterM / V / 2; // 9.5
  m.add(rodZ(outer, -1, 1, outer - 3.6), (x, y, z) => {
    const r = Math.hypot(x, y) / V;
    if (r > outer - 1.2) return VoxelMat.MetalBrass;
    return Math.floor(((Math.atan2(y, x) / Math.PI) * 4 + 8)) % 2 === 0 ? VoxelMat.MetalGunmetal : BRASS_AT(x, y, z);
  });
  m.add(rodZ(outer - 3.6, 0, 0, outer - 4.8), VoxelMat.EmberAmber);
  for (let n = 0; n < 4; n++) {
    const a = (n / 4) * Math.PI * 2 + Math.PI / 4;
    m.add(prismShape('z', [Math.cos(a) * (outer - 2) * V, Math.sin(a) * (outer - 2) * V, 0], 0.9 * V, 1.5 * V, 2.5 * V), VoxelMat.EmberAmber);
  }
  return m;
}

/**
 * The portal rim in the XY plane facing +Z, its opening `scale` of the full upright oval aperture
 * (ORDNANCE_DIMENSIONS.portalAperture): a slim elliptical band of metal segments round an amber
 * inner lip. End A is brass and gunmetal (amber-gold); end B is burnt terracotta and gunmetal
 * (copper). The aperture itself is drawn by the renderer as a window into the partner end.
 */
function portalRim(end: 'a' | 'b', scale: number): ImplicitVoxelModel {
  const m = new ImplicitVoxelModel();
  const { halfWidthM, halfHeightM } = ORDNANCE_DIMENSIONS.portalAperture;
  const a = (halfWidthM * scale) / V;
  const b = (halfHeightM * scale) / V;
  const band = Math.max(2, Math.round(6 * Math.sqrt(scale)));
  // Distance outward from the inner ellipse, in voxels, measured along the local radius.
  const outward = (x: number, y: number): number => {
    const u = x / V, w = y / V;
    const e = Math.hypot(u / a, w / b);
    return e < 1e-6 ? -Math.min(a, b) : (1 - 1 / e) * Math.hypot(u, w);
  };
  const body = end === 'a' ? (x: number, y: number, z: number) => BRASS_AT(x, y, z) : () => VoxelMat.BrickWarm;
  const segment = (x: number, y: number): number => ((Math.round(Math.atan2(y / b, x / a) / (Math.PI / 6)) % 12) + 12) % 12;
  const ox = (a + band + 1) * V, oy = (b + band + 1) * V;
  m.add(
    shapeFromPredicate([-ox, -oy, -1.5 * V], [ox, oy, 1.5 * V], (x, y) => {
      const d = outward(x, y);
      return d >= 0 && d <= band;
    }),
    (x, y, z) => {
      const d = outward(x, y);
      if (d < 1.2) return Math.round(z / V) === 1 ? VoxelMat.EmberAmber : VoxelMat.MetalGunmetal;
      if (d > band - 1) return end === 'a' ? VoxelMat.MetalBrass : VoxelMat.BrickWarm;
      return segment(x, y) % 2 === 0 ? VoxelMat.MetalGunmetal : body(x, y, z);
    },
  );
  return m;
}

// ----------------------------------------------------------------------------------------------- small ordnance

/** Hot-gold tracer slug: warm-white head, amber body, a broken tail. Flies along +Z. */
function carbineTracer(): ImplicitVoxelModel {
  const m = new ImplicitVoxelModel();
  const half = Math.floor(ORDNANCE_DIMENSIONS.carbineTracer.lengthM / V / 2); // 20
  for (let k = -half; k <= half; k++) {
    const fromHead = half - k;
    if (fromHead > 26 && (k & 1) === 1) continue;
    const material = fromHead < 6 ? VoxelMat.CybercabLightbarWarm : VoxelMat.EmberAmber;
    m.add(cells(0, 0, -1, 1, k, k), material);
    if (fromHead <= 26) m.add(cells(-1, 1, 0, 0, k, k), material);
  }
  return m;
}

/** A glowing chunk of cut metal thrown off where the Thermal Cutter bites. */
function moltenSlag(): ImplicitVoxelModel {
  return new ImplicitVoxelModel()
    .add(cells(-1, 0, -1, 0, -1, 0), VoxelMat.EmberAmber)
    .add(cells(0, 0, 0, 0, 0, 0), VoxelMat.CybercabLightbarWarm)
    .add(cells(1, 1, -1, -1, 0, 0), VoxelMat.BrickWarm);
}

/** A streak of molten metal thrown off the cut, flying along +Z: a warm-white head, an amber tail. */
function slagStreak(): ImplicitVoxelModel {
  return new ImplicitVoxelModel()
    .add(cells(0, 0, 0, 0, 0, 2), VoxelMat.CybercabLightbarWarm)
    .add(cells(0, 0, 0, 0, -6, -1), VoxelMat.EmberAmber);
}

/** The molten pool where the Thermal Cutter bites, facing +Z: a warm-white heart in an amber rim. */
function cutGlow(): ImplicitVoxelModel {
  return new ImplicitVoxelModel()
    .add(shapeFromPredicate([-8 * V, -8 * V, -0.5 * V], [8 * V, 8 * V, 0.5 * V], (x, y) => Math.hypot(x, y) <= 7.4 * V), (x, y) =>
      Math.hypot(x, y) <= 3.8 * V ? VoxelMat.CybercabLightbarWarm : VoxelMat.EmberAmber);
}

/** A two-voxel ember (mortar bounce sparks, muzzle sparks). */
function emberSpark(): ImplicitVoxelModel {
  return new ImplicitVoxelModel().add(cells(0, 0, 0, 0, 0, 0), VoxelMat.CybercabLightbarWarm).add(cells(0, 0, 0, 0, -1, -1), VoxelMat.EmberAmber);
}

/** One link of a Grav Sling grasp filament: a warm-white core sheathed in amber, along +Z. */
function graspFilament(): ImplicitVoxelModel {
  const half = Math.round(GRASP_FILAMENT_LINK_M / V / 2);
  return new ImplicitVoxelModel()
    .add(cells(0, 0, 0, 0, -half, half - 1), (_x, _y, z) => (Math.round(z / V) % 3 === 0 ? VoxelMat.CybercabLightbarWarm : VoxelMat.EmberAmber));
}

// ----------------------------------------------------------------------------------------------- entry point

const cache = new Map<OrdnanceAssetName, HeroVoxelAsset>();

/** Build (once) a piece of ordnance. Pivot: the ordnance centre, in local voxel units. */
export function buildOrdnanceAsset(name: OrdnanceAssetName): HeroVoxelAsset {
  let asset = cache.get(name);
  if (asset) return asset;
  const rim = name.startsWith('portal_rim_') ? PORTAL_RIM_STAGES[Number(name.slice(-1))] : 0;
  const model =
    name === 'rocket' || name === 'faultline_rocket' || name === 'deep_bore'
      ? rocket(name)
      : name === 'mortar_shell'
        ? mortarShell()
        : name === 'mortar_shell_lamp'
          ? mortarShellLamp()
          : name === 'breach_charge'
            ? breachCharge()
            : name === 'breach_charge_lamp'
              ? breachChargeLamp()
              : name === 'portal_disc'
                ? portalDisc()
                : rim > 0
                  ? portalRim(name[11] === 'b' ? 'b' : 'a', rim)
                  : name === 'carbine_tracer'
                    ? carbineTracer()
                    : name === 'molten_slag'
                      ? moltenSlag()
                      : name === 'slag_streak'
                        ? slagStreak()
                        : name === 'cut_glow'
                          ? cutGlow()
                          : name === 'ember_spark'
                            ? emberSpark()
                            : graspFilament();
  asset = place(name, model);
  cache.set(name, asset);
  return asset;
}
