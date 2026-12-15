import * as THREE from 'three';
import { buildHybridIII, type DummyStyle, type Livery } from './hybridIII';
import { loadRiggedSkin, type RiggedSkin } from './riggedModel';

export type MotionState = 'lobby_limp' | 'lobby_queue_shudder' | 'lobby_drop_in' | 'combat_active';
export interface PerformanceInput {
  speed?: number;
  grappling?: boolean;
  knockedOut?: boolean;
  // Height in the presentation anchor's local space. Never queries or modifies collision shapes.
  surface?: (x: number, z: number) => number;
  /** Knockout launch velocity in the anchor's local space, read on the frame the joints release. */
  impulse?: THREE.Vector3;
}

const { sin, cos, PI } = Math;
const smooth = THREE.MathUtils.smoothstep;
const mix = THREE.MathUtils.lerp;
/** Seconds after match found: off the hood, up, around, two or three steps, into the head. */
export const dropTimeline = { slide: [0.05, 0.62], rise: [0.62, 1.35], turn: [1.1, 1.95], walk: [1.6, 2.85] } as const;
export const dropDuration = 3.25;

export class ActiveRagdoll {
  readonly body;
  private state: MotionState = 'lobby_limp';
  private elapsed = 0;
  private clock = 0;
  private stride = 0;
  private swingTime = -1;
  private launchTime = 0.35;
  private speed = 0;
  private velocities = new Map<THREE.Group, THREE.Vector3>();
  private release?: ReturnType<ActiveRagdoll['releaseJoints']>;
  private skin?: RiggedSkin;

  constructor(
    private livery: Livery = 'player',
    style: DummyStyle = 'smooth',
  ) {
    this.body = buildHybridIII(livery, style);
    this.pose(0, {}, true);
  }

  /** Replaces the built-in sculpt with a rigged `.glb` while keeping the same motion. */
  async useModel(url: string) {
    this.skin?.dispose();
    this.skin = await loadRiggedSkin(this.body, url, this.livery);
  }

  /** True once an imported `.glb` has replaced the sculpt. */
  get rigged() {
    return !!this.skin;
  }

  get motion() {
    return this.state;
  }
  get flailing() {
    return this.launchTime < 0.35;
  }
  get time() {
    return this.elapsed;
  }

  setMotion(state: MotionState, snap = false) {
    this.state = state;
    this.elapsed = this.stride = this.speed = 0;
    this.swingTime = -1;
    this.launchTime = 0.35;
    this.release = undefined;
    this.body.pelvis.position.set(0, 0, 0);
    if (snap) this.pose(0, {}, true);
    this.skin?.sync();
  }

  launch() {
    if (!this.flailing) this.launchTime = 0;
  }

  update(seconds: number, input: PerformanceInput = {}) {
    // Substep the spring torque and loose joint solver independently of the game tick.
    for (let remaining = seconds; remaining > 1e-8; ) {
      const step = Math.min(remaining, 1 / 120);
      this.elapsed += step;
      this.clock += step;
      if (this.state === 'combat_active' && input.knockedOut) {
        this.release ??= this.releaseJoints(input.impulse);
        this.release(step, input.surface ?? (() => 0));
      } else {
        const respawn = !!this.release;
        if (respawn) this.body.pelvis.position.set(0, 0, 0);
        this.release = undefined;
        this.pose(step, input, respawn);
      }
      remaining -= step;
    }
    this.skin?.sync();
  }

