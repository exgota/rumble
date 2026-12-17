# RUMBLE — Combat, Portals, Vehicles & Destruction Playtest Audit

- **Build audited:** `main` at `d41ed46` ("feat: merge six V6 tracks with sparse 4x4x4 entity bricks and 256 entity rows")
- **Live URL:** `http://127.0.0.1:5173/?offline=1&nolock=1&inspect` (HTTP 200 verified; WebGPU backend)
- **Date:** 2026-12-15
- **Method:** Headless Playwright Chromium (`headless: true`, `--mute-audio`, Metal/WebGPU), pointer lock stubbed via `addInitScript`. All scripts run through `./run_slot -- node …`. Real key/mouse input for every fire/reload/equip/grapple/slide/C4 interaction; `sim.placePlayer` only to stage reproducible camera positions/clear firing lanes. Every screenshot reviewed visually (contact-sheet pass over all 215 PNGs + full-size inspection of every evidence frame).
- **Artifact folder:** `/Users/exgota/.t3/projects/rumble/qa/playtest_audits/combat_portals/` (screenshots, JSON result files, scripts, `_sheets/`). Screenshot paths below are relative to `qa/`.
- **Console / page errors:** 0 across all runs. **Simulation telemetry:** 0 `nan_or_inf_events`, 0 `camera_underworld_events`, 0 `tunneling_events` across runs (teleports/explosions caused occasional `unstuck_events` 1–2).

## Defect count

| Severity | Count |
|---|---:|
| **P0** | **0** |
| **P1** | **4** |
| **P2** | **11** |
| **TOTAL** | **15** |

P0 = crash/blocking data loss (none observed). P1 = core combat/portal/destruction mechanic visibly broken. P2 = gameplay/visual/physics/UX defect that should be fixed.

---

## P1 Defects

### D01 — P1 — Portal openings are fake: looking into Portal A shows the original wall, not Portal B
- **Area:** Portal Ring (`6`) / portal rendering
- **Repro:**
  1. Solo Sandbox, equip Portal Ring (`Digit6`).
  2. From `[8, 5.2, -38]` aim at `[8, 6.82, -49.6]` and fire → Portal A placed at `[8, 6.72, -49.55]`, normal `[0, 0, 1]`.
  3. From `[-9, 5.2, -38]` aim at `[-9, 6.82, -49.4]` and fire → Portal B placed at `[-9, 6.72, -49.35]`, normal `[0, 0, 1]`.
  4. Stand in front of Portal A at `[8, 5.2, -45.05]` and look straight at A; also view from `[5.8, 5.2, -45.35]`.
- **Observed:** Portal frame is only an amber/gunmetal voxel ring (asset `portal_frame_3`). The 3 m × 3 m opening draws the untouched red-facade window/wall surface inside it. No view of Portal B, no portal surface/threshold, no parallax. Rockets/projectiles do teleport correctly (`portal_traversal entity=projectile speedIn=40 speedOut=46`), so this is purely a broken/missing portal view render.
- **Expected:** Looking through A should show the view out of B (or at minimum a distinct portal surface, not the solid wall behind the frame).
- **Evidence:** `playtest_audits/combat_portals/portal_A_on_wall1.png`, `portal_B_on_wall2.png`, `portal_look_into_A.png`, `portal_look_into_A_angled.png`, `portal_rocket_before.png`, `portal_rocket_after.png`.

### D02 — P1 — Walking into Portal A with `W` clips camera through wall and ping-pongs back to Portal A
- **Area:** Portal Ring traversal / collision / camera
- **Repro:**
  1. Place A and B as in D01 (`A [8, 6.72, -49.55]`, `B [-9, 6.72, -49.35]`, both normal `[0, 0, 1]`).
  2. Teleport to `[8, 5.2, -46.35]` (3.2 m in front of A) facing A (`yaw 0`).
  3. Hold `W` for 950 ms; sample screenshots at ~350 ms and after.
