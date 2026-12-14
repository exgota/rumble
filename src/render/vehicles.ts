import * as THREE from 'three';
import { Model, glass, trim, lamp } from './model';

const black = 0x15191d,
  rubber = 0x111216,
  chrome = 0xa1a7ab,
  glazing = 0x354453;
const steel = 0x36393d,
  red = 0xa63420,
  gold = 0xbc873e;

// Each profile is drawn in longitudinal/vertical coordinates, front at -Z.
function profile(model: Model, color: number, width: number, outline: number[][], finish = trim) {
  const shape = new THREE.Shape(outline.map(([z, y]) => new THREE.Vector2(-z, y)));
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: width - 0.026,
    bevelThickness: 0.013,
    bevelSize: 0.009,
    bevelSegments: 2,
    steps: 1,
  });
  geometry.translate(0, 0, 0.013 - width / 2).rotateY(Math.PI / 2);
  model.add(geometry, color, 0, 0, 0, finish);
}

function wheel(model: Model, side: number, z: number, radius: number, length: number, rail = false) {
  const y = radius - 0.5;
  const cylinder = (size: number, depth: number, x: number, color: number) => {
    const part = new THREE.CylinderGeometry(1, 1, depth, 20).rotateZ(Math.PI / 2).scale(1, size, size * length);
    model.add(part, color, side * x, y, z, trim);
  };
  const axle = rail ? 0.329 : 0.426;
  cylinder(radius, 0.126, axle, rail ? steel : rubber);
  cylinder(radius * 0.67, 0.009, axle + 0.064, chrome);
  cylinder(radius * 0.54, 0.01, axle + 0.066, black);
  cylinder(radius * 0.23, 0.013, axle + 0.067, chrome);
  for (let index = 0; index < 6; index++) {
    const angle = (index * Math.PI) / 3;
    const spoke = new THREE.BoxGeometry(0.008, radius * 0.36, radius * 0.108)
      .translate(0, radius * 0.405, 0)
      .rotateX(angle)
      .scale(1, 1, length);
    model.add(spoke, chrome, side * (axle + 0.07), y, z, trim);
  }
}

function lamps(model: Model, side: number, y: number) {
  for (const end of [-1, 1]) {
    model.box(black, side * 0.316, y, 0.485 * end, 0.286, 0.103, 0.023, 0.011, trim);
    model.box(end < 0 ? 0xffe8b5 : 0xd11208, side * 0.313, y, 0.493 * end, 0.217, 0.073, 0.012, 0.006, lamp);
    model.box(0xff690b, side * 0.442, y, 0.492 * end, 0.035, 0.072, 0.012, 0, lamp);
    if (side < 0) continue;
    model.box(chrome, 0, y - 0.097, end * 0.485, 0.93, 0.036, 0.026, 0.008, trim);
    model.box(0xe1b449, 0, y - 0.091, end * 0.496, 0.185, 0.071, 0.008, 0, trim);
  }
}

