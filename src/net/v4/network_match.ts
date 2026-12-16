/**
 * Binds one live v4 simulation to a match room (see `wire_protocol.ts` for the authority split).
 *
 * Every seat is the same simulation index on every client, so spawns, teams and event indices
 * agree everywhere. This client's seat is simulated in full and predicted with zero input delay;
 * other seats are puppets placed from interpolated snapshots before every fixed tick. The adapter
 * hooks the simulation at four public seams:
 * - `damagePlayer`: hits on rivals become claims to the room; validated claims from rivals are
 *   applied here; world damage (slams, crushes, the bay) stays local.
 * - `fracture.carveSphere` / `carveBeam`: this player's weapon carves go to the blast log; carves
 *   by rival weapons come only from the log, in log order.
 * - `match.update` / `onKo` / `settleScores`: the room owns phases, clocks, scores and rematches;
 *   the local director only mirrors them for the HUD.
 * - the input provider of `advance`: puppets are placed and this player's taps latched per tick.
 */
import R from '@dimforge/rapier3d-compat';
import { thrownKey } from '../../sim/v4/combat_weapons';
import type { KoCause, PvpWeaponId, V4MatchPhase, Vec3, VoxelCarveOp, VoxelCarveResult } from '../../shared/v4_protocol';
import { NEUTRAL_INPUT, V4Simulation, WEAPON_TUNING, type V4PlayerInput, type V4RenderSnapshot, type V4RosterEntry, type V4SimEvent } from '../../sim/v4';
import { applyKnockback, bodyCenter } from '../../sim/v4/apex_movement';
import type { FractureCause, FractureSystem } from '../../sim/v4/fracture';
import { BUTTON_FIELDS } from '../../sim/v4/simulation_types';
import { MatchConnection, requestSeat, type MatchServer } from './match_connection';
import {
  NET_INTERPOLATION_DELAY_SEC,
  NET_RULES,
  NET_SNAPSHOT_HZ,
  NET_TICK_HZ,
  isBlastCause,
  quantize,
  quantizeVec3,
  type BlastCause,
  type BlastWire,
  type ChargeWire,
  type CarryWire,
  type HitWire,
  type MatchWire,
  type NetMode,
  type PlayerStateWire,
  type PortalWire,
  type RosterEntryWire,
  type ServerMessage,
  type SnapshotPlayerWire,
  type TrafficWire,
} from './wire_protocol';

const EMPTY_CARVE: VoxelCarveResult = { voxelsRemoved: 0, dirtyChunkKeys: [], detachedIslands: [], railBroken: false, exposedStudCount: 0 };
/** Damage causes a shooter claims; the rest are world physics each victim simulates itself. */
const WEAPON_CAUSES: readonly KoCause[] = ['ELIMINATION', 'AIRSHOT'];
const GROUNDED_STATES = new Set(['grounded', 'sprinting', 'sliding']);
const BUFFER_TICKS = 2 * NET_TICK_HZ;
const EXTRAPOLATE_TICKS = 6;
const TRAFFIC_HZ = 10;
/** Driving vehicles further apart than this from the host's are moved onto it. */
const TRAFFIC_TOLERANCE_M = 1;
const FX_SOURCES: Partial<Record<BlastCause, 'rocket_launcher' | 'frag_mortar' | 'c4'>> = { rocket: 'rocket_launcher', mortar: 'frag_mortar', charge: 'c4' };
const BLAST_TUNING: Record<'rocket_launcher' | 'frag_mortar' | 'c4', { blastRadius: number; knockback: number }> = {
  rocket_launcher: WEAPON_TUNING.rocket,
  frag_mortar: WEAPON_TUNING.mortar,
  c4: WEAPON_TUNING.breachCharge,
};

type DamagePlayer = V4Simulation['damagePlayer'];
type DamageOptions = Parameters<DamagePlayer>[5];
interface Sample {
  rt: number;
  s: PlayerStateWire;
}

const localPhase = (phase: MatchWire['phase']): V4MatchPhase => (phase === 'waiting' ? 'flythrough_start' : phase);
const shortestAngle = (from: number, to: number) => from + Math.atan2(Math.sin(to - from), Math.cos(to - from));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpVec = (a: Vec3, b: Vec3, t: number): Vec3 => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

export interface NetworkMatchInspection {
  room: string;
  code: string | null;
  seat: number;
  mode: NetMode;
  phase: MatchWire['phase'];
  scores: [number, number];
  winner: number;
  votes: number;
  blastsInLog: number;
  blastsApplied: number;
  lastBlast: BlastWire | null;
  remote: { seat: number; name: string; position: Vec3 | null; samples: number; alive: boolean; locked: boolean }[];
  connection: MatchConnection['status'];
  sent: Record<string, number>;
  received: Record<string, number>;
}

export class NetworkMatch {
  readonly seat: number;
  readonly mode: NetMode;
  readonly seed: number;
  readonly room: string;
  readonly code: string | null;
  private roster: RosterEntryWire[];
  private matchState: MatchWire;
  private matchReceivedMs = performance.now();
  private readonly snapshotPlayers = new Map<number, SnapshotPlayerWire>();
  private readonly buffers = new Map<number, Sample[]>();
  private readonly lastTeleport = new Map<number, number>();
  private blastLog: BlastWire[];
  private portals: PortalWire[];
  private readonly inbox: ServerMessage[] = [];
  private sim: V4Simulation | null = null;
  private wrappedFracture: FractureSystem | null = null;
  private applyingRemote = false;
  private forcedKo = false;
  private appliedBlasts = 0;
  private replayed = false;
  private teleports = 0;
  private wasAlive = true;
  private stateClock = 0;
  private trafficClock = 0;
  private readonly synthetic: V4SimEvent[] = [];
  private latched: V4PlayerInput = { ...NEUTRAL_INPUT };
  private readonly foundListeners: (() => void)[] = [];
  private found = false;
  private readonly unsubscribe: () => void;
  readonly sent: Record<string, number> = {};
  readonly received: Record<string, number> = {};
  /** True once the room refused or lost this player for good. */
  closed = false;

