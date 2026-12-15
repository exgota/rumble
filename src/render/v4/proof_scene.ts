/**
 * San Francisco v4 proof scene: the multi-block micro-voxel slice, hero entities and six shots
 * matched against the locked VisDev boards.
 *   1 upper_california_golden   Upper California St downhill establishing, weatherPhase 0.85 (visdev_1)
 *   2 upper_california_control  same view at weatherPhase 0.0 (Control): seamless cycle proof
 *   3 victorian_crater_sunbeam  fresh crater in a Painted Lady side wall: jagged plaster, exposed
 *                               studs, live low sun pouring into the room through dust
 *   4 embarcadero_plaza_wide    Embarcadero promenade toward the pyramid plaza, Cybercabs + cable car
 *   5 hero_showcase             Cybercab, cable car, crash-test dummy, launcher (+3 viewmodels), zero blue glow
 *   6 victorian_collapse        upper facade slab sheared off and tipping, blackbody fireball, dust,
 *                               airborne cable car off broken rails, ragdoll dummies (visdev_2)
 * Shots render in the order 1, 2, 4, 5, 3, 6 because 3 and 6 carve the world; the board sorts by number.
 */
import { VOXEL_SIZE_M, VoxelMat, type DynamicVoxelIslandDesc, type Quat, type Vec3 } from '../../shared/v4_protocol';
import { extractFloatingIslands } from '../../voxel/carve';
import type { CityStream } from '../../voxel/city_stream';
import { buildSanFranciscoVoxelWorld } from '../../voxel/city';
import { californiaStreetSurfaceY, type GroundPose, type VictorianHouseInfo } from '../../voxel/city_layout';
import { RAIL_CELLS } from '../../voxel/city_ground';
import {
  buildCableCarAsset,
  buildCrashTestDummyParts,
  buildCybercabAsset,
  buildWeaponViewmodelAsset,
  type CrashDummyPart,
  type CrashDummyPartName,
  type HeroVoxelAsset,
  type ViewmodelWeaponId,
} from '../../voxel/assets';
import { Appearance } from '../../voxel/materials';
import { Sculptor, VoxelVolume } from '../../voxel/sculpt';
import { fbm3 } from '../../voxel/noise';
import { chipArc, connectedParts, crackVolume, emberPlume, fractureVoxels, heapRubble, type CellBounds, type FragmentPose, type RemovedCell } from '../../voxel/structural_damage';
import { QUALITY_PRESETS } from './quality';
import { VoxelWorld, WORLD_ORIGIN } from '../../voxel/world';
import type { ProofScene } from './proof_entry';
import type { RumbleV4Renderer } from './renderer';
import { add, cross, normalize, quatFromAxisAngle, quatFromYawPitchRoll, quatMultiply, quatRotate, scale, sub } from './math';

const deg = (d: number): number => (d * Math.PI) / 180;
const rx = (a: number): Quat => quatFromAxisAngle([1, 0, 0], a);
const ry = (a: number): Quat => quatFromAxisAngle([0, 1, 0], a);
const rz = (a: number): Quat => quatFromAxisAngle([0, 0, 1], a);
/** Yaw that turns an asset's local +Z (nose / muzzle) toward a horizontal world direction. */
const yawToward = (dir: Vec3): number => Math.atan2(dir[0], dir[2]);
/** GroundPose pitch is positive nose-up; a right-hand rotation about local +X pitches +Z nose-down. */
const poseRotation = (pose: GroundPose): Quat => quatFromYawPitchRoll(pose.yawRad, -(pose.pitchRad ?? 0), 0);

type DummyPose = Partial<Record<CrashDummyPartName, Quat>>;

const STANDING: DummyPose = {
  upper_arm_l: rz(deg(-8)),
  upper_arm_r: rz(deg(8)),
  fore_arm_l: rx(deg(-15)),
  fore_arm_r: rx(deg(-15)),
  head: ry(deg(12)),
};

const RAGDOLL_FLAIL_A: DummyPose = {
  pelvis: quatMultiply(rx(deg(-35)), rz(deg(25))),
  torso: rx(deg(20)),
  head: rx(deg(-25)),
  upper_arm_l: rz(deg(-120)),
  fore_arm_l: rx(deg(-60)),
  upper_arm_r: quatMultiply(rz(deg(140)), rx(deg(30))),
  fore_arm_r: rx(deg(-40)),
  thigh_l: rx(deg(-70)),
  shin_l: rx(deg(80)),
  thigh_r: quatMultiply(rx(deg(40)), rz(deg(30))),
  shin_r: rx(deg(35)),
};

const RAGDOLL_FLAIL_B: DummyPose = {
  pelvis: quatMultiply(rx(deg(60)), rz(deg(-40))),
  torso: rx(deg(-25)),
  head: rz(deg(20)),
  upper_arm_l: quatMultiply(rz(deg(-70)), rx(deg(-80))),
  fore_arm_l: rx(deg(-90)),
  upper_arm_r: rz(deg(95)),
  fore_arm_r: rx(deg(-20)),
  thigh_l: quatMultiply(rx(deg(-30)), rz(deg(-35))),
  shin_l: rx(deg(20)),
  thigh_r: rx(deg(-95)),
  shin_r: rx(deg(100)),
};

interface DummyInstance {
  ids: Map<CrashDummyPartName, number>;
}

function spawnDummy(renderer: RumbleV4Renderer, parts: CrashDummyPart[]): DummyInstance {
  const ids = new Map<CrashDummyPartName, number>();
  for (const part of parts) ids.set(part.name, renderer.addVoxelEntity(part.asset.volume, { pivot: part.asset.pivot }));
  for (const id of ids.values()) renderer.setEntityVisible(id, false);
  return { ids };
}

