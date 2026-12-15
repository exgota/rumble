/**
 * Fine fronts for the eight upper California St Victorians (zMin >= 44, at least 6 m wide).
 *
 * Each house gets one axis-aligned volume of 6.67 cm cells that replaces its 20 cm front from the
 * pavement to the cornice. The 20 cm studs, floors, side walls, foundations and roof stay; the
 * volume leans on them, and the stud layer is opened behind every window and the doorway.
 */
import type { ArchitecturalDetail } from './architectural_detail';
import { SEGMENTS, type SanFranciscoCityLayout, type VictorianHouseInfo } from './city_layout';
import { CityTerrain, edgeI, edgeJ, edgeK } from './city_grid';
import { composeFront } from './facade_composition';
import { frontDesign } from './facade_designs';
import { CELLS_PER_WORLD_VOXEL } from './facade_grid';
import { frameOpenings, removeCoarseFront, type LotCells } from './facade_structure';
import { buildBlockFronts } from './victorian_block_fronts';
import type { VoxelWorld } from './world';

const MINIMUM_FRONTAGE_M = 6;
/** First floor to roof slab top, world rows. */
const ROOF_ABOVE_FIRST_FLOOR = 54;

function isUpperCaliforniaHouse(house: VictorianHouseInfo): boolean {
  return house.street === 'california' && house.style !== 'commercial' &&
    house.min[2] >= SEGMENTS.blockA[0] - 0.01 && house.max[2] - house.min[2] >= MINIMUM_FRONTAGE_M;
}

export function buildFineFacades(world: VoxelWorld, layout: SanFranciscoCityLayout): ArchitecturalDetail[] {
  const terrain = new CityTerrain();
  const details: ArchitecturalDetail[] = [];
  for (const house of layout.houses) {
    if (!isUpperCaliforniaHouse(house)) continue;
    const direction: 1 | -1 = house.facadeNormal[0] < 0 ? 1 : -1;
    const zMin = house.min[2];
    const design = frontDesign(direction, zMin);
    if (!design) throw new Error(`No front design for the house at side ${direction}, z ${zMin}`);
    // The lot's near edge is the frontage line.
    const frontX = direction > 0 ? house.min[0] : house.max[0];
    const k0 = edgeK(zMin);
    const floorJ = edgeJ(house.floorTopY[0]);
    const exposedLow = house.exposedSideNormal?.[2] === -1;
    const lot: LotCells = {
      frontI: direction > 0 ? edgeI(frontX) : edgeI(frontX) - 1,
      direction,
      k0,
      width: edgeK(house.max[2]) - k0,
      floorJ,
      roofJ: floorJ + ROOF_ABOVE_FIRST_FLOOR,
      exposedLow,
      groundJ: (u) => terrain.ground(k0 + u),
    };
    removeCoarseFront(world, lot);
    const { grid, openings } = composeFront(design, {
      width: lot.width * CELLS_PER_WORLD_VOXEL,
      floor: floorJ * CELLS_PER_WORLD_VOXEL,
      ground: (u) => lot.groundJ(Math.floor(u / CELLS_PER_WORLD_VOXEL)) * CELLS_PER_WORLD_VOXEL,
      direction,
      exposedLow,
      seed: (layout.seed * 31 + house.id) | 0,
    });
    frameOpenings(world, lot, openings);
    details.push({ kind: 'facade', origin: grid.origin(frontX, zMin), volume: grid.volume, houseId: house.id });
  }
  details.push(...buildBlockFronts(world, layout));
  return details;
}
