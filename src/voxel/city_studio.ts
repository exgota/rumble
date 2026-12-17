import { yieldFilledCells, type ArchitecturalDetail, type ArchitecturalKind, type QuarterTurns } from './architectural_detail';
import { CityBuilder, air, black, brick, cream, glass, iron, oak, slate, smoked, steel, stone, tile, walnut } from './city_construction';
import { masonry } from './city_blocks';
import { table } from './city_furniture';
import { basement, point, snap, type Parcel } from './city_survey';
import {
  CONFERENCE_POD,
  COURT_STAIR,
  COURT_BALUSTRADE,
  CURTAIN_WALL,
  GARDEN_BRIDGE,
  LIBRARY_BOOKCASE,
  LIBRARY_GALLERY,
  LIBRARY_READING,
  LIBRARY_VAULT,
  SERVER_BLOCK,
  SERVICE_TUNNEL,
  SKYBRIDGE_GLASS_M,
  STUDIO_LOUNGE,
  SWITCHBACK_STAIR,
  conferencePodTemplate,
  courtBalustradeTemplate,
  courtStairCoreTop,
  courtStairTemplate,
  curtainColumnOffsets,
  curtainOpeningCovers,
  curtainVisionBay,
  curtainWallTemplate,
  gardenBridgeTemplate,
  glassSkybridgeTemplate,
  libraryBookcaseTemplate,
  libraryGalleryTemplate,
  libraryReadingRoomTemplate,
  libraryVaultCurve,
  libraryVaultTemplate,
  screenCladdingTemplate,
  serverRackBlockTemplate,
  serviceTunnelTemplate,
  skybridgeCoarseTop,
  skybridgeExtent,
  studioLoungeTemplate,
  studioTerracePlantingTemplate,
  studioRooflightTemplate,
  switchbackStairTemplate,
  type SwitchbackStairStyle,
  type BookcaseWall,
  type CurtainOpening,
  type SkybridgeSpecification,
} from './fine_soma_studio';
import type { VoxelVolume } from './sculpt';

/** Draw distance of fine interiors: rooms are drawn only when the camera is near. */
const INTERIOR_CULL_M = 40;
const LIBRARY_CULL_M = 40;
const BASEMENT_CULL_M = 32;

interface Placement {
  turns?: QuarterTurns;
  cullDistanceM?: number;
  shared?: boolean;
}

/** Place a fine template with its minimum corner at survey (x, y, z). */
function place(b: CityBuilder, kind: ArchitecturalKind, x: number, y: number, z: number, volume: VoxelVolume, options: Placement = {}) {
  const detail: ArchitecturalDetail = { kind, origin: point(x, y, z), volume };
  if (options.turns) detail.quarterTurns = options.turns;
  if (options.cullDistanceM !== undefined) detail.cullDistanceM = options.cullDistanceM;
  if (options.shared) detail.shared = true;
  b.world.architecturalDetails.push(detail);
  return detail;
}

// ------------------------------------------------------------------------------------- stairs

/**
 * The footprint of `CityBuilder.stairs` with only its 20 cm tread and landing cores, wrapped in the
 * fine switchback template (treads, stringers, soffits and rails). Repeats up `storeys` floors.
 */
function switchbackStairs(b: CityBuilder, x: number, y: number, z: number, style: SwitchbackStairStyle, cullDistanceM: number) {
  const S = SWITCHBACK_STAIR;
  for (let storey = 0; storey < style.storeys; storey++) {
    const floor = y + 4 * storey;
    const start = style.reverse ? z + S.lengthM : z,
      sign = style.reverse ? -1 : 1;
    const tread = (a: number, c: number, lo: number, hi: number, top: number) => {
      const first = start + sign * lo,
        last = start + sign * hi;
      b.box(a, top - 0.4, Math.min(first, last), c, top, Math.max(first, last), oak);
    };
    b.box(x, floor + 3.4, z, x + S.widthM, floor + 4.01, z + S.lengthM, air);
    for (let i = 0; i < S.steps; i++) {
      tread(x, x + S.flightM, i * S.goingM, (i + 1) * S.goingM, floor + S.riseM * (i + 1));
      tread(x + S.flightM + S.wellM, x + S.widthM, i * S.goingM, (i + 1) * S.goingM, floor + 4 - S.riseM * i);
    }
    tread(x, x + S.widthM, S.steps * S.goingM, S.lengthM, floor + S.landingM);
  }
  place(b, 'interior', x - S.marginM, y, z - S.marginM, switchbackStairTemplate(style), { cullDistanceM });
}

