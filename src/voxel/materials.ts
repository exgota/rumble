/**
 * Rumble v4 micro-voxel material palette.
 *
 * Every voxel byte stores a `VoxelMat` id in its low 6 bits. Bit 6 (`VOXEL_FLAG_SCORCHED`) marks
 * blast-scorched voxels and is stripped from every exported `DynamicVoxelIslandDesc`.
 *
 * Emissive colours are restricted to the warm hue band (red through amber, 0..60 degrees). The
 * `assertWarmEmissivePalette` audit enforces the canon's 0.000% cool / neon-blue glow lock.
 */
import { VoxelMat, type VoxelMaterialSpec } from '../shared/v4_protocol';

export const VOXEL_MATERIAL_MASK = 0x3f;
export const VOXEL_FLAG_SCORCHED = 0x40;
export const MATERIAL_TABLE_SIZE = 64;

/** Shader-facing surface behaviour flags (packed into the GPU palette). */
export const enum SurfaceFlag {
  None = 0,
  /** Horizontal clapboard siding rows on vertical faces. */
  Siding = 1,
  /** Brick course pattern. */
  Brick = 2,
  /** Wet surface: puddle-capable, darkened albedo, strong specular. */
  Wet = 4,
  /** Glass pane: specular, framed sash shading. */
  Glass = 8,
  /** Ground surface eligible for puddle masks. */
  Ground = 16,
  /** Foliage: soft translucent shading. */
  Foliage = 32,
  /** Raw timber grain. */
  Timber = 64,
}

/** Local appearances of the traffic finishes. They are never written to world occupancy or
 * networked destruction payloads. */
export const enum Appearance {
  Silver = 39,
  ChampagneSatin = 56,
  TyreRubber = 57,
  TailLamp = 58,
  MachinedChampagne = 59,
}

/** Exfoliating London plane bark on street tree trunks. Unlike `Appearance` it is world occupancy.
 * It keeps the strength and density of a plank. 39 is the silver finish and 40 the district pass. */
export const PLANE_BARK_MATERIAL = 41 as VoxelMat;

export interface VoxelMaterialRenderSpec extends Omit<VoxelMaterialSpec, 'id'> {
  id: number;
  flags: number;
  /** Emissive tint (sRGB 0..255). Warm only. Defaults to rgb. */
  emissiveRgb?: [number, number, number];
}

const M = (
  id: number,
  name: string,
  rgb: [number, number, number],
  roughness: number,
  metalness: number,
  emissive: number,
  strength: number,
  density: number,
  flags = 0,
  emissiveRgb?: [number, number, number],
): VoxelMaterialRenderSpec => ({ id, name, rgb, roughness, metalness, emissive, strength, density, flags, emissiveRgb });

