import { VoxelMat } from '../../shared/v4_protocol';
import { Sculptor, VoxelVolume } from '../../voxel/sculpt';
import type { RumbleV4Renderer } from '../../render/v4/renderer';
import { DEPTH, point, shoreline, street, WIDTH } from '../../voxel/city_survey';

/**
 * Outside the play boundary each horizon block is one 20 cm massing volume (granite podium and the
 * buildings on it) with a 1/15 m street wall in front of it, the side that faces the city. All blocks
 * share their templates, including identical stretches of cross street.
 */
export function extendCityView(renderer: RumbleV4Renderer) {
  // Uniform water only needs one sample per 40 cm. Join each north/south
  // pair at the original top datum, two centimetres below the analytic water surface.
  // One unbroken sheet under the whole bay south and east of the arena: separate tiles left a
  // visible lattice seam on the water at survey x = 192.  0.6 m cells keep the full 1023-cell
  // sheet inside the pack limit; it reaches survey x 593.8 / z 623.4 so its far edge lies in haze.
  const bay = new VoxelVolume(1023, 1, 1023, 0.6);
  bay.data.fill(VoxelMat.WaterBay);
  renderer.addVoxelEntity(bay, { position: [190.9, -1.22 - bay.voxelSizeM, 210.9], castsShadow: false });
  const facades = new Map<number, [VoxelVolume, VoxelVolume]>();
  const streets = new Map<string, VoxelVolume>();
  // Local +Z points back into the arena. On the steep hill the frontage
  // steps down in pairs of houses while the cross street follows the grade.
  function frontage(x: number, z: number, yaw: number, length: number, returnOnly = false) {
    const dx = Math.round(Math.cos(yaw)), dz = -Math.round(Math.sin(yaw));
    const rotation: [number, number, number, number] = [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
    const grade = (along: number) => street(x + dx * along);
    const origin = (along: number, height: number, setback: number) =>
      point(x + dx * along + dz * setback, height, z + dz * along - dx * setback);
    if (!returnOnly) {
      const low = Math.min(grade(0), grade(length));
      const profile = (along: number) => Math.round((grade(along) - low) * 10);
      const key = [length, profile(0), profile(length)].join('/');
      if (!streets.has(key)) streets.set(key, crossStreet(length, profile));
      const road = streets.get(key)!;
      renderer.addVoxelEntity(road, {
        position: origin(0, low - 0.4, SETBACK_M), pivot: [0, 0, 0], rotation, castsShadow: false,
      });
    }
    for (let start = 0; start < length;) {
      const run = length - start >= 60 && grade(start) === grade(start + 60) ? 60 : 15;
      const variant = run === 60 ? -1 : Math.floor(start / 15) % 2;
      if (!facades.has(variant)) {
        const lots = variant < 0 ? LOTS : LOTS.slice(2 * variant, 2 * variant + 2);
        facades.set(variant, [horizonMassing(lots, run), horizonStreetWall(lots, run)]);
      }
      const [building, face] = facades.get(variant)!;
      const middle = start + run / 2;
      const height = grade(middle) + 0.1;
      renderer.addVoxelEntity(building, {
        position: origin(middle, height - PODIUM_M, SETBACK_M + HORIZON_DEPTH_M / 2), rotation, castsShadow: false,
      });
      renderer.addVoxelEntity(face, {
        position: origin(middle, height, SETBACK_M), pivot: [face.sx / 2, STREET_WALL_BELOW_M * FINE, 0], rotation, castsShadow: false,
      });
      start += run;
    }
  }
  // The north and south streets extend past the corners to meet the side returns.
  frontage(-15, 0, 0, 15);
  for (const x of [0, 60, 120]) frontage(x, 0, 0, 60);
  frontage(180, 0, 0, 30);
  // Wrap the shopfronts across the ends of the side streets. The intersecting
  // north and south pavements already cover these three corner lots.
  frontage(0, 0, Math.PI / 2, 15, true);
  frontage(0, 195, Math.PI / 2, 15, true);
  frontage(192, -15, -Math.PI / 2, 15, true);
  for (const z of [180, 120, 60]) frontage(0, z, Math.PI / 2, 60);
  frontage(192, 0, -Math.PI / 2, 60);
  frontage(150, DEPTH, Math.PI, 30);
  for (const x of [120, 60]) frontage(x, DEPTH, Math.PI, 60);
  frontage(0, DEPTH, Math.PI, 15);
  // The east horizon row does not stop in open water: its south end is clad in a fine street-wall
  // return and carried onto a masonry wharf apron (quay walls, rail, gabled pier shed, cargo) with
  // a timber finger pier running south from the wharf head.
  const eastEndHeight = street(WIDTH) + 0.1;
  const endReturn = horizonStreetWall(EAST_END_LOTS, 18);
  renderer.addVoxelEntity(endReturn, {
    position: point(WIDTH + SETBACK_M + HORIZON_DEPTH_M / 2, eastEndHeight, 60),
    pivot: [endReturn.sx / 2, STREET_WALL_BELOW_M * FINE, 0], castsShadow: false,
  });
  renderer.addVoxelEntity(eastWharf(), {
    position: point(WIDTH + WHARF.width / 2, WHARF_BOTTOM_Y, 60 + WHARF.depth / 2), castsShadow: false,
  });
  renderer.addVoxelEntity(eastFingerPier(), {
    position: point((FINGER.x0 + FINGER.x1) / 2, FINGER.bottomY, (FINGER.z0 + FINGER.z1) / 2), castsShadow: false,
  });
  // Close the southern cross street visible from the bay.
  renderer.addVoxelEntity(quayReturn(150 - shoreline(DEPTH)), {
    position: point(150, street(150), DEPTH + SETBACK_M), pivot: [0, 50, (150 - shoreline(DEPTH)) * 10],
    rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2], castsShadow: false,
  });
}

