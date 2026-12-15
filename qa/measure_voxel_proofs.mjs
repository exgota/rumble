#!/usr/bin/env node
// Read-only image checks. Usage: node qa/measure_voxel_proofs.mjs <capture directory> [matching control directory]
// Decode with the existing Playwright codecs. The concept is a separate photograph-like composition.
// Only compare SSIM between captures of the same scene and dimensions, never against the concept.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import codecs from 'playwright-core/lib/utilsBundle';

const [directory, control] = process.argv.slice(2);
const decode = (file) => codecs.PNG.sync.read(readFileSync(file));
const reference = codecs.jpegjs.decode(readFileSync(new URL('../research/visdev/visdev_1_sf_establishing.jpg', import.meta.url)));
const luminance = (data, offset) => 0.2126 * data[offset] + 0.7152 * data[offset + 1] + 0.0722 * data[offset + 2];

function region({ data, width, height }, left, top, right, bottom) {
  const histogram = new Uint32Array(256);
  const means = [0, 0, 0];
  let count = 0, clipped = 0, black = 0, neon = 0;
  for (let y = Math.round(top * height); y < Math.round(bottom * height); y++) {
    for (let x = Math.round(left * width); x < Math.round(right * width); x++) {
      const index = (y * width + x) * 4;
      const red = data[index], green = data[index + 1], blue = data[index + 2];
      const peak = Math.max(red, green, blue);
      count++;
      histogram[Math.round(luminance(data, index))]++;
      means[0] += red;
      means[1] += green;
      means[2] += blue;
      if (peak === 255) clipped++;
      if (peak < 12) black++;
      // Saturated blue/cyan/violet highlights. Does not label a low-saturation Pacific sky as glow.
      const delta = peak - Math.min(red, green, blue);
      if (peak >= 200 && delta > 0.65 * peak && peak === blue) {
        const hue = 240 + 60 * (red - green) / delta;
        if (hue >= 185 && hue <= 295) neon++;
      }
    }
  }
  const percentile = (fraction) => {
    let total = 0;
    return histogram.findIndex((bin) => (total += bin) >= count * fraction);
  };
  return {
    meanRgb: means.map((value) => Math.round(value / count)), p10: percentile(0.1), median: percentile(0.5), p90: percentile(0.9),
    blackPercent: black * 100 / count, clippedPercent: clipped * 100 / count, neonPercent: neon * 100 / count,
  };
}

// Fixed normalized crops, left and right upper facades. These include trim and window panes.
// Readings are display luma in sRGB code values, not radiometric lux.
function establishing(image) {
  const sun = region(image, 0.09, 0.13, 0.25, 0.34);
  const shade = region(image, 0.805, 0.13, 0.94, 0.34);
  const road = region(image, 0.18, 0.83, 0.53, 0.99);
  const sky = region(image, 0.54, 0.03, 0.68, 0.19);
  return { sun, shade, shadeRatio: shade.median / sun.median, road, sky };
}

function similarity(image, other) {
  const { width, height, data } = image;
  if (width !== other.width || height !== other.height) throw new Error('Matched output dimensions required');
  let sum = 0, blocks = 0, absoluteDifference = 0;
  const c1 = (255 * 0.01) ** 2, c2 = (255 * 0.03) ** 2;
  for (let top = 0; top < height; top += 8) for (let left = 0; left < width; left += 8) {
    let count = 0, a = 0, b = 0, aa = 0, ab = 0, bb = 0;
    for (let y = top; y < Math.min(top + 8, height); y++) for (let x = left; x < Math.min(left + 8, width); x++) {
      const offset = (y * width + x) * 4;
      const first = luminance(data, offset), second = luminance(other.data, offset);
      a += first; b += second; aa += first * first; bb += second * second; ab += first * second;
      absoluteDifference += Math.abs(first - second);
      count++;
    }
    a /= count;
    b /= count;
    const covariance = ab / count - a * b;
    const variance = (aa + bb) / count - a * a - b * b;
    sum += (2 * a * b + c1) * (2 * covariance + c2) / ((a * a + b * b + c1) * (variance + c2));
    blocks++;
  }
  return { ssim8x8: sum / blocks, meanAbsoluteLumaError: absoluteDifference / (width * height) };
}

const shots = {};
for (const file of readdirSync(directory).filter((file) => /^shot\d+_.*\.png$/.test(file)).sort()) {
  const image = decode(join(directory, file));
  shots[file] = {
    frame: region(image, 0, 0, 1, 1),
    ...(file.startsWith('shot1_') ? establishing(image) : {}),
    ...(control ? similarity(image, decode(join(control, file))) : {}),
  };
}
if (!Object.keys(shots).length) throw new Error('No voxel proof shots found');
console.log(JSON.stringify({ reference: establishing(reference), shots }, null, 2));
