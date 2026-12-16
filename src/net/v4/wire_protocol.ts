/**
 * Rumble v4 online wire protocol, shared by the Cloudflare room server (`worker/src/index.ts`) and
 * the browser (`src/net/v4/`). JSON text frames over one WebSocket per player.
 *
 * Authority split (a match referee with an ordered destruction log):
 * - Each browser runs the full v4 simulation of the real city and owns its own player's movement,
 *   which is therefore predicted with zero input delay. The server bounds every reported move.
 * - Shooters report hits on rival players; the server validates each claim (phase, teams, range,
 *   damage cap, rate) and forwards it to the victim, whose simulation applies it with its own
 *   shield, spawn-protection and KO rules. Victims report their own KOs; the server credits,
 *   scores, ends the match and counts rematch votes, and forces a KO on a victim whose validated
 *   damage outruns what any health pool and regeneration can absorb.
 * - Every weapon carve is appended to an ordered blast log. Connected clients apply each entry as
 *   it arrives; a client that joins late or reconnects replays the whole log, so every player
 *   stands in the same destroyed city. Debris and its secondary impacts stay client-side.
 * - Remote players and their C4 are interpolated from 30 Hz snapshots, snapping on portal exits
 *   and respawns. A remote rocket or mortar shell is relaunched in every other client's simulation
 *   from its reported muzzle state, so its flight, flash and knockback play out locally; its carve
 *   still comes only from the blast log.
 */
import {
  PVP_WEAPON_IDS,
  SF_WORLD_BOUNDS,
  type ApexMovementState,
  type HitmarkerKind,
  type KoCause,
  type LoadoutSlot,
  type PlayerLoadout,
  type PvpWeaponId,
  type V4C4EventKind,
  type V4MatchPhase,
  type V4WeaponId,
  type Vec3,
  type VoxelCarveOp,
} from '../../shared/v4_protocol.ts';
import { MATCH_RULES } from '../../sim/v4/rivals_match.ts';

export const NET_PROTOCOL_VERSION = 4;
/** Fixed simulation and room clock. */
export const NET_TICK_HZ = 60;
/** Room snapshots and client state reports per second. */
export const NET_SNAPSHOT_HZ = 30;
/** Remote players render this far behind the newest snapshot. */
export const NET_INTERPOLATION_DELAY_SEC = 0.1;

export type NetMode = '1v1' | '2v2';
export const NET_MODES: readonly NetMode[] = ['1v1', '2v2'];
export const NET_MODE_SEATS: Record<NetMode, number> = { '1v1': 2, '2v2': 4 };

export const NET_RULES = {
  /** Frozen-spawn loadout window, including the shared countdown at its end. */
  loadoutPickSec: 30,
  /** Once every connected player has locked in, the window snaps down to this. */
  loadoutSnapSec: 5,
  countdownSec: MATCH_RULES.countdownSec,
  respawnSec: MATCH_RULES.respawnSec,
  timeLimitSec: MATCH_RULES.timeLimitSec,
  koTarget: { '1v1': MATCH_RULES.koTarget['1v1'], '2v2': MATCH_RULES.koTarget['2v2'] } as Record<NetMode, number>,
  creditWindowSec: MATCH_RULES.creditWindowSec,
  killFeedLength: MATCH_RULES.killFeedLength,
  /** A team with nobody connected this long during a match forfeits. */
  forfeitSec: 15,
  /** Health plus shield; one claim never exceeds it (airshots take both). */
  maxHitDamage: 140,
  shieldRegenDelaySec: 5,
  shieldRegenPerSec: 10,
  /** Hit claims a player may make per second (carbine 10/s plus splash and props). */
  maxHitsPerSec: 40,
  maxBlastsPerSec: 30,
  maxRelaysPerSec: 40,
  /** Longest blast the log accepts (C4 crater 1.2 m, deep bore 2.4 m) and its strength. */
  maxBlastRadiusM: 6,
  maxBlastStrength: 12,
  maxBlastLog: 6000,
  /** Fastest reported movement between two state reports (rocket jumps, portals, slings). */
  maxSpeedMps: 90,
  /** Reconnect grace inside a running match before the seat counts as gone. */
  reconnectGraceSec: 30,
} as const;

