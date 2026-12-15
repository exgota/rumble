/**
 * Seamless weather / time-of-day cycle.
 *   phase 0.0 = Control: crisp clear Pacific afternoon (high sun, cool clean sky, light marine air)
 *   phase 1.0 = Preset A: Golden-Hour Teardown (low backlit amber sun down the canyon, golden bay
 *               haze, open marine shade)
 * Every parameter is a C1-smooth function of the phase: the sun direction slerps on a great
 * circle, colours blend in linear light, and fog uses a log-space blend, so any continuous phase
 * animation is seamless. Glow colours (fireball, embers, lightbars, lit glass) never change hue
 * with the phase and stay in the warm band: the cool/neon-blue glow lock holds at every phase.
 */
import type { Vec3 } from '../../shared/v4_protocol';
import { lerp, lerp3, normalize, slerpDir } from './math';

export interface WeatherState {
  phase: number;
  /** Rayleigh multiplier, Mie scattering per km, anisotropy, ozone multiplier. */
  scattering: [number, number, number, number];
  sunDir: Vec3;
  sunIntensity: number;
  sunColor: Vec3;
  skyZenith: Vec3;
  skyHorizon: Vec3;
  hazeStrength: number;
  sunGlow: number;
  fogColor: Vec3;
  fogDensity: number;
  fogHeightFalloff: number;
  shaftStrength: number;
  giStrength: number;
  reflectionStrength: number;
  exposure: number;
  ambientGround: Vec3;
  grade: { contrast: number; saturation: number; warmth: number; vignette: number };
}

const CONTROL = {
  sunDir: normalize([-0.5043, 0.7880, 0.3531]),
  sunIntensity: 3.65,
  sunColor: [1.0, 0.955, 0.86] as Vec3,
  skyZenith: [0.056, 0.266, 0.578] as Vec3,
  skyHorizon: [0.565, 0.745, 0.823] as Vec3,
  hazeStrength: 0.055,
  sunGlow: 0.32,
  fogColor: [0.62, 0.7, 0.78] as Vec3,
  fogDensity: 0.0024,
  fogHeightFalloff: 0.03,
  shaftStrength: 0.16,
  giStrength: 1.0,
  reflectionStrength: 1.0,
  exposure: 0.84,
  ambientGround: [0.29, 0.275, 0.25] as Vec3,
  grade: { contrast: 0.99, saturation: 1.08, warmth: 0.03, vignette: 0.08 },
};

const GOLDEN = {
  sunDir: normalize([0.153, 0.218, -1.0]),
  sunIntensity: 4.85,
  sunColor: [1.0, 0.76, 0.49] as Vec3,
  skyZenith: [0.74, 0.74, 0.82] as Vec3,
  skyHorizon: [1.51, 1.27, 0.91] as Vec3,
  hazeStrength: 0.75,
  sunGlow: 1.52,
  fogColor: [1.36, 1.14, 0.90] as Vec3,
  fogDensity: 0.00318,
  fogHeightFalloff: 0.028,
  shaftStrength: 1.28,
  giStrength: 0.9,
  reflectionStrength: 1.1,
  exposure: 0.84,
  ambientGround: [0.38, 0.32, 0.26] as Vec3,
  grade: { contrast: 1.22, saturation: 1.02, warmth: 0.52, vignette: 0.08 },
};

const smooth = (t: number): number => t * t * (3 - 2 * t);

export function weatherAt(phaseIn: number): WeatherState {
  const phase = Math.min(1, Math.max(0, phaseIn));
  const t = smooth(phase);
  // Fog density blends in log space so haze thickens perceptually evenly.
  const fogDensity = t * Math.exp(lerp(Math.log(CONTROL.fogDensity), Math.log(GOLDEN.fogDensity), t));
  return {
    phase,
    scattering: [lerp(1.02, 0.93, t), lerp(0.0042, 0.0108, t), lerp(0.74, 0.68, t), lerp(1.0, 0.82, t)],
    sunDir: slerpDir(CONTROL.sunDir, GOLDEN.sunDir, t),
    sunIntensity: lerp(CONTROL.sunIntensity, GOLDEN.sunIntensity, t),
    sunColor: lerp3(CONTROL.sunColor, GOLDEN.sunColor, t),
    skyZenith: lerp3(CONTROL.skyZenith, GOLDEN.skyZenith, t),
    skyHorizon: lerp3(CONTROL.skyHorizon, GOLDEN.skyHorizon, t),
    hazeStrength: lerp(CONTROL.hazeStrength, GOLDEN.hazeStrength, t),
    sunGlow: lerp(CONTROL.sunGlow, GOLDEN.sunGlow, t),
    fogColor: lerp3(CONTROL.fogColor, GOLDEN.fogColor, t),
    fogDensity,
    fogHeightFalloff: lerp(CONTROL.fogHeightFalloff, GOLDEN.fogHeightFalloff, t),
    shaftStrength: lerp(CONTROL.shaftStrength, GOLDEN.shaftStrength, t),
    giStrength: lerp(CONTROL.giStrength, GOLDEN.giStrength, t),
    reflectionStrength: lerp(CONTROL.reflectionStrength, GOLDEN.reflectionStrength, t),
    exposure: lerp(CONTROL.exposure, GOLDEN.exposure, t),
    ambientGround: lerp3(CONTROL.ambientGround, GOLDEN.ambientGround, t),
    grade: {
      contrast: lerp(CONTROL.grade.contrast, GOLDEN.grade.contrast, t),
      saturation: lerp(CONTROL.grade.saturation, GOLDEN.grade.saturation, t),
      warmth: lerp(CONTROL.grade.warmth, GOLDEN.grade.warmth, t),
      vignette: lerp(CONTROL.grade.vignette, GOLDEN.grade.vignette, t),
    },
  };
}

/** Warm VFX glow colours used by the renderer (audited by the cool-glow lock). */
export const VFX_GLOW_COLORS: ReadonlyArray<{ name: string; rgb: [number, number, number] }> = [
  { name: 'Fireball core (blackbody 3200 K)', rgb: [255, 190, 120] },
  { name: 'Fireball rim (blackbody 1400 K)', rgb: [255, 96, 20] },
  { name: 'Ember speckle', rgb: [230, 82, 15] },
  { name: 'Muzzle flash', rgb: [255, 170, 80] },
];
