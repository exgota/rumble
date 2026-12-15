#!/usr/bin/env node
/**
 * Headless verification of the Rumble v4 simulation.
 *
 *   node src/sim/v4/verify_v4_sim.mjs [--seeds=1337,90210] [--only=a,b,...] [--json=report.json]
 *
 * Node's built-in type stripping cannot load `export const enum` from src/shared/v4_protocol.ts,
 * so this script registers a load hook that transpiles .ts files with esbuild (TypeScript's
 * transpileModule as a fallback). Exit code 0 means every check passed on every seed.
 *
 * Checks per seed:
 *  (a) 15/15 checkpoint hashes bit-identical for a recorded 60 Hz input stream replayed at
 *      60/120/144/240 Hz render cadence (plus a direct step() reference run)
 *  (b) downhill slide-hop on the 18% grade beats 1.4x sprint speed
 *  (c) wall-run (roll tilt) + wall jump and perpendicular wall kick impulses
 *  (d) left-arm grapple pendulum swing > 18 m with no re-latch while right mouse stays held, and an
 *      immediate re-latch after release
 *  (e) Amber Portal exit speed = 1.15x for a player and a rocket
 *  (f) Cybercabs driving; cable car derails on a rail crater
 *  (g) KOs of five causes (elimination, wall slam, bay dunk, airshot, Cybercab crush) end a 1v1 at
 *      5 KOs while destruction persists; rematch restores the pristine city
 *  (h) zero NaN/Inf, tunneling and underworld events across every scenario (also reports
 *      player unstuck recoveries and debris speed-guard activations, which should both stay 0)
 *  (i) < 1 MB heap growth across 3 full match resets
 */
import { createRequire, registerHooks } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { Session } from 'node:inspector/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const require = createRequire(path.join(root, 'package.json'));

