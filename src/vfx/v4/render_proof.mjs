// ./run_slot -- node src/vfx/v4/render_proof.mjs
import { chromium } from 'playwright';
import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('../../../artifacts/', import.meta.url));
await mkdir(directory, { recursive: true });
const [bundle] = (await build({
  stdin: {
    contents: "export * as THREE from 'three'; export * from './index.ts';",
    resolveDir: fileURLToPath(new URL('./', import.meta.url)),
  },
  globalName: 'Proof', format: 'iife', bundle: true, write: false,
})).outputFiles;
const browser = await chromium.launch({ headless: true, args: ['--mute-audio', '--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const result = await page.evaluate(async source => {
    (0, eval)(source);
    const { THREE, DestructionEffects, blackbody } = window.Proof;
    const width = 444, height = 335;
    const board = document.createElement('canvas');
    board.width = 1900;
    board.height = 1080;
    const print = board.getContext('2d');
    print.fillStyle = '#191a19';
    print.fillRect(0, 0, board.width, board.height);
    function text(value, x, y, size, color = '#ede8df', weight = 500) {
      print.font = weight + ' ' + size + 'px Helvetica, Arial, sans-serif';
      print.fillStyle = color;
      print.fillText(value, x, y);
    }
    text('RUMBLE', 41, 66, 39, '#ffbe52', 900);
    text('Destruction studies', 248, 66, 39, '#f3f1e9', 700);
    text('04    /    VISUAL EFFECTS', 1642, 60, 17, '#c1bdb4', 700);
    text('Thermal emission', 42, 121, 20);
    for (let i = 0; i < 1576; i++) {
      const color = blackbody(3200 - i * 2300 / 1575);
      if (color.b > color.g || color.g > color.r) throw Error('Cool emission');
      print.fillStyle = '#' + color.getHexString();
      print.fillRect(282 + i, 101, 1, 23);
    }
    text('3200 K', 282, 150, 17); text('1800 K', 1213, 150, 17); text('900 K', 1808, 150, 17);
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setSize(width * 2, height * 2);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xcfc7b5);
    scene.fog = new THREE.FogExp2(0xeadfc8, .033);
    const camera = new THREE.PerspectiveCamera(37, width / height, .05, 160);
    const sun = new THREE.DirectionalLight(0xffe7c1, 2.32);
    sun.position.set(-6, 10, 4);
    scene.add(sun, new THREE.HemisphereLight(0xfff9f0, 0x876950, 1.52));
    const cube = new THREE.BoxGeometry();
    const materials = new Map();
    function box(x, y, z, w, h, d, tint) {
      if (!materials.has(tint)) materials.set(tint, new THREE.MeshLambertMaterial({ color: tint }));
      const mesh = new THREE.Mesh(cube, materials.get(tint));
      mesh.scale.set(w,h,d);
      mesh.position.set(x,y,z);
      scene.add(mesh);
    }
    box(0,-.15,-5,80,.3,95,0x504c47);
    for (const offset of [-3.1, 3.1]) {
      for (const rail of [-.73,.73]) {
        box(offset + rail, .005,-4,.23,.034,52,0x2c2823);
        box(offset + rail, .03,-4,.075,.02,52,0x948778);
      }
    }
    for (let i=0; i<18; i++) box(0,.013,10-i*3,.056,.026,1.64,0xb58946);
    for (let i=0; i<9; i++) {
      const x = (i - 4) * 5.2;
      const z = -12 - i % 3;
      const h = 8.9 + (i * 7) % 5;
      const tint = [0x8a5b43,0xb3956f,0x847d65,0xc18961][i%4];
      box(x,h/2,z,5.14,h,4,tint);
      for (let y=.64; y<h-.28; y+=2.6) {
        box(x,y-.21,z+2,5.19,.15,.53,0xc3ae90);
        for (let j=-1; j<=1; j++) {
          box(x+j*1.47,y+.78,z+2,1.13,1.79,.19,0xccb794);
          box(x+j*1.47,y+.78,z+2.1,.92,1.58,.07,0x342f2a);
          box(x+j*1.47,y+.98,z+2.16,1,.063,.04,0x9c836c);
        }
      }
    }
    const effects = new DestructionEffects(scene);
    const labels = [
      ['Core flash','65 ms'],['Expansion','180 ms'],['Ember front','350 ms'],['Rising soot','1.18 s'],
      ['Directional breach','150 ms'],['Facade dust','1.40 s'],['Carved passage','1.40 s'],['Cable and wet rail','110 ms'],
    ];
    let before;
    let changedPixels = 0;
    for (let i = 0; i < labels.length; i++) {
      effects.reset();
      camera.position.set(0,2.1,i === 7 ? 5 : i === 5 || i === 6 ? 15 : 11);
      camera.lookAt(0,i===7 ? 1.15 : 2.06,0);
      camera.updateMatrixWorld();
      if (i < 4) effects.emit('crater',[0,.34,0]);
      if (i === 4) effects.emit('breach',[-1.98,1.3,0],[1,.16,.33]);
      if (i === 5 || i === 6) effects.emit('collapse',[0,.05,0]);
      if (i === 7) {
        effects.setGrapple([-1.68,.54,1.36],[1.03,1.68,.1]);
        effects.emit('grappleSparks',[1.03,1.68,.1],[-1,-.33,0]);
        effects.emit('railSparks',[-1.32,.04,0],[1,.15,0]);
        effects.emit('splinters',[1.03,1.68,.1],[-1,-.4,0],.41);
      }
      effects.update([.065,.18,.35,1.18,.15,1.4,1.4,.11][i],camera);
      if (i === 6) {
        effects.carve({ start:[0,2,10], end:[0,2,-10], radius:1.82, intensity:1 });
        effects.update(0,camera);
      }
      renderer.render(scene,camera);
      const x = 42 + i%4 * 457, y = 182 + Math.floor(i/4)*421;
      print.drawImage(renderer.domElement,x,y,width,height);
      if (i === 5) before = print.getImageData(x,y,width,height).data;
      if (i === 6) {
        const after = print.getImageData(x,y,width,height).data;
        for (let j=0; j<after.length; j+=4) if (Math.abs(after[j]-before[j])>4) changedPixels++;
        if (changedPixels < 600) throw Error('Carve has no visible effect');
      }
      text(labels[i][0],x,y+36+height,22,'#ede8df',600);
      print.textAlign='right';
      text(labels[i][1],x+width,y+36+height,18,'#c7b598');
      print.textAlign='left';
    }
    text('Procedural particles   /   fixed camera for frames 01–04 and 06–07',42,1045,17,'#bcb5ab');
    text('WebGL 2     •     1,536 particle capacity',1556,1045,17,'#bcb5ab');
    const baseline = { ...renderer.info.memory };
    for (let i=0; i<48; i++) {
      for (let j=0; j<12; j++) effects.emit('crater',[0,0,0]);
      effects.setGrapple([0,0,0],[1,1,1]);
      effects.update(.14,camera);
      if (effects.activeCount !== 1536) throw Error('Pool overflow');
      if (i % 12 === 0) renderer.render(scene,camera);
      effects.reset();
      effects.update(.05,camera);
      if (effects.activeCount) throw Error('Stale particles');
      renderer.render(scene,camera);
    }
    if (JSON.stringify(renderer.info.memory)!==JSON.stringify(baseline)) throw Error('GPU resources grew');
    effects.dispose();
    effects.dispose();
    renderer.render(scene,camera);
    const final = { ...renderer.info.memory };
    if (baseline.geometries - final.geometries !== 2 || baseline.textures - final.textures !== 2) {
      throw Error('GPU resources survived disposal');
    }
    for (const material of materials.values()) material.dispose();
    cube.dispose();
    renderer.dispose();
    return { png: board.toDataURL().split(',')[1], changedPixels, baseline, final };
  }, bundle.text);
  if (errors.length) throw Error(errors.join('\n'));
  const { png, ...measurements } = result;
  await writeFile(directory + 'v4_track3_vfx_proof.png', Buffer.from(png, 'base64'));
  console.log(measurements);
} finally {
  await browser.close();
}
