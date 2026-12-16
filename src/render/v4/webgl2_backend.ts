/**
 * WebGL2 fallback backend ("WebGL2 3D-texture DDA fallback", GLSL ES 3.00).
 *
 * Mobile frame structure using fragment passes in place of compute.
 *   G-buffer raster (MRT) -> sun shadow map -> cached sun visibility -> half-res
 *   1-ray GI + reflections with temporal accumulation -> composite (shafts, fog, far field,
 *   blackbody fireballs) -> temporal upscale -> bloom -> linear grade and display mapping.
 *
 * Occupancy lives in textures: chunk table (3D R32UI), 0.8 m sub-brick occupancy (3D R8, rebuilt
 * on the CPU from the slot masks of dirty chunks only), slot pool (2D R32UI, POOL_SLOTS_PER_ROW
 * slots per row, only dirty slots re-uploaded). Entity table and entity voxel heap are integer
 * textures. Depth is reversed-Z with a GREATER test; EXT_clip_control (zero-to-one) is used when
 * available so stored depth equals WebGPU NDC z, otherwise stored depth = 0.5 + 0.5 * ndc z and
 * the shaders convert (see glsl_common.ts).
 */
import { NOISE_SIDE, volumeNoise } from './volume_noise';
import { asphaltGlShader, STREET_TEXELS } from './asphalt';
import { temporalGlShader } from './temporal';
import { BIN_DIMENSIONS, BIN_TEXTURE_HEIGHT, ENTITY_MASK_TEXELS } from './entity_bins';
import { QUALITY_PRESETS } from './quality';
import { GpuTimings } from './gpu_timing';
import { CHUNK_COUNT, CHUNKS_X, CHUNKS_Y, CHUNKS_Z, WORLD_ORIGIN } from '../../voxel/world';
import { VOXEL_SIZE_M } from '../../shared/v4_protocol';
import { SLOT_MASK_OFFSET, SLOT_WORDS, type OccupancyUploads, type VoxelOccupancyGrid } from '../../voxel/occupancy';
import { WORDS_PER_QUAD, WorldMeshCache, regionOfChunk } from '../../voxel/mesher';
import { DEBRIS_FLOATS, ENTITY_FLOATS, type FrameSubmission, type RenderBackend } from './backend';
import { WebGl2Meshes } from './mesh_webgl2';
import type { MeshTextureSource } from './mesh_webgpu';
import { FRAME, FRAME_FLOATS, HEAP_TEXTURE_WIDTH, MAX_DEBRIS, MAX_ENTITIES, SHADOW_MAP_SIZE } from './shader_constants';
import { frontFaceRanges, sortQuadsByFace } from './architectural_geometry';
import { buildDistantDistrict } from './district';
import { MAX_LEAF_CUBES } from './canopy';
import { SURFACE_LAYERS, SURFACE_LEVELS, SURFACE_WIDTH } from './surface_maps';
import { POOL_SLOTS_PER_ROW, POOL_SLOTS_SHIFT, SUB_BRICKS_X, SUB_BRICKS_Y, SUB_BRICKS_Z, type GlslOptions } from './glsl_common';
import {
  compositeShader,
  depthOnlyFragmentShader,
  fullscreenVertexShader,
  gbufferFragmentShader,
  gbufferVertexShader,
  indirectShader,
  postShader,
  shadowVertexShader,
  sunVisibilityShader,
  type IndirectBudget,
} from './glsl_passes';

const QUADS_PER_BATCH = 1 << 18;
const BLOOM_LEVELS = QUALITY_PRESETS['mobile-webgl2'].bloomLevels;
const ENTITY_TEXELS = ENTITY_FLOATS / 4;
const POOL_ROW_TEXELS = POOL_SLOTS_PER_ROW * SLOT_WORDS;
const CHUNK_SLICE = CHUNKS_X * CHUNKS_Y;
const PALETTE_BYTES = 192 * 16;
/** Fallback-tier ray budget for the half-res indirect pass. */
const INDIRECT_BUDGET: IndirectBudget = { giRays: 1, giIterations: 128, reflectionIterations: 224, secondaryShadowIterations: 160 };
const MAX_PENDING_FRAMES = 8;
interface TimerFrame {
  frame: number;
  isolated: boolean;
  passes: { name: string; query: WebGLQuery }[];
}

/** Fixed texture units per sampler name, shared by every program. */
const SAMPLER_UNITS: Record<string, number> = {
  uChunkTable: 0,
  uTurbulence: 12,
  uSubBricks: 1,
  uPool: 2,
  uEntities: 3,
  uHeap: 4,
  uStreet: 6,
  uSurfaceMaps: 7,
  uDepth: 5,
  uNormal: 6,
  uMaterial: 7,
  uAlbedo: 8,
  uSunVis: 9,
  uGi: 10,
  uGiPrev: 10,
  uRefl: 11,
  uReflPrev: 11,
  uDistPrev: 12,
  uShadowMap: 13,
  uMeshShadow: 12,
  uSkyline: 14,
  uEntityBins: 15,
  uMotion: 8,
  uHistory: 9,
  uSource: 14,
  uBloom: 15,
};
/** Unit used for texture creation and uploads (never sampled). */
const SCRATCH_UNIT = 16;

interface ClipControlExtension {
  readonly LOWER_LEFT_EXT: number;
  readonly ZERO_TO_ONE_EXT: number;
  clipControlEXT(origin: number, depth: number): void;
}

interface TimerQueryExtension {
  readonly TIME_ELAPSED_EXT: number;
  readonly GPU_DISJOINT_EXT: number;
}

interface MeshBuffer {
  buffer: WebGLBuffer;
  quads: number;
  capacityBytes: number;
  words: Uint32Array;
  /** A world region: the mesher's array it was uploaded from, and its face-direction starts. */
  source?: Uint32Array;
  faces?: Uint32Array;
}

interface Program {
  label: string;
  program: WebGLProgram;
  entity: WebGLUniformLocation | null;
}

interface Targets {
  width: number;
  height: number;
  outputWidth: number;
  outputHeight: number;
  motion: WebGLTexture;
  history: [WebGLTexture, WebGLTexture];
  historyFbo: WebGLFramebuffer[];
  albedo: WebGLTexture;
  normal: WebGLTexture;
  material: WebGLTexture;
  depth: WebGLTexture;
  sunVis: WebGLTexture;
  gi: [WebGLTexture, WebGLTexture];
  refl: [WebGLTexture, WebGLTexture];
  dist: [WebGLTexture, WebGLTexture];
  hdr: WebGLTexture;
  bloom: WebGLTexture[];
  bloomSizes: Array<[number, number]>;
  gbufferFbo: WebGLFramebuffer;
  sunVisFbo: WebGLFramebuffer;
  indirectFbo: [WebGLFramebuffer, WebGLFramebuffer];
  hdrFbo: WebGLFramebuffer;
  bloomFbo: WebGLFramebuffer[];
}

type ProgramName =
  | 'asphalt'
  | 'world'
  | 'entity'
  | 'debris'
  | 'water'
  | 'district'
  | 'canopy'
  | 'wire'
  | 'shadowWorld'
  | 'shadowEntity'
  | 'sunVisibility'
  | 'indirect'
  | 'composite'
  | 'compositePortals'
  | 'threshold'
  | 'downsample'
  | 'upsample'
  | 'temporal'
  | 'post';

