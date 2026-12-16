import type { V4Simulation, V4RenderSnapshot, V4SimEvent } from '../../sim/v4';
import { WEAPON_RELOAD_SEC, ticksFor } from '../../sim/v4/combat_weapons';
import type { KoCause, V4HudState, V4WeaponId, Vec3 } from '../../shared/v4_protocol';
import type { SharedVoxelStore } from '../city/shared_voxel_store';
import { point } from '../../voxel/city_survey';
import { Mixer, type Voice } from './audio/mixer';
import { registry, type Cue } from './audio/registry';
import { contact, ground } from './audio/surfaces';

const fire: Record<V4WeaponId, Cue[]> = {
  rocket_launcher: ['rocket', 'rocketBody', 'rocketTail'],
  kinetic_carbine: ['carbine', 'bolt', 'carbineTail'],
  thermal_cutter: ['ignite'],
  frag_mortar: ['mortar'],
  gravity_sling: ['gravSling'],
  portal_projector: ['charge', 'portalRing'],
  deep_bore: ['mortar', 'rocketTail'],
  faultline: ['rocket', 'mortar'],
  winch: ['grappleLaunch'],
  vortex_core: ['gravSling'],
  airstrike: ['armed'],
};
const draws: Partial<Record<V4WeaponId, Cue>> = {
  rocket_launcher: 'rocketDraw', kinetic_carbine: 'carbineDraw', thermal_cutter: 'cutterDraw',
  frag_mortar: 'mortarDraw', gravity_sling: 'slingDraw', portal_projector: 'portalDraw',
};
const reloads: Partial<Record<V4WeaponId, Cue[]>> = {
  rocket_launcher: ['shellEject', 'shellInsert', 'shellLock'],
  kinetic_carbine: ['magazineEject', 'magazineInsert', 'rack'],
  frag_mortar: ['mortarEject', 'mortarInsert', 'mortarLock'],
};
const knockouts: Record<KoCause, Cue> = {
  ELIMINATION: 'elimination', AIRSHOT: 'airshot', WALL_SLAM: 'wallSlam', BAY_DUNK: 'bayDunk',
  FACADE_CRUSH: 'facadeCrush', CYBERCAB_CRUSH: 'cabCrush', CABLE_CAR: 'cableCrush',
};
const footsteps = {
  asphalt: 'stepAsphalt', wood: 'stepWood', steel: 'stepMetal', stone: 'stepStone',
  brick: 'stepStone', rubble: 'stepRubble', splash: 'splash', glass: 'stepRubble',
} as const;

function initialState() {
  return {
    weapon: undefined as V4WeaponId | undefined, reload: 0, shield: Infinity, charging: false, hot: false, venting: false, firing: false,
    grappling: false, countdown: 0, heartbeat: 0, rail: 0, horn: 29, gull: 12, grounded: true,
    fallSpeed: 0, hardLanding: false, shot: false, wet: false,
  };
}

export class GameSound {
  private context?: AudioContext;
  private mixer?: Mixer;
  private volume = 0.8;
  private position: Vec3 = [0, 0, 0];
  private right: Vec3 = [1, 0, 0];
  private previous = initialState();
  private readonly loops = new Map<string, Voice>();
  private readonly requested = new Set<string>();
  private readonly strides = new Map<number, number>();
  private readonly portals = new Map<number, Vec3>();
  private readonly cutterPulse = new Map<number, number>();
  private readonly fuses = new Map<number, number>();
  private readonly heavy = new Set<number>();
  private readonly jets = new Map<number, number>();
  private readonly cabs = new Map<number, Vec3>();
  readonly played: Partial<Record<Cue, number>> = {};

  constructor(private readonly store: SharedVoxelStore) {}

  unlock() {
    try {
      const context = this.context ??= new AudioContext({ latencyHint: 'interactive' });
      void context.resume().catch(error => console.warn('Audio is unavailable', error));
      if (this.mixer) return;
      const mixer = this.mixer = new Mixer(context);
      mixer.setVolume(this.volume);
      // A cache miss can still play immediately. Spread prewarming over idle frames.
      const queue = Object.keys(registry) as Cue[];
      const prepare = () => {
        mixer.prepare(queue.shift()!);
        if (queue.length) schedule();
      };
      const schedule = () => typeof requestIdleCallback === 'function' ? requestIdleCallback(prepare) : setTimeout(prepare, 32);
      schedule();
    } catch (error) {
      console.warn('Audio is unavailable', error);
    }
  }

