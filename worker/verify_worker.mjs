#!/usr/bin/env node
// Verification of the Rumble v4 match server. No Cloudflare login, no wrangler.
//
//   node worker/verify_worker.mjs
//
// Part 1 drives RumbleRoomDO and MatchmakerDO directly with mock sockets, a mock clock and manual
// loop steps, so every rule is checked deterministically: queue pairing, 2v2 seats, invite rooms,
// the pick-2 lock-in snap from 30 s to 5 s, countdown, blast log ordering and validation, hit
// claims, KO credit and scoring, 2.5 s respawns and death-cam swaps, the forced-KO backstop,
// first-to-5 / first-to-8, rematch votes and map reset, reconnect with blast-log replay, forfeits
// and empty-room cleanup. Part 2 runs the real worker entry behind worker/local_server.mjs and
// plays a short 1v1 and a `?duel=XXXX` invite over real WebSockets.
import './register_typescript.mjs';
import assert from 'node:assert/strict';

const worker = await import(new URL('./src/index.ts', import.meta.url).href);
const protocol = await import(new URL('../src/net/v4/wire_protocol.ts', import.meta.url).href);
const { RumbleRoomDO, MatchmakerDO, isOriginAllowed, matchRoute, EMPTY_ROOM_RESET_MS } = worker;
const { NET_RULES, NET_PROTOCOL_VERSION, NET_TICK_HZ } = protocol;

class MockSocket {
  constructor(label) {
    this.label = label;
    this.sent = [];
    this.closed = null;
    this.attachment = null;
  }
  send(data) {
    if (this.closed) throw new Error('socket closed');
    this.sent.push(JSON.parse(data));
  }
  close(code, reason) {
    this.closed = { code, reason };
  }
  serializeAttachment(value) {
    this.attachment = structuredClone(value);
  }
  deserializeAttachment() {
    return structuredClone(this.attachment);
  }
  all(type) {
    return this.sent.filter((message) => message.t === type);
  }
  last(type) {
    const list = this.all(type);
    return list[list.length - 1];
  }
}

class MockStorage {
  map = new Map();
  alarm = null;
  async get(key) {
    return structuredClone(this.map.get(key));
  }
  async put(key, value) {
    this.map.set(key, structuredClone(value));
  }
  async delete(key) {
    return this.map.delete(key);
  }
  async setAlarm(time) {
    this.alarm = time;
  }
  async getAlarm() {
    return this.alarm;
  }
  async deleteAlarm() {
    this.alarm = null;
  }
}

class MockState {
  storage = new MockStorage();
  sockets = [];
  acceptWebSocket(socket) {
    this.sockets.push(socket);
  }
  getWebSockets() {
    return this.sockets.filter((socket) => !socket.closed);
  }
  async blockConcurrencyWhile(callback) {
    return callback();
  }
}

globalThis.WebSocketPair = class {
  constructor() {
    this[0] = new MockSocket('client');
    this[1] = new MockSocket('server');
  }
};
const NativeResponse = globalThis.Response;
globalThis.Response = class extends NativeResponse {
  constructor(body, init = {}) {
    super(body, { ...init, status: init.status === 101 ? 200 : init.status });
    this.webSocket = init.webSocket ?? null;
    this.upgraded = init.status === 101;
  }
  static json(data, init) {
    return NativeResponse.json(data, init);
  }
};

let passed = 0;
let failed = 0;
async function check(name, body) {
  try {
    await body();
    passed++;
    console.log(`ok   ${name}`);
  } catch (error) {
    failed++;
    console.error(`FAIL ${name}\n${error.stack}`);
  }
}

// ------------------------------------------------------------------ room harness
let clock = Date.now();
const TICK_MS = 1000 / NET_TICK_HZ;

