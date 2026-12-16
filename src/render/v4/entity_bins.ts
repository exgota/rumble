import { VOXEL_SIZE_M, type Vec3 } from '../../shared/v4_protocol';
import { REGION_CHUNKS, REGIONS_X, REGIONS_Y, REGIONS_Z } from '../../voxel/mesher';
import { CHUNK_DIM, WORLD_ORIGIN } from '../../voxel/world';

// Subdivide each 12.8 m mesh region into octants so a collapse in one corner
// does not add every articulated limb to rays in the other seven.
export const BIN_SIZE = CHUNK_DIM * REGION_CHUNKS * VOXEL_SIZE_M * 0.5;
export const BIN_DIMENSIONS = [REGIONS_X * 2, REGIONS_Y * 2, REGIONS_Z * 2] as const;
const [width, height, depth] = BIN_DIMENSIONS;
export const BIN_TEXTURE_HEIGHT = height * depth + 1;
export const ENTITY_BIN_COUNT = width * BIN_TEXTURE_HEIGHT;
/** Words of one bin's row mask: sixteen cover 512 entity table rows, as four vec4<u32> / RGBA32UI texels. */
export const ENTITY_MASK_WORDS = 16;
/** RGBA32UI texels of one bin in the WebGL2 bin texture, laid side by side along x. */
export const ENTITY_MASK_TEXELS = ENTITY_MASK_WORDS / 4;
const outside = width * height * depth;

/** One row mask per bin. The extra bin catches entities straddling or outside the city, including
 * flying debris. */
export class EntityBins {
  readonly masks = new Uint32Array(ENTITY_BIN_COUNT * ENTITY_MASK_WORDS);
  readonly minimum = new Float32Array(3);
  readonly maximum = new Float32Array(3);
  private readonly first = new Int32Array(3);
  private readonly last = new Int32Array(3);

  clear(): void {
    this.masks.fill(0);
    this.minimum.fill(1e6);
    this.maximum.fill(-1e6);
  }

  insert(row: number, minimum: Vec3, maximum: Vec3): void {
    const word = row >>> 5;
    const bit = 1 << (row & 31);
    const { first, last } = this;
    for (let axis = 0; axis < 3; axis++) {
      // Include shared faces on both sides even after f32 rounding.
      const start = (minimum[axis] - WORLD_ORIGIN[axis] - 0.001) / BIN_SIZE;
      const end = (maximum[axis] - WORLD_ORIGIN[axis] + 0.001) / BIN_SIZE;
      if (start < 0 || end >= BIN_DIMENSIONS[axis]) this.masks[outside * ENTITY_MASK_WORDS + word] |= bit;
      first[axis] = Math.max(0, Math.floor(start));
      last[axis] = Math.min(BIN_DIMENSIONS[axis] - 1, Math.floor(end));
      this.minimum[axis] = Math.min(this.minimum[axis], Math.max(0, start));
      this.maximum[axis] = Math.max(this.maximum[axis], Math.min(BIN_DIMENSIONS[axis], end));
    }
    for (let z = first[2]; z <= last[2]; z++) for (let y = first[1]; y <= last[1]; y++)
      for (let x = first[0]; x <= last[0]; x++) this.masks[(x + width * (y + height * z)) * ENTITY_MASK_WORDS + word] |= bit;
  }
}
