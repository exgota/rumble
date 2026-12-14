# RUMBLE — Official Creative Director Canon (v1.0)

**Status:** Locked by Creative Director (Dec 13, 2026)  
**Visual North Star Boards (gospel):**
- [visdev_1_sf_establishing.jpg](research/visdev/visdev_1_sf_establishing.jpg) — California Street downhill establishing shot, golden-hour sunset, uniform micro-voxel Victorians, vermilion SF Cable Car, wet steel rails, grounded industrial demolition launcher
- [visdev_2_sf_fracture_collapse.jpg](research/visdev/visdev_2_sf_fracture_collapse.jpg) — Mid-collapse fracture readability: collapsing Victorian exposing timber studs & floor slabs, photoreal fireball + embers, airborne cable car off cratered rails, yellow-and-black articulated crash-test dummy ragdolls
- [visdev_3_sf_blizzard_asset_sheet.jpg](research/visdev/visdev_3_sf_blizzard_asset_sheet.jpg) — Unified matte gunmetal / weathered brass / terracotta / warm-amber micro-voxel asset & material specification

## 1. Visual & World Identity (Non-Negotiable)

- **True 3D micro-voxel geometry (`~20 cm`, Teardown + VisDev 1 & 2 style)**: every building, porch, stair, gabled roof, bay window, interior timber stud, vehicle, street prop, ragdoll, and tool is built from real ~20 cm 3D micro-voxels (NOT 2D voxel textures painted on flat slabs). Explosions carve jagged brick-by-brick craters exposing interior studs and allowing dynamic sunlight to stream straight through freshly blasted holes.
- **WebGPU-First Real-Time Voxel Raytracing + 3D Occupancy GI (with WebGL2 fallback)**: inspired by Tuxedo Labs' 3D occupancy shadow volume + sparse `8×8×8` voxel chunks, running real-time sun raytracing, dynamic multi-bounce GI, wet-rail reflections, and volumetric sun shafts on desktop/Apple Silicon GPUs inside `pages.dev`, automatically scaling down to WebGL2 voxel-GI fallback on phones and older browsers.
- **Seamless Weather / Time-of-Day Cycle (`Control` <-> `A`)**: continuously and smoothly blends between crisp Pacific coastal afternoon (`Control` sky & key lighting) and warm golden-hour sunset (`A · Golden-Hour Teardown` low backlit amber sun, golden bay haze, and open marine shade), while keeping the `0.000%` cool/neon-blue weapon and VFX glow fix locked across the entire cycle.
- **Multi-Block San Francisco Vertical Slice ("Tight Hill Canyon -> Flanking Alleys -> Wide Waterfront Boulevard")**:
  - Upper California St: tight, steep 18% Painted Ladies corridor matching `TARGET_VOXEL_SF_REFERENCE` and `VisDev 1` shoulder-to-shoulder with porches, stairs, awnings, overhead wires, and twin gleaming steel rails.
  - Multi-block flanking network: cross-streets, back alleys, and rooftop grapple lanes for 1v1/2v2 flanking.
  - Lower Transamerica Plaza -> Embarcadero Waterfront: opens into a wide-open grand boulevard and bayfront plaza around the tapered Transamerica Pyramid for massive grapple slingshots, vehicle throws, and whole-tower collapses into the bay.
  - **Hard optics rule:** zero OpenAI, Anthropic, or tech-company HQ offices/branding anywhere on the map.
- **No ugly neon-blue sci-fi glow & no Gojo spatial slash**: every tool shares the unified matte gunmetal + brushed brass + terracotta + warm-amber industrial look from `visdev_3`.

## 2. Vehicles, Characters, Destruction & Combat Loop

