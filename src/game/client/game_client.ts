/**
 * The playable client: boot, the live California Street lobby, the one-take drop into first
 * person, the Solo Sandbox and local matches against bots.
 */
import * as THREE from 'three';
import { GameSound } from './sound';
import { createControls } from './controls';
import { createFirstPerson } from './first_person';
import { CityPresenter } from './city_presenter';
import { Ordnance } from './ordnance';
import { SceneMeshes } from './scene_meshes';
import { WorldEffects } from './world_effects';
import { combatHudState, KNOCKOUT_CAUSES, SANDBOX_KEYS, SANDBOX_WEAPONS } from './heads_up_state';
import { createSanFranciscoCity, SAN_FRANCISCO_TERRAIN } from '../city/san_francisco_city';
import { RumbleV4Renderer } from '../../render/v4/renderer';
import type { RenderBackendKind } from '../../render/v4/backend';
import { NEUTRAL_INPUT, V4Simulation, type V4SimEvent } from '../../sim/v4';
import { WEAPON_RELOAD_SEC, ticksFor } from '../../sim/v4/combat_weapons';
import type { ViewmodelMotion, ViewmodelWeaponState } from './viewmodel_animator';
import type { PvpWeaponId, V4HudState, V4MatchMode, V4WeaponId, Vec3 } from '../../shared/v4_protocol';
import { loadSanFranciscoCity } from '../../voxel/city_stream';
import { bootLoader } from '../../ui/v4_shell/bootLoader';
import { lobbyShell, type Match } from '../../ui/v4_shell/lobbyShell';
import { LobbyChoreography, lobbyCabPosition, lobbyCabYaw, lobbyCableCarZ, menuFieldOfView, trackCenter } from '../../ui/v4_shell/lobbyChoreography';
import { combatHud } from '../../ui/v4_hud/combatHud';
import { loadoutPicker } from '../../ui/v4_hud/loadoutPicker';
import { deathCam, matchEnd } from '../../ui/v4_hud/matchOverlays';
import { loadSettings, settingsOverlay, type GameSettings } from '../../ui/v4_hud/settingsOverlay';
import type { WeaponPair } from '../../ui/v4_hud/weaponCatalog';

/** The lobby's road frame sits on the flat crossing, looking down California Street. */
const LOBBY_ANCHOR: Vec3 = [0, SAN_FRANCISCO_TERRAIN.elevationAt(0, 34.2), 34.2];
/** Live traffic this close to the lobby stays out of the menu shot. */
const LOBBY_CLEARING_M = 14;
const PICK_SECONDS = 30;
const COUNTDOWN_SECONDS = 3;
const RIVAL_LOCK_SECONDS = 2.2;
/** The rival's first spawn: on the street, downhill, facing the player. */
const RIVAL_OPENING_SPOT: [number, number] = [2.6, 18];

type Stage = 'menu' | 'drop' | 'picking' | 'play';

const nextFrame = () => new Promise<number>(requestAnimationFrame);
const streetHeight = (z: number) => SAN_FRANCISCO_TERRAIN.elevationAt(0, z);

/** Rest a lobby vehicle on the sloping street, in the road frame. */
function setOnStreet(object: THREE.Object3D) {
  const z = LOBBY_ANCHOR[2] + object.position.z;
  object.position.y = streetHeight(z) - LOBBY_ANCHOR[1];
  object.rotation.order = 'YXZ';
  object.rotation.x = -Math.atan((streetHeight(z + 0.5) - streetHeight(z - 0.5)) / 1);
}

