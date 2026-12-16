/** Run after npm run build. Exercise the production client and render the same mixer offline. */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { preview } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const directory = join(root, 'artifacts/v85_audio_v2');
mkdirSync(directory, { recursive: true });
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

// [start time, cue names, optional world position in metres, loop duration, gain]
const carbine = 'carbine bolt carbineTail';
const rocket = 'rocket rocketBody rocketTail';
const burst = (start, count, position) =>
  Array.from({ length: count }, (_, index) => [start + index * 0.1, carbine, position]);
const bearings = [[0, 0, -9], [9, 0, 0], [0, 0, 9], [-9, 0, 0], [0, 9, -1]];
const showcases = {
  '01_weapons_blind_test': [
    ...burst(0.2, 3), [1.76, rocket], [3.6, 'mortar'], [4.18, 'bounce'],
    [5.62, 'ignite cutter', null, 1.02], [6.66, 'steamVent'],
    [8.5, 'grab slingHum', null, 0.59], [8.64, 'strain', null, 0.45], [9.09, 'gravSling'],
    [10.8, 'charge portalRing'],
  ],
  '02_spatial_3d_orbit': bearings.flatMap((at, index) => [
    ...burst(0.2 + index * 2.05, 2, at), [0.89 + index * 2.05, rocket, at],
  ]),
  '03_destruction_collapse': [
    [0.16, 'glass', [-4, 1, -3]], [1.05, 'brick', [4, 2, -2]], [1.7, 'wood', [-2, 0, -3]],
    [2.34, 'steel', [3, 2, -4]], [3.14, 'stone', [1, 0, 3]], [3.81, 'blastFar', [40, 4, -60]],
    [5.15, 'blastMiddle', [-19, 6, -10]], [6.6, 'blastNear breach', [4, 2, -4]],
    [6.96, 'warning', [2, 9, -6]], [7.56, 'collapse falling', [2, 9, -6]],
    [7.91, 'glass', [-5, 3, -5]], [8.34, 'slam crater', [1, 0, -6]],
    [8.73, 'settle', [4, 0, -4]], [9.26, 'brick settle', [-4, 0, -1]],
  ],
  '04_combat_hitmarkers_ko': [
    [0.12, 'hit'], [0.31, 'hit'], [0.47, 'hit'], [0.88, 'headshot'], [1.35, 'shieldBreak'],
    [1.94, 'recharge'], [2.73, 'damage'], [3, 'heartbeat'], [3.71, 'heartbeat'],
    ...['elimination', 'airshot', 'wallSlam', 'bayDunk', 'cabCrush', 'facadeCrush', 'cableCrush']
      .map((cue, index) => [4.4 + index * 0.96, cue]),
  ],
  '05_sf_city_vehicles': [
    [0, 'breeze', null, 11, 0.55], [0.12, 'foghorn', [-22, 1, -28]], [1.52, 'gull', [9, 5, -10]],
    [2.35, 'cableBell', [-6, 1, -3]],
    ...Array.from({ length: 6 }, (_, index) => [2.72 + 0.44 * index, 'railClatter', [-9 + index * 3.6, 0, -4]]),
    [5.5, 'motor tires', [5, 0, 3], 2.1], [6.2, 'dent', [3, 0, 3]], [6.92, 'brake', [4, 0, 1]],
    [7.58, 'wreck glass', [4, 0, -1]], [8.4, 'hydrant', [-5, 0, 1]], [8.56, 'geyser', [-5, 0, 1], 1.52],
    [9.65, 'derail railCrash', [-14, 2, -12]],
  ],
  '06_match_mix_v2': [
    [0.08, 'stepAsphalt'], [0.38, 'stepAsphalt'], [0.63, 'slide slideAsphalt', null, 0.54],
    [0.83, 'cableBell', [-14, 0, -14]], ...burst(1.1, 5, [9, 6, -9]), [1.33, 'steel', [-2, 0, -4]],
    [1.62, 'glass', [-2, 1, 3]], [1.84, 'grappleLaunch'], [2, 'anchor', [-5, 9, -6]],
    [2.06, 'reel wind', null, 0.87], [2.36, rocket, [-13, 0, 2]], [2.95, 'release'],
    [3.04, 'blastMiddle brick', [6, -8, 13]], [3.22, 'landHeavy'], [3.49, 'mortar', [6, 4, 0]],
    [3.62, 'whistle', [4, 2, -2], 0.41], [4.1, 'bounce', [-2, 0, -3]], [4.24, 'fuse', [-2, 0, -3]],
    [4.4, 'fuse', [-2, 0, -3]], [4.62, 'blastNear mortarBlast crater', [-3, 0, -4]], [4.67, 'damage'],
    [5.26, 'ignite cutter', [2, 1, 3], 1.12], [5.43, 'metalBite', [3, 1, 1]], [5.78, 'brickBite', [3, 1, -2]],
    [6.18, 'charge portalRing'], [6.39, 'steamVent', [2, 1, 3]], [6.51, 'openA', [1, 0, -4]],
    [7.04, 'traversal'], [7.48, 'grab slingHum strain', null, 0.72], ...burst(7.64, 4, [-8, 1, 7]),
    [8.2, 'gravSling'], [8.57, 'wreck', [7, 0, -4]], [8.65, 'hit'], [8.96, 'wallSlam'],
    [9.51, 'rocketDraw'], [9.88, rocket], [10.34, 'blastMiddle glass', [3, 9, -17]],
    [10.59, 'warning', [5, 8, -11]], [11.04, 'carbineDraw'], [11.19, 'collapse falling', [4, 10, -11]],
    ...burst(11.51, 5), [11.54, 'hit'], [11.74, 'hit shieldBreak'], [11.94, 'headshot'],
    [12.03, 'slam', [5, 0, -12]], [12.12, 'airshot'], [12.39, 'settle', [8, 0, -6]],
    [13.04, 'magazineEject'], [13.62, 'magazineInsert'], [14, 'rack'],
  ],
};