  setVolume(volume: number) {
    this.volume = volume;
    this.mixer?.setVolume(volume);
  }

  listen(position: Vec3, right: Vec3) {
    this.position = position;
    this.right = right;
  }

  private placement(at?: Vec3, gain = 1, rate = 1) {
    if (!at) return { distance: 0, pan: 0, gain, rate };
    const x = at[0] - this.position[0], y = at[1] - this.position[1], z = at[2] - this.position[2];
    const distance = Math.hypot(x, y, z);
    const pan = (x * this.right[0] + y * this.right[1] + z * this.right[2]) / Math.max(1, distance);
    return { distance, pan, gain, rate };
  }

  play(cue: Cue, at?: Vec3, gain = 1, rate = 1) {
    const voice = this.mixer?.play(cue, this.placement(at, gain, rate));
    if (voice) this.played[cue] = (this.played[cue] ?? 0) + 1;
    return voice;
  }

  private sustain(cue: Cue, at?: Vec3, gain = 1, rate = 1, id = 0) {
    const key = cue + '/' + id;
    const placement = this.placement(at, gain, rate);
    if (placement.distance >= registry[cue].range) return;
    this.requested.add(key);
    const existing = this.loops.get(key);
    if (existing?.end === Infinity) return existing.move(placement);
    const voice = this.play(cue, at, gain, rate);
    if (voice) this.loops.set(key, voice);
  }

