/** Backend contract shared by the WebGPU (WGSL) and WebGL2 (GLSL ES 3.0) implementations. */
import type { WorldMeshCache } from '../../voxel/mesher';
import type { GpuTimings } from './gpu_timing';
import type { OccupancyUploads, VoxelOccupancyGrid } from '../../voxel/occupancy';

export type RenderBackendKind = 'webgpu' | 'webgl2';

/** One triangle-mesh instance to rasterise; `instance` is its row in the instance data. */
export interface MeshDraw {
  mesh: number;
  texture: number;
  instance: number;
  castsShadow: boolean;
  visible: boolean;
}

export interface FrameSubmission {
  frameIndex: number;
  /** FRAME_FLOATS floats (see shader_constants FRAME). */
  frame: Float32Array;
  /** Entity table: MAX_ENTITIES * ENTITY_FLOATS (u32 dims written through a Uint32Array view). */
  entityTable: ArrayBuffer;
  entityCount: number;
  entityBins: Uint32Array;
  /** Raster draws: entity mesh id + its row in the entity table. `castsShadowMap` draws are redrawn
   * with the moving casters, `staticShadowMap` draws only when the static sun depth is. */
  entityDraws: Array<{
    meshId: number;
    tableIndex: number;
    castsShadowMap: boolean;
    visible: boolean;
    staticShadowMap?: boolean;
    /** G-buffer quad ranges [first, count, ...] whose faces can look at the camera. Absent: every quad.
     * Shadow passes always draw the whole mesh. */
    ranges?: number[];
    /** World box of the draw, for occlusion culling against the world's depth. Absent: never culled. */
    low?: ArrayLike<number>;
    high?: ArrayLike<number>;
  }>;
  /** Region indices to rasterise in the G-buffer pass (frustum culled). */
  visibleRegions: number[];
  /** Region indices for the sun shadow map pass. */
  shadowRegions: number[];
  redrawSun: boolean;
  /** Bottom-left origin, in shadow texels. Null for full light changes. */
  shadowRect: [number, number, number, number] | null;
  redrawCasters: boolean;
  /** Debris instances: DEBRIS_FLOATS per particle. */
  debris: Float32Array;
  debrisCount: number;
  /** Wire ribbon vertex count currently uploaded. */
  drawWires: boolean;
  drawDistrict: boolean;
  /** An open portal is on screen: composite with the variant that traces the view through it. */
  drawPortals: boolean;
  canopy?: Float32Array;
  leafCubes: number;
  meshDraws: MeshDraw[];
  /** MESH_INSTANCE_FLOATS floats per instance. */
  meshInstances: Float32Array;
  meshInstanceCount: number;
}

export const ENTITY_FLOATS = 60; // two transforms, bounds and previous local-to-world
export const DEBRIS_FLOATS = 20; // position, rotation, material, previous position and rotation

export interface RenderBackend {
  readonly kind: RenderBackendKind;
  readonly description: string;
  resize(width: number, height: number, outputWidth?: number, outputHeight?: number): void;
  uploadPalette(palette: Float32Array): void;
  uploadSurfaceMaps(levels: Uint8Array<ArrayBuffer>[]): void;
  uploadWorld(meshes: WorldMeshCache, changed?: number[]): void;
  uploadOccupancy(grid: VoxelOccupancyGrid, uploads: OccupancyUploads): void;
  uploadEntityHeap(heap: Uint8Array, byteStart: number, byteEnd: number, reallocated: boolean): void;
  setEntityMesh(meshId: number, words: Uint32Array): void;
  deleteEntityMesh(meshId: number): void;
  setWires(vertices: Float32Array): void;
  uploadTriangleMesh(id: number, vertices: Float32Array, indices: Uint32Array): void;
  releaseTriangleMesh(id: number): void;
  uploadTexture(id: number, source: HTMLCanvasElement | ImageBitmap | OffscreenCanvas): void;
  render(submission: FrameSubmission): void;
  readonly timings: GpuTimings;
  readonly irradiance?: { readonly pending: number; readonly lastUpdate: number; readonly updated: number };
  /** Resolves when all submitted GPU work has completed. */
  finish(): Promise<void>;
  dispose(): void;
}
