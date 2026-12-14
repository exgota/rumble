import * as THREE from 'three';
import { Model, glass, trim, lamp, windowPane } from './model';

const stone = 0xe2d2b9,
  bronze = 0x493d30,
  iron = 0x283039;

export function facade(hotel: boolean) {
  const model = new Model();
  const frame = hotel ? bronze : iron;
  const opening = hotel ? 0.337 : 0.438;
  const height = hotel ? 0.676 : 0.585;
  // Thin wall chunks can be seen from either street or interior. Centre the
  // glass so both faces have a real reveal and cast recess shadows.
  for (const sign of [-1, 1]) {
    const x = sign * 0.25;
    model.box(0xffffff, x, (1 + height) * 0.25, 0, 0.5, (1 - height) * 0.5, 0.68);
    model.box(0xffffff, x, -(1 + height) * 0.25, 0, 0.5, (1 - height) * 0.5, 0.68);
    model.box(hotel ? 0x344252 : 0x425a69, x, 0, 0, opening, height, 0.12, 0, windowPane);
    for (const edge of [-1, 1]) {
      model.box(0xffffff, x + edge * (0.25 + opening * 0.5) * 0.5, 0, 0, (0.5 - opening) * 0.5, height, 0.72);
      model.box(frame, x + edge * (opening * 0.5 - 0.009), 0, 0, 0.018, height, 0.47, 0, trim);
      model.box(frame, x, edge * (height * 0.5 - 0.011), 0, opening, 0.024, 0.44, 0, trim);
      model.box(stone, x, edge * (height * 0.5 + 0.021), 0, opening + 0.058, 0.046, 1, 0, trim);
    }
    model.box(frame, x, 0, 0, 0.012, height, 0.33, 0, trim);
    model.box(frame, x, 0.139, 0, opening, 0.019, 0.33, 0, trim);
    if (hotel) {
      model.box(stone, x + sign * 0.215, 0, 0, 0.056, 1, 0.94, 0, trim);
      model.box(0x847568, x, -0.416, 0, 0.299, 0.072, 0.83, 0, trim);
      for (const offset of [-0.13, 0, 0.13]) model.box(0xb49a70, x + offset, -0.416, 0, 0.014, 0.072, 0.91, 0, trim);
    }
  }
  model.box(stone, 0, 0.47, 0, 1, 0.052, 1, 0, trim);
  model.box(0x67594c, 0, 0.422, 0, 1, 0.024, 0.84, 0, trim);
  return model.projected(2.16, 1.48, 0.1);
}

export function storefront() {
  const model = new Model();
  model.box(0x12252e, 0, 0, 0, 0.916, 0.892, 0.32, 0, glass);
  for (const x of [-0.47, -0.26, 0, 0.26, 0.47]) model.box(bronze, x, 0, 0, 0.04, 1, 0.88, 0, trim);
  for (const y of [-0.46, 0.22, 0.46]) model.box(0x8b7251, 0, y, 0, 1, 0.05, 1, 0, trim);
  for (const x of [-0.034, 0.034]) model.box(0xc1a25c, x, -0.089, 0, 0.012, 0.244, 0.83, 0, trim);
  for (const x of [-0.39, 0.39]) model.box(0xffd481, x, 0.344, 0, 0.093, 0.036, 0.74, 0, lamp);
  return model.finish();
}

export function column() {
  const model = new Model();
  model.box(0xffffff, 0, 0, 0, 0.813, 0.85, 0.813);
  for (const sign of [-1, 1]) {
    model.box(0xffffff, 0, sign * 0.432, 0, 0.913, 0.098, 0.913);
    model.box(0xffffff, 0, sign * 0.474, 0, 1, 0.052, 1);
    model.box(0xab9981, 0, sign * 0.377, 0, 0.938, 0.015, 0.938, 0, trim);
    for (const offset of [-0.26, 0.26]) model.box(0xfff7ec, sign * 0.406, 0, offset, 0.052, 0.73, 0.085);
  }
  return model.projected(0.39, 1.73, 0.39);
}

export function viaduct(pier: boolean) {
  const model = new Model();
  const red = 0x983726,
    rust = 0x603329,
    rail = 0x524e46;
  if (pier) {
    for (const side of [-1, 1]) {
      model.box(red, side * 0.29, 0, 0, 0.208, 0.947, 0.63, 0, trim);
      for (const end of [-1, 1]) {
        model.box(rust, side * 0.29, 0, end * 0.32, 0.278, 0.938, 0.07, 0, trim);
        for (let index = 0; index < 11; index++)
          model.add(
            new THREE.SphereGeometry(0.021, 5, 4).scale(1, 0.302, 1),
            chrome,
            side * 0.29,
            index * 0.086 - 0.43,
            end * 0.358,
            trim
          );
      }
      model.box(red, 0, side * 0.46, 0, 1, 0.08, 0.963, 0, trim);
      model.box(iron, 0, side * 0.412, 0, 0.974, 0.023, 0.873, 0, trim);
    }
    for (let i = 0; i < 6; i++) {
      const slope = i % 2 ? 1 : -1;
      model.beam(
        rust,
        new THREE.Vector3(-slope * 0.24, i * 0.134 - 0.402, 0),
        new THREE.Vector3(slope * 0.24, i * 0.134 - 0.268, 0),
        0.064,
        trim
      );
    }
  } else {
    model.box(rail, 0, -0.064, 0, 0.921, 0.517, 1, 0, trim);
    for (const side of [-1, 1]) {
      model.box(iron, side * 0.475, -0.083, 0, 0.043, 0.7, 1, 0, trim);
      model.box(rail, side * 0.224, 0.396, 0, 0.043, 0.208, 1, 0, trim);
      for (const sign of [-1, 1]) model.box(rust, side * 0.46, 0.352 * sign - 0.074, 0, 0.08, 0.116, 1, 0, trim);
      for (let i = 0; i < 12; i++) {
        const diagonal = new THREE.BoxGeometry(0.012, 0.065, 1).rotateX((i % 2 ? 1 : -1) * 0.59).scale(1, 1, 0.1);
        model.add(diagonal, red, side * 0.497, -0.082, -0.4583 + i / 12, trim);
        model.box(chrome, side * 0.495, 0.184, i / 12 - 0.47, 0.01, 0.052, 0.005, 0, trim);
      }
    }
    for (let i = 0; i < 16; i++) model.box(0x543e32, 0, 0.245, i / 16 - 0.47, 0.849, 0.112, 0.034, 0, trim);
  }
  return model.projected(2, 2, 2);
}
const chrome = 0xb49c81;

