import { FRAME_STRUCT, FULLSCREEN_VS, HISTORY_CODEC } from './wgsl';
import { GLSL_COMMON, GLSL_FRAME, glslHeader, type GlslOptions } from './glsl_common';

// The history grid never jitters. Its alpha stores view depth (logarithmic on WebGPU).
// All input taps are internal pixels. All history taps are output pixels.
export function temporalShader(): string {
  return /* wgsl */ `
${FRAME_STRUCT}
${FULLSCREEN_VS}
${HISTORY_CODEC}
@group(2) @binding(0) var current: texture_2d<f32>;
@group(2) @binding(1) var history: texture_2d<f32>;
@group(2) @binding(2) var depth: texture_depth_2d;
@group(2) @binding(3) var motion: texture_2d<f32>;
@group(2) @binding(4) var linearSampler: sampler;

fn toYCoCg(rgb: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(rgb.r + rgb.b + 2.0 * rgb.g, 2.0 * (rgb.r - rgb.b), 2.0 * rgb.g - rgb.r - rgb.b) * 0.25;
}
fn fromYCoCg(c: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z);
}

// Catmull-Rom history reconstruction. Each central pair of weights is positive
// and uses one bilinear sample. Drop the small diagonal terms and renormalize.
fn sampleHistory(uv: vec2<f32>) -> vec3<f32> {
  let position = uv * frame.outputSize.xy;
  let base = floor(position - 0.5) + 0.5;
  let f = position - base;
  let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  let w3 = f * f * (0.5 * f - 0.5);
  let center = base + w2 / (w1 + w2);
  let middle = w1 + w2;
  let scale = frame.outputSize.zw;
  let weights = vec4<f32>(w0.x * middle.y, w3.x * middle.y, w0.y * middle.x, w3.y * middle.x);
  let centerWeight = middle.x * middle.y;
  var c = textureSampleLevel(history, linearSampler, center * scale, 0.0).rgb * centerWeight;
  c += textureSampleLevel(history, linearSampler, vec2<f32>(base.x - 1.0, center.y) * scale, 0.0).rgb * weights.x;
  c += textureSampleLevel(history, linearSampler, vec2<f32>(base.x + 2.0, center.y) * scale, 0.0).rgb * weights.y;
  c += textureSampleLevel(history, linearSampler, vec2<f32>(center.x, base.y - 1.0) * scale, 0.0).rgb * weights.z;
  c += textureSampleLevel(history, linearSampler, vec2<f32>(center.x, base.y + 2.0) * scale, 0.0).rgb * weights.w;
  return c / (centerWeight + dot(weights, vec4<f32>(1.0)));
}

@fragment
fn resolve(@builtin(position) fc: vec4<f32>) -> @location(0) vec4<f32> {
  let uv = fc.xy * frame.outputSize.zw;
  let pos = (uv + frame.jitter.xy) * frame.resolution.xy;
  let upper = vec2<i32>(frame.resolution.xy) - 1;
  let p = clamp(vec2<i32>(floor(pos)), vec2<i32>(0), upper);
  let offset = pos - (vec2<f32>(p) + 0.5);
  let ndcDepth = textureLoad(depth, p, 0);
  let distance = min(60000.0, 0.05 / max(ndcDepth, 1e-8));
  let velocity = textureLoad(motion, p, 0);
  var previousUv = uv + velocity.xy;
  var expected = velocity.z;
  if (velocity.w < 0.5) {
    let sampleUv = (vec2<f32>(p) + 0.5) * frame.resolution.zw;
    let clip = vec4<f32>(sampleUv * vec2<f32>(2.0, -2.0) + vec2<f32>(-1.0, 1.0), ndcDepth, 1.0);
    let world = frame.invViewProj * clip;
    let previous = frame.prevViewProj * world;
    previousUv = previous.xy / max(1e-5, previous.w) * vec2<f32>(0.5, -0.5) + 0.5 - frame.jitter.zw;
    previousUv += offset * frame.resolution.zw;
    expected = min(60000.0, previous.w / max(1e-8, world.w));
  }

  let upscale = clamp(frame.outputSize.x * frame.resolution.z - 1.0, 0.0, 1.0);
  var firstMoment = vec3<f32>(0.0);
  var secondMoment = vec3<f32>(0.0);
  var filtered = vec3<f32>(0.0);
  var total = 0.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let tap = vec2<i32>(x, y);
      let value = textureLoad(current, clamp(p + tap, vec2<i32>(0), upper), 0).rgb;
      let c = toYCoCg(value);
      firstMoment += c;
      secondMoment += c * c;
      let delta = vec2<f32>(tap) - offset;
      let weight = max(0.0, 1.0 - dot(delta, delta) * (1.16 + 0.68 * upscale));
      filtered += value * weight * weight;
      total += weight * weight;
    }
  }
  filtered /= total;
  // Stochastic rounding avoids locking an 8-bit history to the same code value.
  let dither = (fract(52.9829189 * fract(dot(fc.xy, vec2<f32>(0.06711, 0.005837))) + frame.frameInfo.x * 0.618034) - 0.5) / 255.0;
  let valid = frame.ambient.w > 1.0 && expected > 0.0 &&
    all(previousUv >= vec2<f32>(0.0)) && all(previousUv < vec2<f32>(1.0));
  if (!valid) { return vec4<f32>(encodeLight(filtered) + dither, encodeDepth(distance)); }
  let previousPixel = vec2<i32>(previousUv * frame.outputSize.xy);
  let stored = textureLoad(history, previousPixel, 0);
  let speed = length((previousUv - uv) * frame.outputSize.xy);
  let mismatch = abs(decodeDepth(stored.a) - expected) > max(0.045, expected * 0.052);
  // Jitter alternates foreground/background coverage on subpixel wires. A
  // stationary edge is not a disocclusion. Retain both samples in this case.
  if (mismatch && speed > 0.35) { return vec4<f32>(encodeLight(filtered) + dither, encodeDepth(distance)); }
  var past = stored.rgb;
  if (speed > 0.02) { past = sampleHistory(previousUv); }
  let mean = firstMoment / 9.0;
  let deviation = sqrt(max(vec3<f32>(0.0), secondMoment / 9.0 - mean * mean));
  let radius = deviation * mix(2.1, 1.15, smoothstep(0.1, 4.0, speed)) + 0.006;
  let clipped = fromYCoCg(clamp(toYCoCg(decodeLight(past)), mean - radius, mean + radius));
  let reactive = textureLoad(current, p, 0).a;
  let confidence = exp2(-dot(offset, offset) * (5.0 + 10.0 * upscale));
  let currentWeight = mix(0.036 - 0.022 * upscale + 0.123 * confidence, 0.36, smoothstep(0.2, 20.0, speed));
  return vec4<f32>(encodeLight(mix(clipped, filtered, mix(currentWeight, 0.90, reactive))) + dither, encodeDepth(distance));
}
`;
}

