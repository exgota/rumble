// Run with Node's native TypeScript support (Node 22.18 or newer).
import assert from 'node:assert/strict';
import { Session } from 'node:inspector/promises';
import { DEFAULT_INPUT, RumbleSim, STEP } from './index.ts';

const seed = Number(process.argv[2] ?? 123);
const simulation = await RumbleSim.create(seed);

function bench() {
  const checkpoints = [];
  const events = new Set();
  const descriptors = new Map(simulation.getBodyDescriptors().map((body) => [body.id, body]));
  const launched = new Set(),
    recovered = new Set(),
    enteredTower = new Set();
  let trainDerailed = false,
    sleepingRatio,
    peakActive = 0;
  const start = performance.now();
  for (let tick = 0; tick < 900; tick++) {
    simulation.runScriptedBenchStep(tick);
    const snapshot = simulation.getSnapshot(1);
    for (const event of [...snapshot.audioEvents, ...snapshot.smokeCarves]) events.add(event.kind);
    assert.ok(snapshot.cameraPos[1] >= 1.68);
    let active = 0,
      detached = 0,
      sleeping = 0;
    for (const body of snapshot.bodies) {
      if (!body.sleeping) active++;
      if (body.detached) {
        detached++;
        if (body.sleeping) sleeping++;
      }
      const descriptor = descriptors.get(body.id);
      if (
        descriptor.kind === 'train_car' &&
        body.pos[0] > 8 &&
        body.pos[0] < 18 &&
        body.pos[2] < -3 &&
        body.pos[2] > -13 &&
        body.pos[1] < 26.6
      )
        enteredTower.add(body.id);
      if (descriptor.material === 'ragdoll_torso') {
        if (body.pos[1] > 3 && Math.hypot(...body.linVel) > 8) launched.add(body.id);
        if (
          launched.has(body.id) &&
          Math.hypot(...body.linVel) < 0.5 &&
          body.pos[1] > 1 &&
          body.pos[1] < 1.2 &&
          Math.abs(body.rot[3]) > 0.92
        )
          recovered.add(body.id);
      }
    }
    trainDerailed ||= snapshot.objective.trainDerailed;
    peakActive = Math.max(peakActive, active);
    if (snapshot.tick === 480) sleepingRatio = sleeping / detached;
    if (snapshot.tick % 60 === 0) checkpoints.push(simulation.getStateHash());
  }
  const telemetry = simulation.getTelemetry();
  assert.equal(telemetry.sleeping_ratio_at_8s, sleepingRatio);
  assert.equal(telemetry.peak_active_rigid_bodies, peakActive);
  assert.ok(trainDerailed, 'train did not derail');
  for (const event of [
    'rocket_launch',
    'projectile_trail',
    'explosion',
    'explosion_hazard',
    'train_horn',
    'winch_attach',
    'winch_tension',
    'winch_snap',
    'vortex_burst',
    'vortex_fling',
    'orbital_strike',
    'hitstop_thump',
  ]) {
    assert.ok(events.has(event), 'missing ' + event);
  }
  return {
    telemetry,
    checkpoints,
    carsInside: enteredTower.size,
    recovered: recovered.size,
    elapsedMs: performance.now() - start,
  };
}

