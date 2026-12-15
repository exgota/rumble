import { FRAME_STRUCT } from './wgsl';

export const debrisCulling = /* wgsl */ `
${FRAME_STRUCT.split('@group(1)')[0]}
struct Particle {
  centerSize: vec4<f32>, rotation: vec4<f32>, material: vec4<f32>,
  previousCenter: vec4<f32>, previousRotation: vec4<f32>,
}
struct Draw {
  vertices: u32,
  instances: atomic<u32>,
  firstVertex: u32,
  firstInstance: u32,
  count: u32,
}
@group(0) @binding(2) var<storage, read> particles: array<Particle>;
@group(0) @binding(3) var<storage, read_write> visible: array<Particle>;
@group(0) @binding(4) var<storage, read_write> draw: Draw;

@compute @workgroup_size(64)
fn cull(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= draw.count) { return; }
  let p = particles[id.x];
  let clip = frame.viewProj * vec4<f32>(p.centerSize.xyz, 1.0);
  let radius = p.centerSize.w * max(1.65, p.material.w * 0.56);
  if (clip.w < 0.05 - radius || any(abs(clip.xy) > vec2<f32>(clip.w + radius * (1.0 + 1.0 / frame.camBasis.w)))) { return; }
  let pixels = radius * frame.resolution.y / (frame.camBasis.w * max(clip.w, 0.05));
  // Thin distant debris by projected area. The per-particle threshold stays
  // stable through animation and does not change when the array is compacted.
  if (pixels < 0.6 || pixels * pixels < 4.0 * p.material.y) { return; }
  let slot = atomicAdd(&draw.instances, 1u);
  visible[slot] = p;
}
`;
