import type { AudioEvent, RenderSnapshot, Vec3 } from '../shared/contracts';

type Sound = AudioEvent['kind'];
const categories = {
  blast: [3, 0.078],
  stone: [4, 0.073],
  glass: [2, 0.08],
  steel: [2, 0.078],
  cable: [2, 0.06],
  field: [1, 0.08],
  launch: [2, 0.05],
  body: [2, 0.07],
  horn: [1, 0.08],
  rail: [1, 0.85],
  punch: [1, 0.06],
} as const;
type Category = keyof typeof categories;
const categoryOf: Record<Sound, Category> = {
  explosion_big: 'blast',
  explosion_hazard: 'blast',
  orbital_strike: 'blast',
  concrete_snap: 'stone',
  concrete_impact: 'stone',
  glass_shatter: 'glass',
  metal_groan: 'steel',
  winch_tension: 'steel',
  winch_snap: 'cable',
  winch_attach: 'cable',
  rocket_launch: 'launch',
  ragdoll_impact: 'body',
  vortex_hum: 'field',
  vortex_fling: 'launch',
  train_horn: 'horn',
  hitstop_thump: 'punch',
  cable_bell: 'horn',
  portal_open: 'field',
  portal_warp: 'launch',
  grapple_fire: 'cable',
};

class Voice {
  readonly output: GainNode;
  private readonly sources: AudioScheduledSourceNode[] = [];
  end = 0;

  constructor(
    private context: BaseAudioContext,
    private noise: AudioBuffer,
    private start: number,
    destination: AudioNode,
    pan: number,
    level: number
  ) {
    this.output = context.createGain();
    this.output.gain.value = level;
    const spatial = context.createStereoPanner();
    spatial.pan.value = pan;
    this.output.connect(spatial).connect(destination);
  }

  release(time: number) {
    // Fade the complete patch, including any pings scheduled after the steal.
    this.output.gain.setValueAtTime(this.output.gain.value, time);
    this.output.gain.linearRampToValueAtTime(0, time + 0.009);
    for (const source of this.sources) source.stop(time + 0.01);
    this.end = time + 0.01;
  }

  private envelope(source: AudioNode, time: number, attack: number, duration: number, level: number) {
    const gain = this.context.createGain();
    gain.gain.setValueAtTime(0, time);
    gain.gain.linearRampToValueAtTime(level, time + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + duration);
    gain.gain.linearRampToValueAtTime(0, time + duration + 0.004);
    source.connect(gain).connect(this.output);
    this.end = Math.max(this.end, time + duration + 0.005);
  }

  tone(
    from: number,
    to: number,
    level: number,
    duration: number,
    attack = 0.006,
    delay = 0,
    modulation = 0,
    type: OscillatorType = 'sine'
  ) {
    const time = this.start + delay;
    const oscillator = this.context.createOscillator();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(from, time);
    oscillator.frequency.exponentialRampToValueAtTime(to, time + duration * 0.56);
    if (modulation) {
      const modulator = this.context.createOscillator();
      const depth = this.context.createGain();
      modulator.frequency.setValueAtTime(from * 1.416, time);
      modulator.frequency.exponentialRampToValueAtTime(to * 1.42, time + duration);
      depth.gain.setValueAtTime(modulation, time);
      depth.gain.exponentialRampToValueAtTime(1, time + duration);
      modulator.connect(depth).connect(oscillator.frequency);
      modulator.start(time);
      modulator.stop(time + duration + 0.005);
      this.sources.push(modulator);
    }
    this.envelope(oscillator, time, attack, duration, level);
    oscillator.start(time);
    oscillator.stop(time + duration + 0.005);
    this.sources.push(oscillator);
  }

  roar(
    from: number,
    to: number,
    level: number,
    duration: number,
    attack: number,
    offset: number,
    delay = 0,
    quality = 0
  ) {
    const time = this.start + delay;
    const source = this.context.createBufferSource();
    source.buffer = this.noise;
    const filter = this.context.createBiquadFilter();
    filter.type = quality ? 'bandpass' : 'lowpass';
    filter.Q.value = quality;
    filter.frequency.setValueAtTime(from, time);
    filter.frequency.exponentialRampToValueAtTime(to, time + duration * 0.73);
    source.connect(filter);
    this.envelope(filter, time, attack, duration, level);
    source.start(time, offset);
    source.stop(time + duration + 0.005);
    this.sources.push(source);
  }
}

interface Channel {
  voices: Voice[];
  next: number;
  selected?: AudioEvent;
  level: number;
  pan: number;
}

