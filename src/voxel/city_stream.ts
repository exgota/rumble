import { primeArchitecturalDetails, type ArchitecturalDetail } from './architectural_detail';
import type { HeroVoxelAsset } from './assets';
import { VoxelVolume } from './sculpt';
import type { SanFranciscoCityLayout } from './city_layout';
import { fitRoadSurface, WORDS_PER_QUAD } from './mesher';
import { VoxelOccupancyGrid } from './occupancy';
import { CHUNK_COUNT, chunkCoordsOf, VoxelWorld } from './world';

export const CITY_FORMAT = 0x33534652;
export const MESH_FORMAT = 0x314d4652;

interface StreetAssets {
  cab: HeroVoxelAsset;
  silver: HeroVoxelAsset;
  cableCar: HeroVoxelAsset;
}

interface Metadata {
  assets: Array<{ key: keyof StreetAssets; name: string; pivot: [number, number, number]; grid: [number, number, number, number] }>;
  revision: number;
  layout: SanFranciscoCityLayout;
  road: { first: number; end: number; slots: number[]; heights: number[] };
  details: Array<Pick<ArchitecturalDetail, 'kind' | 'origin' | 'houseId'> & { grid: [number, number, number, number]; runs: number }>;
}

export interface CityStream {
  assets: StreetAssets;
  world: VoxelWorld;
  layout: SanFranciscoCityLayout;
  occupancy: VoxelOccupancyGrid;
  spawn: Map<number, Uint32Array>;
  remaining: Promise<Map<number, Uint32Array>>;
  spawnBytes: number;
  remainingBytes: number;
}

function sections(bytes: Uint8Array, format: number, count: number): Uint8Array[] {
  const header = new Uint32Array(bytes.buffer, bytes.byteOffset, count + 1);
  if (header[0] !== format) throw new Error('Incompatible voxel stream. Rebuild with qa/build_voxel_stream.mjs');
  let offset = header.byteLength;
  const result = [];
  for (let i = 1; i <= count; i++) {
    if (offset + header[i] > bytes.length) throw new Error('Truncated voxel stream');
    result.push(bytes.subarray(offset, offset + header[i]));
    offset += (header[i] + 3) & ~3;
  }
  if (offset !== bytes.length) throw new Error('Unexpected trailing voxel data');
  return result;
}

const words = (bytes: Uint8Array) => new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
const strides = [1, 1024, 524288];

/** Six lossless bytes per greedy quad. Recover the two signed spans in the
 * local face plane, the diagonal flip, all four AO values and the road grade. */
export function decodeMeshes(bytes: Uint8Array, road: VoxelWorld['road']): Map<number, Uint32Array> {
  const [records, packed] = sections(bytes, MESH_FORMAT, 2);
  const descriptors = words(records);
  const stride = packed.length / 6;
  const meshes = new Map<number, Uint32Array>();
  let offset = 0;
  for (let i = 0; i < descriptors.length; i += 2) {
    const id = descriptors[i], count = descriptors[i + 1];
    if (id >= CHUNK_COUNT || meshes.has(id) || offset + count > stride) throw new Error('Invalid mesh range');
    const [x, y, z] = chunkCoordsOf(id);
    const origin = (x + (y << 10) + (z << 19)) * 16;
    const vertices = new Uint32Array(count * WORDS_PER_QUAD);
    for (let j = 0; j < vertices.length; j += WORDS_PER_QUAD, offset++) {
      const start = packed[offset] | (packed[offset + 1 * stride] << 8);
      const u = packed[offset + 2 * stride], v = packed[offset + 3 * stride];
      const normal = u >>> 5;
      const axis = normal >> 1;
      const vertex = origin + (start & 31) + ((start & 992) << 5) + ((start & 31744) << 9) + (normal << 29);
      const du = ((u & 15) + 1) * (u & 16 ? -1 : 1) * strides[(axis + 1) % 3];
      const dv = ((v & 15) + 1) * (v & 16 ? -1 : 1) * strides[(axis + 2) % 3];
      const uFirst = (((u ^ v) >> 4) & 1) === (normal & 1);
      const material = packed[offset + 4 * stride], ao = packed[offset + 5 * stride];
      vertices[j] = vertex;
      vertices[j + 1] = material | ((ao & 3) << 8);
      vertices[j + 2] = vertex + (uFirst ? du : dv);
      vertices[j + 3] = material | ((ao & 12) << 6);
      vertices[j + 4] = vertex + du + dv;
      vertices[j + 5] = material | ((ao & 48) << 4);
      vertices[j + 6] = vertex + (uFirst ? dv : du);
      vertices[j + 7] = material | ((ao & 192) << 2);
    }
    if (road && x * 16 <= road.end && x * 16 + 16 >= road.first) fitRoadSurface(road, vertices);
    meshes.set(id, vertices);
  }
  if (offset !== stride) throw new Error('Incomplete mesh stream');
  return meshes;
}