export async function startGameClient(host: HTMLElement) {
  const query = new URLSearchParams(location.search);
  const progress = bootLoader(host);
  progress(0.02, 'RENDERER');
  const canvas = document.createElement('canvas');
  host.prepend(canvas);

  // ---------------------------------------------------------------- engine and city
  const startingSettings = loadSettings();
  const renderer = await RumbleV4Renderer.create(canvas, {
    forceBackend: (query.get('backend') as RenderBackendKind | null) ?? undefined,
    quality: startingSettings.graphics === 'ultra' || startingSettings.graphics === 'high' ? 'desktop-ultra' : 'laptop-high',
    dynamicResolution: true,
  });
  renderer.resize(innerWidth, innerHeight);
  progress(0.16);
  const city = await loadSanFranciscoCity((fraction) => progress(0.16 + 0.32 * fraction));
  await renderer.streamWorld(city, () => progress(0.6));
  renderer.setOverheadWires(city.layout.overheadWires);
  progress(0.72);
  const simulationCity = createSanFranciscoCity(city.world, city.layout);

  let simulation: V4Simulation | null = null;
  let seed = Number(query.get('seed') ?? 1946);
  const presenter = new CityPresenter(renderer, city.assets, (x, z) => simulation?.groundHeightAt(x, z) ?? streetHeight(z));
  const effects = new WorldEffects(renderer, simulationCity.store, presenter);
  const ordnance = new Ordnance(renderer);
  const meshes = new SceneMeshes(renderer);
  const sound = new GameSound();

  async function createSimulation(mode: V4MatchMode) {
    simulation?.dispose();
    simulation = null;
    effects.clear();
    simulation = await V4Simulation.create({ seed: seed++, mode, city: simulationCity });
    if (mode === 'solo') {
      // Run the sandbox past its two-second loadout window, so it is live the moment you land.
      simulation.begin();
      for (let tick = 0; tick < 125; tick++) simulation.step();
      simulation.drainEvents();
    }
    effects.publish();
  }
  await createSimulation('solo');
  progress(0.84);

  // ---------------------------------------------------------------- views
  const camera = new THREE.PerspectiveCamera(68, innerWidth / innerHeight, 0.05, 400);
  const lobbyCamera = new THREE.PerspectiveCamera(menuFieldOfView(innerWidth / innerHeight), innerWidth / innerHeight, 0.05, 400);
  const lobby = new LobbyChoreography(lobbyCamera);
  // The cast shares the exact voxel volumes, pivots and lighting used by live traffic.
  const lobbyVolumes = [
    [lobby.cab, renderer.addVoxelEntity(presenter.champagne.volume, { pivot: presenter.champagne.pivot })],
    [lobby.cableCar, renderer.addVoxelEntity(city.assets.cableCar.volume, { pivot: city.assets.cableCar.pivot })],
    [lobby.ghost, renderer.addVoxelEntity(city.assets.cableCar.volume, { pivot: city.assets.cableCar.pivot })],
    [lobby.prop, renderer.addVoxelEntity(lobby.propAsset.volume, { pivot: lobby.propAsset.pivot, viewmodel: true, castsShadow: true })],
  ] as const;
  const worldPosition = new THREE.Vector3();
  const lobbyFrame = new THREE.Matrix4().makeTranslation(...LOBBY_ANCHOR);
  const firstPerson = createFirstPerson(renderer, camera);
  const hud = combatHud(host);

  let stage: Stage = 'menu';
  let settings = startingSettings;
  let renderScale = 1;
  let gameFieldOfView = 68;
  let departing = -1;
  let endShown = false;
  let rematchIn = -1;
  let rivalLockIn = -1;
  let countdownStarted = false;
  let death: { spot: THREE.Vector3; yaw: number; age: number } | null = null;
  const lastWeapon = new Map<number, V4WeaponId>();
  let frames = 0;
  let frameMs = 16;

  const picker = loadoutPicker(host, {
    onLock: () => controls.capture(),
    onStart: (picks) => beginCountdown(picks),
  });
  const deathScreen = deathCam(host, {
    onSwap: (picks) => simulation?.setLoadout(0, { primary: picks[0], secondary: picks[1] }),
    onToggle: (open) => (open ? controls.release() : controls.capture()),
  });
  const endScreen = matchEnd(host, {
    onRematch: () => (rematchIn = 0.9),
    onLobby: () => void leave(),
  });

  const shell = lobbyShell(host, {
    fallbackAfterSeconds: 2,
    onPlay(mode) {
      sound.unlock();
      if (mode === 'SOLO') controls.capture();
    },
    onQueue(_mode, signal, found) {
      lobby.queue(true);
      // There is no match server for this protocol yet. `?bot=1` goes straight to the bot.
      if (query.get('bot') === '1') setTimeout(() => !signal.aborted && found(), 900);
    },
    onCancel: () => lobby.queue(false),
    onMatch: (match) => {
      controls.capture();
      void startMatch(match);
    },
    onControls: () => drawer.open('controls'),
    onSettings: () => drawer.open('settings'),
  });

  const drawer = settingsOverlay(host, {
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
  async function startMatch(match: Match) {
    const mode: V4MatchMode = match === 'SOLO' ? 'solo' : match === '2V2' ? '2v2' : '1v1';
    if (simulation?.mode !== mode) await createSimulation(mode);
    stage = 'drop';
    const eye = lobby.spawnEye().add(new THREE.Vector3(...LOBBY_ANCHOR));
    simulation!.placePlayer(0, [eye.x, LOBBY_ANCHOR[1] + 0.02, eye.z], 0);
    if (mode === '1v1') {
      const [x, z] = RIVAL_OPENING_SPOT;
      simulation!.placePlayer(1, [x, simulation!.groundHeightAt(x, z) + 0.02, z], Math.PI);
    }
    lobby.matchFound();
    if (mode !== 'solo') sound.play('matchFound');
  }

  function arrive() {
    departing = 0;
    controls.look(0, 0);
    firstPerson.show(true);
    firstPerson.equip(simulation!.players[0].loadout.primary, true);
    renderer.resetTemporal();
    shell.firstPerson();
    if (simulation!.mode === 'solo') {
      stage = 'play';
      hud.show(true);
      return;
    }
    stage = 'picking';
    countdownStarted = false;
    rivalLockIn = RIVAL_LOCK_SECONDS;
    controls.release();
    picker.open({ seconds: PICK_SECONDS, rivalName: 'RIVAL' });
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
    stage = 'menu';
    endShown = false;
    death = null;
    departing = -1;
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
    lobby.cableCar.position.set(trackCenter, 0, lobbyCableCarZ);
    lobby.cableCar.rotation.set(0, 0, 0);
    setOnStreet(lobby.cableCar);
    lobby.cab.visible = lobby.cableCar.visible = lobby.prop.visible = true;
  }
  resetLobbyProps();

  /** After the drop the champagne Cybercab drives off uphill and the cable car glides downhill. */
  function departLobbyProps(seconds: number) {
    if (departing < 0) return;
    departing += seconds;
    lobby.cab.position.z = lobbyCabPosition.z + 1.5 * departing * departing;
    lobby.cableCar.position.z = lobbyCableCarZ - 2.2 * departing - 0.3 * departing * departing;
    setOnStreet(lobby.cab);
    setOnStreet(lobby.cableCar);
    lobby.cab.visible = lobby.cab.position.z < 45;
    lobby.cableCar.visible = lobby.cableCar.position.z > -110;
  }

  // ---------------------------------------------------------------- events
  function onEvent(event: V4SimEvent) {
    const sim = simulation!;
    effects.handle(event);
    sound.handle(event, 0);
    switch (event.kind) {
      case 'weapon_fired':
        lastWeapon.set(event.player, event.weapon);
        if (event.player !== 0) return;
        shell.performed('BLAST');
        firstPerson.fire(event.weapon);
        return;
      case 'hitscan': {
        // The simulation reports the eye; the local tracer leaves the muzzle of the weapon on screen.
        const from: Vec3 = event.player === 0 ? firstPerson.muzzle() : event.from;
        ordnance.tracer(from, event.to, event.weapon === 'thermal_cutter', event.hit !== 'none');
        renderer.carveSmoke(from, event.to, 0.14, 0.8);
        return;
      }
      case 'mortar_bounce':
        ordnance.bounceSparks(event.position);
        return;
      case 'portal_placed': {
        const from: Vec3 = event.player === 0 ? firstPerson.muzzle() : sim.snapshot().players[event.player].eye;
        ordnance.portalPlaced(event.player, event.end, from, event.center);
        return;
      }
      case 'portal_traversal':
        if (event.entity === 'player' && event.id === 0) {
          controls.look(sim.players[0].mover.yaw, controls.pitch);
          renderer.resetTemporal();
        }
        return;
      case 'movement':
        if (event.player !== 0) return;
        if (event.action === 'slide' || event.action === 'slide_hop') shell.performed('SLIDE');
        if (event.action === 'grapple_latch') shell.performed('GRAPPLE');
        return;
      case 'c4':
        if (event.player === 0 && event.event === 'thrown') shell.performed('C4');
        return;
      case 'damage': {
        const victim = sim.players[event.victim];
        if (event.attacker === 0 && event.victim !== 0) {
          const at = onScreen(victim.mover.position, 1.45);
          const kind = victim.hp <= 0 ? 'ko' : event.shieldBroken ? 'break' : victim.shield > 0 ? 'shield' : 'health';
          if (at) hud.damageNumber(at.x, at.y, event.amount, kind, victim.name);
          hud.hitMarker(victim.hp <= 0);
        }
        if (event.victim === 0 && event.attacker > 0) {
          const self = sim.players[0].mover.position;
          const source = sim.players[event.attacker].mover.position;
          const bearing = Math.atan2(-(source[0] - self[0]), -(source[2] - self[2])) - controls.yaw;
          hud.damageFrom(-Math.atan2(Math.sin(bearing), Math.cos(bearing)));
        }
        return;
      }
      case 'ko':
        if (event.killer === 0 || event.victim === 0) {
          hud.knockout({
            cause: KNOCKOUT_CAUSES[event.cause],
            speed: event.impactSpeedMps || undefined,
            attacker: event.victim === 0 ? 'rival' : 'you',
            weapon: lastWeapon.get(event.victim === 0 ? event.killer : 0),
          });
        }
        return;
      case 'phase_change':
        if (event.phase === 'live' && event.previous === 'countdown') sound.play('cableBell');
        if (event.previous === 'match_end') closeEndScreen();
    }
  }

  function closeEndScreen() {
    endShown = false;
    endScreen.close();
    hud.clear();
    hud.show(true);
    controls.look(simulation!.players[0].mover.yaw, 0);
    controls.capture();
  }

  function onScreen(feet: Vec3, height: number) {
    const point = new THREE.Vector3(feet[0], feet[1] + height, feet[2]).project(camera);
    if (point.z > 1) return null;
    return { x: ((point.x + 1) / 2) * host.clientWidth, y: ((1 - point.y) / 2) * host.clientHeight };
  }

  // ---------------------------------------------------------------- settings and size
  function resize() {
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
    sound.setVolume(next.volume);
    renderer.setWeatherPhase(next.weather);
    resize();
  }
  window.addEventListener('resize', resize);
  applySettings(settings);
  // The drawer sits above every screen opened after it.
  host.append(host.querySelector('.rumble-drawer')!);

  // ---------------------------------------------------------------- frame
  function updatePlay(seconds: number) {
    const sim = simulation!;
    const player = sim.players[0];
    const solo = sim.mode === 'solo';
    const paused = drawer.isOpen && (stage === 'play' || stage === 'picking');
    let input = controls.sample(solo);
    if (!playing()) input = { ...NEUTRAL_INPUT, yaw: controls.yaw, pitch: controls.pitch };
    if (solo && input.wheelSteps && !player.sling) {
      const current = SANDBOX_WEAPONS.indexOf(player.loadout[player.activeSlot]);
      const count = SANDBOX_WEAPONS.length;
      equipSandbox(SANDBOX_WEAPONS[(((current + input.wheelSteps) % count) + count) % count]);
      input.wheelSteps = 0;
    }
    if (input.resetCity) sound.reset();
    if (!paused) {
      sim.advance(seconds, [input]);
      for (const event of sim.drainEvents()) onEvent(event);
    }
    const state = sim.hud(0, { fps: 1000 / frameMs, frameMs, backend: renderer.backendKind });
    if (stage === 'play') {
      trackLife(state, seconds);
      presentHud(state, input.breachCharge, seconds);
    }
    return { state, input };
  }

  function trackLife(state: V4HudState, seconds: number) {
    const player = simulation!.players[0];
    if (!player.alive && !death && state.phase === 'ko_cam') {
      death = { spot: new THREE.Vector3(...player.mover.position), yaw: controls.yaw, age: 0 };
      // The death camera carries its own cause and picks; the combat HUD would sit under them.
      hud.show(false);
      const ko = state.koEvent;
      deathScreen.open({
        cause: ko ? KNOCKOUT_CAUSES[ko.cause] : 'damage',
        speed: ko?.impactSpeedMps || undefined,
        weapon: ko ? (lastWeapon.get(ko.killerIndex) as PvpWeaponId | undefined) : undefined,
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
      const rival = simulation!.players[1].stats;
      endScreen.open({
        victory: state.winnerLabel === 'VICTORY',
        score: state.scoreSelf,
        rivalScore: state.scoreEnemy,
        rows: [
          ['DEATHS', state.stats.deaths, rival.deaths],
          ['DAMAGE', Math.round(state.stats.damageDealt), Math.round(rival.damageDealt)],
        ],
      });
    }
    if (rematchIn >= 0 && (rematchIn -= seconds) < 0) {
      endScreen.addReady();
      simulation!.requestRematch(0);
    }
  }

  function updatePicking(seconds: number) {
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

  function placeCamera(state: V4HudState | null) {
    if (stage === 'menu' || stage === 'drop') {
      camera.position.copy(lobbyCamera.position).add(new THREE.Vector3(...LOBBY_ANCHOR));
      camera.quaternion.copy(lobbyCamera.quaternion);
      camera.fov = lobbyCamera.fov;
    } else if (death) {
      // Pull back and up from where you fell, still facing the way you were looking.
      const pull = THREE.MathUtils.smoothstep(death.age, 0, 0.8);
      const back = new THREE.Vector3(Math.sin(death.yaw), 0, Math.cos(death.yaw));
      camera.position.copy(death.spot).addScaledVector(back, 1 + 3.5 * pull);
      camera.position.y += 1.6 + 1.4 * pull;
      camera.lookAt(death.spot.x, death.spot.y + 0.4, death.spot.z);
      camera.fov = gameFieldOfView;
    } else {
      const eye = simulation!.snapshot().players[0].eye;
      camera.position.set(...eye);
      camera.rotation.set(controls.pitch, controls.yaw, 0, 'YXZ');
      camera.fov = gameFieldOfView + (settings.reducedMotion ? 0 : (state?.visor.fovBoostDeg ?? 0));
    }
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }

  function draw(seconds: number) {
    const sim = simulation!;
    let state: V4HudState | null = null;
    let holdingCharge = false;
    if (stage === 'menu' || stage === 'drop') {
      lobby.update(seconds);
      shell.tick(performance.now());
      if (lobby.arrived && stage === 'drop') arrive();
    }
    if (stage === 'picking' || stage === 'play') {
      lobby.updateTraffic(seconds);
      const played = updatePlay(seconds);
      state = played.state;
      holdingCharge = played.input.breachCharge;
      if (stage === 'picking') updatePicking(seconds);
    }
    departLobbyProps(seconds);
    shell.hints(stage === 'play' && !drawer.isOpen && !death && !endShown);
    placeCamera(state);

    const snapshot = sim.snapshot();
    const inMenu = stage === 'menu' || stage === 'drop';
    const highResolution = settings.graphics === 'high' || settings.graphics === 'ultra';
    renderer.setResolutionFloor(highResolution ? (stage === 'menu' && renderer.backendKind === 'webgpu' ? 1 : 0.75) : 0);
    if (inMenu) {
      snapshot.dummies = [];
      const clear = (vehicle: { position: Vec3 }) => Math.hypot(vehicle.position[0] - LOBBY_ANCHOR[0], vehicle.position[2] - LOBBY_ANCHOR[2]) > LOBBY_CLEARING_M;
      snapshot.cybercabs = snapshot.cybercabs.filter(clear);
      snapshot.cableCars = snapshot.cableCars.filter(clear);
    }
    // In first person you never see your own body; the death camera shows it fallen.
    const hidden = new Set<number>(inMenu || !death ? [0] : []);
    if (sim.mode === 'solo') hidden.add(0);
    presenter.present(snapshot, hidden, seconds, meshes);
    if (!drawer.isOpen) effects.carveTrails(snapshot.projectiles);
    const holding = !inMenu && !death && state?.slingHolding === true;
    ordnance.present(snapshot, seconds, meshes, {
      grasp: holding ? { from: firstPerson.muzzle(), to: slingHoldPoint(sim) } : null,
      chargeSurface: (position) => chargeSurface(sim, position),
    });

    // Lobby set pieces live in the road frame.
    const transform = lobbyFrame;
    if (!lobby.arrived) meshes.add(lobby.actor.body.root, { transform });
    if (lobby.ghost.visible) setOnStreet(lobby.ghost);
    lobby.prop.visible = !lobby.arrived;
    for (const [object, entity] of lobbyVolumes) {
      renderer.setEntityVisible(entity, object.visible);
      if (object.visible) {
        if (object === lobby.ghost) renderer.setEntityOpacity(entity, lobby.ghostOpacity);
        const position = worldPosition.copy(object.position).applyMatrix4(transform);
        renderer.setEntityTransform(entity, position.toArray(), object.quaternion.toArray());
      }
    }

    const forward = camera.getWorldDirection(new THREE.Vector3());
    firstPerson.update(
      seconds,
      {
        grappleAnchor: !inMenu && !death ? snapshot.players[0].grappleAnchor : null,
        aimingThrow: playing() && !death && holdingCharge && state?.phase === 'live' && state.c4DetonateHoldProgress === 0,
        eye: camera.position.toArray(),
        aim: forward.toArray() as Vec3,
        simulation: sim,
        motion: viewmodelMotion(sim),
        weapon: viewmodelWeapon(sim, state),
      },
      meshes
    );
    if (death) firstPerson.show(false);
    else if (!inMenu) firstPerson.show(true);

    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
    sound.listen(camera.position.toArray(), right.toArray() as Vec3, seconds);
    effects.update(seconds);
    renderer.setCamera(camera.position.toArray(), camera.position.clone().add(forward).toArray(), camera.fov);
  }

  /** How the local player is moving, for the weapon's bob, cant and landing thump. */
  function viewmodelMotion(sim: V4Simulation): ViewmodelMotion {
    const mover = sim.players[0].mover;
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
    const player = sim.players[0];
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
    const player = sim.players[0];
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
    frameMs += (Math.max(1, elapsed) - frameMs) * 0.05;
    meshes.begin();
    draw(seconds);
    meshes.commit();
    renderer.update(seconds);
    renderer.render();
    frames++;
  }

  // Compile every pipeline and settle the lighting behind the loader, so its last brick is true.
  for (let pass = 0; pass < 12; pass++) {
    meshes.begin();
    draw(1 / 60);
    meshes.commit();
    renderer.update(1 / 60);
    renderer.render();
    await renderer.finish();
    progress(0.84 + 0.15 * ((pass + 1) / 12), 'SHADERS');
    await nextFrame();
  }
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
        state: () => ({
          stage,
          frames,
          frameMs,
          backend: renderer.backendKind,
          mode: simulation?.mode,
          phase: simulation?.hud(0).phase,
          spawned: lobby.arrived,
          explosions: effects.explosions,
          voxelsRemoved: simulation?.field.voxelsRemoved ?? 0,
          craters: simulation?.craters.craterCount ?? 0,
          solidVoxels: city.world.solidVoxelCount,
          sounds: { ...sound.played },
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
