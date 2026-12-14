# RUMBLE — End-to-End UX, Flow & Micro-Interaction Spec (v1.0)

**Purpose:** Zero-guesswork guardrails for every screen, transition, micro-interaction, and edge state outside and around core gameplay. Built beat-by-beat with the Creative Director so autonomous engineering passes never have to guess.

**Visual Parity Bar (Non-Negotiable):** `visdev_1_sf_establishing.jpg` is the literal 1-to-1 target for the live WebGPU engine — hands, cars, Victorian houses, golden bay haze, and wet reflective street/rails. "Good enough for a browser" is rejected.

---

## Beat 1: Site Shell, Cold Boot & Live 3D Lobby [LOCKED]

**Locked Visual Prototypes:**
- Cold Boot: `research/ux_prototypes/beat1/boot_a.png` (`Boot A — Animated Isometric Voxel Chunk Map`)
- Live Lobby: `research/ux_prototypes/beat1/lobby_a_pose_b.png` (`Lobby A — Bottom-Left PLAY + Cybercab-Lean Crash-Test Dummy Pose`)
- Interaction & audio handoff spec: `research/ux_prototypes/beat1/NOTES.md`

### Site Shell (Outside the Game)
- **Zero website wrapper:** no navbar, no landing page, no scrollbars, no about section, no Spawn.co-style sidebars.
- Opens straight into a full-bleed `100vw × 100vh` (`overflow: hidden`) game client on a dark asphalt base (`#141210`) so there is never a white flash. Must feel like launching a native Steam game.

### Cold Boot (`Boot A` — Animated Isometric Voxel Chunk Map)
- No generic spinner or fake progress bar.
- Miniature isometric California St micro-voxel city animates cleanly and fluidly on dark asphalt `#141210` as real engine chunks/shaders compile (`asphalt -> yellow lane stripes -> pastel Victorians -> Cable Car -> Transamerica spire`).
- **Sync invariant:** animation progress is tied directly to real chunk meshing and GPU pipeline warmup so the miniature voxel city completes on the exact frame the real 3D world is 100% ready, then cleanly cuts straight into the live 3D lobby. Must be polished to perfection.

### Live 3D California St Lobby (`Lobby A` + `Pose B`)
- **100% real live engine render** (zero static AI images, zero pre-recorded video).
- Heroic 3/4 street-level lobby camera on California St framing the **articulated yellow-and-black micro-voxel crash-test dummy** on the right third of the frame: ankles casually crossed, leaning against a satin champagne-gold micro-voxel Cybercab, one hand resting deadpan on the upright rocket launcher beside its boot (Overwatch-style hero idle pose with subtle physical weight/sway). Vermilion SF Cable Car rolls downhill behind it along gleaming wet steel rails toward the Transamerica Pyramid & Bay Bridge in clean pale golden-afternoon mist.
- **No first-person weapon in your face on the menu.** Calm on mode hover (dummy keeps its deadpan idle independent of mode hover).
- **Visual hierarchy (`B1 Downhill` style, passes squint test in 0.2s):**
  - **Top-left:** small, confident fractured `RUMBLE` wordmark over open sunlit sky.
  - **Bottom-left (primary gravity well):** compact 3-way mode switcher (`1V1` · `2V2` · `SOLO`) directly above one unmistakable, tactile California-St yellow `▶ PLAY` bar (`+3px` lift on hover, `-2px` press seat).
  - **Top-right (3 quiet icon-only triggers, zero words):** private `?duel=XXXX` invite link copy, `?` visual controls diagram, sliders settings drawer.
- **Audio + Pointer Lock handoff:** clicking `▶ PLAY` simultaneously unlocks WebAudio (short mechanical latch + 3-partial cable-bell chime + immediate SF ambient wind), acquires Pointer Lock, and smoothly swoops the real 3D camera from the lobby straight into first person. Zero `"Click to play"` or `"Enable audio"` banners.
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
