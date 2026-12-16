import type { Vec3 } from '../../../shared/v4_protocol';
import { recordings } from './recordings';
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
  position?: Vec3;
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

function rangeFade(range: number, distance: number) {
  if (!range || distance <= 3) return 1;
  const fraction = Math.min(1, (distance - 3) / (range - 3));
  return Math.min(1, (1 - fraction) * 10);
}

/** Shared by the browser and the 48 kHz OfflineAudioContext verification pass. */
export class Mixer {
  private readonly foreground: GainNode;
  private readonly reflections: ConvolverNode;
  private readonly volume: GainNode;
  private readonly world: BiquadFilterNode;
  private readonly focus: GainNode;
  private readonly active = new Set<Voice>();
  private readonly previous = new Map<string, number>();
  private readonly random = noiseGenerator(706);
  private critical = false;
  maximumVoices = 0;
  stolen = 0;

  constructor(private readonly context: BaseAudioContext, private readonly clips = new Map<Cue, AudioBuffer>()) {
    this.world = context.createBiquadFilter();
    this.world.frequency.value = 20000;
    this.world.Q.value = -3;
    this.reflections = canyon(context);
    this.reflections.connect(this.world);
    const dynamics = context.createDynamicsCompressor();
    dynamics.threshold.value = -4;
    dynamics.knee.value = 3;
    dynamics.ratio.value = 2;
    dynamics.attack.value = 0.018;
    dynamics.release.value = 0.09;
    this.foreground = context.createGain();
    const headroom = context.createGain();
    headroom.gain.value = 0.25;
    // The shaper accepts [-1, 1]. Leave four times the nominal bus level
    // available and preserve the exact slope through ordinary transients.
    const ceiling = context.createWaveShaper();
    // A rounded-down asymptote keeps Float32 samples below -1 dBFS.
    const range = 0.8912 - 0.74;
    ceiling.curve = Float32Array.from({ length: 8193 }, (_, index) => {
      const value = 3.2 * (index / 4096 - 1);
      if (Math.abs(value) <= 0.74) return value;
      return Math.sign(value) * (0.74 + range * Math.tanh((Math.abs(value) - 0.74) / range));
    });
    this.volume = context.createGain();
    this.focus = context.createGain();
    this.world.connect(dynamics).connect(this.focus).connect(headroom);
    this.foreground.connect(headroom);
    headroom.connect(ceiling).connect(this.volume).connect(context.destination);
  }

  listen(position: Vec3, forward: Vec3, up: Vec3) {
    const listener = this.context.listener;
    if (!listener.positionX) {
      listener.setPosition(...position);
      listener.setOrientation(...forward, ...up);
      return;
    }
    const parameters = [listener.positionX, listener.positionY, listener.positionZ,
      listener.forwardX, listener.forwardY, listener.forwardZ, listener.upX, listener.upY, listener.upZ];
    const values = [...position, ...forward, ...up];
    parameters.forEach((parameter, index) => parameter.value = values[index]);
  }

  async loadRecordings() {
    const queue = [...recordings];
    const missing: Cue[] = [];
    const load = async () => {
      while (queue.length) {
        const cue = queue.shift()!;
        try {
          const response = await fetch(`./audio/sfx/${cue}.wav`);
          if (!response.ok) throw Error(response.statusText);
          const decoded = await this.context.decodeAudioData(await response.arrayBuffer());
          this.clips.set(cue, decoded);
        } catch {
          // A failed download must never interrupt the rest of the bank.
          missing.push(cue);
        }
      }
    };
    await Promise.all(Array.from({ length: 6 }, load));
    return missing;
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
    const spatial = score.range > 0 && !!placement.position;
    // Simultaneous remote fire must not swallow a first-person report.
    const key = spatial ? cue + '/world' : cue;
    if (!rangeFade(score.range, placement.distance ?? 0) || time - (this.previous.get(key) ?? -Infinity) < score.gap / 1000) return;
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
    this.previous.set(key, time);
    const context = this.context;
    // Make space for the confirmation even if damage and firing share a tick.
    if (cue === 'hit' || cue === 'headshot' || cue === 'shieldBreak' || score.profile === 'result') {
      const result = score.profile === 'result';
      this.focus.gain.cancelScheduledValues(time);
      this.focus.gain.setTargetAtTime(result ? 0.56 : 0.72, time, 0.004);
      this.focus.gain.setTargetAtTime(1, time + (result ? 0.16 : 0.038), result ? 0.09 : 0.024);
    }
    const source = context.createBufferSource();
    source.buffer = this.prepare(cue);
    source.loop = score.loop;
    const level = context.createGain();
    const panner = spatial ? context.createPanner() : undefined;
    const filter = spatial ? context.createBiquadFilter() : undefined;
    const send = spatial ? context.createGain() : undefined;
    if (panner && filter && send) {
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'inverse';
      panner.refDistance = 3;
      // Match the old inverse gain without also attenuating at the gain node.
      panner.rolloffFactor = 12 / (score.range - 3);
      filter.Q.value = -3;
      source.connect(filter).connect(panner).connect(level);
      level.connect(send).connect(this.reflections);
    } else {
      source.connect(level);
    }
    level.connect(score.range ? this.world : this.foreground);
    const tuning = 2 ** (score.cents * this.random() / 1200);
    function position({ gain = 1, rate = 1, distance = 0, position: at }: Placement, start = false) {
      const when = start ? time : context.currentTime;
      function adjust(parameter: AudioParam, value: number) {
        if (start) parameter.setValueAtTime(value, when);
        else parameter.setTargetAtTime(value, when, 0.027);
      }
      if (panner && filter && send && at) {
        // Set the initial location before start so HRTF begins in the right direction.
        if (start || !panner.positionX) panner.setPosition(...at);
        else {
          adjust(panner.positionX, at[0]);
          adjust(panner.positionY, at[1]);
          adjust(panner.positionZ, at[2]);
        }
        adjust(filter.frequency, 20000 * 0.09 ** clamp(distance / 260, 0, 1));
        const street = clamp((distance - 8) / 60, 0, 1);
        adjust(send.gain, score.send * (score.profile === 'structure' ? 0.65 + street * 0.35 : street));
      }
      adjust(source.playbackRate, tuning * clamp(rate, 0.5, 2));
      const amplitude = score.level * gain * rangeFade(score.range, distance);
      if (score.loop && start) level.gain.setValueAtTime(0, when).linearRampToValueAtTime(amplitude, when + 0.009);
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
      for (const node of [source, filter, panner, level, send]) node?.disconnect();
    };
    source.start(time);
    return voice;
  }

  reset() {
    for (const voice of this.active) voice.stop();
    this.previous.clear();
    this.focus.gain.cancelScheduledValues(this.context.currentTime);
    this.focus.gain.setTargetAtTime(1, this.context.currentTime, 0.01);
    this.lowHealth(false);
  }
}
