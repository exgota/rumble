import * as THREE from 'three';
import { ActiveRagdoll, dropDuration, dropTimeline } from '../../character/v4/activeRagdoll';
import { setDummyOpacity, type DummyStyle } from '../../character/v4/hybridIII';
import { buildCableCar, buildCybercab, buildLobbyProp } from './lobbyVehicles';

export const trackCenter = 1.6;
export const eyeHeight = 1.62;
const { smoothstep, lerp } = THREE.MathUtils;
const idlePosition = new THREE.Vector3(0, 1.06, 4.87);
const idleFocus = new THREE.Vector3(1.48, 1.32, 0);
const seated = new THREE.Vector3(-0.552, 1.197, 0.804);
const landed = new THREE.Vector3(-1.63, 0.19, 1.16);
const turnShift = 1.34;
const walkDistance = 1.87;

/** Camera beats in seconds after match found: idle, swing wide, over the shoulder, past the crown, eyes. */
const beats = [0, 1.3, 2.35, 2.82, dropDuration];

/** Cubic Hermite through timed keys. Zero velocity at both ends, continuous everywhere: no cuts. */
function spline(time: number, keys: THREE.Vector3[], target: THREE.Vector3) {
  let index = 0;
  while (index < beats.length - 2 && time > beats[index + 1]) index++;
  const width = beats[index + 1] - beats[index];
  const t = THREE.MathUtils.clamp((time - beats[index]) / width, 0, 1);
  const t2 = t * t;
  const t3 = t2 * t;
  const tangent = (key: number, axis: 'x' | 'y' | 'z') =>
    key === 0 || key === beats.length - 1 ? 0 : (keys[key + 1][axis] - keys[key - 1][axis]) / (beats[key + 1] - beats[key - 1]);
  for (const axis of ['x', 'y', 'z'] as const) {
    target[axis] =
      (2 * t3 - 3 * t2 + 1) * keys[index][axis] +
      (t3 - 2 * t2 + t) * width * tangent(index, axis) +
      (-2 * t3 + 3 * t2) * keys[index + 1][axis] +
      (t3 - t2) * width * tangent(index + 1, axis);
  }
  return target;
}

export interface LobbyEvents {
  onGhostPass?: () => void;
  onFirstPerson?: () => void;
}

export interface LobbyOptions {
  style?: DummyStyle;
  /** Rigged `.glb` that replaces the built-in dummy sculpt. */
  modelUrl?: string;
}

// Coordinates are in the road's frame. Camera, vehicles and actor share one parent.
export class LobbyChoreography {
  readonly scene = new THREE.Group();
  readonly actor: ActiveRagdoll;
  readonly cab = buildCybercab();
  readonly cableCar = buildCableCar();
  readonly ghost = buildCableCar();
  readonly prop = buildLobbyProp();
  /** Vertical field of view of the menu shot and of first-person play, in degrees. */
  lobbyFieldOfView = 37;
  gameplayFieldOfView = 68;
  reducedMotion = false;
  private time = 0;
  private nextPass = this.interval();
  private passing = -1;
  private spawned = false;
  private positionKeys = beats.map(() => new THREE.Vector3());
  private targetKeys = beats.map(() => new THREE.Vector3());
  private anchor = new THREE.Vector3();
  private look = new THREE.Vector3();
  private head = new THREE.Vector3();
  private sole = new THREE.Vector3();

  constructor(
    readonly camera: THREE.PerspectiveCamera,
    private events: LobbyEvents = {},
    options: LobbyOptions = {},
  ) {
    this.actor = new ActiveRagdoll('player', options.style);
    if (options.modelUrl) {
      this.actor.useModel(options.modelUrl).catch((error) => console.warn('Rigged model rejected:', error.message));
    }
    this.scene.add(this.cab, this.cableCar, this.ghost, this.prop, this.actor.body.root);
    this.cab.position.set(3.05, 0, -0.32);
    this.cab.rotation.y = 0.08;
    this.cableCar.position.set(trackCenter, 0, -12.55);
    this.ghost.visible = false;
    this.ghost.material.transparent = true;
    this.prop.position
      .set(-1.436, 0.02, 0.557)
      .applyAxisAngle(THREE.Object3D.DEFAULT_UP, this.cab.rotation.y)
      .add(this.cab.position);
    this.prop.rotation.z = -0.29;
    this.prop.rotation.x = 0.15;
    this.update(0);
  }

  get arrived() {
    return this.spawned;
  }

  /** Where the take ends: the frozen first-person spawn, facing downhill (-Z). */
  spawnEye(target = new THREE.Vector3()) {
    target.copy(landed).applyAxisAngle(THREE.Object3D.DEFAULT_UP, this.cab.rotation.y).add(this.cab.position);
    target.x -= turnShift;
    target.z -= walkDistance;
    target.y = eyeHeight;
    return target;
  }

  /** How far the lower boot reaches under the road, in metres. */
  private bootPenetrationDepth() {
    this.scene.updateWorldMatrix(true, false);
    this.actor.body.root.updateWorldMatrix(false, true);
    let lowest = 0;
    for (const { ankle } of this.actor.body.limbs) {
      for (const z of [-0.05, 0.182]) {
        ankle.localToWorld(this.sole.set(0, -0.111, z));
        lowest = Math.min(lowest, this.scene.worldToLocal(this.sole).y);
      }
    }
    return -lowest;
  }

  private interval() {
    return 35 + Math.random() * 25;
  }