function createRoom(releases = []) {
  const state = new MockState();
  const matchmaker = {
    idFromName: (name) => name,
    get: (name) => ({
      fetch: async (request) => {
        releases.push({ name, url: request.url });
        return NativeResponse.json({ ok: true });
      },
    }),
  };
  const room = new RumbleRoomDO(state, { RUMBLE_MANUAL_TICK: '1', MATCHMAKER: matchmaker });
  room.now = () => clock;
  return { room, state, releases };
}

async function open(room, roomId, query) {
  const response = await room.fetch(new Request(`https://room.internal/room/${roomId}?${new URLSearchParams(query)}`, { headers: { Upgrade: 'websocket', 'X-Rumble-Room': roomId } }));
  assert.equal(response.upgraded, true, 'room upgrades the socket');
  // The DO keeps the server end; the mock records what the room sends to it.
  const { state } = roomOf.get(room);
  return state.sockets[state.sockets.length - 1];
}
const roomOf = new Map();
function room1(mode = '1v1', roomId = 'q1-test') {
  const created = createRoom();
  roomOf.set(created.room, created);
  return { ...created, roomId, mode };
}

async function hello(room, socket, name, extra = {}) {
  await room.webSocketMessage(socket, JSON.stringify({ t: 'hello', v: NET_PROTOCOL_VERSION, name, ...extra }));
}
const say = (room, socket, message) => room.webSocketMessage(socket, JSON.stringify(message));
function advance(room, seconds) {
  const steps = Math.round(seconds * 30);
  for (let index = 0; index < steps; index++) {
    clock += 1000 / 30;
    room.step();
  }
}
const stateAt = (p, extra = {}) => ({ p, v: [0, 0, 0], yaw: 0, pitch: 0, ms: 'grounded', cr: false, slot: 'primary', g: null, tp: 0, alive: true, hp: 100, sh: 40, c4: [], ...extra });

/** A 1v1 room with both players in and the match live. */
async function liveDuel() {
  const setup = room1();
  const { room } = setup;
  const a = await open(room, setup.roomId, { mode: '1v1', mm: 'matchmaker-1v1-0' });
  await hello(room, a, 'ALPHA');
  const b = await open(room, setup.roomId, { mode: '1v1', mm: 'matchmaker-1v1-0' });
  await hello(room, b, 'BRAVO');
  await say(room, a, { t: 'loadout', primary: 'rocket_launcher', secondary: 'kinetic_carbine', lock: true });
  await say(room, b, { t: 'loadout', primary: 'frag_mortar', secondary: 'portal_projector', lock: true });
  advance(room, 5.1);
  await say(room, a, { t: 'state', s: stateAt([0, 10, 20]) });
  await say(room, b, { t: 'state', s: stateAt([2.6, 8, 18]) });
  advance(room, 1.6); // past spawn protection
  return { ...setup, a, b };
}

// ------------------------------------------------------------------ part 1: rules
await check('entry: /api/match mount, health route, CORS rules', async () => {
  assert.equal(matchRoute('/api/match/queue'), '/queue');
  assert.equal(matchRoute('/api/match'), '/');
  assert.equal(matchRoute('/room/x'), '/room/x');
  assert.ok(isOriginAllowed('https://rumble.pages.dev', {}));
  assert.ok(isOriginAllowed('http://localhost:5173', {}));
  assert.ok(!isOriginAllowed('https://evil.example', {}));
  assert.ok(isOriginAllowed('https://game.example', { ALLOWED_ORIGINS: 'https://game.example' }));
  const env = { RUMBLE_ROOM: { idFromName: (n) => n, get: () => ({}) } };
  const health = await (await worker.default.fetch(new Request('https://x.dev/api/match/health'), env)).json();
  assert.equal(health.service, protocol.MATCH_API_SERVICE);
  assert.equal(health.protocol, NET_PROTOCOL_VERSION);
  assert.equal((await worker.default.fetch(new Request('https://x.dev/api/match/queue?mode=1v1'), env)).status, 405);
  assert.equal((await worker.default.fetch(new Request('https://x.dev/api/match/health', { headers: { Origin: 'https://evil.example' } }), env)).status, 403);
});