export const KO_CAUSES: readonly KoCause[] = ['AIRSHOT', 'WALL_SLAM', 'FACADE_CRUSH', 'CYBERCAB_CRUSH', 'CABLE_CAR', 'BAY_DUNK', 'ELIMINATION'];
export const HITMARKER_KINDS: readonly HitmarkerKind[] = ['body', 'head', 'shield_break', 'airshot', 'ko'];
export const BLAST_CAUSES = ['rocket', 'mortar', 'carbine', 'cutter', 'charge', 'bore', 'airstrike', 'winch', 'vortex', 'canister', 'cybercab', 'crane'] as const;
export type BlastCause = (typeof BLAST_CAUSES)[number];
export const MOVEMENT_STATES: readonly ApexMovementState[] = ['grounded', 'sprinting', 'sliding', 'wallrun_left', 'wallrun_right', 'grappling', 'airborne', 'ragdoll'];
export const C4_EVENT_KINDS: readonly V4C4EventKind[] = ['thrown', 'stuck', 'armed', 'detonated', 'defused', 'recharged'];

/** Server phases: the v4 match phases plus the open-seat wait before everyone is in. */
export type NetPhase = 'waiting' | Exclude<V4MatchPhase, 'flythrough_start' | 'ko_cam'>;

/** A C4 charge: id, position, stuck (0/1), armed (0/1). */
export type ChargeWire = [number, number, number, number, 0 | 1, 0 | 1];

/** What a player reports about themself, 30 times a second. */
export type ObjectTag = [1 | 2, number];
/** One prop per seat. State 0 held, 1 thrown, 2 held and venting. Cab adds kind 2. */
export type CarryWire = [number, number, number, number, 0 | 1 | 2, 2?];
export interface CraneWire { t: 'object'; kind: 3; id: 0; ev: 'release'; tick: number }
interface HeatWire { t: 'heat'; id: number; amount: number; charge: boolean; impact: boolean }
export interface PlayerStateWire {
  cn?: CarryWire;
  p: Vec3;
  v: Vec3;
  yaw: number;
  pitch: number;
  ms: ApexMovementState;
  cr: boolean;
  slot: LoadoutSlot;
  /** Grapple anchor while latched. */
  g: Vec3 | null;
  /** Bumped on every portal exit and respawn: receivers snap instead of interpolating. */
  tp: number;
  alive: boolean;
  hp: number;
  sh: number;
  c4: ChargeWire[];
}

export interface RosterEntryWire {
  seat: number;
  name: string;
  team: 0 | 1;
  connected: boolean;
  locked: boolean;
  loadout: PlayerLoadout;
}

export interface MatchWire {
  phase: NetPhase;
  /** Seconds left in the phase (the match clock while live). */
  left: number;
  /** Live seconds played. */
  clock: number;
  scores: [number, number];
  target: number;
  winner: number;
  overtime: boolean;
  /** Seats that voted for a rematch. */
  votes: number[];
  matches: number;
  /** Seat that reports traffic for everyone (lowest connected seat). */
  host: number;
  feed: { id: number; killer: string; victim: string; cause: KoCause; timestampMs: number }[];
}

export interface SnapshotPlayerWire {
  seat: number;
  /** Server tick at which `s` arrived; remote players interpolate on it. */
  rt: number;
  s: PlayerStateWire | null;
  alive: boolean;
  hp: number;
  sh: number;
  kos: number;
  deaths: number;
  damage: number;
  locked: boolean;
  loadout: PlayerLoadout;
  connected: boolean;
}

export interface BlastWire {
  obj?: ObjectTag;
  credit?: number;
  /** Position in the room's ordered log, from 1. */
  seq: number;
  seat: number;
  tick: number;
  op: VoxelCarveOp;
  cause: BlastCause;
  /** Explosion flash for blasts nobody else simulates (C4, hitscan carves have none). */
  fx: { p: Vec3; r: number; source: V4WeaponId | 'c4' | 'impact' | 'canister' | 'cybercab' | 'crane' } | null;
}

export interface PortalWire {
  seat: number;
  end: 0 | 1;
  c: Vec3;
  n: Vec3;
}

