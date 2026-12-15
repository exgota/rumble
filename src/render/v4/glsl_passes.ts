/**
 * GLSL ES 3.00 pass shaders for the WebGL2 fallback ("WebGL2 3D-texture DDA fallback").
 *
 *   gbuffer      raster micro-voxel regions / entities / debris / water / wires into MRT
 *   shadowmap    cached static depth and moving caster overlay
 *   sunvis       cached shadow-map visibility from static voxels and moving casters
 *   indirect     half-res voxel GI and glossy reflections with secondary shadow lookups, temporally
 *                accumulated with reprojection
 *   composite    shading, sky + far field, volumetric shafts, blackbody fireballs, haze
 *   bloom/post   bloom, scene-linear grade and hue-preserving display mapping
 *
 * The mobile path uses analytic sky and shorter marches. GL window coordinates
 * have a bottom-left origin. The depth convention is described in glsl_common.ts.
 */
import { SHADER_CONSTANTS as C } from './shader_constants';
import { GLSL_COMMON, GLSL_FRAME, GLSL_TRACE, glslHeader, type GlslOptions } from './glsl_common';

export type GbufferVertexVariant = 'canopy' | 'world' | 'entity' | 'debris' | 'water' | 'wire' | 'district';
export type GbufferFragmentVariant = 'voxel' | 'water' | 'wire' | 'district';

/** Mobile ray budgets. */
export interface IndirectBudget {
  giRays: number;
  giIterations: number;
  reflectionIterations: number;
  secondaryShadowIterations: number;
}

const VARYINGS_OUT = /* glsl */ `
out vec3 vWorldPos;
out vec3 vVoxelPos;
flat out uint vNormalId;
flat out uint vMat;
out float vAo;
out vec3 vWorldNormal;
flat out uint vKind;
out vec4 vPreviousClip;
`;

const VARYINGS_IN = /* glsl */ `
in vec3 vWorldPos;
in vec3 vVoxelPos;
flat in uint vNormalId;
flat in uint vMat;
in float vAo;
in vec3 vWorldNormal;
flat in uint vKind;
in vec4 vPreviousClip;
`;

const GBUFFER_OUTPUTS = /* glsl */ `
layout(location = 0) out vec4 oAlbedo;
layout(location = 1) out vec4 oNormal;
layout(location = 2) out vec4 oMaterial;
layout(location = 3) out vec4 oMotion;
uniform highp sampler2D uStreet;
uniform highp sampler2DArray uSurfaceMaps;
vec4 materialSample(vec2 p, float metres, float layer, float pixel) {
  float level = log2(max(1.0, pixel * 512.0 / metres));
  return textureLod(uSurfaceMaps, vec3(p / metres, layer), level);
}
`;

const DECODE_CORNER = /* glsl */ `
vec3 decodeCorner(uint w0) {
  return vec3(float(w0 & 1023u), float((w0 >> 10u) & 511u), float((w0 >> 19u) & 1023u));
}
vec3 streetCorner(vec3 c, uint attributes) {
  vec3 p = ORIGIN + c * VOXEL;
  p.y += float(int(attributes) >> 20) * 0.001;
  vec2 centers = frame.tracks.xy;
  float offset = p.x - (p.x > 0.5 * (centers.x + centers.y) ? centers.y : centers.x);
  if (abs(offset) < 0.51 * VOXEL && p.z >= frame.tracks.z && (attributes & 63u) <= 5u) {
    p.x += sign(offset) * (frame.tracks.w - VOXEL * 0.5);
  }
  return p;
}
`;

export function gbufferVertexShader(o: GlslOptions, variant: GbufferVertexVariant): string {
  const head = `${glslHeader(o)}${GLSL_FRAME}${GLSL_COMMON}${VARYINGS_OUT}`;
  switch (variant) {
    case 'world':
      return /* glsl */ `${head}${DECODE_CORNER}
layout(location = 0) in uvec2 aPacked;
void main() {
  vec3 c = decodeCorner(aPacked.x);
  vec3 wp = streetCorner(c, aPacked.y);
  gl_Position = frame.viewProj * vec4(wp, 1.0);
  vWorldPos = wp;
  vVoxelPos = c;
  vNormalId = aPacked.x >> 29u;
  vMat = aPacked.y & 255u;
  vAo = float((aPacked.y >> 8u) & 3u) / 3.0;
  vWorldNormal = normalFromId(vNormalId) - vec3(0.0, 0.0, float((aPacked.y >> 10u) & 1023u) * 0.001);
  vPreviousClip = vec4(0.0);
  vKind = 0u;
}
`;
    case 'entity':
      return /* glsl */ `${head}${DECODE_CORNER}
layout(location = 0) in uvec2 aPacked;
uniform int uEntity;
void main() {
  mat4 localToWorld = entityMat(uEntity, 4);
  uint flags = uint(entityVec(uEntity, 9).w);
  vec3 c = decodeCorner(aPacked.x);
  vec3 wp = (localToWorld * vec4(c, 1.0)).xyz;
  gl_Position = frame.viewProj * vec4(wp, 1.0);
  vWorldPos = wp;
  vVoxelPos = c;
  vNormalId = aPacked.x >> 29u;
  vMat = aPacked.y & 255u;
  vAo = float((aPacked.y >> 8u) & 3u) / 3.0;
  vec3 face = normalFromId(vNormalId);
  vec3 gradient = vec3(int(aPacked.y << 15u) >> 25, int(aPacked.y << 8u) >> 25, int(aPacked.y << 1u) >> 25);
  float strength = (vMat == 24u || vMat == 25u || vMat >= 35u) ? 0.70 : 0.08;
  vec3 localNormal = mix(face, normalize(gradient + face * 0.75), strength);
  vWorldNormal = normalize((localToWorld * vec4(localNormal, 0.0)).xyz);
  vPreviousClip = frame.prevViewProj * (entityMat(uEntity, 11) * vec4(c, 1.0));
  vKind = (flags & 2u) != 0u ? 2u : 1u;
}
`;
    case 'debris':
      return /* glsl */ `${head}
layout(location = 0) in vec4 aPosSize;
layout(location = 1) in vec4 aRot;
layout(location = 2) in vec4 aInfo;
layout(location = 3) in vec4 aPreviousPosSize;
layout(location = 4) in vec4 aPreviousRot;
const vec2 CORNERS[6] = vec2[6](vec2(0.0, 0.0), vec2(1.0, 0.0), vec2(1.0, 1.0), vec2(0.0, 0.0), vec2(1.0, 1.0), vec2(0.0, 1.0));
vec3 quatRotate(vec4 q, vec3 v) {
  vec3 t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}
void main() {
  int vi = gl_VertexID;
  uint face = uint(vi / 6);
  vec2 corner = CORNERS[vi % 6];
  vec3 n = normalFromId(face);
  int axis = int(face / 2u);
  bool positive = (face & 1u) == 0u;
  vec3 c = vec3(0.0);
  int u = (axis + 1) % 3;
  int v = (axis + 2) % 3;
  c[axis] = positive ? 1.0 : 0.0;
  if (positive) {
    c[u] = corner.x;
    c[v] = corner.y;
  } else {
    c[u] = corner.y;
    c[v] = corner.x;
  }
  uint material = uint(aInfo.x) & 63u;
  vec3 shape = vec3(1.0, 0.8, 0.92);
  if (material <= 5u) shape = vec3(1.18, 0.25 + 0.35 * aInfo.y, 0.8);
  if (material == 6u || material == 7u) shape = vec3(1.15, 0.47, 0.72);
  if (material >= 14u && material <= 16u) shape = vec3(0.52, 1.6 + 1.50 * aInfo.y, 0.34);
  if (material == 17u || material == 18u) shape = vec3(0.68, 1.24, 0.08);
  if (material == 33u) shape = vec3(0.78, max(1.0, aInfo.w), 0.78);
  vec3 local = (c - 0.5) * aPosSize.w * shape;
  vec3 wp = aPosSize.xyz + quatRotate(aRot, local);
  gl_Position = frame.viewProj * vec4(wp, 1.0);
  vWorldPos = wp;
  vVoxelPos = c;
  vNormalId = face;
  vMat = uint(aInfo.x);
  vAo = material == 33u ? aInfo.z : 1.0;
  vWorldNormal = quatRotate(aRot, n);
  vPreviousClip = frame.prevViewProj * vec4(aPreviousPosSize.xyz + quatRotate(aPreviousRot, local), 1.0);
  vKind = 3u;
}
`;
    case 'canopy':
      return /* glsl */ `${head}
layout(location = 0) in vec4 aLeaf;
const vec2 CORNERS[6] = vec2[6](vec2(0.0,0.0), vec2(1.0,0.0), vec2(1.0,1.0), vec2(0.0,0.0), vec2(1.0,1.0), vec2(0.0,1.0));
void main() {
  vec2 k = CORNERS[gl_VertexID % 6];
  int axis = gl_VertexID / 6;
  bool positive = frame.camPos[axis] > aLeaf[axis];
  vec3 c = vec3(0.0);
  c[axis] = positive ? 1.0 : 0.0;
  c[(axis + 1) % 3] = positive ? k.x : k.y;
  c[(axis + 2) % 3] = positive ? k.y : k.x;
  vWorldPos = aLeaf.xyz + (c - 0.5) * abs(aLeaf.w);
  gl_Position = frame.viewProj * vec4(vWorldPos, 1.0);
  vVoxelPos = c + floor(aLeaf.xyz * 16.0);
  vNormalId = uint(axis * 2) + (positive ? 0u : 1u);
  vWorldNormal = normalFromId(vNormalId);
  vMat = aLeaf.w > 0.0 ? 27u : 28u;
  vAo = 1.0;
  vKind = 6u;
  vPreviousClip = vec4(0.0);
}
`;
    case 'district':
      return /* glsl */ `${head}
layout(location = 0) in vec4 aPosition;
layout(location = 1) in vec4 aSurface;
void main() {
  gl_Position = frame.viewProj * vec4(aPosition.xyz, 1.0);
  vWorldPos = aPosition.xyz;
  vWorldNormal = aSurface.xyz;
  vVoxelPos = vec3(aPosition.w, aSurface.w, 0.0);
}
`;
    case 'water':
      return /* glsl */ `${head}
// Bay water: analytic plane at y = -1.2 from the seawall to the horizon.
const vec2 QUAD[6] = vec2[6](vec2(-6000.0, -6000.0), vec2(-6000.0, -100.0), vec2(6000.0, -100.0), vec2(-6000.0, -6000.0), vec2(6000.0, -100.0), vec2(6000.0, -6000.0));
void main() {
  vec2 xz = QUAD[gl_VertexID];
  vec3 wp = vec3(xz.x, -1.2, xz.y);
  gl_Position = frame.viewProj * vec4(wp, 1.0);
  vWorldPos = wp;
  vVoxelPos = wp;
  vNormalId = 2u;
  vMat = 34u;
  vAo = 1.0;
  vWorldNormal = vec3(0.0, 1.0, 0.0);
  vKind = 4u;
}
`;
    case 'wire':
      return /* glsl */ `${head}
// Overhead wires: camera-facing ribbons, >= ~1 px wide.
layout(location = 0) in vec4 aPoint;
layout(location = 1) in vec4 aTangent;
void main() {
  vec3 toCam = normalize(frame.camPos.xyz - aPoint.xyz);
  vec3 side = normalize(cross(aTangent.xyz, toCam));
  float dist = length(frame.camPos.xyz - aPoint.xyz);
  float pixelWorld = dist * frame.camBasis.w * 2.0 / frame.resolution.y;
  float halfWidth = max(0.018, pixelWorld * 0.6);
  vec3 wp = aPoint.xyz + side * halfWidth * aPoint.w;
  gl_Position = frame.viewProj * vec4(wp, 1.0);
  vWorldPos = wp;
  vVoxelPos = vec3(0.5);
  vNormalId = 2u;
  vMat = 30u;
  vAo = 1.0;
  vWorldNormal = normalize(toCam + vec3(0.0, 0.6, 0.0));
  vKind = 5u;
}
`;
  }
}

