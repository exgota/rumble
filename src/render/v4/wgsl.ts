/**
 * WGSL shader suite for the WebGPU path of RumbleV4Renderer.
 *
 *   gbuffer      raster micro-voxel regions / oriented entities / debris / water / wires into MRT
 *   shadowmap    sun-space depth for shafts and bounce lighting
 *   direct       per-pixel ray-traced sun visibility through the occupancy brickmap + entity volumes
 *   indirect     trilinear ambient-cube transfer plus a short contact ray on desktop
 *   reflections  classified half-resolution traces, full-resolution directional reuse
 *   composite    surface shading, sky and aerial perspective, smoke and blackbody emission
 *   bloom/post   bloom, scene-linear grade and hue-preserving display mapping
 */
import { SHADER_CONSTANTS as C, f } from './shader_constants';

export const FRAME_STRUCT = /* wgsl */ `
struct Frame {
  viewProj: mat4x4<f32>,
  invViewProj: mat4x4<f32>,
  prevViewProj: mat4x4<f32>,
  sunViewProj: mat4x4<f32>,
  camPos: vec4<f32>,
  prevCamPos: vec4<f32>,
  sunDir: vec4<f32>,
  sunColor: vec4<f32>,
  skyZenith: vec4<f32>,
  skyHorizon: vec4<f32>,
  fogColor: vec4<f32>,
  fogParams: vec4<f32>,
  resolution: vec4<f32>,
  frameInfo: vec4<f32>,
  grade: vec4<f32>,
  ambient: vec4<f32>,
  camBasis: vec4<f32>,
  explosions: array<vec4<f32>, ${C.maxExplosions * 2}>,
  entityMin: vec4<f32>,
  entityMax: vec4<f32>,
  jitter: vec4<f32>,
  outputSize: vec4<f32>,
  scattering: vec4<f32>,
  quality: vec4<f32>,
  sunFootprint: vec4<f32>,
  tracks: vec4<f32>,
  smokeCarves: array<vec4<f32>, ${C.maxSmokeCarves * 2}>,
};

struct Entity {
  worldToLocal: mat4x4<f32>,
  localToWorld: mat4x4<f32>,
  dims: vec4<u32>,
  aabbMin: vec4<f32>,
  aabbMax: vec4<f32>,
  previousModel: mat4x4<f32>,
};

const GRID = vec3<f32>(${f(C.gridX)}, ${f(C.gridY)}, ${f(C.gridZ)});
const GRID_I = vec3<i32>(${C.gridX}, ${C.gridY}, ${C.gridZ});
const CHUNKS = vec3<i32>(${C.chunksX}, ${C.chunksY}, ${C.chunksZ});
const SLOT_WORDS: u32 = ${C.slotWords}u;
const SLOT_BITS: u32 = ${C.slotBits}u;
const SLOT_ALBEDO: u32 = ${C.slotAlbedo}u;
const VOXEL: f32 = ${f(C.voxel)};
const ORIGIN = vec3<f32>(${f(C.originX)}, ${f(C.originY)}, ${f(C.originZ)});
const PI: f32 = 3.14159265;

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<uniform> palette: array<vec4<f32>, 192>;
@group(1) @binding(0) var<storage, read> chunkTable: array<u32>;
@group(1) @binding(1) var<storage, read> pool: array<u32>;
@group(1) @binding(2) var<storage, read> entities: array<Entity>;
@group(1) @binding(3) var<storage, read> entityVoxels: array<u32>;
@group(1) @binding(4) var<storage, read> skyline: array<vec4<u32>>;
@group(1) @binding(5) var<storage, read> entityBins: array<vec4<u32>>;
@group(1) @binding(6) var<storage, read> irradiance: array<vec4<u32>>;
`;

// Perceptual encoding of positive HDR signals in filterable RGBA8 history.
// Log depth retains roughly constant relative precision over the whole street.
export const HISTORY_CODEC = /* wgsl */ `
fn encodeLight(rgb: vec3<f32>) -> vec3<f32> {
  let c = max(rgb, vec3<f32>(0.0));
  return sqrt(c / (1.0 + c));
}
fn decodeLight(encoded: vec3<f32>) -> vec3<f32> {
  let square = clamp(encoded * encoded, vec3<f32>(0.0), vec3<f32>(0.994));
  return square / (1.0 - square);
}
fn encodeDepth(meters: f32) -> f32 { return log2(1.0 + meters * 20.0) / 21.0; }
fn decodeDepth(encoded: f32) -> f32 { return (exp2(encoded * 21.0) - 1.0) * 0.05; }
`;

export const COMMON_FN = /* wgsl */ `
${HISTORY_CODEC}
fn pcg(v: u32) -> u32 {
  let state = v * 747796405u + 2891336453u;
  let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}
fn hash3i(c: vec3<i32>) -> u32 {
  return pcg(u32(c.x) ^ pcg(u32(c.y) ^ pcg(u32(c.z))));
}
fn hashf(h: u32) -> f32 { return f32(h & 0xffffffu) / 16777216.0; }
fn rand(state: ptr<function, u32>) -> f32 {
  *state = pcg(*state);
  return f32(*state & 0xffffffu) / 16777216.0;
}
fn srgbToLinear(c: vec3<f32>) -> vec3<f32> {
  return select(pow((c + 0.055) / 1.055, vec3<f32>(2.4)), c / 12.92, c <= vec3<f32>(0.04045));
}
fn luminance(c: vec3<f32>) -> f32 { return dot(c, vec3<f32>(0.2126, 0.7152, 0.0722)); }

fn valueNoise3(p: vec3<f32>) -> f32 {
  let i = vec3<i32>(floor(p));
  let fr = fract(p);
  let u = fr * fr * (3.0 - 2.0 * fr);
  let n000 = hashf(hash3i(i));
  let n100 = hashf(hash3i(i + vec3<i32>(1, 0, 0)));
  let n010 = hashf(hash3i(i + vec3<i32>(0, 1, 0)));
  let n110 = hashf(hash3i(i + vec3<i32>(1, 1, 0)));
  let n001 = hashf(hash3i(i + vec3<i32>(0, 0, 1)));
  let n101 = hashf(hash3i(i + vec3<i32>(1, 0, 1)));
  let n011 = hashf(hash3i(i + vec3<i32>(0, 1, 1)));
  let n111 = hashf(hash3i(i + vec3<i32>(1, 1, 1)));
  return mix(mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y), mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y), u.z);
}
fn fbm3(p: vec3<f32>) -> f32 {
  var s = 0.0; var a = 0.5; var q = p;
  for (var o = 0; o < 4; o++) { s += a * valueNoise3(q); q = q * 2.03 + vec3<f32>(1.7, 9.2, 3.1); a *= 0.5; }
  return s / 0.9375;
}

fn normalFromId(id: u32) -> vec3<f32> {
  switch (id) {
    case 0u: { return vec3<f32>(1.0, 0.0, 0.0); }
    case 1u: { return vec3<f32>(-1.0, 0.0, 0.0); }
    case 2u: { return vec3<f32>(0.0, 1.0, 0.0); }
    case 3u: { return vec3<f32>(0.0, -1.0, 0.0); }
    case 4u: { return vec3<f32>(0.0, 0.0, 1.0); }
    default: { return vec3<f32>(0.0, 0.0, -1.0); }
  }
}

@group(0) @binding(2) var skyView: texture_2d<f32>;
@group(0) @binding(3) var skySampler: sampler;

fn skyRadiance(dir: vec3<f32>, withSun: bool) -> vec3<f32> {
  let sun = frame.sunDir.xyz;
  let azimuth = dot(normalize(dir.xz + vec2<f32>(1e-7)), normalize(sun.xz));
  let uv = vec2<f32>(0.5 + 0.5 * azimuth, sqrt(max(0.0, dir.y)));
  var col = textureSampleLevel(skyView, skySampler, uv, 0.0).rgb;
  if (dir.y < 0.0) { col = mix(col, frame.fogColor.rgb, clamp(-dir.y * 5.0, 0.0, 1.0)); }
  if (withSun) {
    let disk = smoothstep(0.999925, 0.999975, dot(sun, dir));
    return col + frame.sunColor.rgb * frame.sunDir.w * disk * 24.0;
  }
  return min(col * 0.36, vec3<f32>(1.75));
}
`;

