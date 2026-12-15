import { financialDistrict } from '../../voxel/city_data/financial_district';

// Surrounding city outside the simulation boundary. These massing models use
// the same camera, depth, sun and air as the destructible neighbourhood.
// The game compresses tower height and keeps the approach to the bay open.
export function buildDistantDistrict(): Float32Array<ArrayBuffer> {
  const vertices: number[] = [];
  function block(x: number, z: number, width: number, depth: number, height: number, tint: number) {
    const x0 = x - width * 0.5, x1 = x + width * 0.5;
    const z0 = z - depth * 0.5, z1 = z + depth * 0.5;
    const corners = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
    for (let face = 0; face < 4; face++) {
      const a = corners[face], b = corners[(face + 1) % 4];
      const nx = Math.sign(b[1] - a[1]), nz = Math.sign(a[0] - b[0]);
      for (const id of [0, 2, 1, 1, 2, 3]) {
        const [px, pz] = id & 1 ? b : a;
        vertices.push(px, id >= 2 ? height : -1.2, pz, tint, nx, 0, nz, height);
      }
    }
    for (const index of [0, 3, 2, 0, 2, 1]) {
      vertices.push(corners[index][0], height, corners[index][1], tint, 0, 1, 0, height);
    }
  }
  for (let i = 0; i < financialDistrict.length; i += 5) {
    const offset = financialDistrict[i], distance = financialDistrict[i + 1];
    const width = financialDistrict[i + 2] * 0.90, depth = financialDistrict[i + 3] * 0.91;
    const tint = Math.abs((offset * 19 + distance * 43) % 113) / 113;
    const sightline = 0.044 + 0.035 * tint + 0.08 * Math.min(1, Math.abs(offset) / 170);
    const height = Math.min(financialDistrict[i + 4] * 0.63, 12 + distance * sightline);
    const z = 74 - distance;
    block(offset, z, width, depth, height, tint);
    if (height > 26 && width > 18 && depth > 13) {
      block(offset, z, width * 0.52, depth * 0.7, height + 2.6 + 3.4 * tint, tint);
    }
  }
  return new Float32Array(vertices);
}
