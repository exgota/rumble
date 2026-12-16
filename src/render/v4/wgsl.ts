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
import { ENTITY_FLAG_ARCHITECTURAL, SHADER_CONSTANTS as C, f } from './shader_constants';
import {
  ARCHITECTURAL_ALPHA, ARCHITECTURAL_KIND, ARCHITECTURAL_SUN_BIAS_M, ARCHITECTURAL_SURFACE_WGSL,
  FACADE_CELL_M, FACADE_FINISH_WGSL, PANE_INTERIOR_WGSL,
} from './architectural_shading';
import { CANOPY_LIGHT_WGSL, TREE_SURFACE_WGSL } from './tree_shading';
import { PLANE_BARK_MATERIAL } from '../../voxel/materials';
import {
  CYBERCAB_BODY_SECTION, CYBERCAB_FRONT_AXLE_Z_M, CYBERCAB_LENGTH_M, CYBERCAB_PROFILE_SPACING_M, CYBERCAB_REAR_AXLE_Z_M,
  CYBERCAB_SHADING_PROFILE, CYBERCAB_WHEEL_RADIUS_M, CYBERCAB_WIDTH_M,
} from '../../voxel/assets_cybercab';
import { farFieldSource } from './bay_bridge';
import { STREET, streetFieldSource } from './street_markings';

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
  explosions: array<vec4<f32>, ${C.maxDust * 2}>,
  blasts: array<vec4<f32>, ${C.maxExplosions * 3}>,
  blastInfo: vec4<f32>,
  entityMin: vec4<f32>,
  entityMax: vec4<f32>,
  jitter: vec4<f32>,
  outputSize: vec4<f32>,
  scattering: vec4<f32>,
  quality: vec4<f32>,
  sunFootprint: vec4<f32>,
  tracks: vec4<f32>,
  smokeCarves: array<vec4<f32>, ${C.maxSmokeCarves * 2}>,
  meshShadowViewProj: mat4x4<f32>,
  meshShadowInfo: vec4<f32>,
  portals: array<vec4<f32>, ${C.maxPortals * C.portalVectors}>,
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
// Rows of the entity table that may lie in a bin: ${C.maskWords} words, as four vec4<u32>.
struct EntityMask { first: vec4<u32>, second: vec4<u32>, third: vec4<u32>, fourth: vec4<u32> }
fn binMask(bin: u32) -> EntityMask {
  let base = bin * 4u;
  return EntityMask(entityBins[base], entityBins[base + 1u], entityBins[base + 2u], entityBins[base + 3u]);
}
fn maskWord(mask: EntityMask, word: u32) -> u32 {
  let lane = word & 3u;
  switch word >> 2u {
    case 0u: { return mask.first[lane]; }
    case 1u: { return mask.second[lane]; }
    case 2u: { return mask.third[lane]; }
    default: { return mask.fourth[lane]; }
  }
}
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
${ARCHITECTURAL_SURFACE_WGSL}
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

// Thin cirrus on a sheet far overhead, fixed in world directions.
fn cirrus(dir: vec3<f32>) -> f32 {
  let sheet = dir.xz / (max(dir.y, 0.0) + 0.16);
  let wind = vec2<f32>(dot(sheet, vec2<f32>(0.83, 0.56)), dot(sheet, vec2<f32>(-0.56, 0.83)));
  let warp = valueNoise3(vec3<f32>(wind * 0.9, 4.0));
  let strand = valueNoise3(vec3<f32>(wind.x * 1.1 + warp, wind.y * 5.5 + warp * 2.4, 1.0)) * 0.62
    + valueNoise3(vec3<f32>(wind.x * 2.7, wind.y * 13.0 + warp * 4.0, 7.0)) * 0.38;
  return smoothstep(0.46, 0.78, strand) * smoothstep(0.28, 0.68, warp) * smoothstep(0.07, 0.30, dir.y);
}

// Clear air from the sky-view table, with haze below the horizon.
fn clearSky(dir: vec3<f32>) -> vec3<f32> {
  let sun = frame.sunDir.xyz;
  let azimuth = dot(normalize(dir.xz + vec2<f32>(1e-7)), normalize(sun.xz));
  let uv = vec2<f32>(0.5 + 0.5 * azimuth, sqrt(max(0.0, dir.y)));
  let col = textureSampleLevel(skyView, skySampler, uv, 0.0).rgb;
  return mix(col, frame.fogColor.rgb, clamp(-dir.y * 5.0, 0.0, 1.0));
}

fn cloudedSky(dir: vec3<f32>) -> vec3<f32> {
  var col = clearSky(dir);
  if (dir.y > 0.07) {
    // Wisps fade where the sky is already near the display shoulder.
    let cover = cirrus(dir) * (1.0 - smoothstep(1.0, 1.9, luminance(col)));
    col = mix(col, col * 1.16 + frame.skyHorizon.rgb * 0.07, cover);
  }
  return col;
}

fn sunDisk(dir: vec3<f32>) -> vec3<f32> {
  let disk = smoothstep(0.999925, 0.999975, dot(frame.sunDir.xyz, dir));
  return frame.sunColor.rgb * frame.sunDir.w * disk * 24.0;
}

// Radiance for reflections (withSun) and the clamped fill for diffuse secondary light.
fn skyRadiance(dir: vec3<f32>, withSun: bool) -> vec3<f32> {
  if (!withSun) { return min(clearSky(dir) * 0.36, vec3<f32>(1.75)); }
  return cloudedSky(dir) + sunDisk(dir);
}

// The sky the camera sees. The long slant path through marine air warms the golden horizon,
// and a hue-preserving shoulder lets the backlit haze glow without bleaching to white.
fn visibleSky(dir: vec3<f32>) -> vec3<f32> {
  let golden = smoothstep(0.0, 1.0, frame.prevCamPos.w);
  var col = cloudedSky(dir);
  col *= mix(vec3<f32>(1.0), vec3<f32>(1.0, 0.95, 0.84), golden * (1.0 - smoothstep(0.08, 0.46, dir.y)));
  let luma = max(luminance(col), 1e-4);
  let excess = max(luma - 2.7, 0.0);
  col *= mix(1.0, (min(luma, 2.7) + excess / (1.0 + 0.5 * excess)) / luma, golden);
  return col + sunDisk(dir);
}
`;

/** Brickmap and entity ray tracing with no pass-specific bindings, so the composite pass can use it too. */
export const TRACE_CORE_FN = /* wgsl */ `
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

// Entity volumes are sparse 4x4x4 brick records (sparse_bricks.ts): a table word per brick, zero
// when empty, else the word offset of its 64 material bytes from the record start.
fn entityBrick(record: u32, bricks: vec3<i32>, v: vec3<i32>) -> u32 {
  let b = v >> vec3<u32>(2u);
  return entityVoxels[record + u32(b.x + bricks.x * (b.y + bricks.y * b.z))];
}

fn entityCell(record: u32, entry: u32, v: vec3<i32>) -> u32 {
  let l = v & vec3<i32>(3);
  let i = u32(l.x + 4 * (l.y + 4 * l.z));
  return (entityVoxels[record + entry + (i >> 2u)] >> ((i & 3u) * 8u)) & 0xffu;
}

// Oriented entity volume: transform the ray into local voxel space (t stays in world units).
// An empty brick is crossed in one step, as traceGrid crosses an empty sub-brick.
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
  let bricks = (di + vec3<i32>(3)) >> vec3<u32>(2u);
  let record = e.dims.w;
  let pos = rd > vec3<f32>(0.0);
  var v = clamp(vec3<i32>(floor(ro + rd * (t + 1e-5))), vec3<i32>(0), di - vec3<i32>(1));
  let maxSteps = i32(e.dims.x + e.dims.y + e.dims.z) + 2;
  for (var i = 0; i < maxSteps; i++) {
    let entry = entityBrick(record, bricks, v);
    var bmin: vec3<f32>;
    var size: f32;
    if (entry == 0u) {
      bmin = vec3<f32>((v >> vec3<u32>(2u)) * 4);
      size = 4.0;
    } else {
      let m = entityCell(record, entry, v);
      if (m != 0u) {
        res.hit = true;
        res.t = t;
        var nl = vec3<f32>(0.0);
        nl[axis] = select(1.0, -1.0, pos[axis]);
        res.normal = normalize((e.localToWorld * vec4<f32>(nl, 0.0)).xyz);
        let mi = (m & 63u) * 3u;
        res.albedo = palette[mi].rgb * select(1.0, 0.25, (m & 64u) != 0u);
        res.emissive = length(palette[mi + 1u].rgb);
        return res;
      }
      bmin = vec3<f32>(v);
      size = 1.0;
    }
    let bmax = bmin + vec3<f32>(size);
    let tt = (select(bmin, bmax, pos) - ro) * invD;
    if (tt.x < tt.y && tt.x < tt.z) { axis = 0; } else if (tt.y < tt.z) { axis = 1; } else { axis = 2; }
    t = tt[axis];
    if (t >= tEnd) { break; }
    var nv = clamp(vec3<i32>(floor(ro + rd * t)), vec3<i32>(bmin), vec3<i32>(bmax) - vec3<i32>(1));
    nv[axis] = select(i32(bmin[axis]) - 1, i32(bmax[axis]), pos[axis]);
    if (any(nv < vec3<i32>(0)) || any(nv >= di)) { break; }
    v = nv;
  }
  return res;
}

const RAY_SHADOW: u32 = 1u;
const RAY_SECONDARY: u32 = 2u;

