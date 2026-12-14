#!/usr/bin/env node
// Rumble Collapse Bench + media capture harness.
//
// Serves the production `dist/` build on an ephemeral local static server (no vite dev
// overhead), drives it with GPU-accelerated Playwright Chromium, records the canvas plus the
// game's WebAudio capture stream, converts to artifacts/collapse_demo.mp4 (1280x720, 30 fps)
// and artifacts/collapse_audio.wav with ffmpeg, measures reset heap growth over 3 resets via
// CDP, checks the state hash on a second identical-seed run, writes artifacts/telemetry.json,
// and runs the immutable gate: python3 checkers/verify_all.py <run_dir> --stage vertical.
//
// Usage (wrap heavy runs with the slot limiter):
//   ./run_slot -- node qa/run_bench.mjs [options]
//
// Options:
//   --seed <n>          bench seed (default 1337)
//   --duration <sec>    minimum capture length, >= 14 (default 15)
//   --run-dir <path>    directory holding dist/ and receiving artifacts/ (default: repo root)
//   --build             run `npm run build` first (also automatic when dist/ is missing)
//   --headed            show the browser window (most reliable GPU path on macOS)
//   --allow-software    continue when Chromium falls back to SwiftShader (verifier relaxes p95
//                       and flags the run as not champion-eligible)
//   --stage <name>      verifier stage, bench | vertical (default vertical)
//   --skip-verify       do not invoke verify_all.py
//
// Exit codes: verifier exit code, or 2 (harness/bridge failure), 3 (software GPU fallback).

import { spawnSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { chromium } from 'playwright';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

function parseArguments(argv) {
  const options = {
    seed: 1337,
    durationSec: 15,
    runDir: repoRoot,
    build: false,
    headed: false,
    allowSoftware: false,
    stage: 'vertical',
    skipVerify: false,
  };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    const next = () => {
      const value = argv[++index];
      if (value === undefined) throw new Error(`missing value for ${argument}`);
      return value;
    };
    switch (argument) {
      case '--seed':
        options.seed = Number.parseInt(next(), 10);
        break;
      case '--duration':
        options.durationSec = Number.parseFloat(next());
        break;
      case '--run-dir':
        options.runDir = path.resolve(next());
        break;
      case '--build':
        options.build = true;
        break;
      case '--headed':
        options.headed = true;
        break;
      case '--allow-software':
        options.allowSoftware = true;
        break;
      case '--stage':
        options.stage = next();
        break;
      case '--skip-verify':
        options.skipVerify = true;
        break;
      case '--help':
      case '-h':
        console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 26).join('\n'));
        process.exit(0);
        break;
      default:
        throw new Error(`unknown argument: ${argument}`);
    }
  }
  if (!Number.isFinite(options.seed)) throw new Error('--seed must be an integer');
  if (!(options.durationSec >= 14)) throw new Error('--duration must be >= 14 seconds');
  if (!['bench', 'vertical'].includes(options.stage)) throw new Error('--stage must be bench or vertical');
  return options;
}

const options = parseArguments(process.argv.slice(2));
const distDir = path.join(options.runDir, 'dist');
const artifactsDir = path.join(options.runDir, 'artifacts');
const ffmpegPath = existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg';
const ffprobePath = existsSync('/opt/homebrew/bin/ffprobe') ? '/opt/homebrew/bin/ffprobe' : 'ffprobe';
const verifierPath = path.join(repoRoot, 'checkers', 'verify_all.py');

const log = (...parts) => console.log('[bench]', ...parts);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class HarnessFailure extends Error {
  constructor(message, exitCode = 2, diagnostics = {}) {
    super(message);
    this.exitCode = exitCode;
    this.diagnostics = diagnostics;
  }
}

/** Telemetry keys the immutable verifier requires, read from verify_all.py itself. */
function verifierRequiredFields() {
  const fallback = [
    'seed', 'renderer_backend', 'duration_sec', 'frame_times_ms', 'peak_draw_calls',
    'peak_active_rigid_bodies', 'chunks_detached', 'sleeping_ratio_at_8s', 'tunneling_events',
    'nan_or_inf_events', 'camera_underworld_events', 'console_errors', 'page_errors',
    'reset_heap_growth_mb', 'determinism_hash_match',
  ];
  try {
    const source = readFileSync(verifierPath, 'utf8');
    const block = /required\s*=\s*\[([\s\S]*?)\]/.exec(source);
    if (!block) return fallback;
    const fields = [...block[1].matchAll(/"([a-z0-9_]+)"/g)].map((match) => match[1]);
    return fields.length ? fields : fallback;
  } catch {
    return fallback;
  }
}

