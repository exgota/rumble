/**
 * Raster bricks and change detection for the fine architectural voxel volumes
 * (`voxel/architectural_detail.ts`). A volume keeps one entity row and one dense heap copy for ray
 * occupancy. Its raster mesh is cut into bricks, so an impact re-meshes only the cells it touched.
 */
import { greedyMeshPadded } from '../../voxel/mesher';
import type { VoxelVolume } from '../../voxel/sculpt';
import { FACADE_CELL_M } from './architectural_shading';

/** 48 cells of 1/15 m span 3.2 m, the edge of one world chunk. */
export const BRICK_CELLS = 48;

/*
 * Planar surface direction of a side face on a 45 degree plan run, stored in the unused top bits of a
 * brick vertex's second word. `vsEntity` in both shader suites reads the same three bits.
 */
/** The face belongs to a diagonal plane with normal (+-1, 0, +-1) / sqrt 2. */
const DIAGONAL_BIT = 1 << 29;
const DIAGONAL_NEGATIVE_X_BIT = 1 << 30;
const DIAGONAL_NEGATIVE_Z_BIT = 1 << 31;

/** Unit directions in plan (x, z), each a quarter turn from the one before. */
const PLAN_X = [1, 0, -1, 0] as const;
const PLAN_Z = [0, 1, 0, -1] as const;
/** Longest straight piece of a diagonal outline. Two-cell jogs occur where a sash or casing steps. */
const DIAGONAL_PIECE_CELLS = 2;
/** Alternating pieces that make a run: four full steps, more than a box corner, chamfer or bracket. */
const DIAGONAL_PIECES = 8;
/** How far in x or z a cell edit can change whether a face lies on a diagonal run. */
const OUTLINE_REACH_CELLS = DIAGONAL_PIECES * DIAGONAL_PIECE_CELLS;

/** Cells [min, max) of a volume. */
export interface CellBox {
  min: [number, number, number];
  max: [number, number, number];
}

export interface VolumeChange {
  /** Byte range [first, end) holding every changed cell. */
  first: number;
  end: number;
  box: CellBox;
  solidDelta: number;
}

export function partitionIntoBricks(volume: VoxelVolume): CellBox[] {
  const { sx, sy, sz } = volume;
  // The limits of the packed vertex: x 10 bits, y 9 bits, z 10 bits.
  if (sx > 1023 || sy > 511 || sz > 1023) throw new Error(`volume too large to pack: ${sx}x${sy}x${sz}`);
  const boxes: CellBox[] = [];
  for (let z = 0; z < sz; z += BRICK_CELLS)
    for (let y = 0; y < sy; y += BRICK_CELLS)
      for (let x = 0; x < sx; x += BRICK_CELLS)
        boxes.push({ min: [x, y, z], max: [Math.min(sx, x + BRICK_CELLS), Math.min(sy, y + BRICK_CELLS), Math.min(sz, z + BRICK_CELLS)] });
  return boxes;
}

// `greedyMeshPadded` writes through the mesher's quad writer, matched here by shape.
const writer: Parameters<typeof greedyMeshPadded>[7] = {
  words: new Uint32Array(1 << 15),
  length: 0,
  reset() {
    this.length = 0;
  },
  ensure(extraWords) {
    if (this.length + extraWords <= this.words.length) return;
    const next = new Uint32Array(Math.max(this.words.length * 2, this.length + extraWords));
    next.set(this.words.subarray(0, this.length));
    this.words = next;
  },
  push(first, second) {
    this.words[this.length++] = first >>> 0;
    this.words[this.length++] = second >>> 0;
  },
  snapshot() {
    return this.words.slice(0, this.length);
  },
};

const padded = new Uint8Array((BRICK_CELLS + 2) ** 3);

/**
 * Greedy-mesh one brick in volume cell coordinates. One cell of neighbouring padding stops faces,
 * and their corner occlusion, at brick seams. Unlike `meshVolume` this stores no smoothed normal,
 * so mouldings and sills keep hard edges. House front faces on 45 degree plan runs are marked with
 * their planar direction.
 */