export interface HitWire {
  obj?: ObjectTag;
  attacker: number;
  victim: number;
  amount: number;
  cause: KoCause;
  kind: HitmarkerKind;
  critical: boolean;
  airshot: boolean;
  structural: boolean;
  /** Where the damage came from, for the victim's incoming-damage arc. */
  src: Vec3;
}

/** Host traffic: cab [id, route distance, speed, wrecked, thermal, fuse end on the live clock], cable car [index, z, direction, derailed]. */
export interface TrafficWire {
  cabs: [number, number, number, 0 | 1, 0 | 1 | 2, number?][];
  cars: [number, number, 1 | -1, 0 | 1][];
}

export type ClientMessage =
  | CraneWire
  | HeatWire
  | { t: 'hello'; v: number; name: string; token?: string }
  | { t: 'state'; s: PlayerStateWire }
  | { t: 'loadout'; primary: PvpWeaponId; secondary: PvpWeaponId; lock: boolean }
  | { t: 'fire'; weapon: V4WeaponId; o: Vec3; d: Vec3; proj: { kind: 0 | 1; p: Vec3; v: Vec3 } | null }
  | { t: 'trace'; weapon: V4WeaponId; from: Vec3; to: Vec3 }
  | { t: 'blast'; obj?: ObjectTag; credit?: number; op: VoxelCarveOp; cause: BlastCause; fx: BlastWire['fx'] }
  | ({ t: 'hit' } & Omit<HitWire, 'attacker'>)
  | { t: 'ko'; cause: KoCause; killer: number; speed: number }
  | { t: 'portal'; end: 0 | 1; c: Vec3; n: Vec3 }
  | { t: 'c4'; kind: V4C4EventKind; id: number; p: Vec3 }
  | { t: 'traffic'; traffic: TrafficWire }
  | { t: 'rematch' }
  | { t: 'ping'; at: number };

export type ServerMessage =
  | (CraneWire & { seat: number })
  | (HeatWire & { seat: number })
  | {
      t: 'welcome';
      v: number;
      room: string;
      mode: NetMode;
      code: string | null;
      seat: number;
      token: string;
      seed: number;
      tick: number;
      players: RosterEntryWire[];
      match: MatchWire;
      blasts: BlastWire[];
      crane?: CraneWire & { seat: number };
      portals: PortalWire[];
    }
  | { t: 'roster'; players: RosterEntryWire[] }
  | { t: 'snap'; tick: number; match: MatchWire; players: SnapshotPlayerWire[] }
  | { t: 'blast'; b: BlastWire }
  | { t: 'fire'; seat: number; weapon: V4WeaponId; o: Vec3; d: Vec3; proj: { kind: 0 | 1; p: Vec3; v: Vec3 } | null }
  | { t: 'trace'; seat: number; weapon: V4WeaponId; from: Vec3; to: Vec3 }
  | ({ t: 'hit' } & HitWire)
  | { t: 'ko'; id: number; victim: number; killer: number; cause: KoCause; speed: number; forced: boolean; scores: [number, number] }
  | { t: 'portal'; p: PortalWire }
  | { t: 'c4'; seat: number; kind: V4C4EventKind; id: number; p: Vec3 }
  | { t: 'traffic'; seat: number; traffic: TrafficWire }
  | { t: 'rematch'; matches: number }
  | { t: 'correct'; p: Vec3; v: Vec3 }
  | { t: 'pong'; at: number; tick: number }
  | { t: 'error'; code: string; message: string };

/** HTTP answer of the queue and invite routes. */
export interface SeatTicket {
  room: string;
  mode: NetMode;
  code: string | null;
  /** Path of the room WebSocket, relative to the match API base. */
  path: string;
}

export const MATCH_API_SERVICE = 'rumble-v4-match';
/** Invite codes: four characters, no look-alikes. */
export const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const isInviteCode = (value: unknown): value is string => typeof value === 'string' && /^[A-Z0-9]{4}$/.test(value);
export const inviteRoomId = (code: string) => `duel-${code}`;
export const isNetMode = (value: unknown): value is NetMode => value === '1v1' || value === '2v2';
export const seatTeam = (seat: number): 0 | 1 => (seat % 2) as 0 | 1;

