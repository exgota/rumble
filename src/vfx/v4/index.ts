import * as THREE from 'three';
import type { SmokeCarveEvent, Vec3 } from '../../shared/contracts';
import { carveLimit, createMaterial } from './material';
export { blackbody } from './material';

export type Effect = 'crater' | 'breach' | 'collapse' | 'railSparks' | 'grappleSparks' | 'splinters';
const enum Kind { Fire, Dust, Wave, Spark, Wood }
const up: Vec3 = [0, 1, 0];
const bins = 256;

class Particle {
  kind = Kind.Fire;
  age = 0;
  life = 0;
  radius = 0;
  seed = 0;
  x = 0; y = 0; z = 0;
  vx = 0; vy = 0; vz = 0;
  offsetX = 0; offsetY = 0; offsetZ = 0;
  next = -1;
}

function attribute(count: number) {
  return new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4).setUsage(THREE.DynamicDrawUsage);
}

/** World coordinates in metres, Y up. Supply a camera with current world matrices. */
export class DestructionEffects {
  private readonly pool: Particle[];
  private readonly heads = new Int32Array(bins);
  private readonly geometry = new THREE.InstancedBufferGeometry();
  private readonly material = createMaterial();
  private readonly mesh = new THREE.Mesh(this.geometry, this.material);
  private readonly cable = new THREE.Mesh(
    new THREE.CylinderGeometry(.018, .018, 1, 6),
    new THREE.MeshBasicMaterial({ color: 0x604127 }),
  );
  private readonly axis = new THREE.Vector3();
  private readonly vertical = new THREE.Vector3(0, 1, 0);
  private readonly centerRadius: THREE.InstancedBufferAttribute;
  private readonly phase: THREE.InstancedBufferAttribute;
  private readonly motion: THREE.InstancedBufferAttribute;
  private readonly carveAge = new Float32Array(carveLimit);
  private readonly carveStrength = new Float32Array(carveLimit);
  private cursor = 0;
  private carveCursor = 0;
  private seed = 0;
  private disposed = false;

