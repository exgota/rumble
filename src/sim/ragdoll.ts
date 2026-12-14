import R from '@dimforge/rapier3d-compat';
import type { Vec3 } from '../shared/contracts.ts';
import type { City, Part } from './city.ts';
import { GRAVITY, STEP, add, clamp, length, scale, tuple, vector } from './math.ts';

export class Ragdoll {
  readonly parts: Part[] = [];
  readonly torso: Part;
  private looseTicks = 0;
  private recoveryTicks = 90;
  private settledTicks = 0;
  private airborne = false;
  launches = 0;

  constructor(city: City, position: Vec3) {
    this.torso = city.create(add(position, [0, 1.14, 0]), [0.25, 0.34, 0.15], 'ragdoll_part', 'ragdoll_torso', 32);
    this.parts.push(this.torso);
    const attach = (anchor: Vec3, joint: Vec3, size: Vec3, mass: number, head = false) => {
      const part = city.create(
        add(this.torso.pos, add(anchor, scale(joint, -1))),
        size,
        'ragdoll_part',
        head ? 'ragdoll_head' : 'ragdoll_limb',
        mass
      );
      city.world
        .createImpulseJoint(R.JointData.spherical(vector(anchor), vector(joint)), this.torso.body, part.body, true)
        .setContactsEnabled(false);
      this.parts.push(part);
    };
    attach([0, 0.35, 0], [0, -0.19, 0], [0.16, 0.18, 0.16], 6, true);
    for (const side of [-1, 1]) {
      attach([side * 0.36, 0.27, 0], [0, 0.29, 0], [0.09, 0.35, 0.11], 5);
      attach([side * 0.135, -0.34, 0], [0, 0.39, 0], [0.115, 0.39, 0.14], 11);
    }
    for (const part of this.parts) part.body.setAdditionalSolverIterations(3);
  }

  soften() {
    this.looseTicks = 30;
    this.settledTicks = this.recoveryTicks = 0;
  }

  drive(city: City) {
    const speed = length(this.torso.linVel);
    if (speed > 8) {
      if (!this.airborne) this.launches++;
      this.airborne = true;
      this.soften();
    }
    if (this.looseTicks > 0) {
      this.looseTicks--;
      return;
    }
    if (!this.recoveryTicks) {
      this.settledTicks = speed < 1.8 ? this.settledTicks + 1 : 0;
      if (this.settledTicks < 12) return;
      this.airborne = false;
    }
    this.recoveryTicks = Math.min(90, this.recoveryTicks + 1);
    if (this.recoveryTicks === 90 && this.torso.sleeping) return;

    // Regain the head and spine first, then extend the legs and stand.
    const spine = clamp(this.recoveryTicks / 24);
    const legs = clamp((this.recoveryTicks - 12) / 45);
    for (const part of this.parts) {
      const strength = part.descriptor.material === 'ragdoll_limb' ? legs : spine;
      const [x, y, z, w] = part.rot;
      const angular = tuple(part.body.angvel());
      // Implicitly damp the short-arc orientation error in velocity space.
      const gain = (w < 0 ? 2 : -2) * strength * STEP;
      const damping = 1 / (1 + STEP * strength * 17);
      part.body.setAngvel(
        {
          x: (angular[0] + gain * x * 240) * damping,
          y: (angular[1] + gain * y * 38) * damping,
          z: (angular[2] + gain * z * 240) * damping,
        },
        true
      );
    }
    if (this.recoveryTicks < 90 || this.torso.pos[1] < 1.1 || Math.abs(this.torso.rot[3]) < 0.9) {
      const floor = city.world.castRay(
        new R.Ray(vector(this.torso.pos), { x: 0, y: -1, z: 0 }),
        1.5,
        true,
        R.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        undefined,
        undefined,
        (collider) => !this.parts.some((part) => part.collider.handle === collider.handle)
      );
      if (!floor) return;
      const height = 0.62 + 0.52 * legs;
      const lift = GRAVITY * 0.77 + (height - floor.timeOfImpact) * 160 - this.torso.linVel[1] * 17;
      this.torso.body.applyImpulse({ x: 0, y: clamp(lift, 0, 55) * 70 * STEP * spine, z: 0 }, true);
    }
  }
}