  private constructor(
    private readonly connection: MatchConnection,
    welcome: Extract<ServerMessage, { t: 'welcome' }>
  ) {
    this.seat = welcome.seat;
    this.mode = welcome.mode;
    this.seed = welcome.seed;
    this.room = welcome.room;
    this.code = welcome.code;
    this.roster = welcome.players;
    this.matchState = welcome.match;
    this.blastLog = [...welcome.blasts];
    if (welcome.crane) this.inbox.push(welcome.crane);
    this.portals = [...welcome.portals];
    this.unsubscribe = connection.on((message) => this.receive(message));
  }

  /** Take a seat (queue or invite) and wait for the room's welcome. */
  static async join(server: MatchServer, mode: NetMode, code: string | undefined, name: string, signal: AbortSignal) {
    const ticket = await requestSeat(server, mode, code, signal);
    const connection = new MatchConnection(server, ticket, name);
    const welcome = await new Promise<Extract<ServerMessage, { t: 'welcome' }>>((resolve, reject) => {
      const stop = connection.on((message) => {
        if (message.t === 'welcome') {
          stop();
          resolve(message);
        } else if (message.t === 'error' && message.code === 'closed') {
          stop();
          reject(new Error(`match room refused the seat (${connection.closeReason})`));
        }
      });
      signal.addEventListener('abort', () => {
        stop();
        reject(new DOMException('queue cancelled', 'AbortError'));
      });
    }).catch((error) => {
      connection.dispose();
      throw error;
    });
    return new NetworkMatch(connection, welcome);
  }

  // ---------------------------------------------------------------- room state
  get phase() {
    return this.matchState.phase;
  }

  get match(): Readonly<MatchWire> {
    return this.matchState;
  }

  /** Called once every seat is filled and the loadout window opens. */
  onFound(listener: () => void) {
    if (this.found) listener();
    else this.foundListeners.push(listener);
  }

  /** Roster for `V4Simulation.create`: one human per seat, seat order. */
  simulationRoster(): V4RosterEntry[] {
    const seats = this.mode === '2v2' ? 4 : 2;
    return Array.from({ length: seats }, (_, seat) => {
      const entry = this.roster.find((candidate) => candidate.seat === seat);
      return { name: entry?.name ?? `PLAYER ${seat + 1}`, team: (seat % 2) as 0 | 1, isBot: false };
    });
  }

  enemySeats() {
    const team = this.seat % 2;
    return this.simulationRoster()
      .map((_, seat) => seat)
      .filter((seat) => seat % 2 !== team);
  }

  rivalName() {
    const names = this.enemySeats().map((seat) => this.roster.find((entry) => entry.seat === seat)?.name ?? 'RIVAL');
    return names.join(' + ');
  }

  /** Seconds left in the loadout window, counting on from the last snapshot. */
  phaseSecondsLeft() {
    if (this.matchState.phase !== 'loadout_pick' && this.matchState.phase !== 'countdown') return 0;
    return Math.max(0, this.matchState.left - (performance.now() - this.matchReceivedMs) / 1000);
  }

  /** Every other connected player has locked in. */
  othersLocked() {
    return this.roster.filter((entry) => entry.seat !== this.seat && entry.connected).every((entry) => entry.locked);
  }

  /** Rematch votes from the other players (the end screen counts this player's own click). */
  otherVotes() {
    return this.matchState.votes.filter((seat) => seat !== this.seat).length;
  }

  // ---------------------------------------------------------------- outgoing
  private send(message: Parameters<MatchConnection['send']>[0]) {
    this.sent[message.t] = (this.sent[message.t] ?? 0) + 1;
    this.connection.send(message);
  }

  sendLoadout(picks: readonly [PvpWeaponId, PvpWeaponId], lock: boolean) {
    this.send({ t: 'loadout', primary: picks[0], secondary: picks[1], lock });
  }

  requestRematch() {
    this.send({ t: 'rematch' });
  }

  // ---------------------------------------------------------------- incoming
  private receive(message: ServerMessage) {
    this.received[message.t] = (this.received[message.t] ?? 0) + 1;
    switch (message.t) {
      case 'roster':
        this.roster = message.players;
        return;
      case 'snap':
        this.matchState = message.match;
        this.matchReceivedMs = performance.now();
        for (const player of message.players) {
          this.snapshotPlayers.set(player.seat, player);
          if (player.seat === this.seat || !player.s) continue;
          const buffer = this.buffers.get(player.seat) ?? [];
          if (buffer.length === 0 || player.rt > buffer[buffer.length - 1].rt) buffer.push({ rt: player.rt, s: player.s });
          while (buffer.length > 2 && buffer[0].rt < player.rt - BUFFER_TICKS) buffer.shift();
          this.buffers.set(player.seat, buffer);
        }
        if (!this.found && message.match.phase !== 'waiting') {
          this.found = true;
          for (const listener of this.foundListeners.splice(0)) listener();
        }
        return;
      case 'error':
        if (message.code === 'closed') this.closed = true;
        return;
      case 'welcome':
        this.matchState = message.match;
        this.matchReceivedMs = performance.now();
        for (const blast of message.blasts) if (blast.seq > this.appliedBlasts) this.inbox.push({ t: 'blast', b: blast });
        if (message.crane) this.inbox.push(message.crane);
        return;
      case 'pong':
        return;
      default:
        // Everything that touches the simulation waits for the next frame.
        this.inbox.push(message);
    }
  }

