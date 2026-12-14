# Aftershock Master QA & Competitive Teardown Report

**Compiled:** December 13, 2026  
**Target benchmarked:** [Aftershock on Spawn](https://www.spawn.co/@mattshumer/aftershock) (`1,114 versions over 5 days` per live Spawn metadata; launched on X by [@mattshumer_](https://x.com/mattshumer_/status/2131474253505573013) and reviewed on [YouTube](https://www.youtube.com/watch?v=-pgxbOjHsNA))  
**Evidence sources:**
- X reactions, quote posts, and 5 downloaded user clips + 1 screenshot: [x_reviews_and_clips.md](x_reviews_and_clips.md) ([x_media_manifest.json](x_media_manifest.json))
- YouTube comments (380 screened across 5 videos), Reddit, Gizmodo, and 6 gameplay excerpts: [youtube_and_web_reviews.md](youtube_and_web_reviews.md) ([web_media_manifest.json](web_media_manifest.json))
- Official X showcase (56.7s) + YouTube review demo (112s) + public Spawn metadata: [official_clips_inventory.md](official_clips_inventory.md)
- Direct multimodal review (visual frame inspection + acoustic listening of extracted WAV/MP3 collapse tracks) by coordinator.

---

## 1. Executive Summary: Why Aftershock Went Viral, and Where Execution Breaks

Aftershock hooks viewers in the first 5 seconds with **instant browser access**, **wet-asphalt sunlit city readability**, **monumental set-pieces** (a collapsing hotel, an elevated money train smashing into Relay FM tower, a massive dam flood), and a **13-tool destruction toybox** (Rocket, Cutter, Torch, Vortex, Charge, Build, Strike, Sledge, Cannon, Sling, Winch, Portals, Gravity).

When real players actually play it, however, the illusion fractures across seven concrete, fixable defects confirmed by user reports, extracted gameplay frames, and direct audio listening. For **Rumble** (our custom-engine exaggerated destruction tech demo hosted 100% statically on Cloudflare `pages.dev`), beating Aftershock means preserving instant-boot spectacle while eliminating every single failure below and pushing the exaggeration, chain reactions, active ragdolls, and audio punch much further.

---

## 2. Ranked Defect Taxonomy & Rumble Counter-Requirements

### P0 — Severe Collapse Frame-Time Cliff (5 FPS laptops, lag spikes on RTX 4080 Super & iPhone 17 Pro Max)
- **Observed evidence:**
  - [@pogorskii](https://x.com/pogorskii/status/2131723350430953921) reports lag on an **RTX 4080 Super**.
  - [@KittyCrew87](https://x.com/KittyCrew87/status/2132217811627913566) reports poor performance on **iPhone 17 Pro Max**.
  - [@NotTheAverageGamerz](https://www.youtube.com/watch?v=YSTMONsqac4&t=180s) is heard saying live during `web_clips/city_collapse.mp4`: *"Oh, it's making the game lag bad though when you do that!"*
  - YouTube comments report **5 FPS** (`@Anton-e7u7g`), slowdown on an **RTX 3050 laptop** (`@FOXBATIC`), desktop lag (`@markussssss05`), and 5–10s solo lag (`@CocoLoc79375202`).
- **Root cause pattern:** Unbounded active rigid bodies, per-object draw calls during collapse, JS garbage-collection pauses, and lack of aggressive debris sleeping/pooling.
- **Rumble requirement:** Custom Rust/WASM (SIMD) simulation core with fixed 60 Hz timestep, aggressive rigid-body sleeping (`>= 85%` settled within 8s), strict gameplay-vs-cosmetic debris split (GPU-driven secondary rubble/sparks/dust), and batched/instanced rendering (`<= 150` draw calls at peak collapse, `p95 <= 16.7 ms` on GPU).

### P0 — Harsh, Comb-Filtered Stacked Collapse Audio (Plus Silent/Under-Leveled Tracks)
- **Observed evidence:**
  - Direct listening to `x_clips/pogorskii/audio.wav` and `web_clips/city_collapse.mp4`: simultaneous falling chunks trigger dozens of identical harsh metallic-crunch/static-burst collision samples with no voice-stealing, creating a piercing machine-gun-static buzz with almost no warm sub-bass weight or rolling rumble.
  - Independently called out in YouTube comments by `@davidprocha7708` and uploader `@NotTheAverageGamerz` (specifically blaming simultaneous falling debris).
  - Official X showcase audio averages `-41.5 LUFS` (unusually quiet); iPhone recording (`@KittyCrew87`) captured digital silence (`-91 dBFS`).
- **Rumble requirement:** Custom procedural WebAudio DSP mixer with velocity-gated impact pools, per-category polyphony caps + voice stealing, cooldown windows per impact band, multi-layer collapse synthesis (sub-bass thump + concrete snap + rebar groan + rolling low-pass rubble + glass cascade), and a master brickwall limiter (`peak <= -1.0 dBFS`, `mean > -42 dBFS`, dynamic range `>= 6 dB`).

### P0 — Near-Plane Explosion Blinding & Opaque Dust Washout
- **Observed evidence:**
  - Direct visual inspection of `x_clips/indigox/contact_sheet.jpg` (frame 10): an explosion sprite intersects the camera near plane and turns **100% of the laptop viewport solid flat orange**.
  - Direct visual inspection of `x_clips/pogorskii/contact_sheet.jpg` (frames 2, 3, 5, 8, 11, 15) and `official_clips/showcase/sheet_01.jpg` (frame 6): dense opaque gray-brown dust billboards blanket the entire screen mid-collapse so players cannot see the building falling or aim their next shot.
- **Rumble requirement:** Soft depth-faded particles with strict near-plane camera fadeout (`alpha -> 0` within 3–4 m of camera), capped dust opacity, high-contrast rim lighting / emissive hazard silhouettes so collapses stay crystal-clear and cinematic. Automated checker flags flat-viewport washout frames.

### P1 — Camera Under-Map Clipping Into Void
- **Observed evidence:**
  - Direct visual inspection of `x_clips/indigox/contact_sheet.jpg` (frame 8): player camera clips cleanly underneath the street plane into an empty cyan skybox void with floating building undersides visible overhead.
- **Rumble requirement:** Continuous swept sphere-cast / capsule clamp on camera + player controller against ground and structural colliders, plus a hard floor-clamp invariant (`camera_underworld_events == 0` verified in `verify_all.py`).

### P1 — Artificial Destruction Feel, Floating Overhangs & Slab Soup
- **Observed evidence:**
  - [@teortaxesTex](https://x.com/teortaxesTex/status/2131834514574131555) reports destruction feels artificial after playing; `@spaikushaNe200` and `@starsclub1999` unfavorably compare it to *Teardown* / suspect canned breaks.
  - Visual inspection of `x_clips/pogorskii/contact_sheet.jpg` (frames 2, 12, 14): masonry corners vanish while cantilevered upper overhangs hover unrealistically, and collapsed piles flatten into noisy z-fighting gray polygon soup.
- **Rumble requirement:** Real **support-graph connectivity & directional buckling** (removing left columns makes a tower lean and topple left; removing right columns makes it topple right) paired with **exaggerated hyper-real impulse scaling**, crisp bevel/rebar fracture silhouettes, distinct interior room colors/floors, and chain-reaction hazards (transformers, fuel tankers, pressurized pipes).

### P1 — Weapon-Switch Cooldown Bypass & Inconsistent Controls/HUD
- **Observed evidence:**
  - [@xrayv8](https://x.com/xrayv8/status/2132265653705068646) reports alternating slots `1` and `4` while clicking bypasses weapon cooldowns.
  - Official footage audit (`official_clips_inventory.md`) found conflicting keybind hints across versions (`V` vs. `Alt` for Grapple; `Hold X` switching meaning between free play and stunts; `Z` Sling vs. `Z` Grab car; mobile HUD covering ~40% of viewport in `@KittyCrew87`).
- **Rumble requirement:** Per-tool persistent cooldown timers stored on tool state (never reset on equip/unequip), one unified minimal HUD with crystal-clear keybinds, and instant `R` world reset with zero memory leak across repeated resets.

### P2 — Short Play Value (3–5 Min Ceiling) & Missing Living/Ragdoll Knockback Payoff
- **Observed evidence:**
  - [@MarlonEttinger](https://x.com/MarlonEttinger/status/2132288321191850487), [@NotInYourFeed](https://x.com/NotInYourFeed/status/2132260529737809978), and [@SquidHackerCity](https://x.com/SquidHackerCity/status/2132235511783686437) note 3–5 minutes of retention once the novelty fades.
  - [@iansmithusa](https://x.com/iansmithusa/status/2131687721781305575) immediately modded in **spawnable ragdoll soldiers, red explosive barrels, and drop-in skyscrapers**, proving what players instinctively crave in a destruction sandbox.
  - [@NovazTech](https://x.com/NovazTech/status/2132215962598310336) mocked low-effort filler assets (blocky billboard tree on flat lawn).
- **Rumble requirement:** Pack every square meter of one dense, replayable vertical-slice city block with exaggerated kinetic toys:
  - **Core exaggerated tools (5–6 razor-sharp toys instead of 13 half-baked ones):** Super Rocket Launcher (with rocket-jump), Structural Cutter/Breaker, **Winch Tether** (snap buildings together or yank the penthouse safe/train car), **Vortex Singularity** (suck up cars, slabs, and ragdolls, then launch them into a tower), **Sling / Gravity Throw**, and **Orbital Kinetic Strike**.
  - **Active Ragdolls with exaggerated knockback + staged get-up recovery**: crash-test/security ragdoll squads that react physically to shockwaves, flying cars, and collapsing floors (powered joint drives that go rubbery on high impulse, launch hilariously, and scramble back up).
  - **Monumental Chain-Reaction Set-Pieces**: (1) Penthouse Safe tower with structural core columns & rooftop water tower, (2) Elevated Money Train viaduct that can be blown mid-run so cars barrel into the Relay Tower, (3) Chain-reaction fuel tanker & electrical substation dominoes, (4) Instant zero-leak reset (`R`) + deterministic shareable replay URL hash.

---

## 3. What to Keep from Aftershock (Verified Wins)

1. **Instant browser launch** (zero install, zero account wall, immediate first-person action on load).
2. **High-contrast sunny daylight + wet-asphalt reflections** (makes falling structural blocks, fire, and dust pop instantly in 5-second video clips).
3. **Winch building-splitting & vehicle slinging** (`web_clips/winch_chapter.mp4`, `city_collapse.mp4`) — universally the highest-delight toys.
4. **Instant block rebuild/reset** (`@AlphaByPablo`, `@MARKULECHKAPURP`) so players can test ten ways to topple the same tower in 2 minutes.
