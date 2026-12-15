/**
 * Articulated yellow-and-black crash-test dummy (visdev_3 #08, visdev_2) at 4 cm voxels, 1.78 m tall.
 *
 * Every limb segment is its own volume whose pivot is the joint it rotates about, so the renderer
 * can pose the dummy as a ragdoll. Parts are authored in the rest pose (standing, arms hanging,
 * facing +Z) in world metres with the soles on y = 0, on a lattice anchored at the origin, so the
 * composed rest pose is exact.
 *
 * Yellow shells: head, torso, pelvis, upper arms, forearms, thighs, shins. Black: neck, joint balls
 * and rings, hands, feet, and the classic quadrant target markers on both sides of the head and on
 * the chest. Left parts (`_l`) sit at -X, right parts (`_r`) at +X.
 */
import { VoxelMat } from '../shared/v4_protocol';
import type { Vec3 } from '../shared/v4_protocol';
import type { CrashDummyPart, CrashDummyPartName, HeroVoxelAsset } from './assets';
import { VoxelVolume } from './sculpt';
import {
  type BoundedShape,
  ImplicitVoxelModel,
  type PlacedVolume,
  ellipsoidShape,
  frustumShape,
  metresToLocalVoxel,
  prismShape,
  quadrantTargetField,
  roundedBoxShape,
  shapeFromPredicate,
  stampVolume,
  superellipsoidShape,
} from './assets_geometry';

export const CRASH_DUMMY_VOXEL_SIZE_M = 0.04;
export const CRASH_DUMMY_HEIGHT_M = 1.78;

const Y = VoxelMat.DummyYellow;
const K = VoxelMat.DummyBlack;

/** Rest-pose joint positions (world metres, soles on y = 0, facing +Z). */
const JOINTS: Record<CrashDummyPartName, Vec3> = {
  pelvis: [0, 0.96, 0],
  torso: [0, 1.06, 0],
  head: [0, 1.5, 0],
  upper_arm_l: [-0.22, 1.44, 0],
  fore_arm_l: [-0.22, 1.12, 0],
  upper_arm_r: [0.22, 1.44, 0],
  fore_arm_r: [0.22, 1.12, 0],
  thigh_l: [-0.1, 0.9, 0],
  shin_l: [-0.1, 0.49, 0],
  thigh_r: [0.1, 0.9, 0],
  shin_r: [0.1, 0.49, 0],
};

const PARENTS: Record<CrashDummyPartName, CrashDummyPartName | null> = {
  pelvis: null,
  torso: 'pelvis',
  head: 'torso',
  upper_arm_l: 'torso',
  fore_arm_l: 'upper_arm_l',
  upper_arm_r: 'torso',
  fore_arm_r: 'upper_arm_r',
  thigh_l: 'pelvis',
  shin_l: 'thigh_l',
  thigh_r: 'pelvis',
  shin_r: 'thigh_r',
};

/** Parents before children. */
const PART_ORDER: readonly CrashDummyPartName[] = [
  'pelvis',
  'torso',
  'head',
  'upper_arm_l',
  'fore_arm_l',
  'upper_arm_r',
  'fore_arm_r',
  'thigh_l',
  'shin_l',
  'thigh_r',
  'shin_r',
];

/**
 * Paint a quadrant target onto the outer skin facing along `normalAxis`: a disc split into four
 * alternating yellow / black quadrants, optionally inside a thin black outline ring.
 */
function paintQuadrantTarget(model: ImplicitVoxelModel, center: Vec3, radius: number, normalAxis: 'x' | 'z', depth: number, ringWidth = 0): void {
  const [cx, cy, cz] = center;
  const outer = radius + ringWidth;
  const planar = (x: number, y: number, z: number): number =>
    normalAxis === 'x' ? (y - cy) ** 2 + (z - cz) ** 2 : (x - cx) ** 2 + (y - cy) ** 2;
  const min: Vec3 = normalAxis === 'x' ? [cx - depth, cy - outer, cz - outer] : [cx - outer, cy - outer, cz - depth];
  const max: Vec3 = normalAxis === 'x' ? [cx + depth, cy + outer, cz + outer] : [cx + outer, cy + outer, cz + depth];
  const quadrants = normalAxis === 'x' ? quadrantTargetField(center, 'z', 'y', Y, K) : quadrantTargetField(center, 'x', 'y', Y, K);
  const disc: BoundedShape = shapeFromPredicate(min, max, (x, y, z) => planar(x, y, z) <= outer * outer);
  model.paint(disc, (x, y, z) => (planar(x, y, z) > radius * radius ? K : quadrants(x, y, z)));
}