export function meshBrick(volume: VoxelVolume, box: CellBox): Uint32Array {
  const { sx, sy, sz, data } = volume;
  const [x0, y0, z0] = box.min;
  const [x1, y1, z1] = box.max;
  const nx = x1 - x0, ny = y1 - y0, nz = z1 - z0;
  const px = nx + 2, py = ny + 2;
  padded.fill(0, 0, px * py * (nz + 2));
  const first = Math.max(0, x0 - 1);
  const end = Math.min(sx, x1 + 1);
  let solid = false;
  for (let z = Math.max(0, z0 - 1); z < Math.min(sz, z1 + 1); z++)
    for (let y = Math.max(0, y0 - 1); y < Math.min(sy, y1 + 1); y++) {
      const source = sx * (y + sy * z);
      const target = first - x0 + 1 + px * (y - y0 + 1 + py * (z - z0 + 1));
      padded.set(data.subarray(source + first, source + end), target);
      if (!solid && y >= y0 && y < y1 && z >= z0 && z < z1)
        for (let x = x0; x < x1 && !solid; x++) solid = data[source + x] !== 0;
    }
  writer.reset();
  if (solid) greedyMeshPadded(padded, nx, ny, nz, x0, y0, z0, writer);
  const words = writer.snapshot();
  // Only house fronts are cut as 45 degree planes. Lamps keep their cell faces.
  return Math.abs(volume.voxelSizeM - FACADE_CELL_M) < 1e-9 ? markDiagonalRuns(volume, words) : words;
}

const solidCell = (volume: VoxelVolume, x: number, y: number, z: number): boolean =>
  x >= 0 && y >= 0 && z >= 0 && x < volume.sx && y < volume.sy && z < volume.sz &&
  volume.data[x + volume.sx * (y + volume.sy * z)] !== 0;

/** An exposed unit edge of one plan slice: solid cell (x, z) and the direction its face looks. */
interface OutlineEdge {
  x: number;
  z: number;
  facing: number;
}

/** The next edge along the outline, `turn` +1 or -1. Cells that touch at a corner are connected. */
function nextEdge(volume: VoxelVolume, y: number, { x, z, facing }: OutlineEdge, turn: 1 | -1): OutlineEdge {
  const along = (facing + turn) & 3;
  const ax = x + PLAN_X[along], az = z + PLAN_Z[along];
  const fx = ax + PLAN_X[facing], fz = az + PLAN_Z[facing];
  if (solidCell(volume, fx, y, fz)) return { x: fx, z: fz, facing: (along + 2) & 3 };
  if (solidCell(volume, ax, y, az)) return { x: ax, z: az, facing };
  return { x, z, facing: along };
}

/** Edges from `edge` onward that keep its facing, capped just past a diagonal piece. */
function straightPiece(volume: VoxelVolume, y: number, edge: OutlineEdge, turn: 1 | -1): { length: number; next: OutlineEdge } {
  let length = 1;
  let next = nextEdge(volume, y, edge, turn);
  while (next.facing === edge.facing && length <= DIAGONAL_PIECE_CELLS) {
    length++;
    next = nextEdge(volume, y, next, turn);
  }
  return { length, next };
}

/**
 * The other facing of the diagonal run holding a face, or -1. A run is an outline that alternates
 * between two perpendicular facings in pieces of at most two cells, about as much of one as of the
 * other. Walls, box corners, deep reveals and tooth-and-gap mouldings have no such run.
 */
function diagonalPartner(volume: VoxelVolume, y: number, edge: OutlineEdge): number {
  // Most faces are on flat walls: both neighbours carry on flush, so the piece is already too long.
  const { x, z, facing } = edge;
  const flush = (side: number): boolean => {
    const ax = x + PLAN_X[side], az = z + PLAN_Z[side];
    return solidCell(volume, ax, y, az) && !solidCell(volume, ax + PLAN_X[facing], y, az + PLAN_Z[facing]);
  };
  if (flush((facing + 1) & 3) && flush((facing + 3) & 3)) return -1;
  const forward = straightPiece(volume, y, edge, 1);
  const backward = straightPiece(volume, y, edge, -1);
  const own = forward.length + backward.length - 1;
  if (own > DIAGONAL_PIECE_CELLS) return -1;
  let partner = -1, longest = 0;
  let tied = false;
  for (const other of [(edge.facing + 1) & 3, (edge.facing + 3) & 3]) {
    let pieces = 1, ownCells = own, otherCells = 0;
    for (const turn of [1, -1] as const) {
      let start = turn === 1 ? forward.next : backward.next;
      let expected = other;
      for (let n = 1; n < DIAGONAL_PIECES && start.facing === expected; n++) {
        const piece = straightPiece(volume, y, start, turn);
        if (piece.length > DIAGONAL_PIECE_CELLS) break;
        pieces++;
        if (expected === other) otherCells += piece.length;
        else ownCells += piece.length;
        expected = expected === other ? edge.facing : other;
        start = piece.next;
      }
    }
    if (pieces < DIAGONAL_PIECES || Math.min(ownCells, otherCells) * 2 < Math.max(ownCells, otherCells)) continue;
    tied = pieces === longest;
    if (pieces > longest) {
      longest = pieces;
      partner = other;
    }
  }
  return tied ? -1 : partner;
}

