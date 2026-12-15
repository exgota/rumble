import { VoxelMat, VOXEL_SIZE_M, type Vec3 } from '../../shared/v4_protocol';
import { WORDS_PER_QUAD, type WorldMeshCache } from '../../voxel/mesher';
import { chunkCoordsOf, WORLD_ORIGIN, CHUNK_DIM } from '../../voxel/world';

/** Instance buffer capacity shared with both backends. */
export const MAX_LEAF_CUBES = 28672;
/** Generated clusters retained for reuse. Least recently selected chunks are released first. */
const MAX_CACHED_LEAVES = 262144;
/** Farthest distance in metres for the successive clusters of a face
 * at full capacity. Smaller budgets shorten them, so they contract less often. */
const REACH_M = [41, 34, 28, 23, 17, 12];
const MAX_REACH_M = REACH_M[0] * 1.15;
/** Fraction of its reach over which a cluster shrinks to nothing. */
const FALLOFF = 0.2;
const SELECTION_STEP_M = 0.6;
const SELECTION_TURN_COSINE = Math.cos((10 * Math.PI) / 180);
/** Exceeds the turn threshold, so a cluster enters the selection before it can be seen. */
const VIEW_MARGIN_RAD = (14 * Math.PI) / 180;
/** Covers camera travel between selections and the extent of a voxel. */
const CELL_SLACK_M = SELECTION_STEP_M + 0.4;
const CHUNK_RADIUS_M = (CHUNK_DIM * VOXEL_SIZE_M * Math.sqrt(3)) / 2 + 0.2;
const PRIORITY_BINS = 128;
/** Limits on how far the budget contraction moves per selection, so clusters shrink over several frames. */
const CUT_SHRINK = 0.94;
const CUT_GROW = 1.06;
/** Allowance above the budget while the contraction catches up. */
const CUT_ALLOWANCE = 1.25;

const hasLeaves = (material: number) => material === VoxelMat.FoliageDeep || material === VoxelMat.FoliageOlive;
const corner = (word: number): Vec3 => [word & 1023, (word >> 10) & 511, (word >> 19) & 1023];
const unit = (value: number) => Math.max(0, Math.min(1, value));
const random = (seed: number) => {
  seed = Math.imul(seed ^ (seed >>> 16), 0x7feb352d);
  seed = Math.imul(seed ^ (seed >>> 15), 0x846ca68b);
  return ((seed ^ (seed >>> 16)) >>> 0) / 4294967296;
};

/** Clusters of one chunk mesh, grouped by parent voxel. */
interface LeafSet {
  /** Centre of each parent voxel. */
  centres: Float32Array;
  /** Exposed face bits of each parent voxel, indexed by mesher normal id. */
  faces: Uint8Array;
  /** First cluster of each parent voxel, followed by the total count. */
  first: Uint32Array;
  /** Per cluster: centre projected onto its face, and signed edge length. */
  clusters: Float32Array;
  /** Per cluster: displacement from the face along its axis. */
  offsets: Float32Array;
  inverseReach: Float32Array;
  /** Per cluster: normal id * 8 + rank within the face. */
  codes: Uint8Array;
  /** Selection scratch: distance relative to reach, and size multiplier. */
  priorities: Float32Array;
  weights: Float32Array;
  selection: number;
}

/** Root small solid leaf clusters in exposed canopy faces. The seed is the
 * cell and face, independent of how the mesher coalesced those faces. Each
 * cluster intersects its parent voxel at any size and retires with its chunk mesh. */
