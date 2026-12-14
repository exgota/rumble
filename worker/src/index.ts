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
 *
 * Zero runtime dependencies. This file uses only erasable TypeScript syntax, so Node can
 * import it directly for the local smoke test (`node worker/verify_worker.mjs`).
 */

import type { ClientNetMessage, Quat, ServerNetMessage, ToolId, Vec3 } from '../../src/shared/contracts';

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
  ALLOWED_ORIGINS?: string;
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
}

/** Persistent per-tool cooldowns (fixes Aftershock's slot-switch cooldown bypass). */
export const TOOL_SPECIFICATIONS: Record<ToolId, ToolSpecification> = {
  rocket: { cooldownSec: 0.8, radius: 6, force: 22, range: FIRE_RANGE, breaksChunks: true },
  cutter: { cooldownSec: 0.35, radius: 2.5, force: 6, range: 40, breaksChunks: true },
  winch: { cooldownSec: 1.5, radius: 6, force: 14, range: 80, breaksChunks: false },
  vortex: { cooldownSec: 4, radius: 10, force: 30, range: FIRE_RANGE, breaksChunks: true },
  sling: { cooldownSec: 2, radius: 4, force: 35, range: 60, breaksChunks: false },
  strike: { cooldownSec: 8, radius: 12, force: 40, range: 300, breaksChunks: true },
  portal: { cooldownSec: 0.4, radius: 3, force: 0, range: FIRE_RANGE, breaksChunks: false },
};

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
}

interface PlayerRuntime {
  socket: HibernatableWebSocket;
  attachment: PlayerAttachment;
  knockbackVel: Vec3;
  ragdollSec: number;
  lastInputAtMs: number;
  cooldownReadyAtMs: Record<ToolId, number>;
}

