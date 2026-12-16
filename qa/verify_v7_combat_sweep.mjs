// Proof of the V7 combat sweep (Track S2) on WebGPU and on WebGL2, in headless, muted Chromium
// against `vite preview` of the production bundle: crisp portal views and a single clean walk-through,
// grapple wall clearance, structural collapse of Shop 20's corner post, a Painted Lady facade and
// Bell Hall pier 921, coherent crater scorch, a readable close-range blast, carbine chips on warm brick
// and sparks on vehicles, a rocket derailing a dwelling cable car, a cutter that idles on open air and a
// death camera that stays clear of walls. With `--baseline=<built checkout>` it also compares the GPU
// frame time with no portal open against that checkout's bundle.
//
// Build first (`npm run build`), then run through the host's heavy-job slot:
//   /Users/exgota/.t3/projects/rumble/run_slot -- node qa/verify_v7_combat_sweep.mjs [--baseline=<dir>]
//
// Every scenario drives the simulation's own calls (placePlayer, launchProjectile, damagePlayer) or the
// page's own keys and mouse. The native pointer lock is stubbed and never reached.
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import codecs from 'playwright-core/lib/utilsBundle';
import { preview } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const framesDirectory = join(root, 'artifacts/v7_combat_sweep');
const viewport = { width: 1600, height: 900 };
const baselineArgument = process.argv.find((argument) => argument.startsWith('--baseline='));
const baselineRoot = baselineArgument ? resolve(baselineArgument.slice('--baseline='.length)) : null;
const gpuOnly = process.argv.includes('--gpu-only');
const gpuRounds = Number(process.argv.find((argument) => argument.startsWith('--gpu-rounds='))?.slice('--gpu-rounds='.length) ?? 4);
const backends = (process.argv.find((argument) => argument.startsWith('--backends='))?.slice('--backends='.length) ?? 'webgpu,webgl2').split(',');

if (!existsSync(join(root, 'dist/index.html'))) {
  console.error('dist/index.html is missing. Run `npm run build` first.');
  process.exit(1);
}
if (baselineRoot && !existsSync(join(baselineRoot, 'dist/index.html'))) {
  console.error(`${baselineRoot}/dist/index.html is missing. Build the baseline checkout first.`);
  process.exit(1);
}
rmSync(framesDirectory, { recursive: true, force: true });
mkdirSync(framesDirectory, { recursive: true });

const results = [];
function check(name, passed, detail = '') {
  results.push({ name, passed: Boolean(passed) });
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

const luma = (data, index) => 0.2126 * data[index] + 0.7152 * data[index + 1] + 0.0722 * data[index + 2];

/** Mean, standard deviation and near-black fraction of luma inside a box given as frame fractions. */
function lumaStatistics(image, [x0, y0, x1, y1]) {
  const { data, width, height } = image;
  let sum = 0, square = 0, dark = 0, count = 0;
  for (let y = Math.floor(y0 * height); y < Math.floor(y1 * height); y++)
    for (let x = Math.floor(x0 * width); x < Math.floor(x1 * width); x++) {
      const value = luma(data, (y * width + x) * 4);
      sum += value;
      square += value * value;
      if (value < 10) dark++;
      count++;
    }
  const mean = sum / count;
  return { mean, deviation: Math.sqrt(Math.max(0, square / count - mean * mean)), dark: dark / count };
}

/** Mean absolute 4-neighbour Laplacian of luma inside a box: how much pixel-scale detail it holds. */
function detailEnergy(image, [x0, y0, x1, y1]) {
  const { data, width, height } = image;
  let total = 0, count = 0;
  for (let y = Math.max(1, Math.floor(y0 * height)); y < Math.min(height - 1, Math.floor(y1 * height)); y++)
    for (let x = Math.max(1, Math.floor(x0 * width)); x < Math.min(width - 1, Math.floor(x1 * width)); x++) {
      const at = (dx, dy) => luma(data, ((y + dy) * width + x + dx) * 4);
      total += Math.abs(4 * at(0, 0) - at(-1, 0) - at(1, 0) - at(0, -1) - at(0, 1));
      count++;
    }
  return total / count;
}

let worstNeon = { pixels: 0, name: 'none' };
const framesTaken = [];
async function capture(page, backend, name) {
  const path = join(framesDirectory, `${backend}_${name}.png`);
  await page.screenshot({ path });
  const image = codecs.PNG.sync.read(readFileSync(path));
  const neon = neonPixels(image);
  if (neon >= worstNeon.pixels) worstNeon = { pixels: neon, name: `${backend}_${name}` };
  framesTaken.push(path);
  return { path, image };
}

const server = await preview({ root, logLevel: 'error', preview: { host: '127.0.0.1', port: 0, strictPort: false } });
const origin = server.resolvedUrls.local[0];
const baselineServer = baselineRoot ? await preview({ root: baselineRoot, logLevel: 'error', preview: { host: '127.0.0.1', port: 0, strictPort: false } }) : null;
const baselineOrigin = baselineServer?.resolvedUrls.local[0] ?? null;
const browser = await chromium.launch({
  headless: true,
  channel: 'chromium',
  args: ['--mute-audio', '--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal', '--autoplay-policy=no-user-gesture-required'],
});

const consoleErrors = [];
const pageErrors = [];
async function openPage(label) {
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
  page.setDefaultTimeout(30000);
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(`[${label}] ${message.text()}`);
  });
  page.on('pageerror', (error) => pageErrors.push(`[${label}] ${error.stack ?? error.message}`));
  return page;
}