/** Forward kinematics: root transform at the soles, joint rotations composed down the hierarchy. */
function poseDummy(renderer: RumbleV4Renderer, dummy: DummyInstance, parts: CrashDummyPart[], rootPos: Vec3, rootRot: Quat, pose: DummyPose): void {
  const placed = new Map<CrashDummyPartName, { p: Vec3; q: Quat }>();
  for (const part of parts) {
    const parent = part.parent ? placed.get(part.parent)! : { p: rootPos, q: rootRot };
    const p = add(parent.p, quatRotate(parent.q, part.jointOffsetM));
    const q = quatMultiply(parent.q, pose[part.name] ?? [0, 0, 0, 1]);
    placed.set(part.name, { p, q });
    const id = dummy.ids.get(part.name)!;
    renderer.setEntityTransform(id, p, q);
    renderer.setEntityVisible(id, true);
  }
}

function hideDummy(renderer: RumbleV4Renderer, dummy: DummyInstance): void {
  for (const id of dummy.ids.values()) renderer.setEntityVisible(id, false);
}

const solidAt = (world: VoxelWorld, p: Vec3): boolean => {
  const [i, j, k] = VoxelWorld.toVoxel(p[0], p[1], p[2]);
  return world.get(i, j, k) !== 0;
};

/** First solid point marching from `from` along `dir` (metres), or null. */
function probe(world: VoxelWorld, from: Vec3, dir: Vec3, maxM: number): Vec3 | null {
  const d = normalize(dir);
  for (let t = 0; t < maxM; t += VOXEL_SIZE_M * 0.5) {
    const p = add(from, scale(d, t));
    if (solidAt(world, p)) return p;
  }
  return null;
}

/** World y of the top surface of the first solid voxel below (x, fromY, z). */
function groundY(world: VoxelWorld, x: number, z: number, fromY = 40): number {
  const [i, j0, k] = VoxelWorld.toVoxel(x, fromY, z);
  for (let j = j0; j >= 0; j--) if (world.get(i, j, k) !== 0) return WORLD_ORIGIN[1] + (j + 1) * VOXEL_SIZE_M;
  return 0;
}

/** Nudge a camera position upward until a small box around it is free of voxels. */
function clearCamera(world: VoxelWorld, p: Vec3): Vec3 {
  let c = p;
  for (let tries = 0; tries < 30; tries++) {
    let blocked = false;
    for (const dx of [-0.25, 0.25]) for (const dy of [-0.25, 0.25]) for (const dz of [-0.25, 0.25]) if (solidAt(world, add(c, [dx, dy, dz]))) blocked = true;
    if (!blocked) return c;
    c = add(c, [0, 0.4, 0]);
  }
  return c;
}

/** Pivot at the bottom centre of an asset's volume (for props resting on a surface). */
function bottomCentre(asset: HeroVoxelAsset): Vec3 {
  return [asset.volume.sx / 2, 0, asset.volume.sz / 2];
}

