#!/usr/bin/env node
// Build the GPU texture array from CC0 sources. Only the compact pack ships.
// node qa/pack_voxel_surfaces.mjs [--verify] reads artifacts/track1/sources.
// Add --fetch to retrieve missing public input files before packing.
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import codecs from 'playwright-core/lib/utilsBundle';

const directory = new URL('../artifacts/track1/sources/', import.meta.url);
const target = new URL('../src/voxel/city_data/world_surfaces.bin', import.meta.url);
mkdirSync(directory, { recursive: true });
const textures = [
  ['asphalt_04', [
    ['asphalt_04_diff_1k.jpg', '837a78bb1e94864c221f847c85480484e953a9ee958772481dd2c501e18def2e'],
    ['asphalt_04_nor_gl_1k.jpg', '18b91c2a6d83a8fbaa8d7fe84e80a66bd6451e4ec2774a09bf4429498c8f3912'],
    ['asphalt_04_rough_1k.jpg', '0e91a8117a8ec8c89e210dcd680186e66058b92028e89a858cc2fbde4bbfe6da'],
  ]],
  ['brushed_concrete', [
    ['brushed_concrete_diff_1k.jpg', '4054ed6eb65cd063356ffb4a88706b7d7b78c5435051c48bf0ee64290f04bc8c'],
    ['brushed_concrete_nor_gl_1k.jpg', 'f4953a881f34627cefcc22f780d392314635e31bb41f75cf3888a5af55c21820'],
    ['brushed_concrete_rough_1k.jpg', '24da5e4c3d17b7db1b4764b3cd1fd5c5680c27ef2c86e0d6a312f74d2d0599bd'],
  ]],
  ['blue_painted_planks', [
    ['blue_painted_planks_diff_1k.jpg', '31bab926cd4fb1f1df9e863af6bbf49e678a0e3b960cbc543e6a36000aaa6b13'],
    ['blue_painted_planks_nor_gl_1k.jpg', 'f5649969385a67d9c0f89ab376fbb8c2e21d6ddc85ee906f645d574c5540e596'],
    ['blue_painted_planks_rough_1k.jpg', '0863461eb7921b30a514c5e89e2a3f2aaf5971e30bb94f21f70b419f45df74c9'],
  ]],
  ['brick_wall_001', [
    ['brick_wall_001_diffuse_1k.jpg', '6a1233ec0186703de830354d89f122991e61e67fb67e0846c7eaf6c5aefea902'],
    ['brick_wall_001_nor_gl_1k.jpg', '8afbe3919308b168a6b7235fe7b930f670cfffa1a34de39ee790d55c9d7bda09'],
    ['brick_wall_001_rough_1k.jpg', 'a23342b02e6c5af106aaece16130aa9153a801cb1a84d5f3e0d06ce248677f38'],
  ]],
];

function readSource(url, name, digest) {
  const file = new URL(name, directory);
  if (!existsSync(file) && process.argv.includes('--fetch')) {
    execFileSync('curl', ['--fail', '--location', '--silent', '--show-error', '--max-time', '60', '--output', fileURLToPath(file), url]);
  }
  const raw = readFileSync(file);
  assert.equal(createHash('sha256').update(raw).digest('hex'), digest, name);
  return raw;
}

function decode(raw) {
  const { data, width, height } = codecs.jpegjs.decode(raw);
  assert.equal(width, 1024);
  assert.equal(height, 1024);
  return data;
}

// Keep palette colours under gameplay control. The atlas provides relative
// linear luminance, normal slopes in tangent space and perceptual roughness.
function pack([albedo, normals, roughness]) {
  const pixels = Buffer.alloc(albedo.length);
  const linear = Float32Array.from({ length: 256 }, (_, code) => Math.pow((code / 255 + 0.055) / 1.055, 2.4));
  const luma = (i) => 0.2126 * linear[albedo[i]] + 0.7152 * linear[albedo[i + 1]] + 0.0722 * linear[albedo[i + 2]];
  let sum = 0;
  for (let i = 0; i < pixels.length; i += 4) sum += luma(i);
  const scale = 128 * pixels.length / (4 * sum);
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = Math.min(255, Math.round(luma(i) * scale));
    pixels[i + 1] = normals[i];
    pixels[i + 2] = normals[i + 1];
    pixels[i + 3] = roughness[i];
  }
  return pixels;
}

