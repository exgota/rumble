# Rumble V8 sound design matrix

## Audio v2

The 131 cues include 123 edited mono PCM recordings and eight synthesized interface and match tones. The [source ledger](../public/audio/sfx/CREDITS.md) lists each WAV and all of its CC0 inputs. Mono preserves the direction assigned by the game. The browser resamples the 24, 32 and 48 kHz sources to its output rate.

The first interaction starts six concurrent downloads. The six weapon signatures and combat confirmations load first. A cue that fires before decoding finishes uses its score below. Successful decoding replaces that cache entry for subsequent starts. A missing file leaves only its own fallback in use. No playback waits for the network.

| Weapon | Listen for |
| --- | --- |
| Kinetic Carbine | A short report, a second mechanical click 43 ms later and a low street tail. |
| Rocket Launcher | A deep pressure pulse under a coarse jet of exhaust. The separate blast plays at the impact site. |
| Frag Mortar | A pitched tube strike with a steel rim, then a moving whistle and a higher metallic bounce. |
| Thermal Cutter | The initial arc snaps. A continuous welder crackles until release, followed by steam on a heat lock. |
| Gravity Sling | Two close low electric tones beat against each other under load. A compressed-air release sweeps into a low thud. |
| Portal Projector | A short suction sound and a glass snap open into staggered champagne flute and glass chime harmonics. |

## What drives the mix

- **Equipment.** The client reads the active slot and remaining reload ticks. Ejection starts on a fresh timer, insertion at 47% progress and locking at 82%. A launcher timer restart repeats all three for each shell. Switching or firing cancels pending stages with the timer. Dry fire requires a fresh empty press without a shot that frame. The six draw cues follow weapon changes. Carbine reports have separate bolt and street tails. The mortar has a resonant body in the report and a distance-dependent street return. Its whistle follows the shell until the first bounce starts a ticking fuse.
- **Energy.** Cutter hitscan pulses less than nine ticks apart sustain one arc per user. A material check selects metal or mineral contact. The heat lock starts hiss and vent, and unlock gives the ready chime. The Sling layers lift and loaded strain until release. Ring placement has no separate windup event, so the charge and glass ring start together. Linked ends sustain a fifth apart. Player traversal uses the traveler's position. Projectiles use their exit position when available. The body event shares IDs across object types, so the nearer of the two openings supplies its direction.
- **City.** Removed voxels and intact hit faces identify the finish. One representative chip per sampled material per frame avoids hundreds of coincident voices. Wet street and pavement use separate recordings. After the 600 ms warning, listen for the timber snap at 521 ms, the falling mass, then ground contact. A mass over 600 kg qualifies for a heavy slam. Settlement is the simulation's available contact marker. Active hydrants sustain a jet for 144 ticks.
- **Traversal.** Each player's footfalls advance by distance, every 1.72 m walking, 2.02 m sprinting or 1.36 m on a wall. Sprint adds cloth and raises playback rate 9%. Crouching halves level. The visible voxel deck supplies the finish, with a crater depth over 8 cm switching to loose stone. Water and entry into an active jet add splash. The simulation reports landings over 6 m/s. A grounded edge after a descent over 1.6 m/s fills in soft arrivals. Slide pitch follows 0.69 + 0.035 × speed. Wind enters above 10 m/s, reaching unity at 27 m/s.
- **Traffic.** The closest moving cab controls whine and road noise. Both track speed and 3D position. A running car strikes a double rail joint every 3.6 m. Two San Francisco cable car recordings supply the bell. The Golden Gate Bridge supplies the foghorn. The quiet harbor bed carries widely spaced calls positioned over the eastern bay. Brakes use the cab's last observed position. The moving traffic, jet and portal loops release on disappearance, pause or match exit.
- **Combat.** Local damage, shield loss and critical hits have independent layers. The critical flag survives even when the hitmarker becomes a KO. At 25 HP or below a 710 ms pulse accompanies a 3.1 kHz world low-pass, leaving direct feedback legible. Recovery opens the filter. The seven KO causes share a three-note glass chime with different pitches and cause-specific accents. The picker, clock and outcome use short foreground cues.
- **Camera.** View pitch and vertical FOV decay exponentially at 18 and 12 per second. The launcher adds 1.58° and 3.4°, a slide hop adds 2.68° FOV, and local portal exit adds 4.2°. A heavy landing dips the view. A hit holds presentation for 25 ms, with 155 ms between ordinary holds and an override on KO. Simulation, input, and audio keep advancing. Damage bearing puts a warm pulse on the corresponding screen edge. Reduced motion bypasses kick, speed streaks and frame hold, and dims the pulse.

## Reading the scores

Each row is a mixer cue. The layers describe the fallback score or the primary sound for hover, pick, lock, matchFound, countdown, horn, victory and defeat. Frequencies are Hz. The value following the slash is duration in ms. An optional + offset delays a layer in ms. The × value is relative drive before saturation. A sweep moves exponentially, a band filters seeded noise, modes sum damped partials, and grains scatter short resonant fragments. Synthesized loops crossfade the join over up to 85 ms and track moving sources. The score and per-layer attack times live in `src/game/client/audio/registry.ts`.

