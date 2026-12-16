// Copy-on-write instanced fine architecture and Bell Exchange GPU timing, in headless, muted Chromium
// against a Vite dev server of this checkout.
//
//   ./run_slot -- node qa/verify_v6_cow_instancing_perf.mjs [--perf-only | --proofs-only] [--only webgl2/mobile-webgl2] [--label after] [--compare artifacts/v6_perf_before.json]
//
// Without --perf-only it first proves, in Node, the quarter-turn transforms (world <-> local carve and
// sample parity for all four orientations), copy-on-write isolation across 200 instances of 12 templates,
// template deduplication in the city stream and the heap bytes those instances take in the renderer.
// It then boots the Bell Exchange stream in the browser for every backend and preset below, times the
// GPU per pass at fixed street and aerial poses, adds the same 200 instances to the live renderer and
// blasts one of them. Results go to artifacts/v6_perf_<label>.json.
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const option = (name, fallback) => {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : fallback;
};
const perfOnly = argv.includes('--perf-only');
const proofsOnly = argv.includes('--proofs-only');
const label = option('--label', 'after');
const comparePath = option('--compare', null);
/** Limit the GPU runs to one `backend/quality`, e.g. for an interleaved A/B against another checkout. */
const only = option('--only', null);
const artifacts = join(root, 'artifacts');
mkdirSync(artifacts, { recursive: true });

