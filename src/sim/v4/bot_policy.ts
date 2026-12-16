/**
 * Bot difficulty tiers and the macro-action policy interface.
 *
 * Tiers change what a bot knows how to do, never its health or damage (Halo Infinite's fairness
 * rule). Reaction never drops below the human mean (Woods et al. 2015: 213 to 231 ms), so the
 * strongest tier wins on decisions, positioning and movement, not on inhuman reflexes.
 *
 * The policy half is the seam for learned play: `buildObservation` writes a fixed, deterministic
 * float vector of what the bot can fairly know, and `evaluateMacroPolicy` scores candidate macro
 * actions. Without weights it returns the hand-written utility scores; with a float32 MLP trained
 * offline (V9 self-play) it blends the network's opinion in. Motor control, perception and
 * navigation stay hand-written either way, so trained weights drop in without touching them.
 */
import type { StateHasher } from './deterministic_random.ts';

export type BotTierId = 'level_1' | 'level_2' | 'level_3' | 'level_4';
export const BOT_TIER_IDS: readonly BotTierId[] = ['level_1', 'level_2', 'level_3', 'level_4'];

export interface BotTier {
  id: BotTierId;
  level: 1 | 2 | 3 | 4;
  /** Roster label, e.g. "LEVEL 3". Online seats append " · BOT". */
  label: string;
  /** First sight to first aim motion (s). */
  reactionSec: number;
  /** First aim motion to first trigger pull (s). */
  attackDelaySec: number;
  /** Aim focus cone when a target is acquired (degrees), and the fraction left after one second of tracking. */
  focusInitialDeg: number;
  focusDecay: number;
  /** The cone never closes below this while tracking a moving target (degrees). */
  focusFloorDeg: number;
  /** How far off the bot's own lead estimate runs (fraction of the true lead). */
  offsetScale: number;
  /** View spring: natural frequency (rad/s) and damping ratio. */
  springOmega: number;
  springZeta: number;
  maxTurnDegPerSec: number;
  /** Fitts-shaped flick: 95% settle time = base * (0.4 + 0.12 * ID). */
  flickSettleBaseSec: number;
  /** Fraction of the perceived velocity used to lead a hitscan target. */
  leadFraction: number;
  /** Chance to dodge a rocket or mortar it has seen for at least its reaction time. */
  dodgeChance: number;
  /** Chance to retreat to cover after a shield break. */
  coverChance: number;
  /** Re-peek from a different exit of the cover. */
  rePeekOtherExit: boolean;
  /** Hold the angle the opponent will re-peek from while in cover. */
  punishRePeek: boolean;
  flank: boolean;
  highGround: boolean;
  portalFlank: boolean;
  /** Blows thin walls open to take a shortcut. */
  breachShortcuts: boolean;
  /** Rocket splash into carbine finish, slide-hops and wall-kicks in fights, pre-aimed corners. */
  advancedPlays: boolean;
  /** Toybox props the bot may use: 0 none, 1 shoot canister, 2 + crane, 3 + sling canister and cook cab, 4 all. */
  toyboxLevel: 0 | 1 | 2 | 3 | 4;
  /** Chance the first burst after acquisition lands beside the target, where the player can see it. */
  courtesyMissChance: number;
  sightRangeM: number;
  /** Softmax temperature over viable macro actions: lower is sharper. */
  decisionTemperature: number;
  /** Strafe side-change interval range (s) and the chance of a crouch-slide break per change. */
  strafeIntervalSec: readonly [number, number];
  slideBreakChance: number;
}

/**
 * The four tiers. Values follow the CS2 `botprofile.db` ranges compressed toward human play,
 * Quake III's view model and the Halo Infinite tier split; see V8_GAME_FEEL_AND_TOYBOX_SPEC 3.4.
 */