- **Observed:** Mid-walk camera sits inside the solid wall (`portal_walk_mid.png` shows clipped facade/window interior; `portal_walk_after.png` is mostly opaque wall polygons). Telemetry fires **two** player traversals in under a second: `speedIn 4.2 → speedOut 4.83`, then `speedIn 2.59 → speedOut 2.59`. Final position is `[8, 5.756, -49.13]` with velocity `[0, -1.27, -0.57]` — i.e. the player ends back at Portal A instead of exiting at Portal B (`x=-9`). Holding forward re-enters the exit portal and bounces you back.
- **Expected:** One clean traversal A→B, exit at B with preserved/boosted momentum and no camera pass through solid wall geometry; continued forward input should not loop back through the portal pair immediately.
- **Evidence:** `playtest_audits/combat_portals/portal_walk_before.png`, `portal_walk_mid.png`, `portal_walk_after.png`, `portal_look_into_A.png`; metrics in `portals_results.json`.

### D03 — P1 — Grapple yanks player into facade; camera ends embedded inside building geometry
- **Area:** Grapple (`RMB`) / collision
- **Repro:**
  1. Solo Sandbox, teleport to open street `[8, 5.2, -38]` facing north (`yaw 0`).
  2. Aim at roof/eave point `[8, 9.8, -49.6]` (anchor latched at `[8, 9.697, -49.2]`).
  3. Hold `RMB` for 950 ms, release, then capture after settling.
- **Observed:** `movement` events `grapple_latch` then `grapple_release`; mid-pull position `[8, 5.2, -46.38]` at velocity `[0, 0.455, -15.38]`. Grapple slams the player to `[8, 5.2, -49.16]` (still on the ground, no mantle/stop in front of the facade). The camera ends completely inside the wall/eave geometry — `trav_grapple_after.png` is near-black clipped backfaces/red trim; the player has no view and must manually back out.
- **Expected:** Grapple stop/reel should halt at wall clearance, mantle onto the roof edge, or release before clipping the camera through solid voxels. No friction/rubber-band because the rope anchor is `[8, 9.697, -49.2]` while the player cannot climb it.
- **Evidence:** `playtest_audits/combat_portals/trav_grapple_before.png`, `trav_grapple_mid.png`, `trav_grapple_after.png`; metrics in `traversal_results.json`.

### D04 — P1 — Structural collapse never triggers on destroyed load-bearing supports; facade/upper structure floats in mid-air
- **Area:** Destruction / fracture / load-bearing walls & posts
- **Repro A (corner post, building 20):**
  1. Solo Sandbox, stand at `[0.7, 5.2, -55.3]`.
  2. Equip Launcher (`Digit1`), aim at load-bearing corner post id `488` center `[-2.3, 6.8, -55.3]` (hit face `[-2.0, 6.804, -55.3]`).
  3. Fire two rockets (0.65 s apart), wait 300 ms and 2.5 s.
- **Observed A:** Voxels removed: **303**. The red corner column is visibly cut through; the upper red beam/facade section is left hanging with a clear gap beneath it (`trav_postr_before.png` → `trav_postr_impact.png` → `trav_postr_after2.png`). Events: **0 `collapse_warning`, 0 `collapse_cascade`, 0 `island_detached`**. Telemetry: `members_failed: 0`, `islands_detached: 0`, `cascade_events: 0`.
- **Repro B (Painted Lady exterior facade):**
  1. Stand at `[-86.9, 14.2, -62.5]`, face facade hit at `[-86.9, 15.82, -64.6]`.
  2. Fire three rockets into ground/first-floor facade, wait 4 s.
- **Observed B:** 732 voxels removed; large hole exposes Victorian parlor interior, but **0 collapse warnings, 0 cascades, 0 detached islands, 0 members_failed**; wall/roof never creak or fall. (`trav_victorian_before.png`, `trav_victorian_blast1/2.png`, `trav_victorian_collapse.png`, `trav_victorian_after.png`.)
- **Expected:** Destroying the majority of a load-bearing post/support or repeated facade hits should trigger the 0.6 s collapse warning, detach an island, and cascade to supported upper members — not leave unsupported voxel geometry hovering in air. This also violates the verified `mem`/fracture rules for street posts.
- **Evidence:** `playtest_audits/combat_portals/trav_postr_before.png`, `trav_postr_impact.png`, `trav_postr_blast2.png`, `trav_postr_after2.png`, `trav_victorian_before.png`, `trav_victorian_blast1.png`, `trav_victorian_after.png`; `collapse4_results.json`, `traversal_results.json`.

---

## P2 Defects

