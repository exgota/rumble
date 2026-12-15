import { FRAME_STRUCT } from './wgsl';
import { FRAME } from './shader_constants';

// All atmospheric path lengths are in km. Local marine air and dust below
// the camera use metres, like the voxel world. Tables are linear spectral RGB.
const opticalModel = /* wgsl */ `
${FRAME_STRUCT.split('@group(1)')[0]}
const PLANET = 6360.0;
const TOP = 80.0;
const RAYLEIGH = vec3<f32>(0.005802, 0.013558, 0.033100);
const OZONE = vec3<f32>(0.000650, 0.001881, 0.000085);
fn altitude(h: f32, mu: f32, t: f32) -> f32 {
  let radius = PLANET + h;
  return max(0.0, sqrt(radius * radius + t * (t + 2.0 * radius * mu)) - PLANET);
}
fn pathLength(h: f32, mu: f32) -> f32 {
  let projection = (PLANET + h) * mu;
  return sqrt(projection * projection + (TOP - h) * (2.0 * PLANET + TOP + h)) - projection;
}
fn rayleigh(h: f32) -> vec3<f32> { return RAYLEIGH * frame.scattering.x * exp(-h / 8.0); }
fn aerosol(h: f32) -> f32 { return frame.scattering.y * exp(-h / 1.2); }
fn extinction(h: f32) -> vec3<f32> {
  let ozone = OZONE * frame.scattering.w * max(0.0, 1.0 - abs(h - 25.0) / 15.0);
  return rayleigh(h) + aerosol(h) * 1.1 + ozone;
}
fn opticalUv(h: f32, mu: f32) -> vec2<f32> {
  return sqrt(clamp(vec2<f32>(mu, h / TOP), vec2<f32>(0.0), vec2<f32>(1.0)));
}
@group(0) @binding(2) var outputLut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var transmittance: texture_2d<f32>;
@group(0) @binding(4) var lutSampler: sampler;
@group(0) @binding(5) var multiple: texture_2d<f32>;

@compute @workgroup_size(8, 8)
fn transmission(@builtin(global_invocation_id) id: vec3<u32>) {
  let uv = (vec2<f32>(id.xy) + 0.5) / vec2<f32>(textureDimensions(outputLut));
  let h = TOP * uv.y * uv.y;
  let mu = uv.x * uv.x;
  let lengthKm = pathLength(h, mu);
  var opticalDepth = vec3<f32>(0.0);
  var last = 0.0;
  for (var i = 1; i <= 32; i++) {
    let t = f32(i * i) * (lengthKm / 1024.0);
    opticalDepth += extinction(altitude(h, mu, (last + t) * 0.5)) * (t - last);
    last = t;
  }
  textureStore(outputLut, id.xy, vec4<f32>(exp(-opticalDepth), 1.0));
}

// Isotropic higher-order approximation. The angular mean of intercepted
// sunlight supplies the next bounce. A geometric series sums the tail.
@compute @workgroup_size(8, 8)
fn multiscatter(@builtin(global_invocation_id) id: vec3<u32>) {
  let uv = (vec2<f32>(id.xy) + 0.5) / vec2<f32>(textureDimensions(outputLut));
  let h = TOP * uv.y * uv.y;
  let mu = uv.x * uv.x;
  var albedo = vec3<f32>(0.0);
  for (var i = 0; i < 12; i++) {
    let dir = (f32(i) + 0.5) / 12.0;
    let t = textureSampleLevel(transmittance, lutSampler, opticalUv(h, dir), 0.0).rgb;
    albedo += 1.0 - t;
  }
  albedo = clamp(albedo / 12.0 * 0.75 + 0.07 * frame.scattering.x * exp(-h / 6.0), vec3<f32>(0.0), vec3<f32>(0.9));
  let key = textureSampleLevel(transmittance, lutSampler, opticalUv(h, mu), 0.0).rgb;
  let isotropic = (key * (0.5 + 0.5 * mu) + vec3<f32>(0.10)) * albedo / (4.0 * PI * (1.0 - albedo));
  textureStore(outputLut, id.xy, vec4<f32>(isotropic, 1.0));
}

@compute @workgroup_size(8, 8)
fn skyView(@builtin(global_invocation_id) id: vec3<u32>) {
  if (any(id.xy >= textureDimensions(outputLut))) { return; }
  let uv = (vec2<f32>(id.xy) + 0.5) / vec2<f32>(textureDimensions(outputLut));
  let mu = uv.y * uv.y;
  let sunElevation = frame.sunDir.y;
  let cosAngle = sunElevation * mu + sqrt((1.0 - mu * mu) * (1.0 - sunElevation * sunElevation)) * (uv.x * 2.0 - 1.0);
  let rayPhase = (3.0 / (16.0 * PI)) * (1.0 + cosAngle * cosAngle);
  let g = frame.scattering.z;
  let miePhase = (1.0 - g * g) / (4.0 * PI * pow(max(0.001, 1.0 + g * g - 2.0 * g * cosAngle), 1.5));
  var trans = vec3<f32>(1.0);
  var radiance = vec3<f32>(0.0);
  let lengthKm = pathLength(0.02, mu);
  var last = 0.0;
  for (var i = 1; i <= 20; i++) {
    let t = f32(i * i) * lengthKm / 400.0;
    let h = altitude(0.02, mu, (last + t) * 0.5);
    let coords = opticalUv(h, sunElevation);
    let direct = textureSampleLevel(transmittance, lutSampler, coords, 0.0).rgb;
    let diffuse = textureSampleLevel(multiple, lutSampler, coords, 0.0).rgb;
    let ext = max(extinction(h), vec3<f32>(1e-6));
    let stepT = exp(-ext * (t - last));
    let scatter = direct * (rayleigh(h) * rayPhase + aerosol(h) * miePhase) + diffuse * (rayleigh(h) + aerosol(h));
    radiance += trans * (1.0 - stepT) * scatter / ext;
    trans *= stepT;
    last = t;
  }
  // Radiometric scale and white balance are shared by the sky and wet specular.
  let daylight = radiance * vec3<f32>(37.5, 35.0, 32.5);
  let marine = frame.skyHorizon.rgb * exp(-mu * 4.5) * frame.skyZenith.w;
  let golden = smoothstep(0.0, 1.0, frame.prevCamPos.w);
  let halo = smoothstep(0.58, 0.96, cosAngle);
  let warmFill = frame.skyZenith.rgb * 0.57 + frame.skyHorizon.rgb * (0.19 + halo * 0.41);
  let horizonFill = mix(frame.skyZenith.rgb * 0.38, warmFill, golden);
  let sky = (daylight * (1.0 - 0.12 * golden) + marine + horizonFill) * mix(vec3<f32>(1.0), vec3<f32>(1.08, 1.0, 0.76), golden * halo);
  textureStore(outputLut, id.xy, vec4<f32>(sky, 1.0));
}
`;