  // ---------------------------------------------------------------- simulation binding
  /** Install the hooks and bring a fresh simulation up to the room's destroyed city. */
  attach(sim: V4Simulation) {
    this.sim = sim;
    sim.combat.localSeat = this.seat;
    sim.combat.trafficAuthority = this.matchState.host === this.seat;
    sim.combat.crane.onRelease = (tick, owner) => {
      if (owner === this.seat) this.send({ t: 'object', kind: 3, id: 0, ev: 'release', tick });
    };
    sim.combat.reportHeat = (cab, amount, charge, impact) => this.send({ t: 'heat', id: cab.id, amount, charge, impact });
    const originalDamage: DamagePlayer = V4Simulation.prototype.damagePlayer.bind(sim);
    sim.damagePlayer = (victim, amount, attacker, cause, source, options = {}) => this.routeDamage(originalDamage, victim, amount, attacker, cause, source, options);
    const director = sim.match;
    director.update = () => {};
    director.settleScores = () => {};
    director.onKo = (victim) => {
      victim.respawnTicks = Math.round(NET_RULES.respawnSec * NET_TICK_HZ);
      victim.pickerOpen = false;
      if (victim.index !== this.seat) return;
      if (this.forcedKo) {
        this.forcedKo = false;
        return;
      }
      const ko = victim.koEvent;
      this.send({ t: 'ko', cause: ko?.cause ?? 'ELIMINATION', killer: ko?.killerIndex ?? -1, speed: quantize(ko?.impactSpeedMps ?? 0, 2) });
    };
    for (const player of sim.players) player.pickerOpen = false;
    this.applyRosterLoadouts();
    this.wrapFracture();
    this.appliedBlasts = 0;
    this.replayBlastLog();
    for (const portal of this.portals) this.applyPortal(portal);
    this.syncMatch();
  }

  private applyRosterLoadouts() {
    const sim = this.sim!;
    for (const entry of this.roster) {
      const player = sim.players[entry.seat];
      if (!player || entry.loadout.primary === entry.loadout.secondary) continue;
      if (player.loadout.primary !== entry.loadout.primary || player.loadout.secondary !== entry.loadout.secondary) sim.setLoadout(entry.seat, entry.loadout);
    }
  }

  private wrapFracture() {
    const sim = this.sim!;
    if (this.wrappedFracture === sim.fracture) return;
    const fracture = sim.fracture;
    const sphere = fracture.carveSphere.bind(fracture);
    const beam = fracture.carveBeam.bind(fracture);
    fracture.carveSphere = (op, cause, instigator = -1) => {
      const routed = this.routeCarve(op, cause, instigator);
      return routed?.kind === 'sphere' ? sphere(routed, cause, instigator) : EMPTY_CARVE;
    };
    fracture.carveBeam = (op, cause, instigator = -1) => {
      const routed = this.routeCarve(op, cause, instigator);
      return routed?.kind === 'beam' ? beam(routed, cause, instigator) : EMPTY_CARVE;
    };
    this.wrappedFracture = fracture;
  }

  /**
   * The carve to run locally, or null to skip it. This player's weapon carves are logged with the
   * room exactly as carved here (rounded to the wire), so every client cuts the same voxels.
   */
  private routeCarve<T extends VoxelCarveOp>(op: T, cause: FractureCause, instigator: number): T | null {
    if (this.applyingRemote || !isBlastCause(cause)) return op;
    const obj = this.sim!.combat.activeObject;
    if (obj) {
      if (this.matchState.phase === 'live' && (obj[0] === 2 ? this.matchState.host === this.seat : instigator === this.seat)) {
        const logged = quantizeOp(op);
        if (logged.kind === 'sphere') this.send({ t: 'blast', op: logged, cause, obj, credit: instigator, fx: { p: logged.center, r: logged.radiusM, source: obj[0] === 1 ? 'canister' : 'cybercab' } });
      }
      // Predict the flash and impulse, but carve only the winning log entry.
      return null;
    }
    if (instigator >= 0 && instigator !== this.seat) return null;
    if (instigator !== this.seat || this.matchState.phase !== 'live') return op;
    const logged = quantizeOp(op);
    const source = FX_SOURCES[cause];
    const center = logged.kind === 'sphere' ? logged.center : logged.end;
    this.send({ t: 'blast', op: logged, cause, fx: source ? { p: center, r: quantize(logged.radiusM, 2), source } : null });
    return logged;
  }

