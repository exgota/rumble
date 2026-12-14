#!/usr/bin/env node
// Local smoke test for the Rumble PvP Durable Object. No Cloudflare login, no wrangler,
// no dependencies: Node (>= 23.6, native TypeScript type stripping) imports worker/src/index.ts
// directly, and in-memory mocks stand in for DurableObjectState, storage, and hibernatable
// WebSockets. Ticks are driven manually so the test is deterministic.
//
// Usage: node worker/verify_worker.mjs

import assert from 'node:assert/strict';

const workerModule = await import(new URL('./src/index.ts', import.meta.url).href);
const {
  RumbleRoomDO,
  MatchmakerDO,
  buildGameplayLayout,
  TOOL_SPECIFICATIONS,
  MAX_PLAYERS,
  KEY_BODY_ID_SAFE,
  KEY_BODY_ID_VEHICLE_BASE,
  MATCH_DURATION_SEC,
  MATCH_INTERMISSION_SEC,
  MATCHMAKER_ROOM_TTL_MS,
  MODE_KO_TARGET,
  RESPAWN_SEC,
  MAX_HP,
  SPAWN_POINTS,
  ARENA_LAND_HALF_EXTENT,
} = workerModule;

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
  messages(type) {
    return this.sent.filter((message) => message.type === type);
  }
  lastSnapshot() {
    const snapshots = this.messages('snapshot');
    return snapshots[snapshots.length - 1];
  }
}

