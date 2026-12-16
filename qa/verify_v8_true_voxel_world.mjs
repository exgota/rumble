// Run through run_slot. The baseline is an unmodified archive, never a second checkout.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import codecs from 'playwright-core/lib/utilsBundle';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const output = join(root, 'artifacts/v8');
const baseline = '5194b3ae35d5d22d3c9c68d86d48a4994d50e924';
const viewport = { width: 1600, height: 900 };
const poses = [
  ['street_lantern_alley', [164.3, 7.1, 30], [164, 9, 43], 70],
  ['street_painted_ladies', [39, 12.2, 44.8], [28, 16, 39], 69],
  ['street_studio', [70, 12, 166], [96, 10, 138], 65],
  ['street_bell', [125, 12, 120], [96, 19, 88], 58],
  ['street_quay', [176, 30, 63], [143, 7, 91], 63],
  ['aerial', [164, 179, 248], [94, 5, 87], 39],
];
const report = { baseline, viewport, backends: {} };
const errors = [];
const servers = [];
mkdirSync(output, { recursive: true });
const archive = mkdtempSync(join(output, 'rumble_baseline_'));
let browser;

async function serve(directory) {
  const server = await createServer({ root: directory, logLevel: 'error', cacheDir: join(archive, directory === root ? 'candidate_cache' : 'baseline_cache'),
    server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false } });
  servers.push(server);
  await server.listen();
  return server.resolvedUrls.local[0];
}

async function boot(origin, backend) {
  const context = await browser.newContext({ viewport });
  await context.addInitScript(() => {
    window.pointerCalls = 0;
    Element.prototype.requestPointerLock = async () => { window.pointerCalls++; };
  });
  const page = await context.newPage();
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', error => errors.push(error.stack ?? error.message));
  await page.route(origin + 'voxel_proof.html', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><body style="margin:0"><canvas width="1600" height="900"></canvas></body>',
  }));
  await page.goto(origin + 'voxel_proof.html');
  const actual = await page.evaluate(async backend => {
    const { RumbleV4Renderer } = await import('/src/render/v4/renderer.ts');
    const { loadSanFranciscoCity } = await import('/src/voxel/city_stream.ts');
    const { extendCityView } = await import('/src/game/city/exchange_scenery.ts');
    const { point } = await import('/src/voxel/city_survey.ts');
    const canvas = document.querySelector('canvas');
    const timings = [];
    const renderer = await RumbleV4Renderer.create(canvas, {
      forceBackend: backend, quality: 'desktop-ultra', scale: 1, dynamicResolution: false, onGpuTiming: sample => timings.push(sample),
    });
    renderer.resize(canvas.width, canvas.height);
    const city = await loadSanFranciscoCity();
    await renderer.streamWorld(city);
    await renderer.finishMeshing();
    extendCityView(renderer);
    renderer.setOverheadWires(city.layout.overheadWires);
    const camera = (from, to, fov) => {
      renderer.setCamera(from, to, fov);
      renderer.resetTemporal();
    };
    const draw = async (count, dt = 1 / 60) => {
      for (let i = 0; i < count; i++) {
        renderer.update(dt);
        renderer.render();
        await renderer.finish();
        const over = renderer.statsState.entitiesOverBudget;
        if (over) throw new Error('Entity table overflow ' + over);
      }
    };
    window.proof = { renderer, city, timings, point, camera, draw };
    return renderer.backendKind;
  }, backend);
  assert.equal(actual, backend);
  return page;
}

async function closePage(page) {
  assert.equal(await page.evaluate(() => window.pointerCalls), 0);
  await page.context().close();
  assert.deepEqual(errors, []);
}

async function measure(page, pose) {
  const result = await page.evaluate(async ([, from, to, fov]) => {
    const { renderer, timings, point, camera, draw } = window.proof;
    camera(point(...from), point(...to), fov);
    await draw(40);
    const start = renderer.stats().framesSubmitted;
    await draw(48);
    await draw(6);
    const frames = timings.filter(t => !t.isolated && t.frame >= start && t.frame < start + 48).map(t => t.elapsedMs);
    const sorted = frames.slice().sort((a, b) => a - b);
    const stats = renderer.stats();
    return { ms: sorted[Math.floor((sorted.length - 1) / 2)], frames, size: stats.internalSize, over: stats.entitiesOverBudget };
  }, pose);
  assert.ok(result.frames.length && result.ms > 0, 'No GPU timing samples at ' + pose[0]);
  return result;
}