const results = [];
function check(name, passed, detail = '') {
  results.push({ name, passed: Boolean(passed) });
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

// ------------------------------------------------------------------------------------ GPU timing

/** Bell Exchange poses in survey coordinates (the integrated proof uses the same frame). */
const POSES = [
  ['street_lantern_alley', [164.3, 7.1, 30], [164, 9, 43], 70],
  ['street_painted_ladies', [39, 12.2, 44.8], [28, 16, 39], 69],
  ['street_studio', [70, 12, 166], [96, 10, 138], 65],
  ['street_bell', [125, 12, 120], [96, 19, 88], 58],
  ['street_quay', [176, 30, 63], [143, 7, 91], 63],
  ['aerial', [164, 179, 248], [94, 5, 87], 39],
];
/** Fixed internal scale per preset (its maximum), so timings compare across builds. */
const CONFIGURATIONS = [
  { backend: 'webgpu', quality: 'desktop-ultra', scale: 1, width: 1920, height: 1080 },
  { backend: 'webgpu', quality: 'laptop-high', scale: 0.9, width: 1600, height: 900 },
  { backend: 'webgl2', quality: 'desktop-ultra', scale: 1, width: 1920, height: 1080 },
  { backend: 'webgl2', quality: 'mobile-webgl2', scale: 0.6, width: 1280, height: 720 },
];

const HARNESS = '/__v6_harness.html';

async function bootHarness(browser, origin, configuration) {
  const context = await browser.newContext({ viewport: { width: configuration.width, height: configuration.height } });
  await context.addInitScript(() => {
    window.blockedPointerLockRequests = 0;
    Element.prototype.requestPointerLock = () => {
      window.blockedPointerLockRequests++;
      return Promise.resolve();
    };
  });
  const page = await context.newPage();
  page.setDefaultTimeout(240000);
  const errors = [];
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  page.on('pageerror', (error) => errors.push(error.stack ?? error.message));
  await page.route(origin + HARNESS, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><body style="margin:0"><canvas id="view"></canvas></body>' }),
  );
  await page.goto(origin + HARNESS);
  await page.evaluate(async (configuration) => {
    const { RumbleV4Renderer } = await import('/src/render/v4/renderer.ts');
    const { loadSanFranciscoCity } = await import('/src/voxel/city_stream.ts');
    const { extendCityView } = await import('/src/game/city/exchange_scenery.ts');
    const canvas = document.getElementById('view');
    canvas.width = configuration.width;
    canvas.height = configuration.height;
    const timings = [];
    const renderer = await RumbleV4Renderer.create(canvas, {
      forceBackend: configuration.backend,
      quality: configuration.quality,
      scale: configuration.scale,
      dynamicResolution: false,
      onGpuTiming: (sample) => timings.push(sample),
    });
    renderer.resize(configuration.width, configuration.height);
    const city = await loadSanFranciscoCity();
    // The game drops the straight road cap and the off-map district for Bell Exchange.
    await renderer.streamWorld(city);
    await renderer.finishMeshing();
    extendCityView(renderer);
    renderer.setOverheadWires(city.layout.overheadWires);
    window.v6 = { renderer, city, timings };
  }, configuration);
  return { page, context, errors };
}

/** Median GPU frame and isolated per-pass medians at each pose. */
async function timePoses(page) {
  return page.evaluate(async (poses) => {
    const { point } = await import('/src/voxel/city_survey.ts');
    const { renderer, timings } = window.v6;
    const median = (values) => {
      const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
      return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : null;
    };
    const out = {};
    for (const [name, from, to, fov] of poses) {
      renderer.setCamera(point(...from), point(...to), fov);
      renderer.resetTemporal();
      for (let i = 0; i < 40; i++) {
        renderer.update(1 / 60);
        renderer.render();
        await renderer.finish();
      }
      const first = renderer.stats().framesSubmitted;
      for (let i = 0; i < 48; i++) {
        renderer.update(1 / 60);
        renderer.render();
        await renderer.finish();
      }
      // Timestamp results arrive a few frames late.
      for (let i = 0; i < 6; i++) {
        renderer.render();
        await renderer.finish();
      }
      const frames = timings.filter((sample) => !sample.isolated && sample.frame >= first && sample.frame < first + 48);
      const profiles = [];
      for (let i = 0; i < 9; i++) {
        await renderer.profileFrame();
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (renderer.stats().passMs) profiles.push({ ...renderer.stats().passMs });
      }
      const names = new Set(profiles.flatMap((sample) => Object.keys(sample)));
      const passMs = Object.fromEntries([...names].map((pass) => [pass, median(profiles.map((sample) => sample[pass] ?? 0))]));
      const stats = renderer.stats();
      out[name] = {
        gpuMedianMs: median(frames.map((sample) => sample.elapsedMs)),
        samples: frames.length,
        passMs,
        internalSize: stats.internalSize,
        entities: stats.entities,
        entitiesOverBudget: stats.entitiesOverBudget,
        fineVolumes: stats.fineVolumes,
        fineTemplates: stats.fineTemplates,
        fineHeapBytes: stats.fineHeapBytes,
        fineDenseBytes: stats.fineDenseBytes,
        entityHeapBytes: stats.entityHeapBytes,
        entityHeapCapacityBytes: stats.entityHeapCapacityBytes,
      };
    }
    return out;
  }, POSES);
}

async function measureConfigurations(browser, origin) {
  const report = {};
  for (const configuration of CONFIGURATIONS) {
    const key = `${configuration.backend}/${configuration.quality}`;
    if (only && key !== only) continue;
    const { page, context, errors } = await bootHarness(browser, origin, configuration);
    const backend = await page.evaluate(() => window.v6.renderer.backendKind);
    check(`${key} boots on ${configuration.backend}`, backend === configuration.backend, backend);
    const poses = await timePoses(page);
    for (const [name, pose] of Object.entries(poses))
      console.log(`GPU ${key} ${name}: ${pose.gpuMedianMs?.toFixed(2)} ms  ${JSON.stringify(Object.fromEntries(Object.entries(pose.passMs).map(([k, v]) => [k, +v.toFixed(2)])))}`);
    report[key] = { configuration, poses };
    // Every fine volume is resident from boot; the sparse 4x4x4 brick heap uses RGBA32UI (4 words
    // per texel, 256 MiB max at 4096x4096) and stays within a 128 MiB budget with room for copies.
    const heap = poses.aerial ?? Object.values(poses)[0];
    const mebibytes = (bytes) => (bytes / 2 ** 20).toFixed(2);
    check(`${key}: sparse fine heap ${mebibytes(heap.fineHeapBytes)} MiB for ${heap.fineTemplates} templates (${mebibytes(heap.fineDenseBytes)} MiB dense), entity heap ${mebibytes(heap.entityHeapCapacityBytes)} MiB allocated`,
      heap.fineHeapBytes > 0 && heap.fineHeapBytes < heap.fineDenseBytes / 2 && heap.entityHeapCapacityBytes <= 128 * 1024 * 1024 &&
        Object.values(poses).every((pose) => pose.entitiesOverBudget === 0),
      `${Object.values(poses).map((pose) => pose.entities).join('/')} entities, ${Object.values(poses).map((pose) => pose.entitiesOverBudget).join('/')} over budget`);
    if (!perfOnly) report[key].instancing = await liveInstancing(page, key);
    report[key].pointerLock = await page.evaluate(() => window.blockedPointerLockRequests);
    check(`${key}: no native pointer-lock calls`, report[key].pointerLock === 0);
    check(`${key}: no console or page errors`, errors.length === 0, errors.slice(0, 3).join(' | '));
    await context.close();
  }
  return report;
}

// ------------------------------------------------------------------------------------ templates

/**
 * Body of `(VoxelVolume, n) => VoxelVolume`, shared by the Node proofs and the browser page: template
 * n is a 6.67 cm room corner with a floor slab, a back wall with windows, a partial side wall, a table,
 * a shelf that hangs from the back wall by one neck and a corner column that breaks every symmetry.
 */
const TEMPLATE_BODY = `
  const sx = 24 + (n * 7) % 21, sy = 30 + (n * 5) % 16, sz = 15 + (n * 11) % 18;
  const volume = new VoxelVolume(sx, sy, sz, 1 / 15);
  const set = (x0, y0, z0, x1, y1, z1, m) => {
    for (let z = z0; z < z1; z++) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) volume.data[x + sx * (y + sy * z)] = m;
  };
  set(0, 0, 0, sx, 3, sz, 3);
  set(0, 3, 0, sx, sy, 2, 8 + (n % 6));
  for (let w = 0; w < 3; w++) {
    const x0 = 3 + w * Math.floor((sx - 6) / 3);
    set(x0 + 1, 10, 0, x0 + 5, 18, 2, n % 2 ? 17 : 0);
  }
  set(0, 3, 2, 2, Math.floor(sy * 0.6), Math.floor(sz * 0.7), 6);
  const tx = Math.floor(sx / 2) - 4, tz = Math.floor(sz / 2);
  for (const [lx, lz] of [[tx, tz], [tx + 7, tz], [tx, tz + 4], [tx + 7, tz + 4]]) set(lx, 3, lz, lx + 1, 11, lz + 1, 15);
  set(tx, 11, tz, tx + 8, 12, tz + 5, 16);
  const shelf = sy - 8, mid = Math.floor(sx / 2);
  set(mid - 1, shelf, 2, mid + 1, shelf + 2, 4, 14);
  set(4, shelf, 4, sx - 4, shelf + 2, sz - 3, 16);
  set(sx - 3, 3, sz - 3, sx - 1, sy - 2, sz - 1, 7);
  return volume;`;
const TEMPLATE_COUNT = 12;
const INSTANCE_COUNT = 200;
const KINDS = [['interior', 20], ['facade', 40], ['prop', 25]];

function fnv(bytes) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) hash = Math.imul(hash ^ bytes[i], 0x01000193);
  return hash >>> 0;
}

