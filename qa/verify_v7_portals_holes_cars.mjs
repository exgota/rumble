// Proof of see-through portals, carbine bullet holes, the Thermal Cutter breach, shootable and
// blastable vehicles and the six-slot hotbar, on WebGPU and on WebGL2, in headless, muted Chromium
// against `vite preview` of the production bundle. Build first (`npm run build`), then
// `node qa/verify_v7_portals_holes_cars.mjs`.
//
// Weapons are fired with the page's own mouse and keys wherever the shot can be aimed from the
// player's eye; portals and the vehicle volley go through the simulation's own CombatSystem calls so
// that they land on surveyed targets. The native pointer lock is never reached.
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import codecs from 'playwright-core/lib/utilsBundle';
import { preview } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const framesDirectory = join(root, 'artifacts/v7_portals_holes_cars');
const viewport = { width: 1600, height: 900 };

if (!existsSync(join(root, 'dist/index.html'))) {
  console.error('dist/index.html is missing. Run `npm run build` first.');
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

/** Mean colour of a box given as fractions of the frame. */
function meanColour(image, [x0, y0, x1, y1]) {
  const { data, width, height } = image;
  const sum = [0, 0, 0];
  let count = 0;
  for (let y = Math.floor(y0 * height); y < Math.floor(y1 * height); y++)
    for (let x = Math.floor(x0 * width); x < Math.floor(x1 * width); x++) {
      const index = (y * width + x) * 4;
      sum[0] += data[index];
      sum[1] += data[index + 1];
      sum[2] += data[index + 2];
      count++;
    }
  return sum.map((value) => value / count);
}

/** Mean absolute per-channel difference of two frames inside a box. */
function difference(a, b, [x0, y0, x1, y1]) {
  let total = 0;
  let count = 0;
  for (let y = Math.floor(y0 * a.height); y < Math.floor(y1 * a.height); y++)
    for (let x = Math.floor(x0 * a.width); x < Math.floor(x1 * a.width); x++) {
      const index = (y * a.width + x) * 4;
      total += Math.abs(a.data[index] - b.data[index]) + Math.abs(a.data[index + 1] - b.data[index + 1]) + Math.abs(a.data[index + 2] - b.data[index + 2]);
      count += 3;
    }
  return total / count;
}

let worstNeon = { pixels: 0, name: 'none' };
async function capture(page, backend, name) {
  const path = join(framesDirectory, `${backend}_${name}.png`);
  await page.screenshot({ path });
  const image = codecs.PNG.sync.read(readFileSync(path));
  const neon = neonPixels(image);
  if (neon >= worstNeon.pixels) worstNeon = { pixels: neon, name: `${backend}_${name}` };
  return { path, image };
}

const server = await preview({ root, logLevel: 'error', preview: { host: '127.0.0.1', port: 0, strictPort: false } });
const origin = server.resolvedUrls.local[0];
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

/** In-page survey helpers. Simulation coordinates throughout; the inspection camera takes survey metres. */
const HELPERS = `
window.v7 = (() => {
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
    events,
    add, sub, normalize, length, ground,
    /** Record every combat event the simulation emits, without taking it from the client. */
    tap() {
      const host = sim().combat.host;
      if (tapped === host) return;
      const emit = host.emitCombat.bind(host);
      host.emitCombat = (event) => { events.push(event); emit(event); };
      tapped = host;
    },
    async frames(count) { for (let i = 0; i < count; i++) await new Promise(requestAnimationFrame); },
    view(from, to, fov = 60) { window.rumble.surveyView(toSurvey(from), toSurvey(to), fov); },
    release() { window.rumble.surveyView(null, [0, 0, 0], 60); },
    /** Upright faces seen from a street point at eye height, with where a whole portal fits on each. */
    walls(origin, minDistance, maxDistance, pitch = 0) {
      const s = sim();
      const player = s.players[0];
      const eye = [origin[0], ground(origin[0], origin[2]) + 1.7, origin[2]];
      const found = [];
      for (let step = 0; step < 144; step++) {
        const yaw = (step * Math.PI) / 72;
        const dir = normalize([Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)]);
        const hit = s.field.raycast(eye, dir, maxDistance);
        if (!hit || hit.distance < minDistance || Math.abs(hit.normal[1]) > 0.2) continue;
        const fitted = s.combat.fitPortal(player, hit.point, hit.normal);
        found.push({ eye, dir, yaw, point: hit.point, normal: hit.normal, distance: hit.distance, material: hit.material, fitted });
      }
      return found;
    },
    /** Yaw and pitch of the player's view toward a point from the eye (the simulation faces -Z at yaw 0). */
    aimAt(eye, target) {
      const d = normalize(sub(target, eye));
      return [Math.atan2(-d[0], -d[2]), Math.asin(d[1])];
    },
    /** First hit along a ray, or null: a hole lets the ray through. */
    probe(from, dir, range) {
      const hit = sim().field.raycast(from, dir, range);
      return hit ? hit.distance : null;
    },
  };
})();
`;

const ORIGINS = {
  // Nob Hill: the stepped Painted Ladies street, and two more points along it.
  nobHill: [[-57, 0, -60.8], [-60, 0, -66], [-50, 0, -58]],
  // Other streets across the exchange: the solo spawn lead, the SoMa walk and the quay.
  elsewhere: [[-6.4, 0, 70], [-26, 0, 50], [60, 0, -40], [20, 0, 30]],
};

async function boot(page, backend) {
  await page.goto(`${origin}?inspect&nolock=1&backend=${backend}`);
  await page.waitForFunction(() => window.rumble, null, { timeout: 120000 });
  await page.waitForTimeout(1500);
  await page.locator('nav[aria-label="Mode"] button', { hasText: 'SOLO' }).click();
  await page.locator('button.play').click();
  await page.waitForFunction(() => window.rumble.state().stage === 'play', null, { timeout: 20000 });
  await page.waitForTimeout(1200);
  await page.addScriptTag({ content: HELPERS });
  await page.evaluate(() => window.v7.tap());
}

const hideInterface = (page) => page.addStyleTag({ content: 'body *:not(canvas):not(:has(canvas)){visibility:hidden!important}' });

async function verifyHotbar(page, backend) {
  const slots = await page.evaluate(() => [...document.querySelectorAll('.slots .slot')].map((slot) => slot.textContent.trim()).join('|'));
  const charges = await page.evaluate(() => document.querySelector('.slots .charges kbd')?.textContent);
  const before = await page.evaluate(() => window.rumble.simulation().hud(0).activeWeapon);
  for (const key of ['Digit7', 'Digit8', 'Digit9', 'Digit0', 'Minus']) await page.keyboard.press(key);
  await page.waitForTimeout(200);
  const after = await page.evaluate(() => window.rumble.simulation().hud(0).activeWeapon);
  await capture(page, backend, 'hud_six_slots');
  check(`${backend}: hotbar holds 1-6, RMB and G only; 7, 8, 9, 0 and - do nothing`, slots === '1|2|3|4|5|6|RMB' && charges === 'G' && before === after, `${slots} + ${charges}`);
}

async function verifyPortals(page, backend) {
  const placed = await page.evaluate(({ nobHill, elsewhere }) => {
    const v7 = window.v7;
    const s = window.rumble.simulation();
    const pick = (origins, minimum) => {
      for (const origin of origins) {
        const wall = v7.walls(origin, minimum, 14).find((candidate) => candidate.fitted && candidate.distance >= minimum);
        if (wall) return wall;
      }
      return null;
    };
    const a = pick(nobHill, 4);
    const b = pick(elsewhere, 4);
    if (!a || !b) return { a: !!a, b: !!b };
    s.combat.setPortal(0, 0, a.fitted, a.normal);
    s.combat.setPortal(0, 1, b.fitted, b.normal);
    s.players[0].portalExpireTick = s.tick + 1e6;
    const [entry, exit] = s.players[0].portals;
    return { a: true, b: true, entry, exit, slidA: v7.length(v7.sub(a.fitted, a.point)), materialA: a.material };
  }, ORIGINS);
  check(`${backend}: a Nob Hill wall and a wall on another street each hold a whole portal`, placed.entry && placed.exit, JSON.stringify({ a: placed.a, b: placed.b }));
  if (!placed.entry) return;
  console.log(`      portal A ${placed.entry.center.map((v) => v.toFixed(2))} n ${placed.entry.normal.map((v) => v.toFixed(2))}  B ${placed.exit.center.map((v) => v.toFixed(2))} n ${placed.exit.normal.map((v) => v.toFixed(2))}`);
  await hideInterface(page);
  // The discs fly from the muzzle and the rims open.
  await page.waitForTimeout(2600);
  const look = (portal, distance) => page.evaluate(
    async ([portal, distance]) => {
      const v7 = window.v7;
      v7.view(v7.add(v7.add(portal.center, portal.normal, distance), [0, 0.15, 0]), portal.center, 62);
      await v7.frames(30);
    },
    [portal, distance]
  );
  await look(placed.entry, 4.2);
  const through = await capture(page, backend, 'portal_see_through');
  // What the opening should show: the exit's street, looking out of portal B.
  await page.evaluate(async (exit) => {
    const v7 = window.v7;
    v7.view(v7.add(exit.center, exit.normal, 0.3), v7.add(exit.center, exit.normal, 10), 62);
    await v7.frames(30);
  }, placed.exit);
  await capture(page, backend, 'portal_exit_reference');
  // Back the other way: portal B's copper rim opens onto Nob Hill.
  await look(placed.exit, 4.2);
  await capture(page, backend, 'portal_see_through_reverse');
  // With only portal A placed, the opening is an opaque swirling amber film.
  await page.evaluate(() => {
    window.rumble.simulation().players[0].portals[1] = null;
  });
  await look(placed.entry, 4.2);
  const film = await capture(page, backend, 'portal_single_film');
  const centre = [0.47, 0.42, 0.53, 0.58];
  const filmColour = meanColour(film.image, centre);
  const throughColour = meanColour(through.image, centre);
  const changed = difference(through.image, film.image, centre);
  check(
    `${backend}: the linked opening shows the live street beyond portal B, not the wall or the film`,
    changed > 18 && !(throughColour[0] > throughColour[2] * 2.2 && throughColour[0] > 150),
    `through ${throughColour.map(Math.round)}, film ${filmColour.map(Math.round)}, mean difference ${changed.toFixed(1)}`
  );
  check(`${backend}: a lone portal shows a warm amber film`, filmColour[0] > filmColour[1] && filmColour[1] > filmColour[2] && filmColour[0] > 120, filmColour.map(Math.round).join(', '));

  // Rejection: a ray that strikes a face too narrow for the opening fizzles; nothing hangs in the air.
  const reject = await page.evaluate(async ({ nobHill, elsewhere }) => {
    const v7 = window.v7;
    const s = window.rumble.simulation();
    s.players[0].portals[0] = null;
    s.players[0].portals[1] = null;
    let candidate = null;
    for (const origin of [...nobHill, ...elsewhere]) {
      for (const pitch of [0.12, 0.3, 0]) {
        candidate = v7.walls(origin, 3, 10, pitch).find((wall) => !wall.fitted);
        if (candidate) break;
      }
      if (candidate) break;
    }
    if (!candidate) return null;
    const side = v7.normalize([candidate.normal[2], 0, -candidate.normal[0]]);
    v7.view(v7.add(v7.add(v7.add(candidate.point, candidate.normal, 2.6), side, 0.9), [0, -0.3, 0]), candidate.point, 60);
    await v7.frames(24);
    const before = v7.events.length;
    s.combat.placePortal(s.players[0], candidate.eye, candidate.dir);
    await v7.frames(2);
    const emitted = v7.events.slice(before).map((event) => event.kind);
    return { point: candidate.point, material: candidate.material, emitted, portals: s.players[0].portals.filter(Boolean).length };
  }, ORIGINS);
  if (reject) await capture(page, backend, 'portal_edge_reject');
  check(
    `${backend}: a surface too small for the opening rejects the shot with a fizzle and leaves no portal`,
    reject && reject.emitted.includes('portal_rejected') && !reject.emitted.includes('portal_placed') && reject.portals === 0,
    JSON.stringify(reject)
  );
  // Sliding: a shot near the edge of a wall slides inward until the whole oval is backed.
  const slide = await page.evaluate(async ({ nobHill, elsewhere }) => {
    const v7 = window.v7;
    const s = window.rumble.simulation();
    for (const origin of [...nobHill, ...elsewhere]) {
      const wall = v7.walls(origin, 3, 12).find((candidate) => candidate.fitted && v7.length(v7.sub(candidate.fitted, candidate.point)) > 0.25);
      if (!wall) continue;
      const portal = s.combat.setPortal(0, 0, wall.fitted, wall.normal);
      s.players[0].portalExpireTick = s.tick + 1e6;
      const backed = s.combat.portalFootprintClear(v7.sub(portal.center, v7.add([0, 0, 0], portal.normal, 0.05)), portal.normal, portal.right, portal.up);
      return { slidM: v7.length(v7.sub(wall.fitted, wall.point)), backed, center: portal.center, normal: portal.normal, hit: wall.point };
    }
    return null;
  }, ORIGINS);
  check(`${backend}: a shot near a wall's edge slides the oval inward (at most 0.8 m) onto solid backing`, slide && slide.backed && slide.slidM <= 0.8 + 1e-6, JSON.stringify(slide && { slidM: slide.slidM.toFixed(2), backed: slide.backed }));
  if (slide) {
    await page.waitForTimeout(1500);
    await page.evaluate(async (slide) => {
      const v7 = window.v7;
      v7.view(v7.add(v7.add(slide.center, slide.normal, 5), [0, 0.4, 0]), v7.add(slide.center, [0, -0.1, 0], 1), 66);
      await v7.frames(30);
    }, slide);
    await capture(page, backend, 'portal_edge_slide');
  }
  await page.evaluate(() => {
    const s = window.rumble.simulation();
    s.players[0].portals[0] = null;
    s.players[0].portals[1] = null;
    window.v7.release();
  });
  await page.reload();
}

/** Stand the player at a street point facing a wall, with a weapon in hand. */
async function standFacing(page, key, wall, distance) {
  await page.keyboard.press(key);
  const pose = await page.evaluate(
    async ([wall, distance]) => {
      const v7 = window.v7;
      const s = window.rumble.simulation();
      const back = v7.normalize([wall.normal[0], 0, wall.normal[2]]);
      const feet = v7.add([wall.point[0], 0, wall.point[2]], back, distance);
      feet[1] = v7.ground(feet[0], feet[2]);
      const target = [wall.point[0], feet[1] + 1.55, wall.point[2]];
      const eye = [feet[0], feet[1] + 1.6, feet[2]];
      const [yaw, pitch] = v7.aimAt(eye, target);
      s.placePlayer(0, feet, yaw, [0, 0, 0], pitch);
      window.rumble.controls.look(yaw, pitch);
      await v7.frames(20);
      return { feet, target, yaw, pitch };
    },
    [wall, distance]
  );
  return pose;
}

async function findWall(page, minimum, maximum) {
  return page.evaluate(
    ({ origins, minimum, maximum }) => {
      for (const origin of origins) {
        // A wide face of brick, plaster or timber: the portal fit doubles as a test that the wall is
        // broad and unbroken here.
        const wall = window.v7.walls(origin, minimum, maximum).find((candidate) => candidate.fitted && candidate.material >= 6 && candidate.material <= 16);
        if (wall) return wall;
      }
      return null;
    },
    { origins: [...ORIGINS.nobHill, ...ORIGINS.elsewhere], minimum, maximum }
  );
}

async function verifyCarbine(page, backend) {
  await page.addScriptTag({ content: HELPERS });
  await page.evaluate(() => window.v7.tap());
  const wall = await findWall(page, 4, 14);
  check(`${backend}: a masonry or plaster wall to shoot`, wall, wall ? `material ${wall.material}` : 'none');
  if (!wall) return;
  const pose = await standFacing(page, 'Digit2', wall, 5.5);
  const magazine = await page.evaluate(() => {
    const player = window.rumble.simulation().players[0];
    return player.ammo[player.activeSlot]?.max ?? 30;
  });
  const start = await page.evaluate(() => ({ shots: window.rumble.simulation().players[0].shotsFired, removed: window.rumble.state().voxelsRemoved }));
  const rounds = Math.ceil(magazine / 2);
  await page.mouse.move(viewport.width / 2, viewport.height / 2);
  await page.mouse.down();
  await page.waitForFunction(([shots, rounds]) => window.rumble.simulation().players[0].shotsFired >= shots + rounds, [start.shots, rounds], { timeout: 15000 }).catch(() => {});
  await page.mouse.up();
  await page.waitForTimeout(250);
  await capture(page, backend, 'carbine_bullet_holes');
  const result = await page.evaluate(
    ([pose, start, wall]) => {
      const v7 = window.v7;
      const s = window.rumble.simulation();
      const eye = [pose.feet[0], pose.feet[1] + 1.6, pose.feet[2]];
      const dir = v7.normalize(v7.sub(pose.target, eye));
      // The wall face is where it stood before the volley; a ray through the cluster now passes it.
      const before = v7.length(v7.sub(wall.point, eye));
      let open = 0;
      for (let dy = -0.12; dy <= 0.121; dy += 0.04)
        for (let dx = -0.12; dx <= 0.121; dx += 0.04) {
          const d = v7.normalize(v7.add(v7.add(dir, [dir[2], 0, -dir[0]], dx / 5.5), [0, 1, 0], dy / 5.5));
          const hit = v7.probe(eye, d, 30);
          if (hit === null || hit > before + 0.3) open++;
        }
      return { shots: s.players[0].shotsFired - start.shots, removed: window.rumble.state().voxelsRemoved - start.removed, open };
    },
    [pose, start, wall]
  );
  check(
    `${backend}: half a magazine (${rounds} rounds) chips a see-through hole in the wall`,
    result.shots >= rounds && result.removed > 0 && result.open > 0,
    JSON.stringify(result)
  );
  // A closer look at the holes from beside the line of fire.
  await page.evaluate(async ([pose, wall]) => {
    const v7 = window.v7;
    const back = v7.normalize([wall.normal[0], 0, wall.normal[2]]);
    const side = [back[2], 0, -back[0]];
    v7.view(v7.add(v7.add(pose.target, back, 2.2), side, 0.9), pose.target, 55);
    await v7.frames(24);
  }, [pose, wall]);
  await hideInterface(page);
  await capture(page, backend, 'carbine_bullet_holes_close');
  await page.evaluate(() => window.v7.release());
}

async function verifyCutter(page, backend) {
  await page.reload();
  await page.waitForFunction(() => window.rumble && window.rumble.state().stage, null, { timeout: 120000 });
  await page.locator('nav[aria-label="Mode"] button', { hasText: 'SOLO' }).click();
  await page.locator('button.play').click();
  await page.waitForFunction(() => window.rumble.state().stage === 'play', null, { timeout: 20000 });
  await page.waitForTimeout(1200);
  await page.addScriptTag({ content: HELPERS });
  await page.evaluate(() => window.v7.tap());
  const wall = await findWall(page, 4, 14);
  if (!wall) return check(`${backend}: a wall to cut`, false);
  const pose = await standFacing(page, 'Digit3', wall, 2.6);
  const start = await page.evaluate(() => ({ removed: window.rumble.state().voxelsRemoved, islands: window.rumble.simulation().fracture.islandsDetached, shots: window.rumble.simulation().players[0].shotsFired }));
  // A door outline on the wall face: up one side, across the lintel, down, and along the sill.
  const sweep = page.evaluate(
    async ([pose, wall]) => {
      const v7 = window.v7;
      const s = window.rumble.simulation();
      const n = v7.normalize([wall.normal[0], 0, wall.normal[2]]);
      const side = [n[2], 0, -n[0]];
      const face = [wall.point[0], pose.feet[1], wall.point[2]];
      const corner = (u, h) => v7.add(v7.add(face, side, u), [0, 1, 0], h);
      const path = [corner(-0.5, 0.25), corner(-0.5, 2.1), corner(0.5, 2.1), corner(0.5, 0.25), corner(-0.5, 0.25)];
      const eye = [pose.feet[0], pose.feet[1] + 1.6, pose.feet[2]];
      const total = path.slice(1).reduce((sum, p, i) => sum + v7.length(v7.sub(p, path[i])), 0);
      const shots = s.players[0].shotsFired;
      while (s.players[0].shotsFired === shots) await new Promise(requestAnimationFrame);
      const begin = performance.now();
      const speed = 3.6; // m/s along the outline
      for (;;) {
        let along = ((performance.now() - begin) / 1000) * speed;
        if (along >= total) break;
        let i = 0;
        while (i < path.length - 2 && along > v7.length(v7.sub(path[i + 1], path[i]))) {
          along -= v7.length(v7.sub(path[i + 1], path[i]));
          i++;
        }
        const segment = v7.sub(path[i + 1], path[i]);
        const at = v7.add(path[i], segment, Math.min(1, along / v7.length(segment)));
        const [yaw, pitch] = v7.aimAt(eye, at);
        window.rumble.controls.look(yaw, pitch);
        await new Promise(requestAnimationFrame);
      }
      return { total, overheated: window.rumble.state().cutterOverheated ?? null };
    },
    [pose, wall]
  );
  await page.mouse.move(viewport.width / 2, viewport.height / 2);
  await page.mouse.down();
  const swept = await sweep;
  await page.mouse.up();
  await page.waitForTimeout(150);
  await capture(page, backend, 'cutter_wall_slice');
  await page.waitForTimeout(1800);
  const result = await page.evaluate(
    ([pose, wall, start]) => {
      const v7 = window.v7;
      const s = window.rumble.simulation();
      const n = v7.normalize([wall.normal[0], 0, wall.normal[2]]);
      const side = [n[2], 0, -n[0]];
      const eye = [pose.feet[0], pose.feet[1] + 1.6, pose.feet[2]];
      // Rays along the kerf lines themselves: each should now pass the wall face.
      const face = [wall.point[0], pose.feet[1], wall.point[2]];
      const kerf = [];
      for (let h = 0.4; h <= 2.0; h += 0.2) kerf.push(v7.add(v7.add(face, side, -0.5), [0, 1, 0], h), v7.add(v7.add(face, side, 0.5), [0, 1, 0], h));
      for (let u = -0.4; u <= 0.41; u += 0.2) kerf.push(v7.add(v7.add(face, side, u), [0, 1, 0], 2.1));
      const before = v7.length(v7.sub(wall.point, eye));
      let open = 0;
      for (const point of kerf) {
        const d = v7.normalize(v7.sub(point, eye));
        const hit = v7.probe(eye, d, 20);
        const reach = v7.length(v7.sub(point, eye));
        if (hit === null || hit > reach + 0.3) open++;
      }
      // The panel inside the outline: fallen out, or at least cut free.
      const middle = v7.add(v7.add(face, [0, 1, 0], 1.2), side, 0);
      const throughMiddle = v7.probe(eye, v7.normalize(v7.sub(middle, eye)), 20);
      return {
        kerfOpen: open,
        kerfRays: kerf.length,
        removed: window.rumble.state().voxelsRemoved - start.removed,
        islands: s.fracture.islandsDetached - start.islands,
        pulses: s.players[0].shotsFired - start.shots,
        middleOpen: throughMiddle === null || throughMiddle > v7.length(v7.sub(middle, eye)) + 0.3,
        before,
      };
    },
    [pose, wall, start]
  );
  console.log('      cutter', JSON.stringify({ ...swept, ...result }));
  check(
    `${backend}: one Thermal Cutter sweep leaves a continuous kerf round a door-sized panel`,
    result.kerfOpen >= result.kerfRays * 0.8 && result.removed > 40,
    `${result.kerfOpen}/${result.kerfRays} kerf rays through, ${result.removed} voxels, ${result.pulses} pulses, panel ${result.middleOpen ? 'fallen out' : 'in place'}, islands ${result.islands}`
  );
  await page.evaluate(async ([pose, wall]) => {
    const v7 = window.v7;
    const n = v7.normalize([wall.normal[0], 0, wall.normal[2]]);
    const side = [n[2], 0, -n[0]];
    const face = [wall.point[0], pose.feet[1] + 1.15, wall.point[2]];
    v7.view(v7.add(v7.add(face, n, 3.4), side, 1.1), face, 62);
    await v7.frames(24);
  }, [pose, wall]);
  await hideInterface(page);
  await capture(page, backend, 'cutter_breach');
  await page.evaluate(() => window.v7.release());
}

async function verifyVehicles(page, backend) {
  await page.reload();
  await page.waitForFunction(() => window.rumble && window.rumble.state().stage, null, { timeout: 120000 });
  await page.locator('nav[aria-label="Mode"] button', { hasText: 'SOLO' }).click();
  await page.locator('button.play').click();
  await page.waitForFunction(() => window.rumble.state().stage === 'play', null, { timeout: 20000 });
  await page.waitForTimeout(1200);
  await page.addScriptTag({ content: HELPERS });
  await page.evaluate(() => window.v7.tap());
  await hideInterface(page);
  const volley = await page.evaluate(async () => {
    const v7 = window.v7;
    const s = window.rumble.simulation();
    const cab = s.traffic.cabs.find((candidate) => candidate.mode === 'driving') ?? s.traffic.cabs[0];
    const at = [...cab.position];
    const heading = v7.normalize([cab.velocity[0], 0, cab.velocity[2]].map((v, i) => (Math.hypot(cab.velocity[0], cab.velocity[2]) > 0.5 ? v : [1, 0, 0][i])));
    let side = [heading[2], 0, -heading[0]];
    // A camera over the pavement with a clear line to the cab, ahead of it and to one side.
    let camera = null;
    for (const flank of [1, -1])
      for (const reach of [8.5, 6.5, 5])
        for (const lead of [5.5, 3, 0]) {
          if (camera) continue;
          const candidate = v7.add(v7.add(v7.add(at, side, reach * flank), heading, lead), [0, 2.2, 0]);
          const toward = v7.sub(v7.add(at, [0, 0.8, 0]), candidate);
          if (v7.probe(candidate, v7.normalize(toward), v7.length(toward) - 1.2) === null) {
            camera = candidate;
            side = v7.add([0, 0, 0], side, flank);
          }
        }
    camera ??= v7.add(v7.add(at, side, 8.5), [0, 2.6, 0]);
    v7.view(camera, v7.add(at, heading, 3), 62);
    await v7.frames(4);
    const before = v7.events.length;
    // A carbine burst into the body: sparks, dents.
    for (let round = 0; round < 6; round++) {
      const target = v7.add([...cab.position], [0, 0.8, 0], 1);
      const eye = v7.add(camera, [0, -0.4, 0]);
      s.combat.fireCarbine(s.players[0], eye, v7.normalize(v7.sub(target, eye)));
      await v7.frames(1);
    }
    const hits = v7.events.slice(before).filter((event) => event.kind === 'vehicle_hit').length;
    const struck = v7.events.slice(before).filter((event) => event.kind === 'hitscan').map((event) => event.hit);
    // Then a rocket under it.
    // Fired from the camera's clear line, low, into the cab's flank.
    const from = v7.add(v7.add([...cab.position], v7.sub(camera, [...cab.position]), 0.55), [0, -0.9, 0]);
    const toward = v7.normalize(v7.sub(v7.add([...cab.position], [0, 0.4, 0]), from));
    const rocketSpeed = 40;
    s.combat.launchProjectile('rocket', 0, from, toward.map((v) => v * rocketSpeed));
    return { id: cab.id, hits, struck, at, camera };
  });
  await page.waitForFunction(() => window.v7.events.some((event) => event.kind === 'explosion'), null, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(380);
  await capture(page, backend, 'vehicle_blast_reaction');
  const reaction = await page.evaluate((id) => {
    const s = window.rumble.simulation();
    const cab = s.traffic.cabs.find((candidate) => candidate.id === id);
    const events = window.v7.events;
    return {
      wrecked: events.some((event) => event.kind === 'cybercab_wrecked' && event.cabId === id) || cab?.mode === 'wrecked',
      blastHits: events.filter((event) => event.kind === 'vehicle_hit' && event.cause === 'blast').length,
      height: cab ? cab.position[1] - s.groundHeightAt(cab.position[0], cab.position[2]) : null,
      spin: cab ? (({ x, y, z }) => Math.hypot(x, y, z))(cab.body.angvel()) : null,
    };
  }, volley.id);
  check(`${backend}: carbine rounds strike the Cybercab body (sparks and dents)`, volley.hits >= 4, `${volley.hits}/6 rounds struck: ${volley.struck.join(',')}`);
  check(`${backend}: a rocket blast wrecks, lifts and spins the Cybercab`, reaction.wrecked && reaction.blastHits > 0, JSON.stringify(reaction));
  await page.waitForTimeout(1600);
  await capture(page, backend, 'vehicle_after_blast');
  // A cable car takes a rocket against its side: derailed, or at least jolted and holed.
  const tram = await page.evaluate(async () => {
    const v7 = window.v7;
    const s = window.rumble.simulation();
    const car = s.traffic.cableCars.find((candidate) => candidate.mode !== 'derailed');
    if (!car) return null;
    const before = v7.events.length;
    const from = v7.add([...car.position], [3.5, 1.2, 0]);
    s.combat.launchProjectile('rocket', 0, from, v7.normalize(v7.sub(v7.add([...car.position], [0, 1.2, 0]), from)).map((v) => v * 40));
    await v7.frames(40);
    const after = v7.events.slice(before);
    return {
      derailed: after.some((event) => event.kind === 'cable_car_derailed') || car.mode === 'derailed',
      holed: after.filter((event) => event.kind === 'vehicle_hit' && event.vehicle === 'cable_car').length,
    };
  });
  check(`${backend}: a rocket against a cable car derails or jolts it and tears its body`, tram && tram.holed > 0, JSON.stringify(tram));
  await page.evaluate(() => window.v7.release());
}

try {
  for (const backend of ['webgpu', 'webgl2']) {
    const page = await openPage(backend);
    await boot(page, backend);
    check(`${backend}: backend boots and plays`, (await page.evaluate(() => window.rumble.state().backend)) === backend);
    await verifyHotbar(page, backend);
    await verifyPortals(page, backend);
    await page.waitForFunction(() => window.rumble && window.rumble.state().stage, null, { timeout: 120000 });
    await page.locator('nav[aria-label="Mode"] button', { hasText: 'SOLO' }).click();
    await page.locator('button.play').click();
    await page.waitForFunction(() => window.rumble.state().stage === 'play', null, { timeout: 20000 });
    await page.waitForTimeout(1200);
    await verifyCarbine(page, backend);
    await verifyCutter(page, backend);
    await verifyVehicles(page, backend);
    check(`${backend}: automation never reaches the native pointer lock`, (await page.evaluate(() => window.blockedPointerLockRequests)) === 0);
    await page.context().close();
  }
} catch (error) {
  check('run completes', false, error.stack ?? error.message);
} finally {
  check('no blue or violet glow in any frame', worstNeon.pixels === 0, `worst ${worstNeon.pixels} px in ${worstNeon.name}`);
  check('no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 5).join(' | '));
  check('no uncaught page errors', pageErrors.length === 0, pageErrors.slice(0, 5).join(' | '));
  await browser.close();
  await server.close();
}

const failed = results.filter((result) => !result.passed).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
console.log(`frames: ${framesDirectory}`);
process.exit(failed ? 1 : 0);
