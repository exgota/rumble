/**
 * Double-ended California Street cable car (visdev_1 / visdev_2, visdev_3 #05) at 2.5 cm voxels.
 *
 * Cable Car Museum roster: 30 ft 3 in x 8 ft x 10 ft 2 in (9.22 x 2.44 x 3.10 m). On the 2.5 cm
 * lattice the car is 9.2 x 2.4 x 3.1 m below the bell. Layout along Z (symmetric fore and aft):
 *   |z| < 2.1      enclosed centre cabin: inset lower panels, brass belt rail, framed sash windows
 *   2.1 .. 4.3     open-sided end sections: slatted benches, timber posts, steel grab poles
 *   4.3 .. 4.6     bowed end bulkheads: divided arched windows, gilded dash, headlamp, bumper, pilot
 * Cream-edged running boards along both sides, a crowned timber roof with a glazed clerestory and
 * signal bell, and two trucks with bright-rimmed wheels, leaf springs and wooden track brakes.
 *
 * Detail is authored in whole lattice cells: x from the centre plane, y from the rail plane, z from
 * mid-car, always in the +x/+z quadrant and folded onto the other three.
 *
 * Local axes: +X right, +Y up (y = 0 is the rail plane), +Z forward. Pivot = bottom centre.
 */
import { VoxelMat } from '../shared/v4_protocol';
import type { Vec3 } from '../shared/v4_protocol';
import type { VoxelVolume } from './sculpt';
import {
  type BoundedShape,
  ImplicitVoxelModel,
  boxShape,
  ellipsoidShape,
  metresToLocalVoxel,
  mirrorSymmetricShape,
  shapeFromPredicate,
} from './assets_geometry';

export const CABLE_CAR_VOXEL_SIZE_M = 0.025;
export const CABLE_CAR_LENGTH_M = 9.2;
export const CABLE_CAR_WIDTH_M = 2.4;
export const CABLE_CAR_HEIGHT_M = 3.1;

// Timber courses use a 5 cm module. The finish, castings and trim use half courses.
const CELL = 2 * CABLE_CAR_VOXEL_SIZE_M;

/** Shape authored in the +x/+z quadrant, folded to all four quadrants. */
const quadrant = (shape: BoundedShape): BoundedShape => mirrorSymmetricShape(shape, true, true);

/** Lattice cells [x0, x1) x [y0, y1) x [z0, z1). */
const cells = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): BoundedShape =>
  quadrant(boxShape([x0 * CELL, y0 * CELL, z0 * CELL], [x1 * CELL, y1 * CELL, z1 * CELL]));

/** Lattice index of a folded (non-negative) coordinate. */
const cellIndex = (metres: number): number => Math.floor(Math.abs(metres) / CELL);

/** Cells inside the given index bounds that also satisfy `test`. */
const cellsWhere = (min: Vec3, max: Vec3, test: (i: number, j: number, k: number) => boolean): BoundedShape =>
  quadrant(
    shapeFromPredicate([min[0] * CELL, min[1] * CELL, min[2] * CELL], [max[0] * CELL, max[1] * CELL, max[2] * CELL], (x, y, z) =>
      test(cellIndex(x), cellIndex(y), cellIndex(z)),
    ),
  );

/** End-wall bow in cells: the bulkheads step back toward the corners. */
const endBow = (i: number): number => (i < 6 ? 0 : i < 19 ? 1 : 2);

/**
 * Layer of a bowed end bulkhead. Depth 0 is the wall face, -1 the glazing plane behind it, and
 * positive depths stand proud of the face.
 */
const endFace = (x0: number, y0: number, x1: number, y1: number, depth: number, thickness = 1): BoundedShape =>
  cellsWhere([x0, y0, 83], [x1, y1, 92], (i, _j, k) => {
    const offset = k - (88 - endBow(i));
    return offset >= depth && offset < depth + thickness;
  });

