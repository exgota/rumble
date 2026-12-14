import R from '@dimforge/rapier3d-compat';
import type { BodyDescriptor, BodyTransform, MaterialKind, Vec3 } from '../shared/contracts.ts';
import { GRAVITY, IDENTITY, STEP, ZERO, add, length, scale, subtract, unit, vector } from './math.ts';

export interface Part extends BodyTransform {
  descriptor: BodyDescriptor;
  body: R.RigidBody;
  collider: R.Collider;
  previous: BodyTransform;
  supports: Part[];
  fallDirection: Vec3;
  damage: number;
  quietTicks: number;
  // The undamaged position stays fixed even after the bay falls away.
  origin: Vec3;
}

interface Story {
  columns: Part[];
  center: Vec3;
  tilt: Vec3;
  overload: number;
}

export const HOTEL = 1,
  RELAY = 2,
  VIADUCT = 3;
export const PIER: Vec3 = [23, 2.85, 5];

export class City {
  readonly world = new R.World({ x: 0, y: -GRAVITY, z: 0 });
  readonly events = new R.EventQueue(true);
  readonly parts: Part[] = [];
  readonly byCollider = new Map<number, Part>();
  readonly chunks: Part[] = [];
  readonly stories: Story[] = [];
  readonly cars: Part[] = [];
  readonly rockets: Part[] = [];
  readonly safe: Part;
  readonly ground: Part;
  readonly pier: Part;
  readonly hazards: Part[] = [];
  randomState: number;
  dirty = false;

  constructor(seed: number) {
    this.randomState = seed >>> 0;
    this.world.timestep = STEP;
    this.world.integrationParameters.maxCcdSubsteps = 3;
    this.ground = this.create([0, -2, 0], [1024, 2, 1024], 'static_ground', 'asphalt', 0);
    this.tower(HOTEL, -13, 3, 6);
    this.tower(RELAY, 13, 2, 7);
    this.safe = this.create([-11.55, 19.85, -5.5], [0.85, 0.84, 0.78], 'safe', 'gold_safe', 1281, {
      buildingId: HOTEL,
      floorIndex: 5,
      label: '1,281 KG',
    });

    let pier!: Part;
    for (let index = -4; index <= 5; index++) {
      const z = PIER[2] + index * 10;
      const support = this.chunk(
        [23, 2.85, z],
        [0.86, 2.85, 0.9],
        'steel',
        2500,
        VIADUCT,
        0,
        [this.ground],
        true,
        index === 0 ? 'NORTH PIER' : undefined
      );
      if (index === 0) pier = support;
      this.chunk([23, 6, z], [2.3, 0.3, 4.99], 'rebar_concrete', 4400, VIADUCT, 1, [support]);
    }
    this.pier = pier;
    for (let index = 0; index < 4; index++) {
      this.cars.push(
        this.create(
          [23, 7.73, 25 + index * 7.5],
          [1.55, 1.42, 3.55],
          'train_car',
          index ? 'train_gold' : 'train_engine',
          index ? 21500 : 36000,
          { label: index ? 'RESERVE' : 'MONEY TRAIN' }
        )
      );
    }
    this.create([-6, 0.73, 8], [1, 0.72, 2.15], 'vehicle', 'vehicle_taxi', 1340, {
      colorHex: 0xffbe17,
      label: 'TAXI',
    });
    this.create([8, 1.43, 2], [1.24, 1.42, 2.82], 'vehicle', 'vehicle_truck', 2900, { label: 'PARCEL' });
    this.create([4, 0.61, 12], [1, 0.6, 2.15], 'vehicle', 'vehicle_taxi', 1150, {
      colorHex: 0xef3025,
      label: 'SPORT',
    });
    this.hazards.push(
      this.create([-23, 1.45, 1], [1.48, 1.44, 3.8], 'hazard', 'vehicle_truck', 4800, {
        label: 'FUEL',
        colorHex: 0xd54820,
      })
    );
    for (const [x, z] of [
      [-17, 1],
      [-20, 3],
      [-25, 6],
      [-26, 10],
      [10, 8],
      [13, 10],
      [16, 8],
    ]) {
      this.hazards.push(this.create([x, 0.61, z], [0.41, 0.6, 0.41], 'hazard', 'hazard_barrel', 116));
    }
    for (const x of [-27, -24, -21]) {
      this.hazards.push(this.create([x, 1.32, 14], [1.17, 1.31, 1.05], 'hazard', 'hazard_transformer', 1600));
    }
    // Reserve descriptors once so renderer batches never need to be rebuilt.
    for (let index = 0; index < 4; index++) {
      const rocket = this.create([0, -10, 0], [0.09, 0.09, 0.09], 'projectile', 'steel', 12);
      rocket.body.setGravityScale(0, false);
      rocket.body.setEnabled(false);
      this.rockets.push(rocket);
    }
  }

