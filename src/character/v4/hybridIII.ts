import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { atlasCells, atlasSize, dummyTextures, type AtlasPart } from './hybridIIITextures';
import { skinVoxelHybridIII } from './hybridIIIVoxel';
import { createDecal, createShell, type Section, type Shell, type ShellOptions } from './sculptedGeometry';

export type Livery = 'player' | 'rival';
/** `smooth` is the molded vinyl sculpt. `voxel` is the DESIGN_CANON micro-voxel sculpt. */
export type DummyStyle = 'smooth' | 'voxel';

const sides = [-1, 1] as const;

function joint(parent: THREE.Group, name: string, x: number, y: number, z = 0) {
  const node = new THREE.Group();
  node.name = name;
  node.position.set(x, y, z);
  parent.add(node);
  return node;
}

// Local +Z faces forward. The root is a presentation anchor at ground level.
// Side -1 is the dummy's right arm and leg, side +1 its left.
export function createHybridIIIRig() {
  const root = new THREE.Group();
  const pelvis = joint(root, 'pelvis', 0, 0.94);
  const torso = joint(pelvis, 'torso', 0, 0.055);
  const neck = joint(torso, 'neck', 0, 0.477);
  const head = joint(neck, 'head', 0, 0.096);
  const limbs = sides.map((side) => {
    const shoulder = joint(torso, 'shoulder', side * 0.227, 0.386);
    const elbow = joint(shoulder, 'elbow', 0, -0.301);
    const wrist = joint(elbow, 'wrist', 0, -0.268);
    const hip = joint(pelvis, 'hip', side * 0.109, -0.032);
    const knee = joint(hip, 'knee', 0, -0.411);
    const ankle = joint(knee, 'ankle', 0, -0.389);
    return { side, shoulder, elbow, wrist, hip, knee, ankle };
  });
  return { root, pelvis, torso, neck, head, limbs };
}

export type HybridIII = ReturnType<typeof createHybridIIIRig>;

type Finish = 'vinyl' | 'target' | 'rubber' | 'steel' | 'darkSteel';

function createMaterials(livery: Livery) {
  const textures = dummyTextures(livery);
  const molded = (parameters: THREE.MeshStandardMaterialParameters) =>
    new THREE.MeshStandardMaterial({ envMap: textures.environment, ...parameters });
  return {
    vinyl: molded({
      map: textures.albedo,
      normalMap: textures.normal,
      roughnessMap: textures.roughness,
      roughness: 1,
      metalness: 0,
      envMapIntensity: 0.34,
    }),
    target: molded({ map: textures.target, roughness: 0.42, metalness: 0, envMapIntensity: 0.3 }),
    rubber: molded({ color: 0x17171a, roughness: 0.66, metalness: 0.05, envMapIntensity: 0.45 }),
    steel: molded({ color: 0xb4b2ac, roughness: 0.3, metalness: 0.92, envMapIntensity: 1.15 }),
    darkSteel: molded({ color: 0x5d5d62, roughness: 0.46, metalness: 0.85, envMapIntensity: 0.9 }),
  } satisfies Record<Finish, THREE.MeshStandardMaterial>;
}

/** Collects the static geometry of one joint and bakes one mesh per finish. */
class Part {
  private pieces = new Map<Finish, THREE.BufferGeometry[]>();

  add(finish: Finish, geometry: THREE.BufferGeometry, position?: [number, number, number], rotation?: [number, number, number]) {
    const piece = geometry.index ? geometry.toNonIndexed() : geometry;
    if (rotation) piece.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...rotation)));
    if (position) piece.translate(...position);
    const list = this.pieces.get(finish) ?? [];
    list.push(piece);
    this.pieces.set(finish, list);
    return this;
  }

  attach(parent: THREE.Group, materials: ReturnType<typeof createMaterials>) {
    for (const [finish, list] of this.pieces) {
      const mesh = new THREE.Mesh(mergeGeometries(list), materials[finish]);
      mesh.castShadow = mesh.receiveShadow = true;
      parent.add(mesh);
      for (const piece of list) piece.dispose();
    }
  }
}

