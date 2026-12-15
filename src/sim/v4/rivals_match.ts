/**
 * Match flow for Rumble v4.
 *
 * flythrough_start -> loadout_pick (2 s, any two weapons, zero confirm) -> countdown (3 s, look and
 * swap) -> live, where a downed player returns after 2.5 s while play continues ([M] changes the
 * kit) -> match_end at 5 KOs (1v1) / 8 KOs (2v2) -> rematch: clean map reset, kits kept, countdown.
 *
 * Map destruction is never reset between KOs; only `resetMap` on rematch restores the city.
 * Bell Exchange holds a fixed afternoon. The procedural test city cycles through the presets.
 */
import { ExchangeEncounters, type EncounterWorld } from '../../game/city/exchange_encounters.ts';
import {
  WEAPON_CATALOG,
  type KoCause,
  type LoadoutSlot,
  type PvpWeaponId,
  type V4KillFeedEntry,
  type V4MatchMode,
  type V4MatchPhase,
  type V4WeaponId,
} from '../../shared/v4_protocol.ts';
import { hashUnit3, type StateHasher } from './deterministic_random.ts';
import type { CombatEvent, V4PlayerRuntime } from './simulation_types.ts';
import { TICKS_PER_SECOND } from './vector_math.ts';

export const MATCH_RULES = {
  loadoutPickSec: 2,
  countdownSec: 3,
  respawnSec: 2.5,
  timeLimitSec: 180,
  koTarget: { solo: 0, '1v1': 5, '2v2': 8 } as Record<V4MatchMode, number>,
  /** Full Control -> Preset A -> Control weather cycle. */
  weatherCycleSec: 240,
  killFeedLength: 6,
  /** Seconds a hit keeps credit for a later physics KO (bay dunk, slam, crush). */
  creditWindowSec: 4,
} as const;

export interface MatchHost extends EncounterWorld {
  readonly tick: number;
  readonly seed: number;
  readonly players: V4PlayerRuntime[];
  respawnPlayer(index: number): void;
  resetMap(): void;
  emitCombat(event: CombatEvent): void;
}

const ticks = (seconds: number) => Math.round(seconds * TICKS_PER_SECOND);

export class MatchDirector {
  phase: V4MatchPhase = 'flythrough_start';
  phaseStartTick = 0;
  phaseEndTick = -1;
  /** Live match clock in ticks (pauses outside `live`). */
  clockTicks = 0;
  overtime = false;
  scores: [number, number] = [0, 0];
  winnerTeam = -1;
  matchesPlayed = 0;
  readonly rematchReady = new Set<number>();
  readonly killFeed: V4KillFeedEntry[] = [];
  private nextFeedId = 1;
  readonly encounters?: ExchangeEncounters;
  private readonly initialSpawns;

  constructor(
    readonly host: MatchHost,
    readonly mode: V4MatchMode
  ) {
    this.initialSpawns = host.layout.teamSpawns.map((spawns) => spawns.slice());
    if (host.layout.cableRoute) this.encounters = new ExchangeEncounters(host);
  }

  get koTarget() {
    return MATCH_RULES.koTarget[this.mode];
  }

  /** Control (0) -> Preset A golden hour (1) -> Control, continuous over total sim time. */
  weatherPhase(tick = this.host.tick) {
    if (this.encounters) return 0;
    return 0.5 - 0.5 * Math.cos((2 * Math.PI * tick) / (MATCH_RULES.weatherCycleSec * TICKS_PER_SECOND));
  }

  phaseTimeLeftSec() {
    if (this.phase === 'live' && this.mode !== 'solo') return this.overtime ? 0 : Math.max(0, MATCH_RULES.timeLimitSec - this.clockTicks / TICKS_PER_SECOND);
    if (this.phaseEndTick < 0) return 0;
    return Math.max(0, (this.phaseEndTick - this.host.tick) / TICKS_PER_SECOND);
  }

  private enter(phase: V4MatchPhase, durationSec: number | null) {
    const previous = this.phase;
    this.phase = phase;
    if (phase === 'live' && this.encounters) this.host.traffic.departureTick = this.host.tick + ticks(4);
    this.phaseStartTick = this.host.tick;
    this.phaseEndTick = durationSec === null ? -1 : this.host.tick + ticks(durationSec);
    this.host.emitCombat({ kind: 'phase_change', phase, previous, tick: this.host.tick });
  }

