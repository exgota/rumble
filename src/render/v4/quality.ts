import type { GpuTiming } from './gpu_timing';

export const QUALITY_PRESETS = {
  'desktop-ultra': { targetMs: 1000 / 120, minScale: 0.45, maxScale: 1, startHeight: 720, contactRays: 1, volumeSteps: 28, debris: 6144, cacheChunks: 512, bloomLevels: 5 },
  'laptop-high': { targetMs: 1000 / 90, minScale: 0.5, maxScale: 0.75, startHeight: 720, contactRays: 0, volumeSteps: 16, debris: 3072, cacheChunks: 128, bloomLevels: 4 },
  'mobile-webgl2': { targetMs: 1000 / 60, minScale: 0.5, maxScale: 0.6, startHeight: 480, contactRays: 0, volumeSteps: 12, debris: 1024, cacheChunks: 32, bloomLevels: 3 },
} as const;
export type QualityPreset = keyof typeof QUALITY_PRESETS;
export type QualitySettings = (typeof QUALITY_PRESETS)[QualityPreset];

const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n));

/** PID control on completed GPU frames. A small reserve absorbs short spikes.
 * Only change after a sustained error, at most five percent per adjustment.
 * Fence-only diagnostic samples and late results from an old size are excluded. */
export class ResolutionController {
  scale: number;
  changes = 0;
  private movingAverage = 0;
  private integral = 0;
  private previousError = 0;
  private previousFrame = -1;
  private settleUntil = 4;
  private samples = 0;

  constructor(
    readonly settings: QualitySettings,
    readonly enabled: boolean,
    readonly targetMs: number,
    height: number,
    fixedScale?: number,
  ) {
    if (!(targetMs > 0) || !Number.isFinite(targetMs)) throw new RangeError('GPU target must be a positive duration');
    const requested = fixedScale ?? settings.startHeight / Math.max(height, 1);
    if (!Number.isFinite(requested)) throw new RangeError('Invalid resolution scale');
    this.scale = fixedScale !== undefined && !enabled ? clamp(requested, 0.4, 1) : clamp(requested, settings.minScale, settings.maxScale);
  }

  observe(sample: GpuTiming, submitted: number): void {
    if (!this.enabled || sample.isolated || sample.frame <= this.previousFrame || sample.frame < this.settleUntil) return;
    this.previousFrame = sample.frame;
    const ms = sample.elapsedMs;
    if (!Number.isFinite(ms) || ms <= 0) return;
    const next = Math.min(ms, this.targetMs * 2.0);
    this.movingAverage = this.movingAverage ? this.movingAverage * 0.74 + next * 0.26 : next;
    const error = 0.92 - this.movingAverage / this.targetMs;
    if (Math.abs(error) < 0.055) {
      this.samples = 0;
      this.integral *= 0.72;
      this.previousError = error;
      return;
    }
    if (++this.samples < (error < 0 ? 4 : 10)) return;
    this.samples = 0;
    const derivative = error - this.previousError;
    this.previousError = error;
    this.integral = clamp(this.integral + error, -0.25, 0.25);
    const delta = clamp(0.34 * error + 0.08 * this.integral + 0.05 * derivative, -0.05, 0.05);
    const scale = clamp(this.scale * (1.0 + delta), this.settings.minScale, this.settings.maxScale);
    if (Math.abs(scale - this.scale) < 0.002) { this.integral = 0; return; }
    this.scale = scale;
    this.changes++;
    this.settleUntil = submitted + 2;
    this.movingAverage = 0;
  }
}
