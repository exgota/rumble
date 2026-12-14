// node src/audio/render_test_wav.mjs [output.wav]
import { chromium } from 'playwright';
import { build } from 'esbuild';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const [bundle] = (await build({
  entryPoints: [fileURLToPath(new URL('./index.ts', import.meta.url))],
  globalName: 'Rumble', format: 'iife', bundle: true, write: false,
})).outputFiles;
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.addScriptTag({ content: bundle.text });
  const encoded = await page.evaluate(async () => {
    const sampleRate = 48000;
    const context = new OfflineAudioContext(2, 12 * sampleRate, sampleRate);
    const engine = new Rumble.RumbleAudioEngine(context);
    const listener = [0, 1.7, 0];
    const schedule = (time, kind, intensity = 1, x = -6, z = -14) =>
      engine.playEvents([{ kind, position: [x, 4, z], intensity }], listener, 0, time);
    schedule(.07, 'train_horn', .72, 18, -31);
    schedule(.62, 'rocket_launch', .96, .3, -1);
    schedule(1.1, 'explosion_big');
    schedule(1.12, 'hitstop_thump');
    schedule(1.18, 'glass_shatter');
    schedule(1.26, 'concrete_snap');
    schedule(1.42, 'metal_groan');
    schedule(1.7, 'explosion_hazard', .95, 7);
    for (let index = 0; index < 105; index++) {
      const time = 1.81 + index / 30;
      const intensity = .25 + .84 * Math.sin(index / 105 * Math.PI);
      const impacts = Array.from({ length: 200 }, (_, contact) => ({
        kind: 'concrete_impact', intensity: intensity * (contact + 1) / 200,
        position: [10 * Math.cos(index * .09), 2, -14], velocity: contact % 13, mass: 540,
      }));
      engine.playEvents(impacts, listener, 0, time);
      if (index % 21 === 0) schedule(time, 'glass_shatter', intensity, 4);
      if (index === 20) schedule(time, 'metal_groan', .82, 12);
      if (index === 36) schedule(time, 'explosion_hazard', 1.2, 8);
    }
    schedule(5.5, 'ragdoll_impact', .94, -1, -2);
    schedule(5.92, 'winch_attach');
    schedule(6.09, 'winch_tension');
    schedule(6.65, 'winch_snap');
    schedule(7, 'vortex_hum');
    schedule(7.5, 'vortex_hum');
    schedule(8, 'vortex_fling');
    schedule(8.63, 'orbital_strike', 1.5, 0, -5);
    schedule(8.74, 'explosion_big', 1.3, -6);
    schedule(8.85, 'glass_shatter');
    schedule(9, 'concrete_impact');
    schedule(9.18, 'metal_groan');
    const buffer = await context.startRendering();
    const data = new DataView(new ArrayBuffer(44 + buffer.length * 4));
    const tag = (offset, text) => [...text].forEach((letter, index) => data.setUint8(offset + index, letter.charCodeAt(0)));
    tag(0, 'RIFF');
    data.setUint32(4, data.byteLength - 8, true);
    tag(8, 'WAVEfmt ');
    data.setUint32(16, 16, true);
    data.setUint16(20, 1, true);
    data.setUint16(22, 2, true);
    data.setUint32(24, sampleRate, true);
    data.setUint32(28, sampleRate * 4, true);
    data.setUint16(32, 4, true);
    data.setUint16(34, 16, true);
    tag(36, 'data');
    data.setUint32(40, buffer.length * 4, true);
    for (let channel = 0; channel < 2; channel++) {
      const samples = buffer.getChannelData(channel);
      for (let index = 0; index < buffer.length; index++) {
        if (!Number.isFinite(samples[index]) || Math.abs(samples[index]) > .831) throw Error('Limiter excursion');
        data.setInt16(44 + index * 4 + channel * 2, Math.round(samples[index] * 32767), true);
      }
    }
    const bytes = new Uint8Array(data.buffer);
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 16384) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
    }
    return btoa(binary);
  });
  await writeFile(process.argv[2] ?? 'collapse_audio.wav', Buffer.from(encoded, 'base64'));
} finally {
  await browser.close();
}
