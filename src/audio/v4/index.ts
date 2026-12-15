import { synthesize, windOverlap, windRelease, type Cue } from './patches';
export { durations, type Cue } from './patches';

export interface Playback {
  /** Absolute AudioContext time in seconds. */
  at?: number;
  distance?: number; // metres from listener
  velocity?: number; // relative speed in metres per second
  pan?: number; // -1 left, +1 right
  gain?: number;
  loop?: boolean;
}

export interface Voice {
  stop(at?: number): void;
}

const fixedRate = new Set<Cue>(['warning', 'cableBell', 'matchFound', 'charge', 'tension', 'cutter']);
const feedback = new Set<Cue>(['hit', 'shieldBreak', 'airshot', 'wallSlam', 'crush', 'matchFound', 'playLatch', 'warning']);
const ceiling = 10 ** (-1.5 / 20);
const knee = .57;

function master(context: BaseAudioContext) {
  const compressor = context.createDynamicsCompressor();
  compressor.threshold.value = -5;
  compressor.knee.value = 6;
  compressor.ratio.value = 2;
  compressor.attack.value = .003;
  compressor.release.value = .115;
  // Compressor attack permits brief overshoot. Bound the final signal with a
  // continuous slope at the knee, without oversampling filter overshoot.
  const limiter = context.createWaveShaper();
  const curve = new Float32Array(16385);
  for (let i = 0; i < curve.length; i++) {
    const x = 3 * (2 * i / (curve.length - 1) - 1);
    curve[i] = Math.abs(x) <= knee ? x : Math.sign(x) *
      (knee + (ceiling - knee) * Math.tanh((Math.abs(x) - knee) / (ceiling - knee)));
  }
  limiter.curve = curve;
  const input = context.createGain();
  input.gain.value = 1 / 3;
  // The player's volume sits after the limiter, so it never changes the mix itself.
  const level = context.createGain();
  compressor.connect(input).connect(limiter).connect(level).connect(context.destination);
  return {
    compressor,
    level,
    disconnect() {
      compressor.disconnect();
      input.disconnect();
      limiter.disconnect();
      level.disconnect();
    },
  };
}

interface ActiveVoice extends Voice {
  end: number;
  priority: boolean;
  retiring: boolean;
  disconnect(): void;
}

export class CinemaAudio {
  private readonly output: ReturnType<typeof master>;
  private readonly world: GainNode;
  private readonly buffers = new Map<Cue, AudioBuffer[]>();
  private readonly voices = new Set<ActiveVoice>();
  private readonly variants = new Map<Cue, number>();
  private disposed = false;

  constructor(readonly context: BaseAudioContext, private seed = 1946) {
    this.output = master(context);
    this.world = context.createGain();
    this.world.connect(this.output.compressor);
  }

  /** Master volume, 0..1. */
  setVolume(volume: number) {
    this.output.level.gain.value = Math.max(0, Math.min(1, volume));
  }

  /** Optional prewarm during loading. Sources are cached even across match resets. */
  prepare(cue: Cue) {
    let buffers = this.buffers.get(cue);
    if (!buffers) {
      buffers = [];
      this.buffers.set(cue, buffers);
    }
    const count = cue === 'carbine' || cue === 'breach' || cue === 'crater' ? 3 : 1;
    // Lazy loading and prewarming must produce the same patches.
    if (buffers.length < count) {
      let patchSeed = 1946;
      for (const character of cue) patchSeed = Math.imul(patchSeed, 31) + character.charCodeAt(0);
      while (buffers.length < count) buffers.push(synthesize(this.context, cue, ++patchSeed));
    }
    return buffers;
  }

