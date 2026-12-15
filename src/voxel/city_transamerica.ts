/**
 * Micro-voxel Transamerica Pyramid: a tapered precast quartz shell (3 cells thick) with a regular
 * window grid (rows every 3.6 m), two vertical wings on the +/-X faces rising to ~4/5 of the
 * height, a slender spire, a sloped colonnade at the base and interior floor slabs every 14.4 m.
 *
 * Proportions follow the planning drawing in research/references/cybercab_and_sf: square base,
 * wings spanning about half the base width at their tops, central taper visible above them.
 */
import { VoxelMat, type Vec3 } from '../shared/v4_protocol';
import { CityContext, centreX, centreZ, edgeI, edgeK, lowerY, mm } from './city_grid';

export interface TransamericaResult {
  baseCenter: Vec3;
  baseSizeM: number;
  heightM: number;
}

const HALF_BASE_M = 9.7;
/** Height at which the linear taper would reach zero (the spire tip sits just below). */
const TAPER_APEX_M = 94;
const HEIGHT_M = 92;
const WING_TOP_M = 73.6;
const WING_OUTER_M = 4.85;
const WING_HALF_WIDTH_M = 1.5;
const SHELL_M = 0.6;
const COLONNADE_TOP_M = 8;
const SPIRE_START_M = 69;
const FLOOR_ROW_CELLS = 18; // 3.6 m window rows
const SLAB_EVERY_CELLS = 72; // 14.4 m

const halfWidthAt = (y: number): number => HALF_BASE_M * (1 - y / TAPER_APEX_M);

const insideBody = (dx: number, dz: number, y: number): boolean => {
  if (y < 0 || y > HEIGHT_M) return false;
  return Math.max(Math.abs(dx), Math.abs(dz)) <= halfWidthAt(y);
};

const insideWing = (dx: number, dz: number, y: number): boolean =>
  y >= 0 && y <= WING_TOP_M && Math.abs(dz) <= WING_HALF_WIDTH_M && Math.abs(dx) <= WING_OUTER_M;

const insideTower = (dx: number, dz: number, y: number): boolean => insideBody(dx, dz, y) || insideWing(dx, dz, y);

export function buildTransamericaPyramid(ctx: CityContext, cx: number, cz: number): TransamericaResult {
  const { world } = ctx;
  const groundJ = ctx.terrain.ground(edgeK(cz));
  const baseY = lowerY(groundJ);
  const topCells = Math.round(HEIGHT_M * 5);
  const reach = HALF_BASE_M + 2;
  const i0 = edgeI(cx - reach);
  const i1 = edgeI(cx + reach);
  const k0 = edgeK(cz - reach);
  const k1 = edgeK(cz + reach);
  let topJ = groundJ;
  for (let jr = 0; jr < topCells; jr++) {
    const j = groundJ + jr;
    const y = (jr + 0.5) * 0.2;
    const hw = halfWidthAt(y);
    const colonnade = y < COLONNADE_TOP_M;
    const flare = colonnade ? 1.6 * (1 - y / COLONNADE_TOP_M) : 0;
    const extent = Math.max(hw + flare, y <= WING_TOP_M ? WING_OUTER_M : 0) + 0.2;
    const windowRow = jr % FLOOR_ROW_CELLS >= 7 && jr % FLOOR_ROW_CELLS < 15;
    const slabRow = jr > 40 && jr % SLAB_EVERY_CELLS === 0 && y < SPIRE_START_M;
    for (let k = k0; k < k1; k++) {
      const dz = centreZ(k) - cz;
      if (Math.abs(dz) > extent) continue;
      for (let i = i0; i < i1; i++) {
        const dx = centreX(i) - cx;
        if (Math.abs(dx) > extent) continue;
        const m = Math.max(Math.abs(dx), Math.abs(dz));
        const along = Math.abs(dx) >= Math.abs(dz) ? dz : dx;
        let mat: number = VoxelMat.Air;
        if (colonnade) {
          // Recessed lobby curtain wall behind a ring of sloped precast columns.
          if (m <= hw - 1.8) mat = jr === 0 ? VoxelMat.TransamericaStone : VoxelMat.Air;
          else if (m <= hw - 1.2) mat = jr % 10 === 9 || Math.round(along * 5) % 6 === 0 ? VoxelMat.TransamericaStone : VoxelMat.TransamericaGlass;
          else if (m <= hw + flare) {
            const phase = (((along + 30) % 2.4) + 2.4) % 2.4;
            if (phase < 0.6 || y > COLONNADE_TOP_M - 0.8) mat = VoxelMat.TransamericaStone;
          }
        } else {
          if (!insideTower(dx, dz, y)) continue;
          const t = SHELL_M;
          const shell =
            !insideTower(dx + t, dz, y) || !insideTower(dx - t, dz, y) || !insideTower(dx, dz + t, y) || !insideTower(dx, dz - t, y) || !insideTower(dx, dz, y + t);
          if (shell) {
            const outer =
              !insideTower(dx + 0.2, dz, y) || !insideTower(dx - 0.2, dz, y) || !insideTower(dx, dz + 0.2, y) || !insideTower(dx, dz - 0.2, y);
            mat = VoxelMat.TransamericaStone;
            if (outer && windowRow && y < SPIRE_START_M) {
              const wing = insideWing(dx, dz, y) && !insideBody(dx, dz, y);
              if (wing) {
                if (Math.abs(dz) < 0.3 && Math.abs(dx) > WING_OUTER_M - 0.3) mat = VoxelMat.TransamericaGlass;
              } else {
                const cell = Math.round(along * 5);
                if (((cell % 4) + 4) % 4 !== 0) mat = VoxelMat.TransamericaGlass;
              }
            }
            if (outer && y >= SPIRE_START_M && jr % 10 === 0) mat = VoxelMat.TransamericaGlass;
          } else if (slabRow) mat = VoxelMat.TransamericaStone;
        }
        if (mat !== VoxelMat.Air) {
          world.set(i, j, k, mat);
          if (j >= topJ) topJ = j + 1;
        }
      }
    }
  }
  const baseCells = 2 * Math.round(HALF_BASE_M * 5 - 0.5) + 2;
  return { baseCenter: [cx, mm(baseY), cz], baseSizeM: mm(baseCells * 0.2), heightM: mm(lowerY(topJ) - baseY) };
}