/** In-page helpers. Simulation coordinates throughout; the inspection camera takes survey metres. */
const HELPERS = `
window.sweep = (() => {
  const sim = () => window.rumble.simulation();
  const toSurvey = (p) => [p[0] + 96, p[1], p[2] + 105.6];
  const add = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const length = (a) => Math.hypot(a[0], a[1], a[2]);
  const normalize = (a) => { const l = length(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const ground = (x, z) => sim().groundHeightAt(x, z);
  const events = [];
  let tapped = null;
  return {
    events, add, sub, length, normalize, ground,
    /** Record every combat event the simulation emits, without taking it from the client. */
    tap() {
      const host = sim().combat.host;
      if (tapped === host) return;
      const emit = host.emitCombat.bind(host);
      host.emitCombat = (event) => { events.push(event); emit(event); };
      // Fracture events (collapse warnings, detached islands) leave through the fracture queue.
      const fracture = sim().fracture;
      const queue = fracture.emit.bind(fracture);
      fracture.emit = (event) => { events.push(event); queue(event); };
      tapped = host;
    },
    since(start, kind) { return events.slice(start).filter((event) => event.kind === kind); },
    async frames(count) { for (let i = 0; i < count; i++) await new Promise(requestAnimationFrame); },
    view(from, to, fov = 62) { window.rumble.surveyView(toSurvey(from), toSurvey(to), fov); },
    release() { window.rumble.surveyView(null, [0, 0, 0], 60); },
    /** Yaw and pitch toward a point from an eye (the simulation faces -Z at yaw 0). */
    aimAt(eye, target) {
      const d = normalize(sub(target, eye));
      return [Math.atan2(-d[0], -d[2]), Math.asin(d[1])];
    },
    direction(yaw, pitch) { return [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)]; },
    stand(feet, yaw = 0, pitch = 0) {
      const s = sim();
      const at = [feet[0], ground(feet[0], feet[2]), feet[2]];
      s.placePlayer(0, at, yaw, [0, 0, 0], pitch);
      window.rumble.controls.look(yaw, pitch);
      return at;
    },
    eye() { const m = sim().players[0].mover; return [m.position[0], m.position[1] + m.eyeHeight, m.position[2]]; },
    rocket(from, target, speed = 40) {
      sim().combat.launchProjectile('rocket', 0, from, normalize(sub(target, from)).map((v) => v * speed));
    },
    solid(p) { return sim().field.isSolidAt(p[0], p[1], p[2]); },
  };
})();
`;

async function startSolo(page) {
  await page.locator('nav[aria-label="Mode"] button', { hasText: 'SOLO' }).click();
  await page.locator('button.play').click();
  await page.waitForFunction(() => window.rumble.state().stage === 'play', null, { timeout: 20000 });
  await page.waitForTimeout(1200);
  await page.addScriptTag({ content: HELPERS });
  await page.evaluate(() => window.sweep.tap());
}

async function boot(page, backend, at = origin) {
  await page.goto(`${at}?inspect&nolock=1&backend=${backend}`);
  await page.waitForFunction(() => window.rumble, null, { timeout: 120000 });
  await page.waitForTimeout(1500);
  await startSolo(page);
}

/** A fresh, unbroken city: reload the page and start a new solo match. */
async function fresh(page) {
  await page.reload();
  await page.waitForFunction(() => window.rumble && window.rumble.state().stage, null, { timeout: 120000 });
  await page.waitForTimeout(800);
  await startSolo(page);
}

const hideInterface = (page) => page.addStyleTag({ content: 'body *:not(canvas):not(:has(canvas)){visibility:hidden!important}' });

