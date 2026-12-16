/**
 * Turns simulation events into the procedural cues, placed around the listener.
 */
import { LobbyAudio, type CinemaAudio, type Cue, type Voice } from '../../audio/v4';
import type { V4SimEvent } from '../../sim/v4';
import type { V4WeaponId, Vec3 } from '../../shared/v4_protocol';

const fireCues: Record<V4WeaponId, Cue> = {
  rocket_launcher: 'rocket',
  kinetic_carbine: 'carbine',
  thermal_cutter: 'cutter',
  frag_mortar: 'mortar',
  gravity_sling: 'gravSling',
  portal_projector: 'portalRing',
  deep_bore: 'rocket',
  faultline: 'rocket',
  winch: 'tension',
  vortex_core: 'gravSling',
  airstrike: 'armed',
};

/** Shortest gap between two starts of one cue, so a burst of events reads as one sound. */
const spacingSeconds: Partial<Record<Cue, number>> = {
  breach: 0.05,
  crater: 0.08,
  collapse: 0.6,
  warning: 0.5,
  crush: 0.15,
  railClatter: 0.4,
  cableBell: 0.5,
  brake: 0.8,
  hit: 0.05,
};

export class GameSound {
  private readonly lobby = new LobbyAudio();
  private engine?: CinemaAudio;
  private volume = 0.8;
  private position: Vec3 = [0, 0, 0];
  private right: Vec3 = [1, 0, 0];
  private cutter?: Voice;
  private cutterIdle = 0;
  private readonly lastStart = new Map<Cue, number>();
  private clock = 0;
  /** Cues started since boot, for verification. */
  readonly played: Partial<Record<Cue, number>> = {};

  /** Call synchronously inside a user gesture. */
  unlock() {
    this.lobby
      .unlock()
      .then((engine) => {
        this.engine = engine;
        engine.setVolume(this.volume);
      })
      .catch((error) => console.warn('Audio is unavailable:', error));
  }

  setVolume(volume: number) {
    this.volume = volume;
    this.engine?.setVolume(volume);
  }

  listen(position: Vec3, right: Vec3, seconds: number) {
    this.position = position;
    this.right = right;
    this.clock += seconds;
    // The cutter's loop ends shortly after its last pulse.
    if (this.cutter && (this.cutterIdle += seconds) > 0.16) this.stopCutter();
  }

  play(cue: Cue, at?: Vec3, gain = 1) {
    if (!this.engine) return;
    const spacing = spacingSeconds[cue];
    if (spacing !== undefined && this.clock - (this.lastStart.get(cue) ?? -Infinity) < spacing) return;
    this.lastStart.set(cue, this.clock);
    this.played[cue] = (this.played[cue] ?? 0) + 1;
    if (!at) return this.engine.play(cue, { gain });
    const offset = [at[0] - this.position[0], at[1] - this.position[1], at[2] - this.position[2]];
    const distance = Math.hypot(offset[0], offset[1], offset[2]);
    const pan = distance > 0.5 ? (offset[0] * this.right[0] + offset[2] * this.right[2]) / distance : 0;
    return this.engine.play(cue, { gain, distance, pan: pan * 0.8 });
  }

  private holdCutter() {
    this.cutterIdle = 0;
    if (!this.cutter && this.engine) {
      this.played.cutter = (this.played.cutter ?? 0) + 1;
      this.cutter = this.engine.play('cutter', { loop: true, gain: 0.7 });
    }
  }

  private stopCutter() {
    this.cutter?.stop();
    this.cutter = undefined;
  }

  handle(event: V4SimEvent, localIndex: number) {
    switch (event.kind) {
      case 'weapon_fired':
        if (event.weapon === 'thermal_cutter') return event.player === localIndex ? this.holdCutter() : undefined;
        return this.play(fireCues[event.weapon], event.player === localIndex ? undefined : event.origin);
      case 'explosion':
        return this.play(event.radius >= 1.8 ? 'crater' : 'breach', event.position);
      case 'mortar_bounce':
        return this.play('bounce', event.position);
      case 'c4':
        if (event.event === 'stuck') return this.play('stick', event.position);
        if (event.event === 'armed') return this.play('armed', event.position);
        if (event.event === 'detonated') return this.play('detonate', event.position);
        return;
      case 'movement':
        if (event.player !== localIndex) return;
        if (event.action === 'slide' || event.action === 'slide_hop') return this.play('slideHop');
        if (event.action === 'grapple_latch') {
          this.play('grappleLaunch');
          return this.play('anchor');
        }
        return;
      case 'damage':
        if (event.attacker !== localIndex && event.victim !== localIndex) return;
        return this.play(event.shieldBroken ? 'shieldBreak' : 'hit');
      case 'ko':
        if (event.cause === 'AIRSHOT') return this.play('airshot');
        if (event.cause === 'WALL_SLAM') return this.play('wallSlam');
        if (event.cause === 'ELIMINATION' || event.cause === 'BAY_DUNK') return this.play('hit', undefined, 1.4);
        return this.play('crush');
      case 'collapse_warning':
        return this.play('warning', event.position);
      case 'collapse_cascade':
        return this.play('collapse', event.position);
      case 'island_detached':
        return event.island.massKg > 600 ? this.play('collapse', event.island.position) : undefined;
      case 'rail_broken':
        return this.play('railClatter', event.position);
      case 'cable_car_bell':
        return this.play('cableBell', event.position, 0.7);
      case 'cable_car_derailed':
      case 'cybercab_wrecked':
        return this.play('crush', event.position);
      case 'dummy_launched':
        return this.play('hoodThump', event.position);
      case 'sling_grab':
        return this.play('tension');
      case 'sling_throw':
        return this.play('gravSling');
      case 'portal_placed':
        return this.play('portalRing', event.center, 0.7);
      case 'portal_rejected':
        // A short electric whine: the shot finds nothing to hold.
        return this.play('charge', event.position, 0.6);
      case 'vehicle_hit':
        if (event.cause === 'bullet') return this.play('bounce', event.point, 0.45);
        return;
    }
  }

  reset() {
    this.stopCutter();
  }
}
