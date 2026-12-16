import R from '@dimforge/rapier3d-compat';
import type { Vec3 } from '../../shared/v4_protocol.ts';
import type { CombatHost } from './combat_weapons.ts';
import { hashUnit3, type StateHasher } from './deterministic_random.ts';
import { VEHICLE_GROUPS, type ColliderOwner } from './physics_registry.ts';
import { addVec3, distanceVec3, dotVec3, fromRapierRotation, fromRapierVector, lengthVec3, normalizeVec3, quatFromYawPitch, rotateVec3, subtractVec3, toRapierRotation, toRapierVector } from './vector_math.ts';

export interface CanisterRack { id: number; position: Vec3; yaw: number }
export interface CanisterOwner { type: 'canister'; kind: 'canister'; id: number }
declare module './terrain.ts' {
  interface CityLayout { canisterRacks?: CanisterRack[] }
}
export const CANISTER_BLAST = { craterRadius: 1.4, strength: 3.5, blastRadius: 5, damage: 100, knockback: 16 };
export type ObjectTag = [1 | 2, number];
interface PendingDetonation { kind: 'canister' | 'cybercab'; id: number; tick: number }

export class BlastCanister {
  readonly body: R.RigidBody;
  readonly collider: R.Collider;
  previousPosition: Vec3;
  incoming: Vec3 = [0, 0, 0];
  hp = 120;
  valveHp = 10;
  openedTick = -1;
  respawnTick = -1;
  holder = -1;
  puppet = -1;
  creditPlayer = -1;
  creditUntilTick = 0;
  portalOwner = -1;
  thrower = -1;
  directVictim = -1;

  constructor(readonly rack: CanisterRack, host: CombatHost) {
    this.previousPosition = [...rack.position];
    this.body = host.world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(...rack.position)
      .setRotation(toRapierRotation(quatFromYawPitch(rack.yaw, 0))).setCcdEnabled(true));
    this.collider = host.world.createCollider(R.ColliderDesc.cylinder(0.38, 0.22).setMass(18).setCollisionGroups(VEHICLE_GROUPS), this.body);
    // Registry storage is a handle map. Extend its closed owner union at this boundary.
    const registry: { set(handle: number, owner: ColliderOwner | CanisterOwner): void } = host.registry;
    registry.set(this.collider.handle, { type: 'canister', kind: 'canister', id: rack.id });
  }

  get id() { return this.rack.id; }
  get live() { return this.respawnTick < 0; }
  get position() { return fromRapierVector(this.body.translation()); }
  get valve() { return addVec3(this.position, rotateVec3(fromRapierRotation(this.body.rotation()), [0, 0.38, 0])); }
  get moving() {
    return this.holder >= 0 || (this.puppet >= 0 && this.openedTick >= 0)
      || lengthVec3(fromRapierVector(this.body.linvel())) > 0.25
      || lengthVec3(fromRapierVector(this.body.angvel())) > 0.5;
  }

  credit(owner: number, tick: number) {
    if (owner < 0) return;
    this.creditPlayer = owner;
    this.creditUntilTick = tick + 240;
  }

  free(owner: number, tick: number) {
    this.credit(owner, tick);
    this.puppet = -1;
    this.body.setBodyType(R.RigidBodyType.Dynamic, true);
  }

  open(owner: number, tick: number) {
    this.credit(owner, tick);
    if (this.openedTick >= 0) return;
    this.openedTick = tick;
    if (this.puppet >= 0) return;
    this.free(owner, tick);
    this.body.setGravityScale(0.35, true);
    this.body.setLinvel(toRapierVector(rotateVec3(fromRapierRotation(this.body.rotation()), [0, 9, 0])), true);
  }

  restore() {
    this.hp = 120;
    this.valveHp = 10;
    this.respawnTick = this.openedTick = this.holder = this.puppet = this.creditPlayer = this.portalOwner = this.thrower = this.directVictim = -1;
    this.creditUntilTick = 0;
    this.body.setEnabled(true);
    this.body.setGravityScale(1, true);
    this.body.setBodyType(R.RigidBodyType.KinematicPositionBased, true);
    this.previousPosition = [...this.rack.position];
    this.body.setTranslation(toRapierVector(this.previousPosition), true);
    this.body.setRotation(toRapierRotation(quatFromYawPitch(this.rack.yaw, 0)), true);
    this.incoming = [0, 0, 0];
    this.body.setLinvel(toRapierVector(this.incoming), true);
    this.body.setAngvel(toRapierVector(this.incoming), true);
  }
}

