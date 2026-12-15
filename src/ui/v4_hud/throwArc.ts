import * as THREE from 'three';

export interface Impact {
  point: THREE.Vector3;
  normal: THREE.Vector3;
}
/** Returns where the segment from `from` to `to` first meets the world, or null. */
export type Collide = (from: THREE.Vector3, to: THREE.Vector3) => Impact | null;

export interface ThrowPath {
  /** Positions every `step` seconds, ending on the impact point. */
  points: THREE.Vector3[];
  step: number;
  impact: Impact | null;
}

const gravity = 9.81;

/** Shared by the preview and the thrown charge, so the charge lands where the arc said. */
export function predictThrow(origin: THREE.Vector3, velocity: THREE.Vector3, collide: Collide, step = 1 / 60, limit = 3): ThrowPath {
  const points = [origin.clone()];
  for (let time = step; time <= limit; time += step) {
    const next = origin.clone().addScaledVector(velocity, time);
    next.y -= (gravity * time * time) / 2;
    const impact = collide(points[points.length - 1], next);
    if (impact) {
      points.push(impact.point.clone());
      return { points, step, impact };
    }
    points.push(next);
  }
  return { points, step, impact: null };
}

const dash = 0.2;
const gap = 0.13;
const maximum = 96;

/** Dashed amber trajectory with a landing ring. No hand, no throwing animation. */
export function createThrowArc(camera: THREE.Camera) {
  const group = new THREE.Group();
  group.name = 'throwArc';
  group.visible = false;
  const box = new THREE.BoxGeometry(1, 1, 1);
  const amber = new THREE.MeshBasicMaterial({ color: 0xffb11f, toneMapped: false, fog: false });
  const keyline = new THREE.MeshBasicMaterial({ color: 0x16181d, side: THREE.BackSide, fog: false });
  const fill = new THREE.InstancedMesh(box, amber, maximum);
  const edge = new THREE.InstancedMesh(box, keyline, maximum);
  fill.frustumCulled = edge.frustumCulled = false;
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.24, 0.32, 40), new THREE.MeshBasicMaterial({ color: 0xffb11f, side: THREE.DoubleSide, fog: false }));
  const dot = new THREE.Mesh(new THREE.CircleGeometry(0.07, 24), ring.material);
  const landing = new THREE.Group();
  landing.add(ring, dot);
  group.add(edge, fill, landing);

  let path: ThrowPath | null = null;
  let phase = 0;
  const transform = new THREE.Object3D();
  const from = new THREE.Vector3();
  const to = new THREE.Vector3();

  function layout() {
    if (!path) return;
    const lengths = [0];
    for (let index = 1; index < path.points.length; index++)
      lengths.push(lengths[index - 1] + path.points[index].distanceTo(path.points[index - 1]));
    const total = lengths[lengths.length - 1];
    let cursor = 0;
    const at = (distance: number, target: THREE.Vector3) => {
      while (cursor < lengths.length - 2 && lengths[cursor + 1] < distance) cursor++;
      while (cursor > 0 && lengths[cursor] > distance) cursor--;
      const span = lengths[cursor + 1] - lengths[cursor] || 1;
      return target.lerpVectors(path!.points[cursor], path!.points[cursor + 1], (distance - lengths[cursor]) / span);
    };
    let count = 0;
    // Skip the first stretch so the dashes never cover the reticle or the weapon.
    for (let start = 0.9 + (phase % (dash + gap)); start < total && count < maximum; start += dash + gap) {
      at(start, from);
      at(Math.min(total, start + dash), to);
      const length = from.distanceTo(to);
      if (length < 0.02) continue;
      transform.position.copy(from).add(to).multiplyScalar(0.5);
      transform.lookAt(to);
      // Width grows with distance so the near end is as fine as the far end.
      const width = THREE.MathUtils.clamp(transform.position.distanceTo(camera.position) * 0.006, 0.004, 0.07);
      transform.scale.set(width, width, length);
      transform.updateMatrix();
      fill.setMatrixAt(count, transform.matrix);
      transform.scale.set(width * 1.9, width * 1.9, length + width);
      transform.updateMatrix();
      edge.setMatrixAt(count, transform.matrix);
      count++;
    }
    fill.count = edge.count = count;
    fill.instanceMatrix.needsUpdate = edge.instanceMatrix.needsUpdate = true;
  }

  return {
    group,
    show(next: ThrowPath) {
      path = next;
      group.visible = true;
      landing.visible = !!next.impact;
      if (next.impact) {
        landing.position.copy(next.impact.point).addScaledVector(next.impact.normal, 0.03);
        landing.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), next.impact.normal);
        // Keep the ring a marker: a throw into something close would otherwise fill the screen.
        landing.scale.setScalar(THREE.MathUtils.clamp(next.impact.point.distanceTo(camera.position) / 8, 0.25, 1.4));
      }
      layout();
    },
    hide() {
      path = null;
      group.visible = false;
    },
    tick(seconds: number) {
      phase += seconds * 0.7;
      layout();
    },
    dispose() {
      group.removeFromParent();
      box.dispose();
      ring.geometry.dispose();
      dot.geometry.dispose();
      amber.dispose();
      keyline.dispose();
      (ring.material as THREE.Material).dispose();
    },
  };
}
