/**
 * Tactics: a utility layer that picks the bot's macro action at 5 Hz (Killzone 2's replanning
 * rate), with inertia and a minimum commitment so it does not dither, softmax sampling among the
 * viable options so it is not predictable, and an anti-repetition memory so a player never watches
 * it run the same play three times without a reason on the board.
 *
 * "Unpredictable does not mean random" (Halo 1): every candidate is scored from what the bot can
 * see; sampling only chooses among options that are nearly as good, and a forced response (cover
 * at low health, a threat that must be answered) skips both sampling and the repetition penalty.
 */
import { hashUnit3, type StateHasher } from './deterministic_random.ts';
import { MACRO_ACTION_INDEX, evaluateMacroPolicy, type BotTier, type MacroAction, type MacroCandidate, type MacroPolicyWeights } from './bot_policy.ts';

export const TACTICS_TUNING = {
  /** Re-evaluate every 12 ticks (5 Hz). */
  decisionTicks: 12,
  inertiaBonus: 0.15,
  /** Minimum seconds an action is held before something not forced may replace it. */
  commitSec: {
    engage: 0.6,
    take_cover: 1.2,
    re_peek: 1.5,
    flank: 4,
    high_ground: 5,
    portal_flank: 3,
    breach_shortcut: 4,
    siege: 1.2,
    investigate: 1.5,
    patrol: 2,
    shoot_canister: 1.2,
    sling_canister: 2.5,
    drop_crane: 1,
    cook_cab: 1,
  } satisfies Record<MacroAction, number>,
  /** Penalty per remembered use of the same play, halving every `penaltyHalfLifeSec`. */
  repeatPenalty: 0.28,
  /** Same action with another variant (other flank side, other perch) is a smaller repeat. */
  sameActionWeight: 0.35,
  penaltyHalfLifeSec: 8,
  memory: 8,
  /** Options this close to the best are sampled; the rest are never picked. */
  viableMargin: 0.2,
  historyLength: 256,
} as const;

export interface DecisionRecord {
  tick: number;
  action: MacroAction;
  variant: number;
  forced: boolean;
  reason: string;
}

const signatureOf = (action: MacroAction, variant: number) => MACRO_ACTION_INDEX[action] * 100003 + variant;

export class BotTactics {
  action: MacroAction = 'patrol';
  variant = 0;
  forced = false;
  reason = 'start';
  startedTick = 0;
  commitUntilTick = 0;
  /** The bot reached the goal of its current action; it no longer gets inertia. */
  completed = false;
  decisions = 0;
  /** Every commitment, oldest first (bounded). */
  readonly history: DecisionRecord[] = [];
  private readonly recent: { signature: number; action: MacroAction; tick: number }[] = [];
  lastScores: { action: MacroAction; variant: number; score: number; adjusted: number }[] = [];

  constructor(
    readonly index: number,
    private readonly seed: number
  ) {}

  reset(tick: number) {
    this.action = 'patrol';
    this.variant = 0;
    this.forced = false;
    this.reason = 'reset';
    this.startedTick = tick;
    this.commitUntilTick = tick;
    this.completed = false;
    this.recent.length = 0;
  }

  private lastDecisionTick = -1000;

  shouldDecide(tick: number) {
    if (tick - this.lastDecisionTick < 6) return false;
    return tick % TACTICS_TUNING.decisionTicks === this.index % TACTICS_TUNING.decisionTicks || this.completed;
  }

  private penalty(candidate: MacroCandidate, tick: number) {
    if (candidate.forced) return 0;
    const signature = signatureOf(candidate.action, candidate.variant);
    let penalty = 0;
    for (const entry of this.recent) {
      const weight = entry.signature === signature ? 1 : entry.action === candidate.action ? TACTICS_TUNING.sameActionWeight : 0;
      if (weight === 0) continue;
      const ageSec = (tick - entry.tick) / 60;
      penalty += TACTICS_TUNING.repeatPenalty * weight * Math.pow(0.5, ageSec / TACTICS_TUNING.penaltyHalfLifeSec);
    }
    return penalty;
  }

  /** Two identical unforced plays in a row already: a third needs the board to force it. */
  private wouldTriple(candidate: MacroCandidate) {
    if (candidate.forced) return false;
    const n = this.history.length;
    if (n < 2) return false;
    const a = this.history[n - 1],
      b = this.history[n - 2];
    return !a.forced && !b.forced && a.action === candidate.action && a.variant === candidate.variant && b.action === candidate.action && b.variant === candidate.variant;
  }

