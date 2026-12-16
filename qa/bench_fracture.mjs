#!/usr/bin/env node
/**
 * Node benchmark for per-rocket fracture / collapse CPU cost.
 *
 *   node qa/bench_fracture.mjs [--rounds=3]
 *
 * Scenarios mirror the collapse proofs in qa/verify_v7_combat_sweep.mjs
 * (Shop 20 corner post 488, Painted Lady facade, Bell Hall pier 921),
 * the Bell Hall clock tower sever in qa/verify_v4_integrated_mvp.mjs,
 * and an open-street crater with no overhang. Times are wall-clock ms
 * spent inside the fracture carve call that handles each blast.
 */
import { createRequire, registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const require = createRequire(path.join(root, 'package.json'));

let transpile;
try {
  const esbuild = require('esbuild');
  transpile = (source, file) => esbuild.transformSync(source, { loader: 'ts', format: 'esm', sourcefile: file, target: 'es2022' }).code;
} catch {
  const ts = require('typescript');
  transpile = (source, file) =>
    ts.transpileModule(source, { fileName: file, compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, isolatedModules: true } }).outputText;
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith('.') && !specifier.endsWith('.ts') && !specifier.endsWith('.js') && context.parentURL) {
        const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
        for (const suffix of ['.ts', '/index.ts'])
          if (existsSync(base + suffix)) return { url: pathToFileURL(base + suffix).href, shortCircuit: true };
      }
      throw error;
    }
  },
  load(url, context, nextLoad) {
    if (url.startsWith('file:') && url.endsWith('.ts')) {
      const file = fileURLToPath(url);
      return { format: 'module', source: transpile(readFileSync(file, 'utf8'), file), shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const v4 = await import(pathToFileURL(path.join(here, '../src/sim/v4/index.ts')).href);
const { V4Simulation, streetElevationAt } = v4;
const cityStream = await import(pathToFileURL(path.join(here, '../src/voxel/city_stream.ts')).href);
const sfCity = await import(pathToFileURL(path.join(here, '../src/game/city/san_francisco_city.ts')).href);
const spawnBytes = gunzipSync(readFileSync(path.join(here, '../src/voxel/city_data/san_francisco_spawn.bin')));
const decodedCity = cityStream.decodeSpawn(new Uint8Array(spawnBytes));
const simulationCity = sfCity.createSanFranciscoCity(decodedCity.world, decodedCity.layout);

const args = Object.fromEntries(process.argv.slice(2).map((arg) => arg.replace(/^--/, '').split('=')));
const ROUNDS = Math.max(1, Number(args.rounds ?? 1));
const WARMUP = Math.max(0, Number(args.warmup ?? 2));

const stats = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const median = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
  return { median, max: sorted[sorted.length - 1], samples: sorted.length };
};
const round = (value, digits = 2) => Number(value.toFixed(digits));

async function freshSim() {
  const sim = await V4Simulation.create({ seed: 1946, mode: 'solo', autoBegin: true, botsEnabled: false, city: simulationCity });
  for (let guard = 0; guard < 600 && sim.match.phase !== 'live'; guard++) sim.step([]);
  if (sim.match.phase !== 'live') throw new Error(`never reached live (phase ${sim.match.phase})`);
  sim.drainEvents();
  sim.placePlayer(0, [-9.6, streetElevationAt(-9.6, 60), 60], 0);
  return sim;
}

/** Wrap fracture.carveSphere to record exact ms spent inside each blast. */
function instrument(sim) {
  const fracture = sim.fracture;
  const times = [];
  const original = fracture.carveSphere.bind(fracture);
  fracture.carveSphere = (...callArgs) => {
    const begin = performance.now();
    const result = original(...callArgs);
    times.push(performance.now() - begin);
    return result;
  };
  return times;
}

/** Fire a rocket from eye height at `stand` toward `target`, step until it blasts. */
async function timeRocket(stand, target) {
  const sim = await freshSim();
  const times = instrument(sim);
  const dir = [target[0] - stand[0], target[1] - (streetElevationAt(stand[0], stand[2]) + 1.6), target[2] - stand[2]];
  const length = Math.hypot(dir[0], dir[1], dir[2]);
  const velocity = dir.map((v) => (v / length) * 40);
  const from = [stand[0], streetElevationAt(stand[0], stand[2]) + 1.6, stand[2]];
  sim.combat.launchProjectile('rocket', 0, from, velocity);
  let guard = 0;
  while (times.length === 0 && guard++ < 180) sim.step();
  if (times.length === 0) throw new Error(`rocket from ${stand} to ${target} never blasted`);
  // Let the collapse cascade for 0.5 s so support seeds and pending drops settle normally.
  for (let i = 0; i < 30; i++) sim.step();
  return times[0];
}

/** Direct carveSphere op as used by the clock-tower and Pier 8 pile proofs. */
async function timeSever(points) {
  const sim = await freshSim();
  const times = instrument(sim);
  for (const [x, y, z] of points)
    sim.fracture.carveSphere({ kind: 'sphere', center: [x - 96, y, z - 105.6], radiusM: 1.35, strength: 12, seed: 24 }, 'rocket', 0);
  return times;
}

/** Open street crater: a rocket into the roadway away from any overhang. */
async function timeOpenStreet() {
  const sim = await freshSim();
  // Open street in the middle of the Exchange roadway (survey point 78, 63 -> sim 78-96, 63-105.6).
  const x = 78 - 96;
  const z = 63 - 105.6;
  const from = [x, streetElevationAt(x, z) + 2.2, z];
  const times = instrument(sim);
  sim.combat.launchProjectile('rocket', 0, from, [0, -40, 0]);
  let guard = 0;
  while (times.length === 0 && guard++ < 120) sim.step();
  if (times.length === 0) throw new Error('open street rocket never blasted');
  for (let i = 0; i < 15; i++) sim.step();
  return times[0];
}

const scenarios = [
  ['shop20_post_488', async () => [await timeRocket([0.7, 0, -55.3], [-2.0, 6.8, -55.3]), await timeRocket([0.7, 0, -55.3], [-2.0, 6.8, -55.3])]],
  ['painted_lady_facade', async () => [
    await timeRocket([-86.9, 0, -62.5], [-86.9, 15.82, -64.6]),
    await timeRocket([-86.9, 0, -62.5], [-86.9, 15.82, -64.6]),
    await timeRocket([-86.9, 0, -62.5], [-86.9, 15.82, -64.6]),
  ]],
  ['bell_hall_pier_921', async () => [await timeRocket([-2, 0, -22.6], [-4.6, 7.34, -22.6]), await timeRocket([-2, 0, -22.6], [-4.6, 7.34, -22.6])]],
  ['bell_hall_clock_tower', async () => await timeSever([[101, 7, 83], [101, 7, 93]])],
  ['pier8_pile_sever', async () => await timeSever([[170, 0, 82], [170, 0, 88]])],
  ['open_street_crater', async () => [await timeOpenStreet()]],
];

const allBlasts = [];
// Untimed pass: V8 compiles the carve/support/architecture paths on their first call, which would
// otherwise land inside whichever scenario happens to run first.
for (let warm = 0; warm < WARMUP; warm++) for (const [name, run] of scenarios) {
  if (args.verbose) console.error(`warmup ${name}`);
  await run();
}
console.log(`Fracture benchmark — ${ROUNDS} round(s), times are ms inside carveSphere per blast`);
for (const [name, run] of scenarios) {
  if (args.verbose) console.error(`starting ${name}`);
  const samples = [];
  for (let round = 0; round < ROUNDS; round++) samples.push(...(await run()));
  if (args.verbose) console.error(`finished ${name}`);
  const summary = stats(samples);
  allBlasts.push(...samples);
  console.log(
    `${name.padEnd(26)} per-blast: ${samples.map((v) => round(v).toFixed(2)).join(', ')}  | median ${round(summary.median)} ms  max ${round(summary.max)} ms`
  );
}
const total = stats(allBlasts);
console.log(`ALL BLASTS                 | median ${round(total.median)} ms  max ${round(total.max)} ms  (${total.samples} samples)`);
