/**
 * Rumble v4 Shared Contract
 * Pure types & constants shared across:
 *   - Worktree 1 (src/voxel/, src/render/v4/): True ~20 cm 3D micro-voxels + WebGPU/WebGL2 voxel raytracing GI
 *   - Worktree 2 (src/sim/): Multi-block SF hill sim, voxel carving, Apex movement, Cybercab traffic, physics-first KOs
 *   - Worktree 3 (src/ui/, src/net/): Live fly-through start overlay, RIVALS 2s 4-slot picker, Apex kinetic visor HUD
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

/** RIVALS 4-slot loadout system (all items unlocked, zero login) */
export type LoadoutSlot = 'primary' | 'secondary' | 'melee' | 'utility';

export type PrimaryWeaponId =
  | 'rocket_launcher'
  | 'thermal_cutter'
  | 'kinetic_rifle'
  | 'frag_mortar';

export type SecondaryWeaponId =
  | 'gravity_sling'
  | 'portal_projector'
  | 'structural_winch';

export type MeleeWeaponId = 'demo_sledge' | 'grapple_blade';

export type UtilityWeaponId =
  | 'vortex_core'
  | 'demo_charges'
  | 'smoke_canister'
  | 'orbital_beacon';

export type V4WeaponId =
  | PrimaryWeaponId
  | SecondaryWeaponId
  | MeleeWeaponId
  | UtilityWeaponId;

export interface PlayerLoadout {
  primary: PrimaryWeaponId;
  secondary: SecondaryWeaponId;
  melee: MeleeWeaponId;
  utility: UtilityWeaponId;
}

export const DEFAULT_LOADOUT: PlayerLoadout = {
  primary: 'rocket_launcher',
  secondary: 'portal_projector',
  melee: 'demo_sledge',
  utility: 'vortex_core',
};

export interface WeaponCatalogEntry {
  id: V4WeaponId;
  slot: LoadoutSlot;
  name: string;
  shortName: string;
  blurb: string;
  cooldownSec: number;
  clipSize?: number;
  /** VisDev 3 grounded industrial accent token (NO neon blue) */
  accentHex: string;
}

