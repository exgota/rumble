import * as THREE from 'three';
import type { RenderSnapshot, SmokeCarveEvent, Vec3 } from '../shared/contracts';
import { photograph } from './surfaces';
import {
  fireVertex,
  fireFragment,
  debrisFragment,
  carveCount,
  compositeFragment,
  debrisVertex,
  smokeFragment,
  smokeVertex,
  trailFragment,
  trailVertex,
} from './shaders';

const plumeLimit = 96,
  burstLimit = 64,
  fragmentsPerBurst = 80;
const trailLimit = 32,
  waveLimit = 12;

function densityMap() {
  const size = 128,
    values = new Uint8Array(size * size);
  let state = 91831;
  for (let period = 8; period <= size; period *= 2) {
    const grid = new Float32Array(period * period);
    for (let index = 0; index < grid.length; index++) {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      grid[index] = state / 4294967296;
    }
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const u = (x * period) / size,
          v = (y * period) / size,
          left = Math.floor(u),
          top = Math.floor(v);
        const right = (left + 1) % period,
          bottom = (top + 1) % period;
        const dx = THREE.MathUtils.smoothstep(u - left, 0, 1),
          dy = THREE.MathUtils.smoothstep(v - top, 0, 1);
        const a = grid[top * period + left] * (1 - dx) + grid[top * period + right] * dx;
        const b = grid[bottom * period + left] * (1 - dx) + grid[bottom * period + right] * dx;
        values[y * size + x] += Math.round(((a * (1 - dy) + b * dy) * 1016) / period);
      }
  }
  const map = new THREE.DataTexture(values, size, size, THREE.RedFormat);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.minFilter = map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

function attribute(count: number, size: number, repeat = 1) {
  return new THREE.InstancedBufferAttribute(new Float32Array(count * size), size, false, repeat).setUsage(
    THREE.DynamicDrawUsage
  );
}

function instances(
  scene: THREE.Scene,
  base: THREE.BufferGeometry,
  material: THREE.ShaderMaterial,
  count: number,
  attributes: Record<string, THREE.InstancedBufferAttribute>
) {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = base.index;
  for (const key in base.attributes) geometry.setAttribute(key, base.attributes[key]);
  for (const key in attributes) geometry.setAttribute(key, attributes[key]);
  geometry.instanceCount = count;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  scene.add(mesh);
  return mesh;
}

class Carve {
  start = new THREE.Vector3();
  end = new THREE.Vector3();
  time = -100;
  radius = 0;
  intensity = 0;
  kind: SmokeCarveEvent['kind'] = 'explosion';
}

