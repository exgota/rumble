/**
 * Visual proof page entry (served by verify_visuals.mjs through Vite).
 *   proof.html?scene=sf|smoke&backend=webgpu|webgl2&w=1280&h=720
 * Exposes `window.__rumbleV4` for the Playwright harness.
 */
import { RumbleV4Renderer, type RendererStats } from './renderer';
import type { RenderBackendKind } from './backend';
import type { QualityPreset } from './quality';
import type { GpuTiming } from './gpu_timing';
import { auditWarmEmissivePalette, buildGpuPalette, VOXEL_MATERIALS } from '../../voxel/materials';
import { VFX_GLOW_COLORS } from './weather';

export interface ProofShot {
  name: string;
  title: string;
  /** Mutates renderer/world state for the shot (camera, weather, entities, carving). */
  prepare(renderer: RumbleV4Renderer): Promise<Record<string, unknown> | void> | Record<string, unknown> | void;
  /** Frames to accumulate (temporal GI convergence) before capture. */
  settleFrames?: number;
}

export interface ProofScene {
  shots: ProofShot[];
  /** Camera path used for the moving-camera performance measurement. */
  perfCamera(renderer: RumbleV4Renderer, t: number): void;
  /** Optional reset before performance measurement (clear shot-specific effects, set weather). */
  preparePerf?(renderer: RumbleV4Renderer): void;
  /** Only the visual motion audit advances traffic, leaving the timed route comparable. */
  animateTraffic?(renderer: RumbleV4Renderer, seconds: number): void;
  streetImpact?(renderer: RumbleV4Renderer, frame: number): Record<string, unknown> | void;
  info: Record<string, unknown>;
}

const params = new URLSearchParams(location.search);
const canvas = document.getElementById('view') as HTMLCanvasElement;
const live = !params.has('profile');
function viewport() {
  const density = Math.min(devicePixelRatio, 2560 / innerWidth, 1440 / innerHeight);
  return [Math.max(1, Math.round(innerWidth * density)), Math.max(1, Math.round(innerHeight * density))] as const;
}
const fit = live && !params.has('w') && !params.has('h');
const initial = fit ? viewport() : [1280, 720];
canvas.width = Number(params.get('w') ?? initial[0]);
canvas.height = Number(params.get('h') ?? initial[1]);
canvas.style.width = fit ? '100vw' : canvas.width + 'px';
canvas.style.height = fit ? '100vh' : canvas.height + 'px';
const forceBackend = (params.get('backend') ?? undefined) as RenderBackendKind | undefined;
const status = document.getElementById('status')!;

const percentile = (values: number[], p: number): number => {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))];
};

const summarize = (values: number[]) => ({
  p50: percentile(values, 0.5),
  p95: percentile(values, 0.95),
  p99: percentile(values, 0.99),
  max: percentile(values, 1),
});

function summarizeTimings(samples: GpuTiming[], allProfiles: GpuTiming[] = []) {
  const profiles = allProfiles.length ? allProfiles : samples;
  const names = new Set(profiles.flatMap((sample) => Object.keys(sample.passMs)));
  // A culled pass contributes zero to the frame cost. Also record how often it actually ran.
  const passes = Object.fromEntries(Array.from(names, (name) => [name, {
    ...summarize(profiles.map((sample) => sample.passMs[name] ?? 0)),
    executions: profiles.filter((sample) => name in sample.passMs).length,
  }]));
  const passMs = Object.fromEntries(Object.entries(passes).map(([name, stats]) => [name, stats.p50]));
  const elapsed = summarize(samples.map((sample) => sample.elapsedMs));
  const sum = Object.values(passMs).reduce((total, ms) => total + ms, 0);
  return {
    sampleCount: samples.length,
    gpuTimestampP50: elapsed.p50,
    gpuTimestampP95: elapsed.p95,
    gpuTimestampP99: elapsed.p99,
    passMs, passes,
    passMeasurement: allProfiles.length ? 'isolated GPU replay' : 'inclusive ranges (may overlap)',
    profileSamples: allProfiles.length,
    isolatedTotalMs: summarize(allProfiles.map((sample) => Object.values(sample.passMs).reduce((total, value) => total + value, 0))),
    passMedianSumMs: sum,
    passMedianErrorPercent: 100 * (sum / elapsed.p50 - 1),
  };
}

