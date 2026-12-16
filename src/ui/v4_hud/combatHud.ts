import { bindings } from './controlsDiagram';
import { layer, write } from './layer';
import type { V4WeaponId } from '../../shared/v4_protocol';
import { grappleGlyph, weaponGlyph } from './weaponCatalog';

export type KnockoutCause = 'airshot' | 'wall' | 'facade' | 'cybercab_crush' | 'derailed' | 'bay_dunk' | 'damage';
export type Side = 'you' | 'rival';

export function knockoutLabel(cause: KnockoutCause, speed?: number) {
  if (cause === 'airshot') return 'AIRSHOT';
  if (cause === 'wall') return speed === undefined ? 'WALL' : `WALL · ${Math.round(speed)} m/s`;
  if (cause === 'facade') return 'FACADE CRUSH';
  if (cause === 'cybercab_crush') return 'CYBERCAB CRUSH';
  if (cause === 'derailed') return 'DERAILED';
  if (cause === 'bay_dunk') return 'BAY DUNK';
  return 'KNOCKOUT';
}

export interface CombatHudState {
  mode: 'match' | 'sandbox';
  scoreTarget: number;
  score: number;
  rivalScore: number;
  clockSeconds: number;
  health: number;
  shield: number;
  /** Match: the two picks. Sandbox: the six weapons and the five toys. */
  weapons: readonly V4WeaponId[];
  activeIndex: number;
  ammo: number | null;
  magazine: number | null;
  /** 0..1 while reloading or cooling, otherwise null. */
  reload: number | null;
  chargesReady: number;
  chargesArmed: number;
  /** 0..1 while G is held with armed charges. */
  detonate: number;
  holdingCharge: boolean;
  grappling: boolean;
}

export interface Knockout {
  cause: KnockoutCause;
  speed?: number;
  attacker: Side;
  weapon?: V4WeaponId;
}

const ringLength = 2 * Math.PI * 27;
const reticle = `<svg class="reticle" viewBox="-120 -120 240 240">
  <g fill="none" stroke-linecap="square">
    <path stroke="#16181d" stroke-width="5.5" d="M0-16V-8M0 8V16M-16 0H-8M8 0H16"/>
    <path stroke="#fffef3" stroke-width="2.4" d="M0-16V-8M0 8V16M-16 0H-8M8 0H16"/>
    <g class="marker" opacity="0">
      <path stroke="#16181d" stroke-width="7" d="M-22-22L-12-12M22-22L12-12M-22 22L-12 12M22 22L12 12"/>
      <path class="strokes" stroke="#fffef3" stroke-width="3.4" d="M-22-22L-12-12M22-22L12-12M-22 22L-12 12M22 22L12 12"/>
    </g>
    <g class="incoming" opacity="0">
      <path stroke="#16181d" stroke-width="13" d="M-44-84A95 95 0 0 1 44-84"/>
      <path stroke="#ff593f" stroke-width="8" d="M-44-84A95 95 0 0 1 44-84"/>
    </g>
  </g>
</svg>`;