export class Effects {
  readonly reflection = new THREE.WebGLRenderTarget(1, 1);
  private readonly mirror = new THREE.PerspectiveCamera();
  readonly dustScene = new THREE.Scene();
  readonly composite = new THREE.Scene();
  private readonly city = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    depthTexture: new THREE.DepthTexture(1, 1),
  });
  private readonly dust = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  private readonly density = densityMap();
  private readonly clock = { value: 0 };
  private readonly field = { value: new THREE.Vector4() };
  private readonly charge = { value: 0 };
  private readonly launchTime = { value: -100 };
  private readonly aspect = { value: 1 };
  private readonly inverseSize = { value: new THREE.Vector2() };
  private readonly activeCount = { value: 0 };
  private readonly starts = new Float32Array(carveCount * 4);
  private readonly ends = new Float32Array(carveCount * 4);
  private readonly carves = Array.from({ length: carveCount }, () => new Carve());
  private readonly plumes = attribute(plumeLimit, 4);
  private readonly drift = attribute(plumeLimit, 4);
  private readonly bursts = attribute(burstLimit, 4, fragmentsPerBurst);
  private readonly impulse = attribute(burstLimit, 2, fragmentsPerBurst);
  private readonly beginning = attribute(trailLimit, 4);
  private readonly ending = attribute(trailLimit, 4);
  private readonly parameters = attribute(trailLimit, 2);
  private readonly waves = attribute(waveLimit, 4);
  private readonly radii = attribute(waveLimit, 1);
  private readonly trails;
  private readonly fragments;
  private readonly fireballs;
  private readonly centers = attribute(waveLimit, 4);
  private readonly sizes = attribute(waveLimit, 1);
  private readonly rubble = photograph('rubble', 'diff');
  private readonly relief = photograph('rubble', 'nor');
  private readonly roughness = photograph('rubble', 'rough');
  private readonly flash = new THREE.PointLight(0xff8a37, 0, 22, 2);
  private flashTime = -100;
  private fireIndex = 0;
  incandescent = false;
  private readonly rings;
  private readonly offset = new THREE.Vector3();
  private plumeIndex = 0;
  private burstIndex = 0;
  private waveIndex = 0;
  private carveIndex = 0;
  private fractureCount = 0;
  private lastTick = -1;
  private shadowTick = -1;
  private lastPlume = -100;
  private lastBurst = -100;
  private lastWave = -100;

  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    const common = {
      clock: this.clock,
      sceneDepth: { value: this.city.depthTexture },
      clipping: { value: new THREE.Vector2(camera.near, 1 - camera.near / camera.far) },
    };
    instances(
      this.dustScene,
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({
        vertexShader: smokeVertex,
        fragmentShader: smokeFragment,
        depthTest: false,
        depthWrite: false,
        transparent: true,
        uniforms: {
          ...common,
          density: { value: this.density },
          inverseSize: this.inverseSize,
          starts: { value: this.starts },
          ends: { value: this.ends },
          activeCount: this.activeCount,
        },
      }),
      plumeLimit,
      { emission: this.plumes, drift: this.drift }
    );
    scene.add(this.flash);
    this.fireballs = instances(
      scene,
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({
        uniforms: { clock: this.clock, density: { value: this.density } },
        vertexShader: fireVertex,
        fragmentShader: fireFragment,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
      waveLimit,
      { emission: this.centers, radius: this.sizes }
    );
    const shard = new THREE.OctahedronGeometry(0.72, 0).scale(0.67, 1, 0.45);
    const points = shard.attributes.position;
    for (let index = 0; index < points.count; index++) {
      const x = points.getX(index),
        y = points.getY(index);
      points.setX(index, x + 0.21 * Math.sin(8 * y));
      points.setZ(index, points.getZ(index) + 0.09 * Math.cos(x * 14));
    }
    shard.computeVertexNormals();
    this.fragments = instances(
      scene,
      shard,
      new THREE.ShaderMaterial({
        uniforms: {
          clock: this.clock,
          rubble: { value: this.rubble },
          relief: { value: this.relief },
          roughness: { value: this.roughness },
        },
        vertexShader: debrisVertex,
        fragmentShader: debrisFragment,
      }),
      burstLimit * fragmentsPerBurst,
      { emission: this.bursts, impulse: this.impulse }
    );
    // Individual shards project to subpixel footprints in the reflection.
    this.fragments.layers.set(1);
    this.trails = instances(
      scene,
      new THREE.PlaneGeometry(2, 1),
      new THREE.ShaderMaterial({
        vertexShader: trailVertex,
        fragmentShader: trailFragment,
        side: THREE.DoubleSide,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        forceSinglePass: true,
      }),
      0,
      { beginning: this.beginning, ending: this.ending, parameters: this.parameters }
    );
    this.rings = instances(
      scene,
      new THREE.RingGeometry(0.958, 1, 64).rotateX(-Math.PI / 2),
      new THREE.ShaderMaterial({
        uniforms: { clock: this.clock },
        blending: THREE.AdditiveBlending,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        forceSinglePass: true,
        vertexShader: `attribute vec4 emission; attribute float radius; uniform float clock;
          varying vec2 fade;
          void main(){
            float t = clamp((clock-emission.w)*1.9,0.,1.);
            vec3 p = emission.xyz+position*radius*(1.-pow(1.-t,3.));
            vec4 view = viewMatrix*vec4(p,1.);
            fade = vec2(1.-t,-view.z);
            gl_Position = projectionMatrix * view;
          }`,
        fragmentShader: `varying vec2 fade; void main(){
          gl_FragColor = vec4(4.,1.85,.53,fade.x*smoothstep(3.5,6.,fade.y));
        }`,
      }),
      waveLimit,
      { emission: this.waves, radius: this.radii }
    );
    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({
        depthTest: false,
        depthWrite: false,
        uniforms: {
          ...common,
          city: { value: this.city.texture },
          dust: { value: this.dust.texture },
          field: this.field,
          launchTime: this.launchTime,
          aspect: this.aspect,
          charge: this.charge,
        },
        vertexShader: 'varying vec2 coord; void main(){coord=uv; gl_Position=vec4(position.xy,0.,1.);}',
        fragmentShader: compositeFragment,
      })
    );
    screen.frustumCulled = false;
    this.composite.add(screen);
    this.reset();
  }

  resize(width: number, height: number) {
    this.reflection.setSize(Math.ceil(width / 3), Math.ceil(height / 3));
    this.city.setSize(width, height);
    this.dust.setSize(Math.ceil(width / 2), Math.ceil(height / 2));
    this.inverseSize.value.set(1 / this.dust.width, 1 / this.dust.height);
    this.aspect.value = width / height;
  }

  reset() {
    this.plumeIndex = this.burstIndex = this.waveIndex = this.carveIndex = 0;
    this.lastPlume = this.lastWave = this.lastBurst = -100;
    this.lastTick = this.shadowTick = -1;
    this.flashTime = this.launchTime.value = -100;
    this.fireIndex = 0;
    for (const event of this.carves) event.time = -100;
    for (const buffer of [this.plumes, this.bursts, this.waves, this.centers]) {
      buffer.array.fill(-100);
      buffer.needsUpdate = true;
    }
  }

  private plume(point: Vec3, radius: number, spread: number, soot = false) {
    const index = this.plumeIndex++ % plumeLimit;
    const angle = this.plumeIndex * 2.4;
    const x = Math.cos(angle),
      z = Math.sin(angle);
    this.plumes.setXYZW(index, point[0] + x * spread, point[1] + 0.6, point[2] + z * spread, this.clock.value);
    this.drift.setXYZW(index, x * 1.35, z * 1.35, soot ? -radius : radius, 1.84 + 0.21 * (index % 5));
    this.lastPlume = this.clock.value;
    this.plumes.needsUpdate = this.drift.needsUpdate = true;
  }

  private burst(point: Vec3, power: number, glass: boolean) {
    const index = this.burstIndex++ % burstLimit;
    this.bursts.setXYZW(index, point[0], point[1], point[2], this.clock.value);
    this.impulse.setXY(index, power, glass ? 1 : 0);
    this.lastBurst = this.clock.value;
    this.bursts.needsUpdate = this.impulse.needsUpdate = true;
  }

  fracture(point: Vec3, glass: boolean) {
    // Leave room for impact bursts as the initial support graph releases.
    if (this.fractureCount++ >= 36) return;
    this.burst(point, 7, glass);
    if (!glass && this.fractureCount <= 16) this.plume(point, 2.26, 0.45);
  }

  private carve(event: SmokeCarveEvent) {
    const { start, end, kind, radius, intensity } = event;
    const time = this.clock.value;
    const previous = this.carves[(this.carveIndex + carveCount - 1) % carveCount];
    // Combine contiguous straight projectile steps into one capsule.
    const join =
      kind === 'projectile_trail' &&
      previous.kind === kind &&
      time - previous.time < 0.04 &&
      this.offset.fromArray(start).distanceToSquared(previous.end) < 0.015 &&
      previous.start.distanceToSquared(previous.end) < 110;
    const carve = join ? previous : this.carves[this.carveIndex++ % carveCount];
    if (!join) carve.start.fromArray(start);
    carve.end.fromArray(end);
    carve.kind = kind;
    const emissionTime = event.timestampMs / 1000;
    carve.time = emissionTime <= time && emissionTime > time - 0.66 ? emissionTime : time;
    carve.radius = radius;
    carve.intensity = intensity;
    if (kind === 'explosion') {
      const slot = this.fireIndex++ % waveLimit;
      this.centers.setXYZW(slot, end[0], end[1], end[2], time);
      this.sizes.setX(slot, Math.min(6.8, radius * 0.84));
      this.centers.needsUpdate = this.sizes.needsUpdate = true;
      this.flash.position.fromArray(end);
      this.flash.position.y += 1.6;
      this.flashTime = time;
      for (let index = 0; index < 9; index++) this.plume(end, Math.min(4.8, radius * 0.76), radius * 0.44, true);
      for (let index = 0; index < 4; index++) this.burst(end, 19, false);
    }
    if (kind === 'shockwave' || kind === 'vortex_burst') {
      const index = this.waveIndex++ % waveLimit;
      this.waves.setXYZW(index, start[0], start[1] + 0.12, start[2], time);
      this.radii.setX(index, radius * 1.35);
      this.lastWave = time;
      this.waves.needsUpdate = this.radii.needsUpdate = true;
    }
  }

  begin(snapshot: RenderSnapshot) {
    this.clock.value = snapshot.simTimeSec + snapshot.alpha / 60;
    this.fractureCount = 0;
    if (this.lastTick === snapshot.tick) return;
    this.lastTick = snapshot.tick;
    for (let index = 0; index < snapshot.smokeCarves.length; index++) this.carve(snapshot.smokeCarves[index]);
    if (snapshot.audioEvents.some((event) => event.kind === 'rocket_launch')) this.launchTime.value = this.clock.value;
    let contacts = 0;
    for (let index = 0; index < snapshot.audioEvents.length && contacts < 6; index++) {
      const event = snapshot.audioEvents[index];
      if (event.kind !== 'concrete_impact' || event.intensity < 0.32) continue;
      this.plume(event.position, 1.8 + event.intensity, 0.42);
      this.burst(event.position, 4, false);
      contacts++;
    }
  }

  private updateFields(snapshot: RenderSnapshot, camera: THREE.PerspectiveCamera) {
    const time = this.clock.value;
    let lines = 0,
      count = 0;
    for (let index = 0; index < carveCount; index++) {
      const carve = this.carves[index],
        age = time - carve.time;
      if (age > 0.66) continue;
      const start = carve.start,
        end = carve.end;
      const vortex = carve.kind === 'vortex_burst';
      const beam = carve.kind === 'cutter_beam' || carve.kind === 'projectile_trail';
      const expansion = beam ? 1 : Math.min(1, 0.16 + age * 5);
      const strength = Math.max(0, 1 - age / 0.66);
      start.toArray(this.starts, count * 4);
      end.toArray(this.ends, count * 4);
      this.starts[count * 4 + 3] = carve.radius * expansion * Math.min(1, strength * 2.5);
      this.ends[count * 4 + 3] = carve.intensity * strength * (beam || vortex ? 1 : 0.36);
      count++;
      if ((!beam && !vortex) || age > 0.29) continue;
      const cutter = carve.kind === 'cutter_beam';
      // A camera-aligned ray projects to a single point. Give the visible trace a
      // short muzzle offset, leaving the simulation capsule on the actual path.
      const proximity = Math.max(0, 1 - start.distanceTo(camera.position) / 8);
      this.offset.set(0.24, -0.16, 0).applyQuaternion(camera.quaternion).multiplyScalar(proximity).add(start);
      this.beginning.setXYZW(lines, this.offset.x, this.offset.y, this.offset.z, vortex ? 0.29 : cutter ? 0.105 : 0.14);
      this.ending.setXYZW(lines, end.x, end.y, end.z, (1 - age / 0.29) * carve.intensity);
      this.parameters.setXY(lines++, 0, cutter || vortex ? 1 : 0);
    }
    for (let index = 0; index < snapshot.winches.length && lines < trailLimit; index++) {
      const cable = snapshot.winches[index];
      if (cable.snapped) continue;
      const a = cable.anchorA,
        b = cable.anchorB;
      this.beginning.setXYZW(lines, a[0], a[1], a[2], 0.155);
      this.ending.setXYZW(lines, b[0], b[1], b[2], 0.96);
      this.parameters.setXY(lines++, 1, cable.tension);
    }
    this.activeCount.value = count;
    this.trails.geometry.instanceCount = lines;
    if (lines) this.beginning.needsUpdate = this.ending.needsUpdate = this.parameters.needsUpdate = true;
    const age = time - this.flashTime;
    this.flash.intensity =
      480 * Math.exp(-age * 7) * THREE.MathUtils.smoothstep(this.flash.position.distanceTo(camera.position), 3.5, 7);
    this.fireballs.visible = age < 0.94;
    this.fragments.visible = time - this.lastBurst < 2.12;
    this.incandescent =
      this.fireballs.visible || this.fragments.visible || lines > 0 || time - this.launchTime.value < 0.09;
    this.rings.visible = time - this.lastWave < 0.53;
    const field = snapshot.vortex;
    this.field.value.z = 0;
    if (field.active) {
      const point = this.offset.fromArray(field.origin).applyMatrix4(camera.matrixWorldInverse);
      const distance = -point.z;
      if (distance > 3.5) {
        point.applyMatrix4(camera.projectionMatrix);
        const radius =
          (field.radius * (0.13 + 0.11 * field.charge) * camera.projectionMatrix.elements[5]) / (2 * distance);
        this.field.value.set(point.x * 0.5 + 0.5, point.y * 0.5 + 0.5, Math.min(radius, 0.46), distance);
        this.charge.value = field.charge;
      }
    }
  }

  draw(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, snapshot: RenderSnapshot) {
    this.updateFields(snapshot, camera);
    // Reflect across the street (y = 0). Layer one excludes the asphalt itself.
    this.mirror.position.copy(camera.position);
    this.mirror.position.y *= -1;
    this.mirror.rotation.set(-camera.rotation.x, camera.rotation.y, -camera.rotation.z, 'YXZ');
    this.mirror.projectionMatrix.copy(camera.projectionMatrix);
    this.mirror.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
    // The sun and its frustum are fixed. Update occluders at simulation rate.
    renderer.shadowMap.needsUpdate = this.shadowTick !== snapshot.tick;
    this.shadowTick = snapshot.tick;
    renderer.setRenderTarget(this.reflection);
    renderer.clear();
    renderer.render(scene, this.mirror);
    renderer.setRenderTarget(this.city);
    renderer.clear();
    renderer.render(scene, camera);
    // Shadow-map rendering leaves GL clear colour at opaque white. Explicitly
    // clear the premultiplied smoke target to transparent black every frame.
    renderer.setClearColor(0, 0);
    renderer.setRenderTarget(this.dust);
    renderer.clear();
    if (this.clock.value - this.lastPlume < 2.7) renderer.render(this.dustScene, camera);
    renderer.setRenderTarget(null);
  }

  dispose() {
    this.reflection.dispose();
    this.city.dispose();
    this.dust.dispose();
    this.density.dispose();
    this.rubble.dispose();
    this.relief.dispose();
    this.roughness.dispose();
  }
}