/** Canonical palette in ascending id order. Ids are not contiguous: look entries up by id. */
export const VOXEL_MATERIALS: readonly VoxelMaterialRenderSpec[] = [
  M(VoxelMat.Air, 'Air', [0, 0, 0], 1, 0, 0, 0, 0),
  M(VoxelMat.Asphalt, 'Asphalt', [62, 61, 62], 0.86, 0, 0, 2.2, 2300, SurfaceFlag.Ground),
  M(VoxelMat.WetAsphalt, 'Wet Asphalt', [44, 43, 45], 0.24, 0, 0, 2.2, 2300, SurfaceFlag.Ground | SurfaceFlag.Wet),
  M(VoxelMat.Sidewalk, 'Sidewalk Concrete', [170, 163, 151], 0.9, 0, 0, 2.6, 2400),
  M(VoxelMat.SteelRail, 'Steel Rail', [168, 166, 162], 0.2, 1, 0, 4.5, 7850, SurfaceFlag.Wet),
  M(VoxelMat.LaneYellow, 'Lane Yellow', [212, 166, 50], 0.7, 0, 0, 2.2, 2300, SurfaceFlag.Ground),
  M(VoxelMat.BrickRed, 'Brick Red', [146, 66, 48], 0.88, 0, 0, 1.6, 1900, SurfaceFlag.Brick),
  M(VoxelMat.BrickWarm, 'Brick Warm', [178, 106, 74], 0.88, 0, 0, 1.6, 1900, SurfaceFlag.Brick),
  M(VoxelMat.PlasterMint, 'Plaster Mint', [116, 170, 149], 0.82, 0, 0, 0.55, 1100, SurfaceFlag.Siding),
  M(VoxelMat.PlasterTerracotta, 'Plaster Terracotta', [196, 112, 80], 0.82, 0, 0, 0.55, 1100, SurfaceFlag.Siding),
  M(VoxelMat.PlasterOchre, 'Plaster Ochre', [214, 168, 92], 0.82, 0, 0, 0.55, 1100, SurfaceFlag.Siding),
  M(VoxelMat.PlasterCream, 'Plaster Cream', [230, 214, 182], 0.84, 0, 0, 0.55, 1100, SurfaceFlag.Siding),
  M(VoxelMat.PlasterSlate, 'Plaster Slate', [124, 138, 148], 0.82, 0, 0, 0.55, 1100, SurfaceFlag.Siding),
  M(VoxelMat.PlasterCoral, 'Plaster Coral', [222, 130, 112], 0.82, 0, 0, 0.55, 1100, SurfaceFlag.Siding),
  M(VoxelMat.WoodTrim, 'Painted Wood Trim', [229, 217, 194], 0.7, 0, 0, 0.9, 650),
  M(VoxelMat.WoodStud, 'Timber Stud', [184, 140, 90], 0.78, 0, 0, 2.4, 520, SurfaceFlag.Timber),
  M(VoxelMat.WoodPlank, 'Wood Plank', [126, 86, 54], 0.74, 0, 0, 1.4, 600, SurfaceFlag.Timber),
  M(VoxelMat.GlassDark, 'Glass Dark', [30, 34, 36], 0.06, 0, 0, 0.2, 2500, SurfaceFlag.Glass),
  M(VoxelMat.GlassWarmLit, 'Glass Warm Lit', [73, 65, 54], 0.16, 0, 0.065, 0.2, 2500, SurfaceFlag.Glass, [255, 178, 96]),
  M(VoxelMat.RoofSlate, 'Roof Slate', [80, 76, 80], 0.78, 0, 0, 1.2, 2000),
  M(VoxelMat.TransamericaStone, 'Transamerica Quartz', [226, 222, 212], 0.66, 0, 0, 3.5, 2400),
  M(VoxelMat.TransamericaGlass, 'Transamerica Glass', [52, 56, 58], 0.08, 0, 0, 0.4, 2500, SurfaceFlag.Glass),
  M(VoxelMat.CableCarVermilion, 'Cable Car Vermilion', [180, 39, 22], 0.325, 0, 0, 1.6, 700),
  M(VoxelMat.CableCarCream, 'Cable Car Cream', [249, 229, 187], 0.39, 0, 0, 1.6, 700),
  M(VoxelMat.CybercabGold, 'Cybercab Champagne Gold', [233, 205, 153], 0.275, 0.58, 0, 3.0, 2700),
  M(VoxelMat.CybercabGlass, 'Cybercab Glass', [15, 18, 19], 0.055, 0, 0, 0.6, 2500, SurfaceFlag.Glass),
  M(VoxelMat.CybercabLightbarWarm, 'Cybercab Warm Lightbar', [232, 214, 178], 0.26, 0, 0.85, 1.0, 1200, 0, [255, 206, 150]),
  M(VoxelMat.FoliageOlive, 'Foliage Olive', [96, 115, 54], 0.9, 0, 0, 0.15, 300, SurfaceFlag.Foliage),
  M(VoxelMat.FoliageDeep, 'Foliage Deep', [43, 68, 31], 0.9, 0, 0, 0.15, 300, SurfaceFlag.Foliage),
  M(VoxelMat.DummyYellow, 'Dummy Yellow', [236, 186, 26], 0.55, 0, 0, 1.2, 900),
  M(VoxelMat.DummyBlack, 'Dummy Black', [26, 26, 28], 0.5, 0, 0, 1.2, 900),
  M(VoxelMat.MetalGunmetal, 'Matte Gunmetal', [70, 72, 74], 0.48, 0.75, 0, 4.0, 7800),
  M(VoxelMat.MetalBrass, 'Weathered Brass', [178, 136, 70], 0.36, 1, 0, 3.0, 8500),
  M(VoxelMat.EmberAmber, 'Ember Amber', [232, 132, 45], 0.5, 0, 1.5, 0.3, 900, 0, [255, 128, 36]),
  M(VoxelMat.WaterBay, 'Bay Water', [30, 52, 56], 0.04, 0, 0, 0.0, 1000, SurfaceFlag.Wet),
  M(Appearance.Silver, 'Cybercab Silver', [222, 220, 215], 0.24, 0.24, 0, 3, 2700),
  M(PLANE_BARK_MATERIAL, 'Plane Tree Bark', [96, 80, 66], 0.86, 0, 0, 1.4, 600),
  M(Appearance.ChampagneSatin, 'Cybercab Satin Champagne Gold', [237, 202, 133], 0.254, 0.46, 0, 3, 2700),
  M(Appearance.TyreRubber, 'Cybercab Tyre Rubber', [31, 29, 27], 0.86, 0, 0, 1.2, 1100),
  M(Appearance.MachinedChampagne, 'Machined Champagne', [250, 220, 162], 0.23, 0.73, 0, 3, 2700),
  M(Appearance.TailLamp, 'Cybercab Tail Lamp', [206, 46, 30], 0.24, 0, 0.6, 1.0, 1200, 0, [255, 58, 30]),
];