  random() {
    this.randomState = (this.randomState + 0x6d2b79f5) >>> 0;
    let value = this.randomState;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  }

  create(
    pos: Vec3,
    halfExtents: Vec3,
    kind: BodyDescriptor['kind'],
    material: MaterialKind,
    mass: number,
    attributes: Partial<BodyDescriptor> = {}
  ): Part {
    const id = this.parts.length;
    const descriptor = { id, kind, material, halfExtents, mass, ...attributes };
    const fixed = kind === 'building_chunk' || kind === 'static_ground';
    const ragdoll = kind === 'ragdoll_part';
    const description = fixed ? R.RigidBodyDesc.fixed() : R.RigidBodyDesc.dynamic();
    const body = this.world.createRigidBody(
      description
        .setTranslation(...pos)
        .setCanSleep(true)
        .setCcdEnabled(kind !== 'static_ground' && kind !== 'building_chunk')
        .setLinearDamping(kind === 'projectile' ? 0 : fixed ? 0.47 : 0.14)
        .setAngularDamping(ragdoll ? 2.1 : 1.65)
    );
    const shape = kind === 'projectile' ? R.ColliderDesc.ball(0.09) : R.ColliderDesc.cuboid(...halfExtents);
    const collider = this.world.createCollider(
      shape
        .setMass(mass)
        .setFriction(0.87)
        // Bodies and cars bounce for show; structure stays dead so rubble settles.
        .setRestitution(ragdoll ? 0.3 : kind === 'vehicle' ? 0.16 : 0.04)
        .setActiveEvents(R.ActiveEvents.COLLISION_EVENTS),
      body
    );
    const state = { id, pos, rot: IDENTITY, linVel: ZERO, sleeping: fixed, detached: false, stressRatio: 0 };
    const part = {
      ...state,
      previous: state,
      descriptor,
      body,
      collider,
      origin: pos,
      supports: [],
      fallDirection: ZERO,
      quietTicks: 0,
      damage: 0,
    };
    this.parts.push(part);
    this.byCollider.set(collider.handle, part);
    return part;
  }

  private chunk(
    pos: Vec3,
    size: Vec3,
    material: MaterialKind,
    mass: number,
    buildingId: number,
    floorIndex: number,
    supports: Part[],
    isSupportColumn = false,
    label?: string
  ) {
    const part = this.create(pos, size, 'building_chunk', material, mass, {
      buildingId,
      floorIndex,
      isSupportColumn,
      label,
    });
    part.supports = supports;
    this.chunks.push(part);
    return part;
  }