function automobile(taxi: boolean) {
  const model = new Model(),
    paint = taxi ? 0xef9c09 : 0xb42519;
  const sill = [[-0.48, -0.29]];
  // The wheel openings follow the tire ellipse in normalized body space.
  for (const axle of [-0.308, 0.307])
    for (let index = 0; index <= 10; index++) {
      const angle = (Math.PI * index) / 10;
      sill.push([axle - 0.09 * Math.cos(angle), -0.278 + 0.252 * Math.sin(angle)]);
    }
  profile(model, paint, 0.94, [
    ...sill,
    [0.48, -0.29],
    [0.483, 0.048],
    [0.36, 0.091],
    [-0.22, 0.085],
    [-0.46, 0.023],
    [-0.483, -0.042],
  ]);
  model.box(black, 0, -0.18, 0, 0.75, 0.235, 0.91, 0.025, trim);
  profile(
    model,
    glazing,
    0.813,
    [
      [-0.237, 0.08],
      [-0.084, 0.36],
      [0.156, 0.36],
      [0.317, 0.08],
    ],
    glass
  );
  model.box(paint, 0, 0.366, 0.035, 0.831, 0.049, 0.28, 0.021, trim);
  for (const side of [-1, 1]) {
    for (const axle of [-0.308, 0.307]) wheel(model, side, axle, 0.221, 1.44 / 4.3);
    model.box(black, side * 0.473, -0.135, 0, 0.016, 0.03, 0.413, 0, trim);
    model.box(black, side * 0.473, -0.064, 0.013, 0.012, 0.32, 0.004, 0, trim);
    for (const z of [-0.023, 0.183]) model.box(chrome, side * 0.475, 0.022, z, 0.016, 0.026, 0.044, 0.005, trim);
    model.box(black, side * 0.41, 0.212, 0.021, 0.017, 0.267, 0.023, 0, trim);
    model.box(paint, side * 0.45, 0.148, -0.176, 0.095, 0.062, 0.044, 0.021, trim);
    for (const end of [-1, 1]) {
      model.beam(
        paint,
        new THREE.Vector3(side * 0.409, 0.357, 0.035 + end * 0.133),
        new THREE.Vector3(side * 0.409, 0.071, 0.036 + end * 0.27),
        0.034,
        trim
      );
    }
    if (taxi) {
      for (let index = 0; index < 16; index++)
        model.box(
          black,
          side * 0.476,
          0.033 - (index % 2) * 0.029,
          -0.19 + index * 0.024,
          0.006,
          0.032,
          0.017,
          0,
          trim
        );
    }
    lamps(model, side, -0.082);
  }
  model.box(paint, 0, -0.212, 0.465, 0.953, 0.127, 0.062, 0.029, trim);
  model.box(black, 0, -0.269, 0.467, 0.866, 0.042, 0.047, 0.012, trim);
  model.box(chrome, 0, 0.026, 0.479, 0.861, 0.011, 0.017, 0, trim);
  model.box(black, 0, -0.119, 0.489, 0.243, 0.118, 0.016, 0.005, trim);
  model.box(0xd7ae53, 0, -0.121, 0.498, 0.163, 0.064, 0.004, 0, trim);
  for (let i = -2; i <= 2; i++) model.box(black, i * 0.024, -0.119, 0.501, 0.009, 0.033, 0.002, 0, trim);
  for (let i = 0; i < 6; i++)
    model.box(0x454a4a, 0, 0.137 + i * 0.029, 0.294 - i * 0.0167, 0.696, 0.003, 0.006, 0, trim);
  model.box(black, 0, -0.07, -0.486, 0.399, 0.135, 0.021, 0.01, trim);
  for (let i = -5; i <= 5; i++) model.box(chrome, i * 0.033, -0.073, -0.498, 0.009, 0.102, 0.004, 0, trim);
  if (taxi) {
    model.box(black, 0, 0.41, 0.054, 0.32, 0.044, 0.116, 0.013, trim);
    model.box(0x131312, 0, 0.454, 0.054, 0.281, 0.085, 0.071, 0.013, trim);
    for (let i = -2; i <= 2; i++) model.box(0xf2bf49, i * 0.036, 0.456, 0.054, 0.019, 0.046, 0.073, 0, lamp);
    for (const side of [-1, 1]) model.box(black, side * 0.106, 0.456, 0.054, 0.033, 0.067, 0.076, 0, trim);
  }
  return model.finish();
}

