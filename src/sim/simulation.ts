import R from '@dimforge/rapier3d-compat';
import type {
  AudioEvent,
  BenchTelemetryReport,
  ObjectiveState,
  PlayerInputState,
  SmokeCarveEvent,
  ToolHudState,
  ToolId,
  Vec3,
  VortexFieldState,
  WinchBeamState,
} from '../shared/contracts.ts';
import { City, PIER, VIADUCT, type Part } from './city.ts';
import { GRAVITY, STEP, ZERO, add, clamp, length, rotate, scale, subtract, tuple, unit, vector } from './math.ts';
import { Player } from './player.ts';
import { Ragdoll } from './ragdoll.ts';

export type SimulationTelemetry = Pick<
  BenchTelemetryReport,
  | 'seed'
  | 'duration_sec'
  | 'peak_active_rigid_bodies'
  | 'chunks_detached'
  | 'sleeping_ratio_at_8s'
  | 'tunneling_events'
  | 'nan_or_inf_events'
  | 'camera_underworld_events'
  | 'ragdoll_knockbacks_observed'
  | 'heist_or_setpiece_triggers'
>;

type Anchor = { part: Part; local: Vec3 };
type Cable = { a: Anchor; b: Anchor; rest: number; state: WinchBeamState; snappedAt: number };
type Hit = { part: Part; point: Vec3 };
const TOOLS: [ToolId, string, number][] = [
  ['rocket', 'Rocket', 0.55],
  ['cutter', 'Cutter', 0.12],
  ['winch', 'Winch', 0.22],
  ['vortex', 'Vortex', 2.25],
  ['sling', 'Sling', 0.45],
  ['strike', 'Orbital Strike', 5],
];

function anchor({ part, point }: Hit): Anchor {
  const [x, y, z, w] = part.rot;
  return { part, local: rotate([-x, -y, -z, w], subtract(point, part.pos)) };
}

function endpoint({ part, local }: Anchor) {
  return add(part.pos, rotate(part.rot, local));
}

function accelerate(part: Part, delta: Vec3) {
  part.quietTicks = 0;
  part.body.applyImpulse(vector(scale(delta, part.descriptor.mass)), true);
}

export class Simulation {
  readonly city: City;
  readonly player: Player;
  readonly dolls: Ragdoll[];
  readonly telemetry: SimulationTelemetry;
  readonly tools: ToolHudState[] = TOOLS.map(([id, label, cooldownTotalSec], index) => ({
    id,
    label,
    cooldownTotalSec,
    hotkey: String(index + 1),
    cooldownRemainingSec: 0,
  }));
  readonly objective: ObjectiveState = {
    mode: 'sandbox',
    title: 'Rumble',
    subtitle: 'Bring down the skyline',
    score: 0,
    comboMultiplier: 1,
    destructionPct: 0,
    safeExtracted: false,
    trainDerailed: false,
    ragdollsLaunched: 0,
  };
  readonly cables: Cable[] = [];
  readonly vortex: VortexFieldState = { active: false, origin: ZERO, radius: 14, charge: 0 };
  readonly fuses = new Map<Part, number>();
  readonly projectiles = new Map<Part, number>();
  readonly derailed = new Set<Part>();
  private readonly dollByPart = new Map<Part, Ragdoll>();
  audio: AudioEvent[] = [];
  smoke: SmokeCarveEvent[] = [];
  activeTool: ToolId = 'rocket';
  tick = 0;
  hitstop = 0;
  slowMoScale = 1;
  private strikeTick = -1000;
  private cableId = 0;
  firstAnchor?: Anchor;
  held?: Part;
  trainRunning = false;
  private chargesFired = false;

  constructor(seed: number) {
    this.city = new City(seed);
    this.player = new Player(this.city);
    this.dolls = (
      [
        [-15, 0, -1],
        [-3, 0, 6],
        [1, 0, 10],
        [10, 0, 5],
        [18, 0, -1],
        [-20, 0, 9],
      ] as Vec3[]
    ).map((position) => new Ragdoll(this.city, position));
    for (const doll of this.dolls) for (const part of doll.parts) this.dollByPart.set(part, doll);
    this.city.world.updateSceneQueries();
    this.telemetry = {
      seed,
      duration_sec: 0,
      peak_active_rigid_bodies: 0,
      chunks_detached: 0,
      sleeping_ratio_at_8s: 0,
      tunneling_events: 0,
      nan_or_inf_events: 0,
      camera_underworld_events: 0,
      ragdoll_knockbacks_observed: 0,
      heist_or_setpiece_triggers: 0,
    };
  }

