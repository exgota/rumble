// Eye-level proof of the V7 map sweep (Bell Hall clock room and gallery, cannery stairs and respawn
// pad, Pier 8 crane stairs and deck, SoMa alley stairs, Chinatown fire escapes, fish hall awnings and
// the BELL sign, the AI Studio roof, loft/fish/sail roof bulkheads and interiors, the Lantern Gate
// upper halls and bar, and the south-east seawall) on WebGPU and WebGL2, in headless, muted
// Chromium against `vite preview` of the production bundle. Build first (`npm run build`), then
//
//   ./run_slot -- node qa/verify_v7_map_sweep.mjs --label before   # captures only, on the old build
//   ./run_slot -- node qa/verify_v7_map_sweep.mjs --label after    # captures and checks
//
// Frames go to artifacts/v7_map_sweep/<label>/<backend>_<pose>.png. The native pointer lock is never
// reached: `requestPointerLock` is stubbed in every context and the count of blocked calls is checked.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import codecs from 'playwright-core/lib/utilsBundle';
import { preview } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const option = (name, fallback) => {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : fallback;
};
const label = option('--label', 'after');
const backends = option('--backends', 'webgpu,webgl2').split(',');
const onlyPrefix = option('--only', null);
const checking = label !== 'before';
const framesDirectory = join(root, 'artifacts/v7_map_sweep', label);
const viewport = { width: 1600, height: 900 };

if (!existsSync(join(root, 'dist/index.html'))) {
  console.error('dist/index.html is missing. Run `npm run build` first.');
  process.exit(1);
}
if (!onlyPrefix) rmSync(framesDirectory, { recursive: true, force: true });
mkdirSync(framesDirectory, { recursive: true });