function verifyControls() {
  const hashes = new Set();
  for (const frequency of [60, 120, 144, 240]) {
    simulation.reset();
    for (let frame = 0; frame < frequency; frame++) {
      const alpha = simulation.advance(1 / frequency, {
        ...DEFAULT_INPUT,
        forward: 1,
        primaryJustPressed: frame === 0,
      });
      const snapshot = simulation.getSnapshot(alpha);
      assert.ok(alpha >= 0 && alpha <= 1);
      if (frame === frequency - 1) assert.equal(snapshot.tick, 60);
    }
    hashes.add(simulation.getStateHash());
  }
  assert.equal(hashes.size, 1, 'frame rate changed fixed-step results');

  simulation.reset();
  simulation.step({ ...DEFAULT_INPUT, primaryJustPressed: true });
  simulation.step({ ...DEFAULT_INPUT, selectedTool: 'vortex', primaryDown: true });
  simulation.step({ ...DEFAULT_INPUT, primaryJustPressed: true });
  const snapshot = simulation.getSnapshot(0.5);
  assert.equal(snapshot.audioEvents.filter((event) => event.kind === 'rocket_launch').length, 1);
  assert.ok(snapshot.tools.filter((tool) => tool.cooldownRemainingSec > 0).length === 2);
  assert.equal(simulation.getSnapshot(0.5).audioEvents.length, 0);
  const before = simulation.getSnapshot(0),
    after = simulation.getSnapshot(1);
  const projectile = simulation.getBodyDescriptors().find((body) => body.kind === 'projectile');
  const find = (frame) => frame.bodies.find((body) => body.id === projectile.id);
  assert.equal(find(snapshot).pos[2], (find(before).pos[2] + find(after).pos[2]) * 0.5);
  assert.ok(Math.abs(Math.hypot(...find(snapshot).rot) - 1) < 1e-6);

  for (const x of [-18, -8]) {
    simulation.reset();
    const yaw = Math.atan2(-x, 31.5);
    simulation.step({ ...DEFAULT_INPUT, selectedTool: 'cutter', yaw, pitch: 0, primaryJustPressed: true });
    const cut = simulation.getSnapshot(1);
    assert.ok(cut.smokeCarves.some((event) => event.kind === 'cutter_beam'));
    const roof = simulation
      .getBodyDescriptors()
      .find(
        (body) =>
          body.isSupportColumn &&
          body.floorIndex === 5 &&
          cut.bodies.some((state) => state.id === body.id && state.detached)
      );
    assert.ok(roof);
    for (let tick = 1; tick < 50; tick++) simulation.step();
    const roofPosition = simulation.getSnapshot(1).bodies.find((body) => body.id === roof.id).pos;
    assert.ok((roofPosition[0] - x) * Math.sign(x + 13) > 1, 'roof failed to lean toward the cut');
  }

  simulation.reset();
  simulation.step({
    ...DEFAULT_INPUT,
    selectedTool: 'sling',
    yaw: Math.atan2(-4, 14),
    pitch: -0.075,
    primaryDown: true,
  });
  simulation.step({ ...DEFAULT_INPUT, selectedTool: 'sling', pitch: 0.1 });
  const sportsCar = simulation.getBodyDescriptors().find((body) => body.label === 'SPORT');
  const thrown = simulation.getSnapshot(1).bodies.find((body) => body.id === sportsCar.id);
  assert.ok(Math.hypot(...thrown.linVel) > 60, 'sling failed to throw the car');

  simulation.reset();
  for (let tick = 0; tick < 240; tick++)
    simulation.step({ ...DEFAULT_INPUT, yaw: Math.atan2(-23, 1), forward: 1 });
  const [cameraX, cameraY] = simulation.getSnapshot(1).cameraPos;
  assert.ok(cameraX > 21 && cameraX < 22 && cameraY >= 1.68, 'capsule failed to stop at the pier');

  simulation.reset();
  for (let tick = 0; tick < 60; tick++) simulation.step({ ...DEFAULT_INPUT, jump: tick === 0 || tick === 10 });
  assert.ok(simulation.getSnapshot(1).cameraPos[1] > 8, 'rocket jump failed');
  simulation.step({ ...DEFAULT_INPUT, triggerReset: true });
  simulation.step({ ...DEFAULT_INPUT, triggerDemolition: true });
  assert.ok(simulation.getTelemetry().chunks_detached > 0, 'charges did not break the structure');

  simulation.reset();
  simulation.advance(STEP, {
    ...DEFAULT_INPUT,
    selectedTool: 'strike',
    yaw: Math.atan2(18, 31.5),
    pitch: 0.3,
    primaryJustPressed: true,
  });
  const strike = simulation.getSnapshot(1);
  assert.equal(strike.hitstopRemainingSec, 0.045);
  assert.equal(strike.slowMoScale, 0.35);
  simulation.advance(0.04);
  assert.equal(simulation.tick, 1, 'hitstop did not pause the accumulator');
}

const inspector = new Session();
inspector.connect();
async function retainedMemory() {
  await inspector.post('HeapProfiler.collectGarbage');
  return process.memoryUsage();
}

try {
  const initial = simulation.getStateHash();
  const first = bench();
  simulation.reset();
  assert.equal(simulation.getStateHash(), initial);
  const second = bench();
  const determinism = first.checkpoints.every((hash, index) => hash === second.checkpoints[index]);
  assert.deepEqual(first.telemetry, second.telemetry);
  simulation.reset();
  assert.equal(simulation.getStateHash(), initial);
  const before = await retainedMemory();
  for (let reset = 0; reset < 3; reset++) {
    simulation.reset();
    assert.equal(simulation.getStateHash(), initial);
    assert.equal(simulation.tick, 0);
  }
  const after = await retainedMemory();
  const growth = (after.heapUsed - before.heapUsed) / 1048576;
  const report = {
    ...first.telemetry,
    determinism_hash_match: determinism,
    hash: first.checkpoints.at(-1),
    matching_checkpoints: first.checkpoints.filter((hash, index) => hash === second.checkpoints[index]).length,
    train_cars_inside_relay: first.carsInside,
    ragdolls_recovered: first.recovered,
    reset_count: 3,
    reset_heap_growth_mb: growth,
    reset_external_growth_mb: (after.external - before.external) / 1048576,
    replay_elapsed_ms: [first.elapsedMs, second.elapsedMs],
  };
  console.log(JSON.stringify(report, null, 2));
  assert.equal(report.duration_sec, 15);
  assert.ok(report.chunks_detached >= 80);
  assert.ok(report.peak_active_rigid_bodies >= 150);
  assert.ok(report.sleeping_ratio_at_8s >= 0.85);
  assert.equal(report.tunneling_events, 0);
  assert.equal(report.nan_or_inf_events, 0);
  assert.equal(report.camera_underworld_events, 0);
  assert.ok(report.ragdoll_knockbacks_observed >= 1);
  assert.ok(report.heist_or_setpiece_triggers >= 1);
  assert.ok(report.train_cars_inside_relay > 0, 'train missed the tower');
  assert.ok(report.ragdolls_recovered > 0, 'no launched ragdoll regained its footing');
  assert.ok(determinism);
  assert.ok(growth <= 30);
  verifyControls();
  console.log('PASS: two 900-tick replays, three resets, controls and render interpolation');
} finally {
  inspector.disconnect();
  simulation.dispose();
}
