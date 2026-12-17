// Run with node qa/verify_playtest_city.mjs after rebuilding the city stream.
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
    ts.transpileModule(source, {
      fileName: file,
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, isolatedModules: true },
    }).outputText;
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
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    if (url.startsWith('file:') && url.endsWith('.ts')) {
      const file = fileURLToPath(url);
      return {
        format: 'module',
        source: transpile(readFileSync(file, 'utf8'), file),
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});

const v4 = await import(pathToFileURL(path.join(here, '../src/sim/v4/index.ts')).href);
const { V4Simulation } = v4;
const cityStream = await import(pathToFileURL(path.join(here, '../src/voxel/city_stream.ts')).href);
const sfCity = await import(pathToFileURL(path.join(here, '../src/game/city/san_francisco_city.ts')).href);
const spawnBytes = gunzipSync(readFileSync(path.join(here, '../src/voxel/city_data/san_francisco_spawn.bin')));
const decodedCity = cityStream.decodeSpawn(new Uint8Array(spawnBytes));
const simulationCity = sfCity.createSanFranciscoCity(decodedCity.world, decodedCity.layout);
const { point, parcels, street, shoreline, WIDTH, DEPTH, ORIGIN_X, ORIGIN_Z } = await import('../src/voxel/city_survey.ts');
const { entries } = await import('../src/voxel/city_blocks.ts');
const { stepApexMovement } = await import('../src/sim/v4/apex_movement.ts');
const { NEUTRAL_INPUT } = v4;
function check(name, pass, evidence) {
  console.log(pass ? 'PASS' : 'FAIL', name, JSON.stringify(evidence));
  if (!pass) process.exitCode = 1;
}
async function create() {
  const sim = await V4Simulation.create({ mode: 'solo', seed: 1946, city: simulationCity, autoBegin: true, botsEnabled: false });
  while (sim.match.phase !== 'live' && sim.tick < 600) sim.step();
  if (sim.match.phase !== 'live') throw Error('Solo did not start');
  return sim;
}
const sim = await create();
const player = sim.players[0];
// Isolate static traversal from moving vehicles, but use the live controller, field and KO rules.
const position = () => {
  const [x, y, z] = player.mover.position;
  return [x - ORIGIN_X, y, z - ORIGIN_Z];
};
function walk(dx, dz, action = {}) {
  stepApexMovement(
    player.mover,
    {
      moveForward: Number(!!(dx || dz)),
      moveRight: 0,
      yaw: Math.atan2(-dx, -dz),
      pitch: 0,
      jumpHeld: false,
      jumpPressed: false,
      crouchHeld: false,
      crouchPressed: false,
      sprintHeld: false,
      grappleHeld: false,
      grapplePressed: false,
      ...action,
    },
    sim.movementEnvironment,
    1 / 60,
  );
}
function start([x, y, z]) {
  sim.placePlayer(0, point(x, y + 0.12, z), 0);
  player.pendingKo = null;
  for (let tick = 0; tick < 18; tick++) walk(0, 0);
}
let visible = 0,
  blockedPads = 0,
  rays = 0;