/** Cabin sash modules per quarter: jamb, seven-cell light, jamb, pier. */
const CABIN_WINDOWS = [0, 1, 2, 3].map((n) => 1 + 10 * n);
/** Open-section timber post stations and the grab-pole stations between them (z cells). */
const POSTS = [53, 64, 75];
const GRAB_POLES = [47, 58, 69, 80, 86];
/** Bench bracket stations (z cells). */
const BENCH_SUPPORTS = [43, 64, 85];
const AXLES = [51, 73];

/** Running gear: bright-rimmed wheels, sprung side frames, wooden track brakes (authored for one truck). */
function addTrucks(model: ImplicitVoxelModel): void {
  for (const axle of AXLES) {
    const radial = (j: number, k: number): number => Math.hypot(j + 0.5 - 5, k + 0.5 - axle);
    const disc = (x0: number, x1: number, radius: number): BoundedShape =>
      cellsWhere([x0, 0, axle - 6], [x1, 11, axle + 6], (_i, j, k) => radial(j, k) <= radius);
    model.add(disc(10, 14, 5), VoxelMat.MetalGunmetal); // flange and tread on the rails (|x| = 0.6, city_ground RAIL_GAUGE_HALF_CELLS)
    model.paint(cellsWhere([13, 0, axle - 6], [14, 11, axle + 6], (_i, j, k) => radial(j, k) > 3.4), VoxelMat.SteelRail); // bright tyre rim
    model.add(disc(0, 11, 1.4), VoxelMat.MetalGunmetal); // axle
    model.add(cells(14, 3, axle - 2, 16, 7, axle + 2), VoxelMat.MetalGunmetal); // journal box
    model.add(cells(14, 4, axle - 1, 17, 6, axle + 1), VoxelMat.MetalBrass); // journal cap
  }
  // Equaliser frame: chords, pedestals and a three-leaf spring with its centre buckle.
  model.add(cells(14, 8, 44, 16, 9, 80), VoxelMat.MetalGunmetal);
  model.add(cells(14, 3, 53, 16, 4, 71), VoxelMat.MetalGunmetal);
  for (const z of [45, 77]) model.add(cells(14, 3, z, 16, 10, z + 2), VoxelMat.MetalGunmetal);
  model.add(cells(14, 7, 54, 16, 8, 70), VoxelMat.SteelRail);
  model.add(cells(14, 6, 56, 16, 7, 68), VoxelMat.MetalGunmetal);
  model.add(cells(14, 5, 58, 16, 6, 66), VoxelMat.SteelRail);
  model.add(cells(14, 4, 60, 17, 8, 64), VoxelMat.DummyBlack);
  // Wooden track brake shoe on hangers, and a brake block at each wheel.
  model.add(cells(11, 1, 57, 13, 3, 67), VoxelMat.WoodStud);
  for (const z of [58, 65]) {
    model.add(cells(12, 3, z, 13, 9, z + 1), VoxelMat.MetalGunmetal);
    model.add(cells(12, 8, z, 15, 9, z + 1), VoxelMat.MetalGunmetal);
  }
  for (const z of [56, 67]) {
    model.add(cells(11, 3, z, 13, 7, z + 1), VoxelMat.DummyBlack);
    model.add(cells(13, 4, z, 15, 5, z + 1), VoxelMat.MetalGunmetal);
  }
  model.add(cells(0, 8, 60, 14, 10, 64), VoxelMat.MetalGunmetal); // bolster
  model.add(cells(0, 6, 59, 6, 8, 65), VoxelMat.MetalGunmetal); // centre bearing
}

