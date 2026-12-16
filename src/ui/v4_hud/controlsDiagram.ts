/** Keyboard and mouse silhouettes with the bound keys painted in. Labels only, no prose. */

interface Key {
  label: string;
  width?: number;
  verb?: string;
  kind?: 'move' | 'action';
}

const action = (label: string, verb: string, width?: number): Key => ({ label, verb, width, kind: 'action' });
const move = (label: string): Key => ({ label, kind: 'move' });
const blank = (label: string, width?: number): Key => ({ label, width });

export const bindings = (solo: boolean) => ({
  slots: solo ? 6 : 2,
  r: solo ? 'RESET' : 'RELOAD',
  sprint: 'SPRINT',
  slide: 'SLIDE',
});

function keyboard(solo: boolean) {
  const keys = bindings(solo);
  const rows: Key[][] = [
    [action('ESC', 'MENU'), blank('', 14), ...[1, 2, 3, 4, 5, 6].map((i) => (i <= keys.slots ? action(String(i), 'SWAP') : blank(String(i))))],
    [blank('TAB', 76), action('Q', 'SWAP'), move('W'), blank('E'), action('R', keys.r), blank('T'), blank('Y')],
    [blank('CAPS', 90), move('A'), move('S'), move('D'), blank('F'), action('G', 'C4'), blank('H')],
    [
      action('SHIFT', keys.sprint, 118),
      blank('Z'),
      blank('X'),
      action('C', keys.slide),
      blank('V'),
      blank('B'),
      blank('N'),
      action('M', 'LOADOUT'),
    ],
    [action('CTRL', keys.slide, 76), blank('ALT', 66), action('SPACE', 'JUMP · WALL-BOUNCE', 320)],
  ];

  const unit = 58;
  const gap = 7;

  return rows
    .map((row, line) => {
      let x = 2;
      return row
        .map(({ label, width = unit, verb, kind }) => {
          const key = label
            ? `<g class="key ${kind ?? ''}"><rect x="${x}" y="${line * (unit + gap)}" width="${width}" height="${unit}" rx="6"/>
              <text x="${x + width / 2}" y="${line * (unit + gap) + (verb ? 27 : 35)}">${label}</text>
              ${verb ? `<text class="verb" x="${x + width / 2}" y="${line * (unit + gap) + 47}">${verb}</text>` : ''}</g>`
            : '';
          x += width + gap;
          return key;
        })
        .join('');
    })
    .join('');
}

export function controlsDiagram(solo = false) {
  return `<svg class="diagram" viewBox="-6 -6 640 560" role="img" aria-label="Keyboard and mouse controls">
    ${keyboard(solo)}
    <g transform="translate(236 338)">
      <path class="mouse" d="M14 70C14 20 46 4 82 4S150 20 150 70V138C150 182 122 206 82 206S14 182 14 138Z"/>
      <path class="hot" d="M17 80C16 32 38 9 79 7V80Z"/>
      <path class="hot" d="M147 80C148 32 126 9 85 7V80Z"/>
      <path class="mouse" d="M14 82H150"/>
      <rect class="hot" x="72" y="24" width="20" height="40" rx="10"/>
      <path class="leader" d="M36 44H-42"/><text class="callout" x="-78" y="51">FIRE</text>
      <path class="leader" d="M128 44H206"/><text class="callout" x="256" y="51">GRAPPLE</text>
      <path class="leader" d="M82 24V-2H206"/><text class="callout" x="242" y="5">SWAP</text>
    </g>
    <g transform="translate(4 452)">
      <circle class="ring" cx="30" cy="62" r="24" stroke-dasharray="112 151" transform="rotate(-90 30 62)"/>
      <g class="key action"><rect x="14" y="46" width="32" height="32" rx="5"/><text x="30" y="69">G</text></g>
      <text class="legend" x="70" y="52">TAP · THROW</text>
      <text class="legend" x="70" y="84">HOLD · DETONATE</text>
    </g>
  </svg>`;
}