const SETBACK_M = 9.6;

/** South-facing return of the east horizon row: 18 m of frontage in the row's own kit. */
const EAST_END_LOTS: typeof LOTS = [
  { width: 6, storeys: 3, colour: VoxelMat.PlasterSlate, escape: false, pediment: true },
  { width: 6, storeys: 3, colour: VoxelMat.PlasterCream, escape: true, pediment: false },
  { width: 6, storeys: 3, colour: VoxelMat.PlasterSlate, escape: false, pediment: true },
];
/** The masonry wharf under the east row's south end, survey metres: 27.6 m wide, 28 m deep. */
const WHARF = { width: 27.6, depth: 28, topY: 2.9 } as const;
const WHARF_BOTTOM_Y = -6.5;
/** Timber finger pier off the wharf head. */
const FINGER = { x0: 199, x1: 207, z0: 88, z1: 108, topY: 2.9, bottomY: -5.1 } as const;

/**
 * Working masonry wharf carrying the east horizon block's south end: rusticated granite quay walls
 * down below the tide line, a paved deck with a stone edge, an iron guardrail along the west and
 * south edges plus the rail across the cross-street mouth, a gabled brick pier shed with slate roof
 * and skylight, and cargo crates on the apron.
 */
function eastWharf() {
  const CELL = 0.2;
  const sx = Math.round(WHARF.width / CELL);
  const sz = Math.round(WHARF.depth / CELL);
  const sy = 92;
  const volume = new VoxelVolume(sx, sy, sz, CELL);
  const data = volume.data;
  const topRow = Math.round((WHARF.topY - WHARF_BOTTOM_Y) / CELL) - 1; // 46: top face at 2.9 m
  const waterRow = Math.ceil((-1.2 - WHARF_BOTTOM_Y) / CELL); // 27
  const put = (i: number, j: number, k: number, m: number) => {
    if (i >= 0 && i < sx && j >= 0 && j < sy && k >= 0 && k < sz && m) data[i + sx * (j + sy * k)] = m;
  };
  const stone = VoxelMat.TransamericaStone, pale = VoxelMat.Sidewalk, slate = VoxelMat.RoofSlate;
  const iron = VoxelMat.MetalGunmetal, brass = VoxelMat.MetalBrass;
  // ---- Quay walls: 0.4 m thick granite ring, 1 m courses with staggered vertical joints, darker
  // tidal stone and green weed at the waterline.
  const wallMat = (i: number, j: number, k: number) => {
    if (j < waterRow) return j < waterRow - 2 ? slate : VoxelMat.FoliageDeep;
    if (j === topRow) return pale;
    if (j === topRow - 1) return stone;
    const course = Math.floor((j - waterRow) / 5);
    const joint = (j - waterRow) % 5 === 0 || (i + k + (course & 1) * 5) % 10 === 0;
    return joint ? pale : stone;
  };
  // ---- Paved deck: top two rows across the footprint; under the fine return facade (first metre,
  // east 18 m) the deck stops two courses down so no top face is coplanar with the facade plinth.
  for (let k = 0; k < sz; k++)
    for (let i = 0; i < sx; i++) {
      const edge = i < 2 || i >= sx - 2 || k < 2 || k >= sz - 2;
      const underReturn = i >= 48 && k < 5;
      if (edge) {
        for (let j = 0; j < topRow; j++) if (!(underReturn && j >= topRow - 2)) put(i, j, k, wallMat(i, j, k));
        if (!underReturn) put(i, topRow, k, pale);
      } else if (!underReturn) {
        const slab = i % 6 === 0 || k % 6 === 0;
        const tone = hash(i >> 3, k >> 3, 31) < 0.28;
        put(i, topRow - 1, k, stone);
        put(i, topRow, k, slab || tone ? stone : pale);
      }
    }
  // ---- Guardrail: posts with brass caps and two iron rails along the west edge, the south edge
  // and the cross-street mouth (x 192..201.6 at z 60.4).
  const post = (i: number, k: number) => {
    for (let j = topRow + 1; j <= topRow + 5; j++) {
      put(i, j, k, j === topRow + 5 ? brass : iron);
      put(i + 1, j, k, j === topRow + 5 ? brass : iron);
      put(i, j, k + 1, j === topRow + 5 ? brass : iron);
      put(i + 1, j, k + 1, j === topRow + 5 ? brass : iron);
    }
  };
  for (let k = 2; k < sz - 2; k += 9) post(0, k);
  for (let i = 0; i < sx - 2; i += 9) post(i, sz - 2);
  for (let i = 0; i <= 47; i += 9) post(i, 1);
  for (let j = topRow + 3; j <= topRow + 5; j += 2) {
    for (let k = 3; k < sz - 2; k++) put(0, j, k, iron);
    for (let i = 3; i < sx - 2; i++) put(i, j, sz - 2, iron);
    for (let i = 3; i <= 47; i++) put(i, j, 1, iron);
  }
  // ---- Gabled brick pier shed on the wharf: 16.8 x 14.4 m, 5.4 m to the eaves, 2.6 m gable rise.
  const S = { i0: 28, i1: 112, k0: 46, k1: 118, eave: topRow + 28, ridge: 13 } as const;
  const brick = VoxelMat.BrickRed, brickWarm = VoxelMat.BrickWarm, trim = VoxelMat.WoodTrim;
  const roofRow = (k: number) => S.eave + Math.round(S.ridge * (1 - Math.abs(k + 0.5 - (S.k0 + S.k1) / 2) / ((S.k1 - S.k0) / 2 + 2)));
  const shedRing = (i: number, k: number) => i < S.i0 + 2 || i >= S.i1 - 2 || k < S.k0 + 2 || k >= S.k1 - 2;
  for (let k = S.k0; k < S.k1; k++)
    for (let i = S.i0; i < S.i1; i++) {
      if (!shedRing(i, k)) continue;
      const corner = (i < S.i0 + 3 || i >= S.i1 - 3) && (k < S.k0 + 3 || k >= S.k1 - 3);
      for (let j = topRow + 1; j <= S.eave; j++) {
        let m: number = hash(i >> 1, j >> 2, k >> 1) < 0.16 ? brickWarm : brick;
        if (j < topRow + 4) m = (j + i + k) % 5 === 0 ? pale : stone;
        if (corner && j >= topRow + 4) m = (j - topRow) % 8 === 0 ? stone : trim;
        if (j === topRow + 17 || j === S.eave - 1 || j === S.eave) m = trim;
        put(i, j, k, m);
      }
      // Brick gable ends under the pitched roof.
      const r = roofRow(k);
      if (i < S.i0 + 2 || i >= S.i1 - 2) {
        for (let j = S.eave + 1; j < r; j++) put(i, j, k, hash(i >> 1, j >> 2, k >> 1) < 0.16 ? brickWarm : brick);
        put(i, S.eave, k, trim);
      }
    }
  // Loading doors: one in the west gable wall (wall plane i, span along k) and two on the south
  // wharf side (wall plane k, span along i), dark boarded leaves with trim surrounds and lintels.
  const doorWest = (k0: number, k1: number) => {
    for (let j = topRow + 1; j < topRow + 16; j++)
      for (let k = k0; k < k1; k++) for (let i = S.i0; i < S.i0 + 2; i++) put(i, j, k, VoxelMat.DummyBlack);
    for (const k of [k0 - 2, k0 - 1, k1, k1 + 1])
      for (let j = topRow + 1; j < topRow + 16; j++) for (let i = S.i0; i < S.i0 + 2; i++) put(i, j, k, trim);
    for (const j of [topRow + 16, topRow + 17])
      for (let k = k0 - 2; k < k1 + 2; k++) for (let i = S.i0; i < S.i0 + 2; i++) put(i, j, k, trim);
  };
  const doorSouth = (i0: number, i1: number) => {
    for (let j = topRow + 1; j < topRow + 16; j++)
      for (let k = S.k1 - 2; k < S.k1; k++) for (let i = i0; i < i1; i++) put(i, j, k, VoxelMat.DummyBlack);
    for (const i of [i0 - 2, i0 - 1, i1, i1 + 1])
      for (let j = topRow + 1; j < topRow + 16; j++) for (let k = S.k1 - 2; k < S.k1; k++) put(i, j, k, trim);
    for (const j of [topRow + 16, topRow + 17])
      for (let i = i0 - 2; i < i1 + 2; i++) for (let k = S.k1 - 2; k < S.k1; k++) put(i, j, k, trim);
  };
  doorWest(76, 88);
  doorSouth(42, 54);
  doorSouth(86, 98);
  // Pitched slate roof with overhang, a metal ridge cap and a glazed skylight strip.
  for (let k = S.k0 - 2; k < S.k1 + 2; k++) {
    const r = roofRow(k);
    for (let i = S.i0 - 2; i < S.i1 + 2; i++) {
      const ridgeCap = Math.abs(k + 0.5 - (S.k0 + S.k1) / 2) < 1.2;
      const sky = k >= 80 && k < 85 && i >= 42 && i < 102;
      const slateTone = (i + k) % 5 === 0 ? VoxelMat.MetalGunmetal : slate;
      put(i, r - 1, k, slateTone);
      put(i, r, k, sky ? (i % 9 === 0 ? trim : VoxelMat.GlassDark) : ridgeCap ? iron : slateTone);
    }
  }
  // ---- Cargo crates and barrels on the apron.
  const crate = (i0: number, k0: number, w: number, h: number, d: number, seed: number) => {
    for (let k = k0; k < k0 + d; k++)
      for (let i = i0; i < i0 + w; i++)
        for (let j = topRow + 1; j <= topRow + h; j++) {
          const frame = i === i0 || i === i0 + w - 1 || k === k0 || k === k0 + d - 1 || j === topRow + 1 || j === topRow + h;
          const band = frame && ((i + k + j + seed) % 4 === 0 || j === topRow + 1);
          put(i, j, k, band ? trim : (i + j + seed) % 3 === 0 ? VoxelMat.WoodPlank : VoxelMat.WoodTrim);
        }
  };
  crate(5, 8, 4, 4, 4, 1);
  crate(10, 11, 4, 4, 4, 2);
  crate(6, 14, 3, 3, 3, 3);
  crate(16, 6, 4, 4, 4, 4);
  crate(60, 122, 4, 4, 4, 5);
  crate(66, 122, 4, 4, 4, 6);
  crate(64, 122, 3, 6, 3, 7);
  crate(104, 120, 4, 4, 4, 8);
  for (const [cx, cz] of [[8, 22], [13, 24], [18, 20]] as const)
    for (let k = cz - 2; k <= cz + 2; k++)
      for (let i = cx - 2; i <= cx + 2; i++)
        if (Math.hypot(i - cx, k - cz) <= 2.3)
          for (let j = topRow + 1; j <= topRow + 5; j++)
            put(i, j, k, j === topRow + 2 || j === topRow + 4 ? brass : j === topRow + 5 ? trim : VoxelMat.WoodPlank);
  return volume;
}