export function gbufferFragmentShader(o: GlslOptions, variant: GbufferFragmentVariant): string {
  const head = `${glslHeader(o)}${GLSL_FRAME}${GLSL_COMMON}${VARYINGS_IN}${GBUFFER_OUTPUTS}`;
  if (variant === 'district') {
    return /* glsl */ `${head}
void main() {
  vec3 n = vWorldNormal;
  float tint = vVoxelPos.x;
  float course = (vVoxelPos.y - vWorldPos.y) / 3.45;
  float bay = dot(abs(n.zx), vWorldPos.xz) / (1.42 + tint * 0.84);
  vec2 panes = abs(fract(vec2(bay, course)) - 0.5);
  float opening = (1.0 - smoothstep(0.29, 0.4, panes.x)) * (1.0 - smoothstep(0.21, 0.29, panes.y));
  vec3 wall = mix(vec3(0.25, 0.24, 0.22), vec3(0.61, 0.46, 0.31), tint);
  vec3 color = wall * (1.0 - opening * 0.72) * (0.88 + 0.12 * abs(n.x));
  oAlbedo = vec4(sqrt(color), 1.0);
  oNormal = vec4(n, 0.0);
  oMaterial = vec4(40.0 / 255.0, 0.7, 0.0, 0.0);
  oMotion = vec4(0.0);
}
`;
  }
  if (variant === 'water') {
    return /* glsl */ `${head}
void main() {
  float t = frame.camPos.w;
  vec2 p = vWorldPos.xz;
  float dist = length(vWorldPos - frame.camPos.xyz);
  float fade = exp(-dist * 0.0025);
  float dx = 0.0;
  float dz = 0.0;
  vec2 dirs[4] = vec2[4](vec2(0.8, 0.6), vec2(-0.3, 0.95), vec2(0.95, -0.3), vec2(-0.7, -0.7));
  float freqs[4] = float[4](0.21, 0.37, 0.63, 1.1);
  for (int k = 0; k < 4; k++) {
    float ph = dot(dirs[k], p) * freqs[k] + t * (0.6 + float(k) * 0.35);
    float a = 0.16 / (1.0 + float(k));
    dx += dirs[k].x * cos(ph) * a;
    dz += dirs[k].y * cos(ph) * a;
  }
  vec3 n = normalize(vec3(-dx * fade, 1.0, -dz * fade));
  oMotion = vec4(0.0);
  oAlbedo = vec4(sqrt(palette.entries[34 * 3].rgb), 1.0);
  oNormal = vec4(n, 16.0);
  oMaterial = vec4(34.0 / 255.0, 0.03, 0.0, 1.0);
}
`;
  }
  if (variant === 'wire') {
    return /* glsl */ `${head}
void main() {
  oMotion = vec4(0.0);
  oAlbedo = vec4(sqrt(vec3(0.03, 0.03, 0.032)), 1.0);
  oNormal = vec4(vWorldNormal, 16.0);
  oMaterial = vec4(30.0 / 255.0, 0.5, 0.4, 0.0);
}
`;
  }
  return /* glsl */ `${head}
void main() {
  vec3 nl = normalFromId(vNormalId);
  ivec3 cell = ivec3(floor(vVoxelPos - nl * 0.5));
  uint m = vMat & 63u;
  int mi = int(m);
  bool scorched = (vMat & 64u) != 0u;
  vec4 p0 = palette.entries[mi * 3];
  vec4 p1 = palette.entries[mi * 3 + 1];
  uint flags = uint(palette.entries[mi * 3 + 2].x);
  vec3 albedo = p0.rgb;
  float rough = p0.a;
  float metal = p1.a;
  float wet = 0.0;
  uint h = hash3i(cell);
  float h1 = hashf(h);
  float h2 = hashf(pcg(h));
  // face uv inside the voxel
  vec3 fp = fract(vVoxelPos);
  vec2 uv;
  uint axis = vNormalId / 2u;
  if (axis == 0u) uv = fp.zy;
  else if (axis == 1u) uv = fp.xz;
  else uv = fp.xy;
  float edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  // World-scale surface patterns (siding rows, brick courses, timber grain, street wetness) are
  // authored for 0.2 m world voxels. Finer entity volumes skip them.
  bool worldVoxel = vKind == 0u;
  float pixel = 2.0 * frame.camBasis.w * frame.resolution.w / gl_FragCoord.w;
  vec3 microNormal = vec3(0.0);
  float fissure = 0.0;
  bool asphaltTop = worldVoxel && axis == 1u && (m == 1u || m == 2u || m == 5u);
  float bevel = mix(0.8, 1.0, smoothstep(0.0, 0.075, edge));
  if (vKind == 2u) bevel = mix(0.86, 1.0, smoothstep(0.0, 0.1, edge));
  vec4 road = vec4(0.0);
  if (worldVoxel && axis == 1u && (flags & 16u) != 0u) {
    road = textureLod(uStreet, (vWorldPos.xz - ORIGIN.xz) / (GRID.xz * VOXEL), 0.0);
  }
  if (asphaltTop) {
    // Continuous asphalt on the road plane: aggregate grain + patch repairs in world space hide the
    // 0.2 m grid (the shader owns wetness instead of the per-voxel dry/wet stamp).
    vec3 wp = vWorldPos;
    vec4 aggregate = materialSample(wp.xz, 4.0, 0.0, pixel);
    vec4 wear = materialSample(wp.xz + road.ba * 0.082, 3.7, 4.0, pixel);
    float grain = aggregate.r;
    fissure = (1.0 - smoothstep(0.23, 0.44, wear.r)) * smoothstep(0.23, 0.66, road.r);
    vec2 seams = abs(fract(wp.xz * vec2(0.57, 0.36) + road.ba * 0.14 + grain * 0.018) - 0.5);
    float joint = smoothstep(0.002, 0.009, min(seams.x, seams.y));
    albedo = palette.entries[3].rgb * (0.42 + 1.02 * road.r + 0.86 * road.b) * (0.25 + grain * 1.6) * (0.48 + wear.r);
    vec2 slope = (aggregate.gb - 0.502) * 1.8 + (wear.gb - 0.502) * (0.9 + fissure);
    microNormal = vec3(slope.x, 0.0, -slope.y);
    if (m == 5u) {
      float paint = smoothstep(0.17, 0.31, min(fp.x, 1.0 - fp.x)) * smoothstep(0.52, 0.77, road.r + (grain - 0.5) * 0.52);
      albedo = mix(albedo, p0.rgb * 0.52, paint);
    }
    bevel = mix(0.24, 1.0, joint) * (1.0 - 0.74 * fissure);
  } else {
    // per-voxel colour jitter (the micro-voxel signature)
    albedo *= (0.936 + 0.127 * h1) * vec3(1.0 + (h2 - 0.5) * 0.06, 1.0, 1.0 - (h2 - 0.5) * 0.05);
  }
  if (vKind == 2u && m < 35u) {
    vec3 coord = vVoxelPos;
    vec4 surface = textureLod(uStreet, fract((coord.xz + coord.y * vec2(0.76, 0.27)) * 0.016), 0.0);
    float grain = hashf(hash3i(ivec3(floor(coord * 8.0))));
    float wear = (1.0 - smoothstep(0.0, 0.05, edge)) * smoothstep(0.48, 0.74, surface.b + 0.08 * grain);
    float patina = 0.36 + surface.g * 0.93 + grain * 0.62;
    if (m == 7u || m == 9u || m == 31u || m == 32u) {
      if (m == 7u || m == 9u) {
        albedo = mix(vec3(0.063, 0.058, 0.054), vec3(0.27, 0.087, 0.035), 0.28 * surface.r);
        metal = 0.69;
        rough = 0.47;
        if (axis == 0u && coord.y > 6.0 && coord.y < 12.5) {
          float stripe = fract((coord.z + abs(coord.y - 9.25) * 0.72) / 4.0);
          float yellow = smoothstep(0.33, 0.50, surface.g + 0.38 * grain);
          albedo = mix(vec3(0.028, 0.026, 0.022), vec3(0.72, 0.41, 0.047), stripe > 0.54 ? yellow : 0.0);
          metal = 0.29;
        }
      }
      if (m == 32u) albedo *= vec3(0.70, 0.70, 0.72);
      albedo = mix(albedo * patina, vec3(0.34, 0.31, 0.29), wear * 0.40);
      rough = clamp(rough + 0.16 * (surface.b - 0.5) - wear * 0.14, 0.36, 0.76);
      bevel = 1.0;
    }
  }
  if (m == 14u && worldVoxel) {
    float moulding = abs(fract(vVoxelPos.y * 2.0) - 0.5);
    albedo *= mix(0.76, 0.92, smoothstep(0.0, 0.1, moulding));
    bevel = 1.0;
  }
  if (m == 24u || m == 25u || m >= 35u) bevel = mix(0.97, 1.0, smoothstep(0.0, 0.08, edge));
  if ((flags & 8u) != 0u && worldVoxel) {
    float pane = axis == 0u ? vVoxelPos.z : vVoxelPos.x;
    float blinds = smoothstep(0.82, 0.92, fract(vWorldPos.y * 13.0));
    float streak = hashf(pcg(uint(floor(pane * 12.0))));
    albedo *= (0.70 + 0.40 * streak) * (1.0 - 0.22 * blinds);
    bevel = 1.0;
  }
  bool vertical = axis != 1u;
  if ((flags & 1u) != 0u && vertical && worldVoxel) {
    // clapboard siding rows
    bevel = 1.0;
    float fy = fract(vVoxelPos.y);
    albedo *= mix(0.69, 0.86, smoothstep(0.0, 0.2, fy)) * (fy > 0.88 ? 1.05 : 1.0);
  }
  bool brick = (flags & 2u) != 0u;
  bool paint = (flags & 1u) != 0u || (m >= 14u && m <= 16u);
  if (worldVoxel && (brick || paint || m == 3u || m == 20u || m == 19u)) {
    vec2 coord = vertical ? vec2(axis == 0u ? vWorldPos.z : vWorldPos.x, -vWorldPos.y) : vWorldPos.xz;
    float size = paint || brick ? (brick ? 1.8 : 1.4) : 2.5;
    vec4 grain = materialSample(coord, size, paint || brick ? (brick ? 3.0 : 2.0) : 1.0, pixel);
    float strength = paint || brick ? (brick ? 0.76 : 0.29) : 1.18;
    albedo *= max(0.18, 1.0 + strength * (2.0 * grain.r - 1.0));
    rough = mix(rough, grain.a, 0.33);
    vec2 slope = (grain.gb - 0.502) * (paint || brick ? 0.72 : 1.2);
    microNormal = vertical ? (axis == 0u ? vec3(0.0, slope.y, slope.x) : vec3(slope, 0.0)) : vec3(slope.x, 0.0, -slope.y);
    if (brick) bevel = 1.0;
  }
  if ((flags & 64u) != 0u && worldVoxel) {
    float g = vertical ? vVoxelPos.y : vVoxelPos.x + vVoxelPos.z;
    albedo *= 0.9 + 0.1 * sin(g * 31.0 + h1 * 6.0);
  }
  if ((flags & 32u) != 0u) {
    float leaf = hashf(hash3i(ivec3(floor(vVoxelPos * 3.0))));
    albedo *= (0.63 + 0.74 * h2) * (0.58 + 1.1 * leaf);
    rough = 0.95;
  }
  bool wetFlag = (flags & 4u) != 0u;
  if ((flags & 16u) != 0u && axis == 1u && worldVoxel) {
    // Carry the film through worn paint. The street atlas includes wheel ruts.
    float basin = road.g + (road.b - 0.5) * 0.23 - 0.15 * fissure;
    float puddle = smoothstep(0.425, 0.535, basin + (h2 - 0.5) * 0.046);
    wet = asphaltTop ? mix(0.14, 1.0, puddle) : puddle * 0.85;
  } else if (wetFlag) {
    wet = 1.0;
  }
  if (m == 4u && axis == 1u && worldVoxel) {
    // Rail top face: a polished ~8 cm head down the middle of the cell, dull flangeway grooves.
    float railFootprint = clamp(frame.camBasis.w * frame.resolution.w / (gl_FragCoord.w * VOXEL), 0.01, 0.45);
    float steel = 1.0 - smoothstep(0.2 - railFootprint, 0.2 + railFootprint, abs(fp.x - 0.5));
    albedo *= mix(0.26, 1.0, steel);
    rough = mix(0.52, 0.105, steel);
    wet = mix(0.25, 1.0, steel);
  }
  if (asphaltTop && vWorldPos.z >= frame.tracks.z) {
    vec2 delta = abs(frame.tracks.xy - vWorldPos.x);
    float lip = min(delta.x, delta.y) - frame.tracks.w;
    float halfPixel = clamp(frame.camBasis.w * frame.resolution.w / gl_FragCoord.w, 0.002, 0.09);
    float rim = 1.0 - smoothstep(0.085 - halfPixel, 0.085 + halfPixel, lip);
    float head = smoothstep(0.05, 0.07, lip);
    albedo = mix(albedo, mix(vec3(0.13, 0.11, 0.088), vec3(0.33, 0.29, 0.22), head), rim);
    metal = rim * 0.87;
    wet = mix(wet, 0.85, rim);
  }
  float emissive = 0.0;
  if (length(p1.rgb) > 0.0) {
    emissive = 0.72 + 0.56 * hashf(hash3i(ivec3(cell.x >> 1, cell.y >> 2, cell.z >> 1)));
  }
  // Cinders: a few scorched rim voxels keep glowing specks (4 cm sub-cells), not whole faces.
  bool cinderSpeck = hashf(hash3i(ivec3(floor(vVoxelPos * 5.0)) + ivec3(17, 3, 5))) > 0.72 && edge > 0.12;
  bool cinder = scorched && h1 > 0.975 && cinderSpeck;
  if (scorched) {
    albedo *= 0.2;
    rough = 0.95;
    wet = 0.0;
    if (cinder) {
      emissive = 0.0;
      albedo = vec3(0.9, 0.32, 0.06);
    }
  }
  albedo *= bevel;
  // wet darkening (porous) + glossier response
  albedo *= mix(1.0, 0.72, wet * (1.0 - metal));
  // damp film stays slightly blurry; only standing water (and wet steel) approach mirror roughness
  if (asphaltTop && !scorched) rough = mix(0.34, 0.09, wet);
  else if (m != 4u) rough = mix(rough, metal > 0.5 ? 0.16 : 0.08, wet * wet);
  float emisOut = cinder ? 1.6 : emissive * (vKind == 2u ? 0.28 : 1.0);
  if (vKind == 3u && m == 33u) emisOut = 0.2 + 8.0 * vAo;
  if (worldVoxel && m == 26u) emisOut *= 0.38;
  float kindFlag = (vKind != 0u ? 16.0 : 0.0) + (vKind == 2u ? 32.0 : 0.0);
  oAlbedo = vec4(sqrt(clamp(albedo, vec3(0.0), vec3(1.0))), vAo);
  vec2 ripple = asphaltTop ? (road.ba - 0.5) * vec2(0.032, 0.065) : vec2(0.0);
  oNormal = vec4(normalize(vWorldNormal + microNormal * (1.0 - 0.90 * wet) + vec3(ripple.x, 0.0, ripple.y)), emisOut + kindFlag);
  oMaterial = vec4(float(cinder ? 33 : mi) / 255.0, rough, metal, wet);
  oMotion = vec4(0.0);
  if (!worldVoxel && vKind != 6u) {
    vec2 previousUv = vPreviousClip.xy / max(1e-5, vPreviousClip.w) * 0.5 + 0.5 - frame.jitter.zw * vec2(1.0, -1.0);
    vec2 currentUv = gl_FragCoord.xy * frame.resolution.zw - frame.jitter.xy * vec2(1.0, -1.0);
    oMotion = vec4(previousUv - currentUv, vPreviousClip.w, 1.0);
  }
}
`;
}

