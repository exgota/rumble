// A minimal skinned T-pose mannequin with Unreal bone names, built in the browser so the
// repository carries no binary model. Used to exercise the `.glb` override.
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// name, parent, world position in the bind pose. The model faces +Z, so its left is +X.
const skeleton = [
  ['pelvis', null, [0, 1, 0]],
  ['spine_01', 'pelvis', [0, 1.1, 0]],
  ['neck_01', 'spine_01', [0, 1.55, 0]],
  ['head', 'neck_01', [0, 1.66, 0]],
  ...[
    ['l', 1],
    ['r', -1],
  ].flatMap(([suffix, side]) => [
    ['upperarm_' + suffix, 'spine_01', [side * 0.2, 1.48, 0]],
    ['lowerarm_' + suffix, 'upperarm_' + suffix, [side * 0.5, 1.48, 0]],
    ['hand_' + suffix, 'lowerarm_' + suffix, [side * 0.78, 1.48, 0]],
    ['thigh_' + suffix, 'pelvis', [side * 0.11, 0.96, 0]],
    ['calf_' + suffix, 'thigh_' + suffix, [side * 0.11, 0.52, 0]],
    ['foot_' + suffix, 'calf_' + suffix, [side * 0.11, 0.1, 0]],
  ]),
];

export async function exportTestMannequin() {
  const bones = new Map();
  const world = new Map(skeleton.map(([name, , position]) => [name, new THREE.Vector3(...position)]));
  for (const [name, parent] of skeleton) {
    const bone = new THREE.Bone();
    bone.name = name;
    bone.position.copy(world.get(name));
    if (parent) {
      bone.position.sub(world.get(parent));
      bones.get(parent).add(bone);
    }
    bones.set(name, bone);
  }
  const ordered = [...bones.values()];
  const parts = skeleton.map(([name], index) => {
    const geometry = new THREE.BoxGeometry(0.09, 0.09, 0.09).translate(...world.get(name).toArray());
    const count = geometry.getAttribute('position').count;
    geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Array(count).fill([index, 0, 0, 0]).flat(), 4));
    geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Array(count).fill([1, 0, 0, 0]).flat(), 4));
    return geometry;
  });
  const mesh = new THREE.SkinnedMesh(mergeGeometries(parts), new THREE.MeshStandardMaterial({ color: 0x66c2ff }));
  mesh.add(bones.get('pelvis'));
  const scene = new THREE.Scene();
  scene.add(mesh);
  scene.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton(ordered));
  const binary = await new GLTFExporter().parseAsync(scene, { binary: true });
  let text = '';
  for (const byte of new Uint8Array(binary)) text += String.fromCharCode(byte);
  return btoa(text);
}