class MockStorage {
  constructor() {
    this.map = new Map();
    this.alarm = null;
  }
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
  constructor(storage = new MockStorage()) {
    this.storage = storage;
    this.sockets = [];
  }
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

// WebSocketPair + Response({ webSocket }) stand-ins so the DO's fetch() upgrade path runs in Node.
globalThis.WebSocketPair = class {
  constructor() {
    this[0] = new MockSocket('client');
    this[1] = new MockSocket('server');
  }
};
const NativeResponse = globalThis.Response;
globalThis.Response = class extends NativeResponse {
  constructor(body, init = {}) {
    const status = init.status === 101 ? 200 : init.status;
    super(body, { ...init, status });
    this.webSocket = init.webSocket ?? null;
    this.upgradeStatus = init.status;
  }
  static json(data, init) {
    return NativeResponse.json(data, init);
  }
};

let passed = 0;
async function check(name, body) {
  try {
    await body();
    passed++;
    console.log(`ok   ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}\n${error.stack}`);
    process.exitCode = 1;
  }
}

let clockMs = 1_000_000;
const state = new MockState();
const room = new RumbleRoomDO(state, { RUMBLE_MANUAL_TICK: '1' });
room.now = () => clockMs;
const advance = (ticks = 1) => {
  for (let index = 0; index < ticks; index++) {
    clockMs += 50;
    room.step();
  }
};

async function connect(name) {
  const response = await room.fetch(
    new Request('https://rumble.test/room/demo', { headers: { Upgrade: 'websocket', 'X-Rumble-Room': 'demo' } }),
  );
  assert.equal(response.upgradeStatus, 101, 'upgrade returns 101');
  const server = state.sockets[state.sockets.length - 1];
  await room.webSocketMessage(server, JSON.stringify({ type: 'join', roomId: 'demo', playerName: name }));
  return server;
}

const send = (socket, message) => room.webSocketMessage(socket, JSON.stringify(message));

let alice;
let bob;
let aliceId;
let bobId;

await check('room join sends welcome with seed, tick, roomId', async () => {
  alice = await connect('Alice');
  bob = await connect('Bob<script>');
  const welcome = alice.messages('welcome')[0];
  assert.ok(welcome, 'alice welcomed');
  assert.equal(welcome.roomId, 'demo');
  assert.ok(Number.isInteger(welcome.seed) && welcome.seed > 0);
  aliceId = welcome.playerId;
  bobId = bob.messages('welcome')[0].playerId;
  assert.notEqual(aliceId, bobId);
  advance();
  const snapshot = alice.lastSnapshot();
  assert.equal(snapshot.players.length, 2);
  const bobView = snapshot.players.find((player) => player.id === bobId);
  assert.equal(bobView.name, 'Bobscript', 'names are sanitized');
  assert.equal(room.inspect().players, 2);
});

await check('input sequence is acknowledged per player (ackSeq) and position accepted', async () => {
  const before = alice.lastSnapshot().players.find((player) => player.id === aliceId).pos;
  const target = [before[0] + 0.5, 0, before[2]];
  await send(alice, { type: 'input', seq: 1, tick: 1, pos: target, yaw: 0.3, pitch: 0, tool: 'rocket' });
  await send(alice, { type: 'input', seq: 2, tick: 2, pos: target, yaw: 0.3, pitch: 0, tool: 'rocket' });
  await send(alice, { type: 'input', seq: 2, tick: 2, pos: [999, 0, 999], yaw: 0, pitch: 0, tool: 'rocket' }); // stale dupe
  advance();
  const snapshot = bob.lastSnapshot();
  assert.equal(snapshot.ackSeq[aliceId], 2);
  assert.equal(snapshot.ackSeq[bobId], -1);
  const aliceView = snapshot.players.find((player) => player.id === aliceId);
  assert.deepEqual(aliceView.pos, target);
  assert.equal(aliceView.yaw, 0.3);
});

await check('teleport attempts are clamped to the speed budget', async () => {
  const start = alice.lastSnapshot().players.find((player) => player.id === aliceId).pos;
  await send(alice, { type: 'input', seq: 3, tick: 3, pos: [start[0] + 200, 0, start[2]], yaw: 0, pitch: 0, tool: 'rocket' });
  advance();
  const moved = alice.lastSnapshot().players.find((player) => player.id === aliceId).pos[0] - start[0];
  assert.ok(moved > 0 && moved < 5, `moved ${moved} m, expected clamp < 5 m`);
});

await check('rocket blast broadcasts knockback impulse and ragdoll timer to all players', async () => {
  const bobPos = bob.lastSnapshot().players.find((player) => player.id === bobId).pos;
  const alicePos = alice.lastSnapshot().players.find((player) => player.id === aliceId).pos;
  // Aim from Alice's eye at the ground right next to Bob.
  const origin = [alicePos[0], alicePos[1] + 1.6, alicePos[2]];
  const aimPoint = [bobPos[0] + 1, 0, bobPos[2]];
  const direction = [aimPoint[0] - origin[0], aimPoint[1] - origin[1], aimPoint[2] - origin[2]];
  await send(alice, { type: 'input', seq: 4, tick: 4, pos: alicePos, yaw: 0, pitch: 0, tool: 'rocket', fire: { origin, dir: direction } });
  advance();
  const snapshot = bob.lastSnapshot();
  const knockbacks = snapshot.events.filter((event) => event.kind === 'knockback');
  const explosions = snapshot.events.filter((event) => event.kind === 'explosion');
  assert.equal(explosions.length, 1, 'one explosion event');
  assert.ok(knockbacks.length >= 1, 'knockback event broadcast');
  const bobView = snapshot.players.find((player) => player.id === bobId);
  assert.ok(bobView.ragdollSec > 0.5, `bob ragdolling (${bobView.ragdollSec}s)`);
  const speed = Math.hypot(...bobView.knockbackVel);
  assert.ok(speed > 3, `bob knockback velocity ${speed}`);
  // Alice receives the identical authoritative broadcast.
  assert.deepEqual(alice.lastSnapshot().players, snapshot.players);
});

await check('server owns ragdolled position, then hands it back after landing', async () => {
  const startY = bob.lastSnapshot().players.find((player) => player.id === bobId).pos;
  await send(bob, { type: 'input', seq: 1, tick: 1, pos: [0, 0, 0], yaw: 0, pitch: 0, tool: 'rocket' });
  advance();
  const during = bob.lastSnapshot().players.find((player) => player.id === bobId);
  assert.notDeepEqual(during.pos, [0, 0, 0], 'client position ignored while ragdolled');
  advance(80);
  const after = bob.lastSnapshot().players.find((player) => player.id === bobId);
  assert.equal(after.ragdollSec, 0);
  assert.deepEqual(after.knockbackVel, [0, 0, 0]);
  assert.equal(after.pos[1], 0, 'landed on the ground');
  assert.ok(startY, 'had a start position');
});

await check('per-tool cooldown is persistent (no slot-switch bypass)', async () => {
  const alicePos = alice.lastSnapshot().players.find((player) => player.id === aliceId).pos;
  const origin = [alicePos[0], 1.6, alicePos[2]];
  const fire = { origin, dir: [0, -1, 0.2] };
  await send(alice, { type: 'input', seq: 5, tick: 5, pos: alicePos, yaw: 0, pitch: 0, tool: 'rocket', fire });
  await send(alice, { type: 'input', seq: 6, tick: 6, pos: alicePos, yaw: 0, pitch: 0, tool: 'cutter' });
  await send(alice, { type: 'input', seq: 7, tick: 7, pos: alicePos, yaw: 0, pitch: 0, tool: 'rocket', fire });
  advance();
  const explosions = alice.lastSnapshot().events.filter((event) => event.kind === 'explosion');
  assert.equal(explosions.length, 1, 'second rocket within 0.8 s cooldown rejected');
  assert.equal(TOOL_SPECIFICATIONS.rocket.cooldownSec, 0.8);
  advance(80); // let Alice's rocket-jump self-knockback land
});

await check('broken chunk ids sync as deltas; late joiners get the full set', async () => {
  const layout = buildGameplayLayout(alice.messages('welcome')[0].seed);
  const target = layout.chunks.find((chunk) => chunk.buildingIndex === 0 && chunk.floor === 0 && chunk.cellX === 1 && chunk.cellZ === 2);
  const alicePos = alice.lastSnapshot().players.find((player) => player.id === aliceId).pos;
  // Walk Alice next to the Meridian tower's south face in budgeted steps.
  let seq = 100;
  let position = [...alicePos];
  const goal = [target.center[0], 0, target.center[2] + 8];
  while (Math.hypot(goal[0] - position[0], goal[2] - position[2]) > 0.01) {
    const dx = goal[0] - position[0];
    const dz = goal[2] - position[2];
    const distance = Math.hypot(dx, dz);
    const step = Math.min(distance, 1.5);
    position = [position[0] + (dx / distance) * step, 0, position[2] + (dz / distance) * step];
    await send(alice, { type: 'input', seq: seq++, tick: seq, pos: position, yaw: 0, pitch: 0, tool: 'rocket' });
    advance();
  }
  const placed = alice.lastSnapshot().players.find((player) => player.id === aliceId).pos;
  assert.ok(Math.hypot(placed[0] - goal[0], placed[2] - goal[2]) < 0.05, `alice at goal (${placed})`);
  clockMs += 5_000; // clear cooldowns
  const origin = [goal[0], 1.6, goal[2]];
  const direction = [target.center[0] - origin[0], target.center[1] - origin[1], target.center[2] - origin[2]];
  await send(alice, { type: 'input', seq: seq++, tick: seq, pos: goal, yaw: 0, pitch: 0, tool: 'rocket', fire: { origin, dir: direction } });
  advance();
  const delta = bob.lastSnapshot().brokenChunkIds;
  assert.ok(delta.includes(target.id), `targeted chunk ${target.id} broken`);
  assert.ok(delta.length >= 1);
  advance();
  assert.deepEqual(bob.lastSnapshot().brokenChunkIds, [], 'next snapshot carries no repeated ids (delta)');

  const carol = await connect('Carol');
  advance();
  const full = carol.lastSnapshot().brokenChunkIds;
  assert.ok(full.length >= delta.length && delta.every((id) => full.includes(id)), 'late joiner receives full broken set');
  assert.equal(room.inspect().brokenCount, full.length);
});

await check('support graph: cutting a whole ground floor drops the tower and the penthouse safe', async () => {
  const layout = buildGameplayLayout(alice.messages('welcome')[0].seed);
  const safeBefore = alice.lastSnapshot().keyBodies.find((body) => body.id === KEY_BODY_ID_SAFE).pos[1];
  // Directly break every Meridian ground-floor chunk through the authoritative path.
  const internals = room;
  for (const chunk of layout.chunks.filter((c) => c.buildingIndex === 0 && c.floor === 0)) {
    internals.breakChunksNear(chunk.center, 0.1);
  }
  advance(120);
  const meridian = layout.chunks.filter((chunk) => chunk.buildingIndex === 0).map((chunk) => chunk.id);
  const broken = new Set(state.sockets[2].sent.filter((m) => m.type === 'snapshot').flatMap((m) => m.brokenChunkIds));
  assert.ok(meridian.every((id) => broken.has(id)), 'all Meridian chunks lost support');
  const safeAfter = alice.lastSnapshot().keyBodies.find((body) => body.id === KEY_BODY_ID_SAFE).pos[1];
  assert.ok(safeAfter < safeBefore - 10, `safe fell from ${safeBefore} to ${safeAfter}`);
});

await check('room reset clears breaks, restores key bodies, emits reset event', async () => {
  await send(bob, { type: 'request_reset' });
  advance();
  const snapshot = alice.lastSnapshot();
  assert.ok(snapshot.events.some((event) => event.kind === 'reset'));
  assert.equal(room.inspect().brokenCount, 0);
  const layout = buildGameplayLayout(alice.messages('welcome')[0].seed);
  assert.deepEqual(snapshot.keyBodies.find((body) => body.id === KEY_BODY_ID_SAFE).pos, layout.keyBodies[0].pos);
  await send(bob, { type: 'request_reset' }); // rate limited
  advance();
  assert.ok(!alice.lastSnapshot().events.some((event) => event.kind === 'reset'), 'reset rate limited');
});

await check(`room caps at ${MAX_PLAYERS} players`, async () => {
  const extra = [];
  for (let index = 0; index < MAX_PLAYERS; index++) extra.push(await connect(`Extra${index}`));
  const rejected = extra.filter((socket) => socket.closed?.code === 4001);
  assert.equal(room.inspect().players, MAX_PLAYERS);
  assert.equal(rejected.length, 3, 'three over-capacity joins rejected (3 already joined + 8 attempts)');
});

await check('malformed and oversized messages are ignored or closed', async () => {
  await room.webSocketMessage(alice, '{not json');
  await room.webSocketMessage(alice, JSON.stringify({ type: 'input', seq: 9999, tick: 1, pos: [NaN, 0, 0], yaw: 0, pitch: 0, tool: 'rocket' }));
  advance();
  assert.notEqual(alice.lastSnapshot().ackSeq[aliceId], 9999, 'NaN input rejected');
  const spare = new MockSocket('spare');
  await room.webSocketMessage(spare, 'x'.repeat(5000));
  assert.equal(spare.closed?.code, 1009);
});

await check('idle room suspends its tick and rehydrates from storage after hibernation', async () => {
  clockMs += 60_000;
  advance();
  // A fresh object on the same storage + sockets models wake-from-hibernation.
  const revived = new RumbleRoomDO(state, { RUMBLE_MANUAL_TICK: '1' });
  revived.now = () => clockMs;
  await revived.fetch(new Request('https://rumble.test/room/demo', { headers: { 'X-Rumble-Room': 'demo' } }));
  const info = revived.inspect();
  assert.equal(info.players, MAX_PLAYERS, 'players restored from socket attachments');
  assert.equal(info.seed, room.inspect().seed, 'seed restored from storage');
  for (const socket of [...state.sockets]) await revived.webSocketClose(socket);
  assert.equal(revived.inspect().players, 0);
  assert.equal(state.storage.alarm, null, 'watchdog alarm cleared when empty');
});

await check('worker entry routes /room/<id> and /health', async () => {
  const entry = workerModule.default;
  const calls = [];
  const env = {
    RUMBLE_ROOM: {
      idFromName: (name) => `id:${name}`,
      get: (id) => ({
        fetch: async (request) => {
          calls.push({ id, room: request.headers.get('X-Rumble-Room') });
          return new NativeResponse('ok');
        },
      }),
    },
  };
  const health = await entry.fetch(new Request('https://rumble.test/health'), env);
  assert.equal((await health.json()).ok, true);
  await entry.fetch(new Request('https://rumble.test/room/abc-123'), env);
  assert.deepEqual(calls[0], { id: 'id:abc-123', room: 'abc-123' });
  const invalid = await entry.fetch(new Request('https://rumble.test/room/bad%20id!'), env);
  assert.equal(invalid.status, 400);
});


// ---------------------------------------------------------------------------
// Matchmaking, sharded deathmatch rooms, and CORS (all through the worker entry)
// ---------------------------------------------------------------------------

/** In-memory Durable Object namespace: one object (with its own state) per name. */
function createNamespace(construct) {
  const objects = new Map();
  return {
    objects,
    idFromName: (name) => `id:${name}`,
    get(id) {
      if (!objects.has(id)) {
        const objectState = new MockState();
        const instance = construct(objectState);
        objects.set(id, { instance, state: objectState });
      }
      return objects.get(id).instance;
    },
    entry(id) {
      return objects.get(id);
    },
  };
}

let arenaClockMs = 5_000_000;
const roomNamespace = createNamespace((objectState) => {
  const instance = new RumbleRoomDO(objectState, { RUMBLE_MANUAL_TICK: '1' });
  instance.now = () => arenaClockMs;
  return instance;
});
const matchmakerNamespace = createNamespace((objectState) => {
  const instance = new MatchmakerDO(objectState, {});
  instance.now = () => arenaClockMs;
  return instance;
});
const arenaEnv = { RUMBLE_ROOM: roomNamespace, MATCHMAKER: matchmakerNamespace, ALLOWED_ORIGINS: '' };
const entry = workerModule.default;
const PAGES_ORIGIN = 'https://rumble-sf.pages.dev';

async function matchmake(mode, origin = PAGES_ORIGIN) {
  const response = await entry.fetch(
    new Request(`https://rumble-pvp.example.workers.dev/matchmake?mode=${mode}`, { method: 'POST', headers: { Origin: origin } }),
    arenaEnv,
  );
  assert.equal(response.status, 200, `matchmake ${mode} status`);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin, 'matchmake response carries CORS');
  return response.json();
}