  play(cue: Cue, options: Playback = {}): Voice | undefined {
    if (this.disposed) return;
    const context = this.context;
    const at = Math.max(context.currentTime, options.at ?? 0);
    const priority = feedback.has(cue);
    let count = 0;
    let victim: ActiveVoice | undefined;
    for (const voice of this.voices) {
      if (voice.end <= at || voice.retiring) continue;
      count++;
      if (!voice.priority && Number.isFinite(voice.end) && !victim) victim = voice;
    }
    if (count >= 40) {
      if (!victim) return;
      victim.retiring = true;
      victim.stop(at);
    }

    const buffers = this.prepare(cue);
    const variant = (this.variants.get(cue) ?? 0) + 1;
    this.variants.set(cue, variant);
    const source = context.createBufferSource();
    source.buffer = buffers[variant % buffers.length];
    source.loop = options.loop ?? false;
    if (source.loop && cue === 'wind') {
      source.loopStart = windOverlap;
      source.loopEnd = source.buffer.duration - windRelease;
    }
    this.seed = (Math.imul(1664525, this.seed) + 1013904223) >>> 0;
    const speed = Math.min(2, Math.abs(options.velocity ?? 12) / 12);
    const rate = fixedRate.has(cue) ? 1 : .92 + .047 * speed + .066 * this.seed / 4294967296;
    source.playbackRate.value = rate;
    const distance = Math.max(0, options.distance ?? 0);
    const filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = -3;
    filter.frequency.value = Math.min(context.sampleRate * .46, 15500 / (1 + distance * .032));
    const pan = context.createStereoPanner();
    pan.pan.value = Math.max(-1, Math.min(1, options.pan ?? (cue === 'grappleLaunch' ? -.42 : 0)));
    const volume = context.createGain();
    const gain = Math.max(0, options.gain ?? 1) * (.72 + .28 * speed) / Math.hypot(1, distance / 13);
    volume.gain.value = gain * .82;
    source.connect(filter).connect(pan).connect(volume).connect(priority ? this.output.compressor : this.world);
    if (cue === 'warning') {
      // The preceding breach tail otherwise masks the first timber creak.
      this.world.gain.setTargetAtTime(.38, at, .013);
      this.world.gain.setTargetAtTime(1, at + .52, .024);
    }
    if (cue === 'airshot' || cue === 'wallSlam' || cue === 'crush') {
      this.world.gain.setTargetAtTime(.29, at, .005);
      this.world.gain.setTargetAtTime(1, at + .103, .077);
    }

    const voice: ActiveVoice = {
      end: source.loop ? Infinity : at + source.buffer.duration / rate,
      priority,
      retiring: false,
      stop(time = context.currentTime) {
        if (time >= voice.end) return;
        volume.gain.cancelScheduledValues(time);
        volume.gain.setTargetAtTime(0, time, .002);
        voice.end = time + .012;
        source.stop(voice.end);
      },
      disconnect: () => {
        this.voices.delete(voice);
        source.onended = null;
        source.disconnect();
        filter.disconnect();
        pan.disconnect();
        volume.disconnect();
      },
    };
    source.onended = voice.disconnect;
    this.voices.add(voice);
    source.start(at);
    return voice;
  }

  reset() {
    for (const voice of this.voices) voice.stop();
    this.world.gain.cancelScheduledValues(this.context.currentTime);
    this.world.gain.setTargetAtTime(1, this.context.currentTime, .008);
  }

  dispose() {
    this.reset();
    this.disposed = true;
    for (const voice of this.voices) voice.disconnect();
    this.world.disconnect();
    this.output.disconnect();
    this.buffers.clear();
    this.variants.clear();
  }
}

/** Construct silently. Call unlock synchronously inside the PLAY click handler. */
export class LobbyAudio {
  private engine?: CinemaAudio;
  private context?: AudioContext;
  private started = false;

  async unlock() {
    const context = this.context ??= new AudioContext({ latencyHint: 'interactive' });
    const resumed = context.resume();
    const engine = this.engine ??= new CinemaAudio(context);
    await resumed;
    if (!this.started && this.context === context) {
      this.started = true;
      engine.play('playLatch');
      engine.play('cableBell', { gain: .53 });
      engine.play('wind', { loop: true });
    }
    return engine;
  }

  async dispose() {
    this.engine?.dispose();
    const context = this.context;
    this.engine = undefined;
    this.context = undefined;
    this.started = false;
    await context?.close();
  }
}
