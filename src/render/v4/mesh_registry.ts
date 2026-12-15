/**
 * CPU side of the triangle-mesh pass: interleaved geometry, per-frame instance rows with motion
 * history, view culling and the tight sun matrix around whatever casts.
 */
import type { MeshDraw } from './backend';
import { add, invert, lookAt, multiply, orthographic, scale, transformPoint, type Mat4 } from './math';
import { MAX_MESH_INSTANCES, MESH_INSTANCE_FLOATS, MESH_VERTEX_FLOATS } from './shader_constants';
import type { Vec3 } from '../../shared/v4_protocol';

export interface TriangleMeshData {
  positions: ArrayLike<number>;
  normals: ArrayLike<number>;
  uvs?: ArrayLike<number> | null;
  /** Linear RGB per vertex. */
  colors?: ArrayLike<number> | null;
  indices?: ArrayLike<number> | null;
}

export interface MeshInstance {
  /** Stable across frames; motion vectors follow it. */
  key: number;
  mesh: number;
  texture: number;
  /** Column-major local-to-world. */
  model: ArrayLike<number>;
  /** Linear RGB. */
  color: readonly [number, number, number];
  /** Below 1 the surface is screen-door dissolved, which temporal resolve smooths. */
  opacity: number;
  roughness: number;
  metalness: number;
  emissive: number;
  castsShadow: boolean;
  /** Skip view culling, for viewmodels held at the eye. */
  alwaysVisible?: boolean;
}

export interface MeshFrame {
  instances: Float32Array;
  count: number;
  draws: MeshDraw[];
  /** Null when nothing casts. */
  shadowViewProj: Mat4 | null;
}

interface Bounds {
  min: Vec3;
  max: Vec3;
}

/** Casters farther than this from the focus of the group keep no contact shadow. */
const MAXIMUM_SHADOW_RADIUS_M = 16;

export class MeshRegistry {
  instances: readonly MeshInstance[] = [];
  private readonly bounds = new Map<number, Bounds>();
  private readonly rows = new Float32Array(MAX_MESH_INSTANCES * MESH_INSTANCE_FLOATS);
  private previous = new Map<number, { frame: number; model: Float32Array }>();
  private nextMesh = 1;
  private nextTexture = 1;

  addMesh(data: TriangleMeshData): { id: number; vertices: Float32Array; indices: Uint32Array } {
    const count = data.positions.length / 3;
    const vertices = new Float32Array(count * MESH_VERTEX_FLOATS);
    const min: Vec3 = [Infinity, Infinity, Infinity];
    const max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let v = 0; v < count; v++) {
      const o = v * MESH_VERTEX_FLOATS;
      for (let axis = 0; axis < 3; axis++) {
        const value = data.positions[v * 3 + axis];
        vertices[o + axis] = value;
        vertices[o + 3 + axis] = data.normals[v * 3 + axis];
        vertices[o + 8 + axis] = data.colors ? data.colors[v * 3 + axis] : 1;
        if (value < min[axis]) min[axis] = value;
        if (value > max[axis]) max[axis] = value;
      }
      if (data.uvs) {
        vertices[o + 6] = data.uvs[v * 2];
        // Canvas textures are stored top row first.
        vertices[o + 7] = 1 - data.uvs[v * 2 + 1];
      }
    }
    const indices = data.indices ? Uint32Array.from(data.indices) : Uint32Array.from({ length: count }, (_, i) => i);
    const id = this.nextMesh++;
    this.bounds.set(id, { min, max });
    return { id, vertices, indices };
  }

  removeMesh(id: number): void {
    this.bounds.delete(id);
  }

  addTexture(): number {
    return this.nextTexture++;
  }

  build(frame: number, sunDirection: Vec3, inView: (min: Vec3, max: Vec3) => boolean): MeshFrame {
    const draws: MeshDraw[] = [];
    const history = new Map<number, { frame: number; model: Float32Array }>();
    const castMin: Vec3 = [Infinity, Infinity, Infinity];
    const castMax: Vec3 = [-Infinity, -Infinity, -Infinity];
    let count = 0;
    let casters = false;
    for (const instance of this.instances) {
      const local = this.bounds.get(instance.mesh);
      if (!local || count >= MAX_MESH_INSTANCES || instance.opacity <= 0) continue;
      const model = Float32Array.from(instance.model);
      const o = count * MESH_INSTANCE_FLOATS;
      const last = this.previous.get(instance.key);
      this.rows.set(model, o);
      this.rows.set(last && last.frame === frame - 1 ? last.model : model, o + 16);
      // Normals need the inverse transpose, because props are built from unevenly scaled boxes.
      const inverse = invert(new Float32Array(16), model);
      for (let column = 0; column < 4; column++) for (let row = 0; row < 4; row++) this.rows[o + 32 + column * 4 + row] = inverse[row * 4 + column];
      this.rows.set([...instance.color, instance.opacity, instance.roughness, instance.metalness, instance.emissive, instance.texture ? 1 : 0], o + 48);
      history.set(instance.key, { frame, model });
      const min: Vec3 = [Infinity, Infinity, Infinity];
      const max: Vec3 = [-Infinity, -Infinity, -Infinity];
      for (let corner = 0; corner < 8; corner++) {
        const p = transformPoint(model, [corner & 1 ? local.max[0] : local.min[0], corner & 2 ? local.max[1] : local.min[1], corner & 4 ? local.max[2] : local.min[2]]);
        for (let axis = 0; axis < 3; axis++) {
          min[axis] = Math.min(min[axis], p[axis]);
          max[axis] = Math.max(max[axis], p[axis]);
        }
      }
      const visible = instance.alwaysVisible === true || inView(min, max);
      if (instance.castsShadow) {
        casters = true;
        for (let axis = 0; axis < 3; axis++) {
          castMin[axis] = Math.min(castMin[axis], min[axis]);
          castMax[axis] = Math.max(castMax[axis], max[axis]);
        }
      }
      if (visible || instance.castsShadow) draws.push({ mesh: instance.mesh, texture: instance.texture, instance: count, castsShadow: instance.castsShadow, visible });
      count++;
    }
    this.previous = history;
    return { instances: this.rows, count, draws, shadowViewProj: casters ? sunMatrix(castMin, castMax, sunDirection) : null };
  }
}

function sunMatrix(min: Vec3, max: Vec3, sunDirection: Vec3): Mat4 {
  const center: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const radius = Math.min(MAXIMUM_SHADOW_RADIUS_M, Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2 + 0.75);
  const up: Vec3 = Math.abs(sunDirection[1]) > 0.95 ? [0, 0, 1] : [0, 1, 0];
  const view = lookAt(add(center, scale(sunDirection, 80)), center, up);
  return multiply(new Float32Array(16), orthographic(-radius, radius, -radius, radius, 1, 180), view);
}
