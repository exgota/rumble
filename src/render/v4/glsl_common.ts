/**
 * GLSL ES 3.00 shared blocks for the WebGL2 fallback path of RumbleV4Renderer (mirrors the WGSL
 * FRAME_STRUCT / COMMON_FN / TRACE_FN in wgsl.ts).
 *
 * Occupancy on the GL side lives in textures:
 *   uChunkTable  usampler3D R32UI  60x32x60 chunks: slot + 1 (0 = empty chunk, 3.2 m level)
 *   uSubBricks   sampler3D  R8     240x128x240 sub-bricks: 1 when the 0.8 m sub-brick holds a voxel
 *   uPool        usampler2D R32UI  slot pool, POOL_SLOTS_PER_ROW slots of SLOT_WORDS words per row
 *   uEntities    usampler2D RGBA32UI entity table (ENTITY_FLOATS / 4 texels per row, one row each)
 *   uHeap        usampler2D R32UI  entity voxel heap (4 material bytes per texel, HEAP_TEXTURE_WIDTH)
 *
 * Coordinates: every pass works in GL window space (origin bottom-left), so screen uv = fragCoord /
 * resolution and NDC y = uv.y * 2 - 1. Depth is reversed-Z: with EXT_clip_control (zero-to-one) the
 * stored depth equals the WebGPU NDC z; without it, stored depth = 0.5 + 0.5 * ndc z. Sky = depth 0.
 */
import { HEAP_TEXTURE_WIDTH, SHADER_CONSTANTS as C, f } from './shader_constants';

/** Slots per row of the 2D pool texture (row width = POOL_SLOTS_PER_ROW * SLOT_WORDS texels). */
export const POOL_SLOTS_PER_ROW = 16;
export const POOL_SLOTS_SHIFT = 4;
/** Sub-brick (0.8 m) occupancy volume dimensions. */
export const SUB_BRICKS_X = C.chunksX * 4;
export const SUB_BRICKS_Y = C.chunksY * 4;
export const SUB_BRICKS_Z = C.chunksZ * 4;

export interface GlslOptions {
  /** EXT_clip_control active: depth buffer stores NDC z in [0, 1] exactly like WebGPU. */
  depthZeroToOne: boolean;
}

const HEAP_SHIFT = Math.log2(HEAP_TEXTURE_WIDTH);
if (!Number.isInteger(HEAP_SHIFT)) throw new Error('HEAP_TEXTURE_WIDTH must be a power of two');

export const glslHeader = (o: GlslOptions): string => `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler3D;
precision highp usampler2D;
precision highp usampler3D;
precision highp sampler2DShadow;
#define DEPTH_ZERO_TO_ONE ${o.depthZeroToOne ? 1 : 0}
`;