  private pose(step: number, input: PerformanceInput, snap: boolean) {
    const { pelvis, torso, neck, head, limbs } = this.body;
    const combat = this.state === 'combat_active';
    const drop = this.state === 'lobby_drop_in';
    const time = this.elapsed;
    const [walkStart, walkEnd] = dropTimeline.walk;
    const awake = combat ? 1 : drop ? smooth(time, ...dropTimeline.rise) : 0;
    const impact = drop ? smooth(time, 0.28, 0.6) * (1 - smooth(time, 0.68, 1.3)) : 0;
    // Kick the hanging leg forward before contact, then tuck it under the rising pelvis.
    const kick = drop ? smooth(time, 0.18, 0.44) * (1 - smooth(time, 0.8, 1.28)) : 0;
    // Clumsy get-up: arms windmill and knees paddle before balance returns.
    const scramble = drop ? smooth(time, 0.62, 0.84) * (1 - smooth(time, 1.28, 1.66)) : 0;
    const jolt =
      this.state === 'lobby_queue_shudder'
        ? sin(time * 43) * (0.28 * Math.exp(-time * 3.2) + 0.055 * Math.exp(-((time % 3.2) * 6)))
        : drop
          ? sin(time * 46) * 0.16 * (1 - smooth(time, 0, 0.34))
          : 0;
    const speed = combat
      ? Math.max(0, input.speed ?? 0)
      : drop
        ? 6 * smooth(time, walkStart, walkStart + 0.3) * (1 - smooth(time, walkEnd - 0.1, walkEnd + 0.25))
        : 0;
    const drive = Math.min(1, speed / 6);
    const swing = combat && !!input.grappling;
    this.swingTime = swing ? Math.max(0, this.swingTime) + step : -1;
    const airSteps = swing ? Math.min(0.6, this.swingTime) * 5 * PI : 0;
    if (!swing && !(drop && time < walkStart)) this.stride += (drop ? (3 * PI) / (walkEnd - walkStart) : 11 + 5 * drive) * step;
    const phase = this.stride + airSteps;
    const run = swing ? 1 - smooth(this.swingTime, 0.6, 0.72) : drive;
    const flail = this.flailing ? sin((PI * this.launchTime) / 0.35) : 0;
    this.launchTime = Math.min(0.35, this.launchTime + step);
    const spring = (node: THREE.Group, x: number, y = 0, z = 0, frequency = 32, damping = 0.74) => {
      if (!this.velocities.has(node)) this.velocities.set(node, new THREE.Vector3());
      const velocity = this.velocities.get(node)!;
      if (snap) {
        velocity.set(0, 0, 0);
        node.rotation.set(x, y, z);
        return;
      }
      for (const axis of ['x', 'y', 'z'] as const) {
        const goal = axis === 'x' ? x : axis === 'y' ? y : z;
        const torque = frequency ** 2 * (goal - node.rotation[axis]) - 2 * damping * frequency * velocity[axis];
        velocity[axis] += torque * step;
        node.rotation[axis] += velocity[axis] * step;
      }
    };
    if (this.speed - speed > 3) this.velocities.get(neck)!.x += 13;
    this.speed = speed;
    pelvis.position.y = mix(0, 0.963 + 0.041 * run * sin(2 * phase), awake) - impact * 0.03 + jolt * 0.033;
    spring(pelvis, 0, 0, -0.12 * (1 - awake) + impact * 0.58 + run * 0.045 * sin(phase));
    spring(
      torso,
      mix(-0.9104, 0.11 * run, awake) + impact * 0.62 + jolt,
      run * 0.1 * cos(phase) - 0.999 * (1 - awake),
      0.275 * (1 - awake) - impact * 0.48,
    );
    spring(
      neck,
      mix(-0.472, -0.05 + run * 0.12 * sin(phase * 2), awake) - jolt * 2,
      0.85 * (1 - awake),
      0.295 * (1 - awake),
      15,
      0.39,
    );
    spring(head, -0.333 * (1 - awake) + flail * 0.33, 0.05 * (1 - awake), 0.139 * (1 - awake) + run * 0.09 * sin(phase), 20, 0.5);

    for (const { side, shoulder, elbow, wrist, hip, knee, ankle } of limbs) {
      const near = side < 0;
      const pump = sin(phase) * side * run;
      const sway = sin(this.clock * 1.8 + side) * 0.045;
      const windmill = scramble * sin(time * 15 + side * 1.7);
      const scissor = flail * side * sin(time * 39);
      const reach = swing ? (near ? -2.68 : -1.3 + 1.6 * cos(this.swingTime * 9)) : pump * 1.22;
      spring(
        shoulder,
        mix(near ? 0.792 : 1.109, reach, awake) + jolt + impact * 1.3 + windmill * 1.3,
        (near ? 0.099 : -0.057) * (1 - awake),
        side * (mix(near ? 1.432 : 0.392, 0.12 + run * 0.79, awake) + flail * 1.13 + impact * 0.85 + scramble * 0.7),
      );
      spring(
        elbow,
        mix(near ? -0.238 + sway : 0.058, -0.13 - run * 1.05 + 0.52 * pump, awake) - jolt * 2 - impact - scramble * 0.5,
        (near ? -0.021 : -0.079) * (1 - awake),
        (near ? 0.167 : -0.299) * (1 - awake),
      );
      spring(wrist, mix(near ? 0.24 + sway : -0.28, -0.17 + pump * 0.36, awake), 0, side * flail);
      spring(
        hip,
        mix(near ? -0.82 : -1.745, -0.13 * run - pump * 1.15, awake) -
          (near ? kick * 1.46 : impact * 0.65) +
          scissor +
          scramble * 0.4 * sin(time * 17 + side),
        side * mix(near ? 0.27 : 0.08, 0.045, awake),
        side * (mix(near ? 1.022 : 0.4, 0.06, awake) + flail * 0.56 + (near ? -kick * 0.48 : impact * 0.36)),
      );
      spring(
        knee,
        mix(near ? 0.67 : 0.665, 0.075 + run * (0.64 + 0.57 * side * cos(phase)), awake) +
          impact * (near ? 0.18 : 1.37) +
          flail * 0.54,
        0,
        near ? 0.719 * (1 - awake) * (1 - kick) : 0,
      );
      spring(ankle, mix(near ? 0.76 + sway - kick : 0.27, -0.085 + pump * 0.34, awake) + jolt, 0, side * 0.13);
    }
  }