  constructor(scene: THREE.Scene, capacity = 1536, private readonly initialSeed = 8741) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new RangeError('Invalid particle capacity');
    this.pool = Array.from({ length: capacity }, () => new Particle());
    this.centerRadius = attribute(capacity);
    this.phase = attribute(capacity);
    this.motion = attribute(capacity);
    this.geometry.setAttribute('position', new THREE.Float32BufferAttribute([
      -1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0,
    ], 3));
    this.geometry.setIndex([0, 1, 2, 0, 2, 3]);
    this.geometry.setAttribute('centerRadius', this.centerRadius);
    this.geometry.setAttribute('phase', this.phase);
    this.geometry.setAttribute('motion', this.motion);
    this.mesh.frustumCulled = false;
    this.reset();
    scene.add(this.mesh, this.cable);
  }

  get activeCount() { return this.geometry.instanceCount; }

  private random() {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  emit(effect: Effect, origin: Vec3, direction: Vec3 = up, scale = 1) {
    if (this.disposed || !(scale > 0)) return;
    const length = Math.sqrt(direction[0] ** 2 + direction[1] ** 2 + direction[2] ** 2) || 1;
    const dx = direction[0] / length, dy = direction[1] / length, dz = direction[2] / length;
    const breach = effect === 'breach';
    const collapse = effect === 'collapse';
    const blast = breach || effect === 'crater';
    const fireCount = blast ? 29 : 0;
    const dustCount = collapse ? 72 : blast ? 26 : 0;
    const woodCount = collapse ? 65 : blast || effect === 'splinters' ? 36 : 0;
    const sparkCount = blast ? 66 : effect === 'railSparks' ? 13 : effect === 'grappleSparks' ? 23 : 0;
    const size = scale * (breach ? .75 : 1);
    const total = fireCount + dustCount + woodCount + sparkCount + Number(blast);
    for (let i = 0; i < total; i++) {
      const p = this.pool[this.cursor];
      this.cursor = (this.cursor + 1) % this.pool.length;
      const angle = this.random() * 2 * Math.PI;
      const speed = .24 + .76 * this.random();
      const x = Math.cos(angle) * speed, z = Math.sin(angle) * speed;
      const push = breach ? 4.4 + speed * 6 : 0;
      p.seed = this.random();
      p.x = origin[0]; p.y = origin[1]; p.z = origin[2];
      p.age = 0;
      if (i < fireCount) {
        p.kind = Kind.Fire;
        const jet = breach ? 2 + speed * speed * 24 : 0;
        p.vx = (x * 6.3 + dx * jet) * size;
        p.vy = (1.4 + this.random() * (breach ? 3 : 6) + dy * jet) * size;
        p.vz = (z * 6.3 + dz * jet) * size;
        p.radius = (1.32 + 1.38 * this.random()) * size * (breach ? 1.15 - .54 * speed : 1);
        p.life = 2.61 + this.random() * 1.41;
        p.age = -this.random() * .042;
      } else if (i < fireCount + dustCount) {
        p.kind = Kind.Dust;
        p.age = -this.random() * (collapse ? .75 : .14);
        if (collapse) p.x += (this.random() - .5) * 7 * size;
        p.vx = (x * (collapse ? 9 : 12) + dx * push * .71) * size;
        p.vy = (.32 + this.random() ** 2 * (collapse ? 9 : 2.2) + dy * push * .71) * size;
        p.vz = (z * (collapse ? 9 : 12) + dz * push * .71) * size;
        p.radius = (.92 + this.random() * (collapse ? 2.78 : 1.43)) * size;
        p.life = (collapse ? 4 : 2) + this.random() * 1.42;
      } else if (i < fireCount + dustCount + woodCount + sparkCount) {
        const wood = i < fireCount + dustCount + woodCount;
        const bias = blast ? push : collapse ? 0 : 6;
        const spread = wood ? 6 : blast ? 18 : 4;
        p.kind = wood ? Kind.Wood : Kind.Spark;
        p.vx = (x * spread + dx * bias) * size;
        p.vy = (this.random() * spread + dy * bias) * size;
        p.vz = (z * spread + dz * bias) * size;
        p.life = wood ? .65 + this.random() * .94 : .15 + this.random() * .36;
        p.radius = (wood ? .05 + .156 * this.random() : .08 + .24 * this.random()) * size;
        if (collapse) {
          p.x += (this.random() - .5) * 7 * size;
          p.y += this.random() * 4 * size;
        }
      } else {
        p.kind = Kind.Wave;
        p.y += .11;
        p.vx = breach ? dx : 0; p.vy = breach && (dx || dy || dz) ? dy : 1; p.vz = breach ? dz : 0;
        p.life = .37;
        p.radius = 10.5 * size;
      }
    }
  }

  /** Fade a capsule through soot and dust. Pass once per simulation event. */
  carve(event: Pick<SmokeCarveEvent, 'start' | 'end' | 'radius' | 'intensity'>) {
    if (this.disposed || event.radius <= 0) return;
    const index = this.carveCursor;
    this.carveCursor = (index + 1) % carveLimit;
    const { starts, ends, carveCount } = this.material.uniforms;
    starts.value.set(event.start, index * 4);
    ends.value.set(event.end, index * 4);
    starts.value[index * 4 + 3] = event.radius;
    this.carveStrength[index] = Math.max(0, Math.min(1, event.intensity));
    this.carveAge[index] = 0;
    carveCount.value = Math.max(carveCount.value, index + 1);
  }

  /** Omit either endpoint on release. The hand position follows the left wrist. */
  setGrapple(hand?: Vec3, anchor?: Vec3) {
    this.cable.visible = false;
    if (this.disposed || !hand || !anchor) return;
    this.axis.set(anchor[0] - hand[0], anchor[1] - hand[1], anchor[2] - hand[2]);
    const length = this.axis.length();
    if (length < .001) return;
    this.cable.position.fromArray(hand).addScaledVector(this.axis, .5);
    this.cable.scale.y = length;
    this.cable.quaternion.setFromUnitVectors(this.vertical, this.axis.normalize());
    this.cable.visible = true;
  }

  update(seconds: number, camera: THREE.Camera) {
    if (this.disposed) return;
    const { ends, carveCount } = this.material.uniforms;
    let carving = false;
    for (let i = 0; i < carveCount.value; i++) {
      this.carveAge[i] += seconds;
      const strength = this.carveStrength[i] * (1 - THREE.MathUtils.smoothstep(this.carveAge[i], .09, .69));
      ends.value[i * 4 + 3] = strength;
      if (strength > 0) carving = true;
    }
    if (!carving) this.carveCursor = carveCount.value = 0;

    // Fixed storage depth bins give back-to-front transparency without sorting
    // objects or allocating a new instance buffer for each frame.
    this.heads.fill(-1);
    const matrix = camera.matrixWorldInverse.elements;
    for (let i = 0; i < this.pool.length; i++) {
      const p = this.pool[i];
      if (!p.life) continue;
      const age = p.age += seconds;
      if (age >= p.life) { p.life = 0; continue; }
      if (age < 0) continue;
      const plume = p.kind <= Kind.Dust;
      const drag = p.kind === Kind.Fire ? 3.6 : 2.61;
      const travel = p.kind === Kind.Wave ? 0 : plume ? (1 - Math.exp(-drag * age)) / drag : age;
      p.offsetX = p.x + p.vx * travel + (plume ? .49 * age : 0);
      p.offsetY = p.y + p.vy * travel + (plume ? age * (p.kind === Kind.Fire ? 1.14 : .39)
        : p.kind === Kind.Wave ? 0 : -4.905 * age * age);
      p.offsetZ = p.z + p.vz * travel;
      const depth = -(matrix[2] * p.offsetX + matrix[6] * p.offsetY + matrix[10] * p.offsetZ + matrix[14]);
      const bin = Math.min(bins - 1, Math.max(0, Math.floor(depth * 4)));
      p.next = this.heads[bin];
      this.heads[bin] = i;
    }
    let count = 0;
    for (let bin = bins - 1; bin >= 0; bin--) {
      for (let i = this.heads[bin]; i !== -1; i = this.pool[i].next) {
        const p = this.pool[i];
        const life = p.age / p.life;
        let opacity = 1 - THREE.MathUtils.smoothstep(life, .49, 1);
        let radius = p.radius;
        if (p.kind <= Kind.Dust) {
          const dust = p.kind === Kind.Dust;
          radius *= (.14 + .84 * (1 - Math.exp(-p.age * (dust ? 3.1 : 12))) + .46 * life);
          opacity *= Math.min(1, p.age * (dust ? 4.6 : 90)) * (dust ? .66 : .94);
        } else if (p.kind === Kind.Wave) {
          radius *= 1 - (1 - life) ** 2;
          opacity *= .63 * (1 - life);
        }
        this.centerRadius.setXYZW(count, p.offsetX, p.offsetY, p.offsetZ, radius);
        this.phase.setXYZW(count, p.kind, p.age, life, opacity);
        this.motion.setXYZW(count, p.vx, p.kind === Kind.Wave ? p.vy : p.vy - 9.81 * p.age, p.vz, p.seed);
        count++;
      }
    }
    this.geometry.instanceCount = count;
    this.mesh.visible = count > 0;
    if (count) this.centerRadius.needsUpdate = this.phase.needsUpdate = this.motion.needsUpdate = true;
  }

  reset() {
    this.seed = this.initialSeed;
    this.cursor = this.carveCursor = 0;
    this.geometry.instanceCount = this.material.uniforms.carveCount.value = 0;
    this.mesh.visible = this.cable.visible = false;
    for (let i = 0; i < this.pool.length; i++) this.pool[i].life = 0;
  }

  dispose() {
    if (this.disposed) return;
    this.reset();
    this.disposed = true;
    this.mesh.removeFromParent();
    this.cable.removeFromParent();
    this.geometry.dispose();
    this.material.uniforms.turbulence.value.dispose();
    this.material.uniforms.radiance.value.dispose();
    this.material.dispose();
    this.cable.geometry.dispose();
    this.cable.material.dispose();
  }
}
