import type { PvpWeaponId, ToyboxWeaponId, V4WeaponId } from '../../shared/v4_protocol';

/** The six full weapons of the pick-any-two sandbox, keyed by the shared protocol ids. */
export type WeaponId = PvpWeaponId;
export type WeaponPair = [WeaponId, WeaponId];

export interface Weapon {
  id: WeaponId;
  name: string;
  line: string;
  stats: [label: string, pips: number][];
  /** Shots per magazine. `null` for weapons without ammunition. */
  magazine: number | null;
  /** Seconds between shots while the trigger is held. */
  interval: number;
  reloadSeconds: number;
  glyph: string;
}

const svg = (body: string) => `<svg viewBox="0 0 120 40" aria-hidden="true">${body}</svg>`;
const shell = (d: string, extra = '') => `<path fill="currentColor" d="${d}"${extra}/>`;
const accent = (d: string) => `<path fill="var(--glyph-accent)" d="${d}"/>`;
const detail = (d: string) => `<path fill="var(--glyph-detail)" d="${d}"/>`;

export const WEAPONS: readonly Weapon[] = [
  {
    id: 'rocket_launcher',
    name: 'LAUNCHER',
    line: 'ONE STRAIGHT ROCKET · YOUR OWN BLAST THROWS YOU TOO',
    stats: [['HIT', 5], ['SPEED', 2], ['CHAOS', 4]],
    magazine: 3,
    interval: 0.8,
    reloadSeconds: 0.65,
    glyph: svg(
      shell('M19 12.5L12 8.5H5.5L4 10V25L5.5 26.5H12L19 22.5ZM17 12H103V23H17ZM51 7.5H58V12H51ZM47 4.2H63V8.8H46L45 7.8V6.2ZM52.5 22H61.5L59 35.5H50ZM80 22H87.5L88.5 31.5L86.5 33.5H81.5L80.5 32.5ZM101 9.5H103V7.5H114L116 9.5V25.5L114 27.5H103V25.5H101Z') +
        accent('M39.5 9.5H62.5L64 11V24L62.5 25.5H39.5L38 24V11Z') +
        detail('M42 13.4H60V14.6H42ZM42 20.4H60V21.6H42ZM106.5 8.5H107.7V26.5H106.5Z'),
    ),
  },
  {
    id: 'kinetic_carbine',
    name: 'CARBINE',
    line: 'HITSCAN · FIVE BODY HITS DROP A DUMMY',
    stats: [['HIT', 3], ['SPEED', 5], ['CHAOS', 1]],
    magazine: 20,
    interval: 0.1,
    reloadSeconds: 1.35,
    glyph: svg(
      shell('M3 12H28V16H36V10H45V5H61V10H87V14H103V16H117V21H87V24H69L76 35H62L57 24H48L43 35H33L36 23H28L4 30Z') +
        accent('M47 11H58V23H47Z') +
        detail('M65 14H82V16H65ZM65 18H82V20H65Z'),
    ),
  },
  {
    id: 'thermal_cutter',
    name: 'CUTTER',
    line: 'HOLD THE BEAM · CUT THE LAST SUPPORT, DROP THE BAY',
    stats: [['HIT', 4], ['SPEED', 4], ['CHAOS', 4]],
    magazine: null,
    interval: 0.08,
    reloadSeconds: 1.2,
    glyph: svg(
      shell('M10 13H25L30 8H60V11H81L90 17H106V21H89L80 26H58L54 36H43L45 25H36L29 34H19L23 25H10ZM92 7H116V11H92ZM92 27H116V31H92Z') +
        accent('M45 9H64V26H45Z') +
        detail('M49 13H60V15H49ZM49 18H60V20H49Z'),
    ),
  },
  {
    id: 'frag_mortar',
    name: 'MORTAR',
    line: 'ONE BOUNCE, ONE CLANK, THEN IT BURSTS',
    stats: [['HIT', 5], ['SPEED', 2], ['CHAOS', 4]],
    magazine: 2,
    interval: 0.95,
    reloadSeconds: 1.65,
    glyph: svg(
      shell('M10 15L24 11H33V9H79V6H109V29H79V26H66L62 35H51V26H39L35 35H25L27 26H10ZM44 3H58V8H44Z') +
        accent('M79 6H87V29H79ZM101 6H105V29H101Z') +
        detail('M35 12H70V14H35ZM35 17H70V19H35ZM35 22H70V24H35Z'),
    ),
  },
  {
    id: 'gravity_sling',
    name: 'GRAV SLING',
    line: 'YANK A SIGN OR A CYBERCAB · THROW IT AT THEM',
    stats: [['HIT', 4], ['SPEED', 2], ['CHAOS', 5]],
    magazine: null,
    interval: 0.45,
    reloadSeconds: 0,
    glyph: svg(
      shell('M11 15H37V8H70L85 2H109L96 11H88L79 19L88 29H96L109 38H85L69 30H52L48 36H35L38 27H11ZM89 16H97V24H89Z') +
        accent('M43 9H51V29H43ZM60 9H66V29H60Z') +
        detail('M19 18H33V21H19ZM54 12H57V25H54Z'),
    ),
  },
  {
    id: 'portal_projector',
    name: 'PORTAL RING',
    line: 'TWO RINGS · EXIT 15% FASTER, ROCKETS TOO',
    stats: [['HIT', 1], ['SPEED', 3], ['CHAOS', 5]],
    magazine: null,
    interval: 0.3,
    reloadSeconds: 0,
    glyph: svg(
      shell(
        'M8 16L11 13H60L62 15V23L60 25H11L8 22ZM26.5 7.4H50.5L52 8.9V13.4H25V8.9ZM21 24H30.5L28 35.5H18.5ZM61 10.5H77L80 13.5V26.5L77 29.5H61L59 27.5V12.5ZM99 4.4A15.6 15.6 0 1 0 99 35.6A15.6 15.6 0 1 0 99 4.4ZM99 10A10 10 0 1 1 99 30A10 10 0 1 1 99 10Z',
        ' fill-rule="evenodd"',
      ) + accent('M97.2 5.4H100.8V9H97.2ZM97.2 31H100.8V34.6H97.2ZM84.4 18.2H88V21.8H84.4ZM110 18.2H113.6V21.8H110Z'),
    ),
  },
];

