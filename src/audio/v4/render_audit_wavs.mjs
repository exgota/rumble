// ./run_slot -- node src/audio/v4/render_audit_wavs.mjs
import { chromium } from 'playwright';
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('../../../artifacts/v4_audio/', import.meta.url));
await mkdir(directory, { recursive: true });
const [bundle] = (await build({
  entryPoints: [fileURLToPath(new URL('./index.ts', import.meta.url))],
  globalName: 'Rumble', format: 'iife', bundle: true, write: false,
})).outputFiles;

function measure(path, seconds) {
  // Use the standard 3 s DR window for the mix. Short individual effects get
  // smaller windows; gated LUFS can be undefined for sub-400 ms transients.
  // drmeter needs a partial final window to flush. Append one zero sample
  // to that analysis branch only, leaving the WAV and other meters intact.
  const window = seconds >= 12 ? 3 : Math.max(.01, seconds / 12);
  const { stderr: output, status, error } = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', path,
    '-filter_complex', 'asplit=2[levels][dr];[dr]apad=pad_len=1,drmeter=length=' + window + ',anullsink;[levels]ebur128=peak=true:framelog=verbose,volumedetect',
    '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' });
  if (status !== 0) throw error ?? Error(output);
  return output;
}

const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
const report = {};
try {
  const page = await browser.newPage();
  await page.addScriptTag({ content: bundle.text });
  const cues = await page.evaluate(async () => {
    // Exercise the actual output graph under voice stealing, scheduled stops,
    // simultaneous loud transients and cancellation before a new round.
    const context = new OfflineAudioContext(2, 48000, 48000);
    const engine = new Rumble.CinemaAudio(context);
    engine.play('wind', { loop: true });
    for (let i = 0; i < 80; i++) engine.play('crater', { at: .2 });
    engine.reset();
    for (let i = 0; i < 48; i++) engine.play('breach', { at: .4, gain: 2 });
    const rendered = await context.startRendering();
    for (let channel = 0; channel < 2; channel++) {
      const samples = rendered.getChannelData(channel);
      let maximum = 0;
      for (let i = 0; i < samples.length; i++) {
        if (i > 4800 && i < 18000 && Math.abs(samples[i]) > 1e-6) throw Error('Reset left audio playing');
        maximum = Math.max(maximum, Math.abs(samples[i]));
      }
      if (!(maximum > .75 && maximum <= 10 ** (-1.5 / 20) + 1e-6)) throw Error('Overload protection failed');
    }
    engine.dispose();
    return Object.keys(Rumble.durations);
  });
  for (const cue of [...cues, 'combat']) {
    const { encoded, seconds } = await page.evaluate(async cue => {
      const rate = 48000;
      const seconds = cue === 'combat' ? 12 : Math.max(.45, Rumble.durations[cue] * 1.11 + .04);
      const context = new OfflineAudioContext(2, Math.ceil(seconds * rate), rate);
      const engine = new Rumble.CinemaAudio(context);
      const play = (at, name, distance = 0, pan = 0, velocity = 12, gain = 1) =>
        engine.play(name, { at, distance, pan, velocity, gain });
      if (cue !== 'combat') engine.play(cue);
      else {
        play(0, 'wind');
        play(.12, 'cableBell', 27, -.68);
        play(.14, 'railClatter', 17, -.49);
        play(.42, 'slideHop', 1, -.14, 19);
        play(.75, 'grappleLaunch', 0, -.42);
        play(.94, 'anchor', 12, .52);
        engine.play('tension', { at: .96, pan: -.32 }).stop(1.78);
        for (let i = 0; i < 7; i++) {
          play(1.19 + i * .1, 'carbine', 1, .23);
          if (i % 2) play(1.21 + i * .1, 'hit');
        }
        play(1.84, 'shieldBreak');
        play(2.06, 'rocket', 1, .2);
        play(2.44, 'crater', 8, -.2, 17);
        play(2.5, 'airshot');
        play(2.79, 'hoodThump', 8, .46, 23);
        play(3.1, 'stick', 3, -.26);
        play(3.7, 'armed', 3, -.26);
        play(3.84, 'charge');
        play(4.09, 'detonate');
        play(4.12, 'breach', 4, -.26);
        play(4.12, 'breach', 7, .44, 15);
        play(4.45, 'warning', 6, .32);
        play(5.05, 'collapse', 9, .31, 19);
        play(5.19, 'mortar', 14, -.7);
        play(5.72, 'bounce', 11, -.2);
        play(6.27, 'crater', 13, -.2);
        play(6.54, 'crush');
        play(6.8, 'wind', 8).stop(11.98);
        play(7.35, 'foghorn', 25, -.14);
        play(8.3, 'cabHum', 18, .51);
        play(9.65, 'brake', 16, .4);
        play(10.2, 'matchFound');
      }
      const rendered = await context.startRendering();
      engine.dispose();
      const frame = new DataView(new ArrayBuffer(44 + rendered.length * 4));
      function tag(at, value) {
        for (let i = 0; i < value.length; i++) frame.setUint8(at + i, value.charCodeAt(i));
      }
      tag(0, 'RIFF');
      frame.setUint32(4, frame.byteLength - 8, true);
      tag(8, 'WAVEfmt ');
      frame.setUint32(16, 16, true);
      frame.setUint16(20, 1, true);
      frame.setUint16(22, 2, true);
      frame.setUint32(24, rate, true);
      frame.setUint32(28, rate * 4, true);
      frame.setUint16(32, 4, true);
      frame.setUint16(34, 16, true);
      tag(36, 'data');
      frame.setUint32(40, frame.byteLength - 44, true);
      for (let channel = 0; channel < 2; channel++) {
        const samples = rendered.getChannelData(channel);
        for (let i = 0; i < samples.length; i++) {
          const sample = samples[i];
          if (!Number.isFinite(sample) || Math.abs(sample) > 10 ** (-1.5 / 20) + 1e-6) {
            throw Error('Invalid sample or ceiling exceeded at ' + i);
          }
          frame.setInt16(44 + 4 * i + channel * 2, Math.round(sample * 32767), true);
        }
      }
      const bytes = new Uint8Array(frame.buffer);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 16384) binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
      return { encoded: btoa(binary), seconds };
    }, cue);
    const bytes = Buffer.from(encoded, 'base64');
    const path = directory + cue + '.wav';
    await writeFile(path, bytes);
    let clipped = 0;
    for (let i = 44; i < bytes.length; i += 2) if (Math.abs(bytes.readInt16LE(i)) >= 32767) clipped++;
    const output = measure(path, seconds);
    const read = pattern => {
      const match = output.match(pattern);
      if (!match) throw Error(output);
      return Number(match[1]);
    };
    report[cue] = {
      lufs: read(/I:\s+([\d.-]+) LUFS/),
      meanDbfs: read(/mean_volume: ([\d.-]+)/),
      peakDbfs: read(/max_volume: ([\d.-]+)/),
      truePeakDbtp: read(/Peak:\s+([\d.-]+) dBFS/),
      dynamicRangeDb: read(/Overall DR: ([\d.-]+)/),
      loudnessRangeLu: read(/LRA:\s+([\d.-]+) LU/),
      clipped,
    };
  }
} finally {
  await browser.close();
}
console.table(report);
await writeFile(directory + 'metrics.json', JSON.stringify(report, null, 2) + '\n');
for (const [name, row] of Object.entries(report)) {
  if (row.clipped || row.peakDbfs > -1.5 || row.truePeakDbtp > -1 || !Number.isFinite(row.meanDbfs)) {
    throw Error('Audio limit failed for ' + name);
  }
}
if (!(report.combat.dynamicRangeDb >= 12)) throw Error('Stress mix DR below 12 dB');
