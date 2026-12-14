/**
 * Visual proof page entry (served by verify_visuals.mjs through Vite).
 *   proof.html?scene=sf|smoke&backend=webgpu|webgl2&w=1280&h=720
 * Exposes `window.__rumbleV4` for the Playwright harness.
 */
import { RumbleV4Renderer, type RendererStats } from './renderer';
import type { RenderBackendKind } from './backend';
import { auditWarmEmissivePalette } from '../../voxel/materials';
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
  info: Record<string, unknown>;
}

interface PerfReport {
  frames: number;
  frameMsP50: number;
  frameMsP95: number;
  cpuSubmitMsP50: number;
  gpuMsP50: number | null;
  gpuMsP95: number | null;
}

const params = new URLSearchParams(location.search);
const canvas = document.getElementById('view') as HTMLCanvasElement;
canvas.width = Number(params.get('w') ?? 1280);
canvas.height = Number(params.get('h') ?? 720);
const forceBackend = (params.get('backend') ?? undefined) as RenderBackendKind | undefined;
const status = document.getElementById('status')!;

const percentile = (values: number[], p: number): number => {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))];
};

async function boot() {
  const renderer = await RumbleV4Renderer.create(canvas, { forceBackend, historyCap: 64 });
  status.textContent = `backend ${renderer.backendKind}; building scene...`;
  const sceneName = params.get('scene') ?? 'sf';
  const t0 = performance.now();
  const scene: ProofScene =
    sceneName === 'smoke' ? (await import('./smoke_scene')).createSmokeScene(renderer) : await (await import('./proof_scene')).createProofScene(renderer);
  const buildMs = performance.now() - t0;
  status.textContent = `ready (${renderer.backendKind})`;
  // Captured frames stay clean: the backend is recorded in metrics.json and on the board footer.
  status.style.display = 'none';

  const api = {
    renderer,
    backend: renderer.backendKind,
    buildMs,
    sceneInfo: scene.info,
    shotNames: scene.shots.map((s) => s.name),
    shotTitles: Object.fromEntries(scene.shots.map((s) => [s.name, s.title])),
    async prepareShot(name: string) {
      const shot = scene.shots.find((s) => s.name === name);
      if (!shot) throw new Error(`unknown shot ${name}`);
      const info = (await shot.prepare(renderer)) ?? {};
      renderer.resetTemporal();
      return { info, settleFrames: shot.settleFrames ?? 96 };
    },
    async renderFrames(count: number, dtSec = 0): Promise<void> {
      for (let i = 0; i < count; i++) {
        renderer.update(dtSec);
        renderer.render();
        if (i % 8 === 7) await renderer.finish();
      }
      await renderer.finish();
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    },
    async measurePerf(frames: number): Promise<PerfReport> {
      scene.preparePerf?.(renderer);
      const intervals: number[] = [];
      const cpu: number[] = [];
      const gpu: number[] = [];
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
        const g = renderer.stats().gpuFrameMs;
        if (g !== null && i > 4) gpu.push(g);
      }
      await renderer.finish();
      return {
        frames,
        frameMsP50: percentile(intervals, 0.5),
        frameMsP95: percentile(intervals, 0.95),
        cpuSubmitMsP50: percentile(cpu, 0.5),
        gpuMsP50: gpu.length ? percentile(gpu, 0.5) : null,
        gpuMsP95: gpu.length ? percentile(gpu, 0.95) : null,
      };
    },
    /** GPU-bound frame time: back-to-back frames, each awaited to completion. */
    async measureGpuBound(frames: number): Promise<{ p50: number; p95: number; gpuTimestampP50: number | null; gpuTimestampP95: number | null }> {
      scene.preparePerf?.(renderer);
      const times: number[] = [];
      const gpu: number[] = [];
      for (let i = 0; i < frames; i++) {
        scene.perfCamera(renderer, i / 60);
        const t = performance.now();
        renderer.update(1 / 60);
        renderer.render();
        await renderer.finish();
        if (i > 3) times.push(performance.now() - t);
        // let the timestamp readback (mapAsync) of this frame resolve before sampling it
        await new Promise((r) => setTimeout(r, 0));
        const g = renderer.stats().gpuFrameMs;
        if (g !== null && i > 3) gpu.push(g);
      }
      return {
        p50: percentile(times, 0.5),
        p95: percentile(times, 0.95),
        gpuTimestampP50: gpu.length ? percentile(gpu, 0.5) : null,
        gpuTimestampP95: gpu.length ? percentile(gpu, 0.95) : null,
      };
    },
    stats(): RendererStats {
      return renderer.stats();
    },
    glowAudit(): string[] {
      return auditWarmEmissivePalette(VFX_GLOW_COLORS as Array<{ name: string; rgb: [number, number, number] }>);
    },
  };
  (window as unknown as { __rumbleV4: typeof api }).__rumbleV4 = api;
  (window as unknown as { __rumbleV4Ready: boolean }).__rumbleV4Ready = true;
}

boot().catch((error) => {
  console.error(error);
  status.textContent = `error: ${error instanceof Error ? error.message : String(error)}`;
  (window as unknown as { __rumbleV4Error: string }).__rumbleV4Error = String(error instanceof Error ? error.stack ?? error.message : error);
});