await check('matchmaker: 1v1 pairs two seats per room, 2v2 fills four, release reopens a seat', async () => {
  const matchmaker = new MatchmakerDO(new MockState(), {});
  matchmaker.now = () => clock;
  const seat = async (mode) => (await matchmaker.fetch(new Request(`https://m.internal/queue?mode=${mode}`, { method: 'POST', headers: { 'X-Rumble-Matchmaker': `matchmaker-${mode}-0` } }))).json();
  const [a, b, c] = [await seat('1v1'), await seat('1v1'), await seat('1v1')];
  assert.equal(a.room, b.room);
  assert.notEqual(c.room, a.room);
  assert.match(a.path, /^\/room\/q1-[a-z0-9]+\?mode=1v1&mm=matchmaker-1v1-0$/);
  const quads = [await seat('2v2'), await seat('2v2'), await seat('2v2'), await seat('2v2'), await seat('2v2')];
  assert.equal(new Set(quads.slice(0, 4).map((ticket) => ticket.room)).size, 1);
  assert.notEqual(quads[4].room, quads[0].room);
  // The full 1v1 room loses a player before starting: its seat goes back to the queue.
  await matchmaker.fetch(new Request(`https://m.internal/release?room=${a.room}`, { method: 'POST' }));
  assert.equal((await seat('1v1')).room, c.room, 'older open room first');
  assert.equal((await seat('1v1')).room, a.room, 'released seat is handed out again');
  assert.equal((await matchmaker.fetch(new Request('https://m.internal/queue?mode=3v3', { method: 'POST' }))).status, 400);
});

await check('matchmaker: ?duel=XXXX routes to its private room; bad codes are refused', async () => {
  const matchmaker = new MatchmakerDO(new MockState(), {});
  const ticket = await (await matchmaker.fetch(new Request('https://m.internal/invite?code=K7QZ&mode=1v1', { method: 'POST' }))).json();
  assert.deepEqual([ticket.room, ticket.code, ticket.mode], ['duel-K7QZ', 'K7QZ', '1v1']);
  assert.equal(ticket.path, '/room/duel-K7QZ?mode=1v1&code=K7QZ');
  assert.equal((await matchmaker.fetch(new Request('https://m.internal/invite?code=bad!', { method: 'POST' }))).status, 400);
});

await check('room: welcome, seats, teams; version and capacity refusals', async () => {
  const setup = room1();
  const { room } = setup;
  const a = await open(room, setup.roomId, { mode: '1v1' });
  await hello(room, a, 'ALPHA');
  const welcome = a.last('welcome');
  assert.deepEqual([welcome.seat, welcome.mode, welcome.v], [0, '1v1', NET_PROTOCOL_VERSION]);
  assert.equal(welcome.match.phase, 'waiting');
  assert.ok(welcome.token.length >= 16);
  const old = await open(room, setup.roomId, { mode: '1v1' });
  await say(room, old, { t: 'hello', v: 3, name: 'OLD' });
  assert.equal(old.closed.code, 4000);
  const b = await open(room, setup.roomId, { mode: '1v1' });
  await hello(room, b, 'BRAVO');
  assert.equal(b.last('welcome').seat, 1);
  assert.equal(b.last('welcome').players[1].team, 1);
  const c = await open(room, setup.roomId, { mode: '1v1' });
  await hello(room, c, 'CHARLIE');
  assert.equal(c.closed.code, 4002, 'a started room refuses strangers');
  assert.equal(room.inspect().phase, 'loadout_pick');
});

