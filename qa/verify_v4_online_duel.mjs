// Two real browser tabs play an online 1v1 through a private `?duel=XXXX` link.
//
//   npm run build && node qa/verify_v4_online_duel.mjs
//
// The match server is the real worker (MatchmakerDO + RumbleRoomDO from worker/src/index.ts)
// behind worker/local_server.mjs; the game is `vite preview` of the production bundle. Both tabs
// run in headless, muted Chromium with the native pointer lock stubbed out, and each joins with
// `?server=ws://...&duel=CODE`. The test drives each tab through its own keys, mouse and buttons;
// `?inspect` exposes `window.rumble` for aiming and for reading state, and the KO run-up teleports
// the victim the way the integrated MVP test does.
//
// Checked: both tabs seat into the same invite room; pick-2 lock-in snaps the 30 s window to 5 s;
// each tab sees the other's Hybrid III dummy move smoothly; a rocket carves the same voxels in both
// cities; a rocket KO scores on both scoreboards; the death cam's [M] swap reaches the other tab;
// first to 5 shows VICTORY and DEFEAT; a rematch both players vote for resets the city in both;
// closing a tab frees its seat; zero console errors and zero pointer-lock requests.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { startLocalMatchServer } from '../worker/local_server.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const artifacts = join(root, 'artifacts/v4_online_duel');
const viewport = { width: 1280, height: 720 };

if (!existsSync(join(root, 'dist/index.html'))) {
  console.error('dist/index.html is missing. Run `npm run build` first.');
  process.exit(1);
}
rmSync(artifacts, { recursive: true, force: true });
mkdirSync(artifacts, { recursive: true });

