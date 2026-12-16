// Run after npm run build. The normal pass includes real worker WebSockets and muted headless Chromium.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import codecs from 'playwright-core/lib/utilsBundle';
import { preview } from 'vite';
import { startLocalMatchServer } from '../worker/local_server.mjs';

const { V4Simulation, NEUTRAL_INPUT } = await import('../src/sim/v4/index.ts');
const { decodeSpawn } = await import('../src/voxel/city_stream.ts');
const { createSanFranciscoCity } = await import('../src/game/city/san_francisco_city.ts');
const { MatchConnection, requestSeat } = await import('../src/net/v4/match_connection.ts');
const { trolleyZ, CRANE_SPEED } = await import('../src/sim/v4/environment_drops.ts');
const { normalizeVec3, subtractVec3, distanceVec3 } = await import('../src/sim/v4/vector_math.ts');
const packet = gunzipSync(readFileSync(new URL('../src/voxel/city_data/san_francisco_spawn.bin', import.meta.url)));
const root = fileURLToPath(new URL('..', import.meta.url));
const output = root + 'artifacts/v85_toybox/';
mkdirSync(output, { recursive: true });

const input = (fields = {}) => ({ ...NEUTRAL_INPUT, ...fields });
const direction = (a, b) => normalizeVec3(subtractVec3(b, a));
const aim = (player, target) => {
  const eye = [...player.mover.position];
  eye[1] += player.mover.eyeHeight;
  const [x, y, z] = direction(eye, target);
  return { yaw: Math.atan2(-x, -z), pitch: Math.asin(y) };
};

async function simulation(options = {}) {
  const { world, layout } = decodeSpawn(packet);
  const city = createSanFranciscoCity(world, layout);
  const original = city.createLayout;
  city.createLayout = seed => {
    const map = original(seed);
    if (options.racks) map.canisterRacks = options.racks.map((position, id) => ({ id, position, yaw: 0 }));
    if (options.dummy) map.dummySpawns = [[80, 2.8, -12]];
    if (options.cab) map.parkedCabs = [{ position: [-21, 5.2, -37], yaw: 0 }];
    return map;
  };
  const sim = await V4Simulation.create({ seed: 1337, mode: options.duel ? '1v1' : 'solo', city, autoBegin: true, botsEnabled: false });
  sim.match.enter('live', null);
  sim.setLoadout(0, { primary: 'gravity_sling', secondary: 'kinetic_carbine' });
  sim.placePlayer(0, [-25, 5.2, -37], -Math.PI / 2);
  sim.step();
  sim.drainEvents();
  return sim;
}

async function survey() {
  const sim = await simulation();
  const racks = sim.layout.canisterRacks;
  for (const { id, position } of racks) {
    const [x, y, z] = position;
    const hit = sim.field.raycast([x, y + 0.6, z], [0, -1, 0], 1.3);
    const floor = hit?.point[1] ?? sim.groundHeightAt(x, z);
    assert(Math.abs(y - 0.38 - floor) < 0.05, 'rack ' + id + ' is not on the surface at ' + floor);
    for (const other of racks.slice(0, id)) if (id !== 1) assert(distanceVec3(other.position, position) >= 6.5);
  }
  console.log('PASS surface and spacing for ' + racks.length + ' authored racks');
  sim.dispose();
}

async function scriptedThrow(count) {
  const sim = await simulation({ racks: [[-21, 5.58, -37]] });
  const item = sim.combat.canisters.items.get(0);
  const pick = aim(sim.players[0], item.position);
  const hashes = [], events = [];
  sim.combat.setPortal(0, 0, [-18, 5.2, -37], [0, 1, 0]);
  sim.combat.setPortal(0, 1, [-24, 5.2, -32], [0, 1, 0]);
  for (let i = 0; i < count; i++) {
    const view = i < 12 ? pick : { yaw: -Math.PI / 2, pitch: -0.18 };
    sim.step([input({ ...view, fire: i > 0 && i < 55 })]);
    hashes.push(sim.stateHash());
    events.push(...sim.drainEvents().filter(event => ['sling_grab', 'sling_throw', 'portal_traversal', 'explosion'].includes(event.kind)));
  }
  const traversal = events.find(e => e.kind === 'portal_traversal' && e.entity === 'body');
  assert(traversal && Math.abs(traversal.speedOut / traversal.speedIn - 1.15) < 0.001);
  assert(events.some(e => e.kind === 'sling_throw' && e.target.type === 'canister'));
  assert(Math.abs(sim.combat.lastPortalRatio - 1.15) < 0.001, 'body boost');
  const blast = events.find(e => e.kind === 'explosion' && e.radius === 1.4);
  assert(blast && blast.tick - item.openedTick < 150 && blast.owner === 0, 'impact before windup');
  sim.dispose();
  return hashes;
}