/** The B1 Downhill combat HUD. It is a pure view: the host owns every value it shows. */
export function combatHud(host: HTMLElement) {
  const { root, find } = layer(
    host,
    'rumble-combat',
    `<div class="score"><span class="pips you"></span><b class="you-score"></b><b class="clock"></b><b class="rival-score"></b><span class="pips rival"></span></div>
    <div class="reset edged"><kbd>R</kbd> ${bindings(true).r}</div>
    <div class="vitals">
      <i class="plus edged">+</i><b class="health edged"></b>
      <div class="bars"><span class="shield">${'<i></i>'.repeat(4)}</span><span class="body">${'<i></i>'.repeat(5)}</span></div>
    </div>
    <div class="kit">
      <div class="ammo"><span class="glyph"></span><b class="edged"></b></div>
      <div class="reload" hidden><i></i></div>
      <div class="slots"></div>
    </div>
    ${reticle}
    <div class="numbers"></div>
    <div class="feed"></div>
    <div class="banner" hidden><b class="edged"></b><span class="edged"></span></div>
    <b class="countdown edged" hidden></b>`,
  );
  const slots = find('.slots');
  const health = find('.health');
  const ammo = find('.ammo b');
  const glyph = find('.glyph');
  const reload = find('.reload');
  const banner = find('.banner');
  const countdown = find('.countdown');
  const feed = find('.feed');
  const numbers = find('.numbers');
  const marker = root.querySelector<SVGGElement>('.marker')!;
  const markerStrokes = marker.querySelector<SVGPathElement>('.strokes')!;
  const incoming = root.querySelector<SVGGElement>('.incoming')!;
  const shieldSegments = [...root.querySelectorAll<HTMLElement>('.shield i')];
  const bodySegments = [...root.querySelectorAll<HTMLElement>('.body i')];

  let slotKey = '';
  let pipKey = '';
  let spin = 0;
  let detonating = 0;
  let bannerTime = 0;
  let markerTime = 0;
  let markerKill = false;
  let incomingTime = 0;
  let floating: { element: HTMLElement; age: number; x: number; y: number; total: number; key: string }[] = [];
  let entries: { element: HTMLElement; age: number }[] = [];

  function buildSlots(state: CombatHudState) {
    const keys = bindings(state.mode === 'sandbox');
    slots.innerHTML =
      state.weapons.slice(0, keys.slots)
        .map((id, index) => `<span class="slot" data-weapon="${id}">${index + 1}${weaponGlyph(id)}</span>`)
        .join('') +
      `<span class="slot hook">RMB${grappleGlyph}</span>
      <span class="charges"><svg viewBox="0 0 64 64">
        <circle cx="32" cy="32" r="27" fill="none" stroke="#16181d" stroke-width="9" opacity="0.7"/>
        <circle class="spinner" cx="32" cy="32" r="31.5" fill="none" stroke="#fffef3" stroke-width="2.5" stroke-dasharray="14 35.5" opacity="0"/>
        <circle class="progress" cx="32" cy="32" r="27" fill="none" stroke="#ffda19" stroke-width="6" stroke-dasharray="${ringLength}" stroke-dashoffset="${ringLength}" transform="rotate(-90 32 32)"/>
      </svg><kbd>G</kbd><span class="count edged"></span></span>`;
  }

  return {
    update(state: CombatHudState) {
      root.classList.toggle('sandbox', state.mode === 'sandbox');
      find('.score').hidden = state.mode === 'sandbox';
      find('.reset').hidden = state.mode !== 'sandbox';

      const pips = `${state.scoreTarget}:${state.score}:${state.rivalScore}`;
      if (pips !== pipKey) {
        pipKey = pips;
        const row = (count: number) =>
          Array.from({ length: state.scoreTarget }, (_, index) => `<i class="${index < count ? 'on' : ''}"></i>`).join('');
        find('.pips.you').innerHTML = row(state.score);
        find('.pips.rival').innerHTML = row(state.rivalScore);
      }
      write(find('.you-score'), String(state.score));
      write(find('.rival-score'), String(state.rivalScore));
      const clock = Math.max(0, Math.ceil(state.clockSeconds));
      write(find('.clock'), `${Math.floor(clock / 60)}:${String(clock % 60).padStart(2, '0')}`);

      write(health, String(Math.max(0, Math.ceil(state.health))));
      health.classList.toggle('low', state.health <= 30);
      shieldSegments.forEach((segment, index) =>
        segment.style.setProperty('--fill', `${Math.max(0, Math.min(1, state.shield / 10 - index)) * 100}%`),
      );
      bodySegments.forEach((segment, index) =>
        segment.style.setProperty('--fill', `${Math.max(0, Math.min(1, state.health / 20 - index)) * 100}%`),
      );

      const key = state.weapons.join();
      if (key !== slotKey) {
        slotKey = key;
        buildSlots(state);
      }
      const active = state.weapons[state.activeIndex];
      slots.querySelectorAll('.slot[data-weapon]').forEach((slot, index) => slot.classList.toggle('on', index === state.activeIndex));
      slots.querySelector('.hook')!.classList.toggle('live', state.grappling);
      if (glyph.dataset.weapon !== active) {
        glyph.dataset.weapon = active;
        glyph.innerHTML = weaponGlyph(active);
      }
      const ammoMarkup =
        state.ammo === null ? '∞' : state.magazine === null ? `${state.ammo}<small>%</small>` : `${state.ammo}<small>/${state.magazine}</small>`;
      if (ammo.dataset.value !== ammoMarkup) {
        ammo.dataset.value = ammoMarkup;
        ammo.innerHTML = ammoMarkup;
      }
      reload.hidden = state.reload === null;
      if (state.reload !== null) reload.querySelector('i')!.style.width = `${state.reload * 100}%`;

      detonating = state.detonate;
      const charges = slots.querySelector('.charges')!;
      charges.classList.toggle('holding', state.holdingCharge);
      charges.querySelector('.progress')!.setAttribute('stroke-dashoffset', String(ringLength * (1 - state.detonate)));
      charges.querySelector('.spinner')!.setAttribute('opacity', state.detonate > 0 ? '1' : '0');
      const count = charges.querySelector('.count')!;
      const markup =
        state.mode === 'sandbox'
          ? '∞'
          : Array.from({ length: 2 }, (_, index) => {
              const status = index < state.chargesArmed ? 'armed' : index < state.chargesArmed + state.chargesReady ? 'ready' : '';
              return `<i class="${status}"></i>`;
            }).join('');
      if (count.getAttribute('data-value') !== markup) {
        count.setAttribute('data-value', markup);
        count.innerHTML = markup;
      }
    },

    /** Floating number at a screen point. Hits on one target within a moment add up. */
    damageNumber(x: number, y: number, amount: number, kind: 'health' | 'shield' | 'break' | 'ko' = 'health', target = 'rival') {
      const recent = floating.find((entry) => entry.key === `${target}:${kind}` && entry.age < 0.28);
      if (recent) {
        recent.total += amount;
        recent.age = 0;
        recent.x = x;
        recent.y = y;
        recent.element.textContent = String(Math.round(recent.total));
        return;
      }
      const element = document.createElement('span');
      element.className = `number edged ${kind}`;
      element.textContent = String(Math.round(amount));
      numbers.append(element);
      const offset = (floating.length % 3) * 26 - 26;
      floating.push({ element, age: 0, x: x + offset, y, total: amount, key: `${target}:${kind}` });
      element.style.left = `${x + offset}px`;
      element.style.top = `${y}px`;
    },

    hitMarker(kill = false) {
      markerTime = kill ? 0.45 : 0.18;
      markerKill = kill;
      markerStrokes.setAttribute('stroke', kill ? '#ff593f' : '#fffef3');
      marker.setAttribute('opacity', '1');
    },

    /** Angle in radians relative to the view: 0 is ahead, positive is to the right. */
    damageFrom(angle: number) {
      incomingTime = 0.9;
      incoming.setAttribute('transform', `rotate(${(angle * 180) / Math.PI})`);
      incoming.setAttribute('opacity', '1');
    },

    knockout({ cause, speed, attacker, weapon: used }: Knockout) {
      const victim = attacker === 'you' ? 'RIVAL' : 'YOU';
      const line = document.createElement('div');
      line.className = 'edged';
      line.innerHTML = `<span class="${attacker}">${attacker.toUpperCase()}</span>${used ? weaponGlyph(used) : '✕'}<span class="${
        attacker === 'you' ? 'rival' : 'you'
      }">${victim}</span>`;
      feed.prepend(line);
      entries.push({ element: line, age: 0 });
      if (attacker === 'you') {
        banner.hidden = false;
        bannerTime = 1.6;
        write(banner.querySelector('b')!, knockoutLabel(cause, speed));
        write(banner.querySelector('span')!, 'RIVAL DOWN');
      }
    },

    countdown(value: number | null) {
      countdown.hidden = value === null;
      if (value !== null) write(countdown, String(value));
    },

    tick(seconds: number) {
      spin = (spin + seconds * 420) % 360;
      if (detonating > 0) slots.querySelector('.spinner')?.setAttribute('transform', `rotate(${spin} 32 32)`);
      if (bannerTime > 0 && (bannerTime -= seconds) <= 0) banner.hidden = true;
      if (markerTime > 0) {
        markerTime -= seconds;
        // The four strokes close five pixels toward the reticle.
        const closed = 1 - Math.max(0, markerTime) / (markerKill ? 0.45 : 0.18);
        marker.setAttribute('transform', `scale(${(markerKill ? 1.35 : 1.12) - 0.22 * Math.min(1, closed * 2)})`);
        if (markerTime <= 0) marker.setAttribute('opacity', '0');
      }
      if (incomingTime > 0) {
        incomingTime -= seconds;
        incoming.setAttribute('opacity', String(Math.max(0, Math.min(1, incomingTime * 2))));
      }
      floating = floating.filter((entry) => {
        entry.age += seconds;
        if (entry.age > 0.85) {
          entry.element.remove();
          return false;
        }
        entry.element.style.left = `${entry.x}px`;
        entry.element.style.top = `${entry.y - 46 * (1 - (1 - entry.age / 0.85) ** 3)}px`;
        entry.element.style.opacity = String(Math.min(1, (0.85 - entry.age) * 4));
        return true;
      });
      entries = entries.filter((entry) => {
        entry.age += seconds;
        if (entry.age < 3) return true;
        entry.element.remove();
        return false;
      });
    },

    show(visible: boolean) {
      root.hidden = !visible;
    },

    /** Clears transient feedback between lives and matches. */
    clear() {
      floating.forEach((entry) => entry.element.remove());
      entries.forEach((entry) => entry.element.remove());
      floating = [];
      entries = [];
      bannerTime = markerTime = incomingTime = 0;
      banner.hidden = countdown.hidden = true;
      marker.setAttribute('opacity', '0');
      incoming.setAttribute('opacity', '0');
    },

    dispose: () => root.remove(),
  };
}