/** Timber finger pier running south off the wharf head: plank deck, stringers, piles and cleats. */
function eastFingerPier() {
  const CELL = 0.2;
  const sx = Math.round((FINGER.x1 - FINGER.x0) / CELL);
  const sz = Math.round((FINGER.z1 - FINGER.z0) / CELL);
  const sy = 44;
  const volume = new VoxelVolume(sx, sy, sz, CELL);
  const data = volume.data;
  const topRow = Math.round((FINGER.topY - FINGER.bottomY) / CELL) - 1; // 39: top face at 2.9 m
  const put = (i: number, j: number, k: number, m: number) => {
    if (i >= 0 && i < sx && j >= 0 && j < sy && k >= 0 && k < sz && m) data[i + sx * (j + sy * k)] = m;
  };
  const plank = VoxelMat.WoodPlank, trim = VoxelMat.WoodTrim;
  const iron = VoxelMat.MetalGunmetal, brass = VoxelMat.MetalBrass;
  const waterRow = Math.ceil((-1.2 - FINGER.bottomY) / CELL); // 20
  for (let k = 0; k < sz; k++)
    for (let i = 0; i < sx; i++) {
      const edge = i < 2 || i >= sx - 2;
      const tone = (i * 7 + Math.floor(k / 14) * 5) % 11;
      put(i, topRow - 1, k, trim);
      put(i, topRow, k, edge ? trim : tone < 8 ? plank : trim);
    }
  // Side and end stringers under the deck.
  for (let k = 0; k < sz; k++)
    for (const i of [0, 1, sx - 2, sx - 1]) for (let j = topRow - 3; j < topRow - 1; j++) put(i, j, k, trim);
  for (let i = 0; i < sx; i++) for (let j = topRow - 3; j < topRow - 1; j++) put(i, j, sz - 1, trim);
  // Pile bents every 5.6 m with cross-heads and dark tidal footings.
  for (let k = 6; k < sz; k += 28) {
    for (const i of [2, sx - 4]) {
      for (let j = 0; j < topRow - 1; j++)
        for (let di = 0; di < 2; di++)
          for (let dk = 0; dk < 2; dk++) put(i + di, j, k + dk, j < waterRow + 1 ? VoxelMat.FoliageDeep : j < waterRow + 4 ? iron : trim);
    }
    for (let i = 2; i < sx - 2; i++) for (let j = topRow - 3; j < topRow - 1; j++) put(i, j, k, trim);
  }
  // End pile pair and four mooring cleats.
  for (const i of [2, sx - 4]) for (let j = 0; j < topRow - 1; j++) for (let di = 0; di < 2; di++) for (let dk = 0; dk < 2; dk++) put(i + di, j, sz - 3 + dk, j < waterRow + 1 ? VoxelMat.FoliageDeep : trim);
  for (const [i, k] of [[1, 3], [sx - 3, 3], [1, sz - 5], [sx - 3, sz - 5]] as const) {
    for (let j = topRow + 1; j <= topRow + 4; j++) {
      put(i, j, k, j === topRow + 4 ? brass : iron);
      put(i + 1, j, k, j === topRow + 4 ? brass : iron);
      put(i, j, k + 1, j === topRow + 4 ? brass : iron);
      put(i + 1, j, k + 1, j === topRow + 4 ? brass : iron);
    }
  }
  return volume;
}

