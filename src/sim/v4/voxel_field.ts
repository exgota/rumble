/**
 * Authoritative ~20 cm micro-voxel field for Rumble v4 gameplay.
 *
 * The pristine city is a pure function of the layout (`StructureGenerator.classify`), so
 * nothing is stored until something breaks. Carving materializes 16^3 chunks copy-on-write.
 * Whole structural members that detach are masked by a flag, so a collapsing Victorian
 * costs no chunk copies. The street surface is a smooth analytic profile; blast craters
 * lower it through `CraterField` (a 2.5D depth map at voxel resolution).
 *
 * Every structure voxel belongs to at most one structural member (foundation, slab, wall,
 * post, pile or roof). Members are what the support graph in `fracture.ts` reasons about.
 */
import { SF_WORLD_BOUNDS, VOXEL_CHUNK_DIM, VOXEL_SIZE_M, VoxelMat, type Vec3, type VoxelCarveOp } from '../../shared/v4_protocol.ts';
import { hashUnit3 } from './deterministic_random.ts';
import {
  BAY_SEAWALL_Z,
  streetElevationAt,
  type BuildingFootprint,
  type CityLayout,
} from './terrain.ts';

export const GRID_DIM_X = Math.round((SF_WORLD_BOUNDS.maxX - SF_WORLD_BOUNDS.minX) / VOXEL_SIZE_M); // 960
export const GRID_DIM_Y = Math.round((SF_WORLD_BOUNDS.maxY - SF_WORLD_BOUNDS.minY) / VOXEL_SIZE_M); // 500
export const GRID_DIM_Z = Math.round((SF_WORLD_BOUNDS.maxZ - SF_WORLD_BOUNDS.minZ) / VOXEL_SIZE_M); // 960
export const CHUNKS_X = Math.ceil(GRID_DIM_X / VOXEL_CHUNK_DIM);
export const CHUNKS_Y = Math.ceil(GRID_DIM_Y / VOXEL_CHUNK_DIM);
export const CHUNKS_Z = Math.ceil(GRID_DIM_Z / VOXEL_CHUNK_DIM);
const CHUNK_VOLUME = VOXEL_CHUNK_DIM * VOXEL_CHUNK_DIM * VOXEL_CHUNK_DIM;
const INDEX_CELL = 20; // 4 m spatial-index cells
const INDEX_CELLS_X = Math.ceil(GRID_DIM_X / INDEX_CELL);
const INDEX_CELLS_Z = Math.ceil(GRID_DIM_Z / INDEX_CELL);
const AIR = VoxelMat.Air as number;

export const voxelIndexX = (x: number) => Math.floor((x - SF_WORLD_BOUNDS.minX) / VOXEL_SIZE_M + 1e-9);
export const voxelIndexY = (y: number) => Math.floor((y - SF_WORLD_BOUNDS.minY) / VOXEL_SIZE_M + 1e-9);
export const voxelIndexZ = (z: number) => Math.floor((z - SF_WORLD_BOUNDS.minZ) / VOXEL_SIZE_M + 1e-9);
export const voxelCenterX = (ix: number) => SF_WORLD_BOUNDS.minX + (ix + 0.5) * VOXEL_SIZE_M;
export const voxelCenterY = (iy: number) => SF_WORLD_BOUNDS.minY + (iy + 0.5) * VOXEL_SIZE_M;
export const voxelCenterZ = (iz: number) => SF_WORLD_BOUNDS.minZ + (iz + 0.5) * VOXEL_SIZE_M;
export const voxelMinX = (ix: number) => SF_WORLD_BOUNDS.minX + ix * VOXEL_SIZE_M;
export const voxelMinY = (iy: number) => SF_WORLD_BOUNDS.minY + iy * VOXEL_SIZE_M;
export const voxelMinZ = (iz: number) => SF_WORLD_BOUNDS.minZ + iz * VOXEL_SIZE_M;

export function chunkKeyOf(ix: number, iy: number, iz: number) {
  return ((ix >> 4) + CHUNKS_X * ((iy >> 4) + CHUNKS_Y * (iz >> 4))) | 0;
}

export function chunkKeyLabel(key: number) {
  const cx = key % CHUNKS_X;
  const rest = (key - cx) / CHUNKS_X;
  const cy = rest % CHUNKS_Y;
  const cz = (rest - cy) / CHUNKS_Y;
  return `${cx},${cy},${cz}`;
}

export interface MaterialProperties {
  /** Resistance to blast carving (same scale as VoxelCarveOp.strength). */
  strength: number;
  /** Density in kg/m^3 for island mass. */
  density: number;
}

