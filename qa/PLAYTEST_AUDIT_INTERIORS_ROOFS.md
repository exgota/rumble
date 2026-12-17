# Rumble — Interiors & Roofs Vision Playtest Audit (Bell Exchange)

- **Sub-agent:** test sub-agent (brutal vision QA playtester)
- **Build:** `main` at `d41ed46`
- **Map:** Bell Exchange — 192 × 179.2 m, 42 parcels (survey coordinates, metres from NW corner)
- **Date:** 2026-12-15
- **Artifacts directory:** `/Users/exgota/.t3/projects/rumble/qa/playtest_audits/interiors_roofs/`
  - `shots/` — 244 individual 1600×900 PNGs
  - `sheets/` — 63 legible 2×2 contact sheets (1600 px wide, labelled with pose)
  - `manifest.json` — every pose (from/to, FOV, yaw, pitch, parcel, tag)
  - `probes_e.json` — ceiling raycasts + 64 collision settle probes
  - `ceiling_sweep.json` — per-parcel interior ceiling sweep (all 12 interior floors)
  - `batch_a.mjs` … `batch_f.mjs`, `crawl_lib.mjs`, `ceiling_sweep.mjs`, `make_sheets.py`

## Method & safety

- Headless Playwright Chromium (`headless: true`, `channel: 'chromium'`, `--mute-audio`), pointer lock stubbed via `addInitScript` (`Element.prototype.requestPointerLock = () => Promise.resolve()`). Never opened a visible window or grabbed the OS mouse.
- Every script launched through `/Users/exgota/.t3/projects/rumble/run_slot -- node <script>`.
- Booted `http://127.0.0.1:5173/?inspect&offline=1&nolock=1` (existing dev server), clicked **SOLO** → **PLAY** until `stage === 'play'`, hid HUD overlays, then walked the camera with `window.rumble.surveyView(from, to, fov)` inside every parcel. **No game source files were edited.**
- Coverage: **all 42/42 parcels** plus Lantern Gate court, B1 tunnel/server hall, garden bridge, library skybridge, Lantern Alley and Pier 8 — **244 screenshots** across **63 contact sheets**, all inspected visually; individual frames opened at full resolution for every flagged defect.
- **Camera-pose convention in this report:** survey metres `(x, y, z)`; `yaw = atan2(dx, dz)` so `0° = +Z (south)`, `90° = +X (east)`, `180° = −Z (north)`, `−90° = −X (west)`; `pitch` is degrees above horizontal.
- **Programmatic checks added:** (a) straight-up coarse raycasts from every interior/stair pose and a 1.2 m grid sweep of every parcel interior floor to catch missing ceilings/open roofs; (b) 64 `simulation.placePlayer` + 110-tick settle probes to verify floors actually collide.

## Severity summary

| Severity | Count | Meaning |
| --- | ---: | --- |
| **P0** | **2** | Broken / reward-hack / fall-through: missing clock-room floor; broken floating cannery stairs |
| **P1** | **29** | Coarse 20 cm Minecraft interior / furniture / blob art / missing guard rails / unguarded roof shafts |
| **P2** | **4** | Minor visual polish |
| **Total** | **35** | |

---

## P0 — Broken / fall-through / stair-to-nowhere

