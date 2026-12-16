// End-to-end check of the integrated game in headless, muted Chromium, against `vite preview` of the
// production bundle. Build first (`npm run build`), then `node qa/verify_v4_integrated_mvp.mjs`.
//
// The match is driven by an in-page autopilot: it aims at the bot and, when a duel stalls, moves the
// local player next to it through the simulation's `placePlayer`. The death camera is forced the same
// way, by putting the player into the bay. Everything else goes through the page's own mouse, keys and
// buttons. `?inspect&nolock=1` exposes `window.rumble` for aim and for reading state.
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { preview } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const framesDirectory = join(root, 'artifacts/v5_bell_exchange_frames');
const proofPath = join(root, 'artifacts/v5_bell_exchange_proof.png');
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

const frames = new Map();
async function capture(page, name, caption) {
  const path = join(framesDirectory, `${name}.png`);
  await page.screenshot({ path });
  frames.set(name, { path, caption });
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
    else if (message.type() === 'warning') console.log(`      console warning [${label}] ${message.text().slice(0, 200)}`);
  });
  page.on('pageerror', (error) => pageErrors.push(`[${label}] ${error.stack ?? error.message}`));
  return page;
}

const state = (page) => page.evaluate(() => window.rumble.state());
const waitFor = (page, expression, timeout = 15000) => page.waitForFunction(expression, null, { timeout, polling: 30 });
/** True when the expression turns true in time; false instead of throwing when it does not. */
const reached = (page, expression, timeout) =>
  waitFor(page, expression, timeout).then(
    () => true,
    () => false
  );
const aim = (page, yaw, pitch) => page.evaluate(([y, p]) => window.rumble.controls.look(y, p), [yaw, pitch]);
const hudState = (page) => page.evaluate(() => window.rumble.simulation().hud(0));

async function click(page, button = 'left', holdMs = 60) {
  // Over the canvas, not over whichever button was clicked last.
  await page.mouse.move(viewport.width / 2, viewport.height / 2);
  await page.mouse.down({ button });
  await page.waitForTimeout(holdMs);
  await page.mouse.up({ button });
}

async function boot(page, query) {
  await page.goto(`${origin}?inspect&nolock=1${query}`);
  await page.waitForFunction(() => window.rumble, null, { timeout: 120000 });
  await page.waitForTimeout(1500);
}

async function play(page, mode) {
  await page.locator('nav[aria-label="Mode"] button', { hasText: mode }).click();
  await page.locator('button.play').click();
}

// ------------------------------------------------------------------ Solo Sandbox
function checkCut(result, label) {
  check(
    label + ' continuous take arrives at the assigned eye after the actor finishes walking',
    result.cutSeconds === 5.25 &&
      result.cutCompleted >= 5249 &&
      result.cutCompleted <= 5250 + Math.max(50, 2 * result.frameMs) &&
      result.cutSwitched >= 5249 &&
      result.cutSwitched <= result.cutCompleted &&
      result.sounds.matchFound > 0 &&
      result.sounds.foghorn > 0,
    JSON.stringify({ switchMs: result.cutSwitched, controlMs: result.cutCompleted, frameMs: result.frameMs, sounds: result.sounds })
  );
}

