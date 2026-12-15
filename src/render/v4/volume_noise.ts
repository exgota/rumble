import { mulberry32 } from '../../voxel/noise';

// Independent repeatable channels. Trilinear sampling plus octave rotations
// supplies turbulent density without eight integer hashes per noise corner.
export const NOISE_SIDE = 32;
export function volumeNoise(): Uint8Array<ArrayBuffer> {
  const random = mulberry32(0x7dbf_5231);
  const texels = new Uint8Array(NOISE_SIDE ** 3 * 2);
  for (let i = 0; i < texels.length; i++) texels[i] = random() * 256;
  return texels;
}
