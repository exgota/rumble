// Run with ./run_slot -- node qa/verify_v85_explosions.mjs
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import codecs from 'playwright-core/lib/utilsBundle';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const output = join(root, 'artifacts/v85_explosions');
mkdirSync(output, { recursive: true });
const viewport = { width: 1600, height: 900 };
const report = { viewport, errors: [], failures: [], frames: [], backends: {} };
const check = (name, pass) => {
  if (!pass) report.failures.push(name);
  console.log(pass ? 'PASS' : 'FAIL', name);
};

async function initialize(backend) {
  const { RumbleV4Renderer } = await import('/src/render/v4/renderer.ts');
  const { FRAME, MAX_DUST } = await import('/src/render/v4/shader_constants.ts');
  const { loadSanFranciscoCity } = await import('/src/voxel/city_stream.ts');
  const { extendCityView } = await import('/src/game/city/exchange_scenery.ts');
  const { WorldEffects } = await import('/src/game/client/world_effects.ts');
  const { CameraTrauma } = await import('/src/game/client/camera_feel.ts');
  const { WEAPON_TUNING } = await import('/src/sim/v4/combat_weapons.ts');
  const { point } = await import('/src/voxel/city_survey.ts');
  const canvas = document.querySelector('canvas');
  const timings = [];
  const renderer = await RumbleV4Renderer.create(canvas, {
    forceBackend: backend, quality: 'laptop-high', dynamicResolution: false,
    onGpuTiming: sample => { if (sample.isolated) timings.push(sample); },
  });
  renderer.resize(canvas.width, canvas.height);
  const city = await loadSanFranciscoCity();
  await renderer.streamWorld(city);
  await renderer.finishMeshing();
  extendCityView(renderer);
  renderer.setOverheadWires(city.layout.overheadWires);
  const center = point(104, 5.45, 60);
  const eye = point(104, 7, 60 + Math.sqrt(144 - 1.55 ** 2));
  const fov = 62;
  renderer.setCamera(eye, center, fov);
  const { blastRadius, craterRadius } = WEAPON_TUNING.rocket;
  const store = { removedSamples: [] };
  const effects = new WorldEffects(renderer, store, {});
  const rocket = (tick = 0, position = center) => effects.handle({
    kind: 'explosion', source: 'rocket_launcher', tick, position, radius: craterRadius, blastRadius, owner: 0, strength: 1,
  });
  const impact = seed => renderer.spawnImpactPuffs(point(104, 6.5, 56), [0, 0, 1], seed);
  const clear = () => {
    renderer.clearExplosions();
    renderer.clearDebris();
    renderer.resetTemporal();
  };
  const draw = async (count = 1) => {
    for (let i = 0; i < count; i++) renderer.render();
    await renderer.finish();
  };
  const radiusFraction = blastRadius / Math.sqrt(144 - blastRadius ** 2) / (2 * Math.tan(fov * Math.PI / 360));

  // Read scene-linear values before TAA, bloom and the display curve. The production textures
  // are sampleable but not copy sources. A read-only compute pass leaves their usage unchanged.
  let referenceRadiance;
  async function radiance(reference = false) {
    const { targets, gl, device } = renderer.backend;
    const { width, height } = targets;
    const side = 2 * Math.ceil(radiusFraction * height);
    const x = (width - side) / 2, y = (height - side) / 2;
    const pixels = side * side;
    let data;
    if (gl) {
      data = new Float32Array(4 * pixels);
      const previous = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, targets.hdrFbo);
      gl.readPixels(x, y, side, side, gl.RGBA, gl.FLOAT, data);
      const normals = new Float32Array(data.length);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, targets.gbufferFbo);
      gl.readBuffer(gl.COLOR_ATTACHMENT1);
      gl.readPixels(x, y, side, side, gl.RGBA, gl.FLOAT, normals);
      gl.readBuffer(gl.COLOR_ATTACHMENT0);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, previous);
      for (let i = 3; i < data.length; i += 4) data[i] = normals[i];
      if (gl.getError() !== gl.NO_ERROR) throw new Error('Cannot read the WebGL2 HDR buffer');
    } else {
      const pipeline = device.createComputePipeline({
        layout: 'auto',
        compute: { entryPoint: 'readRegion', module: device.createShaderModule({ code: `
          @group(0) @binding(0) var hdr: texture_2d<f32>;
          @group(0) @binding(1) var<storage, read_write> pixels: array<vec4<f32>>;
          @group(0) @binding(2) var normals: texture_2d<f32>;
          @compute @workgroup_size(8, 8)
          fn readRegion(@builtin(global_invocation_id) id: vec3<u32>) {
            if (id.x >= ${side}u || id.y >= ${side}u) { return; }
            let pixel = vec2<i32>(id.xy) + vec2<i32>(${x}, ${y});
            pixels[id.y * ${side}u + id.x] = vec4<f32>(textureLoad(hdr, pixel, 0).rgb, textureLoad(normals, pixel, 0).w);
          }` }) },
      });
      const size = pixels * 16;
      const storage = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
      const readback = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
        { binding: 0, resource: targets.hdr.createView() }, { binding: 1, resource: { buffer: storage } },
        { binding: 2, resource: targets.normal.createView() },
      ] });
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(Math.ceil(side / 8), Math.ceil(side / 8));
      pass.end();
      encoder.copyBufferToBuffer(storage, 0, readback, 0, size);
      device.queue.submit([encoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      data = new Float32Array(readback.getMappedRange().slice(0));
      readback.unmap();
      storage.destroy();
      readback.destroy();
    }
    if (reference) referenceRadiance = new Float32Array(pixels);
    let peak = 0, bright = 0, emissive = 0, surfaces = 0;
    for (let i = 0; i < data.length; i += 4) {
      const luminance = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      peak = Math.max(peak, luminance);
      if (reference) referenceRadiance[i / 4] = luminance;
      if (luminance >= 1.1) bright++;
      // Match the composite pass's emission scale. Also include any new HDR contribution
      // above the bloom threshold, so lingering fire outside the G-buffer counts too.
      const emitting = data[i + 3] % 16 > 0;
      if (emitting) surfaces++;
      if (emitting || luminance - referenceRadiance[i / 4] >= 1.1) emissive++;
    }
    if (!(peak > 0 && Number.isFinite(peak))) throw new Error('Invalid HDR readback');
    return { peak, brightFraction: bright / pixels, surfaceEmission: surfaces / pixels, emissiveFraction: emissive / pixels };
  }

  window.proof = { renderer, clear, draw, rocket, impact, radiance, center, timings, FRAME, MAX_DUST, CameraTrauma, effects, store };
  return { backend: renderer.backendKind, adapter: renderer.backend.description, preset: renderer.quality,
    internal: renderer.stats().internalSize, center, eye, radiusFraction, blastRadius };
}

