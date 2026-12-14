import type { AudioEvent, RenderSnapshot, Vec3 } from '../shared/contracts';

type Sound = AudioEvent['kind'];
const categories = {
  blast: [3, .078], stone: [4, .073], glass: [2, .08], steel: [2, .078],
  cable: [2, .06], field: [1, .08], launch: [2, .05], body: [2, .07],
  horn: [1, .08], punch: [1, .06],
} as const;
type Category = keyof typeof categories;
const categoryOf: Record<Sound, Category> = {
  explosion_big: 'blast', explosion_hazard: 'blast', orbital_strike: 'blast',
  concrete_snap: 'stone', concrete_impact: 'stone', glass_shatter: 'glass',
  metal_groan: 'steel', winch_tension: 'steel', winch_snap: 'cable', winch_attach: 'cable',
  rocket_launch: 'launch', ragdoll_impact: 'body', vortex_hum: 'field', vortex_fling: 'launch',
  train_horn: 'horn', hitstop_thump: 'punch',
};

class Voice {
  readonly output: GainNode;
  private readonly sources: AudioScheduledSourceNode[] = [];
  end = 0;

  constructor(private context: BaseAudioContext, private noise: AudioBuffer,
              private start: number, destination: AudioNode, pan: number, level: number) {
    this.output = context.createGain();
    this.output.gain.value = level;
    const spatial = context.createStereoPanner();
    spatial.pan.value = pan;
    this.output.connect(spatial).connect(destination);
  }

  release(time: number) {
    // Fade the complete patch, including any pings scheduled after the steal.
    this.output.gain.setValueAtTime(this.output.gain.value, time);
    this.output.gain.linearRampToValueAtTime(0, time + .009);
    for (const source of this.sources) source.stop(time + .01);
    this.end = time + .01;
  }

  private envelope(source: AudioNode, time: number, attack: number, duration: number, level: number) {
    const gain = this.context.createGain();
    gain.gain.setValueAtTime(0, time);
    gain.gain.linearRampToValueAtTime(level, time + attack);
    gain.gain.exponentialRampToValueAtTime(.0001, time + duration);
    gain.gain.linearRampToValueAtTime(0, time + duration + .004);
    source.connect(gain).connect(this.output);
    this.end = Math.max(this.end, time + duration + .005);
  }

  tone(from: number, to: number, level: number, duration: number, attack = .006,
       delay = 0, modulation = 0, type: OscillatorType = 'sine') {
    const time = this.start + delay;
    const oscillator = this.context.createOscillator();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(from, time);
    oscillator.frequency.exponentialRampToValueAtTime(to, time + duration * .56);
    if (modulation) {
      const modulator = this.context.createOscillator();
      const depth = this.context.createGain();
      modulator.frequency.setValueAtTime(from * 1.416, time);
      modulator.frequency.exponentialRampToValueAtTime(to * 1.42, time + duration);
      depth.gain.setValueAtTime(modulation, time);
      depth.gain.exponentialRampToValueAtTime(1, time + duration);
      modulator.connect(depth).connect(oscillator.frequency);
      modulator.start(time);
      modulator.stop(time + duration + .005);
      this.sources.push(modulator);
    }
    this.envelope(oscillator, time, attack, duration, level);
    oscillator.start(time);
    oscillator.stop(time + duration + .005);
    this.sources.push(oscillator);
  }