// ------------------------------------------------------------------------------------- B1 hall and tunnel

/** The tunnel ceiling and court floor are ordinary supported slabs above a continuous cut. */
export function lowerHall(b: CityBuilder) {
  for (const [x, z, east, south] of [
    [93, 92, 99, 128],
    [86, 128, 106, 150],
  ]) {
    // One metre of backing below the street shell, outside the cut only. Keep the
    // connecting passage open where the two excavations meet.
    for (let i = x * 5 - 5; i < east * 5 + 5; i++)
      for (let k = z * 5 - 5; k < south * 5 + 5; k++)
        if (!basement((i + 0.5) / 5, (k + 0.5) / 5)) b.box(i / 5, 0.6, k / 5, (i + 1) / 5, 4.6, (k + 1) / 5, stone);
    b.box(x, 0.8, z, east, 1.2, south, slate);
    b.box(x, 4.8, z, east, 5.2, south, stone);
    for (const side of [x, east - 0.2]) b.box(side, 1.2, z, side + 0.2, 4.8, south, cream);
  }
  // Nothing from the buildings above hangs into the cut (the studio's perimeter beam crosses it).
  b.box(93.2, 1.2, 92.2, 98.8, 4.8, 128, air);
  b.box(86.2, 1.2, 128.2, 105.8, 4.8, 149.8, air);
  b.box(86, 1.2, 128, 93, 4.8, 128.2, slate);
  b.box(99, 1.2, 128, 106, 4.8, 128.2, slate);
  b.box(86, 1.2, 149.8, 106, 4.8, 150, slate);
  b.box(93, 1.2, 92, 99, 4.8, 92.2, slate);
  // Two server blocks share one template; each rack row keeps a 20 cm black core for collision.
  const servers = serverRackBlockTemplate();
  const K = SERVER_BLOCK;
  for (const z of [128, 128 + K.sizeM[2]]) {
    place(b, 'interior', 90.4, K.baseY, z, servers, { cullDistanceM: BASEMENT_CULL_M, shared: true });
    for (const row of K.rowsXM)
      b.box(90.4 + row + K.coreInsetM, K.baseY, z + K.rackZM[0] + K.coreInsetM, 90.4 + row + 1.2 - K.coreInsetM, K.baseY + K.coreHeightM, z + K.rackZM[1] - K.coreInsetM, black);
  }
  place(b, 'interior', 93, SERVICE_TUNNEL.baseY, 92.2, serviceTunnelTemplate(), { cullDistanceM: BASEMENT_CULL_M });
  const steelStair = { finish: 'steel', storeys: 1, upperGuards: true } as const;
  switchbackStairs(b, 86.8, 1.2, 130, { ...steelStair, reverse: false }, BASEMENT_CULL_M);
  switchbackStairs(b, 102, 1.2, 142, { ...steelStair, reverse: true }, BASEMENT_CULL_M);
  switchbackStairs(b, 94, 1.2, 94, { ...steelStair, reverse: false }, BASEMENT_CULL_M);
  refitLinks(b);
}

// ------------------------------------------------------------------------------------- skybridges

/** The Garden Bridge detail of each city under construction, for `landGardenBridge`. */
const gardenBridges = new WeakMap<CityBuilder, ArchitecturalDetail>();

/**
 * The Garden Bridge's north end runs into the Bell Hall's south front, which is built after the
 * studio. Call once the hall stands: the bridge gives up the cells the hall's fine front fills.
 */
export function landGardenBridge(b: CityBuilder) {
  const bridge = gardenBridges.get(b);
  if (bridge) yieldFilledCells(bridge, b.world.architecturalDetails);
}

/**
 * Replace the 20 cm studio links built by `crossings` with thin cores inside fine assemblies. Runs
 * after `crossings`, which builds every link in the city.
 */