function sculptPart(name: CrashDummyPartName): ImplicitVoxelModel {
  const m = new ImplicitVoxelModel();
  const side = name.endsWith('_l') ? -1 : 1;
  switch (name) {
    case 'pelvis':
      m.add(superellipsoidShape([0, 0.925, -0.005], [0.175, 0.1, 0.12], 3), Y);
      m.paint(shapeFromPredicate([-0.2, 0.98, -0.15], [0.2, 1.03, 0.15], () => true), K); // belt line
      for (const s of [-1, 1]) m.add(ellipsoidShape([s * 0.16, 0.91, 0], [0.03, 0.05, 0.05]), K); // hip bolts
      break;
    case 'torso':
      m.add(prismShape('y', [0, 0, -0.005], 0.08, 1.02, 1.16), K); // lumbar spine
      m.add(superellipsoidShape([0, 1.3, 0], [0.18, 0.18, 0.12], 2.6), Y); // chest shell
      m.add(roundedBoxShape([0, 1.445, -0.01], [0.17, 0.035, 0.09], 0.03), Y); // shoulder yoke
      // Rib rings on the flanks.
      for (const ry of [1.2, 1.28]) m.paint(shapeFromPredicate([-0.2, ry, -0.15], [0.2, ry + 0.04, 0.15], (x) => Math.abs(x) > 0.13), K);
      m.add(prismShape('y', [0, 0, -0.01], 0.055, 1.46, 1.5), K); // neck seat
      paintQuadrantTarget(m, [0, 1.32, 0.12], 0.075, 'z', 0.06, 0.04);
      break;
    case 'head':
      m.add(prismShape('y', [0, 0, 0], 0.045, 1.48, 1.6), K); // neck
      m.add(ellipsoidShape([0, 1.665, 0.01], [0.1, 0.118, 0.115]), Y);
      m.paint(shapeFromPredicate([-0.1, 1.55, -0.12], [0.1, 1.585, 0.13], () => true), K); // jaw seam
      for (const s of [-1, 1]) paintQuadrantTarget(m, [s * 0.1, 1.68, 0], 0.064, 'x', 0.05, 0.024);
      break;
    case 'upper_arm_l':
    case 'upper_arm_r': {
      const x = side * 0.22;
      m.add(ellipsoidShape([x, 1.44, 0], [0.06, 0.06, 0.06]), K); // shoulder ball
      m.add(frustumShape('y', [x, 0, 0], 0.052, 0.062, 1.16, 1.39), Y);
      m.paint(shapeFromPredicate([x - 0.07, 1.25, -0.07], [x + 0.07, 1.29, 0.07], () => true), K); // biceps ring
      break;
    }
    case 'fore_arm_l':
    case 'fore_arm_r': {
      const x = side * 0.22;
      m.add(ellipsoidShape([x, 1.12, 0], [0.054, 0.054, 0.054]), K); // elbow ball
      m.add(frustumShape('y', [x, 0, 0], 0.044, 0.054, 0.88, 1.09), Y);
      m.add(prismShape('y', [x, 0, 0], 0.04, 0.84, 0.88), K); // wrist ring
      m.add(roundedBoxShape([x, 0.775, 0.01], [0.024, 0.07, 0.048], 0.02), K); // mitten hand
      break;
    }
    case 'thigh_l':
    case 'thigh_r': {
      const x = side * 0.1;
      m.add(ellipsoidShape([x, 0.9, 0], [0.068, 0.068, 0.068]), K); // hip ball
      m.add(frustumShape('y', [x, 0, 0], 0.062, 0.078, 0.53, 0.86), Y);
      m.paint(shapeFromPredicate([x - 0.09, 0.66, -0.09], [x + 0.09, 0.7, 0.09], () => true), K); // thigh ring
      break;
    }
    case 'shin_l':
    case 'shin_r': {
      const x = side * 0.1;
      m.add(ellipsoidShape([x, 0.49, 0.005], [0.058, 0.058, 0.06]), K); // knee
      m.add(frustumShape('y', [x, 0, 0], 0.046, 0.058, 0.12, 0.45), Y);
      m.add(prismShape('y', [x, 0, 0], 0.044, 0.075, 0.12), K); // ankle
      m.add(roundedBoxShape([x, 0.042, 0.045], [0.05, 0.042, 0.125], 0.025), K); // foot
      break;
    }
  }
  return m;
}