// ---- 1. Portals: a crisp view through the opening, and one clean walk-through with W held ----
async function verifyPortals(page, backend) {
  const placed = await page.evaluate(() => {
    const w = window.sweep;
    const s = window.rumble.simulation();
    // Shop fronts on the street south of Shop 20, all facing +Z.
    const fitAt = (x) => {
      const eye = [x, 6.82, -41.4];
      const hit = s.field.raycast(eye, [0, 0, -1], 20);
      if (!hit || Math.abs(hit.normal[2] - 1) > 0.01) return null;
      const fitted = s.combat.fitPortal(s.players[0], hit.point, hit.normal);
      return fitted ? { hit, fitted } : null;
    };
    const a = fitAt(8);
    let b = null;
    for (let x = -30; x < 40 && !b; x += 1) if (Math.abs(x - 8) >= 6) b = fitAt(x);
    if (!a || !b) return { a: !!a, b: !!b };
    s.combat.setPortal(0, 0, a.fitted, a.hit.normal);
    s.combat.setPortal(0, 1, b.fitted, b.hit.normal);
    s.players[0].portalExpireTick = s.tick + 1e6;
    const [entry, exit] = s.players[0].portals;
    return { a: true, b: true, entry, exit };
  });
  check(`${backend}: two shop fronts each hold a whole portal`, placed.entry && placed.exit, JSON.stringify({ a: placed.a, b: placed.b }));
  if (!placed.entry) return;
  console.log(`      portal A ${placed.entry.center.map((v) => v.toFixed(2))}  B ${placed.exit.center.map((v) => v.toFixed(2))}`);
  // The discs fly and the rims open.
  await page.waitForTimeout(2600);
  await hideInterface(page);
  await page.evaluate(async (entry) => {
    const w = window.sweep;
    w.view(w.add(w.add(entry.center, entry.normal, 2.6), [0, 0.1, 0]), entry.center, 50);
    await w.frames(40);
  }, placed.entry);
  const through = await capture(page, backend, 'portal_view_close');
  await page.evaluate(async (exit) => {
    const w = window.sweep;
    w.view(w.add(exit.center, exit.normal, 0.3), w.add(exit.center, exit.normal, 10), 50);
    await w.frames(40);
  }, placed.exit);
  const reference = await capture(page, backend, 'portal_exit_reference');
  const box = [0.44, 0.36, 0.56, 0.62];
  const throughDetail = detailEnergy(through.image, box);
  const referenceDetail = detailEnergy(reference.image, box);
  check(
    `${backend}: the portal view holds voxel-scale detail (Laplacian energy at least 45% of the direct view)`,
    throughDetail >= referenceDetail * 0.45,
    `through ${throughDetail.toFixed(2)}, direct ${referenceDetail.toFixed(2)}`
  );

  // Walk into portal A with W held: one traversal out of B, faster, upright, never in a wall.
  const startEvents = await page.evaluate((entry) => {
    const w = window.sweep;
    w.release();
    const s = window.rumble.simulation();
    w.stand([entry.center[0], 0, entry.center[2] + 3.2], 0, 0);
    s.players[0].portalExpireTick = s.tick + 1e6;
    return w.events.length;
  }, placed.entry);
  await page.waitForTimeout(300);
  await page.keyboard.down('KeyW');
  const walk = await page.evaluate(async ([start, exit]) => {
    const w = window.sweep;
    const s = window.rumble.simulation();
    let eyeInSolid = 0;
    let frames = 0;
    const begin = performance.now();
    while (performance.now() - begin < 3600) {
      await new Promise(requestAnimationFrame);
      frames++;
      if (w.solid(w.eye())) eyeInSolid++;
    }
    const traversals = w.since(start, 'portal_traversal').filter((event) => event.entity === 'player' && event.id === 0);
    const m = s.players[0].mover;
    return {
      traversals: traversals.length,
      speeds: traversals.map((event) => [+event.speedIn.toFixed(2), +event.speedOut.toFixed(2)]),
      eyeInSolid,
      frames,
      final: m.position.map((v) => +v.toFixed(2)),
      fromExit: +Math.hypot(m.position[0] - exit.center[0], m.position[2] - exit.center[2]).toFixed(2),
      exitSide: +((m.position[0] - exit.center[0]) * exit.normal[0] + (m.position[2] - exit.center[2]) * exit.normal[2]).toFixed(2),
    };
  }, [startEvents, placed.exit]);
  await page.keyboard.up('KeyW');
  await capture(page, backend, 'portal_after_walk');
  const boost = walk.speeds[0] ? walk.speeds[0][1] / Math.max(0.01, walk.speeds[0][0]) : 0;
  check(
    `${backend}: holding W walks through A and out of B exactly once, 1.15x faster, never inside a wall`,
    walk.traversals === 1 && boost > 1.1 && boost < 1.2 && walk.eyeInSolid === 0 && walk.exitSide > 0.2,
    JSON.stringify(walk)
  );
  await page.evaluate(() => {
    const s = window.rumble.simulation();
    s.players[0].portals[0] = null;
    s.players[0].portals[1] = null;
  });
}