export const WEAPON_CATALOG: readonly WeaponCatalogEntry[] = [
  // Primary
  {
    id: 'rocket_launcher',
    slot: 'primary',
    name: 'M7 Demolition Launcher',
    shortName: 'LAUNCHER',
    blurb: 'Carves jagged craters through Victorians and launches players.',
    cooldownSec: 0.72,
    clipSize: 4,
    accentHex: '#d97724',
  },
  {
    id: 'thermal_cutter',
    slot: 'primary',
    name: 'Thermal Structural Cutter',
    shortName: 'CUTTER',
    blurb: 'Slices load-bearing columns and bay frames cleanly.',
    cooldownSec: 0.14,
    accentHex: '#e09132',
  },
  {
    id: 'kinetic_rifle',
    slot: 'primary',
    name: 'K-18 Breacher Carbine',
    shortName: 'CARBINE',
    blurb: 'Fast mid-air Apex duel rifle that chips voxels and shields.',
    cooldownSec: 0.11,
    clipSize: 24,
    accentHex: '#c8a15a',
  },
  {
    id: 'frag_mortar',
    slot: 'primary',
    name: 'Lobbed Crater Mortar',
    shortName: 'MORTAR',
    blurb: 'Arcs heavy shells over rooftops to cave streets and derail cars.',
    cooldownSec: 1.05,
    clipSize: 2,
    accentHex: '#c4512c',
  },
  // Secondary
  {
    id: 'portal_projector',
    slot: 'secondary',
    name: 'Amber Portal Ring',
    shortName: 'PORTALS',
    blurb: 'Links two surfaces; rockets, cars, and players exit at 1.15x speed.',
    cooldownSec: 0.35,
    accentHex: '#e59a3a',
  },
  {
    id: 'gravity_sling',
    slot: 'secondary',
    name: 'Gravity Sling',
    shortName: 'SLING',
    blurb: 'Snatches Cybercabs and rubble slabs and hurls them downhill.',
    cooldownSec: 0.45,
    accentHex: '#c97a34',
  },
  {
    id: 'structural_winch',
    slot: 'secondary',
    name: 'Structural Winch',
    shortName: 'WINCH',
    blurb: 'Tethers two structures or vehicles together under high tension.',
    cooldownSec: 0.4,
    accentHex: '#b88b4a',
  },
  // Melee
  {
    id: 'demo_sledge',
    slot: 'melee',
    name: 'Breach Sledge',
    shortName: 'SLEDGE',
    blurb: 'Smashes through plaster walls and knocks foes off ledges.',
    cooldownSec: 0.55,
    accentHex: '#b8532e',
  },
  {
    id: 'grapple_blade',
    slot: 'melee',
    name: 'Kinetic Pry-Blade',
    shortName: 'BLADE',
    blurb: 'Fast melee lunge that boosts wall-bounce and grapple momentum.',
    cooldownSec: 0.35,
    accentHex: '#d4a656',
  },
  // Utility
  {
    id: 'vortex_core',
    slot: 'utility',
    name: 'Debris Vortex',
    shortName: 'VORTEX',
    blurb: 'Swirls loose voxel rubble and vehicles, then slings them out.',
    cooldownSec: 3.5,
    accentHex: '#d66f28',
  },
  {
    id: 'demo_charges',
    slot: 'utility',
    name: 'Remote C4 Satchels',
    shortName: 'CHARGES',
    blurb: 'Plant on piers and press K to drop an entire block at once.',
    cooldownSec: 1.2,
    accentHex: '#c94a2b',
  },
  {
    id: 'smoke_canister',
    slot: 'utility',
    name: 'Volumetric Smoke',
    shortName: 'SMOKE',
    blurb: 'Dense sunlit smoke cloud carvable by rockets and gunfire.',
    cooldownSec: 4.0,
    accentHex: '#a89f91',
  },
  {
    id: 'orbital_beacon',
    slot: 'utility',
    name: 'Charged Orbital Rod',
    shortName: 'ORBITAL',
    blurb: 'Earned kinetic finisher that splits towers into the bay.',
    cooldownSec: 18.0,
    accentHex: '#e68422',
  },
] as const;

export type V4MatchMode = 'solo' | '1v1' | '2v2';

export type V4MatchPhase =
  | 'flythrough_start' // Live 3D California St fly-through behind Apex start overlay
  | 'loadout_pick' // 2-second RIVALS 4-slot picker over live spawn view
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

export type KoCause =
  | 'rocket'
  | 'debris_crush'
  | 'vehicle_crush'
  | 'wall_slam'
  | 'bay_ringout'
  | 'portal_fling'
  | 'carbine'
  | 'melee'
  | 'orbital';

export interface DamageFeedbackEvent {
  id: number;
  amount: number;
  cumulative: number;
  kind: 'hit' | 'structural' | 'shield_break' | 'ko';
  /** Screen-space or world target anchor */
  worldPos?: Vec3;
  /** Incoming angle in radians relative to player forward (for red directional arcs) */
  incomingAngleRad?: number;
  timestampMs: number;
}

export interface V4KillFeedEntry {
  id: number;
  killer: string;
  victim: string;
  cause: KoCause;
  timestampMs: number;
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
  slotCooldownFrac: Record<LoadoutSlot, number>; // 0 = ready, 1 = full cooldown
  slotAmmo: Partial<Record<LoadoutSlot, { current: number; max: number }>>;
  grappleReadyFrac: number; // 0 = ready, 1 = cooling
  grappleActive: boolean;
  orbitalChargeFrac: number; // 0..1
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
  damageEvents: DamageFeedbackEvent[];
  killFeed: V4KillFeedEntry[];
  visor: V4KineticVisorSignals;
}
