import * as THREE from 'three';
import type { RenderSnapshot, ToolId } from '../shared/contracts';
import { surface } from './surfaces';
import { Model } from './model';

const accents: Record<ToolId, number> = {
  rocket: 0xe1b33f,
  cutter: 0x26e1ef,
  winch: 0xffc128,
  vortex: 0xa184ff,
  sling: 0x66fcb2,
  strike: 0xff4646,
  portal: 0x00daca,
};

function stencil() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const context = canvas.getContext('2d')!;
  context.font = 'bold 105px monospace';
  context.fillStyle = '#d3cfac';
  context.fillText('M7-II', 12, 104);
  context.fillRect(363, 22, 18, 83);
  context.fillRect(392, 22, 8, 83);
  context.fillRect(411, 22, 35, 83);
  const geometry = new THREE.PlaneGeometry(0.159, 0.047).rotateY(-Math.PI / 2).rotateZ(-Math.PI / 4);
  geometry.translate(-0.081, 0.081, -0.213);
  return new THREE.Mesh(
    geometry,
    new THREE.MeshStandardMaterial({
      map: new THREE.CanvasTexture(canvas),
      transparent: true,
      opacity: 0.67,
      depthWrite: false,
    })
  );
}

function instrument(tool: ToolId, finish: THREE.MeshStandardMaterial) {
  const shell = new Model(),
    light = new Model();
  const ink = 0x242425,
    trim = 0x72746e,
    ceramic = 0x525944,
    accent = accents[tool];
  const ring = (radius: number, width: number, position: number, color = trim) =>
    shell.add(new THREE.CylinderGeometry(radius, radius, width, 24).rotateX(Math.PI / 2), color, 0, 0, position);
  if (tool === 'rocket') {
    const olive = 0x52583a;
    ring(0.114, 0.761, -0.114, olive);
    ring(0.119, 0.034, -0.407, accent);
    ring(0.129, 0.056, -0.474, ink);
    ring(0.131, 0.009, -0.449);
    ring(0.124, 0.034, -0.31, ink);
    ring(0.124, 0.044, -0.092, ink);
    ring(0.121, 0.008, -0.065);
    shell.box(ink, 0, 0.115, -0.415, 0.058, 0.041, 0.058, 0.007);
    shell.add(new THREE.TorusGeometry(0.042, 0.008, 9, 36), ink, 0, 0.172, -0.416);
    shell.add(new THREE.TorusGeometry(0.034, 0.002, 6, 36), trim, 0, 0.172, -0.407);
    shell.box(ink, 0, 0.12, -0.042, 0.092, 0.039, 0.197, 0.009);
    shell.box(ink, 0, -0.158, -0.156, 0.066, 0.137, 0.091, 0.016);
    for (const side of [-1, 1]) {
      shell.box(ink, side * 0.033, 0.147, -0.118, 0.017, 0.042, 0.023, 0.003);
      for (let i = 0; i < 5; i++) shell.box(trim, side * 0.031, -0.176 + i * 0.014, -0.156, 0.006, 0.006, 0.078);
    }
    for (let i = 0; i < 10; i++) {
      const angle = (i * Math.PI) / 5;
      for (const z of [-0.311, -0.092])
        shell.add(new THREE.SphereGeometry(0.006, 8, 5), trim, 0.124 * Math.cos(angle), 0.124 * Math.sin(angle), z);
    }
    light.box(0x968f72, -0.043, 0.111, -0.164, 0.009, 0.004, 0.074);
  } else {
    shell.box(ink, 0, -0.068, 0.04, 0.154, 0.196, 0.47, 0.028);
    shell.box(ceramic, 0, 0, 0.019, 0.195, 0.156, 0.33, 0.031);
    shell.box(trim, 0, 0.077, 0.041, 0.121, 0.025, 0.24, 0.008);
    shell.box(ink, 0, 0.093, 0.055, 0.105, 0.014, 0.199, 0.006);
    for (let index = 0; index < 6; index++) light.box(accent, 0, 0.101, 0.112 - index * 0.025, 0.079, 0.004, 0.014);
    for (const side of [-1, 1]) {
      shell.box(trim, side * 0.095, 0.013, 0.02, 0.022, 0.092, 0.262, 0.009);
      for (let slot = 0; slot < 5; slot++)
        shell.box(ink, side * 0.106, 0.02, 0.089 - slot * 0.036, 0.007, 0.055, 0.016);
    }
    ring(0.102, 0.23, -0.232, ink);
    for (let index = 0; index < 4; index++) ring(0.112, 0.013, -0.149 - index * 0.043);
    if (tool === 'strike') {
      ring(0.131, 0.176, -0.409, ceramic);
      ring(0.141, 0.042, -0.484, ink);
      ring(0.14, 0.023, -0.335, ceramic);
      for (let index = 0; index < 8; index++) {
        const angle = (index * Math.PI) / 4;
        shell.box(ink, 0.127 * Math.cos(angle), 0.127 * Math.sin(angle), -0.413, 0.021, 0.021, 0.063, 0.004);
      }
      shell.box(ink, 0, 0.155, -0.404, 0.146, 0.109, 0.071, 0.022);
      light.box(accent, 0, 0.156, -0.368, 0.103, 0.049, 0.004);
    } else if (tool === 'winch') {
      for (let index = 0; index < 9; index++) {
        shell.add(new THREE.TorusGeometry(0.11, 0.011, 6, 24), index % 2 ? accent : ink, 0, 0, -0.31 - index * 0.02);
      }
      ring(0.138, 0.041, -0.49);
    } else {
      const count = tool === 'cutter' ? 2 : tool === 'vortex' ? 5 : 3;
      for (let index = 0; index < count; index++) {
        const angle = (index * 2 * Math.PI) / count;
        const x = Math.cos(angle) * 0.121,
          y = Math.sin(angle) * 0.121;
        shell.box(ink, x, y, -0.408, 0.055, 0.062, 0.247, 0.014);
        light.box(accent, x, y, -0.486, 0.058, 0.064, 0.052, 0.009);
      }
      light.add(new THREE.IcosahedronGeometry(0.085, 2), accent, 0, 0, -0.45);
    }
  }
  const group = new THREE.Group();
  group.add(
    new THREE.Mesh(shell.finish(), finish),
    new THREE.Mesh(light.finish(), new THREE.MeshBasicMaterial({ vertexColors: true }))
  );
  if (tool === 'rocket') group.add(stencil());
  return group;
}

