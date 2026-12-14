import R from '@dimforge/rapier3d-compat';
import type { PlayerInputState, Vec3 } from '../shared/contracts.ts';
import { GRAVITY, STEP, ZERO, add, clamp, scale, tuple, vector } from './math.ts';
import type { City } from './city.ts';

export const DEFAULT_INPUT: PlayerInputState = {
  forward: 0,
  right: 0,
  yaw: 0,
  pitch: 0.18,
  jump: false,
  sprint: false,
  primaryDown: false,
  primaryJustPressed: false,
  secondaryDown: false,
  secondaryJustPressed: false,
  selectedTool: 'rocket',
  triggerDemolition: false,
  triggerTrain: false,
  triggerReset: false,
};

export class Player {
  camera: Vec3 = [0, 1.68, 26];
  previous = this.camera;
  yaw = DEFAULT_INPUT.yaw;
  pitch = DEFAULT_INPUT.pitch;
  kick: Vec3 = ZERO;
  recoil: Vec3 = ZERO;
  grounded = true;
  private jumping = false;
  private lastJump = -100;
  private capsule: R.Collider;
  private controller: R.KinematicCharacterController;

  constructor(city: City) {
    this.capsule = city.world.createCollider(
      R.ColliderDesc.capsule(0.56, 0.31).setTranslation(0, 0.89, 26).setSensor(true).setCollisionGroups(0)
    );
    this.controller = city.world.createCharacterController(0.018);
    this.controller.enableAutostep(0.36, 0.24, false);
    this.controller.enableSnapToGround(0.15);
    this.controller.setSlideEnabled(true);
  }

  direction(): Vec3 {
    const horizontal = Math.cos(this.pitch);
    return [-Math.sin(this.yaw) * horizontal, Math.sin(this.pitch), -Math.cos(this.yaw) * horizontal];
  }

  move(input: PlayerInputState, tick: number) {
    this.yaw = input.yaw;
    this.pitch = clamp(input.pitch, -1.565, 1.565);
    this.kick = scale(this.kick, 0.78);
    const jump = input.jump && !this.jumping;
    this.jumping = input.jump;
    const boost = jump && tick - this.lastJump <= 18 && !this.grounded;
    if (jump && this.grounded) {
      this.recoil = [this.recoil[0], 8, this.recoil[2]];
      this.lastJump = tick;
    }
    if (boost) this.lastJump = -100;
    const speed = (input.sprint ? 12 : 7) / Math.max(1, Math.hypot(input.forward, input.right));
    const sine = Math.sin(input.yaw),
      cosine = Math.cos(input.yaw);
    this.recoil = [this.recoil[0] * 0.94, this.recoil[1] - GRAVITY * STEP, this.recoil[2] * 0.94];
    const velocity = add(this.recoil, [
      (input.right * cosine - input.forward * sine) * speed,
      0,
      (-input.forward * cosine - input.right * sine) * speed,
    ]);
    this.controller.computeColliderMovement(
      this.capsule,
      vector(scale(velocity, STEP)),
      R.QueryFilterFlags.EXCLUDE_SENSORS
    );
    const delta = tuple(this.controller.computedMovement());
    const position = add(this.camera, delta);
    position[1] = Math.max(1.68, position[1]);
    position[0] = clamp(position[0], -95, 95);
    position[2] = clamp(position[2], -95, 95);
    this.grounded = this.controller.computedGrounded() || position[1] <= 1.681;
    if ((this.grounded && velocity[1] <= 0) || (delta[1] < velocity[1] * STEP - 0.001 && velocity[1] > 0)) {
      this.recoil[1] = 0;
    }
    this.place(position);
    return boost;
  }

  place(position: Vec3) {
    this.previous = this.camera;
    this.camera = position;
    this.capsule.setTranslation(vector(add(position, [0, -0.79, 0])));
  }

  dispose(city: City) {
    city.world.removeCharacterController(this.controller);
  }
}
