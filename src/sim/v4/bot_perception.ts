/**
 * What a bot may know: sight, hearing and memory, never the true state of an unseen player.
 *
 * Sight is a 110 degree horizontal cone within the tier's range, confirmed by two voxel rays (eye to
 * head, eye to chest). Sounds (shots, blasts, grapple latches, hard landings, being hit) set a
 * last-known position with a deterministic error. A sighting decays to last-known after 6 s and is
 * forgotten after 15 s (Quake III "should in no event cheat"; Halo 2 perception props).
 */
import { bodyCenter, eyePosition } from './apex_movement.ts';
import type { Projectile } from './combat_weapons.ts';
import { hashUnit3, type StateHasher } from './deterministic_random.ts';
import type { CombatEvent, V4PlayerRuntime, V4SimEvent } from './simulation_types.ts';
import type { Vec3 } from '../../shared/v4_protocol.ts';
import { angleDifference, copyVec3, distanceVec3, lengthVec3, scaleVec3, subtractVec3 } from './vector_math.ts';
import type { BotWorld } from './botAi.ts';
import type { BotTier } from './bot_policy.ts';

export const PERCEPTION_TUNING = {
  fovHalfAngleRad: (55 * Math.PI) / 180,
  /** Targets between 40 and 55 degrees off the view get extra reaction time. */
  peripheralFromRad: (40 * Math.PI) / 180,
  peripheralReactionSec: 0.12,
  /** Unseen this long, a sighting is only a last-known position. */
  seenDecaySec: 6,
  forgetSec: 15,
  /** Siege may only use a sighting this fresh. */
  siegeMemorySec: 8,
  /** A target lost for less than this is still being tracked: no fresh reaction. */
  trackingGraceSec: 0.4,
  hearing: {
    weaponFiredM: 45,
    weaponFiredErrorM: 2.5,
    explosionM: 70,
    explosionErrorM: 3,
    movementM: 15,
    movementErrorM: 1.5,
    damageErrorM: 2,
    chargeM: 20,
    chargeErrorM: 2,
  },
  /** Aim reads positions this many ticks late (100 ms perceptual latency). */
  latencyTicks: 6,
  ringTicks: 30,
  /** Displacement samples for "has the enemy stayed put", every 0.5 s over 3 s. */
  staticSampleTicks: 30,
  staticSamples: 6,
  staticRadiusM: 2,
} as const;

const T = PERCEPTION_TUNING;
const RING = T.ringTicks;

export interface EnemyMemory {
  readonly index: number;
  visible: boolean;
  /** First tick of the current sighting after a gap longer than the tracking grace. */
  acquisitionTick: number;
  /** The sighting began in the peripheral band. */
  peripheral: boolean;
  lastSeenTick: number;
  lastSeenPos: Vec3;
  lastSeenEye: Vec3;
  lastSeenVel: Vec3;
  lastSeenYaw: number;
  lastKnownTick: number;
  lastKnownPos: Vec3;
  lastKnownError: number;
  /** Perceived body centres, indexed by tick % ring size; frozen while unseen. */
  readonly ring: Float64Array;
  /** Last-known positions every half second, for "has not moved in 3 s". */
  readonly staticRing: Float64Array;
  staticCount: number;
}

function createMemory(index: number): EnemyMemory {
  return {
    index,
    visible: false,
    acquisitionTick: -1,
    peripheral: false,
    lastSeenTick: -1,
    lastSeenPos: [0, 0, 0],
    lastSeenEye: [0, 0, 0],
    lastSeenVel: [0, 0, 0],
    lastSeenYaw: 0,
    lastKnownTick: -1,
    lastKnownPos: [0, 0, 0],
    lastKnownError: 0,
    ring: new Float64Array(RING * 3),
    staticRing: new Float64Array(T.staticSamples * 3),
    staticCount: 0,
  };
}

const yawTo = (from: Vec3, to: Vec3) => Math.atan2(-(to[0] - from[0]), -(to[2] - from[2]));

