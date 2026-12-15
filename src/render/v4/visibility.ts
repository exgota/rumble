import { CHUNK_COUNT } from '../../voxel/world';
import { WORDS_PER_QUAD, type WorldMeshCache } from '../../voxel/mesher';
import { FRAME_STRUCT } from './wgsl';

const CHUNK_WORDS = 8;
const QUAD_BYTES = WORDS_PER_QUAD * 4;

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
@group(1) @binding(1) var<storage, read_write> indices: array<u32>;
@group(1) @binding(2) var<storage, read_write> indexCount: atomic<u32>;
@group(1) @binding(3) var<storage, read_write> hierarchy: array<f32>;
@group(1) @binding(4) var occluders: texture_depth_2d;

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
  let radius = vec3<f32>(1.601, 1.725, 1.601);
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
    if (count > 0u) { destination = atomicAdd(&indexCount, count * 6u); }
  }
  workgroupBarrier();
  if (surviving == 0u) { return; }
  var offset = destination;
  var first = chunk.firstQuad;
  for (var i = 0u; i < 6u; i++) {
    let count = chunk.faces[i];
    if ((surviving & (1u << i)) != 0u) {
      for (var q = lane; q < count; q += 32u) {
        let v = (first + q) * 4u;
        let k = offset + q * 6u;
        indices[k] = v; indices[k + 1u] = v + 1u; indices[k + 2u] = v + 2u;
        indices[k + 3u] = v; indices[k + 4u] = v + 2u; indices[k + 5u] = v + 3u;
      }
      offset += count * 6u;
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

type VisibilityPass = 'reduceDepth' | 'cameraCull' | 'frustumCull' | 'sunCull';

export class WorldGeometry {
  private readonly layout: GPUBindGroupLayout;
  private readonly pipelines: Record<VisibilityPass, GPUComputePipeline>;
  private readonly chunks: GPUBuffer;
  private readonly argumentsBuffer: GPUBuffer;
  private indices!: GPUBuffer;
  private vertices!: GPUBuffer;
  private hierarchy!: GPUBuffer;
  private depth?: GPUTexture;
  private bindings?: GPUBindGroup;
  private readonly rows = new Uint32Array(CHUNK_COUNT * CHUNK_WORDS);
  private readonly allocations = new Map<number, Allocation>();
  private readonly free = new Map<number, number[]>();
  private next = 0;
  private vertexCapacity = 0;
  private indexCapacity = 0;
  private count = 0;
  validOccluders = false;

  constructor(private readonly device: GPUDevice, frameLayout: GPUBindGroupLayout) {
    const compute = GPUShaderStage.COMPUTE;
    this.layout = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: compute, buffer: { type: 'read-only-storage' } },
      ...[1, 2, 3].map((binding) => ({ binding, visibility: compute, buffer: { type: 'storage' as const } })),
      { binding: 4, visibility: compute, texture: { sampleType: 'depth' } },
    ] });
    const layout = device.createPipelineLayout({ bindGroupLayouts: [frameLayout, this.layout] });
    const module = device.createShaderModule({ label: 'visibility', code: visibilityShader });
    const pipeline = (entryPoint: VisibilityPass) => device.createComputePipeline({
      label: entryPoint, layout, compute: { module, entryPoint },
    });
    this.pipelines = { reduceDepth: pipeline('reduceDepth'), frustumCull: pipeline('frustumCull'), cameraCull: pipeline('cameraCull'), sunCull: pipeline('sunCull') };
    this.chunks = device.createBuffer({ size: Math.ceil(CHUNK_COUNT / 32768) * 32768 * CHUNK_WORDS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.argumentsBuffer = device.createBuffer({ size: 20, usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.argumentsBuffer, 0, new Uint32Array([0, 1, 0, 0, 0]));
  }

  resize(depth: GPUTexture): void {
    this.depth = depth;
    this.hierarchy?.destroy();
    this.hierarchy = this.device.createBuffer({ size: Math.ceil(depth.width / 32) * Math.ceil(depth.height / 32) * 17 * 4, usage: GPUBufferUsage.STORAGE });
    this.bindings = undefined;
    this.validOccluders = false;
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
    this.indices?.destroy();
    this.vertices?.destroy();
    this.allocations.clear();
    this.free.clear();
    const previousCount = this.count;
    this.next = this.count = 0;
    for (const [id, words] of meshes.chunkMeshes) {
      const allocation = { first: this.next, capacity: capacityFor(words), row: this.count++ };
      this.next += allocation.capacity;
      this.allocations.set(id, allocation);
      this.writeRecord(id, allocation, words);
    }
    this.vertexCapacity = Math.max(1, Math.ceil(this.next * 1.12));
    this.indexCapacity = Math.max(1, Math.ceil(meshes.totalQuads * 1.20));
    this.vertices = this.device.createBuffer({ size: this.vertexCapacity * QUAD_BYTES, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST, mappedAtCreation: true });
    const buffer = new Uint32Array(this.vertices.getMappedRange());
    for (const [id, allocation] of this.allocations) buffer.set(meshes.chunkMeshes.get(id)!, allocation.first * WORDS_PER_QUAD);
    this.vertices.unmap();
    this.indices = this.device.createBuffer({ size: this.indexCapacity * 24, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDEX });
    if (previousCount > this.count) this.rows.fill(0, this.count * CHUNK_WORDS, previousCount * CHUNK_WORDS);
    const updated = Math.max(this.count, previousCount);
    if (updated) this.device.queue.writeBuffer(this.chunks, 0, this.rows, 0, updated * CHUNK_WORDS);
    this.bindings = undefined;
  }

  upload(meshes: WorldMeshCache, dirty?: number[]): void {
    this.validOccluders = false;
    if (!dirty || !this.vertices || meshes.totalQuads > this.indexCapacity) return this.rebuild(meshes);
    const queue = this.device.queue;
    for (const id of dirty) {
      const words = meshes.chunkMeshes.get(id);
      let allocation = this.allocations.get(id);
      if (allocation && allocation.capacity && (!words || words.length > allocation.capacity * WORDS_PER_QUAD)) {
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
        queue.writeBuffer(this.vertices, allocation.first * QUAD_BYTES, words as Uint32Array<ArrayBuffer>);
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
    ] });
    if (stage !== 'reduceDepth') encoder.clearBuffer(this.argumentsBuffer, 0, 4);
    const pass = encoder.beginComputePass({ label: stage, timestampWrites });
    pass.setPipeline(this.pipelines[stage]);
    pass.setBindGroup(0, frame);
    pass.setBindGroup(1, this.bindings);
    if (stage === 'reduceDepth') pass.dispatchWorkgroups(Math.ceil(this.depth!.width / 32), Math.ceil(this.depth!.height / 32));
    else if (this.count > 0) {
      // Use a second dispatch dimension for worlds exceeding 65,535 chunks.
      pass.dispatchWorkgroups(Math.min(this.count, 32768), Math.ceil(this.count / 32768));
    }
    return pass;
  }

  draw(pass: GPURenderPassEncoder): void {
    pass.setVertexBuffer(0, this.vertices);
    pass.setIndexBuffer(this.indices, 'uint32');
    pass.drawIndexedIndirect(this.argumentsBuffer, 0);
  }
}
