// Walkthrough photographs of Nob Hill and Chinatown architecture: Painted Lady roofs, the gallery and
// bakery interiors, the Chinatown shopfronts and their signboards, in headless, muted Chromium
// against a Vite dev server of this checkout. Poses are derived from the survey parcels.
//
//   ./run_slot -- node qa/capture_nob_chinatown_walkthrough.mjs [--label after] [--backend webgpu|webgl2] [--only name,name]
//
// Writes artifacts/walkthrough_<label>/<pose>.png.
import { mkdirSync } from 'node:fs';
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
const label = option('--label', 'after');
const backend = option('--backend', 'webgpu');
const only = option('--only', null)?.split(',');
const output = join(root, 'artifacts', `walkthrough_${label}`);
mkdirSync(output, { recursive: true });

/**
 * Body of `(parcels, street) => [name, from, to, fov][]` in survey metres, evaluated in the page.
 * `lot(id)` returns a parcel; eye height is 1.6 m above the floor or ground under the eye.
 */
const POSES = `
const lot = (id) => parcels[id];
const poses = [];
const add = (name, from, to, fov = 70) => poses.push([name, from, to, fov]);
// Painted Lady rooftops: the deck, the stair bulkhead and the chimney.
for (const id of [8, 2, 13, 14]) {
  const v = lot(id);
  add('victorian_roof_' + id, [v.x + 6.6, v.roof + 1.7, v.z + 11.5], [v.x + 2.2, v.roof + 0.6, v.z + 4]);
}
{
  const v = lot(8);
  add('victorian_roof_8_reverse', [v.x + 1.2, v.roof + 1.7, v.z + 1.2], [v.x + 5.5, v.roof + 0.4, v.z + 10]);
  add('victorian_top_floor_stair_8', [v.x + 6.6, v.roof - 4 + 1.6, v.z + 6.6], [v.x + 2.2, v.roof - 4 + 2.4, v.z + 6]);
  add('victorian_rear_13', [lot(13).x + 3.8, lot(13).base + 3, lot(13).z - 9], [lot(13).x + 4, lot(13).base + 5, lot(13).z + 2]);
  add('victorian_east_14', [lot(14).east + 8, lot(14).base + 3, lot(14).z + 6], [lot(14).east, lot(14).base + 5, lot(14).z + 8]);
}
// The red-brick gallery interior (lot 18), both ways along its length, and its roof.
{
  const g = lot(18);
  add('gallery_interior_north', [g.x + 1.6, g.base + 1.6, g.south - 1.6], [g.x + 6, g.base + 1.3, g.z + 4]);
  add('gallery_interior_south', [g.east - 1.6, g.base + 1.6, g.z + 2], [g.x + 3, g.base + 1.2, g.south - 6]);
  add('gallery_upper_floor', [g.x + 1.6, g.base + 5.6, g.south - 1.6], [g.x + 6, g.base + 5.3, g.z + 4]);
  add('gallery_roof', [g.east - 1, g.roof + 1.7, g.south - 1], [g.x + 3, g.roof, g.z + 6]);
}
// Bakery 15: the north doorway of image 3, its interior, its roof.
for (const id of [15, 16, 17]) {
  const b = lot(id);
  const length = b.east - b.x, count = Math.max(2, Math.floor(length / 3));
  const entry = Math.round(((Math.floor(count / 2) + 0.5) * length / count) * 5) / 5;
  const door = b.east - entry;
  add('bakery_' + id + '_north_door', [door - 1.5, street(door) + 1.7, b.z - 3.5], [door + 0.5, b.base + 1.6, b.z + 3]);
  add('bakery_' + id + '_interior', [door, b.base + 1.6, b.z + 1.2], [door - 1, b.base + 1.1, b.south - 2]);
  add('bakery_' + id + '_counter', [b.x + (b.east - b.x) / 2, b.base + 1.6, b.south - 1.2], [b.x + (b.east - b.x) / 2, b.base + 1.0, b.z + 2]);
  add('bakery_' + id + '_roof', [b.east - 1, b.roof + 1.7, b.south - 1], [b.x + 3, b.roof, b.z + 3]);
}
// Chinatown shop fronts, signboards, interiors and roofs (lots 20 .. 29).
for (const id of [20, 22, 24, 26]) {
  const s = lot(id);
  const cx = (s.x + s.east) / 2;
  // Lot 20's north side faces the Lantern Gate's colonnade, so its front is taken from the south.
  if (id === 20) add('chinatown_front_' + id, [cx - 2, street(cx) + 1.7, s.south + 3.6], [cx, s.base + 3, s.south]);
  else add('chinatown_front_' + id, [cx - 2, street(cx) + 1.7, s.z - 3.6], [cx, s.base + 4, s.z]);
  add('chinatown_interior_' + id, [cx, s.base + 1.6, s.z + 1.2], [cx - 2, s.base + 1.2, s.south - 2]);
  add('chinatown_counter_' + id, [cx, s.base + 1.6, s.south - 1.2], [cx, s.base + 1.0, s.z + 2]);
  add('chinatown_roof_' + id, [s.east - 1, s.roof + 1.7, s.south - 1], [s.x + 3, s.roof, s.z + 3]);
}
// Shop 22's return faces by the Chinatown bridge: from the east alley and from the south-west.
{
  const s = lot(22);
  add('chinatown_return_22_east', [s.east + 2, street(s.east + 2) + 1.7, s.south + 3], [s.east, s.base + 4, s.z + 4]);
  add('chinatown_return_22_west', [s.x - 6, s.base + 3, s.south + 6], [s.x, s.base + 5, s.z + 6]);
  add('chinatown_return_22_north_east', [s.east + 6, s.base + 3, s.z - 6], [s.east, s.base + 5, s.z + 6]);
}
return poses;
`;