  queue(active: boolean) {
    if (!this.spawned && this.actor.motion !== 'lobby_drop_in')
      this.actor.setMotion(active ? 'lobby_queue_shudder' : 'lobby_limp');
  }

  matchFound() {
    if (!this.spawned && this.actor.motion !== 'lobby_drop_in') this.actor.setMotion('lobby_drop_in');
  }

  reset() {
    this.spawned = false;
    this.actor.body.root.visible = true;
    setDummyOpacity(this.actor.body.root, 1);
    this.actor.setMotion('lobby_limp', true);
    this.camera.fov = this.lobbyFieldOfView;
    this.camera.updateProjectionMatrix();
    this.update(0);
  }

  dispose() {
    this.scene.removeFromParent();
    this.scene.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        object.geometry.dispose();
        object.material.dispose();
      }
    });
  }

  startGhostPass() {
    if (this.passing >= 0) return;
    this.passing = 0;
    this.nextPass = this.time + this.interval();
    this.events.onGhostPass?.();
  }

  /** The ambient cars keep moving after the take so the street never freezes into a still. */
  updateTraffic(seconds: number) {
    this.time += seconds;
    if (this.time >= this.nextPass && !this.spawned) this.startGhostPass();
    if (this.passing >= 0) {
      this.passing += seconds;
      const t = this.passing / 12;
      this.ghost.visible = t < 1;
      this.ghost.position.set(-trackCenter, 0, 8 - 69 * t - 34 * t * t);
      this.ghost.material.opacity = 1 - smoothstep(t, 0.54, 1);
      if (t >= 1) this.passing = -1;
    }
  }

  update(seconds: number) {
    this.updateTraffic(seconds);
    if (this.spawned) return;
    const { camera, actor } = this;
    actor.update(seconds);
    const root = actor.body.root;
    const time = actor.motion === 'lobby_drop_in' ? actor.time : 0;
    const slide = smoothstep(time, ...dropTimeline.slide);
    const rise = smoothstep(time, ...dropTimeline.rise);
    const turn = smoothstep(time, ...dropTimeline.turn);
    const walk = smoothstep(time, ...dropTimeline.walk);
    root.position.lerpVectors(seated, landed, slide);
    root.position.y += 0.34 * Math.sin(slide * Math.PI) - landed.y * rise;
    root.position.applyAxisAngle(THREE.Object3D.DEFAULT_UP, this.cab.rotation.y).add(this.cab.position);
    root.position.x -= turnShift * turn;
    root.position.z -= walk * walkDistance;
    root.rotation.y = lerp(this.cab.rotation.y - 0.08, -Math.PI, turn);
    // The loose get-up can swing a boot low, and the road always wins.
    root.position.y += this.bootPenetrationDepth();
    const slip = smoothstep(time, 0.03, 0.5);
    this.prop.rotation.z = lerp(-0.29, -0.16, slip);
    this.prop.rotation.x = lerp(0.15, -1.48, slip);
    this.prop.position.y = lerp(0.02, 0.09, slip);

    this.anchor.set(root.position.x, 0, root.position.z);
    const [start, wide, shoulder, crown, eye] = this.positionKeys;
    const [focus, body, near, far, level] = this.targetKeys;
    const portrait = Math.max(0, 1 - camera.aspect / 1.58);
    start.copy(idlePosition);
    start.z += 1.6 * portrait;
    start.x += 0.95 * portrait;
    if (!this.reducedMotion) {
      start.x += Math.sin(this.time * 0.35) * 0.024;
      start.y += Math.sin(this.time * 0.61) * 0.009;
    }
    focus.copy(idleFocus);
    focus.x += 1.79 * portrait;
    // Swing wide of the fallen dummy, rise behind its right shoulder, then dive over the crown.
    wide.copy(this.anchor).add({ x: -1.15, y: 1.78, z: 2.55 });
    shoulder.copy(this.anchor).add({ x: 0.52, y: 2.02, z: 1.42 });
    crown.copy(this.anchor).add({ x: 0.1, y: 1.97, z: 0.56 });
    eye.copy(this.anchor).add({ x: 0, y: eyeHeight, z: 0 });
    body.copy(this.anchor).add({ x: 0.1, y: 0.9, z: 0 });
    near.copy(this.anchor).add({ x: 0.1, y: 1.36, z: -3.2 });
    far.copy(this.anchor).add({ x: 0.02, y: 1.55, z: -6 });
    level.copy(this.anchor).add({ x: 0, y: eyeHeight, z: -6 });

    const playback = this.reducedMotion ? (time >= dropDuration ? dropDuration : 0) : time;
    spline(playback, this.positionKeys, camera.position);
    camera.lookAt(spline(playback, this.targetKeys, this.look));
    if (actor.motion === 'lobby_drop_in') {
      camera.fov = lerp(this.lobbyFieldOfView, this.gameplayFieldOfView, smoothstep(playback, 1.5, dropDuration));
      camera.updateProjectionMatrix();
    }
    // Dissolve the body as the lens reaches the head, so there is never a pop or a clipped face.
    root.updateWorldMatrix(true, true);
    actor.body.head.getWorldPosition(this.head);
    this.head.y += 0.14;
    const distance = camera.position.distanceTo(this.head);
    if (actor.motion === 'lobby_drop_in') {
      setDummyOpacity(root, time < 2 ? 1 : smoothstep(distance, 0.34, 0.9));
    }
    root.visible = !(time > 2 && distance < 0.34);
    if (time >= dropDuration) {
      this.spawned = true;
      root.visible = false;
      this.events.onFirstPerson?.();
    }
  }
}
