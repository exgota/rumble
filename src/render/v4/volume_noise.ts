import { mulberry32 } from '../../voxel/noise';

// A periodic 3D field. RG supply two independent random channels. B stores
// the distance to the nearest cellular feature, A the gap to the second one.
// Evaluating these distances once keeps the volume march down to filtered reads.
export const NOISE_SIDE = 40;
const CELL_SIDE = 8;
const CELLS = NOISE_SIDE / CELL_SIDE;

export function volumeNoise(): Uint8Array<ArrayBuffer> {
  const random = mulberry32(0x7dbf_5231);
  const features = Float32Array.from({ length: CELLS ** 3 * 3 }, () => 0.11 + 0.78 * random());
  const texels = new Uint8Array(NOISE_SIDE ** 3 * 4);
  let index = 0;
  for (let z = 0; z < NOISE_SIDE; z++) for (let y = 0; y < NOISE_SIDE; y++) for (let x = 0; x < NOISE_SIDE; x++) {
    const px = (x + 0.5) / CELL_SIDE, py = (y + 0.5) / CELL_SIDE, pz = (z + 0.5) / CELL_SIDE;
    const cx = Math.floor(px), cy = Math.floor(py), cz = Math.floor(pz);
    let nearest = 10, second = 10;
    for (let k = cz - 1; k <= cz + 1; k++) for (let j = cy - 1; j <= cy + 1; j++) for (let i = cx - 1; i <= cx + 1; i++) {
      const id = 3 * ((i + CELLS) % CELLS + CELLS * ((j + CELLS) % CELLS + CELLS * ((k + CELLS) % CELLS)));
      const dx = i + features[id] - px, dy = j + features[id + 1] - py, dz = k + features[id + 2] - pz;
      const distance = dx * dx + dy * dy + dz * dz;
      if (distance < nearest) { second = nearest; nearest = distance; }
      else if (distance < second) second = distance;
    }
    texels[index++] = random() * 256;
    texels[index++] = random() * 256;
    texels[index++] = Math.min(255, Math.sqrt(nearest) * 255);
    texels[index++] = Math.min(255, (Math.sqrt(second) - Math.sqrt(nearest)) * 255);
  }
  return texels;
}