// ---------------------------------------------------------------------------
// Build + static server
// ---------------------------------------------------------------------------

function ensureBuild() {
  const needsBuild = options.build || !existsSync(path.join(distDir, 'index.html'));
  if (!needsBuild) return;
  if (options.runDir !== repoRoot) {
    throw new HarnessFailure(`no dist/index.html in ${options.runDir}; build there first`);
  }
  log('building production bundle (npm run build)...');
  const result = spawnSync('npm', ['run', 'build'], { cwd: repoRoot, stdio: 'inherit' });
  if (result.status !== 0) throw new HarnessFailure(`npm run build failed (exit ${result.status})`);
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ktx2': 'image/ktx2',
  '.glb': 'model/gltf-binary',
  '.bin': 'application/octet-stream',
  '.ogg': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function startStaticServer(root) {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    let relative = decodeURIComponent(url.pathname);
    if (relative.endsWith('/')) relative += 'index.html';
    const filePath = path.resolve(root, '.' + relative);
    if (!filePath.startsWith(root + path.sep) && filePath !== root) {
      response.writeHead(403).end();
      return;
    }
    let stats = null;
    try {
      stats = statSync(filePath);
    } catch {
      stats = null;
    }
    if (!stats || !stats.isFile()) {
      // Browsers probe /favicon.ico; a 404 would count as a console error in telemetry.
      if (relative === '/favicon.ico') {
        response.writeHead(204).end();
        return;
      }
      response.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found');
      return;
    }
    response.writeHead(200, {
      'Content-Type': MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': stats.size,
      'Cache-Control': 'no-store',
    });
    createReadStream(filePath).pipe(response);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, origin: `http://127.0.0.1:${port}` });
    });
  });
}

// ---------------------------------------------------------------------------
// Browser
// ---------------------------------------------------------------------------

function chromiumArguments() {
  const args = [
    '--autoplay-policy=no-user-gesture-required',
    '--use-gl=angle',
    '--enable-gpu',
    '--ignore-gpu-blocklist',
    '--enable-gpu-rasterization',
    '--disable-gpu-vsync', // uncapped frame pacing for the bench
    '--disable-frame-rate-limit',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--enable-precise-memory-info',
  ];
  if (process.platform === 'darwin') args.push('--use-angle=metal');
  return args;
}

const SOFTWARE_RENDERER_PATTERN = /swiftshader|llvmpipe|softpipe|software|basic render|microsoft basic/i;

async function probeGpu(page) {
  return page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return { available: false, renderer: 'none', vendor: 'none', webgpu: 'gpu' in navigator };
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    const vendor = info ? gl.getParameter(info.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
    const result = { available: true, renderer: String(renderer), vendor: String(vendor), webgpu: 'gpu' in navigator };
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return result;
  });
}

function attachErrorCounters(page, counters) {
  page.on('console', (message) => {
    if (message.type() === 'error') {
      counters.console++;
      if (counters.messages.length < 25) counters.messages.push(`console: ${message.text()}`);
    }
  });
  page.on('pageerror', (error) => {
    counters.page++;
    if (counters.messages.length < 25) counters.messages.push(`pageerror: ${error.message}`);
  });
}

async function openGamePage(browser, origin, counters) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  attachErrorCounters(page, counters);
  await page.goto(`${origin}/index.html`, { waitUntil: 'load', timeout: 60_000 });
  try {
    await page.waitForFunction(() => window.__RUMBLE__?.ready === true, null, { timeout: 60_000, polling: 100 });
  } catch {
    const present = await page.evaluate(() => typeof window.__RUMBLE__);
    throw new HarnessFailure(
      `window.__RUMBLE__.ready never became true within 60 s (window.__RUMBLE__ is ${present})`,
      2,
      { errors: counters.messages },
    );
  }
  // A real click so any AudioContext gated on user activation can start.
  await page.mouse.click(640, 360);
  return { context, page };
}

/** Wait for startBench(seed) and report how long it took to resolve. */
async function runBench(page, seed) {
  return page.evaluate(async (benchSeed) => {
    const started = performance.now();
    await window.__RUMBLE__.startBench(benchSeed);
    return (performance.now() - started) / 1000;
  }, seed);
}

// ---------------------------------------------------------------------------
// Media capture
// ---------------------------------------------------------------------------