export class WebGl2Backend implements RenderBackend {
  readonly kind = 'webgl2' as const;
  description = 'webgl2';
  private readonly gl: WebGL2RenderingContext;
  private readonly canvas: HTMLCanvasElement;
  private readonly options: GlslOptions;
  private readonly floatTargets: boolean;
  private readonly programs: Record<ProgramName, Program>;
  private readonly meshes: WebGl2Meshes;
  private targets: Targets | null = null;
  private readonly frameUbo: WebGLBuffer;
  private readonly paletteUbo: WebGLBuffer;
  private readonly indexBuffer: WebGLBuffer;
  private readonly voxelVao: WebGLVertexArrayObject;
  private readonly debrisVao: WebGLVertexArrayObject;
  private readonly debrisBuffer: WebGLBuffer;
  private readonly wireVao: WebGLVertexArrayObject;
  private readonly leafVao: WebGLVertexArrayObject;
  private readonly leafBuffer: WebGLBuffer;
  private readonly districtVao: WebGLVertexArrayObject;
  private readonly district: WebGLBuffer;
  private readonly districtCount: number;
  private wireBuffer: WebGLBuffer | null = null;
  private wireVertexCount = 0;
  private readonly emptyVao: WebGLVertexArrayObject;
  private readonly regionMeshes = new Map<number, MeshBuffer>();
  private readonly regionRanges: number[] = [];
  private readonly entityMeshes = new Map<number, MeshBuffer>();
  private readonly skylineTexture: WebGLTexture;
  private readonly chunkTableTexture: WebGLTexture;
  private readonly subBrickTexture: WebGLTexture;
  private readonly subBrickMirror = new Uint8Array(SUB_BRICKS_X * SUB_BRICKS_Y * SUB_BRICKS_Z);
  private poolTexture: WebGLTexture;
  private poolRows = 1;
  private readonly entityBinTexture: WebGLTexture;
  private readonly entityTexture: WebGLTexture;
  private heapTexture: WebGLTexture;
  private heapRows = 1;
  private readonly street: WebGLTexture;
  private readonly surfaceMaps: WebGLTexture;
  private readonly streetFbo: WebGLFramebuffer;
  private readonly turbulence: WebGLTexture;
  private readonly staticShadow: WebGLTexture;
  private readonly staticShadowFbo: WebGLFramebuffer;
  private readonly shadowMap: WebGLTexture;
  private readonly shadowFbo: WebGLFramebuffer;
  private parity = 0;
  private framesRendered = 0;
  private readonly timer: TimerQueryExtension | null;
  private readonly freeQueries: WebGLQuery[] = [];
  private readonly pendingQueries: TimerFrame[] = [];
  readonly timings = new GpuTimings();
  private contextLost = false;

  static create(canvas: HTMLCanvasElement): RenderBackend {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 is unavailable (no webgl2 context on this canvas)');
    return new WebGl2Backend(canvas, gl);
  }

