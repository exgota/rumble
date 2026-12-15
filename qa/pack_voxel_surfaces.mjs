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
const archive = 'asphalt21.zip';
readSource('https://ambientcg.com/get?file=Asphalt021_1K-JPG.zip', archive, 'fde354f78fc839a9642c68f2b1a47e4abd44a78e07889dbe8d32b007a2672ddb');
layers.push(pack(['Color', 'NormalGL', 'Roughness'].map((channel) =>
  decode(execFileSync('unzip', ['-p', fileURLToPath(new URL(archive, directory)), 'Asphalt021_1K-JPG_' + channel + '.jpg'], { maxBuffer: 4 * 1024 * 1024 })))));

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