async function chain() {
  const sim = await simulation({ racks: [-21, -17, -13].map(x => [x, 5.58, -37]) });
  sim.combat.launchProjectile('rocket', 0, [-23, 5.58, -37], [40, 0, 0]);
  const blasts = [];
  for (let i = 0; i < 55; i++) {
    sim.step();
    blasts.push(...sim.drainEvents().filter(event => event.kind === 'carve' && event.cause === 'canister'));
  }
  const ticks = blasts.map(e => e.tick);
  console.log('chain', ticks, blasts.map(e => e.op.center));
  assert.equal(ticks.length, 3);
  for (let i = 1; i < 3; i++) assert(ticks[i] - ticks[i - 1] >= 6 && ticks[i] - ticks[i - 1] <= 12);
  assert.equal(sim.combat.canisters.pendingDetonations.length, 0);
  const first = sim.combat.canisters.items.get(0);
  assert.equal(first.respawnTick, ticks[0] + 1800);
  sim.placePlayer(0, [-21, 5.2, -37], 0);
  while (sim.tick < first.respawnTick) sim.step();
  assert(!first.live, 'rack occupied');
  sim.placePlayer(0, [-25, 5.2, -37], 0);
  sim.step();
  assert(first.live && first.body.isKinematic() && first.hp === 120 && first.valveHp === 10);
  console.log('PASS stagger and 30 s respawn with occupied-rack exclusion');
  sim.dispose();
}

async function crane(portal = false) {
  const sim = await simulation({ dummy: true });
  assert(Math.abs(CRANE_SPEED - 9.3) < 0.05);
  assert.deepEqual([0, 90, 180, 360, 540, 720].map(t => +trolleyZ(t).toFixed(2)), [-12, -12, -12, 12.8, 12.8, -12]);
  const hook = sim.combat.crane;
  const eye = [79.75, 4.5, -8.5];
  const point = [80, 2.8, -12];
  assert(sim.field.isSolidAt(80, 2.7, -12));
  if (portal) {
    sim.combat.setPortal(0, 0, point, [0, 1, 0]);
    sim.combat.setPortal(0, 1, [-24, 5.2, -32], [0, 1, 0]);
  }
  for (let i = 0; i < 2; i++) {
    sim.combat.fireCarbine(sim.players[0], eye, direction(eye, hook.shackle));
    assert.equal(hook.shackleHp, i ? 0 : 12);
  }
  assert.equal(hook.armed, false);
  const events = [];
  for (let i = 0; i < 79; i++) {
    sim.step();
    events.push(...sim.drainEvents());
  }
  const carve = events.find(e => e.kind === 'carve' && e.cause === 'crane');
  const pallet = sim.fracture.islands.find(i => i.desc.massKg === 2400);
  assert(pallet && pallet.body.isDynamic());
  console.log('crane', portal, pallet.position, pallet.linearVelocity, carve?.op, sim.traffic.dummyLaunches);
  if (portal) {
    const exit = events.find(e => e.kind === 'portal_traversal' && e.entity === 'body' && e.id === pallet.islandId);
    assert(exit && Math.abs(exit.speedOut - 10.7) < 0.1);
    assert(!carve);
  } else {
    assert.equal(carve?.op.radiusM, 1.2);
    assert.equal(carve?.op.strength, 3);
    assert(distanceVec3(carve.op.center, point) <= 0.2);
    assert.equal(sim.field.isSolidAt(80, 2.7, -12), false);
    assert(sim.traffic.dummyLaunches >= 1);
  }
  sim.dispose();
}