  private constructor(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext) {
    this.canvas = canvas;
    this.gl = gl;
    canvas.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      this.contextLost = true;
      console.error('[webgl2] context lost');
    });
    canvas.addEventListener('webglcontextrestored', () => console.error('[webgl2] context restored; renderer must be recreated'));

    this.floatTargets = gl.getExtension('EXT_color_buffer_float') !== null;
    if (!this.floatTargets && gl.getExtension('EXT_color_buffer_half_float') === null) {
      throw new Error('WebGL2 fallback needs EXT_color_buffer_float or EXT_color_buffer_half_float for HDR targets');
    }
    const clip = gl.getExtension('EXT_clip_control') as ClipControlExtension | null;
    if (clip) clip.clipControlEXT(clip.LOWER_LEFT_EXT, clip.ZERO_TO_ONE_EXT);
    this.options = { depthZeroToOne: clip !== null };
    this.timer = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerQueryExtension | null;
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    const rendererName = String(gl.getParameter(debugInfo ? debugInfo.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    this.description = `webgl2 (${rendererName}; ${clip ? 'clip-control 0..1' : 'gl depth -1..1'}${this.timer ? '; timer queries' : ''})`;

    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 1);

    this.programs = this.createPrograms();
    this.meshes = new WebGl2Meshes(gl, this.options);

    this.frameUbo = this.createBuffer(gl.UNIFORM_BUFFER, Math.ceil((FRAME_FLOATS * 4) / 16) * 16, gl.DYNAMIC_DRAW);
    this.paletteUbo = this.createBuffer(gl.UNIFORM_BUFFER, PALETTE_BYTES, gl.DYNAMIC_DRAW);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this.frameUbo);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 1, this.paletteUbo);

    // Shared quad index buffer (0,1,2, 0,2,3 per quad) captured by the voxel VAO.
    const indices = new Uint32Array(QUADS_PER_BATCH * 6);
    for (let q = 0; q < QUADS_PER_BATCH; q++) {
      const v = q * 4;
      const o = q * 6;
      indices[o] = v;
      indices[o + 1] = v + 1;
      indices[o + 2] = v + 2;
      indices[o + 3] = v;
      indices[o + 4] = v + 2;
      indices[o + 5] = v + 3;
    }
    this.voxelVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.voxelVao);
    this.indexBuffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);

    this.debrisVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.debrisVao);
    this.debrisBuffer = this.createBuffer(gl.ARRAY_BUFFER, MAX_DEBRIS * DEBRIS_FLOATS * 4, gl.DYNAMIC_DRAW);
    for (let i = 0; i < 5; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, DEBRIS_FLOATS * 4, i * 16);
      gl.vertexAttribDivisor(i, 1);
    }

    this.wireVao = gl.createVertexArray()!;
    this.leafVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.leafVao);
    this.leafBuffer = this.createBuffer(gl.ARRAY_BUFFER, MAX_LEAF_CUBES * 16, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 16, 0);
    gl.vertexAttribDivisor(0, 1);
    const district = buildDistantDistrict();
    this.districtCount = district.length / 8;
    this.districtVao = gl.createVertexArray()!;
    this.district = gl.createBuffer()!;
    gl.bindVertexArray(this.districtVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.district);
    gl.bufferData(gl.ARRAY_BUFFER, district, gl.STATIC_DRAW);
    for (let i = 0; i < 2; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, i * 16);
    }
    gl.bindVertexArray(null);
    this.emptyVao = gl.createVertexArray()!;
    gl.bindVertexArray(null);

    // Occupancy textures.
    this.skylineTexture = this.texture2d(gl.RGBA32UI, CHUNKS_X, CHUNKS_Z, gl.NEAREST);
    this.chunkTableTexture = gl.createTexture()!;
    this.bindScratch(gl.TEXTURE_3D, this.chunkTableTexture);
    gl.texStorage3D(gl.TEXTURE_3D, 1, gl.R32UI, CHUNKS_X, CHUNKS_Y, CHUNKS_Z);
    this.nearestClamp(gl.TEXTURE_3D);
    this.subBrickTexture = gl.createTexture()!;
    this.bindScratch(gl.TEXTURE_3D, this.subBrickTexture);
    gl.texStorage3D(gl.TEXTURE_3D, 1, gl.R8, SUB_BRICKS_X, SUB_BRICKS_Y, SUB_BRICKS_Z);
    this.nearestClamp(gl.TEXTURE_3D);
    this.poolTexture = this.texture2d(gl.R32UI, POOL_ROW_TEXELS, 1, gl.NEAREST);
    this.entityBinTexture = this.texture2d(gl.RGBA32UI, BIN_DIMENSIONS[0] * ENTITY_MASK_TEXELS, BIN_TEXTURE_HEIGHT, gl.NEAREST);
    this.entityTexture = this.texture2d(gl.RGBA32UI, ENTITY_TEXELS, MAX_ENTITIES, gl.NEAREST);
    this.heapTexture = this.texture2d(gl.RGBA32UI, HEAP_TEXTURE_WIDTH, 1, gl.NEAREST);

    this.street = this.texture2d(gl.RGBA8, STREET_TEXELS, STREET_TEXELS, gl.LINEAR);
    this.streetFbo = this.framebuffer('asphalt', [this.street], null);
    this.surfaceMaps = gl.createTexture()!;
    this.bindScratch(gl.TEXTURE_2D_ARRAY, this.surfaceMaps);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, SURFACE_LEVELS, gl.RGBA8, SURFACE_WIDTH, SURFACE_WIDTH, SURFACE_LAYERS);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    this.turbulence = gl.createTexture()!;
    this.bindScratch(gl.TEXTURE_3D, this.turbulence);
    gl.texStorage3D(gl.TEXTURE_3D, 1, gl.RGBA8, NOISE_SIDE, NOISE_SIDE, NOISE_SIDE);
    gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, NOISE_SIDE, NOISE_SIDE, NOISE_SIDE, gl.RGBA, gl.UNSIGNED_BYTE, volumeNoise());
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    // Sun shadow map: depth with hardware comparison (PCF via LINEAR).
    this.staticShadow = this.texture2d(gl.DEPTH_COMPONENT32F, SHADOW_MAP_SIZE, SHADOW_MAP_SIZE, gl.NEAREST);
    this.staticShadowFbo = this.framebuffer('sun-static', [], this.staticShadow);
    this.shadowMap = this.texture2d(gl.DEPTH_COMPONENT32F, SHADOW_MAP_SIZE, SHADOW_MAP_SIZE, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LESS);
    this.shadowFbo = this.framebuffer('shadow', [], this.shadowMap);

    this.checkErrors('init');
  }

  // ------------------------------------------------------------------ setup helpers

  private createBuffer(target: number, bytes: number, usage: number): WebGLBuffer {
    const gl = this.gl;
    const buffer = gl.createBuffer()!;
    gl.bindBuffer(target, buffer);
    gl.bufferData(target, bytes, usage);
    return buffer;
  }

  private bindScratch(target: number, texture: WebGLTexture | null): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + SCRATCH_UNIT);
    gl.bindTexture(target, texture);
  }

  private nearestClamp(target: number): void {
    const gl = this.gl;
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (target === gl.TEXTURE_3D) gl.texParameteri(target, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
  }

  /** Immutable 2D texture, left bound on the scratch unit. */
  private texture2d(internalFormat: number, width: number, height: number, filter: number): WebGLTexture {
    const gl = this.gl;
    const texture = gl.createTexture()!;
    this.bindScratch(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, internalFormat, width, height);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  }

  private framebuffer(label: string, colors: WebGLTexture[], depth: WebGLTexture | null): WebGLFramebuffer {
    const gl = this.gl;
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    colors.forEach((texture, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, texture, 0));
    if (depth) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
    if (colors.length > 0) gl.drawBuffers(colors.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    else {
      gl.drawBuffers([gl.NONE]);
      gl.readBuffer(gl.NONE);
    }
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) throw new Error(`[webgl2] framebuffer '${label}' incomplete: 0x${status.toString(16)}`);
    return fbo;
  }

  private createPrograms(): Record<ProgramName, Program> {
    const gl = this.gl;
    const o = this.options;
    const fullscreen = fullscreenVertexShader(o);
    const sources: Record<ProgramName, [string, string]> = {
      asphalt: [fullscreen, asphaltGlShader(o)],
      world: [gbufferVertexShader(o, 'world'), gbufferFragmentShader(o, 'voxel')],
      entity: [gbufferVertexShader(o, 'entity'), gbufferFragmentShader(o, 'voxel')],
      debris: [gbufferVertexShader(o, 'debris'), gbufferFragmentShader(o, 'voxel')],
      water: [gbufferVertexShader(o, 'water'), gbufferFragmentShader(o, 'water')],
      canopy: [gbufferVertexShader(o, 'canopy'), gbufferFragmentShader(o, 'voxel')],
      district: [gbufferVertexShader(o, 'district'), gbufferFragmentShader(o, 'district')],
      wire: [gbufferVertexShader(o, 'wire'), gbufferFragmentShader(o, 'wire')],
      shadowWorld: [shadowVertexShader(o, false), depthOnlyFragmentShader(o)],
      shadowEntity: [shadowVertexShader(o, true), depthOnlyFragmentShader(o)],
      sunVisibility: [fullscreen, sunVisibilityShader(o)],
      indirect: [fullscreen, indirectShader(o, INDIRECT_BUDGET)],
      composite: [fullscreen, compositeShader(o, false)],
      compositePortals: [fullscreen, compositeShader(o, true)],
      threshold: [fullscreen, postShader(o, 'threshold')],
      downsample: [fullscreen, postShader(o, 'downsample')],
      upsample: [fullscreen, postShader(o, 'upsample')],
      temporal: [fullscreen, temporalGlShader(o)],
      post: [fullscreen, postShader(o, 'post')],
    };
    // Compile + link everything first so the driver can work in parallel, then check status.
    const shaderCache = new Map<string, WebGLShader>();
    const compile = (type: number, source: string): WebGLShader => {
      const key = `${type}:${source}`;
      const cached = shaderCache.get(key);
      if (cached) return cached;
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      shaderCache.set(key, shader);
      return shader;
    };
    const pending: Array<[ProgramName, WebGLProgram, WebGLShader, WebGLShader]> = [];
    for (const name of Object.keys(sources) as ProgramName[]) {
      const [vsSource, fsSource] = sources[name];
      const vs = compile(gl.VERTEX_SHADER, vsSource);
      const fs = compile(gl.FRAGMENT_SHADER, fsSource);
      const program = gl.createProgram()!;
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      pending.push([name, program, vs, fs]);
    }
    const programs = {} as Record<ProgramName, Program>;
    for (const [name, program, vs, fs] of pending) {
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        const describe = (shader: WebGLShader, stage: string) => {
          if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return '';
          const source = gl.getShaderSource(shader) ?? '';
          const log = gl.getShaderInfoLog(shader) ?? '';
          const lines = source.split('\n');
          const context = [...log.matchAll(/ERROR: \d+:(\d+)/g)]
            .slice(0, 4)
            .map((m) => `  ${m[1]}: ${lines[Number(m[1]) - 1]?.trim() ?? ''}`)
            .join('\n');
          return `${stage}: ${log}\n${context}`;
        };
        const message = `[webgl2] program '${name}' failed: ${describe(vs, 'vertex')}${describe(fs, 'fragment')}${gl.getProgramInfoLog(program) ?? ''}`;
        console.error(message);
        throw new Error(message);
      }
      gl.useProgram(program);
      for (const [uniform, unit] of Object.entries(SAMPLER_UNITS)) {
        const location = gl.getUniformLocation(program, uniform);
        if (location) gl.uniform1i(location, unit);
      }
      const frameIndex = gl.getUniformBlockIndex(program, 'FrameBlock');
      if (frameIndex !== gl.INVALID_INDEX) {
        const size = gl.getActiveUniformBlockParameter(program, frameIndex, gl.UNIFORM_BLOCK_DATA_SIZE) as number;
        if (size !== FRAME_FLOATS * 4) throw new Error(`[webgl2] FrameBlock size ${size} != ${FRAME_FLOATS * 4}`);
        gl.uniformBlockBinding(program, frameIndex, 0);
      }
      const paletteIndex = gl.getUniformBlockIndex(program, 'PaletteBlock');
      if (paletteIndex !== gl.INVALID_INDEX) gl.uniformBlockBinding(program, paletteIndex, 1);
      programs[name] = { label: name, program, entity: gl.getUniformLocation(program, 'uEntity') };
    }
    for (const shader of shaderCache.values()) gl.deleteShader(shader);
    gl.useProgram(null);
    return programs;
  }

  // ------------------------------------------------------------------ targets

  private deleteTargets(t: Targets, keepHistory = false): void {
    const gl = this.gl;
    if (!keepHistory) for (const texture of t.history) gl.deleteTexture(texture);
    for (const texture of [t.albedo, t.normal, t.material, t.motion, t.depth, t.sunVis, ...t.gi, ...t.refl, ...t.dist, t.hdr, ...t.bloom]) gl.deleteTexture(texture);
    for (const fbo of [t.gbufferFbo, ...t.historyFbo, t.sunVisFbo, ...t.indirectFbo, t.hdrFbo, ...t.bloomFbo]) gl.deleteFramebuffer(fbo);
  }

  resize(width: number, height: number, outputWidth = width, outputHeight = height): void {
    const w = Math.max(2, width & ~1);
    const h = Math.max(2, height & ~1);
    if (this.targets && this.targets.width === w && this.targets.height === h && this.targets.outputWidth === outputWidth && this.targets.outputHeight === outputHeight) return;
    const gl = this.gl;
    const retained = this.targets?.outputWidth === outputWidth && this.targets.outputHeight === outputHeight ? this.targets.history : undefined;
    if (this.targets) this.deleteTargets(this.targets, Boolean(retained));
    const hw = w >> 1;
    const hh = h >> 1;
    const half = gl.RGBA16F;
    const distFormat = gl.RG16F;
    const albedo = this.texture2d(gl.RGBA8, w, h, gl.NEAREST);
    const normal = this.texture2d(half, w, h, gl.NEAREST);
    const material = this.texture2d(gl.RGBA8, w, h, gl.NEAREST);
    const motion = this.texture2d(half, w, h, gl.NEAREST);
    const history: [WebGLTexture, WebGLTexture] = retained ?? [
      this.texture2d(half, outputWidth, outputHeight, gl.LINEAR),
      this.texture2d(half, outputWidth, outputHeight, gl.LINEAR),
    ];
    const depth = this.texture2d(gl.DEPTH_COMPONENT32F, w, h, gl.NEAREST);
    const sunVis = this.texture2d(gl.RGBA8, w, h, gl.NEAREST);
    const gi: [WebGLTexture, WebGLTexture] = [this.texture2d(half, hw, hh, gl.NEAREST), this.texture2d(half, hw, hh, gl.NEAREST)];
    const refl: [WebGLTexture, WebGLTexture] = [this.texture2d(half, hw, hh, gl.NEAREST), this.texture2d(half, hw, hh, gl.NEAREST)];
    const dist: [WebGLTexture, WebGLTexture] = [this.texture2d(distFormat, hw, hh, gl.NEAREST), this.texture2d(distFormat, hw, hh, gl.NEAREST)];
    const hdr = this.texture2d(half, w, h, gl.LINEAR);
    const bloom: WebGLTexture[] = [];
    const bloomSizes: Array<[number, number]> = [];
    for (let i = 1; i <= BLOOM_LEVELS; i++) {
      const size: [number, number] = [Math.max(1, w >> i), Math.max(1, h >> i)];
      bloomSizes.push(size);
      bloom.push(this.texture2d(half, size[0], size[1], gl.LINEAR));
    }
    this.targets = {
      width: w,
      height: h,
      outputWidth, outputHeight, motion, history,
      historyFbo: history.map((texture, i) => this.framebuffer(`temporal-${i}`, [texture], null)),
      albedo,
      normal,
      material,
      depth,
      sunVis,
      gi,
      refl,
      dist,
      hdr,
      bloom,
      bloomSizes,
      gbufferFbo: this.framebuffer('gbuffer', [albedo, normal, material, motion], depth),
      sunVisFbo: this.framebuffer('sun-visibility', [sunVis], null),
      indirectFbo: [this.framebuffer('indirect-0', [gi[0], refl[0], dist[0]], null), this.framebuffer('indirect-1', [gi[1], refl[1], dist[1]], null)],
      hdrFbo: this.framebuffer('hdr', [hdr], null),
      bloomFbo: bloom.map((texture, i) => this.framebuffer(`bloom-${i}`, [texture], null)),
    };
  }

  // ------------------------------------------------------------------ uploads

  uploadSurfaceMaps(levels: Uint8Array<ArrayBuffer>[]): void {
    const gl = this.gl;
    this.bindScratch(gl.TEXTURE_2D_ARRAY, this.surfaceMaps);
    levels.forEach((data, level) => {
      const width = SURFACE_WIDTH >> level;
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, level, 0, 0, 0, width, width, SURFACE_LAYERS, gl.RGBA, gl.UNSIGNED_BYTE, data);
    });
  }

  uploadPalette(palette: Float32Array): void {
    const gl = this.gl;
    const data = new Float32Array(PALETTE_BYTES / 4);
    data.set(palette.subarray(0, Math.min(palette.length, data.length)));
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.paletteUbo);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, data);
  }

  private uploadMesh(map: Map<number, MeshBuffer>, id: number, words: Uint32Array | undefined): void {
    const gl = this.gl;
    const existing = map.get(id);
    if (!words || words.length === 0) {
      if (existing) {
        gl.deleteBuffer(existing.buffer);
        map.delete(id);
      }
      return;
    }
    gl.bindVertexArray(null);
    const bytes = words.byteLength;
    if (existing && existing.capacityBytes >= bytes) {
      gl.bindBuffer(gl.ARRAY_BUFFER, existing.buffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, words);
      existing.quads = words.length / WORDS_PER_QUAD;
      existing.words = words;
      return;
    }
    if (existing) gl.deleteBuffer(existing.buffer);
    const capacityBytes = Math.ceil((bytes * 1.25) / 256) * 256;
    const buffer = this.createBuffer(gl.ARRAY_BUFFER, capacityBytes, gl.STATIC_DRAW);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, words);
    map.set(id, { buffer, quads: words.length / WORDS_PER_QUAD, capacityBytes, words });
  }

  uploadWorld(meshes: WorldMeshCache, changed?: number[]): void {
    // On ANGLE Metal, splitting regions into per-chunk multi-draws raised the
    // G-buffer time from 4.99 to 21.49 ms. Keep contiguous region batches here.
    const regions = changed ? new Set(changed.map(regionOfChunk)) : meshes.regionMeshes.keys();
    for (const region of regions) {
      // A rebuilt region gets a new array, so the same array is already resident.
      const words = meshes.regionMeshes[region];
      if (words && this.regionMeshes.get(region)?.source === words) continue;
      // Grouped by face direction, so the G-buffer draws only the directions that face the camera.
      const sorted = words && sortQuadsByFace(words);
      this.uploadMesh(this.regionMeshes, region, sorted?.words);
      const uploaded = this.regionMeshes.get(region);
      if (uploaded && sorted) {
        uploaded.source = words;
        uploaded.faces = sorted.faces;
      }
    }
  }

  setEntityMesh(meshId: number, words: Uint32Array): void {
    this.uploadMesh(this.entityMeshes, meshId, words);
  }

  deleteEntityMesh(meshId: number): void {
    this.uploadMesh(this.entityMeshes, meshId, undefined);
  }

  /** Upload `count` pool slots starting at `first` into the 2D pool texture (row-aware runs). */
  private uploadPoolSlots(pool: Uint32Array, first: number, count: number): void {
    const gl = this.gl;
    let slot = first;
    let remaining = count;
    while (remaining > 0) {
      const row = slot >> POOL_SLOTS_SHIFT;
      const column = slot & (POOL_SLOTS_PER_ROW - 1);
      if (column === 0 && remaining >= POOL_SLOTS_PER_ROW) {
        const rows = Math.floor(remaining / POOL_SLOTS_PER_ROW);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, row, POOL_ROW_TEXELS, rows, gl.RED_INTEGER, gl.UNSIGNED_INT, pool, slot * SLOT_WORDS);
        slot += rows * POOL_SLOTS_PER_ROW;
        remaining -= rows * POOL_SLOTS_PER_ROW;
        continue;
      }
      const n = Math.min(remaining, POOL_SLOTS_PER_ROW - column);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, column * SLOT_WORDS, row, n * SLOT_WORDS, 1, gl.RED_INTEGER, gl.UNSIGNED_INT, pool, slot * SLOT_WORDS);
      slot += n;
      remaining -= n;
    }
  }

  /** Rewrite the 4x4x4 sub-brick block of one chunk in the CPU mirror; true when it changed. */
  private writeChunkSubBricks(grid: VoxelOccupancyGrid, chunkIndex: number): boolean {
    const cx = chunkIndex % CHUNKS_X;
    const rest = (chunkIndex - cx) / CHUNKS_X;
    const cy = rest % CHUNKS_Y;
    const cz = (rest - cy) / CHUNKS_Y;
    const slot = grid.table[chunkIndex];
    let lo = 0;
    let hi = 0;
    if (slot !== 0) {
      const base = (slot - 1) * SLOT_WORDS + SLOT_MASK_OFFSET;
      lo = grid.pool[base];
      hi = grid.pool[base + 1];
    }
    const mirror = this.subBrickMirror;
    let changed = false;
    for (let sb = 0; sb < 64; sb++) {
      const bit = sb < 32 ? (lo >>> sb) & 1 : (hi >>> (sb - 32)) & 1;
      const x = cx * 4 + (sb & 3);
      const y = cy * 4 + ((sb >> 2) & 3);
      const z = cz * 4 + (sb >> 4);
      const index = x + SUB_BRICKS_X * (y + SUB_BRICKS_Y * z);
      const value = bit ? 255 : 0;
      if (mirror[index] !== value) {
        mirror[index] = value;
        changed = true;
      }
    }
    return changed;
  }

  uploadOccupancy(grid: VoxelOccupancyGrid, uploads: OccupancyUploads): void {
    const gl = this.gl;
    this.bindScratch(gl.TEXTURE_2D, this.skylineTexture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, CHUNKS_X, CHUNKS_Z, gl.RGBA_INTEGER, gl.UNSIGNED_INT, grid.skyline, 0);
    const rowsNeeded = Math.max(1, Math.ceil(grid.capacity / POOL_SLOTS_PER_ROW));
    if (uploads.poolReallocated || rowsNeeded > this.poolRows) {
      gl.deleteTexture(this.poolTexture);
      this.poolRows = rowsNeeded;
      this.poolTexture = this.texture2d(gl.R32UI, POOL_ROW_TEXELS, rowsNeeded, gl.NEAREST);
      this.uploadPoolSlots(grid.pool, 0, Math.min(grid.highWater, grid.capacity));
      this.bindScratch(gl.TEXTURE_3D, this.chunkTableTexture);
      gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, CHUNKS_X, CHUNKS_Y, CHUNKS_Z, gl.RED_INTEGER, gl.UNSIGNED_INT, grid.table, 0);
      this.subBrickMirror.fill(0);
      for (let ci = 0; ci < CHUNK_COUNT; ci++) if (grid.table[ci] !== 0) this.writeChunkSubBricks(grid, ci);
      this.bindScratch(gl.TEXTURE_3D, this.subBrickTexture);
      gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, SUB_BRICKS_X, SUB_BRICKS_Y, SUB_BRICKS_Z, gl.RED, gl.UNSIGNED_BYTE, this.subBrickMirror, 0);
      return;
    }
    // Dirty slots only, coalesced into contiguous runs.
    if (uploads.slots.length > 0) {
      this.bindScratch(gl.TEXTURE_2D, this.poolTexture);
      const slots = [...uploads.slots].sort((a, b) => a - b);
      let i = 0;
      while (i < slots.length) {
        let j = i;
        while (j + 1 < slots.length && slots[j + 1] === slots[j] + 1) j++;
        this.uploadPoolSlots(grid.pool, slots[i], slots[j] - slots[i] + 1);
        i = j + 1;
      }
    }
    if (!uploads.tableRange) return;
    const [a, b] = uploads.tableRange;
    const z0 = Math.floor(a / CHUNK_SLICE);
    const z1 = Math.floor(b / CHUNK_SLICE);
    this.bindScratch(gl.TEXTURE_3D, this.chunkTableTexture);
    gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, z0, CHUNKS_X, CHUNKS_Y, z1 - z0 + 1, gl.RED_INTEGER, gl.UNSIGNED_INT, grid.table, z0 * CHUNK_SLICE);
    // Every rebuilt or freed chunk lies inside tableRange: refresh their sub-brick blocks.
    let min = [Infinity, Infinity, Infinity];
    let max = [-1, -1, -1];
    for (let ci = a; ci <= b; ci++) {
      if (!this.writeChunkSubBricks(grid, ci)) continue;
      const cx = ci % CHUNKS_X;
      const rest = (ci - cx) / CHUNKS_X;
      const cy = rest % CHUNKS_Y;
      const cz = (rest - cy) / CHUNKS_Y;
      min = [Math.min(min[0], cx), Math.min(min[1], cy), Math.min(min[2], cz)];
      max = [Math.max(max[0], cx), Math.max(max[1], cy), Math.max(max[2], cz)];
    }
    if (max[0] < 0) return;
    const [x0, y0, zs0] = [min[0] * 4, min[1] * 4, min[2] * 4];
    const [w, h, d] = [(max[0] - min[0] + 1) * 4, (max[1] - min[1] + 1) * 4, (max[2] - min[2] + 1) * 4];
    this.bindScratch(gl.TEXTURE_3D, this.subBrickTexture);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, SUB_BRICKS_X);
    gl.pixelStorei(gl.UNPACK_IMAGE_HEIGHT, SUB_BRICKS_Y);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, x0);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, y0);
    gl.pixelStorei(gl.UNPACK_SKIP_IMAGES, zs0);
    gl.texSubImage3D(gl.TEXTURE_3D, 0, x0, y0, zs0, w, h, d, gl.RED, gl.UNSIGNED_BYTE, this.subBrickMirror, 0);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    gl.pixelStorei(gl.UNPACK_IMAGE_HEIGHT, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_IMAGES, 0);
  }

  /** Upload heap texel rows [rowStart, rowEnd] from a u32 view (4 words/texel RGBA32UI, pads a trailing partial row). */
  private uploadHeapRows(words: Uint32Array, rowStart: number, rowEnd: number): void {
    const gl = this.gl;
    const W = HEAP_TEXTURE_WIDTH;
    const rowWords = W * 4;
    const fullRows = Math.min(rowEnd + 1, Math.floor(words.length / rowWords)) - rowStart;
    if (fullRows > 0) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, rowStart, W, fullRows, gl.RGBA_INTEGER, gl.UNSIGNED_INT, words, rowStart * rowWords);
    const partialRow = rowStart + Math.max(0, fullRows);
    if (partialRow <= rowEnd && partialRow * rowWords < words.length) {
      const padded = new Uint32Array(rowWords);
      padded.set(words.subarray(partialRow * rowWords, Math.min(words.length, (partialRow + 1) * rowWords)));
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, partialRow, W, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, padded, 0);
    }
  }

  uploadEntityHeap(heap: Uint8Array, byteStart: number, byteEnd: number, reallocated: boolean): void {
    const gl = this.gl;
    const aligned = (heap.byteOffset & 3) === 0 && (heap.byteLength & 3) === 0 ? heap : (() => {
      const copy = new Uint8Array((heap.byteLength + 3) & ~3);
      copy.set(heap);
      return copy;
    })();
    const words = new Uint32Array(aligned.buffer, aligned.byteOffset, aligned.byteLength >> 2);
    const rowWords = HEAP_TEXTURE_WIDTH * 4;
    const rowsNeeded = Math.max(1, Math.ceil(words.length / rowWords));
    if (reallocated || rowsNeeded > this.heapRows) {
      gl.deleteTexture(this.heapTexture);
      this.heapRows = rowsNeeded;
      this.heapTexture = this.texture2d(gl.RGBA32UI, HEAP_TEXTURE_WIDTH, rowsNeeded, gl.NEAREST);
      this.uploadHeapRows(words, 0, rowsNeeded - 1);
      return;
    }
    const w0 = byteStart >> 2;
    const w1 = Math.min(words.length, (byteEnd + 3) >> 2);
    if (w1 <= w0) return;
    this.bindScratch(gl.TEXTURE_2D, this.heapTexture);
    this.uploadHeapRows(words, Math.floor(w0 / rowWords), Math.floor((w1 - 1) / rowWords));
  }

  setWires(vertices: Float32Array): void {
    const gl = this.gl;
    if (this.wireBuffer) gl.deleteBuffer(this.wireBuffer);
    this.wireBuffer = null;
    this.wireVertexCount = vertices.length / 8;
    if (this.wireVertexCount === 0) return;
    gl.bindVertexArray(this.wireVao);
    this.wireBuffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.wireBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 32, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 16);
    gl.bindVertexArray(null);
  }

  // ------------------------------------------------------------------ frame

  private bindTexture(unit: number, target: number, texture: WebGLTexture): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(target, texture);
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

  private use(name: ProgramName): Program {
    const program = this.programs[name];
    this.gl.useProgram(program.program);
    return program;
  }

  /** Draw a packed-quad mesh in QUADS_PER_BATCH batches (base vertex emulated by attribute offset),
   * or only its quad ranges [first, count, ...]. */
  private drawMesh(mesh: MeshBuffer, ranges?: readonly number[]): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.buffer);
    const count = ranges ? ranges.length : 2;
    for (let r = 0; r < count; r += 2) {
      const first = ranges ? ranges[r] : 0;
      const end = ranges ? Math.min(mesh.quads, first + ranges[r + 1]) : mesh.quads;
      for (let q = first; q < end; q += QUADS_PER_BATCH) {
        const quads = Math.min(QUADS_PER_BATCH, end - q);
        gl.vertexAttribIPointer(0, 2, gl.UNSIGNED_INT, 8, q * 4 * 8);
        gl.drawElements(gl.TRIANGLES, quads * 6, gl.UNSIGNED_INT, 0);
      }
    }
  }

  private fullscreen(fbo: WebGLFramebuffer | null, width: number, height: number, name: ProgramName): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, width, height);
    this.use(name);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private checkErrors(label: string): void {
    const gl = this.gl;
    for (let i = 0; i < 8; i++) {
      const error = gl.getError();
      if (error === gl.NO_ERROR) return;
      console.error(`[webgl2] GL error 0x${error.toString(16)} after ${label}`);
    }
  }

  private pollTimer(): void {
    const gl = this.gl;
    const timer = this.timer;
    if (!timer) return;
    if (gl.getParameter(timer.GPU_DISJOINT_EXT)) {
      // The entire pending interval is invalid, including results not yet available.
      for (const entry of this.pendingQueries) for (const pass of entry.passes) gl.deleteQuery(pass.query);
      this.pendingQueries.length = 0;
      return;
    }
    while (this.pendingQueries.length) {
      const { frame, passes, isolated } = this.pendingQueries[0];
      if (!gl.getQueryParameter(passes[passes.length - 1].query, gl.QUERY_RESULT_AVAILABLE)) break;
      const passMs: Record<string, number> = {};
      let elapsedMs = 0;
      for (const { name, query } of passes) {
        elapsedMs += passMs[name] = Number(gl.getQueryParameter(query, gl.QUERY_RESULT)) / 1e6;
        this.freeQueries.push(query);
      }
      this.pendingQueries.shift();
      this.timings.publish(frame, elapsedMs, isolated ? passMs : {}, isolated);
    }
  }

  private profileSubmission?: Promise<void>;

  render(s: FrameSubmission): void {
    const commands = this.encode(s);
    if (commands.next().done) return;
    this.profileSubmission = (async () => {
      do { await this.waitForGpu(); } while (!commands.next().done);
    })();
  }

  private *encode(s: FrameSubmission): Generator<void> {
    if (this.contextLost) return;
    const gl = this.gl;
    const t = this.targets!;
    const p = this.parity;
    const debug = this.framesRendered < 3;
    this.pollTimer();

    // ---- per-frame uploads ----
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.frameUbo);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, s.frame, 0, FRAME_FLOATS);
    this.bindScratch(gl.TEXTURE_2D, this.entityBinTexture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, BIN_DIMENSIONS[0] * ENTITY_MASK_TEXELS, BIN_TEXTURE_HEIGHT, gl.RGBA_INTEGER, gl.UNSIGNED_INT, s.entityBins, 0);
    const entityRows = Math.max(1, Math.min(MAX_ENTITIES, s.entityCount));
    this.bindScratch(gl.TEXTURE_2D, this.entityTexture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, ENTITY_TEXELS, entityRows, gl.RGBA_INTEGER, gl.UNSIGNED_INT, new Uint32Array(s.entityTable, 0, entityRows * ENTITY_FLOATS), 0);
    const debrisCount = Math.min(MAX_DEBRIS, s.debrisCount);
    if (debrisCount > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.debrisBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, s.debris, 0, debrisCount * DEBRIS_FLOATS);
    }
    // Persistent scene textures on their fixed units.
    this.bindTexture(SAMPLER_UNITS.uSkyline, gl.TEXTURE_2D, this.skylineTexture);
    this.bindTexture(SAMPLER_UNITS.uChunkTable, gl.TEXTURE_3D, this.chunkTableTexture);
    this.bindTexture(SAMPLER_UNITS.uSubBricks, gl.TEXTURE_3D, this.subBrickTexture);
    this.bindTexture(SAMPLER_UNITS.uPool, gl.TEXTURE_2D, this.poolTexture);
    this.bindTexture(SAMPLER_UNITS.uEntityBins, gl.TEXTURE_2D, this.entityBinTexture);
    this.bindTexture(SAMPLER_UNITS.uEntities, gl.TEXTURE_2D, this.entityTexture);
    this.bindTexture(SAMPLER_UNITS.uHeap, gl.TEXTURE_2D, this.heapTexture);

    // GPU timing covers the passes only (uploads excluded).
    const timer = this.pendingQueries.length < MAX_PENDING_FRAMES ? this.timer : null;
    const passes: TimerFrame['passes'] = [];
    const isolated = this.timings.isolate && timer !== null;
    const beginPass = (name: string) => {
      if (!timer || (!isolated && passes.length)) return;
      const query = this.freeQueries.pop() ?? gl.createQuery();
      if (!query) throw new Error('WebGL2 timer query allocation failed');
      gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
      passes.push({ name, query });
    };

    // ANGLE Metal can share a command buffer across elapsed queries. gl.finish()
    // on its own did not split the clock. Only the diagnostic replay yields to a
    // fence between queries. The live path uses one non-nested frame query.
    // ---- G-buffer ----
    if (this.framesRendered === 0) {
      beginPass('asphalt');
      gl.bindVertexArray(this.emptyVao);
      this.fullscreen(this.streetFbo, STREET_TEXELS, STREET_TEXELS, 'asphalt');
      if (isolated) yield gl.endQuery(timer.TIME_ELAPSED_EXT);
    }
    beginPass('gbuffer');
    this.bindTexture(SAMPLER_UNITS.uStreet, gl.TEXTURE_2D, this.street);
    this.bindTexture(SAMPLER_UNITS.uSurfaceMaps, gl.TEXTURE_2D_ARRAY, this.surfaceMaps);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.gbufferFbo);
    gl.viewport(0, 0, t.width, t.height);
    gl.disable(gl.BLEND);
    gl.colorMask(true, true, true, true);
    gl.depthMask(true);
    gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]);
    gl.clearBufferfv(gl.COLOR, 1, [0, 1, 0, 0]);
    gl.clearBufferfv(gl.COLOR, 2, [0, 1, 0, 0]);
    gl.clearBufferfv(gl.COLOR, 3, [0, 0, 0, 0]);
    gl.clearBufferfv(gl.DEPTH, 0, [0]);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.GREATER);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.frontFace(gl.CCW);
    gl.bindVertexArray(this.voxelVao);
    this.use('world');
    // Region quads are in world voxel units. Top faces are always drawn: fitted road caps slope.
    const eye = [0, 1, 2].map((axis) => (s.frame[FRAME.camPos + axis] - WORLD_ORIGIN[axis]) / VOXEL_SIZE_M);
    for (const r of s.visibleRegions) {
      const mesh = this.regionMeshes.get(r);
      if (!mesh) continue;
      const bounds = WorldMeshCache.regionBoundsVoxels(r);
      const ranges = mesh.faces && frontFaceRanges(mesh.faces, eye, [bounds[0], -Infinity, bounds[2]], [bounds[3], bounds[4], bounds[5]], this.regionRanges);
      if (!ranges || ranges.length) this.drawMesh(mesh, ranges);
    }
    if (s.entityDraws.length > 0) {
      const program = this.use('entity');
      for (const draw of s.entityDraws) {
        if (!draw.visible || draw.ranges?.length === 0) continue;
        const mesh = this.entityMeshes.get(draw.meshId);
        if (!mesh) continue;
        gl.uniform1i(program.entity, draw.tableIndex);
        this.drawMesh(mesh, draw.ranges);
      }
    }
    if (debrisCount > 0) {
      gl.bindVertexArray(this.debrisVao);
      this.use('debris');
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, debrisCount);
    }
    if (s.leafCubes) {
      gl.bindVertexArray(this.leafVao);
      if (s.canopy?.length) {
        gl.bindBuffer(gl.ARRAY_BUFFER, this.leafBuffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, s.canopy);
      }
      this.use('canopy');
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 18, s.leafCubes);
    }
    if (s.drawDistrict) {
      gl.bindVertexArray(this.districtVao);
      this.use('district');
      gl.drawArrays(gl.TRIANGLES, 0, this.districtCount);
    }
    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(this.emptyVao);
    this.use('water');
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    if (s.drawWires && this.wireBuffer && this.wireVertexCount > 0) {
      gl.bindVertexArray(this.wireVao);
      this.use('wire');
      gl.drawArrays(gl.TRIANGLES, 0, this.wireVertexCount);
    }
    if (s.meshDraws.length) {
      this.meshes.drawGbuffer(s.meshDraws, s.meshInstances);
      if (s.meshDraws.some((draw) => draw.castsShadow)) {
        this.meshes.drawShadow(s.meshDraws, s.meshInstances);
        gl.bindFramebuffer(gl.FRAMEBUFFER, t.gbufferFbo);
        gl.viewport(0, 0, t.width, t.height);
        gl.depthFunc(gl.GREATER);
      }
    }
    if (debug) this.checkErrors('gbuffer');

    if (s.redrawCasters) {
      gl.viewport(0, 0, SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
      gl.depthFunc(gl.LESS);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(2, 2);
      gl.bindVertexArray(this.voxelVao);
      if (s.redrawSun) {
        if (isolated) yield gl.endQuery(timer.TIME_ELAPSED_EXT);
        beginPass('sun-shadow-map');
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.staticShadowFbo);
        if (s.shadowRect) { gl.enable(gl.SCISSOR_TEST); gl.scissor(...s.shadowRect); }
        gl.clearBufferfv(gl.DEPTH, 0, [1]);
        gl.enable(gl.CULL_FACE);
        this.use('shadowWorld');
        for (const r of s.shadowRegions) {
          const mesh = this.regionMeshes.get(r);
          if (mesh) this.drawMesh(mesh);
        }
        gl.disable(gl.CULL_FACE);
        // Fine architecture never moves, so its depth is kept with the static world.
        const staticEntity = this.use('shadowEntity');
        for (const draw of s.entityDraws) {
          if (!draw.staticShadowMap) continue;
          const mesh = this.entityMeshes.get(draw.meshId);
          if (!mesh) continue;
          gl.uniform1i(staticEntity.entity, draw.tableIndex);
          this.drawMesh(mesh);
        }
        if (s.shadowRect) gl.disable(gl.SCISSOR_TEST);
      }
      if (isolated) yield gl.endQuery(timer.TIME_ELAPSED_EXT);
      beginPass('sun-shadow-entities');
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.staticShadowFbo);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.shadowFbo);
      gl.blitFramebuffer(0, 0, SHADOW_MAP_SIZE, SHADOW_MAP_SIZE, 0, 0, SHADOW_MAP_SIZE, SHADOW_MAP_SIZE, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo);
      const shadowEntity = this.use('shadowEntity');
      for (const draw of s.entityDraws) {
        if (!draw.castsShadowMap) continue;
        const mesh = this.entityMeshes.get(draw.meshId);
        if (!mesh) continue;
        gl.uniform1i(shadowEntity.entity, draw.tableIndex);
        this.drawMesh(mesh);
      }
      gl.disable(gl.POLYGON_OFFSET_FILL);
    }
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.bindVertexArray(this.emptyVao);
    if (debug) this.checkErrors('shadow map');

    // ---- sun visibility from the static and dynamic shadow map ----
    if (isolated) yield gl.endQuery(timer.TIME_ELAPSED_EXT);
    beginPass('direct');
    this.bindTexture(SAMPLER_UNITS.uShadowMap, gl.TEXTURE_2D, this.shadowMap);
    this.bindTexture(SAMPLER_UNITS.uMeshShadow, gl.TEXTURE_2D, this.meshes.shadow);
    this.bindTexture(SAMPLER_UNITS.uDepth, gl.TEXTURE_2D, t.depth);
    this.bindTexture(SAMPLER_UNITS.uNormal, gl.TEXTURE_2D, t.normal);
    this.bindTexture(SAMPLER_UNITS.uMaterial, gl.TEXTURE_2D, t.material);
    this.bindTexture(SAMPLER_UNITS.uAlbedo, gl.TEXTURE_2D, t.albedo);
    this.fullscreen(t.sunVisFbo, t.width, t.height, 'sunVisibility');

    // ---- half-res GI + reflections with temporal accumulation ----
    if (isolated) yield gl.endQuery(timer.TIME_ELAPSED_EXT);
    beginPass('indirect');
    this.bindTexture(SAMPLER_UNITS.uShadowMap, gl.TEXTURE_2D, this.shadowMap);
    this.bindTexture(SAMPLER_UNITS.uGiPrev, gl.TEXTURE_2D, t.gi[p ^ 1]);
    this.bindTexture(SAMPLER_UNITS.uReflPrev, gl.TEXTURE_2D, t.refl[p ^ 1]);
    this.bindTexture(SAMPLER_UNITS.uDistPrev, gl.TEXTURE_2D, t.dist[p ^ 1]);
    this.fullscreen(t.indirectFbo[p], t.width >> 1, t.height >> 1, 'indirect');
    if (debug) this.checkErrors('ray tracing');

    // ---- composite ----
    if (isolated) yield gl.endQuery(timer.TIME_ELAPSED_EXT);
    beginPass('composite');
    this.bindTexture(SAMPLER_UNITS.uTurbulence, gl.TEXTURE_3D, this.turbulence);
    this.bindTexture(SAMPLER_UNITS.uSunVis, gl.TEXTURE_2D, t.sunVis);
    this.bindTexture(SAMPLER_UNITS.uGi, gl.TEXTURE_2D, t.gi[p]);
    this.bindTexture(SAMPLER_UNITS.uRefl, gl.TEXTURE_2D, t.refl[p]);
    this.bindTexture(SAMPLER_UNITS.uShadowMap, gl.TEXTURE_2D, this.shadowMap);
    this.fullscreen(t.hdrFbo, t.width, t.height, s.drawPortals ? 'compositePortals' : 'composite');

    if (isolated) yield gl.endQuery(timer.TIME_ELAPSED_EXT);
    beginPass('temporal-resolve');
    this.bindTexture(SAMPLER_UNITS.uSource, gl.TEXTURE_2D, t.hdr);
    this.bindTexture(SAMPLER_UNITS.uMotion, gl.TEXTURE_2D, t.motion);
    this.bindTexture(SAMPLER_UNITS.uHistory, gl.TEXTURE_2D, t.history[p ^ 1]);
    this.fullscreen(t.historyFbo[p], t.outputWidth, t.outputHeight, 'temporal');

    // ---- bloom chain ----
    if (isolated) yield gl.endQuery(timer.TIME_ELAPSED_EXT);
    beginPass('bloom-threshold');
    this.bindTexture(SAMPLER_UNITS.uSource, gl.TEXTURE_2D, t.hdr);
    this.fullscreen(t.bloomFbo[0], t.bloomSizes[0][0], t.bloomSizes[0][1], 'threshold');
    for (let i = 1; i < BLOOM_LEVELS; i++) {
      if (isolated) yield gl.endQuery(timer.TIME_ELAPSED_EXT);
      beginPass(`bloom-down-${i}`);
      this.bindTexture(SAMPLER_UNITS.uSource, gl.TEXTURE_2D, t.bloom[i - 1]);
      this.fullscreen(t.bloomFbo[i], t.bloomSizes[i][0], t.bloomSizes[i][1], 'downsample');
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.blendEquation(gl.FUNC_ADD);
    for (let i = BLOOM_LEVELS - 1; i >= 1; i--) {
      if (isolated) yield gl.endQuery(timer.TIME_ELAPSED_EXT);
      beginPass(`bloom-up-${i}`);
      this.bindTexture(SAMPLER_UNITS.uSource, gl.TEXTURE_2D, t.bloom[i]);
      this.fullscreen(t.bloomFbo[i - 1], t.bloomSizes[i - 1][0], t.bloomSizes[i - 1][1], 'upsample');
    }
    gl.disable(gl.BLEND);

    // ---- post to the default framebuffer ----
    if (isolated) yield gl.endQuery(timer.TIME_ELAPSED_EXT);
    beginPass('post');
    this.bindTexture(SAMPLER_UNITS.uSource, gl.TEXTURE_2D, t.history[p]);
    this.bindTexture(SAMPLER_UNITS.uBloom, gl.TEXTURE_2D, t.bloom[0]);
    this.fullscreen(null, t.outputWidth, t.outputHeight, 'post');
    gl.bindVertexArray(null);
    if (debug) this.checkErrors('post');

    if (timer) {
      gl.endQuery(timer.TIME_ELAPSED_EXT);
      this.pendingQueries.push({ frame: s.frameIndex, isolated, passes });
      gl.flush();
    }
    this.parity ^= 1;
    this.framesRendered++;
  }

  async finish(): Promise<void> {
    if (this.profileSubmission) { await this.profileSubmission; this.profileSubmission = undefined; }
    await this.waitForGpu();
  }

  private waitForGpu(): Promise<void> {
    const gl = this.gl;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!sync) {
      gl.finish();
      this.pollTimer();
      return Promise.resolve();
    }
    gl.flush();
    // Sync status only updates between tasks: yield through a message channel (no timer clamping).
    const channel = new MessageChannel();
    return new Promise<void>((resolve) => {
      const poll = () => {
        const status = gl.clientWaitSync(sync, 0, 0);
        if (status === gl.TIMEOUT_EXPIRED && !this.contextLost) {
          channel.port2.postMessage(null);
          return;
        }
        if (status === gl.WAIT_FAILED) gl.finish();
        gl.deleteSync(sync);
        channel.port1.close();
        this.pollTimer();
        resolve();
      };
      channel.port1.onmessage = poll;
      poll();
    });
  }

  dispose(): void {
    const gl = this.gl;
    if (this.targets) this.deleteTargets(this.targets);
    this.targets = null;
    for (const mesh of [...this.regionMeshes.values(), ...this.entityMeshes.values()]) gl.deleteBuffer(mesh.buffer);
    this.regionMeshes.clear();
    this.entityMeshes.clear();
    for (const program of Object.values(this.programs)) gl.deleteProgram(program.program);
    for (const texture of [this.skylineTexture, this.chunkTableTexture, this.subBrickTexture, this.poolTexture, this.entityBinTexture, this.entityTexture, this.heapTexture, this.turbulence, this.staticShadow, this.shadowMap]) gl.deleteTexture(texture);
    gl.deleteFramebuffer(this.streetFbo);
    gl.deleteTexture(this.street);
    gl.deleteTexture(this.surfaceMaps);
    gl.deleteFramebuffer(this.staticShadowFbo);
    gl.deleteFramebuffer(this.shadowFbo);
    for (const buffer of [this.frameUbo, this.paletteUbo, this.indexBuffer, this.debrisBuffer, this.wireBuffer, this.district, this.leafBuffer]) if (buffer) gl.deleteBuffer(buffer);
    for (const vao of [this.voxelVao, this.debrisVao, this.wireVao, this.emptyVao, this.districtVao, this.leafVao]) gl.deleteVertexArray(vao);
    for (const query of this.freeQueries) gl.deleteQuery(query);
    for (const entry of this.pendingQueries) for (const pass of entry.passes) gl.deleteQuery(pass.query);
  }
}
