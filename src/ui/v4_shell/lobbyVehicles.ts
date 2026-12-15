import * as THREE from 'three';
import { VoxelMesh } from '../../character/v4/voxelMesh';

const charcoal = 0x222226,
  steel = 0x555356,
  brass = 0xc09559;
const sides = [-1, 1];

export function buildCybercab() {
  const body = new VoxelMesh();
  const gold = 0xdcc08a,
    glass = 0x393d42;
  const axles = [-1.36, 1.32];
  // Longitudinal runs follow the greenhouse, wedge and both open wheel arches.
  for (let index = 0; index < 112; index++) {
    const z = (index - 55.5) * 0.038;
    const nose = Math.max(0, z - 1.33);
    const tail = Math.max(0, -z - 1.63);
    const width = 0.877 - nose * nose * 0.24 - tail * tail * 0.28;
    const belt = 0.935 - z * 0.046 - nose * 0.17;
    const roof = Math.min(1.408, 1.443 - 0.061 * (z + 0.53) ** 2, 1.482 - 0.455 * z, 1.574 + 0.278 * z);
    const arch = Math.min(...axles.map((axle) => Math.abs(z - axle)));
    const bottom = arch < 0.406 ? 0.37 + Math.sqrt(0.406 ** 2 - arch ** 2) : 0.166;
    body.box(charcoal, 0, 0.36, z, width * 2 - 0.316, 0.464, 0.038);
    if (z > 1.79 || z < -1.8) body.box(charcoal, 0, 0.19, z, width * 2 - 0.018, 0.179, 0.038);
    if (z > 1.9) body.box(gold, 0, 0.459, z, width * 2 - 0.014, 0.362, 0.038);
    if (belt > bottom) {
      body.box(gold, 0, (bottom + belt) / 2, z, width * 2, belt - bottom, 0.038, 0.98 - (index % 3) * 0.008);
      if (bottom < 0.2) body.box(charcoal, 0, 0.191, z, width * 2 + 0.012, 0.109, 0.038);
    }
    const top = Math.max(belt, roof);
    const steps = Math.ceil((top - belt) / 0.028);
    for (let row = 0; row < steps; row++) {
      const height = (top - belt) / steps;
      const y = belt + (row + 0.5) * height;
      const span = width - (y - belt) * 0.35;
      const trim = row === 0 || z < -1.53 || z > 1.19 || Math.abs(z + 0.83) < 0.033;
      body.box(trim ? gold : glass, 0, y, z, span * 2, height, 0.038, 0.93 + 0.1 * (row / steps));
      if (row === steps - 1 && !trim) {
        for (const side of sides) body.box(gold, side * (span - 0.027), y + 0.008, z, 0.059, height, 0.039);
      }
    }
    for (const side of sides) {
      if (arch > 0.42 && Math.abs(z + 0.91) < 0.019) body.box(0x7a613e, side * width, 0.568, z, 0.01, 0.606, 0.012);
      if (z > 1.82) body.box(0xfffae9, side * (width - 0.005), belt - 0.042, z, 0.025, 0.032, 0.038);
    }
  }
  for (const axle of axles)
    for (const side of sides) {
      for (const [offset, radius, depth, color] of [
        [0.78, 0.365, 0.212, 0x17171b],
        [0.89, 0.319, 0.018, 0x383538],
        [0.904, 0.297, 0.015, 0xbca476],
        [0.915, 0.266, 0.012, 0xe3c68f],
        [0.927, 0.065, 0.024, 0xb59865],
        [0.942, 0.039, 0.009, 0x837054],
      ]) {
        for (let row = -17; row <= 17; row++) {
          const extent = Math.sqrt(1 - (row / 17.5) ** 2);
          body.box(
            color,
            side * offset,
            0.365 + (row * radius) / 17.5,
            axle,
            depth,
            radius / 17.5,
            extent * radius * 2,
          );
        }
      }
    }
  body.box(0x322e2a, 0, 0.654, 2.129, 1.45, 0.073, 0.018);
  body.box(0xfffdf4, 0, 0.658, 2.143, 1.44, 0.036, 0.015, 2.1);
  body.box(charcoal, 0, 0.203, 2.127, 1.433, 0.188, 0.05);
  body.box(gold, 0, 0.449, 2.131, 1.445, 0.323, 0.023);
  body.box(0xa62c22, 0, 0.899, -2.134, 1.51, 0.036, 0.03);
  const mesh = body.finish(29, 0x584d39);
  // Let roof glass pick up broad bands of skylight independently of the satin shell.
  mesh.material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `
      if (vColor.b > vColor.r && vColor.b > .047) {
        vec3 reflected = inverseTransformDirection(reflect(-normalize(vViewPosition),normal),viewMatrix);
        float sky = smoothstep(-.2,.7,reflected.y);
        float panes = smoothstep(.14,.17,abs(fract(reflected.x*4.0)-.5));
        outgoingLight += vec3(.24,.21,.19)*sky*(.28+panes*.58);
      }
      #include <opaque_fragment>
    `,
    );
  };
  return mesh;
}