function refitLinks(b: CityBuilder) {
  // Garden Bridge: flat deck and two planter cores under the planted template.
  const G = GARDEN_BRIDGE;
  b.box(93.4, G.baseY, 102, 98.6, 15.4, 122, air);
  b.box(94, G.deckTopM - G.deckDepthM, 102, 98, G.deckTopM, 122, oak);
  for (const side of [94, 98 - G.planterM]) b.box(side, G.deckTopM, 102, side + G.planterM, G.deckTopM + G.planterHeightM, 122, oak);
  gardenBridges.set(b, place(b, 'district', 94 - G.marginM, G.baseY, 102, gardenBridgeTemplate(20, 4), { turns: 3 }));
  // Glazed links from the library and to the fish hall: a 20 cm deck stepped under the smooth fine floor.
  const glazed: Array<[SkybridgeSpecification, number, number]> = [
    [{ lengthM: 20, widthM: 4, startTopM: 15.2, endTopM: 13.2 }, 58, 146],
    [{ lengthM: 14, widthM: 3.2, startTopM: 13.2, endTopM: 12.2 }, 114, 150.4],
  ];
  for (const [spec, x, z] of glazed) {
    const { baseY, heightM } = skybridgeExtent(spec);
    const south = z + spec.widthM;
    // The old link's posts and roof beams reach 0.2 m above the template.
    b.box(x, baseY, z - 0.4, x + spec.lengthM, baseY + heightM + 0.4, south + 0.4, air);
    for (let t = 0; t < spec.lengthM - 0.01; t += 0.2) {
      const top = skybridgeCoarseTop(spec, t);
      b.box(x + t, top - 0.4, z, x + t + 0.2, top, south, steel);
      for (const side of [z, south - 0.2]) b.box(x + t, top, side, x + t + 0.2, top + SKYBRIDGE_GLASS_M, side + 0.2, smoked);
    }
    place(b, 'district', x, baseY, z - 0.2, glassSkybridgeTemplate(spec));
  }
}

// ------------------------------------------------------------------------------------- studio

type Side = 'north' | 'south' | 'west' | 'east';

/** Lot-relative frame of one studio face: `u` along the face from its start, `d` inward from the lot line. */
function sideBox(b: CityBuilder, lot: Parcel, side: Side, u0: number, u1: number, d0: number, d1: number, y0: number, y1: number, m: number) {
  const { x, z, east, south } = lot;
  switch (side) {
    case 'north':
      return b.box(x + u0, y0, z + d0, x + u1, y1, z + d1, m);
    case 'south':
      return b.box(east - u1, y0, south - d1, east - u0, y1, south - d0, m);
    case 'west':
      return b.box(x + d0, y0, south - u1, x + d1, y1, south - u0, m);
    case 'east':
      return b.box(east - d1, y0, z + u0, east - d0, y1, z + u1, m);
  }
}

const STUDIO_STOREYS = 3;
const NORTH_SOUTH_OPENINGS: CurtainOpening[] = [
  { storey: 0, firstBay: 8, bays: 2 },
  { storey: 2, firstBay: 8, bays: 2 },
];
const EAST_WEST_OPENINGS: CurtainOpening[] = [
  { storey: 0, firstBay: 4, bays: 9 },
  { storey: 2, firstBay: 3, bays: 2 },
  { storey: 2, firstBay: 14, bays: 2 },
];
/** Openings that are real doorways on each face; the others stay glazed behind a door frame. */
const STUDIO_DOORS: Record<Side, CurtainOpening[]> = {
  north: NORTH_SOUTH_OPENINGS,
  south: [NORTH_SOUTH_OPENINGS[0]],
  west: [EAST_WEST_OPENINGS[0], EAST_WEST_OPENINGS[1]],
  east: [EAST_WEST_OPENINGS[0], EAST_WEST_OPENINGS[2]],
};

