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
//   --live                  confirm automatic rendering before the controlled captures
//   --impact                open a crater in the live street and follow for four seconds
//   --record                also encode every sequence frame to silent H.264 using ffmpeg
//   --motion                also capture a 2 s descent and Control to Golden to Control weather sweep
//   --measure-memory        count explicitly created WebGPU buffers and textures
//   --source-root <path>    serve an archived revision for a controlled comparison
//   --exercise-lifecycle    repeat edits, change size and verify mesh catch-up
//   --compare <directory>   render a reference, baseline and current comparison board
//   --architecture          write architecture_closeups.png: facade and lantern crops against VisDev 1
//                           (and the --compare baseline) from the captured shot 1
//   --fine-edit             cut the fine facade and lamp volumes outside all timing, check what changed
//   --verify-mesh           compare all final live meshes and occupancy against a full synchronous rebuild
//   --generate-city         compare against the procedural city instead of the bundled stream
//   --quality <name>        desktop-ultra | laptop-high | mobile-webgl2
//   --dynamic [--target ms] enable GPU-driven resolution scaling
//   --scale <fraction>      internal pixels per output pixel along each axis
//   --profile-frames <n>    independent pass timing replays (default 24, 0 for live timestamps only)
//   --width/--height <n>    output resolution, defaults to 1280 by 720
import { existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { chromium } = await import(path.join(repoRoot, 'node_modules/playwright/index.mjs'));
const { createServer } = await import(path.join(repoRoot, 'node_modules/vite/dist/node/index.js'));
const { auditFineEdits, captureCloseUpSheet, countFineVolumes } = await import(path.join(repoRoot, 'qa/architecture_audit.mjs'));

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
    else if (a === '--exercise-lifecycle') { o.lifecycle = true; o.verifyMesh = true; }
    else if (a === '--compare') o.compare = path.resolve(next());
    else if (a === '--verify-mesh') o.verifyMesh = true;
    else if (a === '--architecture') o.architecture = true;
    else if (a === '--fine-edit') o.fineEdit = true;
    else if (a === '--generate-city') o.generate = true;
    else if (a === '--quality') o.quality = next();
    else if (a === '--dynamic') o.dynamic = true;
    else if (a === '--target') o.target = Number(next());
    else if (a === '--live') o.live = true;
    else if (a === '--impact') o.impact = true;
    else if (a === '--record') o.record = true;
    else if (a === '--motion') o.motion = true;
    else if (a === '--scale') o.scale = Number(next());
    else if (a === '--width') o.width = Number(next());
    else if (a === '--height') o.height = Number(next());
    else throw new Error(`unknown argument ${a}`);
  }
  if (o.backend && !['webgpu', 'webgl2'].includes(o.backend)) throw new Error('Expected --backend webgpu or webgl2');
  if ((o.architecture || o.fineEdit) && o.scene !== 'sf') throw new Error('--architecture and --fine-edit require the sf scene');
  if (o.architecture && o.shots && !o.shots.some((name) => name.startsWith('shot1_'))) throw new Error('--architecture requires shot 1');
  if (o.architecture && o.compare && !existsSync(path.join(o.compare, 'shot1_upper_california_golden.png')))
    throw new Error('--architecture found no shot 1 in the --compare directory');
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
        if (!bytesPerPixel[format]) throw new Error('Unhandled allocation format ' + format);
        bytes = 0;
        for (let level = 0; level < resource.mipLevelCount; level++) {
          const width = Math.max(1, resource.width >> level), height = Math.max(1, resource.height >> level);
          const layers = resource.dimension === '3d' ? Math.max(1, resource.depthOrArrayLayers >> level) : resource.depthOrArrayLayers;
          bytes += width * height * layers * resource.sampleCount * bytesPerPixel[format];
        }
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
if (!opts.live) query.set('profile', String(opts.profile));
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
if (opts.live) {
  await page.waitForFunction(() => window.__rumbleV4.stats().framesSubmitted >= 16);
  await page.screenshot({ path: path.join(opts.out, 'live.png') });
}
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
const lifecycle = opts.lifecycle ? await page.evaluate(async () => {
  const { renderer } = window.__rumbleV4;
  const world = renderer.world;
  const initial = renderer.stats();
  const x = 480, z = 896, y = world.columnTop(x, z);
  if (y < 0) throw new Error('No surface for repeated edit audit');
  const material = world.get(x, y, z);
  for (let i = 0; i < 12; i++) {
    world.set(x, y, z, i % 2 === 0 ? 0 : material);
    renderer.syncWorld();
  }
  await renderer.finishMeshing();
  const sizes = [];
  for (const [width, height] of [[941, 529], [960, 540], initial.outputSize]) {
    renderer.resize(width, height);
    for (let i = 0; i < 3; i++) { renderer.render(); await renderer.finish(); }
    const result = renderer.stats();
    if (result.outputSize[0] !== width || result.outputSize[1] !== height) throw new Error('Canvas size drift');
    sizes.push({ output: result.outputSize, internal: result.internalSize });
  }
  const completed = renderer.stats();
  if (initial.quads !== completed.quads || initial.solidVoxels !== completed.solidVoxels || completed.meshQueue?.pending) throw new Error('Edit sequence did not restore the world');
  return { sizes, edits: 12, meshQueue: completed.meshQueue };
}) : undefined;
const sequences = {};
const modes = [...(opts.motion ? ['downhill', 'weather'] : []), ...(opts.impact ? ['impact'] : [])];
for (const mode of modes) {
  const samples = [], frames = [];
  const duration = mode === 'impact' ? 240 : 120;
  const movie = opts.record ? path.join(opts.out, mode + '.mp4') : undefined;
  const encoder = movie ? spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe',
    '-framerate', '60', '-vcodec', 'mjpeg', '-i', 'pipe:0', '-an', '-pix_fmt', 'yuv420p',
    '-c:v', 'libx264', '-crf', '15', '-preset', 'fast', '-movflags', '+faststart', movie],
    { stdio: ['pipe', 'ignore', 'inherit'] }) : null;
  const closed = encoder && once(encoder, 'close');
  try {
    for (let stop = 0; stop <= duration; stop += 15) {
      const start = Math.max(0, stop - 14);
      const batch = await page.evaluate(({ mode, start, stop, record }) =>
        window.__rumbleV4.sequence(mode, start, stop, record), { mode, start, stop, record: !!encoder });
      for (const { jpeg, ...frame } of batch) {
        if (encoder && !encoder.stdin.write(Buffer.from(jpeg, 'base64'))) await once(encoder.stdin, 'drain');
        samples.push(frame);
      }
      const file = path.join(opts.out, mode + '_' + String(stop).padStart(3, '0') + '.png');
      await page.locator('#view').screenshot({ path: file });
      frames.push(file);
    }
  } finally {
    encoder?.stdin.end();
    if (closed && (await closed)[0] !== 0) throw new Error('Failed to encode ' + mode);
  }
  if (mode === 'impact') {
    const edits = samples.filter((sample) => sample.impact);
    if (edits.length !== 1 || !edits[0].impact.railBroken || edits[0].impact.railsCut !== 2 || !edits[0].impact.removed ||
        samples.at(-1).solidVoxels >= samples[0].solidVoxels) throw new Error('Impact left the rails or ground intact');
    if (edits[0].impact.openColumns) throw new Error('The impact exposed the underside of the street');
  }
  const peakStep = Math.max(...samples.slice(1).map((sample, i) => Math.abs(sample.luma - samples[i].luma)));
  const coolHighlights = samples.reduce((total, sample) => total + sample.neon, 0);
  sequences[mode] = { samples, peakStep, coolHighlights, frames, movie };
  log(mode, { peakStep, coolHighlights, movie });
}