export const TRACE_FN = /* wgsl */ `
struct TraceHit {
  hit: bool,
  t: f32,
  normal: vec3<f32>,
  albedo: vec3<f32>,
  emissive: f32,
};

fn worldSlot(c: vec3<i32>) -> u32 {
  if (any(c < vec3<i32>(0)) || any(c >= CHUNKS)) { return 0u; }
  return chunkTable[u32(c.x + CHUNKS.x * (c.y + CHUNKS.y * c.z))];
}

// Robust hierarchical DDA through the chunk (3.2 m) -> sub-brick (0.8 m) -> voxel (0.2 m) brickmap.
fn traceGrid(roW: vec3<f32>, rdIn: vec3<f32>, tMaxW: f32, maxIter: i32, solar: bool) -> TraceHit {
  var res: TraceHit;
  res.hit = false;
  res.t = tMaxW;
  let rd = select(rdIn, sign(rdIn) * 1e-6 + vec3<f32>(1e-9), abs(rdIn) < vec3<f32>(1e-6));
  let ro = (roW - ORIGIN) / VOXEL;
  let invD = 1.0 / rd;
  let ta = -ro * invD;
  let tb = (GRID - ro) * invD;
  let tminV = min(ta, tb);
  let tmaxV = max(ta, tb);
  var t = max(max(tminV.x, tminV.y), max(tminV.z, 0.0));
  let tEnd = min(min(min(tmaxV.x, tmaxV.y), tmaxV.z), tMaxW / VOXEL);
  if (t >= tEnd) { return res; }
  var axis = 1;
  if (t > 0.0) {
    if (tminV.x >= tminV.y && tminV.x >= tminV.z) { axis = 0; } else if (tminV.y >= tminV.z) { axis = 1; } else { axis = 2; }
  }
  let pos = rd > vec3<f32>(0.0);
  var v = clamp(vec3<i32>(floor(ro + rd * (t + 1e-4))), vec3<i32>(0), GRID_I - vec3<i32>(1));
  for (var i = 0; i < maxIter; i++) {
    if (any(v < vec3<i32>(0)) || any(v >= GRID_I)) { break; }
    let c = v >> vec3<u32>(4u);
    let slot = worldSlot(c);
    var bmin: vec3<f32>;
    var size: f32;
    if (slot == 0u) {
      let column = skyline[u32(c.x + c.z * CHUNKS.x)];
      let roofs = select(column.y, column.x, pos.z);
      var ceiling = select(roofs >> 16u, roofs & 65535u, pos.x);
      if (solar && pos.x && !pos.z) {
        ceiling = skyline[u32(c.x + (c.z + CHUNKS.z) * CHUNKS.x)].x;
      }
      if (pos.y && u32(v.y) >= ceiling) { break; }
      let emptyRegion = (column.w & (1u << (u32(c.y) >> 2u))) == 0u;
      bmin = vec3<f32>(select(c * 16, (c >> vec3<u32>(2u)) * 64, emptyRegion));
      size = select(16.0, 64.0, emptyRegion);
    } else {
      let base = (slot - 1u) * SLOT_WORDS;
      let l = v & vec3<i32>(15);
      let sbc = l >> vec3<u32>(2u);
      let sb = u32(sbc.x + 4 * (sbc.y + 4 * sbc.z));
      if ((pool[base + (sb >> 5u)] & (1u << (sb & 31u))) == 0u) {
        bmin = vec3<f32>((v >> vec3<u32>(2u)) * 4);
        size = 4.0;
      } else {
        let lb = l & vec3<i32>(3);
        let b = u32(lb.x + 4 * (lb.y + 4 * lb.z));
        if ((pool[base + SLOT_BITS + sb * 2u + (b >> 5u)] & (1u << (b & 31u))) != 0u) {
          res.hit = true;
          res.t = t * VOXEL;
          var n = vec3<f32>(0.0);
          n[axis] = select(1.0, -1.0, pos[axis]);
          res.normal = n;
          let alb = unpack4x8unorm(pool[base + SLOT_ALBEDO + sb]);
          res.albedo = srgbToLinear(alb.rgb);
          res.emissive = alb.a * 255.0 / 60.0;
          return res;
        }
        bmin = vec3<f32>(v);
        size = 1.0;
      }
    }
    let bmax = bmin + vec3<f32>(size);
    let tt = (select(bmin, bmax, pos) - ro) * invD;
    if (tt.x < tt.y && tt.x < tt.z) { axis = 0; } else if (tt.y < tt.z) { axis = 1; } else { axis = 2; }
    t = tt[axis];
    if (t >= tEnd) { break; }
    var nv = clamp(vec3<i32>(floor(ro + rd * t)), vec3<i32>(bmin), vec3<i32>(bmax) - vec3<i32>(1));
    nv[axis] = select(i32(bmin[axis]) - 1, i32(bmax[axis]), pos[axis]);
    v = nv;
  }
  return res;
}

fn entityVoxel(offset: u32, idx: u32) -> u32 {
  let i = offset + idx;
  return (entityVoxels[i >> 2u] >> ((i & 3u) * 8u)) & 0xffu;
}

// Oriented entity volume: transform the ray into local voxel space (t stays in world units).
fn traceEntity(e: Entity, roW: vec3<f32>, rdW: vec3<f32>, tMaxW: f32) -> TraceHit {
  var res: TraceHit;
  res.hit = false;
  res.t = tMaxW;
  // world AABB reject
  let invW = 1.0 / select(rdW, vec3<f32>(1e-6), abs(rdW) < vec3<f32>(1e-6));
  let wa = (e.aabbMin.xyz - roW) * invW;
  let wb = (e.aabbMax.xyz - roW) * invW;
  let wmin = max(max(min(wa.x, wb.x), min(wa.y, wb.y)), max(min(wa.z, wb.z), 0.0));
  let wmax = min(min(max(wa.x, wb.x), max(wa.y, wb.y)), min(max(wa.z, wb.z), tMaxW));
  if (wmin > wmax) { return res; }
  let ro = (e.worldToLocal * vec4<f32>(roW, 1.0)).xyz;
  var rd = (e.worldToLocal * vec4<f32>(rdW, 0.0)).xyz;
  rd = select(rd, vec3<f32>(1e-7), abs(rd) < vec3<f32>(1e-7));
  let dims = vec3<f32>(e.dims.xyz);
  let invD = 1.0 / rd;
  let ta = -ro * invD;
  let tb = (dims - ro) * invD;
  let tminV = min(ta, tb);
  let tmaxV = max(ta, tb);
  var t = max(max(tminV.x, tminV.y), max(tminV.z, 0.0));
  let tEnd = min(min(min(tmaxV.x, tmaxV.y), tmaxV.z), tMaxW);
  if (t >= tEnd) { return res; }
  var axis = 1;
  if (tminV.x >= tminV.y && tminV.x >= tminV.z) { axis = 0; } else if (tminV.y >= tminV.z) { axis = 1; } else { axis = 2; }
  let di = vec3<i32>(e.dims.xyz);
  var v = clamp(vec3<i32>(floor(ro + rd * (t + 1e-5))), vec3<i32>(0), di - vec3<i32>(1));
  let stepI = vec3<i32>(sign(rd));
  let tDelta = abs(invD);
  var tNext = (vec3<f32>(v) + select(vec3<f32>(0.0), vec3<f32>(1.0), rd > vec3<f32>(0.0)) - ro) * invD;
  let maxSteps = i32(e.dims.x + e.dims.y + e.dims.z) + 2;
  for (var i = 0; i < maxSteps; i++) {
    let m = entityVoxel(e.dims.w, u32(v.x + di.x * (v.y + di.y * v.z)));
    if (m != 0u) {
      res.hit = true;
      res.t = t;
      var nl = vec3<f32>(0.0);
      nl[axis] = -f32(stepI[axis]);
      res.normal = normalize((e.localToWorld * vec4<f32>(nl, 0.0)).xyz);
      let mi = (m & 63u) * 3u;
      res.albedo = palette[mi].rgb * select(1.0, 0.25, (m & 64u) != 0u);
      res.emissive = length(palette[mi + 1u].rgb);
      return res;
    }
    if (tNext.x < tNext.y && tNext.x < tNext.z) { axis = 0; } else if (tNext.y < tNext.z) { axis = 1; } else { axis = 2; }
    t = tNext[axis];
    if (t >= tEnd) { break; }
    v[axis] += stepI[axis];
    tNext[axis] += tDelta[axis];
  }
  return res;
}

const RAY_SHADOW: u32 = 1u;
const RAY_SECONDARY: u32 = 2u;

// Walk just the ray segment inside the dynamic scene. Keeping this walk separate
// lets static skyline exits remain valid even for entities flying above the roofs.
fn candidateEntities(ro: vec3<f32>, rd: vec3<f32>, distanceM: f32) -> vec3<u32> {
  var mask = entityBins[${C.regionCount}].xyz;
  if (any(frame.entityMin.xyz > frame.entityMax.xyz)) { return mask; }
  let size = ${f(C.regionSize)};
  let origin = (ro - ORIGIN) / size;
  let direction = select(rd, vec3<f32>(1e-7), abs(rd) < vec3<f32>(1e-7));
  let inv = 1.0 / direction;
  let a = (frame.entityMin.xyz - origin) * inv;
  let b = (frame.entityMax.xyz - origin) * inv;
  let lo = min(a, b); let hi = max(a, b);
  let t0 = max(0.0, max(lo.x, max(lo.y, lo.z)));
  let t1 = min(distanceM / size, min(hi.x, min(hi.y, hi.z)));
  if (t0 >= t1) { return mask; }
  let bounds = vec3<i32>(${C.regionsX}, ${C.regionsY}, ${C.regionsZ});
  var cell = clamp(vec3<i32>(floor(origin + direction * t0)), vec3<i32>(0), bounds - 1);
  let step = vec3<i32>(sign(direction));
  var next = (vec3<f32>(cell) + max(sign(direction), vec3<f32>(0.0)) - origin) * inv;
  for (var i = 0; i < ${C.regionsX + C.regionsY + C.regionsZ}; i++) {
    mask |= entityBins[u32(cell.x + bounds.x * (cell.y + bounds.y * cell.z))].xyz;
    let axis = select(select(2, 1, next.y < next.z), 0, next.x < min(next.y, next.z));
    if (next[axis] >= t1) { break; }
    cell[axis] += step[axis];
    if (cell[axis] < 0 || cell[axis] >= bounds[axis]) { break; }
    next[axis] += abs(inv[axis]);
  }
  return mask;
}

fn traceScene(ro: vec3<f32>, rd: vec3<f32>, tMax: f32, maxIter: i32, kind: u32) -> TraceHit {
  var best = traceGrid(ro, rd, tMax, maxIter, kind == RAY_SHADOW);
  if (kind == RAY_SHADOW && best.hit) { return best; }
  let candidates = candidateEntities(ro, rd, best.t);
  for (var word = 0u; word < 3u; word++) {
    var bits = candidates[word];
    while (bits != 0u) {
      let i = word * 32u + countTrailingZeros(bits);
      bits &= bits - 1u;
      let h = traceEntity(entities[i], ro, rd, best.t);
      if (h.hit && h.t < best.t) {
        best = h;
        if (kind == RAY_SHADOW) { return best; }
      }
    }
  }
  return best;
}

fn sunVisibility(p: vec3<f32>, n: vec3<f32>, offset: f32) -> f32 {
  let L = frame.sunDir.xyz;
  if (dot(n, L) <= 0.0) { return 0.0; }
  let h = traceScene(p + n * offset, L, 260.0, 320, RAY_SHADOW);
  return select(1.0, 0.0, h.hit);
}

@group(2) @binding(10) var hitShadowMap: texture_depth_2d;
@group(2) @binding(11) var hitShadowSampler: sampler_comparison;

// Secondary rays see a wide lighting footprint. Use the shadow map inside its
// frustum and trace only outside. Primary sun visibility remains voxel-exact.
fn secondaryVisibility(p: vec3<f32>, normal: vec3<f32>) -> f32 {
  let c = frame.sunViewProj * vec4<f32>(p + normal * 0.10, 1.0);
  if (any(abs(c.xy) > vec2<f32>(0.999)) || c.z < 0.0 || c.z > 1.0) {
    let h = traceScene(p + normal * 0.06, frame.sunDir.xyz, 160.0, 192, RAY_SHADOW);
    return select(1.0, 0.0, h.hit);
  }
  return textureSampleCompareLevel(hitShadowMap, hitShadowSampler, c.xy * vec2<f32>(0.5, -0.5) + 0.5, c.z - 0.00010);
}

// Radiance leaving a traced hit toward the ray origin (sun bounce with secondary visibility,
// sky fill, warm emissives). This is the 1st bounce; the sky/ground ambient term approximates the 2nd.
fn hitRadiance(h: TraceHit, ro: vec3<f32>, rd: vec3<f32>) -> vec3<f32> {
  let p = ro + rd * h.t;
  let L = frame.sunDir.xyz;
  let ndl = max(dot(h.normal, L), 0.0);
  var direct = vec3<f32>(0.0);
  if (ndl > 0.0) {
    direct = frame.sunColor.rgb * frame.sunDir.w * ndl * secondaryVisibility(p, h.normal);
  }
  let skyAmb = mix(frame.ambient.rgb, skyRadiance(vec3<f32>(0.0, 1.0, 0.0), false), 0.5 + 0.5 * h.normal.y);
  return h.albedo * (direct + skyAmb * 0.55) + h.albedo * h.emissive * 1.6;
}

fn reconstructWorld(px: vec2<f32>, depth: f32) -> vec3<f32> {
  let uv = px * frame.resolution.zw;
  let ndc = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, depth, 1.0);
  let w = frame.invViewProj * ndc;
  return w.xyz / w.w;
}
`;