async function verifySolo(page) {
  await page.goto(`${origin}?inspect&nolock=1`);
  await page.waitForTimeout(600);
  await capture(page, '01_boot_assembly', 'Boot A: city assembly tied to stream progress');
  await page.waitForFunction(() => window.rumble, null, { timeout: 120000 });
  await page.waitForTimeout(2500);
  const lobby = await state(page);
  check('WebGPU backend boots into the lobby', lobby.backend === 'webgpu' && lobby.stage === 'menu', `${lobby.backend}, ${lobby.stage}`);
  check(
    'Fresh sessions and settings agree on golden-hour default',
    await page.evaluate(() => window.rumble.renderer.weatherPhase === 0.72 && document.querySelector('#rumble-weather').value === '0.72')
  );
  await capture(page, '02_lobby', 'Nob Hill • live lobby, limp Hybrid III and Cybercab');

  await play(page, 'SOLO');
  check('PLAY on SOLO starts the match cut', await reached(page, () => window.rumble.state().stage === 'drop', 1000));
  await capture(page, '03_drop_in', 'Match found • shudder and drop');
  check('drop-in lands in first person', await reached(page, () => window.rumble.state().stage === 'play', 10000));
  await page.waitForTimeout(900);
  await capture(page, '04_solo_spawn', 'Solo Sandbox: 6 weapons, unlimited C4');
  const pristine = await state(page);
  checkCut(pristine, 'solo');
  check('42 building parcels loaded', pristine.buildings === 42);
  check(
    'Solo opens on west lead',
    await page.evaluate(() => {
      const p = window.rumble.simulation().players[0].mover.position;
      return Math.hypot(p[0] + 52, p[2] + 49.6) < 0.4;
    })
  );

  // Rocket into the right-hand facades.
  await aim(page, -1.25, 0.04);
  await page.waitForTimeout(250);
  await click(page);
  check('rocket explodes', await reached(page, `window.rumble.state().explosions > ${pristine.explosions}`, 6000));
  await page.waitForTimeout(40);
  await capture(page, '05_rocket_fireball', 'Rocket impact: blackbody fireball, soot and dust');
  await page.waitForTimeout(2800);
  const cratered = await state(page);
  check(
    'rocket carves live voxels',
    cratered.voxelsRemoved > pristine.voxelsRemoved && cratered.solidVoxels < pristine.solidVoxels,
    `${cratered.voxelsRemoved} removed, renderer field ${pristine.solidVoxels} -> ${cratered.solidVoxels}`
  );
  check('procedural audio cues fire', Object.keys(cratered.sounds).length > 0, Object.keys(cratered.sounds).join(', '));
  await capture(page, '06_voxel_crater', 'The crater stays in the voxel world');

  // Right-click grapple. Spawn sits in an intersection, so aim at a corner facade within its 35 m reach.
  await aim(page, 1.45, 0.4);
  await page.waitForTimeout(250);
  const before = await page.evaluate(() => [...window.rumble.simulation().players[0].mover.position]);
  await page.mouse.move(viewport.width / 2, viewport.height / 2);
  await page.mouse.down({ button: 'right' });
  check('RMB grapple latches', await reached(page, () => window.rumble.state().grappleVisible, 3000));
  await page.waitForTimeout(220);
  await capture(page, '07_grapple', 'RMB grapple from the lower left, no hands');
  await page.waitForTimeout(400);
  await page.mouse.up({ button: 'right' });
  const after = await page.evaluate(() => [...window.rumble.simulation().players[0].mover.position]);
  check('grapple moves the player', Math.hypot(after[0] - before[0], after[1] - before[1], after[2] - before[2]) > 1);

  // C4: aim with G held, release to throw, hold G again to detonate.
  await page.keyboard.press('KeyR');
  await page.waitForTimeout(1200);
  // Throw down the middle of the street, wherever the grapple left the player.
  const [x] = await page.evaluate(() => [...window.rumble.simulation().players[0].mover.position]);
  await aim(page, Math.atan2(x, 12), -0.04);
  await page.waitForTimeout(300);
  await page.keyboard.down('KeyG');
  await page.waitForTimeout(700);
  check('holding G with nothing armed shows the throw arc', (await state(page)).arcVisible);
  await capture(page, '08_c4_throw_arc', 'G held: dashed amber throw arc');
  await page.keyboard.up('KeyG');
  check('releasing G throws one charge', await reached(page, () => window.rumble.simulation().snapshot().charges.length === 1, 3000));
  await page.waitForTimeout(1500);
  const armed = await state(page);
  await page.keyboard.down('KeyG');
  await page.waitForTimeout(220);
  await capture(page, '09_c4_detonate_ring', 'Armed charge: holding G fills the detonate ring');
  const detonated = await reached(page, `window.rumble.state().explosions > ${armed.explosions}`, 3000);
  await page.waitForTimeout(50);
  await capture(page, '10_c4_detonation', 'C4 detonation');
  await page.keyboard.up('KeyG');
  await page.waitForTimeout(300);
  const chargesLeft = await page.evaluate(() => window.rumble.simulation().snapshot().charges.length);
  check('holding G detonates without throwing another', detonated && chargesLeft === 0, `${chargesLeft} charges left`);

  // Tap G also throws.
  await page.keyboard.press('KeyG', { delay: 90 });
  check('tapping G throws a charge', await reached(page, () => window.rumble.simulation().snapshot().charges.length === 1, 3000));

  // R restores the city exactly.
  await page.waitForTimeout(600);
  await page.keyboard.press('KeyR');
  await page.waitForTimeout(1500);
  const reset = await state(page);
  check(
    '[R] restores the city exactly',
    reset.voxelsRemoved === 0 && reset.craters === 0 && reset.solidVoxels === pristine.solidVoxels,
    `${reset.solidVoxels} solid voxels, ${reset.voxelsRemoved} removed, ${reset.craters} craters`
  );
  await capture(page, '11_city_reset', '[R]: the city is whole again');

  // The six sandbox weapons hot-swap and fire on 1 to 6; the old toy keys 7, 8, 9, 0 and minus do nothing.
  const weapons = [
    ['Digit1', 'rocket_launcher'],
    ['Digit2', 'kinetic_carbine'],
    ['Digit3', 'thermal_cutter'],
    ['Digit4', 'frag_mortar'],
    ['Digit5', 'gravity_sling'],
    ['Digit6', 'portal_projector'],
  ];
  const wrong = [];
  for (const [index, [key, id]] of weapons.entries()) {
    await page.keyboard.press(key);
    await page.waitForTimeout(500);
    const active = (await hudState(page)).activeWeapon;
    if (active !== id) wrong.push(`${key} gave ${active}, wanted ${id}`);
    await aim(page, -0.9 + index * 0.3, 0.08);
    await page.waitForTimeout(120);
    await click(page, 'left', 350);
    await page.waitForTimeout(350);
  }
  for (const key of ['Digit7', 'Digit8', 'Digit9', 'Digit0', 'Minus']) {
    await page.keyboard.press(key);
    await page.waitForTimeout(200);
    const active = (await hudState(page)).activeWeapon;
    if (active !== 'portal_projector') wrong.push(`${key} changed the weapon to ${active}`);
  }
  const hotbar = await page.evaluate(() => [...document.querySelectorAll('.slots .slot')].map((slot) => slot.textContent.trim()));
  if (hotbar.join('|') !== '1|2|3|4|5|6|RMB') wrong.push(`hotbar shows ${hotbar.join(' ')}`);
  check('the 6 weapons equip on 1-6 and the hotbar holds only 1-6, RMB and G', wrong.length === 0, wrong.join('; '));
  await capture(page, '12_sandbox_hotbar', 'Sandbox hotbar: six weapons on 1-6, RMB grapple, G charges');
  await page.waitForTimeout(2500);
  await capture(page, '13_sandbox_destruction', 'Sandbox after firing all six weapons');

  // ESC opens the drawer; leave from there.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  check('ESC opens the settings drawer', (await state(page)).drawerOpen);
  await capture(page, '14_settings_drawer', 'ESC: volume, field of view, sensitivity, weather, graphics');
  const asked = (await state(page)).captureRequests;
  await page.locator('.rumble-drawer button.leave').click();
  check('LEAVE TO LOBBY returns to the menu', await reached(page, () => window.rumble.state().stage === 'menu', 15000));
  await page.waitForTimeout(1500);
  check('leaving to the lobby does not ask for the mouse', (await state(page)).captureRequests === asked);
}

