import { FRAME_STRUCT, COMMON_FN, TRACE_FN } from './wgsl';

// A 2x2 phase cycle visits all rail-head samples. The 8x8 tile mask contains
// one bit per half-resolution trace. Invalid samples have zero hit distance.
const surface = /* wgsl */ `
fn wantsReflection(material: vec4<f32>) -> bool {
  return material.g < 0.35 || material.a > 0.25;
}
fn sampleOffset() -> vec2<i32> {
  let phase = i32(frame.frameInfo.x);
  return vec2<i32>(phase & 1, (phase >> 1) & 1);
}
fn distribution(noH: f32, rough: f32) -> f32 {
  let a2 = rough * rough * rough * rough;
  let f = noH * noH * (a2 - 1.0) + 1.0;
  return a2 / (PI * f * f);
}
`;

export function classifyReflections(): string {
  return /* wgsl */ `
${FRAME_STRUCT}
${surface}
@group(2) @binding(0) var surfaceTex: texture_2d<f32>;
@group(2) @binding(1) var tiles: texture_storage_2d<r32uint, write>;
var<workgroup> coverage: atomic<u32>;
@compute @workgroup_size(4, 4)
fn main(@builtin(global_invocation_id) id: vec3<u32>, @builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) tile: vec3<u32>) {
  let p = vec2<i32>(id.xy) * 2 + sampleOffset();
  if (all(p < vec2<i32>(frame.resolution.xy)) && wantsReflection(textureLoad(surfaceTex, p, 0))) {
    atomicOr(&coverage, 1u << lane);
  }
  workgroupBarrier();
  if (lane == 0u) { textureStore(tiles, tile.xy, vec4<u32>(atomicLoad(&coverage))); }
}
`;
}

export function traceReflections(): string {
  return /* wgsl */ `
${FRAME_STRUCT}
${COMMON_FN}
${TRACE_FN}
${surface}
@group(2) @binding(0) var depthTex: texture_depth_2d;
@group(2) @binding(1) var normalTex: texture_2d<f32>;
@group(2) @binding(2) var materialTex: texture_2d<f32>;
@group(2) @binding(3) var tiles: texture_2d<u32>;
@group(2) @binding(4) var radiance: texture_storage_2d<rgba16float, write>;
@group(2) @binding(5) var directionPdf: texture_storage_2d<rgba16float, write>;

fn microfacet(n: vec3<f32>, rough: f32, u: vec2<f32>) -> vec3<f32> {
  let a = rough * rough;
  let phi = 2.0 * PI * u.x;
  let cosT = sqrt((1.0 - u.y) / (1.0 + (a * a - 1.0) * u.y));
  let sinT = sqrt(max(0.0, 1.0 - cosT * cosT));
  let axis = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), abs(n.x) > 0.5);
  let tangent = normalize(cross(n, axis));
  return normalize(tangent * (sinT * cos(phi)) + cross(n, tangent) * (sinT * sin(phi)) + n * cosT);
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let q = vec2<i32>(id.xy);
  if (any(q >= vec2<i32>(frame.resolution.xy) / 2)) { return; }
  let mask = textureLoad(tiles, q / 4, 0).r;
  let bit = u32((q.x & 3) + (q.y & 3) * 4);
  if ((mask & (1u << bit)) == 0u) {
    textureStore(radiance, q, vec4<f32>(0.0));
    return;
  }
  let p = q * 2 + sampleOffset();
  let z = textureLoad(depthTex, p, 0);
  let nw = textureLoad(normalTex, p, 0);
  let n = normalize(nw.xyz);
  let rough = max(0.055, textureLoad(materialTex, p, 0).g);
  let wp = reconstructWorld(vec2<f32>(p) + 0.5, z);
  let view = normalize(frame.camPos.xyz - wp);
  let origin = wp + n * select(0.14, 0.035, nw.w >= 16.0);
  let sequence = f32(u32(frame.frameInfo.x) & 255u);
  let seed = pcg(id.x * 1973u + id.y * 9277u);
  let random = fract(vec2<f32>(hashf(seed), hashf(pcg(seed))) + sequence * vec2<f32>(0.75487767, 0.56984029));
  // Truncate the GGX tail. Store the inverse sampling density for the local BRDF resolve.
  let halfVector = microfacet(n, rough, random * vec2<f32>(1.0, 0.74));
  var outgoing = reflect(-view, halfVector);
  if (dot(outgoing, n) < 0.0) { outgoing = reflect(outgoing, n); }
  let noH = max(0.001, dot(n, halfVector));
  let inversePdf = 4.0 * max(0.001, dot(view, halfVector)) * 0.74 / (distribution(noH, rough) * noH);
  let limit = select(150.0, 64.0, rough > 0.25);
  let h = traceScene(origin, outgoing, limit, 224, RAY_SECONDARY);
  var light: vec3<f32>;
  if (h.hit) {
    light = hitRadiance(h, origin, outgoing);
    // Long reflected paths see the same luminous marine air as direct views.
    let air = 1.0 - exp(-h.t * frame.fogColor.w * 0.86);
    light = mix(light, frame.fogColor.rgb, air);
  }
  else { light = skyRadiance(outgoing, true); }
  textureStore(radiance, q, vec4<f32>(min(light, vec3<f32>(6.0)), max(0.001, h.t)));
  textureStore(directionPdf, q, vec4<f32>(outgoing, min(inversePdf, 60000.0)));
}
`;
}