Pitch is a uniform random deviation in cents either side of the score. Gap is the minimum interval between starts in ms. First-person and world starts have independent cooldowns. At the cue cap the oldest instance releases. Under global pressure the oldest voice at the lowest priority yields first. Higher numbers have precedence. The 32 active slots release stolen voices with a 15 ms de-click tail.

### Direction and mix

The camera supplies its position, forward and rotated up vectors to the Web Audio listener. Each placed sound uses an HRTF panner with inverse distance, a 3 m reference and rolloff of 12 / (range − 3). The gain stage only fades the last tenth of the remaining range. A separate low-pass follows 20,000 × 0.09^(distance / 260) down to 1,800 Hz. Moving sources update their position, cutoff, send and level with a 27 ms time constant.

Send is the maximum fraction sent to a 940 ms stereo convolution. Early returns arrive at 18 to 239 ms. Sources without a world position stay centered and dry. Placed sounds send nothing through 8 m, then rise linearly to the listed value by 68 m. Structure sounds start at 65% of the listed value. World compression starts at −4 dB with a 2:1 ratio, 18 ms attack and 90 ms release. Hitmarkers, shield breaks, KO confirmations and interface tones bypass world filtering, compression and reverb. A hit, headshot or shield break briefly lowers the world to 72% for 38 ms. A KO or match result lowers it to 56% for 160 ms. The final curve stays linear to 0.74 and rounds peaks toward 0.96 before master volume.

## Weapons and equipment (54)

