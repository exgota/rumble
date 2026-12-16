/** Constants shared by the WGSL and GLSL shader suites and the CPU-side renderer. */
import { BIN_DIMENSIONS, BIN_SIZE, ENTITY_MASK_WORDS } from './entity_bins';
import { VOXEL_SIZE_M } from '../../shared/v4_protocol';
import { CHUNKS_X, CHUNKS_Y, CHUNKS_Z, GRID_X, GRID_Y, GRID_Z, WORLD_ORIGIN } from '../../voxel/world';
import { SLOT_ALBEDO_OFFSET, SLOT_BITS_OFFSET, SLOT_WORDS } from '../../voxel/occupancy';

/** Entity table rows: the viewmodel, props, debris islands and every fine volume near the view. */
export const MAX_ENTITIES = ENTITY_MASK_WORDS * 32;
export const MAX_EXPLOSIONS = 8;
export const MAX_DUST = 8;
export const MAX_DEBRIS = 6144;
export const SHADOW_MAP_SIZE = 2048;
export const SHADOW_MAP_HALF_EXTENT_M = 150;
/** Entity flag bits (EntityGpu.flags). */
export const ENTITY_FLAG_CASTS = 1;
export const ENTITY_FLAG_VIEWMODEL = 2;
export const ENTITY_FLAG_HIDDEN = 4;
/** A fine architectural volume (static, world aligned), for shaders that give it its own materials. */
export const ENTITY_FLAG_ARCHITECTURAL = 8;

/** Linear heap texture width for the WebGL2 path (u32 texels). */
export const HEAP_TEXTURE_WIDTH = 4096;

export const SHADER_CONSTANTS = {
  gridX: GRID_X,
  gridY: GRID_Y,
  gridZ: GRID_Z,
  chunksX: CHUNKS_X,
  chunksY: CHUNKS_Y,
  chunksZ: CHUNKS_Z,
  slotWords: SLOT_WORDS,
  slotBits: SLOT_BITS_OFFSET,
  slotAlbedo: SLOT_ALBEDO_OFFSET,
  voxel: VOXEL_SIZE_M,
  originX: WORLD_ORIGIN[0],
  originY: WORLD_ORIGIN[1],
  originZ: WORLD_ORIGIN[2],
  maxEntities: MAX_ENTITIES,
  maskWords: ENTITY_MASK_WORDS,
  regionsX: BIN_DIMENSIONS[0], regionsY: BIN_DIMENSIONS[1], regionsZ: BIN_DIMENSIONS[2],
  regionCount: BIN_DIMENSIONS[0] * BIN_DIMENSIONS[1] * BIN_DIMENSIONS[2],
  regionSize: BIN_SIZE,
  maxExplosions: MAX_EXPLOSIONS,
  maxDust: MAX_DUST,
  maxSmokeCarves: 4,
  maxPortals: 4,
  portalVectors: 5,
} as const;

/** f32 literal formatting for shader source. */
export const f = (v: number): string => {
  const s = String(v);
  return s.includes('.') || s.includes('e') ? s : `${s}.0`;
};

export const MAX_SMOKE_CARVES = 4;
/** Portal ends drawn as see-through openings, and the vec4s that describe each (see FRAME.portals). */
export const MAX_PORTALS = 4;
export const PORTAL_VECTORS = 5;
/** Triangle-mesh instances cast into their own tight sun map, so contact shadows stay sharp. */
export const MESH_SHADOW_MAP_SIZE = 2048;
/** Model, previous model and normal matrices, then colour and surface vectors. */
export const MESH_INSTANCE_FLOATS = 56;
/** Position, normal, texture coordinate and vertex colour. */
export const MESH_VERTEX_FLOATS = 11;
export const MAX_MESH_INSTANCES = 2048;

/**
 * Frame uniform block layout (std140-compatible, 16-byte aligned vec4/mat4 only).
 * Offsets in floats.
 */
const BLAST_OFFSET = 116 + MAX_DUST * 8;
const BLAST_INFO = BLAST_OFFSET + MAX_EXPLOSIONS * 12;
const EFFECT_FLOATS = MAX_DUST * 8 + MAX_EXPLOSIONS * 12 + 4;
export const FRAME = {
  viewProj: 0,
  invViewProj: 16,
  prevViewProj: 32,
  sunViewProj: 48,
  camPos: 64, // xyz, time
  prevCamPos: 68, // xyz, weatherPhase
  sunDir: 72, // xyz (toward sun), sun intensity
  sunColor: 76, // rgb, exposure
  skyZenith: 80, // rgb, haze strength
  skyHorizon: 84, // rgb, sun glow
  fogColor: 88, // rgb, density
  fogParams: 92, // height falloff, shaft strength, gi strength, reflection strength
  resolution: 96, // w, h, 1/w, 1/h
  frameInfo: 100, // frameIndex, entityCount, dustCount, fireballCount (as floats)
  grade: 104, // contrast, saturation, warmth, vignette
  ambient: 108, // rgb ground bounce colour, history cap
  camBasis: 112, // forward xyz, tan(fov/2)
  dust: 116, // atmosphere.ts reads this two-vector cold volume array as frame.explosions
  explosions: BLAST_OFFSET, // (center, R), (age01, seed, light, smoke), (flash, ringRadius, ringAlpha, kelvin)
  blastInfo: BLAST_INFO, // visible flash, ally and enemy ring masks, surface light count
  entityMin: 116 + EFFECT_FLOATS, // xyz in region space
  entityMax: 120 + EFFECT_FLOATS,
  jitter: 124 + EFFECT_FLOATS, // normalized current and previous raster offsets
  outputSize: 128 + EFFECT_FLOATS, // output width, height and reciprocals
  scattering: 132 + EFFECT_FLOATS,
  quality: 136 + EFFECT_FLOATS, // tier, GI contact budget, volume steps, resolution scale
  sunFootprint: 140 + EFFECT_FLOATS, // NDC rectangle invalidated by a carve
  tracks: 144 + EFFECT_FLOATS, // slot centres, rail terminus and the cable channel half-width
  smokeCarves: 148 + EFFECT_FLOATS, // MAX_SMOKE_CARVES * 2 vec4: (start xyz, radius), (end xyz, strength)
  meshShadowViewProj: 148 + EFFECT_FLOATS + MAX_SMOKE_CARVES * 8,
  meshShadowInfo: 164 + EFFECT_FLOATS + MAX_SMOKE_CARVES * 8, // x: a mesh casts this frame
  // MAX_PORTALS * PORTAL_VECTORS vec4: (centre xyz, half width), (normal xyz, half height), (right xyz, 0),
  // (up xyz, 0), (end, open 0..1, linked portal index or -1, 1 when present)
  portals: 168 + EFFECT_FLOATS + MAX_SMOKE_CARVES * 8,
} as const;
export const FRAME_FLOATS = FRAME.portals + MAX_PORTALS * PORTAL_VECTORS * 4;