async function capture(page, backend, name, summary) {
  const file = join(output, backend, name + '.png');
  const png = await page.screenshot({ path: file });
  const { data } = codecs.PNG.sync.read(png);
  let neon = 0, low = 255, high = 0;
  for (let i = 0; i < data.length; i += 4) {
    const red = data[i], green = data[i + 1], blue = data[i + 2];
    const peak = Math.max(red, green, blue), delta = peak - Math.min(red, green, blue);
    low = Math.min(low, peak);
    high = Math.max(high, peak);
    if (peak >= 200 && delta > 0.65 * peak && peak === blue) {
      const hue = 240 + 60 * (red - green) / delta;
      if (hue >= 185 && hue <= 295) neon++;
    }
  }
  assert.ok(high - low > 50, 'Empty capture ' + name);
  assert.equal(neon, 0, file);
  summary.frames.push({ file, neon });
  console.log('Captured', file);
  return data;
}

async function facades(page, backend, summary) {
  summary.maskRows = await page.evaluate(async () => {
    const { EntityBins, ENTITY_MASK_WORDS, ENTITY_MASK_TEXELS, BIN_SIZE, BIN_DIMENSIONS } = await import('/src/render/v4/entity_bins.ts');
    const { MAX_ENTITIES } = await import('/src/render/v4/shader_constants.ts');
    const { WORLD_ORIGIN } = await import('/src/voxel/world.ts');
    if (MAX_ENTITIES !== 512 || ENTITY_MASK_WORDS !== 16 || ENTITY_MASK_TEXELS !== 4) throw new Error('Unexpected row format');
    const bins = new EntityBins();
    bins.clear();
    for (let row = 0; row < MAX_ENTITIES; row++) {
      const location = WORLD_ORIGIN.map((v, axis) => v + BIN_SIZE * (0.5 + (axis === 0 ? row % 3 - 1 : 0)));
      bins.insert(row, location, location);
    }
    const outside = BIN_DIMENSIONS.reduce((a, b) => a * b);
    for (let row = 0; row < MAX_ENTITIES; row++) {
      for (const [group, offset] of [outside, 0, 1].entries()) {
        const bit = (bins.masks[offset * ENTITY_MASK_WORDS + (row >>> 5)] >>> (row & 31)) & 1;
        if (bit !== Number(row % 3 === group)) throw new Error('Aliased mask at row ' + row);
      }
    }
    bins.clear();
    if (bins.masks.some(Boolean)) throw new Error('Stale row mask');
    return MAX_ENTITIES;
  });
  summary.facades = [];
  for (const [name, from, to, fov, expected] of [
    ['east_wharf', [180, 13, 94], [206, 6, 79], 54, []],
    ['market_roofs', [158, 26, 174], [139, 10, 158], 62, []],
    ['pier8_overview', [146, 18, 130], [176, 7, 86], 62, []],
    ['chinatown_from_pier8_crop', [146, 18, 130], [166, 7, 48], 24, [27, 28, 29]],
    ['chinatown_27', [146, 31, 130], [177, 8, 46], 24, [27]],
    ['chinatown_28', [146, 28, 141], [152, 5.5, 56], 24, [28]],
    ['chinatown_29', [146, 24, 146], [174, 8, 62], 24, [29]],
  ]) {
    const result = await page.evaluate(async ([from, to, fov]) => {
      const { point, renderer, camera, draw } = window.proof;
      camera(point(...from), point(...to), fov);
      await draw(18);
      const shops = {};
      for (const entity of renderer.entities.values()) {
        const fixed = entity.architecture;
        if (!fixed || fixed.detail.kind !== 'facade') continue;
        if (!fixed.active) throw new Error('Inactive facade ' + fixed.detail.houseId);
        if (![27, 28, 29].includes(fixed.detail.houseId)) continue;
        const shop = shops[fixed.detail.houseId] ??= { visible: 0, rows: [], active: 0 };
        shop.active++;
        for (const { batch, draw } of fixed.draws) if (batch.quads && draw.visible && draw.ranges?.length) {
          shop.visible += draw.ranges.filter((_, i) => i % 2).reduce((sum, n) => sum + n, 0);
          if (!shop.rows.includes(draw.tableIndex)) shop.rows.push(draw.tableIndex);
        }
      }
      return { shops, over: renderer.stats().entitiesOverBudget, distance: Math.hypot(...from.map((v, i) => v - to[i])) };
    }, [from, to, fov]);
    for (const id of expected) assert.ok(result.shops[id]?.visible > 0, JSON.stringify(result));
    if (expected.length === 1) assert.ok(result.distance >= 85 && result.distance <= 110);
    summary.facades.push({ name, from, to, fov, ...result });
    await capture(page, backend, name, summary);
  }
}

