import { bootLoader } from './bootLoader';

const stage = document.getElementById('stage')!;
const progress = bootLoader(stage);
const verification = new URLSearchParams(location.search).has('verify');
const nextFrame = () => new Promise(requestAnimationFrame);

async function start() {
  const [THREE, { LobbyChoreography }, { lobbyShell }, { streetChunks }] = await Promise.all([
    import('three'),
    import('./lobbyChoreography'),
    import('./lobbyShell'),
    import('./showcaseStreet'),
  ]);
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: verification });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  stage.prepend(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(37, innerWidth / innerHeight, 0.04, 180);
  function resize() {
    camera.aspect = innerWidth / innerHeight;
    camera.fov = Math.max(37, Math.min(64, 37 / camera.aspect));
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight, false);
  }
  resize();
  window.addEventListener('resize', resize);
  let spawned = false;
  let pendingMatch: (() => void) | undefined;
  const lobby = new LobbyChoreography(camera, {
    onFirstPerson() {
      spawned = true;
      shell.firstPerson();
    },
  });
  scene.add(lobby.scene);
  const chunks = streetChunks(scene);
  for (const [index, build] of chunks.entries()) {
    await build();
    progress((index + 1) / (chunks.length + 2), `CHUNKS ${index + 1} / ${chunks.length}`);
    if (verification && index === 21) {
      await new Promise<void>((resolve) => Object.assign(window, { resumeBoot: resolve }));
    }
    await nextFrame();
  }
  await renderer.compileAsync(scene, camera);
  progress((chunks.length + 1) / (chunks.length + 2), 'SHADERS');
  await nextFrame();
  const shell = lobbyShell(
    stage,
    {
      onQueue(_mode, _signal, found) {
        pendingMatch = found;
        lobby.queue(true);
      },
      onCancel() {
        lobby.queue(false);
      },
      onMatch() {
        lobby.matchFound();
      },
      onMotion(reduced) {
        lobby.reducedMotion = reduced;
      },
    },
    verification ? () => 0 : undefined,
  );
  function render(seconds: number) {
    lobby.update(seconds);
    renderer.render(scene, camera);
  }
  render(0);
  progress(1);
  window.addEventListener('keydown', (event) => {
    if (!spawned) return;
    if (event.code === 'Escape') {
      spawned = false;
      lobby.reset();
      shell.reset();
    }
    if (event.code === 'KeyC') shell.performed('SLIDE');
    if (event.code === 'KeyG') shell.performed('C4');
  });
  renderer.domElement.addEventListener('contextmenu', (event) => event.preventDefault());
  renderer.domElement.addEventListener('pointerdown', (event) => {
    if (!spawned) return;
    if (event.button === 0) shell.performed('BLAST');
    if (event.button === 2) shell.performed('GRAPPLE');
  });

  if (verification) {
    // Deterministic inspection clock. No browser pointer lock, audio context or network match.
    Object.assign(window, {
      inspectLobby: {
        render,
        elapsed: (seconds: number) => shell.tick(1000 * seconds),
        found: () => pendingMatch?.(),
        ghost: () => lobby.startGhostPass(),
        state: () => ({
          motion: lobby.actor.motion,
          spawned,
          ghost: lobby.ghost.visible,
          opacity: lobby.ghost.material.opacity,
          eye: camera.position.toArray(),
          visible: lobby.actor.body.root.visible,
          arm: lobby.actor.body.limbs[0].elbow.rotation.x,
        }),
        async studio(pose: 'pair' | 'sprint' | 'knockout') {
          const { ActiveRagdoll } = await import('../../character/v4/activeRagdoll');
          const studio = new THREE.Scene();
          studio.background = new THREE.Color(0x212427);
          const light = new THREE.DirectionalLight(0xffebc8, 2.6);
          light.position.set(-3, 5, 3);
          light.castShadow = true;
          light.shadow.mapSize.set(1024, 1024);
          const rim = new THREE.DirectionalLight(0xfff7ed, 2.5);
          rim.position.set(2, 2, -3);
          studio.add(light, rim, new THREE.HemisphereLight(0xe7eeff, 0xffdbc0, 1.36));
          const floor = new THREE.Mesh(new THREE.PlaneGeometry(30, 30), new THREE.ShadowMaterial({ opacity: 0.66 }));
          floor.rotation.x = -Math.PI / 2;
          floor.receiveShadow = true;
          studio.add(floor);
          const lens = new THREE.PerspectiveCamera(33, 16 / 9, 0.01, 30);
          const pair = pose === 'pair';
          lens.position.set(0, pair ? 1.56 : 1.48, pair ? 2.24 : 3.82);
          lens.lookAt(0, pair ? 1.29 : 0.886, 0);
          for (const livery of ['player', 'rival'] as const) {
            const actor = new ActiveRagdoll(livery);
            const { root } = actor.body;
            const side = livery === 'player' ? -1 : 1;
            root.position.x = side * (pair ? 0.46 : 0.78);
            root.rotation.y = -side * (pair ? 0.82 : 1.13);
            studio.add(root);
            actor.setMotion('combat_active', true);
            if (!pair) {
              actor.update(side < 0 ? 0.491 : 0.694, { speed: 8 });
              if (pose === 'knockout') actor.update(side < 0 ? 0.37 : 1.21, { knockedOut: true });
            }
          }
          renderer.render(studio, lens);
        },
        createCamera: () => camera.clone(),
      },
    });
    return;
  }
  let last = performance.now();
  renderer.setAnimationLoop((now) => {
    shell.tick(now);
    render(Math.max(0, Math.min(0.1, (now - last) / 1000)));
    last = now;
  });
}

start().catch((error) => {
  console.error(error);
  progress(0, 'LOAD FAILED · RELOAD');
});