const server = await createServer({ root, logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const origin = server.resolvedUrls.local[0].replace(/\/$/, '');
const browser = await chromium.launch({
  headless: true,
  channel: 'chromium',
  args: ['--mute-audio', '--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'],
});
let failed = false;
try {
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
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
  const harness = '/__walkthrough.html';
  await page.route(origin + harness, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><body style="margin:0"><canvas id="view"></canvas></body>' }),
  );
  await page.goto(origin + harness);
  const poses = await page.evaluate(async ({ backend, body }) => {
    const { RumbleV4Renderer } = await import('/src/render/v4/renderer.ts');
    const { loadSanFranciscoCity } = await import('/src/voxel/city_stream.ts');
    const { extendCityView } = await import('/src/game/city/exchange_scenery.ts');
    const { parcels, street } = await import('/src/voxel/city_survey.ts');
    const canvas = document.getElementById('view');
    canvas.width = 1600;
    canvas.height = 900;
    const renderer = await RumbleV4Renderer.create(canvas, { forceBackend: backend, quality: 'desktop-ultra', scale: 1, dynamicResolution: false });
    renderer.resize(1600, 900);
    const city = await loadSanFranciscoCity();
    await renderer.streamWorld(city);
    await renderer.finishMeshing();
    extendCityView(renderer);
    renderer.setOverheadWires(city.layout.overheadWires);
    window.walk = { renderer };
    return new Function('parcels', 'street', body)(parcels, street);
  }, { backend, body: POSES });
  for (const [name, from, to, fov] of poses) {
    if (only && !only.includes(name)) continue;
    const stats = await page.evaluate(async ([from, to, fov]) => {
      const { point } = await import('/src/voxel/city_survey.ts');
      const { renderer } = window.walk;
      renderer.setCamera(point(...from), point(...to), fov);
      renderer.resetTemporal();
      for (let i = 0; i < 48; i++) {
        renderer.update(1 / 60);
        renderer.render();
        await renderer.finish();
      }
      const s = renderer.stats();
      return { fineHeapBytes: s.fineHeapBytes, fineTemplates: s.fineTemplates, entitiesOverBudget: s.entitiesOverBudget };
    }, [from, to, fov]);
    const path = join(output, `${name}.png`);
    await page.screenshot({ path });
    console.log(`${name}: ${path}  ${JSON.stringify(stats)}`);
  }
  const pointerLock = await page.evaluate(() => window.blockedPointerLockRequests);
  console.log(`pointer-lock calls ${pointerLock}, errors ${errors.length}${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`);
  failed = pointerLock !== 0 || errors.length !== 0;
  await context.close();
} catch (error) {
  console.error(error);
  failed = true;
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