### P0-1 · Bell Hall — "clock room" has NO floor; doorway opens onto an ~8 m shaft down to the ground-floor bell
- **Building / parcel:** Bell Hall (#41), 82..110 × 74..102, base 5.2
- **Defect location:** tower shaft / clock-room interior **x 90.3..101.7, z 82.3..93.7, y 13.2**; doorway in south clock-box wall **x 94.6..97.4, y 13.2..16.4, z 93.2..94.4**. Both atrium slabs are carved air (`y 8.6..9.2` over 89..103 × 81..95 and `y 12.6..13.2` over 90..102 × 82..94), so the whole clock-box interior is empty air from ground floor to the iron deck at y 25.0.
- **Collision proof:** `placePlayer` at **(96.0, 13.2, 88.0)** settled at **(96.0, 7.6, 88.0)** — fell **dy = −5.6 m** and landed on the ground-floor bell centrepiece (`grounded = true`). Same at (96.0, 13.2, 86.4).
- **Screenshots (in `shots/`):**
  - `e36_bell_clock_door_approach.png` — cam **(96.0, 14.8, 97.0)**, yaw **180°**, pitch **0°**, fov 85. Standing on the y 13.2 roof terrace, the open doorway frames the far tower wall with only the beam frame and empty drop behind it.
  - `f01_bell_clock_shaft_drop.png` — cam **(96.0, 14.8, 91.8)**, yaw **180°**, pitch **−66°**, fov 88. Looking straight down inside the "clock room": two stacked 20 cm voxel bell blobs on the ground floor 8 m below, crossed by dark-blue/yellow I-beam frames.
  - `e37_bell_clock_room_inside.png` — cam **(96.0, 14.8, 84.6)**, yaw **0°**, pitch **−1°**, fov 88. Bare concrete walls, a square peephole at the south door, beams at 12.6, no floor; the dark stepped "ladder" columns on both walls climb 12 m to the upper deck.
  - `d13_bell_f3_ring_south.png` — cam **(96.0, 14.8, 98.0)**, yaw **180°**, pitch **0°**. Decorative arched clock-tower door on the terrace; through it there is no floor, just the drop and far tower wall.
  - `d14_bell_f3_clock_inside.png` — cam **(96.0, 14.8, 86.4)**, yaw **0°**, pitch **2°**.
  - `e38_bell_clock_ladder.png` — cam **(94.0, 14.8, 88.0)**, yaw **−90°**, pitch **64°**. The 0.4 m box-step "stair" to the y 25 deck is a vertical stack of 20 cm blocks against the wall (not a readable staircase).
- **What's wrong:** The "clock room" at 13.2 is a hollow shaft — zero floor voxels, zero guard rail at the doorway, no clock mechanism (the dials are exterior deco only). A player who walks through the open tower door falls 5.6–8 m straight onto the central bell plinth. The only way "up" is a 12 m floor-to-ceiling box-step ladder at x≈92 / x≈99.8, 0.4 m wide, rendered near-black. This is a total fall-through/reward-hack shaft.

### P0-2 · Cannery — both catwalk stairs render as floating, disconnected block piles (stair-to-nowhere)
- **Building / parcel:** Embarcadero Cannery (#37), 124..146 × 72..104, base 4.8
- **Defect location:** east stair **x 142..145.4, z 75..80.8, y 4.8..8.8** (proven); west stair built identically at **x 125..128.4, z 75..80.8, y 4.8..8.8** (same coarse `stairs()` call).
- **Screenshots:**
  - `e40_cannery_stair_side.png` — cam **(136.0, 6.6, 81.5)**, yaw **120°**, pitch **10°**, fov 84. The east flight is a zigzag of detached brown/black 20 cm slabs hovering mid-air, gaps between blocks, landings reading as dark Kepler chunks with no stringers/risers; it does not visually touch wall or floor.
  - `d27_cannery_stair.png` — cam **(130.6, 6.5, 80.6)**, yaw **−135°**, pitch **20°**, fov 84. From below: scattered dark blocks and stubs floating up the brick wall, handrail segments ending in mid-air.
  - `d21_cannery_f1_east.png` — cam **(140.0, 6.4, 78.0)**, yaw **−34°**, pitch **2°**. The same stair as a hanging brown chunk on the right edge.
- **What's wrong:** In an otherwise handsome fine-detailed cannery hall (timber roof, pendant lights, racking, catwalks all look great), the two stairs are raw coarse 20 cm block staircases whose treads/landings don't visually connect — a textbook "stair-to-nowhere" / broken staircase silhouette.

---

## P1 — Coarse 20 cm Minecraft interiors / blob art / missing guard rails

> Every P1 below has exact camera pose `(x,y,z)`, yaw, pitch and screenshot in `qa/playtest_audits/interiors_roofs/shots/`. All coarse complaints share the same visual signature: 20 cm voxel walls/joists/posts, flat opaque rectangular "window" panels (pale grey, tan or glowing orange with zero mullions/transparency, or open unglazed cut-outs), boxy 20 cm furniture blobs, raw blocky staircases, and unguarded stairwell holes.

### P1-01 · Bakery #15 — fully coarse 20 cm interior on 1F and 2F
- **Parcel:** Bakery #15 (x 8..22, z 46..56, floors 13.4 / 17.4, roof 21.4)
- **Defect location:** interior (10..20, 13.4..18.0, 47..56); stair x 8.8..12.2, z 47.8..53.6
- **Screenshots:** `a49_bakery15_f1_counter.png` — cam **(18.6, 15.0, 50.0)**, yaw **−70°**, pitch **−2°**; `a50_bakery15_f2.png` — cam **(18.8, 19.0, 50.0)**, yaw **−70°**, pitch **−3°**; `a51_bakery15_roof.png` — cam **(15.0, 23.1, 48.2)**, yaw **0°**, pitch **−11°**
- **What's wrong:** Chunky 20 cm timber joist grid ceiling, 20 cm square black posts piercing the room, plain boxy counter and grey slab tables, flat opaque window rectangles with zero frame detail, raw voxel double-flight stair hovering mid-room with a tall black post beside it. Roof is a bare grey slab with brick parapet and an unguarded stairwell hole. No bakery/cafe character survives from inside — reads as an early blockout.

### P1-02 · Bakery #16 — coarse 20 cm interior; raw stairwell hole to sky on 2F
- **Parcel:** Bakery #16 (26..38 × 46..56, floors 10.2 / 14.2, roof 18.2)
- **Defect location:** interior (27..37, 10.2..15.0, 47..56); stair x 26.8..30.2, z 47.8..53.6
- **Screenshots:** `a52_bakery16_f1_counter.png` — cam **(34.4, 11.8, 50.0)**, yaw **−66°**, pitch **−3°**; `a53_bakery16_f2.png` — cam **(34.2, 15.8, 50.2)**, yaw **−67°**, pitch **−4°**
- **What's wrong:** Same coarse 20 cm kit as #15: heavy beam ceiling, flat opaque window panels, boxy tables/crates, raw stair chunks and central dark post. On 2F the ceiling opens to a huge raw stairwell hole with blue sky visible; bright sun patches burn across the coarse plank floor.

### P1-03 · Bakery #17 — coarse 20 cm interior
- **Parcel:** Bakery #17 (56..66 × 46..56, floors 5.2 / 9.2, roof 13.2)
- **Defect location:** interior (57..65, 5.2..10.0, 47..56)
- **Screenshots:** `a54_bakery17_f1.png` — cam **(62.4, 6.8, 50.2)**, yaw **−56°**, pitch **−4°**; `a55_bakery17_roof.png` — cam **(61.0, 15.0, 48.2)**, yaw **0°**, pitch **−11°**
- **What's wrong:** Coarse 20 cm beams/posts/opaque windows/boxy furniture; entirely unfitted compared with the Painted Ladies interiors 20 m away. Bare roof slab with raw stair hole.

### P1-04 · Gallery #18 — coarse 20 cm brick hall + raw staircase
- **Parcel:** Gallery #18 (56..66 × 76..100, floors 5.2 / 9.2, roof 13.2)
- **Defect location:** interior (57..65, 5.2..10.0, 77..99); stair x 56.8..60.2, z 77.8..83.6
- **Screenshots:** `a56_gallery_f1.png` — cam **(61.4, 6.8, 91.0)**, yaw **−176°**, pitch **−3°**; `a57_gallery_f1_stair.png` — cam **(62.0, 6.8, 95.4)**, yaw **−163°**, pitch **2°**; `a58_gallery_f2.png` — cam **(61.4, 10.8, 91.0)**, yaw **−176°**, pitch **−3°**; `a59_gallery_roof.png` — cam **(61.0, 14.9, 80.0)**, yaw **0°**, pitch **−5°**
- **What's wrong:** A 24 m-long "gallery" is a bare coarse brick box: chunky 20 cm ceiling joists, flat grey/beige window decals (or open holes), huge plank-block partition, boxy counter/benches, raw 20 cm staircase mid-room (a live dummy spawn stands right beside it); roof is a flat grey slab with a giant unrailed stairwell hole. Nothing gallery-like inside.

### P1-05 · Shop #20 — coarse 20 cm market interior
- **Parcel:** Shop #20 (80..94 × 50..56, floor 5.2, roof 9.2)
- **Defect location:** interior (81..93, 5.2..9.0, 51..56)
- **Screenshots:** `a60_shop20_f1.png` — cam **(84.4, 6.8, 50.8)**, yaw **71°**, pitch **−5°**; `a61_shop20_f1_b.png` — cam **(91.2, 6.8, 51.0)**, yaw **−48°**, pitch **−4°**; `a62_shop20_roof.png` — cam **(87.0, 10.9, 51.0)**, yaw **0°**, pitch **−18°**
- **What's wrong:** Coarse 20 cm masonry walls and ceiling joists, blocky red-seat tables, grey slab counter, opaque cream window panels; roof bare slab with brick rim.

### P1-06 · Shop #21 — coarse 20 cm market interior
- **Parcel:** Shop #21 (98..112 × 50..56, floor 5.2, roof 9.2)
- **Defect location:** interior (99..111, 5.2..9.0, 51..56)
- **Screenshots:** `a63_shop21_f1.png` — cam **(102.6, 6.8, 50.8)**, yaw **69°**, pitch **−5°**
- **What's wrong:** Mirror of #20: coarse 20 cm brick, chunky beams, slab windows, box furniture.

### P1-07 · Shop #22 — coarse 20 cm interior on all 3 floors + raw blocky staircase
- **Parcel:** Shop #22 (128..146 × 8..28, floors 4.8 / 8.8 / 12.8, roof 16.8)
- **Defect location:** interior (129..145, 4.8..16.6, 9..27); stair x 128.8..132.2, z 9.8..15.6 per floor
- **Screenshots:** `b16_shop22_f1.png` — cam **(136.0, 6.4, 20.0)**, yaw **62°**, pitch **−3°**; `e20_shop22_stair_f1.png` — cam **(130.0, 6.4, 21.0)**, yaw **172°**, pitch **12°**; `b17_shop22_f2.png` — cam **(140.0, 10.4, 20.0)**, yaw **−146°**, pitch **−2°**; `e21_shop22_stair_f2.png` — cam **(134.0, 10.4, 18.0)**, yaw **−152°**, pitch **14°**; `b18_shop22_f3.png` — cam **(134.0, 14.4, 24.0)**, yaw **142°**, pitch **−2°**; `b19_shop22_roof.png` — cam **(137.2, 18.5, 14.0)**, yaw **0°**, pitch **−7°**
- **What's wrong:** Every floor is a coarse 20 cm salmon-brick box: chunky ceiling joists, 0.4 m black square posts, flat opaque window panels, red-seat block tables, raw timber stair zig-zag with detached-looking landings and oversized stair hole; 3F ceiling opens to sky through the raw roof hole; bare slab roof.

### P1-08 · Shop #23 — coarse 20 cm interior
- **Parcel:** Shop #23 (150..162 × 8..24, floors 2.8 / 6.8, roof 10.8)
- **Defect location:** interior (151..161, 2.8..7.0, 9..23)
- **Screenshots:** `b20_shop23_f1.png` — cam **(158.0, 4.4, 18.0)**, yaw **−140°**, pitch **−3°**; `b21_shop23_roof.png` — cam **(156.0, 12.5, 12.0)**, yaw **0°**, pitch **−7°**
- **What's wrong:** Coarse 20 cm beige brick, flat pale window panels, chunky joists and block tables; stair flight has floating-looking 20 cm chunks; bare slab roof.

### P1-09 · Shop #24 — coarse 20 cm interior + dark floating-block stair
- **Parcel:** Shop #24 (166..184 × 12..28, floors 2.8 / 6.8 / 10.8, roof 14.8)
- **Defect location:** interior (167..183, 2.8..12.6, 13..27); stair x 166.8..170.2, z 13.8..19.6
- **Screenshots:** `b22_shop24_f1.png` — cam **(176.0, 4.4, 22.0)**, yaw **−144°**, pitch **−3°**; `b23_shop24_f2.png` — cam **(176.0, 8.4, 22.0)**, yaw **153°**, pitch **−3°**; `b24_shop24_roof.png` — cam **(175.0, 16.5, 16.0)**, yaw **0°**, pitch **−7°**
- **What's wrong:** Giant dark zig-zag 20 cm stair blocking the middle of 1F, opaque grey window slabs on every wall of 2F, chunky beams/posts, boxy table; bare roof slab.

### P1-10 · Shop #25 — coarse 20 cm interior
- **Parcel:** Shop #25 (134..148 × 32..42, floors 4.4 / 8.4, roof 12.4)
- **Defect location:** interior (135..147, 4.4..8.2, 33..41)
- **Screenshots:** `b25_shop25_f1.png` — cam **(140.0, 6.0, 38.0)**, yaw **132°**, pitch **−4°**; `b26_shop25_roof.png` — cam **(141.0, 14.1, 34.5)**, yaw **0°**, pitch **−12°**
- **What's wrong:** Coarse 20 cm pale masonry + chunky beams, blurry orange-glowing opaque window squares, blocky grey/red tables, raw stair pieces seen through the doorway; bare slab roof.

### P1-11 · Shop #26 — coarse 20 cm interior; 3F stair hole shows raw sky
- **Parcel:** Shop #26 (152..162 × 28..44, floors 2.8 / 6.8 / 10.8, roof 14.8)
- **Defect location:** interior (153..161, 2.8..12.6, 29..43); stair x 152.8..156.2, z 29.8..35.6
- **Screenshots:** `b27_shop26_f1.png` — cam **(157.0, 4.4, 38.0)**, yaw **180°**, pitch **−3°**; `b28_shop26_f3.png` — cam **(157.0, 12.4, 37.0)**, yaw **180°**, pitch **−4°**; `e22_shop26_stair_f3.png` — cam **(157.6, 12.4, 36.5)**, yaw **−138°**, pitch **13°**; `b29_shop26_roof.png` — cam **(157.0, 16.5, 32.0)**, yaw **0°**, pitch **−7°**
- **What's wrong:** Coarse red-brick shell, boxy ceiling grid beams, flat orange/cream window panels, black posts, raw stair blocks tumbling into a big unguarded ceiling/roof opening with bright blue sky visible; bare roof slab.

### P1-12 · Shop #27 — coarse 20 cm interior
- **Parcel:** Shop #27 (166..188 × 32..46, floors 2.8 / 6.8, roof 10.8)
- **Defect location:** interior (167..187, 2.8..7.0, 33..45)
- **Screenshots:** `b30_shop27_f1.png` — cam **(182.0, 4.4, 38.0)**, yaw **−63°**, pitch **−3°**; `b31_shop27_roof.png` — cam **(177.0, 12.5, 36.0)**, yaw **0°**, pitch **−9°**
- **What's wrong:** Coarse 20 cm pale-green brick, huge flat grey window panels with dark placeholder blobs, chunky beam ceiling, 0.4 m black posts, raw block stair at rear; bare roof slab.

### P1-13 · Shop #28 — coarse 20 cm interior
- **Parcel:** Shop #28 (144..160 × 48..56, floor 3.2, roof 7.2)
- **Defect location:** interior (145..159, 3.2..7.0, 49..55)
- **Screenshots:** `b32_shop28_f1.png` — cam **(155.0, 4.8, 51.0)**, yaw **−74°**, pitch **−3°**; `b33_shop28_roof.png` — cam **(152.0, 8.9, 50.0)**, yaw **0°**, pitch **−15°**
- **What's wrong:** Coarse red brick walls, flat pale/grey window slabs, raw plank-beam ceiling, block table, hard sun patches on coarse floor; bare slab roof.

### P1-14 · Shop #29 — coarse 20 cm interior
- **Parcel:** Shop #29 (164..184 × 50..62, floors 2.8 / 6.8, roof 10.8)
- **Defect location:** interior (165..183, 2.8..7.0, 51..61)
- **Screenshots:** `b34_shop29_f1.png` — cam **(178.0, 4.4, 56.0)**, yaw **−117°**, pitch **−3°**; `b35_shop29_f2.png` — cam **(176.0, 8.4, 58.0)**, yaw **−135°**, pitch **−3°**; `e23_shop29_window.png` — cam **(176.0, 4.4, 56.0)**, yaw **90°**, pitch **6°**; `b36_shop29_roof.png` — cam **(174.0, 12.5, 53.0)**, yaw **0°**, pitch **−10°**
- **What's wrong:** Coarse pale-siding box: flat glowing orange / tan / grey opaque window panels, chunky timber ceiling beams, black posts, box tables, raw 20 cm stair floating at rear; bare slab roof.

### P1-15 · Loft #30 — coarse 20 cm interior on 1F–3F
- **Parcel:** Loft #30 (6..18 × 126..146, floors 13.8 / 17.8 / 21.8, roof 25.8)
- **Defect location:** interior (7..17, 13.8..23.4, 127..145); stair x 6.8..10.2, z 127.8..133.6
- **Screenshots:** `c38_loft30_f1.png` — cam **(15.6, 15.4, 137.0)**, yaw **−142°**, pitch **−3°**; `c39_loft30_f2.png` — cam **(15.6, 19.4, 137.0)**, yaw **−133°**, pitch **−3°**; `c40_loft30_f3.png` — cam **(9.2, 23.4, 140.0)**, yaw **148°**, pitch **−2°**; `c41_loft30_roof.png` — cam **(12.6, 27.5, 134.0)**, yaw **0°**, pitch **−7°**
- **What's wrong:** Brick 20 cm walls, chunky beam ceiling, tall black posts, huge cream plank partition slab, blocky sofa blobs, raw wooden stair tumbling through giant unguarded holes in floor/ceiling; 3F shows blue sky straight through the roof opening; bare flat roof slab.

### P1-16 · Loft #31 — coarse 20 cm interior
- **Parcel:** Loft #31 (22..36 × 126..148, floors 10.8 / 14.8, roof 18.8)
- **Defect location:** interior (23..35, 10.8..16.6, 127..147); stair x 22.8..26.2, z 127.8..133.6
- **Screenshots:** `c42_loft31_f1.png` — cam **(32.4, 12.4, 138.0)**, yaw **−133°**, pitch **−3°**; `c43_loft31_f2.png` — cam **(32.4, 16.4, 138.0)**, yaw **−133°**, pitch **−3°**; `e44_loft31_stair.png` — cam **(30.0, 12.4, 140.0)**, yaw **−151°**, pitch **6°**
- **What's wrong:** Blue-painted 20 cm walls, raw opaque window/pane blocks showing exterior in some bays and flat grey in others, chunky beams, massive cream partition slab, black posts, raw floating zig-zag stair with no rails.

### P1-17 · Loft #32 — coarse 20 cm interior
- **Parcel:** Loft #32 (8..32 × 154..172, floors 12.4 / 16.4, roof 20.4)
- **Defect location:** interior (9..31, 12.4..18.2, 155..171); stair x 8.8..12.2, z 155.8..161.6
- **Screenshots:** `c44_loft32_f1.png` — cam **(26.0, 14.0, 163.0)**, yaw **−103°**, pitch **−2°**; `c45_loft32_f2.png` — cam **(26.0, 18.0, 163.0)**, yaw **−103°**, pitch **−2°**; `c46_loft32_roof.png` — cam **(20.0, 22.1, 162.0)**, yaw **0°**, pitch **−12°**
- **What's wrong:** Long coarse 20 cm brick hall with 0.4 m black post row, opaque orange/clear window blocks, chunky beam ceiling, raw stair chunks at rear, hard sunlight leaks on floor; bare slab roof.

### P1-18 · Loft #34 — coarse 20 cm interior
- **Parcel:** Loft #34 (38..56 × 160..172, floor 7.6, roof 11.6)
- **Defect location:** interior (39..55, 7.6..10.6, 161..171); stair x 38.8..42.2, z 161.8..167.6
- **Screenshots:** `c47_loft34_f1.png` — cam **(50.0, 9.2, 166.0)**, yaw **−111°**, pitch **−4°**; `c48_loft34_roof.png` — cam **(47.0, 13.3, 162.0)**, yaw **0°**, pitch **−10°**
- **What's wrong:** Coarse red/brick walls, chunky 20 cm ceiling beams, blocky sofa/partition, big black post, raw stair; roof bare slab with raw chunk stair hole on right edge.

### P1-19 · Loft #35 — coarse 20 cm narrow interior (overheated windows, open holes)
- **Parcel:** Loft #35 (60..66 × 154..172, floors 5.2 / 9.2, roof 13.2)
- **Defect location:** interior (61..65, 5.2..11.0, 155..171)
- **Screenshots:** `c49_loft35_f1.png` — cam **(63.0, 6.8, 166.0)**, yaw **180°**, pitch **−3°**; `c50_loft35_f2.png` — cam **(63.0, 10.8, 168.0)**, yaw **180°**, pitch **−2°**
- **What's wrong:** Blue 20 cm walls with crude hole-punched windows directly exposing neighbouring facades, chunky beam ceiling, raw stair blobs, salmon sun stripes on coarse floor; reads like an early prototype corridor.

### P1-20 · Loft #38 — coarse 20 cm interior
- **Parcel:** Loft #38 (134..158 × 128..144, floors 3.8 / 7.8, roof 11.8)
- **Defect location:** interior (135..157, 3.8..9.6, 129..143); stair x 134.8..138.2, z 129.8..135.6
- **Screenshots:** `c51_loft38_f1.png` — cam **(152.0, 5.4, 136.0)**, yaw **−107°**, pitch **−2°**; `c52_loft38_f2.png` — cam **(152.0, 9.4, 136.0)**, yaw **−107°**, pitch **−2°**
- **What's wrong:** Coarse brick 20 cm shell, chunky ceiling joists, 0.4 m black posts, flat orange/grey window blocks, raw blocky stair at rear; no fine furniture.

### P1-21 · Fish Hall #39 — coarse 20 cm interior
- **Parcel:** Fish Hall #39 (128..154 × 148..158, floors 4.2 / 8.2, roof 12.2)
- **Defect location:** interior (129..153, 4.2..10.0, 149..157); stair x 128.8..132.2, z 149.8..155.6
- **Screenshots:** `d29_fish_f1_west.png` — cam **(149.0, 5.8, 155.0)**, yaw **−109°**, pitch **−2°**; `d30_fish_f1_east.png` — cam **(131.4, 5.8, 156.0)**, yaw **107°**, pitch **−1°**; `d31_fish_f2.png` — cam **(149.0, 9.8, 155.0)**, yaw **−109°**, pitch **−2°**; `e43_fish_f1_stair.png` — cam **(136.0, 5.8, 154.6)**, yaw **−127°**, pitch **13°**
- **What's wrong:** Blue 20 cm plank walls, giant boxy crate/counter monoliths (d30 camera literally clips into a counter slab), 0.4 m black posts, chunky beam ceiling, harsh orange/grey window blocks, raw stair chunks with disconnected landings.

### P1-22 · Sail Hall #40 — coarse 20 cm interior
- **Parcel:** Sail Hall #40 (128..146 × 162..174, floor 4.8, roof 8.8)
- **Defect location:** interior (129..145, 4.8..8.6, 163..173); stair x 128.8..132.2, z 163.8..169.6
- **Screenshots:** `d33_sail_f1.png` — cam **(142.0, 6.4, 170.0)**, yaw **−114°**, pitch **−2°**; `e45_sail_f1_wide.png` — cam **(131.0, 6.4, 172.0)**, yaw **126°**, pitch **0°**
- **What's wrong:** Coarse 20 cm blue/brick walls, big boxy crate/counter blocks, black post, chunky joist ceiling, raw block stair; no sail-loft detail inside.

### P1-23 · Lantern Gate — upper-hall interiors have giant flat tan 20 cm "window" panels + raw block stairs
- **Parcel:** Lantern Gate (#19) upper halls: west **x 80..86, z 28..42, y 9.2**; east **x 106..112, z 28..42, y 9.2**; north **x 80..112, z 24..28, y 9.2**; south **x 80..112, z 42..46, y 9.2**
- **Screenshots:** `b07_gate_hall_west_2f.png` — cam **(83.2, 10.8, 38.6)**, yaw **180°**, pitch **−2°**; `b08_gate_hall_east_2f.png` — cam **(108.8, 10.8, 38.6)**, yaw **180°**, pitch **−2°**; `e19_gate_upper_stair_westhall.png` — cam **(83.2, 10.8, 34.0)**, yaw **180°**, pitch **−18°**; `f02_gate_gallery_north_hall.png` — cam **(94.0, 10.8, 26.0)**, yaw **86°**, pitch **−3°**; `f06_gate_north_hall_2f_stairs.png` — cam **(85.0, 10.8, 34.4)**, yaw **−158°**, pitch **−14°**
- **What's wrong:** While the gate roofs/exterior are gorgeous fine voxel work, the 2F hall corridor interiors lining them are 20 cm grey plank walls with rows of huge flat beige/ochre rectangular slabs (opaque "windows") and flat red ceiling slabs; the two courtyard stairs at x 80.6..84 / z 24.8..30.6 and x 108..111.4 / z 39.4..45.2 are raw coarse 20 cm oak blocks poking through ragged floor openings. Completely breaks the illusion when you step off the balcony.

### P1-24 · Lantern Gate — coarse 20 cm bar counter / tables / stools among the fine market stalls
- **Parcel:** Lantern Gate court, ground floor 5.2
- **Defect location:** stone bar **x 99.8..105.2, y 6.2..6.4, z 39.8..41.4** and stools x 101..104; coarse tables/benches on the court at **x 88..90.6 / z 26..28** & **z 44..46** (plus `table()` at x 89 & 102)
- **Screenshots:** `e16_gate_south_side.png` — cam **(102.0, 6.8, 36.0)**, yaw **−37°**, pitch **3°**; `e14_gate_north_stall_side.png` — cam **(90.0, 6.8, 33.5)**, yaw **134°**, pitch **4°**; `b05_gate_arcade_north.png` — cam **(96.0, 6.8, 25.4)**, yaw **0°**, pitch **8°**
- **What's wrong:** The fine-voxel FLOWERS/MEWS market stalls look good, but right beside them the bar counter is a chunky 20 cm grey-and-white block with three 20 cm cube "stools" on top, and the court benches are 20 cm block tables with red slab seats. Jarring scale/material break.

### P1-25 · Bell Hall — ground floor + 2F gallery interior is entirely coarse 20 cm voxel blobs
- **Parcel:** Bell Hall (#41), 82..110 × 74..102, base 5.2 / 9.2
- **Defect location:** ground floor **y 5.2..9.2**, gallery **y 9.2..13.2**; centrepiece bell **x 94..98, z 86..90**
- **Screenshots:** `d01_bell_f1_south.png` — cam **(96.0, 6.8, 99.6)**, yaw **180°**, pitch **6°**; `d02_bell_f1_diag.png` — cam **(85.6, 6.8, 80.6)**, yaw **51°**, pitch **5°**; `d03_bell_f1_east.png` — cam **(106.0, 6.8, 81.0)**, yaw **−50°**, pitch **5°**; `d04_bell_f1_north.png` — cam **(96.0, 6.8, 79.0)**, yaw **0°**, pitch **5°**; `d06_bell_f2_gallery_north.png` — cam **(96.0, 10.8, 77.6)**, yaw **0°**, pitch **−1°**; `d08_bell_f2_gallery_east.png` — cam **(108.0, 10.8, 97.0)**, yaw **−137°**, pitch **2°**; `d09_bell_f2_gallery_south.png` — cam **(104.0, 10.8, 99.0)**, yaw **−136°**, pitch **−1°**; `d10_bell_stair_f1.png` — cam **(86.2, 6.9, 86.0)**, yaw **−168°**, pitch **18°**; `d11_bell_stair_f2.png` — cam **(84.4, 10.9, 88.6)**, yaw **9°**, pitch **11°**; `e39_bell_roof_stair_opening.png` — cam **(87.5, 14.8, 96.8)**, yaw **−151°**, pitch **−22°**
- **What's wrong:** The hall is a 20 cm concrete-grid slab floor/ceiling box with 0.8 m black/yellow block columns, chunky dark I-beam frames crossing the void, and a centrepiece bell built from 20 cm red/gold Minecraft pixel blocks on a grey box. The stairs to the gallery and roof are raw dark/white 20 cm voxel-step zig-zags that read as abstract block piles (d03/d08/d10/d11/e39); d03 even has a giant 20 cm block staircase dead in the foreground. Fine stone arch work exists only on the exterior south portal (d05_bell_doorway_south.png).

### P1-26 · Bell Hall — 2F gallery has NO guard rail around the open atrium (0.3 m beam curb only, 4 m fall)
- **Parcel:** Bell Hall gallery y 9.2 around atrium void **x 89..103, z 81..95**
- **Screenshots:** `e35_bell_gallery_edge.png` — cam **(88.6, 10.8, 86.0)**, yaw **70°**, pitch **−10°**, fov 85; `d06_bell_f2_gallery_north.png` — cam **(96.0, 10.8, 77.6)**, yaw **0°**, pitch **−1°**; `d09_bell_f2_gallery_south.png` — cam **(104.0, 10.8, 99.0)**, yaw **−136°**, pitch **−1°**
- **What's wrong:** The gallery edge at the atrium is guarded only by the 0.6 m-thick I-beam at y 9.2 whose top sits ~0.3 m above the floor — waist-high balustrade height is absent on all four sides. You can see straight down 4 m to the ground floor between the beam frame and the void; collision probes walk right off the edge (gallery probe at the railing line beside the court fell). There is no balustrade mesh or guard-height collision on any of the four void edges (unlike the Library and Lantern Gate galleries); a player who steps 0.3 m past the beam falls 4 m to the ground floor.

### P1-27 · Painted Ladies — all 15 Victorian rooftops are raw coarse slabs with crude 20 cm chimney, block railing, unguarded roof stair shaft
- **Parcels:** all 15 `victorian` lots, e.g. #0 (8..15.6 × 8..22, roof 25.8), #5 (48..55.6 × 8..22, roof 18.6), #13 (20..27.6 × 80..96, roof 23.8)
- **Screenshots:** `e01_v00_roof_solid_north.png` — cam **(13.6, 27.5, 14.2)**, yaw **180°**, pitch **−18°**; `e02_v00_roof_solid_south.png` — cam **(13.6, 27.5, 14.0)**, yaw **0°**, pitch **−7°**; `e03_v00_roof_hole.png` — cam **(13.6, 27.5, 14.4)**, yaw **−87°**, pitch **−36°**; `e04_v05_roof_solid_north.png` — cam **(53.6, 20.3, 14.2)**, yaw **180°**, pitch **−18°**; `e05_v13_roof_solid_south.png` — cam **(25.6, 25.5, 86.2)**, yaw **0°**, pitch **−5°**; `e06_v13_roof_hole.png` — cam **(25.6, 25.5, 86.4)**, yaw **−87°**, pitch **−36°**; `f05_vic0_roof_gable_close.png` — cam **(13.6, 27.5, 17.8)**, yaw **−39°**, pitch **−18°**
- **What's wrong:** Interiors are 6.7 cm fine work (excellent), then the roof is a flat slate slab with a city-sidewalk texture, a single 1.2 m chunky 20 cm brick chimney with a 20 cm overhanging cap, 0.2 m black square-post/beam railing at the rear, and a giant raw **3.4 × 5.8 m unguarded stairwell hole** (e03/e06) dropping a full storey down onto the red-carpet stair — zero rail or curb. The front gable roof is coarse 0.2 m grey stepped slabs + a blank cream plank wall face (e02/f05). The roof access stair emerges straight through the gable strip. Looks like a placeholder compared to the rooms below.

### P1-28 · AI Studio roof terrace — opaque grey "rooflight" bunker, 20 cm cube hedges, freestanding stair-shaped grey ziggurat
- **Parcel:** AI Studio (#36) roof, 17.2 m, over 78..114 × 122..156
- **Defect locations:** ridge rooflight massing **x 87.8..104.2, y 17.0..18.6, z 130.8..147.2**; 7-step grey block ziggurat **x 86..90, y 17.0..18.6, z 150..151.4**; cube hedges in planters x 80..91 / 102..111 at z 124..125.4 & 152..153.4
- **Screenshots:** `c17_studio_roof.png` — cam **(100.0, 18.9, 152.6)**, yaw **−174°**, pitch **−4°**; `c18_studio_roof_edge.png` — cam **(111.5, 18.9, 150.5)**, yaw **−131°**, pitch **−1°**; `c19_studio_roof_rooflight.png` — cam **(92.0, 18.9, 150.0)**, yaw **148°**, pitch **−3°**; `e24_studio_roof_planter.png` — cam **(96.0, 18.9, 148.5)**, yaw **−55°**, pitch **−6°**; `e25_studio_roof_rooflight_side.png` — cam **(86.5, 18.9, 139.0)**, yaw **90°**, pitch **−11°**; `e26_studio_roof_garden.png` — cam **(82.5, 18.9, 150.5)**, yaw **83°**, pitch **−4°**; `f04_studio_roof_ziggurat.png` — cam **(91.5, 18.9, 153.8)**, yaw **−132°**, pitch **−13°**
- **What's wrong:** The roof terrace is a giant bare pale slab. The "ridge rooflight" is a massive opaque dark-grey steel-sided bunker with a pseudo-reflective top (reads like a shed, not glass). Planters are walls of bright-green 20 cm cubes with visible seams. In the middle of the terrace sits a freestanding grey 7-step concrete "staircase" block (x 86..90, z 150..151.4) that looks exactly like a stair-to-nowhere, next to a 4×2×1 m grey slab box. None of the fine-voxel craft of the floors below reaches the roof.

### P1-29 · Flat roofs — raw, unguarded stair-to-roof openings across Bakeries, Gallery, Chinatown shops, Lofts, Fish/Sail and Studio
- **Parcels:** Bakery #15/#16/#17, Gallery #18, Shops #20–#29, Lofts #30–#34/#38, Fish #39, Sail #40, AI Studio roof, Bell Hall 13.2 roof terrace
- **Defect locations (examples):** Bakery #15 stair hole x 8.8..12.2, z 47.8..54.0 at y 21.4; Gallery stair hole x 56.8..60.2, z 77.8..84.0 at y 13.2; Shop #26 stair hole x 152.8..156.2, z 29.8..36.2 at y 14.8; Loft #34 stair hole x 38.8..42.2, z 161.8..168.0 at y 11.6; Bell roof terrace stair well x 84..87.4, z 92..97.8 at y 13.2
- **Screenshots:** `a51_bakery15_roof.png` — cam **(15.0, 23.1, 48.2)**, yaw **0°**, pitch **−11°**; `a59_gallery_roof.png` — cam **(61.0, 14.9, 80.0)**, yaw **0°**, pitch **−5°**; `b29_shop26_roof.png` — cam **(157.0, 16.5, 32.0)**, yaw **0°**, pitch **−7°**; `c48_loft34_roof.png` — cam **(47.0, 13.3, 162.0)**, yaw **0°**, pitch **−10°**; `e39_bell_roof_stair_opening.png` — cam **(87.5, 14.8, 96.8)**, yaw **−151°**, pitch **−22°**
- **What's wrong:** Every stair that reaches a roof punches a raw 3.4 × 5.8 m rectangular hole with square-cut edges, no curb/guardrail/hatch and no roof surface around it; the stair's last flight is visible as a chunky 20 cm block ramp. In a3/b29/c48 the hole shows the room ceiling/window panes below; at Bell Hall the roof-terrace stair well is surrounded only by chunky 20 cm posts/beams (e39).

---

## P2 — Minor visual polish

### P2-01 · Studio B1 — coarse concrete shell + near-black steel stairs vs. fine racks/tunnel
- **Area:** Studio B1, y 1.2..4.8, hall x 86..106 / z 128..150, tunnel x 93..99 / z 92..128
- **Screenshots:** `e29_b1_aisle.png` — cam **(93.1, 2.8, 130.3)**, yaw **0°**, pitch **−3°**; `e30_b1_hall_from_south.png` — cam **(90.0, 2.8, 149.0)**, yaw **155°**, pitch **0°**; `e33_b1_tunnel_stair_bottom.png` — cam **(94.8, 2.8, 103.0)**, yaw **167°**, pitch **14°**; `e34_b1_bell_stair_bottom.png` — cam **(96.0, 2.8, 101.5)**, yaw **180°**, pitch **14°**; `f03_b1_stair_b_corridor.png` — cam **(105.0, 2.8, 149.0)**, yaw **−160°**, pitch **8°**; `c29_b1_hall_overview.png` — cam **(88.2, 2.8, 147.6)**, yaw **145°**, pitch **−1°**
- **What's wrong:** The server racks and the striped service tunnel are lovely fine 6.7 cm work, but the hall ceiling/walls are a 20 cm concrete grid, and the three steel switchback stairs render as nearly pure black silhouettes (huge black wedge/tray shapes hovering at tunnel end and in the hall). Readability of the stair openings is poor.

### P2-02 · Bakery / Gallery / Chinatown shop / Loft roofs — bare 20 cm slab + brick parapet, zero rooftop dressing
- **Parcels:** #15–#17, #18, #20–#29, #30–#35, #38, #39, #40
- **Screenshots:** `a62_shop20_roof.png` — cam **(87.0, 10.9, 51.0)**, yaw **0°**, pitch **−18°**; `b19_shop22_roof.png` — cam **(137.2, 18.5, 14.0)**, yaw **0°**, pitch **−7°**; `b26_shop25_roof.png` — cam **(141.0, 14.1, 34.5)**, yaw **0°**, pitch **−12°**; `c41_loft30_roof.png` — cam **(12.6, 27.5, 134.0)**, yaw **0°**, pitch **−7°**; `c46_loft32_roof.png` — cam **(20.0, 22.1, 162.0)**, yaw **0°**, pitch **−12°**; `b33_shop28_roof.png` — cam **(152.0, 8.9, 50.0)**, yaw **0°**, pitch **−15°**
- **What's wrong:** Flat light-grey sidewalk-textured slab, thin brick parapet, completely empty — no rooftop plant, vents, skylights or roofing material change. They read as unfinished concrete pads with views.

### P2-03 · Fish & Sail roofs — 20 cm mint-slat roofs with open gaps exposing purlins
- **Parcels:** Fish Hall #39 (roof 12.2), Sail Hall #40 (roof 8.8)
- **Screenshots:** `d32_fish_roof.png` — cam **(140.0, 13.9, 149.6)**, yaw **0°**, pitch **−10°**; `d34_sail_roof.png` — cam **(137.0, 10.5, 164.5)**, yaw **0°**, pitch **−9°**; `f07_sail_roof_edge.png` — cam **(131.5, 10.5, 172.6)**, yaw **130°**, pitch **−6°**; `f08_fish_roof_edge.png` — cam **(131.0, 13.9, 156.0)**, yaw **107°**, pitch **−4°**
- **What's wrong:** Roof is 1.4 m-wide 0.2 m-thick mint planks separated by open gaps revealing wood purlins/brick below — reads as unfinished crate lid rather than corrugated metal roof.

### P2-04 · Lantern Gate north court — empty dark 2 m-wide wooden booth where the market stall should be
- **Parcel:** Lantern Gate court, **x 94..98, z 30..36, y 5.2..8.4**
- **Screenshots:** `e15_gate_north_stall_front.png` — cam **(96.0, 6.8, 36.0)**, yaw **180°**, pitch **7°**; `b05_gate_arcade_north.png` — cam **(96.0, 6.8, 25.4)**, yaw **0°**, pitch **8°**
- **What's wrong:** The central north stall is an empty dark timber walk-in closet (bare plank shelves, no goods/counter) whose interior camera sits inside it; flanked by the detailed FLOWERS/MEWS stalls it looks like an unfinished duplicate.

---

## What held up well (inspected, not flagged)

- **Painted Ladies interiors (#0–#14, all 3 rows, every floor):** genuinely fine 6.7 cm interiors — coffered dining ceiling with gasolier, oval table/chairs/china cabinet, panelled wainscot, brass stair balusters & newel lamps, kitchen with tiled splashback/sink/marble counters, parlour with carved fireplace/mantel, tufted settee, armchair, fern, drapes, bay windows. Stairs and landings connect cleanly; all probes settled on floors.
- **AI Studio floors 1–3 + light court + conference pods + lounges + slatted screens + switchback stair:** fine 6.7 cm throughout (slatted soffits, planted balustrades, spiral stair, archive cabinet). Only the roof and B1 shell slip into coarse.
- **Research Library (40..58 × 128..154):** outstanding — fine bookcase walls, reading tables/rugs, gallery balustrade, barrel vault with glazed strips and chandeliers; glazed skybridge to studio is fine. Ceiling sweep only found the intended ridge skylight.
- **B1 service tunnel & server racks:** fine 6.7 cm striped tunnel walls, arch ribs, ceiling/wall lights; fine perforated racks with amber LEDs and cable trays.
- **Cannery main hall, catwalks, racking, trusses, pendant lights, ship doors:** fine and atmospheric — only the two stairs (P0-2) and bare roof are bad.
- **Bell Hall exterior** (dome, copper roof, fine clock faces, south stone arch portal) and **Lantern Gate roofs / facades / Lantern Alley** are excellent fine voxel work.
- **Garden bridge, library skybridge, Pier 8 deck, Gate court FLOWERS/MEWS fine stalls:** clean.
- **Ceiling sweep:** no unintended open roofs/open-sky interiors found across all 42 parcels — every interior probe hit a ceiling ≤ 4.8 m except the Bell Hall clock shaft (P0-1), intentional court/atrium/stair voids, and the library ridge skylight.
- **Collision settle probes:** 64 probes run; 60 settled on their floor/roof/prop. The 2 Bell Hall clock-box probes fell 5.6 m (P0-1). The 2 Lantern Gate gallery probes at z 28.6–28.8 fell to the court only because they were deliberately parked 0.6–0.8 m beyond the 4 m-deep balcony over the open court (the balcony interior floor at z 24..28 is solid and fenced at z=28). No other floor punch-through found.

---

## Repro commands

```bash
cd /Users/exgota/.t3/projects/rumble
./run_slot -- node qa/playtest_audits/interiors_roofs/batch_a.mjs   # Painted Ladies, bakeries, gallery, gate-front shops (63 shots)
./run_slot -- node qa/playtest_audits/interiors_roofs/batch_b.mjs   # Lantern Gate + Chinatown shops 22-29 + alley (38 shots)
./run_slot -- node qa/playtest_audits/interiors_roofs/batch_c.mjs   # AI Studio, Library, B1, lofts, bridges (54 shots)
./run_slot -- node qa/playtest_audits/interiors_roofs/batch_d.mjs   # Bell Hall, Cannery, Fish, Sail, Pier 8 (35 shots)
./run_slot -- node qa/playtest_audits/interiors_roofs/batch_e.mjs   # roof fixes, close-ups, ceiling rays + 65 collision probes (46 shots)
./run_slot -- node qa/playtest_audits/interiors_roofs/batch_f.mjs   # final redo shots (8 shots)
./run_slot -- node qa/playtest_audits/interiors_roofs/ceiling_sweep.mjs
python3 qa/playtest_audits/interiors_roofs/make_sheets.py batch=A      # likewise B..F
```

**Report path:** `/Users/exgota/.t3/projects/rumble/qa/PLAYTEST_AUDIT_INTERIORS_ROOFS.md`