  private routeDamage(original: DamagePlayer, victim: number, amount: number, attacker: number, cause: KoCause, source: Vec3, options: DamageOptions) {
    const sim = this.sim!;
    if (this.applyingRemote) return original(victim, amount, attacker, cause, source, options);
    const obj = sim.combat.activeObject;
    const hostBlast = obj?.[0] === 2 && sim.combat.trafficAuthority;
    if (hostBlast && victim === this.seat) return original(victim, amount, attacker, cause, source, options);
    if (victim !== this.seat) {
      // A rival's health is theirs: claim the hit and show it at once.
      const target = sim.players[victim];
      const claimable = WEAPON_CAUSES.includes(cause) || !options?.structural;
      if ((!hostBlast && attacker !== this.seat) || !claimable || !target?.alive || amount <= 0 || (!hostBlast && !sim.isEnemy(attacker, victim)) || sim.match.phase !== 'live' || target.spawnProtectionTicks > 0) return;
      const shieldBefore = target.shield;
      const dealt = Math.min(amount, target.hp + target.shield);
      const absorbed = Math.min(target.shield, dealt);
      target.shield -= absorbed;
      target.hp = Math.max(0, target.hp - (dealt - absorbed));
      const shieldBroken = shieldBefore > 0 && target.shield <= 0;
      const kind = target.hp <= 0 ? 'ko' : options?.airshot ? 'airshot' : shieldBroken ? 'shield_break' : options?.critical ? 'head' : 'body';
      const hit: Omit<HitWire, 'attacker'> = {
        victim,
        amount: quantize(dealt, 2),
        cause,
        kind,
        critical: options?.critical ?? false,
        airshot: options?.airshot ?? false,
        structural: options?.structural ?? false,
        src: quantizeVec3(source),
      };
      this.send({ t: 'hit', ...hit, obj });
      sim.players[this.seat].stats.damageDealt += dealt;
      sim.emitCombat({ kind: 'damage', victim, attacker, amount: dealt, cause, hit: kind, shieldBroken, tick: sim.tick });
      return;
    }
    // Rival weapons reach this player only as claims the room validated.
    if (attacker >= 0 && attacker !== this.seat && (WEAPON_CAUSES.includes(cause) || !options?.structural)) return;
    return original(victim, amount, attacker, cause, source, options);
  }

  // ---------------------------------------------------------------- per frame
  /** Mirror the room's phase, clocks, scores, votes and kill feed into the local director. */
  private syncMatch() {
    const sim = this.sim!;
    const director = sim.match;
    const state = this.matchState;
    const elapsed = (performance.now() - this.matchReceivedMs) / 1000;
    const phase = localPhase(state.phase);
    if (director.phase !== phase) {
      const previous = director.phase;
      director.phase = phase;
      director.phaseStartTick = sim.tick;
      this.synthetic.push({ kind: 'phase_change', phase, previous, tick: sim.tick });
      if (phase === 'match_end') this.synthetic.push({ kind: 'match_end', winnerTeam: state.winner, scores: [state.scores[0], state.scores[1]], tick: sim.tick });
    }
    director.phaseEndTick = phase === 'loadout_pick' || phase === 'countdown' ? sim.tick + Math.round(Math.max(0, state.left - elapsed) * NET_TICK_HZ) : -1;
    director.clockTicks = Math.round((state.clock + (state.phase === 'live' ? elapsed : 0)) * NET_TICK_HZ);
    director.overtime = state.overtime;
    director.scores = [state.scores[0], state.scores[1]];
    director.winnerTeam = state.winner;
    director.matchesPlayed = state.matches;
    director.rematchReady.clear();
    for (const seat of state.votes) director.rematchReady.add(seat);
    director.killFeed.splice(0, director.killFeed.length, ...state.feed);
  }

  /**
   * Run this frame: apply what the room sent, step the simulation with puppets in place, and
   * report this player. Returns the frame's events for the presentation layer.
   */
  advance(frameSeconds: number, input: V4PlayerInput): V4SimEvent[] {
    const sim = this.sim!;
    this.wrapFracture();
    this.syncMatch();
    sim.combat.trafficAuthority = this.matchState.host === this.seat;
    this.applyInbox();
    // Taps between ticks reach the first tick of the frame; later ticks see held buttons only.
    for (const field of BUTTON_FIELDS) this.latched[field] ||= input[field];
    if (input.selectSlot) this.latched.selectSlot = input.selectSlot;
    this.latched.wheelSteps += input.wheelSteps;
    let first = true;
    sim.advance(frameSeconds, () => {
      this.placePuppets();
      const inputs: V4PlayerInput[] = sim.players.map((player) =>
        player.index === this.seat ? input : { ...NEUTRAL_INPUT, yaw: player.mover.yaw, pitch: player.mover.pitch }
      );
      if (first) {
        const merged = { ...input, selectSlot: this.latched.selectSlot, wheelSteps: this.latched.wheelSteps };
        for (const field of BUTTON_FIELDS) merged[field] = input[field] || this.latched[field];
        inputs[this.seat] = merged;
        this.latched = { ...NEUTRAL_INPUT };
        first = false;
      }
      return inputs;
    });
    this.afterStep();
    const events = this.filterLocal(sim.drainEvents());
    this.report(frameSeconds);
    return [...this.synthetic.splice(0), ...events];
  }