### D05 — P2 — Portals can be placed floating off roof edges and around building corners
- **Area:** Portal Ring placement validation
- **Repro A (roof edge):** From `[8, 5.2, -38]` aim at top edge of red facade (`topY = 10.01` at x=8; scan hit `[8, 10.01, -49.4]`), fire Portal Ring. Portal center recorded at `[8, 9.96, -49.55]`, normal `[0, 0, 1]`. With `halfExtent 1.5`, frame spans y `8.46..11.46` — **1.45 m above the roof top**. `portal_roof_edge.png` shows the upper ring floating in open sky above the roof ridge.
- **Repro B (vertical corner):** From `[8, 5.2, -45]` scan right edge of facade at `x=15.96`; aim `[15.88, 6.8, -49.6]` and fire. Portal center `[15.75, 6.80, -49.54]`, normal `[-1, 0, 0]`; frame spans z `-51.04..-48.04`, i.e. **1.56 m beyond the building front corner at z≈-49.6**. `portal_corner2.png` shows the frame projecting past the corner into air/street. A separate corner attempt on the far red building also placed a portal on the perpendicular side wall at `[31.35, 6.80, -49.18]` (`portal_corner.png`).
- **Expected:** Validate the full 3×3 m opening footprint against solid voxels (or clip/limit placement) so portals cannot overhang open air/corners.
- **Evidence:** `playtest_audits/combat_portals/portal_roof_edge.png`, `portal_corner2.png`, `portal_corner.png`, `portal_floor_after.png`; `portaledges_results.json`, `portaledges2_results.json`.

### D06 — P2 — 11th hotbar slot (Airstrike `-`) is clipped/covered by the RMB grapple prompt at 1280×720
- **Area:** HUD layout / Solo Sandbox hotbar
- **Repro:** Solo Sandbox at `1280×720`, press `Digit1`…`Minus`. Measure `.rumble-combat .slot[data-weapon="airstrike"]` and inspect bottom bar.
- **Observed:** Slot rect `x=1052.78..1099.42, y=656..694`. On `hotbar_11_airstrike.png` the active yellow slot is squeezed to a tiny dot/underscore and the right edge is covered by the `RMB` grapple badge. The 11th weapon alphabetically/visually reads as `"."` instead of Airstrike's glyph; key label is partly hidden. All 11 keys do equip correctly (`hotbar_results.json`), so this is layout/clipping only.
- **Expected:** 11 slots fit with the RMB badge without overlap at 1280 px width (shrink/gap slots or move RMB prompt).
- **Evidence:** `playtest_audits/combat_portals/hotbar_11_airstrike.png`, `hotbar_10_vortex_core.png`, `dummy_before.png`; rects in `hotbar_results.json`.

### D07 — P2 — Thermal Cutter keeps building heat/overheating while beam hits nothing; stationary beam only punches a 4-voxel pinhole
- **Area:** Thermal Cutter / overheat logic
- **Repro:** Solo Sandbox, stand at `[-60, 10.8, -51.5]`, press `Digit3`, aim at warm-lit glass/window pane hit at `[-60, 12.42, -59.2]` (material 18), hold LMB 1.5 s continuously.
- **Observed:** 20 hitscan pulses over 1.5 s. Pulse 1 hits voxel at z `-59.2`, pulse 2 at z `-60.2`, then **18 consecutive pulses report `hit: "none"`** (ray exits through the 1-voxel hole to max range `z=-60.5`). Only **4 voxels removed** total; heat reaches `1.00` at ~1.2 s and triggers `cutter_overheated`; after screenshot still shows no meaningful opening and heat lock UI at 0%. The beam continues burning heat to overheat on empty air with no target feedback.
- **Expected:** Once the beam passes through an opening with no voxel/body hit, heat should not continue climbing to overheat (or the cutter should widen its cut / visibly keep biting); 1.5 s of continuous beam should not end as a 1-voxel pinhole + full overheat.
- **Evidence:** `playtest_audits/combat_portals/w_cutter_firing.png`, `w_cutter_overheat.png`, `w_cutter_after.png`, `cutterprobe_300.png`, `cutterprobe_900.png`, `cutterprobe_after.png`; metrics in `weapons_results.json`, `probe_cutter` log.

