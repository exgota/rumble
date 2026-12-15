/** WebGPU pass intervals overlap on tiled GPUs. Keep the original timestamps and
 * measure serial pass cost separately so the two never get added together. */
export interface GpuTiming {
  frame: number;
  elapsedMs: number;
  passMs: Record<string, number>;
  startsMs?: number[];
  isolated: boolean;
}

export class GpuTimings {
  isolate = false;
  latest: GpuTiming | null = null;
  profile: GpuTiming | null = null;
  onSample?: (sample: GpuTiming) => void;

  publish(frame: number, elapsedMs: number, passMs: Record<string, number>, isolated: boolean, startsMs?: number[]): void {
    if (!(elapsedMs > 0) || Object.values(passMs).some((duration) => !(duration >= 0))) return;
    const sample = { frame, elapsedMs, passMs, isolated, startsMs };
    if (isolated) this.profile = sample;
    else if (frame > (this.latest?.frame ?? -1)) this.latest = sample;
    this.onSample?.(sample);
  }
}
