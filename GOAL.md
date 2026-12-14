# Goal: Rumble — Frontier High-FPS Destruction Sandbox (Pages.dev + Cloudflare DO Ready)

## Objective

Build **Rumble**, an exaggerated-physics, uncapped high-FPS (120/144/240 Hz render interpolation) 3D urban destruction tech demo hosted on Cloudflare `pages.dev` (plus an optional authoritative PvP room Worker designed for the Cloudflare $5/mo Workers Paid Durable Objects plan) that decisively beats [Aftershock](https://www.spawn.co/@mattshumer/aftershock) in speed, visual clarity, tactile exaggeration, active ragdoll knockback, and sound design.

Strategy: **Assemble proven best-in-class parts fast (Rapier3D WASM + Three.js BatchedMesh/custom shaders + procedural/CC0 assets), make the full vertical slice work cleanly, then optimize hard on top.** Do not reinvent a generic physics kernel from scratch before the game plays great.

Ground every requirement in Phase 1 evidence: [research/MASTER_QA_REPORT.md](research/MASTER_QA_REPORT.md).

## Target Bar

1. **Fast-booting Cloudflare `pages.dev` + optional $5 Durable Object PvP:**
   - Static `dist/` bundle (`<= 15 MB` gzip, target `< 8 MB`, zero external CDN `<script>` tags).
   - Gameplay-vs-cosmetic debris split so the included Cloudflare Durable Object room Worker syncs authoritative structural breaks, players, knockback, safe, and vehicles at 20–30 Hz while clients render smooth cosmetic rubble at uncapped 120–240 fps.
2. **Uncapped High-FPS + Exaggerated Structural Physics:**
   - Fixed 60 Hz deterministic Rapier3D WASM simulation with accumulator + smooth transform interpolation so rendering scales cleanly to 120/144/240 Hz displays.
   - Real **support-graph connectivity & directional buckling** (zero floating overhangs) paired with **exaggerated hyper-real impulse scaling**: flying taxis smashing lobbies, chain-reaction fuel/transformer blasts, building-splitting Winch, Vortex singularity cannon, Sling/Gravity throw, Orbital strike, and powered **active ragdolls** with exaggerated knockback arcs and staged get-up recovery.
3. **Interactive Smoke Carving (CS2 / COD-style) & Zero Viewport Blinding:**
   - Rockets, tracers, cutter beams, and explosions visibly **carve tunnels and glowing trails right through dust/smoke plumes**, paired with strict near-plane fadeout (`alpha -> 0` within 3.5 m) so players are never blinded by flat orange flashes or gray fog walls.
4. **Eliminate every verified Aftershock defect:**
   - GPU `p95 <= 18.0 ms` (target `<= 8.3 ms` for 120+ fps), `<= 150` peak draw calls, `>= 85%` sleeping at 8s.
   - Procedural WebAudio DSP with velocity gating, per-band polyphony caps + voice stealing, and brickwall limiter (`max <= -1.0 dBFS`, `mean > -42 dBFS`, dynamic range `>= 5 dB`).
   - `camera_underworld_events == 0`, `tunneling_events == 0`, `nan_or_inf_events == 0`, persistent per-tool cooldowns, zero-leak `R` reset (`<= 30 MB` over 3 resets), deterministic seed hash match.

## Immutable Verification Gate

```sh
python3 /Users/exgota/.t3/projects/rumble/checkers/verify_all.py <run_dir> --stage <bench|vertical>
```

- Pinned file: `checkers/verify_all.py` (SHA-256 `638f82055ff3680e1a7600b1cc391154b70e345b86a429a9653fbedd0a2b470e`).
- **Native Multimodal Verification:** `gpt-6.3-astra` natively supports audio and video understanding. Workers must actively inspect their own captured gameplay recordings and collapse audio alongside `verify_all.py`, and the Director runs an independent blind multimodal pass before crowning any build.

## Hard Rules

- Cap heavy local builds/Playwright runs via `/Users/exgota/.t3/projects/rumble/run_slot -- <command>`.
- Use procedural PBR/DSP or verified copyright-free/CC0 assets only; never rip proprietary Spawn/Aftershock code or assets.
- Never publish publicly to Cloudflare Pages/Workers without explicit owner approval.