| Cue | Layers | Level | ± cents | Gap | Cap | Priority | Range | Send |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| `rocket` | sweep 176→46/490 ×1.2 · band 255/480 ×1.2 · band 3900/95 ×1 · band 1050/760 +28 ×0.79 | 1 | 45 | 35 | 5 | 4 | 155 | 0.34 |
| `rocketBody` | band 855/170 ×0.76 · modes 285, 504.45, 883.5/170 +38 ×0.54 · band 5800/34 +38 ×0.63 | 0.49 | 65 | 55 | 3 | 3 | 25 | 0.11 |
| `rocketTail` | band 480/880 +86 ×0.84 · band 1460/550 +144 ×0.7 · band 290/790 +233 ×0.8 | 0.48 | 45 | 35 | 5 | 4 | 155 | 0.34 |
| `rocketDraw` | band 950/290 ×0.8 · 10 grains 3800/140 ×0.28 · modes 336, 974.4/115 +162 ×0.8 · band 3200/64 +162 ×0.75 | 0.43 | 65 | 55 | 3 | 3 | 25 | 0.11 |
| `shellEject` | band 2460/140 ×0.76 · modes 820, 1451.4, 2542/140 +59 ×0.54 · band 5800/34 +59 ×0.63 | 0.49 | 65 | 55 | 3 | 3 | 25 | 0.11 |
| `shellInsert` | sweep 370→119/164 ×1 · band 1880/195 ×0.89 · modes 238, 780, 1488/112 +118 ×0.8 | 0.58 | 65 | 55 | 3 | 3 | 25 | 0.11 |
| `shellLock` | band 1476/105 ×0.76 · modes 492, 870.84, 1525.2/105 +29 ×0.54 · band 5800/34 +29 ×0.63 | 0.49 | 65 | 55 | 3 | 3 | 25 | 0.11 |
| `dryFire` | band 3780/65 ×0.76 · modes 1260, 2230.2, 3906/65 +18 ×0.54 · band 5800/34 +18 ×0.63 | 0.49 | 65 | 55 | 3 | 3 | 25 | 0.11 |
| `carbine` | sweep 330→96/139 ×1 · band 970/141 ×1 · band 4700/63 ×1.12 · band 230/210 +6 ×0.88 | 0.8 | 45 | 35 | 5 | 4 | 155 | 0.34 |
| `bolt` | band 2115/86 ×0.76 · modes 705, 1247.85, 2185.5/86 +42 ×0.54 · band 5800/34 +42 ×0.63 | 0.49 | 65 | 55 | 3 | 3 | 25 | 0.11 |
| `carbineTail` | band 1700/310 +55 ×0.8 · band 560/442 +103 ×0.89 · band 735/240 +168 ×0.5 | 0.36 | 45 | 35 | 5 | 4 | 155 | 0.34 |
| `carbineDraw` | band 950/290 ×0.8 · 10 grains 3800/140 ×0.28 · modes 745, 2160.5/115 +98 ×0.8 · band 3200/64 +98 ×0.75 | 0.43 | 65 | 55 | 3 | 3 | 25 | 0.11 |
| `magazineEject` | band 2040/182 ×0.76 · modes 680, 1203.6, 2108/182 +91 ×0.54 · band 5800/34 +91 ×0.63 | 0.49 | 65 | 55 | 3 | 3 | 25 | 0.11 |
| `magazineInsert` | band 1107/154 ×0.76 · modes 369, 653.13, 1143.9/154 +76 ×0.54 · band 5800/34 +76 ×0.63 | 0.49 | 65 | 55 | 3 | 3 | 25 | 0.11 |
| `rack` | band 2180/180 ×1 · modes 632, 1220, 3080/122 +96 ×0.83 · band 4900/60 +98 ×0.92 | 0.58 | 65 | 55 | 3 | 3 | 25 | 0.11 |
| `cutterDraw` | band 950/290 ×0.8 · 10 grains 3800/140 ×0.28 · modes 1118, 3242.2/115 +136 ×0.8 · band 3200/64 +136 ×0.75 | 0.43 | 65 | 55 | 3 | 3 | 25 | 0.11 |
| `ignite` | sweep 153→1070/214 ×1 · band 4900/250 ×1 · 14 grains 7600/126 ×0.62 | 0.69 | 32 | 85 | 3 | 3 | 48 | 0.22 |
| `cutter` | Loop · modes 97, 194, 292, 588, 1174/860 ×0.63 · band 2600/860 ×0.79 · band 5850/860 ×0.54 | 0.31 | 32 | 30 | 2 | 3 | 48 | 0.22 |
| `metalBite` | band 6180/231 ×1 · 24 grains 8200/177 ×0.88 · modes 1860, 3104, 5460/140 ×0.42 | 0.49 | 160 | 90 | 3 | 1 | 52 | 0.21 |
| `brickBite` | 18 grains 2270/184 ×1.2 · band 687/198 ×0.87 · band 4600/187 ×0.55 | 0.45 | 160 | 90 | 3 | 1 | 52 | 0.21 |
| `overheat` | sweep 1370→117/474 ×1 · band 5840/601 ×1 · 20 grains 4480/380 ×1 | 0.73 | 32 | 85 | 3 | 3 | 48 | 0.22 |
| `steamVent` | band 2670/795 ×1 · band 7300/710 +35 ×0.7 | 0.52 | 32 | 85 | 3 | 3 | 48 | 0.22 |
| `cutterReady` | modes 891, 1773, 2420/241 ×1 · modes 1336, 2672/299 +80 ×0.8 · band 5320/49 ×0.43 | 0.46 | 18 | 45 | 3 | 5 | local | 0 |
| `portalDraw` | band 950/290 ×0.8 · 10 grains 3800/140 ×0.28 · modes 1395, 4045.5/115 +148 ×0.8 · band 3200/64 +148 ×0.75 | 0.43 | 65 | 55 | 3 | 3 | 25 | 0.11 |
| `charge` | sweep 182→864/180 ×0.88 · band 1500/190 ×0.72 | 0.49 | 32 | 85 | 3 | 3 | 48 | 0.22 |
| `portalRing` | sweep 981→88/380 +61 ×1 · modes 332, 664, 995/480 +62 ×0.71 · band 1940/249 +65 ×0.75 | 0.69 | 45 | 35 | 5 | 4 | 155 | 0.34 |
| `reject` | sweep 650→80/260 ×1 · 18 grains 4550/272 ×1 · band 1750/194 ×0.75 | 0.53 | 32 | 85 | 3 | 3 | 48 | 0.22 |
| `openA` | sweep 125→440/518 ×0.75 · modes 440, 659, 881/901 +95 ×0.75 · band 2390/477 ×0.78 | 0.74 | 32 | 85 | 3 | 3 | 48 | 0.22 |
| `openB` | sweep 885→330/586 ×0.75 · modes 330, 494, 661/903 +95 ×0.8 · band 1170/524 ×0.72 | 0.74 | 32 | 85 | 3 | 3 | 48 | 0.22 |
| `portalHum` | Loop · modes 110, 111.2, 221, 331/1470 ×0.58 · band 1160/1470 ×0.63 | 0.21 | 32 | 30 | 2 | 3 | 48 | 0.22 |
| `traversal` | band 830/559 ×1 · sweep 1370→56/552 ×1.1 · band 3280/332 +88 ×0.84 · sweep 75→663/379 +137 ×0.55 | 0.91 | 32 | 85 | 3 | 3 | 48 | 0.22 |
| `portalSnap` | sweep 861→68/181 ×1 · band 1800/105 ×1 · modes 675, 2025/271 ×0.58 | 0.57 | 32 | 85 | 3 | 3 | 48 | 0.22 |
| `slingDraw` | band 950/290 ×0.8 · 10 grains 3800/140 ×0.28 · modes 224, 649.6/115 +126 ×0.8 · band 3200/64 +126 ×0.75 | 0.43 | 65 | 55 | 3 | 3 | 25 | 0.11 |
| `slingHum` | Loop · modes 64, 127, 194, 381/1030 ×1 · band 409/1030 ×0.53 | 0.23 | 32 | 30 | 2 | 3 | 48 | 0.22 |
| `grab` | sweep 610→92/313 ×1 · modes 211, 422, 855/291 +55 ×0.68 · band 1880/155 ×1 | 0.68 | 32 | 85 | 3 | 3 | 48 | 0.22 |
| `strain` | Loop · modes 84, 89, 171, 259, 512/913 ×0.68 · band 930/913 ×0.66 | 0.24 | 32 | 30 | 2 | 3 | 48 | 0.22 |
| `gravSling` | sweep 304→49/388 ×1 · band 362/508 ×1.15 · sweep 147→770/321 ×0.72 · band 2090/186 ×0.67 | 0.86 | 45 | 35 | 5 | 4 | 155 | 0.34 |
| `slingDrop` | sweep 340→61/236 ×1 · band 730/215 ×0.64 | 0.52 | 32 | 85 | 3 | 3 | 48 | 0.22 |
| `mortarDraw` | band 950/290 ×0.8 · 10 grains 3800/140 ×0.28 · modes 405, 1174.5/115 +183 ×0.8 · band 3200/64 +183 ×0.75 | 0.43 | 65 | 55 | 3 | 3 | 25 | 0.11 |
| `mortar` | sweep 220→55/339 ×1.25 · modes 175, 345, 917/426 ×0.76 · band 644/252 ×1 · band 2570/119 ×0.79 | 0.96 | 45 | 35 | 5 | 4 | 155 | 0.34 |
| `mortarEject` | band 1164/210 ×0.76 · modes 388, 686.76, 1202.8/210 +124 ×0.54 · band 5800/34 +124 ×0.63 | 0.49 | 65 | 55 | 3 | 3 | 25 | 0.11 |
| `mortarInsert` | band 882/266 ×0.76 · modes 294, 520.38, 911.4/266 +105 ×0.54 · band 5800/34 +105 ×0.63 | 0.49 | 65 | 55 | 3 | 3 | 25 | 0.11 |
| `mortarLock` | band 1725/157 ×0.76 · modes 575, 1017.75, 1782.5/157 +55 ×0.54 · band 5800/34 +55 ×0.63 | 0.49 | 65 | 55 | 3 | 3 | 25 | 0.11 |
| `whistle` | Loop · modes 1130, 1141, 2268/677 ×0.55 · band 1740/677 ×0.91 | 0.32 | 32 | 30 | 2 | 3 | 48 | 0.22 |
| `bounce` | modes 792, 1306, 2289, 3210/378 ×1 · band 3450/102 ×1.1 · sweep 341→111/126 ×1 | 0.64 | 32 | 85 | 3 | 3 | 48 | 0.22 |
| `fuse` | band 4320/58 ×1 · modes 1680, 3370/124 ×0.83 | 0.52 | 32 | 85 | 3 | 3 | 48 | 0.22 |
| `mortarBlast` | 38 grains 4570/467 ×1.14 · band 1250/502 ×1 · sweep 175→52/611 ×1 | 0.75 | 95 | 65 | 4 | 4 | 260 | 0.39 |
| `c4Throw` | band 550/334 ×1 · band 2500/195 ×0.66 · modes 308, 710/112 ×0.55 | 0.56 | 65 | 55 | 3 | 3 | 25 | 0.11 |
| `stick` | sweep 324→106/194 ×1 · 29 grains 3900/156 ×0.99 · modes 406, 1190/167 +48 ×0.57 | 0.63 | 32 | 85 | 3 | 3 | 48 | 0.22 |
| `armed` | modes 1430, 2860, 4282/135 ×1 · band 5430/58 ×0.6 · modes 1870, 3741/153 +94 ×0.79 | 0.51 | 32 | 85 | 3 | 3 | 48 | 0.22 |
| `detonator` | band 2985/78 ×0.76 · modes 995, 1761.15, 3084.5/78 +32 ×0.54 · band 5800/34 +32 ×0.63 | 0.49 | 65 | 55 | 3 | 3 | 25 | 0.11 |
| `detonate` | sweep 126→33/899 +31 ×1.27 · band 266/674 +37 ×1 · band 3360/143 +30 ×1 · 24 grains 1790/398 +91 ×0.72 | 0.88 | 95 | 65 | 4 | 4 | 260 | 0.39 |
| `defuse` | sweep 1390→280/204 ×1 · 9 grains 5410/141 ×1 | 0.47 | 32 | 85 | 3 | 3 | 48 | 0.22 |
| `recharged` | modes 645, 1290/188 ×1 · band 2060/62 ×0.7 · modes 966, 1936/246 +82 ×0.64 | 0.42 | 18 | 45 | 3 | 5 | local | 0 |

