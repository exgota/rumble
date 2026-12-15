/**
 * Street tree shading shared by both shader suites: exfoliating London plane bark, venation on the
 * solid leaf clusters and canopy voxels, and sunlight filtering through the crown. Leaves stay
 * volumetric. The scans only modulate tone, roughness and the shading normal.
 */
import { f } from './shader_constants';
import { SURFACE_LAYER } from './surface_maps';

const BARK = SURFACE_LAYER.bark;
const LEAF = SURFACE_LAYER.leaf;
/** Width of the second bark sample, which places the pale plates where old bark has flaked off. */
const PLATE_M = BARK.metres * 2.8;
/** Linear tone of freshly exposed bark relative to the palette's old bark. */
const UNDERBARK = '2.2, 2.55, 2.1';

/** Declares `barkSurface` and `leafSurface`. Requires `materialSample`, `hash3i`, `hashf` and `pcg`. */
export const TREE_SURFACE_WGSL = /* wgsl */ `
struct TreeSurface { tint: vec3<f32>, roughness: f32, relief: vec2<f32> }
// \`coord\` is a face plane in metres with its second axis pointing down the trunk.
fn barkSurface(coord: vec2<f32>, pixel: f32) -> TreeSurface {
  let grain = materialSample(coord, ${f(BARK.metres)}, ${BARK.index}, pixel);
  let plate = materialSample(coord + 1.7, ${f(PLATE_M)}, ${BARK.index}, max(pixel, ${f(PLATE_M / 64)}));
  let flaked = smoothstep(0.55, 0.64, plate.r);
  var surface: TreeSurface;
  surface.tint = max(0.25, 1.0 + 0.8 * (2.0 * grain.r - 1.0)) * mix(vec3<f32>(1.0), vec3<f32>(${UNDERBARK}), 0.75 * flaked);
  surface.roughness = mix(grain.a, 0.62, 0.5 * flaked);
  surface.relief = (grain.gb - 0.502) * mix(2.0, 0.9, flaked);
  return surface;
}
// One blade per unit of \`uv\`, \`metres\` wide, v pointing down the face. \`seed\` turns, tilts and tones it.
fn leafSurface(uv: vec2<f32>, seed: u32, metres: f32, pixel: f32) -> TreeSurface {
  let turn = seed & 3u;
  var st = uv - 0.5;
  if ((turn & 1u) != 0u) { st = vec2<f32>(-st.y, st.x); }
  if (turn >= 2u) { st = -st; }
  let blade = materialSample((st + 0.5) * ${f(LEAF.metres)}, ${f(LEAF.metres)}, ${LEAF.index}, pixel * ${f(LEAF.metres)} / metres);
  var slope = (blade.gb - 0.502) * 1.5;
  if (turn >= 2u) { slope = -slope; }
  if ((turn & 1u) != 0u) { slope = vec2<f32>(-slope.y, slope.x); }
  // Per blade variation settles to its mean before it can shimmer.
  let resolved = clamp(2.0 - 2.0 * pixel / metres, 0.0, 1.0);
  let tone = pcg(seed);
  let light = mix(1.0, 0.58 + 0.94 * hashf(tone), resolved);
  let age = mix(0.45, hashf(pcg(tone)), resolved);
  let tilt = vec2<f32>(hashf(pcg(tone ^ 0x5bd1e995u)), hashf(pcg(tone ^ 0x27d4eb2fu))) - 0.5;
  var surface: TreeSurface;
  surface.tint = mix(vec3<f32>(0.86, 0.95, 1.08), vec3<f32>(1.24, 1.1, 0.7), age) * light * max(0.4, 1.0 + 0.9 * (2.0 * blade.r - 1.0));
  surface.roughness = clamp(blade.a + 0.1 * (hashf(tone) - 0.3), 0.45, 0.72);
  // Each blade is cupped and set at its own angle, so a crown catches the sun unevenly.
  surface.relief = slope + (tilt * 0.7 + (uv - 0.5) * vec2<f32>(0.55, -0.55)) * resolved;
  return surface;
}
`;

