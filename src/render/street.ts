import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Model, lamp, trim } from './model';
import { detailed, generator, lettering, surface } from './surfaces';

const propFiles = { barrel: 'barrel_03', hydrant: 'fire_hydrant', barrier: 'concrete_road_barrier' };

export function loadProp(
  name: keyof typeof propFiles,
  install: (geometry: THREE.BufferGeometry, material: THREE.MeshStandardMaterial) => boolean
) {
  // The optimized hydrant supplies one shared set of maps for both meshes.
  const manager = new THREE.LoadingManager();
  if (name === 'hydrant') manager.setURLModifier((url) => url.replace('fire_hydrant_aged_', 'fire_hydrant_'));
  new GLTFLoader(manager).load(`./assets/models/${name}/${propFiles[name]}.gltf`, (asset) => {
    asset.scene.updateMatrixWorld(true);
    const parts: THREE.BufferGeometry[] = [];
    const materials = new Set<THREE.MeshStandardMaterial>();
    let selected: THREE.MeshStandardMaterial | undefined;
    asset.scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      materials.add(object.material);
      // Hydrant includes two complete variants placed alongside each other.
      if (!object.name.endsWith('_aged')) {
        selected = object.material;
        parts.push(object.geometry.clone().applyMatrix4(object.matrixWorld));
      }
      object.geometry.dispose();
    });
    if (selected) {
      const geometry = mergeGeometries(parts);
      selected.side = THREE.FrontSide;
      if (install(geometry, selected)) materials.delete(selected);
      else geometry.dispose();
    }
    for (const material of materials) {
      for (const value of new Set(Object.values(material))) if (value instanceof THREE.Texture) value.dispose();
      material.dispose();
    }
  });
}

type Placement = [number, number, number?, number?];
function place(
  scene: THREE.Scene,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  locations: Placement[],
  shadows = true
) {
  const mesh = new THREE.InstancedMesh(geometry, material, locations.length);
  const matrix = new THREE.Matrix4();
  locations.forEach(([x, z, angle = 0, scale = 1], index) => {
    matrix
      .makeRotationY(angle)
      .scale(new THREE.Vector3(scale, scale, scale))
      .setPosition(x, 0, z);
    mesh.setMatrixAt(index, matrix);
  });
  mesh.castShadow = shadows;
  mesh.receiveShadow = true;
  scene.add(mesh);
  return mesh;
}

