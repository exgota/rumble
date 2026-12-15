import { primeArchitecturalDetails } from './architectural_detail';
import { bellHall } from './city_bell';
import { block, gate, tank } from './city_blocks';
import { CityBuilder, brick, trim } from './city_construction';
import { type SanFranciscoCityLayout } from './city_layout';
import { dressUrbanCohesion } from './fine_urban_cohesion';
import { buildExchangeStreets, dressExchangeStreets } from './city_streets';
import { landGardenBridge, library, lowerHall, studio } from './city_studio';
import { parcels, point, street } from './city_survey';
import { paints, victorian } from './city_victorian';
import { cannery, crossings, piers } from './city_waterfront';

export function buildSanFranciscoVoxelWorld(seed: number) {
  const started = performance.now();
  const builder = new CityBuilder();
  const { world } = builder;
  buildExchangeStreets(builder);
  for (const lot of parcels) {
    switch (lot.purpose) {
      case 'victorian':
        victorian(builder, lot);
        break;
      case 'bell':
        bellHall(builder);
        break;
      case 'gate':
        gate(builder, lot);
        break;
      case 'library':
        library(builder, lot);
        break;
      case 'studio':
        studio(builder, lot);
        break;
      case 'cannery':
        cannery(builder, lot);
        break;
      default:
        block(builder, lot);
    }
  }
  tank(builder);
  piers(builder);
  crossings(builder);
  // Cut the access stairs through both ground slabs after construction.
  lowerHall(builder);
  landGardenBridge(builder);
  dressExchangeStreets(builder, seed);
  dressUrbanCohesion(builder, seed);
  world.compact();
  primeArchitecturalDetails(world);
  const pose = (x: number, z: number, yawRad = 0) => ({ position: point(x, street(x), z), yawRad });
  const layout: SanFranciscoCityLayout = {
    seed,
    buildMs: Math.round(performance.now() - started),
    solidVoxelCount: world.solidVoxelCount,
    chunkCount: world.allocatedChunkCount,
    houses: parcels.map((lot) => ({
      id: lot.id,
      style: lot.purpose === 'victorian' ? 'queen_anne' : 'commercial',
      street: 'cross',
      min: point(lot.x, Math.min(lot.base, street(lot.east)), lot.z),
      max: point(lot.east, Math.max(lot.peak, lot.roof + 1.4), lot.south),
      facadeNormal: [0, 0, 1],
      floorTopY: Array.from({ length: lot.floors + 1 }, (_, level) => lot.base + level * 4),
      storeyHeightM: 4,
      plaster: paints[lot.id] ?? brick,
      trim,
    })),
    transamerica: { baseCenter: point(96, 5.2, 88), baseSizeM: 28, heightM: 35.6 },
    placements: {
      cybercabsParked: [pose(68, 18), pose(132, 61, Math.PI / 2)],
      cybercabsDriving: [pose(77.2, 91), pose(120, 49, Math.PI)],
      cableCars: [pose(31, 112, -Math.PI / 2)],
      dummies: [pose(35, 73), pose(59, 94), pose(110, 60), pose(150, 90)],
    },
    overheadWires: [],
    cameraAnchors: {
      upperCaliforniaEstablishing: { position: point(9, 16, 64), target: point(96, 10, 88), fovDeg: 65 },
      plazaWaterfrontWide: { position: point(192, 36, 159), target: point(115, 8, 86), fovDeg: 56 },
      heroShowcase: { position: point(156, 7, 112), target: point(154, 4, 90), fovDeg: 52 },
    },
    heroShowcaseArea: { center: point(154, 3, 90), halfExtents: [4, 8] },
  };
  return { world, layout };
}
