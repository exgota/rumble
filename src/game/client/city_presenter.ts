/**
 * Draws the simulation's moving things into the voxel renderer: traffic and collapsing slabs as
 * voxel entities, crash-test dummies and rival players as smooth Hybrid III meshes.
 */
import * as THREE from 'three';
import { ActiveRagdoll } from '../../character/v4/activeRagdoll';
import { buildHybridIII } from '../../character/v4/hybridIII';
import type { RumbleV4Renderer } from '../../render/v4/renderer';
import { quatMultiply, quatRotate } from '../../render/v4/math';
import type { V4RenderSnapshot } from '../../sim/v4';
import { VoxelMat, type DynamicVoxelIslandDesc, type Quat, type Vec3 } from '../../shared/v4_protocol';
import { buildBlastCanister, buildCargoLoad, buildHoist, buildLoadShadow, buildVentJet } from '../../voxel/assets_toybox';
import type { HeroVoxelAsset } from '../../voxel/assets';
import type { CityStream } from '../../voxel/city_stream';
import { Appearance, VOXEL_FLAG_SCORCHED } from '../../voxel/materials';
import { VoxelVolume } from '../../voxel/sculpt';
import type { SceneMeshes } from './scene_meshes';

/** Vehicle volumes face +Z; the simulation's yaw zero faces -Z. */
const HALF_TURN: Quat = [0, 1, 0, 0];

/** Cybercabs in the satin champagne finish, over the same cells as the silver one. */
export function champagneCybercab(assets: CityStream['assets']): HeroVoxelAsset {
  const { silver } = assets;
  const volume = new VoxelVolume(silver.volume.sx, silver.volume.sy, silver.volume.sz, silver.volume.voxelSizeM);
  volume.data.set(silver.volume.data.map((material) => (material === Appearance.Silver ? Appearance.ChampagneSatin : material)));
  return { ...silver, volume };
}

/** Sim part order: torso, head, arm (-x), arm (+x), leg (-x), leg (+x). */
type DummyPart = V4RenderSnapshot['dummies'][number]['parts'][number];

/** One molded dummy whose rigid pieces follow the six physics boxes. */
function crashDummyFigure() {
  const rig = buildHybridIII('player', 'smooth');
  const group = new THREE.Group();
  const [rigNegative, rigPositive] = rig.limbs;
  // The rig faces +Z, so its left side is the simulation's -x side once turned around.
  const pieces: [THREE.Object3D, THREE.Vector3][] = [
    [rig.pelvis, new THREE.Vector3(0, -0.2, 0)],
    [rig.neck, new THREE.Vector3(0, -0.19, 0)],
    [rigPositive.shoulder, rigPositive.shoulder.position.clone().add(rig.torso.position)],
    [rigNegative.shoulder, rigNegative.shoulder.position.clone().add(rig.torso.position)],
    [rigPositive.hip, new THREE.Vector3(0.026, 0.5, 0)],
    [rigNegative.hip, new THREE.Vector3(-0.026, 0.5, 0)],
  ];
  // Detach the limbs and neck first; what stays under the pelvis is the torso piece.
  for (const [node] of pieces.slice(1)) group.add(node);
  group.add(rig.pelvis);
  const halfTurn = new THREE.Quaternion(...HALF_TURN);
  const offset = new THREE.Vector3();
  return {
    group,
    pose(parts: DummyPart[]) {
      pieces.forEach(([node, anchor], index) => {
        const part = parts[index];
        if (!part) return;
        node.quaternion.set(...part.rotation);
        // The torso owns the shoulder sockets. The arm bodies supply only their swing.
        if (node === rigPositive.shoulder || node === rigNegative.shoulder)
          node.position.copy(anchor).applyQuaternion(rig.pelvis.quaternion).add(rig.pelvis.position);
        else node.position.set(...part.position).add(offset.copy(anchor).applyQuaternion(node.quaternion));
        node.quaternion.multiply(halfTurn);
      });
    },
  };
}