async function thermal() {
  const sim = await simulation({ cab: true, racks: [] });
  const cab = sim.traffic.cabs.find(c => c.routeId < 0);
  assert(cab);
  const eye = [-25, 6.7, -37];
  const target = [-21, 6, -37];
  const shoot = () => sim.combat.fireCarbine(sim.players[0], eye, direction(eye, target));
  for (let i = 0; i < 25; i++) shoot();
  assert.equal(cab.thermal, 'venting');
  const original = cab.fuseTick;
  assert(original - sim.tick >= 150 && original - sim.tick <= 180);
  shoot();
  assert.equal(cab.fuseTick, original - 15);
  const pick = aim(sim.players[0], target);
  const events = [];
  for (let i = 0; i < 136 && cab.thermal !== 'burnt'; i++) {
    const view = i < 37 ? pick : { yaw: -Math.PI / 2, pitch: i < 70 ? 0.15 : -0.65 };
    sim.step([input({ ...view, fire: i < 70 })]);
    events.push(...sim.drainEvents().filter(e => ['sling_grab', 'sling_throw', 'explosion'].includes(e.kind)));
  }
  console.log('cab', events, cab.thermal, cab.position, cab.body.linvel());
  assert(events.some(e => e.kind === 'sling_throw' && e.target.type === 'cybercab'));
  assert.equal(cab.thermal, 'burnt');
  assert.equal(cab.body.linvel().y, 9);
  assert.equal(cab.body.angvel().x, 3);
  assert(cab.fuseTick < original - 15);
  assert(events.some(e => e.kind === 'explosion' && e.radius === 1.8 && e.owner === 0));
  sim.dispose();
}

async function directThrow() {
  const sim = await simulation({ racks: [[-21, 5.58, -37]], duel: true });
  const item = sim.combat.canisters.items.get(0);
  const pick = aim(sim.players[0], item.position);
  sim.placePlayer(1, [-16, 5.2, -37], 0);
  const rival = sim.players[1];
  rival.spawnProtectionTicks = 0;
  const health = rival.hp + rival.shield;
  for (let i = 0; i < 70 && item.live; i++) {
    const view = i < 12 ? pick : { yaw: -Math.PI / 2, pitch: -0.07 };
    sim.step([input({ ...view, fire: i < 44 })]);
  }
  assert(!item.live);
  assert.equal(health - rival.hp - rival.shield, 125);
  assert.equal(rival.lastDamager, 0);
  console.log('PASS thrown direct contact 25 + 100 splash');
  sim.dispose();
}

async function heldShot() {
  const sim = await simulation({ racks: [[-21, 5.58, -37]], duel: true });
  const item = sim.combat.canisters.items.get(0);
  sim.placePlayer(1, [-21, 5.2, -41], Math.PI);
  const pick = aim(sim.players[0], item.position);
  const hold = input({ ...pick, fire: true });
  for (let i = 0; i < 33; i++) sim.step([hold]);
  assert.equal(item.holder, 0);
  const eye = [-21, 6.7, -41];
  const player = sim.players[0];
  player.spawnProtectionTicks = 0;
  const health = player.hp + player.shield;
  sim.combat.fireCarbine(sim.players[1], eye, direction(eye, item.valve));
  assert.equal(item.valveHp, 0);
  assert(item.openedTick >= 0);
  sim.combat.fireCarbine(sim.players[1], eye, direction(eye, item.position));
  sim.step([hold]);
  assert.equal(health - player.hp - player.shield, 100);
  assert.equal(player.lastDamager, 1);
  assert.equal(player.sling, null);
  console.log('PASS exposed valve, held airburst, full 100 damage credited to shooter');
  sim.dispose();
}