export const GLSL_FRAME = /* glsl */ `
layout(std140) uniform FrameBlock {
  mat4 viewProj;
  mat4 invViewProj;
  mat4 prevViewProj;
  mat4 sunViewProj;
  vec4 camPos;
  vec4 prevCamPos;
  vec4 sunDir;
  vec4 sunColor;
  vec4 skyZenith;
  vec4 skyHorizon;
  vec4 fogColor;
  vec4 fogParams;
  vec4 resolution;
  vec4 frameInfo;
  vec4 grade;
  vec4 ambient;
  vec4 camBasis;
  vec4 explosions[${C.maxExplosions * 2}];
  vec4 entityMin;
  vec4 entityMax;
  vec4 jitter;
  vec4 outputSize;
  vec4 scattering;
  vec4 smokeCarves[${C.maxSmokeCarves * 2}];
} frame;

layout(std140) uniform PaletteBlock {
  vec4 entries[192];
} palette;

const vec3 GRID = vec3(${f(C.gridX)}, ${f(C.gridY)}, ${f(C.gridZ)});
const ivec3 GRID_I = ivec3(${C.gridX}, ${C.gridY}, ${C.gridZ});
const ivec3 CHUNKS = ivec3(${C.chunksX}, ${C.chunksY}, ${C.chunksZ});
const int SLOT_WORDS = ${C.slotWords};
const int SLOT_BITS = ${C.slotBits};
const int SLOT_ALBEDO = ${C.slotAlbedo};
const int POOL_SLOTS_MASK = ${POOL_SLOTS_PER_ROW - 1};
const int POOL_SLOTS_SHIFT = ${POOL_SLOTS_SHIFT};
const uint HEAP_MASK = ${HEAP_TEXTURE_WIDTH - 1}u;
const uint HEAP_SHIFT = ${HEAP_SHIFT}u;
const float VOXEL = ${f(C.voxel)};
const vec3 ORIGIN = vec3(${f(C.originX)}, ${f(C.originY)}, ${f(C.originZ)});
const float PI = 3.14159265;

uniform highp usampler2D uEntities;

vec4 entityVec(int row, int k) {
  return uintBitsToFloat(texelFetch(uEntities, ivec2(k, row), 0));
}
mat4 entityMat(int row, int k) {
  return mat4(entityVec(row, k), entityVec(row, k + 1), entityVec(row, k + 2), entityVec(row, k + 3));
}
`;

export const GLSL_COMMON = /* glsl */ `
uint pcg(uint v) {
  uint state = v * 747796405u + 2891336453u;
  uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}
uint hash3i(ivec3 c) {
  return pcg(uint(c.x) ^ pcg(uint(c.y) ^ pcg(uint(c.z))));
}
float hashf(uint h) { return float(h & 0xffffffu) / 16777216.0; }
float rand(inout uint state) {
  state = pcg(state);
  return float(state & 0xffffffu) / 16777216.0;
}
vec3 srgbToLinear(vec3 c) {
  return mix(pow((c + 0.055) / 1.055, vec3(2.4)), c / 12.92, lessThanEqual(c, vec3(0.04045)));
}
float luminance(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

float valueNoise3(vec3 p) {
  ivec3 i = ivec3(floor(p));
  vec3 fr = fract(p);
  vec3 u = fr * fr * (3.0 - 2.0 * fr);
  float n000 = hashf(hash3i(i));
  float n100 = hashf(hash3i(i + ivec3(1, 0, 0)));
  float n010 = hashf(hash3i(i + ivec3(0, 1, 0)));
  float n110 = hashf(hash3i(i + ivec3(1, 1, 0)));
  float n001 = hashf(hash3i(i + ivec3(0, 0, 1)));
  float n101 = hashf(hash3i(i + ivec3(1, 0, 1)));
  float n011 = hashf(hash3i(i + ivec3(0, 1, 1)));
  float n111 = hashf(hash3i(i + ivec3(1, 1, 1)));
  return mix(mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y), mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y), u.z);
}
float fbm3(vec3 p) {
  float s = 0.0;
  float a = 0.5;
  vec3 q = p;
  for (int o = 0; o < 4; o++) {
    s += a * valueNoise3(q);
    q = q * 2.03 + vec3(1.7, 9.2, 3.1);
    a *= 0.5;
  }
  return s / 0.9375;
}

vec3 normalFromId(uint id) {
  if (id == 0u) return vec3(1.0, 0.0, 0.0);
  if (id == 1u) return vec3(-1.0, 0.0, 0.0);
  if (id == 2u) return vec3(0.0, 1.0, 0.0);
  if (id == 3u) return vec3(0.0, -1.0, 0.0);
  if (id == 4u) return vec3(0.0, 0.0, 1.0);
  return vec3(0.0, 0.0, -1.0);
}

// Physically-motivated analytic sky (no textures): zenith/horizon gradient, Mie sun glow, disk.
vec3 skyRadiance(vec3 dir, bool withSun) {
  vec3 sunDir = frame.sunDir.xyz;
  float up = max(dir.y, -0.02);
  float horizonBlend = pow(1.0 - clamp(up, 0.0, 1.0), 4.0);
  vec3 col = mix(frame.skyZenith.rgb, frame.skyHorizon.rgb, horizonBlend);
  float mu = max(dot(dir, sunDir), 0.0);
  float glow = frame.skyHorizon.a;
  col += frame.sunColor.rgb * (pow(mu, 6.0) * 0.22 * glow + pow(mu, 48.0) * 0.55 * glow);
  col = mix(col, frame.fogColor.rgb * 1.05, frame.skyZenith.a * exp(-max(up, 0.0) * 14.0));
  if (dir.y < 0.0) {
    col = mix(col, frame.fogColor.rgb * 0.9, clamp(-dir.y * 6.0, 0.0, 1.0));
  }
  if (withSun) {
    col *= 2.6;
    float disk = smoothstep(0.99985, 0.99993, mu);
    col += frame.sunColor.rgb * frame.sunDir.w * disk * 40.0;
  }
  return col;
}

float depthToNdc(float d) {
#if DEPTH_ZERO_TO_ONE
  return d;
#else
  return d * 2.0 - 1.0;
#endif
}

// World position from a GL window-space pixel (bottom-left origin) and an NDC depth.
vec3 reconstructNdc(vec2 px, float ndcZ) {
  vec2 uv = px * frame.resolution.zw;
  vec4 w = frame.invViewProj * vec4(uv * 2.0 - 1.0, ndcZ, 1.0);
  return w.xyz / w.w;
}
`;

