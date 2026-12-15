import * as THREE from 'three';
import { ActiveRagdoll, dropDuration, dropTimeline } from '../../character/v4/activeRagdoll';
import { setDummyOpacity, type DummyStyle } from '../../character/v4/hybridIII';
import { buildWeaponViewmodelAsset } from '../../voxel/assets';
import { CALIFORNIA } from '../../voxel/city_layout';

export const trackCenter = CALIFORNIA.trackCentersX[1];
export const lobbyCabPosition = new THREE.Vector3(3.05, 0, 0);
export const lobbyCabYaw = -0.085;
export const lobbyCableCarZ = -9.56;
export const menuFieldOfView = (aspect: number) => Math.max(71, Math.min(84, 82 / aspect));
export const eyeHeight = 1.62;
const { smoothstep, lerp } = THREE.MathUtils;
const idlePosition = new THREE.Vector3(0.18, 0.9, 3.1);
const idleFocus = new THREE.Vector3(1.19, 1.327, 0);
const seated = new THREE.Vector3(-0.515, 1.205, 0.964);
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
  readonly cab = new THREE.Group();
  readonly cableCar = new THREE.Group();
  readonly ghost = new THREE.Group();
  ghostOpacity = 1;
  readonly prop = new THREE.Group();
  readonly propAsset = buildWeaponViewmodelAsset('rocket_launcher');
  /** Vertical field of view of the menu shot and of first-person play, in degrees. */
  lobbyFieldOfView = menuFieldOfView(16 / 9);
  gameplayFieldOfView = 68;
  reducedMotion = false;
  private time = 0;
  private nextPass = this.interval();
  private passing = -1;
  private spawned = false;
  // Lowest occupied corner at each station, relative to the palm. Only the prop's
  // pitch changes the supporting point as it tips onto the pavement.
  private readonly propSupport = this.supportProfile();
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
    this.cab.position.copy(lobbyCabPosition);
    this.cab.rotation.y = lobbyCabYaw;
    this.cableCar.position.set(trackCenter, 0, lobbyCableCarZ);
    this.ghost.visible = false;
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

  private supportProfile() {
    const { volume, pivot } = this.propAsset;
    const profile: THREE.Vector2[] = [];
    for (let z = 0; z < volume.sz; z++) {
      for (let y = 0; y < volume.sy; y++) {
        const start = (z * volume.sy + y) * volume.sx;
        if (!volume.data.subarray(start, start + volume.sx).some(Boolean)) continue;
        profile.push(new THREE.Vector2(pivot[1] - y, z + 1 - pivot[2]).multiplyScalar(volume.voxelSizeM));
        break;
      }
    }
    return profile;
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
      this.ghostOpacity = 1 - smoothstep(t, 0.54, 1);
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
    // At 60 Hz the 195th update can fall a few ulps short of 3.25 seconds.
    const finished = time >= dropDuration - 1e-9;
    const slide = smoothstep(time, ...dropTimeline.slide);
    const rise = smoothstep(time, ...dropTimeline.rise);
    const turn = smoothstep(time, ...dropTimeline.turn);
    const walk = smoothstep(time, ...dropTimeline.walk);
    root.position.lerpVectors(seated, landed, slide);
    // Slide across the fender before falling, so the far boot clears the shoulder.
    root.position.y = lerp(seated.y, landed.y, slide ** 3.1) + 0.112 * Math.sin(slide * Math.PI) - landed.y * rise;
    root.position.x -= 0.42 * Math.sin(slide * Math.PI);
    root.position.applyAxisAngle(THREE.Object3D.DEFAULT_UP, this.cab.rotation.y).add(this.cab.position);
    root.position.x -= turnShift * turn;
    root.position.z -= walk * walkDistance;
    root.rotation.y = lerp(this.cab.rotation.y + 0.095, -Math.PI, turn);
    // The loose get-up can swing a boot low, and the road always wins.
    root.position.y += this.bootPenetrationDepth();
    // In the menu the real grip follows the loose palm. The prop tips away as the body slips.
    const slip = smoothstep(time, 0.035, 0.53);
    const palm = actor.body.limbs[0].wrist;
    this.prop.position.set(0, -0.098, 0.023);
    this.scene.worldToLocal(palm.localToWorld(this.prop.position));
    this.prop.position.lerp(this.anchor.copy(this.cab.position).add({ x: -2.42, y: 0, z: 0.09 }), slip);
    const pitch = lerp(1.274, 0, slip);
    this.prop.rotation.set(pitch, lerp(-2.072, -1.23, slip), 0, 'YXZ');
    const cosine = Math.cos(pitch), sine = Math.sin(pitch);
    for (const corner of this.propSupport) this.prop.position.y = Math.max(this.prop.position.y, corner.x * cosine + corner.y * sine);

    this.anchor.set(root.position.x, 0, root.position.z);
    const [start, wide, shoulder, crown, eye] = this.positionKeys;
    const [focus, body, near, far, level] = this.targetKeys;
    const portrait = Math.max(0, 1 - camera.aspect / 1.58);
    start.copy(idlePosition);
    start.z += 2.4 * portrait;
    start.x += 0.55 * portrait;
    if (!this.reducedMotion) {
      start.x += Math.sin(this.time * 0.35) * 0.024;
      start.y += Math.sin(this.time * 0.61) * 0.009;
    }
    focus.copy(idleFocus);
    focus.x += 2.1 * portrait;
    // Swing wide of the fallen dummy, rise behind its right shoulder, then dive over the crown.
    wide.copy(this.anchor).add({ x: -1.15, y: 1.78, z: 2.55 });
    shoulder.copy(this.anchor).add({ x: 0.52, y: 2.02, z: 1.42 });
    crown.copy(this.anchor).add({ x: 0.1, y: 1.97, z: 0.56 });
    eye.copy(this.anchor).add({ x: 0, y: eyeHeight, z: 0 });
    body.copy(this.anchor).add({ x: 0.1, y: 0.9, z: 0 });
    near.copy(this.anchor).add({ x: 0.1, y: 1.36, z: -3.2 });
    far.copy(this.anchor).add({ x: 0.02, y: 1.55, z: -6 });
    level.copy(this.anchor).add({ x: 0, y: eyeHeight, z: -6 });

    const playback = finished ? dropDuration : this.reducedMotion ? 0 : time;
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
    if (finished) {
      this.spawned = true;
      root.visible = false;
      this.events.onFirstPerson?.();
    }
  }
}