/** Floor frame, running boards, under-floor equipment and the grip that reaches into the slot. */
function addUnderframe(model: ImplicitVoxelModel): void {
  model.add(cells(0, 10, 0, 20, 12, 88), VoxelMat.MetalGunmetal);
  model.add(cells(0, 12, 0, 22, 14, 88), VoxelMat.WoodPlank);
  model.add(cells(20, 9, 0, 22, 12, 85), VoxelMat.DummyBlack); // side sills
  model.add(cells(22, 12, 0, 23, 14, 86), (_x, y) => (cellIndex(y) === 13 ? VoxelMat.MetalBrass : VoxelMat.CableCarVermilion));
  // Running boards: timber tread with a worn nosing, cream fascia and iron hangers.
  model.add(cells(22, 9, 0, 24, 10, 84), (x) => (cellIndex(x) === 23 ? VoxelMat.WoodStud : VoxelMat.WoodPlank));
  model.add(cells(23, 8, 0, 24, 9, 84), VoxelMat.CableCarCream);
  for (const z of [2, 30, 57, 82]) {
    model.add(cells(20, 8, z, 23, 9, z + 2), VoxelMat.MetalGunmetal);
    model.add(cells(20, 9, z, 21, 12, z + 2), VoxelMat.MetalGunmetal);
  }
  model.add(cells(0, 2, 0, 2, 10, 12), VoxelMat.MetalGunmetal); // grip shank through the slot
  model.add(cells(0, 2, 0, 3, 4, 16), VoxelMat.MetalGunmetal); // grip jaws
  model.add(cells(5, 9, 12, 6, 10, 46), VoxelMat.SteelRail); // brake pull rods
  model.add(cells(13, 6, 9, 19, 10, 27), VoxelMat.MetalGunmetal); // equipment locker
  model.add(cells(15, 6, 31, 19, 10, 37), VoxelMat.WoodPlank); // sand box
}

/** Enclosed centre cabin: inset panels, framed sash windows and a doorway to each open end. */
function addCabin(model: ImplicitVoxelModel): void {
  model.add(cells(20, 14, 0, 22, 50, 42), (_x, y) => {
    const j = cellIndex(y);
    return (j >= 16 && j < 28) || j >= 47 ? VoxelMat.CableCarCream : VoxelMat.CableCarVermilion;
  });
  for (const jamb of CABIN_WINDOWS) {
    const pane = (jamb - 1) / 10;
    // Vermilion inset panel with a thin gilt line.
    model.paint(cells(21, 18, jamb, 22, 27, jamb + 9), (_x, y, z) => {
      const j = cellIndex(y), k = cellIndex(z);
      return j === 18 || j === 26 || k === jamb || k === jamb + 8 ? VoxelMat.MetalBrass : VoxelMat.CableCarVermilion;
    });
    // Sash window: painted muntins and arched head on the glazing, proud timber architrave around it.
    model.paint(cells(21, 32, jamb + 1, 22, 46, jamb + 8), (x, y, z) => {
      const j = cellIndex(y), k = cellIndex(z) - jamb;
      if (j === 40 || k === 4 || (j === 45 && (k === 1 || k === 7))) return VoxelMat.WoodStud;
      // Deterministic warm-lit panes (interior lamps) on a few sashes per side.
      const side = x > 0 ? 1 : 0;
      const fore = z > 0 ? 1 : 0;
      const upper = j > 40 ? 1 : 0;
      return (pane * 7 + side * 3 + fore * 5 + upper * 2) % 4 === 1 ? VoxelMat.GlassWarmLit : VoxelMat.GlassDark;
    });
    for (const k of [jamb, jamb + 8]) model.add(cells(22, 32, k, 23, 46, k + 1), VoxelMat.WoodStud);
    model.add(cells(22, 46, jamb, 23, 47, jamb + 9), VoxelMat.WoodStud);
  }
  model.add(cells(22, 15, 0, 23, 16, 42), VoxelMat.MetalBrass);
  model.add(cells(22, 30, 0, 23, 31, 42), VoxelMat.MetalBrass); // belt rail
  model.add(cells(22, 31, 0, 23, 32, 42), VoxelMat.CableCarVermilion); // window sill
  model.add(cells(22, 48, 0, 23, 49, 42), VoxelMat.MetalBrass);

  // Bulkhead partitions with a central doorway and a glazed light either side.
  model.add(cells(0, 14, 40, 22, 50, 42), (_x, y) => (cellIndex(y) < 30 ? VoxelMat.CableCarVermilion : VoxelMat.CableCarCream));
  model.subtract(cells(0, 14, 39, 8, 44, 43));
  model.add(cells(8, 14, 40, 10, 45, 43), VoxelMat.WoodPlank); // door jambs
  model.add(cells(0, 44, 40, 10, 46, 43), VoxelMat.WoodStud);
  model.subtract(cells(11, 30, 41, 19, 44, 42));
  model.paint(cells(11, 30, 40, 19, 44, 41), VoxelMat.GlassDark);
  for (const x of [10, 19]) model.add(cells(x, 29, 42, x + 1, 45, 43), VoxelMat.WoodStud);
  for (const y of [29, 44]) model.add(cells(10, y, 42, 20, y + 1, 43), VoxelMat.WoodStud);
  model.add(cells(12, 14, 0, 20, 22, 38), VoxelMat.WoodPlank); // longitudinal interior benches
}

