/// <reference types="@webgpu/types" />
/**
 * Native WebGPU backend: raster G-buffer + compute ray tracing through the voxel occupancy
 * brickmap, directional irradiance cache, wet reflections, aerial perspective,
 * temporal reconstruction, bloom and display mapping.
 */
import { classifyReflections, traceReflections, resolveReflections } from './reflections';
import { temporalShader } from './temporal';
import { ENTITY_BIN_COUNT, ENTITY_MASK_WORDS } from './entity_bins';
import type { QualitySettings } from './quality';
import { GpuTimings } from './gpu_timing';
import { CHUNK_COUNT, CHUNKS_X, CHUNKS_Z } from '../../voxel/world';
import { COLUMN_COUNT, SLOT_WORDS, type OccupancyUploads, type VoxelOccupancyGrid } from '../../voxel/occupancy';
import { NOISE_SIDE, volumeNoise } from './volume_noise';
import { asphaltShader, STREET_TEXELS } from './asphalt';
import { Atmosphere } from './atmosphere';
import { buildDistantDistrict } from './district';
import { MAX_LEAF_CUBES } from './canopy';
import { SURFACE_LAYERS, SURFACE_LEVELS, SURFACE_WIDTH } from './surface_maps';
import { IrradianceCache } from './irradiance_cache';
import { debrisCulling } from './debris_culling';
import { ENTITY_BOX_FLOATS, INDIRECT_WORDS, WorldGeometry, sunHorizonShader } from './visibility';
import { WORDS_PER_QUAD, type WorldMeshCache } from '../../voxel/mesher';
import { DEBRIS_FLOATS, ENTITY_FLOATS, type FrameSubmission, type RenderBackend } from './backend';
import { FRAME_FLOATS, MAX_DEBRIS, MAX_ENTITIES, SHADOW_MAP_SIZE } from './shader_constants';
import { WebGpuMeshes, type MeshTextureSource } from './mesh_webgpu';
import { compositeShader, directShader, gbufferShader, indirectShader, postShader, shadowMapShader } from './wgsl';

const QUADS_PER_BATCH = 1 << 14;
/** TS 5.9 typed-array generics vs @webgpu/types: all our views are backed by plain ArrayBuffers. */
const src = (view: ArrayBufferView | ArrayBuffer): ArrayBufferView<ArrayBuffer> => view as unknown as ArrayBufferView<ArrayBuffer>;
const QUERY_COUNT = 96; // 48 begin/end pairs, including conditional passes
const READBACK_LIMIT = 8;

interface MeshBuffer {
  buffer: GPUBuffer;
  quads: number;
  capacityBytes: number;
}

interface Targets {
  width: number;
  height: number;
  outputWidth: number;
  outputHeight: number;
  motion: GPUTexture;
  history: [GPUTexture, GPUTexture];
  albedo: GPUTexture;
  normal: GPUTexture;
  material: GPUTexture;
  depth: GPUTexture;
  sunVis: GPUTexture;
  gi: [GPUTexture, GPUTexture];
  refl: [GPUTexture, GPUTexture];
  reflectionTiles: GPUTexture;
  hitRadiance: GPUTexture;
  hitDirection: GPUTexture;
  dist: [GPUTexture, GPUTexture];
  hdr: GPUTexture;
  bloom: GPUTexture[];
}

export class WebGpuBackend implements RenderBackend {
  readonly kind = 'webgpu' as const;
  description = 'webgpu';
  private context!: GPUCanvasContext;
  private readonly format: GPUTextureFormat;
  private targets!: Targets;
  private frameBuffer: GPUBuffer;
  private paletteBuffer: GPUBuffer;
  private skylineBuffer: GPUBuffer;
  private sunHorizonGroup!: GPUBindGroup;
  private horizonDirty = true;
  private chunkTableBuffer: GPUBuffer;
  private poolBuffer: GPUBuffer;
  private poolCapacityWords = 0;
  private entityBinBuffer: GPUBuffer;
  private entityTableBuffer: GPUBuffer;
  private heapBuffer: GPUBuffer;
  private heapCapacityBytes = 0;
  private debrisBuffer: GPUBuffer;
  private debrisInput: GPUBuffer;
  private debrisArguments: GPUBuffer;
  private debrisCullingGroup!: GPUBindGroup;
  private readonly debrisDraw = new Uint32Array([36, 0, 0, 0, 0]);
  private indexBuffer: GPUBuffer;
  private wireBuffer: GPUBuffer | null = null;
  private readonly district: GPUBuffer;
  private readonly leafBuffer: GPUBuffer;
  private wireVertexCount = 0;
  private readonly geometry: WorldGeometry;
  readonly irradiance: IrradianceCache;
  private readonly atmosphere: Atmosphere;
  private readonly streetMask: GPUTexture;
  private readonly surfaceMaps: GPUTexture;
  private streetGroup!: GPUBindGroup;
  private streetReady = false;
  private readonly turbulence: GPUTexture;
  private readonly noiseSampler: GPUSampler;
  private readonly entityMeshes = new Map<number, MeshBuffer>();
  private readonly bgl: Record<string, GPUBindGroupLayout> = {};
  private readonly pipelines: Record<string, GPURenderPipeline> = {};
  private readonly computes: Record<string, GPUComputePipeline> = {};
  private group0!: GPUBindGroup;
  private group1!: GPUBindGroup;
  private debrisGroup!: GPUBindGroup;
  private passGroups!: {
    direct: GPUBindGroup;
    indirect: [GPUBindGroup, GPUBindGroup];
    reflectClassify: GPUBindGroup;
    reflectTrace: GPUBindGroup;
    reflectResolve: [GPUBindGroup, GPUBindGroup];
    composite: [GPUBindGroup, GPUBindGroup];
    bloom: GPUBindGroup[];
    temporal: [GPUBindGroup, GPUBindGroup];
    post: [GPUBindGroup, GPUBindGroup];
  };
  private readonly meshes: WebGpuMeshes;
  private staticShadow: GPUTexture;
  private shadowMap: GPUTexture;
  private readonly linearSampler: GPUSampler;
  private readonly shadowSampler: GPUSampler;
  private readonly placeholder: GPUTexture;
  private parity = 0;
  private querySet: GPUQuerySet | null = null;
  private queryResolve: GPUBuffer | null = null;
  private queryReadbacks: GPUBuffer[] = [];
  readonly timings = new GpuTimings();
  private profileTarget?: GPUTexture;
  private profileSubmission?: Promise<void>;
  private readonly pendingTimings = new Set<Promise<void>>();
  private group1Dirty = true;
  /** The device takes a first instance in indirect draws, so entity ranges can be occlusion culled. */
  private indirectRows = false;
  private entityBoxes = new Float32Array(256 * ENTITY_BOX_FLOATS);
  private entityArguments = new Uint32Array(256 * INDIRECT_WORDS);
  /** Per range culled this frame: its mesh, in draw order. */
  private readonly entityRangeMeshes: MeshBuffer[] = [];