function inspectFrame(bytes, fraction, reference) {
  const { data, width, height } = codecs.PNG.sync.read(bytes);
  const half = Math.ceil(height * fraction);
  let neon = 0, difference = 0, baseline = 0, total = 0;
  const luminance = new Float32Array(width * height);
  for (let i = 0; i < luminance.length; i++) {
    const red = data[4 * i], green = data[4 * i + 1], blue = data[4 * i + 2];
    const peak = Math.max(red, green, blue), delta = peak - Math.min(red, green, blue);
    if (peak >= 200 && delta > 0.65 * peak && peak === blue) {
      const hue = 240 + 60 * (red - green) / delta;
      if (hue >= 185 && hue <= 295) neon++;
    }
    total += luminance[i] = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    if (reference && Math.abs(i % width - width / 2) < half && Math.abs(Math.floor(i / width) - height / 2) < half) {
      difference += Math.abs(luminance[i] - reference[i]);
      baseline += reference[i];
    }
  }
  return { luminance, mean: total / luminance.length, neon, difference: reference ? difference / baseline : 0 };
}

async function sequence(page, summary, phase) {
  const name = summary.backend + (phase ? '_golden' : '_noon');
  const before = await page.evaluate(async phase => {
    const { clear, renderer, draw, radiance } = window.proof;
    clear();
    renderer.setWeatherPhase(phase);
    await draw(24);
    return radiance(true);
  }, phase);
  const reference = inspectFrame(await page.screenshot(), summary.radiusFraction);
  const sequence = { phase, before, frames: [] };
  summary.sequences.push(sequence);
  let previous = 0;
  for (const time of [0, 33, 100, 150, 250, 600, 1400, 1800]) {
    const result = await page.evaluate(async ([time, previous]) => {
      const { renderer, rocket, draw, radiance, FRAME } = window.proof;
      if (time === 0) rocket();
      const steps = Math.max(1, Math.ceil((time - previous) * 0.06));
      for (let i = 0; i < steps; i++) {
        if (time > 0) renderer.update((time - previous) / (1000 * steps));
        renderer.render();
        if (i % 6 === 5) await renderer.finish();
      }
      await renderer.finish();
      return { time, ...(time === 0 || time === 250 ? await radiance() : {}),
        ring: renderer.frame[FRAME.explosions + 9], alpha: renderer.frame[FRAME.explosions + 10],
        bloom: renderer.frame[FRAME.blastInfo], volumes: renderer.explosions.length,
        puffs: renderer.debris.filter(d => d.shrink).length };
    }, [time, previous]);
    previous = time;
    if (time !== 150) {
      const path = join(output, name + '_' + String(time).padStart(4, '0') + 'ms.png');
      const image = inspectFrame(await page.screenshot({ path }), summary.radiusFraction, reference.luminance);
      Object.assign(result, { path, neon: image.neon, difference: image.difference });
      report.frames.push(path);
    }
    sequence.frames.push(result);
  }
  const [flash, , fire, ring, burnout, clear, late, settled] = sequence.frames;
  sequence.flashRatio = flash.peak / before.peak;
  console.log(name, { flashRatio: sequence.flashRatio, emissive: burnout.emissiveFraction, late: late.difference, settled: settled.difference, ring: ring.ring });
  check(name + ' flash', sequence.flashRatio >= 8 && flash.bloom === 1 && fire.bloom === 0);
  check(name + ' burnout', burnout.emissiveFraction < 0.03 && !clear.volumes && !late.puffs);
  check(name + ' sightline', late.difference < 0.12 && settled.difference < 0.04 && !settled.puffs);
  check(name + ' shell', Math.abs(ring.ring - summary.blastRadius) <= 0.1 && ring.alpha < 1e-5 &&
    fire.alpha > 0 && Math.abs(fire.ring - 8 * summary.blastRadius / 9) < 0.001);
  check(name + ' neon', !reference.neon && sequence.frames.every(frame => !frame.neon));
}

