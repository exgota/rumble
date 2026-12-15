import { CHUNK_COUNT } from '../../voxel/world';
import { WORDS_PER_QUAD, type WorldMeshCache } from '../../voxel/mesher';
import { FRAME_STRUCT } from './wgsl';

const CHUNK_WORDS = 8;
const PACKED_WORDS = 3;
const QUAD_BYTES = PACKED_WORDS * 4;

function signedSpan(delta: number): number {
  return (Math.abs(delta) - 1) | (delta < 0 ? 16 : 0);
}

/** One 12-byte face. Signed spans retain the AO-dependent diagonal, and four
 * signed offset bytes retain the sub-voxel road surface at all corners. */
function packFaces(words: Uint32Array, output: Uint32Array, first: number): void {
  let offset = first * PACKED_WORDS;
  for (let i = 0; i < words.length; i += WORDS_PER_QUAD) {
    const start = words[i], end = words[i + 4];
    const axis = start >>> 30;
    const dx = (end & 1023) - (start & 1023);
    const dy = ((end >> 10) & 511) - ((start >> 10) & 511);
    const dz = ((end >> 19) & 1023) - ((start >> 19) & 1023);
    const u = signedSpan(axis === 0 ? dy : axis === 1 ? dz : dx);
    const v = signedSpan(axis === 0 ? dz : axis === 1 ? dx : dy);
    const grade = Math.round(((words[i + 1] >>> 10) & 1023) / 5);
    let attributes = (words[i + 1] & 255) | (u << 16) | (v << 21) | (grade << 26);
    let offsets = 0;
    for (let j = 0; j < 4; j++) {
      const value = words[i + j * 2 + 1];
      attributes |= ((value >> 8) & 3) << (8 + 2 * j);
      offsets |= ((value >> 20) & 255) << (8 * j);
    }
    output[offset++] = start;
    output[offset++] = attributes;
    output[offset++] = offsets;
  }
}

