/**
 * Everything the weapons put into the world. Ordnance a player has to read and dodge is 1.5 cm
 * micro-voxel sculpture (src/voxel/assets_ammo.ts) drawn by the voxel renderer: rocket warheads,
 * mortar shells and their fuse lamps, sticky C4 bricks with blinking armed lamps, portal discs
 * that open into the 3 m portal frame, carbine tracer slugs, the cutter's molten pool and its
 * shower of slag chunks and streaks, bounce sparks and the Grav Sling's grasp filaments. Each piece is sized from the same table as its
 * swept collision, so what you see is what hits.
 *
 * The thermal beam stays a smooth mesh (an amber jet flaring out of the emitter, an amber sheath
 * round a warm-white core, a crossed flare where it bites), and so do the sandbox toys: winch
 * cables, vortices and strike markers.
 */
import * as THREE from 'three';
import type { RumbleV4Renderer } from '../../render/v4/renderer';
import type { V4RenderSnapshot } from '../../sim/v4';
import { ORDNANCE_DIMENSIONS } from '../../sim/v4/ordnance_dimensions';
import type { Quat, Vec3 } from '../../shared/v4_protocol';
import { buildOrdnanceVoxelAsset, type OrdnanceAssetName } from '../../voxel/assets';
import { GRASP_FILAMENT_LINK_M, PORTAL_RIM_STAGES } from '../../voxel/assets_ammo';
import type { SceneMeshes } from './scene_meshes';

const gunmetal = new THREE.MeshStandardMaterial({ color: 0x45464b, roughness: 0.4, metalness: 0.7 });
const brass = new THREE.MeshStandardMaterial({ color: 0xc19a5b, roughness: 0.3, metalness: 0.85 });
const amber = new THREE.MeshBasicMaterial({ color: 0xffa928 });
const beamCore = new THREE.MeshBasicMaterial({ color: 0xfff0d2 });
const hot = new THREE.MeshBasicMaterial({ color: 0xff5a2a });
/** The cutter's plasma: lit well past the amber of tracers and filaments, so the jet reads as fierce. */
const plasma = new THREE.MeshStandardMaterial({ color: 0xffa02a, emissive: 0xff9024, emissiveIntensity: 3, roughness: 1, metalness: 0 });
const plasmaCore = new THREE.MeshStandardMaterial({ color: 0xfff0d2, emissive: 0xfff0d2, emissiveIntensity: 5, roughness: 1, metalness: 0 });
const unitBox = new THREE.BoxGeometry(1, 1, 1);
const unitRod = new THREE.CylinderGeometry(1, 1, 1, 10);
/** A cone narrowing toward +Y, for the cutter's torch jet. */
const unitJet = new THREE.CylinderGeometry(0.35, 1, 1, 10);
const strikeRing = new THREE.TorusGeometry(1, 0.05, 8, 36);

const GRAVITY = 9.81;

function box(material: THREE.Material, width: number, height: number, depth: number) {
  const mesh = new THREE.Mesh(unitBox, material);
  mesh.scale.set(width, height, depth);
  return mesh;
}

/** Rotation taking +Z to `forward` (and +Y as close to `up` as it allows). */
export function lookRotation(forward: Vec3, up: Vec3 = [0, 1, 0]): Quat {
  const f = new THREE.Vector3(...forward).normalize();
  let u = new THREE.Vector3(...up);
  if (Math.abs(f.dot(u.clone().normalize())) > 0.999) u = new THREE.Vector3(1, 0, 0);
  const right = u.clone().cross(f).normalize();
  const trueUp = f.clone().cross(right);
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, trueUp, f)).toArray() as Quat;
}

/** Rotation putting +Y on a surface normal, +Z up the wall (or north on a floor). */
export function surfaceRotation(normal: Vec3): Quat {
  const n = new THREE.Vector3(...normal).normalize();
  const reference = Math.abs(n.y) > 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
  const forward = reference.addScaledVector(n, -reference.dot(n)).normalize();
  const right = n.clone().cross(forward);
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, n, forward)).toArray() as Quat;
}

const spinAbout = (axis: Vec3, angle: number): Quat => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(...axis), angle).toArray() as Quat;
const compose = (a: Quat, b: Quat): Quat => new THREE.Quaternion(...a).multiply(new THREE.Quaternion(...b)).toArray() as Quat;

