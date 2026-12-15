import * as THREE from 'three';
import { ActiveRagdoll } from '../../character/v4/activeRagdoll';
import { createFirstPersonViewmodel, createGrappleTether } from '../../character/v4/firstPersonViewmodel';
import type { DummyStyle } from '../../character/v4/hybridIII';
import { combatHud, type CombatHudState, type KnockoutCause } from '../v4_hud/combatHud';
import { loadoutPicker } from '../v4_hud/loadoutPicker';
import { deathCam, matchEnd } from '../v4_hud/matchOverlays';
import type { GameSettings } from '../v4_hud/settingsOverlay';
import { createThrowArc, predictThrow, type Collide, type ThrowPath } from '../v4_hud/throwArc';
import { DEFAULT_PAIR, weapon, WEAPONS, type WeaponId, type WeaponPair } from '../v4_hud/weaponCatalog';
import type { LobbyChoreography } from './lobbyChoreography';
import type { Action, Match } from './lobbyShell';
import { castDummy, castStreet, createEffects } from './showcaseArena';

/*
 * Local demonstration of one match, from the frozen spawn to the rematch. Every timer runs
 * from `tick`, so a test can step it. A networked host replaces this file and keeps the views.
 */

export type Phase = 'lobby' | 'dropping' | 'picking' | 'countdown' | 'live' | 'death' | 'over';

const detonateHold = 0.6;
const chargeReturn = 12;
const deathSeconds = 2.5;
const { smoothstep, clamp } = THREE.MathUtils;

interface Charge {
  mesh: THREE.Group;
  tab: THREE.Mesh;
  path: ThrowPath;
  age: number;
  arming: number;
}

interface Projectile {
  mesh: THREE.Mesh;
  kind: 'rocket' | 'mortar' | 'slab';
  velocity: THREE.Vector3;
  gravity: number;
  fuse: number | null;
  age: number;
}

export interface FlowDependencies {
  stage: HTMLElement;
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  lobby: LobbyChoreography;
  settings: () => GameSettings;
  style?: DummyStyle;
  /** Automated runs keep the rival still and silent so every frame is reproducible. */
  automation: boolean;
  onLive: () => void;
  onPerformed: (action: Action) => void;
  onLeave: () => void;
  /** Releases or captures the mouse as menus come and go. */
  onCursor: (needed: boolean) => void;
}

