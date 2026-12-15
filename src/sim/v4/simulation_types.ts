/**
 * Public types of the Rumble v4 simulation: per-tick player input, player runtime state,
 * render snapshot, drained events and telemetry.
 */
import type {
  ApexMovementState,
  DamageFeedbackEvent,
  KoCause,
  LoadoutSlot,
  PlayerLoadout,
  Quat,
  V4KillFeedEntry,
  V4MatchMode,
  V4MatchPhase,
  V4WeaponId,
  Vec3,
} from '../../shared/v4_protocol.ts';
import type { ApexMover } from './apex_movement.ts';
import type { FractureEvent } from './fracture.ts';
import type { TrafficEvent } from './traffic_ragdoll.ts';

/** Held-button input for one player for one fixed tick. Edges are derived by the simulation. */
export interface V4PlayerInput {
  moveForward: number;
  moveRight: number;
  yaw: number;
  pitch: number;
  jump: boolean;
  crouch: boolean;
  sprint: boolean;
  /** Use the active slot (hold for automatic weapons, cutter beam, sling grab). */
  fire: boolean;
  /** Hold V: universal Pathfinder-style grapple. */
  grapple: boolean;
  /** F: quick melee with the equipped melee item. */
  quickMelee: boolean;
  /** Q: quick utility. */
  quickUtility: boolean;
  /** K: detonate planted C4 satchels. */
  detonate: boolean;
  /** M: open the quick loadout switch during KO cam / countdown (solo: any time). */
  switchLoadout: boolean;
  /** Keys 1-4 select the active slot. */
  selectSlot: LoadoutSlot | null;
}

export const NEUTRAL_INPUT: V4PlayerInput = {
  moveForward: 0,
  moveRight: 0,
  yaw: 0,
  pitch: 0,
  jump: false,
  crouch: false,
  sprint: false,
  fire: false,
  grapple: false,
  quickMelee: false,
  quickUtility: false,
  detonate: false,
  switchLoadout: false,
  selectSlot: null,
};

export const BUTTON_FIELDS = ['jump', 'crouch', 'sprint', 'fire', 'grapple', 'quickMelee', 'quickUtility', 'detonate', 'switchLoadout'] as const;
export type ButtonField = (typeof BUTTON_FIELDS)[number];

export interface PortalEnd {
  center: Vec3;
  normal: Vec3;
  radius: number;
  placedTick: number;
}

export type WinchAnchor =
  | { type: 'member'; memberId: number; point: Vec3 }
  | { type: 'island'; islandId: number; local: Vec3 }
  | { type: 'cybercab'; cabId: number; local: Vec3 }
  | { type: 'cable_car'; carIndex: number; local: Vec3 }
  | { type: 'dummy'; dummyIndex: number; local: Vec3 }
  | { type: 'player'; playerIndex: number }
  | { type: 'ground'; point: Vec3 };

export type SlingTarget =
  | { type: 'island'; islandId: number }
  | { type: 'cybercab'; cabId: number }
  | { type: 'cable_car'; carIndex: number }
  | { type: 'dummy'; dummyIndex: number }
  | { type: 'player'; playerIndex: number };

export interface PlantedCharge {
  id: number;
  owner: number;
  position: Vec3;
  /** Body the satchel is stuck to (moves with it), if any. */
  attachedIsland: number;
  attachedLocal: Vec3;
  plantedTick: number;
  detonateTick: number;
}

export interface V4PlayerRuntime {
  index: number;
  name: string;
  team: 0 | 1;
  isBot: boolean;
  mover: ApexMover;
  previousPosition: Vec3;
  hp: number;
  shield: number;
  maxHp: number;
  maxShield: number;
  lastDamagedTick: number;
  alive: boolean;
  respawnTicks: number;
  spawnProtectionTicks: number;
  loadout: PlayerLoadout;
  /** Slots chosen in the current picker pass. */
  pickedSlots: Set<LoadoutSlot>;
  pickerOpen: boolean;
  activeSlot: LoadoutSlot;
  slotSwitchTicks: number;
  cooldownTicks: Record<LoadoutSlot, number>;
  cooldownTotalTicks: Record<LoadoutSlot, number>;
  ammo: Partial<Record<LoadoutSlot, { current: number; max: number }>>;
  reloadTicks: Partial<Record<LoadoutSlot, number>>;
  idleFireTicks: number;
  consecutiveShots: number;
  orbitalCharge: number;
  portals: [PortalEnd | null, PortalEnd | null];
  nextPortal: 0 | 1;
  winchAnchor: WinchAnchor | null;
  sling: { target: SlingTarget; heldTicks: number } | null;
  lastDamager: number;
  lastDamagerTick: number;
  lastDamageCause: KoCause;
  portalFlingCredit: number;
  portalFlingUntilTick: number;
  lastPortalTick: number;
  pendingKo: { cause: KoCause; killer: number } | null;
  held: Record<ButtonField, boolean>;
  lastInput: V4PlayerInput;
  damageEvents: DamageFeedbackEvent[];
  comboTarget: number;
  comboTotal: number;
  comboTick: number;
  stats: { kos: number; deaths: number; damageDealt: number; voxelsDestroyed: number };
}