/** Opens the WebSocket at the ticket's wsPath through the worker entry, then joins. */
async function joinTicket(ticket, name) {
  const response = await entry.fetch(
    new Request(`https://rumble-pvp.example.workers.dev${ticket.wsPath}`, { headers: { Upgrade: 'websocket', Origin: PAGES_ORIGIN } }),
    arenaEnv,
  );
  assert.equal(response.upgradeStatus, 101, 'arena upgrade returns 101');
  const { instance, state: roomState } = roomNamespace.entry(`id:${ticket.roomId}`);
  const socket = roomState.sockets[roomState.sockets.length - 1];
  await instance.webSocketMessage(
    socket,
    JSON.stringify({ type: 'join', roomId: ticket.roomId, playerName: name, mode: ticket.mode, team: ticket.team }),
  );
  return { socket, room: instance, id: socket.messages('welcome')[0]?.playerId };
}

function arenaStep(room, ticks = 1) {
  for (let index = 0; index < ticks; index++) {
    arenaClockMs += 50;
    room.step();
  }
}

const runtimeOf = (room, playerId) => [...room.players.values()].find((player) => player.attachment.playerId === playerId);
const viewOf = (socket, playerId) => socket.lastSnapshot().players.find((player) => player.id === playerId);

await check('CORS: *.pages.dev and localhost preflights pass, other origins are refused', async () => {
  const preflight = (origin) =>
    entry.fetch(
      new Request('https://rumble-pvp.example.workers.dev/matchmake?mode=deathmatch_1v1', {
        method: 'OPTIONS',
        headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' },
      }),
      arenaEnv,
    );
  for (const origin of [PAGES_ORIGIN, 'https://3f2a1c.rumble-sf.pages.dev', 'http://localhost:5173', 'http://127.0.0.1:4173']) {
    const response = await preflight(origin);
    assert.equal(response.status, 204, `${origin} preflight`);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
    assert.match(response.headers.get('Access-Control-Allow-Methods'), /POST/);
    assert.match(response.headers.get('Access-Control-Allow-Headers'), /Content-Type/);
    assert.equal(response.headers.get('Vary'), 'Origin');
  }
  for (const origin of ['https://evil.example', 'http://rumble-sf.pages.dev', 'https://pages.dev.evil.example']) {
    assert.equal((await preflight(origin)).status, 403, `${origin} refused`);
  }
  const health = await entry.fetch(new Request('https://rumble-pvp.example.workers.dev/health', { headers: { Origin: PAGES_ORIGIN } }), arenaEnv);
  assert.equal(health.headers.get('Access-Control-Allow-Origin'), PAGES_ORIGIN);
  const listed = await entry.fetch(
    new Request('https://rumble-pvp.example.workers.dev/health', { headers: { Origin: 'https://rumble.example.com' } }),
    { ...arenaEnv, ALLOWED_ORIGINS: 'https://rumble.example.com' },
  );
  assert.equal(listed.status, 200, 'ALLOWED_ORIGINS extends the built-in list');
  const getMatchmake = await entry.fetch(new Request('https://rumble-pvp.example.workers.dev/matchmake?mode=deathmatch_1v1'), arenaEnv);
  assert.equal(getMatchmake.status, 405, 'matchmake requires POST');
  const badMode = await entry.fetch(new Request('https://rumble-pvp.example.workers.dev/matchmake?mode=battle_royale', { method: 'POST' }), arenaEnv);
  assert.equal(badMode.status, 400, 'unknown mode rejected');
});