/** Sim-side gameplay material table, indexed by VoxelMat. */
export const MATERIAL_PROPERTIES: readonly MaterialProperties[] = (() => {
  const table: MaterialProperties[] = [];
  const set = (id: VoxelMat, strength: number, density: number) => (table[id] = { strength, density });
  set(VoxelMat.Air, 0, 0);
  set(VoxelMat.Asphalt, 1.6, 2300);
  set(VoxelMat.WetAsphalt, 1.6, 2300);
  set(VoxelMat.Sidewalk, 1.8, 2400);
  set(VoxelMat.SteelRail, 4.5, 7850);
  set(VoxelMat.LaneYellow, 1.6, 2300);
  set(VoxelMat.BrickRed, 2.0, 1900);
  set(VoxelMat.BrickWarm, 2.0, 1900);
  for (const plaster of [
    VoxelMat.PlasterMint,
    VoxelMat.PlasterTerracotta,
    VoxelMat.PlasterOchre,
    VoxelMat.PlasterCream,
    VoxelMat.PlasterSlate,
    VoxelMat.PlasterCoral,
  ])
    set(plaster, 0.9, 1300);
  set(VoxelMat.WoodTrim, 2.2, 600);
  set(VoxelMat.WoodStud, 2.6, 550);
  set(VoxelMat.WoodPlank, 1.8, 650);
  set(VoxelMat.GlassDark, 0.2, 2500);
  set(VoxelMat.GlassWarmLit, 0.2, 2500);
  set(VoxelMat.RoofSlate, 1.2, 1800);
  set(VoxelMat.TransamericaStone, 3.0, 2400);
  set(VoxelMat.TransamericaGlass, 0.4, 2500);
  set(VoxelMat.CableCarVermilion, 2.5, 800);
  set(VoxelMat.CableCarCream, 2.5, 800);
  set(VoxelMat.CybercabGold, 3.0, 900);
  set(VoxelMat.CybercabGlass, 0.4, 2500);
  set(VoxelMat.CybercabLightbarWarm, 0.5, 1200);
  set(VoxelMat.FoliageOlive, 0.3, 400);
  set(VoxelMat.FoliageDeep, 0.3, 400);
  set(VoxelMat.DummyYellow, 1.0, 1000);
  set(VoxelMat.DummyBlack, 1.0, 1000);
  set(VoxelMat.MetalGunmetal, 4.0, 7800);
  set(VoxelMat.MetalBrass, 3.5, 8500);
  set(VoxelMat.EmberAmber, 0.5, 1500);
  set(VoxelMat.WaterBay, 0, 1000);
  return table;
})();

export const isGlass = (material: number) =>
  material === VoxelMat.GlassDark ||
  material === VoxelMat.GlassWarmLit ||
  material === VoxelMat.TransamericaGlass;

export type MemberKind = 'foundation' | 'roof' | 'slab' | 'wall' | 'post' | 'pile';

export interface StructuralMemberDef {
  id: number;
  buildingId: number;
  localIndex: number;
  kind: MemberKind;
  /** Story index; -1 for foundations and piles, `stories` for roofs. */
  story: number;
  /** World voxel box [x0, y0, z0, x1, y1, z1), max exclusive. Boxes may overlap; voxels never do. */
  box: Int32Array;
  /** Contribution of this member to the capacity of whatever rests on it. */
  supportWeight: number;
  /** Global ids of the members this one rests on. Empty means it rests on the ground. */
  supporters: number[];
  /** Global ids of the members resting on this one. */
  dependents: number[];
  /** 'single' members fall when any supporter falls; 'fraction' members need 40% of supporter weight. */
  supportRule: 'ground' | 'single' | 'fraction';
  /** Center in meters, for directional buckling. */
  center: Vec3;
  /** Vertical members can be severed by a cut through one layer. */
  vertical: boolean;
  indestructible: boolean;
  /** Members sharing a group detach together as one compound island (Transamerica tiers). -1 for none. */
  group: number;
  /** Tighter box for the static physics collider when `box` covers much air (porches, bays). */
  colliderBox?: Int32Array;
}

/**
 * The structures of a city: which voxels exist in the untouched city and which structural member
 * owns each. `StructureGenerator` below derives them from a procedural layout; a city with authored
 * voxels derives them from its own data.
 */
export interface StructureSource {
  readonly volumes: readonly { indestructible: boolean }[];
  readonly members: StructuralMemberDef[];
  /** 1 when a member has detached into a dynamic island (its voxels read as air). */
  readonly detached: Uint8Array;
  lastBuilding: number;
  lastMember: number;
  classify(ix: number, iy: number, iz: number): number;
  memberAt(ix: number, iy: number, iz: number): number;
}

export interface BuildingVolume {
  footprint: BuildingFootprint;
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  yFoot: number;
  yBase: number;
  yTop: number;
  depth: number;
  width: number;
  storyVox: number;
  stories: number;
  roofVox: number;
  memberBase: number;
  memberCount: number;
  /** Pier pile lookup: local u / v -> pile column / row index, or -1. */
  pileU: Int16Array | null;
  pileV: Int16Array | null;
  pileColumns: number;
  indestructible: boolean;
  /** Seed for window lighting variation. */
  windowSeed: number;
}

const FRONT = 0,
  BACK = 1,
  LEFT = 2,
  RIGHT = 3;
const STORY_MEMBER_COUNT = 9; // slab, 4 walls, 4 posts
const memberSlab = (story: number) => 2 + story * STORY_MEMBER_COUNT;
const memberWall = (story: number, side: number) => 2 + story * STORY_MEMBER_COUNT + 1 + side;
const memberPost = (story: number, corner: number) => 2 + story * STORY_MEMBER_COUNT + 5 + corner;

/**
 * Pure pristine-city voxel generator. `classify` returns the material at a world voxel and
 * records the owning building and member in `lastBuilding` / `lastMember`.
 */
export class StructureGenerator implements StructureSource {
  readonly volumes: BuildingVolume[] = [];
  readonly members: StructuralMemberDef[] = [];
  /** 1 when a member has detached into a dynamic island (its voxels read as air). */
  readonly detached: Uint8Array;
  private readonly cells: (number[] | undefined)[] = new Array(INDEX_CELLS_X * INDEX_CELLS_Z);
  lastBuilding = -1;
  lastMember = -1;

