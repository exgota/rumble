/**
 * Rapier collision groups and the collider-owner registry shared by fracture, traffic,
 * ragdolls and combat. Groups are packed as (membership << 16) | filter.
 */
export const GROUP_GROUND = 0x0001;
export const GROUP_STRUCTURE = 0x0002;
export const GROUP_DEBRIS = 0x0004;
export const GROUP_VEHICLE = 0x0008;
export const GROUP_DUMMY = 0x0010;
export const GROUP_FRESH_DEBRIS = 0x0020;
export const GROUP_ALL = 0xffff;

export const collisionGroups = (membership: number, filter: number) => ((membership << 16) | (filter & 0xffff)) >>> 0;

export const GROUND_GROUPS = collisionGroups(GROUP_GROUND, GROUP_DEBRIS | GROUP_FRESH_DEBRIS | GROUP_VEHICLE | GROUP_DUMMY);
export const STRUCTURE_GROUPS = collisionGroups(GROUP_STRUCTURE, GROUP_DEBRIS | GROUP_VEHICLE | GROUP_DUMMY);
export const DEBRIS_GROUPS = collisionGroups(GROUP_DEBRIS, GROUP_ALL);
/**
 * Fresh islands touch only the ground, vehicles and dummies. They pass through static structure and
 * other debris until they no longer overlap any of it (see `FractureSystem.endStep`), so islands
 * born inside or rotating into their neighbors never get depenetrated at hundreds of m/s.
 */
export const FRESH_DEBRIS_GROUPS = collisionGroups(GROUP_FRESH_DEBRIS, GROUP_GROUND | GROUP_VEHICLE | GROUP_DUMMY);
/** Shape query for "does this fresh island still overlap structure or other debris". */
export const SOLID_OVERLAP_QUERY_GROUPS = collisionGroups(GROUP_ALL, GROUP_STRUCTURE | GROUP_DEBRIS | GROUP_FRESH_DEBRIS);
export const VEHICLE_GROUPS = collisionGroups(GROUP_VEHICLE, GROUP_ALL);
export const DUMMY_GROUPS = collisionGroups(GROUP_DUMMY, GROUP_ALL);
/** Player and projectile scene queries see dynamic things only; voxels and terrain are handled analytically. */
export const QUERY_DYNAMIC_GROUPS = collisionGroups(GROUP_ALL, GROUP_DEBRIS | GROUP_FRESH_DEBRIS | GROUP_VEHICLE | GROUP_DUMMY);

export type ColliderOwner =
  | { type: 'ground' }
  | { type: 'member'; memberId: number }
  | { type: 'island'; islandId: number }
  | { type: 'cybercab'; index: number }
  | { type: 'cable_car'; index: number }
  | { type: 'dummy'; index: number; part: number };

export class ColliderRegistry {
  private readonly owners = new Map<number, ColliderOwner>();

  set(handle: number, owner: ColliderOwner) {
    this.owners.set(handle, owner);
  }

  get(handle: number) {
    return this.owners.get(handle);
  }

  delete(handle: number) {
    this.owners.delete(handle);
  }

  clear() {
    this.owners.clear();
  }

  get size() {
    return this.owners.size;
  }
}