// ------------------------------------------------------------------------------------ Node proofs

async function nodeProofs() {
  const { build } = await import('esbuild');
  const bundle = await build({
    stdin: {
      contents: `
        export * from './src/voxel/architectural_detail';
        export { encodeArchitecturalDetails, decodeArchitecturalDetails, decodeSpawn } from './src/voxel/city_stream';
        export { SharedVoxelStore } from './src/game/city/shared_voxel_store';
        export { VoxelVolume } from './src/voxel/sculpt';
        export { VoxelWorld, WORLD_ORIGIN } from './src/voxel/world';
        export { invert } from './src/render/v4/math';
        export { VOXEL_SIZE_M } from './src/shared/v4_protocol';
      `,
      resolveDir: root,
    },
    write: false, bundle: true, platform: 'node', format: 'esm', logLevel: 'error',
  });
  const V = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
  const buildTemplate = new Function('VoxelVolume', 'n', TEMPLATE_BODY).bind(null, V.VoxelVolume);
  const report = {};

  /** Lattice-aligned world corner of world voxel (i, j, k). */
  const corner = (i, j, k) => [V.WORLD_ORIGIN[0] + i * V.VOXEL_SIZE_M, V.WORLD_ORIGIN[1] + j * V.VOXEL_SIZE_M, V.WORLD_ORIGIN[2] + k * V.VOXEL_SIZE_M];
  /** A one-voxel 20 cm floor under the placed footprint of a detail. */
  function floorUnder(world, detail) {
    const [min, max] = V.detailBounds(detail);
    const j = Math.round((min[1] - V.WORLD_ORIGIN[1]) / V.VOXEL_SIZE_M) - 1;
    for (let i = Math.floor((min[0] - V.WORLD_ORIGIN[0]) / V.VOXEL_SIZE_M); i * V.VOXEL_SIZE_M < max[0] - V.WORLD_ORIGIN[0]; i++)
      for (let k = Math.floor((min[2] - V.WORLD_ORIGIN[2]) / V.VOXEL_SIZE_M); k * V.VOXEL_SIZE_M < max[2] - V.WORLD_ORIGIN[2]; k++) world.set(i, j, k, 3);
  }
  /**
   * The template turned by an independent rule (one turn takes local +X to world -Z and local +Z to
   * world +X about the volume's centre), stored unturned. The reference every turned detail must match.
   */
  function turnedCopy(volume, turns) {
    const { sx, sy, sz } = volume;
    const odd = turns % 2 === 1;
    const out = new V.VoxelVolume(odd ? sz : sx, sy, odd ? sx : sz, volume.voxelSizeM);
    for (let z = 0; z < sz; z++)
      for (let y = 0; y < sy; y++)
        for (let x = 0; x < sx; x++) {
          let u = x + 0.5 - sx / 2, w = z + 0.5 - sz / 2;
          for (let t = 0; t < turns; t++) [u, w] = [w, -u];
          out.setVoxel(Math.round(u + out.sx / 2 - 0.5), y, Math.round(w + out.sz / 2 - 0.5), volume.getVoxel(x, y, z));
        }
    return out;
  }
  const placed = (detail) => {
    const { dims } = V.placementOf(detail);
    const cells = new Uint8Array(dims[0] * dims[1] * dims[2]);
    let n = 0;
    for (let c = 0; c < dims[2]; c++)
      for (let b = 0; b < dims[1]; b++)
        for (let a = 0; a < dims[0]; a++) cells[n++] = detail.volume.getVoxel(...V.localCell(detail, a, b, c));
    return cells;
  };
  const transform = (m, p, w = 1) => [0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r] * w);
  let seed = 12345;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);

  // 1. Every quarter turn against an explicitly turned, unturned copy in its own identical world.
  const template = buildTemplate(3);
  const pristine = template.data.slice();
  const orientation = [];
  for (const turns of [0, 1, 2, 3]) {
    const origin = corner(410, 300, 400);
    const turned = { kind: 'interior', origin, volume: template, quarterTurns: turns, shared: true };
    const reference = { kind: 'interior', origin, volume: turnedCopy(template, turns) };
    const worlds = [new V.VoxelWorld(), new V.VoxelWorld()];
    worlds[0].architecturalDetails.push(turned);
    worlds[1].architecturalDetails.push(reference);
    for (const world of worlds) {
      floorUnder(world, world.architecturalDetails[0]);
      V.primeArchitecturalDetails(world);
    }
    const row = { turns, placedEqual: false, matrixCells: 0, samples: 0, rays: 0, rayHits: 0, ops: [] };
    row.placedEqual = Buffer.compare(placed(turned), reference.volume.data) === 0;
    const bounds = V.detailBounds(turned), referenceBounds = V.detailBounds(reference);
    row.boundsEqual = bounds.flat().every((value, n) => Math.abs(value - referenceBounds.flat()[n]) < 1e-9);
    // The model matrix takes each local cell centre to the reference cell holding the same byte.
    const model = V.placementMatrix(turned);
    const { sx, sy, sz } = template;
    let matrixMismatches = 0;
    for (let z = 0; z < sz; z++)
      for (let y = 0; y < sy; y++)
        for (let x = 0; x < sx; x++) {
          const world = transform(model, [x + 0.5, y + 0.5, z + 0.5]);
          const cell = world.map((value, axis) => Math.floor((value - origin[axis]) / template.voxelSizeM));
          if (reference.volume.getVoxel(...cell) !== template.getVoxel(x, y, z) || V.placedCell(turned, x, y, z).join() !== cell.join()) matrixMismatches++;
          row.matrixCells++;
        }
    row.matrixMismatches = matrixMismatches;
    // Point samples: same material, and the local cell turns into the reference cell.
    let sampleMismatches = 0;
    const size = [bounds[1][0] - bounds[0][0], bounds[1][1] - bounds[0][1], bounds[1][2] - bounds[0][2]];
    for (let n = 0; n < 4000; n++) {
      const p = [0, 1, 2].map((axis) => bounds[0][axis] - 0.1 + random() * (size[axis] + 0.2));
      const a = V.sampleArchitecturalDetails(worlds[0], p), b = V.sampleArchitecturalDetails(worlds[1], p);
      if (!a !== !b || (a && (a.material !== b.material || a.scorched !== b.scorched || V.placedCell(turned, ...a.cell).join() !== b.cell.join()))) sampleMismatches++;
      row.samples++;
    }
    row.sampleMismatches = sampleMismatches;
    // Rays marched in local space through worldToLocal (the matrix the GPU traces with) against the reference.
    const worldToLocal = V.invert(new Float32Array(16), model);
    let rayMismatches = 0;
    for (let n = 0; n < 96; n++) {
      const from = [0, 1, 2].map((axis) => bounds[0][axis] - 1 + random() * (size[axis] + 2));
      const to = [0, 1, 2].map((axis) => bounds[0][axis] + random() * size[axis]);
      const length = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]) * 1.5;
      const direction = to.map((value, axis) => (value - from[axis]) / length * 1.5);
      const step = template.voxelSizeM / 7;
      let hitA = null, hitB = null;
      for (let t = random() * step; t < length && !(hitA && hitB); t += step) {
        const p = from.map((value, axis) => value + direction[axis] * t);
        const fine = p.map((value, axis) => (value - origin[axis]) / template.voxelSizeM);
        if (fine.some((value) => Math.abs(value - Math.round(value)) < 2e-3)) continue;
        const local = transform(worldToLocal, p).map(Math.floor);
        if (!hitA && template.getVoxel(...local)) hitA = { t, cell: V.placedCell(turned, ...local).join() };
        if (!hitB && reference.volume.getVoxel(...fine.map(Math.floor))) hitB = { t, cell: fine.map(Math.floor).join() };
      }
      row.rays++;
      if (hitA) row.rayHits++;
      if (!hitA !== !hitB || (hitA && (hitA.t !== hitB.t || hitA.cell !== hitB.cell))) rayMismatches++;
    }
    row.rayMismatches = rayMismatches;
    // Carves: a sphere, a beam, then a cut through the shelf neck that must drop the whole shelf.
    const at = (lx, ly, lz) => transform(model, [lx, ly, lz]);
    const mid = Math.floor(sx / 2), shelf = sy - 8;
    const ops = [
      { kind: 'sphere', center: at(sx * 0.3, 6, sz * 0.6), radiusM: 0.35, strength: 2, seed: 7, exposeStuds: true },
      { kind: 'beam', start: at(-8, sy * 0.45, sz * 0.4), end: at(sx + 8, sy * 0.5, sz * 0.5), radiusM: 0.12, strength: 1.5 },
      { kind: 'sphere', center: at(mid, shelf + 1, 3), radiusM: 0.2, strength: 3, seed: 11, scorchRadiusM: 0.2 },
    ];
    const farShelf = [mid, shelf, sz - 4];
    row.shelfBefore = template.getVoxel(...farShelf) !== 0;
    for (const op of ops) {
      const prior = reference.volume.data.slice();
      const a = V.carveArchitecturalDetails(worlds[0], op), b = V.carveArchitecturalDetails(worlds[1], op);
      // Debris samples are every nth removed cell in visit order, which follows storage order, so a
      // turned volume samples different cells. Each must still be a cell the reference lost, in its material.
      const debrisValid = (result) => result.samples.every(({ position, material }) => {
        const index = reference.volume.data.length && position
          .map((value, axis) => Math.floor((value - origin[axis]) / template.voxelSizeM))
          .reduce((sum, cell, axis) => sum + cell * [1, reference.volume.sx, reference.volume.sx * reference.volume.sy][axis], 0);
        return prior[index] !== 0 && reference.volume.data[index] === 0 && (prior[index] & 63) === material;
      });
      row.ops.push({
        kind: op.kind, removed: a.removed, referenceRemoved: b.removed, debris: a.samples.length, referenceDebris: b.samples.length,
        equal: a.removed === b.removed && a.changed.length === b.changed.length && a.samples.length === b.samples.length && debrisValid(a) && debrisValid(b) &&
          Buffer.compare(placed(turned), reference.volume.data) === 0,
      });
    }
    row.shelfDropped = turned.volume.getVoxel(...farShelf) === 0;
    row.copied = turned.volume !== template;
    row.templateUntouched = Buffer.compare(template.data, pristine) === 0;
    orientation.push(row);
    check(
      `quarterTurns ${turns}: placed cells, matrix, bounds, ${row.samples} samples and ${row.rays} rays match the explicitly turned volume`,
      row.placedEqual && row.boundsEqual && !row.matrixMismatches && !row.sampleMismatches && !row.rayMismatches && row.rayHits > 20,
      `matrix ${row.matrixMismatches}, samples ${row.sampleMismatches}, rays ${row.rayMismatches} of ${row.rays} (${row.rayHits} hits)`,
    );
    check(
      `quarterTurns ${turns}: sphere, beam and neck carves remove the same cells and debris; the cut shelf drops; the template is copied, not written`,
      row.ops.every((op) => op.equal && op.removed > 0) && row.shelfBefore && row.shelfDropped && row.copied && row.templateUntouched,
      row.ops.map((op) => `${op.kind} ${op.removed}/${op.referenceRemoved}`).join(', '),
    );
  }
  report.orientation = orientation;

  // 2. 200 instances of 12 templates, every template in all four turns, on one 20 cm floor each.
  const templates = Array.from({ length: TEMPLATE_COUNT }, (_, n) => buildTemplate(n));
  const snapshots = templates.map((volume) => fnv(volume.data));
  const world = new V.VoxelWorld();
  for (let n = 0; n < INSTANCE_COUNT; n++) {
    const [kind, cullDistanceM] = KINDS[n % KINDS.length];
    const detail = {
      kind, origin: corner(20 + (n % 20) * 40, 320, 20 + Math.floor(n / 20) * 40), volume: templates[n % TEMPLATE_COUNT],
      quarterTurns: Math.floor(n / TEMPLATE_COUNT) % 4, cullDistanceM, shared: true,
    };
    world.architecturalDetails.push(detail);
    floorUnder(world, detail);
  }
  V.primeArchitecturalDetails(world);
  const details = world.architecturalDetails;
  const orientations = new Set(details.map((detail) => `${templates.indexOf(detail.volume)}:${detail.quarterTurns}`));
  const uniqueBytes = templates.reduce((sum, volume) => sum + volume.data.length, 0);
  const placedBytes = details.reduce((sum, detail) => sum + detail.volume.data.length, 0);
  check('200 details place 12 templates, every template in all 4 quarter turns', new Set(details.map((detail) => detail.volume)).size === 12 && orientations.size === 48,
    `${orientations.size} template-turn pairs`);
  report.heap = { instances: INSTANCE_COUNT, templates: TEMPLATE_COUNT, uniqueBytes, bytesIfCopied: placedBytes };
  check('cell bytes scale with unique templates, not instances', uniqueBytes * 10 < placedBytes, `${uniqueBytes} B for 200 instances; ${placedBytes} B if each held a copy`);

  const target = details[137];
  const copies = V.copyOnWriteStatistics.copies, bytes = V.copyOnWriteStatistics.bytes;
  const [low, high] = V.detailBounds(target);
  const centre = low.map((value, axis) => (value + high[axis]) / 2);
  const blast = V.carveArchitecturalDetails(world, { kind: 'sphere', center: centre, radiusM: 0.6, strength: 2, seed: 5 });
  const again = V.carveArchitecturalDetails(world, { kind: 'sphere', center: [centre[0], centre[1] + 0.4, centre[2]], radiusM: 0.4, strength: 2, seed: 6 });
  const untouched = details.filter((detail) => detail !== target && detail.volume === templates[details.indexOf(detail) % TEMPLATE_COUNT] && detail.shared).length;
  report.copyOnWrite = {
    removed: blast.removed, changed: blast.changed.length, copies: V.copyOnWriteStatistics.copies - copies,
    copiedBytes: V.copyOnWriteStatistics.bytes - bytes, secondBlastRemoved: again.removed, untouched,
    templatesUnchanged: templates.every((volume, n) => fnv(volume.data) === snapshots[n]),
  };
  check(
    'blasting 1 of 200 clones only that instance; 199 still share untouched templates; a second blast on it copies nothing',
    blast.changed.length === 1 && blast.changed[0] === target && report.copyOnWrite.copies === 1 && untouched === 199 &&
      report.copyOnWrite.templatesUnchanged && target.volume !== templates[137 % TEMPLATE_COUNT] && !target.shared && again.removed > 0,
    `removed ${blast.removed} + ${again.removed} cells, ${report.copyOnWrite.copies} copy of ${report.copyOnWrite.copiedBytes} B, ${untouched} untouched`,
  );

  // 3. The city stream carries each template once and decodes instances onto shared volumes.
  const fresh = details.map((detail, n) => ({ ...detail, volume: n === 137 ? templates[137 % TEMPLATE_COUNT] : detail.volume, shared: true }));
  const encoded = V.encodeArchitecturalDetails(fresh);
  const decoded = V.decodeArchitecturalDetails(JSON.parse(JSON.stringify(encoded.details)), encoded.templates, encoded.runs);
  const decodedVolumes = new Set(decoded.map((detail) => detail.volume));
  const roundTrip = decoded.every((detail, n) => Buffer.compare(detail.volume.data, fresh[n].volume.data) === 0 && detail.kind === fresh[n].kind &&
    (detail.quarterTurns ?? 0) === fresh[n].quarterTurns && detail.cullDistanceM === fresh[n].cullDistanceM && detail.origin.join() === fresh[n].origin.join());
  report.stream = { details: encoded.details.length, templates: encoded.templates.length, runBytes: encoded.runs.byteLength, decodedVolumes: decodedVolumes.size };
  check('stream encodes 200 instances as 12 templates and decodes them onto 12 shared volumes', encoded.templates.length === 12 && decodedVolumes.size === 12 && roundTrip,
    `${encoded.runs.byteLength} B of runs`);

  const { gunzipSync } = await import('node:zlib');
  const spawn = V.decodeSpawn(gunzipSync(readFileSync(join(root, 'src/voxel/city_data/san_francisco_spawn.bin'))));
  const cityDetails = spawn.world.architecturalDetails;
  const distinctContents = new Set(cityDetails.map((detail) => `${detail.volume.sx},${detail.volume.sy},${detail.volume.sz},${detail.volume.voxelSizeM}:${fnv(detail.volume.data)}`)).size;
  const cityVolumes = new Set(cityDetails.map((detail) => detail.volume)).size;
  const cityEncoded = V.encodeArchitecturalDetails(cityDetails);
  const cityBack = V.decodeArchitecturalDetails(JSON.parse(JSON.stringify(cityEncoded.details)), cityEncoded.templates, cityEncoded.runs);
  report.city = {
    details: cityDetails.length, volumes: cityVolumes, distinctContents,
    uniqueBytes: [...new Set(cityDetails.map((detail) => detail.volume))].reduce((sum, volume) => sum + volume.data.length, 0),
    placedBytes: cityDetails.reduce((sum, detail) => sum + detail.volume.data.length, 0), templates: cityEncoded.templates.length,
  };
  check('Bell Exchange stream shares every byte-identical fine volume and round-trips through templates',
    cityVolumes === distinctContents && cityEncoded.templates.length === distinctContents &&
      cityBack.every((detail, n) => Buffer.compare(detail.volume.data, cityDetails[n].volume.data) === 0 && detail.origin.join() === cityDetails[n].origin.join()),
    `${cityDetails.length} details on ${cityVolumes} volumes, ${report.city.uniqueBytes} of ${report.city.placedBytes} B`);

  // 4. The simulation store edits through copy on write and its reset returns every detail to its template.
  for (const [n, detail] of fresh.entries()) world.architecturalDetails[n] = detail;
  const store = new V.SharedVoxelStore(world);
  const victim = world.architecturalDetails[41];
  const [vLow, vHigh] = V.detailBounds(victim);
  const cell = [(vLow[0] + vHigh[0]) / 2, vLow[1] + 0.1, (vLow[2] + vHigh[2]) / 2].map((value, axis) => Math.floor((value - V.WORLD_ORIGIN[axis]) / V.VOXEL_SIZE_M));
  const storeCopies = V.copyOnWriteStatistics.copies;
  const before = store.material(...cell);
  store.clear(...cell);
  const afterClear = { copies: V.copyOnWriteStatistics.copies - storeCopies, changed: [...store.changedDetails], own: victim.volume !== templates[41 % TEMPLATE_COUNT] };
  store.reset();
  report.store = {
    material: before, copies: afterClear.copies, changed: afterClear.changed.length,
    restored: world.architecturalDetails.every((detail, n) => detail.volume === templates[n % TEMPLATE_COUNT] && detail.shared),
    templatesUnchanged: templates.every((volume, n) => fnv(volume.data) === snapshots[n]),
  };
  check('SharedVoxelStore clears a fine cell through one copy and reset restores all 200 details to their templates',
    before !== 0 && afterClear.copies === 1 && afterClear.own && afterClear.changed.length === 1 && afterClear.changed[0] === victim &&
      report.store.restored && report.store.templatesUnchanged, JSON.stringify(report.store));
  return report;
}