### D08 — P2 — Carbine produces zero visible impact on 20 cm brick walls and vehicle bodies (no holes, no chips, no decals)
- **Area:** Carbine / impacts / destruction feedback
- **Repro:** Solo Sandbox, stand `[64, 2.8, -90]`, equip Carbine (`Digit2`), aim at brick wall hit `[70, 4.42, -90]` (material 7 BrickWarm), fire 7 hitscan shots (LMB 420 ms). Also fire at Cybercab/Cable car bodies.
- **Observed:** 7 `hitscan` events all `hit:"voxel"`, **0 voxels removed**, before/firing/after images are pixel-identical apart from muzzle/ammo HUD (20→13). No bullet holes, chips, dust, or scorch marks on brick. Against Cybercab and Cable car: 6+ body hits (`hit:"body"`), 0 voxels removed, no visible impact mark/damage on either vehicle. Only tiny transient shells/tracer fire sprites near the gun appear.
- **Expected:** At least a visible impact decal/chip on brick/vehicle surfaces, or a clear difference between destructible wood/glass and brick; firing into a wall should not look like nothing happened.
- **Evidence:** `playtest_audits/combat_portals/brick_carbine_before.png`, `brick_carbine_firing.png`, `brick_carbine_after.png`, `veh_cab_carbine_before/fire/after.png`, `veh_cable_carbine_before/fire/after.png`; `brick_results.json`, `vehicles_results.json`.

### D09 — P2 — Cable car ignores direct Rocket Launcher hit (mode/position unchanged) while C4 at same spot derails it
- **Area:** Vehicles / destructibility consistency
- **Repro:** Solo Sandbox, Cable Car id `0` at `[-65, 10.42, 6.4]` mode `dwell`. Stand at `[-65, 10.42, 12.4]` (6 m south), aim at car center `[-65, 11.82, 6.4]`, fire Launcher (`Digit1`). Compare with C4: stand `[-65, 10.42, 10.4]`, tap `G`, wait armed, hold `G` 0.52 s.
- **Observed:** Rocket explosion renders directly on the cable car (`veh_cable_rocket_fire.png`), smoke clears (`veh_cable_rocket_after.png`), but car remains `mode:"dwell"`, position `[-65, 10.42, 6.4]`, speed 0; `cable_car_derailments=0`. C4 at the same car: `c4 stuck/armed/detonated`, `explosion`, `cable_car_derailed`; car mode `derailed`, moved to `[-67.81, 12.16, 3.60]` and visibly tilted (`veh_cable_c4_after.png`). Cable-car carbine hits also produce zero movement/damage.
- **Expected:** Rocket blast (or at least short-range direct rocket) should chip/impulse/derail the cable car or clearly communicate that it is only vulnerable to C4; currently a direct explosion looks completely ineffective.
- **Evidence:** `playtest_audits/combat_portals/veh_cable_rocket_before.png`, `veh_cable_rocket_fire.png`, `veh_cable_rocket_after.png`, `veh_cable_c4_armed.png`, `veh_cable_c4_blast.png`, `veh_cable_c4_after.png`; `vehicles_results.json`.

### D10 — P2 — Clock-tower pier/column takes zero voxel damage from two direct rockets; exterior base takes 78 voxels / zero fracture
- **Area:** Clock tower / structural damage thresholds
- **Repro A:** Solo Sandbox, teleport into clock tower archway `[-2, 5.2, -22.6]`, equip Launcher, aim at pier id `921` center `[-5, 9.2, -22.6]` at height `7.34`, fire two rockets.
- **Observed A:** Explosions/soot render on the dark column (`trav_pierr_impact.png`), but telemetry `voxels_removed_total: 0`; column and beam remain intact (`trav_pierr_after2.png`), 0 warnings/cascades/detached. `generator.volumes[41].indestructible === false` and member `921.indestructible === false`, so this is not an explicit landmark lock.
- **Repro B:** Stand `[0, 5.2, -40]`, face clock tower exterior; aim at hit `[0, 7.89, -18.6]` (21.4 m), fire 3 rockets.
- **Observed B:** 78 voxels removed, no visible structural failure; `collapse_warning 0`, `collapse_cascade 0`, `island_detached 0`, `members_failed 0` (`trav_tower2_before/after.png`). Separate close-range interior shots at `[0, 5.2, -22]` into the tower interior produced 3 explosions but 0 fracture members and self-damage to 86 HP (`trav_tower_before.png`, `trav_tower_collapse1.png`).
- **Expected:** A direct rocket on an explicitly destructible pier should carve/score the voxel column, and repeated hits to the clock-tower base should at least trigger the standard fracture/warning pipeline, not bouncy zero-damage explosions.
- **Evidence:** `playtest_audits/combat_portals/trav_pierr_before.png`, `trav_pierr_impact.png`, `trav_pierr_after2.png`, `trav_tower2_before.png`, `trav_tower2_after.png`, `trav_tower_before.png`, `trav_tower_collapse1.png`; `collapse4_results.json`, `traversal2_results.json`.