export class BotPerception {
  readonly memories: EnemyMemory[] = [];
  /** Where the last hit came from: the bot snaps its view there (a human flinch-turn). */
  damageSource: Vec3 | null = null;
  damageTick = -1;
  shieldBrokenTick = -1;
  /** Tick each enemy projectile first entered the view cone. */
  private readonly projectileSeen = new Map<number, number>();

  constructor(
    private readonly world: BotWorld,
    readonly index: number
  ) {}

  memory(index: number) {
    let memory = this.memories[index];
    if (!memory) memory = this.memories[index] = createMemory(index);
    return memory;
  }

  reset() {
    this.memories.length = 0;
    this.projectileSeen.clear();
    this.damageSource = null;
    this.damageTick = this.shieldBrokenTick = -1;
  }

  private random(a: number, salt: number) {
    return hashUnit3(this.index * 977 + a, this.world.tick, salt, this.world.seed);
  }

  /** A deterministic point within `error` of `position`. */
  private blur(position: Vec3, error: number, salt: number): Vec3 {
    const angle = this.random(salt, 61) * Math.PI * 2;
    const radius = error * Math.sqrt(this.random(salt, 67));
    return [position[0] + Math.cos(angle) * radius, position[1], position[2] + Math.sin(angle) * radius];
  }

  private noteSound(enemy: number, position: Vec3, error: number, salt: number) {
    const memory = this.memory(enemy);
    // A sound never overrides a live sighting.
    if (memory.visible) return;
    memory.lastKnownPos = this.blur(position, error, salt);
    memory.lastKnownTick = this.world.tick;
    memory.lastKnownError = error;
  }

  /** Sight cone and two voxel rays. Returns the angle off the view, or -1 when not visible. */
  private sightAngle(eye: Vec3, viewYaw: number, other: V4PlayerRuntime, rangeM: number) {
    const chest = bodyCenter(other.mover);
    const distance = distanceVec3(eye, chest);
    if (distance > rangeM) return -1;
    const off = Math.abs(angleDifference(viewYaw, yawTo(eye, chest)));
    if (off > T.fovHalfAngleRad && distance > 1.2) return -1;
    const head = eyePosition(other.mover);
    if (this.clear(eye, head) || this.clear(eye, chest)) return off;
    return -1;
  }

  clear(from: Vec3, to: Vec3) {
    const offset = subtractVec3(to, from);
    const distance = lengthVec3(offset);
    return distance < 0.8 || this.world.field.raycast(from, scaleVec3(offset, 1 / distance), distance - 0.35) === null;
  }

  /** Once per tick, before deciding: refresh sight and memory. */
  update(self: V4PlayerRuntime, viewYaw: number, tier: BotTier) {
    const tick = this.world.tick;
    const eye = eyePosition(self.mover);
    const slot = tick % RING;
    for (const other of this.world.players) {
      if (!this.world.isEnemy(this.index, other.index)) continue;
      const memory = this.memory(other.index);
      const wasVisible = memory.visible;
      const angle = other.alive && self.alive ? this.sightAngle(eye, viewYaw, other, tier.sightRangeM) : -1;
      memory.visible = angle >= 0;
      if (memory.visible) {
        const chest = bodyCenter(other.mover);
        if (!wasVisible && (memory.lastSeenTick < 0 || tick - memory.lastSeenTick > T.trackingGraceSec * 60)) {
          memory.acquisitionTick = tick;
          memory.peripheral = angle > T.peripheralFromRad;
          // A fresh sighting starts the perceptual ring at the first seen position.
          for (let index = 0; index < RING; index++) memory.ring.set(chest, index * 3);
        }
        memory.lastSeenTick = memory.lastKnownTick = tick;
        memory.lastSeenPos = copyVec3(other.mover.position);
        memory.lastSeenEye = eyePosition(other.mover);
        memory.lastSeenVel = copyVec3(other.mover.velocity);
        memory.lastSeenYaw = other.mover.yaw;
        memory.lastKnownPos = copyVec3(other.mover.position);
        memory.lastKnownError = 0;
        memory.ring.set(chest, slot * 3);
      } else {
        // Frozen: the ring repeats the last perceived position.
        const previous = ((tick - 1) % RING + RING) % RING;
        memory.ring.copyWithin(slot * 3, previous * 3, previous * 3 + 3);
        if (memory.lastKnownTick >= 0 && tick - memory.lastKnownTick > T.forgetSec * 60) {
          memory.lastKnownTick = -1;
          memory.lastSeenTick = -1;
          memory.staticCount = 0;
        }
      }
      if (tick % T.staticSampleTicks === 0) {
        if (memory.lastKnownTick >= 0) {
          memory.staticRing.copyWithin(3, 0, (T.staticSamples - 1) * 3);
          memory.staticRing.set(memory.lastKnownPos, 0);
          memory.staticCount = Math.min(T.staticSamples, memory.staticCount + 1);
        } else memory.staticCount = 0;
      }
    }
    this.noticeProjectiles(eye, viewYaw);
  }

