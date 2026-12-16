/**
 * Proof page for the six 1 cm hero weapons and their ordnance, served by
 * qa/verify_v5_weapons_ammo.mjs through Vite: weapons_proof.html?backend=webgpu|webgl2.
 *
 * It streams the real San Francisco city into the real renderer and poses everything with the
 * game's own code: ViewmodelAnimator and composeViewmodelParts for the hand-free viewmodels, and
 * the Ordnance class (fed synthetic snapshots) for rockets, shells, C4, portals, tracers, beams,
 * slag and grasp filaments. Hero shots hold each weapon at rest, three-quarter on, filling the
 * frame against the sky, with the held-weapon shading the game uses. `window.__weaponsProof`
 * lists the shots and takes them one at a time, and times the GPU with each weapon held.
 */
import { RumbleV4Renderer } from '../../render/v4/renderer';
import type { RenderBackendKind } from '../../render/v4/backend';
import type { V4RenderSnapshot } from '../../sim/v4';
import { ORDNANCE_DIMENSIONS, PROJECTILE_COLLISION_RADIUS_M } from '../../sim/v4/ordnance_dimensions';
import { PVP_WEAPON_IDS, SF_WORLD_BOUNDS, VOXEL_SIZE_M, type PvpWeaponId, type Quat, type Vec3 } from '../../shared/v4_protocol';
import { auditWarmEmissivePalette } from '../../voxel/materials';
import { buildCybercabAsset, buildOrdnanceVoxelAsset, buildWeaponViewmodelRig, type OrdnanceAssetName } from '../../voxel/assets';
import { ORDNANCE_ASSET_NAMES } from '../../voxel/assets_ammo';
import { rotateByQuat } from '../../voxel/assets_weapon_viewmodels';
import { sampleArchitecturalDetails } from '../../voxel/architectural_detail';
import { loadSanFranciscoCity } from '../../voxel/city_stream';
import { SAN_FRANCISCO_TERRAIN } from '../city/san_francisco_city';
import { openings, point } from '../../voxel/city_survey';
import { composeViewmodelParts } from './first_person';
import { lookRotation, Ordnance } from './ordnance';
import { SceneMeshes } from './scene_meshes';
import { axisAngle, multiplyQuat, READY_WEAPON, STILL_MOTION, ViewmodelAnimator, type ViewmodelWeaponState } from './viewmodel_animator';

const params = new URLSearchParams(location.search);
const canvas = document.getElementById('view') as HTMLCanvasElement;
canvas.width = Number(params.get('w') ?? 1280);
canvas.height = Number(params.get('h') ?? 720);
canvas.style.width = `${canvas.width}px`;
canvas.style.height = `${canvas.height}px`;

const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const normalize = (a: Vec3): Vec3 => {
  const length = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / length, a[1] / length, a[2] / length];
};
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const ground = (x: number, z: number) => SAN_FRANCISCO_TERRAIN.elevationAt(x, z);
/** Half sizes of the upright oval portal aperture, as the simulation places it. */
const PORTAL_SIZE = { halfWidth: ORDNANCE_DIMENSIONS.portalAperture.halfWidthM, halfHeight: ORDNANCE_DIMENSIONS.portalAperture.halfHeightM };

interface Camera {
  position: Vec3;
  target: Vec3;
  fov: number;
}

/** Camera-space (x right, y up, z back) to world. */
function toWorld(camera: Camera, point: Vec3): Vec3 {
  const forward = normalize(sub(camera.target, camera.position));
  const right = normalize(cross(forward, [0, 1, 0]));
  const up = cross(right, forward);
  return add(add(add(camera.position, right, point[0]), up, point[1]), forward, -point[2]);
}

function emptySnapshot(): V4RenderSnapshot {
  return { projectiles: [], charges: [], portals: [], winchCables: [], vortices: [], airstrikes: [] } as unknown as V4RenderSnapshot;
}