export function buildCableCar() {
  const model = new VoxelMesh();
  const red = 0xb8351e,
    cream = 0xffe2a2,
    wood = 0x5a2d21;
  model.box(charcoal, 0, 0.31, 0, 1.64, 0.52, 5.35);
  model.box(wood, 0, 0.612, 0, 2.16, 0.15, 6.15);
  for (const side of sides) {
    model.box(steel, side * 1.08, 0.409, 0, 0.37, 0.095, 6.17);
    model.box(brass, side * 1.25, 0.43, 0, 0.023, 0.062, 6.17);
    model.box(red, side * 0.92, 0.994, 0, 0.1, 0.64, 3.1);
    model.box(cream, side * 0.981, 1.03, 0, 0.014, 0.31, 3.02);
    for (let index = -4; index <= 4; index++) {
      const z = index * 0.728;
      model.box(red, side * 0.956, 1.71, z, 0.086, 2.1, 0.088);
      model.box(brass, side * 1.018, 1.72, z, 0.023, 1.57, 0.033);
      if (Math.abs(index) < 3) model.box(wood, side * 0.9, 1.86, z, 0.106, 1.16, 0.084);
    }
    model.box(wood, side * 0.734, 0.819, 0, 0.32, 0.32, 5.49);
    for (let plank = 0; plank < 4; plank++)
      model.box(0xa76531, side * 0.734, 0.988 + plank * 0.09, 0, 0.352 - plank * 0.077, 0.077, 5.49);
    model.box(wood, side * 0.93, 2.46, 0, 0.123, 0.174, 6.12);
    model.box(cream, side * 0.992, 2.5, 0, 0.048, 0.048, 6.1);
    model.box(red, 0, 1.094, side * 2.969, 1.98, 0.81, 0.134);
    model.box(cream, 0, 1.069, side * 3.041, 1.74, 0.65, 0.033);
    for (const x of [-0.93, -0.31, 0.31, 0.93]) model.box(wood, x, 1.946, side * 2.99, 0.088, 1.176, 0.083);
    for (const x of [-0.63, 0.63]) model.box(red, x, 1.04, side * 3.066, 0.406, 0.39, 0.036);
    model.box(cream, 0, 1.47, side * 3.041, 1.96, 0.069, 0.067);
    model.box(charcoal, 0, 0.542, side * 3.159, 2.22, 0.172, 0.229);
    model.box(wood, 0, 2.454, side * 3.05, 1.96, 0.149, 0.065);
    for (let column = -1; column <= 1; column++) {
      model.box(cream, column * 0.617, 2.344, side * 3.046, 0.554, 0.04, 0.044);
      model.box(cream, column * 0.617, 1.57, side * 3.046, 0.554, 0.04, 0.044);
      for (const edge of sides) model.box(brass, column * 0.617 + edge * 0.264, 1.95, side * 3.047, 0.021, 0.795, 0.04);
    }
    for (const x of [-1.035, 1.035]) {
      model.box(brass, x, 1.475, side * 2.964, 0.033, 1.757, 0.049);
      model.box(cream, x, 0.634, side * 3.11, 0.136, 0.116, 0.111);
    }
    for (let slat = 0; slat < 5; slat++) model.box(steel, 0, 0.299 + slat * 0.042, side * 2.907, 1.051, 0.026, 0.34);
    for (const [depth, radius, color] of [
      [3.091, 0.148, wood],
      [3.141, 0.126, brass],
      [3.178, 0.098, 0xfff7d6],
    ]) {
      for (let row = -4; row <= 4; row++)
        model.box(
          color,
          0,
          1.034 + (row * radius) / 4.5,
          side * depth,
          2 * radius * Math.sqrt(1 - (row / 4.5) ** 2),
          radius / 4.5,
          0.065,
          color === 0xfff7d6 ? 2 : 1,
        );
    }
  }
  model.box(red, 0, 2.592, 0, 2.38, 0.133, 6.43);
  model.box(wood, 0, 2.69, 0, 2.28, 0.095, 6.33);
  model.box(brass, 0, 2.81, 0, 1.31, 0.167, 5.89);
  for (let index = -7; index <= 7; index++) model.box(0x402524, 0, 2.819, index * 0.382, 1.34, 0.099, 0.304);
  for (let row = 0; row < 5; row++) model.box(wood, 0, 2.92 + row * 0.04, 0, 1.69 - row * row * 0.049, 0.04, 6.16);
  model.box(charcoal, 0, 3.193, 2.15, 0.197, 0.189, 0.197);
  model.box(brass, 0, 3.207, 2.15, 0.359, 0.067, 0.359);
  return model.finish();
}

// Decorative lobby prop with a local origin at the curb.
export function buildLobbyProp() {
  const model = new VoxelMesh();
  model.oval(steel, 0, 0.53, 0, 0.146, 1.05, 0.146);
  for (const y of [0.06, 0.124, 0.4, 0.7, 0.91, 1.09]) model.oval(charcoal, 0, y, 0, 0.19, 0.071, 0.19);
  model.oval(0x913d24, 0, 0.34, 0, 0.213, 0.256, 0.213);
  model.oval(brass, 0, 0.688, 0, 0.181, 0.038, 0.181);
  model.box(0x302e2d, 0, 0.536, -0.116, 0.103, 0.34, 0.118);
  model.box(steel, 0, 0.491, 0.121, 0.094, 0.087, 0.176);
  return model.finish();
}
