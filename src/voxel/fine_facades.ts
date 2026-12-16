import { VoxelVolume } from './sculpt';
import { brass, glass, iron, oak, red, smoked, tile, trim, walnut, warm, type CityBuilder } from './city_construction';
import { point, type Parcel } from './city_survey';

/** Rise of the pediment over the cornice line, in cells, at cell `u` of the 114-cell front. */
export const pedimentRiseCells = (u: number): number => Math.round(22 * (1 - Math.abs(56.5 - u) / 57));

/** A 25-foot front. The glass, muntins, projecting sill, pilasters, brackets and
 * painted frieze occupy separate cells. The room floor continues inside the bay. */
export function paintedFront(b: CityBuilder, lot: Parcel, body: number, accent: number) {
  const { x, south, base, floors, id } = lot;
  const volume = new VoxelVolume(114, floors * 60 + 24, 30, 1 / 15);
  const box = (a: number, y: number, d: number, end: number, top: number, front: number, m: number) => {
    for (let k = d; k < front; k++) for (let j = y; j < top; j++) for (let i = a; i < end; i++) volume.setVoxel(i, j, k, m);
  };
  const mirror = id % 4 === 1;
  const bayCenter = mirror ? 73 : 41,
    door = mirror ? 22 : 92;
  const projection = (u: number) => Math.max(0, Math.min(id % 3 === 0 ? 15 : 17, 32 - Math.abs(u - bayCenter)));
  for (let floor = 0; floor < floors; floor++) {
    const y = floor * 60;
    for (let u = 0; u < 114; u++) {
      const offset = u - bayCenter,
        p = 6 + projection(u);
      const sash = Math.abs(offset) < 29 && Math.abs(offset) !== 15;
      const entrance = Math.abs(u - door) < 13;
      for (let h = 0; h < 60; h++) {
        let face = p,
          color = body,
          depth = 4;
        if (h < 4 || h > 53) {
          face += 2;
          color = h === 2 || h === 55 ? accent : trim;
        } else if (h % 4 === 0) face++;
        if (sash || (floor > 0 && entrance)) {
          if (h >= 12 && h <= 45) {
            const border = entrance ? Math.abs(u - door) : Math.abs(offset);
            const frame = entrance ? border >= 11 : border >= 27 || Math.abs(border - 15) < 2;
            const mullion = entrance ? border === 0 : border === 0 || border === 22;
            const rail = h <= 13 || h >= 44 || h === 30 || h === 39;
            if (frame || mullion || rail) {
              color = trim;
              face += frame ? 2 : 1;
            } else {
              color = (u + floor + id) % 19 === 0 && h >= 40 ? warm : id % 2 ? glass : smoked;
              face--;
              depth = 2;
            }
          }
          if (h === 10 || h === 11 || h === 46 || h === 48) {
            color = trim;
            face += 4;
          }
          if (h >= 6 && h < 10 && Math.abs(offset) % 10 < 7) color = accent;
          if (h >= 49 && h < 54 && u % 6 < 2) {
            color = trim;
            face += 3;
          }
        }
        if (entrance && !floor) {
          if (Math.abs(u - door) <= 11 && h < 38) continue;
          color = h >= 39 && h <= 45 ? warm : trim;
          if (h === 38 || h === 46) face += 2;
        }
        if (Math.abs(u - door) === 13 || u < 4 || u >= 110 || Math.abs(offset) === 30) {
          color = h % 12 === 1 ? accent : trim;
          face += 2;
        }
        box(u, y + h, Math.max(0, p - depth - 1), u + 1, y + h + 1, face, color);
      }
      if (projection(u) > 0) {
        box(u, y, 0, u + 1, y + 2, p, oak);
        box(u, y + 57, 0, u + 1, y + 60, p, trim);
      }
    }
    for (const u of [1, 10, 22, 34, 46, 58, 70, 82, 94, 106]) {
      const p = projection(u) + 6;
      box(u, y + 51, p - 2, u + 3, y + 57, p + 4, trim);
      box(u, y + 54, p + 3, u + 3, y + 56, p + 5, accent);
    }
  }
  const cornice = floors * 60;
  for (let u = 0; u < 114; u++) {
    const top = cornice + pedimentRiseCells(u);
    box(u, cornice, 0, u + 1, top + 1, 7, body);
    box(u, top - 2, 0, u + 1, top + 2, 10, trim);
    box(u, top + 1, 0, u + 1, top + 2, 12, tile);
  }
  for (let j = -6; j <= 6; j++)
    for (let i = -6; i <= 6; i++) {
      const radius = Math.hypot(i, j);
      if (radius <= 6) box(56 + i, cornice + 9 + j, 7, 57 + i, cornice + 10 + j, 9, radius >= 4 ? trim : i * j === 0 ? brass : glass);
    }
  box(door - 15, 46, 3, door + 16, 49, 25, accent);
  for (const side of [-14, 14]) {
    box(door + side - 1, 0, 17, door + side + 2, 48, 20, trim);
    box(door + side - 2, 0, 16, door + side + 3, 12, 21, walnut);
  }
  box(door - 12, 0, 0, door + 12, 1, 21, oak);
  box(door - 14, 38, 2, door + 14, 39, 8, red);
  if (mirror) box(door + 10, 20, 6, door + 12, 25, 9, iron);
  b.world.architecturalDetails.push({ kind: 'facade', houseId: id, origin: point(x, base, south - 2), volume });
}
