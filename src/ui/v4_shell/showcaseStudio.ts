import * as THREE from 'three';
import { ActiveRagdoll } from '../../character/v4/activeRagdoll';
import type { DummyStyle } from '../../character/v4/hybridIII';

export type StudioPose = 'pair' | 'closeup' | 'sprint' | 'knockout';

/** Character inspection stage: the safety-yellow P1 beside the signal red-orange rival. */
export function renderStudio(renderer: THREE.WebGLRenderer, pose: StudioPose, style: DummyStyle) {
  const studio = new THREE.Scene();
  studio.background = new THREE.Color(0x23262b);
  const key = new THREE.DirectionalLight(0xfff0d8, 2.5);
  key.position.set(-2.4, 4, 3.2);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.normalBias = 0.012;
  Object.assign(key.shadow.camera, { left: -2.5, right: 2.5, bottom: -0.5, top: 3, near: 0.5, far: 10 });
  const rim = new THREE.DirectionalLight(0xd8e6ff, 2.6);
  rim.position.set(2.6, 2.4, -2.6);
  studio.add(key, rim, new THREE.HemisphereLight(0xe7eeff, 0x8d7a6a, 1.15));
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(30, 30), new THREE.ShadowMaterial({ opacity: 0.55 }));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  studio.add(floor);

  const size = renderer.getSize(new THREE.Vector2());
  const lens = new THREE.PerspectiveCamera(30, size.x / size.y, 0.01, 30);
  const framing = {
    pair: { eye: [0, 1.12, 4.25], focus: [0, 0.94, 0], spread: 0.55, turn: 0.42 },
    closeup: { eye: [0, 1.62, 1.95], focus: [0, 1.45, 0], spread: 0.36, turn: 0.55 },
    sprint: { eye: [0, 1.48, 3.82], focus: [0, 0.886, 0], spread: 0.78, turn: 1.13 },
    knockout: { eye: [0, 1.48, 3.82], focus: [0, 0.886, 0], spread: 0.78, turn: 1.13 },
  }[pose];
  lens.position.fromArray(framing.eye);
  lens.lookAt(new THREE.Vector3().fromArray(framing.focus));

  const moving = pose === 'sprint' || pose === 'knockout';
  for (const livery of ['player', 'rival'] as const) {
    const actor = new ActiveRagdoll(livery, style);
    const { root } = actor.body;
    const side = livery === 'player' ? -1 : 1;
    root.position.x = side * framing.spread;
    root.rotation.y = -side * framing.turn;
    studio.add(root);
    actor.setMotion('combat_active', true);
    if (moving) {
      actor.update(side < 0 ? 0.491 : 0.694, { speed: 8 });
      if (pose === 'knockout') actor.update(side < 0 ? 0.37 : 1.21, { knockedOut: true });
    }
  }
  renderer.render(studio, lens);
}