/** A bonded granite seawall, coping and iron guardrail. The short return at
 * the southern slip wraps the two metres between the quay and the last lot. */
function quayReturn(returnM: number) {
  const width = SETBACK_M * 10;
  const volume = new VoxelVolume(width, 66, returnM * 10 + 4, 0.1);
  const brush = new Sculptor(volume);
  const iron = VoxelMat.MetalGunmetal, granite = VoxelMat.TransamericaStone;
  const wall = (i: number, j: number, k: number) =>
    j < 10 ? VoxelMat.RoofSlate : j % 5 === 0 || (i + k + Math.floor(j / 5) * 4) % 10 === 0 ? VoxelMat.Sidewalk : granite;
  const end = volume.sz - 4;
  brush.box(0, 0, end, width, 51, end + 4, wall);
  if (returnM) brush.box(width - 3, 0, 0, width, 51, volume.sz, wall);
  brush.box(0, 51, end, width, 53, end + 4, granite);
  for (let i = 3; i < width; i += 10) {
    brush.box(i - 1, 53, end + 1, i + 1, 65, end + 3, iron);
    brush.box(i - 1, 64, end + 1, i + 1, 65, end + 3, VoxelMat.MetalBrass);
  }
  for (const y of [56, 62]) brush.box(2, y, end + 1, width - 2, y + 1, end + 3, iron);
  brush.box(33, 56, end, 64, 63, end + 1, (i, j) => (Math.abs(i - 48) + j) % 8 < 4 ? VoxelMat.LaneYellow : iron);
  return volume;
}

