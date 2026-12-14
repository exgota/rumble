/**
 * RIVALS-style match flow for Rumble v4.
 *
 * flythrough_start -> loadout_pick (2 s, 4 slots, zero confirm) -> countdown (3 s, look and swap)
 * -> live -> ko_cam (1v1: 2.5 s, both respawn; 2v2: per-player 3 s respawn while play continues)
 * -> match_end at 5 KOs (1v1) / 8 KOs (2v2) -> rematch: clean map reset, last kits kept.
 *
 * Map destruction is never reset between KOs; only `resetMap` on rematch restores the city.
 * The weather phase runs on total simulated time, so it cycles smoothly through every phase.
 */
import {
  WEAPON_CATALOG,
  type KoCause,
  type LoadoutSlot,
  type PlayerLoadout,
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
  koCamSec: 2.5,
  teamRespawnSec: 3,
  soloRespawnSec: 1.5,
  timeLimitSec: 180,
  koTarget: { solo: 0, '1v1': 5, '2v2': 8 } as Record<V4MatchMode, number>,
  /** Full Control -> Preset A -> Control weather cycle. */
  weatherCycleSec: 240,
  killFeedLength: 6,
  /** Seconds a hit keeps credit for a later physics KO (ring-out, slam, crush). */
  creditWindowSec: 6,
} as const;

export interface MatchHost {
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
  /** Victim of the KO the 1v1 KO cam is showing. */
  koCamVictim = -1;
  koCamKiller = -1;

  constructor(
    readonly host: MatchHost,
    readonly mode: V4MatchMode
  ) {}

  get koTarget() {
    return MATCH_RULES.koTarget[this.mode];
  }

  /** Control (0) -> Preset A golden hour (1) -> Control, continuous over total sim time. */
  weatherPhase(tick = this.host.tick) {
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
    this.phaseStartTick = this.host.tick;
    this.phaseEndTick = durationSec === null ? -1 : this.host.tick + ticks(durationSec);
    this.host.emitCombat({ kind: 'phase_change', phase, previous, tick: this.host.tick });
  }

  /** Start overlay click (1v1 DUEL / 2v2 DUEL / SOLO SANDBOX). */
  begin() {
    if (this.phase !== 'flythrough_start') return;
    if (this.mode === 'solo') {
      for (const player of this.host.players) player.pickerOpen = true;
      this.enter('loadout_pick', MATCH_RULES.loadoutPickSec);
      return;
    }
    this.openPickers();
    this.enter('loadout_pick', MATCH_RULES.loadoutPickSec);
  }

  private openPickers() {
    for (const player of this.host.players) {
      player.pickedSlots.clear();
      player.pickerOpen = !player.isBot;
      if (player.isBot) this.botPick(player);
    }
  }

  /** Deterministic bot kit. */
  private botPick(player: V4PlayerRuntime) {
    const choose = (slot: LoadoutSlot, salt: number) => {
      const options = WEAPON_CATALOG.filter((entry) => entry.slot === slot && entry.id !== 'orbital_beacon' && entry.id !== 'portal_projector');
      const index = Math.floor(hashUnit3(player.index, salt, this.matchesPlayed, this.host.seed) * options.length) % options.length;
      return options[index].id;
    };
    player.loadout = {
      primary: choose('primary', 1) as PlayerLoadout['primary'],
      secondary: choose('secondary', 2) as PlayerLoadout['secondary'],
      melee: choose('melee', 3) as PlayerLoadout['melee'],
      utility: choose('utility', 4) as PlayerLoadout['utility'],
    };
    for (const slot of ['primary', 'secondary', 'melee', 'utility'] as const) player.pickedSlots.add(slot);
  }

  /** Whether a player may change kit right now ([M] quick switch, picker, or solo hot-swap). */
  canSwap(player: V4PlayerRuntime) {
    if (this.mode === 'solo') return true;
    if (this.phase === 'loadout_pick' || this.phase === 'countdown') return true;
    // 1v1 KO cam is a round break: both fighters respawn, so both may switch.
    if (this.phase === 'ko_cam') return true;
    if (this.phase === 'live') return !player.alive;
    return false;
  }

