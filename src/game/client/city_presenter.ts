/**
 * Draws the simulation's moving things into the voxel renderer: traffic and collapsing slabs as
 * voxel entities, crash-test dummies and rival players as smooth Hybrid III meshes.
 */
import * as THREE from 'three';
import { ActiveRagdoll } from '../../character/v4/activeRagdoll';
import { buildHybridIII } from '../../character/v4/hybridIII';
import type { RumbleV4Renderer } from '../../render/v4/renderer';
import { quatMultiply } from '../../render/v4/math';
import type { V4RenderSnapshot } from '../../sim/v4';
import type { DynamicVoxelIslandDesc, Quat, Vec3 } from '../../shared/v4_protocol';
import type { HeroVoxelAsset } from '../../voxel/assets';
import type { CityStream } from '../../voxel/city_stream';
import { Appearance } from '../../voxel/materials';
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
    [rigPositive.shoulder, new THREE.Vector3(0.09, 0.29, 0)],
    [rigNegative.shoulder, new THREE.Vector3(-0.09, 0.29, 0)],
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
        node.position.set(...part.position).add(offset.copy(anchor).applyQuaternion(node.quaternion));
        node.quaternion.multiply(halfTurn);
      });
    },
  };
}

export class CityPresenter {
  private readonly cabs = new Map<number, number>();
  private readonly cableCars = new Map<number, number>();
  private readonly islands = new Map<number, number>();
  private readonly dummies: ReturnType<typeof crashDummyFigure>[] = [];
  private readonly players = new Map<number, ActiveRagdoll>();
  private readonly champagne: HeroVoxelAsset;

  constructor(
    private readonly renderer: RumbleV4Renderer,
    private readonly assets: CityStream['assets'],
    private readonly groundHeightAt: (x: number, z: number) => number
  ) {
    this.champagne = champagneCybercab(assets);
  }

  /** `hidden` lists the players who are not drawn, such as the one holding the camera. */
  present(snapshot: V4RenderSnapshot, hidden: ReadonlySet<number>, seconds: number, meshes: SceneMeshes) {
    this.presentVehicles(this.cabs, this.champagne, snapshot.cybercabs, true);
    this.presentVehicles(this.cableCars, this.assets.cableCar, snapshot.cableCars, false);
    for (const island of snapshot.islands) {
      const entity = this.islands.get(island.id);
      if (entity === undefined) continue;
      // Settled rubble has been stamped back into the world's own voxels.
      this.renderer.setEntityVisible(entity, !island.settled);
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
    }
    for (const [id, entity] of entities) {
      if (present.has(id)) continue;
      this.renderer.removeEntity(entity);
      entities.delete(id);
    }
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
    this.islands.set(island.islandId, this.renderer.addIsland(island));
  }

  removeIsland(id: number) {
    const entity = this.islands.get(id);
    if (entity !== undefined) this.renderer.removeEntity(entity);
    this.islands.delete(id);
  }

  /** Forget everything that belongs to one simulation: before a new match or a city reset. */
  reset() {
    for (const map of [this.cabs, this.cableCars, this.islands]) {
      for (const entity of map.values()) this.renderer.removeEntity(entity);
      map.clear();
    }
    this.players.clear();
  }
}
