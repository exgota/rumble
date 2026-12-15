/**
 * RumbleV4Renderer: WebGPU-first real-time voxel ray tracing renderer for the ~20 cm micro-voxel
 * world, with automatic WebGL2 fallback.
 *
 * Owns the GPU-facing mirrors of the voxel world (greedy-meshed region batches + occupancy
 * brickmap), oriented voxel entities (hero vehicles, ragdoll parts, viewmodels, detached islands),
 * cosmetic debris, blackbody explosion volumes, overhead wires and the seamless weather cycle.
 */
import { VoxelMat, VOXEL_SIZE_M, type DynamicVoxelIslandDesc, type Quat, type Vec3, type VoxelCarveBeamOp, type VoxelCarveSphereOp } from '../../shared/v4_protocol';
import { VOXEL_MATERIAL_MASK, assertWarmEmissivePalette, buildGpuPalette, materialSpec } from '../../voxel/materials';
import type { HeroVoxelAsset } from '../../voxel/assets';
import type { CityStream } from '../../voxel/city_stream';
import { MeshScheduler, type MeshQueueStats } from '../../voxel/mesh_scheduler';
import { REGION_COUNT, WorldMeshCache, meshVolume } from '../../voxel/mesher';
import { VoxelOccupancyGrid } from '../../voxel/occupancy';
import { VoxelVolume } from '../../voxel/sculpt';
import { CHUNK_DIM, GRID_X, GRID_Y, GRID_Z, WORLD_ORIGIN, VoxelWorld, chunkCoordsOf } from '../../voxel/world';
import { carveBeam, carveSphere, type VoxelCarveResultEx } from '../../voxel/carve';
import { mulberry32 } from '../../voxel/noise';
import type { WireSpan } from '../../voxel/city_layout';
import { RAIL_TERMINUS_Z } from '../../voxel/city_ground';
import { DEBRIS_FLOATS, ENTITY_FLOATS, type FrameSubmission, type RenderBackend, type RenderBackendKind } from './backend';
import {
  ENTITY_FLAG_CASTS,
  ENTITY_FLAG_HIDDEN,
  ENTITY_FLAG_VIEWMODEL,
  FRAME,
  FRAME_FLOATS,
  MAX_DEBRIS,
  MAX_ENTITIES,
  MAX_EXPLOSIONS,
  MAX_SMOKE_CARVES,
  SHADOW_MAP_HALF_EXTENT_M,
  SHADOW_MAP_SIZE,
} from './shader_constants';
import {
  add,
  dot,
  fromRotationTranslationScale,
  invert,
  lookAt,
  multiply,
  normalize,
  orthographic,
  perspectiveReversedInfinite,
  quatFromAxisAngle,
  quatMultiply,
  quatRotate,
  scale,
  sub,
  transformPoint,
  translation,
  type Mat4,
} from './math';
import { VFX_GLOW_COLORS, weatherAt, type WeatherState } from './weather';
import { QUALITY_PRESETS, ResolutionController, type QualityPreset, type QualitySettings } from './quality';
import { EntityBins } from './entity_bins';
import { Canopy } from './canopy';
import type { GpuTiming } from './gpu_timing';
import { loadSurfaceMaps } from './surface_maps';
import { WebGpuBackend } from './webgpu_backend';
import { WebGl2Backend } from './webgl2_backend';

export interface RumbleV4RendererOptions {
  /** Force a backend (default: WebGPU when navigator.gpu yields an adapter, else WebGL2). */
  forceBackend?: RenderBackendKind;
  /** Temporal accumulation cap for GI history (frames). */
  historyCap?: number;
  /** Per-axis internal resolution as a fraction of the output canvas. */
  scale?: number;
  quality?: QualityPreset;
  /** Defaults to adaptive resolution unless a fixed scale was supplied. */
  dynamicResolution?: boolean;
  targetFrameMs?: number;
  /** Optional, called once for each completed (non-disjoint) query set. */
  onGpuTiming?: (sample: GpuTiming) => void;
}

export interface VoxelEntityOptions {
  /** Local voxel-space point mapped to `position` (default: bottom centre). */
  pivot?: Vec3;
  position?: Vec3;
  rotation?: Quat;
  /** Participates in ray-traced shadows / GI / reflections (default true). */
  castsShadow?: boolean;
  viewmodel?: boolean;
  velocity?: Vec3;
  angularVelocity?: Vec3;
  /** Simple ballistic motion with ground bounce (used for detached islands in previews). */
  ballistic?: boolean;
}

interface SharedGeometry {
  meshId: number;
  heapOffset: number;
  heapBytes: number;
  references: number;
}

interface EntityRecord {
  id: number;
  volume: VoxelVolume;
  geometry: SharedGeometry;
  pivot: Vec3;
  position: Vec3;
  rotation: Quat;
  flags: number;
  velocity: Vec3;
  angularVelocity: Vec3;
  ballistic: boolean;
  /** Viewmodel: camera-space offset. */
  previousModel?: Mat4;
  previousFrame?: number;
  viewOffset?: Vec3;
  viewRotation?: Quat;
}

interface DebrisParticle {
  p: Vec3;
  v: Vec3;
  q: Quat;
  w: Vec3;
  size: number;
  mat: number;
  life: number;
  resting: boolean;
  previousPose?: Float32Array;
  detailThreshold?: number;
  ember?: number;
}

interface ExplosionInstance {
  center: Vec3;
  radiusM: number;
  age: number;
  lifetime: number;
  seed: number;
  intensity: number;
  smoke: number;
  /** Fixed age override (for stills). */
  frozenAge01?: number;
  /** Cold plaster/dust haze: no emission, no blast growth, density scale in `intensity`. */
  dust?: boolean;
}

export interface RendererStats {
  backend: RenderBackendKind;
  backendDescription: string;
  solidVoxels: number;
  allocatedChunks: number;
  quads: number;
  occupancyBytes: number;
  occupancySlots: number;
  lastChunkRebuildMs: number;
  lastChunksRebuilt: number;
  lastOccupancyUpdateMs: number;
  lastOccupancyChunks: number;
  meshQueue: MeshQueueStats | null;
  initialMeshMs: number;
  initialOccupancyMs: number;
  gpuFrameMs: number | null;
  passMs: Record<string, number> | null;
  framesSubmitted: number;
  internalSize: [number, number];
  outputSize: [number, number];
  quality: QualityPreset;
  resolutionScale: number;
  scaleChanges: number;
  targetFrameMs: number;
  dynamicResolution: boolean;
  shadowRedraws: number;
  casterRedraws: number;
  irradiance: { pending: number; lastUpdate: number; updated: number } | null;
  entities: number;
  /** Visible entities that did not fit the MAX_ENTITIES table this frame (farthest first). */
  entitiesOverBudget: number;
  debris: number;
  leafCubes: number;
  visibleRegions: number;
}

const GRAVITY = -9.81;
function halton(index: number, base: number): number {
  let value = 0;
  for (let fraction = 1 / base; index > 0; fraction /= base) {
    value += (index % base) * fraction;
    index = Math.floor(index / base);
  }
  return value;
}
const JITTER = Array.from({ length: 16 }, (_, i) => [halton(i + 1, 2) - 0.5, halton(i + 1, 3) - 0.5]);
/** Detached fragments with fewer solid voxels than this become debris instances, not entities. */
const SMALL_ISLAND_VOXELS = 32;