// The previous visible set provides occluders, never an occlusion decision.
// Re-rasterize them at the *current* jittered camera. A hole in that set can
// only cause extra work. Neither moving objects nor stale depth can hide a wall.
const visibilityShader = /* wgsl */ `
${FRAME_STRUCT.split('@group(1)')[0]}
struct Chunk {
  index: u32,
  firstQuad: u32,
  faces: array<u32, 6>,
}
@group(1) @binding(0) var<storage, read> chunks: array<Chunk>;
@group(1) @binding(1) var<storage, read_write> indices: array<atomic<u32>>;
struct DrawArguments { indexCount: u32, instanceCount: atomic<u32> }
@group(1) @binding(2) var<storage, read_write> draw: DrawArguments;
@group(1) @binding(3) var<storage, read_write> hierarchy: array<f32>;
@group(1) @binding(4) var occluders: texture_depth_2d;
struct EntityBox { low: vec4<f32>, high: vec4<f32> }
@group(1) @binding(5) var<storage, read> entityBoxes: array<EntityBox>;
@group(1) @binding(6) var<storage, read_write> entityArguments: array<u32>;

var<workgroup> minimumDepth: array<f32, 64>;

// Reversed Z. Store the farthest occluder in each 8x8 and 32x32 tile. A
// single uncovered pixel prevents rejection of a chunk behind the tile.
@compute @workgroup_size(8, 8)
fn reduceDepth(@builtin(workgroup_id) block: vec3<u32>, @builtin(local_invocation_id) lane: vec3<u32>) {
  let pixel = vec2<i32>(block.xy * 32u + lane.xy * 4u);
  let resolution = vec2<i32>(frame.resolution.xy);
  var z = 1.0;
  for (var y = 0; y < 4; y++) {
    for (var x = 0; x < 4; x++) {
      let p = pixel + vec2<i32>(x, y);
      z = min(z, select(0.0, textureLoad(occluders, p, 0), all(p < resolution)));
    }
  }
  let i = lane.x + lane.y * 8u;
  minimumDepth[i] = z;
  workgroupBarrier();
  let base = (block.x + ((u32(resolution.x) + 31u) >> 5u) * block.y) * 17u;
  if ((i & 9u) == 0u) {
    let tile = min(min(z, minimumDepth[i + 1u]), min(minimumDepth[i + 8u], minimumDepth[i + 9u]));
    minimumDepth[i] = tile;
    hierarchy[base + (lane.x >> 1u) + (lane.y >> 1u) * 4u] = tile;
  }
  workgroupBarrier();
  if (i == 0u) {
    var coarse = 1.0;
    for (var j = 0u; j < 64u; j += 2u) {
      if ((j & 8u) == 0u) { coarse = min(coarse, minimumDepth[j]); }
    }
    hierarchy[base + 16u] = coarse;
  }
}

fn occluded(clip: vec4<f32>, span: vec4<f32>) -> bool {
  let nearW = clip.w - span.w;
  if (nearW < 0.06) { return false; }
  let center = clip.xy * vec2<f32>(1.0, -1.0);
  let lo = center - span.xy; let hi = center + span.xy;
  let farW = clip.w + span.w;
  let lower = min(lo / nearW, lo / farW) * 0.5 + 0.5;
  let upper = max(hi / nearW, hi / farW) * 0.5 + 0.5;
  let first = vec2<u32>(max(lower * frame.resolution.xy - 1.0, vec2<f32>(0.0)));
  let last = vec2<u32>(min(upper * frame.resolution.xy + 1.0, frame.resolution.xy - 1.0));
  let extent = max(last.x - first.x, last.y - first.y);
  if (extent > 128u) { return false; }
  let shift = select(3u, 5u, extent > 24u);
  let start = first >> vec2<u32>(shift);
  let end = last >> vec2<u32>(shift);
  let stride = (u32(frame.resolution.x) + 31u) >> 5u;
  let nearest = 0.05 / nearW + 1e-7;
  for (var y = start.y; y <= end.y; y++) {
    for (var x = start.x; x <= end.x; x++) {
      let address = select(((x >> 2u) + (y >> 2u) * stride) * 17u + (x & 3u) + (y & 3u) * 4u,
        (x + y * stride) * 17u + 16u, shift == 5u);
      if (hierarchy[address] <= nearest) { return false; }
    }
  }
  return true;
}

fn visibleFaces(chunk: Chunk, sun: bool, useDepth: bool) -> u32 {
  let index = i32(chunk.index);
  let coord = vec3<i32>(index % CHUNKS.x, (index / CHUNKS.x) % CHUNKS.y, index / (CHUNKS.x * CHUNKS.y));
  let center = ORIGIN + (vec3<f32>(coord) * 16.0 + 8.0) * VOXEL;
  // Include both the sub-cell cable lips and the fitted road elevation.
  let radius = vec3<f32>(1.670, 1.725, 1.601);
  var m = frame.viewProj;
  if (sun) { m = frame.sunViewProj; }
  let clip = m * vec4<f32>(center, 1.0);
  let span = abs(m[0]) * radius.x + abs(m[1]) * radius.y + abs(m[2]) * radius.z;
  if (clip.w + span.w <= 0.0 || any(abs(clip.xy) > vec2<f32>(clip.w + span.w) + span.xy)) { return 0u; }
  if (sun && (any(clip.xy + span.xy < frame.sunFootprint.xy) || any(clip.xy - span.xy > frame.sunFootprint.zw))) { return 0u; }
  if (useDepth && occluded(clip, span)) { return 0u; }
  var eye = frame.camPos.xyz - center;
  if (sun) { eye = frame.sunDir.xyz * 10000.0; }
  let positive = eye + radius;
  let negative = eye - radius;
  // Sloped road caps can still face a camera lower on the same hill.
  let top = positive.y >= min(0.0, negative.z * 0.18);
  return select(0u, 1u, positive.x > 0.0) | select(0u, 2u, negative.x < 0.0) |
    select(0u, 4u, top) | select(0u, 8u, negative.y < 0.0) |
    select(0u, 16u, positive.z > 0.0) | select(0u, 32u, negative.z < 0.0);
}

var<workgroup> surviving: u32;
var<workgroup> destination: u32;

fn compact(id: u32, lane: u32, sun: bool, useDepth: bool) {
  let chunk = chunks[id];
  if (lane == 0u) {
    let faces = visibleFaces(chunk, sun, useDepth);
    var count = 0u;
    for (var i = 0u; i < 6u; i++) {
      if ((faces & (1u << i)) != 0u) { count += chunk.faces[i]; }
    }
    surviving = select(0u, faces, count > 0u);
    if (count > 0u) {
      destination = atomicAdd(&indices[0], count);
      atomicMax(&draw.instanceCount, (destination + count + 1023u) >> 10u);
    }
  }
  workgroupBarrier();
  if (surviving == 0u) { return; }
  var offset = destination;
  var first = chunk.firstQuad;
  for (var i = 0u; i < 6u; i++) {
    let count = chunk.faces[i];
    if ((surviving & (1u << i)) != 0u) {
      for (var q = lane; q < count; q += 32u) {
        atomicStore(&indices[offset + q + 1u], first + q);
      }
      offset += count;
    }
    first += count;
  }
}

@compute @workgroup_size(32)
fn cameraCull(@builtin(workgroup_id) id: vec3<u32>, @builtin(local_invocation_index) lane: u32) {
  compact(id.x + id.y * 32768u, lane, false, true);
}
@compute @workgroup_size(32)
fn frustumCull(@builtin(workgroup_id) id: vec3<u32>, @builtin(local_invocation_index) lane: u32) {
  compact(id.x + id.y * 32768u, lane, false, false);
}
// Entity raster ranges (fine architecture bricks, props) behind this frame's world occluders draw
// nothing. Each range owns one indexed indirect draw; an occluded one keeps zero instances.
@compute @workgroup_size(64)
fn entityCull(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= arrayLength(&entityBoxes)) { return; }
  let box = entityBoxes[i];
  if (box.low.w == 0.0) { return; }
  let center = (box.low.xyz + box.high.xyz) * 0.5;
  let radius = (box.high.xyz - box.low.xyz) * 0.5;
  let m = frame.viewProj;
  let clip = m * vec4<f32>(center, 1.0);
  let span = abs(m[0]) * radius.x + abs(m[1]) * radius.y + abs(m[2]) * radius.z;
  entityArguments[i * 5u + 1u] = select(1u, 0u, occluded(clip, span));
}
@compute @workgroup_size(32)
fn sunCull(@builtin(workgroup_id) id: vec3<u32>, @builtin(local_invocation_index) lane: u32) {
  compact(id.x + id.y * 32768u, lane, true, false);
}
`;

