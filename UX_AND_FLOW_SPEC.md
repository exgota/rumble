# RUMBLE — End-to-End UX, Flow & Micro-Interaction Spec (v1.0)

**Purpose:** Zero-guesswork guardrails for every screen, transition, micro-interaction, and edge state outside and around core gameplay. Built beat-by-beat with the Creative Director so autonomous engineering passes never have to guess.

**Visual Parity Bar (Non-Negotiable):** `visdev_1_sf_establishing.jpg` is the literal 1-to-1 target for the live WebGPU engine — hands, cars, Victorian houses, golden bay haze, and wet reflective street/rails. "Good enough for a browser" is rejected.

---

## Beat 1: Site Shell, Cold Boot & Live 3D Lobby [LOCKED]

**Locked Visual Prototypes:**
- Cold Boot: `research/ux_prototypes/beat1/boot_a.png` (`Boot A — Animated Isometric Voxel Chunk Map`)
- Live Lobby: `research/ux_prototypes/beat1/lobby_a_ragdoll_final.png` (`Lobby A — Bottom-Left PLAY + Limp Hybrid III Ragdoll Sprawled on Cybercab`)
- Character & Active-Ragdoll Canon: `research/visdev/visdev_classic_crash_dummy_sheet.jpg` (`Classic Hybrid III Crash-Test Dummy`, safety-yellow P1 + High-Vis Signal Red-Orange PvP enemy)
- Interaction & audio handoff spec: `research/ux_prototypes/beat1/NOTES.md`

### Site Shell (Outside the Game)
- **Zero website wrapper:** no navbar, no landing page, no scrollbars, no about section, no Spawn.co-style sidebars.
- Opens straight into a full-bleed `100vw × 100vh` (`overflow: hidden`) game client on a dark asphalt base (`#141210`) so there is never a white flash. Must feel like launching a native Steam game.

### Cold Boot (`Boot A` — Animated Isometric Voxel Chunk Map)
- No generic spinner or fake progress bar.
- Miniature isometric California St micro-voxel city animates cleanly and fluidly on dark asphalt `#141210` as real engine chunks/shaders compile (`asphalt -> yellow lane stripes -> pastel Victorians -> Cable Car -> Transamerica spire`).
- **Sync invariant:** animation progress is tied directly to real chunk meshing and GPU pipeline warmup so the miniature voxel city completes on the exact frame the real 3D world is 100% ready, then cleanly cuts straight into the live 3D lobby. Must be polished to perfection.

### Live 3D California St Lobby (`Lobby A` + Limp Hybrid III Cybercab Ragdoll)
- **100% real live engine render** (zero static AI images, zero pre-recorded video).
- Heroic 3/4 street-level lobby camera on California St framing the **classic blank-face safety-yellow Hybrid III micro-voxel crash-test dummy** (`visdev_classic_crash_dummy_sheet.jpg`, zero sci-fi armor, zero eyes/mouth, 4-quadrant calibration bullseyes, ribbed black rubber neck, steel bolt hinges) **draped completely limp backwards across the windshield and hood of a satin champagne-gold micro-voxel Cybercab** on the right third of the frame: head flopped completely back onto the roof glass looking up/away from the camera (zero eye contact — true lifeless crash-test ragdoll), legs awkwardly splayed (one foot dangling off the fender, the other kicked up on the hood), one floppy arm draped down loosely holding the crooked upright micro-voxel rocket launcher against the curb. Subtle physical wind sway on the dangling foot/arm.
- **Empty Cable Cars + Foreground Easter Egg:**
  - **Zero human passengers** anywhere in the city or inside cable cars (crash-test battlefield).
  - Keep one empty vermilion SF Cable Car positioned on the right midground rail track.
  - **Ambient Easter egg (low-frequency, ~35–60s):** occasionally, a second empty vermilion SF Cable Car glides smoothly down the **foreground left-hand downhill steel rails**, briefly passing across the lower-left foreground with a subtle brass bell (`760 / 1216 / 2074 Hz`) and wet-rail rumble, rolling all the way down California St and cleanly fading out into the golden Pacific bay mist.
- **No first-person weapon in your face on the menu.** Calm on mode hover (ragdoll stays completely limp regardless of mode hover).
- **Visual hierarchy (`B1 Downhill` style, passes squint test in 0.2s):**
  - **Top-left:** small, confident fractured `RUMBLE` wordmark over open sunlit sky.
  - **Bottom-left (primary gravity well):** compact 3-way mode switcher (`1V1` · `2V2` · `SOLO`) directly above one unmistakable, tactile California-St yellow `▶ PLAY` bar (`+3px` lift on hover, `-2px` press seat).
  - **Top-right (3 quiet icon-only triggers, zero words):** private `?duel=XXXX` invite link copy, `?` visual controls diagram, sliders settings drawer.
- **Audio + Pointer Lock + Ragdoll Drop-In handoff:** clicking `▶ PLAY` simultaneously unlocks WebAudio (short mechanical latch + 3-partial cable-bell chime + immediate SF ambient wind), acquires Pointer Lock, and **physically flops the limp ragdoll off the Cybercab hood onto the wet asphalt** as the real 3D camera swoops seamlessly straight into first person. Zero `"Click to play"` or `"Enable audio"` banners.
- **Zero-friction cuts:** zero logins (optional X login deferred post-launch), zero username prompts blocking entry, zero store, zero battle pass, zero news feed, zero tagline paragraphs.

---

## Beat 2: First-Time Footing & Onboarding [IN PROGRESS]
*(Pending lock)*

## Beat 3: Entering a Match & 2-Click Loadout Picker [PENDING]
## Beat 4: Moment-to-Moment Game Feel [PENDING]
## Beat 5: Mid-Match Combat HUD & Readability [PENDING]
## Beat 6: KO Flow, Round End & Rematch Loop [PENDING]
## Beat 7: Solo Sandbox Mode [PENDING]
## Beat 8: Settings, Edge States & Device Scaling [PENDING]
