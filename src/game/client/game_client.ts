/**
 * The playable client: boot, the live Nob Hill lobby, the match cut into first
 * person, the Solo Sandbox and local matches against bots.
 */
import * as THREE from 'three';
import { GameSound } from './sound';
import { dummyTextures } from '../../character/v4/hybridIIITextures';
import { CameraFeel } from './camera_feel';
import { createControls } from './controls';
import { createFirstPerson } from './first_person';
import { CityPresenter } from './city_presenter';
import { Ordnance } from './ordnance';
import { SceneMeshes } from './scene_meshes';
import { WorldEffects } from './world_effects';
import { combatHudState, KNOCKOUT_CAUSES, SANDBOX_KEYS, SANDBOX_WEAPONS } from './heads_up_state';
import { SAN_FRANCISCO_TERRAIN, openingPads } from '../city/san_francisco_city';
import { RumbleV4Renderer, type PortalView } from '../../render/v4/renderer';
import type { RenderBackendKind } from '../../render/v4/backend';
import { NEUTRAL_INPUT, V4Simulation, type V4SimEvent } from '../../sim/v4';
import { WEAPON_RELOAD_SEC, ticksFor } from '../../sim/v4/combat_weapons';
import type { ViewmodelMotion, ViewmodelWeaponState } from './viewmodel_animator';
import type { PvpWeaponId, V4HudState, V4MatchMode, V4WeaponId, Vec3 } from '../../shared/v4_protocol';
import { jetVolume } from '../city/exchange_scenery';
import { VoxelMat } from '../../shared/v4_protocol';
import { CIRCUIT_RADIUS, CREST_SIDING, TRAM_PLAN, point, street } from '../../voxel/city_survey';
import { installCity, yieldBoot } from './boot_scheduler';
import { type bootLoader, buildingPhase, shaderPhase } from '../../ui/v4_shell/bootLoader';
import { lobbyShell, type Match } from '../../ui/v4_shell/lobbyShell';
import {
  LobbyChoreography,
  MATCH_CUT_SECONDS,
  lobbyCabPosition,
  lobbyCabYaw,
  menuFieldOfView,
} from '../../ui/v4_shell/lobbyChoreography';
import { combatHud } from '../../ui/v4_hud/combatHud';
import { loadoutPicker } from '../../ui/v4_hud/loadoutPicker';
import { deathCam, matchEnd } from '../../ui/v4_hud/matchOverlays';
import { loadSettings, settingsOverlay, type GameSettings } from '../../ui/v4_hud/settingsOverlay';
import { DEFAULT_PAIR, type WeaponPair } from '../../ui/v4_hud/weaponCatalog';
import { discoverMatchServer, type MatchServer } from '../../net/v4/match_connection';
import { NetworkMatch } from '../../net/v4/network_match';
import type { NetMode } from '../../net/v4/wire_protocol';

/** Level crest, with Bell Hall visible over the cable reservation. */
const LOBBY_ANCHOR = point(7, 14.2, 60);
const LOBBY_YAW = -1.82;
/** Live traffic this close to the lobby stays out of the menu shot. */
const LOBBY_CLEARING_M = 14;
const PICK_SECONDS = 30;
const COUNTDOWN_SECONDS = 3;
const RIVAL_LOCK_SECONDS = 2.2;
type Stage = 'menu' | 'drop' | 'picking' | 'play';