await check('room: pick-2 window is 30 s, snaps to 5 s once both lock in, ends in a 3 s countdown', async () => {
  const setup = room1();
  const { room } = setup;
  const a = await open(room, setup.roomId, { mode: '1v1' });
  await hello(room, a, 'ALPHA');
  const b = await open(room, setup.roomId, { mode: '1v1' });
  await hello(room, b, 'BRAVO');
  room.step();
  assert.ok(Math.abs(a.last('snap').match.left - NET_RULES.loadoutPickSec) < 0.1);
  advance(room, 3);
  await say(room, a, { t: 'loadout', primary: 'rocket_launcher', secondary: 'rocket_launcher', lock: true });
  assert.equal(room.inspect().seats[0].locked, false, 'two different weapons are required');
  await say(room, a, { t: 'loadout', primary: 'deep_bore', secondary: 'rocket_launcher', lock: true });
  assert.equal(room.inspect().seats[0].locked, false, 'sandbox toys are not PvP weapons');
  await say(room, a, { t: 'loadout', primary: 'thermal_cutter', secondary: 'gravity_sling', lock: true });
  room.step();
  assert.ok(a.last('snap').match.left > 20, 'one lock does not snap the window');
  await say(room, b, { t: 'loadout', primary: 'frag_mortar', secondary: 'portal_projector', lock: true });
  room.step();
  const left = a.last('snap').match.left;
  assert.ok(left <= 5.01 && left > 4.8, `snapped to 5 s (${left})`);
  advance(room, 2.05);
  assert.equal(room.inspect().phase, 'countdown');
  advance(room, 3);
  assert.equal(room.inspect().phase, 'live');
  assert.deepEqual(room.inspect().seats[0].loadout, { primary: 'thermal_cutter', secondary: 'gravity_sling' });
});

await check('room: blast log is ordered, validated, live-only, and echoed to every client', async () => {
  const { room, a, b } = await liveDuel();
  const rocket = { kind: 'sphere', center: [1, 9.5, 12], radiusM: 1.6, strength: 3, seed: 4242, exposeStuds: true };
  await say(room, a, { t: 'blast', op: rocket, cause: 'rocket', fx: { p: [1, 9.5, 12], r: 1.6, source: 'rocket_launcher' } });
  await say(room, b, { t: 'blast', op: { kind: 'sphere', center: [2, 9, 10], radiusM: 1.2, strength: 5.5, seed: 7, exposeStuds: true }, cause: 'charge', fx: { p: [2, 9, 10], r: 1.2, source: 'c4' } });
  await say(room, a, { t: 'blast', op: { kind: 'beam', start: [0, 10, 20], end: [0, 10, 0], radiusM: 0.3, strength: 2 }, cause: 'cutter', fx: null });
  await say(room, a, { t: 'blast', op: { kind: 'sphere', center: [1, 9, 12], radiusM: 40, strength: 3, seed: 1 }, cause: 'rocket', fx: null });
  await say(room, a, { t: 'blast', op: { kind: 'sphere', center: [9999, 9, 12], radiusM: 1, strength: 3, seed: 1 }, cause: 'rocket', fx: null });
  await say(room, a, { t: 'blast', op: rocket, cause: 'collapse', fx: null });
  const seen = b.all('blast').map((message) => [message.b.seq, message.b.seat, message.b.cause]);
  assert.deepEqual(seen, [
    [1, 0, 'rocket'],
    [2, 1, 'charge'],
    [3, 0, 'cutter'],
  ]);
  assert.deepEqual(a.all('blast').map((message) => message.b.seq), [1, 2, 3], 'the shooter sees its own entries in log order');
  assert.deepEqual(b.all('blast')[0].b.op, rocket, 'the op is relayed exactly');
  assert.equal(room.inspect().blasts, 3);
});