export function shadowVertexShader(o: GlslOptions, entity: boolean): string {
  return /* glsl */ `${glslHeader(o)}${GLSL_FRAME}${DECODE_CORNER}
layout(location = 0) in uvec2 aPacked;
${entity ? 'uniform int uEntity;' : ''}
void main() {
  vec3 c = decodeCorner(aPacked.x);
  vec3 wp = ${entity ? '(entityMat(uEntity, 4) * vec4(c, 1.0)).xyz' : 'streetCorner(c, aPacked.y)'};
  gl_Position = frame.sunViewProj * vec4(wp, 1.0);
}
`;
}

export function depthOnlyFragmentShader(o: GlslOptions): string {
  return `${glslHeader(o)}
void main() {}
`;
}

export function fullscreenVertexShader(o: GlslOptions): string {
  return `${glslHeader(o)}
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(p, 0.0, 1.0);
}
`;
}

export function sunVisibilityShader(o: GlslOptions): string {
  return /* glsl */ `${glslHeader(o)}${GLSL_FRAME}${GLSL_COMMON}${GLSL_TRACE}
uniform highp sampler2D uDepth;
uniform highp sampler2D uNormal;
uniform highp sampler2D uMaterial;
out vec4 oVisibility;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float d = texelFetch(uDepth, p, 0).r;
  if (d <= 0.0) {
    oVisibility = vec4(1.0);
    return;
  }
  vec4 nw = texelFetch(uNormal, p, 0);
  vec3 wp = reconstructNdc(gl_FragCoord.xy, depthToNdc(d));
  bool entity = nw.w >= 16.0;
  int material = int(texelFetch(uMaterial, p, 0).r * 255.0 + 0.5);
  if (!entity && (material == 17 || material == 18)) {
    vec3 rd = normalize(wp - frame.camPos.xyz);
    vec3 start = wp + rd * (VOXEL + 0.005) / max(0.12, -dot(nw.xyz, rd));
    TraceHit hit = traceGrid(start, rd, 9.5, 32);
    vec3 transmitted = frame.skyHorizon.rgb * 0.13;
    if (hit.hit) {
      vec3 tint = material == 18 ? vec3(0.54, 0.37, 0.22) : vec3(0.22, 0.24, 0.26);
      float facing = clamp(0.52 + 0.22 * hit.normal.y - 0.27 * dot(hit.normal, rd), 0.18, 1.0);
      vec4 light = frame.sunViewProj * vec4(start + rd * hit.t + hit.normal * 0.10, 1.0);
      float reference = light.z - 0.00010;
#if !DEPTH_ZERO_TO_ONE
      reference = reference * 0.5 + 0.5;
#endif
      float sun = textureLod(uShadowMap, vec3(light.xy * 0.5 + 0.5, reference), 0.0);
      vec3 direct = frame.sunColor.rgb * (sun * max(0.0, dot(hit.normal, frame.sunDir.xyz)) * frame.sunDir.w * 0.45);
      transmitted = hit.albedo * (tint * facing / (1.0 + hit.t * 0.27) + direct) + tint * 0.015;
    }
    oVisibility = vec4(0.0, sqrt(transmitted));
    return;
  }
  vec4 c = frame.sunViewProj * vec4(wp + nw.xyz * (entity ? 0.05 : 0.14), 1.0);
  float ref = c.z - 0.00010;
#if !DEPTH_ZERO_TO_ONE
  ref = ref * 0.5 + 0.5;
#endif
  float lit = textureLod(uShadowMap, vec3(c.xy * 0.5 + 0.5, ref), 0.0);
  oVisibility = vec4(dot(nw.xyz, frame.sunDir.xyz) > 0.0 ? lit : 0.0);
}
`;
}