let duelTickets;
await check('1v1 matchmaking pairs two players, then overflows into a new sharded room', async () => {
  duelTickets = [await matchmake('deathmatch_1v1'), await matchmake('deathmatch_1v1'), await matchmake('deathmatch_1v1')];
  const [first, second, third] = duelTickets;
  assert.equal(first.roomId, second.roomId, 'first two share a room');
  assert.notEqual(third.roomId, first.roomId, 'third player gets a freshly minted room');
  assert.deepEqual([first.team, second.team, third.team], [0, 1, 0]);
  assert.equal(first.maxPlayers, 2);
  assert.equal(first.mode, 'deathmatch_1v1');
  assert.match(first.roomId, /^d1-[a-z0-9]{12}$/);
  assert.equal(first.wsPath, `/room/${first.roomId}?mode=deathmatch_1v1&team=0`);
  // Each room id maps to its own Durable Object; the matchmaker is one object per mode.
  const a = await joinTicket(first, 'Ana');
  await joinTicket(second, 'Ben');
  await joinTicket(third, 'Cy');
  assert.ok(roomNamespace.entry(`id:${first.roomId}`) && roomNamespace.entry(`id:${third.roomId}`));
  assert.notEqual(roomNamespace.entry(`id:${first.roomId}`).instance, roomNamespace.entry(`id:${third.roomId}`).instance);
  assert.equal(a.room.inspect().players, 2);
  assert.equal(roomNamespace.entry(`id:${third.roomId}`).instance.inspect().players, 1);
  assert.equal([...matchmakerNamespace.objects.keys()].filter((id) => id.includes('deathmatch_1v1')).length, 1);
  const stats = matchmakerNamespace.entry('id:matchmaker-deathmatch_1v1-0').instance.inspect();
  assert.equal(stats.roomsMinted, 2);
  assert.equal(stats.openRooms.length, 1, 'only the half-filled overflow room stays open');
});

