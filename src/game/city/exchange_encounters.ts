import { VoxelMat, type Vec3 } from '../../shared/v4_protocol.ts';
import { APEX_TUNING, applyKnockback } from '../../sim/v4/apex_movement.ts';
import type { V4Simulation } from '../../sim/v4/simulation.ts';
import type { V4PlayerRuntime } from '../../sim/v4/simulation_types.ts';
import { isGlass, voxelIndexX, voxelIndexY, voxelIndexZ } from '../../sim/v4/voxel_field.ts';
import { addScaledVec3, clamp, TICKS_PER_SECOND } from '../../sim/v4/vector_math.ts';
import { cabCircuit, hydrants, openings, point, street, tramCircuit, water } from '../../voxel/city_survey.ts';

type Reservation = { team: number; position: Vec3 };
export type EncounterWorld = Pick<V4Simulation, 'players' | 'combat' | 'field' | 'fracture' | 'traffic' | 'craters' | 'layout' | 'tick' | 'seed'>;
const distance = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const horizontal = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const raised = (p: Vec3, height: number): Vec3 => [p[0], p[1] + height, p[2]];
const directions = Array.from({ length: 8 }, (_, i): Vec3 => [Math.cos((i * Math.PI) / 4), 0, Math.sin((i * Math.PI) / 4)]);
const pads = openings.flatMap(({ x, z, horizontal, half }) =>
  [-1, 1].flatMap((sign) => [-3, 3].map((offset) => [x + (horizontal ? sign * half : offset), z + (horizontal ? offset : sign * half)]))
);
const lattice = Array.from({ length: 47 * 44 }, (_, i) => [4 + 4 * (i % 47), 4 + 4 * Math.floor(i / 47)]);
const candidates = [...pads, ...lattice].filter(([x, z]) => !water(x, z) && !tramCircuit.project(x, z) && !cabCircuit.project(x, z));
const normal = (value: number) => clamp(value, 0, 1);

/** All decisions read the same editable voxels as movement. Only the surveyed city installs this controller. */
export class ExchangeEncounters {
  private lastTraffic?: EncounterWorld['traffic'];
  private quietTicks = 0;
  private sightTicks = 0;
  private recent: Vec3[] = [];
  private deaths: { position: Vec3; tick: number }[] = [];
  readonly jets = hydrants.map(([x, z]) => ({
    position: point(x, Math.round(street(x) * 5) / 5, z),
    start: -1,
    inside: new Set<number>(),
    used: new Map<number, number>(),
  }));
  pulse: { tick: number; heading: number } | null = null;
  degradedReturns = 0;

  constructor(private readonly world: EncounterWorld) {}

  reset() {
    this.recent = [];
    this.deaths = [];
    this.pulse = null;
    this.quietTicks = this.sightTicks = this.degradedReturns = 0;
    for (const jet of this.jets) {
      jet.start = -1;
      jet.inside.clear();
      jet.used.clear();
    }
  }

  /** Glass and foliage are never credited as opaque spawn cover. */
  blocked(from: Vec3, to: Vec3) {
    const length = distance(from, to);
    if (length < 0.001) return false;
    const direction = to.map((v, i) => (v - from[i]) / length) as Vec3;
    let travelled = 0;
    while (travelled < length) {
      const hit = this.world.field.raycast(addScaledVec3(from, direction, travelled), direction, length - travelled);
      if (!hit) return false;
      if (!isGlass(hit.material) && hit.material !== VoxelMat.FoliageOlive && hit.material !== VoxelMat.FoliageDeep) return true;
      travelled += hit.distance + 0.12;
    }
    return false;
  }

  private screened(position: Vec3, enemies: Vec3[]) {
    const [x, y, z] = position;
    const targets: Vec3[] = [
      [x, y + 1.75, z],
      [x, y + 1, z],
      [x, y + 0.1, z],
      [x - 0.35, y + 1.35, z],
      [x + 0.35, y + 1.35, z],
      [x, y + 1.35, z - 0.35],
      [x, y + 1.35, z + 0.35],
    ];
    return enemies.every((eye) => targets.every((target) => this.blocked(eye, target)));
  }

  hasClearance([x, y, z]: Vec3) {
    for (let i = voxelIndexX(x - 0.39); i <= voxelIndexX(x + 0.39); i++)
      for (let k = voxelIndexZ(z - 0.39); k <= voxelIndexZ(z + 0.39); k++)
        for (let j = voxelIndexY(y + 0.02); j <= voxelIndexY(y + 1.99); j++) if (this.world.field.isSolidVoxel(i, j, k)) return false;
    return true;
  }

