/** Run after npm run build. Exercise the production client and render the same mixer offline. */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import codecs from 'playwright-core/lib/utilsBundle';
import { preview } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const directory = join(root, 'artifacts/v8_audio_preview');
mkdirSync(directory, { recursive: true });
const checks = [];
function check(description, success, detail) {
  console.log(success ? 'PASS' : 'FAIL', description, detail ?? '');
  checks.push({ description, success: Boolean(success) });
}

const rate = 48000;
function writeWave(name, encoded) {
  const pcm = Buffer.from(encoded, 'base64');
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(pcm.length + 36, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 4, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  writeFileSync(join(directory, name + '.wav'), Buffer.concat([header, pcm]));
}

// [seconds, cue(s), pan, distance, loop seconds, gain, rate]
const showcases = {
  '01_weapons_showcase': [
    [0.15, 'rocket rocketBody rocketTail'], [0.87, 'blastMiddle', -0.47, 27],
    ...Array.from({ length: 5 }, (_, index) => [2 + index * 0.1, 'carbine bolt carbineTail', 0.09]),
    [2.93, 'ignite'], [3, 'cutter', 0, 0, 1.42], [3.3, 'metalBite', -0.3], [3.61, 'brickBite', 0.28],
    [3.89, 'metalBite'], [4.2, 'brickBite'], [4.43, 'overheat'], [4.59, 'steamVent'], [5.58, 'cutterReady'],
    [6.15, 'mortar'], [6.4, 'whistle', -0.37, 7, 0.55], [6.96, 'bounce', -0.57, 7], [7.13, 'fuse'], [7.32, 'fuse'],
    [7.51, 'mortarBlast blastNear', -0.38, 7], [8.91, 'slingHum', 0, 0, 1.07], [9.13, 'grab'], [9.2, 'strain', 0, 0, 0.8],
    [10, 'gravSling'], [10.94, 'charge portalRing'], [11.07, 'openA', -0.65], [11.71, 'openB', 0.65],
    [11.8, 'portalHum', 0.4, 2, 1.16], [12.61, 'traversal'], [13.14, 'portalSnap'], [13.82, 'c4Throw'],
    [14.21, 'stick', 0.47], [14.63, 'armed', 0.47], [15.39, 'detonator'], [15.45, 'detonate blastNear', 0.33, 8],
  ],
  '02_destruction_collapse': [
    [0.12, 'blastNear', -0.13, 6], [1.67, 'blastMiddle', 0.48, 37], [3.21, 'blastFar', -0.49, 102],
    [5.23, 'brick', -0.31], [5.79, 'glass', 0.46], [6.56, 'wood', -0.47], [7.24, 'steel'], [7.88, 'stone'],
    [8.71, 'warning', 0.25], [9.31, 'collapse falling', 0.27], [9.97, 'slam'], [10.17, 'settle', -0.44],
    [10.52, 'settle', 0.56], [10.83, 'brick', 0.35], [11.1, 'settle', -0.29],
  ],
  '03_movement_traversal': [
    ...['stepAsphalt', 'stepWood', 'stepMetal', 'stepRubble', 'splash'].flatMap((cue, index) =>
      [[0.1 + index * 0.77, cue, -0.15], [0.46 + index * 0.77, cue, 0.15]]),
    [4, 'slide'], [4.05, 'slideAsphalt', 0, 0, 0.94, 1, 1.3], [5, 'slideHop jump'], [5.12, 'wind', 0, 0, 1.8, 0.61],
    [5.64, 'wallrun', -0.62], [5.8, 'wallrun', -0.61], [5.96, 'wallrun', -0.65], [6.15, 'wallKick', -0.48],
    [6.91, 'grappleLaunch'], [7.03, 'anchor', 0.55, 5], [7.16, 'reel', 0.2, 0, 1.24],
    [7.27, 'wind', 0, 0, 2], [8.41, 'release'], [9.31, 'landHeavy'], [10.01, 'dunk'],
  ],
  '04_combat_hitmarkers_ko': [
    [0.12, 'hit'], [0.31, 'hit'], [0.51, 'hit'], [0.88, 'headshot'], [1.48, 'shieldBreak'], [2.15, 'recharge'],
    [3.17, 'damage'], [3.52, 'heartbeat'], [4.24, 'heartbeat'],
    ...['elimination', 'airshot', 'wallSlam', 'bayDunk', 'cabCrush', 'facadeCrush', 'cableCrush'].map((cue, index) => [5 + 1.1 * index, cue]),
  ],
  '05_sf_city_vehicles': [
    [0, 'breeze', 0, 0, 12, 0.48], [0.13, 'foghorn', -0.58, 40], [1.12, 'gull', 0.56, 37],
    [2.1, 'cableBell', -0.43, 8], [2.6, 'railClatter', -0.48], [3.19, 'railClatter', -0.11], [3.78, 'railClatter', 0.28],
    [4.5, 'derail railCrash', 0.41], [5.98, 'motor tires', -0.45, 5, 2.7], [6.87, 'dent', -0.36],
    [7.21, 'dent', -0.38], [7.85, 'brake'], [8.69, 'wreck glass', 0.37], [9.64, 'hydrant'], [9.76, 'geyser', -0.42, 4, 2.4],
  ],
  '06_match_mix': [
    [0, 'hover'], [0.17, 'pick'], [0.44, 'lock'], [1, 'countdown'], [2, 'countdown'], [3, 'countdown'], [4, 'horn'],
    [4.31, 'breeze', 0, 0, 8, 0.5], [4.66, 'rocketDraw'], [5.02, 'rocket rocketBody rocketTail'], [5.36, 'blastNear brick glass'],
    [5.51, 'warning'], [5.72, 'shellEject'], [6, 'shellInsert'], [6.11, 'collapse falling'], [6.24, 'shellLock'],
    [6.64, 'slam wood steel'], [6.72, 'settle'], [7.02, 'carbineDraw'],
    ...Array.from({ length: 8 }, (_, index) => [7.47 + index * 0.1, 'carbine bolt carbineTail hit']),
    [7.81, 'shieldBreak'], [8.17, 'headshot airshot'], [8.28, 'blastMiddle', -0.56, 22],
    [8.41, 'blastNear crater', 0.5, 8], [8.67, 'blastFar', 0.18, 84], [9.04, 'magazineEject'], [9.62, 'magazineInsert'],
    [10.09, 'rack'], [10.69, 'victory'],
  ],
};

async function offline(page) {
  const bundle = await build({
    stdin: { contents: `
      export * from './src/game/client/audio/mixer';
      export * from './src/game/client/audio/registry';
      export * from './src/game/client/audio/dsp';
      export * from './src/game/client/camera_feel';
    `, resolveDir: root },
    globalName: 'audio', bundle: true, format: 'iife', write: false,
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.evaluate(() => {
    window.render = async (events, exportWave = false) => {
      const { registry, Mixer, sampleRate, reflectionSeconds } = window.audio;
      const timeline = events.flatMap(([time, names, pan = 0, distance = 0, duration, gain = 1, rate = 1]) =>
        names.split(' ').map(cue => ({ cue, time, duration, placement: { pan, distance, gain, rate } }))).sort((a, b) => a.time - b.time);
      const end = Math.max(...timeline.map(({ time, cue, duration, placement }) =>
        time + (registry[cue].loop ? duration ?? 1 : Math.max(...registry[cue].layers.map(layer => layer.duration + layer.delay)) /
          (1000 * placement.rate * 2 ** (-registry[cue].cents / 1200)))));
      const context = new OfflineAudioContext(2, Math.ceil((end + reflectionSeconds + 0.05) * sampleRate), sampleRate);
      const mixer = new Mixer(context);
      const stops = [];
      let started = 0;
      for (const { time, cue, duration, placement } of timeline) {
        while (stops.length && stops[0][1] <= time) {
          const [voice, end] = stops.shift();
          voice.stop(end);
        }
        const buffer = mixer.prepare(cue);
        if (!buffer.getChannelData(0).every(Number.isFinite)) throw Error('Non-finite source ' + cue);
        const voice = mixer.play(cue, placement, time);
        if (!voice) continue;
        started++;
        if (registry[cue].loop) {
          stops.push([voice, time + (duration ?? 1)]);
          stops.sort((a, b) => a[1] - b[1]);
        }
      }
      for (const [voice, end] of stops) voice.stop(end);
      const output = await context.startRendering();
      const left = output.getChannelData(0), right = output.getChannelData(1);
      const pcm = new Int16Array(output.length * 2);
      let sum = 0, peak = 0, difference = 0, hash = 2166136261;
      for (let index = 0; index < pcm.length; index++) {
        const sample = (index % 2 ? right : left)[index >> 1];
        if (!Number.isFinite(sample)) throw Error('Non-finite mix ' + index);
        sum += sample * sample;
        peak = Math.max(peak, Math.abs(sample));
        pcm[index] = Math.round(sample * 32767);
        hash = Math.imul(hash ^ pcm[index], 16777619);
        if (index % 2) difference += Math.abs(left[index >> 1] - right[index >> 1]);
      }
      const metrics = { rms: Math.sqrt(sum / pcm.length), peak, hash, stereo: difference, started, maximum: mixer.maximumVoices, stolen: mixer.stolen };
      if (!exportWave) return metrics;
      let data = '';
      const bytes = new Uint8Array(pcm.buffer);
      for (let start = 0; start < bytes.length; start += 24576) data += btoa(String.fromCharCode(...bytes.subarray(start, start + 24576)));
      return { ...metrics, data };
    };
  });
  const camera = await page.evaluate(async () => {
    const host = document.createElement('div');
    const feel = new window.audio.CameraFeel(host);
    const sample = (event, speed = 0, reduced = false) => {
      feel.reset();
      const camera = { rotation: { x: 0 }, fov: 68 };
      feel.handle(event, 0);
      feel.apply(camera, 1 / 60, speed, reduced);
      return { pitch: camera.rotation.x, fov: camera.fov, streaks: Number(host.firstChild.style.opacity), hold: feel.holdFrame() };
    };
    const hop = { kind: 'movement', player: 0, action: 'slide_hop' };
    const portal = { kind: 'portal_traversal', entity: 'player', id: 0 };
    const hit = { kind: 'damage', attacker: 0, victim: 1, hit: 'head' };
    const results = {
      hop: sample(hop, 22), exit: sample(portal), other: sample({ ...portal, id: 1 }),
      land: sample({ kind: 'movement', player: 0, action: 'land' }),
      reduced: sample(hop, 22, true), reducedHit: sample(hit, 0, true), hit: sample(hit),
    };
    await new Promise(resolve => setTimeout(resolve, 35));
    return { ...results, recovered: !feel.holdFrame() };
  });
  check('local hop, portal, landing and speed response', camera.hop.fov > 70 && camera.hop.streaks > 0 &&
    camera.exit.fov > 72 && camera.other.fov === 68 && camera.land.pitch < 0);
  check('visual hitstop releases and respects reduced motion', camera.hit.hold && camera.recovered &&
    !camera.reducedHit.hold && camera.reduced.fov === 68 && !camera.reduced.streaks && !camera.reduced.pitch);
  const metrics = await page.evaluate(async () => {
    const measurements = {};
    for (const cue of Object.keys(window.audio.registry)) measurements[cue] = await window.render([[0, cue]]);
    return measurements;
  });
  const values = Object.values(metrics);
  const clean = result => result.peak <= 0.98 && result.rms > 0.01;
  const failures = Object.entries(metrics).filter(([, result]) => !clean(result) || result.started !== 1);
  const matrix = readFileSync(join(root, 'research/V8_SOUND_DESIGN_MATRIX.md'), 'utf8');
  check('100+ distinct cues', values.length >= 100 && new Set(values.map(result => result.hash)).size === values.length, values.length);
  check('matrix includes every cue', Object.keys(metrics).every(cue => matrix.includes('|' + ' `' + cue + '` |')));
  check('finite, audible, unclipped full-tail stereo renders', !failures.length, JSON.stringify(failures));
  console.log('RMS range', Math.min(...values.map(value => value.rms)), Math.max(...values.map(value => value.rms)), 'peak', Math.max(...values.map(value => value.peak)));
  const repetition = await page.evaluate(() => window.render([[0, 'blastNear']]));
  check('bit-repeatable offline PCM', repetition.hash === metrics.blastNear.hash);
  const crowd = await page.evaluate(() => window.render([[0, Object.keys(window.audio.registry).join(' ')], [0.002, 'rocket'], [0.11, 'blastNear collapse slam']]));
  check('32-voice overload and priority stealing', crowd.maximum === 32 && crowd.stolen > 0 && clean(crowd), crowd);
  const limits = await page.evaluate(async () => {
    const burst = await window.render([[0, 'glass'], [0.01, 'glass'], [0.1, 'glass'], [0.2, 'glass'], [0.3, 'glass']]);
    const far = await window.render([[0, 'blastNear', 0, 157]]);
    return { burst, far };
  });
  check('per-cue cooldown and oldest voice replacement', limits.burst.started === 4 && limits.burst.maximum === 3 && limits.burst.stolen === 1);
  check('distance attenuation and stereo tail', limits.far.rms < metrics.blastNear.rms * 0.6 && metrics.blastNear.stereo > 0.1);
  const mixes = {};
  for (const [name, events] of Object.entries(showcases)) {
    const { data, ...result } = await page.evaluate(events => window.render(events, true), events);
    check(name, clean(result) && result.stereo > 1 && result.started === events.reduce((total, event) => total + event[1].split(' ').length, 0), result);
    writeWave(name, data);
    mixes[name] = result;
  }
  return { metrics, mixes, crowd, camera };
}

function neonPixels(bytes) {
  const { data } = codecs.PNG.sync.read(bytes);
  let count = 0;
  for (let index = 0; index < data.length; index += 4) {
    const red = data[index], green = data[index + 1], blue = data[index + 2];
    const delta = blue - Math.min(red, green);
    if (blue >= 200 && blue >= Math.max(red, green) && delta > 0.65 * blue) {
      const hue = 240 + 60 * (red - green) / delta;
      if (hue >= 185 && hue <= 295) count++;
    }
  }
  return count;
}

async function live(page, origin) {
  await page.addInitScript(() => {
    window.lockRequests = 0;
    Element.prototype.requestPointerLock = async () => { window.lockRequests++; };
  });
  await page.goto(origin + '?inspect&nolock=1&backend=webgpu');
  await page.waitForFunction(() => window.rumble, null, { timeout: 120000 });
  await page.locator('nav[aria-label="Mode"] button', { hasText: 'SOLO' }).click();
  await page.locator('button.play').click();
  await page.waitForFunction(() => window.rumble.state().stage === 'play');
  await page.keyboard.press('Digit1');
  await page.waitForFunction(() => window.rumble.state().sounds.rocketDraw > 0);
  await page.evaluate(() => {
    window.framesObserved = [];
    const observe = () => {
      const state = window.rumble.state();
      window.framesObserved.push({ ...state.feel, tick: window.rumble.simulation().tick });
      if (window.framesObserved.length < 900) requestAnimationFrame(observe);
    };
    observe();
    window.rumble.controls.look(window.rumble.controls.yaw, -0.36);
  });
  const capture = async name => neonPixels(await page.screenshot({ path: join(directory, name + '.png') }));
  const neon = [await capture('before')];
  await page.mouse.click(640, 360);
  await page.waitForFunction(() => window.rumble.state().sounds.rocket && window.rumble.state().explosions);
  neon.push(await capture('blast'));
  const rocket = await page.evaluate(() => ({ state: window.rumble.state(), frames: window.framesObserved.slice() }));
  check('live launcher layers and blast', ['rocket', 'rocketBody', 'rocketTail', 'blastNear'].every(cue => rocket.state.sounds[cue] > 0), rocket.state.sounds);
  const peak = Math.max(...rocket.frames.map(frame => frame.fov));
  check('live render camera responds to fire', rocket.frames.some(frame => frame.pitch > 0 && frame.punch > 0) && peak > rocket.frames[0].fov + 2,
    { start: rocket.frames[0].fov, peak });
  await page.keyboard.press('Digit2');
  await page.waitForFunction(() => window.rumble.state().sounds.carbineDraw);
  await page.mouse.down();
  await page.waitForFunction(() => window.rumble.state().sounds.carbine >= 3);
  await page.mouse.up();
  await page.keyboard.press('Digit3');
  await page.waitForFunction(() => window.rumble.state().sounds.cutterDraw);
  await page.mouse.down();
  await page.waitForFunction(() => window.rumble.state().sounds.cutter);
  await page.mouse.up();
  await page.keyboard.down('w');
  await page.keyboard.down('Shift');
  await page.waitForFunction(() => Object.keys(window.rumble.state().sounds).some(cue => cue.startsWith('step')));
  await page.keyboard.press('Space');
  await page.waitForFunction(() => window.rumble.state().sounds.jump);
  await page.keyboard.up('Shift');
  await page.keyboard.up('w');
  await page.waitForFunction(() => window.rumble.state().feel.punch < 0.05);
  neon.push(await capture('traversal'));
  const waitForCue = async cue => {
    console.log('Waiting for live', cue);
    await page.waitForFunction(name => window.rumble.state().sounds[name] > 0, cue, { timeout: 10000 });
  };
  await page.waitForFunction(() => window.rumble.simulation().players[0].mover.grounded);
  await page.evaluate(() => window.rumble.controls.look(0, -0.48));
  await page.keyboard.press('Digit4');
  await waitForCue('mortarDraw');
  await page.mouse.click(640, 360);
  await waitForCue('mortarBlast');
  await page.keyboard.press('Digit5');
  await waitForCue('slingDraw');
  await page.evaluate(() => window.rumble.controls.look(1.1, -0.72));
  await page.mouse.down();
  await waitForCue('strain');
  await page.mouse.up();
  await waitForCue('gravSling');
  await page.keyboard.press('Digit6');
  await waitForCue('portalDraw');
  await page.evaluate(() => window.rumble.controls.look(-1.1, -0.55));
  await page.mouse.click(640, 360);
  await waitForCue('portalRing');
  await page.evaluate(() => window.rumble.controls.look(0.32, -0.33));
  await page.keyboard.press('KeyG', { delay: 130 });
  await waitForCue('armed');
  await page.keyboard.down('KeyG');
  await waitForCue('detonate');
  await page.keyboard.up('KeyG');
  await page.waitForFunction(() => window.rumble.state().feel.punch < 0.05);
  const result = await page.evaluate(() => ({ state: window.rumble.state(), lockRequests: window.lockRequests }));
  check('all six weapons and C4 from live inputs', ['mortar', 'whistle', 'bounce', 'fuse', 'mortarBlast', 'slingHum', 'grab', 'strain',
    'gravSling', 'charge', 'portalRing', 'c4Throw', 'stick', 'armed', 'detonator', 'detonate'].every(cue => result.state.sounds[cue]) &&
    (result.state.sounds.openA || result.state.sounds.reject), result.state.sounds);
  check('live burst, cutter, movement and recovery', ['carbine', 'bolt', 'carbineTail', 'ignite', 'cutter', 'jump'].every(cue => result.state.sounds[cue]) &&
    result.state.feel.impulses >= 5 && result.state.feel.punch < 0.05, result.state.sounds);
  check('no native pointer lock or requests', result.lockRequests === 0, result.lockRequests);
  check('0.000% neon blue/violet', neon.every(value => value === 0), neon);
  return { ...result, neon, peak };
}

const server = await preview({ root, logLevel: 'error', preview: { host: '127.0.0.1', port: 0, strictPort: false } });
let browser;
const errors = { console: [], page: [] };
const report = { checks, errors };
try {
  browser = await chromium.launch({ headless: true, channel: 'chromium',
    args: ['--mute-audio', '--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal', '--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on('console', message => { if (message.type() === 'error') errors.console.push(message.text()); });
  page.on('pageerror', error => errors.page.push(error.stack ?? error.message));
  Object.assign(report, await offline(page));
  report.live = await live(page, server.resolvedUrls.local[0]);
} finally {
  await browser?.close();
  server.httpServer.close();
  check('zero console errors', !errors.console.length, errors.console);
  check('zero page errors', !errors.page.length, errors.page);
  writeFileSync(join(directory, 'metrics.json'), JSON.stringify(report, null, 2));
  console.log(checks.filter(result => result.success).length + '/' + checks.length + ' checks passed');
}
assert.ok(checks.every(result => result.success), 'See metrics.json for failures');