  constructor(readonly layout: CityLayout) {
    let memberBase = 0;
    for (const footprint of layout.buildings) {
      const volume = this.createVolume(footprint, memberBase);
      this.volumes.push(volume);
      memberBase += volume.memberCount;
      for (let cz = Math.floor(volume.z0 / INDEX_CELL); cz <= Math.floor((volume.z1 - 1) / INDEX_CELL); cz++) {
        for (let cx = Math.floor(volume.x0 / INDEX_CELL); cx <= Math.floor((volume.x1 - 1) / INDEX_CELL); cx++) {
          if (cx < 0 || cz < 0 || cx >= INDEX_CELLS_X || cz >= INDEX_CELLS_Z) continue;
          const key = cx + cz * INDEX_CELLS_X;
          (this.cells[key] ??= []).push(footprint.id);
        }
      }
    }
    this.detached = new Uint8Array(memberBase);
    for (const volume of this.volumes) this.createMembers(volume);
  }

  private createVolume(footprint: BuildingFootprint, memberBase: number): BuildingVolume {
    const x0 = Math.round((footprint.minX - SF_WORLD_BOUNDS.minX) / VOXEL_SIZE_M);
    const x1 = Math.round((footprint.maxX - SF_WORLD_BOUNDS.minX) / VOXEL_SIZE_M);
    const z0 = Math.round((footprint.minZ - SF_WORLD_BOUNDS.minZ) / VOXEL_SIZE_M);
    const z1 = Math.round((footprint.maxZ - SF_WORLD_BOUNDS.minZ) / VOXEL_SIZE_M);
    const yFoot = Math.max(0, Math.round((footprint.footingY - SF_WORLD_BOUNDS.minY) / VOXEL_SIZE_M));
    const yBase = Math.round((footprint.baseY - SF_WORLD_BOUNDS.minY) / VOXEL_SIZE_M);
    const storyVox = Math.round(footprint.storyHeightM / VOXEL_SIZE_M);
    const roofVox = Math.round(footprint.roofHeightM / VOXEL_SIZE_M);
    const alongX = footprint.facing === 'pos_x' || footprint.facing === 'neg_x';
    const depth = alongX ? x1 - x0 : z1 - z0;
    const width = alongX ? z1 - z0 : x1 - x0;
    let pileU: Int16Array | null = null,
      pileV: Int16Array | null = null,
      pileColumns = 0,
      pileCount = 0;
    if (footprint.kind === 'pier_shed') {
      const columnsU = 4,
        rowsV = 4;
      pileU = new Int16Array(depth).fill(-1);
      pileV = new Int16Array(width).fill(-1);
      for (let index = 0; index < columnsU; index++) {
        const start = Math.round((index * (depth - 2)) / (columnsU - 1));
        pileU[start] = pileU[start + 1] = index;
      }
      for (let index = 0; index < rowsV; index++) {
        const start = Math.round((index * (width - 2)) / (rowsV - 1));
        pileV[start] = pileV[start + 1] = index;
      }
      pileColumns = columnsU;
      pileCount = columnsU * rowsV;
    }
    const simple = footprint.kind === 'retaining_wall' || footprint.kind === 'planter';
    const memberCount = simple ? 1 : 2 + footprint.stories * STORY_MEMBER_COUNT + pileCount;
    return {
      footprint,
      x0,
      x1,
      z0,
      z1,
      yFoot,
      yBase,
      yTop: simple ? yBase + storyVox : yBase + footprint.stories * storyVox + roofVox,
      depth,
      width,
      storyVox,
      stories: footprint.stories,
      roofVox,
      memberBase,
      memberCount,
      pileU,
      pileV,
      pileColumns,
      indestructible: footprint.kind === 'retaining_wall',
      windowSeed: footprint.id * 7919 + 17,
    };
  }

  /** Convert a local (u = depth from facade, v = along frontage) box to a world voxel box. */
  private localBox(volume: BuildingVolume, u0: number, u1: number, v0: number, v1: number, y0: number, y1: number) {
    const box = new Int32Array(6);
    box[1] = y0;
    box[4] = y1;
    switch (volume.footprint.facing) {
      case 'neg_x':
        box[0] = volume.x0 + u0;
        box[3] = volume.x0 + u1;
        box[2] = volume.z0 + v0;
        box[5] = volume.z0 + v1;
        break;
      case 'pos_x':
        box[0] = volume.x1 - u1;
        box[3] = volume.x1 - u0;
        box[2] = volume.z0 + v0;
        box[5] = volume.z0 + v1;
        break;
      case 'pos_z':
        box[2] = volume.z1 - u1;
        box[5] = volume.z1 - u0;
        box[0] = volume.x0 + v0;
        box[3] = volume.x0 + v1;
        break;
      case 'neg_z':
        box[2] = volume.z0 + u0;
        box[5] = volume.z0 + u1;
        box[0] = volume.x0 + v0;
        box[3] = volume.x0 + v1;
        break;
    }
    return box;
  }

  private pushMember(
    volume: BuildingVolume,
    localIndex: number,
    kind: MemberKind,
    story: number,
    box: Int32Array,
    supportWeight: number,
    supportRule: StructuralMemberDef['supportRule'],
    vertical: boolean
  ) {
    const id = volume.memberBase + localIndex;
    this.members[id] = {
      id,
      buildingId: volume.footprint.id,
      localIndex,
      kind,
      story,
      box,
      supportWeight,
      supporters: [],
      dependents: [],
      supportRule,
      center: [
        SF_WORLD_BOUNDS.minX + ((box[0] + box[3]) / 2) * VOXEL_SIZE_M,
        SF_WORLD_BOUNDS.minY + ((box[1] + box[4]) / 2) * VOXEL_SIZE_M,
        SF_WORLD_BOUNDS.minZ + ((box[2] + box[5]) / 2) * VOXEL_SIZE_M,
      ],
      vertical,
      indestructible: volume.indestructible,
      group: -1,
    };
  }

