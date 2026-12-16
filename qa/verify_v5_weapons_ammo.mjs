#!/usr/bin/env node
// Proof of the six hand-free 1 cm hero weapons and their ordnance, in headless, muted Chromium.
//   node qa/verify_v5_weapons_ammo.mjs [--backend webgpu|webgl2] [--only <text>] [--timing-only]
// Serves src/game/client/weapons_proof.html through Vite, takes every shot the page lists (idle,
// firing and reload for each weapon, six ordnance close-ups, six hero studio views), writes each
// frame to artifacts/v6_weapons_frames/<backend>/, and composes two boards: the 24-frame street
// board artifacts/v6_weapons_proof.png and the 6-panel studio sheet
// artifacts/v6_weapons_hero_turntable.png (WebGPU names; other backends add a suffix). It then
// times the GPU on the Bell Exchange street with no weapon and with each weapon held.
// Fails on: any blue or violet glow pixel, any console or page error, any native pointer-lock
// request, any hand or arm part, a weapon lattice coarser than 1 cm, a held weapon that costs
// measurably more GPU time than none, or an ordnance sculpt whose size disagrees with its
// collision radius.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import codecs from 'playwright-core/lib/utilsBundle';
import { createServer } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const backendIndex = process.argv.indexOf('--backend');
const backend = backendIndex > 0 ? process.argv[backendIndex + 1] : 'webgpu';
// --only <text>[,<text>...]: take just the shots whose names contain one of the texts, for iteration. Skips the board.
const onlyIndex = process.argv.indexOf('--only');
const only = onlyIndex > 0 ? process.argv[onlyIndex + 1] : null;
const out = join(root, 'artifacts');
const suffix = backend === 'webgpu' ? '' : `_${backend}`;
const framesDirectory = join(out, 'v6_weapons_frames', backend);
mkdirSync(framesDirectory, { recursive: true });