  roar(from: number, to: number, level: number, duration: number, attack: number,
       offset: number, delay = 0, quality = 0) {
    const time = this.start + delay;
    const source = this.context.createBufferSource();
    source.buffer = this.noise;
    const filter = this.context.createBiquadFilter();
    filter.type = quality ? 'bandpass' : 'lowpass';
    filter.Q.value = quality;
    filter.frequency.setValueAtTime(from, time);
    filter.frequency.exponentialRampToValueAtTime(to, time + duration * .73);
    source.connect(filter);
    this.envelope(filter, time, attack, duration, level);
    source.start(time, offset);
    source.stop(time + duration + .005);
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

    const warmth = this.bus = context.createBiquadFilter();
    warmth.type = 'lowshelf';
    warmth.frequency.value = 165;
    warmth.gain.value = 2.5;
    const compressor = context.createDynamicsCompressor();
    compressor.threshold.value = -15;
    compressor.knee.value = 13;
    compressor.ratio.value = 4;
    compressor.attack.value = .005;
    compressor.release.value = .21;
    const limiter = this.limiter = context.createWaveShaper();
    const curve = new Float32Array(8193);
    for (let index = 0; index < curve.length; index++) {
      const sample = index / 4096 - 1;
      // Unity slope around silence, bounded to 0.83 even when the input exceeds full scale.
      curve[index] = sample / (1 + (sample / .83) ** 8) ** .125;
    }
    limiter.curve = curve;
    warmth.connect(compressor).connect(limiter).connect(context.destination);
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

  getCaptureStream(): MediaStream | null { return this.capture?.stream ?? null; }

  update(snapshot: RenderSnapshot) {
    if (snapshot.tick === this.lastTick) return;
    if (snapshot.tick < this.lastTick) this.reset();
    this.lastTick = snapshot.tick;
    this.playEvents(snapshot.audioEvents, snapshot.cameraPos, snapshot.cameraYaw);
  }

  /** Supply monotonically increasing audio times when scheduling offline. */
  playEvents(events: readonly AudioEvent[], cameraPos: Vec3, yaw: number, time = this.context?.currentTime ?? 0) {
    if (!this.context || !events.length) return;
    const rightX = Math.cos(yaw), rightZ = -Math.sin(yaw);
    for (const event of events) {
      const category = categoryOf[event.kind];
      const channel = this.channels.get(category)!;
      if (time < channel.next || event.intensity < .045) continue;
      if ((event.kind === 'concrete_impact' || event.kind === 'ragdoll_impact') &&
          event.velocity !== undefined && Math.abs(event.velocity) < 1.55) continue;
      const x = event.position[0] - cameraPos[0], y = event.position[1] - cameraPos[1];
      const z = event.position[2] - cameraPos[2];
      const distance = Math.sqrt(x*x + y*y + z*z);
      const weight = Math.min(1.2, .8 + Math.log2(1 + Math.max(0, event.mass ?? 300)) * .027);
      const level = weight * Math.sqrt(Math.min(1.6, event.intensity)) / (1 + distance * .027);
      // Select the loudest contact in the batch before consuming the cooldown.
      if (channel.selected?.kind === 'orbital_strike' && event.kind !== 'orbital_strike') continue;
      if (level > channel.level || event.kind === 'orbital_strike') {
        channel.level = level;
        channel.selected = event;
        channel.pan = .76 * (rightX*x + rightZ*z) / Math.max(distance, 1);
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
      const continuing = channel.next > 0 && time - channel.next < .16;
      const decay = continuing && (kind === 'glass_shatter' || kind === 'metal_groan' || kind === 'ragdoll_impact');
      const voice = new Voice(this.context, this.noise!, time, this.bus!, channel.pan, channel.level * (decay ? .36 : 1));
      this.synthesize(voice, kind, continuing);
      voices.push(voice);
      channel.next = time + (kind === 'vortex_hum' ? .48 : kind === 'winch_tension' ? .27 : cooldown);
      channel.selected = undefined;
      channel.level = 0;
    }
  }

  private synthesize(voice: Voice, kind: Sound, continuing: boolean) {
    const pitch = .86 + this.random() * .28;
    const offset = () => this.random() * 2.4;
    switch (kind) {
      case 'explosion_big': case 'explosion_hazard': case 'orbital_strike':
        voice.tone(85, 28, .8, 1.23, .012);
        voice.roar(2400 * pitch, 340, .99, .24, .004, offset(), 0, .85);
        voice.roar(530, 68, 3.8, 2.4, .055, offset(), .018);
        voice.roar(245, 60, 2.5, 1.86, .098, offset(), .24);
        if (kind === 'orbital_strike') voice.tone(510, 42, .38, .55, .009, 0, 125);
        if (kind === 'explosion_hazard') voice.roar(3300, 520, .63, .8, .04, offset());
        break;
      case 'concrete_impact': case 'concrete_snap':
        if (continuing) {
          // Sustain one rolling bed during a contact storm. Scatter individual
          // stones through it instead of replaying a tonal attack every tick.
          voice.roar(210 * pitch, 68, 1.8, 1.22, .10, offset());
          if (this.random() < .45) {
            voice.roar(550 * pitch, 125, .73, .32, .02, offset(), this.random() * .09, 1.3);
          }
          break;
        }
        voice.roar((kind === 'concrete_snap' ? 1180 : 560) * pitch, 168, 1.28, .27, .008, offset(), 0, 1.65);
        voice.tone(147 * pitch, 54 * pitch, .21, .27, .01, 0, 28);
        voice.roar(290 * pitch, 80, 1.9, .91, .048, offset(), .018);
        break;
      case 'glass_shatter':
        for (let index = 0; index < (continuing ? 4 : 10); index++) {
          const frequency = 1450 + this.random() * 3600;
          voice.tone(frequency, frequency * .985, .047 / (1 + .19 * index),
            .105 + this.random() * .23, .003, index * .025 + this.random() * .047, 250);
        }
        voice.roar(4200, 1400, .47, .42, continuing ? .04 : .01, offset(), 0, 1.9);
        break;
      case 'metal_groan': case 'winch_tension':
        voice.tone(173 * pitch, kind === 'metal_groan' ? 67 : 276, .23, 1.35, .092, 0, 237);
        voice.tone(302 * pitch, 126, .085, .72, .055, .075, 345);
        voice.roar(775, 136, .57, 1, .07, offset(), 0, 2);
        break;
      case 'winch_attach': case 'winch_snap':
        voice.tone(kind === 'winch_snap' ? 680 : 310, 84, .32, .39, .004, 0, 600);
        voice.roar(1800, 308, .94, .22, .003, offset(), 0, 1.1);
        break;
      case 'vortex_hum': case 'vortex_fling':
        voice.tone(68, 45, .29, 1.46, .11);
        voice.tone(72, 49, .26, 1.46, .11);
        voice.roar(340, 97, .9, 1.32, .14, offset(), 0, 3);
        if (kind === 'vortex_fling') voice.roar(160, 2700, 2.3, .68, .14, offset());
        break;
      case 'rocket_launch':
        voice.tone(152, 48, .48, .4);
        voice.roar(1850, 123, 1.68, .88, .035, offset());
        break;
      case 'ragdoll_impact':
        voice.tone(137 * pitch, 55, .3, .19);
        voice.roar(430, 123, 1, .28, .011, offset());
        break;
      case 'train_horn':
        for (const frequency of [246, 311, 370, 466]) {
          voice.tone(frequency, frequency * .97, .125, 2.15, .18, 0, 18, 'triangle');
        }
        break;
      case 'hitstop_thump':
        voice.tone(112, 31, .64, .275, .005);
        break;
      default: kind satisfies never;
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
    this.bus?.disconnect();
    this.limiter?.disconnect();
    this.capture?.stream.getTracks().forEach(track => track.stop());
    if (this.ownsContext && this.context instanceof AudioContext) void this.context.close();
    this.capture = this.bus = this.limiter = this.context = this.noise = undefined;
    this.ownsContext = false;
  }
}