## Destruction and materials (18)

| Cue | Layers | Level | ± cents | Gap | Cap | Priority | Range | Send |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| `blastNear` | sweep 159→37/1040 ×1.38 · band 119/1150 ×1.22 · band 820/636 ×1.07 · band 4390/147 ×1 · 33 grains 2350/541 +65 ×0.71 | 1.12 | 95 | 65 | 4 | 4 | 260 | 0.39 |
| `blastMiddle` | band 1140/380 ×1 · band 165/995 ×1.17 · sweep 136→46/893 ×1 · band 780/840 +157 ×0.83 · band 422/940 +298 ×0.67 | 1.04 | 95 | 65 | 4 | 4 | 260 | 0.39 |
| `blastFar` | band 97/2150 ×1.24 · band 376/1540 +43 ×0.92 · band 137/1780 +417 ×0.88 | 1.1 | 95 | 65 | 4 | 4 | 260 | 0.39 |
| `breach` | band 670/250 ×1 · 12 grains 2420/255 ×1 · sweep 243→71/227 ×1 | 0.63 | 160 | 90 | 3 | 1 | 52 | 0.21 |
| `crater` | band 212/603 ×1 · 29 grains 1330/583 ×0.82 · band 749/481 +113 ×0.48 | 0.59 | 160 | 90 | 3 | 1 | 52 | 0.21 |
| `brick` | modes 387, 578, 979/139 ×0.71 · band 1090/248 ×1 · 13 grains 2860/322 ×0.84 | 0.57 | 160 | 90 | 3 | 1 | 52 | 0.21 |
| `wood` | modes 184, 479, 916/226 ×1 · band 1880/107 ×1 · 15 grains 3650/215 ×0.81 | 0.59 | 160 | 90 | 3 | 1 | 52 | 0.21 |
| `glass` | modes 1730, 2781, 3589, 6280/544 ×0.79 · 55 grains 6700/697 ×1.14 · modes 2469, 4511, 7020/359 +144 ×0.74 | 0.56 | 160 | 90 | 3 | 1 | 52 | 0.21 |
| `steel` | modes 582, 933, 1571, 2811, 5010/617 ×1 · band 4870/105 ×1 · band 810/189 ×0.74 | 0.56 | 160 | 90 | 3 | 1 | 52 | 0.21 |
| `stone` | band 597/261 ×1 · sweep 230→93/189 ×1 · 16 grains 2040/291 ×0.82 | 0.56 | 160 | 90 | 3 | 1 | 52 | 0.21 |
| `asphalt` | band 372/236 ×1 · 17 grains 3220/288 ×1 · band 5940/308 ×0.72 | 0.47 | 160 | 90 | 3 | 1 | 52 | 0.21 |
| `warning` | sweep 137→59/600 ×0.97 · band 217/600 ×1 · sweep 303→568/433 +45 ×0.48 · 17 grains 2010/433 +54 ×0.74 · band 3580/79 +521 ×1 | 0.85 | 55 | 240 | 2 | 3 | 130 | 0.36 |
| `collapse` | band 133/1620 ×1.33 · 85 grains 930/1310 ×1.16 · band 487/1076 ×1 · sweep 89→34/1233 ×1 | 0.68 | 55 | 240 | 2 | 3 | 130 | 0.36 |
| `falling` | band 230/904 ×1 · band 850/850 ×0.67 · sweep 190→77/844 ×0.56 | 0.6 | 55 | 240 | 2 | 3 | 130 | 0.36 |
| `slam` | sweep 126→36/811 ×1.36 · band 152/878 ×1.23 · band 573/423 ×1 · 33 grains 1755/531 ×0.92 | 0.78 | 55 | 240 | 2 | 3 | 130 | 0.36 |
| `settle` | 49 grains 719/1121 ×0.89 · 36 grains 2440/976 ×0.79 · band 384/998 ×0.77 | 0.52 | 160 | 90 | 3 | 1 | 52 | 0.21 |
| `hydrant` | modes 429, 1052, 2189/427 ×1 · band 2840/687 ×1 · sweep 216→67/413 ×1 · 20 grains 5280/488 ×1 | 0.78 | 55 | 240 | 2 | 3 | 130 | 0.36 |
| `geyser` | Loop · band 1540/1587 ×1 · band 5200/1587 ×0.85 · band 230/1587 ×0.44 | 0.42 | 55 | 30 | 2 | 2 | 95 | 0.26 |

