// Opt-in audits for src/render/v4/verify_visuals.mjs. The verifier passes in its own pages;
// nothing here launches a browser.
//   --architecture  close-up sheet: the same frame rectangles from VisDev 1, a baseline and the capture
//   --fine-edit     cuts into `world.architecturalDetails`, with stills before and after and counted facts
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const bundle = createRequire(import.meta.url)('playwright-core/lib/utilsBundle');
const { PNG } = bundle.default ?? bundle;

/** Edge of one world voxel, metres. A volume is fine when its cells are smaller. */
const WORLD_VOXEL_M = 0.2;
const TINY_CUT = { radiusM: 0.09, strength: 1.2, seed: 7301, exposeStuds: false, scorchRadiusM: 0.09 };
const BREACH_CUT = { radiusM: 1.0, strength: 2.0, seed: 7303, exposeStuds: true, scorchRadiusM: 1.3 };
/** A tiny cut must not remove cells farther than this from its centre. */
const TINY_REACH_M = 0.5;
/** Depth rays start this far in front of the selected surface point. */
const DEPTH_STANDOFF_M = 0.6;
/** A ray counts as looking through the breach when it travels this much farther than before. */
const OPENING_GAIN_M = 0.6;
const MINIMUM_OPENING_RAYS = 4;
const CHANNEL_DELTA = 16;
const MINIMUM_CHANGED_PIXELS = 24;

// ---------------------------------------------------------------------------------- close-up sheet

/** Frame rectangles as fractions of the 16:9 frame, applied unchanged to every source. */
export const CLOSE_UP_REGIONS = [
  { name: 'Left facades', x: 0, y: 0, width: 0.3, height: 400 / 720 },
  { name: 'Right facades', x: 0.7, y: 0, width: 0.3, height: 400 / 720 },
  { name: 'Left lantern', x: 218 / 1280, y: 270 / 720, width: 0.125, height: 0.25 },
  { name: 'Right lantern', x: 980 / 1280, y: 240 / 720, width: 0.125, height: 0.25 },
];

/** Compose the sheet in `sheetPage` and write it losslessly. Sources are `{ label, note, file }`. */
export async function captureCloseUpSheet(sheetPage, { sources, header, footer, outputFile }) {
  const inputs = sources.map(({ label, note, file }) => ({
    label, note,
    data: `data:image/${file.endsWith('.png') ? 'png' : 'jpeg'};base64,${readFileSync(file).toString('base64')}`,
  }));
  const { png, ...layout } = await sheetPage.evaluate(async ({ inputs, regions, header, footer }) => {
    const images = [];
    for (const input of inputs) {
      const image = new Image();
      image.src = input.data;
      await image.decode();
      if (Math.abs(image.width / image.height - 16 / 9) > 0.005)
        throw new Error(`${input.label} is not a 16:9 frame: ${image.width} x ${image.height}`);
      images.push(image);
    }
    const tileWidth = 960, gap = 16, top = 112, captionHeight = 76, bottom = 60;
    const heights = regions.map((region) => Math.round(tileWidth * (region.height * 9) / (region.width * 16)));
    const canvas = document.createElement('canvas');
    canvas.width = inputs.length * tileWidth + (inputs.length - 1) * gap;
    canvas.height = top + heights.reduce((sum, height) => sum + height + captionHeight, 0) + bottom;
    const context = canvas.getContext('2d');
    context.fillStyle = '#141515';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = '#f5ebd9';
    context.font = '600 38px system-ui, sans-serif';
    context.fillText(header, 20, 50, canvas.width - 40);
    inputs.forEach((input, column) => {
      context.fillStyle = column === inputs.length - 1 ? '#ffcc79' : '#d9d2c8';
      context.font = '600 25px system-ui, sans-serif';
      context.fillText(`${input.label}   ${images[column].width} × ${images[column].height}   ${input.note}`,
        column * (tileWidth + gap) + 12, 94, tileWidth - 24);
    });
    const crops = [];
    let y = top;
    regions.forEach((region, row) => {
      context.fillStyle = '#f5ebd9';
      context.font = '600 28px system-ui, sans-serif';
      context.fillText(region.name, 12, y + 32);
      const pixels = images.map((image, column) => {
        const source = {
          x: Math.round(region.x * image.width), y: Math.round(region.y * image.height),
          width: Math.round(region.width * image.width), height: Math.round(region.height * image.height),
        };
        const enlargement = tileWidth / source.width;
        const x = column * (tileWidth + gap);
        context.fillStyle = '#b4afa5';
        context.font = '500 20px ui-monospace, monospace';
        context.fillText(`${source.width} × ${source.height} px at (${source.x}, ${source.y}), ×${enlargement.toFixed(2)} nearest`,
          x + 12, y + 64, tileWidth - 24);
        context.imageSmoothingEnabled = false;
        context.drawImage(image, source.x, source.y, source.width, source.height, x, y + captionHeight, tileWidth, heights[row]);
        return { label: inputs[column].label, ...source, enlargement };
      });
      crops.push({ name: region.name, pixels });
      y += heights[row] + captionHeight;
    });
    context.fillStyle = '#8f8a80';
    context.font = '500 22px ui-monospace, monospace';
    context.fillText(footer, 12, canvas.height - 22, canvas.width - 24);
    return {
      png: canvas.toDataURL('image/png').split(',')[1],
      width: canvas.width, height: canvas.height, crops,
      sources: images.map((image, column) => ({ label: inputs[column].label, width: image.width, height: image.height })),
    };
  }, { inputs, regions: CLOSE_UP_REGIONS, header, footer });
  writeFileSync(outputFile, Buffer.from(png, 'base64'));
  return { file: outputFile, ...layout };
}

