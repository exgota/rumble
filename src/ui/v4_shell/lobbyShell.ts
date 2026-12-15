import wordmark from './wordmark.svg?raw';
import './lobbyShell.css';

export type Mode = '1V1' | '2V2' | 'SOLO';
export type Match = Mode | 'BOT';
const actions = { BLAST: 'LMB', SLIDE: 'C', GRAPPLE: 'RMB', C4: 'G' } as const;
export type Action = keyof typeof actions;
export interface ShellEvents {
  // Runs synchronously in the play gesture so the host can unlock its audio context.
  onPlay?: (mode: Mode) => void;
  onQueue: (mode: Exclude<Mode, 'SOLO'>, signal: AbortSignal, found: () => void, duel?: string) => void;
  onCancel: () => void;
  onMatch: (match: Match) => void;
  /** Seconds in the queue before the fallback is offered. Ten when a match server is expected. */
  fallbackAfterSeconds?: number;
  /** The `?` and sliders icons. The host owns the drawer they open. */
  onControls: () => void;
  onSettings: () => void;
}

const symbols = [
  'M10 13.8a4 4 0 0 0 6 0l4-4a4.2 4.2 0 0 0-6-6l-2 2M14 10.2a4 4 0 0 0-6 0l-4 4a4.2 4.2 0 0 0 6 6l2-2',
  'M7 7a5 5 0 1 1 8 4l-3 2v2M12 20v.5',
  'M3 5h5m4 0h9M3 12h12m4 0h2M3 19h3m4 0h11M8 3v4h4V3zM15 10v4h4v-4zM6 17v4h4v-4z',
];