  private link(volume: BuildingVolume, supported: number, supporter: number) {
    const a = this.members[volume.memberBase + supported],
      b = this.members[volume.memberBase + supporter];
    a.supporters.push(b.id);
    b.dependents.push(a.id);
  }

  private createMembers(volume: BuildingVolume) {
    const { footprint, depth: d, width: w, storyVox: h, stories, yBase, yFoot, yTop } = volume;
    if (footprint.kind === 'retaining_wall' || footprint.kind === 'planter') {
      this.pushMember(volume, 0, 'foundation', -1, this.localBox(volume, 0, d, 0, w, yFoot, yTop), 1, 'ground', false);
      return;
    }
    const pier = footprint.kind === 'pier_shed';
    const pyramid = footprint.kind === 'transamerica_pyramid';
    this.pushMember(
      volume,
      0,
      'foundation',
      -1,
      this.localBox(volume, 0, d, 0, w, pier ? yBase - 2 : yFoot, yBase),
      1,
      pier ? 'fraction' : 'ground',
      false
    );
    const roofBase = yBase + stories * h;
    this.pushMember(volume, 1, 'roof', stories, this.localBox(volume, 0, d, 0, w, roofBase, yTop), 1, 'fraction', false);
    for (let story = 0; story < stories; story++) {
      const y0 = yBase + story * h,
        y1 = y0 + h;
      if (pyramid) {
        const half = d / 2;
        const taper = (half - 5) / (stories * h);
        const hsBottom = half - taper * story * h;
        const hsTop = half - taper * ((story + 1) * h - 1);
        const inner = Math.max(1, Math.floor(hsTop - 4));
        const outer = Math.ceil(hsBottom);
        const lo = Math.floor(half - outer),
          hi = Math.ceil(half + outer);
        const slabHalf = Math.floor(hsBottom - 2);
        this.pushMember(
          volume,
          memberSlab(story),
          'slab',
          story,
          this.localBox(volume, Math.floor(half - slabHalf), Math.ceil(half + slabHalf), Math.floor(half - slabHalf), Math.ceil(half + slabHalf), y0, y0 + 2),
          1,
          story === 0 ? 'single' : 'fraction',
          false
        );
        // Shell faces: front (low u), back (high u), left (low v), right (high v).
        const faces: [number, number, number, number][] = [
          [lo, Math.ceil(half - inner), lo, hi],
          [Math.floor(half + inner), hi, lo, hi],
          [lo, hi, lo, Math.ceil(half - inner)],
          [lo, hi, Math.floor(half + inner), hi],
        ];
        faces.forEach(([u0, u1, v0, v1], side) =>
          this.pushMember(volume, memberWall(story, side), 'wall', story, this.localBox(volume, u0, u1, v0, v1, y0, y1), 1.5, 'single', true)
        );
        const ribInner = Math.floor(hsTop - 4);
        for (let corner = 0; corner < 4; corner++) {
          const highU = (corner & 2) !== 0,
            highV = (corner & 1) !== 0;
          const u0 = highU ? Math.floor(half + ribInner) : lo,
            u1 = highU ? hi : Math.ceil(half - ribInner);
          const v0 = highV ? Math.floor(half + ribInner) : lo,
            v1 = highV ? hi : Math.ceil(half - ribInner);
          this.pushMember(volume, memberPost(story, corner), 'post', story, this.localBox(volume, u0, u1, v0, v1, y0, y1), 2.5, 'single', true);
        }
        const leader = volume.memberBase + memberSlab(story);
        for (let index = 0; index < STORY_MEMBER_COUNT; index++) this.members[leader + index].group = leader;
      } else {
        this.pushMember(volume, memberSlab(story), 'slab', story, this.localBox(volume, 2, d - 2, 2, w - 2, y0, y0 + 2), 1, story === 0 ? 'single' : 'fraction', false);
        this.pushMember(volume, memberWall(story, FRONT), 'wall', story, this.localBox(volume, 0, 2, 2, w - 2, y0, y1), 2, 'single', true);
        this.pushMember(volume, memberWall(story, BACK), 'wall', story, this.localBox(volume, d - 2, d, 2, w - 2, y0, y1), 2, 'single', true);
        this.pushMember(volume, memberWall(story, LEFT), 'wall', story, this.localBox(volume, 2, d - 2, 0, 2, y0, y1), 2, 'single', true);
        this.pushMember(volume, memberWall(story, RIGHT), 'wall', story, this.localBox(volume, 2, d - 2, w - 2, w, y0, y1), 2, 'single', true);
        for (let corner = 0; corner < 4; corner++) {
          const u0 = corner & 2 ? d - 2 : 0,
            v0 = corner & 1 ? w - 2 : 0;
          this.pushMember(volume, memberPost(story, corner), 'post', story, this.localBox(volume, u0, u0 + 2, v0, v0 + 2, y0, y1), 1.25, 'single', true);
        }
      }
    }
    // Support graph: story 0 rests on the foundation; slab s (s >= 1) on story s-1 walls/posts;
    // story s walls/posts on slab s; the roof on the top story walls/posts.
    for (let story = 0; story < stories; story++) {
      const restsOn = story === 0 ? 0 : memberSlab(story);
      for (let side = 0; side < 4; side++) this.link(volume, memberWall(story, side), restsOn);
      for (let corner = 0; corner < 4; corner++) this.link(volume, memberPost(story, corner), restsOn);
      if (story === 0) this.link(volume, memberSlab(0), 0);
      const above = story + 1 < stories ? memberSlab(story + 1) : 1;
      for (let side = 0; side < 4; side++) this.link(volume, above, memberWall(story, side));
      for (let corner = 0; corner < 4; corner++) this.link(volume, above, memberPost(story, corner));
    }
    if (pier && volume.pileU && volume.pileV) {
      const pileBase = 2 + stories * STORY_MEMBER_COUNT;
      for (let row = 0; row < 4; row++) {
        for (let column = 0; column < volume.pileColumns; column++) {
          let u0 = -1,
            v0 = -1;
          for (let u = 0; u < d && u0 < 0; u++) if (volume.pileU[u] === column) u0 = u;
          for (let v = 0; v < w && v0 < 0; v++) if (volume.pileV[v] === row) v0 = v;
          const local = pileBase + column + row * volume.pileColumns;
          this.pushMember(volume, local, 'pile', -1, this.localBox(volume, u0, u0 + 2, v0, v0 + 2, yFoot, yBase - 2), 1, 'ground', true);
          this.link(volume, 0, local);
        }
      }
    }
  }