  private applyInbox() {
    const sim = this.sim!;
    for (const message of this.inbox.splice(0)) {
      switch (message.t) {
        case 'blast':
          if (!this.blastLog.some((entry) => entry.seq === message.b.seq)) this.blastLog.push(message.b);
          this.replayBlastLog(true);
          break;
        case 'hit':
          if (message.victim === this.seat) this.applyHit(message);
          break;
        case 'ko':
          this.applyKo(message);
          break;
        case 'fire': {
          const proj = message.proj;
          if (proj) sim.combat.launchProjectile(proj.kind === 1 ? 'mortar_shell' : 'rocket', message.seat, proj.p, proj.v);
          this.synthetic.push({ kind: 'weapon_fired', player: message.seat, weapon: message.weapon, origin: message.o, direction: message.d, tick: sim.tick });
          break;
        }
        case 'trace':
          this.synthetic.push({ kind: 'hitscan', player: message.seat, weapon: message.weapon, from: message.from, to: message.to, hit: 'none', tick: sim.tick });
          break;
        case 'c4':
          this.synthetic.push({ kind: 'c4', event: message.kind, chargeId: message.id, player: message.seat, position: message.p, tick: sim.tick });
          break;
        case 'portal':
          this.portals = [...this.portals.filter((entry) => entry.seat !== message.p.seat || entry.end !== message.p.end), message.p];
          this.applyPortal(message.p);
          break;
        case 'object':
          sim.combat.crane.release(message.tick, message.seat, true);
          break;
        case 'heat': {
          const cab = sim.traffic.cabs.find(c => c.id === message.id);
          if (!cab || !sim.combat.trafficAuthority) break;
          if (cab.mode === 'driving') sim.traffic.wreckCab(cab, [0, 0, 0], 'impact', sim.trafficEmitter);
          sim.traffic.heatCab(cab, message.amount, message.seat, sim.tick, message.charge);
          if (message.impact && cab.thermal === 'venting' && sim.tick - cab.ventTick >= 60) cab.fuseTick = sim.tick;
          break;
        }
        case 'traffic':
          if (this.matchState.host !== this.seat) this.applyTraffic(message.traffic);
          break;
        case 'rematch':
          this.rematch();
          break;
        case 'correct':
          sim.placePlayer(this.seat, message.p, sim.players[this.seat].mover.yaw, message.v, sim.players[this.seat].mover.pitch);
          this.teleports++;
          break;
      }
    }
  }

  /** Apply every logged blast this simulation has not carved yet, in log order. */
  private replayBlastLog(live = false) {
    const sim = this.sim!;
    this.blastLog.sort((a, b) => a.seq - b.seq);
    for (const blast of this.blastLog) {
      if (blast.seq <= this.appliedBlasts) continue;
      this.appliedBlasts = blast.seq;
      // This player's own carves already happened when they were made.
      if (blast.obj?.[0] === 1) {
        const elapsed = Math.max(0, Math.round(this.connection.serverTick()) - blast.tick);
        sim.combat.canisters.consume(blast.obj[1], sim.tick - elapsed);
      } else if (blast.obj?.[0] === 2) {
        const cab = sim.traffic.cabs.find(c => c.id === blast.obj![1]);
        if (cab) sim.combat.burnCab(cab);
      } else if (blast.seat === this.seat && live) continue;
      this.applyingRemote = true;
      const op = blast.op;
      if (op.kind === 'sphere') sim.fracture.carveSphere(op, blast.cause, blast.seat);
      else sim.fracture.carveBeam(op, blast.cause, blast.seat);
      const center = op.kind === 'sphere' ? op.center : lerpVec(op.start, op.end, 0.5);
      sim.markGroundDirty(center[0], center[2], op.radiusM * 1.2);
      this.applyingRemote = false;
      if (!live) {
        this.replayed = true;
        continue;
      }
      // A rival round already flying here brings its own flash and push when it lands.
      if (blast.seat !== this.seat && blast.fx && (blast.obj || !sim.combat.projectiles.some((projectile) => projectile.owner === blast.seat))) this.remoteExplosion(blast);
    }
  }

  private remoteExplosion(blast: BlastWire) {
    const sim = this.sim!;
    const fx = blast.fx!;
    const tuning = blast.obj?.[0] === 1 ? { blastRadius: 5, knockback: 16 } : blast.obj?.[0] === 2 ? { blastRadius: 6, knockback: 18 } : BLAST_TUNING[fx.source as keyof typeof BLAST_TUNING];
    this.synthetic.push({ kind: 'explosion', position: fx.p, radius: fx.r, blastRadius: tuning?.blastRadius, strength: blast.op.strength, owner: blast.seat, source: fx.source, tick: sim.tick });
    const me = sim.players[this.seat];
    if (!tuning || !me.alive) return;
    const center = bodyCenter(me.mover);
    const offset: Vec3 = [center[0] - fx.p[0], center[1] - fx.p[1], center[2] - fx.p[2]];
    const distance = Math.hypot(...offset);
    if (distance >= tuning.blastRadius) return;
    const direction: Vec3 = distance > 1e-4 ? [offset[0] / distance, offset[1] / distance, offset[2] / distance] : [0, 1, 0];
    const push = tuning.knockback * (1 - distance / tuning.blastRadius);
    applyKnockback(me.mover, [direction[0] * push, direction[1] * push, direction[2] * push]);
    sim.creditPlayer(this.seat, blast.seat);
  }

  private applyHit(hit: Extract<ServerMessage, { t: 'hit' }>) {
    const sim = this.sim!;
    const me = sim.players[this.seat];
    this.applyingRemote = true;
    sim.damagePlayer(this.seat, hit.airshot ? me.hp + me.shield : hit.amount, hit.attacker, hit.cause, hit.src, { critical: hit.critical, airshot: hit.airshot, structural: hit.structural });
    this.applyingRemote = false;
  }

  private applyKo(ko: Extract<ServerMessage, { t: 'ko' }>) {
    const sim = this.sim!;
    const victim = sim.players[ko.victim];
    if (!victim) return;
    if (ko.victim === this.seat) {
      // The room KO'd this player (validated damage it never reported): follow it.
      if (victim.alive && !victim.pendingKo) {
        this.forcedKo = true;
        victim.pendingKo = { cause: ko.cause, killer: ko.killer, impactSpeedMps: ko.speed };
      }
      return;
    }
    victim.alive = false;
    this.synthetic.push({ kind: 'ko', victim: ko.victim, killer: ko.killer, cause: ko.cause, position: [...victim.mover.position], impactSpeedMps: ko.speed, tick: sim.tick });
  }