  static async create(canvas: HTMLCanvasElement, settings: QualitySettings): Promise<WebGpuBackend | null> {
    if (!('gpu' in navigator) || !navigator.gpu) return null;
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return null;
    const wantTimestamps = adapter.features.has('timestamp-query');
    // Entity ranges culled on the GPU are drawn indirectly with their table row as first instance.
    const indirectRows = adapter.features.has('indirect-first-instance');
    const requiredFeatures: GPUFeatureName[] = [
      ...(wantTimestamps ? ['timestamp-query' as const] : []),
      ...(indirectRows ? ['indirect-first-instance' as const] : []),
    ];
    const device = await adapter.requestDevice({
      requiredFeatures,
      requiredLimits: {
        maxStorageBufferBindingSize: Math.min(adapter.limits.maxStorageBufferBindingSize, 1024 * 1024 * 1024),
        maxBufferSize: Math.min(adapter.limits.maxBufferSize, 1024 * 1024 * 1024),
        maxStorageBuffersPerShaderStage: Math.min(adapter.limits.maxStorageBuffersPerShaderStage, 8),
      },
    });
    const info = (adapter as GPUAdapter & { info?: GPUAdapterInfo }).info;
    device.addEventListener('uncapturederror', (event) => console.error(`[webgpu] ${(event as GPUUncapturedErrorEvent).error.message}`));
    void device.lost.then((lost) => {
      if (lost.reason !== 'destroyed') console.error(`[webgpu] device lost: ${lost.message}`);
    });
    device.pushErrorScope('validation');
    const backend = new WebGpuBackend(device, wantTimestamps, settings);
    backend.indirectRows = indirectRows;
    const error = await device.popErrorScope();
    if (error) throw new Error(`WebGPU pipeline validation failed: ${error.message}`);
    // A canvas keeps the first kind of context it hands out, so claim it only once every pipeline
    // is known good. Until then WebGL2 can still take it over.
    const context = canvas.getContext('webgpu');
    if (!context) return null;
    context.configure({ device, format: backend.format, alphaMode: 'opaque' });
    backend.context = context;
    backend.description = `webgpu (${info?.vendor ?? 'unknown'} ${info?.architecture ?? ''})`.trim();
    return backend;
  }

