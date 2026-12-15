import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { VoxelMesh } from '../../character/v4/voxelMesh';
import { trackCenter } from './lobbyChoreography';

const cream = 0xffebc7,
  slate = 0x353333,
  stone = 0xb8a895;
const sides = [-1, 1];

function block(side: number, index: number) {
  const house = new VoxelMesh();
  const wall = [0xb37757, 0x859d84, 0xe2ba85, 0x97a7ab, 0xc49174, 0xe0d1b6][(index + (side > 0 ? 0 : 2)) % 6];
  const floors = index % 3 === 2 ? 2 : 3;
  const height = floors * 3 + 0.63;
  const box = (color: number, offset: number, y: number, z: number, depth: number, h: number, w: number, shade = 1) =>
    house.box(color, (8.25 - offset) * side, y, z, depth, h, w, shade);
  box(wall, -3, height / 2 - 0.4, 0, 6, height + 1, 6.36);
  for (let row = 0; row < height * 6; row++) box(wall, 0, row / 6, 0, 0.044, 0.154, 6.35, 0.89 + (row % 4) * 0.03);
  for (let stair = 0; stair < 6; stair++) box(stone, 1.22 - stair * 0.19, stair * 0.146, 1.88, 0.43, 0.15, 1.65);
  box(slate, 0.09, 1.91, 1.91, 0.22, 2.55, 1.31);
  box(0x5a3730, 0.23, 1.83, 1.91, 0.09, 2.02, 1.14);
  for (const offset of sides) {
    box(cream, 0.53, 2, 1.92 + offset * 0.79, 0.32, 2.59, 0.24);
    box(cream, 0.54, 3.28, 1.92 + offset * 0.79, 0.43, 0.25, 0.36);
  }
  for (let floor = 0; floor < floors; floor++) {
    const y = floor * 3 + 1.95;
    for (const bay of [-1.48, 1.48]) {
      if (!floor && bay > 0) continue;
      box(wall, 0.37, y, bay, 0.77, 2.96, 2.42);
      for (const panel of [-1, 0, 1]) {
        const z = bay + panel * 0.795,
          offset = panel === 0 ? 0.97 : 0.78;
        box(cream, offset - 0.1, y, bay + panel * 0.795, 0.23, 2.32, 0.795);
        box(0x625649, offset + 0.027, y, z, 0.052, 2.11, 0.687);
        box(0x38414a, offset + 0.058, y, z, 0.034, 1.964, 0.596, 0.73 + ((index + floor + panel + 5) % 4) * 0.17);
        box(0x727979, offset + 0.081, y + 0.64, z, 0.018, 0.593, 0.572);
        box(cream, offset + 0.098, y + 0.33, z, 0.053, 0.064, 0.655);
        box(cream, offset + 0.058, y - 1.15, z, 0.22, 0.11, 0.843);
        box(cream, offset + 0.061, y + 1.16, z, 0.23, 0.12, 0.829);
      }
      for (const direction of sides) {
        box(cream, 0.41, y, bay + direction * 1.21, 0.87, 0.106, 0.098);
        box(cream, 0.47, y, bay + direction * 1.21, 0.87, 2.61, 0.067);
      }
      box(cream, 0.56, y + 1.45, bay, 1.25, 0.143, 2.67);
      box(wall, 0.52, y - 1.39, bay, 1.13, 0.23, 2.51, 0.72);
    }
    box(cream, 0.095, y + 1.46, 0, 0.26, 0.149, 6.33);
  }
  for (let row = 0; row < 4; row++)
    box(row === 2 ? wall : cream, 0.5, height + row * 0.117, 0, 1.47 + row * 0.249, 0.119, 6.38);
  for (let tooth = -11; tooth <= 11; tooth++) box(cream, 1.19, height - 0.131, tooth * 0.266, 0.217, 0.252, 0.144);
  box(slate, -1, height + 0.486, 0, 4, 0.14, 6.39);
  const building = house.finish(11, 0x121212);
  building.position.z = -0.6 - index * 6.4;
  return building;
}