function truck(fuel: boolean) {
  const model = new Model(),
    paint = fuel ? red : 0xe6dfcd;
  model.box(black, 0, -0.297, 0, 0.82, 0.164, 0.954, 0.02, trim);
  profile(model, paint, 0.895, [
    [-0.48, -0.27],
    [-0.48, 0.014],
    [-0.42, 0.25],
    [-0.24, 0.25],
    [-0.24, -0.26],
  ]);
  profile(
    model,
    glazing,
    0.91,
    [
      [-0.482, 0.027],
      [-0.428, 0.212],
      [-0.285, 0.212],
      [-0.285, 0.035],
    ],
    glass
  );
  model.box(black, 0, -0.078, -0.483, 0.45, 0.186, 0.025, 0, trim);
  for (let index = 0; index < 5; index++)
    model.box(chrome, 0, -0.15 + index * 0.036, -0.497, 0.435, 0.011, 0.005, 0, trim);
  if (fuel) {
    model.add(
      new THREE.CylinderGeometry(1, 1, 0.685, 28).rotateX(Math.PI / 2).scale(0.47, 0.301, 1),
      0xbab7ae,
      0,
      0.1,
      0.135,
      trim
    );
    for (const z of [-0.16, 0.032, 0.247, 0.426])
      model.add(new THREE.TorusGeometry(1, 0.033, 6, 24).scale(0.468, 0.3, 0.37), red, 0, 0.1, z, trim);
  } else {
    model.box(0xede7db, 0, 0.151, 0.139, 0.956, 0.682, 0.686, 0.012, trim);
    model.box(0x244457, 0, 0.116, 0.14, 0.966, 0.158, 0.697, 0, trim);
    model.box(0xb3421b, 0, 0.027, 0.14, 0.967, 0.02, 0.697, 0, trim);
    for (let i = 0; i < 18; i++) model.box(0xbebbb3, 0, 0.15, -0.19 + i * 0.038, 0.964, 0.663, 0.005, 0, trim);
    for (const x of [-0.402, -0.048, 0.048, 0.402]) model.box(steel, x, 0.15, 0.493, 0.014, 0.601, 0.013, 0, trim);
  }
  for (const side of [-1, 1]) {
    for (const axle of [-0.359, 0.223, 0.389]) wheel(model, side, axle, 0.148, 0.49);
    model.box(steel, side * 0.476, 0.087, -0.403, 0.047, 0.087, 0.031, 0.01, trim);
    lamps(model, side, -0.16);
  }
  return model.finish();
}

