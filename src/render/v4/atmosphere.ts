import type { Vec3 } from '../../shared/v4_protocol';
import { FRAME_STRUCT } from './wgsl';
import { FRAME, f } from './shader_constants';

// All atmospheric path lengths are in km. Local marine air and dust below
// the camera use metres, like the voxel world. Tables are linear spectral RGB.
const PLANET_RADIUS = 6360;
const ATMOSPHERE_TOP = 80;
const RAYLEIGH_SCATTERING: Vec3 = [0.005802, 0.013558, 0.033100];
const OZONE_ABSORPTION: Vec3 = [0.000650, 0.001881, 0.000085];
/** Radiometric scale and white balance, shared by the sky and wet specular. */
const DAYLIGHT_SCALE: Vec3 = [37.5, 35.0, 32.5];

const opticalModel = /* wgsl */ `
${FRAME_STRUCT.split('@group(1)')[0]}
const PLANET = ${f(PLANET_RADIUS)};
const TOP = ${f(ATMOSPHERE_TOP)};
const RAYLEIGH = vec3<f32>(${RAYLEIGH_SCATTERING.join(', ')});
const OZONE = vec3<f32>(${OZONE_ABSORPTION.join(', ')});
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
  let daylight = radiance * vec3<f32>(${DAYLIGHT_SCALE.join(', ')});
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

const DUST_TAU_LIMIT = 1.15;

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
  var dustDepth = 0.0;
  textureStore(volume, vec3<u32>(id.xy, 0u), vec4<f32>(0.0, 0.0, 0.0, 1.0));
  for (var i = 1u; i < dims.z; i++) {
    let distanceM = 2.0 * (exp2(f32(i) * 7.0 / f32(dims.z - 1u)) - 1.0);
    let p = frame.camPos.xyz + direction * mix(last, distanceM, jitter);
    let lit = sunVisibility(p);
    let sea = 1.0 - smoothstep(-88.0, 30.0, p.z);
    let marine = sea * smoothstep(300.0, 600.0, distanceM) * (1.0 - smoothstep(0.01745, 0.08716, abs(direction.y)));
    let density = frame.fogColor.a * exp(-max(p.y, 0.0) * frame.fogParams.x) * (0.33 + 2.42 * marine);
    var dust = 0.0;
    for (var e = 0; e < i32(frame.frameInfo.z); e++) {
      let a = frame.explosions[2 * e];
      let b = frame.explosions[2 * e + 1];
      if (b.z >= 0.0) { continue; }
      let r = length(a.xyz - p) / a.w;
      dust += max(0.0, 1.0 - r * r) * -b.z * 1.65 / a.w;
    }
    // Cold dust thins near the lens and its total optical depth is capped, so
    // a camera standing in a collapse haze still reads the room around it.
    let dustTau = min(dust * smoothstep(0.3, 2.8, distanceM) * (distanceM - last), max(0.0, DUST_TAU_LIMIT - dustDepth));
    dustDepth += dustTau;
    let sigma = density + dustTau / max(1e-4, distanceM - last);
    let stepT = exp(-sigma * (distanceM - last));
    let source = mix(ambient + shaft * lit, frame.ambient.rgb * 0.26 + shaft * lit * 3.2, (sigma - density) / max(1e-6, sigma));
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

// CPU evaluation of the three kernels above for the WebGL2 path, which has no
// compute tables. Texels are built on demand with the same sizes and bilinear
// filtering as the GPU tables, so both backends share one optical model.
type Table = (u: number, v: number) => Vec3;

function table(width: number, height: number, texel: (u: number, v: number) => Vec3): Table {
  const cache = new Map<number, Vec3>();
  const fetch = (x: number, y: number): Vec3 => {
    const i = Math.min(width - 1, Math.max(0, x)), j = Math.min(height - 1, Math.max(0, y));
    let value = cache.get(j * width + i);
    if (!value) cache.set(j * width + i, value = texel((i + 0.5) / width, (j + 0.5) / height));
    return value;
  };
  return (u, v) => {
    const x = u * width - 0.5, y = v * height - 0.5, i = Math.floor(x), j = Math.floor(y), a = x - i, b = y - j;
    const corners = [fetch(i, j), fetch(i + 1, j), fetch(i, j + 1), fetch(i + 1, j + 1)];
    return [0, 1, 2].map((k) => (corners[0][k] * (1 - a) + corners[1][k] * a) * (1 - b)
      + (corners[2][k] * (1 - a) + corners[3][k] * a) * b) as Vec3;
  };
}

function altitudeAt(h: number, mu: number, t: number): number {
  const radius = PLANET_RADIUS + h;
  return Math.max(0, Math.sqrt(radius * radius + t * (t + 2 * radius * mu)) - PLANET_RADIUS);
}

function pathLengthAt(h: number, mu: number): number {
  const projection = (PLANET_RADIUS + h) * mu;
  return Math.sqrt(projection * projection + (ATMOSPHERE_TOP - h) * (2 * PLANET_RADIUS + ATMOSPHERE_TOP + h)) - projection;
}

/** Radiance toward the viewer, split so that the two phase functions can be applied per pixel. */
export interface SkyRadianceTerms {
  /** Multiplies the Rayleigh phase function. */
  rayleigh: Vec3;
  /** Multiplies the aerosol (Mie) phase function. */
  aerosol: Vec3;
  /** Higher-order scattering, independent of the view azimuth. */
  isotropic: Vec3;
}

export function skyModel(scattering: readonly number[], sunElevation: number) {
  const [rayleighScale, aerosolDensity, , ozoneScale] = scattering;
  const rayleigh = (h: number, k: number): number => RAYLEIGH_SCATTERING[k] * rayleighScale * Math.exp(-h / 8);
  const aerosol = (h: number): number => aerosolDensity * Math.exp(-h / 1.2);
  const lookup = (source: Table, h: number, mu: number) =>
    source(Math.sqrt(Math.min(1, Math.max(0, mu))), Math.sqrt(Math.min(1, Math.max(0, h / ATMOSPHERE_TOP))));

  const transmittance = table(128, 32, (u, v) => {
    const h = ATMOSPHERE_TOP * v * v, mu = u * u, length = pathLengthAt(h, mu);
    let red = 0, green = 0, blue = 0;
    for (let i = 1, last = 0; i <= 32; i++) {
      const t = i * i * (length / 1024), sample = altitudeAt(h, mu, (last + t) * 0.5);
      const molecules = rayleighScale * Math.exp(-sample / 8), particles = aerosol(sample) * 1.1;
      const ozone = ozoneScale * Math.max(0, 1 - Math.abs(sample - 25) / 15);
      red += (RAYLEIGH_SCATTERING[0] * molecules + particles + OZONE_ABSORPTION[0] * ozone) * (t - last);
      green += (RAYLEIGH_SCATTERING[1] * molecules + particles + OZONE_ABSORPTION[1] * ozone) * (t - last);
      blue += (RAYLEIGH_SCATTERING[2] * molecules + particles + OZONE_ABSORPTION[2] * ozone) * (t - last);
      last = t;
    }
    return [Math.exp(-red), Math.exp(-green), Math.exp(-blue)];
  });
  const multiple = table(32, 32, (u, v) => {
    const h = ATMOSPHERE_TOP * v * v, mu = u * u;
    const albedo: Vec3 = [0, 0, 0];
    for (let i = 0; i < 12; i++) {
      const t = lookup(transmittance, h, (i + 0.5) / 12);
      for (let k = 0; k < 3; k++) albedo[k] += 1 - t[k];
    }
    const key = lookup(transmittance, h, mu);
    return albedo.map((a, k) => {
      const bounded = Math.min(0.9, Math.max(0, a / 12 * 0.75 + 0.07 * rayleighScale * Math.exp(-h / 6)));
      return (key[k] * (0.5 + 0.5 * mu) + 0.10) * bounded / (4 * Math.PI * (1 - bounded));
    }) as Vec3;
  });

  return {
    /** Higher-order radiance at street level, used as the ambient source of the air volume. */
    groundMultipleScattering: lookup(multiple, 0, sunElevation),
    radiance(mu: number): SkyRadianceTerms {
      const result: SkyRadianceTerms = { rayleigh: [0, 0, 0], aerosol: [0, 0, 0], isotropic: [0, 0, 0] };
      const trans: Vec3 = [1, 1, 1];
      const length = pathLengthAt(0.02, mu);
      for (let i = 1, last = 0; i <= 20; i++) {
        const t = i * i * length / 400;
        const h = altitudeAt(0.02, mu, (last + t) * 0.5);
        const direct = lookup(transmittance, h, sunElevation), diffuse = lookup(multiple, h, sunElevation);
        const m = aerosol(h), ozone = ozoneScale * Math.max(0, 1 - Math.abs(h - 25) / 15);
        for (let k = 0; k < 3; k++) {
          const r = rayleigh(h, k), ext = Math.max(r + m * 1.1 + OZONE_ABSORPTION[k] * ozone, 1e-6);
          const step = Math.exp(-ext * (t - last)), weight = trans[k] * (1 - step) / ext * DAYLIGHT_SCALE[k];
          result.rayleigh[k] += weight * direct[k] * r;
          result.aerosol[k] += weight * direct[k] * m;
          result.isotropic[k] += weight * diffuse[k] * (r + m);
          trans[k] *= step;
        }
        last = t;
      }
      return result;
    },
  };
}

/** Elevation parameter of the fit: resolves the steep change just above the horizon. */
export const SKY_FIT_HORIZON = 0.07;

function solveLinearSystem(matrix: number[][], vector: number[]): number[] {
  const n = vector.length, rows = matrix.map((row, i) => [...row, vector[i]]);
  for (let c = 0; c < n; c++) {
    let pivot = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(rows[r][c]) > Math.abs(rows[pivot][c])) pivot = r;
    [rows[c], rows[pivot]] = [rows[pivot], rows[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const factor = rows[r][c] / rows[c][c];
      for (let k = c; k <= n; k++) rows[r][k] -= factor * rows[c][k];
    }
  }
  return rows.map((row, i) => row[n] / row[i]);
}

/**
 * Least-squares quartics in SKY_FIT_HORIZON / (SKY_FIT_HORIZON + mu) for each radiance term.
 * Each term is five RGB coefficients, constant first.
 */
export function fitSkyRadiance(scattering: readonly number[], sunElevation: number) {
  const model = skyModel(scattering, sunElevation);
  const nodes = Array.from({ length: 16 }, (_, i) => {
    const mu = (0.5 - 0.5 * Math.cos(Math.PI * (i + 0.5) / 16)) ** 2;
    return { x: SKY_FIT_HORIZON / (SKY_FIT_HORIZON + mu), value: model.radiance(mu) };
  });
  const powers = [0, 1, 2, 3, 4];
  const normal = powers.map((i) => powers.map((j) => nodes.reduce((sum, node) => sum + node.x ** (i + j), 0)));
  const fit = (term: keyof SkyRadianceTerms): Vec3[] => {
    const channels = [0, 1, 2].map((k) => solveLinearSystem(normal,
      powers.map((i) => nodes.reduce((sum, node) => sum + node.x ** i * node.value[term][k], 0))));
    return powers.map((i) => [channels[0][i], channels[1][i], channels[2][i]] as Vec3);
  };
  return {
    rayleigh: fit('rayleigh'), aerosol: fit('aerosol'), isotropic: fit('isotropic'),
    groundMultipleScattering: model.groundMultipleScattering,
  };
}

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