await check('2v2 matchmaking balances teams 2/2 and mints a new room for player five', async () => {
  const tickets = [];
  for (let index = 0; index < 5; index++) tickets.push(await matchmake('deathmatch_2v2'));
  const room = tickets[0].roomId;
  assert.ok(tickets.slice(0, 4).every((ticket) => ticket.roomId === room), 'first four share a room');
  assert.notEqual(tickets[4].roomId, room);
  assert.deepEqual(tickets.slice(0, 4).map((ticket) => ticket.team).sort(), [0, 0, 1, 1]);
  assert.equal(tickets[0].maxPlayers, 4);
  const joined = [];
  for (const [index, ticket] of tickets.slice(0, 4).entries()) joined.push(await joinTicket(ticket, `P${index}`));
  const roomObject = joined[0].room;
  const teams = [...roomObject.players.values()].map((player) => player.attachment.team).sort();
  assert.deepEqual(teams, [0, 0, 1, 1], 'room honors balanced teams');
  // A fifth socket forced into the full room is refused.
  const extra = await entry.fetch(
    new Request(`https://rumble-pvp.example.workers.dev/room/${room}?mode=deathmatch_2v2&team=0`, { headers: { Upgrade: 'websocket' } }),
    arenaEnv,
  );
  assert.equal(extra.upgradeStatus, 101);
  const sockets = roomNamespace.entry(`id:${room}`).state.sockets;
  const stray = sockets[sockets.length - 1];
  await roomObject.webSocketMessage(stray, JSON.stringify({ type: 'join', roomId: room, playerName: 'Late', team: 0 }));
  assert.equal(stray.closed?.code, 4001, 'over-capacity join closed');
  assert.equal(roomObject.inspect().match.started, true, 'full room starts the round');
});