## Movement and traversal (25)

| Cue | Layers | Level | ± cents | Gap | Cap | Priority | Range | Send |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| `stepAsphalt` | sweep 178.5→85/135 ×0.83 · band 1210/110 +8 ×0.88 · band 1815/93 +61 ×0.47 · 7 grains 3560/157 ×0.46 | 0.48 | 125 | 75 | 3 | 2 | 32 | 0.12 |
| `stepStone` | sweep 224.7→107/135 ×0.83 · band 1840/110 +8 ×0.88 · band 2760/93 +61 ×0.47 · modes 324, 811/139 ×0.46 | 0.48 | 125 | 75 | 3 | 2 | 32 | 0.12 |
| `stepWood` | sweep 268.8→128/135 ×0.83 · band 798/110 +8 ×0.88 · band 1197/93 +61 ×0.47 · modes 172, 459, 808/234 ×0.81 | 0.48 | 125 | 75 | 3 | 2 | 32 | 0.12 |
| `stepMetal` | sweep 207.9→99/135 ×0.83 · band 2770/110 +8 ×0.88 · band 4155/93 +61 ×0.47 · modes 471, 823, 1630/335 ×0.69 | 0.48 | 125 | 75 | 3 | 2 | 32 | 0.12 |
| `stepRubble` | sweep 161.7→77/135 ×0.83 · band 1342/110 +8 ×0.88 · band 2013/93 +61 ×0.47 · 21 grains 1940/211 ×0.95 | 0.48 | 125 | 75 | 3 | 2 | 32 | 0.12 |
| `splash` | sweep 201.6→96/135 ×0.83 · band 2103/110 +8 ×0.88 · band 3154.5/93 +61 ×0.47 · 32 grains 4750/277 ×0.91 | 0.48 | 125 | 75 | 3 | 2 | 32 | 0.12 |
| `sprint` | band 612/186 ×1 · 7 grains 3740/142 ×0.69 | 0.32 | 125 | 75 | 3 | 2 | 32 | 0.12 |
| `jump` | sweep 117→201/263 ×0.79 · band 625/269 ×0.9 · band 1510/226 ×0.66 · 8 grains 4400/144 ×0.49 | 0.45 | 60 | 90 | 2 | 3 | 45 | 0.18 |
| `landSoft` | sweep 153→72/211 ×1 · band 680/215 ×1 · band 2120/155 +44 ×0.49 | 0.51 | 125 | 75 | 3 | 2 | 32 | 0.12 |
| `landHeavy` | sweep 190→41/398 ×1.17 · band 260/352 ×1 · band 1770/154 ×1 · 13 grains 2870/290 ×0.73 | 0.84 | 60 | 90 | 2 | 3 | 45 | 0.18 |
| `slide` | band 1510/273 ×1 · sweep 264→76/212 ×1 · 17 grains 4540/240 ×0.79 | 0.56 | 60 | 90 | 2 | 3 | 45 | 0.18 |
| `slideAsphalt` | Loop · band 640/723 ×1 · band 3140/723 ×0.76 · 64 grains 4750/723 ×0.47 | 0.33 | 60 | 30 | 2 | 3 | 45 | 0.18 |
| `slideWood` | Loop · band 392/775 ×1 · band 1820/775 ×0.78 · modes 143, 378/775 ×0.34 | 0.34 | 60 | 30 | 2 | 3 | 45 | 0.18 |
| `slideStone` | Loop · band 966/728 ×1 · 72 grains 2750/728 ×0.63 · band 4870/728 ×0.51 | 0.33 | 60 | 30 | 2 | 3 | 45 | 0.18 |
| `slideHop` | sweep 97→327/270 ×1 · band 970/424 ×1 · band 2920/158 ×1 | 0.63 | 60 | 90 | 2 | 3 | 45 | 0.18 |
| `wallrun` | sweep 239.4→114/135 ×0.83 · band 2380/110 +8 ×0.88 · band 3570/93 +61 ×0.47 · band 692/135 +28 ×0.87 | 0.48 | 125 | 75 | 3 | 2 | 32 | 0.12 |
| `wallKick` | sweep 286→61/284 ×1 · band 926/193 ×1 · 13 grains 3230/177 ×1 | 0.71 | 60 | 90 | 2 | 3 | 45 | 0.18 |
| `mantle` | band 1080/232 ×1 · band 490/289 +137 ×1 · 11 grains 2840/318 ×1 | 0.46 | 60 | 90 | 2 | 3 | 45 | 0.18 |
| `lurch` | band 1370/225 ×1 · band 520/248 ×0.78 | 0.39 | 60 | 90 | 2 | 3 | 45 | 0.18 |
| `grappleLaunch` | sweep 2320→580/342 ×1 · band 3650/220 ×1 · band 620/164 ×1 | 0.64 | 60 | 90 | 2 | 3 | 45 | 0.18 |
| `anchor` | modes 706, 1143, 1950, 3259/391 +61 ×1 · band 3900/110 +59 ×1 | 0.77 | 60 | 90 | 2 | 3 | 45 | 0.18 |
| `reel` | Loop · band 2860/739 ×0.94 · modes 294, 587, 1182/739 ×0.49 · 54 grains 3460/739 ×0.65 | 0.32 | 60 | 30 | 2 | 3 | 45 | 0.18 |
| `release` | sweep 1300→230/170 ×1 · band 4470/116 ×1 · modes 871, 2430/181 +32 ×0.51 | 0.59 | 60 | 90 | 2 | 3 | 45 | 0.18 |
| `wind` | Loop · band 183/1311 ×1 · band 931/1311 ×0.57 · band 3830/1311 ×0.28 | 0.44 | 60 | 30 | 2 | 3 | 45 | 0.18 |
| `dunk` | band 330/921 ×1 · band 2740/679 ×1 · 51 grains 5080/765 ×0.95 · sweep 269→55/677 ×1 | 0.83 | 60 | 90 | 2 | 3 | 45 | 0.18 |

