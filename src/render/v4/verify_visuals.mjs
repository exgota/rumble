#!/usr/bin/env node
// Rumble v4 visual + GPU verification harness.
//
// Serves the repo through Vite, drives the v4 proof page in Playwright Chromium on the real GPU
// (Apple Metal WebGPU, or ANGLE Metal WebGL2 with --backend webgl2), renders every proof shot at
// 1280x720 after temporal GI convergence, writes individual PNGs plus a labelled contact sheet,
// measures frame time (rAF interval, GPU-bound, timestamp-query GPU time), and records backend,
// voxel count, chunk rebuild time and occupancy update time.
//
// Usage (wrap GPU runs with the slot limiter):
//   /Users/exgota/.t3/projects/rumble/run_slot -- node src/render/v4/verify_visuals.mjs [options]
// Options:
//   --scene sf|smoke        proof scene (default sf)
//   --backend webgpu|webgl2 force backend (default: auto, WebGPU first)
//   --shots a,b,c           subset of shot names (default all, in scene order)
//   --out <dir>             output directory (default artifacts/v4_proof)
//   --board <file>          contact sheet path (default artifacts/v4_voxel_proof_board.jpg)
//   --settle <n>            override settle frame count
//   --perf-frames <n>       frames for perf measurement (default 240; 0 skips)
//   --motion                also capture a 2 s descent and Control to Golden to Control weather sweep
//   --measure-memory        count explicitly created WebGPU buffers and textures
//   --source-root <path>    serve an archived revision for a controlled comparison
//   --verify-mesh           compare all final live meshes and occupancy against a full synchronous rebuild
//   --generate-city         compare against the procedural city instead of the bundled stream
//   --quality <name>        desktop-ultra | laptop-high | mobile-webgl2
//   --dynamic [--target ms] enable GPU-driven resolution scaling
//   --scale <fraction>      internal pixels per output pixel along each axis
//   --profile-frames <n>    independent pass timing replays (default 24, 0 for live timestamps only)
//   --width/--height <n>    output resolution, defaults to 1280 by 720
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { chromium } = await import(path.join(repoRoot, 'node_modules/playwright/index.mjs'));
const { createServer } = await import(path.join(repoRoot, 'node_modules/vite/dist/node/index.js'));

