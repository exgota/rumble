/**
 * Keeps the drawn city in step with what the simulation destroys: fireballs, dust, loose rubble,
 * collapsing slabs and the voxels they leave behind.
 */
import type { RumbleV4Renderer } from '../../render/v4/renderer';
import type { V4SimEvent } from '../../sim/v4';
import type { Quat, Vec3 } from '../../shared/v4_protocol';
import type { FragmentPose } from '../../voxel/structural_damage';
import type { SharedVoxelStore } from '../city/shared_voxel_store';
import { materialCue } from './audio/surfaces';
import type { GameSound } from './sound';
import type { CityPresenter } from './city_presenter';

const RUBBLE_PIECES_PER_FRAME = 260;
const BLAST_MEMORY_SECONDS = 0.5;
/** Chips this close to a bullet or cutter impact fly back out of the hole toward the shooter. */
const IMPACT_REACH_M = 0.45;

export class WorldEffects {
  private blasts: { position: Vec3; radius: number; age: number }[] = [];
  private impacts: { position: Vec3; back: Vec3; age: number }[] = [];
  private readonly trails = new Map<number, Vec3>();
  /** Explosions drawn since boot, for verification. */
  explosions = 0;

  constructor(
    private readonly renderer: RumbleV4Renderer,
    private readonly store: SharedVoxelStore,
    private readonly presenter: CityPresenter,
    private readonly sound: GameSound
  ) {}

  handle(event: V4SimEvent) {
    switch (event.kind) {
      case 'explosion': {
        this.explosions++;
        const seed = (event.tick * 31 + this.explosions * 7) >>> 0;
        this.renderer.spawnExplosion(event.position, event.radius, { seed, lifetime: 4 });
        this.renderer.spawnDust(event.position, event.radius * 1.15, { seed: seed + 1, density: 0.1, lifetime: 8 });
        this.blasts.push({ position: event.position, radius: event.radius, age: 0 });
        return;
      }
      case 'island_detached':
        // Fine facade pieces lose their support along with the slab.
        this.store.settle();
        this.presenter.addIsland(event.island);
        return;
      case 'island_settled':
      case 'island_removed':
        this.presenter.removeIsland(event.islandId);
        return;
      case 'map_reset':
        this.clear();
    }
  }

  /** A round or cut struck a surface at `position`; `back` points out of it toward the shooter. */
  impact(position: Vec3, back: Vec3) {
    const length = Math.hypot(back[0], back[1], back[2]) || 1;
    this.impacts.push({ position, back: [back[0] / length, back[1] / length, back[2] / length], age: 0 });
  }

  /** Rounds in flight tunnel through hanging smoke and dust. */
  carveTrails(projectiles: readonly { id: number; position: Vec3 }[]) {
    const present = new Set<number>();
    for (const round of projectiles) {
      present.add(round.id);
      const previous = this.trails.get(round.id);
      if (previous) this.renderer.carveSmoke(previous, round.position, 0.4, 1);
      this.trails.set(round.id, [...round.position]);
    }
    for (const id of this.trails.keys()) if (!present.has(id)) this.trails.delete(id);
  }

  /** Publish this frame's removed cells as rubble and re-mesh what changed. */
  update(seconds: number) {
    this.blasts = this.blasts.filter((blast) => (blast.age += seconds) < BLAST_MEMORY_SECONDS);
    this.impacts = this.impacts.filter((impact) => (impact.age += seconds) < BLAST_MEMORY_SECONDS);
    const samples = this.store.removedSamples;
    this.store.removedSamples = [];
    if (samples.length) {
      const stride = Math.max(1, samples.length / RUBBLE_PIECES_PER_FRAME);
      const fragments: FragmentPose[] = [];
      const heard = new Set<number>();
      for (let index = 0; index < samples.length; index += stride) {
        const { position, material } = samples[Math.floor(index)];
        if (!heard.has(material)) this.sound.play(materialCue(material), position, 0.81);
        heard.add(material);
        fragments.push(this.fragment(position, material));
      }
      this.renderer.spawnFragments(fragments);
    }
    this.publish();
  }

  private fragment(position: Vec3, material: number): FragmentPose {
    const impact = this.impacts.find(
      (candidate) => Math.hypot(position[0] - candidate.position[0], position[1] - candidate.position[1], position[2] - candidate.position[2]) < IMPACT_REACH_M
    );
    if (impact) {
      // Chips spray out of the hole in a cone round the line back to the shooter.
      const speed = 2.5 + Math.random() * 3.5;
      const velocity: Vec3 = [
        impact.back[0] * speed + (Math.random() - 0.5) * 2.4,
        impact.back[1] * speed + Math.random() * 1.8,
        impact.back[2] * speed + (Math.random() - 0.5) * 2.4,
      ];
      const turn = Math.random() * Math.PI;
      const rotation: Quat = [Math.sin(turn) * 0.577, Math.sin(turn) * 0.577, Math.sin(turn) * 0.577, Math.cos(turn)];
      return { position, velocity, rotation, size: 0.04 + Math.random() ** 2 * 0.07, material, resting: false, life: 3 + Math.random() * 3 };
    }
    const blast = this.blasts.find(
      (candidate) => Math.hypot(position[0] - candidate.position[0], position[1] - candidate.position[1], position[2] - candidate.position[2]) < candidate.radius + 1.5
    );
    let velocity: Vec3 = [Math.random() - 0.5, -0.5, Math.random() - 0.5];
    if (blast) {
      const away = [position[0] - blast.position[0], position[1] - blast.position[1] + blast.radius * 0.6, position[2] - blast.position[2]];
      const speed = (4 + Math.random() * 6) / (Math.hypot(...away) || 1);
      velocity = [away[0] * speed + Math.random() * 2 - 1, away[1] * speed + Math.random() * 3, away[2] * speed + Math.random() * 2 - 1];
    }
    const turn = Math.random() * Math.PI;
    const rotation: Quat = [Math.sin(turn) * 0.577, Math.sin(turn) * 0.577, Math.sin(turn) * 0.577, Math.cos(turn)];
    return { position, velocity, rotation, size: 0.06 + Math.random() ** 2 * 0.12, material, resting: false, life: 5 + Math.random() * 5 };
  }

  /** Re-mesh edited voxels and fine architecture. */
  publish() {
    if (this.store.changedDetails.size) {
      this.renderer.syncArchitecturalDetails([...this.store.changedDetails]);
      this.store.changedDetails.clear();
    }
    this.renderer.syncWorld();
  }

  clear() {
    this.presenter.reset();
    this.renderer.clearDebris();
    this.renderer.clearExplosions();
    this.blasts = [];
    this.impacts = [];
    this.trails.clear();
  }
}