// ---- 2. Grapple: a swing at a shop front stops outside the wall ----
async function verifyGrapple(page, backend) {
  await page.evaluate(() => window.sweep.stand([8, 0, -38], 0, 0));
  await page.waitForTimeout(400);
  const wallZ = -49.6;
  const aim = await page.evaluate(() => {
    const w = window.sweep;
    const [yaw, pitch] = w.aimAt(w.eye(), [8, 9.8, -49.6]);
    window.rumble.controls.look(yaw, pitch);
    return [yaw, pitch];
  });
  await page.mouse.move(viewport.width / 2, viewport.height / 2);
  await page.mouse.down({ button: 'right' });
  const swing = await page.evaluate(async (wallZ) => {
    const w = window.sweep;
    const s = window.rumble.simulation();
    let nearest = Infinity, eyeInSolid = 0, grappled = false;
    const begin = performance.now();
    while (performance.now() - begin < 1700) {
      await new Promise(requestAnimationFrame);
      const m = s.players[0].mover;
      grappled ||= m.grapple.active;
      nearest = Math.min(nearest, m.position[2] - wallZ);
      if (w.solid(w.eye())) eyeInSolid++;
    }
    return { grappled, nearestCentreM: +nearest.toFixed(2), eyeInSolid, final: s.players[0].mover.position.map((v) => +v.toFixed(2)) };
  }, wallZ);
  await page.mouse.up({ button: 'right' });
  await capture(page, backend, 'grapple_stop');
  const halfWidth = 0.3;
  check(
    `${backend}: a grapple swing into a shop front stops with the body outside the wall`,
    swing.grappled && swing.nearestCentreM - halfWidth >= 0.2 && swing.eyeInSolid === 0,
    JSON.stringify({ ...swing, aim: aim.map((v) => +v.toFixed(2)) })
  );
}

// ---- 3. Structural collapse: Shop 20's corner post, a Painted Lady facade, Bell Hall pier 921 ----
async function verifyCollapse(page, backend) {
  await fresh(page);
  await hideInterface(page);
  const shoot = async (name, stand, target, shots, view) => {
    const start = await page.evaluate(([stand, view]) => {
      const w = window.sweep;
      w.view(view[0], view[1], 64);
      return { events: w.events.length, removed: window.rumble.state().voxelsRemoved, cascades: window.rumble.simulation().fracture.cascadeEvents };
    }, [stand, view]);
    await page.evaluate(async () => window.sweep.frames(20));
    for (let shot = 0; shot < shots; shot++) {
      await page.evaluate(([stand, target]) => {
        const w = window.sweep;
        const from = [stand[0], w.ground(stand[0], stand[2]) + 1.6, stand[2]];
        w.rocket(from, target);
      }, [stand, target]);
      await page.waitForTimeout(700);
    }
    await page.waitForTimeout(150);
    await capture(page, backend, `collapse_${name}_warning`);
    await page.waitForTimeout(2600);
    await capture(page, backend, `collapse_${name}_after`);
    return page.evaluate(([start]) => {
      const w = window.sweep;
      const s = window.rumble.simulation();
      return {
        removed: window.rumble.state().voxelsRemoved - start.removed,
        warnings: w.since(start.events, 'collapse_warning').length,
        islands: w.since(start.events, 'island_detached').length,
        cascades: s.fracture.cascadeEvents - start.cascades,
      };
    }, [start]);
  };
  const post = await shoot('shop20_post_488', [0.7, 0, -55.3], [-2.0, 6.8, -55.3], 2, [[2.6, 7.8, -57], [-2, 7, -55.3]]);
  check(`${backend}: two rockets on Shop 20's corner post 488 give a collapse warning, then detached islands and a cascade`, post.warnings > 0 && post.islands > 0 && post.cascades > 0, JSON.stringify(post));
  const lady = await shoot('painted_lady', [-86.9, 0, -62.5], [-86.9, 15.82, -64.6], 3, [[-84.5, 17.2, -60.5], [-86.9, 16.5, -64.6]]);
  check(`${backend}: rockets on a Painted Lady facade give a collapse warning, then detached islands and a cascade`, lady.warnings > 0 && lady.islands > 0 && lady.cascades > 0, JSON.stringify(lady));
  const pier = await page.evaluate(() => window.rumble.simulation().fracture.memberDamage(921));
  const bell = await shoot('bell_hall_pier_921', [-2, 0, -22.6], [-4.6, 7.34, -22.6], 2, [[3.5, 7.6, -19.5], [-4.6, 7.6, -22.6]]);
  const pierAfter = await page.evaluate(() => window.rumble.simulation().fracture.memberDamage(921));
  check(`${backend}: rockets on Bell Hall pier 921 remove voxels and damage the pier`, bell.removed > 0 && pierAfter > pier, JSON.stringify({ ...bell, damage: [pier, pierAfter].map((v) => +v.toFixed(2)) }));
  await page.evaluate(() => window.sweep.release());
}