// ------------------------------------------------------------------------------------ live instancing

/**
 * Add the 200 instances to the live Bell Exchange renderer on the street in front of a pose, time the
 * GPU with and without them, blast the nearest one and check that only it was copied and re-meshed.
 */
async function liveInstancing(page, key) {
  const result = await page.evaluate(async ({ body, templateCount, instanceCount, kinds }) => {
    const { VoxelVolume } = await import('/src/voxel/sculpt.ts');
    const { copyOnWriteStatistics, detailBounds } = await import('/src/voxel/architectural_detail.ts');
    const { sparseVolumeWords } = await import('/src/render/v4/sparse_bricks.ts');
    const heapBytes = (volume) => sparseVolumeWords(volume) * 4;
    const { streetElevationAt } = await import('/src/sim/v4/terrain.ts');
    const { point } = await import('/src/voxel/city_survey.ts');
    const { WORLD_ORIGIN } = await import('/src/voxel/world.ts');
    const { renderer, city, timings } = window.v6;
    const world = city.world;
    const buildTemplate = new Function('VoxelVolume', 'n', body).bind(null, VoxelVolume);
    const median = (values) => {
      const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
      return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : null;
    };
    const from = point(164.3, 7.1, 30), to = point(164, 9, 43);
    async function frameTime() {
      renderer.setCamera(from, to, 70);
      renderer.resetTemporal();
      for (let i = 0; i < 40; i++) {
        renderer.update(1 / 60);
        renderer.render();
        await renderer.finish();
      }
      const first = renderer.stats().framesSubmitted;
      for (let i = 0; i < 48; i++) {
        renderer.update(1 / 60);
        renderer.render();
        await renderer.finish();
      }
      for (let i = 0; i < 6; i++) {
        renderer.render();
        await renderer.finish();
      }
      const frame = median(timings.filter((sample) => !sample.isolated && sample.frame >= first && sample.frame < first + 48).map((sample) => sample.elapsedMs));
      // Per-pass minimum over isolated profiles: the least contended estimate on a shared GPU.
      const passes = {};
      for (let i = 0; i < 7; i++) {
        await renderer.profileFrame();
        await new Promise((resolve) => setTimeout(resolve, 0));
        for (const [pass, ms] of Object.entries(renderer.stats().passMs ?? {})) passes[pass] = Math.min(passes[pass] ?? Infinity, ms);
      }
      profiles.push(Object.fromEntries(Object.entries(passes).filter(([, ms]) => ms >= 0.05).map(([pass, ms]) => [pass, +ms.toFixed(2)])));
      return frame;
    }
    const profiles = [];
    const fnv = (bytes) => {
      let hash = 0x811c9dc5;
      for (let i = 0; i < bytes.length; i++) hash = Math.imul(hash ^ bytes[i], 0x01000193);
      return hash >>> 0;
    };
    const lattice = (value, axis) => WORLD_ORIGIN[axis] + Math.round((value - WORLD_ORIGIN[axis]) / 0.2) * 0.2;
    const baseMs = await frameTime();
    const baseStats = renderer.stats();
    const templates = Array.from({ length: templateCount }, (_, n) => buildTemplate(n));
    const snapshots = templates.map((volume) => fnv(volume.data));
    // A 20 x 10 grid, 6 m apart, on the street ahead of the lantern alley camera.
    const added = [];
    for (let n = 0; n < instanceCount; n++) {
      const [kind, cullDistanceM] = kinds[n % kinds.length];
      const x = lattice(from[0] - 57 + (n % 20) * 6, 0), z = lattice(from[2] + 3 + Math.floor(n / 20) * 6, 2);
      const y = lattice(streetElevationAt(x + 1, z + 1), 1);
      added.push({ kind, origin: [x, y, z], volume: templates[n % templateCount], quarterTurns: Math.floor(n / templateCount) % 4, cullDistanceM, shared: true });
    }
    // The city's own details keep their volumes unless the blast below reaches one of them too.
    const resident = world.architecturalDetails.map((detail) => [detail, detail.volume]);
    world.architecturalDetails.push(...added);
    const addStart = performance.now();
    renderer.syncArchitecturalDetails();
    const addMs = performance.now() - addStart;
    const loadMs = await frameTime();
    const loaded = renderer.stats();
    // Blast the nearest instance the camera draws.
    const distance = (detail) => {
      const [min, max] = detailBounds(detail);
      return Math.hypot(...[0, 1, 2].map((axis) => Math.max(min[axis] - from[axis], 0, from[axis] - max[axis])));
    };
    const target = added.slice().sort((a, b) => distance(a) - distance(b))[0];
    const template = target.volume;
    const [min, max] = detailBounds(target);
    const copies = copyOnWriteStatistics.copies;
    const blast = renderer.blast(
      { kind: 'sphere', center: [(min[0] + max[0]) / 2, min[1] + 1.2, (min[2] + max[2]) / 2], radiusM: 0.6, strength: 2, seed: 5 },
      { fireball: false, debrisEnergy: 0 },
    );
    await renderer.finishMeshing();
    const blastMs = await frameTime();
    const after = renderer.stats();
    const id = renderer.architecture.get(target);
    const entity = renderer.entities.get(id);
    const untouched = added.filter((detail, n) => detail !== target && detail.volume === templates[n % templateCount] && detail.shared).length;
    // City details inside the blast copy on write as well; each must own a fresh copy of its template.
    const cityCopied = resident.filter(([detail, volume]) => detail.volume !== volume);
    // A copy adds a template to the heap while its old template still has other users; otherwise it
    // replaces the old template in place so the net heap delta is (new - old).
    const stillShared = cityCopied.filter(([, volume]) => world.architecturalDetails.some((other) => other.volume === volume));
    const stillSharedSet = new Set(stillShared.map(([detail]) => detail));
    const cityCopiedBytes = cityCopied.reduce(
      (sum, [detail, oldVolume]) => sum + heapBytes(detail.volume) - (stillSharedSet.has(detail) ? 0 : heapBytes(oldVolume)),
      0,
    );
    return {
      baseMs, loadMs, blastMs, addMs, passMs: { base: profiles[0], loaded: profiles[1], blasted: profiles[2] },
      before: { fineVolumes: baseStats.fineVolumes, fineTemplates: baseStats.fineTemplates, fineHeapBytes: baseStats.fineHeapBytes, entities: baseStats.entities },
      loaded: {
        fineVolumes: loaded.fineVolumes, fineTemplates: loaded.fineTemplates, fineHeapBytes: loaded.fineHeapBytes, fineCulled: loaded.fineCulled,
        entities: loaded.entities, entitiesOverBudget: loaded.entitiesOverBudget, entityQuadsDrawn: loaded.entityQuadsDrawn, entityQuadsSkipped: loaded.entityQuadsSkipped,
      },
      after: { fineVolumes: after.fineVolumes, fineTemplates: after.fineTemplates, fineHeapBytes: after.fineHeapBytes, entitiesOverBudget: after.entitiesOverBudget },
      templateBytes: templates.reduce((sum, volume) => sum + heapBytes(volume), 0),
      targetBytes: heapBytes(target.volume),
      targetDistance: distance(target),
      fineRemoved: blast.fineRemoved, copies: copyOnWriteStatistics.copies - copies,
      cityCopies: cityCopied.length, cityCopiesAdded: stillShared.length,
      cityCopiedBytes,
      cityCopiesOwned: cityCopied.every(([detail]) => !detail.shared),
      copied: target.volume !== template && !target.shared, untouched,
      templatesUnchanged: templates.every((volume, n) => fnv(volume.data) === snapshots[n]),
      meshUpdated: Boolean(entity) && entity.volume === target.volume && entity.geometry !== renderer.geometry.get(template) &&
        entity.geometry.solidVoxels === target.volume.solidCount && entity.geometry.solidVoxels < template.solidCount,
    };
  }, { body: TEMPLATE_BODY, templateCount: TEMPLATE_COUNT, instanceCount: INSTANCE_COUNT, kinds: KINDS });
  const shot = join(artifacts, `v6_instancing_${key.replace('/', '_')}.png`);
  await page.screenshot({ path: shot });
  console.log(`instancing ${key}: ${JSON.stringify(result)}`);
  check(`${key}: 200 instances add ${result.loaded.fineTemplates - result.before.fineTemplates} templates and ${result.loaded.fineHeapBytes - result.before.fineHeapBytes} heap bytes`,
    result.loaded.fineVolumes - result.before.fineVolumes === INSTANCE_COUNT && result.loaded.fineTemplates - result.before.fineTemplates === TEMPLATE_COUNT &&
      result.loaded.fineHeapBytes - result.before.fineHeapBytes === result.templateBytes,
    `${result.templateBytes} B of templates; ${result.loaded.fineCulled} culled by distance, ${result.loaded.entitiesOverBudget} over the entity budget`);
  // The blast may also reach a city facade beside the instance; that detail copies on its own.
  check(`${key}: blasting the nearest instance copies only it, re-meshes it on the GPU and leaves 199 on untouched templates`,
    result.fineRemoved > 0 && result.copies === 1 + result.cityCopies && result.cityCopiesOwned && result.copied && result.untouched === 199 &&
      result.templatesUnchanged && result.meshUpdated &&
      result.after.fineTemplates === result.loaded.fineTemplates + 1 + result.cityCopiesAdded &&
      result.after.fineHeapBytes === result.loaded.fineHeapBytes + result.targetBytes + result.cityCopiedBytes,
    `${result.fineRemoved} cells removed ${result.targetDistance.toFixed(1)} m away, ${result.copies} copies (${result.cityCopies} of city details)`);
  check(`${key}: GPU frame time with 200 instances ${result.loadMs?.toFixed(2)} ms (without ${result.baseMs?.toFixed(2)} ms, after blast ${result.blastMs?.toFixed(2)} ms)`,
    Number.isFinite(result.loadMs) && result.loadMs < result.baseMs * 1.25 + 1);
  return result;
}