  openQuickSwap(player: V4PlayerRuntime) {
    if (!this.canSwap(player)) return false;
    player.pickerOpen = true;
    player.pickedSlots.clear();
    return true;
  }

  /**
   * Fill one slot from the picker. Clicking a tile equips it and advances in place; there is no
   * confirm button. Returns false when the item or the moment is not valid.
   */
  pick(player: V4PlayerRuntime, weapon: V4WeaponId) {
    if (!this.canSwap(player) || (!player.pickerOpen && this.mode !== 'solo')) return false;
    const entry = WEAPON_CATALOG.find((candidate) => candidate.id === weapon);
    if (!entry) return false;
    (player.loadout as unknown as Record<LoadoutSlot, V4WeaponId>)[entry.slot] = weapon;
    player.pickedSlots.add(entry.slot);
    if (player.pickedSlots.size >= 4) player.pickerOpen = this.mode === 'solo';
    if (this.phase === 'loadout_pick' && this.host.players.every((other) => other.isBot || other.pickedSlots.size >= 4)) this.enter('countdown', MATCH_RULES.countdownSec);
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
    if (!player.alive) return false;
    if (this.mode === 'solo') return this.phase === 'live';
    return this.phase === 'live';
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
        if (this.mode === 'solo') return;
        this.clockTicks++;
        if (!this.overtime && this.clockTicks >= ticks(MATCH_RULES.timeLimitSec)) {
          if (this.scores[0] !== this.scores[1]) this.finish(this.scores[0] > this.scores[1] ? 0 : 1);
          else this.overtime = true;
        }
        return;
      case 'ko_cam':
        if (tick >= this.phaseEndTick) {
          // 1v1 round restart: both fighters respawn at their spawns; the map stays wrecked.
          for (const player of this.host.players) this.host.respawnPlayer(player.index);
          for (const player of this.host.players) player.pickerOpen = false;
          this.koCamVictim = this.koCamKiller = -1;
          this.enter('live', null);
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
    this.scores = [0, 0];
    this.clockTicks = 0;
    this.overtime = false;
    this.winnerTeam = -1;
    this.rematchReady.clear();
    this.killFeed.length = 0;
    this.matchesPlayed++;
    for (const player of this.host.players) {
      player.stats = { kos: 0, deaths: 0, damageDealt: 0, voxelsDestroyed: 0 };
      this.host.respawnPlayer(player.index);
    }
    // Last kit stays equipped; the picker is shown pre-filled and closes on its own.
    for (const player of this.host.players) {
      player.pickedSlots.clear();
      player.pickerOpen = !player.isBot;
      if (player.isBot) for (const slot of ['primary', 'secondary', 'melee', 'utility'] as const) player.pickedSlots.add(slot);
    }
    this.enter('loadout_pick', MATCH_RULES.loadoutPickSec);
  }

  /** Called by the simulation when a player is KO'd. `killer` is -1 for the environment. */
  onKo(victim: V4PlayerRuntime, killer: V4PlayerRuntime | null, cause: KoCause) {
    const tick = this.host.tick;
    this.killFeed.push({
      id: this.nextFeedId++,
      killer: killer ? killer.name : 'San Francisco',
      victim: victim.name,
      cause,
      timestampMs: Math.round((tick * 1000) / TICKS_PER_SECOND),
    });
    while (this.killFeed.length > MATCH_RULES.killFeedLength) this.killFeed.shift();
    if (this.mode === 'solo') {
      victim.respawnTicks = ticks(MATCH_RULES.soloRespawnSec);
      return;
    }
    if (this.phase !== 'live') return;
    // Self KOs and environment KOs score for the other team.
    const scoringTeam = killer && killer.team !== victim.team ? killer.team : victim.team === 0 ? 1 : 0;
    this.scores[scoringTeam]++;
    if (this.overtime || this.scores[scoringTeam] >= this.koTarget) {
      this.finish(scoringTeam);
      return;
    }
    if (this.mode === '1v1') {
      this.koCamVictim = victim.index;
      this.koCamKiller = killer ? killer.index : -1;
      victim.pickerOpen = false;
      this.enter('ko_cam', MATCH_RULES.koCamSec);
    } else {
      victim.respawnTicks = ticks(MATCH_RULES.teamRespawnSec);
    }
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
