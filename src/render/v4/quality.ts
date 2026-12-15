import type { GpuTiming } from './gpu_timing';

export const QUALITY_PRESETS = {
  'desktop-ultra': { targetMs: 1000 / 120, minScale: 0.82, maxScale: 1, startHeight: 1080, contactRays: 1, volumeSteps: 28, debris: 6144, leaves: 28672, cacheChunks: 512, bloomLevels: 5 },
  'laptop-high': { targetMs: 1000 / 90, minScale: 0.75, maxScale: 0.9, startHeight: 900, contactRays: 0, volumeSteps: 16, debris: 3072, leaves: 16384, cacheChunks: 128, bloomLevels: 4 },
  'mobile-webgl2': { targetMs: 1000 / 60, minScale: 0.5, maxScale: 0.6, startHeight: 480, contactRays: 0, volumeSteps: 12, debris: 1024, leaves: 4096, cacheChunks: 32, bloomLevels: 3 },
} as const;
export type QualityPreset = keyof typeof QUALITY_PRESETS;
export type QualitySettings = (typeof QUALITY_PRESETS)[QualityPreset];

const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n));

/** Internal pixels that measured headroom may reach above a preset's maximum scale. */
const HEADROOM_PIXEL_BUDGET = 1920 * 1080;
/** After resolution above the preset maximum had to be reduced, do not climb again for this long. */
const HEADROOM_RECOVERY_FRAMES = 600;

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
  private recentCost = 0;
  private editingUntil = -1;
  private lastAdjustment = -1;
  private outputPixels = 0;
  private floor = 0;
  private recoveringUntil = 0;

  constructor(
    readonly settings: QualitySettings,
    readonly enabled: boolean,
    readonly targetMs: number,
    height: number,
    fixedScale?: number,
    private readonly measuredHeadroom = false,
  ) {
    if (!(targetMs > 0) || !Number.isFinite(targetMs)) throw new RangeError('GPU target must be a positive duration');
    const requested = fixedScale ?? settings.startHeight / Math.max(height, 1);
    if (!Number.isFinite(requested)) throw new RangeError('Invalid resolution scale');
    this.scale = fixedScale !== undefined && !enabled ? clamp(requested, 0.4, 1) : clamp(requested, settings.minScale, settings.maxScale);
  }

  /** The lobby can spend more pixels than live play, even on the fallback backend. */
  setFloor(scale: number) {
    if (!this.enabled) return;
    this.floor = clamp(scale, 0, 1);
    this.scale = clamp(this.scale, this.minimumScale, this.maximumScale);
  }

  private get minimumScale(): number {
    return Math.max(this.settings.minScale, this.floor);
  }

  private get maximumScale(): number {
    const maxScale = Math.max(this.settings.maxScale, this.floor);
    return this.outputPixels ? clamp(Math.sqrt(HEADROOM_PIXEL_BUDGET / this.outputPixels), maxScale, 1) : maxScale;
  }

  /** Resolution earned above the preset maximum keeps its pixel count on a new output
   * size, never below the starting scale for that size. Old timings no longer apply. */
  outputResized(width: number, height: number, frame: number): void {
    const pixels = width * height;
    const previous = this.outputPixels;
    if (!this.enabled || !this.measuredHeadroom || pixels === previous) return;
    this.outputPixels = pixels;
    if (!previous) return;
    const { startHeight, maxScale } = this.settings;
    if (this.scale > maxScale) {
      const startingScale = clamp(startHeight / height, this.minimumScale, this.maximumScale);
      const scale = clamp(this.scale * Math.sqrt(previous / pixels), startingScale, this.maximumScale);
      if (scale !== this.scale) this.changes++;
      this.scale = scale;
    }
    this.movingAverage = this.recentCost = this.integral = this.samples = 0;
    this.settleUntil = Math.max(this.settleUntil, frame + 1);
  }

  /** A structural change invalidates cached shadows and lighting. Reserve room
   * for the rebuild before it reaches the asynchronous timestamp readback. */
  worldChanged(frame: number): void {
    if (!this.enabled) return;
    const newBurst = frame > this.editingUntil;
    this.editingUntil = frame + 24;
    if (newBurst && this.recentCost * this.scale ** 2 > this.targetMs * 0.74) this.adjust(-0.05, frame);
  }

  private adjust(delta: number, frame: number): void {
    if (this.lastAdjustment === frame) return;
    const scale = clamp(this.scale * (1.0 + delta), this.minimumScale, this.maximumScale);
    if (Math.abs(scale - this.scale) < 0.002) { this.integral = 0; return; }
    if (this.outputPixels && scale < this.scale && this.scale > this.settings.maxScale) this.recoveringUntil = frame + HEADROOM_RECOVERY_FRAMES;
    this.scale = scale;
    this.changes++;
    this.lastAdjustment = frame;
    this.settleUntil = frame + 2;
    this.movingAverage = 0;
    this.samples = 0;
  }

  observe(sample: GpuTiming, submitted: number): void {
    if (!this.enabled || sample.isolated || sample.frame <= this.previousFrame || sample.frame < this.settleUntil) return;
    this.previousFrame = sample.frame;
    const ms = sample.elapsedMs;
    if (!Number.isFinite(ms) || ms <= 0) return;
    const next = Math.min(ms, this.targetMs * 2.0);
    this.movingAverage = this.movingAverage ? this.movingAverage * 0.74 + next * 0.26 : next;
    // A brief cheap view should not consume all the headroom needed when
    // turning back into the street. Track a decaying cost per unit image area.
    const spare = this.movingAverage < this.targetMs * 0.64;
    this.recentCost = Math.max(this.recentCost * (spare ? 0.975 : 0.997), this.movingAverage / (this.scale * this.scale));
    const editing = sample.frame <= this.editingUntil;
    const protectedMs = Math.max(this.movingAverage, this.recentCost * this.scale * this.scale * 0.90);
    const error = (editing ? 0.82 : 0.88) - protectedMs / this.targetMs;
    if (Math.abs(error) < 0.055) {
      this.samples = 0;
      this.integral *= 0.72;
      this.previousError = error;
      return;
    }
    if (error * this.previousError < 0) this.samples = 0;
    const derivative = error - this.previousError;
    this.previousError = error;
    const recovering = submitted < this.recoveringUntil && this.scale >= this.settings.maxScale;
    if ((editing || recovering) && error > 0) { this.samples = 0; return; }
    if (++this.samples < (error < 0 ? 3 : spare ? 14 : 24)) return;
    this.samples = 0;
    this.integral = clamp(this.integral + error, -0.25, 0.25);
    const delta = clamp(0.34 * error + 0.08 * this.integral + 0.05 * derivative, -0.05, spare ? 0.05 : 0.035);
    this.adjust(delta, submitted);
  }
}
