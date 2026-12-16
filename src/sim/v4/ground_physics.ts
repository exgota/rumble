/**
 * Rapier ground for v4: 4 m heightfield tiles that follow the street profile and are rebuilt
 * when craters change them, so debris, derailed cable cars and wrecked Cybercabs fall into
 * real craters. The bay floor and the Embarcadero seawall face are plain cuboids.
 */
import R from '@dimforge/rapier3d-compat';
import { SF_WORLD_BOUNDS } from '../../shared/v4_protocol.ts';
import { ColliderRegistry, GROUND_GROUPS } from './physics_registry.ts';
import { BAY_SEABED_Y, BAY_SEAWALL_Z, PROMENADE_ELEVATION_Y } from './terrain.ts';
import type { CraterField } from './voxel_field.ts';

const TILE_SIZE_M = 4;
const TILE_CELLS = 10; // 0.4 m resolution
const TILE_ORIGIN_X = SF_WORLD_BOUNDS.minX;
const TILES_X = Math.ceil((SF_WORLD_BOUNDS.maxX - SF_WORLD_BOUNDS.minX) / TILE_SIZE_M);

export class GroundPhysics {
  // The seawall belongs to the installed terrain profile, so the Z extent is read per instance.
  private readonly originZ = BAY_SEAWALL_Z;
  private readonly tilesZ = Math.ceil((SF_WORLD_BOUNDS.maxZ + 6 - BAY_SEAWALL_Z) / TILE_SIZE_M);
  private readonly tiles: (R.Collider | null)[] = new Array(TILES_X * this.tilesZ).fill(null);
  private readonly dirty = new Set<number>();
  private readonly heights = new Float32Array((TILE_CELLS + 1) * (TILE_CELLS + 1));
  tileRebuilds = 0;

  constructor(
    readonly world: R.World,
    readonly registry: ColliderRegistry,
    readonly craters: CraterField
  ) {}

  build() {
    for (let tz = 0; tz < this.tilesZ; tz++) for (let tx = 0; tx < TILES_X; tx++) this.buildTile(tx, tz);
    const width = SF_WORLD_BOUNDS.maxX - SF_WORLD_BOUNDS.minX + 40;
    const bayDepth = BAY_SEAWALL_Z - SF_WORLD_BOUNDS.minZ + 20;
    const seabed = this.world.createCollider(
      R.ColliderDesc.cuboid(width / 2, 2, bayDepth / 2)
        .setTranslation(0, BAY_SEABED_Y - 2, BAY_SEAWALL_Z - bayDepth / 2)
        .setCollisionGroups(GROUND_GROUPS)
        .setFriction(0.9)
    );
    this.registry.set(seabed.handle, { type: 'ground' });
    const wallHeight = PROMENADE_ELEVATION_Y - BAY_SEABED_Y;
    const seawall = this.world.createCollider(
      R.ColliderDesc.cuboid(width / 2, wallHeight / 2, 0.6)
        .setTranslation(0, BAY_SEABED_Y + wallHeight / 2 - 0.05, BAY_SEAWALL_Z + 0.6)
        .setCollisionGroups(GROUND_GROUPS)
        .setFriction(0.9)
    );
    this.registry.set(seawall.handle, { type: 'ground' });
  }

  private buildTile(tx: number, tz: number) {
    const key = tx + tz * TILES_X;
    const previous = this.tiles[key];
    if (previous) {
      this.registry.delete(previous.handle);
      this.world.removeCollider(previous, true);
    }
    const x0 = TILE_ORIGIN_X + tx * TILE_SIZE_M,
      z0 = this.originZ + tz * TILE_SIZE_M;
    const step = TILE_SIZE_M / TILE_CELLS;
    // Heights matrix is (rows along Z) x (columns along X), stored column-major.
    for (let column = 0; column <= TILE_CELLS; column++) {
      for (let row = 0; row <= TILE_CELLS; row++) {
        const x = x0 + column * step,
          z = Math.max(BAY_SEAWALL_Z + 0.001, z0 + row * step);
        this.heights[row + column * (TILE_CELLS + 1)] = this.craters.groundHeightAt(x, z);
      }
    }
    // A level tile needs one contact face, not 800 triangles under a fallen slab.
    // Excavation rebuilds it as a heightfield as soon as any sample differs.
    const height = this.heights[0];
    const flat = this.heights.every(value => value === height);
    const shape = flat
      ? R.ColliderDesc.cuboid(TILE_SIZE_M / 2, 0.1, TILE_SIZE_M / 2)
      : R.ColliderDesc.heightfield(TILE_CELLS, TILE_CELLS, this.heights.slice(), { x: TILE_SIZE_M, y: 1, z: TILE_SIZE_M });
    const collider = this.world.createCollider(
      shape.setTranslation(x0 + TILE_SIZE_M / 2, flat ? height - 0.1 : 0, z0 + TILE_SIZE_M / 2)
        .setCollisionGroups(GROUND_GROUPS)
        .setFriction(0.9)
    );
    this.tiles[key] = collider;
    this.registry.set(collider.handle, { type: 'ground' });
    this.tileRebuilds++;
  }

  /** Mark the tiles under a crater for rebuild at the end of the tick. */
  markDirty(x: number, z: number, radius: number) {
    const tx0 = Math.max(0, Math.floor((x - radius - 0.4 - TILE_ORIGIN_X) / TILE_SIZE_M)),
      tx1 = Math.min(TILES_X - 1, Math.floor((x + radius + 0.4 - TILE_ORIGIN_X) / TILE_SIZE_M));
    const tz0 = Math.max(0, Math.floor((z - radius - 0.4 - this.originZ) / TILE_SIZE_M)),
      tz1 = Math.min(this.tilesZ - 1, Math.floor((z + radius + 0.4 - this.originZ) / TILE_SIZE_M));
    for (let tz = tz0; tz <= tz1; tz++) for (let tx = tx0; tx <= tx1; tx++) this.dirty.add(tx + tz * TILES_X);
  }

  flush() {
    if (this.dirty.size === 0) return;
    const keys = [...this.dirty].sort((a, b) => a - b);
    this.dirty.clear();
    for (const key of keys) this.buildTile(key % TILES_X, Math.floor(key / TILES_X));
  }
}