- **Live driving traffic**: vehicles actively drive up and down California Street (not static parked props).
- **Hero vehicles**:
  - **Cybercab** (replaces generic white robotaxi): sleek metallic gold/silver micro-voxel 2-door wedge autonomous coupe with full-width lightbar and accurate real-world proportions (`1,754 mm × 1,408 mm`, `research/references/cybercab_and_sf/USD1151323.png`).
  - **SF Cable Car** (`visdev_3` #05): vermilion-and-cream open-running-board cable car with synthesized brass bell (`760 / 1216 / 2074 Hz`).
- **Ragdolls**: **yellow-and-black articulated crash-test dummies** (`visdev_3` #08) — comedic, unmistakable silhouette against dark wet asphalt, zero optics concerns.
- **Destruction persistence & game feel**:
  - **Explosions as close to reality as possible**: authentic blackbody fireball expansion -> rapid cooling into turbulent dark soot + sunlit dust plumes + shockwave condensation + realistic multi-layered blast audio (grounded in real demolition reference clips in `research/references/`).
  - **Physics tuned on the fun side (*The Finals*-esque)**: punchy directional support-graph collapses, reactive carvable volumetric smoke, real street craters that derail cable cars, playable rubble cover, exaggerated crash-test dummy flights.
- **Physics-first KOs & Match Pacing**:
  - Players have an HP/shield bar chipped by blasts/debris PLUS ragdoll knockback launches where wall-slams, collapsing Victorian/Cybercab crushes, or Embarcadero bay ring-outs score instant KOs.
  - **Continuous escalating destruction**: first to 5 KOs (1v1) / 8 KOs (2v2); the city stays wrecked across the entire 2–3 minute match and resets clean on the next match (1-click Rematch).
- **RIVALS-Style 2-Second 4-Slot Loadout Loop** (verified from `research/references/rivals_gameplay_loop/RIVALS_LOOP_SPEC.md`):
  - Everything unlocked immediately, zero logins.
  - On match start, a lightweight centered 4-slot picker (`Primary · Secondary · Melee · Utility`, plus universal Hold `V` Grapple) overlays the live first-person spawn view: clicking a tile fills the slot and advances in place with **zero confirmation button** (~2 seconds total).
  - Between deaths/rounds, your last kit stays equipped automatically with an optional quick `[M] Switch Loadout` prompt (zero clicks to return to play). Solo Explore keeps all toys freely hot-swappable.

## 3. First-Screen Flow, Viewmodels, Apex Movement, HUD & Audio

- **First-Person Weapon Viewmodels**:
  - **100% sculpted micro-voxel hardware (`visdev_3` #01–#04)**: matte gunmetal, weathered brass, terracotta accents, warm amber indicators, animated mechanical recoil, sprint tilt, and slide cant. Zero neon-blue glow.
- **Locked UI Direction (`B1 Downhill` — Zero-SaaS, Zero-Steampunk, 97.9% Open Viewport)**:
  - Reference spec & visual frames: `research/ui_bakeoff/candidate_b/PROPOSAL.md` (`Direction 1: Downhill`) and `research/ui_bakeoff/phone_frames/b1_{pick,hud,fight}.jpg`.
  - **First-Screen Lobby (Start Screen)**: Live wide 3D California St lobby camera (NO first-person weapon blocking the menu — sweeping vista of your crash-test dummy character, Cable Car, Cybercab, and Transamerica Pyramid in live traffic/weather). Clean fractured `RUMBLE` mark top-left; clean mode selector (`1V1 DUEL` · `2V2 DUEL` · `SOLO SANDBOX`) directly above one bold unmistakable California-St yellow `▶ PLAY` trigger bottom-left (passes squint test instantly). Clicking `▶ PLAY` swoops the camera straight into first-person. Zero logins, zero accounts, zero store/battlepass clutter.
  - **2-Second RIVALS 4-Slot Loadout Picker**: Centered floating 4-step progress strip (`1 · 2 · 3 · 4` = `Primary -> Secondary -> Melee -> Utility`) with clean horizontal icon tiles underneath (no dark modal backdrop, no descriptions, no confirm button). Clicking a tile locks that slot and advances immediately to the next slot; Solo Sandbox allows free hot-swapping across all toys anytime.
  - **In-Game Combat HUD (`~98%` open viewport)**: Zero opaque dark cards, zero blurred CSS drop-shadows, zero redundant words (`HEALTH`, `SHIELD`, `PRIMARY`, `HOLD V` deleted). Top-center floating `score | clock | score` + skewed road-dash round pips; bottom-left crisp `+HP` + 4 horizontal road-dash shield/armor ticks; bottom-right whisper-light `3/4` ammo + active weapon silhouette + tiny `1 2 3 4 V` icon strip; top-right minimal `YOU [icon] KO` killfeed and clean floating damage numbers (`90`).
- **Apex / Titanfall 2 Movement Suite** (grounded in real Source/Apex movement measurements in `research/references/apex_movement_numbers.md`):
  - **Downhill Slide-Hopping (`C`/`Ctrl`)** down California St's 18% grade (speed boost + low camera + FOV kick + rail sparks/scrape)
  - **Wall-Running & Wall-Bouncing (Wall-Kick)** off Painted Ladies facades and Transamerica ribs
  - **Air-Strafing / Tap-Strafe Lurch + Coyote Time + Jump Buffering + Mantle/Superglide**
  - **Pathfinder-style Momentum Grapple (`Hold V`)** allowing wide pendulum slingshots across California Street
- **Audio Identity**:
  - **Grounded cinema realism** for explosions, crumbling timber/masonry, SF cable-car brass bell (`760 / 1216 / 2074 Hz`), and Cybercab hum, paired with **snappy Apex/RIVALS combat feedback** (crisp hitmarker ticks, shield-crack, KO chime, and mechanical UI clicks). Tuned and audited by `gpt-6.3-astra` listening directly to WAV output.

## 4. Modes, Hosting & Bare-Metal Roadmap

- **Zero logins, zero accounts, zero paywalls**: everything unlocked immediately.
- **Modes**: **Solo Explore** (100% static offline sandbox) + **Zero-Login 1v1 & 2v2 Deathmatch** via horizontally sharded Cloudflare Durable Objects (`MatchmakerDO` + `RumbleRoomDO`), hosted on free `*.pages.dev` + `$5/mo` Cloudflare Workers Paid (capped strictly within the $5 sub, with WebRTC P2P overflow planned for 10,000+ scale).
- **Two-Stage Engineering Sequence**:
  1. Lock visuals, VisDev accuracy, Apex movement, zero-SaaS HUD, and gameplay feel via A/B iteration on `claude-opus-5-5` (`high`/`xhigh` + `ultracode`).
  2. Once locked, run a GPU-Mode-style bare-metal optimization campaign on `gpt-6.3-astra` `persistent` (1 MB 3D voxel occupancy bitgrid dynamic light, greedy-meshed bit-packed voxels, Rust/WASM SIMD128 kernel, closed-loop frame-time PID scaler for 60 fps phones to 240 fps desktops, `< 3 MB` boot).
