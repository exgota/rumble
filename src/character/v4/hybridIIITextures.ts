import * as THREE from 'three';
import type { Livery } from './hybridIII';

export const atlasSize = 2048;

/** Regions of the 2K vinyl atlas, in canvas pixels. */
export const atlasCells = {
  chest: { x: 0, y: 0, width: 1024, height: 768 },
  pelvis: { x: 1024, y: 0, width: 1024, height: 384 },
  head: { x: 1024, y: 384, width: 512, height: 640 },
  upperArm: { x: 0, y: 768, width: 512, height: 640 },
  forearm: { x: 512, y: 768, width: 512, height: 640 },
  thigh: { x: 1024, y: 1024, width: 512, height: 640 },
  shin: { x: 1536, y: 768, width: 512, height: 640 },
  hand: { x: 0, y: 1408, width: 512, height: 512 },
} as const;
export type AtlasPart = keyof typeof atlasCells;

const vinyl: Record<Livery, string> = { player: '#f4b510', rival: '#ea4318' };

function canvas(width: number, height = width) {
  const element = document.createElement('canvas');
  element.width = width;
  element.height = height;
  return { element, context: element.getContext('2d', { willReadFrequently: true })! };
}

function seededRandom(seed: number) {
  return () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
}

function texture(element: HTMLCanvasElement, color: boolean) {
  const map = new THREE.CanvasTexture(element);
  map.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  map.anisotropy = 8;
  return map;
}

/** Molded parting lines and service panels shared by the albedo, relief and gloss maps. */
function seams(context: CanvasRenderingContext2D, part: AtlasPart) {
  const { x, y, width, height } = atlasCells[part];
  const line = (fromU: number, fromV: number, toU: number, toV: number) => {
    context.beginPath();
    context.moveTo(x + fromU * width, y + (1 - fromV) * height);
    context.lineTo(x + toU * width, y + (1 - toV) * height);
    context.stroke();
  };
  for (const u of [0.004, 0.5, 0.996]) line(u, 0.03, u, 0.97);
  if (part === 'chest') {
    line(0, 0.2, 1, 0.2);
    context.strokeRect(x + width * 0.15, y + height * 0.3, width * 0.2, height * 0.42);
    line(0.25, 0.04, 0.25, 0.3);
  } else if (part === 'head') {
    line(0, 0.76, 1, 0.76);
  } else if (part !== 'hand') {
    line(0, 0.13, 1, 0.13);
    line(0, 0.87, 1, 0.87);
  }
}