interface Allocation {
  first: number;
  capacity: number;
  row: number;
}

function capacityFor(words: Uint32Array): number {
  return 2 ** Math.ceil(Math.log2(words.length / WORDS_PER_QUAD));
}

type VisibilityPass = 'reduceDepth' | 'cameraCull' | 'frustumCull' | 'sunCull' | 'entityCull';
/** Floats per entity box: low xyz and a live flag, high xyz and padding. */
export const ENTITY_BOX_FLOATS = 8;
/** u32 words per indexed indirect draw. */
export const INDIRECT_WORDS = 5;

export class WorldGeometry {
  private readonly layout: GPUBindGroupLayout;
  private readonly pipelines: Record<VisibilityPass, GPUComputePipeline>;
  private readonly chunks: GPUBuffer;
  private readonly argumentsBuffer: GPUBuffer;
  private indices!: GPUBuffer;
  private vertices!: GPUBuffer;
  private hierarchy!: GPUBuffer;
  private entityBoxes!: GPUBuffer;
  /** Indexed indirect arguments of the entity ranges culled this frame. */
  entityArguments!: GPUBuffer;
  private entityCapacity = 0;
  private entityCount = 0;
  private depth?: GPUTexture;
  private bindings?: GPUBindGroup;
  private drawBindings!: GPUBindGroup;
  private readonly rows = new Uint32Array(CHUNK_COUNT * CHUNK_WORDS);
  private readonly allocations = new Map<number, Allocation>();
  private readonly free = new Map<number, number[]>();
  private emptyFaces = new Uint32Array(0);
  private next = 0;
  private vertexCapacity = 0;
  private indexCapacity = 0;
  private count = 0;
  validOccluders = false;

