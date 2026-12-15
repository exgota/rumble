/**
 * The first-person view: camera, the weapon with no hands, the grapple cable from off screen
 * and the dashed throw arc for breach charges.
 */
import * as THREE from 'three';
import { createFirstPersonViewmodel, createGrappleTether } from '../../character/v4/firstPersonViewmodel';
import { quatMultiply } from '../../render/v4/math';
import type { RumbleV4Renderer } from '../../render/v4/renderer';
import { WEAPON_TUNING, type V4Simulation } from '../../sim/v4';
import type { Quat, V4WeaponId, Vec3 } from '../../shared/v4_protocol';
import { createThrowArc, predictThrow, type Collide } from '../../ui/v4_hud/throwArc';
import type { WeaponId } from '../../ui/v4_hud/weaponCatalog';
import { buildWeaponViewmodelAsset } from '../../voxel/assets';
import type { SceneMeshes } from './scene_meshes';

/** Each sandbox toy borrows the closest of the six sculpted weapons. */
const models: Record<V4WeaponId, WeaponId> = {
  rocket_launcher: 'rocket_launcher',
  kinetic_carbine: 'kinetic_carbine',
  thermal_cutter: 'thermal_cutter',
  frag_mortar: 'frag_mortar',
  gravity_sling: 'gravity_sling',
  portal_projector: 'portal_projector',
  deep_bore: 'frag_mortar',
  faultline: 'rocket_launcher',
  winch: 'gravity_sling',
  vortex_core: 'portal_projector',
  airstrike: 'kinetic_carbine',
};

const launcherOffset: Vec3 = [0.415, -0.555, -0.92];
const halfAngle = (radians: number) => radians / 2;
const yawQuat = (angle: number): Quat => [0, Math.sin(halfAngle(angle)), 0, Math.cos(halfAngle(angle))];
const pitchQuat = (angle: number): Quat => [Math.sin(halfAngle(angle)), 0, 0, Math.cos(halfAngle(angle))];
/** The voxel launcher's +Z muzzle turned forward, dipped a few degrees. */
const launcherRotation = quatMultiply(yawQuat(Math.PI - 0.07), pitchQuat(0.07));
/** Where the drawn throw arc starts, in camera space, relative to the true release point. */
const THROW_PREVIEW_LEAD = new THREE.Vector3(-0.55, -0.45, 0);
/** Shrinking the whole viewmodel toward the eye keeps it out of walls without changing its shape. */
const VIEWMODEL_DEPTH_SCALE = 0.35;

export function createFirstPerson(renderer: RumbleV4Renderer, camera: THREE.PerspectiveCamera) {
  const viewmodel = createFirstPersonViewmodel();
  const tether = createGrappleTether();
  const arc = createThrowArc(camera);
  const launcher = buildWeaponViewmodelAsset('rocket_launcher');
  let launcherShown = false;
  let visible = false;
  let arcVisible = false;
  const transform = new THREE.Matrix4();
  const squash = new THREE.Matrix4();

  function showLauncher(show: boolean) {
    if (show === launcherShown) return;
    launcherShown = show;
    if (show) renderer.setViewmodel(launcher.volume, launcher.pivot, launcherOffset, launcherRotation);
    else renderer.setViewmodel(null);
  }

  /** First thing along a segment: a solid voxel, else the street. */
  const collideWith = (sim: V4Simulation): Collide => (from, to) => {
    const delta = to.clone().sub(from);
    const length = delta.length();
    delta.divideScalar(length);
    const hit = sim.field.raycast(from.toArray(), delta.toArray(), length);
    if (hit) return { point: new THREE.Vector3(...hit.point), normal: new THREE.Vector3(...hit.normal) };
    if (to.y > sim.groundHeightAt(to.x, to.z)) return null;
    return { point: new THREE.Vector3(to.x, sim.groundHeightAt(to.x, to.z), to.z), normal: new THREE.Vector3(0, 1, 0) };
  };

  return {
    viewmodel,
    get arcVisible() {
      return arcVisible;
    },
    get grappleVisible() {
      return tether.active;
    },
    show(next: boolean) {
      visible = next;
      if (!next) {
        showLauncher(false);
        tether.release();
        arc.hide();
        arcVisible = false;
      }
    },
    equip(weapon: V4WeaponId, immediate = false) {
      viewmodel.equip(models[weapon], immediate);
    },
    update(
      seconds: number,
      state: { grappleAnchor: Vec3 | null; aimingThrow: boolean; eye: Vec3; aim: Vec3; simulation: V4Simulation | null },
      meshes: SceneMeshes
    ) {
      viewmodel.update(seconds);
      if (!visible) return;
      camera.updateMatrixWorld();

      showLauncher(viewmodel.shown === 'rocket_launcher');
      if (launcherShown) {
        const { offset, rotation } = viewmodel.pose();
        renderer.setViewmodelPose(
          [launcherOffset[0] + offset.x, launcherOffset[1] + offset.y, launcherOffset[2] + offset.z],
          quatMultiply(rotation.toArray() as Quat, launcherRotation)
        );
      } else {
        // Match the viewmodel's own narrower field of view inside the world camera.
        const widen = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / Math.tan(THREE.MathUtils.degToRad(viewmodel.fieldOfView) / 2);
        squash.makeScale(widen * VIEWMODEL_DEPTH_SCALE, widen * VIEWMODEL_DEPTH_SCALE, VIEWMODEL_DEPTH_SCALE);
        transform.copy(camera.matrixWorld).multiply(squash);
        meshes.add(viewmodel.scene, { transform, castsShadow: false, alwaysVisible: true });
      }

      if (state.grappleAnchor) {
        if (!tether.active) tether.attach(new THREE.Vector3(...state.grappleAnchor));
        tether.update(seconds, camera);
        meshes.add(tether.group, { castsShadow: false, alwaysVisible: true });
      } else tether.release();

      arcVisible = state.aimingThrow && state.simulation !== null;
      if (arcVisible) {
        const aim = new THREE.Vector3(...state.aim);
        const origin = new THREE.Vector3(...state.eye).addScaledVector(aim, 0.45);
        const path = predictThrow(origin, aim.multiplyScalar(WEAPON_TUNING.breachCharge.throwSpeed), collideWith(state.simulation!));
        // The charge flies along the center mark, where its path would hide behind the reticle. Draw
        // it leaving from low on the left and closing onto the true flight by the landing point.
        const lead = THROW_PREVIEW_LEAD.clone().applyQuaternion(camera.quaternion);
        path.points.forEach((point, index) => point.addScaledVector(lead, (1 - index / Math.max(1, path.points.length - 1)) ** 2));
        arc.show(path);
        arc.tick(seconds);
        meshes.add(arc.group, { castsShadow: false });
      } else arc.hide();
    },
  };
}