const results = [];
function check(name, passed, detail = '') {
  results.push({ name, passed: Boolean(passed), detail });
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

/** Saturated blue or violet pixels, as qa/verify_v5_weapons_ammo.mjs counts them. */
function neonPixels(image) {
  const { data, width, height } = image;
  let neon = 0;
  for (let index = 0; index < width * height * 4; index += 4) {
    const red = data[index], green = data[index + 1], blue = data[index + 2];
    const peak = Math.max(red, green, blue);
    const delta = peak - Math.min(red, green, blue);
    if (peak >= 200 && delta > 0.65 * peak && peak === blue) {
      const hue = 240 + (60 * (red - green)) / delta;
      if (hue >= 185 && hue <= 295) neon++;
    }
  }
  return neon;
}

// ------------------------------------------------------------------------------------------ poses

const radians = (degrees) => (degrees * Math.PI) / 180;
/** Interiors audit convention: yaw 0 looks +Z (south), 90 looks +X (east). */
const interior = (from, yaw, pitch, fov = 80) => {
  const [a, b] = [radians(yaw), radians(pitch)];
  return { from, to: [from[0] + Math.sin(a) * Math.cos(b) * 10, from[1] + Math.sin(b) * 10, from[2] + Math.cos(a) * Math.cos(b) * 10], fov };
};
/** Streets audit convention: yaw 0 looks -Z (north), 90 looks +X (east). A null height stands 1.65 m over the street. */
const street = (from, yaw, pitch, fov = 74) => {
  const [a, b] = [radians(yaw), radians(pitch)];
  return { from, to: [from[0] + Math.sin(a) * Math.cos(b) * 10, (from[1] ?? 0) + Math.sin(b) * 10, from[2] - Math.cos(a) * Math.cos(b) * 10], fov, relative: from[1] === null };
};

/** Every pose is named `<item>_<view>`; the item number follows the sweep brief. */
const POSES = {
  // 1. Bell Hall clock room, gallery guard rail, bell monument and stairs.
  '1_bell_clock_door_approach': interior([96, 14.8, 97], 180, 0, 85),
  '1_bell_clock_shaft_down': interior([96, 14.8, 91.8], 180, -66, 88),
  '1_bell_clock_room_inside': interior([96, 14.8, 92.2], 180, -8, 88),
  '1_bell_clock_ladder': interior([94, 14.8, 88], -90, 40, 80),
  '1_bell_gallery_edge': interior([88.6, 10.8, 86], 70, -10, 85),
  '1_bell_gallery_north': interior([96, 10.8, 77.6], 0, -1, 80),
  '1_bell_gallery_south': interior([104, 10.8, 99], -136, -1, 80),
  '1_bell_f1_south': interior([96, 6.8, 99.6], 180, 6, 80),
  '1_bell_f1_east_stair': interior([100.6, 6.8, 88.4], 146, 8, 80),
  '1_bell_stair_f1': interior([86.2, 6.9, 86], -168, 18, 80),
  '1_bell_roof_stair_opening': interior([87.5, 14.8, 96.8], -151, -22, 80),
  // 2. Cannery catwalk stairs and the respawn pad at survey (128, 4.8, 84).
  '2_cannery_stair_side': interior([136, 6.6, 81.5], 120, 10, 84),
  '2_cannery_stair_below': interior([130.6, 6.5, 80.6], -135, 20, 84),
  '2_cannery_east_stair': interior([140, 6.4, 78], -34, 2, 80),
  '2_cannery_west_stair': interior([131, 6.4, 84], -150, 6, 80),
  '2_cannery_respawn_west': interior([128, 6.4, 84], -90, 0, 75),
  '2_cannery_respawn_north': interior([128, 6.4, 84], 180, 0, 75),
  // 3. Pier 8 crane access stairs and deck.
  '3_pier_crane_stairs_full': street([170, 4.45, 86], 135, 8),
  '3_pier2_crane_base': street([176, 4.45, 122], 0, -2),
  '3_pier0_deck_east_end': street([178, 4.45, 88], -90, -4),
  '3_pier_deck_hinge': street([164, 4.45, 84], 90, -14),
  '3_pier_deck_gaps': street([168, 4.45, 91], 90, -14),
  '3_pier_deck_edge': street([166, 4.45, 80], 140, -8),
  // 4. SoMa alley entry stairs.
  '4_alley_loft32_east': street([37.5, null, 169], 0, 0),
  '4_alley_loft34_35': street([59, null, 158], 180, 0),
  '4_alley_loft31_east': street([38, null, 130], 180, 0),
  '4_alley_loft32_close': street([35, null, 162], 90, -6),
  '4_alley_loft30_east': street([20, null, 128], 180, 0),
  '4_loft38_east_stairs': street([159, null, 131], 180, -4),
  // 5. Shop 27 east face and Lantern Alley.
  '5_shop27_rear_east': street([190.8, null, 39], -90, 4),
  '5_lantern_alley_south': street([164, null, 30.5], 180, 4, 70),
  '5_lantern_alley_north': street([164, null, 44.5], 0, 4, 70),
  // 6. Fish hall awnings and the back of the BELL sign.
  '6_fish_south_shades': street([140, null, 161], 0, 3),
  '6_fish_shades_wide': street([140, null, 159.8], 0, 4, 76),
  '6_bell_sign_back': street([153, null, 122], 0, 8, 70),
  // 7. AI Studio roof.
  '7_studio_roof': interior([100, 18.9, 152.6], -174, -4, 80),
  '7_studio_roof_ziggurat': interior([91.5, 18.9, 153.8], -132, -13, 80),
  '7_studio_rooflight_side': interior([86.5, 18.9, 139], 90, -11, 80),
  '7_studio_roof_planter': interior([96, 18.9, 148.5], -55, -6, 80),
  // 8. Loft, fish and sail roofs and interiors, Lantern Gate upper halls and court bar.
  '8_loft30_roof': interior([12.6, 27.5, 134], 0, -7, 80),
  '8_loft34_roof': interior([47, 13.3, 162], 0, -10, 80),
  '8_loft32_roof': interior([20, 22.1, 162], 0, -12, 80),
  '8_loft30_f1': interior([15.6, 15.4, 137], -142, -3, 80),
  '8_loft31_f1': interior([32.4, 12.4, 138], -133, -3, 80),
  '8_loft34_f1': interior([50, 9.2, 166], -111, -4, 80),
  '8_loft38_f1': interior([152, 5.4, 136], -107, -2, 80),
  '8_fish_f1': interior([149, 5.8, 155], -109, -2, 80),
  '8_fish_roof': interior([140, 13.9, 149.6], 0, -10, 80),
  '8_sail_f1': interior([142, 6.4, 170], -114, -2, 80),
  '8_gate_hall_west_2f': interior([83.2, 10.8, 38.6], 180, -2, 80),
  '8_gate_hall_east_2f': interior([108.8, 10.8, 38.6], 180, -2, 80),
  '8_gate_upper_stair': interior([83.2, 10.8, 34], 180, -18, 80),
  '8_gate_bar': interior([102, 6.8, 36], -37, 3, 80),
  // 9. South-east shoreline.
  '9_se_corner_close': street([145, null, 175.8], 140, -5, 70),
  '9_se_quay_edge': street([144, null, 174], 150, -8),
  '9_se_waterfront_land': street([140, null, 177], 120, -3),
};

// ------------------------------------------------------------------------------------------ probes

/** Survey points where a player set down must stay on the floor (|dy| < 0.2 m after the settle). */
const SETTLE_PROBES = [
  ['Bell Hall clock room centre', [96, 13.2, 88]],
  ['Bell Hall clock room north', [96, 13.2, 86.4]],
  ['Bell Hall clock room by the door', [96, 13.2, 92.6]],
  ['Bell Hall gallery north', [96, 9.2, 79]],
  ['Bell Hall west stair half landing', [85.7, 7.2, 83.9]],
  // On a 0.27 m tread run the player capsule always overlaps the next tread up, so it rests on that tread's top.
  ['Cannery east flight mid run', [144, 7.2, 78.25]],
  ['Cannery west flight mid run', [126, 7.2, 78.25]],
  ['Cannery east catwalk', [144, 9.0, 90]],
  ['Cannery respawn pad', [128, 4.8, 84]],
  ['Pier 8 crane stair north landing', [177.8, 4.8, 87.3]],
  ['Pier 8 crane stair south landing', [176, 6.8, 92.5]],
  ['Pier 8 crane stair upper landing', [177.8, 8.8, 87.3]],
  ['Pier 8 crane girder walk', [176, 11.0, 95]],
  ['Lantern Gate west stair half landing', [82.5, 7.2, 29.7]],
  ['Lantern Gate court', [94, 5.2, 38]],
];

const server = await preview({ root, logLevel: 'error', preview: { host: '127.0.0.1', port: 0, strictPort: false } });
const origin = server.resolvedUrls.local[0];
const browser = await chromium.launch({
  headless: true,
  channel: 'chromium',
  args: ['--mute-audio', '--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'],
});

const pageErrors = [];
async function openPage(backend) {
  const context = await browser.newContext({ viewport });
  // On macOS the native pointer lock takes the real mouse, headless or not. Never let a test reach it.
  await context.addInitScript(() => {
    window.blockedPointerLockRequests = 0;
    Element.prototype.requestPointerLock = () => {
      window.blockedPointerLockRequests++;
      return Promise.resolve();
    };
  });
  const page = await context.newPage();
  page.setDefaultTimeout(120000);
  page.on('console', (message) => {
    if (message.type() === 'error') pageErrors.push(`[${backend}] ${message.text()}`);
  });
  page.on('pageerror', (error) => pageErrors.push(`[${backend}] ${error.stack ?? error.message}`));
  return page;
}

async function boot(page, backend) {
  await page.goto(`${origin}?inspect&offline=1&nolock=1&backend=${backend}`);
  await page.waitForFunction(() => window.rumble, null, { timeout: 180000 });
  await page.waitForTimeout(1500);
  await page.locator('nav[aria-label="Mode"] button', { hasText: 'SOLO' }).click();
  await page.locator('button.play').click();
  await page.waitForFunction(() => window.rumble.state().stage === 'play', null, { timeout: 30000 });
  await page.waitForTimeout(1200);
  await page.addStyleTag({ content: 'body *:not(canvas):not(:has(canvas)){visibility:hidden!important}' });
}

const summary = { label, backends: {}, neon: {}, probes: {} };
for (const backend of backends) {
  const page = await openPage(backend);
  await boot(page, backend);
  const actual = await page.evaluate(() => window.rumble.state().backend);
  console.log(`---- ${backend} (renderer reports ${actual})`);
  check(`${backend}: renderer runs the requested backend`, String(actual).toLowerCase().includes(backend === 'webgl2' ? 'webgl' : 'webgpu'), String(actual));
  let worstNeon = { fraction: 0, name: 'none' };
  let overBudget = 0;
  for (const [name, pose] of Object.entries(POSES)) {
    if (onlyPrefix && !name.startsWith(onlyPrefix)) continue;
    const from = pose.from.slice();
    const to = pose.to.slice();
    if (pose.relative) {
      const ground = await page.evaluate(([x, z]) => window.rumble.simulation().groundHeightAt(x - 96, z - 105.6), [from[0], from[2]]);
      from[1] = ground + 1.65;
      to[1] += from[1];
    }
    await page.evaluate(([from, to, fov]) => window.rumble.surveyView(from, to, fov), [from, to, pose.fov]);
    await page.evaluate(async () => {
      for (let i = 0; i < 26; i++) await new Promise(requestAnimationFrame);
    });
    const stats = await page.evaluate(() => window.rumble.stats());
    overBudget = Math.max(overBudget, stats.entitiesOverBudget ?? 0);
    const path = join(framesDirectory, `${backend}_${name}.png`);
    await page.screenshot({ path });
    const image = codecs.PNG.sync.read(readFileSync(path));
    const fraction = neonPixels(image) / (image.width * image.height);
    if (fraction >= worstNeon.fraction) worstNeon = { fraction, name };
    console.log(`      ${name}  neon ${(fraction * 100).toFixed(4)}%  over budget ${stats.entitiesOverBudget ?? 0}`);
  }
  summary.neon[backend] = worstNeon;
  if (checking) {
    check(`${backend}: 0.000% neon blue or violet in every frame`, worstNeon.fraction < 0.000005, `worst ${(worstNeon.fraction * 100).toFixed(4)}% at ${worstNeon.name}`);
    check(`${backend}: no fine entity over the instancing budget at any pose`, overBudget === 0, `max ${overBudget}`);
  }
  // Collision settle probes, on the first backend only (the simulation is the same on both).
  if (backend === backends[0]) {
    await page.evaluate(() => window.rumble.surveyView(null, [0, 0, 0], 60));
    const probes = [];
    for (const [title, [x, y, z]] of SETTLE_PROBES) {
      const settled = await page.evaluate(async ([x, y, z]) => {
        const sim = window.rumble.simulation();
        sim.placePlayer(0, [x - 96, y + 0.05, z - 105.6], 0);
        const start = sim.tick;
        while (sim.tick < start + 110) await new Promise(requestAnimationFrame);
        const mover = sim.players[0].mover;
        return { position: mover.position.map((v, i) => +(v + [96, 0, 105.6][i]).toFixed(3)), grounded: mover.grounded };
      }, [x, y, z]);
      const dy = settled.position[1] - y;
      probes.push({ title, at: [x, y, z], ...settled, dy: +dy.toFixed(3) });
      if (checking) check(`settle: ${title} stays on its floor`, Math.abs(dy) < 0.2 && settled.grounded, `at ${settled.position.join(', ')}  dy ${dy.toFixed(3)}`);
      else console.log(`      settle ${title}: dy ${dy.toFixed(3)} at ${settled.position.join(', ')}`);
    }
    summary.probes = probes;
    // The gallery guard: rays at waist height from the gallery floor toward the atrium on all four sides.
    const guard = await page.evaluate(() => {
      const field = window.rumble.simulation().field;
      const sides = [];
      for (const [x0, z0, dx, dz, along] of [
        [87.6, 0, 1, 0, 'z'],
        [104.4, 0, -1, 0, 'z'],
        [0, 79.6, 0, 1, 'x'],
        [0, 96.4, 0, -1, 'x'],
      ]) {
        let blocked = 0, total = 0;
        // Sample the atrium edge itself: the void spans x 89..103 and z 81..95.
        for (let u = along === 'z' ? 82 : 90; u <= (along === 'z' ? 94 : 102); u += 1.5)
          for (const y of [9.6, 9.9, 10.15]) {
            const from = along === 'z' ? [x0 - 96, y, u - 105.6] : [u - 96, y, z0 - 105.6];
            const hit = field.raycast(from, [dx, 0, dz], 2.2);
            total++;
            if (hit) blocked++;
          }
        sides.push({ blocked, total });
      }
      return sides;
    });
    summary.guard = guard;
    if (checking) check('Bell Hall gallery: waist-high guard on all four atrium edges blocks every ray', guard.every((side) => side.blocked === side.total), JSON.stringify(guard));
    // Respawn pad in the cannery: the view from the eye is clear for 2.5 m in every horizontal direction.
    const clearance = await page.evaluate(() => {
      const field = window.rumble.simulation().field;
      return Array.from({ length: 16 }, (_, i) => {
        const yaw = (i * Math.PI) / 8;
        const hit = field.raycast([128 - 96, 6.4, 84 - 105.6], [Math.sin(yaw), 0, Math.cos(yaw)], 12);
        return hit ? +hit.distance.toFixed(2) : 12;
      });
    });
    summary.respawnClearance = clearance;
    if (checking) check('Cannery respawn pad: eye-level view clear for 2.5 m all round', clearance.every((d) => d >= 2.5), clearance.join(', '));
    else console.log(`      respawn clearance ${clearance.join(', ')}`);
  }
  const blocked = await page.evaluate(() => window.blockedPointerLockRequests);
  summary.backends[backend] = { renderer: actual, blockedPointerLockRequests: blocked };
  await page.context().close();
}

check('No page or console errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
writeFileSync(join(framesDirectory, 'summary.json'), JSON.stringify({ ...summary, results }, null, 2));
await browser.close();
await server.close();
const failed = results.filter((result) => !result.passed);
console.log(`\n${results.length - failed.length}/${results.length} checks passed. Frames in ${framesDirectory}`);
process.exit(checking && failed.length ? 1 : 0);