/** Counts per kind of the fine volumes in the live world; zero counts when there are none. */
export function countFineVolumes(page) {
  return page.evaluate(() => {
    const list = window.__rumbleV4.renderer.world?.architecturalDetails ?? [];
    return {
      facade: list.filter((detail) => detail.kind === 'facade').length,
      lamp: list.filter((detail) => detail.kind === 'lamp').length,
    };
  });
}

// ---------------------------------------------------------------------------------- page helpers

async function readMaterialIds() {
  const { VOXEL_MATERIALS, VOXEL_MATERIAL_MASK } = await import('/src/voxel/materials.ts');
  const id = (name) => {
    const material = VOXEL_MATERIALS.find((entry) => entry.name === name);
    if (!material) throw new Error(`Unknown material ${name}`);
    return material.id;
  };
  // Joinery first, then the masonry casings that several house palettes paint cream.
  return { mask: VOXEL_MATERIAL_MASK, trims: [id('Painted Wood Trim'), id('Plaster Cream')], glazing: [id('Glass Dark'), id('Glass Warm Lit')] };
}

/** Runs in the page. Installs `window.__architectureAudit` over the live renderer and world. */
function installAudit({ materials, worldVoxelM }) {
  const { mask, trims, glazing } = materials;
  const renderer = window.__rumbleV4.renderer;
  const world = renderer.world;

  const details = () => {
    const list = world.architecturalDetails;
    if (!Array.isArray(list) || !list.length) throw new Error('world.architecturalDetails is missing or empty');
    for (const [index, detail] of list.entries()) {
      const { volume, origin, kind } = detail;
      if (!['facade', 'lamp'].includes(kind) || origin?.length !== 3 || !origin.every(Number.isFinite) ||
          !(volume?.voxelSizeM > 0) || volume.data?.length !== volume.sx * volume.sy * volume.sz)
        throw new Error(`Malformed architectural detail ${index}`);
    }
    return list;
  };
  const dims = (detail) => [detail.volume.sx, detail.volume.sy, detail.volume.sz];
  const keyOf = (detail) => [detail.kind, detail.houseId ?? '', ...detail.origin.map((v) => v.toFixed(3)), ...dims(detail)].join('|');
  const solidCount = (detail) => detail.volume.data.reduce((count, value) => count + (value ? 1 : 0), 0);
  const fingerprint = (detail) => {
    let hash = 0x811c9dc5;
    for (const value of detail.volume.data) hash = Math.imul(hash ^ value, 0x01000193);
    return (hash >>> 0).toString(16);
  };
  const describe = (detail) => ({
    kind: detail.kind, houseId: detail.houseId ?? null, origin: [...detail.origin], voxels: dims(detail),
    sizeM: dims(detail).map((n) => Number((n * detail.volume.voxelSizeM).toFixed(3))),
    voxelSizeM: detail.volume.voxelSizeM,
  });
  const centreOf = (detail, cell) => detail.origin.map((low, axis) => low + (cell[axis] + 0.5) * detail.volume.voxelSizeM);
  const valueAt = (detail, point) => {
    const { volume, origin } = detail;
    const x = Math.floor((point[0] - origin[0]) / volume.voxelSizeM);
    const y = Math.floor((point[1] - origin[1]) / volume.voxelSizeM);
    const z = Math.floor((point[2] - origin[2]) / volume.voxelSizeM);
    return x < 0 || y < 0 || z < 0 || x >= volume.sx || y >= volume.sy || z >= volume.sz
      ? 0 : volume.data[x + volume.sx * (y + volume.sy * z)];
  };
  const fineSolid = (list, point) => list.some((detail) => valueAt(detail, point) !== 0);
  const coarseValue = (point) => world.get(...world.constructor.toVoxel(...point));
  /** Distance from a point to the box of a volume, metres. */
  const boxDistance = (detail, point) => Math.hypot(...[0, 1, 2].map((axis) => {
    const low = detail.origin[axis], high = low + dims(detail)[axis] * detail.volume.voxelSizeM;
    return Math.max(low - point[axis], 0, point[axis] - high);
  }));
  const add = (a, b, scale = 1) => a.map((v, axis) => v + b[axis] * scale);
  const streetHeight = (z) => {
    const [i, , k] = world.constructor.toVoxel(0, 0, z);
    const j = world.columnTop(i, k);
    return j < 0 ? 0 : world.constructor.toWorld(i, j, k)[1] + worldVoxelM / 2;
  };

  /** The first solid cell of every column seen along `-normal`. */
  const frontCells = (detail, normal) => {
    const axis = normal[0] ? 0 : 2, tangent = 2 - axis, size = dims(detail);
    const cells = [];
    for (let y = 0; y < size[1]; y++)
      for (let t = 0; t < size[tangent]; t++)
        for (let d = 0; d < size[axis]; d++) {
          const cell = [0, y, 0];
          cell[tangent] = t;
          cell[axis] = normal[axis] > 0 ? size[axis] - 1 - d : d;
          const value = detail.volume.data[cell[0] + size[0] * (cell[1] + size[1] * cell[2])];
          if (!value) continue;
          cells.push({ point: centreOf(detail, cell), material: value & mask });
          break;
        }
    return cells;
  };

  const besideGlazing = (detail, point, normal) => {
    const tangent = normal[0] ? [0, 0, 1] : [1, 0, 0];
    for (const u of [-0.3, -0.2, -0.1, 0, 0.1, 0.2, 0.3])
      for (const v of [-0.3, -0.2, -0.1, 0, 0.1, 0.2, 0.3])
        for (const depth of [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4]) {
          const probe = add(add(point, tangent, u), normal, -depth);
          probe[1] += v;
          const fine = valueAt(detail, probe) & mask, coarse = coarseValue(probe) & mask;
          if (glazing.includes(fine) || glazing.includes(coarse)) return true;
        }
    return false;
  };

  const clearSpace = (list, point) => {
    for (const x of [-0.2, 0.2]) for (const y of [-0.2, 0.2]) for (const z of [-0.2, 0.2]) {
      const probe = [point[0] + x, point[1] + y, point[2] + z];
      if (coarseValue(probe) || fineSolid(list, probe)) return false;
    }
    return true;
  };

  const lineOfSight = (list, camera, point, voxelSizeM) => {
    const length = Math.hypot(...add(point, camera, -1));
    const direction = add(point, camera, -1).map((v) => v / length);
    const middle = add(camera, direction, length / 2);
    const near = list.filter((detail) => boxDistance(detail, middle) <= length / 2);
    for (let t = 0; t < length; t += 0.025) {
      const probe = add(camera, direction, t), remaining = length - t;
      if (remaining > 0.45 && coarseValue(probe)) return false;
      if (remaining > Math.max(3 * voxelSizeM, 0.08) && fineSolid(near, probe)) return false;
    }
    return true;
  };

  const findCamera = (list, detail, point, normal, placement) => {
    const tangent = normal[0] ? [0, 0, 1] : [1, 0, 0];
    for (const distance of placement.distances)
      for (const lateral of placement.laterals)
        for (const drop of placement.drops) {
          const camera = add(add(point, normal, distance), tangent, lateral);
          camera[1] -= drop;
          if (clearSpace(list, camera) && lineOfSight(list, camera, point, detail.volume.voxelSizeM))
            return { camera, target: [...point], fovDeg: placement.fovDeg };
        }
    return null;
  };

  /** A visible surface point of one volume and a close camera in front of it. */
  const select = (kind) => {
    const list = details();
    const ranked = list
      .filter((detail) => detail.kind === kind && detail.volume.voxelSizeM < worldVoxelM)
      .map((detail) => ({ detail, centre: centreOf(detail, dims(detail).map((n) => (n - 1) / 2)) }))
      .sort((a, b) => Math.hypot(a.centre[0] - 1.6, a.centre[2] - 55) - Math.hypot(b.centre[0] - 1.6, b.centre[2] - 55));
    if (!ranked.length) throw new Error(`No ${kind} volume with cells smaller than ${worldVoxelM} m`);
    const placement = kind === 'facade'
      ? { distances: [3.2, 2.6, 4.2], laterals: [1.1, -1.1, 0.5, -0.5], drops: [0.7, 0.2], fovDeg: 46 }
      : { distances: [2.2, 1.8, 3.0], laterals: [0.8, -0.8, 0.2], drops: [0.6, 0.1], fovDeg: 40 };
    const tiers = kind === 'facade'
      ? [{ name: 'painted wood trim beside glazing', material: trims[0] }, { name: 'cream casing beside glazing', material: trims[1] }]
      : [{ name: 'lantern edge' }];
    const cache = new Map();
    for (const tier of tiers)
      for (const sideways of [false, true])
        for (const { detail, centre } of ranked) {
          const street = [centre[0] > 0 ? -1 : 1, 0, 0];
          for (const normal of sideways ? [[0, 0, 1], [0, 0, -1], street.map((v) => -v)] : [street]) {
            const cacheKey = keyOf(detail) + normal;
            if (!cache.has(cacheKey)) cache.set(cacheKey, frontCells(detail, normal));
            const tangent = normal[0] ? 2 : 0;
            const top = detail.origin[1] + detail.volume.sy * detail.volume.voxelSizeM;
            let cells = cache.get(cacheKey);
            if (kind === 'facade') {
              cells = cells
                .filter(({ point, material }) => material === tier.material && point[1] >= streetHeight(point[2]) + 3.6)
                .sort((a, b) => Math.hypot(a.point[tangent] - centre[tangent], a.point[1] - centre[1]) -
                  Math.hypot(b.point[tangent] - centre[tangent], b.point[1] - centre[1]));
            } else {
              cells = cells
                .filter(({ point }) => point[1] >= top - (top - detail.origin[1]) / 3)
                .sort((a, b) => Math.abs(b.point[tangent] - centre[tangent]) - Math.abs(a.point[tangent] - centre[tangent]) || b.point[1] - a.point[1]);
            }
            const spread = [];
            for (const cell of cells) {
              if (spread.some((other) => Math.hypot(...add(other.point, cell.point, -1)) < 0.2)) continue;
              if (kind === 'facade' && !besideGlazing(detail, cell.point, normal)) continue;
              spread.push(cell);
              const view = findCamera(list, detail, cell.point, normal, placement);
              if (view) return { ...describe(detail), key: keyOf(detail), index: list.indexOf(detail), tier: tier.name,
                point: cell.point, normal, material: cell.material, view };
              if (spread.length === 16) break;
            }
          }
        }
    throw new Error(kind === 'facade'
      ? 'No upper facade with window trim is visible from a close camera'
      : 'No lantern edge of a lamp volume is visible from a close camera');
  };

  const summary = () => {
    const list = details();
    return Object.fromEntries(['facade', 'lamp'].map((kind) => {
      const group = list.filter((detail) => detail.kind === kind);
      return [kind, {
        volumes: group.length,
        solidCells: group.reduce((total, detail) => total + solidCount(detail), 0),
        voxelSizesM: [...new Set(group.map((detail) => detail.volume.voxelSizeM))],
      }];
    }));
  };

  const still = async ({ view, frames }) => {
    await renderer.finishMeshing();
    renderer.setViewmodel(null);
    renderer.setCamera(view.camera, view.target, view.fovDeg);
    renderer.resetTemporal();
    for (let frame = 0; frame < frames; frame++) {
      renderer.update(0);
      renderer.render();
      await renderer.finish();
    }
    await new Promise((resolve) => requestAnimationFrame(resolve));
  };

  const cut = async ({ selection, op, settleSeconds }) => {
    const list = details();
    const target = list.find((detail) => keyOf(detail) === selection.key) ?? list[selection.index];
    const centre = selection.point;
    const kind = target.kind;
    const before = { origin: [...target.origin], dims: dims(target), data: Uint8Array.from(target.volume.data), size: target.volume.voxelSizeM };
    const centreSolidBefore = fineSolid(list.filter((detail) => detail.kind === kind), centre);
    // The reach of the carve: whole world voxels beyond the widest crater or scorch.
    const reachM = Math.ceil(Math.max(op.radiusM * 1.7, op.scorchRadiusM) / worldVoxelM + 1) * worldVoxelM + worldVoxelM;
    const others = list.filter((detail) => detail !== target).map((detail) => ({
      detail, key: keyOf(detail), distanceM: boxDistance(detail, centre), hash: fingerprint(detail), solid: solidCount(detail),
    })).filter((other) => other.distanceM > reachM).sort((a, b) => a.distanceM - b.distanceM);
    const totalSolid = () => world.architecturalDetails.reduce((total, detail) => total + solidCount(detail), 0);
    const countedBefore = totalSolid();
    const statsBefore = renderer.stats();

    const result = renderer.blast({ kind: 'sphere', center: centre, ...op },
      { fireball: false, debrisEnergy: 0, islandImpulse: settleSeconds ? 2 : 0 });
    if (settleSeconds) renderer.simulate(settleSeconds);
    renderer.clearDebris();
    renderer.clearExplosions();
    await renderer.finishMeshing();

    const after = world.architecturalDetails;
    const sameKind = after.filter((detail) => detail.kind === kind);
    const inPlace = after.includes(target) && keyOf(target) === selection.key;
    let solidBefore = 0, removed = 0, removedBeyondReach = 0, farthestRemovedM = 0;
    const [sx, sy] = before.dims;
    for (let index = 0; index < before.data.length; index++) {
      if (!before.data[index]) continue;
      solidBefore++;
      if (inPlace && target.volume.data[index]) continue;
      const cell = [index % sx, Math.floor(index / sx) % sy, Math.floor(index / (sx * sy))];
      const point = before.origin.map((low, axis) => low + (cell[axis] + 0.5) * before.size);
      if (!inPlace && fineSolid(sameKind, point)) continue;
      const distance = Math.hypot(...add(point, centre, -1));
      removed++;
      farthestRemovedM = Math.max(farthestRemovedM, distance);
      if (distance > selection.reachLimitM) removedBeyondReach++;
    }
    const byKey = new Map(after.map((detail) => [keyOf(detail), detail]));
    const compare = (other) => {
      const current = byKey.get(other.key);
      return { present: !!current, hashAfter: current ? fingerprint(current) : null, solidAfter: current ? solidCount(current) : 0 };
    };
    const changedOthers = others.filter((other) => compare(other).hashAfter !== other.hash).length;
    const chosen = others.find((other) => other.detail.kind === kind && other.distanceM > 6) ?? others.find((other) => other.distanceM > 6) ?? others[0];
    let control = null;
    if (chosen) {
      const { present, hashAfter, solidAfter } = compare(chosen);
      control = { ...describe(chosen.detail), distanceM: Number(chosen.distanceM.toFixed(3)), solidBefore: chosen.solid, solidAfter,
        hashBefore: chosen.hash, hashAfter, unchanged: present && hashAfter === chosen.hash };
    }
    const statsAfter = renderer.stats();
    return {
      op: { kind: 'sphere', center: centre, ...op },
      blast: { voxelsRemoved: result.voxelsRemoved, fineRemoved: result.fineRemoved ?? null, detachedIslands: result.detachedIslands?.length ?? 0 },
      fineSolid: { countedBefore, countedAfter: totalSolid() },
      target: { ...describe(target), inPlace, solidBefore, solidAfter: solidBefore - removed, removed, removedBeyondReach,
        farthestRemovedM: Number(farthestRemovedM.toFixed(3)), centreSolidBefore,
        centreSolidAfter: fineSolid(sameKind, centre) },
      control,
      otherVolumes: { checkedOutsideReach: others.length, changed: changedOthers, reachM: Number(reachM.toFixed(3)) },
      stats: Object.fromEntries(['solidVoxels', 'quads', 'entities', 'fineVolumes', 'fineVoxels', 'fineQuads']
        .filter((name) => statsAfter[name] !== undefined)
        .map((name) => [name, { before: statsBefore[name], after: statsAfter[name] }])),
    };
  };

  /** Free travel of a grid of rays into the surface around the selected point, metres. */
  const depth = ({ selection, standoffM }) => {
    const list = details();
    const { point, normal } = selection;
    const tangent = normal[0] ? [0, 0, 1] : [1, 0, 0];
    const near = list.filter((detail) => boxDistance(detail, point) < 5);
    const travel = [];
    for (let u = -6; u <= 6; u++)
      for (let v = -6; v <= 6; v++) {
        const start = add(add(point, normal, standoffM), tangent, u * 0.1);
        start[1] += v * 0.1;
        let t = 0;
        for (; t < 4.6; t += 0.025) {
          const probe = add(start, normal, -t);
          if (coarseValue(probe) || fineSolid(near, probe)) break;
        }
        travel.push(Number(Math.min(t, 4.6).toFixed(3)));
      }
    return travel;
  };

  window.__architectureAudit = { summary, select, still, cut, depth };
}

