/**
 * Structural members for the renderer's San Francisco buildings, so they collapse story by story
 * under the same support graph the simulation uses for its procedural city.
 *
 * Every building the generator reports is a box whose street front faces -X or +X. Voxels inside it
 * are assigned by position: foundation below the first floor, then per story a floor slab, four
 * walls and four corner posts, then the roof. Yards, street furniture and the Transamerica Pyramid
 * belong to no member: they carve but never collapse.
 */
import { SF_WORLD_BOUNDS, VOXEL_SIZE_M, VoxelMat } from '../../shared/v4_protocol.ts';
import { GRID_DIM_X, GRID_DIM_Y, GRID_DIM_Z, type MemberKind, type StructuralMemberDef, type StructureSource } from '../../sim/v4/voxel_field.ts';
import type { VictorianHouseInfo } from '../../voxel/city_layout.ts';
import type { SharedVoxelStore } from './shared_voxel_store.ts';

/** Front setback of a Victorian lot (cells), holding bays, stairs and the porch. */
const VICTORIAN_SETBACK = 8;
const VICTORIAN_REAR_YARD = 6;
/** How far masonry bays project past the lot line (cells). */
const MASONRY_BAY_REACH = 4;
const WALL_BAND = 3;
/** Buildings taller than this carve but never fall: a whole tower would be one enormous island. */
const TOWER_HEIGHT_CELLS = 110;
const INDEX_CELL = 20;
const INDEX_CELLS_X = Math.ceil(GRID_DIM_X / INDEX_CELL);
const STORY_MEMBER_COUNT = 9;
const FRONT = 0,
  BACK = 1,
  LEFT = 2,
  RIGHT = 3;

const memberSlab = (story: number) => 2 + story * STORY_MEMBER_COUNT;
const memberWall = (story: number, side: number) => 2 + story * STORY_MEMBER_COUNT + 1 + side;
const memberPost = (story: number, corner: number) => 2 + story * STORY_MEMBER_COUNT + 5 + corner;

interface Building {
  indestructible: boolean;
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  yFoot: number;
  yTop: number;
  /** Top row of each floor slab (exclusive), ground floor first and roof deck last. */
  floors: number[];
  frontAtLowX: boolean;
  /** Depth bands measured from the front face, in cells. */
  frontEnd: number;
  backStart: number;
  yardStart: number;
  memberBase: number;
}

const column = (value: number) => Math.round((value - SF_WORLD_BOUNDS.minX) / VOXEL_SIZE_M);
const row = (value: number) => Math.round((value - SF_WORLD_BOUNDS.minY) / VOXEL_SIZE_M);
const slice = (value: number) => Math.round((value - SF_WORLD_BOUNDS.minZ) / VOXEL_SIZE_M);

export class SanFranciscoStructures implements StructureSource {
  readonly volumes: Building[] = [];
  readonly members: StructuralMemberDef[] = [];
  readonly detached: Uint8Array;
  lastBuilding = -1;
  lastMember = -1;
  private readonly cells = new Map<number, number[]>();

  constructor(
    houses: readonly VictorianHouseInfo[],
    private readonly store: SharedVoxelStore
  ) {
    let memberBase = 0;
    for (const house of houses) {
      const building = this.createBuilding(house, memberBase);
      const id = this.volumes.push(building) - 1;
      memberBase += 2 + (building.floors.length - 1) * STORY_MEMBER_COUNT;
      for (let cz = Math.floor(building.z0 / INDEX_CELL); cz <= Math.floor((building.z1 - 1) / INDEX_CELL); cz++) {
        for (let cx = Math.floor(building.x0 / INDEX_CELL); cx <= Math.floor((building.x1 - 1) / INDEX_CELL); cx++) {
          const key = cx + cz * INDEX_CELLS_X;
          const list = this.cells.get(key);
          if (list) list.push(id);
          else this.cells.set(key, [id]);
        }
      }
    }
    this.detached = new Uint8Array(memberBase);
    this.volumes.forEach((building, id) => this.createMembers(building, id));
  }