  handle(event: V4SimEvent, me: number, sim: V4Simulation) {
    const local = 'player' in event && event.player === me;
    const source = 'player' in event && !local ? sim.players[event.player]?.mover.position : undefined;
    const previous = this.previous;
    switch (event.kind) {
      case 'weapon_fired':
        if (local) previous.shot = true;
        for (const cue of fire[event.weapon]) this.play(cue, local ? undefined : event.origin);
        break;
      case 'hitscan': {
        const cutting = event.weapon === 'thermal_cutter';
        if (cutting) {
          if (event.tick - (this.cutterPulse.get(event.player) ?? -Infinity) > 8) this.play('ignite', source);
          this.cutterPulse.set(event.player, event.tick);
        }
        if (event.hit === 'voxel' || event.hit === 'ground') {
          const surface = event.hit === 'ground' ? ground(this.store, event.to) : contact(this.store, event.from, event.to);
          this.play(cutting ? surface === 'steel' ? 'metalBite' : 'brickBite' : surface === 'rubble' ? 'stone' : surface, event.to);
        }
        break;
      }
      case 'cutter_overheated':
        this.cutterPulse.delete(event.player);
        this.play('overheat', source);
        if (local) previous.hot = true;
        break;
      case 'explosion': {
        if (!event.strength) return this.play('dunk', event.position);
        const distance = this.placement(event.position).distance;
        this.play(distance < 15 ? 'blastNear' : distance < 60 ? 'blastMiddle' : 'blastFar', event.position);
        this.play(event.radius >= 1.8 ? 'crater' : 'breach', event.position);
        if (event.source === 'frag_mortar') this.play('mortarBlast', event.position);
        break;
      }
      case 'mortar_bounce':
        if (!this.fuses.has(event.projectileId)) this.fuses.set(event.projectileId, event.tick + 6);
        return this.play('bounce', event.position);
      case 'c4':
        if (event.event === 'detonated' && local) this.play('detonator');
        if (event.event === 'recharged') return local && this.play('recharged');
        if (event.event === 'thrown') return this.play('c4Throw', source);
        return this.play(({ stuck: 'stick', armed: 'armed', detonated: 'detonate', defused: 'defuse' } as const)[event.event], event.position);
      case 'movement':
        switch (event.action) {
          case 'land':
            if (local) previous.hardLanding = true;
            return this.play('landHeavy', source);
          case 'grapple_latch':
            this.play('grappleLaunch', source);
            return this.play('anchor', sim.players[event.player]?.mover.grapple.anchor);
          case 'grapple_release': return this.play('release', source);
          case 'wall_jump': case 'wall_kick': return this.play('wallKick', source);
          case 'slide_hop': case 'superglide': return this.play('slideHop', source);
          default: return this.play(event.action, source);
        }
      case 'damage':
        if (event.victim === me) this.play('damage');
        else if (event.attacker === me) {
          const critical = sim.players[me].damageEvents.some(hit => hit.tick === event.tick && hit.critical);
          this.play(event.hit === 'head' || critical ? 'headshot' : 'hit');
        } else return;
        if (event.shieldBroken) this.play('shieldBreak');
        break;
      case 'ko':
        if (event.cause === 'BAY_DUNK') this.play('dunk', event.position);
        if (event.killer === me || event.victim === me) this.play(knockouts[event.cause]);
        break;
      case 'collapse_warning': return this.play('warning', event.position);
      case 'collapse_cascade': return this.play('collapse', event.position);
      case 'island_detached':
        if (event.island.massKg > 600) {
          this.heavy.add(event.island.islandId);
          this.play('falling', event.island.position);
        }
        break;
      case 'island_settled':
        if (this.heavy.delete(event.islandId)) this.play('slam', event.position);
        return this.play('settle', event.position);
      case 'island_removed': return this.heavy.delete(event.islandId);
      case 'rail_broken': return this.play('railClatter', event.position);
      case 'cable_car_bell': return this.play('cableBell', event.position);
      case 'cable_car_derailed':
        this.play('derail', event.position);
        return this.play('railCrash', event.position);
      case 'cybercab_braking': {
        const position = this.cabs.get(event.cabId);
        if (position) this.play('brake', position);
        break;
      }
      case 'cybercab_wrecked': return this.play('wreck', event.position);
      case 'dummy_launched': return this.play('hoodThump', event.position);
      case 'sling_grab': return this.play('grab', source);
      case 'sling_throw': return this.play('gravSling', source);
      case 'sling_drop': return this.play('slingDrop', source);
      case 'paving_lifted': return this.play('stone', event.position);
      case 'portal_placed':
        this.portals.set(event.player * 2 + event.end, event.center);
        return this.play(event.end ? 'openB' : 'openA', event.center);
      case 'portal_rejected':
        this.play('charge', source);
        return this.play('reject', event.position);
      case 'portal_traversal': {
        if (event.entity === 'player' && event.id === me) return this.play('traversal');
        // A body ID can denote an island, cab or dummy. The nearer mouth is audible from either side.
        const mouths = sim.players[event.owner]?.portals.flatMap(end => end ? [end.center] : []) ?? [];
        const nearest = mouths.sort((a, b) => this.placement(a).distance - this.placement(b).distance)[0];
        const position = event.entity === 'player' ? sim.players[event.id]?.mover.position
          : event.entity === 'projectile' ? sim.combat.projectiles.find(round => round.id === event.id)?.position : nearest;
        if (position ?? nearest) this.play('traversal', position ?? nearest, 0.64);
        break;
      }
      case 'portal_closed': {
        const key = event.player * 2 + event.end;
        this.play('portalSnap', this.portals.get(key));
        this.portals.delete(key);
        break;
      }
      case 'vehicle_hit': return this.play(event.cause === 'bullet' ? 'dent' : event.cause === 'cutter' ? 'metalBite' : 'steel', event.point);
      case 'winch_attach': return this.play('anchor', event.position);
      case 'winch_snap': return this.play('release', event.position);
      case 'winch_rip': return this.play('steel', event.position);
      case 'vortex_spawn': return this.play('charge', event.position);
      case 'vortex_fling': return this.play('gravSling', event.position);
      case 'airstrike_marked': return this.play('armed', event.position);
      case 'airstrike_impact': return this.play('crater', event.position);
      case 'match_end': return this.play(event.winnerTeam === sim.players[me].team ? 'victory' : 'defeat');
      case 'phase_change':
        if (event.phase === 'live' && event.previous === 'countdown') this.play('horn');
        break;
      case 'map_reset': this.reset();
    }
  }

