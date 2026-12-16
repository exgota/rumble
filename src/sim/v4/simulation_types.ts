/**
 * Public types of the Rumble v4 simulation: per-tick player input, player runtime state,
 * render snapshot, drained events and telemetry.
 */
import type {
  ApexMovementState,
  DamageFeedbackEvent,
  HitmarkerKind,
  KoCause,
  LoadoutSlot,
  PlayerLoadout,
  Quat,
  V4C4EventKind,
  V4KillFeedEntry,
  V4KoEvent,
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
  /** Left mouse: use the active weapon. */
  fire: boolean;
  /** Right mouse: left-arm grapple. Never interrupts firing, reloading or C4. */
  grapple: boolean;
  /** G: tap to throw a sticky C4 charge, hold 0.35 s to detonate all armed charges. */
  breachCharge: boolean;
  /** R: reload; on the Portal Ring flip which end is placed next; on the Sling drop gently. */
  reload: boolean;
  /** M: reopen the loadout picker while down (any time in Solo Sandbox). */
  switchLoadout: boolean;
  /** Solo Sandbox: rebuild the city. */
  resetCity: boolean;
  /** Keys 1-2 select the active slot. */
  selectSlot: LoadoutSlot | null;
  /** Mouse wheel steps. Carrying a prop: positive pushes it away. Otherwise any step swaps slots. */
  wheelSteps: number;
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
  breachCharge: false,
  reload: false,
  switchLoadout: false,
  resetCity: false,
  selectSlot: null,
  wheelSteps: 0,
};

export const BUTTON_FIELDS = ['jump', 'crouch', 'sprint', 'fire', 'grapple', 'breachCharge', 'reload', 'switchLoadout', 'resetCity'] as const;
export type ButtonField = (typeof BUTTON_FIELDS)[number];

