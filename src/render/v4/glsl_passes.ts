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
import { ENTITY_FLAG_ARCHITECTURAL, SHADER_CONSTANTS as C, f } from './shader_constants';
import {
  ARCHITECTURAL_ALPHA, ARCHITECTURAL_KIND, FACADE_CELL_M, FACADE_FINISH_GLSL, PANE_INTERIOR_GLSL,
} from './architectural_shading';
import { CANOPY_LIGHT_GLSL, TREE_SURFACE_GLSL } from './tree_shading';
import { PLANE_BARK_MATERIAL } from '../../voxel/materials';
import {
  CYBERCAB_BODY_SECTION, CYBERCAB_FRONT_AXLE_Z_M, CYBERCAB_LENGTH_M, CYBERCAB_PROFILE_SPACING_M, CYBERCAB_REAR_AXLE_Z_M,
  CYBERCAB_SHADING_PROFILE, CYBERCAB_WHEEL_RADIUS_M, CYBERCAB_WIDTH_M,
} from '../../voxel/assets_cybercab';
import { GLSL_COMMON, GLSL_FRAME, GLSL_TRACE, glslHeader, type GlslOptions } from './glsl_common';
import { farFieldSource } from './bay_bridge';
import { STREET, streetFieldSource } from './street_markings';

/** The WebGPU path's Cybercab body normal (CYBERCAB_NORMAL_WGSL in wgsl.ts) for the fallback. */
const CYBERCAB_NORMAL_GLSL = /* glsl */ `
const vec4 CAR_PROFILE[${CYBERCAB_SHADING_PROFILE.length}] = vec4[${CYBERCAB_SHADING_PROFILE.length}](
  ${CYBERCAB_SHADING_PROFILE.map((row) => `vec4(${row.map(f).join(', ')})`).join(',\n  ')});

vec3 carBodyNormal(float x, float y, float z) {
  float rearOffset = z - ${f(CYBERCAB_REAR_AXLE_Z_M)};
  float frontOffset = z - ${f(CYBERCAB_FRONT_AXLE_Z_M)};
  float axleOffset = abs(frontOffset) < abs(rearOffset) ? frontOffset : rearOffset;
  float ax = abs(x);
  float side = x >= 0.0 ? 1.0 : -1.0;
  float above = max(y - ${f(CYBERCAB_WHEEL_RADIUS_M)}, 0.0);
  if (ax > 0.6 && axleOffset * axleOffset + above * above < ${f((CYBERCAB_BODY_SECTION.archRadius + 0.03) ** 2)}) { return vec3(0.0); }

  float station = clamp(z / ${f(CYBERCAB_PROFILE_SPACING_M)}, 0.0, ${f(CYBERCAB_SHADING_PROFILE.length - 1.001)});
  int index = int(station);
  // x roof height, y roof slope, z lateral crown, w beltline
  vec4 profile = mix(CAR_PROFILE[index], CAR_PROFILE[index + 1], station - float(index));

  // Roof, hood and glazing.
  float across = clamp(ax / ${f(CYBERCAB_BODY_SECTION.flareHalfWidth)}, 0.0001, 1.0);
  float roofSlack = profile.x - profile.z * pow(across, 2.4) - y;
  vec3 roofNormal = normalize(vec3(side * profile.z * 2.4 * pow(across, 1.4) / ${f(CYBERCAB_BODY_SECTION.flareHalfWidth)}, 1.0, -profile.y));

  // Body side: arch flare, convex door section and tumblehome.
  float t = axleOffset / ${f(CYBERCAB_BODY_SECTION.flareReach)};
  float inside = max(1.0 - t * t, 0.0);
  float fade = clamp(1.0 - (y - (profile.w - 0.12)) / 0.12, 0.0, 1.0);
  float flare = ${f(CYBERCAB_BODY_SECTION.flareHalfWidth - CYBERCAB_BODY_SECTION.midHalfWidth)} * fade;
  float width = ${f(CYBERCAB_BODY_SECTION.midHalfWidth)} + flare * inside * inside;
  float widthAlong = flare * -4.0 * t * inside / ${f(CYBERCAB_BODY_SECTION.flareReach)};
  float section = 1.0;
  float sectionUp = 0.0;
  if (y > profile.w && profile.x > profile.w) {
    float rise = max(0.05, profile.x - profile.w);
    float g = clamp((y - profile.w) / rise, 0.0001, 1.0);
    section = 0.965 * (1.0 - 0.3 * pow(g, 1.4));
    sectionUp = -0.965 * 0.42 * pow(g, 0.4) / rise;
  } else if (y < 0.6) {
    float g = (0.6 - y) / 0.45;
    section = 1.0 - 0.075 * g * g;
    sectionUp = 0.15 * g / 0.45;
  } else {
    float range = max(0.1, profile.w - 0.6);
    float g = (min(y, profile.w) - 0.6) / range;
    section = 1.0 - 0.035 * g * g;
    sectionUp = -0.07 * g / range;
  }
  float halfWidth = width * section;

  // Plan outline: blunt superelliptic nose and squarer tail.
  float end = 0.0001;
  float order = 3.0;
  float reach = 0.5;
  float facing = 1.0;
  if (z > ${f(CYBERCAB_LENGTH_M)} - 0.5) {
    end = clamp((z - (${f(CYBERCAB_LENGTH_M)} - 0.5)) / 0.5, 0.0001, 1.0);
  } else if (z < 0.26) {
    end = clamp((0.26 - z) / 0.26, 0.0001, 1.0);
    order = 4.0;
    reach = 0.26;
    facing = -1.0;
  }
  float lateral = clamp(ax / halfWidth, 0.0001, 1.2);
  float acrossPower = pow(lateral, order);
  float endPower = pow(end, order);
  vec3 planNormal = normalize(vec3(
    side * (order * pow(lateral, order - 1.0) / halfWidth + 0.001),
    -order * acrossPower * sectionUp / section,
    -order * acrossPower * widthAlong / width + facing * order * pow(end, order - 1.0) / reach));
  float planSlack = (1.0 - pow(acrossPower + endPower, 1.0 / order)) * (acrossPower * halfWidth + endPower * reach) / (acrossPower + endPower);

  float roofWeight = exp(-max(roofSlack, 0.0) / 0.035);
  float planWeight = exp(-max(planSlack, 0.0) / 0.035);
  if (roofWeight + planWeight < 0.001) { return vec3(0.0); }
  return normalize(roofNormal * roofWeight + planNormal * planWeight);
}
`;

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
vec3 faceRelief(vec2 slope, uint axis) {
  if (axis == 1u) return vec3(slope.x, 0.0, -slope.y);
  if (axis == 0u) return vec3(0.0, slope.y, slope.x);
  return vec3(slope, 0.0);
}
`;

const DECODE_CORNER = /* glsl */ `
vec3 decodeCorner(uint w0) {
  return vec3(float(w0 & 1023u), float((w0 >> 10u) & 511u), float((w0 >> 19u) & 1023u));
}
// Lay the pristine ground on the continuous street grade (see fitRoadSurface).
vec3 streetCorner(vec3 c, uint attributes) {
  vec3 p = ORIGIN + c * VOXEL;
  p.y += float(int(attributes) >> 20) * 0.001;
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
  // The street grade falls toward +x.
  vWorldNormal = normalFromId(vNormalId) + vec3(float((aPacked.y >> 10u) & 1023u) * 0.001, 0.0, 0.0);
  vPreviousClip = vec4(0.0);
  vKind = 0u;
}
`;
    case 'entity':
      return /* glsl */ `${head}${DECODE_CORNER}
