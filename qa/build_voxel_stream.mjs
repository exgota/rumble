#!/usr/bin/env node
// Rebuild after changing geometry, materials, occupancy, AO packing or the city seed.
//   ./run_slot -- node qa/build_voxel_stream.mjs [--verify]
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const output = new URL('../src/voxel/city_data/', import.meta.url);
const module = await build({
  stdin: {
    contents: `
      export { buildCybercabAsset, buildCableCarAsset } from './src/voxel/assets';
      export { buildFirstPersonHands } from './src/voxel/assets_hands';
      export { buildSanFranciscoVoxelWorld } from './src/voxel/city';
      export { CITY_FORMAT, MESH_FORMAT, decodeMeshes, decodeSpawn } from './src/voxel/city_stream';
      export { VoxelOccupancyGrid, SLOT_WORDS } from './src/voxel/occupancy';
      export { WorldMeshCache } from './src/voxel/mesher';
      export { chunkCoordsOf, WORLD_ORIGIN, CHUNKS_X, CHUNKS_Y, GRID_X, GRID_Y, GRID_Z } from './src/voxel/world';
    `,
    resolveDir: root,
  },
  write: false, bundle: true, platform: 'node', format: 'esm',
});
const {
  buildCybercabAsset, buildCableCarAsset, buildFirstPersonHands, buildSanFranciscoVoxelWorld, VoxelOccupancyGrid, WorldMeshCache, chunkCoordsOf, WORLD_ORIGIN,
  CITY_FORMAT, MESH_FORMAT, decodeMeshes, decodeSpawn, SLOT_WORDS,
  CHUNKS_X, CHUNKS_Y, GRID_X, GRID_Y, GRID_Z,
} = await import('data:text/javascript;base64,' + Buffer.from(module.outputFiles[0].contents).toString('base64'));

function buffer(view) { return Buffer.from(view.buffer, view.byteOffset, view.byteLength); }
function sections(format, ...data) {
  const header = new Uint32Array([format, ...data.map((bytes) => bytes.byteLength)]);
  return Buffer.concat([buffer(header), ...data.flatMap((bytes) => [buffer(bytes), Buffer.alloc((-bytes.byteLength) & 3)])]);
}

const { world, layout } = buildSanFranciscoVoxelWorld(1337);
layout.buildMs = 0;
const meshes = new WorldMeshCache(false);
meshes.rebuildAll(world);
const occupancy = new VoxelOccupancyGrid(world.allocatedChunkCount);
occupancy.buildAll(world);
const entries = [], runs = [], spawn = [], remaining = [];
for (const chunk of world.chunks) {
  if (!chunk?.solidCount) continue;
  const voxels = chunk.voxels;
  const first = runs.length;
  let ceiling = 0;
  for (let i = 0; i < voxels.length;) {
    const start = i;
    const material = voxels[i];
    do {
      if (material) ceiling = Math.max(ceiling, ((i >> 4) & 15) + 1);
      i++;
    } while (i - start < 256 && i < voxels.length && voxels[i] === material);
    runs.push(material | ((i - start - 1) << 8));
  }
  entries.push(chunk.index, chunk.version, runs.length - first, occupancy.chunkAlbedo[chunk.index], ceiling);
  const x = WORLD_ORIGIN[0] + (chunk.cx + 0.5) * 3.2;
  const z = WORLD_ORIGIN[2] + (chunk.cz + 0.5) * 3.2;
  const corridor = Math.abs(x) < (z > -20 ? 24 : 36);
  const words = meshes.chunkMeshes.get(chunk.index);
  if (words) (corridor ? spawn : remaining).push([chunk.index, words]);
}

const signedSpan = (delta) => (Math.abs(delta) - 1) | (delta < 0 ? 16 : 0);
function encodeMeshes(chunks) {
  const directory = [];
  const packed = Buffer.alloc(chunks.reduce((size, [, vertices]) => size + vertices.length / 8 * 6, 0));
  let cursor = 0;
  for (const [id, vertices] of chunks) {
    directory.push(id, vertices.length / 8);
    const [cx, cy, cz] = chunkCoordsOf(id);
    for (let i = 0; i < vertices.length; i += 8) {
      const corner = vertices[i], opposite = vertices[i + 4];
      const normal = corner >>> 29;
      const axis = normal >> 1;
      const x = corner & 1023, y = (corner >>> 10) & 511, z = (corner >>> 19) & 1023;
      const dx = (opposite & 1023) - x, dy = ((opposite >>> 10) & 511) - y, dz = ((opposite >>> 19) & 1023) - z;
      const u = axis === 0 ? dy : axis === 1 ? dz : dx;
      const v = axis === 0 ? dz : axis === 1 ? dx : dy;
      const position = (x - cx * 16) | ((y - cy * 16) << 5) | ((z - cz * 16) << 10);
      packed[cursor++] = position;
      packed[cursor++] = position >>> 8;
      packed[cursor++] = signedSpan(u) | (normal << 5);
      packed[cursor++] = signedSpan(v);
      packed[cursor++] = vertices[i + 1] & 255;
      let ao = 0;
      for (let j = 0; j < 4; j++) ao |= ((vertices[i + j * 2 + 1] >>> 8) & 3) << (j * 2);
      packed[cursor++] = ao;
    }
  }
  // Group byte planes before DEFLATE so repeated AO and materials compress.
  const planes = Buffer.alloc(packed.length);
  const count = packed.length / 6;
  for (let q = 0; q < count; q++) for (let k = 0; k < 6; k++) planes[k * count + q] = packed[6 * q + k];
  return sections(MESH_FORMAT, new Uint32Array(directory), planes);
}

