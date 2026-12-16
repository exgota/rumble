import { meshBrick, type CellBox } from '../render/v4/architectural_geometry';
import type { VoxelVolume } from './sculpt';
import { meshChunkSnapshot } from './mesher';
import type { VoxelWorld } from './world';

export interface MeshRequest { id: number; generation: number; samples: Uint8Array; detail?: { volume: VoxelVolume; box: CellBox } }
export interface MeshResponse { id: number; generation: number; words: Uint32Array }
export interface MeshSlice { meshes: MeshResponse[]; workerMs: number }

let road: VoxelWorld['road'];
const queue = new Map<number, MeshRequest>();
const channel = new MessageChannel();
let scheduled = false;

// Yield to the message loop between slices so a burst of edits can replace
// queued snapshots. The main thread independently rejects obsolete replies.
channel.port1.onmessage = () => {
  const start = performance.now();
  const meshes: MeshResponse[] = [];
  for (const [id, job] of queue) {
    queue.delete(id);
    meshes.push({ id, generation: job.generation, words: job.detail ? meshBrick(job.detail.volume, job.detail.box) : meshChunkSnapshot(id, job.samples, road) });
    if (performance.now() - start >= 1.0) break;
  }
  const slice: MeshSlice = { meshes, workerMs: performance.now() - start };
  self.postMessage(slice, { transfer: meshes.map((mesh) => mesh.words.buffer as ArrayBuffer) });
  scheduled = queue.size > 0;
  if (scheduled) channel.port2.postMessage(null);
};

self.onmessage = ({ data }: MessageEvent<{ road?: VoxelWorld['road']; jobs?: MeshRequest[] }>) => {
  if (!data.jobs) { road = data.road; return; }
  for (const job of data.jobs) queue.set(job.id, job);
  if (!scheduled) { scheduled = true; channel.port2.postMessage(null); }
};