  update(sim: V4Simulation, snapshot: V4RenderSnapshot, state: V4HudState, me: number, seconds: number, paused: boolean) {
    if (!this.mixer) return;
    this.requested.clear();
    const previous = this.previous;
    const count = state.phase === 'countdown' ? Math.ceil(state.phaseTimeLeftSec) : 0;
    if (count && count !== previous.countdown) this.play('countdown');
    previous.countdown = count;
    const live = !paused && state.phase === 'live';
    const player = sim.players[me];
    const critical = live && player.alive && player.hp <= 25;
    this.mixer.lowHealth(critical);
    if (live || (!paused && state.phase === 'ko_cam')) this.environment(sim, snapshot, seconds);
    if (live && player.alive) {
      this.equipment(sim, state, me);
      this.movement(sim, me);
      this.footfalls(snapshot, me, seconds);
      if (critical && (previous.heartbeat -= seconds) <= 0) {
        this.play('heartbeat');
        previous.heartbeat = 0.71;
      }
      if (!critical) previous.heartbeat = 0;
      const charging = player.shield > previous.shield;
      if (charging && !previous.charging && player.shield < player.maxShield) this.play('recharge');
      if (player.shield !== previous.shield) previous.charging = charging;
      previous.shield = player.shield;
    }
    for (const [key, voice] of this.loops) {
      if (this.requested.has(key)) continue;
      voice.stop();
      this.loops.delete(key);
    }
  }

  private equipment(sim: V4Simulation, state: V4HudState, me: number) {
    const previous = this.previous;
    const player = sim.players[me];
    const weapon = state.activeWeapon;
    const slot = state.activeSlot;
    if (previous.weapon !== weapon) {
      this.play(draws[weapon] ?? 'carbineDraw');
      previous.weapon = weapon;
      previous.reload = 0;
    }
    const remaining = player.reloadTicks[slot];
    const phases = reloads[weapon];
    if (remaining && phases) {
      const duration = ticksFor(WEAPON_RELOAD_SEC[weapon]!);
      const restarted = remaining > previous.reload;
      if (restarted) this.play(phases[0]);
      for (const [index, fraction] of [0.53, 0.18].entries()) {
        if ((restarted || previous.reload > duration * fraction) && remaining <= duration * fraction) this.play(phases[index + 1]);
      }
    }
    previous.reload = remaining;
    const input = player.lastInput;
    if (input.fire && !previous.firing && !previous.shot && player.ammo[slot]?.current === 0) this.play('dryFire');
    previous.firing = input.fire;
    previous.shot = false;
    if (player.sling) {
      this.sustain('slingHum');
      if (!player.sling.liftTicks) this.sustain('strain', undefined, 1, 0.86 + player.slingDistanceM * 0.025);
    }
    if (player.cutter.lockTicks > 0) {
      previous.hot = true;
      if (player.cutter.lockTicks <= ticksFor(1) && !previous.venting) {
        previous.venting = true;
        this.play('steamVent');
      }
    } else if (previous.hot) {
      this.play('cutterReady');
      previous.hot = previous.venting = false;
    }
    for (const [index, tick] of this.cutterPulse) {
      if (sim.tick - tick > 8) this.cutterPulse.delete(index);
      else this.sustain('cutter', index === me ? undefined : sim.players[index].mover.position, 1, 1, index);
    }
  }

  private movement(sim: V4Simulation, me: number) {
    const previous = this.previous;
    const { mover, lastInput } = sim.players[me];
    const speed = Math.hypot(...mover.velocity);
    if (speed > 10) this.sustain('wind', undefined, Math.min(1, (speed - 10) / 17), 0.74 + speed * 0.016);
    if (mover.grapple.active) this.sustain('reel', undefined, 1, 0.83 + speed * 0.018);
    if (lastInput.grapple && !previous.grappling && !mover.grapple.active) this.play('grappleLaunch');
    previous.grappling = lastInput.grapple;
    if (mover.grounded && !previous.grounded && !previous.hardLanding && previous.fallSpeed > 1.6) this.play('landSoft');
    previous.hardLanding = false;
    previous.grounded = mover.grounded;
    previous.fallSpeed = -mover.velocity[1];
    const wet = sim.match.encounters?.jets.some(jet => jet.inside.has(me)) ?? false;
    if (wet && !previous.wet) this.play('splash');
    previous.wet = wet;
  }