export const GLSL_TRACE = /* glsl */ `
uniform highp usampler3D uChunkTable;
uniform highp usampler2D uSkyline;
uniform highp usampler2D uEntityBins;
uniform highp sampler2DShadow uShadowMap;
uniform highp sampler3D uSubBricks;
uniform highp usampler2D uPool;
uniform highp usampler2D uHeap;

struct TraceHit {
  bool hit;
  float t;
  vec3 normal;
  vec3 albedo;
  float emissive;
};

TraceHit noHit(float tMax) {
  TraceHit r;
  r.hit = false;
  r.t = tMax;
  r.normal = vec3(0.0, 1.0, 0.0);
  r.albedo = vec3(0.0);
  r.emissive = 0.0;
  return r;
}

uint poolWord(int slot0, int w) {
  return texelFetch(uPool, ivec2((slot0 & POOL_SLOTS_MASK) * SLOT_WORDS + w, slot0 >> POOL_SLOTS_SHIFT), 0).r;
}

// Hierarchical DDA through chunk (3.2 m, chunk table 3D texture) -> sub-brick (0.8 m, R8 3D
// texture) -> voxel (0.2 m, pool bit words). Mirrors traceGrid in wgsl.ts step for step.
TraceHit traceGrid(vec3 roW, vec3 rdIn, float tMaxW, int maxIter) {
  TraceHit res = noHit(tMaxW);
  vec3 rd = mix(rdIn, sign(rdIn) * 1e-6 + vec3(1e-9), lessThan(abs(rdIn), vec3(1e-6)));
  vec3 ro = (roW - ORIGIN) / VOXEL;
  vec3 invD = 1.0 / rd;
  vec3 ta = -ro * invD;
  vec3 tb = (GRID - ro) * invD;
  vec3 tminV = min(ta, tb);
  vec3 tmaxV = max(ta, tb);
  float t = max(max(tminV.x, tminV.y), max(tminV.z, 0.0));
  float tEnd = min(min(min(tmaxV.x, tmaxV.y), tmaxV.z), tMaxW / VOXEL);
  if (t >= tEnd) return res;
  int axis = 1;
  if (t > 0.0) {
    if (tminV.x >= tminV.y && tminV.x >= tminV.z) axis = 0;
    else if (tminV.y >= tminV.z) axis = 1;
    else axis = 2;
  }
  bvec3 pos = greaterThan(rd, vec3(0.0));
  ivec3 v = clamp(ivec3(floor(ro + rd * (t + 1e-4))), ivec3(0), GRID_I - ivec3(1));
  for (int i = 0; i < maxIter; i++) {
    if (any(lessThan(v, ivec3(0))) || any(greaterThanEqual(v, GRID_I))) break;
    ivec3 c = v >> 4;
    uint slot = texelFetch(uChunkTable, c, 0).r;
    vec3 bmin;
    float size;
    if (slot == 0u) {
      uvec4 column = texelFetch(uSkyline, c.xz, 0);
      uint roofs = pos.z ? column.x : column.y;
      uint ceiling = pos.x ? (roofs & 65535u) : (roofs >> 16u);
      if (pos.y && uint(v.y) >= ceiling) break;
      bool emptyRegion = (column.w & (1u << (uint(c.y) >> 2u))) == 0u;
      bmin = vec3(emptyRegion ? (c >> 2) * 64 : c * 16);
      size = emptyRegion ? 64.0 : 16.0;
    } else if (texelFetch(uSubBricks, v >> 2, 0).r < 0.5) {
      bmin = vec3((v >> 2) * 4);
      size = 4.0;
    } else {
      int s0 = int(slot) - 1;
      ivec3 l = v & ivec3(15);
      ivec3 sbc = l >> 2;
      int sb = sbc.x + 4 * (sbc.y + 4 * sbc.z);
      ivec3 lb = l & ivec3(3);
      int b = lb.x + 4 * (lb.y + 4 * lb.z);
      uint word = poolWord(s0, SLOT_BITS + sb * 2 + (b >> 5));
      if ((word & (1u << uint(b & 31))) != 0u) {
        res.hit = true;
        res.t = t * VOXEL;
        vec3 n = vec3(0.0);
        n[axis] = pos[axis] ? -1.0 : 1.0;
        res.normal = n;
        uint a = poolWord(s0, SLOT_ALBEDO + sb);
        vec4 alb = vec4(float(a & 255u), float((a >> 8u) & 255u), float((a >> 16u) & 255u), float(a >> 24u)) / 255.0;
        res.albedo = srgbToLinear(alb.rgb);
        res.emissive = alb.a * 255.0 / 60.0;
        return res;
      }
      bmin = vec3(v);
      size = 1.0;
    }
    vec3 bmax = bmin + vec3(size);
    vec3 tt = (mix(bmin, bmax, pos) - ro) * invD;
    if (tt.x < tt.y && tt.x < tt.z) axis = 0;
    else if (tt.y < tt.z) axis = 1;
    else axis = 2;
    t = tt[axis];
    if (t >= tEnd) break;
    ivec3 nv = clamp(ivec3(floor(ro + rd * t)), ivec3(bmin), ivec3(bmax) - ivec3(1));
    nv[axis] = pos[axis] ? int(bmax[axis]) : int(bmin[axis]) - 1;
    v = nv;
  }
  return res;
}

uint entityVoxel(uint offset, uint idx) {
  uint i = offset + idx;
  uint w = i >> 2u;
  uint word = texelFetch(uHeap, ivec2(int(w & HEAP_MASK), int(w >> HEAP_SHIFT)), 0).r;
  return (word >> ((i & 3u) * 8u)) & 0xffu;
}

// Oriented entity volume: transform the ray into local voxel space (t stays in world units).
TraceHit traceEntity(int row, vec3 roW, vec3 rdW, float tMaxW) {
  TraceHit res = noHit(tMaxW);
  vec3 aabbMin = entityVec(row, 9).xyz;
  vec3 aabbMax = entityVec(row, 10).xyz;
  vec3 invW = 1.0 / mix(rdW, vec3(1e-6), lessThan(abs(rdW), vec3(1e-6)));
  vec3 wa = (aabbMin - roW) * invW;
  vec3 wb = (aabbMax - roW) * invW;
  float wmin = max(max(min(wa.x, wb.x), min(wa.y, wb.y)), max(min(wa.z, wb.z), 0.0));
  float wmax = min(min(max(wa.x, wb.x), max(wa.y, wb.y)), min(max(wa.z, wb.z), tMaxW));
  if (wmin > wmax) return res;
  mat4 worldToLocal = entityMat(row, 0);
  vec3 ro = (worldToLocal * vec4(roW, 1.0)).xyz;
  vec3 rd = (worldToLocal * vec4(rdW, 0.0)).xyz;
  rd = mix(rd, vec3(1e-7), lessThan(abs(rd), vec3(1e-7)));
  uvec4 dimsU = texelFetch(uEntities, ivec2(8, row), 0);
  vec3 dims = vec3(dimsU.xyz);
  vec3 invD = 1.0 / rd;
  vec3 ta = -ro * invD;
  vec3 tb = (dims - ro) * invD;
  vec3 tminV = min(ta, tb);
  vec3 tmaxV = max(ta, tb);
  float t = max(max(tminV.x, tminV.y), max(tminV.z, 0.0));
  float tEnd = min(min(min(tmaxV.x, tmaxV.y), tmaxV.z), tMaxW);
  if (t >= tEnd) return res;
  int axis = 1;
  if (tminV.x >= tminV.y && tminV.x >= tminV.z) axis = 0;
  else if (tminV.y >= tminV.z) axis = 1;
  else axis = 2;
  ivec3 di = ivec3(dimsU.xyz);
  ivec3 v = clamp(ivec3(floor(ro + rd * (t + 1e-5))), ivec3(0), di - ivec3(1));
  ivec3 stepI = ivec3(sign(rd));
  vec3 tDelta = abs(invD);
  vec3 tNext = (vec3(v) + mix(vec3(0.0), vec3(1.0), greaterThan(rd, vec3(0.0))) - ro) * invD;
  int maxSteps = int(dimsU.x + dimsU.y + dimsU.z) + 2;
  for (int i = 0; i < maxSteps; i++) {
    uint m = entityVoxel(dimsU.w, uint(v.x + di.x * (v.y + di.y * v.z)));
    if (m != 0u) {
      res.hit = true;
      res.t = t;
      vec3 nl = vec3(0.0);
      nl[axis] = -float(stepI[axis]);
      res.normal = normalize((entityMat(row, 4) * vec4(nl, 0.0)).xyz);
      int mi = int(m & 63u) * 3;
      res.albedo = palette.entries[mi].rgb * ((m & 64u) != 0u ? 0.25 : 1.0);
      res.emissive = length(palette.entries[mi + 1].rgb);
      return res;
    }
    if (tNext.x < tNext.y && tNext.x < tNext.z) axis = 0;
    else if (tNext.y < tNext.z) axis = 1;
    else axis = 2;
    t = tNext[axis];
    if (t >= tEnd) break;
    v[axis] += stepI[axis];
    tNext[axis] += tDelta[axis];
  }
  return res;
}

const uint RAY_SHADOW = 1u;
const uint RAY_SECONDARY = 2u;

uvec3 candidateEntities(vec3 ro, vec3 rd, float distanceM) {
  uvec3 mask = texelFetch(uEntityBins, ivec2(0, ${C.regionsY * C.regionsZ}), 0).xyz;
  if (any(greaterThan(frame.entityMin.xyz, frame.entityMax.xyz))) return mask;
  float size = ${f(C.regionSize)};
  vec3 origin = (ro - ORIGIN) / size;
  vec3 direction = mix(rd, vec3(1e-7), lessThan(abs(rd), vec3(1e-7)));
  vec3 inv = 1.0 / direction;
  vec3 a = (frame.entityMin.xyz - origin) * inv;
  vec3 b = (frame.entityMax.xyz - origin) * inv;
  vec3 lo = min(a, b), hi = max(a, b);
  float t0 = max(0.0, max(lo.x, max(lo.y, lo.z)));
  float t1 = min(distanceM / size, min(hi.x, min(hi.y, hi.z)));
  if (t0 >= t1) return mask;
  ivec3 bounds = ivec3(${C.regionsX}, ${C.regionsY}, ${C.regionsZ});
  ivec3 cell = clamp(ivec3(floor(origin + direction * t0)), ivec3(0), bounds - 1);
  ivec3 stride = ivec3(sign(direction));
  vec3 edge = (vec3(cell) + max(sign(direction), vec3(0.0)) - origin) * inv;
  for (int i = 0; i < ${C.regionsX + C.regionsY + C.regionsZ}; i++) {
    mask |= texelFetch(uEntityBins, ivec2(cell.x, cell.y + bounds.y * cell.z), 0).xyz;
    int axis = edge.x < min(edge.y, edge.z) ? 0 : (edge.y < edge.z ? 1 : 2);
    if (edge[axis] >= t1) break;
    cell[axis] += stride[axis];
    if (cell[axis] < 0 || cell[axis] >= bounds[axis]) break;
    edge[axis] += abs(inv[axis]);
  }
  return mask;
}

TraceHit traceScene(vec3 ro, vec3 rd, float tMax, int maxIter, uint kind) {
  TraceHit best = traceGrid(ro, rd, tMax, maxIter);
  if (kind == RAY_SHADOW && best.hit) return best;
  uvec3 candidates = candidateEntities(ro, rd, best.t);
  for (int word = 0; word < 3; word++) {
    uint bits = candidates[word];
    while (bits != 0u) {
      // ES 3.00 lacks findLSB. A single set bit is exactly representable in f32.
      uint bit = bits & (~bits + 1u);
      int i = word * 32 + int(floatBitsToUint(float(bit)) >> 23u) - 127;
      bits &= bits - 1u;
      TraceHit h = traceEntity(i, ro, rd, best.t);
      if (h.hit && h.t < best.t) {
        best = h;
        if (kind == RAY_SHADOW) return best;
      }
    }
  }
  return best;
}

float sunVisibility(vec3 p, vec3 n, float offset) {
  vec3 L = frame.sunDir.xyz;
  if (dot(n, L) <= 0.0) return 0.0;
  TraceHit h = traceScene(p + n * offset, L, 260.0, 320, RAY_SHADOW);
  return h.hit ? 0.0 : 1.0;
}

// Radiance leaving a traced hit toward the ray origin (sun bounce with secondary visibility ray,
// sky fill, warm emissives).
vec3 hitRadiance(TraceHit h, vec3 ro, vec3 rd, int shadowIter) {
  vec3 p = ro + rd * h.t;
  vec3 L = frame.sunDir.xyz;
  float ndl = max(dot(h.normal, L), 0.0);
  vec3 direct = vec3(0.0);
  if (ndl > 0.0) {
    vec4 c = frame.sunViewProj * vec4(p + h.normal * 0.10, 1.0);
    float lit;
    if (any(greaterThan(abs(c.xy), vec2(0.999))) || c.z < 0.0 || c.z > 1.0) {
      TraceHit s = traceScene(p + h.normal * 0.06, L, 160.0, shadowIter, RAY_SHADOW);
      lit = s.hit ? 0.0 : 1.0;
    } else {
      lit = textureLod(uShadowMap, vec3(c.xy * 0.5 + 0.5, c.z - 0.00010), 0.0);
    }
    direct = frame.sunColor.rgb * frame.sunDir.w * ndl * lit;
  }
  vec3 skyAmb = mix(frame.ambient.rgb, skyRadiance(vec3(0.0, 1.0, 0.0), false), 0.5 + 0.5 * h.normal.y);
  return h.albedo * (direct + skyAmb * 0.55) + h.albedo * h.emissive * 1.6;
}
`;