const volumeShader = /* wgsl */ `
${FRAME_STRUCT.split('@group(1)')[0]}
@group(0) @binding(2) var volume: texture_storage_3d<rgba16float, write>;
@group(0) @binding(3) var sky: texture_2d<f32>;
@group(0) @binding(4) var lutSampler: sampler;
@group(0) @binding(5) var multiple: texture_2d<f32>;
@group(0) @binding(6) var sunDepth: texture_depth_2d;
@group(0) @binding(7) var sunSampler: sampler_comparison;
@group(0) @binding(8) var previousVolume: texture_3d<f32>;

fn sunVisibility(p: vec3<f32>) -> f32 {
  let c = frame.sunViewProj * vec4<f32>(p, 1.0);
  if (any(abs(c.xy) > vec2<f32>(1.0))) { return 1.0; }
  return textureSampleCompareLevel(sunDepth, sunSampler, c.xy * vec2<f32>(0.5, -0.5) + 0.5, c.z - 0.0001);
}
fn angularPhase(mu: f32, g: f32) -> f32 {
  return (1.0 - g * g) / pow(max(0.001, 1.0 + g * g - 2.0 * g * mu), 1.5);
}

// One integration per low-resolution view ray. The logarithmic depth grid
// doubles as the aerial-perspective lookup and the local shadowed shaft volume.
@compute @workgroup_size(8, 8)
fn integrate(@builtin(global_invocation_id) id: vec3<u32>) {
  let dims = textureDimensions(volume);
  if (any(id.xy >= dims.xy)) { return; }
  let uv = (vec2<f32>(id.xy) + 0.5) / vec2<f32>(dims.xy);
  let world = frame.invViewProj * vec4<f32>(uv * vec2<f32>(2.0, -2.0) + vec2<f32>(-1.0, 1.0), 0.0, 1.0);
  let direction = normalize(world.xyz);
  let sun = frame.sunDir.xyz;
  let azimuth = dot(normalize(direction.xz + vec2<f32>(1e-7)), normalize(sun.xz));
  let viewSky = textureSampleLevel(sky, lutSampler, vec2<f32>(azimuth * 0.5 + 0.5, sqrt(max(0.0, direction.y))), 0.0).rgb;
  let diffuse = textureSampleLevel(multiple, lutSampler, vec2<f32>(sqrt(sun.y), 0.0), 0.0).rgb;
  let ambient = frame.fogColor.rgb * 0.74 + min(viewSky, vec3<f32>(3.0)) * 0.20 + diffuse * 2.2;
  let phase = 0.58 + 0.42 * angularPhase(dot(direction, sun), 0.63);
  let shaft = frame.sunColor.rgb * frame.sunDir.w * phase * frame.fogParams.y * 0.105;
  let jitter = fract(52.9829189 * fract(dot(vec2<f32>(id.xy), vec2<f32>(0.06711, 0.005837))) + frame.frameInfo.x * 0.61803);
  var accumulated = vec3<f32>(0.0);
  var trans = 1.0;
  var last = 0.0;
  textureStore(volume, vec3<u32>(id.xy, 0u), vec4<f32>(0.0, 0.0, 0.0, 1.0));
  for (var i = 1u; i < dims.z; i++) {
    let distanceM = 2.0 * (exp2(f32(i) * 7.0 / f32(dims.z - 1u)) - 1.0);
    let p = frame.camPos.xyz + direction * mix(last, distanceM, jitter);
    let lit = sunVisibility(p);
    let sea = 1.0 - smoothstep(-88.0, 30.0, p.z);
    let marine = sea * smoothstep(10.0, 78.0, distanceM);
    let density = frame.fogColor.a * exp(-max(p.y, 0.0) * frame.fogParams.x) * (0.33 + 2.42 * marine);
    var dust = 0.0;
    for (var e = 0; e < i32(frame.frameInfo.z); e++) {
      let a = frame.explosions[2 * e];
      let b = frame.explosions[2 * e + 1];
      if (b.z >= 0.0) { continue; }
      let r = length(a.xyz - p) / a.w;
      dust += max(0.0, 1.0 - r * r) * -b.z * 1.65 / a.w;
    }
    let sigma = density + dust;
    let stepT = exp(-sigma * (distanceM - last));
    let source = mix(ambient + shaft * lit, frame.ambient.rgb * 0.26 + shaft * lit * 3.2, dust / max(1e-6, sigma));
    accumulated += trans * (1.0 - stepT) * source;
    trans *= stepT;
    let boundary = frame.camPos.xyz + direction * distanceM;
    let priorClip = frame.prevViewProj * vec4<f32>(boundary, 1.0);
    let priorUv = priorClip.xy / max(0.001, priorClip.w) * vec2<f32>(0.5, -0.5) + 0.5;
    let priorDepth = log2(length(boundary - frame.prevCamPos.xyz) * 0.5 + 1.0) / 7.0;
    let now = vec4<f32>(accumulated, trans);
    var history = now;
    if (frame.ambient.w > 1.0 && priorClip.w > 0.0 && all(priorUv > vec2<f32>(0.0)) && all(priorUv < vec2<f32>(1.0))) {
      let coords = vec3<f32>(priorUv, (priorDepth * f32(dims.z - 1u) + 0.5) / f32(dims.z));
      let old = textureSampleLevel(previousVolume, lutSampler, coords, 0.0);
      let tolerance = 0.012 + (1.0 - trans) * 0.18;
      history = clamp(old, now - tolerance, now + tolerance);
    }
    textureStore(volume, vec3<u32>(id.xy, i), mix(now, history, 0.78));
    last = distanceM;
  }
}
`;