const WORLD_VERTEX = /* wgsl */ `
struct Face { corner: u32, details: u32, offsets: u32 }
@group(2) @binding(1) var<storage, read> worldFaces: array<Face>;
@group(2) @binding(2) var<storage, read> visibleFaces: array<u32>;

// Narrow the one-cell open trench to the actual cable slot. Both lips
// belong to the neighbouring destructible road cells. The fit is shared by
// the main draw, occlusion prepass and sun, including after a fracture.
fn streetCorner(c: vec3<f32>, attributes: u32) -> vec3<f32> {
  var p = ORIGIN + c * VOXEL;
  p.y += f32(bitcast<i32>(attributes) >> 20u) * 0.001;
  let centers = frame.tracks.xy;
  let offset = p.x - select(centers.x, centers.y, p.x > 0.5 * (centers.x + centers.y));
  if (abs(offset) < 0.51 * VOXEL && p.z >= frame.tracks.z && (attributes & 63u) <= 5u) {
    p.x += sign(offset) * (frame.tracks.w - VOXEL * 0.5);
  }
  return p;
}

// Reuse the same 1,024-quad index range per instance. Padding in the
// final range collapses to a degenerate triangle, never to a stale face.
fn unpackFace(vertex: u32, instance: u32) -> vec2<u32> {
  let index = instance * 1024u + (vertex >> 2u);
  if (index >= visibleFaces[0]) { return vec2<u32>(0u); }
  let vi = vertex & 3u;
  let face = worldFaces[visibleFaces[index + 1u]];
  let normal = face.corner >> 29u;
  let axis = normal / 2u;
  let u = (face.details >> 16u) & 31u;
  let v = (face.details >> 21u) & 31u;
  let firstU = ((u ^ v) >> 4u) == (normal & 1u);
  let strides = array<i32, 3>(1, 1024, 524288);
  let du = i32((u & 15u) + 1u) * select(1, -1, u >= 16u) * strides[(axis + 1u) % 3u];
  let dv = i32((v & 15u) + 1u) * select(1, -1, v >= 16u) * strides[(axis + 2u) % 3u];
  let span = select(0, du, vi == 2u || vi == select(3u, 1u, firstU)) +
             select(0, dv, vi == 2u || vi == select(1u, 3u, firstU));
  let ao = (face.details >> (8u + vi * 2u)) & 3u;
  let grade = (face.details >> 26u) * 5u;
  let offset = extractBits(bitcast<i32>(face.offsets), vi * 8u, 8u);
  let details = (face.details & 255u) | (ao << 8u) | (grade << 10u) | (u32(offset) << 20u);
  return vec2<u32>(face.corner + u32(span), details);
}
`;

