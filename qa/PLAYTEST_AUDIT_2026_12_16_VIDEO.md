# Rumble playtest audit | 16 December 2026

**Fix the collapse stall first.** In two runs the game went from roughly 17 ms between frames to 143–148 ms after damage at Bell Hall. In the instrumented run, checking whether freshly broken pieces still overlapped anything cost 2.77 of 3.13 seconds spent advancing the simulation after firing stopped. Start there before changing movement speed or lowering graphics defaults.

**Next fix the street boundary, the mismatch between visible ground and collision, and Solo's misleading controls.** These respectively kill a player on an ordinary road, hide the real walking surface, and tell the player to erase the sandbox when they want to reload.

## Scope and evidence

- Source recording `/Users/exgota/Movies/2026-12-16 15-21-00.mov`, OBS, 1920 × 1080, 60 fps, 12:47.38. Times are elapsed from the start of the file. The opening switches away from the game at about 00:05 and returns at 00:54. The last switch away is around 12:44.
- Reviewed the complete soundtrack in contiguous 24-second windows, the whole picture at one frame per second, and tighter sequences at up to the original 60 fps. Also measured successive-frame brightness differences across all 46,042 frame pairs. This was a sampled visual review with continuous sound, not manual inspection of every frame. I used local decodes of the original MOV, with no external media upload.
- Live checks used a fresh Vite production build of the working tree at `46da4bb2f1ae709be92e92a3a186f7e33465727d`, including the existing load-error text edit in `src/main.ts`. Used an isolated scratch copy so existing QA evidence would stay intact. Ran browser work through `./run_slot`, including Playwright Chromium, WebGPU on Apple Metal, 1600 × 900 for the custom runs, `?inspect&nolock=1&backend=webgpu`, default seed 1946. Used actual keyboard/mouse input, the game's placement hooks, controlled impacts and read-only timing wrappers. Coordinates below use survey metres from the northwest, with Y up. The recording shows High, volume 80 and sun/haze 28%. Its exact commit, backend, GPU load and input events are unavailable.
- Compared [GOAL](../GOAL.md), [design canon](../DESIGN_CANON.md), [UX and flow](../UX_AND_FLOW_SPEC.md) and [post-V7 audit](PLAYTEST_AUDIT_V7_POSTFIX.md) at `91876ba`. **New** means absent from that open list, not necessarily introduced after V7. A **spec gap** is a visible difference from a locked requirement. It can be deliberate in this build. Pending UX beats are not acceptance tests.
- **S1** stops normal play or causes an unavoidable loss on a valid-looking route. **S2** breaks an important control, route, or gameplay invariant. **S3** is a repeatable presentation or feedback defect. **S4** is localized polish. Timestamps on live-only findings identify the related sequence, never a claim that the recording proves them.

## Confirmed defects, in repair order

### 01 · S1 · New · Simulation slows to a crawl as pieces detach

**Film.** 01:19–01:25, most clearly 01:21.500–01:22.417 before the refresh. Again 10:56–11:09 during the Bell Hall attack, 11:17–11:29 at the studio, and 12:23–12:43 after the bridge and clock impacts. At 11:03–11:05 the picture makes only 5, 3 and 3 substantial changes per second. It holds for 0.50 s starting at 11:05.850. At 12:31–12:41 it changes about 2–4 times per second even after turning away. The city is still animating in slow increments. This outlasts any intended hit pause.

**Live.** From survey (75, 7, 70), apply six standard game projectile impacts about 0.8 s apart along the near Bell Hall corner, aimed from (82.4, 6.7, 74.8) through (84.65, 6.7, 74.8) in 0.45 m increments. Stop and observe. This recreates the symptom without needing the entire recording's damage history.

| Window | Frame callbacks | Median interval | Worst interval | Time in simulation | Of which overlap queries |
|---|---:|---:|---:|---:|---:|
| Undamaged, 1.8 s | 109 | 16.6 ms | 18.8 ms | 89 ms | 0 |
| Sixth impact | 7 | 160.2 ms | 212.7 ms | 981 ms | 892 ms |
| Following 3.5 s request | 15 | 148.4 ms | 589.5 ms | 3,130 ms | 2,769 ms |

The last sample contains 21 islands and 19 cascades. Rapier's world step itself consumed 217 ms in that window. Timing is inclusive, so do not sum nested columns. A separate run with fewer wrappers reached a 142.7 ms median and a 485 ms maximum after firing. These are callback intervals, not GPU p95. Video counts use mean absolute luma change above 0.45 in a downscaled gameplay crop and are only proxies for visible updates.