function mapToAtlas(geometry: THREE.BufferGeometry, part: AtlasPart) {
  const cell = atlasCells[part];
  const inset = 2;
  const uv = geometry.getAttribute('uv') as THREE.BufferAttribute;
  for (let index = 0; index < uv.count; index++) {
    uv.setXY(
      index,
      (cell.x + inset + uv.getX(index) * (cell.width - inset * 2)) / atlasSize,
      1 - (cell.y + inset + (1 - uv.getY(index)) * (cell.height - inset * 2)) / atlasSize,
    );
  }
  return geometry;
}

function molded(part: Part, atlas: AtlasPart, sections: Section[], options?: ShellOptions): Shell {
  const shell = createShell(sections, options);
  part.add('vinyl', mapToAtlas(shell.geometry, atlas));
  return shell;
}

/** Sections of a ribbed rubber bellows with `ribs` rounded ridges. */
function bellows(from: number, to: number, ribs: number, width: number, depth: number, ridge: number): Section[] {
  const samples = ribs * 6;
  return Array.from({ length: samples + 1 }, (_, index) => {
    const swell = ridge * Math.abs(Math.sin((index / samples) * ribs * Math.PI)) ** 0.6;
    return {
      y: from + ((to - from) * index) / samples,
      width: width + swell * 2,
      front: depth / 2 + swell,
      back: depth / 2 + swell,
      squareness: 2.3,
    };
  });
}

const disc = (radius: number, thickness: number, segments = 32) =>
  new THREE.CylinderGeometry(radius, radius, thickness, segments);

/** A rounded clevis ear, extruded along X. */
function clevisEar(radius: number, thickness: number) {
  const shape = new THREE.Shape();
  shape.absarc(0, radius * 0.75, radius, 0, Math.PI, false);
  shape.absarc(0, -radius * 0.75, radius, Math.PI, Math.PI * 2, false);
  shape.closePath();
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    curveSegments: 14,
    bevelThickness: thickness * 0.3,
    bevelSize: thickness * 0.35,
    bevelSegments: 2,
  });
  geometry.translate(0, 0, -thickness / 2);
  geometry.rotateY(Math.PI / 2);
  return geometry;
}

/** Exposed machined joint: cross barrel, clevis ears, washers and hex bolt heads along X. */
function clevis(part: Part, radius: number, span: number) {
  const across: [number, number, number] = [0, 0, Math.PI / 2];
  part.add('darkSteel', disc(radius * 0.66, span * 2), undefined, across);
  for (const side of sides) {
    part.add('steel', clevisEar(radius * 0.82, radius * 0.3), [side * span, 0, 0]);
    part.add('steel', disc(radius * 0.66, radius * 0.16), [side * (span + radius * 0.24), 0, 0], across);
    part.add('darkSteel', disc(radius * 0.42, radius * 0.24, 6), [side * (span + radius * 0.4), 0, 0], across);
    part.add('rubber', disc(radius * 0.16, radius * 0.08), [side * (span + radius * 0.53), 0, 0], across);
  }
}