/** Curtain walls: fine templates over 20 cm glass cores, column cores and parapet cores. */
function curtainWalls(b: CityBuilder, lot: Parcel) {
  const W = CURTAIN_WALL;
  const northSouth = curtainWallTemplate(lot.east - lot.x, W.outsideM, STUDIO_STOREYS, NORTH_SOUTH_OPENINGS);
  const eastWest = curtainWallTemplate(lot.south - lot.z, 0, STUDIO_STOREYS, EAST_WEST_OPENINGS);
  place(b, 'facade', lot.x - W.outsideM, W.baseY, lot.z - W.outsideM, northSouth, { shared: true });
  place(b, 'facade', lot.x - W.outsideM, W.baseY, lot.south + W.outsideM - W.depthM, northSouth, { turns: 2, shared: true });
  place(b, 'facade', lot.x - W.outsideM, W.baseY, lot.z, eastWest, { turns: 1, shared: true });
  place(b, 'facade', lot.east + W.outsideM - W.depthM, W.baseY, lot.z, eastWest, { turns: 3, shared: true });
  const roof = lot.base + STUDIO_STOREYS * W.storeyM;
  for (const side of ['north', 'south', 'west', 'east'] as const) {
    const alongX = side === 'north' || side === 'south';
    const length = alongX ? lot.east - lot.x : lot.south - lot.z;
    const openings = alongX ? NORTH_SOUTH_OPENINGS : EAST_WEST_OPENINGS;
    // North and south cores stop short of the corners, where the west and east cores run through.
    const first = alongX ? W.coreM * 2 : 0,
      last = alongX ? length - W.coreM * 2 : length;
    for (let storey = 0; storey < STUDIO_STOREYS; storey++) {
      const y = lot.base + storey * W.storeyM;
      for (let bay = 0; bay * W.bayM < length - 0.01; bay++) {
        const u0 = Math.max(first, bay * W.bayM),
          u1 = Math.min(last, (bay + 1) * W.bayM);
        if (curtainOpeningCovers(STUDIO_DOORS[side], storey, bay)) continue;
        sideBox(b, lot, side, u0, u1, W.coreM, W.coreM + 0.2, y, y + W.coreHeightM, bay % 3 === 0 ? glass : smoked);
        if (curtainVisionBay(bay) && !curtainOpeningCovers(openings, storey, bay))
          sideBox(b, lot, side, bay * W.bayM + 0.2, (bay + 1) * W.bayM - 0.2, W.coreM, W.coreM + 0.2, y + W.sillM, y + W.headM, air);
      }
      for (const offset of curtainColumnOffsets(length, openings, storey))
        sideBox(b, lot, side, offset, offset + 0.2, W.columnDepthM, W.columnDepthM + 0.2, y, y + W.storeyM - 0.2, stone);
    }
    sideBox(b, lot, side, first, last, W.coreM, W.coreM + 0.2, roof, roof + W.parapetM, stone);
  }
}

/** Box in a room template's frame, turned half round about the template centre when `turned`. */
function roomBox(b: CityBuilder, ox: number, oz: number, sizeX: number, sizeZ: number, turned: boolean, box: readonly number[], y0: number, y1: number, m: number) {
  const [x0, z0, x1, z1] = box;
  if (turned) b.box(ox + sizeX - x1, y0, oz + sizeZ - z1, ox + sizeX - x0, y1, oz + sizeZ - z0, m);
  else b.box(ox + x0, y0, oz + z0, ox + x1, y1, oz + z1, m);
}

/** Conference pods in the north-west and south-east corners, and lounges in the other two. */
function studioRooms(b: CityBuilder, lot: Parcel) {
  const P = CONFERENCE_POD;
  const pod = conferencePodTemplate(STUDIO_STOREYS);
  const L = STUDIO_LOUNGE;
  const lounge = studioLoungeTemplate(STUDIO_STOREYS);
  const baseY = CURTAIN_WALL.baseY;
  for (const [ox, oz, turned] of [
    [79, 124.2, false],
    [105.4, 147.4, true],
  ] as const) {
    place(b, 'interior', ox, baseY, oz, pod, { turns: turned ? 2 : 0, cullDistanceM: INTERIOR_CULL_M, shared: true });
    for (let storey = 0; storey < STUDIO_STOREYS; storey++) {
      const y = lot.base + storey * CURTAIN_WALL.storeyM;
      const box = (rect: readonly number[], top: number, m: number) => roomBox(b, ox, oz, P.sizeM[0], P.sizeM[2], turned, rect, y, y + top, m);
      for (const wall of P.glassWalls) box(wall, P.coreHeightM, smoked);
      box(P.featureWall, P.coreHeightM, oak);
      box([P.door[0], P.glassWalls[1][1], P.door[1], P.glassWalls[1][3]], P.doorHeightM, air);
      box(P.pedestal, P.pedestalHeightM, walnut);
    }
  }
  for (const [ox, oz, turned] of [
    [104.4, 123, false],
    [79, 147, true],
  ] as const) {
    place(b, 'interior', ox, baseY, oz, lounge, { turns: turned ? 2 : 0, cullDistanceM: INTERIOR_CULL_M, shared: true });
    for (let storey = 0; storey < STUDIO_STOREYS; storey++) {
      const y = lot.base + storey * CURTAIN_WALL.storeyM;
      for (const [x0, z0, x1, z1, height] of L.cores) roomBox(b, ox, oz, L.sizeM[0], L.sizeM[2], turned, [x0, z0, x1, z1], y, y + height, walnut);
    }
  }
}

