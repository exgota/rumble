/**
 * Smooth meshes for everything the weapons put into the world: rockets and shells, tracers,
 * breach charges, portals, winch cables, vortices and strike markers.
 */
import * as THREE from 'three';
import type { V4RenderSnapshot } from '../../sim/v4';
import type { Vec3 } from '../../shared/v4_protocol';
import type { SceneMeshes } from './scene_meshes';

const gunmetal = new THREE.MeshStandardMaterial({ color: 0x45464b, roughness: 0.4, metalness: 0.7 });
const terracotta = new THREE.MeshStandardMaterial({ color: 0xb9522f, roughness: 0.5 });
const brass = new THREE.MeshStandardMaterial({ color: 0xc19a5b, roughness: 0.3, metalness: 0.85 });
const amber = new THREE.MeshBasicMaterial({ color: 0xffa928 });
const hot = new THREE.MeshBasicMaterial({ color: 0xff5a2a });
const flash = new THREE.MeshBasicMaterial({ color: 0xffe2a6 });
const unitBox = new THREE.BoxGeometry(1, 1, 1);
const unitRod = new THREE.CylinderGeometry(1, 1, 1, 10);
const portalRing = new THREE.TorusGeometry(1, 0.045, 10, 48);
const strikeRing = new THREE.TorusGeometry(1, 0.05, 8, 36);

function box(material: THREE.Material, width: number, height: number, depth: number, z = 0) {
  const mesh = new THREE.Mesh(unitBox, material);
  mesh.scale.set(width, height, depth);
  mesh.position.z = z;
  return mesh;
}

function rocket(length: number, width: number, body: THREE.Material) {
  const group = new THREE.Group();
  group.add(box(body, width, width, length), box(brass, width * 1.2, width * 1.2, length * 0.18, length * 0.42), box(hot, width * 0.7, width * 0.7, length * 0.3, -length * 0.62));
  return group;
}

const projectiles: Record<V4RenderSnapshot['projectiles'][number]['kind'], () => THREE.Group> = {
  rocket: () => rocket(0.55, 0.11, gunmetal),
  faultline_rocket: () => rocket(0.45, 0.09, terracotta),
  deep_bore: () => rocket(0.9, 0.13, brass),
  mortar_shell: () => {
    const group = new THREE.Group();
    group.add(box(gunmetal, 0.2, 0.2, 0.24), box(amber, 0.22, 0.06, 0.06));
    return group;
  },
};

/** A pool of meshes keyed by simulation id, rebuilt from each snapshot. */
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

export class Ordnance {
  private readonly rounds = new Keyed<V4RenderSnapshot['projectiles'][number]>();
  private readonly charges = new Keyed<V4RenderSnapshot['charges'][number]>();
  private readonly cables = new Keyed<V4RenderSnapshot['winchCables'][number]>();
  private readonly vortices = new Keyed<V4RenderSnapshot['vortices'][number]>();
  private readonly strikes = new Keyed<V4RenderSnapshot['airstrikes'][number]>();
  private readonly portals = new Keyed<V4RenderSnapshot['portals'][number] & { id: number }>();
  private tracers: { mesh: THREE.Mesh; life: number }[] = [];
  private clock = 0;

  /** A brief streak from the muzzle to the point of impact. */
  tracer(from: Vec3, to: Vec3, beam: boolean) {
    const mesh = new THREE.Mesh(unitRod, beam ? amber : flash);
    const start = new THREE.Vector3(...from);
    const end = new THREE.Vector3(...to);
    // A round is a short streak near the far end; a cutter beam spans the whole line.
    if (!beam && start.distanceTo(end) > 6) start.lerp(end, 0.55);
    stretch(mesh, start, end, beam ? 0.018 : 0.012);
    this.tracers.push({ mesh, life: beam ? 0.09 : 0.06 });
  }

  present(snapshot: V4RenderSnapshot, seconds: number, meshes: SceneMeshes) {
    this.clock += seconds;
    this.rounds.sync(
      snapshot.projectiles,
      (round) => projectiles[round.kind](),
      (mesh, round) => {
        mesh.position.set(...round.position);
        mesh.lookAt(mesh.position.clone().add(new THREE.Vector3(...round.velocity)));
      },
      meshes
    );
    this.charges.sync(
      snapshot.charges,
      () => {
        const group = new THREE.Group();
        const lamp = box(amber, 0.07, 0.07, 0.04, 0.09);
        lamp.name = 'lamp';
        group.add(box(gunmetal, 0.26, 0.2, 0.14), box(terracotta, 0.28, 0.06, 0.15), lamp);
        return group;
      },
      (mesh, charge) => {
        mesh.position.set(...charge.position);
        const lamp = mesh.getObjectByName('lamp') as THREE.Mesh;
        lamp.material = charge.armed ? hot : amber;
        lamp.visible = !charge.armed || Math.floor(this.clock * 4) % 2 === 0;
      },
      meshes
    );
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
    this.portals.sync(
      snapshot.portals.map((portal) => ({ ...portal, id: portal.owner * 2 + portal.end })),
      () => new THREE.Mesh(portalRing, amber),
      (mesh, portal) => {
        const normal = new THREE.Vector3(...portal.normal);
        const up = new THREE.Vector3(...portal.up);
        const right = up.clone().cross(normal);
        mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up, normal));
        mesh.position.set(...portal.center).addScaledVector(normal, 0.04);
        mesh.scale.setScalar(portal.halfExtent);
      },
      meshes
    );
    this.tracers = this.tracers.filter((tracer) => {
      meshes.add(tracer.mesh, { castsShadow: false });
      return (tracer.life -= seconds) > 0;
    });
  }
}