  /** Pristine material at a world voxel; sets lastBuilding / lastMember. Detached members read as air. */
  classify(ix: number, iy: number, iz: number): number {
    this.lastBuilding = -1;
    this.lastMember = -1;
    if (ix < 0 || iy < 0 || iz < 0 || ix >= GRID_DIM_X || iy >= GRID_DIM_Y || iz >= GRID_DIM_Z) return AIR;
    const cell = this.cells[((ix / INDEX_CELL) | 0) + ((iz / INDEX_CELL) | 0) * INDEX_CELLS_X];
    if (!cell) return AIR;
    for (let index = 0; index < cell.length; index++) {
      const volume = this.volumes[cell[index]];
      if (ix < volume.x0 || ix >= volume.x1 || iz < volume.z0 || iz >= volume.z1) continue;
      if (iy < volume.yFoot || iy >= volume.yTop) return AIR;
      this.lastBuilding = volume.footprint.id;
      const material = this.classifyBuilding(volume, ix, iy, iz);
      if (this.lastMember >= 0 && this.detached[this.lastMember]) return AIR;
      return material;
    }
    return AIR;
  }

  private classifyBuilding(volume: BuildingVolume, ix: number, iy: number, iz: number): number {
    let u: number, v: number;
    switch (volume.footprint.facing) {
      case 'neg_x':
        u = ix - volume.x0;
        v = iz - volume.z0;
        break;
      case 'pos_x':
        u = volume.x1 - 1 - ix;
        v = iz - volume.z0;
        break;
      case 'pos_z':
        u = volume.z1 - 1 - iz;
        v = ix - volume.x0;
        break;
      default:
        u = iz - volume.z0;
        v = ix - volume.x0;
        break;
    }
    const ly = iy - volume.yBase;
    switch (volume.footprint.kind) {
      case 'retaining_wall':
        this.lastMember = volume.memberBase;
        return u === 0 ? volume.footprint.facadeMaterial : volume.footprint.trimMaterial;
      case 'planter':
        this.lastMember = volume.memberBase;
        return iy === volume.yTop - 1 ? (((u + v) & 1) === 0 ? VoxelMat.FoliageOlive : VoxelMat.FoliageDeep) : volume.footprint.facadeMaterial;
      case 'transamerica_pyramid':
        return this.classifyPyramid(volume, ix, iz, ly);
      default:
        return this.classifyFramed(volume, u, v, ly);
    }
  }