async function simulation(page) {
  await page.evaluate(async () => {
    const { V4Simulation, NEUTRAL_INPUT, WEAPON_TUNING } = await import('/src/sim/v4/index.ts');
    const { createSanFranciscoCity } = await import('/src/game/city/san_francisco_city.ts');
    const { CityPresenter } = await import('/src/game/client/city_presenter.ts');
    const { WorldEffects } = await import('/src/game/client/world_effects.ts');
    const { SceneMeshes } = await import('/src/game/client/scene_meshes.ts');
    const { islandSupport } = await import('/src/sim/v4/island_geometry.ts');
    const { boxOverlapsSolid } = await import('/src/sim/v4/apex_movement.ts');
    const state = window.proof;
    const { renderer, city, draw } = state;
    const definition = createSanFranciscoCity(city.world, city.layout);
    const meshes = new SceneMeshes(renderer);
    const fresh = async () => {
      state.effects?.clear();
      state.sim?.dispose();
      const sim = await V4Simulation.create({ seed: 1946, mode: 'solo', autoBegin: true, botsEnabled: false, city: definition });
      for (let i = 0; i < 600 && sim.match.phase !== 'live'; i++) sim.step();
      if (sim.match.phase !== 'live') throw new Error('Solo never went live');
      sim.drainEvents();
      const presenter = new CityPresenter(renderer, city.assets, (x, z) => sim.groundHeightAt(x, z));
      const effects = new WorldEffects(renderer, definition.store, presenter);
      const events = [];
      const step = (input = {}) => {
        sim.step([{ ...NEUTRAL_INPUT, ...input }]);
        for (const event of sim.drainEvents()) {
          events.push(event);
          effects.handle(event);
        }
        effects.update(1 / 60);
        renderer.update(1 / 60);
      };
      const render = async (show = false) => {
        meshes.begin();
        presenter.present(sim.snapshot(1), new Set(show ? [] : [0]), 1 / 60, meshes);
        meshes.commit();
        await renderer.finishMeshing();
        await draw(12, 0);
      };
      const launch = (from, target) => {
        const delta = target.map((v, i) => v - from[i]);
        sim.combat.launchProjectile('rocket', 0, from, delta.map(v => v * WEAPON_TUNING.rocket.speed / Math.hypot(...delta)));
      };
      Object.assign(state, { sim, presenter, effects, events, step, render, launch });
      effects.publish();
    };
    Object.assign(state, { fresh, islandSupport, boxOverlapsSolid });
    await fresh();
  });
}

async function crossing(page, backend, summary) {
  await page.evaluate(async () => {
    const state = window.proof;
    // Above the crest paving, along a clear diagonal to the upper west wall of shop 24.
    state.from = state.point(1.5, 23.8, 113);
    state.target = state.point(166.5, 14.55, 17);
    state.camera(state.from, state.target, 16);
    state.sim.placePlayer(0, [state.from[0], state.from[1] - 1.6, state.from[2]], 0);
    await state.render();
  });
  const before = await capture(page, backend, 'rocket_before', summary);
  const shoot = async near => page.evaluate(async near => {
    const state = window.proof;
    if (near) await state.fresh();
    const { sim, renderer, events, from, target, step, launch, render } = state;
    const delta = target.map((v, i) => v - from[i]);
    const origin = near ? from.map((v, i) => v + delta[i] * (state.travel - 10) / Math.hypot(...delta)) : from;
    if (near) state.camera(origin, target, 62);
    launch(origin, target);
    let ticks = 0;
    while (ticks++ < 480 && !events.some(e => e.kind === 'explosion')) step();
    const hit = events.find(e => e.kind === 'explosion');
    if (!hit) throw new Error('Rocket expired in flight');
    if (!near) state.travel = Math.hypot(...hit.position.map((v, i) => v - origin[i]));
    await render();
    const explosion = renderer.explosions.find(e => !e.dust);
    return { origin, impact: hit.position, ticks, distance: Math.hypot(...hit.position.map((v, i) => v - origin[i])),
      removed: sim.field.voxelsRemoved, dust: renderer.explosions.some(e => e.dust), smoke: explosion?.smoke, radius: explosion?.radiusM,
      debris: renderer.debris.length, sparks: renderer.debris.filter(d => d.ember).length, warnings: events.filter(e => e.kind === 'collapse_warning').length };
  }, near);
  const far = summary.far = await shoot(false);
  console.log('Cross-map', far);
  assert.ok(far.distance >= 180 && far.ticks > 240 && far.removed > 0 && far.dust && far.smoke && far.debris > far.sparks && far.sparks > 0);
  const impact = await capture(page, backend, 'rocket_impact', summary);
  let changed = 0;
  for (let y = 400; y < 500; y++) for (let x = 750; x < 850; x++) {
    const index = (x + 1600 * y) * 4;
    if (Math.abs(impact[index] - before[index]) > 20) changed++;
  }
  summary.changedImpactPixels = changed;
  assert.ok(changed > 10);
  await page.evaluate(async () => {
    for (let i = 0; i < 100; i++) window.proof.step();
    await window.proof.render();
  });
  await capture(page, backend, 'rocket_after', summary);
  const near = summary.near = await shoot(true);
  console.log('Near control', near);
  assert.ok(Math.abs(near.distance - 10) < 0.01);
  assert.ok(Math.hypot(...near.impact.map((v, i) => v - far.impact[i])) < 0.001);
  for (const key of ['removed', 'dust', 'smoke', 'radius', 'debris', 'sparks', 'warnings']) assert.equal(near[key], far[key], key);
}