  private createBuilding(house: VictorianHouseInfo, memberBase: number): Building {
    const masonry = house.style === 'commercial';
    const frontAtLowX = house.facadeNormal[0] < 0;
    let x0 = column(house.min[0]),
      x1 = column(house.max[0]);
    if (masonry) {
      if (frontAtLowX) x0 -= MASONRY_BAY_REACH;
      else x1 += MASONRY_BAY_REACH;
    }
    const depth = x1 - x0;
    const yTop = row(house.max[1]) + 1;
    const floors = house.floorTopY.map(row);
    if (floors.length < 2) floors.push(Math.max(floors[0] + 10, yTop - 2));
    const yardStart = masonry ? depth : depth - VICTORIAN_REAR_YARD;
    return {
      indestructible: false,
      x0: Math.max(0, x0),
      x1: Math.min(GRID_DIM_X, x1),
      z0: Math.max(0, slice(house.min[2])),
      z1: Math.min(GRID_DIM_Z, slice(house.max[2])),
      yFoot: Math.max(0, row(house.min[1]) - 2),
      yTop: Math.min(GRID_DIM_Y, yTop),
      floors,
      frontAtLowX,
      frontEnd: (masonry ? MASONRY_BAY_REACH : VICTORIAN_SETBACK) + WALL_BAND,
      backStart: yardStart - WALL_BAND,
      yardStart,
      memberBase,
    };
  }

  /** A world voxel box for depth [a0, a1), frontage [u0, u1) and rows [y0, y1). */
  private box(building: Building, a0: number, a1: number, u0: number, u1: number, y0: number, y1: number) {
    const x = building.frontAtLowX ? [building.x0 + a0, building.x0 + a1] : [building.x1 - a1, building.x1 - a0];
    return Int32Array.of(x[0], y0, building.z0 + u0, x[1], Math.max(y0, y1), building.z0 + u1);
  }

  private pushMember(
    building: Building,
    buildingId: number,
    localIndex: number,
    kind: MemberKind,
    story: number,
    box: Int32Array,
    colliderBox: Int32Array,
    supportWeight: number,
    supportRule: StructuralMemberDef['supportRule']
  ) {
    const id = building.memberBase + localIndex;
    this.members[id] = {
      id,
      buildingId,
      localIndex,
      kind,
      story,
      box,
      colliderBox,
      supportWeight,
      supporters: [],
      dependents: [],
      supportRule,
      center: [
        SF_WORLD_BOUNDS.minX + ((colliderBox[0] + colliderBox[3]) / 2) * VOXEL_SIZE_M,
        SF_WORLD_BOUNDS.minY + ((colliderBox[1] + colliderBox[4]) / 2) * VOXEL_SIZE_M,
        SF_WORLD_BOUNDS.minZ + ((colliderBox[2] + colliderBox[5]) / 2) * VOXEL_SIZE_M,
      ],
      vertical: kind === 'wall' || kind === 'post',
      indestructible: building.floors[building.floors.length - 1] - building.floors[0] > TOWER_HEIGHT_CELLS,
      group: -1,
    };
  }

  private link(building: Building, supported: number, supporter: number) {
    const a = this.members[building.memberBase + supported],
      b = this.members[building.memberBase + supporter];
    a.supporters.push(b.id);
    b.dependents.push(a.id);
  }