  private applyPortal(portal: PortalWire) {
    const sim = this.sim;
    if (!sim || portal.seat === this.seat || !sim.players[portal.seat]) return;
    sim.combat.setPortal(portal.seat, portal.end, portal.c, portal.n);
  }

  private applyTraffic(traffic: TrafficWire) {
    const traffic_ = this.sim!.traffic;
    for (const [id, distance, speed, wrecked, thermal, fuse] of traffic.cabs) {
      const cab = traffic_.cabs.find((candidate) => candidate.id === id);
      if (!cab) continue;
      const sim = this.sim!;
      if (wrecked && cab.mode === 'driving') traffic_.wreckCab(cab, [0, 0, 0], 'impact', sim.trafficEmitter);
      if (thermal === 2) sim.combat.burnCab(cab);
      if (thermal === 1 && fuse !== undefined && cab.thermal !== 'burnt') {
        if (cab.thermal !== 'venting') cab.ventTick = sim.tick;
        cab.thermal = 'venting';
        cab.heat = 1;
        cab.fuseTick = sim.tick + fuse - sim.liveTick;
      }
      if (wrecked || cab.mode !== 'driving') continue;
      if (Math.abs(cab.distance - distance) > TRAFFIC_TOLERANCE_M) cab.distance = distance;
      cab.speed = speed;
    }
    for (const [index, z, direction, derailed] of traffic.cars) {
      const car = traffic_.cableCars[index];
      if (!car || derailed || car.mode === 'derailed') continue;
      if (Math.abs(car.z - z) > TRAFFIC_TOLERANCE_M) car.z = z;
      car.direction = direction;
    }
  }

  private rematch() {
    const sim = this.sim!;
    sim.resetMap();
    this.wrapFracture();
    this.blastLog = [];
    this.portals = [];
    this.appliedBlasts = 0;
    for (const player of sim.players) {
      player.stats = { kos: 0, deaths: 0, damageDealt: 0, voxelsDestroyed: 0 };
      player.koEvent = null;
      player.damageEvents = [];
    }
    sim.respawnPlayer(this.seat);
    this.teleports++;
  }

  /** Remote seats sit where the room last saw them, `NET_INTERPOLATION_DELAY_SEC` ago. */
  private placePuppets() {
    const sim = this.sim!;
    const renderTick = this.connection.serverTick() - NET_INTERPOLATION_DELAY_SEC * NET_TICK_HZ;
    for (const player of sim.players) {
      if (player.index === this.seat) continue;
      const snapshot = this.snapshotPlayers.get(player.index);
      const sample = this.sample(player.index, renderTick);
      this.placeCarry(player.index, sample?.cn);
      if (sample) {
        const mover = player.mover;
        const teleported = this.lastTeleport.get(player.index) !== sample.tp;
        this.lastTeleport.set(player.index, sample.tp);
        mover.position = [...sample.p];
        if (teleported) player.previousPosition = [...sample.p];
        mover.velocity = [...sample.v];
        mover.yaw = sample.yaw;
        mover.pitch = sample.pitch;
        mover.state = sample.ms;
        mover.sliding = sample.ms === 'sliding';
        mover.crouched = sample.cr;
        mover.grounded = GROUNDED_STATES.has(sample.ms);
        mover.grapple.active = sample.g !== null;
        if (sample.g) mover.grapple.anchor = [...sample.g];
        player.activeSlot = sample.slot;
      }
      if (snapshot) {
        player.alive = snapshot.alive && (snapshot.s?.alive ?? true);
        player.hp = snapshot.hp;
        player.shield = snapshot.sh;
      }
      player.respawnTicks = 0;
      player.pendingKo = null;
    }
  }

  private sample(seat: number, renderTick: number): PlayerStateWire | null {
    const buffer = this.buffers.get(seat);
    if (!buffer || buffer.length === 0) return null;
    if (!Number.isFinite(renderTick) || renderTick >= buffer[buffer.length - 1].rt) {
      const newest = buffer[buffer.length - 1];
      const ahead = Number.isFinite(renderTick) ? Math.min(EXTRAPOLATE_TICKS, renderTick - newest.rt) / NET_TICK_HZ : 0;
      const s = newest.s;
      return ahead > 0 && s.alive ? { ...s, p: [s.p[0] + s.v[0] * ahead, s.p[1] + s.v[1] * ahead, s.p[2] + s.v[2] * ahead] } : s;
    }
    if (renderTick <= buffer[0].rt) return buffer[0].s;
    let index = buffer.length - 2;
    while (index > 0 && buffer[index].rt > renderTick) index--;
    const a = buffer[index],
      b = buffer[index + 1];
    // Portal exits and respawns snap: never streak a body across the city.
    if (a.s.tp !== b.s.tp) return a.s;
    const t = (renderTick - a.rt) / Math.max(1, b.rt - a.rt);
    let cn = b.s.cn;
    const prior = a.s.cn;
    if (cn && prior && prior[0] === cn[0] && prior[5] === cn[5] && Math.hypot(prior[1] - cn[1], prior[2] - cn[2], prior[3] - cn[3]) < 5) {
      cn = [...cn];
      for (const axis of [1, 2, 3] as const) cn[axis] = lerp(prior[axis], cn[axis], t);
    }
    return {
      ...b.s,
      cn,
      p: lerpVec(a.s.p, b.s.p, t),
      v: lerpVec(a.s.v, b.s.v, t),
      yaw: lerp(a.s.yaw, shortestAngle(a.s.yaw, b.s.yaw), t),
      pitch: lerp(a.s.pitch, b.s.pitch, t),
      g: b.s.g && a.s.g ? lerpVec(a.s.g, b.s.g, t) : b.s.g,
    };
  }