async function slab(page, backend, summary) {
  summary.walk = await page.evaluate(async () => {
    const state = window.proof;
    await state.fresh();
    const { sim, launch, step, events, islandSupport, boxOverlapsSolid, camera, render } = state;
    sim.placePlayer(0, [-9.6, sim.groundHeightAt(-9.6, 60), 60], 0);
    for (let shot = 0; shot < 2; shot++) {
      launch([0.7, 6.8, -55.3], [-2, 6.8, -55.3]);
      for (let i = 0; i < 42; i++) step();
    }
    for (let i = 0; i < 560; i++) step();
    const island = sim.fracture.islands.filter(i => i.settled && i.solidCount >= 18).sort((a, b) => b.solidCount - a.solidCount)[0];
    if (!island) throw new Error('No settled slab');
    const [a, b, c] = island.position;
    const places = [];
    const onSlab = (x, y, z) => sim.combat.raycastWorld([x, y + 1.6, z], [0, -1, 0], 2.1, { players: false })?.owner?.islandId === island.islandId;
    for (let x = a - 1.6; x < a + 1.6; x += 0.15) for (let z = c - 1.6; z < c + 1.6; z += 0.15) {
      const y = islandSupport([island], x, b + 4, z, 0.3, 7);
      if (y < sim.groundHeightAt(x, z) + 0.45 || sim.movementEnvironment.islandContact(x, y + 0.004, z, 1.8) ||
        boxOverlapsSolid(sim.movementEnvironment, x - 0.3, y, z - 0.3, x + 0.3, y + 1.8, z + 0.3)) continue;
      if (onSlab(x, y, z)) places.push([x, y, z]);
    }
    const start = places.find(p => places.some(q => q[0] > p[0] + 0.75 && Math.abs(q[2] - p[2]) < 0.05 && Math.abs(q[1] - p[1]) < 0.4));
    if (!start) throw new Error('No standing clearance on the tilted slab');
    sim.placePlayer(0, [start[0], start[1] + 0.01, start[2]], -Math.PI / 2);
    const steps = [];
    const mover = sim.players[0].mover;
    for (let i = 0; i < 16; i++) {
      step({ moveForward: i > 1 ? 1 : 0, yaw: -Math.PI / 2 });
      const [x, y, z] = mover.position;
      const top = islandSupport([island], x, y, z, 0.3, 0.1);
      steps.push({ x, y, z, grounded: mover.grounded, clearance: y - sim.groundHeightAt(x, z), top });
    }
    state.slab = island;
    camera([a + 4.6, b + 3.1, c - 1.4], [a, b + 0.6, c], 58);
    await render(true);
    const telemetry = sim.telemetry();
    return { id: island.islandId, count: island.solidCount, rotation: island.rotation, settled: island.settled,
      steps, travel: mover.position[0] - start[0], onSlab: onSlab(...mover.position),
      warnings: events.filter(e => e.kind === 'collapse_warning').length,
      tunneling: telemetry.tunneling_events, underworld: telemetry.camera_underworld_events };
  });
  const walk = summary.walk;
  console.log('Slab walk', JSON.stringify(walk));
  assert.ok(walk.settled && walk.count >= 18 && Math.hypot(walk.rotation[0], walk.rotation[2]) > 0.02 && walk.warnings);
  assert.ok(walk.travel > 0.5 && walk.onSlab && !walk.tunneling && !walk.underworld);
  assert.ok(walk.steps.every(s => s.grounded && s.clearance > 0.35 && Number.isFinite(s.top) && Math.abs(s.top - s.y) < 0.025));
  await capture(page, backend, 'fallen_slab_standing', summary);
  summary.recarve = await page.evaluate(async () => {
    const { sim, slab, step, render, renderer, presenter, launch, events } = window.proof;
    const mover = sim.players[0].mover;
    const eye = [mover.position[0], mover.position[1] + mover.eyeHeight, mover.position[2]];
    const ray = sim.combat.raycastWorld(eye, [0, -1, 0], 2.4, { players: false });
    if (ray?.owner?.islandId !== slab.islandId) throw new Error('No direct line to the slab');
    const follow = sim.combat.grappleFollow(ray.collider, ray.point, ray.normal);
    if (!follow?.()) throw new Error('Grapple did not bind to an occupied cell');
    const before = slab.solidCount;
    const direction = [0, -1, 0];
    for (let i = 0; i < 2; i++) sim.combat.fireCarbine(sim.players[0], eye, direction);
    const afterCarbine = slab.solidCount;
    const next = sim.combat.raycastWorld(eye, direction, 3, { players: false });
    const target = next?.owner?.islandId === slab.islandId ? next.point : slab.position;
    const delta = target.map((v, i) => v - eye[i]);
    const direct = sim.combat.raycastWorld(eye, delta.map(v => v / Math.hypot(...delta)), 4, { players: false });
    if (direct?.owner?.islandId !== slab.islandId) throw new Error('Rocket would miss the remaining slab');
    launch(eye, target);
    for (let i = 0; i < 6; i++) step();
    await render(true);
    const entity = renderer.entities.get(presenter.islands.get(slab.islandId));
    return { before, afterCarbine, after: slab.solidCount, gpuVolume: entity?.volume.solidCount ?? 0, anchorReleased: !follow(),
      edited: events.some(e => e.kind === 'island_carved' && e.islandId === slab.islandId),
      removed: events.some(e => e.kind === 'island_removed' && e.islandId === slab.islandId),
      shots: events.filter(e => e.kind === 'explosion').length, telemetry: sim.telemetry() };
  });
  const cut = summary.recarve;
  console.log('Slab recarve', JSON.stringify(cut));
  assert.ok(cut.shots >= 3 && cut.after < cut.afterCarbine && cut.afterCarbine < cut.before && cut.gpuVolume === cut.after && cut.anchorReleased && (cut.edited || cut.removed));
  assert.equal(cut.telemetry.tunneling_events + cut.telemetry.camera_underworld_events, 0);
  await capture(page, backend, 'fallen_slab_recarved', summary);
}