  private noticeProjectiles(eye: Vec3, viewYaw: number) {
    const tick = this.world.tick;
    for (const projectile of this.world.combat.projectiles) {
      if (!this.world.isEnemy(this.index, projectile.owner) || this.projectileSeen.has(projectile.id)) continue;
      const off = Math.abs(angleDifference(viewYaw, yawTo(eye, projectile.position)));
      if (off <= T.fovHalfAngleRad && distanceVec3(eye, projectile.position) < 80) this.projectileSeen.set(projectile.id, tick);
    }
    if (tick % 120 === 0 && this.projectileSeen.size > 0) {
      const live = new Set(this.world.combat.projectiles.map((projectile) => projectile.id));
      for (const id of [...this.projectileSeen.keys()]) if (!live.has(id)) this.projectileSeen.delete(id);
    }
  }

  /** A projectile the bot has watched for at least `reactionSec`. */
  projectileNoticed(projectile: Projectile, reactionSec: number) {
    const seen = this.projectileSeen.get(projectile.id);
    return seen !== undefined && this.world.tick - seen >= Math.round(reactionSec * 60);
  }

  /** Hearing. Called for every simulation event as it happens. */
  observe(event: V4SimEvent, self: V4PlayerRuntime) {
    const combat = event as CombatEvent;
    const H = T.hearing;
    const position = self.mover.position;
    switch (combat.kind) {
      case 'weapon_fired':
        if (this.world.isEnemy(this.index, combat.player) && distanceVec3(combat.origin, position) <= H.weaponFiredM) this.noteSound(combat.player, combat.origin, H.weaponFiredErrorM, 1);
        return;
      case 'explosion':
        if (this.world.isEnemy(this.index, combat.owner) && distanceVec3(combat.position, position) <= H.explosionM) {
          // The blast is where the shell landed, not where the shooter stands: only a weak lead.
          const memory = this.memory(combat.owner);
          if (memory.lastKnownTick < 0 || this.world.tick - memory.lastKnownTick > 180) this.noteSound(combat.owner, combat.position, H.explosionErrorM, 2);
        }
        return;
      case 'movement': {
        if (combat.action !== 'grapple_latch' && combat.action !== 'land') return;
        if (!this.world.isEnemy(this.index, combat.player)) return;
        const mover = this.world.players[combat.player]?.mover;
        if (mover && distanceVec3(mover.position, position) <= H.movementM) this.noteSound(combat.player, mover.position, H.movementErrorM, 3);
        return;
      }
      case 'c4':
        if (combat.event === 'thrown' && this.world.isEnemy(this.index, combat.player) && distanceVec3(combat.position, position) <= H.chargeM) this.noteSound(combat.player, combat.position, H.chargeErrorM, 4);
        return;
      case 'damage': {
        if (combat.victim !== this.index) return;
        if (combat.shieldBroken) this.shieldBrokenTick = this.world.tick;
        this.damageTick = this.world.tick;
        if (!this.world.isEnemy(this.index, combat.attacker)) return;
        const attacker = this.world.players[combat.attacker];
        if (!attacker) return;
        this.noteSound(combat.attacker, attacker.mover.position, H.damageErrorM, 5);
        this.damageSource = this.memory(combat.attacker).visible ? copyVec3(attacker.mover.position) : copyVec3(this.memory(combat.attacker).lastKnownPos);
        return;
      }
      case 'ko': {
        const memory = this.memories[combat.victim];
        if (memory && this.world.isEnemy(this.index, combat.victim)) {
          memory.visible = false;
          memory.lastSeenTick = memory.lastKnownTick = -1;
          memory.staticCount = 0;
        }
        return;
      }
      default:
        return;
    }
  }