async function startRecorder(page, chunks) {
  await page.exposeFunction('__rumbleBenchRecorderChunk', (index, dataUrl) => {
    // The mime type itself contains a comma (codecs=vp9,opus): split on the base64 marker.
    const marker = dataUrl.indexOf(';base64,');
    const base64 = marker >= 0 ? dataUrl.slice(marker + 8) : '';
    chunks[index] = Buffer.from(base64, 'base64');
  });
  return page.evaluate(() => {
    const canvases = [...document.querySelectorAll('canvas')];
    const canvas = canvases.sort((a, b) => b.width * b.height - a.width * a.height)[0];
    if (!canvas) return { ok: false, reason: 'no <canvas> element on the page' };
    const stream = canvas.captureStream(60);
    let audioTracks = 0;
    try {
      const audio = window.__RUMBLE__.getAudioCaptureStream?.() ?? null;
      for (const track of audio?.getAudioTracks() ?? []) {
        stream.addTrack(track);
        audioTracks++;
      }
    } catch (error) {
      console.warn('[bench] getAudioCaptureStream failed', error);
    }
    const mimeType = [
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm;codecs=vp9',
      'video/webm',
    ].find((type) => MediaRecorder.isTypeSupported(type));
    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: 16_000_000,
      audioBitsPerSecond: 256_000,
    });
    let index = 0;
    let chain = Promise.resolve();
    recorder.ondataavailable = (event) => {
      if (!event.data || event.data.size === 0) return;
      const chunkIndex = index++;
      chain = chain.then(
        () =>
          new Promise((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(window.__rumbleBenchRecorderChunk(chunkIndex, reader.result));
            reader.onerror = () => resolve();
            reader.readAsDataURL(event.data);
          }),
      );
    };
    window.__rumbleBenchRecorderStop = () =>
      new Promise((resolve) => {
        recorder.onstop = () => chain.then(() => resolve(index));
        recorder.stop();
      });
    recorder.start(1000);
    return { ok: true, mimeType, audioTracks, canvasSize: [canvas.width, canvas.height] };
  });
}

function runTool(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.error) throw new HarnessFailure(`${command} failed to start: ${result.error.message}`);
  if (result.status !== 0) throw new HarnessFailure(`${command} ${args.join(' ')} failed:\n${result.stderr}`);
  return result.stdout;
}

function probeMedia(file) {
  const output = runTool(ffprobePath, [
    '-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height,avg_frame_rate:format=duration',
    '-of', 'json', file,
  ]);
  return JSON.parse(output);
}

function convertMedia(rawWebm, hasAudio) {
  const videoPath = path.join(artifactsDir, 'collapse_demo.mp4');
  const audioPath = path.join(artifactsDir, 'collapse_audio.wav');
  rmSync(videoPath, { force: true });
  rmSync(audioPath, { force: true });
  runTool(ffmpegPath, [
    '-y', '-v', 'error', '-i', rawWebm,
    '-vf', 'fps=30,scale=1280:720:flags=bicubic,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-movflags', '+faststart',
    ...(hasAudio ? ['-c:a', 'aac', '-b:a', '192k'] : ['-an']),
    videoPath,
  ]);
  if (hasAudio) {
    runTool(ffmpegPath, ['-y', '-v', 'error', '-i', rawWebm, '-vn', '-ac', '2', '-ar', '48000', '-c:a', 'pcm_s16le', audioPath]);
  }
  return { videoPath, audioPath: hasAudio ? audioPath : null };
}

// ---------------------------------------------------------------------------
// Heap + determinism
// ---------------------------------------------------------------------------

async function measureHeapBytes(cdp) {
  await cdp.send('HeapProfiler.collectGarbage');
  await sleep(250);
  await cdp.send('HeapProfiler.collectGarbage');
  const { metrics } = await cdp.send('Performance.getMetrics');
  const used = metrics.find((metric) => metric.name === 'JSHeapUsedSize');
  return used ? used.value : Number.NaN;
}