function buildLeafSet(words: Uint32Array): LeafSet {
  const voxels = new Map<number, number>();
  for (let i = 0; i < words.length; i += WORDS_PER_QUAD) {
    const material = words[i + 1] & 63;
    if (!hasLeaves(material) || words[i + 1] & 64) continue;
    const a = corner(words[i]), b = corner(words[i + 4]);
    const face = words[i] >>> 29;
    const axis = face >> 1, u = (axis + 1) % 3, v = (axis + 2) % 3;
    const cell = [0, 0, 0];
    cell[axis] = a[axis] - ((face & 1) === 0 ? 1 : 0);
    for (let x = Math.min(a[u], b[u]); x < Math.max(a[u], b[u]); x++) {
      for (let y = Math.min(a[v], b[v]); y < Math.max(a[v], b[v]); y++) {
        cell[u] = x;
        cell[v] = y;
        const key = cell[0] + 1024 * (cell[1] + 512 * cell[2]);
        voxels.set(key, (voxels.get(key) ?? material << 8) | (1 << face));
      }
    }
  }
  const centres = new Float32Array(voxels.size * 3);
  const faces = new Uint8Array(voxels.size);
  const first = new Uint32Array(voxels.size + 1);
  const clusters: number[] = [], offsets: number[] = [], inverseReach: number[] = [], codes: number[] = [];
  let index = 0;
  for (const [key, packed] of voxels) {
    const cell = [key % 1024, Math.floor(key / 1024) % 512, Math.floor(key / (1024 * 512))];
    for (let axis = 0; axis < 3; axis++) centres[index * 3 + axis] = WORLD_ORIGIN[axis] + (cell[axis] + 0.5) * VOXEL_SIZE_M;
    faces[index] = packed & 63;
    const olive = packed >> 8 === VoxelMat.FoliageOlive;
    for (let face = 0; face < 6; face++) {
      if (!(packed & (1 << face))) continue;
      const axis = face >> 1, u = (axis + 1) % 3, v = (axis + 2) % 3;
      const sign = (face & 1) === 0 ? 1 : -1;
      const plane = cell[axis] + (sign > 0 ? 1 : 0);
      const start = Math.imul(plane, 11617) ^ Math.imul(cell[u], 15401) ^ Math.imul(cell[v], 39397) ^ Math.imul(face, 8999);
      // Stratify four tips across the face, plus two smaller shoots near the edges.
      const count = face === 3 ? 3 : REACH_M.length;
      const turn = Math.floor(random(start) * 4);
      for (let rank = 0; rank < count; rank++) {
        const seed = start + 13 * rank;
        const size = (rank < 4 ? 0.045 : 0.031) + random(seed + 1) * 0.038;
        const quadrant = (turn + rank) % 4;
        const p = [0, 0, 0];
        p[axis] = WORLD_ORIGIN[axis] + plane * VOXEL_SIZE_M;
        p[u] = WORLD_ORIGIN[u] + (cell[u] + ((quadrant & 1) + random(seed + 3)) * 0.5) * VOXEL_SIZE_M;
        p[v] = WORLD_ORIGIN[v] + (cell[v] + ((quadrant >> 1) + random(seed + 4)) * 0.5) * VOXEL_SIZE_M;
        const light = random(seed + 5) < (olive ? 0.64 : 0.16) + (face === 2 ? 0.22 : face === 3 ? -0.15 : 0);
        clusters.push(p[0], p[1], p[2], light ? size : -size);
        offsets.push(sign * size * (0.09 + random(seed + 2) * 0.4));
        inverseReach.push(1 / (REACH_M[rank] * (0.85 + random(seed + 6) * 0.3)));
        codes.push(face * 8 + rank);
      }
    }
    first[++index] = codes.length;
  }
  return {
    centres, faces, first,
    clusters: Float32Array.from(clusters),
    offsets: Float32Array.from(offsets),
    inverseReach: Float32Array.from(inverseReach),
    codes: Uint8Array.from(codes),
    priorities: new Float32Array(codes.length),
    weights: new Float32Array(codes.length),
    selection: 0,
  };
}

interface CanopyChunk {
  centre: Vec3;
  words: Uint32Array;
}

interface View {
  position: Vec3;
  forward: Vec3;
  /** Widened half angles of the frustum, in radians. */
  halfWidth: number;
  halfHeight: number;
  budget: number;
}

/** Sphere against the widened frustum, relative to the camera. */
type Frustum = (x: number, y: number, z: number, radius: number) => boolean;

function frustumOf({ forward: [fx, fy, fz], halfWidth, halfHeight }: View): Frustum {
  const level = Math.hypot(fx, fz);
  const rx = level > 1e-4 ? -fz / level : 1, rz = level > 1e-4 ? fx / level : 0;
  const ux = -rz * fy, uy = rz * fx - rx * fz, uz = rx * fy;
  const wide = Math.tan(halfWidth), high = Math.tan(halfHeight);
  const wideSlack = 1 / Math.cos(halfWidth), highSlack = 1 / Math.cos(halfHeight);
  return (x, y, z, radius) => {
    const depth = x * fx + y * fy + z * fz;
    return depth > -radius && Math.abs(x * rx + z * rz) <= depth * wide + radius * wideSlack &&
      Math.abs(x * ux + y * uy + z * uz) <= depth * high + radius * highSlack;
  };
}

