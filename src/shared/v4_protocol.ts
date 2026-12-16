/**
 * Rumble v4 Shared Contract
 * Pure types & constants shared across:
 *   - Worktree 1 (src/voxel/, src/render/v4/): True ~20 cm 3D micro-voxels + WebGPU/WebGL2 voxel raytracing GI
 *   - Worktree 2 (src/sim/): Multi-block SF hill sim, voxel carving, Apex movement, Cybercab traffic, physics-first KOs
 *   - Worktree 3 (src/ui/, src/net/): Live fly-through start overlay, two-pick loadout, Apex kinetic visor HUD
 */

export const VOXEL_SIZE_M = 0.20; // 5 micro-voxels per meter (Teardown / VisDev 1-2 scale)
export const VOXEL_CHUNK_DIM = 16; // 16x16x16 = 4,096 voxels per sparse chunk (3.2 m cube)
export const VOXEL_CHUNK_SIZE_M = VOXEL_SIZE_M * VOXEL_CHUNK_DIM;

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

export const enum VoxelMat {
  Air = 0,
  Asphalt = 1,
  WetAsphalt = 2,
  Sidewalk = 3,
  SteelRail = 4,
  LaneYellow = 5,
  BrickRed = 6,
  BrickWarm = 7,
  PlasterMint = 8,
  PlasterTerracotta = 9,
  PlasterOchre = 10,
  PlasterCream = 11,
  PlasterSlate = 12,
  PlasterCoral = 13,
  WoodTrim = 14,
  WoodStud = 15,
  WoodPlank = 16,
  GlassDark = 17,
  GlassWarmLit = 18,
  RoofSlate = 19,
  TransamericaStone = 20,
  TransamericaGlass = 21,
  CableCarVermilion = 22,
  CableCarCream = 23,
  CybercabGold = 24,
  CybercabGlass = 25,
  CybercabLightbarWarm = 26,
  FoliageOlive = 27,
  FoliageDeep = 28,
  DummyYellow = 29,
  DummyBlack = 30,
  MetalGunmetal = 31,
  MetalBrass = 32,
  EmberAmber = 33,
  WaterBay = 34,
  SmokePuff = 42, // local debris only
}

export interface VoxelMaterialSpec {
  id: VoxelMat;
  name: string;
  rgb: [number, number, number]; // linear-ish sRGB 0..255
  roughness: number; // 0..1
  metalness: number; // 0..1
  emissive: number; // 0..4 (warm only, ZERO cool/neon blue)
  strength: number; // 0.1..5.0 structural resistance to blast carving
  density: number; // kg/m^3
}

/** Shared California St multi-block SF elevation profile (meters) */
export const SF_WORLD_BOUNDS = {
  minX: -96,
  maxX: 96,
  minY: -4,
  maxY: 96,
  minZ: -112,
  maxZ: 80,
} as const;

export interface VoxelCarveSphereOp {
  kind: 'sphere';
  center: Vec3;
  radiusM: number;
  strength: number;
  seed: number;
  exposeStuds?: boolean;
  scorchRadiusM?: number;
}

export interface VoxelCarveBeamOp {
  kind: 'beam';
  start: Vec3;
  end: Vec3;
  radiusM: number;
  strength: number;
}

export type VoxelCarveOp = VoxelCarveSphereOp | VoxelCarveBeamOp;

export interface DynamicVoxelIslandDesc {
  islandId: number;
  voxelSizeM: number;
  dims: [number, number, number]; // local grid dimensions
  /** Packed VoxelMat bytes (length = dims[0] * dims[1] * dims[2]) */
  voxels: Uint8Array;
  position: Vec3;
  rotation: Quat;
  massKg: number;
  /** Optional semantic tag for hero oriented voxel volumes */
  kind?: 'debris' | 'cybercab' | 'cable_car' | 'dummy_part' | 'safe' | 'building_slab';
}

export interface VoxelCarveResult {
  voxelsRemoved: number;
  dirtyChunkKeys: string[];
  detachedIslands: DynamicVoxelIslandDesc[];
  railBroken: boolean;
  exposedStudCount: number;
}

/** Loadout: pick any two different weapons. Right-click grapple and G C4 charges are universal. */
export type LoadoutSlot = 'primary' | 'secondary';

/** The six full weapons available in every mode. */
export type PvpWeaponId =
  | 'rocket_launcher'
  | 'kinetic_carbine'
  | 'thermal_cutter'
  | 'frag_mortar'
  | 'gravity_sling'
  | 'portal_projector';

/** Demolition toys unlocked only in the Solo Sandbox. */
export type ToyboxWeaponId = 'deep_bore' | 'faultline' | 'winch' | 'vortex_core' | 'airstrike';

export type V4WeaponId = PvpWeaponId | ToyboxWeaponId;

export interface PlayerLoadout {
  primary: V4WeaponId;
  secondary: V4WeaponId;
}

export const PVP_WEAPON_IDS: readonly PvpWeaponId[] = [
  'rocket_launcher',
  'kinetic_carbine',
  'thermal_cutter',
  'frag_mortar',
  'gravity_sling',
  'portal_projector',
];