await check('room: hit claims are validated and forwarded; KO reports credit, score and respawn in 2.5 s', async () => {
  const { room, a, b } = await liveDuel();
  await say(room, a, { t: 'hit', victim: 1, amount: 85, cause: 'ELIMINATION', kind: 'body', critical: false, airshot: false, structural: false, src: [0, 10, 20] });
  const hit = b.last('hit');
  assert.deepEqual([hit.attacker, hit.victim, hit.amount], [0, 1, 85]);
  await say(room, a, { t: 'hit', victim: 0, amount: 85, cause: 'ELIMINATION', kind: 'body', src: [0, 10, 20] });
  await say(room, a, { t: 'hit', victim: 1, amount: Number.NaN, cause: 'ELIMINATION', kind: 'body', src: [0, 10, 20] });
  await say(room, a, { t: 'hit', victim: 1, amount: 10, cause: 'MADE_UP', kind: 'body', src: [0, 10, 20] });
  assert.equal(b.all('hit').length, 1, 'self hits, NaN and unknown causes are dropped');
  await say(room, a, { t: 'hit', victim: 1, amount: 999, cause: 'AIRSHOT', kind: 'airshot', airshot: true, src: [0, 10, 20] });
  assert.equal(b.last('hit').amount, NET_RULES.maxHitDamage, 'a claim is capped at health plus shield');
  await say(room, b, { t: 'ko', cause: 'AIRSHOT', killer: 0, speed: 0 });
  const ko = a.last('ko');
  assert.deepEqual([ko.victim, ko.killer, ko.cause, ko.scores], [1, 0, 'AIRSHOT', [1, 0]]);
  room.step();
  assert.equal(a.last('snap').match.feed[0].killer, 'ALPHA');
  assert.equal(room.inspect().seats[1].alive, false);
  await say(room, b, { t: 'loadout', primary: 'rocket_launcher', secondary: 'thermal_cutter', lock: false });
  assert.deepEqual(room.inspect().seats[1].loadout, { primary: 'rocket_launcher', secondary: 'thermal_cutter' }, '[M] swap while down');
  await say(room, a, { t: 'loadout', primary: 'gravity_sling', secondary: 'thermal_cutter', lock: false });
  assert.deepEqual(room.inspect().seats[0].loadout, { primary: 'rocket_launcher', secondary: 'kinetic_carbine' }, 'no swap while alive');
  await say(room, a, { t: 'hit', victim: 1, amount: 10, cause: 'ELIMINATION', kind: 'body', src: [0, 10, 20] });
  assert.equal(b.all('hit').length, 2, 'a downed player takes no hits');
  advance(room, 2.4);
  assert.equal(room.inspect().seats[1].alive, false);
  advance(room, 0.2);
  assert.equal(room.inspect().seats[1].alive, true, 'back after 2.5 s');
  await say(room, a, { t: 'hit', victim: 1, amount: 10, cause: 'ELIMINATION', kind: 'body', src: [0, 10, 20] });
  assert.equal(b.all('hit').length, 2, 'spawn protection');
  // A self or environment KO scores for the other team.
  advance(room, 1.6);
  await say(room, a, { t: 'ko', cause: 'BAY_DUNK', killer: 0, speed: 0 });
  assert.deepEqual(b.last('ko').scores, [1, 1]);
  assert.equal(b.last('ko').killer, -1, 'nobody is credited for a self KO');
});

await check('room: relays rocket launches, C4, traces and portals to the other client only', async () => {
  const { room, a, b } = await liveDuel();
  await say(room, a, { t: 'fire', weapon: 'rocket_launcher', o: [0, 11.6, 20], d: [0, 0, -1], proj: { kind: 0, p: [0, 11.6, 19.4], v: [0, 0, -40] } });
  await say(room, b, { t: 'c4', kind: 'thrown', id: 3, p: [2, 9, 18] });
  await say(room, a, { t: 'trace', weapon: 'kinetic_carbine', from: [0, 11.6, 20], to: [2, 9, 18] });
  await say(room, b, { t: 'portal', end: 0, c: [5, 10, 0], n: [-1, 0, 0] });
  await say(room, a, { t: 'portal', end: 0, c: [5, 10, 0], n: [-1, 0, 0] });
  assert.deepEqual(b.last('fire').proj, { kind: 0, p: [0, 11.6, 19.4], v: [0, 0, -40] });
  assert.equal(a.all('fire').length, 0);
  assert.deepEqual([a.last('c4').seat, a.last('c4').kind], [1, 'thrown']);
  assert.equal(b.last('trace').seat, 0);
  assert.equal(a.last('portal').p.seat, 1, 'BRAVO carries the Portal Ring');
  assert.equal(b.all('portal').length, 0, 'no portal without the Portal Ring');
});

