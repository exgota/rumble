/**
 * Rumble PvP client adapter for the Cloudflare Durable Object room server (worker/).
 *
 * - Optional: solo offline mode is the default. `RumblePvpClient.fromLocation()` returns
 *   null unless the page URL carries `?room=<id>` (and optionally `?server=https://...`), so a
 *   static pages.dev build boots with zero server dependency and makes no network calls.
 * - Zero-login quick match: `requestMatchmake()` asks the worker's `POST /matchmake` for a
 *   seat (room id + team) and `RumblePvpClient.joinMatchmade()` connects to it. The worker
 *   allows any https://*.pages.dev origin, so a free Pages site can call it directly.
 * - Deathmatch state: `match` (clock, team scores, winner), `scoreboard` (team, kills,
 *   deaths, HP per player), `localPlayer`, and a bounded knockout feed (`koFeed`,
 *   `drainKnockouts()`).
 * - Client-side prediction: the local sim moves the player immediately; every input is kept
 *   in an unacknowledged buffer until the server's `ackSeq` covers it.
 * - Server reconciliation: on each snapshot the client compares the authoritative position
 *   with what it predicted at the acked sequence, and re-bases the unacked inputs on top of
 *   the server's answer when they disagree (knockback, ragdoll, anti-teleport clamp).
 * - Entity interpolation: remote players and key bodies render ~75 ms in the past between
 *   two buffered snapshots, so 20 Hz network updates look smooth at 120-240 fps.
 * - Replay hash helpers: `encodeReplayHash` / `decodeReplayHash` pack a seed plus an input
 *   log into a URL-safe `#replay=` fragment.
 */

import type {
  ClientNetMessage,
  MatchMode,
  MatchmakeResponse,
  PlayerInputState,
  Quat,
  ServerNetMessage,
  ToolId,
  Vec3,
} from '../shared/contracts';

export type SnapshotMessage = Extract<ServerNetMessage, { type: 'snapshot' }>;
export type WelcomeMessage = Extract<ServerNetMessage, { type: 'welcome' }>;
export type NetEvent = SnapshotMessage['events'][number];
export type PvpConnectionStatus = 'offline' | 'connecting' | 'online' | 'closed';
export type MatchState = NonNullable<SnapshotMessage['match']>;
export type SnapshotPlayer = SnapshotMessage['players'][number];

/** One row of the deathmatch scoreboard. */
export interface ScoreboardEntry {
  id: string;
  name: string;
  team: 0 | 1;
  kills: number;
  deaths: number;
  hp: number;
  isLocal: boolean;
}

/** A knockout, resolved to player names for a kill feed. */
export interface KnockoutEntry {
  tick: number;
  victimId: string;
  victimName: string;
  /** Absent when the victim fell on their own. */
  actorId?: string;
  actorName?: string;
  cause: 'blast' | 'debris' | 'fall';
  pos: Vec3;
}

declare global {
  interface ImportMetaEnv {
    /** Build-time default room server, e.g. https://rumble-pvp.<account>.workers.dev */
    readonly VITE_RUMBLE_PVP_SERVER?: string;
  }
  interface ImportMeta {
    readonly env: ImportMetaEnv;
  }
}

export const SERVER_TICK_MS = 50; // worker TICK_HZ = 20
export const DEFAULT_INTERPOLATION_DELAY_MS = 75;
export const DEFAULT_INPUT_RATE_HZ = 20;
const RECONCILE_THRESHOLD_M = 0.25;
const MAX_PENDING_INPUTS = 256;
const MAX_BUFFERED_SNAPSHOTS = 32;
const MAX_EXTRAPOLATION_MS = 100;
const MAX_KO_FEED = 8;
const KO_CAUSES: KnockoutEntry['cause'][] = ['blast', 'debris', 'fall'];

export interface PvpClientOptions {
  /** Full WebSocket URL, e.g. wss://rumble-pvp.example.workers.dev/room/abc */
  url: string;
  roomId: string;
  playerName: string;
  /** Matchmade rule set and seat; omitted for private code rooms. */
  mode?: MatchMode;
  team?: 0 | 1;
  interpolationDelayMs?: number;
  /** Test hook: alternative WebSocket constructor. */
  webSocketFactory?: (url: string) => WebSocket;
  /** Test hook: monotonic clock in milliseconds. */
  now?: () => number;
}

export interface PvpLocationConfig {
  url: string;
  roomId: string;
}

export interface RemotePlayerView {
  id: string;
  name: string;
  pos: Vec3;
  yaw: number;
  pitch: number;
  ragdollSec: number;
  knockbackVel: Vec3;
  /** Matchmade rooms only. */
  team?: 0 | 1;
  hp?: number;
}

export interface KeyBodyView {
  id: number;
  pos: Vec3;
  rot: Quat;
  vel: Vec3;
}