/** Light court: the plaster spiral stair over thin step cores, its landings and the slab-edge balustrades. */
function lightCourt(b: CityBuilder) {
  for (let x = 91.2; x < 100.8 - 0.01; x += 0.2)
    for (let z = 134.2; z < 143.8 - 0.01; z += 0.2) {
      const top = courtStairCoreTop(snap(x), snap(z));
      if (top !== null) b.box(x, top - 0.4, z, x + 0.2, top, z + 0.2, stone);
    }
  // Landings at the first floor (east) and the second floor (west).
  b.box(98.6, 8.8, 138, 104, 9.2, 140, stone);
  b.box(88, 12.8, 138, 93.4, 13.2, 140, stone);
  place(b, 'interior', 91.2, 4.6, 134.2, courtStairTemplate(), { cullDistanceM: INTERIOR_CULL_M });
  // Balustrades: north and south share one template; west is open at the second-floor landing and
  // east at the first-floor landing.
  const length = 16.4,
    y = COURT_BALUSTRADE.baseY;
  const plain = courtBalustradeTemplate(length, []);
  const options = { cullDistanceM: INTERIOR_CULL_M };
  place(b, 'interior', 87.8, y, 130.8, plain, { ...options, shared: true });
  place(b, 'interior', 87.8, y, 146.8, plain, { ...options, turns: 2, shared: true });
  place(b, 'interior', 87.8, y, 130.8, courtBalustradeTemplate(length, [{ storey: 1, fromM: 7.2, toM: 9.2 }]), { ...options, turns: 1 });
  place(b, 'interior', 103.8, y, 130.8, courtBalustradeTemplate(length, [{ storey: 0, fromM: 7.2, toM: 9.2 }]), { ...options, turns: 3 });
}

/**
 * Fine skins for the sightline screens the street pass builds inside the studio after this file
 * runs: the archive cabinet through the light-court well and the four slatted partitions. The screens
 * themselves stay 20 cm boxes, as the sightline proof needs them.
 */
function sightlineScreens(b: CityBuilder) {
  const S = COURT_STAIR;
  const archiveX = 94.8,
    archiveZ = 137;
  const archive = screenCladdingTemplate({
    style: 'archive',
    sizeM: [2.4, 3.6, 7.2],
    boxes: [[0.2, 0.2, 2.2, 7]],
    topM: 2.6,
    // The stair's solid lower flights and the well planter already wrap these cells.
    skip: (x, y, z) => {
      const radius = Math.hypot(archiveX + x - S.centreX, archiveZ + z - S.centreZ);
      return (radius > S.innerM - 0.15 && radius < S.outerM + 0.15 && archiveZ + z < S.centreZ + 0.3) || (radius < 2.2 && y < 0.7);
    },
  });
  place(b, 'interior', archiveX, 5.2, archiveZ, archive, { cullDistanceM: INTERIOR_CULL_M });
  const partitions = screenCladdingTemplate({
    style: 'slats',
    sizeM: [1.2, 3.6, 16],
    boxes: [
      [0.2, 0.2, 1, 3.4],
      [0.2, 12.6, 1, 15.8],
    ],
    topM: 2.6,
  });
  for (const x of [79.4, 111.4]) place(b, 'interior', x, 5.2, 131, partitions, { cullDistanceM: INTERIOR_CULL_M, shared: true });
}