/** Open end section: slatted benches, central spine, posts, grab poles, overhead rail and gong. */
function addOpenSection(model: ImplicitVoxelModel): void {
  // Outward-facing bench: seamed timber seat and backrest over iron brackets and a recessed apron.
  for (let x = 9; x < 21; x += 3) {
    model.add(cells(x, 22, 42, x + 2, 23, 86), x === 9 ? VoxelMat.WoodPlank : VoxelMat.WoodStud);
    model.add(cells(x + 2, 21, 42, x + 3, 22, 86), VoxelMat.WoodPlank);
  }
  for (const z of BENCH_SUPPORTS) model.add(cells(9, 21, z, 21, 22, z + 1), VoxelMat.WoodPlank);
  model.add(cells(9, 23, 42, 10, 33, 86), VoxelMat.WoodPlank);
  for (let y = 23; y < 33; y += 3) model.add(cells(10, y, 42, 11, y + 2, 86), VoxelMat.WoodStud);
  model.add(cells(11, 14, 42, 12, 22, 86), VoxelMat.CableCarVermilion);
  for (const z of BENCH_SUPPORTS) model.add(cells(18, 14, z, 20, 22, z + 1), VoxelMat.MetalGunmetal);
  // Spine wall, open above the backrests.
  model.add(cells(0, 14, 42, 2, 34, 86), (_x, y) => (cellIndex(y) >= 32 ? VoxelMat.CableCarVermilion : VoxelMat.WoodPlank));
  model.add(cells(0, 34, 64, 2, 54, 66), VoxelMat.WoodStud); // central roof post
  model.add(cells(0, 46, 42, 2, 48, 86), VoxelMat.WoodPlank);

  // Timber posts with brass shoes and capitals, joined by a header with stepped braces.
  for (const z of POSTS) {
    model.add(cells(20, 14, z, 22, 50, z + 2), VoxelMat.WoodStud);
    for (const y of [14, 42]) model.add(cells(20, y, z, 23, y + 1, z + 2), VoxelMat.MetalBrass);
  }
  model.add(cells(20, 14, 42, 22, 50, 44), VoxelMat.CableCarVermilion);
  model.add(cells(20, 14, 86, 22, 50, 87), VoxelMat.CableCarVermilion);
  model.add(cells(20, 48, 42, 22, 50, 87), VoxelMat.CableCarVermilion);
  model.add(cells(21, 47, 42, 23, 48, 87), VoxelMat.MetalBrass);
  for (const z of [44, ...POSTS.flatMap((p) => [p + 2, p]), 86]) {
    const along = z === 44 || POSTS.includes(z - 2) ? 1 : -1;
    for (let step = 0; step < 2; step++) {
      const k = along > 0 ? z + step : z - 1 - step;
      model.add(cells(20, 45 + step, k, 21, 48, k + 1), VoxelMat.WoodStud);
    }
  }
  // Steel grab poles standing on the running board, gripped by black clamps.
  for (const z of GRAB_POLES) {
    model.add(cells(22, 10, z, 23, 50, z + 1), (_x, y) => (cellIndex(y) === 29 || cellIndex(y) === 30 ? VoxelMat.DummyBlack : VoxelMat.SteelRail));
  }
  // Overhead brass grab rail.
  model.add(cells(18, 45, 42, 19, 46, 86), VoxelMat.MetalBrass);
  for (const z of [...POSTS, 43, 85]) model.add(cells(19, 45, z, 20, 46, z + 1), VoxelMat.MetalGunmetal);
  // Hanging gong bell over each grip station.
  model.add(quadrant(ellipsoidShape([0, 2.38, 3.55], [0.14, 0.15, 0.14])), VoxelMat.MetalBrass);
  model.add(cells(0, 49, 70, 1, 54, 72), VoxelMat.MetalGunmetal);
}