// ------------------------------------------------------------------ 1V1 against the bot
async function installAutopilot(page) {
  await page.evaluate(() => {
    let lastHealth = null;
    let stalledSince = performance.now();
    let side = 0;
    window.autopilot = {
      enabled: true,
      stage(reach = 1) {
        const simulation = window.rumble.simulation();
        const bot = simulation.players[1].mover.position;
        const offsets = [
          [0, 8],
          [0, -8],
          [3, 6],
          [-3, 6],
          [3, -6],
          [-3, -6],
        ];
        const [dx, dz] = offsets[side++ % offsets.length];
        const x = Math.max(-93, Math.min(93, bot[0] + dx * reach));
        const z = bot[2] + dz * reach;
        simulation.placePlayer(0, [x, simulation.groundHeightAt(x, z) + 0.05, z], Math.atan2(-(bot[0] - x), -(bot[2] - z)));
      },
      face() {
        const simulation = window.rumble.simulation();
        const eye = simulation.snapshot().players[0].eye;
        const target = simulation.players[1].mover.position;
        const [dx, dy, dz] = [target[0] - eye[0], target[1] + 1.05 - eye[1], target[2] - eye[2]];
        window.rumble.controls.look(Math.atan2(-dx, -dz), Math.atan2(dy, Math.hypot(dx, dz)));
      },
    };
    setInterval(() => {
      const simulation = window.rumble.simulation();
      const [me, bot] = simulation?.players ?? [];
      if (!window.autopilot.enabled || !me?.alive || !bot?.alive || simulation.hud(0).phase !== 'live') {
        stalledSince = performance.now();
        return;
      }
      window.autopilot.face();
      const health = bot.hp + bot.shield;
      if (health !== lastHealth) {
        lastHealth = health;
        stalledSince = performance.now();
      } else if (performance.now() - stalledSince > 1100) {
        window.autopilot.stage();
        window.autopilot.face();
        stalledSince = performance.now();
      }
    }, 16);
  });
}

