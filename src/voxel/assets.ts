/**
 * Sculpted micro-voxel hero entity volumes: Cybercab, SF cable car, articulated crash-test dummy
 * and the four first-person weapon viewmodels (visdev_3 #01-#05, #08).
 *
 * Local axes for every asset: +X right, +Y up, +Z forward (vehicle nose / weapon muzzle).
 * `pivot` is expressed in local voxel units (voxel-corner coordinates, may be fractional):
 *   - vehicles: bottom centre on the tyre / rail contact plane
 *   - weapons: the main grip where the right hand holds it
 *   - dummy parts: the part's own joint (rotation centre)
 * All builders are pure and deterministic (no randomness).
 */
import { VoxelMat, type Vec3 } from '../shared/v4_protocol';
import { Appearance } from './materials';
import type { VoxelVolume } from './sculpt';
import { buildCybercabVolume } from './assets_cybercab';
import { buildCableCarVolume } from './assets_cable_car';
import { buildCrashTestDummyPartList, composeCrashTestDummyRestPose } from './assets_crash_test_dummy';
import { buildWeaponViewmodelVolume } from './assets_weapon_viewmodels';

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

export type ViewmodelWeaponId = 'rocket_launcher' | 'structural_winch' | 'gravity_sling' | 'portal_projector';

/** Cybercab, 5 cm traffic / 2.5 cm silver hero, 1.75 x 1.40 x 4.25 m. */
export function buildCybercabAsset(finish: 'gold' | 'silver' = 'gold'): HeroVoxelAsset {
  const built = buildCybercabVolume(finish === 'silver' ? 0.025 : 0.05);
  if (finish === 'silver') {
    const bytes = built.volume.data;
    for (let i = 0; i < bytes.length; i++) if (bytes[i] === VoxelMat.CybercabGold) bytes[i] = Appearance.Silver;
  }
  return { name: 'cybercab', volume: built.volume, pivot: built.pivot };
}

/** Double-ended California Street cable car, 5 cm voxels, 2.4 x 3.1 x 9.2 m. */
export function buildCableCarAsset(): HeroVoxelAsset {
  const built = buildCableCarVolume();
  return { name: 'cable_car', volume: built.volume, pivot: built.pivot };
}

/** Articulated crash-test dummy parts (4 cm voxels), root first, parents before children. */
export function buildCrashTestDummyParts(): CrashDummyPart[] {
  return buildCrashTestDummyPartList();
}

/** First-person weapon viewmodel (2.5 cm voxels), pivot at the main grip. */
export function buildWeaponViewmodelAsset(id: ViewmodelWeaponId): HeroVoxelAsset {
  const built = buildWeaponViewmodelVolume(id);
  return { name: id, volume: built.volume, pivot: built.pivot };
}

/**
 * Preview / tooling entry point. Names: cybercab, cable_car, dummy (all parts composed in the
 * rest pose), rocket_launcher, structural_winch, gravity_sling, portal_projector.
 */
export function buildHeroAssetForPreview(name: string): HeroVoxelAsset {
  switch (name) {
    case 'cybercab':
      return buildCybercabAsset();
    case 'cable_car':
      return buildCableCarAsset();
    case 'dummy':
      return composeCrashTestDummyRestPose(buildCrashTestDummyParts());
    case 'rocket_launcher':
    case 'structural_winch':
    case 'gravity_sling':
    case 'portal_projector':
      return buildWeaponViewmodelAsset(name);
    default:
      throw new Error(`Unknown hero asset '${name}'`);
  }
}
