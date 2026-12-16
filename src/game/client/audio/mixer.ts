import { noiseGenerator, sampleRate, synthesize } from './dsp';
import { registry, type Cue } from './registry';

export const voiceLimit = 32;
export const reflectionSeconds = 0.94;

function canyon(context: BaseAudioContext) {
  const impulse = context.createBuffer(2, Math.ceil(context.sampleRate * reflectionSeconds), context.sampleRate);
  const noise = noiseGenerator(1946);
  for (let channel = 0; channel < 2; channel++) {
    const response = impulse.getChannelData(channel);
    // Opposite facades, cross street, then the less distinct tail down the hill.
    const reflections = channel ? [0.026, 0.046, 0.085, 0.137, 0.21] : [0.018, 0.053, 0.072, 0.159, 0.239];
    reflections.forEach((time, index) => response[Math.round(time * context.sampleRate)] = 0.56 * 0.73 ** index);
    let diffuse = 0;
    for (let index = Math.floor(0.055 * context.sampleRate); index < response.length; index++) {
      const time = index / context.sampleRate;
      diffuse += (noise() - diffuse) * (0.68 - time * 0.46);
      response[index] += diffuse * 0.036 * Math.exp(-6 * time);
    }
  }
  const convolver = context.createConvolver();
  convolver.normalize = false;
  convolver.buffer = impulse;
  return convolver;
}

export interface Placement {
  distance?: number;
  pan?: number;
  gain?: number;
  rate?: number;
}

export interface Voice {
  cue: Cue;
  end: number;
  stop: (time?: number) => void;
  move: (placement: Placement) => void;
}

const clamp = (value: number, minimum: number, maximum: number) => Math.max(minimum, Math.min(maximum, value));

export function attenuation(cue: Cue, distance: number) {
  const range = registry[cue].range;
  if (!range || distance <= 3) return 1;
  const fraction = Math.min(1, (distance - 3) / (range - 3));
  return Math.min(1, (1 - fraction) * 10) / (1 + fraction * 4);
}

/** Shared by the browser and the 48 kHz OfflineAudioContext verification pass. */
export class Mixer {
  private readonly clips = new Map<Cue, AudioBuffer>();
  private readonly reflections: ConvolverNode;
  private readonly volume: GainNode;
  private readonly world: BiquadFilterNode;
  private readonly dynamics: DynamicsCompressorNode;
  private readonly active = new Set<Voice>();
  private readonly previous = new Map<Cue, number>();
  private readonly random = noiseGenerator(706);
  private critical = false;
  maximumVoices = 0;
  stolen = 0;

  constructor(private readonly context: BaseAudioContext) {
    this.world = context.createBiquadFilter();
    this.world.frequency.value = 20000;
    this.world.Q.value = -3;
    this.reflections = canyon(context);
    this.reflections.connect(this.world);
    this.dynamics = context.createDynamicsCompressor();
    this.dynamics.threshold.value = -10;
    this.dynamics.knee.value = 8;
    this.dynamics.ratio.value = 6;
    this.dynamics.attack.value = 0.004;
    this.dynamics.release.value = 0.17;
    const headroom = context.createGain();
    headroom.gain.value = 0.25;
    const ceiling = context.createWaveShaper();
    ceiling.curve = Float32Array.from({ length: 8193 }, (_, index) => 0.965 * Math.tanh(6.6 * (index / 4096 - 1)));
    this.volume = context.createGain();
    this.world.connect(this.dynamics).connect(headroom).connect(ceiling).connect(this.volume).connect(context.destination);
  }

  setVolume(level: number) {
    this.volume.gain.setTargetAtTime(clamp(level, 0, 1), this.context.currentTime, 0.018);
  }

  lowHealth(active: boolean) {
    if (this.critical === active) return;
    this.critical = active;
    this.world.frequency.setTargetAtTime(active ? 3100 : 20000, this.context.currentTime, 0.075);
  }

  prepare(cue: Cue) {
    let buffer = this.clips.get(cue);
    if (!buffer) {
      const score = registry[cue];
      const samples = synthesize(cue, score.layers, score.loop);
      buffer = this.context.createBuffer(1, samples.length, sampleRate);
      buffer.getChannelData(0).set(samples);
      this.clips.set(cue, buffer);
    }
    return buffer;
  }

  play(cue: Cue, placement: Placement = {}, time = this.context.currentTime): Voice | undefined {
    const score = registry[cue];
    if (!attenuation(cue, placement.distance ?? 0) || time - (this.previous.get(cue) ?? -Infinity) < score.gap / 1000) return;
    let oldest: Voice | undefined;
    let lowest: Voice | undefined;
    let count = 0;
    for (const voice of this.active) {
      if (voice.end <= time) {
        this.active.delete(voice);
        continue;
      }
      if (voice.cue === cue) {
        oldest ??= voice;
        count++;
      }
      if (!lowest || registry[voice.cue].priority < registry[lowest.cue].priority) lowest = voice;
    }
    const victim = count >= score.cap ? oldest : this.active.size >= voiceLimit ? lowest : undefined;
    if (victim) {
      if (registry[victim.cue].priority > score.priority) return;
      victim.stop(time);
      this.stolen++;
    }
    this.previous.set(cue, time);
    const context = this.context;
    const source = context.createBufferSource();
    source.buffer = this.prepare(cue);
    source.loop = score.loop;
    const filter = context.createBiquadFilter();
    filter.Q.value = -3;
    const stereo = context.createStereoPanner();
    const level = context.createGain();
    const send = context.createGain();
    send.gain.value = score.send;
    source.connect(filter).connect(stereo).connect(level);
    level.connect(score.range ? this.world : this.dynamics);
    level.connect(send).connect(this.reflections);
    const tuning = 2 ** (score.cents * this.random() / 1200);
    function position({ gain = 1, rate = 1, distance = 0, pan = 0 }: Placement, start = false) {
      const when = start ? time : context.currentTime;
      function adjust(parameter: AudioParam, value: number) {
        if (start) parameter.setValueAtTime(value, when);
        else parameter.setTargetAtTime(value, when, 0.027);
      }
      adjust(stereo.pan, clamp(pan, -1, 1));
      adjust(source.playbackRate, tuning * clamp(rate, 0.5, 2));
      adjust(filter.frequency, 20000 * 0.09 ** clamp(distance / 260, 0, 1));
      const amplitude = score.level * gain * attenuation(cue, distance);
      if (score.loop && start) level.gain.setValueAtTime(0, when).linearRampToValueAtTime(amplitude, when + 0.024);
      else adjust(level.gain, amplitude);
    }
    position(placement, true);
    const voice: Voice = {
      cue,
      end: score.loop ? Infinity : time + source.buffer.duration / (tuning * clamp(placement.rate ?? 1, 0.5, 2)),
      move: next => position(next),
      stop: (when = context.currentTime) => {
        if (!this.active.delete(voice)) return;
        voice.end = when;
        // A displaced voice from this same batch has no audible tail to release.
        if (when <= time) {
          source.stop(time);
          return;
        }
        level.gain.cancelScheduledValues(when);
        level.gain.setTargetAtTime(0, when, 0.003);
        source.stop(when + 0.015);
      },
    };
    this.active.add(voice);
    this.maximumVoices = Math.max(this.maximumVoices, this.active.size);
    source.onended = () => {
      this.active.delete(voice);
      for (const node of [source, filter, stereo, level, send]) node.disconnect();
    };
    source.start(time);
    return voice;
  }

  reset() {
    for (const voice of this.active) voice.stop();
    this.previous.clear();
    this.lowHealth(false);
  }
}
