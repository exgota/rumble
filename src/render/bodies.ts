import * as THREE from 'three';
import type { BodyDescriptor, BodyTransform, MaterialKind } from '../shared/contracts';
import { asphalt, detailed, fractures, lettering, surface } from './surfaces';
import { brokenBay, column, facade, figure, storefront, viaduct } from './architecture';
import { Model } from './model';
import { vehicle } from './vehicles';
import { loadProp } from './street';
import type { Effects } from './effects';

function prop(kind: MaterialKind) {
  const model = new Model();
  if (kind === 'hazard_barrel') {
    model.add(new THREE.CylinderGeometry(0.47, 0.47, 1, 20), 0xe33417);
    for (const height of [-0.45, -0.23, 0.23, 0.45]) {
      model.add(new THREE.CylinderGeometry(0.5, 0.5, 0.076, 20), 0x3b3440, 0, height, 0);
    }
    model.add(new THREE.CylinderGeometry(0.48, 0.48, 0.185, 20), 0xffc031);
  } else if (kind === 'hazard_transformer') {
    model.box(0x477477, 0, -0.06, 0, 0.88, 0.86, 0.86, 0.04);
    for (let index = -3; index <= 3; index++) model.box(0x203844, 0, -0.065, index * 0.114, 1, 0.73, 0.051);
    for (const x of [-0.29, 0, 0.29])
      model.add(new THREE.CylinderGeometry(0.064, 0.073, 0.18, 10), 0xb3d8cf, x, 0.41, 0);
    model.box(0xffbd11, 0, 0, 0, 0.55, 0.32, 0.91);
  } else if (kind === 'gold_safe') {
    model.box(0xf4ab27, 0, 0, 0, 1, 1, 0.92, 0.064);
    model.box(0x362526, 0, 0, 0.459, 0.84, 0.84, 0.026);
    model.box(0xe29619, 0, 0, 0.476, 0.766, 0.766, 0.02);
    model.add(new THREE.TorusGeometry(0.167, 0.035, 8, 24), 0xffefa3, 0, 0, 0.502);
    for (let index = 0; index < 3; index++)
      model.add(new THREE.BoxGeometry(0.32, 0.028, 0.022).rotateZ((index * Math.PI) / 3), 0x472e16, 0, 0, 0.509);
  } else {
    model.add(new THREE.CylinderGeometry(0.5, 0.5, 1, 32), 0x905636);
    for (const y of [-0.43, -0.17, 0.17, 0.43])
      model.add(new THREE.CylinderGeometry(0.513, 0.513, 0.05, 32), 0x263842, 0, y, 0);
  }
  return model.finish();
}

type Style =
  | MaterialKind
  | 'water'
  | 'pier'
  | 'radio'
  | 'marquee'
  | 'cracks'
  | 'projectile'
  | 'fracture'
  | 'breach'
  | 'exchange'
  | 'hotel'
  | 'office'
  | 'store'
  | 'support'
  | 'deck'
  | 'leg'
  | 'tank'
  | 'sport'
  | 'fuel';

function style(body: BodyDescriptor): Style {
  if (body.kind === 'projectile') return 'projectile';
  if (body.label === 'WATER') return 'water';
  if (body.label === 'SPORT') return 'sport';
  if (body.label === 'FUEL') return 'fuel';
  if (body.material === 'ragdoll_limb' && body.halfExtents[1] > 0.36) return 'leg';
  if (body.buildingId === 3) return body.isSupportColumn ? 'support' : 'deck';
  if (body.material === 'signage') {
    if (body.label === 'RELAY FM') return 'radio';
    if (body.label === 'MERIDIAN') return 'marquee';
    if (!body.floorIndex && body.buildingId === 2) return 'exchange';
    return 'signage';
  }
  if (body.kind === 'building_chunk' && Math.min(body.halfExtents[0], body.halfExtents[2]) < 0.12) {
    if (body.halfExtents[2] < 0.1 || !body.floorIndex) return 'store';
    return body.buildingId === 1 ? 'hotel' : 'office';
  }
  return body.material;
}

