/**
 * Rumble crisp minimal HUD.
 *
 * Layout (fixes Aftershock's cluttered, conflicting HUD):
 *  - top-left      objective, destruction %, combo badge, live FPS + frame time
 *  - top-center    deathmatch scoreboard pill (Team A vs Team B · clock), local HP bar and
 *                  a three-line knockout feed; hidden in solo modes
 *  - center        dynamic crosshair (spreads on blast / winch tension / vortex charge,
 *                  flashes on hitstop)
 *  - bottom-center 7-tool hotbar (1-6, P) with persistent cooldown progress bars
 *  - bottom-right  single-line action strip (K, U, R, V, T when a showcase is wired,
 *                  Enter, Share Replay)
 *  - Enter         minimal overlay: Solo Explore, 1v1 / 2v2 Deathmatch quick match (no
 *                  login), Auto Showcase, stunt modes, join/create private room, replay
 *
 * Performance contract: `update()` never reads layout and only writes to the DOM when a
 * displayed value actually changes (quantized), so steady-state cost is a handful of number
 * compares per frame, well under 0.1 ms at 240 fps.
 */

import type { ObjectiveState, RenderSnapshot, ToolHudState, ToolId } from '../shared/contracts';

export interface HudFrameMetrics {
  fps: number;
  frameTimeMs: number;
}

export type HudModeId = ObjectiveState['mode'];

export type QuickMatchMode = 'deathmatch_1v1' | 'deathmatch_2v2';

/** Scoreboard input; `RumblePvpClient.match` plus the local seat fits it directly. */
export interface HudMatchState {
  mode: QuickMatchMode | 'open_chaos';
  timeLeftSec: number;
  teamScores: [number, number];
  /** 'team_0' | 'team_1' | 'draw' once the round is decided. */
  winner?: string | null;
  localTeam?: 0 | 1 | null;
  /** Local player's HP (0-100); omit to hide the HP bar. */
  localHp?: number | null;
}

export interface HudKnockout {
  victimName: string;
  /** Absent when the victim fell on their own. */
  actorName?: string;
  cause?: 'blast' | 'debris' | 'fall';
}

export interface RumbleHudOptions {
  parent?: HTMLElement;
  /** Solo Explore / Free Play / Meridian Safe Heist / Money Train Derailment chosen in the overlay. */
  onSelectMode?: (mode: Exclude<HudModeId, 'pvp_room'>) => void;
  /** Zero-login quick match. Adds the 1v1 and 2v2 Deathmatch buttons to the overlay. */
  onQuickMatch?: (mode: QuickMatchMode) => void;
  /** Join an existing room (room id) or create a new one (null). */
  onJoinRoom?: (roomId: string | null) => void;
  /** Current shareable replay hash (`#replay=...`). */
  getReplayHash?: () => string;
  onOverlayToggle?: (open: boolean) => void;
  /** Start the scripted 15 s four-act showcase. Adds the overlay button and the T key. */
  onRunShowcase?: () => void;
  /** Bind Enter / Escape on window. Default true. */
  bindKeys?: boolean;
}

const TOOL_ORDER: ToolId[] = ['rocket', 'cutter', 'winch', 'vortex', 'sling', 'strike', 'portal'];
const TOOL_LABELS: Record<ToolId, string> = {
  rocket: 'Rocket',
  cutter: 'Cutter',
  winch: 'Winch',
  vortex: 'Vortex',
  sling: 'Sling',
  strike: 'Strike',
  portal: 'Portals',
};
const TOOL_HOTKEYS: Record<ToolId, string> = {
  rocket: '1',
  cutter: '2',
  winch: '3',
  vortex: '4',
  sling: '5',
  strike: '6',
  portal: 'P',
};
const TEAM_LABELS = ['Team A', 'Team B'] as const;
const QUICK_MATCH_LABELS: Record<QuickMatchMode, string> = { deathmatch_1v1: '1v1', deathmatch_2v2: '2v2' };
const KO_FEED_LINES = 3;
const KO_FEED_MS = 4_000;
const FPS_REFRESH_MS = 250;
const STYLE_ELEMENT_ID = 'rumble-hud-style';