const MATERIALS_BY_ID: VoxelMaterialRenderSpec[] = [];
for (const spec of VOXEL_MATERIALS) MATERIALS_BY_ID[spec.id] = spec;

export function materialOf(voxel: number): VoxelMat {
  return (voxel & VOXEL_MATERIAL_MASK) as VoxelMat;
}

export function materialSpec(mat: number): VoxelMaterialRenderSpec {
  return MATERIALS_BY_ID[mat & VOXEL_MATERIAL_MASK] ?? VOXEL_MATERIALS[0];
}

const srgbToLinear = (c: number): number => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
};

/**
 * GPU palette: 64 entries x 3 vec4 (48 floats per 4 entries...).
 *   vec4 0: linear albedo rgb, roughness
 *   vec4 1: linear emissive rgb (pre-multiplied by intensity), metalness
 *   vec4 2: flags, strength, 0, 0
 */
export const PALETTE_VEC4_PER_ENTRY = 3;

export function buildGpuPalette(): Float32Array {
  const out = new Float32Array(MATERIAL_TABLE_SIZE * PALETTE_VEC4_PER_ENTRY * 4);
  for (let i = 0; i < MATERIAL_TABLE_SIZE; i++) {
    const spec = MATERIALS_BY_ID[i] ?? MATERIALS_BY_ID[VoxelMat.Sidewalk];
    const base = i * PALETTE_VEC4_PER_ENTRY * 4;
    out[base + 0] = srgbToLinear(spec.rgb[0]);
    out[base + 1] = srgbToLinear(spec.rgb[1]);
    out[base + 2] = srgbToLinear(spec.rgb[2]);
    out[base + 3] = spec.roughness;
    const e = spec.emissiveRgb ?? spec.rgb;
    out[base + 4] = srgbToLinear(e[0]) * spec.emissive;
    out[base + 5] = srgbToLinear(e[1]) * spec.emissive;
    out[base + 6] = srgbToLinear(e[2]) * spec.emissive;
    out[base + 7] = spec.metalness;
    out[base + 8] = spec.flags;
    out[base + 9] = spec.strength;
  }
  return out;
}

/** Packed sRGB albedo (r | g << 8 | b << 16 | emissive8 << 24) used by the occupancy albedo cascade. */
export function packedAlbedo(mat: number): number {
  const spec = materialSpec(mat);
  const emissive = Math.min(255, Math.round(spec.emissive * 60));
  return (spec.rgb[0] | (spec.rgb[1] << 8) | (spec.rgb[2] << 16) | (emissive << 24)) >>> 0;
}

/** HSV hue in degrees for an sRGB triple. */
export function hueDegrees(rgb: readonly [number, number, number]): number {
  const [r, g, b] = rgb.map((c) => c / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d < 1e-6) return 0;
  let h: number;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  return h < 0 ? h + 360 : h;
}

/** True when an emissive colour sits inside the warm band (red..amber, plus warm whites). */
export function isWarmGlow(rgb: readonly [number, number, number]): boolean {
  const h = hueDegrees(rgb);
  const [r, , b] = rgb;
  return (h <= 62 || h >= 345) && r >= b;
}

/**
 * Canon lock: every emissive material and every VFX glow colour must be warm. Returns the list of
 * offending entries (empty array = 0.000% cool / neon-blue glow).
 */
export function auditWarmEmissivePalette(extraGlows: ReadonlyArray<{ name: string; rgb: [number, number, number] }> = []): string[] {
  const offenders: string[] = [];
  for (const spec of VOXEL_MATERIALS) {
    if (spec.emissive <= 0) continue;
    const e = spec.emissiveRgb ?? spec.rgb;
    if (!isWarmGlow(e)) offenders.push(`${spec.name} hue=${hueDegrees(e).toFixed(1)}`);
  }
  for (const glow of extraGlows) {
    if (!isWarmGlow(glow.rgb)) offenders.push(`${glow.name} hue=${hueDegrees(glow.rgb).toFixed(1)}`);
  }
  return offenders;
}

export function assertWarmEmissivePalette(extraGlows: ReadonlyArray<{ name: string; rgb: [number, number, number] }> = []): void {
  const offenders = auditWarmEmissivePalette(extraGlows);
  if (offenders.length > 0) throw new Error(`Cool glow lock violated: ${offenders.join(', ')}`);
}