function skyline(scene: THREE.Scene) {
  const random = generator();
  const roofs = new Model();
  const blocks = [new Model(), new Model()];
  function tower(x: number, z: number, width: number, floors: number) {
    const depth = 9 + random() * 7,
      style = random() > 0.52 ? 0 : 1;
    const tint = new THREE.Color()
      .setHSL(0.06 + random() * 0.05, 0.08 + 0.19 * random(), 0.63 + 0.36 * random())
      .getHex();
    // Street-level bays and projecting cornices break up the nearest blocks.
    if (Math.abs(x) < 46 && Math.abs(z) < 48) {
      const wall = x > 0 ? -1 : 1;
      const face = x + wall * width * 0.5;
      const canopy = style ? 0x1e3638 : 0x642f22;
      roofs.box(0x1c2830, face, 1.49, z, 0.18, 2.94, depth);
      roofs.box(0x7b7062, face, 3.42, z, 0.84, 0.22, depth + 0.38);
      for (let bay = 0; bay < 5; bay++) {
        const center = z + ((bay - 2) * depth) / 5;
        const awning = new THREE.BoxGeometry(1.26, 0.14, depth * 0.177).rotateZ(-wall * 0.32);
        roofs.add(awning, canopy, face + wall * 0.62, 2.9, center);
        roofs.box(canopy, face + wall * 1.18, 2.59, center, 0.09, 0.32, depth * 0.177);
        roofs.box(0x87776a, face, 1.49, center - depth / 10, 0.56, 2.94, 0.31);
        roofs.box(0x3f3833, face, 1.49, center, 0.26, 2.94, 0.08);
      }
      for (let floor = 1; floor < floors; floor++) {
        roofs.box(0x726656, face, floor * 3.5 + 0.34, z, 0.56, 0.135, depth + 0.23);
      }
    }
    let base = 0;
    const tiers = floors > 8 ? 3 : 1;
    for (let i = 0; i < tiers; i++) {
      const height = (i ? 1 + Math.floor(random() * 3) : floors) * 3.5;
      const w = width * (1 - i * 0.19),
        d = depth * (1 - i * 0.18);
      blocks[style].box(tint, x, base + height / 2, z, w, height, d);
      base += height;
      roofs.box(0x655f56, x, base - 0.34, z, w + 0.3, 0.29, d + 0.3);
      roofs.box(0xb4a593, x, base, z, w + 0.55, 0.24, d + 0.55);
    }
    roofs.box(0x787775, x, base + 1.1, z, width * 0.39, 2.22, depth * 0.44);
    if (random() < 0.47) {
      const offset = x + width * 0.28;
      roofs.add(new THREE.CylinderGeometry(1.58, 1.49, 3.7, 14), 0x735445, offset, base + 2.55, z);
      roofs.add(new THREE.ConeGeometry(1.84, 1, 14), 0x33363c, offset, base + 4.87, z);
      for (const y of [1.1, 2.24, 3.82])
        roofs.add(new THREE.CylinderGeometry(1.6, 1.6, 0.12, 14), 0x292622, offset, base + y, z);
    }
  }
  for (const side of [-1, 1]) {
    for (let i = -4; i <= 4; i++) {
      tower(side * (38 + random() * 4), i * 15, 13 + random() * 4, 3 + Math.floor(random() * 6));
      if (i !== 0)
        tower(
          i * 17,
          side < 0 ? -38 - random() * 12 : 55 + random() * 6,
          13 + random() * 3,
          3 + Math.floor(random() * 7)
        );
    }
  }
  for (let i = 0; i < 50; i++) {
    const angle = (i * Math.PI) / 25,
      distance = 81 + random() * 28;
    tower(Math.sin(angle) * distance, Math.cos(angle) * distance, 12 + random() * 7, 4 + Math.floor(random() * 10));
  }
  scene.add(new THREE.Mesh(roofs.finish(), new THREE.MeshLambertMaterial({ vertexColors: true })));
  blocks.forEach((block, index) => {
    const facade = surface(index ? 'concrete' : 'brick');
    facade.vertexColors = true;
    facade.onBeforeCompile = (shader) => {
      shader.vertexShader =
        'varying vec3 address;\n' +
        shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n address=position;');
      shader.fragmentShader =
        'varying vec3 address;\n' +
        shader.fragmentShader.replace(
          '#include <metalnessmap_fragment>',
          `
        #include <metalnessmap_fragment>
        vec2 grid = vec2((address.x+address.z)/2.34,address.y/3.5);
        vec2 pane = abs(fract(grid)-.5);
        vec2 size = vec2(${index ? '.414' : '.315'},.335);
        float cornice = smoothstep(.43,.47,pane.y);
        float inside = step(pane.x,size.x)*step(pane.y,size.y);
        float opening = step(pane.x,size.x-.032)*step(pane.y,size.y-.038)*step(.011,pane.x);
        float room = fract(sin(dot(floor(grid),vec2(35.33,11.79)))*3111.7);
        vec3 glass = mix(vec3(.023,.029,.036),vec3(.107,.148,.181),room);
        glass *= .42+.71*fract(grid.y);
        glass += vec3(.145,.124,.09)*step(.79,room)*step(.31+.56*room,fract(grid.y));
        diffuseColor.rgb *= .88-.58*inside-.37*cornice;
        diffuseColor.rgb += vec3(.096,.083,.063)*step(.44,pane.y)*step(.46,fract(grid.y));
        diffuseColor.rgb = mix(diffuseColor.rgb,glass,opening);
        diffuseColor.rgb *= mix(.56,1.,smoothstep(0.,8.,address.y));
        roughnessFactor = mix(roughnessFactor,.18,opening);
        metalnessFactor = opening*.39;
      `
        );
    };
    facade.customProgramCacheKey = () => `district-${index}`;
    scene.add(new THREE.Mesh(block.projected(0.34, 0.34, 0.34), facade));
  });
}