function trees() {
  const foliage = new VoxelMesh();
  let seed = 11;
  function random() {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  }
  for (const side of sides)
    for (let tree = 0; tree < 8; tree++) {
      const x = side * 5.84,
        z = -3 - tree * 9.7 + (side < 0 ? -2 : 0);
      foliage.box(0x534338, x, 1.58, z, 0.27, 3.16, 0.25);
      for (let index = 0; index < (tree < 3 ? 1100 : 160); index++) {
        const a = random() * 2 - 1,
          b = random() * 2 - 1,
          c = random() * 2 - 1;
        if (a * a + b * b + c * c > 1) continue;
        const size = (0.117 + random() * 0.19) * (tree < 3 ? 1 : 1.7);
        foliage.box(
          [0x37432a, 0x6e753b, 0x404f27, 0x556334][index % 4],
          x + a * 1.34,
          3.92 + b * 1.73,
          z + c * 1.36,
          size,
          size,
          size,
          0.85 + 0.4 * b,
        );
      }
    }
  return foliage.finish(5, 0x101010);
}

function skyline() {
  const city = new VoxelMesh();
  for (let tower = 0; tower < 30; tower++) {
    const x = ((tower * 17) % 41) - 20,
      z = -81 - (tower % 7) * 4;
    const h = 5 + ((tower * 67) % 14);
    city.box(0x998776, x, h * 0.5, z, 3.83, h, 4.2);
    for (let row = 1; row < h; row++) city.box(0x655d57, x, row, z + 2.14, 3.65, 0.61, 0.09);
  }
  for (let row = 0; row < 66; row++) {
    const span = 7.7 - row * 0.113;
    city.box(row % 2 ? 0xc1ab92 : 0xffe9c9, -0.77, row * 0.391, -74, span, 0.395, span);
  }
  for (const x of [11, 25]) {
    for (const side of sides) city.box(0x86604a, x + side * 0.57, 11, -86, 0.312, 22, 0.48);
    for (let row = 0; row < 7; row++) city.box(0x86604a, x, 11 + row * 1.79, -86, 1.29, 0.24, 0.37);
  }
  city.box(0xa07852, 16, 14, -86, 42, 0.68, 1.87);
  return city.finish();
}

function rails() {
  const steel = new VoxelMesh();
  for (const side of sides) {
    steel.box(stone, side * 7.2, 0.027, -40, 4.14, 0.269, 112);
    for (let index = 0; index < 110; index++)
      steel.box(stone, side * 5.16, 0.09, 7 - index, 0.26, 0.25, 0.982, 0.71 + (index % 3) * 0.079);
    for (const offset of [-0.61, 0, 0.61]) {
      const x = side * trackCenter + offset;
      steel.box(0x252526, x, 0.006, -40, 0.155, 0.031, 115);
      steel.box(0xa6a19a, x, 0.026, -40, 0.076, 0.017, 115);
      steel.box(0xe1d8bb, x - 0.023, 0.036, -40, 0.012, 0.01, 115);
    }
    for (let index = 0; index < 22; index++)
      steel.box(0xe3aa31, side * 0.077, 0.009, 4 - index * 5, 0.077, 0.011, 3.46);
    for (let index = -6; index <= 6; index++) steel.box(0xe9d9b6, index * 0.771, 0.016, -22, 0.446, 0.013, 2.268);
  }
  return steel.finish(50, 0x87827c);
}

async function wetStreet(scene: THREE.Scene) {
  const loader = new THREE.TextureLoader();
  const [map, normal] = await Promise.all(
    ['diff', 'nor'].map((name) =>
      loader.loadAsync(import.meta.env.BASE_URL + 'assets/textures/asphalt/' + name + '.jpg'),
    ),
  );
  for (const texture of [map, normal]) {
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(4, 30);
    texture.anisotropy = 4;
  }
  map.colorSpace = THREE.SRGBColorSpace;
  const road = new THREE.Mesh(
    new THREE.PlaneGeometry(14, 105),
    new THREE.MeshPhongMaterial({
      map,
      normalMap: normal,
      normalScale: new THREE.Vector2(0.52, 0.52),
      shininess: 42,
      specular: 0x67615b,
      color: 0xb0aaa7,
    }),
  );
  road.rotation.x = -Math.PI / 2;
  road.position.z = -43;
  road.receiveShadow = true;
  scene.add(road);
  const mirror = new Reflector(new THREE.PlaneGeometry(14, 105), {
    textureWidth: 640,
    textureHeight: 360,
    multisample: 0,
    color: 0x999999,
  });
  const material = mirror.material as THREE.ShaderMaterial;
  material.transparent = true;
  material.depthWrite = false;
  material.uniforms.asphalt = { value: normal };
  material.vertexShader = 'varying vec2 surface;\n' + material.vertexShader.replace('vUv =', 'surface = uv; vUv =');
  material.fragmentShader =
    'varying vec2 surface; uniform sampler2D asphalt;\n' +
    material.fragmentShader
      .replace(
        'vec4 base = texture2DProj( tDiffuse, vUv );',
        `
      vec2 grain = texture2D(asphalt,surface*vec2(4.,30.)).rg-.5;
      vec2 pool = texture2D(asphalt,surface*vec2(.3,3.)).rg-.5;
      vec4 base = texture2D(tDiffuse,vUv.xy/vUv.w+grain*vec2(.013,.08)+pool*.018);
    `,
      )
      .replace('color ), 1.0', 'color ), clamp(.27+pool.x*.78,.08,.5)');
  mirror.rotation.x = -Math.PI / 2;
  mirror.position.set(0, 0.001, -43);
  mirror.renderOrder = 1;
  scene.add(mirror);
}

