/**
 * Compact synthetic micro-voxel scene for renderer smoke tests (independent of the SF generator):
 * a sloped street with rails and puddles, two stud-framed plaster houses with lit windows, and a
 * tapered tower. Used by proof.html?scene=smoke.
 */
import { VoxelMat } from '../../shared/v4_protocol';
import { Sculptor } from '../../voxel/sculpt';
import { VoxelWorld } from '../../voxel/world';
import { hash3 } from '../../voxel/noise';

export function buildSmokeTestWorld(): VoxelWorld {
  const world = new VoxelWorld();
  const s = new Sculptor(world);
  const [x0, , z0] = VoxelWorld.toVoxel(-40, 0, -60);
  const [x1, , z1] = VoxelWorld.toVoxel(40, 0, 40);
  const groundJ = (k: number): number => VoxelWorld.voxelY(2 + Math.max(0, (k - z0) * 0.2 - 30) * 0.12);
  for (let k = z0; k < z1; k++) {
    const top = groundJ(k);
    for (let i = x0; i < x1; i++) {
      const x = -96 + (i + 0.5) * 0.2;
      const curb = Math.abs(x) > 7 ? 1 : 0;
      for (let j = top - 4; j <= top + curb; j++) {
        let m: number = j < top ? VoxelMat.Sidewalk : curb ? VoxelMat.Sidewalk : VoxelMat.Asphalt;
        if (!curb && j === top) {
          const ax = Math.abs(x);
          if (Math.abs(ax - 1.2) < 0.1 || Math.abs(ax - 2.2) < 0.1) m = VoxelMat.SteelRail;
          else if (hash3(i >> 3, 0, k >> 3, 5) < 0.3) m = VoxelMat.WetAsphalt;
        }
        world.set(i, j, k, m);
      }
    }
  }
  // Two houses on the left/right with plaster / stud / interior skins.
  const house = (xMin: number, zMin: number, plaster: number) => {
    const [hi0, , hk0] = VoxelWorld.toVoxel(xMin, 0, zMin);
    const hj0 = groundJ(hk0 + 19) + 2;
    const w = 38;
    const d = 50;
    const h = 52;
    for (let j = hj0; j < hj0 + h; j++)
      for (let k = hk0; k < hk0 + w; k++)
        for (let i = hi0; i < hi0 + d; i++) {
          const edgeI = i === hi0 || i === hi0 + d - 1;
          const edgeK = k === hk0 || k === hk0 + w - 1;
          const studI = i === hi0 + 1 || i === hi0 + d - 2;
          const studK = k === hk0 + 1 || k === hk0 + w - 2;
          const skinI = i === hi0 + 2 || i === hi0 + d - 3;
          const skinK = k === hk0 + 2 || k === hk0 + w - 3;
          const floor = (j - hj0) % 17 === 0;
          let m = 0;
          if (edgeI || edgeK) m = plaster;
          else if (studI || studK) m = (k + i) % 2 === 0 ? VoxelMat.WoodStud : 0;
          else if (skinI || skinK) m = VoxelMat.PlasterCream;
          else if (floor) m = VoxelMat.WoodPlank;
          if (m) world.set(i, j, k, m);
        }
    // windows on the street-facing wall
    const faceI = xMin < 0 ? hi0 + d - 1 : hi0;
    for (let f = 0; f < 3; f++)
      for (const wk of [6, 16, 26]) {
        for (let j = hj0 + 4 + f * 17; j < hj0 + 14 + f * 17; j++)
          for (let k = hk0 + wk; k < hk0 + wk + 5; k++)
            for (let t = 0; t < 3; t++) {
              const ii = xMin < 0 ? faceI - t : faceI + t;
              world.set(ii, j, k, t === 0 ? 0 : t === 1 ? ((f + wk) % 3 === 0 ? VoxelMat.GlassWarmLit : VoxelMat.GlassDark) : 0);
            }
      }
    s.box(hi0 - 1, hj0 + h, hk0 - 1, hi0 + d + 1, hj0 + h + 2, hk0 + w + 1, VoxelMat.RoofSlate);
  };
  house(-20.4, 20, VoxelMat.PlasterMint);
  house(-20.4, 27.6, VoxelMat.PlasterCoral);
  house(10.4, 20, VoxelMat.PlasterOchre);
  house(10.4, 27.6, VoxelMat.PlasterTerracotta);
  // Tapered tower
  const [ti, , tk] = VoxelWorld.toVoxel(-12, 0, -40);
  const tj0 = groundJ(tk);
  for (let j = 0; j < 300; j++) {
    const half = Math.max(2, Math.round(40 * (1 - j / 300)));
    for (let k = tk - half; k <= tk + half; k++)
      for (let i = ti - half; i <= ti + half; i++) {
        const edge = Math.abs(i - ti) >= half - 1 || Math.abs(k - tk) >= half - 1;
        if (edge) world.set(i, tj0 + j, k, (j % 9 < 2 || (i + k) % 3 === 0) ? VoxelMat.TransamericaStone : VoxelMat.TransamericaGlass);
      }
  }
  return world;
}