await check('room: a victim that ignores validated damage is KO\'d after 1 s', async () => {
  const { room, a, b } = await liveDuel();
  await say(room, a, { t: 'hit', victim: 1, amount: 85, cause: 'ELIMINATION', kind: 'body', src: [0, 10, 20] });
  await say(room, a, { t: 'hit', victim: 1, amount: 85, cause: 'ELIMINATION', kind: 'body', src: [0, 10, 20] });
  advance(room, 0.5);
  assert.equal(a.all('ko').length, 0);
  advance(room, 0.6);
  const ko = a.last('ko');
  assert.deepEqual([ko.victim, ko.killer, ko.forced], [1, 0, true]);
});

await check('room: state reports are bounded; a teleport without a portal is corrected', async () => {
  const { room, a, b } = await liveDuel();
  await say(room, a, { t: 'state', s: stateAt([0, 10, 21]) });
  room.step();
  assert.deepEqual(b.last('snap').players[0].s.p, [0, 10, 21]);
  clock += 1000 / 30;
  await say(room, a, { t: 'state', s: stateAt([60, 10, 21]) });
  assert.deepEqual(a.last('correct').p, [0, 10, 21]);
  await say(room, a, { t: 'state', s: stateAt([60, 10, 21], { tp: 1 }) });
  room.step();
  assert.deepEqual(b.last('snap').players[0].s.p, [60, 10, 21], 'a portal exit bumps tp and is accepted');
  await say(room, a, { t: 'state', s: { ...stateAt([0, 0, 0]), ms: 'flying' } });
  room.step();
  assert.deepEqual(b.last('snap').players[0].s.p, [60, 10, 21], 'malformed states are ignored');
});

await check('room: first to 5 ends the 1v1 with VICTORY / DEFEAT; rematch needs every vote and resets the city', async () => {
  const { room, a, b } = await liveDuel();
  await say(room, a, { t: 'blast', op: { kind: 'sphere', center: [1, 9.5, 12], radiusM: 1.6, strength: 3, seed: 1 }, cause: 'rocket', fx: null });
  for (let ko = 0; ko < 5; ko++) {
    await say(room, b, { t: 'ko', cause: 'ELIMINATION', killer: 0, speed: 0 });
    advance(room, 2.6);
  }
  const end = room.inspect();
  assert.deepEqual([end.phase, end.winner, end.scores], ['match_end', 0, [5, 0]]);
  await say(room, b, { t: 'ko', cause: 'ELIMINATION', killer: 0, speed: 0 });
  assert.deepEqual(room.inspect().scores, [5, 0], 'no scoring after the end');
  await say(room, a, { t: 'rematch' });
  room.step();
  assert.deepEqual(b.last('snap').match.votes, [0]);
  assert.equal(room.inspect().phase, 'match_end');
  await say(room, b, { t: 'rematch' });
  assert.equal(a.last('rematch').matches, 1);
  const again = room.inspect();
  assert.deepEqual([again.phase, again.scores, again.blasts, again.winner], ['countdown', [0, 0], 0, -1]);
  assert.deepEqual(again.seats[0].loadout, { primary: 'rocket_launcher', secondary: 'kinetic_carbine' }, 'kits are kept');
  advance(room, 3.05);
  assert.equal(room.inspect().phase, 'live');
});

