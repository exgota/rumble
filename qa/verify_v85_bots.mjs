#!/usr/bin/env node
/**
 * Headless verification of the V8.5 human-grade bots (V8_GAME_FEEL_AND_TOYBOX_SPEC section 3.10).
 *
 *   ./run_slot -- node qa/verify_v85_bots.mjs [--only=reaction,adad] [--soak-minutes=10] [--json=report.json]
 *
 * Every check drives the real simulation. Bots act only through the input they return; the
 * scripted opponent acts through player input too, except where a check needs a fixed situation
 * (a target placed in view, a shield broken by a known amount), which is set up directly.
 * Exit code 0 means every check passed.
 */
import { createRequire, registerHooks } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'package.json'));
const esbuild = require('esbuild');
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      // City modules import without extensions (bundler style).
      if (specifier.startsWith('.') && !/\.[cm]?[jt]s$/.test(specifier) && context.parentURL) {
        const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
        for (const suffix of ['.ts', '/index.ts']) {
          try {
            readFileSync(base + suffix);
            return { url: pathToFileURL(base + suffix).href, shortCircuit: true };
          } catch {
            // try the next suffix
          }
        }
      }
      throw error;
    }
  },
  load(url, context, nextLoad) {
    if (url.startsWith('file:') && url.endsWith('.ts')) {
      const file = fileURLToPath(url);
      return { format: 'module', source: esbuild.transformSync(readFileSync(file, 'utf8'), { loader: 'ts', format: 'esm', sourcefile: file, target: 'es2022' }).code, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const importSource = (relative) => import(pathToFileURL(path.join(root, relative)).href);
const v4 = await importSource('src/sim/v4/index.ts');
const { V4Simulation, NEUTRAL_INPUT, BOT_TIERS, BOT_TIER_IDS, TACTICS_TUNING, OBSERVATION_SIZE, MACRO_ACTIONS, evaluateMacroPolicy, parseMacroPolicyWeights, botSeatLabel, streetElevationAt } = v4;

const args = Object.fromEntries(process.argv.slice(2).map((arg) => arg.replace(/^--/, '').split('=')));
const SOAK_MINUTES = Number(args['soak-minutes'] ?? 10);
const PLAYER = 0;
const RIVAL = 1;

// ------------------------------------------------------------------ helpers
const round = (value, digits = 2) => Number(Number(value).toFixed(digits));
const distance3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const horizontal = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const input = (fields = {}) => ({ ...NEUTRAL_INPUT, ...fields });
const onStreet = (x, z) => [x, streetElevationAt(x, z) + 0.02, z];
const eyeOf = (sim, index) => {
  const mover = sim.players[index].mover;
  return [mover.position[0], mover.position[1] + mover.eyeHeight, mover.position[2]];
};
const chestOf = (sim, index) => {
  const mover = sim.players[index].mover;
  return [mover.position[0], mover.position[1] + 1.1, mover.position[2]];
};
const yawToward = (from, to) => Math.atan2(-(to[0] - from[0]), -(to[2] - from[2]));
function lineClear(sim, from, to) {
  const offset = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const length = Math.hypot(...offset);
  if (length < 1e-6) return true;
  return !sim.field.raycast(from, offset.map((value) => value / length), Math.max(0, length - 0.3));
}

let sanFrancisco = null;
async function sanFranciscoCity() {
  if (sanFrancisco) return sanFrancisco;
  const cityStream = await importSource('src/voxel/city_stream.ts');
  const sfCity = await importSource('src/game/city/san_francisco_city.ts');
  const decoded = cityStream.decodeSpawn(new Uint8Array(gunzipSync(readFileSync(path.join(root, 'src/voxel/city_data/san_francisco_spawn.bin')))));
  sanFrancisco = sfCity.createSanFranciscoCity(decoded.world, decoded.layout);
  return sanFrancisco;
}

/** A 1v1 where seat 0 is scripted and seat 1 is a bot of `tier`. */
async function duel(seed, tier, { loadout = { primary: 'rocket_launcher', secondary: 'kinetic_carbine' }, rivalLoadout = loadout, city } = {}) {
  const sim = await V4Simulation.create({
    seed,
    mode: '1v1',
    autoBegin: true,
    city,
    roster: [
      { name: 'Scripted', team: 0 },
      { name: 'Bot', team: 1, isBot: true, botTier: tier },
    ],
  });
  sim.setLoadout(PLAYER, loadout);
  sim.setLoadout(RIVAL, rivalLoadout);
  for (let guard = 0; guard < 900 && sim.match.phase !== 'live'; guard++) sim.step([]);
  if (sim.match.phase !== 'live') throw new Error(`never reached live (phase ${sim.match.phase})`);
  sim.drainEvents();
  return { sim, bot: sim.bots.get(RIVAL) };
}

/** Bot against bot. */
async function botMatch(seed, tiers, city) {
  const sim = await V4Simulation.create({
    seed,
    mode: '1v1',
    autoBegin: true,
    city,
    roster: tiers.map((tier, index) => ({ name: `Bot ${index}`, team: index, isBot: true, botTier: tier })),
  });
  for (let index = 0; index < tiers.length; index++) sim.setLoadout(index, { primary: 'rocket_launcher', secondary: 'kinetic_carbine' });
  return { sim, bots: tiers.map((_, index) => sim.bots.get(index)) };
}

const totals = { nan_or_inf_events: 0, tunneling_events: 0, camera_underworld_events: 0, ticks: 0 };
function retire(sim) {
  const telemetry = sim.telemetry();
  for (const key of Object.keys(totals)) totals[key] += key === 'ticks' ? telemetry.tick : telemetry[key];
  sim.dispose();
}

const results = [];
function check(id, name, assertions, metrics = {}) {
  const failed = Object.entries(assertions)
    .filter(([, value]) => !value)
    .map(([key]) => key);
  const pass = failed.length === 0;
  results.push({ id, name, pass, failed, metrics });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${id}: ${name} ${JSON.stringify(metrics)}${pass ? '' : ` FAILED: ${failed.join(', ')}`}`);
}

/** Keep a scripted seat alive and unhurt without touching the bot. */
function shield(sim, index) {
  const player = sim.players[index];
  player.hp = player.maxHp;
  player.shield = player.maxShield;
}

// ------------------------------------------------------------------ 1. fair information
/**
 * A silent enemy that never enters the bot's view stays unknown: no memory for 20 s and the bot
 * never wanders within 10 m of it. The enemy stands inside a closed house off the street.
 */
async function checkFairInformation() {
  const rows = [];
  for (const tier of BOT_TIER_IDS) {
    for (const seed of [11, 12]) {
      const { sim, bot } = await duel(seed, tier);
      const hide = onStreet(-16, 48);
      sim.placePlayer(PLAYER, hide, 0);
      let everKnown = false,
        closest = Infinity;
      for (let tick = 0; tick < 20 * 60; tick++) {
        shield(sim, PLAYER);
        sim.placePlayer(PLAYER, hide, 0);
        sim.step([input({ yaw: 0 })]);
        sim.drainEvents();
        const memory = bot.perception.memories[PLAYER];
        if (memory && (memory.visible || memory.lastKnownTick >= 0 || memory.lastSeenTick >= 0)) everKnown = true;
        closest = Math.min(closest, horizontal(sim.players[RIVAL].mover.position, hide));
      }
      rows.push({ tier, seed, everKnown, closestM: round(closest, 1) });
      retire(sim);
    }
  }
  check('fair_info', 'a silent unseen enemy stays unknown for 20 s and the bot never comes within 10 m', { neverKnown: rows.every((row) => !row.everKnown), neverClose: rows.every((row) => row.closestM >= 10) }, { runs: rows });
}

// ------------------------------------------------------------------ 2. reaction
/**
 * An enemy appears straight ahead at 16 m. The bot's view must not move until its tier's reaction
 * time has passed (CS2 / Quake III reaction model), and must start moving within one tick of it.
 */
async function checkReaction() {
  const rows = [];
  for (const tier of BOT_TIER_IDS) {
    const { sim, bot } = await duel(21, tier);
    const botAt = onStreet(-6, 34);
    sim.placePlayer(RIVAL, botAt, Math.PI);
    // Out of sight inside a house until the reveal.
    sim.placePlayer(PLAYER, onStreet(-16, 48), 0);
    for (let tick = 0; tick < 30; tick++) sim.step([]);
    // Put the target a little off the bot's current view line so the first aim motion is visible.
    const yaw = bot.aim.yaw;
    const forward = [-Math.sin(yaw + 0.05), 0, -Math.cos(yaw + 0.05)];
    const target = sim.players[RIVAL].mover.position.map((value, axis) => value + forward[axis] * 16);
    sim.placePlayer(PLAYER, onStreet(target[0], target[2]), yaw + Math.PI);
    const placedTick = sim.tick;
    let firstMotion = -1,
      acquisition = -1;
    for (let tick = 0; tick < 90 && firstMotion < 0; tick++) {
      shield(sim, PLAYER);
      sim.step([input()]);
      sim.drainEvents();
      if (acquisition < 0 && bot.aim.acquiredIndex === PLAYER) acquisition = bot.aim.acquisitionTick;
      if (bot.aim.firstMotionTick >= 0) firstMotion = bot.aim.firstMotionTick;
    }
    const memory = bot.perception.memories[PLAYER];
    const expected = Math.round((BOT_TIERS[tier].reactionSec + (memory?.peripheral ? 0.12 : 0)) * 60);
    const measured = firstMotion >= 0 && acquisition >= 0 ? firstMotion - acquisition : -1;
    rows.push({ tier, expectedTicks: expected, measuredTicks: measured, sightLatencyTicks: acquisition - placedTick, floorMs: round((measured / 60) * 1000, 0) });
    retire(sim);
  }
  check(
    'reaction',
    'first aim motion lands on the tier reaction time to within one tick; never under 200 ms',
    { withinOneTick: rows.every((row) => row.measuredTicks >= 0 && Math.abs(row.measuredTicks - row.expectedTicks) <= 1), floor200ms: rows.every((row) => row.floorMs >= 200 - 17) },
    { tiers: rows }
  );
}

// ------------------------------------------------------------------ 3. ADAD accuracy
/** A carbine bot shooting at a target that strafes left and right with a fixed reversal interval. */
async function adadAccuracy(tier, seed, reversalSec, seconds = 30) {
  // The portal projector is never a duel weapon at this range, so the carbine does all the work.
  const { sim, bot } = await duel(seed, tier, { loadout: { primary: 'kinetic_carbine', secondary: 'portal_projector' } });
  const botAt = onStreet(-4, 40);
  const targetAt = onStreet(-4, 58);
  sim.placePlayer(RIVAL, botAt, yawToward(targetAt, botAt));
  sim.placePlayer(PLAYER, targetAt, yawToward(botAt, targetAt) + Math.PI);
  let shots = 0,
    hits = 0;
  const reversalTicks = Math.round(reversalSec * 60);
  for (let tick = 0; tick < seconds * 60; tick++) {
    shield(sim, PLAYER);
    shield(sim, RIVAL);
    const me = sim.players[PLAYER].mover;
    // Keep the duel lane: drift back to the start line between strafes.
    const back = targetAt[2] - me.position[2];
    const side = Math.floor(tick / reversalTicks) % 2 ? 1 : -1;
    const facing = yawToward(me.position, sim.players[RIVAL].mover.position);
    sim.step([input({ yaw: facing, moveRight: side, moveForward: Math.max(-1, Math.min(1, -back * 0.5)) })]);
    for (const event of sim.drainEvents()) {
      if (event.kind === 'weapon_fired' && event.player === RIVAL && event.weapon === 'kinetic_carbine') shots++;
      if (event.kind === 'damage' && event.attacker === RIVAL && event.victim === PLAYER) hits++;
    }
  }
  retire(sim);
  return { shots, hits, accuracy: shots ? hits / shots : 0 };
}

const ADAD_BANDS = { level_1: [0.12, 0.18], level_2: [0.2, 0.26], level_3: [0.28, 0.34], level_4: [0.36, 0.42] };
async function checkAdad() {
  const rows = [];
  // Ten seeds of 30 s each: about 800 carbine shots per tier and rhythm.
  const seeds = [31, 32, 33, 34, 35, 36, 37, 38, 39, 40];
  for (const tier of BOT_TIER_IDS) {
    const slow = { shots: 0, hits: 0 },
      fast = { shots: 0, hits: 0 };
    for (const seed of seeds) {
      const a = await adadAccuracy(tier, seed, 0.6);
      const b = await adadAccuracy(tier, seed, 0.3);
      slow.shots += a.shots;
      slow.hits += a.hits;
      fast.shots += b.shots;
      fast.hits += b.hits;
    }
    const accuracy = slow.hits / Math.max(1, slow.shots);
    const halved = fast.hits / Math.max(1, fast.shots);
    rows.push({ tier, accuracy: round(accuracy, 3), band: ADAD_BANDS[tier], shots: slow.shots, halvedInterval: round(halved, 3), dropPct: round((1 - halved / Math.max(1e-9, accuracy)) * 100, 1) });
  }
  check(
    'adad',
    'ADAD accuracy sits in each tier band (0.6 s reversals) and drops at least 25% when the reversal interval halves',
    { inBand: rows.every((row) => row.accuracy >= row.band[0] && row.accuracy <= row.band[1]), reversalPenalty: rows.every((row) => row.dropPct >= 25) },
    { tiers: rows }
  );
}

// ------------------------------------------------------------------ 4. cover and re-peek
/**
 * Duel spots on the San Francisco map where the bot stands in the open, the enemy 12 to 22 m
 * away can see it, and somewhere within 6 m of a straight run hides it from the enemy (head and
 * chest). Found once from the navigation graph's ground nodes; the check then asks whether the
 * bot uses that cover.
 */
let coverSpots = null;
async function findCoverSpots(count, twoExitCount) {
  if (coverSpots) return coverSpots;
  const city = await sanFranciscoCity();
  const { sim, bot } = await duel(9000, 'level_3', { city });
  const graph = bot.graph;
  const position = (node) => [graph.position[node * 3], graph.position[node * 3 + 1], graph.position[node * 3 + 2]];
  const standHeight = (x, z, y) => {
    const voxel = sim.field.raycast([x, y + 1.4, z], [0, -1, 0], 3);
    const ground = sim.groundHeightAt(x, z);
    const floor = voxel ? Math.max(voxel.point[1], ground) : ground;
    return Math.abs(floor - y) <= 1.1 ? floor : null;
  };
  // Reachable at a run, no hurdle: clear just above step height (centre and shoulders), hip and head.
  const runnable = (from, to) => {
    const run = [to[0] - from[0], to[2] - from[2]];
    const runLength = Math.hypot(run[0], run[1]) || 1;
    const shoulder = [(-run[1] / runLength) * 0.3, (run[0] / runLength) * 0.3];
    return [[0.55, 0], [0.55, 1], [0.55, -1], [1.05, 0], [1.6, 0]].every(([height, side]) =>
      lineClear(sim, [from[0] + shoulder[0] * side, from[1] + height, from[2] + shoulder[1] * side], [to[0] + shoulder[0] * side, to[1] + height, to[2] + shoulder[1] * side])
    );
  };
  const seen = (enemyEye, point) => lineClear(sim, enemyEye, [point[0], point[1] + 1.1, point[2]]) && lineClear(sim, enemyEye, [point[0], point[1] + 1.6, point[2]]);
  /** Exposed spots on both sides of the cover (across the enemy's line), each a short run away. */
  const twoExits = (cover, enemy, enemyEye) => {
    const axis = [cover[0] - enemy[0], cover[2] - enemy[2]];
    const lateral = [-axis[1], axis[0]];
    const sides = new Set();
    for (let ring = 1.5; ring <= 4; ring += 1.25) {
      for (let step = 0; step < 16; step++) {
        const angle = (step / 16) * Math.PI * 2;
        const x = cover[0] + Math.cos(angle) * ring,
          z = cover[2] + Math.sin(angle) * ring;
        const y = standHeight(x, z, cover[1]);
        if (y === null || !seen(enemyEye, [x, y, z]) || !runnable(cover, [x, y, z])) continue;
        sides.add(Math.sign((x - cover[0]) * lateral[0] + (z - cover[2]) * lateral[1]));
      }
    }
    return sides.has(1) && sides.has(-1);
  };
  const spots = [];
  const peekSpots = [];
  for (let node = 0; node < graph.count && (spots.length < count || peekSpots.length < twoExitCount); node++) {
    if (graph.kind[node] !== 0) continue;
    const at = position(node);
    const eyeAt = [at[0], at[1] + 1.6, at[2]];
    for (let other = (node * 13) % graph.count, tries = 0; tries < graph.count; other = (other + 1) % graph.count, tries++) {
      if (graph.kind[other] !== 0) continue;
      const enemy = position(other);
      const range = horizontal(at, enemy);
      if (range < 12 || range > 22 || Math.abs(enemy[1] - at[1]) > 3) continue;
      const enemyEye = [enemy[0], enemy[1] + 1.6, enemy[2]];
      if (!lineClear(sim, enemyEye, eyeAt) || !lineClear(sim, enemyEye, [at[0], at[1] + 1.1, at[2]])) continue;
      let cover = null;
      for (let ring = 2; ring <= 6 && !cover; ring += 1) {
        for (let step = 0; step < 16 && !cover; step++) {
          const angle = (step / 16) * Math.PI * 2;
          const x = at[0] + Math.cos(angle) * ring,
            z = at[2] + Math.sin(angle) * ring;
          const y = standHeight(x, z, at[1]);
          if (y === null) continue;
          // A pocket at least a body wide: hidden at the centre and 0.35 m either side.
          const across = [-(z - enemy[2]), x - enemy[0]];
          const norm = Math.hypot(across[0], across[1]) || 1;
          const pocket = [-0.35, 0, 0.35].every((offset) => {
            const px = x + (across[0] / norm) * offset,
              pz = z + (across[1] / norm) * offset;
            return !lineClear(sim, enemyEye, [px, y + 1.1, pz]) && !lineClear(sim, enemyEye, [px, y + 1.7, pz]);
          });
          if (!pocket || !runnable(at, [x, y, z])) continue;
          cover = [x, y, z];
        }
      }
      if (cover) {
        const spot = { bot: at, enemy, cover };
        if (spots.length < count) spots.push(spot);
        if (peekSpots.length < twoExitCount && twoExits(cover, enemy, enemyEye)) peekSpots.push(spot);
        break;
      }
    }
  }
  retire(sim);
  coverSpots = { spots, peekSpots };
  return coverSpots;
}

/**
 * The bot trades shots in the open; its shield is broken (hp 60). Cover counts once the enemy can
 * see neither its head nor chest. At Level 3 and 4, once its shield is back, it must re-peek from
 * the other side of the cover from where it went in.
 */
async function coverTrial(seed, tier, spot) {
  const city = await sanFranciscoCity();
  const { sim, bot } = await duel(seed, tier, { city });
  const enemyAt = spot.enemy;
  sim.placePlayer(RIVAL, spot.bot, yawToward(spot.bot, enemyAt));
  sim.placePlayer(PLAYER, enemyAt, yawToward(enemyAt, spot.bot));
  // Mid-fight: the bot is already looking at the enemy.
  bot.aim.setView(yawToward(spot.bot, enemyAt), 0);
  const enemyEye = () => eyeOf(sim, PLAYER);
  const hold = () => {
    shield(sim, PLAYER);
    sim.placePlayer(PLAYER, enemyAt, yawToward(enemyAt, sim.players[RIVAL].mover.position));
  };
  // Let it see the enemy and engage.
  for (let tick = 0; tick < 45; tick++) {
    hold();
    sim.step([input()]);
    sim.drainEvents();
  }
  const player = sim.players[RIVAL];
  const sawEnemy = !!bot.perception.memories[PLAYER]?.visible;
  sim.damagePlayer(RIVAL, player.shield + (player.hp - 60), PLAYER, 'ELIMINATION', enemyEye());
  const breakTick = sim.tick;
  // The side it came in from is where it stood exposed when the shield broke.
  const exposedAt = [...player.mover.position];
  let coveredTick = -1,
    entry = null,
    coverAt = null,
    peekAt = null,
    shieldRestored = false;
  for (let tick = 0; tick < 10 * 60; tick++) {
    hold();
    sim.step([input()]);
    sim.drainEvents();
    if (!player.alive) break;
    const hidden = !lineClear(sim, enemyEye(), chestOf(sim, RIVAL)) && !lineClear(sim, enemyEye(), eyeOf(sim, RIVAL));
    if (coveredTick < 0) {
      if (!hidden) continue;
      coveredTick = sim.tick;
      entry = [...player.mover.position];
      if (tier === 'level_2') break;
    }
    if (!coverAt && hidden && Math.hypot(player.mover.velocity[0], player.mover.velocity[2]) < 0.5) coverAt = [...player.mover.position];
    // Fast-forward the shield regen once it has settled in cover.
    if (coverAt && !shieldRestored) {
      player.shield = player.maxShield;
      shieldRestored = true;
    }
    if (shieldRestored && !hidden) {
      peekAt = [...player.mover.position];
      break;
    }
  }
  // Which side of the cover did it come out on, relative to the side it went in?
  let otherSide = false;
  if (entry && coverAt && peekAt) {
    const axis = [coverAt[0] - enemyAt[0], coverAt[2] - enemyAt[2]];
    const lateral = [-axis[1], axis[0]];
    const sideOf = (point) => Math.sign((point[0] - coverAt[0]) * lateral[0] + (point[2] - coverAt[2]) * lateral[1]);
    const entrySide = sideOf(exposedAt) || 1;
    otherSide = sideOf(peekAt) === -entrySide && horizontal(peekAt, exposedAt) > 1.5;
  }
  const result = { seed, tier, sawEnemy, retreatSec: coveredTick >= 0 ? (coveredTick - breakTick) / 60 : Infinity, rePeeked: !!peekAt, otherSide, rePeekCommits: bot.stats.rePeeks };
  retire(sim);
  return result;
}

async function checkCover() {
  const { spots, peekSpots } = await findCoverSpots(50, 20);
  const retreat = [];
  for (let index = 0; index < spots.length; index++) retreat.push(await coverTrial(500 + index, BOT_TIER_IDS[1 + (index % 3)], spots[index]));
  const retreated = retreat.filter((row) => row.retreatSec <= 2.5).length;
  const high = [];
  // Other-exit re-peeks only make sense where the cover has an exit on each side.
  for (let index = 0; index < peekSpots.length; index++) high.push(await coverTrial(1500 + index, index % 2 ? 'level_4' : 'level_3', peekSpots[index]));
  const otherExit = high.filter((row) => row.otherSide).length;
  const rePeeks = high.filter((row) => row.rePeeked).length;
  check(
    'cover',
    'shield break: cover within 2.5 s in at least 80% of 50 seeds; Level 3-4 re-peek from the other exit in at least half',
    { spots: spots.length === 50 && peekSpots.length >= 10, retreat: retreated >= 0.8 * spots.length, otherExit: otherExit >= high.length / 2 },
    {
      spots: spots.length,
      retreatedWithin2_5s: retreated,
      medianRetreatSec: round(retreat.map((row) => row.retreatSec).sort((a, b) => a - b)[Math.floor(retreat.length / 2)], 2),
      highTierTrials: high.length,
      rePeeked: rePeeks,
      otherExit,
      misses: retreat.filter((row) => row.retreatSec > 2.5).map((row) => `${row.seed}/${row.tier}:${row.sawEnemy ? 'saw' : 'blind'}:${round(row.retreatSec, 1)}`).slice(0, 12),
    }
  );
}

// ------------------------------------------------------------------ 5. soak, variety, CPU, determinism
function tripleRepeats(history) {
  let count = 0;
  for (let index = 2; index < history.length; index++) {
    const a = history[index],
      b = history[index - 1],
      c = history[index - 2];
    if (!a.forced && !b.forced && !c.forced && a.action === b.action && a.action === c.action && a.variant === b.variant && a.variant === c.variant) count++;
  }
  return count;
}

/** Append the entries of a bounded log that are newer than the last one already copied. */
function collect(log, into) {
  if (log.length === 0 || log.at(-1) === into.at(-1)) return;
  const last = into.at(-1);
  const start = last ? log.lastIndexOf(last) + 1 : 0;
  for (let index = start; index < log.length; index++) into.push(log[index]);
}

async function soak(seed, tiers, minutes, city, { hashEvery = 0 } = {}) {
  const { sim, bots } = await botMatch(seed, tiers, city);
  const timing = bots.map(() => 0);
  bots.forEach((bot, index) => {
    const think = bot.think.bind(bot);
    bot.think = () => {
      const started = performance.now();
      const result = think();
      timing[index] += performance.now() - started;
      return result;
    };
  });
  const windows = bots.map(() => ({ path: 0, ticks: 0, stuck: [], previous: null }));
  const histories = bots.map(() => []);
  const moves = bots.map(() => []);
  const hashes = [];
  const events = { ko: 0, explosion: 0, weapon_fired: 0, bot_bark: 0 };
  const grapples = bots.map(() => 0);
  const ticks = Math.round(minutes * 3600);
  for (let tick = 0; tick < ticks; tick++) {
    sim.step([]);
    for (const event of sim.drainEvents()) {
      if (event.kind in events) events[event.kind]++;
      if (event.kind === 'movement' && event.action === 'grapple_latch' && event.player < grapples.length) grapples[event.player]++;
    }
    bots.forEach((bot, index) => {
      // Both histories are bounded ring logs; copy new entries every tick.
      collect(bot.tactics.history, histories[index]);
      collect(bot.moves.history, moves[index]);
      const window = windows[index];
      const position = sim.players[index].mover.position;
      if (window.previous) window.path += distance3(position, window.previous);
      window.previous = [...position];
      if (bot.wantsToMove && sim.players[index].alive && sim.match.phase === 'live') {
        if (++window.ticks >= 180) {
          if (window.path < 1) window.stuck.push({ tick: sim.tick, at: position.map((value) => round(value, 1)), action: bot.tactics.action });
          window.ticks = 0;
          window.path = 0;
        }
      } else {
        window.ticks = 0;
        window.path = 0;
      }
    });
    if (hashEvery && sim.tick % hashEvery === 0) hashes.push(sim.stateHash());
  }
  hashes.push(sim.stateHash());
  const outcome = {
    ticks,
    events,
    hashes,
    bots: bots.map((bot, index) => ({
      tier: bot.tier.id,
      thinkMsPerTick: timing[index] / ticks,
      stuck: windows[index].stuck,
      decisions: histories[index],
      moves: moves[index],
      grapples: grapples[index],
      stats: { ...bot.stats },
    })),
  };
  retire(sim);
  return outcome;
}

function moveTriples(moves) {
  let count = 0;
  const same = (a, b) => a.kind === b.kind && a.bucket === b.bucket;
  for (let index = 2; index < moves.length; index++) if (same(moves[index], moves[index - 1]) && same(moves[index], moves[index - 2])) count++;
  return count;
}

function actionMix(decisions) {
  const mix = {};
  for (const decision of decisions) mix[decision.action] = (mix[decision.action] ?? 0) + 1;
  return mix;
}

let soakOutcome = null;
async function checkSoak() {
  const city = await sanFranciscoCity();
  soakOutcome = await soak(4242, ['level_3', 'level_4'], SOAK_MINUTES, city);
  const perFive = (stuck) => stuck.length / (SOAK_MINUTES / 5);
  check(
    'soak',
    `${SOAK_MINUTES}-minute Level 3 vs Level 4 soak on the San Francisco (Bell) map: under 1 stuck event per 5 minutes per bot; both fight and take grapple routes`,
    // Grapples come from the route graph (high ground, slingshots), never at random surfaces (B8).
    { stuck: soakOutcome.bots.every((bot) => perFive(bot.stuck) < 1), fights: soakOutcome.events.ko > 0, grapples: soakOutcome.bots.every((bot) => bot.grapples > 0) },
    {
      events: soakOutcome.events,
      bots: soakOutcome.bots.map((bot) => ({ tier: bot.tier, stuckEvents: bot.stuck.length, stuckPer5Min: round(perFive(bot.stuck), 2), firstStuck: bot.stuck.slice(0, 3), decisions: bot.decisions.length, grapples: bot.grapples, stats: bot.stats, mix: actionMix(bot.decisions) })),
    }
  );
  check(
    'variety',
    'never three identical unforced macro plays or combat moves in a row; Level 4 uses a varied repertoire',
    {
      macro: soakOutcome.bots.every((bot) => tripleRepeats(bot.decisions) === 0),
      moves: soakOutcome.bots.every((bot) => moveTriples(bot.moves) === 0),
      repertoire: Object.keys(actionMix(soakOutcome.bots[1].decisions)).length >= 5,
    },
    { bots: soakOutcome.bots.map((bot) => ({ tier: bot.tier, macroTriples: tripleRepeats(bot.decisions), moveTriples: moveTriples(bot.moves), distinctPlays: Object.keys(actionMix(bot.decisions)).length, combatMoves: bot.moves.length })) }
  );
  check('think_cpu', 'average think() at most 0.15 ms per bot per tick', { budget: soakOutcome.bots.every((bot) => bot.thinkMsPerTick <= 0.15) }, { bots: soakOutcome.bots.map((bot) => ({ tier: bot.tier, thinkMsPerTick: round(bot.thinkMsPerTick, 4) })) });
}

async function checkDeterminism() {
  const rows = [];
  for (const [seed, tiers] of [
    [7001, ['level_1', 'level_4']],
    [7002, ['level_2', 'level_3']],
    [7003, ['level_4', 'level_4']],
  ]) {
    const a = await soak(seed, tiers, 1.5, undefined, { hashEvery: 120 });
    const b = await soak(seed, tiers, 1.5, undefined, { hashEvery: 120 });
    const equal = a.hashes.length === b.hashes.length && a.hashes.every((hash, index) => hash === b.hashes[index]);
    rows.push({ seed, tiers: tiers.join('/'), samples: a.hashes.length, equal, finalHash: a.hashes.at(-1) });
  }
  check('determinism', 'seeded bot-vs-bot runs replay with 100% state-hash equality', { identical: rows.every((row) => row.equal) }, { runs: rows });
}

// ------------------------------------------------------------------ 6. breach shortcuts and Level 4 plays
/**
 * Level 4 knows which wall to blow: the bot starts on one side of a building with the enemy last
 * heard on the other. The walking route is long; a breach edge saves at least 25%. It must blow
 * the wall and walk through. Level 1 and 2 never blow shortcuts.
 */
async function breachTrial(tier, seed) {
  const { sim, bot } = await duel(seed, tier);
  const graph = bot.graph;
  const navigator = bot.navigator;
  const position = (node) => [graph.position[node * 3], graph.position[node * 3 + 1], graph.position[node * 3 + 2]];
  // A street node and a spot out of its sight past a building's wall: the walk goes the long way
  // round (or there is no door at all), a blown wall goes straight through.
  let best = null;
  for (let a = 0; a < graph.count && !best; a += 3) {
    if (graph.kind[a] !== 0) continue;
    const from = position(a);
    for (let b = 0; b < graph.count && !best; b++) {
      if (graph.kind[b] === 2 || b === a) continue;
      const to = position(b);
      const gap = horizontal(from, to);
      if (gap < 12 || gap > 40 || Math.abs(from[1] - to[1]) > 1.5) continue;
      if (lineClear(sim, [from[0], from[1] + 1.6, from[2]], [to[0], to[1] + 1.6, to[2]])) continue;
      const walking = navigator.searchNow(a, b, { allowBreach: false, allowGrapple: false }, sim.tick) ? navigator.pathCost : Infinity;
      const route = navigator.searchNow(a, b, { allowBreach: true, allowGrapple: false }, sim.tick);
      if (!route || !route.some((edge) => graph.edgeKind[edge] === 3)) continue;
      const breaching = navigator.pathCost;
      if (walking > breaching * 1.6 && walking - breaching > 15) best = { from: a, goal: b, walking, breaching };
    }
  }
  navigator.clearPath();
  if (!best) {
    retire(sim);
    return { tier, seed, found: false };
  }
  const start = position(best.from);
  const goal = position(best.goal);
  sim.placePlayer(RIVAL, start, yawToward(start, goal));
  // The enemy fires one shot from beyond the wall (heard, not seen), then slips away out of sight:
  // the bot goes to where it heard it, the short way.
  sim.placePlayer(PLAYER, goal, 0);
  sim.step([input({ fire: true, pitch: 1.2 })]);
  sim.drainEvents();
  const away = onStreet(-16, 48);
  let blasts = 0;
  const before = { ...bot.stats };
  for (let tick = 0; tick < 25 * 60 && bot.stats.breachTraversals === before.breachTraversals; tick++) {
    shield(sim, PLAYER);
    sim.placePlayer(PLAYER, away, 0);
    sim.step([input()]);
    for (const event of sim.drainEvents()) if (event.kind === 'explosion' && event.owner === RIVAL) blasts++;
  }
  const result = {
    tier,
    seed,
    found: true,
    walkCost: Number.isFinite(best.walking) ? round(best.walking, 1) : 'no route',
    breachCost: round(best.breaching, 1),
    blasts,
    breachShots: bot.stats.breachShots - before.breachShots,
    opened: bot.stats.breachesOpened > before.breachesOpened,
    traversed: bot.stats.breachTraversals > before.breachTraversals,
    plays: actionMix(bot.tactics.history),
  };
  retire(sim);
  return result;
}

async function checkBreach() {
  const l4 = [await breachTrial('level_4', 41), await breachTrial('level_4', 42)];
  const l2 = [await breachTrial('level_2', 41)];
  check(
    'breach',
    'Level 4 blows a thin wall to take a shortcut and walks through it; Level 2 does not blow shortcuts',
    { found: l4.every((row) => row.found), l4Breaches: l4.some((row) => row.opened && row.traversed), l2Never: l2.every((row) => !row.found || row.breachShots === 0) },
    { level4: l4, level2: l2, soakLevel4: soakOutcome ? soakOutcome.bots[1].stats : null }
  );
}

// ------------------------------------------------------------------ 7. policy seam and labels
function checkPolicyAndLabels() {
  // A tiny deterministic weight file: 4 hidden units.
  const hidden = 4;
  const outputs = MACRO_ACTIONS.length;
  const floats = OBSERVATION_SIZE * hidden + hidden + hidden * outputs + outputs;
  const buffer = new ArrayBuffer(20 + floats * 4);
  const view = new DataView(buffer);
  view.setUint32(0, 0x31504252, true);
  view.setUint32(4, OBSERVATION_SIZE, true);
  view.setUint32(8, hidden, true);
  view.setUint32(12, outputs, true);
  view.setFloat32(16, 0.5, true);
  for (let index = 0; index < floats; index++) view.setFloat32(20 + index * 4, Math.sin(index * 1.7) * 0.3, true);
  const weights = parseMacroPolicyWeights(buffer);
  const observation = new Float32Array(OBSERVATION_SIZE).map((_, index) => Math.cos(index));
  const candidates = [
    { action: 'engage', variant: 0, score: 0.7, forced: false, reason: 'test' },
    { action: 'take_cover', variant: 3, score: 0.95, forced: true, reason: 'test' },
    { action: 'flank', variant: 12, score: 0.6, forced: false, reason: 'test' },
  ];
  const plain = evaluateMacroPolicy(observation, candidates, null);
  const a = evaluateMacroPolicy(observation, candidates, weights);
  const b = evaluateMacroPolicy(observation, candidates, weights);
  const labels = BOT_TIER_IDS.map((tier) => botSeatLabel(tier));
  check(
    'policy_labels',
    'policy seam: heuristic pass-through without weights, deterministic MLP blend with them, forced plays keep their score; seat labels read LEVEL N · BOT',
    {
      passThrough: candidates.every((candidate, index) => Math.abs(plain[index] - candidate.score) < 1e-6),
      deterministic: a.every((value, index) => value === b[index]),
      blended: Math.abs(a[0] - candidates[0].score) > 1e-6,
      forcedKept: Math.abs(a[1] - candidates[1].score) < 1e-6,
      labels: labels.join('|') === 'LEVEL 1 · BOT|LEVEL 2 · BOT|LEVEL 3 · BOT|LEVEL 4 · BOT',
      fairTiers: BOT_TIER_IDS.every((tier) => BOT_TIERS[tier].reactionSec >= 0.2),
    },
    { observationSize: OBSERVATION_SIZE, blended: Array.from(a, (value) => round(value, 4)), labels, temperature: BOT_TIER_IDS.map((tier) => BOT_TIERS[tier].decisionTemperature), repeatPenalty: TACTICS_TUNING.repeatPenalty }
  );
}

// ------------------------------------------------------------------ main
const CHECKS = {
  policy_labels: checkPolicyAndLabels,
  fair_info: checkFairInformation,
  reaction: checkReaction,
  adad: checkAdad,
  cover: checkCover,
  soak: checkSoak,
  determinism: checkDeterminism,
  breach: checkBreach,
};
const only = args.only ? new Set(args.only.split(',')) : null;
const started = performance.now();
for (const [id, runCheck] of Object.entries(CHECKS)) {
  if (only && !only.has(id)) continue;
  try {
    await runCheck();
  } catch (error) {
    check(id, 'threw', { completed: false }, { error: String(error?.stack ?? error).split('\n').slice(0, 4).join(' | ') });
  }
}
check('integrity', 'zero NaN/Inf and underworld events across every run (tunneling reported)', { clean: totals.nan_or_inf_events === 0 && totals.camera_underworld_events === 0 }, totals);
const failed = results.filter((result) => !result.pass);
const report = {
  passed: results.length - failed.length,
  total: results.length,
  failed: failed.map((result) => result.id),
  seconds: round((performance.now() - started) / 1000, 1),
  results,
};
if (args.json) writeFileSync(args.json, JSON.stringify(report, null, 2));
console.log(`\n${report.passed}/${report.total} checks passed in ${report.seconds}s${failed.length ? ` (failed: ${report.failed.join(', ')})` : ''}`);
process.exit(failed.length ? 1 : 0);
