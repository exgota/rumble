import * as THREE from 'three';
import { VoxelMesh } from './voxelMesh';

export type Livery = 'player' | 'rival';
const rubber = 0x19191c,
  steel = 0x979795,
  iron = 0x535457;
const sides = [-1, 1] as const;

function joint(parent: THREE.Group, name: string, x: number, y: number, z = 0) {
  const node = new THREE.Group();
  node.name = name;
  node.position.set(x, y, z);
  parent.add(node);
  return node;
}

function hinge(part: VoxelMesh, radius: number) {
  for (const side of sides) {
    for (const [distance, scale, color] of [
      [0.26, 1, rubber],
      [0.65, 0.89, steel],
      [0.89, 0.77, iron],
      [1.03, 0.4, steel],
      [1.14, 0.16, rubber],
    ]) {
      for (let index = -5; index <= 5; index++) {
        const extent = Math.sqrt(1 - (index / 5.5) ** 2);
        part.box(
          color,
          side * distance * radius,
          (index * radius * scale) / 5.5,
          0,
          radius * (distance < 0.6 ? 0.53 : distance < 0.8 ? 0.32 : 0.19),
          (radius * scale) / 5.5,
          radius * 2 * scale * extent,
        );
      }
    }
  }
}

// Local +Z faces forward. The root is a presentation anchor at ground level.
export function buildHybridIII(livery: Livery = 'player') {
  const paint = livery === 'player' ? 0xffbd21 : 0xff4a21;
  const light = livery === 'player' ? 0xffda39 : 0xfff8eb;
  function target(part: VoxelMesh, x: number, y: number, z: number, radius: number, side = 0) {
    const unit = radius / 8;
    for (let row = -8; row < 8; row++) {
      const extent = Math.round(Math.sqrt(64 - (row + 0.5) ** 2));
      for (const direction of sides) {
        const offset = (direction * extent * unit) / 2;
        const color = row >= 0 === direction > 0 ? rubber : light;
        part.box(
          color,
          x + (side ? 0 : offset),
          y + (row + 0.5) * unit,
          z + (side ? offset : 0),
          side ? 0.012 : extent * unit,
          unit,
          side ? extent * unit : 0.012,
        );
      }
    }
  }

  const root = new THREE.Group();
  const pelvis = joint(root, 'pelvis', 0, 0.94);
  const torso = joint(pelvis, 'torso', 0, 0.055);
  const neck = joint(torso, 'neck', 0, 0.477);
  const head = joint(neck, 'head', 0, 0.096);
  const hips = new VoxelMesh(),
    chest = new VoxelMesh(),
    accordion = new VoxelMesh(),
    skull = new VoxelMesh();
  for (let row = 0; row < 9; row++)
    hips.oval(paint, 0, -0.086 + row * 0.019, 0, 0.22 + Math.min(row, 6) * 0.023, 0.019, 0.227);
  pelvis.add(hips.finish());
  for (let row = 0; row < 6; row++) {
    chest.oval(row % 2 ? rubber : 0x333136, 0, row * 0.024, 0, row % 2 ? 0.255 : 0.233, 0.024, 0.199);
    accordion.oval(row % 2 ? rubber : iron, 0, row * 0.017, 0, row % 2 ? 0.14 : 0.122, 0.017, row % 2 ? 0.14 : 0.122);
  }
  for (let row = 0; row < 19; row++) {
    const shoulder = Math.min(row / 11, 1, (20 - row) / 4);
    chest.oval(paint, 0, 0.136 + row * 0.018, 0.008, 0.286 + 0.125 * shoulder, 0.018, 0.213 + 0.061 * shoulder, 18);
  }
  target(chest, 0, 0.344, 0.147, 0.074);
  torso.add(chest.finish());
  neck.add(accordion.finish());
  // Continuous blank face. Narrow jaw, broad temples and rounded cranial dome.
  for (let row = 0; row < 24; row++) {
    const jaw = Math.min(1, 0.59 + row * 0.048);
    const dome = Math.sqrt(1 - Math.max(0, (row - 14) / 9.6) ** 2);
    skull.oval(paint, 0, 0.006 + row * 0.012, 0.024 * (1 - jaw) * 4, 0.216 * jaw * dome, 0.012, 0.246 * jaw * dome, 20);
  }
  for (const side of sides) target(skull, side * 0.108, 0.156, 0, 0.054, side);
  head.add(skull.finish());

  const limbs = sides.map((side) => {
    const shoulder = joint(torso, 'shoulder', side * 0.227, 0.386);
    const elbow = joint(shoulder, 'elbow', 0, -0.301);
    const wrist = joint(elbow, 'wrist', 0, -0.268);
    const hip = joint(pelvis, 'hip', side * 0.109, -0.032);
    const knee = joint(hip, 'knee', 0, -0.411);
    const ankle = joint(knee, 'ankle', 0, -0.389);
    const arm = new VoxelMesh(),
      forearm = new VoxelMesh(),
      hand = new VoxelMesh();
    const thigh = new VoxelMesh(),
      shin = new VoxelMesh(),
      shoe = new VoxelMesh();
    hinge(arm, 0.063);
    hinge(forearm, 0.048);
    hinge(hand, 0.035);
    hinge(thigh, 0.077);
    hinge(shin, 0.064);
    hinge(shoe, 0.044);
    for (let row = 0; row < 12; row++) {
      const taper = 1 - row / 36;
      arm.oval(paint, 0, -0.066 - row * 0.0165, 0, 0.116 * taper, 0.0165, 0.133 * taper);
      forearm.oval(paint, 0, -0.046 - row * 0.0165, 0, 0.107 * taper, 0.0165, 0.113 * taper);
      thigh.oval(paint, 0, -0.07 - row * 0.025, 0, 0.182 * taper, 0.025, 0.19 * taper);
      shin.oval(paint, 0, -0.064 - row * 0.025, 0, 0.126 * taper, 0.025, 0.142 * taper);
    }
    target(arm, side * 0.057, -0.125, 0, 0.04, side);
    target(thigh, 0, -0.31, 0.071, 0.046);
    target(thigh, side * 0.09, -0.143, 0, 0.045, side);
    hand.oval(paint, 0, -0.066, 0, 0.063, 0.079, 0.099);
    hand.box(paint, -side * 0.03, -0.087, 0.046, 0.031, 0.066, 0.029);
    for (let finger = 0; finger < 4; finger++) {
      hand.box(paint, 0, -0.124, -0.036 + finger * 0.023, 0.034, 0.054, 0.02);
      hand.box(paint, -side * 0.014, -0.155, -0.036 + finger * 0.023, 0.036, 0.025, 0.02);
    }
    shoe.oval(0x101115, 0, -0.089, 0.063, 0.143, 0.038, 0.273, 18);
    shoe.oval(rubber, 0, -0.059, 0.06, 0.139, 0.041, 0.265, 18);
    shoe.oval(rubber, 0, -0.027, 0.016, 0.134, 0.041, 0.178);
    for (let tread = 0; tread < 10; tread++) shoe.box(0x29292a, 0, -0.111, -0.044 + tread * 0.024, 0.112, 0.008, 0.013);
    shoulder.add(arm.finish());
    elbow.add(forearm.finish());
    wrist.add(hand.finish());
    hip.add(thigh.finish());
    knee.add(shin.finish());
    ankle.add(shoe.finish());
    return { side, shoulder, elbow, wrist, hip, knee, ankle };
  });
  return { root, pelvis, torso, neck, head, limbs };
}

export type HybridIII = ReturnType<typeof buildHybridIII>;