/** Only closing contacts count. A jet lifting off the floor must not hit its own rack. */
export function contactSpeed(world: R.World, collider: R.Collider, incoming: Vec3) {
  let closing = 0;
  world.contactPairsWith(collider, (other) => {
    const velocity = other.parent()?.linvel();
    const relative = velocity ? subtractVec3(incoming, fromRapierVector(velocity)) : incoming;
    world.contactPair(collider, other, (manifold, flipped) => {
      if (!manifold.numSolverContacts()) return;
      closing = Math.max(closing, dotVec3(relative, fromRapierVector(manifold.normal())) * (flipped ? -1 : 1));
    });
  });
  return closing;
}

export class CanisterSystem {
  readonly items = new Map<number, BlastCanister>();
  readonly pendingDetonations: PendingDetonation[] = [];

  constructor(readonly host: CombatHost) {
    for (const rack of host.layout.canisterRacks ?? []) this.items.set(rack.id, new BlastCanister(rack, host));
  }

  schedule(kind: PendingDetonation['kind'], id: number, tick: number) {
    const existing = this.pendingDetonations.find(entry => entry.kind === kind && entry.id === id);
    if (existing) existing.tick = Math.min(existing.tick, tick);
    else this.pendingDetonations.push({ kind, id, tick });
    this.pendingDetonations.sort((a, b) => a.tick - b.tick || a.id - b.id || Number(a.kind === 'cybercab') - Number(b.kind === 'cybercab'));
  }

  strike(item: BlastCanister, owner: number, damage: number, valve: boolean) {
    const { tick } = this.host;
    item.credit(owner, tick);
    if (valve) item.valveHp = Math.max(0, item.valveHp - damage);
    else item.hp = Math.max(0, item.hp - damage);
    if (!item.hp || item.openedTick >= 0) this.schedule('canister', item.id, tick);
    else if (!item.valveHp || item.hp <= 80) item.open(owner, tick);
  }

  blast(origin: Vec3, radius: number, owner: number) {
    const { tick, seed, field } = this.host;
    for (const item of this.items.values()) {
      if (!item.live) continue;
      const offset = subtractVec3(item.position, origin);
      const distance = lengthVec3(offset);
      if (distance > radius * 1.3 || (distance > 0.25 && field.raycast(origin, normalizeVec3(offset), distance - 0.22))) continue;
      if (distance > radius * 0.9) item.open(owner, tick);
      else {
        item.credit(owner, tick);
        this.schedule('canister', item.id, tick + 6 + Math.floor(7 * hashUnit3(item.id, tick, 0, seed)));
      }
    }
  }

  consume(id: number, tick: number) {
    const item = this.items.get(id);
    if (!item) return;
    item.respawnTick = tick + 1800;
    item.body.setEnabled(false);
    item.holder = item.puppet = -1;
    for (const player of this.host.players) {
      const target = player.sling?.target;
      if (target?.type === 'canister' && target.canisterId === id) player.sling = null;
    }
    const index = this.pendingDetonations.findIndex(entry => entry.kind === 'canister' && entry.id === id);
    if (index >= 0) this.pendingDetonations.splice(index, 1);
  }

  beforePhysics() {
    const { tick, players } = this.host;
    for (const item of this.items.values()) {
      if (!item.live) {
        if (tick >= item.respawnTick && !players.some(p => p.alive && distanceVec3(p.mover.position, item.rack.position) < 2)) item.restore();
        continue;
      }
      if (item.holder >= 0 && item.creditUntilTick < tick) item.credit(item.holder, tick);
      if (item.openedTick >= 0 && tick - item.openedTick >= 36 && item.body.gravityScale() !== 1) item.body.setGravityScale(1, true);
      item.previousPosition = item.position;
      item.incoming = fromRapierVector(item.body.linvel());
    }
  }

  hashInto(hash: StateHasher) {
    for (const item of this.items.values()) {
      for (const value of [item.id, item.openedTick, item.respawnTick, item.holder, item.puppet, item.creditPlayer, item.creditUntilTick, item.portalOwner, item.thrower, item.directVictim]) hash.addInteger(value);
      hash.addNumber(item.hp);
      hash.addNumber(item.valveHp);
      hash.addVec3(item.rack.position);
      hash.addNumber(item.rack.yaw);
      hash.addVec3(item.position);
      hash.addVec3(item.previousPosition);
      hash.addVec3(item.incoming);
      hash.addVec3(fromRapierRotation(item.body.rotation()));
      hash.addVec3(fromRapierVector(item.body.linvel()));
      hash.addVec3(fromRapierVector(item.body.angvel()));
      hash.addInteger(item.body.bodyType());
      hash.addNumber(item.body.gravityScale());
    }
    for (const entry of this.pendingDetonations) {
      hash.addString(entry.kind);
      hash.addInteger(entry.id);
      hash.addInteger(entry.tick);
    }
  }
}
