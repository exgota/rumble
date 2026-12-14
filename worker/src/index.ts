/**
 * Rumble authoritative PvP room server for Cloudflare Workers Paid ($5/mo).
 *
 * - One Durable Object (`RumbleRoomDO`) per room, addressed by `idFromName(roomId)`.
 * - Hibernatable WebSockets (`ctx.acceptWebSocket`): connected-but-idle rooms cost nothing.
 * - 20 Hz authoritative tick only while at least one joined player is sending input.
 *   After IDLE_SUSPEND_MS without input (and nothing in motion) the tick stops, so the
 *   object can hibernate. A 10 s storage alarm acts as a watchdog that restarts the tick
 *   if the isolate was evicted while players were still connected.
 * - Authoritative state: up to 8 players, blast knockback + ragdoll timers, broken
 *   gameplay-critical structural chunk ids (cosmetic rubble stays client-side), key bodies
 *   (penthouse safe, vehicles), per-player input acks, per-tool cooldowns, room reset.
 * - Matchmade rooms (`deathmatch_1v1`, `deathmatch_2v2`, `open_chaos`) add authoritative
 *   HP, kills, deaths, teams, knockouts (lethal blast, high-speed debris, falling off the
 *   bayfront edge), 2.5 s respawns, portals, and a 180 s match clock with a KO target.
 * - `MatchmakerDO` hands out seats: it fills the oldest open room of a mode and mints a new
 *   room id whenever every open room is full, so each match runs in its own object and the
 *   service scales horizontally with no shared hot spot.
 * - Zero-login CORS for static `*.pages.dev` and `localhost` front ends.
 *
 * Zero runtime dependencies. This file uses only erasable TypeScript syntax, so Node can
 * import it directly for the local smoke test (`node worker/verify_worker.mjs`).
 */

import type {
  ClientNetMessage,
  MatchMode,
  MatchmakeResponse,
  Quat,
  ServerNetMessage,
  ToolId,
  Vec3,
} from '../../src/shared/contracts';

// ---------------------------------------------------------------------------
// Minimal Cloudflare runtime typings (kept local so the worker has zero dependencies).
// ---------------------------------------------------------------------------

export interface DurableObjectStorageLike {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put<T = unknown>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
  setAlarm(scheduledTime: number): Promise<void>;
  getAlarm(): Promise<number | null>;
  deleteAlarm(): Promise<void>;
}

export interface HibernatableWebSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
  readyState?: number;
}

export interface DurableObjectStateLike {
  storage: DurableObjectStorageLike;
  acceptWebSocket(ws: HibernatableWebSocket, tags?: string[]): void;
  getWebSockets(tag?: string): HibernatableWebSocket[];
  blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T>;
}

export interface DurableObjectNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
}

export interface RumbleEnvironment {
  RUMBLE_ROOM: DurableObjectNamespaceLike;
  MATCHMAKER?: DurableObjectNamespaceLike;
  ALLOWED_ORIGINS?: string;
  /** Matchmaker objects per mode (default 1). */
  MATCHMAKER_SHARDS?: string;
  /** Test hook: when "1", the room never schedules its own tick; callers drive `step()`. */
  RUMBLE_MANUAL_TICK?: string;
}

declare const WebSocketPair: { new (): { 0: HibernatableWebSocket; 1: HibernatableWebSocket } };

// ---------------------------------------------------------------------------
// Tunables
// ---------------------------------------------------------------------------

export const TICK_HZ = 20;
export const TICK_SECONDS = 1 / TICK_HZ;
export const MAX_PLAYERS = 8;
export const IDLE_SUSPEND_MS = 15_000;
export const WATCHDOG_ALARM_MS = 10_000;
export const PERSIST_INTERVAL_MS = 2_000;
export const MAX_MESSAGE_BYTES = 2_048;
export const MAX_EVENTS_PER_SNAPSHOT = 32;
export const RESET_COOLDOWN_MS = 2_000;

const GRAVITY = 18; // exaggerated, matches the client's hyper-real arcs
const PLAYER_MAX_SPEED = 14; // m/s sprinting; anything faster is clamped
const PLAYER_SPEED_SLACK = 1.5; // meters of tolerance per input for jitter
const WORLD_HALF_EXTENT = 400;
const FIRE_RANGE = 150;

export interface ToolSpecification {
  cooldownSec: number;
  radius: number;
  force: number;
  range: number;
  breaksChunks: boolean;
  /** Hit points removed at the blast center in matchmade rooms (35% at the rim). */
  damage: number;
}

/** Persistent per-tool cooldowns (fixes Aftershock's slot-switch cooldown bypass). */
export const TOOL_SPECIFICATIONS: Record<ToolId, ToolSpecification> = {
  rocket: { cooldownSec: 0.8, radius: 6, force: 22, range: FIRE_RANGE, breaksChunks: true, damage: 45 },
  cutter: { cooldownSec: 0.35, radius: 2.5, force: 6, range: 40, breaksChunks: true, damage: 18 },
  winch: { cooldownSec: 1.5, radius: 6, force: 14, range: 80, breaksChunks: false, damage: 0 },
  vortex: { cooldownSec: 4, radius: 10, force: 30, range: FIRE_RANGE, breaksChunks: true, damage: 30 },
  sling: { cooldownSec: 2, radius: 4, force: 35, range: 60, breaksChunks: false, damage: 25 },
  strike: { cooldownSec: 8, radius: 12, force: 40, range: 300, breaksChunks: true, damage: 80 },
  portal: { cooldownSec: 0.4, radius: 3, force: 0, range: FIRE_RANGE, breaksChunks: false, damage: 0 },
};

// ---------------------------------------------------------------------------
// Matchmade rooms: deathmatch rules and arena geometry
// ---------------------------------------------------------------------------

export const MATCH_MODES: readonly MatchMode[] = ['deathmatch_1v1', 'deathmatch_2v2', 'open_chaos'];
export const MODE_MAX_PLAYERS: Record<MatchMode, number> = { deathmatch_1v1: 2, deathmatch_2v2: 4, open_chaos: 8 };
/** Knockouts a team needs to win the round; null means no win condition (free-for-all). */
export const MODE_KO_TARGET: Record<MatchMode, number | null> = { deathmatch_1v1: 5, deathmatch_2v2: 8, open_chaos: null };
export const MATCH_DURATION_SEC = 180;
/** A partially filled deathmatch room starts after this long with both teams present. */
export const MATCH_WARMUP_SEC = 15;
/** Scoreboard hold between a decided round and the next one. */
export const MATCH_INTERMISSION_SEC = 8;
export const MAX_HP = 100;
export const RESPAWN_SEC = 2.5;
/** Server owns the body briefly after respawn so in-flight inputs cannot drag it back. */
export const RESPAWN_GUARD_SEC = 0.3;
/** Below this height a player has fallen off the bayfront edge into the water. */
export const FALL_KO_Y = -6;
/** A knockout within this window after a hit credits the last attacker. */
export const KO_CREDIT_WINDOW_MS = 8_000;
/** Key bodies (vehicles, safe) faster than this hurt the players they hit. */
export const DEBRIS_MIN_SPEED = 10;
const DEBRIS_DAMAGE_PER_MPS = 6;
const DEBRIS_IMMUNITY_MS = 500;
/** Walkable land is |x|, |z| <= this; beyond it is open bay with no ground. */
export const ARENA_LAND_HALF_EXTENT = 96;
const ARENA_FLOOR_Y = -60;
/** Portal entry and exit tolerance for the anti-teleport check. */
const PORTAL_ENTRY_RADIUS = 3;
const PORTAL_EXIT_RADIUS = 4;

/** Team 0 spawns on the hilltop (west), team 1 on the plaza (east); clear of all towers. */
export const SPAWN_POINTS: Record<0 | 1, readonly Vec3[]> = {
  0: [
    [-45, 0, -4],
    [-45, 0, 4],
    [-50, 0, 0],
    [-40, 0, 0],
  ],
  1: [
    [45, 0, 4],
    [45, 0, -4],
    [50, 0, 0],
    [40, 0, 0],
  ],
};

export function isMatchMode(value: unknown): value is MatchMode {
  return typeof value === 'string' && (MATCH_MODES as readonly string[]).includes(value);
}

function isTeam(value: unknown): value is 0 | 1 {
  return value === 0 || value === 1;
}