export class CityPresenter {
  private readonly canisters = new Map<number, number>();
  private readonly equipment = new Map<string, number>();
  private readonly cargo = new Set<number>();
  private readonly burnt = new Set<number>();
  private readonly cylinder = buildBlastCanister();
  private readonly pallet = buildCargoLoad();
  private readonly hoist = buildHoist();
  private readonly shadow = buildLoadShadow();
  private readonly jets = [14, 21, 17].map(buildVentJet);
  private readonly spark = new VoxelVolume(2, 2, 2, 0.04);
  private readonly cabs = new Map<number, number>();
  private readonly cableCars = new Map<number, number>();
  private readonly islands = new Map<number, number>();
  /** The pose each vehicle entity was last drawn with, to place damage in its cells. */
  private readonly vehiclePoses = new Map<number, { position: Vec3; rotation: Quat }>();
  private readonly dummies: ReturnType<typeof crashDummyFigure>[] = [];
  private readonly players = new Map<number, ActiveRagdoll>();
  readonly champagne: HeroVoxelAsset;

  constructor(
    private readonly renderer: RumbleV4Renderer,
    private readonly assets: CityStream['assets'],
    private readonly groundHeightAt: (x: number, z: number) => number
  ) {
    this.champagne = champagneCybercab(assets);
    this.spark.data.fill(VoxelMat.EmberAmber);
  }

  /** `hidden` lists the players who are not drawn, such as the one holding the camera. */
  present(snapshot: V4RenderSnapshot, hidden: ReadonlySet<number>, seconds: number, meshes: SceneMeshes) {
    this.presentVehicles(this.canisters, this.cylinder, snapshot.canisters, false);
    this.presentEquipment(snapshot);
    this.presentVehicles(this.cabs, this.champagne, snapshot.cybercabs, true);
    this.presentVehicles(this.cableCars, this.assets.cableCar, snapshot.cableCars, false);
    for (const island of snapshot.islands) {
      const entity = this.islands.get(island.id);
      if (entity === undefined) continue;
      this.renderer.setEntityTransform(entity, island.position, island.rotation);
    }
    snapshot.dummies.forEach((dummy, index) => {
      const figure = (this.dummies[index] ??= crashDummyFigure());
      figure.pose(dummy.parts);
      meshes.add(figure.group);
    });
    for (const player of snapshot.players) {
      const ragdoll = this.ragdollFor(player.index);
      const root = ragdoll.body.root;
      root.position.set(...player.position);
      root.rotation.y = player.yaw + Math.PI;
      const local = new THREE.Vector3(...player.velocity).applyAxisAngle(THREE.Object3D.DEFAULT_UP, -root.rotation.y);
      ragdoll.update(seconds, {
        speed: Math.hypot(player.velocity[0], player.velocity[2]),
        grappling: player.leftArmGrappleActive,
        knockedOut: !player.alive,
        impulse: local,
        surface: (x, z) => {
          const world = root.localToWorld(new THREE.Vector3(x, 0, z));
          return this.groundHeightAt(world.x, world.z) - root.position.y;
        },
      });
      if (!hidden.has(player.index)) meshes.add(root);
    }
  }