export function indirectShader(o: GlslOptions, budget: IndirectBudget): string {
  return /* glsl */ `${glslHeader(o)}${GLSL_FRAME}${GLSL_COMMON}${GLSL_TRACE}
uniform highp sampler2D uDepth;
uniform highp sampler2D uNormal;
uniform highp sampler2D uMaterial;
uniform highp sampler2D uGiPrev;
uniform highp sampler2D uReflPrev;
uniform highp sampler2D uDistPrev;
layout(location = 0) out vec4 oGi;
layout(location = 1) out vec4 oRefl;
layout(location = 2) out vec4 oDist;

vec3 cosineSample(vec3 n, float u1, float u2) {
  float r = sqrt(u1);
  float phi = 2.0 * PI * u2;
  vec3 t = abs(n.x) > 0.5 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 b1 = normalize(cross(n, t));
  vec3 b2 = cross(n, b1);
  return normalize(b1 * (r * cos(phi)) + b2 * (r * sin(phi)) + n * sqrt(max(0.0, 1.0 - u1)));
}

vec3 ggxSample(vec3 n, float rough, float u1, float u2) {
  float a = rough * rough;
  float phi = 2.0 * PI * u1;
  float cosT = sqrt((1.0 - u2) / (1.0 + (a * a - 1.0) * u2));
  float sinT = sqrt(1.0 - cosT * cosT);
  vec3 t = abs(n.x) > 0.5 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 b1 = normalize(cross(n, t));
  vec3 b2 = cross(n, b1);
  return normalize(b1 * (sinT * cos(phi)) + b2 * (sinT * sin(phi)) + n * cosT);
}

void main() {
  ivec2 halfRes = ivec2(frame.resolution.xy) / 2;
  ivec2 q = ivec2(gl_FragCoord.xy);
  ivec2 p = q * 2;
  float d = texelFetch(uDepth, p, 0).r;
  if (d <= 0.0) {
    oGi = vec4(0.0);
    oRefl = vec4(0.0);
    oDist = vec4(-1.0);
    return;
  }
  vec4 nw = texelFetch(uNormal, p, 0);
  vec4 mt = texelFetch(uMaterial, p, 0);
  vec3 n = normalize(nw.xyz);
  bool entity = nw.w >= 16.0;
  vec3 wp = reconstructNdc(vec2(p) + 0.5, depthToNdc(d));
  vec3 ro = wp + n * (entity ? 0.035 : 0.14);
  uint frameIndex = uint(frame.frameInfo.x);
  uint rng = pcg(uint(q.x) * 1973u + uint(q.y) * 9277u + frameIndex * 26699u);

  // ---- diffuse GI: cosine rays, 1 bounce with secondary sun visibility ----
  vec3 gi = vec3(0.0);
  for (int r = 0; r < ${budget.giRays}; r++) {
    float u1 = rand(rng);
    float u2 = rand(rng);
    vec3 dir = cosineSample(n, u1, u2);
    TraceHit h = traceScene(ro, dir, 10.0, ${budget.giIterations}, RAY_SECONDARY);
    if (h.hit) gi += hitRadiance(h, ro, dir, ${budget.secondaryShadowIterations});
    else gi += skyRadiance(dir, false) * (dir.y < 0.0 ? 0.55 : 1.0);
  }
  gi /= ${budget.giRays}.0;

  // ---- glossy reflections for wet / metal / glass surfaces ----
  float rough = mt.g;
  float metal = mt.b;
  float wet = mt.a;
  vec3 refl = vec3(0.0);
  float reflectionDistance = 0.0;
  vec3 V = normalize(frame.camPos.xyz - wp);
  bool wantsRefl = rough < 0.35 || wet > 0.25;
  if (wantsRefl) {
    float u1 = rand(rng);
    float u2 = rand(rng);
    vec3 hn = ggxSample(n, max(rough, 0.08), u1, 0.74 * u2);
    vec3 R = reflect(-V, hn);
    if (dot(R, n) < 0.0) R = reflect(R, n);
    TraceHit h = traceScene(ro, R, rough > 0.25 ? 64.0 : 150.0, ${budget.reflectionIterations}, RAY_SECONDARY);
    if (h.hit) {
      float air = 1.0 - exp(-h.t * frame.fogColor.w * 0.86);
      refl = mix(hitRadiance(h, ro, R, ${budget.secondaryShadowIterations}), frame.fogColor.rgb, air);
    }
    else refl = skyRadiance(R, true);
    refl = min(refl, vec3(6.0));
    reflectionDistance = h.t;
  }

  // ---- temporal accumulation with reprojection (GL window space: v grows upward) ----
  float dist = length(wp - frame.camPos.xyz);
  vec4 prevClip = frame.prevViewProj * vec4(wp, 1.0);
  vec4 histGi = vec4(0.0);
  vec4 histRefl = vec4(0.0);
  if (prevClip.w > 0.0) {
    vec2 puv = prevClip.xy / prevClip.w * 0.5 + 0.5;
    ivec2 pq = ivec2(floor(puv * vec2(halfRes) + 0.25));
    if (all(greaterThanEqual(pq, ivec2(0))) && all(lessThan(pq, halfRes))) {
      float pd = texelFetch(uDistPrev, pq, 0).r;
      float expected = length(wp - frame.prevCamPos.xyz);
      if (pd > 0.0 && abs(pd - expected) < expected * 0.03 + 0.05) {
        histGi = texelFetch(uGiPrev, pq, 0);

      }
    }
  }
  if (wantsRefl) {
    vec3 virtualPoint = wp - V * reflectionDistance;
    vec4 reflected = frame.prevViewProj * vec4(virtualPoint, 1.0);
    vec2 uv = reflected.xy / max(1e-6, reflected.w) * 0.5 + 0.5;
    ivec2 qPrev = ivec2(floor(uv * vec2(halfRes) + 0.25));
    if (reflected.w > 0.0 && all(greaterThanEqual(qPrev, ivec2(0))) && all(lessThan(qPrev, halfRes))) {
      float priorDepth = texelFetch(uDistPrev, qPrev, 0).g;
      float expected = length(virtualPoint - frame.prevCamPos.xyz);
      if (priorDepth > 0.0 && abs(priorDepth - expected) < 0.52 * expected + 0.32) {
        histRefl = texelFetch(uReflPrev, qPrev, 0);
        histRefl.rgb = clamp(histRefl.rgb, refl - 1.2, refl + 1.2);
      }
    }
  }
  float cap = frame.ambient.w;
  float nGi = min(histGi.a + 1.0, cap);
  float nRefl = min(histRefl.a + 1.0, max(1.0, cap * 0.5));
  oGi = vec4(mix(histGi.rgb, gi, 1.0 / nGi), nGi);
  oRefl = vec4(mix(histRefl.rgb, refl, 1.0 / nRefl), nRefl);
  oDist = vec4(dist, wantsRefl ? min(dist + reflectionDistance, 60000.0) : 0.0, 0.0, 0.0);
}
`;
}