**Cause and fix.** `src/sim/v4/fracture.ts:1651,1692–1706` retries a scene-wide shape query per collider every eligible tick until a fresh island clears. On shot six there were 287 calls to `overlapsSolid` in 42 ticks. `src/game/client/game_client.ts:987–1001` clamps time to 100 ms, so `src/sim/v4/simulation.ts:765–798` can run six costly ticks per draw while discarding wall time above the clamp. That explains both stutter and apparent slow movement. First cache the last blocking collider pair and test it directly while it remains valid. When it separates, gather nearby candidates once for the island's bounds and do exact tests only against them. Invalidate on removal, motion or geometry change. Retain the existing collision activation rule, fixed tick and deterministic ordering. Re-run the same sequence, compare query cost, tick progress, sleep and replay hashes. Do not simply enable colliders while pieces interpenetrate.

### 02 · S1 · New · A paved road drops the player under the map

**Film.** 06:51–06:56. At 06:52.8 the player moves past the bollards toward parked cars. By 06:53.13 the yellow lane marking is overhead, with water below and the building shells visible from behind. The KO follows by 06:53.47. The player revisits the perimeter at 07:05–07:20. The specific compass edge in the movie is inferred.

**Live.** Walk outward with W for 1.85 s from (x,z) = (120,2), (72,177) and (2,75). All three give BAY DUNK. North and south end at z = −4.18 and 183.39, feet at y = −2.29. West ends at x = −4.04, **still at y = 14.2**. The last death requires no fall or water.

**Cause and fix.** `src/game/city/exchange_scenery.ts:8–76` draws cross streets, cars and façades as scenery. `src/voxel/city_survey.ts:5–16` marks all land beyond the north/south edges as water. `src/sim/v4/simulation.ts:1138–1142` also maps every out-of-bounds loss to a bay KO. Give the visible street one playable footprint shared by terrain, rendering and movement. Either support the street to its far kerb or put continuous, visible solid barriers at the actual edge. Keep genuine waterfront ring-outs. Test walking, sliding, grappling and knockback on each edge. V7 SE D01–03 addressed façade seams, not traversability. The integrity check at `simulation.ts:1189` exempts water, so a clean counter alone misses this.

### 03 · S2 · New · Road craters expose a void above an invisible floor

**Film.** 05:34–06:12, particularly 05:37–05:42, 05:46.3 and 05:51–06:01. Dark openings and distant blue-green patches appear between pavement remnants. At 12:14–12:18, especially 12:16.9–12:17.4, breaching the tunnel end reveals a distant horizontal line under the city. These are inland locations. The opening in the pier at 08:59–09:00 is over actual water.

**Live.** Near (71.7,61.3), the first blast left a single cell at row 42, top y = 4.60, while gameplay ground was y = 3.83. After a second impact, 91 affected columns had no cells at all between rows 0 and 47, yet the deepest sample still returned ground at y = 3.38. A third returned y = 2.43. The opening is real visually. The probe does not support a claim that a player can fall through the crater. The exact basement breach was not replayed.

**Cause and fix.** `src/voxel/city_streets.ts:72–86` normally lays only four 20 cm courses. `src/sim/v4/voxel_field.ts:871–917` permits 3.2 m cuts. `src/game/city/shared_voxel_store.ts:187–205,630–645` protects the last cell during excavation, but lowering the analytic surface exposes that cell to ordinary carving on the next hit. Generate the visible floor and exposed side faces from the same final, quantized crater depth used by collision. A sparse backing layer at the maximum dig depth is sufficient where there is solid earth. Seal the outside of the tunnel cut in `src/voxel/city_studio.ts:103–131` without filling B1, under-pier water or legitimate openings. One flat sheet under the entire map would hide the symptom and leave the height error.

### 04 · S2 · New · Shop entrances show steps that the player cannot walk back up

**Film.** 02:55–03:07 at the striped CAFE, especially 02:58.5 where a tread tapers into the pavement. 07:42–07:49 at MARKET, with the sunken cut visible from both sides. 10:27–10:31 at the uphill doorway. At 03:24–03:28 the player also questions a Victorian porch, then accepts it. That particular porch is not a confirmed collision failure.

