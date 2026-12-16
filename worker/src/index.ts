/**
 * Rumble v4 match server for Cloudflare Workers Paid ($5/mo): zero login, zero accounts, no
 * external database.
 *
 * - `MatchmakerDO` hands out seats. `POST /api/match/queue?mode=1v1|2v2` fills the oldest open
 *   public room of the mode or mints a new one; `POST /api/match/invite?code=XXXX` routes a
 *   private `?duel=XXXX` link to its own room. Seats a player abandons before the match starts are
 *   released back to the queue by the room.
 * - `RumbleRoomDO` is one match: up to four seats, the 60 Hz room clock, the frozen-spawn
 *   pick-2-of-6 loadout window (30 s, snapping to 5 s once everyone has locked in, the last 3 s
 *   being the shared countdown), KO crediting and scoring to 5 (1v1) or 8 (2v2), 2.5 s respawns,
 *   death-cam loadout swaps, VICTORY / DEFEAT, rematch votes, forfeits, reconnects, and the
 *   ordered blast log that every client replays to stand in the same destroyed city. See
 *   `src/net/v4/wire_protocol.ts` for the authority split.
 * - Hibernatable WebSockets (`ctx.acceptWebSocket` + attachments): a room waiting for players can
 *   hibernate at no duration cost. The 30 Hz loop runs only while a match is under way and at
 *   least one player is connected.
 * - Each browser runs the full simulation of the 75 MB voxel city; the room never loads it, which
 *   keeps every object far inside the 128 MB Durable Object memory limit.
 */
import {
  MATCH_API_SERVICE,
  NET_MODES,
  NET_MODE_SEATS,
  NET_PROTOCOL_VERSION,
  NET_RULES,
  NET_SNAPSHOT_HZ,
  NET_TICK_HZ,
  C4_EVENT_KINDS,
  HITMARKER_KINDS,
  insideCity,
  inviteRoomId,
  isBlastCause,
  isCarveOp,
  isFiniteNumber,
  isInviteCode,
  isKoCause,
  isNetMode,
  isObjectTag,
  isPlayerState,
  isPvpWeapon,
  isVec3,
  quantize,
  seatTeam,
  type BlastWire,
  type ClientMessage,
  type HitWire,
  type MatchWire,
  type NetMode,
  type NetPhase,
  type PlayerStateWire,
  type PortalWire,
  type RosterEntryWire,
  type SeatTicket,
  type ServerMessage,
  type SnapshotPlayerWire,
} from '../../src/net/v4/wire_protocol.ts';
import { DEFAULT_LOADOUT, PVP_WEAPON_IDS, type KoCause, type PlayerLoadout } from '../../src/shared/v4_protocol.ts';

// ---------------------------------------------------------------------------
// Minimal Cloudflare runtime typings (local, so the worker has zero dependencies).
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
  /** Test hook: when "1" the room never schedules its own loop; callers drive `step()`. */
  RUMBLE_MANUAL_TICK?: string;
}

declare const WebSocketPair: { new (): { 0: HibernatableWebSocket; 1: HibernatableWebSocket } };

// ---------------------------------------------------------------------------
// Tunables
// ---------------------------------------------------------------------------

export const ROOM_LOOP_MS = 1000 / NET_SNAPSHOT_HZ;
export const MAX_MESSAGE_BYTES = 8_192;
/** An empty room forgets its match this long after the last player left. */
export const EMPTY_ROOM_RESET_MS = 60_000;
/** An open public room leaves the queue this long after its last seat was handed out. */
export const MATCHMAKER_ROOM_TTL_MS = 120_000;
const SPAWN_PROTECTION_SEC = 1.5;
const MAX_HP = 100;
const MAX_SHIELD = 40;
/** A victim whose validated damage exceeds any pool this long without reporting a KO is KO'd. */
const FORCED_KO_GRACE_SEC = 1;
const MAX_NAME_LENGTH = 16;

const seconds = (ticks: number) => ticks / NET_TICK_HZ;
const ticksOf = (secondsValue: number) => Math.round(secondsValue * NET_TICK_HZ);

function randomToken(length = 24) {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(length)), (byte) => alphabet[byte % alphabet.length]).join('');
}

function sanitizeName(name: unknown, seat: number) {
  const clean = typeof name === 'string' ? name.replace(/[^\w .-]/g, '').trim().slice(0, MAX_NAME_LENGTH) : '';
  return clean || `PLAYER ${seat + 1}`;
}

export function sanitizeRoomId(roomId: string): string | null {
  return /^[A-Za-z0-9_-]{1,64}$/.test(roomId) ? roomId : null;
}

/** A per-second allowance for one kind of message. */
class RateWindow {
  private windowStart = -Infinity;
  private count = 0;
  constructor(private readonly perSecond: number) {}
  allow(nowTick: number) {
    if (nowTick - this.windowStart >= NET_TICK_HZ) {
      this.windowStart = nowTick;
      this.count = 0;
    }
    return ++this.count <= this.perSecond;
  }
}

// ---------------------------------------------------------------------------
// Room
// ---------------------------------------------------------------------------

interface SeatAttachment {
  seat: number;
  token: string;
}

interface Seat {
  seat: number;
  team: 0 | 1;
  name: string;
  token: string;
  socket: HibernatableWebSocket | null;
  connected: boolean;
  disconnectedTick: number;
  loadout: PlayerLoadout;
  locked: boolean;
  state: PlayerStateWire | null;
  stateTick: number;
  alive: boolean;
  respawnTick: number;
  lifeStartTick: number;
  /** Validated damage taken this life, the last hitter and when. */
  lifeDamage: number;
  lastHitBy: number;
  lastHitTick: number;
  lastHitCause: KoCause;
  overDamageTick: number;
  kos: number;
  deaths: number;
  damageDealt: number;
  vote: boolean;
  rates: { hits: RateWindow; blasts: RateWindow; relays: RateWindow };
}