export function gbufferShader(): string {
  return /* wgsl */ `
${FRAME_STRUCT}
${COMMON_FN}
${WORLD_VERTEX}
@group(0) @binding(4) var street: texture_2d<f32>;
@group(0) @binding(5) var surfaceMaps: texture_2d_array<f32>;
@group(0) @binding(6) var surfaceSampler: sampler;

fn materialSample(p: vec2<f32>, metres: f32, layer: i32, pixel: f32) -> vec4<f32> {
  let level = log2(max(1.0, pixel * 512.0 / metres));
  return textureSampleLevel(surfaceMaps, surfaceSampler, p / metres, layer, level);
}

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) voxelPos: vec3<f32>,
  @location(2) @interpolate(flat) normalId: u32,
  @location(3) @interpolate(flat) mat: u32,
  @location(4) ao: f32,
  @location(5) worldNormal: vec3<f32>,
  @location(6) @interpolate(flat) kind: u32,
  @location(7) previousClip: vec4<f32>,
};

struct GOut {
  @location(0) albedo: vec4<f32>,
  @location(1) normal: vec4<f32>,
  @location(2) material: vec4<f32>,
  @location(3) motion: vec4<f32>,
};

fn decodeCorner(w0: u32) -> vec3<f32> {
  return vec3<f32>(f32(w0 & 1023u), f32((w0 >> 10u) & 511u), f32((w0 >> 19u) & 1023u));
}

@vertex
fn vsWorld(@builtin(vertex_index) vi: u32, @builtin(instance_index) inst: u32) -> VsOut {
  let packed = unpackFace(vi, inst);
  var o: VsOut;
  let c = decodeCorner(packed.x);
  let wp = streetCorner(c, packed.y);
  o.pos = frame.viewProj * vec4<f32>(wp, 1.0);
  o.worldPos = wp;
  o.voxelPos = c;
  o.normalId = packed.x >> 29u;
  o.mat = packed.y & 255u;
  o.ao = f32((packed.y >> 8u) & 3u) / 3.0;
  o.worldNormal = normalFromId(o.normalId) - vec3<f32>(0.0, 0.0, f32((packed.y >> 10u) & 1023u) * 0.001);
  o.kind = 0u;
  return o;
}

@vertex
fn vsEntity(@location(0) packed: vec2<u32>, @builtin(instance_index) inst: u32) -> VsOut {
  var o: VsOut;
  let e = entities[inst];
  let c = decodeCorner(packed.x);
  let wp = (e.localToWorld * vec4<f32>(c, 1.0)).xyz;
  o.pos = frame.viewProj * vec4<f32>(wp, 1.0);
  o.worldPos = wp;
  o.voxelPos = c;
  o.normalId = packed.x >> 29u;
  o.mat = packed.y & 255u;
  o.ao = f32((packed.y >> 8u) & 3u) / 3.0;
  let face = normalFromId(o.normalId);
  let detail = bitcast<i32>(packed.y);
  let gradient = vec3<f32>(f32(extractBits(detail, 10u, 7u)), f32(extractBits(detail, 17u, 7u)), f32(extractBits(detail, 24u, 7u)));
  let smoothSurface = o.mat == 24u || o.mat == 25u || o.mat >= 35u;
  let strength = select(0.08, 0.70, smoothSurface);
  let local = mix(face, normalize(gradient + face * 0.75), strength);
  o.worldNormal = normalize((e.localToWorld * vec4<f32>(local, 0.0)).xyz);
  o.previousClip = frame.prevViewProj * (e.previousModel * vec4<f32>(c, 1.0));
  o.kind = select(1u, 2u, (u32(e.aabbMin.w) & 2u) != 0u);
  return o;
}

struct Debris {
  posSize: vec4<f32>,
  rot: vec4<f32>,
  info: vec4<f32>,
  previousPosSize: vec4<f32>,
  previousRot: vec4<f32>,
};
@group(2) @binding(0) var<storage, read> debris: array<Debris>;

fn quatRotate(q: vec4<f32>, v: vec3<f32>) -> vec3<f32> {
  let t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}

fn debrisVertex(vi: u32, inst: u32) -> VsOut {
  var o: VsOut;
  let d = debris[inst];
  let face = vi / 6u;
  var corners = array<vec2<f32>, 6>(vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 0.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 1.0));
  let corner = corners[vi % 6u];
  let n = normalFromId(face);
  let axis = face / 2u;
  let positive = (face & 1u) == 0u;
  var c = vec3<f32>(0.0);
  let u = (axis + 1u) % 3u;
  let v = (axis + 2u) % 3u;
  c[axis] = select(0.0, 1.0, positive);
  if (positive) { c[u] = corner.x; c[v] = corner.y; } else { c[u] = corner.y; c[v] = corner.x; }
  let material = u32(d.info.x) & 63u;
  var shape = vec3<f32>(1.0, 0.8, 0.92);
  if (material <= 5u) { shape = vec3<f32>(1.18, 0.25 + 0.35 * d.info.y, 0.8); }
  if (material == 6u || material == 7u) { shape = vec3<f32>(1.15, 0.47, 0.72); }
  if (material >= 14u && material <= 16u) { shape = vec3<f32>(0.52, 1.6 + 1.50 * d.info.y, 0.34); }
  if (material == 17u || material == 18u) { shape = vec3<f32>(0.68, 1.24, 0.08); }
  if (material == 33u) { shape = vec3<f32>(0.78, max(1.0, d.info.w), 0.78); }
  let local = (c - 0.5) * d.posSize.w * shape;
  let wp = d.posSize.xyz + quatRotate(d.rot, local);
  o.pos = frame.viewProj * vec4<f32>(wp, 1.0);
  o.worldPos = wp;
  o.voxelPos = c;
  o.normalId = face;
  o.mat = u32(d.info.x);
  o.ao = select(1.0, d.info.z, material == 33u);
  o.worldNormal = quatRotate(d.rot, n);
  o.previousClip = frame.prevViewProj * vec4<f32>(d.previousPosSize.xyz + quatRotate(d.previousRot, local), 1.0);
  o.kind = 3u;
  return o;
}

@vertex
fn vsDebris(@builtin(vertex_index) vi: u32, @builtin(instance_index) inst: u32) -> VsOut {
  return debrisVertex(vi, inst);
}

@vertex
fn vsShadowDebris(@builtin(vertex_index) vi: u32, @builtin(instance_index) inst: u32) -> @builtin(position) vec4<f32> {
  if (distance(debris[inst].posSize.xyz, frame.camPos.xyz) > 30.0) { return vec4<f32>(2.0, 2.0, 2.0, 1.0); }
  return frame.sunViewProj * vec4<f32>(debrisVertex(vi, inst).worldPos, 1.0);
}

@fragment
fn fsVoxel(i: VsOut) -> GOut {
  var o: GOut;
  let nl = normalFromId(i.normalId);
  let cell = vec3<i32>(floor(i.voxelPos - nl * 0.5));
  let m = i.mat & 63u;
  let scorched = (i.mat & 64u) != 0u;
  let p0 = palette[m * 3u];
  let p1 = palette[m * 3u + 1u];
  let flags = u32(palette[m * 3u + 2u].x);
  var albedo = p0.rgb;
  var rough = p0.a;
  var metal = p1.a;
  var wet = 0.0;
  let h = hash3i(cell);
  let h1 = hashf(h);
  let h2 = hashf(pcg(h));
  // face uv inside the voxel
  let fp = fract(i.voxelPos);
  var uv: vec2<f32>;
  let axis = i.normalId / 2u;
  if (axis == 0u) { uv = fp.zy; } else if (axis == 1u) { uv = fp.xz; } else { uv = fp.xy; }
  let edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  let railFootprint = clamp(fwidth(i.voxelPos.x) * 0.5, 0.01, 0.45);
  // World-scale surface patterns (siding rows, brick courses, timber grain, street wetness) are
  // authored for 0.2 m world voxels. Finer entity volumes skip them.
  let worldVoxel = i.kind == 0u;
  let pixel = 2.0 * frame.camBasis.w * frame.resolution.w / i.pos.w;
  var microNormal = vec3<f32>(0.0);
  var fissure = 0.0;
  let asphaltTop = worldVoxel && axis == 1u && (m == 1u || m == 2u || m == 5u);
  var bevel = mix(0.8, 1.0, smoothstep(0.0, 0.075, edge));
  if (i.kind == 2u) { bevel = mix(0.86, 1.0, smoothstep(0.0, 0.1, edge)); }
  var road = vec4<f32>(0.0);
  if (worldVoxel && axis == 1u && (flags & 16u) != 0u) {
    road = textureSampleLevel(street, skySampler, (i.worldPos.xz - ORIGIN.xz) / (GRID.xz * VOXEL), 0.0);
  }
  if (asphaltTop) {
    // Continuous asphalt on the road plane: aggregate grain + patch repairs in world space hide the
    // 0.2 m grid (the city stamps dry/wet asphalt per voxel; the shader owns wetness instead).
    let wp = i.worldPos;
    let aggregate = materialSample(wp.xz, 4.0, 0, pixel);
    let wear = materialSample(wp.xz + road.ba * 0.082, 3.7, 4, pixel);
    let grain = aggregate.r;
    fissure = (1.0 - smoothstep(0.23, 0.44, wear.r)) * smoothstep(0.23, 0.66, road.r);
    let seams = abs(fract(wp.xz * vec2<f32>(0.57, 0.36) + road.ba * 0.14 + grain * 0.018) - 0.5);
    let joint = smoothstep(0.002, 0.009, min(seams.x, seams.y));
    albedo = palette[3u].rgb * (0.42 + 1.02 * road.r + 0.86 * road.b) * (0.25 + grain * 1.6) * (0.48 + wear.r);
    let slope = (aggregate.gb - 0.502) * 1.8 + (wear.gb - 0.502) * (0.9 + fissure);
    microNormal = vec3<f32>(slope.x, 0.0, -slope.y);
    if (m == 5u) {
      let paint = smoothstep(0.17, 0.31, min(fp.x, 1.0 - fp.x)) * smoothstep(0.52, 0.77, road.r + (grain - 0.5) * 0.52);
      albedo = mix(albedo, p0.rgb * 0.52, paint);
    }
    bevel = mix(0.24, 1.0, joint) * (1.0 - 0.74 * fissure);
  } else {
    // per-voxel colour jitter (the micro-voxel signature)
    albedo *= (0.936 + 0.127 * h1) * vec3<f32>(1.0 + (h2 - 0.5) * 0.06, 1.0, 1.0 - (h2 - 0.5) * 0.05);
  }
  if (i.kind == 2u && m < 35u) {
    // Worn enamel, exposed steel and a broken-in brass finish. Texture
    // coordinates are local so every scratch stays put as the camera moves.
    let coord = i.voxelPos;
    let surface = textureSampleLevel(street, skySampler, fract((coord.xz + coord.y * vec2<f32>(0.76, 0.27)) * 0.016), 0.0);
    let grain = hashf(hash3i(vec3<i32>(floor(coord * 8.0))));
    let wear = (1.0 - smoothstep(0.0, 0.05, edge)) * smoothstep(0.48, 0.74, surface.b + 0.08 * grain);
    let patina = 0.36 + surface.g * 0.93 + grain * 0.62;
    if (m == 7u || m == 9u || m == 31u || m == 32u) {
      if (m == 7u || m == 9u) {
        let enamel = mix(vec3<f32>(0.063, 0.058, 0.054), vec3<f32>(0.27, 0.087, 0.035), 0.28 * surface.r);
        albedo = enamel;
        metal = 0.69;
        rough = 0.47;
        if (axis == 0u && coord.y > 6.0 && coord.y < 12.5) {
          let stripe = fract((coord.z + abs(coord.y - 9.25) * 0.72) / 4.0);
          let yellow = smoothstep(0.33, 0.50, surface.g + 0.38 * grain);
          albedo = mix(vec3<f32>(0.028, 0.026, 0.022), vec3<f32>(0.72, 0.41, 0.047), select(0.0, yellow, stripe > 0.54));
          metal = 0.29;
        }
      }
      if (m == 32u) { albedo *= vec3<f32>(0.70, 0.70, 0.72); }
      albedo = mix(albedo * patina, vec3<f32>(0.34, 0.31, 0.29), wear * 0.40);
      rough = clamp(rough + 0.16 * (surface.b - 0.5) - wear * 0.14, 0.36, 0.76);
      bevel = 1.0;
    }
  }
  if (m == 14u && worldVoxel) {
    let moulding = abs(fract(i.voxelPos.y * 2.0) - 0.5);
    albedo *= mix(0.76, 0.92, smoothstep(0.0, 0.1, moulding));
    bevel = 1.0;
  }
  if (m == 24u || m == 25u || m >= 35u) { bevel = mix(0.97, 1.0, smoothstep(0.0, 0.08, edge)); }
  if ((flags & 8u) != 0u && worldVoxel) {
    let pane = select(i.voxelPos.x, i.voxelPos.z, axis == 0u);
    let blinds = smoothstep(0.82, 0.92, fract(i.worldPos.y * 13.0));
    let streak = hashf(pcg(u32(floor(pane * 12.0))));
    albedo *= (0.70 + 0.40 * streak) * (1.0 - 0.22 * blinds);
    bevel = 1.0;
  }
  let vertical = axis != 1u;
  if ((flags & 1u) != 0u && vertical && worldVoxel) {
    // clapboard siding rows
    bevel = 1.0;
    let fy = fract(i.voxelPos.y);
    albedo *= mix(0.69, 0.86, smoothstep(0.0, 0.2, fy)) * select(1.0, 1.05, fy > 0.88);
  }
  let brick = (flags & 2u) != 0u;
  let paint = (flags & 1u) != 0u || (m >= 14u && m <= 16u);
  if (worldVoxel && (brick || paint || m == 3u || m == 20u || m == 19u)) {
    let coord = select(i.worldPos.xz, vec2<f32>(select(i.worldPos.x, i.worldPos.z, axis == 0u), -i.worldPos.y), vertical);
    let size = select(2.5, select(1.4, 1.8, brick), paint || brick);
    let grain = materialSample(coord, size, select(1, select(2, 3, brick), paint || brick), pixel);
    let strength = select(1.18, select(0.29, 0.76, brick), paint || brick);
    albedo *= max(0.18, 1.0 + strength * (2.0 * grain.r - 1.0));
    rough = mix(rough, grain.a, 0.33);
    let slope = (grain.gb - 0.502) * select(1.2, 0.72, paint || brick);
    microNormal = select(vec3<f32>(slope.x, 0.0, -slope.y), select(vec3<f32>(slope, 0.0), vec3<f32>(0.0, slope.y, slope.x), axis == 0u), vertical);
    if (brick) { bevel = 1.0; }
  }
  if ((flags & 64u) != 0u && worldVoxel) {
    let g = select(i.voxelPos.x + i.voxelPos.z, i.voxelPos.y, vertical);
    albedo *= 0.9 + 0.1 * sin(g * 31.0 + h1 * 6.0);
  }
  if ((flags & 32u) != 0u) {
    let leaf = hashf(hash3i(vec3<i32>(floor(i.voxelPos * 3.0))));
    albedo *= (0.63 + 0.74 * h2) * (0.58 + 1.1 * leaf);
    rough = 0.95;
  }
  let wetFlag = (flags & 4u) != 0u;
  if ((flags & 16u) != 0u && axis == 1u && worldVoxel) {
    // Water collects along shallow wheel ruts. Keep the film continuous
    // through worn lane paint with broken edges at the aggregate scale.
    let basin = road.g + (road.b - 0.5) * 0.23 - 0.15 * fissure;
    let puddle = smoothstep(0.425, 0.535, basin + (h2 - 0.5) * 0.046);
    wet = select(puddle * 0.85, mix(0.14, 1.0, puddle), asphaltTop);
  } else if (wetFlag) { wet = 1.0; }
  if (m == 4u && axis == 1u && worldVoxel) {
    // Rail top face: a polished ~8 cm head down the middle of the cell (rails run along z on
    // California St), dull flangeway grooves either side.
    let steel = 1.0 - smoothstep(0.2 - railFootprint, 0.2 + railFootprint, abs(fp.x - 0.5));
    albedo *= mix(0.26, 1.0, steel);
    rough = mix(0.52, 0.105, steel);
    wet = mix(0.25, 1.0, steel);
  }
  if (asphaltTop && i.worldPos.z >= frame.tracks.z) {
    let delta = abs(frame.tracks.xy - i.worldPos.x);
    let lip = min(delta.x, delta.y) - frame.tracks.w;
    let rim = 1.0 - smoothstep(0.085 - railFootprint * VOXEL, 0.085 + railFootprint * VOXEL, lip);
    let head = smoothstep(0.05, 0.07, lip);
    albedo = mix(albedo, mix(vec3<f32>(0.13, 0.11, 0.088), vec3<f32>(0.33, 0.29, 0.22), head), rim);
    metal = rim * 0.87;
    wet = mix(wet, 0.85, rim);
  }
  var emissive = 0.0;
  if (length(p1.rgb) > 0.0) {
    emissive = 0.72 + 0.56 * hashf(hash3i(vec3<i32>(cell.x >> 1, cell.y >> 2, cell.z >> 1)));
  }
  // Cinders: a few scorched rim voxels keep glowing specks (4 cm sub-cells), not whole faces.
  let cinderSpeck = hashf(hash3i(vec3<i32>(floor(i.voxelPos * 5.0)) + vec3<i32>(17, 3, 5))) > 0.72 && edge > 0.12;
  let cinder = scorched && h1 > 0.975 && cinderSpeck;
  if (scorched) {
    albedo *= 0.2;
    rough = 0.95;
    wet = 0.0;
    if (cinder) { emissive = 0.0; albedo = vec3<f32>(0.9, 0.32, 0.06); }
  }
  albedo *= bevel;
  // wet darkening (porous) + glossier response
  albedo *= mix(1.0, 0.72, wet * (1.0 - metal));
  // damp film stays slightly blurry; only standing water (and wet steel) approach mirror roughness
  if (asphaltTop && !scorched) {
    rough = mix(0.34, 0.09, wet);
  } else if (m != 4u) {
    rough = mix(rough, select(0.08, 0.16, metal > 0.5), wet * wet);
  }
  var emisOut = emissive * select(1.0, 0.28, i.kind == 2u);
  if (i.kind == 3u && m == 33u) { emisOut = 0.2 + 8.0 * i.ao; }
  if (worldVoxel && m == 26u) { emisOut *= 0.38; }
  if (cinder) { emisOut = 1.6; }
  let kindFlag = select(0.0, 16.0, i.kind != 0u) + select(0.0, 32.0, i.kind == 2u);
  o.albedo = vec4<f32>(sqrt(clamp(albedo, vec3<f32>(0.0), vec3<f32>(1.0))), i.ao);
  let ripple = select(vec2<f32>(0.0), (road.ba - 0.5) * vec2<f32>(0.032, 0.065), asphaltTop);
  o.normal = vec4<f32>(normalize(i.worldNormal + microNormal * (1.0 - 0.90 * wet) + vec3<f32>(ripple.x, 0.0, ripple.y)), emisOut + kindFlag);
  o.material = vec4<f32>(f32(select(m, 33u, cinder)) / 255.0, rough, metal, wet);
  // Static geometry is reconstructed from depth in the temporal pass. A row is
  // tied to the entity, not the table index, so visibility changes cannot swap velocities.
  if (!worldVoxel && i.kind != 6u) {
    let previousUv = i.previousClip.xy / max(1e-5, i.previousClip.w) * vec2<f32>(0.5, -0.5) + 0.5 - frame.jitter.zw;
    o.motion = vec4<f32>(previousUv - (i.pos.xy * frame.resolution.zw - frame.jitter.xy), i.previousClip.w, 1.0);
  }
  return o;
}

// Only the three camera-facing faces of each leaf cube can be seen.
@vertex
fn vsLeaf(@location(0) leaf: vec4<f32>, @builtin(vertex_index) vi: u32) -> VsOut {
  var o: VsOut;
  let corners = array<vec2<f32>, 6>(vec2<f32>(0.0,0.0), vec2<f32>(1.0,0.0), vec2<f32>(1.0,1.0),
    vec2<f32>(0.0,0.0), vec2<f32>(1.0,1.0), vec2<f32>(0.0,1.0));
  let k = corners[vi % 6u];
  let axis = vi / 6u;
  let plus = frame.camPos[axis] > leaf[axis];
  var c = vec3<f32>(0.0);
  c[axis] = select(0.0, 1.0, plus);
  c[(axis + 1u) % 3u] = select(k.y, k.x, plus);
  c[(axis + 2u) % 3u] = select(k.x, k.y, plus);
  o.worldPos = leaf.xyz + (c - 0.5) * abs(leaf.w);
  o.pos = frame.viewProj * vec4<f32>(o.worldPos, 1.0);
  o.voxelPos = c + floor(leaf.xyz * 16.0);
  o.normalId = axis * 2u + select(1u, 0u, plus);
  o.worldNormal = normalFromId(o.normalId);
  o.mat = select(28u, 27u, leaf.w > 0.0);
  o.ao = 1.0;
  o.kind = 6u;
  return o;
}

// Surveyed building envelopes across the water are outside the playable
// world grid. Rasterize their actual depths for parallax and atmospheric fade.
@vertex
fn vsDistrict(@location(0) position: vec4<f32>, @location(1) surface: vec4<f32>) -> VsOut {
  var o: VsOut;
  o.pos = frame.viewProj * vec4<f32>(position.xyz, 1.0);
  o.worldPos = position.xyz;
  o.worldNormal = surface.xyz;
  o.voxelPos = vec3<f32>(position.w, surface.w, 0.0);
  return o;
}

@fragment
fn fsDistrict(i: VsOut) -> GOut {
  var o: GOut;
  let n = i.worldNormal;
  let tint = i.voxelPos.x;
  let course = (i.voxelPos.y - i.worldPos.y) / 3.45;
  let bay = dot(abs(n.zx), i.worldPos.xz) / (1.42 + tint * 0.84);
  let panes = abs(fract(vec2<f32>(bay, course)) - 0.5);
  let opening = (1.0 - smoothstep(0.29, 0.4, panes.x)) * (1.0 - smoothstep(0.21, 0.29, panes.y));
  let wall = mix(vec3<f32>(0.25, 0.24, 0.22), vec3<f32>(0.61, 0.46, 0.31), tint);
  let color = wall * (1.0 - opening * 0.72) * (0.88 + 0.12 * abs(n.x));
  o.albedo = vec4<f32>(sqrt(color), 1.0);
  o.normal = vec4<f32>(n, 0.0);
  o.material = vec4<f32>(40.0 / 255.0, 0.7, 0.0, 0.0);
  return o;
}

// Bay water: analytic plane at y = -1.2 from the seawall to the horizon.
@vertex
fn vsWater(@builtin(vertex_index) vi: u32) -> VsOut {
  var o: VsOut;
  var quad = array<vec2<f32>, 6>(vec2<f32>(-6000.0, -6000.0), vec2<f32>(-6000.0, -100.0), vec2<f32>(6000.0, -100.0), vec2<f32>(-6000.0, -6000.0), vec2<f32>(6000.0, -100.0), vec2<f32>(6000.0, -6000.0));
  let xz = quad[vi];
  let wp = vec3<f32>(xz.x, -1.2, xz.y);
  o.pos = frame.viewProj * vec4<f32>(wp, 1.0);
  o.worldPos = wp;
  o.voxelPos = wp;
  o.normalId = 2u;
  o.mat = 34u;
  o.ao = 1.0;
  o.worldNormal = vec3<f32>(0.0, 1.0, 0.0);
  o.kind = 4u;
  return o;
}

@fragment
fn fsWater(i: VsOut) -> GOut {
  var o: GOut;
  let t = frame.camPos.w;
  let p = i.worldPos.xz;
  let dist = length(i.worldPos - frame.camPos.xyz);
  let fade = exp(-dist * 0.0025);
  var dx = 0.0;
  var dz = 0.0;
  var dirs = array<vec2<f32>, 4>(vec2<f32>(0.8, 0.6), vec2<f32>(-0.3, 0.95), vec2<f32>(0.95, -0.3), vec2<f32>(-0.7, -0.7));
  var freqs = array<f32, 4>(0.21, 0.37, 0.63, 1.1);
  for (var k = 0; k < 4; k++) {
    let ph = dot(dirs[k], p) * freqs[k] + t * (0.6 + f32(k) * 0.35);
    let a = 0.16 / (1.0 + f32(k));
    dx += dirs[k].x * cos(ph) * a;
    dz += dirs[k].y * cos(ph) * a;
  }
  let n = normalize(vec3<f32>(-dx * fade, 1.0, -dz * fade));
  o.albedo = vec4<f32>(sqrt(palette[34u * 3u].rgb), 1.0);
  o.normal = vec4<f32>(n, 16.0);
  o.material = vec4<f32>(34.0 / 255.0, 0.03, 0.0, 1.0);
  return o;
}

// Overhead wires: camera-facing ribbons, >= ~1 px wide.
@vertex
fn vsWire(@location(0) p: vec4<f32>, @location(1) tangent: vec4<f32>) -> VsOut {
  var o: VsOut;
  let toCam = normalize(frame.camPos.xyz - p.xyz);
  let side = normalize(cross(tangent.xyz, toCam));
  let dist = length(frame.camPos.xyz - p.xyz);
  let pixelWorld = dist * frame.camBasis.w * 2.0 / frame.resolution.y;
  let halfWidth = max(0.018, pixelWorld * 0.6);
  let wp = p.xyz + side * halfWidth * p.w;
  o.pos = frame.viewProj * vec4<f32>(wp, 1.0);
  o.worldPos = wp;
  o.voxelPos = vec3<f32>(0.5);
  o.normalId = 2u;
  o.mat = 30u;
  o.ao = 1.0;
  o.worldNormal = normalize(toCam + vec3<f32>(0.0, 0.6, 0.0));
  o.kind = 5u;
  return o;
}

@fragment
fn fsWire(i: VsOut) -> GOut {
  var o: GOut;
  o.albedo = vec4<f32>(sqrt(vec3<f32>(0.03, 0.03, 0.032)), 1.0);
  o.normal = vec4<f32>(i.worldNormal, 16.0);
  o.material = vec4<f32>(30.0 / 255.0, 0.5, 0.4, 0.0);
  return o;
}
`;
}

