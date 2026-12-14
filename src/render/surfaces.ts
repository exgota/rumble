import * as THREE from 'three';

function canvas(width: number, height = width) {
  const element = document.createElement('canvas');
  element.width = width;
  element.height = height;
  return element.getContext('2d')!;
}

function texture(context: CanvasRenderingContext2D, color = true) {
  const map = new THREE.CanvasTexture(context.canvas);
  if (color) map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 4;
  return map;
}

function generator() {
  let state = 5171;
  return () => (state = Math.imul(state, 16807) >>> 0) / 4294967296;
}

function grain(context: CanvasRenderingContext2D, strength: number) {
  const { width, height } = context.canvas;
  const pixels = context.getImageData(0, 0, width, height);
  const random = generator();
  for (let index = 0; index < pixels.data.length; index += 4) {
    const delta = (random() - .5) * strength;
    pixels.data[index] += delta;
    pixels.data[index + 1] += delta;
    pixels.data[index + 2] += delta;
  }
  context.putImageData(pixels, 0, 0);
}

export function masonry(brick: boolean, reinforced = false) {
  const context = canvas(512), random = generator();
  context.fillStyle = brick ? '#bc997f' : '#867e76';
  context.fillRect(0, 0, 512, 512);
  const height = brick ? 16 : 256, width = brick ? 48 : 256;
  for (let y = 0; y < 512; y += height) {
    for (let x = -(y / height % 2) * width/2; x < 512; x += width) {
      context.fillStyle = brick ? ['#ac5037', '#a8412a', '#983e2e', '#bf6245'][Math.floor(random()*4)]
        : reinforced ? '#b4b1a8' : '#dbd6c9';
      context.fillRect(x + 1, y + 1, width - 2, height - 2);
      if (!brick) {
        for (const dx of [22, 234]) for (const dy of [22, 234]) {
          context.fillStyle = '#928d83';
          context.beginPath();
          context.arc(x+dx, y+dy, 3.5, 0, 7);
          context.fill();
        }
      }
    }
  }
  if (reinforced) {
    for (const edge of [0, 488]) {
      context.fillStyle = '#685349';
      context.fillRect(edge, 0, 24, 512);
      for (let y = 0; y < 512; y += 16) {
        context.fillStyle = '#b4663f';
        context.fillRect(edge + 3, y, 18, 6);
      }
    }
  }
  grain(context, brick ? 37 : 26);
  const map = texture(context);
  return new THREE.MeshStandardMaterial({ map, roughness: .82, bumpMap: map, bumpScale: .12 });
}