### D11 — P2 — Cratered ground renders checkerboard/mosaic tile artifacts after explosions
- **Area:** Ground / crater visuals
- **Repro:** Solo Sandbox, stand `[-52, 8.08, -46]`, aim at ground `[-52, 6.9, -38]`, equip Overhead Strike (`Minus`), fire; wait 1.5 s and 2 s. Also inspect facade/rocket craters at `[-86.9, 14.2, -62.5]`.
- **Observed:** Airstrike crater and surrounding pavement show a large alternating **black/grey checkerboard pattern** (`w_airstrike_blast.png`, `w_airstrike_after.png`); Victorian facade blasts show blue/white rectangular checkerboard patches on the terrace/pavement (`trav_victorian_after.png`) and a dark rim/checker edge in `brick_rocket_after.png`. Looks like missing/replaced surface material tiles rather than scorched/damaged pavement.
- **Expected:** Consistent scorched crater/ground texture (or torn-up holes) with no checkerboard debug/missing-material look.
- **Evidence:** `playtest_audits/combat_portals/w_airstrike_blast.png`, `w_airstrike_after.png`, `trav_victorian_after.png`, `brick_rocket_after.png`.

### D12 — P2 — Death camera pulls through/inside nearby building geometry on RIVAL KO
- **Area:** 1v1 death camera / camera collision
- **Repro:** 1v1 Bot, freeze AI (`sim.botsEnabled=false`), stage player `[8, 5.2, -33]` and bot `[8, 5.2, -42]`; enable AI and wait for bot's lethal hit (observed 140 damage in ≤1.3 s).
- **Observed:** Death banner `KNOCKOUT / KNOCKED OUT BY RIVAL` appears, but the pulled-back death camera sits inside nearby facade/stairs/chunk geometry — the frame is filled with clipped grey voxel surfaces and cannot see the player's body or death spot (`bot2_live_exchange.png`). Death cam does not collision-test its pull-back path.
- **Expected:** Clamp death camera against nearby solids / shorten pull-back so it never renders inside wall geometry.
- **Evidence:** `playtest_audits/combat_portals/bot2_live_exchange.png` (contrast clean water death cam `bot3_death_cam.png`, `bot_death_cam.png`).

### D13 — P2 — Vortex Core VFX renders giant detached yellow rings/tube over the player; one original run ended with camera inside clipped structure
- **Area:** Vortex Core (`0`) / VFX & camera occlusion
- **Repro:** Solo Sandbox, stand `[-52, 8.08, -44]`, look down `pitch -0.25`, equip Vortex Core (`Digit0`), fire and watch 0.5–1.5 s.
- **Observed:** Massive thick yellow torus rings and a vertical yellow tube sweep across the screen, apparently floating above the pavement with no ground connection, filling the upper centre of view (`probe_vortex_05.png`, `probe_vortex_15.png`, `probe_vortex_30.png`, `w_vortex_pull.png`). In the first weapons run (`w_vortex_after.png`) the post-vortex frame is completely occluded by clipped structural/vehicle geometry close to the camera; position telemetry showed the player was not moving (`[-52, 8.08, -44]`, velocity 0) in the isolated repro.
- **Expected:** Grounded/readable vortex funnel with depth fade and no full-screen yellow ribbons; ensure pulled props/cables do not pass through the first-person camera.
- **Evidence:** `playtest_audits/combat_portals/probe_vortex_05.png`, `probe_vortex_15.png`, `probe_vortex_30.png`, `w_vortex_pull.png`, `w_vortex_after.png`.