// ------------------------------------------------------------------------------------ run

if (proofsOnly) {
  const proofs = await nodeProofs();
  writeFileSync(join(artifacts, `v6_proofs_${label}.json`), JSON.stringify(proofs, null, 2));
  const failed = results.filter((result) => !result.passed).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}

const server = await createServer({ root, logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const origin = server.resolvedUrls.local[0].replace(/\/$/, '');
const browser = await chromium.launch({
  headless: true,
  channel: 'chromium',
  args: ['--mute-audio', '--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'],
});
let report = null;
try {
  const proofs = perfOnly ? null : await nodeProofs();
  report = await measureConfigurations(browser, origin);
  if (proofs) report.proofs = proofs;
} catch (error) {
  check('run completes', false, error.stack ?? error.message);
} finally {
  await browser.close();
  await server.close();
}
if (report && comparePath) {
  // Before-vs-after per configuration and pose: median GPU frame and the isolated per-pass medians.
  const before = JSON.parse(readFileSync(join(root, comparePath), 'utf8'));
  report.comparison = {};
  for (const [key, entry] of Object.entries(report)) {
    if (!entry?.poses || !before[key]?.poses) continue;
    report.comparison[key] = {};
    for (const [pose, after] of Object.entries(entry.poses)) {
      const prior = before[key].poses[pose];
      if (!prior) continue;
      const passes = Object.fromEntries([...new Set([...Object.keys(prior.passMs), ...Object.keys(after.passMs)])]
        .map((pass) => [pass, [+(prior.passMs[pass] ?? 0).toFixed(2), +(after.passMs[pass] ?? 0).toFixed(2)]])
        .filter(([, [a, b]]) => a >= 0.1 || b >= 0.1));
      report.comparison[key][pose] = { gpuMedianMs: [+prior.gpuMedianMs.toFixed(2), +after.gpuMedianMs.toFixed(2)], passMs: passes };
      console.log(`COMPARE ${key} ${pose}: ${prior.gpuMedianMs.toFixed(2)} -> ${after.gpuMedianMs.toFixed(2)} ms  ` +
        Object.entries(passes).map(([pass, [a, b]]) => `${pass} ${a}->${b}`).join(', '));
    }
  }
}
if (report) {
  const path = join(artifacts, `v6_perf_${label}.json`);
  writeFileSync(path, JSON.stringify(report, null, 2));
  console.log('wrote', path);
}
const failed = results.filter((result) => !result.passed).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