function trees(scene: THREE.Scene) {
  const random = generator(),
    trunk = new Model(),
    leaves = new Model();
  trunk.add(new THREE.CylinderGeometry(0.095, 0.207, 3.75, 9), 0x503d2d, 0, 1.875);
  for (let branch = 0; branch < 19; branch++) {
    const angle = branch * 2.4,
      distance = 0.41 + random() * 1.66;
    const top = new THREE.Vector3(
      Math.cos(angle) * distance,
      6.86 - distance * 0.93 + random() * 0.98,
      Math.sin(angle) * distance
    );
    const root = new THREE.Vector3(0, 2.08 + random() * 1.61, 0);
    const axis = top.clone().sub(root);
    trunk.add(
      new THREE.CylinderGeometry(0.023, 0.082, axis.length(), 6).applyQuaternion(
        new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis.normalize())
      ),
      0x513c2b,
      top.x * 0.5,
      (top.y + root.y) * 0.5,
      top.z * 0.5
    );
    // Non-camera-facing sprays at different angles leave holes for dappled light.
    for (let spray = 0; spray < 49; spray++) {
      const longitude = random() * Math.PI * 2,
        latitude = Math.acos(2 * random() - 1);
      const offset = new THREE.Vector3().setFromSphericalCoords(random() ** 0.34 * 1.56, latitude, longitude);
      const color = new THREE.Color().setHSL(
        0.216 + random() * 0.069,
        0.42 + random() * 0.29,
        0.17 + random() * 0.13 + offset.y * 0.055
      );
      const size = 0.56 + random() * 0.56;
      const geometry = new THREE.PlaneGeometry(size, size)
        .rotateX(-random() * Math.PI)
        .rotateY(longitude)
        .rotateZ(random() * 2);
      leaves.add(geometry, color.getHex(), top.x + offset.x, top.y + offset.y, top.z + offset.z);
    }
  }
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#ffffff';
  for (let i = 0; i < 134; i++) {
    const angle = random() * Math.PI * 2,
      radius = random() ** 0.58 * 56;
    context.beginPath();
    context.ellipse(
      64 + radius * Math.cos(angle),
      64 + radius * Math.sin(angle),
      4 + random() * 8,
      2.6 + random() * 3.7,
      angle + random(),
      0,
      Math.PI * 2
    );
    context.fill();
  }
  const locations: Placement[] = [];
  for (const side of [-1, 1]) {
    for (const z of [-24, -17, side > 0 ? 29 : 18.2, 36, 44])
      locations.push([side * (z === 18.2 ? 14.6 : 10.8), z, random() * 6, 0.79 + random() * 0.39]);
    for (const x of [8.94, 21, 29]) locations.push([side * x, -1.6, random() * 6, 0.73 + random() * 0.32]);
    for (const z of [-13, 19, 31]) locations.push([side * 28, z, random() * 6, 0.91 + random() * 0.25]);
  }
  const grates = new Model();
  grates.box(0x27282a, 0, 0.104, 0, 1.55, 0.027, 1.55);
  for (let bar = -6; bar <= 6; bar++) grates.box(0x494239, bar * 0.114, 0.126, 0, 0.062, 0.03, 1.53);
  place(
    scene,
    grates.finish(),
    new THREE.MeshLambertMaterial({ vertexColors: true }),
    locations.map(([x, z]) => [x, z]),
    false
  ).layers.set(1);
  place(scene, trunk.finish(), new THREE.MeshLambertMaterial({ vertexColors: true }), locations);
  place(
    scene,
    leaves.finish(),
    new THREE.MeshLambertMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
      map: new THREE.CanvasTexture(canvas),
      alphaTest: 0.42,
    }),
    locations
  );
}

