#!/usr/bin/env node
// Local smoke test for the Rumble PvP Durable Object. No Cloudflare login, no wrangler,
// no dependencies: Node (>= 23.6, native TypeScript type stripping) imports worker/src/index.ts
// directly, and in-memory mocks stand in for DurableObjectState, storage, and hibernatable
// WebSockets. Ticks are driven manually so the test is deterministic.
//
// Usage: node worker/verify_worker.mjs

import assert from 'node:assert/strict';

const workerModule = await import(new URL('./src/index.ts', import.meta.url).href);
const { RumbleRoomDO, buildGameplayLayout, TOOL_SPECIFICATIONS, MAX_PLAYERS, KEY_BODY_ID_SAFE } = workerModule;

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

console.log(`\n${passed} checks passed${process.exitCode ? ' (with failures)' : ''}`);
