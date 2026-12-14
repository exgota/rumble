# Rumble reference library

Start with the [movement and HUD notes](apex_movement_hud/apex_movement_numbers.md) and [Cybercab and street measurements](cybercab_and_sf/cybercab_sf_measurements.md), including the [Tesla design drawing](cybercab_and_sf/USD1151323.png). Local study only. MP4 and WAV files are ignored by Git. Source offsets are seconds into the linked upload. All observations below use **local** playback time.

| Source and interval | Video | 4×2 sheet | 48 kHz WAV | FFmpeg mean / max (dBFS) |
|---|---|---|---|---|
| [CDI · Mantua Hall](https://www.youtube.com/watch?v=zs0Jfkd-D9M&t=26s) 26–48 | [MP4](explosions/mantua_hall.mp4) | [JPG](explosions/mantua_hall.jpg) | [WAV](explosions/mantua_hall.wav) | [-27.5 / -10.5](explosions/mantua_hall.txt) |
| [Dayton air show](https://www.youtube.com/watch?v=bOiTo_ft7Y4&t=0s) 0–18.19 | [MP4](explosions/dayton.mp4) | [JPG](explosions/dayton.jpg) | [WAV](explosions/dayton.wav) | [-15.6 / 0.0](explosions/dayton.txt) |
| [The Finals · stairwell collapse](https://www.youtube.com/watch?v=6IrhDWZueLk&t=14s) 14–36 | [MP4](the_finals/collapse.mp4) | [JPG](the_finals/collapse.jpg) | [WAV](the_finals/collapse.wav) | [-22.5 / -7.6](the_finals/collapse.txt) |
| [Apex · Pathfinder](https://www.youtube.com/watch?v=hgrkFh9hlKk&t=36s) 36–58 | [MP4](apex_movement_hud/pathfinder.mp4) | [JPG](apex_movement_hud/pathfinder.jpg) | [WAV](apex_movement_hud/pathfinder.wav) | [-22.3 / -0.7](apex_movement_hud/pathfinder.txt) |
| [Apex · wall jump](https://www.youtube.com/watch?v=3n1cb12qrVs&t=56s) 56–78 | [MP4](apex_movement_hud/wall_jump.mp4) | [JPG](apex_movement_hud/wall_jump.jpg) | [WAV](apex_movement_hud/wall_jump.wav) | [-26.0 / -10.7](apex_movement_hud/wall_jump.txt) |
| [California line · 56](https://www.youtube.com/watch?v=NC8NGa77eVg&t=31s) 31–53 | [MP4](cybercab_and_sf/california_line.mp4) | [JPG](cybercab_and_sf/california_line.jpg) | [WAV](cybercab_and_sf/california_line.wav) | [-19.7 / 0.0](cybercab_and_sf/california_line.txt) |
| [Powell bell · 26](https://www.youtube.com/watch?v=ZzJmUGmDB3E&t=0s) 0–15.53 | [MP4](cybercab_and_sf/bell.mp4) | [JPG](cybercab_and_sf/bell.jpg) | [WAV](cybercab_and_sf/bell.wav) | [-27.8 / -6.3](cybercab_and_sf/bell.txt) |
| [Tesla · Cybercab](https://www.youtube.com/watch?v=Qfj4urMF8CU&t=3s) 3–25 | [MP4](cybercab_and_sf/cybercab.mp4) | [JPG](cybercab_and_sf/cybercab.jpg) | [WAV](cybercab_and_sf/cybercab.wav) | [-19.7 / -5.2](cybercab_and_sf/cybercab.txt) |

## Destruction timing

**Mantua Hall, 29.97 fps.** The radio call gives way to distinct, rounded impacts with hollow decays around 4–9 s. The building still reads as a single upright shape. The second, almost continuous rolling burst rises in the 13,600–13,700 ms interval. Tan dust is visible at the lower left by about 14,800 ms. The roof visibly lowers by 15,200–15,600 ms, roughly 1.5–2 s after that second sound onset at the camera. The near face folds vertically around 16,000–17,000 ms. Part of the right wall persists at 18,000 ms. A broad low dust front obscures the building by 20,000 ms. Listen for the small dry clicks left after the roar. No large luminous fireball. The camera cannot distinguish a pressure front from displaced dust.

**Dayton, 23.976 fps.** A small dark column precedes the broad orange strip. The table counts bright warm pixels in the fixed 270 × 72 region starting at (500, 372) in decoded 1280 × 720 RGB frames. Thresholds are R > 220, G > 65, B < 155 and R − G > 22. Times are frame index × 1001/24 ms, rounded. This measures visible color area, sensitive to framing and exposure. It cannot measure temperature, fuel composition or physical radius.

| Frame | ms | Warm pixels | Appearance |
|---|---:|---:|---|
| 257 | 10,719 | 0 | Before broad front |
| 259 | 10,802 | 94 | First clear rise |
| 264 | 11,011 | 1,479 | Thin bright strip |
| 276 | 11,512 | 3,122 | Broad luminous lobes |
| 288 | 12,012 | 1,771 | Orange pockets |
| 300 | 12,512 | 454 | Dark edges closing in |
| 318 | 13,263 | 109 | Smoke dominates |
| 342 | 14,264 | 8 | Mostly dark plume |

The zoom around 15–17 s reveals fire still hugging the ground under dense rolling smoke. Wind and aircraft roar dominate the WAV. A brief crackle cuts through, but there is no defensible isolated ignition sound. Avoid using this track to set sound propagation delay.

**The Finals, 60 fps.** At 0–3 s dark slabs cross the view, then a lit corridor opens. At 6–14 s the carried object's bright grid and the objective remain legible against gray dust. At 16.9–18.5 s small dark pieces cross a newly bright opening. Larger angled planes frame the sky by 20–21.5 s. The sound alternates low rattling rolls, separated clunks and short sharp bursts. An announcer and a bright notification tone remain intelligible in the middle. A strong local transient lands near 18,370 ms. Preserve a visible exit and a stable interaction cue even as the floor tilts.

**Recording comparison.** Mantua’s 4–9 s mix has prominent peaks near 141 and 180 Hz. Its 14–19 s roll peaks near 117 and 234 Hz. The Finals at 17–21 s peaks near 391 and 367 Hz. Both put over half the measured energy between 125 and 500 Hz. The most useful contrast is the spacing of short impacts and the gaps left for feedback. For Rumble, separate structural motion from the dust tail and reserve bright sustained flame for a visibly burning source. These mixed tracks cannot identify individual sound layers or real sound pressure levels.

## Movement and street cues

- Pathfinder’s arm and terrain sweep through a swing while the HUD corners hold. At 16.94–17.18 s a sharp attack, visible recoil, damage number and elimination message cluster together. The short electronic ring outlasts the attack. Wall jump shows a shallow approach and a failed mantle comparison under music and narration.
- California Street has a steady mechanical bed, a spoken warning, then a rough rolling start. The separate Powell recording has closely spaced bell strokes at 1–5 s, strongest near 2.09 kHz. Tesla’s gold wedge and raised door are clearest at 7.7–9.3 s. Its electronic score masks vehicle sound.

## Review and limits

Each retained video was inspected through Video Understanding using timed frames across the clip, with denser samples for selected events. Each extracted WAV was heard in full through native audio playback using a 16 kHz mono listening copy. The video connector rejected standalone WAV input, so the WAVs were decoded directly for playback. Spectra use mono 16 kHz PCM, 2,048-sample Hann windows, 50% overlap and summed squared FFT magnitudes (7.8125 Hz bins). Volume links report FFmpeg volumedetect on the stored WAVs. Sampling, codecs, edits and microphone position limit timing precision.

[First bell candidate](https://www.youtube.com/watch?v=ZA4vpaAlIrs) lacked the requested 720p format. The alternate above succeeded. Dayton and the bell use the complete short uploads. The ride is daylight. A clean downhill slide-hop and calibrated pressure, thermal and isolated hitmarker measurements remain unavailable.