  /** Start overlay click (1v1 DUEL / 2v2 DUEL / SOLO SANDBOX). */
  begin() {
    if (this.phase !== 'flythrough_start') return;
    this.openPickers();
    this.enter('loadout_pick', MATCH_RULES.loadoutPickSec);
  }

  private openPickers() {
    for (const player of this.host.players) {
      player.pendingPicks = [];
      player.pickerOpen = !player.isBot;
      if (player.isBot) this.botPick(player);
    }
  }

  /** Deterministic bot kit: the launcher plus one of the other direct-fire weapons. */
  private botPick(player: V4PlayerRuntime) {
    const options: PvpWeaponId[] = ['kinetic_carbine', 'frag_mortar', 'thermal_cutter'];
    const index = Math.floor(hashUnit3(player.index, 2, this.matchesPlayed, this.host.seed) * options.length) % options.length;
    player.loadout = { primary: 'rocket_launcher', secondary: options[index] };
  }

  /** Whether a player may change kit right now ([M] quick switch, picker, or solo hot-swap). */
  canSwap(player: V4PlayerRuntime) {
    if (this.mode === 'solo') return true;
    if (this.phase === 'loadout_pick' || this.phase === 'countdown') return true;
    if (this.phase === 'live') return !player.alive;
    return false;
  }

  openQuickSwap(player: V4PlayerRuntime) {
    if (!this.canSwap(player)) return false;
    player.pickerOpen = true;
    player.pendingPicks = [];
    return true;
  }

  /**
   * One click on a weapon tile; it equips at once and there is no confirm button. Without a slot
   * the first click fills primary and the second secondary (Solo Sandbox: the active slot). Picking
   * the weapon held in the other slot swaps the two. Returns false when the item or the moment is
   * not valid.
   */
  pick(player: V4PlayerRuntime, weapon: V4WeaponId, slot?: LoadoutSlot) {
    if (!this.canSwap(player) || (!player.pickerOpen && this.mode !== 'solo')) return false;
    const entry = WEAPON_CATALOG.find((candidate) => candidate.id === weapon);
    if (!entry || (!entry.pvp && this.mode !== 'solo')) return false;
    let target = slot;
    if (!target) {
      if (this.mode === 'solo') target = player.activeSlot;
      else {
        if (player.pendingPicks.includes(weapon)) return false;
        target = player.pendingPicks.length === 0 ? 'primary' : 'secondary';
      }
    }
    const other: LoadoutSlot = target === 'primary' ? 'secondary' : 'primary';
    const loadout = { ...player.loadout };
    if (loadout[other] === weapon) loadout[other] = loadout[target];
    loadout[target] = weapon;
    player.loadout = loadout;
    player.pendingPicks = [...player.pendingPicks.filter((picked) => picked !== weapon), weapon];
    if (player.pendingPicks.includes(loadout.primary) && player.pendingPicks.includes(loadout.secondary)) {
      player.pendingPicks = [];
      player.pickerOpen = this.mode === 'solo';
      if (this.mode !== 'solo' && this.phase === 'loadout_pick' && this.host.players.every((candidate) => candidate.isBot || !candidate.pickerOpen))
        this.enter('countdown', MATCH_RULES.countdownSec);
    }
    return true;
  }

  /** Rematch vote from the match_end screen (bots vote automatically). */
  requestRematch(playerIndex: number) {
    if (this.phase !== 'match_end') return false;
    this.rematchReady.add(playerIndex);
    return true;
  }

  get rematchReadyCount() {
    return this.rematchReady.size;
  }

  /** Movement and weapons are live for this player. */
  allowsAction(player: V4PlayerRuntime) {
    return player.alive && this.phase === 'live';
  }

