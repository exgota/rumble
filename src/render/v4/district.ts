import { financialDistrict } from '../../voxel/city_data/financial_district';

// Surrounding city outside the simulation boundary. These massing models use
// the same camera, depth and sun as the destructible neighbourhood.
// The game compresses tower height and keeps the approach to the bay open.
//
// Vertex: position, facade style, normal, height of the box. The style packs the
// facade family (0 curtain glass, 1 stucco, 2 stone piers, 3 brick) in quarters
// and a per-building colour variation inside each quarter.
export function buildDistantDistrict(): Float32Array<ArrayBuffer> {
  const vertices: number[] = [];
  function block(x: number, z: number, width: number, depth: number, base: number, height: number, style: number) {
    const x0 = x - width * 0.5, x1 = x + width * 0.5;
    const z0 = z - depth * 0.5, z1 = z + depth * 0.5;
    const corners = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
    for (let face = 0; face < 4; face++) {
      const a = corners[face], b = corners[(face + 1) % 4];
      const nx = Math.sign(b[1] - a[1]), nz = Math.sign(a[0] - b[0]);
      for (const id of [0, 2, 1, 1, 2, 3]) {
        const [px, pz] = id & 1 ? b : a;
        vertices.push(px, id >= 2 ? height : base, pz, style, nx, 0, nz, height);
      }
    }
    for (const index of [0, 3, 2, 0, 2, 1]) {
      vertices.push(corners[index][0], height, corners[index][1], style, 0, 1, 0, height);
    }
  }
  for (let i = 0; i < financialDistrict.length; i += 5) {
    const offset = financialDistrict[i], distance = financialDistrict[i + 1];
    const width = financialDistrict[i + 2] * 0.90, depth = financialDistrict[i + 3] * 0.91;
    const surveyed = financialDistrict[i + 4];
    const variation = Math.abs((offset * 19 + distance * 43) % 113) / 113;
    const choice = Math.abs((offset * 31 + distance * 17) % 101) / 101;
    const family = surveyed > 90 ? (choice < 0.55 ? 0 : 2)
      : surveyed > 35 ? (choice < 0.3 ? 0 : choice < 0.65 ? 2 : 1)
        : choice < 0.45 ? 1 : choice < 0.75 ? 3 : 2;
    const style = (family + variation * 0.99) / 4;
    const sightline = 0.044 + 0.035 * variation + 0.08 * Math.min(1, Math.abs(offset) / 170);
    const height = Math.min(surveyed * 0.63, 12 + distance * sightline);
    const z = 74 - distance;
    // Setbacks and roof plant stay under the sightline cap and break up the silhouette.
    if (height > 36 && width > 14) {
      const podium = height * (0.22 + 0.2 * choice), shaft = height * 0.9;
      block(offset, z, width, depth, -1.2, podium, style);
      block(offset, z, width * 0.78, depth * 0.8, podium, shaft, style);
      block(offset + (variation - 0.5) * width * 0.2, z, width * 0.42, depth * 0.5, shaft, height, style);
    } else if (height > 13 && width > 11) {
      const roof = height - 2.4;
      block(offset, z, width, depth, -1.2, roof, style);
      block(offset + (variation - 0.5) * width * 0.4, z, width * 0.4, depth * 0.55, roof, height, style);
    } else {
      block(offset, z, width, depth, -1.2, height, style);
    }
  }
  return new Float32Array(vertices);
}
