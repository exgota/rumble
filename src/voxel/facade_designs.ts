/**
 * The eight upper California St fronts, composed one by one after visdev_1: brick with cream stone,
 * cream and ochre clapboard, sage green with cream mouldings, and terracotta.
 *
 * Positions are fine cells along the frontage (15 per metre), u = 0 at the downhill lot edge. The
 * entrances sit uphill and the garages downhill under the bays, so the stairs stay short.
 */
import { VoxelMat } from '../shared/v4_protocol';
import type { FacadePalette, Hood } from './facade_elements';

export type FloorIndex = 0 | 1 | 2;

export interface BayDesign {
  u0: number;
  width: number;
  firstFloor: FloorIndex;
  lastFloor: FloorIndex;
}

export interface WindowDesign {
  floor: FloorIndex;
  centre: number;
  pair?: boolean;
  hood: Hood;
}

export interface FrontDesign {
  palette: FacadePalette;
  bays: readonly BayDesign[];
  windows: readonly WindowDesign[];
  entrance: { centre: number; style: 'arch' | 'portico'; cusped?: boolean };
  garage?: readonly [number, number];
  vents: readonly number[];
  /** Carved swags across the frieze instead of framed panels. */
  garland?: boolean;
  /** Cells between cornice brackets; `paired` doubles each one. */
  brackets: { spacing: number; paired?: boolean };
  /** Pediment standing above the cornice, centred on u. */
  crest?: { centre: number; halfWidth: number };
}

const BRICK: FacadePalette = {
  wall: VoxelMat.BrickWarm,
  wallVariation: VoxelMat.BrickRed,
  coursing: 'brick',
  trim: VoxelMat.PlasterCream,
  sash: VoxelMat.WoodTrim,
  panel: VoxelMat.BrickRed,
  frieze: VoxelMat.BrickWarm,
  base: VoxelMat.BrickRed,
  baseVariation: VoxelMat.BrickWarm,
  door: VoxelMat.WoodPlank,
  doorPanel: VoxelMat.WoodStud,
};

const OCHRE: FacadePalette = {
  wall: VoxelMat.PlasterOchre,
  wallVariation: VoxelMat.PlasterOchre,
  coursing: 'clapboard',
  trim: VoxelMat.PlasterCream,
  sash: VoxelMat.WoodTrim,
  panel: VoxelMat.PlasterOchre,
  frieze: VoxelMat.PlasterOchre,
  base: VoxelMat.Sidewalk,
  baseVariation: VoxelMat.TransamericaStone,
  door: VoxelMat.WoodPlank,
  doorPanel: VoxelMat.WoodStud,
};

const CREAM: FacadePalette = {
  wall: VoxelMat.PlasterCream,
  wallVariation: VoxelMat.PlasterCream,
  coursing: 'clapboard',
  trim: VoxelMat.WoodTrim,
  sash: VoxelMat.WoodTrim,
  panel: VoxelMat.PlasterOchre,
  frieze: VoxelMat.PlasterCream,
  base: VoxelMat.BrickWarm,
  baseVariation: VoxelMat.BrickRed,
  door: VoxelMat.PlasterSlate,
  doorPanel: VoxelMat.WoodTrim,
};

const SAGE: FacadePalette = {
  wall: VoxelMat.PlasterMint,
  wallVariation: VoxelMat.PlasterMint,
  coursing: 'clapboard',
  trim: VoxelMat.PlasterCream,
  sash: VoxelMat.WoodTrim,
  panel: VoxelMat.PlasterMint,
  frieze: VoxelMat.PlasterMint,
  base: VoxelMat.BrickWarm,
  baseVariation: VoxelMat.PlasterTerracotta,
  door: VoxelMat.PlasterMint,
  doorPanel: VoxelMat.PlasterSlate,
};

const TERRACOTTA: FacadePalette = {
  wall: VoxelMat.PlasterTerracotta,
  wallVariation: VoxelMat.BrickWarm,
  coursing: 'brick',
  trim: VoxelMat.PlasterCream,
  sash: VoxelMat.WoodTrim,
  panel: VoxelMat.PlasterTerracotta,
  frieze: VoxelMat.PlasterTerracotta,
  base: VoxelMat.BrickRed,
  baseVariation: VoxelMat.BrickWarm,
  door: VoxelMat.WoodPlank,
  doorPanel: VoxelMat.WoodStud,
};

