// Run with ./run_slot -- node qa/verify_mvp_a_full_ux.mjs
// Walks every screen and transition of the showcase in a muted headless browser.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { build, createServer, preview } from 'vite';

const output = 'artifacts/v4_mvp_a_ux_proof.png';
const production = 'artifacts/v4_mvp_a_production';
const frames = [];
const errors = [];
let step = '';
const check = (name) => console.log('CHECK ' + (step = name));

await mkdir('artifacts', { recursive: true });
const server = await createServer({
  cacheDir: 'artifacts/v4_mvp_a_vite_cache',
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false },
  logLevel: 'error',
});
let browser;
let built;
try {
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  browser = await chromium.launch({ headless: true, args: ['--mute-audio', '--enable-unsafe-swiftshader'] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await context.addInitScript(() => {
    // Silence is checked, not assumed: count any audio context the page tries to open.
    window.audioContexts = 0;
    for (const name of ['AudioContext', 'webkitAudioContext']) {
      const Original = window[name];
      if (Original) window[name] = class extends Original {
        constructor(...options) {
          window.audioContexts++;
          super(...options);
        }
      };
    }
  });
  const watch = (page) => {
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(step + ': ' + message.text());
    });
    page.on('pageerror', (error) => errors.push(step + ': ' + error));
  };
  const page = await context.newPage();
  watch(page);

  const advance = (seconds) => page.evaluate((seconds) => window.inspectLobby.render(seconds), seconds);
  const elapsed = (seconds) => page.evaluate((seconds) => window.inspectLobby.elapsed(seconds), seconds);
  const lobby = () => page.evaluate(() => window.inspectLobby.state());
  const match = () => page.evaluate(() => window.inspectMatch.state());
  const flow = async (method, ...parameters) => {
    await page.evaluate(([method, parameters]) => window.inspectMatch.flow[method](...parameters), [method, parameters]);
    await advance(0);
  };
  const button = (name) => page.getByRole('button', { name, exact: true });
  const tile = (id) => page.locator(`.rumble-picker .tile[data-id="${id}"]`);
  const text = (selector) => page.locator(selector).textContent();
  const banner = () => text('.rumble-combat .banner b');
  const ring = async () => {
    const circle = page.locator('.rumble-combat .progress');
    return 1 - Number(await circle.getAttribute('stroke-dashoffset')) / Number(await circle.getAttribute('stroke-dasharray'));
  };
  async function capture(title) {
    frames.push({ title, data: (await page.screenshot()).toString('base64') });
  }
  async function load(query = '') {
    await page.goto(origin + 'lobby_showcase.html?verify' + query);
    await page.waitForFunction(() => window.resumeBoot, null, { timeout: 120000 });
    await page.evaluate(() => window.resumeBoot());
    await page.waitForFunction(() => window.inspectLobby, null, { timeout: 120000 });
    await advance(0);
  }
  async function enterMatch(mode) {
    await button(mode).click();
    await button('PLAY').click();
    await page.evaluate(() => window.inspectLobby.found());
    await advance(3.5);
  }
  /** Holds or taps G for a length of simulated time. */
  async function chargeKey(seconds) {
    await page.keyboard.down('g');
    await advance(seconds);
    await page.keyboard.up('g');
    await advance(0);
  }
  async function fire(seconds) {
    await page.mouse.move(640, 360);
    await page.mouse.down();
    await advance(0.05);
    await page.mouse.up();
    await advance(seconds);
  }

  check('character studio');
  await load();
  await page.evaluate(() => window.inspectLobby.studio('closeup'));
  await capture('HYBRID III / SAFETY YELLOW AND SIGNAL RED-ORANGE');

  check('limp lobby and queue shudder');
  await advance(0);
  assert.equal((await lobby()).motion, 'lobby_limp');
  await capture('LOBBY / LIMP ON THE CYBERCAB');
  await button('PLAY').click();
  const before = (await lobby()).arm;
  await advance(0.09);
  assert.equal((await lobby()).motion, 'lobby_queue_shudder');
  assert.notEqual((await lobby()).arm, before);

  check('one continuous take into first person');
  const take = [await lobby()];
  await page.evaluate(() => window.inspectLobby.found());
  const marks = new Map([
    [54, 'TAKE 1 / FLOP OFF THE HOOD'],
    [114, 'TAKE 2 / CAMERA SWINGS BEHIND THE SHOULDERS'],
    [180, 'TAKE 3 / INTO THE HEAD, WEAPON RISES, NO HANDS'],
  ]);
  for (let frame = 1; frame <= 204; frame++) {
    await advance(1 / 60);
    take.push(await lobby());
    if (marks.has(frame)) await capture(marks.get(frame));
  }
  let travel = 0;
  let turn = 0;
  let zoom = 0;
  for (let index = 1; index < take.length; index++) {
    const [from, to] = [take[index - 1], take[index]];
    travel = Math.max(travel, Math.hypot(...to.eye.map((value, axis) => value - from.eye[axis])));
    const dot = to.look.reduce((sum, value, axis) => sum + value * from.look[axis], 0);
    turn = Math.max(turn, (Math.acos(Math.min(1, dot)) * 180) / Math.PI);
    zoom = Math.max(zoom, Math.abs(to.fieldOfView - from.fieldOfView));
  }
  console.log(`  largest step per frame: ${travel.toFixed(3)} m, ${turn.toFixed(2)} deg, ${zoom.toFixed(2)} deg of zoom`);
  assert.ok(travel < 0.12 && turn < 3 && zoom < 1, 'a camera jump would read as a cut');
  const arrived = take.at(-1);
  assert.ok(arrived.spawned && !arrived.visible);
  assert.ok(Math.abs(arrived.eye[1] - 1.62) < 0.01);
  assert.ok(arrived.look[2] < -0.999, 'first person faces downhill');

  check('frozen-spawn picker: any two of six');
  assert.equal((await match()).phase, 'picking');
  assert.equal(await page.locator('.rumble-picker .tile').count(), 6);
  assert.equal(await text('.rumble-picker .clock'), '0:30');
  assert.ok(await page.locator('.rumble-picker .lock').isDisabled());
  await tile('rocket_launcher').click();
  await tile('kinetic_carbine').click();
  await tile('thermal_cutter').click();
  assert.deepEqual((await match()).picker.picks, ['thermal_cutter', 'kinetic_carbine'], 'a third pick replaces the oldest');
  await tile('thermal_cutter').click();
  await tile('rocket_launcher').click();
  assert.deepEqual((await match()).picker.picks, ['rocket_launcher', 'kinetic_carbine']);
  const frozen = (await lobby()).eye;
  await advance(1);
  assert.deepEqual((await lobby()).eye, frozen);
  assert.equal((await match()).clock, 180);
  await capture('PICK 2 OF 6 / LOCK IN');
  await page.locator('.rumble-picker .lock').click();
  await advance(4);
  assert.equal((await match()).picker.rivalLocked, true);
  assert.ok((await match()).picker.remaining <= 5);
  await capture('BOTH LOCKED / 5 SECOND SNAP');
  await advance(5.2);
  assert.equal((await match()).phase, 'live');

  check('combat HUD, rocket knockout and damage numbers');
  assert.equal(await text('.rumble-combat .health'), '100');
  assert.equal(await page.locator('.rumble-combat .shield i').count(), 4);
  assert.equal(await page.locator('.rumble-combat .pips.you i').count(), 5);
  assert.deepEqual(
    await page.locator('.rumble-combat .slot[data-weapon]').evaluateAll((slots) => slots.map((slot) => slot.dataset.weapon)),
    ['rocket_launcher', 'kinetic_carbine'],
  );
  await flow('aimAtRival', 1.2);
  await fire(0.4);
  assert.equal((await match()).rival.alive, false);
  assert.equal((await match()).score, 1);
  assert.equal(await text('.rumble-combat .number'), '140');
  assert.equal((await match()).ammo, 2);
  await advance(1);
  await page.keyboard.press('r');
  await advance(1);
  assert.equal((await match()).ammo, 3, 'reload fills the launcher');

  check('carbine, weapon swap and wheel');
  await advance(2);
  await page.keyboard.press('2');
  await advance(0.4);
  await flow('aimAtRival', 1.2);
  await fire(0.05);
  assert.equal((await match()).rival.shield, 12);
  assert.equal(await text('.rumble-combat .number'), '28');
  await page.mouse.wheel(0, 100);
  await page.waitForFunction(() => window.inspectMatch.state().activeIndex === 0);
  await advance(0.4);

  check('C4 throw arc and placement');
  await flow('aim', 0.05, -0.02);
  await page.keyboard.down('g');
  await advance(0.2);
  assert.equal((await match()).arc, true);
  assert.equal((await match()).charges.planted, 0, 'nothing leaves until G is released');
  await capture('C4 / DASHED THROW ARC WHILE G IS HELD');
  await page.keyboard.up('g');
  await advance(1.6);
  assert.deepEqual((await match()).charges, { ready: 1, planted: 1, armed: 1 });

  check('airshot, then the radial hold ring detonates');
  await advance(2);
  await flow('launchRival', 0, 9);
  await advance(0.85);
  await flow('aimAtRival', 1.0);
  await fire(0.3);
  assert.equal(await banner(), 'AIRSHOT');
  await page.keyboard.down('g');
  await advance(0.34);
  const held = await ring();
  assert.ok(held > 0.4 && held < 0.75, 'ring is part way round: ' + held);
  await capture('COMBAT HUD / G RING MID-HOLD AND AIRSHOT');
  await advance(0.4);
  assert.equal((await match()).charges.planted, 0, 'the full hold detonates');
  await page.keyboard.up('g');
  await advance(0);
  assert.equal((await match()).charges.planted, 0, 'releasing after a detonation throws nothing');

  check('left-hand grapple with no arm');
  await advance(2);
  await flow('aim', 0.7, 0.2);
  await page.mouse.down({ button: 'right' });
  await advance(0.3);
  assert.equal((await match()).grappling, true);
  await capture('GRAPPLE / CABLE FROM OFF SCREEN');
  await page.mouse.up({ button: 'right' });
  await advance(0);
  assert.equal((await match()).grappling, false);

  check('death cam and [M] loadout swap');
  await flow('aim', 0, 0);
  await flow('hurt', 25);
  assert.equal((await match()).shield, 15);
  await flow('hurt', 300);
  assert.equal((await match()).phase, 'death');
  await advance(1.1);
  assert.ok((await lobby()).eye[1] > 2.2, 'the death cam pulls wide');
  assert.equal((await match()).death.swapping, false);
  await page.keyboard.press('m');
  assert.equal((await match()).death.swapping, true);
  await page.locator('.rumble-death .choices .tile[data-id="frag_mortar"]').click();
  await capture('DEATH CAM / [M] SWITCH LOADOUT');
  await advance(1.6);
  assert.equal((await match()).phase, 'live');
  assert.equal((await match()).equipped, 'frag_mortar');
  assert.equal((await match()).rivalScore, 1);

  check('victory and rematch');
  while ((await match()).phase === 'live') {
    await flow('knockOut', 'damage');
    await advance(2.4);
  }
  assert.equal(await text('.rumble-end h2'), 'VICTORY');
  assert.equal(await text('.rumble-end .rematch'), 'REMATCH 0/2');
  await capture('VICTORY / ONE CLICK REMATCH');
  await page.locator('.rumble-end .rematch').click();
  assert.equal(await text('.rumble-end .rematch'), 'REMATCH 1/2');
  await advance(1);
  assert.equal(await text('.rumble-end .rematch'), 'REMATCH 2/2');
  await advance(0.6);
  assert.equal((await match()).phase, 'countdown');
  await advance(3.1);
  let state = await match();
  assert.deepEqual([state.phase, state.score, state.rivalScore], ['live', 0, 0]);
  assert.deepEqual(state.picks, ['frag_mortar', 'kinetic_carbine'], 'a rematch keeps the kit');

  check('time limit decides an unequal score');
  await flow('knockOut', 'damage');
  await advance(181);
  assert.equal((await match()).phase, 'over');
  assert.equal(await text('.rumble-end h2'), 'VICTORY');

  check('controls diagram and settings drawer');
  await page.locator('.rumble-end .lobby').click();
  await advance(0);
  assert.equal((await match()).phase, 'lobby');
  assert.equal((await lobby()).motion, 'lobby_limp');
  await page.keyboard.press('Shift+?');
  assert.ok(await page.locator('.rumble-drawer .diagram').isVisible());
  assert.ok(await button('LEAVE TO LOBBY').isHidden());
  await capture('? / VISUAL CONTROLS');
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('.rumble-drawer').isHidden());

  check('2V2 to eight, picker timeout fills defaults');
  await enterMatch('2V2');
  assert.equal((await match()).phase, 'picking');
  // Picks carry over from the last match, so clear them before letting the clock run out.
  for (const id of (await match()).picker.picks) await tile(id).click();
  await advance(31);
  state = await match();
  assert.deepEqual([state.phase, state.scoreTarget], ['live', 8]);
  assert.deepEqual(state.picks, ['rocket_launcher', 'kinetic_carbine']);
  assert.equal(await page.locator('.rumble-combat .pips.rival i').count(), 8);

  check('in-game settings apply immediately');
  await page.keyboard.press('Escape');
  await page.getByRole('tab', { name: 'SETTINGS' }).click();
  await page.locator('#rumble-fieldOfView').fill('120');
  await page.locator('#rumble-weather').fill('0');
  await page.locator('#rumble-sensitivity').fill('1.5');
  await button('LOW').click();
  await advance(0);
  assert.ok(Math.abs((await lobby()).fieldOfView - 88.5) < 0.2);
  assert.equal(await page.locator('#rumble-weather + output').textContent(), 'CONTROL');
  await capture('ESC / QUICK SETTINGS, CONTROL WEATHER');
  await button('LEAVE TO LOBBY').click();
  await advance(0);
  assert.equal((await match()).phase, 'lobby');

  check('settings survive a reload, defeat path through the bot fallback');
  await load();
  assert.deepEqual(
    await page.evaluate(() => {
      const { fieldOfView, weather, sensitivity, graphics } = window.inspectMatch.settings();
      return [fieldOfView, weather, sensitivity, graphics];
    }),
    [120, 0, 1.5, 'low'],
  );
  await page.evaluate(() => localStorage.removeItem('rumble.v4.settings'));
  await load();
  await button('PLAY').click();
  await elapsed(10);
  await button('PLAY 1V BOT').click();
  await advance(3.5);
  await tile('portal_projector').click();
  await tile('gravity_sling').click();
  await page.keyboard.press('Enter');
  await advance(10);
  for (let life = 0; life < 5; life++) {
    await flow('hurt', 300);
    assert.equal((await match()).phase, 'death');
    await advance(2.6);
  }
  assert.equal(await text('.rumble-end h2'), 'DEFEAT');
  await capture('DEFEAT');

  check('solo sandbox: six weapons, unlimited C4, reset, every knockout callout');
  await page.locator('.rumble-end .lobby').click();
  await advance(0);
  await enterMatch('SOLO');
  state = await match();
  assert.deepEqual([state.phase, state.sandbox], ['live', true]);
  assert.equal(await page.locator('.rumble-combat .slot[data-weapon]').count(), 6);
  assert.ok(await page.locator('.rumble-combat .score').isHidden());
  assert.ok(await page.locator('.rumble-combat .reset').isVisible());
  for (const [index, id] of ['rocket_launcher', 'kinetic_carbine', 'thermal_cutter', 'frag_mortar', 'gravity_sling', 'portal_projector'].entries()) {
    await page.keyboard.press(String(index + 1));
    await advance(0.4);
    assert.equal((await match()).viewmodel, id);
    await flow('aimAtRival', 1.2);
    if (id === 'portal_projector') await flow('aim', 0.6, -0.1);
    await fire(1.2);
    await page.keyboard.press('r');
    await advance(0.2);
  }
  await flow('aim', 0.05, -0.02);
  for (let charge = 0; charge < 3; charge++) await chargeKey(0.1);
  assert.equal((await match()).charges.planted, 3);
  await page.keyboard.press('r');
  await advance(0);
  assert.equal((await match()).charges.planted, 0);
  for (const [cause, speed, label] of [
    ['wall', 18, 'WALL · 18 m/s'],
    ['cybercab_crush', undefined, 'CYBERCAB CRUSH'],
    ['derailed', undefined, 'DERAILED'],
    ['bay_dunk', undefined, 'BAY DUNK'],
  ]) {
    await flow('knockOut', cause, speed);
    assert.equal(await banner(), label);
  }
  assert.equal((await match()).score, 0);
  await page.keyboard.press('3');
  await advance(2.4);
  await capture('SOLO SANDBOX');

  check('rigged .glb override');
  const mannequin = await page.evaluate(async () => (await import('/qa/fixtures/rigged_test_mannequin.js')).exportTestMannequin());
  await writeFile('artifacts/v4_mvp_a_test_mannequin.glb', Buffer.from(mannequin, 'base64'));
  await load('&model=/artifacts/v4_mvp_a_test_mannequin.glb');
  await page.waitForFunction(() => window.inspectLobby.state().rigged);
  const retarget = await page.evaluate(async () => {
    const { ActiveRagdoll } = await import('/src/character/v4/activeRagdoll.ts');
    const actor = new ActiveRagdoll('rival');
    await actor.useModel('/artifacts/v4_mvp_a_test_mannequin.glb');
    actor.setMotion('combat_active', true);
    const worst = { degrees: 0, pelvis: 0, sculptShown: 0 };
    const at = (node) => node.getWorldPosition(node.position.clone().set(0, 0, 0));
    for (const input of [{ speed: 6 }, { grappling: true }, { knockedOut: true }]) {
      actor.update(0.4, input);
      const skin = actor.body.root.getObjectByName('riggedSkin');
      actor.body.root.updateWorldMatrix(true, true);
      for (const { side, shoulder, elbow, hip, knee } of actor.body.limbs) {
        const suffix = side > 0 ? 'l' : 'r';
        for (const [parent, child, from, to] of [
          [shoulder, elbow, 'upperarm_', 'lowerarm_'],
          [hip, knee, 'thigh_', 'calf_'],
        ]) {
          const expected = at(child).sub(at(parent)).normalize();
          const actual = at(skin.getObjectByName(to + suffix)).sub(at(skin.getObjectByName(from + suffix))).normalize();
          worst.degrees = Math.max(worst.degrees, (expected.angleTo(actual) * 180) / Math.PI);
        }
      }
      worst.pelvis = Math.max(worst.pelvis, at(actor.body.pelvis).distanceTo(at(skin.getObjectByName('pelvis'))));
      actor.body.root.traverse((node) => {
        let owner = node;
        while (owner && owner !== skin) owner = owner.parent;
        if (node.isMesh && node.visible && !owner) worst.sculptShown++;
      });
    }
    return worst;
  });
  console.log(`  retarget error: ${retarget.degrees.toFixed(2)} deg, pelvis ${retarget.pelvis.toFixed(4)} m`);
  assert.ok(retarget.degrees < 2 && retarget.pelvis < 0.01);
  assert.equal(retarget.sculptShown, 0);
  assert.equal(await page.evaluate(() => window.audioContexts), 0);
  assert.equal(await page.evaluate(() => document.pointerLockElement), null);

  check('production build of the showcase');
  await build({
    logLevel: 'error',
    build: { outDir: production, emptyOutDir: true, rollupOptions: { input: 'lobby_showcase.html' } },
  });
  built = await preview({
    logLevel: 'error',
    build: { outDir: production },
    preview: { host: '127.0.0.1', port: 0, strictPort: false },
  });
  const shipped = await context.newPage();
  watch(shipped);
  await shipped.goto(built.resolvedUrls.local[0] + 'lobby_showcase.html');
  await shipped.getByRole('button', { name: 'SOLO', exact: true }).click({ timeout: 120000 });
  await shipped.getByRole('button', { name: 'PLAY', exact: true }).click();
  await shipped.locator('.rumble-combat').waitFor({ state: 'visible', timeout: 120000 });

  check('proof board');
  const board = await page.evaluate(async (frames) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1944;
    canvas.height = Math.ceil(frames.length / 2) * 590 + 8;
    const paint = canvas.getContext('2d');
    paint.fillStyle = '#141210';
    paint.fillRect(0, 0, canvas.width, canvas.height);
    for (const [index, frame] of frames.entries()) {
      const image = new Image();
      image.src = 'data:image/png;base64,' + frame.data;
      await image.decode();
      const x = 8 + (index % 2) * 968;
      const y = 8 + Math.floor(index / 2) * 590;
      paint.drawImage(image, x, y, 960, 540);
      paint.font = 'bold 18px Menlo, monospace';
      paint.fillStyle = '#ffda19';
      paint.fillText(frame.title, x + 9, y + 570);
    }
    return canvas.toDataURL('image/png').split(',')[1];
  }, frames);
  await writeFile(output, Buffer.from(board, 'base64'));
  assert.deepEqual(errors, []);
  console.log('PASS · 0 console/page errors · ' + output);
} catch (error) {
  console.error('FAILED during: ' + step);
  if (errors.length) console.error(errors.join('\n'));
  throw error;
} finally {
  await browser?.close();
  await built?.close();
  await server.close();
}