export interface V4PlayerSnapshot {
  index: number;
  name: string;
  team: 0 | 1;
  alive: boolean;
  position: Vec3;
  eye: Vec3;
  yaw: number;
  pitch: number;
  velocity: Vec3;
  movementState: ApexMovementState;
  crouched: boolean;
  hp: number;
  shield: number;
  activeSlot: LoadoutSlot;
  activeWeapon: V4WeaponId;
  loadout: PlayerLoadout;
  grappleAnchor: Vec3 | null;
}

export interface V4BodySnapshot {
  id: number;
  position: Vec3;
  rotation: Quat;
}

export interface V4RenderSnapshot {
  tick: number;
  alpha: number;
  timeSec: number;
  weatherPhase: number;
  mode: V4MatchMode;
  phase: V4MatchPhase;
  players: V4PlayerSnapshot[];
  islands: (V4BodySnapshot & { settled: boolean })[];
  cybercabs: (V4BodySnapshot & { mode: 'driving' | 'wrecked'; braking: boolean; speed: number })[];
  cableCars: (V4BodySnapshot & { mode: 'running' | 'dwell' | 'derailed'; speed: number })[];
  dummies: { index: number; mode: 'standing' | 'ragdoll' | 'recovering'; parts: (V4BodySnapshot & { halfExtents: Vec3 })[] }[];
  projectiles: { id: number; kind: ProjectileKind; position: Vec3; velocity: Vec3 }[];
  portals: { owner: number; end: 0 | 1; center: Vec3; normal: Vec3; radius: number }[];
  winchCables: { id: number; a: Vec3; b: Vec3; tensionN: number }[];
  vortices: { id: number; center: Vec3; radius: number; stage: 'pull' | 'fling'; ageSec: number }[];
  smokeVolumes: { id: number; center: Vec3; radius: number; ageSec: number; cellSizeM: number; gridDim: number; density: Float32Array }[];
  charges: { id: number; owner: number; position: Vec3 }[];
  beacons: { id: number; owner: number; position: Vec3; secondsLeft: number }[];
  craterCount: number;
  flythroughCamera: { position: Vec3; target: Vec3 } | null;
}

export type ProjectileKind = 'rocket' | 'mortar_shell';

export type CombatEvent =
  | { kind: 'weapon_fired'; player: number; weapon: V4WeaponId; origin: Vec3; direction: Vec3; tick: number }
  | { kind: 'hitscan'; player: number; weapon: V4WeaponId; from: Vec3; to: Vec3; hit: 'voxel' | 'ground' | 'player' | 'body' | 'none'; tick: number }
  | { kind: 'explosion'; position: Vec3; radius: number; strength: number; owner: number; source: V4WeaponId | 'impact'; tick: number }
  | { kind: 'portal_placed'; player: number; end: 0 | 1; center: Vec3; normal: Vec3; tick: number }
  | { kind: 'portal_traversal'; entity: 'player' | 'projectile' | 'body'; id: number; owner: number; speedIn: number; speedOut: number; tick: number }
  | { kind: 'sling_grab' | 'sling_throw'; player: number; target: SlingTarget; tick: number }
  | { kind: 'winch_attach' | 'winch_snap' | 'winch_rip'; player: number; position: Vec3; tick: number }
  | { kind: 'vortex_spawn' | 'vortex_fling'; player: number; position: Vec3; tick: number }
  | { kind: 'charge_planted' | 'charge_detonated'; player: number; position: Vec3; tick: number }
  | { kind: 'smoke_deployed'; player: number; position: Vec3; tick: number }
  | { kind: 'smoke_carved'; from: Vec3; to: Vec3; radius: number; tick: number }
  | { kind: 'orbital_beacon' | 'orbital_strike'; player: number; position: Vec3; tick: number }
  | { kind: 'melee_swing'; player: number; weapon: V4WeaponId; hit: boolean; tick: number }
  | { kind: 'damage'; victim: number; attacker: number; amount: number; cause: KoCause; shieldBroken: boolean; tick: number }
  | { kind: 'ko'; victim: number; killer: number; cause: KoCause; position: Vec3; tick: number }
  | { kind: 'movement'; player: number; action: 'jump' | 'slide' | 'slide_hop' | 'wallrun' | 'wall_kick' | 'wall_jump' | 'mantle' | 'superglide' | 'lurch' | 'grapple_latch' | 'grapple_release' | 'land'; speed: number; tick: number }
  | { kind: 'phase_change'; phase: V4MatchPhase; previous: V4MatchPhase; tick: number }
  | { kind: 'match_end'; winnerTeam: number; scores: [number, number]; tick: number }
  | { kind: 'map_reset'; tick: number };

export type V4SimEvent = FractureEvent | TrafficEvent | CombatEvent;

export interface V4Telemetry {
  seed: number;
  tick: number;
  nan_or_inf_events: number;
  camera_underworld_events: number;
  tunneling_events: number;
  unstuck_events: number;
  /** Times the debris solver guard capped an island's speed or one-tick speed gain. */
  debris_speed_guard_events: number;
  voxels_removed_total: number;
  islands_detached: number;
  islands_active: number;
  members_failed: number;
  cascade_events: number;
  craters: number;
  rail_segments_broken: number;
  cable_car_derailments: number;
  cybercabs_moving: number;
  cybercabs_wrecked: number;
  dummy_launches: number;
  dummy_recoveries: number;
  explosions: number;
  portal_traversals: number;
  kos_by_cause: Record<KoCause, number>;
  dropped_events: number;
  materialized_chunks: number;
  ground_tile_rebuilds: number;
}

export interface V4KillFeed {
  entries: V4KillFeedEntry[];
}