/**
 * Voxel entities for ordnance, keyed by what they show. A key keeps its entity while it is placed
 * every frame (so its motion history stays its own); keys not placed this frame are hidden and
 * their entities return to the pool of their asset.
 */
class VoxelOrdnancePool {
  private readonly live = new Map<string, { asset: OrdnanceAssetName; id: number }>();
  private readonly free = new Map<OrdnanceAssetName, number[]>();
  private placed = new Set<string>();

  constructor(private readonly renderer: RumbleV4Renderer) {}

  begin() {
    this.placed = new Set();
  }

  place(key: string, asset: OrdnanceAssetName, position: Vec3, rotation: Quat) {
    let entry = this.live.get(key);
    if (entry && entry.asset !== asset) {
      this.release(key, entry);
      entry = undefined;
    }
    if (!entry) {
      const id = this.free.get(asset)?.pop() ?? this.create(asset);
      entry = { asset, id };
      this.live.set(key, entry);
    }
    this.placed.add(key);
    this.renderer.setEntityTransform(entry.id, position, rotation);
    this.renderer.setEntityVisible(entry.id, true);
  }

  end() {
    for (const [key, entry] of this.live) if (!this.placed.has(key)) this.release(key, entry);
  }

  /** Entities currently shown, by asset (for inspection). */
  counts() {
    const counts: Partial<Record<OrdnanceAssetName, number>> = {};
    for (const entry of this.live.values()) counts[entry.asset] = (counts[entry.asset] ?? 0) + 1;
    return counts;
  }

  private create(asset: OrdnanceAssetName) {
    const built = buildOrdnanceVoxelAsset(asset);
    return this.renderer.addVoxelEntity(built.volume, { pivot: built.pivot, castsShadow: false });
  }

  private release(key: string, entry: { asset: OrdnanceAssetName; id: number }) {
    this.renderer.setEntityVisible(entry.id, false);
    this.live.delete(key);
    const list = this.free.get(entry.asset) ?? [];
    list.push(entry.id);
    this.free.set(entry.asset, list);
  }
}

/** A Three.js pool keyed by simulation id, rebuilt from each snapshot (sandbox toys). */
class Keyed<Item extends { id: number }> {
  private readonly meshes = new Map<number, THREE.Object3D>();

  sync(items: readonly Item[], create: (item: Item) => THREE.Object3D, place: (mesh: THREE.Object3D, item: Item) => void, meshes: SceneMeshes) {
    const present = new Set<number>();
    for (const item of items) {
      present.add(item.id);
      let mesh = this.meshes.get(item.id);
      if (!mesh) {
        mesh = create(item);
        this.meshes.set(item.id, mesh);
      }
      place(mesh, item);
      meshes.add(mesh, { castsShadow: false });
    }
    for (const id of this.meshes.keys()) if (!present.has(id)) this.meshes.delete(id);
  }
}

function stretch(mesh: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3, radius: number) {
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  mesh.scale.set(radius, Math.max(0.001, a.distanceTo(b)), radius);
  mesh.quaternion.setFromUnitVectors(THREE.Object3D.DEFAULT_UP, b.clone().sub(a).normalize());
}

interface Flight {
  key: string;
  from: Vec3;
  to: Vec3;
  age: number;
  seconds: number;
}

interface Particle {
  key: string;
  asset: OrdnanceAssetName;
  position: Vec3;
  velocity: Vec3;
  /** Tumble rates about X and Y; null for a streak that flies point first. */
  spin: Vec3 | null;
  age: number;
  life: number;
}

interface PortalShow {
  /** Seconds since the disc left the muzzle. */
  age: number;
  /** Seconds the disc flies before the frame opens. */
  flight: number;
  from: Vec3;
  center: Vec3;
}

/** Where a Grav Sling hold is drawn this frame: from the muzzle to the held point. */
export interface GraspDraw {
  from: Vec3;
  to: Vec3;
}

export interface ChargeSurfaceProbe {
  (position: Vec3): Vec3 | null;
}

const PORTAL_OPEN_SECONDS = 0.24;