  private presentEquipment(snapshot: V4RenderSnapshot) {
    const present = new Set<string>();
    const draw = (key: string, asset: HeroVoxelAsset, point: Vec3, rotation: Quat = [0, 0, 0, 1]) => {
      present.add(key);
      let entity = this.equipment.get(key);
      if (entity === undefined) {
        entity = this.renderer.addVoxelEntity(asset.volume, { pivot: asset.pivot, castsShadow: asset !== this.shadow });
        this.equipment.set(key, entity);
      }
      this.renderer.setEntityTransform(entity, point, rotation);
    };
    const ember: HeroVoxelAsset = { name: 'Spark', volume: this.spark, pivot: [1, 1, 1] };
    const crane = snapshot.crane;
    if (crane) {
      const [x, y, z] = crane.position;
      draw('cargo', this.pallet, crane.position);
      if (!crane.falling || y >= 7.8) draw('hoist', this.hoist, [x, y + 0.6, z]);
      if (crane.shadow) draw('shadow', this.shadow, [x, 2.81, z]);
      if (crane.damaged && y >= 7.8) for (let i = 0; i < 5; i++) {
        const t = ((snapshot.tick + i * 5) % 17) / 17;
        draw('spark' + i, ember, [x + Math.cos(i * 5) * (0.35 + t), y + 1 - t * t, z + Math.sin(i * 5) * (0.35 + t)]);
      }
    }
    for (const item of snapshot.canisters) {
      if (!item.open) continue;
      const offset = quatRotate(item.rotation, [0, 0.43 + (snapshot.tick % 6) * 0.015, 0]);
      draw('valve' + item.id, ember, [item.position[0] + offset[0], item.position[1] + offset[1], item.position[2] + offset[2]]);
    }
    for (const cab of snapshot.cybercabs) {
      if (cab.thermal === 'none') continue;
      const mount = (offset: Vec3): Vec3 => {
        const [x, y, z] = quatRotate(cab.rotation, offset);
        return [x + cab.position[0], y + cab.position[1], z + cab.position[2]];
      };
      if (cab.thermal === 'burnt') {
        if (!this.burnt.has(cab.id)) {
          this.burnt.add(cab.id);
          this.renderer.spawnExplosion(mount([0, 0.6, 0]), 1.45, { seed: cab.id, smoke: 1, lifetime: 6, intensity: 0.5 });
        }
        continue;
      }
      const frequency = 2 + 6 * Math.max(0, 1 - (cab.fuseTick - snapshot.tick) / 180);
      for (const side of [-1, 1]) for (let i = 0; i < 3; i++) {
        const offset = Math.sin(snapshot.tick * frequency * Math.PI / 30 + i * 2) * 0.1;
        const orientation: Quat = side === 1 ? cab.rotation : quatMultiply(cab.rotation, HALF_TURN);
        draw('vent' + cab.id + '/' + side + '/' + i, this.jets[i], mount([side * 0.82, 0.21 + offset, i - 1]), orientation);
      }
    }
    for (const [key, entity] of this.equipment) {
      if (present.has(key)) continue;
      this.renderer.removeEntity(entity);
      this.equipment.delete(key);
    }
  }

  private presentVehicles(
    entities: Map<number, number>,
    asset: HeroVoxelAsset,
    vehicles: { id: number; position: Vec3; rotation: Quat }[],
    turned: boolean
  ) {
    const present = new Set<number>();
    for (const vehicle of vehicles) {
      present.add(vehicle.id);
      let entity = entities.get(vehicle.id);
      if (entity === undefined) {
        entity = this.renderer.addVoxelEntity(asset.volume, { pivot: asset.pivot });
        entities.set(vehicle.id, entity);
      }
      const rotation = turned ? quatMultiply(vehicle.rotation, HALF_TURN) : vehicle.rotation;
      this.renderer.setEntityTransform(entity, vehicle.position, rotation);
      this.vehiclePoses.set(entity, { position: vehicle.position, rotation });
    }
    for (const [id, entity] of entities) {
      if (present.has(id)) continue;
      this.renderer.removeEntity(entity);
      this.vehiclePoses.delete(entity);
      entities.delete(id);
    }
  }