async function regressions(page, summary) {
  const checks = await page.evaluate(() => {
    const { renderer, clear, rocket, impact, center, MAX_DUST, CameraTrauma, store, effects } = window.proof;
    clear();
    store.removedSamples = [6, 15, 6].map(material => ({ position: center, material }));
    const profiles = [
      ['rocket_launcher', 1.6, 4, 60, 6, 10, 6],
      ['frag_mortar', 2, 5, 80, 8, 11, 7],
      ['c4', 1.2, 3, 70, 10, 8, 5],
    ].every(([source, radius, blastRadius, sparks, chunks, high, mobile]) => {
      clear();
      effects.handle({ kind: 'explosion', source, radius, position: center, tick: 37, owner: 1 });
      const [blast] = renderer.explosions;
      const heroes = renderer.debris.filter(d => d.hero);
      const streaks = renderer.debris.filter(d => d.sparkLife);
      return blast.smoke === 0 && blast.lifetime === 0.3 && blast.radiusM === 0.55 * blastRadius &&
        heroes.length === chunks && heroes.every(d => d.mat === (source === 'c4' ? 3 : 6)) &&
        streaks.length === sparks && streaks.every(d => d.lift === 0 && Math.hypot(...d.v) >= 12 && Math.hypot(...d.v) <= 28) &&
        renderer.debris.filter(d => d.shrink).length === (renderer.backendKind === 'webgpu' ? high : mobile);
    });
    store.removedSamples = [];
    clear();
    rocket();
    const fireball = renderer.explosions[0];
    for (let i = 0; i < 40; i++) {
      impact(i);
      renderer.spawnDust(center, 2, { lifetime: 0.4 });
    }
    const puffLimit = renderer.debris.filter(d => d.shrink).length <= (renderer.backendKind === 'webgpu' ? 64 : 32);
    renderer.update(0.25);
    const survived = renderer.explosions[0] === fireball && renderer.dust.length === MAX_DUST;
    renderer.update(0.5);
    const expired = !renderer.dust.length && !renderer.explosions.length;
    renderer.spawnDust(center, 1, { frozen: true, lifetime: 0.5 });
    renderer.update(0.6);
    const frozen = renderer.dust.length === 1;
    clear();
    const camera = () => ({ position: [1, 2, 3], rotation: { x: 0, y: 0, z: 0 }, fov: 68 });
    const trauma = new CameraTrauma();
    const moved = camera(), reduced = camera(), restored = camera();
    trauma.add(0, 4, 0.55);
    trauma.apply(moved, 1 / 60, false);
    trauma.apply(reduced, 1 / 60, true);
    trauma.apply(restored, 1 / 60, false);
    const rotation = Object.values(moved.rotation).every(angle => angle !== 0 && Math.abs(angle) < 0.05);
    return { profiles, puffLimit, survived, expired, frozen, rotation, fov: moved.fov === 66, reduced: [reduced, restored].every(
      state => JSON.stringify(state) === JSON.stringify(camera())) };
  });
  summary.checks = checks;
  check(summary.backend + ' expiry, isolation, camera', Object.values(checks).every(Boolean));
  await page.evaluate(async () => { window.proof.clear(); await window.proof.draw(20); });
  const before = inspectFrame(await page.screenshot(), summary.radiusFraction);
  const soak = await page.evaluate(async () => {
    const { renderer, rocket, impact } = window.proof;
    let rockets = 0, impacts = 0;
    for (let tick = 0; tick < 3600; tick++) {
      if (tick % 120 === 0) { rocket(tick); rockets++; }
      if (tick % 6 === 0) { impact(tick); impacts++; }
      if (tick % 6 === 0 || tick >= 3594) renderer.render();
      renderer.update(1 / 60);
      if (tick % 30 === 0) await renderer.finish();
    }
    renderer.render();
    await renderer.finish();
    return { rockets, impacts, explosions: renderer.explosions.length, dust: renderer.dust.length };
  });
  const after = inspectFrame(await page.screenshot(), summary.radiusFraction);
  soak.drift = Math.abs(after.mean - before.mean) / before.mean;
  summary.soak = soak;
  console.log(summary.backend, soak);
  check(summary.backend + ' soak', soak.rockets === 30 && soak.impacts === 600 && soak.explosions <= 2 && !soak.dust && soak.drift < 0.03);
}