function shoe(part: Part) {
  // Loft along the foot, then lay it down so the section depth becomes height.
  const upper = createShell(
    [
      { y: -0.055, width: 0.094, front: 0.028, back: 0.026 },
      { y: -0.03, width: 0.116, front: 0.03, back: 0.046 },
      { y: 0.025, width: 0.124, front: 0.03, back: 0.05 },
      { y: 0.095, width: 0.128, front: 0.028, back: 0.03 },
      { y: 0.15, width: 0.118, front: 0.022, back: 0.018 },
      { y: 0.174, width: 0.09, front: 0.018, back: 0.01 },
    ],
    { bottomCap: 0.012, topCap: 0.014, radialSegments: 36, rings: 24 },
  ).geometry;
  part.add('rubber', upper, [0, -0.066, 0], [Math.PI / 2, 0, 0]);
  const outline = new THREE.Shape();
  outline.moveTo(-0.05, 0.052);
  outline.quadraticCurveTo(-0.072, 0.02, -0.069, -0.08);
  outline.quadraticCurveTo(-0.072, -0.182, 0, -0.184);
  outline.quadraticCurveTo(0.072, -0.182, 0.069, -0.08);
  outline.quadraticCurveTo(0.072, 0.02, 0.05, 0.052);
  outline.quadraticCurveTo(0, 0.068, -0.05, 0.052);
  const sole = new THREE.ExtrudeGeometry(outline, {
    depth: 0.014,
    curveSegments: 12,
    bevelThickness: 0.004,
    bevelSize: 0.003,
    bevelSegments: 2,
  });
  sole.rotateX(-Math.PI / 2);
  part.add('rubber', sole, [0, -0.107, 0]);
  const welt = sole.clone();
  welt.scale(1.015, 0.18, 1.01);
  part.add('darkSteel', welt, [0, -0.0725, 0]);
  part.add('rubber', disc(0.047, 0.05), [0, -0.022, 0]);
}

function hand(part: Part, side: -1 | 1) {
  molded(
    part,
    'hand',
    [
      { y: -0.108, width: 0.032, front: 0.035, back: 0.035, squareness: 3 },
      { y: -0.068, width: 0.046, front: 0.044, back: 0.044, squareness: 3 },
      { y: -0.032, width: 0.042, front: 0.03, back: 0.03 },
    ],
    { bottomCap: 0.012, topCap: 0.01, radialSegments: 28, rings: 12 },
  );
  // Four curled fingers and a thumb, molded in the same vinyl.
  for (let finger = 0; finger < 4; finger++) {
    const z = -0.032 + finger * 0.0212;
    const reach = finger === 0 ? 0.026 : finger === 3 ? 0.03 : 0.036;
    const near = new THREE.CapsuleGeometry(0.0102, reach, 4, 12);
    part.add('vinyl', mapToAtlas(near, 'hand'), [-side * 0.003, -0.128, z], [0, 0, -side * 0.12]);
    const tip = new THREE.CapsuleGeometry(0.0095, reach * 0.55, 4, 12);
    part.add('vinyl', mapToAtlas(tip, 'hand'), [-side * 0.016, -0.16, z], [0, 0, -side * 0.6]);
  }
  const thumb = new THREE.CapsuleGeometry(0.0118, 0.036, 4, 12);
  part.add('vinyl', mapToAtlas(thumb, 'hand'), [-side * 0.012, -0.074, 0.048], [0.62, 0, -side * 0.3]);
}