async function charge() {
  const sim = await simulation({ racks: [[-21, 5.58, -37]] });
  const item = sim.combat.canisters.items.get(0);
  const pick = aim(sim.players[0], item.position);
  sim.step([input({ ...pick, breachCharge: true })]);
  sim.step([input(pick)]);
  for (let i = 0; i < 60; i++) sim.step();
  const mounted = sim.combat.charges[0];
  assert.equal(mounted.mount?.type, 'canister');
  assert(mounted.armed);
  for (let i = 0; i < 30; i++) sim.step([input({ ...pick, fire: true })]);
  assert.equal(item.holder, 0);
  assert(!mounted.armed);
  sim.combat.detonateCharges(sim.players[0]);
  assert.equal(sim.combat.charges.length, 1);
  sim.step([input({ ...pick, reload: true })]);
  assert.equal(item.openedTick, -1);
  for (let i = 0; i < 35; i++) sim.step();
  assert(!mounted.armed);
  for (let i = 0; i < 120 && !mounted.armed; i++) sim.step();
  assert(mounted.armed);
  sim.combat.detonateCharges(sim.players[0]);
  sim.combat.stepAfterPhysics();
  const blasts = sim.drainEvents().filter(e => e.kind === 'carve' && ['charge', 'canister'].includes(e.cause));
  assert.deepEqual(blasts.map(e => e.tick), [sim.tick, sim.tick]);
  assert(!item.live);
  console.log('PASS C4 disarm, gentle drop, rest delay and same-tick C4 + canister');
  sim.dispose();
}

if (!process.argv.includes('--visual') && !process.argv.includes('--net')) {
  for (const check of [survey, chain, crane, () => crane(true), thermal, directThrow, heldShot, charge]) {
    try { await check(); } catch (error) { console.error(error); process.exitCode = 1; }
  }
  if (!process.argv.includes('--survey')) {
    const reference = await scriptedThrow(1800);
    assert.deepEqual(await scriptedThrow(1800), reference);
    console.log('PASS 1800/1800 hashes', reference.at(-1));
  }
}

async function race() {
  const server = await startLocalMatchServer({ port: 0 });
  const address = { http: server.url + '/api/match', ws: server.url.replace('http', 'ws') + '/api/match' };
  const players = [], messages = [[], []];
  const wait = async predicate => {
    for (let i = 0; i < 600; i++) {
      if (predicate()) return;
      await delay(25);
    }
    throw new Error('Match timeout ' + JSON.stringify(messages.map(buffer => buffer.at(-1))));
  };
  // Two independent browser session stores. No reconnect token is shared.
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: { getItem: () => null, setItem() {}, removeItem() {} } });
  try {
    for (let i = 0; i < 2; i++) {
      const ticket = await requestSeat(address, '1v1', 'BELL', new AbortController().signal);
      const player = new MatchConnection(address, ticket, 'Tester ' + i);
      player.on(message => messages[i].push(message));
      players.push(player);
    }
    await wait(() => messages.every(buffer => buffer.some(m => m.t === 'snap' && m.match.phase === 'loadout_pick')));
    for (const client of players) client.send({ t: 'loadout', primary: 'gravity_sling', secondary: 'kinetic_carbine', lock: true });
    await wait(() => messages.every(buffer => buffer.some(m => m.t === 'snap' && m.match.phase === 'live' && m.match.clock > 1.6)));
    const center = [68, 3.18, -17.6];
    const blast = { t: 'blast', cause: 'canister', obj: [1, 0], op: { kind: 'sphere', center, radiusM: 1.4, strength: 3.5, seed: 123 },
      fx: { p: center, r: 1.4, source: 'impact' } };
    // Pin the local room's test clock across socket delivery, including a possible event-loop boundary.
    const room = server.rooms()[0].object;
    const instant = room.now();
    room.now = () => instant;
    players.forEach(client => client.send(blast));
    players.forEach((client, index) => client.send({ t: 'hit', obj: blast.obj, victim: 1 - index, amount: 100, cause: 'ELIMINATION',
      kind: 'body', src: center, critical: false, airshot: false, structural: false }));
    await wait(() => messages.every(buffer => buffer.some(m => m.t === 'hit')));
    await delay(150);
    assert.equal(room.inspect().blasts, 1);
    assert.equal(room.inspect().tick, messages[0].find(m => m.t === 'blast').b.tick);
    room.now = () => Date.now();
    const winner = messages[0].find(m => m.t === 'blast').b.seat;
    for (const buffer of messages) {
      assert.equal(buffer.filter(m => m.t === 'blast').length, 1);
      assert.deepEqual(buffer.filter(m => m.t === 'hit').map(m => m.attacker), [winner]);
    }
    assert.equal(messages[1 - winner].filter(m => m.code === 'object_consumed').length, 1);
    const tick = Math.round(messages[0].findLast(m => m.t === 'snap').match.clock * 60);
    const release = { t: 'object', kind: 3, ev: 'release', id: 0, tick };
    players[0].send(release);
    players[0].send(release);
    await wait(() => messages.every(buffer => buffer.some(m => m.t === 'object')));
    assert(messages.every(buffer => buffer.filter(m => m.t === 'object').length === 1));
    console.log('PASS two MatchConnection clients, one log entry and one hit, object_consumed for the other seat');
  } finally {
    for (const player of players) player.dispose();
    // Let WebSocket close frames detach both room seats before shutting down the HTTP listener.
    await wait(() => server.rooms().every(({ object }) => object.inspect().seats.every(s => !s.connected)));
    await server.close();
    if (storage) Object.defineProperty(globalThis, 'sessionStorage', storage);
    else delete globalThis.sessionStorage;
  }
}

