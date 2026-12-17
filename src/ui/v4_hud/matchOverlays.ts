import { knockoutLabel, type KnockoutCause } from './combatHud';
import { layer, write } from './layer';
import { weapon, WEAPONS, type WeaponId, type WeaponPair } from './weaponCatalog';

export interface DeathReport {
  cause: KnockoutCause;
  rival?: boolean;
  speed?: number;
  weapon?: WeaponId;
  picks: WeaponPair;
  seconds?: number;
}

/**
 * Non-blocking overlay over the live death cam. [M] opens the two filled slots. A finished
 * replacement applies at once, and the respawn timer keeps running.
 */
export function deathCam(host: HTMLElement, events: { onSwap: (picks: WeaponPair) => void; onToggle?: (open: boolean) => void }) {
  const { root, find } = layer(
    host,
    'rumble-death',
    `<div class="cause"><b class="edged"></b><span class="edged"></span></div>
    <div class="dock">
      <div class="swap" hidden>
        <div class="filled">${[0, 1].map((slot) => `<button class="tile" data-slot="${slot}" aria-pressed="false"></button>`).join('')}</div>
        <div class="choices">${WEAPONS.map(
          (entry) => `<button class="tile" data-id="${entry.id}">${entry.glyph}<span class="name">${entry.name}</span></button>`,
        ).join('')}</div>
      </div>
      <button class="toggle"><kbd>M</kbd><span class="edged">SWITCH LOADOUT</span></button>
      <div class="drain"><i></i></div>
    </div>`,
  );
  const swap = find('.swap');
  const drain = find('.drain i');
  const slots = [...root.querySelectorAll<HTMLButtonElement>('.filled .tile')];
  const choices = [...root.querySelectorAll<HTMLButtonElement>('.choices .tile')];
  let picks: WeaponPair = ['rocket_launcher', 'kinetic_carbine'];
  let editing = 0;
  let duration = 2.5;
  let remaining = 0;

  function render() {
    slots.forEach((button, slot) => {
      const entry = weapon(picks[slot]);
      button.innerHTML = `<b>${slot + 1}</b>${entry.glyph}<span class="name">${entry.name}</span>`;
      button.setAttribute('aria-pressed', String(slot === editing));
    });
    choices.forEach((button) => (button.disabled = picks.includes(button.dataset.id as WeaponId)));
  }

  function choose(id: WeaponId) {
    if (swap.hidden || picks.includes(id)) return;
    picks = [...picks] as WeaponPair;
    picks[editing] = id;
    editing = 1 - editing;
    render();
    events.onSwap(picks);
  }

  function toggle() {
    if (root.hidden) return;
    swap.hidden = !swap.hidden;
    render();
    events.onToggle?.(!swap.hidden);
  }

  slots.forEach((button) => (button.onclick = () => ((editing = Number(button.dataset.slot)), render())));
  choices.forEach((button) => (button.onclick = () => choose(button.dataset.id as WeaponId)));
  find<HTMLButtonElement>('.toggle').onclick = toggle;

  return {
    open(report: DeathReport) {
      picks = [...report.picks];
      editing = 0;
      duration = remaining = report.seconds ?? 2.5;
      swap.hidden = true;
      root.hidden = false;
      write(find('.cause b'), knockoutLabel(report.cause, report.speed));
      find('.cause span').innerHTML = report.rival ? `KNOCKED OUT BY RIVAL ${report.weapon ? weapon(report.weapon).glyph : ''}` : '';
      drain.style.width = '100%';
      render();
    },
    toggle,
    choose,
    tick(seconds: number) {
      if (root.hidden) return;
      remaining = Math.max(0, remaining - seconds);
      drain.style.width = `${(remaining / duration) * 100}%`;
    },
    close() {
      swap.hidden = true;
      root.hidden = true;
    },
    state: () => ({ open: !root.hidden, swapping: !swap.hidden, picks: [...picks], remaining }),
    dispose: () => root.remove(),
  };
}

export interface MatchResult {
  victory: boolean;
  score: number;
  rivalScore: number;
  /** Extra scoreboard rows beneath the score. */
  rows: [label: string, you: string | number, rival: string | number][];
  /** Players who must vote for the rematch: 2 in 1v1, 4 in 2v2. */
  seats?: number;
}

/** VICTORY or DEFEAT with a one-click rematch that counts every seat in. */
export function matchEnd(host: HTMLElement, events: { onRematch: () => void; onLobby: () => void }) {
  const { root, find } = layer(
    host,
    'rumble-end',
    `<div class="result">
      <h2 class="edged"></h2>
      <table class="edged"><thead><tr><th></th><th class="you">YOU</th><th class="rival">RIVAL</th></tr></thead><tbody></tbody></table>
      <div class="actions"><button class="wedge rematch"></button><button class="lobby edged">LOBBY</button></div>
    </div>`,
  );
  const rematch = find<HTMLButtonElement>('.rematch');
  let requested = false;
  let ready = 0;
  let seats = 2;

  function renderButton() {
    rematch.textContent = `REMATCH ${ready}/${seats}`;
    rematch.disabled = requested;
  }

  rematch.onclick = () => {
    if (requested) return;
    requested = true;
    ready = Math.min(seats, ready + 1);
    renderButton();
    events.onRematch();
  };
  find<HTMLButtonElement>('.lobby').onclick = () => events.onLobby();

  return {
    open(result: MatchResult) {
      requested = false;
      ready = 0;
      seats = result.seats ?? 2;
      root.hidden = false;
      root.classList.toggle('defeat', !result.victory);
      write(find('h2'), result.victory ? 'VICTORY' : 'DEFEAT');
      const rows: MatchResult['rows'] = [['', result.score, result.rivalScore], ...result.rows];
      find('tbody').innerHTML = rows
        .map(([label, you, rival]) => `<tr><th>${label}</th><td class="you">${you}</td><td class="rival">${rival}</td></tr>`)
        .join('');
      renderButton();
    },
    /** Other players accepted the rematch. */
    addReady(count = 1) {
      ready = Math.min(seats, ready + count);
      renderButton();
    },
    close() {
      root.hidden = true;
    },
    state: () => ({ open: !root.hidden, ready, requested }),
    dispose: () => root.remove(),
  };
}
