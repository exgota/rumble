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

// The actor holds the turn while the uninterrupted camera crosses the city.
const travelStart = dropTimeline.walk[0];
const travelSeconds = 2;
export const MATCH_CUT_SECONDS = dropDuration + travelSeconds;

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
  private anchor = new THREE.Vector3();
  private look = new THREE.Vector3();
  private elapsed = 0;
  private destination?: THREE.Vector3;
  private destinationYaw = 0;
  private readonly flight = new THREE.Vector3();
  private readonly orientation = new THREE.Quaternion();
  private readonly heading = new THREE.Vector3();

  get transitionSeconds() {
    return this.elapsed;
  }
  get overSpawn() {
    return this.elapsed >= travelStart + travelSeconds / 2;
  }
  get atDestination() {
    return this.elapsed >= MATCH_CUT_SECONDS;
  }
  private sole = new THREE.Vector3();

  constructor(
    readonly camera: THREE.PerspectiveCamera,
    private events: LobbyEvents = {},
    options: LobbyOptions = {}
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
    if (!this.spawned && this.actor.motion !== 'lobby_drop_in') this.actor.setMotion(active ? 'lobby_queue_shudder' : 'lobby_limp');
  }

  matchFound(eye?: THREE.Vector3, yaw = 0) {
    this.destination = eye?.clone();
    this.destinationYaw = yaw;
    if (!this.spawned && this.actor.motion !== 'lobby_drop_in') this.actor.setMotion('lobby_drop_in');
  }

  reset() {
    this.spawned = false;
    this.elapsed = 0;
    this.destination = undefined;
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
    const motionTime = (elapsed: number) => elapsed - Math.min(travelSeconds, Math.max(0, elapsed - travelStart));
    const previous = motionTime(this.elapsed);
    const root = actor.body.root;
    if (actor.motion === 'lobby_drop_in') this.elapsed = Math.min(MATCH_CUT_SECONDS, this.elapsed + seconds);
    const time = motionTime(this.elapsed);
    actor.update(actor.motion === 'lobby_drop_in' ? time - previous : seconds);
    const slide = smoothstep(time, ...dropTimeline.slide);
    const turn = smoothstep(time, ...dropTimeline.turn);
    const walk = smoothstep(time, ...dropTimeline.walk);
    const travel = smoothstep(this.elapsed, travelStart, travelStart + travelSeconds);
    const eye = this.destination ?? this.spawnEye();
    const heading = this.heading.set(-Math.sin(this.destinationYaw), 0, -Math.cos(this.destinationYaw));
    root.position.lerpVectors(seated, landed, slide);
    // Slide across the fender before falling, so the far boot clears the shoulder.
    root.position.y = lerp(seated.y, landed.y, slide ** 3.1) + 0.112 * Math.sin(slide * Math.PI);
    root.position.x -= 0.42 * Math.sin(slide * Math.PI);
    root.position.applyAxisAngle(THREE.Object3D.DEFAULT_UP, this.cab.rotation.y).add(this.cab.position);
    root.position.x -= turnShift * turn;
    root.rotation.y = lerp(this.cab.rotation.y + 0.095, Math.PI, turn);
    if (travel >= 0.5) {
      root.position.copy(eye).addScaledVector(heading, -walkDistance * (1 - walk));
      root.position.y -= eyeHeight;
      root.rotation.y += this.destinationYaw;
    }
    // The loose get-up can swing a boot low, and the road always wins.
    const floor = travel >= 0.5 ? eye.y - eyeHeight : 0;
    root.position.y += Math.max(0, floor + this.bootPenetrationDepth());
    // In the menu the real grip follows the loose palm. The prop tips away as the body slips.
    const slip = smoothstep(time, ...dropTimeline.slide);
    const palm = actor.body.limbs[0].wrist;
    this.prop.position.set(0, -0.098, 0.023);
    this.scene.worldToLocal(palm.localToWorld(this.prop.position));
    this.prop.position.lerp(this.anchor.copy(this.cab.position).add({ x: -2.42, y: 0, z: 0.09 }), slip);
    const pitch = lerp(1.274, 0, slip);
    this.prop.rotation.set(pitch, lerp(-2.072, -1.23, slip), 0, 'YXZ');
    const cosine = Math.cos(pitch),
      sine = Math.sin(pitch);
    for (const corner of this.propSupport) this.prop.position.y = Math.max(this.prop.position.y, corner.x * cosine + corner.y * sine);

    const portrait = Math.max(0, 1 - camera.aspect / 1.58);
    camera.position.copy(idlePosition);
    camera.position.z += 2.4 * portrait;
    camera.position.x += 0.55 * portrait;
    this.look.copy(idleFocus);
    this.look.x += 2.1 * portrait;
    if (!this.reducedMotion) {
      camera.position.x += Math.sin(this.time * 0.35) * 0.024;
      camera.position.y += Math.sin(this.time * 0.61) * 0.009;
    }
    // Pull clear of the hood, rise above the roofs and descend behind the local seat.
    const follow = smoothstep(time, 0.25, travelStart);
    camera.position.lerp(this.anchor.set(-0.9, 1.9, 3.6), follow);
    this.look.lerp(this.anchor.set(0, 1.1, 0.6), follow);
    camera.lookAt(this.look);
    const join = smoothstep(time, 2.15, dropDuration);
    const target = this.flight.copy(eye).addScaledVector(heading, -(1 - join) * (1.5 + walkDistance * (1 - walk)));
    target.y += (1 - join) * 0.65;
    const span = target.distanceTo(camera.position);
    const lift = Math.min(48, span * 0.5 + 8) * Math.sin(Math.PI * travel);
    camera.position.lerp(target, smoothstep(travel, 0.16, 0.84));
    camera.position.y += lift;
    const arrival = this.orientation.setFromEuler(new THREE.Euler(-0.42 * (1 - join), this.destinationYaw, 0, 'YXZ'));
    camera.quaternion.slerp(arrival, smoothstep(travel, 0.45, 0.96));
    const tilt = Math.sin(Math.PI * travel);
    camera.rotateX(-tilt * 1.04);
    camera.fov = lerp(this.lobbyFieldOfView, this.gameplayFieldOfView, join);
    camera.updateProjectionMatrix();
    const opacity = (1 - smoothstep(time, 2.78, 2.97)) *
      (1 - smoothstep(travel, 0.08, 0.22) + smoothstep(travel, 0.74, 0.9));
    root.visible = opacity > 0;
    if (actor.motion === 'lobby_drop_in') setDummyOpacity(root, opacity);
    if (this.elapsed >= MATCH_CUT_SECONDS - 1e-9) {
      this.elapsed = MATCH_CUT_SECONDS;
      this.spawned = true;
      this.events.onFirstPerson?.();
    }
  }
}