export function compositeShader(o: GlslOptions): string {
  return /* glsl */ `${glslHeader(o)}${GLSL_FRAME}${GLSL_COMMON}
uniform highp sampler2D uDepth;
uniform highp sampler2D uNormal;
uniform highp sampler2D uMaterial;
uniform highp sampler2D uAlbedo;
uniform highp sampler2D uSunVis;
uniform highp sampler2D uGi;
uniform highp sampler2D uRefl;
uniform highp sampler2DShadow uShadowMap;
uniform highp sampler3D uTurbulence;
out vec4 oColor;

// Depth/normal-aware upsample of a half-res signal using a 3x3 footprint.
vec3 upsample(highp sampler2D tex, ivec2 p, float depthC, vec3 nC, bool wide) {
  ivec2 halfRes = ivec2(frame.resolution.xy) / 2;
  ivec2 base = p / 2;
  vec3 sum = vec3(0.0);
  float wsum = 0.0;
  float zc = 1.0 / max(depthC, 1e-7);
  int r = 1;
  for (int j = -r; j <= r; j++) {
    for (int i = -r; i <= r; i++) {
      ivec2 q = clamp(base + ivec2(i, j), ivec2(0), halfRes - ivec2(1));
      vec4 s = texelFetch(tex, q, 0);
      if (s.a <= 0.0) continue;
      float dq = depthToNdc(texelFetch(uDepth, q * 2, 0).r);
      vec3 nq = texelFetch(uNormal, q * 2, 0).xyz;
      float zq = 1.0 / max(dq, 1e-7);
      float wd = exp(-abs(zq - zc) / (zc * 0.02 + 0.02));
      float wn = pow(max(dot(nq, nC), 0.0), 16.0);
      vec2 off = vec2(q * 2 - p);
      float ws = exp(-dot(off, off) / (wide ? 7.0 : 6.0));
      float w = wd * wn * ws * min(s.a, 8.0) + 1e-6 * wd;
      sum += s.rgb * w;
      wsum += w;
    }
  }
  return wsum > 0.0 ? sum / wsum : vec3(0.0);
}

vec3 fresnelSchlick(float cosT, vec3 f0, float rough) {
  return f0 + (max(vec3(1.0 - rough), f0) - f0) * pow(clamp(1.0 - cosT, 0.0, 1.0), 5.0);
}

float ggxSpec(vec3 n, vec3 v, vec3 l, float rough) {
  vec3 h = normalize(v + l);
  float a = max(rough * rough, 0.002);
  float ndh = max(dot(n, h), 0.0);
  float dd = ndh * ndh * (a * a - 1.0) + 1.0;
  float d = a * a / (PI * dd * dd);
  float ndl = max(dot(n, l), 0.0);
  float ndv = max(dot(n, v), 0.001);
  float k = a * 0.5;
  float g = ndl / (ndl * (1.0 - k) + k) * ndv / (ndv * (1.0 - k) + k);
  return d * g / (4.0 * ndv + 0.001);
}

float hgPhase(float cosT, float g) {
  float g2 = g * g;
  return (1.0 - g2) / (4.0 * PI * pow(1.0 + g2 - 2.0 * g * cosT, 1.5));
}

float fogDensity(vec3 p) {
  float marine = (1.0 - smoothstep(-88.0, 30.0, p.z)) * smoothstep(10.0, 78.0, length(p - frame.camPos.xyz));
  return frame.fogColor.a * exp(-max(p.y, 0.0) * frame.fogParams.x) * (0.60 + 2.45 * marine);
}

float shadowLit(vec3 p) {
  vec4 c = frame.sunViewProj * vec4(p, 1.0);
  vec2 uv = c.xy * 0.5 + 0.5;
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0))) || c.z > 1.0 || c.z < 0.0) return 1.0;
#if DEPTH_ZERO_TO_ONE
  float ref = c.z - 0.0015;
#else
  float ref = (c.z - 0.0015) * 0.5 + 0.5;
#endif
  return textureLod(uShadowMap, vec3(uv, ref), 0.0);
}

// Far field beyond the voxel slice: East Bay hills + distant suspension bridge silhouette.
vec3 farField(vec3 ro, vec3 rd, vec3 col) {
  vec3 c = col;
  vec3 haze = frame.fogColor.rgb;
  if (rd.y < 0.46 && rd.z < -0.001) {
    float th = (-5200.0 - ro.z) / rd.z;
    if (th > 0.0) {
      vec3 hp = ro + rd * th;
      float ridge = 90.0 + 110.0 * fbm3(vec3(hp.x * 0.0012, 0.0, 3.0)) + 60.0 * fbm3(vec3(hp.x * 0.004, 1.0, 7.0));
      if (hp.y < ridge && hp.y > -2.0) c = mix(haze * 0.92, c, 0.42);
    }
    // Perspective intersection with a distant bridge crossing the bay obliquely.
    // Tower legs, cross bracing, deck truss, hangers and parabolic main cables
    // remain fixed in world coordinates as the camera travels downhill.
    float denominator = rd.z - 0.76 * rd.x;
    float tb = (-660.0 - ro.z + 0.76 * ro.x) / min(-0.001, denominator);
    if (denominator < -0.01 && tb > 0.0) {
      vec3 bp = ro + rd * tb;
      float x = bp.x;
      float y = bp.y;
      if (x > -165.0 && x < 465.0 && y > 0.0 && y < 185.0) {
        float span = (x + 16.0) / 118.0;
        float along = fract(span);
        float tower = abs(fract(span + 0.5) - 0.5) * 118.0;
        float cable = 111.0 + 69.0 * (2.0 * along - 1.0) * (2.0 * along - 1.0);
        float rung = abs(fract(y / 24.0) - 0.5);
        float truss = abs(fract(x / 9.5) - 0.5);
        float deck = abs(y - 97.0);
        bool towerLeg = tower > 6.1 && tower < 10.0;
        bool brace = tower < 7.5 && (abs(tower - abs(rung - 0.25) * 30.0) < 1.28 || rung < 0.044);
        bool wires = abs(y - cable) < 1.55 || (y < cable && y > 97.0 && truss < 0.065);
        bool girder = deck < 5.0 && (deck > 1.5 || abs(truss * 16.0 - 4.0 - (y - 97.0)) < 1.8);
        if (towerLeg || brace || wires || girder) {
          float extinction = exp(-tb * frame.fogColor.a * 0.68);
          c = mix(haze * 1.26, vec3(0.13, 0.13, 0.12), extinction);
        }
      }
    }
  }
  return c;
}

// Blackbody (Planck locus approximation, warm range only: 900-3200 K) -> linear RGB.
vec3 blackbody(float tempK) {
  float t = clamp(tempK, 900.0, 3200.0) / 100.0;
  float r = 1.0;
  float g = clamp(0.39 * log(t) - 0.634, 0.0, 1.0);
  float b = clamp(0.543 * log(max(t - 10.0, 0.001)) - 1.196, 0.0, 1.0) * 0.6;
  vec3 c = srgbToLinear(vec3(r, g, min(b, g * 0.8)));
  float lum = pow(t / 32.0, 4.0);
  return c * lum;
}

float smokeCarve(vec3 p) {
  float k = 1.0;
  for (int i = 0; i < ${C.maxSmokeCarves}; i++) {
    vec4 a = frame.smokeCarves[i * 2];
    vec4 b = frame.smokeCarves[i * 2 + 1];
    if (a.w <= 0.0) continue;
    vec3 ab = b.xyz - a.xyz;
    float t = clamp(dot(p - a.xyz, ab) / max(dot(ab, ab), 1e-4), 0.0, 1.0);
    float d = length(p - a.xyz - ab * t);
    k *= mix(1.0, smoothstep(a.w * 0.55, a.w, d), b.w);
  }
  return k;
}

// Fireball + soot + dust volumes. Returns premultiplied (rgb, transmittance).
// Encoding: intensity >= 0 is a fireball (heat scale); intensity < 0 is a cold dust/plaster haze
// whose density scale is -intensity (no emission, lit only where the sun shadow map is open, so
// sunbeams through blast holes read as shafts inside the volume).
vec4 explosions(vec3 ro, vec3 rd, float maxT, float jitter) {
  vec3 acc = vec3(0.0);
  float trans = 1.0;
  int count = int(frame.frameInfo.z);
  vec3 sunE = frame.sunColor.rgb * frame.sunDir.w;
  float cosSun = dot(rd, frame.sunDir.xyz);
  for (int e = 0; e < count; e++) {
    vec4 a = frame.explosions[e * 2];
    vec4 b = frame.explosions[e * 2 + 1];
    vec3 center = a.xyz;
    float R = a.w;
    float age = b.x;
    float seed = b.y;
    bool dustMode = b.z < 0.0;
    float heatScale = max(b.z, 0.0);
    float densScale = dustMode ? -b.z : 1.0;
    float smoke = b.w;
    float outer = R * 1.25;
    vec3 oc = ro - center;
    float bq = dot(oc, rd);
    float cq = dot(oc, oc) - outer * outer;
    float disc = bq * bq - cq;
    if (disc <= 0.0) continue;
    float sq = sqrt(disc);
    float t0 = max(-bq - sq, 0.0);
    float t1 = min(-bq + sq, maxT);
    if (t1 <= t0) continue;
    int steps = int(frame.quality.z);
    float dt = (t1 - t0) / float(steps);
    float t = t0 + dt * (0.25 + 0.5 * jitter);
    // forward-scattering lobe for fine dust, near-isotropic for thick soot
    float lobe = dustMode ? 0.35 + hgPhase(cosSun, 0.6) * 4.0 * PI * 0.65 : 0.55 + 0.45 * hgPhase(cosSun, 0.35) * 4.0 * PI;
    for (int s = 0; s < steps; s++) {
      vec3 p = ro + rd * t;
      vec3 lp = (p - center) / R;
      vec3 rise = vec3(0.0, age * 0.91, 0.0);
      vec3 phase = vec3(seed * 0.121, seed * 0.547, seed * 0.337);
      vec4 flow = textureLod(uTurbulence, lp * 0.113 + phase - rise * 0.16, 0.0);
      vec3 folded = lp + (flow.rgb - 0.5) * 0.31;
      vec4 cells = textureLod(uTurbulence, folded * 0.40 - rise * 0.23 + phase.yzx, 0.0);
      vec4 eddy = textureLod(uTurbulence, folded.zxy * 0.89 - rise.yzx + phase.zxy, 0.0);
      float r = length(folded);
      float billow = (0.49 - cells.b) * 0.83 + (0.46 - eddy.b) * 0.31;
      float erosion = (cells.r - 0.5) * 0.19 + (eddy.g - 0.5) * 0.125;
      float shell = 0.84 - r + billow + erosion;
      float density = (dustMode ? max(0.0, 1.0 - r * r) : smoothstep(-0.09, 0.12, shell) * (1.0 - smoothstep(0.28, 0.97, age))) * smokeCarve(p) * densScale;
      if (density > 0.0005) {
        float core = 0.92 - r * 0.78 + billow * 0.92 + (flow.g - 0.5) * 0.38;
        float tongues = (cells.g - 0.5) * 0.58 + (eddy.r - 0.5) * 0.55 + (0.16 - cells.a) * 0.75;
        float heat = clamp((core + tongues) * pow(1.0 - age, 2.7) * heatScale, 0.0, 1.65);
        vec3 emission = blackbody(900.0 + 2060.0 * heat) * (heat * heat * 9.0) * vec3(1.0, 0.76, 0.65);
        float shadow = shadowLit(p);
        float shade = clamp(dot(normalize(folded + vec3(0.0001)), frame.sunDir.xyz) * 0.5 + 0.5, 0.0, 1.0);
        vec3 soot = dustMode ? vec3(0.62, 0.55, 0.46)
          : mix(vec3(0.047, 0.040, 0.039), vec3(0.30, 0.255, 0.215), smoothstep(0.15, 0.7, age));
        vec3 light = frame.ambient.rgb * 0.60 + sunE * (0.2 + 0.8 * shadow) * lobe * shade * 0.38;
        vec3 scatter = soot * light * (0.44 + 0.96 * cells.r);
        float sigma = density * (3.2 + 5.4 * smoke) * (1.0 - 0.46 * heat) / R;
        float stepT = exp(-sigma * dt);
        acc += trans * (1.0 - stepT) * (scatter + emission);
        trans *= stepT;
        if (trans < 0.008) break;
      }
      t += dt;
    }
  }
  return vec4(acc, trans);
}

void main() {
  vec2 fc = gl_FragCoord.xy;
  ivec2 p = ivec2(fc);
  float depth = texelFetch(uDepth, p, 0).r;
  vec3 cam = frame.camPos.xyz;
  vec3 farP = reconstructNdc(fc, 1e-6);
  vec3 rd = normalize(farP - cam);
  float ign = fract(52.9829189 * fract(dot(fc, vec2(0.06711056, 0.00583715))) + float(uint(frame.frameInfo.x) % 64u) * 0.618034);
  vec3 color;
  float dist;
  bool sky = depth <= 0.0;
  if (sky) {
    color = farField(cam, rd, skyRadiance(rd, true));
    dist = 2000.0;
  } else {
    float ndcZ = depthToNdc(depth);
    vec3 wp = reconstructNdc(fc, ndcZ);
    dist = length(wp - cam);
    vec4 ga = texelFetch(uAlbedo, p, 0);
    vec4 gn = texelFetch(uNormal, p, 0);
    vec4 gm = texelFetch(uMaterial, p, 0);
    vec3 albedo = ga.rgb * ga.rgb;
    float ao = ga.a;
    vec3 n = normalize(gn.xyz);
    float flags = gn.w;
    float emisScale = flags - floor(flags / 16.0) * 16.0;
    int mat = int(gm.r * 255.0 + 0.5);
    float rough = gm.g;
    float metal = gm.b;
    float wet = gm.a;
    vec3 V = -rd;
    vec3 L = frame.sunDir.xyz;
    vec4 visibility = texelFetch(uSunVis, p, 0);
    float sunVis = visibility.r;
    vec3 openShade = mix(frame.ambient.rgb, frame.skyZenith.rgb, n.y * 0.5 + 0.5);
    vec3 gi = mix(upsample(uGi, p, ndcZ, n, true), openShade, 0.18) * frame.fogParams.z;
    float ndl = max(dot(n, L), 0.0);
    vec3 sunE = frame.sunColor.rgb * frame.sunDir.w;
    vec3 f0 = mix(vec3(mix(0.04, 0.021, wet)), albedo, metal);
    float ndv = clamp(dot(n, V), 0.0, 1.0);
    vec3 F = fresnelSchlick(ndv, f0, rough);
    vec3 kd = (1.0 - metal) * (1.0 - F * 0.5);
    float aoTerm = mix(0.55, 1.0, ao);
    vec3 c = albedo * kd * (sunE * ndl * sunVis + gi * aoTerm);
    if (flags < 16.0 && (mat == 17 || mat == 18)) {
      c = c * 0.12 + visibility.gba * visibility.gba * (1.0 - F) * aoTerm;
    }
    c += sunE * ggxSpec(n, V, L, max(rough, 0.04)) * ndl * sunVis * F;
    if (rough < 0.35 || wet > 0.25) {
      vec3 refl = upsample(uRefl, p, ndcZ, n, false);
      bool asphalt = mat == 1 || mat == 2 || mat == 5;
      float standing = asphalt ? smoothstep(0.52, 0.92, wet) : 0.0;
      float coverage = asphalt ? mix(0.28, 1.0, wet) : 1.0;
      float broad = asphalt ? 0.48 - wet * 0.44 : 0.0;
      float film = 0.021 + 0.979 * pow(clamp(1.0 - ndv, 0.0, 1.0), 5.0);
      c = c * (1.0 - 0.30 * standing) + mix(refl, frame.skyHorizon.rgb, broad) * mix(F, vec3(film), standing)
        * frame.fogParams.w * mix(1.0, aoTerm, rough) * coverage;
      if (asphalt) {
        float aggregate = clamp(dot(albedo, vec3(0.2126, 0.7152, 0.0722)) * 17.5, 0.30, 1.75);
        float exposure = clamp(dot(gi, vec3(0.2126, 0.7152, 0.0722)) / max(0.05, dot(frame.skyZenith.rgb, vec3(0.2126, 0.7152, 0.0722))), 0.1, 1.2);
        c += frame.skyHorizon.rgb * (0.072 + 0.100 * wet) * exposure * aggregate * (1.0 - 0.61 * standing);
      }
      if (mat == 4) c += albedo * frame.skyHorizon.rgb * 0.28;
    } else if (metal > 0.5) {
      c += F * (gi * 0.65 + openShade * 0.35) * aoTerm;
    } else {
      c += gi * F * 0.5 * aoTerm;
    }
    if (flags >= 48.0 && mat < 35) {
      float rim = 0.06 + 0.62 * max(n.y, 0.0) + 0.30 * pow(1.0 - ndv, 3.0);
      c += albedo * frame.skyHorizon.rgb * rim * aoTerm;
      float specularSky = smoothstep(0.20, 0.92, reflect(-V, n).y);
      c += frame.skyHorizon.rgb * metal * specularSky * (0.08 + 0.22 * dot(albedo, vec3(0.2126, 0.7152, 0.0722)));
    }
    if (mat == 27 || mat == 28) c += albedo * sunE * 0.16 * (0.25 + max(n.y, 0.0));
    if (mat == 24 || mat == 39 || mat == 25) {
      float clearcoat = 0.045 + 0.17 * pow(1.0 - ndv, 3.0);
      c += frame.skyHorizon.rgb * clearcoat * (0.14 + 0.86 * max(n.y, 0.0));
    }
    vec3 pe = palette.entries[(mat & 63) * 3 + 1].rgb;
    c += pe * emisScale * 2.2;
    // Fireball light on surfaces: active fireballs act as unshadowed blackbody point lights with a
    // soft wrap, so facades, debris and the street pick up the warm blast glow.
    int exCount = int(frame.frameInfo.z);
    for (int e = 0; e < exCount; e++) {
      vec4 ea = frame.explosions[e * 2];
      vec4 eb = frame.explosions[e * 2 + 1];
      if (eb.z <= 0.0) continue;
      float heat = pow(max(1.0 - eb.x, 0.0), 1.6) * eb.z;
      if (heat < 0.02) continue;
      vec3 toL = ea.xyz - wp;
      float d2 = dot(toL, toL);
      vec3 Ld = toL * inversesqrt(max(d2, 1e-4));
      float R = ea.w;
      float wrap = max(dot(n, Ld) * 0.8 + 0.2, 0.0);
      vec3 fireCol = blackbody(950.0 + 1880.0 * min(heat, 1.0));
      float angle = R * R / (d2 + R * R);
      vec3 source = fireCol * heat * angle;
      c += albedo * kd * source * wrap * 5.0;
      if (wet > 0.1) {
        float alignment = 1.0 - dot(reflect(-V, n), Ld);
        c += source * F * wet * exp2(-2.8 * alignment / (angle + rough * rough)) * 9.0;
      }
    }
    if (mat == 40) {
      float distanceBeyondVolume = max(0.0, dist - 195.0);
      c = mix(frame.fogColor.rgb, c, exp(-distanceBeyondVolume * frame.fogColor.a * 0.82));
    } else if (mat == 34) {
      c = mix(c, frame.fogColor.rgb * 0.72, smoothstep(115.0, 290.0, dist));
    }
    color = c;
  }

  // ---- volumetric sun shafts through the sun shadow map + height fog ----
  float marchLen = min(dist, 190.0);
  const int steps = 12;
  float ds = marchLen / float(steps);
  float trans = 1.0;
  vec3 inscatter = vec3(0.0);
  float cosT = dot(rd, frame.sunDir.xyz);
  float phase = hgPhase(cosT, 0.62) * 4.0 * PI * 0.35 + 0.65;
  vec3 sunE = frame.sunColor.rgb * frame.sunDir.w;
  vec3 ambientFog = frame.fogColor.rgb * 0.6 + min(vec3(3.0), skyRadiance(rd, true)) * 0.22;
  for (int s = 0; s < steps; s++) {
    float t = (float(s) + ign) * ds;
    vec3 x = cam + rd * t;
    float dens = fogDensity(x);
    float lit = shadowLit(x);
    float stepT = exp(-dens * ds);
    vec3 src = sunE * phase * lit * frame.fogParams.y * 0.075 + ambientFog;
    inscatter += trans * (1.0 - stepT) * src;
    trans *= stepT;
  }
  if (dist > marchLen) {
    float rest = min(dist, 3000.0) - marchLen;
    float avgDens = fogDensity(cam + rd * (marchLen + rest * 0.3)) * 0.85;
    float restT = exp(-avgDens * rest);
    vec3 src = ambientFog + sunE * phase * frame.fogParams.y * 0.035;
    inscatter += trans * (1.0 - restT) * src;
    trans *= restT;
  }
  if (sky) {
    trans = mix(1.0, trans, 0.35);
    inscatter *= 0.35;
  }
  color = color * trans + inscatter;

  // ---- blackbody fireballs, soot and dust ----
  vec4 ex = explosions(cam, rd, sky ? 4000.0 : dist, ign);
  color = color * ex.a + ex.rgb;
  oColor = vec4(color, mix(smoothstep(1.7, 6.0, dot(color, vec3(0.2126, 0.7152, 0.0722))) * 0.75, 0.15, 1.0 - ex.a));
}
`;
}

