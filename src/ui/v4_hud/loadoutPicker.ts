import { layer, write } from './layer';
import { DEFAULT_PAIR, WEAPONS, weapon, type WeaponId, type WeaponPair } from './weaponCatalog';

export interface PickerEvents {
  /** The local player confirmed two weapons. */
  onLock: (picks: WeaponPair) => void;
  /** The countdown ran out. Empty slots have been filled with the defaults. */
  onStart: (picks: WeaponPair) => void;
}

export interface PickerOptions {
  seconds?: number;
  picks?: WeaponPair;
  rivalName?: string;
}

const snapSeconds = 5;

/**
 * Frozen-spawn loadout picker: any two of six, then LOCK IN. The clock is driven by `tick`
 * so a server or a test decides how time passes.
 */
export function loadoutPicker(host: HTMLElement, events: PickerEvents) {
  const tiles = WEAPONS.map(
    (entry) => `<button class="tile" data-id="${entry.id}" aria-pressed="false">
      <span class="slot-number" hidden></span>${entry.glyph}<span class="name">${entry.name}</span></button>`,
  ).join('');
  const { root, find } = layer(
    host,
    'rumble-picker',
    `<div class="clock-row">
      <div class="players">
        <div class="player you"><span class="edged">YOU</span><i class="dash"></i></div>
        <b class="clock edged"></b>
        <div class="player rival"><i class="dash"></i><span class="edged rival-name">RIVAL</span></div>
      </div>
      <span class="status edged"></span>
    </div>
    <div class="rack">
      <span class="prompt edged">PICK ANY 2</span>
      <div class="tiles">${tiles}</div>
      <div class="spec"><p class="edged"></p><div class="stats edged"></div></div>
      <button class="wedge lock">LOCK IN</button>
      <div class="built-in edged">BUILT-IN: <kbd>RMB</kbd> LEFT-ARM GRAPPLE · <kbd>G</kbd> 2× C4</div>
    </div>`,
  );
  const buttons = [...root.querySelectorAll<HTMLButtonElement>('.tile')];
  const clock = find('.clock');
  const status = find('.status');
  const prompt = find('.prompt');
  const line = find('.spec p');
  const stats = find('.stats');
  const lockButton = find<HTMLButtonElement>('.lock');

  let picks: (WeaponId | null)[] = [null, null];
  let filled: number[] = [];
  let focus: WeaponId = DEFAULT_PAIR[0];
  let remaining = 30;
  let locked = false;
  let rivalLocked = false;
  let open = false;

  function renderClock() {
    const both = locked && rivalLocked;
    const whole = Math.ceil(remaining);
    write(clock, both || whole <= snapSeconds ? String(whole) : `0:${String(whole).padStart(2, '0')}`);
    clock.classList.toggle('snap', both || whole <= snapSeconds);
    write(
      status,
      both ? 'BOTH LOCKED IN · DROPPING IN' : locked ? 'LOCKED IN · WAITING FOR RIVAL' : 'SPAWN FROZEN · LOCK IN TOGETHER FOR A 5S START',
    );
  }

  function renderSpec() {
    const entry = weapon(focus);
    line.innerHTML = `<b>${entry.name}</b> · ${entry.line}`;
    stats.innerHTML = entry.stats
      .map(
        ([label, value]) =>
          `<span class="stat">${label} ${Array.from({ length: 5 }, (_, pip) => `<i class="${pip < value ? 'on' : ''}"></i>`).join('')}</span>`,
      )
      .join('');
  }

  function render() {
    for (const button of buttons) {
      const slot = picks.indexOf(button.dataset.id as WeaponId);
      button.setAttribute('aria-pressed', String(slot >= 0));
      button.disabled = locked;
      const badge = button.querySelector<HTMLElement>('.slot-number')!;
      badge.hidden = slot < 0;
      badge.textContent = String(slot + 1);
    }
    find('.tiles').classList.toggle('locked', locked);
    find('.player.you').classList.toggle('ready', locked);
    find('.player.rival').classList.toggle('ready', rivalLocked);
    const chosen = picks.filter(Boolean).length;
    write(prompt, locked ? 'LOADOUT SET' : chosen === 2 ? 'LOCK IN OR SWAP A PICK' : `PICK ANY 2 · ${chosen}/2`);
    lockButton.disabled = locked || chosen < 2;
    write(lockButton, locked ? 'LOCKED ✓' : 'LOCK IN');
    renderClock();
  }

  function choose(id: WeaponId) {
    if (!open || locked) return;
    focus = id;
    const current = picks.indexOf(id);
    if (current >= 0) {
      picks[current] = null;
      filled = filled.filter((slot) => slot !== current);
    } else {
      // A third choice replaces whichever pick has been held longest.
      const empty = picks.indexOf(null);
      const slot = empty >= 0 ? empty : filled.shift()!;
      picks[slot] = id;
      filled.push(slot);
    }
    renderSpec();
    render();
  }

  function snapWhenBothReady() {
    if (locked && rivalLocked) remaining = Math.min(remaining, snapSeconds);
  }

  function lock() {
    if (!open || locked || picks.includes(null)) return;
    locked = true;
    snapWhenBothReady();
    render();
    events.onLock(picks as WeaponPair);
  }

  for (const button of buttons) {
    const id = button.dataset.id as WeaponId;
    button.onclick = () => choose(id);
    button.onmouseenter = () => {
      focus = id;
      renderSpec();
    };
  }
  lockButton.onclick = lock;

  return {
    open(options: PickerOptions = {}) {
      picks = options.picks ? [...options.picks] : [null, null];
      filled = options.picks ? [0, 1] : [];
      focus = picks[0] ?? DEFAULT_PAIR[0];
      remaining = options.seconds ?? 30;
      locked = rivalLocked = false;
      open = true;
      root.hidden = false;
      write(find('.rival-name'), options.rivalName ?? 'RIVAL');
      renderSpec();
      render();
    },
    close() {
      open = false;
      root.hidden = true;
    },
    choose,
    lock,
    setRivalLocked() {
      if (!open || rivalLocked) return;
      rivalLocked = true;
      snapWhenBothReady();
      render();
    },
    tick(seconds: number) {
      if (!open) return;
      remaining = Math.max(0, remaining - seconds);
      renderClock();
      // A small tolerance keeps fixed-step float error from adding a frame.
      if (remaining > 1e-6) return;
      for (const id of DEFAULT_PAIR) {
        const empty = picks.indexOf(null);
        if (empty >= 0 && !picks.includes(id)) picks[empty] = id;
      }
      open = false;
      root.hidden = true;
      events.onStart(picks as WeaponPair);
    },
    state: () => ({ open, picks: [...picks], locked, rivalLocked, remaining }),
    dispose: () => root.remove(),
  };
}