/**
 * Corner occlusion of a face on a diagonal run. The neighbouring steps are the same plane, so only
 * a ledge above or below and whatever stands proud of the plane occlude. Order: (-u,-v), (+u,-v),
 * (+u,+v), (-u,+v) with u and v as in `greedyMeshPadded`.
 */
function diagonalOcclusion(volume: VoxelVolume, x: number, y: number, z: number, facing: number, partner: number): number[] {
  const fx = x + PLAN_X[facing], fz = z + PLAN_Z[facing];
  // Proud of the plane: beside the empty cell on the partner's side, or a step further out on the other.
  const beside = (sign: number): boolean => {
    const along = sign === PLAN_X[partner] + PLAN_Z[partner];
    const dx = along ? PLAN_X[partner] : PLAN_X[facing] - PLAN_X[partner];
    const dz = along ? PLAN_Z[partner] : PLAN_Z[facing] - PLAN_Z[partner];
    return solidCell(volume, fx + dx, y, fz + dz);
  };
  const level = (lateral: boolean, vertical: boolean): number => (vertical ? (lateral ? 0 : 1) : lateral ? 2 : 3);
  const below = solidCell(volume, fx, y - 1, fz);
  const above = solidCell(volume, fx, y + 1, fz);
  const low = beside(-1), high = beside(1);
  // Faces looking along x have (u, v) = (y, z); faces looking along z have (u, v) = (x, y).
  return PLAN_X[facing] !== 0
    ? [level(low, below), level(low, above), level(high, above), level(high, below)]
    : [level(low, below), level(high, below), level(high, above), level(low, above)];
}

/** Flag bits and, for a diagonal face, its own corner occlusion. -1 keeps the face as meshed. */
function diagonalKey(volume: VoxelVolume, x: number, y: number, z: number, facing: number): number {
  const partner = diagonalPartner(volume, y, { x, z, facing });
  if (partner < 0) return -1;
  const ao = diagonalOcclusion(volume, x, y, z, facing, partner);
  // Low byte: four 2-bit occlusion values. Above it: which way the diagonal plane looks.
  const negativeX = PLAN_X[facing] + PLAN_X[partner] < 0 ? 1 : 0;
  const negativeZ = PLAN_Z[facing] + PLAN_Z[partner] < 0 ? 1 : 0;
  return ao[0] | (ao[1] << 2) | (ao[2] << 4) | (ao[3] << 6) | (negativeX << 8) | (negativeZ << 9);
}

/**
 * Record the planar direction of side faces that lie on 45 degree plan runs, so that bay returns are
 * lit as one plane. Faces, materials and cells are unchanged; a merged quad is split only where its
 * cells disagree.
 */
