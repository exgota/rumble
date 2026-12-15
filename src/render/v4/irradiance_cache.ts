import { CHUNK_COUNT, CHUNKS_X, CHUNKS_Y, CHUNKS_Z, chunkCoordsOf, chunkIndexOf } from '../../voxel/world';
import type { OccupancyUploads, VoxelOccupancyGrid } from '../../voxel/occupancy';
import { FRAME_STRUCT } from './wgsl';

const PROBES_PER_CHUNK = 64;
const RANGE = 12; // 0.8 m cells
const REACH = Math.ceil(RANGE / 4);

// The cache encodes incident transport independently of time of day. Each
// occupied sub-brick holds an ambient cube (six RGB555 + sky bits) and a
// hemisphere average. Evaluate the current sky colour when shading, so a
// weather change never launches a whole-city bake.
const bakeShader = /* wgsl */ `
${FRAME_STRUCT.split('@group(1)')[0]}
@group(0) @binding(2) var<storage, read> table: array<u32>;
@group(0) @binding(3) var<storage, read> voxels: array<u32>;
@group(0) @binding(4) var<storage, read> dirty: array<u32>;
@group(0) @binding(5) var<storage, read_write> probes: array<vec4<u32>>;

const axes = array<vec3<i32>, 6>(
  vec3<i32>(1,0,0), vec3<i32>(-1,0,0), vec3<i32>(0,1,0),
  vec3<i32>(0,-1,0), vec3<i32>(0,0,1), vec3<i32>(0,0,-1));

fn surface(cell: vec3<i32>) -> vec4<f32> {
  if (any(cell < vec3<i32>(0)) || any(cell >= CHUNKS * 4)) { return vec4<f32>(0.0); }
  let c = cell / 4;
  let slot = table[c.x + CHUNKS.x * (c.y + CHUNKS.y * c.z)];
  if (slot == 0u) { return vec4<f32>(0.0); }
  let p = cell & vec3<i32>(3);
  let index = u32(p.x + 4 * (p.y + 4 * p.z));
  let offset = (slot - 1u) * SLOT_WORDS;
  if ((voxels[offset + (index >> 5u)] & (1u << (index & 31u))) == 0u) { return vec4<f32>(0.0); }
  let sample = unpack4x8unorm(voxels[offset + SLOT_ALBEDO + index]);
  return vec4<f32>(sample.rgb * sample.rgb * (1.0 + sample.a * 2.0), 1.0);
}

fn incoming(origin: vec3<i32>, axis: vec3<i32>) -> vec4<f32> {
  // Positive Y is a full column query. A tall atrium is not open sky.
  let reach = select(${RANGE}, CHUNKS.y * 4 - origin.y, axis.y == 1);
  for (var i = 1; i <= reach; i++) {
    let cell = origin + axis * i;
    let primary = surface(cell);
    if (primary.w > 0.0) {
      // A second, orthogonal bounce from the surrounding wall or roof.
      // The one-cell tap is included in the CPU invalidation footprint.
      let tangent = select(vec3<i32>(0, 1, 0), vec3<i32>(1, 0, 0), axis.y != 0);
      let secondary = surface(cell - axis + tangent);
      let environment = mix(vec3<f32>(0.9), secondary.rgb, secondary.w);
      let bounce = primary.rgb * (0.38 + 0.48 * environment);
      return vec4<f32>(bounce, 0.0);
    }
  }
  return vec4<f32>(0.0, 0.0, 0.0, 1.0);
}

fn packLobe(c: vec4<f32>) -> u32 {
  let v = vec4<u32>(round(sqrt(clamp(c, vec4<f32>(0.0), vec4<f32>(1.0))) * vec4<f32>(31.0, 31.0, 31.0, 1.0)));
  return v.r | (v.g << 5u) | (v.b << 10u) | (v.a << 15u);
}

@compute @workgroup_size(64)
fn bake(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_index) lane: u32) {
  let key = dirty[group.x];
  let slot = table[key];
  if (slot == 0u) { return; }
  let targetIndex = (slot - 1u) * 64u + lane;
  let mask = voxels[(slot - 1u) * SLOT_WORDS + (lane >> 5u)];
  if ((mask & (1u << (lane & 31u))) == 0u) {
    probes[targetIndex] = vec4<u32>(0u);
    return;
  }
  let k = i32(key);
  let chunk = vec3<i32>(k % CHUNKS.x, k / CHUNKS.x % CHUNKS.y, k / (CHUNKS.x * CHUNKS.y));
  let origin = chunk * 4 + vec3<i32>(i32(lane & 3u), i32((lane >> 2u) & 3u), i32(lane >> 4u));
  var encoded = vec4<u32>(0u);
  var average = vec4<f32>(0.0);
  for (var i = 0u; i < 6u; i++) {
    let light = incoming(origin, axes[i]);
    encoded[i >> 1u] |= packLobe(light) << ((i & 1u) * 16u);
    average += light;
  }
  encoded.w = pack4x8unorm(average / 6.0);
  probes[targetIndex] = encoded;
}
`;

