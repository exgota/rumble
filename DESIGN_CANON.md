# RUMBLE — Official Creative Director Canon (v1.0)

**Status:** Locked by Creative Director (Dec 13, 2026)  
**Visual North Star Boards (gospel):**
- [visdev_1_sf_establishing.jpg](research/visdev/visdev_1_sf_establishing.jpg) — California Street downhill establishing shot, golden-hour sunset, uniform micro-voxel Victorians, vermilion SF Cable Car, wet steel rails, grounded industrial demolition launcher
- [visdev_2_sf_fracture_collapse.jpg](research/visdev/visdev_2_sf_fracture_collapse.jpg) — Mid-collapse fracture readability: collapsing Victorian exposing timber studs & floor slabs, photoreal fireball + embers, airborne cable car off cratered rails, yellow-and-black articulated crash-test dummy ragdolls
- [visdev_3_sf_blizzard_asset_sheet.jpg](research/visdev/visdev_3_sf_blizzard_asset_sheet.jpg) — Unified matte gunmetal / weathered brass / terracotta / warm-amber micro-voxel asset & material specification

## 1. Visual & World Identity (Non-Negotiable)

- **100% uniform micro-voxel geometry** across architecture, vehicles, street furniture, trees, ragdolls, and first-person tools — paired with **photoreal client-side golden-hour ray-traced lighting** (warm 23° backlit California sunset, volumetric bay-fog god rays, baked voxel crevice occlusion, wet rail specular reflections, and future 1 MB 3D voxel occupancy bitgrid dynamic GI).
- **Seamless Weather / Time-of-Day Cycle (`Control` <-> `A`)**: continuously and smoothly blends between crisp Pacific coastal afternoon (`Control` sky & key lighting) and warm golden-hour sunset (`A · Golden-Hour Teardown` low backlit amber sun, golden bay haze, and open marine shade), while keeping the `0.000%` cool/neon-blue weapon and VFX glow fix locked across the entire cycle.
- **San Francisco Compressed Arena ("California St Hill -> Transamerica Plaza -> Embarcadero Bayfront")**:
  - Steep downhill avenue with gleaming twin steel rails, Painted Ladies pastel Victorians lining both sides, tapered Transamerica Pyramid anchoring the plaza, Bay Bridge silhouette in coastal mist.
  - **Hard optics rule:** zero OpenAI, Anthropic, or tech-company HQ offices/branding anywhere on the map.
- **No ugly neon-blue sci-fi glow & no Gojo spatial slash**: every tool (`Rocket Launcher`, `Structural Winch`, `Gravity Sling`, `Portal Ring Projector`, `Cutter`, `Vortex`, `Orbital Strike`) shares the unified matte gunmetal + brushed brass + terracotta + warm-amber industrial look from `visdev_3`.

## 2. Vehicles, Characters & Destruction Split

- **Live driving traffic**: vehicles actively drive up and down California Street (not static parked props).
- **Hero vehicles**:
  - **Cybercab** (replaces generic white robotaxi): sleek metallic gold/silver micro-voxel 2-door wedge autonomous coupe with full-width lightbar and accurate real-world proportions (from `research/references/`).
  - **SF Cable Car** (`visdev_3` #05): vermilion-and-cream open-running-board cable car with synthesized brass bell (`760 / 1216 / 2074 Hz`).
- **Ragdolls**: **yellow-and-black articulated crash-test dummies** (`visdev_3` #08) — comedic, unmistakable silhouette against dark wet asphalt, zero optics concerns.
- **Explosions vs. Physics calibration**:
  - **Explosions as close to reality as possible**: authentic blackbody fireball expansion -> rapid cooling into turbulent dark soot + sunlit dust plumes + shockwave condensation + realistic multi-layered blast audio (grounded in real demolition reference clips in `research/references/`).
  - **Physics tuned on the fun side (*The Finals*-esque)**: punchy directional support-graph collapses, playful chain reactions, exaggerated crash-test dummy flights, weighty yet exhilarating chaos.

## 3. Apex Legends / Titanfall 2 Movement & Zero-SaaS Kinetic HUD

- **Zero AI/SaaS UI**: NO dark frosted-glass rounded cards (`border-radius: 10px` / `backdrop-filter: blur`) or generic text pills.
- **Respawn / Apex-grade Visor HUD**:
  - Sharp 45° chamfered corners (`clip-path`), subtle 3D helmet perspective tilt (`rotateY(±4deg)`), condensed geometric typography + tabular mono counters, bespoke inline SVG weapon silhouettes, segmented cooldown/charge bars, radial hitmarkers (white hit -> amber structural break -> gold KO burst), directional blast arcs, and mechanical UI click SFX.
  - **Kinetic HUD inertia**: subtle spring lag on fast camera whips, vertical micro-jolt on landing and recoil, dynamic FOV spring (`68° -> 76°`) on high-speed downhill slides and grapple launches.
- **Apex / Titanfall 2 Movement Suite** (grounded in real Source/Apex movement measurements in `research/references/`):
  - **Downhill Slide-Hopping (`C`/`Ctrl`)** down California St's 18% grade (speed boost + low camera + FOV kick + rail sparks/scrape)
  - **Wall-Running & Wall-Bouncing (Wall-Kick)** off Painted Ladies facades and Transamerica ribs
  - **Air-Strafing / Tap-Strafe Lurch + Coyote Time + Jump Buffering + Mantle/Superglide**
  - **Pathfinder-style Momentum Grapple (`Hold V`)** allowing wide pendulum slingshots across California Street

## 4. Modes, Hosting & Bare-Metal Roadmap

- **Zero logins, zero accounts, zero paywalls**: everything unlocked immediately.
- **Modes**: **Solo Explore** (100% static offline sandbox) + **Zero-Login 1v1 & 2v2 Deathmatch** via horizontally sharded Cloudflare Durable Objects (`MatchmakerDO` + `RumbleRoomDO`), hosted on free `*.pages.dev` + `$5/mo` Cloudflare Workers Paid (capped strictly within the $5 sub, with WebRTC P2P overflow planned for 10,000+ scale).
- **Two-Stage Engineering Sequence**:
  1. Lock visuals, VisDev accuracy, Apex movement, zero-SaaS HUD, and gameplay feel via A/B iteration on `claude-opus-5-5` (`high`/`xhigh` + `ultracode`).
  2. Once locked, run a GPU-Mode-style bare-metal optimization campaign on `gpt-6.3-astra` `persistent` (1 MB 3D voxel occupancy bitgrid dynamic light, greedy-meshed bit-packed voxels, Rust/WASM SIMD128 kernel, closed-loop frame-time PID scaler for 60 fps phones to 240 fps desktops, `< 3 MB` boot).