/** Ten-centimetre grade samples across two granite curbs, a loading lane and
 * a pedestrian apron. The near bollards are on the outside of the play limit. */
function crossStreet(length: number, profile: (along: number) => number) {
  const width = length * 10;
  const volume = new VoxelVolume(width, Math.max(profile(0), profile(length)) + 30, SETBACK_M * 10, 0.1);
  const brush = new Sculptor(volume);
  const iron = VoxelMat.MetalGunmetal, stone = VoxelMat.TransamericaStone, red = VoxelMat.CableCarVermilion;
  const pavement = (i: number) => profile((i + 0.5) / 10) + 5;
  for (let i = 0; i < width; i++) {
    const h = pavement(i);
    for (let k = 0; k < volume.sz; k++) {
      const curb = (k >= 26 && k < 29) || (k >= 77 && k < 80);
      const lane = k >= 29 && k < 77;
      const top = h - (lane ? 2 : 0);
      let m: number = VoxelMat.Sidewalk;
      if (lane) m = k === 29 || k === 76 ? VoxelMat.RoofSlate : VoxelMat.Asphalt;
      else if (curb) m = i % 15 === 0 ? VoxelMat.Sidewalk : stone;
      else if (i % 18 === 0 || k === 13 || k === 83) m = stone;
      if (lane && k > 49 && k < 52 && i % 60 < 26) m = VoxelMat.LaneYellow;
      brush.box(i, top - 3, k, i + 1, top, k + 1, m);
    }
  }
  for (let i = 10; i < width; i += 20) {
    if ((i % 150 >= 14 && i % 150 <= 46) || (width >= 300 && Math.abs(i % 300 - 100) < 14)) continue;
    const h = pavement(i);
    brush.box(i - 2, h - 2, 88, i + 2, h + 2, 92, iron);
    brush.box(i - 1, h, 89, i + 1, h + 10, 91, iron);
    brush.box(i - 1, h + 7, 89, i + 1, h + 8, 91, VoxelMat.MetalBrass);
    brush.box(i - 2, h + 8, 88, i + 2, h + 9, 92, iron);
  }
  for (let start = 0; start < width; start += 150) {
    // Raised cedar planters with a stone lip and clipped evergreen planting.
    for (const k of [17, 81]) {
      const left = start + (k === 17 ? 78 : 16);
      for (let i = left; i < left + 29; i++) {
        const h = pavement(i);
        brush.box(i, h - 1, k, i + 1, h + 7, k + 8, (_, j) => j === h + 6 ? stone : (i - left) % 13 === 1 ? iron : VoxelMat.WoodPlank);
        for (let d = 1; d < 7; d++) {
          const leaf = hash(i, k, d);
          brush.box(i, h + 7, k + d, i + 1, h + 10 + Math.floor(leaf * 4), k + d + 1, leaf < 0.6 ? VoxelMat.FoliageDeep : VoxelMat.FoliageOlive);
        }
      }
    }
    if (start % 300 === 0 && width >= 300) {
      // A removable red and cream striped barricade between the iron posts.
      const centre = start + 100, h = pavement(centre);
      for (const i of [centre - 7, centre + 7]) {
        brush.box(i - 1, pavement(i) - 1, 85, i + 1, pavement(i) + 1, 94, iron);
        brush.box(i - 1, pavement(i), 88, i + 1, h + 12, 90, iron);
      }
      for (const j of [4, 9]) brush.box(centre - 12, h + j, 90, centre + 12, h + j + 3, 92,
        (i, y) => (i + y) % 8 < 4 ? red : VoxelMat.CableCarCream);
    }
    // Parallel parking beyond the loading lane, with wheel wells, bumpers,
    // split lights and a stepped roofline. Keep the hill clear for through traffic.
    const c = start + (start % 300 ? 109 : 40);
    if (width < 300 || pavement(c - 22) !== pavement(c + 22)) continue;
    const y = pavement(c) - 2;
    const paint = start % 300 ? VoxelMat.PlasterSlate : VoxelMat.PlasterCream;
    for (const hub of [c - 14, c + 14]) for (const k of [32, 47]) {
      for (let i = -3; i <= 3; i++) for (let j = -3; j <= 3; j++) {
        const r = Math.hypot(i, j);
        if (r < 3.5) brush.box(hub + i, y + 3 + j, k, hub + i + 1, y + 4 + j, k + 3, r < 2 ? iron : VoxelMat.DummyBlack);
      }
    }
    brush.box(c - 22, y + 2, 35, c + 22, y + 8, 47, iron);
    brush.box(c - 22, y + 5, 33, c + 22, y + 9, 49, paint);
    for (let j = 0; j < 6; j++) brush.box(c - 15 + j, y + 9 + j, 34, c + 16 - j, y + 10 + j, 48,
      (i) => j === 5 ? paint : Math.abs(i - c) <= 1 ? iron : VoxelMat.CybercabGlass);
    for (const k of [34, 44]) {
      brush.box(c - 23, y + 6, k, c - 22, y + 8, k + 4, red);
      brush.box(c + 22, y + 6, k, c + 23, y + 8, k + 4, VoxelMat.WoodTrim);
    }
  }
  return volume;
}

