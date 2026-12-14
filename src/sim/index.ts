import R from '@dimforge/rapier3d-compat';
import type {
  BodyDescriptor,
  BodyTransform,
  ObjectiveState,
  PlayerInputState,
  RenderSnapshot,
  Vec3,
} from '../shared/contracts.ts';
import { STEP, clamp, interpolateRotation, mix, subtract } from './math.ts';
import { DEFAULT_INPUT } from './player.ts';
import { Simulation, type SimulationTelemetry } from './simulation.ts';

export { DEFAULT_INPUT, STEP };
export type { SimulationTelemetry };
export type { BodyDescriptor, PlayerInputState, RenderSnapshot } from '../shared/contracts.ts';

let initialization: Promise<void> | undefined;

// Camera keyframes are independent of physics. All actions use the same rays,
// cooldowns, collisions, and forces as interactive play. The 15 s showcase runs
// in four acts; each held pair of keyframes is a stationary aim for a shot.
const shots: [number, Vec3, Vec3][] = [
  // Act I: rocket salvo and fuel tanker chain bring the Meridian down into the street.
  [0, [2, 8, 32], [-13, 1.4, -5.5]],
  [12, [2, 8, 32], [-13, 1.4, -5.5]],
  [34, [-2, 7.5, 30], [-18, 1.4, -5.5]],
  [46, [-2, 7.5, 30], [-18, 1.4, -5.5]],
  [66, [-6, 3, 24], [2.9, 0, 14.35]],
  [80, [-6, 3, 24], [2.9, 0, 14.35]],
  [100, [-1, 6, 26], [0.5, 0, 6.8]],
  [114, [-1, 6, 26], [0.5, 0, 6.8]],
  [150, [-5, 9, 30], [-12, 7, -2]],
  [196, [-2, 11, 31], [-4, 5, 0]],
  // Act II: the Money Train runs the viaduct and the north pier goes under it.
  [208, [6, 7, 26], [23, 2.85, 5]],
  [222, [6, 7, 26], [23, 2.85, 5]],
  [246, [4, 9, 23], [16, 8, -3]],
  [300, [-1, 12, 27], [12, 9, -7]],
  [380, [-4, 9, 27], [8, 4, -4]],
  [455, [-6, 6, 24], [1, 1, 3]],
  // Act III: the singularity lifts the street into a ring and flings it; the winch rips out a viaduct pier.
  [500, [-6, 6, 24], [1, 1, 3]],
  [560, [-5, 6, 23], [13, 3, -7]],
  [580, [-5, 6, 23], [13, 3, -7]],
  [606, [6, 4.5, 19], [23, 2.85, 25]],
  [614, [6, 4.5, 19], [23, 2.85, 25]],
  [626, [6, 4.5, 19], [11, 0, 14]],
  [634, [6, 4.5, 19], [11, 0, 14]],
  [680, [2, 7, 26], [17, 3, 16]],
  // Act IV: an orbital rod into the Relay stub, then a slow pull back over the settling block.
  [698, [-2, 13, 30], [13, 0.5, -8]],
  [708, [-2, 13, 30], [13, 0.5, -8]],
  [780, [-4, 12, 32], [8, 3, -6]],
  [900, [0, 16, 40], [0, 3, -6]],
];

const acts: [number, string, string][] = [
  [0, 'Act I · Meridian Falls', 'Rocket salvo, fuel tanker chain'],
  [210, 'Act II · Money Train', 'North Pier goes under the train'],
  [470, 'Act III · Singularity', 'Lift the street, fling it, rip out a pier'],
  [690, 'Act IV · Orbital Strike', 'Kinetic rod from orbit'],
];

function benchInput(tick: number) {
  const index = shots.findIndex(([time]) => time > tick);
  const [start, from, focus] = shots[index < 0 ? shots.length - 2 : Math.max(0, index - 1)];
  const [end, to, target] = shots[index < 0 ? shots.length - 1 : Math.max(1, index)];
  const fraction = clamp((tick - start) / (end - start));
  const ease = fraction * fraction * (3 - 2 * fraction);
  const position = mix(from, to, ease);
  const [x, y, z] = subtract(mix(focus, target, ease), position);
  const input: PlayerInputState = {
    ...DEFAULT_INPUT,
    yaw: Math.atan2(-x, -z),
    pitch: Math.atan2(y, Math.hypot(x, z)),
    triggerTrain: tick === 210,
    primaryJustPressed: [6, 40, 74, 108, 216, 481, 610, 630, 704].includes(tick),
    primaryDown: tick >= 481 && tick < 578,
    selectedTool: tick < 470 ? 'rocket' : tick < 600 ? 'vortex' : tick < 690 ? 'winch' : 'strike',
  };
  return { position, input };
}

export class RumbleSim {
  private simulation: Simulation;
  private accumulator = 0;
  private pending?: PlayerInputState;
  private disposed = false;

  static async create(seed = 42) {
    await (initialization ??= R.init());
    return new RumbleSim(seed);
  }

  /** Use create() unless Rapier has already been initialized by the caller. */
  constructor(seed = 42) {
    this.simulation = new Simulation(seed);
  }

  get tick() {
    return this.simulation.tick;
  }
  get alpha() {
    return clamp(this.accumulator / STEP);
  }
  get seed() {
    return this.simulation.telemetry.seed;
  }

  getBodyDescriptors(): BodyDescriptor[] {
    return this.simulation.city.parts.map((part) => part.descriptor);
  }

  getTelemetry(): SimulationTelemetry {
    return { ...this.simulation.telemetry };
  }