const fineVolumes = opts.architecture ? await countFineVolumes(page) : undefined;
// Opt-in and outside every timed section. It edits the live world, so it runs before the mesh audit,
// which then covers the edited world too.
const fineEdit = opts.fineEdit ? await auditFineEdits(page, { outputDirectory: opts.out, settleFrames: opts.settle || 96 }) : undefined;
if (fineEdit) log('fine edit audit', fineEdit.failures.length ? { failures: fineEdit.failures } : 'passed');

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
  g.fillText(header, 24, 48, c.width - 48);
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
  g.fillText(footer, 24, c.height - 20, c.width - 48);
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
if (opts.compare) {
  const comparisons = [
    ['shot1_', 'visdev_1_sf_establishing.jpg', 'comparison.jpg', 'Visdev 1', [['Facade', 0.23, 0.24], ['Street', 0.43, 0.79], ['Foreground', 0.69, 0.76]]],
    ['shot6_', 'visdev_2_sf_fracture_collapse.jpg', 'collapse_comparison.jpg', 'Visdev 2', [['Structure', 0.28, 0.48], ['Fire', 0.44, 0.29], ['Impact', 0.52, 0.78]]],
  ];
  for (const [prefix, reference, destination, title, details] of comparisons) {
    const hero = results.find((shot) => shot.name.startsWith(prefix));
    if (!hero) continue;
    const source = (file, format = 'png') => `data:image/${format};base64,${readFileSync(file).toString('base64')}`;
    const images = [
      source(path.join(opts.compare, hero.name + '.png')),
      source(path.join(repoRoot, 'research/visdev', reference), 'jpeg'),
      source(hero.file),
    ];
    const proof = await sheetPage.evaluate(async ({ images, header, backend, title, details }) => {
      const canvas = document.createElement('canvas');
      canvas.width = 3 * 1344;
      canvas.height = 92 + 756 + 44 + 396;
      const g = canvas.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.fillStyle = '#141515';
      g.fillRect(0, 0, canvas.width, canvas.height);
      const titles = ['Original renderer', title + ' reference', 'Live ' + backend];
      const notes = ['1280 × 720', 'California Street', header];
      for (let i = 0; i < 3; i++) {
        const x = i * 1344;
        const image = new Image();
        image.src = images[i];
        await image.decode();
        g.fillStyle = i === 2 ? '#ffcc79' : '#f5ebd9';
        g.font = '600 36px system-ui, sans-serif';
        g.fillText(titles[i], x + 22, 56);
        g.fillStyle = '#b4afa5';
        g.font = '500 23px system-ui, sans-serif';
        g.textAlign = 'right';
        g.fillText(notes[i], x + 1320, 54);
        g.textAlign = 'left';
        g.drawImage(image, x, 92, 1344, 756);
        g.fillStyle = '#d9d2c8';
        g.font = '500 21px system-ui, sans-serif';
        for (let j = 0; j < details.length; j++) {
          const [name, cx, cy] = details[j];
          const w = image.width / 5.7, h = w * 396 / 446;
          g.fillText(name, x + 448 * j + 12, 878);
          g.drawImage(image, image.width * cx - w * 0.5, image.height * cy - h * 0.5, w, h, x + j * 448, 892, 446, 396);
        }
      }
      return canvas.toDataURL('image/jpeg', 0.96).split(',')[1];
    }, { images, title, details, backend: meta.backend === 'webgpu' ? 'WebGPU' : 'WebGL2', header: `${hero.stats.internalSize.join(' × ')} internal   /   ${hero.stats.outputSize.join(' × ')} output` });
    writeFileSync(path.join(opts.out, destination), Buffer.from(proof, 'base64'));
  }
}
let architecture;
if (opts.architecture) {
  const hero = results.find((shot) => shot.name.startsWith('shot1_'));
  const backendName = (kind) => kind === 'webgpu' ? 'WebGPU' : kind === 'webgl2' ? 'WebGL2' : 'backend not recorded';
  const baselineMetrics = opts.compare && path.join(opts.compare, 'metrics.json');
  const baselineBackend = baselineMetrics && existsSync(baselineMetrics) ? JSON.parse(readFileSync(baselineMetrics, 'utf8')).backend : undefined;
  architecture = await captureCloseUpSheet(sheetPage, {
    header: `RUMBLE v4 architecture close-ups   /   current backend ${backendName(meta.backend)}`,
    sources: [
      { label: 'VisDev 1 reference', note: 'concept art', file: path.join(repoRoot, 'research/visdev/visdev_1_sf_establishing.jpg') },
      ...(opts.compare ? [{ label: `Baseline ${path.relative(repoRoot, opts.compare)}`, note: backendName(baselineBackend), file: path.join(opts.compare, hero.name + '.png') }] : []),
      { label: `Current ${backendName(meta.backend)}`, note: `${hero.stats.internalSize.join(' × ')} internal, ${hero.stats.outputSize.join(' × ')} output`, file: hero.file },
    ],
    footer: `Same frame rectangle in each row. Unfiltered nearest-neighbour enlargement, no sharpening. Fine volumes in the current world: ${fineVolumes.facade} facade, ${fineVolumes.lamp} lamp.`,
    outputFile: path.join(opts.out, 'architecture_closeups.png'),
  });
  architecture.fineVolumes = fineVolumes;
  log('architecture sheet', architecture.file);
}
if (fineEdit?.stills.length) {
  const tiles = fineEdit.stills.filter((still) => !/_repeat$/.test(still.name))
    .map((still, i) => ({ n: i + 1, title: still.title, data: `data:image/png;base64,${readFileSync(still.file).toString('base64')}` }));
  const board = await renderBoard(tiles, `RUMBLE v4 fine edits   /   ${meta.backend}`,
    fineEdit.failures.length ? `FAILED: ${fineEdit.failures[0]}` : 'All fine edit checks passed', 800);
  writeFileSync(path.join(opts.out, 'fine_edit.jpg'), Buffer.from(board, 'base64'));
}
mkdirSync(path.dirname(opts.board), { recursive: true });
writeFileSync(opts.board, Buffer.from(jpgBase64, 'base64'));
log('board', opts.board);

const metrics = {
  arguments: process.argv.slice(2),
  lifecycle,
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
  architecture,
  fineEdit,
  consoleErrors,
};
writeFileSync(path.join(opts.out, 'metrics.json'), JSON.stringify(metrics, null, 2));
log('metrics', path.join(opts.out, 'metrics.json'));
await browser.close();
await server.close();

if (fineEdit?.failures.length || meshVerification?.errors || Object.values(sequences).some((sequence) => sequence.coolHighlights || sequence.samples.some((item) => item.luma < 1)) || consoleErrors.some((entry) => !entry.startsWith('warning:')) || meta.glowAudit.length || (opts.backend && opts.backend !== meta.backend)) process.exitCode = 1;
