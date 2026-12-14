import * as THREE from 'three';
import type { BodyDescriptor, RenderSnapshot } from '../shared/contracts';
import { CityBodies, releaseMesh } from './bodies';
import { Effects } from './effects';
import { daylight } from './surfaces';
import { street } from './street';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Viewmodel } from './viewmodel';

export class RumbleRenderer {
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(68, 1, 0.08, 340);
  private readonly effects = new Effects(this.scene, this.camera);
  private readonly bodies = new CityBodies(this.scene, this.effects.reflection.texture);
  private readonly viewmodel = new Viewmodel();
  private readonly releaseSky: () => void;
  private readonly releaseStreet = street(this.scene);
  private readonly composer: EffectComposer;
  private readonly bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.27, 0.42, 2.25);
  private readonly output = new OutputPass();
  private readonly backend: string;
  private readonly ownsCanvas: boolean;
  private readonly observer: ResizeObserver;
  private disposed = false;

  constructor(target: HTMLElement) {
    this.ownsCanvas = !(target instanceof HTMLCanvasElement);
    this.canvas = target instanceof HTMLCanvasElement ? target : document.createElement('canvas');
    if (this.ownsCanvas) target.appendChild(this.canvas);
    const renderer = (this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      powerPreference: 'high-performance',
      antialias: false,
      alpha: false,
    }));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.04;
    this.composer = new EffectComposer(renderer);
    this.composer.addPass(new RenderPass(this.effects.composite, this.camera));
    this.composer.addPass(this.bloom);
    this.composer.addPass(this.output);
    this.releaseSky = daylight(this.scene, renderer);
    this.camera.layers.enable(1);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.autoClear = false;
    renderer.info.autoReset = false;
    renderer.setClearColor(0, 0);
    const context = renderer.getContext();
    const debug = context.getExtension('WEBGL_debug_renderer_info');
    this.backend = String(context.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : context.RENDERER));
    this.resize(target.clientWidth || innerWidth, target.clientHeight || innerHeight);
    this.observer = new ResizeObserver((entries) => {
      const box = entries[0].contentRect;
      if (box.width && box.height && !this.disposed) this.resize(box.width, box.height);
    });
    this.observer.observe(target);
  }

  resize(width: number, height: number, pixelRatio = window.devicePixelRatio) {
    if (width <= 0 || height <= 0) return;
    const scale = Math.min(pixelRatio, Math.sqrt(2073600 / (width * height)));
    const w = Math.max(1, Math.round(width * scale)),
      h = Math.max(1, Math.round(height * scale));
    this.camera.aspect = this.viewmodel.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.viewmodel.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.effects.resize(w, h);
    this.composer.setSize(w, h);
    this.bloom.setSize(Math.ceil(w / 2), Math.ceil(h / 2));
  }

  syncWorld(descriptors: BodyDescriptor[]) {
    this.bodies.sync(descriptors);
    this.effects.reset();
    this.viewmodel.reset();
  }

  /** Body and camera positions in the snapshot are already interpolated by the simulation. */
  render(snapshot: RenderSnapshot) {
    const camera = this.camera,
      kick = snapshot.cameraKick;
    camera.position.fromArray(snapshot.cameraPos);
    camera.position.x += kick[0];
    camera.position.y = Math.max(0.14, camera.position.y + kick[1]);
    camera.position.z += kick[2];
    camera.rotation.set(
      snapshot.cameraPitch + kick[1] * 0.14,
      snapshot.cameraYaw - kick[0] * 0.1,
      kick[0] * 0.08 + kick[2] * 0.017,
      'YXZ'
    );
    camera.updateMatrixWorld();
    this.effects.begin(snapshot);
    this.bodies.update(snapshot.bodies, this.effects, camera.position);
    this.renderer.info.reset();
    this.effects.draw(this.renderer, this.scene, camera, snapshot);
    this.bloom.enabled = this.effects.incandescent;
    this.composer.render();
    this.viewmodel.scene.environment = this.scene.environment;
    this.viewmodel.scene.environmentIntensity = 0.55;
    this.viewmodel.draw(this.renderer, snapshot);
  }

  getDrawCalls() {
    return this.renderer.info.render.calls;
  }
  getRendererBackend() {
    return this.backend;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.observer.disconnect();
    this.effects.dispose();
    this.releaseSky();
    this.releaseStreet();
    this.bloom.dispose();
    this.output.dispose();
    this.composer.dispose();
    for (const scene of [this.scene, this.effects.dustScene, this.effects.composite, this.viewmodel.scene]) {
      scene.traverse((object) => {
        if (object instanceof THREE.Mesh) releaseMesh(object);
      });
      scene.clear();
    }
    this.renderer.dispose();
    if (this.ownsCanvas) this.canvas.remove();
  }
}