  /**
   * Choose among `candidates`. Returns true when a new commitment began (the motor layer resets
   * its plan for it).
   */
  decide(tick: number, candidates: MacroCandidate[], tier: BotTier, observation: Float32Array, weights: MacroPolicyWeights | null): boolean {
    if (candidates.length === 0) return false;
    this.lastDecisionTick = tick;
    const scores = evaluateMacroPolicy(observation, candidates, weights);
    const committed = tick < this.commitUntilTick && !this.completed;
    let currentIndex = -1;
    let bestForced = -1;
    for (let index = 0; index < candidates.length; index++) {
      const candidate = candidates[index];
      if (candidate.action === this.action && candidate.variant === this.variant) currentIndex = index;
      if (candidate.forced && (bestForced < 0 || scores[index] > scores[bestForced])) bestForced = index;
    }
    const adjusted = new Float64Array(candidates.length);
    let best = -Infinity;
    for (let index = 0; index < candidates.length; index++) {
      let value = scores[index] - this.penalty(candidates[index], tick);
      if (index === currentIndex && !this.completed) value += TACTICS_TUNING.inertiaBonus;
      // Holding the current play is not a new commitment; restarting it after completion is.
      if (this.wouldTriple(candidates[index]) && (index !== currentIndex || this.completed)) value = -Infinity;
      adjusted[index] = value;
      if (value > best) best = value;
    }
    this.lastScores = candidates.map((candidate, index) => ({ action: candidate.action, variant: candidate.variant, score: scores[index], adjusted: adjusted[index] }));
    let chosen: number;
    if (bestForced >= 0 && adjusted[bestForced] >= best - 1e-9) chosen = bestForced;
    else if (bestForced >= 0 && !(currentIndex >= 0 && candidates[currentIndex].forced) && scores[bestForced] >= 0.9) chosen = bestForced;
    else if (committed && currentIndex >= 0) chosen = currentIndex;
    else {
      // Softmax over the viable options.
      const temperature = tier.decisionTemperature;
      let total = 0;
      const weightsOf = new Float64Array(candidates.length);
      for (let index = 0; index < candidates.length; index++) {
        if (!(adjusted[index] >= best - TACTICS_TUNING.viableMargin)) continue;
        weightsOf[index] = Math.exp((adjusted[index] - best) / temperature);
        total += weightsOf[index];
      }
      let pick = hashUnit3(this.index * 7 + 3, this.decisions, 0x7ac, this.seed) * total;
      chosen = -1;
      for (let index = 0; index < candidates.length; index++) {
        if (weightsOf[index] <= 0) continue;
        chosen = index;
        pick -= weightsOf[index];
        if (pick <= 0) break;
      }
      if (chosen < 0) chosen = currentIndex >= 0 ? currentIndex : 0;
    }
    this.decisions++;
    const candidate = candidates[chosen];
    // Never a third identical unforced commitment: with nothing else on offer, wait for the board.
    if (!(adjusted[chosen] > -Infinity) && !(chosen === currentIndex && !this.completed)) return false;
    const same = candidate.action === this.action && candidate.variant === this.variant;
    if (same && !this.completed) {
      this.forced = candidate.forced;
      this.reason = candidate.reason;
      return false;
    }
    this.commit(tick, candidate);
    return true;
  }

  private commit(tick: number, candidate: MacroCandidate) {
    this.action = candidate.action;
    this.variant = candidate.variant;
    this.forced = candidate.forced;
    this.reason = candidate.reason;
    this.startedTick = tick;
    this.commitUntilTick = tick + Math.round(TACTICS_TUNING.commitSec[candidate.action] * 60);
    this.completed = false;
    this.history.push({ tick, action: candidate.action, variant: candidate.variant, forced: candidate.forced, reason: candidate.reason });
    if (this.history.length > TACTICS_TUNING.historyLength) this.history.shift();
    this.recent.push({ signature: signatureOf(candidate.action, candidate.variant), action: candidate.action, tick });
    if (this.recent.length > TACTICS_TUNING.memory) this.recent.shift();
  }

  /** The motor layer reports the goal of the current action reached. */
  complete() {
    this.completed = true;
  }

  hashInto(hasher: StateHasher) {
    hasher.addInteger(MACRO_ACTION_INDEX[this.action]);
    hasher.addInteger(this.variant);
    hasher.addInteger(this.startedTick);
    hasher.addInteger(this.commitUntilTick);
    hasher.addBoolean(this.completed);
    hasher.addInteger(this.decisions);
    hasher.addInteger(this.history.length);
    for (const entry of this.recent) {
      hasher.addInteger(entry.signature);
      hasher.addInteger(entry.tick);
    }
  }
}

/**
 * Anti-repetition for small combat moves (strafe changes, slides, hops, wall-kicks): a move kind
 * with its timing bucket is a signature; never three identical in a row.
 */
export interface MoveRecord {
  tick: number;
  kind: CombatMove;
  bucket: number;
}

export type CombatMove = 'strafe_flip' | 'strafe_hold' | 'crouch_slide' | 'jump_strafe' | 'slide_hop' | 'wall_kick' | 'crouch_peek';

export class MoveVariety {
  readonly history: MoveRecord[] = [];

  /** Pick one of `options` (each with a weight) avoiding a third identical signature. */
  choose(tick: number, options: { kind: CombatMove; bucket: number; weight: number }[], roll: number): { kind: CombatMove; bucket: number } {
    const n = this.history.length;
    const last = n > 0 ? this.history[n - 1] : null;
    const before = n > 1 ? this.history[n - 2] : null;
    const blocked = last && before && last.kind === before.kind && last.bucket === before.bucket ? last : null;
    let total = 0;
    const weights = options.map((option) => {
      let weight = option.weight;
      if (blocked && option.kind === blocked.kind && option.bucket === blocked.bucket) weight = 0;
      // Soft variety: the last move is less likely again.
      if (last && option.kind === last.kind) weight *= 0.55;
      total += weight;
      return weight;
    });
    let pick = roll * total;
    let chosen = options.findIndex((_, index) => weights[index] > 0);
    for (let index = 0; index < options.length; index++) {
      if (weights[index] <= 0) continue;
      chosen = index;
      pick -= weights[index];
      if (pick <= 0) break;
    }
    const option = options[Math.max(0, chosen)];
    this.history.push({ tick, kind: option.kind, bucket: option.bucket });
    if (this.history.length > TACTICS_TUNING.historyLength) this.history.shift();
    return option;
  }
}
