/**
 * The first-person view: the weapon with no hands, the grapple cable from off screen and the
 * dashed throw arc for breach charges.
 *
 * The weapon is a 1.5 cm micro-voxel rig drawn by the voxel renderer as camera-space viewmodel
 * entities, one per rigid part. ViewmodelAnimator poses the whole weapon about its grip and each
 * part about its own hinge; this module composes the two and hands the renderer the result.
 */
import * as THREE from 'three';
import { createGrappleTether } from '../../character/v4/firstPersonViewmodel';
import type { RumbleV4Renderer } from '../../render/v4/renderer';
import { WEAPON_TUNING, type V4Simulation } from '../../sim/v4';
import type { PvpWeaponId, V4WeaponId, Vec3 } from '../../shared/v4_protocol';
import { createThrowArc, predictThrow, type Collide } from '../../ui/v4_hud/throwArc';
import { buildWeaponViewmodelRig, type WeaponRig } from '../../voxel/assets';
import { rotateByQuat } from '../../voxel/assets_weapon_viewmodels';
import { multiplyQuat, READY_WEAPON, STILL_MOTION, ViewmodelAnimator, type PartPose, type ViewmodelMotion, type ViewmodelWeaponState } from './viewmodel_animator';
import type { SceneMeshes } from './scene_meshes';

/** Each sandbox toy borrows the closest of the six sculpted weapons. */
export const VIEWMODEL_FOR_WEAPON: Record<V4WeaponId, PvpWeaponId> = {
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

/** Where the drawn throw arc starts, in camera space, relative to the true release point. */
const THROW_PREVIEW_LEAD = new THREE.Vector3(-0.55, -0.45, 0);

/** Camera-space pose of every rig part: the weapon pose about the grip, then each part's own. */
export function composeViewmodelParts(weapon: { offset: Vec3; rotation: [number, number, number, number] }, parts: readonly PartPose[]) {
  return parts.map((part) => {
    const turned = rotateByQuat(part.rotation, part.about);
    const local: Vec3 = [part.about[0] + part.translation[0] - turned[0], part.about[1] + part.translation[1] - turned[1], part.about[2] + part.translation[2] - turned[2]];
    const placed = rotateByQuat(weapon.rotation, local);
    return {
      offset: [weapon.offset[0] + placed[0], weapon.offset[1] + placed[1], weapon.offset[2] + placed[2]] as Vec3,
      rotation: multiplyQuat(weapon.rotation, part.rotation),
      visible: part.visible,
    };
  });
}

export function createFirstPerson(renderer: RumbleV4Renderer, camera: THREE.PerspectiveCamera) {
  const animator = new ViewmodelAnimator();
  const tether = createGrappleTether();
  const arc = createThrowArc(camera);
  let rigShown: WeaponRig | null = null;
  let visible = false;
  let arcVisible = false;

  function showRig(rig: WeaponRig | null) {
    if (rig === rigShown) return;
    rigShown = rig;
    renderer.setViewmodelParts(rig ? rig.parts.map((part) => ({ volume: part.volume, pivot: part.pivot })) : null);
  }

  /** A weapon-space point (metres from the grip) in camera space, for the weapon on screen. */
  function cameraSpace(point: Vec3): Vec3 {
    const { offset, rotation } = animator.pose();
    const turned = rotateByQuat(rotation, point);
    return [offset[0] + turned[0], offset[1] + turned[1], offset[2] + turned[2]];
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
    animator,
    get arcVisible() {
      return arcVisible;
    },
    get grappleVisible() {
      return tether.active;
    },
    /** The rig on screen, or null. */
    get rig() {
      return rigShown;
    },
    show(next: boolean) {
      visible = next;
      if (!next) {
        showRig(null);
        tether.release();
        arc.hide();
        arcVisible = false;
      }
    },
    equip(weapon: V4WeaponId, immediate = false) {
      animator.equip(VIEWMODEL_FOR_WEAPON[weapon], immediate);
    },
    fire(weapon: V4WeaponId) {
      animator.fire(VIEWMODEL_FOR_WEAPON[weapon]);
    },
    /** World position of the muzzle of the weapon on screen (camera must be current). */
    muzzle(): Vec3 {
      const rig = buildWeaponViewmodelRig(animator.shown);
      camera.updateMatrixWorld();
      return new THREE.Vector3(...cameraSpace(rig.anchors.muzzle.point)).applyMatrix4(camera.matrixWorld).toArray();
    },
    update(
      seconds: number,
      state: {
        grappleAnchor: Vec3 | null;
        aimingThrow: boolean;
        eye: Vec3;
        aim: Vec3;
        simulation: V4Simulation | null;
        motion?: ViewmodelMotion;
        weapon?: ViewmodelWeaponState;
      },
      meshes: SceneMeshes
    ) {
      animator.update(seconds, state.motion ?? STILL_MOTION, state.weapon ?? READY_WEAPON);
      if (!visible) return;
      camera.updateMatrixWorld();

      const rig = buildWeaponViewmodelRig(animator.shown);
      showRig(rig);
      renderer.setViewmodelPartPoses(composeViewmodelParts(animator.pose(), animator.partPoses(rig)));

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