const results = [];
function check(name, passed, detail = '') {
  results.push({ name, passed: Boolean(passed), detail });
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

const matchServer = await startLocalMatchServer({ port: 0 });
const vite = await preview({ root, logLevel: 'error', preview: { host: '127.0.0.1', port: 0, strictPort: false } });
const origin = vite.resolvedUrls.local[0];
const code = Array.from({ length: 4 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.floor(Math.random() * 32)]).join('');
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

const shots = [];
async function capture(page, name, caption) {
  const path = join(artifacts, `${name}.png`);
  await page.screenshot({ path });
  shots.push({ path, caption });
}

const state = (page) => page.evaluate(() => window.rumble.state());
const reached = (page, expression, timeout = 15000, argument = null) =>
  page.waitForFunction(expression, argument, { timeout, polling: 50 }).then(
    () => true,
    () => false
  );
const aim = (page, yaw, pitch) => page.evaluate(([y, p]) => window.rumble.controls.look(y, p), [yaw, pitch]);
async function fire(page) {
  await page.mouse.move(viewport.width / 2, viewport.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(60);
  await page.mouse.up();
}
/** Yaw and pitch from one seat's eye to a world point, in that tab's simulation. */
const aimAt = (page, target) =>
  page.evaluate((point) => {
    const rumble = window.rumble;
    const seat = rumble.state().seat;
    const eye = rumble.simulation().snapshot().players[seat].eye;
    const dx = point[0] - eye[0],
      dy = point[1] - eye[1],
      dz = point[2] - eye[2];
    rumble.controls.look(Math.atan2(-dx, -dz), Math.atan2(dy, Math.hypot(dx, dz)));
  }, target);
/** A stable fingerprint of the voxels around a point: which 20 cm cells are solid. */
const voxelPrint = (page, center) =>
  page.evaluate((c) => {
    const field = window.rumble.simulation().field;
    let solid = 0;
    let hash = 2166136261;
    for (let x = -2.5; x <= 2.5; x += 0.2)
      for (let y = -2.5; y <= 2.5; y += 0.2)
        for (let z = -2.5; z <= 2.5; z += 0.2) {
          const bit = field.isSolidAt(c[0] + x, c[1] + y, c[2] + z) ? 1 : 0;
          solid += bit;
          hash = Math.imul(hash ^ bit, 16777619) >>> 0;
        }
    return { solid, hash };
  }, center);

const tabA = await openPage('A');
const tabB = await openPage('B');
const url = (name) => `${origin}?inspect&nolock=1&server=${encodeURIComponent(matchServer.url.replace('http', 'ws'))}&duel=${code}&name=${name}`;

try {
  // ------------------------------------------------------------------ boot and invite
  await Promise.all([tabA.goto(url('ALPHA')), tabB.goto(url('BRAVO'))]);
  await Promise.all([tabA, tabB].map((page) => page.waitForFunction(() => window.rumble && window.rumble.state().matchServer, null, { timeout: 120000 })));
  check('both tabs find the local match server', true, (await state(tabA)).matchServer);
  await capture(tabA, '01_lobby_A', 'Tab A in the street lobby with ?duel invite link');

  await tabA.locator('button.play').click();
  await tabA.waitForTimeout(400);
  await tabB.locator('button.play').click();
  const bothPicking = (await reached(tabA, () => window.rumble.state().stage === 'picking', 30000)) && (await reached(tabB, () => window.rumble.state().stage === 'picking', 30000));
  check('PLAY 1V1 on both tabs drops both into the frozen-spawn picker', bothPicking);
  const [onlineA, onlineB] = [(await state(tabA)).online, (await state(tabB)).online];
  check(
    `both tabs sit in the private room duel-${code}`,
    onlineA?.room === `duel-${code}` && onlineB?.room === `duel-${code}` && onlineA.code === code,
    `${onlineA?.room} / ${onlineB?.room}`
  );
  check('seats 0 and 1 on opposite teams', onlineA?.seat === 0 && onlineB?.seat === 1);
  await capture(tabA, '02_picker_A', 'Tab A: pick any 2 of 6, rival BRAVO');

  // ------------------------------------------------------------------ pick 2 and lock in
  const pick = async (page, first, second) => {
    await page.locator(`.rumble-picker .tile[data-id="${first}"]`).click();
    await page.locator(`.rumble-picker .tile[data-id="${second}"]`).click();
    await page.locator('.rumble-picker .lock').click();
  };
  await pick(tabA, 'rocket_launcher', 'kinetic_carbine');
  await tabA.waitForTimeout(300);
  const oneLocked = await tabA.evaluate(() => window.rumble.simulation().hud(window.rumble.state().seat).phaseTimeLeftSec);
  await pick(tabB, 'rocket_launcher', 'frag_mortar');
  const snapped = await reached(tabA, () => window.rumble.simulation().hud(window.rumble.state().seat).phaseTimeLeftSec <= 5.05, 3000);
  const snappedLeft = await tabA.evaluate(() => window.rumble.simulation().hud(window.rumble.state().seat).phaseTimeLeftSec);
  check('one lock keeps the 30 s window; both locks snap it to 5 s', oneLocked > 20 && snapped, `${oneLocked.toFixed(1)} s -> ${snappedLeft.toFixed(1)} s`);
  await capture(tabB, '03_both_locked_B', 'Tab B: both locked in, 5 s drop-in');
  const live = (await reached(tabA, () => window.rumble.state().stage === 'play' && window.rumble.state().phase === 'live', 12000)) && (await reached(tabB, () => window.rumble.state().stage === 'play' && window.rumble.state().phase === 'live', 12000));
  check('the room starts the match on both tabs', live);
  const kits = await Promise.all([tabA, tabB].map((page) => page.evaluate(() => window.rumble.simulation().players.map((player) => `${player.loadout.primary}+${player.loadout.secondary}`))));
  check(
    'each tab sees both locked loadouts',
    kits.every((list) => list[0] === 'rocket_launcher+kinetic_carbine' && list[1] === 'rocket_launcher+frag_mortar'),
    kits.map((list) => list.join(' | ')).join(' ; ')
  );

  // ------------------------------------------------------------------ movement and interpolation
  await tabA.waitForTimeout(1600); // spawn protection
  const track = tabA.evaluate(
    () =>
      new Promise((resolve) => {
        const positions = [];
        const start = performance.now();
        const sample = () => {
          positions.push([...window.rumble.simulation().snapshot().players[1].position, performance.now()]);
          if (performance.now() - start < 2200) requestAnimationFrame(sample);
          else resolve(positions);
        };
        requestAnimationFrame(sample);
      })
  );
  await tabB.waitForTimeout(150);
  await tabB.keyboard.down('KeyW');
  await tabB.waitForTimeout(1500);
  await tabB.keyboard.up('KeyW');
  const positions = await track;
  // Headless frames are uneven (two tabs share one GPU), so a jump is judged per second of
  // elapsed time, not per frame: a long frame moves the dummy further without a jump in speed.
  const steps = positions.slice(1).map((position, index) => ({
    distance: Math.hypot(position[0] - positions[index][0], position[2] - positions[index][2]),
    seconds: (position[3] - positions[index][3]) / 1000,
  }));
  const moved = Math.hypot(positions.at(-1)[0] - positions[0][0], positions.at(-1)[2] - positions[0][2]);
  const moving = steps.filter((step) => step.distance > 0.005 && step.seconds > 0);
  const speeds = moving.map((step) => step.distance / step.seconds).sort((a, b) => a - b);
  const median = speeds[Math.floor(speeds.length / 2)] ?? 0;
  const largest = speeds.at(-1) ?? 0;
  const longestFrameMs = Math.max(...steps.map((step) => step.seconds * 1000));
  check('tab A sees tab B walk (Hybrid III dummy driven by snapshots)', moved > 2, `${moved.toFixed(2)} m over ${positions.length} frames`);
  check(
    'the remote walk is smooth: no frame jumps beyond 3x the median speed',
    moving.length > 10 && largest <= Math.max(3 * median, 7.2),
    `median ${median.toFixed(2)} m/s, largest ${largest.toFixed(2)} m/s, longest frame ${longestFrameMs.toFixed(1)} ms`
  );

  // Face each other for the proof frames.
  const posA = await tabA.evaluate(() => [...window.rumble.simulation().players[0].mover.position]);
  const posB = await tabB.evaluate(() => [...window.rumble.simulation().players[1].mover.position]);
  await aimAt(tabA, [posB[0], posB[1] + 1.2, posB[2]]);
  await aimAt(tabB, [posA[0], posA[1] + 1.2, posA[2]]);
  await tabA.waitForTimeout(500);
  await capture(tabA, '04_A_sees_B', 'Tab A: BRAVO as a Hybrid III dummy across the street');
  await capture(tabB, '05_B_sees_A', 'Tab B: ALPHA as a Hybrid III dummy up the hill');

  // ------------------------------------------------------------------ rocket crater on both tabs
  const target = await tabA.evaluate(([bx, , bz]) => {
    const sim = window.rumble.simulation();
    const eye = sim.snapshot().players[0].eye;
    for (let step = 0; step < 48; step++) {
      const yaw = (step / 48) * Math.PI * 2;
      for (const pitch of [0.05, 0.2, -0.05]) {
        const direction = [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
        const hit = sim.combat.raycastWorld(eye, direction, 45, { players: false, bodies: false, water: false });
        if (hit && hit.type === 'voxel' && hit.distance > 7 && Math.hypot(hit.point[0] - bx, hit.point[2] - bz) > 8) return { yaw, pitch, point: hit.point };
      }
    }
    return null;
  }, posB);
  check('tab A finds a facade to shoot', target !== null, target ? target.point.map((value) => value.toFixed(1)).join(', ') : 'none');
  const removedBefore = await Promise.all([tabA, tabB].map((page) => page.evaluate(() => window.rumble.simulation().field.voxelsRemoved)));
  await aim(tabA, target.yaw, target.pitch);
  await tabA.waitForTimeout(200);
  await fire(tabA);
  const blastArrived = await reached(tabB, () => (window.rumble.state().online?.blastsApplied ?? 0) >= 1, 8000);
  await tabB.waitForTimeout(400);
  const blast = (await state(tabB)).online.lastBlast;
  check('the rocket carve reaches tab B through the blast log', blastArrived && blast?.cause === 'rocket' && blast.seat === 0, blast ? `seq ${blast.seq}, radius ${blast.op.radiusM} m` : 'none');
  const removedAfter = await Promise.all([tabA, tabB].map((page) => page.evaluate(() => window.rumble.simulation().field.voxelsRemoved)));
  const printA = await voxelPrint(tabA, blast.op.center);
  const printB = await voxelPrint(tabB, blast.op.center);
  check(
    'both tabs carved the identical crater',
    removedAfter[0] > removedBefore[0] && removedAfter[1] > removedBefore[1] && printA.hash === printB.hash && printA.solid === printB.solid,
    `removed A ${removedAfter[0] - removedBefore[0]}, B ${removedAfter[1] - removedBefore[1]}; 5 m box solid ${printA.solid} / ${printB.solid}, hash ${printA.hash} / ${printB.hash}`
  );
  await aimAt(tabB, blast.op.center);
  await tabB.waitForTimeout(500);
  await capture(tabA, '06_crater_A', 'Tab A: the crater it fired');
  await capture(tabB, '07_crater_B', 'Tab B: the same crater from the blast log');

  // ------------------------------------------------------------------ rocket KO, scores, death cam swap
  const eyeA = await tabA.evaluate(() => window.rumble.simulation().snapshot().players[0].eye);
  const yawA = await tabA.evaluate(() => window.rumble.controls.yaw);
  const runUp = await tabB.evaluate(
    ([eye, yaw]) => {
      const sim = window.rumble.simulation();
      const feetA = sim.groundHeightAt(eye[0], eye[2]);
      // Bell Exchange blocks are close-set: turn from A's aim until 9 m of street is in clear view.
      for (let turn = 0; turn < 24; turn++) {
        const heading = yaw + (turn % 2 ? 1 : -1) * Math.ceil(turn / 2) * (Math.PI / 12);
        const x = eye[0] - Math.sin(heading) * 9,
          z = eye[2] - Math.cos(heading) * 9;
        const ground = sim.groundHeightAt(x, z);
        if (Math.abs(ground - feetA) > 1.2) continue;
        const chest = [x, ground + 1.1, z];
        const span = [chest[0] - eye[0], chest[1] - eye[1], chest[2] - eye[2]];
        const length = Math.hypot(...span);
        const direction = span.map((v) => v / length);
        if (sim.field.raycast(eye, direction, length)) continue;
        let aboveStreet = true;
        for (let t = 0.1; t < 1; t += 0.1) {
          const px = eye[0] + span[0] * t,
            pz = eye[2] + span[2] * t;
          if (eye[1] + span[1] * t < sim.groundHeightAt(px, pz) + 0.3) aboveStreet = false;
        }
        if (!aboveStreet) continue;
        return { turn, position: [x, ground, z], yaw: heading + Math.PI, from: [...sim.players[1].mover.position] };
      }
      return null;
    },
    [eyeA, yawA]
  );
  if (!runUp) throw new Error('no clear 9 m line of fire from tab A');
  // The room snaps back any move faster than 90 m/s (plus 4 m), and Bell Exchange's opening pads sit
  // about 50 m apart, so tab B glides to the run-up in 3 m steps every 100 ms instead of one jump.
  const glide = Math.max(1, Math.ceil(Math.hypot(runUp.position[0] - runUp.from[0], runUp.position[2] - runUp.from[2]) / 3));
  for (let step = 1; step <= glide; step++) {
    await tabB.evaluate(
      ([from, to, yaw, t]) => {
        const sim = window.rumble.simulation();
        const x = from[0] + (to[0] - from[0]) * t,
          z = from[2] + (to[2] - from[2]) * t;
        sim.placePlayer(1, [x, (t < 1 ? Math.max(from[1], to[1]) + 0.6 : sim.groundHeightAt(x, z)) + 0.02, z], yaw);
      },
      [runUp.from, runUp.position, runUp.yaw, step / glide]
    );
    await tabB.waitForTimeout(100);
  }
  const settled = await tabB.evaluate(() => window.rumble.simulation().players[1].mover.position);
  const placedOff = Math.hypot(settled[0] - runUp.position[0], settled[2] - runUp.position[2]);
  let rockets = 0;
  for (; rockets < 6; rockets++) {
    if (!(await tabB.evaluate(() => window.rumble.simulation().players[1].alive))) break;
    await tabA.waitForTimeout(450);
    const chest = await tabA.evaluate(() => {
      const position = window.rumble.simulation().players[1].mover.position;
      return [position[0], position[1] + 1.1, position[2]];
    });
    await aimAt(tabA, chest);
    await tabA.waitForTimeout(60);
    await fire(tabA);
    await tabA.waitForTimeout(900);
  }
  const koSeen = await reached(tabB, () => window.rumble.state().death, 4000);
  check('rocket hits validated by the room knock out tab B', koSeen, `${rockets} rockets, run-up turn ${runUp.turn}, ${placedOff.toFixed(2)} m from the run-up spot`);
  const scoresSynced = (await reached(tabA, () => window.rumble.state().online.scores[0] === 1, 4000)) && (await reached(tabB, () => window.rumble.state().online.scores[0] === 1, 4000));
  const hudA = await tabA.evaluate(() => window.rumble.simulation().hud(0));
  const hudB = await tabB.evaluate(() => window.rumble.simulation().hud(1));
  check('both scoreboards read 1-0', scoresSynced && hudA.scoreSelf === 1 && hudA.scoreEnemy === 0 && hudB.scoreSelf === 0 && hudB.scoreEnemy === 1, `A ${hudA.scoreSelf}-${hudA.scoreEnemy}, B ${hudB.scoreSelf}-${hudB.scoreEnemy}`);
  check('the kill feed credits ALPHA on both tabs', hudA.killFeed.at(-1)?.killer === 'ALPHA' && hudB.killFeed.at(-1)?.killer === 'ALPHA', `${hudB.killFeed.at(-1)?.killer} ${hudB.killFeed.at(-1)?.cause}`);
  await tabB.keyboard.press('KeyM');
  await tabB.waitForTimeout(150);
  await tabB.locator('.rumble-death .choices .tile[data-id="thermal_cutter"]').click();
  await capture(tabB, '08_death_cam_swap_B', 'Tab B: 2.5 s death cam, [M] swaps the primary to the Thermal Cutter');
  const respawned = await reached(tabB, () => !window.rumble.state().death && window.rumble.simulation().players[1].alive, 6000);
  const swapSeen = await reached(tabA, () => window.rumble.simulation().players[1].loadout.primary === 'thermal_cutter', 4000);
  check('tab B respawns after 2.5 s and tab A sees its new primary', respawned && swapSeen);
  await capture(tabA, '09_scoreboard_A', 'Tab A after the KO: 1-0');

  // ------------------------------------------------------------------ first to 5, end screens, rematch
  for (let ko = 1; ko < 5; ko++) {
    await tabB.waitForTimeout(1700);
    // Submerge the player between the piers. The north cross street is now fenced dry land.
    await tabB.evaluate(() => window.rumble.simulation().placePlayer(1, [74, -3, 4.4], 0));
    await reached(tabB, () => window.rumble.state().death || window.rumble.state().endShown, 4000);
    if (ko < 4) await reached(tabB, () => !window.rumble.state().death && window.rumble.simulation().players[1].alive, 6000);
  }
  const ended = (await reached(tabA, () => window.rumble.state().endShown, 8000)) && (await reached(tabB, () => window.rumble.state().endShown, 8000));
  const titles = await Promise.all([tabA, tabB].map((page) => page.locator('.rumble-end h2').textContent()));
  check('first to 5 ends the match: VICTORY on A, DEFEAT on B', ended && titles[0] === 'VICTORY' && titles[1] === 'DEFEAT', titles.join(' / '));
  await capture(tabA, '10_victory_A', 'Tab A: VICTORY 5-0');
  await capture(tabB, '11_defeat_B', 'Tab B: DEFEAT');
  await tabA.locator('.rumble-end .rematch').click();
  const otherVoteShown = await reached(tabB, () => document.querySelector('.rumble-end .rematch')?.textContent === 'REMATCH 1/2', 4000);
  check('a rematch vote shows on the other tab', otherVoteShown);
  await capture(tabB, '12_rematch_vote_B', 'Tab B: REMATCH 1/2 after A voted');
  await tabB.locator('.rumble-end .rematch').click();
  const rematched =
    (await reached(tabA, () => !window.rumble.state().endShown && window.rumble.state().phase === 'live', 12000)) &&
    (await reached(tabB, () => !window.rumble.state().endShown && window.rumble.state().phase === 'live', 12000));
  const reset = await Promise.all(
    [tabA, tabB].map((page) =>
      page.evaluate(() => ({ removed: window.rumble.simulation().field.voxelsRemoved, craters: window.rumble.simulation().craters.craterCount, online: window.rumble.state().online }))
    )
  );
  check(
    'both votes start a rematch with a pristine city and 0-0 on both tabs',
    rematched && reset.every((entry) => entry.removed === 0 && entry.craters === 0 && entry.online.blastsInLog === 0 && entry.online.scores[0] === 0 && entry.online.scores[1] === 0),
    reset.map((entry) => `${entry.removed} removed, ${entry.craters} craters, ${entry.online.scores.join('-')}`).join(' / ')
  );
  await capture(tabA, '13_rematch_live_A', 'Tab A: rematch live, city whole again');

  // ------------------------------------------------------------------ hygiene and disconnect
  const locks = await Promise.all([tabA, tabB].map((page) => page.evaluate(() => window.blockedPointerLockRequests)));
  check('automation never reaches the native pointer lock', locks.every((count) => count === 0), locks.join(' / '));
  const traffic = await Promise.all([tabA, tabB].map((page) => page.evaluate(() => window.rumble.state().online.sent)));
  check('both tabs stream state; only the host streams traffic', traffic[0].state > 30 && traffic[1].state > 30 && traffic[0].traffic > 5 && !traffic[1].traffic, JSON.stringify(traffic));

  await tabB.context().close();
  const freed = await (async () => {
    for (let attempt = 0; attempt < 40; attempt++) {
      const room = matchServer.rooms().map((entry) => entry.object.inspect()).find((entry) => entry.meta?.room === `duel-${code}`);
      if (room && room.seats.find((seat) => seat.seat === 1)?.connected === false) return room;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return null;
  })();
  check('closing tab B marks its seat disconnected in the room', freed !== null, freed ? `phase ${freed.phase}` : 'still connected');
} catch (error) {
  check('the run completes', false, error.stack ?? String(error));
} finally {
  check('zero console errors', consoleErrors.length === 0, consoleErrors.slice(0, 5).join(' | '));
  check('zero page errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
  writeFileSync(join(artifacts, 'report.json'), JSON.stringify({ code, results, shots, consoleErrors, pageErrors }, null, 2));
  await browser.close();
  await vite.close();
  await matchServer.close();
}

const failed = results.filter((result) => !result.passed);
console.log(`\n${results.length - failed.length}/${results.length} checks passed. Frames and report: ${artifacts}`);
process.exit(failed.length ? 1 : 0);