function paintAlbedo(context: CanvasRenderingContext2D, livery: Livery) {
  const random = seededRandom(livery === 'player' ? 1972 : 2024);
  context.fillStyle = vinyl[livery];
  context.fillRect(0, 0, atlasSize, atlasSize);
  for (const part of Object.keys(atlasCells) as AtlasPart[]) {
    const { x, y, width, height } = atlasCells[part];
    context.save();
    context.beginPath();
    context.rect(x, y, width, height);
    context.clip();
    for (let blot = 0; blot < 90; blot++) {
      const centreX = x + random() * width;
      const centreY = y + random() * height;
      const radius = 20 + random() * 90;
      const gradient = context.createRadialGradient(centreX, centreY, 0, centreX, centreY, radius);
      gradient.addColorStop(0, random() < 0.5 ? 'rgba(120,52,0,0.07)' : 'rgba(255,240,170,0.07)');
      gradient.addColorStop(1, 'rgba(0,0,0,0)');
      context.fillStyle = gradient;
      context.fillRect(centreX - radius, centreY - radius, radius * 2, radius * 2);
    }
    // Baked contact shadow where each molded part meets a joint.
    const shade = context.createLinearGradient(0, y, 0, y + height);
    shade.addColorStop(0, 'rgba(60,20,0,0.22)');
    shade.addColorStop(0.1, 'rgba(60,20,0,0)');
    shade.addColorStop(0.88, 'rgba(60,20,0,0)');
    shade.addColorStop(1, 'rgba(60,20,0,0.34)');
    context.fillStyle = shade;
    context.fillRect(x, y, width, height);
    // Crash-lab wear: fine drag marks, a few dark rubber transfers and pale abrasions.
    context.lineCap = 'round';
    const heavy = part === 'shin' || part === 'thigh' || part === 'forearm';
    for (let mark = 0; mark < (heavy ? 80 : 45); mark++) {
      const fromX = x + random() * width;
      const fromY = y + random() * height;
      const transfer = mark % 11 === 0;
      context.strokeStyle = transfer
        ? `rgba(28,24,22,${0.1 + random() * 0.22})`
        : mark % 2
          ? `rgba(80,45,10,${0.08 + random() * 0.16})`
          : `rgba(255,244,205,${0.08 + random() * 0.2})`;
      context.lineWidth = transfer ? 3 + random() * 5 : 0.8 + random() * 1.4;
      context.beginPath();
      context.moveTo(fromX, fromY);
      context.lineTo(fromX + (random() - 0.5) * 40, fromY + (random() - 0.5) * 14);
      context.stroke();
    }
    context.strokeStyle = 'rgba(70,32,0,0.55)';
    context.lineWidth = 3.5;
    seams(context, part);
    context.restore();
  }
  const stencil = (part: AtlasPart, u: number, v: number, label: string, size: number) => {
    const { x, y, width, height } = atlasCells[part];
    context.font = `700 ${size}px "DIN Condensed", "Avenir Next Condensed", "Arial Narrow", sans-serif`;
    context.textAlign = 'center';
    context.fillStyle = livery === 'player' ? 'rgba(28,24,20,0.82)' : 'rgba(255,248,235,0.85)';
    context.fillText(label, x + u * width, y + (1 - v) * height);
  };
  stencil('chest', 0.25, 0.62, 'HYBRID III · 50TH', 46);
  stencil('chest', 0.25, 0.55, livery === 'player' ? 'SN 0447 · P1' : 'SN 0913 · P2', 34);
  stencil('pelvis', 0.25, 0.45, 'DATUM H-POINT', 32);
  stencil('thigh', 0.75, 0.2, 'FEMUR L/C', 26);
  stencil('shin', 0.75, 0.2, 'TIBIA L/C', 26);
  // Datum crosses used by high-speed camera tracking.
  context.strokeStyle = 'rgba(25,20,18,0.75)';
  context.lineWidth = 3;
  for (const [part, u, v] of [
    ['chest', 0.63, 0.78],
    ['chest', 0.87, 0.78],
    ['pelvis', 0.75, 0.55],
    ['upperArm', 0.75, 0.25],
  ] as const) {
    const { x, y, width, height } = atlasCells[part];
    const centreX = x + u * width;
    const centreY = y + (1 - v) * height;
    context.beginPath();
    context.arc(centreX, centreY, 9, 0, Math.PI * 2);
    context.moveTo(centreX - 15, centreY);
    context.lineTo(centreX + 15, centreY);
    context.moveTo(centreX, centreY - 15);
    context.lineTo(centreX, centreY + 15);
    context.stroke();
  }
}

/** Tangent-space normals from a painted height field plus fine vinyl grain. */
function reliefTexture() {
  const height = canvas(atlasSize);
  height.context.fillStyle = '#808080';
  height.context.fillRect(0, 0, atlasSize, atlasSize);
  for (const part of Object.keys(atlasCells) as AtlasPart[]) {
    for (const [width, shade] of [
      [9, '#6b6b6b'],
      [4, '#3f3f3f'],
    ] as const) {
      height.context.lineWidth = width;
      height.context.strokeStyle = shade;
      seams(height.context, part);
    }
  }
  const source = height.context.getImageData(0, 0, atlasSize, atlasSize).data;
  const field = new Float32Array(atlasSize * atlasSize);
  const random = seededRandom(331);
  for (let index = 0; index < field.length; index++) field[index] = source[index * 4] + (random() - 0.5) * 5;
  const output = canvas(atlasSize);
  const image = output.context.createImageData(atlasSize, atlasSize);
  const mask = atlasSize - 1;
  for (let row = 0; row < atlasSize; row++) {
    for (let column = 0; column < atlasSize; column++) {
      const slopeX =
        (field[row * atlasSize + ((column + 1) & mask)] - field[row * atlasSize + ((column - 1) & mask)]) / 70;
      const slopeY =
        (field[((row + 1) & mask) * atlasSize + column] - field[((row - 1) & mask) * atlasSize + column]) / 70;
      const length = Math.hypot(slopeX, slopeY, 1);
      const offset = (row * atlasSize + column) * 4;
      image.data[offset] = 127.5 - (slopeX / length) * 127.5;
      image.data[offset + 1] = 127.5 + (slopeY / length) * 127.5;
      image.data[offset + 2] = 127.5 + 127.5 / length;
      image.data[offset + 3] = 255;
    }
  }
  output.context.putImageData(image, 0, 0);
  return texture(output.element, false);
}

