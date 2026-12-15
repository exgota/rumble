import * as THREE from 'three';

export const carveLimit = 8;

// Sample Planck radiance through three broad colour proxies and normalize to
// daylight. Artistic exposure keeps 900 K embers visible after the flash.
export function blackbody(kelvin: number) {
  const temperature = THREE.MathUtils.clamp(kelvin, 900, 3200);
  const channel = (nm: number) =>
    Math.expm1(14387769 / (nm * 6500)) / Math.expm1(14387769 / (nm * temperature));
  const red = channel(660);
  const exposure = .36 + .68 * THREE.MathUtils.smoothstep(temperature, 900, 1800)
    + .94 * THREE.MathUtils.smoothstep(temperature, 1800, 3200);
  return new THREE.Color(exposure, exposure * channel(530) / red, exposure * channel(440) / red);
}

function radianceMap() {
  const data = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const color = blackbody(900 + 2300 * i / 255);
    data[4 * i] = Math.round(127.5 * color.r);
    data[4 * i + 1] = Math.round(127.5 * color.g);
    data[4 * i + 2] = Math.round(127.5 * color.b);
    data[4 * i + 3] = 255;
  }
  const texture = new THREE.DataTexture(data, 256, 1);
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

// Tileable turbulent density, built once. Mipmaps suppress distant shimmer.
function turbulenceMap() {
  const size = 512;
  const density = new Float32Array(size * size);
  let seed = 174;
  for (let period = 8, amplitude = .52; period <= size; period *= 2, amplitude *= .59) {
    const grid = new Float32Array(period * period);
    for (let i = 0; i < grid.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      grid[i] = seed / 4294967296 - .5;
    }
    for (let y = 0; y < size; y++) {
      const v = y * period / size;
      const top = Math.floor(v);
      const bottom = (top + 1) % period;
      const dy = THREE.MathUtils.smoothstep(v - top, 0, 1);
      for (let x = 0; x < size; x++) {
        const u = x * period / size;
        const left = Math.floor(u);
        const right = (left + 1) % period;
        const dx = THREE.MathUtils.smoothstep(u - left, 0, 1);
        const a = grid[top * period + left] * (1 - dx) + grid[top * period + right] * dx;
        const b = grid[bottom * period + left] * (1 - dx) + grid[bottom * period + right] * dx;
        density[y * size + x] += (a * (1 - dy) + b * dy) * amplitude;
      }
    }
  }
  const data = new Uint8Array(size * size);
  for (let i = 0; i < data.length; i++) data[i] = THREE.MathUtils.clamp(128 + density[i] * 300, 0, 255);
  const texture = new THREE.DataTexture(data, size, size, THREE.RedFormat);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipMapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

const vertexShader = /* glsl */ `
attribute vec4 centerRadius;
attribute vec4 phase;
attribute vec4 motion;
varying vec2 local;
flat varying vec4 state;
varying vec3 world;
flat varying float seed;
void main() {
  vec2 p = position.xy;
  local = p;
  state = phase; // type, age, normalized lifetime, opacity
  seed = motion.w;
  vec3 offset;
  if (phase.x == 2.) {
    vec3 normal = normalize(motion.xyz);
    vec3 side = normalize(cross(abs(normal.y) < .97 ? vec3(0.,1.,0.) : vec3(1.,0.,0.), normal));
    offset = side * p.x + cross(normal,side) * p.y;
  } else {
    if (phase.x >= 3.) {
      float spin = seed * 13. + phase.y * 12.;
      vec2 axis = (mat3(viewMatrix) * motion.xyz).xy;
      axis = phase.x == 3. ? normalize(axis + vec2(.0001)) : vec2(cos(spin), sin(spin));
      p = axis * p.x + vec2(-axis.y,axis.x) * p.y * (phase.x == 3. ? .064 : .23);
    }
    offset = vec3(p, 0.) * mat3(viewMatrix);
  }
  world = centerRadius.xyz + offset * centerRadius.w;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.);
}
`;

const fragmentShader = /* glsl */ `
uniform sampler2D turbulence;
uniform sampler2D radiance;
uniform vec4 starts[${carveLimit}];
uniform vec4 ends[${carveLimit}];
uniform int carveCount;
varying vec2 local;
flat varying vec4 state;
varying vec3 world;
flat varying float seed;

float density(vec2 uv) { return texture2D(turbulence, uv).r; }
vec3 heat(float kelvin) {
  return 2. * texture2D(radiance, vec2(clamp((kelvin - 900.) / 2300.,0.,1.),.5)).rgb;
}

void main() {
  float kind = state.x;
  float age = state.y;
  float life = state.z;
  float opacity = state.w;
  float radius = length(local);
  vec3 color;
  if (kind == 2.) {
    float wave = (radius - .9) * 24.;
    opacity *= exp(-wave * wave) * (.16 + 1.23 * density((world.xz + world.y) * .24));
    color = vec3(.98,.95,.85);
  } else if (kind == 3.) {
    opacity *= (1. - smoothstep(.48,1.,abs(local.y))) * (.64 + .36 * local.x);
    color = heat(3100. - life * 2010.);
  } else if (kind == 4.) {
    color = mix(vec3(.066,.031,.014),vec3(.49,.275,.12),seed) * (.79 + .21 * sign(local.y));
  } else {
    if (radius > 1.) discard;
    vec2 uv = local * .24 + vec2(seed,seed * 4.) + vec2(.008,-.024) * age;
    float curl = density(uv * .82 + age * .016);
    uv += vec2(.16,-.17) * (curl - .5);
    float grains = density(uv * 2.68 - vec2(.018, .045) * age);
    float field = density(uv) * .68 + grains * .32;
    float thickness = 1. - radius * 1.24 + (field - .5) * .99;
    opacity *= smoothstep(-.06,.38,thickness) * (1. - smoothstep(.75,1.,radius));
    if (opacity < .004) discard;
    float relief = field - density(uv + vec2(-.018,.021));
    float sunlight = clamp(.42 - .36 * local.x + .45 * local.y + relief * .92 + .4 * (grains - .5),0.,1.);
    if (kind == 0.) {
      float burn = age * (1.5 + seed * .73);
      float front = burn + .39 * radius + (field - .5) * 1.15;
      float temperature = 3200. - max(0.,front - .06) * 2670.;
      vec3 soot = mix(vec3(.012,.01,.009),vec3(.119,.104,.088),sunlight * sunlight);
      color = mix(soot, heat(temperature), 1. - smoothstep(.78,1.02,front));
    } else {
      color = mix(vec3(.173,.115,.077),vec3(1.,.79,.53),sunlight);
    }
    for (int i=0; i<${carveLimit}; i++) {
      if (i >= carveCount) break;
      vec3 delta = ends[i].xyz - starts[i].xyz;
      vec3 point = world - starts[i].xyz;
      float t = clamp(dot(point,delta) / max(.00001,dot(delta,delta)),0.,1.);
      float distanceToAxis = length(point - t * delta);
      opacity *= mix(1., smoothstep(.46,1.,distanceToAxis / starts[i].w),ends[i].w);
    }
  }
  if (opacity < .004) discard;
  gl_FragColor = vec4(color,opacity);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export function createMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
    uniforms: {
      turbulence: { value: turbulenceMap() }, radiance: { value: radianceMap() },
      starts: { value: new Float32Array(carveLimit * 4) },
      ends: { value: new Float32Array(carveLimit * 4) },
      carveCount: { value: 0 },
    },
    vertexShader, fragmentShader,
  });
}