export function fractures() {
  const context = canvas(256), random = generator();
  for (let index = 0; index < 5; index++) {
    let y = 24 + index * 49;
    context.beginPath();
    context.moveTo(0, y);
    for (let x = 0; x < 272; x += 13) {
      y += (random() - .5) * 35;
      context.lineTo(x, y);
      if (random() < .35) {
        context.lineTo(x - 12, y - random()*31);
        context.moveTo(x, y);
      }
    }
    context.strokeStyle = '#ff5215';
    context.lineWidth = 7;
    context.shadowBlur = 12;
    context.shadowColor = '#ff4b00';
    context.stroke();
    context.lineWidth = 2;
    context.strokeStyle = '#fffed2';
    context.stroke();
  }
  return new THREE.MeshBasicMaterial({ map: texture(context), blending: THREE.AdditiveBlending,
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
}

export function glazing(background = false) {
  const context = canvas(512), random = generator();
  context.fillStyle = '#202e36';
  context.fillRect(0, 0, 512, 512);
  const step = background ? 64 : 128;
  for (let x = 0; x < 512; x += step) for (let y = 0; y < 512; y += step*2) {
    const glass = context.createLinearGradient(0, y, 0, y + step*2);
    glass.addColorStop(0, random() > .72 ? '#9fcadd' : '#71a9c3');
    glass.addColorStop(1, random() > .85 ? '#ffcd85' : '#284962');
    context.fillStyle = glass;
    context.fillRect(x+3, y+4, step-6, step*2-10);
    context.fillStyle = '#d5e7eb';
    context.fillRect(x, y+1, step, 2);
    context.fillRect(x+2, y, 1, step*2);
    context.fillStyle = '#152633';
    context.fillRect(x+2, y+step*1.63, step-4, 4);
  }
  const map = texture(context);
  if (background) map.repeat.set(2, 5);
  return new THREE.MeshStandardMaterial({ map, metalness: .57, roughness: .135, envMapIntensity: 1.3 });
}

export function lettering(label: string) {
  const context = canvas(1024, 256);
  const radio = label.includes('RELAY') || label === 'FM';
  context.fillStyle = radio ? '#b82516' : '#0d2535';
  context.fillRect(0, 0, 1024, 256);
  context.fillStyle = radio ? '#ffad48' : '#efac40';
  context.fillRect(0, 9, 1024, 8);
  context.fillRect(0, 239, 1024, 8);
  context.fillStyle = '#fff5cc';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.font = '900 186px Arial, sans-serif';
  context.fillText(label, 512, 138, 945);
  const map = texture(context);
  return new THREE.MeshStandardMaterial({ map, emissiveMap: map, emissive: 0xffffff, emissiveIntensity: .46 });
}

export function asphalt(reflection: THREE.Texture) {
  // One 48 metre intersection. Keep the markings and roughness aligned at any ground extent.
  const context = canvas(1024), mask = canvas(512), random = generator();
  context.fillStyle = '#303943';
  context.fillRect(0, 0, 1024, 1024);
  context.translate(512, 512);
  for (let side = 0; side < 4; side++) {
    context.rotate(Math.PI / 2);
    context.fillStyle = '#cba045';
    for (const stripe of [-5, 2]) context.fillRect(stripe, 188, 3, 324);
    context.fillStyle = '#dddcd1';
    context.fillRect(-140, 188, 280, 5);
    for (let x = -134; x < 140; x += 23) context.fillRect(x, 132, 13, 47);
    for (const x of [-144, 141]) context.fillRect(x, 182, 3, 330);
    for (let y = 214; y < 512; y += 72) for (const x of [-73, 70]) context.fillRect(x, y, 3, 31);
    context.fillStyle = '#716e65';
    context.fillRect(155, 188, 357, 324);
    context.fillStyle = '#a8a394';
    context.fillRect(155, 188, 7, 324);
  }
  grain(context, 33);
  mask.fillStyle = '#898989';
  mask.fillRect(0, 0, 512, 512);
  for (let index = 0; index < 220; index++) {
    const x = random()*512, y = random()*512, radius = 5 + random()*49;
    const puddle = mask.createRadialGradient(x, y, 0, x, y, radius);
    puddle.addColorStop(0, '#171717');
    puddle.addColorStop(.56, '#303030');
    puddle.addColorStop(1, '#38383800');
    mask.fillStyle = puddle;
    mask.fillRect(x-radius, y-radius, radius*2, radius*2);
  }
  grain(mask, 18);
  const map = texture(context), roughnessMap = texture(mask, false);
  const material = new THREE.MeshStandardMaterial({ map, roughnessMap, metalness: .19,
    bumpMap: map, bumpScale: .025, envMapIntensity: 1.5 });
  material.onBeforeCompile = shader => {
    shader.uniforms.streetReflection = { value: reflection };
    shader.vertexShader = 'varying vec4 projectedRoad;\n' + shader.vertexShader.replace('#include <uv_vertex>', `
      #include <uv_vertex>
      projectedRoad = projectionMatrix * viewMatrix * instanceMatrix * vec4(position, 1.);
      vec2 road = (instanceMatrix * vec4(position, 1.)).xz / 48. + .5;
      vMapUv = road;
      vRoughnessMapUv = road;
      vBumpMapUv = road;
    `);
    shader.fragmentShader = `
      uniform sampler2D streetReflection;
      varying vec4 projectedRoad;
    ` + shader.fragmentShader.replace('#include <opaque_fragment>', `
      vec2 screen = projectedRoad.xy / projectedRoad.w * vec2(.5,-.5) + .5;
      float ripple = texture2D(map,vMapUv*3.).r - .04;
      float wet = 1.-smoothstep(.12,.54,roughnessFactor);
      screen.y += ripple * (.045+.07*roughnessFactor);
      vec3 mirror = texture2D(streetReflection,screen).rgb;
      float grazing = 1.-abs(dot(normal,normalize(vViewPosition)));
      outgoingLight = mix(outgoingLight,mirror,wet*(.12+.47*grazing*grazing));
      #include <opaque_fragment>
    `);
  };
  return material;
}

export function daylight(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
  const context = canvas(1024, 512), random = generator();
  const sky = context.createLinearGradient(0, 0, 0, 512);
  sky.addColorStop(0, '#247cbb');
  sky.addColorStop(.36, '#78bae7');
  sky.addColorStop(.51, '#fff0cb');
  sky.addColorStop(.53, '#92867d');
  sky.addColorStop(1, '#36373a');
  context.fillStyle = sky;
  context.fillRect(0, 0, 1024, 512);
  for (let x = 0; x < 1024; x += 21) {
    const top = 184 + random()*65;
    context.fillStyle = random() > .5 ? '#516c80' : '#9c9b97';
    context.fillRect(x, top, 18, 286 - top);
    context.fillStyle = '#c6e1e6';
    for (let y = top+3; y < 254; y += 6) context.fillRect(x+2, y, 14, 1.8);
  }
  const environment = texture(context);
  environment.mapping = THREE.EquirectangularReflectionMapping;
  // Release the environment convolution scratch buffers as soon as the sky is baked.
  const convolution = new THREE.PMREMGenerator(renderer);
  const lighting = convolution.fromEquirectangular(environment);
  convolution.dispose();
  environment.dispose();
  scene.environment = lighting.texture;
  scene.environmentIntensity = .49;
  scene.fog = new THREE.FogExp2(0xe8e8e1, .007);
  const sun = new THREE.DirectionalLight(0xffe0b2, 3.14);
  sun.position.set(-42, 57, 32);
  sun.target.position.set(0, 8, 0);
  sun.castShadow = true;
  Object.assign(sun.shadow.camera, { left: -45, right: 45, top: 42, bottom: -42, near: 5, far: 150 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.mapSize.set(1536, 1536);
  sun.shadow.normalBias = .035;
  sun.shadow.bias = -.00016;
  scene.add(sun, sun.target, new THREE.HemisphereLight(0xd6edff, 0xbca088, .82));

  const dome = new THREE.Mesh(new THREE.SphereGeometry(260, 32, 16), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false,
    vertexShader: `varying vec3 direction;
      void main() {
        direction = position;
        gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.);
      }`,
    fragmentShader: `varying vec3 direction;
      void main() {
        vec3 ray = normalize(direction);
        float light = max(0., dot(ray, normalize(vec3(-42.,49.,32.))));
        vec3 color = mix(vec3(1.,.87,.66), vec3(.11,.43,.85), smoothstep(-.05,.52,ray.y));
        color += vec3(1.,.81,.44) * (pow(light,20.)*.43 + smoothstep(.9996,.9997,light));
        gl_FragColor = vec4(color,1.);
      }`,
  }));
  dome.frustumCulled = false;
  scene.add(dome);
  const skyline = new THREE.InstancedMesh(new THREE.BoxGeometry(), glazing(true), 96);
  const transform = new THREE.Matrix4();
  for (let index = 0; index < skyline.count; index++) {
    const angle = index * Math.PI / 48, distance = 82 + random()*45;
    const height = 10 + random()**2*48;
    transform.makeScale(8 + random()*9, height, 8 + random()*10);
    transform.setPosition(Math.cos(angle)*distance, height/2, Math.sin(angle)*distance);
    skyline.setMatrixAt(index, transform);
    skyline.setColorAt(index, new THREE.Color().setHSL(.54+random()*.08, .16, .47 + random()*.47));
  }
  scene.add(skyline);
  return () => { sun.shadow.dispose(); lighting.dispose(); };
}