  /** Straight walkable exits, sampled over their whole run. */
  private exits(position: Vec3) {
    return directions.filter((direction) => {
      let last = position[1];
      for (let step = 0.6; step <= 5; step += 0.6) {
        const next = addScaledVec3(position, direction, step);
        next[1] = this.world.craters.groundHeightAt(next[0], next[2]);
        if (next[1] < 0 || Math.abs(next[1] - last) > 0.38 || !this.hasClearance(next)) return false;
        last = next[1];
      }
      return true;
    });
  }

  /** The simulation consumes the team's indexed spawn on this same tick. */
  private reserve(player: V4PlayerRuntime, reservations: Reservation[]) {
    const { players, layout, traffic, fracture, craters, tick, combat } = this.world;
    const enemies = players.filter((other) => other.alive && other.team !== player.team);
    const partner = players.find((other) => other.alive && other.team === player.team);
    const eyes = enemies.flatMap(({ mover }) =>
      [mover.position, addScaledVec3(mover.position, mover.velocity, 0.5)].flatMap((p) => [raised(p, 1.62), raised(p, 1.05)])
    );
    const ally = reservations.find((r) => r.team === player.team)?.position;
    const opposed = reservations.filter((r) => r.team !== player.team).map((r) => r.position);
    for (const p of opposed) eyes.push(raised(p, 1.62), raised(p, 1.05));
    for (const {
      portals: [first, second],
    } of players)
      if (first && second) {
        const a = addScaledVec3(first.center, first.normal, 0.25),
          b = addScaledVec3(second.center, second.normal, 0.25);
        if (eyes.some((eye) => !this.blocked(eye, a))) eyes.push(b);
        if (eyes.some((eye) => !this.blocked(eye, b))) eyes.push(a);
      }
    const hazards = [
      ...traffic.cabs,
      ...traffic.cableCars,
      ...combat.projectiles,
      ...combat.charges,
      ...fracture.islands.filter((i) => !i.settled).map((i) => ({ position: i.position, velocity: i.linearVelocity })),
    ];
    const warnings = fracture.collapseWarnings();
    const nearest = (position: Vec3) => Math.min(...enemies.map((e) => distance(e.mover.position, position)), ...opposed.map((p) => distance(p, position)));
    const options = candidates
      .map(([x, z], index) => {
        const p = point(x, 0, z);
        p[1] = craters.groundHeightAt(p[0], p[2]);
        const range = enemies.length || opposed.length ? nearest(p) : distance(p, point(96, 5.2, 88));
        return { index, p, range, error: Math.abs(range - 55) };
      })
      .filter(
        ({ p, range }) =>
          range >= 30 &&
          p[1] >= 2 &&
          horizontal(p, player.mover.position) > 4 &&
          (!partner || horizontal(p, partner.mover.position) > 3) &&
          !combat.vortices.some((v) => horizontal(v.center, p) < 11) &&
          !combat.airstrikes.some((a) => horizontal(a.position, p) < 14) &&
          !this.jets.some((j) => j.start >= 0 && tick - j.start < 144 && horizontal(p, j.position) < 2) &&
          !hazards.some((h) => [0, 0.5, 1, 1.5].some((t) => horizontal(p, addScaledVec3(h.position, h.velocity, t)) < 5)) &&
          !warnings.some((w) => horizontal(p, w.position) < 14)
      );
    const paired = (p: Vec3) => !ally || (horizontal(p, ally) >= 4 && horizontal(p, ally) <= 10 && Math.abs(p[1] - ally[1]) <= 1.2);
    options.sort((a, b) => Number(paired(b.p)) - Number(paired(a.p)) || a.error - b.error || a.index - b.index);
    let winner: Vec3 | undefined,
      best = -Infinity,
      eligible = 0;
    for (const { p, error } of options) {
      // Bound the expensive multi-ray pass once a dozen valid choices have been compared.
      if (winner && (eligible >= 12 || error > 10 || (paired(winner) && !paired(p)))) break;
      if (ally && horizontal(ally, p) < 4) continue;
      if (!this.hasClearance(p) || !this.screened(p, eyes)) continue;
      const exits = this.exits(p);
      if (!exits.some((a) => exits.some((b) => horizontal(a, b) * 4.8 >= 6))) continue;
      eligible++;
      const cover = directions.filter((d) => {
        const hit = this.world.field.raycast(raised(p, 1.2), d, 6);
        return hit && hit.distance >= 1 && !isGlass(hit.material);
      }).length;
      const height = enemies.length ? Math.min(...enemies.map((e) => Math.abs(p[1] - e.mover.position[1]))) : 0;
      const repeat = this.recent.some((other) => horizontal(p, other) < 4) || this.deaths.some((d) => tick - d.tick < 480 && horizontal(d.position, p) < 10);
      const score =
        32 * normal(1 - error / 20) +
        20 * normal(cover / 4) +
        16 * normal(exits.length / 3) +
        12 * normal(1 - height / 6) +
        20 * (partner ? normal(1 - Math.abs(horizontal(p, partner.mover.position) - 14) / 16) : 1) -
        (repeat ? 25 : 0);
      if (score > best) {
        winner = p;
        best = score;
      }
    }
    if (!winner) {
      this.degradedReturns++;
      winner = options.sort((a, b) => b.range - a.range).find(({ p }) => this.hasClearance(p) && this.exits(p).length >= 2)?.p;
    }
    if (!winner) return;
    const target = enemies.map((e) => e.mover.position).sort((a, b) => distance(a, winner!) - distance(b, winner!))[0] ?? point(96, 5.2, 88);
    const slot = players.slice(0, player.index).filter((other) => other.team === player.team).length;
    const spawns = layout.teamSpawns[player.team];
    spawns[(slot + player.stats.deaths) % spawns.length] = { position: winner, yaw: Math.atan2(winner[0] - target[0], winner[2] - target[2]) };
    reservations.push({ position: winner, team: player.team });
    this.recent = [winner, ...this.recent.slice(0, 1)];
  }