const failures = [];
const check = (condition, message) => {
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${message}`);
  if (!condition) failures.push(message);
};

/** The neon metric of qa/measure_voxel_proofs.mjs: saturated, bright, blue-dominant pixels with hue 185 to 295 degrees. */
function neonPercent(file) {
  const { data, width, height } = codecs.PNG.sync.read(readFileSync(file));
  let neon = 0;
  for (let index = 0; index < width * height * 4; index += 4) {
    const red = data[index], green = data[index + 1], blue = data[index + 2];
    const peak = Math.max(red, green, blue);
    const delta = peak - Math.min(red, green, blue);
    if (peak >= 200 && delta > 0.65 * peak && peak === blue) {
      const hue = 240 + 60 * (red - green) / delta;
      if (hue >= 185 && hue <= 295) neon++;
    }
  }
  return { percent: (neon * 100) / (width * height), pixels: neon };
}

const server = await createServer({
  root,
  cacheDir: join(root, 'node_modules/.vite/weapons-proof'),
  logLevel: 'error',
  server: { port: 0, hmr: false, watch: null, strictPort: false, host: '127.0.0.1' },
});
await server.listen();
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;

const browser = await chromium.launch({
  headless: true,
  channel: 'chromium',
  args: ['--mute-audio', '--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'],
});
const consoleErrors = [];
const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
// On macOS the native pointer lock takes the real mouse, headless or not. Never let this test reach it.
await context.addInitScript(() => {
  window.blockedPointerLockRequests = 0;
  Element.prototype.requestPointerLock = () => {
    window.blockedPointerLockRequests++;
    return Promise.resolve();
  };
});
const page = await context.newPage();
page.setDefaultTimeout(120000);
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text());
});
page.on('pageerror', (error) => consoleErrors.push(error.stack ?? error.message));

let exitCode = 1;
try {
  await page.goto(`${origin}/src/game/client/weapons_proof.html?backend=${backend}`);
  const ready = await page.waitForFunction(() => window.__weaponsProofReady, null, { timeout: 180000 }).then(() => page.evaluate(() => window.__weaponsProofReady));
  if (ready !== true) throw new Error(`proof page failed to start: ${ready}`);
  const { shots: allShots, backend: activeBackend, facade } = await page.evaluate(() => ({ shots: window.__weaponsProof.shots, backend: window.__weaponsProof.backend, facade: window.__weaponsProof.probeFacade() }));
  // GPU frame time on the street, no weapon against each weapon held. Rounds interleave all of them and each
  // keeps its best round median, so a burst of load from other processes on the machine cannot fake a regression.
  const weaponIds = ['rocket_launcher', 'kinetic_carbine', 'thermal_cutter', 'frag_mortar', 'gravity_sling', 'portal_projector'];
  const measureGpu = async (rounds) => {
    const rows = [];
    for (let round = 0; round < rounds; round++)
      for (const weapon of [null, ...weaponIds]) {
        const row = await page.evaluate((id) => window.__weaponsProof.timing(id), weapon);
        rows.push({ ...row, round });
        console.log(`      GPU street round ${round} ${String(row.weapon ?? 'no weapon').padEnd(18)} median ${row.medianMs?.toFixed(3)} ms  p90 ${row.p90Ms?.toFixed(3)} ms`);
      }
    const best = new Map();
    for (const row of rows) {
      const key = row.weapon ?? 'none';
      if (row.medianMs !== null && (!best.has(key) || row.medianMs < best.get(key))) best.set(key, row.medianMs);
    }
    return { rows, best: Object.fromEntries(best) };
  };
  if (process.argv.includes('--timing-only')) {
    const { best } = await measureGpu(3);
    console.log(`best medians ${JSON.stringify(best)}`);
    throw new Error('--timing-only: timing run, no shots or board');
  }
  const shots = only ? allShots.filter((shot) => only.split(',').some((text) => shot.includes(text))) : allShots;
  console.log(`facade probe ${JSON.stringify(facade)}`);
  console.log(`backend ${activeBackend}, ${shots.length} shots`);

  const frames = {};
  let worstNeon = { percent: 0, name: '' };
  for (const shot of shots) {
    const info = await page.evaluate((name) => window.__weaponsProof.take(name), shot);
    const file = join(framesDirectory, `${shot.replace(':', '_')}.png`);
    await page.locator('#view').screenshot({ path: file });
    const neon = neonPercent(file);
    if (neon.percent >= worstNeon.percent) worstNeon = { ...neon, name: shot };
    frames[shot] = { file, neon, info };
    console.log(`      ${shot.padEnd(28)} neon ${neon.percent.toFixed(3)}%  meshes ${info.meshInstances}  ordnance ${JSON.stringify(info.ordnance)}${info.wallSpreadM !== undefined ? `  wall spread ${info.wallSpreadM.toFixed(3)} m at ${info.center.map((v) => v.toFixed(2))}` : ''}`);
  }
  check(worstNeon.pixels === 0, `blue or violet glow 0.000% in every frame (worst ${worstNeon.percent.toFixed(3)}%, ${worstNeon.pixels} px, ${worstNeon.name || 'none'})`);
  if (only) throw new Error(`--only ${only}: partial run, no audit or board`);

  const audit = await page.evaluate(() => window.__weaponsProof.audit());
  check(audit.warmPaletteOffenders.length === 0, `warm emissive palette: ${audit.warmPaletteOffenders.length} offenders`);
  check(audit.handParts.length === 0, `no hand, arm or finger parts in any viewmodel rig (${audit.partCount} parts across ${audit.rigs} rigs)`);
  for (const rig of audit.rigStats)
    check(rig.voxelSizeM <= 0.0100001 && rig.partVoxelSizes.every((size) => size <= 0.0100001),
      `${rig.id} sculpted at ${(rig.voxelSizeM * 100).toFixed(1)} cm: ${rig.parts} parts, ${rig.solidVoxels} solid voxels, ${rig.compositeMetres.map((m) => m.toFixed(2)).join(' x ')} m`);
  // Ordnance stays on the 1.5 cm collision lattice of src/sim/v4/ordnance_dimensions.ts.
  const voxel = 0.015;
  const near = (a, b) => Math.abs(a - b) <= voxel * 0.51;
  const { sizes, table, collisionRadius } = audit;
  check(near(sizes.rocket.radialHalfExtentM, collisionRadius.rocket) && near(sizes.rocket.metres[2], table.rocket.lengthM),
    `rocket sculpt ${sizes.rocket.metres.map((m) => m.toFixed(3)).join('x')} m, fin radius ${sizes.rocket.radialHalfExtentM.toFixed(4)} = swept radius ${collisionRadius.rocket}`);
  check(near(sizes.mortar_shell.radialHalfExtentM, collisionRadius.mortar_shell),
    `mortar shell radius ${sizes.mortar_shell.radialHalfExtentM.toFixed(4)} = swept radius ${collisionRadius.mortar_shell}`);
  check(sizes.breach_charge.boundingRadiusM <= table.breachCharge.hitRadiusM && sizes.breach_charge.boundingRadiusM > table.breachCharge.hitRadiusM - 0.03,
    `C4 brick bounding radius ${sizes.breach_charge.boundingRadiusM.toFixed(4)} fills defuse hit radius ${table.breachCharge.hitRadiusM}`);
  check(near(sizes.breach_charge.belowPivotM, table.breachCharge.surfaceStandoffM),
    `C4 back face ${sizes.breach_charge.belowPivotM.toFixed(4)} m below its centre = stick standoff ${table.breachCharge.surfaceStandoffM} m (flush on the wall)`);
  check(near(sizes.portal_disc.metres[0], table.portalDisc.diameterM), `portal disc ${sizes.portal_disc.metres[0].toFixed(3)} m = ${table.portalDisc.diameterM} m`);
  const aperture = table.portalAperture;
  for (const rim of ['portal_rim_a_3', 'portal_rim_b_3']) {
    const [width, height] = sizes[rim].metres;
    check(width / 2 >= aperture.halfWidthM && width / 2 <= aperture.halfWidthM + 0.15 && height / 2 >= aperture.halfHeightM && height / 2 <= aperture.halfHeightM + 0.15,
      `full ${rim} half size ${(width / 2).toFixed(3)} x ${(height / 2).toFixed(3)} m rings the ${aperture.halfWidthM} x ${aperture.halfHeightM} m oval aperture`);
  }
  check(near(sizes.carbine_tracer.metres[2], table.carbineTracer.lengthM), `carbine tracer ${sizes.carbine_tracer.metres[2].toFixed(3)} m = ${table.carbineTracer.lengthM} m`);
  // A real cost shows in every round; a load burst does not. Up to three passes of three rounds, each id
  // keeping its best median across all of them, before the budget is judged.
  const timings = { rows: [], best: {} };
  const worstOverNone = () => weaponIds.map((id) => ({ id, ms: timings.best[id] })).reduce((a, b) => (b.ms > a.ms ? b : a));
  for (let pass = 0; pass < 3; pass++) {
    const { rows, best } = await measureGpu(3);
    timings.rows.push(...rows.map((row) => ({ ...row, pass })));
    for (const [key, ms] of Object.entries(best)) timings.best[key] = Math.min(timings.best[key] ?? Infinity, ms);
    if (timings.best.none === undefined || worstOverNone().ms <= timings.best.none + 0.35) break;
  }
  if (timings.best.none !== undefined) {
    const reference = timings.best.none;
    const worst = worstOverNone();
    check(worst.ms <= reference + 0.35, `held weapon GPU cost, best interleaved round: worst ${worst.id} ${worst.ms.toFixed(3)} ms vs ${reference.toFixed(3)} ms with none (budget +0.35 ms)`);
  } else console.log('      GPU timer unavailable on this backend: timing skipped');
  writeFileSync(join(out, `v6_weapons_audit${suffix}.json`), JSON.stringify({ backend: activeBackend, frames, audit, timings }, null, 2));

  // Board: six weapon triptychs (idle | firing | reload) and six ordnance close-ups.
  const weapons = [...new Set(shots.filter((s) => !s.startsWith('ammo:') && !s.startsWith('hero:')).map((s) => s.split(':')[0]))];
  const ammo = shots.filter((s) => s.startsWith('ammo:'));
  const heroes = shots.filter((s) => s.startsWith('hero:'));
  const inline = (shot) => `data:image/png;base64,${readFileSync(frames[shot].file).toString('base64')}`;
  const board = await context.newPage();
  await board.setViewportSize({ width: 2640, height: 1840 });
  const panels = {
    weapons: weapons.map((id) => ({ title: id.replace('_', ' '), frames: ['idle', 'fire', 'reload'].map((phase) => inline(`${id}:${phase}`)) })),
    ammo: ammo.map((shot) => ({ title: shot.slice(5), frame: inline(shot) })),
  };
  await board.setContent(`<!doctype html><html><body style="margin:0;background:#16130f;font:600 22px/1.2 ui-monospace,Menlo,monospace;color:#e6d3a8">
    <div id="board" style="display:grid;grid-template-columns:repeat(2,1fr);gap:16px;padding:20px;width:2600px;box-sizing:border-box"></div></body></html>`);
  await board.evaluate(({ weapons, ammo }) => {
    const grid = document.getElementById('board');
    const caption = (text) => Object.assign(document.createElement('div'), { textContent: text, style: 'padding:6px 2px;text-transform:uppercase;letter-spacing:.08em' });
    const image = (src, width) => Object.assign(document.createElement('img'), { src, style: `width:${width}px;display:block` });
    for (const panel of weapons) {
      const cell = document.createElement('div');
      cell.append(caption(`${panel.title}  idle | firing | reload`));
      const row = Object.assign(document.createElement('div'), { style: 'display:flex;gap:4px' });
      for (const frame of panel.frames) row.append(image(frame, 421));
      cell.append(row);
      grid.append(cell);
    }
    const ammoGrid = Object.assign(document.createElement('div'), { style: 'grid-column:1 / span 2;display:grid;grid-template-columns:repeat(3,1fr);gap:16px' });
    for (const panel of ammo) {
      const cell = document.createElement('div');
      cell.append(caption(`ordnance  ${panel.title}`), image(panel.frame, 850));
      ammoGrid.append(cell);
    }
    grid.append(ammoGrid);
  }, panels);
  await board.waitForFunction(() => [...document.images].every((img) => img.complete && img.naturalWidth > 0));
  const boardFile = join(out, `v6_weapons_proof${suffix}.png`);
  await board.locator('#board').screenshot({ path: boardFile });
  const boardNeon = neonPercent(boardFile);
  check(boardNeon.pixels === 0, `board blue or violet glow ${boardNeon.percent.toFixed(3)}%`);
  console.log(`board ${boardFile}`);

  // Studio sheet: the six weapons at rest, three-quarter on, two columns of full 1280 x 720 frames.
  await board.setContent(`<!doctype html><html><body style="margin:0;background:#16130f;font:600 24px/1.2 ui-monospace,Menlo,monospace;color:#e6d3a8">
    <div id="sheet" style="display:grid;grid-template-columns:repeat(2,1280px);gap:16px;padding:20px;width:2616px;box-sizing:border-box"></div></body></html>`);
  await board.evaluate((panels) => {
    const sheet = document.getElementById('sheet');
    for (const panel of panels) {
      const cell = document.createElement('div');
      cell.append(Object.assign(document.createElement('div'), { textContent: panel.title, style: 'padding:6px 2px;text-transform:uppercase;letter-spacing:.08em' }));
      cell.append(Object.assign(document.createElement('img'), { src: panel.frame, style: 'width:1280px;display:block' }));
      sheet.append(cell);
    }
  }, heroes.map((shot) => ({ title: `${shot.slice(5).replace('_', ' ')}  1 cm hero lattice, rest pose`, frame: inline(shot) })));
  await board.waitForFunction(() => [...document.images].every((img) => img.complete && img.naturalWidth > 0));
  const sheetFile = join(out, `v6_weapons_hero_turntable${suffix}.png`);
  await board.locator('#sheet').screenshot({ path: sheetFile });
  const sheetNeon = neonPercent(sheetFile);
  check(sheetNeon.pixels === 0, `hero sheet blue or violet glow ${sheetNeon.percent.toFixed(3)}%`);
  console.log(`hero sheet ${sheetFile}`);

  const blocked = await page.evaluate(() => window.blockedPointerLockRequests);
  check(blocked === 0, `native pointer lock never requested (${blocked} stubbed requests)`);
  check(consoleErrors.length === 0, `console and page errors: ${consoleErrors.length}${consoleErrors.length ? `\n      ${consoleErrors.slice(0, 5).join('\n      ')}` : ''}`);
  exitCode = failures.length ? 1 : 0;
} catch (error) {
  console.error(error);
  if (consoleErrors.length) console.error(consoleErrors.slice(0, 10).join('\n'));
} finally {
  await browser.close();
  await server.close();
}
console.log(exitCode === 0 ? 'PASS verify_v5_weapons_ammo' : `FAIL verify_v5_weapons_ammo (${failures.length} failed)`);
process.exit(exitCode);