  private createMembers(building: Building, buildingId: number) {
    const { floors, frontEnd, backStart, yardStart, yFoot, yTop } = building;
    const width = building.z1 - building.z0;
    const stories = floors.length - 1;
    const facade = frontEnd - WALL_BAND;
    const first = floors[0] - 2,
      roofBase = floors[stories] - 2;
    const add = (localIndex: number, kind: MemberKind, story: number, box: Int32Array, collider: Int32Array, weight: number, rule: StructuralMemberDef['supportRule']) =>
      this.pushMember(building, buildingId, localIndex, kind, story, box, collider, weight, rule);

    add(0, 'foundation', -1, this.box(building, 0, yardStart, 0, width, yFoot, first), this.box(building, facade, yardStart, 0, width, yFoot, first), 1, 'ground');
    add(1, 'roof', stories, this.box(building, 0, yardStart, 0, width, roofBase, yTop), this.box(building, facade, yardStart, 0, width, roofBase, roofBase + 3), 1, 'fraction');
    for (let story = 0; story < stories; story++) {
      const y0 = floors[story] - 2,
        y1 = floors[story + 1] - 2;
      add(
        memberSlab(story),
        'slab',
        story,
        this.box(building, frontEnd, backStart, WALL_BAND, width - WALL_BAND, y0, y1),
        this.box(building, frontEnd, backStart, WALL_BAND, width - WALL_BAND, y0, y0 + 2),
        1,
        story === 0 ? 'single' : 'fraction'
      );
      const wall = (side: number, box: Int32Array, collider: Int32Array) => add(memberWall(story, side), 'wall', story, box, collider, 2, 'single');
      wall(FRONT, this.box(building, 0, frontEnd, WALL_BAND, width - WALL_BAND, y0, y1), this.box(building, facade, frontEnd, WALL_BAND, width - WALL_BAND, y0, y1));
      wall(BACK, this.box(building, backStart, yardStart, WALL_BAND, width - WALL_BAND, y0, y1), this.box(building, backStart, yardStart, WALL_BAND, width - WALL_BAND, y0, y1));
      wall(LEFT, this.box(building, frontEnd, backStart, 0, WALL_BAND, y0, y1), this.box(building, frontEnd, backStart, 0, 2, y0, y1));
      wall(RIGHT, this.box(building, frontEnd, backStart, width - WALL_BAND, width, y0, y1), this.box(building, frontEnd, backStart, width - 2, width, y0, y1));
      for (let corner = 0; corner < 4; corner++) {
        const rear = (corner & 2) !== 0,
          right = (corner & 1) !== 0;
        const u0 = right ? width - WALL_BAND : 0;
        add(
          memberPost(story, corner),
          'post',
          story,
          this.box(building, rear ? backStart : 0, rear ? yardStart : frontEnd, u0, u0 + WALL_BAND, y0, y1),
          this.box(building, rear ? backStart : facade, rear ? yardStart : frontEnd, u0, u0 + WALL_BAND, y0, y1),
          1.25,
          'single'
        );
      }
    }
    // Story 0 rests on the foundation; slab s on the walls and posts below it; walls and posts on
    // their slab; the roof on the top story.
    for (let story = 0; story < stories; story++) {
      const restsOn = story === 0 ? 0 : memberSlab(story);
      for (let side = 0; side < 4; side++) this.link(building, memberWall(story, side), restsOn);
      for (let corner = 0; corner < 4; corner++) this.link(building, memberPost(story, corner), restsOn);
      if (story === 0) this.link(building, memberSlab(0), 0);
      const above = story + 1 < stories ? memberSlab(story + 1) : 1;
      for (let side = 0; side < 4; side++) this.link(building, above, memberWall(story, side));
      for (let corner = 0; corner < 4; corner++) this.link(building, above, memberPost(story, corner));
    }
  }

  /** The member owning a cell by position, whether or not anything is left of it; -1 for none. */
  owner(ix: number, iy: number, iz: number): number {
    const list = this.cells.get(Math.floor(ix / INDEX_CELL) + Math.floor(iz / INDEX_CELL) * INDEX_CELLS_X);
    if (!list) return -1;
    for (let index = 0; index < list.length; index++) {
      const building = this.volumes[list[index]];
      if (ix < building.x0 || ix >= building.x1 || iz < building.z0 || iz >= building.z1 || iy < building.yFoot || iy >= building.yTop) continue;
      this.lastBuilding = list[index];
      const { floors, memberBase } = building;
      const depth = building.frontAtLowX ? ix - building.x0 : building.x1 - 1 - ix;
      if (depth >= building.yardStart) return -1;
      if (iy < floors[0] - 2) return memberBase;
      const stories = floors.length - 1;
      if (iy >= floors[stories] - 2) return memberBase + 1;
      let story = 0;
      while (iy >= floors[story + 1] - 2) story++;
      const u = iz - building.z0,
        width = building.z1 - building.z0;
      const front = depth < building.frontEnd,
        back = depth >= building.backStart,
        left = u < WALL_BAND,
        right = u >= width - WALL_BAND;
      if ((front || back) && (left || right)) return memberBase + memberPost(story, (back ? 2 : 0) + (right ? 1 : 0));
      if (front) return memberBase + memberWall(story, FRONT);
      if (back) return memberBase + memberWall(story, BACK);
      if (left) return memberBase + memberWall(story, LEFT);
      if (right) return memberBase + memberWall(story, RIGHT);
      return memberBase + memberSlab(story);
    }
    return -1;
  }

  classify(ix: number, iy: number, iz: number): number {
    this.lastBuilding = -1;
    this.lastMember = -1;
    if (ix < 0 || iy < 0 || iz < 0 || ix >= GRID_DIM_X || iy >= GRID_DIM_Y || iz >= GRID_DIM_Z) return VoxelMat.Air;
    const material = this.store.pristineMaterial(ix, iy, iz);
    if (material === VoxelMat.Air) return VoxelMat.Air;
    this.lastMember = this.owner(ix, iy, iz);
    if (this.lastMember >= 0 && this.detached[this.lastMember]) return VoxelMat.Air;
    return material;
  }

  memberAt(ix: number, iy: number, iz: number) {
    this.classify(ix, iy, iz);
    return this.lastMember;
  }
}