interface PersistedRoom {
  roomId: string;
  seed: number;
  tick: number;
  brokenChunkIds: number[];
  keyBodies: KeyBodyState[];
}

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
    } else {
      this.seed = (crypto.getRandomValues(new Uint32Array(1))[0] % 2_000_000_000) + 1;
      this.applyLayout(this.seed);
    }
    // Rebuild players from hibernated sockets (attachments survive hibernation).
    for (const socket of this.ctx.getWebSockets()) {
      const attachment = socket.deserializeAttachment() as PlayerAttachment | null;
      if (attachment && attachment.joined) {
        this.players.set(socket, this.createRuntime(socket, attachment));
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
      return Response.json({ roomId: this.roomId, players: this.players.size, tick: this.tick, seed: this.seed });
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    const attachment: PlayerAttachment = {
      playerId: randomPlayerId(),
      name: 'Player',
      joined: false,
      needsFullSync: true,
      pos: [0, 0, 10],
      yaw: 0,
      pitch: 0,
      lastSeq: -1,
    };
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
    if (this.players.size >= MAX_PLAYERS) {
      socket.close(4001, 'room full');
      return;
    }
    const attachment = (socket.deserializeAttachment() as PlayerAttachment | null) ?? {
      playerId: randomPlayerId(),
      name: 'Player',
      joined: false,
      needsFullSync: true,
      pos: [0, 0, 10],
      yaw: 0,
      pitch: 0,
      lastSeq: -1,
    };
    attachment.name = sanitizeName(message.playerName);
    attachment.joined = true;
    attachment.needsFullSync = true;
    const spawnAngle = (this.players.size / MAX_PLAYERS) * Math.PI * 2;
    attachment.pos = [Math.cos(spawnAngle) * 12, 0, 10 + Math.sin(spawnAngle) * 12];
    socket.serializeAttachment(attachment);
    this.players.set(socket, this.createRuntime(socket, attachment));
    const welcome: ServerNetMessage = {
      type: 'welcome',
      playerId: attachment.playerId,
      seed: this.seed,
      tick: this.tick,
      roomId: this.roomId,
    };
    socket.send(JSON.stringify(welcome));
    this.ensureTicking();
  }

  private handleInput(player: PlayerRuntime, message: Extract<ClientNetMessage, { type: 'input' }>): void {
    if (!isFiniteNumber(message.seq) || message.seq <= player.attachment.lastSeq) return;
    if (!isVec3(message.pos) || !isFiniteNumber(message.yaw) || !isFiniteNumber(message.pitch)) return;
    if (!TOOL_IDS.includes(message.tool)) return;
    const previousSeq = player.attachment.lastSeq;
    player.attachment.lastSeq = Math.floor(message.seq);
    player.attachment.yaw = message.yaw;
    player.attachment.pitch = Math.max(-1.55, Math.min(1.55, message.pitch));

    // While knocked back / ragdolled the server owns the position; otherwise accept the
    // client's predicted position within a speed budget (anti-teleport clamp).
    if (player.ragdollSec <= 0 && length(player.knockbackVel) === 0) {
      const seqGap = previousSeq < 0 ? 1 : Math.max(1, Math.min(10, message.seq - previousSeq));
      const budget = PLAYER_MAX_SPEED * TICK_SECONDS * seqGap * 1.5 + PLAYER_SPEED_SLACK;
      const delta = sub(message.pos, player.attachment.pos);
      const distance = length(delta);
      const scale = previousSeq < 0 || distance <= budget ? 1 : budget / distance;
      player.attachment.pos = clampWorld([
        player.attachment.pos[0] + delta[0] * scale,
        player.attachment.pos[1] + delta[1] * scale,
        player.attachment.pos[2] + delta[2] * scale,
      ]);
    }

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

    if (tool === 'winch') {
      this.applyWinch(origin, center, spec);
      this.pushEvent({ kind: 'winch', pos: roundVec(center), force: spec.force });
      return;
    }
    this.pushEvent({ kind: 'explosion', pos: roundVec(center), force: spec.force });
    if (spec.breaksChunks) this.breakChunksNear(center, spec.radius);
    this.applyBlast(player, tool, center, direction, spec);
  }

  private handleReset(): void {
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
    for (const player of this.players.values()) {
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
      this.pushEvent({ kind: 'knockback', pos: roundVec(player.attachment.pos), force: round3(magnitude) });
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
    }
  }

  private applyWinch(origin: Vec3, anchor: Vec3, spec: ToolSpecification): void {
    for (const body of this.keyBodies) {
      const offset = sub(body.pos, anchor);
      if (length(offset) > spec.radius) continue;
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

  /** Highest intact chunk top under (x, z) that is at or below `maxY`. */
  private supportHeightAt(x: number, z: number, maxY: number): number {
    let height = 0;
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

    for (const player of this.players.values()) {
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
      next = clampWorld(next);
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
      body.pos = clampWorld([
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
      if (length(body.vel) < 0.3 && body.pos[1] <= floor + 1e-3) {
        body.vel = [0, 0, 0];
        body.yawRate = 0;
        body.resting = true;
      }
      this.dirty = true;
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
      });
    }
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
    for (const player of this.players.values()) {
      if (player.ragdollSec > 0 || length(player.knockbackVel) > 0) return true;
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
    };
    await this.ctx.storage.put('room', persisted);
    if (force && this.players.size === 0) await this.ctx.storage.deleteAlarm();
  }

  // ----- test / introspection helpers ------------------------------------

  /** Read-only view used by the local smoke test. */
  inspect(): { tick: number; seed: number; brokenCount: number; chunkCount: number; players: number; ticking: boolean } {
    return {
      tick: this.tick,
      seed: this.seed,
      brokenCount: this.broken.size,
      chunkCount: this.chunks.length,
      players: this.players.size,
      ticking: this.tickTimer !== null,
    };
  }

  /** Expose the layout so tests (and the client integration) can aim at known chunks. */
  layoutChunks(): readonly GameplayChunk[] {
    return this.chunks;
  }
}

// ---------------------------------------------------------------------------
// Worker entry: routes /room/<roomId> to the room's Durable Object.
// ---------------------------------------------------------------------------

export default {
  async fetch(request: Request, env: RumbleEnvironment): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/health') {
      return Response.json({ ok: true, service: 'rumble-pvp', tickHz: TICK_HZ, maxPlayers: MAX_PLAYERS });
    }
    const match = /^\/room\/([^/]+)\/?$/.exec(url.pathname);
    if (!match) return new Response('Not found', { status: 404 });
    const roomId = sanitizeRoomId(decodeURIComponent(match[1]));
    if (!roomId) return new Response('Invalid room id', { status: 400 });

    const allowed = (env.ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);
    const origin = request.headers.get('Origin');
    if (allowed.length > 0 && origin && !allowed.includes(origin)) {
      return new Response('Origin not allowed', { status: 403 });
    }

    const stub = env.RUMBLE_ROOM.get(env.RUMBLE_ROOM.idFromName(roomId));
    const forwarded = new Request(request.url, request);
    forwarded.headers.set('X-Rumble-Room', roomId);
    return stub.fetch(forwarded);
  },
};