const FINE = 15;
const PODIUM_M = 15.6;
const HORIZON_DEPTH_M = 18;
const STREET_WALL_BELOW_M = 2;
/** Eight buildings of 7.6 and 7.4 m across each 60 m block: storeys above the shopfront, wall colour, fire escape. */
const LOTS: { width: number; storeys: number; colour: number; escape: boolean; pediment: boolean }[] = [
  { width: 7.6, storeys: 3, colour: VoxelMat.PlasterMint, escape: false, pediment: true },
  { width: 7.4, storeys: 2, colour: VoxelMat.PlasterOchre, escape: true, pediment: false },
  { width: 7.6, storeys: 3, colour: VoxelMat.PlasterCream, escape: false, pediment: false },
  { width: 7.4, storeys: 2, colour: VoxelMat.PlasterCoral, escape: false, pediment: true },
  { width: 7.6, storeys: 3, colour: VoxelMat.PlasterSlate, escape: true, pediment: false },
  { width: 7.4, storeys: 3, colour: VoxelMat.PlasterTerracotta, escape: false, pediment: true },
  { width: 7.6, storeys: 2, colour: VoxelMat.PlasterMint, escape: false, pediment: false },
  { width: 7.4, storeys: 3, colour: VoxelMat.PlasterCream, escape: true, pediment: false },
];
const SHOPFRONT_M = 4.6;
const STOREY_M = 3.4;
/** Height of a building's cornice top above the street, metres. */
const cornice = (storeys: number) => SHOPFRONT_M + STOREY_M * storeys + 1.2;

/** Tar and gravel on alternate lots, pale membrane on the others, each with a walkway of pavers to
 * the bulkhead and seams every two metres. */
function roofCover(lot: number, rx: number, z: number) {
  const tar = lot % 2 === 0;
  if (rx >= 11 && rx < 14 && z < 40) return tar ? VoxelMat.Sidewalk : VoxelMat.RoofSlate;
  if (z % 10 === 0) return tar ? VoxelMat.MetalGunmetal : VoxelMat.Sidewalk;
  return tar ? VoxelMat.RoofSlate : VoxelMat.Sidewalk;
}

function hash(a: number, b: number, c: number) {
  const n = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453;
  return n - Math.floor(n);
}

/** 20 cm massing: a rusticated granite podium, then each building's walls with sash windows on the
 * sides and back, a parapet and roof furniture. The street side is covered by the street wall. */
function horizonMassing(lots: typeof LOTS, width: number) {
  const sx = width * 5,
    sy = Math.round((PODIUM_M + cornice(3)) * 5) + 22,
    sz = HORIZON_DEPTH_M * 5;
  const volume = new VoxelVolume(sx, sy, sz, 0.2);
  const { data } = volume;
  const podium = PODIUM_M * 5;
  const set = (x: number, y: number, z: number, m: number) => (data[x + sx * (y + sy * z)] = m);
  let start = 0;
  for (const [n, lot] of lots.entries()) {
    const x0 = Math.max(0, start),
      x1 = Math.min(sx, Math.round(start + lot.width * 5));
    start += lot.width * 5;
    const top = podium + Math.round((cornice(lot.storeys) - 0.8) * 5);
    for (let z = 0; z < sz; z++)
      for (let x = x0; x < x1; x++) {
        const shell = x === 0 || x === sx - 1 || z === 0 || z === sz - 1;
        const along = x === 0 || x === sx - 1 ? z : x;
        for (let y = 0; y < top; y++) {
          // A sealed perimeter, party walls and a roof deck under the light wells.
          // Empty space inside the envelope does not need GPU brick storage.
          const party = (x === x0 || x === x1 - 1) && y >= podium + Math.round((cornice(2) - 0.8) * 5);
          const well = x >= x1 - 11 && x < x1 && z >= 23 && z < 39 && y >= top - 10;
          if (!shell && !party && !well && y !== top - 1) continue;
          let m: number = VoxelMat.TransamericaStone;
          if (y < podium) {
            // Rusticated courses, with arched vaults on the bay sides.
            if (shell && y % 4 === 3) m = VoxelMat.Sidewalk;
            const bay = along % 30;
            if (shell && y < podium - 8 && y > 6 && bay > 9 && bay < 21 && Math.hypot(bay - 15, Math.max(0, y - (podium - 20))) < 6) m = VoxelMat.DummyBlack;
          } else {
            m = lot.colour;
            const level = y - podium;
            const storey = Math.floor((level - SHOPFRONT_M * 5) / (STOREY_M * 5));
            const inStorey = (level - SHOPFRONT_M * 5) % (STOREY_M * 5);
            if (shell && level >= SHOPFRONT_M * 5 && storey < lot.storeys && inStorey >= 4 && inStorey < 14 && along % 9 >= 3 && along % 9 < 7)
              m = hash(along, y >> 3, lot.colour) < 0.2 ? VoxelMat.GlassWarmLit : VoxelMat.GlassDark;
            if (shell && level < SHOPFRONT_M * 5) m = level < 3 ? VoxelMat.TransamericaStone : VoxelMat.WoodPlank;
            if (z === sz - 1 && y < top - 2) m = VoxelMat.WoodPlank;
            if (y >= top - 2 && shell) m = VoxelMat.WoodTrim;
            if (y === top - 1 && !shell && x > x0 && x < x1 - 1 && z > 0 && z < sz - 1) m = roofCover(n, x - x0, z);
          }
          set(x, y, z, m);
        }
        // Parapet ring, a light well, a skylight, a rooftop bulkhead and a water tank on some roofs.
        const edge = x === x0 || x === x1 - 1 || z === 0 || z === sz - 1;
        if (edge) set(x, top, z, VoxelMat.WoodTrim);
        const rx = x - x0,
          lotWidth = x1 - x0;
        if (rx >= lotWidth - 10 && rx < lotWidth - 1 && z >= 24 && z < 38)
          for (let y = top - 10; y < top; y++) set(x, y, z, y === top - 10 ? VoxelMat.RoofSlate : 0);
        if (rx >= 6 && rx < lotWidth - 14 && z >= 62 && z < 74)
          set(x, top, z, rx === 6 || rx === lotWidth - 15 || z === 62 || z === 73 || (z - 62) % 4 === 0 ? VoxelMat.MetalGunmetal : VoxelMat.GlassDark);
        const bulkhead = rx >= 8 && rx < 18 && z >= 40 && z < 52;
        if (bulkhead) for (let y = top; y < top + 12; y++) set(x, y, z, y > top + 10 ? VoxelMat.MetalGunmetal : VoxelMat.BrickRed);
        if (lot.storeys === 3 && n % 3 === 2 && Math.hypot(rx - 24, z - 80) < 5)
          for (let y = top; y < Math.min(sy, top + 22); y++) {
            const r = Math.hypot(rx - 24, z - 80);
            if (y < top + 8 ? Math.abs(rx - 24) > 3 && Math.abs(z - 80) > 3 ? false : (rx - 24) % 3 === 0 || (z - 80) % 3 === 0 : r < 4.6)
              set(x, y, z, y < top + 8 ? VoxelMat.MetalGunmetal : y > top + 19 ? VoxelMat.WoodPlank : (y - top) % 4 === 0 ? VoxelMat.MetalGunmetal : VoxelMat.WoodStud);
          }
      }
  }
  return volume;
}