const autopilot = (page, enabled) => page.evaluate((value) => (window.autopilot.enabled = value), enabled);
const botAlive = () => {
  const [me, bot] = window.rumble.simulation().players;
  return me.alive && bot.alive && window.rumble.simulation().hud(0).phase === 'live';
};

async function verifyDuel(page) {
  // 2V2 queues in place and offers the 1v1 fallback.
  await play(page, '2V2');
  const fallback = page.locator('button.fallback');
  await fallback.waitFor({ state: 'visible', timeout: 8000 });
  check('2V2 queue offers TRY 1V1', (await fallback.textContent())?.includes('TRY 1V1'));
  await page.locator('.matching button[aria-label="Cancel"]').click();

  await play(page, '1V1');
  await page.waitForTimeout(900);
  await capture(page, '15_queue_shudder', '1V1 queue in place, the dummy shudders awake');
  await fallback.waitFor({ state: 'visible', timeout: 8000 });
  check('1V1 queue offers PLAY 1V BOT', (await fallback.textContent())?.includes('PLAY 1V BOT'));
  await capture(page, '16_play_bot_offer', 'No matchmaker: PLAY 1V BOT');
  await fallback.click();
  check('match pop opens the Pick-2 picker', await reached(page, () => window.rumble.state().stage === 'picking', 15000));
  await page.waitForTimeout(600);
  checkCut(await state(page), 'duel');
  const pickerText = await page.evaluate(() => document.body.innerText);
  check('picker footer names the RMB grapple', /RMB\s+GRAPPLE/.test(pickerText) && !/LEFT-ARM/i.test(pickerText));
  // The death camera has tiles of its own; only the picker's carry a pressed state.
  await page.locator('button.tile[aria-pressed][data-id="rocket_launcher"]').click();
  await page.locator('button.tile[aria-pressed][data-id="kinetic_carbine"]').click();
  await capture(page, '17_picker', 'Frozen spawn: pick 2 of 6');
  await page.locator('button.lock').click();
  check('locking in starts a live round', await reached(page, () => window.rumble.state().stage === 'play' && window.rumble.state().phase === 'live', 20000));

  await installAutopilot(page);
  await autopilot(page, false);
  await page.waitForFunction(botAlive, null, { timeout: 10000 });
  await page.evaluate(() => (window.autopilot.stage(0.6), window.autopilot.face()));
  await page.waitForTimeout(180);
  await capture(page, '18_bot_in_world', 'Red-orange Hybrid III bot in the city');

  await page.keyboard.press('Digit2');
  await page.waitForTimeout(500);
  await autopilot(page, true);
  await page.mouse.move(viewport.width / 2, viewport.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(260);
  await capture(page, '19_carbine_exchange', '1v1 combat: tracers, damage numbers, HUD');
  await page.mouse.up();

  // A rocket into the street at the bot's feet.
  await autopilot(page, false);
  await page.keyboard.press('Digit1');
  await waitFor(page, () => window.rumble.simulation().hud(0).activeWeapon === 'rocket_launcher', 10000);
  await page.waitForFunction(botAlive, null, { timeout: 10000 });
  await page.evaluate(() => {
    window.autopilot.stage();
    window.autopilot.face();
  });
  await page.evaluate(() => window.rumble.controls.look(window.rumble.controls.yaw, window.rumble.controls.pitch - 0.1));
  await page.waitForTimeout(250);
  const calm = await state(page);
  const armed = await hudState(page);
  await click(page, 'left', 120);
  const exploded = await reached(page, `window.rumble.state().explosions > ${calm.explosions}`, 5000);
  await page.waitForTimeout(120);
  await capture(page, '20_duel_destruction', '1v1 combat: rocket destruction');
  check('rockets explode during the match', exploded, exploded ? '' : JSON.stringify({ phase: armed.phase, ammo: armed.slotAmmo, state: await state(page) }));

  // Death camera: drop the player into the bay beyond the seawall, then look at the loadout swap.
  await page.waitForFunction(botAlive, null, { timeout: 10000 });
  await page.evaluate(() => window.rumble.simulation().placePlayer(0, [84, -3, 32], 0));
  const died = await reached(page, () => window.rumble.state().death, 8000);
  await page.waitForTimeout(500);
  if (died) {
    await page.keyboard.press('KeyM');
    await page.waitForTimeout(350);
    await capture(page, '21_death_cam_swap', 'Death camera with the [M] loadout swap');
    await page.keyboard.press('KeyM');
  }
  check('a bay-dunk KO opens the death camera', died);
  check('respawn follows the death camera', await reached(page, () => window.rumble.simulation().players[0].alive && !window.rumble.state().death, 10000));

  // Play it out: first to 5.
  await autopilot(page, true);
  await page.keyboard.press('Digit2');
  const started = Date.now();
  let ended = false;
  while (!ended && Date.now() - started < 240000) {
    await page.mouse.move(viewport.width / 2, viewport.height / 2);
    await page.mouse.down();
    ended = await reached(page, () => window.rumble.state().endShown, 2400);
    await page.mouse.up();
    if (!ended) await page.waitForTimeout(100);
  }
  await autopilot(page, false);
  const summary = await hudState(page);
  check(
    'the match ends at 5 KOs',
    ended && Math.max(summary.scoreSelf, summary.scoreEnemy) >= 5,
    `${summary.scoreSelf} - ${summary.scoreEnemy}, ${summary.winnerLabel}`
  );
  await page.waitForTimeout(900);
  await capture(page, '22_match_end', `${summary.winnerLabel ?? 'Match end'} and one-click REMATCH`);
  await page.locator('button.rematch').click();
  const rematched = await reached(page, () => !window.rumble.state().endShown && ['countdown', 'live'].includes(window.rumble.state().phase), 10000);
  await page.waitForTimeout(600);
  const fresh = await hudState(page);
  check('REMATCH restarts at 0 - 0', rematched && fresh.scoreSelf === 0 && fresh.scoreEnemy === 0, `${fresh.scoreSelf} - ${fresh.scoreEnemy}`);
  await capture(page, '23_rematch', 'Rematch: fresh round, restored city');
}

// ------------------------------------------------------------------ smoke boots
const checkMouseUntouched = async (page, label) =>
  check(`${label}: automation never reaches the native pointer lock`, (await page.evaluate(() => window.blockedPointerLockRequests)) === 0);

async function verifyDirectBot(page) {
  await boot(page, '&bot=1');
  await play(page, '1V1');
  check('?bot=1 goes straight to the bot match', await reached(page, () => window.rumble.state().stage === 'picking', 12000));
}

async function verifyWebGl2(page) {
  await boot(page, '&backend=webgl2');
  const lobby = await state(page);
  check('WebGL2 backend boots into the lobby', lobby.backend === 'webgl2' && lobby.stage === 'menu', `${lobby.backend}, ${lobby.stage}`);
  await capture(page, '24_webgl2_lobby', 'WebGL2 fallback: lobby');
  await play(page, 'SOLO');
  check('WebGL2 drop-in lands', await reached(page, () => window.rumble.state().stage === 'play', 20000));
  await page.waitForTimeout(1200);
  const before = await state(page);
  await aim(page, -1.25, 0.04);
  await page.waitForTimeout(300);
  await click(page, 'left', 120);
  check('WebGL2 rocket carves voxels', await reached(page, `window.rumble.state().voxelsRemoved > ${before.voxelsRemoved}`, 10000));
  await page.waitForTimeout(1500);
  await capture(page, '25_webgl2_crater', 'WebGL2 fallback: rocket crater');
}

async function verifyDistricts(page) {
  await boot(page, '');
  await play(page, 'SOLO');
  await waitFor(page, () => window.rumble.state().stage === 'play');
  await page.addStyleTag({ content: 'body *:not(canvas):not(:has(canvas)){visibility:hidden!important}' });
  const sight = await page.evaluate(() => {
    const { openingPads, simulation } = window.rumble;
    const sim = simulation();
    let rays = 0,
      visible = 0,
      blockedPads = 0;
    const spans = [];
    for (let index = 0; index < 4; index++) {
      const [west, east] = openingPads(index);
      const [x, y, z] = west[0].position;
      spans.push(Math.hypot(east[0].position[0] - x, east[0].position[2] - z));
      for (const {
        position: [a, b, c],
      } of [...west, ...east]) {
        if (!sim.match.encounters.hasClearance([a, b, c])) blockedPads++;
      }
      const samples = [-0.3, 0, 0.3];
      for (const first of west)
        for (const second of east)
          for (const height of [1.05, 1.62])
            for (const dx of samples)
              for (const dz of samples)
                for (const ex of samples)
                  for (const ez of samples) {
                    const eye = ({ position: [a, b, c] }, u, v) => [a + u, b + height + 0.02, c + v];
                    if (!sim.match.encounters.blocked(eye(first, dx, dz), eye(second, ex, ez))) visible++;
                    rays++;
                  }
    }
    return { rays, visible, blockedPads, spans };
  });
  check(
    'Four screened openings at both eye heights, all 16 pads clear',
    sight.rays === 2592 && !sight.visible && !sight.blockedPads && sight.spans.every((distance) => distance >= 60 && distance <= 64),
    JSON.stringify(sight)
  );
  const poses = [
    ['aerial', 'Bell Exchange • 192 × 179.2 m', [164, 179, 248], [94, 5, 87], 39],
    ['painted_ladies', 'Nob Hill • stepped Painted Ladies', [39, 12.2, 44.8], [28, 16, 39], 69],
    ['victorian', 'Victorian parlor • bay, hearth and joists', [9.1, 15.5, 39.7], [14, 15.1, 38.5], 75],
    ['victorian_dining', 'Victorian dining room and stair', [9.2, 15.7, 29.2], [14.4, 15.1, 30.4], 72],
    ['water_tank', 'Bakery • timber roof tank and service truss', [44, 23, 64], [32, 18, 51], 56],
    ['lantern_gate', 'Chinatown • Lantern Gate', [111, 18, 59], [96, 10, 35], 61],
    ['lantern_court', 'Jade eaves and tea gallery', [88.5, 7, 36], [96, 9, 43], 72],
    ['lantern_alley', 'Lantern alley • galvanized fire escapes', [164.3, 7.1, 30], [164, 9, 43], 70],
    ['studio', 'SoMa • glass shingles and reading walk', [70, 12, 166], [96, 10, 138], 65],
    ['light_court', 'Light court • plaster stair and live trees', [87, 7, 146], [96, 10, 139], 76],
    ['conference', 'Conference pod • glass and whiteboard', [83.6, 7, 129.8], [80, 6.5, 126.3], 70],
    ['garden_bridge', 'Planted walk • Bell Hall to the lab', [100, 21, 105], [96, 13, 129], 63],
    ['library', 'Research library • vaulted gallery', [49, 9, 152], [49, 10.5, 133], 68],
    ['server_hall', 'B1 • server aisles and amber indicators', [96, 2.7, 130], [96, 2.4, 142], 65],
    ['tunnel', 'B1 • service tunnel under the tram', [96, 2.9, 129], [96, 2.8, 100], 65],
    ['cannery', 'Cannery • trusses and working galleries', [137, 11, 78], [126, 8.5, 95], 70],
    ['pier', 'Pier 8 • orange gantry and tidal slip', [197, 16, 138], [163, 4, 99], 61],
    ['quay', 'Embarcadero • sawtooth sheds and stone quay', [176, 30, 63], [143, 7, 91], 63],
    ['bell', 'Bell Hall • four dials and a copper crown', [125, 12, 120], [96, 19, 88], 58],
  ];
  const stats = await page.evaluate(() => window.rumble.stats());
  console.log('Renderer', JSON.stringify(stats));
  check('Pristine chunk and world mesh budgets', stats.allocatedChunks <= 15000 && stats.quads <= 1200000 && stats.entitiesOverBudget === 0);
  async function view(from, to, fov) {
    await page.evaluate((args) => window.rumble.surveyView(...args), [from, to, fov]);
    await page.evaluate(async () => {
      for (let i = 0; i < 24; i++) await new Promise(requestAnimationFrame);
    });
  }
  for (const [name, caption, from, to, fov] of poses) {
    if (name === 'aerial') await page.setViewportSize({ width: 1920, height: 1440 });
    await view(from, to, fov);
    const timings = await page.evaluate(async () => {
      const readings = [];
      for (let i = 0; i < 20; i++) {
        await new Promise(requestAnimationFrame);
        const stats = window.rumble.stats();
        readings.push([stats.gpuFrameMs, stats.resolutionScale, stats.entitiesOverBudget]);
      }
      return readings;
    });
    console.log('GPU', name, JSON.stringify(timings));
    await capture(page, name, caption);
    if (name === 'aerial') await page.setViewportSize(viewport);
  }
  async function sever(points) {
    return page.evaluate((points) => {
      const sim = window.rumble.simulation();
      for (const [x, y, z] of points)
        sim.fracture.carveSphere({ kind: 'sphere', center: [x - 96, y, z - 105.6], radiusM: 1.35, strength: 12, seed: 24 }, 'rocket', 0);
      return { tick: sim.tick, warnings: sim.fracture.collapseWarnings(), islands: sim.fracture.islandsDetached };
    }, points);
  }
  const clock = await sever([
    [101, 7, 83],
    [101, 7, 93],
  ]);
  check(
    'Six clock tiers give 36 ticks of warning',
    clock.warnings.length === 6 && clock.warnings.every((w) => w.dropTick - clock.tick === 36),
    JSON.stringify(clock)
  );
  await capture(page, 'clock_warning', 'Bearing failure • 0.6 s crack and dust warning');
  await page.waitForFunction((count) => window.rumble.simulation().fracture.islandsDetached >= count + 6, clock.islands, { timeout: 7000 });
  await page.waitForTimeout(950);
  await capture(page, 'clock_fall', 'Clock collapse • six separate falling tiers');
  await page.waitForTimeout(1050);
  await capture(page, 'clock_ruin', 'Bell Hall • after the fall');
  await view([170, 6, 76], [170, 1.8, 88], 61);
  const pile = await sever([
    [170, 0, 82],
    [170, 0, 88],
  ]);
  // Check after the pile fragments settle as well as at the hinge stop.
  for (const elapsed of [65, 185]) {
    await page.waitForFunction((tick) => window.rumble.simulation().tick >= tick, pile.tick + elapsed);
    const heights = await page.evaluate(() =>
      Array.from({ length: 17 }, (_, i) => window.rumble.simulation().field.raycast([70 + i * 0.5, 4, -19.6], [0, -1, 0], 5)?.point[1])
    );
    check(
      'Two lost piles leave a continuous 1.6 m dip at tick +' + elapsed,
      heights.every((y, i) => Math.abs(y - (1.2 + 0.2 * Math.abs(i - 8))) < 0.01),
      JSON.stringify(heights)
    );
  }
  await page.evaluate(() => window.rumble.renderer.finishMeshing());
  await capture(page, 'pier_dip', 'Pier 8 • lowered crossing after two pile losses');
  await view([46, 13, 48], [52, 13, 60], 72);
  await sever([[52, 7.6, 60]]);
  await page.waitForTimeout(650);
  check(
    'A damaged hydrant opens the launch valve',
    await page.evaluate(() => {
      const sim = window.rumble.simulation(),
        jet = sim.match.encounters.jets[0];
      return jet.start >= 0 && sim.tick - jet.start < 144;
    })
  );
  await capture(page, 'geyser', 'Hydrant • 15 m launch column');
  const rise = await page.evaluate(() => {
    const sim = window.rumble.simulation();
    const [x, y, z] = sim.match.encounters.jets[0].position;
    sim.placePlayer(0, [x, y + 0.4, z + 0.8], 0);
    let peak = y + 0.4;
    for (let i = 0; i < 100; i++) {
      sim.step();
      peak = Math.max(peak, sim.players[0].mover.position[1]);
    }
    return peak - y - 0.4;
  });
  check('The live hydrant launches a passing player 15 m', Math.abs(rise - 15) < 0.2, rise.toFixed(4) + ' m');
}

async function composeProofBoard() {
  const selection = [
    'aerial',
    'bell',
    'garden_bridge',
    'painted_ladies',
    'victorian',
    'victorian_dining',
    'water_tank',
    'lantern_gate',
    'lantern_court',
    'studio',
    'light_court',
    'conference',
    'library',
    'server_hall',
    'tunnel',
    'quay',
    'cannery',
    'pier',
    'pier_dip',
    'clock_fall',
    'geyser',
    '02_lobby',
    '03_drop_in',
    '17_picker',
    '19_carbine_exchange',
    '05_rocket_fireball',
    '25_webgl2_crater',
  ];
  const panels = selection
    .filter((name) => frames.has(name))
    .map((name) => {
      const { path, caption } = frames.get(name);
      return `<figure><img src="data:image/png;base64,${readFileSync(path).toString('base64')}"><figcaption>${caption}</figcaption></figure>`;
    });
  const page = await browser.newPage({ viewport: { width: 2440, height: 1400 } });
  await page.setContent(`<style>
    body{margin:0;padding:12px;background:#141210;color:#f4efe2;font:600 22px system-ui;display:grid;grid-template-columns:repeat(3,800px);gap:8px}
    figure{margin:0}img{display:block;width:800px;height:450px;object-fit:contain}figcaption{padding:8px 4px 12px}
  </style>${panels.join('')}`);
  await page.screenshot({ path: proofPath, fullPage: true });
  await page.close();
}

try {
  const main = await openPage('webgpu');
  await verifySolo(main);
  await verifyDuel(main);
  await checkMouseUntouched(main, 'solo and duel');
  await main.context().close();
  const direct = await openPage('webgpu ?bot=1');
  await verifyDirectBot(direct);
  await checkMouseUntouched(direct, '?bot=1');
  await direct.context().close();
  const fallback = await openPage('webgl2');
  await verifyWebGl2(fallback);
  await checkMouseUntouched(fallback, 'WebGL2');
  await fallback.context().close();
  const survey = await openPage('Bell Exchange');
  await verifyDistricts(survey);
  await checkMouseUntouched(survey, 'Bell Exchange');
  await survey.context().close();
  await composeProofBoard();
} catch (error) {
  check('run completes', false, error.stack ?? error.message);
} finally {
  check('no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 5).join(' | '));
  check('no uncaught page errors', pageErrors.length === 0, pageErrors.slice(0, 5).join(' | '));
  await browser.close();
  await server.close();
}

const failed = results.filter((result) => !result.passed).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
console.log(`frames: ${framesDirectory}\nproof board: ${proofPath}`);
process.exit(failed ? 1 : 0);