  private classifyFramed(volume: BuildingVolume, u: number, v: number, ly: number): number {
    const { depth: d, width: w, storyVox: h, stories, footprint, memberBase } = volume;
    const pier = footprint.kind === 'pier_shed';
    const perimeter = u < 2 || u >= d - 2 || v < 2 || v >= w - 2;
    if (ly < 0) {
      if (pier) {
        if (ly >= -2) {
          this.lastMember = memberBase;
          return ly === -1 ? VoxelMat.WoodPlank : u % 3 === 0 || perimeter ? VoxelMat.WoodStud : AIR;
        }
        const column = volume.pileU![u],
          row = volume.pileV![v];
        if (column < 0 || row < 0) return AIR;
        this.lastMember = memberBase + 2 + stories * STORY_MEMBER_COUNT + column + row * volume.pileColumns;
        return VoxelMat.WoodStud;
      }
      if (!perimeter) return AIR;
      this.lastMember = memberBase;
      return VoxelMat.BrickRed;
    }
    const roofBase = stories * h;
    if (ly >= roofBase) return this.classifyRoof(volume, u, v, ly - roofBase);
    const story = (ly / h) | 0,
      ls = ly - story * h;
    const front = u < 2,
      back = u >= d - 2,
      left = v < 2,
      right = v >= w - 2;
    if ((front || back) && (left || right)) {
      this.lastMember = memberBase + memberPost(story, (back ? 2 : 0) + (right ? 1 : 0));
      return footprint.trimMaterial;
    }
    if (front || back || left || right) {
      const side = front ? FRONT : back ? BACK : left ? LEFT : RIGHT;
      this.lastMember = memberBase + memberWall(story, side);
      const outer = front ? u === 0 : back ? u === d - 1 : left ? v === 0 : v === w - 1;
      const center = w >> 1;
      if (front || back) {
        // Doors through both layers on the ground floor (street side and alley side).
        const doorHalf = pier ? 10 : 3;
        if (story === 0 && v >= center - doorHalf && v < center + doorHalf && ls >= 2 && ls < (pier ? 20 : 13)) {
          this.lastMember = -1;
          return AIR;
        }
        const commercial = footprint.kind === 'commercial_brick';
        let window = false;
        if (front) {
          if (commercial && story === 0) window = v >= 3 && v < w - 3 && ls >= 3 && ls < 16;
          else window = ((v >= 6 && v < 13) || (v >= w - 13 && v < w - 6)) && ls >= 5 && ls < 14;
        } else if (story > 0) window = v >= center - 3 && v < center + 3 && ls >= 5 && ls < 14;
        if (window) {
          if (!outer) {
            this.lastMember = -1;
            return AIR;
          }
          return hashUnit3(story, v >> 3, front ? 1 : 2, volume.windowSeed) < 0.42 ? VoxelMat.GlassWarmLit : VoxelMat.GlassDark;
        }
      }
      if (outer) return ls === h - 1 ? footprint.trimMaterial : footprint.facadeMaterial;
      const along = front || back ? v : u;
      if (ls < 1 || ls >= h - 1 || (along & 1) === 0) return VoxelMat.WoodStud;
      this.lastMember = -1;
      return AIR;
    }
    if (ls < 2) {
      if (ls === 1) {
        this.lastMember = memberBase + memberSlab(story);
        return VoxelMat.WoodPlank;
      }
      if (u % 3 === 0) {
        this.lastMember = memberBase + memberSlab(story);
        return VoxelMat.WoodStud;
      }
    }
    return AIR;
  }

  private classifyRoof(volume: BuildingVolume, u: number, v: number, lr: number): number {
    const { depth: d, width: w, footprint, memberBase } = volume;
    const perimeter = u === 0 || u === d - 1 || v === 0 || v === w - 1;
    if (lr < 2) {
      if (lr === 1 || perimeter || u % 3 === 0) {
        this.lastMember = memberBase + 1;
        return lr === 1 ? VoxelMat.WoodPlank : perimeter ? footprint.trimMaterial : VoxelMat.WoodStud;
      }
      return AIR;
    }
    if (footprint.kind !== 'victorian_gable') {
      if (!perimeter) return AIR;
      this.lastMember = memberBase + 1;
      return lr === volume.roofVox - 1 ? footprint.trimMaterial : footprint.facadeMaterial;
    }
    // Gable ridge runs front-to-back; the triangular gable faces the street.
    const half = w / 2;
    const fromEdge = Math.min(v + 0.5, w - v - 0.5);
    const surface = 2 + (fromEdge * (volume.roofVox - 2)) / half;
    if (lr > surface) return AIR;
    if (lr >= surface - 1.5) {
      this.lastMember = memberBase + 1;
      return footprint.roofMaterial;
    }
    if (u === 0 || u === d - 1) {
      this.lastMember = memberBase + 1;
      if (u === 0 && Math.abs(v + 0.5 - half) < 2.5 && lr >= 5 && lr < 10) return VoxelMat.GlassWarmLit;
      return footprint.facadeMaterial;
    }
    return AIR;
  }

  private classifyPyramid(volume: BuildingVolume, ix: number, iz: number, ly: number): number {
    const { memberBase, storyVox: h, stories, x0, x1, z0, z1 } = volume;
    const half = (x1 - x0) / 2;
    const dx = ix + 0.5 - (x0 + x1) / 2,
      dz = iz + 0.5 - (z0 + z1) / 2;
    if (ly < 0) {
      this.lastMember = memberBase;
      return VoxelMat.TransamericaStone;
    }
    if (ly >= stories * h) return AIR;
    const taper = (half - 5) / (stories * h);
    const hs = half - taper * ly;
    const ax = Math.abs(dx),
      az = Math.abs(dz);
    const extent = Math.max(ax, az);
    if (extent >= hs) return AIR;
    const tier = (ly / h) | 0,
      lt = ly - tier * h;
    // Local axes match the facing 'pos_x': u runs along -X, v along +Z.
    if (ax >= hs - 3 && az >= hs - 3) {
      const highU = dx < 0,
        highV = dz > 0;
      this.lastMember = memberBase + memberPost(tier, (highU ? 2 : 0) + (highV ? 1 : 0));
      return VoxelMat.TransamericaStone;
    }
    if (extent >= hs - 2) {
      const side = ax >= az ? (dx > 0 ? FRONT : BACK) : dz > 0 ? RIGHT : LEFT;
      this.lastMember = memberBase + memberWall(tier, side);
      const outerLayer = extent >= hs - 1;
      const across = ax >= az ? iz : ix;
      const window = outerLayer && lt % 5 >= 1 && lt % 5 <= 3 && across % 3 !== 0;
      return window ? VoxelMat.TransamericaGlass : VoxelMat.TransamericaStone;
    }
    if (lt < 2) {
      this.lastMember = memberBase + memberSlab(tier);
      return VoxelMat.TransamericaStone;
    }
    return AIR;
  }

  /** Global id of the member that owns a world voxel in the pristine city (detached members included), or -1. */
  memberAt(ix: number, iy: number, iz: number) {
    this.classify(ix, iy, iz);
    return this.lastMember;
  }
}