  /** Perceived body centre `ticksBack` ticks before the latency-delayed sample. */
  perceived(memory: EnemyMemory, ticksBack = 0): Vec3 {
    const tick = this.world.tick - T.latencyTicks - ticksBack;
    const slot = ((tick % RING) + RING) % RING;
    return [memory.ring[slot * 3], memory.ring[slot * 3 + 1], memory.ring[slot * 3 + 2]];
  }

  /** Perceived velocity from the delayed ring, never the true velocity. */
  perceivedVelocity(memory: EnemyMemory): Vec3 {
    const now = this.perceived(memory, 0);
    const before = this.perceived(memory, 6);
    return scaleVec3(subtractVec3(now, before), 10);
  }

  secondsSinceSeen(memory: EnemyMemory) {
    return memory.lastSeenTick < 0 ? Infinity : (this.world.tick - memory.lastSeenTick) / 60;
  }

  secondsSinceKnown(memory: EnemyMemory) {
    return memory.lastKnownTick < 0 ? Infinity : (this.world.tick - memory.lastKnownTick) / 60;
  }

  /** Has stayed within 2 m for the last 3 s of what the bot knows. */
  isStatic(memory: EnemyMemory) {
    if (memory.staticCount < T.staticSamples) return false;
    const ring = memory.staticRing;
    for (let index = 1; index < T.staticSamples; index++) {
      const dx = ring[index * 3] - ring[0],
        dz = ring[index * 3 + 2] - ring[2];
      if (Math.hypot(dx, dz) > T.staticRadiusM) return false;
    }
    return true;
  }

  /** Best enemy to act on: someone in sight, else the freshest sighting, else the freshest sound. */
  pickTarget(self: V4PlayerRuntime, current: number): EnemyMemory | null {
    let best: EnemyMemory | null = null,
      bestScore = -Infinity;
    for (const memory of this.memories) {
      if (!memory || memory.lastKnownTick < 0) continue;
      const other = this.world.players[memory.index];
      if (!other?.alive) continue;
      const distance = distanceVec3(memory.lastKnownPos, self.mover.position);
      let score = memory.visible ? 1000 - distance : 500 - this.secondsSinceKnown(memory) * 20 - distance * 0.5;
      if (memory.index === current) score += 15;
      if (score > bestScore) {
        bestScore = score;
        best = memory;
      }
    }
    return best;
  }

  hashInto(hasher: StateHasher) {
    hasher.addInteger(this.memories.length);
    for (const memory of this.memories) {
      if (!memory) {
        hasher.addInteger(-1);
        continue;
      }
      hasher.addBoolean(memory.visible);
      hasher.addInteger(memory.acquisitionTick);
      hasher.addInteger(memory.lastSeenTick);
      hasher.addInteger(memory.lastKnownTick);
      hasher.addVec3(memory.lastKnownPos);
      hasher.addVec3(memory.lastSeenPos);
      hasher.addInteger(memory.staticCount);
      for (let index = 0; index < memory.ring.length; index += 7) hasher.addNumber(memory.ring[index]);
    }
    hasher.addInteger(this.damageTick);
    hasher.addInteger(this.shieldBrokenTick);
    hasher.addInteger(this.projectileSeen.size);
  }
}