export const BOT_TIERS: Readonly<Record<BotTierId, BotTier>> = {
  level_1: {
    id: 'level_1',
    level: 1,
    label: 'LEVEL 1',
    reactionSec: 0.42,
    attackDelaySec: 0.45,
    focusInitialDeg: 9,
    focusDecay: 0.55,
    focusFloorDeg: 2.6,
    offsetScale: 0.45,
    springOmega: 8,
    springZeta: 0.8,
    maxTurnDegPerSec: 300,
    flickSettleBaseSec: 0.45,
    leadFraction: 0.35,
    dodgeChance: 0,
    coverChance: 0.5,
    rePeekOtherExit: false,
    punishRePeek: false,
    flank: false,
    highGround: false,
    portalFlank: false,
    breachShortcuts: false,
    advancedPlays: false,
    toyboxLevel: 1,
    courtesyMissChance: 1,
    sightRangeM: 45,
    decisionTemperature: 0.16,
    strafeIntervalSec: [0.7, 1.4],
    slideBreakChance: 0,
  },
  level_2: {
    id: 'level_2',
    level: 2,
    label: 'LEVEL 2',
    reactionSec: 0.32,
    attackDelaySec: 0.2,
    focusInitialDeg: 6,
    focusDecay: 0.42,
    focusFloorDeg: 2.1,
    offsetScale: 0.3,
    springOmega: 11,
    springZeta: 0.82,
    maxTurnDegPerSec: 450,
    flickSettleBaseSec: 0.34,
    leadFraction: 0.55,
    dodgeChance: 0.35,
    coverChance: 1,
    rePeekOtherExit: false,
    punishRePeek: false,
    flank: true,
    highGround: false,
    portalFlank: false,
    breachShortcuts: false,
    advancedPlays: false,
    toyboxLevel: 2,
    courtesyMissChance: 0.7,
    sightRangeM: 55,
    decisionTemperature: 0.12,
    strafeIntervalSec: [0.5, 1.3],
    slideBreakChance: 0.08,
  },
  level_3: {
    id: 'level_3',
    level: 3,
    label: 'LEVEL 3',
    reactionSec: 0.25,
    attackDelaySec: 0.06,
    focusInitialDeg: 3.5,
    focusDecay: 0.3,
    focusFloorDeg: 1.5,
    offsetScale: 0.2,
    springOmega: 14,
    springZeta: 0.85,
    maxTurnDegPerSec: 650,
    flickSettleBaseSec: 0.25,
    leadFraction: 0.75,
    dodgeChance: 0.6,
    coverChance: 1,
    rePeekOtherExit: true,
    punishRePeek: false,
    flank: true,
    highGround: true,
    portalFlank: false,
    breachShortcuts: true,
    advancedPlays: false,
    toyboxLevel: 3,
    courtesyMissChance: 0.3,
    sightRangeM: 68,
    decisionTemperature: 0.09,
    strafeIntervalSec: [0.4, 1.4],
    slideBreakChance: 0.16,
  },
  level_4: {
    id: 'level_4',
    level: 4,
    label: 'LEVEL 4',
    reactionSec: 0.2,
    attackDelaySec: 0,
    focusInitialDeg: 2,
    focusDecay: 0.22,
    focusFloorDeg: 1.2,
    offsetScale: 0.14,
    springOmega: 18,
    springZeta: 0.88,
    maxTurnDegPerSec: 850,
    flickSettleBaseSec: 0.18,
    leadFraction: 0.9,
    dodgeChance: 0.8,
    coverChance: 1,
    rePeekOtherExit: true,
    punishRePeek: true,
    flank: true,
    highGround: true,
    portalFlank: true,
    breachShortcuts: true,
    advancedPlays: true,
    toyboxLevel: 4,
    courtesyMissChance: 0,
    sightRangeM: 80,
    decisionTemperature: 0.07,
    strafeIntervalSec: [0.35, 1.4],
    slideBreakChance: 0.24,
  },
};