export async function createProofScene(renderer: RumbleV4Renderer, stream?: Promise<CityStream>): Promise<ProofScene> {
  const t0 = performance.now();
  const city = await stream;
  const { world, layout } = city ?? buildSanFranciscoVoxelWorld(1337);
  const worldMs = performance.now() - t0;
  const sculpt = new Sculptor(world);

  // ---- hero showcase staging (the camera basis decides where everything stands) ----
  const showcaseGround = layout.heroShowcaseArea.center[1];
  const showcaseCam: Vec3 = [16, showcaseGround + 1.65, -78];
  const showcaseTarget: Vec3 = [17.5, showcaseGround + 0.8, -64];
  const scFwd = normalize([showcaseTarget[0] - showcaseCam[0], 0, showcaseTarget[2] - showcaseCam[2]]);
  const scRight = normalize(cross(scFwd, [0, 1, 0]));
  const onShowcase = (forward: number, right: number): Vec3 => {
    const p = add(add(showcaseCam, scale(scFwd, forward)), scale(scRight, right));
    return [p[0], groundY(world, p[0], p[2], showcaseGround + 3), p[2]];
  };
  // Display table (static voxels): gunmetal top on timber legs with a trim apron, 2.2 x 1.0 x 1.0 m.
  const tableCenter = onShowcase(3.7, 1.55);
  {
    const [ci, cj, ck] = VoxelWorld.toVoxel(tableCenter[0], tableCenter[1] + 0.01, tableCenter[2]);
    const halfAlong = 5;
    const halfDeep = 2;
    sculpt.box(ci - halfAlong, cj, ck - halfDeep - 1, ci + halfAlong + 1, cj + 4, ck + halfDeep + 1, (x, y, z) =>
      (x === ci - halfAlong || x === ci + halfAlong) && (z === ck - halfDeep - 1 || z === ck + halfDeep) ? VoxelMat.WoodStud : y === cj + 3 ? VoxelMat.WoodTrim : 0,
    );
    sculpt.box(ci - halfAlong, cj + 4, ck - halfDeep - 1, ci + halfAlong + 1, cj + 5, ck + halfDeep + 1, VoxelMat.MetalGunmetal);
  }
  const tableTop = tableCenter[1] + 5 * VOXEL_SIZE_M;

  const t1 = performance.now();
  let corridorReadyMs = 0;
  const uploading = city ? renderer.streamWorld(city, () => { corridorReadyMs = performance.now(); }) : renderer.setWorld(world);
  renderer.setOverheadWires(layout.overheadWires);

  const cab = city?.assets.cab ?? buildCybercabAsset();
  const silver = city?.assets.silver ?? buildCybercabAsset('silver');
  // The cabs flanking the establishing view wear pale champagne satin over the same 2.5 cm cells,
  // so the stream keeps its contract and the silver finish stays available.
  const champagne: HeroVoxelAsset = { ...silver, volume: new VoxelVolume(silver.volume.sx, silver.volume.sy, silver.volume.sz, silver.volume.voxelSizeM) };
  champagne.volume.data.set(silver.volume.data.map((material) => (material === Appearance.Silver ? Appearance.ChampagneSatin : material)));
  const cableCar = city?.assets.cableCar ?? buildCableCarAsset();
  const dummyParts = buildCrashTestDummyParts();
  const weaponIds: ViewmodelWeaponId[] = ['rocket_launcher', 'structural_winch', 'gravity_sling', 'portal_projector'];
  const weapons = Object.fromEntries(weaponIds.map((id) => [id, buildWeaponViewmodelAsset(id)])) as Record<ViewmodelWeaponId, HeroVoxelAsset>;
  const launcher = weapons.rocket_launcher;

  // ---- persistent traffic: layout placements + Embarcadero boulevard cabs ----
  const traffic: Array<{ id: number; position: Vec3; rotation: Quat }> = [];
  const addTraffic = (asset: HeroVoxelAsset, position: Vec3, rotation: Quat) =>
    traffic.push({ id: renderer.addVoxelEntity(asset.volume, { pivot: asset.pivot, position, rotation }), position, rotation });
  for (const pose of layout.placements.cybercabsParked) addTraffic(pose.position[2] > 55 ? champagne : cab, pose.position, poseRotation(pose));
  for (const pose of layout.placements.cybercabsDriving) addTraffic(cab, pose.position, poseRotation(pose));
  for (const pose of layout.placements.cableCars) addTraffic(cableCar, pose.position, poseRotation(pose));
  for (const [x, z, yaw] of [
    [-6, -91.6, Math.PI / 2],
    [24, -91.6, Math.PI / 2],
    [10, -84.4, -Math.PI / 2],
    [-22, -84.4, -Math.PI / 2],
  ] as const)
    addTraffic(cab, [x, groundY(world, x, z, 6), z], ry(yaw));
  const showTraffic = (hideNear: Vec3[] = [], radius = 0) => {
    for (const t of traffic) {
      const near = hideNear.some((c) => Math.hypot(t.position[0] - c[0], t.position[1] - c[1], t.position[2] - c[2]) < radius);
      renderer.setEntityVisible(t.id, !near);
    }
  };

  // ---- showcase entities (visible only in shot 5) ----
  const showcaseIds: number[] = [];
  {
    const cabPos = onShowcase(8.6, -1.6);
    showcaseIds.push(renderer.addVoxelEntity(cab.volume, { pivot: cab.pivot, position: cabPos, rotation: ry(yawToward(add(scale(scFwd, -1), scale(scRight, 0.75)))) }));
    const carPos = onShowcase(15.5, -4.8);
    showcaseIds.push(
      renderer.addVoxelEntity(cableCar.volume, { pivot: cableCar.pivot, position: carPos, rotation: ry(yawToward(add(scRight, scale(scFwd, -0.42)))) }),
    );
    // Weapons on the table, muzzles toward screen-left (side profiles): launcher on the front row,
    // the other three viewmodels on the back row.
    const muzzleYaw = yawToward(scale(scRight, -1)) + deg(-14);
    const front = add(tableCenter, scale(scFwd, -0.18));
    showcaseIds.push(renderer.addVoxelEntity(launcher.volume, { pivot: bottomCentre(launcher), position: [front[0], tableTop, front[2]], rotation: ry(muzzleYaw) }));
    weaponIds.slice(1).forEach((id, n) => {
      const p = add(add(tableCenter, scale(scFwd, 0.3)), scale(scRight, (n - 1) * 0.66));
      showcaseIds.push(renderer.addVoxelEntity(weapons[id].volume, { pivot: bottomCentre(weapons[id]), position: [p[0], tableTop, p[2]], rotation: ry(muzzleYaw + deg(8)) }));
    });
    for (const id of showcaseIds) renderer.setEntityVisible(id, false);
  }
  const showcaseDummy = spawnDummy(renderer, dummyParts);
  const flyingDummyA = spawnDummy(renderer, dummyParts);
  const flyingDummyB = spawnDummy(renderer, dummyParts);
  const airborneCable = renderer.addVoxelEntity(cableCar.volume, { pivot: cableCar.pivot });
  renderer.setEntityVisible(airborneCable, false);

  const setShowcase = (on: boolean) => {
    for (const id of showcaseIds) renderer.setEntityVisible(id, on);
    if (on) poseDummy(renderer, showcaseDummy, dummyParts, onShowcase(5.9, 0.55), ry(yawToward(add(scale(scFwd, -1), scale(scRight, -0.35)))), STANDING);
    else hideDummy(renderer, showcaseDummy);
  };
  const resetTransient = () => {
    renderer.clearDebris();
    renderer.clearExplosions();
    hideDummy(renderer, flyingDummyA);
    hideDummy(renderer, flyingDummyB);
    renderer.setEntityVisible(airborneCable, false);
  };
  const equipViewmodel = (on: boolean) => {
    // Camera space: +x right, +y up, -z forward. Yaw PI turns the +Z end forward. Aimed almost
    // straight ahead and dipped a few degrees, the prop reads alone from the lower right (visdev_1
    // framing) and its underside stays tucked behind the casing or below the frame.
    if (on) renderer.setViewmodel(launcher.volume, launcher.pivot, [0.415, -0.555, -0.92], quatMultiply(ry(Math.PI - deg(4.0)), rx(deg(4.0))));
    else renderer.setViewmodel(null);
  };
  const resetShot = (r: RumbleV4Renderer, phase: number, viewmodel: boolean) => {
    for (const t of traffic) r.setEntityTransform(t.id, t.position, t.rotation);
    resetTransient();
    setShowcase(false);
    showTraffic();
    equipViewmodel(viewmodel);
    r.setWeatherPhase(phase);
  };

  const establishing = layout.cameraAnchors.upperCaliforniaEstablishing;
  const californiaHouses = layout.houses.filter((h) => h.street === 'california' && h.style !== 'commercial');

  const ease = (from: number, to: number, value: number) => {
    const x = Math.min(1, Math.max(0, (value - from) / (to - from)));
    return x * x * (3 - 2 * x);
  };

  /**
   * Visual-only damage applied after the 59 timed mutations: a torn side and snapped gable on the
   * detached slab, ragged framing on the standing remainder, and a heap of broken material at its
   * foot. These are authored voxel edits, not additional benchmark work or a physics result.
   */
  const fractureCollapse = async (r: RumbleV4Renderer, shell: {
    house: VictorianHouseInfo; facade: number; back: number; bottom: number;
    slab: DynamicVoxelIslandDesc; slabId: number; velocity: Vec3; spin: Vec3;
  }) => {
    const { house, facade, back, bottom, slab, velocity, spin } = shell;
    const [, f1, , attic] = house.floorTopY;
    const zc = (house.min[2] + house.max[2]) / 2;
    const downhill = house.min[2];

    // -- detached slab: tear open the downhill side, then crack the gable off --
    const volume = VoxelVolume.fromIslandDesc(slab);
    const origin: Vec3 = sub(slab.position, scale(slab.dims as Vec3, VOXEL_SIZE_M / 2));
    const centreOf = (axis: number, cell: number) => origin[axis] + (cell + 0.5) * VOXEL_SIZE_M;
    const tear = fractureVoxels(volume, { min: [0, 0, 0], max: [volume.sx, volume.sy, volume.sz] }, (i, j, k) => {
      const x = centreOf(0, i), y = centreOf(1, j), z = centreOf(2, k);
      const rag = (fbm3(y * 1.15, z * 1.3, x * 0.45, 3, 611) - 0.5) * 3.2;
      const u = z - downhill;
      // Narrow above the eaves so the snapped gable keeps a readable triangle.
      const width = (2.2 + 1.5 * ease(0.5, 5.5, y - f1) + rag) * (1 - 0.6 * ease(attic - 0.6, attic + 0.8, y));
      const reach = 1.2 + 3.0 * Math.max(0, 1 - Math.max(0, u / Math.max(0.4, width)) ** 3) + rag * 0.7;
      const room = Math.min(width - u, x - (facade - reach));
      // A full-depth bite under the eave breaks the roof line against the sky.
      const notch = Math.min(1.5 + rag * 0.6 - u, y - (attic - 2.6 + rag));
      return Math.max(room, notch) / VOXEL_SIZE_M;
    }, { seed: 611, grainAxis: 0, splinterCells: 11 });
    const crackY = (z: number, x: number) => attic + 0.35 - 0.1 * (z - zc) + (fbm3(z * 1.6, x * 1.2, 0.7, 3, 613) - 0.5) * 1.4;
    const crack = crackVolume(volume, (i, k) => (crackY(centreOf(2, k), centreOf(0, i)) - origin[1]) / VOXEL_SIZE_M - 0.5, 613);

    const slabCentre = slab.position;
    const parts = connectedParts(volume);
    r.removeEntity(shell.slabId);
    const removed: RemovedCell[] = [...tear, ...crack];
    const loose: FragmentPose[] = [];
    const partVoxels: number[] = [];
    // Scraps become loose chips so they never occupy rows of the 96-entity table.
    const spill = (voxels: Uint8Array, dims: Vec3, corner: Vec3, motion: Vec3) => {
      for (let n = 0; n < voxels.length; n += 1) {
        const material = voxels[n] & 63;
        if (!material || n % 3) continue;
        const cell: Vec3 = [n % dims[0], Math.floor(n / dims[0]) % dims[1], Math.floor(n / (dims[0] * dims[1]))];
        loose.push({
          position: add(corner, scale(add(cell, [0.5, 0.5, 0.5]), VOXEL_SIZE_M)),
          velocity: motion, rotation: [0, 0, 0, 1], size: VOXEL_SIZE_M, material, resting: false, life: 8,
        });
      }
    };
    parts.forEach((part, index) => {
      const dims: Vec3 = [part.volume.sx, part.volume.sy, part.volume.sz];
      const position = add(origin, scale(add(part.offset, scale(dims, 0.5)), VOXEL_SIZE_M));
      // Every part starts with the rigid motion of the slab it broke from.
      const motion = add(velocity, cross(spin, sub(position, slabCentre)));
      if (index < 8 && part.solid >= 60) {
        // The snapped gable settles into the tear instead of riding rigidly on the slab.
        const gable = position[1] > attic + 0.6;
        const id = r.addVoxelEntity(part.volume, { pivot: scale(dims, 0.5), position });
        r.setEntityMotion(id, gable ? add(motion, [-1.1, -0.9, -1.1]) : motion, gable ? add(spin, [-0.5, 0.15, 0.25]) : spin);
        partVoxels.push(part.solid);
        return;
      }
      spill(part.volume.data, dims, add(origin, scale(part.offset, VOXEL_SIZE_M)), motion);
    });

    // -- standing remainder: ragged floors and walls instead of the flat beam planes --
    const cells = (min: Vec3, max: Vec3): CellBounds => ({ min: VoxelWorld.toVoxel(...min), max: VoxelWorld.toVoxel(...max) });
    const face = cells([back - 4.6, bottom, house.min[2] + 0.2], [back + 0.2, house.max[1] + 1.2, house.max[2] - 0.2]);
    const faceTorn = fractureVoxels(world, face, (i, j, k) => {
      const [x, y, z] = VoxelWorld.toWorld(i, j, k);
      const rag = 0.2 + Math.max(0, fbm3(z * 0.85, y * 0.65, 3.1, 3, 227) - 0.34) * 6.2 + 1.2 * Math.max(0, 1 - (z - downhill) / 3.4);
      return (x - (back - 0.7 - rag)) / VOXEL_SIZE_M;
    }, { seed: 227, grainAxis: 0, splinterCells: 9 });
    const sill = cells([back - 0.8, house.floorTopY[0] - 0.4, house.min[2] + 0.2], [facade + 1.4, bottom, house.max[2] - 0.2]);
    const sillTorn = fractureVoxels(world, sill, (i, j, k) => {
      const [x, y, z] = VoxelWorld.toWorld(i, j, k);
      const rag = Math.max(0, fbm3(x * 0.8, z * 0.75, 8.3, 3, 229) - 0.34) * 5.0 + 0.9 * Math.max(0, 1 - (z - downhill) / 3.0);
      return (y - (bottom - 0.7 - rag)) / VOXEL_SIZE_M;
    }, { seed: 229, grainAxis: 1, splinterCells: 7 });
    // The downhill neighbour's party wall, cut flat by the same beams, breaks back in patches.
    const neighbour = cells([back - 1.0, bottom - 0.6, downhill - 2.6], [facade - 0.2, attic, downhill + 0.2]);
    const neighbourTorn = fractureVoxels(world, neighbour, (i, j, k) => {
      const [x, y, z] = VoxelWorld.toWorld(i, j, k);
      const rag = Math.max(0, fbm3(x * 0.9, y * 0.8, 4.7, 3, 233) - 0.4) * 6.0;
      return (z - (downhill - 0.6 - rag)) / VOXEL_SIZE_M;
    }, { seed: 233, grainAxis: 2, splinterCells: 7 });
    const floating = extractFloatingIslands(world, {
      minI: face.min[0], minJ: neighbour.min[1], minK: neighbour.min[2], maxI: sill.max[0], maxJ: face.max[1], maxK: face.max[2],
    }, new Set<number>());
    for (const island of floating) {
      const corner = sub(island.position, scale(island.dims as Vec3, VOXEL_SIZE_M / 2));
      if (island.voxels.reduce((n, v) => n + (v ? 1 : 0), 0) >= 400) r.addIsland(island, { ballistic: true, velocity: [1.6, 0.4, -0.3] });
      else spill(island.voxels, island.dims as Vec3, corner, [1.6, 0.4, -0.3]);
    }
    removed.push(...faceTorn, ...sillTorn, ...neighbourTorn);

    const budget = QUALITY_PRESETS[r.quality].debris;
    const heap = heapRubble(world, {
      x: facade + 1.9, z: downhill + 1.5, radiusX: 2.9, radiusZ: 3.4, heightM: 3.0,
      ceilingY: house.floorTopY[0] + 0.3, pieces: Math.round(budget * 0.13), seed: 5081,
    });
    r.syncWorld();
    await r.finishMeshing();
    return {
      // Chips take their materials from the voxels that were actually removed.
      materials: removed.map((cell) => cell.material),
      fragments: [...heap.fragments, ...loose],
      counts: {
        slabVoxelsRemoved: tear.length + crack.length,
        slabParts: partVoxels,
        standingVoxelsRemoved: faceTorn.length + sillTorn.length + neighbourTorn.length,
        floatingIslands: floating.length,
        rubbleVoxels: heap.voxels,
      },
    };
  };

  /** Shear the upper two storeys + roof off a Block B Painted Lady and tip them into the street. */
  const stageCollapse = async (r: RumbleV4Renderer): Promise<Record<string, unknown>> => {
    const house: VictorianHouseInfo =
      californiaHouses
        .filter((h) => h.facadeNormal[0] > 0.5 && !h.exposedSideNormal && h.min[2] > 0 && h.max[2] < 32)
        .sort((a, b) => Math.abs((a.min[2] + a.max[2]) / 2 - 17.6) - Math.abs((b.min[2] + b.max[2]) / 2 - 17.6))[0] ?? californiaHouses[0];
    const zc = (house.min[2] + house.max[2]) / 2;
    const f0 = house.floorTopY[0];
    const f1 = house.floorTopY[1] ?? f0 + 3.4;
    const facade = probe(world, [house.max[0] + 8, f1 + 1.6, zc], [-1, 0, 0], 14) ?? [house.max[0] - 1.6, f1 + 1.6, zc];
    const front = facade[0] + 1.4; // in front of the bay windows
    const back = facade[0] - 3.4; // slab depth: the front rooms of floors 2-3
    const bottom = f1 - 0.35;
    const top = house.max[1] + 1.2;
    const z0 = house.min[2] + 0.1;
    const z1 = house.max[2] - 0.1;
    // Measure the actual 59 mutations as 59 GPU frames, without advancing simulated time.
    const camZ = zc + 13.6;
    const cam = clearCamera(world, [6.4, californiaStreetSurfaceY(camZ) + 1.72, camZ]);
    const target: Vec3 = [cam[0] - 16.5, cam[1] + 4.7, camZ - 20.0];
    r.setCamera(cam, target, 64);
    r.resetTemporal();
    for (let i = 0; i < 4; i++) { r.render(); await r.finish(); }
    const frameMs: number[] = [];
    const submitMs: number[] = [];
    const scales: number[] = [];
    const cutT0 = performance.now();
    let cuts = 0;
    let cutVoxels = 0;
    const meshMs: number[] = [];
    const mainMeshMs: number[] = [];
    const occupancyMs: number[] = [];
    const carveMs: number[] = [];
    const record = async (start: number, res: { meshMs: number; occupancyMs: number; ms: number }) => {
      meshMs.push(res.meshMs);
      occupancyMs.push(res.occupancyMs);
      carveMs.push(res.ms);
      r.render();
      submitMs.push(performance.now() - start);
      await r.finish();
      frameMs.push(performance.now() - start);
      const stats = r.stats();
      scales.push(stats.resolutionScale);
      mainMeshMs.push(res.meshMs + (stats.meshQueue?.lastApplyMs ?? 0));
    };
    const cut = async (a: Vec3, b: Vec3, impulse = 2) => {
      const start = performance.now();
      const res = r.blast({ kind: 'beam', start: a, end: b, radiusM: 0.5, strength: 3.0 }, { fireball: false, debrisEnergy: 1.5, islandImpulse: impulse });
      cuts++;
      cutVoxels += res.voxelsRemoved;
      await record(start, res);
      return res;
    };
    const step = 0.8;
    // Party-wall planes (both lot edges) and the back plane, swept as rows of beam cuts.
    for (let y = bottom; y <= top; y += step) {
      await cut([front, y, z0], [back, y, z0]);
      await cut([front, y, z1], [back, y, z1]);
      await cut([back, y, z0], [back, y, z1]);
    }
    r.clearDebris();
    // Bottom plane last: it frees the slab.
    const slabIds: number[] = [];
    const slabVoxels: number[] = [];
    const freed: DynamicVoxelIslandDesc[] = [];
    for (let x = back; x <= front; x += step) {
      const res = await cut([x, bottom, z0], [x, bottom, z1], 3);
      slabIds.push(...res.islandEntityIds);
      slabVoxels.push(...res.islandEntityVoxels);
      freed.push(...res.detachedIslands);
    }
    const cutMs = performance.now() - cutT0;
    // The biggest freed island is the slab: launch it outward and tip its top toward the street.
    let slabIndex = -1;
    slabVoxels.forEach((v, n) => {
      if (slabIndex < 0 || v > slabVoxels[slabIndex]) slabIndex = n;
    });
    const solidCount = (island: DynamicVoxelIslandDesc) => island.voxels.reduce((n, v) => n + (v ? 1 : 0), 0);
    const slab = freed.sort((a, b) => solidCount(b) - solidCount(a))[0];
    // Top toward the street, with a lean toward the torn downhill side.
    const slabVelocity: Vec3 = [4.2, 1.2, 0.6];
    const slabSpin: Vec3 = [-0.2, 0.1, -0.68];
    if (slabIndex >= 0) r.setEntityMotion(slabIds[slabIndex], slabVelocity, slabSpin);
    // Main charge in the ground-floor front room: blows the porch and bay out under the slab.
    const mainStart = performance.now();
    const main = r.blast(
      { kind: 'sphere', center: [facade[0] - 1.0, f0 + 1.4, zc - 0.6], radiusM: 2.6, strength: 1.6, seed: 9001, exposeStuds: true, scorchRadiusM: 3.6 },
      { fireball: false, debrisEnergy: 11, islandImpulse: 8 },
    );
    await record(mainStart, main);
    // Street crater through the left track in front of the house.
    const streetZ = zc + 3;
    const sy = californiaStreetSurfaceY(streetZ);
    const craterStart = performance.now();
    const crater = r.blast({ kind: 'sphere', center: [-1.7, sy - 0.25, streetZ], radiusM: 2.2, strength: 1.8, seed: 77 }, { fireball: false, debrisEnergy: 8 });
    await record(craterStart, crater);
    const flushStart = performance.now();
    await r.finishMeshing();
    const meshFlushMs = performance.now() - flushStart;
    // Snapshot the queue before the visual-only edits below add to it.
    const benchmarkQueue = r.stats().meshQueue;
    const damage = slab && slabIndex >= 0
      ? await fractureCollapse(r, { house, facade: facade[0], back, bottom, slab, slabId: slabIds[slabIndex], velocity: slabVelocity, spin: slabSpin })
      : undefined;
    const budget = QUALITY_PRESETS[r.quality].debris;
    const arcCount = Math.round(budget * 0.085);
    const emberCount = Math.round(budget * 0.022);
    r.clearExplosions();
    const placed = r.spawnFragments(damage?.fragments ?? [], arcCount + emberCount + Math.round(budget * 0.08));
    // Fire starts inside the torn rooms, where standing timber cuts it into silhouettes, then
    // rolls up and downhill into sooty heads. Listed nearest first: the march composites in order.
    const fire = (x: number, y: number, z: number, radius: number, seed: number, intensity: number, smoke: number) =>
      r.spawnExplosion([facade[0] + x, f1 + y, z0 + z], radius, { seed, intensity, smoke });
    fire(0.9, 5.0, 1.5, 1.8, 47, 1.85, 0.30);
    fire(3.0, 7.0, 0.5, 2.4, 61, 1.6, 0.50);
    fire(3.6, 9.2, -1.4, 4.1, 5, 1.62, 0.66);
    fire(5.0, 11.6, -0.2, 2.7, 12, 1.25, 0.80);
    fire(3.9, 8.6, -4.8, 3.0, 23, 1.38, 0.74);
    fire(2.6, 12.8, -3.6, 3.0, 88, 0.55, 1.0);
    r.spawnDust([facade[0] + 3.2, f0 + 0.5, zc + 0.6], 3.0, { seed: 41, density: 0.35, frozen: false });
    r.spawnDust([-1.7, sy + 0.35, streetZ], 1.7, { seed: 19, density: 0.14, frozen: false });
    // Impart a linear and rotational impulse to the cable car. The same
    // fixed steps advance it, the detached house and every loose fragment.
    const startZ = streetZ - 1.95;
    r.setEntityTransform(airborneCable, [-1.7, californiaStreetSurfaceY(startZ), startZ], quatMultiply(ry(deg(12)), rx(deg(-10.2))));
    r.setEntityMotion(airborneCable, [1.28, 4.5, 0.12], [0.35, 0.31, 0.38]);
    r.setEntityVisible(airborneCable, true);
    r.simulate(0.46);
    // Posed after the step so the arcs sit where they are composed for the still.
    const tearMouth: Vec3 = [facade[0] + 1.3, f1 + 4.8, z0 + 1.4];
    const materials = damage?.materials ?? [];
    const airborne = [
      ...chipArc(tearMouth, [facade[0] + 8.4, f1 + 0.6, z0 - 0.8], 3.4, Math.round(arcCount * 0.6), materials, 733),
      ...chipArc(add(tearMouth, [0.6, 3.6, -0.6]), [facade[0] + 8.0, f1 + 9.4, z0 - 6.0], 2.6, Math.round(arcCount * 0.4), materials, 739),
      ...emberPlume([facade[0] + 3.2, f1 + 9.0, z0 - 0.8], 2.6, 7.5, emberCount, 741),
    ];
    const airbornePlaced = r.spawnFragments(airborne);
    poseDummy(r, flyingDummyA, dummyParts, [2.65, sy + 2.5, zc - 2.2], quatMultiply(ry(deg(70)), rz(deg(35))), RAGDOLL_FLAIL_A);
    poseDummy(r, flyingDummyB, dummyParts, [3.7, sy + 1.48, zc + 0.2], quatMultiply(ry(deg(-40)), rx(deg(-55))), RAGDOLL_FLAIL_B);
    showTraffic([cam, [facade[0], f0, zc], [-1.7, sy, streetZ]], 12);
    r.setCamera(cam, target, 64);
    const stats = r.stats();
    const pct = (v: number[], q: number) => {
      const sorted = [...v].sort((x, y) => x - y);
      return sorted[Math.min(sorted.length - 1, Math.round(q * (sorted.length - 1)))];
    };
    return {
      blastTimings: {
        blasts: meshMs.length,
        scales,
        mainMeshMsP50: pct(mainMeshMs, 0.5),
        mainMeshMsP95: pct(mainMeshMs, 0.95),
        mainMeshMsP99: pct(mainMeshMs, 0.99),
        mainMeshMsMax: pct(mainMeshMs, 1),
        meshFlushMs,
        meshQueue: benchmarkQueue,
        frameMsP50: pct(frameMs, 0.5),
        frameMsP95: pct(frameMs, 0.95),
        frameMsP99: pct(frameMs, 0.99),
        cpuSubmitMsP99: pct(submitMs, 0.99),
        meshMsP99: pct(meshMs, 0.99),
        carveMsP50: pct(carveMs, 0.5),
        carveMsP95: pct(carveMs, 0.95),
        meshMsP50: pct(meshMs, 0.5),
        meshMsP95: pct(meshMs, 0.95),
        meshMsMax: pct(meshMs, 1),
        occupancyMsP50: pct(occupancyMs, 0.5),
        occupancyMsP95: pct(occupancyMs, 0.95),
        occupancyMsMax: pct(occupancyMs, 1),
      },
      house: house.id,
      weatherPhase: 0.88,
      camera: { position: cam, target, fovDeg: 64 },
      beamCuts: cuts,
      beamCutVoxels: cutVoxels,
      beamCutsTotalMs: cutMs,
      slabVoxels: slabIndex >= 0 ? slabVoxels[slabIndex] : 0,
      entities: stats.entities,
      mainVoxelsRemoved: main.voxelsRemoved,
      mainChunkRebuildMs: main.meshMs,
      mainOccupancyUpdateMs: main.occupancyMs,
      mainDirtyChunks: main.dirtyChunkKeys.length,
      railBroken: crater.railBroken,
      debris: stats.debris,
      entitiesOverBudget: stats.entitiesOverBudget,
      // Authored after the timed mutations. Not counted in blasts or blastTimings.
      visualOnly: damage && { ...damage.counts, restingPieces: placed, airbornePieces: airbornePlaced },
    };
  };

  await uploading;
  const uploadAndStagingMs = performance.now() - t1;
  const shots: ProofScene['shots'] = [
    {
      name: 'shot1_upper_california_golden',
      title: 'Upper California St establishing - golden hour (weatherPhase 0.85)',
      settleFrames: 128,
      prepare(r) {
        resetShot(r, 0.85, true);
        r.setCamera(establishing.position, establishing.target, establishing.fovDeg);
        return { camera: establishing, weatherPhase: 0.85 };
      },
    },
    {
      name: 'shot2_upper_california_control',
      title: 'Same view - Control, crisp Pacific afternoon (weatherPhase 0.0)',
      settleFrames: 128,
      prepare(r) {
        resetShot(r, 0.0, true);
        r.setCamera(establishing.position, establishing.target, establishing.fovDeg);
        return { camera: establishing, weatherPhase: 0.0 };
      },
    },
    {
      name: 'shot4_embarcadero_plaza_wide',
      title: 'Embarcadero promenade - Transamerica plaza, Cybercabs, cable car terminus',
      settleFrames: 128,
      prepare(r) {
        resetShot(r, 0.72, false);
        const ta = layout.transamerica.baseCenter;
        const cam = clearCamera(world, [14, 7.2, -97.5]);
        const target: Vec3 = [ta[0] + 6, 21, ta[2] + 4];
        r.setCamera(cam, target, 68);
        return { camera: { position: cam, target, fovDeg: 68 }, weatherPhase: 0.72 };
      },
    },
    {
      name: 'shot5_hero_showcase',
      title: 'Hero showcase - Cybercab, cable car, crash-test dummy, launcher + viewmodels',
      settleFrames: 128,
      prepare(r) {
        resetShot(r, 0.62, false);
        setShowcase(true);
        r.setCamera(showcaseCam, showcaseTarget, 52);
        return { camera: { position: showcaseCam, target: showcaseTarget, fovDeg: 52 }, weatherPhase: 0.62 };
      },
    },
    {
      name: 'shot3_victorian_crater_sunbeam',
      title: 'Fresh crater in a Painted Lady - jagged plaster, exposed studs, sun pouring in',
      settleFrames: 160,
      prepare(r) {
        const phase = 0.7;
        resetShot(r, phase, false);
        // Corner Painted Lady whose exposed side wall faces -Z, into the low sun (upper intersection).
        const house =
          californiaHouses
            .filter((h) => h.exposedSideNormal && h.exposedSideNormal[2] < -0.5 && h.facadeNormal[0] > 0.5)
            .sort((a, b) => b.min[2] - a.min[2])[0] ?? californiaHouses[0];
        const n: Vec3 = house.exposedSideNormal ?? [0, 0, -1];
        const x = house.min[0] + (house.max[0] - house.min[0]) * 0.42;
        const y = house.floorTopY[0] + 1.25;
        const wall = probe(world, [x, y, house.min[2] - 8], [0, 0, 1], 16) ?? [x, y, house.min[2] + 0.2];
        const center = add(wall, scale(n, -0.3));
        const result = r.blast(
          { kind: 'sphere', center, radiusM: 2.0, strength: 1.1, seed: 4242, exposeStuds: true, scorchRadiusM: 2.5 },
          { fireball: false, debrisEnergy: 3 },
        );
        r.simulate(4);
        // Plaster/dust haze hanging in the room, lit only where the shadow map lets the sun in.
        r.spawnDust(add(center, [0, 0.4, 3.2 * -n[2]]), 3.0, { seed: 31, density: 0.22 });
        const cam = clearCamera(world, add(add(wall, scale(n, 7.6)), [3.0, -0.3, 0]));
        const target = add(center, [-0.5, -0.2, 2.2 * -n[2]]);
        r.setCamera(cam, target, 58);
        return {
          house: house.id,
          weatherPhase: phase,
          wallNormal: n,
          crater: center,
          voxelsRemoved: result.voxelsRemoved,
          exposedStudCount: result.exposedStudCount,
          detachedIslands: result.detachedIslands.length,
          islandEntities: result.islandEntityIds.length,
          carveMs: result.ms,
          chunkRebuildMs: result.meshMs,
          occupancyUpdateMs: result.occupancyMs,
          dirtyChunks: result.dirtyChunkKeys.length,
        };
      },
    },
    {
      name: 'shot6_victorian_collapse',
      title: 'Active collapse - sheared facade slab, flying voxel islands, blackbody fireball',
      settleFrames: 128,
      prepare(r) {
        resetShot(r, 0.88, false);
        return stageCollapse(r);
      },
    },
  ];

  return {
    shots,
    info: {
      worldBuildMs: worldMs,
      uploadAndStagingMs,
      source: city ? 'prebuilt' : 'generated',
      corridorReadyMs,
      spawnBytes: city?.spawnBytes,
      remainingBytes: city?.remainingBytes,
      layoutBuildMs: layout.buildMs,
      solidVoxels: world.solidVoxelCount,
      chunks: world.allocatedChunkCount,
      houses: layout.houses.length,
      traffic: traffic.length,
      assetDims: {
        cybercab: [cab.volume.sx, cab.volume.sy, cab.volume.sz, cab.volume.voxelSizeM],
        silver: [silver.volume.sx, silver.volume.sy, silver.volume.sz, silver.volume.voxelSizeM],
        cableCar: [cableCar.volume.sx, cableCar.volume.sy, cableCar.volume.sz, cableCar.volume.voxelSizeM],
        launcher: [launcher.volume.sx, launcher.volume.sy, launcher.volume.sz, launcher.volume.voxelSizeM],
      },
    },
    preparePerf(r: RumbleV4Renderer) {
      resetShot(r, 0.85, true);
    },
    animateTraffic(r: RumbleV4Renderer, seconds: number) {
      const firstCab = layout.placements.cybercabsParked.length;
      const firstCableCar = firstCab + layout.placements.cybercabsDriving.length;
      for (const [index, speed] of [[firstCab, -5.4], [firstCableCar + 1, 2.6]]) {
        const actor = traffic[index];
        const z = 33 + ((actor.position[2] + speed * seconds - 33) % 48 + 48) % 48;
        r.setEntityTransform(actor.id, [actor.position[0], californiaStreetSurfaceY(z), z], actor.rotation);
      }
    },
    streetImpact(r: RumbleV4Renderer, frame: number) {
      const time = frame / 60;
      const ease = (t: number) => { const x = Math.min(1, Math.max(0, t)); return x * x * (3 - 2 * x); };
      const turn = ease((time - 0.15) / 0.7);
      const travel = ease((time - 0.95) / 2.9);
      const z = 74 - 4.9 * travel;
      const x = 1.6 - 1.95 * travel;
      const y = californiaStreetSurfaceY(z) + 1.70;
      const centre: Vec3 = [-1.7, californiaStreetSurfaceY(66.9) - 0.18, 66.9];
      const aim = normalize(sub(centre, [x, y, z]));
      const forward = normalize(sub(establishing.target, establishing.position));
      r.setCamera([x, y, z], add([x, y, z], add(scale(forward, 1 - turn), scale(aim, turn))), establishing.fovDeg);
      if (frame === 54) {
        const [column, , row] = VoxelWorld.toVoxel(...centre);
        const rails = RAIL_CELLS.filter((i) => Math.abs(i - column) <= 4)
          .map((i) => ({ i, top: world.columnTop(i, row) }))
          .filter(({ i, top }) => world.get(i, top, row) === VoxelMat.SteelRail);
        const hit = r.blast({ kind: 'sphere', center: centre, radiusM: 1.95, strength: 1.9, seed: 502, scorchRadiusM: 2.24 },
          { fireball: false, debrisEnergy: 7.1 });
        r.spawnExplosion(add(centre, [0, 0.62, 0]), 2.25, { seed: 41, intensity: 1.8, smoke: 0.65, lifetime: 2.25 });
        r.spawnDust(add(centre, [0, 0.32, 0]), 2.05, { seed: 81, density: 0.15, lifetime: 2.4, frozen: false });
        const railsCut = rails.filter(({ i, top }) => world.get(i, top, row) === VoxelMat.Air).length;
        let openColumns = 0;
        for (let k = row - 12; k <= row + 12; k++) for (let i = column - 12; i <= column + 12; i++) {
          if (world.columnTop(i, k) < 0) openColumns++;
        }
        return { center: centre, removed: hit.voxelsRemoved, railBroken: hit.railBroken, railsCut, openColumns, chunks: hit.dirtyChunkKeys.length };
      }
    },
    perfCamera(r: RumbleV4Renderer, t: number) {
      const z = 74 - t * 9;
      const y = californiaStreetSurfaceY(z) + 1.75;
      r.setCamera([1.2 + Math.sin(t * 0.7) * 0.8, y, z], [0, y - 3.2, z - 40], 64);
    },
  };
}
