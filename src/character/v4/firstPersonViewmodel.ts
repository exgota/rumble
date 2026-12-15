import * as THREE from 'three';
import type { WeaponId } from '../../ui/v4_hud/weaponCatalog';
import { VoxelMesh } from './voxelMesh';

/*
 * Weapon-only first person: the gun sits low right and no hand or arm is ever drawn.
 * Reload is a breech slide and tilt, the grapple cable enters from beyond the lower left edge,
 * and C4 is previewed by its arc instead of a throwing animation.
 */

const gunmetal = 0x45464b,
  darkMetal = 0x26272b,
  brass = 0xc19a5b,
  terracotta = 0xb9522f,
  amber = 0xffa928;

/** A round barrel built from voxel slices along the bore (-Z is forward). */
function tube(part: VoxelMesh, color: number, x: number, y: number, rear: number, front: number, radius: number) {
  const slices = Math.max(1, Math.round((rear - front) / 0.022));
  const length = (rear - front) / slices;
  for (let slice = 0; slice < slices; slice++) {
    const z = rear - (slice + 0.5) * length;
    for (let row = -2; row <= 2; row++) {
      const width = radius * 2 * Math.sqrt(1 - (row / 2.7) ** 2);
      part.box(color, x, y + (row * radius) / 2.5, z, width, radius / 2.5, length * 0.96, 1 - (slice % 2) * 0.07);
    }
  }
}

interface Model {
  group: THREE.Group;
  /** Sliding part that cycles on fire and pulls back during reload. */
  breech: THREE.Mesh;
}

function assemble(body: VoxelMesh, breech: VoxelMesh): Model {
  const group = new THREE.Group();
  const main = body.finish(34, 0x5a5348);
  const slide = breech.finish(48, 0x8a7a55);
  group.add(main, slide);
  return { group, breech: slide };
}