export class RumbleV4Renderer {
  readonly canvas: HTMLCanvasElement;
  private readonly backend: RenderBackend;
  private world: VoxelWorld | null = null;
  private meshes: WorldMeshCache;
  private readonly canopy = new Canopy();
  private scheduler?: MeshScheduler;
  private occupancy = new VoxelOccupancyGrid(1);
  private readonly entities = new Map<number, EntityRecord>();
  private nextEntityId = 1;
  private nextMeshId = 1;
  private readonly geometry = new Map<VoxelVolume, SharedGeometry>();
  private heap = new Uint8Array(1024 * 1024);
  private heapUsed = 0;
  private heapDirtyStart = Number.POSITIVE_INFINITY;
  private heapDirtyEnd = 0;
  private heapReallocated = true;
  private readonly debris: DebrisParticle[] = [];
  private readonly explosions: ExplosionInstance[] = [];
  private readonly smokeCarves: Array<{ a: Vec3; b: Vec3; radius: number; strength: number }> = [];
  private readonly frame = new Float32Array(FRAME_FLOATS);
  private readonly bins = new EntityBins();
  private readonly entityTable = new ArrayBuffer(MAX_ENTITIES * ENTITY_FLOATS * 4);
  private readonly debrisData = new Float32Array(MAX_DEBRIS * DEBRIS_FLOATS);
  private weather: WeatherState = weatherAt(0.85);
  private camPos: Vec3 = [0, 20, 70];
  private camTarget: Vec3 = [0, 10, 0];
  private fovDeg = 64;
  private prevViewProj: Mat4 | null = null;
  private prevCamPos: Vec3 = [0, 20, 70];
  private frameIndex = 0;
  private timeSec = 0;
  private historyCap: number;
  readonly quality: QualityPreset;
  private readonly settings: QualitySettings;
  private readonly resolution: ResolutionController;
  private sampleIndex = 0;
  private sunRevision = 0;
  private casterRevision = 0;
  private sunInvalid = true;
  private shadowRect: FrameSubmission['shadowRect'] = null;
  private shadowDirection: Vec3 | null = null;
  private readonly casterIds = new Uint32Array(MAX_ENTITIES);
  private casterCount = 0;
  private previousDebrisCount = 0;
  private lastDebrisTime = 0;
  private internalWidth = 0;
  private internalHeight = 0;
  private outputWidth = 0;
  private outputHeight = 0;
  private resetHistoryNext = true;
  private wiresUploaded = false;
  private regionBounds: Float32Array;
  private readonly statsState = {
    lastChunkRebuildMs: 0,
    lastChunksRebuilt: 0,
    lastOccupancyUpdateMs: 0,
    lastOccupancyChunks: 0,
    initialMeshMs: 0,
    initialOccupancyMs: 0,
    visibleRegions: 0,
    entitiesOverBudget: 0,
  };
  private readonly viewmodelIds = new Set<number>();

  private constructor(canvas: HTMLCanvasElement, backend: RenderBackend, options: RumbleV4RendererOptions) {
    this.canvas = canvas;
    this.backend = backend;
    this.meshes = new WorldMeshCache(backend.kind === 'webgl2');
    this.quality = backend.kind === 'webgl2' ? 'mobile-webgl2' : options.quality ?? 'desktop-ultra';
    this.settings = QUALITY_PRESETS[this.quality];
    this.resolution = new ResolutionController(this.settings, options.dynamicResolution ?? options.scale === undefined,
      options.targetFrameMs ?? this.settings.targetMs, canvas.height, options.scale,
      // Automatic fallback starts conservatively and earns resolution from timings.
      backend.kind === 'webgl2' && options.quality !== 'mobile-webgl2');
    backend.timings.onSample = (sample) => {
      this.resolution.observe(sample, this.frameIndex);
      options.onGpuTiming?.(sample);
    };
    this.historyCap = options.historyCap ?? 48;
    assertWarmEmissivePalette(VFX_GLOW_COLORS as Array<{ name: string; rgb: [number, number, number] }>);
    backend.uploadPalette(buildGpuPalette());
    this.regionBounds = new Float32Array(REGION_COUNT * 6);
    for (let r = 0; r < REGION_COUNT; r++) {
      const b = WorldMeshCache.regionBoundsVoxels(r);
      for (let a = 0; a < 3; a++) {
        this.regionBounds[r * 6 + a] = WORLD_ORIGIN[a] + b[a] * VOXEL_SIZE_M;
        this.regionBounds[r * 6 + 3 + a] = WORLD_ORIGIN[a] + b[a + 3] * VOXEL_SIZE_M;
      }
    }
  }

  /** Create a renderer: WebGPU (native WGSL) first, WebGL2 3D-texture DDA fallback otherwise. */
  static async create(canvas: HTMLCanvasElement, options: RumbleV4RendererOptions = {}): Promise<RumbleV4Renderer> {
    let backend: RenderBackend | null = null;
    if (options.quality !== undefined && !Object.hasOwn(QUALITY_PRESETS, options.quality)) throw new Error('Unknown quality preset');
    if (options.quality === 'mobile-webgl2' && options.forceBackend === 'webgpu') throw new Error('mobile-webgl2 requires WebGL2');
    const maps = loadSurfaceMaps();
    if (options.forceBackend !== 'webgl2' && options.quality !== 'mobile-webgl2') {
      try {
        backend = await WebGpuBackend.create(canvas, QUALITY_PRESETS[options.quality ?? 'desktop-ultra']);
      } catch (error) {
        console.warn('[rumble-v4] WebGPU init failed, falling back to WebGL2:', error);
        backend = null;
      }
    }
    if (!backend) {
      if (options.forceBackend === 'webgpu') throw new Error('WebGPU requested but unavailable');
      backend = WebGl2Backend.create(canvas);
    }
    backend.uploadSurfaceMaps(await maps);
    return new RumbleV4Renderer(canvas, backend, options);
  }

  get backendKind(): RenderBackendKind {
    return this.backend.kind;
  }

  resize(width: number, height: number): void {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    this.resizeTargets();
  }

  private resizeTargets(): void {
    const w = Math.max(1, this.canvas.width);
    const h = Math.max(1, this.canvas.height);
    this.resolution.outputResized(w, h, this.frameIndex);
    const width = Math.max(2, Math.round(w * this.resolution.scale * 0.5) * 2);
    const height = Math.max(2, Math.round(h * this.resolution.scale * 0.5) * 2);
    if (w === this.outputWidth && h === this.outputHeight && width === this.internalWidth && height === this.internalHeight) return;
    if (w !== this.outputWidth || h !== this.outputHeight) this.resetHistoryNext = true;
    this.outputWidth = w;
    this.outputHeight = h;
    this.internalWidth = width;
    this.internalHeight = height;
    this.backend.resize(width, height, w, h);
  }

  // ---------------------------------------------------------------- world

  private attachWorld(world: VoxelWorld): void {
    this.scheduler?.dispose();
    this.meshes = new WorldMeshCache(this.backend.kind === 'webgl2');
    this.world = world;
    this.scheduler = new MeshScheduler(world, (updates) => {
      const changed = [...updates.keys()];
      this.meshes.rebuild(world, changed, updates);
      this.canopy.refresh(this.meshes, changed);
      this.backend.uploadWorld(this.meshes, changed);
      this.invalidateSun(changed);
    });
    this.sunInvalid = true;
    this.shadowRect = null;
    this.resetHistoryNext = true;
  }

