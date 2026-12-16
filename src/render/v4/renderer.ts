/**
 * RumbleV4Renderer: WebGPU-first real-time voxel ray tracing renderer for the ~20 cm micro-voxel
 * world, with automatic WebGL2 fallback.
 *
 * Owns the GPU-facing mirrors of the voxel world (greedy-meshed region batches + occupancy
 * brickmap), oriented voxel entities (hero vehicles, ragdoll parts, viewmodels, detached islands),
 * fine architectural volumes (static entities, see `architectural_geometry.ts`), cosmetic debris,
 * blackbody explosion volumes, overhead wires and the seamless weather cycle.
 */
import { VoxelMat, VOXEL_SIZE_M, type DynamicVoxelIslandDesc, type Quat, type Vec3, type VoxelCarveBeamOp, type VoxelCarveSphereOp } from '../../shared/v4_protocol';
import { buildRenderPalette } from './palette';
import { VOXEL_MATERIAL_MASK, assertWarmEmissivePalette, materialSpec } from '../../voxel/materials';
import {
  carveArchitecturalDetails,
  detailBounds,
  localBoxBounds,
  placementMatrix,
  quarterTurnRotation,
  settleArchitecturalDetails,
  type ArchitecturalDetail,
} from '../../voxel/architectural_detail';
import type { CityStream } from '../../voxel/city_stream';
import { MeshScheduler, type MeshQueueStats } from '../../voxel/mesh_scheduler';
import { REGION_COUNT, WORDS_PER_QUAD, WorldMeshCache, meshVolume } from '../../voxel/mesher';
import { VoxelOccupancyGrid } from '../../voxel/occupancy';
import { VoxelVolume } from '../../voxel/sculpt';
import { CHUNK_DIM, GRID_X, GRID_Y, GRID_Z, WORLD_ORIGIN, VoxelWorld, chunkCoordsOf } from '../../voxel/world';
import { carveBeam, carveSphere, type RemovedVoxelSample, type VoxelCarveResultEx } from '../../voxel/carve';
import { mulberry32 } from '../../voxel/noise';
import type { WireSpan } from '../../voxel/city_layout';
import { RAIL_TERMINUS_Z } from '../../voxel/city_ground';
import { DEBRIS_FLOATS, ENTITY_FLOATS, type FrameSubmission, type MeshDraw, type RenderBackend, type RenderBackendKind } from './backend';
import { SPARSE_BRICK_WORDS, brickGridOf, decodeSparseVolume, encodeSparseVolume, gatherBrick, type SparseVolume } from './sparse_bricks';
import { findVolumeChange, frontFaceRanges, meshBrick, meshVolumeBrick, partitionIntoBricks, reachesBrick, sortQuadsByFace, type CellBox } from './architectural_geometry';
import {
  ENTITY_FLAG_ARCHITECTURAL,
  ENTITY_FLAG_CASTS,
  ENTITY_FLAG_HIDDEN,
  ENTITY_FLAG_VIEWMODEL,
  FRAME,
  FRAME_FLOATS,
  MAX_DEBRIS,
  MAX_ENTITIES,
  MAX_EXPLOSIONS,
  MAX_DUST,
  MAX_PORTALS,
  MAX_SMOKE_CARVES,
  PORTAL_VECTORS,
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
import type { FragmentPose } from '../../voxel/structural_damage';
import type { GpuTiming } from './gpu_timing';
import { loadSurfaceMaps } from './surface_maps';
import { WebGpuBackend } from './webgpu_backend';
import { WebGl2Backend } from './webgl2_backend';
import { MeshRegistry, type MeshInstance, type TriangleMeshData } from './mesh_registry';
import type { MeshTextureSource } from './mesh_webgpu';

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

/**
 * One portal end as the composite pass draws it. With `partner` set and `open` at 1, the opening
 * is see-through: a camera ray crossing it continues from the partner, turned half a turn about
 * its up axis, through the live world. Otherwise it shows a swirling amber film.
 */
export interface PortalView {
  center: Vec3;
  normal: Vec3;
  /** In-plane axes: `right` across the opening, `up` along its tall axis. */
  right: Vec3;
  up: Vec3;
  halfWidth: number;
  halfHeight: number;
  /** 0 is the entry end (amber gold), 1 the exit end (burnt copper). */
  end: 0 | 1;
  /** Opening progress, 0 closed to 1 fully open. */
  open: number;
  /** Index of the linked end in the same list, or -1 when unlinked. */
  partner: number;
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

type BrickEdits = { bricks: Set<number>; removed: number };

interface MeshBatch {
  meshId: number;
  sharedMesh?: { references: number };
  jobId?: number;
  revision?: number;
  quads: number;
  /** The cells covered, for a brick of a fine architectural volume. */
  cells?: CellBox;
  /** First quad of each face direction, then the quad count (see `sortQuadsByFace`). */
  faces?: Uint32Array;
}

type EntityDraw = FrameSubmission['entityDraws'][number];

interface SharedGeometry {
  /** Raster meshes drawn with the entity's row: one for a prop, one per brick for architecture. */
  batches: MeshBatch[];
  /** Word offset and length of the volume's sparse brick record (see sparse_bricks.ts). */
  heapOffset: number;
  heapWords: number;
  /** Free payload slots inside the record, as word offsets from its start. */
  spareSlots: number[];
  /** Dense copy of the cells on the GPU, kept once a fine volume has been edited. */
  mirror?: Uint8Array;
  references: number;
  /** Solid cells, tracked for fine architectural volumes only. */
  solidVoxels?: number;
}

interface ArchitecturalPlacement {
  detail: ArchitecturalDetail;
  /** Entity table row, computed once because the volume never moves. */
  row: Float32Array;
  min: Vec3;
  max: Vec3;
  draws: Array<{ batch: MeshBatch; min: Vec3; max: Vec3; draw: EntityDraw }>;
  /** Within `cullDistanceM` of the camera, so it holds a table row and casts into the static sun map. */
  active: boolean;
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
  architecture?: ArchitecturalPlacement;
  /** Reused G-buffer draw records of a moving entity, one per batch. */
  draws?: EntityDraw[];
  /** World boxes of a bricked entity's batches (low xyz, high xyz each) and the model they were made for. */
  brickBounds?: Float32Array;
  brickModel?: Mat4;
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
  /** Share of gravity cancelled by hot rising air. */
  lift?: number;
  drag?: number;
  sparkLife?: number;
  hero?: boolean;
  hotShell?: boolean;
  shrink?: { delay: number; grow: number; hold: number; duration: number };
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
  ringTint?: 'ally' | 'enemy';
}

export interface BlastProfile {
  puffs: readonly [number, number, number];
  sparks: number;
  chunks: number;
  intensity: number;
  trauma: number;
  chargeSparks?: number;
  shards?: number;
}

const standardBlast: BlastProfile = { puffs: [12, 10, 6], sparks: 60, chunks: 6, intensity: 1, trauma: 0.55 };
export const blastProfiles: Record<string, BlastProfile> = {
  rocket_launcher: standardBlast,
  frag_mortar: { puffs: [14, 11, 7], sparks: 80, chunks: 8, intensity: 1.2, trauma: 0.65 },
  c4: { puffs: [10, 8, 5], sparks: 50, chargeSparks: 20, chunks: 10, intensity: 1.3, trauma: 0.7 },
  canister: { puffs: [14, 11, 7], sparks: 90, chunks: 4, shards: 6, intensity: 1.4, trauma: 0.7 },
  cybercab: { puffs: [16, 12, 8], sparks: 120, chunks: 12, intensity: 1.6, trauma: 0.8 },
  crane: { puffs: [10, 10, 10], sparks: 0, chunks: 0, intensity: 0, trauma: 0.45 },
};

function smoothStep(start: number, end: number, value: number): number {
  const x = Math.min(1, Math.max(0, (value - start) / (end - start)));
  return x * x * (3 - 2 * x);
}

function puffScale(particle: DebrisParticle): number {
  if (!particle.shrink) return 1;
  const { grow, hold, duration } = particle.shrink;
  const age = hold + duration - particle.life;
  if (age <= 0) return 0;
  if (age < grow) return 1 - (1 - age / grow) ** 3;
  return 1 - (Math.max(0, age - hold) / duration) ** 3;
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
  /** Attached fine architectural volumes, with their solid cells and raster quads. */
  fineVolumes: number;
  fineVoxels: number;
  fineQuads: number;
  /** Main-thread time spent priming, meshing and copying the fine volumes of this world. */
  initialArchitectureMs: number;
  /** Distinct fine volumes on the GPU and the sparse heap bytes they hold. Instances of one template share both. */
  fineTemplates: number;
  fineHeapBytes: number;
  /** The same volumes as dense grids, one byte a cell: what the heap would hold without sparse bricks. */
  fineDenseBytes: number;
  /** Entity heap words in use and allocated (uploaded whole to the GPU), in bytes. */
  entityHeapBytes: number;
  entityHeapCapacityBytes: number;
  /** Fine volumes beyond their cull distance this frame: no row, no bin, no draw. */
  fineCulled: number;
  /** Raster quads submitted this frame, and those skipped because every face in the range looks away. */
  entityQuadsDrawn: number;
  entityQuadsSkipped: number;
  /** Table rows in use, including one per fine architectural volume. */
  entities: number;
  /** Visible entities that did not fit the MAX_ENTITIES table this frame (farthest first). */
  entitiesOverBudget: number;
  debris: number;
  leafCubes: number;
  visibleRegions: number;
}

const GRAVITY = -9.81;
/** WebGPU entity volumes at least this many cells are meshed in bricks (static city scenery, not vehicles). */
const BRICKED_PROP_CELLS = 1 << 21;
/** How far outside the view a fine interior or prop still joins the ray bins, metres. */
const TRACE_MARGIN_M = 6;
const grow = (point: Vec3, by: number): Vec3 => [point[0] + by, point[1] + by, point[2] + by];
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
/** The entity heap grows in 1 MiB steps. */
const HEAP_GRANULE_WORDS = 1 << 18;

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
  /** Sparse brick records of every entity volume, in words. */
  private heap = new Uint32Array(HEAP_GRANULE_WORDS);
  private heapUsed = 0;
  /** Word ranges of the heap still to upload. */
  private readonly heapDirty: Array<[number, number]> = [];
  private heapReallocated = true;
  /** Entity id of each attached fine architectural volume. */
  private readonly architecture = new Map<ArchitecturalDetail, number>();
  private readonly debris: DebrisParticle[] = [];
  private readonly explosions: ExplosionInstance[] = [];
  private readonly afterglows: ExplosionInstance[] = [];
  private readonly dust: ExplosionInstance[] = [];
  private readonly smokeCarves: Array<{ a: Vec3; b: Vec3; radius: number; strength: number }> = [];
  private readonly frame = new Float32Array(FRAME_FLOATS);
  private portals: PortalView[] = [];
  private readonly bins = new EntityBins();
  private readonly entityTable = new ArrayBuffer(MAX_ENTITIES * ENTITY_FLOATS * 4);
  private readonly debrisData = new Float32Array(MAX_DEBRIS * DEBRIS_FLOATS);
  private weather: WeatherState = weatherAt(0.85);
  private camPos: Vec3 = [0, 20, 70];
  private camUp: Vec3 = [0, 1, 0];
  private camTarget: Vec3 = [0, 10, 0];
  private fovDeg = 64;
  private prevViewProj: Mat4 | null = null;
  private prevCamPos: Vec3 = [0, 20, 70];
  private frameIndex = 0;
  private timeSec = 0;
  private historyCap: number;
  quality: QualityPreset;
  private settings: QualitySettings;
  private resolution: ResolutionController;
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
  private readonly triangleMeshes = new MeshRegistry();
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
    initialArchitectureMs: 0,
    fineCulled: 0,
    entityQuadsDrawn: 0,
    entityQuadsSkipped: 0,
  };
  private readonly viewmodelIds = new Set<number>();
  /** Viewmodel entity ids in the order their parts were given to setViewmodelParts. */
  private viewmodelParts: number[] = [];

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
    backend.uploadPalette(buildRenderPalette());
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

  setQuality(preset: 'desktop-ultra' | 'laptop-high'): void {
    if (this.quality === preset || !(this.backend instanceof WebGpuBackend)) return;
    this.quality = preset;
    this.settings = QUALITY_PRESETS[preset];
    this.resolution = new ResolutionController(this.settings, this.resolution.enabled, this.settings.targetMs, this.canvas.height);
    this.backend.setQuality(this.settings);
    this.internalWidth = 0;
    this.resetHistoryNext = true;
    this.resizeTargets();
  }

  setResolutionFloor(scale: number): void {
    this.resolution.setFloor(scale);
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
    this.clearArchitecture();
    this.statsState.initialArchitectureMs = 0;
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
    this.loadArchitecture();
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
    this.loadArchitecture();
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
    // Volumes that arrived with the later packet, or changed while it downloaded.
    this.loadArchitecture();
    this.sunInvalid = true;
    this.shadowRect = null;
    this.resetHistoryNext = true;
  }

  /** Union the projected bounds of edits since the previous frame. A two-texel
   * guard covers the PCF footprint. All casters overlapping this rectangle are
   * redrawn, including unchanged occluders in front of and behind the edit. */
  private invalidateSun(dirty: number[]): void {
    const size = CHUNK_DIM * VOXEL_SIZE_M;
    for (const id of dirty) {
      const [cx, cy, cz] = chunkCoordsOf(id);
      const min: Vec3 = [WORLD_ORIGIN[0] + cx * size, WORLD_ORIGIN[1] + cy * size, WORLD_ORIGIN[2] + cz * size];
      this.invalidateSunBox(min, [min[0] + size, min[1] + size, min[2] + size]);
    }
  }

  private invalidateSunBox(min: Vec3, max: Vec3): void {
    if (this.sunInvalid && !this.shadowRect) return;
    const m = this.frame.subarray(FRAME.sunViewProj, FRAME.sunViewProj + 16);
    const half = SHADOW_MAP_SIZE * 0.5;
    const x = (max[0] - min[0]) * 0.5 + 0.13, y = (max[1] - min[1]) * 0.5 + 0.13, z = (max[2] - min[2]) * 0.5 + 0.13;
    const span = (row: number) => (Math.abs(m[row]) * x + Math.abs(m[row + 4]) * y + Math.abs(m[row + 8]) * z) * half + 2;
    const rx = span(0), ry = span(1);
    let x0 = SHADOW_MAP_SIZE, y0 = SHADOW_MAP_SIZE, x1 = 0, y1 = 0;
    if (this.shadowRect) {
      const [left, bottom, width, height] = this.shadowRect;
      x0 = left; y0 = bottom; x1 = left + width; y1 = bottom + height;
    }
    const projected = transformPoint(m, [(min[0] + max[0]) * 0.5, (min[1] + max[1]) * 0.5, (min[2] + max[2]) * 0.5]);
    const u = (projected[0] + 1) * half, v = (projected[1] + 1) * half;
    x0 = Math.max(0, Math.min(x0, Math.floor(u - rx)));
    y0 = Math.max(0, Math.min(y0, Math.floor(v - ry)));
    x1 = Math.min(SHADOW_MAP_SIZE, Math.max(x1, Math.ceil(u + rx)));
    y1 = Math.min(SHADOW_MAP_SIZE, Math.max(y1, Math.ceil(v + ry)));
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
    // Edits that bypass the carve ops can still cut fine pieces loose.
    const loose = settleArchitecturalDetails(this.world);
    if (loose.changed.length) this.syncArchitecturalDetails(loose.changed);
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
  ): VoxelCarveResultEx & {
    meshMs: number; occupancyMs: number; islandEntityIds: number[]; islandEntityVoxels: number[];
    /** Fine cells removed (not part of `voxelsRemoved`). Their carve time is in `ms` and their
     * main-thread re-mesh and copy time in `meshMs`. */
    fineRemoved: number; fineCarveMs: number; fineMeshMs: number;
  } {
    if (!this.world) throw new Error('setWorld first');
    const result = op.kind === 'sphere' ? carveSphere(this.world, op) : carveBeam(this.world, op);
    // After the 20 cm carve, so fine pieces that lost their support go with this op.
    const fineStart = performance.now();
    const fine = carveArchitecturalDetails(this.world, op);
    const fineCarveMs = performance.now() - fineStart;
    const sync = this.syncWorld();
    const fineMeshStart = performance.now();
    if (fine.changed.length) this.syncArchitecturalDetails(fine.changed);
    const fineMeshMs = performance.now() - fineMeshStart;
    const center: Vec3 = op.kind === 'sphere' ? op.center : scale(add(op.start, op.end), 0.5);
    const radius = op.radiusM;
    const energy = effects.debrisEnergy ?? 9;
    // Keep a small part of the pool available for short-lived hot fragments
    // even when a sequence of structural edits has filled the rubble budget.
    const spawnLimit = Math.min(Math.floor(0.82 * this.settings.debris), this.debris.length + Math.max(24, Math.round(this.settings.debris * 0.25)));
    const random = mulberry32(((op as VoxelCarveSphereOp).seed ?? 7) * 7919 + this.frameIndex);
    const spawn = (sample: RemovedVoxelSample, cellM: number) => {
      if (this.debris.length >= spawnLimit) return;
      const dir = normalize(add(sub(sample.position, center), [0, radius * 0.6, 0]));
      const speed = energy * (0.4 + random() * 0.9);
      this.debris.push({
        p: [...sample.position] as Vec3,
        v: add(scale(dir, speed), [(random() - 0.5) * 2, random() * 3, (random() - 0.5) * 2]),
        q: quatFromAxisAngle([random(), random(), random()], random() * 6),
        w: [(random() - 0.5) * 14, (random() - 0.5) * 14, (random() - 0.5) * 14],
        size: cellM * (0.25 + random() ** 1.45 * 0.77),
        mat: sample.material,
        life: 8 + random() * 4,
        resting: false,
      });
    };
    const fineCellAt = (p: Vec3) => fine.changed.find(({ origin, volume }) =>
      [volume.sx, volume.sy, volume.sz].every((cells, axis) => p[axis] >= origin[axis] && p[axis] < origin[axis] + cells * volume.voxelSizeM))
      ?.volume.voxelSizeM ?? VOXEL_SIZE_M;
    // Alternate, so both scales get a share of the particle budget.
    for (let i = 0; i < result.removedSamples.length || i < fine.samples.length; i++) {
      if (i < result.removedSamples.length) spawn(result.removedSamples[i], VOXEL_SIZE_M);
      if (i < fine.samples.length) spawn(fine.samples[i], fineCellAt(fine.samples[i].position));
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
    return {
      ...result,
      ms: result.ms + fineCarveMs,
      removedSamples: fine.samples.length ? [...result.removedSamples, ...fine.samples] : result.removedSamples,
      meshMs: sync.meshMs + fineMeshMs, occupancyMs: sync.occupancyMs, islandEntityIds, islandEntityVoxels,
      fineRemoved: fine.removed, fineCarveMs, fineMeshMs,
    };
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

  private allocateHeap(words: number): number {
    if (this.heapUsed + words > this.heap.length) this.compactHeap(words);
    const offset = this.heapUsed;
    this.heapUsed = offset + words;
    return offset;
  }

  /** Move the live records into a new heap with room for `extra` more words. The headroom is small:
   * the GPU buffer is as large as this copy. Records hold relative offsets, so each moves as one copy. */
  private compactHeap(extra: number): void {
    let needed = extra;
    for (const e of this.geometry.values()) needed += e.heapWords;
    const next = new Uint32Array(Math.ceil((needed + Math.max(HEAP_GRANULE_WORDS, needed / 8)) / HEAP_GRANULE_WORDS) * HEAP_GRANULE_WORDS);
    let cursor = 0;
    for (const e of this.geometry.values()) {
      next.set(this.heap.subarray(e.heapOffset, e.heapOffset + e.heapWords), cursor);
      e.heapOffset = cursor;
      cursor += e.heapWords;
    }
    this.heap = next;
    this.heapUsed = cursor;
    this.heapReallocated = true;
  }

  private markHeapDirty(start: number, end: number): void {
    const near = this.heapDirty.find((range) => start <= range[1] + 1024 && end >= range[0] - 1024);
    if (near) {
      near[0] = Math.min(near[0], start);
      near[1] = Math.max(near[1], end);
    } else this.heapDirty.push([start, end]);
  }

  private createGeometry(volume: VoxelVolume, batches: MeshBatch[], encoded: SparseVolume = encodeSparseVolume(volume)): SharedGeometry {
    const geometry: SharedGeometry = { batches, heapOffset: 0, heapWords: 0, spareSlots: [], references: 0 };
    this.storeRecord(geometry, encoded);
    this.geometry.set(volume, geometry);
    return geometry;
  }

  /** Put a freshly encoded record for `geometry` at the end of the heap. */
  private storeRecord(geometry: SharedGeometry, encoded: SparseVolume): void {
    const offset = this.allocateHeap(encoded.words.length);
    this.heap.set(encoded.words, offset);
    this.markHeapDirty(offset, offset + encoded.words.length);
    geometry.heapOffset = offset;
    geometry.heapWords = encoded.words.length;
    geometry.spareSlots = encoded.spare;
  }

  /**
   * Rewrite the bricks of a record that `box` reaches from the volume's cells. A brick that empties
   * returns its slot; one that fills takes a spare slot, and with none left the record is encoded
   * again at the end of the heap with spare slots for later edits.
   */
  private writeBricks(volume: VoxelVolume, geometry: SharedGeometry, box: CellBox): void {
    const [bx, by] = brickGridOf(volume);
    const scratch = new Uint8Array(SPARSE_BRICK_WORDS * 4);
    const bytes = new Uint8Array(this.heap.buffer);
    const base = geometry.heapOffset;
    for (let z = box.min[2] >> 2; z <= (box.max[2] - 1) >> 2; z++)
      for (let y = box.min[1] >> 2; y <= (box.max[1] - 1) >> 2; y++)
        for (let x = box.min[0] >> 2; x <= (box.max[0] - 1) >> 2; x++) {
          const solid = gatherBrick(volume, x, y, z, scratch);
          const table = base + x + bx * (y + by * z);
          let entry = this.heap[table];
          if (entry === 0) {
            if (!solid) continue;
            const slot = geometry.spareSlots.pop();
            if (slot === undefined) {
              const encoded = encodeSparseVolume(volume);
              this.storeRecord(geometry, encodeSparseVolume(volume, Math.max(8, encoded.occupied >> 3)));
              return;
            }
            entry = slot;
            this.heap[table] = entry;
            this.markHeapDirty(table, table + 1);
          }
          bytes.set(scratch, (base + entry) * 4);
          this.markHeapDirty(base + entry, base + entry + SPARSE_BRICK_WORDS);
          if (!solid) {
            // The payload is now zero, as a spare slot must be.
            this.heap[table] = 0;
            this.markHeapDirty(table, table + 1);
            geometry.spareSlots.push(entry);
          }
        }
  }

  /** Upload a batch with its quads grouped by face direction, so a draw can skip directions facing away. */
  private releaseBatch(batch: MeshBatch) {
    if (!batch.sharedMesh || --batch.sharedMesh.references === 0) this.backend.deleteEntityMesh(batch.meshId);
  }

  private uploadBatch(batch: MeshBatch, words: Uint32Array): void {
    if (batch.sharedMesh && batch.sharedMesh.references > 1) {
      batch.sharedMesh.references--;
      batch.sharedMesh = undefined;
      batch.meshId = this.nextMeshId++;
    }
    const sorted = sortQuadsByFace(words);
    batch.quads = sorted.words.length / WORDS_PER_QUAD;
    batch.faces = sorted.faces;
    this.backend.setEntityMesh(batch.meshId, sorted.words);
  }

  addVoxelEntity(volume: VoxelVolume, options: VoxelEntityOptions = {}): number {
    const id = this.nextEntityId++;
    // Vehicle and articulated part instances often share the same immutable
    // volume. Their transforms differ, but only one mesh and voxel copy is needed.
    let geometry = this.geometry.get(volume);
    if (!geometry) {
      // Large scenery on WebGPU: bricks are frustum, face and occlusion culled one by one. ANGLE
      // pays more for the extra draw calls than the culled bricks save, so WebGL2 keeps one mesh.
      if (volume.data.length >= BRICKED_PROP_CELLS && this.backend.kind === 'webgpu') {
        const bricks: MeshBatch[] = partitionIntoBricks(volume).map((cells) => ({ meshId: this.nextMeshId++, quads: 0, cells }));
        geometry = this.createGeometry(volume, bricks);
        for (const brick of bricks) this.uploadBatch(brick, meshVolumeBrick(volume, brick.cells!));
      } else {
        const batch: MeshBatch = { meshId: this.nextMeshId++, quads: 0 };
        geometry = this.createGeometry(volume, [batch]);
        this.uploadBatch(batch, meshVolume(volume));
      }
    }
    geometry.references++;
    let flags = 0;
    if (options.castsShadow ?? !options.viewmodel) flags |= ENTITY_FLAG_CASTS;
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

  /**
   * Edit an entity's cells (a dented or holed vehicle). The first edit gives the entity its own copy
   * of a shared volume; later edits rewrite only the bricks they reach. Temporal history is kept.
   */
  editEntityVolume(id: number, edit: (volume: VoxelVolume) => void): void {
    const e = this.entities.get(id);
    if (!e) return;
    if (!e.geometry.mirror) {
      const source = e.volume;
      const copy = new VoxelVolume(source.sx, source.sy, source.sz, source.voxelSizeM);
      copy.data.set(source.data);
      edit(copy);
      if (--e.geometry.references === 0) {
        for (const batch of e.geometry.batches) this.releaseBatch(batch);
        this.geometry.delete(source);
      }
      const bricked = copy.data.length >= BRICKED_PROP_CELLS && this.backend.kind === 'webgpu';
      const batches: MeshBatch[] = bricked
        ? partitionIntoBricks(copy).map((cells) => ({ meshId: this.nextMeshId++, quads: 0, cells }))
        : [{ meshId: this.nextMeshId++, quads: 0 }];
      const geometry = this.createGeometry(copy, batches);
      geometry.mirror = copy.data.slice();
      geometry.references = 1;
      for (const batch of batches) this.uploadBatch(batch, batch.cells ? meshVolumeBrick(copy, batch.cells) : meshVolume(copy));
      e.volume = copy;
      e.geometry = geometry;
      return;
    }
    edit(e.volume);
    const geometry = e.geometry;
    const change = findVolumeChange(e.volume, geometry.mirror!);
    if (!change) return;
    geometry.mirror!.set(e.volume.data.subarray(change.first, change.end), change.first);
    this.writeBricks(e.volume, geometry, change.box);
    for (const batch of geometry.batches) {
      if (!batch.cells) this.uploadBatch(batch, meshVolume(e.volume));
      else if (reachesBrick(change.box, batch.cells)) this.uploadBatch(batch, meshVolumeBrick(e.volume, batch.cells));
    }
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

  /** The high byte accompanies the material into the raster pass. Zero means fully opaque. */
  setEntityOpacity(id: number, opacity: number): void {
    const e = this.entities.get(id);
    if (!e) return;
    const fade = Math.round(255 * (1 - Math.max(0, Math.min(1, opacity))));
    e.flags = (e.flags & 255) | (fade << 8);
  }

  removeEntity(id: number): void {
    const e = this.entities.get(id);
    if (!e) return;
    if (--e.geometry.references === 0) {
      for (const batch of e.geometry.batches) this.releaseBatch(batch);
      this.geometry.delete(e.volume);
    }
    this.entities.delete(id);
    this.viewmodelIds.delete(id);
  }

  /** First-person viewmodel: camera-space offset (x right, y up, z back) and rotation. */
  setViewmodel(volume: VoxelVolume | null, pivot: Vec3 = [0, 0, 0], cameraOffset: Vec3 = [0.3, -0.28, -0.62],
    cameraRotation: Quat = [0, 0, 0, 1]): void {
    this.setViewmodelParts(volume ? [{ volume, pivot }] : null);
    this.setViewmodelPose(cameraOffset, cameraRotation);
  }

  /**
   * A first-person viewmodel made of several rigid parts (body, breech, magazine, drum...). Each
   * part is its own entity, posed in camera space by setViewmodelPartPoses in the same order.
   */
  setViewmodelParts(parts: ReadonlyArray<{ volume: VoxelVolume; pivot: Vec3 }> | null): void {
    for (const id of this.viewmodelIds) this.removeEntity(id);
    this.viewmodelParts = [];
    for (const part of parts ?? []) {
      const id = this.addVoxelEntity(part.volume, { pivot: part.pivot, viewmodel: true });
      this.entities.get(id)!.viewOffset = [0.3, -0.28, -0.62];
      this.viewmodelIds.add(id);
      this.viewmodelParts.push(id);
    }
  }

  /** Pose every viewmodel part (camera-space offset and rotation) and show or hide it. */
  setViewmodelPartPoses(poses: ReadonlyArray<{ offset: Vec3; rotation: Quat; visible: boolean }>): void {
    poses.forEach((pose, index) => {
      const id = this.viewmodelParts[index];
      const e = id === undefined ? undefined : this.entities.get(id);
      if (!e) return;
      e.viewOffset = pose.offset;
      e.viewRotation = pose.rotation;
      this.setEntityVisible(id, pose.visible);
    });
  }

  /** Move the viewmodel already set, for recoil and reload, without meshing it again. */
  setViewmodelPose(cameraOffset: Vec3, cameraRotation: Quat): void {
    for (const id of this.viewmodelIds) {
      const e = this.entities.get(id)!;
      e.viewOffset = cameraOffset;
      e.viewRotation = cameraRotation;
    }
  }

  // ---------------------------------------------------------------- fine architecture

  /** Publish fine architecture: drop volumes that left the world, re-mesh and re-upload the
   * `changed` ones and attach new ones. blast() and syncWorld() call it; call it after editing
   * detail cells any other way. */
  syncArchitecturalDetails(changed: readonly ArchitecturalDetail[] = this.world?.architecturalDetails ?? [],
    edits?: ReadonlyMap<VoxelVolume, BrickEdits>): void {
    if (!this.world) return;
    const details = this.world.architecturalDetails;
    const present = new Set(details);
    for (const [detail, id] of this.architecture) {
      const e = this.entities.get(id)!;
      if (present.has(detail) && e.volume === detail.volume) continue;
      // A first cut forks a shared template. Copy sparse occupancy, retain untouched meshes.
      if (present.has(detail) && edits?.has(detail.volume) && !this.geometry.has(detail.volume)) {
        const source = e.geometry;
        const batches = source.batches.map(batch => {
          (batch.sharedMesh ??= { references: 1 }).references++;
          return { ...batch, jobId: this.nextMeshId++ };
        });
        const copy = this.createGeometry(detail.volume, batches, {
          words: this.heap.slice(source.heapOffset, source.heapOffset + source.heapWords),
          spare: source.spareSlots.slice(), occupied: 0,
        });
        copy.solidVoxels = source.solidVoxels;
      }
      this.invalidateSunBox(e.architecture!.min, e.architecture!.max);
      this.removeEntity(id);
      this.architecture.delete(detail);
    }
    for (const volume of new Set(changed.map((detail) => detail.volume))) this.refreshArchitecture(volume, edits?.get(volume));
    const arrivals = details.filter((detail) => !this.architecture.has(detail));
    // Size the heap once for all arrivals, not volume by volume.
    const encoded = new Map<VoxelVolume, SparseVolume>();
    let incoming = 0;
    for (const volume of new Set(arrivals.map((detail) => detail.volume))) {
      if (this.geometry.has(volume)) continue;
      const record = encodeSparseVolume(volume);
      encoded.set(volume, record);
      incoming += record.words.length;
    }
    if (this.heapUsed + incoming > this.heap.length) this.compactHeap(incoming);
    for (const detail of arrivals) this.attachArchitecture(detail, encoded.get(detail.volume));
  }

  /** Start support tracking (dropping anything that already lost it), then publish every volume. */
  private loadArchitecture(): void {
    const start = performance.now();
    settleArchitecturalDetails(this.world!);
    this.syncArchitecturalDetails();
    this.statsState.initialArchitectureMs += performance.now() - start;
  }

  private attachArchitecture(detail: ArchitecturalDetail, encoded?: SparseVolume): void {
    const { volume, origin } = detail;
    let geometry = this.geometry.get(volume);
    if (!geometry) {
      const bricks = partitionIntoBricks(volume).map((cells) => ({ meshId: this.nextMeshId++, quads: 0, cells }));
      geometry = this.createGeometry(volume, bricks, encoded);
      geometry.solidVoxels = volume.solidCount;
      for (const brick of bricks) this.uploadBatch(brick, meshBrick(volume, brick.cells));
    }
    geometry.references++;
    const flags = ENTITY_FLAG_CASTS | ENTITY_FLAG_ARCHITECTURAL;
    const [min, max] = detailBounds(detail);
    // Exact quarter turns: every entry is 0 or +-voxelSizeM, so turned cells stay on the lattice.
    const model = placementMatrix(detail);
    const row = new Float32Array(ENTITY_FLOATS);
    row.set(invert(new Float32Array(16), model));
    row.set(model, 16);
    new Uint32Array(row.buffer, 32 * 4, 3).set([volume.sx, volume.sy, volume.sz]);
    row.set([...min, flags], 36);
    row.set([...max, volume.voxelSizeM], 40);
    row.set(model, 44);
    const draws = geometry.batches.map((batch) => {
      const [low, high] = localBoxBounds(detail, batch.cells!.min, batch.cells!.max);
      const draw: EntityDraw = { meshId: batch.meshId, tableIndex: 0, castsShadowMap: false, visible: false, staticShadowMap: true, ranges: [], low, high };
      return { batch, min: low, max: high, draw };
    });
    const id = this.nextEntityId++;
    const active = detail.cullDistanceM === undefined || this.boxDistance(min, max) <= detail.cullDistanceM;
    this.entities.set(id, {
      id, volume, geometry, flags, pivot: [0, 0, 0], position: origin, rotation: quarterTurnRotation(detail.quarterTurns ?? 0),
      velocity: [0, 0, 0], angularVelocity: [0, 0, 0], ballistic: false, architecture: { detail, row, min, max, draws, active },
    });
    this.architecture.set(detail, id);
    if (active) this.invalidateSunBox(min, max);
    this.resetHistoryNext = true;
  }

  /** Camera distance to a world box, zero inside it. */
  private boxDistance(min: Vec3, max: Vec3): number {
    const c = this.camPos;
    return Math.hypot(
      Math.max(min[0] - c[0], 0, c[0] - max[0]),
      Math.max(min[1] - c[1], 0, c[1] - max[1]),
      Math.max(min[2] - c[2], 0, c[2] - max[2]),
    );
  }

  /**
   * Turn fine volumes with a cull distance on or off for this camera. A volume that turns on or off
   * redraws its patch of the static sun map, so the shadows it casts come and go with it. Small
   * hysteresis keeps a camera standing at the limit from redrawing every frame.
   */
  private cullArchitecture(): void {
    let culled = 0;
    for (const id of this.architecture.values()) {
      const placement = this.entities.get(id)!.architecture!;
      const limit = placement.detail.cullDistanceM;
      if (limit === undefined) continue;
      const distance = this.boxDistance(placement.min, placement.max);
      const active = placement.active ? distance <= limit * 1.04 + 0.5 : distance <= limit;
      if (active !== placement.active) {
        placement.active = active;
        this.invalidateSunBox(placement.min, placement.max);
      }
      if (!active) culled++;
    }
    this.statsState.fineCulled = culled;
  }

  /** Copy the cells that differ from the GPU's and re-mesh the bricks they reach. */
  private refreshArchitecture(volume: VoxelVolume, edits?: BrickEdits): void {
    const geometry = this.geometry.get(volume);
    if (geometry?.solidVoxels === undefined) return;
    if (edits) {
      const dirty = new Set<MeshBatch>();
      for (const key of edits.bricks) {
        const x = (key & 1023) * 4, y = ((key >>> 10) & 1023) * 4, z = (key >>> 20) * 4;
        const box: CellBox = { min: [x,y,z], max: [x+4,y+4,z+4] };
        this.writeBricks(volume, geometry, box);
        for (const batch of geometry.batches) if (!dirty.has(batch) && reachesBrick(box, batch.cells!)) dirty.add(batch);
      }
      geometry.mirror = undefined;
      geometry.solidVoxels -= edits.removed;
      const batches = [...dirty];
      const revisions = batches.map(batch => batch.revision = (batch.revision ?? 0) + 1);
      this.scheduler!.enqueueDetail(volume, batches, (index, words) => {
        if (this.geometry.get(volume) !== geometry) return;
        const batch = batches[index];
        if (batch.revision !== revisions[index]) return;
        this.uploadBatch(batch, words);
        for (const [detail, id] of this.architecture) {
          if (this.entities.get(id)!.volume === volume) this.invalidateSunBox(...localBoxBounds(detail, batch.cells!.min, batch.cells!.max));
        }
        this.resolution.worldChanged(this.frameIndex);
      });
      return;
    }
    // The first edit decodes the GPU's cells once; later edits compare against that dense copy.
    const mirror = (geometry.mirror ??= decodeSparseVolume(this.heap.subarray(geometry.heapOffset, geometry.heapOffset + geometry.heapWords), volume));
    const change = findVolumeChange(volume, mirror);
    if (!change) return;
    mirror.set(volume.data.subarray(change.first, change.end), change.first);
    this.writeBricks(volume, geometry, change.box);
    geometry.solidVoxels += change.solidDelta;
    for (const batch of geometry.batches) {
      if (reachesBrick(change.box, batch.cells!)) {
        batch.revision = (batch.revision ?? 0) + 1;
        this.uploadBatch(batch, meshBrick(volume, batch.cells!));
      }
    }
    // The transform is unchanged, but the cached sun depth under these cells is stale.
    for (const [detail, id] of this.architecture) {
      if (this.entities.get(id)!.volume === volume) this.invalidateSunBox(...localBoxBounds(detail, change.box.min, change.box.max));
    }
    this.resolution.worldChanged(this.frameIndex);
  }

  private clearArchitecture(): void {
    if (!this.architecture.size) return;
    for (const id of this.architecture.values()) this.removeEntity(id);
    this.architecture.clear();
    this.compactHeap(0);
  }

  // ---------------------------------------------------------------- effects

  private get effectTier() {
    return this.quality === 'desktop-ultra' ? 0 : this.quality === 'laptop-high' ? 1 : 2;
  }

  /** Discard the oldest cosmetic particles first. Fresh chunks survive even a full rubble batch. */
  private reserveDebris(requested: number, capacity: number = this.settings.debris): number {
    let needed = requested + this.debris.length - capacity;
    if (needed > 0) {
      for (const category of ['puff', 'spark', 'rubble']) {
        for (let i = 0; i < this.debris.length && needed > 0; i++) {
          const particle = this.debris[i];
          if (particle.hero && particle.life > 4.4) continue;
          if (category === 'puff' && !particle.shrink) continue;
          if (category === 'spark' && !particle.sparkLife) continue;
          this.debris.splice(i--, 1);
          needed--;
        }
      }
    }
    return Math.max(0, Math.min(requested, capacity - this.debris.length));
  }

  private spawnPuffs(center: Vec3, radius: number, count: number, random: () => number, back?: Vec3, hotShell = false) {
    const limit = [96, 64, 32][this.effectTier];
    let excess = count - limit;
    for (const particle of this.debris) if (particle.shrink) excess++;
    for (let i = 0; excess > 0 && i < this.debris.length; i++) {
      if (this.debris[i].shrink) {
        this.debris.splice(i--, 1);
        excess--;
      }
    }
    const accepted = this.reserveDebris(count);
    for (let i = 0; i < accepted; i++) {
      const angle = 2 * Math.PI * (i + random()) / count;
      const axis = normalize([Math.cos(angle), random() * 1.25 - 0.18, Math.sin(angle)]);
      const direction = back ? normalize(add(back, scale(axis, 0.65))) : axis;
      const spin = normalize([random() - 0.5, random() - 0.5, random() - 0.5]);
      const shrink = back
        ? { delay: 0, grow: 0.04, hold: 0.08, duration: 0.14 + random() * 0.13 }
        : { delay: 0.08, grow: 0.32, hold: 0.52, duration: 0.8 };
      this.debris.push({
        p: add(center, scale(direction, radius * (0.72 + random() * 0.25))),
        v: add(scale(direction, back ? 0.5 + random() : 3 + 4 * random()), [0, back ? 0.65 : 1 + 1.5 * random(), 0]),
        q: quatFromAxisAngle(spin, random() * Math.PI), w: scale(spin, random() * 0.6),
        size: back ? 0.06 + random() * 0.09 : 0.35 + random() * 0.75, mat: VoxelMat.SmokePuff,
        life: shrink.delay + shrink.hold + shrink.duration, shrink, hotShell, lift: 1, drag: 2, resting: false,
      });
    }
  }

  spawnImpactPuffs(center: Vec3, back: Vec3, seed: number) {
    const random = mulberry32(seed);
    this.spawnPuffs(center, 0.08, random() < 0.5 ? 2 : 3, random, normalize(back));
  }

  spawnExplosion(center: Vec3, radiusM: number, options: {
    seed?: number; lifetime?: number; intensity?: number; smoke?: number; frozenAge01?: number;
    profile?: BlastProfile; material?: number; ringTint?: 'ally' | 'enemy';
  } = {}): void {
    if (radiusM <= 0) return;
    const profile = options.profile ?? standardBlast;
    const seed = options.seed ?? this.explosions.length * 131 + 7;
    const smoke = options.smoke ?? 0;
    const intensity = options.intensity ?? profile.intensity;
    if (this.explosions.length >= MAX_EXPLOSIONS) this.explosions.shift();
    this.explosions.push({
      center, radiusM, age: 0, lifetime: smoke ? options.lifetime ?? 4.5 : 0.3,
      seed, intensity, smoke, frozenAge01: options.frozenAge01, ringTint: options.ringTint,
    });
    if (smoke || options.frozenAge01 !== undefined) return;
    const random = mulberry32(Math.imul(seed, 16567));
    const chunks = this.reserveDebris(profile.chunks + (profile.shards ?? 0));
    const sparks = this.reserveDebris(chunks + profile.sparks + (profile.chargeSparks ?? 0)) - chunks;
    for (let i = 0; i < chunks + sparks; i++) {
      const hero = i < chunks;
      const azimuth = random() * 2 * Math.PI;
      const vertical = hero ? 0.24 + random() * 0.72 : random() * 1.5 - 0.52;
      const radial = Math.sqrt(1 - vertical * vertical);
      const axis: Vec3 = [radial * Math.cos(azimuth), vertical, radial * Math.sin(azimuth)];
      const p = add(center, scale(axis, radiusM * (0.12 + random() * 0.32)));
      if (hero) {
        const spin = normalize([random() - 0.5, random() - 0.5, random() - 0.5]);
        this.debris.push({
          p, v: scale(axis, 6 + 8 * random()), w: scale(spin, 4 + 6 * random()), q: quatFromAxisAngle(spin, azimuth),
          size: 0.25 + 0.15 * random(), mat: i >= profile.chunks ? VoxelMat.CableCarVermilion : options.material ?? VoxelMat.Sidewalk,
          life: 5, hero: true, resting: false,
        });
      } else {
        const life = 0.25 + random() * 0.35;
        this.debris.push({
          p, v: scale(axis, 12 + random() * 16), w: [0, 0, 0], q: normalizeQuat([axis[2], 0, -axis[0], 1 + axis[1]]),
          size: 0.022 + random() ** 2 * 0.056, mat: i - chunks >= profile.sparks ? VoxelMat.CybercabLightbarWarm : VoxelMat.EmberAmber,
          life, sparkLife: life, ember: 6, drag: 1.5, lift: 0, resting: false, detailThreshold: 0,
        });
      }
    }
    this.spawnPuffs(center, radiusM, profile.puffs[this.effectTier], random, undefined, !!profile.shards);
  }

  /**
   * Posed chips, boards and embers: set dressing with explicit placement, outside any simulation
   * claim. Resting pieces stay where placed; the others continue under the cosmetic ballistic step.
   * They replace older cosmetic particles within the particle budget and
   * leave `reserve` slots free. Returns the number accepted.
   */
  spawnFragments(fragments: readonly FragmentPose[], reserve = 0): number {
    const capacity = Math.max(0, this.settings.debris - reserve);
    const accepted = this.reserveDebris(Math.min(capacity, fragments.length), capacity);
    const added: DebrisParticle[] = [];
    for (let i = 0; i < accepted; i++) {
      // An even stride keeps every part of the arrangement when the budget is small.
      const f = fragments[Math.floor((i * fragments.length) / accepted)];
      added.push({
        p: [...f.position] as Vec3, v: [...f.velocity] as Vec3, q: f.rotation,
        w: f.resting || f.ember ? [0, 0, 0] : [f.velocity[2] * 0.9, 1.5, -f.velocity[0] * 0.9],
        size: f.size, mat: f.material, life: f.life, resting: f.resting,
        detailThreshold: f.ember ? 0 : (i * 0.618034) % 1,
        ember: f.ember, lift: f.ember ? 0.72 : 0,
      });
    }
    this.debris.push(...added);
    return accepted;
  }

  /**
   * Cold dust / plaster haze hanging after a blast: lit only where the sun shadow map is open, so
   * sunbeams through blast holes read as volumetric shafts. Packed as a negative intensity.
   */
  spawnDust(center: Vec3, radiusM: number, options: { seed?: number; density?: number; lifetime?: number; frozen?: boolean } = {}): void {
    if (this.dust.length >= MAX_DUST) this.dust.shift();
    this.dust.push({
      center,
      radiusM,
      age: 0,
      lifetime: options.lifetime ?? 12,
      seed: options.seed ?? this.dust.length * 17 + 3,
      intensity: options.density ?? 0.12,
      smoke: 0,
      frozenAge01: options.frozen === true ? 0.5 : undefined,
    });
  }

  clearExplosions(): void {
    this.explosions.length = 0;
    this.dust.length = 0;
    this.afterglows.length = 0;
  }

  /** Carvable smoke hook: a projectile / beam capsule that tunnels through fireball and dust volumes. */
  /** Portal ends to draw this frame (at most MAX_PORTALS; extra ends are ignored). */
  setPortals(portals: readonly PortalView[]): void {
    this.portals = portals.slice(0, MAX_PORTALS).map((portal) => ({ ...portal, partner: portal.partner < MAX_PORTALS ? portal.partner : -1 }));
  }

  carveSmoke(a: Vec3, b: Vec3, radius: number, strength = 1): void {
    if (this.smokeCarves.length >= MAX_SMOKE_CARVES) this.smokeCarves.shift();
    this.smokeCarves.push({ a, b, radius, strength });
  }

  clearDebris(): void {
    this.debris.length = 0;
  }

  // ------------------------------------------------------ triangle meshes

  /** Upload a static triangle mesh. Returns the id instances refer to. */
  registerTriangleMesh(data: TriangleMeshData): number {
    const { id, vertices, indices } = this.triangleMeshes.addMesh(data);
    this.backend.uploadTriangleMesh(id, vertices, indices);
    return id;
  }

  releaseTriangleMesh(id: number): void {
    this.triangleMeshes.removeMesh(id);
    this.backend.releaseTriangleMesh(id);
  }

  /** Upload an sRGB albedo map. Returns the id instances refer to; 0 is plain white. */
  registerMeshTexture(source: MeshTextureSource): number {
    const id = this.triangleMeshes.addTexture();
    this.backend.uploadTexture(id, source);
    return id;
  }

  /** The smooth meshes to draw from the next frame on. The list is read at render time. */
  setMeshInstances(instances: readonly MeshInstance[]): void {
    this.triangleMeshes.instances = instances;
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

  setCamera(position: Vec3, target: Vec3, fovDeg = this.fovDeg, up: Vec3 = [0, 1, 0]): void {
    this.camUp = up;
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
    for (const volumes of [this.afterglows, this.explosions, this.dust]) {
      for (let i = volumes.length - 1; i >= 0; i--) {
        const volume = volumes[i];
        if (volume.frozenAge01 !== undefined) continue;
        volume.age += dtSec;
        if (volume.age + 1e-8 < volume.lifetime) continue;
        volumes.splice(i, 1);
        if (volumes === this.explosions && !volume.smoke && volume.age < 0.6) {
          if (this.afterglows.length >= MAX_EXPLOSIONS) this.afterglows.shift();
          volume.lifetime = 0.6;
          this.afterglows.push(volume);
        }
      }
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
      d.life -= dtSec;
      if (d.life <= 1e-8) {
        this.debris.splice(i, 1);
        continue;
      }
      if (d.resting) continue;
      const elapsed = d.shrink ? Math.min(dtSec, d.shrink.hold + d.shrink.duration - d.life) : dt;
      if (elapsed <= 0) continue;
      d.v[1] += GRAVITY * (1 - (d.lift ?? 0)) * elapsed;
      d.v = scale(d.v, d.drag ? Math.exp(-d.drag * elapsed) : 1 - 0.35 * elapsed);
      if (d.ember) {
        const direction = normalize(d.v);
        d.q = direction[1] < -0.99999 ? [1, 0, 0, 0] : normalizeQuat([direction[2], 0, -direction[0], 1 + direction[1]]);
      }
      const previous = d.p;
      d.p = add(d.p, scale(d.v, elapsed));
      const wl = Math.hypot(d.w[0], d.w[1], d.w[2]);
      if (wl > 1e-4) d.q = normalizeQuat(quatMultiply(quatFromAxisAngle(d.w, wl * elapsed), d.q));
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

  stableProjection = false;

  private buildFrame(width: number, height: number): { viewProj: Mat4 } {
    const F = this.frame;
    const aspect = this.outputWidth / this.outputHeight;
    const fovY = (this.fovDeg * Math.PI) / 180;
    const view = lookAt(this.camPos, this.camTarget, this.camUp);
    const proj = perspectiveReversedInfinite(fovY, aspect, 0.05);
    if (this.resetHistoryNext) this.sampleIndex = 0;
    const [dx, dy] = this.stableProjection ? [0, 0] : JITTER[this.sampleIndex++ % JITTER.length];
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
    const tier = this.effectTier;
    F.set([tier, this.settings.contactRays, this.settings.volumeSteps, this.resolution.scale], FRAME.quality);
    F.set([w.fogHeightFalloff, w.shaftStrength, w.giStrength, w.reflectionStrength], FRAME.fogParams);
    F.set([width, height, 1 / width, 1 / height], FRAME.resolution);
    F.set([w.grade.contrast, w.grade.saturation, w.grade.warmth, w.grade.vignette], FRAME.grade);
    const cap = this.resetHistoryNext ? 1 : this.historyCap;
    F.set([...w.ambientGround, cap], FRAME.ambient);
    F.set([...fwd, Math.tan(fovY / 2)], FRAME.camBasis);
    F.fill(0, FRAME.dust, FRAME.entityMin);
    this.dust.forEach((e, index) => {
      const age = e.frozenAge01 ?? e.age / e.lifetime;
      const density = e.intensity * (1 - smoothStep(0.5, 1, age));
      F.set([...e.center, e.radiusM, age, e.seed, -density, 0], FRAME.dust + index * 8);
    });
    let lightCount = 0, bloom = 0, allies = 0, enemies = 0;
    // Short light tails use only vacant records. Never displace an active fireball.
    for (const volumes of [this.explosions, this.afterglows]) {
      for (const e of volumes) {
        if (lightCount >= MAX_EXPLOSIONS) break;
        const index = lightCount++;
        const offset = FRAME.explosions + index * 12;
        const t = e.frozenAge01 === undefined ? e.age : e.frozenAge01 * e.lifetime;
        if (e.smoke) {
          const age = t / e.lifetime;
          const radius = e.radiusM * (0.45 + 0.75 * (1 - (1 - Math.min(1, age * 2.2)) ** 3) + age * 0.5);
          F.set([e.center[0], e.center[1] + age * e.radiusM * 1.1, e.center[2], radius, age, e.seed, e.intensity, e.smoke], offset);
          continue;
        }
        const flash = e.intensity === 0 ? 0 : t < 1 / 60 ? 1 : t < 2 / 60 ? 0.35 : 0;
        const progress = 1 - (1 - Math.min(1, t / 0.15)) ** 2;
        const ringRadius = e.radiusM / 0.55 * progress;
        const alpha = (1 - smoothStep(0.1, 0.15, t)) * (1 - 0.5 * progress);
        const light = e.intensity * (Math.exp(-t / 0.07) + 0.05 * Math.exp(-t / 0.35));
        const temperature = 6500 - 5300 * smoothStep(0, 0.25, t) ** 0.7;
        F.set([...e.center, e.radiusM, t / 0.3, e.seed, light, 0, flash, ringRadius, alpha, temperature], offset);
        if (e.ringTint === 'ally') allies |= 1 << index;
        if (e.ringTint === 'enemy') enemies |= 1 << index;
        if (flash > bloom) {
          const extent: Vec3 = [e.radiusM, e.radiusM, e.radiusM];
          if (this.inView(viewProj, sub(e.center, extent), add(e.center, extent))) bloom = flash;
        }
      }
    }
    F.set([bloom, allies, enemies, lightCount], FRAME.blastInfo);
    const slots = this.world?.road?.slots;
    F[FRAME.tracks] = slots?.length ? WORLD_ORIGIN[0] + (slots[0] + 0.5) * VOXEL_SIZE_M : -1000;
    F[FRAME.tracks + 1] = slots && slots.length > 1 ? WORLD_ORIGIN[0] + (slots[1] + 0.5) * VOXEL_SIZE_M : 1000;
    F[FRAME.tracks + 2] = RAIL_TERMINUS_Z;
    F[FRAME.tracks + 3] = 0.034;
    F.fill(0, FRAME.smokeCarves, FRAME.smokeCarves + MAX_SMOKE_CARVES * 8);
    this.smokeCarves.forEach((c, i) => F.set([...c.a, c.radius, ...c.b, c.strength], FRAME.smokeCarves + i * 8));
    F.fill(0, FRAME.portals, FRAME.portals + MAX_PORTALS * PORTAL_VECTORS * 4);
    this.portals.forEach((p, i) =>
      F.set([...p.center, p.halfWidth, ...p.normal, p.halfHeight, ...p.right, 0, ...p.up, 0, p.end, p.open, p.partner, 1], FRAME.portals + i * PORTAL_VECTORS * 4)
    );
    F.set([this.frameIndex, 0, this.dust.length, this.explosions.length], FRAME.frameInfo);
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
    // Before the frame is built, so a sun patch redrawn for a volume turning on is in this frame.
    this.cullArchitecture();
    const { viewProj } = this.buildFrame(this.internalWidth, this.internalHeight);
    // Entities -> table
    this.bins.clear();
    const f32 = new Float32Array(this.entityTable);
    const u32 = new Uint32Array(this.entityTable);
    const draws: FrameSubmission['entityDraws'] = [];
    let row = 0, casters = 0;
    let castersChanged = this.sunInvalid;
    const camView = lookAt(this.camPos, this.camTarget, this.camUp);
    const camWorld = invert(new Float32Array(16), camView);
    // Table rows are a fixed budget: the viewmodel first, then the nearest entities. Anything past
    // MAX_ENTITIES is reported in stats().entitiesOverBudget rather than dropped silently.
    const candidates: EntityRecord[] = [];
    // A fully destroyed fine volume needs no row, nor one beyond its cull distance.
    for (const e of this.entities.values())
      if (!(e.flags & ENTITY_FLAG_HIDDEN) && e.geometry.solidVoxels !== 0 && e.architecture?.active !== false) candidates.push(e);
    if (candidates.length > MAX_ENTITIES) {
      // The viewmodel, then fine architecture without a cull distance (a house front must not drop
      // out), then the nearest, fine interiors and props included.
      const key = (e: EntityRecord) => {
        if (e.viewOffset) return -2;
        if (e.architecture) {
          if (e.architecture.detail.cullDistanceM === undefined) return -1;
          return this.boxDistance(e.architecture.min, e.architecture.max) ** 2;
        }
        return (e.position[0] - this.camPos[0]) ** 2 + (e.position[1] - this.camPos[1]) ** 2 + (e.position[2] - this.camPos[2]) ** 2;
      };
      candidates.sort((a, b) => key(a) - key(b));
    }
    const eye = this.camPos;
    let quadsDrawn = 0, quadsSkipped = 0;
    /** Front-facing ranges of one batch for a camera at `local` voxel coordinates. */
    const faceDraw = (draw: EntityDraw, batch: MeshBatch, local: Vec3, min: ArrayLike<number>, max: ArrayLike<number>) => {
      if (!draw.visible || !batch.faces) return;
      const ranges = frontFaceRanges(batch.faces, local, min, max, (draw.ranges ??= []));
      let drawn = 0;
      for (let i = 1; i < ranges.length; i += 2) drawn += ranges[i];
      quadsDrawn += drawn;
      quadsSkipped += batch.quads - drawn;
    };
    this.statsState.entitiesOverBudget = Math.max(0, candidates.length - MAX_ENTITIES);
    for (const e of candidates) {
      if (row >= MAX_ENTITIES) break;
      const fixed = e.architecture;
      if (fixed) {
        const base = row * ENTITY_FLOATS;
        f32.set(fixed.row, base);
        u32[base + 35] = e.geometry.heapOffset;
        // Interiors and props with a cull distance join the ray bins only near the view. The margin
        // keeps the shadows and bounce light they throw into the picture from the edge of the frame.
        const traced = fixed.detail.cullDistanceM === undefined || this.inView(viewProj, grow(fixed.min, -TRACE_MARGIN_M), grow(fixed.max, TRACE_MARGIN_M));
        if (traced) this.bins.insert(row, fixed.min, fixed.max);
        const local = transformPoint(fixed.row as unknown as Mat4, eye);
        for (const item of fixed.draws) {
          if (!item.batch.quads) continue;
          item.draw.tableIndex = row;
          item.draw.meshId = item.batch.meshId;
          item.draw.visible = this.inView(viewProj, item.min, item.max);
          faceDraw(item.draw, item.batch, local, item.batch.cells!.min, item.batch.cells!.max);
          draws.push(item.draw);
        }
        row++;
        continue;
      }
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
      const visible = this.inView(viewProj, min, max);
      const local = transformPoint(inv, eye);
      const records = (e.draws ??= []);
      const bricked = e.geometry.batches.length > 1 && e.geometry.batches[0].cells !== undefined;
      if (bricked && (!e.brickModel || e.brickModel.some((value, i) => value !== model[i]))) {
        e.brickModel = model;
        e.brickBounds = brickBoundsOf(model, e.geometry.batches);
      }
      e.geometry.batches.forEach((batch, n) => {
        if (!batch.quads) return;
        const draw = (records[n] ??= { meshId: batch.meshId, tableIndex: row, castsShadowMap: false, visible: false, ranges: [] });
        draw.meshId = batch.meshId;
        draw.tableIndex = row;
        draw.castsShadowMap = (e.flags & ENTITY_FLAG_CASTS) !== 0;
        if (bricked) {
          draw.low = e.brickBounds!.subarray(n * 6, n * 6 + 3);
          draw.high = e.brickBounds!.subarray(n * 6 + 3, n * 6 + 6);
          draw.visible = visible && this.inView(viewProj, draw.low as unknown as Vec3, draw.high as unknown as Vec3);
          faceDraw(draw, batch, local, batch.cells!.min, batch.cells!.max);
        } else {
          draw.low = min;
          draw.high = max;
          draw.visible = visible;
          faceDraw(draw, batch, local, [0, 0, 0], [e.volume.sx, e.volume.sy, e.volume.sz]);
        }
        draws.push(draw);
      });
      row++;
    }
    this.statsState.entityQuadsDrawn = quadsDrawn;
    this.statsState.entityQuadsSkipped = quadsSkipped;
    this.frame[FRAME.frameInfo + 1] = row;
    this.frame.set(this.bins.minimum, FRAME.entityMin);
    this.frame.set(this.bins.maximum, FRAME.entityMax);
    const heapBytes = new Uint8Array(this.heap.buffer);
    if (this.heapReallocated) this.backend.uploadEntityHeap(heapBytes, 0, heapBytes.length, true);
    else for (const [start, end] of this.heapDirty) this.backend.uploadEntityHeap(heapBytes, start * 4, end * 4, false);
    this.heapDirty.length = 0;
    this.heapReallocated = false;
    // Debris
    const D = this.debrisData;
    const count = Math.min(this.debris.length, this.settings.debris);
    for (let i = 0; i < count; i++) {
      const d = this.debris[i];
      const o = i * DEBRIS_FLOATS;
      // Only transient debris instances use this buffer. Structural islands stay opaque.
      const distance = Math.hypot(d.p[0] - this.camPos[0], d.p[1] - this.camPos[1], d.p[2] - this.camPos[2]);
      const lensScale = smoothStep(0.45, 1.8, distance);
      D[o] = d.p[0]; D[o + 1] = d.p[1]; D[o + 2] = d.p[2]; D[o + 3] = d.size * puffScale(d) * lensScale;
      D[o + 4] = d.q[0]; D[o + 5] = d.q[1]; D[o + 6] = d.q[2]; D[o + 7] = d.q[3];
      d.detailThreshold ??= (d.life * 13.7) % 1;
      D[o + 8] = d.mat; D[o + 9] = d.detailThreshold;
      // Negative values distinguish linear HDR spark brightness from ordinary cinders.
      D[o + 10] = d.ember ? d.ember * Math.min(1, d.life * 2.5) : 0;
      if (d.sparkLife) D[o + 10] = -6 * d.life / d.sparkLife;
      if (d.hotShell) D[o + 10] = smoothStep(1.2, 1.32, d.life);
      D[o + 11] = d.ember ? Math.min(5, Math.max(1, Math.hypot(...d.v) * 0.2)) : d.hero ? -1 : 0;
      if (d.previousPose) D.set(d.previousPose, o + 12);
      else { D.copyWithin(o + 12, o, o + 8); d.previousPose = new Float32Array(8); }
      d.previousPose.set(D.subarray(o, o + 8));
    }
    const meshFrame = this.triangleMeshes.build(this.frameIndex, this.weather.sunDir, (min, max) => this.inView(viewProj, min, max));
    const meshDraws: MeshDraw[] = meshFrame.draws;
    this.frame[FRAME.meshShadowInfo] = meshFrame.shadowViewProj ? 1 : 0;
    if (meshFrame.shadowViewProj) this.frame.set(meshFrame.shadowViewProj, FRAME.meshShadowViewProj);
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
      // The off-map financial district belongs to the California Street slice, whose road has no fitted planes.
      drawDistrict: !!this.world?.road && !this.world.road.planes,
      drawPortals: this.portals.some((portal) => portal.open >= 0.02),
      canopy: this.canopy.select(this.camPos, this.camTarget, this.fovDeg, this.outputWidth / this.outputHeight, this.settings.leaves),
      leafCubes: this.canopy.count,
      meshDraws,
      meshInstances: meshFrame.instances,
      meshInstanceCount: meshFrame.count,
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
    let fineVoxels = 0, fineQuads = 0, fineDenseBytes = 0;
    const fineGeometry = new Set<SharedGeometry>();
    for (const id of this.architecture.values()) {
      const { geometry, volume } = this.entities.get(id)!;
      fineVoxels += geometry.solidVoxels!;
      for (const batch of geometry.batches) fineQuads += batch.quads;
      if (!fineGeometry.has(geometry)) fineDenseBytes += volume.data.length;
      fineGeometry.add(geometry);
    }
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
      fineVolumes: this.architecture.size,
      fineVoxels,
      fineQuads,
      initialArchitectureMs: this.statsState.initialArchitectureMs,
      fineTemplates: fineGeometry.size,
      fineHeapBytes: [...fineGeometry].reduce((total, geometry) => total + geometry.heapWords * 4, 0),
      fineDenseBytes,
      entityHeapBytes: this.heapUsed * 4,
      entityHeapCapacityBytes: this.heap.byteLength,
      fineCulled: this.statsState.fineCulled,
      entityQuadsDrawn: this.statsState.entityQuadsDrawn,
      entityQuadsSkipped: this.statsState.entityQuadsSkipped,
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
    this.clearArchitecture();
    this.backend.dispose();
  }

  /** Material lookup passthrough for tools. */
  static materialName(mat: number): string {
    return mat === VoxelMat.SmokePuff ? 'Smoke Puff' : materialSpec(mat).name;
  }
}

/** World boxes of a bricked entity's batches under one model matrix: low xyz, high xyz per batch. */
function brickBoundsOf(model: Mat4, batches: readonly MeshBatch[]): Float32Array {
  const bounds = new Float32Array(batches.length * 6);
  batches.forEach((batch, n) => {
    const { min, max } = batch.cells!;
    const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
    for (let c = 0; c < 8; c++) {
      const p = transformPoint(model, [c & 1 ? max[0] : min[0], c & 2 ? max[1] : min[1], c & 4 ? max[2] : min[2]]);
      for (let axis = 0; axis < 3; axis++) {
        low[axis] = Math.min(low[axis], p[axis]);
        high[axis] = Math.max(high[axis], p[axis]);
      }
    }
    bounds.set([...low, ...high], n * 6);
  });
  return bounds;
}

function normalizeQuat(q: Quat): Quat {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

export { quatRotate };
