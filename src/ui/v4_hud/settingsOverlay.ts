import { controlsDiagram } from './controlsDiagram';
import { layer } from './layer';

export type GraphicsTier = 'low' | 'medium' | 'high' | 'ultra';

export interface GameSettings {
  /** Mouse look multiplier. */
  sensitivity: number;
  /** Horizontal field of view in degrees at 16:9. */
  fieldOfView: number;
  graphics: GraphicsTier;
  /** Master volume, 0..1. */
  volume: number;
  /** Weather cycle: 0 is Control (Pacific afternoon), 1 is preset A (golden hour). */
  weather: number;
  reducedMotion: boolean;
}

// Late afternoon retains detail in shaded streets. The far end of the
// existing daylight curve has the strongest marine fog and lowest sun.
const goldenHour = 0.72;
const weatherPresets = [['Noon', 0], ['Golden hour', goldenHour], ['Fog', 1]] as const;
const storageKey = 'rumble.v4.settings';
const tiers: GraphicsTier[] = ['low', 'medium', 'high', 'ultra'];

export function loadSettings(): GameSettings {
  const defaults: GameSettings = {
    sensitivity: 1,
    fieldOfView: 100,
    graphics: 'high',
    volume: 0.8,
    weather: goldenHour,
    reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
  };
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    // The old boot wrote only { weather: 0 } even if the player never
    // touched settings. A drawer save always includes the other controls.
    if (saved.weather === 0 && Object.keys(saved).length === 1) return defaults;
    return { ...defaults, ...saved };
  } catch {
    return defaults;
  }
}

const sliders = [
  { key: 'sensitivity', label: 'SENSITIVITY', min: 0.2, max: 3, step: 0.05, show: (value: number) => value.toFixed(2) },
  { key: 'fieldOfView', label: 'FIELD OF VIEW', min: 80, max: 120, step: 1, show: (value: number) => `${value}°` },
  { key: 'volume', label: 'VOLUME', min: 0, max: 1, step: 0.01, show: (value: number) => `${Math.round(value * 100)}` },
  {
    key: 'weather',
    label: 'SUN & HAZE',
    min: 0,
    max: 1,
    step: 0.01,
    show: (value: number) => `${Math.round(value * 100)}%`,
  },
] as const;

export type DrawerTab = 'controls' | 'settings';

/** `?` shows the controls silhouette, ESC the quick settings. One drawer, two tabs. */
export function settingsOverlay(
  host: HTMLElement,
  events: { solo?: () => boolean; onChange: (settings: GameSettings) => void; onClose?: () => void; onLeave?: () => void },
) {
  const settings = loadSettings();
  const { root, find } = layer(
    host,
    'rumble-drawer',
    `<aside aria-label="Controls and settings">
      <nav>
        <button class="tab" role="tab" data-tab="controls">CONTROLS</button>
        <button class="tab" role="tab" data-tab="settings">SETTINGS</button>
        <button class="close" aria-label="Close">×</button>
      </nav>
      <div data-panel="controls"></div>
      <div data-panel="settings">
        <div class="sliders">
          ${sliders
            .map(
              ({ key, label, min, max, step }) =>
                `<label for="rumble-${key}">${label}</label><input id="rumble-${key}" type="range" min="${min}" max="${max}" step="${step}"><output></output>`,
            )
            .join('')}
          <span>WEATHER</span><div class="tiers">${weatherPresets.map(([label, phase]) => `<button data-weather="${phase}">${label.toUpperCase()}</button>`).join('')}</div>
          <span>GRAPHICS</span><div class="tiers">${tiers.map((tier) => `<button data-tier="${tier}">${tier.toUpperCase()}</button>`).join('')}</div>
        </div>
        <p><label class="motion"><input type="checkbox"> REDUCED MOTION</label></p>
      </div>
      <button class="leave" hidden>LEAVE TO LOBBY</button>
    </aside>`,
  );

  function publish() {
    try {
      localStorage.setItem(storageKey, JSON.stringify(settings));
    } catch {
      /* Storage may be disabled. The values still apply to this session. */
    }
    events.onChange({ ...settings });
  }

  for (const { key, show } of sliders) {
    const input = find<HTMLInputElement>(`#rumble-${key}`);
    const output = input.nextElementSibling as HTMLOutputElement;
    const presets = key === 'weather' ? [...root.querySelectorAll<HTMLButtonElement>('[data-weather]')] : [];
    for (const button of presets) {
      button.onclick = () => {
        input.value = button.dataset.weather!;
        input.dispatchEvent(new Event('input'));
      };
    }
    const render = () => {
      for (const button of presets) button.setAttribute('aria-pressed', String(input.value === button.dataset.weather));
      output.textContent = show(Number(input.value));
      const share = (Number(input.value) - Number(input.min)) / (Number(input.max) - Number(input.min));
      input.style.setProperty('--fill', `${share * 100}%`);
    };
    input.value = String(settings[key]);
    render();
    input.oninput = () => {
      settings[key] = Number(input.value);
      render();
      publish();
    };
  }
  const tierButtons = [...root.querySelectorAll<HTMLButtonElement>('[data-tier]')];
  const renderTiers = () =>
    tierButtons.forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.tier === settings.graphics)));
  tierButtons.forEach(
    (button) =>
      (button.onclick = () => {
        settings.graphics = button.dataset.tier as GraphicsTier;
        renderTiers();
        publish();
      }),
  );
  renderTiers();
  const motion = find<HTMLInputElement>('.motion input');
  motion.checked = settings.reducedMotion;
  motion.onchange = () => {
    settings.reducedMotion = motion.checked;
    publish();
  };

  let current: DrawerTab = 'controls';
  function select(tab: DrawerTab) {
    if (tab === 'controls') find('[data-panel="controls"]').innerHTML = controlsDiagram(events.solo?.());
    current = tab;
    root.querySelectorAll<HTMLElement>('[data-tab]').forEach((button) => button.setAttribute('aria-selected', String(button.dataset.tab === tab)));
    root.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => (panel.hidden = panel.dataset.panel !== tab));
  }
  root.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((button) => (button.onclick = () => select(button.dataset.tab as DrawerTab)));

  function close() {
    if (root.hidden) return;
    root.hidden = true;
    events.onClose?.();
  }
  find('.close').onclick = close;
  // Leaving must not run `onClose`: that resumes play and would capture the mouse over the menu.
  find('.leave').onclick = () => {
    root.hidden = true;
    events.onLeave?.();
  };
  select(current);

  return {
    settings: () => ({ ...settings }),
    get isOpen() {
      return !root.hidden;
    },
    get tab() {
      return current;
    },
    open(tab: DrawerTab, inGame = false) {
      select(tab);
      find('.leave').hidden = !inGame;
      root.hidden = false;
    },
    close,
    dispose: () => root.remove(),
  };
}