/** Bowed bulkheads: gilded dash, headlamp, divided arched windows, bumper beam and pilot. */
function addEndBulkheads(model: ImplicitVoxelModel): void {
  model.add(endFace(0, 14, 22, 50, -1, 2), (_x, y) => {
    const j = cellIndex(y);
    return j < 16 || j >= 30 ? VoxelMat.CableCarVermilion : VoxelMat.CableCarCream;
  });
  model.paint(endFace(20, 33, 22, 48, -1, 2), VoxelMat.CableCarVermilion);

  // Dash: inset gilt frame, mirrored ornament and a blank number plate.
  for (const y of [15, 29]) model.add(endFace(0, y, 20, y + 1, 1), VoxelMat.MetalBrass);
  model.add(endFace(19, 16, 20, 29, 1), VoxelMat.MetalBrass);
  // Enamel fields recessed into the ivory dashboard, with a raised pinstriped surround.
  model.subtract(endFace(8, 19, 17, 27, 0));
  model.paint(endFace(8, 19, 17, 27, -1), VoxelMat.CableCarVermilion);
  for (const y of [18, 27]) model.add(endFace(7, y, 18, y + 1, 0), VoxelMat.MetalBrass);
  for (const x of [7, 17]) model.add(endFace(x, 19, x + 1, 27, 0), VoxelMat.MetalBrass);
  model.add(endFace(0, 25, 5, 28, 1), (x, y) => (cellIndex(y) === 26 && cellIndex(x) < 4 ? VoxelMat.MetalGunmetal : VoxelMat.MetalBrass));

  // Headlamp: gunmetal can, brass bezel and a warm lens proud of the dash.
  const lampRadius = (i: number, j: number): number => Math.hypot(i + 0.5, j + 0.5 - 20);
  const lamp = (depth: number, thickness: number, radius: number): BoundedShape =>
    cellsWhere([0, 15, 83], [5, 25, 92], (i, j, k) => {
      const offset = k - (88 - endBow(i));
      return offset >= depth && offset < depth + thickness && lampRadius(i, j) <= radius;
    });
  model.add(lamp(1, 2, 4.2), VoxelMat.MetalGunmetal);
  model.add(lamp(3, 1, 3.8), (x, y) => {
    const distance = Math.hypot(x, y - 1);
    if (distance < 0.096) return VoxelMat.CybercabLightbarWarm;
    if (distance < 0.124) return VoxelMat.SteelRail;
    if (distance < 0.15) return VoxelMat.MetalGunmetal;
    return VoxelMat.MetalBrass;
  });

  model.add(endFace(0, 30, 22, 31, 1), VoxelMat.MetalBrass);
  model.add(endFace(0, 31, 22, 32, 1), VoxelMat.CableCarVermilion);

  // Three open lights with timber transoms. Sunlight passes through to the benches.
  const windows: Array<[number, number, number]> = [
    // [first glazed column, end column, muntin column]
    [0, 5, 1],
    [9, 16, 12],
  ];
  for (const [first, end, muntin] of windows) {
    model.subtract(endFace(first, 33, end, 47, -1, 2));
    model.add(endFace(first, 43, end, 44, -1, 2), VoxelMat.WoodStud);
    model.add(endFace(muntin, 44, muntin + 1, 47, -1, 2), VoxelMat.WoodStud);
    model.add(endFace(first, 32, end, 33, 1), VoxelMat.CableCarCream);
    model.add(endFace(end - 1, 45, end, 46, 0), VoxelMat.WoodStud);
    model.add(endFace(end, 33, end + 1, 47, 1), VoxelMat.WoodStud);
    if (first > 0) {
      model.add(endFace(first, 45, first + 1, 46, 0), VoxelMat.WoodStud);
      model.add(endFace(first - 1, 33, first, 47, 1), VoxelMat.WoodStud);
    }
    const jamb = first > 0 ? first - 1 : 0;
    model.add(endFace(jamb, 46, end + 1, 47, 1), VoxelMat.WoodStud);
    model.add(endFace(jamb, 33, end + 1, 34, 1), VoxelMat.WoodStud);
  }
  // Quarter-round sash corners, narrow varnished mullions and the brass sill flashing.
  for (const [first, end] of windows) {
    for (const x of [end - 1, ...(first === 0 ? [] : [first])]) {
      model.add(cells(x, 44.5, 88 - endBow(x), x + 1, 46, 89 - endBow(x)), VoxelMat.WoodPlank);
    }
    const face = 89 - endBow(end - 1);
    model.add(cells(first, 32, face, end, 32.5, face + 1.5), VoxelMat.MetalBrass);
    if (first > 0) model.add(cells(first - 0.5, 33, face + 1, first, 46, face + 1.5), VoxelMat.MetalBrass);
    model.add(cells(end, 33, face + 1, end + 0.5, 46, face + 1.5), VoxelMat.MetalBrass);
  }
  // Corner posts with brass capitals and a steel pole on each corner.
  model.add(endFace(20, 14, 22, 50, 1), VoxelMat.CableCarVermilion);
  for (const y of [14, 30, 48]) model.paint(endFace(20, y, 22, y + 1, 1), VoxelMat.MetalBrass);

  // Letterboard across the end, edged top and bottom, with a gilt panel.
  model.add(endFace(0, 50, 23, 54, -2, 3), VoxelMat.CableCarVermilion);
  for (const y of [50, 53]) model.add(endFace(0, y, 23, y + 1, 1), VoxelMat.MetalBrass);
  model.add(endFace(0, 51, 7, 53, 1), VoxelMat.MetalBrass);

  // Recessed route board with timber backing, fine gold fillet and cast corner grabs.
  model.add(cells(0, 50.5, 89, 14, 53.5, 90), VoxelMat.WoodPlank);
  model.add(cells(0, 51, 90, 13.5, 53, 90.5), VoxelMat.DummyBlack);
  for (const y of [50.5, 53]) model.add(cells(0, y, 90, 14, y + 0.5, 91), VoxelMat.MetalBrass);
  model.add(cells(22.5, 15, 86, 23, 48, 86.5), VoxelMat.MetalBrass);
  for (const y of [15, 46.5]) model.add(cells(21, y, 86, 23, y + 1.5, 87), VoxelMat.MetalBrass);

  // Heavy timber bumper, coupler and the pale pilot slung beneath it.
  model.add(cells(0, 9, 86, 22, 14, 92), VoxelMat.DummyBlack);
  for (const x of [5, 13, 20]) model.paint(cells(x, 11, 91, x + 1, 12, 92), VoxelMat.MetalGunmetal);
  model.add(cells(0, 10, 90, 3, 12, 92), VoxelMat.MetalGunmetal);
  model.add(cells(0, 3, 88, 15, 9, 91), VoxelMat.Sidewalk);
  for (let x = 2; x < 15; x += 2) model.add(cells(x, 4, 91, x + 0.5, 9, 91.5), VoxelMat.MetalGunmetal);
  model.add(cells(0, 3, 88, 15, 4, 91), VoxelMat.MetalGunmetal);
  model.paint(cells(0, 5, 90, 2, 7, 91), VoxelMat.DummyBlack);
}