function skinSmoothHybridIII(rig: HybridIII, livery: Livery) {
  const materials = createMaterials(livery);
  const { pelvis, torso, neck, head, limbs } = rig;

  const hips = new Part();
  const basin = molded(
    hips,
    'pelvis',
    [
      { y: -0.084, width: 0.166, front: 0.084, back: 0.088 },
      { y: -0.048, width: 0.27, front: 0.108, back: 0.118, squareness: 2.6 },
      { y: 0, width: 0.316, front: 0.112, back: 0.126, squareness: 2.7 },
      { y: 0.042, width: 0.292, front: 0.102, back: 0.11, squareness: 2.7 },
      { y: 0.06, width: 0.246, front: 0.09, back: 0.094 },
    ],
    { bottomCap: 0.022, topCap: 0.014, radialSegments: 56 },
  );
  for (const side of sides) hips.add('darkSteel', disc(0.05, 0.05), [side * 0.108, -0.034, 0], [0, 0, Math.PI / 2]);
  hips.add('steel', disc(0.022, 0.006), [0, 0.006, basin.surface(Math.PI / 2, 0.006).position.z + 0.001], [Math.PI / 2, 0, 0]);
  hips.attach(pelvis, materials);

  const trunk = new Part();
  // Lumbar spine: ribbed rubber between two machined plates.
  trunk.add('rubber', createShell(bellows(-0.008, 0.128, 5, 0.212, 0.15, 0.014), { rings: 90, bottomCap: 0.004, topCap: 0.004 }).geometry);
  for (const [y, scale] of [
    [0.004, 1],
    [0.124, 1.06],
  ]) {
    const plate = disc(0.118 * scale, 0.012, 48);
    plate.scale(1, 1, 0.72);
    trunk.add('darkSteel', plate, [0, y, 0]);
  }
  const ribcage = molded(
    trunk,
    'chest',
    [
      { y: 0.14, width: 0.268, front: 0.092, back: 0.096, squareness: 2.7 },
      { y: 0.185, width: 0.29, front: 0.114, back: 0.11, squareness: 2.8 },
      { y: 0.27, width: 0.336, front: 0.138, back: 0.12, squareness: 2.8 },
      { y: 0.34, width: 0.378, front: 0.148, back: 0.126, squareness: 2.8 },
      { y: 0.4, width: 0.392, front: 0.126, back: 0.12, squareness: 2.9 },
      { y: 0.445, width: 0.35, front: 0.096, back: 0.102, squareness: 2.7 },
      { y: 0.47, width: 0.236, front: 0.074, back: 0.082 },
    ],
    { bottomCap: 0.02, topCap: 0.02, radialSegments: 64, rings: 48 },
  );
  trunk.add('target', createDecal(ribcage, Math.PI / 2, 0.318, 0.066));
  trunk.add('target', createDecal(ribcage, -Math.PI / 2, 0.33, 0.044));
  // Sternum fasteners.
  for (const [x, y] of [
    [-0.1, 0.238],
    [0.1, 0.238],
    [-0.11, 0.418],
    [0.11, 0.418],
  ]) {
    const theta = Math.acos(THREE.MathUtils.clamp(x / 0.19, -1, 1));
    const { position, normal } = ribcage.surface(theta, y);
    const bolt = disc(0.01, 0.008, 6);
    bolt.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(THREE.Object3D.DEFAULT_UP, normal));
    trunk.add('darkSteel', bolt, [position.x, position.y, position.z]);
  }
  trunk.add('darkSteel', disc(0.076, 0.016, 40), [0, 0.483, 0]);
  trunk.attach(torso, materials);

  const throat = new Part();
  throat.add('rubber', createShell(bellows(0.004, 0.1, 5, 0.092, 0.092, 0.013), { rings: 90, bottomCap: 0.002, topCap: 0.002 }).geometry);
  throat.add('steel', disc(0.058, 0.011), [0, 0.006, 0]);
  throat.add('steel', disc(0.052, 0.009), [0, 0.098, 0]);
  throat.add('darkSteel', disc(0.022, 0.12), [0, 0.05, 0]);
  throat.attach(neck, materials);

  const skull = new Part();
  const cranium = molded(
    skull,
    'head',
    [
      { y: 0.014, width: 0.104, front: 0.07, back: 0.058, offsetZ: 0.014, squareness: 2.2 },
      { y: 0.045, width: 0.14, front: 0.096, back: 0.083, offsetZ: 0.012, squareness: 2.3 },
      { y: 0.092, width: 0.17, front: 0.106, back: 0.11, offsetZ: 0.002, squareness: 2.3 },
      { y: 0.15, width: 0.186, front: 0.108, back: 0.124, squareness: 2.25 },
      { y: 0.2, width: 0.18, front: 0.104, back: 0.12, offsetZ: -0.003, squareness: 2.2 },
      { y: 0.232, width: 0.156, front: 0.09, back: 0.103, offsetZ: -0.005, squareness: 2.1 },
    ],
    { bottomCap: 0.016, topCap: 0.05, radialSegments: 64, rings: 44 },
  );
  for (const side of sides) skull.add('target', createDecal(cranium, side > 0 ? 0 : Math.PI, 0.146, 0.044));
  for (const side of sides) {
    skull.add('darkSteel', disc(0.012, 0.012, 6), [side * 0.078, 0.062, -0.03], [0, 0, Math.PI / 2]);
  }
  skull.attach(head, materials);

  for (const { side, shoulder, elbow, wrist, hip, knee, ankle } of limbs) {
    const outward = side > 0 ? 0 : Math.PI;

    const arm = new Part();
    clevis(arm, 0.04, 0.05);
    const upperArm = molded(
      arm,
      'upperArm',
      [
        { y: -0.258, width: 0.08, front: 0.042, back: 0.042 },
        { y: -0.2, width: 0.09, front: 0.047, back: 0.047 },
        { y: -0.125, width: 0.102, front: 0.052, back: 0.054 },
        { y: -0.06, width: 0.116, front: 0.06, back: 0.06 },
        { y: -0.032, width: 0.11, front: 0.056, back: 0.056 },
      ],
      { bottomCap: 0.014, topCap: 0.02 },
    );
    arm.add('target', createDecal(upperArm, outward, -0.092, 0.037));
    arm.add('rubber', disc(0.036, 0.036), [0, -0.274, 0]);
    arm.attach(shoulder, materials);

    const lower = new Part();
    clevis(lower, 0.034, 0.042);
    molded(
      lower,
      'forearm',
      [
        { y: -0.232, width: 0.058, front: 0.029, back: 0.031 },
        { y: -0.17, width: 0.072, front: 0.038, back: 0.04 },
        { y: -0.085, width: 0.096, front: 0.048, back: 0.05 },
        { y: -0.046, width: 0.088, front: 0.044, back: 0.046 },
      ],
      { bottomCap: 0.012, topCap: 0.016 },
    );
    lower.add('rubber', disc(0.026, 0.028), [0, -0.246, 0]);
    lower.attach(elbow, materials);

    const palm = new Part();
    clevis(palm, 0.022, 0.026);
    hand(palm, side);
    palm.attach(wrist, materials);

    const leg = new Part();
    clevis(leg, 0.05, 0.076);
    molded(
      leg,
      'thigh',
      [
        { y: -0.366, width: 0.106, front: 0.059, back: 0.055 },
        { y: -0.29, width: 0.122, front: 0.069, back: 0.062 },
        { y: -0.17, width: 0.148, front: 0.084, back: 0.08 },
        { y: -0.08, width: 0.164, front: 0.088, back: 0.09 },
        { y: -0.046, width: 0.148, front: 0.08, back: 0.082 },
      ],
      { bottomCap: 0.016, topCap: 0.024, radialSegments: 56 },
    );
    leg.add('rubber', disc(0.048, 0.036), [0, -0.384, 0]);
    leg.attach(hip, materials);

    const calf = new Part();
    clevis(calf, 0.043, 0.06);
    const tibia = molded(
      calf,
      'shin',
      [
        { y: -0.344, width: 0.072, front: 0.038, back: 0.04 },
        { y: -0.275, width: 0.08, front: 0.043, back: 0.047 },
        { y: -0.165, width: 0.104, front: 0.05, back: 0.07 },
        { y: -0.085, width: 0.112, front: 0.058, back: 0.064 },
        { y: -0.048, width: 0.098, front: 0.05, back: 0.05 },
      ],
      { bottomCap: 0.014, topCap: 0.016, radialSegments: 56 },
    );
    calf.add('target', createDecal(tibia, Math.PI / 2, -0.09, 0.037));
    calf.add('rubber', disc(0.03, 0.034), [0, -0.366, 0]);
    calf.attach(knee, materials);

    const foot = new Part();
    clevis(foot, 0.028, 0.048);
    shoe(foot);
    foot.attach(ankle, materials);
  }
}

/** Dithered whole-body fade, used while the camera dives into the head. */
export function setDummyOpacity(root: THREE.Object3D, opacity: number) {
  const fading = opacity < 1;
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const material = object.material as THREE.Material;
    if (material.alphaToCoverage !== fading) {
      material.alphaToCoverage = fading;
      material.needsUpdate = true;
    }
    material.opacity = opacity;
  });
}

export function buildHybridIII(livery: Livery = 'player', style: DummyStyle = 'smooth'): HybridIII {
  const rig = createHybridIIIRig();
  if (style === 'voxel') skinVoxelHybridIII(rig, livery);
  else skinSmoothHybridIII(rig, livery);
  return rig;
}