**Live.** At the west MARKET door of lot 25, walk east along z = 40.4 from x = 132.1, then reverse. Entry succeeds, but walking back stops at x = 134.001. At x = 133.5 the visible landing is y = 4.4 and analytic ground is 5.05. The same test on lot 15 at z = 54.4 sticks at x = 8.001 on exit, with a 0.80 m discrepancy. Lot 16's west entrance stopped entry at x = 25.50. These are independent examples of the recorded construction pattern, not a claim that every shot was at the same door.

**Cause and fix.** `src/voxel/city_blocks.ts:141–162` cuts a 1.2 m landing and adds at most one uphill riser. `src/voxel/city_survey.ts:220–229` only flattens inside the parcel. The road grade exclusions in `src/voxel/city_streets.ts:32–43` and the simulation therefore miss the outside landing. Generate one stair/landing profile per doorway, including the outer pavement transition. Use it for the grade mask, solid cells and movement surface. Derive the number of risers from both jamb heights and extend the run when needed. Verify both directions without jumping against the 0.45 m step limit. This is separate from V7's SoMa alley flights, SE D10.

### 05 · S2 · New · A cabinet cuts across the studio spiral staircase

**Film.** 11:40–11:47. At 11:42.7–11:43.2 the wooden stairs terminate against a tall brown face with a grey cap. At 11:43.7–11:45.7 the cap crosses the treads and railing. The two spoken bug calls have one cause.

**Live.** Walk up the west start from (92.4,138.65), following the curve north and then east. Feet rise from y = 5.8 to 7.2 and stop at x = 94.700, z ≈ 135.5 despite continued forward movement. Ten radial probes across the flight at both 260° and 265° were all solid 0.55 m above the intended treads.

**Cause and fix.** The south opening in `src/voxel/city_streets.ts:107–130` puts a 2 × 10 m cover box at (96,139) after the spiral is built. `src/voxel/city_studio.ts:290–334` skips sections of the cabinet cladding but leaves its solid core. Clip or split the **core and cap** against the stair's full walking and headroom envelope before generating the skin. Keep sightline cover in the central well or move it off the flight. Walk the full spiral both ways and rerun the opening sightline checks. V7 cleared the studio roof. This is an interior obstruction.

### 06 · S2 · New · Solo controls tell the player to reset when trying to reload

**Film.** 00:56–01:18 and 01:59–02:00 show R RELOAD in the diagram. The Solo HUD says R RESET. The player loses the rooftop position at 05:08–05:12, resets again at 05:29–05:32 and 10:31–10:33, and calls out the contradiction at 10:46–10:48. There is another return to spawn at 12:19, with no visible keystroke.

**Live and fix.** The drawer presents R RELOAD, swaps only on 1 and 2, and blank 3–6, Shift and Ctrl. Solo actually uses all six, supports sprint and Ctrl slide, and routes R only to reset. `src/ui/v4_hud/controlsDiagram.ts:14–20` is static. Compare `src/game/client/controls.ts:115–133`, `game_client.ts:290–314,646–657` and `src/sim/v4/simulation.ts:836,891–893`. The reset itself is specified in GOAL. First drive help and HUD labels from the same mode-specific bindings and expose manual reload separately in Solo. My preference is tap R to reload and hold R with visible progress to reset, subject to updating the existing single-press reset contract. Keep the immediate reset available in the menu.

### 07 · S2 · New, live-only · Solo hot-swap refills ammunition and erases cooldown

**Film context.** 04:49–04:55 and 11:12–11:30 show switching. The video alone cannot establish the timer value.

**Live and fix.** Fire once, tap 2 then 1. In the same simulation tick, 134, the launcher changed from 2/3 with 48 ticks left to 3/3 with zero ticks left. `src/game/client/game_client.ts:306–315` calls the tooling hook `setLoadout` in `src/sim/v4/simulation.ts:561–569`, which refills both slots. Keep Solo ammunition, heat, reload and next-ready tick by tool identity and only change selection on a swap. Refill on intentional spawn/reset. Verify the wheel and Q paths too. Free hot-swapping is intended, clearing cooldown violates GOAL.

### 08 · S2 · New · The first impact can stall even before pieces accumulate

**Film.** Short interruptions at 03:19.767–03:20.100, 06:37.217–06:37.467 and 10:32.317–10:32.733 are timing leads. Only the controlled impact below isolates this cost. Do not attribute every pause or reset to remeshing.