  constructor(private readonly device: GPUDevice, frameLayout: GPUBindGroupLayout, private readonly drawLayout: GPUBindGroupLayout, private readonly quadIndices: GPUBuffer) {
    const compute = GPUShaderStage.COMPUTE;
    this.layout = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: compute, buffer: { type: 'read-only-storage' } },
      ...[1, 2, 3].map((binding) => ({ binding, visibility: compute, buffer: { type: 'storage' as const } })),
      { binding: 4, visibility: compute, texture: { sampleType: 'depth' } },
      { binding: 5, visibility: compute, buffer: { type: 'read-only-storage' } },
      { binding: 6, visibility: compute, buffer: { type: 'storage' } },
    ] });
    const layout = device.createPipelineLayout({ bindGroupLayouts: [frameLayout, this.layout] });
    const module = device.createShaderModule({ label: 'visibility', code: visibilityShader });
    const pipeline = (entryPoint: VisibilityPass) => device.createComputePipeline({
      label: entryPoint, layout, compute: { module, entryPoint },
    });
    this.pipelines = {
      reduceDepth: pipeline('reduceDepth'), frustumCull: pipeline('frustumCull'), cameraCull: pipeline('cameraCull'), sunCull: pipeline('sunCull'),
      entityCull: pipeline('entityCull'),
    };
    this.reserveEntities(256);
    this.chunks = device.createBuffer({ size: Math.ceil(CHUNK_COUNT / 32768) * 32768 * CHUNK_WORDS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.argumentsBuffer = device.createBuffer({ size: 20, usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.argumentsBuffer, 0, new Uint32Array([6 * 1024, 0, 0, 0, 0]));
  }

  private reserveEntities(count: number): void {
    if (count <= this.entityCapacity) return;
    this.entityCapacity = Math.max(count, this.entityCapacity * 2);
    this.entityBoxes?.destroy();
    this.entityArguments?.destroy();
    this.entityBoxes = this.device.createBuffer({ size: this.entityCapacity * ENTITY_BOX_FLOATS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.entityArguments = this.device.createBuffer({
      size: this.entityCapacity * INDIRECT_WORDS * 4, usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.bindings = undefined;
  }

  /** Upload this frame's entity ranges: world boxes and their indirect draws, all with one instance. */
  writeEntities(boxes: Float32Array, drawArguments: Uint32Array, count: number): void {
    this.reserveEntities(count);
    // Stale boxes past `count` are dead: their live flag is cleared with the upload.
    const live = Math.max(count, this.entityCount);
    if (live > count) boxes.fill(0, count * ENTITY_BOX_FLOATS, live * ENTITY_BOX_FLOATS);
    this.device.queue.writeBuffer(this.entityBoxes, 0, boxes.buffer, boxes.byteOffset, live * ENTITY_BOX_FLOATS * 4);
    this.device.queue.writeBuffer(this.entityArguments, 0, drawArguments.buffer, drawArguments.byteOffset, count * INDIRECT_WORDS * 4);
    this.entityCount = count;
  }

  resize(depth: GPUTexture): void {
    this.depth = depth;
    this.hierarchy?.destroy();
    this.hierarchy = this.device.createBuffer({ size: Math.ceil(depth.width / 32) * Math.ceil(depth.height / 32) * 17 * 4, usage: GPUBufferUsage.STORAGE });
    this.bindings = undefined;
  }

  private writeRecord(id: number, allocation: Allocation, words: Uint32Array): void {
    const offset = allocation.row * CHUNK_WORDS;
    this.rows[offset] = id;
    this.rows[offset + 1] = allocation.first;
    this.rows.fill(0, offset + 2, offset + CHUNK_WORDS);
    // greedyMeshPadded emits all +X, then -X, +Y, -Y, +Z, -Z rectangles in order.
    for (let i = 0; i < words.length; i += WORDS_PER_QUAD) this.rows[offset + 2 + (words[i] >>> 29)]++;
  }

  private rebuild(meshes: Pick<WorldMeshCache, 'chunkMeshes' | 'totalQuads'>): void {
    this.validOccluders = false;
    this.indices?.destroy();
    this.vertices?.destroy();
    this.allocations.clear();
    this.free.clear();
    const previousCount = this.count;
    this.next = this.count = 0;
    for (const [id, words] of meshes.chunkMeshes) {
      const allocation = { first: this.next, capacity: words.length / WORDS_PER_QUAD, row: this.count++ };
      this.next += allocation.capacity;
      this.allocations.set(id, allocation);
      this.writeRecord(id, allocation, words);
    }
    this.vertexCapacity = Math.max(1, Math.ceil(this.next * 1.12));
    this.indexCapacity = Math.max(1, Math.ceil(meshes.totalQuads * 1.20));
    this.vertices = this.device.createBuffer({ size: this.vertexCapacity * QUAD_BYTES, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, mappedAtCreation: true });
    const buffer = new Uint32Array(this.vertices.getMappedRange());
    for (const [id, allocation] of this.allocations) packFaces(meshes.chunkMeshes.get(id)!, buffer, allocation.first);
    this.vertices.unmap();
    this.indices = this.device.createBuffer({ size: (this.indexCapacity + 1) * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.drawBindings = this.device.createBindGroup({ layout: this.drawLayout, entries: [
      { binding: 1, resource: { buffer: this.vertices } },
      { binding: 2, resource: { buffer: this.indices } },
    ] });
    if (previousCount > this.count) this.rows.fill(0, this.count * CHUNK_WORDS, previousCount * CHUNK_WORDS);
    const updated = Math.max(this.count, previousCount);
    if (updated) this.device.queue.writeBuffer(this.chunks, 0, this.rows, 0, updated * CHUNK_WORDS);
    this.bindings = undefined;
  }

  upload(meshes: WorldMeshCache, dirty?: number[]): void {
    if (!dirty || !this.vertices || meshes.totalQuads > this.indexCapacity) return this.rebuild(meshes);
    const queue = this.device.queue;
    for (const id of dirty) {
      const words = meshes.chunkMeshes.get(id);
      let allocation = this.allocations.get(id);
      if (allocation && allocation.capacity && (!words || words.length > allocation.capacity * WORDS_PER_QUAD)) {
        // The previous draw still indexes these slots until we cull again.
        // Retired slots must never occlude newly exposed geometry.
        const length = allocation.capacity * PACKED_WORDS;
        if (this.emptyFaces.length < length) this.emptyFaces = new Uint32Array(length);
        queue.writeBuffer(this.vertices, allocation.first * QUAD_BYTES, this.emptyFaces, 0, length);
        let list = this.free.get(allocation.capacity);
        if (!list) this.free.set(allocation.capacity, list = []);
        list.push(allocation.first);
        if (!words) {
          // Keep the row, but zero the face counts. Reuse it if the chunk reappears.
          allocation.capacity = 0;
          this.rows.fill(0, allocation.row * CHUNK_WORDS + 2, (allocation.row + 1) * CHUNK_WORDS);
        }
      }
      if (words && (!allocation || words.length > allocation.capacity * WORDS_PER_QUAD)) {
        const capacity = capacityFor(words);
        const first = this.free.get(capacity)?.pop() ?? this.next;
        if (first === this.next) this.next += capacity;
        if (this.next > this.vertexCapacity) return this.rebuild(meshes);
        allocation = { first, capacity, row: allocation?.row ?? this.count++ };
        this.allocations.set(id, allocation);
      }
      if (!allocation) continue;
      if (words) {
        // Also clear the unused tail of a shrinking chunk in the same upload.
        const packed = new Uint32Array(allocation.capacity * PACKED_WORDS);
        packFaces(words, packed, 0);
        queue.writeBuffer(this.vertices, allocation.first * QUAD_BYTES, packed);
        this.writeRecord(id, allocation, words);
      }
      const offset = allocation.row * CHUNK_WORDS;
      queue.writeBuffer(this.chunks, offset * 4, this.rows, offset, CHUNK_WORDS);
    }
  }

  dispatch(encoder: GPUCommandEncoder, frame: GPUBindGroup, stage: VisibilityPass, timestampWrites?: GPUComputePassTimestampWrites): GPUComputePassEncoder {
    if (!this.vertices) this.rebuild({ chunkMeshes: new Map(), totalQuads: 0 });
    if (!this.bindings) this.bindings = this.device.createBindGroup({ layout: this.layout, entries: [
      { binding: 0, resource: { buffer: this.chunks } },
      { binding: 1, resource: { buffer: this.indices } },
      { binding: 2, resource: { buffer: this.argumentsBuffer } },
      { binding: 3, resource: { buffer: this.hierarchy } },
      { binding: 4, resource: this.depth!.createView() },
      { binding: 5, resource: { buffer: this.entityBoxes } },
      { binding: 6, resource: { buffer: this.entityArguments } },
    ] });
    if (stage !== 'reduceDepth' && stage !== 'entityCull') {
      encoder.clearBuffer(this.argumentsBuffer, 4, 4);
      encoder.clearBuffer(this.indices, 0, 4);
    }
    const pass = encoder.beginComputePass({ label: stage, timestampWrites });
    pass.setPipeline(this.pipelines[stage]);
    pass.setBindGroup(0, frame);
    pass.setBindGroup(1, this.bindings);
    if (stage === 'reduceDepth') pass.dispatchWorkgroups(Math.ceil(this.depth!.width / 32), Math.ceil(this.depth!.height / 32));
    else if (stage === 'entityCull') pass.dispatchWorkgroups(Math.max(1, Math.ceil(this.entityCount / 64)));
    else if (this.count > 0) {
      // Use a second dispatch dimension for worlds exceeding 65,535 chunks.
      pass.dispatchWorkgroups(Math.min(this.count, 32768), Math.ceil(this.count / 32768));
    }
    return pass;
  }

  draw(pass: GPURenderPassEncoder): void {
    pass.setBindGroup(2, this.drawBindings);
    pass.setIndexBuffer(this.quadIndices, 'uint32');
    pass.drawIndexedIndirect(this.argumentsBuffer, 0);
  }
}

// Conservative maximum roof intercept for every upward sun ray originating
// anywhere in a given XZ column. Sweep the major axis, include every touched
// minor-axis column, and subtract only the minimum possible height gain.
// Slopes include the shadow cache's angular tolerance. Both weather endpoints
// have +X, -Z sun directions. Other directions use the regular skyline.
export const sunHorizonShader = /* wgsl */ `
${FRAME_STRUCT.split('@group(1)')[0]}
@group(0) @binding(2) var<storage, read_write> columns: array<vec4<u32>>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let start = vec2<i32>(id.xy);
  if (any(start >= CHUNKS.xz)) { return; }
  let dir = frame.sunDir.xyz;
  let alongX = dir.x >= -dir.z;
  let major = max(dir.x, -dir.z);
  let ratio = min(dir.x, -dir.z) / major;
  let rise = max(0.0, dir.y / major - 0.024) * 16.0;
  let index = start.x + CHUNKS.x * start.y;
  var bound = 0.0;
  let count = select(start.y + 1, CHUNKS.x - start.x, alongX);
  for (var i = 0; i < count; i++) {
    let nearest = max(0.0, f32(i) - 1.0);
    let first = i32(nearest * max(0.0, ratio - 0.024));
    let last = i32(ceil((f32(i) + 1.0) * (ratio + 0.024)));
    for (var j = first; j <= last; j++) {
      let cell = start + select(vec2<i32>(j, -i), vec2<i32>(i, -j), alongX);
      if (cell.x >= CHUNKS.x || cell.y < 0) { break; }
      bound = max(bound, f32(columns[cell.x + cell.y * CHUNKS.x].z) - nearest * rise);
    }
  }
  columns[index + CHUNKS.x * CHUNKS.z] = vec4<u32>(u32(ceil(bound)) + 1u, 0u, 0u, 0u);
}
`;