for (let index = 0; index < 4; index++) {
  const [west, east] = sfCity.openingPads(index);
  for (const pad of [...west, ...east]) if (!sim.match.encounters.hasClearance(pad.position)) blockedPads++;
  function eyes(pads, height) {
    return pads.flatMap(({ position: [x, y, z] }) =>
      [-0.3, 0, 0.3].flatMap((dx) => [-0.3, 0, 0.3].map((dz) => [x + dx, y + height + 0.02, z + dz])),
    );
  }
  for (const height of [1.05, 1.62])
    for (const from of eyes(west, height))
      for (const to of eyes(east, height)) {
        rays++;
        if (!sim.match.encounters.blocked(from, to)) visible++;
      }
}
check('05 opening cover', rays === 2592 && !visible && !blockedPads, { rays, visible, blockedPads });
const holes = [];
for (const lot of parcels.filter((lot) => ['loft', 'fish', 'sail'].includes(lot.purpose))) {
  for (let x = lot.x + 0.9; x < lot.x + 4.2; x += 0.2)
    for (let z = lot.z + 1.9; z < lot.z + 7.6; z += 0.2) {
      if (![2.5, 2.7, 2.9].some((height) => sim.field.isSolidAt(...point(x, lot.roof + height, z)))) holes.push([lot.id, x, z]);
    }
}
check('V7 stair house roofs', holes.length === 0, holes.length);
const groups = new Map();
function route(group, name, points) {
  if (!groups.has(group)) groups.set(group, { runs: 0, failures: [] });
  const result = groups.get(group);
  for (const reverse of [false, true]) {
    result.runs++;
    const [from, ...waypoints] = reverse ? points.slice().reverse() : points;
    start(from);
    for (const [x, y, z] of waypoints) {
      let reached = false;
      for (let tick = 0; tick < 180; tick++) {
        const [a, b, c] = position();
        if (Math.hypot(x - a, z - c) < 0.13 && (y == null || Math.abs(b - y) < 0.46)) {
          reached = true;
          break;
        }
        // Steer against momentum before a right-angle landing turn.
        const [vx, , vz] = player.mover.velocity;
        walk(x - a - vx * 0.09, z - c - vz * 0.09);
      }
      if (!reached) {
        result.failures.push([name, reverse ? 'back' : 'out', position().map((v) => +v.toFixed(2)), [x, y, z]]);
        break;
      }
    }
  }
}
function stairs(name, x, y, z, reverse = false) {
  const start = reverse ? z + 5.8 : z,
    sign = reverse ? -1 : 1;
  route('stairs', name, [
    [x + 0.8, y, start - sign * 0.55],
    [x + 0.8, y + 2, start + sign * 4.8],
    [x + 2.6, y + 2, start + sign * 4.8],
    [x + 2.6, y + 4, start - sign * 0.55],
  ]);
}
for (const lot of parcels) {
  const { id, x, z, base, floors, purpose, east, south } = lot;
  const fine = ['bakery', 'gallery', 'shop'].includes(purpose);
  const block = fine || ['fish', 'sail', 'loft'].includes(purpose);
  if (block)
    for (const { side, at } of entries(lot, fine)) {
      const parallel = side === 'east' || side === 'west',
        sign = ['west', 'north'].includes(side) ? -1 : 1;
      const edge = side === 'west' ? x : side === 'east' ? east : side === 'north' ? z : south;
      const location = (distance, along = at, height) => {
        const a = parallel ? edge + sign * distance : along,
          c = parallel ? along : edge + sign * distance;
        return [a, height ?? street(a), c];
      };
      const steps = Math.round(5 * (base - street(edge)));
      const approach =
        !fine && parallel && steps > 0
          ? [location(0.4, at + (at - 1.2 - 0.4 * (steps - 1) >= z + 0.4 ? -1 : 1) * (1.4 + 0.4 * steps)), location(0.4, at, base)]
          : [location(Math.max(2.1, 0.5 + 0.4 * Math.round(5 * (base - street(parallel ? edge : at)))))];
      route(fine ? '04 doors' : 'industrial doors', id + side, [...approach, location(-1, at, base)]);
    }
  if (purpose === 'victorian') {
    const door = x + (id % 4 === 1 ? 1.4 : 6.2);
    route('porches', id, [
      [door, street(door), south + 1.4],
      [door, base, south - 1],
    ]);
  }
  if (purpose === 'shop')
    for (let level = 2; level < floors; level++)
      route('fire escapes', id, [
        [east + 1, base + 4 * (level - 1), z + 7.4],
        [east + 1, base + 4 * level, z + 2.6],
      ]);
  for (let floor = 0; floor < floors; floor++) {
    if (block && south - z >= 10) stairs([id, floor], x + 0.8, base + 4 * floor, z + 1.8);
    if (purpose === 'victorian') stairs([id, floor], x + 0.6, base + 4 * floor, z + 3.6, true);
    if (purpose === 'studio') stairs([id, floor], 109.6, base + 4 * floor, 136);
  }
}
for (const flight of [
  [81.2, 5.2, 25.8],
  [107.2, 5.2, 38.4, true],
  [86.8, 1.2, 130],
  [102, 1.2, 142, true],
  [94, 1.2, 94],
  [41, 7.2, 145],
  [53.6, 11.2, 145.8, true],
  [84, 5.2, 79],
  [104, 5.2, 79],
  [84, 9.2, 91.4, true],
  [104, 9.2, 91.4, true],
])
  stairs(flight, ...flight);