  setWorld(world: VoxelWorld): void {
    this.attachWorld(world);
    this.occupancy = new VoxelOccupancyGrid(Math.max(1, Math.ceil(world.allocatedChunkCount * 1.06)));
    const t0 = performance.now();
    this.meshes.rebuildAll(world);
    const t1 = performance.now();
    this.occupancy.buildAll(world);
    const t2 = performance.now();
    this.statsState.initialMeshMs = t1 - t0;
    this.statsState.initialOccupancyMs = t2 - t1;
    this.canopy.refresh(this.meshes);
    this.backend.uploadWorld(this.meshes);
    this.backend.uploadOccupancy(this.occupancy, this.occupancy.takeUploads());
    this.resetHistoryNext = true;
  }

  /** Install the complete collision/lighting data and the spawn corridor first.
   * The returned promise resolves after the rest of the geometry is resident.
   * On a new scene, late packets from the prior scene cannot overwrite it. */
  async streamWorld(city: CityStream, onSpawnReady?: () => void): Promise<void> {
    const { world, occupancy, spawn } = city;
    this.attachWorld(world);
    const scheduler = this.scheduler;
    const revision = world.revision;
    const edited = new Set(world.takeDirtyChunks());
    const first = performance.now();
    for (const key of edited) spawn.delete(key);
    this.meshes.rebuild(world, [...spawn.keys(), ...edited], spawn);
    this.statsState.initialMeshMs = performance.now() - first;
    this.occupancy = occupancy;
    this.statsState.initialOccupancyMs = this.occupancy.updateChunks(world, edited).ms;
    this.canopy.refresh(this.meshes);
    this.backend.uploadWorld(this.meshes);
    this.backend.uploadOccupancy(this.occupancy, this.occupancy.takeUploads());
    onSpawnReady?.();

    const remaining = await city.remaining;
    if (this.scheduler !== scheduler) return;
    const start = performance.now();
    for (const key of edited) remaining.delete(key);
    // If edits raced the download, rebuild affected data from the authoritative world.
    this.meshes.rebuild(world, remaining.keys(), revision === world.revision ? remaining : undefined);
    this.statsState.initialMeshMs += performance.now() - start;
    this.canopy.refresh(this.meshes);
    this.backend.uploadWorld(this.meshes);
    this.sunInvalid = true;
    this.shadowRect = null;
    this.resetHistoryNext = true;
  }

  /** Union the projected bounds of edits since the previous frame. A two-texel
   * guard covers the PCF footprint. All casters overlapping this rectangle are
   * redrawn, including unchanged occluders in front of and behind the edit. */
  private invalidateSun(dirty: number[]): void {
    if (this.sunInvalid && !this.shadowRect) return;
    const m = this.frame.subarray(FRAME.sunViewProj, FRAME.sunViewProj + 16);
    const half = SHADOW_MAP_SIZE * 0.5;
    const size = CHUNK_DIM * VOXEL_SIZE_M;
    const span = (row: number) => (Math.abs(m[row]) + Math.abs(m[row + 4]) + Math.abs(m[row + 8])) * (size * 0.5 + 0.13) * half + 2;
    const rx = span(0), ry = span(1);
    let x0 = SHADOW_MAP_SIZE, y0 = SHADOW_MAP_SIZE, x1 = 0, y1 = 0;
    if (this.shadowRect) {
      const [x, y, w, h] = this.shadowRect;
      x0 = x; y0 = y; x1 = x + w; y1 = y + h;
    }
    for (const id of dirty) {
      const [cx, cy, cz] = chunkCoordsOf(id);
      const center: Vec3 = [WORLD_ORIGIN[0] + (cx + 0.5) * size, WORLD_ORIGIN[1] + (cy + 0.5) * size, WORLD_ORIGIN[2] + (cz + 0.5) * size];
      const projected = transformPoint(m, center);
      const x = (projected[0] + 1) * half, y = (projected[1] + 1) * half;
      x0 = Math.max(0, Math.min(x0, Math.floor(x - rx)));
      y0 = Math.max(0, Math.min(y0, Math.floor(y - ry)));
      x1 = Math.min(SHADOW_MAP_SIZE, Math.max(x1, Math.ceil(x + rx)));
      y1 = Math.min(SHADOW_MAP_SIZE, Math.max(y1, Math.ceil(y + ry)));
    }
    if (x1 <= x0 || y1 <= y0) return;
    this.shadowRect = [x0, y0, x1 - x0, y1 - y0];
    this.sunInvalid = true;
  }

  /** Wait for geometry after the final edit, e.g. before capturing a still.
   * Normal gameplay consumes completed work within the render budget instead. */
  async finishMeshing(): Promise<void> { await this.scheduler?.flush(); }

  /** Publish occupancy now and schedule mesh replacement. meshMs covers the
   * main-thread snapshot and queue cost. Worker and upload costs are separate. */
  syncWorld(): { chunks: number; meshMs: number; occupancyMs: number } {
    if (!this.world) return { chunks: 0, meshMs: 0, occupancyMs: 0 };
    const dirty = this.world.takeDirtyChunks();
    if (dirty.length === 0) return { chunks: 0, meshMs: 0, occupancyMs: 0 };
    this.resolution.worldChanged(this.frameIndex);
    const start = performance.now();
    this.scheduler!.enqueue(dirty, this.camPos);
    const meshMs = performance.now() - start;
    const occStats = this.occupancy.updateChunks(this.world, dirty);
    this.backend.uploadOccupancy(this.occupancy, this.occupancy.takeUploads());
    this.statsState.lastChunkRebuildMs = meshMs;
    this.statsState.lastChunksRebuilt = dirty.length;
    this.statsState.lastOccupancyUpdateMs = occStats.ms;
    this.statsState.lastOccupancyChunks = occStats.chunks;
    return { chunks: dirty.length, meshMs, occupancyMs: occStats.ms };
  }