/** Keyed by facing side (-1: lots west of the street) and the lot's downhill edge in metres. */
const DESIGNS: ReadonlyMap<string, FrontDesign> = new Map<string, FrontDesign>([
  // West side, downhill to uphill.
  ['-1:44', {
    palette: CREAM,
    bays: [
      { u0: 5, width: 50, firstFloor: 0, lastFloor: 2 },
      { u0: 62, width: 50, firstFloor: 0, lastFloor: 2 },
    ],
    windows: [
      { floor: 1, centre: 136, hood: 'pediment' },
      { floor: 2, centre: 136, hood: 'cornice' },
    ],
    entrance: { centre: 136, style: 'portico' },
    garage: [14, 46],
    vents: [70, 92],
    brackets: { spacing: 10 },
    crest: { centre: 136, halfWidth: 19 },
  }],
  ['-1:54.6', {
    palette: OCHRE,
    bays: [
      { u0: 4, width: 52, firstFloor: 1, lastFloor: 2 },
      { u0: 59, width: 52, firstFloor: 1, lastFloor: 2 },
    ],
    windows: [{ floor: 0, centre: 34, pair: true, hood: 'cornice' }],
    entrance: { centre: 84, style: 'arch' },
    vents: [12, 46],
    brackets: { spacing: 12, paired: true },
  }],
  ['-1:62.2', {
    palette: BRICK,
    bays: [{ u0: 4, width: 54, firstFloor: 0, lastFloor: 2 }],
    windows: [
      { floor: 1, centre: 84, pair: true, hood: 'cornice' },
      { floor: 2, centre: 84, pair: true, hood: 'cornice' },
    ],
    entrance: { centre: 84, style: 'portico' },
    garage: [10, 46],
    vents: [],
    brackets: { spacing: 9 },
  }],
  ['-1:69.8', {
    palette: TERRACOTTA,
    bays: [{ u0: 4, width: 62, firstFloor: 0, lastFloor: 1 }],
    windows: [
      { floor: 2, centre: 22, hood: 'pediment' },
      { floor: 2, centre: 48, hood: 'pediment' },
      { floor: 1, centre: 88, pair: true, hood: 'cornice' },
      { floor: 2, centre: 88, pair: true, hood: 'cornice' },
    ],
    entrance: { centre: 88, style: 'arch' },
    garage: [12, 50],
    vents: [],
    brackets: { spacing: 11, paired: true },
  }],
  // East side, downhill to uphill.
  ['1:44', {
    palette: TERRACOTTA,
    bays: [
      { u0: 5, width: 50, firstFloor: 0, lastFloor: 2 },
      { u0: 62, width: 50, firstFloor: 1, lastFloor: 2 },
    ],
    windows: [
      { floor: 0, centre: 87, pair: true, hood: 'cornice' },
      { floor: 1, centre: 136, hood: 'cornice' },
      { floor: 2, centre: 136, hood: 'cornice' },
    ],
    entrance: { centre: 136, style: 'arch' },
    garage: [14, 46],
    vents: [66, 100],
    brackets: { spacing: 10, paired: false },
  }],
  ['1:54.6', {
    palette: SAGE,
    bays: [
      { u0: 3, width: 52, firstFloor: 0, lastFloor: 2 },
      { u0: 58, width: 52, firstFloor: 1, lastFloor: 2 },
    ],
    windows: [],
    entrance: { centre: 84, style: 'arch', cusped: true },
    garage: [11, 45],
    vents: [],
    garland: true,
    brackets: { spacing: 9 },
  }],
  ['1:62.2', {
    palette: OCHRE,
    bays: [{ u0: 6, width: 64, firstFloor: 0, lastFloor: 2 }],
    windows: [
      { floor: 1, centre: 91, hood: 'pediment' },
      { floor: 2, centre: 91, hood: 'pediment' },
    ],
    entrance: { centre: 91, style: 'portico' },
    garage: [18, 56],
    vents: [],
    garland: true,
    brackets: { spacing: 12, paired: true },
    crest: { centre: 91, halfWidth: 18 },
  }],
  ['1:69.8', {
    palette: CREAM,
    bays: [{ u0: 5, width: 50, firstFloor: 0, lastFloor: 2 }],
    windows: [
      { floor: 1, centre: 84, pair: true, hood: 'cornice' },
      { floor: 2, centre: 84, pair: true, hood: 'pediment' },
    ],
    entrance: { centre: 84, style: 'arch' },
    garage: [12, 46],
    vents: [],
    brackets: { spacing: 10 },
  }],
]);

export function frontDesign(side: 1 | -1, zMin: number): FrontDesign | undefined {
  return DESIGNS.get(`${side}:${zMin}`);
}