  private footfalls(scene: V4RenderSnapshot, me: number, seconds: number) {
    for (const player of scene.players) {
      const { index, movementState, velocity, position } = player;
      const at = index === me ? undefined : position;
      const speed = Math.hypot(velocity[0], velocity[2]);
      const wall = movementState === 'wallrun_left' || movementState === 'wallrun_right';
      const sprint = movementState === 'sprinting';
      if (player.alive && movementState === 'sliding') {
        const surface = ground(this.store, position);
        const cue = surface === 'wood' ? 'slideWood' : surface === 'asphalt' ? 'slideAsphalt' : 'slideStone';
        this.sustain(cue, at, 1, 0.69 + speed * 0.035, index);
      }
      if (!player.alive || (!wall && !sprint && movementState !== 'grounded') || speed < 1.1) {
        this.strides.delete(index);
        continue;
      }
      let remaining = (this.strides.get(index) ?? 0) - seconds * speed;
      if (remaining <= 0) {
        this.play(wall ? 'wallrun' : footsteps[ground(this.store, position)], at, player.crouched ? 0.5 : 1, sprint ? 1.09 : 1);
        if (sprint) this.play('sprint', at);
        remaining += wall ? 1.36 : sprint ? 2.02 : 1.72;
      }
      this.strides.set(index, Math.max(0, remaining));
    }
  }

  private environment(sim: V4Simulation, scene: V4RenderSnapshot, seconds: number) {
    const previous = this.previous;
    this.sustain('breeze', undefined, 0.47);
    if ((previous.horn -= seconds) <= 0) {
      this.play('foghorn', point(187, 3, 144), 0.55);
      previous.horn = 47;
    }
    if ((previous.gull -= seconds) <= 0) {
      this.play('gull', point(164, 16, 103), 0.59);
      previous.gull = 23;
    }
    this.cabs.clear();
    for (const cab of scene.cybercabs) this.cabs.set(cab.id, cab.position);
    const nearest = <T extends { position: Vec3 }>(items: T[]) =>
      items.sort((a, b) => this.placement(a.position).distance - this.placement(b.position).distance)[0];
    const cab = nearest(scene.cybercabs.filter(vehicle => vehicle.mode === 'driving' && vehicle.speed > 0.5));
    if (cab) {
      this.sustain('motor', cab.position, 0.7, 0.7 + cab.speed * 0.057);
      this.sustain('tires', cab.position, Math.min(0.85, cab.speed / 14), 0.71 + cab.speed * 0.031);
    }
    const car = nearest(scene.cableCars.filter(vehicle => vehicle.mode === 'running'));
    if (car && (previous.rail -= seconds * car.speed) <= 0) {
      this.play('railClatter', car.position, 0.72);
      previous.rail = 3.6;
    }
    for (const [index, jet] of (sim.match.encounters?.jets ?? []).entries()) {
      if (jet.start < 0 || sim.tick - jet.start >= 144) continue;
      if (this.jets.get(index) !== jet.start) this.play('hydrant', jet.position);
      this.jets.set(index, jet.start);
      this.sustain('geyser', jet.position, 1, 1, index);
    }
    const portals = scene.portals.slice().sort((a, b) => this.placement(a.center).distance - this.placement(b.center).distance);
    for (const portal of portals.slice(0, 2)) this.sustain('portalHum', portal.center, 1, portal.end ? 1.5 : 1, portal.owner * 2 + portal.end);
    const shells = scene.projectiles.filter(round => round.kind === 'mortar_shell');
    for (const id of this.fuses.keys()) if (!shells.some(round => round.id === id)) this.fuses.delete(id);
    for (const shell of shells) {
      const next = this.fuses.get(shell.id);
      if (next === undefined) this.sustain('whistle', shell.position, 1, 1 + shell.velocity[1] / 80, shell.id);
      else if (sim.tick >= next) {
        this.play('fuse', shell.position);
        this.fuses.set(shell.id, sim.tick + 9);
      }
    }
  }

  reset() {
    this.mixer?.reset();
    this.loops.clear();
    this.strides.clear();
    this.cutterPulse.clear();
    this.fuses.clear();
    this.heavy.clear();
    this.portals.clear();
    this.jets.clear();
    this.cabs.clear();
    this.previous = initialState();
  }
}