  /** Restore what the local step may have changed about rivals, and keep every scoreline the room's. */
  private afterStep() {
    const sim = this.sim!;
    for (const player of sim.players) {
      const snapshot = this.snapshotPlayers.get(player.index);
      if (!snapshot) continue;
      player.stats.kos = snapshot.kos;
      player.stats.deaths = snapshot.deaths;
      if (player.index !== this.seat) {
        player.stats.damageDealt = snapshot.damage;
        player.alive = snapshot.alive && (snapshot.s?.alive ?? true);
        player.respawnTicks = 0;
        player.pendingKo = null;
        const loadout = snapshot.loadout;
        if (loadout.primary !== loadout.secondary && (player.loadout.primary !== loadout.primary || player.loadout.secondary !== loadout.secondary)) sim.setLoadout(player.index, loadout);
      }
    }
    const me = sim.players[this.seat];
    if (me.alive && !this.wasAlive) this.teleports++;
    this.wasAlive = me.alive;
  }

  /** Drop what the room decides instead, and report this player's own actions. */
  private filterLocal(events: V4SimEvent[]) {
    const sim = this.sim!;
    const kept: V4SimEvent[] = [];
    for (const event of events) {
      switch (event.kind) {
        case 'weapon_fired':
          if (event.player === this.seat) {
            const round = sim.combat.projectiles.find((projectile) => projectile.owner === this.seat && projectile.spawnTick === event.tick && (projectile.kind === 'rocket' || projectile.kind === 'mortar_shell'));
            const proj = round ? { kind: (round.kind === 'mortar_shell' ? 1 : 0) as 0 | 1, p: quantizeVec3(round.position), v: quantizeVec3(round.velocity) } : null;
            this.send({ t: 'fire', weapon: event.weapon, o: quantizeVec3(event.origin), d: quantizeVec3(event.direction, 4), proj });
          }
          break;
        case 'hitscan':
          if (event.player === this.seat) this.send({ t: 'trace', weapon: event.weapon, from: quantizeVec3(event.from), to: quantizeVec3(event.to) });
          break;
        case 'portal_placed':
          if (event.player === this.seat) this.send({ t: 'portal', end: event.end, c: quantizeVec3(event.center), n: quantizeVec3(event.normal, 4) });
          break;
        case 'c4':
          if (event.player === this.seat) this.send({ t: 'c4', kind: event.event, id: event.chargeId, p: quantizeVec3(event.position) });
          break;
        case 'portal_traversal':
          if (event.entity === 'player' && event.id === this.seat) this.teleports++;
          break;
        case 'ko':
          // Rival KOs arrive from the room, credited and scored.
          if (event.victim !== this.seat) continue;
          break;
        case 'phase_change':
        case 'match_end':
          continue;
      }
      kept.push(event);
    }
    return kept;
  }

  private placeCarry(seat: number, pose?: CarryWire) {
    const sim = this.sim!;
    const puppet = (body: R.RigidBody) => {
      if (!pose) return;
      const target = { x: pose[1], y: pose[2], z: pose[3] };
      body.setBodyType(R.RigidBodyType.KinematicPositionBased, true);
      const from = body.translation();
      const distance = Math.hypot(from.x - target.x, from.y - target.y, from.z - target.z);
      if (distance > 3) body.setTranslation(target, true);
      else if (distance > 0.001 && pose[4] === 1) {
        const angle = distance * 1.25;
        const rotation = body.rotation();
        const c = Math.cos(angle), s = Math.sin(angle);
        body.setNextKinematicRotation({ x: rotation.x * c + rotation.w * s, y: rotation.y * c - rotation.z * s,
          z: rotation.z * c + rotation.y * s, w: rotation.w * c - rotation.x * s });
      }
      body.setNextKinematicTranslation(target);
    };
    for (const item of sim.combat.canisters.items.values()) {
      if (pose && !pose[5] && pose[0] === item.id && item.live && item.holder !== this.seat) {
        item.puppet = seat;
        item.holder = pose[4] === 1 ? -1 : seat;
        if (pose[4] !== 0) item.open(seat, sim.tick);
        if (pose[4] === 1) item.thrower = seat;
        puppet(item.body);
      } else if (item.puppet === seat) {
        item.puppet = item.holder = -1;
        if (item.live) item.body.setBodyType(R.RigidBodyType.Dynamic, true);
      }
    }
    for (const cab of sim.traffic.cabs) {
      if (pose?.[5] === 2 && pose[0] === cab.id && (cab.thermal !== 'burnt' || cab.fuseTick + 30 < sim.tick)) {
        if (cab.mode === 'driving') sim.traffic.wreckCab(cab, [0, 0, 0], 'sling', sim.trafficEmitter);
        cab.puppet = seat;
        cab.creditPlayer = seat;
        cab.creditUntilTick = sim.tick + 240;
        puppet(cab.body);
      } else if (cab.puppet === seat) {
        cab.puppet = -1;
        cab.body.setBodyType(R.RigidBodyType.Dynamic, true);
      }
    }
  }