**Live and fix.** The first Bell impact produced a 153.1 ms frame with 102.3 ms in one `syncArchitecturalDetails` call, 32.2 ms in carving, and no active islands at sample end. `src/game/client/world_effects.ts:117–134,170–178` publishes edits synchronously. `src/render/v4/renderer.ts:1022–1046,1126–1145` compares dense volume data, encodes arrivals, rebuilds affected batches and uploads them on the draw path. Carry changed brick IDs from the edit through publication. Coalesce repeated edits per frame, remesh only dirty bricks and their exposed neighbours, and use the existing worker for expensive geometry work if measurement still warrants it. Commit collision changes immediately and discard obsolete mesh results. Measure first-hit latency separately from issue 01.

### 09 · S2 · New · Close effects hide the aiming point

**Film.** A white disc covers the reticle at 01:21.5–01:22.4. At 01:23.3–01:24.3 a blank pale cube fills much of the centre. Similar bursts appear at 05:36, 05:44, 06:40, 06:47.9–06:48.4, 10:15, 10:30 and 10:51. The first occurrence is especially disruptive because the image holds. This is local central occlusion, not a full-screen blackout. The launch distance of the cars is fine.

**Cause and fix.** `src/render/v4/wgsl.ts:2112–2169,2208` and `glsl_passes.ts:1518–1566` add a high-gain flash and fireball separately from the distance-faded smoke. Cosmetic pieces from `src/game/client/world_effects.ts:138–168` can also project very large near the eye (`wgsl.ts:829–857`). Limit close flash energy by eye distance, fade only cosmetic fragments as they approach the lens, and age transient effects by presentation time across stalls. Preserve actual cover and readable distant blasts. Check reticle-area contrast frame by frame. The exact ownership of each pale cube is unverified, so classify pieces before changing them.

### 10 · S3 · New · Stationary surfaces sparkle while paused

**Film.** 01:08–01:19, 01:39–01:43 and 04:19–04:26. In successive original frames around 01:10.53, a bright irregular patch appears and disappears on the dark shelter panel over the bench, left of the cursor. In the 01:09–01:11 crop near pixel (215,560), an average 2.06% of pixels in a roughly 72 × 85 patch change by more than 18 grey levels between frames. The cursor crosses the area, but the panel flashes separately. Lobby shimmer is weaker around the distant bridge and reflective road. Roof motion makes a common cause less certain.

**Likely cause and fix.** `src/game/client/game_client.ts:637–658,840–869,987–1001` pauses local ticks but keeps advancing rendering and camera effects. `src/render/v4/renderer.ts:1491–1497` changes subpixel samples. Check specular history in `reflections.ts:174–190` and reprojection in `temporal.ts:81–130` around thin edges. The exact pass is unresolved. Compare fixed-camera captures with reflections and jitter isolated, then stabilize the offending history or resolve an overlapping face if depth changes. Reuse the last settled world image for a truly paused Solo drawer, invalidating on settings changes. That alone would leave the lobby issue open.

### 11 · S3 · New · The training dummy's shoulder floats free

**Film.** 02:48–02:54. At 02:52.6 the background is visible between the torso and the whole upper arm on screen right, even as the other shoulder nearly touches. Different views show the same separation. The later knockback at 10:36–10:43 is intentional.

**Likely cause and fix.** `src/game/client/city_presenter.ts:33–67` detaches the limbs and applies local offsets to six independent body poses. The physics shoulders are at ±0.36 m with part anchors at x = 0 (`src/sim/v4/traffic_ragdoll.ts:200–206,393–425`). The sculpt's shoulder pivots are ±0.227 m (`src/character/v4/hybridIII.ts:22–36`). The presenter adds a separate ±0.09 m offset rotated by the swinging arm. Place each visible shoulder at the torso's transformed socket and use the arm body for orientation. Check joint separation at rest, on the incline and during recovery. The picture establishes separation, not a broken Rapier joint.

### 12 · S3 · New · Solo credits an opponent who does not exist

**Film and live.** 06:53.47–06:55. The death screen says KNOCKED OUT BY RIVAL in Solo. All three live edge losses displayed the same text. M actually opens a two-slot picker, so it is not a dead key.