export class RumbleAudioEngine {
  private context?: BaseAudioContext;
  private bus?: BiquadFilterNode;
  private limiter?: WaveShaperNode;
  private capture?: MediaStreamAudioDestinationNode;
  private noise?: AudioBuffer;
  private air?: AudioBufferSourceNode;
  private channels = new Map<Category, Channel>();
  private seed = 239071;
  private lastTick = -1;
  private ownsContext = false;

  constructor(context?: AudioContext | OfflineAudioContext) {
    for (const key of Object.keys(categories) as Category[]) {
      this.channels.set(key, { voices: [], next: 0, level: 0, pan: 0 });
    }
    if (context) this.initialize(context);
  }

  private random() {
    this.seed = (Math.imul(1664525, this.seed) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  private initialize(context: AudioContext | OfflineAudioContext) {
    this.context = context;
    this.noise = context.createBuffer(1, context.sampleRate * 5, context.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let index = 0; index < data.length; index++) data[index] = this.random() * 2 - 1;

    const warmth = (this.bus = context.createBiquadFilter());
    warmth.type = 'lowshelf';
    warmth.frequency.value = 165;
    warmth.gain.value = 2.5;
    const compressor = context.createDynamicsCompressor();
    compressor.threshold.value = -15;
    compressor.knee.value = 13;
    compressor.ratio.value = 4;
    compressor.attack.value = 0.005;
    compressor.release.value = 0.21;
    const limiter = (this.limiter = context.createWaveShaper());
    const curve = new Float32Array(8193);
    for (let index = 0; index < curve.length; index++) {
      const sample = index / 4096 - 1;
      // Unity slope around silence, allowing additional headroom for Opus reconstruction peaks.
      curve[index] = sample / (1 + (sample / 0.755) ** 8) ** 0.125;
    }
    limiter.curve = curve;
    warmth.connect(compressor).connect(limiter).connect(context.destination);
    // Keep the distant air outside the compressor's gain recovery, but inside
    // the final limiter. The loop lives for the context, including world resets.
    const air = (this.air = context.createBufferSource());
    air.buffer = this.noise;
    air.loop = true;
    const high = context.createBiquadFilter(),
      low = context.createBiquadFilter();
    high.type = 'highpass';
    high.frequency.value = 74;
    low.type = 'lowpass';
    low.frequency.value = 580;
    const gain = context.createGain();
    gain.gain.value = 0.052;
    air.connect(high).connect(low).connect(gain).connect(limiter);
    air.start();
    if ('createMediaStreamDestination' in context) {
      this.capture = context.createMediaStreamDestination();
      limiter.connect(this.capture);
    }
  }

  /** Call from a pointer or keyboard gesture. Offline contexts are driven by startRendering. */
  async resume() {
    if (!this.context) {
      this.initialize(new AudioContext({ latencyHint: 'interactive' }));
      this.ownsContext = true;
    }
    if (this.context instanceof AudioContext && this.context.state !== 'running') {
      await this.context.resume();
    }
  }

  getCaptureStream(): MediaStream | null {
    return this.capture?.stream ?? null;
  }

  update(snapshot: RenderSnapshot) {
    if (snapshot.tick === this.lastTick) return;
    if (snapshot.tick < this.lastTick) this.reset();
    this.lastTick = snapshot.tick;
    this.playEvents(snapshot.audioEvents, snapshot.cameraPos, snapshot.cameraYaw);
  }

  /** Supply monotonically increasing audio times when scheduling offline. */
  playEvents(events: readonly AudioEvent[], cameraPos: Vec3, yaw: number, time = this.context?.currentTime ?? 0) {
    if (!this.context || !events.length) return;
    const rightX = Math.cos(yaw),
      rightZ = -Math.sin(yaw);
    for (const event of events) {
      const category = event.kind === 'metal_groan' && (event.mass ?? 0) > 20000 ? 'rail' : categoryOf[event.kind];
      const channel = this.channels.get(category)!;
      if (time < channel.next || event.intensity < 0.045) continue;
      if (
        (event.kind === 'concrete_impact' || event.kind === 'ragdoll_impact') &&
        event.velocity !== undefined &&
        Math.abs(event.velocity) < 1.55
      )
        continue;
      const x = event.position[0] - cameraPos[0],
        y = event.position[1] - cameraPos[1];
      const z = event.position[2] - cameraPos[2];
      const distance = Math.sqrt(x * x + y * y + z * z);
      const weight = Math.min(1.2, 0.8 + Math.log2(1 + Math.max(0, event.mass ?? 300)) * 0.027);
      const level = (weight * Math.sqrt(Math.min(1.6, event.intensity))) / (1 + distance * 0.027);
      // Select the loudest contact in the batch before consuming the cooldown.
      if (channel.selected?.kind === 'orbital_strike' && event.kind !== 'orbital_strike') continue;
      if (level > channel.level || event.kind === 'orbital_strike') {
        channel.level = level;
        channel.selected = event;
        channel.pan = (0.76 * (rightX * x + rightZ * z)) / Math.max(distance, 1);
      }
    }
    for (const [category, channel] of this.channels) {
      if (!channel.selected) continue;
      const [limit, cooldown] = categories[category];
      const voices = channel.voices;
      for (let index = voices.length - 1; index >= 0; index--) {
        if (voices[index].end <= time) voices.splice(index, 1);
      }
      if (voices.length >= limit) voices.shift()!.release(time);
      const kind = channel.selected.kind;
      const continuing = channel.next > 0 && time - channel.next < 0.16;
      const decay = continuing && (kind === 'glass_shatter' || kind === 'metal_groan' || kind === 'ragdoll_impact');
      const voice = new Voice(
        this.context,
        this.noise!,
        time,
        this.bus!,
        channel.pan,
        channel.level * (decay ? 0.36 : 1)
      );
      this.synthesize(voice, kind, continuing);
      if (category === 'rail') {
        voice.roar(2510, 660, 0.94, 1.83, 0.079, 0.31, 0, 8);
        voice.roar(580, 115, 2.71, 1.81, 0.048, 0.91);
        voice.tone(1046, 599, 0.097, 1.4, 0.092, 0.03, 80, 'triangle');
        voice.tone(1053, 573, 0.083, 1.66, 0.113, 0.04, 51, 'triangle');
      }
      voices.push(voice);
      channel.next =
        time +
        (category === 'stone'
          ? cooldown + 0.071 * this.random()
          : kind === 'vortex_hum'
            ? 0.48
            : kind === 'winch_tension'
              ? 0.27
              : cooldown);
      channel.selected = undefined;
      channel.level = 0;
    }
  }

  private synthesize(voice: Voice, kind: Sound, continuing: boolean) {
    const pitch = 0.86 + this.random() * 0.28;
    const offset = () => this.random() * 2.4;
    switch (kind) {
      case 'explosion_big':
      case 'explosion_hazard':
      case 'orbital_strike':
        voice.tone(85, 28, 0.8, 1.23, 0.012);
        voice.roar(2400 * pitch, 340, 0.99, 0.24, 0.004, offset(), 0, 0.85);
        voice.roar(530, 68, 3.8, 2.4, 0.055, offset(), 0.018);
        voice.roar(245, 60, 2.5, 1.86, 0.098, offset(), 0.24);
        if (kind === 'orbital_strike') voice.tone(510, 42, 0.38, 0.55, 0.009, 0, 125);
        if (kind === 'explosion_hazard') voice.roar(3300, 520, 0.63, 0.8, 0.04, offset());
        break;
      case 'concrete_impact':
      case 'concrete_snap':
        if (continuing) {
          // Sustain one rolling bed during a contact storm. Scatter individual
          // stones through it instead of replaying a tonal attack every tick.
          voice.roar(210 * pitch, 68, 1.65 + this.random() * 0.64, 1.39, 0.064 + this.random() * 0.079, offset());
          voice.roar(840 + this.random() * 1540, 300, 0.31, 0.21, 0.006, offset(), 0.021 + this.random() * 0.09, 1.27);
          if (this.random() < 0.45) {
            voice.roar(550 * pitch, 125, 0.73, 0.32, 0.02, offset(), this.random() * 0.09, 1.3);
          }
          break;
        }
        voice.roar((kind === 'concrete_snap' ? 1180 : 560) * pitch, 168, 1.28, 0.27, 0.008, offset(), 0, 1.65);
        voice.roar(185, 64, 3.08, 0.48, 0.006, offset());
        voice.roar(3900 * pitch, 1300, 0.77, 0.13, 0.002, offset(), 0, 0.91);
        for (let chip = 0; chip < 4; chip++) {
          voice.roar(
            1200 + this.random() * 2900,
            380,
            0.49 / (1 + chip * 0.31),
            0.136,
            0.003,
            offset(),
            0.024 + this.random() * 0.19,
            1.48
          );
        }
        voice.roar(290 * pitch, 80, 1.9, 0.91, 0.048, offset(), 0.018);
        break;
      case 'glass_shatter':
        for (let index = 0; index < (continuing ? 4 : 10); index++) {
          const frequency = 1450 + this.random() * 3600;
          voice.tone(
            frequency,
            frequency * 0.985,
            0.047 / (1 + 0.19 * index),
            0.105 + this.random() * 0.23,
            0.003,
            index * 0.025 + this.random() * 0.047,
            250
          );
        }
        voice.roar(4200, 1400, 0.47, 0.42, continuing ? 0.04 : 0.01, offset(), 0, 1.9);
        break;
      case 'metal_groan':
      case 'winch_tension':
        voice.roar(339 * pitch, 97, 1.39, 1.59, 0.079, offset(), 0, 4.3);
        voice.tone(173 * pitch, kind === 'metal_groan' ? 67 : 276, 0.18, 1.35, 0.092, 0, 95, 'triangle');
        voice.tone(302 * pitch, 126, 0.085, 0.72, 0.055, 0.075, 345);
        voice.roar(775, 136, 0.57, 1, 0.07, offset(), 0, 2);
        break;
      case 'winch_attach':
      case 'winch_snap':
        voice.tone(kind === 'winch_snap' ? 680 : 310, 84, 0.32, 0.39, 0.004, 0, 600);
        voice.roar(1800, 308, 0.94, 0.22, 0.003, offset(), 0, 1.1);
        break;
      case 'vortex_hum':
      case 'vortex_fling':
        voice.tone(68, 45, 0.29, 1.46, 0.11);
        voice.tone(72, 49, 0.26, 1.46, 0.11);
        voice.roar(340, 97, 0.9, 1.32, 0.14, offset(), 0, 3);
        if (kind === 'vortex_fling') voice.roar(160, 2700, 2.3, 0.68, 0.14, offset());
        break;
      case 'rocket_launch':
        voice.tone(152, 48, 0.48, 0.4);
        voice.roar(1850, 123, 1.68, 0.88, 0.035, offset());
        break;
      case 'ragdoll_impact':
        voice.roar(172 * pitch, 72, 2.63, 0.37, 0.007, offset());
        voice.roar(1700 * pitch, 270, 0.56, 0.18, 0.003, offset(), 0.008, 1.07);
        voice.roar(430, 123, 1, 0.28, 0.011, offset());
        break;
      case 'train_horn':
        voice.roar(720, 372, 0.79, 1.67, 0.065, offset(), 0, 2);
        for (const frequency of [123, 185, 247, 311, 370]) {
          voice.tone(frequency, frequency * 0.979, 0.205, 2.46, 0.119, this.random() * 0.04, 9, 'triangle');
          voice.tone(frequency * 0.995, frequency * 0.963, 0.13, 2.31, 0.23, 0.395, 6, 'triangle');
          voice.tone(frequency * 2.006, frequency * 1.945, 0.048, 1.88, 0.151, 0.039, 5, 'sawtooth');
        }
        break;
      case 'hitstop_thump':
        voice.tone(112, 31, 0.64, 0.275, 0.005);
        break;
      case 'cable_bell':
        voice.tone(760, 756, 0.24, 0.9, 0.004);
        voice.tone(1216, 1210, 0.16, 0.45, 0.004);
        voice.tone(2074, 2064, 0.1, 0.18, 0.003);
        break;
      case 'portal_open':
        voice.tone(220, 440, 0.28, 0.36, 0.01);
        voice.roar(620, 1400, 0.6, 0.3, 0.02, offset(), 0, 2.2);
        break;
      case 'portal_warp':
        voice.tone(330, 220, 0.34, 0.22, 0.004);
        voice.tone(220, 495, 0.26, 0.26, 0.006, 0.08);
        break;
      case 'grapple_fire':
        voice.tone(540, 140, 0.26, 0.22, 0.003, 0, 240);
        voice.roar(1600, 380, 0.72, 0.18, 0.004, offset(), 0, 1.4);
        break;
      default:
        kind satisfies never;
    }
  }

  reset() {
    this.lastTick = -1;
    for (const channel of this.channels.values()) {
      const now = this.context?.currentTime ?? 0;
      for (const voice of channel.voices) if (voice.end > now) voice.release(now);
      channel.voices.length = 0;
      channel.next = 0;
    }
  }

  dispose() {
    this.reset();
    this.air?.stop();
    this.air?.disconnect();
    this.air = undefined;
    this.bus?.disconnect();
    this.limiter?.disconnect();
    this.capture?.stream.getTracks().forEach((track) => track.stop());
    if (this.ownsContext && this.context instanceof AudioContext) void this.context.close();
    this.capture = this.bus = this.limiter = this.context = this.noise = undefined;
    this.ownsContext = false;
  }
}