/** Weather endpoints: Control is a crisp Pacific afternoon, A is the golden-hour teardown. */
const weather = {
  control: { sky: ['#ffffff', '#e4eef7', '#86a9cf'], fog: 0xdbe6ee, sun: 0xfff1de, power: 2.75, height: 9, fill: 0xf2f7ff, ground: 0x9b9ca3 },
  golden: { sky: ['#fff3c2', '#ffd79c', '#a3a8c2'], fog: 0xffd9a6, sun: 0xffbe74, power: 2.85, height: 5.6, fill: 0xffedd0, ground: 0x93807f },
};

function mix(from: string | number, to: string | number, phase: number) {
  return new THREE.Color(from).lerp(new THREE.Color(to), phase);
}

export function createStreetLighting(scene: THREE.Scene) {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 512;
  const context = canvas.getContext('2d')!;
  const background = new THREE.CanvasTexture(canvas);
  background.colorSpace = THREE.SRGBColorSpace;
  scene.background = background;
  const fog = new THREE.FogExp2(0xffe8c5, 0.0145);
  scene.fog = fog;
  const sun = new THREE.DirectionalLight(0xffe4b9, 2.68);
  sun.position.set(-5, 8, -7);
  sun.target.position.set(2, 0, 0);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -8, right: 8, bottom: -8, top: 8, near: 0.1, far: 32 });
  sun.shadow.normalBias = 0.012;
  sun.shadow.bias = -0.00018;
  const fill = new THREE.HemisphereLight(0xfff8ee, 0xaea2a1, 1.71);
  scene.add(sun, sun.target, fill);

  function setWeather(phase: number) {
    const { control, golden } = weather;
    const gradient = context.createRadialGradient(165, 240, 8, 180, 260, 770);
    [0, 0.32, 1].forEach((stop, index) =>
      gradient.addColorStop(stop, `#${mix(control.sky[index], golden.sky[index], phase).getHexString()}`),
    );
    context.fillStyle = gradient;
    context.fillRect(0, 0, 1024, 512);
    background.needsUpdate = true;
    fog.color.copy(mix(control.fog, golden.fog, phase));
    sun.color.copy(mix(control.sun, golden.sun, phase));
    sun.intensity = THREE.MathUtils.lerp(control.power, golden.power, phase);
    sun.position.y = THREE.MathUtils.lerp(control.height, golden.height, phase);
    fill.color.copy(mix(control.fill, golden.fill, phase));
    fill.groundColor.copy(mix(control.ground, golden.ground, phase));
  }

  function setShadows(size: number) {
    sun.castShadow = size > 0;
    if (size > 0 && sun.shadow.mapSize.x !== size) {
      sun.shadow.mapSize.set(size, size);
      sun.shadow.map?.dispose();
      sun.shadow.map = null;
    }
  }

  return { setWeather, setShadows };
}

// The showcase supplies the street only. The live host can mount the choreography
// in its own city without importing this renderer, lighting or texture selection.
export function streetChunks(scene: THREE.Scene) {
  const chunks: Array<() => void | Promise<void>> = [
    () => wetStreet(scene),
    () => {
      scene.add(rails());
    },
    () => {
      scene.add(skyline());
    },
  ];
  for (let index = 0; index < 12; index++)
    for (const side of sides)
      chunks.push(() => {
        scene.add(block(side, index));
      });
  chunks.push(() => {
    scene.add(trees());
  });
  return chunks;
}