export type PostVariant = 'threshold' | 'downsample' | 'upsample' | 'post';

export function postShader(o: GlslOptions, variant: PostVariant): string {
  const head = `${glslHeader(o)}${GLSL_FRAME}
uniform highp sampler2D uSource;
uniform highp sampler2D uBloom;
out vec4 oColor;
`;
  switch (variant) {
    case 'downsample':
      return /* glsl */ `${head}
void main() {
  vec2 dims = vec2(textureSize(uSource, 0));
  vec2 uv = gl_FragCoord.xy * 2.0 / dims;
  vec2 o = 1.0 / dims;
  vec3 c = textureLod(uSource, uv, 0.0).rgb * 0.5;
  c += textureLod(uSource, uv + vec2(o.x, o.y), 0.0).rgb * 0.125;
  c += textureLod(uSource, uv + vec2(-o.x, o.y), 0.0).rgb * 0.125;
  c += textureLod(uSource, uv + vec2(o.x, -o.y), 0.0).rgb * 0.125;
  c += textureLod(uSource, uv + vec2(-o.x, -o.y), 0.0).rgb * 0.125;
  oColor = vec4(c, 1.0);
}
`;
    case 'threshold':
      return /* glsl */ `${head}
void main() {
  vec2 dims = vec2(textureSize(uSource, 0));
  vec2 uv = gl_FragCoord.xy * 2.0 / dims;
  vec3 c = textureLod(uSource, uv, 0.0).rgb * frame.sunColor.w;
  float l = max(max(c.r, c.g), c.b);
  float k = max(l - 1.1, 0.0) / max(l, 1e-4);
  oColor = vec4(min(c * k, vec3(40.0)), 1.0);
}
`;
    case 'upsample':
      return /* glsl */ `${head}
void main() {
  vec2 dims = vec2(textureSize(uSource, 0));
  vec2 uv = gl_FragCoord.xy / (dims * 2.0);
  vec2 o = 1.0 / dims;
  vec3 c = textureLod(uSource, uv, 0.0).rgb * 0.4;
  c += textureLod(uSource, uv + vec2(o.x, 0.0), 0.0).rgb * 0.15;
  c += textureLod(uSource, uv - vec2(o.x, 0.0), 0.0).rgb * 0.15;
  c += textureLod(uSource, uv + vec2(0.0, o.y), 0.0).rgb * 0.15;
  c += textureLod(uSource, uv - vec2(0.0, o.y), 0.0).rgb * 0.15;
  oColor = vec4(c, 0.6);
}
`;
    case 'post':
      return /* glsl */ `${head}
vec3 displayMap(vec3 hdr) {
  vec3 balanced = max(hdr * (vec3(1.0) + frame.grade.z * vec3(0.095, 0.0, -0.095)), vec3(0.0));
  float y = max(1e-6, dot(balanced, vec3(0.2126, 0.7152, 0.0722)));
  vec3 rgb = mix(vec3(y), balanced, frame.grade.y) * exp2(log2(y / 0.18) * (frame.grade.x - 1.0));
  float peak = max(max(rgb.r, rgb.g), max(rgb.b, 1e-6));
  float mapped = 1.0 - exp2(-1.40 * peak / (1.0 + 0.16 * peak));
  vec3 display = rgb * (mapped / peak);
  vec3 c = mix(display, vec3(mapped), 0.9 * smoothstep(0.72, 1.0, mapped));
  return mix(1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, 12.92 * c, lessThanEqual(c, vec3(0.0031308)));
}
void main() {
  vec2 fc = gl_FragCoord.xy;
  ivec2 p = ivec2(fc);
  vec2 res = frame.outputSize.xy;
  vec2 uv = fc / res;
  vec3 c = texelFetch(uSource, p, 0).rgb * frame.sunColor.w;
  vec3 bloom = textureLod(uBloom, uv, 0.0).rgb;
  float vd = length((uv - 0.5) * vec2(res.x / res.y, 1.0));
  c = displayMap((c + bloom * 0.045) * (1.0 - frame.grade.w * smoothstep(0.45, 1.25, vd)));
  float dither = (fract(52.9829189 * fract(dot(fc, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
  oColor = vec4(c + dither, 1.0);
}
`;
  }
}
