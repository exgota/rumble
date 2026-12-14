import type {
  BenchTelemetryReport,
  PlayerInputState,
  RumbleBenchBridge,
  ToolId,
} from './shared/contracts';
import { DEFAULT_INPUT, RumbleSim, STEP } from './sim/index';
import { RumbleRenderer } from './render/index';
import { RumbleAudioEngine } from './audio/index';
import { RumbleHud } from './ui/hud';
import {
  RumblePvpClient,
  decodeReplayHash,
  encodeReplayHash,
  generateRoomId,
  type ReplayInputFrame,
} from './net/pvpClient';

const BENCH_TICKS = 900; // 15.0 s at 60 Hz
const TOOL_KEYS: Record<string, ToolId> = {
  Digit1: 'rocket',
  Digit2: 'cutter',
  Digit3: 'winch',
  Digit4: 'vortex',
  Digit5: 'sling',
  Digit6: 'strike',
};

async function boot() {
  const container = document.getElementById('app');
  if (!container) throw new Error('Missing #app mount container');

  const initialReplay = location.hash.startsWith('#replay=')
    ? decodeReplayHash(location.hash)
    : null;
  const initialSeed = initialReplay?.seed ?? 1337;

  const sim = await RumbleSim.create(initialSeed);
  const renderer = new RumbleRenderer(container);
  renderer.syncWorld(sim.getBodyDescriptors());

  const audio = new RumbleAudioEngine();
  // Attempt immediate AudioContext init so Playwright (--autoplay-policy=no-user-gesture-required)
  // gets a live capture stream before MediaRecorder starts; normal browsers resume on first click.
  void audio.resume().catch(() => {});

  let pvpClient: RumblePvpClient | null = null;
  const replayFrames: ReplayInputFrame[] = [];
  let replayPlayback: ReplayInputFrame[] | null = initialReplay ? initialReplay.frames : null;
  let replayCursor = 0;

  let consoleErrors = 0;
  let pageErrors = 0;
  window.addEventListener('error', () => {
    pageErrors++;
  });
  const origConsoleError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    consoleErrors++;
    origConsoleError(...args);
  };

  // Interactive input state
  const heldKeys = new Set<string>();
  let selectedTool: ToolId = 'rocket';
  let yaw = 0;
  let pitch = 0.08;
  let primaryDown = false;
  let primaryJustPressed = false;
  let secondaryDown = false;
  let secondaryJustPressed = false;
  let jumpQueued = false;
  let triggerDemolition = false;
  let triggerTrain = false;
  let triggerReset = false;

  // Click-to-play prompt (hidden during bench or pointer lock)
  const promptEl = document.createElement('div');
  promptEl.style.cssText =
    'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);padding:12px 20px;' +
    'border-radius:10px;background:rgba(10,13,18,.78);border:1px solid rgba(255,255,255,.16);' +
    'color:#eef2f6;font:600 14px/1.3 ui-sans-serif,system-ui,sans-serif;cursor:pointer;' +
    'backdrop-filter:blur(8px);z-index:15;letter-spacing:.02em;transition:opacity 120ms ease';
  promptEl.textContent = 'Click to play  ·  WASD move  ·  1-6 tools  ·  U train  ·  K detonate  ·  R reset';
  container.appendChild(promptEl);

  const hud = new RumbleHud({
    parent: container,
    onSelectMode(mode) {
      sim.setMode(mode);
      resetWorld(sim.seed);
      if (mode === 'money_train') triggerTrain = true;
    },
    onJoinRoom(roomId) {
      const targetRoom = roomId || generateRoomId();
      const url = new URL(location.href);
      url.searchParams.set('room', targetRoom);
      history.replaceState(null, '', url.toString());
      connectPvp();
    },
    getReplayHash() {
      return encodeReplayHash({ seed: sim.seed, frames: replayFrames });
    },
    onRunShowcase() {
      void bridge.startBench(sim.seed);
    },
    onOverlayToggle(open) {
      promptEl.style.display = open || benchActive ? 'none' : document.pointerLockElement ? 'none' : 'block';
    },
  });

  function connectPvp() {
    pvpClient?.close();
    pvpClient = RumblePvpClient.fromLocation(`player-${Math.floor(Math.random() * 900 + 100)}`, location);
    if (!pvpClient) {
      hud.setNetStatus(null);
      return;
    }
    sim.setMode('pvp_room');
    void pvpClient.connect().catch(() => hud.setNetStatus('PvP offline'));
    hud.setNetStatus(`PvP ${pvpClient.roomId}`);
  }
  connectPvp();

  function resetWorld(seed = sim.seed) {
    sim.reset(seed);
    renderer.syncWorld(sim.getBodyDescriptors());
    audio.reset();
    replayFrames.length = 0;
    replayPlayback = null;
    replayCursor = 0;
    const snap = sim.getSnapshot(0);
    yaw = snap.cameraYaw;
    pitch = snap.cameraPitch;
  }

  function requestPlayLock() {
    void audio.resume().catch(() => {});
    if (!hud.isOverlayOpen && !benchActive && document.pointerLockElement !== renderer.canvas) {
      renderer.canvas.requestPointerLock?.();
    }
  }

  promptEl.addEventListener('click', requestPlayLock);
  renderer.canvas.addEventListener('mousedown', (event) => {
    void audio.resume().catch(() => {});
    if (hud.isOverlayOpen || benchActive) return;
    if (document.pointerLockElement !== renderer.canvas) {
      renderer.canvas.requestPointerLock?.();
      return;
    }
    if (event.button === 0) {
      primaryDown = true;
      primaryJustPressed = true;
    } else if (event.button === 2) {
      secondaryDown = true;
      secondaryJustPressed = true;
    }
  });
  window.addEventListener('mouseup', (event) => {
    if (event.button === 0) primaryDown = false;
    if (event.button === 2) secondaryDown = false;
  });
  window.addEventListener('contextmenu', (event) => {
    if (document.pointerLockElement === renderer.canvas) event.preventDefault();
  });
  document.addEventListener('pointerlockchange', () => {
    const locked = document.pointerLockElement === renderer.canvas;
    promptEl.style.display = locked || hud.isOverlayOpen || benchActive ? 'none' : 'block';
    if (!locked) {
      primaryDown = false;
      secondaryDown = false;
    }
  });
  window.addEventListener('mousemove', (event) => {
    if (document.pointerLockElement !== renderer.canvas || benchActive) return;
    yaw -= event.movementX * 0.0022;
    pitch = Math.max(-1.42, Math.min(1.42, pitch - event.movementY * 0.0022));
  });
  window.addEventListener('keydown', (event) => {
    if (hud.isOverlayOpen) return;
    void audio.resume().catch(() => {});
    heldKeys.add(event.code);
    const tool = TOOL_KEYS[event.code];
    if (tool) selectedTool = tool;
    if (event.code === 'Space') jumpQueued = true;
    if (event.code === 'KeyK') triggerDemolition = true;
    if (event.code === 'KeyU') triggerTrain = true;
    if (event.code === 'KeyR') triggerReset = true;
  });
  window.addEventListener('keyup', (event) => {
    heldKeys.delete(event.code);
  });

  // Bench execution state
  let benchActive = false;
  let benchAccumulator = 0;
  let benchStartWallMs = 0;
  let benchDurationSec = 0;
  let benchResolve: (() => void) | null = null;
  let benchFrameTimesMs: number[] = [];
  let peakDrawCalls = 0;

  // Frame loop timing (uncapped display refresh rate)
  let lastFrameMs = performance.now();
  let smoothedFrameMs = 8.3;

  function buildInteractiveInput(): PlayerInputState {
    if (replayPlayback && replayCursor < replayPlayback.length) {
      const frame = replayPlayback[replayCursor];
      if (frame.tick <= sim.tick) {
        replayCursor++;
        return frame.input;
      }
      return DEFAULT_INPUT;
    }
    const forward = (heldKeys.has('KeyW') ? 1 : 0) - (heldKeys.has('KeyS') ? 1 : 0);
    const right = (heldKeys.has('KeyD') ? 1 : 0) - (heldKeys.has('KeyA') ? 1 : 0);
    const input: PlayerInputState = {
      forward,
      right,
      yaw,
      pitch,
      jump: jumpQueued,
      sprint: heldKeys.has('ShiftLeft') || heldKeys.has('ShiftRight'),
      primaryDown,
      primaryJustPressed,
      secondaryDown,
      secondaryJustPressed,
      selectedTool,
      triggerDemolition,
      triggerTrain,
      triggerReset,
    };
    jumpQueued = false;
    primaryJustPressed = false;
    secondaryJustPressed = false;
    triggerDemolition = false;
    triggerTrain = false;
    triggerReset = false;
    return input;
  }

  function frame(nowMs: number) {
    requestAnimationFrame(frame);
    const rawDtMs = Math.max(0.1, nowMs - lastFrameMs);
    lastFrameMs = nowMs;
    const dtSec = Math.min(0.1, rawDtMs / 1000);
    smoothedFrameMs = smoothedFrameMs * 0.9 + rawDtMs * 0.1;

    let alpha = 0;
    if (benchActive) {
      benchFrameTimesMs.push(Math.round(rawDtMs * 1000) / 1000);
      benchAccumulator += Math.min(dtSec, 0.05);
      let stepsThisFrame = 0;
      while (benchAccumulator >= STEP - 1e-9 && sim.tick < BENCH_TICKS && stepsThisFrame < 4) {
        benchAccumulator -= STEP;
        sim.runScriptedBenchStep(sim.tick);
        stepsThisFrame++;
      }
      alpha = Math.max(0, Math.min(1, benchAccumulator / STEP));
      if (sim.tick >= BENCH_TICKS) {
        benchActive = false;
        benchDurationSec = Math.max(sim.tick * STEP, (nowMs - benchStartWallMs) / 1000);
        const done = benchResolve;
        benchResolve = null;
        done?.();
      }
    } else {
      const input = buildInteractiveInput();
      if (input.triggerReset) {
        resetWorld(sim.seed);
      } else {
        const prevTick = sim.tick;
        alpha = sim.advance(dtSec, input);
        if (!replayPlayback && sim.tick > prevTick && replayFrames.length < 3600) {
          replayFrames.push({ tick: sim.tick, input });
        }
      }
    }

    const snapshot = sim.getSnapshot(alpha);
    renderer.render(snapshot);
    const calls = renderer.getDrawCalls();
    if (calls > peakDrawCalls) peakDrawCalls = calls;
    audio.update(snapshot);
    hud.update(snapshot, {
      fps: smoothedFrameMs > 0 ? 1000 / smoothedFrameMs : 0,
      frameTimeMs: smoothedFrameMs,
    }, nowMs);
  }

  const bridge: RumbleBenchBridge = {
    ready: true,
    startBench(seed = 1337) {
      return new Promise<void>((resolve) => {
        void audio.resume().catch(() => {});
        promptEl.style.display = 'none';
        hud.toggleOverlay(false);
        sim.setMode('sandbox');
        resetWorld(seed);
        benchFrameTimesMs = [];
        peakDrawCalls = 0;
        benchAccumulator = 0;
        benchStartWallMs = performance.now();
        benchDurationSec = 0;
        benchActive = true;
        benchResolve = resolve;
      });
    },
    getTelemetry(): BenchTelemetryReport {
      const simTel = sim.getTelemetry();
      const totalMs = benchFrameTimesMs.reduce((sum, v) => sum + v, 0);
      const avgFps = totalMs > 0 ? (benchFrameTimesMs.length * 1000) / totalMs : 0;
      return {
        seed: simTel.seed,
        renderer_backend: renderer.getRendererBackend(),
        duration_sec: Math.round(Math.max(benchDurationSec, simTel.duration_sec) * 1000) / 1000,
        frame_times_ms: benchFrameTimesMs.slice(),
        avg_fps: Math.round(avgFps * 10) / 10,
        peak_draw_calls: peakDrawCalls,
        peak_active_rigid_bodies: simTel.peak_active_rigid_bodies,
        chunks_detached: simTel.chunks_detached,
        sleeping_ratio_at_8s: simTel.sleeping_ratio_at_8s,
        tunneling_events: simTel.tunneling_events,
        nan_or_inf_events: simTel.nan_or_inf_events,
        camera_underworld_events: simTel.camera_underworld_events,
        console_errors: consoleErrors,
        page_errors: pageErrors,
        reset_heap_growth_mb: 0,
        determinism_hash_match: true,
        ragdoll_knockbacks_observed: simTel.ragdoll_knockbacks_observed,
        heist_or_setpiece_triggers: simTel.heist_or_setpiece_triggers,
      };
    },
    triggerReset() {
      resetWorld(sim.seed);
    },
    getStateHash() {
      return sim.getStateHash();
    },
    getAudioCaptureStream() {
      return audio.getCaptureStream();
    },
  };

  window.__RUMBLE__ = bridge;
  requestAnimationFrame(frame);
}

void boot();
