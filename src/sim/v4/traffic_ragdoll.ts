/**
 * Live traffic and crash-test dummies for Rumble v4.
 *
 * - Tesla Cybercabs drive closed lane loops up and down California Street and along the two
 *   cross streets as kinematic bodies that follow the street elevation, brake for craters,
 *   rubble, players and the cab ahead, and turn into dynamic wrecks when blasted or slung.
 * - Vermilion double-ended California cable cars run the twin steel rails, ring the brass bell
 *   (760 / 1216 / 2074 Hz partials) at departures, crossings and people on the track, and derail
 *   into dynamic bodies when their leading truck meets a broken rail segment or a heavy blast.
 * - Yellow-and-black crash-test dummies are articulated Rapier ragdolls that stand on a
 *   kinematic torso, launch on impulse, and get back up once they settle.
 *
 * Dimensions: Cybercab width 1.754 m, height 1.408 m, ground clearance 0.144 m (Tesla rider
 * guide). Cybercab length (3.6 m) and mass (1,700 kg) are assumptions. California cable car
 * 9.220 x 2.438 x 3.099 m (Cable Car Museum roster); car mass 7,500 kg is an assumption.
 */
import R from '@dimforge/rapier3d-compat';
import type { Quat, Vec3 } from '../../shared/v4_protocol.ts';
import { hashUnit3, DeterministicRandom, type StateHasher } from './deterministic_random.ts';
import { ColliderRegistry, DUMMY_GROUPS, VEHICLE_GROUPS } from './physics_registry.ts';
import {
  CABLE_CAR_TRACK_CENTERS_X,
  RAIL_SEGMENT_LENGTH_M,
  TRACK_MAX_Z,
  TRACK_MIN_Z,
  streetElevationAt,
  type CityLayout,
  type TrafficRoute,
} from './terrain.ts';
import {
  FIXED_STEP_SEC,
  clamp,
  copyVec3,
  fromRapierRotation,
  fromRapierVector,
  interpolateQuat,
  isFiniteQuat,
  isFiniteVec3,
  quatFromYawPitch,
  rotateVec3,
  toRapierRotation,
  toRapierVector,
} from './vector_math.ts';

export const CYBERCAB_DIMENSIONS = { widthM: 1.754, heightM: 1.408, groundClearanceM: 0.144, lengthM: 3.6, massKg: 1700 } as const;
export const CABLE_CAR_DIMENSIONS = { lengthM: 9.22, widthM: 2.438, heightM: 3.099, massKg: 7500 } as const;
export const CABLE_CAR_BELL_PARTIALS_HZ: readonly [number, number, number] = [760, 1216, 2074];
/** California Street cable speed, 9.5 mph. */
export const CABLE_SPEED_MPS = 4.25;
const CAB_CRUISE_SPEED = 9;
/** How long whoever broke the rails keeps credit for the derailed car. */
const DERAIL_CREDIT_TICKS = 300;
const CAB_ACCEL = 3;
const CAB_BRAKE = 7.5;
const CAB_TARGET_COUNTS = [4, 2, 2];
const MAX_CABS = 14;
const PARKING_ROUTE = -1;

export type TrafficEvent =
  | {
      kind: 'cable_car_bell';
      carIndex: number;
      position: Vec3;
      partialsHz: readonly [number, number, number];
      reason: 'departure' | 'crossing' | 'warning';
      tick: number;
    }
  | { kind: 'cable_car_derailed'; carIndex: number; position: Vec3; velocity: Vec3; cause: 'broken_rail' | 'blast'; tick: number }
  | { kind: 'cybercab_wrecked'; cabId: number; position: Vec3; cause: 'blast' | 'sling' | 'crater' | 'vortex' | 'impact'; tick: number }
  | { kind: 'cybercab_spawned'; cabId: number; routeId: number; position: Vec3; tick: number }
  | { kind: 'cybercab_braking'; cabId: number; reason: 'crater' | 'obstacle' | 'player' | 'vehicle'; tick: number }
  | { kind: 'dummy_launched'; dummyIndex: number; position: Vec3; speed: number; tick: number }
  | { kind: 'dummy_recovered'; dummyIndex: number; position: Vec3; tick: number };

export interface TrafficEnvironment {
  tick: number;
  craterDepthAt(x: number, z: number): number;
  groundHeightAt(x: number, z: number): number;
  isVoxelSolidAt(x: number, y: number, z: number): boolean;
  isRailSegmentBroken(railIndex: number, segmentIndex: number): boolean;
  /** Player who broke a rail segment, or -1. */
  railInstigator(railIndex: number, segmentIndex: number): number;
  /** Feet positions of living players (cabs brake for them, cable cars ring at them). */
  playerPositions: readonly Vec3[];
  emit(event: TrafficEvent): void;
}

interface Pose {
  position: Vec3;
  rotation: Quat;
  previousPosition: Vec3;
  previousRotation: Quat;
  velocity: Vec3;
}

function readBodyPose(pose: Pose, body: R.RigidBody) {
  pose.position = fromRapierVector(body.translation());
  pose.rotation = fromRapierRotation(body.rotation());
  pose.velocity = fromRapierVector(body.linvel());
}

interface CompiledRoute {
  route: TrafficRoute;
  cumulative: number[];
  length: number;
}