export function createMatchFlow(deps: FlowDependencies) {
  const { stage, renderer, scene, camera, lobby } = deps;
  const hud = combatHud(stage);
  const viewmodel = createFirstPersonViewmodel();
  const tether = createGrappleTether();
  const arc = createThrowArc(camera);
  const effects = createEffects(scene);
  const rival = new ActiveRagdoll('rival', deps.style);
  const corpse = new ActiveRagdoll('player', deps.style);
  rival.body.root.visible = corpse.body.root.visible = false;
  scene.add(rival.body.root, corpse.body.root, tether.group, arc.group);

  let phase: Phase = 'lobby';
  let sandbox = false;
  let scoreTarget = 5;
  let score = 0;
  let rivalScore = 0;
  let damageDealt = 0;
  let damageTaken = 0;
  let clock = 180;
  let elapsed = 0;
  let health = 100;
  let shield = 40;
  let untouched = 0;
  let picks: WeaponPair = [...DEFAULT_PAIR];
  let picked = false;
  let activeIndex = 0;
  let cooldown = 0;
  let reloadLeft = 0;
  let reloadTotal = 0;
  let heat = 0;
  let overheated = false;
  let firing = false;
  let yaw = 0;
  let pitch = 0;
  let timer = 0;
  let rematchTimer = -1;
  let finishTimer = -1;
  let held: { time: number; consumed: boolean } | null = null;
  let charges: Charge[] = [];
  let returning: number[] = [];
  let projectiles: Projectile[] = [];
  let portals: THREE.Mesh[] = [];
  let nextPortal = 0;
  const ammo = new Map<WeaponId, number>();
  const opponent = {
    home: new THREE.Vector3(),
    health: 100,
    shield: 40,
    alive: true,
    respawn: 0,
    velocity: new THREE.Vector3(),
    airborne: false,
    impulse: new THREE.Vector3(),
    fireIn: 2.2,
  };
  const death = {
    from: new THREE.Vector3(),
    fromRotation: new THREE.Quaternion(),
    wide: new THREE.Vector3(),
    wideRotation: new THREE.Quaternion(),
    spot: new THREE.Vector3(),
  };
  const spawn = new THREE.Vector3();

  const picker = loadoutPicker(stage, {
    onLock: () => deps.onCursor(false),
    onStart(chosen) {
      picks = [...chosen];
      picked = true;
      goLive();
    },
  });
  const deathScreen = deathCam(stage, {
    onSwap(chosen) {
      picks = chosen;
    },
    onToggle: (open) => deps.onCursor(open),
  });
  const endScreen = matchEnd(stage, {
    onRematch() {
      rematchTimer = 0.9;
    },
    onLobby: () => deps.onLeave(),
  });

  const loadout = (): readonly WeaponId[] => (sandbox ? WEAPONS.map((entry) => entry.id) : picks);
  const equipped = () => loadout()[activeIndex];
  const forward = () => new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
  const inView = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyQuaternion(camera.quaternion).add(camera.position);
  const muzzle = () => inView(0.2, -0.17, -0.85);

  function onScreen(point: THREE.Vector3) {
    camera.updateMatrixWorld();
    const projected = point.clone().project(camera);
    return { x: ((projected.x + 1) / 2) * stage.clientWidth, y: ((1 - projected.y) / 2) * stage.clientHeight };
  }

  /** Nearest thing along a ray: the live rival first, else the street. */
  function cast(origin: THREE.Vector3, direction: THREE.Vector3, reach: number) {
    const street = castStreet(origin, direction, reach);
    const base = rival.body.root.position;
    const distance = opponent.alive ? castDummy(origin, direction, base, street?.distance ?? reach) : null;
    if (distance !== null) {
      const point = origin.clone().addScaledVector(direction, distance);
      return { dummy: true, distance, point, normal: direction.clone().negate() };
    }
    return street && { dummy: false, ...street };
  }
  const collide: Collide = (from, to) => {
    const direction = to.clone().sub(from);
    const length = direction.length();
    return castStreet(from, direction.divideScalar(length), length);
  };

  function throwOrigin() {
    return inView(0.24, -0.16, -0.5);
  }
  function throwPath() {
    const velocity = forward().multiplyScalar(13);
    velocity.y += 3.4;
    return predictThrow(throwOrigin(), velocity, collide);
  }

  const chargesReady = () => (sandbox ? 1 : Math.max(0, 2 - charges.length - returning.length));
  const armed = () => charges.filter((charge) => charge.arming <= 0);

  function refill() {
    for (const entry of WEAPONS) if (entry.magazine !== null) ammo.set(entry.id, entry.magazine);
    cooldown = reloadLeft = heat = 0;
    overheated = false;
  }

  function cancelHeld() {
    held = null;
    firing = false;
    arc.hide();
    tether.release();
  }

  function clearOrdnance() {
    for (const charge of charges) charge.mesh.removeFromParent();
    for (const projectile of projectiles) projectile.mesh.removeFromParent();
    for (const portal of portals) portal.removeFromParent();
    charges = [];
    returning = [];
    projectiles = [];
    portals = [];
    nextPortal = 0;
    effects.clear();
    cancelHeld();
  }

  function standRival() {
    Object.assign(opponent, { health: 100, shield: 40, alive: true, airborne: false, respawn: 0, fireIn: 2.2 });
    opponent.velocity.set(0, 0, 0);
    rival.body.root.position.copy(opponent.home);
    rival.body.root.rotation.y = 0;
    rival.setMotion('combat_active', true);
    rival.update(0.2);
    rival.body.root.visible = true;
  }

  function faceSpawn() {
    yaw = pitch = 0;
    camera.position.copy(spawn);
    camera.rotation.set(0, 0, 0, 'YXZ');
    camera.fov = lobby.gameplayFieldOfView;
    camera.updateProjectionMatrix();
  }

  function resetLife() {
    health = 100;
    shield = 40;
    untouched = 0;
    activeIndex = 0;
    refill();
    cancelHeld();
    viewmodel.equip(equipped(), true);
    viewmodel.setRaise(1);
  }

  function resetRound() {
    score = rivalScore = damageDealt = damageTaken = 0;
    clock = 180;
    finishTimer = rematchTimer = -1;
    clearOrdnance();
    hud.clear();
    corpse.body.root.visible = false;
    standRival();
    faceSpawn();
    resetLife();
  }

  function goLive() {
    phase = 'live';
    picker.close();
    hud.countdown(null);
    resetLife();
    hud.show(true);
    deps.onCursor(false);
    deps.onLive();
  }

  function arrive() {
    lobby.spawnEye(spawn);
    opponent.home.set(spawn.x - 0.35, 0, spawn.z - 7.4);
    resetRound();
    if (sandbox) return goLive();
    phase = 'picking';
    activeIndex = 0;
    deps.onCursor(true);
    picker.open({ picks: picked ? picks : undefined, rivalName: 'RIVAL' });
  }

  function finish(victory: boolean) {
    phase = 'over';
    cancelHeld();
    hud.show(false);
    deathScreen.close();
    deps.onCursor(true);
    endScreen.open({
      victory,
      score,
      rivalScore,
      rows: [
        ['DEATHS', rivalScore, score],
        ['DAMAGE', Math.round(damageDealt), Math.round(damageTaken)],
      ],
    });
  }

  function knockOutRival(cause: KnockoutCause, speed: number | undefined, used: WeaponId | undefined, push: THREE.Vector3) {
    if (!opponent.alive || phase !== 'live') return;
    opponent.alive = false;
    opponent.health = 0;
    opponent.respawn = 2;
    // The rig is authored facing +Z and the rival faces the spawn, so local equals world.
    opponent.impulse.copy(push);
    hud.hitMarker(true);
    hud.knockout({ cause, speed, attacker: 'you', weapon: used });
    if (sandbox) return;
    score++;
    if (score >= scoreTarget) finishTimer = 1.5;
  }

  function damageRival(amount: number, point: THREE.Vector3, cause: KnockoutCause, used?: WeaponId, speed?: number) {
    if (!opponent.alive || phase !== 'live' || amount <= 0) return;
    const absorbed = Math.min(opponent.shield, amount);
    opponent.shield -= absorbed;
    opponent.health -= amount - absorbed;
    damageDealt += amount;
    const { x, y } = onScreen(point);
    const lethal = opponent.health <= 0;
    const kind = lethal ? 'ko' : absorbed && !opponent.shield ? 'break' : absorbed ? 'shield' : 'health';
    hud.damageNumber(x, y, amount, kind);
    hud.hitMarker();
    if (lethal) {
      const push = rival.body.root.position.clone().sub(camera.position).setY(0).normalize().multiplyScalar(4.5).setY(3.2);
      knockOutRival(cause, speed, used, push);
    } else rival.launch();
  }

  function explode(point: THREE.Vector3, radius: number, maximum: number, used?: WeaponId) {
    effects.explosion(point, radius * 0.55);
    if (!opponent.alive) return;
    const chest = rival.body.root.position.clone().add(new THREE.Vector3(0, 1.1, 0));
    const distance = Math.max(0, chest.distanceTo(point) - 0.3);
    if (distance >= radius) return;
    damageRival(maximum * (1 - distance / radius), chest, 'damage', used);
  }

  function launchRival(horizontal: number, vertical: number) {
    if (!opponent.alive) return;
    opponent.airborne = true;
    opponent.velocity.set(horizontal, vertical, 0);
    rival.launch();
  }

  function die(cause: KnockoutCause, speed?: number, used?: WeaponId) {
    phase = 'death';
    timer = 0;
    health = 0;
    cancelHeld();
    if (!sandbox) rivalScore++;
    death.spot.set(camera.position.x, 0, camera.position.z);
    death.from.copy(camera.position);
    death.fromRotation.copy(camera.quaternion);
    death.wide.copy(death.spot).add(new THREE.Vector3(-3.1, 2.35, 2.2));
    const look = new THREE.PerspectiveCamera();
    look.position.copy(death.wide);
    look.lookAt(death.spot.clone().add(new THREE.Vector3(0.2, 0.55, -0.6)));
    death.wideRotation.copy(look.quaternion);
    corpse.body.root.position.copy(death.spot);
    corpse.body.root.rotation.y = Math.PI;
    corpse.setMotion('combat_active', true);
    corpse.body.root.visible = true;
    hud.hitMarker(false);
    hud.knockout({ cause, speed, attacker: 'rival', weapon: used });
    hud.show(false);
    deathScreen.open({ cause, speed, weapon: used, picks, seconds: deathSeconds });
  }

  function hurt(amount: number, source: THREE.Vector3, cause: KnockoutCause = 'damage', used?: WeaponId) {
    if (phase !== 'live' || sandbox) return;
    const absorbed = Math.min(shield, amount);
    shield -= absorbed;
    health -= amount - absorbed;
    damageTaken += amount;
    untouched = 0;
    const offset = source.clone().sub(camera.position);
    const bearing = Math.atan2(-offset.x, -offset.z) - yaw;
    hud.damageFrom(-Math.atan2(Math.sin(bearing), Math.cos(bearing)));
    if (health <= 0) die(cause, undefined, used);
  }

  function respawn() {
    deathScreen.close();
    corpse.body.root.visible = false;
    deps.onCursor(false);
    if (rivalScore >= scoreTarget) return finish(false);
    phase = 'live';
    faceSpawn();
    resetLife();
    hud.clear();
    hud.show(true);
  }

  function startReload() {
    const entry = weapon(equipped());
    if (entry.magazine === null || reloadLeft > 0 || ammo.get(entry.id) === entry.magazine) return;
    // The launcher loads one rocket at a time.
    const rounds = entry.id === 'rocket_launcher' ? entry.magazine - ammo.get(entry.id)! : 1;
    reloadLeft = reloadTotal = entry.reloadSeconds * rounds;
    viewmodel.reload(reloadTotal);
  }

  function spawnProjectile(kind: Projectile['kind'], speed: number, lift: number, gravity: number) {
    const size = kind === 'slab' ? [0.3, 0.14, 0.3] : kind === 'mortar' ? [0.15, 0.15, 0.15] : [0.09, 0.09, 0.3];
    const color = kind === 'slab' ? 0x8d8a84 : kind === 'mortar' ? 0xb9522f : 0xffd08a;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...(size as [number, number, number])), new THREE.MeshBasicMaterial({ color }));
    mesh.position.copy(muzzle());
    // Aim from the muzzle at whatever the reticle covers.
    const aim = forward();
    const target = cast(camera.position, aim, 60)?.point ?? camera.position.clone().addScaledVector(aim, 40);
    const velocity = target.sub(mesh.position).normalize().multiplyScalar(speed);
    velocity.y += lift;
    mesh.lookAt(mesh.position.clone().add(velocity));
    scene.add(mesh);
    projectiles.push({ mesh, kind, velocity, gravity, fuse: null, age: 0 });
  }

  function placePortal() {
    const hit = cast(camera.position, forward(), 40);
    if (!hit || hit.dummy) return;
    let ring = portals[nextPortal];
    if (!ring) {
      ring = new THREE.Mesh(
        new THREE.TorusGeometry(0.85, 0.09, 6, 28),
        new THREE.MeshBasicMaterial({ color: nextPortal ? 0xffe0a0 : 0xe59a3a }),
      );
      portals[nextPortal] = ring;
      scene.add(ring);
    }
    ring.position.copy(hit.point).addScaledVector(hit.normal, 0.06);
    ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), hit.normal);
    nextPortal = 1 - nextPortal;
  }

  function shoot() {
    const id = equipped();
    const entry = weapon(id);
    if (phase !== 'live' || cooldown > 0 || reloadLeft > 0 || viewmodel.equipped !== id) return;
    if (id === 'thermal_cutter' && overheated) return;
    if (entry.magazine !== null && ammo.get(id)! <= 0) return startReload();
    cooldown = entry.interval;
    if (entry.magazine !== null) ammo.set(id, ammo.get(id)! - 1);
    deps.onPerformed('BLAST');
    viewmodel.fire(id === 'kinetic_carbine' ? 0.45 : id === 'thermal_cutter' ? 0.12 : 1);
    const aim = forward();
    if (id === 'kinetic_carbine' || id === 'thermal_cutter') {
      const cutting = id === 'thermal_cutter';
      const hit = cast(camera.position, aim, cutting ? 9 : 90);
      const end = hit?.point ?? camera.position.clone().addScaledVector(aim, cutting ? 9 : 90);
      effects.beam(muzzle(), end, cutting ? 0xff8a1f : 0xffe6b0, cutting ? 0.022 : 0.008, cutting ? 0.09 : 0.05);
      if (cutting) heat = Math.min(1, heat + entry.interval / 1.6);
      if (cutting && heat >= 1) overheated = true;
      if (hit?.dummy) {
        const head = hit.point.y - rival.body.root.position.y > 1.6;
        damageRival(cutting ? 20 : head ? 40 : 28, hit.point, 'damage', id);
      }
    } else if (id === 'rocket_launcher') spawnProjectile('rocket', 38, 0, 0);
    else if (id === 'frag_mortar') spawnProjectile('mortar', 19, 3, 9.81);
    else if (id === 'gravity_sling') spawnProjectile('slab', 26, 1.5, 9.81);
    else placePortal();
    if (entry.magazine !== null && ammo.get(id) === 0) startReload();
  }

  function selectWeapon(index: number) {
    if (phase !== 'live' || index < 0 || index >= loadout().length || index === activeIndex) return;
    activeIndex = index;
    reloadLeft = 0;
    firing = false;
    viewmodel.equip(equipped());
    deps.onPerformed('BLAST');
  }

  function buildCharge(path: ThrowPath) {
    const mesh = new THREE.Group();
    const block = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.15, 0.09), new THREE.MeshPhongMaterial({ color: 0x3a3b40 }));
    const strap = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.16, 0.1), new THREE.MeshPhongMaterial({ color: 0xc19a5b }));
    const tab = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.04, 0.03), new THREE.MeshBasicMaterial({ color: 0xffa81f }));
    tab.position.set(0.06, 0.03, 0.06);
    mesh.add(block, strap, tab);
    mesh.position.copy(path.points[0]);
    scene.add(mesh);
    charges.push({ mesh, tab, path, age: 0, arming: 0.6 });
  }

  function detonate() {
    for (const charge of armed()) {
      explode(charge.mesh.position, 3, 110);
      charge.mesh.removeFromParent();
      charges.splice(charges.indexOf(charge), 1);
      if (!sandbox) returning.push(chargeReturn);
    }
  }

  function pressCharge() {
    if (phase !== 'live' || held) return;
    held = { time: 0, consumed: false };
  }
  function releaseCharge() {
    if (!held) return;
    if (!held.consumed && chargesReady() > 0 && phase === 'live') {
      buildCharge(throwPath());
      deps.onPerformed('C4');
    }
    held = null;
    arc.hide();
  }

  function updateOrdnance(seconds: number) {
    if (held && phase === 'live') {
      held.time += seconds;
      if (!held.consumed && armed().length && held.time >= detonateHold) {
        detonate();
        held.consumed = true;
        deps.onPerformed('C4');
      }
      if (!held.consumed && chargesReady() > 0) arc.show(throwPath());
      else arc.hide();
    }
    arc.tick(seconds);
    for (const charge of charges) {
      charge.age += seconds;
      const { points, step, impact } = charge.path;
      const exact = Math.min(points.length - 1, charge.age / step);
      const index = Math.min(points.length - 2, Math.floor(exact));
      charge.mesh.position.lerpVectors(points[index], points[index + 1], exact - index);
      if (exact >= points.length - 1) {
        if (impact) {
          charge.mesh.position.addScaledVector(impact.normal, 0.05);
          charge.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), impact.normal);
        }
        charge.arming -= seconds;
      } else charge.mesh.rotation.x += seconds * 9;
      // Blinking while it arms, steady once live.
      charge.tab.visible = charge.arming <= 0 || Math.floor(charge.age * 8) % 2 === 0;
    }
    returning = returning.map((left) => left - seconds).filter((left) => left > 0);

    projectiles = projectiles.filter((projectile) => {
      const { mesh, velocity } = projectile;
      projectile.age += seconds;
      velocity.y -= projectile.gravity * seconds;
      const next = mesh.position.clone().addScaledVector(velocity, seconds);
      const travel = next.clone().sub(mesh.position);
      const length = travel.length();
      const hit = length > 0 ? cast(mesh.position, travel.divideScalar(length), length) : null;
      let burst: THREE.Vector3 | null = null;
      if (projectile.fuse !== null && (projectile.fuse -= seconds) <= 0) burst = mesh.position;
      if (hit?.dummy) {
        if (projectile.kind === 'slab') damageRival(75, hit.point, 'damage', 'gravity_sling');
        else {
          const used = projectile.kind === 'rocket' ? 'rocket_launcher' : 'frag_mortar';
          damageRival(140, hit.point, opponent.airborne ? 'airshot' : 'damage', used);
          effects.explosion(hit.point, 1.4);
        }
        mesh.removeFromParent();
        return false;
      }
      if (hit) {
        if (projectile.kind === 'mortar' && projectile.fuse === null) {
          velocity.reflect(hit.normal).multiplyScalar(0.45);
          next.copy(hit.point).addScaledVector(hit.normal, 0.08);
          projectile.fuse = 0.55;
        } else if (projectile.kind === 'rocket') burst = hit.point;
        else if (projectile.kind === 'slab') {
          effects.explosion(hit.point, 0.5);
          mesh.removeFromParent();
          return false;
        } else {
          next.copy(hit.point).addScaledVector(hit.normal, 0.08);
          velocity.set(0, 0, 0);
          projectile.gravity = 0;
        }
      }
      if (burst) {
        const rocket = projectile.kind === 'rocket';
        explode(burst, rocket ? 4 : 5, rocket ? 85 : 100, rocket ? 'rocket_launcher' : 'frag_mortar');
        mesh.removeFromParent();
        return false;
      }
      mesh.position.copy(next);
      if (projectile.age < 4) return true;
      mesh.removeFromParent();
      return false;
    });
  }

  function updateRival(seconds: number) {
    const root = rival.body.root;
    if (!opponent.alive) {
      rival.update(seconds, { knockedOut: true, impulse: opponent.impulse });
      if (phase !== 'over' && (opponent.respawn -= seconds) <= 0) standRival();
      return;
    }
    if (opponent.airborne) {
      opponent.velocity.y -= 9.81 * seconds;
      root.position.addScaledVector(opponent.velocity, seconds);
      if (root.position.y <= 0) {
        root.position.y = 0;
        opponent.airborne = false;
      }
    } else if (!deps.automation && phase === 'live') {
      root.position.x = opponent.home.x + Math.sin(elapsed * 0.8) * 1.1;
      if (!sandbox && (opponent.fireIn -= seconds) <= 0) {
        opponent.fireIn = 2.2;
        effects.beam(root.position.clone().add(new THREE.Vector3(0, 1.3, 0)), inView(0.1, -0.3, -0.7), 0xffe6b0, 0.01, 0.07);
        hurt(18, root.position, 'damage', 'kinetic_carbine');
      }
    }
    rival.update(seconds, { grappling: opponent.airborne });
  }

  function deathCamera() {
    const out = smoothstep(timer, 0.1, 0.65);
    const back = smoothstep(timer, 2, deathSeconds);
    camera.position.lerpVectors(death.from, death.wide, out).lerp(spawn, back);
    camera.quaternion.slerpQuaternions(death.fromRotation, death.wideRotation, out).slerp(new THREE.Quaternion(), back);
  }

  function hudState(): CombatHudState {
    const entry = weapon(equipped());
    const cutter = entry.id === 'thermal_cutter';
    return {
      mode: sandbox ? 'sandbox' : 'match',
      scoreTarget,
      score,
      rivalScore,
      clockSeconds: clock,
      health,
      shield,
      weapons: loadout(),
      activeIndex,
      ammo: cutter ? Math.round((1 - heat) * 100) : entry.magazine === null ? null : ammo.get(entry.id)!,
      magazine: entry.magazine,
      reload: reloadLeft > 0 ? 1 - reloadLeft / reloadTotal : cutter && overheated ? 1 - heat : null,
      chargesReady: chargesReady(),
      chargesArmed: charges.length,
      detonate: held && !held.consumed && armed().length ? clamp(held.time / detonateHold, 0, 1) : 0,
      holdingCharge: !!held,
      grappling: tether.active,
    };
  }

  function step(seconds: number) {
    elapsed += seconds;
    if (phase === 'dropping') {
      lobby.update(seconds);
      // The weapon slides up into frame as the lens settles into the head.
      viewmodel.setRaise(smoothstep(lobby.actor.time, 2.55, 3.25));
      viewmodel.update(seconds);
      if (lobby.arrived) arrive();
      return;
    }
    if (phase === 'lobby') return lobby.update(seconds);
    lobby.updateTraffic(seconds);

    if (phase === 'picking') {
      // The demo opponent locks in after four seconds.
      if (picker.state().remaining <= 26) picker.setRivalLocked();
      picker.tick(seconds);
    } else if (phase === 'countdown') {
      timer -= seconds;
      hud.countdown(Math.max(1, Math.ceil(timer)));
      if (timer <= 0) goLive();
    } else if (phase === 'live') {
      cooldown = Math.max(0, cooldown - seconds);
      if (firing) shoot();
      const entry = weapon(equipped());
      if (reloadLeft > 0) {
        const before = reloadLeft;
        reloadLeft = Math.max(0, reloadLeft - seconds);
        if (entry.id === 'rocket_launcher') {
          const loaded = Math.ceil(before / entry.reloadSeconds - 1e-6) - Math.ceil(reloadLeft / entry.reloadSeconds - 1e-6);
          ammo.set(entry.id, Math.min(entry.magazine!, ammo.get(entry.id)! + loaded));
        } else if (reloadLeft === 0) ammo.set(entry.id, entry.magazine!);
      }
      if (!(firing && entry.id === 'thermal_cutter')) heat = Math.max(0, heat - seconds / 1.6);
      if (heat === 0) overheated = false;
      untouched += seconds;
      if (untouched > 5) shield = Math.min(40, shield + seconds * 10);
      if (!sandbox) {
        clock = Math.max(0, clock - seconds);
        // A tie at zero plays on to the next unanswered point.
        if (clock === 0 && score !== rivalScore) finish(score > rivalScore);
      }
      if (finishTimer > 0 && (finishTimer -= seconds) <= 0) finish(true);
    } else if (phase === 'death') {
      timer += seconds;
      corpse.update(seconds, { knockedOut: true, impulse: new THREE.Vector3(0.6, 2.6, 2.4) });
      deathScreen.tick(seconds);
      deathCamera();
      if (timer >= deathSeconds) respawn();
    } else if (phase === 'over' && rematchTimer > 0 && (rematchTimer -= seconds) <= 0) {
      if (endScreen.state().ready < 2) {
        endScreen.addReady();
        rematchTimer = 0.5;
      } else {
        endScreen.close();
        deps.onCursor(false);
        resetRound();
        phase = 'countdown';
        timer = 3;
        hud.show(true);
        hud.countdown(3);
      }
    }

    updateRival(seconds);
    updateOrdnance(seconds);
    effects.tick(seconds);
    viewmodel.update(seconds);
    tether.update(seconds, camera);
    hud.tick(seconds);
    if (phase === 'live' || phase === 'countdown') hud.update(hudState());
  }

  return {
    get phase() {
      return phase;
    },
    /** The lobby match popped. The choreography is already playing. */
    begin(match: Match) {
      sandbox = match === 'SOLO';
      scoreTarget = match === '2V2' ? 8 : 5;
      phase = 'dropping';
      viewmodel.equip(sandbox ? 'rocket_launcher' : picks[0], true);
      viewmodel.setRaise(0);
    },
    reset() {
      phase = 'lobby';
      clearOrdnance();
      picker.close();
      deathScreen.close();
      endScreen.close();
      hud.clear();
      hud.show(false);
      rival.body.root.visible = corpse.body.root.visible = false;
      viewmodel.setRaise(0);
    },
    tick(seconds: number) {
      for (let left = seconds; left > 1e-6; left -= 1 / 60) step(Math.min(left, 1 / 60));
    },
    render() {
      renderer.render(scene, camera);
      const armedView = phase === 'dropping' || phase === 'picking' || phase === 'live' || phase === 'countdown';
      if (armedView) viewmodel.render(renderer, camera.aspect);
    },
    keyDown(code: string, repeat: boolean) {
      if (code === 'KeyG' && !repeat) pressCharge();
      else if (code === 'KeyM' && !repeat) deathScreen.toggle();
      else if (code === 'KeyC') {
        if (phase === 'live') deps.onPerformed('SLIDE');
      } else if (code === 'KeyR' && phase === 'live') {
        if (sandbox) {
          clearOrdnance();
          standRival();
          refill();
        } else startReload();
      } else if (code === 'Enter' && phase === 'picking') picker.lock();
      else if (/^Digit[1-6]$/.test(code)) {
        const index = Number(code.slice(5)) - 1;
        if (phase === 'picking') picker.choose(WEAPONS[index].id);
        else if (phase === 'death') deathScreen.choose(WEAPONS[index].id);
        else selectWeapon(index);
      }
    },
    keyUp(code: string) {
      if (code === 'KeyG') releaseCharge();
    },
    pointerDown(button: number) {
      if (phase !== 'live') return;
      if (button === 0) {
        firing = true;
        shoot();
      }
      if (button === 2) {
        const hit = cast(camera.position, forward(), 35);
        if (hit) tether.attach(hit.point);
        // Pressing it is what teaches the control, whether or not the cable finds a surface.
        deps.onPerformed('GRAPPLE');
      }
    },
    pointerUp(button: number) {
      if (button === 0) firing = false;
      if (button === 2) tether.release();
    },
    wheel(direction: number) {
      if (phase === 'live') selectWeapon((activeIndex + Math.sign(direction) + loadout().length) % loadout().length);
    },
    look(deltaX: number, deltaY: number) {
      if (phase !== 'live') return;
      const scale = 0.0022 * deps.settings().sensitivity;
      yaw -= deltaX * scale;
      pitch = clamp(pitch - deltaY * scale, -1.45, 1.45);
      camera.rotation.set(pitch, yaw, 0, 'YXZ');
      viewmodel.look(deltaX, deltaY);
    },
    /** Losing the mouse releases every held button without firing. */
    releaseAll: cancelHeld,

    // Deterministic controls for verification runs and demos.
    aimAtRival(height = 1.3) {
      const offset = rival.body.root.position.clone().setY(rival.body.root.position.y + height).sub(camera.position);
      yaw = Math.atan2(-offset.x, -offset.z);
      pitch = Math.asin(offset.y / offset.length());
      camera.rotation.set(pitch, yaw, 0, 'YXZ');
    },
    aim(nextYaw: number, nextPitch: number) {
      yaw = nextYaw;
      pitch = nextPitch;
      camera.rotation.set(pitch, yaw, 0, 'YXZ');
    },
    hurt(amount: number, cause: KnockoutCause = 'damage') {
      hurt(amount, rival.body.root.position, cause, 'kinetic_carbine');
    },
    knockOut(cause: KnockoutCause, speed?: number) {
      if (!opponent.alive) standRival();
      knockOutRival(cause, speed, undefined, new THREE.Vector3(0.6, 3.4, -3));
    },
    launchRival,
    state: () => ({
      phase,
      sandbox,
      score,
      rivalScore,
      scoreTarget,
      clock,
      health,
      shield,
      picks: [...picks],
      activeIndex,
      equipped: phase === 'lobby' ? null : equipped(),
      viewmodel: viewmodel.equipped,
      ammo: phase === 'lobby' ? 0 : (ammo.get(equipped()) ?? null),
      charges: { ready: chargesReady(), planted: charges.length, armed: armed().length },
      holding: held?.time ?? 0,
      arc: arc.group.visible,
      grappling: tether.active,
      rival: { alive: opponent.alive, health: opponent.health, shield: opponent.shield, airborne: opponent.airborne },
      picker: picker.state(),
      death: deathScreen.state(),
      end: endScreen.state(),
    }),
  };
}
