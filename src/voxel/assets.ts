/**
 * Sculpted micro-voxel hero entity volumes: Cybercab, SF cable car, articulated crash-test dummy,
 * the six 1 cm hero PvP weapons, the 2.5 cm structural winch and the 1.5 cm ordnance (visdev_3).
 *
 * Local axes for every asset: +X right, +Y up, +Z forward (vehicle nose / weapon muzzle).
 * `pivot` is expressed in local voxel units (voxel-corner coordinates, may be fractional):
 *   - vehicles: bottom centre on the tyre / rail contact plane
 *   - weapons: the centre of the main grip
 *   - dummy parts: the part's own joint (rotation centre)
 * All builders are pure and deterministic (no randomness).
 */
import { PVP_WEAPON_IDS, VoxelMat, type PvpWeaponId, type Vec3 } from '../shared/v4_protocol';
import { Appearance } from './materials';
import type { VoxelVolume } from './sculpt';
import { buildCybercabVolume } from './assets_cybercab';
import { buildCableCarVolume } from './assets_cable_car';
import { buildCrashTestDummyPartList, composeCrashTestDummyRestPose } from './assets_crash_test_dummy';
import { buildWeaponRig, buildWeaponViewmodelVolume, type WeaponRig } from './assets_weapon_viewmodels';
import { ORDNANCE_ASSET_NAMES, buildOrdnanceAsset, type OrdnanceAssetName } from './assets_ammo';

export interface HeroVoxelAsset {
  name: string;
  volume: VoxelVolume;
  /** Pivot in local voxel units. */
  pivot: Vec3;
}

export type CrashDummyPartName =
  | 'pelvis'
  | 'torso'
  | 'head'
  | 'upper_arm_l'
  | 'fore_arm_l'
  | 'upper_arm_r'
  | 'fore_arm_r'
  | 'thigh_l'
  | 'shin_l'
  | 'thigh_r'
  | 'shin_r';

export interface CrashDummyPart {
  name: CrashDummyPartName;
  /** asset.pivot = this part's joint in local voxel units. */
  asset: HeroVoxelAsset;
  parent: CrashDummyPartName | null;
  /**
   * Rest-pose offset of this joint from the parent's joint in metres (parent space). For the root
   * pelvis: the pelvis joint height above the soles.
   */
  jointOffsetM: Vec3;
}

export type { WeaponRig };
export type { OrdnanceAssetName };

/** The six PvP weapons, plus the structural winch kept as a Solo Sandbox showcase asset. */
export type ViewmodelWeaponId = PvpWeaponId | 'structural_winch';

/** Every weapon with a sculpted volume, PvP weapons first. */
export const VIEWMODEL_WEAPON_IDS: readonly ViewmodelWeaponId[] = [...PVP_WEAPON_IDS, 'structural_winch'];

/** Cybercab, 5 cm traffic / 2 cm silver hero, 1.75 x 1.40 x 4.25 m. */
export function buildCybercabAsset(finish: 'gold' | 'silver' = 'gold'): HeroVoxelAsset {
  const built = finish === 'silver' ? buildCybercabVolume(0.02, Appearance.Silver) : buildCybercabVolume(0.05);
  return { name: 'cybercab', volume: built.volume, pivot: built.pivot };
}

/** Double-ended California Street cable car, 2.5 cm voxels, 2.4 x 3.1 x 9.2 m below the bell. */
export function buildCableCarAsset(): HeroVoxelAsset {
  const built = buildCableCarVolume();
  return { name: 'cable_car', volume: built.volume, pivot: built.pivot };
}

/** Articulated crash-test dummy parts (4 cm voxels), root first, parents before children. */
export function buildCrashTestDummyParts(): CrashDummyPart[] {
  return buildCrashTestDummyPartList();
}

/** A weapon in its rest pose as one volume (1 cm hero PvP weapons, 2.5 cm winch), pivot at the grip. */
export function buildWeaponViewmodelAsset(id: ViewmodelWeaponId): HeroVoxelAsset {
  const built = buildWeaponViewmodelVolume(id);
  return { name: id, volume: built.volume, pivot: built.pivot };
}

/** The animated first-person rig of a PvP weapon: rigid parts sharing the grip pivot. */
export function buildWeaponViewmodelRig(id: PvpWeaponId): WeaponRig {
  return buildWeaponRig(id);
}

/** A piece of 1.5 cm micro-voxel ordnance (rocket, mortar shell, C4, portal disc, tracer...). */
export function buildOrdnanceVoxelAsset(name: OrdnanceAssetName): HeroVoxelAsset {
  return buildOrdnanceAsset(name);
}

/**
 * Preview / tooling entry point (showcase table, turntable). Names: cybercab, cable_car, dummy (all
 * parts composed in the rest pose), every VIEWMODEL_WEAPON_IDS entry and every
 * ORDNANCE_ASSET_NAMES entry.
 */
export function buildHeroAssetForPreview(name: string): HeroVoxelAsset {
  switch (name) {
    case 'cybercab':
      return buildCybercabAsset();
    case 'cable_car':
      return buildCableCarAsset();
    case 'dummy':
      return composeCrashTestDummyRestPose(buildCrashTestDummyParts());
    default:
      if ((VIEWMODEL_WEAPON_IDS as readonly string[]).includes(name)) return buildWeaponViewmodelAsset(name as ViewmodelWeaponId);
      if ((ORDNANCE_ASSET_NAMES as readonly string[]).includes(name)) return buildOrdnanceVoxelAsset(name as OrdnanceAssetName);
      throw new Error(`Unknown hero asset '${name}'`);
  }
}