export function studio(b: CityBuilder, lot: Parcel) {
  for (let floor = 0; floor <= STUDIO_STOREYS; floor++) {
    const y = lot.base + 4 * floor;
    b.floor(lot, floor, stone);
    if (floor > 0) b.box(88, y - 0.6, 131, 104, y, 147, air);
  }
  curtainWalls(b, lot);
  studioRooms(b, lot);
  lightCourt(b);
  sightlineScreens(b);
  // Switchback stairs between every floor up to the roof, along the east side of the court.
  switchbackStairs(b, 109.6, lot.base, 136, { finish: 'timber', reverse: false, storeys: STUDIO_STOREYS, upperGuards: true }, INTERIOR_CULL_M);
  // Glazed ridge rooflight round the open middle of the light court, and a planted terrace (fine).
  place(b, 'interior', 87.8, 17.2, 130.8, studioRooflightTemplate(), { cullDistanceM: 360 });
  // Terrace planters: stone boxes in 20 cm voxels, every planted bed in one fine volume.
  const beds: [number, number, number, number][] = [];
  for (const edge of [124, 153]) for (const a of [80, 91, 102]) beds.push([a, edge, 9, 1.4]);
  for (const side of [80, 110]) for (const c of [127, 138]) beds.push([side, c, 1.6, 8]);
  for (const [a, c, width, depth] of beds) b.box(a, 17.2, c, a + width, 17.8, c + depth, stone);
  const relative = beds.map(([a, c, width, depth]) => [a - 80, c - 124, width, depth] as const);
  place(b, 'interior', 80, 17.8, 124, studioTerracePlantingTemplate(31.6, 30.4, relative, 7), { cullDistanceM: 360 });
  for (const a of [83, 88, 98, 104]) table(b, a, 17.2, 128, 2);
}

// ------------------------------------------------------------------------------------- research library

/** Masonry openings of the library walls, as seen from inside, along each bookcase. */
const LIBRARY_WALLS: Record<'west' | 'east' | 'north' | 'south', BookcaseWall> = {
  west: { lengthM: 25.2, windowCentresM: [1.2, 4.4, 7.8, 11, 14.2, 17.4, 20.8, 24], windowHalfM: 1, doorCentreM: 14.2 },
  east: { lengthM: 25.2, windowCentresM: [1.2, 4.4, 7.8, 11, 14.2, 17.4, 20.8, 24], windowHalfM: 1, doorCentreM: 11 },
  north: { lengthM: 16, windowCentresM: [0.6, 3.4, 6.6, 9.4, 12.6, 15.4], windowHalfM: 0.8, doorCentreM: 6.6 },
  south: { lengthM: 16, windowCentresM: [0.6, 3.4, 6.6, 9.4, 12.6, 15.4], windowHalfM: 0.8, doorCentreM: 9.4 },
};

/** Stair openings through the gallery edge, survey metres (x0, z0, x1, z1). */
const LIBRARY_STAIRS = [
  [41, 143.8, 44.4, 150.8],
  [53.6, 145.8, 57, 151.6],
] as const;