function compileRoute(route: TrafficRoute): CompiledRoute {
  const cumulative = [0];
  let length = 0;
  for (let index = 0; index < route.points.length; index++) {
    const a = route.points[index],
      b = route.points[(index + 1) % route.points.length];
    length += Math.hypot(b[0] - a[0], b[1] - a[1]);
    cumulative.push(length);
  }
  return { route, cumulative, length };
}

function routeSample(compiled: CompiledRoute, distance: number) {
  const s = ((distance % compiled.length) + compiled.length) % compiled.length;
  let index = 0;
  while (index < compiled.route.points.length - 1 && compiled.cumulative[index + 1] <= s) index++;
  const a = compiled.route.points[index],
    b = compiled.route.points[(index + 1) % compiled.route.points.length];
  const segment = compiled.cumulative[index + 1] - compiled.cumulative[index];
  const t = segment > 1e-9 ? (s - compiled.cumulative[index]) / segment : 0;
  const dx = b[0] - a[0],
    dz = b[1] - a[1];
  const length = Math.hypot(dx, dz) || 1;
  return { x: a[0] + dx * t, z: a[1] + dz * t, headingX: dx / length, headingZ: dz / length };
}

export interface Cybercab extends Pose {
  id: number;
  routeId: number;
  distance: number;
  speed: number;
  mode: 'driving' | 'wrecked';
  heat: number;
  thermal: 'none' | 'venting' | 'burnt';
  fuseTick: number;
  ventTick: number;
  puppet: number;
  incoming: Vec3;
  thrownImpact: boolean;
  braking: boolean;
  body: R.RigidBody;
  collider: R.Collider;
  creditPlayer: number;
  creditUntilTick: number;
  lastBrakeReason: string;
}

export interface CableCar extends Pose {
  index: number;
  trackIndex: number;
  distance: number;
  z: number;
  direction: 1 | -1;
  speed: number;
  mode: 'running' | 'dwell' | 'derailed';
  dwellTicks: number;
  bellCooldown: number;
  body: R.RigidBody;
  collider: R.Collider;
  creditPlayer: number;
  creditUntilTick: number;
}

export interface DummyPart {
  body: R.RigidBody;
  collider: R.Collider;
  halfExtents: Vec3;
  /** Standing-pose offset from the feet origin. */
  standOffset: Vec3;
  previousPosition: Vec3;
  previousRotation: Quat;
  position: Vec3;
  rotation: Quat;
}

export interface CrashTestDummy {
  index: number;
  mode: 'standing' | 'ragdoll' | 'recovering';
  home: Vec3;
  yaw: number;
  parts: DummyPart[];
  settleTicks: number;
  recoverTicks: number;
  recoverFrom: Vec3;
  recoverFromRotation: Quat;
  recoverTo: Vec3;
  launches: number;
  recoveries: number;
  creditPlayer: number;
  creditUntilTick: number;
}

const DUMMY_PARTS: { half: Vec3; mass: number; torsoAnchor: Vec3; partAnchor: Vec3 }[] = [
  { half: [0.25, 0.34, 0.15], mass: 32, torsoAnchor: [0, 0, 0], partAnchor: [0, 0, 0] },
  { half: [0.16, 0.18, 0.16], mass: 6, torsoAnchor: [0, 0.35, 0], partAnchor: [0, -0.19, 0] },
  { half: [0.09, 0.35, 0.11], mass: 5, torsoAnchor: [-0.36, 0.27, 0], partAnchor: [0, 0.29, 0] },
  { half: [0.09, 0.35, 0.11], mass: 5, torsoAnchor: [0.36, 0.27, 0], partAnchor: [0, 0.29, 0] },
  { half: [0.115, 0.39, 0.14], mass: 11, torsoAnchor: [-0.135, -0.34, 0], partAnchor: [0, 0.39, 0] },
  { half: [0.115, 0.39, 0.14], mass: 11, torsoAnchor: [0.135, -0.34, 0], partAnchor: [0, 0.39, 0] },
];
const DUMMY_TORSO_HEIGHT = 1.14;

export class TrafficSystem {
  readonly cabs: Cybercab[] = [];
  readonly cableCars: CableCar[] = [];
  readonly dummies: CrashTestDummy[] = [];
  departureTick = 0;
  private readonly circuit?: CompiledRoute;
  private readonly routes: CompiledRoute[];
  private nextCabId = 1;
  private readonly random: DeterministicRandom;
  cableCarDerailments = 0;
  cabsWrecked = 0;
  dummyLaunches = 0;
  dummyRecoveries = 0;
  bellRings = 0;

  constructor(
    readonly world: R.World,
    readonly registry: ColliderRegistry,
    readonly layout: CityLayout,
    readonly seed: number
  ) {
    if (layout.cableRoute) {
      this.circuit = compileRoute(layout.cableRoute);
      this.departureTick = Infinity;
    }
    this.routes = layout.trafficRoutes.map(compileRoute);
    this.random = new DeterministicRandom(seed ^ 0x7a11c);
  }