const nextFrame = () => new Promise<number>(requestAnimationFrame);
export async function startGameClient(host: HTMLElement, progress: ReturnType<typeof bootLoader>) {
  const query = new URLSearchParams(location.search);
  const canvas = document.createElement('canvas');
  host.prepend(canvas);

  // ---------------------------------------------------------------- engine and city
  const graphicsProfile = (tier: GameSettings['graphics']) => tier === 'ultra' || tier === 'high' ? 'desktop-ultra' : 'laptop-high';
  const startingSettings = loadSettings();
  const rendererStart = performance.now();
  const renderer = await RumbleV4Renderer.create(canvas, {
    forceBackend: (query.get('backend') as RenderBackendKind | null) ?? undefined,
    quality: graphicsProfile(startingSettings.graphics),
    dynamicResolution: true,
  });
  renderer.resize(innerWidth, innerHeight);
  performance.measure('Renderer setup and surface textures', { start: rendererStart });
  const city = await installCity(renderer, progress);
  const { simulationCity } = city;
  const simulationStart = performance.now();
  let simulation: V4Simulation | null = null;
  let seed = Number(query.get('seed') ?? 1946);
  /** The online match this client is seated in, if any; null offline, in Solo and against the bot. */
  let net: NetworkMatch | null = null;
  let matchServer: MatchServer | null = null;
  /** The online match the current simulation was built for. The room seats a queued player before
   * that simulation exists, and the menu's Solo simulation has only seat 0. */
  let seatedIn: NetworkMatch | null = null;
  /** This client's simulation index: its room seat online, 0 offline. */
  const self = () => seatedIn?.seat ?? 0;
  const presenter = new CityPresenter(renderer, city.assets, (x, z) => simulation?.groundHeightAt(x, z) ?? SAN_FRANCISCO_TERRAIN.elevationAt(x, z));
  const sound = new GameSound(simulationCity.store);
  const feel = new CameraFeel(host);
  const effects = new WorldEffects(renderer, simulationCity.store, presenter, sound);
  const ordnance = new Ordnance(renderer);
  const meshes = new SceneMeshes(renderer);

  async function createSimulation(mode: V4MatchMode, network: NetworkMatch | null = null, booting = false) {
    simulation?.dispose();
    simulation = null;
    seatedIn = network;
    effects.clear();
    feel.reset();
    simulation = network
      ? await V4Simulation.create({ seed: network.seed, mode, city: simulationCity, roster: network.simulationRoster(), botsEnabled: false })
      : await V4Simulation.create({ seed: seed++, mode, city: simulationCity });
    // The first reset marks the entire pristine city dirty. Its GPU mirror
    // has just been installed. Subsequent replays and live edits still publish.
    if (booting) simulationCity.store.changedDetails.clear();
    // Online, the room's blast log carves this fresh city before anything is drawn.
    if (network) network.attach(simulation);
    if (mode === 'solo') {
      // Run the sandbox past its two-second loadout window, so it is live the moment you land.
      simulation.begin();
      let deadline = performance.now() + 3;
      for (let tick = 0; tick < 125; tick++) {
        simulation.step([{ ...NEUTRAL_INPUT, yaw: simulation.layout.soloSpawn.yaw }]);
        if (booting && performance.now() >= deadline) {
          await yieldBoot();
          deadline = performance.now() + 3;
        }
      }
      simulation.drainEvents();
    }
    effects.publish();
  }
  await createSimulation('solo', null, true);
  performance.measure('Simulation and collision support', { start: simulationStart });
  progress(0.82, buildingPhase);
  await yieldBoot();
  const textureStart = performance.now();
  dummyTextures('player');
  performance.measure('Hybrid III texture generation', { start: textureStart });
  await nextFrame();
  const viewStart = performance.now();

  // ---------------------------------------------------------------- views
  const camera = new THREE.PerspectiveCamera(68, innerWidth / innerHeight, 0.05, 400);
  const lobbyCamera = new THREE.PerspectiveCamera(menuFieldOfView(innerWidth / innerHeight), innerWidth / innerHeight, 0.05, 400);
  const lobby = new LobbyChoreography(lobbyCamera, {
    onGhostPass() {
      sound.play('cableBell', undefined, 0.55);
      sound.play('railClatter', undefined, 0.5);
    },
  });
  await nextFrame();
  // The cast shares the exact voxel volumes, pivots and lighting used by live traffic.
  const lobbyVolumes = [
    [lobby.cab, renderer.addVoxelEntity(presenter.champagne.volume, { pivot: presenter.champagne.pivot })],
    [lobby.cableCar, renderer.addVoxelEntity(city.assets.cableCar.volume, { pivot: city.assets.cableCar.pivot })],
    [lobby.ghost, renderer.addVoxelEntity(city.assets.cableCar.volume, { pivot: city.assets.cableCar.pivot })],
    [lobby.prop, renderer.addVoxelEntity(lobby.propAsset.volume, { pivot: lobby.propAsset.pivot, viewmodel: true, castsShadow: true })],
  ] as const;
  await yieldBoot();
  const worldPosition = new THREE.Vector3();
  const lobbyFrame = new THREE.Matrix4().makeRotationY(LOBBY_YAW).setPosition(...LOBBY_ANCHOR);
  const lobbyOrientation = new THREE.Quaternion().setFromRotationMatrix(lobbyFrame);
  const firstPerson = createFirstPerson(renderer, camera);
  const hud = combatHud(host);

  let stage: Stage = 'menu';
  let settings = startingSettings;
  let pausedImage = false;
  let renderScale = 1;
  let gameFieldOfView = 68;
  let horn: ReturnType<GameSound['play']>;
  let inspectionCamera: { from: Vec3; to: Vec3; fov: number } | null = null;
  let cutStarted = 0,
    cutCompleted = 0,
    cutSwitched = 0;
  let endShown = false;
  let rematchIn = -1;
  let rivalLockIn = -1;
  let countdownStarted = false;
  let finalPicksSent = false;
  let votesShown = 0;
  /** `back` is the horizontal pull-back direction the death camera chose (clear of walls where it can be). */
  const DEATH_CAMERA_HEAD_M = 1.6;
  const DEATH_CAMERA_MARGIN_M = 0.45;
  let death: { spot: THREE.Vector3; yaw: number; age: number; back: THREE.Vector3 } | null = null;
  const lastWeapon = new Map<number, V4WeaponId>();
  let frames = 0;
  let frameMs = 16;

  const unlockAudio = () => sound.unlock();
  window.addEventListener('pointerdown', unlockAudio, { once: true, capture: true });
  window.addEventListener('keydown', unlockAudio, { once: true, capture: true });

  const loadoutTile = '.rumble-picker .tile:enabled, .rumble-death .tile:enabled';
  host.addEventListener('pointerover', event => {
    const tile = (event.target as Element).closest(loadoutTile);
    if (tile && !(event.relatedTarget instanceof Node && tile.contains(event.relatedTarget))) sound.play('hover');
  });
  host.addEventListener('click', event => {
    if ((event.target as Element).closest(loadoutTile)) sound.play('pick');
  });
  const picker = loadoutPicker(host, {
    onLock: (picks) => {
      sound.play('lock');
      if (net) equipOnline(picks, true);
      controls.capture();
    },
    onStart: (picks) => (net ? equipOnline(picks, false) : beginCountdown(picks)),
  });
  const deathScreen = deathCam(host, {
    onSwap: (picks) => (net ? equipOnline(picks, false) : simulation?.setLoadout(0, { primary: picks[0], secondary: picks[1] })),
    onToggle: (open) => (open ? controls.release() : controls.capture()),
  });
  const endScreen = matchEnd(host, {
    onRematch: () => (rematchIn = 0.9),
    onLobby: () => void leave(),
  });

  const shellEvents: Parameters<typeof lobbyShell>[1] = {
    autoFill: true,
    onPlay(mode) {
      sound.unlock();
      if (mode === 'SOLO') controls.capture();
    },
    onQueue(mode, signal, found, unavailable, duel) {
      lobby.queue(true);
      // `?bot=1` goes straight to the bot.
      if (query.get('bot') === '1') return void setTimeout(() => !signal.aborted && found(), 900);
      void queueOnline(mode === '2V2' ? '2v2' : '1v1', duel, signal, found, unavailable);
    },
    onCancel: () => {
      lobby.queue(false);
      dropNetwork();
    },
    onMatch: (match, quickStart) => {
      controls.capture();
      void startMatch(match, quickStart);
    },
    onControls: () => drawer.open('controls'),
    onSettings: () => drawer.open('settings'),
  };
  const shell = lobbyShell(host, shellEvents);
  const discovery = discoverMatchServer().then(server => {
    matchServer = server;
    return server;
  });

  /** Take a seat on the match server; `found` fires once every seat is filled. */
  async function queueOnline(mode: NetMode, duel: string | undefined, signal: AbortSignal, found: () => void, unavailable: () => void) {
    const server = await discovery;
    if (signal.aborted) return;
    if (!server) return unavailable();
    dropNetwork();
    try {
      const joined = await NetworkMatch.join(server, mode, duel, query.get('name') ?? '', signal);
      if (signal.aborted) return joined.dispose();
      net = joined;
      joined.onFound(() => !signal.aborted && net === joined && found());
    } catch (error) {
      unavailable();
      if (!signal.aborted) console.warn('Rumble match server unavailable:', error);
    }
  }

  function dropNetwork() {
    net?.dispose();
    net = null;
  }

  /** Online picks go to the room and equip locally at once. */
  function equipOnline(picks: WeaponPair, lock: boolean) {
    simulation?.setLoadout(self(), { primary: picks[0], secondary: picks[1] });
    net?.sendLoadout(picks, lock);
  }

  const drawer = settingsOverlay(host, {
    solo: () => stage === 'menu' ? shell.selectedMode() === 'SOLO' : simulation?.mode === 'solo',
    onChange: applySettings,
    onClose: () => {
      if (stage === 'play' && !endShown) controls.capture();
    },
    onLeave: () => void leave(),
  });

  const playing = () => stage === 'play' && !drawer.isOpen && !endShown && !deathScreen.state().swapping;

  const controls = createControls(canvas, {
    playing,
    sensitivity: () => settings.sensitivity,
    look: (dx, dy) => firstPerson.animator.look(dx, dy),
    released: () => drawer.open('settings', true),
    shortcut(code) {
      if (code === 'Escape') {
        if (drawer.isOpen) drawer.close();
        else if (!shell.escape()) {
          controls.release();
          drawer.open('settings', stage !== 'menu');
        }
        return true;
      }
      if (code === 'Help') {
        controls.release();
        drawer.open('controls', stage !== 'menu');
        return true;
      }
      if (stage !== 'play' || drawer.isOpen || endShown) return false;
      if (code === 'KeyM' && death) {
        deathScreen.toggle();
        return true;
      }
      if (simulation?.mode === 'solo') {
        const slot = SANDBOX_KEYS.indexOf(code);
        if (slot >= 0) equipSandbox(SANDBOX_WEAPONS[slot]);
        return slot >= 0;
      }
      if (code === 'Digit1' || code === 'Digit2') {
        controls.selectSlot(code === 'Digit1' ? 'primary' : 'secondary');
        return true;
      }
      return false;
    },
  });

  /** Sandbox weapons hot-swap into the primary slot. */
  function equipSandbox(id: V4WeaponId) {
    if (!simulation) return;
    const { loadout } = simulation.players[0];
    if (loadout.primary !== id) {
      simulation.setLoadout(0, { primary: id, secondary: loadout.secondary === id ? loadout.primary : loadout.secondary });
    }
    controls.selectSlot('primary');
  }

  // ---------------------------------------------------------------- flow
  let automaticStart = false;
  async function startMatch(match: Match, quickStart = false) {
    automaticStart = quickStart;
    // The bot fallback and Solo leave any half-made online seat behind.
    const network = !quickStart && (match === '1V1' || match === '2V2') ? net : null;
    if (!network) dropNetwork();
    const mode: V4MatchMode = network ? network.mode : match === 'SOLO' ? 'solo' : match === '2V2' ? '2v2' : '1v1';
    if (network || seatedIn || simulation?.mode !== mode) await createSimulation(mode, network);
    if (quickStart) {
      // Run the same pick and countdown logic with the default kit behind the cut.
      countdownStarted = false;
      beginCountdown(DEFAULT_PAIR);
      const sim = simulation!;
      for (let tick = 0; tick <= ticksFor(COUNTDOWN_SECONDS) && sim.match.phase === 'countdown'; tick++) {
        sim.step([{ ...NEUTRAL_INPUT, yaw: sim.players[0].mover.yaw }]);
      }
      sim.drainEvents();
    }
    stage = 'drop';
    cutStarted = performance.now();
    cutCompleted = cutSwitched = 0;
    controls.look(simulation!.players[self()].mover.yaw, 0);
    firstPerson.equip(simulation!.players[self()].loadout.primary, true);
    const eye = new THREE.Vector3(...simulation!.snapshot().players[self()].eye);
    lobby.matchFound(eye.applyMatrix4(lobbyFrame.clone().invert()), controls.yaw - LOBBY_YAW);
    horn = undefined;
  }

  function arrive() {
    cutCompleted = performance.now() - cutStarted;
    horn?.stop();
    firstPerson.show(true);
    shell.firstPerson();
    if (simulation!.mode === 'solo' || automaticStart) {
      stage = 'play';
      hud.show(true);
      return;
    }
    stage = 'picking';
    countdownStarted = false;
    finalPicksSent = false;
    rivalLockIn = net ? -1 : RIVAL_LOCK_SECONDS;
    controls.release();
    picker.open(net ? { seconds: net.phaseSecondsLeft(), rivalName: net.rivalName() } : { seconds: PICK_SECONDS, rivalName: 'RIVAL' });
  }

  /** The last three seconds of the picker are the simulation's shared countdown. */
  function beginCountdown(picks: WeaponPair) {
    if (countdownStarted || !simulation) return;
    countdownStarted = true;
    simulation.begin();
    simulation.pickLoadout(0, picks[0], 'primary');
    simulation.pickLoadout(0, picks[1], 'secondary');
  }

  async function leave() {
    dropNetwork();
    stage = 'menu';
    endShown = false;
    death = null;
    rematchIn = -1;
    picker.close();
    deathScreen.close();
    endScreen.close();
    drawer.close();
    hud.clear();
    hud.show(false);
    firstPerson.show(false);
    controls.release();
    sound.reset();
    resetLobbyProps();
    lobby.reset();
    shell.reset();
    await createSimulation('solo');
  }

  function resetLobbyProps() {
    lobby.cab.position.copy(lobbyCabPosition);
    lobby.cab.rotation.set(0, lobbyCabYaw, 0);
    lobby.cableCar.visible = false;
    lobby.cab.visible = lobby.prop.visible = true;
  }
  resetLobbyProps();

  /** Portal ends as the renderer draws them: each linked to its owner's other end once both exist. */
  function portalViews(portals: ReturnType<V4Simulation['snapshot']>['portals']): PortalView[] {
    return portals.map((portal) => {
      const [nx, ny, nz] = portal.normal;
      const [ux, uy, uz] = portal.up;
      const right: Vec3 = [uy * nz - uz * ny, uz * nx - ux * nz, ux * ny - uy * nx];
      const length = Math.hypot(...right) || 1;
      return {
        center: portal.center,
        normal: portal.normal,
        right: [right[0] / length, right[1] / length, right[2] / length],
        up: portal.up,
        halfWidth: portal.halfWidth,
        halfHeight: portal.halfHeight,
        end: portal.end,
        open: ordnance.portalOpening(portal.owner, portal.end),
        partner: portals.findIndex((other) => other.owner === portal.owner && other.end !== portal.end),
      };
    });
  }

  // ---------------------------------------------------------------- events
  function onEvent(event: V4SimEvent) {
    const sim = simulation!;
    const me = self();
    const blast = effects.handle(event, event.kind === 'explosion' && sim.players[event.owner]?.team === sim.players[me].team);
    if (blast && !settings.reducedMotion) {
      const distance = camera.position.distanceTo(new THREE.Vector3(...blast.position));
      feel.blast.add(distance, blast.radius, blast.trauma);
    }
    sound.handle(event, me, sim);
    feel.handle(event, me);
    switch (event.kind) {
      case 'collapse_warning':
        renderer.spawnDust(event.position, 3, { seed: event.tick + event.memberId, density: 0.38, lifetime: event.secondsUntilDrop });
        break;
      case 'weapon_fired':
        lastWeapon.set(event.player, event.weapon);
        if (event.player !== me) return;
        shell.performed('BLAST');
        firstPerson.fire(event.weapon);
        return;
      case 'hitscan': {
        // The simulation reports the eye; the local tracer leaves the muzzle of the weapon on screen.
        const from: Vec3 = event.player === me ? firstPerson.muzzle() : event.from;
        ordnance.tracer(from, event.to, event.weapon === 'thermal_cutter', event.hit !== 'none');
        renderer.carveSmoke(from, event.to, 0.14, 0.8);
        if (event.hit === 'voxel' || event.hit === 'ground') {
          // Chips fly back out of the hole, and a puff of masonry dust hangs where it struck.
          const back: Vec3 = [event.from[0] - event.to[0], event.from[1] - event.to[1], event.from[2] - event.to[2]];
          effects.impact(event.to, back);
          if (event.weapon === 'kinetic_carbine') {
            renderer.spawnImpactPuffs(event.to, back, event.tick * 13 + event.player);
          }
        }
        return;
      }
      case 'vehicle_hit': {
        presenter.damageVehicle(event.vehicle, event.id, event.point, event.radius);
        const back: Vec3 = [-event.direction[0], -event.direction[1], -event.direction[2]];
        if (event.cause === 'bullet') ordnance.sparkSpray(event.point, back, 9, 3.4);
        else if (event.cause === 'cutter') ordnance.sparkSpray(event.point, back, 5, 2.2);
        return;
      }
      case 'portal_rejected':
        // The surface cannot hold a portal: the shot fizzles in a spray of amber sparks.
        ordnance.portalFizzle(event.position, event.normal);
        return;
      case 'mortar_bounce':
        ordnance.bounceSparks(event.position);
        return;
      case 'portal_placed': {
        const from: Vec3 = event.player === me ? firstPerson.muzzle() : sim.snapshot().players[event.player].eye;
        ordnance.portalPlaced(event.player, event.end, from, event.center);
        return;
      }
      case 'portal_traversal':
        if (event.entity === 'player' && event.id === me) {
          controls.look(sim.players[me].mover.yaw, sim.players[me].mover.pitch);
          renderer.resetTemporal();
        }
        return;
      case 'movement':
        if (event.player !== me) return;
        if (event.action === 'slide' || event.action === 'slide_hop') shell.performed('SLIDE');
        if (event.action === 'grapple_latch') shell.performed('GRAPPLE');
        return;
      case 'c4':
        if (event.player === me && event.event === 'thrown') shell.performed('C4');
        return;
      case 'damage': {
        const victim = sim.players[event.victim];
        if (event.attacker === me && event.victim !== me) {
          const at = onScreen(victim.mover.position, 1.45);
          const kind = victim.hp <= 0 ? 'ko' : event.shieldBroken ? 'break' : victim.shield > 0 ? 'shield' : 'health';
          if (at) hud.damageNumber(at.x, at.y, event.amount, kind, victim.name);
          hud.hitMarker(victim.hp <= 0);
        }
        if (event.victim === me) {
          const incoming = victim.damageEvents.find(hit => hit.tick === event.tick && hit.incomingAngleRad !== undefined);
          feel.damage(incoming?.incomingAngleRad ?? 0);
        }
        if (event.victim === me && event.attacker >= 0 && event.attacker !== me) {
          const own = sim.players[me].mover.position;
          const source = sim.players[event.attacker].mover.position;
          const bearing = Math.atan2(-(source[0] - own[0]), -(source[2] - own[2])) - controls.yaw;
          hud.damageFrom(-Math.atan2(Math.sin(bearing), Math.cos(bearing)));
        }
        return;
      }
      case 'ko':
        if (event.killer === me || event.victim === me) {
          hud.knockout({
            cause: KNOCKOUT_CAUSES[event.cause],
            speed: event.impactSpeedMps || undefined,
            attacker: event.victim === me ? 'rival' : 'you',
            weapon: lastWeapon.get(event.victim === me ? event.killer : me),
          });
        }
        return;
      case 'phase_change':
        if (event.previous === 'match_end') closeEndScreen();
    }
  }

  function closeEndScreen() {
    endShown = false;
    endScreen.close();
    hud.clear();
    hud.show(true);
    controls.look(simulation!.players[self()].mover.yaw, 0);
    controls.capture();
  }

  function inView(x: number, y: number, z: number): Vec3 {
    return new THREE.Vector3(x, y, z).applyQuaternion(camera.quaternion).add(camera.position).toArray();
  }

  function onScreen(feet: Vec3, height: number) {
    const point = new THREE.Vector3(feet[0], feet[1] + height, feet[2]).project(camera);
    if (point.z > 1) return null;
    return { x: ((point.x + 1) / 2) * host.clientWidth, y: ((1 - point.y) / 2) * host.clientHeight };
  }

  // ---------------------------------------------------------------- settings and size
  function resize() {
    pausedImage = false;
    renderer.resize(innerWidth * renderScale, innerHeight * renderScale);
    camera.aspect = lobbyCamera.aspect = innerWidth / innerHeight;
    lobby.lobbyFieldOfView = menuFieldOfView(camera.aspect);
    if (!lobby.arrived && lobby.actor.motion !== 'lobby_drop_in') lobbyCamera.fov = lobby.lobbyFieldOfView;
    camera.updateProjectionMatrix();
    lobbyCamera.updateProjectionMatrix();
  }

  function applySettings(next: GameSettings) {
    settings = next;
    // The slider is horizontal at 16:9; cameras take the vertical angle.
    gameFieldOfView = THREE.MathUtils.radToDeg(2 * Math.atan((Math.tan(THREE.MathUtils.degToRad(next.fieldOfView) / 2) * 9) / 16));
    lobby.gameplayFieldOfView = gameFieldOfView;
    lobby.reducedMotion = next.reducedMotion;
    renderScale = { low: 0.6, medium: 0.8, high: 1, ultra: Math.min(devicePixelRatio, 1.5) }[next.graphics];
    renderer.setQuality(graphicsProfile(next.graphics));
    sound.setVolume(next.volume);
    renderer.setWeatherPhase(next.weather);
    resize();
  }
  window.addEventListener('resize', resize);
  applySettings(settings);
  // The drawer sits above every screen opened after it.
  host.append(host.querySelector('.rumble-drawer')!);

  const compass = document.createElement('div');
  compass.setAttribute('aria-label', 'Route to the fight');
  compass.style.cssText =
    'position:absolute;left:50%;top:50%;width:148px;height:148px;margin:-74px;border-radius:50%;pointer-events:none;z-index:3;background:conic-gradient(from -45deg,#ffcf42 90deg,transparent 90deg);mask:radial-gradient(circle,transparent 65%,black 66%);filter:drop-shadow(0 1px 2px black)';
  compass.hidden = true;
  host.append(compass);
  let lastPulse = -1;
  const column = jetVolume();
  const fountains = new Map<number, number>();

  function drawStreetEvents(sim: V4Simulation) {
    const encounters = sim.match.encounters;
    const pulse = encounters?.pulse;
    compass.hidden = true;
    for (const entity of fountains.values()) renderer.setEntityVisible(entity, false);
    if (!encounters || stage !== 'play') return;
    if (pulse && sim.tick - pulse.tick < 48 && !death && !endShown) {
      compass.hidden = false;
      compass.style.transform = 'rotate(' + (controls.yaw - pulse.heading) + 'rad)';
      compass.style.opacity = String(1 - (sim.tick - pulse.tick) / 48);
      if (lastPulse !== pulse.tick) {
        lastPulse = pulse.tick;
        sound.play('cableBell', inView(-Math.sin(pulse.heading - controls.yaw) * 6, 0, -Math.cos(pulse.heading - controls.yaw) * 6), 0.5);
      }
    }
    for (const {
      start,
      position: [x, y, z],
    } of encounters.jets) {
      const age = sim.tick - start;
      if (start < 0 || age >= 144) continue;
      const height = Math.min(15, (age + 1) * 0.72, (144 - age) * 0.6);
      let entity = fountains.get(x);
      if (entity === undefined) {
        entity = renderer.addVoxelEntity(column, { castsShadow: false });
        fountains.set(x, entity);
      }
      renderer.setEntityVisible(entity, true);
      renderer.setEntityTransform(entity, [x, y + height - 15, z], [0, Math.sin(sim.tick * 0.13), 0, Math.cos(sim.tick * 0.13)]);
      renderer.spawnFragments(
        Array.from({ length: Math.ceil(height * 3) }, (_, i) => {
          const h = i / 3,
            angle = sim.tick * 0.4 + i * 2.4,
            radius = 0.08 + h * 0.023;
          return {
            position: [x + Math.cos(angle) * radius, y + h, z + Math.sin(angle) * radius] as Vec3,
            size: 0.14 + 0.09 * Math.sin(i * 1.7) ** 2,
            material: i % 4 ? VoxelMat.WaterBay : VoxelMat.TransamericaStone,
            rotation: [0, 0, 0, 1] as [number, number, number, number],
            velocity: [0, 0, 0] as Vec3,
            resting: true,
            life: 0.15,
          };
        })
      );
    }
  }

  // ---------------------------------------------------------------- frame
  function updatePlay(seconds: number) {
    const sim = simulation!;
    const player = sim.players[self()];
    const solo = sim.mode === 'solo';
    // An online match never pauses: the drawer only holds this player still.
    const paused = drawer.isOpen && (stage === 'play' || stage === 'picking') && !net;
    let input = controls.sample(solo);
    if (!playing()) input = { ...NEUTRAL_INPUT, yaw: controls.yaw, pitch: controls.pitch };
    if (solo && input.wheelSteps && !player.sling) {
      const current = SANDBOX_WEAPONS.indexOf(player.loadout[player.activeSlot]);
      const count = SANDBOX_WEAPONS.length;
      equipSandbox(SANDBOX_WEAPONS[(((current + input.wheelSteps) % count) + count) % count]);
      input.wheelSteps = 0;
    }
    if (input.resetCity) {
      sound.reset();
      feel.reset();
      controls.look(sim.layout.soloSpawn.yaw, 0);
    }
    if (net) {
      for (const event of net.advance(seconds, input)) onEvent(event);
      if (net.consumeReplay()) simulationCity.store.removedSamples = [];
      if (net.closed) void leave();
    } else if (!paused) {
      sim.advance(seconds, [input]);
      for (const event of sim.drainEvents()) onEvent(event);
    }
    const state = sim.hud(self(), { fps: 1000 / frameMs, frameMs, backend: renderer.backendKind });
    if (stage === 'play') {
      trackLife(state, seconds);
      presentHud(state, input.breachCharge, seconds);
    }
    return { state, input };
  }

  function trackLife(state: V4HudState, seconds: number) {
    const player = simulation!.players[self()];
    if (!player.alive && !death && state.phase === 'ko_cam') {
      const spot = new THREE.Vector3(...player.mover.position);
      death = { spot, yaw: controls.yaw, age: 0, back: deathCameraDirection(spot, controls.yaw) };
      // The death camera carries its own cause and picks; the combat HUD would sit under them.
      hud.show(false);
      const ko = state.koEvent;
      const rival = !!ko && simulation!.mode !== 'solo' && ko.killerIndex >= 0 && simulation!.isEnemy(self(), ko.killerIndex);
      deathScreen.open({
        rival,
        cause: ko ? KNOCKOUT_CAUSES[ko.cause] : 'damage',
        speed: ko?.impactSpeedMps || undefined,
        weapon: rival ? (lastWeapon.get(ko.killerIndex) as PvpWeaponId | undefined) : undefined,
        picks: [state.loadout.primary as PvpWeaponId, state.loadout.secondary as PvpWeaponId],
        seconds: state.phaseTimeLeftSec,
      });
    } else if (player.alive && death) {
      death = null;
      const swapping = deathScreen.state().swapping;
      deathScreen.close();
      hud.clear();
      hud.show(true);
      controls.look(player.mover.yaw, 0);
      if (swapping) controls.capture();
      renderer.resetTemporal();
    }
    if (death) {
      death.age += seconds;
      deathScreen.tick(seconds);
    }
  }

  function presentHud(state: V4HudState, holdingCharge: boolean, seconds: number) {
    hud.update(combatHudState(state, holdingCharge));
    hud.countdown(state.phase === 'countdown' ? Math.max(1, Math.ceil(state.phaseTimeLeftSec)) : null);
    hud.tick(seconds);
    firstPerson.equip(state.activeWeapon);

    if (state.phase === 'match_end' && !endShown) {
      endShown = true;
      death = null;
      deathScreen.close();
      hud.show(false);
      controls.release();
      const rival = simulation!.players[net ? net.enemySeats()[0] : 1].stats;
      votesShown = 0;
      endScreen.open({
        victory: state.winnerLabel === 'VICTORY',
        score: state.scoreSelf,
        rivalScore: state.scoreEnemy,
        rows: [
          ['DEATHS', state.stats.deaths, rival.deaths],
          ['DAMAGE', Math.round(state.stats.damageDealt), Math.round(rival.damageDealt)],
        ],
        seats: simulation!.players.length,
      });
    }
    if (rematchIn >= 0 && (rematchIn -= seconds) < 0) {
      if (net) net.requestRematch();
      else {
        // Offline every other seat is a bot, and bots always accept.
        endScreen.addReady(simulation!.players.length - 1);
        simulation!.requestRematch(0);
      }
    }
    // Online, the room counts the other players' votes.
    for (; net && endShown && votesShown < net.otherVotes(); votesShown++) endScreen.addReady();
  }

  function updatePicking(seconds: number) {
    if (net) return updateOnlinePicking();
    if (drawer.isOpen) return;
    picker.tick(seconds);
    if (rivalLockIn >= 0 && (rivalLockIn -= seconds) < 0) picker.setRivalLocked();
    const { locked, rivalLocked, remaining, picks } = picker.state();
    if (locked && rivalLocked && remaining <= COUNTDOWN_SECONDS) beginCountdown(picks as WeaponPair);
    if (!countdownStarted) return;
    const state = simulation!.hud(0);
    hud.countdown(state.phase === 'countdown' ? Math.max(1, Math.ceil(state.phaseTimeLeftSec)) : null);
    if (state.phase === 'live') {
      stage = 'play';
      picker.close();
      hud.countdown(null);
      hud.show(true);
      firstPerson.equip(state.activeWeapon, true);
      controls.capture();
    } else if (state.phase === 'countdown') hud.show(true);
  }

  /** Online the room's clock drives the picker and decides when everyone drops in. */
  function updateOnlinePicking() {
    const network = net!;
    const left = network.phaseSecondsLeft();
    const { open, locked, remaining, picks } = picker.state();
    if (network.othersLocked()) picker.setRivalLocked();
    // Unlocked picks (padded with the defaults) reach the room before the countdown ends.
    if (open && !locked && !finalPicksSent && left < 0.6) {
      finalPicksSent = true;
      const padded = [...picks];
      for (const id of DEFAULT_PAIR) {
        const empty = padded.indexOf(null);
        if (empty >= 0 && !padded.includes(id)) padded[empty] = id;
      }
      network.sendLoadout(padded as WeaponPair, false);
    }
    const state = simulation!.hud(self());
    if (state.phase === 'live') picker.tick(remaining);
    else picker.tick(Math.max(0, remaining - Math.max(left, 1e-3)));
    hud.countdown(state.phase === 'countdown' ? Math.max(1, Math.ceil(state.phaseTimeLeftSec)) : null);
    if (state.phase === 'live') {
      stage = 'play';
      picker.close();
      hud.countdown(null);
      hud.show(true);
      firstPerson.equip(state.activeWeapon, true);
      controls.capture();
    } else if (state.phase === 'countdown') hud.show(true);
  }

  /** How far along `offset` from `from` the camera can sit, keeping DEATH_CAMERA_MARGIN_M off any surface. */
  function clearReach(from: THREE.Vector3, offset: THREE.Vector3) {
    const length = offset.length();
    if (length < 1e-6) return 0;
    const direction: Vec3 = [offset.x / length, offset.y / length, offset.z / length];
    const hit = simulation!.field.raycast([from.x, from.y, from.z], direction, length + DEATH_CAMERA_MARGIN_M);
    return hit ? Math.max(0.15, Math.min(length, hit.distance - DEATH_CAMERA_MARGIN_M)) : length;
  }

  /**
   * The pull-back direction for a death camera at `spot`: straight back from the view when that is
   * clear, else the nearest bearing round it with the longest unobstructed pull.
   */
  function deathCameraDirection(spot: THREE.Vector3, yaw: number) {
    const head = spot.clone().setY(spot.y + DEATH_CAMERA_HEAD_M);
    let best = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    let bestScore = -1;
    for (const turn of [0, 0.5, -0.5, 1, -1, 1.6, -1.6, 2.3, -2.3, Math.PI]) {
      const back = new THREE.Vector3(Math.sin(yaw + turn), 0, Math.cos(yaw + turn));
      const offset = back.clone().multiplyScalar(4.5).setY(1.4);
      // Clear pull, lightly preferring bearings close to the original view.
      const score = clearReach(head, offset) / offset.length() - Math.abs(turn) * 0.04;
      if (score > bestScore + 1e-6) {
        best = back;
        bestScore = score;
      }
    }
    return best;
  }

  function placeCamera(state: V4HudState | null, seconds: number) {
    if (stage === 'menu' || (stage === 'drop' && !lobby.atDestination)) {
      camera.position.copy(lobbyCamera.position).applyMatrix4(lobbyFrame);
      camera.quaternion.copy(lobbyOrientation).multiply(lobbyCamera.quaternion);
      camera.fov = lobbyCamera.fov;
    } else if (death) {
      // Pull back and up from where you fell, toward the clearest side, never through a wall.
      const pull = THREE.MathUtils.smoothstep(death.age, 0, 0.8);
      const head = death.spot.clone().setY(death.spot.y + DEATH_CAMERA_HEAD_M);
      const offset = death.back.clone().multiplyScalar(1 + 3.5 * pull).setY(1.4 * pull);
      camera.position.copy(head).addScaledVector(offset.clone().normalize(), clearReach(head, offset));
      camera.lookAt(death.spot.x, death.spot.y + 0.4, death.spot.z);
      camera.fov = gameFieldOfView;
    } else {
      const eye = simulation!.snapshot().players[self()].eye;
      camera.position.set(...eye);
      camera.rotation.set(controls.pitch, controls.yaw, 0, 'YXZ');
      camera.fov = gameFieldOfView + (settings.reducedMotion ? 0 : (state?.visor.fovBoostDeg ?? 0));
    }
    if (stage === 'play' && !death && !endShown) feel.apply(camera, seconds, Math.hypot(...simulation!.players[self()].mover.velocity), settings.reducedMotion);
    else feel.reset();
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }

  function draw(seconds: number) {
    const sim = simulation!;
    let state: V4HudState | null = null;
    let holdingCharge = false;
    if (stage === 'menu' || stage === 'drop') {
      // On a fresh Solo click AudioContext.resume can complete after matchFound.
      if (stage === 'drop' && !horn && sound.play('matchFound')) horn = sound.play('foghorn', undefined, 0.85);
      const elapsed = (performance.now() - cutStarted) / 1000;
      lobby.update(stage === 'drop' ? Math.max(0, Math.min(MATCH_CUT_SECONDS, elapsed) - lobby.transitionSeconds) : seconds);
      if (lobby.arrived && !cutSwitched) {
        cutSwitched = performance.now() - cutStarted;
        renderer.resetTemporal();
      }
      shell.tick(performance.now());
      if (lobby.arrived && stage === 'drop') arrive();
    }
    if (stage === 'picking' || stage === 'play') {
      const played = updatePlay(seconds);
      state = played.state;
      holdingCharge = played.input.breachCharge;
      if (stage === 'picking') updatePicking(seconds);
    }
    shell.hints(stage === 'play' && !drawer.isOpen && !death && !endShown);
    placeCamera(state, seconds);

    const snapshot = net ? net.decorate(sim.snapshot()) : sim.snapshot();
    const inMenu = stage === 'menu' || (stage === 'drop' && !lobby.atDestination);
    const highResolution = settings.graphics === 'high' || settings.graphics === 'ultra';
    renderer.setResolutionFloor(highResolution ? (stage === 'menu' && renderer.backendKind === 'webgpu' ? 1 : 0.75) : 0);
    const staging = inMenu && !lobby.overSpawn;
    if (staging) {
      snapshot.dummies = [];
      const clear = (vehicle: { position: Vec3 }) =>
        Math.hypot(vehicle.position[0] - LOBBY_ANCHOR[0], vehicle.position[2] - LOBBY_ANCHOR[2]) > LOBBY_CLEARING_M;
      snapshot.cybercabs = snapshot.cybercabs.filter(clear);
      snapshot.cableCars = [];
    }
    // In first person you never see your own body; the death camera shows it fallen.
    const hidden = new Set<number>(inMenu || !death ? [self()] : []);
    if (sim.mode === 'solo') hidden.add(0);
    presenter.present(snapshot, hidden, seconds, meshes);
    if (!drawer.isOpen) effects.carveTrails(snapshot.projectiles);
    const holding = !inMenu && !death && state?.slingHolding === true;
    ordnance.present(snapshot, seconds, meshes, {
      grasp: holding ? { from: firstPerson.muzzle(), to: slingHoldPoint(sim) } : null,
      chargeSurface: (position) => chargeSurface(sim, position),
    });
    renderer.setPortals(portalViews(snapshot.portals));

    // Lobby set pieces live in the road frame.
    const transform = lobbyFrame;
    if (inMenu) meshes.add(lobby.actor.body.root, { transform });
    lobby.cab.visible = lobby.prop.visible = staging;
    lobby.cableCar.visible = staging;
    if (!staging) lobby.ghost.visible = false;
    for (const [object, entity] of lobbyVolumes) {
      renderer.setEntityVisible(entity, object.visible);
      if (object.visible) {
        if (object === lobby.ghost) renderer.setEntityOpacity(entity, lobby.ghostOpacity);
        if (object === lobby.ghost || object === lobby.cableCar) {
          // One car waits on the loop's west bend. The other follows the crest siding into the straight.
          const merge = TRAM_PLAN.left + CIRCUIT_RADIUS;
          const moving = object === lobby.ghost;
          const radius = moving ? CREST_SIDING.radius : CIRCUIT_RADIUS;
          const distance = moving ? -object.position.z - (merge - 7) : -radius * 0.87;
          const angle = THREE.MathUtils.clamp(-distance / radius, 0, moving ? CREST_SIDING.heading : Math.PI / 2);
          const tangent = distance + radius * angle;
          const x = merge - radius * Math.sin(angle) + tangent * Math.cos(angle);
          const z = TRAM_PLAN.top + (moving ? -1 : 1) * (radius * (1 - Math.cos(angle)) - tangent * Math.sin(angle));
          const yaw = -Math.PI / 2 + (moving ? -angle : angle);
          const pitch = Math.atan(street(x + Math.cos(angle)) - street(x));
          const rotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
          renderer.setEntityTransform(entity, point(x, street(x), z), rotation.toArray());
          continue;
        }
        const position = worldPosition.copy(object.position).applyMatrix4(transform);
        renderer.setEntityTransform(entity, position.toArray(), lobbyOrientation.clone().multiply(object.quaternion).toArray());
      }
    }

    const forward = camera.getWorldDirection(new THREE.Vector3());
    firstPerson.update(
      feel.holdFrame() ? 0 : seconds,
      {
        grappleAnchor: !inMenu && !death ? snapshot.players[self()].grappleAnchor : null,
        aimingThrow: playing() && !death && holdingCharge && state?.phase === 'live' && state.c4DetonateHoldProgress === 0,
        eye: camera.position.toArray(),
        aim: forward.toArray() as Vec3,
        simulation: sim,
        motion: viewmodelMotion(sim),
        weapon: viewmodelWeapon(sim, state),
      },
      meshes
    );
    if (death || inspectionCamera) firstPerson.show(false);
    else if (!inMenu) firstPerson.show(true);

    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    sound.listen(camera.position.toArray(), forward.toArray(), up.toArray());
    if (state) sound.update(sim, snapshot, state, self(), seconds, drawer.isOpen && !net);
    drawStreetEvents(sim);
    effects.update(seconds);
    if (inspectionCamera) renderer.setCamera(inspectionCamera.from, inspectionCamera.to, inspectionCamera.fov);
    else {
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
      renderer.setCamera(camera.position.toArray(), camera.position.clone().add(forward).toArray(), camera.fov, up.toArray());
    }
  }

  /** How the local player is moving, for the weapon's bob, cant and landing thump. */
  function viewmodelMotion(sim: V4Simulation): ViewmodelMotion {
    const mover = sim.players[self()].mover;
    return {
      speed: Math.hypot(mover.velocity[0], mover.velocity[2]),
      verticalSpeed: mover.velocity[1],
      grounded: mover.grounded,
      sliding: mover.sliding,
      wallrunning: mover.wallrunActive,
      grappling: mover.grapple.active,
    };
  }

  /** The active weapon's ammo, reload progress (from the simulation's own timer) and gauges. */
  function viewmodelWeapon(sim: V4Simulation, state: V4HudState | null): ViewmodelWeaponState | undefined {
    if (!state) return undefined;
    const player = sim.players[self()];
    const slot = state.activeSlot;
    const ammo = state.slotAmmo[slot];
    const reloadTicks = player.reloadTicks[slot];
    const reloadSeconds = WEAPON_RELOAD_SEC[state.activeWeapon];
    return {
      rounds: ammo?.current ?? 1,
      capacity: ammo?.max ?? 1,
      reloadProgress: reloadTicks > 0 && reloadSeconds ? 1 - reloadTicks / ticksFor(reloadSeconds) : -1,
      cooldown: state.slotCooldownFrac[slot],
      cutterHeat: state.cutterHeatFrac,
      cutterOverheated: state.cutterOverheated,
      slingHolding: state.slingHolding,
      slingLift: state.slingLiftFrac,
      portalNextEnd: state.portalNextEnd,
    };
  }

  /** Where the Grav Sling holds its prop: down the aim, at the hold distance. */
  function slingHoldPoint(sim: V4Simulation): Vec3 {
    const player = sim.players[self()];
    const forward = camera.getWorldDirection(new THREE.Vector3());
    return camera.position.clone().addScaledVector(forward, player.slingDistanceM).toArray();
  }

  /** The normal of the surface a stuck charge sits on: the nearest solid cell or the street. */
  function chargeSurface(sim: V4Simulation, position: Vec3): Vec3 | null {
    let best: { distance: number; normal: Vec3 } | null = null;
    for (const direction of [[0, -1, 0], [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]] as Vec3[]) {
      const hit = sim.field.raycast(position, direction, 0.3);
      if (hit && (!best || hit.distance < best.distance)) best = { distance: hit.distance, normal: hit.normal };
    }
    const street = position[1] - sim.groundHeightAt(position[0], position[2]);
    if (street < 0.3 && (!best || street < best.distance)) return [0, 1, 0];
    return best?.normal ?? null;
  }

  let last = performance.now();
  function frame(now: number) {
    requestAnimationFrame(frame);
    const elapsed = now - last;
    const seconds = Math.max(0, Math.min(0.1, elapsed / 1000));
    last = now;
    if (!simulation) return;
    // The Solo drawer is a DOM layer. Hold the last submitted image, including camera effects.
    const paused = stage === 'play' && simulation.mode === 'solo' && drawer.isOpen;
    if (paused && pausedImage) return;
    pausedImage = paused;
    renderer.stableProjection = stage === 'menu' || paused;
    frameMs += (Math.max(1, elapsed) - frameMs) * 0.05;
    // Age last frame's effects before this tick can spawn a new flash at t = 0.
    renderer.update(Math.max(0, elapsed / 1000));
    meshes.begin();
    draw(seconds);
    meshes.commit();
    renderer.render();
    frames++;
  }

  performance.measure('Lobby models and controls', { start: viewStart });
  progress(0.84, shaderPhase);
  await nextFrame();
  const shaderStart = performance.now();
  for (let pass = 0; pass < 12; pass++) {
    meshes.begin();
    draw(1 / 60);
    meshes.commit();
    if (pass === 0) await yieldBoot();
    renderer.update(1 / 60);
    renderer.render();
    await renderer.finish();
    progress(0.84 + 0.15 * ((pass + 1) / 12), shaderPhase);
    await nextFrame();
  }
  performance.measure('Warm frames including GPU completion', { start: shaderStart });
  progress(1);
  last = performance.now();
  requestAnimationFrame(frame);

  if (query.has('inspect')) {
    Object.assign(window, {
      rumble: {
        renderer,
        controls,
        picker,
        simulation: () => simulation,
        stats: () => renderer.stats(),
        /** Where the view camera stands, and the pull-back the death camera chose while one runs. */
        camera: () => ({
          position: camera.position.toArray(),
          death: death ? { spot: death.spot.toArray(), back: death.back.toArray(), age: death.age } : null,
        }),
        openingPads,
        surveyView(from: Vec3 | null, to: Vec3, fov: number) {
          inspectionCamera = from ? { from: point(...from), to: point(...to), fov } : null;
          renderer.resetTemporal();
        },
        state: () => ({
          stage,
          frames,
          frameMs,
          backend: renderer.backendKind,
          mode: simulation?.mode,
          phase: simulation?.hud(self()).phase,
          seat: self(),
          online: net?.inspect() ?? null,
          matchServer: matchServer?.http ?? null,
          spawned: lobby.arrived,
          cutSwitched,
          cutCompleted,
          cutSeconds: lobby.transitionSeconds,
          buildings: city.layout.houses.length,
          explosions: effects.explosions,
          voxelsRemoved: simulation?.field.voxelsRemoved ?? 0,
          craters: simulation?.craters.craterCount ?? 0,
          solidVoxels: city.world.solidVoxelCount,
          sounds: { ...sound.played },
          feel: { ...feel.inspect(), fov: camera.fov },
          grappleVisible: firstPerson.grappleVisible,
          arcVisible: firstPerson.arcVisible,
          death: death !== null,
          endShown,
          drawerOpen: drawer.isOpen,
          captureRequests: controls.captureRequests,
        }),
      },
    });
  }
}
