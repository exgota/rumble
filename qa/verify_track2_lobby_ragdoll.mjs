// Run with ./run_slot -- node qa/verify_track2_lobby_ragdoll.mjs
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const output = 'artifacts/v4_track2_lobby_ragdoll_proof.png';
const server = await createServer({
  cacheDir: 'artifacts/track2_vite_cache',
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false },
  logLevel: 'error',
});
let browser;
try {
  await mkdir('artifacts', { recursive: true });
  await server.listen();
  browser = await chromium.launch({ headless: true, args: ['--mute-audio', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
      console.error(message.text());
    }
  });
  page.on('pageerror', (error) => {
    errors.push(String(error));
    console.error(error);
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (link) => {
          window.invitation = link;
        },
      },
    });
  });
  const frames = [];
  async function capture(title) {
    const data = await page.screenshot();
    frames.push({ title, data: data.toString('base64') });
    if (process.env.SAVE_FRAMES) await writeFile('artifacts/track2_frame_' + frames.length + '.png', data);
    console.log(title);
  }
  const button = (name) => page.getByRole('button', { name, exact: true });
  const advance = (seconds) => page.evaluate((seconds) => window.inspectLobby.render(seconds), seconds);
  const elapsed = (seconds) => page.evaluate((seconds) => window.inspectLobby.elapsed(seconds), seconds);
  const state = () => page.evaluate(() => window.inspectLobby.state());
  const hint = page.locator('.hint');
  const fallback = page.locator('.fallback');
  async function load(first) {
    await page.goto(server.resolvedUrls.local[0] + 'lobby_showcase.html?verify');
    await page.waitForFunction(() => window.resumeBoot);
    const boot = page.locator('#stage > div:not([class])');
    assert.equal(await boot.locator('output').textContent(), 'CHUNKS 22 / 28');
    if (first) await capture('BOOT A / ASSEMBLY');
    await page.evaluate(() => window.resumeBoot());
    await page.waitForFunction(() => window.inspectLobby);
    assert.equal(await boot.count(), 0);
  }
  await load(true);
  assert.ok(await page.locator('.matching').isHidden());
  assert.ok(await page.locator('.diagram').isHidden());
  await capture('LOBBY A / CALIFORNIA STREET');
  await button('Controls').click();
  assert.ok(await page.locator('.diagram').isVisible());
  assert.deepEqual(await page.locator('.diagram .callout').allTextContents(), ['FIRE', 'GRAPPLE', 'SWAP']);
  await page.getByRole('tab', { name: 'SETTINGS' }).click();
  await page.getByRole('checkbox').check();
  await page.getByRole('checkbox').uncheck();
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('.rumble-drawer').isHidden());
  await button('Duel link').click();
  assert.match(await page.evaluate(() => window.invitation), /\?duel=[A-Z0-9]{4}$/);
  await page.keyboard.press('Escape');
  await button('2V2').hover();
  assert.equal((await state()).motion, 'lobby_limp');
  await button('2V2').click();
  await button('PLAY').click();
  assert.equal((await state()).motion, 'lobby_queue_shudder');
  const arm = (await state()).arm;
  await advance(0.086);
  assert.notEqual((await state()).arm, arm);
  await elapsed(9.999);
  assert.ok(await fallback.isHidden());
  await elapsed(10);
  await button('TRY 1V1').click();
  assert.ok(await fallback.isHidden());
  await elapsed(4);
  assert.match(await page.locator('.matching').textContent(), /MATCHING 1V1 · 0:04/);
  await elapsed(10);
  assert.ok(await button('PLAY 1V BOT').isVisible());
  assert.ok(await page.locator('.play').isHidden());
  assert.ok(await page.locator('.rumble-lobby nav').isHidden());
  await capture('MATCHING / 10 SECOND FALLBACK');
  await button('Cancel').click();
  await page.evaluate(() => window.inspectLobby.found());
  assert.equal((await state()).motion, 'lobby_limp');
  await page.evaluate(() => window.inspectLobby.ghost());
  await advance(2.31);
  await capture('LEFT RAIL / EMPTY GHOST CAR');
  await advance(7);
  const fade = (await state()).opacity;
  assert.ok(fade > 0 && fade < 1);
  await advance(3);
  assert.equal((await state()).ghost, false);
  await button('PLAY').click();
  await elapsed(10);
  await button('PLAY 1V BOT').click();
  assert.equal((await state()).motion, 'lobby_drop_in');
  await advance(0.9);
  await capture('DROP / ASPHALT');
  await advance(1.0);
  await capture('TURN / DOWNHILL');
  assert.ok((await state()).visible && !(await state()).spawned);
  await advance(1.5);
  assert.ok((await state()).spawned && !(await state()).visible);
  assert.ok(Math.abs((await state()).eye[1] - 1.62) < 0.01);
  // A bot match opens on the frozen-spawn picker. Hints wait for live play.
  assert.ok(await hint.isHidden());
  const pickerTile = (id) => page.locator(`.rumble-picker .tile[data-id="${id}"]`);
  await pickerTile('rocket_launcher').click();
  await pickerTile('kinetic_carbine').click();
  await page.locator('.rumble-picker .lock').click();
  await advance(10);
  await capture('SPAWN / FIRST VISIT');
  for (const [key, action] of [
    ['left', 'BLAST'],
    ['c', 'SLIDE'],
    ['right', 'GRAPPLE'],
    ['g', 'C4'],
  ]) {
    assert.match(await hint.innerText(), new RegExp(action));
    if (key.length === 1) await page.keyboard.press(key);
    else await page.mouse.click(640, 360, { button: key });
  }
  assert.ok(await hint.isHidden());
  // In game, Escape opens the drawer and LEAVE TO LOBBY returns to the menu.
  const leave = async () => {
    await page.keyboard.press('Escape');
    await button('LEAVE TO LOBBY').click();
    await advance(0);
  };
  await leave();
  assert.equal((await state()).motion, 'lobby_limp');
  await button('SOLO').click();
  await button('PLAY').click();
  await advance(3.5);
  assert.ok((await state()).spawned && (await hint.isHidden()));
  await load(false);
  await button('SOLO').click();
  await button('PLAY').click();
  await advance(3.5);
  assert.ok((await state()).spawned && (await hint.isHidden()));
  await leave();
  await page.evaluate(async () => {
    const { ActiveRagdoll } = await import('/src/character/v4/activeRagdoll.ts');
    const { LobbyChoreography } = await import('/src/ui/v4_shell/lobbyChoreography.ts');
    const camera = window.inspectLobby.createCamera();
    let passes = 0;
    const lobby = new LobbyChoreography(camera, { onGhostPass: () => passes++ });
    for (let second = 1; second <= 60; second++) {
      lobby.update(1);
      if (second < 35 && passes) throw Error('Ghost appeared too early');
    }
    if (passes !== 1) throw Error('Expected one scheduled pass in the first minute');
    lobby.matchFound();
    for (let frame = 0; frame < 200; frame++) {
      lobby.update(1 / 60);
      for (const limb of lobby.actor.body.limbs) {
        for (const offset of [-0.05, 0.182]) {
          const sole = limb.ankle.localToWorld(camera.position.clone().set(0, -0.111, offset));
          if (sole.y < -0.005) throw Error('Boot below street at frame ' + frame + ' by ' + -sole.y);
        }
      }
    }
    lobby.dispose();
    const actor = new ActiveRagdoll();
    actor.setMotion('combat_active', true);
    actor.update(0.18, { speed: 8 });
    actor.launch();
    actor.update(0.2);
    actor.launch();
    actor.update(0.14);
    if (!actor.flailing) throw Error('Launch ended early');
    actor.update(0.011);
    if (actor.flailing) throw Error('Second hit extended launch');
    const angles = [];
    for (let index = 0; index < 12; index++) {
      actor.update(0.1, { grappling: true });
      angles.push(actor.body.limbs[0].hip.rotation.x);
    }
    if (Math.max(...angles) - Math.min(...angles) < 0.8 || Math.abs(angles[11] - angles[10]) > 0.04)
      throw Error('Air run did not settle');
    actor.update(0.3, { speed: 8 });
    const beforeStop = actor.body.neck.rotation.x;
    actor.update(0.04, { speed: 0 });
    if (actor.body.neck.rotation.x <= beforeStop) throw Error('Missing neck overshoot');
    const anchor = actor.body.root.position.clone();
    actor.update(1.2, { knockedOut: true });
    if (actor.body.pelvis.position.y > 0.2 || !actor.body.root.position.equals(anchor))
      throw Error('KO must collapse without moving the anchor');
    actor.update(0.02);
    if (actor.body.pelvis.position.y < 0.9 || actor.body.pelvis.position.x !== 0)
      throw Error('KO pose persisted after respawn');
  });
  for (const pose of ['pair', 'sprint', 'knockout']) {
    await page.evaluate((pose) => window.inspectLobby.studio(pose), pose);
    await capture('HYBRID III / ' + pose.toUpperCase());
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await advance(0);
  const play = await button('PLAY').boundingBox();
  assert.ok(play.x > 0 && play.x + play.width < 390 && play.y + play.height < 844);
  if (process.env.SAVE_FRAMES) await page.screenshot({ path: 'artifacts/track2_portrait.png' });
  // Also exercise the unpaused Vite entry, including the real animation loop.
  await page.goto(server.resolvedUrls.local[0] + 'lobby_showcase.html');
  await button('SOLO').click();
  await button('PLAY').click();
  await page.waitForFunction(() => document.querySelector('.rumble-lobby main')?.hidden);
  await page.locator('.rumble-combat').waitFor({ state: 'visible', timeout: 60000 });
  await page.keyboard.press('Escape');
  await button('LEAVE TO LOBBY').click();
  await page.waitForFunction(() => !document.querySelector('.rumble-lobby main')?.hidden);
  assert.equal(await page.evaluate(() => document.pointerLockElement), null);
  const board = await page.evaluate(async (frames) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1944;
    canvas.height = 5 * 590 + 8;
    const context = canvas.getContext('2d');
    context.fillStyle = '#141210';
    context.fillRect(0, 0, canvas.width, canvas.height);
    for (const [index, frame] of frames.entries()) {
      const image = new Image();
      image.src = 'data:image/png;base64,' + frame.data;
      await image.decode();
      const x = 8 + (index % 2) * 968,
        y = 8 + Math.floor(index / 2) * 590;
      context.drawImage(image, x, y, 960, 540);
      context.font = 'bold 18px Menlo, monospace';
      context.fillStyle = '#ffda19';
      context.fillText(frame.title, x + 9, y + 570);
    }
    return canvas.toDataURL('image/png').split(',')[1];
  }, frames);
  await writeFile(output, Buffer.from(board, 'base64'));
  assert.deepEqual(errors, []);
  console.log('PASS · 0 console/page errors · ' + output);
} finally {
  await browser?.close();
  await server.close();
}