### D14 — P2 — Respawn pad spawns camera pressed against overhead wood/structure with large prop blocking view
- **Area:** 1v1 respawn / spawn framing & collision
- **Repro:** 1v1 Bot, allow RIVAL to KO player or force bay dunk; wait for respawn. In run 1, player respawned at `[32, 4.8, -21.6]`.
- **Observed:** First-person spawn frame (`bot_respawn.png`) has a slatted wooden wall filling the left quarter and a huge brown voxel/beam structure directly in front of camera at centre, blocking most forward view. A later respawn at `[52, 3.6, -29.6]` was clear (`bot3_respawn.png`), confirming pad-specific problem.
- **Expected:** Respawn camera should face open clearance on every spawn pad with no nearby geometry clipping into the near plane.
- **Evidence:** `playtest_audits/combat_portals/bot_respawn.png` vs `bot3_respawn.png`; respawn positions in `bot_results.json`, `bot3_results.json`.

### D15 — P2 — Indoor close-range Frag Mortar explosion blacks out the viewport for ~1.8 s
- **Area:** Frag Mortar explosion VFX / readability
- **Repro:** Solo Sandbox, stand `[-60, 10.8, -49.5]`, equip Frag Mortar (`Digit4`), fire straight at adjacent wall; capture at 250 ms and after 2.0 s.
- **Observed:** `w_mortar_flight.png` at 250 ms is an opaque orange/brown sheet covering the entire viewport; `w_mortar_after.png` at ~2.3 s is an almost black/grey frame where the environment is unreadable (HUD remains visible). Player cannot see or aim during the blast/smoke duration.
- **Expected:** Cap near-camera smoke density / apply temporal fade so indoor blasts do not turn viewport into a flat orange or near-black screen for seconds.
- **Evidence:** `playtest_audits/combat_portals/w_mortar_before.png`, `w_mortar_flight.png`, `w_mortar_after.png`.

---

## Verified working (no defect found)

- **All 11 hotbar keys:** `Digit1`–`Digit6` equip the six PvP weapons; `Digit7`–`Digit9`, `Digit0`, `Minus` equip Deep Bore, Faultline, Winch, Vortex Core, Airstrike. `hud(0).activeWeapon` matched every key; active slot highlighted `.slot.on` (`hotbar_results.json`, `hotbar_01..11_*.png`).
- **Six PvP weapons:**
  - Rocket Launcher: direct wall hit carved 390 voxels, explosion event; 3-round mag, `R` reload restored 2→3 (`w_rocket_*`).
  - Carbine: 20-round mag, 8 hit events on Painted-Lady window/trim, reload restored 12→20; against live bot body 28 dmg / head 40 dmg with shield break, hitmarker, damage numbers (`w_carbine_*`, `bot3_*`).
  - Thermal Cutter: persistent amber beam/particles; overheats and locks (see D07 for no-target heat issue); sweep on real brick removed 16 voxels (`brick_cutter_*`).
  - Frag Mortar: bounce then fuse burst, carved 300 voxels in cafe test; 2-round mag (`w_mortar_*`).
  - Gravity Sling: lifted/held dummy and threw it into ragdoll (dummy mode standing→ragdoll, moved ~4.4 m); on Cybercab it lifted, flipped and wrecked the cab (`w_sling_*`, `veh_cab_sling_*`).
  - Portal Ring: places two frames; projectile traversal 40→46 m/s; cutting the mount closed portal with `reason:"mount_destroyed"` (`portal_mount_cut.png`, `portals_results.json`). Non-view/ping-pong issues are D01/D02/D05.