const CSS = `
.rh-root{position:fixed;inset:0;pointer-events:none;z-index:20;color:#eef2f6;
  font:500 13px/1.25 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
  font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;letter-spacing:.01em}
.rh-panel{background:rgba(10,13,18,.62);border:1px solid rgba(255,255,255,.08);border-radius:10px;
  backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px)}
.rh-objective{position:absolute;top:14px;left:14px;padding:10px 12px;min-width:200px;max-width:300px;contain:layout paint}
.rh-title{font-weight:650;font-size:14px;letter-spacing:.02em}
.rh-subtitle{color:#9aa6b2;font-size:12px;margin-top:2px}
.rh-stats{display:flex;align-items:center;gap:8px;margin-top:8px;font-size:12px;color:#c9d2db}
.rh-destruction-track{flex:1;height:4px;border-radius:2px;background:rgba(255,255,255,.1);overflow:hidden}
.rh-destruction-fill{height:100%;width:100%;background:#ff8a3d;transform-origin:left center;transform:scaleX(0)}
.rh-combo{padding:1px 6px;border-radius:6px;background:#ff8a3d;color:#14100c;font-weight:700;font-size:11px}
.rh-combo[hidden]{display:none}
.rh-perf{margin-top:6px;color:#7f8b97;font-size:11px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.rh-net{margin-left:6px;color:#57c7ff}
.rh-crosshair{position:absolute;left:50%;top:50%;width:0;height:0;--spread:6px}
.rh-crosshair i{position:absolute;background:#fff;box-shadow:0 0 0 1px rgba(0,0,0,.45);border-radius:1px;
  transition:transform 60ms linear}
.rh-crosshair .rh-dot{width:2px;height:2px;left:-1px;top:-1px}
.rh-crosshair .rh-n,.rh-crosshair .rh-s{width:2px;height:7px;left:-1px}
.rh-crosshair .rh-e,.rh-crosshair .rh-w{width:7px;height:2px;top:-1px}
.rh-crosshair .rh-n{top:-7px;transform:translateY(calc(var(--spread) * -1))}
.rh-crosshair .rh-s{top:0;transform:translateY(var(--spread))}
.rh-crosshair .rh-e{left:0;transform:translateX(var(--spread))}
.rh-crosshair .rh-w{left:-7px;transform:translateX(calc(var(--spread) * -1))}
.rh-crosshair.rh-flash i{background:#ffd166}
.rh-hotbar{position:absolute;left:50%;bottom:16px;transform:translateX(-50%);display:flex;gap:6px;padding:6px}
.rh-slot{position:relative;width:74px;padding:6px 8px 9px;border-radius:7px;border:1px solid transparent;contain:layout paint}
.rh-slot.rh-active{border-color:rgba(255,255,255,.55);background:rgba(255,255,255,.07)}
.rh-key{position:absolute;top:5px;right:7px;font-size:10px;color:#7f8b97;font-family:ui-monospace,Menlo,monospace}
.rh-label{font-size:12px;font-weight:600}
.rh-cd{font-size:10px;color:#9aa6b2;height:12px;margin-top:1px}
.rh-bar{position:absolute;left:8px;right:8px;bottom:5px;height:3px;border-radius:2px;background:rgba(255,255,255,.1);overflow:hidden}
.rh-bar-fill{height:100%;width:100%;background:#3ddc97;transform-origin:left center}
.rh-slot.rh-cooling .rh-bar-fill{background:#8a96a3}
.rh-slot.rh-cooling .rh-label{color:#9aa6b2}
.rh-actions{position:absolute;right:14px;bottom:16px;display:flex;align-items:center;gap:10px;padding:7px 10px;
  font-size:12px;color:#c9d2db;pointer-events:auto;white-space:nowrap}
.rh-actions kbd,.rh-overlay kbd{font:600 10px ui-monospace,Menlo,monospace;padding:1px 5px;border-radius:4px;
  background:rgba(255,255,255,.12);color:#eef2f6;margin-right:4px}
.rh-sep{color:#4a535d}
.rh-button{pointer-events:auto;font:inherit;color:#eef2f6;background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.14);
  border-radius:6px;padding:3px 9px;cursor:pointer;transition-property:background-color,transform;
  transition-duration:150ms;transition-timing-function:ease-out}
.rh-button:hover{background:rgba(255,255,255,.18)}
.rh-button:active{transform:scale(.97)}
.rh-button:focus-visible{outline:2px solid rgba(255,255,255,.9);outline-offset:1px}
.rh-showcase{display:flex;width:100%;justify-content:space-between;align-items:center;gap:12px;margin-bottom:14px;
  padding:11px 12px;text-align:left;font-size:14px;font-weight:650;color:#14100c;background:#ff8a3d;border-color:transparent}
.rh-showcase:hover{background:#ff9d5c}
.rh-showcase small{font-size:11px;font-weight:600;color:rgba(20,16,12,.7)}
.rh-showcase kbd{background:rgba(20,16,12,.16);color:#14100c;margin:0 0 0 6px}
.rh-toast{position:absolute;left:50%;top:156px;transform:translateX(-50%);padding:6px 12px;font-size:12px;opacity:0;
  transition:opacity 160ms ease-out}
.rh-match{position:absolute;left:50%;top:14px;transform:translateX(-50%);display:flex;flex-direction:column;
  align-items:center;gap:6px;contain:layout paint}
.rh-match[hidden]{display:none}
.rh-score{display:flex;align-items:center;gap:12px;padding:6px 6px 6px 14px;border-radius:999px;font-size:12px;
  color:#9aa6b2;white-space:nowrap}
.rh-team{display:flex;align-items:center;gap:7px}
.rh-team i{width:7px;height:7px;border-radius:50%}
.rh-team-a i{background:#57c7ff}
.rh-team-b i{background:#ff6b5e}
.rh-team.rh-local .rh-team-name{color:#eef2f6}
.rh-team b{min-width:2ch;text-align:center;font-size:17px;font-weight:700;color:#eef2f6}
.rh-vs{font-size:10px;text-transform:uppercase;letter-spacing:.08em;color:#6b7682}
.rh-clock{min-width:5.5ch;padding:3px 10px;border-radius:999px;background:rgba(255,255,255,.08);color:#eef2f6;
  text-align:center;font:600 12px ui-monospace,SFMono-Regular,Menlo,monospace}
.rh-clock.rh-decided{background:#ffd166;color:#14100c;font-family:inherit}
.rh-hp{width:168px;height:3px;border-radius:2px;background:rgba(255,255,255,.12);overflow:hidden}
.rh-hp[hidden]{display:none}
.rh-hp-fill{height:100%;width:100%;background:#3ddc97;transform-origin:left center}
.rh-hp.rh-low .rh-hp-fill{background:#ff6b5e}
.rh-feed{display:grid;gap:3px;justify-items:center}
.rh-feed div{padding:3px 10px;border-radius:999px;font-size:12px;color:#c9d2db;opacity:0;transition:opacity 160ms ease-out}
.rh-feed div.rh-show{opacity:1}
.rh-feed div:empty{display:none}
.rh-feed em{font-style:normal;color:#eef2f6}
.rh-toast.rh-show{opacity:1}
.rh-overlay{position:absolute;inset:0;display:grid;place-items:center;background:rgba(5,7,10,.45);pointer-events:auto}
.rh-overlay[hidden]{display:none}
.rh-sheet{width:min(480px,calc(100vw - 32px));max-height:calc(100vh - 32px);overflow:auto;padding:16px}
.rh-play{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.rh-card{display:flex;flex-direction:column;align-items:flex-start;gap:3px;min-height:58px;padding:10px 12px;
  text-align:left;font-size:14px;font-weight:650}
.rh-card small{font-size:11px;font-weight:500;color:#9aa6b2}
.rh-card kbd{margin:0 0 0 4px}
.rh-card.rh-showcase{margin:0;display:flex;justify-content:flex-start}
.rh-card.rh-showcase small{color:rgba(20,16,12,.7)}
.rh-card-a{box-shadow:inset 3px 0 0 #57c7ff}
.rh-card-b{box-shadow:inset 3px 0 0 #ff6b5e}
@media (max-width:420px){.rh-play{grid-template-columns:1fr}}
.rh-sheet h2{margin:0 0 10px;font-size:13px;font-weight:650;color:#9aa6b2;text-transform:uppercase;letter-spacing:.08em}
.rh-modes{display:grid;gap:6px}
.rh-mode{display:flex;justify-content:space-between;align-items:center;text-align:left;padding:9px 11px;font-size:14px}
.rh-mode small{color:#9aa6b2;font-size:11px}
.rh-row{display:flex;gap:6px;margin-top:8px}
.rh-input{flex:1;min-width:0;font:12px ui-monospace,Menlo,monospace;color:#eef2f6;background:rgba(0,0,0,.35);
  border:1px solid rgba(255,255,255,.14);border-radius:6px;padding:6px 8px}
.rh-input:focus-visible{outline:2px solid rgba(255,255,255,.9);outline-offset:1px}
.rh-divider{height:1px;background:rgba(255,255,255,.08);margin:14px 0 12px}
@media (max-width:1720px){.rh-actions{bottom:84px}}
@media (prefers-reduced-motion:reduce){.rh-crosshair i,.rh-toast,.rh-button,.rh-feed div{transition:none}.rh-button:active{transform:none}}
`;