/** Sparse copy-on-write voxel overlay over the pristine generator. */
export class VoxelField {
  private readonly chunks = new Map<number, Uint8Array>();
  private readonly pool: Uint8Array[] = [];
  /** Running count of voxels changed since the last reset. */
  voxelsRemoved = 0;

  constructor(readonly generator: StructureSource) {}

  /** Called once a carve op has removed its voxels, for stores that keep finer detail. */
  afterCarve(_op: VoxelCarveOp) {}

  /** Reconcile support once after all the structural changes in a physics tick. */
  afterCollapse() {}

  get materializedChunkCount() {
    return this.chunks.size;
  }

  reset() {
    for (const chunk of this.chunks.values()) this.pool.push(chunk);
    this.chunks.clear();
    this.generator.detached.fill(0);
    this.voxelsRemoved = 0;
  }

  get(ix: number, iy: number, iz: number): number {
    if (ix < 0 || iy < 0 || iz < 0 || ix >= GRID_DIM_X || iy >= GRID_DIM_Y || iz >= GRID_DIM_Z) return AIR;
    const chunk = this.chunks.get(chunkKeyOf(ix, iy, iz));
    if (chunk) return chunk[(ix & 15) | ((iy & 15) << 4) | ((iz & 15) << 8)];
    return this.generator.classify(ix, iy, iz);
  }

  isSolidVoxel(ix: number, iy: number, iz: number) {
    const material = this.get(ix, iy, iz);
    return material !== AIR && material !== VoxelMat.WaterBay;
  }

  isSolidAt(x: number, y: number, z: number) {
    return this.isSolidVoxel(voxelIndexX(x), voxelIndexY(y), voxelIndexZ(z));
  }

  hasChunk(key: number) {
    return this.chunks.has(key);
  }

  private materialize(ix: number, iy: number, iz: number) {
    const key = chunkKeyOf(ix, iy, iz);
    let chunk = this.chunks.get(key);
    if (chunk) return chunk;
    chunk = this.pool.pop() ?? new Uint8Array(CHUNK_VOLUME);
    const bx = ix & ~15,
      by = iy & ~15,
      bz = iz & ~15;
    for (let z = 0; z < 16; z++)
      for (let y = 0; y < 16; y++)
        for (let x = 0; x < 16; x++) chunk[x | (y << 4) | (z << 8)] = this.generator.classify(bx + x, by + y, bz + z);
    this.chunks.set(key, chunk);
    return chunk;
  }

  /** Write a material. Returns the chunk key that changed, or -1 when nothing changed. */
  set(ix: number, iy: number, iz: number, material: number) {
    if (ix < 0 || iy < 0 || iz < 0 || ix >= GRID_DIM_X || iy >= GRID_DIM_Y || iz >= GRID_DIM_Z) return -1;
    if (this.get(ix, iy, iz) === material) return -1;
    const chunk = this.materialize(ix, iy, iz);
    chunk[(ix & 15) | ((iy & 15) << 4) | ((iz & 15) << 8)] = material;
    return chunkKeyOf(ix, iy, iz);
  }

  /**
   * Clear the voxels of a member that has just been flagged detached. Pristine chunks already
   * read as air through the detached flag, so only materialized chunks need writes.
   */
  clearDetachedMember(member: StructuralMemberDef, dirty: Set<number>) {
    const box = member.box;
    for (let cz = box[2] >> 4; cz <= (box[5] - 1) >> 4; cz++)
      for (let cy = box[1] >> 4; cy <= (box[4] - 1) >> 4; cy++)
        for (let cx = box[0] >> 4; cx <= (box[3] - 1) >> 4; cx++) {
          const key = (cx + CHUNKS_X * (cy + CHUNKS_Y * cz)) | 0;
          const chunk = this.chunks.get(key);
          if (!chunk) continue;
          let changed = false;
          const x0 = Math.max(box[0], cx << 4),
            x1 = Math.min(box[3], (cx << 4) + 16);
          const y0 = Math.max(box[1], cy << 4),
            y1 = Math.min(box[4], (cy << 4) + 16);
          const z0 = Math.max(box[2], cz << 4),
            z1 = Math.min(box[5], (cz << 4) + 16);
          for (let z = z0; z < z1; z++)
            for (let y = y0; y < y1; y++)
              for (let x = x0; x < x1; x++) {
                const index = (x & 15) | ((y & 15) << 4) | ((z & 15) << 8);
                if (chunk[index] === AIR) continue;
                // The generator reports the pristine owner even when the member is detached.
                this.generator.classify(x, y, z);
                if (this.generator.lastMember === member.id) {
                  chunk[index] = AIR;
                  changed = true;
                }
              }
          if (changed) dirty.add(key);
        }
  }