await check('room: 2v2 alternates teams, rejects friendly fire, credits teams and ends at 8', async () => {
  const setup = room1('2v2', 'q2-test');
  const { room } = setup;
  const sockets = [];
  for (const name of ['A', 'B', 'C', 'D']) {
    const socket = await open(room, setup.roomId, { mode: '2v2' });
    await hello(room, socket, name);
    sockets.push(socket);
  }
  assert.deepEqual(sockets.map((socket) => socket.last('welcome').seat), [0, 1, 2, 3]);
  assert.deepEqual(sockets[3].last('roster').players.map((entry) => entry.team), [0, 1, 0, 1]);
  for (const socket of sockets) await say(room, socket, { t: 'loadout', primary: 'rocket_launcher', secondary: 'frag_mortar', lock: true });
  advance(room, 5.1);
  for (const [index, socket] of sockets.entries()) await say(room, socket, { t: 'state', s: stateAt([index * 2, 10, 10]) });
  advance(room, 1.6);
  await say(room, sockets[0], { t: 'hit', victim: 2, amount: 50, cause: 'ELIMINATION', kind: 'body', src: [0, 10, 10] });
  assert.equal(sockets[2].all('hit').length, 0, 'no friendly fire');
  await say(room, sockets[0], { t: 'hit', victim: 3, amount: 50, cause: 'ELIMINATION', kind: 'body', src: [0, 10, 10] });
  assert.equal(sockets[3].all('hit').length, 1);
  for (let ko = 0; ko < 8; ko++) {
    await say(room, sockets[ko % 2 === 0 ? 1 : 3], { t: 'ko', cause: 'ELIMINATION', killer: ko % 2 === 0 ? 2 : 0, speed: 0 });
    advance(room, 2.6);
  }
  const end = room.inspect();
  assert.deepEqual([end.phase, end.winner, end.scores], ['match_end', 0, [8, 0]]);
  assert.deepEqual(end.seats.map((seat) => seat.kos), [4, 0, 4, 0]);
});

await check('room: reconnect with the seat token replays the whole blast log', async () => {
  const { room, a, b } = await liveDuel();
  for (let index = 0; index < 4; index++) await say(room, a, { t: 'blast', op: { kind: 'sphere', center: [index, 9.5, 12], radiusM: 1.6, strength: 3, seed: index }, cause: 'rocket', fx: null });
  const token = b.last('welcome').token;
  b.closed = { code: 1006 };
  await room.webSocketClose(b);
  assert.equal(room.inspect().seats[1].connected, false);
  assert.equal(room.inspect().phase, 'live', 'a dropped player keeps the match running');
  const back = await open(room, 'q1-test', { mode: '1v1' });
  await hello(room, back, 'BRAVO', { token });
  const welcome = back.last('welcome');
  assert.equal(welcome.seat, 1);
  assert.deepEqual(welcome.blasts.map((blast) => blast.seq), [1, 2, 3, 4]);
  assert.equal(welcome.match.phase, 'live');
  assert.equal(room.inspect().seats[1].connected, true);
});

await check('room: disconnect cleanup (queue seat release, forfeit after 15 s, empty-room reset)', async () => {
  const setup = room1();
  const { room, releases } = setup;
  const a = await open(room, setup.roomId, { mode: '1v1', mm: 'matchmaker-1v1-0' });
  await hello(room, a, 'ALPHA');
  a.closed = { code: 1001 };
  await room.webSocketClose(a);
  assert.equal(room.inspect().seats.length, 0, 'a waiting seat is freed at once');
  assert.match(releases[0].url, /\/release\?room=q1-test$/);
  assert.equal(releases[0].name, 'matchmaker-1v1-0');

  const duel = await liveDuel();
  duel.b.closed = { code: 1006 };
  await duel.room.webSocketClose(duel.b);
  advance(duel.room, NET_RULES.forfeitSec - 1);
  assert.equal(duel.room.inspect().phase, 'live');
  advance(duel.room, 1.2);
  assert.deepEqual([duel.room.inspect().phase, duel.room.inspect().winner], ['match_end', 0], 'the absent team forfeits');
  duel.a.closed = { code: 1001 };
  await duel.room.webSocketClose(duel.a);
  const state = roomOf.get(duel.room).state;
  assert.ok(state.storage.alarm >= clock + EMPTY_ROOM_RESET_MS - 1000, 'an empty room schedules its reset');
  assert.equal(duel.room.inspect().looping, false);
  await duel.room.alarm();
  assert.deepEqual([duel.room.inspect().phase, duel.room.inspect().seats.length, duel.room.inspect().meta], ['waiting', 0, null]);
});