export function lobbyShell(host: HTMLElement, events: ShellEvents, now = () => performance.now()) {
  const overlay = document.createElement('div');
  overlay.className = 'rumble-lobby';
  const controls = Object.entries(actions).map(([action, key]) => `<span><kbd>${key}</kbd> ${action}</span>`);
  overlay.innerHTML = `<main>
    <header aria-label="Rumble">${wordmark}</header>
    <aside>${['Duel link', 'Controls', 'Settings']
      .map(
        (label, index) => `
      <button aria-label="${label}" title="${label}"><svg viewBox="0 0 24 24" aria-hidden="true">
        <path class="outline" d="${symbols[index]}"/><path d="${symbols[index]}"/></svg></button>`,
      )
      .join('')}</aside>
    <output hidden></output>
    <section>
      <nav aria-label="Mode"><button>1V1</button><i></i><button>2V2</button><i></i><button>SOLO</button></nav>
      <button class="fallback" hidden></button>
      <button class="play"><svg viewBox="0 0 30 38"><path fill="currentColor" d="M1 0L30 19 1 38Z"/></svg><span>PLAY</span></button>
      <div class="matching" hidden><span></span><button aria-label="Cancel">×</button></div>
    </section>
    </main><div class="hint" hidden></div>`;
  host.append(overlay);
  const find = <T extends HTMLElement = HTMLElement>(selector: string) => overlay.querySelector<T>(selector)!;
  const main = find('main'),
    hint = find('.hint'),
    modes = find('nav'),
    play = find('.play');
  const fallback = find('.fallback'),
    matching = find('.matching'),
    timer = find('.matching span');
  const output = find('output');
  const [invite, help, preferences] = overlay.querySelectorAll('aside button') as NodeListOf<HTMLButtonElement>;
  let mode: Mode = '1V1';
  let queue: AbortController | undefined;
  let started = 0;
  let displayedSecond = -1;
  let spawned = false;
  let firstVisit = true;
  let muted = false;
  const done = new Set<Action>();
  const visitKey = 'rumble.v4.visited';
  try {
    firstVisit = localStorage.getItem(visitKey) === null;
    localStorage.setItem(visitKey, '1');
  } catch {
    /* Storage may be disabled. Keep the hints session-local. */
  }

  function showHint() {
    const next = Object.keys(actions).findIndex((action) => !done.has(action as Action));
    hint.hidden = muted || !firstVisit || !spawned || next < 0;
    if (!hint.hidden) hint.innerHTML = controls[next];
  }
  function closeTools() {
    output.hidden = true;
  }
  function select(selected: Mode) {
    mode = selected;
    modes
      .querySelectorAll('button')
      .forEach((button) => button.setAttribute('aria-pressed', String(button.textContent === mode)));
  }
  function cancel() {
    if (!queue) return;
    queue.abort();
    queue = undefined;
    matching.hidden = fallback.hidden = true;
    modes.hidden = play.hidden = false;
    events.onCancel();
  }
  function enter(match: Match) {
    queue?.abort();
    queue = undefined;
    main.hidden = true;
    events.onMatch(match);
  }
  function tick(timestamp = now()) {
    if (!queue) return;
    const seconds = Math.max(0, Math.floor((timestamp - started) / 1000));
    if (displayedSecond === seconds) return;
    displayedSecond = seconds;
    timer.textContent = `MATCHING ${mode} · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    fallback.hidden = seconds < (events.fallbackAfterSeconds ?? 10);
    fallback.textContent = mode === '2V2' ? 'TRY 1V1' : 'PLAY 1V BOT';
  }

  const url = new URL(location.href);
  const duel = url.searchParams.get('duel');
  let code = duel && /^[A-Z0-9]{4}$/.test(duel) ? duel : undefined;
  function begin(selected: Mode) {
    closeTools();
    cancel();
    select(selected);
    if (selected === 'SOLO') return enter(selected);
    queue = new AbortController();
    const { signal } = queue;
    started = now();
    modes.hidden = play.hidden = true;
    matching.hidden = false;
    displayedSecond = -1;
    tick(started);
    events.onQueue(
      selected,
      signal,
      () => {
        if (!signal.aborted) enter(selected);
      },
      selected === '1V1' ? code : undefined,
    );
  }

  select(mode);
  modes.querySelectorAll('button').forEach((button) => (button.onclick = () => select(button.textContent as Mode)));
  play.onclick = () => {
    events.onPlay?.(mode);
    begin(mode);
  };
  find('.matching button').onclick = cancel;
  fallback.onclick = () => (mode === '2V2' ? begin('1V1') : enter('BOT'));
  invite.onclick = async () => {
    closeTools();
    code ??= Array.from(
      crypto.getRandomValues(new Uint8Array(4)),
      (value) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[value % 32],
    ).join('');
    const link = new URL(location.pathname, location.origin);
    link.searchParams.set('duel', code);
    output.hidden = false;
    try {
      await navigator.clipboard.writeText(link.href);
      output.textContent = 'COPIED · ' + code;
    } catch {
      output.textContent = link.href;
    }
  };
  help.onclick = () => {
    closeTools();
    events.onControls();
  };
  preferences.onclick = () => {
    closeTools();
    events.onSettings();
  };
  return {
    tick,
    cancel,
    /** Leave the menu for a match without a click, for launch parameters. */
    enter,
    get queueing() {
      return !!queue;
    },
    /** Returns true when Escape closed something in the lobby. */
    escape() {
      if (main.hidden) return false;
      if (!output.hidden) closeTools();
      else if (queue) cancel();
      else return false;
      return true;
    },
    /** Menus, death cam and results cover the first-visit hints. */
    hints(visible: boolean) {
      if (muted === !visible) return;
      muted = !visible;
      showHint();
    },
    firstPerson() {
      spawned = true;
      showHint();
    },
    performed(action: Action) {
      if (!spawned || done.has(action)) return;
      done.add(action);
      showHint();
    },
    reset() {
      cancel();
      matching.hidden = fallback.hidden = true;
      main.hidden = modes.hidden = play.hidden = spawned = false;
      showHint();
    },
    dispose() {
      cancel();
      overlay.remove();
    },
  };
}