async function performanceCheck(page, summary) {
  const timing = await page.evaluate(async () => {
    const { renderer, clear, rocket, center, timings } = window.proof;
    const samples = [[], []];
    for (let block = 0; block < 8; block++) {
      const active = [0, 1, 1, 0][block % 4];
      clear();
      if (active) {
        for (const x of [-6, -2, 2, 6]) rocket(311 + x, [center[0] + x, center[1], center[2]]);
        renderer.update(0.05);
        renderer.update(0.05);
      }
      for (let i = 0; i < 3; i++) await renderer.profileFrame();
      timings.length = 0;
      for (let i = 0; i < 9; i++) await renderer.profileFrame();
      samples[active].push(...timings.map(t => t.passMs.composite).filter(Number.isFinite));
    }
    const medians = samples.map(values => values.length ? values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)] : null);
    const [baseline, four] = medians;
    return { samples, baseline, four, delta: medians.includes(null) ? null : four - baseline };
  });
  summary.timing = timing;
  console.log(summary.backend, 'composite', timing.baseline, timing.four, timing.delta);
  check(summary.backend + ' composite timer', timing.samples.every(values => values.length >= 20) && timing.baseline > 0 && timing.four > 0 && timing.delta < 0.6);
}

const server = await createServer({ root, logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false } });
await server.listen();
const origin = server.resolvedUrls.local[0];
let browser;
try {
  browser = await chromium.launch({ channel: 'chromium', headless: true, args: [
    '--mute-audio', '--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal', '--enable-webgpu-developer-features',
  ] });
  for (const backend of ['webgpu', 'webgl2']) {
    const context = await browser.newContext({ viewport });
    await context.addInitScript(() => {
      window.pointerCalls = 0;
      Element.prototype.requestPointerLock = async () => { window.pointerCalls++; };
    });
    const page = await context.newPage();
    page.on('console', message => {
      if (message.type() === 'error') report.errors.push(message.text());
      if (['error', 'warning'].includes(message.type())) console.log(backend, message.text().slice(0, 1500));
    });
    page.on('pageerror', error => report.errors.push(error.message));
    await page.route(origin + 'explosions.html', route => route.fulfill({ contentType: 'text/html',
      body: '<!doctype html><link rel="icon" href="data:,"><body style="margin:0"><canvas width="1600" height="900"></canvas></body>' }));
    try {
      await page.goto(origin + 'explosions.html');
      const summary = await page.evaluate(initialize, backend);
      console.log(summary);
      assert.equal(summary.backend, backend);
      report.backends[backend] = summary;
      summary.sequences = [];
      for (const phase of [0, 0.72]) await sequence(page, summary, phase);
      await regressions(page, summary);
      await performanceCheck(page, summary);
      summary.pointerCalls = await page.evaluate(() => window.pointerCalls);
      check(backend + ' pointer lock', summary.pointerCalls === 0);
      await page.evaluate(() => window.proof.renderer.dispose());
    } catch (error) {
      console.error(error);
      report.errors.push(String(error));
    } finally {
      await context.close();
    }
  }
  check('zero console and execution errors', !report.errors.length);
  if (report.failures.length) process.exitCode = 1;
} finally {
  writeFileSync(join(output, 'measurements.json'), JSON.stringify(report, null, 2) + '\n');
  await browser?.close();
  await server.close();
}