export const grappleGlyph = svg(
  shell('M4 24L56 19V22L4 27ZM61 17H88V23H61ZM90 16.6H105L116 20L105 23.4H90ZM87 18.7L104.7 7.4L90.4 4.4L89.6 8.4L94.3 9.4L85 15.3ZM85 24.7L94.3 30.6L89.6 31.6L90.4 35.6L104.7 32.5L87 21.3Z') +
    accent('M83.5 13H91L93 15V25L91 27H83.5L81.5 25V15Z'),
);

/** The five Solo Sandbox toys, which never appear in the loadout picker. */
export const TOYS: readonly { id: ToyboxWeaponId; name: string; glyph: string }[] = [
  {
    id: 'deep_bore',
    name: 'DEEP BORE',
    glyph: svg(shell('M8 13H62V27H8ZM62 9H72V31H62ZM72 12L116 20L72 28Z') + accent('M20 13H28V27H20ZM40 13H48V27H40Z')),
  },
  {
    id: 'faultline',
    name: 'FAULTLINE',
    glyph: svg(shell('M6 30L36 12L54 24L78 6L96 18L114 10V17L96 26L79 15L55 33L37 21L6 39Z') + accent('M6 4H114V9H6Z')),
  },
  {
    id: 'winch',
    name: 'WINCH',
    glyph: svg(
      shell('M14 8H52V32H14ZM52 18H88V22H52ZM88 12H96V28H108V22H114V34H88Z') + accent('M22 8H28V32H22ZM38 8H44V32H38Z'),
    ),
  },
  {
    id: 'vortex_core',
    name: 'VORTEX',
    glyph: svg(
      shell('M60 2A18 18 0 1 1 42 20H49A11 11 0 1 0 60 9ZM60 14A6 6 0 1 1 54 20H59V19H60Z') + accent('M14 17H34V22H14ZM86 18H106V23H86Z'),
    ),
  },
  {
    id: 'airstrike',
    name: 'STRIKE',
    glyph: svg(shell('M55 2H65V24H73L60 34L47 24H55Z') + accent('M24 33H96V38H24Z')),
  },
];

export const DEFAULT_PAIR: WeaponPair = ['rocket_launcher', 'kinetic_carbine'];

export const weapon = (id: WeaponId) => WEAPONS.find((entry) => entry.id === id)!;

export const weaponGlyph = (id: V4WeaponId) => (WEAPONS.find((entry) => entry.id === id) ?? TOYS.find((entry) => entry.id === id))!.glyph;