  dispose() {
    this.player.dispose(this.city);
    this.city.dispose();
  }

  private sound(kind: AudioEvent['kind'], position: Vec3, intensity: number, velocity: number, mass: number) {
    if (this.audio.length < 160) this.audio.push({ kind, position, intensity, velocity, mass });
  }

  private carve(kind: SmokeCarveEvent['kind'], start: Vec3, end: Vec3, radius: number, intensity: number) {
    if (this.smoke.length < 160)
      this.smoke.push({ kind, start, end, radius, intensity, timestampMs: this.tick * 1000 * STEP });
  }

  private ray(start: Vec3, direction: Vec3, distance = 160): Hit | undefined {
    const hit = this.city.world.castRay(
      new R.Ray(vector(start), vector(direction)),
      distance,
      true,
      R.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      undefined,
      undefined,
      (collider) => this.city.byCollider.get(collider.handle)?.descriptor.kind !== 'projectile'
    );
    if (!hit) return;
    const part = this.city.byCollider.get(hit.collider.handle);
    if (part) return { part, point: add(start, scale(direction, hit.timeOfImpact)) };
  }

  private fracture(part: Part, damage: number) {
    if (part === this.city.ground) return;
    if (part.descriptor.kind === 'hazard') {
      if (damage > 0.28 && !this.fuses.has(part))
        // Stagger secondary detonations 0.18-0.33 s apart so a cascade reads as a domino run.
        this.fuses.set(part, this.tick + 11 + Math.floor(this.city.random() * 10));
      return;
    }
    if (part.detached || part.descriptor.kind !== 'building_chunk') return;
    part.damage += damage;
    part.stressRatio = Math.min(1, part.stressRatio + damage);
    if (part.damage < 1) return;
    this.city.release(part);
    this.sound(
      part.descriptor.material === 'glass' ? 'glass_shatter' : 'concrete_snap',
      part.pos,
      1,
      13,
      part.descriptor.mass
    );
  }

  private blast(center: Vec3, radius: number, strength: number, hazard = false) {
    this.sound(
      hazard ? 'explosion_hazard' : 'explosion_big',
      center,
      strength / 38,
      strength,
      hazard ? 1100 : 250
    );
    this.carve('explosion', center, center, radius * 0.7, 1.9);
    this.carve('shockwave', center, center, radius * 1.35, 1.4);
    for (const part of this.city.parts) {
      const { kind, isSupportColumn } = part.descriptor;
      if (kind === 'static_ground' || kind === 'projectile') continue;
      const delta = subtract(part.pos, center);
      const distance = length(delta);
      if (distance > radius) continue;
      const pressure = 1 - distance / radius;
      this.fracture(part, (pressure * strength) / (isSupportColumn ? 24 : 15));
      if (!part.body.isDynamic()) continue;
      if (kind === 'ragdoll_part' || kind === 'vehicle') {
        this.launch(part, delta, pressure * strength);
        continue;
      }
      const speed = pressure * strength * (kind === 'building_chunk' ? 0.66 : 1);
      accelerate(part, scale(unit(add(delta, [0, 2.4, 0])), speed));
    }
    const offset = subtract(this.player.camera, center);
    const proximity = clamp(1 - length(offset) / radius);
    if (proximity > 0) {
      this.player.recoil = add(
        this.player.recoil,
        scale(unit(add(offset, [0, 1, 0])), proximity * strength * 0.59)
      );
    }
    this.player.kick = [0, 0.12, clamp(radius / (length(offset) + 1)) * 0.25];
  }