## Vehicles and harbor (13)

| Cue | Layers | Level | ± cents | Gap | Cap | Priority | Range | Send |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| `motor` | Loop · modes 142, 284, 571, 1135/1243 ×0.57 · band 713/1243 ×0.46 | 0.23 | 55 | 30 | 2 | 2 | 95 | 0.26 |
| `tires` | Loop · band 473/1377 ×1 · band 3200/1377 ×0.84 · band 6100/1377 ×0.51 | 0.28 | 55 | 30 | 2 | 2 | 95 | 0.26 |
| `brake` | sweep 1630→673/659 ×0.67 · band 1330/684 ×1 · band 5050/448 ×0.71 | 0.59 | 55 | 210 | 2 | 2 | 95 | 0.26 |
| `dent` | modes 933, 1862, 3061, 5470/316 ×1 · band 3140/96 ×1 · sweep 451→174/121 ×1 | 0.57 | 160 | 90 | 3 | 1 | 52 | 0.21 |
| `wreck` | sweep 180→47/572 ×1 · modes 227, 561, 1186/557 ×0.64 · 47 grains 3140/701 ×1 · band 607/604 ×1 | 0.88 | 55 | 210 | 2 | 2 | 95 | 0.26 |
| `railClatter` | modes 251, 588, 1261/241 ×1 · band 1730/144 ×1 · modes 266, 602, 1280/228 +115 ×0.83 · band 1910/151 +117 ×0.8 | 0.53 | 55 | 210 | 2 | 2 | 95 | 0.26 |
| `cableBell` | modes 760, 1216, 2074, 761.6, 3651/1967 ×1 · band 4730/111 ×0.86 · modes 380, 1522/849 +13 ×0.5 | 0.67 | 55 | 210 | 2 | 2 | 95 | 0.26 |
| `derail` | sweep 1940→544/1035 ×0.7 · band 2910/955 ×1 · modes 338, 836, 1640/681 +234 ×0.72 | 0.82 | 55 | 210 | 2 | 2 | 95 | 0.26 |
| `railCrash` | sweep 133→34/775 +196 ×1.2 · band 497/880 +203 ×1 · 67 grains 1610/1031 +161 ×1 · modes 207, 516, 1399/816 +219 ×0.79 | 0.97 | 55 | 240 | 2 | 3 | 130 | 0.36 |
| `hoodThump` | sweep 313→72/301 ×1 · band 676/155 ×1 · modes 178, 475/316 ×0.7 | 0.62 | 55 | 210 | 2 | 2 | 95 | 0.26 |
| `foghorn` | modes 107, 108, 214, 322, 427/2510 ×0.83 · band 337/2230 ×0.54 | 0.39 | 20 | 500 | 1 | 1 | 260 | 0.3 |
| `gull` | sweep 654→1332/378 ×0.7 · sweep 1332→815/589 +199 ×0.72 · band 2630/558 ×0.46 | 0.34 | 20 | 500 | 1 | 1 | 260 | 0.3 |
| `breeze` | Loop · band 236/2188 ×1 · band 1080/2188 ×0.7 · band 4560/2188 ×0.31 | 0.12 | 20 | 30 | 2 | 1 | 260 | 0.3 |