export function shadowMapShader(): string {
  return /* wgsl */ `
${FRAME_STRUCT}
${WORLD_VERTEX}
@vertex
fn vsClearSun(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  let corners = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  return vec4<f32>(corners[i], 1.0, 1.0);
}
@vertex
fn vsDepthWorld(@builtin(vertex_index) vi: u32, @builtin(instance_index) inst: u32) -> @builtin(position) vec4<f32> {
  let packed = unpackFace(vi, inst);
  // Retired face locations referenced by the previous draw are empty.
  if ((packed.y & 63u) == 0u) { return vec4<f32>(2.0, 2.0, 2.0, 1.0); }
  let c = vec3<f32>(f32(packed.x & 1023u), f32((packed.x >> 10u) & 511u), f32((packed.x >> 19u) & 1023u));
  let wp = streetCorner(c, packed.y);
  return frame.viewProj * vec4<f32>(wp, 1.0);
}
@vertex
fn vsShadowWorld(@builtin(vertex_index) vi: u32, @builtin(instance_index) inst: u32) -> @builtin(position) vec4<f32> {
  let packed = unpackFace(vi, inst);
  let c = vec3<f32>(f32(packed.x & 1023u), f32((packed.x >> 10u) & 511u), f32((packed.x >> 19u) & 1023u));
  let wp = streetCorner(c, packed.y);
  return frame.sunViewProj * vec4<f32>(wp, 1.0);
}
@vertex
fn vsShadowEntity(@location(0) packed: vec2<u32>, @builtin(instance_index) inst: u32) -> @builtin(position) vec4<f32> {
  let c = vec3<f32>(f32(packed.x & 1023u), f32((packed.x >> 10u) & 511u), f32((packed.x >> 19u) & 1023u));
  return frame.sunViewProj * vec4<f32>((entities[inst].localToWorld * vec4<f32>(c, 1.0)).xyz, 1.0);
}
`;
}

export function directShader(): string {
  return /* wgsl */ `
${FRAME_STRUCT}
${COMMON_FN}
${TRACE_FN}
@group(2) @binding(0) var depthTex: texture_depth_2d;
@group(2) @binding(1) var normalTex: texture_2d<f32>;
@group(2) @binding(2) var sunVisOut: texture_storage_2d<rgba8unorm, write>;
@group(2) @binding(3) var materialTex: texture_2d<f32>;

// The front surface of a window reflects the street. Its transmitted ray
// starts beyond one pane and intersects the actual editable interior.
fn windowLight(wp: vec3<f32>, n: vec3<f32>, warm: bool) -> vec3<f32> {
  let rd = normalize(wp - frame.camPos.xyz);
  let start = wp + rd * (VOXEL + 0.005) / max(0.12, -dot(n, rd));
  let hit = traceGrid(start, rd, 9.5, 40, false);
  if (!hit.hit) { return frame.skyHorizon.rgb * 0.13; }
  let tint = select(vec3<f32>(0.22, 0.24, 0.26), vec3<f32>(0.54, 0.37, 0.22), warm);
  let facing = clamp(0.52 + 0.22 * hit.normal.y - 0.27 * dot(hit.normal, rd), 0.18, 1.0);
  let p = start + rd * hit.t;
  let side = max(0.0, dot(hit.normal, frame.sunDir.xyz));
  let lit = secondaryVisibility(p, hit.normal);
  let ambient = tint * facing / (1.0 + hit.t * 0.27);
  let direct = frame.sunColor.rgb * (lit * side * frame.sunDir.w * 0.45);
  return hit.albedo * (ambient + direct) + tint * 0.015;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let res = vec2<u32>(frame.resolution.xy);
  if (gid.x >= res.x || gid.y >= res.y) { return; }
  let p = vec2<i32>(gid.xy);
  let d = textureLoad(depthTex, p, 0);
  if (d <= 0.0) { textureStore(sunVisOut, p, vec4<f32>(1.0)); return; }
  let nw = textureLoad(normalTex, p, 0);
  let wp = reconstructWorld(vec2<f32>(gid.xy) + 0.5, d);
  let entity = nw.w >= 16.0;
  let material = u32(textureLoad(materialTex, p, 0).r * 255.0 + 0.5);
  if (!entity && (material == 17u || material == 18u)) {
    let transmitted = windowLight(wp, nw.xyz, material == 18u);
    textureStore(sunVisOut, p, vec4<f32>(0.0, sqrt(transmitted)));
    return;
  }
  if (frame.quality.x > 0.5) {
    let projected = frame.sunViewProj * vec4<f32>(wp + nw.xyz * select(0.14, 0.05, entity), 1.0);
    let uv = projected.xy * vec2<f32>(0.5, -0.5) + 0.5;
    let lit = textureSampleCompareLevel(hitShadowMap, hitShadowSampler, uv, projected.z - 0.00010);
    textureStore(sunVisOut, p, vec4<f32>(select(0.0, lit, dot(nw.xyz, frame.sunDir.xyz) > 0.0)));
    return;
  }
  let vis = sunVisibility(wp, nw.xyz, select(0.14, 0.035, entity));
  textureStore(sunVisOut, p, vec4<f32>(vis));
}
`;
}