function railway(car: 'train_engine' | 'train_gold' | 'tank') {
  const model = new Model();
  model.box(black, 0, -0.269, 0, 0.967, 0.117, 0.992, 0.009);
  model.box(gold, 0, -0.215, 0, 0.982, 0.026, 0.985, 0, trim);
  for (const side of [-1, 1]) {
    for (const axle of [-0.4, -0.262, 0.262, 0.4]) wheel(model, side, axle, 0.119, 0.4, true);
    for (const end of [-1, 1]) {
      model.box(steel, side * 0.39, -0.357, end * 0.325, 0.095, 0.068, 0.25, 0.013, trim);
      model.box(black, side * 0.33, -0.187, end * 0.487, 0.17, 0.153, 0.02, 0, trim);
    }
    model.box(steel, side * 0.341, -0.349, 0, 0.115, 0.152, 0.336, 0.027);
  }
  if (car === 'tank') {
    model.add(
      new THREE.CylinderGeometry(1, 1, 0.922, 32).rotateX(Math.PI / 2).scale(0.43, 0.302, 1),
      0xb4afa3,
      0,
      0.104,
      0,
      trim
    );
    for (const z of [-0.425, -0.251, 0.251, 0.425])
      model.add(new THREE.TorusGeometry(1, 0.05, 6, 28).scale(0.438, 0.306, 0.38), red, 0, 0.104, z, trim);
    model.add(new THREE.CylinderGeometry(0.087, 0.1, 0.076, 16), steel, 0, 0.436, 0, trim);
    for (let i = 0; i < 9; i++) model.box(chrome, 0.472, -0.17 + i * 0.078, 0, 0.02, 0.018, 0.096, 0, trim);
    for (const z of [-0.05, 0.05]) model.box(steel, 0.476, 0.132, z, 0.026, 0.716, 0.012, 0, trim);
  } else if (car === 'train_gold') {
    model.box(0x42382d, 0, 0.124, 0, 0.934, 0.652, 0.936, 0.031, trim);
    for (let index = -10; index <= 10; index++) model.box(gold, 0, 0.12, index * 0.044, 0.964, 0.625, 0.016, 0, trim);
    for (const height of [-0.182, 0.402]) model.box(gold, 0, height, 0, 0.976, 0.057, 0.962, 0, trim);
    for (const side of [-1, 1]) {
      model.box(black, side * 0.483, 0.11, 0, 0.018, 0.445, 0.29, 0, trim);
      model.add(
        new THREE.TorusGeometry(0.13, 0.014, 6, 24).rotateY(Math.PI / 2).scale(1, 1, 0.405),
        gold,
        side * 0.486,
        0.11,
        0,
        trim
      );
      for (const end of [-1, 1]) model.box(gold, side * 0.491, 0.11, end * 0.15, 0.015, 0.535, 0.013, 0, trim);
    }
  } else {
    model.box(red, 0, 0.022, 0, 0.893, 0.418, 0.953, 0.029, trim);
    model.box(steel, 0, 0.226, 0.112, 0.796, 0.343, 0.69, 0.024, trim);
    model.box(red, 0, 0.301, -0.269, 0.95, 0.319, 0.267, 0.025, trim);
    model.box(black, 0, 0.456, -0.269, 0.987, 0.06, 0.292, 0.011, trim);
    model.box(black, 0, 0.097, -0.47, 0.467, 0.194, 0.045, 0.018, trim);
    for (let i = 0; i < 6; i++) model.box(chrome, 0, 0.024 + i * 0.029, -0.494, 0.436, 0.009, 0.01, 0, trim);
    for (const y of [-0.053, 0.175]) model.box(0xdfc591, 0, y, 0, 0.91, 0.029, 0.956, 0, trim);
    for (const side of [-1, 1]) {
      model.box(glazing, side * 0.21, 0.322, -0.399, 0.364, 0.162, 0.022, 0.009, glass);
      model.box(glazing, side * 0.471, 0.326, -0.27, 0.025, 0.154, 0.177, 0, glass);
      model.add(
        new THREE.CylinderGeometry(0.059, 0.059, 0.036, 12).rotateX(Math.PI / 2).scale(1, 1, 0.42),
        0xffdaa3,
        side * 0.314,
        0.113,
        -0.476,
        lamp
      );
      for (let i = 0; i < 12; i++)
        model.box(black, side * 0.402, 0.287, -0.068 + i * 0.043, 0.021, 0.188, 0.016, 0, trim);
      for (let i = 0; i < 8; i++)
        model.box(chrome, side * 0.481, 0.003, -0.43 + i * 0.12, 0.014, 0.355, 0.006, 0, trim);
      model.box(chrome, side * 0.481, 0.186, 0, 0.014, 0.016, 0.889, 0, trim);
      // Seven-segment running number, on both flanks.
      for (const [digit, segments] of ['acdefg', 'abcdef', 'abcdg'].entries()) {
        for (const [index, [x, y]] of [
          [0, 1],
          [1, 0.5],
          [1, -0.5],
          [0, -1],
          [-1, -0.5],
          [-1, 0.5],
          [0, 0],
        ].entries()) {
          if (!segments.includes('abcdefg'[index])) continue;
          model.box(
            0xffe9bc,
            side * 0.452,
            0.058 + y * 0.07,
            0.105 - side * ((digit - 1) * 0.068 + x * 0.02),
            0.006,
            x ? 0.067 : 0.015,
            x ? 0.007 : 0.043,
            0,
            trim
          );
        }
      }
    }
  }
  return model.finish();
}

export function vehicle(
  style: 'vehicle_taxi' | 'sport' | 'vehicle_truck' | 'fuel' | 'train_engine' | 'train_gold' | 'tank'
) {
  if (style === 'vehicle_taxi' || style === 'sport') return automobile(style === 'vehicle_taxi');
  if (style === 'vehicle_truck' || style === 'fuel') return truck(style === 'fuel');
  return railway(style);
}
