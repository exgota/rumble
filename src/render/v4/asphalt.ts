import { GLSL_COMMON, GLSL_FRAME, glslHeader, type GlslOptions } from './glsl_common';
import { COMMON_FN, FRAME_STRUCT } from './wgsl';

// One texel per 25 cm. It covers every street and alley in the world.
// R = resurfacing variation, G = standing water, BA = subgrade undulation.
export const STREET_TEXELS = 768;

export const asphaltShader = /* wgsl */ `
${FRAME_STRUCT}
${COMMON_FN}
@group(0) @binding(4) var street: texture_storage_2d<rgba8unorm, write>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let uv = (vec2<f32>(id.xy) + 0.5) / f32(${STREET_TEXELS});
  let p = ORIGIN.xz + uv * GRID.xz * VOXEL;
  let repair = fbm3(vec3<f32>(p.x * 0.45, 3.1, p.y * 0.45));
  let rut = valueNoise3(vec3<f32>(p.x * 1.4, 2.9, p.y * 0.17));
  let basin = fbm3(vec3<f32>(p.x * 0.42, 0.0, p.y * 0.22)) + (rut - 0.5) * 0.22;
  let aggregate = valueNoise3(vec3<f32>(p * vec2<f32>(2.6, 1.8), 3.8));
  let cracks = valueNoise3(vec3<f32>(p * 1.1, 0.2));
  textureStore(street, id.xy, vec4<f32>(repair, basin, aggregate, cracks));
}
`;

export function asphaltGlShader(options: GlslOptions): string {
  return /* glsl */ `${glslHeader(options)}${GLSL_FRAME}${GLSL_COMMON}
out vec4 terms;
void main() {
  vec2 p = ORIGIN.xz + gl_FragCoord.xy / ${STREET_TEXELS}.0 * GRID.xz * VOXEL;
  float repair = fbm3(vec3(p.x * 0.45, 3.1, p.y * 0.45));
  float rut = valueNoise3(vec3(p.x * 1.4, 2.9, p.y * 0.17));
  float basin = fbm3(vec3(p.x * 0.42, 0.0, p.y * 0.22)) + (rut - 0.5) * 0.22;
  float aggregate = valueNoise3(vec3(p * vec2(2.6, 1.8), 3.8));
  float cracks = valueNoise3(vec3(p * 1.1, 0.2));
  terms = vec4(repair, basin, aggregate, cracks);
}
`;
}