const builders: Record<WeaponId, () => Model> = {
  rocket_launcher() {
    const body = new VoxelMesh();
    const breech = new VoxelMesh();
    tube(body, gunmetal, 0, 0, 0.14, -0.4, 0.056);
    tube(body, terracotta, 0, 0, -0.06, -0.19, 0.064);
    tube(body, brass, 0, 0, -0.39, -0.45, 0.069);
    tube(body, darkMetal, 0, 0, -0.444, -0.458, 0.046);
    tube(body, darkMetal, 0, 0, 0.2, 0.13, 0.07);
    body.box(darkMetal, 0, -0.088, 0.02, 0.04, 0.09, 0.055);
    body.box(darkMetal, 0, -0.07, -0.2, 0.034, 0.07, 0.04);
    body.box(brass, -0.062, 0.034, -0.02, 0.022, 0.03, 0.13);
    body.box(amber, -0.064, 0.056, -0.06, 0.016, 0.016, 0.016, 1.6);
    body.box(darkMetal, 0, 0.07, -0.3, 0.012, 0.028, 0.018);
    tube(breech, brass, 0, 0.004, 0.115, 0.04, 0.066);
    return assemble(body, breech);
  },
  kinetic_carbine() {
    const body = new VoxelMesh();
    const breech = new VoxelMesh();
    body.box(gunmetal, 0, 0, 0.02, 0.066, 0.092, 0.25);
    body.box(darkMetal, 0, -0.008, 0.19, 0.054, 0.084, 0.12);
    body.box(terracotta, 0, -0.006, -0.18, 0.06, 0.06, 0.15);
    for (let rib = 0; rib < 4; rib++) body.box(darkMetal, 0, -0.006, -0.13 - rib * 0.034, 0.064, 0.064, 0.012);
    tube(body, darkMetal, 0, 0.012, -0.25, -0.4, 0.017);
    tube(body, brass, 0, 0.012, -0.385, -0.42, 0.023);
    for (let step = 0; step < 5; step++)
      body.box(step % 2 ? darkMetal : gunmetal, 0, -0.064 - step * 0.026, -0.045 - step * 0.012, 0.038, 0.027, 0.062);
    body.box(darkMetal, 0, -0.085, 0.075, 0.036, 0.08, 0.042);
    body.box(brass, 0, 0.055, -0.01, 0.024, 0.016, 0.2);
    body.box(darkMetal, 0, 0.083, 0.05, 0.036, 0.042, 0.04);
    body.box(amber, 0, 0.094, 0.071, 0.01, 0.01, 0.004, 1.8);
    breech.box(brass, -0.038, 0.012, 0.04, 0.016, 0.024, 0.09);
    breech.box(darkMetal, -0.052, 0.012, 0.075, 0.016, 0.018, 0.022);
    return assemble(body, breech);
  },
  thermal_cutter() {
    const body = new VoxelMesh();
    const breech = new VoxelMesh();
    body.box(gunmetal, 0, -0.004, 0.06, 0.09, 0.09, 0.2);
    for (let coil = 0; coil < 6; coil++) tube(body, coil % 2 ? amber : brass, 0, 0, -0.045 - coil * 0.025, -0.06 - coil * 0.025, 0.038);
    for (const height of [-0.045, 0.045]) {
      body.box(darkMetal, 0, height, -0.29, 0.03, 0.022, 0.2);
      body.box(brass, 0, height * 0.72, -0.395, 0.022, 0.018, 0.03);
    }
    body.box(darkMetal, 0, -0.09, 0.08, 0.038, 0.09, 0.05);
    body.box(terracotta, 0, 0.056, 0.07, 0.06, 0.028, 0.12);
    breech.box(amber, 0, 0, -0.34, 0.012, 0.012, 0.1, 1.7);
    return assemble(body, breech);
  },
  frag_mortar() {
    const body = new VoxelMesh();
    const breech = new VoxelMesh();
    tube(body, gunmetal, 0, 0.004, 0.04, -0.29, 0.082);
    for (const z of [-0.03, -0.26]) tube(body, terracotta, 0, 0.004, z, z - 0.045, 0.09);
    tube(body, darkMetal, 0, 0.004, -0.287, -0.3, 0.064);
    body.box(darkMetal, 0, -0.004, 0.13, 0.11, 0.1, 0.18);
    body.box(darkMetal, 0, -0.098, 0.12, 0.04, 0.09, 0.05);
    body.box(brass, 0, 0.098, -0.13, 0.02, 0.026, 0.09);
    tube(breech, brass, 0, -0.088, -0.02, -0.12, 0.044);
    return assemble(body, breech);
  },
  gravity_sling() {
    const body = new VoxelMesh();
    const breech = new VoxelMesh();
    body.box(gunmetal, 0, -0.006, 0.07, 0.11, 0.094, 0.2);
    body.box(terracotta, 0, 0.05, 0.08, 0.08, 0.03, 0.14);
    body.box(darkMetal, 0, -0.096, 0.1, 0.04, 0.09, 0.05);
    for (const side of [-1, 1]) {
      body.box(brass, side * 0.066, 0, -0.07, 0.03, 0.04, 0.12);
      body.box(brass, side * 0.09, 0, -0.17, 0.028, 0.034, 0.11);
      body.box(gunmetal, side * 0.084, 0, -0.245, 0.026, 0.03, 0.06);
    }
    breech.box(amber, 0, 0, -0.1, 0.048, 0.048, 0.048, 1.5);
    breech.box(brass, 0, 0, -0.1, 0.062, 0.016, 0.062);
    return assemble(body, breech);
  },
  portal_projector() {
    const body = new VoxelMesh();
    const breech = new VoxelMesh();
    body.box(gunmetal, 0, -0.004, 0.07, 0.085, 0.085, 0.22);
    body.box(darkMetal, 0, -0.092, 0.11, 0.038, 0.09, 0.05);
    tube(body, darkMetal, 0, 0, -0.04, -0.13, 0.03);
    for (let step = 0; step < 28; step++) {
      const angle = (step / 28) * Math.PI * 2;
      body.box(step % 7 === 0 ? darkMetal : brass, Math.cos(angle) * 0.094, Math.sin(angle) * 0.094, -0.17, 0.023, 0.023, 0.034);
    }
    for (const angle of [Math.PI / 2, -Math.PI / 6, (Math.PI * 7) / 6])
      breech.box(amber, Math.cos(angle) * 0.07, Math.sin(angle) * 0.07, -0.17, 0.016, 0.016, 0.016, 1.6);
    return assemble(body, breech);
  },
};