  /**
   * Carve + sync + lift detached islands into oriented entities + spawn debris and a fireball.
   * Returns the carve result with timing.
   */
  blast(
    op: VoxelCarveSphereOp | VoxelCarveBeamOp,
    effects: { fireball?: boolean; debrisEnergy?: number; islandImpulse?: number } = {},
  ): VoxelCarveResultEx & { meshMs: number; occupancyMs: number; islandEntityIds: number[]; islandEntityVoxels: number[] } {
    if (!this.world) throw new Error('setWorld first');
    const result = op.kind === 'sphere' ? carveSphere(this.world, op) : carveBeam(this.world, op);
    const sync = this.syncWorld();
    const center: Vec3 = op.kind === 'sphere' ? op.center : scale(add(op.start, op.end), 0.5);
    const radius = op.radiusM;
    const energy = effects.debrisEnergy ?? 9;
    const distance = Math.hypot(...sub(center, this.camPos));
    const fraction = Math.min(1, 20 / Math.max(1, distance));
    // Keep a small part of the pool available for short-lived hot fragments
    // even when a sequence of structural edits has filled the rubble budget.
    const spawnLimit = Math.min(Math.floor(0.82 * this.settings.debris), this.debris.length + Math.max(24, Math.round(this.settings.debris * 0.25 * fraction * fraction)));
    const random = mulberry32(((op as VoxelCarveSphereOp).seed ?? 7) * 7919 + this.frameIndex);
    for (const sample of result.removedSamples) {
      if (this.debris.length >= spawnLimit) break;
      const dir = normalize(add(sub(sample.position, center), [0, radius * 0.6, 0]));
      const speed = energy * (0.4 + random() * 0.9);
      this.debris.push({
        p: [...sample.position] as Vec3,
        v: add(scale(dir, speed), [(random() - 0.5) * 2, random() * 3, (random() - 0.5) * 2]),
        q: quatFromAxisAngle([random(), random(), random()], random() * 6),
        w: [(random() - 0.5) * 14, (random() - 0.5) * 14, (random() - 0.5) * 14],
        size: VOXEL_SIZE_M * (0.25 + random() ** 1.45 * 0.77),
        mat: sample.material,
        life: 8 + random() * 4,
        resting: false,
      });
    }
    const impulse = effects.islandImpulse ?? 6;
    const islandEntityIds: number[] = [];
    const islandEntityVoxels: number[] = [];
    for (const island of result.detachedIslands) {
      const away = normalize(add(sub(island.position, center), [0, 0.8, 0]));
      if (this.spillSmallIsland(island, away, impulse, random, spawnLimit)) continue;
      let solid = 0;
      for (let n = 0; n < island.voxels.length; n++) if (island.voxels[n] !== 0) solid++;
      islandEntityVoxels.push(solid);
      islandEntityIds.push(this.addIsland(island, {
        ballistic: true,
        velocity: scale(away, impulse / Math.max(1, Math.cbrt(island.massKg / 200))),
        angularVelocity: [(random() - 0.5) * 1.6, (random() - 0.5) * 1.2, (random() - 0.5) * 1.6],
      }));
    }
    if (effects.fireball !== false) this.spawnExplosion(center, radius * 1.6, { seed: (op as VoxelCarveSphereOp).seed ?? 7 });
    return { ...result, meshMs: sync.meshMs, occupancyMs: sync.occupancyMs, islandEntityIds, islandEntityVoxels };
  }

  /**
   * Fragments below SMALL_ISLAND_VOXELS solid voxels (hanging single voxels, lath slivers) become
   * debris instances instead of oriented entities: the entity table (MAX_ENTITIES rows, each
   * traced by every secondary ray) stays reserved for slabs that read as structure.
   */
  private spillSmallIsland(island: DynamicVoxelIslandDesc, away: Vec3, impulse: number, random: () => number, spawnLimit: number): boolean {
    const [dx, dy, dz] = island.dims;
    let solid = 0;
    for (let n = 0; n < island.voxels.length && solid < SMALL_ISLAND_VOXELS; n++) if (island.voxels[n] !== 0) solid++;
    if (solid >= SMALL_ISLAND_VOXELS) return false;
    const vs = island.voxelSizeM;
    for (let z = 0; z < dz; z++)
      for (let y = 0; y < dy; y++)
        for (let x = 0; x < dx; x++) {
          const m = island.voxels[x + dx * (y + dy * z)];
          if (m === 0 || this.debris.length >= spawnLimit) continue;
          const p: Vec3 = [
            island.position[0] + (x + 0.5 - dx / 2) * vs,
            island.position[1] + (y + 0.5 - dy / 2) * vs,
            island.position[2] + (z + 0.5 - dz / 2) * vs,
          ];
          const speed = impulse * (0.5 + random() * 0.6);
          this.debris.push({
            p,
            v: add(scale(away, speed), [(random() - 0.5) * 1.5, random() * 2, (random() - 0.5) * 1.5]),
            q: quatFromAxisAngle([random(), random(), random()], random() * 6),
            w: [(random() - 0.5) * 10, (random() - 0.5) * 10, (random() - 0.5) * 10],
            size: vs * 0.98,
            mat: m & VOXEL_MATERIAL_MASK,
            life: 9 + random() * 4,
            resting: false,
          });
        }
    return true;
  }

  // ---------------------------------------------------------------- entities

  private allocateHeap(bytes: number): number {
    const aligned = (this.heapUsed + 3) & ~3;
    if (aligned + bytes > this.heap.length) {
      // Compact live entities into a (possibly larger) heap.
      let live = 0;
      for (const e of this.geometry.values()) live += (e.heapBytes + 3) & ~3;
      let capacity = this.heap.length;
      while (live + bytes > capacity * 0.75) capacity *= 2;
      const next = new Uint8Array(capacity);
      let cursor = 0;
      for (const e of this.geometry.values()) {
        next.set(this.heap.subarray(e.heapOffset, e.heapOffset + e.heapBytes), cursor);
        e.heapOffset = cursor;
        cursor = (cursor + e.heapBytes + 3) & ~3;
      }
      this.heap = next;
      this.heapUsed = cursor;
      this.heapReallocated = true;
      return this.allocateHeap(bytes);
    }
    this.heapUsed = aligned + bytes;
    return aligned;
  }

  addVoxelEntity(volume: VoxelVolume, options: VoxelEntityOptions = {}): number {
    const id = this.nextEntityId++;
    // Vehicle and articulated part instances often share the same immutable
    // volume. Their transforms differ, but only one mesh and voxel copy is needed.
    let geometry = this.geometry.get(volume);
    if (!geometry) {
      const bytes = volume.data.length;
      const offset = this.allocateHeap(bytes);
      this.heap.set(volume.data, offset);
      this.heapDirtyStart = Math.min(this.heapDirtyStart, offset);
      this.heapDirtyEnd = Math.max(this.heapDirtyEnd, offset + bytes);
      geometry = { meshId: this.nextMeshId++, heapOffset: offset, heapBytes: bytes, references: 0 };
      this.geometry.set(volume, geometry);
      this.backend.setEntityMesh(geometry.meshId, meshVolume(volume));
    }
    geometry.references++;
    let flags = 0;
    if (options.castsShadow !== false && !options.viewmodel) flags |= ENTITY_FLAG_CASTS;
    if (options.viewmodel) flags |= ENTITY_FLAG_VIEWMODEL;
    this.entities.set(id, {
      id,
      volume,
      geometry,
      pivot: options.pivot ?? [volume.sx / 2, 0, volume.sz / 2],
      position: options.position ?? [0, 0, 0],
      rotation: options.rotation ?? [0, 0, 0, 1],
      flags,
      velocity: options.velocity ?? [0, 0, 0],
      angularVelocity: options.angularVelocity ?? [0, 0, 0],
      ballistic: options.ballistic ?? false,
    });
    this.resetHistoryNext = true;
    return id;
  }

  /** Add a detached island (pivot = grid centre, matching DynamicVoxelIslandDesc.position). */
  addIsland(desc: DynamicVoxelIslandDesc, options: VoxelEntityOptions = {}): number {
    const volume = VoxelVolume.fromIslandDesc(desc);
    return this.addVoxelEntity(volume, {
      ...options,
      pivot: [desc.dims[0] / 2, desc.dims[1] / 2, desc.dims[2] / 2],
      position: desc.position,
      rotation: desc.rotation,
    });
  }

  setEntityTransform(id: number, position: Vec3, rotation: Quat): void {
    const e = this.entities.get(id);
    if (!e) return;
    e.position = position;
    e.rotation = rotation;
  }

  /** Ballistic motion for an entity (detached islands, thrown props): velocity m/s, angular rad/s. */
  setEntityMotion(id: number, velocity: Vec3, angularVelocity: Vec3): void {
    const e = this.entities.get(id);
    if (!e) return;
    e.velocity = velocity;
    e.angularVelocity = angularVelocity;
    e.ballistic = true;
  }