export function indirectShader(): string {
  return /* wgsl */ `
${FRAME_STRUCT}
${COMMON_FN}
${TRACE_FN}
@group(2) @binding(0) var depthTex: texture_depth_2d;
@group(2) @binding(1) var normalTex: texture_2d<f32>;
@group(2) @binding(4) var giPrev: texture_2d<f32>;
@group(2) @binding(6) var distPrev: texture_2d<f32>;
@group(2) @binding(7) var giOut: texture_storage_2d<rgba16float, write>;
@group(2) @binding(9) var distOut: texture_storage_2d<r32float, write>;

fn cosineSample(n: vec3<f32>, u1: f32, u2: f32) -> vec3<f32> {
  let r = sqrt(u1);
  let phi = 2.0 * PI * u2;
  let t = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), abs(n.x) > 0.5);
  let b1 = normalize(cross(n, t));
  let b2 = cross(n, b1);
  return normalize(b1 * (r * cos(phi)) + b2 * (r * sin(phi)) + n * sqrt(max(0.0, 1.0 - u1)));
}

fn incident(cell: vec3<i32>, n: vec3<f32>) -> vec4<f32> {
  if (any(cell < vec3<i32>(0)) || any(cell >= CHUNKS * 4)) { return vec4<f32>(0.0); }
  let slot = worldSlot(cell / 4);
  if (slot == 0u) { return vec4<f32>(0.0); }
  let p = cell & vec3<i32>(3);
  let index = u32(p.x + 4 * (p.y + 4 * p.z));
  let cube = irradiance[(slot - 1u) * 64u + index];
  if (all(cube == vec4<u32>(0u))) { return vec4<f32>(0.0); }
  let axis = select(select(2, 1, abs(n.y) > 0.5), 0, abs(n.x) > 0.5);
  let bits = cube[axis] >> select(0u, 16u, n[axis] < 0.0);
  let tint = vec3<f32>((vec3<u32>(bits) >> vec3<u32>(0u, 5u, 10u)) & vec3<u32>(31u)) / 31.0;
  let sky = f32((bits >> 15u) & 1u);
  let mean = unpack4x8unorm(cube.w);
  let transport = mix(mean, vec4<f32>(tint * tint, sky), 0.54);
  let dome = mix(frame.ambient.rgb, frame.skyZenith.rgb, 0.62 + n.y * 0.38);
  let indirect = dome * (0.25 + transport.w * 0.88) + transport.rgb * frame.skyHorizon.rgb * 0.68;
  return vec4<f32>(indirect, 1.0);
}

fn cachedIrradiance(wp: vec3<f32>, n: vec3<f32>, entity: bool) -> vec3<f32> {
  let ambient = mix(frame.ambient.rgb, frame.skyZenith.rgb, 0.60 + 0.4 * n.y);
  if (entity) { return ambient * 0.85; }
  let coord = (wp - n * 0.125 - ORIGIN) / (4.0 * VOXEL) - 0.5;
  let base = vec3<i32>(floor(coord));
  let f = fract(coord);
  var total = vec4<f32>(0.0);
  for (var z = 0; z < 2; z++) {
    for (var y = 0; y < 2; y++) {
      for (var x = 0; x < 2; x++) {
        let delta = vec3<i32>(x, y, z);
        let w = select(1.0 - f, f, delta > vec3<i32>(0));
        total += incident(base + delta, n) * w.x * w.y * w.z;
      }
    }
  }
  return select(ambient, total.rgb / max(1e-5, total.a), total.a > 0.01);
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let half = vec2<u32>(frame.resolution.xy) / 2u;
  if (gid.x >= half.x || gid.y >= half.y) { return; }
  let q = vec2<i32>(gid.xy);
  let p = q * 2;
  let d = textureLoad(depthTex, p, 0);
  if (d <= 0.0) {
    textureStore(giOut, q, vec4<f32>(0.0));
    textureStore(distOut, q, vec4<f32>(-1.0));
    return;
  }
  let nw = textureLoad(normalTex, p, 0);
  let n = normalize(nw.xyz);
  let entity = nw.w >= 16.0;
  let wp = reconstructWorld(vec2<f32>(p) + 0.5, d);
  let ro = wp + n * select(0.14, 0.035, entity);
  let frameIndex = u32(frame.frameInfo.x);
  var rng = pcg(u32(q.x) * 1973u + u32(q.y) * 9277u + frameIndex * 26699u);

  // World-space transfer supplies the distant bounces. A short stochastic
  // ray recovers contact shadows, moving vehicles and newly exposed cavities.
  var gi = cachedIrradiance(wp, n, entity);
  if (frame.quality.y > 0.0) {
    let dir = cosineSample(n, rand(&rng), rand(&rng));
    let hit = traceScene(ro, dir, 2.0, 32, RAY_SECONDARY);
    if (hit.hit) {
      let bounce = hitRadiance(hit, ro, dir);
      gi = mix(gi, bounce, 0.64 * (1.0 - 0.40 * hit.t));
    }
  }

  // ---- temporal accumulation with reprojection ----
  let dist = length(wp - frame.camPos.xyz);
  let prevClip = frame.prevViewProj * vec4<f32>(wp, 1.0);
  var histGi = vec4<f32>(0.0);
  if (prevClip.w > 0.0) {
    let puv = vec2<f32>(prevClip.x / prevClip.w * 0.5 + 0.5, 0.5 - prevClip.y / prevClip.w * 0.5);
    // The low-res sample sits at 2q + 0.5, half a full-res pixel left/up of the cell center.
    let pq = vec2<i32>(floor(puv * vec2<f32>(half) + 0.25));
    if (all(pq >= vec2<i32>(0)) && all(pq < vec2<i32>(half))) {
      let pd = textureLoad(distPrev, pq, 0).r;
      let expected = length(wp - frame.prevCamPos.xyz);
      if (pd > 0.0 && abs(pd - expected) < expected * 0.03 + 0.05) {
        histGi = textureLoad(giPrev, pq, 0);
      }
    }
  }
  let cap = min(frame.ambient.w, 12.0);
  let nGi = min(histGi.a + 1.0, cap);
  let giAcc = mix(histGi.rgb, gi, 1.0 / nGi);
  textureStore(giOut, q, vec4<f32>(giAcc, nGi));
  textureStore(distOut, q, vec4<f32>(dist));
}
`;
}

export const FULLSCREEN_VS = /* wgsl */ `
@vertex
fn vsFull(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4<f32> {
  var tri = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  let xy = tri[vi];
  return vec4<f32>(xy, 0.0, 1.0);
}
`;

