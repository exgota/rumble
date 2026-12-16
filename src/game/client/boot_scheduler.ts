import { VoxelChunk, VoxelWorld } from '../../voxel/world';
import { VoxelVolume } from '../../voxel/sculpt';
import { VoxelOccupancyGrid } from '../../voxel/occupancy';
import { buildingPhase, downloadPhase, type bootLoader } from '../../ui/v4_shell/bootLoader';
import type { RumbleV4Renderer } from '../../render/v4/renderer';
import type { BootCity, BootMessage } from './boot_worker';
import { createSanFranciscoCity } from '../city/san_francisco_city';

type Progress = ReturnType<typeof bootLoader>;

// Unlike a resolved promise, a task boundary gives input and paint a turn.
export function yieldBoot(): Promise<void> {
  const scheduler = (globalThis as typeof globalThis & { scheduler?: { yield(): Promise<void> } }).scheduler;
  return scheduler ? scheduler.yield() : new Promise(resolve => setTimeout(resolve, 0));
}

function prepareCity(webgpu: boolean, progress: Progress) {
  const worker = new Worker(new URL('./boot_worker.ts', import.meta.url), { type: 'module', name: 'San Francisco' });
  return new Promise<BootCity>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<BootMessage>) => {
      if ('downloaded' in data) progress(0.12 * data.downloaded, downloadPhase);
      else if ('built' in data) progress(0.12 + 0.5 * data.built, buildingPhase);
      else if ('error' in data) reject(new Error(data.error));
      else resolve(data.city);
    };
    worker.onerror = event => reject(new Error(event.message));
    worker.postMessage({ webgpu });
  }).finally(() => worker.terminate());
}

export async function installCity(renderer: RumbleV4Renderer, progress: Progress) {
  const start = performance.now();
  const city = await prepareCity(renderer.backendKind === 'webgpu', progress);
  performance.measure('Worker city decode and meshing', { start });
  const { world, occupancy, blocks, scenery, geometry } = city;
  // Structured clone preserves the typed arrays and object identity, but strips prototypes.
  Object.setPrototypeOf(world, VoxelWorld.prototype);
  Object.setPrototypeOf(occupancy, VoxelOccupancyGrid.prototype);
  for (const chunk of world.chunks) if (chunk) Object.setPrototypeOf(chunk, VoxelChunk.prototype);
  for (const asset of Object.values(city.assets)) Object.setPrototypeOf(asset.volume, VoxelVolume.prototype);
  for (const volume of geometry.keys()) Object.setPrototypeOf(volume, VoxelVolume.prototype);
  const details = world.architecturalDetails;
  world.architecturalDetails = [];
  await yieldBoot();
  const uploadStart = performance.now();
  // Install the two coarse packets before publishing any detail. Otherwise streamWorld
  // synchronously meshes every volume, then rescans every cell when the second packet arrives.
  await renderer.streamWorld({ ...city, remaining: yieldBoot().then(() => blocks) });
  await yieldBoot();
  // Prime the existing geometry cache through its normal allocator and upload path. The
  // public placement calls below then share it, including the normal live edit machinery.
  let words = 0;
  for (const record of geometry.values()) words += record.encoded.words.length;
  renderer['compactHeap'](words);
  let deadline = performance.now() + 3;
  let installed = 0;
  for (const [volume, record] of geometry) {
    const batches = record.batches.map(({ cells }) => ({ cells, meshId: renderer['nextMeshId']++, quads: 0 }));
    const entry = renderer['createGeometry'](volume, batches, record.encoded);
    entry.solidVoxels = record.solidVoxels;
    if (entry.solidVoxels !== undefined) entry.mirror = volume.data.slice();
    for (let index = 0; index < batches.length; index++) {
      renderer['uploadBatch'](batches[index], record.batches[index].words);
      if (performance.now() >= deadline) {
        await yieldBoot();
        deadline = performance.now() + 3;
      }
    }
    progress(0.62 + 0.1 * ++installed / geometry.size, buildingPhase);
  }
  geometry.clear();
  performance.measure('Mesh and occupancy uploads', { start: uploadStart });
  const simulationCity = createSanFranciscoCity(world, city.layout);
  const store = simulationCity.store;
  const collisionStart = performance.now();
  // Incremental equivalent of SharedVoxelStore's pristine snapshot. The first
  // createVoxels() resets the reference counts and primes support on this same world.
  for (const detail of details) {
    const volume = detail.volume;
    store['pristineVolumes'].set(detail, { volume, shared: detail.shared });
    if (!store['pristineCells'].has(volume)) store['pristineCells'].set(volume, volume.data.slice());
    store['downsample'](detail);
    world.architecturalDetails.push(detail);
    if (performance.now() >= deadline) {
      progress(0.72 + 0.08 * world.architecturalDetails.length / details.length, buildingPhase);
      await yieldBoot();
      deadline = performance.now() + 3;
    }
  }
  for (const index of store['dirtyFineChunks']) {
    store['pristineFineByChunk'][index] = new Map(store['fineByChunk'][index]);
    store['pristineFineMaterialByChunk'][index] = store['fineMaterialByChunk'][index]!.slice();
    if (performance.now() >= deadline) {
      await yieldBoot();
      deadline = performance.now() + 3;
    }
  }
  store['dirtyFineChunks'].clear();
  performance.measure('Collision index', { start: collisionStart });
  renderer.syncArchitecturalDetails([]);
  for (const [volume, options] of scenery) renderer.addVoxelEntity(volume, options);
  renderer.setOverheadWires(city.layout.overheadWires);
  await yieldBoot();
  return { world, assets: city.assets, layout: city.layout, simulationCity };
}