function material(key: Style, reflection: THREE.Texture): THREE.Material {
  switch (key) {
    case 'breach': {
      const broken = surface('rubble');
      broken.vertexColors = true;
      return broken;
    }
    case 'asphalt':
      return asphalt(reflection);
    case 'concrete':
      return surface('concrete');
    case 'steel':
      return surface('steel', 0.94, 0.45);
    case 'rebar_concrete':
      return detailed('plaster');
    case 'hotel':
      return detailed('brick');
    case 'office':
      return detailed('plaster');
    case 'signage':
      return lettering('');
    case 'marquee':
      return lettering('THE MERIDIAN');
    case 'exchange':
      return lettering('EXCHANGE');
    case 'radio':
      return lettering('RELAY FM');
    case 'pier':
      return lettering('NORTH PIER');
    case 'cracks':
      return fractures();
    case 'projectile':
      return new THREE.MeshBasicMaterial({ color: new THREE.Color(12, 4, 0.32) });
    case 'fracture':
      return new THREE.MeshStandardMaterial({ color: 0x99472a, roughness: 0.78 });
    case 'gold_safe':
    case 'hazard_barrel':
    case 'water':
    case 'hazard_transformer':
      return new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.46, metalness: 0.38 });
    default:
      return detailed('steel', 0.29, 0.36);
  }
}

function shape(key: Style) {
  switch (key) {
    case 'breach':
      return brokenBay();
    case 'tank':
    case 'sport':
    case 'fuel':
    case 'train_gold':
    case 'train_engine':
    case 'vehicle_taxi':
    case 'vehicle_truck':
      return vehicle(key);
    case 'gold_safe':
    case 'hazard_barrel':
    case 'hazard_transformer':
      return prop(key);
    case 'water':
      return prop('steel');
    case 'hotel':
    case 'office':
      return facade(key === 'hotel');
    case 'deck':
    case 'support':
      return viaduct(key === 'support');
    case 'store':
      return storefront();
    case 'rebar_concrete':
      return column();
    case 'projectile':
      return new THREE.SphereGeometry(0.5, 12, 8);
    case 'ragdoll_head':
    case 'ragdoll_limb':
    case 'ragdoll_torso':
    case 'leg':
      return figure(key);
    case 'pier':
      return new THREE.BoxGeometry(0.995, 0.123, 1.002).translate(0, 0.29, 0);
    case 'fracture': {
      const rods = new Model();
      for (const sign of [-1, 1]) rods.box(0xffffff, sign * 0.26, 0, sign * 0.26, 0.047, 1.11, 0.047);
      return rods.finish();
    }
    default:
      return new THREE.BoxGeometry();
  }
}

class Pool {
  readonly mesh: THREE.InstancedMesh;
  constructor(
    readonly key: Style,
    readonly capacity: number,
    scene: THREE.Scene,
    reflection: THREE.Texture
  ) {
    this.mesh = new THREE.InstancedMesh(shape(key), material(key, reflection), capacity);
    if (['asphalt', 'cracks', 'fracture', 'pier'].includes(key)) this.mesh.layers.set(1);
    if (key === 'hazard_barrel')
      loadProp('barrel', (geometry, material) => {
        if (!this.mesh.parent) return false;
        geometry.computeBoundingBox();
        const bounds = geometry.boundingBox!;
        const size = bounds.getSize(new THREE.Vector3());
        geometry.center().scale(1 / size.x, 1 / size.y, 1 / size.z);
        this.mesh.geometry.dispose();
        (this.mesh.material as THREE.Material).dispose();
        this.mesh.geometry = geometry;
        this.mesh.material = material;
        return true;
      });
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = !['asphalt', 'cracks', 'pier', 'fracture', 'projectile'].includes(key);
    this.mesh.receiveShadow = true;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.setColorAt(0, new THREE.Color());
    this.mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    scene.add(this.mesh);
  }
  push(matrix: THREE.Matrix4, color: THREE.Color) {
    const index = this.mesh.count++;
    this.mesh.setMatrixAt(index, matrix);
    this.mesh.setColorAt(index, color);
  }
}

interface Entry {
  body: BodyDescriptor;
  pool: Pool;
  color: THREE.Color;
  detached: boolean;
}

export class CityBodies {
  private readonly pools = new Map<Style, Pool>();
  private readonly entries = new Map<number, Entry>();
  private readonly active: Pool[] = [];
  private readonly matrix = new THREE.Matrix4();
  private readonly sideWall = new THREE.Matrix4().makeRotationY(Math.PI / 2);
  private readonly rotation = new THREE.Quaternion();
  private readonly position = new THREE.Vector3();
  private readonly size = new THREE.Vector3();
  private readonly tint = new THREE.Color();

