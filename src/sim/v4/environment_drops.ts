import type { Vec3 } from '../../shared/v4_protocol.ts';
import type { CombatHost } from './combat_weapons.ts';
import type { StateHasher } from './deterministic_random.ts';
import type { VoxelIsland } from './fracture.ts';
import { BAY_WATER_SURFACE_Y } from './terrain.ts';
import { clamp, distanceVec3 } from './vector_math.ts';

export function trolleyZ(tick: number) {
  const phase = (tick % 720) / 180;
  return -12 + 24.8 * clamp(Math.min(phase - 1, 4 - phase), 0, 1);
}

const FALL_HEIGHT = 7.2 - 2.8;
const FALL_SECONDS = Math.sqrt(2 * FALL_HEIGHT / 9.81);
export const CRANE_SPEED = 9.81 * FALL_SECONDS;
export function overPier(z: number) { return z <= -9.6 || z >= 10.4; }

/** Rail and free fall are analytic up to first contact. Debris must not deflect the
 * shot differently for two peers before the portal or deck impact is resolved. */
export class GantryCrane {
  armed = true;
  shackleHp = 40;
  releaseTick = -1;
  rearmTick = -1;
  owner = -1;
  landed = false;
  waterLoad = -1;
  onRelease?: (tick: number, owner: number) => void;

  constructor(readonly host: CombatHost) {}

  get tick() { return this.host.liveTick; }
  get enabled() { return !!this.host.layout.canisterRacks; }
  get shackle(): Vec3 { return [80, 8.72, trolleyZ(this.tick)]; }

  pose() {
    if (!this.enabled) return null;
    const remaining = this.rearmTick - this.tick;
    if (this.landed && remaining > 120) return null;
    const falling = !this.armed && !this.landed;
    const seconds = clamp((this.tick - this.releaseTick - 21) / 60, 0, FALL_SECONDS);
    const z = trolleyZ(falling ? this.releaseTick : this.tick);
    const y = 7.8 + (falling ? -4.905 * seconds * seconds : this.armed ? 0 : 1.8 * remaining / 120);
    return { position: [80, y, z] as Vec3, shadow: overPier(z), falling, damaged: this.shackleHp <= 20 && !this.landed };
  }

  strike(damage: number, owner: number) {
    if (!this.enabled || !this.armed) return;
    this.shackleHp = Math.max(0, this.shackleHp - damage);
    if (this.shackleHp === 0) this.release(this.tick, owner);
  }

  blast(point: Vec3, owner: number) {
    if (distanceVec3(point, this.shackle) <= 2) this.strike(40, owner);
  }

  release(tick: number, owner: number, remote = false) {
    if (!this.enabled || (!this.armed && !remote)) return;
    if (remote && tick === this.releaseTick && owner === this.owner) return;
    if (remote && this.tick - tick >= 1800) return;
    this.armed = false;
    this.shackleHp = 0;
    this.releaseTick = tick;
    this.rearmTick = tick + 1800;
    this.owner = owner;
    this.landed = this.tick - tick >= 21 + Math.ceil(60 * FALL_SECONDS);
    if (this.landed) return;
    if (!remote) this.onRelease?.(tick, owner);
    this.host.fracture.warnHoist([80, 8.72, trolleyZ(tick)], 0.35);
  }

  step(): VoxelIsland | null {
    if (this.waterLoad >= 0) {
      const load = this.host.fracture.islandById.get(this.waterLoad);
      if (!load) this.waterLoad = -1;
      else if (load.position[1] - 0.6 <= BAY_WATER_SURFACE_Y) {
        this.host.emitCombat({ kind: 'explosion', position: [load.position[0], BAY_WATER_SURFACE_Y, load.position[2]],
          radius: 0, strength: 0, source: 'impact', owner: this.owner, tick: this.host.tick });
        this.waterLoad = -1;
      }
    }
    if (this.armed || !this.enabled) return null;
    if (this.tick >= this.rearmTick) {
      this.armed = true;
      this.shackleHp = 40;
      this.landed = false;
    } else if (this.landed) {
      if (this.rearmTick - this.tick === 120) this.host.fracture.warnHoist(this.shackle, 2);
    } else if (this.tick >= this.releaseTick + 21 + Math.ceil(60 * FALL_SECONDS)) {
      this.landed = true;
      return this.host.fracture.createCargoLoad([80, 3.4, trolleyZ(this.releaseTick)], this.owner, CRANE_SPEED);
    }
    return null;
  }

  land(load: VoxelIsland) {
    const z = load.position[2];
    if (!overPier(z)) {
      this.waterLoad = load.islandId;
      return;
    }
    const point: Vec3 = [80, 2.8, z];
    this.host.crushUnderLoad(point, this.owner, CRANE_SPEED);
    for (const dummy of this.host.traffic.dummies) {
      const [x, y, depth] = dummy.parts[0].position;
      if (Math.abs(x - 80) <= 1.1 && Math.abs(depth - z) <= 1.5 && y >= 2.4 && y < 5) {
        this.host.traffic.launchDummy(dummy, [x < 80 ? -6 : 6, 10, 0], this.host.trafficEmitter);
        dummy.creditPlayer = this.owner;
        dummy.creditUntilTick = this.host.tick + 240;
      }
    }
    this.host.fracture.carveSphere({ kind: 'sphere', center: point, radiusM: 1.2, strength: 3, seed: this.host.seed ^ this.releaseTick }, 'crane', this.owner);
    this.host.markGroundDirty(80, z, 1.5);
    this.host.emitCombat({ kind: 'explosion', position: point, radius: 1.2, blastRadius: 3.2, strength: 3, owner: this.owner, source: 'crane', tick: this.host.tick });
  }

  hashInto(hash: StateHasher) {
    hash.addBoolean(this.armed);
    hash.addBoolean(this.landed);
    for (const value of [this.shackleHp, this.releaseTick, this.rearmTick, this.owner, this.tick, this.waterLoad]) hash.addInteger(value);
  }
}
