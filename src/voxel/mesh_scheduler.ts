import { meshBrick, type CellBox } from '../render/v4/architectural_geometry';
import type { VoxelVolume } from './sculpt';
import type { Vec3 } from '../shared/v4_protocol';
import { chunkCoordsOf, WORLD_ORIGIN, type VoxelWorld } from './world';
import { snapshotChunk, meshWorldChunk } from './mesher';
import type { MeshRequest, MeshSlice } from './mesh_worker';

export interface MeshQueueStats {
  pending: number;
  applied: number;
  obsolete: number;
  peakApplyMs: number;
  lastApplyMs: number;
  peakWorkerSliceMs: number;
  totalWorkerMs: number;
  worker: boolean;
}

/** Occupancy is uploaded by the renderer immediately. Only geometry is deferred.
 * The generation belongs to the padded snapshot, not the owning voxel chunk:
 * editing a neighbour can change this mesh without changing its chunk version. */
export class MeshScheduler {
  private worker?: Worker;
  private generation = 0;
  private readonly pending = new Map<number, number>();
  private readonly ready = new Map<number, Uint32Array>();
  private readonly waiting: Array<() => void> = [];
  private readonly stats: MeshQueueStats = { pending: 0, applied: 0, obsolete: 0, peakApplyMs: 0, lastApplyMs: 0, peakWorkerSliceMs: 0, totalWorkerMs: 0, worker: false };

  constructor(private readonly world: VoxelWorld, private readonly apply: (meshes: ReadonlyMap<number, Uint32Array>) => void) {
    if (typeof Worker === 'undefined') return;
    try {
      this.worker = new Worker(new URL('./mesh_worker.ts', import.meta.url), { type: 'module', name: 'voxel meshing' });
      this.worker.onmessage = (event: MessageEvent<MeshSlice>) => this.receive(event.data);
      this.worker.onerror = () => this.fallback();
      this.worker.postMessage({ road: world.road });
      this.stats.worker = true;
    } catch { this.fallback(); }
  }

  // Negative keys separate architectural mesh ids from the world chunk namespace.
  private readonly details = new Map<number, { volume: VoxelVolume; box: CellBox; upload: (words: Uint32Array) => void }>();

  enqueueDetail(volume: VoxelVolume, batches: { meshId: number; jobId?: number; cells?: CellBox }[], upload: (index: number, words: Uint32Array) => void) {
    const generation = ++this.generation;
    const jobs = batches.map(({ meshId, jobId, cells }, index) => {
      const id = -(jobId ?? meshId);
      this.details.set(id, { volume, box: cells!, upload: words => upload(index, words) });
      this.ready.delete(id);
      this.pending.set(id, generation);
      return { id, generation, samples: new Uint8Array(), detail: { volume, box: cells! } };
    });
    // A single structured clone shares one volume snapshot between all of this frame's jobs.
    if (this.worker) this.worker.postMessage({ jobs });
    else this.fallback();
  }

  private fallback(): void {
    this.worker?.terminate();
    this.worker = undefined;
    this.stats.worker = false;
    for (const key of this.pending.keys()) {
      const detail = this.details.get(key);
      this.ready.set(key, detail ? meshBrick(detail.volume, detail.box) : meshWorldChunk(this.world, key));
    }
    this.pending.clear();
    this.notify();
  }

  enqueue(ids: number[], camera: Vec3): void {
    if (!this.worker) {
      for (const id of ids) this.ready.set(id, meshWorldChunk(this.world, id));
      return;
    }
    const generation = ++this.generation;
    const jobs: MeshRequest[] = [];
    const distances = new Map<number, number>();
    for (const id of ids) {
      const [x, y, z] = chunkCoordsOf(id);
      const dx = WORLD_ORIGIN[0] + (x + 0.5) * 3.2 - camera[0];
      const dy = WORLD_ORIGIN[1] + (y + 0.5) * 3.2 - camera[1];
      const dz = WORLD_ORIGIN[2] + (z + 0.5) * 3.2 - camera[2];
      distances.set(id, dx * dx + dy * dy + dz * dz);
      this.ready.delete(id);
      this.pending.set(id, generation);
      jobs.push({ id, generation, samples: snapshotChunk(this.world, id) });
    }
    jobs.sort((a, b) => distances.get(a.id)! - distances.get(b.id)!);
    this.worker.postMessage({ jobs }, jobs.map((job) => job.samples.buffer as ArrayBuffer));
  }

  private receive(slice: MeshSlice): void {
    this.stats.totalWorkerMs += slice.workerMs;
    this.stats.peakWorkerSliceMs = Math.max(this.stats.peakWorkerSliceMs, slice.workerMs);
    for (const result of slice.meshes) {
      if (this.pending.get(result.id) !== result.generation) { this.stats.obsolete++; continue; }
      this.pending.delete(result.id);
      this.ready.set(result.id, result.words);
    }
    this.notify();
  }

  private notify(): void {
    if (!this.pending.size) for (const resolve of this.waiting.splice(0)) resolve();
  }

  commitFrame(budgetMs = 1.5): void {
    this.stats.lastApplyMs = 0;
    if (!this.ready.size) return;
    const start = performance.now();
    do {
      const batch = new Map<number, Uint32Array>();
      for (const [id, words] of this.ready) {
        const detail = this.details.get(id);
        if (detail) {
          this.details.delete(id);
          detail.upload(words);
          this.stats.applied++;
          if (performance.now() - start >= budgetMs) { this.ready.delete(id); break; }
        } else batch.set(id, words);
        this.ready.delete(id);
        if (batch.size === 16) break;
      }
      if (batch.size) this.apply(batch);
      this.stats.applied += batch.size;
      this.stats.lastApplyMs = performance.now() - start;
    } while (this.ready.size && this.stats.lastApplyMs < budgetMs);
    this.stats.peakApplyMs = Math.max(this.stats.peakApplyMs, this.stats.lastApplyMs);
  }

  async flush(): Promise<void> {
    while (this.pending.size) await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.commitFrame(Infinity);
  }

  statistics(): MeshQueueStats { return { ...this.stats, pending: this.pending.size + this.ready.size }; }

  dispose(): void {
    this.worker?.terminate();
    this.pending.clear();
    this.ready.clear();
    this.details.clear();
    this.notify();
  }
}