## Combat feedback and interface (21)

| Cue | Layers | Level | ± cents | Gap | Cap | Priority | Range | Send |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| `hit` | band 4630/94 ×1 · modes 1290, 2583, 4120/117 ×0.81 · sweep 624→242/82 ×1 | 0.83 | 18 | 45 | 3 | 5 | local | 0 |
| `headshot` | modes 1460, 2918, 4380, 7290/261 ×1 · 16 grains 6110/150 ×1 · band 1780/125 ×1 · sweep 374→92/159 ×1 | 0.77 | 18 | 45 | 3 | 5 | local | 0 |
| `shieldBreak` | sweep 1720→181/299 ×1 · 33 grains 6700/414 ×1 · modes 1311, 2223, 4120/377 ×0.91 | 0.87 | 18 | 45 | 3 | 5 | local | 0 |
| `recharge` | sweep 241→776/716 ×0.76 · band 1910/687 ×0.73 · modes 776, 1552/463 +391 ×0.54 | 0.44 | 18 | 45 | 3 | 5 | local | 0 |
| `heartbeat` | sweep 105→43/324 ×1 · band 133/278 ×0.74 · sweep 91→49/293 +158 ×0.79 · band 181/223 +154 ×0.61 | 0.64 | 18 | 45 | 3 | 5 | local | 0 |
| `damage` | sweep 193→53/343 ×1 · band 474/298 ×1 · band 2100/112 ×0.61 | 0.75 | 18 | 45 | 3 | 5 | local | 0 |
| `elimination` | sweep 228→38/780 ×1.15 · band 490/265 ×0.8 · modes 587, 881, 1174/465 ×1 · band 2480/131 ×1 · modes 294, 441, 588/570 +170 ×0.47 | 0.85 | 0 | 360 | 1 | 6 | local | 0 |
| `airshot` | sweep 297→38/780 ×1.15 · band 490/265 ×0.8 · sweep 324→1481/464 ×1 · modes 988, 1481, 1976/583 +85 ×0.71 · modes 494, 741, 988/570 +170 ×0.47 | 0.85 | 0 | 360 | 1 | 6 | local | 0 |
| `wallSlam` | sweep 173→38/780 ×1.15 · band 490/265 ×0.8 · band 245/417 ×1 · 19 grains 1560/320 ×1 · modes 220, 330, 440/570 +170 ×0.47 | 0.85 | 0 | 360 | 1 | 6 | local | 0 |
| `bayDunk` | sweep 271→38/780 ×1.15 · band 490/265 ×0.8 · sweep 893→124/418 ×1 · 32 grains 3420/540 ×1 · modes 196, 294, 392/570 +170 ×0.47 | 0.85 | 0 | 360 | 1 | 6 | local | 0 |
| `cabCrush` | sweep 151→38/780 ×1.15 · band 490/265 ×0.8 · modes 377, 997, 2030/459 ×1 · band 1520/366 ×1 · modes 247, 370.5, 494/570 +170 ×0.47 | 0.85 | 0 | 360 | 1 | 6 | local | 0 |
| `facadeCrush` | sweep 131→38/780 ×1.15 · band 490/265 ×0.8 · 48 grains 1100/612 ×1 · band 228/667 ×1 · modes 147, 220.5, 294/570 +170 ×0.47 | 0.85 | 0 | 360 | 1 | 6 | local | 0 |
| `cableCrush` | sweep 198→38/780 ×1.15 · band 490/265 ×0.8 · modes 760, 1216, 2074/661 ×1 · 24 grains 2310/433 ×1 · modes 380, 570, 760/570 +170 ×0.47 | 0.85 | 0 | 360 | 1 | 6 | local | 0 |
| `hover` | band 3370/84 ×1 · modes 831, 1659/108 ×0.66 | 0.4 | 12 | 65 | 2 | 5 | local | 0 |
| `pick` | band 2600/108 ×1 · modes 631, 946, 1262/198 ×1 · sweep 311→140/81 ×1 | 0.45 | 12 | 65 | 2 | 5 | local | 0 |
| `lock` | modes 392, 588, 784/349 ×1 · modes 784, 1176/254 +79 ×0.81 · band 3470/74 ×1 · sweep 289→86/194 ×1 | 0.63 | 12 | 65 | 2 | 5 | local | 0 |
| `matchFound` | sweep 214→553/354 ×1 · modes 553, 831, 1106/540 +104 ×0.78 · band 1700/213 ×0.72 | 0.6 | 12 | 65 | 2 | 5 | local | 0 |
| `countdown` | modes 702, 1405/249 ×1 · band 3650/103 ×1 · sweep 242→105/123 ×1 | 0.61 | 12 | 65 | 2 | 5 | local | 0 |
| `horn` | modes 196, 293, 392, 589/927 ×0.88 · band 975/363 ×1 · sweep 211→69/440 ×1 | 0.78 | 0 | 360 | 1 | 6 | local | 0 |
| `victory` | sweep 155→52/647 ×1 · band 871/448 ×1 · modes 294, 440, 587/744 ×1 · modes 440, 659, 881/713 +141 ×0.84 · modes 587, 881, 1174/881 +291 ×0.79 | 0.83 | 0 | 360 | 1 | 6 | local | 0 |
| `defeat` | sweep 264→41/874 ×1 · band 674/647 ×1 · modes 311, 466, 622/650 ×1 · modes 233, 349, 466/743 +184 ×0.81 · modes 147, 220, 294/996 +363 ×0.74 | 0.75 | 0 | 360 | 1 | 6 | local | 0 |