for (const x of [126, 144])
  route('stairs', 'cannery' + x, [
    [x, 4.8, 74.9],
    [x, 8.8, 81.3],
  ]);
route('stairs', 'crane', [
  [177.8, 2.8, 92.5],
  [177.8, 4.8, 87.4],
  [176, 4.8, 87.4],
  [176, 6.8, 92.5],
  [177.8, 6.8, 92.5],
  [177.8, 8.8, 87.4],
  [176, 8.8, 87.4],
  [176, 10.8, 91.9],
]);
route(
  '05 spiral',
  'studio',
  Array.from({ length: 41 }, (_, i) => {
    const angle = Math.PI + 0.08 + (i * (2 * Math.PI - 0.16)) / 40;
    return [96 + 3.6 * Math.cos(angle), 5.4 + 0.2 * Math.min(i, 39), 139 + 3.6 * Math.sin(angle)];
  }),
);
for (const [group, result] of groups) check(group, !result.failures.length, result);
const losses = [],
  misses = [];
const { PIER_DECKS } = await import('../src/voxel/fine_bell_waterfront.ts');
let dry = 0,
  wet = 0;
function edge(x, z, dx, dz, bay) {
  start([x, street(x), z]);
  for (let tick = 0; tick < 180 && !player.pendingKo; tick++) {
    walk(dx, dz);
    sim.physicsKoChecks();
  }
  if (bay) {
    wet++;
    // Guardrails may stop a walk. Verify open water immediately beyond the barrier too.
    if (!player.pendingKo && position()[0] <= x + 2.5 && position()[1] >= 2) {
      start([x + 3, 2.8, z]);
      for (let tick = 0; tick < 90 && !player.pendingKo; tick++) {
        walk(dx, dz);
        sim.physicsKoChecks();
      }
    }
    if (player.pendingKo?.cause !== 'BAY_DUNK') misses.push([x, z, position()]);
  } else {
    dry++;
    if (player.pendingKo || position()[1] < street(x) - 1) losses.push([x, z]);
  }
}
for (let x = 0.5; x < WIDTH; x += 2) {
  edge(x, 2, 0, -1, false);
  if (x < shoreline(DEPTH)) edge(x, DEPTH - 2, 0, 1, false);
}
for (let z = 0.5; z < DEPTH; z += 2) {
  edge(2, z, -1, 0, false);
  const shore = Math.max(shoreline(z), ...PIER_DECKS.filter(([, north, , south]) => z >= north && z < south).map((p) => p[2]));
  edge(shore - 2, z, 1, 0, z >= 60);
}
check('02 dry', !losses.length, { dry, losses: losses.length, examples: losses.slice(0, 5) });
check('02 waterfront', !misses.length, { wet, misses });
// Start in motion to test slides and airborne exits that can clear a low curb.
const bypasses = [];
for (const [x, z, dx, dz] of [
  [120, 2, 0, -1],
  [72, 177, 0, 1],
  [2, 75, -1, 0],
  [190, 36, 1, 0],
]) {
  for (const action of ['slide', 'grapple', 'knockback']) {
    start([x, street(x), z]);
    const mover = player.mover;
    mover.velocity = [dx * 12, 0, dz * 12];
    if (action === 'knockback') {
      const { applyKnockback } = await import('../src/sim/v4/apex_movement.ts');
      applyKnockback(mover, [dx * 20, 12, dz * 20]);
    }
    if (action === 'grapple') {
      mover.position[1] += 2;
      mover.grounded = false;
    }
    for (let tick = 0; tick < 100 && !player.pendingKo; tick++) {
      walk(dx, dz, {
        crouchHeld: action === 'slide',
        crouchPressed: action === 'slide' && !tick,
        grappleHeld: action === 'grapple',
        grapplePressed: action === 'grapple' && !tick,
        pitch: action === 'grapple' ? -0.9 : 0,
      });
      sim.physicsKoChecks();
      const [a, , c] = position();
      if (player.pendingKo || a < 0 || c < 0 || a > WIDTH || c > DEPTH) {
        bypasses.push([action, x, z]);
        break;
      }
    }
  }
}
check('02 perimeter momentum', !bypasses.length, bypasses);
sim.respawnPlayer(0);
player.pendingKo = null;
sim.placePlayer(0, point(75, 7, 70), 0);
sim.setLoadout(0, { primary: 'rocket_launcher', secondary: 'kinetic_carbine' });
sim.step();
sim.step([{ ...NEUTRAL_INPUT, fire: true, pitch: 1 }]);
const magazine = () => [player.ammo.primary.current, player.cooldownTicks.primary];
const before = magazine();
for (let i = 0; i < 2; i++) sim.setLoadout(0, { primary: player.loadout.secondary, secondary: player.loadout.primary });
check('07 swap', before[0] === 2 && before[1] > 0 && String(before) === String(magazine()), [before, magazine()]);
sim.setLoadout(0, { primary: 'thermal_cutter', secondary: 'kinetic_carbine' });
sim.step();
sim.setLoadout(0, { primary: 'rocket_launcher', secondary: 'kinetic_carbine' });
check('07 holstered', magazine()[0] === before[0] && magazine()[1] === before[1] - 1, magazine());
sim.respawnPlayer(0);
check('07 respawn', magazine()[0] === 3 && magazine()[1] === 0, magazine());
sim.dispose();
const clock = await create();
for (const z of [83, 93])
  clock.fracture.carveSphere({ kind: 'sphere', center: point(101, 7, z), radiusM: 1.35, strength: 12, seed: 24 }, 'rocket', 0);
