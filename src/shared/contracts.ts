/**
 * Shared typed contracts between Rumble's parallel modules:
 *  - src/sim/    : Deterministic Rapier3D WASM physics, support-graph destruction, toys, active ragdolls
 *  - src/render/ : High-FPS (120/144/240Hz) BatchedMesh PBR city renderer + interactive smoke-carving VFX
 *  - src/audio/  : Procedural WebAudio DSP collapse/impact/doppler engine with polyphony caps & limiter
 *  - src/net/    : Cloudflare Workers Paid ($5) Durable Objects authoritative PvP client + prediction
 *  - src/ui/     : Crisp minimal HUD, tool wheel, stunt selector, FPS/telemetry overlay
 *  - qa/         : Playwright Collapse Bench runner + deterministic replay + MP4/WAV capture
 */

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number]; // x, y, z, w

export type ToolId =
  | 'rocket'
  | 'cutter'
  | 'winch'
  | 'vortex'
  | 'sling'
  | 'strike'
  | 'portal';

export type MaterialKind =
  | 'concrete'
  | 'rebar_concrete'
  | 'brick'
  | 'glass'
  | 'steel'
  | 'asphalt'
  | 'signage'
  | 'gold_safe'
  | 'vehicle_taxi'
  | 'vehicle_truck'
  | 'train_engine'
  | 'train_gold'
  | 'hazard_barrel'
  | 'hazard_transformer'
  | 'ragdoll_limb'
  | 'ragdoll_torso'
  | 'ragdoll_head'
  | 'victorian_cream'
  | 'victorian_terracotta'
  | 'victorian_sage'
  | 'victorian_ochre'
  | 'pyramid_ivory'
  | 'cable_car_red'
  | 'robotaxi_white'
  | 'bay_water'
  | 'voxel_foliage'
  | 'voxel_bark'
  | 'rail_steel';

export type BodyKind =
  | 'static_ground'
  | 'building_chunk'
  | 'safe'
  | 'vehicle'
  | 'train_car'
  | 'hazard'
  | 'ragdoll_part'
  | 'projectile';

export interface BodyDescriptor {
  id: number;
  kind: BodyKind;
  material: MaterialKind;
  halfExtents: Vec3; // box half-size in meters
  mass: number;
  buildingId?: number;
  floorIndex?: number;
  isSupportColumn?: boolean;
  label?: string; // e.g. "MERIDIAN", "RELAY FM", "NORTH PIER"
  colorHex?: number;
}

export interface BodyTransform {
  id: number;
  pos: Vec3;
  rot: Quat;
  linVel: Vec3;
  sleeping: boolean;
  detached: boolean;
  stressRatio: number; // 0..1 visual crack / glow intensity
}

export interface WinchBeamState {
  id: number;
  anchorA: Vec3;
  anchorB: Vec3;
  tension: number; // 0..1+
  snapped: boolean;
}

export interface VortexFieldState {
  active: boolean;
  origin: Vec3;
  radius: number;
  charge: number; // 0..1
}

export interface PortalEndpointState {
  active: boolean;
  pos: Vec3;
  normal: Vec3;
  radius: number;
}

export interface PortalPairState {
  a: PortalEndpointState;
  b: PortalEndpointState;
  lastTeleportTick: number;
}

export interface GrappleBeamState {
  active: boolean;
  origin: Vec3;
  target: Vec3;
  tension: number; // 0..1
}

export interface SmokeCarveEvent {
  kind: 'projectile_trail' | 'explosion' | 'cutter_beam' | 'shockwave' | 'vortex_burst';
  start: Vec3;
  end: Vec3;
  radius: number;
  intensity: number; // 0..2
  timestampMs: number;
}

export interface AudioEvent {
  kind:
    | 'rocket_launch'
    | 'explosion_big'
    | 'explosion_hazard'
    | 'concrete_snap'
    | 'concrete_impact'
    | 'glass_shatter'
    | 'metal_groan'
    | 'winch_attach'
    | 'winch_tension'
    | 'winch_snap'
    | 'vortex_hum'
    | 'vortex_fling'
    | 'ragdoll_impact'
    | 'train_horn'
    | 'orbital_strike'
    | 'hitstop_thump'
    | 'cable_bell'
    | 'portal_open'
    | 'portal_warp'
    | 'grapple_fire';
  position: Vec3;
  intensity: number; // 0..1+
  velocity?: number;
  mass?: number;
}

export interface ToolHudState {
  id: ToolId;
  label: string;
  hotkey: string;
  cooldownRemainingSec: number;
  cooldownTotalSec: number;
  ammoLabel?: string;
}