interface RoomMeta {
  room: string;
  mode: NetMode;
  code: string | null;
  seed: number;
  /** Matchmaker object that handed out this room's seats, for releases. */
  matchmaker: string | null;
}

export interface RoomInspection {
  meta: RoomMeta | null;
  tick: number;
  phase: NetPhase;
  seats: { seat: number; name: string; team: 0 | 1; connected: boolean; alive: boolean; locked: boolean; loadout: PlayerLoadout; kos: number; deaths: number; vote: boolean }[];
  scores: [number, number];
  winner: number;
  blasts: number;
  matches: number;
  looping: boolean;
}

export class RumbleRoomDO {
  private readonly ctx: DurableObjectStateLike;
  private readonly env: RumbleEnvironment;
  private loaded = false;
  private meta: RoomMeta | null = null;
  private readonly seats = new Map<number, Seat>();
  private epochMs = 0;
  private tick = 0;
  private phase: NetPhase = 'waiting';
  private phaseEndTick = -1;
  private liveStartTick = 0;
  private liveTicksBefore = 0;
  private overtime = false;
  private scores: [number, number] = [0, 0];
  private winner = -1;
  private matches = 0;
  private blasts: BlastWire[] = [];
  private readonly canisterConsumedTick = new Uint32Array(64);
  private readonly burntCabs = new Set<number>();
  private readonly objectClaims = new Map<string, { blast: BlastWire; damage: Map<number, number> }>();
  private crane?: Extract<ServerMessage, { t: 'object' }>;
  private craneCarved = false;

  private resetObjects() {
    this.canisterConsumedTick.fill(0);
    this.burntCabs.clear();
    this.objectClaims.clear();
    this.crane = undefined;
    this.craneCarved = false;
  }
  private portals: PortalWire[] = [];
  private feed: MatchWire['feed'] = [];
  private nextKoId = 1;
  private loopTimer: ReturnType<typeof setTimeout> | null = null;
  /** Overridable clock for tests. */
  now: () => number = () => Date.now();

  constructor(ctx: DurableObjectStateLike, env: RumbleEnvironment) {
    this.ctx = ctx;
    this.env = env;
    void ctx.blockConcurrencyWhile(() => this.load());
  }

  private async load() {
    if (this.loaded) return;
    this.meta = (await this.ctx.storage.get<RoomMeta>('meta')) ?? null;
    this.epochMs = this.now();
    // A waiting room may have hibernated: its seats live on in the socket attachments.
    for (const socket of this.ctx.getWebSockets()) {
      const attachment = socket.deserializeAttachment() as SeatAttachment | null;
      if (!attachment || typeof attachment.seat !== 'number' || this.seats.has(attachment.seat)) continue;
      const seat = this.createSeat(attachment.seat, 'PLAYER', attachment.token);
      seat.socket = socket;
      seat.connected = true;
      this.seats.set(seat.seat, seat);
    }
    this.loaded = true;
  }

  private get capacity() {
    return this.meta ? NET_MODE_SEATS[this.meta.mode] : 2;
  }

  private updateTick() {
    this.tick = Math.max(this.tick, Math.floor(((this.now() - this.epochMs) * NET_TICK_HZ) / 1000));
  }

  private createSeat(seat: number, name: string, token: string): Seat {
    return {
      seat,
      team: seatTeam(seat),
      name,
      token,
      socket: null,
      connected: false,
      disconnectedTick: 0,
      loadout: { ...DEFAULT_LOADOUT },
      locked: false,
      state: null,
      stateTick: 0,
      alive: true,
      respawnTick: 0,
      lifeStartTick: 0,
      lifeDamage: 0,
      lastHitBy: -1,
      lastHitTick: -1e9,
      lastHitCause: 'ELIMINATION',
      overDamageTick: -1,
      kos: 0,
      deaths: 0,
      damageDealt: 0,
      vote: false,
      rates: { hits: new RateWindow(NET_RULES.maxHitsPerSec), blasts: new RateWindow(NET_RULES.maxBlastsPerSec), relays: new RateWindow(NET_RULES.maxRelaysPerSec) },
    };
  }

  // ----- HTTP and WebSocket entry points ------------------------------------

