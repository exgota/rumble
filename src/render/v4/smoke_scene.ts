/** Renderer smoke-test scene over the synthetic test world. */
import type { ProofScene } from './proof_entry';
import type { RumbleV4Renderer } from './renderer';
import { buildSmokeTestWorld } from './test_world';

export function createSmokeScene(renderer: RumbleV4Renderer): ProofScene {
  const world = buildSmokeTestWorld();
  renderer.setWorld(world);
  return {
    info: { voxels: world.solidVoxelCount },
    shots: [
      {
        name: 'smoke_golden',
        title: 'Smoke test golden hour',
        prepare(r) {
          r.clearExplosions();
          r.setWeatherPhase(0.85);
          r.setCamera([1.5, 9.5, 36], [0, 6, -20], 62);
        },
      },
      {
        name: 'smoke_control',
        title: 'Smoke test control',
        prepare(r) {
          r.setWeatherPhase(0);
          r.setCamera([1.5, 9.5, 36], [0, 6, -20], 62);
        },
      },
      {
        name: 'smoke_crater',
        title: 'Smoke test crater',
        prepare(r) {
          r.setWeatherPhase(0.85);
          r.blast({ kind: 'sphere', center: [-10.6, 9.5, 24.5], radiusM: 1.8, strength: 1.2, seed: 11, exposeStuds: true }, { fireball: false });
          r.simulate(3);
          r.spawnDust([-9.5, 9.0, 24.5], 3.0, { seed: 5, density: 0.12 });
          r.setCamera([-2, 9.5, 28], [-10.6, 9.0, 24.5], 62);
        },
      },
    ],
    perfCamera(r: RumbleV4Renderer, t: number) {
      r.setCamera([1.5 + Math.sin(t) * 2, 9.5, 36 - t * 2], [0, 6, -20], 62);
    },
  };
}