const warnings = clock.fracture.collapseWarnings();
check(
  'V7 clock',
  warnings.length === 6 &&
    new Set(warnings.map((w) => w.memberId)).size === 6 &&
    warnings.every((w) => w.memberId >= 0 && w.dropTick - clock.tick === 36),
  warnings.length,
);
for (let i = 0; i < 36; i++) clock.step();
check('V7 clock drops', clock.fracture.islandsDetached >= 6, clock.fracture.islandsDetached);
clock.dispose();
const crater = await create();
for (let shot = 1; shot <= 3; shot++) {
  const [x, , z] = point(71.7, 0, 61.3);
  crater.combat.launchProjectile('rocket', 0, [x, crater.groundHeightAt(x, z) + 2, z], [0, -40, 0]);
  for (let i = 0; i < 12; i++) crater.step();
  let samples = 0,
    missing = 0,
    error = 0;
  for (let i = 348; i < 369; i++)
    for (let k = 296; k < 317; k++) {
      const [a, , c] = point((i + 0.5) / 5, 0, (k + 0.5) / 5);
      if (!crater.craters.depthAt(a, c)) continue;
      samples++;
      let j = 46;
      while (j >= 0 && !decodedCity.world.get(i, j, k + 32)) j--;
      if (j < 0) missing++;
      else error = Math.max(error, Math.abs((j + 1) / 5 - 4 - crater.groundHeightAt(a, c)));
    }
  check('03 crater ' + shot, samples > 0 && !missing && error < 0.101, { samples, missing, error });
}

// Breach the tunnel cap from inside. Backing earth must remain behind the stripped finish.
const tunnelEnd = point(96, 2.5, 92.1);
crater.fracture.carveSphere({ kind: 'sphere', center: tunnelEnd, radiusM: 1.35, strength: 12, seed: 24 }, 'rocket', 0);
let exposed = 0;
for (let x = 93.1; x < 99; x += 0.2)
  for (let y = 1.3; y < 4.8; y += 0.2) {
    for (let z = 91.1; z < 92; z += 0.2) {
      const cell = decodedCity.world.constructor.toVoxel(...point(x, y, z));
      if (!decodedCity.world.get(...cell)) exposed++;
    }
  }