function reduce(source, side) {
  const result = Buffer.alloc(side * side * 4);
  const stride = 8 * side;
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const offset = y * 2 * stride + 8 * x;
    for (let k = 0; k < 4; k++) {
      const i = offset + k;
      result[4 * (x + y * side) + k] = (source[i] + source[i + 4] + source[i + stride] + source[i + stride + 4] + 2) >> 2;
    }
  }
  return result;
}

let layers = textures.map(([id, maps]) => pack(maps.map(([name, digest]) =>
  decode(readSource('https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/' + id + '/' + name, name, digest)))));
function archiveMaps(archive, asset, digest, channels) {
  readSource('https://ambientcg.com/get?file=' + asset + '_1K-JPG.zip', archive, digest);
  return channels.map((channel) => decode(execFileSync('unzip',
    ['-p', fileURLToPath(new URL(archive, directory)), asset + '_1K-JPG_' + channel + '.jpg'], { maxBuffer: 4 * 1024 * 1024 })));
}
layers.push(pack(archiveMaps('asphalt21.zip', 'Asphalt021',
  'fde354f78fc839a9642c68f2b1a47e4abd44a78e07889dbe8d32b007a2672ddb', ['Color', 'NormalGL', 'Roughness'])));

// Layers 5 to 9 are addressed by SURFACE_LAYER in surface_maps.ts. Indices are shader ABI: append only.
// Every input is CC0: see polyhaven_license.txt and aggregate_license.txt beside the downloads.
function polyHaven(id, digests) {
  const [color, normals, roughness] = ['diff', 'nor_gl', 'rough'].map((map, i) => {
    const name = id + '_' + map + '_1k.jpg';
    return decode(readSource('https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/' + id + '/' + name, name, digests[i]));
  });
  // Remove the scan's average tilt, which would otherwise bend every face it covers.
  for (let k = 0; k < 2; k++) {
    let sum = 0;
    for (let i = k; i < normals.length; i += 4) sum += normals[i];
    const tilt = sum / (normals.length / 4) - 128;
    for (let i = k; i < normals.length; i += 4) normals[i] = Math.max(0, Math.min(255, Math.round(normals[i] - tilt)));
  }
  return pack([color, normals, roughness]);
}