  // Deliberately unrealistic: people and cars leave on a steep arc and tumble
  // end over end about the horizontal axis across the blast direction. A chain
  // of blasts tops the launch up to one cap instead of stacking past it.
  private launch(part: Part, delta: Vec3, energy: number) {
    const doll = this.dollByPart.get(part);
    const outward = unit([delta[0], 0, delta[2]]);
    const [lift, gain, cap, spin] = doll ? [1.5, 1.5, 26, 0.55] : [0.4, 0.85, 27, 0.22];
    const speed = Math.min(cap, energy * gain);
    const heading = unit(add(outward, [0, lift, 0]));
    const [vx, vy, vz] = tuple(part.body.linvel());
    const deficit = speed - (vx * heading[0] + vy * heading[1] + vz * heading[2]);
    if (deficit <= 0) return;
    accelerate(part, scale(heading, deficit));
    // Keep stacked launches inside the camera's frame: about 12 m apex for people.
    const velocity = tuple(part.body.linvel());
    velocity[1] = Math.min(velocity[1], doll ? 21 : 15);
    const total = length(velocity);
    part.body.setLinvel(vector(total > cap * 1.15 ? scale(velocity, (cap * 1.15) / total) : velocity), true);
    const angular = tuple(part.body.angvel());
    const twist = doll ? (part === doll.torso ? 0.35 : -0.6) : 0.12;
    part.body.setAngvel(vector(add(angular, scale([outward[2], twist, -outward[0]], deficit * spin))), true);
    if (doll && speed > 6) doll.soften();
  }

  private rocket(direction: Vec3) {
    const rocket = this.city.rockets.find((part) => !this.projectiles.has(part));
    if (!rocket) return;
    const start = this.player.camera;
    rocket.pos = start;
    rocket.previous.pos = start;
    rocket.body.setEnabled(true);
    rocket.body.setTranslation(vector(start), true);
    rocket.body.setLinvel(vector(scale(direction, 108)), true);
    this.projectiles.set(rocket, this.tick);
    this.sound('rocket_launch', start, 1, 108, 12);
    this.player.kick = [0, 0.05, 0.12];
  }

  private advanceRockets() {
    for (const [part, startTick] of this.projectiles) {
      const velocity = tuple(part.body.linvel());
      const distance = length(velocity) * STEP;
      const direction = unit(velocity);
      const hit = this.city.world.castShape(
        vector(part.pos),
        { x: 0, y: 0, z: 0, w: 1 },
        vector(direction),
        part.collider.shape,
        0,
        distance + 0.01,
        true,
        R.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        part.collider
      );
      const point = add(part.pos, scale(direction, hit?.time_of_impact ?? distance));
      this.carve('projectile_trail', part.pos, point, 0.53, 1.2);
      if (hit || distance < 0.8 || this.tick - startTick >= 108) {
        part.body.setEnabled(false);
        this.projectiles.delete(part);
        if (hit) {
          const target = this.city.byCollider.get(hit.collider.handle);
          if (target) this.fracture(target, 1);
        }
        this.blast(point, 10.5, 46);
      }
    }
  }

  private attach(hit: Hit) {
    if (!this.firstAnchor) {
      this.firstAnchor = anchor(hit);
    } else {
      if (hit.part === this.firstAnchor.part) return;
      const a = this.firstAnchor,
        b = anchor(hit);
      const anchorA = endpoint(a),
        anchorB = endpoint(b);
      const state = { id: ++this.cableId, anchorA, anchorB, tension: 0, snapped: false };
      if (this.cables.length >= 6) this.cables.shift();
      this.cables.push({ a, b, rest: length(subtract(anchorB, anchorA)), state, snappedAt: 0 });
      this.firstAnchor = undefined;
    }
    this.sound('winch_attach', hit.point, 0.9, 5, hit.part.descriptor.mass);
  }