  setEntityVisible(id: number, visible: boolean): void {
    const e = this.entities.get(id);
    if (!e) return;
    e.flags = visible ? e.flags & ~ENTITY_FLAG_HIDDEN : e.flags | ENTITY_FLAG_HIDDEN;
  }

  removeEntity(id: number): void {
    const e = this.entities.get(id);
    if (!e) return;
    if (--e.geometry.references === 0) {
      this.backend.deleteEntityMesh(e.geometry.meshId);
      this.geometry.delete(e.volume);
    }
    this.entities.delete(id);
    this.viewmodelIds.delete(id);
  }

  /** First-person viewmodel: camera-space offset (x right, y up, z back) and rotation. */
  setViewmodel(volume: VoxelVolume | null, pivot: Vec3 = [0, 0, 0], cameraOffset: Vec3 = [0.3, -0.28, -0.62],
    cameraRotation: Quat = [0, 0, 0, 1], hands?: HeroVoxelAsset): void {
    for (const id of this.viewmodelIds) this.removeEntity(id);
    if (!volume) return;
    const attach = (shape: VoxelVolume, origin: Vec3) => {
      const id = this.addVoxelEntity(shape, { pivot: origin, viewmodel: true });
      const e = this.entities.get(id)!;
      e.viewOffset = cameraOffset;
      e.viewRotation = cameraRotation;
      this.viewmodelIds.add(id);
    };
    attach(volume, pivot);
    if (hands) attach(hands.volume, hands.pivot);
  }

  // ---------------------------------------------------------------- effects

  spawnExplosion(center: Vec3, radiusM: number, options: { seed?: number; lifetime?: number; intensity?: number; smoke?: number; frozenAge01?: number } = {}): void {
    if (this.explosions.length >= MAX_EXPLOSIONS) this.explosions.shift();
    this.explosions.push({
      center,
      radiusM,
      age: 0,
      lifetime: options.lifetime ?? 4.5,
      seed: options.seed ?? this.explosions.length * 131 + 7,
      intensity: options.intensity ?? 1,
      smoke: options.smoke ?? 1,
      frozenAge01: options.frozenAge01,
    });
    const intensity = options.intensity ?? 1;
    const age = options.frozenAge01 ?? 0;
    if (intensity <= 0.12 || age > 0.55) return;
    const random = mulberry32(Math.imul(options.seed ?? this.explosions.length, 16567));
    const distance = Math.max(1, Math.hypot(...sub(center, this.camPos)));
    const capacity = this.settings.debris - this.debris.length;
    const count = Math.min(capacity, Math.floor(Math.min(145, 13 * radiusM * radiusM) * Math.min(1, 26 / distance)));
    for (let i = 0; i < count; i++) {
      const azimuth = random() * 2 * Math.PI;
      const vertical = random() * 1.82 - 0.84;
      const radial = Math.sqrt(Math.max(0, 1 - vertical * vertical));
      const axis: Vec3 = [radial * Math.cos(azimuth), vertical, radial * Math.sin(azimuth)];
      const velocity = scale(axis, (1.5 + random() * 3.3) * radiusM);
      this.debris.push({
        p: add(center, scale(axis, radiusM * (0.12 + random() * 0.72))),
        v: velocity, w: [0, 0, 0], q: normalizeQuat([axis[2], 0, -axis[0], 1 + axis[1]]),
        size: 0.018 + random() * 0.041, mat: VoxelMat.EmberAmber, ember: 0.42 + random() * 0.58,
        life: 0.58 + random() * 0.91, resting: false, detailThreshold: 0,
      });
    }
  }

  /**
   * Cold dust / plaster haze hanging after a blast: lit only where the sun shadow map is open, so
   * sunbeams through blast holes read as volumetric shafts. Packed as a negative intensity.
   */
  spawnDust(center: Vec3, radiusM: number, options: { seed?: number; density?: number; lifetime?: number; frozen?: boolean } = {}): void {
    if (this.explosions.length >= MAX_EXPLOSIONS) this.explosions.shift();
    this.explosions.push({
      center,
      radiusM,
      age: 0,
      lifetime: options.lifetime ?? 12,
      seed: options.seed ?? this.explosions.length * 17 + 3,
      intensity: options.density ?? 0.12,
      smoke: 0,
      frozenAge01: options.frozen === false ? undefined : 0.5,
      dust: true,
    });
  }

  clearExplosions(): void {
    this.explosions.length = 0;
  }

  /** Carvable smoke hook: a projectile / beam capsule that tunnels through fireball and dust volumes. */
  carveSmoke(a: Vec3, b: Vec3, radius: number, strength = 1): void {
    if (this.smokeCarves.length >= MAX_SMOKE_CARVES) this.smokeCarves.shift();
    this.smokeCarves.push({ a, b, radius, strength });
  }

  clearDebris(): void {
    this.debris.length = 0;
  }

  setOverheadWires(spans: WireSpan[], segments = 18): void {
    const verts: number[] = [];
    for (const span of spans) {
      const pts: Vec3[] = [];
      for (let i = 0; i <= segments; i++) {
        const t = i / segments;
        const p = add(span.a, scale(sub(span.b, span.a), t));
        p[1] -= span.sagM * 4 * t * (1 - t);
        pts.push(p);
      }
      for (let i = 0; i < segments; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const tan = normalize(sub(b, a));
        const quad: Array<[Vec3, number]> = [
          [a, -1],
          [b, -1],
          [b, 1],
          [a, -1],
          [b, 1],
          [a, 1],
        ];
        for (const [p, side] of quad) verts.push(p[0], p[1], p[2], side, tan[0], tan[1], tan[2], 0);
      }
    }
    this.backend.setWires(new Float32Array(verts));
    this.wiresUploaded = verts.length > 0;
  }

  // ---------------------------------------------------------------- camera / weather

  setCamera(position: Vec3, target: Vec3, fovDeg = this.fovDeg): void {
    this.camPos = position;
    this.camTarget = target;
    this.fovDeg = fovDeg;
  }

  setWeatherPhase(phase: number): void {
    this.weather = weatherAt(phase);
  }

  get weatherPhase(): number {
    return this.weather.phase;
  }

  /** Drop temporal history (call on camera cuts). */
  resetTemporal(): void {
    this.resetHistoryNext = true;
  }

  // ---------------------------------------------------------------- simulation of cosmetic motion