// ---- 4. Crater scorch and a close-range blast ----
async function verifyBlasts(page, backend) {
  await fresh(page);
  await hideInterface(page);
  // A rocket into the pavement beside a shop front.
  const crater = await page.evaluate(async () => {
    const w = window.sweep;
    const centre = [12, w.ground(12, -47.4), -47.4];
    w.view([12, centre[1] + 4.2, -42.2], centre, 60);
    w.rocket([12, centre[1] + 3.5, -43.5], centre);
    // Long enough for the soot to clear off the pit.
    await w.frames(420);
    // Neighbour agreement of the char flag across the patch: a per-cell coin toss reads as a checkerboard.
    const world = window.rumble.renderer.world;
    const cell = (v, min) => Math.floor((v - min) / 0.2);
    const [ci, cj, ck] = [cell(centre[0], -96), cell(centre[1], -4), cell(centre[2], -112)];
    let scorched = 0, pairs = 0, agree = 0;
    for (let k = ck - 18; k <= ck + 18; k++)
      for (let j = cj - 10; j <= cj + 18; j++)
        for (let i = ci - 18; i <= ci + 18; i++) {
          const raw = world.get(i, j, k);
          if (!raw || !(raw & 0x40)) continue;
          scorched++;
          for (const [di, dj, dk] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]]) {
            const next = world.get(i + di, j + dj, k + dk);
            if (!next) continue;
            pairs++;
            if (next & 0x40) agree++;
          }
        }
    return { scorched, agreement: pairs ? +(agree / pairs).toFixed(3) : 0, craters: window.rumble.state().craters };
  });
  await capture(page, backend, 'crater_scorch');
  check(`${backend}: crater scorch is one coherent patch, not a checkerboard (neighbour agreement >= 0.8)`, crater.scorched > 20 && crater.agreement >= 0.8, JSON.stringify(crater));

  // Close range: the camera 2 m from a wall a rocket strikes. The frame must stay readable.
  const blastAt = await page.evaluate(async () => {
    const w = window.sweep;
    const target = [3, w.ground(3, -49.6) + 1.4, -49.6];
    const camera = [3, target[1] + 0.2, -47.6];
    w.view(camera, target, 70);
    await w.frames(30);
    w.rocket([3, target[1], -47.9], target);
    return target;
  });
  const frames = [];
  for (const [label, wait] of [['0.15s', 150], ['0.6s', 450], ['1.5s', 900]]) {
    await page.waitForTimeout(wait);
    const shot = await capture(page, backend, `close_blast_${label}`);
    frames.push({ label, ...lumaStatistics(shot.image, [0, 0, 1, 1]) });
  }
  const readable = frames.every((frame) => frame.dark < 0.6 && frame.deviation > 6) && frames[2].dark < 0.3;
  check(
    `${backend}: a blast 2 m from the camera never blacks out the frame (dark < 60%, clear by 1.5 s)`,
    readable,
    frames.map((frame) => `${frame.label} mean ${frame.mean.toFixed(0)} sd ${frame.deviation.toFixed(0)} dark ${(frame.dark * 100).toFixed(0)}%`).join(' | ') + ` at ${blastAt.map((v) => v.toFixed(1))}`
  );

  // Indoors: a mortar shell lands 2.5 m in front of a camera standing in a ground-floor room.
  await page.evaluate(async () => {
    const w = window.sweep;
    const s = window.rumble.simulation();
    const floor = w.ground(45, -67);
    w.view([45, floor + 1.6, -67], [51.6, floor + 0.9, -67], 75);
    await w.frames(30);
    s.combat.launchProjectile('mortar_shell', 0, [47.5, floor + 3.2, -67], [0, -14, 0]);
  });
  const room = [];
  for (const [label, wait] of [['0.15s', 200], ['0.6s', 450], ['1.5s', 900], ['3s', 1500]]) {
    await page.waitForTimeout(wait);
    const shot = await capture(page, backend, `indoor_mortar_${label}`);
    room.push({ label, ...lumaStatistics(shot.image, [0, 0, 1, 1]) });
  }
  check(
    `${backend}: a mortar blast 2.5 m away in a room never blacks out the frame (dark < 60%, clear by 1.5 s)`,
    room.every((frame) => frame.dark < 0.6 && frame.deviation > 6) && room[2].dark < 0.3 && room[3].dark < 0.3,
    room.map((frame) => `${frame.label} mean ${frame.mean.toFixed(0)} sd ${frame.deviation.toFixed(0)} dark ${(frame.dark * 100).toFixed(0)}%`).join(' | ')
  );
  await page.evaluate(() => window.sweep.release());
}