  async fetch(request: Request): Promise<Response> {
    await this.load();
    this.updateTick();
    const url = new URL(request.url);
    const room = sanitizeRoomId(request.headers.get('X-Rumble-Room') ?? url.searchParams.get('room') ?? '');
    if (!room) return new Response('Invalid room id', { status: 400 });
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return Response.json(this.inspect());

    if (!this.meta || (this.meta.room !== room && this.seats.size === 0)) {
      const code = url.searchParams.get('code');
      const mode = url.searchParams.get('mode');
      this.meta = {
        room,
        mode: isNetMode(mode) ? mode : '1v1',
        code: isInviteCode(code) ? code : null,
        seed: (crypto.getRandomValues(new Uint32Array(1))[0] % 2_000_000_000) + 1,
        matchmaker: url.searchParams.get('mm'),
      };
      await this.ctx.storage.put('meta', this.meta);
    }
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment(null);
    return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit & { webSocket: HibernatableWebSocket });
  }

  async webSocketMessage(socket: HibernatableWebSocket, raw: string | ArrayBuffer): Promise<void> {
    await this.load();
    this.updateTick();
    if (typeof raw !== 'string' || raw.length > MAX_MESSAGE_BYTES) {
      socket.close(1009, 'message too large or binary');
      return;
    }
    let message: ClientMessage;
    try {
      message = JSON.parse(raw) as ClientMessage;
    } catch {
      return;
    }
    if (!message || typeof message !== 'object' || typeof message.t !== 'string') return;
    if (message.t === 'hello') {
      this.handleHello(socket, message);
      return;
    }
    const seat = this.seatOf(socket);
    if (!seat) return;
    switch (message.t) {
      case 'state':
        return this.handleState(seat, message.s);
      case 'loadout':
        return this.handleLoadout(seat, message);
      case 'hit':
        return this.handleHit(seat, message);
      case 'ko':
        return this.handleKoReport(seat, message);
      case 'blast':
        return this.handleBlast(seat, message);
      case 'fire':
        if (this.phase !== 'live' || !seat.rates.relays.allow(this.tick) || !isVec3(message.o) || !isVec3(message.d)) return;
        if (message.proj && (!isVec3(message.proj.p) || !isVec3(message.proj.v) || (message.proj.kind !== 0 && message.proj.kind !== 1))) return;
        return this.broadcast({ t: 'fire', seat: seat.seat, weapon: message.weapon, o: message.o, d: message.d, proj: message.proj ?? null }, seat.seat);
      case 'trace':
        if (this.phase !== 'live' || !seat.rates.relays.allow(this.tick) || !isVec3(message.from) || !isVec3(message.to)) return;
        return this.broadcast({ t: 'trace', seat: seat.seat, weapon: message.weapon, from: message.from, to: message.to }, seat.seat);
      case 'c4':
        if (this.phase !== 'live' || !seat.rates.relays.allow(this.tick) || !C4_EVENT_KINDS.includes(message.kind) || !isVec3(message.p) || !isFiniteNumber(message.id)) return;
        return this.broadcast({ t: 'c4', seat: seat.seat, kind: message.kind, id: message.id, p: message.p }, seat.seat);
      case 'portal':
        return this.handlePortal(seat, message);
      case 'object':
        if (this.phase !== 'live' || message.kind !== 3 || message.id !== 0 || message.ev !== 'release'
          || !Number.isSafeInteger(message.tick) || message.tick < 0 || Math.abs(this.liveClockTicks - message.tick) > 120) return;
        if (this.crane && (this.liveClockTicks - this.crane.tick < 120 || message.tick - this.crane.tick < 1800))
          return this.send(seat, { t: 'error', code: 'object_consumed', message: 'Crane is reloading' });
        this.crane = { t: 'object', kind: 3, id: 0, ev: 'release', tick: message.tick, seat: seat.seat };
        this.craneCarved = false;
        return this.broadcast(this.crane);
      case 'heat': {
        if (this.phase !== 'live' || seat.seat === this.hostSeat() || !seat.rates.relays.allow(this.tick)
          || !Number.isInteger(message.id) || message.id < 0 || message.id >= 64 || !isFiniteNumber(message.amount)
          || message.amount < 0 || message.amount > 4.8 || typeof message.charge !== 'boolean' || typeof message.impact !== 'boolean') return;
        const host = this.seats.get(this.hostSeat());
        if (host) this.send(host, { ...message, seat: seat.seat });
        return;
      }
      case 'traffic':
        if (seat.seat !== this.hostSeat() || !message.traffic || !Array.isArray(message.traffic.cabs) || !Array.isArray(message.traffic.cars)) return;
        if (message.traffic.cabs.length > 64 || message.traffic.cars.length > 8) return;
        if (!message.traffic.cabs.every(row => Array.isArray(row) && row.every(isFiniteNumber)
          && [0, 1, 2].includes(row[4]) && row.length === (row[4] === 1 ? 6 : 5))) return;
        return this.broadcast({ t: 'traffic', seat: seat.seat, traffic: message.traffic }, seat.seat);
      case 'rematch':
        if (this.phase !== 'match_end' || seat.vote) return;
        seat.vote = true;
        this.step();
        return;
      case 'ping':
        if (isFiniteNumber(message.at)) this.send(seat, { t: 'pong', at: message.at, tick: this.tick });
        return;
    }
  }

  async webSocketClose(socket: HibernatableWebSocket): Promise<void> {
    await this.load();
    await this.disconnect(socket);
  }

  async webSocketError(socket: HibernatableWebSocket): Promise<void> {
    await this.load();
    await this.disconnect(socket);
  }

  async alarm(): Promise<void> {
    await this.load();
    this.updateTick();
    if (this.connectedSeats().length > 0) return;
    await this.resetRoom();
  }

  // ----- seats --------------------------------------------------------------

  private seatOf(socket: HibernatableWebSocket) {
    for (const seat of this.seats.values()) if (seat.socket === socket) return seat;
    return null;
  }

  private connectedSeats() {
    return [...this.seats.values()].filter((seat) => seat.connected);
  }

  /** Lowest connected seat reports traffic for everyone. */
  private hostSeat() {
    let host = -1;
    for (const seat of this.seats.values()) if (seat.connected && (host < 0 || seat.seat < host)) host = seat.seat;
    return host;
  }

  private handleHello(socket: HibernatableWebSocket, message: Extract<ClientMessage, { t: 'hello' }>) {
    if (message.v !== NET_PROTOCOL_VERSION) {
      this.sendTo(socket, { t: 'error', code: 'version', message: `protocol ${NET_PROTOCOL_VERSION} required` });
      socket.close(4000, 'protocol version');
      return;
    }
    if (!this.meta) {
      socket.close(4004, 'room not initialized');
      return;
    }
    if (this.seatOf(socket)) return;
    let seat = typeof message.token === 'string' ? [...this.seats.values()].find((candidate) => candidate.token === message.token) : undefined;
    if (seat) {
      // Reconnect: the newest socket wins the seat.
      if (seat.socket && seat.socket !== socket) seat.socket.close(4003, 'replaced by a newer connection');
    } else {
      if (this.phase !== 'waiting') {
        this.sendTo(socket, { t: 'error', code: 'started', message: 'match already started' });
        socket.close(4002, 'match already started');
        return;
      }
      let free = -1;
      for (let index = 0; index < this.capacity; index++) {
        if (!this.seats.has(index)) {
          free = index;
          break;
        }
      }
      if (free < 0) {
        this.sendTo(socket, { t: 'error', code: 'full', message: 'room full' });
        socket.close(4001, 'room full');
        return;
      }
      seat = this.createSeat(free, sanitizeName(message.name, free), randomToken());
      this.seats.set(free, seat);
    }
    if (seat.name.startsWith('PLAYER') && typeof message.name === 'string' && message.name.trim()) seat.name = sanitizeName(message.name, seat.seat);
    seat.socket = socket;
    seat.connected = true;
    socket.serializeAttachment({ seat: seat.seat, token: seat.token } satisfies SeatAttachment);
    this.send(seat, {
      t: 'welcome',
      v: NET_PROTOCOL_VERSION,
      room: this.meta.room,
      mode: this.meta.mode,
      code: this.meta.code,
      seat: seat.seat,
      token: seat.token,
      seed: this.meta.seed,
      tick: this.tick,
      players: this.roster(),
      match: this.matchWire(),
      blasts: this.blasts,
      crane: this.crane,
      portals: this.portals,
    });
    this.broadcast({ t: 'roster', players: this.roster() });
    if (this.phase === 'waiting' && this.connectedSeats().length === this.capacity) this.startLoadout();
    void this.ctx.storage.deleteAlarm();
    this.ensureLoop();
  }

  private async disconnect(socket: HibernatableWebSocket) {
    this.updateTick();
    const seat = this.seatOf(socket);
    if (!seat) return;
    seat.socket = null;
    seat.connected = false;
    seat.disconnectedTick = this.tick;
    if (this.phase === 'waiting') {
      this.seats.delete(seat.seat);
      await this.releaseSeat();
    }
    this.broadcast({ t: 'roster', players: this.roster() });
    if (this.connectedSeats().length === 0) {
      this.stopLoop();
      await this.ctx.storage.setAlarm(this.now() + EMPTY_ROOM_RESET_MS);
    }
  }

  /** Give a seat abandoned before the match back to the public queue. */
  private async releaseSeat() {
    const meta = this.meta;
    if (!meta?.matchmaker || !this.env.MATCHMAKER) return;
    try {
      const stub = this.env.MATCHMAKER.get(this.env.MATCHMAKER.idFromName(meta.matchmaker));
      await stub.fetch(new Request(`https://matchmaker.internal/release?room=${encodeURIComponent(meta.room)}`, { method: 'POST' }));
    } catch {
      // The open room expires from the queue on its own.
    }
  }

  private async resetRoom() {
    for (const seat of this.seats.values()) seat.socket?.close(4005, 'room reset');
    this.seats.clear();
    this.stopLoop();
    this.phase = 'waiting';
    this.phaseEndTick = -1;
    this.scores = [0, 0];
    this.winner = -1;
    this.overtime = false;
    this.blasts = [];
    this.resetObjects();
    this.portals = [];
    this.feed = [];
    this.matches = 0;
    this.meta = null;
    await this.ctx.storage.delete('meta');
  }

  // ----- phases -------------------------------------------------------------

  private setPhase(phase: NetPhase, durationSec: number | null) {
    this.phase = phase;
    this.phaseEndTick = durationSec === null ? -1 : this.tick + ticksOf(durationSec);
  }

  private startLoadout() {
    for (const seat of this.seats.values()) seat.locked = false;
    this.setPhase('loadout_pick', NET_RULES.loadoutPickSec);
    this.liveTicksBefore = 0;
    this.broadcastSnapshot();
  }

  private goLive() {
    this.phase = 'live';
    this.phaseEndTick = -1;
    this.liveStartTick = this.tick;
    for (const seat of this.seats.values()) this.beginLife(seat);
  }

  private beginLife(seat: Seat) {
    seat.alive = true;
    seat.lifeStartTick = this.tick;
    seat.lifeDamage = 0;
    seat.overDamageTick = -1;
  }

  private get liveClockTicks() {
    return this.phase === 'live' ? this.liveTicksBefore + (this.tick - this.liveStartTick) : this.liveTicksBefore;
  }

  private finish(winnerTeam: number) {
    this.liveTicksBefore = this.liveClockTicks;
    this.winner = winnerTeam;
    this.phase = 'match_end';
    this.phaseEndTick = -1;
    for (const seat of this.seats.values()) seat.vote = false;
    this.broadcastSnapshot();
  }

  private rematch() {
    this.matches++;
    this.blasts = [];
    this.resetObjects();
    this.portals = [];
    this.feed = [];
    this.scores = [0, 0];
    this.winner = -1;
    this.overtime = false;
    this.liveTicksBefore = 0;
    for (const seat of this.seats.values()) {
      seat.kos = seat.deaths = seat.damageDealt = 0;
      seat.vote = false;
      seat.lastHitBy = -1;
      this.beginLife(seat);
    }
    // Kits are kept and play goes straight to the countdown.
    this.setPhase('countdown', NET_RULES.countdownSec);
    this.broadcast({ t: 'rematch', matches: this.matches });
    this.broadcastSnapshot();
  }

  /** One pass of the room loop: phase timers, respawns, forced KOs, forfeits, snapshot. */
  step() {
    this.updateTick();
    const tick = this.tick;
    switch (this.phase) {
      case 'loadout_pick': {
        const connected = this.connectedSeats();
        if (connected.length > 0 && connected.every((seat) => seat.locked)) this.phaseEndTick = Math.min(this.phaseEndTick, tick + ticksOf(NET_RULES.loadoutSnapSec));
        if (tick >= this.phaseEndTick - ticksOf(NET_RULES.countdownSec)) this.phase = 'countdown';
        if (tick >= this.phaseEndTick) this.goLive();
        break;
      }
      case 'countdown':
        if (tick >= this.phaseEndTick) this.goLive();
        break;
      case 'live': {
        for (const seat of this.seats.values()) {
          if (!seat.alive && tick >= seat.respawnTick) this.beginLife(seat);
          if (seat.alive) this.checkForcedKo(seat);
        }
        if (this.phase !== 'live') break;
        if (!this.overtime && this.liveClockTicks >= ticksOf(NET_RULES.timeLimitSec)) {
          if (this.scores[0] !== this.scores[1]) this.finish(this.scores[0] > this.scores[1] ? 0 : 1);
          else this.overtime = true;
        }
        break;
      }
      case 'match_end': {
        const connected = this.connectedSeats();
        if (connected.length === this.seats.size && connected.length > 0 && connected.every((seat) => seat.vote)) this.rematch();
        break;
      }
    }
    this.checkForfeit();
    this.broadcastSnapshot();
  }

  private checkForfeit() {
    if (this.phase === 'waiting' || this.phase === 'match_end') return;
    for (const team of [0, 1] as const) {
      const members = [...this.seats.values()].filter((seat) => seat.team === team);
      if (members.length === 0 || members.some((seat) => seat.connected)) continue;
      const gone = Math.max(...members.map((seat) => seat.disconnectedTick));
      if (this.tick - gone >= ticksOf(NET_RULES.forfeitSec)) this.finish(team === 0 ? 1 : 0);
      return;
    }
  }

  /** Backstop for a victim that ignores the hits the room validated. */
  private checkForcedKo(seat: Seat) {
    const aliveSec = seconds(this.tick - seat.lifeStartTick);
    const allowance = MAX_HP + MAX_SHIELD + NET_RULES.shieldRegenPerSec * Math.max(0, aliveSec - NET_RULES.shieldRegenDelaySec) + 1;
    if (seat.lifeDamage <= allowance) {
      seat.overDamageTick = -1;
      return;
    }
    if (seat.overDamageTick < 0) seat.overDamageTick = this.tick;
    else if (this.tick - seat.overDamageTick >= ticksOf(FORCED_KO_GRACE_SEC)) this.knockOut(seat, seat.lastHitBy, seat.lastHitCause, 0, true);
  }

  // ----- gameplay messages --------------------------------------------------

  private handleState(seat: Seat, state: unknown) {
    if (!isPlayerState(state)) return;
    const previous = seat.state;
    const elapsed = Math.max(1, this.tick - seat.stateTick);
    if (previous && state.tp === previous.tp) {
      const distance = Math.hypot(state.p[0] - previous.p[0], state.p[1] - previous.p[1], state.p[2] - previous.p[2]);
      if (distance > NET_RULES.maxSpeedMps * seconds(elapsed) + 4) {
        this.send(seat, { t: 'correct', p: previous.p, v: [0, 0, 0] });
        return;
      }
    }
    if (!insideCity(state.p, 60)) return;
    const a = previous?.cn, b = state.cn;
    if (a && b && a[0] === b[0] && a[5] === b[5]) {
      const distance = Math.hypot(a[1] - b[1], a[2] - b[2], a[3] - b[3]);
      if (distance > NET_RULES.maxSpeedMps * seconds(elapsed) + 0.02) {
        const near = (point: NonNullable<PlayerStateWire['cn']>, center: number[]) => Math.hypot(point[1] - center[0], point[2] - center[1], point[3] - center[2]) < 5;
        const traversed = this.portals.some(entry => near(a, entry.c) && this.portals.some(exit =>
          entry.seat === exit.seat && entry.end !== exit.end && near(b, exit.c)));
        if (!traversed) delete state.cn;
      }
    }
    state.hp = Math.max(0, Math.min(MAX_HP, state.hp));
    state.sh = Math.max(0, Math.min(MAX_SHIELD, state.sh));
    seat.state = state;
    seat.stateTick = this.tick;
  }

  private handleLoadout(seat: Seat, message: Extract<ClientMessage, { t: 'loadout' }>) {
    if (!isPvpWeapon(message.primary) || !isPvpWeapon(message.secondary) || message.primary === message.secondary) return;
    const swapAllowed = this.phase === 'waiting' || this.phase === 'loadout_pick' || this.phase === 'countdown' || (this.phase === 'live' && !seat.alive);
    if (!swapAllowed) return;
    seat.loadout = { primary: message.primary, secondary: message.secondary };
    if (message.lock && this.phase === 'loadout_pick') seat.locked = true;
    this.broadcast({ t: 'roster', players: this.roster() });
    this.step();
  }

  private handleHit(attacker: Seat, message: Extract<ClientMessage, { t: 'hit' }>) {
    if (this.phase !== 'live' || !attacker.rates.hits.allow(this.tick)) return;
    if (!isFiniteNumber(message.amount) || message.amount <= 0 || !isKoCause(message.cause) || !HITMARKER_KINDS.includes(message.kind) || !isVec3(message.src)) return;
    if (message.obj !== undefined) {
      if (!isObjectTag(message.obj)) return;
      const claim = this.objectClaims.get(message.obj.join(':'));
      if (!claim || claim.blast.seat !== attacker.seat || this.tick - claim.blast.tick > 30) return;
      const prior = claim.damage.get(message.victim) ?? 0;
      const limit = message.obj[0] === 1 ? 125 : 110;
      if (message.airshot || message.critical || !Number.isInteger(message.victim) || !this.seats.has(message.victim)) return;
      if (prior + message.amount > limit || message.amount > (message.obj[0] === 1 ? 100 : 110) || message.cause !== 'ELIMINATION') return;
      claim.damage.set(message.victim, prior + message.amount);
      attacker = this.seats.get(claim.blast.credit ?? attacker.seat) ?? attacker;
    } else if (!attacker.alive) return;
    const victim = this.seats.get(message.victim);
    const selfCookoff = message.obj?.[0] === 2 && victim === attacker;
    if (!victim || !victim.alive || (victim.team === attacker.team && !selfCookoff)) return;
    // Spawn protection: the victim's simulation ignores these, so the room does too.
    if (this.tick - victim.lifeStartTick < ticksOf(SPAWN_PROTECTION_SEC)) return;
    if (attacker.state && victim.state) {
      const range = Math.hypot(attacker.state.p[0] - victim.state.p[0], attacker.state.p[1] - victim.state.p[1], attacker.state.p[2] - victim.state.p[2]);
      if (range > 320) return;
    }
    const amount = Math.min(NET_RULES.maxHitDamage, message.amount);
    victim.lifeDamage += amount;
    victim.lastHitBy = attacker.seat;
    victim.lastHitTick = this.tick;
    victim.lastHitCause = message.cause;
    attacker.damageDealt += amount;
    const hit: HitWire = {
      obj: message.obj,
      attacker: attacker.seat,
      victim: victim.seat,
      amount: quantize(amount, 2),
      cause: message.cause,
      kind: message.kind,
      critical: message.critical === true,
      airshot: message.airshot === true,
      structural: message.structural === true,
      src: message.src,
    };
    this.broadcast({ t: 'hit', ...hit });
  }

  private handleKoReport(victim: Seat, message: Extract<ClientMessage, { t: 'ko' }>) {
    if (this.phase !== 'live' || !victim.alive || !isKoCause(message.cause)) return;
    // The victim names its killer; only an enemy can be credited.
    const named = isFiniteNumber(message.killer) ? this.seats.get(message.killer) : undefined;
    const killer = named && named.team !== victim.team ? named.seat : -1;
    this.knockOut(victim, killer, message.cause, isFiniteNumber(message.speed) ? message.speed : 0, false);
  }

  private knockOut(victim: Seat, killerSeat: number, cause: KoCause, speed: number, forced: boolean) {
    victim.alive = false;
    victim.deaths++;
    victim.respawnTick = this.tick + ticksOf(NET_RULES.respawnSec);
    victim.overDamageTick = -1;
    const killer = killerSeat >= 0 ? this.seats.get(killerSeat) : undefined;
    if (killer) killer.kos++;
    // Self and environment KOs score for the other team.
    const scoringTeam = killer && killer.team !== victim.team ? killer.team : victim.team === 0 ? 1 : 0;
    this.scores[scoringTeam]++;
    this.feed.push({ id: this.nextKoId, killer: killer ? killer.name : 'San Francisco', victim: victim.name, cause, timestampMs: Math.round((this.liveClockTicks * 1000) / NET_TICK_HZ) });
    while (this.feed.length > NET_RULES.killFeedLength) this.feed.shift();
    this.broadcast({ t: 'ko', id: this.nextKoId++, victim: victim.seat, killer: killer ? killer.seat : -1, cause, speed: quantize(speed, 2), forced, scores: [this.scores[0], this.scores[1]] });
    const [first, second] = this.scores;
    const target = NET_RULES.koTarget[this.meta?.mode ?? '1v1'];
    const reached = Math.max(first, second) >= target;
    if ((reached || this.overtime) && first !== second) this.finish(first > second ? 0 : 1);
    else if (reached) this.overtime = true;
  }

  private handleBlast(seat: Seat, message: Extract<ClientMessage, { t: 'blast' }>) {
    if (this.phase !== 'live' || !seat.rates.blasts.allow(this.tick)) return;
    if (!isCarveOp(message.op) || !isBlastCause(message.cause) || this.blasts.length >= NET_RULES.maxBlastLog) return;
    const obj = message.obj;
    if (message.cause === 'crane') {
      if (!this.crane || this.craneCarved || this.crane.seat !== seat.seat || message.op.kind !== 'sphere'
        || message.op.radiusM !== 1.2 || message.op.strength !== 3 || obj !== undefined) return;
      this.craneCarved = true;
    }
    if (message.cause === 'canister' || message.cause === 'cybercab') {
      if (!isObjectTag(obj) || obj[0] !== (message.cause === 'canister' ? 1 : 2) || message.op.kind !== 'sphere') return;
      const [kind, id] = obj;
      if (message.op.radiusM !== (kind === 1 ? 1.4 : 1.8) || message.op.strength !== (kind === 1 ? 3.5 : 4)) return;
      if (kind === 2 && this.hostSeat() !== seat.seat) return;
      const consumed = this.canisterConsumedTick[id];
      if (kind === 1 ? consumed && this.tick + 1 - consumed < 1800 : this.burntCabs.has(id))
        return this.send(seat, { t: 'error', code: 'object_consumed', message: 'Object already detonated' });
      if (kind === 1) this.canisterConsumedTick[id] = this.tick + 1;
      else this.burntCabs.add(id);
    } else if (obj !== undefined) return;
    const fx = message.fx && isVec3(message.fx.p) && isFiniteNumber(message.fx.r) ? { p: message.fx.p, r: Math.min(NET_RULES.maxBlastRadiusM, message.fx.r), source: message.fx.source } : null;
    const blast: BlastWire = { seq: this.blasts.length + 1, seat: seat.seat, tick: this.tick, op: message.op, cause: message.cause, fx };
    if (obj) {
      blast.obj = obj;
      if (obj[0] === 2 && message.credit !== undefined && this.seats.has(message.credit)) blast.credit = message.credit;
      if (message.op.kind === 'sphere') blast.fx = { p: message.op.center, r: message.op.radiusM, source: obj[0] === 1 ? 'canister' : 'cybercab' };
      this.objectClaims.set(obj.join(':'), { blast, damage: new Map() });
    }
    this.blasts.push(blast);
    this.broadcast({ t: 'blast', b: blast });
  }

  private handlePortal(seat: Seat, message: Extract<ClientMessage, { t: 'portal' }>) {
    if (this.phase !== 'live' || !seat.rates.relays.allow(this.tick)) return;
    if ((message.end !== 0 && message.end !== 1) || !isVec3(message.c) || !isVec3(message.n) || !insideCity(message.c)) return;
    if (seat.loadout.primary !== 'portal_projector' && seat.loadout.secondary !== 'portal_projector') return;
    const portal: PortalWire = { seat: seat.seat, end: message.end, c: message.c, n: message.n };
    this.portals = [...this.portals.filter((entry) => entry.seat !== seat.seat || entry.end !== message.end), portal];
    this.broadcast({ t: 'portal', p: portal }, seat.seat);
  }

  // ----- outgoing -----------------------------------------------------------

  private roster(): RosterEntryWire[] {
    return [...this.seats.values()]
      .sort((a, b) => a.seat - b.seat)
      .map((seat) => ({ seat: seat.seat, name: seat.name, team: seat.team, connected: seat.connected, locked: seat.locked, loadout: { ...seat.loadout } }));
  }

  private matchWire(): MatchWire {
    const live = this.phase === 'live';
    const clock = this.liveClockTicks;
    const left = live ? (this.overtime ? 0 : Math.max(0, NET_RULES.timeLimitSec - seconds(clock))) : this.phaseEndTick < 0 ? 0 : Math.max(0, seconds(this.phaseEndTick - this.tick));
    return {
      phase: this.phase,
      left: quantize(left, 3),
      clock: quantize(seconds(clock), 3),
      scores: [this.scores[0], this.scores[1]],
      target: NET_RULES.koTarget[this.meta?.mode ?? '1v1'],
      winner: this.winner,
      overtime: this.overtime,
      votes: [...this.seats.values()].filter((seat) => seat.vote).map((seat) => seat.seat),
      matches: this.matches,
      host: this.hostSeat(),
      feed: this.feed,
    };
  }

  private snapshotPlayers(): SnapshotPlayerWire[] {
    return [...this.seats.values()]
      .sort((a, b) => a.seat - b.seat)
      .map((seat) => ({
        seat: seat.seat,
        rt: seat.stateTick,
        s: seat.state,
        alive: seat.alive,
        hp: seat.state ? seat.state.hp : MAX_HP,
        sh: seat.state ? seat.state.sh : MAX_SHIELD,
        kos: seat.kos,
        deaths: seat.deaths,
        damage: Math.round(seat.damageDealt),
        locked: seat.locked,
        loadout: { ...seat.loadout },
        connected: seat.connected,
      }));
  }

  private broadcastSnapshot() {
    if (this.connectedSeats().length === 0) return;
    this.broadcast({ t: 'snap', tick: this.tick, match: this.matchWire(), players: this.snapshotPlayers() });
  }

  private sendTo(socket: HibernatableWebSocket, message: ServerMessage) {
    try {
      socket.send(JSON.stringify(message));
    } catch {
      // A socket that closed mid-send is cleaned up by its close event.
    }
  }

  private send(seat: Seat, message: ServerMessage) {
    if (seat.socket) this.sendTo(seat.socket, message);
  }

  private broadcast(message: ServerMessage, exceptSeat = -1) {
    const text = JSON.stringify(message);
    for (const seat of this.seats.values()) {
      if (seat.seat === exceptSeat || !seat.socket) continue;
      try {
        seat.socket.send(text);
      } catch {
        // See sendTo.
      }
    }
  }

  // ----- loop ---------------------------------------------------------------

  private ensureLoop() {
    if (this.env.RUMBLE_MANUAL_TICK === '1' || this.loopTimer || this.phase === 'waiting' || this.connectedSeats().length === 0) return;
    const run = () => {
      this.loopTimer = null;
      this.step();
      if (this.connectedSeats().length > 0 && this.phase !== 'waiting') this.loopTimer = setTimeout(run, ROOM_LOOP_MS);
    };
    this.loopTimer = setTimeout(run, ROOM_LOOP_MS);
  }

  private stopLoop() {
    if (this.loopTimer) clearTimeout(this.loopTimer);
    this.loopTimer = null;
  }

  /** Read-only view for tests and the HTTP status route. */
  inspect(): RoomInspection {
    return {
      meta: this.meta,
      tick: this.tick,
      phase: this.phase,
      seats: [...this.seats.values()].map((seat) => ({
        seat: seat.seat,
        name: seat.name,
        team: seat.team,
        connected: seat.connected,
        alive: seat.alive,
        locked: seat.locked,
        loadout: { ...seat.loadout },
        kos: seat.kos,
        deaths: seat.deaths,
        vote: seat.vote,
      })),
      scores: [this.scores[0], this.scores[1]],
      winner: this.winner,
      blasts: this.blasts.length,
      matches: this.matches,
      looping: this.loopTimer !== null,
    };
  }
}