async function visuals() {
  const server = await preview({ root, logLevel: 'error', preview: { host: '127.0.0.1', port: 0, strictPort: false } });
  const browser = await chromium.launch({ headless: true, channel: 'chromium',
    args: ['--mute-audio', '--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      window.lockCalls = 0;
      Element.prototype.requestPointerLock = async () => { window.lockCalls++; };
    });
    await page.goto(server.resolvedUrls.local[0] + '?inspect&nolock=1&offline=1&backend=webgpu');
    await page.waitForFunction(() => window.rumble, null, { timeout: 120000 });
    await page.locator('nav[aria-label="Mode"] button', { hasText: 'SOLO' }).click();
    await page.locator('button.play').click();
    await page.waitForFunction(() => window.rumble.state().stage === 'play', null, { timeout: 30000 });
    await page.addStyleTag({ content: 'body *:not(canvas):not(:has(canvas)){visibility:hidden!important}' });
    const capture = async (name, from, to, field) => {
      await page.evaluate(async ({ name, from, to, field }) => {
        const sim = window.rumble.simulation();
        if (name === 'venting_cybercab') {
          const cab = sim.traffic.cabs.find(c => c.routeId < 0);
          sim.traffic.wreckCab(cab, [0, 0, 0], 'impact', sim.trafficEmitter);
          sim.traffic.heatCab(cab, 1, 0, sim.tick);
          from = [cab.position[0] + 4.2, cab.position[1] + 1.8, cab.position[2] + 3.2];
          to = [cab.position[0], cab.position[1] + 0.8, cab.position[2]];
        }
        const survey = p => [p[0] + 96, p[1], p[2] + 105.6];
        window.rumble.surveyView(survey(from), survey(to), field);
        for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame);
      }, { name, from, to, field });
      const image = codecs.PNG.sync.read(await page.screenshot({ path: output + name + '.png' }));
      let neon = 0;
      for (let i = 0; i < image.data.length; i += 4) {
        const red = image.data[i], green = image.data[i + 1], blue = image.data[i + 2];
        const delta = blue - Math.min(red, green, blue);
        if (blue >= 200 && blue >= Math.max(red, green) && delta > 0.65 * blue) {
          const hue = 240 + 60 * (red - green) / delta;
          if (hue >= 185 && hue <= 295) neon++;
        }
      }
      console.log(name, (100 * neon / image.width / image.height).toFixed(3) + '% neon');
      assert.equal(neon, 0);
    };
    await capture('pier_8_crane', [78.9, 5.9, -4.4], [80, 6.1, -12], 56);
    await capture('blast_canister', [68.65, 3.55, -16.54], [68, 3.18, -17.6], 46);
    await capture('venting_cybercab', null, null, 52);
    assert.equal(await page.evaluate(() => window.lockCalls), 0);
    assert.deepEqual(errors, []);
    console.log('PASS 0 pointer-lock requests, no page errors');
  } finally {
    await browser.close();
    await server.close();
  }
}

if (!process.argv.includes('--survey') && !process.argv.includes('--visual')) await race();
if (!process.argv.includes('--survey') && !process.argv.includes('--net')) await visuals();