  /**
   * Amanatides-Woo traversal. Returns the first solid voxel hit within maxDistance meters,
   * with the entry face normal.
   */
  raycast(origin: Vec3, direction: Vec3, maxDistance: number): VoxelRayHit | null {
    const sx = (origin[0] - SF_WORLD_BOUNDS.minX) / VOXEL_SIZE_M;
    const sy = (origin[1] - SF_WORLD_BOUNDS.minY) / VOXEL_SIZE_M;
    const sz = (origin[2] - SF_WORLD_BOUNDS.minZ) / VOXEL_SIZE_M;
    let ix = Math.floor(sx),
      iy = Math.floor(sy),
      iz = Math.floor(sz);
    const stepX = direction[0] > 0 ? 1 : -1,
      stepY = direction[1] > 0 ? 1 : -1,
      stepZ = direction[2] > 0 ? 1 : -1;
    const inv = (value: number) => (Math.abs(value) < 1e-12 ? Infinity : Math.abs(1 / value));
    const deltaX = inv(direction[0]),
      deltaY = inv(direction[1]),
      deltaZ = inv(direction[2]);
    let maxX = (direction[0] > 0 ? ix + 1 - sx : sx - ix) * deltaX;
    let maxY = (direction[1] > 0 ? iy + 1 - sy : sy - iy) * deltaY;
    let maxZ = (direction[2] > 0 ? iz + 1 - sz : sz - iz) * deltaZ;
    const limit = maxDistance / VOXEL_SIZE_M;
    let travelled = 0;
    let normal: Vec3 = [-direction[0], -direction[1], -direction[2]];
    for (let guard = 0; guard < 4096; guard++) {
      if (iy >= GRID_DIM_Y && stepY > 0) return null;
      if (this.isSolidVoxel(ix, iy, iz)) {
        return {
          distance: travelled * VOXEL_SIZE_M,
          point: [
            origin[0] + direction[0] * travelled * VOXEL_SIZE_M,
            origin[1] + direction[1] * travelled * VOXEL_SIZE_M,
            origin[2] + direction[2] * travelled * VOXEL_SIZE_M,
          ],
          normal,
          ix,
          iy,
          iz,
          material: this.get(ix, iy, iz),
        };
      }
      if (maxX < maxY && maxX < maxZ) {
        travelled = maxX;
        maxX += deltaX;
        ix += stepX;
        normal = [-stepX, 0, 0];
      } else if (maxY < maxZ) {
        travelled = maxY;
        maxY += deltaY;
        iy += stepY;
        normal = [0, -stepY, 0];
      } else {
        travelled = maxZ;
        maxZ += deltaZ;
        iz += stepZ;
        normal = [0, 0, -stepZ];
      }
      if (travelled > limit) return null;
      if (ix < -1 || iz < -1 || ix > GRID_DIM_X || iz > GRID_DIM_Z || iy < -1) return null;
    }
    return null;
  }

  /** Visit materialized chunks (used for state hashing). Keys are visited in ascending order. */
  forEachChunkSorted(visit: (key: number, chunk: Uint8Array) => void) {
    const keys = [...this.chunks.keys()].sort((a, b) => a - b);
    for (const key of keys) visit(key, this.chunks.get(key)!);
  }
}

export interface VoxelRayHit {
  distance: number;
  point: Vec3;
  normal: Vec3;
  ix: number;
  iy: number;
  iz: number;
  material: number;
}

/** 2.5D crater depth map at voxel resolution. Ground = streetElevationAt - depth. */
export class CraterField {
  readonly depth = new Float32Array(GRID_DIM_X * GRID_DIM_Z);
  /** Order-sensitive checksum of every crater write, for state hashing without scanning the map. */
  checksum = 0;
  craterCount = 0;
  maxDepth = 0;

  reset() {
    this.depth.fill(0);
    this.checksum = 0;
    this.craterCount = 0;
    this.maxDepth = 0;
  }

  depthAt(x: number, z: number) {
    const ix = voxelIndexX(x),
      iz = voxelIndexZ(z);
    if (ix < 0 || iz < 0 || ix >= GRID_DIM_X || iz >= GRID_DIM_Z) return 0;
    return this.depth[ix + iz * GRID_DIM_X];
  }

  groundHeightAt(x: number, z: number) {
    return streetElevationAt(x, z) - this.depthAt(x, z);
  }

  protected excavationDepth(street: number, cut: number) {
    return Math.min(3.2, cut);
  }

  /**
   * Lower the ground inside a blast sphere. `penetration` (0..1) scales how much of the sphere's
   * lower cap the asphalt gives up. Returns the number of columns changed.
   */
  carveSphere(center: Vec3, radius: number, penetration: number, seed: number, onColumn?: (x: number, z: number, depth: number) => void) {
    if (penetration <= 0) return 0;
    let changed = 0;
    const i0 = Math.max(0, voxelIndexX(center[0] - radius)),
      i1 = Math.min(GRID_DIM_X - 1, voxelIndexX(center[0] + radius));
    const k0 = Math.max(0, voxelIndexZ(center[2] - radius)),
      k1 = Math.min(GRID_DIM_Z - 1, voxelIndexZ(center[2] + radius));
    for (let k = k0; k <= k1; k++) {
      const z = voxelCenterZ(k);
      if (z < BAY_SEAWALL_Z) continue;
      for (let i = i0; i <= i1; i++) {
        const x = voxelCenterX(i);
        const dx = x - center[0],
          dz = z - center[2];
        const jag = 0.84 + 0.3 * hashUnit3(i, 7, k, seed);
        const r = radius * jag;
        const flat = dx * dx + dz * dz;
        if (flat >= r * r) continue;
        const street = streetElevationAt(x, z);
        const bottom = center[1] - Math.sqrt(r * r - flat);
        const cut = (street - bottom) * penetration;
        if (cut <= 0) continue;
        const target = this.excavationDepth(street, cut);
        const index = i + k * GRID_DIM_X;
        if (target > this.depth[index] + 1e-4) {
          this.depth[index] = target;
          this.checksum = (this.checksum * 1.000003 + index * 0.001 + target) % 1e9;
          if (target > this.maxDepth) this.maxDepth = target;
          changed++;
          onColumn?.(x, z, target);
        }
      }
    }
    if (changed > 0) this.craterCount++;
    return changed;
  }
}
