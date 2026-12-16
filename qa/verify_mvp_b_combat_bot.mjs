#!/usr/bin/env node
/**
 * Headless verification of the two-weapon combat sandbox, universal grapple, G breach charges,
 * physics KOs, Solo Sandbox toys and the local duel bot.
 *
 *   ./run_slot -- node qa/verify_mvp_b_combat_bot.mjs [--seeds=1337,90210] [--only=rocket,bot] [--json=report.json]
 *
 * Every check drives the real simulation through player input wherever a player could do it.
 * Where a situation cannot be steered reliably (a facade landing on someone, a derailed cable car
 * at speed) the body is positioned directly and the real crush rules decide the outcome.
 * Exit code 0 means every check passed on every seed.
 */
import { createRequire, registerHooks } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { Session } from 'node:inspector/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'package.json'));
const esbuild = require('esbuild');
registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith('file:') && url.endsWith('.ts')) {
      const file = fileURLToPath(url);
      return { format: 'module', source: esbuild.transformSync(readFileSync(file, 'utf8'), { loader: 'ts', format: 'esm', sourcefile: file, target: 'es2022' }).code, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const v4 = await import(pathToFileURL(path.join(root, 'src/sim/v4/index.ts')).href);
const protocol = await import(pathToFileURL(path.join(root, 'src/shared/v4_protocol.ts')).href);
const { V4Simulation, NEUTRAL_INPUT, APEX_TUNING, WEAPON_TUNING, BOT_TUNING, KO_RULES, streetElevationAt, streetSlopeAt } = v4;

const args = Object.fromEntries(process.argv.slice(2).map((arg) => arg.replace(/^--/, '').split('=')));
const SEEDS = (args.seeds ?? '1337,90210').split(',').map((value) => Number(value.trim()));
const PLAYER = 0;
const RIVAL = 1;

// ------------------------------------------------------------------ helpers
const round = (value, digits = 2) => Number(value.toFixed(digits));
const length3 = (v) => Math.hypot(v[0], v[1], v[2]);
const distance3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const input = (fields = {}) => ({ ...NEUTRAL_INPUT, ...fields });
const street = (x, z) => streetElevationAt(x, z);
const onStreet = (x, z) => [x, street(x, z) + 0.02, z];
const moverOf = (sim, index) => sim.players[index].mover;
const eyeOf = (sim, index) => {
  const mover = moverOf(sim, index);
  return [mover.position[0], mover.position[1] + mover.eyeHeight, mover.position[2]];
};
const chestOf = (sim, index) => {
  const mover = moverOf(sim, index);
  return [mover.position[0], mover.position[1] + 1.1, mover.position[2]];
};
function aimFrom(eye, target) {
  const dx = target[0] - eye[0],
    dy = target[1] - eye[1],
    dz = target[2] - eye[2];
  return { yaw: Math.atan2(-dx, -dz), pitch: Math.atan2(dy, Math.hypot(dx, dz)) };
}
const aimAt = (sim, index, target) => aimFrom(eyeOf(sim, index), target);
/** Launch pitch for a gravity-bound projectile. */
function lobAt(sim, index, target, speed, gravity) {
  const eye = eyeOf(sim, index);
  const flat = Math.hypot(target[0] - eye[0], target[2] - eye[2]);
  const rise = target[1] - eye[1];
  const squared = speed * speed;
  const pitch = Math.atan((squared - Math.sqrt(squared * squared - gravity * (gravity * flat * flat + 2 * rise * squared))) / (gravity * flat));
  return { yaw: aimFrom(eye, target).yaw, pitch };
}
const velocityAfterStep = (sim, index) => length3(moverOf(sim, index).velocity);

const totals = { nan_or_inf_events: 0, tunneling_events: 0, camera_underworld_events: 0, ticks: 0 };
function retire(sim) {
  const telemetry = sim.telemetry();
  for (const key of Object.keys(totals)) totals[key] += key === 'ticks' ? telemetry.tick : telemetry[key];
  sim.dispose();
}

async function createSim(seed, mode, extra = {}) {
  return V4Simulation.create({ seed, mode, autoBegin: true, botsEnabled: false, ...extra });
}

function goLive(sim) {
  for (let guard = 0; guard < 600 && sim.match.phase !== 'live'; guard++) sim.step([]);
  if (sim.match.phase !== 'live') throw new Error(`never reached live (phase ${sim.match.phase})`);
  sim.drainEvents();
}

/** Step `ticks` ticks (or until `done`). Returns every drained event. */
function run(sim, ticks, perTick = () => [], done = () => false) {
  const events = [];
  for (let index = 0; index < ticks; index++) {
    sim.step(perTick(index));
    events.push(...sim.drainEvents());
    if (done(events, index)) break;
  }
  return events;
}
const of = (events, kind, filter = () => true) => events.filter((event) => event.kind === kind && filter(event));
const first = (events, kind, filter) => of(events, kind, filter)[0] ?? null;

/** A live 1v1 with chosen kits, both players standing on the west sidewalk `gap` metres apart. */
async function duel(seed, { loadout, rivalLoadout, gap = 10, x = -9.6, z = 70 } = {}) {
  const sim = await createSim(seed, '1v1');
  if (loadout) sim.setLoadout(PLAYER, loadout);
  if (rivalLoadout) sim.setLoadout(RIVAL, rivalLoadout);
  goLive(sim);
  sim.placePlayer(PLAYER, onStreet(x, z), 0);
  sim.placePlayer(RIVAL, onStreet(x, z - gap), Math.PI);
  run(sim, 5);
  return sim;
}

/** A live Solo Sandbox with a chosen kit, player on the west sidewalk facing downhill. */
async function sandbox(seed, loadout, { x = -9.6, z = 60 } = {}) {
  const sim = await createSim(seed, 'solo');
  if (loadout) sim.setLoadout(PLAYER, loadout);
  goLive(sim);
  sim.placePlayer(PLAYER, onStreet(x, z), 0);
  run(sim, 5);
  return sim;
}

const results = [];
function check(seed, id, name, assertions, metrics = {}) {
  const failed = Object.entries(assertions)
    .filter(([, value]) => !value)
    .map(([key]) => key);
  const pass = failed.length === 0;
  results.push({ seed, id, name, pass, failed, metrics });
  console.log(`[seed ${seed}] ${pass ? 'PASS' : 'FAIL'} ${id}: ${name} ${JSON.stringify(metrics)}${pass ? '' : ` FAILED: ${failed.join(', ')}`}`);
}

// ------------------------------------------------------------------ weapons
async function checkRocket(seed) {
  const loadout = { primary: 'rocket_launcher', secondary: 'kinetic_carbine' };
  // Grounded direct hit: heavy damage and a 14 m/s launch, never an instant KO.
  let sim = await duel(seed, { loadout });
  let aim = aimAt(sim, PLAYER, chestOf(sim, RIVAL));
  const events = run(sim, 30, (i) => [input({ ...aim, fire: i === 0 })], (all) => of(all, 'damage', (event) => event.victim === RIVAL).length > 0);
  const hit = first(events, 'damage', (event) => event.victim === RIVAL);
  const launchSpeed = velocityAfterStep(sim, RIVAL);
  const rival = sim.players[RIVAL];
  const direct = { amount: hit?.amount, hp: rival.hp, shield: rival.shield, alive: rival.alive, launchSpeedMps: round(launchSpeed, 3), hitmarker: sim.hud(PLAYER).hitmarkerKind };
  retire(sim);

  // Rocket jump: straight down, at most 20 self damage.
  sim = await sandbox(seed, loadout);
  const player = sim.players[PLAYER];
  const startY = player.mover.position[1];
  let apex = 0,
    upward = 0;
  run(sim, 120, (i) => {
    apex = Math.max(apex, player.mover.position[1] - startY);
    upward = Math.max(upward, player.mover.velocity[1]);
    return [input({ pitch: -1.5, fire: i === 0 })];
  });
  const selfDamage = player.maxHp + player.maxShield - player.hp - player.shield;
  retire(sim);

  // A rocket meeting a rival 0.2 s clear of the ground is out through full shields.
  sim = await duel(seed, { loadout, gap: 12 });
  sim.placePlayer(RIVAL, [-9.6, street(-9.6, 58) + 7, 58], Math.PI);
  run(sim, 15);
  const flying = moverOf(sim, RIVAL);
  const airborneSec = flying.airborneSec;
  const lead = 12 / WEAPON_TUNING.rocket.speed;
  aim = aimAt(sim, PLAYER, [flying.position[0], flying.position[1] + 0.9 + flying.velocity[1] * lead - 0.5 * APEX_TUNING.gravity * lead * lead, flying.position[2]]);
  const before = sim.players[RIVAL].hp + sim.players[RIVAL].shield;
  const airEvents = run(sim, 40, (i) => [input({ ...aim, fire: i === 0 })]);
  const airKo = first(airEvents, 'ko');
  const hudKo = sim.hud(PLAYER).koEvent;
  retire(sim);

  // Splash is never an airshot.
  sim = await duel(seed, { loadout, gap: 12 });
  sim.placePlayer(RIVAL, [-9.6, street(-9.6, 58) + 3, 58], Math.PI);
  run(sim, 12);
  const floor = moverOf(sim, RIVAL).position;
  sim.combat.launchProjectile('rocket', PLAYER, [floor[0] + 1.6, floor[1] + 0.5, floor[2]], [0, -WEAPON_TUNING.rocket.speed, 0]);
  const splashEvents = run(sim, 20);
  const splash = first(splashEvents, 'damage', (event) => event.victim === RIVAL);
  const splashAlive = sim.players[RIVAL].alive;
  retire(sim);

  check(
    seed,
    'rocket',
    'direct 115 + 14 m/s launch, rocket jump, airshot KO, splash never airshot',
    {
      directDamage: direct.amount === 115 && direct.hp === 25 && direct.shield === 0 && direct.alive,
      directLaunch: Math.abs(direct.launchSpeedMps - 14) < 0.05,
      shieldBreakHitmarker: direct.hitmarker === 'shield_break',
      rocketJump: apex > 3 && upward <= 14 + APEX_TUNING.jumpSpeed && selfDamage > 0 && selfDamage <= 20,
      airshot: airborneSec >= 0.2 && before === 140 && airKo?.cause === 'AIRSHOT' && hudKo?.cause === 'AIRSHOT',
      splash: splash !== null && splash.amount < 85 && splash.cause === 'ELIMINATION' && splashAlive,
    },
    { direct, rocketJump: { apexM: round(apex), upwardMps: round(upward), selfDamage: round(selfDamage) }, airshot: { airborneSec: round(airborneSec), cause: airKo?.cause }, splashDamage: splash && round(splash.amount) }
  );
}

async function checkCarbine(seed) {
  const loadout = { primary: 'kinetic_carbine', secondary: 'rocket_launcher' };
  let sim = await duel(seed, { loadout, gap: 10 });
  const aim = aimAt(sim, PLAYER, chestOf(sim, RIVAL));
  let shoveSpeed = 0,
    breakTick = -1;
  const events = [];
  for (let i = 0; i < 40; i++) {
    sim.step([input({ ...aim, fire: true })]);
    const drained = sim.drainEvents();
    events.push(...drained);
    if (breakTick < 0 && drained.some((event) => event.kind === 'damage' && event.victim === RIVAL && event.shieldBroken)) {
      breakTick = i;
      shoveSpeed = velocityAfterStep(sim, RIVAL);
    }
  }
  const body = of(events, 'damage', (event) => event.victim === RIVAL);
  const shotTicks = of(events, 'hitscan', (event) => event.weapon === 'kinetic_carbine').map((event) => event.tick);
  const ko = first(events, 'ko');
  retire(sim);

  // Head hits, zero spread, 20-round magazine and 1.35 s reload.
  sim = await duel(seed, { loadout, gap: 10 });
  const head = aimAt(sim, PLAYER, [moverOf(sim, RIVAL).position[0], moverOf(sim, RIVAL).position[1] + 1.66, moverOf(sim, RIVAL).position[2]]);
  const headEvents = run(sim, 4, () => [input({ ...head, fire: true })]);
  const headHit = first(headEvents, 'damage', (event) => event.victim === RIVAL);
  const headCritical = sim.hud(PLAYER).damageNumbers.some((number) => number.critical);
  retire(sim);

  sim = await sandbox(seed, loadout);
  const sky = { yaw: 0, pitch: 0.9 };
  const burst = run(sim, 121, () => [input({ ...sky, fire: true })]);
  const rounds = of(burst, 'hitscan');
  const spread = Math.max(...rounds.map((event) => distance3(event.to, rounds[0].to)));
  const reloadTicks = sim.players[PLAYER].reloadTicks.primary;
  const emptyAt = sim.players[PLAYER].ammo.primary.current;
  run(sim, reloadTicks, () => [input(sky)]);
  const refilled = sim.players[PLAYER].ammo.primary.current;
  retire(sim);

  check(
    seed,
    'carbine',
    '28 body / 40 head, zero spread, 10 rps, 20-round magazine, shield-break shove',
    {
      body: body.length >= 4 && body[0].amount === 28,
      head: headHit?.amount === 40 && headCritical,
      rate: shotTicks.length >= 3 && shotTicks[1] - shotTicks[0] === 6,
      shove: breakTick >= 0 && Math.abs(shoveSpeed - 5) < 0.3,
      elimination: ko?.cause === 'ELIMINATION',
      zeroSpread: rounds.length === 20 && spread < 1e-6,
      magazine: emptyAt === 0 && refilled === 20 && reloadTicks > 0 && reloadTicks <= 81,
    },
    { bodyHits: body.length, headDamage: headHit?.amount, shoveMps: round(shoveSpeed), shots: rounds.length, spreadM: spread, reloadTicksLeft: reloadTicks }
  );
}

/** A ground-floor corner post on the street face, with a clear line from the sidewalk. */
function streetPost(sim) {
  for (const member of sim.generator.members) {
    if (member.kind !== 'post' || member.indestructible || member.story !== 0) continue;
    const [x, y, z] = member.center;
    if (Math.abs(x) > 13 || Math.abs(x) < 11) continue;
    const stand = onStreet(x - Math.sign(x) * 3, z);
    const eye = [stand[0], stand[1] + APEX_TUNING.standEyeHeight, stand[2]];
    const height = Math.min(y, eye[1] + 1);
    const target = [x, height, z];
    const offset = [target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]];
    const span = length3(offset);
    const block = sim.field.raycast(
      eye,
      offset.map((value) => value / span),
      span
    );
    if (block && Math.abs(block.point[2] - z) < 0.3 && Math.abs(block.point[0] - x) < 0.45) return { member, stand, height };
  }
  return null;
}

/** The nearest upright face within 2-8 m of the player's eye, with the horizontal direction along it. */
function nearestWall(sim) {
  const eye = eyeOf(sim, PLAYER);
  let best = null;
  for (let step = 0; step < 32; step++) {
    const yaw = (step * Math.PI) / 16;
    const hit = sim.field.raycast(eye, [Math.sin(yaw), 0, Math.cos(yaw)], 8);
    if (!hit || hit.distance < 2 || Math.abs(hit.normal[1]) > 0.2) continue;
    if (!best || hit.distance < best.distance) best = { point: hit.point, distance: hit.distance, tangent: [hit.normal[2], 0, -hit.normal[0]] };
  }
  return best;
}

async function checkCutter(seed) {
  const loadout = { primary: 'thermal_cutter', secondary: 'kinetic_carbine' };
  let sim = await duel(seed, { loadout, gap: 5 });
  let aim = aimAt(sim, PLAYER, chestOf(sim, RIVAL));
  const events = run(sim, 30, () => [input({ ...aim, fire: true })]);
  const pulses = of(events, 'damage', (event) => event.victim === RIVAL);
  retire(sim);

  sim = await sandbox(seed, loadout);
  const target = streetPost(sim);
  let severed = false,
    warned = false,
    voxels = 0;
  if (target) {
    const { member, stand, height } = target;
    sim.placePlayer(PLAYER, stand, 0);
    run(sim, 3);
    const [x, , z] = member.center;
    // Sweep across both voxel columns of the post at one height, resting when the bar fills.
    for (let i = 0; i < 600 && !severed; i++) {
      aim = aimAt(sim, PLAYER, [x, height, z + (Math.floor(i / 6) % 2 === 0 ? -0.1 : 0.1)]);
      sim.step([input({ ...aim, fire: i % 150 < 90 })]);
      for (const event of sim.drainEvents()) if (event.kind === 'collapse_warning') warned = true;
      severed = sim.fracture.isFailing(member.id) || sim.generator.detached[member.id] === 1;
    }
    voxels = sim.field.voxelsRemoved;
  }
  retire(sim);

  sim = await sandbox(seed, loadout);
  // A beam on open sky bites nothing and barely heats: it never overheats there (V7 audit D07).
  const sky = run(sim, 100, () => [input({ pitch: 1.2, fire: true })]);
  const skyOverheated = first(sky, 'cutter_overheated') !== null;
  const skyHeat = sim.hud(PLAYER).cutterHeatFrac;
  run(sim, 80, () => [input({ pitch: 1.2 })]);
  // Cutting is what overheats it: sweep the beam along the nearest wall until the lock trips.
  const wall = nearestWall(sim);
  let overheated = null;
  if (wall) {
    for (let i = 0; i < 240 && !overheated; i++) {
      const along = Math.sin(i / 12) * 1.2;
      const target = [wall.point[0] + wall.tangent[0] * along, wall.point[1] + 0.3 * Math.sin(i / 31), wall.point[2] + wall.tangent[2] * along];
      sim.step([input({ ...aimAt(sim, PLAYER, target), fire: true })]);
      overheated = first(sim.drainEvents(), 'cutter_overheated');
    }
  }
  const locked = sim.hud(PLAYER).cutterOverheated;
  run(sim, 80, () => [input({ pitch: 1.2 })]);
  const recovered = !sim.hud(PLAYER).cutterOverheated && sim.hud(PLAYER).cutterHeatFrac === 0;
  retire(sim);

  check(
    seed,
    'cutter',
    '20 damage every 0.08 s, severs a load-bearing post, stays cool on open sky, overheats cutting and recovers',
    {
      pulses: pulses.length >= 6 && pulses.every((event) => event.amount === 20) && pulses.length <= 7,
      support: severed && voxels > 0,
      skyStaysCool: !skyOverheated && skyHeat < 0.5,
      heat: overheated !== null && locked && recovered,
    },
    { pulsesInHalfSecond: pulses.length, postFound: target !== null, severed, collapseWarned: warned, voxelsRemoved: voxels, skyHeatFrac: round(skyHeat), wallFound: wall !== null, overheatTick: overheated?.tick }
  );
}

async function checkMortar(seed) {
  const loadout = { primary: 'frag_mortar', secondary: 'kinetic_carbine' };
  let sim = await sandbox(seed, loadout, { x: -7, z: 60 });
  const cratersBefore = sim.craters.craterCount;
  const events = run(sim, 150, (i) => [input({ pitch: -0.25, fire: i === 0 })]);
  const bounce = first(events, 'mortar_bounce');
  const blast = first(events, 'explosion', (event) => event.source === 'frag_mortar');
  const fuse = bounce && blast ? (blast.tick - bounce.tick) / 60 : 0;
  const craters = sim.craters.craterCount - cratersBefore;
  retire(sim);

  sim = await duel(seed, { loadout, gap: 8 });
  const aim = lobAt(sim, PLAYER, chestOf(sim, RIVAL), WEAPON_TUNING.mortar.speed, WEAPON_TUNING.mortar.gravity);
  const hit = run(sim, 60, (i) => [input({ ...aim, fire: i === 0 })]);
  const ko = first(hit, 'ko');
  retire(sim);

  check(
    seed,
    'mortar',
    'one audible bounce then a 0.55 s fuse and 2 m crater; a direct hit is a KO',
    { bounce: bounce !== null, fuse: Math.abs(fuse - 0.55) < 0.03, crater: craters > 0 && blast?.radius === 2, directKo: ko !== null && ko.victim === RIVAL },
    { fuseSec: round(fuse, 3), craters, directKoCause: ko?.cause }
  );
}

/** Hold the trigger on a driving Cybercab until it settles at the hold point. */
/** Holds fire on a Cybercab until the sling carries one. Returns the cab it carries, which can be a nearer one in the same line. */
function liftCab(sim, cab) {
  let guard = 0;
  while (guard++ < 120) {
    const player = sim.players[PLAYER];
    if (player.sling && player.sling.liftTicks === 0) return sim.traffic.cabs.find((candidate) => candidate.id === player.sling.target?.cabId) ?? null;
    const aim = aimAt(sim, PLAYER, [cab.position[0], cab.position[1] + 0.8, cab.position[2]]);
    sim.step([input({ ...aim, fire: guard > 20 })]);
    sim.drainEvents();
  }
  return null;
}

async function checkSling(seed) {
  const loadout = { primary: 'gravity_sling', secondary: 'rocket_launcher' };
  const onBlock = (cab) => cab.mode === 'driving' && cab.position[2] > 0 && cab.position[2] < 56;
  let sim = await duel(seed, { loadout, gap: 10 });
  run(sim, 900, () => [], () => sim.traffic.cabs.some(onBlock));
  const aimedAt = sim.traffic.cabs.find(onBlock);
  const side = Math.sign(aimedAt.position[0]) || 1;
  const z = aimedAt.position[2] - 4;
  sim.placePlayer(PLAYER, onStreet(side * 7.8, z), 0);
  sim.placePlayer(RIVAL, onStreet(side * 7.8, z - 10), Math.PI);
  const cab = liftCab(sim, aimedAt);
  const grabbed = cab !== null;
  // Scroll wheel: 0.5 m a notch between 2 and 8 m.
  const ahead = { yaw: 0, pitch: 0.15 };
  const holdAt = (steps) => {
    sim.step([input({ ...ahead, fire: true, wheelSteps: steps })]);
    run(sim, 45, () => [input({ ...ahead, fire: true })]);
    const com = cab.body.worldCom();
    return { setting: sim.hud(PLAYER).slingHoldDistanceM, actual: distance3(eyeOf(sim, PLAYER), [com.x, com.y, com.z]) };
  };
  const near = holdAt(-20);
  const far = holdAt(20);
  holdAt(-8);
  let settled = 0,
    koEvent = null;
  for (let i = 0; i < 240 && !koEvent; i++) {
    const speed = length3(cab.velocity);
    settled = speed < 3 ? settled + 1 : 0;
    const chest = chestOf(sim, RIVAL);
    const flight = Math.hypot(chest[0] - cab.position[0], chest[2] - cab.position[2]) / WEAPON_TUNING.sling.classes.cybercab.throwSpeed;
    const aim = aimAt(sim, PLAYER, [chest[0], chest[1] + 0.5 * 9.81 * flight * flight, chest[2]]);
    sim.step([input({ ...aim, fire: settled < 8 && sim.players[PLAYER].sling !== null })]);
    koEvent = first(sim.drainEvents(), 'ko');
  }
  retire(sim);

  // Live players are never grabbed; aiming at bare street rips up a paving block.
  sim = await duel(seed, { loadout, gap: 6, x: -9.6, z: 70 });
  const atRival = aimAt(sim, PLAYER, chestOf(sim, RIVAL));
  run(sim, 30, () => [input({ ...atRival, fire: true })]);
  const grabbedPlayer = sim.players[PLAYER].sling?.target?.type === 'player';
  const rivalUnmoved = velocityAfterStep(sim, RIVAL) < 0.5;
  run(sim, 40);
  const paving = run(sim, 60, () => [input({ pitch: -0.7, yaw: Math.PI / 2, fire: true })]);
  const lifted = first(paving, 'paving_lifted');
  const liftTicks = lifted ? lifted.tick - (sim.tick - 60) : -1;
  retire(sim);

  check(
    seed,
    'sling',
    'lifts a Cybercab, scroll sets 2-8 m hold, hurls it for an instant KO, never grabs players',
    {
      grabbed,
      scroll: near.setting === 2 && far.setting === 8 && far.actual - near.actual > 4,
      crush: koEvent?.cause === 'CYBERCAB_CRUSH' && koEvent.victim === RIVAL,
      noPlayerGrab: !grabbedPlayer && rivalUnmoved,
      paving: lifted !== null && liftTicks >= 30,
    },
    { nearM: round(near.actual), farM: round(far.actual), koCause: koEvent?.cause, impactMps: koEvent && round(koEvent.impactSpeedMps), pavingLiftTicks: liftTicks }
  );
}

async function checkPortal(seed) {
  const loadout = { primary: 'portal_projector', secondary: 'rocket_launcher' };
  let sim = await sandbox(seed, loadout, { x: -9.6, z: 20 });
  // Placed with the weapon: a floor ring, then a wall ring; R flips which end is next.
  const down = aimAt(sim, PLAYER, onStreet(-9.6, 14));
  run(sim, 30, (i) => [input({ ...down, fire: i === 1 })]);
  const afterEntry = sim.players[PLAYER].nextPortal;
  // z = 18 is flat facade: at z = 16 the shot meets a 20 cm door jamb, which cannot hold the 1.3 x 2.2 m oval.
  const wall = aimAt(sim, PLAYER, [-11.6, street(-11.6, 18) + 2.5, 18]);
  run(sim, 30, (i) => [input({ ...wall, fire: i === 1 })]);
  const placed = sim.players[PLAYER].portals.filter(Boolean);
  const aperture = placed[0] ? [placed[0].halfWidth, placed[0].halfHeight] : null;
  run(sim, 30, (i) => [input({ reload: i === 1 })]);
  const flipped = sim.players[PLAYER].nextPortal;

  const floor = onStreet(-4, 0);
  sim.combat.setPortal(PLAYER, 0, floor, streetSlopeAt(floor[0], floor[2]).normal);
  sim.combat.setPortal(PLAYER, 1, [11.6, 13.9, 8.6], [-1, 0, 0]);
  sim.drainEvents();
  sim.combat.launchProjectile('rocket', PLAYER, [floor[0], floor[1] + 4, floor[2]], [0, -WEAPON_TUNING.rocket.speed, 0]);
  const rocket = first(run(sim, 20), 'portal_traversal', (event) => event.entity === 'projectile');

  // A thrown Cybercab falls into the floor ring and leaves the wall ring faster.
  sim.combat.setPortal(PLAYER, 0, floor, streetSlopeAt(floor[0], floor[2]).normal);
  sim.combat.setPortal(PLAYER, 1, [11.6, 13.9, 8.6], [-1, 0, 0]);
  const cab = sim.traffic.cabs[0];
  sim.traffic.wreckCab(cab, [0, 0, 0], 'sling', sim.trafficEmitter);
  cab.body.setTranslation({ x: floor[0], y: floor[1] + 3, z: floor[2] }, true);
  cab.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
  cab.body.setLinvel({ x: 0, y: -12, z: 0 }, true);
  cab.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  run(sim, 1);
  const transit = first(run(sim, 60, () => [], (all) => first(all, 'portal_traversal') !== null), 'portal_traversal', (event) => event.entity === 'body');
  // Body poses are read before portals resolve, so the exit pose shows on the next tick.
  run(sim, 1);
  const exited = [cab.position[0], cab.velocity[0]];

  // Cutting the mounting surface closes that end.
  sim.combat.setPortal(PLAYER, 0, floor, streetSlopeAt(floor[0], floor[2]).normal);
  const end = sim.combat.setPortal(PLAYER, 1, [-11.6, street(-11.6, 16) + 2.4, 16], [1, 0, 0]);
  sim.fracture.carveSphere({ kind: 'sphere', center: [...end.probe], radiusM: 1, strength: 9, seed: 7, exposeStuds: false }, 'rocket', PLAYER);
  const closed = first(run(sim, 3), 'portal_closed');
  retire(sim);

  const ratio = (event) => (event ? event.speedOut / event.speedIn : 0);
  check(
    seed,
    'portal',
    '1.3 x 2.2 m oval pair from the weapon, 1.15x rocket and Cybercab transit, mount destruction closes',
    {
      placement: afterEntry === 1 && placed.length === 2 && aperture?.[0] === 0.65 && aperture?.[1] === 1.1,
      flip: flipped === 1,
      rocket: Math.abs(ratio(rocket) - 1.15) < 1e-9,
      cybercab: transit !== null && Math.abs(ratio(transit) - 1.15) < 1e-9 && exited[0] > 5 && exited[1] < 0,
      closes: closed?.reason === 'mount_destroyed' && closed.end === 1,
    },
    { rocketRatio: round(ratio(rocket), 4), cabRatio: round(ratio(transit), 4), cabSpeedOutMps: transit && round(transit.speedOut), cabX: round(exited[0]), cabVx: round(exited[1]), closed: closed?.reason }
  );
}

// ------------------------------------------------------------------ controls
async function checkGrapple(seed) {
  const sim = await sandbox(seed, { primary: 'rocket_launcher', secondary: 'kinetic_carbine' }, { x: 0, z: 40 });
  const mover = moverOf(sim, PLAYER);
  // A miss costs nothing: the very next press can latch.
  run(sim, 2, () => [input({ pitch: 1.45, grapple: true })]);
  const missed = !mover.grapple.active;
  run(sim, 2);
  const anchor = aimAt(sim, PLAYER, [11.7, 24, 16]);
  run(sim, 2, () => [input({ ...anchor, grapple: true })]);
  const latched = mover.grapple.active;
  const away = { yaw: anchor.yaw + Math.PI, pitch: 0.9 };
  let dropped = 0;
  const hold = (ticks, fields) => {
    for (let i = 0; i < ticks; i++) {
      sim.step([input({ ...away, grapple: true, ...fields(i) })]);
      if (!mover.grapple.active) dropped++;
    }
    return sim.drainEvents();
  };
  const shooting = hold(6, (i) => ({ fire: i === 1 }));
  const fired = first(shooting, 'weapon_fired', (event) => event.weapon === 'rocket_launcher') !== null;
  hold(3, (i) => ({ reload: i === 1 }));
  const reloading = sim.players[PLAYER].reloadTicks.primary > 0;
  let progress = 0;
  const throwing = hold(3, (i) => ({ breachCharge: i === 0 }));
  hold(36, () => {
    progress = Math.max(progress, sim.hud(PLAYER).c4DetonateHoldProgress);
    return { breachCharge: true };
  });
  const thrown = first(throwing, 'c4', (event) => event.event === 'thrown') !== null;
  const latches = mover.grapple.latchCount;
  const hud = sim.hud(PLAYER);
  // Releasing keeps the momentum.
  const before = [...mover.velocity];
  sim.step([input(away)]);
  const released = !mover.grapple.active;
  const kept = length3(mover.velocity) > length3(before) * 0.9;
  retire(sim);

  check(
    seed,
    'grapple',
    'right mouse latches through shooting, reloading and a G hold; misses are free',
    {
      missFree: missed && latched,
      shooting: fired,
      reloading,
      charge: thrown && progress === 1,
      neverInterrupted: dropped === 0 && latches === 1 && hud.leftArmGrappleActive && hud.grappleAnchor !== null,
      releaseKeepsSpeed: released && kept,
    },
    { fired, reloading, holdProgress: progress, ticksDropped: dropped, speedAtReleaseMps: round(length3(before)) }
  );
}

async function checkCharge(seed) {
  let sim = await duel(seed, { gap: 30 });
  const feet = aimAt(sim, PLAYER, onStreet(-9.6, 66));
  const tap = () => run(sim, 4, (i) => [input({ ...feet, breachCharge: i === 0 })]);
  const firstThrow = tap();
  const armedAt = run(sim, 60, () => [input(feet)]);
  const afterOne = sim.hud(PLAYER).c4ChargesAvailable;
  tap();
  const third = tap();
  run(sim, 60, () => [input(feet)]);
  const armed = sim.hud(PLAYER).c4ArmedPositions.length;
  const stuck = first(firstThrow.concat(armedAt), 'c4', (event) => event.event === 'stuck');
  const armedEvent = first(firstThrow.concat(armedAt), 'c4', (event) => event.event === 'armed');
  // Stand back, then hold G: nothing before 0.35 s, everything together at it.
  sim.placePlayer(PLAYER, onStreet(-9.6, 76), 0);
  run(sim, 3);
  const start = sim.tick;
  const progress = [];
  const holding = run(sim, 30, () => {
    progress.push(sim.hud(PLAYER).c4DetonateHoldProgress);
    return [input({ breachCharge: true })];
  });
  const release = run(sim, 4);
  const detonations = of(holding, 'c4', (event) => event.event === 'detonated');
  const detonateSec = detonations.length ? (detonations[0].tick - start) / 60 : 0;
  const releaseThrew = of(release, 'c4', (event) => event.event === 'thrown').length;
  const cooldowns = sim.hud(PLAYER).c4Cooldowns;
  run(sim, Math.ceil(Math.max(...cooldowns) * 60) + 2);
  const recharged = sim.hud(PLAYER).c4ChargesAvailable;
  retire(sim);

  // The rival shoots the blinking tab: disabled, no explosion, slot recharges.
  sim = await duel(seed, { gap: 16, rivalLoadout: { primary: 'kinetic_carbine', secondary: 'rocket_launcher' } });
  const spot = onStreet(-9.6, 64);
  const lob = aimAt(sim, PLAYER, spot);
  run(sim, 70, (i) => [input({ ...lob, breachCharge: i === 0 })]);
  const charge = sim.combat.charges[0];
  const atTab = aimAt(sim, RIVAL, charge.position);
  const shot = run(sim, 6, () => [input(lob), input({ ...atTab, fire: true })]);
  const defused = first(shot, 'c4', (event) => event.event === 'defused') !== null;
  const noBlast = of(shot, 'explosion').length === 0 && sim.combat.charges.length === 0;
  const recharging = sim.players[PLAYER].c4Slots.some((slot) => slot.rechargeTicks > 0);
  retire(sim);

  // Damage: up to 110 to an enemy, half to the owner.
  sim = await duel(seed, { gap: 14 });
  const atFeet = lobAt(sim, PLAYER, onStreet(-9.6, 56.4), WEAPON_TUNING.breachCharge.throwSpeed, WEAPON_TUNING.breachCharge.gravity);
  run(sim, 100, (i) => [input({ ...atFeet, breachCharge: i === 0 })]);
  const blast = run(sim, 30, () => [input({ breachCharge: true })]);
  const enemyDamage = first(blast, 'damage', (event) => event.victim === RIVAL)?.amount ?? 0;
  // Removing a downed player's charges starts their timers.
  run(sim, 3);
  run(sim, 4, (i) => [input({ ...feet, breachCharge: i === 0 })]);
  const deployed = sim.combat.charges.length;
  sim.placePlayer(PLAYER, [0, 0.5, -105], 0);
  run(sim, 60);
  const cleared = sim.combat.charges.length;
  retire(sim);

  check(
    seed,
    'charge',
    'G tap throws, 0.35 s hold detonates all, shootable tab defuses, 12 s independent recharge',
    {
      tap: first(firstThrow, 'c4', (event) => event.event === 'thrown') !== null && afterOne === 1,
      sticksAndArms: stuck !== null && armedEvent !== null && armedEvent.tick - stuck.tick === 36,
      twoOnly: armed === 2 && of(third, 'c4').length === 0,
      hold: detonations.length === 2 && detonations[0].tick === detonations[1].tick && detonateSec >= 0.35 && detonateSec < 0.4 && progress.includes(0) && releaseThrew === 0,
      recharge: cooldowns.every((seconds) => seconds > 11 && seconds <= 12) && recharged === 2,
      defuse: defused && noBlast && recharging,
      damage: enemyDamage > 40 && enemyDamage <= 110,
      clearedOnKo: deployed === 1 && cleared === 0,
    },
    { detonateSec: round(detonateSec, 3), cooldowns: cooldowns.map((value) => round(value)), enemyDamage: round(enemyDamage), defused }
  );
}

// ------------------------------------------------------------------ physics KOs
async function checkSlamAndBay(seed) {
  let sim = await duel(seed, { x: -10, z: 70 });
  // Wall slam: a rocket in the back of a rival already flying at a facade.
  sim.placePlayer(PLAYER, onStreet(4.4, 52.4), -Math.PI / 2);
  sim.placePlayer(RIVAL, [7.8, street(7.8, 52.4) + 0.9, 52.4], Math.PI / 2, [8, 1, 0]);
  let aim = aimAt(sim, PLAYER, chestOf(sim, RIVAL));
  const slam = first(run(sim, 90, (i) => [input({ ...aim, fire: i === 0 })]), 'ko');
  retire(sim);

  sim = await duel(seed, { x: -10, z: 70 });
  sim.placePlayer(RIVAL, onStreet(-10, -97.2), Math.PI);
  sim.placePlayer(PLAYER, onStreet(-10, -93), 0);
  run(sim, 3);
  aim = aimAt(sim, PLAYER, chestOf(sim, RIVAL));
  const dunk = first(run(sim, 240, (i) => [input({ ...aim, fire: i === 0 })]), 'ko');
  retire(sim);

  check(
    seed,
    'slam_and_bay',
    'WALL_SLAM at 16 m/s or more, BAY_DUNK with the last hitter credited',
    { wallSlam: slam?.cause === 'WALL_SLAM' && slam.killer === PLAYER && slam.impactSpeedMps >= 16, bayDunk: dunk?.cause === 'BAY_DUNK' && dunk.killer === PLAYER },
    { slamSpeedMps: slam && round(slam.impactSpeedMps), slam: slam?.cause, dunk: dunk?.cause }
  );
}

async function checkFacade(seed) {
  const sim = await duel(seed, { x: -7, z: 60, gap: 20 });
  const wall = sim.generator.members.find((member) => member.kind === 'wall' && member.story === 1 && Math.abs(member.center[0]) < 13);
  const start = sim.tick;
  sim.fracture.failMember(wall.id, [1, 0, 0], 'rocket', 1.5, PLAYER);
  let warning = null,
    detached = null,
    hudWarnings = 0;
  const events = run(sim, 60, () => {
    hudWarnings = Math.max(hudWarnings, sim.hud(RIVAL).collapseWarning06s.length);
    return [];
  }, (all) => first(all, 'island_detached') !== null);
  warning = first(events, 'collapse_warning');
  detached = first(events, 'island_detached');
  const warnedSec = detached ? (detached.tick - start) / 60 : 0;
  const island = sim.fracture.islands.find((candidate) => candidate.memberIds.includes(wall.id));
  let ko = null;
  if (island) {
    // Lay the facade flat two metres over the rival's head, already falling.
    const head = moverOf(sim, RIVAL).position;
    island.body.setTranslation({ x: head[0], y: head[1] + 4.2, z: head[2] }, true);
    island.body.setRotation({ x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 }, true);
    island.body.setLinvel({ x: 0, y: -12, z: 0 }, true);
    island.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    ko = first(run(sim, 60), 'ko', (event) => event.victim === RIVAL);
  }
  retire(sim);
  check(
    seed,
    'facade',
    '0.6 s collapse warning, then a falling facade crushes a pinned player: FACADE_CRUSH',
    { warning: warning !== null && hudWarnings > 0, delay: warnedSec >= 0.6 && warnedSec < 0.65, crush: ko?.cause === 'FACADE_CRUSH' && ko.killer === PLAYER },
    { warnedSec: round(warnedSec, 3), cause: ko?.cause, impactMps: ko && round(ko.impactSpeedMps) }
  );
}

/** Rotation that lays a body flat on the California Street grade. */
function onGrade(x, z) {
  const normal = streetSlopeAt(x, z).normal;
  const angle = Math.atan2(normal[2], normal[1]);
  return { x: Math.sin(angle / 2), y: 0, z: 0, w: Math.cos(angle / 2) };
}

function ramCab(sim, position, velocity) {
  const cab = sim.traffic.cabs[0];
  sim.traffic.wreckCab(cab, [0, 0, 0], 'impact', sim.trafficEmitter);
  cab.body.setTranslation({ x: position[0], y: position[1] + 0.1, z: position[2] }, true);
  cab.body.setRotation(onGrade(position[0], position[2]), true);
  cab.body.setLinvel({ x: velocity[0], y: velocity[1], z: velocity[2] }, true);
  cab.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
}

async function checkCybercab(seed) {
  // With room behind: 40 damage and a 10 m/s launch.
  let sim = await duel(seed, { x: -9.6, z: 70, gap: 20 });
  sim.placePlayer(RIVAL, onStreet(-2, 52), 0);
  run(sim, 5);
  ramCab(sim, onStreet(-5, 52), [11, 0, 0]);
  const open = run(sim, 40, () => [], (all) => first(all, 'damage') !== null);
  const bump = first(open, 'damage', (event) => event.victim === RIVAL);
  const bumpSpeed = velocityAfterStep(sim, RIVAL);
  const bumpAlive = sim.players[RIVAL].alive;
  retire(sim);

  // Pinned against a facade: instant.
  sim = await duel(seed, { x: -9.6, z: 70, gap: 20 });
  sim.placePlayer(RIVAL, onStreet(11.25, 52.4), 0);
  run(sim, 5);
  ramCab(sim, onStreet(8.2, 52.4), [12, 0, 0]);
  const pinned = first(run(sim, 40), 'ko', (event) => event.victim === RIVAL);
  retire(sim);

  check(
    seed,
    'cybercab',
    'a Cybercab closing 8 m/s or more hurts and launches, or crushes a pinned player',
    { launched: bump?.amount === 40 && bump.cause === 'CYBERCAB_CRUSH' && bumpAlive && bumpSpeed > 8, pinned: pinned?.cause === 'CYBERCAB_CRUSH' },
    { bumpDamage: bump?.amount, bumpSpeedMps: round(bumpSpeed), pinnedCause: pinned?.cause }
  );
}

async function checkCableCar(seed) {
  const sim = await duel(seed, { x: -9.6, z: 70, gap: 30 });
  sim.placePlayer(RIVAL, onStreet(-1.8, 32), 0);
  run(sim, 5);
  const car = sim.traffic.cableCars[0];
  sim.traffic.derail(car, 'blast', [0, 0, 0], sim.trafficEmitter);
  car.body.setTranslation({ x: -1.8, y: street(-1.8, 39.5) + 0.1, z: 39.5 }, true);
  car.body.setRotation(onGrade(-1.8, 39.5), true);
  const normal = streetSlopeAt(-1.8, 39.5).normal;
  car.body.setLinvel({ x: 0, y: 16 * normal[2], z: -16 * normal[1] }, true);
  car.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  const ko = first(run(sim, 60), 'ko', (event) => event.victim === RIVAL);
  retire(sim);
  check(seed, 'cable_car', 'a derailed cable car closing 12 m/s or more is out: CABLE_CAR', { ko: ko?.cause === 'CABLE_CAR' }, { cause: ko?.cause, impactMps: ko && round(ko.impactSpeedMps) });
}

// ------------------------------------------------------------------ match rules
async function checkRespawn(seed) {
  const sim = await duel(seed, { gap: 10 });
  sim.placePlayer(RIVAL, [0, 0.5, -105], 0);
  const events = run(sim, 120, () => [], (all) => first(all, 'ko') !== null);
  const ko = first(events, 'ko');
  const wrecked = sim.field.voxelsRemoved;
  const phase = sim.hud(RIVAL).phase;
  sim.step([input(), input({ switchLoadout: true })]);
  const canSwap = sim.hud(RIVAL).canQuickSwapLoadout && !sim.hud(PLAYER).canQuickSwapLoadout;
  const picks = sim.pickLoadout(RIVAL, 'gravity_sling') && sim.pickLoadout(RIVAL, 'portal_projector');
  const duplicateRejected = !sim.setLoadout(PLAYER, { primary: 'kinetic_carbine', secondary: 'kinetic_carbine' });
  const toyRejected = (sim.step([input(), input({ switchLoadout: false })]), sim.step([input(), input({ switchLoadout: true })]), !sim.pickLoadout(RIVAL, 'winch'));
  let ticks = 0;
  while (!sim.players[RIVAL].alive && ticks < 300) {
    sim.step([]);
    ticks++;
  }
  const downSec = (sim.tick - ko.tick) / 60;
  const loadout = sim.players[RIVAL].loadout;
  const rival = sim.players[RIVAL];
  const vitals = rival.hp === 100 && rival.shield === 40;
  const scores = [...sim.match.scores];

  // Shield comes back 5 s after the last damage.
  const player = sim.players[PLAYER];
  sim.damagePlayer(PLAYER, 30, -1, 'ELIMINATION', [0, 0, 0]);
  run(sim, 299);
  const beforeDelay = player.shield;
  run(sim, 121);
  const afterDelay = player.shield;
  const persistent = sim.field.voxelsRemoved >= wrecked;
  retire(sim);

  check(
    seed,
    'respawn',
    '2.5 s respawn with [M] swap, full vitals, 40 shield back after 5 s',
    {
      koCam: phase === 'ko_cam',
      swap: canSwap && picks && loadout.primary === 'gravity_sling' && loadout.secondary === 'portal_projector',
      rules: duplicateRejected && toyRejected,
      timing: Math.abs(downSec - 2.5) < 0.05,
      vitals: vitals && scores[0] === 1,
      regen: beforeDelay === 10 && afterDelay > beforeDelay && persistent,
    },
    { downSec: round(downSec, 3), loadout, shieldBefore: beforeDelay, shieldAfter: round(afterDelay) }
  );
}

async function checkMatchRules(seed) {
  const sim = await createSim(seed, '2v2');
  goLive(sim);
  const enemies = sim.players.filter((player) => player.team === 1).map((player) => player.index);
  const allies = sim.players.filter((player) => player.team === 0).map((player) => player.index);
  const bay = (index, slot) => sim.placePlayer(index, [-4 + slot * 3, 0.5, -105], 0);
  const waitAlive = () => run(sim, 260, () => [], () => sim.players.every((player) => player.alive));
  // Seven enemy dunks, then both teams reach the eighth on one tick.
  for (let round = 0; round < 3; round++) {
    waitAlive();
    enemies.forEach(bay);
    run(sim, 120, () => [], () => enemies.every((index) => !sim.players[index].alive));
  }
  waitAlive();
  bay(enemies[0], 0);
  run(sim, 120, () => [], () => !sim.players[enemies[0]].alive);
  const afterSeven = [...sim.match.scores];
  const livePhase = sim.match.phase;
  waitAlive();
  enemies.slice(0, 1).concat(allies.slice(0, 1)).forEach(bay);
  run(sim, 180, () => [], () => sim.match.phase === 'match_end');
  const finalScores = [...sim.match.scores];
  const ended = sim.match.phase;
  const winner = sim.match.winnerTeam;
  retire(sim);

  check(
    seed,
    'match_2v2',
    '2v2 runs to 8 KOs while play continues',
    { seven: afterSeven[0] === 7 && livePhase === 'live', eighth: ended === 'match_end' && finalScores[0] === 8 && winner === 0 },
    { afterSeven, finalScores }
  );
}

// ------------------------------------------------------------------ Solo Sandbox
async function checkToys(seed) {
  const fire = async (weapon, aimPoint, ticks = 150, extra = () => ({})) => {
    const sim = await sandbox(seed, { primary: weapon, secondary: 'rocket_launcher' }, { x: -4, z: 52 });
    const aim = aimAt(sim, PLAYER, aimPoint(sim));
    const events = run(sim, ticks, (i) => [input({ ...aim, fire: i === 1, ...extra(i) })]);
    return { sim, events, aim };
  };
  const facade = () => [-11.6, street(-11.6, 52) + 2.6, 52.4];

  const bore = await fire('deep_bore', facade, 40);
  const boreBlast = first(bore.events, 'explosion', (event) => event.source === 'deep_bore');
  const boreDepth = boreBlast ? -11.6 - boreBlast.position[0] : 0;
  retire(bore.sim);

  const fault = await fire('faultline', facade, 40);
  const faultBlasts = of(fault.events, 'explosion', (event) => event.source === 'faultline');
  const faultSpread = faultBlasts.length === 3 ? Math.max(...faultBlasts.map((event) => event.position[2])) - Math.min(...faultBlasts.map((event) => event.position[2])) : 0;
  retire(fault.sim);

  const winch = await fire('winch', facade, 4);
  const second = aimAt(winch.sim, PLAYER, onStreet(-4, 47));
  let tension = 0;
  run(winch.sim, 60, (i) => {
    tension = Math.max(tension, ...winch.sim.combat.cables.map((cable) => cable.tensionN), 0);
    return [input({ ...second, fire: i === 25 })];
  });
  retire(winch.sim);

  const vortex = await fire('vortex_core', () => onStreet(-4, 40), 160);
  const spawned = first(vortex.events, 'vortex_spawn') !== null;
  const flung = first(vortex.events, 'vortex_fling') !== null;
  retire(vortex.sim);

  const strike = await fire('airstrike', () => onStreet(-9, 30), 130);
  const marked = first(strike.events, 'airstrike_marked');
  const impact = first(strike.events, 'airstrike_impact');
  const strikeDelay = marked && impact ? (impact.tick - marked.tick) / 60 : 0;
  retire(strike.sim);

  // Unlimited C4, and toys are locked outside the sandbox.
  const sim = await sandbox(seed, undefined, { x: -4, z: 52 });
  const down = aimAt(sim, PLAYER, onStreet(-4, 47));
  for (let count = 0; count < 5; count++) run(sim, 6, (i) => [input({ ...down, breachCharge: i === 0 })]);
  const charges = sim.combat.charges.length;
  const available = sim.hud(PLAYER).c4ChargesAvailable;
  const sandboxPick = sim.pickLoadout(PLAYER, 'winch');
  retire(sim);
  const pvp = await createSim(seed, '1v1');
  const locked = protocol.TOYBOX_WEAPON_IDS.every((weapon) => !pvp.pickLoadout(PLAYER, weapon));
  const six = protocol.PVP_WEAPON_IDS.length === 6 && protocol.WEAPON_CATALOG.filter((entry) => entry.pvp).length === 6;
  retire(pvp);

  check(
    seed,
    'toys',
    'Deep Bore, Faultline, Winch, Vortex, Strike, unlimited C4; toys stay out of PvP',
    {
      deepBore: boreDepth > 2.5,
      faultline: faultBlasts.length === 3 && faultSpread > 1.2,
      winch: tension > 0,
      vortex: spawned && flung,
      strike: Math.abs(strikeDelay - 1.5) < 0.05,
      unlimitedCharges: charges === 5 && available === 2,
      pvpLock: locked && sandboxPick && six,
    },
    { boreDepthM: round(boreDepth), faultlineSpreadM: round(faultSpread), winchTensionKN: round(tension / 1000, 1), strikeDelaySec: round(strikeDelay), charges }
  );
}

async function checkReset(seed) {
  const session = new Session();
  session.connect();
  const collect = async () => {
    for (let pass = 0; pass < 3; pass++) await session.post('HeapProfiler.collectGarbage');
    return process.memoryUsage().heapUsed;
  };
  const sim = await sandbox(seed, { primary: 'airstrike', secondary: 'rocket_launcher' }, { x: -4, z: 52 });
  const samples = [];
  const wrecked = [];
  const pristine = [];
  for (let round = 0; round < 5; round++) {
    sim.setLoadout(PLAYER, { primary: 'airstrike', secondary: 'rocket_launcher' });
    sim.placePlayer(PLAYER, onStreet(-4, 52), 0);
    const down = aimAt(sim, PLAYER, onStreet(-4, 47));
    run(sim, 6, (i) => [input({ ...down, breachCharge: i === 0 })]);
    const target = aimAt(sim, PLAYER, [-11.6, street(-11.6, 34) + 2, 34]);
    run(sim, 180, (i) => [input({ ...target, fire: i === 1 })]);
    wrecked.push(sim.field.voxelsRemoved);
    run(sim, 2, (i) => [input({ resetCity: i === 0 })]);
    pristine.push(sim.field.voxelsRemoved === 0 && sim.craters.craterCount === 0 && sim.fracture.islands.length === 0 && sim.combat.charges.length === 0);
    samples.push(await collect());
  }
  retire(sim);
  session.disconnect();
  // Sample 0 is after the first reset (warm caches); growth is measured over the next four.
  const growth = samples[4] - samples[0];
  check(
    seed,
    'reset',
    'Reset City restores the street; heap grows 5 MB at most over 4 resets',
    { destroyed: wrecked.every((voxels) => voxels > 0), pristine: pristine.every(Boolean), heap: growth <= 5 * 1024 * 1024 },
    { voxelsPerRound: wrecked, growthKB: round(growth / 1024, 1) }
  );
}

// ------------------------------------------------------------------ duel bot
/** Scripted stand-in for the human. `sharp` hunts and aims well; `passive` barely plays. */
function scriptedHuman(sim, skill, tick) {
  const me = sim.players[PLAYER],
    foe = sim.players[RIVAL];
  if (!me.alive || sim.match.phase !== 'live') return input({ yaw: me.mover.yaw });
  if (skill === 'passive') return input({ yaw: me.mover.yaw, pitch: 0.9, fire: tick % 240 === 0 });
  const eye = eyeOf(sim, PLAYER);
  const chest = chestOf(sim, RIVAL);
  const distance = distance3(eye, chest);
  const direction = [(chest[0] - eye[0]) / distance, (chest[1] - eye[1]) / distance, (chest[2] - eye[2]) / distance];
  const visible = foe.alive && !sim.field.raycast(eye, direction, Math.max(0, distance - 0.6));
  const aim = aimAt(sim, PLAYER, chest);
  // Walk around anything solid right ahead.
  const chestSelf = chestOf(sim, PLAYER);
  const turn = [0, 0.8, -0.8, 1.6, -1.6].find((offset) => !sim.field.raycast(chestSelf, [-Math.sin(aim.yaw + offset), 0, -Math.cos(aim.yaw + offset)], 2)) ?? Math.PI;
  const strafing = visible && distance < 30;
  return input({
    yaw: strafing ? aim.yaw : aim.yaw + turn,
    pitch: visible ? aim.pitch : 0,
    moveForward: distance > 14 || !visible ? 1 : 0,
    moveRight: strafing ? (Math.floor(tick / 50) % 2 ? 1 : -1) : 0,
    sprint: true,
    jump: tick % 100 === 0,
    selectSlot: tick % 30 === 0 ? 'secondary' : null,
    fire: visible && distance < 60,
  });
}

async function playBotMatch(seed, skill, replay) {
  const sim = await V4Simulation.create({ seed, mode: '1v1', autoBegin: true });
  sim.setLoadout(PLAYER, { primary: 'rocket_launcher', secondary: 'kinetic_carbine' });
  const bot = sim.bots.get(RIVAL);
  const recorded = [];
  const hashes = [];
  const stats = { fired: 0, grapples: 0, slides: 0, charges: 0, kos: 0, travelM: 0, lowest: bot.adapt, highest: bot.adapt, largestStep: 0, evadeTicks: 0 };
  let previous = [...moverOf(sim, RIVAL).position];
  let adapt = bot.adapt;
  const limit = replay ? replay.length : 14000;
  for (let index = 0; index < limit && sim.match.phase !== 'match_end'; index++) {
    const command = replay ? replay[index] : scriptedHuman(sim, skill, index);
    recorded.push(command);
    sim.step([command]);
    for (const event of sim.drainEvents()) {
      if (event.kind === 'weapon_fired' || event.kind === 'hitscan') stats.fired += event.player === RIVAL ? 1 : 0;
      if (event.kind === 'movement' && event.player === RIVAL && event.action === 'grapple_latch') stats.grapples++;
      if (event.kind === 'movement' && event.player === RIVAL && event.action === 'slide') stats.slides++;
      if (event.kind === 'c4' && event.player === RIVAL && event.event === 'thrown') stats.charges++;
      if (event.kind === 'ko' && event.killer === RIVAL) stats.kos++;
    }
    const position = moverOf(sim, RIVAL).position;
    const moved = distance3(position, previous);
    if (moved < 2) stats.travelM += moved;
    previous = [...position];
    if (bot.intent === 'evade') stats.evadeTicks++;
    stats.largestStep = Math.max(stats.largestStep, Math.abs(bot.adapt - adapt));
    adapt = bot.adapt;
    stats.lowest = Math.min(stats.lowest, adapt);
    stats.highest = Math.max(stats.highest, adapt);
    if (sim.tick % 300 === 0) hashes.push(sim.stateHash());
  }
  hashes.push(sim.stateHash());
  const outcome = { recorded, hashes, stats, adapt, scores: [...sim.match.scores], phase: sim.match.phase, ticks: sim.tick };
  retire(sim);
  return outcome;
}

async function checkBot(seed) {
  const runs = {};
  for (const skill of ['passive', 'sharp']) {
    const live = await playBotMatch(seed, skill);
    const replay = await playBotMatch(seed, skill, live.recorded);
    const identical = live.hashes.length === replay.hashes.length && live.hashes.every((hash, index) => hash === replay.hashes[index]) && live.adapt === replay.adapt;
    runs[skill] = { ...live, identical };
  }
  const { passive, sharp } = runs;
  const summary = (outcome) => ({
    score: outcome.scores.join('-'),
    seconds: round(outcome.ticks / 60, 1),
    adapt: round(outcome.adapt, 3),
    lowest: round(outcome.stats.lowest, 3),
    highest: round(outcome.stats.highest, 3),
    botShots: outcome.stats.fired,
    botGrapples: outcome.stats.grapples,
    botSlides: outcome.stats.slides,
    botCharges: outcome.stats.charges,
    botTravelM: round(outcome.stats.travelM, 0),
    finalHash: outcome.hashes.at(-1),
  });
  check(
    seed,
    'bot',
    'full 1v1 against the local bot: DDA scales to the player, moves and fights, replays bit-identically',
    {
      botCanWin: passive.phase === 'match_end' && passive.scores[1] === 5,
      skilledPlayerCanWin: sharp.phase === 'match_end' && sharp.scores[0] === 5,
      // The adaptive layer is bounded to ±adaptLimit inside the tier (B11): it still moves both ways.
      easesOff: passive.adapt < -BOT_TUNING.adaptLimit / 2,
      stepsUp: sharp.stats.highest > BOT_TUNING.adaptLimit / 2,
      smooth: passive.stats.largestStep <= BOT_TUNING.maxStepPerWindow + 1e-9 && sharp.stats.largestStep <= BOT_TUNING.maxStepPerWindow + 1e-9,
      fights: passive.stats.fired + sharp.stats.fired > 0,
      // Grapples are route-graph moves now (spec B8 retires grapples at random surfaces), and the
      // default LEVEL 2 bot takes no high ground, so grapple use is proven by the Level 3-4 soak in
      // qa/verify_v85_bots.mjs and only reported here.
      moves: passive.stats.travelM > 60 && passive.stats.slides + sharp.stats.slides > 0,
      deterministic: passive.identical && sharp.identical,
    },
    { passive: summary(passive), sharp: summary(sharp) }
  );
}

const DODGE_VOLLEYS = 40;

async function checkBotTactics(seed) {
  // A target hiding in a house: the bot shoots or breaches the cover. The bot only knows what it
  // has seen (fair information), so the target peeks out into view for 0.6 s every 6 s.
  let sim = await V4Simulation.create({ seed, mode: '1v1', autoBegin: true });
  goLive(sim);
  sim.placePlayer(PLAYER, onStreet(-11, 48), 0);
  sim.placePlayer(RIVAL, onStreet(-6, 34), 0);
  const bot = sim.bots.get(RIVAL);
  let sieged = false,
    breaches = 0,
    chargesThrown = 0,
    chargesDetonated = 0;
  for (let i = 0; i < 1800; i++) {
    // An unkillable dummy: one full-damage rocket (140) would otherwise end the hiding.
    sim.players[PLAYER].hp = 1000;
    sim.players[PLAYER].shield = sim.players[PLAYER].maxShield;
    if (i % 360 === 36) sim.placePlayer(PLAYER, onStreet(-16, 48), 0);
    if (i % 360 === 0 && i > 0) sim.placePlayer(PLAYER, onStreet(-11, 48), 0);
    sim.step([]);
    sieged ||= bot.intent === 'siege';
    for (const event of sim.drainEvents()) {
      if (event.kind === 'explosion' && event.owner === RIVAL) breaches++;
      if (event.kind !== 'c4' || event.player !== RIVAL) continue;
      if (event.event === 'thrown') chargesThrown++;
      if (event.event === 'detonated') chargesDetonated++;
    }
  }
  const carved = sim.field.voxelsRemoved;
  retire(sim);

  // Rockets from the player: the bot gets out of the way of some of them. The default bot
  // (LEVEL 2) dodges only shells it has watched for its reaction time, at a 35% rate (spec B7),
  // so the sample is 40 volleys and the bar is one in eight.
  sim = await V4Simulation.create({ seed, mode: '1v1', autoBegin: true });
  goLive(sim);
  sim.placePlayer(PLAYER, onStreet(0, 60), 0);
  sim.placePlayer(RIVAL, onStreet(0, 30), Math.PI);
  const dodger = sim.bots.get(RIVAL);
  let evasions = 0;
  for (let volley = 0; volley < DODGE_VOLLEYS; volley++) {
    sim.players[RIVAL].hp = 100;
    sim.players[PLAYER].hp = 100;
    const from = [0, sim.players[RIVAL].mover.position[1] + 14, sim.players[RIVAL].mover.position[2] + 14];
    const to = chestOf(sim, RIVAL);
    const span = distance3(from, to);
    sim.combat.launchProjectile('rocket', PLAYER, from, from.map((value, axis) => ((to[axis] - value) / span) * 30));
    let evaded = false;
    run(sim, 45, () => [], () => {
      evaded ||= dodger.intent === 'evade';
      return false;
    });
    if (evaded) evasions++;
  }
  retire(sim);

  check(seed, 'bot_tactics', 'blasts cover with rockets and charges when the target hides, and dodges incoming rockets', { siege: sieged && breaches > 0 && carved > 0, charges: chargesThrown > 0 && chargesDetonated > 0, dodge: evasions >= DODGE_VOLLEYS / 8 }, { coverBlasts: breaches, chargesThrown, chargesDetonated, voxelsRemoved: carved, rocketsDodged: evasions, volleys: DODGE_VOLLEYS });
}

// ------------------------------------------------------------------ main
const CHECKS = {
  rocket: checkRocket,
  carbine: checkCarbine,
  cutter: checkCutter,
  mortar: checkMortar,
  sling: checkSling,
  portal: checkPortal,
  grapple: checkGrapple,
  charge: checkCharge,
  slam_and_bay: checkSlamAndBay,
  facade: checkFacade,
  cybercab: checkCybercab,
  cable_car: checkCableCar,
  respawn: checkRespawn,
  match_2v2: checkMatchRules,
  toys: checkToys,
  reset: checkReset,
  bot: checkBot,
  bot_tactics: checkBotTactics,
};
const only = args.only ? new Set(args.only.split(',')) : null;
const started = performance.now();
for (const seed of SEEDS) {
  const before = { ...totals };
  for (const [id, runCheck] of Object.entries(CHECKS)) {
    if (only && !only.has(id)) continue;
    try {
      await runCheck(seed);
    } catch (error) {
      check(seed, id, 'threw', { completed: false }, { error: String(error?.stack ?? error).split('\n').slice(0, 3).join(' | ') });
    }
  }
  const delta = Object.fromEntries(Object.keys(totals).map((key) => [key, totals[key] - before[key]]));
  check(seed, 'integrity', 'zero NaN/Inf, tunneling and underworld events', { clean: delta.nan_or_inf_events === 0 && delta.tunneling_events === 0 && delta.camera_underworld_events === 0 }, delta);
}
const failed = results.filter((result) => !result.pass);
const report = {
  seeds: SEEDS,
  passed: results.length - failed.length,
  total: results.length,
  failed: failed.map((result) => `${result.seed}:${result.id}`),
  seconds: round((performance.now() - started) / 1000, 1),
  results,
};
if (args.json) writeFileSync(args.json, JSON.stringify(report, null, 2));
console.log(`\n${report.passed}/${report.total} checks passed in ${report.seconds}s${failed.length ? ` (failed: ${report.failed.join(', ')})` : ''}`);
process.exit(failed.length ? 1 : 0);