export interface ObjectiveState {
  mode: 'sandbox' | 'meridian_heist' | 'money_train' | 'pvp_room' | 'explore' | 'deathmatch_1v1' | 'deathmatch_2v2';
  title: string;
  subtitle: string;
  score: number;
  comboMultiplier: number;
  destructionPct: number;
  safeExtracted: boolean;
  trainDerailed: boolean;
  ragdollsLaunched: number;
}

export interface PlayerInputState {
  forward: number; // -1..1
  right: number; // -1..1
  yaw: number;
  pitch: number;
  jump: boolean;
  sprint: boolean;
  primaryDown: boolean;
  primaryJustPressed: boolean;
  secondaryDown: boolean;
  secondaryJustPressed: boolean;
  grappleDown?: boolean; // Hold V to grapple
  selectedTool: ToolId;
  triggerDemolition: boolean; // K
  triggerTrain: boolean; // U
  triggerReset: boolean; // R
}

export interface RenderSnapshot {
  tick: number;
  simTimeSec: number;
  alpha: number; // 0..1 render interpolation factor between prev and curr physics tick
  cameraPos: Vec3;
  cameraYaw: number;
  cameraPitch: number;
  cameraKick: Vec3; // transient impulse shake
  hitstopRemainingSec: number;
  slowMoScale: number; // 1.0 normal, e.g. 0.35 on big impact
  activeTool: ToolId;
  tools: ToolHudState[];
  objective: ObjectiveState;
  bodies: BodyTransform[];
  winches: WinchBeamState[];
  vortex: VortexFieldState;
  portals?: PortalPairState;
  grapple?: GrappleBeamState;
  smokeCarves: SmokeCarveEvent[];
  audioEvents: AudioEvent[];
}

export interface BenchTelemetryReport {
  seed: number;
  renderer_backend: string;
  duration_sec: number;
  frame_times_ms: number[];
  avg_fps: number;
  peak_draw_calls: number;
  peak_active_rigid_bodies: number;
  chunks_detached: number;
  sleeping_ratio_at_8s: number;
  tunneling_events: number;
  nan_or_inf_events: number;
  camera_underworld_events: number;
  console_errors: number;
  page_errors: number;
  reset_heap_growth_mb: number;
  determinism_hash_match: boolean;
  ragdoll_knockbacks_observed: number;
  heist_or_setpiece_triggers: number;
}

/**
 * Authoritative PvP network messages for Cloudflare Workers Paid ($5) Durable Objects.
 * Only gameplay-critical state syncs over WebSockets; cosmetic rubble stays 100% client-side.
 */
export type MatchMode = 'deathmatch_1v1' | 'deathmatch_2v2' | 'open_chaos';

export interface MatchmakeResponse {
  roomId: string;
  mode: MatchMode;
  team: 0 | 1;
  maxPlayers: number;
  wsPath: string;
}

export type ClientNetMessage =
  | { type: 'join'; roomId: string; playerName: string; mode?: MatchMode; team?: 0 | 1 }
  | { type: 'input'; seq: number; tick: number; pos: Vec3; yaw: number; pitch: number; tool: ToolId; fire?: { origin: Vec3; dir: Vec3 } }
  | { type: 'request_reset' };

export type ServerNetMessage =
  | { type: 'welcome'; playerId: string; seed: number; tick: number; roomId: string; mode?: MatchMode; team?: 0 | 1 }
  | {
      type: 'snapshot';
      tick: number;
      ackSeq: Record<string, number>;
      players: Array<{ id: string; name: string; pos: Vec3; yaw: number; pitch: number; knockbackVel: Vec3; ragdollSec: number; team?: 0 | 1; kills?: number; deaths?: number; hp?: number }>;
      brokenChunkIds: number[];
      keyBodies: Array<{ id: number; pos: Vec3; rot: Quat; vel: Vec3 }>;
      events: Array<{ kind: 'explosion' | 'knockback' | 'winch' | 'reset' | 'ko' | 'portal'; pos: Vec3; force: number; actorId?: string; victimId?: string }>;
      match?: { mode: MatchMode; timeLeftSec: number; teamScores: [number, number]; winner?: string | null };
    };

export interface RumbleBenchBridge {
  ready: boolean;
  startBench(seed?: number): Promise<void>;
  getTelemetry(): BenchTelemetryReport;
  triggerReset(): void;
  getStateHash(): string;
  getAudioCaptureStream?(): MediaStream | null;
}

declare global {
  interface Window {
    __RUMBLE__?: RumbleBenchBridge;
  }
}