async function measureResetHeapGrowth(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  // Warm-up reset so lazily created pools do not count as a leak.
  await page.evaluate(() => window.__RUMBLE__.triggerReset());
  await sleep(1500);
  const baseline = await measureHeapBytes(cdp);
  const samples = [];
  for (let resetIndex = 0; resetIndex < 3; resetIndex++) {
    await page.evaluate(() => window.__RUMBLE__.triggerReset());
    await sleep(1500);
    samples.push(await measureHeapBytes(cdp));
  }
  const pageMemory = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? null);
  await cdp.detach();
  const growthBytes = Math.max(0, samples[samples.length - 1] - baseline);
  return {
    baselineMb: baseline / 1048576,
    samplesMb: samples.map((value) => Math.round((value / 1048576) * 100) / 100),
    growthMb: Math.round((growthBytes / 1048576) * 100) / 100,
    performanceMemoryMb: pageMemory === null ? null : Math.round((pageMemory / 1048576) * 100) / 100,
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  ensureBuild();
  mkdirSync(artifactsDir, { recursive: true });
  rmSync(path.join(artifactsDir, 'bench_failure.json'), { force: true });
  const { server, origin } = await startStaticServer(distDir);
  log(`serving ${distDir} at ${origin}`);

  const browser = await chromium.launch({
    headless: !options.headed,
    channel: 'chromium', // full Chromium build (new headless) rather than the stripped headless shell
    args: chromiumArguments(),
  });
  const counters = { console: 0, page: 0, messages: [] };
  const harness = {
    started_at: new Date().toISOString(),
    seed: options.seed,
    min_capture_sec: options.durationSec,
    chromium_version: browser.version(),
    headless: !options.headed,
    launch_args: chromiumArguments(),
  };

  try {
    // ---- run 1: bench + recording -----------------------------------------
    const run1 = await openGamePage(browser, origin, counters);
    const gpu = await probeGpu(run1.page);
    harness.gpu = gpu;
    const software = !gpu.available || SOFTWARE_RENDERER_PATTERN.test(gpu.renderer);
    log(`GPU renderer: ${gpu.renderer} (${gpu.vendor})${software ? '  <-- SOFTWARE FALLBACK' : ''}`);
    if (software && !options.allowSoftware) {
      throw new HarnessFailure(
        [
          `Chromium is rendering with a software rasterizer (${gpu.renderer}).`,
          'GPU frame timings would be meaningless. Try, in order:',
          '  1. --headed (headless Chromium on some macOS setups skips the Metal path)',
          '  2. confirm no remote/VM session (screen sharing, VNC) is forcing software GL',
          '  3. open chrome://gpu in the same Playwright Chromium and check "WebGL: Hardware accelerated"',
          'Or pass --allow-software to capture anyway (verifier relaxes p95 to 33.4 ms and flags the run).',
        ].join('\n'),
        3,
        { gpu },
      );
    }

    const chunks = [];
    const recorder = await startRecorder(run1.page, chunks);
    if (!recorder.ok) throw new HarnessFailure(`cannot record: ${recorder.reason}`);
    harness.recorder = recorder;
    log(`recording ${recorder.canvasSize.join('x')} canvas (${recorder.mimeType}), audio tracks: ${recorder.audioTracks}`);

    const captureStart = Date.now();
    const benchResolvedSec = await runBench(run1.page, options.seed);
    harness.bench_resolved_after_sec = Math.round(benchResolvedSec * 1000) / 1000;
    // startBench is expected to resolve when the scripted bench finishes. If it resolves
    // almost immediately it is fire-and-forget, so hashes are compared at a matched
    // wall-clock point instead (and flagged as weaker evidence).
    const resolvesAtEnd = benchResolvedSec >= 2;
    harness.determinism_method = resolvesAtEnd ? 'hash_at_bench_completion' : 'hash_at_matched_wall_clock';
    let hashA = resolvesAtEnd ? await run1.page.evaluate(() => window.__RUMBLE__.getStateHash()) : null;
    const remainingMs = options.durationSec * 1000 - (Date.now() - captureStart);
    if (remainingMs > 0) await sleep(remainingMs);
    if (!resolvesAtEnd) hashA = await run1.page.evaluate(() => window.__RUMBLE__.getStateHash());
    harness.capture_wall_sec = (Date.now() - captureStart) / 1000;

    const chunkCount = await run1.page.evaluate(() => window.__rumbleBenchRecorderStop());
    const telemetryFromPage = await run1.page.evaluate(() => window.__RUMBLE__.getTelemetry());
    const missingChunks = Array.from({ length: chunkCount }, (_, index) => index).filter((index) => !chunks[index]);
    if (chunkCount === 0 || missingChunks.length) {
      throw new HarnessFailure(`recorder produced ${chunkCount} chunks, missing ${missingChunks.length}`);
    }
    const rawWebm = path.join(artifactsDir, 'collapse_raw.webm');
    writeFileSync(rawWebm, Buffer.concat(chunks.slice(0, chunkCount)));
    log(`raw capture ${(statSync(rawWebm).size / 1048576).toFixed(1)} MB in ${chunkCount} chunks`);

    // ---- reset heap growth ------------------------------------------------
    const heap = await measureResetHeapGrowth(run1.page);
    harness.reset_heap = heap;
    log(`reset heap growth over 3 resets: ${heap.growthMb} MB (samples ${heap.samplesMb.join(', ')} MB)`);
    await run1.context.close();

    // ---- run 2: identical seed, fresh page --------------------------------
    const run2 = await openGamePage(browser, origin, counters);
    const run2Start = Date.now();
    const run2ResolvedSec = await runBench(run2.page, options.seed);
    if (!resolvesAtEnd) {
      const waitMs = harness.capture_wall_sec * 1000 - (Date.now() - run2Start);
      if (waitMs > 0) await sleep(waitMs);
    }
    const hashB = await run2.page.evaluate(() => window.__RUMBLE__.getStateHash());
    await run2.context.close();
    harness.state_hash_run1 = hashA;
    harness.state_hash_run2 = hashB;
    harness.run2_bench_resolved_after_sec = Math.round(run2ResolvedSec * 1000) / 1000;
    const hashMatch = typeof hashA === 'string' && hashA.length > 0 && hashA === hashB;
    log(`state hash run1=${hashA} run2=${hashB} match=${hashMatch}`);

    // ---- media conversion -------------------------------------------------
    const rawProbe = probeMedia(rawWebm);
    const hasAudio = rawProbe.streams.some((stream) => stream.codec_type === 'audio');
    const media = convertMedia(rawWebm, hasAudio);
    harness.media = {
      raw_webm: path.relative(options.runDir, rawWebm),
      video: probeMedia(media.videoPath),
      audio: media.audioPath ? probeMedia(media.audioPath) : null,
    };
    if (!hasAudio) {
      log('WARNING: capture has no audio track; window.__RUMBLE__.getAudioCaptureStream() returned nothing.');
      log('         collapse_audio.wav was not written, so the verifier media gate will fail.');
    }

    // ---- telemetry --------------------------------------------------------
    const telemetry = { ...telemetryFromPage };
    const frames = Array.isArray(telemetry.frame_times_ms) ? telemetry.frame_times_ms : [];
    if (telemetry.avg_fps === undefined && frames.length) {
      const mean = frames.reduce((sum, value) => sum + value, 0) / frames.length;
      telemetry.avg_fps = mean > 0 ? Math.round((1000 / mean) * 10) / 10 : 0;
    }
    telemetry.seed = telemetry.seed ?? options.seed;
    telemetry.duration_sec = telemetry.duration_sec ?? harness.capture_wall_sec;
    const backend = String(telemetry.renderer_backend ?? '').trim() || `webgl2 (${gpu.renderer})`;
    telemetry.renderer_backend =
      software && !SOFTWARE_RENDERER_PATTERN.test(backend) ? `${backend} [software: ${gpu.renderer}]` : backend;
    // Harness-owned measurements (the page cannot see its own uncaught errors reliably).
    telemetry.console_errors = Math.max(counters.console, Number(telemetryFromPage.console_errors) || 0);
    telemetry.page_errors = Math.max(counters.page, Number(telemetryFromPage.page_errors) || 0);
    telemetry.reset_heap_growth_mb = heap.growthMb;
    telemetry.determinism_hash_match = hashMatch;
    harness.error_messages = counters.messages;
    harness.finished_at = new Date().toISOString();
    telemetry.bench_harness = harness;

    const missing = verifierRequiredFields().filter((field) => !(field in telemetry));
    if (options.stage === 'vertical') {
      for (const field of ['ragdoll_knockbacks_observed', 'heist_or_setpiece_triggers']) {
        if (!(field in telemetry)) missing.push(field);
      }
    }
    const telemetryPath = path.join(artifactsDir, 'telemetry.json');
    writeFileSync(telemetryPath, JSON.stringify(telemetry, null, 2));
    log(`wrote ${path.relative(process.cwd(), telemetryPath)} (${frames.length} frame samples)`);
    if (missing.length) log(`WARNING: getTelemetry() is missing verifier fields: ${missing.join(', ')}`);
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }

  if (options.skipVerify) return 0;
  log(`python3 ${path.relative(process.cwd(), verifierPath)} ${options.runDir} --stage ${options.stage}`);
  const verify = spawnSync('python3', [verifierPath, options.runDir, '--stage', options.stage], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  process.stdout.write(verify.stdout ?? '');
  process.stderr.write(verify.stderr ?? '');
  if (verify.stdout) writeFileSync(path.join(artifactsDir, 'verify_report.json'), verify.stdout);
  return verify.status ?? 2;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    const exitCode = error instanceof HarnessFailure ? error.exitCode : 2;
    console.error(`[bench] FAILED: ${error.message}`);
    try {
      mkdirSync(artifactsDir, { recursive: true });
      writeFileSync(
        path.join(artifactsDir, 'bench_failure.json'),
        JSON.stringify({ message: error.message, exitCode, diagnostics: error.diagnostics ?? {}, stack: error.stack }, null, 2),
      );
    } catch {
      // best effort
    }
    process.exit(exitCode);
  });