function parseArgs(argv) {
  const o = { scene: 'sf', backend: '', shots: null, out: path.join(repoRoot, 'artifacts/v4_proof'), board: path.join(repoRoot, 'artifacts/v4_voxel_proof_board.jpg'), settle: 0, perfFrames: 240, width: 1280, height: 720, profile: 24, scale: null, motion: false, dynamic: false, target: null, quality: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--scene') o.scene = next();
    else if (a === '--backend') o.backend = next();
    else if (a === '--shots') o.shots = next().split(',');
    else if (a === '--out') o.out = path.resolve(next());
    else if (a === '--board') o.board = path.resolve(next());
    else if (a === '--settle') o.settle = Number(next());
    else if (a === '--perf-frames') o.perfFrames = Number(next());
    else if (a === '--profile-frames') o.profile = Number(next());
    else if (a === '--measure-memory') o.memory = true;
    else if (a === '--source-root') o.source = path.resolve(next());
    else if (a === '--verify-mesh') o.verifyMesh = true;
    else if (a === '--generate-city') o.generate = true;
    else if (a === '--quality') o.quality = next();
    else if (a === '--dynamic') o.dynamic = true;
    else if (a === '--target') o.target = Number(next());
    else if (a === '--motion') o.motion = true;
    else if (a === '--scale') o.scale = Number(next());
    else if (a === '--width') o.width = Number(next());
    else if (a === '--height') o.height = Number(next());
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

const opts = parseArgs(process.argv.slice(2));
const log = (...m) => console.log('[v4-visuals]', ...m);
mkdirSync(opts.out, { recursive: true });

// Cross-origin isolation (COOP + COEP) lifts Chromium's coarse 100 us performance.now() clamp, so
// sub-millisecond chunk-rebuild and occupancy-update timings are measured, not quantised.
const server = await createServer({
  root: opts.source ?? repoRoot,
  cacheDir: path.join(repoRoot, 'node_modules/.vite/voxel-proof'),
  logLevel: 'error',
  server: {
    port: 0, hmr: false, watch: null,
    strictPort: false,
    host: '127.0.0.1',
    headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
  },
});
await server.listen();
const address = server.httpServer.address();
const origin = `http://127.0.0.1:${address.port}`;
log('vite at', origin);

const browser = await chromium.launch({
  headless: true,
  channel: 'chromium',
  args: [
    '--mute-audio',
    '--enable-unsafe-webgpu',
    '--enable-gpu',
    '--ignore-gpu-blocklist',
    '--use-angle=metal',
    '--enable-features=WebGPUDeveloperFeatures',
    '--disable-gpu-vsync',
    '--disable-frame-rate-limit',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
  ],
});
const context = await browser.newContext({ viewport: { width: opts.width, height: opts.height }, deviceScaleFactor: 1 });
const page = await context.newPage();
if (opts.memory) await page.addInitScript(() => {
  // Track explicit API allocations, not driver padding, compositor surfaces,
  // implicit pipeline caches, deferred reclamation, or physical residency.
  const allocations = new WeakMap();
  const totals = { buffers: 0, textures: 0, peak: 0, active: 0, formats: {} };
  window.__voxelAllocations = totals;
  const bytesPerPixel = { rgba8unorm: 4, bgra8unorm: 4, rgba16float: 8, rg16float: 4, r32float: 4, r32uint: 4,
    depth32float: 4, depth16unorm: 2, rg8unorm: 2, r8unorm: 1, rgb10a2unorm: 4, rgba8uint: 4, rg32uint: 8 };
  if (!window.GPUDevice) return;
  for (const [method, category, type] of [['createTexture', 'textures', GPUTexture], ['createBuffer', 'buffers', GPUBuffer]]) {
    const create = GPUDevice.prototype[method];
    const destroy = type.prototype.destroy;
    GPUDevice.prototype[method] = function (descriptor) {
      const resource = create.call(this, descriptor);
      const format = resource.format ?? 'buffer';
      let bytes = resource.size;
      if (category === 'textures') {
        if (!bytesPerPixel[format] || resource.mipLevelCount !== 1) throw new Error('Unhandled allocation format ' + format);
        bytes = resource.width * resource.height * resource.depthOrArrayLayers * resource.sampleCount * bytesPerPixel[format];
      }
      allocations.set(resource, { format, bytes });
      totals[category] += bytes;
      totals.formats[format] = (totals.formats[format] ?? 0) + bytes;
      totals.active += bytes;
      totals.peak = Math.max(totals.active, totals.peak);
      return resource;
    };
    type.prototype.destroy = function () {
      destroy.call(this);
      const item = allocations.get(this);
      if (!item) return;
      totals[category] -= item.bytes;
      totals.formats[item.format] -= item.bytes;
      totals.active -= item.bytes;
      allocations.delete(this);
    };
  }
});
const consoleErrors = [];
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') consoleErrors.push(`${m.type()}: ${m.text()}`);
  if (m.type() === 'error') console.log('  [page error]', m.text());
});
page.on('pageerror', (e) => {
  consoleErrors.push(`pageerror: ${e.message}`);
  console.log('  [pageerror]', e.message);
});