export const TOYBOX_WEAPON_IDS: readonly ToyboxWeaponId[] = ['deep_bore', 'faultline', 'winch', 'vortex_core', 'airstrike'];

export const DEFAULT_LOADOUT: PlayerLoadout = {
  primary: 'rocket_launcher',
  secondary: 'kinetic_carbine',
};

export interface WeaponCatalogEntry {
  id: V4WeaponId;
  /** False for Solo Sandbox toys. */
  pvp: boolean;
  name: string;
  shortName: string;
  blurb: string;
  /** Seconds between shots (beam weapons: between damage ticks). */
  cooldownSec: number;
  clipSize?: number;
  /** VisDev 3 grounded industrial accent token (NO neon blue) */
  accentHex: string;
}

export const WEAPON_CATALOG: readonly WeaponCatalogEntry[] = [
  {
    id: 'rocket_launcher',
    pvp: true,
    name: 'M7 Demolition Launcher',
    shortName: 'LAUNCHER',
    blurb: 'Fast straight rockets. Catch them mid-air for an instant KO; rocket-jump on your own blast.',
    cooldownSec: 0.8,
    clipSize: 3,
    accentHex: '#d97724',
  },
  {
    id: 'kinetic_carbine',
    pvp: true,
    name: 'K-18 Breacher Carbine',
    shortName: 'CARBINE',
    blurb: 'Zero-spread hip fire. Breaking a shield shoves the target.',
    cooldownSec: 0.1,
    clipSize: 20,
    accentHex: '#c8a15a',
  },
  {
    id: 'thermal_cutter',
    pvp: true,
    name: 'Thermal Structural Cutter',
    shortName: 'CUTTER',
    blurb: 'Slices load-bearing frames. Watch the heat bar.',
    cooldownSec: 0.08,
    accentHex: '#e09132',
  },
  {
    id: 'frag_mortar',
    pvp: true,
    name: 'Lobbed Crater Mortar',
    shortName: 'MORTAR',
    blurb: 'One bounce, one clank, then a crater. A direct hit is a KO.',
    cooldownSec: 0.95,
    clipSize: 2,
    accentHex: '#c4512c',
  },
  {
    id: 'gravity_sling',
    pvp: true,
    name: 'Gravity Sling',
    shortName: 'SLING',
    blurb: 'Lifts rubble, slabs and Cybercabs and throws them down the hill.',
    cooldownSec: 0.45,
    accentHex: '#c97a34',
  },
  {
    id: 'portal_projector',
    pvp: true,
    name: 'Amber Portal Ring',
    shortName: 'PORTALS',
    blurb: 'A 3 m entry and exit; flights leave 1.15x faster.',
    cooldownSec: 0.3,
    accentHex: '#e59a3a',
  },
  {
    id: 'deep_bore',
    pvp: false,
    name: 'Deep Bore',
    shortName: 'BORE',
    blurb: 'Drills three metres into a building, then detonates inside.',
    cooldownSec: 0.9,
    accentHex: '#b8532e',
  },
  {
    id: 'faultline',
    pvp: false,
    name: 'Faultline',
    shortName: 'FAULT',
    blurb: 'Three blasts spread across a facade.',
    cooldownSec: 1.1,
    accentHex: '#d4a656',
  },
  {
    id: 'winch',
    pvp: false,
    name: 'Structural Winch',
    shortName: 'WINCH',
    blurb: 'Click two points and the cable pulls them together.',
    cooldownSec: 0.4,
    accentHex: '#b88b4a',
  },
  {
    id: 'vortex_core',
    pvp: false,
    name: 'Debris Vortex',
    shortName: 'VORTEX',
    blurb: 'Gathers loose rubble and vehicles, then flings them out.',
    cooldownSec: 3.5,
    accentHex: '#d66f28',
  },
  {
    id: 'airstrike',
    pvp: false,
    name: 'Overhead Strike',
    shortName: 'STRIKE',
    blurb: 'Marks a point; a heavy rod drops on it a moment later.',
    cooldownSec: 2.5,
    accentHex: '#e68422',
  },
] as const;

export type V4MatchMode = 'solo' | '1v1' | '2v2';

export type V4MatchPhase =
  | 'flythrough_start' // Live 3D California St fly-through behind Apex start overlay
  | 'loadout_pick' // Pick any 2 of 6 weapons over the live spawn view
  | 'countdown' // 3s shared start countdown (can look & swap)
  | 'live' // Active combat / sandbox
  | 'ko_cam' // Brief KO cam + optional [M] switch loadout
  | 'match_end'; // Winner stats + 1-click Rematch 0/2 / Leave

export type ApexMovementState =
  | 'grounded'
  | 'sprinting'
  | 'sliding'
  | 'wallrun_left'
  | 'wallrun_right'
  | 'grappling'
  | 'airborne'
  | 'ragdoll';

/**
 * Why a player was knocked out. Physics causes (wall slam, crush, cable car, bay) and airshots go
 * through any shield; ELIMINATION is ordinary health reaching zero.
 */