  private tower(building: number, centerX: number, width: number, floors: number) {
    const hotel = building === HOTEL;
    const frame = hotel ? 'rebar_concrete' : 'steel';
    let deck: Part[] = [];
    for (let floor = 0; floor < floors; floor++) {
      const base = floor * 3.8;
      const story: Story = { center: [centerX, base, -8], columns: [], tilt: ZERO, overload: 0 };
      this.stories.push(story);
      const slabs: Part[] = [];
      for (let row = 0; row < 2; row++) {
        for (let bay = 0; bay < width; bay++) {
          const x = centerX + (bay - (width - 1) / 2) * 5,
            z = -10.5 + row * 5;
          const column = this.chunk(
            [x, base + 1.73, z],
            [0.39, 1.73, 0.39],
            frame,
            980,
            building,
            floor,
            [deck[row * width + bay] ?? this.ground],
            true
          );
          story.columns.push(column);
          const slab = this.chunk([x, base + 3.63, z], [2.49, 0.17, 2.49], 'concrete', 2050, building, floor, [
            column,
          ]);
          slabs.push(slab);
          // A recessed lobby leaves a full-height entrance under the street marquee.
          const front = row === 1;
          const marquee = front && !floor;
          const sign = front && !hotel && floor === floors - 1;
          this.chunk(
            [x, base + (marquee ? 2.96 : 1.73), front ? -3.12 : -12.88],
            [2.48, marquee ? 0.48 : 1.71, 0.11],
            sign || marquee ? 'signage' : (bay + floor) % 2 ? 'glass' : hotel ? 'brick' : 'concrete',
            marquee ? 260 : 510,
            building,
            floor,
            [slab],
            false,
            sign ? (bay ? 'FM' : 'RELAY') : marquee && bay === 1 && hotel ? 'MERIDIAN' : undefined
          );
          if (bay === 0 || bay === width - 1) {
            const edge = centerX + (bay === 0 ? -1 : 1) * (width * 2.5 - 0.12);
            this.chunk(
              [edge, base + 1.73, z],
              [0.11, 1.71, 2.24],
              hotel ? 'brick' : 'glass',
              450,
              building,
              floor,
              [slab]
            );
          }
          if (hotel && bay !== 1) {
            this.chunk(
              [x, base + 2.13, z + (front ? -2.36 : 2.36)],
              [1.5, 1.31, 0.09],
              'brick',
              390,
              building,
              floor,
              [slab]
            );
          }
        }
      }
      deck = slabs;
    }
    if (hotel) {
      const legs: Part[] = [];
      for (const dx of [-1, 1])
        for (const dz of [-1, 1]) {
          legs.push(
            this.chunk([centerX + dx, 23.8, -10.5 + dz], [0.14, 1, 0.14], 'steel', 140, building, floors, [
              deck[1],
            ])
          );
        }
      const tank = this.chunk(
        [centerX, 26.3, -10.5],
        [1.7, 1.5, 1.7],
        'steel',
        2700,
        building,
        floors,
        legs,
        false,
        'WATER'
      );
      this.chunk([centerX, 27.91, -10.5], [1.85, 0.11, 1.85], 'steel', 220, building, floors, [tank]);
    } else {
      this.chunk(
        [centerX, 24.7, -2.83],
        [4.9, 1.34, 0.16],
        'signage',
        620,
        building,
        floors - 1,
        deck.slice(width),
        false,
        'RELAY FM'
      );
    }
  }

  release(part: Part, direction: Vec3 = ZERO) {
    if (part.descriptor.kind !== 'building_chunk' || part.detached) return;
    part.detached = true;
    part.fallDirection = direction;
    part.sleeping = false;
    part.stressRatio = 1;
    part.body.setBodyType(R.RigidBodyType.Dynamic, true);
    part.body.enableCcd(true);
    const height = part.pos[1];
    const speed = 1.6 + height * 0.52;
    const jitter = () => (this.random() - 0.5) * 2.6;
    part.body.setLinvel(vector(add(scale(direction, speed), [jitter(), -0.45, jitter()])), true);
    part.body.setAngvel(
      vector([direction[2] * 0.8 + jitter() * 0.28, jitter() * 0.2, -direction[0] * 0.8 + jitter() * 0.28]),
      true
    );
    this.dirty = true;
  }

  // The graph is built in topological order. A slab needs a direct load path to
  // the ground. The remaining columns briefly carry the failing bay's load.
  resolveSupport(elapsed: number) {
    if (!this.dirty) return;
    this.dirty = false;
    let pending = false;
    for (const story of this.stories) {
      const remaining = story.columns.filter((column) => !column.detached && !column.supports[0].detached);
      if (remaining.length === story.columns.length) continue;
      const lost = story.columns.filter((column) => !remaining.includes(column));
      const offset = lost.reduce((sum, column) => add(sum, subtract(column.origin, story.center)), ZERO);
      if (length(story.tilt) === 0) story.tilt = unit([offset[0], 0, offset[2]]);
      // Pass the eccentricity up the failed stack in the same traversal.
      for (const column of lost) {
        if (length(column.fallDirection) === 0) column.fallDirection = story.tilt;
      }
      if (!remaining.length) continue;
      const load = story.columns.length / remaining.length;
      // Eccentric compression concentrates demand on the surviving edge.
      const demand = load * (1 + Math.hypot(offset[0], offset[2]) / (remaining.length * 16));
      story.overload += Math.max(0, demand - 1.43) * elapsed * 5;
      for (const column of remaining) {
        column.stressRatio = Math.min(1, column.damage + (demand - 1) * 0.65 + story.overload);
        if (story.overload + column.damage >= 1) this.release(column, story.tilt);
      }
      if (demand > 1.43 && story.overload < 1) pending = true;
    }
    for (const chunk of this.chunks) {
      if (chunk.detached || chunk.supports.some((parent) => !parent.detached)) continue;
      const inherited = chunk.supports[0].fallDirection;
      this.release(chunk, length(inherited) > 0 ? inherited : chunk.fallDirection);
    }
    this.dirty = pending || this.dirty;
  }

  dispose() {
    this.events.free();
    this.world.free();
  }
}