const rest = new THREE.Vector3(0.262, -0.214, -0.64);
const modelScale = 0.76;
const { smoothstep, lerp, clamp } = THREE.MathUtils;

export function createFirstPersonViewmodel() {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.01, 4);
  const sun = new THREE.DirectionalLight(0xffe7c4, 2.4);
  sun.position.set(-1.2, 1.6, 0.8);
  scene.add(sun, new THREE.HemisphereLight(0xfff6e8, 0x6a5f5a, 1.9));
  const holder = new THREE.Group();
  holder.scale.setScalar(modelScale);
  holder.rotation.y = 0.055;
  scene.add(holder);

  const models = new Map<WeaponId, Model>();
  let current: WeaponId = 'rocket_launcher';
  let pending: WeaponId | null = null;
  let swap = 1;
  let recoil = 0;
  let recoilVelocity = 0;
  let reloadTime = 0;
  let reloadLength = 1;
  let raise = 1;
  let clock = 0;
  const sway = new THREE.Vector2();

  function show(id: WeaponId) {
    let model = models.get(id);
    if (!model) {
      model = builders[id]();
      models.set(id, model);
      holder.add(model.group);
    }
    for (const [key, entry] of models) entry.group.visible = key === id;
    current = id;
  }
  show(current);

  return {
    /** The holder and weapon meshes, for hosts that draw them with their own renderer. */
    scene,
    /** Vertical field of view the holder was framed for, in degrees. */
    fieldOfView: camera.fov,
    /** The model on screen now; it trails `equipped` until the draw reaches its lowest point. */
    get shown() {
      return current;
    },
    /** Offset from the rest pose: draw, sway, recoil and reload. */
    pose() {
      return {
        offset: holder.position.clone().sub(rest),
        rotation: new THREE.Quaternion().setFromEuler(new THREE.Euler(holder.rotation.x, holder.rotation.y - 0.055, holder.rotation.z)),
      };
    },
    get equipped() {
      return pending ?? current;
    },
    get reloading() {
      return reloadTime > 0;
    },
    equip(id: WeaponId, immediate = false) {
      if (id === (pending ?? current) && !immediate) return;
      reloadTime = 0;
      if (immediate) {
        pending = null;
        swap = 1;
        show(id);
      } else {
        pending = id;
        swap = 0;
      }
    },
    fire(strength = 1) {
      recoilVelocity += 2.6 * strength;
    },
    reload(seconds: number) {
      reloadTime = reloadLength = seconds;
    },
    look(x: number, y: number) {
      sway.x = clamp(sway.x + x * 0.00012, -0.035, 0.035);
      sway.y = clamp(sway.y + y * 0.00012, -0.035, 0.035);
    },
    /** 0 is stowed below the frame, 1 is aligned. Drives the end of the lobby swoop. */
    setRaise(value: number) {
      raise = clamp(value, 0, 1);
    },
    update(seconds: number) {
      clock += seconds;
      // The draw takes 0.22 s, changing models at its lowest point.
      if (swap < 1) {
        swap = Math.min(1, swap + seconds / 0.22);
        if (swap >= 0.5 && pending) {
          show(pending);
          pending = null;
        }
      }
      for (let remaining = seconds; remaining > 1e-6; remaining -= 1 / 120) {
        const step = Math.min(remaining, 1 / 120);
        recoilVelocity += (-190 * recoil - 19 * recoilVelocity) * step;
        recoil += recoilVelocity * step;
      }
      reloadTime = Math.max(0, reloadTime - seconds);
      sway.multiplyScalar(Math.exp(-seconds * 9));
      const progress = reloadTime > 0 ? 1 - reloadTime / reloadLength : 0;
      const tilt = smoothstep(progress, 0, 0.22) * (1 - smoothstep(progress, 0.74, 1));
      const lowered = Math.sin(Math.PI * Math.min(1, swap)) * (swap < 1 ? 1 : 0);
      const stow = 1 - smoothstep(raise, 0, 1);
      const model = models.get(current)!;
      // Breech racks back on each shot and locks open through the middle of a reload.
      model.breech.position.z = clamp(recoil * 0.9, 0, 0.05) + tilt * 0.075;
      holder.position.set(
        rest.x + sway.x + tilt * -0.035,
        rest.y - sway.y + Math.sin(clock * 1.7) * 0.0022 - lowered * 0.16 - tilt * 0.045 - stow * 0.3,
        rest.z + recoil * 0.55,
      );
      holder.rotation.set(recoil * 1.3 - tilt * 0.2 - stow * 0.7 - lowered * 0.6, 0.055 + tilt * 0.34, tilt * 0.62 + lerp(0, -0.3, stow));
    },
    render(renderer: THREE.WebGLRenderer, aspect: number) {
      if (raise <= 0) return;
      if (camera.aspect !== aspect) {
        camera.aspect = aspect;
        camera.updateProjectionMatrix();
      }
      const autoClear = renderer.autoClear;
      renderer.autoClear = false;
      renderer.clearDepth();
      renderer.render(scene, camera);
      renderer.autoClear = autoClear;
    },
  };
}

