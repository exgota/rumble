/**
 * Rumble crisp minimal HUD.
 *
 * Layout (fixes Aftershock's cluttered, conflicting HUD):
 *  - top-left      objective, destruction %, combo badge, live FPS + frame time
 *  - center        dynamic crosshair (spreads on blast / winch tension / vortex charge,
 *                  flashes on hitstop)
 *  - bottom-center 6-tool hotbar with persistent cooldown progress bars
 *  - bottom-right  single-line action strip (K, U, R, T when a showcase is wired, Enter,
 *                  Share Replay)
 *  - Enter         minimal overlay: Auto Showcase, Free Play, Meridian Safe Heist,
 *                  Money Train Derailment, join/create PvP room, replay hash copy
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

export interface RumbleHudOptions {
  parent?: HTMLElement;
  /** Free Play / Meridian Safe Heist / Money Train Derailment chosen in the overlay. */
  onSelectMode?: (mode: Exclude<HudModeId, 'pvp_room'>) => void;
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
.rh-toast{position:absolute;left:50%;top:18px;transform:translateX(-50%);padding:6px 12px;font-size:12px;opacity:0;
  transition:opacity 160ms ease-out}
.rh-toast.rh-show{opacity:1}
.rh-overlay{position:absolute;inset:0;display:grid;place-items:center;background:rgba(5,7,10,.45);pointer-events:auto}
.rh-overlay[hidden]{display:none}
.rh-sheet{width:min(420px,calc(100vw - 32px));padding:16px}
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
@media (prefers-reduced-motion:reduce){.rh-crosshair i,.rh-toast,.rh-button{transition:none}.rh-button:active{transform:none}}
`;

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

    // Center crosshair.
    this.crosshair = element('div', 'rh-crosshair', this.root);
    for (const part of ['rh-dot', 'rh-n', 'rh-s', 'rh-e', 'rh-w']) element('i', part, this.crosshair);

    // Bottom-center hotbar.
    const hotbar = element('div', 'rh-hotbar rh-panel', this.root);
    TOOL_ORDER.forEach((tool, index) => {
      const slot = element('div', 'rh-slot', hotbar);
      element('span', 'rh-key', slot, String(index + 1));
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
    if (options.onRunShowcase) hint('T', 'Demo');
    hint('Enter', 'Stunts/PvP');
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
    sheet.setAttribute('aria-label', 'Modes and PvP');
    if (options.onRunShowcase) {
      const showcase = element('button', 'rh-button rh-showcase', sheet);
      showcase.type = 'button';
      showcase.append(document.createTextNode('Auto Showcase'));
      const detail = element('small', '', showcase, '15 s · four acts');
      element('kbd', '', detail, 'T');
      showcase.addEventListener('click', () => this.runShowcase());
    }
    element('h2', '', sheet, 'Mode');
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
    element('h2', '', sheet, 'PvP room');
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
      const first = this.overlay.querySelector<HTMLButtonElement>('.rh-showcase, .rh-mode');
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
