import * as THREE from 'three';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';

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

export function generator() {
  let state = 5171;
  return () => (state = Math.imul(state, 16807) >>> 0) / 4294967296;
}

export function fractures() {
  const context = canvas(256),
    random = generator();
  for (let index = 0; index < 5; index++) {
    let y = 24 + index * 49;
    context.beginPath();
    context.moveTo(0, y);
    for (let x = 0; x < 272; x += 13) {
      y += (random() - 0.5) * 35;
      context.lineTo(x, y);
      if (random() < 0.35) {
        context.lineTo(x - 12, y - random() * 31);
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
  return new THREE.MeshBasicMaterial({
    map: texture(context),
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
}

type Finish = 'brick' | 'concrete' | 'plaster' | 'steel' | 'rubble' | 'pavement' | 'asphalt';

// WebGL2 immutable texture storage needs the final dimensions on first upload.
// Share each photograph between the street, tools and all instance pools.
const photographs = new Map<string, THREE.CanvasTexture>();
export function photograph(name: Finish, channel: 'diff' | 'rough' | 'nor') {
  const url = `./assets/textures/${name}/${channel}.jpg`;
  const existing = photographs.get(url);
  if (existing) return existing;
  const fallback = canvas(512);
  fallback.fillStyle = channel === 'nor' ? '#8080ff' : channel === 'rough' ? '#bdbdbd' : '#bab4ae';
  fallback.fillRect(0, 0, 512, 512);
  const map = texture(fallback, channel === 'diff');
  photographs.set(url, map);
  map.addEventListener('dispose', () => {
    if (photographs.get(url) === map) photographs.delete(url);
  });
  new THREE.ImageLoader().load(url, (image) => {
    map.image = image;
    map.needsUpdate = true;
  });
  return map;
}

export function surface(name: Finish, roughness = 1, metalness = 0) {
  return new THREE.MeshStandardMaterial({
    map: photograph(name, 'diff'),
    roughnessMap: photograph(name, 'rough'),
    normalMap: photograph(name, 'nor'),
    normalScale: new THREE.Vector2(0.72, 0.72),
    roughness,
    metalness,
  });
}

// The extra attribute lets inset glazing, bare trim and lamps share the draw
// and transform of their parent. Keep glass normals separate from masonry.
export function detailed(name: Finish, metalness = 0.05, relief = 0.55) {
  const material = surface(name, 1, metalness);
  material.vertexColors = true;
  material.normalScale.setScalar(relief);
  material.onBeforeCompile = (shader) => {
    shader.vertexShader =
      'attribute float finish; varying float treatment; varying vec3 panel;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\n treatment=finish; panel=position;'
      );
    shader.fragmentShader =
      'varying float treatment; varying vec3 panel;\n' +
      shader.fragmentShader
        .replace(
          '#include <map_fragment>',
          `
        vec3 stain = texture2D(map,vMapUv).rgb;
        float glass = max(1.-step(.25,abs(treatment-1.)),step(3.5,treatment));
        float trim = step(1.5,treatment);
        diffuseColor.rgb *= mix(stain,vec3(.61)+stain*.85,trim);
        diffuseColor.rgb = mix(diffuseColor.rgb,vec3(1.),glass);
      `
        )
        .replace(
          '#include <metalnessmap_fragment>',
          `
        #include <metalnessmap_fragment>
        roughnessFactor = mix(roughnessFactor,.33,trim);
        roughnessFactor = mix(roughnessFactor,.115,glass);
        metalnessFactor = mix(metalnessFactor,.47,glass);
        if(treatment>2.5 && treatment<3.5) totalEmissiveRadiance = diffuseColor.rgb*2.25;
      `
        )
        .replace(
          '#include <normal_fragment_maps>',
          `
        vec3 original = normal;
        #include <normal_fragment_maps>
        normal = mix(normal,original,max(glass,trim*.86));
      `
        )
        .replace(
          '#include <opaque_fragment>',
          `
        if(glass>.5) {
          vec3 reflected = inverseTransformDirection(reflect(-normalize(vViewPosition),normal),viewMatrix);
          vec3 point = cameraPosition-inverseTransformDirection(normalize(vViewPosition),viewMatrix)*length(vViewPosition);
          // Reflected urban horizon below the open sky. The window recess
          // darkens under the lintel, with blinds at varying heights per room.
          vec2 street = vec2(reflected.x+reflected.z,reflected.y)*vec2(12.,8.)+vec2(point.x+point.z,point.y)*.18;
          float roof = .16+.31*fract(sin(floor(street.x*.24)*57.9)*271.72);
          float skyline = smoothstep(roof-.014,roof+.014,reflected.y);
          vec2 window = abs(fract(street)-.5);
          float shade = step(window.x,.32)*step(window.y,.35);
          vec3 city = mix(vec3(.085,.071,.059),vec3(.018,.027,.041),shade);
          outgoingLight = outgoingLight*.63+mix(city,vec3(.135,.17,.22),skyline)*.43;
          float room = fract(sin(dot(floor(point/vec3(2.5,3.8,2.5)),vec3(13.61,8.37,21.27)))*201.27);
          float blind = step(.31-room*.52,panel.y)*step(.66,room)*step(3.5,treatment);
          outgoingLight += vec3(.069,.062,.048)*blind*(.8+.2*sin(panel.y*380.));
          outgoingLight *= 1.-.34*smoothstep(.22,.34,panel.y);
        }
        #include <opaque_fragment>
      `
        );
  };
  return material;
}

export function lettering(label: string) {
  const context = canvas(1024, 256);
  const radio = label.includes('RELAY');
  context.fillStyle = radio ? '#d8d2bf' : label === 'EXCHANGE' ? '#381b16' : '#102e2b';
  context.fillRect(0, 0, 1024, 256);
  context.fillStyle = radio ? '#484645' : '#b99a5f';
  for (const y of [12, 25, 226, 239]) context.fillRect(0, y, 1024, 4);
  context.fillStyle = radio ? '#29262a' : '#ffe3a3';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.font = radio ? '900 154px Arial' : 'bold 123px Georgia';
  context.fillText(label, 512, 136, 940);
  const map = texture(context);
  return new THREE.MeshStandardMaterial({ map, emissiveMap: map, emissive: 0xffedc9, emissiveIntensity: 0.18 });
}

export function asphalt(reflection: THREE.Texture) {
  const material = surface('asphalt', 0.96, 0.11);
  material.normalScale.setScalar(0.42);
  material.onBeforeCompile = (shader) => {
    shader.uniforms.streetReflection = { value: reflection };
    shader.vertexShader =
      'varying vec4 projectedRoad; varying vec2 road;\n' +
      shader.vertexShader.replace(
        '#include <uv_vertex>',
        `
        #include <uv_vertex>
        vec4 point = instanceMatrix * vec4(position,1.);
        projectedRoad = projectionMatrix * viewMatrix * point;
        road = point.xz;
        vMapUv = vNormalMapUv = vRoughnessMapUv = road*.208;
      `
      );
    shader.fragmentShader =
      `
      uniform sampler2D streetReflection;
      varying vec4 projectedRoad;
      varying vec2 road;
      float stripe(float x, float width) {
        float aa = max(fwidth(x)*.6,.002);
        return 1.-smoothstep(width-aa,width+aa,abs(x));
      }
    ` +
      shader.fragmentShader
        .replace(
          '#include <roughnessmap_fragment>',
          `
      #include <roughnessmap_fragment>
      vec2 crossing = abs(road-vec2(0.,8.));
      float lane = min(crossing.x,crossing.y), run = max(crossing.x,crossing.y);
      float paint = stripe(mod(lane+.405,.81)-.405,.228)*stripe(run-7.,1.05)*step(lane,7.4);
      paint += stripe(run-8.6,.094)*step(lane,8.);
      paint += (stripe(lane-7.6,.058)+stripe(lane-3.85,.055)*stripe(mod(run,5.)-2.,1.))*step(8.6,run);
      float yellow = stripe(lane-.102,.047)*step(8.6,run);
      float broken = smoothstep(.012,.13,diffuseColor.r)*.79+.14;
      diffuseColor.rgb = mix(diffuseColor.rgb*.69, vec3(.77,.73,.64),clamp(paint*broken,0.,.94));
      diffuseColor.rgb = mix(diffuseColor.rgb,vec3(.79,.45,.056),yellow*broken);
      float basin = texture2D(roughnessMap,road*.057).g;
      float wet = 1.-smoothstep(.707,.782,.69*basin+.31*roughnessFactor);
      roughnessFactor = mix(.76,.115,wet);
    `
        )
        .replace(
          '#include <opaque_fragment>',
          `
      vec2 screen = projectedRoad.xy/projectedRoad.w*vec2(.5,-.5)+.5;
      vec2 ripple = texture2D(normalMap,vNormalMapUv*.58).rg-.5;
      screen += ripple*vec2(.026,.079);
      vec3 mirror = texture2D(streetReflection,screen).rgb;
      float grazing = 1.-abs(dot(normal,normalize(vViewPosition)));
      outgoingLight = mix(outgoingLight,mirror,wet*(.14+.68*grazing*grazing));
      #include <opaque_fragment>
    `
        );
  };
  return material;
}

export function daylight(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
  let disposed = false;
  let lighting: THREE.WebGLRenderTarget | undefined;
  scene.background = new THREE.Color(0x94bce1);
  scene.fog = new THREE.FogExp2(0x92a9c1, 0.0063);
  const fill = new THREE.HemisphereLight(0xc4deff, 0xd7aa89, 1.36);
  const sky = new THREE.TextureLoader().load('./assets/hdri/sky_2k.jpg', (map) => {
    if (disposed) return map.dispose();
    map.colorSpace = THREE.SRGBColorSpace;
    map.mapping = THREE.EquirectangularReflectionMapping;
    scene.background = map;
    scene.backgroundIntensity = 1.12;
  });
  new RGBELoader().setDataType(THREE.FloatType).load('./assets/hdri/sky_1k.hdr', (map) => {
    if (disposed) return map.dispose();
    // The directional light supplies the solar disc. Exclude it from the
    // diffuse convolution to prevent double lighting and hot specular pixels.
    const data = map.image.data as Float32Array;
    for (let i = 0; i < data.length; i++) data[i] = Math.min(12, data[i]);
    const convolution = new THREE.PMREMGenerator(renderer);
    lighting = convolution.fromEquirectangular(map);
    scene.environment = lighting.texture;
    scene.environmentIntensity = 0.49;
    fill.intensity = 0.38;
    convolution.dispose();
    map.dispose();
  });
  const sun = new THREE.DirectionalLight(0xffdfb3, 3.45);
  // Brightest HDR pixel (609,119) in the 1024 x 512 equirectangular panorama.
  sun.position.set(55, 82.5, 38);
  sun.target.position.set(0, 8, 0);
  sun.castShadow = true;
  Object.assign(sun.shadow.camera, { left: -46, right: 46, top: 42, bottom: -42, near: 4, far: 185 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.normalBias = 0.025;
  sun.shadow.bias = -0.00009;
  scene.add(sun, sun.target, fill);
  return () => {
    disposed = true;
    sun.shadow.dispose();
    sky.dispose();
    lighting?.dispose();
  };
}