try {
  mkdirSync(output, { recursive: true });
  const source = execFileSync('git', ['archive', baseline, 'src', 'package.json', 'vite.config.ts', 'tsconfig.json', 'index.html'], { cwd: root, maxBuffer: 64 * 1024 * 1024 });
  execFileSync('tar', ['-xf', '-', '-C', archive], { input: source });
  symlinkSync(join(root, 'node_modules'), join(archive, 'node_modules'), 'dir');
  const baselineOrigin = await serve(archive);
  const origin = await serve(root);
  browser = await chromium.launch({ headless: true, channel: 'chromium',
    args: ['--mute-audio', '--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'] });
  for (const backend of ['webgpu', 'webgl2']) {
    mkdirSync(join(output, backend), { recursive: true });
    const summary = report.backends[backend] = { frames: [], poses: {} };
    const candidate = await boot(origin, backend);
    await facades(candidate, backend, summary);
    console.log('PASS', backend, 'Pier 8 and shops 27, 28, 29');
    const prior = await boot(baselineOrigin, backend);
    for (const [index, pose] of poses.entries()) {
      const entry = summary.poses[pose[0]] = {};
      for (const key of index % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate'])
        entry[key] = await measure(key === 'baseline' ? prior : candidate, pose);
      assert.deepEqual(entry.baseline.size, entry.candidate.size);
      entry.delta = entry.candidate.ms - entry.baseline.ms;
      console.log(backend, pose[0], entry.baseline.ms, entry.candidate.ms, entry.delta);
    }
    await closePage(prior);
    console.log('PASS', backend, 'interleaved six-pose GPU timings');
    await simulation(candidate);
    await crossing(candidate, backend, summary);
    console.log('PASS', backend, 'cross-map rocket and 10 m control');
    await slab(candidate, backend, summary);
    console.log('PASS', backend, 'walkable recarved slab');
    summary.pointerCalls = await candidate.evaluate(() => window.pointerCalls);
    await closePage(candidate);
    console.log('PASS', backend, 'zero errors, native pointer attempts and neon pixels');
  }
} finally {
  writeFileSync(join(output, 'proof.json'), JSON.stringify({ ...report, errors }, null, 2));
  await browser?.close();
  for (const server of servers) await server.close();
  rmSync(archive, { recursive: true, force: true });
}