/** Satin molded vinyl with duller scratches and polished high spots. */
function glossTexture() {
  const { element, context } = canvas(atlasSize);
  const random = seededRandom(587);
  context.fillStyle = 'rgb(118,118,118)';
  context.fillRect(0, 0, atlasSize, atlasSize);
  for (let patch = 0; patch < 700; patch++) {
    const x = random() * atlasSize;
    const y = random() * atlasSize;
    const radius = 4 + random() * 36;
    const value = patch % 3 === 0 ? 80 : 160;
    const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, `rgba(${value},${value},${value},0.6)`);
    gradient.addColorStop(1, `rgba(${value},${value},${value},0)`);
    context.fillStyle = gradient;
    context.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }
  return texture(element, false);
}

/** Four-quadrant calibration bullseye: black and yellow for P1, black and white for the rival. */
function targetTexture(livery: Livery) {
  const size = 512;
  const { element, context } = canvas(size);
  const light = livery === 'player' ? '#ffd313' : '#f6f2e8';
  const centre = size / 2;
  const disc = (radius: number, color: string) => {
    context.fillStyle = color;
    context.beginPath();
    context.arc(centre, centre, radius, 0, Math.PI * 2);
    context.fill();
  };
  context.fillStyle = '#121114';
  context.fillRect(0, 0, size, size);
  disc(244, light);
  disc(226, '#121114');
  for (let quadrant = 0; quadrant < 4; quadrant++) {
    context.fillStyle = quadrant % 2 ? '#121114' : light;
    context.beginPath();
    context.moveTo(centre, centre);
    context.arc(centre, centre, 214, (quadrant * Math.PI) / 2, ((quadrant + 1) * Math.PI) / 2);
    context.fill();
  }
  const random = seededRandom(73);
  context.strokeStyle = 'rgba(120,100,80,0.35)';
  for (let scratch = 0; scratch < 70; scratch++) {
    const x = random() * size;
    const y = random() * size;
    context.lineWidth = 1 + random() * 2;
    context.beginPath();
    context.moveTo(x, y);
    context.lineTo(x + (random() - 0.5) * 50, y + (random() - 0.5) * 18);
    context.stroke();
  }
  return texture(element, true);
}

/** Small painted sky used only for the dummy's own reflections. */
function studioEnvironment() {
  const { element, context } = canvas(512, 256);
  const sky = context.createLinearGradient(0, 0, 0, 256);
  sky.addColorStop(0, '#8fa9c4');
  sky.addColorStop(0.46, '#fff1d6');
  sky.addColorStop(0.54, '#8a7a68');
  sky.addColorStop(1, '#2c2825');
  context.fillStyle = sky;
  context.fillRect(0, 0, 512, 256);
  for (const [x, y, radius] of [
    [120, 72, 46],
    [380, 96, 28],
  ]) {
    const sun = context.createRadialGradient(x, y, 0, x, y, radius);
    sun.addColorStop(0, '#ffffff');
    sun.addColorStop(1, 'rgba(255,238,200,0)');
    context.fillStyle = sun;
    context.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }
  const map = texture(element, true);
  map.mapping = THREE.EquirectangularReflectionMapping;
  return map;
}

function once<Value>(create: () => Value) {
  let value: Value | undefined;
  return () => (value ??= create());
}

const relief = once(reliefTexture);
const gloss = once(glossTexture);
const environment = once(studioEnvironment);
const liveries = new Map<Livery, { albedo: THREE.CanvasTexture; target: THREE.CanvasTexture }>();

/** Textures are painted once per page and shared by every dummy of that livery. */
export function dummyTextures(livery: Livery) {
  let painted = liveries.get(livery);
  if (!painted) {
    const atlas = canvas(atlasSize);
    paintAlbedo(atlas.context, livery);
    painted = { albedo: texture(atlas.element, true), target: targetTexture(livery) };
    liveries.set(livery, painted);
  }
  return { ...painted, normal: relief(), roughness: gloss(), environment: environment() };
}