async function boot() {
  const sceneName = params.get('scene') ?? 'sf';
  const stream = sceneName === 'sf' && !params.has('generate') && typeof DecompressionStream !== 'undefined'
    ? import('../../voxel/city_stream').then((module) => module.loadSanFranciscoCity()) : undefined;
  let playing = false;
  const timings: GpuTiming[] = [];
  const renderer = await RumbleV4Renderer.create(canvas, {
    forceBackend, historyCap: 64, scale: params.has('scale') ? Number(params.get('scale')) : undefined,
    quality: (params.get('quality') ?? undefined) as QualityPreset | undefined,
    dynamicResolution: params.has('dynamic') || (live && !params.has('scale')),
    targetFrameMs: params.has('target') ? Number(params.get('target')) : undefined,
    onGpuTiming: (sample) => { if (!playing) timings.push(sample); },
  });
  const measurements = (start: number) => summarizeTimings(
    timings.filter((sample) => !sample.isolated && sample.frame >= start),
    timings.filter((sample) => sample.isolated && sample.frame >= start),
  );
  const profileFrames = Number(params.get('profile') ?? 0);
  status.textContent = `backend ${renderer.backendKind}; building scene...`;
  const t0 = performance.now();
  const scene: ProofScene =
    sceneName === 'smoke' ? (await import('./smoke_scene')).createSmokeScene(renderer) : await (await import('./proof_scene')).createProofScene(renderer, stream);
  const buildMs = performance.now() - t0;
  status.textContent = `ready (${renderer.backendKind})`;
  // Captured frames stay clean: the backend is recorded in metrics.json and on the board footer.
  status.style.display = 'none';

  const meter = document.createElement('canvas');
  meter.width = 160;
  meter.height = 90;
  const meterContext = meter.getContext('2d', { willReadFrequently: true })!;
  let firstFrameMs = 0;
  const api = {
    renderer,
    backend: renderer.backendKind,
    buildMs,
    sceneInfo: scene.info,
    shotNames: scene.shots.map((s) => s.name),
    shotTitles: Object.fromEntries(scene.shots.map((s) => [s.name, s.title])),
    async prepareShot(name: string) {
      playing = false;
      const shot = scene.shots.find((s) => s.name === name);
      if (!shot) throw new Error(`unknown shot ${name}`);
      timings.length = 0;
      const info = (await shot.prepare(renderer)) ?? {};
      await renderer.finishMeshing();
      if ('blastTimings' in info) {
        const start = renderer.stats().framesSubmitted - (info.blastTimings as { blasts: number }).blasts;
        Object.assign(info, { blastGpu: {
          ...measurements(start),
          frameMs: timings.filter((sample) => !sample.isolated && sample.frame >= start).map((sample) => sample.elapsedMs),
        } });
      }
      renderer.resetTemporal();
      return { info, settleFrames: shot.settleFrames ?? 96 };
    },
    async renderFrames(count: number, dtSec = 0) {
      timings.length = 0;
      const first = renderer.stats().framesSubmitted;
      const intervals: number[] = [];
      const cacheUpdates: Array<RendererStats['irradiance']> = [];
      const warmup = Math.min(8, Math.floor(count / 3));
      for (let i = 0; i < count; i++) {
        const start = performance.now();
        renderer.update(dtSec);
        renderer.render();
        await renderer.finish();
        if (!firstFrameMs) firstFrameMs = performance.now();
        if (i < 10) cacheUpdates.push(renderer.stats().irradiance);
        if (i >= warmup) intervals.push(performance.now() - start);
      }
      for (let i = 0; i < Math.min(12, profileFrames); i++) await renderer.profileFrame();
      if (profileFrames) { renderer.render(); await renderer.finish(); }
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      return { ...summarize(intervals), ...measurements(first + warmup), firstFrameMs, cacheUpdates, firstFrame: timings.find((sample) => sample.frame === first) };
    },
    /** Visual-only sequence. Readback is deliberately separate from the timed benchmark. */
    async sequence(mode: 'weather' | 'downhill' | 'impact', start: number, stop: number, record = false) {
      if (start === 0) {
        if (mode === 'impact') {
          if (!scene.streetImpact) throw new Error('Street impact requires the SF scene');
          await scene.shots[0].prepare(renderer);
        } else if (mode === 'weather') await scene.shots[1].prepare(renderer);
        else { scene.preparePerf?.(renderer); scene.perfCamera(renderer, 0); }
        renderer.resetTemporal();
        for (let j = 0; j < 24; j++) { renderer.render(); await renderer.finish(); }
      }
      const samples = [];
      for (let i = start; i <= stop; i++) {
        let impact: Record<string, unknown> | void = undefined;
        if (mode === 'weather') renderer.setWeatherPhase(0.5 - 0.5 * Math.cos(Math.PI * i / 60));
        else if (mode === 'impact') impact = scene.streetImpact?.(renderer, i);
        else { scene.perfCamera(renderer, i / 60); scene.animateTraffic?.(renderer, i / 60); }
        renderer.update(1 / 60);
        renderer.render();
        const jpeg = record ? canvas.toDataURL('image/jpeg', 0.97).split(',')[1] : undefined;
        meterContext.drawImage(canvas, 0, 0, meter.width, meter.height);
        const data = meterContext.getImageData(0, 0, meter.width, meter.height).data;
        let luma = 0, neon = 0;
        for (let k = 0; k < data.length; k += 4) {
          luma += data[k] * 0.2126 + data[k + 1] * 0.7152 + data[k + 2] * 0.0722;
          const red = data[k], green = data[k + 1], blue = data[k + 2];
          const delta = blue - Math.min(red, green);
          if (blue >= 200 && blue >= Math.max(red, green) && delta > 0.65 * blue && Math.abs(red - green) < delta * 55 / 60) neon++;
        }
        await renderer.finish();
        const stats = renderer.stats();
        samples.push({ frame: i, phase: renderer.weatherPhase, luma: luma * 4 / data.length, neon, jpeg, impact,
          solidVoxels: stats.solidVoxels, fragments: stats.debris, cache: stats.irradiance,
          shadowRedraws: stats.shadowRedraws, casterRedraws: stats.casterRedraws, scale: stats.resolutionScale });
      }
      await new Promise((resolve) => requestAnimationFrame(resolve));
      return samples;
    },
    async measurePerf(frames: number) {
      timings.length = 0;
      const first = renderer.stats().framesSubmitted;
      scene.preparePerf?.(renderer);
      const intervals: number[] = [];
      const cpu: number[] = [];
      let last = performance.now();
      for (let i = 0; i < frames; i++) {
        await new Promise((r) => requestAnimationFrame(() => r(null)));
        const now = performance.now();
        if (i > 4) intervals.push(now - last);
        last = now;
        scene.perfCamera(renderer, i / 60);
        const c0 = performance.now();
        renderer.update(1 / 60);
        renderer.render();
        cpu.push(performance.now() - c0);
        // Uncapped Chromium can enqueue rAF callbacks faster than it renders.
        // Record the interval between completed frames, not the enqueue rate.
        await renderer.finish();
      }
      await renderer.finish();
      const gpu = measurements(first + 5);
      return {
        frames,
        frameMsP50: percentile(intervals, 0.5),
        frameMsP95: percentile(intervals, 0.95),
        frameMsP99: percentile(intervals, 0.99),
        cpuSubmitMsP50: percentile(cpu, 0.5),
        cpuSubmitMsP99: percentile(cpu, 0.99),
        gpuMsP50: gpu.gpuTimestampP50,
        gpuMsP95: gpu.gpuTimestampP95,
        gpuMsP99: gpu.gpuTimestampP99,
        sampleCount: gpu.sampleCount,
      };
    },
    /** GPU-bound frame time: back-to-back frames, each awaited to completion. */
    async measureGpuBound(frames: number) {
      timings.length = 0;
      const first = renderer.stats().framesSubmitted;
      scene.preparePerf?.(renderer);
      const times: number[] = [];
      const scales: number[] = [];
      for (let i = 0; i < frames; i++) {
        scene.perfCamera(renderer, i / 60);
        const t = performance.now();
        renderer.update(1 / 60);
        renderer.render();
        await renderer.finish();
        if (i > 3) times.push(performance.now() - t);
        scales.push(renderer.stats().resolutionScale);
      }
      if (profileFrames) {
        scene.preparePerf?.(renderer);
        for (let i = 0; i < profileFrames; i++) {
          scene.perfCamera(renderer, Math.floor(4 + i * (frames - 4) / profileFrames) / 60);
          renderer.update(1 / 60);
          await renderer.profileFrame();
        }
      }
      return { ...summarize(times), ...measurements(first + 4), frames, scales, samples: timings.filter((sample) => sample.frame >= first + 4) };
    },
    albedoAudit() {
      const palette = buildGpuPalette();
      return VOXEL_MATERIALS.flatMap((material) => {
        if (!material.id) return [];
        const albedo = Array.from(palette.subarray(material.id * 12, material.id * 12 + 3));
        return Math.max(...albedo) > 0.85 || Math.min(...albedo) <= 0 ? [{ name: material.name, albedo, emissive: material.emissive }] : [];
      });
    },
    stats(): RendererStats {
      return renderer.stats();
    },
    glowAudit(): string[] {
      return auditWarmEmissivePalette(VFX_GLOW_COLORS as Array<{ name: string; rgb: [number, number, number] }>);
    },
  };
  if (live) {
    const shot = scene.shots.find(({ name }) => name.startsWith('shot' + (params.get('shot') ?? '1') + '_')) ?? scene.shots[0];
    await api.prepareShot(shot.name);
    renderer.render();
    await renderer.finish();
    firstFrameMs = performance.now();
    playing = true;
    if (fit) window.addEventListener('resize', () => renderer.resize(...viewport()));
    let last = performance.now();
    let elapsed = 0;
    const advance = (now: number) => {
      if (!playing) return;
      const step = Math.min(0.05, Math.max(0, (now - last) * 0.001));
      last = now;
      elapsed += step;
      if (shot.name === scene.shots[0].name || shot.name === scene.shots[1]?.name) {
        scene.animateTraffic?.(renderer, elapsed);
        renderer.update(step);
      }
      renderer.render();
      requestAnimationFrame(advance);
    };
    requestAnimationFrame(advance);
  }
  (window as unknown as { __rumbleV4: typeof api }).__rumbleV4 = api;
  (window as unknown as { __rumbleV4Ready: boolean }).__rumbleV4Ready = true;
}

boot().catch((error) => {
  console.error(error);
  status.textContent = `error: ${error instanceof Error ? error.message : String(error)}`;
  (window as unknown as { __rumbleV4Error: string }).__rumbleV4Error = String(error instanceof Error ? error.stack ?? error.message : error);
});