const TOOL_IDS: ToolId[] = ['rocket', 'cutter', 'winch', 'vortex', 'sling', 'strike', 'portal'];

// ---------------------------------------------------------------------------
// Deterministic gameplay layout (shared contract with the client sim: ids must match)
// ---------------------------------------------------------------------------

export interface GameplayChunk {
  id: number;
  buildingIndex: number;
  floor: number;
  cellX: number;
  cellZ: number;
  center: Vec3;
  halfExtents: Vec3;
}

export interface KeyBodyState {
  id: number;
  label: string;
  pos: Vec3;
  rot: Quat;
  vel: Vec3;
  halfExtents: Vec3;
  yawRate: number;
  resting: boolean;
  /** Player id of whoever last launched this body (credits debris knockouts). */
  lastHitBy?: string;
}

export const GAMEPLAY_CHUNK_ID_BASE = 10_000;
export const KEY_BODY_ID_SAFE = 90_001;
export const KEY_BODY_ID_VEHICLE_BASE = 90_010;

const CHUNK_SIZE: Vec3 = [4, 3.5, 4];

export function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Coarse, gameplay-critical structural chunks: 4 towers on a city block. Chunk id =
 * GAMEPLAY_CHUNK_ID_BASE + building * 1000 + floor * 9 + cellZ * 3 + cellX.
 * Building 0 is the Meridian tower that carries the penthouse safe.
 */
export function buildGameplayLayout(seed: number): { chunks: GameplayChunk[]; keyBodies: KeyBodyState[] } {
  const random = createSeededRandom(seed);
  const origins: Array<[number, number]> = [
    [0, -30],
    [30, -30],
    [-30, -30],
    [0, 30],
  ];
  const chunks: GameplayChunk[] = [];
  const floorsPerBuilding: number[] = [];
  origins.forEach(([originX, originZ], buildingIndex) => {
    const floors = buildingIndex === 0 ? 10 : 6 + Math.floor(random() * 4);
    floorsPerBuilding.push(floors);
    for (let floor = 0; floor < floors; floor++) {
      for (let cellZ = 0; cellZ < 3; cellZ++) {
        for (let cellX = 0; cellX < 3; cellX++) {
          chunks.push({
            id: GAMEPLAY_CHUNK_ID_BASE + buildingIndex * 1000 + floor * 9 + cellZ * 3 + cellX,
            buildingIndex,
            floor,
            cellX,
            cellZ,
            center: [
              originX + (cellX - 1) * CHUNK_SIZE[0],
              floor * CHUNK_SIZE[1] + CHUNK_SIZE[1] / 2,
              originZ + (cellZ - 1) * CHUNK_SIZE[2],
            ],
            halfExtents: [CHUNK_SIZE[0] / 2, CHUNK_SIZE[1] / 2, CHUNK_SIZE[2] / 2],
          });
        }
      }
    }
  });

  const safeHalf: Vec3 = [0.8, 0.8, 0.8];
  const keyBodies: KeyBodyState[] = [
    {
      id: KEY_BODY_ID_SAFE,
      label: 'MERIDIAN SAFE',
      pos: [origins[0][0], floorsPerBuilding[0] * CHUNK_SIZE[1] + safeHalf[1], origins[0][1]],
      rot: [0, 0, 0, 1],
      vel: [0, 0, 0],
      halfExtents: safeHalf,
      yawRate: 0,
      resting: true,
    },
  ];
  for (let vehicleIndex = 0; vehicleIndex < 4; vehicleIndex++) {
    const half: Vec3 = [1, 0.75, 2.2];
    const laneX = -24 + vehicleIndex * 16 + (random() - 0.5) * 4;
    keyBodies.push({
      id: KEY_BODY_ID_VEHICLE_BASE + vehicleIndex,
      label: vehicleIndex % 2 === 0 ? 'TAXI' : 'TRUCK',
      pos: [laneX, half[1], -4 + (random() - 0.5) * 3],
      rot: [0, 0, 0, 1],
      vel: [0, 0, 0],
      halfExtents: half,
      yawRate: 0,
      resting: true,
    });
  }
  return { chunks, keyBodies };
}