export function library(b: CityBuilder, lot: Parcel) {
  masonry(b, lot, brick, walnut);
  b.floor(lot, 0, oak);
  b.floor(lot, 1, walnut);
  const G = LIBRARY_GALLERY;
  const gx = 43,
    gz = 131.6;
  const [wx0, wz0, wx1, wz1] = [gx + G.opening[0], gz + G.opening[1], gx + G.opening[2], gz + G.opening[3]];
  b.box(wx0, G.floorTopM - 0.6, wz0, wx1, G.floorTopM, wz1, air);
  // 20 cm walnut kerb round the well under the fine balustrade, open where the stairs cross.
  const inStair = (x: number, z: number) => LIBRARY_STAIRS.some(([x0, z0, x1, z1]) => x >= x0 && x < x1 && z >= z0 && z < z1);
  for (let x = wx0 - 0.2; x < wx1 + 0.2 - 0.01; x += 0.2)
    for (let z = wz0 - 0.2; z < wz1 + 0.2 - 0.01; z += 0.2) {
      const ring = x < wx0 || x >= wx1 - 0.01 || z < wz0 || z >= wz1 - 0.01;
      if (ring && !inStair(x + 0.1, z + 0.1)) b.box(x, G.floorTopM, z, x + 0.2, G.floorTopM + G.kerbM, z + 0.2, walnut);
    }
  // Extend the gallery over the well to receive the full width of the west flight.
  b.box(43, 10.8, 143.8, 44.6, 11.2, 145, walnut);
  switchbackStairs(b, 41, 7.2, 145, { finish: 'timber', reverse: false, storeys: 1, upperGuards: false }, LIBRARY_CULL_M);
  switchbackStairs(b, 53.6, 11.2, 145.8, { finish: 'timber', reverse: true, storeys: 1, upperGuards: false }, LIBRARY_CULL_M);
  // Upper landing from the east stair along the bookcase crown to the glazed link door.
  b.box(53.6, 14.8, 151.6, 58, 15.2, 153, oak);
  b.box(57, 14.8, 145.6, 58, 15.2, 153, oak);
  // Barrel roof shell on the smooth vault curve, with the glazed strips and an open ridge, and brick
  // gables glazed in the lunette.
  const V = LIBRARY_VAULT;
  // Carry the vault above the link landing with standing room under its ribs.
  const clerestory = 2.2;
  for (const x of [lot.x, lot.east - 0.4]) b.box(x, 15.2, lot.z, x + 0.4, 15.2 + clerestory, lot.south, brick);
  b.box(57.4, 15.2, 146, 58.4, 17.2, 150, air);
  const centre = lot.x + V.centreM + 0.4;
  for (let i = 0; i < 90; i++) {
    const x = lot.x + i * 0.2,
      dx = x + 0.1 - centre;
    const y = snap(libraryVaultCurve(dx) + clerestory);
    b.box(x, y - V.shellM, lot.z, x + 0.2, y, lot.south, V.glazing(dx / V.halfSpanM) ? smoked : tile);
    if (Math.abs(dx / V.halfSpanM) < 0.045) b.box(x, y - V.shellM, lot.z + 1, x + 0.2, y, lot.south - 1, air);
    for (let level = 15.2; level < y - 0.01; level += 0.2) {
      const lunette = Math.hypot(dx / V.lunette.halfWidthM, (level + 0.1 - clerestory - V.lunette.sillM) / V.lunette.heightM) < 1;
      for (const side of [lot.z, lot.south - 0.4]) b.box(x, level, side, x + 0.2, level + 0.2, side + 0.4, lunette ? glass : brick);
    }
  }
  // Fine interiors: four bookcase walls, the gallery, the reading room and two vault modules.
  const options = { cullDistanceM: LIBRARY_CULL_M };
  const B = LIBRARY_BOOKCASE;
  const inside = { x: lot.x + 0.4, z: lot.z + 0.4, east: lot.east - 0.4, south: lot.south - 0.4 };
  place(b, 'interior', inside.x, B.baseY, inside.z, libraryBookcaseTemplate(LIBRARY_WALLS.west), options);
  place(b, 'interior', inside.east - B.depthM, B.baseY, inside.z, libraryBookcaseTemplate(LIBRARY_WALLS.east), { ...options, turns: 2 });
  place(b, 'interior', inside.x + B.depthM, B.baseY, inside.z, libraryBookcaseTemplate(LIBRARY_WALLS.north), { ...options, turns: 3 });
  place(b, 'interior', inside.x + B.depthM, B.baseY, inside.south - B.depthM, libraryBookcaseTemplate(LIBRARY_WALLS.south), { ...options, turns: 1 });
  const gaps = LIBRARY_STAIRS.map(([x0, z0, x1, z1]) => [x0 - gx, z0 - gz, x1 - gx, z1 - gz] as const);
  place(b, 'interior', gx, G.baseY, gz, libraryGalleryTemplate(gaps), options);
  place(b, 'interior', 43.6, LIBRARY_READING.baseY, 132.8, libraryReadingRoomTemplate(), options);
  const vault = libraryVaultTemplate();
  place(b, 'interior', inside.x, V.baseY + clerestory, inside.z, vault, { ...options, shared: true });
  place(b, 'interior', inside.x, V.baseY + clerestory, inside.south - V.sizeM[2], vault, { ...options, turns: 2, shared: true });
}
