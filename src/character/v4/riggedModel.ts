import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { HybridIII, Livery } from './hybridIII';

/** Any `.glb` dropped into `models/` is bundled and replaces the built-in sculpt. */
const bundled = import.meta.glob('./models/*.glb', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
export const bundledModelUrl: string | undefined = Object.values(bundled)[0];

const joints = [
  'pelvis',
  'torso',
  'neck',
  'head',
  'shoulderLeft',
  'elbowLeft',
  'wristLeft',
  'hipLeft',
  'kneeLeft',
  'ankleLeft',
  'shoulderRight',
  'elbowRight',
  'wristRight',
  'hipRight',
  'kneeRight',
  'ankleRight',
] as const;
type Joint = (typeof joints)[number];

// Unreal mannequin names first, then Mixamo and plain humanoid names.
const aliases: Record<Joint, string[]> = {
  pelvis: ['pelvis', 'hips'],
  torso: ['spine_01', 'spine'],
  neck: ['neck_01', 'neck'],
  head: ['head'],
  shoulderLeft: ['upperarm_l', 'leftarm'],
  elbowLeft: ['lowerarm_l', 'leftforearm'],
  wristLeft: ['hand_l', 'lefthand'],
  hipLeft: ['thigh_l', 'leftupleg'],
  kneeLeft: ['calf_l', 'leftleg'],
  ankleLeft: ['foot_l', 'leftfoot'],
  shoulderRight: ['upperarm_r', 'rightarm'],
  elbowRight: ['lowerarm_r', 'rightforearm'],
  wristRight: ['hand_r', 'righthand'],
  hipRight: ['thigh_r', 'rightupleg'],
  kneeRight: ['calf_r', 'rightleg'],
  ankleRight: ['foot_r', 'rightfoot'],
};
const required: Joint[] = ['pelvis', 'head', 'shoulderLeft', 'shoulderRight', 'hipLeft', 'hipRight'];

const up = new THREE.Vector3(0, 1, 0);
const down = new THREE.Vector3(0, -1, 0);
/** Which child fixes each bone's direction, and where that segment points in the rig's rest pose. */
const segments: Partial<Record<Joint, [Joint, THREE.Vector3]>> = {
  torso: ['neck', up],
  neck: ['head', up],
  shoulderLeft: ['elbowLeft', down],
  elbowLeft: ['wristLeft', down],
  hipLeft: ['kneeLeft', down],
  kneeLeft: ['ankleLeft', down],
  shoulderRight: ['elbowRight', down],
  elbowRight: ['wristRight', down],
  hipRight: ['kneeRight', down],
  kneeRight: ['ankleRight', down],
};

const simplify = (name: string) => name.toLowerCase().replace(/^mixamorig[:_]?/, '').replace(/[^a-z0-9]/g, '');

function findBones(model: THREE.Object3D) {
  const nodes: THREE.Object3D[] = [];
  model.traverse((node) => nodes.push(node));
  const bones = new Map<Joint, THREE.Object3D>();
  // Exporters may append an index such as `_012`, so try exact names before trimmed ones.
  for (const trim of [false, true]) {
    for (const joint of joints) {
      if (bones.has(joint)) continue;
      const wanted = aliases[joint].map(simplify);
      const found = nodes.find((node) => wanted.includes(simplify(trim ? node.name.replace(/_\d+$/, '') : node.name)));
      if (found) bones.set(joint, found);
    }
  }
  return bones;
}

function rigNodes(body: HybridIII): Record<Joint, THREE.Group> {
  const left = body.limbs.find((limb) => limb.side > 0)!;
  const right = body.limbs.find((limb) => limb.side < 0)!;
  return {
    pelvis: body.pelvis,
    torso: body.torso,
    neck: body.neck,
    head: body.head,
    shoulderLeft: left.shoulder,
    elbowLeft: left.elbow,
    wristLeft: left.wrist,
    hipLeft: left.hip,
    kneeLeft: left.knee,
    ankleLeft: left.ankle,
    shoulderRight: right.shoulder,
    elbowRight: right.elbow,
    wristRight: right.wrist,
    hipRight: right.hip,
    kneeRight: right.knee,
    ankleRight: right.ankle,
  };
}

export interface RiggedSkin {
  model: THREE.Object3D;
  /** Copies the active-ragdoll joint pose onto the imported skeleton. */
  sync(): void;
  dispose(): void;
}

/**
 * Retargets a rigged, +Z facing humanoid `.glb` onto the Hybrid III rig and hides the
 * built-in sculpt. The rig keeps driving all motion, so gameplay code does not change.
 */
export async function loadRiggedSkin(body: HybridIII, url: string, livery: Livery = 'player'): Promise<RiggedSkin> {
  const model = (await new GLTFLoader().loadAsync(url)).scene;
  model.updateMatrixWorld(true);
  const bones = findBones(model);
  const missing = required.filter((joint) => !bones.has(joint));
  if (missing.length) throw new Error(`Rigged model ${url} is missing bones: ${missing.join(', ')}`);

  const position = (joint: Joint) => bones.get(joint)!.getWorldPosition(new THREE.Vector3());
  const feet = (['ankleLeft', 'ankleRight'] as const).filter((joint) => bones.has(joint));
  const ankleHeight = feet.length ? Math.min(...feet.map((joint) => position(joint).y)) : 0;
  // Rest heights of the procedural rig: pelvis 0.94 m, ankle 0.108 m.
  const scale = (0.94 - 0.108) / (position('pelvis').y - ankleHeight);

  const rest = new Map<Joint, THREE.Quaternion>();
  const alignment = new Map<Joint, THREE.Quaternion>();
  for (const joint of joints) {
    const bone = bones.get(joint);
    if (!bone) continue;
    const align = new THREE.Quaternion();
    const segment = segments[joint];
    if (segment && bones.has(segment[0])) {
      align.setFromUnitVectors(position(segment[0]).sub(position(joint)).normalize(), segment[1]);
    } else if (joint === 'wristLeft') align.copy(alignment.get('elbowLeft') ?? align);
    else if (joint === 'wristRight') align.copy(alignment.get('elbowRight') ?? align);
    alignment.set(joint, align);
    rest.set(joint, align.clone().multiply(bone.getWorldQuaternion(new THREE.Quaternion())));
  }

  const holder = new THREE.Group();
  holder.name = 'riggedSkin';
  holder.add(model);
  holder.scale.setScalar(scale);
  model.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    node.castShadow = node.receiveShadow = true;
    node.frustumCulled = false;
    if (livery === 'rival') {
      const tinted = (node.material as THREE.MeshStandardMaterial).clone();
      tinted.color.multiply(new THREE.Color(0xff6a45));
      node.material = tinted;
    }
  });
  const sculpt: THREE.Object3D[] = [];
  body.root.traverse((node) => node instanceof THREE.Mesh && sculpt.push(node));
  sculpt.forEach((mesh) => (mesh.visible = false));
  body.root.add(holder);

  const nodes = rigNodes(body);
  const rootInverse = new THREE.Quaternion();
  const parentRotation = new THREE.Quaternion();
  const desired = new THREE.Quaternion();
  const target = new THREE.Vector3();
  const sync = () => {
    body.root.updateWorldMatrix(true, true);
    body.root.getWorldQuaternion(rootInverse).invert();
    for (const joint of joints) {
      const bone = bones.get(joint);
      if (!bone) continue;
      bone.parent!.updateWorldMatrix(true, false);
      if (joint === 'pelvis') {
        nodes.pelvis.getWorldPosition(target);
        bone.position.copy(bone.parent!.worldToLocal(target));
      }
      nodes[joint].getWorldQuaternion(desired);
      desired.premultiply(rootInverse).multiply(rest.get(joint)!);
      bone.parent!.getWorldQuaternion(parentRotation).premultiply(rootInverse);
      bone.quaternion.copy(parentRotation.invert()).multiply(desired);
    }
    holder.updateMatrixWorld(true);
  };
  sync();
  return {
    model: holder,
    sync,
    dispose() {
      holder.removeFromParent();
      sculpt.forEach((mesh) => (mesh.visible = true));
    },
  };
}
