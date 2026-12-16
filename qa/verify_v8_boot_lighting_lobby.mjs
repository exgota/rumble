// Run after npm run build. Build the reference from git in an isolated temporary directory.
// Each timed navigation gets a fresh browser. Screenshots and CPU sampling run separately.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import codecs from 'playwright-core/lib/utilsBundle';
import { build, preview } from 'vite';
import { startLocalMatchServer } from '../worker/local_server.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = join(root, 'artifacts/v8_boot_lighting_lobby');
mkdirSync(directory, { recursive: true });
const reference = '4e36cbed5c94f340f3bc63db5db0e593e3d17c9f';
const viewport = { width: 1280, height: 720 };
const results = [];
const errors = [];
function check(name, passed, detail = '') {
  results.push({ name, passed: Boolean(passed), detail });
  console.log(passed ? 'PASS' : 'FAIL', name, detail);
}

async function openBrowser(work) {
  const browser = await chromium.launch({ headless: true, channel: 'chromium',
    args: ['--mute-audio', '--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'] });
  try {
    const page = await browser.newPage({ viewport });
    page.setDefaultTimeout(45000);
    page.on('pageerror', error => errors.push(error.stack ?? error.message));
    page.on('console', message => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await page.addInitScript(() => {
      window.lockRequests = 0;
      Element.prototype.requestPointerLock = async () => { window.lockRequests++; };
      const deltas = [], tasks = [], phases = [];
      const collect = entries => {
        for (const { startTime, duration } of entries) tasks.push({ startTime, duration });
      };
      const observer = new PerformanceObserver(list => collect(list.getEntries()));
      observer.observe({ type: 'longtask', buffered: true });
      let previous;
      function sample() {
        const current = performance.now();
        if (previous !== undefined) deltas.push(current - previous);
        else window.firstFrame = current;
        previous = current;
        const phase = document.querySelector('.rumble-boot output')?.textContent;
        if (phase && phase !== phases.at(-1)) phases.push(phase);
        if (!window.rumble || document.querySelector('.rumble-boot')) return requestAnimationFrame(sample);
        collect(observer.takeRecords());
        observer.disconnect();
        window.bootReport = { deltas, tasks, phases, firstFrame: window.firstFrame, interactive: current,
          measures: performance.getEntriesByType('measure').map(({ name, duration }) => ({ name, duration })) };
      }
      requestAnimationFrame(sample);
    });
    const value = await work(page);
    if (await page.evaluate(() => window.lockRequests)) errors.push('Pointer lock requested');
    return value;
  } finally {
    await browser.close();
  }
}

async function timedNavigation(origin, backend, version) {
  return openBrowser(async page => {
    await page.goto(`${origin}?inspect&nolock=1&offline=1&backend=${backend}`);
    await page.waitForFunction(() => window.bootReport);
    const report = await page.evaluate(() => ({ ...window.bootReport, backend: window.rumble.state().backend,
      stats: window.rumble.stats() }));
    const frames = report.deltas.slice().sort((a, b) => a - b);
    const percentile = p => +frames[Math.ceil(frames.length * p) - 1].toFixed(2);
    const summary = { p50: percentile(0.5), p95: percentile(0.95), max: percentile(1),
      longTasks: report.tasks.length, longest: Math.max(0, ...report.tasks.map(task => task.duration)),
      firstFrame: +report.firstFrame.toFixed(2), interactive: +report.interactive.toFixed(2), frames: frames.length };
    console.log(version, backend, JSON.stringify(summary), report.tasks, report.measures);
    writeFileSync(join(directory, `${version}_${backend}.json`), JSON.stringify({ summary, ...report }, null, 2));
    check(`${version} ${backend} reached interactive lobby`, report.backend === backend && frames.length > 0);
    return summary;
  });
}

async function serve(folder, work) {
  const server = await preview({ root: folder, logLevel: 'error', preview: { host: '127.0.0.1', port: 0, strictPort: false } });
  try {
    return await work(server.resolvedUrls.local[0]);
  } finally {
    await server.close();
  }
}
const backends = ['webgpu', 'webgl2'];
async function measureReference() {
  const folder = mkdtempSync(join(directory, 'reference-'));
  try {
    const archive = execFileSync('git', ['archive', reference, 'src', 'public', 'index.html', 'vite.config.ts', 'package.json', 'tsconfig.json'],
      { cwd: root, maxBuffer: 64 * 1024 * 1024 });
    execFileSync('tar', ['-xf', '-', '-C', folder], { input: archive });
    await build({ root: folder, logLevel: 'error' });
    const timings = {};
    await serve(folder, async origin => {
      for (const backend of backends) timings[backend] = await timedNavigation(origin, backend, 'before');
    });
    return timings;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const views = [
  ['nob_hill', [39, 12.2, 44.8], [28, 16, 39], 69],
  ['bell_hall', [125, 12, 120], [96, 19, 88], 58],
  ['chinatown', [111, 18, 59], [96, 10, 35], 61],
  ['soma', [70, 12, 166], [96, 10, 138], 65],
  ['pier_8', [197, 16, 138], [163, 4, 99], 61],
];
const captures = [];
async function capture(page, name, survey = false) {
  const path = join(directory, name + '.png');
  const png = await page.screenshot({ path, style: survey ? '.rumble-lobby { visibility: hidden }' : '' });
  const { data, width, height } = codecs.PNG.sync.read(png);
  let neon = 0, black = 0, white = 0, warmth = 0;
  const histogram = new Uint32Array(256);
  for (let index = 0; index < data.length; index += 4) {
    const red = data[index], green = data[index + 1], blue = data[index + 2];
    const peak = Math.max(red, green, blue), low = Math.min(red, green, blue);
    const delta = peak - low;
    // Same hue and saturation bounds as verify_v7_portals_holes_cars.
    if (peak >= 200 && delta > 0.65 * peak && peak === blue) {
      const hue = 240 + (60 * (red - green)) / delta;
      if (hue >= 185 && hue <= 295) neon++;
    }
    if (!peak) black++;
    if (low === 255) white++;
    warmth += red - blue;
    histogram[Math.round(0.2126 * red + 0.7152 * green + 0.0722 * blue)]++;
  }
  const pixels = width * height;
  function percentile(fraction) {
    let total = 0;
    return histogram.findIndex(count => (total += count) >= pixels * fraction);
  }
  const report = { path, neon, black, white, redMinusBlue: +(warmth / pixels).toFixed(2), p01: percentile(.01), p99: percentile(.99) };
  captures.push(report);
  check(name + ' blue/violet', !neon, (100 * neon / pixels).toFixed(3) + '%');
  if (survey) check(name + ' warm with unclipped shadows and highlights',
    warmth > 0 && !black && !white && report.p01 > 0 && report.p99 < 255, JSON.stringify(report));
}

async function verifyLobby(origin, backend, matchServer) {
  await openBrowser(async page => {
    const prefix = backend + '_';
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    await page.goto(`${origin}?inspect&nolock=1&backend=${backend}&server=${encodeURIComponent(matchServer.url)}`);
    await page.locator(".rumble-boot output", { hasText: "Building 6.67 cm Voxels" }).waitFor();
    await page.waitForTimeout(950);
    await capture(page, prefix + 'boot');
    await page.waitForFunction(() => window.bootReport && window.rumble.state().matchServer);
    const phases = await page.evaluate(() => window.bootReport.phases);
    check(prefix + 'boot phases', phases.join('|') === 'Downloading San Francisco|Building 6.67 cm Voxels|Warming GPU Shaders|Ready', phases);
    check(prefix + 'default golden hour', await page.evaluate(() =>
      window.rumble.renderer.weatherPhase === 0.72 && document.querySelector('#rumble-weather').value === '0.72'));
    await capture(page, prefix + 'lobby');
    for (const [name, ...pose] of views) {
      await page.evaluate(args => window.rumble.surveyView(...args), pose);
      await page.evaluate(async () => { for (let frame = 0; frame < 24; frame++) await new Promise(requestAnimationFrame); });
      await capture(page, prefix + name, true);
    }
    await page.evaluate(() => window.rumble.surveyView(null));
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    for (const [name, phase] of [['Noon', 0], ['Fog', 1], ['Golden hour', .72]]) {
      await page.getByRole('button', { name: name.toUpperCase(), exact: true }).click();
      check(prefix + name, await page.evaluate(() => window.rumble.renderer.weatherPhase) === phase);
    }
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Copy private duel link' }).click();
    await page.locator('.rumble-lobby output', { hasText: 'LINK COPIED' }).waitFor();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    const room = new URL(copied).searchParams.get('duel');
    check(prefix + 'private link', /^[A-Z2-9]{4}$/.test(room) && copied === origin + '?duel=' + room, copied);
    await page.waitForFunction(code => window.rumble.state().online?.room === 'duel-' + code, room);
    await capture(page, prefix + 'duel');
    await page.waitForTimeout(6050);
    check(prefix + 'host can still wait', await page.evaluate(() => window.rumble.state().stage === 'menu' &&
      !document.querySelector('.matching').hidden && !document.querySelector('.fallback').hidden));
    await page.getByRole('button', { name: 'Cancel' }).click();

    async function play(mode, online) {
      await page.getByRole('button', { name: mode, exact: true }).click();
      await page.evaluate(() => {
        document.querySelector('button.play').addEventListener('click', () => {
          window.started = performance.now();
          const measure = () => {
            const state = window.rumble.state();
            if (state.stage === 'play' && state.phase === 'live') window.liveAfter = performance.now() - window.started;
            else requestAnimationFrame(measure);
          };
          requestAnimationFrame(measure);
        }, { once: true });
      });
      await page.locator('button.play').click();
      if (online) await page.waitForFunction(() => window.rumble.state().online?.room && !window.rumble.state().online.code);
      await page.waitForFunction(() => window.liveAfter, null, { timeout: 10000 });
      const state = await page.evaluate(() => ({
        elapsed: window.liveAfter, state: window.rumble.state(), weather: window.rumble.renderer.weatherPhase,
        bots: window.rumble.simulation().players.filter(player => player.isBot).length,
        notice: document.querySelector('.match-notice').innerText, queue: !!document.querySelector('.matching').getClientRects().length,
        position: [...window.rumble.simulation().players[0].mover.position],
      }));
      check(prefix + mode + ' automatic live bot match', state.elapsed <= 7000 && (!online || state.elapsed >= 5500) &&
        !state.queue && !state.state.online && state.state.mode === mode.toLowerCase() && state.weather === 0.72 &&
        state.bots === (mode === '1V1' ? 1 : 3) && state.notice.includes('BOT MATCH'), JSON.stringify(state));
      await page.keyboard.down('w');
      await page.waitForTimeout(350);
      await page.keyboard.up('w');
      const end = await page.evaluate(() => window.rumble.simulation().players[0].mover.position);
      check(prefix + mode + ' movement', Math.hypot(end[0] - state.position[0], end[2] - state.position[2]) > .1);
      await capture(page, prefix + mode.toLowerCase());
    }
    await play('1V1', true);
    await page.goto(`${origin}?inspect&nolock=1&offline=1&backend=${backend}`);
    await page.waitForFunction(() => window.bootReport);
    await play('2V2', false);
  });
}

const before = await measureReference();
const after = {};
const matchServer = await startLocalMatchServer({ port: 0 });
try {
  await serve(root, async origin => {
    for (const backend of backends) {
      after[backend] = await timedNavigation(origin, backend, 'after');
      const baseline = before[backend], current = after[backend];
      check(backend + ' p95, worst frame and longest stall reduced', current.p95 < baseline.p95 &&
        current.max < baseline.max && current.longest < baseline.longest);
      const stats = version => JSON.parse(readFileSync(join(directory, version + '_' + backend + '.json'))).stats;
      const original = stats('before'), updated = stats('after');
      check(backend + ' geometry preserved', ['solidVoxels', 'allocatedChunks', 'quads', 'fineVolumes', 'fineVoxels', 'fineQuads', 'fineTemplates']
        .every(key => original[key] === updated[key]));
    }
    for (const backend of backends) {
      try { await verifyLobby(origin, backend, matchServer); }
      catch (error) { check(backend + ' completes', false, error.stack); }
    }
  });
} finally {
  await matchServer.close();
  check('zero browser errors or pointer lock requests', errors.length === 0, errors);
  writeFileSync(join(directory, 'report.json'), JSON.stringify({ results, before, after, captures }, null, 2));
}
const passed = results.filter(result => result.passed).length;
console.log(`${passed}/${results.length} checks passed. Proofs in ${directory}`);
if (passed !== results.length) process.exitCode = 1;
