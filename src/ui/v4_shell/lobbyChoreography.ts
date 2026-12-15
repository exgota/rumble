import * as THREE from 'three';
import { ActiveRagdoll, dropDuration } from '../../character/v4/activeRagdoll';
import { buildCableCar, buildCybercab, buildLobbyProp } from './lobbyVehicles';

export const trackCenter = 1.6;
const { smoothstep, lerp } = THREE.MathUtils;
const idlePosition = new THREE.Vector3(0, 1.06, 4.87);
const idleFocus = new THREE.Vector3(1.48, 1.32, 0);
const seated = new THREE.Vector3(-0.552, 1.197, 0.804);
const landed = new THREE.Vector3(-1.63, 0.19, 1.16);

export interface LobbyEvents {
  onGhostPass?: () => void;
  onFirstPerson?: () => void;
}

// Coordinates are in the road's frame. Camera, vehicles and actor share one parent.
export class LobbyChoreography {
  readonly scene = new THREE.Group();
  readonly actor = new ActiveRagdoll();
  readonly cab = buildCybercab();
  readonly cableCar = buildCableCar();
  readonly ghost = buildCableCar();
  readonly prop = buildLobbyProp();
  private time = 0;
  private nextPass = this.interval();
  private passing = -1;
  private spawned = false;
  private focus = new THREE.Vector3();
  private start = new THREE.Vector3();
  private finish = new THREE.Vector3();
  private viewTarget = new THREE.Vector3();
  reducedMotion = false;

  constructor(
    readonly camera: THREE.PerspectiveCamera,
    private events: LobbyEvents = {},
  ) {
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
    this.actor.setMotion('lobby_limp', true);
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

  update(seconds: number) {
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
    if (this.spawned) return;
    const { camera, actor } = this;
    actor.update(seconds);
    const root = actor.body.root;
    const time = actor.motion === 'lobby_drop_in' ? actor.time : 0;
    const slide = smoothstep(time, 0, 0.53);
    const rise = smoothstep(time, 0.48, 1.1);
    const turn = smoothstep(time, 0.76, 1.39);
    const walk = smoothstep(time, 1.17, dropDuration);
    const enter = smoothstep(time, 1.36, dropDuration);
    root.position.lerpVectors(seated, landed, slide);
    root.position.y += 0.34 * Math.sin(slide * Math.PI) - landed.y * rise;
    root.position.applyAxisAngle(THREE.Object3D.DEFAULT_UP, this.cab.rotation.y).add(this.cab.position);
    root.position.x -= 1.34 * turn;
    root.position.z -= walk * 1.87;
    root.rotation.y = lerp(this.cab.rotation.y - 0.08, -Math.PI, turn);
    const slip = smoothstep(time, 0.03, 0.42);
    this.prop.rotation.z = lerp(-0.29, -0.16, slip);
    this.prop.rotation.x = lerp(0.15, -1.48, slip);
    this.prop.position.y = lerp(0.02, 0.09, slip);
    const portrait = Math.max(0, 1 - camera.aspect / 1.58);
    this.start.copy(idlePosition);
    this.start.z += 1.6 * portrait;
    this.start.x += 0.95 * portrait;
    this.focus.copy(idleFocus);
    this.focus.x += 1.79 * portrait;
    if (!this.reducedMotion) {
      this.start.x += Math.sin(this.time * 0.35) * 0.024;
      this.start.y += Math.sin(this.time * 0.61) * 0.009;
    }
    this.finish.copy(root.position);
    this.finish.y += 1.61;
    this.viewTarget.copy(this.finish);
    this.viewTarget.z -= 4;
    this.viewTarget.y -= 0.08;
    const travel = this.reducedMotion ? Number(time >= dropDuration) : smoothstep(time, 0.07, dropDuration);
    camera.position.lerpVectors(this.start, this.finish, travel);
    camera.position.z += Math.sin(Math.PI * travel) * 1.65;
    // Pass over the crown before settling into the player's level gaze.
    if (!this.reducedMotion)
      camera.position.y += 0.66 * smoothstep(time, 1.51, 1.88) * (1 - smoothstep(time, 1.99, dropDuration));
    this.focus.y -= 0.76 * Math.sin((slide * Math.PI) / 2) * (1 - rise);
    camera.lookAt(this.focus.lerp(this.viewTarget, this.reducedMotion ? travel : smoothstep(time, 0.89, 2.09)));
    root.visible = enter < 0.86;
    if (time >= dropDuration) {
      this.spawned = true;
      this.events.onFirstPerson?.();
    }
  }
}