function markDiagonalRuns(volume: VoxelVolume, words: Uint32Array): Uint32Array {
  let output: number[] | null = null;
  for (let quad = 0; quad < words.length; quad += 8) {
    const normalId = words[quad] >>> 29;
    const axis = normalId >> 1;
    if (axis === 1) {
      output?.push(...words.subarray(quad, quad + 8));
      continue;
    }
    const positive = (normalId & 1) === 0;
    const facing = axis === 0 ? (positive ? 0 : 2) : positive ? 1 : 3;
    const min = [1023, 511, 1023], max = [0, 0, 0];
    for (let i = quad; i < quad + 8; i += 2) {
      const corner = [words[i] & 1023, (words[i] >>> 10) & 511, (words[i] >>> 19) & 1023];
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], corner[k]);
        max[k] = Math.max(max[k], corner[k]);
      }
    }
    const plane = min[axis];
    const u = (axis + 1) % 3, v = (axis + 2) % 3;
    const du = max[u] - min[u], dv = max[v] - min[v];
    const keys = new Int32Array(du * dv);
    const cell = [0, 0, 0];
    let diagonal = false;
    cell[axis] = positive ? plane - 1 : plane;
    for (let iv = 0; iv < dv; iv++)
      for (let iu = 0; iu < du; iu++) {
        cell[u] = min[u] + iu;
        cell[v] = min[v] + iv;
        const key = diagonalKey(volume, cell[0], cell[1], cell[2], facing);
        keys[iu + iv * du] = key;
        diagonal ||= key >= 0;
      }
    if (!diagonal) {
      output?.push(...words.subarray(quad, quad + 8));
      continue;
    }
    output ??= Array.from(words.subarray(0, quad));
    const material = words[quad + 1] & 255;
    const meshedAo = [0, 0, 0, 0];
    for (let i = quad; i < quad + 8; i += 2) {
      const atHighU = ((words[i] >>> (u === 0 ? 0 : u === 1 ? 10 : 19)) & (u === 1 ? 511 : 1023)) === max[u];
      const atHighV = ((words[i] >>> (v === 0 ? 0 : v === 1 ? 10 : 19)) & (v === 1 ? 511 : 1023)) === max[v];
      meshedAo[atHighV ? (atHighU ? 2 : 3) : atHighU ? 1 : 0] = (words[i + 1] >>> 8) & 3;
    }
    const done = new Uint8Array(du * dv);
    for (let iv = 0; iv < dv; iv++)
      for (let iu = 0; iu < du; iu++) {
        if (done[iu + iv * du]) continue;
        const key = keys[iu + iv * du];
        const same = (a: number, b: number): boolean => !done[a + b * du] && keys[a + b * du] === key;
        let width = 1;
        while (iu + width < du && same(iu + width, iv)) width++;
        let height = 1;
        grow: for (; iv + height < dv; height++)
          for (let k = 0; k < width; k++) if (!same(iu + k, iv + height)) break grow;
        for (let row = iv; row < iv + height; row++) done.fill(1, iu + row * du, iu + width + row * du);
        const ao = key < 0 ? meshedAo : [key & 3, (key >> 2) & 3, (key >> 4) & 3, (key >> 6) & 3];
        const direction = key < 0 ? 0 : DIAGONAL_BIT | (key & 0x100 ? DIAGONAL_NEGATIVE_X_BIT : 0) | (key & 0x200 ? DIAGONAL_NEGATIVE_Z_BIT : 0);
        // Winding and diagonal flip as `greedyMeshPadded` emits them.
        let order = positive ? [0, 1, 2, 3] : [0, 3, 2, 1];
        if (ao[order[0]] + ao[order[2]] < ao[order[1]] + ao[order[3]]) order = [order[1], order[2], order[3], order[0]];
        for (const c of order) {
          const corner = [0, 0, 0];
          corner[axis] = plane;
          corner[u] = min[u] + iu + (c === 1 || c === 2 ? width : 0);
          corner[v] = min[v] + iv + (c >= 2 ? height : 0);
          output.push(
            (corner[0] | (corner[1] << 10) | (corner[2] << 19) | (normalId << 29)) >>> 0,
            (material | (ao[c] << 8) | direction) >>> 0,
          );
        }
      }
  }
  return output ? Uint32Array.from(output) : words;
}

/** Compare a volume with the copy last sent to the GPU. Null when nothing differs. */
export function findVolumeChange(volume: VoxelVolume, mirror: Uint8Array): VolumeChange | null {
  const { sx, sy, data } = volume;
  const layer = sx * sy;
  // Skip equal cells four at a time when both arrays start on a word boundary.
  const count = ((data.byteOffset | mirror.byteOffset) & 3) === 0 ? data.length >> 2 : 0;
  const current = new Uint32Array(data.buffer, count ? data.byteOffset : 0, count);
  const previous = new Uint32Array(mirror.buffer, count ? mirror.byteOffset : 0, count);
  const box: CellBox = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  let first = -1, end = 0, solidDelta = 0;
  for (let i = 0; i < data.length; i++) {
    if ((i & 3) === 0 && i >> 2 < count && current[i >> 2] === previous[i >> 2]) {
      i += 3;
      continue;
    }
    if (data[i] === mirror[i]) continue;
    if (first < 0) first = i;
    end = i + 1;
    solidDelta += (data[i] ? 1 : 0) - (mirror[i] ? 1 : 0);
    const cell = [i % sx, Math.floor(i / sx) % sy, Math.floor(i / layer)];
    for (let axis = 0; axis < 3; axis++) {
      box.min[axis] = Math.min(box.min[axis], cell[axis]);
      box.max[axis] = Math.max(box.max[axis], cell[axis] + 1);
    }
  }
  return first < 0 ? null : { first, end, box, solidDelta };
}

/**
 * Whether a change reaches a brick: faces and occlusion read a one-cell margin, and diagonal runs
 * follow the plan outline further in x and z.
 */
export const reachesBrick = (change: CellBox, brick: CellBox): boolean =>
  [0, 1, 2].every((axis) => {
    const margin = axis === 1 ? 0 : OUTLINE_REACH_CELLS;
    return change.min[axis] <= brick.max[axis] + margin && change.max[axis] >= brick.min[axis] - margin;
  });