  private fountains() {
    const { tick, players, field } = this.world;
    for (const jet of this.jets) {
      const [x, y, z] = jet.position;
      if (jet.start < 0) {
        let intact = true;
        for (const dx of [-0.1, 0.1])
          for (const dz of [-0.1, 0.1]) for (const h of [0.3, 0.5, 0.7, 0.9, 1.1]) if (!field.isSolidAt(x + dx, y + h, z + dz)) intact = false;
        if (intact && [-0.3, 0.3].every((dx) => field.isSolidAt(x + dx, y + 0.7, z + 0.1))) continue;
        jet.start = tick;
      }
      if (tick - jet.start >= 144) continue;
      for (const player of players) {
        const { mover, index } = player;
        if (!player.alive || horizontal(mover.position, jet.position) > 0.9 || Math.abs(mover.position[1] - y) > 1.6) {
          jet.inside.delete(index);
          continue;
        }
        if (jet.inside.has(index) || tick - (jet.used.get(index) ?? -100) < 60) continue;
        jet.inside.add(index);
        jet.used.set(index, tick);
        const gravity = APEX_TUNING.gravity;
        applyKnockback(mover, [0, Math.sqrt(30 * gravity) + gravity / 120 - mover.velocity[1], 0]);
      }
    }
  }

  update(solo: boolean) {
    const { players, tick } = this.world;
    if (this.lastTraffic !== this.world.traffic) {
      this.reset();
      this.lastTraffic = this.world.traffic;
      if (solo) this.world.traffic.departureTick = tick + 4 * TICKS_PER_SECOND;
    }
    this.fountains();
    if (solo) return;
    const reservations: Reservation[] = [];
    for (const player of players) {
      if (player.respawnTicks === 1) this.reserve(player, reservations);
      if (player.spawnProtectionTicks && (player.lastInput.fire || player.lastInput.breachCharge)) player.spawnProtectionTicks = 0;
    }
    if (players.some((p) => !p.alive || p.pickerOpen || p.spawnProtectionTicks > 0)) return;
    const pairs = players.flatMap((a) => players.filter((b) => a.team < b.team).map((b) => [a, b]));
    const visible = pairs.some(([a, b]) => !this.blocked(raised(a.mover.position, 1.62), raised(b.mover.position, 1.62)));
    this.sightTicks = visible ? this.sightTicks + 1 : 0;
    if (this.sightTicks >= 12 || players.some((p) => p.lastDamagedTick === tick - 1 && p.lastDamager >= 0 && p.lastDamager !== p.index)) {
      this.pulse = null;
      this.quietTicks = 0;
      return;
    }
    if (++this.quietTicks < 10 * TICKS_PER_SECOND) return;
    const origin = players[0].mover.position;
    const nearest = players
      .filter((p) => p.team !== players[0].team)
      .sort((a, b) => horizontal(a.mover.position, origin) - horizontal(b.mover.position, origin))[0];
    if (!nearest || horizontal(nearest.mover.position, origin) <= 35) return;
    const exits = this.exits(origin).sort(
      (a, b) => horizontal(addScaledVec3(origin, a, 5), nearest.mover.position) - horizontal(addScaledVec3(origin, b, 5), nearest.mover.position)
    );
    if (!exits.length) return;
    this.pulse = { tick, heading: Math.atan2(-exits[0][0], -exits[0][2]) };
    this.quietTicks = 0;
  }

  recordDeath(position: Vec3) {
    this.deaths = [{ position: [...position], tick: this.world.tick }, ...this.deaths.slice(0, 7)];
    this.pulse = null;
    this.quietTicks = this.sightTicks = 0;
  }
}