async function offline(page, origin) {
  const bundle = await build({
    stdin: { contents: `
      export * from './src/game/client/audio/mixer';
      export * from './src/game/client/audio/recordings';
      export * from './src/game/client/audio/registry';
    `, resolveDir: root },
    globalName: 'audio', bundle: true, format: 'iife', write: false,
  });
  await page.route('**/audio-verification.html', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto(origin + 'audio-verification.html');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const bank = await page.evaluate(async rate => {
    const { Mixer, registry, recordings, reflectionSeconds } = window.audio;
    const clips = new Map();
    const loader = new Mixer(new OfflineAudioContext(2, rate, rate), clips);
    const fallback = loader.prepare('carbine');
    if (!fallback.getChannelData(0).every(Number.isFinite)) throw Error('Invalid carbine fallback');
    const missing = await loader.loadRecordings();
    if (missing.length || clips.get('carbine') === fallback) throw Error('Sample loading failed ' + missing);
    const onsets = {};
    for (const cue of Object.keys(registry)) {
      const samples = loader.prepare(cue).getChannelData(0);
      let peak = 0;
      for (const value of samples) peak = Math.max(peak, Math.abs(value));
      if (!(peak > 0 && peak < 1)) throw Error('Bad decoded peak ' + cue + ' ' + peak);
      if (recordings.includes(cue)) {
        onsets[cue] = samples.findIndex(value => Math.abs(value) >= peak * 0.14) * 1000 / rate;
        if (onsets[cue] > 15) throw Error('Slow attack ' + cue);
      }
    }

    window.render = async (events, { wave = false, forward = [0, 0, -1], critical = false } = {}) => {
      const timeline = events.flatMap(([time, names, position, duration, gain = 1]) =>
        names.split(' ').map(cue => ({ cue, time, position, duration, gain }))).sort((a, b) => a.time - b.time);
      const seconds = Math.max(...timeline.map(({ time, cue, duration }) =>
        time + (registry[cue].loop ? duration : clips.get(cue).duration * 2 ** (registry[cue].cents / 1200))));
      const context = new OfflineAudioContext(2, Math.ceil((seconds + reflectionSeconds + 0.05) * rate), rate);
      const mixer = new Mixer(context, clips);
      const ear = [13, 5, -21];
      mixer.listen(ear, forward, [0, 1, 0]);
      mixer.lowHealth(critical);
      const stops = [];
      let started = 0;
      for (const { time, cue, position, duration, gain } of timeline) {
        while (stops.length && stops[0].end <= time) {
          const { voice, end } = stops.shift();
          voice.stop(end);
        }
        const placement = { gain, distance: position ? Math.hypot(...position) : 0,
          position: position?.map((value, index) => ear[index] + value) };
        const voice = mixer.play(cue, placement, time);
        if (!voice) continue;
        started++;
        if (registry[cue].loop) {
          stops.push({ voice, end: time + duration });
          stops.sort((a, b) => a.end - b.end);
        }
      }
      for (const { voice, end } of stops) voice.stop(end);
      const output = await context.startRendering();
      const pcm = new Int16Array(output.length * 2);
      let peak = 0, hash = 2166136261, tail = 0;
      const power = [0, 0];
      for (let channel = 0; channel < 2; channel++) {
        const samples = output.getChannelData(channel);
        for (let index = 0; index < samples.length; index++) {
          const value = samples[index];
          if (!Number.isFinite(value) || Math.abs(value) >= 0.97) throw Error('Bad mix at ' + index);
          peak = Math.max(peak, Math.abs(value));
          power[channel] += value ** 2;
          if (index > (seconds + 0.025) * rate) tail += value ** 2;
          pcm[2 * index + channel] = Math.round(value * 32767);
          hash = Math.imul(hash ^ pcm[2 * index + channel], 16777619);
        }
      }
      const rms = Math.sqrt((power[0] + power[1]) / pcm.length);
      const metrics = { started, peak, rms, power, hash, tail, maximum: mixer.maximumVoices, stolen: mixer.stolen };
      if (!wave) return metrics;
      let data = '';
      const bytes = new Uint8Array(pcm.buffer);
      for (let index = 0; index < bytes.length; index += 24576)
        data += btoa(String.fromCharCode(...bytes.subarray(index, index + 24576)));
      return { ...metrics, data };
    };
    return { onsets, cues: Object.keys(registry) };
  }, rate);
  const credits = readFileSync(join(root, 'public/audio/sfx/CREDITS.md'), 'utf8');
  const matrix = readFileSync(join(root, 'research/V8_SOUND_DESIGN_MATRIX.md'), 'utf8');
  assert.equal(bank.cues.length, 131);
  assert.equal(Object.keys(bank.onsets).length, 123);
  for (const cue of bank.cues) assert.ok(matrix.includes('| `' + cue + '` |'), cue);
  const sampleDirectory = join(root, 'dist/audio/sfx');
  const samples = readdirSync(sampleDirectory).filter(file => file.endsWith('.wav'));
  assert.deepEqual(samples.sort(), Object.keys(bank.onsets).map(cue => cue + '.wav').sort());
  const bytes = samples.reduce((sum, file) => sum + statSync(join(sampleDirectory, file)).size, 0);
  for (const file of samples) {
    const row = credits.split('\n').find(line => line.startsWith('| `' + file + '` |'));
    assert.ok(row, file);
    for (const id of row.split('|')[2].trim().split(', ')) assert.ok(credits.includes('/sounds/' + id + ')'), id);
  }
  console.log('PCM bytes', bytes);
  console.log('Decoded', Object.keys(bank.onsets).length, 'recordings, maximum onset ms', Math.max(...Object.values(bank.onsets)));
  const mixes = {};
  for (const [name, events] of Object.entries(showcases)) {
    const { data, ...metrics } = await page.evaluate(events => window.render(events, { wave: true }), events);
    assert.equal(metrics.started, events.reduce((total, event) => total + event[1].split(' ').length, 0), name);
    assert.ok(metrics.rms > 0.005, name);
    assert.ok(metrics.peak <= 10 ** (-1 / 20), name + ' exceeded -1 dBFS');
    writeWave(name, data);
    mixes[name] = metrics;
    console.log(name, 'peak', metrics.peak.toFixed(3), 'rms', metrics.rms.toFixed(3));
  }
  const test = await page.evaluate(async bearings => {
    const spatial = [];
    for (const at of bearings) spatial.push(await window.render([[0.1, 'carbine', at]]));
    const rotated = await window.render([[0.1, 'carbine', bearings[1]]], { forward: [0, 0, 1] });
    const concurrent = await window.render([[0.1, 'carbine', bearings[1]], [0.1, 'carbine'], [0.11, 'carbine']]);
    const near = await window.render([[0.1, 'carbine', [0, 0, -4]]]);
    const distant = await window.render([[0.1, 'carbine', [0, 0, -68]]]);
    const dry = [[0.1, 'hit'], [0.4, 'shieldBreak'], [0.9, 'airshot']];
    const foreground = await window.render(dry);
    const critical = await window.render(dry, { critical: true });
    const overload = await window.render([[0.1, Object.keys(window.audio.registry).join(' '), null, 0.65]]);
    const isolated = {};
    for (const cue of Object.keys(window.audio.registry)) isolated[cue] = await window.render([[0, cue, null, 0.8]]);
    return { spatial, rotated, concurrent, near, distant, foreground, critical, overload, isolated };
  }, bearings);
  console.log('Orbit channel energy', test.spatial.map(result => result.power));
  assert.equal(test.concurrent.started, 2);
  assert.equal(new Set(test.spatial.map(result => result.hash)).size, 5);
  const [, right, , left] = test.spatial.map(result => result.power);
  assert.ok(right[1] > right[0] * 1.5 && left[0] > left[1] * 1.5);
  assert.ok(test.rotated.power[0] > test.rotated.power[1] * 1.5);
  assert.ok(test.distant.rms < test.near.rms / 2 && test.distant.tail > 0 && test.near.tail === 0);
  assert.equal(test.foreground.hash, test.critical.hash);
  assert.equal(test.foreground.tail, 0);
  assert.equal(test.overload.maximum, 32);
  assert.ok(test.overload.stolen > 0);
  assert.equal(new Set(Object.values(test.isolated).map(result => result.hash)).size, 131);
  for (const [cue, result] of Object.entries(test.isolated)) assert.ok(result.peak > 0.01, cue);
  return { bank, bytes, mixes, test };
}

async function live(page, origin) {
  await page.addInitScript(() => {
    window.audit = { lockRequests: 0, decoded: 0, spatial: 0 };
    Element.prototype.requestPointerLock = async () => { window.audit.lockRequests++; };
    const decode = BaseAudioContext.prototype.decodeAudioData;
    BaseAudioContext.prototype.decodeAudioData = async function (...args) {
      const result = await decode.apply(this, args);
      window.audit.decoded++;
      return result;
    };
    const create = BaseAudioContext.prototype.createPanner;
    BaseAudioContext.prototype.createPanner = function () {
      const panner = create.call(this);
      queueMicrotask(() => {
        if (panner.panningModel === 'HRTF' && panner.distanceModel === 'inverse') window.audit.spatial++;
      });
      return panner;
    };
  });
  await page.goto(origin + '?inspect&nolock=1&backend=webgpu');
  await page.waitForFunction(() => window.rumble, null, { timeout: 120000 });
  await page.locator('nav[aria-label="Mode"] button', { hasText: 'SOLO' }).click();
  await page.locator('button.play').click();
  await page.waitForFunction(() => window.rumble.state().stage === 'play' && window.audit.decoded >= 123);
  await page.keyboard.press('Digit1');
  await page.waitForFunction(() => window.rumble.state().sounds.rocketDraw);
  await page.evaluate(() => window.rumble.controls.look(window.rumble.controls.yaw, -0.36));
  await page.mouse.click(640, 360);
  await page.waitForFunction(() => window.rumble.state().sounds.blastNear && window.audit.spatial > 0);
  await page.keyboard.press('Digit2');
  await page.waitForFunction(() => window.rumble.state().sounds.carbineDraw);
  await page.mouse.down();
  await page.waitForFunction(() => window.rumble.state().sounds.carbine >= 3);
  await page.mouse.up();
  const result = await page.evaluate(() => ({ ...window.audit, sounds: window.rumble.state().sounds }));
  assert.equal(result.lockRequests, 0);
  for (const cue of (carbine + ' ' + rocket).split(' ')) assert.ok(result.sounds[cue], cue);
  return result;
}

const server = await preview({ root, logLevel: 'error', preview: { host: '127.0.0.1', port: 0, strictPort: false } });
const report = { errors: [] };
let browser;
try {
  browser = await chromium.launch({ headless: true, channel: 'chromium',
    args: ['--mute-audio', '--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal', '--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()); });
  page.on('pageerror', error => report.errors.push(error.message));
  const origin = server.resolvedUrls.local[0];
  Object.assign(report, await offline(page, origin));
  report.live = await live(page, origin);
  console.log('Live game', report.live);
  assert.deepEqual(report.errors, []);
} finally {
  await browser?.close();
  server.httpServer.close();
  writeFileSync(join(directory, 'metrics.json'), JSON.stringify(report, null, 2));
  console.log('Console and page errors', report.errors);
}