export const DEFAULT_BOT_TIER: BotTierId = 'level_2';
export const isBotTierId = (value: unknown): value is BotTierId => typeof value === 'string' && (BOT_TIER_IDS as readonly string[]).includes(value);
/** Roster label of an online bot seat, e.g. "LEVEL 4 · BOT". */
export const botSeatLabel = (tier: BotTierId) => `${BOT_TIERS[tier].label} · BOT`;

// ------------------------------------------------------------------ macro actions
export const MACRO_ACTIONS = [
  'engage',
  'take_cover',
  're_peek',
  'flank',
  'high_ground',
  'portal_flank',
  'breach_shortcut',
  'siege',
  'investigate',
  'patrol',
  'shoot_canister',
  'sling_canister',
  'drop_crane',
  'cook_cab',
] as const;
export type MacroAction = (typeof MACRO_ACTIONS)[number];
export const MACRO_ACTION_INDEX: Readonly<Record<MacroAction, number>> = Object.fromEntries(MACRO_ACTIONS.map((action, index) => [action, index])) as Record<MacroAction, number>;

/** One option the tactics layer is weighing. */
export interface MacroCandidate {
  action: MacroAction;
  /** Which version of the action: a flank side, a perch node, a breach edge. Part of the repetition signature. */
  variant: number;
  /** Hand-written utility in [0, 1]. */
  score: number;
  /** The board demands this response (low-health cover, an immediate threat): repetition is no reason to skip it. */
  forced: boolean;
  /** Short readable cause, kept in the decision log. */
  reason: string;
}

// ------------------------------------------------------------------ observation
/** Named slots of the observation vector, in order. */
export const OBSERVATION_FIELDS = [
  'self_health',
  'self_shield',
  'self_speed',
  'self_airborne',
  'target_visible',
  'target_known',
  'last_seen_age',
  'target_distance',
  'target_height',
  'target_health',
  'target_static',
  'target_facing_self',
  'self_in_cover',
  'active_ammo',
  'has_rocket',
  'has_carbine',
  'has_portal',
  'has_sling',
  'has_cutter',
  'has_mortar',
  'charge_ready',
  'score_lead',
  'since_damaged',
  'incoming_threat',
  'perch_available',
  'breach_available',
  'flank_available',
  'tier_level',
] as const;
export type ObservationField = (typeof OBSERVATION_FIELDS)[number];
export const OBSERVATION_BASE_SIZE = OBSERVATION_FIELDS.length;
/** Fields, then a one-hot of the action being executed. */
export const OBSERVATION_SIZE = OBSERVATION_BASE_SIZE + MACRO_ACTIONS.length;

export type ObservationInput = Readonly<Record<ObservationField, number>> & { currentAction: MacroAction | null };

/** Every field clamped to [-1, 1] and rounded through float32, so the vector is identical on every run. */
export function buildObservation(input: ObservationInput, into: Float32Array = new Float32Array(OBSERVATION_SIZE)): Float32Array {
  for (let index = 0; index < OBSERVATION_BASE_SIZE; index++) {
    const value = input[OBSERVATION_FIELDS[index]];
    into[index] = Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
  }
  for (let index = 0; index < MACRO_ACTIONS.length; index++) into[OBSERVATION_BASE_SIZE + index] = input.currentAction === MACRO_ACTIONS[index] ? 1 : 0;
  return into;
}

// ------------------------------------------------------------------ learned policy
/**
 * A two-layer perceptron: hidden = relu(W1 · obs + b1), out = W2 · hidden + b2, one output per
 * macro action. ReLU keeps the forward pass free of transcendental functions, so it is
 * bit-identical wherever IEEE float32 rounding is.
 */
export interface MacroPolicyWeights {
  inputSize: number;
  hiddenSize: number;
  outputSize: number;
  /** Row-major hiddenSize x inputSize. */
  w1: Float32Array;
  b1: Float32Array;
  /** Row-major outputSize x hiddenSize. */
  w2: Float32Array;
  b2: Float32Array;
  /** How much the network moves a heuristic score (default 0.5). */
  blend: number;
}