  spawnInitial(trainingDummies = true) {
    this.routes.forEach((compiled, routeId) => {
      const count = this.layout.cabStarts?.length ?? CAB_TARGET_COUNTS[routeId] ?? 1;
      for (let index = 0; index < count; index++) {
        this.spawnCab(routeId, this.layout.cabStarts?.[index] ?? (compiled.length * index) / count + this.random.range(0, 6), 0);
      }
    });
    if (this.circuit) {
      const { x, z } = routeSample(this.circuit, this.layout.cableStart ?? 0);
      this.spawnCableCar(0, x, z, 1);
    }
    CABLE_CAR_TRACK_CENTERS_X.forEach((x, trackIndex) => {
      // Track 0 (-X) runs uphill from the plaza, track 1 (+X) downhill from the crest.
      const z = trackIndex === 0 ? -70 : 66;
      this.spawnCableCar(trackIndex, x, z, trackIndex === 0 ? 1 : -1);
    });
    for (const { position, yaw } of this.layout.parkedCabs ?? []) {
      const [x, y, z] = position;
      const pitch = Math.atan(streetElevationAt(x, z - Math.cos(yaw)) - y);
      this.placeCab(PARKING_ROUTE, 0, { position, rotation: quatFromYawPitch(yaw, pitch) });
    }
    if (trainingDummies) this.layout.dummySpawns.forEach((home, index) => this.spawnDummy(index, home, this.random.range(-Math.PI, Math.PI)));
  }

  private cabPose(routeId: number, distance: number) {
    return this.circuitPose(this.routes[routeId], distance);
  }

  private circuitPose(route: CompiledRoute, distance: number) {
    const sample = routeSample(route, distance);
    const grade = this.layout.transitElevationAt ?? streetElevationAt;
    const y = grade(sample.x, sample.z);
    const ahead = grade(sample.x + sample.headingX, sample.z + sample.headingZ);
    const yaw = Math.atan2(-sample.headingX, -sample.headingZ);
    const pitch = Math.atan(ahead - y);
    return { position: [sample.x, y, sample.z] as Vec3, rotation: quatFromYawPitch(yaw, pitch), heading: [sample.headingX, 0, sample.headingZ] as Vec3 };
  }

  spawnCab(routeId: number, distance: number, tick: number) {
    return this.placeCab(routeId, distance, this.cabPose(routeId, distance));
  }