export class Canopy {
  private readonly chunks = new Map<number, CanopyChunk>();
  /** Least recently selected first. */
  private readonly sets = new Map<number, LeafSet>();
  private cachedClusters = 0;
  private selections = 0;
  private readonly active = new Float32Array(MAX_LEAF_CUBES * 4);
  private readonly bins = new Uint32Array(PRIORITY_BINS);
  private readonly facing = new Float32Array(6);
  private view?: View;
  /** Fraction of every reach currently in use. */
  private cut?: number;
  count = 0;

  refresh(meshes: WorldMeshCache, changed?: number[]) {
    if (!changed) this.cut = undefined;
    // A full refresh also visits chunks that no longer have a mesh, e.g. after a change of world.
    for (const id of changed ?? [...this.chunks.keys(), ...meshes.chunkMeshes.keys()]) {
      const words = meshes.chunkMeshes.get(id);
      const known = this.chunks.get(id);
      if (known && known.words === words) continue;
      if (known) {
        this.release(id);
        this.chunks.delete(id);
        this.view = undefined;
      }
      if (!words) continue;
      for (let i = 1; i < words.length; i += WORDS_PER_QUAD) {
        if (!hasLeaves(words[i] & 63)) continue;
        const centre = chunkCoordsOf(id).map((a, axis) => WORLD_ORIGIN[axis] + (a + 0.5) * CHUNK_DIM * VOXEL_SIZE_M) as Vec3;
        this.chunks.set(id, { centre, words });
        this.view = undefined;
        break;
      }
    }
  }

  /** Returns the instances to upload, or nothing while the previous selection still covers the view. */
  select(position: Vec3, target: Vec3, fovDeg: number, aspect: number, budget: number): Float32Array | undefined {
    const length = Math.hypot(target[0] - position[0], target[1] - position[1], target[2] - position[2]) || 1;
    const forward: Vec3 = [(target[0] - position[0]) / length, (target[1] - position[1]) / length, (target[2] - position[2]) / length];
    const half = Math.tan((fovDeg * Math.PI) / 360);
    const widest = (85 * Math.PI) / 180;
    const view: View = {
      position: [...position],
      forward,
      halfWidth: Math.min(widest, Math.atan(half * aspect) + VIEW_MARGIN_RAD),
      halfHeight: Math.min(widest, Math.atan(half) + VIEW_MARGIN_RAD),
      budget: Math.min(budget, MAX_LEAF_CUBES),
    };
    const last = this.view;
    if (last && view.budget === last.budget && view.halfWidth - last.halfWidth < 0.06 && view.halfHeight - last.halfHeight < 0.06 &&
      forward[0] * last.forward[0] + forward[1] * last.forward[1] + forward[2] * last.forward[2] > SELECTION_TURN_COSINE &&
      Math.hypot(position[0] - last.position[0], position[1] - last.position[1], position[2] - last.position[2]) < SELECTION_STEP_M) return;
    this.view = view;

    const inFrustum = frustumOf(view);
    const range = (view.budget / MAX_LEAF_CUBES) ** 0.3;
    const visible = [];
    for (const [id, chunk] of this.chunks) {
      const x = chunk.centre[0] - position[0], y = chunk.centre[1] - position[1], z = chunk.centre[2] - position[2];
      const distance = Math.hypot(x, y, z);
      if (distance - CHUNK_RADIUS_M > MAX_REACH_M * range || !inFrustum(x, y, z, CHUNK_RADIUS_M + CELL_SLACK_M)) continue;
      visible.push({ distance, id, chunk });
    }
    visible.sort((a, b) => a.distance - b.distance);

    this.selections++;
    this.bins.fill(0);
    const sets = visible.map(({ id, chunk }) => {
      const set = this.acquire(id, chunk);
      this.rank(set, position, inFrustum, range);
      return set;
    });
    // Under pressure every reach contracts together, keeping the falloff continuous.
    let wanted = 1;
    for (let bin = 0, total = 0; bin < PRIORITY_BINS; bin++) {
      total += this.bins[bin];
      if (total > view.budget) {
        wanted = Math.max(1, bin) / PRIORITY_BINS;
        break;
      }
    }
    const previous = this.cut ?? wanted;
    const cut = this.cut = Math.max(previous * CUT_SHRINK, Math.min(previous * CUT_GROW, wanted));
    // Select again next frame until the contraction has settled, even with a still camera.
    if (cut !== wanted) this.view = undefined;
    const ceiling = Math.min(MAX_LEAF_CUBES, Math.ceil(view.budget * CUT_ALLOWANCE));
    let count = 0;
    for (const set of sets) count = this.emit(set, cut, count, ceiling);
    this.count = count;

    for (const [id, set] of this.sets) {
      if (this.cachedClusters <= MAX_CACHED_LEAVES || set.selection === this.selections) break;
      this.release(id);
    }
    return this.active.subarray(0, count * 4);
  }