  private reel() {
    for (let index = this.cables.length - 1; index >= 0; index--) {
      const cable = this.cables[index];
      const { a, b, state } = cable;
      if (state.snapped) {
        if (this.tick - cable.snappedAt > 12) this.cables.splice(index, 1);
        continue;
      }
      state.anchorA = endpoint(a);
      state.anchorB = endpoint(b);
      const delta = subtract(state.anchorB, state.anchorA);
      const distance = length(delta);
      cable.rest = Math.max(0.5, cable.rest - STEP * 18);
      state.tension = clamp((distance - cable.rest) / 6, 0, 1.5);
      const axis = unit(delta);
      for (const [part, sign] of [
        [a.part, 1],
        [b.part, -1],
      ] as const) {
        if (state.tension > 0.4) this.fracture(part, state.tension * 0.08);
        if (part.body.isDynamic()) {
          part.quietTicks = 0;
          const pull = sign * state.tension * 2.25 * part.descriptor.mass;
          part.body.applyImpulseAtPoint(
            vector(scale(axis, pull)),
            vector(sign > 0 ? state.anchorA : state.anchorB),
            true
          );
        }
      }
      if (this.tick % 10 === 0) this.sound('winch_tension', state.anchorA, state.tension, 18, 900);
      if (state.tension > 1.36 || distance < 1.15 || cable.rest <= 0.5) {
        state.snapped = true;
        cable.snappedAt = this.tick;
        this.sound('winch_snap', state.anchorB, 1, 28, 1600);
        // The snap whips the loaded section free instead of leaving it hanging.
        for (const part of [a.part, b.part]) this.fracture(part, 1);
        this.carve('shockwave', state.anchorA, state.anchorB, 2.4, 1.1);
      }
    }
  }

  private singularity(release: boolean, direction: Vec3) {
    const field = this.vortex;
    if (!field.active) {
      const hit = this.ray(this.player.camera, direction, 32);
      field.origin = hit ? add(hit.point, scale(direction, -1.8)) : add(this.player.camera, scale(direction, 16));
      field.charge = 0;
      field.active = true;
    }
    field.charge = clamp(field.charge + STEP * 1.25);
    for (const part of this.city.parts) {
      if (part === this.city.ground || part.descriptor.kind === 'projectile') continue;
      const delta = subtract(field.origin, part.pos);
      const distance = length(delta);
      if (distance > field.radius) continue;
      const force = 1 - distance / field.radius;
      this.fracture(part, force * 0.048);
      if (!part.body.isDynamic()) continue;
      // Hold debris on a swirling ring that floats above the core, not in one clump.
      const inward = unit([delta[0], 0, delta[2]]);
      const ring = Math.hypot(delta[0], delta[2]) - 3.5 - field.charge * 2.5;
      const height = delta[1] + 2.5 + Math.sin(this.tick * 0.11 + part.id) * 0.8;
      const target = release
        ? add(scale(direction, 35 + field.charge * 52), [0, 11, 0])
        : add(add(scale(inward, ring * 3), [0, height * 3.2 + GRAVITY * 0.18, 0]), scale([inward[2], 0, -inward[0]], 11 + field.charge * 7));
      accelerate(part, scale(subtract(target, part.linVel), release ? 0.5 + 0.5 * force : 0.18 * force));
      if (release) this.dollByPart.get(part)?.soften();
    }
    if (release) {
      field.active = false;
      this.carve('vortex_burst', field.origin, add(field.origin, scale(direction, 22)), 8, 2);
      this.carve('shockwave', field.origin, field.origin, field.radius * 1.2, 1.4);
      this.sound('vortex_fling', field.origin, 1, 75, 3000);
      this.cooldown('vortex');
    } else if (this.tick % 8 === 0) this.sound('vortex_hum', field.origin, 0.5 + field.charge, 14, 800);
  }

  private strike(point: Vec3) {
    // Sweep the rod from roof to street before any floors turn dynamic.
    const start: Vec3 = [point[0], 80, point[2]];
    const end: Vec3 = [point[0], 0.15, point[2]];
    const ray = new R.Ray(vector(start), { x: 0, y: -1, z: 0 });
    for (const part of this.city.parts) {
      if (part === this.city.ground || !part.body.isEnabled() || !part.collider.intersectsRay(ray, 80)) continue;
      this.fracture(part, 2);
      if (part.body.isDynamic()) accelerate(part, [0, -48, 0]);
    }
    this.carve('projectile_trail', start, end, 2.6, 2);
    this.blast(end, 20, 72);
    for (const ring of [12, 26, 38]) this.carve('shockwave', end, end, ring, 2 - ring / 40);
    this.sound('orbital_strike', end, 1.5, 140, 9000);
    this.sound('hitstop_thump', end, 1, 80, 9000);
    this.strikeTick = this.tick;
    this.hitstop = 0.045;
    this.slowMoScale = 0.35;
  }