export type KoCause = 'AIRSHOT' | 'WALL_SLAM' | 'FACADE_CRUSH' | 'CYBERCAB_CRUSH' | 'CABLE_CAR' | 'BAY_DUNK' | 'ELIMINATION';

export type HitmarkerKind = 'body' | 'head' | 'shield_break' | 'airshot' | 'ko';

/** A damage number to lift off the target (also used for incoming-damage arcs on the victim). */
export interface DamageFeedbackEvent {
  id: number;
  amount: number;
  cumulative: number;
  kind: 'hit' | 'structural' | 'shield_break' | 'ko';
  /** True for head hits. */
  critical: boolean;
  /** Screen-space or world target anchor */
  worldPos?: Vec3;
  /** Incoming angle in radians relative to player forward (for red directional arcs) */
  incomingAngleRad?: number;
  tick: number;
  timestampMs: number;
}

/** The KO this player should currently be shown (their own death, or their latest KO). */
export interface V4KoEvent {
  id: number;
  tick: number;
  cause: KoCause;
  killerIndex: number;
  victimIndex: number;
  killer: string;
  victim: string;
  /** Impact speed for wall slams and crushes (m/s), else 0. */
  impactSpeedMps: number;
}

export interface V4KillFeedEntry {
  id: number;
  killer: string;
  victim: string;
  cause: KoCause;
  timestampMs: number;
}

/** A detached facade or slab is creaking and will drop when `secondsLeft` reaches zero. */
export interface V4CollapseWarning {
  id: number;
  position: Vec3;
  secondsLeft: number;
}

export type V4C4EventKind = 'thrown' | 'stuck' | 'armed' | 'detonated' | 'defused' | 'recharged';

export interface V4C4Event {
  id: number;
  kind: V4C4EventKind;
  chargeId: number;
  owner: number;
  position: Vec3;
  tick: number;
}

export interface V4KineticVisorSignals {
  /** Spring-lagged horizontal & vertical pixel offset from fast camera whips */
  lagX: number;
  lagY: number;
  /** Vertical recoil / landing micro-jolt in px */
  joltY: number;
  /** Subtle roll tilt in degrees from strafing / wall-running / sliding */
  rollDeg: number;
  /** Dynamic FOV boost in degrees (e.g. 0..8 deg on slide-hop / grapple) */
  fovBoostDeg: number;
  /** Normalized speed 0..1 (for subtle visor speed lines / telemetry) */
  speedNorm: number;
  movementState: ApexMovementState;
}

export interface V4HudState {
  mode: V4MatchMode;
  phase: V4MatchPhase;
  phaseTimeLeftSec: number;
  matchClockSec: number;
  /** Continuous weather cycle phase: 0 = Control (crisp Pacific afternoon), 1 = Preset A (Golden-Hour Teardown) */
  weatherPhase: number;
  hp: number;
  maxHp: number;
  shield: number;
  maxShield: number;
  speedMps: number;
  loadout: PlayerLoadout;
  activeSlot: LoadoutSlot;
  activeWeapon: V4WeaponId;
  slotCooldownFrac: Record<LoadoutSlot, number>; // 0 = ready, 1 = full cooldown or reload
  slotAmmo: Partial<Record<LoadoutSlot, { current: number; max: number }>>;
  /** Thermal Cutter heat, 0 = cold, 1 = overheated. */
  cutterHeatFrac: number;
  cutterOverheated: boolean;
  /** Gravity Sling hold distance, lift progress and whether something is held. */
  slingHoldDistanceM: number;
  slingLiftFrac: number;
  slingHolding: boolean;
  /** Which portal end the next click places (0 entry, 1 exit). */
  portalNextEnd: 0 | 1;
  /** Left-arm grapple (right mouse). Always ready: misses cost nothing and there is no cooldown. */
  leftArmGrappleActive: boolean;
  grappleAnchor: Vec3 | null;
  /** C4 charges ready to throw (unlimited in Solo Sandbox). */
  c4ChargesAvailable: number;
  /** Seconds until each of the two charges returns; 0 when ready or still deployed. */
  c4Cooldowns: number[];
  /** Positions of this player's armed, deployed charges. */
  c4ArmedPositions: Vec3[];
  /** Radial ring fill while G is held, 0..1; the charges detonate at 1. */
  c4DetonateHoldProgress: number;
  c4Events: V4C4Event[];
  damageNumbers: DamageFeedbackEvent[];
  /** Strongest hit landed in the last few ticks, or null. */
  hitmarkerKind: HitmarkerKind | null;
  koEvent: V4KoEvent | null;
  collapseWarning06s: V4CollapseWarning[];
  canQuickSwapLoadout: boolean; // true during respawn/countdown for [M] Switch Loadout
  scoreSelf: number;
  scoreEnemy: number;
  koTarget: number; // 5 for 1v1, 8 for 2v2
  rematchReadyCount: number;
  rematchTotalCount: number;
  winnerLabel: string | null;
  stats: {
    kos: number;
    deaths: number;
    damageDealt: number;
    voxelsDestroyed: number;
  };
  fps: number;
  frameMs: number;
  backend: 'webgpu' | 'webgl2';
  killFeed: V4KillFeedEntry[];
  visor: V4KineticVisorSignals;
}