// Mobile version uses a bilinear (four-sample) history and a five-tap
// neighborhood. GL framebuffer UV increases upward, unlike WebGPU.
export function temporalGlShader(options: GlslOptions): string {
  return /* glsl */ `${glslHeader(options)}${GLSL_FRAME}${GLSL_COMMON}
uniform highp sampler2D uSource;
uniform highp sampler2D uHistory;
uniform highp sampler2D uDepth;
uniform highp sampler2D uMotion;
out vec4 oHistory;

vec3 toYCoCg(vec3 rgb) {
  return vec3(rgb.r + rgb.b + 2.0 * rgb.g, 2.0 * (rgb.r - rgb.b), 2.0 * rgb.g - rgb.r - rgb.b) * 0.25;
}
vec3 fromYCoCg(vec3 c) { return vec3(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z); }

void main() {
  vec2 uv = gl_FragCoord.xy * frame.outputSize.zw;
  vec2 orientation = vec2(1.0, -1.0);
  vec2 sourceUv = uv + frame.jitter.xy * orientation;
  vec2 pos = sourceUv * frame.resolution.xy;
  ivec2 upper = ivec2(frame.resolution.xy) - 1;
  ivec2 p = clamp(ivec2(floor(pos)), ivec2(0), upper);
  vec2 offset = pos - (vec2(p) + 0.5);
  float depth = texelFetch(uDepth, p, 0).r;
  float z = depth <= 0.0 ? 0.0 : depthToNdc(depth);
  float distanceM = min(60000.0, 0.05 / max(z, 1e-8));
  vec4 velocity = texelFetch(uMotion, p, 0);
  vec2 previousUv = uv + velocity.xy;
  float expected = velocity.z;
  if (velocity.w < 0.5) {
    vec2 sampleUv = (vec2(p) + 0.5) * frame.resolution.zw;
    vec4 world = frame.invViewProj * vec4(sampleUv * 2.0 - 1.0, z, 1.0);
    vec4 previous = frame.prevViewProj * world;
    previousUv = previous.xy / max(1e-5, previous.w) * 0.5 + 0.5 - frame.jitter.zw * orientation + offset * frame.resolution.zw;
    expected = min(60000.0, previous.w / max(1e-8, world.w));
  }
  vec4 source = texelFetch(uSource, p, 0);
  vec3 filtered = mix(source.rgb, textureLod(uSource, sourceUv, 0.0).rgb, 0.40);
  float speed = length((previousUv - uv) * frame.outputSize.xy);
  if (frame.ambient.w <= 1.0 || expected <= 0.0 || any(lessThan(previousUv, vec2(0.0))) || any(greaterThanEqual(previousUv, vec2(1.0)))) {
    oHistory = vec4(filtered, distanceM);
    return;
  }
  vec4 old = textureLod(uHistory, previousUv, 0.0);
  if (abs(old.a - expected) > max(0.04, expected * 0.04) && speed > 0.35) {
    oHistory = vec4(filtered, distanceM);
    return;
  }
  const ivec2 taps[5] = ivec2[5](ivec2(0), ivec2(1, 0), ivec2(-1, 0), ivec2(0, 1), ivec2(0, -1));
  vec3 mean = vec3(0.0), square = vec3(0.0);
  for (int i = 0; i < 5; i++) {
    vec3 c = toYCoCg(texelFetch(uSource, clamp(p + taps[i], ivec2(0), upper), 0).rgb);
    mean += c;
    square += c * c;
  }
  mean *= 0.2;
  vec3 extent = sqrt(max(vec3(0.0), square * 0.2 - mean * mean)) * mix(2.2, 1.1, smoothstep(0.1, 4.0, speed)) + 0.006;
  vec3 clipped = fromYCoCg(clamp(toYCoCg(old.rgb), mean - extent, mean + extent));
  float weight = mix(0.10, 0.42, smoothstep(0.2, 20.0, speed));
  oHistory = vec4(max(vec3(0.0), mix(clipped, filtered, mix(weight, 0.9, source.a))), distanceM);
}
`;
}
