/** All durations in the score are milliseconds. Levels are relative within a voice. */
export interface Layer {
  kind: 'sweep' | 'band' | 'modes' | 'grains';
  frequencies: number[];
  duration: number;
  level: number;
  delay: number;
  attack: number;
  quality?: number;
  count?: number;
}

export const sweep = (from: number, to: number, duration: number, level = 1, delay = 0, attack = 2): Layer =>
  ({ kind: 'sweep', frequencies: [from, to], duration, level, delay, attack });
export const band = (frequency: number, duration: number, level = 1, delay = 0, attack = 1, quality = 0.85): Layer =>
  ({ kind: 'band', frequencies: [frequency], duration, level, delay, attack, quality });
export const modes = (frequencies: number[], duration: number, level = 1, delay = 0, attack = 1): Layer =>
  ({ kind: 'modes', frequencies, duration, level, delay, attack });
export const grains = (frequency: number, count: number, duration: number, level = 1, delay = 0): Layer =>
  ({ kind: 'grains', frequencies: [frequency], duration, level, delay, attack: 1, count });

export const sampleRate = 48000;
const samples = (milliseconds: number) => Math.round(milliseconds * sampleRate / 1000);

export function noiseGenerator(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2147483648 - 1;
  };
}

/** Constant-peak bandpass biquad. Bursts use separate state so a shard can ring across the next one. */
function renderLayer(output: Float32Array, layer: Layer, noise: () => number, sustained: boolean) {
  const { kind, duration, delay, attack, level, frequencies, quality = 1 } = layer;
  const frequency = frequencies[0];
  if (kind === 'grains') {
    for (let index = 0; index < layer.count!; index++) {
      const start = (noise() + 1) * 0.47;
      const center = frequency * (1 + noise() * 0.48);
      const length = Math.min(duration * (1 - start), 32 + noise() * 20);
      renderLayer(output, band(center, length, level * (0.8 + noise() * 0.2), delay + duration * start, 0.4, 2.8), noise, false);
    }
    return;
  }
  const start = samples(delay);
  const length = Math.min(samples(duration), output.length - start);
  const rise = Math.max(1, samples(attack));
  const angle = 2 * Math.PI * frequency / sampleRate;
  const alpha = Math.sin(angle) / (2 * quality);
  const feed = alpha / (1 + alpha);
  const feedback = 2 * Math.cos(angle) / (1 + alpha);
  const damping = (1 - alpha) / (1 + alpha);
  const compensate = Math.min(15, 1 / Math.sqrt(feed));
  let last = 0, older = 0, previousInput = 0, olderInput = 0;
  let phase = 0;
  const ratios = frequencies.map(value => value / frequency);
  const endAngle = kind === 'sweep' ? 2 * Math.PI * frequencies[1] / sampleRate : angle;
  for (let index = 0; index < length; index++) {
    const progress = index / length;
    const elapsed = index / sampleRate;
    const envelope = sustained
      ? 0.82 + 0.11 * Math.sin(17 * elapsed) + 0.07 * Math.sin(53 * elapsed)
      : Math.min(1, index / rise) * Math.exp(-5.2 * Math.max(0, index - rise) / length) * Math.min(1, (length - index) / 96);
    let value = 0;
    if (kind === 'band') {
      const input = noise();
      const filtered = feed * (input - olderInput) + feedback * last - damping * older;
      olderInput = previousInput;
      previousInput = input;
      older = last;
      last = filtered;
      value = filtered * compensate;
    } else if (kind === 'modes') {
      for (let mode = 0; mode < ratios.length; mode++) {
        const decay = sustained ? 1 : Math.exp(-mode * progress * 1.7);
        value += Math.sin(angle * index * ratios[mode]) * decay / (1 + mode * 0.55);
      }
    } else {
      phase += endAngle + (angle - endAngle) * Math.exp(-7 * progress);
      value = Math.sin(phase) + 0.16 * Math.sin(phase * 2.01);
    }
    output[start + index] += value * envelope * level;
  }
}

/** Compile each score once. Crossfade sustained heads onto tails before looping. */
export function synthesize(name: string, layers: Layer[], loop: boolean) {
  let seed = 2166136261;
  for (const character of name) seed = Math.imul(seed ^ character.charCodeAt(0), 16777619);
  const noise = noiseGenerator(seed);
  const length = samples(Math.max(...layers.map(layer => layer.delay + layer.duration)));
  const wave = new Float32Array(length);
  for (const layer of layers) renderLayer(wave, layer, noise, loop);
  const overlap = loop ? Math.min(samples(85), Math.floor(length / 5)) : 0;
  for (let index = 0; index < overlap; index++) {
    const angle = index / overlap * Math.PI / 2;
    wave[length - overlap + index] = wave[length - overlap + index] * Math.cos(angle) + wave[index] * Math.sin(angle);
  }
  const output = wave.subarray(overlap);
  let peak = 0;
  for (let index = 0; index < output.length; index++) {
    output[index] = Math.tanh(output[index] * 0.93);
    peak = Math.max(Math.abs(output[index]), peak);
  }
  for (let index = 0; index < output.length; index++) output[index] *= 0.93 / peak;
  return output;
}