- **Five sandbox toys:** Deep Bore carved a 3 m tunnel (300 voxels); Faultline fired 3 rockets and carved 620 voxels; Winch attached two anchors and produced 1 cable; Vortex spawned/flung (VFX issue D13); Airstrike marked, impacted and carved 578 voxels (`w_deepbore_*`, `w_faultline_*`, `w_winch_*`, `w_vortex_*`, `w_airstrike_*`).
- **C4 breach charge:** tap `G` threw and stuck charge on Cybercab roof and Cable car side; armed event after 0.6 s; 0.52 s hold detonated (`c4 thrown/stuck/armed/detonated`, explosion). Cybercab went `wrecked` and moved to `[-18.77,5.06,-17.78]`; Cable car went `derailed` and moved to `[-67.81,12.16,3.60]` (`veh_cab_c4_*`, `veh_cable_c4_*`).
- **Vehicles:** Cybercab walking collision clean — player stopped 2.15 m from cab centre; Cable car walking collision clean (stopped at side, no pass-through). Cybercab wrecked by Rocket (`mode:"wrecked"`, moved ~2.4 m), C4, and Gravity Sling (`veh_cab_rocket_*`, `veh_cab_sling_*`). Cable-car side walk clean (`veh_cable_walk_*`). Carbine body hits carry no reaction (D08/D09).
- **Slide (`C`):** On downhill street at `z=-30` from `x=-66`: run speed `7.0`, slide speed `9.99→10.84 m/s`, eye height `1.62→0.86 m`, `sliding:true`, `groundVsFeet:0`, 0 underworld/tunneling events (`trav_slide_running/mid/later.png`, `collapse3_results.json`).
- **Hydrant geyser:** Rocket at hydrant `[-44, 6.6, -45.6]` triggered jet start tick 661; standing in jet launched player to `y=15.33` with vertical velocity `15.16 m/s`, grounded false (`trav_hydrant_before/jet/jet2/launch.png`).
- **Dummy combat & ragdoll:** 5 carbine hits on yellow crash-test dummy at `[-61,10.84,-32.6]` shifted it to `[-60.31,9.73,-36.92]`, mode `standing→ragdoll→standing` recovery after ~5 s (`dummy_before/hit2/hit5/ragdoll/recovered.png`).
- **1v1 Bot:** Picker shows 6 tiles, selects Launcher+Carbine, locks in; live bot moves and kills an idle player (observed 140 dmg KO in ~1.3 s, killfeed RIVAL→PLAYER ELIMINATION); hit registration verified body 28 / head 40, shield 40→12→0, hp 100→72, X hitmarker + damage number 28/40; rocket KO produced banner `KNOCKOUT / RIVAL DOWN`, kill feed `YOU [launcher] RIVAL`, score 1-0 (`bot2_faceoff.png`, `bot3_aim/body_hit/head_hit/rocket_ko/ragdoll.png`). Death banner `BAY DUNK / KNOCKED OUT BY RIVAL`, `M SWITCH LOADOUT`; respawn restored hp 100/shield 40. Match end scoreboard: `VICTORY`, score 5–1, DEATHS 1–5, DAMAGE 616–0, `REMATCH 0/2`, `LOBBY` (`bot3_death_cam.png`, `bot3_respawn.png`, `bot_score_2.png`, `bot_match_end.png`).
- **Portal edge mount destruction:** Cutter beam destroyed mounted portal (`portal_closed mount_destroyed`, end 0) with frame disappearing (`portal_mount_cut.png`).

## Artifact index

| File | Purpose |
|---|---|
| `playtest_audits/combat_portals/run_hotbar.mjs` | All 11 hotbar keys + HUD active slot/framing screenshots |
| `playtest_audits/combat_portals/run_weapons.mjs` | 6 PvP weapons + 5 toys firing/reload/crater screenshots |
| `playtest_audits/combat_portals/run_facade.mjs` | Painted Lady facade carbine/cutter tests |
| `playtest_audits/combat_portals/run_brick.mjs` | Real BrickWarm wall carbine/cutter/rocket tests |
| `playtest_audits/combat_portals/run_portals.mjs` | Portal placement, look-through, walk traversal, rocket traversal, mount cut |
| `playtest_audits/combat_portals/run_portaledges.mjs`, `run_portaledges2.mjs` | Roof edge / corner / floor portal placement |
| `playtest_audits/combat_portals/run_vehicles.mjs` | Cybercab & Cable car weapons/C4/sling/walk interaction |
| `playtest_audits/combat_portals/run_traversal.mjs`, `run_traversal2.mjs` | Grapple, hydrant, tower/victorian destruction probes |
| `playtest_audits/combat_portals/run_collapse2.mjs`, `run_collapse3.mjs`, `run_collapse4.mjs` | Slide + post/pier structural collapse attempts |
| `playtest_audits/combat_portals/run_bot.mjs`, `run_bot2.mjs`, `run_bot3.mjs` | 1v1 Bot picker, hit registration, KO, death cam, respawn, scoreboard |
| `playtest_audits/combat_portals/run_dummy.mjs` | Sandbox crash-test dummy carbine hits + ragdoll recovery |
| `playtest_audits/combat_portals/probe_cutter.mjs`, `probe_misc.mjs` | Focused cutter heat and vortex VFX repros |
| `playtest_audits/combat_portals/*.json` | Raw telemetry, events, coordinates, metrics |
| `playtest_audits/combat_portals/_sheets/sheet_*.png` | Vision contact sheets of all 215 captured frames |