  private cooldown(id: ToolId) {
    const tool = this.tools.find((tool) => tool.id === id)!;
    tool.cooldownRemainingSec = tool.cooldownTotalSec;
  }

  private useTool(input: PlayerInputState, boost: boolean) {
    const direction = this.player.direction();
    this.activeTool = input.selectedTool;
    for (const tool of this.tools) {
      const remaining = tool.cooldownRemainingSec - STEP;
      tool.cooldownRemainingSec = remaining < 1e-8 ? 0 : remaining;
    }
    const pressed = input.primaryDown || input.primaryJustPressed;
    if (this.vortex.active && (!pressed || this.activeTool !== 'vortex')) this.singularity(true, direction);
    if (this.held && (!pressed || this.activeTool !== 'sling' || input.secondaryJustPressed)) {
      if (this.activeTool === 'sling') {
        this.held.body.setLinvel(vector(add(scale(direction, 82), [0, 4, 0])), true);
        this.sound('metal_groan', this.held.pos, 1, 82, this.held.descriptor.mass);
      }
      this.held = undefined;
      this.cooldown('sling');
    }
    if (this.tools.find((tool) => tool.id === this.activeTool)!.cooldownRemainingSec > 0) return;
    if (this.activeTool === 'rocket' && boost) {
      this.rocket([0, -1, 0]);
      this.cooldown('rocket');
      return;
    }
    if (input.secondaryJustPressed && this.activeTool === 'winch') this.firstAnchor = undefined;
    if (!pressed) return;
    const hit = this.ray(this.player.camera, direction);
    switch (this.activeTool) {
      case 'rocket':
        this.rocket(direction);
        break;
      case 'cutter':
        this.carve(
          'cutter_beam',
          this.player.camera,
          hit?.point ?? add(this.player.camera, scale(direction, 100)),
          0.25,
          1
        );
        if (hit) {
          this.fracture(hit.part, 1);
          if (hit.part.body.isDynamic()) accelerate(hit.part, scale(direction, 8));
          this.dollByPart.get(hit.part)?.soften();
        }
        break;
      case 'winch':
        if (!input.primaryJustPressed || !hit) return;
        this.attach(hit);
        break;
      case 'vortex':
        this.singularity(false, direction);
        return;
      case 'sling':
        if (!this.held && hit && hit.part !== this.city.ground) {
          this.held = hit.part;
          if (hit.part.descriptor.kind === 'building_chunk') this.city.release(hit.part);
          hit.part.body.enableCcd(true);
        }
        if (this.held) {
          const target = add(this.player.camera, scale(direction, 6));
          const delta = subtract(target, this.held.pos);
          this.held.body.setLinvel(vector(scale(unit(delta), Math.min(55, length(delta) * 10))), true);
          this.held.body.setAngvel(vector(scale(tuple(this.held.body.angvel()), 0.65)), true);
        }
        return;
      case 'strike':
        if (!hit) return;
        this.strike(add(hit.point, scale(direction, 0.5)));
        break;
    }
    this.cooldown(this.activeTool);
  }

