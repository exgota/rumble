/** Backend contract shared by the WebGPU (WGSL) and WebGL2 (GLSL ES 3.0) implementations. */
import type { WorldMeshCache } from '../../voxel/mesher';
import type { GpuTimings } from './gpu_timing';
import type { OccupancyUploads, VoxelOccupancyGrid } from '../../voxel/occupancy';

export type RenderBackendKind = 'webgpu' | 'webgl2';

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
  entityDraws: Array<{ meshId: number; tableIndex: number; castsShadowMap: boolean; visible: boolean; staticShadowMap?: boolean }>;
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
  canopy?: Float32Array;
  leafCubes: number;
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
  render(submission: FrameSubmission): void;
  readonly timings: GpuTimings;
  readonly irradiance?: { readonly pending: number; readonly lastUpdate: number; readonly updated: number };
  /** Resolves when all submitted GPU work has completed. */
  finish(): Promise<void>;
  dispose(): void;
}