export const TREE_SURFACE_GLSL = /* glsl */ `
struct TreeSurface { vec3 tint; float roughness; vec2 relief; };
TreeSurface barkSurface(vec2 coord, float pixel) {
  vec4 grain = materialSample(coord, ${f(BARK.metres)}, ${f(BARK.index)}, pixel);
  vec4 plate = materialSample(coord + 1.7, ${f(PLATE_M)}, ${f(BARK.index)}, max(pixel, ${f(PLATE_M / 64)}));
  float flaked = smoothstep(0.55, 0.64, plate.r);
  TreeSurface surface;
  surface.tint = max(0.25, 1.0 + 0.8 * (2.0 * grain.r - 1.0)) * mix(vec3(1.0), vec3(${UNDERBARK}), 0.75 * flaked);
  surface.roughness = mix(grain.a, 0.62, 0.5 * flaked);
  surface.relief = (grain.gb - 0.502) * mix(2.0, 0.9, flaked);
  return surface;
}
TreeSurface leafSurface(vec2 uv, uint seed, float metres, float pixel) {
  uint turn = seed & 3u;
  vec2 st = uv - 0.5;
  if ((turn & 1u) != 0u) st = vec2(-st.y, st.x);
  if (turn >= 2u) st = -st;
  vec4 blade = materialSample((st + 0.5) * ${f(LEAF.metres)}, ${f(LEAF.metres)}, ${f(LEAF.index)}, pixel * ${f(LEAF.metres)} / metres);
  vec2 slope = (blade.gb - 0.502) * 1.5;
  if (turn >= 2u) slope = -slope;
  if ((turn & 1u) != 0u) slope = vec2(-slope.y, slope.x);
  float resolved = clamp(2.0 - 2.0 * pixel / metres, 0.0, 1.0);
  uint tone = pcg(seed);
  float light = mix(1.0, 0.58 + 0.94 * hashf(tone), resolved);
  float age = mix(0.45, hashf(pcg(tone)), resolved);
  vec2 tilt = vec2(hashf(pcg(tone ^ 0x5bd1e995u)), hashf(pcg(tone ^ 0x27d4eb2fu))) - 0.5;
  TreeSurface surface;
  surface.tint = mix(vec3(0.86, 0.95, 1.08), vec3(1.24, 1.1, 0.7), age) * light * max(0.4, 1.0 + 0.9 * (2.0 * blade.r - 1.0));
  surface.roughness = clamp(blade.a + 0.1 * (hashf(tone) - 0.3), 0.45, 0.72);
  surface.relief = slope + (tilt * 0.7 + (uv - 0.5) * vec2(0.55, -0.55)) * resolved;
  return surface;
}
`;

/**
 * Declares `canopyLight`, the correction to a lit leaf pixel. Requires `valueNoise3`. Sun flecks are
 * cast along the sun direction, so they stay put under a moving camera. `sunlit` is the albedo under
 * the diffuse sun term already applied, and the second part is light passing through the blade.
 */
export const CANOPY_LIGHT_WGSL = /* wgsl */ `
fn canopyLight(albedo: vec3<f32>, sunlit: vec3<f32>, p: vec3<f32>, n: vec3<f32>, rd: vec3<f32>, sun: vec3<f32>, sunE: vec3<f32>, dist: f32) -> vec3<f32> {
  let q = p - sun * dot(p, sun);
  let broad = mix(valueNoise3(q * 3.1), 0.5, smoothstep(40.0, 70.0, dist));
  let fine = mix(valueNoise3(q * 8.3 + 19.0), 0.5, smoothstep(16.0, 30.0, dist));
  let fleck = smoothstep(0.42, 0.69, broad * 0.55 + fine * 0.45);
  let backlit = pow(max(dot(rd, sun), 0.0), 4.0);
  let through = albedo * vec3<f32>(1.45, 1.14, 0.45) * sunE * (0.025 + 0.23 * backlit) * (0.11 + 1.64 * fleck) * (0.77 + 0.23 * n.y);
  return sunlit * (mix(0.33, 1.7, fleck) - 1.0) + through + albedo * sunE * 0.31 * max(n.y, 0.0) * fleck;
}
`;

export const CANOPY_LIGHT_GLSL = /* glsl */ `
vec3 canopyLight(vec3 albedo, vec3 sunlit, vec3 p, vec3 n, vec3 rd, vec3 sun, vec3 sunE, float dist) {
  vec3 q = p - sun * dot(p, sun);
  float broad = mix(valueNoise3(q * 3.1), 0.5, smoothstep(40.0, 70.0, dist));
  float fine = mix(valueNoise3(q * 8.3 + 19.0), 0.5, smoothstep(16.0, 30.0, dist));
  float fleck = smoothstep(0.42, 0.69, broad * 0.55 + fine * 0.45);
  float backlit = pow(max(dot(rd, sun), 0.0), 4.0);
  vec3 through = albedo * vec3(1.45, 1.14, 0.45) * sunE * (0.025 + 0.23 * backlit) * (0.11 + 1.64 * fleck) * (0.77 + 0.23 * n.y);
  return sunlit * (mix(0.33, 1.7, fleck) - 1.0) + through + albedo * sunE * 0.31 * max(n.y, 0.0) * fleck;
}
`;