export class Ordnance {
  private readonly voxels: VoxelOrdnancePool;
  private readonly cables = new Keyed<V4RenderSnapshot['winchCables'][number]>();
  private readonly vortices = new Keyed<V4RenderSnapshot['vortices'][number]>();
  private readonly strikes = new Keyed<V4RenderSnapshot['airstrikes'][number]>();
  private beams: { group: THREE.Group; life: number; bite: { at: Vec3; normal: Vec3 } | null }[] = [];
  private tracers: Flight[] = [];
  private particles: Particle[] = [];
  /** Brief molten flashes on a surface: where a portal shot fizzled. */
  private flashes: { key: string; at: Vec3; normal: Vec3; life: number }[] = [];
  private readonly portalShows = new Map<string, PortalShow>();
  private readonly chargeNormals = new Map<number, Vec3>();
  private clock = 0;
  private serial = 0;

  constructor(renderer: RumbleV4Renderer) {
    this.voxels = new VoxelOrdnancePool(renderer);
  }

  /**
   * A hitscan shot: the carbine throws a tracer slug from the muzzle to the impact; the cutter
   * draws its beam and spits molten slag where it bites.
   */
  tracer(from: Vec3, to: Vec3, beam: boolean, struck = true) {
    if (beam) {
      const group = new THREE.Group();
      const start = new THREE.Vector3(...from);
      const end = new THREE.Vector3(...to);
      const along = end.clone().sub(start).normalize();
      const sheath = new THREE.Mesh(unitRod, plasma);
      const core = new THREE.Mesh(unitRod, plasmaCore);
      stretch(sheath, start, end, 0.024);
      stretch(core, start, end, 0.012);
      // The torch jet: a cone of plasma flaring out of the emitter, narrowing into the beam.
      const jetEnd = start.clone().addScaledVector(along, 0.2);
      const jet = new THREE.Mesh(unitJet, plasma);
      const jetCore = new THREE.Mesh(unitJet, plasmaCore);
      stretch(jet, start, jetEnd, 0.042);
      stretch(jetCore, start, jetEnd, 0.022);
      group.add(sheath, core, jet, jetCore);
      let bite: { at: Vec3; normal: Vec3 } | null = null;
      if (struck) {
        // A crossed flare where the jet bites, square to the beam.
        const back = along.clone().negate();
        const at = end.clone().addScaledVector(back, 0.05);
        const turn = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), back);
        for (const [width, height, material] of [[0.42, 0.026, plasma], [0.026, 0.42, plasma], [0.2, 0.012, plasmaCore], [0.012, 0.2, plasmaCore]] as const) {
          const flare = box(material, width, height, 0.004);
          flare.position.copy(at);
          flare.quaternion.copy(turn);
          group.add(flare);
        }
        bite = { at: end.clone().addScaledVector(back, 0.012).toArray(), normal: back.toArray() };
        this.slag(to, [from[0] - to[0], from[1] - to[1], from[2] - to[2]]);
      }
      this.beams.push({ group, life: 0.09, bite });
      return;
    }
    const length = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
    this.tracers.push({ key: `tracer:${this.serial++}`, from, to, age: 0, seconds: Math.max(0.03, length / ORDNANCE_DIMENSIONS.carbineTracer.speedMps) });
  }

  /**
   * Molten metal thrown back off a cut: a fan of bright streaks sprayed back toward the cutter and
   * out across the face, flying point first, and a few heavy chunks that tumble and drop.
   */
  slag(at: Vec3, back: Vec3) {
    const n = new THREE.Vector3(...back).normalize();
    const side = new THREE.Vector3(0, 1, 0).cross(n);
    if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
    side.normalize();
    const lift = n.clone().cross(side).normalize();
    for (let index = 0; index < 16; index++) {
      const a = this.serial * 1.7 + index * 2.39;
      const chunk = index < 2;
      const spread = (chunk ? 0.9 : 2.4) * (0.55 + 0.45 * Math.abs(Math.sin(a * 1.9)));
      const speed = chunk ? 1.4 : 2.2 + 1.3 * Math.abs(Math.cos(a * 0.7));
      const velocity = n.clone().multiplyScalar(speed)
        .addScaledVector(side, Math.sin(a) * spread)
        .addScaledVector(lift, Math.cos(a) * spread * 0.6 + (chunk ? 1.2 : 0.9));
      this.particles.push({
        key: `slag:${this.serial++}`,
        asset: chunk ? 'molten_slag' : 'slag_streak',
        position: [at[0] + n.x * 0.03, at[1] + n.y * 0.03, at[2] + n.z * 0.03],
        velocity: velocity.toArray(),
        spin: chunk ? [Math.sin(a) * 9, 7, Math.cos(a) * 9] : null,
        age: 0,
        life: chunk ? 0.6 + 0.25 * Math.abs(Math.sin(a * 3.1)) : 0.28 + 0.2 * Math.abs(Math.sin(a * 2.3)),
      });
    }
  }

  /**
   * Sparks thrown back off a struck surface along `back`: a round ringing off a car body, a portal
   * shot fizzling on a surface that cannot hold it. Embers fly point first, fall and wink out.
   */
  sparkSpray(at: Vec3, back: Vec3, count: number, speed: number) {
    const n = new THREE.Vector3(...back).normalize();
    const side = new THREE.Vector3(0, 1, 0).cross(n);
    if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
    side.normalize();
    const lift = n.clone().cross(side).normalize();
    for (let index = 0; index < count; index++) {
      const a = this.serial * 1.3 + index * 2.39;
      const velocity = n.clone().multiplyScalar(speed * (0.6 + 0.4 * Math.abs(Math.cos(a * 0.7))))
        .addScaledVector(side, Math.sin(a) * speed * 0.55)
        .addScaledVector(lift, Math.cos(a) * speed * 0.35 + speed * 0.3);
      this.particles.push({
        key: `spark:${this.serial++}`,
        asset: 'ember_spark',
        position: [at[0] + n.x * 0.03, at[1] + n.y * 0.03, at[2] + n.z * 0.03],
        velocity: velocity.toArray(),
        spin: null,
        age: 0,
        life: 0.22 + 0.2 * Math.abs(Math.sin(a * 2.3)),
      });
    }
  }

  /** A portal shot that found nothing to hold: a flash on the surface and a burst of sparks off it. */
  portalFizzle(at: Vec3, normal: Vec3) {
    this.flashes.push({ key: `fizzle:${this.serial++}`, at: [at[0] + normal[0] * 0.02, at[1] + normal[1] * 0.02, at[2] + normal[2] * 0.02], normal, life: 0.3 });
    this.sparkSpray(at, normal, 22, 3.2);
  }

  /** A mortar shell's first bounce: a fan of embers off the street. */
  bounceSparks(at: Vec3) {
    for (let index = 0; index < 7; index++) {
      const a = (index / 7) * Math.PI * 2 + this.serial * 0.37;
      this.particles.push({
        key: `spark:${this.serial++}`,
        asset: 'ember_spark',
        position: [at[0], at[1] + 0.05, at[2]],
        velocity: [Math.cos(a) * 2.6, 2.2 + Math.abs(Math.sin(a * 2.3)) * 1.6, Math.sin(a) * 2.6],
        spin: [11, 3, 7] as Vec3,
        age: 0,
        life: 0.45,
      });
    }
  }

  /** A portal was placed: its disc flies from the muzzle and opens into the rim. */
  portalPlaced(owner: number, end: 0 | 1, from: Vec3, center: Vec3) {
    const distance = Math.hypot(center[0] - from[0], center[1] - from[1], center[2] - from[2]);
    this.portalShows.set(`${owner}:${end}`, { age: 0, flight: distance / ORDNANCE_DIMENSIONS.portalDisc.speedMps, from, center });
  }

  /** How far a portal's aperture has opened, 0 while its disc is in flight to 1 once fully open. */
  portalOpening(owner: number, end: 0 | 1): number {
    const show = this.portalShows.get(`${owner}:${end}`);
    if (!show) return 1;
    return Math.max(0, Math.min(1, (show.age - show.flight) / PORTAL_OPEN_SECONDS));
  }

  /** Entities shown by asset, for inspection and tests. */
  counts() {
    return this.voxels.counts();
  }

  present(snapshot: V4RenderSnapshot, seconds: number, meshes: SceneMeshes, options: { grasp?: GraspDraw | null; chargeSurface?: ChargeSurfaceProbe } = {}) {
    this.clock += seconds;
    const voxels = this.voxels;
    voxels.begin();

    // Rockets and shells in flight, sized one to one with their swept collision spheres.
    for (const round of snapshot.projectiles) {
      const speed = Math.hypot(...round.velocity);
      const facing = lookRotation(speed > 1e-3 ? round.velocity : [0, 0, 1]);
      if (round.kind === 'mortar_shell') {
        const tumble = compose(facing, spinAbout([1, 0, 0], this.clock * 9 + round.id));
        voxels.place(`round:${round.id}`, 'mortar_shell', round.position, tumble);
        if ((this.clock * 6 + round.id * 0.3) % 1 < 0.5) voxels.place(`round:${round.id}:lamp`, 'mortar_shell_lamp', round.position, tumble);
      } else {
        voxels.place(`round:${round.id}`, round.kind, round.position, compose(facing, spinAbout([0, 0, 1], this.clock * 4)));
      }
    }

    // Sticky C4: lies flush on what it stuck to, the armed lamp blinking.
    const charges = new Set<number>();
    for (const charge of snapshot.charges) {
      charges.add(charge.id);
      let rotation: Quat;
      if (charge.stuck) {
        let normal = this.chargeNormals.get(charge.id);
        if (!normal) {
          normal = options.chargeSurface?.(charge.position) ?? [0, 1, 0];
          this.chargeNormals.set(charge.id, normal);
        }
        rotation = surfaceRotation(normal);
      } else {
        this.chargeNormals.delete(charge.id);
        rotation = compose(spinAbout([0, 1, 0], this.clock * 5 + charge.id), spinAbout([1, 0, 0], this.clock * 7));
      }
      voxels.place(`charge:${charge.id}`, 'breach_charge', charge.position, rotation);
      if (charge.armed && (this.clock * 4 + charge.id * 0.25) % 1 < 0.5) voxels.place(`charge:${charge.id}:lamp`, 'breach_charge_lamp', charge.position, rotation);
    }
    for (const id of this.chargeNormals.keys()) if (!charges.has(id)) this.chargeNormals.delete(id);

    // Portals: the disc in flight, then the rim opening in four stages.
    const open = new Set<string>();
    for (const portal of snapshot.portals) {
      const key = `${portal.owner}:${portal.end}`;
      const rimEnd = portal.end === 0 ? 'a' : 'b';
      open.add(key);
      const show = this.portalShows.get(key);
      const normal = new THREE.Vector3(...portal.normal);
      const up = new THREE.Vector3(...portal.up);
      const facing = lookRotation(portal.normal, portal.up);
      const center: Vec3 = new THREE.Vector3(...portal.center).addScaledVector(normal, 0.03).toArray();
      if (show) {
        show.age += seconds;
        if (show.age < show.flight) {
          const t = show.age / show.flight;
          const at: Vec3 = [show.from[0] + (show.center[0] - show.from[0]) * t, show.from[1] + (show.center[1] - show.from[1]) * t, show.from[2] + (show.center[2] - show.from[2]) * t];
          const travel: Vec3 = [show.center[0] - show.from[0], show.center[1] - show.from[1], show.center[2] - show.from[2]];
          voxels.place(`portal:${key}:disc`, 'portal_disc', at, compose(lookRotation(travel, up.toArray()), spinAbout([0, 0, 1], this.clock * 22)));
          continue;
        }
        const opening = (show.age - show.flight) / PORTAL_OPEN_SECONDS;
        const stage = Math.min(PORTAL_RIM_STAGES.length - 1, Math.floor(opening * PORTAL_RIM_STAGES.length));
        voxels.place(`portal:${key}`, `portal_rim_${rimEnd}_${stage}` as OrdnanceAssetName, center, compose(facing, spinAbout([0, 0, 1], (1 - Math.min(1, opening)) * 1.6)));
        if (opening >= 1) this.portalShows.delete(key);
      } else voxels.place(`portal:${key}`, `portal_rim_${rimEnd}_3` as OrdnanceAssetName, center, facing);
    }
    for (const key of this.portalShows.keys()) if (!open.has(key)) this.portalShows.delete(key);

    // Carbine tracer slugs racing from the muzzle to the impact.
    this.tracers = this.tracers.filter((tracer) => {
      tracer.age += seconds;
      const t = Math.min(1, tracer.age / tracer.seconds);
      const direction: Vec3 = [tracer.to[0] - tracer.from[0], tracer.to[1] - tracer.from[1], tracer.to[2] - tracer.from[2]];
      const lead = Math.min(1, t);
      voxels.place(tracer.key, 'carbine_tracer', [tracer.from[0] + direction[0] * lead, tracer.from[1] + direction[1] * lead, tracer.from[2] + direction[2] * lead], lookRotation(direction));
      return tracer.age < tracer.seconds + 1 / 60;
    });

    // Slag and sparks fall under gravity and wink out; streaks fly point first.
    this.particles = this.particles.filter((particle) => {
      particle.age += seconds;
      particle.velocity[1] -= GRAVITY * seconds;
      for (let a = 0; a < 3; a++) particle.position[a] += particle.velocity[a] * seconds;
      const turn = particle.spin
        ? compose(spinAbout([1, 0, 0], particle.spin[0] * particle.age), spinAbout([0, 1, 0], particle.spin[1] * particle.age))
        : lookRotation(particle.velocity);
      if (particle.age < particle.life) voxels.place(particle.key, particle.asset, particle.position, turn);
      return particle.age < particle.life;
    });

    this.flashes = this.flashes.filter((flash) => {
      flash.life -= seconds;
      if (flash.life > 0) voxels.place(flash.key, 'cut_glow', flash.at, lookRotation(flash.normal));
      return flash.life > 0;
    });

    // The molten pool glows where a live cutter beam bites.
    this.beams.forEach((beam, index) => {
      if (beam.bite && beam.life > 0) voxels.place(`cut:${index}`, 'cut_glow', beam.bite.at, lookRotation(beam.bite.normal));
    });

    // Grav Sling: three amber filaments arc from the claws round the held prop.
    if (options.grasp) this.grasp(options.grasp);

    voxels.end();

    this.cables.sync(
      snapshot.winchCables,
      () => new THREE.Mesh(unitRod, gunmetal),
      (mesh, cable) => stretch(mesh, new THREE.Vector3(...cable.a), new THREE.Vector3(...cable.b), 0.025),
      meshes
    );
    this.vortices.sync(
      snapshot.vortices,
      () => {
        const group = new THREE.Group();
        for (let ring = 0; ring < 3; ring++) group.add(new THREE.Mesh(strikeRing, ring === 1 ? amber : brass));
        return group;
      },
      (mesh, vortex) => {
        mesh.position.set(...vortex.center);
        mesh.children.forEach((ring, index) => {
          ring.scale.setScalar(vortex.radius * (0.18 + index * 0.1));
          ring.rotation.set(vortex.ageSec * (2 + index), vortex.ageSec * (3 - index), index);
        });
      },
      meshes
    );
    this.strikes.sync(
      snapshot.airstrikes,
      () => {
        const group = new THREE.Group();
        const marker = new THREE.Mesh(strikeRing, hot);
        marker.rotation.x = Math.PI / 2;
        const rod = box(gunmetal, 0.3, 4, 0.3);
        rod.name = 'rod';
        group.add(marker, rod);
        return group;
      },
      (mesh, strike) => {
        mesh.position.set(...strike.position);
        mesh.children[0].scale.setScalar(0.6 + 0.5 * Math.min(1, strike.secondsLeft));
        mesh.getObjectByName('rod')!.position.y = 2 + strike.secondsLeft * 28;
      },
      meshes
    );
    this.beams = this.beams.filter((beam) => {
      meshes.add(beam.group, { castsShadow: false });
      return (beam.life -= seconds) > 0;
    });
  }

  private grasp({ from, to }: GraspDraw) {
    const start = new THREE.Vector3(...from);
    const end = new THREE.Vector3(...to);
    const axis = end.clone().sub(start);
    const length = axis.length();
    if (length < 0.3) return;
    axis.normalize();
    const side = new THREE.Vector3(0, 1, 0).cross(axis).normalize();
    if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
    const lift = axis.clone().cross(side).normalize();
    const links = Math.min(48, Math.ceil(length / GRASP_FILAMENT_LINK_M));
    for (let strand = 0; strand < 3; strand++) {
      const angle = (strand / 3) * Math.PI * 2 + this.clock * 2.2;
      const bow = side.clone().multiplyScalar(Math.cos(angle)).addScaledVector(lift, Math.sin(angle));
      const point = (t: number) => start.clone().lerp(end, t).addScaledVector(bow, Math.sin(Math.PI * t) * (0.18 + 0.12 * length / 8) + 0.03 * Math.sin(this.clock * 17 + t * 9 + strand));
      for (let link = 0; link < links; link++) {
        const a = point(link / links);
        const b = point((link + 1) / links);
        const mid: Vec3 = a.clone().add(b).multiplyScalar(0.5).toArray();
        this.voxels.place(`grasp:${strand}:${link}`, 'grasp_filament', mid, lookRotation(b.clone().sub(a).toArray()));
      }
    }
  }
}