await check('matchmaker expires open rooms idle for 120 s', async () => {
  const lonely = await matchmake('open_chaos');
  arenaClockMs += MATCHMAKER_ROOM_TTL_MS - 1_000;
  const stillOpen = await matchmake('open_chaos');
  assert.equal(stillOpen.roomId, lonely.roomId, 'room still open before the TTL');
  assert.equal(lonely.maxPlayers, 8);
  arenaClockMs += MATCHMAKER_ROOM_TTL_MS + 1;
  const fresh = await matchmake('open_chaos');
  assert.notEqual(fresh.roomId, lonely.roomId, 'stale room dropped from the queue');
  assert.match(fresh.roomId, /^oc-/);
});

let duel;
await check('deathmatch room: welcome carries mode/team, snapshot carries HP and the match clock', async () => {
  // The half-filled overflow room from the pairing check went stale in the TTL check, so
  // this pair gets a fresh room with clean round state.
  const tickets = [await matchmake('deathmatch_1v1'), await matchmake('deathmatch_1v1')];
  assert.equal(tickets[0].roomId, tickets[1].roomId);
  const red = await joinTicket(tickets[0], 'Red');
  const blue = await joinTicket(tickets[1], 'Blue');
  duel = { room: red.room, red, blue };
  const welcome = red.socket.messages('welcome')[0];
  assert.equal(welcome.mode, 'deathmatch_1v1');
  assert.equal(welcome.team, 0);
  assert.equal(blue.socket.messages('welcome')[0].team, 1);
  arenaStep(duel.room);
  const snapshot = red.socket.lastSnapshot();
  assert.deepEqual(snapshot.match, { mode: 'deathmatch_1v1', timeLeftSec: MATCH_DURATION_SEC, teamScores: [0, 0], winner: null });
  const redView = viewOf(red.socket, red.id);
  assert.equal(redView.hp, MAX_HP);
  assert.equal(redView.team, 0);
  assert.deepEqual(redView.pos, SPAWN_POINTS[0][0], 'team 0 spawns on the hilltop');
  assert.deepEqual(viewOf(red.socket, blue.id).pos, SPAWN_POINTS[1][0], 'team 1 spawns on the plaza');
  arenaStep(duel.room, 20);
  assert.equal(red.socket.lastSnapshot().match.timeLeftSec, MATCH_DURATION_SEC - 1, 'clock runs at tick rate');
});

await check('deathmatch: lethal rockets knock out, credit the shooter, score, and respawn after 2.5 s', async () => {
  const { room, red, blue } = duel;
  let seq = 1;
  let ko = null;
  for (let shot = 0; shot < 20 && !ko; shot++) {
    arenaClockMs += 1_000; // clear the rocket cooldown
    // Wait for Blue to land (or be knocked out mid-flight).
    for (let wait = 0; wait < 120 && viewOf(red.socket, blue.id).ragdollSec > 0; wait++) arenaStep(room);
    const redPos = viewOf(red.socket, red.id).pos;
    const bluePos = viewOf(red.socket, blue.id).pos;
    const origin = [redPos[0], redPos[1] + 1.6, redPos[2]];
    const aim = [bluePos[0] - 0.5, bluePos[1], bluePos[2]];
    const dir = [aim[0] - origin[0], aim[1] - origin[1], aim[2] - origin[2]];
    await room.webSocketMessage(
      red.socket,
      JSON.stringify({ type: 'input', seq: seq++, tick: seq, pos: redPos, yaw: 0, pitch: 0, tool: 'rocket', fire: { origin, dir } }),
    );
    arenaStep(room);
    ko = red.socket.lastSnapshot().events.find((event) => event.kind === 'ko');
    for (let wait = 0; wait < 80 && !ko && viewOf(red.socket, blue.id).ragdollSec > 0; wait++) {
      arenaStep(room);
      ko = red.socket.lastSnapshot().events.find((event) => event.kind === 'ko');
    }
  }
  assert.ok(ko, 'a knockout happened');
  assert.equal(ko.actorId, red.id, 'shooter credited');
  assert.equal(ko.victimId, blue.id);
  const snapshot = red.socket.lastSnapshot();
  assert.deepEqual(snapshot.match.teamScores, [1, 0]);
  assert.equal(viewOf(red.socket, red.id).kills, 1);
  assert.equal(viewOf(red.socket, blue.id).deaths, 1);
  assert.equal(viewOf(red.socket, blue.id).hp, 0, 'victim down');
  arenaStep(room, Math.round(RESPAWN_SEC * 20) - 2);
  assert.equal(viewOf(red.socket, blue.id).hp, 0, 'still down just before 2.5 s');
  arenaStep(room, 3);
  const respawned = viewOf(red.socket, blue.id);
  assert.equal(respawned.hp, MAX_HP, 'respawned with full HP');
  assert.ok(SPAWN_POINTS[1].some((point) => point.every((value, axis) => Math.abs(value - respawned.pos[axis]) < 0.01)), 'back on a plaza spawn');
});

