/**
 * Maps the simulation's per-player HUD record onto the combat HUD view.
 */
import type { V4HudState, KoCause, V4WeaponId } from '../../shared/v4_protocol';
import type { CombatHudState, KnockoutCause } from '../../ui/v4_hud/combatHud';
import { TOYS, WEAPONS } from '../../ui/v4_hud/weaponCatalog';

/** Sandbox slot order: the six weapons on 1 to 6, then the five toys on 7, 8, 9, 0 and minus. */
export const SANDBOX_WEAPONS: readonly V4WeaponId[] = [...WEAPONS.map((entry) => entry.id), ...TOYS.map((entry) => entry.id)];
export const SANDBOX_KEYS = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0', 'Minus'];

export const KNOCKOUT_CAUSES: Record<KoCause, KnockoutCause> = {
  AIRSHOT: 'airshot',
  WALL_SLAM: 'wall',
  FACADE_CRUSH: 'facade',
  CYBERCAB_CRUSH: 'cybercab_crush',
  CABLE_CAR: 'derailed',
  BAY_DUNK: 'bay_dunk',
  ELIMINATION: 'damage',
};

export function combatHudState(hud: V4HudState, holdingCharge: boolean): CombatHudState {
  const sandbox = hud.mode === 'solo';
  const weapons = sandbox ? SANDBOX_WEAPONS : [hud.loadout.primary, hud.loadout.secondary];
  const rounds = hud.slotAmmo[hud.activeSlot];
  const cutter = hud.activeWeapon === 'thermal_cutter';
  const reloading = cutter ? hud.cutterOverheated : rounds?.current === 0;
  return {
    mode: sandbox ? 'sandbox' : 'match',
    scoreTarget: hud.koTarget,
    score: hud.scoreSelf,
    rivalScore: hud.scoreEnemy,
    clockSeconds: hud.phaseTimeLeftSec,
    health: hud.hp,
    shield: hud.shield,
    weapons,
    activeIndex: weapons.indexOf(hud.activeWeapon),
    // The cutter has no rounds: it shows how much heat headroom is left.
    ammo: cutter ? Math.round((1 - hud.cutterHeatFrac) * 100) : (rounds?.current ?? null),
    magazine: cutter ? null : (rounds?.max ?? null),
    reload: reloading ? 1 - (cutter ? hud.cutterHeatFrac : hud.slotCooldownFrac[hud.activeSlot]) : null,
    chargesReady: hud.c4ChargesAvailable,
    chargesArmed: hud.c4ArmedPositions.length,
    detonate: hud.c4ArmedPositions.length > 0 ? hud.c4DetonateHoldProgress : 0,
    holdingCharge,
    grappling: hud.leftArmGrappleActive,
  };
}