  /**
   * A round, cut or blast struck a vehicle at `point`: open a hole of `radiusM` in its body cells
   * and scorch a ragged ring of cells round the hole. Each vehicle keeps its own damaged copy.
   */
  damageVehicle(vehicle: 'cybercab' | 'cable_car', id: number, point: Vec3, radiusM: number) {
    const entity = (vehicle === 'cybercab' ? this.cabs : this.cableCars).get(id);
    const pose = entity === undefined ? undefined : this.vehiclePoses.get(entity);
    if (entity === undefined || !pose) return;
    const asset = vehicle === 'cybercab' ? this.champagne : this.assets.cableCar;
    const size = asset.volume.voxelSizeM;
    const [x, y, z, w] = pose.rotation;
    const local = quatRotate([-x, -y, -z, w], [point[0] - pose.position[0], point[1] - pose.position[1], point[2] - pose.position[2]]);
    const centre: Vec3 = [local[0] / size + asset.pivot[0], local[1] / size + asset.pivot[1], local[2] / size + asset.pivot[2]];
    const hole = radiusM / size;
    const scorch = hole * 1.7;
    this.renderer.editEntityVolume(entity, (volume) => {
      for (let k = Math.floor(centre[2] - scorch); k <= Math.ceil(centre[2] + scorch); k++)
        for (let j = Math.floor(centre[1] - scorch); j <= Math.ceil(centre[1] + scorch); j++)
          for (let i = Math.floor(centre[0] - scorch); i <= Math.ceil(centre[0] + scorch); i++) {
            const raw = volume.getVoxel(i, j, k);
            if (!raw) continue;
            const distance = Math.hypot(i + 0.5 - centre[0], j + 0.5 - centre[1], k + 0.5 - centre[2]);
            if (distance <= hole) volume.setVoxel(i, j, k, 0);
            else if (distance <= scorch && !(raw & VOXEL_FLAG_SCORCHED)) {
              const noise = (((Math.imul(i, 73856093) ^ Math.imul(j, 19349663) ^ Math.imul(k, 83492791)) >>> 0) % 1000) / 1000;
              if (noise > ((distance - hole) / (scorch - hole)) ** 2) volume.setVoxel(i, j, k, raw | VOXEL_FLAG_SCORCHED);
            }
          }
    });
  }

  private ragdollFor(index: number) {
    let ragdoll = this.players.get(index);
    if (!ragdoll) {
      // Player one wears safety yellow; every opponent wears signal red-orange.
      ragdoll = new ActiveRagdoll(index === 0 ? 'player' : 'rival', 'smooth');
      ragdoll.setMotion('combat_active', true);
      this.players.set(index, ragdoll);
    }
    return ragdoll;
  }

  addIsland(island: DynamicVoxelIslandDesc) {
    if (island.massKg === 2400 && island.dims.join() === '8,6,12') {
      this.cargo.add(island.islandId);
      this.islands.set(island.islandId, this.renderer.addVoxelEntity(this.pallet.volume, { pivot: this.pallet.pivot }));
    } else this.islands.set(island.islandId, this.renderer.addIsland(island));
  }

  carveIsland(id: number, voxels: Uint8Array) {
    const entity = this.islands.get(id);
    if (entity !== undefined) this.renderer.editEntityVolume(entity, volume => {
      if (!this.cargo.has(id)) return volume.data.set(voxels);
      for (let z = 0; z < 60; z++) for (let y = 0; y < 30; y++) for (let x = 0; x < 40; x++) {
        if (!voxels[Math.floor(x / 5) + 8 * (Math.floor(y / 5) + 6 * Math.floor(z / 5))]) volume.setVoxel(x, y, z, 0);
      }
    });
  }

  removeIsland(id: number) {
    const entity = this.islands.get(id);
    if (entity !== undefined) this.renderer.removeEntity(entity);
    this.islands.delete(id);
    this.cargo.delete(id);
  }

  /** Forget everything that belongs to one simulation: before a new match or a city reset. */
  reset() {
    this.cargo.clear();
    this.burnt.clear();
    for (const map of [this.equipment, this.canisters, this.cabs, this.cableCars, this.islands]) {
      for (const entity of map.values()) this.renderer.removeEntity(entity);
      map.clear();
    }
    this.vehiclePoses.clear();
    this.players.clear();
  }
}
