/** Exact occupied runs in the body's local frame. A run never bridges an air cell. */
import R from '@dimforge/rapier3d-compat';
import type { DynamicVoxelIslandDesc, Vec3 } from '../../shared/v4_protocol.ts';
import type { VoxelIsland } from './fracture.ts';
import { fromRapierVector, rotateVec3, subtractVec3 } from './vector_math.ts';

export function islandLocalPoint(island: VoxelIsland, point: Vec3): Vec3 {
  const [x, y, z, w] = island.rotation;
  return rotateVec3([-x, -y, -z, w], subtractVec3(point, island.position));
}

export function islandCell(island: VoxelIsland, point: Vec3): number {
  const { dims, voxelSizeM } = island.desc;
  const local = islandLocalPoint(island, point);
  const cell = local.map((v, axis) => Math.floor(v / voxelSizeM + dims[axis] / 2));
  if (cell.some((v, axis) => v < 0 || v >= dims[axis])) return -1;
  return cell[0] + dims[0] * (cell[1] + dims[1] * cell[2]);
}

/** Grow each unclaimed x run in y and then z while the entire new face is solid.
 * Rapier transforms these same boxes for rigid contacts, ray hits and capsule casts. */
export function partitionIsland(desc: DynamicVoxelIslandDesc, visit: (center: Vec3, half: Vec3, count: number) => void) {
  const { dims: [width, height, depth], voxelSizeM, voxels } = desc;
  const remaining = voxels.slice();
  const plane = width * height;
  const scale = voxelSizeM / 2;
  for (let z = 0; z < depth; z++) for (let y = 0; y < height; y++) for (let x = 0; x < width;) {
    const start = x + width * y + plane * z;
    if (!remaining[start]) { x++; continue; }
    let endX = x + 1, endY = y + 1, endZ = z + 1;
    while (endX < width && remaining[start + endX - x]) endX++;
    rows: while (endY < height) {
      const offset = width * endY + plane * z;
      for (let i = x; i < endX; i++) if (!remaining[offset + i]) break rows;
      endY++;
    }
    layers: while (endZ < depth) {
      for (let j = y; j < endY; j++) {
        const offset = width * j + plane * endZ;
        for (let i = x; i < endX; i++) if (!remaining[offset + i]) break layers;
      }
      endZ++;
    }
    for (let k = z; k < endZ; k++) for (let j = y; j < endY; j++) {
      const offset = width * j + plane * k;
      remaining.fill(0, offset + x, offset + endX);
    }
    visit([(x + endX - width) * scale, (y + endY - height) * scale, (z + endZ - depth) * scale],
      [(endX - x) * scale, (endY - y) * scale, (endZ - z) * scale], (endX - x) * (endY - y) * (endZ - z));
    x = endX;
  }
}

const upright = { x: 0, y: 0, z: 0, w: 1 };
const stationary = { x: 0, y: 0, z: 0 };
const down = { x: 0, y: -1, z: 0 };

function nearIsland(island: VoxelIsland, x: number, y: number, z: number, radius: number) {
  const reach = Math.hypot(...island.desc.dims) * island.desc.voxelSizeM / 2 + radius;
  return (x - island.position[0]) ** 2 + (y - island.position[1]) ** 2 + (z - island.position[2]) ** 2 <= reach * reach;
}

export function islandContact(island: VoxelIsland, x: number, y: number, z: number, height: number, radius: number) {
  if (!nearIsland(island, x, y + height / 2, z, height / 2)) return null;
  const capsule = new R.Capsule(height / 2 - radius, radius);
  const center = { x, y: y + height / 2, z };
  let best: { normal: Vec3; depth: number } | null = null;
  for (const collider of island.colliders) {
    const contact = collider.contactShape(capsule, center, upright, 0);
    if (contact && -contact.distance > (best?.depth ?? 0.0001))
      best = { normal: fromRapierVector(contact.normal1), depth: -contact.distance };
  }
  return best;
}

/** Cast the rounded foot down onto the actual rotated surface. Reject vertical walls and soffits. */
export function islandSupport(islands: readonly VoxelIsland[], x: number, y: number, z: number, radius: number, drop: number, ignore?: R.RigidBody | null) {
  let support = -Infinity;
  const start = { x, y: y + radius + 0.024, z };
  const foot = new R.Ball(radius);
  for (const island of islands) {
    if (island.body === ignore || !nearIsland(island, x, y, z, drop + 2 * radius)) continue;
    for (const collider of island.colliders) {
      const hit = collider.castShape(stationary, foot, start, upright, down, 0, drop + 0.024, true);
      if (!hit) continue;
      const normal = rotateVec3(island.rotation, fromRapierVector(hit.normal1));
      if (normal[1] >= 0.55) support = Math.max(support, y + 0.024 - hit.time_of_impact);
    }
  }
  return support;
}