function rasterizePart(name: CrashDummyPartName): PlacedVolume {
  return sculptPart(name).rasterize({ voxelSizeM: CRASH_DUMMY_VOXEL_SIZE_M, latticeAnchorM: [0, 0, 0] });
}

export function buildCrashTestDummyPartList(): CrashDummyPart[] {
  return PART_ORDER.map((name) => {
    const placed = rasterizePart(name);
    const joint = JOINTS[name];
    const parent = PARENTS[name];
    const parentJoint: Vec3 = parent ? JOINTS[parent] : [0, 0, 0];
    const jointOffsetM: Vec3 = [joint[0] - parentJoint[0], joint[1] - parentJoint[1], joint[2] - parentJoint[2]];
    return {
      name,
      asset: { name: `dummy_${name}`, volume: placed.volume, pivot: metresToLocalVoxel(placed, joint) },
      parent,
      jointOffsetM: jointOffsetM.map((v) => Math.round(v * 1e6) / 1e6) as Vec3,
    };
  });
}

/**
 * Compose all parts in the rest pose into one volume using only the public part data (joint
 * offsets + pivots). Pivot of the result = centre of the soles.
 */
export function composeCrashTestDummyRestPose(parts: readonly CrashDummyPart[]): HeroVoxelAsset {
  const s = CRASH_DUMMY_VOXEL_SIZE_M;
  const world = new Map<CrashDummyPartName, Vec3>();
  const origins: Vec3[] = [];
  for (const part of parts) {
    const base = part.parent ? world.get(part.parent) : ([0, 0, 0] as Vec3);
    if (!base) throw new Error(`Dummy part ${part.name} listed before its parent ${part.parent}`);
    const joint: Vec3 = [base[0] + part.jointOffsetM[0], base[1] + part.jointOffsetM[1], base[2] + part.jointOffsetM[2]];
    world.set(part.name, joint);
    origins.push([joint[0] - part.asset.pivot[0] * s, joint[1] - part.asset.pivot[1] * s, joint[2] - part.asset.pivot[2] * s]);
  }
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  parts.forEach((part, i) => {
    const v = part.asset.volume;
    const dims = [v.sx, v.sy, v.sz];
    for (let a = 0; a < 3; a++) {
      lo[a] = Math.min(lo[a], origins[i][a]);
      hi[a] = Math.max(hi[a], origins[i][a] + dims[a] * s);
    }
  });
  const cells = (a: number): number => Math.round((hi[a] - lo[a]) / s);
  const volume = new VoxelVolume(cells(0), cells(1), cells(2), s);
  parts.forEach((part, i) => {
    const offset: Vec3 = [
      Math.round((origins[i][0] - lo[0]) / s),
      Math.round((origins[i][1] - lo[1]) / s),
      Math.round((origins[i][2] - lo[2]) / s),
    ];
    stampVolume(volume, part.asset.volume, offset);
  });
  const pivot: Vec3 = [-lo[0] / s, -lo[1] / s, -lo[2] / s].map((v) => Math.round(v * 1e4) / 1e4) as Vec3;
  return { name: 'dummy', volume, pivot };
}
