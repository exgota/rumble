import { bootLoader } from './bootLoader';
import { pointerCaptureDisabled } from '../../shared/pointer_lock';

const stage = document.getElementById('stage')!;
const progress = bootLoader(stage);
const query = new URLSearchParams(location.search);
const verification = query.has('verify');
/** Test browsers never take the real mouse. */
const automation = verification || navigator.webdriver;
const style = query.get('dummy') === 'voxel' ? 'voxel' : 'smooth';
const nextFrame = () => new Promise(requestAnimationFrame);
/** Demo stand-in for matchmaking. Long enough to show the ten second fallback first. */
const demoQueueSeconds = Number(query.get('pop') ?? 14);

async function start() {
  const [THREE, { LobbyChoreography, menuFieldOfView }, { lobbyShell }, { streetChunks, createStreetLighting }, { createMatchFlow }, drawer, rigged] =
    await Promise.all([
      import('three'),
      import('./lobbyChoreography'),
      import('./lobbyShell'),
      import('./showcaseStreet'),
      import('./matchFlow'),
      import('../v4_hud/settingsOverlay'),
      import('../../character/v4/riggedModel'),
    ]);
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: verification });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  stage.prepend(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(37, innerWidth / innerHeight, 0.04, 180);
  const lighting = createStreetLighting(scene);

  const modelUrl = query.get('model') ?? rigged.bundledModelUrl;
  let flow: ReturnType<typeof createMatchFlow>;
  let shell: ReturnType<typeof lobbyShell>;
  const lobby = new LobbyChoreography(camera, {}, { style, modelUrl });
  const { showcaseVehicles } = await import('./lobbyVehicles');
  const vehicles = showcaseVehicles(lobby.propAsset);
  lobby.cab.add(vehicles.cab);
  lobby.cableCar.add(vehicles.cableCar);
  lobby.ghost.add(vehicles.ghost);
  lobby.prop.add(vehicles.prop);
  scene.add(lobby.scene);

  const overlay = drawer.settingsOverlay(stage, {
    onChange: apply,
    onLeave: leave,
    onClose: () => flow && cursor(flow.phase === 'picking' || flow.phase === 'over'),
  });

  function apply() {
    const settings = overlay.settings();
    const horizontal = THREE.MathUtils.degToRad(settings.fieldOfView) / 2;
    lobby.gameplayFieldOfView = THREE.MathUtils.radToDeg(2 * Math.atan((Math.tan(horizontal) * 9) / 16));
    lobby.reducedMotion = settings.reducedMotion;
    const tier = { low: [0.75, 0], medium: [1, 1024], high: [1.5, 2048], ultra: [2, 4096] }[settings.graphics];
    renderer.setPixelRatio(Math.min(devicePixelRatio, tier[0]));
    lighting.setShadows(tier[1]);
    lighting.setWeather(settings.weather);
    resize();
  }

  function resize() {
    camera.aspect = innerWidth / innerHeight;
    lobby.lobbyFieldOfView = menuFieldOfView(camera.aspect);
    camera.fov = lobby.arrived ? lobby.gameplayFieldOfView : lobby.lobbyFieldOfView;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight, false);
  }
  window.addEventListener('resize', () => {
    resize();
    flow?.render();
  });

  /** Menus need the pointer. Live play captures it for mouse look. */
  function cursor(needed: boolean) {
    if (automation) return;
    if (needed) document.exitPointerLock();
    else if (!document.pointerLockElement && !pointerCaptureDisabled()) renderer.domElement.requestPointerLock()?.catch?.(() => {});
  }

  function leave() {
    flow.reset();
    lobby.reset();
    shell.reset();
    cursor(true);
  }

  const chunks = streetChunks(scene);
  for (const [index, build] of chunks.entries()) {
    await build();
    progress((index + 1) / (chunks.length + 2), `CHUNKS ${index + 1} / ${chunks.length}`);
    if (verification && index === 21) {
      await new Promise<void>((resolve) => Object.assign(window, { resumeBoot: resolve }));
    }
    await nextFrame();
  }
  apply();
  await renderer.compileAsync(scene, camera);
  progress((chunks.length + 1) / (chunks.length + 2), 'SHADERS');
  await nextFrame();

  let pendingMatch: (() => void) | undefined;
  let queuedSeconds = 0;
  shell = lobbyShell(
    stage,
    {
      onPlay: () => cursor(false),
      onQueue(_mode, _signal, found) {
        pendingMatch = found;
        queuedSeconds = 0;
        lobby.queue(true);
      },
      onCancel() {
        pendingMatch = undefined;
        lobby.queue(false);
        cursor(true);
      },
      onMatch(match) {
        pendingMatch = undefined;
        flow.begin(match);
        lobby.matchFound();
      },
      onControls: () => overlay.open('controls'),
      onSettings: () => overlay.open('settings'),
    },
    verification ? () => 0 : undefined,
  );
  flow = createMatchFlow({
    stage,
    renderer,
    scene,
    camera,
    lobby,
    style,
    automation,
    settings: overlay.settings,
    onLive: () => shell.firstPerson(),
    onPerformed: (action) => shell.performed(action),
    onLeave: leave,
    onCursor: cursor,
  });
  // The drawer layer must sit above every screen opened after it.
  stage.append(stage.querySelector('.rumble-drawer')!);

  function frame(seconds: number) {
    if (pendingMatch && !automation && (queuedSeconds += seconds) >= demoQueueSeconds) pendingMatch();
    flow.tick(seconds);
    vehicles.ghost.material.opacity = lobby.ghostOpacity;
    shell.hints(flow.phase === 'live' && !overlay.isOpen);
    flow.render();
  }
  frame(0);
  progress(1);

  window.addEventListener('keydown', (event) => {
    if (event.code === 'Escape') {
      if (overlay.isOpen) overlay.close();
      else if (!shell.escape()) {
        flow.releaseAll();
        cursor(true);
        overlay.open('settings', flow.phase !== 'lobby');
      }
      return;
    }
    if (event.key === '?') return overlay.open('controls', flow.phase !== 'lobby');
    if (!overlay.isOpen) flow.keyDown(event.code, event.repeat);
  });
  window.addEventListener('keyup', (event) => flow.keyUp(event.code));
  window.addEventListener('blur', () => flow.releaseAll());
  renderer.domElement.addEventListener('contextmenu', (event) => event.preventDefault());
  renderer.domElement.addEventListener('pointerdown', (event) => {
    if (flow.phase !== 'live') return;
    if (!automation && !pointerCaptureDisabled() && document.pointerLockElement !== renderer.domElement) return cursor(false);
    flow.pointerDown(event.button);
  });
  window.addEventListener('pointerup', (event) => flow.pointerUp(event.button));
  window.addEventListener('mousemove', (event) => {
    if (document.pointerLockElement === renderer.domElement) flow.look(event.movementX, event.movementY);
  });
  window.addEventListener('wheel', (event) => !overlay.isOpen && flow.wheel(event.deltaY), { passive: true });
  // Losing mouse capture releases every held button and offers the menu.
  document.addEventListener('pointerlockchange', () => {
    if (document.pointerLockElement || flow.phase !== 'live') return;
    flow.releaseAll();
    overlay.open('settings', true);
  });

  if (verification) {
    // Deterministic inspection clock. No browser pointer lock, audio context or network match.
    const render = (seconds: number) => {
      stage.querySelector<HTMLElement>('.rumble-lobby')!.style.display = '';
      frame(seconds);
    };
    Object.assign(window, {
      inspectLobby: {
        render,
        elapsed: (seconds: number) => shell.tick(1000 * seconds),
        found: () => pendingMatch?.(),
        ghost: () => lobby.startGhostPass(),
        state: () => ({
          motion: lobby.actor.motion,
          time: lobby.actor.time,
          spawned: lobby.arrived,
          ghost: lobby.ghost.visible,
          opacity: lobby.ghostOpacity,
          eye: camera.position.toArray(),
          look: camera.getWorldDirection(new THREE.Vector3()).toArray(),
          fieldOfView: camera.fov,
          visible: lobby.actor.body.root.visible,
          arm: lobby.actor.body.limbs[0].elbow.rotation.x,
          rigged: lobby.actor.rigged,
        }),
        async studio(pose: 'pair' | 'closeup' | 'sprint' | 'knockout') {
          const { renderStudio } = await import('./showcaseStudio');
          // The turntable is a character capture, so the menu steps out of frame.
          stage.querySelector<HTMLElement>('.rumble-lobby')!.style.display = 'none';
          renderStudio(renderer, pose, style);
        },
        createCamera: () => camera.clone(),
      },
      inspectMatch: {
        flow,
        state: flow.state,
        settings: overlay.settings,
        render: () => flow.render(),
      },
    });
    return;
  }
  let last = performance.now();
  renderer.setAnimationLoop((now) => {
    shell.tick(now);
    frame(Math.max(0, Math.min(0.1, (now - last) / 1000)));
    last = now;
  });
}

start().catch((error) => {
  console.error(error);
  progress(0, 'LOAD FAILED · RELOAD');
});