${CYBERCAB_NORMAL_GLSL}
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
  float strength = (vMat == 24u || vMat == 25u || (vMat >= 35u && (vMat & 63u) != ${PLANE_BARK_MATERIAL}u)) ? 0.70 : 0.08;
  vec3 localNormal = mix(face, normalize(gradient + face * 0.75), strength);
  vWorldNormal = normalize((localToWorld * vec4(localNormal, 0.0)).xyz);
  vPreviousClip = frame.prevViewProj * (entityMat(uEntity, 11) * vec4(c, 1.0));
  vKind = (flags & 2u) != 0u ? 2u : 1u;
  if ((flags & ${ENTITY_FLAG_ARCHITECTURAL}u) != 0u) {
    // Static architecture: the lattice is in 20 cm world voxel units and the face id is in world axes.
    vec3 worldFace = normalize((localToWorld * vec4(face, 0.0)).xyz);
    vKind = ${ARCHITECTURAL_KIND}u;
    vVoxelPos = (wp - ORIGIN) / VOXEL;
    vNormalId = dominantFaceId(worldFace);
    // A side face of a 45 degree plan run (see meshBrick) takes the plane's normal while both of its
    // step families face the eye. With one family in view there is nothing to even out.
    vec3 surface = face;
    if ((aPacked.y & 0x20000000u) != 0u) {
      vec3 plane = vec3((aPacked.y & 0x40000000u) != 0u ? -1.0 : 1.0, 0.0, (aPacked.y & 0x80000000u) != 0u ? -1.0 : 1.0);
      // The plane is in the detail's local axes, so compare against the eye direction in that frame too.
      vec3 toEye = normalize((entityMat(uEntity, 0) * vec4(frame.camPos.xyz - wp, 0.0)).xyz);
      surface = mix(face, plane * 0.70710678, smoothstep(0.0, 0.1, min(plane.x * toEye.x, plane.z * toEye.z)));
    }
    vWorldNormal = normalize((localToWorld * vec4(surface, 0.0)).xyz);
  }
  uvec3 dims = texelFetch(uEntities, ivec2(8, uEntity), 0).xyz;
  float size = entityVec(uEntity, 10).w;
  if (abs(float(dims.z) * size - ${f(CYBERCAB_LENGTH_M)}) < 0.02 && abs(float(dims.x) * size - ${f(CYBERCAB_WIDTH_M)}) < 0.02) {
    uint material = vMat & 63u;
    if (material == 24u || material == 25u || material == 39u || material == 56u || material == 58u) {
      vec3 metres = c * size;
      vec3 body = carBodyNormal(metres.x - 0.5 * float(dims.x) * size, metres.y, metres.z);
      if (dot(body, body) > 0.5 && dot(body, face) > -0.2) {
        vec3 smoothed = normalize(mix(body, face, material == 25u ? 0.0 : 0.044));
        vWorldNormal = normalize((localToWorld * vec4(smoothed, 0.0)).xyz);
      }
    }
    vMat |= 128u; // tells the fragment stage this voxel belongs to a Cybercab
  }
  vMat |= flags & 0xff00u;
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
  if ((material >= 14u && material <= 16u) || material == ${PLANE_BARK_MATERIAL}u) shape = vec3(0.52, 1.6 + 1.50 * aInfo.y, 0.34);
  if (material == 17u || material == 18u) shape = vec3(0.68, 1.24, 0.08);
  if (material == 33u) shape = vec3(0.78, max(1.0, aInfo.w), 0.78);
  if (material == 42u || aInfo.w < 0.0) shape = vec3(1.0);
  if (aInfo.z < 0.0) shape = vec3(0.78, max(1.0, aInfo.w), 0.78);
  vec3 local = (c - 0.5) * aPosSize.w * shape;
  vec3 wp = aPosSize.xyz + quatRotate(aRot, local);
  gl_Position = frame.viewProj * vec4(wp, 1.0);
  vWorldPos = wp;
  vVoxelPos = c;
  vNormalId = face;
  vMat = uint(aInfo.x);
  vAo = material == 33u || material == 42u || aInfo.z < 0.0 ? aInfo.z : 1.0;
  vWorldNormal = quatRotate(aRot, n);
  vPreviousClip = frame.prevViewProj * vec4(aPreviousPosSize.xyz + quatRotate(aPreviousRot, (c - 0.5) * aPreviousPosSize.w * shape), 1.0);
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
const float PERIODS[4] = float[4](1.55, 2.6, 2.1, 3.0);
const vec2 HALF_SIZES[4] = vec2[4](vec2(0.43, 0.34), vec2(0.25, 0.27), vec2(0.22, 0.43), vec2(0.24, 0.27));
const vec3 SHADED[4] = vec3[4](vec3(0.14, 0.19, 0.26), vec3(0.62, 0.50, 0.33), vec3(0.34, 0.27, 0.19), vec3(0.30, 0.11, 0.06));
const vec3 PALE[4] = vec3[4](vec3(0.30, 0.33, 0.35), vec3(0.80, 0.73, 0.58), vec3(0.66, 0.57, 0.43), vec3(0.52, 0.27, 0.15));
void main() {
  vec3 n = vWorldNormal;
  float style = vVoxelPos.x * 4.0;
  int family = int(clamp(style, 0.0, 3.0));
  float vary = fract(style);
  float top = vVoxelPos.y;
  float course = (top - vWorldPos.y) / 3.45;
  float bay = dot(abs(n.zx), vWorldPos.xz) / (PERIODS[family] * (0.85 + 0.3 * vary));
  // The window lattice fades to its mean coverage before it becomes finer than a pixel.
  float detail = 1.0 - smoothstep(0.35, 0.8, max(fwidth(bay), fwidth(course)));
  vec2 halfSize = HALF_SIZES[family];
  vec2 panes = abs(fract(vec2(bay, course)) - 0.5);
  float pattern = (1.0 - smoothstep(halfSize.x - 0.05, halfSize.x + 0.05, panes.x))
    * (1.0 - smoothstep(halfSize.y - 0.05, halfSize.y + 0.05, panes.y));
  float opening = mix(4.0 * halfSize.x * halfSize.y, pattern, detail);
  vec3 wall = mix(SHADED[family], PALE[family], vary);
  // Upper storeys of curtain glass return more sky than those facing the street.
  float sheen = smoothstep(0.0, max(top, 1.0), vWorldPos.y);
  vec3 glass = family == 0 ? wall * (0.34 + 1.15 * sheen) : wall * 0.24;
  vec3 color = mix(wall, glass, opening);
  // Cornices catch the low sun and the ground storey sits in shade.
  color = mix(color, wall * 1.4, (1.0 - smoothstep(0.7, 1.1, top - vWorldPos.y)) * (family == 0 ? 0.3 : 0.9));
  color *= mix(0.62, 1.0, smoothstep(2.0, 7.0, vWorldPos.y)) * (0.82 + 0.18 * abs(n.x));
  if (n.y > 0.5) color = mix(vec3(0.14, 0.13, 0.12), vec3(0.36, 0.32, 0.27), vary);
  oAlbedo = vec4(sqrt(clamp(color, vec3(0.0), vec3(1.0))), 1.0);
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
${FACADE_FINISH_GLSL}
${TREE_SURFACE_GLSL}
${streetFieldSource('glsl')}
void main() {
  vec3 nl = normalFromId(vNormalId);
  ivec3 cell = ivec3(floor(vVoxelPos - nl * 0.5));
  uint m = vMat & 63u;
  // The pristine street surface takes its paving from the surveyed field, not from the 0.2 m
  // cells: roadway, granite curb and the sidewalk edge follow the loop curves exactly. Crater
  // floors lie a voxel or more below the grade and keep their cells.
  vec2 streetPoint = streetPlan(vWorldPos);
  vec2 tramNearest = vec2(1e4, 0.0);
  vec2 cabNearest = vec2(1e4, 0.0);
  float tramDistance = 1e4;
  float cabDistance = 1e4;
  float curbDistance = 1e4;
  bool paved = false;
  bool paving = m == 1u || m == 2u || m == 3u || m == 4u || m == 5u || m == 12u || m == 14u || m == 20u || m == 31u;
  if (vKind == 0u && vNormalId == 2u && paving && abs(vWorldPos.y - streetGradeY(streetPoint.x)) < 0.06) {
    tramNearest = tramOffset(streetPoint);
    cabNearest = cabOffset(streetPoint);
    tramDistance = length(tramNearest);
    cabDistance = length(cabNearest);
    curbDistance = min(min(tramDistance - ${STREET.tramHalfWidth}, cabDistance - ${STREET.cabHalfWidth}), crestGap(streetPoint));
    if (curbDistance < 0.0) {
      m = 1u;
      paved = true;
    } else if (curbDistance < ${STREET.curb}) {
      m = 20u;
    } else if (curbDistance < ${STREET.curb} + 0.4) {
      m = 3u;
    }
  }
  bool curbStone = m == 20u && curbDistance < ${STREET.curb};
  int mi = int(m);
  bool scorched = (vMat & 64u) != 0u;
  bool car = (vMat & 128u) != 0u;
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
  // Static architecture shares the world-anchored materials, at its own cell size.
  bool architectural = vKind == ${ARCHITECTURAL_KIND}u;
  bool anchored = worldVoxel || architectural;
  float pixel = 2.0 * frame.camBasis.w * frame.resolution.w / gl_FragCoord.w;
  vec3 microNormal = vec3(0.0);
  float fissure = 0.0;
  float stoneHeight = 0.0;
  float lanePaint = 0.0;
  float roadRoughness = 0.0;
  float railCrown = 0.0;
  float gutter = 0.0;
  vec2 pavementFootprint = max(fwidth(vWorldPos.xz) * 0.5, vec2(0.004));
  vec2 planX = dFdx(vWorldPos.xz);
  vec2 planY = dFdy(vWorldPos.xz);
  bool asphaltTop = worldVoxel && axis == 1u && (m == 1u || m == 2u || m == 5u);
  bool cutPavement = worldVoxel && axis != 1u && (m == 1u || m == 2u || m == 5u);
  float bevel = mix(0.8, 1.0, smoothstep(0.0, 0.075, edge));
  if (vKind == 2u) bevel = mix(0.86, 1.0, smoothstep(0.0, 0.1, edge));
  vec4 road = vec4(0.0);
  if (worldVoxel && axis == 1u && (flags & 16u) != 0u) {
    road = textureLod(uStreet, (vWorldPos.xz - ORIGIN.xz) / (GRID.xz * VOXEL), 0.0);
  }
  if (asphaltTop) {
    // Bitumen binder and exposed aggregate in world space hide the 0.2 m grid (the shader owns
    // wetness instead of the per-voxel dry/wet stamp).
    vec3 wp = vWorldPos;
    vec4 aggregate = materialSample(wp.xz, 4.0, 0.0, pixel);
    vec4 wear = materialSample(wp.xz + road.ba * 0.082, 3.7, 4.0, pixel);
    float grain = aggregate.r;
    fissure = (1.0 - smoothstep(0.19, 0.38, wear.r)) * smoothstep(0.36, 0.66, road.r);
    vec2 seams = abs(fract(wp.xz * vec2(0.57, 0.36) + road.ba * 0.14 + grain * 0.018) - 0.5);
    float joint = smoothstep(0.002, 0.009, min(seams.x, seams.y));
    albedo = palette.entries[3].rgb * (0.42 + 0.60 * road.r + 0.34 * road.b) * clamp(1.0 + 2.1 * (grain - 0.5), 0.45, 1.8) * (0.55 + 0.9 * wear.r);
    vec2 slope = (aggregate.gb - 0.502) * 1.8 + (wear.gb - 0.502) * (0.9 + fissure);
    microNormal = vec3(slope.x, 0.0, -slope.y);
    // Loose stone and binder resolve within a few metres of the camera.
    float close = clamp(1.25 - pixel * 70.0, 0.0, 1.0);
    vec4 grit = vec4(0.5, 0.502, 0.502, 1.0);
    if (close > 0.0) grit = materialSample(wp.xz + vec2(0.31, 0.67), 0.83, 0.0, pixel);
    // Height of the stone crowns above the mean pavement. It drives wetting and film breakup.
    stoneHeight = (grain - 0.5) * 1.6 + (grit.r - 0.5) * 2.2 * close;
    albedo *= clamp(1.0 + 3.0 * (grit.r - 0.5) * close, 0.5, 1.7);
    albedo = mix(albedo, vec3(0.15, 0.12, 0.092), 0.55 * smoothstep(0.535, 0.61, grit.r) * close);
    albedo *= vec3(1.07, 1.0, 0.91);
    microNormal += faceRelief((grit.gb - 0.502) * 1.3 * close, 1u);
    if (m == 5u) {
      float paint = smoothstep(0.17, 0.31, min(fp.x, 1.0 - fp.x)) * smoothstep(0.52, 0.77, road.r + (grain - 0.5) * 0.52);
      albedo = mix(albedo, p0.rgb * 0.52, paint);
    }
    if (paved) {
      // Paint, rails and slot at true size. Each band integrates over the pixel footprint measured
      // across the line, so a rail seen end-on stays sharp and one seen across stays smooth.
      float alongX = streetFootprint(vec2(1.0, 0.0), planX, planY);
      float alongZ = streetFootprint(vec2(0.0, 1.0), planX, planY);
      float zebra = 0.0;
      if (tramDistance < ${STREET.tramHalfWidth}) {
${STREET.tramCrossings.map(([x, half]) => `        zebra = max(zebra, streetBand(streetPoint.x, ${x} - ${half}, ${x} + ${half}, alongX) * streetBand(abs(fract(streetPoint.y / 1.2 + 0.25) - 0.5), 0.0, 0.25, alongZ / 1.2));`).join('\n')}
      }
      if (cabDistance < ${STREET.cabHalfWidth}) {
${STREET.cabCrossings.map(([z, half]) => `        zebra = max(zebra, streetBand(streetPoint.y, ${z} - ${half}, ${z} + ${half}, alongZ) * streetBand(abs(fract(streetPoint.x / 1.2 + 0.25) - 0.5), 0.0, 0.25, alongX / 1.2));`).join('\n')}
      }
      // Double yellow centre lines on the cab road, clear of the cable car tracks and the crossings.
      float yellow = 0.0;
      if (tramDistance > ${STREET.tramHalfWidth} && zebra == 0.0 && cabDistance < 0.3) {
        yellow = streetBand(cabDistance, 0.05, 0.15, streetFootprint(cabNearest, planX, planY));
      }
      if (max(zebra, yellow) > 0.0) {
        // Worn paint: the flaking breaks up where the aggregate stands proud.
        float flake = valueNoise3(vec3(wp.x * 23.0, 3.1, wp.z * 23.0));
        float worn = 0.55 + 0.45 * smoothstep(0.30, 0.66, flake * 0.6 + road.r * 0.7 - stoneHeight * 0.45);
        vec3 white = vec3(0.47, 0.455, 0.41) * (0.8 + 0.4 * grain);
        lanePaint = max(zebra, yellow) * worn * (1.0 - 0.8 * fissure);
        albedo = mix(albedo, mix(white, vec3(0.50, 0.33, 0.055), step(zebra, yellow)), lanePaint);
      }
      vec2 railNearest = streetNearer(tramNearest, sidingOffset(streetPoint));
      float railDistance = length(railNearest);
      if (railDistance < ${STREET.rail} + 0.2) {
        // Twin rails at 1.067 m gauge with the flangeways inside them, and the cable slot
        // between its two steel slot rails on the centreline.
        float d = railDistance;
        float w = streetFootprint(railNearest, planX, planY);
        float head = streetBand(d, ${STREET.rail}, ${STREET.rail} + 0.065, w);
        float groove = streetBand(d, ${STREET.rail} - 0.04, ${STREET.rail}, w);
        float seat = streetBand(d, ${STREET.rail} - 0.07, ${STREET.rail} + 0.10, w);
        float slotIron = streetBand(d, 0.011, 0.075, w);
        float slot = streetBand(d, 0.0, 0.011, w);
        float streak = valueNoise3(vec3(wp.x * 9.0, 1.9, wp.z * 9.0));
        float polished = streetBand(d, ${STREET.rail} + 0.006, ${STREET.rail} + 0.052, w) * (0.55 + 0.45 * smoothstep(0.2, 0.7, streak));
        vec3 steel = mix(vec3(0.16, 0.12, 0.09), vec3(0.58, 0.57, 0.55), polished) * (0.85 + 0.3 * streak);
        albedo = mix(albedo, vec3(0.040, 0.034, 0.028), max(seat, slotIron) * 0.6);
        albedo = mix(albedo, steel, max(head, slotIron * 0.7));
        albedo = mix(albedo, vec3(0.012, 0.010, 0.008), max(groove, slot));
        metal = max(head, slotIron);
        roadRoughness = mix(roadRoughness, mix(0.30, 0.14, polished), metal);
        lanePaint = lanePaint * (1.0 - max(seat, slotIron));
        railCrown = sign(d - ${STREET.rail} - 0.0325) * 0.25 * head * clamp(1.5 - 60.0 * w, 0.0, 1.0);
      }
      gutter = 1.0 - smoothstep(0.0, 0.45, -curbDistance);
      albedo *= 1.0 - 0.3 * gutter;
    }
    bevel = mix(0.24, 1.0, joint) * (1.0 - 0.74 * fissure);
  } else if (curbStone) {
    // Granite kerb: a pale dressed top with a darker arris on the gutter side.
    vec3 wp = vWorldPos;
    vec4 speck = materialSample(wp.xz, 1.3, 4.0, pixel);
    float w = max(min(pavementFootprint.x, pavementFootprint.y), 0.002);
    albedo = vec3(0.34, 0.33, 0.31) * (0.72 + 0.56 * speck.r);
    float arris = streetBand(curbDistance, 0.0, 0.035, w);
    albedo = mix(albedo, vec3(0.10, 0.095, 0.088), arris);
    rough = 0.72;
    microNormal = faceRelief((speck.gb - 0.502) * 0.6, 1u);
    bevel = 1.0;
  } else if (cutPavement) {
    // A broken edge shows dry aggregate standing proud of the dark binder.
    vec2 coord = vec2(axis == 0u ? vWorldPos.z : vWorldPos.x, -vWorldPos.y);
    vec4 broken = materialSample(coord, 0.9, 4.0, pixel);
    float stone = smoothstep(0.54, 0.70, valueNoise3(vWorldPos * 23.0));
    albedo = mix(palette.entries[3].rgb * 1.5, vec3(0.19, 0.16, 0.125), stone) * (0.35 + 1.3 * broken.r);
    rough = 0.93;
    microNormal = faceRelief((broken.gb - 0.502) * 1.7, axis);
    bevel = mix(0.82, 1.0, smoothstep(0.0, 0.12, edge));
  } else if (!architectural) {
    // per-voxel colour jitter (the micro-voxel signature)
    albedo *= (0.936 + 0.127 * h1) * vec3(1.0 + (h2 - 0.5) * 0.06, 1.0, 1.0 - (h2 - 0.5) * 0.05);
  }
  if (vKind == 2u) {
    vec3 coord = vVoxelPos;
    if (m == 7u || m == 9u) {
      vec4 surface = textureLod(uStreet, fract((coord.xz + coord.y * vec2(0.76, 0.27)) * 0.016), 0.0);
      float grain = hashf(hash3i(ivec3(floor(coord * 8.0))));
      float wear = (1.0 - smoothstep(0.0, 0.05, edge)) * smoothstep(0.48, 0.74, surface.b + 0.08 * grain);
      float patina = 0.36 + surface.g * 0.93 + grain * 0.62;
      albedo = mix(vec3(0.063, 0.058, 0.054), vec3(0.27, 0.087, 0.035), 0.28 * surface.r);
      metal = 0.69;
      rough = 0.47;
      if (axis == 0u && coord.y > 6.0 && coord.y < 12.5) {
        float stripe = fract((coord.z + abs(coord.y - 9.25) * 0.72) / 4.0);
        float yellow = smoothstep(0.33, 0.50, surface.g + 0.38 * grain);
        albedo = mix(vec3(0.028, 0.026, 0.022), vec3(0.72, 0.41, 0.047), stripe > 0.54 ? yellow : 0.0);
        metal = 0.29;
      }
      albedo = mix(albedo * patina, vec3(0.34, 0.31, 0.29), wear * 0.40);
      rough = clamp(rough + 0.16 * (surface.b - 0.5) - wear * 0.14, 0.36, 0.76);
      bevel = 1.0;
    } else if (m == 1u || m == 5u || m == 16u || m == 19u || m == 30u || m == 31u || m == 32u) {
      // Aged prop finishes: satin metals too rough to mirror the low sun, and
      // matte chevron paint. Scans are mapped in lattice units across voxels.
      vec2 face = axis == 0u ? coord.zy : (axis == 1u ? coord.xz : coord.xy);
      face += vec2(0.37, 0.61) * (axis == 0u ? coord.x : (axis == 1u ? coord.y : coord.z));
      vec2 grainAxes = vec2(axis == 0u ? coord.y : coord.x, (axis == 2u ? coord.y : coord.z) * 0.12);
      float texel = pixel / 0.015;
      vec4 mottle = materialSample(face, 34.0, 0.0, texel);
      vec4 brushed = materialSample(grainAxes, 11.0, 1.0, texel);
      vec4 grit = materialSample(face + vec2(13.7, 5.3), 13.0, 4.0, texel);
      float chip = smoothstep(0.62, 0.70, grit.r);
      bool chevronPaint = m == 5u || m == 30u;
      vec4 finish = vec4(0.026, 0.027, 0.029, 0.66); // m == 1: aged gunmetal
      metal = 0.40;
      if (m == 31u) { finish = vec4(0.042, 0.042, 0.042, 0.61); metal = 0.50; }
      if (m == 19u) { finish = vec4(0.112, 0.106, 0.094, 0.55); metal = 0.60; }
      if (m == 32u) {
        float patina = smoothstep(0.47, 0.61, mottle.r);
        finish = mix(vec4(0.088, 0.070, 0.036, 0.62), vec4(0.042, 0.039, 0.027, 0.72), patina);
        metal = mix(0.52, 0.34, patina);
      }
      if (m == 16u) finish = vec4(0.062, 0.038, 0.022, 0.69);
      if (m == 30u) { finish = vec4(0.015, 0.014, 0.012, 0.72); metal = 0.0; }
      if (m == 5u) { finish = vec4(mix(vec3(0.64, 0.37, 0.026), vec3(0.40, 0.25, 0.048), smoothstep(0.46, 0.64, mottle.r)), 0.67); metal = 0.0; }
      float tone = 1.0 + 1.1 * (mottle.r - 0.5) + 0.8 * (brushed.r - 0.5) - 0.3 * (1.0 - smoothstep(0.30, 0.42, grit.r));
      albedo = finish.rgb * max(0.5, tone) * (0.92 + 0.16 * h1);
      rough = clamp(finish.a + 0.35 * (brushed.r - 0.5), 0.50, 0.80);
      // Chipped paint shows dark steel; bare metal picks up a faint bright scuff.
      albedo = mix(albedo, vec3(0.085, 0.078, 0.064), chip * (chevronPaint ? 0.9 : 0.35));
      if (chevronPaint) metal = mix(metal, 0.45, chip);
      bevel = mix(0.9, 1.0, smoothstep(0.0, 0.09, edge));
    }
  }
  if (m == 14u && worldVoxel) {
    float moulding = abs(fract(vVoxelPos.y * 2.0) - 0.5);
    albedo *= mix(0.76, 0.92, smoothstep(0.0, 0.1, moulding));
    bevel = 1.0;
  }
  if (m == 24u || m == 25u || m >= 35u) bevel = mix(0.97, 1.0, smoothstep(0.0, 0.08, edge));
  if ((flags & 8u) != 0u && anchored) {
    float pane = axis == 0u ? vVoxelPos.z : vVoxelPos.x;
    float blinds = smoothstep(0.82, 0.92, fract(vWorldPos.y * 13.0));
    float streak = hashf(pcg(uint(floor(pane * 12.0))));
    albedo *= (0.70 + 0.40 * streak) * (1.0 - 0.22 * blinds);
    bevel = 1.0;
    // Old float glass is never quite flat, and grime breaks up its mirror.
    vec3 sheet = vWorldPos * 2.7;
    microNormal = faceRelief((vec2(valueNoise3(sheet), valueNoise3(sheet + 31.0)) - 0.5) * 0.05, axis);
    float grime = smoothstep(0.52, 0.82, valueNoise3(vWorldPos * vec3(9.0, 2.0, 9.0)));
    rough = mix(rough, 0.22, grime * 0.6);
  }
  bool vertical = axis != 1u;
  if ((flags & 1u) != 0u && vertical && worldVoxel) {
    // clapboard siding rows
    bevel = 1.0;
    float fy = fract(vVoxelPos.y);
    albedo *= mix(0.69, 0.86, smoothstep(0.0, 0.2, fy)) * (fy > 0.88 ? 1.05 : 1.0);
  }
  // Fine fronts model their brick courses, and PlasterTerracotta is only laid as masonry there,
  // so they take mortar joints from masonryJoint instead of the mapped brick bond.
  bool masonry = architectural && ((flags & 2u) != 0u || m == 9u);
  bool brick = (flags & 2u) != 0u && !architectural;
  bool paint = (flags & 1u) != 0u || (m >= 14u && m <= 16u) || masonry;
  if (anchored && (brick || paint || m == 3u || m == 20u || m == 19u)) {
    vec2 coord = vertical ? vec2(axis == 0u ? vWorldPos.z : vWorldPos.x, -vWorldPos.y) : vWorldPos.xz;
    float size = paint || brick ? (brick ? 1.8 : 1.4) : 2.5;
    vec4 grain = materialSample(coord, size, paint || brick ? (brick ? 3.0 : 2.0) : 1.0, pixel);
    float strength = paint || brick ? (brick ? 0.76 : 0.29) : 1.18;
    albedo *= max(0.18, 1.0 + strength * (2.0 * grain.r - 1.0));
    rough = mix(rough, grain.a, 0.33);
    vec2 slope = (grain.gb - 0.502) * (paint || brick ? 0.72 : 1.2);
    microNormal = faceRelief(slope, axis);
    if (brick) bevel = 1.0;
  }
  // Relief follows the joinery: lapped boards and a rounded bead on painted trim.
  if (worldVoxel && vertical && ((flags & 1u) != 0u || m == 14u)) {
    float fade = clamp(1.6 - pixel * 30.0, 0.0, 1.0);
    if (m == 14u) {
      microNormal.y += 0.36 * sin(vVoxelPos.y * 4.0 * PI) * fade;
      float chip = step(0.76, valueNoise3(vWorldPos * 19.0)) * (1.0 - smoothstep(0.03, 0.14, edge));
      albedo *= 1.0 - 0.28 * chip * fade;
      rough = mix(0.46, 0.82, chip);
    } else {
      microNormal.y += (0.14 - 0.62 * (1.0 - smoothstep(0.02, 0.16, fract(vVoxelPos.y)))) * fade;
    }
  }
  if (masonry) {
    MasonryJoint joint = masonryJoint(vWorldPos, axis, pixel);
    albedo = mix(albedo * joint.tone, MORTAR_ALBEDO, joint.coverage);
    rough = mix(rough, 0.95, joint.coverage);
    microNormal += faceRelief(joint.relief, axis);
  } else if (architectural && ((flags & 1u) != 0u || m == 14u)) {
    PaintFinish finish = paintFinish(vWorldPos, axis, m == 14u, rough, pixel);
    albedo *= finish.tint;
    rough = finish.roughness;
    microNormal += faceRelief(finish.relief, axis);
  }
  if ((flags & 64u) != 0u && anchored) {
    float g = vertical ? vVoxelPos.y : vVoxelPos.x + vVoxelPos.z;
    albedo *= 0.9 + 0.1 * sin(g * 31.0 + h1 * 6.0);
  }
  if (m == ${PLANE_BARK_MATERIAL}u) {
    // Standing trunks map the scan in world metres. A fallen one keeps it on its own lattice.
    vec3 p = anchored ? vWorldPos : vVoxelPos * VOXEL;
    vec2 coord = vertical ? vec2(axis == 0u ? p.z : p.x, -p.y) : p.xz;
    TreeSurface bark = barkSurface(coord, pixel);
    albedo *= bark.tint;
    rough = bark.roughness;
    if (anchored) microNormal = faceRelief(bark.relief, axis);
  }
  if ((flags & 32u) != 0u) {
    // A leaf cluster carries one blade a face. The crown voxels behind hold 5 cm blades, in shade.
    bool cluster = vKind == 6u;
    vec2 blade = axis == 1u ? uv : vec2(uv.x, 1.0 - uv.y);
    uint seed = h ^ (vNormalId * 0x9e3779b9u);
    if (!cluster) {
      seed = hash3i(cell * 8 + ivec3(ivec2(blade * 4.0), int(vNormalId)));
      blade = fract(blade * 4.0);
    }
    TreeSurface leaf = leafSurface(blade, seed, cluster ? 0.066 : 0.05, pixel);
    albedo *= leaf.tint * (cluster ? 1.0 : 0.43);
    rough = leaf.roughness;
    bevel = mix(0.9, 1.0, smoothstep(0.0, 0.1, edge));
    if (cluster || worldVoxel) microNormal = faceRelief(leaf.relief, axis);
  }
  bool wetFlag = (flags & 4u) != 0u;
  if ((flags & 16u) != 0u && axis == 1u && worldVoxel) {
    // Water fills wheel ruts and cracks first and leaves stone crowns standing proud.
    float level = road.g + (road.b - 0.5) * 0.23 + 0.06 * fissure - 0.548;
    float pool = max(smoothstep(-0.015, 0.035, level - 0.09 * stoneHeight), 0.8 * gutter);
    wet = asphaltTop ? mix(0.30, 1.0, pool) : pool * 0.85;
    float damp = mix(clamp(0.31 + 0.45 * stoneHeight, 0.18, 0.50), 0.42, lanePaint);
    roadRoughness = mix(damp, 0.045, pool);
  } else if (wetFlag) {
    wet = 1.0;
  }
  float emissive = 0.0;
  if (length(p1.rgb) > 0.0) {
    emissive = 0.72 + 0.56 * hashf(hash3i(ivec3(cell.x >> 1, cell.y >> 2, cell.z >> 1)));
    if (m == 26u) emissive = car ? 3.2 : 3.9;
    if (car && m == 58u) emissive = 1.55;
  }
  // Cinders: a few scorched rim voxels keep glowing specks (4 cm sub-cells), not whole faces.
  bool cinderSpeck = hashf(hash3i(ivec3(floor(vVoxelPos * 5.0)) + ivec3(17, 3, 5))) > 0.72 && edge > 0.12;
  bool cinder = scorched && h1 > 0.975 && cinderSpeck;
  if (cutPavement) wet = 0.0;
  if (scorched) {
    if (anchored) {
      // Soot lies in patches over fractured mineral; it is not a flat black paint.
      vec2 coord = vertical ? vec2(axis == 0u ? vWorldPos.z : vWorldPos.x, -vWorldPos.y) : vWorldPos.xz;
      vec4 broken = materialSample(coord, 0.8, 4.0, pixel);
      // Soot drifts in half-metre clouds, so neighbouring charred cells shade alike: a gradient
      // from smoky mineral to char, never a black and bare checkerboard.
      float soot = smoothstep(0.30, 0.78, valueNoise3(vWorldPos * 1.7) + 0.35 * valueNoise3(vWorldPos * 6.0) - 0.1);
      albedo = mix(albedo * 0.62 + vec3(0.030, 0.026, 0.020), albedo * 0.22 + vec3(0.012, 0.010, 0.008), soot) * (0.7 + 0.6 * broken.r);
      microNormal = faceRelief((broken.gb - 0.502) * 1.5, axis);
    } else {
      albedo *= 0.2;
    }
    rough = 0.95;
    wet = 0.0;
    if (cinder) {
      emissive = 0.0;
      albedo = vec3(0.9, 0.32, 0.06);
    }
  }
  // Fine cells carry their own relief: no 20 cm grid lines across them.
  if (architectural) bevel = 1.0;
  float occlusion = vAo;
  if (car && (m == 24u || m == 25u || m == 39u || m == 56u)) {
    // Paint and glass are continuous films: no per-voxel speckle, and only a trace of the
    // stair-step occlusion that would stripe them.
    albedo = p0.rgb;
    occlusion = mix(vAo, 1.0, 0.84);
    if (m == 25u) bevel = 1.0;
  }
  albedo *= bevel;
  // wet darkening (porous) + glossier response
  albedo *= mix(1.0, 0.72, wet * (1.0 - metal));
  // damp film stays slightly blurry; only standing water (and wet steel) approach mirror roughness
  if (asphaltTop && !scorched) rough = roadRoughness;
  else rough = mix(rough, metal > 0.5 ? 0.16 : 0.08, wet * wet);
  float emisOut = cinder ? 1.6 : emissive * (vKind == 2u ? 0.28 : 1.0);
  if (vKind == 3u && m == 33u) emisOut = 0.2 + 8.0 * vAo;
  if (vKind == 3u && m == 42u) {
    albedo = mix(p0.rgb, vec3(0.90, 0.22, 0.08), vAo);
    occlusion = 1.0;
  }
  if (vKind == 3u && vAo < 0.0) {
    emisOut = -vAo / (m == 26u ? 1.87 : 3.3);
    occlusion = 1.0;
  }
  if (anchored && m == 26u) emisOut *= 0.38;
  float kindFlag = architectural ? ${f(ARCHITECTURAL_ALPHA)} : (vKind != 0u ? 16.0 : 0.0) + (vKind == 2u ? 32.0 : 0.0);
  oAlbedo = vec4(sqrt(clamp(albedo, vec3(0.0), vec3(1.0))), occlusion);
  vec2 ripple = asphaltTop ? (road.ba - 0.5) * vec2(0.023, 0.044) : vec2(0.0);
  oNormal = vec4(normalize(vWorldNormal + microNormal * (1.0 - 0.90 * wet) + vec3(ripple.x + railCrown, 0.0, ripple.y)), emisOut + kindFlag);
  oMaterial = vec4(float(cinder ? 33 : mi) / 255.0, rough, metal, wet);
  oMotion = vec4(0.0);
  uint fade = vMat >> 8u;
  if (fade != 0u) {
    float noise = fract(52.9829189 * fract(dot(gl_FragCoord.xy + vec2(5.588 * mod(frame.frameInfo.x, 64.0)), vec2(0.06711056, 0.00583715))));
    if (noise < float(fade) / 255.0) discard;
  }
  if (!anchored && vKind != 6u) {
    vec2 previousUv = vPreviousClip.xy / max(1e-5, vPreviousClip.w) * 0.5 + 0.5 - frame.jitter.zw * vec2(1.0, -1.0);
    vec2 currentUv = gl_FragCoord.xy * frame.resolution.zw - frame.jitter.xy * vec2(1.0, -1.0);
    oMotion = vec4(previousUv - currentUv, vPreviousClip.w, 1.0);
  }
}
`;
}

/** Smooth triangle meshes (dummies, props, viewmodels) written into the voxel G-buffer. */
export function meshVertexShader(o: GlslOptions): string {
  return /* glsl */ `${glslHeader(o)}${GLSL_FRAME}
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec2 aUv;
layout(location = 3) in vec3 aColor;
uniform mat4 uModel;
uniform mat4 uPreviousModel;
uniform mat4 uNormalModel;
out vec3 vNormal;
out vec2 vUv;
out vec3 vColor;
out vec4 vPreviousClip;
void main() {
  gl_Position = frame.viewProj * (uModel * vec4(aPosition, 1.0));
  vNormal = (uNormalModel * vec4(aNormal, 0.0)).xyz;
  vUv = aUv;
  vColor = aColor;
  vPreviousClip = frame.prevViewProj * (uPreviousModel * vec4(aPosition, 1.0));
}
`;
}

export function meshFragmentShader(o: GlslOptions): string {
  return /* glsl */ `${glslHeader(o)}${GLSL_FRAME}
layout(location = 0) out vec4 oAlbedo;
layout(location = 1) out vec4 oNormal;
layout(location = 2) out vec4 oMaterial;
layout(location = 3) out vec4 oMotion;
in vec3 vNormal;
in vec2 vUv;
in vec3 vColor;
in vec4 vPreviousClip;
uniform highp sampler2D uMeshAlbedo;
uniform vec4 uColor;
uniform vec4 uSurface;
void main() {
  vec3 texel = texture(uMeshAlbedo, vUv).rgb;
  if (uColor.a < 1.0) {
    float noise = fract(52.9829189 * fract(dot(gl_FragCoord.xy + vec2(5.588 * mod(frame.frameInfo.x, 64.0)), vec2(0.06711056, 0.00583715))));
    if (noise >= uColor.a) discard;
  }
  vec3 albedo = uColor.rgb * vColor * (uSurface.w > 0.5 ? texel : vec3(1.0));
  vec3 normal = normalize(vNormal) * (gl_FrontFacing ? 1.0 : -1.0);
  oAlbedo = vec4(sqrt(clamp(albedo, vec3(0.0), vec3(1.0))), 1.0);
  oNormal = vec4(normal, 16.0 + clamp(uSurface.z, 0.0, 15.0));
  oMaterial = vec4(39.0 / 255.0, uSurface.x, uSurface.y, 0.0);
  vec2 previousUv = vPreviousClip.xy / max(1e-5, vPreviousClip.w) * 0.5 + 0.5 - frame.jitter.zw * vec2(1.0, -1.0);
  vec2 currentUv = gl_FragCoord.xy * frame.resolution.zw - frame.jitter.xy * vec2(1.0, -1.0);
  oMotion = vec4(previousUv - currentUv, vPreviousClip.w, 1.0);
}
`;
}

export function meshShadowVertexShader(o: GlslOptions): string {
  return /* glsl */ `${glslHeader(o)}${GLSL_FRAME}
layout(location = 0) in vec3 aPosition;
uniform mat4 uModel;
void main() {
  gl_Position = frame.meshShadowViewProj * (uModel * vec4(aPosition, 1.0));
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
uniform highp sampler2DShadow uMeshShadow;
out vec4 oVisibility;
float meshVisibility(vec3 p, vec3 n) {
  if (frame.meshShadowInfo.x < 0.5) return 1.0;
  vec4 c = frame.meshShadowViewProj * vec4(p + n * 0.02, 1.0);
  if (any(greaterThan(abs(c.xy), vec2(0.999))) || c.z > 1.0) return 1.0;
  float ref = c.z - 0.0006;
#if !DEPTH_ZERO_TO_ONE
  ref = ref * 0.5 + 0.5;
#endif
  return textureLod(uMeshShadow, vec3(c.xy * 0.5 + 0.5, ref), 0.0);
}
${PANE_INTERIOR_GLSL}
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
  bool architectural = isArchitecturalSurface(nw.w);
  bool pane = (!entity || architectural) && (material == 17 || material == 18);
  vec3 paneLight = vec3(0.0);
  if (pane) {
    float paneDepth = architectural ? ${f(FACADE_CELL_M)} : VOXEL;
    vec3 rd = normalize(wp - frame.camPos.xyz);
    vec3 start = wp + rd * (paneDepth + 0.005) / max(0.12, -dot(nw.xyz, rd));
    if (architectural && onDiagonalPlane(nw.xyz)) start = diagonalPaneExit(wp, rd);
    TraceHit hit = traceGrid(start, rd, 9.5, 32);
    if (architectural) hit = traceBehindPane(start, rd, nw.xyz, hit);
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
    paneLight = sqrt(transmitted);
    // World panes carry no sun term. Facade panes keep theirs for the solar glint.
    if (!architectural) {
      oVisibility = vec4(0.0, paneLight);
      return;
    }
  }
  // Fronts are broad walls: they take the world's shadow map offset against acne.
  vec4 c = frame.sunViewProj * vec4(wp + nw.xyz * (entity && !architectural ? 0.05 : 0.14), 1.0);
  float ref = c.z - 0.00010;
#if !DEPTH_ZERO_TO_ONE
  ref = ref * 0.5 + 0.5;
#endif
  float lit = textureLod(uShadowMap, vec3(c.xy * 0.5 + 0.5, ref), 0.0);
  float vis = (dot(nw.xyz, frame.sunDir.xyz) > 0.0 ? lit : 0.0) * meshVisibility(wp, nw.xyz);
  oVisibility = pane ? vec4(vis, paneLight) : vec4(vis);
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
    // An unoccluded ray receives the same sky dome as the WebGPU irradiance cache.
    else gi += mix(frame.ambient.rgb, frame.skyZenith.rgb, 0.62 + 0.38 * max(dir.y, 0.0)) * (dir.y < 0.0 ? 0.55 : 1.13);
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
    vec3 hn = ggxSample(n, max(rough, 0.055), u1, 0.74 * u2);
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

/** `portals` compiles in the view through open portals; frames without one use the lighter variant. */
export function compositeShader(o: GlslOptions, portals: boolean): string {
  return /* glsl */ `${glslHeader(o)}#define PORTALS ${portals ? 1 : 0}
${GLSL_FRAME}${GLSL_COMMON}${GLSL_TRACE}
${CANOPY_LIGHT_GLSL}
uniform highp sampler2D uDepth;
uniform highp sampler2D uNormal;
uniform highp sampler2D uMaterial;
uniform highp sampler2D uAlbedo;
uniform highp sampler2D uSunVis;
uniform highp sampler2D uGi;
uniform highp sampler2D uRefl;
uniform highp sampler3D uTurbulence;
out vec4 oColor;

// Same local-space tire and floor contacts as WebGPU. The bin excludes distant traffic.
float vehicleContact(vec3 p) {
  ivec3 region = ivec3(floor((p - ORIGIN) / ${f(C.regionSize)}));
  ivec3 dimensions = ivec3(${C.regionsX}, ${C.regionsY}, ${C.regionsZ});
  if (any(lessThan(region, ivec3(0))) || any(greaterThanEqual(region, dimensions))) return 1.0;
  EntityMask mask = binMask(ivec2(region.x, region.y + dimensions.y * region.z));
  float contact = 0.0;
  for (int word = 0; word < ${C.maskWords}; word++) {
    uint bits = maskWord(mask, word);
    while (bits != 0u) {
      uint bit = bits & (~bits + 1u);
      int row = word * 32 + int(floatBitsToUint(float(bit)) >> 23u) - 127;
      bits &= bits - 1u;
      float size = entityVec(row, 10).w;
      vec3 extent = vec3(texelFetch(uEntities, ivec2(8, row), 0).xyz) * size;
      if (extent.z < 2.6 || extent.x < 1.0 || (uint(entityVec(row, 9).w) & ${ENTITY_FLAG_ARCHITECTURAL}u) != 0u) continue;
      vec3 local = (entityMat(row, 0) * vec4(p, 1.0)).xyz * size;
      vec2 d = abs(local.xz - extent.xz * 0.5) - extent.xz * 0.5 + 0.1;
      float shade = 1.0 - smoothstep(0.0, 0.75, length(max(d, vec2(0.0))) + abs(local.y) * 0.75);
      if (abs(extent.z - ${f(CYBERCAB_LENGTH_M)}) < 0.02) {
        float axle = min(abs(local.z - ${f(CYBERCAB_REAR_AXLE_Z_M)}), abs(local.z - ${f(CYBERCAB_FRONT_AXLE_Z_M)}));
        vec2 tyre = abs(vec2(abs(local.x - extent.x * 0.5) - 0.75, axle)) - vec2(0.125, 0.17);
        float tyreDistance = length(max(tyre, vec2(0.0))) + abs(local.y) * 0.75;
        shade = max(shade * 0.86, 1.0 - smoothstep(0.0, 0.26, tyreDistance));
      }
      contact = max(contact, shade);
    }
  }
  return 1.0 - 0.87 * contact;
}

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
  return frame.fogColor.a * exp(-max(p.y, 0.0) * frame.fogParams.x) * (0.33 + 2.42 * marine);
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

${farFieldSource('glsl')}
// Haze across the waterfront: the sky just above the horizon, a little darker, so each layer of
// distance stays separate from the sky behind it. It pools near the ground and roofs emerge from it.
vec3 distantHaze(vec3 color, vec3 wp, vec3 rd, float dist) {
  float golden = smoothstep(0.0, 1.0, frame.prevCamPos.w);
  vec3 horizon = visibleSky(normalize(vec3(rd.x, 0.02, rd.z)));
  vec3 haze = mix(vec3(luminance(horizon)), horizon, 0.55) * mix(vec3(0.78, 0.83, 0.90), vec3(0.57, 0.54, 0.48), golden);
  float pooling = 0.45 + 0.55 * smoothstep(-1.0, 40.0, wp.y);
  return mix(haze, color, exp(-max(dist - 120.0, 0.0) * frame.fogColor.a * 0.70) * pooling);
}

// Grazing water returns the sky and far shore, broken into wind slicks, with a low-sun path.
vec3 bayWater(vec3 ro, vec3 wp, vec3 rd, float dist) {
  float golden = smoothstep(0.0, 1.0, frame.prevCamPos.w);
  vec3 mirrored = normalize(vec3(rd.x, 0.012 - rd.y, rd.z));
  vec3 shore = farField(ro, mirrored, visibleSky(mirrored));
  // Slicks and glitter average out before they become finer than a pixel.
  float slick = mix(valueNoise3(vec3(wp.x * 0.016, wp.z * 0.075, 0.5)), 0.5, smoothstep(220.0, 520.0, dist));
  vec3 water = shore * mix(vec3(0.46, 0.50, 0.56), vec3(0.88, 0.85, 0.80), smoothstep(0.30, 0.72, slick));
  float toward = max(dot(normalize(rd.xz), normalize(frame.sunDir.xz)), 0.0);
  float ripple = valueNoise3(vec3(wp.x * 0.30, wp.z * 0.55, frame.camPos.w * 0.7));
  float glitter = mix(smoothstep(0.66, 0.90, ripple), 0.14, smoothstep(120.0, 420.0, dist));
  water += frame.sunColor.rgb * pow(toward, 30.0) * glitter * golden * 1.1;
  return water;
}

// ---- see-through portals (as the WebGPU composite) ----
const int PORTAL_STRIDE = ${C.portalVectors};
const vec3 PORTAL_AMBER = vec3(1.0, 0.62, 0.18);
const vec3 PORTAL_COPPER = vec3(0.95, 0.36, 0.10);

struct PortalCrossing { int index; float t; vec2 local; };

vec4 portalVector(int index, int row) { return frame.portals[index * PORTAL_STRIDE + row]; }

PortalCrossing portalCrossing(vec3 ro, vec3 rd, float tMax) {
  PortalCrossing best = PortalCrossing(-1, tMax, vec2(0.0));
  for (int i = 0; i < ${C.maxPortals}; i++) {
    vec4 state = portalVector(i, 4);
    if (state.w < 0.5 || state.y < 0.02) continue;
    vec4 center = portalVector(i, 0);
    vec4 normal = portalVector(i, 1);
    float facing = dot(rd, normal.xyz);
    if (facing > -1e-4) continue;
    float t = dot(center.xyz - ro, normal.xyz) / facing;
    if (t <= 0.0 || t >= best.t) continue;
    vec3 q = ro + rd * t - center.xyz;
    vec2 local = vec2(dot(q, portalVector(i, 2).xyz) / (center.w * state.y), dot(q, portalVector(i, 3).xyz) / (normal.w * state.y));
    if (dot(local, local) > 1.0) continue;
    best = PortalCrossing(i, t, local);
  }
  return best;
}

vec3 portalColor(int index) { return portalVector(index, 4).x > 0.5 ? PORTAL_COPPER : PORTAL_AMBER; }

vec3 portalFilm(int index, vec2 local) {
  float time = frame.camPos.w;
  float r = length(local);
  float angle = atan(local.y, local.x) + r * 3.4 - time * 1.7;
  vec2 swirl = vec2(cos(angle), sin(angle)) * (0.6 + r * 2.6);
  float seed = float(index) * 7.31;
  float coarse = valueNoise3(vec3(swirl * 1.6, time * 0.45 + seed));
  float fine = valueNoise3(vec3(swirl.yx * 4.3 + vec2(0.0, time * 0.8), seed - time * 0.3));
  float glow = 0.12 + 1.15 * coarse + 0.3 * fine;
  vec3 warm = mix(portalColor(index), vec3(1.0, 0.70, 0.28), smoothstep(0.6, 1.0, coarse * fine * 1.8));
  return warm * glow * (0.5 + 0.8 * r * r) * 1.15;
}

// Sun visibility at a surface seen through a portal: the sun shadow map inside its frustum,
// a traced shadow ray outside it.
float portalSunVisibility(vec3 p, vec3 normal) {
  vec4 c = frame.sunViewProj * vec4(p + normal * 0.10, 1.0);
  if (any(greaterThan(abs(c.xy), vec2(0.999))) || c.z < 0.0 || c.z > 1.0) {
    TraceHit s = traceScene(p + normal * 0.06, frame.sunDir.xyz, 200.0, 256, RAY_SHADOW);
    return s.hit ? 0.0 : 1.0;
  }
  float ref = c.z - 0.00010;
#if !DEPTH_ZERO_TO_ONE
  ref = ref * 0.5 + 0.5;
#endif
  return textureLod(uShadowMap, vec3(c.xy * 0.5 + 0.5, ref), 0.0);
}

bool portalCellSolid(ivec3 v) {
  if (any(lessThan(v, ivec3(0))) || any(greaterThanEqual(v, GRID_I))) return false;
  uint slot = texelFetch(uChunkTable, v >> 4, 0).r;
  if (slot == 0u || texelFetch(uSubBricks, v >> 2, 0).r < 0.5) return false;
  ivec3 l = v & ivec3(15);
  ivec3 sbc = l >> 2;
  int sb = sbc.x + 4 * (sbc.y + 4 * sbc.z);
  ivec3 lb = l & ivec3(3);
  int b = lb.x + 4 * (lb.y + 4 * lb.z);
  return (poolWord(int(slot) - 1, SLOT_BITS + sb * 2 + (b >> 5)) & (1u << uint(b & 31))) != 0u;
}

// Per-voxel relief for a world surface seen through a portal, as the rasterised view draws it:
// the 0.2 m cell seams, a per-cell tone, and contact occlusion from the cells bordering the
// face. Returns (albedo scale, ambient occlusion). Entity hits keep their own palette.
vec2 portalVoxelDetail(vec3 p, vec3 n, vec3 rd, float distanceM) {
  vec3 g = (p - ORIGIN) / VOXEL - n * 0.02;
  ivec3 cell = ivec3(floor(g));
  if (!portalCellSolid(cell)) return vec2(1.0);
  vec3 f = g - floor(g);
  vec3 a = abs(n);
  ivec3 u = ivec3(1, 0, 0);
  ivec3 w = ivec3(0, 0, 1);
  if (a.x > 0.5) u = ivec3(0, 1, 0);
  else if (a.z > 0.5) w = ivec3(0, 1, 0);
  float fu = dot(f, vec3(u));
  float fw = dot(f, vec3(w));
  // Seams resolve while a cell spans a few pixels and fade to their mean before they alias.
  // A pixel stretches across a face seen at a grazing angle.
  float pixelCells = distanceM * frame.camBasis.w * 2.0 / (frame.resolution.y * VOXEL * max(abs(dot(n, rd)), 0.15));
  float edge = min(min(fu, 1.0 - fu), min(fw, 1.0 - fw));
  float seam = mix(0.8, 1.0, smoothstep(0.0, max(0.075, pixelCells * 0.75), edge));
  float tone = mix(0.97, seam, 1.0 - smoothstep(0.35, 0.9, pixelCells)) * (0.93 + 0.14 * hashf(hash3i(cell)));
  ivec3 front = cell + ivec3(round(n));
  float occlusion = 1.0;
  if (portalCellSolid(front - u)) occlusion -= 0.24 * (1.0 - fu) * (1.0 - fu);
  if (portalCellSolid(front + u)) occlusion -= 0.24 * fu * fu;
  if (portalCellSolid(front - w)) occlusion -= 0.24 * (1.0 - fw) * (1.0 - fw);
  if (portalCellSolid(front + w)) occlusion -= 0.24 * fw * fw;
  return vec2(tone, max(occlusion, 0.45));
}

vec3 portalSurface(TraceHit h, vec3 ro, vec3 rd, float distanceM) {
  vec3 p = ro + rd * h.t;
  vec2 detail = portalVoxelDetail(p, h.normal, rd, distanceM);
  vec3 albedo = h.albedo * detail.x;
  vec3 L = frame.sunDir.xyz;
  float ndl = max(dot(h.normal, L), 0.0);
  vec3 direct = vec3(0.0);
  if (ndl > 0.0) direct = frame.sunColor.rgb * frame.sunDir.w * ndl * portalSunVisibility(p, h.normal);
  vec3 openShade = mix(frame.ambient.rgb, frame.skyZenith.rgb, h.normal.y * 0.5 + 0.5);
  vec3 skyAmbient = mix(frame.ambient.rgb, skyRadiance(vec3(0.0, 1.0, 0.0), false), 0.5 + 0.5 * h.normal.y);
  vec3 ambient = mix(skyAmbient, openShade, 0.4) * frame.fogParams.z * 0.9 * detail.y;
  return albedo * (direct + ambient) + albedo * h.emissive * 2.2;
}

vec4 portalView(vec3 ro, vec3 rd, PortalCrossing entry) {
  PortalCrossing crossing = entry;
  vec3 origin = ro + rd * entry.t;
  vec3 direction = rd;
  float travelled = entry.t;
  vec3 color = portalFilm(entry.index, entry.local);
  for (int bounce = 0; bounce < 3; bounce++) {
    int a = crossing.index;
    vec4 stateA = portalVector(a, 4);
    int b = int(stateA.z);
    if (b < 0 || stateA.y < 0.999 || portalVector(b, 4).w < 0.5 || portalVector(b, 4).y < 0.999) {
      color = portalFilm(a, crossing.local);
      break;
    }
    vec3 rightA = portalVector(a, 2).xyz, upA = portalVector(a, 3).xyz, normalA = portalVector(a, 1).xyz;
    vec3 rightB = portalVector(b, 2).xyz, upB = portalVector(b, 3).xyz, normalB = portalVector(b, 1).xyz;
    vec3 q = origin - portalVector(a, 0).xyz;
    vec3 o = portalVector(b, 0).xyz - dot(q, rightA) * rightB + dot(q, upA) * upB + normalB * 0.02;
    vec3 d = normalize(-dot(direction, rightA) * rightB + dot(direction, upA) * upB - dot(direction, normalA) * normalB);
    TraceHit h = traceScene(o, d, 600.0, 512, RAY_SECONDARY);
    PortalCrossing next = portalCrossing(o, d, h.t);
    if (next.index >= 0 && bounce < 2) {
      crossing = next;
      origin = o + d * next.t;
      direction = d;
      travelled += next.t + 0.02;
      continue;
    }
    if (next.index >= 0) {
      color = portalFilm(next.index, next.local);
      travelled += next.t;
    } else if (h.hit) {
      travelled += h.t;
      // The composite's aerial perspective, applied after this, hazes it by the full distance.
      color = portalSurface(h, o, d, travelled);
    } else {
      color = farField(o, d, visibleSky(d));
      travelled = 2000.0;
    }
    break;
  }
  float rim = smoothstep(0.86, 1.0, length(entry.local));
  color = mix(color, portalColor(entry.index) * 3.2, rim * 0.85);
  return vec4(color, travelled);
}

// Blackbody (Planck locus approximation, 900-6500 K) -> linear RGB.
vec3 blackbody(float tempK) {
  float t = clamp(tempK, 900.0, 3200.0) / 100.0;
  float r = 1.0;
  float g = clamp(0.39 * log(t) - 0.634, 0.0, 1.0);
  float b = clamp(0.543 * log(max(t - 10.0, 0.001)) - 1.196, 0.0, 1.0) * 0.6;
  vec3 c = srgbToLinear(vec3(r, g, min(b, g * 0.8)));
  float lum = pow(t / 32.0, 4.0);
  return mix(c * lum, vec3(1.0, 0.98, 0.95), clamp((tempK - 3200.0) / 3300.0, 0.0, 1.0));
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

// Each fire head leans its own way and is pinched where it leaves the fracture,
// so a cluster does not read as a stack of spheres.
vec3 fireColumn(vec3 lp, float seed) {
  vec2 lean = (fract(vec2(seed * 0.618034, seed * 0.414214)) - 0.5) * 0.55;
  float pinch = 1.0 + max(-lp.y, 0.0) * 0.62;
  return vec3((lp.x - lean.x * lp.y) * pinch, lp.y * 0.92, (lp.z - lean.y * lp.y) * pinch);
}

// Fireball + soot + dust volumes. Returns premultiplied (rgb, transmittance).
// Encoding: intensity >= 0 is a fireball (heat scale); intensity < 0 is a cold dust/plaster haze
// whose density scale is -intensity (no emission, lit only where the sun shadow map is open, so
// sunbeams through blast holes read as shafts inside the volume).
const float NEAR_SMOKE_START_M = 0.3;
const float NEAR_SMOKE_END_M = 2.8;
const float NEAR_SMOKE_FLOOR = 0.32;

vec4 explosions(vec3 ro, vec3 rd, float maxT, float jitter) {
  vec3 acc = vec3(0.0);
  float trans = 1.0;
  int blastCount = int(frame.frameInfo.w);
  int count = blastCount + int(frame.frameInfo.z);
  vec3 sunE = frame.sunColor.rgb * frame.sunDir.w;
  float cosSun = dot(rd, frame.sunDir.xyz);
  // A camera inside a blast keeps a readable view: soot thins within a few
  // metres of the lens and total opacity never closes past the floor.
  bool inside = false;
  for (int e = 0; e < count; e++) {
    int dustIndex = e - blastCount;
    vec4 a = e < blastCount ? frame.blasts[e * 3] : frame.explosions[dustIndex * 2];
    vec4 b = e < blastCount ? frame.blasts[e * 3 + 1] : frame.explosions[dustIndex * 2 + 1];
    // Weapon flash and the grazing contour of the upper shock shell. Clamp the ray to
    // visible depth and the launch plane so the same shell draws its footprint on the street.
    if (e < blastCount && b.w == 0.0) {
      vec4 pulse = frame.blasts[e * 3 + 2];
      vec3 origin = ro - a.xyz;
      float nearGain = smoothstep(3.5, 8.0, length(origin));
      float closest = -dot(origin, rd);
      vec3 nearPoint = origin + clamp(closest, 0.0, maxT) * rd;
      float distanceSquared = dot(nearPoint, nearPoint);
      float reach = max(a.w * 1.35, pulse.y + 0.32);
      if (distanceSquared > reach * reach) { continue; }
      if (pulse.x > 0.0) {
        float falloff = max(0.0, 1.0 - distanceSquared / (0.36 * a.w * a.w));
        acc += vec3(1.0, 0.98, 0.95) * (60.0 * nearGain * nearGain * pulse.x * falloff);
      }
      if (pulse.z > 0.0 && pulse.y > 0.0) {
        vec3 contour = nearPoint;
        if (contour.y < 0.0 && abs(rd.y) > 0.0001) {
          contour = origin + rd * clamp(-origin.y / rd.y, 0.0, maxT);
        }
        if (contour.y >= -0.001) {
          float separation = (length(contour) - pulse.y) / 0.12;
          vec3 tint = vec3(0.9, 0.96, 1.0);
          if ((uint(frame.blastInfo.y) & (1u << uint(e))) != 0u) { tint = vec3(0.48, 0.76, 1.0); }
          if ((uint(frame.blastInfo.z) & (1u << uint(e))) != 0u) { tint = vec3(1.0, 0.2, 0.12); }
          acc += tint * (8.0 * nearGain * pulse.z * exp(-separation * separation));
        }
      }
      float seconds = b.x * 0.3;
      if (seconds >= 0.25 || b.z <= 0.0) { continue; }
      float burn = 1.0 - smoothstep(0.12, 0.25, seconds);
      float growth = seconds < 0.1 ? 1.0 - 0.6 * exp(-seconds / 0.03) : 1.0 - 0.4 * smoothstep(0.1, 0.25, seconds);
      float radius = a.w * growth;
      vec3 offset = origin - vec3(0.0, 1.2 * a.w * seconds, 0.0);
      float midpoint = -dot(offset, rd);
      float chord = midpoint * midpoint + radius * radius - dot(offset, offset);
      if (chord <= 0.0) { continue; }
      float enter = max(0.0, midpoint - sqrt(chord));
      float leave = min(maxT, midpoint + sqrt(chord));
      if (leave <= enter) { continue; }
      // March the front of the billows. Only an occupied sample pays for the heat bands.
      vec3 phase = fract(vec3(0.121, 0.547, 0.337) * b.y) - vec3(0.0, seconds, 0.0);
      float stride = (leave - enter) / 8.0;
      for (int stepIndex = 0; stepIndex < 8; stepIndex++) {
        vec3 local = (offset + rd * (enter + (float(stepIndex) + 0.5) * stride)) / radius;
        vec4 noise = textureLod(uTurbulence, local * 0.34 + phase, 0.0);
        float fuel = 0.86 - length(local) + (0.45 - noise.b) * 0.64 + (noise.r - 0.5) * 0.36 - (1.0 - burn) * 0.54;
        if (fuel <= 0.0) { continue; }
        float energy = fuel + 0.43 * noise.g + 0.24 * (1.0 - length(local.xy));
        float band = 0.42 + 0.25 * step(0.32, energy) + 0.33 * step(0.49, energy);
        vec3 emission = blackbody(max(1450.0, pulse.w * band)) * (2.0 + 6.0 * band);
        float opacity = nearGain * burn * smoothstep(0.0, 0.045, fuel);
        acc += trans * opacity * emission;
        trans *= 1.0 - opacity;
        break;
      }
      continue;
    }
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
    inside = inside || cq < 2.25 * R;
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
      vec3 folded = dustMode ? lp + (flow.rgb - 0.5) * 0.31 : fireColumn(lp, seed) + (flow.rgb - 0.5) * 0.40;
      vec4 cells = textureLod(uTurbulence, folded * (dustMode ? 0.40 : 0.47) - rise * 0.23 + phase.yzx, 0.0);
      // The third coordinate follows height and is compressed, so tongues climb.
      vec4 eddy = textureLod(uTurbulence, folded.zxy * vec3(0.97, 0.97, 0.74) - rise.yzx + phase.zxy, 0.0);
      float r = length(folded);
      // Rounded cellular heads, with the slow field pushing whole lobes outward.
      float billow = (0.47 - cells.b) * 1.18 + (0.46 - eddy.b) * 0.42 + (flow.b - 0.45) * 0.46;
      float erosion = (cells.r - 0.5) * 0.15 + (eddy.g - 0.5) * 0.19;
      float shell = 0.80 - r + billow + erosion;
      float bounds = 1.0 - smoothstep(1.06, 1.24, length(lp));
      float density = (dustMode ? max(0.0, 1.0 - r * r) : smoothstep(-0.05, 0.09, shell) * bounds * (1.0 - smoothstep(0.28, 0.97, age))) * smokeCarve(p) * densScale * smoothstep(NEAR_SMOKE_START_M, NEAR_SMOKE_END_M, t);
      if (density > 0.0005) {
        // Soot gathers in the creases where neighbouring billows meet.
        float fold = dustMode ? 0.0 : max(1.0 - smoothstep(0.02, 0.23, cells.a), 0.6 * (1.0 - smoothstep(0.01, 0.13, eddy.a)));
        float core = 0.98 - r * 0.84 + billow * 0.54 + (flow.g - 0.5) * 0.44;
        float tongues = (cells.g - 0.5) * 0.52 + (eddy.r - 0.5) * 0.62;
        float stem = max(-lp.y, 0.0) * 0.24;
        float cooling = pow(1.0 - age, 2.4) * heatScale;
        float heat = clamp((core + tongues + stem - fold * 0.66) * cooling, 0.0, 1.65);
        vec3 emission = blackbody(900.0 + 2060.0 * heat) * (heat * heat * 9.0) * vec3(1.0, 0.76, 0.65);
        float shadow = shadowLit(p);
        float shade = clamp(dot(normalize(folded + vec3(0.0001)), frame.sunDir.xyz) * 0.5 + 0.5, 0.0, 1.0);
        vec3 soot = dustMode ? vec3(0.62, 0.55, 0.46)
          : mix(vec3(0.036, 0.030, 0.029), vec3(0.27, 0.23, 0.20), smoothstep(0.15, 0.7, age));
        vec3 light = frame.ambient.rgb * (dustMode ? 0.60 : 0.55) + sunE * (0.2 + 0.8 * shadow) * lobe * (dustMode ? shade * 0.38 : shade * shade * 0.44);
        // Smoke facing into the hot interior takes a deep orange fill.
        vec3 fill = vec3(0.62, 0.13, 0.018) * min(cooling, 2.0) * (1.0 - fold) * smoothstep(1.15, 0.35, r) * 0.24;
        vec3 scatter = dustMode ? soot * light * (0.44 + 0.96 * cells.r) : soot * light * (0.34 + 1.16 * cells.r) * (1.0 - 0.6 * fold) + fill;
        float sigma = density * (dustMode ? 3.2 : 3.6 + 5.6 * smoke + 3.4 * fold) * (1.0 - 0.46 * min(heat, 1.0)) / R;
        float stepT = exp(-sigma * dt);
        acc += trans * (1.0 - stepT) * (scatter + (dustMode ? vec3(0.0) : emission));
        trans *= stepT;
        if (trans < 0.008) break;
      }
      t += dt;
    }
  }
  if (inside && trans < NEAR_SMOKE_FLOOR) {
    acc *= (1.0 - NEAR_SMOKE_FLOOR) / max(1e-4, 1.0 - trans);
    trans = NEAR_SMOKE_FLOOR;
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
  // Share of the air march this pixel receives. The sky polynomials already hold their own air.
  float airWeight = sky ? 0.12 : 1.0;
  if (sky) {
    color = farField(cam, rd, visibleSky(rd));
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
    // Car glass is a laminated compound pane: two interfaces reflect about twice a single sheet.
    vec3 f0 = mat == 25 ? vec3(0.135) : mix(vec3(mix(0.04, 0.021, wet)), albedo, metal);
    float ndv = clamp(dot(n, V), 0.0, 1.0);
    vec3 F = fresnelSchlick(ndv, f0, rough);
    vec3 kd = (1.0 - metal) * (1.0 - F * 0.5);
    float aoTerm = mix(0.55, 1.0, ao);
    vec3 c = albedo * kd * (sunE * ndl * sunVis + gi * aoTerm);
    if ((flags < 16.0 || isArchitecturalSurface(flags)) && (mat == 17 || mat == 18)) {
      c = c * 0.12 + visibility.gba * visibility.gba * (1.0 - F) * aoTerm;
    }
    // A damp pavement carries its water film only in the smooth hollows between matte stone
    // crowns, so both specular lobes are weighted by that area. Standing water covers it all.
    bool asphalt = (mat == 1 || mat == 2 || (mat == 3 && wet > 0.0) || mat == 5) && metal < 0.5;
    float standing = asphalt ? smoothstep(0.52, 0.92, wet) : 0.0;
    float coverage = asphalt ? mix(mix(0.55, 0.10, smoothstep(0.20, 0.44, rough)), 1.0, standing) : 1.0;
    c += sunE * ggxSpec(n, V, L, max(rough, 0.04)) * ndl * sunVis * F * coverage;
    if (rough < 0.35 || wet > 0.25) {
      vec3 refl = upsample(uRefl, p, ndcZ, n, false);
      float film = 0.021 + 0.979 * pow(clamp(1.0 - ndv, 0.0, 1.0), 5.0);
      c = c * (1.0 - 0.30 * standing) + refl * mix(F, vec3(film), standing)
        * frame.fogParams.w * mix(1.0, aoTerm, rough) * coverage;
    } else if (metal > 0.5) {
      c += F * (gi * 0.65 + openShade * 0.35) * aoTerm;
    } else {
      c += gi * F * 0.5 * aoTerm;
    }
    if (flags >= 48.0) {
      // A restrained, half-neutral sky fill keeps aged metal from turning orange.
      vec3 fill = mix(vec3(dot(frame.skyHorizon.rgb, vec3(0.2126, 0.7152, 0.0722))), frame.skyHorizon.rgb, 0.45);
      float rim = 0.04 + 0.22 * max(n.y, 0.0) + 0.16 * pow(1.0 - ndv, 3.0);
      c += albedo * fill * rim * aoTerm;
      float specularSky = smoothstep(0.20, 0.92, reflect(-V, n).y);
      c += fill * metal * specularSky * (0.02 + 0.10 * dot(albedo, vec3(0.2126, 0.7152, 0.0722)));
    }
    if (mat == 22 || mat == 23 || mat == 32) {
      float glint = smoothstep(-0.08, 0.48, reflect(-V, n).y);
      c += (0.18 + 0.23 * glint) * albedo * frame.skyHorizon.rgb * aoTerm;
    }
    if (mat == 27 || mat == 28) c += canopyLight(albedo, albedo * kd * sunE * ndl * sunVis, wp, n, rd, L, sunE, dist);
    // Car paint and glass carry a clear top surface: the sky along the mirror ray, the bright
    // horizon drawn across the compound curves and a tight sun glint.
    if (mat == 24 || mat == 25 || mat == 39 || mat == 56 || mat == 59) {
      if (mat == 24 || mat == 56 || mat == 59) {
        // Champagne metal turns warmer and deeper toward its silhouette.
        c *= mix(vec3(1.0), vec3(1.03, 0.93, 0.80), (1.0 - ndv) * (1.0 - ndv));
        float sky = smoothstep(-0.24, 0.78, reflect(-V, n).y);
        c += albedo * (0.105 + 0.23 * sky) * frame.skyHorizon.rgb * aoTerm;
      } else if (mat == 25) {
        c *= vec3(0.67, 0.74, 0.78);
      }
      vec3 mirror = reflect(-V, n);
      float grazing = pow(1.0 - ndv, 3.0);
      vec3 dome = mix(frame.skyHorizon.rgb, frame.skyZenith.rgb, smoothstep(0.1, 0.75, mirror.y));
      c += dome * (0.045 + 0.17 * grazing) * (0.14 + 0.86 * smoothstep(-0.05, 0.35, mirror.y));
      float offset = (mirror.y - 0.16) / 0.07;
      c += frame.skyHorizon.rgb * exp(-offset * offset) * (0.03 + 0.16 * grazing);
      c += sunE * ggxSpec(n, V, L, 0.14) * ndl * sunVis * 0.045;
    }
    vec3 pe = palette.entries[(mat & 63) * 3 + 1].rgb;
    c += pe * emisScale * 2.2;
    // Fireball light on surfaces: active fireballs act as unshadowed blackbody point lights with a
    // soft wrap, so facades, debris and the street pick up the warm blast glow.
    int exCount = int(frame.blastInfo.w);
    for (int e = 0; e < exCount; e++) {
      vec4 ea = frame.blasts[e * 3];
      vec4 eb = frame.blasts[e * 3 + 1];
      if (eb.z <= 0.0) continue;
      float heat = eb.w > 0.0 ? pow(max(1.0 - eb.x, 0.0), 1.6) * eb.z : eb.z;
      if (heat < 0.001) continue;
      vec3 toL = ea.xyz - wp;
      float d2 = dot(toL, toL);
      if (d2 > ea.w * ea.w * (6.25 / 0.3025)) { continue; }
      vec3 Ld = toL * inversesqrt(max(d2, 1e-4));
      float R = ea.w;
      float wrap = max(dot(n, Ld) * 0.8 + 0.2, 0.0);
      vec3 fireCol = blackbody(max(frame.blasts[e * 3 + 2].w, 950.0 + 1880.0 * min(heat, 1.0)));
      float angle = R * R / (d2 + R * R);
      vec3 source = fireCol * heat * angle;
      c += albedo * kd * source * wrap * 5.0;
      if (wet > 0.1) {
        float alignment = 1.0 - dot(reflect(-V, n), Ld);
        c += source * F * wet * exp2(-2.8 * alignment / (angle + rough * rough)) * 9.0;
      }
    }
    if (mat >= 1 && mat <= 5 && n.y > 0.65 && dist < 45.0) c *= vehicleContact(wp);
    if (mat == 40) {
      // Buildings across the water lie beyond the air march.
      c = distantHaze(c, wp, rd, dist);
      airWeight = 0.0;
    } else if (mat == 34) {
      float open = smoothstep(85.0, 190.0, dist);
      // The reflection already carries surface haze, so the bay does not pool it again.
      c = mix(c, distantHaze(bayWater(cam, wp, rd, dist), vec3(wp.x, 18.0, wp.z), rd, dist), open);
      airWeight = 1.0 - open;
    }
    color = c;
  }
  // A portal aperture in front of the visible surface replaces it with the view through it.
  bool throughPortal = false;
#if PORTALS
  PortalCrossing crossing = portalCrossing(cam, rd, sky ? 4000.0 : dist);
  if (crossing.index >= 0) {
    vec4 view = portalView(cam, rd, crossing);
    color = view.rgb;
    dist = view.a;
    sky = view.a >= 2000.0;
    airWeight = sky ? 0.12 : 1.0;
    throughPortal = true;
  }
#endif

  // ---- aerial perspective: the WebGPU froxel integral, marched per pixel ----
  float marchLen = min(dist, 254.0);
  const int steps = 12;
  float span = log2(1.0 + 0.5 * marchLen);
  float cosT = dot(rd, frame.sunDir.xyz);
  float phase = 0.58 + 0.42 * (1.0 - 0.63 * 0.63) / pow(max(0.001, 1.0 + 0.63 * 0.63 - 2.0 * 0.63 * cosT), 1.5);
  vec3 shaft = frame.sunColor.rgb * frame.sunDir.w * phase * frame.fogParams.y * 0.105;
  vec3 rayleigh, aerosol, isotropic, ground;
  skyTerms(smoothstep(0.0, 1.0, frame.prevCamPos.w), 0.0, rayleigh, aerosol, isotropic, ground);
  vec3 ambientFog = frame.fogColor.rgb * 0.74 + min(vec3(3.0), skyView(rd)) * 0.20 + ground * 2.2;
  float trans = 1.0;
  float last = 0.0;
  vec3 inscatter = vec3(0.0);
  for (int s = 0; s < steps; s++) {
    // Logarithmic spacing: short steps near the camera, as in the froxel grid.
    float next = 2.0 * (exp2(span * float(s + 1) / float(steps)) - 1.0);
    vec3 x = cam + rd * mix(last, next, ign);
    float stepT = exp(-fogDensity(x) * (next - last));
    inscatter += trans * (1.0 - stepT) * (ambientFog + shaft * shadowLit(x));
    trans *= stepT;
    last = next;
  }
  color = mix(color, color * trans + inscatter, airWeight);

  // ---- blackbody fireballs, soot and dust ----
  vec4 ex = explosions(cam, rd, sky ? 4000.0 : dist, ign);
  color = color * ex.a + ex.rgb;
  // The view through a portal moves unlike the wall behind it, so it barely keeps history.
  vec3 weights = vec3(0.2126, 0.7152, 0.0722);
  float brightness = dot(color, weights);
  float emissiveShare = clamp(dot(ex.rgb, weights) / max(0.001, brightness), 0.0, 1.0);
  float reactive = max(smoothstep(1.7, 6.0, brightness) * 0.75, 0.6 * (1.0 - ex.a) * emissiveShare);
  oColor = vec4(color, throughPortal ? 0.85 : reactive);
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
  c = displayMap((c + bloom * (0.045 + 0.10 * frame.blastInfo.x)) * (1.0 - frame.grade.w * smoothstep(0.45, 1.25, vd)));
  float dither = (fract(52.9829189 * fract(dot(fc, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
  oColor = vec4(c + dither, 1.0);
}
`;
  }
}