**Cause and fix.** `src/game/client/game_client.ts:667–682` passes cause and an optional weapon but no attribution. `src/ui/v4_hud/matchOverlays.ts:79` always writes the rival line. Pass the actual killer relationship or omit attribution for environmental and self losses. Distinguish dry out-of-bounds removal from water in the simulation. Keep this fix independent of closing the perimeter.

### 13 · S3 · New, live-only · The same graphics setting changes after reload

**Film context.** 00:00–00:04, 00:54–00:55 and 02:01 show High. The recording does not show a tier change. This finding does not explain the collapse stall.

**Live and fix.** At 1600 px wide, High started with `desktop-ultra`. Selecting Low reduced canvas width to 960 but retained `desktop-ultra`. Reloading at Low kept 960 and selected `laptop-high`. `src/game/client/game_client.ts:65–71,557–566,869–870` chooses the effects profile at construction and updates only scale and floor later. Use a single tier mapping for initial setup and changes. Apply the actual renderer profile with the dimensions, or explicitly indicate when a reload is required. Compare the same camera before and after reload.

### 14 · S3 · New, mixer-only · Full-volume peaks exceed the audio ceiling

**Film context.** 02:43–02:45, 03:51–03:58, 06:24–06:28, 10:12–10:21 and 10:56–11:09 provide visible cue opportunities. I hear speech, breathing, clicks and isolated notification-like sounds, with no distinct synchronized game mix I can confidently identify. The only one-second bins with nonzero decoded left-minus-right signal start at 00:45, 05:31 and 05:32. Mono audio can contain effects, so this does not prove a mute or identify OBS as the cause.

**Live and fix.** `qa/verify_v85_audio_v2.mjs` completed with 123 recordings decoded, seven spatial panners counted, live draw/fire/blast cues, no console or page errors, and zero native pointer-lock requests. I listened separately to the fresh collapse and match mixes. The offline unity-gain match mix peaked at 0.955 (−0.40 dBFS), spatial orbit at 0.927 (−0.66), city at 0.913 (−0.79) and collapse at 0.897 (−0.94). GOAL requires ≤ −1.0 dBFS. `src/game/client/audio/mixer.ts:80–93` permits 0.74 + 0.22 = 0.96 before master volume. Set the shaper's asymptote to at most 10^(−1/20) ≈ 0.89125 while preserving the low-level slope. Assert the target on each mix. At the recorded 80% setting this test does **not** establish clipping. Headless output was muted at the browser sink. Speaker routing and recording sync remain unverified.

## Locked flow gaps and previous tickets

- **15 · S3 · Lobby traffic and sound, 01:35–02:43.** The shot holds longer than the 35–60 s interval, without the specified foreground tram pass or the staged right-hand car. `src/game/client/game_client.ts:135–141,393–399,893–901` hides the staged car and forces the passing car invisible every draw. `src/ui/v4_shell/lobbyChoreography.ts:126–128,159–177` still schedules the pass. No ghost-pass callback is supplied. Make one system own the two cars on the current track, respect the scheduled visibility and play the existing bell after audio unlock. Do not draw duplicate traffic.
- **16 · S3 · Lobby handoff, 02:43.2–02:45.0.** The view rushes into a gold fender, then changes directly to the distant spawn. No visible stand, turn or steps. `src/ui/v4_shell/lobbyChoreography.ts:21–22,63–65,185–225` switches at 0.16 s and finishes at 0.4 s. `src/character/v4/activeRagdoll.ts:102–120` schedules the scramble later, after the actor is hidden. `game_client.ts:816–824,848–855` swaps cameras. This is an authored cut that conflicts with locked UX beat 2. If the one-take requirement stands, align the actor and camera with the actual spawn and use one shared transition timeline through the first steps. A longer timer alone cannot join two different locations.
- **Known V7 P2 SE D15 · S4 · 02:49–02:54, 03:13–03:17, 05:14–05:28, 06:29–06:31, 07:40, 09:44–09:46 and 10:48.** The CAFE/MARKET/SOMA slices stand alone because they are opening cover, not the interiors of the similarly named buildings. `src/voxel/city_streets.ts:107–129` defines the blockers and `fine_urban_cohesion.ts:255–307` dresses them. Finish the exposed ends and backs as believable freestanding kiosks or integrated seating. Preserve sightlines. The actual CAFE door is issue 04.
- **Known V7 P2 IR P2-02 · S4 · 04:08–04:30 and 07:23–07:36.** Bare deck areas remain visible. Keep grapple landings open and group functional roof details by access and drainage in `src/voxel/city_victorian.ts:74–93` and `city_blocks.ts`. No evidence here of the specific Loft 30/31 stair apertures. The sparse horizon at 05:02–05:08 and water at 09:04–09:22 do not by themselves reconfirm SE D12's isolated block or SE D13's seam.
- **Disposition of the rest of V7.** No positive match for IR P1-15/16/29, P1-27, SE D10/D12/D13, IR P2-03/04 or Combat D13. The clock warning discrepancy is a count of internal events. It cannot be read from the clock shot at 12:26–12:30. Nothing here closes those tickets. V7's verified portal, grapple-stop, local collapse and derail checks address different conditions from this audit.