  private setPieces(input: PlayerInputState) {
    if (input.triggerDemolition && !this.chargesFired) {
      this.chargesFired = true;
      this.telemetry.heist_or_setpiece_triggers++;
      for (const [index, point] of (
        [[-18, 1, -5.5], [-18, 1, -10.5], PIER, [15.5, 1, -5.5], [15.5, 1, -10.5], [-23, 1, 1]] as Vec3[]
      ).entries()) {
        const charge =
          this.city.chunks.find(
            (part) => part.descriptor.isSupportColumn && length(subtract(part.origin, point)) < 1
          ) ?? this.city.hazards[0];
        this.fuses.set(charge, this.tick + index * 8);
      }
    }
    for (const [part, due] of this.fuses) {
      if (due > this.tick) continue;
      this.fuses.set(part, Infinity);
      const { label, material, kind } = part.descriptor;
      const tanker = label === 'FUEL',
        transformer = material === 'hazard_transformer';
      const [radius, strength] = tanker ? [17, 60] : transformer ? [12, 46] : [9.5, 39];
      this.blast(part.pos, radius, strength, kind === 'hazard');
      if (tanker) {
        // A fireball column and a second, slower ring sell the size of the fuel load.
        this.carve('projectile_trail', part.pos, add(part.pos, [0, 16, 0]), 2.6, 2);
        this.carve('shockwave', part.pos, part.pos, radius * 2, 1);
      } else if (transformer) this.carve('shockwave', part.pos, add(part.pos, [0, 3, 0]), radius * 1.7, 1.2);
    }
    if (input.triggerTrain && !this.trainRunning) {
      this.trainRunning = true;
      this.telemetry.heist_or_setpiece_triggers++;
      this.sound('train_horn', this.city.cars[0].pos, 1, 32, this.city.cars[0].descriptor.mass);
    }
    if (!this.trainRunning) return;
    for (const car of this.city.cars) {
      if (this.derailed.has(car)) {
        // Derailed cars drag a smoke streak until they slow down inside the tower.
        if (this.tick % 4 === 0 && length(car.linVel) > 18)
          this.carve('projectile_trail', subtract(car.pos, scale(car.linVel, STEP * 4)), car.pos, 1.7, 1.5);
        continue;
      }
      const gap = this.city.chunks.find(
        (chunk) =>
          chunk.descriptor.buildingId === VIADUCT &&
          chunk.descriptor.isSupportColumn &&
          chunk.detached &&
          Math.abs(chunk.origin[2] - car.pos[2]) < 6
      );
      if (gap || Math.abs(car.pos[0] - 23) > 1 || car.pos[2] < -38 || car.pos[1] < 7) {
        this.derailed.add(car);
        this.objective.trainDerailed = true;
        this.sound('metal_groan', car.pos, 1.2, 38, car.descriptor.mass);
        if (gap) {
          const target: Vec3 = [12, 11 + this.city.random() * 4, -8];
          car.body.setLinvel(vector(scale(unit(subtract(target, car.pos)), 56)), true);
          car.body.setAngvel({ x: this.city.random() * 2.4, y: 1.6, z: 2.4 }, true);
          this.carve('explosion', car.pos, car.pos, 4.5, 2);
          this.carve('projectile_trail', car.pos, target, 2.2, 1.7);
          this.sound('explosion_big', car.pos, 0.8, 56, car.descriptor.mass);
        }
      } else {
        car.body.setLinvel({ x: 0, y: car.linVel[1], z: -38 }, true);
      }
    }
  }