// Square window of one blade in an atlas, resampled to the full map. Background
// takes the blade's mean colour and roughness with a flat normal, and the mean
// tilt of the scanned blade is removed, so the layer carries venation alone.
function bladeWindow([color, normals, roughness, opacity], [left, top, side]) {
  const maps = [color, normals, roughness];
  const mean = maps.map(() => [0, 0, 0]);
  let weight = 0;
  for (let y = top; y < top + side; y++) for (let x = left; x < left + side; x++) {
    const i = 4 * (x + 1024 * y);
    const alpha = opacity[i] / 255;
    weight += alpha;
    for (let m = 0; m < 3; m++) for (let k = 0; k < 3; k++) mean[m][k] += alpha * maps[m][i + k];
  }
  for (const sum of mean) for (let k = 0; k < 3; k++) sum[k] /= weight;
  const bilinear = (map, x, y, k) => {
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const at = (u, v) => map[4 * (u + 1024 * v) + k];
    return (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
  };
  const result = maps.map(() => Buffer.alloc(1024 * 1024 * 4));
  for (let y = 0; y < 1024; y++) for (let x = 0; x < 1024; x++) {
    const u = left + (x + 0.5) * side / 1024 - 0.5, v = top + (y + 0.5) * side / 1024 - 0.5;
    const alpha = bilinear(opacity, u, v, 0) / 255;
    for (let m = 0; m < 3; m++) for (let k = 0; k < 3; k++) {
      const flat = m === 1 ? 128 : mean[m][k];
      const value = bilinear(maps[m], u, v, k) - (m === 1 ? mean[m][k] - 128 : 0);
      result[m][4 * (x + 1024 * y) + k] = Math.max(0, Math.min(255, Math.round(flat + alpha * (value - flat))));
    }
  }
  return result;
}

layers.push(
  // 5: London plane bark, 1.5 m wide. Poly Haven, Dimitrios Savva.
  polyHaven('bark_platanus', [
    '4e302eeb6a66d50880484a08bd2c6e43974eb1636397d94d9c8bc54d508c2c1b',
    'af36a887dc9cac3ea70902bc6e26b1d3f2608f39f96880f6e7766d93fefe43f5',
    '778135a767d90cdcdc486d4351956652c41645b8fd205ee86d73bfd7134bd1de',
  ]),
  // 6: the green centre blade of ambientCG LeafSet027. Its palmate venation
  // is the closest scanned match for a plane leaf.
  pack(bladeWindow(archiveMaps('leaf_27.zip', 'LeafSet027',
    'd11ec35227d921e422b69279a12b94dfbe65d2f168511d472fc97e530d961f0e', ['Color', 'NormalGL', 'Roughness', 'Opacity']),
  [422, 418, 170])),
  // 7: coursed granite, 1.9 m wide. Poly Haven, Dimitrios Savva.
  polyHaven('granite_wall', [
    'a971fd7ad16322fb8731cfacb593224ceca24dd2eaf77724a5a84a1de50d17f1',
    'ff57f9aebe854895b5b69c44d8725451c06da59b32c15e9457df8994130a7c53',
    'e158fffb5af9e30ec181237fe8063a33c7eaa6fe1b74518b35daec54a1b1f3b9',
  ]),
  // 8: sandstone ashlar, 1.5 m wide. Poly Haven, Dimitrios Savva.
  polyHaven('old_sandstone_02', [
    'a58111224570bb33eba3c348bc7e3207255b5efb07f9cf274209c56b71d6825c',
    '4dcaa85f9de33d77cec4e89e6f63cd1afecb81e436104c1b7eb4b151fe0b7f75',
    '5473aa8e1c244f8e191f4e6616b75062af98fc04594c2c28f66c44aa078c0ebe',
  ]),
  // 9: weathered rough plaster, 1 m wide. Poly Haven, Rob Tuytel.
  polyHaven('white_rough_plaster', [
    '8de3dbca955bc3c719863015b6542326d76e2004c5d4a1f60928525a2031a71a',
    '29420864bc82c81d0ca0f23420ddc669ad2ab74b6dd2fb6a2c93db4f315a033d',
    'fbb5eee21c51e2495c0f61ea42b8b4ebbb9f7e8dc98d8ac65dfb6cd08f2194c2',
  ]),
);

const payload = [];
for (let width = 512; width >= 1; width /= 2) {
  layers = layers.map((layer) => reduce(layer, width));
  for (const layer of layers) {
    // Four planar streams compress independently. Quantize beneath the
    // material response, retaining the neutral normal at exactly 128.
    for (const [channel, quantum] of [4, 4, 4, 8].entries()) {
      const plane = Buffer.alloc(width * width);
      for (let i = 0; i < plane.length; i++) {
        plane[i] = Math.min(255, Math.round(layer[4 * i + channel] / quantum) * quantum);
      }
      payload.push(plane);
    }
  }
}
const data = Buffer.concat(payload);
if (process.argv.includes('--verify')) {
  assert.deepEqual(gunzipSync(readFileSync(target)), data);
} else {
  writeFileSync(target, gzipSync(data, { level: 9 }));
}
console.log(layers.length, 'surface layers,', data.length, 'GPU bytes,', readFileSync(target).length, 'compressed bytes');