// Walk just the ray segment inside the dynamic scene. Keeping this walk separate
// lets static skyline exits remain valid even for entities flying above the roofs.
fn candidateEntities(ro: vec3<f32>, rd: vec3<f32>, distanceM: f32) -> EntityMask {
  var mask = binMask(${C.regionCount}u);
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
    let bin = binMask(u32(cell.x + bounds.x * (cell.y + bounds.y * cell.z)));
    mask.first |= bin.first;
    mask.second |= bin.second;
    mask.third |= bin.third;
    mask.fourth |= bin.fourth;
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
  for (var word = 0u; word < ${C.maskWords}u; word++) {
    var bits = maskWord(candidates, word);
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
`;

export const TRACE_FN = /* wgsl */ `
${TRACE_CORE_FN}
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

// Lay the pristine ground on the continuous street grade (see fitRoadSurface). The fit is shared
// by the main draw, occlusion prepass and sun, including after a fracture.
fn streetCorner(c: vec3<f32>, attributes: u32) -> vec3<f32> {
  var p = ORIGIN + c * VOXEL;
  p.y += f32(bitcast<i32>(attributes) >> 20u) * 0.001;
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

/** Smooth outward body normal of the Cybercab. Corner occupancy sees only the voxel stairs, which
 * breaks reflections across the windshield and roof into stripes. */
const CYBERCAB_NORMAL_WGSL = /* wgsl */ `
var<private> CAR_PROFILE: array<vec4<f32>, ${CYBERCAB_SHADING_PROFILE.length}> = array<vec4<f32>, ${CYBERCAB_SHADING_PROFILE.length}>(
  ${CYBERCAB_SHADING_PROFILE.map((row) => `vec4<f32>(${row.map(f).join(', ')})`).join(',\n  ')});

// x from the centre plane, y from the road, z from the rear face, in metres. Zero where the body
// has no surface to smooth: inside the wheel openings and deep in the cabin.
fn carBodyNormal(x: f32, y: f32, z: f32) -> vec3<f32> {
  let rearOffset = z - ${f(CYBERCAB_REAR_AXLE_Z_M)};
  let frontOffset = z - ${f(CYBERCAB_FRONT_AXLE_Z_M)};
  let axleOffset = select(rearOffset, frontOffset, abs(frontOffset) < abs(rearOffset));
  let ax = abs(x);
  let side = select(-1.0, 1.0, x >= 0.0);
  let above = max(y - ${f(CYBERCAB_WHEEL_RADIUS_M)}, 0.0);
  if (ax > 0.6 && axleOffset * axleOffset + above * above < ${f((CYBERCAB_BODY_SECTION.archRadius + 0.03) ** 2)}) { return vec3<f32>(0.0); }

  let station = clamp(z / ${f(CYBERCAB_PROFILE_SPACING_M)}, 0.0, ${f(CYBERCAB_SHADING_PROFILE.length - 1.001)});
  let index = i32(station);
  // x roof height, y roof slope, z lateral crown, w beltline
  let profile = mix(CAR_PROFILE[index], CAR_PROFILE[index + 1], station - f32(index));

  // Roof, hood and glazing.
  let across = clamp(ax / ${f(CYBERCAB_BODY_SECTION.flareHalfWidth)}, 0.0001, 1.0);
  let roofSlack = profile.x - profile.z * pow(across, 2.4) - y;
  let roofNormal = normalize(vec3<f32>(side * profile.z * 2.4 * pow(across, 1.4) / ${f(CYBERCAB_BODY_SECTION.flareHalfWidth)}, 1.0, -profile.y));

  // Body side: arch flare, convex door section and tumblehome.
  let t = axleOffset / ${f(CYBERCAB_BODY_SECTION.flareReach)};
  let inside = max(1.0 - t * t, 0.0);
  let fade = clamp(1.0 - (y - (profile.w - 0.12)) / 0.12, 0.0, 1.0);
  let flare = ${f(CYBERCAB_BODY_SECTION.flareHalfWidth - CYBERCAB_BODY_SECTION.midHalfWidth)} * fade;
  let width = ${f(CYBERCAB_BODY_SECTION.midHalfWidth)} + flare * inside * inside;
  let widthAlong = flare * -4.0 * t * inside / ${f(CYBERCAB_BODY_SECTION.flareReach)};
  var section = 1.0;
  var sectionUp = 0.0;
  if (y > profile.w && profile.x > profile.w) {
    let rise = max(0.05, profile.x - profile.w);
    let g = clamp((y - profile.w) / rise, 0.0001, 1.0);
    section = 0.965 * (1.0 - 0.3 * pow(g, 1.4));
    sectionUp = -0.965 * 0.42 * pow(g, 0.4) / rise;
  } else if (y < 0.6) {
    let g = (0.6 - y) / 0.45;
    section = 1.0 - 0.075 * g * g;
    sectionUp = 0.15 * g / 0.45;
  } else {
    let range = max(0.1, profile.w - 0.6);
    let g = (min(y, profile.w) - 0.6) / range;
    section = 1.0 - 0.035 * g * g;
    sectionUp = -0.07 * g / range;
  }
  let halfWidth = width * section;

  // Plan outline: blunt superelliptic nose and squarer tail.
  var end = 0.0001;
  var order = 3.0;
  var reach = 0.5;
  var facing = 1.0;
  if (z > ${f(CYBERCAB_LENGTH_M)} - 0.5) {
    end = clamp((z - (${f(CYBERCAB_LENGTH_M)} - 0.5)) / 0.5, 0.0001, 1.0);
  } else if (z < 0.26) {
    end = clamp((0.26 - z) / 0.26, 0.0001, 1.0);
    order = 4.0;
    reach = 0.26;
    facing = -1.0;
  }
  let lateral = clamp(ax / halfWidth, 0.0001, 1.2);
  let acrossPower = pow(lateral, order);
  let endPower = pow(end, order);
  let planNormal = normalize(vec3<f32>(
    side * (order * pow(lateral, order - 1.0) / halfWidth + 0.001),
    -order * acrossPower * sectionUp / section,
    -order * acrossPower * widthAlong / width + facing * order * pow(end, order - 1.0) / reach));
  let planSlack = (1.0 - pow(acrossPower + endPower, 1.0 / order)) * (acrossPower * halfWidth + endPower * reach) / (acrossPower + endPower);

  let roofWeight = exp(-max(roofSlack, 0.0) / 0.035);
  let planWeight = exp(-max(planSlack, 0.0) / 0.035);
  if (roofWeight + planWeight < 0.001) { return vec3<f32>(0.0); }
  return normalize(roofNormal * roofWeight + planNormal * planWeight);
}
`;

/** Smooth triangle meshes (dummies, props, viewmodels) written into the voxel G-buffer. */
export function meshShader(): string {
  return /* wgsl */ `
${FRAME_STRUCT}
struct MeshInstance {
  model: mat4x4<f32>,
  previousModel: mat4x4<f32>,
  normalModel: mat4x4<f32>,
  color: vec4<f32>,   // linear rgb, opacity
  surface: vec4<f32>, // roughness, metalness, emissive, textured
};
@group(0) @binding(1) var<storage, read> instances: array<MeshInstance>;
@group(0) @binding(2) var albedoSampler: sampler;
@group(1) @binding(0) var albedoMap: texture_2d<f32>;

struct MeshOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) normal: vec3<f32>,
  @location(1) uv: vec2<f32>,
  @location(2) color: vec3<f32>,
  @location(3) previousClip: vec4<f32>,
  @location(4) @interpolate(flat) instance: u32,
};
struct MeshTargets {
  @location(0) albedo: vec4<f32>,
  @location(1) normal: vec4<f32>,
  @location(2) material: vec4<f32>,
  @location(3) motion: vec4<f32>,
};

@vertex
fn vsMesh(@location(0) position: vec3<f32>, @location(1) normal: vec3<f32>, @location(2) uv: vec2<f32>,
          @location(3) color: vec3<f32>, @builtin(instance_index) instance: u32) -> MeshOut {
  let m = instances[instance];
  var o: MeshOut;
  o.pos = frame.viewProj * (m.model * vec4<f32>(position, 1.0));
  o.normal = (m.normalModel * vec4<f32>(normal, 0.0)).xyz;
  o.uv = uv;
  o.color = color;
  o.previousClip = frame.prevViewProj * (m.previousModel * vec4<f32>(position, 1.0));
  o.instance = instance;
  return o;
}

@fragment
fn fsMesh(i: MeshOut, @builtin(front_facing) front: bool) -> MeshTargets {
  let m = instances[i.instance];
  let texel = textureSample(albedoMap, albedoSampler, i.uv).rgb;
  if (m.color.a < 1.0) {
    let noise = fract(52.9829189 * fract(dot(i.pos.xy + vec2<f32>(5.588 * (frame.frameInfo.x % 64.0)), vec2<f32>(0.06711056, 0.00583715))));
    if (noise >= m.color.a) { discard; }
  }
  let albedo = m.color.rgb * i.color * select(vec3<f32>(1.0), texel, m.surface.w > 0.5);
  let normal = normalize(i.normal) * select(-1.0, 1.0, front);
  var o: MeshTargets;
  o.albedo = vec4<f32>(sqrt(clamp(albedo, vec3<f32>(0.0), vec3<f32>(1.0))), 1.0);
  o.normal = vec4<f32>(normal, 16.0 + clamp(m.surface.z, 0.0, 15.0));
  o.material = vec4<f32>(39.0 / 255.0, m.surface.x, m.surface.y, 0.0);
  let previousUv = i.previousClip.xy / max(1e-5, i.previousClip.w) * vec2<f32>(0.5, -0.5) + 0.5 - frame.jitter.zw;
  o.motion = vec4<f32>(previousUv - (i.pos.xy * frame.resolution.zw - frame.jitter.xy), i.previousClip.w, 1.0);
  return o;
}

@vertex
fn vsMeshShadow(@location(0) position: vec3<f32>, @builtin(instance_index) instance: u32) -> @builtin(position) vec4<f32> {
  return frame.meshShadowViewProj * (instances[instance].model * vec4<f32>(position, 1.0));
}
`;
}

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

// Tangent-space slopes on an axis-aligned face: (x, -z) on floors, along the face on walls.
fn faceRelief(slope: vec2<f32>, axis: u32) -> vec3<f32> {
  if (axis == 1u) { return vec3<f32>(slope.x, 0.0, -slope.y); }
  if (axis == 0u) { return vec3<f32>(0.0, slope.y, slope.x); }
  return vec3<f32>(slope, 0.0);
}
${FACADE_FINISH_WGSL}
${TREE_SURFACE_WGSL}
${CYBERCAB_NORMAL_WGSL}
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
  // The street grade falls toward +x.
  o.worldNormal = normalFromId(o.normalId) + vec3<f32>(f32((packed.y >> 10u) & 1023u) * 0.001, 0.0, 0.0);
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
  let smoothSurface = o.mat == 24u || o.mat == 25u || (o.mat >= 35u && (o.mat & 63u) != ${PLANE_BARK_MATERIAL}u);
  let strength = select(0.08, 0.70, smoothSurface);
  let local = mix(face, normalize(gradient + face * 0.75), strength);
  o.worldNormal = normalize((e.localToWorld * vec4<f32>(local, 0.0)).xyz);
  o.previousClip = frame.prevViewProj * (e.previousModel * vec4<f32>(c, 1.0));
  o.kind = select(1u, 2u, (u32(e.aabbMin.w) & 2u) != 0u);
  if ((u32(e.aabbMin.w) & ${ENTITY_FLAG_ARCHITECTURAL}u) != 0u) {
    // Static architecture: the lattice is in 20 cm world voxel units and the face id is in world axes.
    let worldFace = normalize((e.localToWorld * vec4<f32>(face, 0.0)).xyz);
    o.kind = ${ARCHITECTURAL_KIND}u;
    o.voxelPos = (wp - ORIGIN) / VOXEL;
    o.normalId = dominantFaceId(worldFace);
    // A side face of a 45 degree plan run (see meshBrick) takes the plane's normal while both of its
    // step families face the eye. With one family in view there is nothing to even out.
    var surface = face;
    if ((packed.y & 0x20000000u) != 0u) {
      let plane = vec3<f32>(select(1.0, -1.0, (packed.y & 0x40000000u) != 0u), 0.0, select(1.0, -1.0, (packed.y & 0x80000000u) != 0u));
      // The plane is in the detail's local axes, so compare against the eye direction in that frame too.
      let toEye = normalize((e.worldToLocal * vec4<f32>(frame.camPos.xyz - wp, 0.0)).xyz);
      surface = mix(face, plane * 0.70710678, smoothstep(0.0, 0.1, min(plane.x * toEye.x, plane.z * toEye.z)));
    }
    o.worldNormal = normalize((e.localToWorld * vec4<f32>(surface, 0.0)).xyz);
  }
  let size = e.aabbMax.w;
  if (abs(f32(e.dims.z) * size - ${f(CYBERCAB_LENGTH_M)}) < 0.02 && abs(f32(e.dims.x) * size - ${f(CYBERCAB_WIDTH_M)}) < 0.02) {
    let material = o.mat & 63u;
    if (material == 24u || material == 25u || material == 39u || material == 56u || material == 58u) {
      let metres = c * size;
      let body = carBodyNormal(metres.x - 0.5 * f32(e.dims.x) * size, metres.y, metres.z);
      if (dot(body, body) > 0.5 && dot(body, face) > -0.2) {
        // Glass is a smooth pane; paint keeps a trace of its voxel faces.
        let smoothed = normalize(mix(body, face, select(0.044, 0.0, material == 25u)));
        o.worldNormal = normalize((e.localToWorld * vec4<f32>(smoothed, 0.0)).xyz);
      }
    }
    o.mat |= 128u; // tells the fragment stage this voxel belongs to a Cybercab
  }
  o.mat |= u32(e.aabbMin.w) & 0xff00u;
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
  if ((material >= 14u && material <= 16u) || material == ${PLANE_BARK_MATERIAL}u) { shape = vec3<f32>(0.52, 1.6 + 1.50 * d.info.y, 0.34); }
  if (material == 17u || material == 18u) { shape = vec3<f32>(0.68, 1.24, 0.08); }
  if (material == 33u) { shape = vec3<f32>(0.78, max(1.0, d.info.w), 0.78); }
  if (material == 42u || d.info.w < 0.0) { shape = vec3<f32>(1.0); }
  if (d.info.z < 0.0) { shape = vec3<f32>(0.78, max(1.0, d.info.w), 0.78); }
  let local = (c - 0.5) * d.posSize.w * shape;
  let wp = d.posSize.xyz + quatRotate(d.rot, local);
  o.pos = frame.viewProj * vec4<f32>(wp, 1.0);
  o.worldPos = wp;
  o.voxelPos = c;
  o.normalId = face;
  o.mat = u32(d.info.x);
  o.ao = select(1.0, d.info.z, material == 33u || material == 42u || d.info.z < 0.0);
  o.worldNormal = quatRotate(d.rot, n);
  o.previousClip = frame.prevViewProj * vec4<f32>(d.previousPosSize.xyz + quatRotate(d.previousRot, (c - 0.5) * d.previousPosSize.w * shape), 1.0);
  o.kind = 3u;
  return o;
}

@vertex
fn vsDebris(@builtin(vertex_index) vi: u32, @builtin(instance_index) inst: u32) -> VsOut {
  return debrisVertex(vi, inst);
}

@vertex
fn vsShadowDebris(@builtin(vertex_index) vi: u32, @builtin(instance_index) inst: u32) -> @builtin(position) vec4<f32> {
  return frame.sunViewProj * vec4<f32>(debrisVertex(vi, inst).worldPos, 1.0);
}

${streetFieldSource('wgsl')}
@fragment
fn fsVoxel(i: VsOut) -> GOut {
  var o: GOut;
  let nl = normalFromId(i.normalId);
  let cell = vec3<i32>(floor(i.voxelPos - nl * 0.5));
  var m = i.mat & 63u;
  // The pristine street surface takes its paving from the surveyed field, not from the 0.2 m
  // cells: roadway, granite curb and the sidewalk edge follow the loop curves exactly. Crater
  // floors lie a voxel or more below the grade and keep their cells.
  let streetPoint = streetPlan(i.worldPos);
  var tramNearest = vec2<f32>(1e4, 0.0);
  var cabNearest = vec2<f32>(1e4, 0.0);
  var tramDistance = 1e4;
  var cabDistance = 1e4;
  var curbDistance = 1e4;
  var paved = false;
  let paving = m == 1u || m == 2u || m == 3u || m == 4u || m == 5u || m == 12u || m == 14u || m == 20u || m == 31u;
  if (i.kind == 0u && i.normalId == 2u && paving && abs(i.worldPos.y - streetGradeY(streetPoint.x)) < 0.06) {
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
  let curbStone = m == 20u && curbDistance < ${STREET.curb};
  let scorched = (i.mat & 64u) != 0u;
  let car = (i.mat & 128u) != 0u;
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
  let pavementFootprint = max(fwidth(i.worldPos.xz) * 0.5, vec2<f32>(0.004));
  let planX = dpdx(i.worldPos.xz);
  let planY = dpdy(i.worldPos.xz);
  // World-scale surface patterns (siding rows, brick courses, timber grain, street wetness) are
  // authored for 0.2 m world voxels. Finer entity volumes skip them.
  let worldVoxel = i.kind == 0u;
  // Static architecture shares the world-anchored materials, at its own cell size.
  let architectural = i.kind == ${ARCHITECTURAL_KIND}u;
  let anchored = worldVoxel || architectural;
  let pixel = 2.0 * frame.camBasis.w * frame.resolution.w / i.pos.w;
  var microNormal = vec3<f32>(0.0);
  var fissure = 0.0;
  var stoneHeight = 0.0;
  var lanePaint = 0.0;
  var roadRoughness = 0.0;
  var railCrown = 0.0;
  var gutter = 0.0;
  let asphaltTop = worldVoxel && axis == 1u && (m == 1u || m == 2u || m == 5u);
  let cutPavement = worldVoxel && axis != 1u && (m == 1u || m == 2u || m == 5u);
  var bevel = mix(0.8, 1.0, smoothstep(0.0, 0.075, edge));
  if (i.kind == 2u) { bevel = mix(0.86, 1.0, smoothstep(0.0, 0.1, edge)); }
  var road = vec4<f32>(0.0);
  if (worldVoxel && axis == 1u && (flags & 16u) != 0u) {
    road = textureSampleLevel(street, skySampler, (i.worldPos.xz - ORIGIN.xz) / (GRID.xz * VOXEL), 0.0);
  }
  if (asphaltTop) {
    // Bitumen binder and exposed aggregate in world space hide the 0.2 m grid (the city stamps
    // dry/wet asphalt per voxel; the shader owns wetness instead).
    let wp = i.worldPos;
    let aggregate = materialSample(wp.xz, 4.0, 0, pixel);
    let wear = materialSample(wp.xz + road.ba * 0.082, 3.7, 4, pixel);
    let grain = aggregate.r;
    fissure = (1.0 - smoothstep(0.19, 0.38, wear.r)) * smoothstep(0.36, 0.66, road.r);
    let seams = abs(fract(wp.xz * vec2<f32>(0.57, 0.36) + road.ba * 0.14 + grain * 0.018) - 0.5);
    let joint = smoothstep(0.002, 0.009, min(seams.x, seams.y));
    albedo = palette[3u].rgb * (0.42 + 0.60 * road.r + 0.34 * road.b) * clamp(1.0 + 2.1 * (grain - 0.5), 0.45, 1.8) * (0.55 + 0.9 * wear.r);
    let slope = (aggregate.gb - 0.502) * 1.8 + (wear.gb - 0.502) * (0.9 + fissure);
    microNormal = vec3<f32>(slope.x, 0.0, -slope.y);
    // Loose stone and binder resolve within a few metres of the camera.
    let close = clamp(1.25 - pixel * 70.0, 0.0, 1.0);
    var grit = vec4<f32>(0.5, 0.502, 0.502, 1.0);
    if (close > 0.0) { grit = materialSample(wp.xz + vec2<f32>(0.31, 0.67), 0.83, 0, pixel); }
    // Height of the stone crowns above the mean pavement. It drives wetting and film breakup.
    stoneHeight = (grain - 0.5) * 1.6 + (grit.r - 0.5) * 2.2 * close;
    albedo *= clamp(1.0 + 3.0 * (grit.r - 0.5) * close, 0.5, 1.7);
    albedo = mix(albedo, vec3<f32>(0.15, 0.12, 0.092), 0.55 * smoothstep(0.535, 0.61, grit.r) * close);
    albedo *= vec3<f32>(1.07, 1.0, 0.91);
    microNormal += faceRelief((grit.gb - 0.502) * 1.3 * close, 1u);
    if (m == 5u) {
      let paint = smoothstep(0.17, 0.31, min(fp.x, 1.0 - fp.x)) * smoothstep(0.52, 0.77, road.r + (grain - 0.5) * 0.52);
      albedo = mix(albedo, p0.rgb * 0.52, paint);
    }
    if (paved) {
      // Paint, rails and slot at true size. Each band integrates over the pixel footprint measured
      // across the line, so a rail seen end-on stays sharp and one seen across stays smooth.
      let alongX = streetFootprint(vec2<f32>(1.0, 0.0), planX, planY);
      let alongZ = streetFootprint(vec2<f32>(0.0, 1.0), planX, planY);
      var zebra = 0.0;
      if (tramDistance < ${STREET.tramHalfWidth}) {
${STREET.tramCrossings.map(([x, half]) => `        zebra = max(zebra, streetBand(streetPoint.x, ${x} - ${half}, ${x} + ${half}, alongX) * streetBand(abs(fract(streetPoint.y / 1.2 + 0.25) - 0.5), 0.0, 0.25, alongZ / 1.2));`).join('\n')}
      }
      if (cabDistance < ${STREET.cabHalfWidth}) {
${STREET.cabCrossings.map(([z, half]) => `        zebra = max(zebra, streetBand(streetPoint.y, ${z} - ${half}, ${z} + ${half}, alongZ) * streetBand(abs(fract(streetPoint.x / 1.2 + 0.25) - 0.5), 0.0, 0.25, alongX / 1.2));`).join('\n')}
      }
      // Double yellow centre lines on the cab road, clear of the cable car tracks and the crossings.
      var yellow = 0.0;
      if (tramDistance > ${STREET.tramHalfWidth} && zebra == 0.0 && cabDistance < 0.3) {
        yellow = streetBand(cabDistance, 0.05, 0.15, streetFootprint(cabNearest, planX, planY));
      }
      if (max(zebra, yellow) > 0.0) {
        // Worn paint: the flaking breaks up where the aggregate stands proud.
        let flake = valueNoise3(vec3<f32>(wp.x * 23.0, 3.1, wp.z * 23.0));
        let worn = 0.55 + 0.45 * smoothstep(0.30, 0.66, flake * 0.6 + road.r * 0.7 - stoneHeight * 0.45);
        let white = vec3<f32>(0.47, 0.455, 0.41) * (0.8 + 0.4 * grain);
        lanePaint = max(zebra, yellow) * worn * (1.0 - 0.8 * fissure);
        albedo = mix(albedo, mix(white, vec3<f32>(0.50, 0.33, 0.055), step(zebra, yellow)), lanePaint);
      }
      let railNearest = streetNearer(tramNearest, sidingOffset(streetPoint));
      let railDistance = length(railNearest);
      if (railDistance < ${STREET.rail} + 0.2) {
        // Twin rails at 1.067 m gauge with the flangeways inside them, and the cable slot
        // between its two steel slot rails on the centreline.
        let d = railDistance;
        let w = streetFootprint(railNearest, planX, planY);
        let head = streetBand(d, ${STREET.rail}, ${STREET.rail} + 0.065, w);
        let groove = streetBand(d, ${STREET.rail} - 0.04, ${STREET.rail}, w);
        let seat = streetBand(d, ${STREET.rail} - 0.07, ${STREET.rail} + 0.10, w);
        let slotIron = streetBand(d, 0.011, 0.075, w);
        let slot = streetBand(d, 0.0, 0.011, w);
        let streak = valueNoise3(vec3<f32>(wp.x * 9.0, 1.9, wp.z * 9.0));
        let polished = streetBand(d, ${STREET.rail} + 0.006, ${STREET.rail} + 0.052, w) * (0.55 + 0.45 * smoothstep(0.2, 0.7, streak));
        let steel = mix(vec3<f32>(0.16, 0.12, 0.09), vec3<f32>(0.58, 0.57, 0.55), polished) * (0.85 + 0.3 * streak);
        albedo = mix(albedo, vec3<f32>(0.040, 0.034, 0.028), max(seat, slotIron) * 0.6);
        albedo = mix(albedo, steel, max(head, slotIron * 0.7));
        albedo = mix(albedo, vec3<f32>(0.012, 0.010, 0.008), max(groove, slot));
        metal = max(head, slotIron);
        roadRoughness = mix(roadRoughness, mix(0.30, 0.14, polished), metal);
        lanePaint = lanePaint * (1.0 - max(seat, slotIron));
        railCrown = sign(d - ${STREET.rail} - 0.0325) * 0.25 * head * clamp(1.5 - 60.0 * w, 0.0, 1.0);
      }
      // Run-off collects along the gutter at the foot of the kerb.
      gutter = 1.0 - smoothstep(0.0, 0.45, -curbDistance);
      albedo *= 1.0 - 0.3 * gutter;
    }
    bevel = mix(0.24, 1.0, joint) * (1.0 - 0.74 * fissure);
  } else if (curbStone) {
    // Granite kerb: a pale dressed top with a darker arris on the gutter side.
    let wp = i.worldPos;
    let speck = materialSample(wp.xz, 1.3, 4, pixel);
    let w = max(min(pavementFootprint.x, pavementFootprint.y), 0.002);
    albedo = vec3<f32>(0.34, 0.33, 0.31) * (0.72 + 0.56 * speck.r);
    let arris = streetBand(curbDistance, 0.0, 0.035, w);
    albedo = mix(albedo, vec3<f32>(0.10, 0.095, 0.088), arris);
    rough = 0.72;
    microNormal = faceRelief((speck.gb - 0.502) * 0.6, 1u);
    bevel = 1.0;
  } else if (cutPavement) {
    // A broken edge shows dry aggregate standing proud of the dark binder.
    let coord = vec2<f32>(select(i.worldPos.x, i.worldPos.z, axis == 0u), -i.worldPos.y);
    let broken = materialSample(coord, 0.9, 4, pixel);
    let stone = smoothstep(0.54, 0.70, valueNoise3(i.worldPos * 23.0));
    albedo = mix(palette[3u].rgb * 1.5, vec3<f32>(0.19, 0.16, 0.125), stone) * (0.35 + 1.3 * broken.r);
    rough = 0.93;
    microNormal = faceRelief((broken.gb - 0.502) * 1.7, axis);
    bevel = mix(0.82, 1.0, smoothstep(0.0, 0.12, edge));
  } else if (!architectural) {
    // per-voxel colour jitter (the micro-voxel signature)
    albedo *= (0.936 + 0.127 * h1) * vec3<f32>(1.0 + (h2 - 0.5) * 0.06, 1.0, 1.0 - (h2 - 0.5) * 0.05);
  }
  if (i.kind == 2u) {
    // Worn enamel, exposed steel and a broken-in brass finish. Texture
    // coordinates are local so every scratch stays put as the camera moves.
    let coord = i.voxelPos;
    if (m == 7u || m == 9u) {
      let surface = textureSampleLevel(street, skySampler, fract((coord.xz + coord.y * vec2<f32>(0.76, 0.27)) * 0.016), 0.0);
      let grain = hashf(hash3i(vec3<i32>(floor(coord * 8.0))));
      let wear = (1.0 - smoothstep(0.0, 0.05, edge)) * smoothstep(0.48, 0.74, surface.b + 0.08 * grain);
      let patina = 0.36 + surface.g * 0.93 + grain * 0.62;
      albedo = mix(vec3<f32>(0.063, 0.058, 0.054), vec3<f32>(0.27, 0.087, 0.035), 0.28 * surface.r);
      metal = 0.69;
      rough = 0.47;
      if (axis == 0u && coord.y > 6.0 && coord.y < 12.5) {
        let stripe = fract((coord.z + abs(coord.y - 9.25) * 0.72) / 4.0);
        let yellow = smoothstep(0.33, 0.50, surface.g + 0.38 * grain);
        albedo = mix(vec3<f32>(0.028, 0.026, 0.022), vec3<f32>(0.72, 0.41, 0.047), select(0.0, yellow, stripe > 0.54));
        metal = 0.29;
      }
      albedo = mix(albedo * patina, vec3<f32>(0.34, 0.31, 0.29), wear * 0.40);
      rough = clamp(rough + 0.16 * (surface.b - 0.5) - wear * 0.14, 0.36, 0.76);
      bevel = 1.0;
    } else if (m == 1u || m == 5u || m == 16u || m == 19u || m == 30u || m == 31u || m == 32u) {
      // Aged prop finishes: satin metals too rough to mirror the low sun, and
      // matte chevron paint. Scans are mapped in lattice units across voxels.
      var face = select(select(coord.xy, coord.xz, axis == 1u), coord.zy, axis == 0u);
      face += vec2<f32>(0.37, 0.61) * select(select(coord.z, coord.y, axis == 1u), coord.x, axis == 0u);
      let grainAxes = vec2<f32>(select(coord.x, coord.y, axis == 0u), select(coord.z, coord.y, axis == 2u) * 0.12);
      let texel = pixel / 0.015;
      let mottle = materialSample(face, 34.0, 0, texel);
      let brushed = materialSample(grainAxes, 11.0, 1, texel);
      let grit = materialSample(face + vec2<f32>(13.7, 5.3), 13.0, 4, texel);
      let chip = smoothstep(0.62, 0.70, grit.r);
      let chevronPaint = m == 5u || m == 30u;
      var finish = vec4<f32>(0.026, 0.027, 0.029, 0.66); // m == 1: aged gunmetal
      metal = 0.40;
      if (m == 31u) { finish = vec4<f32>(0.042, 0.042, 0.042, 0.61); metal = 0.50; }
      if (m == 19u) { finish = vec4<f32>(0.112, 0.106, 0.094, 0.55); metal = 0.60; }
      if (m == 32u) {
        let patina = smoothstep(0.47, 0.61, mottle.r);
        finish = mix(vec4<f32>(0.088, 0.070, 0.036, 0.62), vec4<f32>(0.042, 0.039, 0.027, 0.72), patina);
        metal = mix(0.52, 0.34, patina);
      }
      if (m == 16u) { finish = vec4<f32>(0.062, 0.038, 0.022, 0.69); }
      if (m == 30u) { finish = vec4<f32>(0.015, 0.014, 0.012, 0.72); metal = 0.0; }
      if (m == 5u) { finish = vec4<f32>(mix(vec3<f32>(0.64, 0.37, 0.026), vec3<f32>(0.40, 0.25, 0.048), smoothstep(0.46, 0.64, mottle.r)), 0.67); metal = 0.0; }
      let tone = 1.0 + 1.1 * (mottle.r - 0.5) + 0.8 * (brushed.r - 0.5) - 0.3 * (1.0 - smoothstep(0.30, 0.42, grit.r));
      albedo = finish.rgb * max(0.5, tone) * (0.92 + 0.16 * h1);
      rough = clamp(finish.a + 0.35 * (brushed.r - 0.5), 0.50, 0.80);
      // Chipped paint shows dark steel; bare metal picks up a faint bright scuff.
      albedo = mix(albedo, vec3<f32>(0.085, 0.078, 0.064), chip * select(0.35, 0.9, chevronPaint));
      if (chevronPaint) { metal = mix(metal, 0.45, chip); }
      bevel = mix(0.9, 1.0, smoothstep(0.0, 0.09, edge));
    }
  }
  if (m == 14u && worldVoxel) {
    let moulding = abs(fract(i.voxelPos.y * 2.0) - 0.5);
    albedo *= mix(0.76, 0.92, smoothstep(0.0, 0.1, moulding));
    bevel = 1.0;
  }
  if (m == 24u || m == 25u || m >= 35u) { bevel = mix(0.97, 1.0, smoothstep(0.0, 0.08, edge)); }
  if ((flags & 8u) != 0u && anchored) {
    let pane = select(i.voxelPos.x, i.voxelPos.z, axis == 0u);
    let blinds = smoothstep(0.82, 0.92, fract(i.worldPos.y * 13.0));
    let streak = hashf(pcg(u32(floor(pane * 12.0))));
    albedo *= (0.70 + 0.40 * streak) * (1.0 - 0.22 * blinds);
    bevel = 1.0;
    // Old float glass is never quite flat, and grime breaks up its mirror.
    let sheet = i.worldPos * 2.7;
    microNormal = faceRelief((vec2<f32>(valueNoise3(sheet), valueNoise3(sheet + 31.0)) - 0.5) * 0.05, axis);
    let grime = smoothstep(0.52, 0.82, valueNoise3(i.worldPos * vec3<f32>(9.0, 2.0, 9.0)));
    rough = mix(rough, 0.22, grime * 0.6);
  }
  let vertical = axis != 1u;
  if ((flags & 1u) != 0u && vertical && worldVoxel) {
    // clapboard siding rows
    bevel = 1.0;
    let fy = fract(i.voxelPos.y);
    albedo *= mix(0.69, 0.86, smoothstep(0.0, 0.2, fy)) * select(1.0, 1.05, fy > 0.88);
  }
  // Fine fronts model their brick courses, and PlasterTerracotta is only laid as masonry there,
  // so they take mortar joints from masonryJoint instead of the mapped brick bond.
  let masonry = architectural && ((flags & 2u) != 0u || m == 9u);
  let brick = (flags & 2u) != 0u && !architectural;
  let paint = (flags & 1u) != 0u || (m >= 14u && m <= 16u) || masonry;
  if (anchored && (brick || paint || m == 3u || m == 20u || m == 19u)) {
    let coord = select(i.worldPos.xz, vec2<f32>(select(i.worldPos.x, i.worldPos.z, axis == 0u), -i.worldPos.y), vertical);
    let size = select(2.5, select(1.4, 1.8, brick), paint || brick);
    let grain = materialSample(coord, size, select(1, select(2, 3, brick), paint || brick), pixel);
    let strength = select(1.18, select(0.29, 0.76, brick), paint || brick);
    albedo *= max(0.18, 1.0 + strength * (2.0 * grain.r - 1.0));
    rough = mix(rough, grain.a, 0.33);
    let slope = (grain.gb - 0.502) * select(1.2, 0.72, paint || brick);
    microNormal = faceRelief(slope, axis);
    if (brick) { bevel = 1.0; }
  }
  // Relief follows the joinery: lapped boards and a rounded bead on painted trim.
  if (worldVoxel && vertical && ((flags & 1u) != 0u || m == 14u)) {
    let fade = clamp(1.6 - pixel * 30.0, 0.0, 1.0);
    if (m == 14u) {
      microNormal.y += 0.36 * sin(i.voxelPos.y * 4.0 * PI) * fade;
      let chip = step(0.76, valueNoise3(i.worldPos * 19.0)) * (1.0 - smoothstep(0.03, 0.14, edge));
      albedo *= 1.0 - 0.28 * chip * fade;
      rough = mix(0.46, 0.82, chip);
    } else {
      microNormal.y += (0.14 - 0.62 * (1.0 - smoothstep(0.02, 0.16, fract(i.voxelPos.y)))) * fade;
    }
  }
  if (masonry) {
    let joint = masonryJoint(i.worldPos, axis, pixel);
    albedo = mix(albedo * joint.tone, MORTAR_ALBEDO, joint.coverage);
    rough = mix(rough, 0.95, joint.coverage);
    microNormal += faceRelief(joint.relief, axis);
  } else if (architectural && ((flags & 1u) != 0u || m == 14u)) {
    let finish = paintFinish(i.worldPos, axis, m == 14u, rough, pixel);
    albedo *= finish.tint;
    rough = finish.roughness;
    microNormal += faceRelief(finish.relief, axis);
  }
  if ((flags & 64u) != 0u && anchored) {
    let g = select(i.voxelPos.x + i.voxelPos.z, i.voxelPos.y, vertical);
    albedo *= 0.9 + 0.1 * sin(g * 31.0 + h1 * 6.0);
  }
  if (m == ${PLANE_BARK_MATERIAL}u) {
    // Standing trunks map the scan in world metres. A fallen one keeps it on its own lattice.
    let p = select(i.voxelPos * VOXEL, i.worldPos, anchored);
    let coord = select(p.xz, vec2<f32>(select(p.x, p.z, axis == 0u), -p.y), vertical);
    let bark = barkSurface(coord, pixel);
    albedo *= bark.tint;
    rough = bark.roughness;
    if (anchored) { microNormal = faceRelief(bark.relief, axis); }
  }
  if ((flags & 32u) != 0u) {
    // A leaf cluster carries one blade a face. The crown voxels behind hold 5 cm blades, in shade.
    let cluster = i.kind == 6u;
    var blade = select(vec2<f32>(uv.x, 1.0 - uv.y), uv, axis == 1u);
    var seed = h ^ (i.normalId * 0x9e3779b9u);
    if (!cluster) {
      seed = hash3i(cell * 8 + vec3<i32>(vec2<i32>(blade * 4.0), i32(i.normalId)));
      blade = fract(blade * 4.0);
    }
    let leaf = leafSurface(blade, seed, select(0.05, 0.066, cluster), pixel);
    albedo *= leaf.tint * select(0.43, 1.0, cluster);
    rough = leaf.roughness;
    bevel = mix(0.9, 1.0, smoothstep(0.0, 0.1, edge));
    if (cluster || worldVoxel) { microNormal = faceRelief(leaf.relief, axis); }
  }
  let wetFlag = (flags & 4u) != 0u;
  if ((flags & 16u) != 0u && axis == 1u && worldVoxel) {
    // Water fills wheel ruts and cracks first and leaves stone crowns standing proud, so each
    // pool has a ragged aggregate edge. The rest of the pavement stays damp.
    let level = road.g + (road.b - 0.5) * 0.23 + 0.06 * fissure - 0.548;
    let pool = max(smoothstep(-0.015, 0.035, level - 0.09 * stoneHeight), 0.8 * gutter);
    wet = select(pool * 0.85, mix(0.30, 1.0, pool), asphaltTop);
    let damp = mix(clamp(0.31 + 0.45 * stoneHeight, 0.18, 0.50), 0.42, lanePaint);
    roadRoughness = mix(damp, 0.045, pool);
  } else if (wetFlag) { wet = 1.0; }
  var emissive = 0.0;
  if (length(p1.rgb) > 0.0) {
    emissive = 0.72 + 0.56 * hashf(hash3i(vec3<i32>(cell.x >> 1, cell.y >> 2, cell.z >> 1)));
    if (m == 26u) { emissive = select(3.9, 3.2, car); }
    if (car && m == 58u) { emissive = 1.55; }
  }
  // Cinders: a few scorched rim voxels keep glowing specks (4 cm sub-cells), not whole faces.
  let cinderSpeck = hashf(hash3i(vec3<i32>(floor(i.voxelPos * 5.0)) + vec3<i32>(17, 3, 5))) > 0.72 && edge > 0.12;
  let cinder = scorched && h1 > 0.975 && cinderSpeck;
  if (cutPavement) { wet = 0.0; }
  if (scorched) {
    if (anchored) {
      // Soot lies in patches over fractured mineral; it is not a flat black paint.
      let coord = select(i.worldPos.xz, vec2<f32>(select(i.worldPos.x, i.worldPos.z, axis == 0u), -i.worldPos.y), vertical);
      let broken = materialSample(coord, 0.8, 4, pixel);
      // Soot drifts in half-metre clouds, so neighbouring charred cells shade alike: a gradient
      // from smoky mineral to char, never a black and bare checkerboard.
      let soot = smoothstep(0.30, 0.78, valueNoise3(i.worldPos * 1.7) + 0.35 * valueNoise3(i.worldPos * 6.0) - 0.1);
      albedo = mix(albedo * 0.62 + vec3<f32>(0.030, 0.026, 0.020), albedo * 0.22 + vec3<f32>(0.012, 0.010, 0.008), soot) * (0.7 + 0.6 * broken.r);
      microNormal = faceRelief((broken.gb - 0.502) * 1.5, axis);
    } else {
      albedo *= 0.2;
    }
    rough = 0.95;
    wet = 0.0;
    if (cinder) { emissive = 0.0; albedo = vec3<f32>(0.9, 0.32, 0.06); }
  }
  // Fine cells carry their own relief: no 20 cm grid lines across them.
  if (architectural) { bevel = 1.0; }
  var occlusion = i.ao;
  if (car && (m == 24u || m == 25u || m == 39u || m == 56u)) {
    // Paint and glass are continuous films: no per-voxel speckle, and only a trace of the
    // stair-step occlusion that would stripe them.
    albedo = p0.rgb;
    occlusion = mix(i.ao, 1.0, 0.84);
    if (m == 25u) { bevel = 1.0; }
  }
  albedo *= bevel;
  // wet darkening (porous) + glossier response
  albedo *= mix(1.0, 0.72, wet * (1.0 - metal));
  // damp film stays slightly blurry; only standing water (and wet steel) approach mirror roughness
  if (asphaltTop && !scorched) {
    rough = roadRoughness;
  } else {
    rough = mix(rough, select(0.08, 0.16, metal > 0.5), wet * wet);
  }
  var emisOut = emissive * select(1.0, 0.28, i.kind == 2u);
  if (i.kind == 3u && m == 33u) { emisOut = 0.2 + 8.0 * i.ao; }
  if (i.kind == 3u && m == 42u) {
    albedo = mix(p0.rgb, vec3<f32>(0.90, 0.22, 0.08), i.ao);
    occlusion = 1.0;
  }
  if (i.kind == 3u && i.ao < 0.0) {
    emisOut = -i.ao / select(3.3, 1.87, m == 26u);
    occlusion = 1.0;
  }
  if (anchored && m == 26u) { emisOut *= 0.38; }
  if (cinder) { emisOut = 1.6; }
  let kindFlag = select(select(0.0, 16.0, i.kind != 0u) + select(0.0, 32.0, i.kind == 2u), ${f(ARCHITECTURAL_ALPHA)}, architectural);
  o.albedo = vec4<f32>(sqrt(clamp(albedo, vec3<f32>(0.0), vec3<f32>(1.0))), occlusion);
  let ripple = select(vec2<f32>(0.0), (road.ba - 0.5) * vec2<f32>(0.023, 0.044), asphaltTop);
  o.normal = vec4<f32>(normalize(i.worldNormal + microNormal * (1.0 - 0.90 * wet) + vec3<f32>(ripple.x + railCrown, 0.0, ripple.y)), emisOut + kindFlag);
  o.material = vec4<f32>(f32(select(m, 33u, cinder)) / 255.0, rough, metal, wet);
  // Screen-door fade for the passing streetcar. Keep all derivatives above the discard.
  let fade = i.mat >> 8u;
  if (fade != 0u) {
    let noise = fract(52.9829189 * fract(dot(i.pos.xy + vec2<f32>(5.588 * (frame.frameInfo.x % 64.0)), vec2<f32>(0.06711056, 0.00583715))));
    if (noise < f32(fade) / 255.0) { discard; }
  }
  // Static geometry is reconstructed from depth in the temporal pass. A row is
  // tied to the entity, not the table index, so visibility changes cannot swap velocities.
  if (!anchored && i.kind != 6u) {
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
  let style = i.voxelPos.x * 4.0;
  let family = u32(clamp(style, 0.0, 3.0));
  let vary = fract(style);
  let top = i.voxelPos.y;
  var periods = array<f32, 4>(1.55, 2.6, 2.1, 3.0);
  var halfWidths = array<f32, 4>(0.43, 0.25, 0.22, 0.24);
  var halfHeights = array<f32, 4>(0.34, 0.27, 0.43, 0.27);
  var shaded = array<vec3<f32>, 4>(vec3<f32>(0.14, 0.19, 0.26), vec3<f32>(0.62, 0.50, 0.33), vec3<f32>(0.34, 0.27, 0.19), vec3<f32>(0.30, 0.11, 0.06));
  var pale = array<vec3<f32>, 4>(vec3<f32>(0.30, 0.33, 0.35), vec3<f32>(0.80, 0.73, 0.58), vec3<f32>(0.66, 0.57, 0.43), vec3<f32>(0.52, 0.27, 0.15));
  let course = (top - i.worldPos.y) / 3.45;
  let bay = dot(abs(n.zx), i.worldPos.xz) / (periods[family] * (0.85 + 0.3 * vary));
  // The window lattice fades to its mean coverage before it becomes finer than a pixel.
  let detail = 1.0 - smoothstep(0.35, 0.8, max(fwidth(bay), fwidth(course)));
  let halfSize = vec2<f32>(halfWidths[family], halfHeights[family]);
  let panes = abs(fract(vec2<f32>(bay, course)) - 0.5);
  let pattern = (1.0 - smoothstep(halfSize.x - 0.05, halfSize.x + 0.05, panes.x))
    * (1.0 - smoothstep(halfSize.y - 0.05, halfSize.y + 0.05, panes.y));
  let opening = mix(4.0 * halfSize.x * halfSize.y, pattern, detail);
  let wall = mix(shaded[family], pale[family], vary);
  // Upper storeys of curtain glass return more sky than those facing the street.
  let sheen = smoothstep(0.0, max(top, 1.0), i.worldPos.y);
  let glass = select(wall * 0.24, wall * (0.34 + 1.15 * sheen), family == 0u);
  var color = mix(wall, glass, opening);
  // Cornices catch the low sun and the ground storey sits in shade.
  color = mix(color, wall * 1.4, (1.0 - smoothstep(0.7, 1.1, top - i.worldPos.y)) * select(0.9, 0.3, family == 0u));
  color *= mix(0.62, 1.0, smoothstep(2.0, 7.0, i.worldPos.y)) * (0.82 + 0.18 * abs(n.x));
  if (n.y > 0.5) { color = mix(vec3<f32>(0.14, 0.13, 0.12), vec3<f32>(0.36, 0.32, 0.27), vary); }
  o.albedo = vec4<f32>(sqrt(clamp(color, vec3<f32>(0.0), vec3<f32>(1.0))), 1.0);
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
@group(2) @binding(12) var meshShadowMap: texture_depth_2d;

fn meshVisibility(p: vec3<f32>, n: vec3<f32>) -> f32 {
  if (frame.meshShadowInfo.x < 0.5) { return 1.0; }
  let c = frame.meshShadowViewProj * vec4<f32>(p + n * 0.02, 1.0);
  if (any(abs(c.xy) > vec2<f32>(0.999)) || c.z < 0.0 || c.z > 1.0) { return 1.0; }
  let uv = c.xy * vec2<f32>(0.5, -0.5) + 0.5;
  let texel = 1.0 / f32(textureDimensions(meshShadowMap).x);
  var lit = 0.0;
  for (var k = 0; k < 4; k++) {
    let jitter = vec2<f32>(f32(k & 1) - 0.5, f32(k >> 1u) - 0.5) * texel * 1.5;
    lit += textureSampleCompareLevel(meshShadowMap, hitShadowSampler, uv + jitter, c.z - 0.0006);
  }
  return lit * 0.25;
}

${PANE_INTERIOR_WGSL}
// The front surface of a window reflects the street. Its transmitted ray
// starts beyond one pane and intersects the actual editable interior.
fn windowLight(wp: vec3<f32>, n: vec3<f32>, warm: bool, architectural: bool) -> vec3<f32> {
  let rd = normalize(wp - frame.camPos.xyz);
  let paneDepth = select(VOXEL, ${f(FACADE_CELL_M)}, architectural);
  var start = wp + rd * (paneDepth + 0.005) / max(0.12, -dot(n, rd));
  if (architectural && onDiagonalPlane(n)) { start = diagonalPaneExit(wp, rd); }
  var hit = traceGrid(start, rd, 9.5, 40, false);
  if (architectural) { hit = traceBehindPane(start, rd, n, hit); }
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
  let architectural = isArchitecturalSurface(nw.w);
  let pane = (!entity || architectural) && (material == 17u || material == 18u);
  var transmitted = vec3<f32>(0.0);
  if (pane) {
    transmitted = sqrt(windowLight(wp, nw.xyz, material == 18u, architectural));
    // World panes carry no sun term. Facade panes keep theirs for the solar glint.
    if (!architectural) {
      textureStore(sunVisOut, p, vec4<f32>(0.0, transmitted));
      return;
    }
  }
  var vis: f32;
  if (frame.quality.x > 0.5) {
    // Fronts are broad walls: they take the world's shadow map offset against acne.
    let projected = frame.sunViewProj * vec4<f32>(wp + nw.xyz * select(0.14, 0.05, entity && !architectural), 1.0);
    let uv = projected.xy * vec2<f32>(0.5, -0.5) + 0.5;
    let lit = textureSampleCompareLevel(hitShadowMap, hitShadowSampler, uv, projected.z - 0.00010);
    vis = select(0.0, lit, dot(nw.xyz, frame.sunDir.xyz) > 0.0);
  } else if (architectural) {
    // Start just off the surface and toward the eye, so shadows of sills and trim stay attached.
    let toEye = frame.camPos.xyz - wp;
    let bias = ${f(ARCHITECTURAL_SUN_BIAS_M)} + 0.0001 * length(toEye);
    var origin = wp + normalize(toEye) * bias;
    if (onDiagonalPlane(nw.xyz)) {
      // Start on the plane through the stair's outer corners, so its own steps do not shade it.
      // Whatever stands proud of that plane still does.
      let side = sign(nw.xz);
      let steps = dot(side, wp.xz - ORIGIN.xz) / ${f(FACADE_CELL_M)};
      let lift = (ceil(steps + 0.02) - steps) * ${f(FACADE_CELL_M)} * 0.5;
      origin += vec3<f32>(side.x, 0.0, side.y) * lift;
    }
    vis = sunVisibility(origin, nw.xyz, bias);
  } else {
    vis = sunVisibility(wp, nw.xyz, select(0.14, 0.035, entity));
  }
  vis *= meshVisibility(wp, nw.xyz);
  textureStore(sunVisOut, p, select(vec4<f32>(vis), vec4<f32>(vis, transmitted), pane));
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
  // Static architecture stands where the grid's walls stood, so it reads the world irradiance cache.
  var gi = cachedIrradiance(wp, n, entity && !isArchitecturalSurface(nw.w));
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
${TRACE_CORE_FN}
${CANOPY_LIGHT_WGSL}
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
  let mask = binMask(u32(region.x + dimensions.x * (region.y + dimensions.y * region.z)));
  var contact = 0.0;
  for (var word = 0u; word < ${C.maskWords}u; word++) {
    var bits = maskWord(mask, word);
    while (bits != 0u) {
      let row = word * 32u + countTrailingZeros(bits);
      bits &= bits - 1u;
      let entity = entities[row];
      let size = entity.aabbMax.w;
      let extent = vec3<f32>(entity.dims.xyz) * size;
      if (extent.z < 2.6 || extent.x < 1.0 || (u32(entity.aabbMin.w) & ${ENTITY_FLAG_ARCHITECTURAL}u) != 0u) { continue; }
      let local = (entity.worldToLocal * vec4<f32>(p, 1.0)).xyz * size;
      let d = abs(local.xz - extent.xz * 0.5) - extent.xz * 0.5 + 0.1;
      let distanceM = length(max(d, vec2<f32>(0.0))) + abs(local.y) * 0.75;
      var shade = 1.0 - smoothstep(0.0, 0.75, distanceM);
      if (abs(extent.z - ${f(CYBERCAB_LENGTH_M)}) < 0.02) {
        // Cybercab: lighter shade under the floor and a tight dark one where each tyre meets the road.
        let axle = min(abs(local.z - ${f(CYBERCAB_REAR_AXLE_Z_M)}), abs(local.z - ${f(CYBERCAB_FRONT_AXLE_Z_M)}));
        let tyre = abs(vec2<f32>(abs(local.x - extent.x * 0.5) - 0.75, axle)) - vec2<f32>(0.125, 0.17);
        let tyreDistance = length(max(tyre, vec2<f32>(0.0))) + abs(local.y) * 0.75;
        shade = max(shade * 0.86, 1.0 - smoothstep(0.0, 0.26, tyreDistance));
      }
      contact = max(contact, shade);
    }
  }
  return 1.0 - 0.87 * contact;
}

// Screen-space contact shadow supplements the 80 cm cache around steps,
// tyres and window recesses. Reject samples behind the receiving plane.
fn contactVisibility(p: vec2<i32>, wp: vec3<f32>, n: vec3<f32>, distanceM: f32, flags: f32, mat: u32, jitter: f32) -> f32 {
  if (distanceM > 62.0) { return 1.0; }
  let radius = select(0.82, 0.095, flags >= 48.0);
  // Adjacent faces of the same 45-degree run are at most half a cell
  // diagonal apart along its normal. Recesses and trim still cast contact shadows.
  let diagonal = isArchitecturalSurface(flags) && onDiagonalPlane(n);
  // One car cell of tolerance prevents a stair from shading its own painted riser.
  let finish = mat == 24u || mat == 25u || mat == 56u || mat == 59u;
  let allowance = select(select(0.0, 0.022, finish), ${f(FACADE_CELL_M * Math.SQRT1_2)}, diagonal);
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
        let facing = max((dot(delta, n) - allowance) * inverseSqrt(d2) - 0.1, 0.0);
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

${farFieldSource('wgsl')}
// Haze across the waterfront: the sky just above the horizon, a little darker, so each layer of
// distance stays separate from the sky behind it. It pools near the ground and roofs emerge from it.
fn distantHaze(color: vec3<f32>, wp: vec3<f32>, rd: vec3<f32>, dist: f32) -> vec3<f32> {
  let golden = smoothstep(0.0, 1.0, frame.prevCamPos.w);
  let horizon = visibleSky(normalize(vec3<f32>(rd.x, 0.02, rd.z)));
  let haze = mix(vec3<f32>(luminance(horizon)), horizon, 0.55) * mix(vec3<f32>(0.78, 0.83, 0.90), vec3<f32>(0.57, 0.54, 0.48), golden);
  let pooling = 0.45 + 0.55 * smoothstep(-1.0, 40.0, wp.y);
  return mix(haze, color, exp(-max(dist - 120.0, 0.0) * frame.fogColor.a * 0.70) * pooling);
}

// Grazing water returns the sky and far shore, broken into wind slicks, with a low-sun path.
fn bayWater(ro: vec3<f32>, wp: vec3<f32>, rd: vec3<f32>, dist: f32) -> vec3<f32> {
  let golden = smoothstep(0.0, 1.0, frame.prevCamPos.w);
  let mirrored = normalize(vec3<f32>(rd.x, 0.012 - rd.y, rd.z));
  let shore = farField(ro, mirrored, visibleSky(mirrored));
  // Slicks and glitter average out before they become finer than a pixel.
  let slick = mix(valueNoise3(vec3<f32>(wp.x * 0.016, wp.z * 0.075, 0.5)), 0.5, smoothstep(220.0, 520.0, dist));
  var water = shore * mix(vec3<f32>(0.46, 0.50, 0.56), vec3<f32>(0.88, 0.85, 0.80), smoothstep(0.30, 0.72, slick));
  let toward = max(dot(normalize(rd.xz), normalize(frame.sunDir.xz)), 0.0);
  let ripple = valueNoise3(vec3<f32>(wp.x * 0.30, wp.z * 0.55, frame.camPos.w * 0.7));
  let glitter = mix(smoothstep(0.66, 0.90, ripple), 0.14, smoothstep(120.0, 420.0, dist));
  water += frame.sunColor.rgb * pow(toward, 30.0) * glitter * golden * 1.1;
  return water;
}

// ---- see-through portals ----
// Each end is an upright elliptical aperture. A camera ray that crosses the front of an open,
// linked aperture continues from the partner end, turned half a turn about the up axis, through
// the live voxel world. An unlinked or opening end shows a swirling amber film.
// Specialised per pipeline: frames with no open portal use the variant without the portal trace.
override PORTALS_ENABLED: bool = true;
const PORTAL_STRIDE: i32 = ${C.portalVectors};
const PORTAL_AMBER = vec3<f32>(1.0, 0.62, 0.18);
const PORTAL_COPPER = vec3<f32>(0.95, 0.36, 0.10);

struct PortalCrossing {
  index: i32,
  t: f32,
  local: vec2<f32>,
};

fn portalVector(index: i32, row: i32) -> vec4<f32> { return frame.portals[index * PORTAL_STRIDE + row]; }

// The nearest aperture this ray enters from its front face before tMax. local is the crossing
// point in aperture units: length 1 on the rim of the (opening-scaled) ellipse.
fn portalCrossing(ro: vec3<f32>, rd: vec3<f32>, tMax: f32) -> PortalCrossing {
  var best: PortalCrossing;
  best.index = -1;
  best.t = tMax;
  for (var i = 0; i < ${C.maxPortals}; i++) {
    let state = portalVector(i, 4);
    if (state.w < 0.5 || state.y < 0.02) { continue; }
    let center = portalVector(i, 0);
    let normal = portalVector(i, 1);
    let facing = dot(rd, normal.xyz);
    if (facing > -1e-4) { continue; }
    let t = dot(center.xyz - ro, normal.xyz) / facing;
    if (t <= 0.0 || t >= best.t) { continue; }
    let q = ro + rd * t - center.xyz;
    let scale = state.y;
    let local = vec2<f32>(dot(q, portalVector(i, 2).xyz) / (center.w * scale), dot(q, portalVector(i, 3).xyz) / (normal.w * scale));
    if (dot(local, local) > 1.0) { continue; }
    best.index = i;
    best.t = t;
    best.local = local;
  }
  return best;
}

fn portalColor(index: i32) -> vec3<f32> {
  return select(PORTAL_AMBER, PORTAL_COPPER, portalVector(index, 4).x > 0.5);
}

// Opaque swirling film: two counter-rotating noise layers drawn into a vortex.
fn portalFilm(index: i32, local: vec2<f32>) -> vec3<f32> {
  let time = frame.camPos.w;
  let r = length(local);
  let angle = atan2(local.y, local.x) + r * 3.4 - time * 1.7;
  let swirl = vec2<f32>(cos(angle), sin(angle)) * (0.6 + r * 2.6);
  let seed = f32(index) * 7.31;
  let coarse = valueNoise3(vec3<f32>(swirl * 1.6, time * 0.45 + seed));
  let fine = valueNoise3(vec3<f32>(swirl.yx * 4.3 + vec2<f32>(0.0, time * 0.8), seed - time * 0.3));
  let glow = 0.12 + 1.15 * coarse + 0.3 * fine;
  let warm = mix(portalColor(index), vec3<f32>(1.0, 0.70, 0.28), smoothstep(0.6, 1.0, coarse * fine * 1.8));
  return warm * glow * (0.5 + 0.8 * r * r) * 1.15;
}

// Sun visibility at a surface seen through a portal: the sun shadow map inside its frustum,
// a traced shadow ray outside it.
fn portalSunVisibility(p: vec3<f32>, normal: vec3<f32>) -> f32 {
  let c = frame.sunViewProj * vec4<f32>(p + normal * 0.10, 1.0);
  if (any(abs(c.xy) > vec2<f32>(0.999)) || c.z < 0.0 || c.z > 1.0) {
    let h = traceScene(p + normal * 0.06, frame.sunDir.xyz, 200.0, 256, RAY_SHADOW);
    return select(1.0, 0.0, h.hit);
  }
  return textureSampleCompareLevel(shadowMap, shadowSampler, c.xy * vec2<f32>(0.5, -0.5) + 0.5, c.z - 0.00010);
}

fn portalCellSolid(v: vec3<i32>) -> bool {
  if (any(v < vec3<i32>(0)) || any(v >= GRID_I)) { return false; }
  let slot = worldSlot(v >> vec3<u32>(4u));
  if (slot == 0u) { return false; }
  let base = (slot - 1u) * SLOT_WORDS;
  let l = v & vec3<i32>(15);
  let sbc = l >> vec3<u32>(2u);
  let sb = u32(sbc.x + 4 * (sbc.y + 4 * sbc.z));
  if ((pool[base + (sb >> 5u)] & (1u << (sb & 31u))) == 0u) { return false; }
  let lb = l & vec3<i32>(3);
  let b = u32(lb.x + 4 * (lb.y + 4 * lb.z));
  return (pool[base + SLOT_BITS + sb * 2u + (b >> 5u)] & (1u << (b & 31u))) != 0u;
}

// Per-voxel relief for a world surface seen through a portal, as the rasterised view draws it:
// the 0.2 m cell seams, a per-cell tone, and contact occlusion from the cells bordering the
// face. Returns (albedo scale, ambient occlusion). Entity hits keep their own palette.
fn portalVoxelDetail(p: vec3<f32>, n: vec3<f32>, rd: vec3<f32>, distanceM: f32) -> vec2<f32> {
  let g = (p - ORIGIN) / VOXEL - n * 0.02;
  let cell = vec3<i32>(floor(g));
  if (!portalCellSolid(cell)) { return vec2<f32>(1.0); }
  let f = g - floor(g);
  let a = abs(n);
  var u = vec3<i32>(1, 0, 0);
  var w = vec3<i32>(0, 0, 1);
  if (a.x > 0.5) { u = vec3<i32>(0, 1, 0); } else if (a.z > 0.5) { w = vec3<i32>(0, 1, 0); }
  let fu = dot(f, vec3<f32>(u));
  let fw = dot(f, vec3<f32>(w));
  // Seams resolve while a cell spans a few pixels and fade to their mean before they alias.
  // A pixel stretches across a face seen at a grazing angle.
  let pixelCells = distanceM * frame.camBasis.w * 2.0 / (frame.resolution.y * VOXEL * max(abs(dot(n, rd)), 0.15));
  let edge = min(min(fu, 1.0 - fu), min(fw, 1.0 - fw));
  let seam = mix(0.8, 1.0, smoothstep(0.0, max(0.075, pixelCells * 0.75), edge));
  let tone = mix(0.97, seam, 1.0 - smoothstep(0.35, 0.9, pixelCells)) * (0.93 + 0.14 * hashf(hash3i(cell)));
  let front = cell + vec3<i32>(round(n));
  var occlusion = 1.0;
  if (portalCellSolid(front - u)) { occlusion -= 0.24 * (1.0 - fu) * (1.0 - fu); }
  if (portalCellSolid(front + u)) { occlusion -= 0.24 * fu * fu; }
  if (portalCellSolid(front - w)) { occlusion -= 0.24 * (1.0 - fw) * (1.0 - fw); }
  if (portalCellSolid(front + w)) { occlusion -= 0.24 * fw * fw; }
  return vec2<f32>(tone, max(occlusion, 0.45));
}

fn portalSurface(h: TraceHit, ro: vec3<f32>, rd: vec3<f32>, distanceM: f32) -> vec3<f32> {
  let p = ro + rd * h.t;
  let detail = portalVoxelDetail(p, h.normal, rd, distanceM);
  let albedo = h.albedo * detail.x;
  let L = frame.sunDir.xyz;
  let ndl = max(dot(h.normal, L), 0.0);
  var direct = vec3<f32>(0.0);
  if (ndl > 0.0) {
    direct = frame.sunColor.rgb * frame.sunDir.w * ndl * portalSunVisibility(p, h.normal);
  }
  let openShade = mix(frame.ambient.rgb, frame.skyZenith.rgb, h.normal.y * 0.5 + 0.5);
  let skyAmbient = mix(frame.ambient.rgb, skyRadiance(vec3<f32>(0.0, 1.0, 0.0), false), 0.5 + 0.5 * h.normal.y);
  let ambient = mix(skyAmbient, openShade, 0.4) * frame.fogParams.z * 0.9 * detail.y;
  return albedo * (direct + ambient) + albedo * h.emissive * 2.2;
}

// Radiance through a crossed aperture (rgb) and the total ray length to what it shows (a).
fn portalView(ro: vec3<f32>, rd: vec3<f32>, entry: PortalCrossing) -> vec4<f32> {
  var crossing = entry;
  var origin = ro + rd * entry.t;
  var direction = rd;
  var travelled = entry.t;
  for (var bounce = 0; bounce < 3; bounce++) {
    let a = crossing.index;
    let stateA = portalVector(a, 4);
    let b = i32(stateA.z);
    var color: vec3<f32>;
    if (b < 0 || stateA.y < 0.999 || portalVector(b, 4).w < 0.5 || portalVector(b, 4).y < 0.999) {
      color = portalFilm(a, crossing.local);
    } else {
      // Frame A to frame B, mirrored across both in-plane axes' normal: (x, y, z) -> (-x, y, -z).
      let rightA = portalVector(a, 2).xyz; let upA = portalVector(a, 3).xyz; let normalA = portalVector(a, 1).xyz;
      let rightB = portalVector(b, 2).xyz; let upB = portalVector(b, 3).xyz; let normalB = portalVector(b, 1).xyz;
      let q = origin - portalVector(a, 0).xyz;
      let o = portalVector(b, 0).xyz - dot(q, rightA) * rightB + dot(q, upA) * upB + normalB * 0.02;
      let d = normalize(-dot(direction, rightA) * rightB + dot(direction, upA) * upB - dot(direction, normalA) * normalB);
      let h = traceScene(o, d, 600.0, 512, RAY_SECONDARY);
      let next = portalCrossing(o, d, h.t);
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
    }
    // The rim glows inside the aperture edge in the end's own colour.
    let r = length(entry.local);
    let rim = smoothstep(0.86, 1.0, r);
    color = mix(color, portalColor(entry.index) * 3.2, rim * 0.85);
    return vec4<f32>(color, travelled);
  }
  return vec4<f32>(portalFilm(entry.index, entry.local), entry.t);
}

// Blackbody (Planck locus approximation, 900-6500 K) -> linear RGB.
fn blackbody(tempK: f32) -> vec3<f32> {
  let t = clamp(tempK, 900.0, 3200.0) / 100.0;
  let r = 1.0;
  let g = clamp(0.39 * log(t) - 0.634, 0.0, 1.0);
  let b = clamp(0.543 * log(max(t - 10.0, 0.001)) - 1.196, 0.0, 1.0) * 0.6;
  let c = srgbToLinear(vec3<f32>(r, g, min(b, g * 0.8)));
  let lum = pow(t / 32.0, 4.0);
  return mix(c * lum, vec3<f32>(1.0, 0.98, 0.95), clamp((tempK - 3200.0) / 3300.0, 0.0, 1.0));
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

// Each fire head leans its own way and is pinched where it leaves the fracture,
// so a cluster does not read as a stack of spheres.
fn fireColumn(lp: vec3<f32>, seed: f32) -> vec3<f32> {
  let lean = (fract(vec2<f32>(seed * 0.618034, seed * 0.414214)) - 0.5) * 0.55;
  let pinch = 1.0 + max(-lp.y, 0.0) * 0.62;
  return vec3<f32>((lp.x - lean.x * lp.y) * pinch, lp.y * 0.92, (lp.z - lean.y * lp.y) * pinch);
}

const NEAR_SMOKE_START_M = 0.3;
const NEAR_SMOKE_END_M = 2.8;
const NEAR_SMOKE_FLOOR = 0.32;

// Fireball + soot + dust volumes. Returns premultiplied (rgb, transmittance).
// Encoding: intensity >= 0 is a fireball (heat scale); intensity < 0 is a cold dust/plaster haze
// whose density scale is -intensity (no emission, lit only where the sun shadow map is open, so
// sunbeams through blast holes read as shafts inside the volume).
fn explosions(ro: vec3<f32>, rd: vec3<f32>, maxT: f32, jitter: f32) -> vec4<f32> {
  var acc = vec3<f32>(0.0);
  var trans = 1.0;
  let count = i32(frame.frameInfo.w);
  let sunE = frame.sunColor.rgb * frame.sunDir.w;
  let cosSun = dot(rd, frame.sunDir.xyz);
  // A camera inside a blast keeps a readable view: soot thins within a few
  // metres of the lens and total opacity never closes past the floor.
  var inside = false;
  for (var e = 0; e < count; e++) {
    let a = frame.blasts[e * 3];
    let b = frame.blasts[e * 3 + 1];
    // Weapon flash and the grazing contour of the upper shock shell. Clamp the ray to
    // visible depth and the launch plane so the same shell draws its footprint on the street.
    if (b.w == 0.0 && b.z >= 0.0) {
      let pulse = frame.blasts[e * 3 + 2];
      let origin = ro - a.xyz;
      let nearGain = smoothstep(3.5, 8.0, length(origin));
      let closest = -dot(origin, rd);
      let nearPoint = origin + clamp(closest, 0.0, maxT) * rd;
      let distanceSquared = dot(nearPoint, nearPoint);
      let reach = max(a.w * 1.35, pulse.y + 0.32);
      if (distanceSquared > reach * reach) { continue; }
      if (pulse.x > 0.0) {
        let falloff = max(0.0, 1.0 - distanceSquared / (0.36 * a.w * a.w));
        acc += vec3<f32>(1.0, 0.98, 0.95) * (60.0 * nearGain * nearGain * pulse.x * falloff);
      }
      if (pulse.z > 0.0 && pulse.y > 0.0) {
        var contour = nearPoint;
        if (contour.y < 0.0 && abs(rd.y) > 0.0001) {
          contour = origin + rd * clamp(-origin.y / rd.y, 0.0, maxT);
        }
        if (contour.y >= -0.001) {
          let separation = (length(contour) - pulse.y) / 0.12;
          var tint = vec3<f32>(0.9, 0.96, 1.0);
          if ((u32(frame.blastInfo.y) & (1u << u32(e))) != 0u) { tint = vec3<f32>(0.48, 0.76, 1.0); }
          if ((u32(frame.blastInfo.z) & (1u << u32(e))) != 0u) { tint = vec3<f32>(1.0, 0.2, 0.12); }
          acc += tint * (8.0 * nearGain * pulse.z * exp(-separation * separation));
        }
      }
      let seconds = b.x * 0.3;
      if (seconds >= 0.25 || b.z <= 0.0) { continue; }
      let burn = 1.0 - smoothstep(0.12, 0.25, seconds);
      let growth = select(1.0 - 0.4 * smoothstep(0.1, 0.25, seconds), 1.0 - 0.6 * exp(-seconds / 0.03), seconds < 0.1);
      let radius = a.w * growth;
      let offset = origin - vec3<f32>(0.0, 1.2 * a.w * seconds, 0.0);
      let midpoint = -dot(offset, rd);
      let chord = midpoint * midpoint + radius * radius - dot(offset, offset);
      if (chord <= 0.0) { continue; }
      let enter = max(0.0, midpoint - sqrt(chord));
      let leave = min(maxT, midpoint + sqrt(chord));
      if (leave <= enter) { continue; }
      // March the front of the billows. Only an occupied sample pays for the heat bands.
      let phase = fract(vec3<f32>(0.121, 0.547, 0.337) * b.y) - vec3<f32>(0.0, seconds, 0.0);
      let stride = (leave - enter) / 8.0;
      for (var stepIndex = 0; stepIndex < 8; stepIndex++) {
        let local = (offset + rd * (enter + (f32(stepIndex) + 0.5) * stride)) / radius;
        let noise = volumeNoise(local * 0.34 + phase);
        let fuel = 0.86 - length(local) + (0.45 - noise.b) * 0.64 + (noise.r - 0.5) * 0.36 - (1.0 - burn) * 0.54;
        if (fuel <= 0.0) { continue; }
        let energy = fuel + 0.43 * noise.g + 0.24 * (1.0 - length(local.xy));
        let band = 0.42 + 0.25 * step(0.32, energy) + 0.33 * step(0.49, energy);
        let emission = blackbody(max(1450.0, pulse.w * band)) * (2.0 + 6.0 * band);
        let opacity = nearGain * burn * smoothstep(0.0, 0.045, fuel);
        acc += trans * opacity * emission;
        trans *= 1.0 - opacity;
        break;
      }
      continue;
    }
    let center = a.xyz;
    let R = a.w;
    let age = b.x;
    let seed = b.y;
    let heatScale = max(b.z, 0.0);
    let smoke = b.w;
    let outer = R * 1.25;
    let oc = ro - center;
    let bq = dot(oc, rd);
    let cq = dot(oc, oc) - outer * outer;
    let disc = bq * bq - cq;
    if (disc <= 0.0) { continue; }
    inside = inside || cq < 2.25 * R;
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
      let folded = fireColumn(lp, seed) + (flow.rgb - 0.5) * 0.40;
      let cells = volumeNoise(folded * 0.47 - rise * 0.23 + phase.yzx);
      // The third coordinate follows height and is compressed, so tongues climb.
      let eddy = volumeNoise(folded.zxy * vec3<f32>(0.97, 0.97, 0.74) - rise.yzx + phase.zxy);
      let r = length(folded);
      // Rounded cellular heads, with the slow field pushing whole lobes outward.
      let billow = (0.47 - cells.b) * 1.18 + (0.46 - eddy.b) * 0.42 + (flow.b - 0.45) * 0.46;
      let erosion = (cells.r - 0.5) * 0.15 + (eddy.g - 0.5) * 0.19;
      let shell = 0.80 - r + billow + erosion;
      let bounds = 1.0 - smoothstep(1.06, 1.24, length(lp));
      let density = smoothstep(-0.05, 0.09, shell) * bounds * smokeCarve(p) * (1.0 - smoothstep(0.28, 0.97, age)) * smoothstep(NEAR_SMOKE_START_M, NEAR_SMOKE_END_M, t);
      if (density > 0.0005) {
        // Soot gathers in the creases where neighbouring billows meet.
        let fold = max(1.0 - smoothstep(0.02, 0.23, cells.a), 0.6 * (1.0 - smoothstep(0.01, 0.13, eddy.a)));
        let core = 0.98 - r * 0.84 + billow * 0.54 + (flow.g - 0.5) * 0.44;
        let tongues = (cells.g - 0.5) * 0.52 + (eddy.r - 0.5) * 0.62;
        let stem = max(-lp.y, 0.0) * 0.24;
        let cooling = pow(1.0 - age, 2.4) * heatScale;
        let heat = clamp((core + tongues + stem - fold * 0.66) * cooling, 0.0, 1.65);
        let emission = blackbody(900.0 + 2060.0 * heat) * (heat * heat * 9.0) * vec3<f32>(1.0, 0.76, 0.65);
        let shadow = shadowLit(p);
        let shade = clamp(dot(normalize(folded + vec3<f32>(0.0001)), frame.sunDir.xyz) * 0.5 + 0.5, 0.0, 1.0);
        let soot = mix(vec3<f32>(0.036, 0.030, 0.029), vec3<f32>(0.27, 0.23, 0.20), smoothstep(0.15, 0.7, age));
        let light = frame.ambient.rgb * 0.55 + sunE * (0.2 + 0.8 * shadow) * lobe * shade * shade * 0.44;
        // Smoke facing into the hot interior takes a deep orange fill.
        let fill = vec3<f32>(0.62, 0.13, 0.018) * min(cooling, 2.0) * (1.0 - fold) * smoothstep(1.15, 0.35, r) * 0.24;
        let scatter = soot * light * (0.34 + 1.16 * cells.r) * (1.0 - 0.6 * fold) + fill;
        let sigma = density * (3.6 + 5.6 * smoke + 3.4 * fold) * (1.0 - 0.46 * min(heat, 1.0)) / R;
        let stepT = exp(-sigma * dt);
        acc += trans * (1.0 - stepT) * (scatter + emission);
        trans *= stepT;
        if (trans < 0.008) { break; }
      }
      t += dt;
    }
  }
  if (inside && trans < NEAR_SMOKE_FLOOR) {
    acc *= (1.0 - NEAR_SMOKE_FLOOR) / max(1e-4, 1.0 - trans);
    trans = NEAR_SMOKE_FLOOR;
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
  // Share of the froxel volume this pixel receives. The sky table already holds its own air.
  var airWeight = select(1.0, 0.12, depth <= 0.0);
  if (depth <= 0.0) {
    color = farField(cam, rd, visibleSky(rd));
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
    // Car glass is a laminated compound pane: two interfaces reflect about twice a single sheet.
    let f0 = select(mix(vec3<f32>(mix(0.04, 0.021, wet)), albedo, metal), vec3<f32>(0.135), mat == 25u);
    let ndv = clamp(dot(n, V), 0.0, 1.0);
    let F = fresnelSchlick(ndv, f0, rough);
    let kd = (1.0 - metal) * (1.0 - F * 0.5);
    let aoTerm = mix(0.55, 1.0, ao);
    var c = albedo * kd * (sunE * ndl * sunVis + gi * aoTerm);
    if ((flags < 16.0 || isArchitecturalSurface(flags)) && (mat == 17u || mat == 18u)) {
      c = c * 0.12 + visibility.gba * visibility.gba * (1.0 - F) * aoTerm;
    }
    // A damp pavement carries its water film only in the smooth hollows between matte stone
    // crowns, so both specular lobes are weighted by that area. Standing water covers it all.
    let asphalt = (mat == 1u || mat == 2u || (mat == 3u && wet > 0.0) || mat == 5u) && metal < 0.5;
    let standing = select(0.0, smoothstep(0.52, 0.92, wet), asphalt);
    let coverage = select(1.0, mix(mix(0.55, 0.10, smoothstep(0.20, 0.44, rough)), 1.0, standing), asphalt);
    c += sunE * ggxSpec(n, V, L, max(rough, 0.04)) * ndl * sunVis * F * coverage;
    if (rough < 0.35 || wet > 0.25) {
      let refl = decodeLight(textureLoad(reflTex, p, 0).rgb);
      // The clear water film reduces diffuse return from the mineral substrate.
      // Use the full grazing term on standing water, not the roughened dry lobe.
      let film = 0.021 + 0.979 * pow(clamp(1.0 - ndv, 0.0, 1.0), 5.0);
      c = c * (1.0 - 0.30 * standing) + refl * mix(F, vec3<f32>(film), standing)
        * frame.fogParams.w * mix(1.0, aoTerm, rough) * coverage;
    } else if (metal > 0.5) {
      // Broad metallic lobes integrate the diffuse hemisphere. Sparse mirror
      // samples add noise without recovering detail at this roughness.
      c += F * (gi * 0.65 + openShade * 0.35) * aoTerm;
    } else {
      c += gi * F * 0.5 * aoTerm;
    }
    if (flags >= 48.0) {
      // A restrained, half-neutral sky fill keeps aged metal from turning orange.
      let fill = mix(vec3<f32>(luminance(frame.skyHorizon.rgb)), frame.skyHorizon.rgb, 0.45);
      let rim = 0.04 + 0.22 * max(n.y, 0.0) + 0.16 * pow(1.0 - ndv, 3.0);
      c += albedo * fill * rim * aoTerm;
      let specularSky = smoothstep(0.20, 0.92, reflect(-V, n).y);
      c += fill * metal * specularSky * (0.02 + 0.10 * luminance(albedo));
    }
    if (mat == 22u || mat == 23u || mat == 32u) {
      let glint = smoothstep(-0.08, 0.48, reflect(-V, n).y);
      c += (0.18 + 0.23 * glint) * albedo * frame.skyHorizon.rgb * aoTerm;
    }
    if (mat == 27u || mat == 28u) {
      c += canopyLight(albedo, albedo * kd * sunE * ndl * sunVis, wp, n, rd, L, sunE, dist);
    }
    // Car paint and glass carry a clear top surface: the sky along the mirror ray, the bright
    // horizon drawn across the compound curves and a tight sun glint.
    if (mat == 24u || mat == 25u || mat == 39u || mat == 56u || mat == 59u) {
      if (mat == 24u || mat == 56u || mat == 59u) {
        // Champagne metal turns warmer and deeper toward its silhouette.
        c *= mix(vec3<f32>(1.0), vec3<f32>(1.03, 0.93, 0.80), (1.0 - ndv) * (1.0 - ndv));
        let sky = smoothstep(-0.24, 0.78, reflect(-V, n).y);
        c += albedo * (0.105 + 0.23 * sky) * frame.skyHorizon.rgb * aoTerm;
      } else if (mat == 25u) {
        c *= vec3<f32>(0.67, 0.74, 0.78);
      }
      let mirror = reflect(-V, n);
      let grazing = pow(1.0 - ndv, 3.0);
      let dome = mix(frame.skyHorizon.rgb, frame.skyZenith.rgb, smoothstep(0.1, 0.75, mirror.y));
      c += dome * (0.045 + 0.17 * grazing) * (0.14 + 0.86 * smoothstep(-0.05, 0.35, mirror.y));
      let offset = (mirror.y - 0.16) / 0.07;
      c += frame.skyHorizon.rgb * exp(-offset * offset) * (0.03 + 0.16 * grazing);
      c += sunE * ggxSpec(n, V, L, 0.14) * ndl * sunVis * 0.045;
    }
    let pe = palette[(mat & 63u) * 3u + 1u].rgb;
    c += pe * emisScale * 2.2;
    // Fireball light on surfaces: active fireballs act as unshadowed blackbody point lights with a
    // soft wrap, so facades, debris and the street pick up the warm blast glow (visdev_2).
    let exCount = i32(frame.blastInfo.w);
    for (var e = 0; e < exCount; e++) {
      let ea = frame.blasts[e * 3];
      let eb = frame.blasts[e * 3 + 1];
      if (eb.z <= 0.0) { continue; }
      let heat = select(eb.z, pow(max(1.0 - eb.x, 0.0), 1.6) * eb.z, eb.w > 0.0);
      if (heat < 0.001) { continue; }
      let toL = ea.xyz - wp;
      let d2 = dot(toL, toL);
      if (d2 > ea.w * ea.w * (6.25 / 0.3025)) { continue; }
      let Ld = toL * inverseSqrt(max(d2, 1e-4));
      let R = ea.w;
      let wrap = max(dot(n, Ld) * 0.8 + 0.2, 0.0);
      let fireCol = blackbody(max(frame.blasts[e * 3 + 2].w, 950.0 + 1880.0 * min(heat, 1.0)));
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
      // Buildings across the water lie beyond the froxel volume.
      c = distantHaze(c, wp, rd, dist);
      airWeight = 0.0;
    } else if (mat == 34u) {
      let open = smoothstep(85.0, 190.0, dist);
      // The reflection already carries surface haze, so the bay does not pool it again.
      c = mix(c, distantHaze(bayWater(cam, wp, rd, dist), vec3<f32>(wp.x, 18.0, wp.z), rd, dist), open);
      airWeight = 1.0 - open;
    }
    color = c * contactVisibility(p, wp, n, dist, flags, mat, ign);
  }
  // A portal aperture in front of the visible surface replaces it with the view through it.
  var throughPortal = false;
  if (PORTALS_ENABLED) {
    let crossing = portalCrossing(cam, rd, select(dist, 4000.0, depth <= 0.0));
    if (crossing.index >= 0) {
      let view = portalView(cam, rd, crossing);
      color = view.rgb;
      dist = view.a;
      airWeight = select(1.0, 0.12, view.a >= 2000.0);
      throughPortal = true;
    }
  }

  let slices = f32(textureDimensions(aerial).z);
  let slice = clamp(log2(1.0 + 0.5 * dist) / 7.0, 0.0, 1.0);
  let air = textureSampleLevel(aerial, skySampler, vec3<f32>(fc.xy * frame.resolution.zw, (slice * (slices - 1.0) + 0.5) / slices), 0.0);
  color = mix(color, color * air.a + air.rgb, airWeight);

  // ---- blackbody fireballs, soot and dust ----
  let ex = explosions(cam, rd, select(dist, 4000.0, depth <= 0.0), ign);
  color = color * ex.a + ex.rgb;
  // The view through a portal moves unlike the wall behind it, so it barely keeps history.
  let brightness = luminance(color);
  let emissiveShare = clamp(luminance(ex.rgb) / max(0.001, brightness), 0.0, 1.0);
  let reactive = max(smoothstep(1.7, 6.0, brightness) * 0.75, 0.6 * (1.0 - ex.a) * emissiveShare);
  return vec4<f32>(color, select(reactive, 0.85, throughPortal));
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
  c = displayMap((c + bloom * (0.045 + 0.10 * frame.blastInfo.x)) * (1.0 - frame.grade.w * smoothstep(0.45, 1.25, vd)));
  let dither = (fract(52.9829189 * fract(dot(fc.xy, vec2<f32>(0.06711056, 0.00583715)))) - 0.5) / 255.0;
  return vec4<f32>(c + dither, 1.0);
}
`;
}