  update(dtSec: number): void {
    const dt = Math.min(dtSec, 1 / 20);
    this.timeSec += dt;
    for (const e of this.explosions) e.age += dt;
    for (let i = this.explosions.length - 1; i >= 0; i--) {
      const e = this.explosions[i];
      if (e.frozenAge01 === undefined && e.age > e.lifetime) this.explosions.splice(i, 1);
    }
    for (const e of this.entities.values()) {
      if (!e.ballistic) continue;
      e.velocity = [e.velocity[0], e.velocity[1] + GRAVITY * dt, e.velocity[2]];
      e.position = add(e.position, scale(e.velocity, dt));
      const w = e.angularVelocity;
      const wl = Math.hypot(w[0], w[1], w[2]);
      if (wl > 1e-5) e.rotation = normalizeQuat(quatMultiply(quatFromAxisAngle(w, wl * dt), e.rotation));
      // Cosmetic landing: once the lowest point of the island's inscribed sphere enters solid
      // voxels while falling, the island comes to rest (gameplay physics lives in the sim).
      if (this.world && e.velocity[1] < 0) {
        const half = 0.5 * Math.min(e.volume.sx, e.volume.sy, e.volume.sz) * e.volume.voxelSizeM;
        const [i0, j0, k0] = VoxelWorld.toVoxel(e.position[0], e.position[1] - half, e.position[2]);
        if (this.world.get(i0, j0, k0) !== 0) {
          e.velocity = [0, 0, 0];
          e.angularVelocity = [0, 0, 0];
          e.ballistic = false;
        }
      }
    }
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i];
      d.life -= dt;
      if (d.life <= 0) {
        this.debris.splice(i, 1);
        continue;
      }
      if (d.resting) continue;
      d.v[1] += GRAVITY * dt;
      d.v = scale(d.v, 1 - 0.35 * dt);
      if (d.ember) {
        const direction = normalize(d.v);
        d.q = direction[1] < -0.99999 ? [1, 0, 0, 0] : normalizeQuat([direction[2], 0, -direction[0], 1 + direction[1]]);
      }
      const previous = d.p;
      d.p = add(d.p, scale(d.v, dt));
      const wl = Math.hypot(d.w[0], d.w[1], d.w[2]);
      if (wl > 1e-4) d.q = normalizeQuat(quatMultiply(quatFromAxisAngle(d.w, wl * dt), d.q));
      if (this.world) {
        const [i0, j0, k0] = [
          Math.floor((d.p[0] - WORLD_ORIGIN[0]) / VOXEL_SIZE_M),
          Math.floor((d.p[1] - WORLD_ORIGIN[1]) / VOXEL_SIZE_M),
          Math.floor((d.p[2] - WORLD_ORIGIN[2]) / VOXEL_SIZE_M),
        ];
        if (this.world.get(i0, j0, k0) !== 0) {
          if (d.v[1] < 0 && this.world.get(i0, j0 + 1, k0) === 0) {
            // floor: land on top of the cell
            d.p[1] = WORLD_ORIGIN[1] + (j0 + 1) * VOXEL_SIZE_M + d.size * 0.5;
            d.v = [d.v[0] * 0.4, -d.v[1] * 0.25, d.v[2] * 0.4];
            d.w = scale(d.w, 0.5);
            if (Math.abs(d.v[1]) < 0.6) d.resting = true;
          } else {
            // wall or ceiling: step back out and bounce off horizontally
            d.p = previous;
            d.v = [-d.v[0] * 0.3, Math.min(d.v[1], 0), -d.v[2] * 0.3];
          }
        }
      }
      if (d.p[1] < -1.2 && d.p[2] < -100) d.life = Math.min(d.life, 0.2);
    }
  }

  /** Advance cosmetic simulation to a deterministic still: islands + debris integrate `seconds`. */
  simulate(seconds: number, step = 1 / 60): void {
    for (let t = 0; t < seconds; t += step) this.update(step);
  }

  // ---------------------------------------------------------------- render

  private buildFrame(width: number, height: number): { viewProj: Mat4 } {
    const F = this.frame;
    const aspect = this.outputWidth / this.outputHeight;
    const fovY = (this.fovDeg * Math.PI) / 180;
    const view = lookAt(this.camPos, this.camTarget);
    const proj = perspectiveReversedInfinite(fovY, aspect, 0.05);
    if (this.resetHistoryNext) this.sampleIndex = 0;
    const [dx, dy] = JITTER[this.sampleIndex++ % JITTER.length];
    const jitterX = dx / width, jitterY = dy / height;
    F.set([jitterX, jitterY, F[FRAME.jitter], F[FRAME.jitter + 1]], FRAME.jitter);
    F.set([this.outputWidth, this.outputHeight, 1 / this.outputWidth, 1 / this.outputHeight], FRAME.outputSize);
    proj[8] -= 2 * jitterX;
    proj[9] += 2 * jitterY;
    const viewProj = multiply(new Float32Array(16), proj, view);
    const invViewProj = invert(new Float32Array(16), viewProj);
    const w = this.weather;
    // Anchor to the entire slice. A moving camera must not shift cached texels.
    // Update both the matrix and the contents at the same angular threshold.
    const fwd = normalize(sub(this.camTarget, this.camPos));
    if (!this.shadowDirection || dot(this.shadowDirection, w.sunDir) < Math.cos(Math.PI / 1800)) {
      this.shadowDirection = w.sunDir;
      this.sunInvalid = true;
      this.shadowRect = null;
    }
    if (this.sunInvalid) {
      const center = add(WORLD_ORIGIN, scale([GRID_X, GRID_Y, GRID_Z], VOXEL_SIZE_M * 0.5));
      const sunEye = add(center, scale(this.shadowDirection, 400));
      const sunUp: Vec3 = Math.abs(this.shadowDirection[1]) > 0.95 ? [0, 0, 1] : [0, 1, 0];
      const sunView = lookAt(sunEye, center, sunUp);
      const extent = SHADOW_MAP_HALF_EXTENT_M;
      const sunProj = orthographic(-extent, extent, -extent, extent, 1, 900);
      F.set(multiply(new Float32Array(16), sunProj, sunView), FRAME.sunViewProj);
    }
    const [x, y, sw, sh] = this.shadowRect ?? [0, 0, SHADOW_MAP_SIZE, SHADOW_MAP_SIZE];
    const step = 2 / SHADOW_MAP_SIZE;
    F.set([x * step - 1, y * step - 1, (x + sw) * step - 1, (y + sh) * step - 1], FRAME.sunFootprint);
    F.set(viewProj, FRAME.viewProj);
    F.set(invViewProj, FRAME.invViewProj);
    F.set(this.prevViewProj ?? viewProj, FRAME.prevViewProj);
    F.set([...this.camPos, this.timeSec], FRAME.camPos);
    F.set([...this.prevCamPos, w.phase], FRAME.prevCamPos);
    F.set([...w.sunDir, w.sunIntensity], FRAME.sunDir);
    F.set([...w.sunColor, w.exposure], FRAME.sunColor);
    F.set([...w.skyZenith, w.hazeStrength], FRAME.skyZenith);
    F.set([...w.skyHorizon, w.sunGlow], FRAME.skyHorizon);
    F.set([...w.fogColor, w.fogDensity], FRAME.fogColor);
    F.set(w.scattering, FRAME.scattering);
    const tier = this.quality === 'desktop-ultra' ? 0 : this.quality === 'laptop-high' ? 1 : 2;
    F.set([tier, this.settings.contactRays, this.settings.volumeSteps, this.resolution.scale], FRAME.quality);
    F.set([w.fogHeightFalloff, w.shaftStrength, w.giStrength, w.reflectionStrength], FRAME.fogParams);
    F.set([width, height, 1 / width, 1 / height], FRAME.resolution);
    F.set([w.grade.contrast, w.grade.saturation, w.grade.warmth, w.grade.vignette], FRAME.grade);
    const cap = this.resetHistoryNext ? 1 : this.historyCap;
    F.set([...w.ambientGround, cap], FRAME.ambient);
    F.set([...fwd, Math.tan(fovY / 2)], FRAME.camBasis);
    let n = 0;
    F.fill(0, FRAME.explosions, FRAME.explosions + MAX_EXPLOSIONS * 8);
    for (const e of this.explosions) {
      const age01 = e.frozenAge01 ?? Math.min(1, e.age / e.lifetime);
      const o = FRAME.explosions + n * 8;
      if (e.dust) {
        const fade = Math.min(1, Math.max(0, (1 - age01) * 2));
        const density = e.intensity * fade * fade * (3 - 2 * fade);
        F.set([e.center[0], e.center[1], e.center[2], e.radiusM, age01, e.seed, -Math.max(density, 1e-6), 0], o);
        n++;
        continue;
      }
      // Fireball expands fast then slows (blast-wave-like), plume keeps rising.
      const growth = 1 - Math.pow(1 - Math.min(1, age01 * 2.2), 3);
      const r = e.radiusM * (0.45 + 0.75 * growth + age01 * 0.5);
      const rise = age01 * e.radiusM * 1.1;
      F.set([e.center[0], e.center[1] + rise, e.center[2], r, age01, e.seed, Math.max(e.intensity, 0), e.smoke], o);
      n++;
    }
    const slots = this.world?.road?.slots;
    F[FRAME.tracks] = slots?.length ? WORLD_ORIGIN[0] + (slots[0] + 0.5) * VOXEL_SIZE_M : -1000;
    F[FRAME.tracks + 1] = slots && slots.length > 1 ? WORLD_ORIGIN[0] + (slots[1] + 0.5) * VOXEL_SIZE_M : 1000;
    F[FRAME.tracks + 2] = RAIL_TERMINUS_Z;
    F[FRAME.tracks + 3] = 0.034;
    F.fill(0, FRAME.smokeCarves, FRAME.smokeCarves + MAX_SMOKE_CARVES * 8);
    this.smokeCarves.forEach((c, i) => F.set([...c.a, c.radius, ...c.b, c.strength], FRAME.smokeCarves + i * 8));
    F.set([this.frameIndex, 0, n, 0], FRAME.frameInfo);
    return { viewProj };
  }

  private inView(m: Mat4, min: Vec3, max: Vec3): boolean {
    const x = 0.5 * (min[0] + max[0]), y = 0.5 * (min[1] + max[1]), z = 0.5 * (min[2] + max[2]);
    const rx = 0.5 * (max[0] - min[0]), ry = 0.5 * (max[1] - min[1]), rz = 0.5 * (max[2] - min[2]);
    const w = m[3] * x + m[7] * y + m[11] * z + m[15] + Math.abs(m[3]) * rx + Math.abs(m[7]) * ry + Math.abs(m[11]) * rz;
    if (w <= 0) return false;
    for (let i = 0; i < 2; i++) {
      const projected = m[i] * x + m[i + 4] * y + m[i + 8] * z + m[i + 12];
      const extent = Math.abs(m[i]) * rx + Math.abs(m[i + 4]) * ry + Math.abs(m[i + 8]) * rz;
      if (Math.abs(projected) > w + extent) return false;
    }
    return true;
  }

  private frustumRegions(viewProj: Mat4): number[] {
    // Planes from the combined matrix (reversed-Z: near plane z <= w, far at infinity).
    const m = viewProj;
    const planes = [
      [m[3] + m[0], m[7] + m[4], m[11] + m[8], m[15] + m[12]],
      [m[3] - m[0], m[7] - m[4], m[11] - m[8], m[15] - m[12]],
      [m[3] + m[1], m[7] + m[5], m[11] + m[9], m[15] + m[13]],
      [m[3] - m[1], m[7] - m[5], m[11] - m[9], m[15] - m[13]],
      [m[3] - m[2], m[7] - m[6], m[11] - m[10], m[15] - m[14]],
    ];
    const out: number[] = [];
    const B = this.regionBounds;
    for (let r = 0; r < REGION_COUNT; r++) {
      if (!this.meshes.regionQuads[r]) continue;
      let inside = true;
      for (const p of planes) {
        const x = p[0] >= 0 ? B[r * 6 + 3] : B[r * 6];
        const y = p[1] >= 0 ? B[r * 6 + 4] : B[r * 6 + 1];
        const z = p[2] >= 0 ? B[r * 6 + 5] : B[r * 6 + 2];
        if (p[0] * x + p[1] * y + p[2] * z + p[3] < 0) {
          inside = false;
          break;
        }
      }
      if (inside) out.push(r);
    }
    return out;
  }

  render(): void {
    this.scheduler?.commitFrame();
    this.resizeTargets();
    const { viewProj } = this.buildFrame(this.internalWidth, this.internalHeight);
    // Entities -> table
    this.bins.clear();
    const f32 = new Float32Array(this.entityTable);
    const u32 = new Uint32Array(this.entityTable);
    const draws: FrameSubmission['entityDraws'] = [];
    let row = 0, casters = 0;
    let castersChanged = this.sunInvalid;
    const camView = lookAt(this.camPos, this.camTarget);
    const camWorld = invert(new Float32Array(16), camView);
    // Table rows are a fixed budget: the viewmodel first, then the nearest entities. Anything past
    // MAX_ENTITIES is reported in stats().entitiesOverBudget rather than dropped silently.
    const candidates: EntityRecord[] = [];
    for (const e of this.entities.values()) if (!(e.flags & ENTITY_FLAG_HIDDEN)) candidates.push(e);
    if (candidates.length > MAX_ENTITIES) {
      const key = (e: EntityRecord) => (e.viewOffset ? -1 : (e.position[0] - this.camPos[0]) ** 2 + (e.position[1] - this.camPos[1]) ** 2 + (e.position[2] - this.camPos[2]) ** 2);
      candidates.sort((a, b) => key(a) - key(b));
    }
    this.statsState.entitiesOverBudget = Math.max(0, candidates.length - MAX_ENTITIES);
    for (const e of candidates) {
      if (row >= MAX_ENTITIES) break;
      let model: Mat4;
      if (e.viewOffset) {
        const local = fromRotationTranslationScale(e.viewRotation ?? [0, 0, 0, 1], e.viewOffset, e.volume.voxelSizeM);
        model = multiply(new Float32Array(16), camWorld, multiply(new Float32Array(16), local, translation(scale(e.pivot, -1))));
      } else {
        model = multiply(
          new Float32Array(16),
          fromRotationTranslationScale(e.rotation, e.position, e.volume.voxelSizeM),
          translation(scale(e.pivot, -1)),
        );
      }
      const inv = invert(new Float32Array(16), model);
      const base = row * ENTITY_FLOATS;
      f32.set(inv, base);
      f32.set(model, base + 16);
      f32.set(e.previousModel && e.previousFrame === this.frameIndex - 1 ? e.previousModel : model, base + 44);
      if (e.flags & ENTITY_FLAG_CASTS) {
        if (this.casterIds[casters] !== e.id || !e.previousModel || e.previousFrame !== this.frameIndex - 1) castersChanged = true;
        if (!castersChanged) for (let i = 0; i < 16; i++) if (model[i] !== e.previousModel![i]) { castersChanged = true; break; }
        this.casterIds[casters++] = e.id;
      }
      e.previousModel = model;
      e.previousFrame = this.frameIndex;
      u32[base + 32] = e.volume.sx;
      u32[base + 33] = e.volume.sy;
      u32[base + 34] = e.volume.sz;
      u32[base + 35] = e.geometry.heapOffset;
      let min: Vec3 = [Infinity, Infinity, Infinity];
      let max: Vec3 = [-Infinity, -Infinity, -Infinity];
      for (let c = 0; c < 8; c++) {
        const p = transformPoint(model, [c & 1 ? e.volume.sx : 0, c & 2 ? e.volume.sy : 0, c & 4 ? e.volume.sz : 0]);
        min = [Math.min(min[0], p[0]), Math.min(min[1], p[1]), Math.min(min[2], p[2])];
        max = [Math.max(max[0], p[0]), Math.max(max[1], p[1]), Math.max(max[2], p[2])];
      }
      f32.set([...min, e.flags], base + 36);
      f32.set([...max, e.volume.voxelSizeM], base + 40);
      if ((e.flags & ENTITY_FLAG_CASTS) !== 0) this.bins.insert(row, min, max);
      draws.push({ meshId: e.geometry.meshId, tableIndex: row, castsShadowMap: (e.flags & ENTITY_FLAG_CASTS) !== 0, visible: this.inView(viewProj, min, max) });
      row++;
    }
    this.frame[FRAME.frameInfo + 1] = row;
    this.frame.set(this.bins.minimum, FRAME.entityMin);
    this.frame.set(this.bins.maximum, FRAME.entityMax);
    if (this.heapDirtyEnd > 0 || this.heapReallocated) {
      this.backend.uploadEntityHeap(this.heap, this.heapDirtyStart === Infinity ? 0 : this.heapDirtyStart, this.heapDirtyEnd, this.heapReallocated);
      this.heapDirtyStart = Number.POSITIVE_INFINITY;
      this.heapDirtyEnd = 0;
      this.heapReallocated = false;
    }
    // Debris
    const D = this.debrisData;
    const count = Math.min(this.debris.length, this.settings.debris);
    for (let i = 0; i < count; i++) {
      const d = this.debris[i];
      const o = i * DEBRIS_FLOATS;
      D[o] = d.p[0]; D[o + 1] = d.p[1]; D[o + 2] = d.p[2]; D[o + 3] = d.size;
      D[o + 4] = d.q[0]; D[o + 5] = d.q[1]; D[o + 6] = d.q[2]; D[o + 7] = d.q[3];
      d.detailThreshold ??= (d.life * 13.7) % 1;
      D[o + 8] = d.mat; D[o + 9] = d.detailThreshold;
      D[o + 10] = d.ember ? d.ember * Math.min(1, d.life * 2.5) : 0;
      D[o + 11] = d.ember ? Math.min(5, Math.max(1, Math.hypot(...d.v) * 0.2)) : 0;
      if (d.previousPose) D.set(d.previousPose, o + 12);
      else { D.copyWithin(o + 12, o, o + 8); d.previousPose = new Float32Array(8); }
      d.previousPose.set(D.subarray(o, o + 8));
    }
    const visible = this.frustumRegions(viewProj);
    this.statsState.visibleRegions = visible.length;
    const shadowRegions = this.sunInvalid ? this.frustumRegions(this.frame.subarray(FRAME.sunViewProj, FRAME.sunViewProj + 16)) : [];
    castersChanged ||= this.casterCount !== casters;
    if (this.backend.kind === 'webgpu') {
      castersChanged ||= count !== this.previousDebrisCount || (count > 0 && this.lastDebrisTime !== this.timeSec);
      this.previousDebrisCount = count;
      this.lastDebrisTime = this.timeSec;
    }
    this.casterCount = casters;
    if (this.sunInvalid) this.sunRevision++;
    if (castersChanged) this.casterRevision++;
    this.backend.render({
      frame: this.frame,
      frameIndex: this.frameIndex,
      entityTable: this.entityTable,
      entityCount: row,
      entityBins: this.bins.masks,
      entityDraws: draws,
      visibleRegions: visible,
      shadowRegions,
      redrawSun: this.sunInvalid,
      shadowRect: this.shadowRect,
      redrawCasters: castersChanged,
      debris: D,
      debrisCount: count,
      drawWires: this.wiresUploaded,
      drawDistrict: !!this.world?.road,
      canopy: this.canopy.select(this.camPos, this.camTarget, this.fovDeg, this.outputWidth / this.outputHeight, this.settings.leaves),
      leafCubes: this.canopy.count,
    });
    this.sunInvalid = false;
    this.shadowRect = null;
    this.prevViewProj = viewProj;
    this.prevCamPos = [...this.camPos] as Vec3;
    this.frameIndex++;
    this.resetHistoryNext = false;
  }

  /** Diagnostic only. Fences between passes prevent concurrent Metal stages
   * from charging the same interval to multiple passes. Never run in the game loop. */
  async profileFrame(): Promise<void> {
    await this.finish();
    this.backend.timings.isolate = true;
    try {
      this.render();
      await this.finish();
    } finally {
      this.backend.timings.isolate = false;
    }
  }

  finish(): Promise<void> {
    return this.backend.finish();
  }

  stats(): RendererStats {
    return {
      backend: this.backend.kind,
      backendDescription: this.backend.description,
      solidVoxels: this.world?.solidVoxelCount ?? 0,
      allocatedChunks: this.world?.allocatedChunkCount ?? 0,
      quads: this.meshes.totalQuads,
      occupancyBytes: this.occupancy.usedSlots * 194 * 4 + this.occupancy.table.byteLength + this.occupancy.chunkAlbedo.byteLength + this.occupancy.skyline.byteLength,
      occupancySlots: this.occupancy.usedSlots,
      lastChunkRebuildMs: this.statsState.lastChunkRebuildMs,
      lastChunksRebuilt: this.statsState.lastChunksRebuilt,
      lastOccupancyUpdateMs: this.statsState.lastOccupancyUpdateMs,
      lastOccupancyChunks: this.statsState.lastOccupancyChunks,
      meshQueue: this.scheduler?.statistics() ?? null,
      initialMeshMs: this.statsState.initialMeshMs,
      initialOccupancyMs: this.statsState.initialOccupancyMs,
      gpuFrameMs: this.backend.timings.latest?.elapsedMs ?? null,
      passMs: this.backend.timings.profile?.passMs ?? this.backend.timings.latest?.passMs ?? null,
      framesSubmitted: this.frameIndex,
      internalSize: [this.internalWidth, this.internalHeight],
      outputSize: [this.outputWidth, this.outputHeight],
      quality: this.quality,
      resolutionScale: this.resolution.scale,
      scaleChanges: this.resolution.changes,
      targetFrameMs: this.resolution.targetMs,
      dynamicResolution: this.resolution.enabled,
      shadowRedraws: this.sunRevision,
      casterRedraws: this.casterRevision,
      irradiance: this.backend.irradiance ? {
        pending: this.backend.irradiance.pending, lastUpdate: this.backend.irradiance.lastUpdate, updated: this.backend.irradiance.updated,
      } : null,
      entities: this.entities.size,
      entitiesOverBudget: this.statsState.entitiesOverBudget,
      debris: this.debris.length,
      leafCubes: this.canopy.count,
      visibleRegions: this.statsState.visibleRegions,
    };
  }

  dispose(): void {
    this.scheduler?.dispose();
    this.scheduler = undefined;
    this.backend.dispose();
  }

  /** Material lookup passthrough for tools. */
  static materialName(mat: number): string {
    return materialSpec(mat).name;
  }
}

function normalizeQuat(q: Quat): Quat {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

export { quatRotate };