export function compositeShader(): string {
  return /* wgsl */ `
${FRAME_STRUCT}
${COMMON_FN}
${FULLSCREEN_VS}
@group(2) @binding(0) var depthTex: texture_depth_2d;
@group(2) @binding(1) var normalTex: texture_2d<f32>;
@group(2) @binding(2) var materialTex: texture_2d<f32>;
@group(2) @binding(3) var albedoTex: texture_2d<f32>;
@group(2) @binding(4) var sunVisTex: texture_2d<f32>;
@group(2) @binding(5) var giTex: texture_2d<f32>;
@group(2) @binding(6) var reflTex: texture_2d<f32>;
@group(2) @binding(7) var shadowMap: texture_depth_2d;
@group(2) @binding(8) var shadowSampler: sampler_comparison;
@group(2) @binding(9) var aerial: texture_3d<f32>;
@group(2) @binding(10) var turbulence: texture_3d<f32>;
@group(2) @binding(11) var noiseSampler: sampler;

fn volumeNoise(p: vec3<f32>) -> vec4<f32> {
  return textureSampleLevel(turbulence, noiseSampler, p, 0.0);
}

fn reconstruct(px: vec2<f32>, depth: f32) -> vec3<f32> {
  let uv = px * frame.resolution.zw;
  let ndc = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, depth, 1.0);
  let w = frame.invViewProj * ndc;
  return w.xyz / w.w;
}

// Depth/normal-aware upsample of a half-res signal (3x3 half-res footprint).
fn upsampleGi(p: vec2<i32>, depthC: f32, nC: vec3<f32>) -> vec3<f32> {
  let halfRes = vec2<i32>(frame.resolution.xy) / 2;
  let base = p / 2;
  var sum = vec3<f32>(0.0);
  var wsum = 0.0;
  let zc = 1.0 / max(depthC, 1e-7);
  let r = 1;
  for (var j = -r; j <= r; j++) {
    for (var i = -r; i <= r; i++) {
      let q = clamp(base + vec2<i32>(i, j), vec2<i32>(0), halfRes - vec2<i32>(1));
      let s = textureLoad(giTex, q, 0);
      if (s.a <= 0.0) { continue; }
      let dq = textureLoad(depthTex, q * 2, 0);
      let nq = textureLoad(normalTex, q * 2, 0).xyz;
      let zq = 1.0 / max(dq, 1e-7);
      let wd = exp(-abs(zq - zc) / (zc * 0.02 + 0.02) );
      let wn = pow(max(dot(nq, nC), 0.0), 16.0);
      let off = vec2<f32>(q * 2 - p);
      let ws = exp(-dot(off, off) / 7.0);
      let w = wd * wn * ws * min(s.a, 8.0) + 1e-6 * wd;
      sum += s.rgb * w;
      wsum += w;
    }
  }
  return select(vec3<f32>(0.0), sum / wsum, wsum > 0.0);
}

// Near-contact ambient occlusion under traffic. Evaluate in the tilted local
// frame of each vehicle so the footprint follows the grade, including airborne
// movement. Vehicle-sized volumes alone contribute at this scale.
fn vehicleContact(p: vec3<f32>) -> f32 {
  let region = vec3<i32>(floor((p - ORIGIN) / ${f(C.regionSize)}));
  let dimensions = vec3<i32>(${C.regionsX}, ${C.regionsY}, ${C.regionsZ});
  if (any(region < vec3<i32>(0)) || any(region >= dimensions)) { return 1.0; }
  let mask = entityBins[u32(region.x + dimensions.x * (region.y + dimensions.y * region.z))].xyz;
  var contact = 0.0;
  for (var word = 0u; word < 3u; word++) {
    var bits = mask[word];
    while (bits != 0u) {
      let row = word * 32u + countTrailingZeros(bits);
      bits &= bits - 1u;
      let entity = entities[row];
      let size = entity.aabbMax.w;
      let extent = vec3<f32>(entity.dims.xyz) * size;
      if (extent.z < 2.6 || extent.x < 1.0) { continue; }
      let local = (entity.worldToLocal * vec4<f32>(p, 1.0)).xyz * size;
      let d = abs(local.xz - extent.xz * 0.5) - extent.xz * 0.5 + 0.1;
      let distanceM = length(max(d, vec2<f32>(0.0))) + abs(local.y) * 0.75;
      contact = max(contact, 1.0 - smoothstep(0.0, 0.75, distanceM));
    }
  }
  return 1.0 - 0.87 * contact;
}

// Screen-space contact shadow supplements the 80 cm cache around steps,
// tyres and window recesses. Reject samples behind the receiving plane.
fn contactVisibility(p: vec2<i32>, wp: vec3<f32>, n: vec3<f32>, distanceM: f32, foreground: bool, jitter: f32) -> f32 {
  if (distanceM > 62.0) { return 1.0; }
  let radius = select(0.82, 0.095, foreground);
  let projected = min(36.0, radius * frame.resolution.y / (2.0 * frame.camBasis.w * max(distanceM, 0.25)));
  let angle = jitter * 2.0 * PI;
  var direction = vec2<f32>(cos(angle), sin(angle));
  var obscurance = 0.0;
  for (var i = 1; i <= 6; i++) {
    let step = (f32(i) - 0.5) / 6.0;
    let offset = direction * (1.0 + projected * step * step);
    let q = p + vec2<i32>(round(offset));
    if (all(q >= vec2<i32>(0)) && all(q < vec2<i32>(frame.resolution.xy))) {
      let z = textureLoad(depthTex, q, 0);
      if (z > 0.0) {
        let delta = reconstruct(vec2<f32>(q) + 0.5, z) - wp;
        let radius2 = radius * radius;
        let d2 = max(dot(delta, delta), 1e-6);
        let facing = max(dot(delta, n) * inverseSqrt(d2) - 0.1, 0.0);
        obscurance += facing * max(1.0 - d2 / radius2, 0.0);
      }
    }
    direction = vec2<f32>(-0.73737 * direction.x - 0.67549 * direction.y, 0.67549 * direction.x - 0.73737 * direction.y);
  }
  return 1.0 - min(0.74, obscurance * 0.40);
}

fn fresnelSchlick(cosT: f32, f0: vec3<f32>, rough: f32) -> vec3<f32> {
  return f0 + (max(vec3<f32>(1.0 - rough), f0) - f0) * pow(clamp(1.0 - cosT, 0.0, 1.0), 5.0);
}

fn ggxSpec(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, rough: f32) -> f32 {
  let h = normalize(v + l);
  let a = max(rough * rough, 0.002);
  let ndh = max(dot(n, h), 0.0);
  let d = a * a / (PI * pow(ndh * ndh * (a * a - 1.0) + 1.0, 2.0));
  let ndl = max(dot(n, l), 0.0);
  let ndv = max(dot(n, v), 0.001);
  let k = a * 0.5;
  let g = ndl / (ndl * (1.0 - k) + k) * ndv / (ndv * (1.0 - k) + k);
  return d * g / (4.0 * ndv + 0.001);
}

fn hgPhase(cosT: f32, g: f32) -> f32 {
  let g2 = g * g;
  return (1.0 - g2) / (4.0 * PI * pow(1.0 + g2 - 2.0 * g * cosT, 1.5));
}

fn shadowLit(p: vec3<f32>) -> f32 {
  let c = frame.sunViewProj * vec4<f32>(p, 1.0);
  let uv = vec2<f32>(c.x * 0.5 + 0.5, 0.5 - c.y * 0.5);
  if (any(uv < vec2<f32>(0.0)) || any(uv > vec2<f32>(1.0)) || c.z > 1.0 || c.z < 0.0) { return 1.0; }
  return textureSampleCompareLevel(shadowMap, shadowSampler, uv, c.z - 0.0015);
}

// Far field beyond the voxel slice: East Bay hills + distant suspension bridge silhouette.
fn farField(ro: vec3<f32>, rd: vec3<f32>, col: vec3<f32>) -> vec3<f32> {
  var c = col;
  let haze = frame.fogColor.rgb;
  if (rd.y < 0.46 && rd.z < -0.001) {
    // hills on a far plane
    let th = (-5200.0 - ro.z) / rd.z;
    if (th > 0.0) {
      let hp = ro + rd * th;
      let ridge = 90.0 + 110.0 * fbm3(vec3<f32>(hp.x * 0.0012, 0.0, 3.0)) + 60.0 * fbm3(vec3<f32>(hp.x * 0.004, 1.0, 7.0));
      if (hp.y < ridge && hp.y > -2.0) { c = mix(haze * 0.92, c, 0.42); }
    }
    // Perspective intersection with a distant bridge crossing the bay obliquely.
    // Tower legs, cross bracing, deck truss, hangers and parabolic main cables
    // remain fixed in world coordinates as the camera travels downhill.
    let denominator = rd.z - 0.76 * rd.x;
    let tb = (-660.0 - ro.z + 0.76 * ro.x) / min(-0.001, denominator);
    if (denominator < -0.01 && tb > 0.0) {
      let bp = ro + rd * tb;
      let x = bp.x;
      let y = bp.y;
      if (x > -165.0 && x < 465.0 && y > 0.0 && y < 185.0) {
        let span = (x + 16.0) / 118.0;
        let along = fract(span);
        let tower = abs(fract(span + 0.5) - 0.5) * 118.0;
        let cable = 111.0 + 69.0 * (2.0 * along - 1.0) * (2.0 * along - 1.0);
        let rung = abs(fract(y / 24.0) - 0.5);
        let truss = abs(fract(x / 9.5) - 0.5);
        let deck = abs(y - 97.0);
        let towerLeg = tower > 6.1 && tower < 10.0;
        let brace = tower < 7.5 && (abs(tower - abs(rung - 0.25) * 30.0) < 1.28 || rung < 0.044);
        let wires = abs(y - cable) < 1.55 || (y < cable && y > 97.0 && truss < 0.065);
        let girder = deck < 5.0 && (deck > 1.5 || abs(truss * 16.0 - 4.0 - (y - 97.0)) < 1.8);
        if (towerLeg || brace || wires || girder) {
          let extinction = exp(-tb * frame.fogColor.a * 0.68);
          c = mix(haze * 1.26, vec3<f32>(0.13, 0.13, 0.12), extinction);
        }
      }
    }
  }
  return c;
}

// Blackbody (Planck locus approximation, warm range only: 900-3200 K) -> linear RGB.
fn blackbody(tempK: f32) -> vec3<f32> {
  let t = clamp(tempK, 900.0, 3200.0) / 100.0;
  let r = 1.0;
  let g = clamp(0.39 * log(t) - 0.634, 0.0, 1.0);
  let b = clamp(0.543 * log(max(t - 10.0, 0.001)) - 1.196, 0.0, 1.0) * 0.6;
  let c = srgbToLinear(vec3<f32>(r, g, min(b, g * 0.8)));
  let lum = pow(t / 32.0, 4.0);
  return c * lum;
}

fn smokeCarve(p: vec3<f32>) -> f32 {
  var k = 1.0;
  for (var i = 0; i < ${C.maxSmokeCarves}; i++) {
    let a = frame.smokeCarves[i * 2];
    let b = frame.smokeCarves[i * 2 + 1];
    if (a.w <= 0.0) { continue; }
    let ab = b.xyz - a.xyz;
    let t = clamp(dot(p - a.xyz, ab) / max(dot(ab, ab), 1e-4), 0.0, 1.0);
    let d = length(p - a.xyz - ab * t);
    k *= mix(1.0, smoothstep(a.w * 0.55, a.w, d), b.w);
  }
  return k;
}

// Fireball + soot + dust volumes. Returns premultiplied (rgb, transmittance).
// Encoding: intensity >= 0 is a fireball (heat scale); intensity < 0 is a cold dust/plaster haze
// whose density scale is -intensity (no emission, lit only where the sun shadow map is open, so
// sunbeams through blast holes read as shafts inside the volume).
fn explosions(ro: vec3<f32>, rd: vec3<f32>, maxT: f32, jitter: f32) -> vec4<f32> {
  var acc = vec3<f32>(0.0);
  var trans = 1.0;
  let count = i32(frame.frameInfo.z);
  let sunE = frame.sunColor.rgb * frame.sunDir.w;
  let cosSun = dot(rd, frame.sunDir.xyz);
  for (var e = 0; e < count; e++) {
    let a = frame.explosions[e * 2];
    let b = frame.explosions[e * 2 + 1];
    let center = a.xyz;
    let R = a.w;
    let age = b.x;
    let seed = b.y;
    if (b.z < 0.0) { continue; } // Cold dust is integrated once in the shaft volume.
    let heatScale = max(b.z, 0.0);
    let smoke = b.w;
    let outer = R * 1.25;
    let oc = ro - center;
    let bq = dot(oc, rd);
    let cq = dot(oc, oc) - outer * outer;
    let disc = bq * bq - cq;
    if (disc <= 0.0) { continue; }
    let sq = sqrt(disc);
    let t0 = max(-bq - sq, 0.0);
    let t1 = min(-bq + sq, maxT);
    if (t1 <= t0) { continue; }
    let steps = i32(frame.quality.z) + select(0, 12, frame.quality.x < 0.5 && heatScale > 0.55);
    let dt = (t1 - t0) / f32(steps);
    var t = t0 + dt * (0.25 + 0.5 * jitter);
    let lobe = 0.55 + 0.45 * hgPhase(cosSun, 0.35) * 4.0 * PI;
    for (var s = 0; s < steps; s++) {
      let p = ro + rd * t;
      let lp = (p - center) / R;
      // Buoyancy pulls the head upward. A slowly rolling field warps
      // cellular lobes, with finer eddies eroding the hot/cold interface.
      let rise = vec3<f32>(0.0, age * 0.91, 0.0);
      let phase = vec3<f32>(seed * 0.121, seed * 0.547, seed * 0.337);
      let flow = volumeNoise(lp * 0.113 + phase - rise * 0.16);
      let folded = lp + (flow.rgb - 0.5) * 0.31;
      let cells = volumeNoise(folded * 0.40 - rise * 0.23 + phase.yzx);
      let eddy = volumeNoise(folded.zxy * 0.89 - rise.yzx + phase.zxy);
      let r = length(folded);
      let billow = (0.49 - cells.b) * 0.83 + (0.46 - eddy.b) * 0.31;
      let erosion = (cells.r - 0.5) * 0.19 + (eddy.g - 0.5) * 0.125;
      let shell = 0.84 - r + billow + erosion;
      let density = smoothstep(-0.09, 0.12, shell) * smokeCarve(p) * (1.0 - smoothstep(0.28, 0.97, age));
      if (density > 0.0005) {
        let core = 0.92 - r * 0.78 + billow * 0.92 + (flow.g - 0.5) * 0.38;
        let tongues = (cells.g - 0.5) * 0.58 + (eddy.r - 0.5) * 0.55 + (0.16 - cells.a) * 0.75;
        let heat = clamp((core + tongues) * pow(1.0 - age, 2.7) * heatScale, 0.0, 1.65);
        let emission = blackbody(900.0 + 2060.0 * heat) * (heat * heat * 9.0) * vec3<f32>(1.0, 0.76, 0.65);
        let shadow = shadowLit(p);
        let shade = clamp(dot(normalize(folded + vec3<f32>(0.0001)), frame.sunDir.xyz) * 0.5 + 0.5, 0.0, 1.0);
        let soot = mix(vec3<f32>(0.047, 0.040, 0.039), vec3<f32>(0.30, 0.255, 0.215), smoothstep(0.15, 0.7, age));
        let light = frame.ambient.rgb * 0.60 + sunE * (0.2 + 0.8 * shadow) * lobe * shade * 0.38;
        let scatter = soot * light * (0.44 + 0.96 * cells.r);
        let sigma = density * (3.2 + 5.4 * smoke) * (1.0 - 0.46 * heat) / R;
        let stepT = exp(-sigma * dt);
        acc += trans * (1.0 - stepT) * (scatter + emission);
        trans *= stepT;
        if (trans < 0.008) { break; }
      }
      t += dt;
    }
  }
  return vec4<f32>(acc, trans);
}

@fragment
fn fsComposite(@builtin(position) fc: vec4<f32>) -> @location(0) vec4<f32> {
  let p = vec2<i32>(fc.xy);
  let depth = textureLoad(depthTex, p, 0);
  let cam = frame.camPos.xyz;
  let farP = reconstruct(fc.xy, 1e-6);
  let rd = normalize(farP - cam);
  let ign = fract(52.9829189 * fract(dot(fc.xy, vec2<f32>(0.06711056, 0.00583715))) + f32(u32(frame.frameInfo.x) % 64u) * 0.618034);
  var color: vec3<f32>;
  var dist: f32;
  if (depth <= 0.0) {
    color = farField(cam, rd, skyRadiance(rd, true));
    dist = 2000.0;
  } else {
    let wp = reconstruct(fc.xy, depth);
    dist = length(wp - cam);
    let ga = textureLoad(albedoTex, p, 0);
    let gn = textureLoad(normalTex, p, 0);
    let gm = textureLoad(materialTex, p, 0);
    let albedo = ga.rgb * ga.rgb;
    let ao = ga.a;
    let n = normalize(gn.xyz);
    let flags = gn.w;
    let emisScale = flags - floor(flags / 16.0) * 16.0;
    let mat = u32(gm.r * 255.0 + 0.5);
    let rough = gm.g;
    let metal = gm.b;
    let wet = gm.a;
    let V = -rd;
    let L = frame.sunDir.xyz;
    let visibility = textureLoad(sunVisTex, p, 0);
    let sunVis = visibility.r;
    let openShade = mix(frame.ambient.rgb, frame.skyZenith.rgb, n.y * 0.5 + 0.5);
    let gi = mix(upsampleGi(p, depth, n), openShade, 0.18) * frame.fogParams.z;
    let ndl = max(dot(n, L), 0.0);
    let sunE = frame.sunColor.rgb * frame.sunDir.w;
    let f0 = mix(vec3<f32>(mix(0.04, 0.021, wet)), albedo, metal);
    let ndv = clamp(dot(n, V), 0.0, 1.0);
    let F = fresnelSchlick(ndv, f0, rough);
    let kd = (1.0 - metal) * (1.0 - F * 0.5);
    let aoTerm = mix(0.55, 1.0, ao);
    var c = albedo * kd * (sunE * ndl * sunVis + gi * aoTerm);
    if (flags < 16.0 && (mat == 17u || mat == 18u)) {
      c = c * 0.12 + visibility.gba * visibility.gba * (1.0 - F) * aoTerm;
    }
    c += sunE * ggxSpec(n, V, L, max(rough, 0.04)) * ndl * sunVis * F;
    if (rough < 0.35 || wet > 0.25) {
      let refl = decodeLight(textureLoad(reflTex, p, 0).rgb);
      let asphalt = mat == 1u || mat == 2u || mat == 5u;
      let standing = select(0.0, smoothstep(0.52, 0.92, wet), asphalt);
      let coverage = select(1.0, mix(0.28, 1.0, wet), asphalt);
      let broad = select(0.0, 0.48 - wet * 0.44, asphalt);
      let environment = mix(refl, frame.skyHorizon.rgb, broad);
      // The clear water film reduces diffuse return from the mineral substrate.
      // Use the full grazing term on standing water, not the roughened dry lobe.
      let film = 0.021 + 0.979 * pow(clamp(1.0 - ndv, 0.0, 1.0), 5.0);
      c = c * (1.0 - 0.30 * standing) + environment * mix(F, vec3<f32>(film), standing)
        * frame.fogParams.w * mix(1.0, aoTerm, rough) * coverage;
      if (asphalt) {
        // Rough pavements also integrate a broad, approximately hemispherical
        // sky lobe. Modulate by the aggregate and the local open-sky estimate.
        let aggregate = clamp(luminance(albedo) * 17.5, 0.30, 1.75);
        let exposure = clamp(luminance(gi) / max(0.05, luminance(frame.skyZenith.rgb)), 0.1, 1.2);
        c += frame.skyHorizon.rgb * (0.072 + 0.100 * wet) * exposure * aggregate * (1.0 - 0.61 * standing);
      }
      if (mat == 4u) { c += albedo * frame.skyHorizon.rgb * 0.28; }
    } else if (metal > 0.5) {
      // Broad metallic lobes integrate the diffuse hemisphere. Sparse mirror
      // samples add noise without recovering detail at this roughness.
      c += F * (gi * 0.65 + openShade * 0.35) * aoTerm;
    } else {
      c += gi * F * 0.5 * aoTerm;
    }
    if (flags >= 48.0 && mat < 35u) {
      let rim = 0.06 + 0.62 * max(n.y, 0.0) + 0.30 * pow(1.0 - ndv, 3.0);
      c += albedo * frame.skyHorizon.rgb * rim * aoTerm;
      let specularSky = smoothstep(0.20, 0.92, reflect(-V, n).y);
      c += frame.skyHorizon.rgb * metal * specularSky * (0.08 + 0.22 * luminance(albedo));
    }
    if (mat == 27u || mat == 28u) {
      c += albedo * sunE * 0.16 * (0.25 + max(n.y, 0.0));
    }
    // Clearcoat on the curved vehicle bodies picks up the broad sky above
    // the canyon, even at pixels where a sparse specular sample missed it.
    if (mat == 24u || mat == 39u || mat == 25u) {
      let clearcoat = 0.045 + 0.17 * pow(1.0 - ndv, 3.0);
      c += frame.skyHorizon.rgb * clearcoat * (0.14 + 0.86 * max(n.y, 0.0));
    }
    let pe = palette[(mat & 63u) * 3u + 1u].rgb;
    c += pe * emisScale * 2.2;
    // Fireball light on surfaces: active fireballs act as unshadowed blackbody point lights with a
    // soft wrap, so facades, debris and the street pick up the warm blast glow (visdev_2).
    let exCount = i32(frame.frameInfo.z);
    for (var e = 0; e < exCount; e++) {
      let ea = frame.explosions[e * 2];
      let eb = frame.explosions[e * 2 + 1];
      if (eb.z <= 0.0) { continue; }
      let heat = pow(max(1.0 - eb.x, 0.0), 1.6) * eb.z;
      if (heat < 0.02) { continue; }
      let toL = ea.xyz - wp;
      let d2 = dot(toL, toL);
      let Ld = toL * inverseSqrt(max(d2, 1e-4));
      let R = ea.w;
      let wrap = max(dot(n, Ld) * 0.8 + 0.2, 0.0);
      let fireCol = blackbody(950.0 + 1880.0 * min(heat, 1.0));
      let angle = R * R / (d2 + R * R);
      let source = fireCol * heat * angle;
      c += albedo * kd * source * wrap * 5.0;
      if (wet > 0.1) {
        let alignment = 1.0 - dot(reflect(-V, n), Ld);
        c += source * F * wet * exp2(-2.8 * alignment / (angle + rough * rough)) * 9.0;
      }
    }
    if (mat >= 1u && mat <= 5u && n.y > 0.65 && dist < 45.0) {
      c *= vehicleContact(wp);
    }
    if (mat == 40u) {
      let distanceBeyondVolume = max(0.0, dist - 195.0);
      c = mix(frame.fogColor.rgb, c, exp(-distanceBeyondVolume * frame.fogColor.a * 0.82));
    } else if (mat == 34u) {
      c = mix(c, frame.fogColor.rgb * 0.72, smoothstep(115.0, 290.0, dist));
    }
    color = c * contactVisibility(p, wp, n, dist, flags >= 48.0, ign);
  }

  let slices = f32(textureDimensions(aerial).z);
  let slice = clamp(log2(1.0 + 0.5 * dist) / 7.0, 0.0, 1.0);
  let air = textureSampleLevel(aerial, skySampler, vec3<f32>(fc.xy * frame.resolution.zw, (slice * (slices - 1.0) + 0.5) / slices), 0.0);
  color = mix(color, color * air.a + air.rgb, select(1.0, 0.12, depth <= 0.0));

  // ---- blackbody fireballs, soot and dust ----
  let ex = explosions(cam, rd, select(dist, 4000.0, depth <= 0.0), ign);
  color = color * ex.a + ex.rgb;
  return vec4<f32>(color, mix(smoothstep(1.7, 6.0, luminance(color)) * 0.75, 0.15, 1.0 - ex.a));
}
`;
}