check('03 tunnel backing', exposed === 0 && !crater.field.isSolidAt(...tunnelEnd), { exposed });
const { controlsDiagram } = await import('../src/ui/v4_hud/controlsDiagram.ts');
for (const solo of [true, false]) {
  const diagram = controlsDiagram(solo);
  const handlers = {};
  const target = { addEventListener: (type, callback) => (handlers[type] = callback) };
  globalThis.window = globalThis.document = target;
  const { createControls } = await import('../src/game/client/controls.ts');
  const controls = createControls(target, { playing: () => true, shortcut: () => false });
  for (const code of ['KeyR', 'ShiftLeft', 'ControlLeft', 'KeyQ']) handlers.keydown({ code });
  const input = controls.sample(solo);
  check('06 input', input.resetCity === solo && input.reload !== solo && input.sprint && input.crouch && input.wheelSteps === 1, solo);
  handlers.wheel({ deltaY: -1 });
  check('07 wheel', controls.sample(solo).wheelSteps === -1, solo);
  delete globalThis.document;
  delete globalThis.window;
  const missing = Object.entries({
    R: solo ? 'RESET' : 'RELOAD',
    SHIFT: 'SPRINT',
    CTRL: 'SLIDE',
    ...Object.fromEntries(Array.from({ length: solo ? 6 : 2 }, (_, i) => [i + 1, 'SWAP'])),
  }).filter(([key, verb]) => !diagram.split('</g>').some((g) => g.includes('>' + key + '</text>') && g.includes('>' + verb + '</text>')));
  check('06 ' + (solo ? 'solo' : 'match'), !missing.length, missing);
}
const { combatHudState } = await import('../src/game/client/heads_up_state.ts');
const { combatHud } = await import('../src/ui/v4_hud/combatHud.ts');
const { deathCam } = await import('../src/ui/v4_hud/matchOverlays.ts');
const elements = {};
globalThis.document = { createElement: () => ({ querySelectorAll: () => [], querySelector: (key) => (elements[key] ??= { style: {} }) }) };
const deathScreen = deathCam({ append() {} }, {});
deathScreen.open({ picks: ['rocket_launcher', 'kinetic_carbine'], cause: 'bay_dunk' });
check('12 solo', !elements['.cause span'].innerHTML?.includes('RIVAL'), elements['.cause span'].innerHTML);
deathScreen.toggle();
check('death loadout opens', deathScreen.state().swapping, deathScreen.state());
deathScreen.close();
check('respawn releases controls', !deathScreen.state().swapping && !deathScreen.state().open, deathScreen.state());
let markup;
globalThis.document.createElement = () => ({
  set innerHTML(value) {
    markup = value;
  },
  querySelectorAll: () => [],
  querySelector: () => ({ querySelector: () => ({}) }),
});
combatHud({ append() {} });
const hud = combatHudState(crater.hud(0), false);
check('06 HUD', hud.weapons.length === 6 && /<kbd>R<\/kbd> RESET/.test(markup), hud.weapons);
crater.dispose();
delete globalThis.document;
const { Mixer } = await import('../src/game/client/audio/mixer.ts');
const node = () => ({
  connect: (target) => target,
  frequency: {},
  Q: {},
  threshold: {},
  knee: {},
  ratio: {},
  attack: {},
  release: {},
  gain: {},
});
const shaper = node();
new Mixer({
  sampleRate: 48000,
  createBuffer: (_, size) => ({ getChannelData: () => new Float32Array(size) }),
  createGain: node,
  createWaveShaper: () => shaper,
  createBiquadFilter: node,
  createDynamicsCompressor: node,
  createConvolver: node,
});
const peak = 20 * Math.log10(Math.max(...shaper.curve.map(Math.abs)));
check('14 mixer ceiling', peak <= -1, peak);
const bell = await create();
const origin = point(75, 7, 70);
bell.placePlayer(0, origin, 0);
let overlapMs = 0,
  calls = 0;
const query = bell.fracture.overlapsSolid.bind(bell.fracture);
bell.fracture.overlapsSolid = (...args) => {
  const begin = performance.now();
  const hit = query(...args);
  overlapMs += performance.now() - begin;
  calls++;
  return hit;
};
for (let shot = 0; shot < 6; shot++) {
  const delta = point(82.4 + 0.45 * shot, 6.7, 74.8).map((value, i) => value - origin[i]);
  bell.combat.launchProjectile(
    'rocket',
    0,
    origin,
    delta.map((value) => (40 * value) / Math.hypot(...delta)),
  );
  for (let i = 0; i < 48; i++) bell.step();
}
calls = overlapMs = 0;
const samples = Array.from({ length: 300 }, () => {
  const begin = performance.now();
  bell.step();
  return performance.now() - begin;
}).sort((a, b) => a - b);
const hash = bell.stateHash();
for (let i = 0; i < 180; i++) bell.step();
check('01 Bell Hall', bell.fracture.islandsDetached > 0 && samples[284] < 1000 / 60, {
  median: samples[149],
  p95: samples[284],
  worst: samples.at(-1),
  calls,
  overlapMs,
  hash,
  detached: bell.fracture.islandsDetached,
  active: bell.fracture.activeIslandCount,
});
bell.dispose();
