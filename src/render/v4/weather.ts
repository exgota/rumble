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
  sunDir: normalize([0.52, 1.0, -0.42]),
  sunIntensity: 3.3,
  sunColor: [1.0, 0.96, 0.9] as Vec3,
  skyZenith: [0.16, 0.33, 0.68] as Vec3,
  skyHorizon: [0.62, 0.74, 0.86] as Vec3,
  hazeStrength: 0.25,
  sunGlow: 0.6,
  fogColor: [0.62, 0.7, 0.78] as Vec3,
  fogDensity: 0.0024,
  fogHeightFalloff: 0.03,
  shaftStrength: 0.45,
  giStrength: 1.0,
  reflectionStrength: 1.0,
  exposure: 0.92,
  ambientGround: [0.2, 0.19, 0.17] as Vec3,
  grade: { contrast: 1.04, saturation: 1.04, warmth: 0.15, vignette: 0.22 },
};

const GOLDEN = {
  sunDir: normalize([0.36, 0.135, -1.0]),
  sunIntensity: 3.0,
  sunColor: [1.0, 0.6, 0.3] as Vec3,
  skyZenith: [0.36, 0.38, 0.47] as Vec3,
  skyHorizon: [1.0, 0.7, 0.42] as Vec3,
  hazeStrength: 0.75,
  sunGlow: 1.6,
  fogColor: [0.92, 0.64, 0.4] as Vec3,
  fogDensity: 0.0042,
  fogHeightFalloff: 0.028,
  shaftStrength: 1.2,
  giStrength: 1.15,
  reflectionStrength: 1.1,
  exposure: 0.98,
  ambientGround: [0.26, 0.18, 0.12] as Vec3,
  grade: { contrast: 1.08, saturation: 1.08, warmth: 0.9, vignette: 0.34 },
};

const smooth = (t: number): number => t * t * (3 - 2 * t);

export function weatherAt(phaseIn: number): WeatherState {
  const phase = Math.min(1, Math.max(0, phaseIn));
  const t = smooth(phase);
  // Fog density blends in log space so haze thickens perceptually evenly.
  const fogDensity = Math.exp(lerp(Math.log(CONTROL.fogDensity), Math.log(GOLDEN.fogDensity), t));
  return {
    phase,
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
