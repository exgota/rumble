/**
 * The one table of ordnance sizes shared by the simulation's swept collision and the micro-voxel
 * ordnance sculpts (src/voxel/assets_ammo.ts). Each sculpt is built from these numbers on the
 * 1.5 cm lattice, and each collision radius is the half-extent of the sculpt's widest
 * cross-section, so what a player sees in flight is what touches walls, players and Cybercabs.
 * qa/verify_v5_weapons_ammo.mjs measures the rasterised sculpts against this table.
 *
 * Every length is in metres. Voxel counts in the comments are at 1.5 cm; widths are odd so each
 * sculpt is symmetric about a voxel-centre axis.
 */
export const ORDNANCE_VOXEL_SIZE_M = 0.015;

export const ORDNANCE_DIMENSIONS = {
  /** Brass nose, gunmetal body, chevron band, four tail fins. */
  rocket: {
    lengthM: 0.54, // 36 voxels
    bodyDiameterM: 0.105, // 7 voxels
    finSpanM: 0.165, // 11 voxels, fin tip to fin tip
    /** Half the fin span: the swept sphere touches whatever the fins would. */
    collisionRadiusM: 0.0825,
  },
  /** Banded terracotta-and-brass canister with an amber fuse lamp. */
  mortarShell: {
    lengthM: 0.195, // 13 voxels
    diameterM: 0.135, // 9 voxels
    collisionRadiusM: 0.0675,
  },
  /**
   * Sticky C4 brick. Its centre rests `surfaceStandoffM` off the surface it stuck to, half its
   * thickness, so it sits flush. The shoot-to-defuse sphere is centred on it and encloses every
   * corner of the brick and its detonator cap.
   */
  breachCharge: {
    widthM: 0.375, // 25 voxels
    thicknessM: 0.135, // 9 voxels
    depthM: 0.285, // 19 voxels
    surfaceStandoffM: 0.0675,
    hitRadiusM: 0.25,
  },
  /**
   * The see-through opening of a placed portal: an upright ellipse 1.3 m wide and 2.2 m tall, a
   * door a player walks through. The oval rim sculpt is drawn just outside it.
   */
  portalAperture: {
    halfWidthM: 0.65,
    halfHeightM: 1.1,
  },
  /** The spinning ring a Portal Ring shot throws before it opens into the oval rim. */
  portalDisc: {
    diameterM: 0.285, // 19 voxels
    thicknessM: 0.045, // 3 voxels
    /** Visual flight speed of the disc (the portal itself is placed by a ray). */
    speedMps: 70,
  },
  /** Kinetic Carbine tracer slug (visual only: the carbine is hitscan). */
  carbineTracer: {
    lengthM: 0.615, // 41 voxels
    widthM: 0.045, // 3 voxels
    speedMps: 320,
  },
} as const;

/** Swept-sphere radius of each simulated projectile kind. */
export const PROJECTILE_COLLISION_RADIUS_M = {
  rocket: ORDNANCE_DIMENSIONS.rocket.collisionRadiusM,
  faultline_rocket: ORDNANCE_DIMENSIONS.rocket.collisionRadiusM,
  deep_bore: ORDNANCE_DIMENSIONS.rocket.collisionRadiusM,
  mortar_shell: ORDNANCE_DIMENSIONS.mortarShell.collisionRadiusM,
} as const;