/** Grapple cable fired from beyond the lower-left screen edge, with no visible arm. */
export function createGrappleTether() {
  const group = new THREE.Group();
  group.name = 'grappleTether';
  group.visible = false;
  const cable = new THREE.Mesh(
    new THREE.CylinderGeometry(1, 1, 1, 8, 1, true),
    new THREE.MeshPhongMaterial({ color: 0x2e2c2a, specular: 0xc7a56a, shininess: 60 }),
  );
  const claw = new THREE.Group();
  const steel = new THREE.MeshPhongMaterial({ color: 0xc19a5b, specular: 0xfff0cc, shininess: 70 });
  for (let prong = 0; prong < 3; prong++) {
    const hook = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.035, 0.2), steel);
    hook.position.set(Math.cos(prong * 2.09) * 0.07, Math.sin(prong * 2.09) * 0.07, 0.02);
    claw.add(hook);
  }
  claw.add(new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.11, 0.09), steel));
  group.add(cable, claw);
  const anchor = new THREE.Vector3();
  const origin = new THREE.Vector3();
  const tip = new THREE.Vector3();
  let reach = 0;

  return {
    group,
    get active() {
      return group.visible;
    },
    attach(point: THREE.Vector3) {
      anchor.copy(point);
      reach = 0;
      group.visible = true;
    },
    release() {
      group.visible = false;
    },
    update(seconds: number, camera: THREE.PerspectiveCamera) {
      if (!group.visible) return;
      reach = Math.min(1, reach + seconds / 0.14);
      // Always just outside the frame, whatever the field of view.
      const half = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * 0.5;
      camera.updateMatrixWorld();
      origin.set(-half * camera.aspect * 1.08, -half * 0.92, -0.5).applyMatrix4(camera.matrixWorld);
      tip.lerpVectors(origin, anchor, reach);
      cable.position.copy(origin).add(tip).multiplyScalar(0.5);
      cable.scale.set(0.011, origin.distanceTo(tip), 0.011);
      cable.quaternion.setFromUnitVectors(THREE.Object3D.DEFAULT_UP, tip.clone().sub(origin).normalize());
      claw.position.copy(tip);
      claw.lookAt(origin);
    },
  };
}