// ---- 5. Carbine chips on warm brick, sparks on vehicles, a dwelling cable car derailed ----
async function verifyCarbineAndVehicles(page, backend) {
  await fresh(page);
  const brick = await page.evaluate(async () => {
    const w = window.sweep;
    const s = window.rumble.simulation();
    w.stand([64, 0, -90], 0, 0);
    await w.frames(10);
    const eye = w.eye();
    const target = [70, 4.42, -90];
    const dir = w.normalize(w.sub(target, eye));
    const hit = s.field.raycast(eye, dir, 30);
    const start = { events: w.events.length, removed: window.rumble.state().voxelsRemoved };
    for (let round = 0; round < 8; round++) {
      s.combat.fireCarbine(s.players[0], eye, dir);
      await w.frames(6);
    }
    w.view(w.add(target, [-1.6, 0.25, 0.9]), target, 50);
    await w.frames(24);
    return {
      material: hit?.material ?? null,
      removed: window.rumble.state().voxelsRemoved - start.removed,
      carves: w.since(start.events, 'carve').length,
      hits: w.since(start.events, 'hitscan').length,
    };
  });
  await hideInterface(page);
  await capture(page, backend, 'carbine_brickwarm_chips');
  check(`${backend}: carbine rounds chip warm brick`, brick.removed > 0, JSON.stringify(brick));

  const vehicles = await page.evaluate(async () => {
    const w = window.sweep;
    const s = window.rumble.simulation();
    // Fire from a point with a clear line to the body, re-aimed every round as the vehicle moves.
    const shootAt = async (vehicle) => {
      const start = w.events.length;
      for (let round = 0; round < 6; round++) {
        const body = w.add([...vehicle.position], [0, 0.9, 0]);
        const eye = [[4.5, 1.2, 0], [-4.5, 1.2, 0], [0, 1.2, 4.5], [0, 1.2, -4.5], [3, 3, 3]]
          .map((offset) => w.add(body, offset))
          .find((from) => s.field.raycast(from, w.normalize(w.sub(body, from)), w.length(w.sub(body, from)) - 1.4) === null);
        if (eye) s.combat.fireCarbine(s.players[0], eye, w.normalize(w.sub(body, eye)));
        await w.frames(2);
      }
      return w.since(start, 'vehicle_hit').filter((event) => event.cause === 'bullet');
    };
    const cab = s.traffic.cabs.find((candidate) => candidate.mode === 'driving') ?? s.traffic.cabs[0];
    const cabHits = await shootAt(cab);
    const car = s.traffic.cableCars[0];
    const tramHits = await shootAt(car);
    return { cab: cabHits.length, cabDents: cabHits.filter((event) => event.vehicle === 'cybercab').length, tram: tramHits.filter((event) => event.vehicle === 'cable_car').length };
  });
  check(`${backend}: carbine rounds spark and dent a Cybercab and a cable car`, vehicles.cabDents > 0 && vehicles.tram > 0, JSON.stringify(vehicles));

  // Wait for a cable car to stop at a stop, then put a rocket into its side.
  const dwell = await page.evaluate(async () => {
    const w = window.sweep;
    const s = window.rumble.simulation();
    const begin = performance.now();
    let car = null;
    while (!car && performance.now() - begin < 40000) {
      car = s.traffic.cableCars.find((candidate) => candidate.mode === 'dwell') ?? null;
      if (!car) await new Promise(requestAnimationFrame);
    }
    if (!car) return { dwelling: false, modes: s.traffic.cableCars.map((candidate) => candidate.mode) };
    const at = [...car.position];
    w.view(w.add(at, [7, 3, 5]), w.add(at, [0, 1, 0]), 60);
    const start = w.events.length;
    const from = w.add(at, [3.5, 1.2, 0]);
    w.rocket(from, w.add(at, [0, 1.2, 0]));
    await w.frames(45);
    return {
      dwelling: true,
      derailed: w.since(start, 'cable_car_derailed').length > 0 || car.mode === 'derailed',
      mode: car.mode,
      at: at.map((v) => +v.toFixed(1)),
    };
  });
  await capture(page, backend, 'cable_car_dwell_derail');
  check(`${backend}: a rocket into a cable car stopped at its stop derails it`, dwell.dwelling && dwell.derailed, JSON.stringify(dwell));
  await page.evaluate(() => window.sweep.release());
}