async function main() {
  const renderer = await RumbleV4Renderer.create(canvas, {
    forceBackend: (params.get('backend') as RenderBackendKind | null) ?? undefined,
    quality: 'desktop-ultra',
    dynamicResolution: false,
  });
  renderer.resize(canvas.width, canvas.height);
  const city = await loadSanFranciscoCity();
  await renderer.streamWorld(city);
  renderer.setOverheadWires(city.layout.overheadWires);
  renderer.setWeatherPhase(0);
  const meshes = new SceneMeshes(renderer);
  const ordnance = new Ordnance(renderer);
  const world = city.world;
  // The street spot: in Bell Exchange's west opening, a north-south street lined with facades.
  const westOpening = openings.find((opening) => opening.name === 'west')!;
  const [spotX, , spotZ] = point(westOpening.x, 0, westOpening.z + 10);
  const [, , openingNorthZ] = point(westOpening.x, 0, westOpening.z - westOpening.half);
  const [, , openingSouthZ] = point(westOpening.x, 0, westOpening.z + westOpening.half);

  // Fine architectural detail volumes along this street.
  const nearbyDetails = world.architecturalDetails.filter(({ volume, origin }) =>
    origin[0] < spotX + 30 && origin[0] + volume.sx * volume.voxelSizeM > spotX - 30);

  /**
   * Solid as the game's simulation sees it: a 20 cm world voxel, or a fine architectural detail cell.
   * (In the game, SharedVoxelStore folds detail cells at least 15% full into the 20 cm field; the
   * proof samples the detail itself, which agrees on these solid facades.)
   */
  function solidAt(p: Vec3) {
    const i = Math.floor((p[0] - SF_WORLD_BOUNDS.minX) / VOXEL_SIZE_M);
    const j = Math.floor((p[1] - SF_WORLD_BOUNDS.minY) / VOXEL_SIZE_M);
    const k = Math.floor((p[2] - SF_WORLD_BOUNDS.minZ) / VOXEL_SIZE_M);
    if (world.getVoxel(i, j, k) !== 0) return true;
    for (const { volume, origin } of nearbyDetails) {
      const size = volume.voxelSizeM;
      if (volume.getVoxel(Math.floor((p[0] - origin[0]) / size), Math.floor((p[1] - origin[1]) / size), Math.floor((p[2] - origin[2]) / size))) return true;
    }
    return false;
  }

  /** The visible facade surface met by marching from `from` along ±X, with its outward normal. */
  function facadeFrom(from: Vec3, side: 1 | -1 = 1, step = 0.005): { point: Vec3; normal: Vec3; distance: number } {
    for (let t = 0; t < 20; t += step) if (solidAt(add(from, [side, 0, 0], t))) return { point: add(from, [side, 0, 0], t), normal: [-side, 0, 0], distance: t };
    throw new Error(`No facade along ${side} from ${from.join(', ')}`);
  }

  /**
   * The flattest stretch of street wall a 3 m portal frame can lie on: the sim places a portal by one
   * hit point, so the proof picks a wall whose depth varies least across the whole frame.
   */
  function flatWall(): { center: Vec3; normal: Vec3; spread: number } {
    let best: { center: Vec3; normal: Vec3; spread: number } | null = null;
    for (const side of [1, -1] as const)
      for (let z = openingNorthZ; z <= openingSouthZ; z += 0.8) {
        const base = ground(spotX, z);
        const depths: number[] = [];
        for (let du = -1.4; du <= 1.41; du += 0.7)
          for (let dv = 0.5; dv <= 3.05; dv += 0.5) {
            try { depths.push(facadeFrom([spotX, base + dv, z + du], side, 0.02).distance); } catch { depths.push(Infinity); }
          }
        const near = Math.min(...depths), spread = Math.max(...depths) - near;
        if (!Number.isFinite(spread) || near > 14) continue;
        if (!best || spread < best.spread - 0.01 || (spread < best.spread + 0.01 && Math.abs(z - spotZ) < Math.abs(best.center[2] - spotZ))) {
          const hit = facadeFrom([spotX, base + 1.6, z], side);
          best = { center: add([spotX + side * hit.distance, hit.point[1], z], hit.normal, 0.05), normal: hit.normal, spread };
        }
      }
    if (!best) throw new Error('No flat wall near the proof spot');
    return best;
  }

  // The street spot, looking north up the opening.
  const eye: Vec3 = [spotX, ground(spotX, spotZ) + 1.62, spotZ];
  const lookZ = spotZ - 40;
  const street: Camera = { position: eye, target: [spotX - 0.4, ground(spotX, lookZ) + 1.9, lookZ], fov: 68 };
  // A facade on the camera's right, for the C4, the portal and the cutter.
  const facadeZ = spotZ - 12;
  const facadeEye: Vec3 = [spotX, ground(spotX, facadeZ) + 1.5, facadeZ];
  const { point: facade, normal: facadeNormal } = facadeFrom(facadeEye);

  const cab = buildCybercabAsset();
  const cabId = renderer.addVoxelEntity(cab.volume, { pivot: cab.pivot });
  renderer.setEntityVisible(cabId, false);

  let rigShown: PvpWeaponId | null = null;
  function showViewmodel(id: PvpWeaponId | null, animator?: ViewmodelAnimator) {
    if (id !== rigShown) {
      rigShown = id;
      renderer.setViewmodelParts(id ? buildWeaponViewmodelRig(id).parts.map((part) => ({ volume: part.volume, pivot: part.pivot })) : null);
    }
    if (id && animator) renderer.setViewmodelPartPoses(composeViewmodelParts(animator.pose(), animator.partPoses(buildWeaponViewmodelRig(id))));
  }

  function muzzleWorld(camera: Camera, animator: ViewmodelAnimator, id: PvpWeaponId): Vec3 {
    const pose = animator.pose();
    const muzzle = rotateByQuat(pose.rotation, buildWeaponViewmodelRig(id).anchors.muzzle.point);
    return toWorld(camera, add(pose.offset, muzzle));
  }

  /** Run an animator through a scenario at 60 Hz. */
  function run(animator: ViewmodelAnimator, seconds: number, weapon: ViewmodelWeaponState | ((t: number) => ViewmodelWeaponState) = READY_WEAPON) {
    const steps = Math.round(seconds * 60);
    for (let n = 0; n < steps; n++) animator.update(1 / 60, STILL_MOTION, typeof weapon === 'function' ? weapon(n / 60) : weapon);
  }

  const RELOAD_SECONDS: Record<PvpWeaponId, number> = { rocket_launcher: 0.65, kinetic_carbine: 1.35, thermal_cutter: 1.2, frag_mortar: 1.65, gravity_sling: 0, portal_projector: 0 };
  const CAPACITY: Record<PvpWeaponId, number> = { rocket_launcher: 3, kinetic_carbine: 20, thermal_cutter: 1, frag_mortar: 2, gravity_sling: 1, portal_projector: 1 };
  const loaded = (id: PvpWeaponId, rounds = CAPACITY[id]): ViewmodelWeaponState => ({ ...READY_WEAPON, rounds, capacity: CAPACITY[id] });
  const reloadTo = (id: PvpWeaponId, progress: number) => (t: number): ViewmodelWeaponState => ({ ...loaded(id, 0), reloadProgress: Math.min(progress, t / RELOAD_SECONDS[id]) });

  interface Staged {
    camera: Camera;
    viewmodel: PvpWeaponId | null;
    animator?: ViewmodelAnimator;
    snapshot: V4RenderSnapshot;
    grasp?: { from: Vec3; to: Vec3 } | null;
    charges?: (position: Vec3) => Vec3 | null;
    cab?: { position: Vec3; rotation: Quat } | null;
    settleFrames?: number;
    info?: Record<string, unknown>;
    /** A fixed camera-space pose for the whole weapon, in place of the animator's. */
    pose?: { offset: Vec3; rotation: Quat };
  }

  /** Build the stage for one weapon shot: idle, fire or its reload-like third frame. */
  function weaponShot(id: PvpWeaponId, phase: 'idle' | 'fire' | 'reload'): Staged {
    const animator = new ViewmodelAnimator(id);
    animator.equip(id, true);
    const camera = street;
    const snapshot = emptySnapshot();
    const staged: Staged = { camera, viewmodel: id, animator, snapshot };
    run(animator, 1.2, loaded(id));
    if (phase === 'idle') return staged;
    const forward = normalize(sub(camera.target, camera.position));
    if (phase === 'fire') {
      switch (id) {
        case 'rocket_launcher': {
          animator.fire(id);
          run(animator, 0.05, loaded(id, 2));
          const muzzle = muzzleWorld(camera, animator, id);
          const at = add(muzzle, forward, 1.6);
          snapshot.projectiles.push({ id: 1, kind: 'rocket', position: at, velocity: [forward[0] * 40, forward[1] * 40, forward[2] * 40] });
          break;
        }
        case 'kinetic_carbine':
          for (let shot = 0; shot < 3; shot++) {
            animator.fire(id);
            run(animator, shot < 2 ? 0.1 : 0.07, loaded(id, 17 - shot));
          }
          ordnance.tracer(muzzleWorld(camera, animator, id), add(camera.position, forward, 60), false);
          break;
        case 'thermal_cutter': {
          animator.fire(id);
          run(animator, 0.03, { ...loaded(id), cutterHeat: 0.35 });
          const muzzle = muzzleWorld(camera, animator, id);
          const bite: Vec3 = [camera.position[0] - 0.3, ground(camera.position[0], camera.position[2] - 3.2) + 0.02, camera.position[2] - 3.2];
          ordnance.slag(bite, sub(muzzle, bite));
          ordnance.present(snapshot, 0.12, meshes);
          ordnance.tracer(muzzle, bite, true);
          break;
        }
        case 'frag_mortar': {
          animator.fire(id);
          run(animator, 0.06, loaded(id, 1));
          const muzzle = muzzleWorld(camera, animator, id);
          snapshot.projectiles.push({ id: 2, kind: 'mortar_shell', position: add(add(muzzle, forward, 1.3), [0, 1, 0], 0.08), velocity: [forward[0] * 24, forward[1] * 24 + 1, forward[2] * 24] });
          break;
        }
        case 'gravity_sling':
          animator.fire(id);
          run(animator, 0.08, { ...loaded(id), cooldown: 0.9 });
          break;
        case 'portal_projector': {
          animator.fire(id);
          run(animator, 0.06, { ...loaded(id), cooldown: 0.9, portalNextEnd: 1 });
          const muzzle = muzzleWorld(camera, animator, id);
          const center: Vec3 = add(camera.position, forward, 40);
          ordnance.portalPlaced(9, 0, muzzle, center);
          snapshot.portals.push({ owner: 9, end: 0, center, normal: [0, 0, 1], up: [0, 1, 0], ...PORTAL_SIZE });
          ordnance.present(snapshot, 0.035, meshes);
          break;
        }
      }
      return staged;
    }
    switch (id) {
      case 'rocket_launcher':
        run(animator, 0.65 * 0.3, reloadTo(id, 0.3));
        break;
      case 'kinetic_carbine':
        run(animator, 1.35 * 0.24, reloadTo(id, 0.24));
        break;
      case 'thermal_cutter':
        run(animator, 0.5, { ...loaded(id), cutterHeat: 1, cutterOverheated: true });
        break;
      case 'frag_mortar':
        run(animator, 1.65 * 0.42, reloadTo(id, 0.42));
        break;
      case 'gravity_sling': {
        run(animator, 0.7, { ...loaded(id), slingHolding: true, slingLift: 1 });
        const hold = add(add(camera.position, forward, 6), [0, 1, 0], 0.3);
        staged.cab = { position: add(hold, [0, -0.7, 0]), rotation: lookRotation([0.8, 0.1, 0.6]) };
        staged.grasp = { from: muzzleWorld(camera, animator, id), to: hold };
        break;
      }
      case 'portal_projector':
        run(animator, 0.3, { ...loaded(id), cooldown: 0.8, portalNextEnd: 1 });
        break;
    }
    return staged;
  }

  /**
   * A studio view of one weapon at rest: three-quarter on from the seen flank and above, the
   * composite centred and filling the frame, the sky behind it.
   */
  function heroShot(id: PvpWeaponId): Staged {
    const animator = new ViewmodelAnimator(id);
    animator.equip(id, true);
    run(animator, 1.2, loaded(id));
    const forward = normalize(sub(street.target, street.position));
    const camera: Camera = { position: street.position, target: add(add(street.position, forward, 40), [0, 1, 0], 14), fov: 18 };
    const { volume, pivot } = buildWeaponViewmodelRig(id).composite;
    const size = volume.voxelSizeM;
    const turn = multiplyQuat(multiplyQuat(axisAngle([0, 1, 0], 0.78), axisAngle([1, 0, 0], 0.3)), axisAngle([0, 1, 0], Math.PI));
    // Fit the turned bounding box to the frame: project its eight corners and solve for the offset that centres
    // them and fills 88% of the tighter frame axis, so tall rigs and long rigs frame alike.
    const corners: Vec3[] = [];
    for (const x of [0, volume.sx]) for (const y of [0, volume.sy]) for (const z of [0, volume.sz])
      corners.push(rotateByQuat(turn, [(x - pivot[0]) * size, (y - pivot[1]) * size, (z - pivot[2]) * size]));
    const tanY = Math.tan((camera.fov * Math.PI) / 360);
    const tanX = tanY * (canvas.width / canvas.height);
    const offset: Vec3 = [0, 0, -2];
    for (let step = 0; step < 40; step++) {
      let [uMin, uMax, vMin, vMax, depth] = [Infinity, -Infinity, Infinity, -Infinity, 0];
      for (const corner of corners) {
        const z = -(corner[2] + offset[2]);
        const u = (corner[0] + offset[0]) / z;
        const v = (corner[1] + offset[1]) / z;
        [uMin, uMax, vMin, vMax, depth] = [Math.min(uMin, u), Math.max(uMax, u), Math.min(vMin, v), Math.max(vMax, v), depth + z / 8];
      }
      offset[0] -= ((uMin + uMax) / 2) * depth;
      offset[1] -= ((vMin + vMax) / 2) * depth;
      const scale = Math.max((uMax - uMin) / (1.76 * tanX), (vMax - vMin) / (1.76 * tanY));
      offset[2] -= depth * (scale - 1) * 0.7;
    }
    return { camera, viewmodel: id, animator, snapshot: emptySnapshot(), pose: { offset, rotation: turn } };
  }

  /** Close views of the ordnance itself. */
  function ammoShot(name: string): Staged {
    const snapshot = emptySnapshot();
    const lookAt = (position: Vec3, target: Vec3, fov: number): Camera => ({ position, target, fov });
    switch (name) {
      case 'rocket': {
        const camera = lookAt(eye, add(eye, [0, -0.1, -1]), 34);
        const at = add(eye, [0.05, -0.12, -1.25]);
        const travel = normalize([1, 0.05, 0.35]);
        snapshot.projectiles.push({ id: 11, kind: 'rocket', position: at, velocity: [travel[0] * 40, travel[1] * 40, travel[2] * 40] });
        return { camera, viewmodel: null, snapshot };
      }
      case 'mortar': {
        const groundAt = ground(eye[0], eye[2] - 1.2);
        const camera = lookAt(eye, [eye[0], groundAt + 0.25, eye[2] - 1.2], 34);
        snapshot.projectiles.push({ id: 12, kind: 'mortar_shell', position: [eye[0] + 0.08, groundAt + 0.34, eye[2] - 1.15], velocity: [6, 2, -3] });
        ordnance.bounceSparks([eye[0] - 0.12, groundAt, eye[2] - 1.3]);
        ordnance.present(snapshot, 0.07, meshes);
        return { camera, viewmodel: null, snapshot };
      }
      case 'c4': {
        const n = facadeNormal;
        const onWall = add(add(facade, n, ORDNANCE_DIMENSIONS.breachCharge.surfaceStandoffM), [0, 1, 0], 0.15);
        const camera = lookAt(add(add(onWall, n, 1.05), [0, 0.15, 0.35]), onWall, 40);
        const floor: Vec3 = [onWall[0] - 0.4 * n[0], ground(onWall[0], onWall[2]) + ORDNANCE_DIMENSIONS.breachCharge.surfaceStandoffM, onWall[2] + 0.45];
        snapshot.charges.push({ id: 21, owner: 1, position: onWall, stuck: true, armed: true }, { id: 22, owner: 1, position: floor, stuck: true, armed: true });
        const charges = (position: Vec3): Vec3 => (position === onWall ? n : [0, 1, 0]);
        // Step to a moment when the armed lamps blink on.
        for (let step = 0; step < 16 && !('breach_charge_lamp' in ordnance.counts() && ordnance.counts().breach_charge_lamp === 2); step++)
          ordnance.present(snapshot, 1 / 32, meshes, { chargeSurface: charges });
        return { camera, viewmodel: null, snapshot, charges };
      }
      case 'portal': {
        // As CombatSystem places a portal: 0.05 m off the wall, bottom edge 0.02 m above the street.
        const wall = flatWall();
        const n = wall.normal;
        const settle = (center: Vec3): Vec3 => [center[0], Math.max(center[1], ground(center[0], center[2]) + PORTAL_SIZE.halfHeight + 0.02), center[2]];
        const center = settle(wall.center);
        const camera = lookAt(add(add(center, n, 7.2), [0, 0.1, 1.6]), add(center, [0, -0.15, 0.55]), 58);
        snapshot.portals.push({ owner: 3, end: 1, center, normal: n, up: [0, 1, 0], ...PORTAL_SIZE });
        // A second Portal Ring shot: its disc is in flight, 45% of the way to the wall beside the rim.
        const target = add(center, [0, 0.2, 1.9]);
        const from = add(add(camera.position, [0.45, -0.55, 0]), n, -0.8);
        snapshot.portals.push({ owner: 4, end: 0, center: target, normal: n, up: [0, 1, 0], ...PORTAL_SIZE });
        ordnance.portalPlaced(4, 0, from, target);
        ordnance.present(snapshot, 0.45 * Math.hypot(...sub(target, from)) / ORDNANCE_DIMENSIONS.portalDisc.speedMps, meshes);
        return { camera, viewmodel: null, snapshot, info: { wallSpreadM: wall.spread, center } };
      }
      case 'carbine': {
        const animator = new ViewmodelAnimator('kinetic_carbine');
        animator.equip('kinetic_carbine', true);
        run(animator, 1, loaded('kinetic_carbine'));
        const camera = { ...street, fov: 46 };
        for (let shot = 0; shot < 4; shot++) {
          animator.fire('kinetic_carbine');
          run(animator, shot < 3 ? 0.1 : 0.075, loaded('kinetic_carbine', 12 - shot));
        }
        const forward = normalize(sub(camera.target, camera.position));
        const muzzle = muzzleWorld(camera, animator, 'kinetic_carbine');
        ordnance.tracer(muzzle, add(add(camera.position, forward, 70), [0.6, 0, 0]), false);
        ordnance.present(snapshot, 0.012, meshes);
        ordnance.tracer(muzzle, add(add(camera.position, forward, 70), [-0.4, 0.3, 0]), false);
        ordnance.present(snapshot, 0.004, meshes);
        return { camera, viewmodel: 'kinetic_carbine', animator, snapshot };
      }
      case 'cutter': {
        const n = facadeNormal;
        const bite = add(facade, [0, 1, 0], 0.15);
        const position = add(add(bite, n, 2.3), [0, 0.1, 0.25]);
        const camera = lookAt(position, bite, 52);
        const animator = new ViewmodelAnimator('thermal_cutter');
        animator.equip('thermal_cutter', true);
        run(animator, 1, { ...loaded('thermal_cutter'), cutterHeat: 0.7 });
        animator.fire('thermal_cutter');
        run(animator, 0.03, { ...loaded('thermal_cutter'), cutterHeat: 0.75 });
        const muzzle = muzzleWorld(camera, animator, 'thermal_cutter');
        // A held cut: earlier slag still in flight, then the live beam biting with its fresh spray.
        for (let n2 = 0; n2 < 4; n2++) {
          ordnance.slag(bite, sub(muzzle, bite));
          ordnance.present(snapshot, 0.045, meshes);
        }
        ordnance.tracer(muzzle, bite, true);
        ordnance.present(snapshot, 0.012, meshes);
        return { camera, viewmodel: 'thermal_cutter', animator, snapshot };
      }
    }
    throw new Error(`Unknown ammo shot ${name}`);
  }

  const shots = [
    ...PVP_WEAPON_IDS.flatMap((id) => (['idle', 'fire', 'reload'] as const).map((phase) => `${id}:${phase}`)),
    ...['rocket', 'mortar', 'c4', 'portal', 'carbine', 'cutter'].map((name) => `ammo:${name}`),
    ...PVP_WEAPON_IDS.map((id) => `hero:${id}`),
  ];

  async function take(name: string) {
    const [kind, phase] = name.split(':');
    const staged = kind === 'ammo' ? ammoShot(phase) : kind === 'hero' ? heroShot(phase as PvpWeaponId) : weaponShot(kind as PvpWeaponId, phase as 'idle' | 'fire' | 'reload');
    renderer.setCamera(staged.camera.position, staged.camera.target, staged.camera.fov);
    showViewmodel(staged.viewmodel, staged.pose ? undefined : staged.animator);
    if (staged.viewmodel && staged.pose && staged.animator)
      renderer.setViewmodelPartPoses(composeViewmodelParts(staged.pose, staged.animator.partPoses(buildWeaponViewmodelRig(staged.viewmodel))));
    renderer.setEntityVisible(cabId, Boolean(staged.cab));
    if (staged.cab) renderer.setEntityTransform(cabId, staged.cab.position, staged.cab.rotation);
    const frames = staged.settleFrames ?? 48;
    let meshInstances = 0;
    for (let frame = 0; frame < frames; frame++) {
      meshes.begin();
      ordnance.present(staged.snapshot, 0, meshes, { grasp: staged.grasp ?? null, chargeSurface: staged.charges });
      meshes.commit();
      meshInstances = (meshes as unknown as { instances: unknown[] }).instances.length;
      renderer.update(1 / 60);
      renderer.render();
      await renderer.finish();
    }
    const info = {
      name,
      viewmodelParts: staged.viewmodel ? buildWeaponViewmodelRig(staged.viewmodel).parts.length : 0,
      viewmodelShown: staged.viewmodel,
      /** Smooth meshes this frame: beams only. No hand or arm mesh exists anywhere. */
      meshInstances,
      ordnance: ordnance.counts(),
      ...staged.info,
    };
    // Clear world ordnance for the next shot.
    meshes.begin();
    ordnance.present(emptySnapshot(), 5, meshes);
    meshes.commit();
    return info;
  }

  /** Measured sizes of every ordnance sculpt against the collision table. */
  function audit() {
    const sizes: Record<string, { voxels: number[]; metres: number[]; radialHalfExtentM: number; boundingRadiusM: number; belowPivotM: number }> = {};
    for (const name of ORDNANCE_ASSET_NAMES as readonly OrdnanceAssetName[]) {
      const asset = buildOrdnanceVoxelAsset(name);
      const v = asset.volume;
      let radial = 0, bounding = 0;
      for (let z = 0; z < v.sz; z++)
        for (let y = 0; y < v.sy; y++)
          for (let x = 0; x < v.sx; x++) {
            if (!v.data[x + v.sx * (y + v.sy * z)]) continue;
            // Farthest corner of this voxel from the pivot.
            const dx = Math.max(Math.abs(x - asset.pivot[0]), Math.abs(x + 1 - asset.pivot[0]));
            const dy = Math.max(Math.abs(y - asset.pivot[1]), Math.abs(y + 1 - asset.pivot[1]));
            const dz = Math.max(Math.abs(z - asset.pivot[2]), Math.abs(z + 1 - asset.pivot[2]));
            radial = Math.max(radial, dx, dy);
            bounding = Math.max(bounding, Math.hypot(dx, dy, dz));
          }
      sizes[name] = { voxels: [v.sx, v.sy, v.sz], metres: [v.sx, v.sy, v.sz].map((d) => d * v.voxelSizeM), radialHalfExtentM: radial * v.voxelSizeM, boundingRadiusM: bounding * v.voxelSizeM, belowPivotM: asset.pivot[1] * v.voxelSizeM };
    }
    // Viewmodels are hand-free: no rig carries a hand, arm or finger part.
    const rigs = PVP_WEAPON_IDS.map((id) => buildWeaponViewmodelRig(id));
    const partNames = rigs.flatMap((rig) => rig.parts.map((part) => `${rig.id}.${part.name}`));
    const handParts = partNames.filter((name) => /\b(hand|arm|finger|thumb|palm|glove)\d*\b/i.test(name.split('.')[1]));
    const rigStats = rigs.map((rig) => ({
      id: rig.id,
      voxelSizeM: rig.voxelSizeM,
      parts: rig.parts.length,
      partVoxelSizes: [...new Set(rig.parts.map((part) => part.volume.voxelSizeM))],
      solidVoxels: rig.parts.reduce((sum, part) => sum + part.volume.solidCount, 0),
      compositeSolidVoxels: rig.composite.volume.solidCount,
      compositeMetres: [rig.composite.volume.sx, rig.composite.volume.sy, rig.composite.volume.sz].map((d) => d * rig.voxelSizeM),
    }));
    return {
      sizes, table: ORDNANCE_DIMENSIONS, collisionRadius: PROJECTILE_COLLISION_RADIUS_M, warmPaletteOffenders: auditWarmEmissivePalette(),
      rigs: rigs.length, partCount: partNames.length, partNames, handParts, rigStats,
    };
  }

  /** Distance along the facade ray to the first collision voxel and to the first fine detail cell. */
  function probeFacade() {
    let solidM: number | null = null, detailM: number | null = null;
    for (let t = 0; t < 30 && (solidM === null || detailM === null); t += 0.005) {
      const p = add(facadeEye, [1, 0, 0], t);
      const i = Math.floor((p[0] - SF_WORLD_BOUNDS.minX) / VOXEL_SIZE_M);
      const j = Math.floor((p[1] - SF_WORLD_BOUNDS.minY) / VOXEL_SIZE_M);
      const k = Math.floor((p[2] - SF_WORLD_BOUNDS.minZ) / VOXEL_SIZE_M);
      if (solidM === null && world.getVoxel(i, j, k) !== 0) solidM = t;
      if (detailM === null && sampleArchitecturalDetails(world, p)) detailM = t;
    }
    return { facadeEye, facade, facadeNormal, solidM, detailM };
  }

  /**
   * GPU frame time on the Bell Exchange street with one weapon held at rest (or none): the median
   * and 90th percentile of `frames` timed frames after a short warm-up.
   */
  async function timing(id: PvpWeaponId | null, frames = 90) {
    renderer.setCamera(street.position, street.target, street.fov);
    renderer.setEntityVisible(cabId, false);
    const animator = new ViewmodelAnimator(id ?? 'rocket_launcher');
    if (id) {
      animator.equip(id, true);
      run(animator, 1.2, loaded(id));
    }
    showViewmodel(id, id ? animator : undefined);
    const readings: number[] = [];
    for (let frame = 0; frame < frames + 20; frame++) {
      meshes.begin();
      meshes.commit();
      renderer.update(1 / 60);
      renderer.render();
      await renderer.finish();
      const ms = renderer.stats().gpuFrameMs;
      if (frame >= 20 && ms !== null) readings.push(ms);
    }
    readings.sort((a, b) => a - b);
    const at = (q: number) => readings[Math.min(readings.length - 1, Math.floor(q * readings.length))] ?? null;
    return { weapon: id, frames: readings.length, medianMs: at(0.5), p90Ms: at(0.9) };
  }

  Object.assign(window, { __weaponsProof: { shots, take, audit, probeFacade, timing, backend: renderer.backendKind } });
}

const ready = main();
Object.assign(window, { __weaponsProofReady: ready.then(() => true, (error) => { console.error(error); return String(error); }) });
