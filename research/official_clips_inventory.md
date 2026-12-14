# Aftershock public footage inventory

## Evidence and navigation

- [X showcase](https://x.com/i/status/2131474253505573013) • [local MP4](official_clips/showcase.mp4) • 1370 × 720, 56.71 s. Start with [sheet 1](official_clips/showcase/sheet_01.jpg), [sheet 2](official_clips/showcase/sheet_02.jpg), [sheet 3](official_clips/showcase/sheet_03.jpg).
- [YouTube comparison and demo](https://www.youtube.com/watch?v=-pgxbOjHsNA&t=538s) • [local MP4](official_clips/review.mp4) • [auto-caption excerpt](official_clips/review_excerpt.txt). Original video times below. Subtract 8:58 for local time.
- [Spawn](https://www.spawn.co/@mattshumer/aftershock) • [HTML snapshot](official_clips/spawn.html). Read the public description, social tags and structured metadata. No game session or source inspection.

Each clip has its own directory under official_clips. Open frame_NNN.jpg at full size for text. Frame 001 starts at zero, then approximately two seconds per frame. Sheets read left to right, three across and four down. Black trailing cells are padding. These are sampled observations. Short prompts may fall between samples. A label establishes an advertised action, and footage alone cannot establish the simulation method or input reliability.

## Public listing

Spawn credits @mattshumer and lists a free multiplayer browser action sandbox. The social description ends midway through the controls and reports 1,114 versions in five days. The full page describes stealing a 1,281 kg penthouse safe, robbing the train or demolishing the city. It assigns E with the launcher selected to start the heist, hold V to grapple, 0 for the winch, K for demolition and hold X to rebuild the block. Multiplayer and safe extraction are unverified in these samples.

## X showcase

| Time | Visible evidence |
|---|---|
| 0–13 s | First-person view at a wet intersection. Reflections, moving traffic, taxis, pedestrians, crosswalks, signs, streetlights, trees and an elevated railway. Upper-left King St / $1,800,000 card with diamond icon, The Meridian Job, E and penthouse-safe objective. Street surface ruptures, vehicles lift and overturn, walls lose sections, the hotel and rooftop tank descend. Dust obscures the view and then reveals scattered masonry and wrecks. |
| 13–17 s | Aftershock / Stunts browser. Full-scene previews, dark gradient, numbered location, large title, description, yellow action button with return glyph, shortcut, left/right browse, E back, bottom tabs and selection line. Redline (01, Eighth Avenue) shows a twin-thruster sedan, Get in and Shift+U. Its challenge is to jump the train, break through Relay Tower and trigger charges. Money Train (04, The Viaduct) shows locomotive 603, Call the train and U. Its goal is to break the rail and retrieve gold cases from the vault. |
| 18–23 s | No. 603 / Money Train card asks to drop the gold car. A marker travels toward a green segment. The wait message changes to a green K cue. A blast breaks the elevated track. A brief [impact readout](official_clips/impact.jpg) shows 185 kg and 154 km/h. A pulling status appears. |
| 24–36 s | Tank and freight cars separate and rotate. A car flies toward the white Relay FM tower. The objective changes to Finish the job, first identifying the black-and-gold car and then prompting hold G to pull it down. Broken track and earlier rubble remain. |
| 36–56.7 s | View moves down the road and back beneath the viaduct. Repeated flashes and impacts remove facade sections at several heights. Exposed floor bands descend, the rooftop sign sinks and dust covers the street. The train objective persists. No payout or completion screen observed. |

The eleven tabs in order are Redline, Deadweight, Longshot, Money Train, Air Mail, The Meridian Job, The Big One, Fall Line, Low Pass, Flash Point and Runaway. Only Redline and Money Train descriptions were readable in the X menu.

**HUD and recorded controls.** The center has a small crosshair, a first-person item at lower right and contextual tips above a bottom key strip. A narrow right rail shows speaker, star and person-plus icons with a small count. Their functions were not tested.

| Context | Hints shown |
|---|---|
| X free play | Enter opens Stunts, 1 Rocket, 0 Winch, Z Grab car, Shift+Z Motorcade, Alt Grapple, K Blast, R Replay, H Help. Hold to fire, right-click to aim, double Space for rocket jump. |
| Train | K blows the pier, U changes view, hold X restarts, hold G pulls the gold car down. |
| Source differences | Spawn lists V for grapple while the X HUD says Alt. Hold X has different labels in free play and a stunt. Keep both contexts in QA. |

## YouTube review, 1280 × 720, 112 s

- 8:58–9:24 • [Comparison](official_clips/review/sheet_01.jpg). The left-hand Fable example is a different game. The right-hand GPT example includes a collapsing railway, a hotel and a tower that bends mid-fall. The reviewer emphasizes buckling and secondary breakup of smaller fragments. This is an edited comparison without matched inputs.
- 9:24–10:08 • [Daylight](official_clips/review/sheet_02.jpg) and [night](official_clips/review/sheet_03.jpg) angles show a waterfront tower near a crane, projectile tracking, local holes, tilting stories and expanding dust. The presenter describes comparing frames to demolition footage. No time-of-day control is established.
- 10:08–10:30 • [Hotel](official_clips/review/sheet_04.jpg). The live view shows prior damage, flames and rubble at street level. An editorial replay follows a projectile and cuts to a wide street view as the hotel falls. The return to first person shows large broken wall sections and a rubble mound. The replay label does not establish an automatic camera trigger.
- 10:30–10:46 • [Tower](official_clips/review/sheet_05.jpg). The presenter proposes throwing a vehicle. The [short sequence](official_clips/truck.jpg) cuts from a tool picker to a parcel truck beside an already damaged tower. It does not clearly establish a throw or its effect. [Closer sampling](official_clips/collapse.jpg) shows the damaged floors folding. Large sign panels and slabs break apart and settle near the truck. The final portal-driving cut at ~10:46 is unattributed and excluded.

**Review-specific UI.** The [bottom strip](official_clips/controls.jpg) shows 1 Rocket, Z Sling, Q Tools, K Blast, U Money train, J Chopper, L Tower and H Help. The [expanded picker at 10:31](official_clips/tools.jpg) lists 1 Rocket, 2 Cutter (highlighted), 3 Torch, 4 Vortex, 5 Charge, 6 Build, 7 Strike, 8 Sledge, 9 Cannon and Z Sling. These labels differ from X. The clips do not demonstrate every tool.

## Audio evidence

Both WAVs contain unnormalized 48 kHz stereo 16-bit PCM. FFmpeg volumedetect, EBU R128 with true peak, astats and silencedetect ran on the decoded WAVs.

| Source | Integrated | Range | Mean | Sample peak | True peak |
|---|---:|---:|---:|---:|---:|
| X [WAV](official_clips/showcase/audio.wav) · [log](official_clips/showcase/audio.log) | −41.5 LUFS | 9.4 LU | −46.2 dB | −26.8 dBFS | −26.7 dBTP |
| YouTube [WAV](official_clips/review/audio.wav) · [log](official_clips/review/audio.log) | −15.5 LUFS | 6.1 LU | −18.6 dB | −2.7 dBFS | −2.7 dBTP |

Neither track reaches digital full scale or registers silence below −50 dB for 250 ms or longer. This does not exclude distortion earlier in the recording chain. X is unusually quiet. The 26 LU difference includes narration and music on YouTube. Use X for timing, and avoid treating either upload as a calibrated game-volume target. No subjective listening test was performed.