await check('deathmatch: falling off the bayfront (y < -6) knocks out; recent attacker gets the credit', async () => {
  const { room, red, blue } = duel;
  arenaStep(room, 20);
  const blueRuntime = runtimeOf(room, blue.id);
  // Uncredited fall: nobody hit Blue recently.
  arenaClockMs += 10_000;
  blueRuntime.attachment.pos = [ARENA_LAND_HALF_EXTENT + 20, 0, 0];
  let ko = null;
  for (let tick = 0; tick < 60 && !ko; tick++) {
    arenaStep(room);
    ko = red.socket.lastSnapshot().events.find((event) => event.kind === 'ko');
  }
  assert.ok(ko, 'standing over open water falls into the bay and knocks out');
  assert.equal(ko.victimId, blue.id);
  assert.equal(ko.actorId, undefined, 'self-inflicted fall credits no one');
  assert.equal(ko.force, 2, 'cause code 2 = fall');
  assert.deepEqual(red.socket.lastSnapshot().match.teamScores, [1, 0], 'no score for a self fall');
  arenaStep(room, 60);
  // Credited fall: Red tagged Blue just before Blue went over the edge.
  blueRuntime.lastAttackerId = red.id;
  blueRuntime.lastAttackedAtMs = arenaClockMs;
  blueRuntime.knockbackVel = [30, 6, 0];
  blueRuntime.ragdollSec = 2;
  blueRuntime.attachment.pos = [ARENA_LAND_HALF_EXTENT - 1, 0, 0];
  ko = null;
  for (let tick = 0; tick < 80 && !ko; tick++) {
    arenaStep(room);
    ko = red.socket.lastSnapshot().events.find((event) => event.kind === 'ko');
  }
  assert.ok(ko && ko.actorId === red.id, 'knocked into the bay by Red counts for Red');
  assert.deepEqual(red.socket.lastSnapshot().match.teamScores, [2, 0]);
  arenaStep(room, 60);
});

await check('deathmatch: high-speed debris (a launched taxi) knocks out and credits its launcher', async () => {
  const { room, red, blue } = duel;
  const blueRuntime = runtimeOf(room, blue.id);
  const taxi = room.keyBodies.find((body) => body.id === KEY_BODY_ID_VEHICLE_BASE);
  const bluePos = blueRuntime.attachment.pos;
  taxi.pos = [bluePos[0] - 1.5, 1.2, bluePos[2]];
  taxi.vel = [32, 0, 0];
  taxi.resting = false;
  taxi.lastHitBy = red.id;
  arenaStep(room);
  const ko = red.socket.lastSnapshot().events.find((event) => event.kind === 'ko');
  assert.ok(ko, 'a 32 m/s taxi is lethal');
  assert.equal(ko.force, 1, 'cause code 1 = debris');
  assert.equal(ko.actorId, red.id);
  assert.deepEqual(red.socket.lastSnapshot().match.teamScores, [3, 0]);
  arenaStep(room, 60);
});

await check('deathmatch: first to 5 KOs wins the 1v1, intermission, then a fresh round', async () => {
  const { room, red, blue } = duel;
  const target = MODE_KO_TARGET.deathmatch_1v1;
  assert.equal(target, 5);
  while (room.inspect().match.teamScores[0] < target) {
    room.knockOut(runtimeOf(room, blue.id), 'blast', red.id);
    arenaStep(room, Math.round(RESPAWN_SEC * 20) + 1);
  }
  const decided = red.socket.lastSnapshot().match;
  assert.equal(decided.winner, 'team_0');
  assert.deepEqual(decided.teamScores, [5, 0]);
  // Tools are holstered during the intermission.
  const redPos = viewOf(red.socket, red.id).pos;
  arenaClockMs += 5_000;
  await room.webSocketMessage(
    red.socket,
    JSON.stringify({ type: 'input', seq: 9_000, tick: 1, pos: redPos, yaw: 0, pitch: 0, tool: 'rocket', fire: { origin: [redPos[0], 1.6, redPos[2]], dir: [1, -0.1, 0] } }),
  );
  arenaStep(room);
  assert.ok(!red.socket.lastSnapshot().events.some((event) => event.kind === 'explosion'), 'no firing after the round is decided');
  for (let tick = 0; tick < MATCH_INTERMISSION_SEC * 20 + 5 && red.socket.lastSnapshot().match.winner; tick++) arenaStep(room);
  const next = red.socket.lastSnapshot();
  assert.deepEqual(next.match, { mode: 'deathmatch_1v1', timeLeftSec: MATCH_DURATION_SEC, teamScores: [0, 0], winner: null });
  assert.equal(viewOf(red.socket, red.id).kills, 0, 'kills reset for the new round');
  assert.ok(red.socket.sent.some((message) => message.type === 'snapshot' && message.events.some((event) => event.kind === 'reset')), 'city reset event');
});