  /** Per-tick phase timers. Runs at the start of every tick. */
  update() {
    const tick = this.host.tick;
    switch (this.phase) {
      case 'flythrough_start':
        return;
      case 'loadout_pick':
        if (tick >= this.phaseEndTick) {
          // Unpicked slots keep the last kit (or the default kit on the first match).
          for (const player of this.host.players) player.pickerOpen = this.mode === 'solo';
          if (this.mode === 'solo') this.enter('live', null);
          else this.enter('countdown', MATCH_RULES.countdownSec);
        }
        return;
      case 'countdown':
        if (tick >= this.phaseEndTick) {
          for (const player of this.host.players) if (this.mode !== 'solo') player.pickerOpen = false;
          this.enter('live', null);
        }
        return;
      case 'live':
        this.encounters?.update(this.mode === 'solo');
        if (this.mode === 'solo') return;
        this.clockTicks++;
        if (!this.overtime && this.clockTicks >= ticks(MATCH_RULES.timeLimitSec)) {
          if (this.scores[0] !== this.scores[1]) this.finish(this.scores[0] > this.scores[1] ? 0 : 1);
          else this.overtime = true;
        }
        return;
      case 'match_end':
        for (const player of this.host.players) if (player.isBot) this.rematchReady.add(player.index);
        if (this.rematchReady.size >= this.host.players.length) this.rematch();
        return;
    }
  }

  private finish(winnerTeam: number) {
    this.winnerTeam = winnerTeam;
    this.rematchReady.clear();
    this.enter('match_end', null);
    this.host.emitCombat({ kind: 'match_end', winnerTeam, scores: [this.scores[0], this.scores[1]], tick: this.host.tick });
  }

  private rematch() {
    this.host.resetMap();
    this.encounters?.reset();
    for (const team of [0, 1]) this.host.layout.teamSpawns[team] = this.initialSpawns[team].slice();
    this.scores = [0, 0];
    this.clockTicks = 0;
    this.overtime = false;
    this.winnerTeam = -1;
    this.rematchReady.clear();
    this.killFeed.length = 0;
    this.matchesPlayed++;
    // Kits are retained and play goes straight to the countdown.
    for (const player of this.host.players) {
      player.stats = { kos: 0, deaths: 0, damageDealt: 0, voxelsDestroyed: 0 };
      player.shotsFired = 0;
      player.shotsHit = 0;
      player.koEvent = null;
      player.pendingPicks = [];
      this.host.respawnPlayer(player.index);
    }
    this.enter('countdown', MATCH_RULES.countdownSec);
  }

  /** Called by the simulation for each KO of a tick. `killer` is null for the environment. */
  onKo(victim: V4PlayerRuntime, killer: V4PlayerRuntime | null, cause: KoCause) {
    const tick = this.host.tick;
    this.encounters?.recordDeath(victim.mover.position);
    this.killFeed.push({
      id: this.nextFeedId++,
      killer: killer ? killer.name : 'San Francisco',
      victim: victim.name,
      cause,
      timestampMs: Math.round((tick * 1000) / TICKS_PER_SECOND),
    });
    while (this.killFeed.length > MATCH_RULES.killFeedLength) this.killFeed.shift();
    victim.respawnTicks = ticks(MATCH_RULES.respawnSec);
    victim.pickerOpen = this.mode === 'solo';
    if (this.mode === 'solo' || this.phase !== 'live') return;
    // Self KOs and environment KOs score for the other team.
    const scoringTeam = killer && killer.team !== victim.team ? killer.team : victim.team === 0 ? 1 : 0;
    this.scores[scoringTeam]++;
  }

  /** Decide the match once every KO of the tick has been scored. A tie at the target goes to overtime. */
  settleScores() {
    if (this.mode === 'solo' || this.phase !== 'live') return;
    const [first, second] = this.scores;
    const reached = Math.max(first, second) >= this.koTarget;
    if ((reached || this.overtime) && first !== second) this.finish(first > second ? 0 : 1);
    else if (reached) this.overtime = true;
  }

  hashInto(hasher: StateHasher) {
    hasher.addString(this.phase);
    hasher.addInteger(this.phaseEndTick);
    hasher.addInteger(this.clockTicks);
    hasher.addInteger(this.scores[0]);
    hasher.addInteger(this.scores[1]);
    hasher.addInteger(this.winnerTeam);
    hasher.addInteger(this.matchesPlayed);
    hasher.addBoolean(this.overtime);
    hasher.addInteger(this.nextFeedId);
  }
}