## What the evidence does not establish

- **03:14–03:22, cable-car corner.** The car descends, changes pitch near the transition to level ground and bends with the rails. A live sweep of 227 route poses over survey x = 40–106, z ≤ 80 found zero sampled static intrusions in an inset car envelope. That misses fine trim, dynamic objects and the lowest 30 cm. `src/sim/v4/traffic_ragdoll.ts:267–275,702–710` uses centre height and a one-metre look-ahead, so end clearance at a grade break remains worth checking. No confirmed building penetration.
- **03:29–03:57 and 04:34–04:49.** Dark Victorian panes obscure the view, but shots do open them. The upper shell breaking quickly and the cut leaving some adjacent connections are visible. No fully isolated floating structure was established. At 10:56–11:09 and 12:23–12:30 there is local failure and falling material. The film never establishes that every load path was removed, so failure to see a whole tower fall is not proof of a support-graph bug.
- **02:08–02:37 and 02:39–02:43.** The waiting cards are private links with an explicit bot option. The public fallback ladder does not apply. No online match was played. In source, public auto-fill is scheduled at 5.8 s (`src/ui/v4_shell/lobbyShell.ts:126–166`), different from the older optional ten-second ladder. Verify product intent before changing that path.
- **05:33–05:36.** Holding G with no charge in the world displayed the arc in live play. Releasing produced throw, stick and arm events. Holding again detonated it. A short tap in the recording cannot establish a missing preview. **06:17–06:28, 06:37–06:49, 08:54–09:00, 10:12–10:21 and 10:36–10:43** show intended prop launches, chain reactions, derailment and dummy knockback. No independent failure of the delay or animation state was demonstrated.
- **11:35–11:39.** The dark linear strip at the studio opening reads like a trench. The west entrance at z = 139 remained at y = 5.2 through a live walk from x = 76 to 80.78. `src/voxel/fine_soma_studio.ts:264–268` draws a stainless sill. No collision hole there. The spiral obstruction beyond it is real.
- Timing comments at 02:08–02:11, 03:20–03:24, 07:18–07:24 and 07:39–07:42 are logged. The video cannot separate display, input, capture and simulation latency at each instant. I did not test another Mac, real pointer lock, WebGL2 parity, multiplayer, or the entire release gate. No changes to game code, workers, tests or deployment.

## Design and feel decisions

- **01:02–01:06, 01:44–01:57, 02:12–02:37.** Simplify the separate G callout. Compare a thin ink outline on the dummy and equipment with the current clean silhouette. Keep the praised boot and model. Try a short whole-car rumble instead of repeated limb twitching while waiting.
- **03:10–03:15, 04:05–04:19, 07:18–07:36, 09:40–10:07, 10:15–10:22, 12:01–12:10.** Riding trams, destructible tram bodies, a more forgiving ledge catch and a server-facing stair are feature requests. Reassess walking after issue 01 and after showing Shift in help. The current walk and sprint are 4.2 and 7.0 m/s. Preserve the well-received slide and grapple.
- **03:29–03:50, 05:02–05:08, 07:00–07:18, 07:50–08:48, 08:49–09:39, 11:35–11:42.** Prioritize transparent sightlines, believable rooms, usable shop layouts, unbranded server hardware, a deeper waterfront and rails with a recessed channel. Use specific local references for plausibility. The canon does not require a literal address-by-address replica and forbids tech-company branding.
- **04:56–05:01, 05:46–06:13, 06:30–06:48, 11:28–11:35, 12:24–12:31.** Give the gravity tool a valid-target cue, distinguish bedrock with a coarse mineral pattern, and compare the vehicle warning and breakup at normal playback speed after the stall fix. Provide a repeatable full-collapse demonstration before increasing global structural fragility.