const assets = { cab: buildCybercabAsset(), silver: buildCybercabAsset('silver'), cableCar: buildCableCarAsset(), hands: buildFirstPersonHands() };
const assetData = Buffer.concat(Object.values(assets).map((asset) => buffer(asset.volume.data)));
const metadata = Buffer.from(JSON.stringify({
  assets: Object.entries(assets).map(([key, { name, volume, pivot }]) => ({
    key, name, pivot, grid: [volume.sx, volume.sy, volume.sz, volume.voxelSizeM],
  })),
  layout, revision: world.revision, road: { ...world.road, heights: Array.from(world.road.heights) },
}, (key, value) => key === 'exposedSideNormal' && value === undefined ? null : value));
const city = sections(CITY_FORMAT, metadata, new Uint32Array(entries), new Uint16Array(runs),
  occupancy.pool.subarray(0, occupancy.highWater * SLOT_WORDS), encodeMeshes(spawn), assetData);
const blocks = encodeMeshes(remaining);
const packets = { spawn: gzipSync(city, { level: 9 }), blocks: gzipSync(blocks, { level: 9 }) };

// Decode with the actual runtime and compare every byte before writing either packet.
const restored = decodeSpawn(gunzipSync(packets.spawn));
const rest = decodeMeshes(gunzipSync(packets.blocks), restored.world.road);
assert.deepEqual(restored.layout, layout);
assert.deepEqual(restored.assets, assets);
assert.equal(restored.world.solidVoxelCount, world.solidVoxelCount);
for (const chunk of world.chunks) if (chunk?.solidCount) {
  assert.equal(Buffer.compare(buffer(chunk.voxels), buffer(restored.world.chunkAt(chunk.index).voxels)), 0, 'voxel chunk ' + chunk.index);
}
assert.deepEqual(restored.occupancy.table, occupancy.table);
assert.deepEqual(restored.occupancy.skyline, occupancy.skyline);
assert.deepEqual(restored.occupancy.chunkAlbedo, occupancy.chunkAlbedo);
assert.deepEqual(restored.occupancy.pool.subarray(0, occupancy.pool.length), occupancy.pool);
assert.equal(restored.spawn.size + rest.size, meshes.chunkMeshes.size);
for (const [id, words] of meshes.chunkMeshes) {
  const loaded = restored.spawn.get(id) ?? rest.get(id);
  assert.equal(Buffer.compare(buffer(loaded), buffer(words)), 0, 'packed mesh ' + id);
}

const verify = process.argv.includes('--verify');
if (verify) {
  // Flood the actual decoded scene before any world edits. The narrowest
  // valid connection is a shared voxel face, as in the carving solver.
  const blocks = restored.world.chunks.map((chunk) => chunk?.solidCount ? chunk.voxels.slice() : null);
  const queue = new Uint32Array(restored.world.solidVoxelCount);
  const offsets = [1, -1, 1024, -1024, 524288, -524288];
  const root = restored.world.chunks.find((chunk) => chunk?.solidCount);
  assert.ok(root);
  const start = blocks[root.index].findIndex((value) => value !== 0);
  blocks[root.index][start] = 0;
  queue[0] = (root.cx * 16 + (start & 15)) |
    ((root.cy * 16 + ((start >> 4) & 15)) << 10) | ((root.cz * 16 + (start >> 8)) << 19);
  let count = 1;
  for (let head = 0; head < count; head++) {
    for (const offset of offsets) {
      const key = queue[head] + offset;
      const i = key & 1023, j = (key >> 10) & 511, k = key >>> 19;
      if (i >= GRID_X || j >= GRID_Y || k >= GRID_Z) continue;
      const row = blocks[(i >> 4) + CHUNKS_X * ((j >> 4) + CHUNKS_Y * (k >> 4))];
      const local = (i & 15) | ((j & 15) << 4) | ((k & 15) << 8);
      if (!row || !row[local]) continue;
      row[local] = 0;
      queue[count++] = key;
    }
  }
  assert.equal(count, restored.world.solidVoxelCount, 'detached material in the initial world');
  console.log('Connected initial world:', count, 'solid voxels');
}
if (!verify) mkdirSync(output, { recursive: true });
for (const [key, packet] of Object.entries(packets)) {
  const file = new URL('san_francisco_' + key + '.bin', output);
  if (verify) assert.equal(Buffer.compare(gunzipSync(readFileSync(file)), gunzipSync(packet)), 0, 'stale ' + key + ' packet');
  else writeFileSync(file, packet);
  console.log(key, packet.length, 'gzip bytes');
}
console.log('Verified', world.solidVoxelCount, 'voxels,', occupancy.usedSlots, 'occupancy slots and', meshes.totalQuads, 'quads');