// ------------------------------------------------------------------ validation helpers
export const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
export const isVec3 = (value: unknown): value is Vec3 => Array.isArray(value) && value.length === 3 && value.every(isFiniteNumber);
export const isPvpWeapon = (value: unknown): value is PvpWeaponId => typeof value === 'string' && (PVP_WEAPON_IDS as readonly string[]).includes(value);
export const isKoCause = (value: unknown): value is KoCause => typeof value === 'string' && (KO_CAUSES as readonly string[]).includes(value);
export const isBlastCause = (value: unknown): value is BlastCause => typeof value === 'string' && (BLAST_CAUSES as readonly string[]).includes(value);

/** A point inside the playable city volume, with a margin for the bay and the sky. */
export function insideCity(point: Vec3, margin = 8) {
  return (
    point[0] >= SF_WORLD_BOUNDS.minX - margin &&
    point[0] <= SF_WORLD_BOUNDS.maxX + margin &&
    point[1] >= SF_WORLD_BOUNDS.minY - 40 &&
    point[1] <= SF_WORLD_BOUNDS.maxY + 60 &&
    point[2] >= SF_WORLD_BOUNDS.minZ - margin &&
    point[2] <= SF_WORLD_BOUNDS.maxZ + margin
  );
}

export function isCarveOp(value: unknown): value is VoxelCarveOp {
  if (!value || typeof value !== 'object') return false;
  const op = value as Record<string, unknown>;
  const sized = isFiniteNumber(op.radiusM) && op.radiusM > 0 && op.radiusM <= NET_RULES.maxBlastRadiusM && isFiniteNumber(op.strength) && op.strength >= 0 && op.strength <= NET_RULES.maxBlastStrength;
  if (op.kind === 'sphere') return sized && isVec3(op.center) && insideCity(op.center) && isFiniteNumber(op.seed);
  if (op.kind === 'beam') return sized && isVec3(op.start) && isVec3(op.end) && insideCity(op.start) && insideCity(op.end) && Math.hypot(op.end[0] - op.start[0], op.end[1] - op.start[1], op.end[2] - op.start[2]) <= 80;
  return false;
}

export function isObjectTag(value: unknown): value is ObjectTag {
  return Array.isArray(value) && value.length === 2 && (value[0] === 1 || value[0] === 2)
    && Number.isInteger(value[1]) && value[1] >= 0 && value[1] < 64;
}

export function isCarry(value: unknown): value is CarryWire {
  return Array.isArray(value) && (value.length === 5 || (value.length === 6 && value[5] === 2))
    && value.every(isFiniteNumber) && Number.isInteger(value[0]) && value[0] >= 0 && value[0] < 64
    && [0, 1, 2].includes(value[4]) && insideCity([value[1], value[2], value[3]]);
}

export function isPlayerState(value: unknown): value is PlayerStateWire {
  if (!value || typeof value !== 'object') return false;
  const s = value as Record<string, unknown>;
  return (
    isVec3(s.p) &&
    isVec3(s.v) &&
    isFiniteNumber(s.yaw) &&
    isFiniteNumber(s.pitch) &&
    typeof s.ms === 'string' &&
    (MOVEMENT_STATES as readonly string[]).includes(s.ms) &&
    typeof s.cr === 'boolean' &&
    (s.slot === 'primary' || s.slot === 'secondary') &&
    (s.g === null || isVec3(s.g)) &&
    isFiniteNumber(s.tp) &&
    typeof s.alive === 'boolean' &&
    isFiniteNumber(s.hp) &&
    isFiniteNumber(s.sh) &&
    (s.cn === undefined || isCarry(s.cn)) &&
    Array.isArray(s.c4) &&
    s.c4.length <= 4 &&
    s.c4.every((entry) => Array.isArray(entry) && entry.length === 6 && entry.every(isFiniteNumber))
  );
}

/** Rounds a number for the wire (millimetres, milliradians). */
export const quantize = (value: number, digits = 3) => {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
};
export const quantizeVec3 = (value: Vec3, digits = 3): Vec3 => [quantize(value[0], digits), quantize(value[1], digits), quantize(value[2], digits)];