let transpile;
try {
  const esbuild = require('esbuild');
  transpile = (source, file) => esbuild.transformSync(source, { loader: 'ts', format: 'esm', sourcefile: file, target: 'es2022' }).code;
} catch {
  const ts = require('typescript');
  transpile = (source, file) =>
    ts.transpileModule(source, { fileName: file, compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, isolatedModules: true } }).outputText;
}
registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith('file:') && url.endsWith('.ts')) {
      const file = fileURLToPath(url);
      return { format: 'module', source: transpile(readFileSync(file, 'utf8'), file), shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const v4 = await import(pathToFileURL(path.join(here, 'index.ts')).href);
const { V4Simulation, NEUTRAL_INPUT, APEX_TUNING, WEAPON_TUNING, streetElevationAt, streetSlopeAt } = v4;

const args = Object.fromEntries(process.argv.slice(2).map((arg) => arg.replace(/^--/, '').split('=')));
const SEEDS = (args.seeds ?? '1337,90210').split(',').map((value) => Number(value.trim()));

// ------------------------------------------------------------------ helpers
const round = (value, digits = 3) => Number(value.toFixed(digits));
const hypot2 = (v) => Math.hypot(v[0], v[2]);
const input = (fields = {}) => ({ ...NEUTRAL_INPUT, ...fields });
const eyeOf = (sim, index) => {
  const mover = sim.players[index].mover;
  return [mover.position[0], mover.position[1] + mover.eyeHeight, mover.position[2]];
};
const chestOf = (sim, index) => {
  const mover = sim.players[index].mover;
  return [mover.position[0], mover.position[1] + 1.1, mover.position[2]];
};
function aimFrom(eye, target) {
  const dx = target[0] - eye[0],
    dy = target[1] - eye[1],
    dz = target[2] - eye[2];
  return { yaw: Math.atan2(-dx, -dz), pitch: Math.atan2(dy, Math.hypot(dx, dz)) };
}
const aimAt = (sim, index, target) => aimFrom(eyeOf(sim, index), target);
const street = (x, z) => streetElevationAt(x, z);

const totals = { nan_or_inf_events: 0, tunneling_events: 0, camera_underworld_events: 0, unstuck_events: 0, debris_speed_guard_events: 0, ticks: 0 };
function absorb(sim) {
  const telemetry = sim.telemetry();
  totals.nan_or_inf_events += telemetry.nan_or_inf_events;
  totals.tunneling_events += telemetry.tunneling_events;
  totals.camera_underworld_events += telemetry.camera_underworld_events;
  totals.unstuck_events += telemetry.unstuck_events;
  totals.debris_speed_guard_events += telemetry.debris_speed_guard_events;
  totals.ticks += telemetry.tick;
  return telemetry;
}

async function createSim(seed, mode, extra = {}) {
  return V4Simulation.create({ seed, mode, autoBegin: true, botsEnabled: false, ...extra });
}

function goLive(sim, perTick = () => []) {
  for (let guard = 0; guard < 2000 && sim.match.phase !== 'live'; guard++) sim.step(perTick());
  if (sim.match.phase !== 'live') throw new Error(`never reached live (phase ${sim.match.phase})`);
}

/** Step with a per-tick input function until `done` or the tick budget runs out. Returns ticks used. */
function runUntil(sim, ticks, perTick, done = () => false) {
  for (let index = 0; index < ticks; index++) {
    sim.step(perTick(index));
    if (done(index)) return index + 1;
  }
  return ticks;
}

const results = [];
function check(seed, id, name, pass, metrics) {
  results.push({ seed, id, name, pass: Boolean(pass), metrics });
  const mark = pass ? 'PASS' : 'FAIL';
  console.log(`[seed ${seed}] (${id}) ${mark} ${name} ${JSON.stringify(metrics)}`);
}

// ------------------------------------------------------------------ (a) replay determinism
/** Recorded human input for tick t: a pure function of the tick, like a replay file. */
function recordedInput(tick) {
  const t = tick - 300; // live starts after 2 s picker + 3 s countdown
  if (t < 0) return input({ yaw: 0.05 * Math.sin(tick / 30), pitch: -0.05 });
  const phase = Math.floor(t / 150) % 6;
  const yaw = phase === 3 ? -1.25 : phase === 4 ? 1.2 : 0.18 * Math.sin(t / 47);
  return input({
    moveForward: phase === 5 ? 0.4 : 1,
    moveRight: Math.sin(t / 23) > 0.7 ? 1 : Math.sin(t / 23) < -0.7 ? -1 : 0,
    yaw,
    pitch: phase === 3 || phase === 4 ? 0.35 : -0.32,
    sprint: true,
    crouch: t % 90 >= 20 && t % 90 < 70,
    jump: t % 90 === 40 || t % 90 === 41 || t % 37 === 0,
    fire: phase <= 2 ? t % 50 < 3 : phase === 5,
    grapple: (phase === 3 || phase === 4) && t % 150 >= 10 && t % 150 < 100,
    // Taps throw C4; the longer hold detonates.
    breachCharge: t % 211 < 3 || (t % 331 >= 100 && t % 331 < 130),
    reload: t % 257 === 0,
    selectSlot: t % 600 === 450 ? 'secondary' : t % 600 === 520 ? 'primary' : null,
  });
}

const CHECKPOINT_INTERVAL = 100;
const CHECKPOINTS = 15;
const REPLAY_TICKS = CHECKPOINT_INTERVAL * CHECKPOINTS;

async function replayRun(seed, cadenceHz) {
  const sim = await createSim(seed, '1v1', { botsEnabled: true });
  sim.setLoadout(0, { primary: 'rocket_launcher', secondary: 'portal_projector' });
  const hashes = [];
  const provider = (tick) => {
    if (tick - 1 > 0 && (tick - 1) % CHECKPOINT_INTERVAL === 0) hashes.push(sim.stateHash());
    return [recordedInput(tick)];
  };
  if (cadenceHz === 0) {
    for (let tick = 1; tick <= REPLAY_TICKS + 1; tick++) sim.step(provider(tick));
  } else {
    const frame = 1 / cadenceHz;
    let snapshots = 0;
    while (sim.tick < REPLAY_TICKS + 1) {
      sim.advance(frame, provider);
      // Render-side reads every frame must not perturb the simulation.
      const snapshot = sim.snapshot();
      snapshots += snapshot.players.length;
      if (sim.tick % 120 === 0) sim.hud(0, { fps: cadenceHz, frameMs: 1000 / cadenceHz, backend: 'webgpu' });
    }
  }
  const telemetry = absorb(sim);
  const summary = { hashes: hashes.slice(0, CHECKPOINTS), telemetry, scores: [...sim.match.scores], phase: sim.match.phase };
  sim.dispose();
  return summary;
}

async function checkReplay(seed) {
  const reference = await replayRun(seed, 0);
  const cadences = [60, 120, 144, 240];
  const runs = [];
  for (const hz of cadences) runs.push({ hz, ...(await replayRun(seed, hz)) });
  let identical = 0;
  for (let index = 0; index < CHECKPOINTS; index++) {
    if (runs.every((run) => run.hashes[index] === reference.hashes[index])) identical++;
  }
  const t = reference.telemetry;
  check(seed, 'a', 'bit-identical fixed-60Hz replay across 60/120/144/240 Hz', identical === CHECKPOINTS && reference.hashes.length === CHECKPOINTS, {
    identicalCheckpoints: `${identical}/${CHECKPOINTS}`,
    finalHash: reference.hashes[CHECKPOINTS - 1],
    ticks: REPLAY_TICKS,
    voxelsRemoved: t.voxels_removed_total,
    islandsDetached: t.islands_detached,
    explosions: t.explosions,
    craters: t.craters,
    scores: reference.scores,
  });
}

// ------------------------------------------------------------------ (b) slide-hop
async function checkSlideHop(seed) {
  const startZ = 64,
    endZ = 31,
    x = -7.2;
  const run = async (slideHop) => {
    const sim = await createSim(seed, 'solo');
    goLive(sim);
    sim.placePlayer(0, [x, street(x, startZ) + 0.02, startZ], 0, [0, 0, -APEX_TUNING.sprintSpeed]);
    const mover = sim.players[0].mover;
    let peak = 0,
      hops = 0,
      slideTicks = 0,
      maxFov = 0,
      minEye = 9,
      ticks = 0;
    const speeds = [];
    for (; ticks < 600 && mover.position[2] > endZ; ticks++) {
      const sliding = mover.sliding;
      slideTicks = sliding ? slideTicks + 1 : 0;
      const wantsJump = slideHop && sliding && slideTicks >= 14;
      sim.step([input({ moveForward: 1, sprint: true, yaw: 0, crouch: slideHop && ticks >= 3, jump: wantsJump })]);
      if (sim.players[0].mover.report.slideHop) hops++;
      const speed = hypot2(mover.velocity);
      speeds.push(speed);
      peak = Math.max(peak, speed);
      maxFov = Math.max(maxFov, mover.visor.fovBoostDeg);
      if (mover.sliding) minEye = Math.min(minEye, mover.eyeHeight);
    }
    const tail = speeds.slice(Math.floor(speeds.length * 0.5));
    const mean = tail.reduce((sum, value) => sum + value, 0) / Math.max(1, tail.length);
    absorb(sim);
    sim.dispose();
    return { peak, mean, hops, ticks, maxFov, minEye, slides: mover.stats.slides };
  };
  const sprint = await run(false);
  const hop = await run(true);
  const grade = streetSlopeAt(x, (startZ + endZ) / 2).gradePercent;
  const ratio = hop.peak / APEX_TUNING.sprintSpeed;
  check(seed, 'b', 'downhill slide-hop speed > 1.4x sprint on 18% grade', ratio > 1.4 && hop.hops >= 2, {
    gradePercent: round(grade, 1),
    sprintSpeedMps: APEX_TUNING.sprintSpeed,
    sprintOnlyPeakMps: round(sprint.peak, 2),
    slideHopPeakMps: round(hop.peak, 2),
    slideHopMeanSecondHalfMps: round(hop.mean, 2),
    peakOverSprint: round(ratio, 3),
    meanOverSprint: round(hop.mean / APEX_TUNING.sprintSpeed, 3),
    slideHops: hop.hops,
    slides: hop.slides,
    fovBoostMaxDeg: round(hop.maxFov, 2),
    slideEyeHeightM: round(hop.minEye, 2),
  });
}

// ------------------------------------------------------------------ (c) wall-run and wall kick
async function checkWallMoves(seed) {
  const sim = await createSim(seed, 'solo');
  goLive(sim);
  // Wall-run along the east Painted Ladies (front walls at x = 11.6) above the door line.
  const runZ = 65.4;
  const yBase = 19.2;
  sim.placePlayer(0, [11.12, yBase + 2.7, runZ], 0, [0, 1.5, -7.6]);
  let mover = sim.players[0].mover;
  let wallrunTicks = 0,
    maxRoll = 0,
    state = '',
    jumpVelocity = null,
    preJump = null;
  for (let tick = 0; tick < 90; tick++) {
    const jump = wallrunTicks >= 30 && !jumpVelocity;
    if (jump) preJump = [...mover.velocity];
    sim.step([input({ moveForward: 1, sprint: true, yaw: 0, jump })]);
    if (mover.wallrunActive) {
      wallrunTicks++;
      state = mover.state;
      maxRoll = Math.max(maxRoll, Math.abs(mover.visor.rollDeg));
    }
    if (mover.report.wallJumped) jumpVelocity = [...mover.velocity];
  }
  const wallJumpImpulse = jumpVelocity && preJump ? [jumpVelocity[0] - preJump[0], jumpVelocity[1] - preJump[1], jumpVelocity[2] - preJump[2]] : null;

  // Perpendicular wall kick into house front at z = 39.4 (clear of the door at 41.4).
  const kickZ = 39.4,
    kickBase = 15.4;
  sim.placePlayer(0, [10.2, kickBase + 2.8, kickZ], -Math.PI / 2, [6.2, 1.0, 0]);
  mover = sim.players[0].mover;
  let contactTick = -1,
    kicked = null,
    approach = null;
  for (let tick = 0; tick < 40 && !kicked; tick++) {
    const jump = contactTick >= 0 && tick === contactTick + 2;
    sim.step([input({ yaw: -Math.PI / 2, jump })]);
    if (contactTick < 0 && mover.wallContactTimer > 0) {
      contactTick = tick;
      approach = [...mover.wallContactVelocity];
    }
    if (mover.report.wallKicked) kicked = [...mover.velocity];
  }
  const kickImpulse = kicked && approach ? [kicked[0] - approach[0], kicked[1] - approach[1], kicked[2] - approach[2]] : null;
  absorb(sim);
  sim.dispose();
  check(seed, 'c', 'wall-run with roll tilt, wall jump and wall-kick impulses', wallrunTicks >= 20 && maxRoll > 3 && wallJumpImpulse && wallJumpImpulse[0] < -4 && kickImpulse && kicked[0] < -4 && kicked[1] > 5, {
    wallrunTicks,
    wallrunSec: round(wallrunTicks / 60, 2),
    wallrunState: state,
    rollDegMax: round(maxRoll, 2),
    wallJumpDeltaV: wallJumpImpulse?.map((value) => round(value, 2)) ?? null,
    wallKickApproachV: approach?.map((value) => round(value, 2)) ?? null,
    wallKickExitV: kicked?.map((value) => round(value, 2)) ?? null,
    wallKickDeltaV: kickImpulse?.map((value) => round(value, 2)) ?? null,
  });
}

// ------------------------------------------------------------------ (d) grapple
async function checkGrapple(seed) {
  const sim = await createSim(seed, 'solo');
  goLive(sim);
  const startZ = 40,
    startX = -4;
  sim.placePlayer(0, [startX, street(startX, startZ) + 0.02, startZ], 0, [0, 0, -7]);
  const anchorTarget = [11.7, 24, 16];
  const mover = sim.players[0].mover;
  const grapple = mover.grapple;
  let aim = aimAt(sim, 0, anchorTarget);
  let latchedTick = -1,
    endedTick = -1,
    peakSpeed = 0,
    maxRadialExcess = 0,
    swingEnd = null;
  const path = [];
  // Hold right mouse for 4 s total: latch, swing, rope ends, keep holding (no re-latch allowed).
  for (let tick = 0; tick < 240; tick++) {
    sim.step([input({ yaw: aim.yaw, pitch: aim.pitch, grapple: true, moveForward: 1 })]);
    if (grapple.active && latchedTick < 0) latchedTick = tick;
    if (grapple.active) {
      peakSpeed = Math.max(peakSpeed, Math.hypot(...mover.velocity));
      const center = [mover.position[0], mover.position[1] + 0.9, mover.position[2]];
      const radial = Math.hypot(center[0] - grapple.anchor[0], center[1] - grapple.anchor[1], center[2] - grapple.anchor[2]);
      maxRadialExcess = Math.max(maxRadialExcess, radial - grapple.ropeLength);
      path.push([round(mover.position[0], 2), round(mover.position[2], 2)]);
    }
    if (latchedTick >= 0 && !grapple.active && endedTick < 0) {
      endedTick = tick;
      swingEnd = [...mover.position];
    }
  }
  const swingAnchor = [...grapple.anchor];
  const travel = grapple.maxHorizontalTravel;
  const latchesWhileHeld = grapple.latchCount;
  // Release and press again two ticks later: there is no cooldown.
  runUntil(sim, 2, () => [input({ yaw: aim.yaw, pitch: aim.pitch })]);
  // Same body (no teleport): find any facade in reach from wherever the swing ended and press again.
  let reaim = null;
  for (let step = 0; step < 24; step++) {
    const yaw = (step * Math.PI) / 12;
    for (const pitch of [0.15, 0.35, 0.55, 0.8]) {
      const direction = [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
      const hit = sim.field.raycast(eyeOf(sim, 0), direction, 34);
      if (!reaim && hit && hit.distance > 6) reaim = { yaw, pitch };
    }
  }
  runUntil(sim, 20, () => [input({ yaw: reaim.yaw, pitch: reaim.pitch, grapple: true })]);
  const latchesAfterRepress = sim.players[0].mover === mover ? grapple.latchCount : -1;
  absorb(sim);
  sim.dispose();
  check(seed, 'd', 'grapple swing > 18 m, no re-latch while held, instant re-latch', travel > 18 && latchesWhileHeld === 1 && latchesAfterRepress === 2, {
    horizontalTravelM: round(travel, 2),
    peakSpeedMps: round(peakSpeed, 2),
    ropeSec: endedTick >= 0 ? round((endedTick - latchedTick) / 60, 2) : null,
    latchesWhileHeld4s: latchesWhileHeld,
    latchesAfterReleaseAndRepress: latchesAfterRepress,
    swingStart: [startX, round(street(startX, startZ), 2), startZ],
    swingEndPosition: swingEnd?.map((value) => round(value, 2)) ?? null,
    ropeOverstretchMaxM: round(maxRadialExcess, 3),
    anchor: swingAnchor.map((value) => round(value, 2)),
  });
}

// ------------------------------------------------------------------ (e) portals
async function checkPortals(seed) {
  const sim = await createSim(seed, 'solo');
  goLive(sim);
  const floor = [-6.6, street(-6.6, 0), 0];
  const floorNormal = streetSlopeAt(floor[0], floor[2]).normal;
  sim.combat.setPortal(0, 0, floor, floorNormal);
  sim.combat.setPortal(0, 1, [11.6, 13.9, 8.6], [-1, 0, 0]);
  sim.placePlayer(0, [floor[0], floor[1] + 3.2, floor[2]], 0, [0, -12, 0]);
  sim.drainEvents();
  let traversal = null,
    speedBefore = 0,
    speedAfter = 0;
  for (let tick = 0; tick < 60 && !traversal; tick++) {
    const before = Math.hypot(...sim.players[0].mover.velocity);
    sim.step([input({ yaw: 0 })]);
    for (const event of sim.drainEvents()) {
      if (event.kind === 'portal_traversal' && event.entity === 'player') {
        traversal = event;
        speedBefore = before;
        speedAfter = Math.hypot(...sim.players[0].mover.velocity);
      }
    }
  }
  // Rocket fired down into the floor ring.
  sim.combat.launchProjectile('rocket', 0, [floor[0], floor[1] + 4, floor[2]], [0, -WEAPON_TUNING.rocket.speed, 0]);
  let rocket = null;
  for (let tick = 0; tick < 20 && !rocket; tick++) {
    sim.step([input({ yaw: 0 })]);
    for (const event of sim.drainEvents()) if (event.kind === 'portal_traversal' && event.entity === 'projectile') rocket = event;
  }
  const exitedAt = sim.players[0].mover.position.map((value) => round(value, 2));
  absorb(sim);
  sim.dispose();
  const playerRatio = traversal ? traversal.speedOut / traversal.speedIn : 0;
  const rocketRatio = rocket ? rocket.speedOut / rocket.speedIn : 0;
  check(seed, 'e', 'Amber Portal exit velocity 1.15x', Math.abs(playerRatio - 1.15) < 1e-9 && Math.abs(rocketRatio - 1.15) < 1e-9, {
    playerSpeedInMps: traversal ? round(traversal.speedIn, 3) : null,
    playerSpeedOutMps: traversal ? round(traversal.speedOut, 3) : null,
    playerRatio: round(playerRatio, 6),
    playerSpeedAfterTickMps: round(speedAfter, 3),
    playerSpeedBeforeTickMps: round(speedBefore, 3),
    rocketSpeedInMps: rocket ? round(rocket.speedIn, 3) : null,
    rocketSpeedOutMps: rocket ? round(rocket.speedOut, 3) : null,
    rocketRatio: round(rocketRatio, 6),
    playerExitPosition: exitedAt,
  });
}

// ------------------------------------------------------------------ (f) traffic
async function checkTraffic(seed) {
  const sim = await createSim(seed, 'solo');
  goLive(sim);
  const parkX = -9.6;
  sim.placePlayer(0, [parkX, street(parkX, 70) + 0.02, 70], 0);
  const start = new Map(sim.traffic.cabs.map((cab) => [cab.id, [...cab.position]]));
  let movingSamples = 0;
  runUntil(sim, 300, () => [input()], () => {
    movingSamples += sim.traffic.movingCabCount;
    return false;
  });
  let cabDistance = 0;
  for (const cab of sim.traffic.cabs) {
    const from = start.get(cab.id);
    if (from) cabDistance += Math.hypot(cab.position[0] - from[0], cab.position[2] - from[2]);
  }
  // Cable car on track 0 climbs from the plaza; drop a mortar shell on its rails ahead of it.
  const car = sim.traffic.cableCars.find((candidate) => candidate.trackIndex === 0);
  const craterZ = car.direction > 0 ? car.z + 22 : car.z - 22;
  const craterX = -1.8;
  // Set down gently: the shell hops in place and bursts on its fuse.
  sim.combat.launchProjectile('mortar_shell', 0, [craterX, street(craterX, craterZ) + 0.3, craterZ], [0, 0, 0]);
  sim.drainEvents();
  let railBroken = 0,
    derailEvent = null,
    bells = 0,
    braking = 0;
  runUntil(sim, 1500, () => [input()], () => {
    for (const event of sim.drainEvents()) {
      if (event.kind === 'rail_broken') railBroken++;
      if (event.kind === 'cable_car_derailed' && event.carIndex === car.index) derailEvent = event;
      if (event.kind === 'cable_car_bell') bells++;
      if (event.kind === 'cybercab_braking') braking++;
    }
    return derailEvent !== null && sim.tick > 0;
  });
  const derailZ = car.position[2];
  runUntil(sim, 90, () => [input()]);
  const after = [...car.position];
  const telemetry = absorb(sim);
  sim.dispose();
  check(seed, 'f', 'Cybercabs drive; cable car derails on rail crater', movingSamples / 300 >= 3 && cabDistance > 50 && railBroken > 0 && derailEvent && car.mode === 'derailed', {
    cabs: telemetry.cybercabs_moving,
    meanMovingCabs: round(movingSamples / 300, 2),
    cabDistance5sM: round(cabDistance, 1),
    craterAt: [craterX, round(craterZ, 1)],
    railSegmentsBroken: telemetry.rail_segments_broken,
    derailCause: derailEvent?.cause ?? null,
    derailTickZ: round(derailZ, 2),
    derailVelocity: derailEvent?.velocity.map((value) => round(value, 2)) ?? null,
    carPosition1_5sLater: after.map((value) => round(value, 2)),
    bellRings: bells,
    cabBrakeEvents: braking,
  });
}

// ------------------------------------------------------------------ (g) physics-first KO match
function destructionMarker(sim) {
  return {
    voxelsRemoved: sim.field.voxelsRemoved,
    craters: sim.craters.craterCount,
    islandsDetached: sim.fracture.islandsDetached,
    rails: sim.fracture.railSegmentsBroken,
    membersFailed: sim.fracture.membersFailed,
  };
}
const nonDecreasing = (a, b) => b.voxelsRemoved >= a.voxelsRemoved && b.craters >= a.craters && b.islandsDetached >= a.islandsDetached && b.membersFailed >= a.membersFailed;

function waitForRound(sim) {
  // Wait out the 2.5 s respawn and then spawn protection before the next duel.
  for (let guard = 0; guard < 400 && !sim.players.every((player) => player.alive); guard++) sim.step([input()]);
  runUntil(sim, 100, () => [input()]);
}

function collectKos(sim, sink) {
  for (const event of sim.drainEvents()) if (event.kind === 'ko') sink.push(event);
}

/** Drives one full 1v1 to 5 KOs using real weapons. Returns per-KO evidence. */
function playKoMatch(sim) {
  const kos = [];
  const markers = [];
  const P = 0,
    RIVAL = 1;
  for (let guard = 0; guard < 300 && sim.match.phase === 'flythrough_start'; guard++) sim.step([input()]);
  let pickerSkippedToCountdown = null;
  if (sim.match.phase === 'loadout_pick') {
    for (const weapon of ['rocket_launcher', 'kinetic_carbine']) sim.pickLoadout(P, weapon);
    pickerSkippedToCountdown = sim.match.phase === 'countdown';
  } else sim.setLoadout(P, { primary: 'rocket_launcher', secondary: 'kinetic_carbine' });
  goLive(sim);
  sim.drainEvents();
  const kill = (ticks, perTick, count) =>
    runUntil(sim, ticks, perTick, () => {
      collectKos(sim, kos);
      return kos.length >= count;
    });
  /** Fire one rocket at the rival's chest, then coast. */
  const rocketShot = (ticks, count) => {
    const a = aimAt(sim, P, chestOf(sim, RIVAL));
    kill(ticks, (i) => [input({ yaw: a.yaw, pitch: a.pitch, fire: i === 0 })], count);
  };

  // Opening demolition: a sticky charge on a Painted Lady front wall, detonated by holding G.
  const c4Z = 31.6;
  sim.placePlayer(P, [7.0, street(7, c4Z) + 0.02, c4Z], -Math.PI / 2);
  sim.placePlayer(RIVAL, [-9.6, street(-9.6, 75) + 0.02, 75], 0);
  const wall = aimAt(sim, P, [11.6, street(11.6, c4Z) + 2.4, c4Z]);
  runUntil(sim, 70, (i) => [input({ yaw: wall.yaw, pitch: wall.pitch, breachCharge: i === 0 })]);
  runUntil(sim, 30, () => [input({ yaw: wall.yaw, pitch: wall.pitch, breachCharge: true })]);
  runUntil(sim, 60, () => [input({ yaw: wall.yaw, pitch: wall.pitch })]);
  collectKos(sim, kos);
  markers.push({ at: 'after_c4', ...destructionMarker(sim) });

  // KO 1: HP depletion with the carbine.
  sim.placePlayer(RIVAL, [-10, street(-10, 56) + 0.02, 56], Math.PI);
  sim.placePlayer(P, [-10, street(-10, 70) + 0.02, 70], 0);
  runUntil(sim, 40, () => [input({ selectSlot: 'secondary' })]);
  kill(
    360,
    () => {
      const a = aimAt(sim, P, chestOf(sim, RIVAL));
      return [input({ yaw: a.yaw, pitch: a.pitch, fire: true })];
    },
    1
  );
  markers.push({ at: 'ko1', ...destructionMarker(sim) });
  // [M] while down: a new pair, one click each, no confirm button.
  sim.step([input(), input({ switchLoadout: true })]);
  const quickSwap = sim.players[RIVAL].pickerOpen && sim.pickLoadout(RIVAL, 'frag_mortar') && sim.pickLoadout(RIVAL, 'thermal_cutter') && !sim.players[RIVAL].pickerOpen;
  waitForRound(sim);
  runUntil(sim, 30, (i) => [input({ selectSlot: i === 0 ? 'primary' : null })]);

  // KO 2: a rocket into the back of a rival already flying at a facade -> wall slam.
  const slamZ = 52.4;
  sim.placePlayer(P, [4.4, street(4.4, slamZ) + 0.02, slamZ], -Math.PI / 2);
  sim.placePlayer(RIVAL, [7.8, street(7.8, slamZ) + 0.9, slamZ], Math.PI / 2, [8, 1, 0]);
  rocketShot(90, 2);
  markers.push({ at: 'ko2', ...destructionMarker(sim) });
  waitForRound(sim);

  // KO 3: a rocket knocks the rival off the Embarcadero promenade into the bay.
  sim.placePlayer(RIVAL, [-10, street(-10, -97.2) + 0.02, -97.2], Math.PI);
  sim.placePlayer(P, [-10, street(-10, -93) + 0.02, -93], 0);
  rocketShot(240, 3);
  markers.push({ at: 'ko3', ...destructionMarker(sim) });
  waitForRound(sim);

  // KO 4: a true mid-air direct hit.
  sim.placePlayer(P, [-10, street(-10, 70) + 0.02, 70], 0);
  sim.placePlayer(RIVAL, [-10, street(-10, 58) + 7, 58], Math.PI);
  runUntil(sim, 15, () => [input()]);
  {
    const rival = sim.players[RIVAL].mover;
    const lead = 12 / WEAPON_TUNING.rocket.speed;
    const a = aimAt(sim, P, [rival.position[0], rival.position[1] + 0.9 + rival.velocity[1] * lead - 0.5 * APEX_TUNING.gravity * lead * lead, rival.position[2]]);
    kill(60, (i) => [input({ yaw: a.yaw, pitch: a.pitch, fire: i === 0 })], 4);
  }
  markers.push({ at: 'ko4', ...destructionMarker(sim) });
  waitForRound(sim);

  // KO 5: the Gravity Sling lifts a driving Cybercab and hurls it.
  // Wait for a cab driving the Painted Ladies block, stand at the curb (clear of the facades, which
  // would snag a 3.6 m body) with the rival 10 m downhill, hold until it settles, then release.
  sim.setLoadout(P, { primary: 'gravity_sling', secondary: 'rocket_launcher' });
  const onBlock = (cab) => cab.mode === 'driving' && cab.position[2] > 0 && cab.position[2] < 56;
  runUntil(sim, 900, () => [input()], () => sim.traffic.cabs.some(onBlock));
  const cab = sim.traffic.cabs.find(onBlock) ?? null;
  let slingGrab = false;
  if (cab) {
    const side = Math.sign(cab.position[0]) || 1;
    const zc = cab.position[2] - 4;
    sim.placePlayer(P, [side * 7.8, street(side * 7.8, zc) + 0.02, zc], 0);
    sim.placePlayer(RIVAL, [side * 7.8, street(side * 7.8, zc - 10) + 0.02, zc - 10], Math.PI);
    let settledTicks = 0;
    kill(
      300,
      (i) => {
        const player = sim.players[P];
        if (!player.sling?.target || player.sling.liftTicks > 0) {
          if (!slingGrab) {
            const a = aimAt(sim, P, [cab.position[0], cab.position[1] + 0.8, cab.position[2]]);
            return [input({ yaw: a.yaw, pitch: a.pitch, fire: i > 20 })];
          }
          return [input()];
        }
        slingGrab = true;
        const speed = Math.hypot(cab.velocity[0], cab.velocity[1], cab.velocity[2]);
        settledTicks = speed < 3 ? settledTicks + 1 : 0;
        const target = chestOf(sim, RIVAL);
        const flight = Math.hypot(target[0] - cab.position[0], target[2] - cab.position[2]) / WEAPON_TUNING.sling.classes.cybercab.throwSpeed;
        const a = aimAt(sim, P, [target[0], target[1] + 0.5 * 9.81 * flight * flight, target[2]]);
        return [input({ yaw: a.yaw, pitch: a.pitch, fire: settledTicks < 8 })];
      },
      5
    );
  }
  runUntil(sim, 5, () => [input()]);
  collectKos(sim, kos);
  markers.push({ at: 'ko5', ...destructionMarker(sim) });
  return { kos, markers, pickerSkippedToCountdown, quickSwap, slingGrab };
}

async function checkKoMatch(seed) {
  const sim = await createSim(seed, '1v1');
  const { kos, markers, pickerSkippedToCountdown, quickSwap, slingGrab } = playKoMatch(sim);
  const causes = kos.map((ko) => ko.cause);
  const killers = kos.map((ko) => ko.killer);
  const persistent = markers.every((marker, index) => index === 0 || nonDecreasing(markers[index - 1], marker));
  const ended = sim.match.phase === 'match_end' && sim.match.scores[0] === 5 && sim.match.winnerTeam === 0;
  const loadoutBefore = { ...sim.players[0].loadout };
  const hudEnd = sim.hud(0);
  // Rematch: clean pristine reset, last kit kept.
  sim.requestRematch(0);
  sim.step([input()]);
  const reset = destructionMarker(sim);
  const pristine = reset.voxelsRemoved === 0 && reset.craters === 0 && sim.fracture.islands.length === 0 && reset.rails === 0 && sim.field.materializedChunkCount === 0;
  const kitKept = JSON.stringify(sim.players[0].loadout) === JSON.stringify(loadoutBefore) && sim.match.phase === 'countdown';
  absorb(sim);
  const killFeed = hudEnd.killFeed.map((entry) => `${entry.killer}>${entry.victim}:${entry.cause}`);
  sim.dispose();
  const required = ['ELIMINATION', 'WALL_SLAM', 'BAY_DUNK', 'AIRSHOT', 'CYBERCAB_CRUSH'];
  const allCauses = required.every((cause) => causes.includes(cause));
  check(seed, 'g', 'KOs of five causes end a 1v1 at 5 KOs; destruction persists; rematch resets clean', ended && allCauses && persistent && pristine && kitKept && quickSwap && pickerSkippedToCountdown && killers.every((killer) => killer === 0), {
    koCauses: causes,
    killers,
    finalScore: hudEnd.scoreSelf + '-' + hudEnd.scoreEnemy,
    winner: hudEnd.winnerLabel,
    destructionPerKo: markers,
    destructionNeverReset: persistent,
    pickerTwoClicksNoConfirm: pickerSkippedToCountdown,
    quickSwapWhileDown: quickSwap,
    slingGrabbedCab: slingGrab,
    rematchPristine: pristine,
    rematchKitKept: kitKept,
    killFeed,
  });
}

// ------------------------------------------------------------------ (i) heap growth
async function checkHeap(seed) {
  const session = new Session();
  session.connect();
  const collect = async () => {
    for (let pass = 0; pass < 3; pass++) await session.post('HeapProfiler.collectGarbage');
    return process.memoryUsage().heapUsed;
  };
  const sim = await createSim(seed, '1v1');
  const samples = [];
  const outcomes = [];
  for (let match = 0; match < 4; match++) {
    const { kos } = playKoMatch(sim);
    outcomes.push(`${sim.match.scores[0]}-${sim.match.scores[1]}:${kos.length}`);
    sim.requestRematch(0);
    sim.step([input()]);
    sim.drainEvents();
    samples.push(await collect());
  }
  absorb(sim);
  sim.dispose();
  session.disconnect();
  // Sample 0 is after the first reset (warm caches); growth is measured over the next 3 resets.
  const growth = samples[3] - samples[0];
  check(seed, 'i', 'heap growth < 1 MB across 3 full match resets', growth < 1024 * 1024 && outcomes.every((outcome) => outcome.startsWith('5-')), {
    heapAfterResetMB: samples.map((value) => round(value / 1048576, 3)),
    growthKB: round(growth / 1024, 1),
    matchOutcomes: outcomes,
    mapResets: 4,
  });
}

// ------------------------------------------------------------------ main
const started = performance.now();
for (const seed of SEEDS) {
  const seedTotals = { ...totals };
  const only = args.only ? new Set(args.only.split(',')) : null;
  const steps = [
    ['a', checkReplay],
    ['b', checkSlideHop],
    ['c', checkWallMoves],
    ['d', checkGrapple],
    ['e', checkPortals],
    ['f', checkTraffic],
    ['g', checkKoMatch],
    ['i', checkHeap],
  ];
  for (const [id, run] of steps) if (!only || only.has(id)) await run(seed);
  const delta = Object.fromEntries(Object.keys(totals).map((key) => [key, totals[key] - seedTotals[key]]));
  check(seed, 'h', 'zero NaN/Inf, tunneling and underworld events', delta.nan_or_inf_events === 0 && delta.tunneling_events === 0 && delta.camera_underworld_events === 0, delta);
}
const failed = results.filter((result) => !result.pass);
const summary = {
  seeds: SEEDS,
  passed: results.length - failed.length,
  total: results.length,
  failed: failed.map((result) => `${result.seed}:${result.id}`),
  seconds: round((performance.now() - started) / 1000, 1),
  results,
};
if (args.json) writeFileSync(args.json, JSON.stringify(summary, null, 2));
console.log(`\n${summary.passed}/${summary.total} checks passed in ${summary.seconds}s${failed.length ? ` (failed: ${summary.failed.join(', ')})` : ''}`);
process.exit(failed.length ? 1 : 0);