  // Position-based loose chains. The pelvis falls freely. Each successive socket follows
  // its parent while its tip keeps its momentum, constrained by length and floor contact.
  private releaseJoints(impulse?: THREE.Vector3) {
    const { root, pelvis, torso, neck, head, limbs } = this.body;
    root.updateWorldMatrix(true, true);
    const chains = [
      [torso, 0.477],
      [neck, 0.096],
      [head, 0.17],
      ...limbs.flatMap(({ shoulder, elbow, wrist, hip, knee, ankle }) => [
        [shoulder, -0.301],
        [elbow, -0.268],
        [wrist, -0.145],
        [hip, -0.411],
        [knee, -0.389],
        [ankle, -0.11],
      ]),
    ] as [THREE.Group, number][];
    const frame = root.getWorldQuaternion(new THREE.Quaternion());
    const segments = chains.map(([node, length]) => {
      const axis = new THREE.Vector3(0, Math.sign(length), 0);
      const tip = root.worldToLocal(node.localToWorld(axis.clone().multiplyScalar(Math.abs(length))));
      axis.applyQuaternion(node.quaternion);
      const spin = this.velocities.get(node)!.clone().multiplyScalar(0.05);
      if (impulse) spin.addScaledVector(impulse, 0.8);
      return { node, axis, length: Math.abs(length), tip, velocity: spin, initial: node.quaternion.clone() };
    });
    const fall = impulse?.clone() ?? new THREE.Vector3(0.26, 0.35, -0.6);
    const anchor = new THREE.Vector3(),
      direction = new THREE.Vector3(),
      previous = new THREE.Vector3();
    const inverse = new THREE.Quaternion(),
      rotation = new THREE.Quaternion();
    const advance = (
      point: THREE.Vector3,
      velocity: THREE.Vector3,
      radius: number,
      step: number,
      surface: NonNullable<PerformanceInput['surface']>,
    ) => {
      velocity.y -= step * 9.81;
      point.addScaledVector(velocity, step);
      const height = surface(point.x, point.z) + radius;
      if (point.y < height) {
        point.y = height;
        velocity.multiplyScalar(0.83);
        velocity.y = Math.abs(velocity.y) * 0.26;
      }
    };
    return (step: number, surface: NonNullable<PerformanceInput['surface']>) => {
      advance(pelvis.position, fall, 0.135, step, surface);
      pelvis.rotation.x = Math.max(-1.33, pelvis.rotation.x - step * 2.7);
      for (const { node, axis, length, tip, velocity, initial } of segments) {
        previous.copy(tip);
        advance(tip, velocity, node === head ? 0.123 : 0.067, step, surface);
        root.worldToLocal(node.getWorldPosition(anchor));
        direction.subVectors(tip, anchor).normalize();
        tip.copy(anchor).addScaledVector(direction, length);
        velocity
          .subVectors(tip, previous)
          .multiplyScalar(0.992 / step)
          .clampLength(0, 8);
        node.parent!.getWorldQuaternion(inverse).invert().multiply(frame);
        direction.applyQuaternion(inverse);
        rotation.setFromUnitVectors(axis, direction);
        node.quaternion.copy(rotation).multiply(initial);
      }
    };
  }
}