// ---------------------------------------------------------------------------------- image checks

/** Screen position of a world point for a `{ camera, target, fovDeg }` view, as the renderer projects it. */
export function projectPoint(view, point, width, height) {
  const subtract = (a, b) => a.map((v, axis) => v - b[axis]);
  const unit = (a) => a.map((v) => v / Math.hypot(...a));
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const back = unit(subtract(view.camera, view.target));
  const right = unit(cross([0, 1, 0], back));
  const up = cross(back, right);
  const relative = subtract(point, view.camera);
  const distance = -dot(relative, back);
  const focal = height / 2 / Math.tan((view.fovDeg * Math.PI) / 360);
  return { x: width / 2 + focal * dot(relative, right) / distance, y: height / 2 - focal * dot(relative, up) / distance,
    pixelsPerMetre: focal / distance };
}

/** Changed pixels around a world point, between two stills of the same view. */
export function photoDifference(beforeFile, afterFile, view, point, radiusM) {
  const before = PNG.sync.read(readFileSync(beforeFile)), after = PNG.sync.read(readFileSync(afterFile));
  if (before.width !== after.width || before.height !== after.height) throw new Error('Stills differ in size');
  const centre = projectPoint(view, point, before.width, before.height);
  const half = Math.max(16, Math.ceil(radiusM * centre.pixelsPerMetre));
  const left = Math.max(0, Math.round(centre.x) - half), right = Math.min(before.width, Math.round(centre.x) + half);
  const top = Math.max(0, Math.round(centre.y) - half), bottom = Math.min(before.height, Math.round(centre.y) + half);
  if (right <= left || bottom <= top) throw new Error('The impact point is outside the still');
  let changed = 0;
  for (let y = top; y < bottom; y++)
    for (let x = left; x < right; x++) {
      const offset = (y * before.width + x) * 4;
      if ([0, 1, 2].some((channel) => Math.abs(before.data[offset + channel] - after.data[offset + channel]) > CHANNEL_DELTA)) changed++;
    }
  return { region: { x: left, y: top, width: right - left, height: bottom - top }, changedPixels: changed };
}