/** Letterboard, crowned timber deck, glazed clerestory, signal bell and marker lamps. */
function addRoof(model: ImplicitVoxelModel): void {
  model.add(cells(20, 50, 0, 23, 54, 86), VoxelMat.CableCarVermilion);
  for (const y of [50, 53]) model.add(cells(23, y, 0, 24, y + 1, 86), VoxelMat.MetalBrass);
  model.add(cells(23, 51, 0, 24, 53, 14), VoxelMat.MetalBrass);

  /** One roof course ending `end` cells from mid-car (less the bow), with a contrasting rim. */
  const course = (y: number, halfWidth: number, end: number, rim: number): void => {
    model.add(cellsWhere([0, y, 0], [halfWidth, y + 1, end], (i, _j, k) => k < end - endBow(i)), (x, _y, z) => {
      const i = cellIndex(x), k = cellIndex(z);
      if (i === halfWidth - 1 || k >= end - 1 - endBow(i)) return rim;
      return i % 4 === 3 ? VoxelMat.WoodPlank : VoxelMat.WoodStud;
    });
  };
  course(54, 24, 91, VoxelMat.CableCarVermilion);
  course(55, 23, 90, VoxelMat.MetalBrass);
  course(56, 20, 87, VoxelMat.CableCarVermilion);

  // Clerestory monitor: open the deck crown, then raise glazed side and end walls on it.
  model.subtract(cells(0, 56, 0, 14, 57, 70));
  const wall = (_x: number, y: number): number => (cellIndex(y) === 59 ? VoxelMat.WoodStud : VoxelMat.CableCarVermilion);
  model.add(cells(12, 56, 0, 14, 60, 70), wall);
  model.add(cells(0, 56, 68, 14, 60, 70), wall);
  for (let z = 1; z < 64; z += 9) model.paint(cells(13, 57, z, 14, 59, z + 7), VoxelMat.GlassDark);
  model.paint(cells(2, 57, 69, 11, 59, 70), VoxelMat.GlassDark);

  model.add(cellsWhere([0, 60, 0], [16, 61, 74], (i, _j, k) => k < 74 - Math.max(0, i - 11)), (x, _y, z) => {
    const i = cellIndex(x), k = cellIndex(z);
    if (i === 15 || k >= 73 - Math.max(0, i - 11)) return VoxelMat.CableCarVermilion;
    return i % 4 === 3 ? VoxelMat.WoodPlank : VoxelMat.WoodStud;
  });
  model.add(cells(0, 61, 0, 9, 62, 56), (x) => (cellIndex(x) === 8 ? VoxelMat.MetalBrass : VoxelMat.WoodPlank));
  // Cast bell above the clerestory, flared skirt on a dark stanchion.
  model.paint(cells(0, 60, 67, 4, 61, 74), VoxelMat.MetalBrass);
  model.add(cells(0, 61, 69, 1, 66, 71), VoxelMat.MetalGunmetal);
  for (let j = 62; j <= 65; j++) {
    const radius = [3.9, 2.8, 2.4, 1.6][j - 62] * CELL;
    model.add(quadrant(shapeFromPredicate([0, j * CELL, 66 * CELL], [4 * CELL, (j + 1) * CELL, 74 * CELL],
      (x, _y, z) => Math.hypot(x, z - 70 * CELL) < radius)), VoxelMat.MetalBrass);
  }
  model.add(cells(0, 66, 69, 1, 67, 71), VoxelMat.MetalGunmetal);
  // Red marker lamps at the roof corners.
  model.add(cells(19, 56, 83, 21, 57, 85), VoxelMat.MetalBrass);
  model.add(cells(19, 57, 83, 21, 58, 85), VoxelMat.CableCarVermilion);
}

export function buildCableCarVolume(): { volume: VoxelVolume; pivot: Vec3 } {
  const model = new ImplicitVoxelModel();
  addTrucks(model);
  addUnderframe(model);
  addCabin(model);
  addOpenSection(model);
  addEndBulkheads(model);
  addRoof(model);
  const placed = model.rasterize({ voxelSizeM: CABLE_CAR_VOXEL_SIZE_M, latticeAnchorM: [0, 0, 0] });
  return { volume: placed.volume, pivot: metresToLocalVoxel(placed, [0, 0, 0]) };
}