/** Fine volumes, run-length coded like chunks: `material | (count - 1) << 8` in x, y, z order. */
function decodeDetails(descriptions: Metadata['details'], runs: Uint16Array): ArchitecturalDetail[] {
  let cursor = 0;
  const details = descriptions.map(({ kind, origin, houseId, grid: [x, y, z, size], runs: runCount }) => {
    const end = cursor + runCount;
    if (end > runs.length || x < 1 || y < 1 || z < 1 || !(size > 0)) throw new Error('Invalid architectural detail');
    const volume = new VoxelVolume(x, y, z, size);
    let cell = 0;
    for (; cursor < end; cursor++) {
      const count = (runs[cursor] >> 8) + 1;
      volume.data.fill(runs[cursor] & 255, cell, cell + count);
      cell += count;
    }
    if (cell !== volume.data.length) throw new Error('Incomplete architectural detail runs');
    return houseId === undefined ? { kind, origin, volume } : { kind, origin, volume, houseId };
  });
  if (cursor !== runs.length) throw new Error('Unexpected architectural detail runs');
  return details;
}

export function decodeSpawn(bytes: Uint8Array) {
  const [json, recordBytes, materialBytes, occupancyBytes, meshBytes, assetBytes, detailBytes] = sections(bytes, CITY_FORMAT, 7);
  const { layout, revision, road, assets: descriptions, details } = JSON.parse(new TextDecoder().decode(json)) as Metadata;
  // JSON omits optional properties set to undefined by the generator.
  for (const house of layout.houses) if (house.exposedSideNormal === null) house.exposedSideNormal = undefined;
  const records = words(recordBytes);
  const runs = new Uint16Array(materialBytes.buffer, materialBytes.byteOffset, materialBytes.length / 2);
  const world = new VoxelWorld();
  world.road = { ...road, heights: new Int32Array(road.heights) };
  let first = 0;
  for (let i = 0; i < records.length; i += 5) {
    const end = first + records[i + 2];
    world.restoreChunk(records[i], records[i + 1], runs.subarray(first, end));
    first = end;
  }
  if (first !== runs.length || world.solidVoxelCount !== layout.solidVoxelCount) throw new Error('Inconsistent city voxel count');
  world.revision = revision;
  world.architecturalDetails = decodeDetails(details, new Uint16Array(detailBytes.buffer, detailBytes.byteOffset, detailBytes.length / 2));
  primeArchitecturalDetails(world);
  const occupancy = VoxelOccupancyGrid.restore(records, words(occupancyBytes));
  let offset = 0;
  const assets = {} as StreetAssets;
  for (const description of descriptions) {
    const [x, y, z, size] = description.grid;
    const end = offset + x * y * z;
    if (end > assetBytes.length || x < 1 || y < 1 || z < 1) throw new Error('Invalid street asset dimensions');
    const volume = new VoxelVolume(x, y, z, size);
    volume.data.set(assetBytes.subarray(offset, end));
    assets[description.key] = { name: description.name, pivot: description.pivot, volume };
    offset = end;
  }
  if (offset !== assetBytes.length || !assets.cab || !assets.silver || !assets.cableCar) throw new Error('Incomplete street assets');
  return { world, layout, occupancy, assets, spawn: decodeMeshes(meshBytes, world.road) };
}

async function download(url: URL, onFraction?: (fraction: number) => void) {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`City stream failed (${response.status})`);
  const size = Number(response.headers.get('Content-Length'));
  let body = response.body;
  if (onFraction && size > 0) {
    let received = 0;
    body = body.pipeThrough(new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
      transform(chunk, controller) {
        received += chunk.byteLength;
        onFraction(Math.min(1, received / size));
        controller.enqueue(chunk);
      },
    }));
  }
  const decompressed = body.pipeThrough(new DecompressionStream('gzip'));
  return { data: new Uint8Array(await new Response(decompressed).arrayBuffer()), size };
}

/** Request the spawn corridor before the surrounding blocks. The first packet
 * contains the whole mutable world, so offscreen shadows and collisions work. */
export async function loadSanFranciscoCity(onSpawnBytes?: (fraction: number) => void): Promise<CityStream> {
  const first = await download(new URL('./city_data/san_francisco_spawn.bin', import.meta.url), onSpawnBytes);
  const blocks = download(new URL('./city_data/san_francisco_blocks.bin', import.meta.url));
  const city = decodeSpawn(first.data);
  const stream: CityStream = {
    ...city,
    spawnBytes: first.size,
    remainingBytes: 0,
    remaining: blocks.then(({ data, size }) => {
      stream.remainingBytes = size;
      return decodeMeshes(data, city.world.road);
    }),
  };
  return stream;
}