  private placeCab(routeId: number, distance: number, pose: Pick<Pose, 'position' | 'rotation'>) {
    const body = this.world.createRigidBody(
      R.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(pose.position[0], pose.position[1], pose.position[2])
        .setRotation(toRapierRotation(pose.rotation))
        .setCcdEnabled(true)
    );
    const half = CYBERCAB_DIMENSIONS.widthM / 2;
    const bodyHalfHeight = (CYBERCAB_DIMENSIONS.heightM - CYBERCAB_DIMENSIONS.groundClearanceM) / 2;
    const collider = this.world.createCollider(
      R.ColliderDesc.cuboid(half, bodyHalfHeight, CYBERCAB_DIMENSIONS.lengthM / 2)
        .setTranslation(0, CYBERCAB_DIMENSIONS.groundClearanceM + bodyHalfHeight, 0)
        .setMass(CYBERCAB_DIMENSIONS.massKg)
        .setFriction(0.7)
        .setRestitution(0.15)
        .setCollisionGroups(VEHICLE_GROUPS)
        .setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS)
        .setContactForceEventThreshold(2.0e5),
      body
    );
    const cab: Cybercab = {
      id: this.nextCabId++,
      routeId,
      distance,
      speed: routeId === PARKING_ROUTE ? 0 : CAB_CRUISE_SPEED * 0.6,
      mode: 'driving',
      heat: 0, thermal: 'none', fuseTick: -1, ventTick: -1,
      puppet: -1, incoming: [0, 0, 0], thrownImpact: false,
      braking: false,
      body,
      collider,
      position: copyVec3(pose.position),
      rotation: pose.rotation,
      previousPosition: copyVec3(pose.position),
      previousRotation: pose.rotation,
      velocity: [0, 0, 0],
      creditPlayer: -1,
      creditUntilTick: 0,
      lastBrakeReason: 'none',
    };
    this.registry.set(collider.handle, { type: 'cybercab', index: cab.id });
    this.cabs.push(cab);
    return cab;
  }

  private spawnCableCar(trackIndex: number, x: number, z: number, direction: 1 | -1) {
    const y = streetElevationAt(x, z);
    const rotation = this.circuit ? this.circuitPose(this.circuit, this.layout.cableStart ?? 0).rotation : this.cableCarRotation(x, z);
    const body = this.world.createRigidBody(
      R.RigidBodyDesc.kinematicPositionBased().setTranslation(x, y, z).setRotation(toRapierRotation(rotation)).setCcdEnabled(true)
    );
    const halfHeight = CABLE_CAR_DIMENSIONS.heightM / 2;
    const collider = this.world.createCollider(
      R.ColliderDesc.cuboid(CABLE_CAR_DIMENSIONS.widthM / 2, halfHeight, CABLE_CAR_DIMENSIONS.lengthM / 2)
        .setTranslation(0, 0.18 + halfHeight, 0)
        .setMass(CABLE_CAR_DIMENSIONS.massKg)
        .setFriction(0.6)
        .setRestitution(0.1)
        .setCollisionGroups(VEHICLE_GROUPS)
        .setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS)
        .setContactForceEventThreshold(2.0e5),
      body
    );
    const car: CableCar = {
      index: this.cableCars.length,
      trackIndex,
      distance: this.layout.cableStart ?? 0,
      z,
      direction,
      speed: 0,
      mode: 'dwell',
      dwellTicks: this.circuit ? 1 : 90,
      bellCooldown: 0,
      body,
      collider,
      position: [x, y, z],
      rotation,
      previousPosition: [x, y, z],
      previousRotation: rotation,
      velocity: [0, 0, 0],
      creditPlayer: -1,
      creditUntilTick: 0,
    };
    this.registry.set(collider.handle, { type: 'cable_car', index: car.index });
    this.cableCars.push(car);
  }

  private cableCarRotation(x: number, z: number): Quat {
    const slope = (streetElevationAt(x, z + 0.5) - streetElevationAt(x, z - 0.5)) / 1;
    // Yaw 0 keeps the double-ended car aligned with the track; the -Z end dips where the street falls.
    return quatFromYawPitch(0, -Math.atan(slope));
  }

  private spawnDummy(index: number, home: Vec3, yaw: number) {
    const dummy: CrashTestDummy = {
      index,
      mode: 'standing',
      home: copyVec3(home),
      yaw,
      parts: [],
      settleTicks: 0,
      recoverTicks: 0,
      recoverFrom: [0, 0, 0],
      recoverFromRotation: [0, 0, 0, 1],
      recoverTo: [0, 0, 0],
      launches: 0,
      recoveries: 0,
      creditPlayer: -1,
      creditUntilTick: 0,
    };
    const rotation = quatFromYawPitch(yaw, 0);
    const torsoPosition: Vec3 = [home[0], home[1] + DUMMY_TORSO_HEIGHT, home[2]];
    DUMMY_PARTS.forEach((spec, partIndex) => {
      const offset: Vec3 =
        partIndex === 0
          ? [0, DUMMY_TORSO_HEIGHT, 0]
          : [spec.torsoAnchor[0] - spec.partAnchor[0], DUMMY_TORSO_HEIGHT + spec.torsoAnchor[1] - spec.partAnchor[1], spec.torsoAnchor[2] - spec.partAnchor[2]];
      const world = rotateVec3(rotation, offset);
      const position: Vec3 = [home[0] + world[0], home[1] + world[1], home[2] + world[2]];
      const desc = partIndex === 0 ? R.RigidBodyDesc.kinematicPositionBased() : R.RigidBodyDesc.dynamic();
      const body = this.world.createRigidBody(
        desc
          .setTranslation(position[0], position[1], position[2])
          .setRotation(toRapierRotation(rotation))
          .setLinearDamping(0.1)
          .setAngularDamping(0.6)
          .setCcdEnabled(true)
      );
      const collider = this.world.createCollider(
        R.ColliderDesc.cuboid(spec.half[0], spec.half[1], spec.half[2])
          .setMass(spec.mass)
          .setFriction(0.8)
          .setRestitution(0.2)
          .setCollisionGroups(DUMMY_GROUPS),
        body
      );
      this.registry.set(collider.handle, { type: 'dummy', index, part: partIndex });
      if (partIndex > 0) {
        const joint = this.world.createImpulseJoint(
          R.JointData.spherical(toRapierVector(spec.torsoAnchor), toRapierVector(spec.partAnchor)),
          dummy.parts[0].body,
          body,
          true
        );
        joint.setContactsEnabled(false);
      }
      dummy.parts.push({
        body,
        collider,
        halfExtents: spec.half,
        standOffset: offset,
        previousPosition: copyVec3(position),
        previousRotation: rotation,
        position: copyVec3(position),
        rotation,
      });
    });
    // Body origin for the standing torso: keep the kinematic target equal to the spawn pose.
    dummy.parts[0].body.setNextKinematicTranslation(toRapierVector(torsoPosition));
    this.dummies.push(dummy);
  }

  beginStep() {
    for (const cab of this.cabs) {
      cab.previousPosition = cab.position;
      cab.previousRotation = cab.rotation;
    }
    for (const car of this.cableCars) {
      car.previousPosition = car.position;
      car.previousRotation = car.rotation;
    }
    for (const dummy of this.dummies)
      for (const part of dummy.parts) {
        part.previousPosition = part.position;
        part.previousRotation = part.rotation;
      }
  }

  /** Drive kinematic targets before the Rapier step. */
  drive(env: TrafficEnvironment) {
    if (env.tick < this.departureTick) {
      for (const dummy of this.dummies) this.driveDummy(dummy, env);
      return;
    }
    for (const cab of this.cabs) if (cab.mode === 'driving') this.driveCab(cab, env);
    for (const car of this.cableCars) if (car.mode !== 'derailed') this.driveCableCar(car, env);
    for (const dummy of this.dummies) this.driveDummy(dummy, env);
    if (env.tick > 0 && env.tick % 300 === 0) this.replenishCabs(env);
  }

  private driveCab(cab: Cybercab, env: TrafficEnvironment) {
    // Parked cars keep the same kinematic body and blast response as stopped traffic.
    if (cab.routeId === PARKING_ROUTE) {
      if (env.craterDepthAt(cab.position[0], cab.position[2]) > 0.45) this.wreckCab(cab, [0, -1, 0], 'crater', env);
      return;
    }
    const compiled = this.routes[cab.routeId];
    const here = routeSample(compiled, cab.distance);
    // A crater opening under the cab drops it in as a wreck.
    if (env.craterDepthAt(here.x, here.z) > 0.45) {
      this.wreckCab(cab, [0, -1, 0], 'crater', env);
      return;
    }
    let obstacle = Infinity;
    let reason: 'crater' | 'obstacle' | 'player' | 'vehicle' | null = null;
    for (let ahead = 2.5; ahead <= 16; ahead += 1.5) {
      const p = routeSample(compiled, cab.distance + ahead);
      const ground = streetElevationAt(p.x, p.z);
      if (env.craterDepthAt(p.x, p.z) > 0.3) {
        obstacle = ahead;
        reason = 'crater';
        break;
      }
      if (env.isVoxelSolidAt(p.x, ground + 0.5, p.z) || env.isVoxelSolidAt(p.x, ground + 1.1, p.z)) {
        obstacle = ahead;
        reason = 'obstacle';
        break;
      }
    }
    const heading: Vec3 = [here.headingX, 0, here.headingZ];
    for (const player of env.playerPositions) {
      const dx = player[0] - here.x,
        dz = player[2] - here.z;
      const along = dx * heading[0] + dz * heading[2];
      const lateral = Math.abs(dx * heading[2] - dz * heading[0]);
      if (along > 0 && along < 12 && lateral < 1.6 && Math.abs(player[1] - cab.position[1]) < 2.5 && along < obstacle) {
        obstacle = along;
        reason = 'player';
      }
    }
    for (const other of this.cabs) {
      if (other === cab) continue;
      let gap = Infinity;
      if (other.mode === 'driving' && other.routeId === cab.routeId) {
        gap = (((other.distance - cab.distance) % compiled.length) + compiled.length) % compiled.length;
      } else {
        const dx = other.position[0] - here.x,
          dz = other.position[2] - here.z;
        const along = dx * heading[0] + dz * heading[2];
        if (along > 0 && Math.abs(dx * heading[2] - dz * heading[0]) < 1.8 && Math.abs(other.position[1] - cab.position[1]) < 3) gap = along;
      }
      if (gap > 0 && gap - 4.5 < obstacle && gap < 20) {
        obstacle = Math.max(0, gap - 4.5);
        reason = 'vehicle';
      }
    }
    if (this.circuit)
      for (const car of this.cableCars) {
        for (let time = 0; time <= 1.5; time += 0.25) {
          const future = routeSample(compiled, cab.distance + Math.max(cab.speed, 4) * time);
          if (Math.hypot(future.x - car.position[0] - car.velocity[0] * time, future.z - car.position[2] - car.velocity[2] * time) < 5.5) {
            obstacle = 0;
            reason = 'vehicle';
            break;
          }
        }
      }
    const stopping = (cab.speed * cab.speed) / (2 * CAB_BRAKE) + 2.5;
    const shouldBrake = obstacle - 2 < stopping;
    if (shouldBrake) {
      cab.speed = Math.max(0, cab.speed - CAB_BRAKE * FIXED_STEP_SEC);
      if (!cab.braking && reason) env.emit({ kind: 'cybercab_braking', cabId: cab.id, reason, tick: env.tick });
      cab.lastBrakeReason = reason ?? 'none';
    } else {
      const target = here.headingZ !== 0 && Math.abs(here.headingX) > 0.2 ? CAB_CRUISE_SPEED * 0.55 : CAB_CRUISE_SPEED;
      cab.lastBrakeReason = 'none';
      cab.speed = cab.speed < target ? Math.min(target, cab.speed + CAB_ACCEL * FIXED_STEP_SEC) : Math.max(target, cab.speed - CAB_BRAKE * FIXED_STEP_SEC);
    }
    cab.braking = shouldBrake;
    cab.distance += cab.speed * FIXED_STEP_SEC;
    const pose = this.cabPose(cab.routeId, cab.distance);
    cab.body.setNextKinematicTranslation(toRapierVector(pose.position));
    cab.body.setNextKinematicRotation(toRapierRotation(pose.rotation));
    cab.velocity = [pose.heading[0] * cab.speed, 0, pose.heading[2] * cab.speed];
    cab.position = pose.position;
    cab.rotation = pose.rotation;
  }

  /**
   * A driving cab is kinematic, so it would shove falling debris with unlimited force and wedge
   * itself under slabs. Any cab touching a moving island this step crashes instead: it becomes a
   * dynamic wreck carrying its speed into the debris. Settled rubble is in the voxel field and
   * already makes cabs brake.
   */
  crashIntoDebris(env: { tick: number; emit(event: TrafficEvent): void }) {
    for (const cab of this.cabs) {
      if (cab.mode !== 'driving') continue;
      let touching = false;
      this.world.contactPairsWith(cab.collider, (other) => {
        if (touching || this.registry.get(other.handle)?.type !== 'island') return;
        this.world.contactPair(cab.collider, other, (manifold) => {
          if (manifold.numContacts() > 0) touching = true;
        });
      });
      if (touching) this.wreckCab(cab, [0, 0, 0], 'impact', env);
    }
  }

  /**
   * Turn a driving cab into a dynamic wreck, keeping its momentum, plus an extra delta-v and spin
   * (rad/s). A wreck already loose takes both on top of its motion.
   */
  heatCab(cab: Cybercab, amount: number, owner: number, tick: number, mountedCharge = false) {
    if (cab.thermal === 'burnt' || cab.mode !== 'wrecked' || amount <= 0) return;
    if (owner >= 0) {
      cab.creditPlayer = owner;
      cab.creditUntilTick = tick + 240;
    }
    cab.heat = Math.min(1, cab.heat + amount);
    if (cab.thermal === 'venting') cab.fuseTick = Math.min(cab.fuseTick, Math.max(tick + 18, cab.fuseTick - 15));
    else if (cab.heat >= 1) {
      cab.thermal = 'venting';
      cab.ventTick = tick;
      cab.fuseTick = tick + 150 + Math.round(hashUnit3(cab.id, 0, 0, this.seed) * 30);
    }
    if (mountedCharge) cab.fuseTick = tick;
  }

  wreckCab(
    cab: Cybercab,
    deltaV: Vec3,
    cause: 'blast' | 'sling' | 'crater' | 'vortex' | 'impact',
    env: { tick: number; emit(event: TrafficEvent): void },
    spin: Vec3 = [0, 0, 0]
  ) {
    if (cab.mode === 'driving') {
      cab.mode = 'wrecked';
      cab.body.setBodyType(R.RigidBodyType.Dynamic, true);
      cab.body.setLinvel({ x: cab.velocity[0] + deltaV[0], y: cab.velocity[1] + deltaV[1], z: cab.velocity[2] + deltaV[2] }, true);
      cab.body.setAngvel({ x: spin[0], y: spin[1], z: spin[2] }, true);
      cab.body.setLinearDamping(0.05);
      cab.body.setAngularDamping(0.3);
      this.cabsWrecked++;
      env.emit({ kind: 'cybercab_wrecked', cabId: cab.id, position: copyVec3(cab.position), cause, tick: env.tick });
    } else {
      const mass = CYBERCAB_DIMENSIONS.massKg;
      cab.body.applyImpulse({ x: deltaV[0] * mass, y: deltaV[1] * mass, z: deltaV[2] * mass }, true);
      const turning = cab.body.angvel();
      cab.body.setAngvel({ x: turning.x + spin[0], y: turning.y + spin[1], z: turning.z + spin[2] }, true);
    }
  }

  private replenishCabs(env: TrafficEnvironment) {
    this.routes.forEach((compiled, routeId) => {
      const driving = this.cabs.filter((cab) => cab.mode === 'driving' && cab.routeId === routeId);
      if (
        driving.length >= (this.layout.cabStarts?.length ?? CAB_TARGET_COUNTS[routeId] ?? 1) ||
        this.cabs.length >= MAX_CABS + (this.layout.parkedCabs?.length ?? 0)
      )
        return;
      // Spawn at the free point farthest from other cabs and players.
      let bestDistance = 0,
        bestScore = -1;
      for (let sample = 0; sample < 16; sample++) {
        const distance = (compiled.length * sample) / 16;
        const p = routeSample(compiled, distance);
        let score = Infinity;
        for (const cab of this.cabs) score = Math.min(score, Math.hypot(cab.position[0] - p.x, cab.position[2] - p.z));
        for (const player of env.playerPositions) score = Math.min(score, Math.hypot(player[0] - p.x, player[2] - p.z) * 1.5);
        if (env.craterDepthAt(p.x, p.z) > 0.2) score = 0;
        if (score > bestScore) {
          bestScore = score;
          bestDistance = distance;
        }
      }
      if (bestScore < 12) return;
      const cab = this.spawnCab(routeId, bestDistance, env.tick);
      env.emit({ kind: 'cybercab_spawned', cabId: cab.id, routeId, position: copyVec3(cab.position), tick: env.tick });
    });
  }

  private ring(car: CableCar, reason: 'departure' | 'crossing' | 'warning', env: TrafficEnvironment) {
    if (car.bellCooldown > 0) return;
    car.bellCooldown = 90;
    this.bellRings++;
    env.emit({ kind: 'cable_car_bell', carIndex: car.index, position: copyVec3(car.position), partialsHz: CABLE_CAR_BELL_PARTIALS_HZ, reason, tick: env.tick });
  }

  /** Null while the rails under the leading truck are whole, else whoever broke one (-1 when nobody). */
  private brokenTruckInstigator(car: CableCar, env: TrafficEnvironment): number | null {
    const lead = car.z + car.direction * (CABLE_CAR_DIMENSIONS.lengthM / 2 - 1);
    for (const offset of [-0.5, 0, 0.5]) {
      const distance = this.circuit ? (car.distance + CABLE_CAR_DIMENSIONS.lengthM / 2 - 1 + offset) % this.circuit.length : lead + offset - TRACK_MIN_Z;
      const segment = Math.floor(distance / RAIL_SEGMENT_LENGTH_M);
      for (const rail of [car.trackIndex * 2, car.trackIndex * 2 + 1]) if (env.isRailSegmentBroken(rail, segment)) return env.railInstigator(rail, segment);
    }
    return null;
  }

  private driveCableCar(car: CableCar, env: TrafficEnvironment) {
    car.bellCooldown = Math.max(0, car.bellCooldown - 1);
    const x = car.position[0];
    if (car.mode === 'dwell') {
      car.dwellTicks--;
      if (car.dwellTicks <= 0) {
        car.mode = 'running';
        this.ring(car, 'departure', env);
      }
    }
    if (car.mode === 'running') {
      const breaker = this.brokenTruckInstigator(car, env);
      if (breaker !== null) {
        this.derail(car, 'broken_rail', [0, 0, 0], env);
        if (breaker >= 0) {
          car.creditPlayer = breaker;
          car.creditUntilTick = env.tick + DERAIL_CREDIT_TICKS;
        }
        return;
      }
      let blocked = false;
      for (const player of env.playerPositions) {
        const tangent = this.circuit ? routeSample(this.circuit, car.distance) : { headingX: 0, headingZ: car.direction };
        const ahead = (player[0] - x) * tangent.headingX + (player[2] - car.z) * tangent.headingZ;
        const lateral = (player[0] - x) * tangent.headingZ - (player[2] - car.z) * tangent.headingX;
        if (Math.abs(lateral) < 1.6 && ahead > CABLE_CAR_DIMENSIONS.lengthM / 2 && ahead < 18 && Math.abs(player[1] - car.position[1]) < 3) {
          this.ring(car, 'warning', env);
          if (ahead < CABLE_CAR_DIMENSIONS.lengthM / 2 + 4) blocked = true;
        }
      }
      const target = blocked ? 0 : CABLE_SPEED_MPS;
      car.speed = car.speed < target ? Math.min(target, car.speed + 0.8 * FIXED_STEP_SEC) : Math.max(target, car.speed - 2.5 * FIXED_STEP_SEC);
      if (this.circuit) {
        car.distance = (car.distance + car.speed * FIXED_STEP_SEC) % this.circuit.length;
        const pose = this.circuitPose(this.circuit, car.distance);
        car.position = pose.position;
        car.z = pose.position[2];
        car.rotation = pose.rotation;
        car.velocity = [pose.heading[0] * car.speed, 0, pose.heading[2] * car.speed];
        car.body.setNextKinematicTranslation(toRapierVector(car.position));
        car.body.setNextKinematicRotation(toRapierRotation(car.rotation));
        return;
      }
      const before = car.z;
      car.z += car.direction * car.speed * FIXED_STEP_SEC;
      for (const crossing of [30, 20, -16, -26]) {
        if ((before - crossing) * (car.z - crossing) < 0) this.ring(car, 'crossing', env);
      }
      const limitLow = TRACK_MIN_Z + CABLE_CAR_DIMENSIONS.lengthM / 2 + 1,
        limitHigh = TRACK_MAX_Z - CABLE_CAR_DIMENSIONS.lengthM / 2 - 1;
      if (car.z <= limitLow || car.z >= limitHigh) {
        car.z = clamp(car.z, limitLow, limitHigh);
        car.direction = car.direction === 1 ? -1 : 1;
        car.mode = 'dwell';
        car.dwellTicks = 180;
        car.speed = 0;
      }
    }
    if (this.circuit) return;
    const y = streetElevationAt(x, car.z);
    car.position = [x, y, car.z];
    car.rotation = this.cableCarRotation(x, car.z);
    car.velocity = [0, 0, car.direction * car.speed];
    car.body.setNextKinematicTranslation(toRapierVector(car.position));
    car.body.setNextKinematicRotation(toRapierRotation(car.rotation));
  }

  /** Throw the car off the rails into the street. */
  derail(car: CableCar, cause: 'broken_rail' | 'blast', deltaV: Vec3, env: { tick: number; emit(event: TrafficEvent): void }) {
    if (car.mode === 'derailed') {
      const mass = CABLE_CAR_DIMENSIONS.massKg;
      car.body.applyImpulse({ x: deltaV[0] * mass, y: deltaV[1] * mass, z: deltaV[2] * mass }, true);
      return;
    }
    car.mode = 'derailed';
    const forward = Math.max(car.speed, 3) * car.direction;
    const lateral = (car.trackIndex === 0 ? -1 : 1) * (1.2 + this.random.next());
    const heading = this.circuit ? routeSample(this.circuit, car.distance) : { headingX: 0, headingZ: 1 };
    const velocity: Vec3 = [
      lateral * heading.headingZ + forward * heading.headingX + deltaV[0],
      5.5 + deltaV[1],
      forward * heading.headingZ - lateral * heading.headingX + deltaV[2],
    ];
    car.body.setBodyType(R.RigidBodyType.Dynamic, true);
    car.body.setLinvel(toRapierVector(velocity), true);
    car.body.setAngvel({ x: -car.direction * 1.1, y: (this.random.next() - 0.5) * 1.6, z: lateral * 0.35 }, true);
    car.body.setAngularDamping(0.2);
    this.cableCarDerailments++;
    env.emit({ kind: 'cable_car_derailed', carIndex: car.index, position: copyVec3(car.position), velocity, cause, tick: env.tick });
  }

  /** Launch a dummy with a delta-v applied to every part (explosions, slings, melee). */
  launchDummy(dummy: CrashTestDummy, deltaV: Vec3, env: { tick: number; emit(event: TrafficEvent): void }) {
    const speed = Math.hypot(deltaV[0], deltaV[1], deltaV[2]);
    if (dummy.mode !== 'ragdoll') {
      dummy.mode = 'ragdoll';
      dummy.parts[0].body.setBodyType(R.RigidBodyType.Dynamic, true);
    }
    for (const part of dummy.parts) {
      const linvel = part.body.linvel();
      part.body.setLinvel({ x: linvel.x + deltaV[0], y: linvel.y + deltaV[1], z: linvel.z + deltaV[2] }, true);
    }
    dummy.settleTicks = 0;
    if (speed > 4) {
      dummy.launches++;
      this.dummyLaunches++;
      env.emit({ kind: 'dummy_launched', dummyIndex: dummy.index, position: copyVec3(dummy.parts[0].position), speed, tick: env.tick });
    }
  }

  private driveDummy(dummy: CrashTestDummy, env: TrafficEnvironment) {
    const torso = dummy.parts[0];
    if (dummy.mode === 'standing') {
      torso.body.setNextKinematicTranslation(toRapierVector([dummy.home[0], dummy.home[1] + DUMMY_TORSO_HEIGHT, dummy.home[2]]));
      torso.body.setNextKinematicRotation(toRapierRotation(quatFromYawPitch(dummy.yaw, 0)));
      return;
    }
    if (dummy.mode === 'ragdoll') {
      const v = torso.body.linvel();
      const speed = Math.hypot(v.x, v.y, v.z);
      dummy.settleTicks = speed < 0.6 ? dummy.settleTicks + 1 : 0;
      if (dummy.settleTicks >= 60) {
        dummy.mode = 'recovering';
        dummy.recoverTicks = 0;
        dummy.recoverFrom = copyVec3(torso.position);
        dummy.recoverFromRotation = torso.rotation;
        const x = clamp(torso.position[0], -95, 95),
          z = clamp(torso.position[2], -111, 79);
        const ground = Math.max(env.groundHeightAt(x, z), torso.position[1] - DUMMY_TORSO_HEIGHT);
        dummy.recoverTo = [x, ground + DUMMY_TORSO_HEIGHT, z];
        torso.body.setBodyType(R.RigidBodyType.KinematicPositionBased, true);
      }
      return;
    }
    // Staged get-up: rise and straighten over 40 ticks, then stand at the new spot.
    dummy.recoverTicks++;
    const t = clamp(dummy.recoverTicks / 40);
    const e = t * t * (3 - 2 * t);
    const position: Vec3 = [
      dummy.recoverFrom[0] + (dummy.recoverTo[0] - dummy.recoverFrom[0]) * e,
      dummy.recoverFrom[1] + (dummy.recoverTo[1] - dummy.recoverFrom[1]) * e,
      dummy.recoverFrom[2] + (dummy.recoverTo[2] - dummy.recoverFrom[2]) * e,
    ];
    torso.body.setNextKinematicTranslation(toRapierVector(position));
    torso.body.setNextKinematicRotation(toRapierRotation(interpolateQuat(dummy.recoverFromRotation, quatFromYawPitch(dummy.yaw, 0), e)));
    if (dummy.recoverTicks >= 40) {
      dummy.mode = 'standing';
      dummy.home = [dummy.recoverTo[0], dummy.recoverTo[1] - DUMMY_TORSO_HEIGHT, dummy.recoverTo[2]];
      dummy.recoveries++;
      this.dummyRecoveries++;
      env.emit({ kind: 'dummy_recovered', dummyIndex: dummy.index, position: copyVec3(dummy.home), tick: env.tick });
    }
  }

  /** Read poses after the Rapier step. Returns the number of non-finite bodies found. */
  readPoses(): number {
    let invalid = 0;
    for (const cab of this.cabs) {
      if (cab.mode === 'wrecked') readBodyPose(cab, cab.body);
      if (!isFiniteVec3(cab.position) || !isFiniteQuat(cab.rotation)) invalid++;
    }
    for (const car of this.cableCars) {
      if (car.mode === 'derailed') readBodyPose(car, car.body);
      if (!isFiniteVec3(car.position) || !isFiniteQuat(car.rotation)) invalid++;
    }
    for (const dummy of this.dummies)
      for (const part of dummy.parts) {
        part.position = fromRapierVector(part.body.translation());
        part.rotation = fromRapierRotation(part.body.rotation());
        if (!isFiniteVec3(part.position) || !isFiniteQuat(part.rotation)) invalid++;
      }
    return invalid;
  }

  get movingCabCount() {
    let count = 0;
    for (const cab of this.cabs) if (cab.mode === 'driving' && cab.speed > 0.5) count++;
    return count;
  }

  hashInto(hasher: StateHasher) {
    hasher.addInteger(this.cabs.length);
    for (const cab of this.cabs) {
      hasher.addInteger(cab.id);
      hasher.addNumber(cab.heat);
      hasher.addString(cab.thermal);
      hasher.addInteger(cab.fuseTick);
      hasher.addInteger(cab.ventTick);
      hasher.addInteger(cab.puppet);
      hasher.addBoolean(cab.thrownImpact);
      hasher.addVec3(cab.incoming);
      hasher.addInteger(cab.creditPlayer);
      hasher.addInteger(cab.creditUntilTick);
      hasher.addNumber(cab.distance);
      hasher.addNumber(cab.speed);
      hasher.addVec3(cab.position);
      hasher.addVec3(cab.rotation);
    }
    for (const car of this.cableCars) {
      hasher.addNumber(car.z);
      hasher.addNumber(car.speed);
      hasher.addVec3(car.position);
      hasher.addVec3(car.rotation);
      hasher.addString(car.mode);
    }
    for (const dummy of this.dummies) {
      hasher.addString(dummy.mode);
      hasher.addVec3(dummy.parts[0].position);
      hasher.addVec3(dummy.parts[0].rotation);
    }
  }
}
