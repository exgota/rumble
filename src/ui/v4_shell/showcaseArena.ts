import * as THREE from 'three';
import type { Impact } from '../v4_hud/throwArc';

/*
 * Stand-in world for the showcase: enough collision and effects to exercise the HUD.
 * The real simulation and renderer live elsewhere and replace this module at integration.
 */

const wall = 8.25;

export interface RayHit extends Impact {
  distance: number;
}

interface Box {
  minimum: THREE.Vector3;
  maximum: THREE.Vector3;
}

const box = (x: number, z: number, width: number, height: number, depth: number): Box => ({
  minimum: new THREE.Vector3(x - width / 2, 0, z - depth / 2),
  maximum: new THREE.Vector3(x + width / 2, height, z + depth / 2),
});

// The midground cable car and the parked Cybercab.
const solids = [box(1.6, -12.55, 2.3, 3, 6.2), box(3.05, -0.32, 1.85, 1.45, 4.3)];

/** Nearest static surface along a ray with a unit `direction`, within `reach` metres. */
export function castStreet(origin: THREE.Vector3, direction: THREE.Vector3, reach: number): RayHit | null {
  let best: RayHit | null = null;
  const consider = (distance: number, normal: THREE.Vector3) => {
    if (distance < 0 || distance > reach || (best && distance >= best.distance)) return;
    best = { distance, normal, point: origin.clone().addScaledVector(direction, distance) };
  };
  if (direction.y < 0) consider(-origin.y / direction.y, new THREE.Vector3(0, 1, 0));
  if (direction.x !== 0) {
    const side = Math.sign(direction.x);
    const distance = (side * wall - origin.x) / direction.x;
    if (origin.y + direction.y * distance < 11) consider(distance, new THREE.Vector3(-side, 0, 0));
  }
  for (const solid of solids) {
    let near = -Infinity;
    let far = Infinity;
    let face: 'x' | 'y' | 'z' = 'x';
    for (const axis of ['x', 'y', 'z'] as const) {
      const low = (solid.minimum[axis] - origin[axis]) / direction[axis];
      const high = (solid.maximum[axis] - origin[axis]) / direction[axis];
      if (Math.min(low, high) > near) {
        near = Math.min(low, high);
        face = axis;
      }
      far = Math.min(far, Math.max(low, high));
    }
    if (near > far || far < 0) continue;
    const normal = new THREE.Vector3();
    normal[face] = -Math.sign(direction[face]);
    consider(near, normal);
  }
  return best;
}

/** Upright capsule standing on `base`, the shot volume of a dummy. Returns the entry distance. */
export function castDummy(origin: THREE.Vector3, direction: THREE.Vector3, base: THREE.Vector3, reach: number) {
  const radius = 0.29;
  const segment = new THREE.Line3(
    base.clone().add(new THREE.Vector3(0, radius, 0)),
    base.clone().add(new THREE.Vector3(0, 1.85 - radius, 0)),
  );
  const onSegment = new THREE.Vector3();
  const onRay = new THREE.Vector3();
  const distanceSquared = new THREE.Ray(origin, direction).distanceSqToSegment(segment.start, segment.end, onRay, onSegment);
  if (distanceSquared > radius * radius) return null;
  const distance = onRay.distanceTo(origin) - Math.sqrt(radius * radius - distanceSquared);
  return distance <= reach ? Math.max(0, distance) : null;
}

/** Short-lived warm flashes, tracers and voxel debris. */
export function createEffects(scene: THREE.Object3D) {
  const cube = new THREE.BoxGeometry(1, 1, 1);
  const sphere = new THREE.IcosahedronGeometry(1, 2);
  let live: { mesh: THREE.Mesh; age: number; life: number; velocity?: THREE.Vector3; grow?: number; size: number }[] = [];

  function add(geometry: THREE.BufferGeometry, color: number, life: number, size: number, additive = false) {
    const material = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      depthWrite: !additive,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.scale.setScalar(size);
    scene.add(mesh);
    const effect = { mesh, age: 0, life, size } as (typeof live)[number];
    live.push(effect);
    return effect;
  }

  function beam(from: THREE.Vector3, to: THREE.Vector3, color: number, thickness: number, life: number) {
    const effect = add(cube, color, life, 1);
    effect.mesh.position.copy(from).add(to).multiplyScalar(0.5);
    effect.mesh.lookAt(to);
    effect.mesh.scale.set(thickness, thickness, from.distanceTo(to));
  }

  return {
    beam,
    explosion(point: THREE.Vector3, radius: number) {
      for (const [color, size, life] of [
        [0xfff2c4, 0.34, 0.16],
        [0xff9a2e, 0.5, 0.28],
        [0xc4ad94, 0.62, 0.55],
      ]) {
        const flash = add(sphere, color, life, size * radius * 0.4, color !== 0xc4ad94);
        flash.mesh.position.copy(point);
        flash.grow = radius * 2.1;
      }
      for (let chunk = 0; chunk < 26; chunk++) {
        const debris = add(cube, [0x4a4641, 0x8d7b68, 0xb06a44, 0xffa13a][chunk % 4], 0.9, 0.05 + (chunk % 3) * 0.035);
        debris.mesh.position.copy(point);
        const angle = chunk * 2.4;
        const spread = 1.5 + (chunk % 5) * 0.9;
        debris.velocity = new THREE.Vector3(Math.cos(angle) * spread, 1.5 + (chunk % 7) * 0.7, Math.sin(angle) * spread);
      }
    },
    tick(seconds: number) {
      live = live.filter((effect) => {
        effect.age += seconds;
        const { mesh } = effect;
        const material = mesh.material as THREE.MeshBasicMaterial;
        if (effect.age >= effect.life) {
          mesh.removeFromParent();
          material.dispose();
          return false;
        }
        const t = effect.age / effect.life;
        material.opacity = 1 - t * t;
        if (effect.grow) mesh.scale.setScalar(effect.size + effect.grow * (1 - (1 - t) ** 3) * 0.3);
        if (effect.velocity) {
          effect.velocity.y -= 9.81 * seconds;
          mesh.position.addScaledVector(effect.velocity, seconds);
          mesh.position.y = Math.max(0.03, mesh.position.y);
        }
        return true;
      });
    },
    clear() {
      for (const { mesh } of live) {
        mesh.removeFromParent();
        (mesh.material as THREE.Material).dispose();
      }
      live = [];
    },
  };
}