// ------------------------------------------------------------------ part 2: real sockets
const { startLocalMatchServer } = await import(new URL('./local_server.mjs', import.meta.url).href);

async function client(server, ticket, name) {
  const socket = new WebSocket(`${server.url.replace('http', 'ws')}/api/match${ticket.path}`);
  const messages = [];
  socket.onmessage = (event) => messages.push(JSON.parse(event.data));
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  socket.send(JSON.stringify({ t: 'hello', v: NET_PROTOCOL_VERSION, name }));
  const send = (message) => socket.send(JSON.stringify(message));
  const waitFor = async (predicate, timeoutMs = 8000) => {
    const start = Date.now();
    for (;;) {
      const found = messages.find(predicate);
      if (found) return found;
      if (Date.now() - start > timeoutMs) throw new Error(`${name}: timed out; last ${JSON.stringify(messages.slice(-2))}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  return { socket, messages, send, waitFor };
}

await check('network: queued 1v1 and a ?duel invite play over real WebSockets through the worker entry', async () => {
  const server = await startLocalMatchServer({ port: 0 });
  try {
    const queue = async () => (await fetch(`${server.url}/api/match/queue?mode=1v1`, { method: 'POST' })).json();
    const [ticketA, ticketB] = [await queue(), await queue()];
    assert.equal(ticketA.room, ticketB.room);
    const a = await client(server, ticketA, 'ALPHA');
    const b = await client(server, ticketB, 'BRAVO');
    await a.waitFor((message) => message.t === 'snap' && message.match.phase === 'loadout_pick');
    a.send({ t: 'loadout', primary: 'rocket_launcher', secondary: 'kinetic_carbine', lock: true });
    b.send({ t: 'loadout', primary: 'frag_mortar', secondary: 'thermal_cutter', lock: true });
    await b.waitFor((message) => message.t === 'snap' && message.match.phase === 'live', 8000);
    a.send({ t: 'state', s: stateAt([0, 10, 20]) });
    await b.waitFor((message) => message.t === 'snap' && message.players[0].s?.p[2] === 20);
    a.send({ t: 'blast', op: { kind: 'sphere', center: [1, 9.5, 12], radiusM: 1.6, strength: 3, seed: 9 }, cause: 'rocket', fx: { p: [1, 9.5, 12], r: 1.6, source: 'rocket_launcher' } });
    assert.equal((await b.waitFor((message) => message.t === 'blast')).b.seq, 1);
    b.send({ t: 'ko', cause: 'ELIMINATION', killer: 0, speed: 0 });
    assert.deepEqual((await a.waitFor((message) => message.t === 'ko')).scores, [1, 0]);

    const invite = await (await fetch(`${server.url}/api/match/invite?code=ZX42&mode=1v1`, { method: 'POST' })).json();
    const host = await client(server, invite, 'HOST');
    const guest = await client(server, invite, 'GUEST');
    const welcome = await guest.waitFor((message) => message.t === 'welcome');
    assert.deepEqual([welcome.room, welcome.code, welcome.seat], ['duel-ZX42', 'ZX42', 1]);
    await host.waitFor((message) => message.t === 'snap' && message.match.phase === 'loadout_pick');
    const intruder = await client(server, invite, 'THIRD');
    await intruder.waitFor((message) => message.t === 'error' && message.code === 'started');
    for (const socket of [a, b, host, guest, intruder]) socket.socket.close();
  } finally {
    await server.close();
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