  private limitApproach() {
    // Rapier can advance a fast spinning box by almost its diameter between
    // contacts. Sweep its lowest corner to the street before the solver runs.
    for (const part of this.city.parts) {
      const { body, descriptor } = part;
      if (!body.isDynamic() || body.isSleeping() || !body.isEnabled() || descriptor.kind === 'projectile')
        continue;
      const velocity = body.linvel();
      const speed = Math.hypot(velocity.x, velocity.y, velocity.z);
      const limit = descriptor.kind === 'ragdoll_part' ? 48 : 96;
      if (speed > limit) {
        velocity.x *= limit / speed;
        velocity.y *= limit / speed;
        velocity.z *= limit / speed;
      }
      // Release brittle bays on the incoming sweep. Otherwise a fixed wall
      // absorbs all of a train's momentum before the collision callback runs.
      if (
        speed > 12 &&
        ((descriptor.kind === 'train_car' && this.derailed.has(part)) ||
          descriptor.kind === 'vehicle' ||
          descriptor.kind === 'safe')
      ) {
        const targets: Part[] = [];
        const next = add(part.pos, scale(tuple(velocity), STEP));
        this.city.world.intersectionsWithShape(
          vector(next),
          body.rotation(),
          part.collider.shape,
          (collider) => {
            const target = this.city.byCollider.get(collider.handle);
            if (target && target.descriptor.kind === 'building_chunk') targets.push(target);
            return true;
          },
          R.QueryFilterFlags.ONLY_FIXED | R.QueryFilterFlags.EXCLUDE_SENSORS
        );
        if (targets.length && descriptor.kind === 'train_car' && speed > 22) {
          // High-energy impacts shear the connections around the nose, clearing
          // the car's path through the bay before the rest of the floor drops.
          const axis = unit(tuple(velocity));
          const center = add(next, scale(axis, 3));
          const radius = Math.min(5.5, Math.sqrt(descriptor.mass) * speed * 0.0007);
          this.carve('shockwave', center, center, radius, 1.4);
          this.sound('metal_groan', center, 1.2, speed, descriptor.mass);
          for (const chunk of this.city.chunks) {
            const offset = subtract(chunk.pos, center);
            if (length(offset) > radius || chunk.detached) continue;
            this.fracture(chunk, 1);
            accelerate(chunk, scale(add(axis, unit(offset)), speed * 0.56));
          }
        }
        for (const target of targets) this.fracture(target, (descriptor.mass * speed) / 26000);
      }
      if (velocity.y < -6) {
        const [x, y, z, w] = part.rot;
        const [a, b, c] = descriptor.halfExtents;
        const bottom =
          part.pos[1] -
          a * Math.abs(2 * (x * y + w * z)) -
          b * Math.abs(1 - 2 * (x * x + z * z)) -
          c * Math.abs(2 * (y * z - w * x));
        const approach = Math.min(-1, -bottom / STEP + GRAVITY * STEP);
        if (velocity.y < approach) {
          velocity.y = approach;
          body.setLinvel(velocity, true);
        }
      }
      if (speed > limit) body.setLinvel(velocity, true);
    }
  }

  private impacts() {
    let voices = 0;
    this.city.events.drainCollisionEvents((first, second, started) => {
      if (!started) return;
      const a = this.city.byCollider.get(first),
        b = this.city.byCollider.get(second);
      if (!a || !b) return;
      const speed = length(subtract(a.linVel, b.linVel));
      if (speed < 4) return;
      const source = length(a.linVel) > length(b.linVel) ? a : b;
      const target = source === a ? b : a;
      const mass = source.descriptor.mass;
      if (speed > 7) {
        this.dollByPart.get(a)?.soften();
        this.dollByPart.get(b)?.soften();
        if (target.descriptor.kind === 'hazard') this.fracture(target, speed / 16);
        if (source.descriptor.kind === 'hazard') this.fracture(source, speed / 16);
        const momentum = mass * speed;
        if (momentum > 11500) this.fracture(target, momentum / 23500);
      }
      if (voices++ >= 5) return;
      const kind =
        this.dollByPart.has(a) || this.dollByPart.has(b)
          ? 'ragdoll_impact'
          : source.descriptor.material === 'glass'
            ? 'glass_shatter'
            : source.descriptor.material === 'steel'
              ? 'metal_groan'
              : 'concrete_impact';
      this.sound(kind, source.pos, clamp(speed / 22, 0.15, 1.5), speed, mass);
    });
  }

  // Check for complete crossings of a fixed surface, independent of the CCD switch.
  // Fixed structural colliders are axis-aligned, even when their neighbors move.
  private checkSweep(part: Part, next: Vec3) {
    const delta = subtract(next, part.pos);
    const distance = length(delta);
    if (distance < 0.16) return;
    const hit = this.city.world.castRayAndGetNormal(
      new R.Ray(vector(part.pos), vector(unit(delta))),
      distance,
      true,
      R.QueryFilterFlags.ONLY_FIXED | R.QueryFilterFlags.EXCLUDE_SENSORS
    );
    if (!hit || hit.timeOfImpact <= 0) return;
    const obstacle = this.city.byCollider.get(hit.collider.handle);
    if (!obstacle) return;
    const normal = tuple(hit.normal);
    const axis = Math.abs(normal[0]) > 0.9 ? 0 : Math.abs(normal[1]) > 0.9 ? 1 : 2;
    if ((obstacle.origin[axis] - next[axis]) * normal[axis] > obstacle.descriptor.halfExtents[axis]) {
      this.telemetry.tunneling_events++;
    }
  }