/** The street side of a horizon block at 1/15 m: granite base, cast-iron shopfronts with transoms and
 * signboards, canted bay windows, hooded sash windows, bracketed cornices, pediments and fire escapes. */
function horizonStreetWall(lots: typeof LOTS, width: number) {
  const sx = width * FINE,
    sy = (STREET_WALL_BELOW_M + cornice(3) + 0.8) * FINE,
    sz = 15;
  const volume = new VoxelVolume(sx, Math.round(sy), sz, 1 / FINE);
  const { data } = volume;
  const height = volume.sy;
  const base = STREET_WALL_BELOW_M * FINE;
  const set = (x: number, y: number, z: number, m: number) => {
    if (x >= 0 && x < sx && y >= 0 && y < height && z >= 0 && z < sz) data[x + sx * (y + height * z)] = m;
  };
  /** Fill depth cells 0..front-1 at (x, y). */
  const column = (x: number, y: number, front: number, m: number) => {
    for (let z = 0; z < Math.min(front, sz); z++) set(x, y, z, m);
  };
  const trim = VoxelMat.WoodTrim,
    iron = VoxelMat.DummyBlack,
    glass = VoxelMat.GlassDark,
    lit = VoxelMat.GlassWarmLit,
    wood = VoxelMat.WoodPlank,
    stone = VoxelMat.TransamericaStone;
  let start = 0;
  lots.forEach((lot, n) => {
    const w = Math.round(lot.width * FINE),
      x0 = start;
    start += w;
    const top = Math.round(cornice(lot.storeys) * FINE);
    const bay = Math.round(w * 0.62),
      flat = Math.round(w * 0.2);
    for (let i = 0; i < w; i++) {
      const x = x0 + i;
      const pier = i < 6 || i >= w - 6 || Math.abs(i - w / 2 + 14) < 3;
      for (let j = 0; j < base + top + (lot.pediment ? 12 : 0); j++) {
        const level = j - base;
        let front = 4,
          m: number = lot.colour;
        if (level < 0) {
          // Granite base course.
          front = j % 9 === 8 || i % 18 === 0 ? 5 : 6;
          m = j % 9 === 8 ? VoxelMat.Sidewalk : stone;
        } else if (level < SHOPFRONT_M * FINE) {
          // Cast-iron shopfront.
          if (pier) [front, m] = [level < 6 ? 7 : level > 62 ? 8 : 6, iron];
          else if (level < 9) [front, m] = [5, i % 12 === 0 ? trim : wood];
          else if (level < 51) {
            const door = i >= 10 && i < 28;
            if (door) [front, m] = level < 45 ? [1, level > 21 && i > 12 && i < 26 ? glass : wood] : [2, trim];
            else [front, m] = i % 20 === 0 ? [3, iron] : [2, hash(Math.floor(i / 20), n, 3) < 0.3 ? lit : glass];
          } else if (level < 60) [front, m] = i % 8 === 0 || level === 51 ? [4, iron] : [3, glass];
          else [front, m] = level === 60 || level === 68 ? [7, trim] : [6, Math.abs(level - 64) < 2 && i % 4 < 3 && i > 30 && i < w - 30 ? trim : VoxelMat.WoodPlank];
        } else if (level < top - 18) {
          const floor = Math.floor((level - SHOPFRONT_M * FINE) / (STOREY_M * FINE));
          const inFloor = (level - SHOPFRONT_M * FINE) % (STOREY_M * FINE);
          // Belt course between storeys.
          if (inFloor < 3) [front, m] = [inFloor === 1 ? 6 : 5, trim];
          // Hooded sash window to the left.
          const fi = i - flat;
          if (fi >= -2 && fi < 19 && inFloor >= 10 && inFloor < 46) {
            if (fi < 0 || fi >= 17 || inFloor < 12 || inFloor >= 44) [front, m] = [6, trim];
            else [front, m] = inFloor === 28 || fi === 8 ? [4, trim] : [2, hash(n, floor, 7) < 0.25 ? lit : glass];
          }
          if (fi >= -4 && fi < 21 && inFloor >= 46 && inFloor < 50) [front, m] = [inFloor > 47 ? 8 : 7, trim];
          if (fi >= -3 && fi < 20 && inFloor >= 8 && inFloor < 10) [front, m] = [7, trim];
          // Canted bay: a 1.8 m front face projecting 0.6 m, angled sides back to the wall.
          const bi = Math.abs(i - bay);
          if (bi < 23) {
            const depth = bi < 14 ? 13 : 13 - (bi - 13);
            const face = bi < 14 ? i - bay + 13 : bi - 13;
            let bm: number = lot.colour,
              bf = depth;
            const window = inFloor >= 10 && inFloor < 44 && (bi < 12 || (bi > 15 && bi < 21));
            if (window) {
              const edge = inFloor < 12 || inFloor >= 42 || (bi < 14 && (face < 2 || face > 24));
              bm = edge ? trim : inFloor === 27 ? trim : hash(n, floor, 11) < 0.25 ? lit : glass;
              bf = edge ? depth : depth - 1;
            }
            if (inFloor < 4 || inFloor >= 50) bm = trim;
            if (bi >= 22 || (bi === 13 || bi === 14)) bm = trim;
            [front, m] = [bf, bm];
          }
          // Fire escape: landings at every storey, railings, a drop ladder.
          if (lot.escape && fi >= -6 && fi < 23) {
            if (inFloor < 2) [front, m] = [14, iron];
            else if (inFloor < 16 && (fi === -6 || fi === 22)) column(x, j, 14, iron);
            else if ((inFloor === 15 || inFloor === 8) && front < 14) for (let z = 13; z < 14; z++) set(x, j, z, iron);
            if (fi === 2 && inFloor >= 2) set(x, j, 12, iron);
          }
        } else if (level < top) {
          // Bracketed cornice and parapet.
          const c = level - (top - 18);
          if (c < 3) [front, m] = [5, trim];
          else if (c < 8) [front, m] = [i % 9 < 2 ? 10 : 6, i % 9 < 2 ? trim : lot.colour];
          else if (c < 10) [front, m] = [i % 3 === 0 ? 9 : 10, trim];
          else if (c < 12) [front, m] = [12, trim];
          else if (c < 16) [front, m] = [4, lot.colour];
          else [front, m] = [6, trim];
        } else {
          // Pediment over the parapet.
          const p = level - top;
          const half = w / 2 - 8;
          const reach = half * (1 - p / 12);
          if (Math.abs(i - w / 2) > reach) continue;
          [front, m] = Math.abs(i - w / 2) > reach - 3 || p < 2 ? [6, trim] : [4, lot.colour];
        }
        // Pane colour is constant across a light. A continuous opaque lining
        // behind the glass includes the one-cell recessed door and transoms.
        if (m === glass || m === lit) {
          front = Math.max(2, front);
          column(x, j, front - 1, wood);
          set(x, j, front - 1, m);
          if (level > 8 && level < 51 && i >= 28) {
            const blind = 34 + (n * 7) % 14;
            if (level >= blind) set(x, j, front - 1, level === blind ? iron : level % 4 === 0 ? stone : trim);
            if (level === 27) set(x, j, front, iron);
          }
        } else column(x, j, front, m);
        // A striped projecting canvas shade, with a scalloped front valance.
        if (n % 3 !== 1 && i > 5 && i < w - 6 && level >= 45 && level <= 52) {
          const cloth = Math.floor(i / 7) % 2 === 0 ? trim : n % 2 ? VoxelMat.CableCarVermilion : VoxelMat.FoliageDeep;
          if (level >= 48) {
            const reach = 3 + (52 - level) * 2;
            for (let d = reach; d <= reach + 3; d++) set(x, j, d, cloth);
          } else if (level > 45 || i % 7 !== 0) set(x, j, 14, cloth);
        }
      }
    }
  });
  return volume;
}

/** Turbulent water column with a dense core and a spray of detached outer droplets. */
export function jetVolume() {
  const volume = new VoxelVolume(16, 150, 16, 0.1);
  for (let y = 0; y < 150; y++) {
    const radius = 1.8 + (2 * y) / 150;
    for (let i = -7; i <= 7; i++)
      for (let j = -7; j <= 7; j++) {
        const distance = Math.hypot(i + 0.4 * Math.sin(y * 0.31), j + 0.3 * Math.cos(y * 0.28));
        const noise = Math.abs(Math.sin(i * 41 + y * 13 + j * 22) * 1547) % 1;
        if (distance < radius + noise || (noise > 0.94 && distance < radius * 2)) {
          volume.setVoxel(i + 8, y, j + 8, noise > 0.75 ? VoxelMat.TransamericaStone : VoxelMat.WaterBay);
        }
      }
  }
  return volume;
}