export interface LocalCorrection {
  /** Where the local player should be now: server position + replayed unacked movement. */
  pos: Vec3;
  /** Offset applied (corrected - previously predicted). Feed into visual error smoothing. */
  offset: Vec3;
  /** Server currently owns the local body (knockback / ragdoll in flight). */
  serverOwned: boolean;
  knockbackVel: Vec3;
  ragdollSec: number;
}

interface PendingInput {
  seq: number;
  pos: Vec3;
}

interface TimedSample<T> {
  serverTimeMs: number;
  value: T;
}

// ---------------------------------------------------------------------------
// URL configuration (solo by default)
// ---------------------------------------------------------------------------

const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
const SERVER_URL_PATTERN = /^(https?|wss?):\/\/[^\s/?#]+(\/[^\s?#]*)?$/i;
/** `wrangler dev` default port, used when the page itself is served from localhost. */
export const LOCAL_WORKER_PORT = 8787;
const MATCH_MODES: readonly MatchMode[] = ['deathmatch_1v1', 'deathmatch_2v2', 'open_chaos'];

type LocationLike = Pick<Location, 'search' | 'protocol' | 'host'> & { hostname?: string };

function buildTimeServer(): string {
  try {
    return import.meta.env?.VITE_RUMBLE_PVP_SERVER ?? '';
  } catch {
    return '';
  }
}

/**
 * The room server's HTTP(S) base URL, no trailing slash. In order: `?server=` on the page
 * URL (http(s) or ws(s) accepted), the build-time `VITE_RUMBLE_PVP_SERVER`, the local
 * `wrangler dev` port when the page runs on localhost, else the page's own origin.
 */
export function resolvePvpServerBaseUrl(location: LocationLike, fallback: string = buildTimeServer()): string {
  const requested = new URLSearchParams(location.search).get('server');
  const configured = requested && SERVER_URL_PATTERN.test(requested) ? requested : fallback;
  if (configured && SERVER_URL_PATTERN.test(configured)) return toHttpBase(configured);
  const hostname = location.hostname ?? location.host.replace(/:\d+$/, '');
  if (hostname === 'localhost' || hostname === '127.0.0.1') return `http://${hostname}:${LOCAL_WORKER_PORT}`;
  return `${location.protocol === 'https:' ? 'https' : 'http'}://${location.host}`;
}

/** ws(s) -> http(s); strips trailing slashes. */
export function toHttpBase(url: string): string {
  return url.replace(/^ws(s?):/i, 'http$1:').replace(/\/+$/, '');
}

/** http(s) -> ws(s); strips trailing slashes. */
export function toWebSocketBase(url: string): string {
  return url.replace(/^http(s?):/i, 'ws$1:').replace(/\/+$/, '');
}

/**
 * Reads `?room=<id>` and optional `?server=<url>` from a location. Returns null (solo
 * offline mode) when no valid room is requested. Without `server`, see
 * `resolvePvpServerBaseUrl` for the default.
 */
export function resolvePvpLocation(location: LocationLike): PvpLocationConfig | null {
  const params = new URLSearchParams(location.search);
  const roomId = params.get('room');
  if (!roomId || !ROOM_ID_PATTERN.test(roomId)) return null;
  const base = toWebSocketBase(resolvePvpServerBaseUrl(location));
  return { url: `${base}/room/${encodeURIComponent(roomId)}`, roomId };
}

function isMatchmakeResponse(value: unknown): value is MatchmakeResponse {
  if (!value || typeof value !== 'object') return false;
  const ticket = value as Partial<MatchmakeResponse>;
  return (
    typeof ticket.roomId === 'string' &&
    ROOM_ID_PATTERN.test(ticket.roomId) &&
    MATCH_MODES.includes(ticket.mode as MatchMode) &&
    (ticket.team === 0 || ticket.team === 1) &&
    typeof ticket.maxPlayers === 'number' &&
    typeof ticket.wsPath === 'string' &&
    ticket.wsPath.startsWith('/room/')
  );
}

/**
 * Asks the room server for a seat. No login, no body: `POST <base>/matchmake?mode=<mode>`.
 * The worker fills the oldest open room of the mode or mints a new one. Throws on network
 * failure, a non-2xx answer, or a malformed ticket.
 */
export async function requestMatchmake(
  serverBaseUrl: string,
  mode: MatchMode,
  fetchImplementation: typeof fetch = (input, init) => fetch(input, init),
): Promise<MatchmakeResponse> {
  const base = toHttpBase(serverBaseUrl);
  const response = await fetchImplementation(`${base}/matchmake?mode=${encodeURIComponent(mode)}`, {
    method: 'POST',
    mode: 'cors',
    credentials: 'omit',
  });
  if (!response.ok) throw new Error(`Matchmaking failed (${response.status})`);
  const ticket: unknown = await response.json();
  if (!isMatchmakeResponse(ticket)) throw new Error('Matchmaking returned an invalid ticket');
  return ticket;
}

export function generateRoomId(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

// ---------------------------------------------------------------------------
// Math helpers
// ---------------------------------------------------------------------------

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpVec(a: Vec3, b: Vec3, t: number): Vec3 {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

function lerpAngle(a: number, b: number, t: number): number {
  let delta = (b - a) % (Math.PI * 2);
  if (delta > Math.PI) delta -= Math.PI * 2;
  if (delta < -Math.PI) delta += Math.PI * 2;
  return a + delta * t;
}

function nlerpQuat(a: Quat, b: Quat, t: number): Quat {
  const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const sign = dot < 0 ? -1 : 1;
  const out: Quat = [
    lerp(a[0], b[0] * sign, t),
    lerp(a[1], b[1] * sign, t),
    lerp(a[2], b[2] * sign, t),
    lerp(a[3], b[3] * sign, t),
  ];
  const norm = Math.hypot(out[0], out[1], out[2], out[3]) || 1;
  return [out[0] / norm, out[1] / norm, out[2] / norm, out[3] / norm];
}

/**
 * Finds the two samples bracketing `renderTimeMs` and returns them with the blend factor.
 * Past the newest sample it extrapolates for at most MAX_EXTRAPOLATION_MS.
 */
function bracket<T>(samples: TimedSample<T>[], renderTimeMs: number): { a: T; b: T; t: number } | null {
  if (samples.length === 0) return null;
  if (samples.length === 1 || renderTimeMs <= samples[0].serverTimeMs) {
    return { a: samples[0].value, b: samples[0].value, t: 0 };
  }
  for (let index = samples.length - 1; index > 0; index--) {
    const older = samples[index - 1];
    const newer = samples[index];
    if (renderTimeMs >= older.serverTimeMs && renderTimeMs <= newer.serverTimeMs) {
      const span = newer.serverTimeMs - older.serverTimeMs || 1;
      return { a: older.value, b: newer.value, t: (renderTimeMs - older.serverTimeMs) / span };
    }
  }
  const older = samples[samples.length - 2];
  const newer = samples[samples.length - 1];
  const span = newer.serverTimeMs - older.serverTimeMs || 1;
  const overshoot = Math.min(renderTimeMs - newer.serverTimeMs, MAX_EXTRAPOLATION_MS);
  return { a: older.value, b: newer.value, t: 1 + overshoot / span };
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export class RumblePvpClient {
  readonly roomId: string;
  readonly url: string;
  status: PvpConnectionStatus = 'offline';
  playerId: string | null = null;
  seed: number | null = null;
  latestServerTick = 0;
  /** Smoothed round-trip estimate from input send time to its ack, in milliseconds. */
  roundTripMs = 0;
  /** Matchmade rule set (from the ticket, confirmed by the welcome); null in code rooms. */
  mode: MatchMode | null;
  /** Local player's team, as the server assigned it. */
  team: 0 | 1 | null;
  /** Latest authoritative match clock and score; null outside deathmatch rooms. */
  match: MatchState | null = null;
  /** Latest per-player team, kills, deaths and HP, sorted by team then kills. */
  scoreboard: ScoreboardEntry[] = [];
  /** Most recent knockouts, newest last (bounded). */
  readonly koFeed: KnockoutEntry[] = [];

  private readonly playerName: string;
  private readonly interpolationDelayMs: number;
  private readonly webSocketFactory: (url: string) => WebSocket;
  private readonly now: () => number;
  private socket: WebSocket | null = null;
  private nextSeq = 1;
  private pending: PendingInput[] = [];
  private sentAtBySeq = new Map<number, number>();
  private lastPredicted: Vec3 | null = null;
  private correction: LocalCorrection | null = null;
  private serverClockOffsetMs: number | null = null;
  private remoteSamples = new Map<string, TimedSample<RemotePlayerView>[]>();
  private keyBodySamples = new Map<number, TimedSample<KeyBodyView>[]>();
  private brokenChunks = new Set<number>();
  private events: NetEvent[] = [];
  private welcomeResolvers: Array<(welcome: WelcomeMessage) => void> = [];
  private welcomeRejectors: Array<(error: Error) => void> = [];
  private listeners = new Set<(snapshot: SnapshotMessage) => void>();
  private pendingKnockouts: KnockoutEntry[] = [];
  private namesById = new Map<string, string>();

  constructor(options: PvpClientOptions) {
    this.url = options.url;
    this.roomId = options.roomId;
    this.playerName = options.playerName;
    this.mode = options.mode ?? null;
    this.team = options.team ?? null;
    this.interpolationDelayMs = options.interpolationDelayMs ?? DEFAULT_INTERPOLATION_DELAY_MS;
    this.webSocketFactory = options.webSocketFactory ?? ((url) => new WebSocket(url));
    this.now = options.now ?? (() => performance.now());
  }

  /** Returns a client when the URL requests a room, else null (solo offline mode). */
  static fromLocation(
    playerName: string,
    location: Pick<Location, 'search' | 'protocol' | 'host'> = window.location,
  ): RumblePvpClient | null {
    const config = resolvePvpLocation(location);
    return config ? new RumblePvpClient({ ...config, playerName }) : null;
  }

  /**
   * Zero-login quick match: gets a seat from `POST /matchmake`, opens the room socket, and
   * resolves once the server's welcome arrives. Rejects if matchmaking or the connection
   * fails (the caller stays in solo mode).
   */
  static async joinMatchmade(
    serverBaseUrl: string,
    mode: MatchMode,
    playerName: string,
    options: Partial<Omit<PvpClientOptions, 'url' | 'roomId' | 'playerName' | 'mode' | 'team'>> & {
      fetchImplementation?: typeof fetch;
    } = {},
  ): Promise<RumblePvpClient> {
    const { fetchImplementation, ...clientOptions } = options;
    const ticket = await requestMatchmake(serverBaseUrl, mode, fetchImplementation);
    const client = RumblePvpClient.fromTicket(serverBaseUrl, ticket, playerName, clientOptions);
    await client.connect();
    return client;
  }

  /** Builds (does not connect) a client for a matchmaking ticket. */
  static fromTicket(
    serverBaseUrl: string,
    ticket: MatchmakeResponse,
    playerName: string,
    options: Partial<Omit<PvpClientOptions, 'url' | 'roomId' | 'playerName' | 'mode' | 'team'>> = {},
  ): RumblePvpClient {
    return new RumblePvpClient({
      ...options,
      url: `${toWebSocketBase(serverBaseUrl)}${ticket.wsPath}`,
      roomId: ticket.roomId,
      playerName,
      mode: ticket.mode,
      team: ticket.team,
    });
  }

  /** The local player's scoreboard row (HP, kills, deaths), once a snapshot has arrived. */
  get localPlayer(): ScoreboardEntry | null {
    return this.scoreboard.find((entry) => entry.isLocal) ?? null;
  }

  get isOnline(): boolean {
    return this.status === 'online';
  }

  connect(): Promise<WelcomeMessage> {
    if (this.socket) {
      return new Promise((resolve, reject) => {
        this.welcomeResolvers.push(resolve);
        this.welcomeRejectors.push(reject);
      });
    }
    this.status = 'connecting';
    const socket = this.webSocketFactory(this.url);
    this.socket = socket;
    socket.addEventListener('open', () => {
      this.send({
        type: 'join',
        roomId: this.roomId,
        playerName: this.playerName,
        ...(this.mode ? { mode: this.mode } : {}),
        ...(this.team !== null ? { team: this.team } : {}),
      });
    });
    socket.addEventListener('message', (event: MessageEvent) => {
      if (typeof event.data === 'string') this.receive(event.data);
    });
    socket.addEventListener('close', (event: CloseEvent) => {
      this.status = 'closed';
      this.socket = null;
      const error = new Error(`PvP socket closed (${event.code}${event.reason ? `: ${event.reason}` : ''})`);
      for (const reject of this.welcomeRejectors) reject(error);
      this.welcomeResolvers = [];
      this.welcomeRejectors = [];
    });
    return new Promise((resolve, reject) => {
      this.welcomeResolvers.push(resolve);
      this.welcomeRejectors.push(reject);
    });
  }

  close(): void {
    this.socket?.close(1000, 'client closed');
    this.socket = null;
    this.status = 'closed';
  }

  onSnapshot(listener: (snapshot: SnapshotMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Record the local sim's predicted position for this frame's input and send it.
   * Call at DEFAULT_INPUT_RATE_HZ (or on fire). Returns the sequence number used.
   */
  sendInput(
    input: Pick<PlayerInputState, 'yaw' | 'pitch' | 'selectedTool'>,
    predictedPos: Vec3,
    localTick: number,
    fire?: { origin: Vec3; dir: Vec3 },
  ): number {
    const seq = this.nextSeq++;
    const pos: Vec3 = [predictedPos[0], predictedPos[1], predictedPos[2]];
    this.pending.push({ seq, pos });
    if (this.pending.length > MAX_PENDING_INPUTS) this.pending.splice(0, this.pending.length - MAX_PENDING_INPUTS);
    this.sentAtBySeq.set(seq, this.now());
    this.lastPredicted = pos;
    const message: ClientNetMessage = {
      type: 'input',
      seq,
      tick: localTick,
      pos,
      yaw: input.yaw,
      pitch: input.pitch,
      tool: input.selectedTool as ToolId,
      ...(fire ? { fire } : {}),
    };
    this.send(message);
    return seq;
  }

  requestReset(): void {
    this.send({ type: 'request_reset' });
  }

  /** Pending (unacknowledged) input count. Useful for HUD / debugging. */
  get unacknowledgedInputs(): number {
    return this.pending.length;
  }

  /**
   * The latest reconciliation result, if the server disagreed with prediction since the last
   * call. The game should move the local body to `pos` (and smooth `offset` visually).
   */
  takeCorrection(): LocalCorrection | null {
    const correction = this.correction;
    this.correction = null;
    return correction;
  }

  /** Remote players interpolated ~75 ms in the past. Excludes the local player. */
  sampleRemotePlayers(nowMs: number = this.now()): RemotePlayerView[] {
    const renderTime = this.renderServerTime(nowMs);
    const out: RemotePlayerView[] = [];
    for (const [id, samples] of this.remoteSamples) {
      const pair = bracket(samples, renderTime);
      if (!pair) continue;
      const t = Math.min(pair.t, 1 + MAX_EXTRAPOLATION_MS / SERVER_TICK_MS);
      out.push({
        id,
        name: pair.b.name,
        pos: lerpVec(pair.a.pos, pair.b.pos, t),
        yaw: lerpAngle(pair.a.yaw, pair.b.yaw, Math.min(t, 1)),
        pitch: lerp(pair.a.pitch, pair.b.pitch, Math.min(t, 1)),
        ragdollSec: pair.b.ragdollSec,
        knockbackVel: pair.b.knockbackVel,
        ...(pair.b.team !== undefined ? { team: pair.b.team } : {}),
        ...(pair.b.hp !== undefined ? { hp: pair.b.hp } : {}),
      });
    }
    return out;
  }

  /** Authoritative key bodies (safe, vehicles) interpolated ~75 ms in the past. */
  sampleKeyBodies(nowMs: number = this.now()): KeyBodyView[] {
    const renderTime = this.renderServerTime(nowMs);
    const out: KeyBodyView[] = [];
    for (const [id, samples] of this.keyBodySamples) {
      const pair = bracket(samples, renderTime);
      if (!pair) continue;
      const t = Math.min(pair.t, 1);
      out.push({
        id,
        pos: lerpVec(pair.a.pos, pair.b.pos, pair.t),
        rot: nlerpQuat(pair.a.rot, pair.b.rot, t),
        vel: pair.b.vel,
      });
    }
    return out;
  }

  /** Union of authoritative broken gameplay chunk ids (cleared on room reset). */
  getBrokenChunkIds(): ReadonlySet<number> {
    return this.brokenChunks;
  }

  /** Explosion / knockback / winch / reset / ko / portal events received since the last drain. */
  drainEvents(): NetEvent[] {
    const events = this.events;
    this.events = [];
    return events;
  }

  /** Knockouts received since the last drain (for kill-feed toasts and audio stingers). */
  drainKnockouts(): KnockoutEntry[] {
    const knockouts = this.pendingKnockouts;
    this.pendingKnockouts = [];
    return knockouts;
  }

  // ----- internals ----------------------------------------------------------

  private send(message: ClientNetMessage): void {
    if (this.socket && this.socket.readyState === 1) this.socket.send(JSON.stringify(message));
  }

  private renderServerTime(nowMs: number): number {
    if (this.serverClockOffsetMs === null) return 0;
    return nowMs - this.serverClockOffsetMs - this.interpolationDelayMs;
  }

  /** Exposed for tests: feed one raw server message. */
  receive(raw: string): void {
    let message: ServerNetMessage;
    try {
      message = JSON.parse(raw) as ServerNetMessage;
    } catch {
      return;
    }
    if (message.type === 'welcome') {
      this.playerId = message.playerId;
      this.seed = message.seed;
      this.latestServerTick = message.tick;
      if (message.mode) this.mode = message.mode;
      if (message.team === 0 || message.team === 1) this.team = message.team;
      this.status = 'online';
      for (const resolve of this.welcomeResolvers) resolve(message);
      this.welcomeResolvers = [];
      this.welcomeRejectors = [];
      return;
    }
    if (message.type === 'snapshot') this.applySnapshot(message);
  }

  private applySnapshot(snapshot: SnapshotMessage): void {
    const arrivalMs = this.now();
    const serverTimeMs = snapshot.tick * SERVER_TICK_MS;
    // Clock offset = local arrival - server time; keep the minimum (least-delayed) estimate,
    // slowly relaxed upward so clock drift cannot pin it forever.
    const offset = arrivalMs - serverTimeMs;
    this.serverClockOffsetMs =
      this.serverClockOffsetMs === null ? offset : Math.min(offset, this.serverClockOffsetMs + 0.5);
    this.latestServerTick = Math.max(this.latestServerTick, snapshot.tick);

    for (const event of snapshot.events) {
      if (event.kind === 'reset') this.brokenChunks.clear();
    }
    for (const id of snapshot.brokenChunkIds) this.brokenChunks.add(id);
    if (this.events.length < 256) this.events.push(...snapshot.events);
    this.match = snapshot.match ?? null;
    this.updateScoreboard(snapshot);
    for (const event of snapshot.events) {
      if (event.kind === 'ko' && event.victimId) this.recordKnockout(event, snapshot.tick);
    }

    const seen = new Set<string>();
    for (const player of snapshot.players) {
      seen.add(player.id);
      if (player.id === this.playerId) {
        this.reconcile(player, snapshot.ackSeq[player.id] ?? -1, arrivalMs);
        continue;
      }
      pushSample(this.remoteSamples, player.id, {
        serverTimeMs,
        value: {
          id: player.id,
          name: player.name,
          pos: player.pos,
          yaw: player.yaw,
          pitch: player.pitch,
          ragdollSec: player.ragdollSec,
          knockbackVel: player.knockbackVel,
          ...(player.team !== undefined ? { team: player.team } : {}),
          ...(player.hp !== undefined ? { hp: player.hp } : {}),
        },
      });
    }
    for (const id of this.remoteSamples.keys()) {
      if (!seen.has(id)) this.remoteSamples.delete(id);
    }
    for (const body of snapshot.keyBodies) {
      pushSample(this.keyBodySamples, body.id, { serverTimeMs, value: body });
    }
    for (const listener of this.listeners) listener(snapshot);
  }

  private updateScoreboard(snapshot: SnapshotMessage): void {
    const rows: ScoreboardEntry[] = [];
    for (const player of snapshot.players) {
      this.namesById.set(player.id, player.name);
      if (player.team === undefined) continue; // code rooms carry no match stats
      rows.push({
        id: player.id,
        name: player.name,
        team: player.team,
        kills: player.kills ?? 0,
        deaths: player.deaths ?? 0,
        hp: player.hp ?? 0,
        isLocal: player.id === this.playerId,
      });
    }
    rows.sort((a, b) => a.team - b.team || b.kills - a.kills || a.deaths - b.deaths);
    this.scoreboard = rows;
  }

  private recordKnockout(event: NetEvent, tick: number): void {
    const victimId = event.victimId as string;
    const entry: KnockoutEntry = {
      tick,
      victimId,
      victimName: this.namesById.get(victimId) ?? 'Player',
      cause: KO_CAUSES[event.force] ?? 'blast',
      pos: event.pos,
      ...(event.actorId ? { actorId: event.actorId, actorName: this.namesById.get(event.actorId) ?? 'Player' } : {}),
    };
    this.koFeed.push(entry);
    if (this.koFeed.length > MAX_KO_FEED) this.koFeed.splice(0, this.koFeed.length - MAX_KO_FEED);
    if (this.pendingKnockouts.length < MAX_KO_FEED * 4) this.pendingKnockouts.push(entry);
  }

  private reconcile(
    self: SnapshotMessage['players'][number],
    ackSeq: number,
    arrivalMs: number,
  ): void {
    const sentAt = this.sentAtBySeq.get(ackSeq);
    if (sentAt !== undefined) {
      const sample = arrivalMs - sentAt;
      this.roundTripMs = this.roundTripMs === 0 ? sample : this.roundTripMs * 0.9 + sample * 0.1;
    }
    for (const seq of this.sentAtBySeq.keys()) {
      if (seq <= ackSeq) this.sentAtBySeq.delete(seq);
    }

    let predictedAtAck: Vec3 | null = null;
    let dropCount = 0;
    for (const input of this.pending) {
      if (input.seq > ackSeq) break;
      predictedAtAck = input.pos;
      dropCount++;
    }
    this.pending.splice(0, dropCount);

    const serverOwned = self.ragdollSec > 0 || Math.hypot(...self.knockbackVel) > 0;
    const current = this.lastPredicted;
    if (serverOwned) {
      // The server integrates knockback; drop local movement and follow it exactly.
      this.pending = [];
      this.correction = {
        pos: [...self.pos] as Vec3,
        offset: current ? [self.pos[0] - current[0], self.pos[1] - current[1], self.pos[2] - current[2]] : [0, 0, 0],
        serverOwned: true,
        knockbackVel: self.knockbackVel,
        ragdollSec: self.ragdollSec,
      };
      this.lastPredicted = [...self.pos] as Vec3;
      return;
    }
    if (!predictedAtAck) {
      // Nothing of ours acked yet (or buffer was cleared): adopt the server position once.
      if (!current) {
        this.lastPredicted = [...self.pos] as Vec3;
        this.correction = { pos: [...self.pos] as Vec3, offset: [0, 0, 0], serverOwned: false, knockbackVel: [0, 0, 0], ragdollSec: 0 };
      }
      return;
    }
    const error: Vec3 = [
      self.pos[0] - predictedAtAck[0],
      self.pos[1] - predictedAtAck[1],
      self.pos[2] - predictedAtAck[2],
    ];
    if (Math.hypot(...error) <= RECONCILE_THRESHOLD_M) return;
    // Re-base: unacked inputs keep their relative movement on top of the server's answer.
    for (const input of this.pending) {
      input.pos = [input.pos[0] + error[0], input.pos[1] + error[1], input.pos[2] + error[2]];
    }
    const base = current ?? predictedAtAck;
    const corrected: Vec3 = [base[0] + error[0], base[1] + error[1], base[2] + error[2]];
    this.lastPredicted = corrected;
    this.correction = { pos: corrected, offset: error, serverOwned: false, knockbackVel: [0, 0, 0], ragdollSec: 0 };
  }
}

function pushSample<K, T>(map: Map<K, TimedSample<T>[]>, key: K, sample: TimedSample<T>): void {
  let samples = map.get(key);
  if (!samples) {
    samples = [];
    map.set(key, samples);
  }
  const last = samples[samples.length - 1];
  if (last && last.serverTimeMs >= sample.serverTimeMs) return; // out-of-order guard
  samples.push(sample);
  if (samples.length > MAX_BUFFERED_SNAPSHOTS) samples.shift();
}

// ---------------------------------------------------------------------------
// Deterministic replay URL hash
// ---------------------------------------------------------------------------

export interface ReplayInputFrame {
  tick: number;
  input: PlayerInputState;
}

export interface ReplayLog {
  seed: number;
  frames: ReplayInputFrame[];
}

const REPLAY_VERSION = 'r1';
// Append-only: indices are stored in replay hashes, so new entries go at the end.
const REPLAY_TOOLS: ToolId[] = ['rocket', 'cutter', 'winch', 'vortex', 'sling', 'strike', 'portal'];
const ANGLE_SCALE = 32767 / Math.PI;
const BUTTON_KEYS = [
  'jump',
  'sprint',
  'primaryDown',
  'primaryJustPressed',
  'secondaryDown',
  'secondaryJustPressed',
  'triggerDemolition',
  'triggerTrain',
  'triggerReset',
  'grappleDown', // appended: older hashes decode it as false
] as const;

function wrapAngle(angle: number): number {
  let wrapped = angle % (Math.PI * 2);
  if (wrapped > Math.PI) wrapped -= Math.PI * 2;
  if (wrapped < -Math.PI) wrapped += Math.PI * 2;
  return wrapped;
}

/**
 * Quantizes an input exactly as the replay codec stores it. A sim that records replays
 * should feed `quantizeInput(input)` into its own step so the live run and the replayed run
 * see bit-identical inputs (otherwise the state hash drifts).
 */
export function quantizeInput(input: PlayerInputState): PlayerInputState {
  return decodeInputFields(encodeInputFields(input));
}

interface EncodedInputFields {
  forward: number;
  right: number;
  yaw: number;
  pitch: number;
  buttons: number;
  tool: number;
}

function encodeInputFields(input: PlayerInputState): EncodedInputFields {
  let buttons = 0;
  BUTTON_KEYS.forEach((key, bit) => {
    if (input[key]) buttons |= 1 << bit;
  });
  const toolIndex = REPLAY_TOOLS.indexOf(input.selectedTool);
  return {
    forward: Math.round(Math.max(-1, Math.min(1, input.forward)) * 127),
    right: Math.round(Math.max(-1, Math.min(1, input.right)) * 127),
    yaw: Math.round(wrapAngle(input.yaw) * ANGLE_SCALE),
    pitch: Math.round(wrapAngle(input.pitch) * ANGLE_SCALE),
    buttons,
    tool: toolIndex < 0 ? 0 : toolIndex,
  };
}

function decodeInputFields(fields: EncodedInputFields): PlayerInputState {
  const input = {
    forward: fields.forward / 127,
    right: fields.right / 127,
    yaw: fields.yaw / ANGLE_SCALE,
    pitch: fields.pitch / ANGLE_SCALE,
    selectedTool: REPLAY_TOOLS[fields.tool] ?? 'rocket',
  } as PlayerInputState;
  BUTTON_KEYS.forEach((key, bit) => {
    input[key] = (fields.buttons & (1 << bit)) !== 0;
  });
  return input;
}

class ByteWriter {
  private bytes: number[] = [];
  varUint(value: number): void {
    let remaining = Math.max(0, Math.floor(value));
    do {
      let byte = remaining % 128;
      remaining = Math.floor(remaining / 128);
      if (remaining > 0) byte |= 0x80;
      this.bytes.push(byte);
    } while (remaining > 0);
  }
  varInt(value: number): void {
    this.varUint(value >= 0 ? value * 2 : -value * 2 - 1); // zigzag
  }
  finish(): Uint8Array {
    return Uint8Array.from(this.bytes);
  }
}

class ByteReader {
  private offset = 0;
  private readonly bytes: Uint8Array;
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }
  get done(): boolean {
    return this.offset >= this.bytes.length;
  }
  varUint(): number {
    let result = 0;
    let multiplier = 1;
    for (let guard = 0; guard < 8; guard++) {
      if (this.offset >= this.bytes.length) throw new Error('truncated replay');
      const byte = this.bytes[this.offset++];
      result += (byte & 0x7f) * multiplier;
      if ((byte & 0x80) === 0) return result;
      multiplier *= 128;
    }
    throw new Error('varint too long');
  }
  varInt(): number {
    const raw = this.varUint();
    return raw % 2 === 0 ? raw / 2 : -(raw + 1) / 2;
  }
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.length; index++) binary += String.fromCharCode(bytes[index]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((text.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/**
 * Encodes `{ seed, frames }` as `#replay=r1.<seed36>.<base64url>`. Frames are stored as
 * tick deltas plus field deltas against the previous frame, with run-length collapsing of
 * identical consecutive inputs, so a 60 Hz idle stretch costs ~2 bytes total.
 */
export function encodeReplayHash(log: ReplayLog): string {
  const writer = new ByteWriter();
  const frames = [...log.frames].sort((a, b) => a.tick - b.tick);
  writer.varUint(frames.length === 0 ? 0 : frames[0].tick);
  let previous: EncodedInputFields = { forward: 0, right: 0, yaw: 0, pitch: 0, buttons: 0, tool: 0 };
  let previousTick = frames.length === 0 ? 0 : frames[0].tick;
  let index = 0;
  const records: Array<{ tickDelta: number; fields: EncodedInputFields; repeat: number }> = [];
  while (index < frames.length) {
    const fields = encodeInputFields(frames[index].input);
    const tickDelta = frames[index].tick - previousTick;
    let repeat = 0;
    // Collapse following frames that are identical and exactly one tick apart.
    while (
      index + repeat + 1 < frames.length &&
      frames[index + repeat + 1].tick === frames[index + repeat].tick + 1 &&
      sameFields(encodeInputFields(frames[index + repeat + 1].input), fields)
    ) {
      repeat++;
    }
    records.push({ tickDelta, fields, repeat });
    previousTick = frames[index + repeat].tick;
    index += repeat + 1;
  }
  writer.varUint(records.length);
  for (const record of records) {
    writer.varUint(record.tickDelta);
    writer.varUint(record.repeat);
    writer.varInt(record.fields.forward - previous.forward);
    writer.varInt(record.fields.right - previous.right);
    writer.varInt(record.fields.yaw - previous.yaw);
    writer.varInt(record.fields.pitch - previous.pitch);
    writer.varUint(record.fields.buttons);
    writer.varUint(record.fields.tool);
    previous = record.fields;
  }
  const seed = Math.max(0, Math.floor(log.seed)) >>> 0;
  return `#replay=${REPLAY_VERSION}.${seed.toString(36)}.${toBase64Url(writer.finish())}`;
}

/** Decodes a `#replay=...` hash (with or without the leading '#'). Returns null if invalid. */
export function decodeReplayHash(hash: string): ReplayLog | null {
  const match = /^#?replay=([a-z0-9]+)\.([0-9a-z]+)\.([A-Za-z0-9_-]*)$/.exec(hash.trim());
  if (!match || match[1] !== REPLAY_VERSION) return null;
  const seed = parseInt(match[2], 36);
  if (!Number.isFinite(seed)) return null;
  try {
    const reader = new ByteReader(fromBase64Url(match[3]));
    const firstTick = reader.varUint();
    const recordCount = reader.varUint();
    if (recordCount > 1_000_000) return null;
    const frames: ReplayInputFrame[] = [];
    let previous: EncodedInputFields = { forward: 0, right: 0, yaw: 0, pitch: 0, buttons: 0, tool: 0 };
    let tick = firstTick;
    for (let record = 0; record < recordCount; record++) {
      tick += reader.varUint();
      const repeat = reader.varUint();
      const fields: EncodedInputFields = {
        forward: previous.forward + reader.varInt(),
        right: previous.right + reader.varInt(),
        yaw: previous.yaw + reader.varInt(),
        pitch: previous.pitch + reader.varInt(),
        buttons: reader.varUint(),
        tool: reader.varUint(),
      };
      if (frames.length + repeat + 1 > 2_000_000) return null;
      for (let copy = 0; copy <= repeat; copy++) {
        frames.push({ tick: tick + copy, input: decodeInputFields(fields) });
      }
      tick += repeat;
      previous = fields;
    }
    if (!reader.done) return null;
    return { seed, frames };
  } catch {
    return null;
  }
}

function sameFields(a: EncodedInputFields, b: EncodedInputFields): boolean {
  return (
    a.forward === b.forward &&
    a.right === b.right &&
    a.yaw === b.yaw &&
    a.pitch === b.pitch &&
    a.buttons === b.buttons &&
    a.tool === b.tool
  );
}
