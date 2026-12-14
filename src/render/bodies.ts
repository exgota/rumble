import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { BodyDescriptor, BodyTransform, MaterialKind } from '../shared/contracts';
import { asphalt, fractures, glazing, lettering, masonry } from './surfaces';
import type { Effects } from './effects';

// Assemble normalized models once. Every color section in a model shares one draw.
export class Model {
  private pieces: THREE.BufferGeometry[] = [];

  add(geometry: THREE.BufferGeometry, color: number, x = 0, y = 0, z = 0) {
    const part = geometry.index ? geometry.toNonIndexed() : geometry;
    const tint = new THREE.Color(color);
    const colors = new Float32Array(part.attributes.position.count * 3);
    for (let offset = 0; offset < colors.length; offset += 3) tint.toArray(colors, offset);
    part.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    part.translate(x, y, z);
    this.pieces.push(part);
  }

  box(color: number, x: number, y: number, z: number, w: number, h: number, d: number, rounding = 0) {
    this.add(rounding ? new RoundedBoxGeometry(w,h,d,1,rounding) : new THREE.BoxGeometry(w,h,d), color, x,y,z);
  }

  finish() { return mergeGeometries(this.pieces); }
}

function vehicle(kind: MaterialKind) {
  const model = new Model();
  const train = kind === 'train_engine' || kind === 'train_gold';
  const taxi = kind === 'vehicle_taxi';
  const ink = 0x17212c, glass = 0x29495a, trim = 0xc5d2d9;
  const body = taxi ? 0xffffff : train ? kind === 'train_engine' ? 0x1c5b70 : 0xeb9f26 : 0xeceee1;
  model.box(ink, 0,-.285,0, .89,.19,.95);
  if (train) {
    model.box(body, 0,.072,0, .98,.82,.98,.068);
    model.box(ink, 0,.41,0, .73,.14,.83,.02);
    model.box(0xffb52c, 0,-.148,0, 1,.06,.985);
    for (let index = -3; index <= 3; index++) model.box(glass, 0,.176,index*.122, .99,.24,.105);
    model.box(glass, 0,.143,0, .8,.29,.991);
  } else if (taxi) {
    model.box(body, 0,-.089,0, .98,.45,.99,.084);
    model.box(glass, 0,.214,-.022, .86,.415,.57,.104);
    model.box(body, 0,.399,-.022, .77,.06,.459,.025);
    model.box(body, 0,.263,-.038, .871,.284,.026);
    model.box(ink, 0,.006,0, .989,.088,.881);
    for (let index = 0; index < 12; index++) {
      model.box(0xeeeeee, 0,index%2 ? .025 : -.013,index*.061-.34, .994,.037,.058);
    }
    model.box(0xffcd48, 0,.461,0, .32,.082,.096,.016);
  } else {
    model.box(body, 0,.104,.116, .98,.775,.75,.031);
    model.box(0x1e7293, 0,.158,.116, 1,.11,.76);
    model.box(0xd65121, 0,.001,-.355, .91,.61,.275,.045);
    model.box(glass, 0,.165,-.369, .921,.215,.265);
  }
  for (const side of [-1,1]) {
    for (const end of [-1,1]) {
      const wheel = new THREE.CylinderGeometry(.5,.5,1,16).rotateZ(Math.PI/2);
      wheel.scale(.145,taxi ? .45 : .28,taxi ? .155 : .11);
      model.add(wheel, 0x12151c, side*.428, taxi ? -.267 : -.36, end*.318);
      model.box(end > 0 ? 0xfa341a : 0xfff9ca, side*.31,-.055,end*.494,.184,.101,.025);
    }
  }
  return model.finish();
}

