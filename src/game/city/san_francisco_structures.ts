/** Story partitions and authored load paths for the Bell Exchange voxel stream. */
import { parcels, links, point, ORIGIN_X, ORIGIN_Z } from '../../voxel/city_survey.ts';
import { SF_WORLD_BOUNDS, VOXEL_SIZE_M, VoxelMat } from '../../shared/v4_protocol.ts';
import { GRID_DIM_X, GRID_DIM_Y, GRID_DIM_Z, type MemberKind, type StructuralMemberDef, type StructureSource } from '../../sim/v4/voxel_field.ts';
import type { VictorianHouseInfo } from '../../voxel/city_layout.ts';
import type { SharedVoxelStore } from './shared_voxel_store.ts';

const WALL_BAND = 3;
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
  readonly islandLimit = 36;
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
    this.volumes.forEach((building, id) => this.createMembers(building, id));
    this.createLandmarks();
    this.detached = new Uint8Array(this.members.length);
  }

  private createBuilding(house: VictorianHouseInfo, memberBase: number): Building {
    const frontAtLowX = house.facadeNormal[0] < 0;
    const x0 = column(house.min[0]),
      x1 = column(house.max[0]);
    const depth = x1 - x0;
    const yTop = row(parcels[house.id].purpose === 'bell' ? 14 : house.max[1]) + 1;
    const floors = house.floorTopY.map(row);
    if (floors.length < 2) floors.push(Math.max(floors[0] + 10, yTop - 2));
    const yardStart = depth;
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
      frontEnd: WALL_BAND,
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
      indestructible: false,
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
    const add = (
      localIndex: number,
      kind: MemberKind,
      story: number,
      box: Int32Array,
      collider: Int32Array,
      weight: number,
      rule: StructuralMemberDef['supportRule']
    ) => this.pushMember(building, buildingId, localIndex, kind, story, box, collider, weight, rule);

    add(
      0,
      'foundation',
      -1,
      this.box(building, 0, yardStart, 0, width, yFoot, first),
      this.box(building, facade, yardStart, 0, width, yFoot, first),
      1,
      'ground'
    );
    add(
      1,
      'roof',
      stories,
      this.box(building, 0, yardStart, 0, width, roofBase, yTop),
      this.box(building, facade, yardStart, 0, width, roofBase, roofBase + 3),
      1,
      'fraction'
    );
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
      wall(
        FRONT,
        this.box(building, 0, frontEnd, WALL_BAND, width - WALL_BAND, y0, y1),
        this.box(building, facade, frontEnd, WALL_BAND, width - WALL_BAND, y0, y1)
      );
      wall(
        BACK,
        this.box(building, backStart, yardStart, WALL_BAND, width - WALL_BAND, y0, y1),
        this.box(building, backStart, yardStart, WALL_BAND, width - WALL_BAND, y0, y1)
      );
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

  /** Authored joints have priority over the ordinary floor and wall partition. */
  private readonly joints = new Map<number, StructuralMemberDef[]>();

  private createLandmarks() {
    const parcel = (purpose: string) => parcels.find((lot) => lot.purpose === purpose)!.id;
    const region = (buildingId: number, kind: MemberKind, story: number, bounds: number[], supports: number[] = [], hinge?: number) => {
      const [x, y, z, east, top, south] = bounds;
      const box = Int32Array.of(column(x + ORIGIN_X), row(y), slice(z + ORIGIN_Z), column(east + ORIGIN_X), row(top), slice(south + ORIGIN_Z));
      const id = this.members.length;
      const member: StructuralMemberDef & { hinge?: number } = {
        id,
        buildingId,
        localIndex: id - this.volumes[buildingId].memberBase,
        kind,
        story,
        box,
        center: point((x + east) / 2, (y + top) / 2, (z + south) / 2),
        vertical: kind === 'post' || kind === 'pile',
        indestructible: false,
        group: -1,
        supportWeight: 1,
        supporters: supports,
        dependents: [],
        supportRule: supports.length > 1 ? 'fraction' : 'single',
      };
      if (hinge !== undefined) {
        member.hinge = hinge;
        member.colliderBox = box.slice();
        member.colliderBox[1] = row(2.4);
        member.colliderBox[4] = row(2.8);
      }
      this.members.push(member);
      for (const support of supports) this.members[support].dependents.push(id);
      for (let a = Math.floor(box[0] / INDEX_CELL); a <= Math.floor((box[3] - 1) / INDEX_CELL); a++)
        for (let c = Math.floor(box[2] / INDEX_CELL); c <= Math.floor((box[5] - 1) / INDEX_CELL); c++) {
          const key = a + c * INDEX_CELLS_X;
          if (!this.joints.has(key)) this.joints.set(key, []);
          this.joints.get(key)!.push(member);
        }
      return id;
    };
    const bearings = (id: number, xs: number[], zs: number[], bottom: number, top: number, seat: number) =>
      xs.flatMap((x) => zs.map((z) => region(id, 'post', 0, [x - 0.4, bottom, z - 0.4, x + 0.4, top, z + 0.4], [seat])));
    const bell = parcel('bell');
    const piers = bearings(bell, [91, 101], [83, 93], 5.2, 13.2, this.volumes[bell].memberBase);
    const courses = [13.2, 17.2, 21.2, 25.2, 30.4, 35.6, 40.8];
    let previous = -1;
    for (let tier = 0; tier < courses.length - 1; tier++) {
      const radius = [6.4, 6.4, 6.4, 6.6, 4.2, 1.8][tier];
      const id = region(bell, 'roof', tier + 2, [96 - radius, courses[tier], 88 - radius, 96 + radius, courses[tier + 1], 88 + radius], piers.slice());
      // A through-cut also releases every course above the missing one.
      if (previous >= 0) this.members[previous].dependents.push(id);
      previous = id;
    }
    const bakery = parcels.find((lot) => lot.purpose === 'bakery' && lot.x === 26)!.id;
    const legs = bearings(bakery, [30, 34], [49, 53], 18.2, 20.8, this.volumes[bakery].memberBase + 1);
    region(bakery, 'roof', 3, [29.4, 20.8, 48.4, 34.6, 24.2, 53.6], legs);
    region(bakery, 'slab', 2, [29.4, 18.2, 48.4, 34.6, 20.8, 53.6], legs);
    const gate = parcel('gate');
    const brackets = bearings(gate, [100, 106], [38, 42], 5.2, 8.6, this.volumes[gate].memberBase);
    region(gate, 'slab', 1, [100, 8.6, 38, 106, 10.4, 42], brackets);
    const studio = parcel('studio');
    const supports = bearings(studio, [84, 90], [126, 132], 5.2, 8.6, this.volumes[studio].memberBase);
    const landing = region(studio, 'slab', 1, [83, 8.6, 125, 91, 10.4, 133], supports);
    const terrace = region(studio, 'slab', 2, [83, 12.6, 125, 91, 14.4, 133], [landing]);
    region(studio, 'roof', 3, [83, 16.6, 125, 91, 18.8, 133], [terrace]);
    for (const [x, z, east, south, y, top, width, style] of links) {
      const horizontal = east !== x;
      const half = width / 2 + 0.2;
      const ends = parcels.filter((lot) =>
        [
          [x, z],
          [east, south],
        ].some(([a, c]) => a >= lot.x && a <= lot.east && c >= lot.z && c <= lot.south)
      );
      const seats = ends.map((lot) => this.volumes[lot.id].memberBase + 1);
      if (style === 'garden') seats.push(terrace);
      const owner = ends[0]?.id ?? parcel('cannery');
      for (const part of [0, 1]) {
        const u = (east - x) / 2,
          v = (south - z) / 2;
        const bounds = [
          x + part * u - (horizontal ? 0 : half),
          Math.min(y, top) - 0.8,
          z + part * v - (horizontal ? half : 0),
          x + (part + 1) * u + (horizontal ? 0 : half),
          Math.max(y, top) + 3,
          z + (part + 1) * v + (horizontal ? half : 0),
        ];
        const section = region(owner, 'slab', 2, bounds);
        const member = this.members[section];
        member.colliderBox = member.box.slice();
        member.colliderBox[1] = row(y + (top - y) * (0.25 + 0.5 * part) - 0.4);
        member.colliderBox[4] = member.colliderBox[1] + 2;
        for (const seat of seats) {
          this.members[seat].dependents.push(section);
          member.supporters.push(seat);
        }
      }
    }
    const pier = parcel('cannery');
    // The driven foot stays in the seabed. Only the timber above the waterline
    // falls, so its rigid bounds cannot wedge the descending leaf against the bed.
    const piles = [82, 88, 94].map((z) => region(pier, 'pile', -1, [169.4, -1.2, z - 0.6, 170.6, 2.4, z + 0.6]));
    for (const x of [166, 170]) region(pier, 'slab', 0, [x, 0.2, 80, x + 4, 3.8, 96], piles, x === 166 ? 1 : -1);
  }

  /** The member owning a cell by position, whether or not anything is left of it; -1 for none. */
  owner(ix: number, iy: number, iz: number): number {
    const key = Math.floor(ix / INDEX_CELL) + Math.floor(iz / INDEX_CELL) * INDEX_CELLS_X;
    const joints = this.joints.get(key);
    if (joints)
      for (const member of joints) {
        const box = member.box;
        if (ix >= box[0] && ix < box[3] && iy >= box[1] && iy < box[4] && iz >= box[2] && iz < box[5]) {
          this.lastBuilding = member.buildingId;
          return member.id;
        }
      }
    const list = this.cells.get(key);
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
