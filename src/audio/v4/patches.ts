// Generate each mono source once, then reuse it at varying speeds and positions.
// A 12 kHz source bandwidth leaves space above the brightest debris transients.
export const windOverlap = .23;
export const windRelease = .05;
const rate = 24000;
const cycle = 2 * Math.PI;

export const durations = {
  breach: 1.75, crater: 2.6, collapse: 4.8, warning: .6,
  cableBell: 2.2, railClatter: 2.4, cabHum: 3, brake: .85, wind: 8, foghorn: 4.5,
  slideHop: .83, grappleLaunch: .29, anchor: .55, tension: 2,
  stick: .15, armed: .15, charge: .25, detonate: .13,
  rocket: .75, carbine: .25, cutter: 1.6, mortar: .6, bounce: .45, gravSling: .6, portalRing: .9,
  playLatch: .17, hoodThump: .6, hit: .055, shieldBreak: .49,
  airshot: .87, wallSlam: .87, crush: .87, matchFound: 1.4,
} as const;

export type Cue = keyof typeof durations;

export function synthesize(context: BaseAudioContext, cue: Cue, seed: number) {
  const duration = durations[cue];
  const buffer = context.createBuffer(1, Math.round(duration * rate), rate);
  const samples = buffer.getChannelData(0);
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const vary = (value: number) => value * (.83 + .34 * random());

  // Sinusoidal modes with exponential pitch relaxation, or band-limited excitation
  // through a two-pole resonator. Normalize noise power across bandwidths.
  function layer(start: number, length: number, amplitude: number, frequency: number,
                 end: number, attack: number, decay: number, quality: number) {
    const offset = Math.round(start * rate);
    const count = Math.min(samples.length - offset, Math.round(rate * length));
    const rise = Math.max(2, Math.round(rate * attack));
    const fall = Math.min(count / 3, rate * .018);
    const damping = Math.exp(-decay / Math.max(1, count - rise));
    const angle = cycle * frequency / rate;
    const alpha = quality ? Math.sin(angle) / (2 * quality) : 0;
    const feed = 2 * Math.sqrt(alpha) / (1 + alpha);
    const first = 2 * Math.cos(angle) / (1 + alpha);
    const second = (alpha - 1) / (1 + alpha);
    const relaxation = Math.exp(-4 / count);
    let pitch = angle - cycle * end / rate;
    let phase = 0, envelope = 1, previous = 0, older = 0, input = 0, lastInput = 0;
    for (let i = 0; i < count; i++) {
      let value: number;
      if (quality) {
        const excitation = 2 * random() - 1;
        value = feed * (excitation - lastInput) + first * previous + second * older;
        lastInput = input;
        input = excitation;
        older = previous;
        previous = value;
      } else {
        phase += cycle * end / rate + pitch;
        pitch *= relaxation;
        value = Math.sin(phase);
      }
      if (i >= rise) envelope *= damping;
      samples[offset + i] += value * amplitude * envelope * Math.min(1, i / rise, (count - i - 1) / fall);
    }
  }
  function tone(at: number, seconds: number, level: number, hz: number, to = hz, rise = .002, decay = 5) {
    layer(at, seconds, level, hz, to, rise, decay, 0);
  }
  function grain(at: number, seconds: number, level: number, hz: number, q = 1, rise = .001, decay = 5) {
    layer(at, seconds, level, hz, hz, rise, decay, q);
  }
  function strike(at: number, magnitude: number, pitch: number) {
    grain(at, .037, magnitude * .42, pitch * 2.3, 1.1, .0006);
    tone(at, .08, magnitude, pitch, pitch * .92, .0008);
    tone(at + .002, .046, .33 * magnitude, pitch * 1.61);
  }
  function bell(at: number, level: number) {
    grain(at, .045, .46 * level, 2100);
    grain(at, .12, .24 * level, 860, 3);
    tone(at + .003, .15, .22 * level, 2530, 2440);
    tone(at, 2.1, level, 760);
    tone(at, 1.5, .79 * level, 1216);
    tone(at, .81, .5 * level, 2074);
    tone(at, 1.9, .24 * level, 763); // split mode of the bell lip
  }
  function rubble(start: number, span: number, count: number) {
    for (let i = 0; i < count; i++) {
      const progress = random();
      const at = start + span * progress ** 1.45;
      const mass = random();
      const weight = (.085 + mass * .26) * (1 - .84 * progress);
      const pitch = (i % 3 ? 330 : 740) * (2.45 - 2 * mass) * vary(1);
      grain(at, .033 + .127 * mass, weight, pitch, i % 3 ? 1.2 : 4);
      grain(at + .001, .045, weight * .77, pitch * 2.4, 2.5);
      if (mass > .6) strike(at + vary(.083), weight * .39, pitch * 1.46);
    }
  }
  function report(at: number, strength: number, depth: number) {
    grain(at, .047, 1.47 * strength, vary(1950), .8, .00045);
    grain(at + .003, .19, .83 * strength, vary(460), .88);
    tone(at + .008, .49, 1.28 * strength, 98 * depth, 37 * depth, .004, 6);
    grain(at + .012, .74, .68 * strength, vary(106 * depth), 1.6, .016);
    grain(at + .035, .75, .47 * strength, vary(268), .84, .02);
  }

  let peak = .53;
  switch (cue) {
    case 'breach':
    case 'crater': {
      const large = cue === 'crater';
      peak = large ? 1.64 : 1.35;
      report(0, 1, large ? .88 : 1.13);
      grain(.037, large ? 1.65 : .88, .52, large ? 175 : 345, .89, .066);
      grain(.11, duration - .11, .33, 77, 1.6, .08);
      rubble(.085, duration - .3, large ? 66 : 37);
      break;
    }
    case 'collapse':
      peak = 1.47;
      // Staggered floor impacts turn into a sustained avalanche, then isolated chips.
      for (const at of [0, .32, .74, 1.03, 1.21, 1.34, 1.63, 1.72, 1.95, 2.36]) {
        report(at, at === 0 ? 1.1 : vary(.47), vary(.81));
      }
      grain(.06, 4.42, .34, 88, 1.3, 1.27, 4);
      grain(.21, 4.15, .26, 236, .84, 1.45, 4);
      grain(.8, 3.6, .145, 710, .82, .93);
      rubble(.13, 4.42, 138);
      rubble(1.24, 2.95, 94);
      break;
    case 'warning':
      peak = .86;
      for (const harmonic of [1, 2.05, 3.13, 5.16]) {
        grain(0, .58, .35 / Math.sqrt(harmonic), 144 * harmonic, 12, .14, 1.5);
        tone(.07, .27, .21 / harmonic, 133 * harmonic, 174 * harmonic, .086, 2);
        tone(.26, .29, .19 / harmonic, 167 * harmonic, 93 * harmonic, .041, 2);
      }
      for (let i = 0; i < 16; i++) {
        const at = .04 + .49 * Math.sqrt(i / 16);
        grain(at, .079, .25, vary(485), 5);
        if (i % 5 === 0) {
          grain(at, .063, .75, vary(1340), 1.5);
          strike(at, .66, vary(952));
        }
      }
      break;
    case 'cableBell': bell(0, 1); break;
    case 'matchFound': bell(0, .67); bell(.155, 1); peak = .72; break;
    case 'railClatter':
      peak = .43;
      grain(0, duration, .21, 165, 2, .08, .42);
      grain(0, duration, .055, 1700, 1, .08, .6);
      for (let i = 0; i < 5; i++) {
        for (const at of [i * .47, i * .47 + .105]) {
          strike(at, vary(.48), vary(391));
          tone(at, .35, .15, 1380);
          grain(at, .19, .32, 92);
        }
      }
      break;
    case 'cabHum':
      peak = .095;
      tone(0, 3, .55, 84, 131, .26, .6);
      tone(0, 3, .1, 504, 786, .33, .74);
      grain(0, 3, .25, 269, .9, .33, .4);
      break;
    case 'brake':
      peak = .23;
      tone(0, .82, .4, 817, 240, .07, 2);
      grain(0, .78, .4, 880, 1, .05);
      grain(.18, .65, .3, 240, 1.2, .13);
      break;
    case 'wind':
      peak = .09;
      grain(0, 8, .5, 220, .7, .12, .14);
      grain(.11, 7.8, .18, 652, 1.4, 2.8, 1.2);
      grain(2, 5.8, .23, 125, 1.07, 2, 1.4);
      break;
    case 'foghorn':
      peak = .14;
      for (const hz of [104, 139]) {
        for (let i = 1; i <= 5; i++) tone(0, 4.5, .6 / i, hz * i * .98, hz * i, .43, 2.9);
      }
      break;
    case 'slideHop':
      grain(0, .69, .56, 535, 1, .07, 2);
      for (let i = 0; i < 27; i++) grain(random() * .51, .06, .18, vary(2110));
      grain(.58, .23, .88, 148);
      grain(.61, .2, .33, 1050);
      break;
    case 'grappleLaunch':
      strike(0, .92, 690);
      tone(.012, .26, .42, 2270, 403);
      grain(.01, .27, .53, 1360, 1.1, .021);
      break;
    case 'anchor':
    case 'bounce':
      strike(0, 1, cue === 'anchor' ? 585 : 286);
      tone(.001, .45, .49, cue === 'anchor' ? 1610 : 905);
      grain(.006, .155, .63, 279, 2);
      break;
    case 'tension':
      peak = .24;
      tone(0, 2, .19, 450, 728, .13, 1.1);
      tone(0, 2, .08, 899, 1459, .23, 1.7);
      for (let i = 0; i < 18; i++) grain(i * .104, .064, .13, vary(1410), 6);
      grain(0, 2, .23, 521, 4, .17, 1);
      break;
    case 'stick': strike(0, 1, 224); grain(.014, .13, .42, 705); break;
    case 'armed': strike(0, .64, 804); tone(.018, .12, .48, 1480); break;
    case 'charge':
      peak = .39;
      for (const [at, hz] of [[0, 780], [.102, 980], [.179, 1240]]) {
        tone(at, .067, .64, hz, hz, .003, 3);
        strike(at, .23, hz * 1.35);
      }
      break;
    case 'detonate': strike(0, .86, 703); strike(.039, 1, 253); break;
    case 'rocket':
      peak = .97;
      strike(0, .75, 311);
      grain(.005, .64, .84, 165, 1.1, .016);
      grain(.02, .73, .54, 780, .85, .061);
      tone(.03, .43, .43, 384, 89);
      break;
    case 'carbine':
      peak = .82;
      grain(0, .055, .9, vary(1630), 1, .0006);
      grain(.002, .18, 1.13, vary(312));
      tone(0, .123, .95, 226, 98);
      strike(.052, .47, vary(989));
      break;
    case 'cutter':
      peak = .39;
      grain(0, 1.6, .48, 871, 2, .05, .4);
      tone(0, 1.6, .31, 135, 242, .06, .43);
      for (let i = 0; i < 60; i++) grain(random() * 1.55, .047, .3, vary(2550));
      break;
    case 'mortar':
      peak = .91;
      tone(0, .35, 1.2, 244, 59);
      grain(0, .41, .55, 462, 2);
      tone(.041, .49, .43, 705, 431);
      break;
    case 'gravSling':
      for (const hz of [77, 80, 155, 233]) tone(0, .59, .37, hz, hz * 2.4, .17, 3);
      grain(.17, .38, .46, 335);
      break;
    case 'portalRing':
      for (const hz of [392, 587, 784]) tone(0, .89, .31, hz * 1.89, hz, .058);
      grain(0, .67, .3, 1057, 3, .12);
      break;
    case 'playLatch': strike(0, .69, 1331); strike(.044, 1, 456); break;
    case 'hoodThump':
      grain(0, .27, .68, 285); tone(0, .4, .85, 118, 72);
      grain(.146, .38, .74, 149); strike(.201, .28, 346);
      break;
    case 'hit': peak = .88; strike(0, .95, 1780); tone(.002, .038, .51, 2570); break;
    case 'shieldBreak':
      peak = .87;
      strike(0, .98, 1250);
      for (let i = 0; i < 27; i++) {
        const at = random() ** 2 * .35;
        tone(at, vary(.119), .37 * (1 - at * 2), 1570 + random() * 2600);
        grain(at, .055, .21, vary(2970));
      }
      break;
    case 'airshot':
    case 'wallSlam':
    case 'crush': {
      peak = .79;
      const root = cue === 'airshot' ? 294 : cue === 'wallSlam' ? 220 : 165;
      grain(0, .13, .73, 823);
      tone(0, .3, 1, 147, 53);
      for (const ratio of [1, 1.25, 1.5, 2]) {
        for (let partial = 1; partial <= 6; partial++) {
          const hz = root * ratio * partial;
          tone((ratio - 1) * .055, .78, .51 / partial, hz * .986, hz, .008, 4 + .5 * partial);
        }
      }
      break;
    }
  }

  // A pair of damped street reflections. Leave feedback and control clicks dry.
  if (cue === 'breach' || cue === 'crater' || cue === 'collapse' || cue === 'carbine') {
    let reflection = 0;
    for (let i = 0; i < samples.length; i++) {
      reflection += .235 * ((samples[i - 1536] || 0) + .68 * (samples[i - 2688] || 0) - reflection);
      samples[i] += .32 * reflection;
    }
  }
  let maximum = 0;
  for (const value of samples) maximum = Math.max(maximum, Math.abs(value));
  for (let i = 0; i < samples.length; i++) {
    samples[i] *= peak / maximum * Math.min(1, (samples.length - 1 - i) / 144);
  }
  // Wrap a continuous gust across the wind loop boundary. The loop
  // resumes after this opening segment, preserving a soft first attack.
  if (cue === 'wind') {
    const overlap = Math.round(rate * windOverlap);
    const release = Math.round(rate * windRelease);
    const begin = samples.length - release - overlap;
    for (let i = 0; i < overlap; i++) {
      const angle = Math.PI * .5 * i / (overlap - 1);
      samples[begin + i] = samples[begin + i] * Math.cos(angle) + samples[i] * Math.sin(angle);
    }
    for (let i = 0; i < release; i++) {
      samples[begin + overlap + i] = samples[overlap + i] * (1 - i / (release - 1));
    }
  }
  return buffer;
}