const query = new URLSearchParams({ scene: opts.scene, w: String(opts.width), h: String(opts.height) });
query.set('profile', String(opts.profile));
if (opts.scale !== null) query.set('scale', String(opts.scale));
if (opts.generate) query.set('generate', '1');
if (opts.quality) query.set('quality', opts.quality);
if (opts.dynamic) query.set('dynamic', '1');
if (opts.target !== null) query.set('target', String(opts.target));
if (opts.backend) query.set('backend', opts.backend);
const url = `${origin}/src/render/v4/proof.html?${query}`;
log('open', url);
const bootT0 = Date.now();
await page.goto(url);
await page.waitForFunction(() => window.__rumbleV4Ready || window.__rumbleV4Error, null, { timeout: 600000, polling: 15 });
const bootError = await page.evaluate(() => window.__rumbleV4Error ?? null);
if (bootError) {
  log('BOOT FAILED:', bootError);
  await browser.close();
  await server.close();
  process.exit(2);
}
const bootMs = Date.now() - bootT0;
const meta = await page.evaluate(() => ({ backend: window.__rumbleV4.backend, shots: window.__rumbleV4.shotNames, titles: window.__rumbleV4.shotTitles, buildMs: window.__rumbleV4.buildMs, info: window.__rumbleV4.sceneInfo, stats: window.__rumbleV4.stats(), glowAudit: window.__rumbleV4.glowAudit(), albedoAudit: window.__rumbleV4.albedoAudit() }));
log(`backend=${meta.backend} boot=${bootMs}ms sceneBuild=${meta.buildMs.toFixed(0)}ms voxels=${meta.stats.solidVoxels} chunks=${meta.stats.allocatedChunks} quads=${meta.stats.quads}`);
const gpuInfo = await page.evaluate(async () => {
  const out = { webgpu: 'gpu' in navigator };
  if (navigator.gpu) {
    const a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    out.adapter = a ? { vendor: a.info?.vendor, architecture: a.info?.architecture, description: a.info?.description } : null;
  }
  const gl = document.createElement('canvas').getContext('webgl2');
  if (gl) {
    const d = gl.getExtension('WEBGL_debug_renderer_info');
    out.webgl2Renderer = gl.getParameter(d ? d.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
  }
  return out;
});
log('gpu', JSON.stringify(gpuInfo));

const shots = opts.shots ?? meta.shots;
const results = [];
for (const name of shots) {
  const t0 = Date.now();
  const prep = await page.evaluate((n) => window.__rumbleV4.prepareShot(n), name);
  const settle = opts.settle || prep.settleFrames;
  const timing = await page.evaluate((n) => window.__rumbleV4.renderFrames(n, 0), settle);
  const file = path.join(opts.out, `${name}.png`);
  await page.locator('#view').screenshot({ path: file });
  const stats = await page.evaluate(() => window.__rumbleV4.stats());
  results.push({ name, title: meta.titles[name], file, settleFrames: settle, ms: Date.now() - t0, info: prep.info, timing, stats });
  log(`shot ${name}: gpu p50 ${timing.gpuTimestampP50?.toFixed(3) ?? "n/a"} ms, ${timing.sampleCount} samples -> ${file}`);
}

let perf = null;
let gpuBound = null;
if (opts.perfFrames > 0) {
  perf = await page.evaluate((n) => window.__rumbleV4.measurePerf(n), opts.perfFrames);
  gpuBound = await page.evaluate((n) => window.__rumbleV4.measureGpuBound(n), Math.min(120, opts.perfFrames));
  log('perf', JSON.stringify(perf), 'gpuBound', JSON.stringify({ ...gpuBound, passes: undefined, samples: undefined, scales: undefined }));
}
const finalStats = await page.evaluate(() => window.__rumbleV4.stats());
const gpuAllocations = await page.evaluate(() => window.__voxelAllocations);
if (gpuAllocations) log('WebGPU allocations', gpuAllocations);
// Deliberately outside timed frames. Compare the actual live world after edits
// against fresh meshing and occupancy generation, including the edges of holes.
const meshVerification = opts.verifyMesh ? await page.evaluate(async () => {
  const { renderer } = window.__rumbleV4;
  await renderer.finishMeshing();
  const { meshWorldChunk } = await import('/src/voxel/mesher.ts');
  const { VoxelOccupancyGrid, SLOT_WORDS } = await import('/src/voxel/occupancy.ts');
  const reference = new VoxelOccupancyGrid(renderer.world.allocatedChunkCount);
  reference.buildAll(renderer.world);
  const actual = renderer.occupancy;
  let count = 0, quads = 0;
  const mismatch = [];
  for (let i = 0; i < reference.table.length; i++) {
    const a = reference.table[i], b = actual.table[i];
    const mesh = renderer.meshes.chunkMeshes.get(i);
    if (!a && !b && !mesh) continue;
    const words = meshWorldChunk(renderer.world, i);
    if ((mesh?.length ?? 0) !== words.length || words.some((word, j) => word !== mesh[j])) mismatch.push({ i, issue: 'mesh' });
    if (Boolean(a) !== Boolean(b) || reference.chunkAlbedo[i] !== actual.chunkAlbedo[i]) mismatch.push({ i, issue: 'slot' });
    if (a && b) for (let j = 0; j < SLOT_WORDS; j++) {
      if (reference.pool[(a - 1) * SLOT_WORDS + j] !== actual.pool[(b - 1) * SLOT_WORDS + j]) { mismatch.push({ i, issue: 'occupancy' }); break; }
    }
    quads += words.length / 8;
    count++;
  }
  if (reference.skyline.some((word, j) => word !== actual.skyline[j])) mismatch.push({ issue: 'skyline' });
  return { count, quads, errors: mismatch.length, examples: mismatch.slice(0, 10) };
}) : undefined;
if (meshVerification) log('mesh audit', meshVerification);
const sequences = {};
if (opts.motion) for (const mode of ['downhill', 'weather']) {
  const samples = [], frames = [];
  for (let stop = 0; stop <= 120; stop += 15) {
    const start = Math.max(0, stop - 14);
    samples.push(...await page.evaluate(({ mode, start, stop }) => window.__rumbleV4.sequence(mode, start, stop), { mode, start, stop }));
    const file = path.join(opts.out, `${mode}_${String(stop).padStart(3, '0')}.png`);
    await page.locator('#view').screenshot({ path: file });
    frames.push(file);
  }
  const peakStep = Math.max(...samples.slice(1).map((sample, i) => Math.abs(sample.luma - samples[i].luma)));
  const coolHighlights = samples.reduce((total, sample) => total + sample.neon, 0);
  sequences[mode] = { samples, peakStep, coolHighlights, frames };
  log(mode, { peakStep, coolHighlights });
}

// ---- contact sheet (composited in-page) ----
// Board order follows the shot number in the name (shotN_...), not the render order: shots that
// carve the world render last so the earlier views see the intact city.
const shotNumber = (name, i) => Number(/^shot(\d+)_/.exec(name)?.[1] ?? i + 1);
const tiles = results
  .map((r, i) => ({ n: shotNumber(r.name, i), title: r.title, data: `data:image/png;base64,${readFileSync(r.file).toString('base64')}` }))
  .sort((a, b) => a.n - b.n);
const fmt = (v, d = 1) => (typeof v === 'number' ? v.toFixed(d) : 'n/a');
const crater = results.find((r) => r.info?.occupancyUpdateMs !== undefined)?.info;
const destruction = results.find((r) => r.info?.blastTimings)?.info?.blastTimings;
const footer = [
  `${meta.backend} on ${gpuInfo.adapter?.vendor ?? ''} ${gpuInfo.adapter?.architecture ?? ''} | ${meta.stats.solidVoxels.toLocaleString('en-US')} voxels @ 0.20 m, ${meta.stats.allocatedChunks.toLocaleString('en-US')} chunks, ${meta.stats.quads.toLocaleString('en-US')} quads`,
  `GPU-bound frame p50 ${fmt(gpuBound?.p50)} ms / p95 ${fmt(gpuBound?.p95)} ms | GPU timestamp p50 ${fmt(gpuBound?.gpuTimestampP50)} ms`,
  destruction
    ? `${destruction.blasts} blasts: main-thread mesh p50 ${fmt(destruction.mainMeshMsP50, 2)} / p95 ${fmt(destruction.mainMeshMsP95, 2)} ms, occupancy update p50 ${fmt(destruction.occupancyMsP50, 3)} / p95 ${fmt(destruction.occupancyMsP95, 3)} ms`
    : crater
      ? `crater: ${crater.voxelsRemoved} voxels carved, mesh submission ${fmt(crater.chunkRebuildMs, 2)} ms, occupancy update ${fmt(crater.occupancyUpdateMs, 3)} ms`
      : '',
].filter(Boolean).join('    ');
const sheetPage = await context.newPage();
await sheetPage.goto('about:blank');
const renderBoard = (tiles, header, footer, tileWidth) => sheetPage.evaluate(async ({ tiles, header, footer, tileWidth }) => {
  const cols = Math.min(3, tiles.length);
  const tw = tileWidth;
  const th = Math.round(tw * 9 / 16);
  const label = 46;
  const rows = Math.ceil(tiles.length / cols);
  const c = document.createElement('canvas');
  c.width = cols * tw;
  c.height = rows * (th + label) + 70 + 52;
  const g = c.getContext('2d');
  g.fillStyle = '#16171a';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#e6d3ae';
  g.font = '600 34px ui-sans-serif, system-ui, sans-serif';
  g.fillText(header, 24, 48);
  for (let i = 0; i < tiles.length; i++) {
    const img = new Image();
    img.src = tiles[i].data;
    await img.decode();
    const x = (i % cols) * tw;
    const y = 70 + Math.floor(i / cols) * (th + label);
    g.drawImage(img, x, y + label, tw, th);
    g.fillStyle = '#c9b38a';
    g.font = '500 24px ui-sans-serif, system-ui, sans-serif';
    g.fillText(`${tiles[i].n}  ${tiles[i].title}`, x + 18, y + 32);
  }
  g.fillStyle = '#8f8a80';
  g.font = '500 22px ui-monospace, monospace';
  g.fillText(footer, 24, c.height - 20);
  return c.toDataURL('image/jpeg', 0.9).split(',')[1];
}, { tiles, header, footer, tileWidth });
const jpgBase64 = await renderBoard(tiles, `RUMBLE v4   /   ${meta.backend}   /   ${(finalStats.internalSize ?? [opts.width, opts.height]).join(' × ')} to ${(finalStats.outputSize ?? [opts.width, opts.height]).join(' × ')}`, footer, 1280);
for (const [mode, sequence] of Object.entries(sequences)) {
  const frames = sequence.frames.map((file, i) => ({
    n: i * 15,
    title: `${(i * 0.25).toFixed(2)} s    phase ${sequence.samples[i * 15].phase.toFixed(3)}`,
    data: `data:image/png;base64,${readFileSync(file).toString('base64')}`,
  }));
  const board = await renderBoard(frames, `RUMBLE   /   ${meta.backend}   /   ${mode}`, 'Every 15th frame at 60 fixed simulation steps per second', 800);
  writeFileSync(path.join(opts.out, mode + '.jpg'), Buffer.from(board, 'base64'));
}
mkdirSync(path.dirname(opts.board), { recursive: true });
writeFileSync(opts.board, Buffer.from(jpgBase64, 'base64'));
log('board', opts.board);

const metrics = {
  generatedAt: new Date().toISOString(),
  url,
  chromium: browser.version(),
  gpu: gpuInfo,
  gpuAllocations,
  backend: meta.backend,
  backendDescription: finalStats.backendDescription,
  bootMs,
  firstFrameMs: results[0]?.timing.firstFrameMs,
  sceneBuildMs: meta.buildMs,
  sceneInfo: meta.info,
  voxels: meta.stats.solidVoxels,
  allocatedChunks: meta.stats.allocatedChunks,
  quads: meta.stats.quads,
  occupancyBytes: meta.stats.occupancyBytes,
  initialMeshMs: meta.stats.initialMeshMs,
  initialOccupancyMs: meta.stats.initialOccupancyMs,
  glowAuditOffenders: meta.glowAudit,
  albedoAudit: meta.albedoAudit,
  perf,
  gpuBound,
  finalStats,
  shots: results.map(({ name, title, file, settleFrames, ms, info, timing, stats }) => ({ name, title, file, settleFrames, ms, info, timing, stats, chunkRebuildMs: stats.lastChunkRebuildMs, chunksRebuilt: stats.lastChunksRebuilt, occupancyUpdateMs: stats.lastOccupancyUpdateMs, occupancyChunks: stats.lastOccupancyChunks })),
  sequences,
  meshVerification,
  consoleErrors,
};
writeFileSync(path.join(opts.out, 'metrics.json'), JSON.stringify(metrics, null, 2));
log('metrics', path.join(opts.out, 'metrics.json'));
await browser.close();
await server.close();

if (meshVerification?.errors || consoleErrors.some((entry) => !entry.startsWith('warning:')) || meta.glowAudit.length || (opts.backend && opts.backend !== meta.backend)) process.exitCode = 1;