function fixtures(scene: THREE.Scene) {
  const iron = 0x272d33,
    pole = new Model();
  pole.add(new THREE.CylinderGeometry(0.067, 0.114, 6.4, 12), iron, 0, 3.2, 0, trim);
  pole.add(new THREE.CylinderGeometry(0.162, 0.237, 0.76, 12), iron, 0, 0.38, 0, trim);
  pole.add(
    new THREE.TubeGeometry(
      new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, 5.65, 0),
        new THREE.Vector3(0.55, 6.31, 0),
        new THREE.Vector3(1.63, 6.67, 0),
        new THREE.Vector3(2.36, 6.61, 0),
      ]),
      12,
      0.055,
      7,
      false
    ),
    iron,
    0,
    0,
    0,
    trim
  );
  pole.box(iron, 2.35, 6.55, 0, 0.84, 0.173, 0.402, 0.083, trim);
  pole.box(0xffe8c1, 2.36, 6.465, 0, 0.66, 0.055, 0.31, 0, lamp);
  pole.box(iron, 2.44, 5.5, 0, 5, 0.138, 0.146, 0, trim);
  for (const x of [1.03, 4.72]) {
    pole.box(0xa87723, x, 4.87, 0, 0.47, 1.22, 0.395, 0.06, trim);
    pole.box(iron, x, 4.87, 0.201, 0.399, 1.13, 0.032, 0, trim);
    for (let i = 0; i < 3; i++) {
      pole.add(
        new THREE.CylinderGeometry(0.153, 0.164, 0.142, 12).rotateX(Math.PI / 2),
        iron,
        x,
        5.247 - i * 0.371,
        0.281,
        trim
      );
      pole.add(
        new THREE.CircleGeometry(0.118, 14),
        i ? 0x1e2421 : 0xff2708,
        x,
        5.247 - i * 0.371,
        0.356,
        i ? trim : lamp
      );
    }
  }
  place(scene, pole.finish(), detailed('steel', 0.31), [
    [-8.8, -0.7],
    [8.8, 16.74, Math.PI],
    [-8.8, 16.74, Math.PI / 2],
    [8.8, -0.7, -Math.PI / 2],
  ]);
  place(
    scene,
    new THREE.BoxGeometry(2.03, 0.51, 0.076).translate(1.02, 4.34, 0.18),
    lettering('8  AVE'),
    [
      [-8.8, -0.7],
      [-8.8, 16.74],
      [8.8, -0.7, -Math.PI / 2],
    ],
    false
  );
  const paving = new Model();
  for (const side of [-1, 1])
    for (const z of [-24, 40]) {
      paving.box(0xe1dfd9, side * 21.5, 0.045, z, 26, 0.09, 47.96);
      paving.box(0xffffff, side * 8.58, 0.056, z, 0.23, 0.112, 47.98);
      paving.box(0xffffff, side * 21.5, 0.056, z + (z < 0 ? 23.89 : -23.89), 25.98, 0.112, 0.21);
    }
  const pavement = surface('pavement');
  pavement.vertexColors = true;
  pavement.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <map_fragment>',
      `
      #include <map_fragment>
      vec2 joints = abs(fract(vMapUv*1.92)-.5);
      float edge = 1.-smoothstep(.485,.499,max(joints.x,joints.y));
      float grime = texture2D(map,vMapUv*.24).r;
      diffuseColor.rgb *= vec3(.74,.83,.97)*(.52+grime*1.61)*(.59+.41*edge);
    `
    );
  };
  const sidewalk = new THREE.Mesh(paving.projected(0.32, 0.32, 0.32), pavement);
  sidewalk.receiveShadow = true;
  sidewalk.layers.set(1);
  scene.add(sidewalk);
}

export function street(scene: THREE.Scene) {
  skyline(scene);
  trees(scene);
  fixtures(scene);
  let disposed = false;
  const props: Record<'hydrant' | 'barrier', Placement[]> = {
    hydrant: [
      [-9.27, 17.05],
      [13, -0.52],
      [-16, -0.48],
    ],
    barrier: [
      [17, 16.92],
      [19, 16.92],
      [-23, -0.77],
    ],
  };
  for (const name of ['hydrant', 'barrier'] as const)
    loadProp(name, (geometry, material) => {
      if (disposed) return false;
      geometry.computeBoundingBox();
      const bounds = geometry.boundingBox!;
      geometry.translate(-(bounds.min.x + bounds.max.x) / 2, 0.108 - bounds.min.y, 0);
      const mesh = place(scene, geometry, material, props[name], false);
      mesh.layers.set(1);
      return true;
    });
  return () => {
    disposed = true;
  };
}