// ---------------------------------------------------------------------------
// Small vector helpers
// ---------------------------------------------------------------------------

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isVec3(value: unknown): value is Vec3 {
  return Array.isArray(value) && value.length === 3 && value.every(isFiniteNumber);
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function length(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

function clampWorld(position: Vec3): Vec3 {
  return [
    Math.max(-WORLD_HALF_EXTENT, Math.min(WORLD_HALF_EXTENT, position[0])),
    Math.max(0, Math.min(400, position[1])),
    Math.max(-WORLD_HALF_EXTENT, Math.min(WORLD_HALF_EXTENT, position[2])),
  ];
}

function clampArena(position: Vec3): Vec3 {
  return [
    Math.max(-WORLD_HALF_EXTENT, Math.min(WORLD_HALF_EXTENT, position[0])),
    Math.max(ARENA_FLOOR_Y, Math.min(400, position[1])),
    Math.max(-WORLD_HALF_EXTENT, Math.min(WORLD_HALF_EXTENT, position[2])),
  ];
}

function isOverLand(x: number, z: number): boolean {
  return Math.abs(x) <= ARENA_LAND_HALF_EXTENT && Math.abs(z) <= ARENA_LAND_HALF_EXTENT;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function roundVec(value: Vec3): Vec3 {
  return [round3(value[0]), round3(value[1]), round3(value[2])];
}

function yawQuat(yaw: number): Quat {
  const half = yaw / 2;
  return [0, Math.sin(half), 0, Math.cos(half)];
}

/** Slab-method ray vs axis-aligned box. Returns hit distance or null. */
function rayBoxDistance(origin: Vec3, direction: Vec3, center: Vec3, half: Vec3, maxDistance: number): number | null {
  let tMin = 0;
  let tMax = maxDistance;
  for (let axis = 0; axis < 3; axis++) {
    const low = center[axis] - half[axis];
    const high = center[axis] + half[axis];
    if (Math.abs(direction[axis]) < 1e-9) {
      if (origin[axis] < low || origin[axis] > high) return null;
      continue;
    }
    let t1 = (low - origin[axis]) / direction[axis];
    let t2 = (high - origin[axis]) / direction[axis];
    if (t1 > t2) [t1, t2] = [t2, t1];
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return null;
  }
  return tMin;
}

// ---------------------------------------------------------------------------
// Room state
// ---------------------------------------------------------------------------

export interface PlayerAttachment {
  playerId: string;
  name: string;
  joined: boolean;
  needsFullSync: boolean;
  pos: Vec3;
  yaw: number;
  pitch: number;
  lastSeq: number;
  team: 0 | 1;
  kills: number;
  deaths: number;
  hp: number;
  /** Mode and team carried on the matchmade WebSocket URL (`?mode=&team=`). */
  requestedMode: MatchMode | null;
  requestedTeam: 0 | 1 | null;
}

interface PortalPair {
  a: Vec3 | null;
  b: Vec3 | null;
  next: 0 | 1;
}

interface PlayerRuntime {
  socket: HibernatableWebSocket;
  attachment: PlayerAttachment;
  knockbackVel: Vec3;
  ragdollSec: number;
  lastInputAtMs: number;
  cooldownReadyAtMs: Record<ToolId, number>;
  dead: boolean;
  respawnSec: number;
  lastAttackerId: string | null;
  lastAttackedAtMs: number;
  debrisImmuneUntilMs: number;
  portals: PortalPair;
}

export interface MatchRuntime {
  timeLeftSec: number;
  teamScores: [number, number];
  /** 'team_0' | 'team_1' | 'draw' once decided, else null. */
  winner: string | null;
  /** False during warmup (waiting for both teams); knockouts do not score yet. */
  started: boolean;
  warmupSec: number;
  intermissionSec: number;
}

interface PersistedRoom {
  roomId: string;
  seed: number;
  tick: number;
  brokenChunkIds: number[];
  keyBodies: KeyBodyState[];
  mode?: MatchMode | null;
  match?: MatchRuntime | null;
}

type KnockoutCause = 'blast' | 'debris' | 'fall';

type SnapshotMessage = Extract<ServerNetMessage, { type: 'snapshot' }>;
type RoomEvent = SnapshotMessage['events'][number];

function freshCooldowns(): Record<ToolId, number> {
  return { rocket: 0, cutter: 0, winch: 0, vortex: 0, sling: 0, strike: 0, portal: 0 };
}

function randomPlayerId(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return 'p_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function sanitizeName(name: unknown): string {
  const text = typeof name === 'string' ? name : '';
  const cleaned = text.replace(/[^\p{L}\p{N} _.-]/gu, '').trim().slice(0, 16);
  return cleaned || 'Player';
}

function sanitizeRoomId(roomId: string): string | null {
  return /^[A-Za-z0-9_-]{1,32}$/.test(roomId) ? roomId : null;
}

function freshAttachment(): PlayerAttachment {
  return {
    playerId: randomPlayerId(),
    name: 'Player',
    joined: false,
    needsFullSync: true,
    pos: [0, 0, 10],
    yaw: 0,
    pitch: 0,
    lastSeq: -1,
    team: 0,
    kills: 0,
    deaths: 0,
    hp: MAX_HP,
    requestedMode: null,
    requestedTeam: null,
  };
}

/** Fills fields missing from attachments written by an older deploy. */
function normalizeAttachment(raw: Partial<PlayerAttachment>): PlayerAttachment {
  return { ...freshAttachment(), ...raw } as PlayerAttachment;
}

function freshMatch(): MatchRuntime {
  return {
    timeLeftSec: MATCH_DURATION_SEC,
    teamScores: [0, 0],
    winner: null,
    started: false,
    warmupSec: MATCH_WARMUP_SEC,
    intermissionSec: 0,
  };
}

// ---------------------------------------------------------------------------
// Durable Object
// ---------------------------------------------------------------------------

export class RumbleRoomDO {
  private readonly ctx: DurableObjectStateLike;
  private readonly env: RumbleEnvironment;
  private loaded = false;
  private roomId = 'lobby';
  private seed = 1;
  private tick = 0;
  private chunks: GameplayChunk[] = [];
  private chunkById = new Map<number, GameplayChunk>();
  private chunkByCell = new Map<string, GameplayChunk>();
  private broken = new Set<number>();
  private pendingBroken: number[] = [];
  private keyBodies: KeyBodyState[] = [];
  private players = new Map<HibernatableWebSocket, PlayerRuntime>();
  private pendingEvents: RoomEvent[] = [];
  private tickTimer: ReturnType<typeof setTimeout> | null = null;
  private nextTickAtMs = 0;
  private dirty = false;
  private lastPersistMs = 0;
  private lastResetMs = -Infinity;
  /** Matchmade rule set; null for private code rooms (sandbox PvP, no damage). */
  private mode: MatchMode | null = null;
  private match: MatchRuntime | null = null;
  /** Overridable clock for tests. */
  now: () => number = () => Date.now();

  constructor(ctx: DurableObjectStateLike, env: RumbleEnvironment) {
    this.ctx = ctx;
    this.env = env;
    void ctx.blockConcurrencyWhile(() => this.load());
  }

  // ----- lifecycle --------------------------------------------------------

  private async load(): Promise<void> {
    if (this.loaded) return;
    const persisted = await this.ctx.storage.get<PersistedRoom>('room');
    if (persisted) {
      this.roomId = persisted.roomId;
      this.seed = persisted.seed;
      this.tick = persisted.tick;
      this.applyLayout(this.seed);
      this.broken = new Set(persisted.brokenChunkIds);
      this.keyBodies = persisted.keyBodies;
      this.mode = persisted.mode ?? null;
      this.match = persisted.match ?? null;
    } else {
      this.seed = (crypto.getRandomValues(new Uint32Array(1))[0] % 2_000_000_000) + 1;
      this.applyLayout(this.seed);
    }
    // Rebuild players from hibernated sockets (attachments survive hibernation).
    for (const socket of this.ctx.getWebSockets()) {
      const raw = socket.deserializeAttachment() as Partial<PlayerAttachment> | null;
      if (raw && raw.joined) {
        this.players.set(socket, this.createRuntime(socket, normalizeAttachment(raw)));
      }
    }
    this.loaded = true;
  }

  private applyLayout(seed: number): void {
    const layout = buildGameplayLayout(seed);
    this.chunks = layout.chunks;
    this.chunkById = new Map(layout.chunks.map((chunk) => [chunk.id, chunk]));
    this.chunkByCell = new Map(
      layout.chunks.map((chunk) => [`${chunk.buildingIndex}:${chunk.floor}:${chunk.cellX}:${chunk.cellZ}`, chunk]),
    );
    this.keyBodies = layout.keyBodies;
    this.broken = new Set();
    this.pendingBroken = [];
  }

  private createRuntime(socket: HibernatableWebSocket, attachment: PlayerAttachment): PlayerRuntime {
    return {
      socket,
      attachment,
      knockbackVel: [0, 0, 0],
      ragdollSec: 0,
      lastInputAtMs: this.now(),
      cooldownReadyAtMs: freshCooldowns(),
      dead: false,
      respawnSec: 0,
      lastAttackerId: null,
      lastAttackedAtMs: -Infinity,
      debrisImmuneUntilMs: 0,
      portals: { a: null, b: null, next: 0 },
    };
  }

  async fetch(request: Request): Promise<Response> {
    await this.load();
    const url = new URL(request.url);
    const requestedRoom = request.headers.get('X-Rumble-Room') ?? url.searchParams.get('room') ?? '';
    const roomId = sanitizeRoomId(requestedRoom);
    if (roomId && roomId !== this.roomId) {
      this.roomId = roomId;
      this.dirty = true;
    }
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return Response.json({
        roomId: this.roomId,
        players: this.players.size,
        tick: this.tick,
        seed: this.seed,
        mode: this.mode,
        match: this.match,
      });
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    const attachment = freshAttachment();
    const requestedMode = url.searchParams.get('mode');
    const requestedTeam = Number(url.searchParams.get('team'));
    attachment.requestedMode = isMatchMode(requestedMode) ? requestedMode : null;
    attachment.requestedTeam = url.searchParams.has('team') && isTeam(requestedTeam) ? requestedTeam : null;
    server.serializeAttachment(attachment);
    return new Response(null, { status: 101, webSocket: client } as ResponseInit & { webSocket: HibernatableWebSocket });
  }

  async webSocketMessage(socket: HibernatableWebSocket, raw: string | ArrayBuffer): Promise<void> {
    await this.load();
    if (typeof raw !== 'string' || raw.length > MAX_MESSAGE_BYTES) {
      socket.close(1009, 'message too large or binary');
      return;
    }
    let message: ClientNetMessage;
    try {
      message = JSON.parse(raw) as ClientNetMessage;
    } catch {
      return;
    }
    if (!message || typeof message !== 'object') return;

    if (message.type === 'join') {
      this.handleJoin(socket, message);
      return;
    }
    const player = this.players.get(socket);
    if (!player) return; // must join first
    player.lastInputAtMs = this.now();
    if (message.type === 'input') {
      this.handleInput(player, message);
    } else if (message.type === 'request_reset') {
      this.handleReset();
    }
    this.ensureTicking();
  }

  async webSocketClose(socket: HibernatableWebSocket): Promise<void> {
    await this.load();
    await this.removePlayer(socket);
  }

  async webSocketError(socket: HibernatableWebSocket): Promise<void> {
    await this.load();
    await this.removePlayer(socket);
  }

  async alarm(): Promise<void> {
    await this.load();
    if (this.players.size === 0) {
      await this.persist(true);
      return;
    }
    if (this.anyPlayerActive() || this.anythingMoving()) {
      this.ensureTicking();
      await this.ctx.storage.setAlarm(this.now() + WATCHDOG_ALARM_MS);
    }
  }

  // ----- message handlers -------------------------------------------------

  private handleJoin(socket: HibernatableWebSocket, message: Extract<ClientNetMessage, { type: 'join' }>): void {
    const existing = this.players.get(socket);
    if (existing) return;
    const raw = socket.deserializeAttachment() as Partial<PlayerAttachment> | null;
    const attachment = raw ? normalizeAttachment(raw) : freshAttachment();
    // The first player into an empty room sets its rules; later joiners inherit them.
    const requestedMode = isMatchMode(message.mode) ? message.mode : attachment.requestedMode;
    if (this.players.size === 0 && requestedMode && requestedMode !== this.mode) {
      this.mode = requestedMode;
      this.match = requestedMode === 'open_chaos' ? null : freshMatch();
      this.dirty = true;
    }
    const capacity = this.mode ? MODE_MAX_PLAYERS[this.mode] : MAX_PLAYERS;
    if (this.players.size >= capacity) {
      socket.close(4001, 'room full');
      return;
    }
    attachment.name = sanitizeName(message.playerName);
    attachment.joined = true;
    attachment.needsFullSync = true;
    attachment.kills = 0;
    attachment.deaths = 0;
    attachment.hp = MAX_HP;
    if (this.mode) {
      attachment.team = this.assignTeam(isTeam(message.team) ? message.team : attachment.requestedTeam);
      attachment.pos = this.spawnPoint(attachment.team);
    } else {
      attachment.team = 0;
      const spawnAngle = (this.players.size / MAX_PLAYERS) * Math.PI * 2;
      attachment.pos = [Math.cos(spawnAngle) * 12, 0, 10 + Math.sin(spawnAngle) * 12];
    }
    socket.serializeAttachment(attachment);
    this.players.set(socket, this.createRuntime(socket, attachment));
    const welcome: ServerNetMessage = {
      type: 'welcome',
      playerId: attachment.playerId,
      seed: this.seed,
      tick: this.tick,
      roomId: this.roomId,
      ...(this.mode ? { mode: this.mode, team: attachment.team } : {}),
    };
    socket.send(JSON.stringify(welcome));
    this.refreshMatchStart();
    this.ensureTicking();
  }

  private teamCounts(): [number, number] {
    const counts: [number, number] = [0, 0];
    for (const player of this.players.values()) counts[player.attachment.team]++;
    return counts;
  }

  /** Honors the matchmaker's team when it keeps teams within one player of each other. */
  private assignTeam(requested: 0 | 1 | null): 0 | 1 {
    const counts = this.teamCounts();
    const perTeam = this.mode ? Math.ceil(MODE_MAX_PLAYERS[this.mode] / 2) : Infinity;
    const smaller: 0 | 1 = counts[1] < counts[0] ? 1 : 0;
    if (requested !== null && counts[requested] < perTeam && counts[requested] <= counts[requested === 0 ? 1 : 0]) {
      return requested;
    }
    return smaller;
  }

  private spawnPoint(team: 0 | 1): Vec3 {
    const points = SPAWN_POINTS[team];
    let occupied = 0;
    for (const player of this.players.values()) {
      if (player.attachment.team === team && !player.dead) occupied++;
    }
    const point = points[occupied % points.length];
    return [point[0], point[1], point[2]];
  }

  private handleInput(player: PlayerRuntime, message: Extract<ClientNetMessage, { type: 'input' }>): void {
    if (!isFiniteNumber(message.seq) || message.seq <= player.attachment.lastSeq) return;
    if (!isVec3(message.pos) || !isFiniteNumber(message.yaw) || !isFiniteNumber(message.pitch)) return;
    if (!TOOL_IDS.includes(message.tool)) return;
    const previousSeq = player.attachment.lastSeq;
    player.attachment.lastSeq = Math.floor(message.seq);
    player.attachment.yaw = message.yaw;
    player.attachment.pitch = Math.max(-1.55, Math.min(1.55, message.pitch));
    if (player.dead) return; // waiting to respawn: look around, nothing else

    // While knocked back / ragdolled the server owns the position; otherwise accept the
    // client's predicted position within a speed budget (anti-teleport clamp). A jump
    // between the player's own two portals is the one allowed exception.
    if (player.ragdollSec <= 0 && length(player.knockbackVel) === 0) {
      const seqGap = previousSeq < 0 ? 1 : Math.max(1, Math.min(10, message.seq - previousSeq));
      const budget = PLAYER_MAX_SPEED * TICK_SECONDS * seqGap * 1.5 + PLAYER_SPEED_SLACK;
      const delta = sub(message.pos, player.attachment.pos);
      const distance = length(delta);
      const allowed =
        previousSeq < 0 || distance <= budget || this.isPortalTransit(player, player.attachment.pos, message.pos, budget);
      const scale = allowed ? 1 : budget / distance;
      const clamp = this.mode ? clampArena : clampWorld;
      player.attachment.pos = clamp([
        player.attachment.pos[0] + delta[0] * scale,
        player.attachment.pos[1] + delta[1] * scale,
        player.attachment.pos[2] + delta[2] * scale,
      ]);
    }

    if (this.match?.winner) return; // round decided: tools are holstered until the next one
    if (message.fire && isVec3(message.fire.origin) && isVec3(message.fire.dir)) {
      this.handleFire(player, message.tool, message.fire.origin, message.fire.dir);
    }
  }

  private handleFire(player: PlayerRuntime, tool: ToolId, origin: Vec3, rawDirection: Vec3): void {
    const nowMs = this.now();
    if (nowMs < player.cooldownReadyAtMs[tool]) return; // persistent per-tool cooldown
    const directionLength = length(rawDirection);
    if (directionLength < 1e-6) return;
    // The shot must originate near the player (no remote firing).
    if (length(sub(origin, player.attachment.pos)) > 4) return;
    const spec = TOOL_SPECIFICATIONS[tool];
    player.cooldownReadyAtMs[tool] = nowMs + spec.cooldownSec * 1000;
    const direction: Vec3 = [
      rawDirection[0] / directionLength,
      rawDirection[1] / directionLength,
      rawDirection[2] / directionLength,
    ];
    const hit = this.raycast(origin, direction, spec.range);
    const center: Vec3 = tool === 'strike' ? [hit[0], 0, hit[2]] : hit;

    if (tool === 'portal') {
      // Alternates endpoint A / B; `force` carries the endpoint index (0 = A, 1 = B).
      const endpoint = player.portals.next;
      if (endpoint === 0) player.portals.a = center;
      else player.portals.b = center;
      player.portals.next = endpoint === 0 ? 1 : 0;
      this.pushEvent({ kind: 'portal', pos: roundVec(center), force: endpoint, actorId: player.attachment.playerId });
      return;
    }
    if (tool === 'winch') {
      this.applyWinch(player, origin, center, spec);
      this.pushEvent({ kind: 'winch', pos: roundVec(center), force: spec.force });
      return;
    }
    this.pushEvent({ kind: 'explosion', pos: roundVec(center), force: spec.force });
    if (spec.breaksChunks) this.breakChunksNear(center, spec.radius);
    this.applyBlast(player, tool, center, direction, spec);
  }

  /** True when `from` is at one of the player's portals and `to` is at the other. */
  private isPortalTransit(player: PlayerRuntime, from: Vec3, to: Vec3, budget: number): boolean {
    const { a, b } = player.portals;
    if (!a || !b) return false;
    const near = (point: Vec3, anchor: Vec3, radius: number) => length(sub(point, anchor)) <= radius;
    return (
      (near(from, a, PORTAL_ENTRY_RADIUS + budget) && near(to, b, PORTAL_EXIT_RADIUS)) ||
      (near(from, b, PORTAL_ENTRY_RADIUS + budget) && near(to, a, PORTAL_EXIT_RADIUS))
    );
  }

  private handleReset(): void {
    if (this.mode) return; // matchmade rooms rebuild the city at each round start
    const nowMs = this.now();
    if (nowMs - this.lastResetMs < RESET_COOLDOWN_MS) return;
    this.lastResetMs = nowMs;
    this.applyLayout(this.seed);
    for (const player of this.players.values()) {
      player.knockbackVel = [0, 0, 0];
      player.ragdollSec = 0;
      player.cooldownReadyAtMs = freshCooldowns();
    }
    this.pendingEvents = [];
    this.pushEvent({ kind: 'reset', pos: [0, 0, 0], force: 0 });
    this.dirty = true;
  }

  private async removePlayer(socket: HibernatableWebSocket): Promise<void> {
    if (!this.players.delete(socket)) return;
    const match = this.match;
    if (match && match.started && !match.winner) {
      // Forfeit: a team that empties mid-round loses it.
      const counts = this.teamCounts();
      if (counts[0] === 0 && counts[1] > 0) this.finishRound('team_1');
      else if (counts[1] === 0 && counts[0] > 0) this.finishRound('team_0');
    }
    if (this.players.size === 0) {
      this.stopTicking();
      await this.persist(true);
    }
  }

  // ----- simulation -------------------------------------------------------

  private raycast(origin: Vec3, direction: Vec3, range: number): Vec3 {
    let best = range;
    for (const chunk of this.chunks) {
      if (this.broken.has(chunk.id)) continue;
      const distance = rayBoxDistance(origin, direction, chunk.center, chunk.halfExtents, best);
      if (distance !== null && distance < best) best = distance;
    }
    for (const body of this.keyBodies) {
      const distance = rayBoxDistance(origin, direction, body.pos, body.halfExtents, best);
      if (distance !== null && distance < best) best = distance;
    }
    if (direction[1] < -1e-6) {
      const groundDistance = -origin[1] / direction[1];
      if (groundDistance >= 0 && groundDistance < best) best = groundDistance;
    }
    return [origin[0] + direction[0] * best, origin[1] + direction[1] * best, origin[2] + direction[2] * best];
  }

  private breakChunksNear(center: Vec3, radius: number): void {
    for (const chunk of this.chunks) {
      if (this.broken.has(chunk.id)) continue;
      if (length(sub(chunk.center, center)) <= radius + chunk.halfExtents[0]) {
        this.broken.add(chunk.id);
        this.pendingBroken.push(chunk.id);
      }
    }
    this.propagateSupportLoss();
    this.dirty = true;
  }

  /**
   * Gameplay support graph: a chunk stays up if the chunk below it is intact, or if it is
   * on the ground floor, or if a horizontal neighbor on the same floor is still supported.
   * Unsupported chunks are marked broken (clients animate the actual fall).
   */
  private propagateSupportLoss(): void {
    const supported = new Set<number>();
    const byFloor = [...this.chunks].sort((a, b) => a.floor - b.floor);
    let changed = true;
    for (const chunk of byFloor) {
      if (this.broken.has(chunk.id)) continue;
      if (chunk.floor === 0) {
        supported.add(chunk.id);
        continue;
      }
      const below = this.chunkByCell.get(`${chunk.buildingIndex}:${chunk.floor - 1}:${chunk.cellX}:${chunk.cellZ}`);
      if (below && supported.has(below.id)) supported.add(chunk.id);
    }
    // Lateral support spreads within a floor (bounded iterations: 3x3 floor plates).
    while (changed) {
      changed = false;
      for (const chunk of this.chunks) {
        if (this.broken.has(chunk.id) || supported.has(chunk.id)) continue;
        for (const [dx, dz] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ]) {
          const neighbor = this.chunkByCell.get(
            `${chunk.buildingIndex}:${chunk.floor}:${chunk.cellX + dx}:${chunk.cellZ + dz}`,
          );
          if (neighbor && supported.has(neighbor.id)) {
            supported.add(chunk.id);
            changed = true;
            break;
          }
        }
        if (!supported.has(chunk.id)) {
          // A chunk resting on a supported chunk below also counts once lateral passes settle.
          const below = this.chunkByCell.get(`${chunk.buildingIndex}:${chunk.floor - 1}:${chunk.cellX}:${chunk.cellZ}`);
          if (below && supported.has(below.id)) {
            supported.add(chunk.id);
            changed = true;
          }
        }
      }
    }
    for (const chunk of this.chunks) {
      if (!this.broken.has(chunk.id) && !supported.has(chunk.id)) {
        this.broken.add(chunk.id);
        this.pendingBroken.push(chunk.id);
      }
    }
  }

  private applyBlast(shooter: PlayerRuntime, tool: ToolId, center: Vec3, direction: Vec3, spec: ToolSpecification): void {
    const shooterId = shooter.attachment.playerId;
    for (const player of this.players.values()) {
      if (player.dead) continue;
      const offset = sub(player.attachment.pos, center);
      offset[1] += 0.9; // aim at chest height
      const distance = length(offset);
      if (distance > spec.radius) continue;
      const falloff = 1 - distance / spec.radius;
      let push: Vec3;
      if (tool === 'vortex') {
        // Singularity: yank inward, then fling upward.
        push = [-offset[0], Math.abs(offset[1]) + spec.radius * 0.8, -offset[2]];
      } else if (tool === 'sling') {
        push = [direction[0], Math.max(0.35, direction[1]), direction[2]];
      } else {
        push = distance > 1e-3 ? [offset[0], offset[1] + distance * 0.6, offset[2]] : [0, 1, 0];
      }
      const pushLength = length(push) || 1;
      const magnitude = spec.force * (0.35 + 0.65 * falloff);
      const impulse: Vec3 = [
        (push[0] / pushLength) * magnitude,
        (push[1] / pushLength) * magnitude,
        (push[2] / pushLength) * magnitude,
      ];
      player.knockbackVel = [
        player.knockbackVel[0] + impulse[0],
        player.knockbackVel[1] + impulse[1],
        player.knockbackVel[2] + impulse[2],
      ];
      // Self-hits are rocket jumps: velocity without the ragdoll stun.
      const ragdoll = player === shooter ? 0 : Math.min(3, 0.6 + magnitude / 15);
      player.ragdollSec = Math.max(player.ragdollSec, ragdoll, 0.35);
      this.pushEvent({
        kind: 'knockback',
        pos: roundVec(player.attachment.pos),
        force: round3(magnitude),
        actorId: shooterId,
        victimId: player.attachment.playerId,
      });
      // Matchmade rooms: blasts hurt opponents (never yourself, never a teammate). A
      // teammate's shove still moves you, but it does not mark them as your attacker.
      if (this.mode && player !== shooter && !this.isTeammate(player, shooter)) {
        this.damagePlayer(player, spec.damage * (0.35 + 0.65 * falloff), shooterId, 'blast');
      }
    }
    for (const body of this.keyBodies) {
      const offset = sub(body.pos, center);
      const distance = length(offset);
      if (distance > spec.radius * 1.2) continue;
      const falloff = 1 - Math.min(1, distance / (spec.radius * 1.2));
      const pushLength = distance || 1;
      const magnitude = (spec.force * (0.4 + 0.6 * falloff)) / (body.id === KEY_BODY_ID_SAFE ? 2.5 : 1);
      body.vel = [
        body.vel[0] + (offset[0] / pushLength) * magnitude,
        body.vel[1] + Math.abs(offset[1] / pushLength) * magnitude + magnitude * 0.5,
        body.vel[2] + (offset[2] / pushLength) * magnitude,
      ];
      body.yawRate += (falloff - 0.5) * 6;
      body.resting = false;
      body.lastHitBy = shooterId;
    }
  }

  private applyWinch(shooter: PlayerRuntime, origin: Vec3, anchor: Vec3, spec: ToolSpecification): void {
    for (const body of this.keyBodies) {
      const offset = sub(body.pos, anchor);
      if (length(offset) > spec.radius) continue;
      body.lastHitBy = shooter.attachment.playerId;
      const toward = sub(origin, body.pos);
      const towardLength = length(toward) || 1;
      body.vel = [
        body.vel[0] + (toward[0] / towardLength) * spec.force,
        body.vel[1] + (toward[1] / towardLength) * spec.force + 4,
        body.vel[2] + (toward[2] / towardLength) * spec.force,
      ];
      body.resting = false;
    }
  }

  // ----- deathmatch rules -------------------------------------------------

  private isTeammate(a: PlayerRuntime, b: PlayerRuntime): boolean {
    return a !== b && this.mode !== null && this.mode !== 'open_chaos' && a.attachment.team === b.attachment.team;
  }

  private playerById(playerId: string | null | undefined): PlayerRuntime | null {
    if (!playerId) return null;
    for (const player of this.players.values()) if (player.attachment.playerId === playerId) return player;
    return null;
  }

  private damagePlayer(victim: PlayerRuntime, amount: number, attackerId: string | null, cause: KnockoutCause): void {
    if (victim.dead || amount <= 0) return;
    victim.attachment.hp = Math.max(0, victim.attachment.hp - amount);
    if (attackerId && attackerId !== victim.attachment.playerId) {
      victim.lastAttackerId = attackerId;
      victim.lastAttackedAtMs = this.now();
    }
    if (victim.attachment.hp <= 0) this.knockOut(victim, cause, attackerId);
  }

  /**
   * Authoritative knockout. Credit goes to `creditId` (the hit that did it) or else to the
   * last opponent who hit the victim within KO_CREDIT_WINDOW_MS (so a rocket that blows
   * someone off the bayfront still counts). Self and teammate knockouts score nothing.
   */
  private knockOut(victim: PlayerRuntime, cause: KnockoutCause, creditId: string | null = null): void {
    if (victim.dead) return;
    const nowMs = this.now();
    let killerId = creditId;
    if ((!killerId || killerId === victim.attachment.playerId) && victim.lastAttackerId) {
      killerId = nowMs - victim.lastAttackedAtMs <= KO_CREDIT_WINDOW_MS ? victim.lastAttackerId : null;
    }
    const killer = this.playerById(killerId);
    const credited = killer && killer !== victim && !this.isTeammate(killer, victim) ? killer : null;

    victim.dead = true;
    victim.respawnSec = RESPAWN_SEC;
    victim.attachment.hp = 0;
    victim.attachment.deaths++;
    victim.knockbackVel = [0, 0, 0];
    victim.ragdollSec = RESPAWN_SEC; // server owns the body until it respawns
    victim.lastAttackerId = null;
    if (credited) {
      credited.attachment.kills++;
      const match = this.match;
      if (match && match.started && !match.winner) {
        match.teamScores[credited.attachment.team]++;
        const target = this.mode ? MODE_KO_TARGET[this.mode] : null;
        if (target !== null && match.teamScores[credited.attachment.team] >= target) {
          this.finishRound(`team_${credited.attachment.team}`);
        }
      }
    }
    this.pushEvent({
      kind: 'ko',
      pos: roundVec(victim.attachment.pos),
      force: cause === 'blast' ? 0 : cause === 'debris' ? 1 : 2,
      ...(credited ? { actorId: credited.attachment.playerId } : {}),
      victimId: victim.attachment.playerId,
    });
    this.dirty = true;
  }

  private respawn(player: PlayerRuntime): void {
    player.attachment.pos = this.spawnPoint(player.attachment.team); // before reviving: counts teammates only
    player.dead = false;
    player.respawnSec = 0;
    player.attachment.hp = MAX_HP;
    player.knockbackVel = [0, 0, 0];
    player.ragdollSec = RESPAWN_GUARD_SEC;
    player.portals = { a: null, b: null, next: 0 };
    player.socket.serializeAttachment(player.attachment);
  }

  private finishRound(winner: string): void {
    if (!this.match || this.match.winner) return;
    this.match.winner = winner;
    this.match.intermissionSec = MATCH_INTERMISSION_SEC;
    this.dirty = true;
  }

  /** Fresh round: scores, health and the city reset; everyone back on their spawn. */
  private startRound(): void {
    const counts = this.teamCounts();
    this.match = freshMatch();
    this.match.started = counts[0] > 0 && counts[1] > 0;
    this.applyLayout(this.seed);
    this.pendingEvents = [];
    this.pushEvent({ kind: 'reset', pos: [0, 0, 0], force: 0 });
    for (const player of this.players.values()) {
      player.attachment.kills = 0;
      player.attachment.deaths = 0;
      player.cooldownReadyAtMs = freshCooldowns();
      player.lastAttackerId = null;
      player.dead = true; // so spawnPoint() hands out slots in join order
    }
    for (const player of this.players.values()) this.respawn(player);
    this.dirty = true;
  }

  /** Starts the first round once a room is full, or after warmup with both teams in. */
  private refreshMatchStart(): void {
    const match = this.match;
    if (!match || match.started || match.winner || !this.mode) return;
    if (this.players.size >= MODE_MAX_PLAYERS[this.mode]) this.startRound();
  }

  private advanceMatch(dt: number): void {
    const match = this.match;
    if (!match || !this.mode) return;
    if (match.winner) {
      match.intermissionSec -= dt;
      if (match.intermissionSec <= 0) this.startRound();
      return;
    }
    const counts = this.teamCounts();
    if (!match.started) {
      if (counts[0] > 0 && counts[1] > 0) {
        match.warmupSec -= dt;
        if (match.warmupSec <= 0) this.startRound();
      } else {
        match.warmupSec = MATCH_WARMUP_SEC;
      }
      return;
    }
    match.timeLeftSec = Math.max(0, match.timeLeftSec - dt);
    if (match.timeLeftSec <= 0) {
      const [a, b] = match.teamScores;
      this.finishRound(a === b ? 'draw' : a > b ? 'team_0' : 'team_1');
    }
  }

  /** Vehicles and the safe flying faster than DEBRIS_MIN_SPEED hurt whoever they hit. */
  private applyDebrisImpacts(): void {
    const nowMs = this.now();
    for (const body of this.keyBodies) {
      if (body.resting) continue;
      const speed = length(body.vel);
      if (speed < DEBRIS_MIN_SPEED) continue;
      for (const player of this.players.values()) {
        if (player.dead || nowMs < player.debrisImmuneUntilMs) continue;
        const position = player.attachment.pos;
        const chest: Vec3 = [position[0], position[1] + 0.9, position[2]];
        if (
          Math.abs(chest[0] - body.pos[0]) > body.halfExtents[0] + 0.6 ||
          Math.abs(chest[1] - body.pos[1]) > body.halfExtents[1] + 0.9 ||
          Math.abs(chest[2] - body.pos[2]) > body.halfExtents[2] + 0.6
        ) {
          continue;
        }
        player.debrisImmuneUntilMs = nowMs + DEBRIS_IMMUNITY_MS;
        player.knockbackVel = [
          player.knockbackVel[0] + body.vel[0] * 0.6,
          player.knockbackVel[1] + Math.abs(body.vel[1]) * 0.3 + 4,
          player.knockbackVel[2] + body.vel[2] * 0.6,
        ];
        player.ragdollSec = Math.max(player.ragdollSec, 1.2);
        this.pushEvent({
          kind: 'knockback',
          pos: roundVec(position),
          force: round3(speed),
          ...(body.lastHitBy ? { actorId: body.lastHitBy } : {}),
          victimId: player.attachment.playerId,
        });
        const owner = this.playerById(body.lastHitBy);
        if (owner && this.isTeammate(owner, player)) continue; // no friendly fire
        this.damagePlayer(player, (speed - DEBRIS_MIN_SPEED * 0.6) * DEBRIS_DAMAGE_PER_MPS, body.lastHitBy ?? null, 'debris');
      }
    }
  }

  // ----- ground -------------------------------------------------------------

  /** Street level over land; open water (no ground) past the bayfront in matchmade rooms. */
  private groundBaseAt(x: number, z: number): number {
    return this.mode && !isOverLand(x, z) ? -Infinity : 0;
  }

  /** Highest intact chunk top under (x, z) that is at or below `maxY`. */
  private supportHeightAt(x: number, z: number, maxY: number): number {
    let height = this.groundBaseAt(x, z);
    for (const chunk of this.chunks) {
      if (this.broken.has(chunk.id)) continue;
      if (Math.abs(x - chunk.center[0]) > chunk.halfExtents[0] || Math.abs(z - chunk.center[2]) > chunk.halfExtents[2]) {
        continue;
      }
      const top = chunk.center[1] + chunk.halfExtents[1];
      if (top <= maxY + 0.05 && top > height) height = top;
    }
    return height;
  }

  /** Advance the room by one authoritative tick and broadcast snapshots. */
  step(): void {
    this.tick++;
    const dt = TICK_SECONDS;
    const arena = this.mode !== null;
    const clamp = arena ? clampArena : clampWorld;
    this.advanceMatch(dt);

    for (const player of this.players.values()) {
      if (player.dead) {
        player.respawnSec -= dt;
        player.ragdollSec = Math.max(0, player.respawnSec);
        if (player.respawnSec <= 0) this.respawn(player);
        continue;
      }
      if (arena && player.ragdollSec <= 0 && length(player.knockbackVel) === 0) {
        // Standing over open water: the server starts the fall (no hovering clients).
        const position = player.attachment.pos;
        if (!isOverLand(position[0], position[2]) && this.supportHeightAt(position[0], position[2], position[1]) === -Infinity) {
          player.knockbackVel = [0, -0.5, 0];
        }
      }
      if (player.ragdollSec <= 0 && length(player.knockbackVel) === 0) continue;
      const position = player.attachment.pos;
      const velocity = player.knockbackVel;
      velocity[1] -= GRAVITY * dt;
      let next: Vec3 = [position[0] + velocity[0] * dt, position[1] + velocity[1] * dt, position[2] + velocity[2] * dt];
      const ground = this.supportHeightAt(next[0], next[2], position[1]);
      if (next[1] <= ground) {
        next[1] = ground;
        if (velocity[1] < 0) velocity[1] = 0;
        velocity[0] *= 0.82;
        velocity[2] *= 0.82;
      }
      next = clamp(next);
      player.attachment.pos = next;
      player.ragdollSec = Math.max(0, player.ragdollSec - dt);
      const grounded = next[1] <= ground + 1e-3;
      if (player.ragdollSec === 0 && grounded) player.knockbackVel = [0, 0, 0];
    }

    for (const body of this.keyBodies) {
      const support = this.supportHeightAt(body.pos[0], body.pos[2], body.pos[1] - body.halfExtents[1]);
      const bottom = body.pos[1] - body.halfExtents[1];
      if (body.resting && bottom > support + 0.05) body.resting = false; // support was blown away
      if (body.resting) continue;
      body.vel[1] -= GRAVITY * dt;
      body.pos = clamp([
        body.pos[0] + body.vel[0] * dt,
        body.pos[1] + body.vel[1] * dt,
        body.pos[2] + body.vel[2] * dt,
      ]);
      const floor = this.supportHeightAt(body.pos[0], body.pos[2], bottom) + body.halfExtents[1];
      if (body.pos[1] <= floor) {
        body.pos[1] = floor;
        body.vel = [body.vel[0] * 0.6, Math.max(0, -body.vel[1] * 0.2), body.vel[2] * 0.6];
        body.yawRate *= 0.7;
      }
      const yaw = 2 * Math.atan2(body.rot[1], body.rot[3]) + body.yawRate * dt;
      body.rot = yawQuat(yaw);
      if ((length(body.vel) < 0.3 && body.pos[1] <= floor + 1e-3) || body.pos[1] <= ARENA_FLOOR_Y + 1) {
        // Settled, or sunk to the bay floor (rests there until the next round).
        body.vel = [0, 0, 0];
        body.yawRate = 0;
        body.resting = true;
      }
      this.dirty = true;
    }

    if (arena) {
      this.applyDebrisImpacts();
      for (const player of this.players.values()) {
        if (!player.dead && player.attachment.pos[1] < FALL_KO_Y) this.knockOut(player, 'fall');
      }
    }

    this.broadcastSnapshot();
    const nowMs = this.now();
    if (this.dirty && nowMs - this.lastPersistMs >= PERSIST_INTERVAL_MS) void this.persist(false);
    if (!this.anyPlayerActive() && !this.anythingMoving()) this.suspendForHibernation();
  }

  private broadcastSnapshot(): void {
    const ackSeq: Record<string, number> = {};
    const players: SnapshotMessage['players'] = [];
    for (const player of this.players.values()) {
      ackSeq[player.attachment.playerId] = player.attachment.lastSeq;
      players.push({
        id: player.attachment.playerId,
        name: player.attachment.name,
        pos: roundVec(player.attachment.pos),
        yaw: round3(player.attachment.yaw),
        pitch: round3(player.attachment.pitch),
        knockbackVel: roundVec(player.knockbackVel),
        ragdollSec: round3(player.ragdollSec),
        ...(this.mode
          ? {
              team: player.attachment.team,
              kills: player.attachment.kills,
              deaths: player.attachment.deaths,
              hp: Math.ceil(player.attachment.hp),
            }
          : {}),
      });
    }
    const match: SnapshotMessage['match'] =
      this.mode && this.match
        ? {
            mode: this.mode,
            timeLeftSec: Math.ceil(this.match.timeLeftSec),
            teamScores: [this.match.teamScores[0], this.match.teamScores[1]],
            winner: this.match.winner,
          }
        : undefined;
    const keyBodies = this.keyBodies.map((body) => ({
      id: body.id,
      pos: roundVec(body.pos),
      rot: [round3(body.rot[0]), round3(body.rot[1]), round3(body.rot[2]), round3(body.rot[3])] as Quat,
      vel: roundVec(body.vel),
    }));
    const events = this.pendingEvents.slice(0, MAX_EVENTS_PER_SNAPSHOT);
    const deltaPayload = JSON.stringify({
      type: 'snapshot',
      tick: this.tick,
      ackSeq,
      players,
      brokenChunkIds: this.pendingBroken,
      keyBodies,
      events,
      ...(match ? { match } : {}),
    } satisfies ServerNetMessage);
    let fullPayload: string | null = null;
    for (const player of this.players.values()) {
      let payload = deltaPayload;
      if (player.attachment.needsFullSync) {
        fullPayload ??= JSON.stringify({
          type: 'snapshot',
          tick: this.tick,
          ackSeq,
          players,
          brokenChunkIds: [...this.broken].sort((a, b) => a - b),
          keyBodies,
          events,
          ...(match ? { match } : {}),
        } satisfies ServerNetMessage);
        payload = fullPayload;
        player.attachment.needsFullSync = false;
        player.socket.serializeAttachment(player.attachment);
      }
      try {
        player.socket.send(payload);
      } catch {
        void this.removePlayer(player.socket);
      }
    }
    this.pendingBroken = [];
    this.pendingEvents = [];
  }

  private pushEvent(event: RoomEvent): void {
    if (this.pendingEvents.length < MAX_EVENTS_PER_SNAPSHOT) this.pendingEvents.push(event);
  }

  private anyPlayerActive(): boolean {
    const nowMs = this.now();
    for (const player of this.players.values()) {
      if (nowMs - player.lastInputAtMs < IDLE_SUSPEND_MS) return true;
    }
    return false;
  }

  private anythingMoving(): boolean {
    // Pending respawns, a decided round's intermission, and a running warmup keep ticking.
    const match = this.match;
    if (match && (match.winner || (!match.started && this.teamCounts().every((count) => count > 0)))) return true;
    for (const player of this.players.values()) {
      if (player.dead || player.ragdollSec > 0 || length(player.knockbackVel) > 0) return true;
    }
    return this.keyBodies.some((body) => !body.resting);
  }

  // ----- scheduling -------------------------------------------------------

  private ensureTicking(): void {
    if (this.players.size === 0 || this.tickTimer !== null) return;
    this.suspended = false;
    if (this.env.RUMBLE_MANUAL_TICK === '1') return;
    this.nextTickAtMs = this.now() + TICK_SECONDS * 1000;
    const loop = () => {
      this.tickTimer = null;
      this.step();
      if (this.players.size === 0 || this.suspended) {
        this.suspended = false;
        return;
      }
      this.nextTickAtMs += TICK_SECONDS * 1000;
      const delay = Math.max(0, this.nextTickAtMs - this.now());
      this.tickTimer = setTimeout(loop, delay);
    };
    this.tickTimer = setTimeout(loop, TICK_SECONDS * 1000);
    void this.ctx.storage.setAlarm(this.now() + WATCHDOG_ALARM_MS);
  }

  private suspended = false;

  private suspendForHibernation(): void {
    // Persist player positions into socket attachments so a hibernated room wakes intact.
    for (const player of this.players.values()) player.socket.serializeAttachment(player.attachment);
    this.suspended = true;
    this.stopTicking();
    void this.persist(true);
  }

  private stopTicking(): void {
    if (this.tickTimer !== null) {
      clearTimeout(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private async persist(force: boolean): Promise<void> {
    if (!this.dirty && !force) return;
    this.dirty = false;
    this.lastPersistMs = this.now();
    const persisted: PersistedRoom = {
      roomId: this.roomId,
      seed: this.seed,
      tick: this.tick,
      brokenChunkIds: [...this.broken],
      keyBodies: this.keyBodies,
      mode: this.mode,
      match: this.match,
    };
    await this.ctx.storage.put('room', persisted);
    if (force && this.players.size === 0) await this.ctx.storage.deleteAlarm();
  }

  // ----- test / introspection helpers ------------------------------------

  /** Read-only view used by the local smoke test. */
  inspect(): {
    tick: number;
    seed: number;
    brokenCount: number;
    chunkCount: number;
    players: number;
    ticking: boolean;
    mode: MatchMode | null;
    match: MatchRuntime | null;
  } {
    return {
      tick: this.tick,
      seed: this.seed,
      brokenCount: this.broken.size,
      chunkCount: this.chunks.length,
      players: this.players.size,
      ticking: this.tickTimer !== null,
      mode: this.mode,
      match: this.match ? structuredClone(this.match) : null,
    };
  }

  /** Expose the layout so tests (and the client integration) can aim at known chunks. */
  layoutChunks(): readonly GameplayChunk[] {
    return this.chunks;
  }
}

// ---------------------------------------------------------------------------
// Matchmaker Durable Object: hands out seats in sharded room objects.
// ---------------------------------------------------------------------------

/** An open room leaves the queue this long after its last seat was handed out. */
export const MATCHMAKER_ROOM_TTL_MS = 120_000;
const ROOM_ID_PREFIX: Record<MatchMode, string> = { deathmatch_1v1: 'd1', deathmatch_2v2: 'd2', open_chaos: 'oc' };

export interface OpenRoom {
  roomId: string;
  mode: MatchMode;
  maxPlayers: number;
  seats: number;
  teamSeats: [number, number];
  createdAtMs: number;
  lastSeatAtMs: number;
}

interface PersistedMatchmaker {
  open: OpenRoom[];
  roomsMinted: number;
  seatsIssued: number;
}

function mintRoomId(mode: MatchMode): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return `${ROOM_ID_PREFIX[mode]}-${Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('')}`;
}

/**
 * Seat allocator. Requests are tiny and serialized by the object's input gate, so one
 * instance per mode comfortably covers ~10,000 concurrent players (each player asks once per
 * ~3-minute match). It never touches room objects: a seat is a room id plus a team, and
 * every room is its own `RumbleRoomDO`, so gameplay load never concentrates here.
 */
export class MatchmakerDO {
  private readonly ctx: DurableObjectStateLike;
  private loaded = false;
  private open: OpenRoom[] = [];
  private roomsMinted = 0;
  private seatsIssued = 0;
  /** Overridable clock for tests. */
  now: () => number = () => Date.now();

  constructor(ctx: DurableObjectStateLike, _env: RumbleEnvironment) {
    this.ctx = ctx;
    void ctx.blockConcurrencyWhile(() => this.load());
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    const persisted = await this.ctx.storage.get<PersistedMatchmaker>('matchmaker');
    if (persisted) {
      this.open = persisted.open;
      this.roomsMinted = persisted.roomsMinted;
      this.seatsIssued = persisted.seatsIssued;
    }
    this.loaded = true;
  }

  async fetch(request: Request): Promise<Response> {
    await this.load();
    const url = new URL(request.url);
    this.expireStaleRooms();
    if (url.pathname.endsWith('/stats')) {
      return Response.json({ openRooms: this.open.length, roomsMinted: this.roomsMinted, seatsIssued: this.seatsIssued });
    }
    const mode = url.searchParams.get('mode');
    if (!isMatchMode(mode)) return new Response('Unknown mode', { status: 400 });
    const seat = this.takeSeat(mode);
    await this.ctx.storage.put<PersistedMatchmaker>('matchmaker', {
      open: this.open,
      roomsMinted: this.roomsMinted,
      seatsIssued: this.seatsIssued,
    });
    return Response.json(seat);
  }

  /** Oldest open room of the mode first (fastest pairing); mint a new room when all are full. */
  private takeSeat(mode: MatchMode): MatchmakeResponse {
    const nowMs = this.now();
    let room = this.open.find((candidate) => candidate.mode === mode && candidate.seats < candidate.maxPlayers);
    if (!room) {
      room = {
        roomId: mintRoomId(mode),
        mode,
        maxPlayers: MODE_MAX_PLAYERS[mode],
        seats: 0,
        teamSeats: [0, 0],
        createdAtMs: nowMs,
        lastSeatAtMs: nowMs,
      };
      this.open.push(room);
      this.roomsMinted++;
    }
    const team: 0 | 1 = room.teamSeats[1] < room.teamSeats[0] ? 1 : 0;
    room.seats++;
    room.teamSeats[team]++;
    room.lastSeatAtMs = nowMs;
    this.seatsIssued++;
    if (room.seats >= room.maxPlayers) this.open = this.open.filter((candidate) => candidate !== room);
    const query = new URLSearchParams({ mode, team: String(team) });
    return {
      roomId: room.roomId,
      mode,
      team,
      maxPlayers: room.maxPlayers,
      wsPath: `/room/${room.roomId}?${query.toString()}`,
    };
  }

  private expireStaleRooms(): void {
    const nowMs = this.now();
    this.open = this.open.filter((room) => nowMs - room.lastSeatAtMs < MATCHMAKER_ROOM_TTL_MS);
  }

  /** Read-only view used by the local smoke test. */
  inspect(): { openRooms: OpenRoom[]; roomsMinted: number; seatsIssued: number } {
    return { openRooms: structuredClone(this.open), roomsMinted: this.roomsMinted, seatsIssued: this.seatsIssued };
  }
}

// ---------------------------------------------------------------------------
// Worker entry: CORS, /health, POST /matchmake, and /room/<roomId> WebSocket upgrades.
// ---------------------------------------------------------------------------

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Zero-login browser access: any https://*.pages.dev site (production and preview
 * deployments) and local dev servers are always allowed; ALLOWED_ORIGINS adds more
 * (comma-separated) or "*" for any. Requests without an Origin (curl, server to server)
 * pass, because CORS only constrains browsers.
 */
export function isOriginAllowed(origin: string | null, env: Pick<RumbleEnvironment, 'ALLOWED_ORIGINS'>): boolean {
  if (!origin) return true;
  const listed = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (listed.includes('*') || listed.includes(origin)) return true;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol === 'https:' && parsed.hostname.endsWith('.pages.dev')) return true;
  return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && LOCAL_HOSTNAMES.has(parsed.hostname);
}

export function corsHeaders(origin: string): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function withCors(response: Response, origin: string | null): Response {
  if (!origin) return response;
  const wrapped = new Response(response.body, response);
  for (const [name, value] of Object.entries(corsHeaders(origin))) wrapped.headers.set(name, value);
  return wrapped;
}

function matchmakerShard(env: RumbleEnvironment): number {
  const shards = Math.max(1, Math.min(64, Math.floor(Number(env.MATCHMAKER_SHARDS ?? '1')) || 1));
  return shards === 1 ? 0 : Math.floor(Math.random() * shards);
}

export default {
  async fetch(request: Request, env: RumbleEnvironment): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');
    if (!isOriginAllowed(origin, env)) return new Response('Origin not allowed', { status: 403 });
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: origin ? corsHeaders(origin) : {} });
    }
    if (url.pathname === '/health') {
      return withCors(
        Response.json({ ok: true, service: 'rumble-pvp', tickHz: TICK_HZ, maxPlayers: MAX_PLAYERS, modes: MATCH_MODES }),
        origin,
      );
    }
    if (url.pathname === '/matchmake' || url.pathname === '/matchmake/') {
      if (request.method !== 'POST') {
        return withCors(new Response('Use POST', { status: 405, headers: { Allow: 'POST, OPTIONS' } }), origin);
      }
      const mode = url.searchParams.get('mode');
      if (!isMatchMode(mode)) {
        return withCors(new Response(`mode must be one of ${MATCH_MODES.join(', ')}`, { status: 400 }), origin);
      }
      if (!env.MATCHMAKER) return withCors(new Response('Matchmaker not bound', { status: 503 }), origin);
      const stub = env.MATCHMAKER.get(env.MATCHMAKER.idFromName(`matchmaker-${mode}-${matchmakerShard(env)}`));
      const response = await stub.fetch(
        new Request(`https://matchmaker.internal/matchmake?mode=${mode}`, { method: 'POST' }),
      );
      return withCors(response, origin);
    }
    const match = /^\/room\/([^/]+)\/?$/.exec(url.pathname);
    if (!match) return withCors(new Response('Not found', { status: 404 }), origin);
    const roomId = sanitizeRoomId(decodeURIComponent(match[1]));
    if (!roomId) return withCors(new Response('Invalid room id', { status: 400 }), origin);

    const stub = env.RUMBLE_ROOM.get(env.RUMBLE_ROOM.idFromName(roomId));
    const forwarded = new Request(request.url, request);
    forwarded.headers.set('X-Rumble-Room', roomId);
    const response = await stub.fetch(forwarded);
    // A 101 upgrade carries the socket and must pass through untouched.
    return response.status === 101 || request.headers.get('Upgrade') ? response : withCors(response, origin);
  },
};