export class Viewmodel {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(64, 1, 0.02, 3);
  private readonly tools = new Map<ToolId, THREE.Group>();
  private current?: THREE.Group;
  private recoilAt = -100;

  constructor() {
    const light = new THREE.DirectionalLight(0xfff1d2, 2.73);
    light.position.set(-3, 5, -1);
    this.scene.add(light, new THREE.HemisphereLight(0xdaf0ff, 0xc79064, 1.2));
    const finish = surface('steel', 0.94, 0.42);
    finish.vertexColors = true;
    finish.normalScale.setScalar(0.19);
    finish.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <map_fragment>',
          `
        float wear = texture2D(map,vMapUv*vec2(7.,5.)).r;
        diffuseColor.rgb *= .58+min(1.,wear*5.);
      `
        )
        .replace(
          '#include <color_fragment>',
          `
        #include <color_fragment>
        diffuseColor.rgb += smoothstep(.14,.44,wear)*.21;
      `
        );
    };
    for (const key of Object.keys(accents) as ToolId[]) {
      const model = instrument(key, finish);
      model.visible = false;
      this.scene.add(model);
      this.tools.set(key, model);
    }
  }

  reset() {
    this.recoilAt = -100;
  }

  draw(renderer: THREE.WebGLRenderer, snapshot: RenderSnapshot) {
    if (this.current) this.current.visible = false;
    const model = (this.current = this.tools.get(snapshot.activeTool)!);
    model.visible = true;
    const time = snapshot.simTimeSec + snapshot.alpha / 60;
    for (let index = 0; index < snapshot.audioEvents.length; index++) {
      const kind = snapshot.audioEvents[index].kind;
      if (
        kind === 'rocket_launch' ||
        kind === 'vortex_fling' ||
        kind === 'winch_attach' ||
        kind === 'orbital_strike' ||
        (kind === 'metal_groan' && snapshot.activeTool === 'sling')
      )
        this.recoilAt = snapshot.simTimeSec;
    }
    if (snapshot.activeTool === 'cutter' && snapshot.smokeCarves.length) this.recoilAt = snapshot.simTimeSec;
    const recoil = (snapshot.activeTool === 'cutter' ? 0.22 : 1) * Math.exp(-13 * Math.max(0, time - this.recoilAt));
    const shift = Math.min(1, this.camera.aspect / 1.45);
    model.position.set(0.413 * shift, -0.368 + 0.004 * Math.sin(time * 2.7), -0.49 + 0.059 * recoil);
    model.rotation.set(0.089 + 0.151 * recoil, 0.179, -0.11 - 0.04 * recoil);
    renderer.clearDepth();
    renderer.render(this.scene, this.camera);
  }
}
