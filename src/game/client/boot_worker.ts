import { loadSanFranciscoCity, type CityStream } from '../../voxel/city_stream';
import { meshVolume } from '../../voxel/mesher';
import type { VoxelVolume } from '../../voxel/sculpt';
import { meshBrick, meshVolumeBrick, partitionIntoBricks, type CellBox } from '../../render/v4/architectural_geometry';
import { encodeSparseVolume, type SparseVolume } from '../../render/v4/sparse_bricks';
import type { RumbleV4Renderer, VoxelEntityOptions } from '../../render/v4/renderer';
import { extendCityView } from '../city/exchange_scenery';

interface Geometry {
  encoded: SparseVolume;
  solidVoxels?: number;
  batches: { cells?: CellBox; words: Uint32Array }[];
}
export interface BootCity extends Omit<CityStream, 'remaining'> {
  blocks: Map<number, Uint32Array>;
  scenery: [VoxelVolume, VoxelEntityOptions?][];
  geometry: Map<VoxelVolume, Geometry>;
}
export type BootMessage = { downloaded: number } | { built: number } | { city: BootCity } | { error: string };

function publish(message: BootMessage, transfer: ArrayBuffer[] = []) {
  self.postMessage(message, { transfer });
}

// Send each backing store once, preserving aliases between templates and placements.
function buffers(value: unknown, unique = new Set<ArrayBuffer>()) {
  if (ArrayBuffer.isView(value)) unique.add(value.buffer as ArrayBuffer);
  else if (value instanceof Map) {
    for (const [key, item] of value) {
      buffers(key, unique);
      buffers(item, unique);
    }
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) buffers(item, unique);
  }
  return unique;
}

async function prepare(webgpu: boolean) {
  const stream = await loadSanFranciscoCity(fraction => publish({ downloaded: fraction }));
  publish({ built: 0 });
  const blocks = await stream.remaining;
  const { remaining, ...spawn } = stream;
  const scenery: BootCity['scenery'] = [];
  // The scenery generator only emits placements. Keep their shared templates intact.
  const collector: Pick<RumbleV4Renderer, 'addVoxelEntity'> = {
    addVoxelEntity: (volume, options) => scenery.push([volume, options]),
  };
  extendCityView(collector as RumbleV4Renderer);
  const geometry = new Map<VoxelVolume, Geometry>();
  const architecture = new Set(spawn.world.architecturalDetails.map(detail => detail.volume));
  const volumes = new Set([...architecture, ...scenery.map(([volume]) => volume), spawn.assets.cableCar.volume]);
  let completed = 0, total = 0, previous = 0;
  for (const volume of volumes) total += volume.data.length;
  for (const volume of volumes) {
    const fine = architecture.has(volume);
    // Same subdivision policy as RumbleV4Renderer.addVoxelEntity.
    const batches = fine || (webgpu && volume.data.length >= 1 << 21)
      ? partitionIntoBricks(volume).map(cells => ({ cells, words: fine ? meshBrick(volume, cells) : meshVolumeBrick(volume, cells) }))
      : [{ words: meshVolume(volume) }];
    geometry.set(volume, { encoded: encodeSparseVolume(volume), batches, solidVoxels: fine ? volume.solidCount : undefined });
    completed += volume.data.length;
    if (completed / total - previous >= 0.01) {
      previous = completed / total;
      publish({ built: previous });
    }
  }
  const city = { ...spawn, blocks, scenery, geometry };
  publish({ city }, [...buffers(city)]);
}

self.onmessage = ({ data }: MessageEvent<{ webgpu: boolean }>) => {
  void prepare(data.webgpu).catch(error => publish({ error: String(error) }));
};