// ---- 6. Cutter on open air, and the death camera beside a wall ----
async function verifyCutterAndDeathCamera(page, backend) {
  await fresh(page);
  await page.evaluate(() => window.sweep.stand([20, 0, 30], 0, 1.2));
  await page.keyboard.press('Digit3');
  await page.waitForTimeout(300);
  await page.evaluate(() => window.rumble.controls.look(0, 1.2));
  await page.mouse.move(viewport.width / 2, viewport.height / 2);
  const startEvents = await page.evaluate(() => window.sweep.events.length);
  await page.mouse.down();
  await page.waitForTimeout(2000);
  const cutter = await page.evaluate((start) => {
    const s = window.rumble.simulation();
    const player = s.players[0];
    return {
      weapon: s.hud(0).activeWeapon,
      heatSec: +player.cutter.heatSec.toFixed(2),
      overheated: window.sweep.since(start, 'cutter_overheated').length > 0,
      pulses: window.sweep.since(start, 'hitscan').length,
    };
  }, startEvents);
  await page.mouse.up();
  check(`${backend}: two seconds of Thermal Cutter on open sky do not overheat it`, cutter.weapon === 'thermal_cutter' && !cutter.overheated && cutter.heatSec < 1, JSON.stringify(cutter));

  // Knocked out with the back to a shop front: the death camera pulls out into the street.
  await page.evaluate(() => {
    const w = window.sweep;
    // Facing away from the +Z-facing shop front at z = -49.6: yaw = pi faces +Z.
    w.stand([8, 0, -48.9], Math.PI, 0);
  });
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    const s = window.rumble.simulation();
    s.damagePlayer(0, 999, -1, 'ELIMINATION', [8, s.players[0].mover.position[1] + 1, -46]);
  });
  await page.waitForTimeout(1300);
  const deathCamera = await page.evaluate(() => {
    const w = window.sweep;
    const s = window.rumble.simulation();
    const view = window.rumble.camera();
    if (!view.death) return { death: false };
    const head = w.add(view.death.spot, [0, 1.6, 0]);
    const reach = w.length(w.sub(view.position, head));
    const blocked = s.field.raycast(head, w.normalize(w.sub(view.position, head)), Math.max(0.01, reach));
    return {
      death: true,
      inSolid: w.solid(view.position),
      reach: +reach.toFixed(2),
      blocked: blocked ? +blocked.distance.toFixed(2) : null,
      wallGap: +(view.position[2] - -49.6).toFixed(2),
    };
  });
  await capture(page, backend, 'death_camera_by_wall');
  check(
    `${backend}: the knockout camera stays on the open side of the wall, pulled out at least 1.5 m`,
    deathCamera.death && !deathCamera.inSolid && deathCamera.blocked === null && deathCamera.reach >= 1.5 && deathCamera.wallGap > 0.3,
    JSON.stringify(deathCamera)
  );
}

// ---- GPU frame time with no portal open, against the baseline bundle ----
const GPU_POSES = [
  // Survey metres: a street view up Nob Hill, the Exchange plaza, and a high view over SoMa.
  [[39, 8, 45], [52, 9, 20], 62],
  [[90, 3.5, 175], [96, 6, 140], 62],
  [[120, 60, 220], [80, 0, 120], 55],
];

async function gpuSample(at, backend) {
  const page = await openPage(`gpu-${backend}`);
  try {
    await boot(page, backend, at);
    await hideInterface(page);
    const scale = await page.evaluate(() => {
      const renderer = window.rumble.renderer;
      renderer.resolution.enabled = false;
      renderer.resolution.scale = 0.7;
      renderer.resize(innerWidth, innerHeight);
      return { scale: renderer.resolution.scale, internal: window.rumble.stats().internalSize };
    });
    const medians = [];
    const passMs = {};
    for (const [from, to, fov] of GPU_POSES) {
      const readings = await page.evaluate(async ([from, to, fov]) => {
        window.rumble.surveyView(from, to, fov);
        for (let i = 0; i < 45; i++) await new Promise(requestAnimationFrame);
        const values = [];
        const passes = {};
        for (let i = 0; i < 90; i++) {
          await new Promise(requestAnimationFrame);
          const stats = window.rumble.stats();
          if (stats.gpuFrameMs !== null && stats.gpuFrameMs > 0) values.push(stats.gpuFrameMs);
          for (const [name, ms] of Object.entries(stats.passMs ?? {})) (passes[name] ??= []).push(ms);
        }
        return { values, passes };
      }, [from, to, fov]);
      const median = (list) => {
        const sorted = [...list].sort((a, b) => a - b);
        return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
      };
      medians.push(median(readings.values));
      for (const [name, list] of Object.entries(readings.passes)) passMs[name] = (passMs[name] ?? 0) + median(list);
    }
    const portals = await page.evaluate(() => window.rumble.simulation().players.flatMap((player) => player.portals).filter(Boolean).length);
    return { medians, scale, portals, passMs };
  } finally {
    await page.context().close();
  }
}