export interface PortalEnd {
  center: Vec3;
  normal: Vec3;
  /** In-plane axes of the elliptical opening: `right` across it, `up` along its tall axis. */
  right: Vec3;
  up: Vec3;
  halfWidth: number;
  halfHeight: number;
  /** Point just inside the mounting surface; the end closes when it is destroyed. */
  probe: Vec3;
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

/** What the Gravity Sling can lift. Live players are never liftable. */
export type SlingTarget = { type: 'canister'; canisterId: number } | { type: 'island'; islandId: number } | { type: 'cybercab'; cabId: number } | { type: 'dummy'; dummyIndex: number };

/** Lift time, throw speed and damage depend on the class of prop. */
export type PropClass = 'canister' | 'sign' | 'slab' | 'cybercab';

export interface SlingState {
  /** Null while ripping a paving block out of the street. */
  target: SlingTarget | null;
  pavingPoint: Vec3 | null;
  propClass: PropClass;
  liftTicks: number;
  liftTotalTicks: number;
}

export type ChargeMount =
  | { type: 'canister'; canisterId: number; local: Vec3 }
  | { type: 'shackle' }
  | { type: 'surface'; probe: Vec3 }
  | { type: 'island'; islandId: number; local: Vec3 }
  | { type: 'cybercab'; cabId: number; local: Vec3 }
  | { type: 'cable_car'; carIndex: number; local: Vec3 }
  | { type: 'dummy'; dummyIndex: number; local: Vec3 };

export interface C4Charge {
  id: number;
  owner: number;
  /** Inventory slot the charge occupies, -1 in Solo Sandbox. */
  slot: number;
  position: Vec3;
  velocity: Vec3;
  /** Null while in flight. */
  mount: ChargeMount | null;
  thrownTick: number;
  stuckTick: number;
  armed: boolean;
}

export interface C4SlotState {
  /** Deployed charge occupying this slot, or -1. */
  chargeId: number;
  rechargeTicks: number;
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
  /** Weapons clicked so far in the open two-pick picker. */
  pendingPicks: V4WeaponId[];
  pickerOpen: boolean;
  activeSlot: LoadoutSlot;
  drawTicks: number;
  /** A fresh left press is required after a swap. */
  triggerReady: boolean;
  cooldownTicks: Record<LoadoutSlot, number>;
  cooldownTotalTicks: Record<LoadoutSlot, number>;
  holstered: Map<V4WeaponId, { ammo?: { current: number; max: number }; cooldown: number; total: number; reload: number }>;
  ammo: Partial<Record<LoadoutSlot, { current: number; max: number }>>;
  reloadTicks: Record<LoadoutSlot, number>;
  /**
   * `lastCut` is the previous pulse's surface point and normal, so a sweep cuts a continuous kerf.
   * `idle` is set while the beam bites nothing (it has punched through into open air); the cutter
   * then heats at `idleHeatScale`. `rimBites` counts pulses spent widening a punched-through hole.
   */
  cutter: { heatSec: number; lockTicks: number; contactSec: number; lastCut: { point: Vec3; normal: Vec3 } | null; idle: boolean; rimBites: number };
  sling: SlingState | null;
  slingDistanceM: number;
  slingRecoverTicks: number;
  portals: [PortalEnd | null, PortalEnd | null];
  nextPortal: 0 | 1;
  portalExpireTick: number;
  /** The 1.15x portal boost has been used on this flight. */
  portalBoostSpent: boolean;
  winchAnchor: WinchAnchor | null;
  c4Slots: C4SlotState[];
  c4HoldTicks: number;
  /** This G hold already detonated, so releasing it throws nothing. */
  c4HoldSpent: boolean;
  /** A charge was already out when this G hold began, so holding it detonates. */
  c4DetonateIntent: boolean;
  lastDamager: number;
  lastDamagerTick: number;
  portalFlingCredit: number;
  portalFlingUntilTick: number;
  lastPortalTick: number;
  /** The view turn of the last portal crossing, applied while input still faces the old way. */
  portalYawCarry: { fromYaw: number; turn: number; untilTick: number } | null;
  pendingKo: { cause: KoCause; killer: number; impactSpeedMps: number } | null;
  held: Record<ButtonField, boolean>;
  lastInput: V4PlayerInput;
  damageEvents: DamageFeedbackEvent[];
  hitmarker: { kind: HitmarkerKind; tick: number } | null;
  comboTarget: number;
  comboTotal: number;
  comboTick: number;
  koEvent: V4KoEvent | null;
  /** Shots and hits this match, for the bot's in-match adaptation. */
  shotsFired: number;
  shotsHit: number;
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
  leftArmGrappleActive: boolean;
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
  canisters: (V4BodySnapshot & { open: boolean })[];
  crane: ReturnType<import('./environment_drops.ts').GantryCrane['pose']>;
  cybercabs: (V4BodySnapshot & { thermal: 'none' | 'venting' | 'burnt'; fuseTick: number; mode: 'driving' | 'wrecked'; braking: boolean; speed: number })[];
  cableCars: (V4BodySnapshot & { mode: 'running' | 'dwell' | 'derailed'; speed: number })[];
  dummies: { index: number; mode: 'standing' | 'ragdoll' | 'recovering'; parts: (V4BodySnapshot & { halfExtents: Vec3 })[] }[];
  projectiles: { id: number; kind: ProjectileKind; position: Vec3; velocity: Vec3 }[];
  portals: { owner: number; end: 0 | 1; center: Vec3; normal: Vec3; up: Vec3; halfWidth: number; halfHeight: number }[];
  winchCables: { id: number; a: Vec3; b: Vec3; tensionN: number }[];
  vortices: { id: number; center: Vec3; radius: number; stage: 'pull' | 'fling'; ageSec: number }[];
  charges: { id: number; owner: number; position: Vec3; stuck: boolean; armed: boolean }[];
  airstrikes: { id: number; owner: number; position: Vec3; secondsLeft: number }[];
  collapseWarnings: { id: number; position: Vec3; secondsLeft: number }[];
  craterCount: number;
  flythroughCamera: { position: Vec3; target: Vec3 } | null;
}

export type ProjectileKind = 'rocket' | 'mortar_shell' | 'deep_bore' | 'faultline_rocket';

export type CombatEvent =
  | { kind: 'weapon_fired'; player: number; weapon: V4WeaponId; origin: Vec3; direction: Vec3; tick: number }
  | { kind: 'hitscan'; player: number; weapon: V4WeaponId; from: Vec3; to: Vec3; hit: 'voxel' | 'ground' | 'player' | 'body' | 'charge' | 'none'; tick: number }
  | { kind: 'explosion'; position: Vec3; radius: number; blastRadius?: number; strength: number; owner: number; source: V4WeaponId | 'c4' | 'impact' | 'canister' | 'cybercab' | 'crane'; tick: number }
  | { kind: 'mortar_bounce'; projectileId: number; position: Vec3; tick: number }
  | { kind: 'portal_placed'; player: number; end: 0 | 1; center: Vec3; normal: Vec3; tick: number }
  /** A Portal Ring shot found no flat, solid surface for the whole opening and fizzled. */
  | { kind: 'portal_rejected'; player: number; end: 0 | 1; position: Vec3; normal: Vec3; tick: number }
  /** A shot, cut or blast struck a vehicle: `point` is on its body, `radius` the damaged span. */
  | { kind: 'vehicle_hit'; vehicle: 'cybercab' | 'cable_car'; id: number; point: Vec3; direction: Vec3; radius: number; cause: 'bullet' | 'cutter' | 'blast'; tick: number }
  | { kind: 'portal_closed'; player: number; end: 0 | 1; reason: 'mount_destroyed' | 'expired'; tick: number }
  | { kind: 'portal_traversal'; entity: 'player' | 'projectile' | 'body'; id: number; owner: number; speedIn: number; speedOut: number; tick: number }
  | { kind: 'sling_grab' | 'sling_throw' | 'sling_drop'; player: number; target: SlingTarget; tick: number }
  | { kind: 'paving_lifted'; player: number; position: Vec3; tick: number }
  | { kind: 'winch_attach' | 'winch_snap' | 'winch_rip'; player: number; position: Vec3; tick: number }
  | { kind: 'vortex_spawn' | 'vortex_fling'; player: number; position: Vec3; tick: number }
  | { kind: 'c4'; event: V4C4EventKind; chargeId: number; player: number; position: Vec3; tick: number }
  | { kind: 'airstrike_marked' | 'airstrike_impact'; player: number; position: Vec3; tick: number }
  | { kind: 'cutter_overheated'; player: number; tick: number }
  | { kind: 'damage'; victim: number; attacker: number; amount: number; cause: KoCause; hit: HitmarkerKind; shieldBroken: boolean; tick: number }
  | { kind: 'ko'; victim: number; killer: number; cause: KoCause; position: Vec3; impactSpeedMps: number; tick: number }
  | { kind: 'movement'; player: number; action: 'jump' | 'slide' | 'slide_hop' | 'wallrun' | 'wall_kick' | 'wall_jump' | 'mantle' | 'superglide' | 'lurch' | 'grapple_latch' | 'grapple_release' | 'land'; speed: number; tick: number }
  | { kind: 'phase_change'; phase: V4MatchPhase; previous: V4MatchPhase; tick: number }
  | { kind: 'match_end'; winnerTeam: number; scores: [number, number]; tick: number }
  | { kind: 'map_reset'; tick: number }
  /** A bot announces a decision (readable intent). Cosmetic: drained like the rest, never hashed. */
  | { kind: 'bot_bark'; player: number; bark: 'shield_down' | 'flanking' | 'reloading' | 'grabbing_canister' | 'lost_you' | 'breaching'; position: Vec3; tick: number };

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