function prop(kind: MaterialKind) {
  const model = new Model();
  if (kind === 'hazard_barrel') {
    model.add(new THREE.CylinderGeometry(.47,.47,1,20), 0xe33417);
    for (const height of [-.45,-.23,.23,.45]) {
      model.add(new THREE.CylinderGeometry(.5,.5,.076,20), 0x3b3440, 0,height,0);
    }
    model.add(new THREE.CylinderGeometry(.48,.48,.185,20), 0xffc031);
  } else if (kind === 'hazard_transformer') {
    model.box(0x477477, 0,-.06,0, .88,.86,.86,.04);
    for (let index = -3; index <= 3; index++) model.box(0x203844, 0,-.065,index*.114, 1,.73,.051);
    for (const x of [-.29,0,.29]) model.add(new THREE.CylinderGeometry(.064,.073,.18,10),0xb3d8cf,x,.41,0);
    model.box(0xffbd11, 0,0,0, .55,.32,.91);
  } else if (kind === 'gold_safe') {
    model.box(0xf4ab27, 0,0,0, 1,1,.92,.064);
    model.box(0x362526, 0,0,.459, .84,.84,.026);
    model.box(0xe29619, 0,0,.476, .766,.766,.02);
    model.add(new THREE.TorusGeometry(.167,.035,8,24),0xffefa3,0,0,.502);
    for (let index = 0; index < 3; index++)
      model.add(new THREE.BoxGeometry(.32,.028,.022).rotateZ(index*Math.PI/3),0x472e16,0,0,.509);
  } else {
    model.add(new THREE.CylinderGeometry(.5,.5,1,32), 0x905636);
    for (const y of [-.43,-.17,.17,.43]) model.add(new THREE.CylinderGeometry(.513,.513,.05,32),0x263842,0,y,0);
  }
  return model.finish();
}

type Style = MaterialKind | 'water' | 'pier' | 'radio' | 'marquee' | 'cracks' | 'projectile' | 'fracture';
function style(body: BodyDescriptor): Style {
  if (body.kind === 'projectile') return 'projectile';
  if (body.label === 'WATER') return 'water';
  if (body.material === 'signage') {
    if (body.label === 'MERIDIAN') return 'marquee';
    if (body.label === 'RELAY FM') return 'radio';
  }
  return body.material;
}

function surface(key: Style, reflection: THREE.Texture): THREE.Material {
  switch (key) {
    case 'asphalt': return asphalt(reflection);
    case 'concrete': return masonry(false);
    case 'rebar_concrete': return masonry(false, true);
    case 'brick': return masonry(true);
    case 'glass': return glazing();
    case 'signage': return lettering('');
    case 'marquee': return lettering('MERIDIAN');
    case 'radio': return lettering('RELAY FM');
    case 'pier': return lettering('NORTH PIER');
    case 'cracks': return fractures();
    case 'projectile': return new THREE.MeshBasicMaterial({ color: 0xffe084 });
    case 'ragdoll_limb': case 'ragdoll_head': case 'ragdoll_torso':
      return new THREE.MeshStandardMaterial({ roughness: .52 });
    case 'steel': return new THREE.MeshStandardMaterial({ color: 0x506370, metalness: .69, roughness: .31 });
    case 'fracture': return new THREE.MeshStandardMaterial({ color: 0x99472a, roughness: .78 });
    default: return new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .31, metalness: .32 });
  }
}

function shape(key: Style) {
  switch (key) {
    case 'train_gold': case 'train_engine': case 'vehicle_taxi': case 'vehicle_truck': return vehicle(key);
    case 'gold_safe': case 'hazard_barrel': case 'hazard_transformer': return prop(key);
    case 'water': return prop('steel');
    case 'ragdoll_head': case 'projectile': return new THREE.SphereGeometry(.5,12,8);
    case 'ragdoll_limb': case 'ragdoll_torso': return new RoundedBoxGeometry(1,1,1,1,.22);
    case 'pier': return new THREE.BoxGeometry(1.97,.162,1.033).translate(0,.249,0);
    case 'fracture': {
      const rods = new Model();
      for (const sign of [-1,1]) rods.box(0xffffff,sign*.26,0,sign*.26,.047,1.11,.047);
      return rods.finish();
    }
    case 'brick': case 'concrete': case 'rebar_concrete': return new RoundedBoxGeometry(1,1,1,1,.009);
    default: return new THREE.BoxGeometry();
  }
}