// ---------------------------------------------------------------------------
// Matchmaker: zero-login queue and invite router.
// ---------------------------------------------------------------------------

export interface OpenRoom {
  room: string;
  mode: NetMode;
  seats: number;
  lastSeatAtMs: number;
}

interface PersistedMatchmaker {
  open: OpenRoom[];
  roomsMinted: number;
  seatsIssued: number;
  invitesRouted: number;
}

function mintRoomId(mode: NetMode) {
  return `${mode === '1v1' ? 'q1' : 'q2'}-${randomToken(12)}`;
}

/**
 * Seat allocator. Requests are tiny and serialized by the object's input gate, so one instance per
 * mode serves thousands of concurrent players; every match then runs in its own room object.
 */
export class MatchmakerDO {
  private readonly ctx: DurableObjectStateLike;
  private loaded = false;
  private open: OpenRoom[] = [];
  private roomsMinted = 0;
  private seatsIssued = 0;
  private invitesRouted = 0;
  /** Overridable clock for tests. */
  now: () => number = () => Date.now();

  constructor(ctx: DurableObjectStateLike, _env: RumbleEnvironment) {
    this.ctx = ctx;
    void ctx.blockConcurrencyWhile(() => this.load());
  }

  private async load() {
    if (this.loaded) return;
    const persisted = await this.ctx.storage.get<PersistedMatchmaker>('matchmaker');
    if (persisted) {
      this.open = persisted.open;
      this.roomsMinted = persisted.roomsMinted;
      this.seatsIssued = persisted.seatsIssued;
      this.invitesRouted = persisted.invitesRouted ?? 0;
    }
    this.loaded = true;
  }