type AtmosphereStage = 'transmission' | 'multiscatter' | 'skyView' | 'integrate';
interface Pass { label: AtmosphereStage; pipeline: GPUComputePipeline; group: GPUBindGroup; width: number; height: number }

export class Atmosphere {
  readonly sky: GPUTexture;
  readonly volume: [GPUTexture, GPUTexture];
  private readonly optics: Pass[];
  private readonly integration: [Pass, Pass];
  private phase = -1;

  constructor(device: GPUDevice, frame: GPUBuffer, sampler: GPUSampler, shadow: GPUTexture, compare: GPUSampler) {
    const usage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
    const texture = (w: number, h: number) => device.createTexture({ size: [w, h], format: 'rgba16float', usage });
    const volume = () => device.createTexture({ size: [160, 90, 48], dimension: '3d', format: 'rgba16float', usage });
    const transmission = texture(128, 32);
    const multiple = texture(32, 32);
    this.sky = texture(200, 100);
    this.volume = [volume(), volume()];
    const opticalModule = device.createShaderModule({ label: 'atmospheric scattering', code: opticalModel });
    const volumeModule = device.createShaderModule({ label: 'aerial perspective', code: volumeShader });
    const pipeline = (label: AtmosphereStage) => device.createComputePipeline({
      label, layout: 'auto', compute: { module: label === 'integrate' ? volumeModule : opticalModule, entryPoint: label },
    });
    const pass = (label: AtmosphereStage, target: GPUTexture, resources: GPUBindingResource[], compute = pipeline(label)): Pass => {
      const group = device.createBindGroup({ layout: compute.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: frame } }, { binding: 2, resource: target.createView() },
        ...resources.map((resource, i) => ({ binding: i + 3, resource })),
      ] });
      return { label, pipeline: compute, group, width: target.width, height: target.height };
    };
    this.optics = [
      pass('transmission', transmission, []),
      pass('multiscatter', multiple, [transmission.createView(), sampler]),
      pass('skyView', this.sky, [transmission.createView(), sampler, multiple.createView()]),
    ];
    const integrate = pipeline('integrate');
    this.integration = [0, 1].map((p) => pass('integrate', this.volume[p], [
      this.sky.createView(), sampler, multiple.createView(), shadow.createView(), compare, this.volume[p ^ 1].createView(),
    ], integrate)) as [Pass, Pass];
  }

  encode(frame: Float32Array, parity: number, begin: (name: string) => GPUComputePassEncoder, end: (pass: GPUComputePassEncoder) => void): void {
    const dispatch = (stage: Pass) => {
      const pass = begin(stage.label);
      pass.setPipeline(stage.pipeline);
      pass.setBindGroup(0, stage.group);
      pass.dispatchWorkgroups(Math.ceil(stage.width / 8), Math.ceil(stage.height / 8));
      end(pass);
    };
    const phase = frame[FRAME.prevCamPos + 3];
    if (this.phase !== phase) {
      this.phase = phase;
      this.optics.forEach(dispatch);
    }
    dispatch(this.integration[parity]);
  }
}