## Listening and verification

Run `./run_slot -- npx tsc --noEmit`, `./run_slot -- npm run build` and `./run_slot -- node qa/verify_v85_audio_v2.mjs`. The verifier uses the production mixer with decoded assets. It checks every cue in isolation, a simultaneous voice overload, dry feedback during critical health, direction after a listener turn, distance and reflections. A muted Chromium solo session exercises actual game events with pointer lock stubbed.

The six 48 kHz stereo 16-bit WAVs in `artifacts/v85_audio_v2/` have no extra mastering. Use headphones with any additional spatial processing disabled. Start with 01 before reading the key. Track 02 repeats the pair straight ahead, right, behind, left and overhead. Tracks 03 through 05 isolate destruction, combat feedback and traffic. Track 06 combines traversal, all six signatures, a collapse and KO confirmations. Channel energy and distinct renders can establish that directions differ. Recognition depends on the listener and headphones.

<details>
<summary>Track 01 answer key</summary>

| Start | Weapon |
| --- | --- |
| 0.20 s | Kinetic Carbine |
| 1.76 s | Rocket Launcher |
| 3.60 s | Frag Mortar |
| 5.62 s | Thermal Cutter |
| 8.50 s | Gravity Sling |
| 10.80 s | Portal Projector |

</details>