export function postShader(): string {
  return /* wgsl */ `
${FRAME_STRUCT}
${FULLSCREEN_VS}
@group(2) @binding(0) var hdrTex: texture_2d<f32>;
${HISTORY_CODEC}
@group(2) @binding(3) var wideBloom: texture_2d<f32>;
@group(2) @binding(1) var bloomTex: texture_2d<f32>;
@group(2) @binding(2) var linearSampler: sampler;

// White balance and log contrast in scene-linear light. One shoulder for the
// entire RGB vector preserves hue. Only very bright highlights approach white.
fn displayMap(hdr: vec3<f32>) -> vec3<f32> {
  let balanced = max(hdr * (vec3<f32>(1.0) + frame.grade.z * vec3<f32>(0.095, 0.0, -0.095)), vec3<f32>(0.0));
  let y = max(1e-6, dot(balanced, vec3<f32>(0.2126, 0.7152, 0.0722)));
  let rgb = mix(vec3<f32>(y), balanced, frame.grade.y) * exp2(log2(y / 0.18) * (frame.grade.x - 1.0));
  let peak = max(max(rgb.r, rgb.g), max(rgb.b, 1e-6));
  let mapped = 1.0 - exp2(-1.40 * peak / (1.0 + 0.16 * peak));
  let display = rgb * (mapped / peak);
  let c = mix(display, vec3<f32>(mapped), 0.9 * smoothstep(0.72, 1.0, mapped));
  return select(1.055 * pow(c, vec3<f32>(1.0 / 2.4)) - 0.055, 12.92 * c, c <= vec3<f32>(0.0031308));
}

@fragment
fn fsDownsample(@builtin(position) fc: vec4<f32>) -> @location(0) vec4<f32> {
  let dims = vec2<f32>(textureDimensions(hdrTex));
  let uv = fc.xy * 2.0 / dims;
  let o = 1.0 / dims;
  var c = textureSampleLevel(hdrTex, linearSampler, uv, 0.0).rgb * 0.5;
  c += textureSampleLevel(hdrTex, linearSampler, uv + vec2<f32>(o.x, o.y), 0.0).rgb * 0.125;
  c += textureSampleLevel(hdrTex, linearSampler, uv + vec2<f32>(-o.x, o.y), 0.0).rgb * 0.125;
  c += textureSampleLevel(hdrTex, linearSampler, uv + vec2<f32>(o.x, -o.y), 0.0).rgb * 0.125;
  c += textureSampleLevel(hdrTex, linearSampler, uv + vec2<f32>(-o.x, -o.y), 0.0).rgb * 0.125;
  return vec4<f32>(c, 1.0);
}

@fragment
fn fsThreshold(@builtin(position) fc: vec4<f32>) -> @location(0) vec4<f32> {
  let dims = vec2<f32>(textureDimensions(hdrTex));
  let uv = fc.xy * 2.0 / dims;
  let c = textureSampleLevel(hdrTex, linearSampler, uv, 0.0).rgb * frame.sunColor.w;
  let l = max(max(c.r, c.g), c.b);
  let k = max(l - 1.1, 0.0) / max(l, 1e-4);
  return vec4<f32>(min(c * k, vec3<f32>(40.0)), 1.0);
}

@fragment
fn fsUpsampleAdd(@builtin(position) fc: vec4<f32>) -> @location(0) vec4<f32> {
  let dims = vec2<f32>(textureDimensions(hdrTex));
  let uv = fc.xy / (dims * 2.0);
  let o = 1.0 / dims;
  var c = textureSampleLevel(hdrTex, linearSampler, uv, 0.0).rgb * 0.4;
  c += textureSampleLevel(hdrTex, linearSampler, uv + vec2<f32>(o.x, 0.0), 0.0).rgb * 0.15;
  c += textureSampleLevel(hdrTex, linearSampler, uv - vec2<f32>(o.x, 0.0), 0.0).rgb * 0.15;
  c += textureSampleLevel(hdrTex, linearSampler, uv + vec2<f32>(0.0, o.y), 0.0).rgb * 0.15;
  c += textureSampleLevel(hdrTex, linearSampler, uv - vec2<f32>(0.0, o.y), 0.0).rgb * 0.15;
  return vec4<f32>(c, 0.6);
}

@fragment
fn fsPost(@builtin(position) fc: vec4<f32>) -> @location(0) vec4<f32> {
  let p = vec2<i32>(fc.xy);
  let res = frame.outputSize.xy;
  let uv = fc.xy / res;
  var c = decodeLight(textureLoad(hdrTex, p, 0).rgb) * frame.sunColor.w;
  // The last upsample is consumed here, without a half-resolution load/add/store.
  let bloom = textureSampleLevel(bloomTex, linearSampler, uv, 0.0).rgb +
    textureSampleLevel(wideBloom, linearSampler, uv, 0.0).rgb;
  let vd = length((uv - 0.5) * vec2<f32>(res.x / res.y, 1.0));
  c = displayMap((c + bloom * 0.045) * (1.0 - frame.grade.w * smoothstep(0.45, 1.25, vd)));
  let dither = (fract(52.9829189 * fract(dot(fc.xy, vec2<f32>(0.06711056, 0.00583715)))) - 0.5) / 255.0;
  return vec4<f32>(c + dither, 1.0);
}
`;
}