class Pool {
  readonly mesh: THREE.InstancedMesh;
  constructor(readonly key: Style, readonly capacity: number, scene: THREE.Scene, reflection: THREE.Texture) {
    this.mesh = new THREE.InstancedMesh(shape(key), surface(key, reflection), capacity);
    if (key === 'asphalt') this.mesh.layers.set(1);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = key !== 'asphalt' && key !== 'cracks' && key !== 'pier';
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
  private readonly rotation = new THREE.Quaternion();
  private readonly position = new THREE.Vector3();
  private readonly size = new THREE.Vector3();
  private readonly tint = new THREE.Color();

  constructor(private scene: THREE.Scene, private reflection: THREE.Texture) {}

  sync(descriptors: BodyDescriptor[]) {
    this.entries.clear();
    const counts = new Map<Style, number>();
    const reserve = (key: Style) => counts.set(key, (counts.get(key) ?? 0) + 1);
    for (const body of descriptors) {
      reserve(style(body));
      if (body.label === 'NORTH PIER') reserve('pier');
      if (body.isSupportColumn) {
        reserve('cracks');
        reserve('fracture');
      }
    }
    for (const [key, pool] of this.pools) {
      pool.mesh.count = 0;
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
      const pool = this.pools.get(style(body))!;
      const tint = body.material === 'ragdoll_head' ? 0xffbe53 :
        body.material === 'ragdoll_limb' ? 0x263a46 : body.material === 'ragdoll_torso' ? 0xff6e22 :
        body.material === 'vehicle_taxi' ? 0xffbe17 : 0xffffff;
      const color = new THREE.Color(body.colorHex ?? tint);
      if (body.kind === 'building_chunk') color.multiplyScalar(.86 + (body.id * 79 % 31) / 185);
      this.entries.set(body.id, { body, pool, color, detached: false });
    }
  }

  update(bodies: BodyTransform[], effects: Effects, cameraPosition: THREE.Vector3) {
    for (let index = 0; index < this.active.length; index++) this.active[index].mesh.count = 0;
    for (let index = 0; index < bodies.length; index++) {
      const state = bodies[index], entry = this.entries.get(state.id);
      if (!entry) continue;
      const body = entry.body;
      if (body.kind === 'projectile' && this.position.fromArray(state.pos).distanceToSquared(cameraPosition) < .49) continue;
      this.matrix.compose(this.position.fromArray(state.pos), this.rotation.fromArray(state.rot),
        this.size.fromArray(body.halfExtents).multiplyScalar(2));
      if (state.detached && !entry.detached && body.kind === 'building_chunk') {
        effects.fracture(state.pos, body.material === 'glass');
      }
      entry.detached = state.detached;
      this.tint.copy(entry.color);
      if (state.detached && (body.material === 'concrete' || body.material === 'rebar_concrete')) {
        this.tint.multiplyScalar(.72);
        this.tint.b *= .82;
      }
      entry.pool.push(this.matrix, this.tint);
      if (body.label === 'NORTH PIER') this.pools.get('pier')!.push(this.matrix, this.tint.setHex(0xffffff));
      if (body.isSupportColumn) {
        if (state.detached) this.pools.get('fracture')!.push(this.matrix, this.tint.setHex(0xffffff));
        else if (state.stressRatio > .04) {
          const stress = state.stressRatio;
          this.pools.get('cracks')!.push(this.matrix, this.tint.setRGB(2.4*stress,stress*stress,.36*stress));
        }
      }
    }
    for (let index = 0; index < this.active.length; index++) {
      const mesh = this.active[index].mesh;
      if (!mesh.count) continue;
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