export class IrradianceCache {
  buffer: GPUBuffer;
  private readonly pipeline: GPUComputePipeline;
  private readonly workList: GPUBuffer;
  private bindings?: GPUBindGroup;
  private readonly queue = new Set<number>();
  private readonly priority = new Set<number>();
  private readonly keys = new Uint32Array(CHUNK_COUNT);
  private initial = true;
  lastUpdate = 0;
  updated = 0;

  constructor(private readonly device: GPUDevice) {
    this.buffer = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE });
    this.workList = device.createBuffer({ size: this.keys.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.pipeline = device.createComputePipeline({ label: 'irradiance-cache', layout: 'auto', compute: {
      module: device.createShaderModule({ label: 'irradiance-cache', code: bakeShader }), entryPoint: 'bake',
    } });
  }

  get pending(): number { return this.queue.size + this.priority.size; }

  invalidate(grid: VoxelOccupancyGrid, uploads: OccupancyUploads, table: GPUBuffer, pool: GPUBuffer): void {
    if (!this.bindings || uploads.poolReallocated) {
      this.buffer.destroy();
      this.buffer = this.device.createBuffer({ size: grid.capacity * PROBES_PER_CHUNK * 16, usage: GPUBufferUsage.STORAGE });
      this.bindings = this.device.createBindGroup({ layout: this.pipeline.getBindGroupLayout(0),
        entries: [table, pool, this.workList, this.buffer].map((buffer, i) => ({ binding: i + 2, resource: { buffer } })),
      });
      this.queue.clear();
      this.priority.clear();
      for (let i = 0; i < grid.table.length; i++) if (grid.table[i]) this.queue.add(i);
      this.initial = true;
      return;
    }
    for (const key of uploads.chunks) {
      this.queue.delete(key);
      if (grid.table[key]) this.priority.add(key);
      else this.priority.delete(key);
      const [x, y, z] = chunkCoordsOf(key);
      const push = (a: number, b: number, c: number) => {
        if (a < 0 || b < 0 || c < 0 || a >= CHUNKS_X || b >= CHUNKS_Y || c >= CHUNKS_Z) return;
        const id = chunkIndexOf(a, b, c);
        if (grid.table[id] && !this.priority.has(id)) this.queue.add(id);
      };
      for (let below = 0; below < y; below++) { push(x, below, z); push(x - 1, below, z); }
      // Reverse footprint of all six lobes, including the adjacent bounce.
      for (let offset = -REACH; offset <= REACH; offset++) {
        push(x + offset, y, z); push(x + offset, y - 1, z);
        push(x, y + offset, z); push(x - 1, y + offset, z);
        push(x, y, z + offset); push(x, y - 1, z + offset);
      }
    }
  }

  update(encoder: GPUCommandEncoder, timestamps: (name: string) => GPUComputePassTimestampWrites | undefined, budget: number): GPUComputePassEncoder | null {
    this.lastUpdate = 0;
    if (!this.bindings || !this.pending) return null;
    const limit = Math.min(65535, this.initial ? this.pending : budget);
    for (const source of [this.priority, this.queue]) {
      for (const key of source) {
        if (this.lastUpdate === limit) break;
        this.keys[this.lastUpdate++] = key;
        source.delete(key);
      }
    }
    this.initial = this.initial && this.pending > 0;
    this.updated += this.lastUpdate;
    this.device.queue.writeBuffer(this.workList, 0, this.keys, 0, this.lastUpdate);
    const pass = encoder.beginComputePass({ label: 'irradiance-cache', timestampWrites: timestamps('irradiance-cache') });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindings);
    pass.dispatchWorkgroups(this.lastUpdate);
    return pass;
  }
}