/** A quarter of the frame around the impact, enlarged four times without filtering. */
function writeEnlargement(file, centre, outputFile) {
  const source = PNG.sync.read(readFileSync(file));
  const width = Math.floor(source.width / 4), height = Math.floor(source.height / 4);
  const left = Math.min(source.width - width, Math.max(0, Math.round(centre.x - width / 2)));
  const top = Math.min(source.height - height, Math.max(0, Math.round(centre.y - height / 2)));
  const output = new PNG({ width: width * 4, height: height * 4 });
  for (let y = 0; y < output.height; y++)
    for (let x = 0; x < output.width; x++) {
      const from = ((top + (y >> 2)) * source.width + left + (x >> 2)) * 4;
      source.data.copy(output.data, (y * output.width + x) * 4, from, from + 4);
    }
  writeFileSync(outputFile, PNG.sync.write(output));
  return outputFile;
}

// ---------------------------------------------------------------------------------- fine edit audit

/**
 * Cut the fine volumes of the live world and check what changed. Every problem is listed in
 * `failures`; the caller must fail the run when that list is not empty.
 */
export async function auditFineEdits(page, { outputDirectory, settleFrames }) {
  const facts = { failures: [], stills: [],
    thresholds: { tinyReachM: TINY_REACH_M, openingGainM: OPENING_GAIN_M, minimumOpeningRays: MINIMUM_OPENING_RAYS,
      channelDelta: CHANNEL_DELTA, minimumChangedPixels: MINIMUM_CHANGED_PIXELS } };
  const check = (passed, message) => { if (!passed) facts.failures.push(message); };
  try {
    const materials = await page.evaluate(readMaterialIds);
    // Restores traffic, weather and transient effects. The stills hide the viewmodel.
    await page.evaluate(() => window.__rumbleV4.prepareShot('shot1_upper_california_golden'));
    await page.evaluate(installAudit, { materials, worldVoxelM: WORLD_VOXEL_M });
    facts.volumes = await page.evaluate(() => window.__architectureAudit.summary());
    const facade = await page.evaluate(() => window.__architectureAudit.select('facade'));
    const lamp = await page.evaluate(() => window.__architectureAudit.select('lamp'));
    facade.reachLimitM = lamp.reachLimitM = TINY_REACH_M;
    facts.selections = { facade, lamp };

    const capture = async (name, title, selection) => {
      await page.evaluate((args) => window.__architectureAudit.still(args), { view: selection.view, frames: settleFrames });
      const file = path.join(outputDirectory, `fine_${name}.png`);
      await page.locator('#view').screenshot({ path: file });
      facts.stills.push({ name, title, file });
      return file;
    };
    const enlarge = (name, title, file, selection) => {
      const { width, height } = PNG.sync.read(readFileSync(file));
      const output = path.join(outputDirectory, `fine_${name}_enlarged.png`);
      writeEnlargement(file, projectPoint(selection.view, selection.point, width, height), output);
      facts.stills.push({ name: name + '_enlarged', title, file: output });
    };
    const cut = async (label, selection, op, settleSeconds = 0) => {
      const edit = await page.evaluate((args) => window.__architectureAudit.cut(args), { selection, op, settleSeconds });
      // The renderer keeps its own count of the cells it has meshed, where it reports one.
      if (edit.stats.fineVoxels)
        check(edit.stats.fineVoxels.after === edit.fineSolid.countedAfter,
          `${label}: the renderer holds ${edit.stats.fineVoxels.after} fine cells, the world ${edit.fineSolid.countedAfter}`);
      return edit;
    };
    const depth = () => page.evaluate((args) => window.__architectureAudit.depth(args), { selection: facade, standoffM: DEPTH_STANDOFF_M });
    const photo = (label, before, repeat, after, selection, radiusM) => {
      const difference = photoDifference(before, after, selection.view, selection.point, radiusM);
      const noisePixels = photoDifference(before, repeat, selection.view, selection.point, radiusM).changedPixels;
      const confirmed = difference.changedPixels >= noisePixels * 2 + MINIMUM_CHANGED_PIXELS;
      check(confirmed, `${label}: the stills do not show the edit (${difference.changedPixels} changed pixels, ${noisePixels} from repeating the frame)`);
      return { ...difference, noisePixels, confirmed };
    };
    const checkControl = (label, edit) => {
      check(edit.control, `${label}: no other volume lies outside the reach of the cut`);
      if (edit.control) check(edit.control.unchanged, `${label}: the control volume changed`);
    };
    const checkTiny = (label, edit) => {
      const { target } = edit;
      check(target.centreSolidBefore, `${label}: no solid fine cell at the impact point before the cut`);
      check(target.removed > 0, `${label}: no fine cells were removed`);
      check(!target.centreSolidAfter, `${label}: the fine cell at the impact point is still solid`);
      check(!target.removedBeyondReach, `${label}: not localized, ${target.removedBeyondReach} cells removed beyond ${TINY_REACH_M} m (farthest ${target.farthestRemovedM} m)`);
      check(!edit.otherVolumes.changed, `${label}: ${edit.otherVolumes.changed} volumes outside the reach changed`);
      checkControl(label, edit);
    };

    const facadeBefore = await capture('facade_before', 'Facade before', facade);
    const facadeRepeat = await capture('facade_repeat', 'Facade repeated, noise control', facade);
    const travelBefore = await depth();
    facts.facadeCut = await cut('facade cut', facade, TINY_CUT);
    checkTiny('facade cut', facts.facadeCut);
    const facadeAfter = await capture('facade_cut', 'Facade after tiny cut', facade);
    facts.facadeCut.photo = photo('facade cut', facadeBefore, facadeRepeat, facadeAfter, facade, 0.25);
    enlarge('facade_before', 'Facade before, x4', facadeBefore, facade);
    enlarge('facade_cut', 'Facade after tiny cut, x4', facadeAfter, facade);

    const lampBefore = await capture('lamp_before', 'Lamp before', lamp);
    const lampRepeat = await capture('lamp_repeat', 'Lamp repeated, noise control', lamp);
    facts.lampCut = await cut('lamp cut', lamp, TINY_CUT);
    checkTiny('lamp cut', facts.lampCut);
    const lampAfter = await capture('lamp_cut', 'Lamp after tiny cut', lamp);
    facts.lampCut.photo = photo('lamp cut', lampBefore, lampRepeat, lampAfter, lamp, 0.25);
    enlarge('lamp_before', 'Lamp before, x4', lampBefore, lamp);
    enlarge('lamp_cut', 'Lamp after tiny cut, x4', lampAfter, lamp);

    facts.breach = await cut('breach', facade, BREACH_CUT, 1.5);
    const travelAfter = await depth();
    const gains = travelAfter.map((value, index) => value - travelBefore[index]);
    facts.breach.depth = {
      rays: gains.length, spacingM: 0.1, standoffM: DEPTH_STANDOFF_M,
      openingRays: gains.filter((gain) => gain >= OPENING_GAIN_M).length,
      largestGainM: Number(Math.max(...gains).toFixed(3)),
      travelBeforeM: travelBefore, travelAfterM: travelAfter,
    };
    check(facts.breach.target.removed > facts.facadeCut.target.removed, 'breach: it did not remove more fine cells than the tiny cut');
    check(facts.breach.depth.openingRays >= MINIMUM_OPENING_RAYS,
      `breach: only ${facts.breach.depth.openingRays} rays reach ${OPENING_GAIN_M} m deeper than before`);
    checkControl('breach', facts.breach);
    const breachAfter = await capture('facade_breach', 'Facade after breach', facade);
    facts.breach.photo = photo('breach', facadeBefore, facadeRepeat, breachAfter, facade, BREACH_CUT.radiusM);
    enlarge('facade_breach', 'Breach, x4', breachAfter, facade);
  } catch (error) {
    facts.failures.push(`fine edit audit stopped: ${error.message}`);
  }
  return facts;
}
