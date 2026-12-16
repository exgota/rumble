import type { PerspectiveCamera } from 'three';
import type { V4SimEvent } from '../../sim/v4';
import type { V4WeaponId } from '../../shared/v4_protocol';

const kicks: Record<V4WeaponId, [number, number]> = {
  rocket_launcher: [1.58, 3.4], kinetic_carbine: [0.39, 0.66], thermal_cutter: [0.22, 0.46],
  gravity_sling: [0.91, 2.1], portal_projector: [0.52, 1.49], frag_mortar: [1.31, 2.74],
  deep_bore: [1.53, 3], faultline: [1.61, 3.6], winch: [0.48, 1], vortex_core: [0.82, 2], airstrike: [0.3, 0.6],
};

/** One-dimensional gradient noise with quintic interpolation and independent axis seeds. */
function perlin(seed: number, time: number): number {
  const gradient = (index: number) => {
    let hash = Math.imul(index ^ seed, 0x45d9f3b);
    hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
    return (hash ^ (hash >>> 16)) / 0x80000000;
  };
  const cell = Math.floor(time);
  const x = time - cell;
  const blend = x ** 3 * (x * (6 * x - 15) + 10);
  return 2 * ((1 - blend) * x * gradient(cell) + blend * (x - 1) * gradient(cell + 1));
}

export class CameraTrauma {
  private trauma = 0;
  private time = 0;
  private punch = 0;

  add(distance: number, radius: number, strength: number) {
    if (radius <= 0) return;
    const proximity = Math.max(0, 1 - distance / (2.2 * radius)) ** 2;
    this.trauma = Math.min(1, this.trauma + strength * proximity);
    this.punch = Math.max(this.punch, 2 * proximity);
  }

  apply(camera: PerspectiveCamera, seconds: number, reduced: boolean) {
    if (reduced) return this.reset();
    if (this.trauma > 0) {
      const angle = this.trauma ** 3 * Math.PI / 180;
      camera.rotation.y += angle * 2 * perlin(17, this.time * 18 + 0.23);
      camera.rotation.x += angle * 1.6 * perlin(71, this.time * 18 + 0.47);
      camera.rotation.z += angle * 2.6 * perlin(137, this.time * 18 + 0.69);
    }
    camera.fov -= this.punch;
    this.time += seconds;
    this.trauma = Math.max(0, this.trauma - 1.4 * seconds);
    this.punch = Math.max(0, this.punch - 10 * seconds);
  }

  reset() {
    this.time = this.trauma = this.punch = 0;
  }
}

/** Render-only impulses. Never write camera feedback to controls or the fixed-step mover. */
export class CameraFeel {
  readonly blast = new CameraTrauma();
  private knockoutFrames = 0;
  private readonly streaks = document.createElement('div');
  private readonly pulse = document.createElement('div');
  private pitch = 0;
  private punch = 0;
  private speed = 0;
  private intensity = 0;
  private lastCut = -Infinity;
  private holdUntil = 0;
  private lastHold = -Infinity;
  private impulses = 0;
  private heldFrames = 0;

  constructor(host: HTMLElement) {
    for (const layer of [this.streaks, this.pulse]) {
      layer.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:1;opacity:0';
      layer.setAttribute('aria-hidden', 'true');
      host.append(layer);
    }
    this.streaks.style.background = 'repeating-conic-gradient(transparent 0deg 8deg, #fff1ce 8.09deg 8.23deg, transparent 8.3deg 14deg)';
    this.streaks.style.maskImage = 'radial-gradient(ellipse 55% 58%,transparent 73%,black 129%)';
  }

  private kick(pitch: number, fov: number) {
    this.pitch = Math.max(-1.8, Math.min(2.1, this.pitch + pitch));
    this.punch = Math.min(5, this.punch + fov);
    this.impulses++;
  }

  damage(angle: number) {
    this.pulse.style.background = 'radial-gradient(ellipse 52% 65% at ' + (50 + 53 * Math.sin(angle)) + '% ' +
      (50 - 53 * Math.cos(angle)) + '%,#dc3915,transparent 86%)';
    this.intensity = 0.42;
  }

  handle(event: V4SimEvent, me: number) {
    if (event.kind === 'weapon_fired' && event.player === me) this.kick(...kicks[event.weapon]);
    if (event.kind === 'sling_throw' && event.player === me) this.kick(...kicks.gravity_sling);
    if (event.kind === 'hitscan' && event.player === me && event.weapon === 'thermal_cutter') {
      if (event.tick - this.lastCut > 8) this.kick(...kicks.thermal_cutter);
      this.lastCut = event.tick;
    }
    if (event.kind === 'movement' && event.player === me) {
      if (event.action === 'slide_hop' || event.action === 'superglide') this.kick(0.33, 2.68);
      if (event.action === 'wall_kick') this.kick(0.49, 1.82);
      if (event.action === 'land') this.kick(-0.95, 0.87);
    }
    if (event.kind === 'portal_traversal' && event.entity === 'player' && event.id === me) this.kick(0.42, 4.2);
    const knockout = event.kind === 'ko' && event.killer === me && event.victim !== me;
    const hit = event.kind === 'damage' && event.attacker === me && event.victim !== me;
    if (knockout) {
      this.holdUntil = 0;
      this.knockoutFrames = 2;
    } else if (hit) {
      const now = performance.now();
      if (now - this.lastHold > 155) {
        this.holdUntil = now + 25;
        this.lastHold = now;
      }
    }
  }

  apply(camera: PerspectiveCamera, seconds: number, speed: number, reduced: boolean) {
    this.speed += (Math.min(1, Math.max(0, (speed - 10) / 16)) - this.speed) * (1 - Math.exp(-8 * seconds));
    this.streaks.style.opacity = String(reduced ? 0 : 0.26 * this.speed);
    this.pulse.style.opacity = String(this.intensity * (reduced ? 0.45 : 1));
    this.intensity *= Math.exp(-9 * seconds);
    if (!reduced) {
      camera.rotation.x += this.pitch * Math.PI / 180;
      camera.fov += this.punch + 1.7 * this.speed;
    } else this.holdUntil = this.knockoutFrames = 0;
    this.blast.apply(camera, seconds, reduced);
    this.pitch *= Math.exp(-18 * seconds);
    this.punch *= Math.exp(-12 * seconds);
  }

  holdFrame() {
    if (this.knockoutFrames > 0) this.knockoutFrames--;
    else if (performance.now() >= this.holdUntil) return false;
    this.heldFrames++;
    return true;
  }

  reset() {
    this.blast.reset();
    this.knockoutFrames = 0;
    this.pitch = this.punch = this.speed = this.intensity = this.holdUntil = 0;
    this.lastCut = this.lastHold = -Infinity;
    this.streaks.style.opacity = this.pulse.style.opacity = '0';
  }

  inspect() {
    return { impulses: this.impulses, pitch: this.pitch, punch: this.punch, speed: this.speed, heldFrames: this.heldFrames };
  }
}