interface FeedLine {
  root: HTMLElement;
  expiresAtMs: number;
}

interface SlotElements {
  root: HTMLElement;
  cooldownText: HTMLElement;
  fill: HTMLElement;
  lastProgressKey: number;
  lastText: string;
  lastCooling: boolean;
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  parent?: HTMLElement,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  parent?.appendChild(node);
  return node;
}

function isTextEntry(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

export class RumbleHud {
  readonly root: HTMLElement;
  private readonly options: RumbleHudOptions;
  private readonly titleEl: HTMLElement;
  private readonly subtitleEl: HTMLElement;
  private readonly destructionFill: HTMLElement;
  private readonly destructionText: HTMLElement;
  private readonly comboEl: HTMLElement;
  private readonly perfEl: Text;
  private readonly netEl: HTMLElement;
  private readonly crosshair: HTMLElement;
  private readonly slots = new Map<ToolId, SlotElements>();
  private readonly overlay: HTMLElement;
  private readonly roomInput: HTMLInputElement;
  private readonly replayInput: HTMLInputElement;
  private readonly toast: HTMLElement;
  private readonly keyListener: ((event: KeyboardEvent) => void) | null;
  private readonly matchEl: HTMLElement;
  private readonly teamEls: [HTMLElement, HTMLElement];
  private readonly scoreEls: [HTMLElement, HTMLElement];
  private readonly clockEl: HTMLElement;
  private readonly hpEl: HTMLElement;
  private readonly hpFill: HTMLElement;
  private readonly feedLines: FeedLine[] = [];

  // Last-written values (DOM is touched only when these change).
  private lastTitle = '';
  private lastSubtitle = '';
  private lastDestructionKey = -1;
  private lastCombo = '';
  private lastPerfText = '';
  private lastPerfAtMs = -Infinity;
  private lastSpreadPx = -1;
  private lastFlash = false;
  private lastActiveTool: ToolId | null = null;
  private lastNet = '';
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private spreadKick = 0;
  private lastSmokeCount = 0;
  private lastUpdateMs = 0;
  private matchVisible = false;
  private lastScores: [number, number] = [-1, -1];
  private lastClock = '';
  private lastDecided = false;
  private lastLocalTeam: 0 | 1 | null | undefined = undefined;
  private lastHpKey = -2;
  private feedCursor = 0;
  private feedLive = 0;

  constructor(options: RumbleHudOptions = {}) {
    this.options = options;
    if (!document.getElementById(STYLE_ELEMENT_ID)) {
      const style = element('style', '');
      style.id = STYLE_ELEMENT_ID;
      style.textContent = CSS;
      document.head.appendChild(style);
    }
    this.root = element('div', 'rh-root', options.parent ?? document.body);
    this.root.setAttribute('data-rumble-hud', '');

    // Top-left objective + perf.
    const objective = element('div', 'rh-objective rh-panel', this.root);
    this.titleEl = element('div', 'rh-title', objective, 'Free Play');
    this.subtitleEl = element('div', 'rh-subtitle', objective, '');
    const stats = element('div', 'rh-stats', objective);
    const track = element('div', 'rh-destruction-track', stats);
    this.destructionFill = element('div', 'rh-destruction-fill', track);
    this.destructionText = element('span', '', stats, '0%');
    this.comboEl = element('span', 'rh-combo', stats, '');
    this.comboEl.hidden = true;
    const perf = element('div', 'rh-perf', objective);
    this.perfEl = document.createTextNode('-- FPS');
    perf.appendChild(this.perfEl);
    this.netEl = element('span', 'rh-net', perf, '');

    // Top-center deathmatch scoreboard (hidden until setMatch() gets a match).
    this.matchEl = element('div', 'rh-match', this.root);
    this.matchEl.hidden = true;
    const score = element('div', 'rh-score rh-panel', this.matchEl);
    score.setAttribute('role', 'status');
    score.setAttribute('aria-label', 'Match score');
    const team = (index: 0 | 1) => {
      const root = element('span', `rh-team ${index === 0 ? 'rh-team-a' : 'rh-team-b'}`, score);
      const dot = element('i', '');
      const name = element('span', 'rh-team-name', undefined, TEAM_LABELS[index]);
      const value = element('b', '', undefined, '0');
      if (index === 0) root.append(dot, name, value);
      else root.append(value, name, dot);
      return { root, value };
    };
    const teamA = team(0);
    element('span', 'rh-vs', score, 'vs');
    const teamB = team(1);
    this.teamEls = [teamA.root, teamB.root];
    this.scoreEls = [teamA.value, teamB.value];
    this.clockEl = element('span', 'rh-clock', score, '3:00');
    this.hpEl = element('div', 'rh-hp', this.matchEl);
    this.hpEl.hidden = true;
    this.hpEl.setAttribute('aria-hidden', 'true');
    this.hpFill = element('div', 'rh-hp-fill', this.hpEl);
    const feed = element('div', 'rh-feed', this.matchEl);
    feed.setAttribute('aria-live', 'polite');
    for (let index = 0; index < KO_FEED_LINES; index++) {
      this.feedLines.push({ root: element('div', 'rh-panel', feed), expiresAtMs: 0 });
    }

    // Center crosshair.
    this.crosshair = element('div', 'rh-crosshair', this.root);
    for (const part of ['rh-dot', 'rh-n', 'rh-s', 'rh-e', 'rh-w']) element('i', part, this.crosshair);

    // Bottom-center hotbar.
    const hotbar = element('div', 'rh-hotbar rh-panel', this.root);
    TOOL_ORDER.forEach((tool) => {
      const slot = element('div', 'rh-slot', hotbar);
      element('span', 'rh-key', slot, TOOL_HOTKEYS[tool]);
      element('div', 'rh-label', slot, TOOL_LABELS[tool]);
      const cooldownText = element('div', 'rh-cd', slot, 'Ready');
      const bar = element('div', 'rh-bar', slot);
      const fill = element('div', 'rh-bar-fill', bar);
      this.slots.set(tool, { root: slot, cooldownText, fill, lastProgressKey: 1000, lastText: 'Ready', lastCooling: false });
    });

    // Bottom-right action strip.
    const actions = element('div', 'rh-actions rh-panel', this.root);
    const hint = (key: string, label: string) => {
      const span = element('span', '', actions);
      element('kbd', '', span, key);
      span.appendChild(document.createTextNode(label));
      element('span', 'rh-sep', actions, '·');
    };
    hint('K', 'Detonate');
    hint('U', 'Money Train');
    hint('R', 'Instant Reset');
    hint('V', 'Grapple');
    if (options.onRunShowcase) hint('T', 'Demo');
    hint('Enter', 'Play');
    const share = element('button', 'rh-button', actions, 'Share Replay');
    share.type = 'button';
    share.addEventListener('click', () => void this.copyReplayLink());

    this.toast = element('div', 'rh-toast rh-panel', this.root);
    this.toast.setAttribute('role', 'status');

    // Enter overlay.
    this.overlay = element('div', 'rh-overlay', this.root);
    this.overlay.hidden = true;
    this.overlay.addEventListener('click', (event) => {
      if (event.target === this.overlay) this.toggleOverlay(false);
    });
    const sheet = element('div', 'rh-sheet rh-panel', this.overlay);
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.setAttribute('aria-label', 'Play modes');
    // Everything is unlocked from the first second: no login, no saves, no progression.
    element('h2', '', sheet, 'Play');
    const play = element('div', 'rh-play', sheet);
    const card = (className: string, label: string, detail: string, onClick: () => void, key?: string) => {
      const button = element('button', `rh-button rh-card ${className}`, play);
      button.type = 'button';
      button.append(document.createTextNode(label));
      const small = element('small', '', button, detail);
      if (key) element('kbd', '', small, key);
      button.addEventListener('click', onClick);
    };
    card('', 'Solo Explore', 'Offline SF sandbox · all tools', () => {
      this.options.onSelectMode?.('explore');
      this.toggleOverlay(false);
    });
    if (options.onRunShowcase) {
      card('rh-showcase', 'Auto Showcase', '15 s · four acts', () => this.runShowcase(), 'T');
    }
    if (options.onQuickMatch) {
      card('rh-card-a', '1v1 Deathmatch', 'Quick match · no login', () => this.quickMatch('deathmatch_1v1'));
      card('rh-card-b', '2v2 Deathmatch', 'Team quick match · no login', () => this.quickMatch('deathmatch_2v2'));
    }
    element('div', 'rh-divider', sheet);
    element('h2', '', sheet, 'Stunts');
    const modes = element('div', 'rh-modes', sheet);
    const modeButton = (mode: Exclude<HudModeId, 'pvp_room'>, label: string, detail: string) => {
      const button = element('button', 'rh-button rh-mode', modes);
      button.type = 'button';
      button.append(document.createTextNode(label));
      element('small', '', button, detail);
      button.addEventListener('click', () => {
        this.options.onSelectMode?.(mode);
        this.toggleOverlay(false);
      });
    };
    modeButton('sandbox', 'Free Play', 'sandbox');
    modeButton('meridian_heist', 'Meridian Safe Heist', 'drop the penthouse safe');
    modeButton('money_train', 'Money Train Derailment', 'U to dispatch');

    element('div', 'rh-divider', sheet);
    element('h2', '', sheet, 'Private room');
    const roomRow = element('div', 'rh-row', sheet);
    this.roomInput = element('input', 'rh-input', roomRow);
    this.roomInput.placeholder = 'room code';
    this.roomInput.maxLength = 32;
    this.roomInput.setAttribute('aria-label', 'Room code');
    this.roomInput.autocomplete = 'off';
    this.roomInput.spellcheck = false;
    const join = element('button', 'rh-button', roomRow, 'Join');
    join.type = 'button';
    join.addEventListener('click', () => this.submitRoom());
    const create = element('button', 'rh-button', roomRow, 'Create');
    create.type = 'button';
    create.addEventListener('click', () => {
      this.options.onJoinRoom?.(null);
      this.toggleOverlay(false);
    });

    element('div', 'rh-divider', sheet);
    element('h2', '', sheet, 'Replay');
    const replayRow = element('div', 'rh-row', sheet);
    this.replayInput = element('input', 'rh-input', replayRow);
    this.replayInput.readOnly = true;
    this.replayInput.setAttribute('aria-label', 'Replay hash');
    const copy = element('button', 'rh-button', replayRow, 'Copy');
    copy.type = 'button';
    copy.addEventListener('click', () => void this.copyReplayLink());

    if (options.bindKeys ?? true) {
      this.keyListener = (event: KeyboardEvent) => this.handleKey(event);
      window.addEventListener('keydown', this.keyListener);
    } else {
      this.keyListener = null;
    }
  }

  get isOverlayOpen(): boolean {
    return !this.overlay.hidden;
  }

  /** Call once per rendered frame. Writes to the DOM only when a displayed value changes. */
  update(snapshot: RenderSnapshot, metrics: HudFrameMetrics, nowMs: number = performance.now()): void {
    const dt = this.lastUpdateMs === 0 ? 0 : Math.min(0.1, (nowMs - this.lastUpdateMs) / 1000);
    this.lastUpdateMs = nowMs;
    this.updateObjective(snapshot.objective);
    this.updatePerf(metrics, nowMs);
    this.updateCrosshair(snapshot, dt);
    this.updateHotbar(snapshot.tools, snapshot.activeTool);
    if (this.feedLive > 0) this.expireFeed(nowMs);
  }

  /**
   * Deathmatch scoreboard pill. Pass null in solo modes (hides it). Safe to call every
   * frame: the DOM is written only when a displayed value changes.
   */
  setMatch(match: HudMatchState | null): void {
    const visible = match !== null && match.mode !== 'open_chaos';
    if (visible !== this.matchVisible) {
      this.matchVisible = visible;
      this.matchEl.hidden = !visible;
    }
    if (!match || !visible) return;
    for (const index of [0, 1] as const) {
      const value = match.teamScores[index];
      if (value !== this.lastScores[index]) {
        this.lastScores[index] = value;
        this.scoreEls[index].textContent = String(value);
      }
    }
    const decided = Boolean(match.winner);
    const clock = decided ? winnerLabel(match.winner as string) : formatClock(match.timeLeftSec);
    if (clock !== this.lastClock) {
      this.lastClock = clock;
      this.clockEl.textContent = clock;
    }
    if (decided !== this.lastDecided) {
      this.lastDecided = decided;
      this.clockEl.classList.toggle('rh-decided', decided);
    }
    const localTeam = match.localTeam ?? null;
    if (localTeam !== this.lastLocalTeam) {
      this.lastLocalTeam = localTeam;
      this.teamEls[0].classList.toggle('rh-local', localTeam === 0);
      this.teamEls[1].classList.toggle('rh-local', localTeam === 1);
    }
    const hp = match.localHp ?? null;
    const hpKey = hp === null || !Number.isFinite(hp) ? -1 : Math.max(0, Math.min(100, Math.round(hp)));
    if (hpKey !== this.lastHpKey) {
      const hidden = hpKey === -1;
      if (hidden !== this.hpEl.hidden) this.hpEl.hidden = hidden;
      this.lastHpKey = hpKey;
      if (hpKey >= 0) {
        this.hpFill.style.transform = `scaleX(${hpKey / 100})`;
        this.hpEl.classList.toggle('rh-low', hpKey < 35);
      }
    }
  }

  /** Adds a line to the knockout feed under the scoreboard (newest replaces oldest). */
  pushKnockout(knockout: HudKnockout, nowMs: number = performance.now()): void {
    const line = this.feedLines[this.feedCursor];
    this.feedCursor = (this.feedCursor + 1) % this.feedLines.length;
    const victim = element('em', '', undefined, knockout.victimName);
    if (knockout.actorName) {
      const actor = element('em', '', undefined, knockout.actorName);
      line.root.replaceChildren(actor, document.createTextNode(' KO\u2019d '), victim);
    } else {
      const fate = knockout.cause === 'fall' ? ' fell into the bay' : ' was knocked out';
      line.root.replaceChildren(victim, document.createTextNode(fate));
    }
    line.root.parentElement?.appendChild(line.root); // newest at the bottom
    if (line.expiresAtMs === 0) this.feedLive++;
    line.expiresAtMs = nowMs + KO_FEED_MS;
    line.root.classList.add('rh-show');
  }

  /** Short network status label next to the FPS readout, e.g. "PvP abc · 42 ms". */
  setNetStatus(label: string | null): void {
    const text = label ?? '';
    if (text === this.lastNet) return;
    this.lastNet = text;
    this.netEl.textContent = text ? `· ${text}` : '';
  }

  toggleOverlay(force?: boolean): void {
    const open = force ?? this.overlay.hidden;
    if (open === !this.overlay.hidden) return;
    this.overlay.hidden = !open;
    if (open) {
      this.replayInput.value = this.options.getReplayHash?.() ?? '';
      if (document.pointerLockElement) document.exitPointerLock();
      const first = this.overlay.querySelector<HTMLButtonElement>('.rh-card, .rh-mode');
      first?.focus();
    }
    this.options.onOverlayToggle?.(open);
  }

  showToast(message: string): void {
    this.toast.textContent = message;
    this.toast.classList.add('rh-show');
    if (this.toastTimer !== null) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => this.toast.classList.remove('rh-show'), 1600);
  }

  dispose(): void {
    if (this.keyListener) window.removeEventListener('keydown', this.keyListener);
    if (this.toastTimer !== null) clearTimeout(this.toastTimer);
    this.root.remove();
  }

  // ----- internals ----------------------------------------------------------

  private handleKey(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      if (event.target === this.roomInput) {
        event.preventDefault();
        this.submitRoom();
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target && target.tagName === 'BUTTON' && this.isOverlayOpen) return; // activate button
      event.preventDefault();
      this.toggleOverlay();
    } else if (event.key === 'Escape' && this.isOverlayOpen) {
      event.preventDefault();
      this.toggleOverlay(false);
    } else if (
      event.code === 'KeyT' &&
      this.options.onRunShowcase &&
      !event.repeat &&
      !event.isComposing &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !isTextEntry(event.target)
    ) {
      event.preventDefault();
      this.runShowcase();
    }
  }

  private quickMatch(mode: QuickMatchMode): void {
    this.toggleOverlay(false);
    this.options.onQuickMatch?.(mode);
    this.showToast(`Finding a ${QUICK_MATCH_LABELS[mode]} match\u2026`);
  }

  private expireFeed(nowMs: number): void {
    for (const line of this.feedLines) {
      if (line.expiresAtMs !== 0 && nowMs >= line.expiresAtMs) {
        line.expiresAtMs = 0;
        line.root.classList.remove('rh-show');
        this.feedLive--;
      }
    }
  }

  private runShowcase(): void {
    this.toggleOverlay(false);
    this.options.onRunShowcase?.();
    this.showToast('Auto Showcase · 15 s');
  }

  private submitRoom(): void {
    const roomId = this.roomInput.value.trim();
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(roomId)) {
      this.showToast('Room codes use letters, numbers, - and _');
      return;
    }
    this.options.onJoinRoom?.(roomId);
    this.toggleOverlay(false);
  }

  private async copyReplayLink(): Promise<void> {
    const hash = this.options.getReplayHash?.() ?? '';
    if (!hash) {
      this.showToast('No replay recorded yet');
      return;
    }
    const link = `${location.origin}${location.pathname}${location.search}${hash.startsWith('#') ? hash : `#${hash}`}`;
    this.replayInput.value = hash;
    try {
      await navigator.clipboard.writeText(link);
      this.showToast('Replay link copied');
    } catch {
      this.replayInput.select();
      this.showToast('Copy blocked: link selected, press Cmd/Ctrl+C');
    }
  }

  private updateObjective(objective: ObjectiveState): void {
    if (objective.title !== this.lastTitle) {
      this.lastTitle = objective.title;
      this.titleEl.textContent = objective.title;
    }
    if (objective.subtitle !== this.lastSubtitle) {
      this.lastSubtitle = objective.subtitle;
      this.subtitleEl.textContent = objective.subtitle;
    }
    const destruction = Math.max(0, Math.min(100, Math.round(objective.destructionPct)));
    if (destruction !== this.lastDestructionKey) {
      this.lastDestructionKey = destruction;
      this.destructionFill.style.transform = `scaleX(${destruction / 100})`;
      this.destructionText.textContent = `${destruction}%`;
    }
    const combo = objective.comboMultiplier > 1.05 ? `×${objective.comboMultiplier.toFixed(1)}` : '';
    if (combo !== this.lastCombo) {
      this.lastCombo = combo;
      this.comboEl.textContent = combo;
      this.comboEl.hidden = combo === '';
    }
  }

  private updatePerf(metrics: HudFrameMetrics, nowMs: number): void {
    // Text refreshes at 4 Hz so the readout stays legible; values come from the caller's
    // own rolling average, so nothing is lost between refreshes.
    if (nowMs - this.lastPerfAtMs < FPS_REFRESH_MS) return;
    this.lastPerfAtMs = nowMs;
    const fps = Number.isFinite(metrics.fps) ? Math.round(metrics.fps) : 0;
    const frame = Number.isFinite(metrics.frameTimeMs) ? metrics.frameTimeMs.toFixed(1) : '--';
    const text = `${fps} FPS · ${frame} ms`;
    if (text !== this.lastPerfText) {
      this.lastPerfText = text;
      this.perfEl.data = text;
    }
  }

  private updateCrosshair(snapshot: RenderSnapshot, dt: number): void {
    // Blast kick: each new explosion / shockwave carve this frame bumps the spread, which
    // decays quickly. Sustained spread comes from vortex charge and winch tension.
    let blasts = 0;
    for (const carve of snapshot.smokeCarves) {
      if (carve.kind === 'explosion' || carve.kind === 'shockwave' || carve.kind === 'vortex_burst') blasts++;
    }
    if (blasts > this.lastSmokeCount) this.spreadKick = Math.min(18, this.spreadKick + 8 * (blasts - this.lastSmokeCount));
    this.lastSmokeCount = blasts;
    this.spreadKick = Math.max(0, this.spreadKick - dt * 60);

    let tension = 0;
    for (const winch of snapshot.winches) if (!winch.snapped) tension = Math.max(tension, winch.tension);
    const vortex = snapshot.vortex.active ? snapshot.vortex.charge : 0;
    const spread = Math.round(5 + vortex * 14 + Math.min(1.5, tension) * 6 + this.spreadKick);
    if (spread !== this.lastSpreadPx) {
      this.lastSpreadPx = spread;
      this.crosshair.style.setProperty('--spread', `${spread}px`);
    }
    const flash = snapshot.hitstopRemainingSec > 0;
    if (flash !== this.lastFlash) {
      this.lastFlash = flash;
      this.crosshair.classList.toggle('rh-flash', flash);
    }
  }

  private updateHotbar(tools: ToolHudState[], activeTool: ToolId): void {
    if (activeTool !== this.lastActiveTool) {
      if (this.lastActiveTool) this.slots.get(this.lastActiveTool)?.root.classList.remove('rh-active');
      this.slots.get(activeTool)?.root.classList.add('rh-active');
      this.lastActiveTool = activeTool;
    }
    for (const tool of tools) {
      const slot = this.slots.get(tool.id);
      if (!slot) continue;
      const total = tool.cooldownTotalSec > 0 ? tool.cooldownTotalSec : 1;
      const remaining = Math.max(0, tool.cooldownRemainingSec);
      const progress = remaining <= 0 ? 1 : 1 - Math.min(1, remaining / total);
      const progressKey = Math.round(progress * 400); // 0.25% steps: smooth, but bounded writes
      if (progressKey !== slot.lastProgressKey) {
        slot.lastProgressKey = progressKey;
        slot.fill.style.transform = `scaleX(${progressKey / 400})`;
      }
      const cooling = remaining > 0;
      if (cooling !== slot.lastCooling) {
        slot.lastCooling = cooling;
        slot.root.classList.toggle('rh-cooling', cooling);
      }
      const text = cooling ? `${remaining.toFixed(1)}s` : tool.ammoLabel ?? 'Ready';
      if (text !== slot.lastText) {
        slot.lastText = text;
        slot.cooldownText.textContent = text;
      }
    }
  }
}

function formatClock(seconds: number): string {
  const total = Math.max(0, Math.ceil(Number.isFinite(seconds) ? seconds : 0));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${rest < 10 ? '0' : ''}${rest}`;
}

function winnerLabel(winner: string): string {
  if (winner === 'team_0') return `${TEAM_LABELS[0]} wins`;
  if (winner === 'team_1') return `${TEAM_LABELS[1]} wins`;
  return 'Draw';
}