export function resolveReflections(): string {
  return /* wgsl */ `
${FRAME_STRUCT}
${COMMON_FN}
${surface}
@group(2) @binding(0) var depthTex: texture_depth_2d;
@group(2) @binding(1) var normalTex: texture_2d<f32>;
@group(2) @binding(2) var materialTex: texture_2d<f32>;
@group(2) @binding(3) var radiance: texture_2d<f32>;
@group(2) @binding(4) var directionPdf: texture_2d<f32>;
@group(2) @binding(5) var history: texture_2d<f32>;
@group(2) @binding(6) var resolved: texture_storage_2d<rgba8unorm, write>;
@group(2) @binding(7) var motion: texture_2d<f32>;

fn pointAt(pixel: vec2<i32>, z: f32) -> vec3<f32> {
  let uv = (vec2<f32>(pixel) + 0.5) * frame.resolution.zw;
  let world = frame.invViewProj * vec4<f32>(uv * vec2<f32>(2.0, -2.0) + vec2<f32>(-1.0, 1.0), z, 1.0);
  return world.xyz / world.w;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let p = vec2<i32>(id.xy);
  let resolution = vec2<i32>(frame.resolution.xy);
  if (any(p >= resolution)) { return; }
  let mt = textureLoad(materialTex, p, 0);
  if (!wantsReflection(mt)) { textureStore(resolved, p, vec4<f32>(0.0)); return; }
  let rough = max(mt.g, 0.055);
  let n = normalize(textureLoad(normalTex, p, 0).xyz);
  let wp = pointAt(p, textureLoad(depthTex, p, 0));
  let view = normalize(frame.camPos.xyz - wp);
  let noV = max(dot(view, n), 0.001);
  let k = 0.5 * rough * rough;
  let phase = sampleOffset();
  let delta = p - p / 2 * 2 - phase;
  let stride = select(delta, phase * 2 - 1, delta == vec2<i32>(0));
  var light = vec3<f32>(0.0);
  var square = vec3<f32>(0.0);
  var distanceM = 0.0;
  var weights = 0.0;
  for (var i = 0; i < 4; i++) {
    let tile = p / 2 + stride * vec2<i32>(i & 1, i >> 1);
    if (any(tile < vec2<i32>(0)) || any(tile >= resolution / 2)) { continue; }
    let sample = textureLoad(radiance, tile, 0);
    if (sample.a <= 0.0) { continue; }
    let source = tile * 2 + phase;
    let sourceNormal = textureLoad(normalTex, source, 0).xyz;
    if (dot(n, sourceNormal) < 0.88) { continue; }
    let sourceWorld = pointAt(source, textureLoad(depthTex, source, 0));
    let planeDistance = abs(dot(sourceWorld - wp, n));
    if (planeDistance > 0.15) { continue; }
    let ray = textureLoad(directionPdf, tile, 0);
    let offset = sourceWorld + ray.xyz * sample.a - wp;
    let outgoing = normalize(offset);
    let noL = max(dot(n, outgoing), 0.0);
    let noH = clamp(dot(n, normalize(view + outgoing)), 0.0, 1.0);
    let visibility = noL / max(1e-5, noL * (1.0 - k) + k);
    // Common view and Fresnel terms cancel in the normalized estimator.
    let weight = min(4.0, distribution(noH, rough) * visibility * ray.w / (4.0 * noV));
    light += sample.rgb * weight;
    square += sample.rgb * sample.rgb * weight;
    distanceM += length(offset) * weight;
    weights += weight;
  }
  if (weights > 1e-5) {
    light /= weights;
    square /= weights;
    distanceM /= weights;
  } else {
    light = skyRadiance(reflect(-view, n), false) * 0.45;
    square = light * light;
    distanceM = 1.0;
  }
  // Reproject the virtual image, not the wet surface. A moving mesh also
  // contributes its object-space motion, e.g. a car passing the camera.
  let virtualPoint = wp - view * distanceM;
  let previous = frame.prevViewProj * vec4<f32>(virtualPoint, 1.0);
  let velocity = textureLoad(motion, p, 0);
  var uv = previous.xy / max(1e-5, previous.w) * vec2<f32>(0.5, -0.5) + 0.5;
  if (velocity.w > 0.5) {
    uv = (vec2<f32>(p) + 0.5) * frame.resolution.zw + velocity.xy - frame.jitter.xy + frame.jitter.zw;
  }
  if (frame.ambient.w > 1.0 && previous.w > 0.0 && all(uv >= vec2<f32>(0.0)) && all(uv < vec2<f32>(1.0))) {
    let prior = textureLoad(history, vec2<i32>(uv * frame.resolution.xy), 0);
    let expected = length(virtualPoint - frame.prevCamPos.xyz);
    if (prior.a > 0.0 && abs(decodeDepth(prior.a) - expected) < 0.52 * expected + 0.32) {
      let extent = 1.85 * sqrt(max(vec3<f32>(0.0), square - light * light)) + 0.18;
      light = mix(light, clamp(decodeLight(prior.rgb), light - extent, light + extent), 0.87);
    }
  }
  textureStore(resolved, p, vec4<f32>(encodeLight(light), encodeDepth(length(virtualPoint - frame.camPos.xyz))));
}
`;
}