  private constructor(
    private readonly device: GPUDevice,
    timestamps: boolean,
    private settings: QualitySettings,
  ) {
    this.format = navigator.gpu.getPreferredCanvasFormat();
    const d = device;
    this.frameBuffer = d.createBuffer({ size: Math.ceil((FRAME_FLOATS * 4) / 16) * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.paletteBuffer = d.createBuffer({ size: 192 * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const district = buildDistantDistrict();
    this.district = d.createBuffer({ size: district.byteLength, usage: GPUBufferUsage.VERTEX, mappedAtCreation: true });
    new Float32Array(this.district.getMappedRange()).set(district);
    this.district.unmap();
    this.leafBuffer = d.createBuffer({ size: MAX_LEAF_CUBES * 16, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.skylineBuffer = d.createBuffer({ size: COLUMN_COUNT * 32, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.chunkTableBuffer = d.createBuffer({ size: CHUNK_COUNT * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.poolBuffer = d.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.entityBinBuffer = d.createBuffer({ size: ENTITY_BIN_COUNT * ENTITY_MASK_WORDS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.entityTableBuffer = d.createBuffer({ size: MAX_ENTITIES * ENTITY_FLOATS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.heapBuffer = d.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.debrisArguments = d.createBuffer({ size: 20, usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.debrisInput = d.createBuffer({ size: MAX_DEBRIS * DEBRIS_FLOATS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.debrisBuffer = d.createBuffer({ size: MAX_DEBRIS * DEBRIS_FLOATS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    // Shared quad index buffer (0,1,2, 0,2,3 per quad).
    const indices = new Uint32Array(QUADS_PER_BATCH * 6);
    for (let q = 0; q < QUADS_PER_BATCH; q++) {
      const v = q * 4;
      indices.set([v, v + 1, v + 2, v, v + 2, v + 3], q * 6);
    }
    this.indexBuffer = d.createBuffer({ size: indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(this.indexBuffer, 0, src(indices));
    const shadowSize = [SHADOW_MAP_SIZE, SHADOW_MAP_SIZE] as const;
    this.staticShadow = d.createTexture({ size: shadowSize, format: 'depth16unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    this.shadowMap = d.createTexture({ size: shadowSize, format: 'depth16unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    this.linearSampler = d.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
    this.shadowSampler = d.createSampler({ compare: 'less', magFilter: 'linear', minFilter: 'linear' });
    this.placeholder = d.createTexture({ size: [1, 1], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING });
    if (timestamps) {
      this.querySet = d.createQuerySet({ type: 'timestamp', count: QUERY_COUNT });
      this.queryResolve = d.createBuffer({ size: QUERY_COUNT * 8, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    }
    this.streetMask = d.createTexture({ size: [STREET_TEXELS, STREET_TEXELS], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING });
    this.surfaceMaps = d.createTexture({
      size: [SURFACE_WIDTH, SURFACE_WIDTH, SURFACE_LAYERS], mipLevelCount: SURFACE_LEVELS,
      format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.turbulence = d.createTexture({ size: [NOISE_SIDE, NOISE_SIDE, NOISE_SIDE], dimension: '3d', format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    d.queue.writeTexture({ texture: this.turbulence }, volumeNoise(), { bytesPerRow: NOISE_SIDE * 4, rowsPerImage: NOISE_SIDE }, [NOISE_SIDE, NOISE_SIDE, NOISE_SIDE]);
    this.noiseSampler = d.createSampler({ minFilter: 'linear', magFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat', addressModeW: 'repeat' });
    this.atmosphere = new Atmosphere(d, this.frameBuffer, this.linearSampler, this.shadowMap, this.shadowSampler);
    this.createLayoutsAndPipelines();
    this.meshes = new WebGpuMeshes(
      d,
      this.frameBuffer,
      [{ format: 'rgba8unorm' }, { format: 'rgba16float' }, { format: 'rgba8unorm' }, { format: 'rgba16float' }],
      { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
    );
    this.geometry = new WorldGeometry(d, this.bgl.g0, this.bgl.world, this.indexBuffer);
    this.irradiance = new IrradianceCache(d);
  }

  private createLayoutsAndPipelines(): void {
    const d = this.device;
    const VFC = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE;
    const FC = GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE;
    this.bgl.g0 = d.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: VFC, buffer: { type: 'uniform' } },
        { binding: 1, visibility: VFC, buffer: { type: 'uniform' } },
        { binding: 2, visibility: FC, texture: { sampleType: 'float' } },
        { binding: 3, visibility: FC, sampler: { type: 'filtering' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d-array' } },
        { binding: 6, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    this.bgl.g1 = d.createBindGroupLayout({
      entries: [0, 1, 2, 3, 4, 5, 6].map((binding) => ({ binding, visibility: binding === 2 ? VFC : FC, buffer: { type: 'read-only-storage' as const } })),
    });
    this.bgl.world = d.createBindGroupLayout({ entries: [1, 2].map((binding) => ({
      binding, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' },
    })) });
    this.bgl.debris = d.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } }] });
    const tex = (binding: number, sampleType: GPUTextureSampleType = 'unfilterable-float'): GPUBindGroupLayoutEntry => ({
      binding,
      visibility: FC,
      texture: { sampleType },
    });
    const store = (binding: number, format: GPUTextureFormat): GPUBindGroupLayoutEntry => ({
      binding,
      visibility: GPUShaderStage.COMPUTE,
      storageTexture: { access: 'write-only', format },
    });
    this.bgl.direct = d.createBindGroupLayout({ entries: [tex(0, 'depth'), tex(1), store(2, 'rgba8unorm'), tex(3), tex(10, 'depth'), { binding: 11, visibility: FC, sampler: { type: 'comparison' } }, tex(12, 'depth')] });
    this.bgl.indirect = d.createBindGroupLayout({
      entries: [tex(0, 'depth'), tex(1), tex(4), tex(6), store(7, 'rgba16float'), store(9, 'r32float'),
        tex(10, 'depth'), { binding: 11, visibility: FC, sampler: { type: 'comparison' } }],
    });
    this.bgl.reflectClassify = d.createBindGroupLayout({ entries: [tex(0), store(1, 'r32uint')] });
    this.bgl.reflectTrace = d.createBindGroupLayout({
      entries: [tex(0, 'depth'), tex(1), tex(2), tex(3, 'uint'), store(4, 'rgba16float'), store(5, 'rgba16float'),
        tex(10, 'depth'), { binding: 11, visibility: FC, sampler: { type: 'comparison' } }],
    });
    this.bgl.reflectResolve = d.createBindGroupLayout({
      entries: [tex(0, 'depth'), tex(1), tex(2), tex(3), tex(4), tex(5), store(6, 'rgba8unorm'), tex(7)],
    });
    this.bgl.composite = d.createBindGroupLayout({
      entries: [
        tex(0, 'depth'),
        tex(1),
        tex(2),
        tex(3),
        tex(4),
        tex(5),
        tex(6),
        tex(7, 'depth'),
        { binding: 8, visibility: FC, sampler: { type: 'comparison' } },
        { binding: 9, visibility: FC, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 10, visibility: FC, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 11, visibility: FC, sampler: { type: 'filtering' } },
      ],
    });
    this.bgl.temporal = d.createBindGroupLayout({
      entries: [tex(0), tex(1, 'float'), tex(2, 'depth'), tex(3), { binding: 4, visibility: FC, sampler: { type: 'filtering' } }],
    });
    this.bgl.post = d.createBindGroupLayout({
      entries: [tex(0, 'float'), tex(1, 'float'), { binding: 2, visibility: FC, sampler: { type: 'filtering' } }, tex(3, 'float')],
    });
    const layout = (...groups: GPUBindGroupLayout[]) => d.createPipelineLayout({ bindGroupLayouts: groups });
    const base = layout(this.bgl.g0, this.bgl.g1);
    const worldLayout = layout(this.bgl.g0, this.bgl.g1, this.bgl.world);
    const debrisLayout = layout(this.bgl.g0, this.bgl.g1, this.bgl.debris);

    const gbuf = d.createShaderModule({ code: gbufferShader(), label: 'gbuffer' });
    const shadow = d.createShaderModule({ code: shadowMapShader(), label: 'shadowmap' });
    const direct = d.createShaderModule({ code: directShader(), label: 'direct' });
    const indirect = d.createShaderModule({ code: indirectShader(), label: 'indirect' });
    const composite = d.createShaderModule({ code: compositeShader(), label: 'composite' });
    const temporal = d.createShaderModule({ code: temporalShader(), label: 'temporal-resolve' });
    const post = d.createShaderModule({ code: postShader(), label: 'post' });
    for (const m of [gbuf, shadow, direct, indirect, composite, temporal, post]) {
      void m.getCompilationInfo().then((info) => {
        for (const msg of info.messages) if (msg.type === 'error') console.error(`[wgsl] ${msg.message} @${msg.lineNum}:${msg.linePos}`);
      });
    }
    const voxelVertex: GPUVertexBufferLayout = { arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: 'uint32x2' }] };
    const gTargets: GPUColorTargetState[] = [{ format: 'rgba8unorm' }, { format: 'rgba16float' }, { format: 'rgba8unorm' }, { format: 'rgba16float' }];
    const depthState: GPUDepthStencilState = { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' };
    const makeG = (label: string, vs: string, fs: string, buffers: GPUVertexBufferLayout[], cull: GPUCullMode, lay = base) =>
      d.createRenderPipeline({
        label,
        layout: lay,
        vertex: { module: gbuf, entryPoint: vs, buffers },
        fragment: { module: gbuf, entryPoint: fs, targets: gTargets },
        primitive: { topology: 'triangle-list', cullMode: cull, frontFace: 'ccw' },
        depthStencil: depthState,
      });
    this.pipelines.world = makeG('g-world', 'vsWorld', 'fsVoxel', [], 'back', worldLayout);
    this.pipelines.entity = makeG('g-entity', 'vsEntity', 'fsVoxel', [voxelVertex], 'back');
    this.pipelines.debris = makeG('g-debris', 'vsDebris', 'fsVoxel', [], 'back', debrisLayout);
    this.pipelines.water = makeG('g-water', 'vsWater', 'fsWater', [], 'none');
    this.pipelines.canopy = makeG('g-canopy', 'vsLeaf', 'fsVoxel',
      [{ arrayStride: 16, stepMode: 'instance', attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }] }], 'back');
    this.pipelines.district = makeG('g-district', 'vsDistrict', 'fsDistrict',
      [{ arrayStride: 32, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }, { shaderLocation: 1, offset: 16, format: 'float32x4' }] }], 'back');
    this.pipelines.wire = makeG(
      'g-wire',
      'vsWire',
      'fsWire',
      [{ arrayStride: 32, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }, { shaderLocation: 1, offset: 16, format: 'float32x4' }] }],
      'none',
    );
    const shadowDepth: GPUDepthStencilState = { format: 'depth16unorm', depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 2.0 };
    this.pipelines.occluders = d.createRenderPipeline({
      label: 'occluder-depth', layout: worldLayout,
      vertex: { module: shadow, entryPoint: 'vsDepthWorld' },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
      depthStencil: depthState,
    });
    this.pipelines.clearSun = d.createRenderPipeline({
      label: 'clear-sun-rectangle', layout: base,
      vertex: { module: shadow, entryPoint: 'vsClearSun' },
      depthStencil: { format: 'depth16unorm', depthCompare: 'always', depthWriteEnabled: true },
    });
    this.pipelines.shadowWorld = d.createRenderPipeline({
      label: 'shadow-world',
      layout: worldLayout,
      vertex: { module: shadow, entryPoint: 'vsShadowWorld' },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
      depthStencil: shadowDepth,
    });
    this.computes.sunHorizon = d.createComputePipeline({
      label: 'sun-horizon', layout: 'auto', compute: { module: d.createShaderModule({ label: 'sun-horizon', code: sunHorizonShader }), entryPoint: 'main' },
    });
    this.sunHorizonGroup = d.createBindGroup({ layout: this.computes.sunHorizon.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: this.frameBuffer } },
      { binding: 2, resource: { buffer: this.skylineBuffer } },
    ] });
    this.computes.asphalt = d.createComputePipeline({
      label: 'asphalt', layout: 'auto', compute: { module: d.createShaderModule({ label: 'asphalt', code: asphaltShader }), entryPoint: 'main' },
    });
    this.streetGroup = d.createBindGroup({ layout: this.computes.asphalt.getBindGroupLayout(0), entries: [{ binding: 4, resource: this.streetMask.createView() }] });
    this.computes.debrisCull = d.createComputePipeline({
      label: 'debris-cull', layout: 'auto', compute: { module: d.createShaderModule({ code: debrisCulling }), entryPoint: 'cull' },
    });
    this.debrisCullingGroup = d.createBindGroup({
      layout: this.computes.debrisCull.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.frameBuffer } },
        { binding: 2, resource: { buffer: this.debrisInput } },
        { binding: 3, resource: { buffer: this.debrisBuffer } },
        { binding: 4, resource: { buffer: this.debrisArguments } },
      ],
    });
    this.pipelines.shadowDebris = d.createRenderPipeline({
      label: 'shadow-debris', layout: debrisLayout, vertex: { module: gbuf, entryPoint: 'vsShadowDebris' },
      primitive: { topology: 'triangle-list', cullMode: 'back' }, depthStencil: shadowDepth,
    });
    this.pipelines.shadowEntity = d.createRenderPipeline({
      label: 'shadow-entity',
      layout: base,
      vertex: { module: shadow, entryPoint: 'vsShadowEntity', buffers: [voxelVertex] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: shadowDepth,
    });
    this.computes.direct = d.createComputePipeline({ label: 'direct', layout: layout(this.bgl.g0, this.bgl.g1, this.bgl.direct), compute: { module: direct, entryPoint: 'main' } });
    this.computes.indirect = d.createComputePipeline({ label: 'indirect', layout: layout(this.bgl.g0, this.bgl.g1, this.bgl.indirect), compute: { module: indirect, entryPoint: 'main' } });
    for (const [name, code] of Object.entries({ reflectClassify: classifyReflections(), reflectTrace: traceReflections(), reflectResolve: resolveReflections() })) {
      const module = d.createShaderModule({ label: name, code });
      this.computes[name] = d.createComputePipeline({ label: name, layout: layout(this.bgl.g0, this.bgl.g1, this.bgl[name]), compute: { module, entryPoint: 'main' } });
    }
    // Two specialisations of one module: frames without an open portal skip the portal trace entirely.
    for (const [name, portals] of [['composite', false], ['compositePortals', true]] as const) {
      this.pipelines[name] = d.createRenderPipeline({
        label: name,
        layout: layout(this.bgl.g0, this.bgl.g1, this.bgl.composite),
        vertex: { module: composite, entryPoint: 'vsFull' },
        fragment: { module: composite, entryPoint: 'fsComposite', targets: [{ format: 'rgba16float' }], constants: { PORTALS_ENABLED: portals ? 1 : 0 } },
        primitive: { topology: 'triangle-list' },
      });
    }
    this.pipelines.temporal = d.createRenderPipeline({
      label: 'temporal-resolve',
      layout: layout(this.bgl.g0, this.bgl.g1, this.bgl.temporal),
      vertex: { module: temporal, entryPoint: 'vsFull' },
      fragment: { module: temporal, entryPoint: 'resolve', targets: [{ format: 'rgba8unorm' }] },
      primitive: { topology: 'triangle-list' },
    });
    const postLayout = layout(this.bgl.g0, this.bgl.g1, this.bgl.post);
    const fullscreen = (label: string, fs: string, format: GPUTextureFormat, blend?: GPUBlendState) =>
      d.createRenderPipeline({
        label,
        layout: postLayout,
        vertex: { module: post, entryPoint: 'vsFull' },
        fragment: { module: post, entryPoint: fs, targets: [{ format, blend }] },
        primitive: { topology: 'triangle-list' },
      });
    this.pipelines.threshold = fullscreen('bloom-threshold', 'fsThreshold', 'rgba16float');
    this.pipelines.down = fullscreen('bloom-down', 'fsDownsample', 'rgba16float');
    this.pipelines.up = fullscreen('bloom-up', 'fsUpsampleAdd', 'rgba16float', {
      color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
    });
    this.pipelines.post = fullscreen('post', 'fsPost', this.format);
    this.group0 = d.createBindGroup({
      layout: this.bgl.g0,
      entries: [
        { binding: 0, resource: { buffer: this.frameBuffer } },
        { binding: 1, resource: { buffer: this.paletteBuffer } },
        { binding: 2, resource: this.atmosphere.sky.createView() },
        { binding: 3, resource: this.linearSampler },
        { binding: 4, resource: this.streetMask.createView() },
        { binding: 5, resource: this.surfaceMaps.createView({ dimension: '2d-array' }) },
        { binding: 6, resource: d.createSampler({
          magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat',
        }) },
      ],
    });
    this.debrisGroup = d.createBindGroup({ layout: this.bgl.debris, entries: [{ binding: 0, resource: { buffer: this.debrisBuffer } }] });
  }

  private ensureGroup1(): void {
    if (!this.group1Dirty) return;
    this.group1 = this.device.createBindGroup({
      layout: this.bgl.g1,
      entries: [
        { binding: 0, resource: { buffer: this.chunkTableBuffer } },
        { binding: 1, resource: { buffer: this.poolBuffer } },
        { binding: 2, resource: { buffer: this.entityTableBuffer } },
        { binding: 3, resource: { buffer: this.heapBuffer } },
        { binding: 4, resource: { buffer: this.skylineBuffer } },
        { binding: 5, resource: { buffer: this.entityBinBuffer } },
        { binding: 6, resource: { buffer: this.irradiance.buffer } },
      ],
    });
    this.group1Dirty = false;
  }

  setQuality(settings: QualitySettings) {
    this.settings = settings;
  }

  resize(width: number, height: number, outputWidth = width, outputHeight = height): void {
    const w = Math.max(2, width & ~1);
    const h = Math.max(2, height & ~1);
    if (this.targets && this.targets.bloom.length === this.settings.bloomLevels && this.targets.width === w && this.targets.height === h && this.targets.outputWidth === outputWidth && this.targets.outputHeight === outputHeight) return;
    const d = this.device;
    const history = this.targets?.outputWidth === outputWidth && this.targets.outputHeight === outputHeight ? this.targets.history : undefined;
    if (this.targets) {
      const t = this.targets;
      if (!history) for (const tex of t.history) tex.destroy();
      for (const tex of [t.albedo, t.normal, t.material, t.motion, t.depth, t.sunVis, ...t.gi, ...t.refl, t.reflectionTiles, t.hitDirection, ...t.dist, t.hdr, ...t.bloom]) tex.destroy();
    }
    const RA = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    const ST = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
    const mk = (size: [number, number], format: GPUTextureFormat, usage: number) => d.createTexture({ size, format, usage });
    const hw = w >> 1;
    const hh = h >> 1;
    const bloom: GPUTexture[] = [];
    for (let i = 1; i <= this.settings.bloomLevels; i++) {
      const usage = i === 1 ? RA | GPUTextureUsage.STORAGE_BINDING : RA;
      bloom.push(mk([Math.max(1, w >> i), Math.max(1, h >> i)], 'rgba16float', usage));
    }
    this.targets = {
      width: w,
      height: h,
      outputWidth, outputHeight,
      motion: mk([w, h], 'rgba16float', RA),
      history: history ?? [mk([outputWidth, outputHeight], 'rgba8unorm', RA), mk([outputWidth, outputHeight], 'rgba8unorm', RA)],
      albedo: mk([w, h], 'rgba8unorm', RA),
      normal: mk([w, h], 'rgba16float', RA),
      material: mk([w, h], 'rgba8unorm', RA),
      depth: mk([w, h], 'depth32float', RA),
      sunVis: mk([w, h], 'rgba8unorm', ST),
      gi: [mk([hw, hh], 'rgba16float', ST), mk([hw, hh], 'rgba16float', ST)],
      refl: [mk([w, h], 'rgba8unorm', ST), mk([w, h], 'rgba8unorm', ST)],
      reflectionTiles: mk([Math.ceil(w / 8), Math.ceil(h / 8)], 'r32uint', ST),
      // Ray hit radiance dies at reflectResolve, before bloom starts. One
      // texture serves both. Each attachment that is stored has a later reader.
      hitRadiance: bloom[0],
      hitDirection: mk([hw, hh], 'rgba16float', ST),
      dist: [mk([hw, hh], 'r32float', ST), mk([hw, hh], 'r32float', ST)],
      hdr: mk([w, h], 'rgba16float', RA),
      bloom,
    };
    const t = this.targets;
    this.geometry.resize(t.depth);
    const v = (tex: GPUTexture) => tex.createView();
    const direct = d.createBindGroup({
      layout: this.bgl.direct,
      entries: [
        { binding: 0, resource: v(t.depth) },
        { binding: 1, resource: v(t.normal) },
        { binding: 2, resource: v(t.sunVis) },
        { binding: 3, resource: v(t.material) },
        { binding: 10, resource: v(this.shadowMap) },
        { binding: 11, resource: this.shadowSampler },
        { binding: 12, resource: v(this.meshes.shadow) },
      ],
    });
    const indirect = [0, 1].map((p) =>
      d.createBindGroup({
        layout: this.bgl.indirect,
        entries: [
          { binding: 0, resource: v(t.depth) },
          { binding: 1, resource: v(t.normal) },
          { binding: 4, resource: v(t.gi[p ^ 1]) },
          { binding: 6, resource: v(t.dist[p ^ 1]) },
          { binding: 7, resource: v(t.gi[p]) },
          { binding: 9, resource: v(t.dist[p]) },
          { binding: 10, resource: v(this.shadowMap) },
          { binding: 11, resource: this.shadowSampler },
        ],
      }),
    ) as [GPUBindGroup, GPUBindGroup];
    const reflectClassify = d.createBindGroup({ layout: this.bgl.reflectClassify, entries: [
      { binding: 0, resource: v(t.material) }, { binding: 1, resource: v(t.reflectionTiles) },
    ] });
    const reflectTrace = d.createBindGroup({ layout: this.bgl.reflectTrace, entries: [
      { binding: 0, resource: v(t.depth) }, { binding: 1, resource: v(t.normal) }, { binding: 2, resource: v(t.material) },
      { binding: 3, resource: v(t.reflectionTiles) }, { binding: 4, resource: v(t.hitRadiance) },
      { binding: 5, resource: v(t.hitDirection) }, { binding: 10, resource: v(this.shadowMap) },
      { binding: 11, resource: this.shadowSampler },
    ] });
    const reflectResolve = [0, 1].map((p) => d.createBindGroup({ layout: this.bgl.reflectResolve, entries: [
      { binding: 0, resource: v(t.depth) }, { binding: 1, resource: v(t.normal) }, { binding: 2, resource: v(t.material) },
      { binding: 3, resource: v(t.hitRadiance) }, { binding: 4, resource: v(t.hitDirection) },
      { binding: 5, resource: v(t.refl[p ^ 1]) }, { binding: 6, resource: v(t.refl[p]) }, { binding: 7, resource: v(t.motion) },
    ] })) as [GPUBindGroup, GPUBindGroup];
    const composite = [0, 1].map((p) =>
      d.createBindGroup({
        layout: this.bgl.composite,
        entries: [
          { binding: 0, resource: v(t.depth) },
          { binding: 1, resource: v(t.normal) },
          { binding: 2, resource: v(t.material) },
          { binding: 3, resource: v(t.albedo) },
          { binding: 4, resource: v(t.sunVis) },
          { binding: 5, resource: v(t.gi[p]) },
          { binding: 6, resource: v(t.refl[p]) },
          { binding: 7, resource: v(this.shadowMap) },
          { binding: 8, resource: this.shadowSampler },
          { binding: 9, resource: v(this.atmosphere.volume[p]) },
          { binding: 10, resource: v(this.turbulence) },
          { binding: 11, resource: this.noiseSampler },
        ],
      }),
    ) as [GPUBindGroup, GPUBindGroup];
    const temporal = [0, 1].map((p) => d.createBindGroup({
      layout: this.bgl.temporal,
      entries: [
        { binding: 0, resource: v(t.hdr) },
        { binding: 1, resource: v(t.history[p ^ 1]) },
        { binding: 2, resource: v(t.depth) },
        { binding: 3, resource: v(t.motion) },
        { binding: 4, resource: this.linearSampler },
      ],
    })) as [GPUBindGroup, GPUBindGroup];
    const postGroup = (src: GPUTexture, bloomSrc: GPUTexture, wide = this.placeholder) =>
      d.createBindGroup({
        layout: this.bgl.post,
        entries: [
          { binding: 0, resource: v(src) },
          { binding: 1, resource: v(bloomSrc) },
          { binding: 2, resource: this.linearSampler },
          { binding: 3, resource: v(wide) },
        ],
      });
    // bloom[0] = threshold(hdr); bloom[i] = down(bloom[i-1]); then up-add bloom[i] -> bloom[i-1]
    const bloomGroups = [postGroup(t.hdr, this.placeholder)];
    for (let i = 1; i < this.settings.bloomLevels; i++) bloomGroups.push(postGroup(t.bloom[i - 1], this.placeholder));
    for (let i = this.settings.bloomLevels - 1; i >= 2; i--) bloomGroups.push(postGroup(t.bloom[i], this.placeholder));
    this.passGroups = { direct, indirect, reflectClassify, reflectTrace, reflectResolve, composite, temporal, bloom: bloomGroups,
      post: [postGroup(t.history[0], t.bloom[0], t.bloom[1]), postGroup(t.history[1], t.bloom[0], t.bloom[1])] };
  }

  uploadSurfaceMaps(levels: Uint8Array<ArrayBuffer>[]): void {
    levels.forEach((data, mipLevel) => {
      const width = SURFACE_WIDTH >> mipLevel;
      this.device.queue.writeTexture({ texture: this.surfaceMaps, mipLevel }, data,
        { bytesPerRow: width * 4, rowsPerImage: width }, [width, width, SURFACE_LAYERS]);
    });
  }

  uploadPalette(palette: Float32Array): void {
    this.device.queue.writeBuffer(this.paletteBuffer, 0, src(palette));
  }

  private uploadMesh(map: Map<number, MeshBuffer>, id: number, words: Uint32Array | undefined): void {
    const existing = map.get(id);
    if (!words || words.length === 0) {
      if (existing) {
        existing.buffer.destroy();
        map.delete(id);
      }
      return;
    }
    const bytes = words.byteLength;
    if (existing && existing.capacityBytes >= bytes) {
      this.device.queue.writeBuffer(existing.buffer, 0, src(words));
      existing.quads = words.length / WORDS_PER_QUAD;
      return;
    }
    existing?.buffer.destroy();
    const capacityBytes = Math.ceil((bytes * 1.25) / 256) * 256;
    const buffer = this.device.createBuffer({ size: capacityBytes, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(buffer, 0, src(words));
    map.set(id, { buffer, quads: words.length / WORDS_PER_QUAD, capacityBytes });
  }

  uploadWorld(meshes: WorldMeshCache, changed?: number[]): void {
    this.geometry.upload(meshes, changed);
  }

  uploadTriangleMesh(id: number, vertices: Float32Array, indices: Uint32Array): void {
    this.meshes.upload(id, vertices, indices);
  }

  releaseTriangleMesh(id: number): void {
    this.meshes.release(id);
  }

  uploadTexture(id: number, source: MeshTextureSource): void {
    this.meshes.uploadTexture(id, source);
  }

  setEntityMesh(meshId: number, words: Uint32Array): void {
    this.uploadMesh(this.entityMeshes, meshId, words);
  }

  deleteEntityMesh(meshId: number): void {
    this.uploadMesh(this.entityMeshes, meshId, undefined);
  }

  uploadOccupancy(grid: VoxelOccupancyGrid, uploads: OccupancyUploads): void {
    const q = this.device.queue;
    this.horizonDirty = true;
    q.writeBuffer(this.skylineBuffer, 0, src(grid.skyline));
    const neededWords = grid.capacity * SLOT_WORDS;
    if (uploads.poolReallocated || neededWords > this.poolCapacityWords) {
      this.poolBuffer.destroy();
      this.poolCapacityWords = neededWords;
      this.poolBuffer = this.device.createBuffer({ size: neededWords * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      q.writeBuffer(this.poolBuffer, 0, src(grid.pool), 0, grid.highWater * SLOT_WORDS);
      q.writeBuffer(this.chunkTableBuffer, 0, src(grid.table));
      this.irradiance.invalidate(grid, uploads, this.chunkTableBuffer, this.poolBuffer);
      this.group1Dirty = true;
      return;
    }
    this.irradiance.invalidate(grid, uploads, this.chunkTableBuffer, this.poolBuffer);
    // Coalesce contiguous dirty slots into ranged writes.
    const slots = uploads.slots.sort((a, b) => a - b);
    let i = 0;
    while (i < slots.length) {
      let j = i;
      while (j + 1 < slots.length && slots[j + 1] === slots[j] + 1) j++;
      q.writeBuffer(this.poolBuffer, slots[i] * SLOT_WORDS * 4, src(grid.pool), slots[i] * SLOT_WORDS, (slots[j] - slots[i] + 1) * SLOT_WORDS);
      i = j + 1;
    }
    if (uploads.tableRange) {
      const [a, b] = uploads.tableRange;
      q.writeBuffer(this.chunkTableBuffer, a * 4, src(grid.table), a, b - a + 1);
    }
  }

  uploadEntityHeap(heap: Uint8Array, byteStart: number, byteEnd: number, reallocated: boolean): void {
    if (reallocated || heap.byteLength > this.heapCapacityBytes) {
      this.heapBuffer.destroy();
      this.heapCapacityBytes = heap.byteLength;
      this.heapBuffer = this.device.createBuffer({ size: Math.max(16, heap.byteLength), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      this.device.queue.writeBuffer(this.heapBuffer, 0, src(heap));
      this.group1Dirty = true;
      return;
    }
    const a = byteStart & ~3;
    const b = Math.min(heap.byteLength, (byteEnd + 3) & ~3);
    if (b > a) this.device.queue.writeBuffer(this.heapBuffer, a, src(heap), a, b - a);
  }

  setWires(vertices: Float32Array): void {
    this.wireBuffer?.destroy();
    this.wireBuffer = null;
    this.wireVertexCount = vertices.length / 8;
    if (this.wireVertexCount === 0) return;
    this.wireBuffer = this.device.createBuffer({ size: vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(this.wireBuffer, 0, src(vertices));
  }

  /** Draw a packed-quad mesh, or only its quad ranges [first, count, ...]. */
  private drawMesh(pass: GPURenderPassEncoder, mesh: MeshBuffer, firstInstance: number, ranges?: readonly number[]): void {
    pass.setVertexBuffer(0, mesh.buffer);
    if (!ranges) {
      for (let q = 0; q < mesh.quads; q += QUADS_PER_BATCH) pass.drawIndexed(Math.min(QUADS_PER_BATCH, mesh.quads - q) * 6, 1, 0, q * 4, firstInstance);
      return;
    }
    for (let r = 0; r < ranges.length; r += 2) {
      const end = Math.min(mesh.quads, ranges[r] + ranges[r + 1]);
      for (let q = ranges[r]; q < end; q += QUADS_PER_BATCH) pass.drawIndexed(Math.min(QUADS_PER_BATCH, end - q) * 6, 1, 0, q * 4, firstInstance);
    }
  }

  /** One box and one indexed indirect draw per visible entity range that has a world box. */
  private writeEntityRanges(s: FrameSubmission): number {
    let count = 0;
    const add = (mesh: MeshBuffer, row: number, first: number, quads: number, low: ArrayLike<number>, high: ArrayLike<number>) => {
      if (count * INDIRECT_WORDS >= this.entityArguments.length) {
        const words = new Uint32Array(this.entityArguments.length * 2);
        words.set(this.entityArguments);
        this.entityArguments = words;
        const boxes = new Float32Array(this.entityBoxes.length * 2);
        boxes.set(this.entityBoxes);
        this.entityBoxes = boxes;
      }
      this.entityArguments.set([quads * 6, 1, 0, first * 4, row], count * INDIRECT_WORDS);
      this.entityBoxes.set([low[0], low[1], low[2], 1, high[0], high[1], high[2], 0], count * ENTITY_BOX_FLOATS);
      this.entityRangeMeshes[count++] = mesh;
    };
    for (const draw of s.entityDraws) {
      if (!draw.visible || !draw.low || !draw.high) continue;
      const mesh = this.entityMeshes.get(draw.meshId);
      if (!mesh) continue;
      const ranges = draw.ranges ?? [0, mesh.quads];
      for (let r = 0; r < ranges.length; r += 2) {
        const end = Math.min(mesh.quads, ranges[r] + ranges[r + 1]);
        for (let q = ranges[r]; q < end; q += QUADS_PER_BATCH) add(mesh, draw.tableIndex, q, Math.min(QUADS_PER_BATCH, end - q), draw.low, draw.high);
      }
    }
    this.entityRangeMeshes.length = count;
    if (count) this.geometry.writeEntities(this.entityBoxes, this.entityArguments, count);
    return count;
  }

  render(s: FrameSubmission): void {
    const d = this.device;
    const t = this.targets;
    this.ensureGroup1();
    d.queue.writeBuffer(this.frameBuffer, 0, src(s.frame));
    d.queue.writeBuffer(this.entityBinBuffer, 0, src(s.entityBins));
    d.queue.writeBuffer(this.entityTableBuffer, 0, src(s.entityTable), 0, Math.max(1, s.entityCount) * ENTITY_FLOATS * 4);
    if (s.debrisCount > 0) {
      this.debrisDraw[4] = s.debrisCount;
      d.queue.writeBuffer(this.debrisArguments, 0, this.debrisDraw);
      d.queue.writeBuffer(this.debrisInput, 0, src(s.debris), 0, s.debrisCount * DEBRIS_FLOATS);
    }
    if (s.canopy?.length) d.queue.writeBuffer(this.leafBuffer, 0, src(s.canopy));
    this.meshes.writeInstances(s.meshInstances, s.meshInstanceCount);
    // Before any pass is encoded: growing the cull buffers replaces the visibility bind group.
    const culledRanges = this.geometry.validOccluders && this.indirectRows ? this.writeEntityRanges(s) : 0;
    let enc = d.createCommandEncoder({ label: 'rumble-v4-frame' });
    const passes: GPUCommandBuffer[] = [];
    const endPass = (pass: GPURenderPassEncoder | GPUComputePassEncoder) => {
      pass.end();
      if (this.timings.isolate) {
        passes.push(enc.finish());
        enc = d.createCommandEncoder();
      }
    };
    const p = this.parity;

    const names: string[] = [];
    const querySet = this.pendingTimings.size < READBACK_LIMIT ? this.querySet : null;
    const timestamps = (name: string): GPURenderPassTimestampWrites | undefined => {
      if (!querySet) return;
      const index = names.length * 2;
      if (index >= QUERY_COUNT) throw new Error('GPU timestamp query capacity exceeded');
      names.push(name);
      return { querySet, beginningOfPassWriteIndex: index, endOfPassWriteIndex: index + 1 };
    };
    if (this.horizonDirty || s.redrawSun) {
      const horizon = enc.beginComputePass({ label: 'sun-horizon', timestampWrites: timestamps('sun-horizon') });
      horizon.setPipeline(this.computes.sunHorizon);
      horizon.setBindGroup(0, this.sunHorizonGroup);
      horizon.dispatchWorkgroups(Math.ceil(CHUNKS_X / 8), Math.ceil(CHUNKS_Z / 8));
      endPass(horizon);
      this.horizonDirty = false;
    }
    if (!this.streetReady) {
      const street = enc.beginComputePass({ label: 'asphalt', timestampWrites: timestamps('asphalt') });
      street.setPipeline(this.computes.asphalt);
      street.setBindGroup(0, this.streetGroup);
      street.dispatchWorkgroups(STREET_TEXELS / 8, STREET_TEXELS / 8);
      endPass(street);
      this.streetReady = true;
    }
    if (s.debrisCount > 0) {
      const debris = enc.beginComputePass({ label: 'debris-cull', timestampWrites: timestamps('debris-cull') });
      debris.setPipeline(this.computes.debrisCull);
      debris.setBindGroup(0, this.debrisCullingGroup);
      debris.dispatchWorkgroups(Math.ceil(s.debrisCount / 64));
      endPass(debris);
    }
    const refresh = this.irradiance.update(enc, timestamps, this.settings.cacheChunks);
    if (refresh) endPass(refresh);
    const depthReady = this.geometry.validOccluders;
    if (depthReady) {
      const depthPass = enc.beginRenderPass({
        label: 'occluder-depth', timestampWrites: timestamps('occluder-depth'), colorAttachments: [],
        depthStencilAttachment: { view: t.depth.createView(), depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'store' },
      });
      depthPass.setPipeline(this.pipelines.occluders);
      depthPass.setBindGroup(0, this.group0);
      depthPass.setBindGroup(1, this.group1);
      this.geometry.draw(depthPass);
      endPass(depthPass);
      endPass(this.geometry.dispatch(enc, this.group0, 'reduceDepth', timestamps('hi-z')));
    }
    if (s.redrawSun) {
      endPass(this.geometry.dispatch(enc, this.group0, 'sunCull', timestamps('sun-cull')));
      const shadow = enc.beginRenderPass({
        label: 'sun-shadow-map', timestampWrites: timestamps('sun-shadow-map'), colorAttachments: [],
        depthStencilAttachment: { view: this.staticShadow.createView(), depthClearValue: 1, depthLoadOp: s.shadowRect ? 'load' : 'clear', depthStoreOp: 'store' },
      });
      shadow.setBindGroup(0, this.group0);
      shadow.setBindGroup(1, this.group1);
      if (s.shadowRect) {
        const [x, y, width, height] = s.shadowRect;
        shadow.setScissorRect(x, SHADOW_MAP_SIZE - y - height, width, height);
        shadow.setPipeline(this.pipelines.clearSun);
        shadow.draw(3);
      }
      shadow.setPipeline(this.pipelines.shadowWorld);
      this.geometry.draw(shadow);
      // Fine architecture never moves, so its depth is kept with the static world.
      shadow.setPipeline(this.pipelines.shadowEntity);
      shadow.setIndexBuffer(this.indexBuffer, 'uint32');
      for (const draw of s.entityDraws) {
        if (!draw.staticShadowMap) continue;
        const mesh = this.entityMeshes.get(draw.meshId);
        if (mesh) this.drawMesh(shadow, mesh, draw.tableIndex);
      }
      endPass(shadow);
    }
    if (s.redrawCasters) {
      // Restore the static depth before adding moving casters, so old silhouettes disappear.
      enc.copyTextureToTexture({ texture: this.staticShadow }, { texture: this.shadowMap }, [SHADOW_MAP_SIZE, SHADOW_MAP_SIZE]);
      const overlay = enc.beginRenderPass({
        label: 'sun-shadow-entities', timestampWrites: timestamps('sun-shadow-entities'), colorAttachments: [],
        depthStencilAttachment: { view: this.shadowMap.createView(), depthLoadOp: 'load', depthStoreOp: 'store' },
      });
      overlay.setBindGroup(0, this.group0);
      overlay.setBindGroup(1, this.group1);
      overlay.setIndexBuffer(this.indexBuffer, 'uint32');
      overlay.setPipeline(this.pipelines.shadowEntity);
      for (const draw of s.entityDraws) {
        if (!draw.castsShadowMap) continue;
        const mesh = this.entityMeshes.get(draw.meshId);
        if (mesh) this.drawMesh(overlay, mesh, draw.tableIndex);
      }
      if (s.debrisCount > 0) {
        overlay.setPipeline(this.pipelines.shadowDebris);
        overlay.setBindGroup(2, this.debrisGroup);
        overlay.drawIndirect(this.debrisArguments, 0);
      }
      endPass(overlay);
    }

    if (s.meshDraws.some((draw) => draw.castsShadow)) {
      const meshShadow = enc.beginRenderPass({
        label: 'sun-shadow-meshes', timestampWrites: timestamps('sun-shadow-meshes'), colorAttachments: [],
        depthStencilAttachment: { view: this.meshes.shadow.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
      });
      this.meshes.drawShadow(meshShadow, s.meshDraws);
      endPass(meshShadow);
    }

    endPass(this.geometry.dispatch(enc, this.group0, depthReady ? 'cameraCull' : 'frustumCull', timestamps('chunk-cull')));
    // Entity ranges hidden behind this frame's world occluders keep zero instances.
    if (culledRanges) endPass(this.geometry.dispatch(enc, this.group0, 'entityCull', timestamps('entity-cull')));
    this.geometry.validOccluders = true;
    // ---- G-buffer ----
    const gpass = enc.beginRenderPass({
      label: 'gbuffer',
      colorAttachments: [
        { view: t.albedo.createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' },
        { view: t.normal.createView(), clearValue: { r: 0, g: 1, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' },
        { view: t.material.createView(), clearValue: { r: 0, g: 1, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' },
        { view: t.motion.createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' },
      ],
      depthStencilAttachment: { view: t.depth.createView(), depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'store' },
      timestampWrites: timestamps('gbuffer'),
    });
    gpass.setBindGroup(0, this.group0);
    gpass.setBindGroup(1, this.group1);
    gpass.setPipeline(this.pipelines.world);
    this.geometry.draw(gpass);
    gpass.setIndexBuffer(this.indexBuffer, 'uint32');
    gpass.setPipeline(this.pipelines.entity);
    if (culledRanges) {
      let bound: MeshBuffer | null = null;
      for (let i = 0; i < culledRanges; i++) {
        const mesh = this.entityRangeMeshes[i];
        if (mesh !== bound) gpass.setVertexBuffer(0, (bound = mesh).buffer);
        gpass.drawIndexedIndirect(this.geometry.entityArguments, i * INDIRECT_WORDS * 4);
      }
    }
    for (const draw of s.entityDraws) {
      if (!draw.visible || draw.ranges?.length === 0 || (culledRanges && draw.low)) continue;
      const mesh = this.entityMeshes.get(draw.meshId);
      if (mesh) this.drawMesh(gpass, mesh, draw.tableIndex, draw.ranges);
    }
    if (s.debrisCount > 0) {
      gpass.setPipeline(this.pipelines.debris);
      gpass.setBindGroup(2, this.debrisGroup);
      gpass.drawIndirect(this.debrisArguments, 0);
    }
    if (s.leafCubes) {
      gpass.setPipeline(this.pipelines.canopy);
      gpass.setVertexBuffer(0, this.leafBuffer);
      gpass.draw(18, s.leafCubes);
    }
    gpass.setPipeline(this.pipelines.water);
    gpass.draw(6);
    if (s.drawDistrict) {
      gpass.setPipeline(this.pipelines.district);
      gpass.setVertexBuffer(0, this.district);
      gpass.draw(this.district.size / 32);
    }
    if (s.drawWires && this.wireBuffer) {
      gpass.setPipeline(this.pipelines.wire);
      gpass.setVertexBuffer(0, this.wireBuffer);
      gpass.draw(this.wireVertexCount);
    }
    if (s.meshDraws.length) this.meshes.drawGbuffer(gpass, s.meshDraws);
    endPass(gpass);

    this.atmosphere.encode(s.frame, p, (label) => enc.beginComputePass({ label, timestampWrites: timestamps(label) }), endPass);

    // ---- ray-traced direct sun + indirect ----
    const cpass = enc.beginComputePass({ label: 'direct', timestampWrites: timestamps('direct') });
    cpass.setBindGroup(0, this.group0);
    cpass.setBindGroup(1, this.group1);
    cpass.setPipeline(this.computes.direct);
    cpass.setBindGroup(2, this.passGroups.direct);
    cpass.dispatchWorkgroups(Math.ceil(t.width / 8), Math.ceil(t.height / 8));
    endPass(cpass);
    const bounce = enc.beginComputePass({ label: 'indirect', timestampWrites: timestamps('indirect') });
    bounce.setBindGroup(0, this.group0);
    bounce.setBindGroup(1, this.group1);
    bounce.setPipeline(this.computes.indirect);
    bounce.setBindGroup(2, this.passGroups.indirect[p]);
    bounce.dispatchWorkgroups(Math.ceil(t.width / 2 / 8), Math.ceil(t.height / 2 / 8));
    endPass(bounce);

    const compute = (label: string, group: GPUBindGroup, coverage: number) => {
      const pass = enc.beginComputePass({ label, timestampWrites: timestamps(label) });
      pass.setPipeline(this.computes[label]);
      pass.setBindGroup(0, this.group0);
      pass.setBindGroup(1, this.group1);
      pass.setBindGroup(2, group);
      pass.dispatchWorkgroups(Math.ceil(t.width / coverage), Math.ceil(t.height / coverage));
      endPass(pass);
    };
    compute('reflectClassify', this.passGroups.reflectClassify, 8);
    compute('reflectTrace', this.passGroups.reflectTrace, 16);
    compute('reflectResolve', this.passGroups.reflectResolve[p], 8);

    // ---- composite ----
    const comp = enc.beginRenderPass({
      label: 'composite',
      timestampWrites: timestamps('composite'),
      colorAttachments: [{ view: t.hdr.createView(), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
    });
    comp.setBindGroup(0, this.group0);
    comp.setBindGroup(1, this.group1);
    comp.setPipeline(this.pipelines[s.drawPortals ? 'compositePortals' : 'composite']);
    comp.setBindGroup(2, this.passGroups.composite[p]);
    comp.draw(3);
    endPass(comp);

    // ---- bloom chain ----
    let g = 0;
    const fullscreenPass = (label: string, target: GPUTexture, pipeline: GPURenderPipeline, group: GPUBindGroup, load: GPULoadOp) => {
      const pass = enc.beginRenderPass({
        label, timestampWrites: timestamps(label),
        colorAttachments: [{ view: target.createView(), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: load, storeOp: 'store' }],
      });
      pass.setBindGroup(0, this.group0);
      pass.setBindGroup(1, this.group1);
      pass.setPipeline(pipeline);
      pass.setBindGroup(2, group);
      pass.draw(3);
      endPass(pass);
    };
    // Bloom stays at internal resolution and is sampled in output UV space.
    fullscreenPass('temporal-resolve', t.history[p], this.pipelines.temporal, this.passGroups.temporal[p], 'clear');
    fullscreenPass('bloom-threshold', t.bloom[0], this.pipelines.threshold, this.passGroups.bloom[g++], 'clear');
    for (let i = 1; i < this.settings.bloomLevels; i++) fullscreenPass(`bloom-down-${i}`, t.bloom[i], this.pipelines.down, this.passGroups.bloom[g++], 'clear');
    for (let i = this.settings.bloomLevels - 1; i >= 2; i--) fullscreenPass(`bloom-up-${i}`, t.bloom[i - 1], this.pipelines.up, this.passGroups.bloom[g++], 'load');

    // ---- post to swapchain ----
    const isolate = this.timings.isolate;
    if (isolate && (!this.profileTarget || this.profileTarget.width !== this.context.canvas.width || this.profileTarget.height !== this.context.canvas.height)) {
      this.profileTarget?.destroy();
      this.profileTarget = d.createTexture({ size: [this.context.canvas.width, this.context.canvas.height], format: this.format, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    }
    const swap = isolate ? this.profileTarget! : this.context.getCurrentTexture();
    const ppass = enc.beginRenderPass({
      label: 'post',
      colorAttachments: [{ view: swap.createView(), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
      timestampWrites: timestamps('post'),
    });
    ppass.setBindGroup(0, this.group0);
    ppass.setBindGroup(1, this.group1);
    ppass.setPipeline(this.pipelines.post);
    ppass.setBindGroup(2, this.passGroups.post[p]);
    ppass.draw(3);
    ppass.end();

    let readback: GPUBuffer | null = null;
    const bytes = names.length * 16;
    if (querySet && this.queryResolve) {
      enc.resolveQuerySet(querySet, 0, names.length * 2, this.queryResolve, 0);
      readback = this.queryReadbacks.pop() ?? d.createBuffer({ size: QUERY_COUNT * 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      enc.copyBufferToBuffer(this.queryResolve, 0, readback, 0, bytes);
    }
    const last = enc.finish();
    const submit = () => {
      d.queue.submit([last]);
      if (!readback) return;
      const buffer = readback;
      const frame = s.frameIndex;
      const pending = buffer.mapAsync(GPUMapMode.READ, 0, bytes).then(() => {
        const values = new BigUint64Array(buffer.getMappedRange(0, bytes));
        const passMs: Record<string, number> = {};
        for (let i = 0; i < names.length; i++) passMs[names[i]] = Number(values[2 * i + 1] - values[2 * i]) / 1e6;
        const elapsedMs = Number(values[values.length - 1] - values[0]) / 1e6;
        const starts = names.map((_, i) => Number(values[i * 2] - values[0]) / 1e6);
        buffer.unmap();
        this.queryReadbacks.push(buffer);
        this.timings.publish(frame, elapsedMs, passMs, isolate, starts);
      }, () => buffer.destroy()).finally(() => this.pendingTimings.delete(pending));
      this.pendingTimings.add(pending);
    };
    if (isolate) {
      this.profileSubmission = (async () => {
        for (const commands of passes) {
          d.queue.submit([commands]);
          await d.queue.onSubmittedWorkDone();
        }
        submit();
      })();
    } else submit();
    this.parity ^= 1;
  }

  async finish(): Promise<void> {
    if (this.profileSubmission) { await this.profileSubmission; this.profileSubmission = undefined; }
    await Promise.all([this.device.queue.onSubmittedWorkDone(), ...this.pendingTimings]);
  }

  dispose(): void {
    this.device.destroy();
  }
}
