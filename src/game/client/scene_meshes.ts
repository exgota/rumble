/**
 * Sends Three.js scene graphs (dummies, gadgets, viewmodels, ordnance) through the voxel
 * renderer's triangle-mesh pass, so they share its depth, sun shadow and temporal history.
 */
import * as THREE from 'three';
import type { MeshInstance, TriangleMeshData } from '../../render/v4/mesh_registry';
import type { RumbleV4Renderer } from '../../render/v4/renderer';

export interface CollectOptions {
  castsShadow?: boolean;
  /** Skip view culling, for geometry held at the eye. */
  alwaysVisible?: boolean;
  /** Applied on the left of every world matrix. */
  transform?: THREE.Matrix4;
}

interface Uploaded {
  version: number;
  /** One renderer mesh per material group. */
  parts: number[];
}

/** Keys per object: one per material group, or one per instance of an instanced mesh. */
const KEYS_PER_OBJECT = 1024;

export class SceneMeshes {
  private instances: MeshInstance[] = [];
  private readonly geometries = new WeakMap<THREE.BufferGeometry, Uploaded>();
  private readonly textures = new WeakMap<THREE.Texture, number>();
  private readonly keys = new WeakMap<THREE.Object3D, number>();
  private nextKey = 1;
  private readonly matrix = new THREE.Matrix4();
  private readonly local = new THREE.Matrix4();

  constructor(private readonly renderer: RumbleV4Renderer) {}

  begin() {
    this.instances = [];
  }

  /** Hand the frame's list to the renderer. */
  commit() {
    this.renderer.setMeshInstances(this.instances);
  }

  add(root: THREE.Object3D, options: CollectOptions = {}) {
    if (!root.visible) return;
    root.updateWorldMatrix(true, true);
    root.traverseVisible((object) => {
      if (object instanceof THREE.Mesh) this.addMesh(object, options);
    });
  }

  private addMesh(mesh: THREE.Mesh, options: CollectOptions) {
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const uploaded = this.upload(mesh.geometry);
    let key = this.keys.get(mesh);
    if (key === undefined) {
      key = this.nextKey++ * KEYS_PER_OBJECT;
      this.keys.set(mesh, key);
    }
    const instanced = mesh instanceof THREE.InstancedMesh ? mesh : null;
    const count = instanced ? Math.min(instanced.count, KEYS_PER_OBJECT) : 1;
    for (let index = 0; index < count; index++) {
      this.matrix.copy(mesh.matrixWorld);
      if (instanced) {
        instanced.getMatrixAt(index, this.local);
        this.matrix.multiply(this.local);
      }
      if (options.transform) this.matrix.premultiply(options.transform);
      const model = Float32Array.from(this.matrix.elements);
      uploaded.parts.forEach((id, part) => {
        const material = materials[Math.min(part, materials.length - 1)];
        // Outline shells rely on front-face culling, which this pass does not do.
        if (!material.visible || material.side === THREE.BackSide) return;
        this.instances.push({
          key: key + (instanced ? index : part),
          mesh: id,
          model,
          castsShadow: options.castsShadow !== false,
          alwaysVisible: options.alwaysVisible,
          ...this.surface(material),
        });
      });
    }
  }

  private upload(geometry: THREE.BufferGeometry): Uploaded {
    const position = geometry.getAttribute('position') as THREE.BufferAttribute;
    const existing = this.geometries.get(geometry);
    if (existing && existing.version === position.version) return existing;
    if (existing) for (const id of existing.parts) this.renderer.releaseTriangleMesh(id);
    if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
    const flat = (name: string, size: number) => {
      const attribute = geometry.getAttribute(name);
      if (!attribute) return null;
      const out = new Float32Array(attribute.count * size);
      for (let vertex = 0; vertex < attribute.count; vertex++)
        for (let axis = 0; axis < size; axis++) out[vertex * size + axis] = attribute.getComponent(vertex, axis);
      return out;
    };
    const data: TriangleMeshData = {
      positions: flat('position', 3)!,
      normals: flat('normal', 3)!,
      uvs: flat('uv', 2),
      colors: flat('color', 3),
    };
    const indices = geometry.index ? Array.from(geometry.index.array) : Array.from({ length: position.count }, (_, index) => index);
    const groups = geometry.groups.length > 1 ? geometry.groups : [{ start: 0, count: indices.length }];
    const uploaded: Uploaded = {
      version: position.version,
      parts: groups.map((group) =>
        this.renderer.registerTriangleMesh({ ...data, indices: indices.slice(group.start, group.start + group.count) })
      ),
    };
    this.geometries.set(geometry, uploaded);
    return uploaded;
  }

  private surface(material: THREE.Material) {
    const lit = material as THREE.MeshStandardMaterial & THREE.MeshPhongMaterial & THREE.MeshBasicMaterial;
    const color: [number, number, number] = lit.color ? [lit.color.r, lit.color.g, lit.color.b] : [1, 1, 1];
    let roughness = 0.6;
    let metalness = 0;
    let emissive = 0;
    if (lit.isMeshStandardMaterial) {
      // A roughness map holds values around the molded vinyl finish; the pass takes one number.
      roughness = lit.roughnessMap ? 0.46 * lit.roughness : lit.roughness;
      metalness = lit.metalness;
      if (lit.emissive) emissive = lit.emissiveIntensity * Math.max(lit.emissive.r, lit.emissive.g, lit.emissive.b);
    } else if (lit.isMeshPhongMaterial) {
      roughness = Math.sqrt(2 / (lit.shininess + 2));
    } else if (lit.isMeshBasicMaterial) {
      emissive = 1;
    }
    const fading = material.transparent || material.alphaToCoverage;
    return {
      texture: this.texture(lit.map),
      color,
      opacity: fading ? material.opacity : 1,
      roughness,
      metalness,
      emissive,
    };
  }

  private texture(map: THREE.Texture | null | undefined): number {
    if (!map) return 0;
    let id = this.textures.get(map);
    if (id === undefined) {
      id = this.renderer.registerMeshTexture(map.image as Parameters<RumbleV4Renderer['registerMeshTexture']>[0]);
      this.textures.set(map, id);
    }
    return id;
  }
}