  private acquire(id: number, chunk: CanopyChunk): LeafSet {
    let set = this.sets.get(id);
    if (set) this.sets.delete(id);
    else {
      set = buildLeafSet(chunk.words);
      this.cachedClusters += set.codes.length;
    }
    set.selection = this.selections;
    this.sets.set(id, set);
    return set;
  }

  private release(id: number): void {
    const set = this.sets.get(id);
    if (!set) return;
    this.cachedClusters -= set.codes.length;
    this.sets.delete(id);
  }

  /** A voxel with no face toward the camera is hidden. One with any such face
   * keeps a first-rank cluster on every exposed face, which feathers the
   * silhouette; further clusters shrink away as their own face turns from view. */
  private rank(set: LeafSet, position: Vec3, inFrustum: Frustum, range: number): void {
    const facing = this.facing;
    for (let cell = 0; cell < set.faces.length; cell++) {
      const x = set.centres[cell * 3] - position[0];
      const y = set.centres[cell * 3 + 1] - position[1];
      const z = set.centres[cell * 3 + 2] - position[2];
      const distance = Math.sqrt(x * x + y * y + z * z) || 0.001;
      const faces = set.faces[cell];
      let shown = false;
      if (distance < MAX_REACH_M * range && inFrustum(x, y, z, CELL_SLACK_M)) {
        for (let face = 0; face < 6; face++) {
          if (!(faces & (1 << face))) continue;
          const offset = face < 2 ? x : face < 4 ? y : z;
          facing[face] = ((face & 1 ? offset : -offset) - VOXEL_SIZE_M / 2) / distance;
          shown ||= facing[face] > -0.1;
        }
      }
      // Larger distant clusters make up the coverage of the ranks that have retired.
      const coverage = 1 + 0.23 * unit((distance - 12) / 14);
      for (let n = set.first[cell]; n < set.first[cell + 1]; n++) {
        const code = set.codes[n];
        const weight = !shown ? 0 : (code & 7) === 0 ? coverage : unit((facing[code >> 3] + 0.35) / 0.2);
        const priority = weight > 0 ? (distance * set.inverseReach[n]) / range : 1;
        set.weights[n] = weight;
        set.priorities[n] = priority;
        if (priority < 1) this.bins[Math.floor(priority * PRIORITY_BINS)]++;
      }
    }
  }

  private emit(set: LeafSet, cut: number, count: number, ceiling: number): number {
    const active = this.active;
    for (let n = 0; n < set.codes.length && count < ceiling; n++) {
      const priority = set.priorities[n];
      if (priority >= cut) continue;
      const scale = set.weights[n] * Math.min(1, (cut - priority) / (cut * FALLOFF));
      if (scale < 0.3) continue;
      const o = count * 4;
      active[o] = set.clusters[n * 4];
      active[o + 1] = set.clusters[n * 4 + 1];
      active[o + 2] = set.clusters[n * 4 + 2];
      // Displacement and edge length scale together, so a shrinking cluster stays attached.
      active[o + (set.codes[n] >> 4)] += set.offsets[n] * scale;
      active[o + 3] = set.clusters[n * 4 + 3] * scale;
      count++;
    }
    return count;
  }
}