export function figure(part: 'ragdoll_torso' | 'ragdoll_head' | 'ragdoll_limb' | 'leg') {
  const model = new Model();
  const jacket = 0x444635,
    fabric = 0x625f4d,
    padding = 0x26272a;
  const oval = (color: number, y: number, w: number, h: number, d: number, z = 0, finish = trim) =>
    model.add(new THREE.SphereGeometry(1, 12, 7).scale(w, h, d), color, 0, y, z, finish);
  if (part === 'ragdoll_head') {
    oval(padding, -0.036, 0.406, 0.446, 0.408);
    oval(jacket, 0.173, 0.492, 0.326, 0.487);
    oval(0x26303d, -0.01, 0.426, 0.176, 0.291, 0.204, glass);
    model.box(iron, 0, 0.12, 0.347, 0.794, 0.098, 0.279, 0.043, trim);
    for (const side of [-1, 1]) model.box(jacket, side * 0.413, -0.086, 0, 0.163, 0.399, 0.349, 0.072, trim);
  } else if (part === 'ragdoll_torso') {
    oval(fabric, 0, 0.492, 0.498, 0.422);
    for (const side of [-1, 1])
      model.add(new THREE.SphereGeometry(1, 10, 7).scale(0.252, 0.165, 0.424), jacket, side * 0.463, 0.271, 0, trim);
    model.box(jacket, 0, -0.013, 0, 0.851, 0.723, 0.828, 0.148, trim);
    model.box(padding, 0, -0.342, 0, 0.875, 0.121, 0.914, 0.043, trim);
    for (const side of [-1, 1]) model.box(jacket, side * 0.305, 0.342, 0.02, 0.172, 0.272, 0.808, 0.074, trim);
    for (let i = -1; i <= 1; i++) model.box(fabric, i * 0.225, -0.117, 0.372, 0.205, 0.285, 0.243, 0.035, trim);
    model.box(0xd2b777, 0, 0.186, 0.419, 0.352, 0.063, 0.029, 0, trim);
  } else {
    oval(part === 'leg' ? jacket : fabric, 0.232, 0.49, 0.284, 0.438);
    oval(fabric, -0.147, 0.408, 0.306, 0.38);
    model.box(padding, 0, 0.009, 0.242, 0.728, 0.214, 0.426, 0.103, trim);
    model.box(padding, 0, -0.389, 0.055, 0.787, 0.218, part === 'leg' ? 0.881 : 0.697, 0.104, trim);
    if (part === 'leg') model.box(iron, 0, -0.469, 0.034, 0.815, 0.061, 0.924, 0.026, trim);
  }
  return model.finish();
}

// Use the same local frame as the intact bay. Leave the broken glass openings
// empty in both the colour and shadow passes once a panel detaches.
export function brokenBay() {
  const model = new Model();
  const mortar = 0xcab9a4;
  for (const sign of [-1, 1]) {
    model.box(mortar, 0, sign * 0.429, 0, 0.971, 0.123, 0.68);
    model.box(0x978272, sign * 0.457, 0, 0, 0.067, 0.851, 0.79);
    model.box(0x644535, sign * 0.238, 0, 0, 0.012, 0.828, 0.194);
    for (let i = 0; i < 13; i++) {
      const angle = i * 2.4 + sign;
      const piece = new THREE.OctahedronGeometry(0.5)
        .rotateX(angle)
        .rotateZ(angle * 0.73)
        .scale(0.086, 0.102 + 0.078 * Math.cos(angle), 0.76);
      model.add(piece, i % 2 ? 0xd6c1a6 : 0xb38d74, (i - 6) * 0.076, sign * (0.363 + 0.042 * Math.sin(angle)), 0);
    }
    for (let i = 0; i < 6; i++) {
      const length = 0.14 + 0.08 * Math.sin(i * 3.78 + sign);
      model.add(
        new THREE.ConeGeometry(0.052, length, 3).rotateZ(sign > 0 ? Math.PI : 0),
        0x435564,
        i * 0.161 - 0.406,
        sign * (0.38 - length * 0.5),
        0
      );
    }
  }
  model.box(0x6a5142, 0, 0, 0, 0.052, 0.827, 0.54);
  return model.projected(2.1, 1.43, 0.21);
}
