/**
 * Browser side of the match server: finding it, asking for a seat, and one WebSocket per match
 * with reconnects and a server clock estimate.
 *
 * The server is found, in order, from `?server=` (`ws://host:port`, `http://host:port` or a full
 * `/api/match` URL), from `VITE_RUMBLE_WORKER_URL` at build time, and from the page's own origin
 * at `/api/match` when the site is deployed on Cloudflare Pages with the worker behind it. When
 * none answers, the game stays offline and the lobby's bot fallbacks take over.
 */
import {
  MATCH_API_SERVICE,
  NET_PROTOCOL_VERSION,
  NET_TICK_HZ,
  type ClientMessage,
  type NetMode,
  type SeatTicket,
  type ServerMessage,
} from './wire_protocol';

export interface MatchServer {
  /** HTTP(S) base of the match API, without a trailing slash. */
  http: string;
  /** WS(S) base of the same API. */
  ws: string;
}

const PROBE_TIMEOUT_MS = 1500;
const RECONNECT_DELAYS_MS = [250, 500, 1000, 2000, 4000, 8000];

function serverFrom(value: string): MatchServer | null {
  let url: URL;
  try {
    url = new URL(value, location.href);
  } catch {
    return null;
  }
  if (url.protocol === 'ws:') url.protocol = 'http:';
  if (url.protocol === 'wss:') url.protocol = 'https:';
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const http = `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  return { http, ws: http.replace(/^http/, 'ws') };
}

async function answers(server: MatchServer) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const response = await fetch(`${server.http}/health`, { signal: controller.signal });
    if (!response.ok) return false;
    const body = (await response.json()) as { service?: string; protocol?: number };
    return body.service === MATCH_API_SERVICE && body.protocol === NET_PROTOCOL_VERSION;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** The first match server that answers, or null to play offline. `?offline=1` skips the search. */
export async function discoverMatchServer(): Promise<MatchServer | null> {
  const query = new URLSearchParams(location.search);
  if (query.get('offline') === '1') return null;
  const candidates: MatchServer[] = [];
  const explicit = query.get('server');
  const built = import.meta.env.VITE_RUMBLE_WORKER_URL as string | undefined;
  for (const value of [explicit, built, `${location.origin}/api/match`]) {
    const server = value ? serverFrom(value) : null;
    // The worker answers under `/api/match` on any host, its own workers.dev root included.
    if (server) candidates.push(server.http.endsWith('/api/match') ? server : { http: `${server.http}/api/match`, ws: `${server.ws}/api/match` });
  }
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (seen.has(candidate.http)) continue;
    seen.add(candidate.http);
    if (await answers(candidate)) return candidate;
  }
  return null;
}

/** Ask the matchmaker for a seat: the public queue, or the private room of an invite code. */
export async function requestSeat(server: MatchServer, mode: NetMode, code: string | undefined, signal: AbortSignal): Promise<SeatTicket> {
  const route = code ? `/invite?${new URLSearchParams({ code, mode })}` : `/queue?${new URLSearchParams({ mode })}`;
  const response = await fetch(`${server.http}${route}`, { method: 'POST', signal });
  if (!response.ok) throw new Error(`match server answered ${response.status}`);
  return (await response.json()) as SeatTicket;
}

type Listener = (message: ServerMessage) => void;

/**
 * One match WebSocket. It says hello with the seat token it was given before, so a dropped
 * connection rejoins the same seat and replays the blast log.
 */
export class MatchConnection {
  private socket: WebSocket | null = null;
  private readonly listeners = new Set<Listener>();
  private token: string | null;
  private attempts = 0;
  private disposed = false;
  private welcomed = false;
  /** Server tick minus local time in ticks; the largest sample has the least network delay. */
  private tickOffset = Number.NaN;
  status: 'connecting' | 'open' | 'reconnecting' | 'closed' = 'connecting';
  closeReason = '';

  constructor(
    readonly server: MatchServer,
    readonly ticket: SeatTicket,
    readonly name: string
  ) {
    this.token = sessionStorage.getItem(this.tokenKey);
    this.open();
  }

  private get tokenKey() {
    return `rumble.v4.seat.${this.ticket.room}`;
  }

  private open() {
    const socket = new WebSocket(`${this.server.ws}${this.ticket.path}`);
    this.socket = socket;
    socket.onopen = () => {
      this.status = 'open';
      this.attempts = 0;
      this.sendNow({ t: 'hello', v: NET_PROTOCOL_VERSION, name: this.name, ...(this.token ? { token: this.token } : {}) });
    };
    socket.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      let message: ServerMessage;
      try {
        message = JSON.parse(event.data) as ServerMessage;
      } catch {
        return;
      }
      if (message.t === 'welcome') {
        this.welcomed = true;
        this.token = message.token;
        sessionStorage.setItem(this.tokenKey, message.token);
        this.observeTick(message.tick);
      } else if (message.t === 'snap') this.observeTick(message.tick);
      else if (message.t === 'pong') this.observeTick(message.tick);
      else if (message.t === 'error') this.closeReason = message.code;
      for (const listener of this.listeners) listener(message);
    };
    socket.onclose = (event) => {
      if (this.socket !== socket) return;
      this.socket = null;
      // Refusals (full, started, version) are final; anything else is worth another try.
      const final = this.disposed || (event.code >= 4000 && event.code !== 4003) || this.attempts >= RECONNECT_DELAYS_MS.length || (!this.welcomed && this.attempts >= 2);
      if (final) {
        this.status = 'closed';
        this.closeReason ||= event.reason || String(event.code);
        for (const listener of this.listeners) listener({ t: 'error', code: 'closed', message: this.closeReason });
        return;
      }
      this.status = 'reconnecting';
      setTimeout(() => !this.disposed && this.open(), RECONNECT_DELAYS_MS[this.attempts++]);
    };
  }

  private observeTick(tick: number) {
    const sample = tick - (performance.now() * NET_TICK_HZ) / 1000;
    // Follow the fastest packets, and drift down slowly in case the clocks wander.
    this.tickOffset = Number.isNaN(this.tickOffset) ? sample : Math.max(this.tickOffset - 0.02, sample);
  }

  /** The room tick now, estimated; NaN before the first message. */
  serverTick(nowMs = performance.now()) {
    return (nowMs * NET_TICK_HZ) / 1000 + this.tickOffset;
  }

  on(listener: Listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private sendNow(message: ClientMessage) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  send(message: ClientMessage) {
    if (this.welcomed) this.sendNow(message);
  }

  dispose() {
    this.disposed = true;
    this.status = 'closed';
    sessionStorage.removeItem(this.tokenKey);
    this.socket?.close(1000, 'left');
    this.socket = null;
    this.listeners.clear();
  }
}