  private async persist() {
    await this.ctx.storage.put<PersistedMatchmaker>('matchmaker', { open: this.open, roomsMinted: this.roomsMinted, seatsIssued: this.seatsIssued, invitesRouted: this.invitesRouted });
  }

  async fetch(request: Request): Promise<Response> {
    await this.load();
    const url = new URL(request.url);
    const name = request.headers.get('X-Rumble-Matchmaker') ?? '';
    const nowMs = this.now();
    this.open = this.open.filter((room) => nowMs - room.lastSeatAtMs < MATCHMAKER_ROOM_TTL_MS);
    if (url.pathname.endsWith('/stats')) return Response.json(this.inspect());
    if (url.pathname.endsWith('/release')) {
      const room = this.open.find((candidate) => candidate.room === url.searchParams.get('room'));
      if (room) room.seats = Math.max(0, room.seats - 1);
      else if (url.searchParams.get('room')?.startsWith('q')) {
        // A full room that lost a player before starting re-enters the queue.
        const id = url.searchParams.get('room')!;
        const mode: NetMode = id.startsWith('q2') ? '2v2' : '1v1';
        this.open.push({ room: id, mode, seats: NET_MODE_SEATS[mode] - 1, lastSeatAtMs: nowMs });
      }
      this.open = this.open.filter((candidate) => candidate.seats > 0);
      await this.persist();
      return Response.json({ ok: true });
    }
    if (url.pathname.endsWith('/invite')) {
      const code = url.searchParams.get('code');
      if (!isInviteCode(code)) return new Response('Invite codes are four letters or digits', { status: 400 });
      this.invitesRouted++;
      await this.persist();
      const ticket: SeatTicket = { room: inviteRoomId(code), mode: '1v1', code, path: `/room/${inviteRoomId(code)}?${new URLSearchParams({ mode: '1v1', code })}` };
      return Response.json(ticket);
    }
    const mode = url.searchParams.get('mode');
    if (!isNetMode(mode)) return new Response('Unknown mode', { status: 400 });
    let room = this.open.find((candidate) => candidate.mode === mode && candidate.seats < NET_MODE_SEATS[mode]);
    if (!room) {
      room = { room: mintRoomId(mode), mode, seats: 0, lastSeatAtMs: nowMs };
      this.open.push(room);
      this.roomsMinted++;
    }
    room.seats++;
    room.lastSeatAtMs = nowMs;
    this.seatsIssued++;
    if (room.seats >= NET_MODE_SEATS[mode]) this.open = this.open.filter((candidate) => candidate !== room);
    await this.persist();
    const ticket: SeatTicket = { room: room.room, mode, code: null, path: `/room/${room.room}?${new URLSearchParams({ mode, mm: name })}` };
    return Response.json(ticket);
  }