  private carryPose(): CarryWire | undefined {
    const sim = this.sim!;
    const held = sim.combat.heldBody(sim.players[this.seat]);
    const pose = (id: number, p: Vec3, state: 0 | 1 | 2): CarryWire => [id, ...quantizeVec3(p, 2), state];
    for (const item of sim.combat.canisters.items.values()) {
      if (!item.live || item.puppet >= 0) continue;
      if (item.body === held) return pose(item.id, item.position, item.openedTick < 0 ? 0 : 2);
      if (!held && sim.combat.thrown.get(thrownKey('canister', item.id))?.owner === this.seat) return pose(item.id, item.position, 1);
    }
    for (const cab of sim.traffic.cabs) {
      if (cab.body !== held && (held || sim.combat.thrown.get(thrownKey('cybercab', cab.id))?.owner !== this.seat)) continue;
      const cn = pose(cab.id, cab.position, held ? 0 : 1);
      cn[5] = 2;
      return cn;
    }
  }

  private report(frameSeconds: number) {
    const sim = this.sim!;
    this.stateClock += frameSeconds;
    if (this.stateClock >= 1 / NET_SNAPSHOT_HZ) {
      this.stateClock %= 1 / NET_SNAPSHOT_HZ;
      const me = sim.players[this.seat];
      const mover = me.mover;
      const c4: ChargeWire[] = sim.combat.charges
        .filter((charge) => charge.owner === this.seat)
        .map((charge) => [charge.id, quantize(charge.position[0]), quantize(charge.position[1]), quantize(charge.position[2]), charge.mount ? 1 : 0, charge.armed ? 1 : 0]);
      this.send({
        t: 'state',
        s: {
          p: quantizeVec3(mover.position),
          v: quantizeVec3(mover.velocity),
          yaw: quantize(mover.yaw, 4),
          pitch: quantize(mover.pitch, 4),
          ms: mover.state,
          cr: mover.crouched || mover.sliding,
          slot: me.activeSlot,
          g: mover.grapple.active ? quantizeVec3(mover.grapple.anchor) : null,
          tp: this.teleports,
          alive: me.alive,
          hp: quantize(me.hp, 2),
          sh: quantize(me.shield, 2),
          c4,
          cn: this.carryPose(),
        },
      });
    }
    if (this.matchState.host === this.seat) {
      this.trafficClock += frameSeconds;
      if (this.trafficClock >= 1 / TRAFFIC_HZ) {
        this.trafficClock %= 1 / TRAFFIC_HZ;
        const traffic = sim.traffic;
        this.send({
          t: 'traffic',
          traffic: {
            cabs: traffic.cabs.map((cab) => {
              const row: TrafficWire['cabs'][number] = [cab.id, quantize(cab.distance, 2), quantize(cab.speed, 2), cab.mode === 'wrecked' ? 1 : 0, cab.thermal === 'venting' ? 1 : cab.thermal === 'burnt' ? 2 : 0];
              if (cab.thermal === 'venting') row[5] = sim.liveTick + cab.fuseTick - sim.tick;
              return row;
            }),
            cars: traffic.cableCars.map((car) => [car.index, quantize(car.z, 2), car.direction, car.mode === 'derailed' ? 1 : 0]),
          },
        });
      }
    }
  }

  /** Rival C4 joins the render snapshot; their bodies and rounds are already in the simulation. */
  decorate(snapshot: V4RenderSnapshot) {
    for (const [seat, player] of this.snapshotPlayers) {
      if (seat === this.seat || !player.s) continue;
      for (const [id, x, y, z, stuck, armed] of player.s.c4) snapshot.charges.push({ id: 1_000_000 * (seat + 1) + id, owner: seat, position: [x, y, z], stuck: stuck === 1, armed: armed === 1 });
    }
    return snapshot;
  }

  /** True once after a late-join or reconnect replay carved the logged city. */
  consumeReplay() {
    const replayed = this.replayed;
    this.replayed = false;
    return replayed;
  }

  inspect(): NetworkMatchInspection {
    return {
      room: this.room,
      code: this.code,
      seat: this.seat,
      mode: this.mode,
      phase: this.matchState.phase,
      scores: [this.matchState.scores[0], this.matchState.scores[1]],
      winner: this.matchState.winner,
      votes: this.matchState.votes.length,
      blastsInLog: this.blastLog.length,
      blastsApplied: this.appliedBlasts,
      lastBlast: this.blastLog[this.blastLog.length - 1] ?? null,
      remote: this.roster
        .filter((entry) => entry.seat !== this.seat)
        .map((entry) => {
          const buffer = this.buffers.get(entry.seat);
          const snapshot = this.snapshotPlayers.get(entry.seat);
          return {
            seat: entry.seat,
            name: entry.name,
            position: this.sim ? ([...this.sim.players[entry.seat].mover.position] as Vec3) : null,
            samples: buffer?.length ?? 0,
            alive: snapshot?.alive ?? true,
            locked: entry.locked,
          };
        }),
      connection: this.connection.status,
      sent: { ...this.sent },
      received: { ...this.received },
    };
  }

  dispose() {
    this.unsubscribe();
    this.connection.dispose();
    this.sim = null;
  }
}

function quantizeOp<T extends VoxelCarveOp>(op: T): T {
  return op.kind === 'sphere'
    ? { ...op, center: quantizeVec3(op.center), radiusM: quantize(op.radiusM), strength: quantize(op.strength) }
    : { ...op, start: quantizeVec3((op as Extract<VoxelCarveOp, { kind: 'beam' }>).start), end: quantizeVec3((op as Extract<VoxelCarveOp, { kind: 'beam' }>).end), radiusM: quantize(op.radiusM), strength: quantize(op.strength) };
}