  setMode(mode: ObjectiveState['mode']) {
    const labels: Record<ObjectiveState['mode'], [string, string]> = {
      sandbox: ['Rumble', 'Bring down the skyline'],
      meridian_heist: ['Meridian Heist', 'Get the gold safe onto the street'],
      money_train: ['Money Train', 'Launch the train and break the north pier'],
      pvp_room: ['Rumble Live', 'Compete for the block'],
      explore: ['SF Explore', 'California St Hill -> Transamerica Plaza'],
      deathmatch_1v1: ['1v1 Deathmatch', 'First to 5 KOs'],
      deathmatch_2v2: ['2v2 Deathmatch', 'First team to 8 KOs'],
    };
    const [title, subtitle] = labels[mode];
    Object.assign(this.simulation.objective, { mode, title, subtitle });
  }

  reset(seed = this.seed) {
    const mode = this.simulation.objective.mode;
    this.dispose();
    this.simulation = new Simulation(seed);
    this.setMode(mode);
    this.accumulator = 0;
    this.pending = undefined;
    this.disposed = false;
  }

  dispose() {
    if (!this.disposed) this.simulation.dispose();
    this.disposed = true;
  }

  /** Exactly one fixed tick, for authoritative input logs. */
  step(input: PlayerInputState = DEFAULT_INPUT) {
    if (input.triggerReset) this.reset();
    else this.simulation.step(input);
  }

  /** Real elapsed seconds. Latch click edges across high-refresh frames with no tick. */
  advance(deltaSec: number, input: PlayerInputState = DEFAULT_INPUT): number {
    if (input.triggerReset) {
      this.reset();
      return 0;
    }
    const current = { ...input };
    if (this.pending) {
      for (const key of [
        'primaryJustPressed',
        'secondaryJustPressed',
        'triggerTrain',
        'triggerDemolition',
        'jump',
      ] as const) {
        current[key] ||= this.pending[key];
      }
    }
    this.pending = current;
    let elapsed = clamp(deltaSec, 0, 0.25);
    while (elapsed > 1e-10) {
      const pause = Math.min(elapsed, this.simulation.hitstop);
      elapsed -= pause;
      this.simulation.hitstop -= pause;
      const scale = this.simulation.slowMoScale;
      const consumed = Math.min(elapsed, (STEP - this.accumulator) / scale);
      this.accumulator += consumed * scale;
      elapsed -= consumed;
      if (this.accumulator < STEP - 1e-10) break;
      this.accumulator = 0;
      this.simulation.step(current);
      this.pending = undefined;
      current.triggerTrain =
        current.triggerDemolition =
        current.primaryJustPressed =
        current.secondaryJustPressed =
          false;
    }
    return this.alpha;
  }

  runScriptedBenchStep(tick = this.tick) {
    const { position, input } = benchInput(tick);
    const act = acts.find(([start]) => start === tick);
    if (act) Object.assign(this.simulation.objective, { title: act[1], subtitle: act[2] });
    this.simulation.step(input, position);
  }

  /** Audio and smoke are consumed once, even if several frames share a tick. */
  getSnapshot(alpha = this.alpha): RenderSnapshot {
    const sim = this.simulation;
    const t = clamp(alpha);
    const bodies: BodyTransform[] = [];
    for (const part of sim.city.parts) {
      if (part.descriptor.kind === 'projectile' && !sim.projectiles.has(part)) continue;
      const { id, pos, rot, linVel, sleeping, detached, stressRatio, previous } = part;
      bodies.push({
        id,
        pos: previous.pos === pos ? pos : mix(previous.pos, pos, t),
        rot: previous.rot === rot ? rot : interpolateRotation(previous.rot, rot, t),
        linVel,
        sleeping,
        detached,
        stressRatio,
      });
    }
    const audioEvents = sim.audio,
      smokeCarves = sim.smoke;
    sim.audio = [];
    sim.smoke = [];
    return {
      tick: sim.tick,
      simTimeSec: sim.tick * STEP,
      alpha: t,
      cameraPos: mix(sim.player.previous, sim.player.camera, t),
      cameraYaw: sim.player.yaw,
      cameraPitch: sim.player.pitch,
      cameraKick: sim.player.kick,
      hitstopRemainingSec: sim.hitstop,
      slowMoScale: sim.slowMoScale,
      activeTool: sim.activeTool,
      tools: sim.tools.map((tool) => ({ ...tool })),
      objective: { ...sim.objective },
      bodies,
      winches: sim.cables.map((cable) => ({ ...cable.state })),
      vortex: { ...sim.vortex },
      smokeCarves,
      audioEvents,
    };
  }

  getStateHash(): string {
    const sim = this.simulation;
    // Include angular velocities, joint impulses and sleeping islands from WASM.
    // Presentation state (interpolation, audio and smoke queues) is excluded.
    const state = JSON.stringify([
      this.seed,
      sim.tick,
      sim.city.randomState,
      sim.activeTool,
      sim.tools,
      sim.player.camera,
      sim.player.yaw,
      sim.player.pitch,
      sim.player.recoil,
      sim.objective,
      sim.city.parts.map((part) => [part.detached, part.damage, part.stressRatio, part.quietTicks]),
      sim.city.stories.map((story) => [story.tilt, story.overload]),
      sim.vortex,
      sim.held?.id,
      sim.cables.map((cable) => [cable.a.part.id, cable.b.part.id, cable.state, cable.rest]),
      [...sim.fuses].map(([part, due]) => [part.id, due]),
      [...sim.projectiles].map(([part, start]) => [part.id, start]),
    ]);
    let hash = 2166136261;
    for (let index = 0; index < state.length; index++) hash = Math.imul(hash ^ state.charCodeAt(index), 16777619);
    for (const byte of sim.city.world.takeSnapshot()) hash = Math.imul(hash ^ byte, 16777619);
    return (hash >>> 0).toString(16).padStart(8, '0');
  }
}