async function verifyGpu(backend) {
  if (!baselineOrigin) return check(`${backend}: GPU frame time with no portal open is within 1% of the baseline`, false, 'skipped: pass --baseline=<built checkout>');
  const current = [], baseline = [];
  // Alternate the bundles, and which goes first, so thermal drift and background load land on both.
  for (let round = 0; round < gpuRounds; round++) {
    if (round % 2 === 0) {
      baseline.push(await gpuSample(baselineOrigin, backend));
      current.push(await gpuSample(origin, backend));
    } else {
      current.push(await gpuSample(origin, backend));
      baseline.push(await gpuSample(baselineOrigin, backend));
    }
  }
  const passMean = (samples) => {
    const sums = {};
    for (const sample of samples) for (const [name, ms] of Object.entries(sample.passMs)) sums[name] = (sums[name] ?? 0) + ms / samples.length;
    return sums;
  };
  const passBefore = passMean(baseline), passAfter = passMean(current);
  console.log(`      gpu ${backend} per pass (sum of pose medians, ms): ` + Object.keys(passAfter).map((name) => `${name} ${(passBefore[name] ?? 0).toFixed(2)}->${passAfter[name].toFixed(2)}`).join(', '));
  const total = (samples) => {
    const sums = samples.map((sample) => sample.medians.reduce((sum, value) => sum + (value ?? NaN), 0));
    return sums.reduce((a, b) => a + b, 0) / sums.length;
  };
  const before = total(baseline), after = total(current);
  const delta = (after - before) / before;
  console.log(`      gpu ${backend} baseline ${JSON.stringify(baseline.map((sample) => sample.medians.map((v) => v && +v.toFixed(3))))} current ${JSON.stringify(current.map((sample) => sample.medians.map((v) => v && +v.toFixed(3))))} internal ${JSON.stringify(current[0].scale.internal)}`);
  if (!Number.isFinite(delta)) return check(`${backend}: GPU frame time with no portal open is within 1% of the baseline`, false, 'no GPU timer samples on this backend');
  check(
    `${backend}: GPU frame time with no portal open is within 1% of the baseline`,
    delta <= 0.01 && current.every((sample) => sample.portals === 0),
    `baseline ${before.toFixed(3)} ms, current ${after.toFixed(3)} ms over ${GPU_POSES.length} poses, delta ${(delta * 100).toFixed(2)}%`
  );
}

try {
  for (const backend of backends) {
    if (gpuOnly) {
      await verifyGpu(backend);
      continue;
    }
    const page = await openPage(backend);
    await boot(page, backend);
    check(`${backend}: backend boots and plays`, (await page.evaluate(() => window.rumble.state().backend)) === backend);
    await verifyPortals(page, backend);
    await verifyGrapple(page, backend);
    await verifyCollapse(page, backend);
    await verifyBlasts(page, backend);
    await verifyCarbineAndVehicles(page, backend);
    await verifyCutterAndDeathCamera(page, backend);
    check(`${backend}: automation never reaches the native pointer lock`, (await page.evaluate(() => window.blockedPointerLockRequests)) === 0);
    await page.context().close();
    await verifyGpu(backend);
  }
} catch (error) {
  check('run completes', false, error.stack ?? error.message);
} finally {
  check('no blue or violet glow in any frame (0.000%)', worstNeon.pixels === 0, `worst ${worstNeon.pixels} px (${((100 * worstNeon.pixels) / (viewport.width * viewport.height)).toFixed(3)}%) in ${worstNeon.name}`);
  check('no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 5).join(' | '));
  check('no uncaught page errors', pageErrors.length === 0, pageErrors.slice(0, 5).join(' | '));
  await browser.close();
  await server.close();
  await baselineServer?.close();
}

const failed = results.filter((result) => !result.passed).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
console.log(`frames: ${framesDirectory}`);
process.exit(failed ? 1 : 0);