  private capture() {
    const { world, parts } = this.city;
    const stats = this.telemetry;
    let detached = 0,
      asleep = 0,
      active = 0;
    for (const part of parts) {
      const { body, descriptor, previous } = part;
      if (
        descriptor.kind === 'static_ground' ||
        (descriptor.kind === 'building_chunk' && !part.detached) ||
        (descriptor.kind === 'projectile' && !this.projectiles.has(part))
      )
        continue;
      previous.pos = part.pos;
      previous.rot = part.rot;
      if (part.detached) detached++;
      if (!body.isSleeping()) {
        const pos = tuple(body.translation()),
          rotation = body.rotation(),
          velocity = tuple(body.linvel());
        const angular = tuple(body.angvel());
        if (
          !Number.isFinite(
            pos[0] +
              pos[1] +
              pos[2] +
              length(velocity) +
              length(angular) +
              rotation.x +
              rotation.y +
              rotation.z +
              rotation.w
          )
        )
          stats.nan_or_inf_events++;
        if (pos[1] < -0.1 && part.pos[1] >= -0.1) stats.tunneling_events++;
        this.checkSweep(part, pos);
        part.pos = pos;
        part.rot = [rotation.x, rotation.y, rotation.z, rotation.w];
        part.linVel = velocity;
        if (part.detached) {
          if (length(velocity) < 0.64 && length(angular) < 0.62) part.quietTicks++;
          else part.quietTicks = 0;
          if (part.quietTicks >= 14) {
            let contact = false;
            world.contactPairsWith(part.collider, () => {
              contact = true;
            });
            if (contact) body.sleep();
          }
        }
      }
      part.sleeping = body.isSleeping();
      if (part.sleeping) {
        part.linVel = ZERO;
        if (part.detached) asleep++;
      } else active++;
    }
    if (!this.player.camera.every(Number.isFinite)) stats.nan_or_inf_events++;
    if (this.player.camera[1] < 0) stats.camera_underworld_events++;
    stats.peak_active_rigid_bodies = Math.max(stats.peak_active_rigid_bodies, active);
    stats.chunks_detached = detached;
    stats.duration_sec = this.tick * STEP;
    if (this.tick === 480) stats.sleeping_ratio_at_8s = detached ? asleep / detached : 0;
    stats.ragdoll_knockbacks_observed = this.dolls.reduce((sum, doll) => sum + doll.launches, 0);
    const objective = this.objective;
    objective.ragdollsLaunched = stats.ragdoll_knockbacks_observed;
    objective.destructionPct = (detached / this.city.chunks.length) * 100;
    const [x, y, z] = this.city.safe.pos;
    if (!objective.safeExtracted && y < 3 && (Math.abs(x + 13) > 7.5 || Math.abs(z + 8) > 5)) {
      objective.safeExtracted = true;
      stats.heist_or_setpiece_triggers++;
    }
    objective.comboMultiplier = Math.min(5, 1 + Math.floor(active / 50));
    objective.score =
      detached * 100 +
      objective.ragdollsLaunched * 500 +
      (objective.trainDerailed ? 3000 : 0) +
      (objective.safeExtracted ? 1281 : 0);
  }

  step(input: PlayerInputState, spectator?: Vec3) {
    this.tick++;
    this.hitstop = Math.max(0, this.hitstop - STEP);
    this.slowMoScale = 0.35 + 0.65 * clamp((this.tick - this.strikeTick) / 42);
    let boost = false;
    if (spectator) {
      this.player.place(spectator);
      this.player.yaw = input.yaw;
      this.player.pitch = input.pitch;
      this.player.kick = scale(this.player.kick, 0.78);
    } else boost = this.player.move(input, this.tick);
    this.useTool(input, boost);
    this.advanceRockets();
    this.reel();
    this.setPieces(input);
    this.city.resolveSupport(STEP);
    for (const doll of this.dolls) doll.drive(this.city);
    this.limitApproach();
    this.city.world.step(this.city.events);
    this.impacts();
    this.city.resolveSupport(0);
    this.capture();
  }
}