const POLICY_MAGIC = 0x31504252; // "RBP1" little-endian

/**
 * Decode trained weights: "RBP1", u32 input, hidden and output sizes, f32 blend, then W1, b1, W2,
 * b2 as little-endian float32. The sizes must match this build's observation and action lists.
 */
export function parseMacroPolicyWeights(buffer: ArrayBuffer): MacroPolicyWeights {
  const view = new DataView(buffer);
  if (buffer.byteLength < 20 || view.getUint32(0, true) !== POLICY_MAGIC) throw new Error('macro policy weights: bad header');
  const inputSize = view.getUint32(4, true),
    hiddenSize = view.getUint32(8, true),
    outputSize = view.getUint32(12, true),
    blend = view.getFloat32(16, true);
  if (inputSize !== OBSERVATION_SIZE || outputSize !== MACRO_ACTIONS.length || hiddenSize < 1 || hiddenSize > 1024) throw new Error(`macro policy weights: expected ${OBSERVATION_SIZE} inputs and ${MACRO_ACTIONS.length} outputs`);
  const floats = hiddenSize * inputSize + hiddenSize + outputSize * hiddenSize + outputSize;
  if (buffer.byteLength !== 20 + floats * 4) throw new Error('macro policy weights: wrong length');
  let offset = 20;
  const take = (count: number) => {
    const array = new Float32Array(count);
    for (let index = 0; index < count; index++, offset += 4) array[index] = view.getFloat32(offset, true);
    return array;
  };
  return { inputSize, hiddenSize, outputSize, w1: take(hiddenSize * inputSize), b1: take(hiddenSize), w2: take(outputSize * hiddenSize), b2: take(outputSize), blend: Number.isFinite(blend) ? Math.max(0, Math.min(1, blend)) : 0.5 };
}

/** Raw network outputs, one per macro action. */
export function runMacroPolicy(weights: MacroPolicyWeights, observation: Float32Array, scratch: Float32Array = new Float32Array(weights.hiddenSize)): Float32Array {
  const f = Math.fround;
  const out = new Float32Array(weights.outputSize);
  for (let h = 0; h < weights.hiddenSize; h++) {
    let sum = weights.b1[h];
    const row = h * weights.inputSize;
    for (let i = 0; i < weights.inputSize; i++) sum = f(sum + f(weights.w1[row + i] * observation[i]));
    scratch[h] = sum > 0 ? sum : 0;
  }
  for (let o = 0; o < weights.outputSize; o++) {
    let sum = weights.b2[o];
    const row = o * weights.hiddenSize;
    for (let h = 0; h < weights.hiddenSize; h++) sum = f(sum + f(weights.w2[row + h] * scratch[h]));
    out[o] = sum;
  }
  return out;
}

/**
 * Score each candidate. Heuristic scores pass straight through without weights; with weights the
 * network's output for that action (clamped to [-1, 1]) is blended in. Forced candidates keep
 * their heuristic score so a learned policy can never talk a bot out of a lethal-threat response.
 */
export function evaluateMacroPolicy(observation: Float32Array, candidates: readonly MacroCandidate[], weights: MacroPolicyWeights | null = null): Float32Array {
  const scores = new Float32Array(candidates.length);
  const network = weights ? runMacroPolicy(weights, observation) : null;
  for (let index = 0; index < candidates.length; index++) {
    const candidate = candidates[index];
    let score = candidate.score;
    if (network && !candidate.forced) {
      const opinion = Math.max(-1, Math.min(1, network[MACRO_ACTION_INDEX[candidate.action]]));
      score = Math.fround(score * (1 - weights!.blend) + (0.5 + 0.5 * opinion) * weights!.blend);
    }
    scores[index] = score;
  }
  return scores;
}

export function hashObservation(hasher: StateHasher, observation: Float32Array) {
  for (let index = 0; index < observation.length; index++) hasher.addNumber(observation[index]);
}