await check('deathmatch: clock expiry decides by score, a forfeit ends the round', async () => {
  const { room, red, blue } = duel;
  room.match.timeLeftSec = 0.04;
  arenaStep(room);
  assert.equal(red.socket.lastSnapshot().match.winner, 'draw', '0-0 at time is a draw');
  arenaStep(room, MATCH_INTERMISSION_SEC * 20 + 1);
  assert.equal(red.socket.lastSnapshot().match.winner, null);
  await room.webSocketClose(blue.socket);
  arenaStep(room);
  assert.equal(red.socket.lastSnapshot().match.winner, 'team_0', 'leaver forfeits');
});

await check('portals: placement broadcasts portal events and allows owner transit past the speed clamp', async () => {
  const tickets = [await matchmake('open_chaos')];
  const runner = await joinTicket(tickets[0], 'Runner');
  const room = runner.room;
  assert.equal(room.inspect().mode, 'open_chaos');
  let seq = 1;
  arenaStep(room);
  const here = viewOf(runner.socket, runner.id).pos;
  const fireAt = async (target) => {
    arenaClockMs += 1_000;
    const origin = [here[0], here[1] + 1.6, here[2]];
    const dir = [target[0] - origin[0], target[1] - origin[1], target[2] - origin[2]];
    await room.webSocketMessage(runner.socket, JSON.stringify({ type: 'input', seq: seq++, tick: seq, pos: here, yaw: 0, pitch: 0, tool: 'portal', fire: { origin, dir } }));
    arenaStep(room);
    return runner.socket.lastSnapshot().events;
  };
  const entryPortal = [here[0] + 2, 0, here[2]];
  const exitPortal = [here[0] + 2, 0, here[2] + 40];
  const first = await fireAt(entryPortal);
  const second = await fireAt(exitPortal);
  const portals = [...first, ...second].filter((event) => event.kind === 'portal');
  assert.equal(portals.length, 2, 'two portal events');
  assert.deepEqual(portals.map((event) => event.force), [0, 1], 'endpoint A then B');
  assert.ok(portals.every((event) => event.actorId === runner.id));
  assert.ok(![...first, ...second].some((event) => event.kind === 'explosion' || event.kind === 'knockback'), 'portals do not blast');
  // Step into A, come out at B: 40 m in one input is accepted only because of the portals.
  await room.webSocketMessage(runner.socket, JSON.stringify({ type: 'input', seq: seq++, tick: seq, pos: [exitPortal[0], 0, exitPortal[2] + 1], yaw: 0, pitch: 0, tool: 'portal' }));
  arenaStep(room);
  const after = viewOf(runner.socket, runner.id).pos;
  assert.ok(Math.abs(after[2] - (exitPortal[2] + 1)) < 0.01, `portal transit accepted (z=${after[2]})`);
  // The same jump without a portal at the far end is clamped.
  await room.webSocketMessage(runner.socket, JSON.stringify({ type: 'input', seq: seq++, tick: seq, pos: [after[0], 0, after[2] + 60], yaw: 0, pitch: 0, tool: 'portal' }));
  arenaStep(room);
  assert.ok(viewOf(runner.socket, runner.id).pos[2] - after[2] < 5, 'non-portal teleport still clamped');
});

await check('deathmatch room hibernates idle and rehydrates mode + match from storage', async () => {
  const tickets = [await matchmake('deathmatch_2v2'), await matchmake('deathmatch_2v2')];
  const a = await joinTicket(tickets[0], 'A');
  await joinTicket(tickets[1], 'B');
  const room = a.room;
  arenaStep(room, 5);
  room.match.teamScores = [3, 2];
  room.match.started = true;
  arenaClockMs += 60_000;
  arenaStep(room); // idle: suspends and persists
  const { state: roomState } = roomNamespace.entry(`id:${tickets[0].roomId}`);
  const revived = new RumbleRoomDO(roomState, { RUMBLE_MANUAL_TICK: '1' });
  revived.now = () => arenaClockMs;
  await revived.fetch(new Request(`https://rumble.test/room/${tickets[0].roomId}`, { headers: { 'X-Rumble-Room': tickets[0].roomId } }));
  const info = revived.inspect();
  assert.equal(info.mode, 'deathmatch_2v2');
  assert.deepEqual(info.match.teamScores, [3, 2]);
  assert.equal(info.players, 2, 'players restored from socket attachments');
  assert.equal(info.ticking, false);
});

console.log(`\n${passed} checks passed${process.exitCode ? ' (with failures)' : ''}`);