  constructor(
    private scene: THREE.Scene,
    private reflection: THREE.Texture
  ) {}

  sync(descriptors: BodyDescriptor[]) {
    this.entries.clear();
    const tank = descriptors.filter((body) => body.material === 'train_gold')[1];
    const select = (body: BodyDescriptor) => (body === tank ? 'tank' : style(body));
    const counts = new Map<Style, number>();
    const reserve = (key: Style) => counts.set(key, (counts.get(key) ?? 0) + 1);
    for (const body of descriptors) {
      const key = select(body);
      reserve(key);
      if (key === 'hotel' || key === 'office' || key === 'store') reserve('breach');
      if (body.label === 'NORTH PIER') reserve('pier');
      if (body.isSupportColumn) {
        reserve('cracks');
        reserve('fracture');
      }
    }
    for (const [key, pool] of this.pools) {
      pool.mesh.count = 0;
      pool.mesh.visible = false;
      if ((counts.get(key) ?? 0) > pool.capacity) {
        releaseMesh(pool.mesh);
        this.scene.remove(pool.mesh);
        this.pools.delete(key);
      }
    }
    this.active.length = 0;
    for (const [key, count] of counts) {
      if (!this.pools.has(key)) this.pools.set(key, new Pool(key, count, this.scene, this.reflection));
      this.active.push(this.pools.get(key)!);
    }
    for (const body of descriptors) {
      const pool = this.pools.get(select(body))!;
      const color = new THREE.Color(0xffffff);
      if (body.kind === 'building_chunk') color.multiplyScalar(0.86 + ((body.id * 79) % 31) / 185);
      this.entries.set(body.id, { body, pool, color, detached: false });
    }
  }

  update(bodies: BodyTransform[], effects: Effects, cameraPosition: THREE.Vector3) {
    for (let index = 0; index < this.active.length; index++) this.active[index].mesh.count = 0;
    for (let index = 0; index < bodies.length; index++) {
      const state = bodies[index],
        entry = this.entries.get(state.id);
      if (!entry) continue;
      const body = entry.body;
      if (body.kind === 'projectile' && this.position.fromArray(state.pos).distanceToSquared(cameraPosition) < 0.49)
        continue;
      this.matrix.compose(
        this.position.fromArray(state.pos),
        this.rotation.fromArray(state.rot),
        this.size.fromArray(body.halfExtents).multiplyScalar(2)
      );
      if (body.halfExtents[0] < 0.12 && body.kind === 'building_chunk') this.matrix.multiply(this.sideWall);
      if (state.detached && !entry.detached && body.kind === 'building_chunk') {
        effects.fracture(state.pos, body.material === 'glass');
      }
      entry.detached = state.detached;
      this.tint.copy(entry.color);
      if (state.detached && (body.material === 'concrete' || body.material === 'rebar_concrete')) {
        this.tint.multiplyScalar(0.72);
        this.tint.b *= 0.82;
      }
      const key = entry.pool.key;
      const broken = state.detached && (key === 'hotel' || key === 'office' || key === 'store');
      const pool = broken ? this.pools.get('breach')! : entry.pool;
      pool.push(this.matrix, this.tint);
      if (body.label === 'NORTH PIER') this.pools.get('pier')!.push(this.matrix, this.tint.setHex(0xffffff));
      if (body.isSupportColumn) {
        if (state.detached) this.pools.get('fracture')!.push(this.matrix, this.tint.setHex(0xffffff));
        else if (state.stressRatio > 0.04) {
          const stress = state.stressRatio;
          this.pools.get('cracks')!.push(this.matrix, this.tint.setRGB(2.4 * stress, stress * stress, 0.36 * stress));
        }
      }
    }
    for (let index = 0; index < this.active.length; index++) {
      const mesh = this.active[index].mesh;
      mesh.visible = mesh.count > 0;
      if (!mesh.visible) continue;
      mesh.instanceMatrix.needsUpdate = mesh.instanceColor!.needsUpdate = true;
    }
  }
}

export function releaseMesh(mesh: THREE.Mesh) {
  if (mesh instanceof THREE.InstancedMesh) mesh.dispose();
  mesh.geometry.dispose();
  const material = mesh.material as THREE.Material;
  for (const value of new Set(Object.values(material))) if (value instanceof THREE.Texture) value.dispose();
  material.dispose();
}