  inspect() {
    return { open: structuredClone(this.open), roomsMinted: this.roomsMinted, seatsIssued: this.seatsIssued, invitesRouted: this.invitesRouted };
  }
}

// ---------------------------------------------------------------------------
// Worker entry: CORS, health, queue, invite and room WebSocket upgrades under /api/match.
// ---------------------------------------------------------------------------

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Zero-login browser access: any https://*.pages.dev site and local dev servers are always
 * allowed; ALLOWED_ORIGINS adds more (comma-separated) or "*" for any. Requests without an Origin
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

function matchmakerName(env: RumbleEnvironment, key: string) {
  const shards = Math.max(1, Math.min(64, Math.floor(Number(env.MATCHMAKER_SHARDS ?? '1')) || 1));
  return `matchmaker-${key}-${shards === 1 ? 0 : Math.floor(Math.random() * shards)}`;
}

/** Strip the `/api/match` mount so the worker also answers on its own workers.dev root. */
export function matchRoute(pathname: string) {
  return pathname.replace(/^\/api\/match(?=\/|$)/, '') || '/';
}

export default {
  async fetch(request: Request, env: RumbleEnvironment): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');
    if (!isOriginAllowed(origin, env)) return new Response('Origin not allowed', { status: 403 });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: origin ? corsHeaders(origin) : {} });
    const route = matchRoute(url.pathname);
    if (route === '/health' || route === '/') {
      return withCors(Response.json({ ok: true, service: MATCH_API_SERVICE, protocol: NET_PROTOCOL_VERSION, tickHz: NET_TICK_HZ, snapshotHz: NET_SNAPSHOT_HZ, modes: NET_MODES, weapons: PVP_WEAPON_IDS }), origin);
    }
    if (route === '/queue' || route === '/invite') {
      if (request.method !== 'POST') return withCors(new Response('Use POST', { status: 405, headers: { Allow: 'POST, OPTIONS' } }), origin);
      if (!env.MATCHMAKER) return withCors(new Response('Matchmaker not bound', { status: 503 }), origin);
      const mode = url.searchParams.get('mode') ?? '1v1';
      if (route === '/queue' && !isNetMode(mode)) return withCors(new Response(`mode must be one of ${NET_MODES.join(', ')}`, { status: 400 }), origin);
      const name = route === '/queue' ? matchmakerName(env, mode) : matchmakerName(env, 'invite');
      const stub = env.MATCHMAKER.get(env.MATCHMAKER.idFromName(name));
      const forwarded = new Request(`https://matchmaker.internal${route}${url.search}`, { method: 'POST', headers: { 'X-Rumble-Matchmaker': name } });
      return withCors(await stub.fetch(forwarded), origin);
    }
    const match = /^\/room\/([^/]+)\/?$/.exec(route);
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
