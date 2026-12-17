# Rumble — Post-V7 Merged Gate & Vision Re-Audit (Bell Exchange)

- **Build:** `main` @ `91876ba` (all five V7 tracks M1/M2/P1/S1/S2 + WebGL2 RGBA32UI 256 MiB heap merged)
- **Date:** 2026-12-15
- **Live server:** existing Vite (`http://127.0.0.1:5173`, serves `91876ba`; boot draws 457 fine volumes / 243 templates)
- **Artifacts:** `qa/playtest_audits/v7_postfix/`
  - `frames/` — 188 re-crawl frames (`1280×720`, headless `chromium`, `--mute-audio`, pointer lock stubbed, `0` native calls, `0` console/page errors)
  - `sheets/sheet_01.png … sheet_30.png` — 2×3 labelled contact sheets (re-crawl)
  - `sheets/combat_sheet_01.png … combat_sheet_04.png` — WebGL2 combat/destruction proof frames captured on `91876ba` by `qa/verify_v7_combat_sweep.mjs` (`artifacts/v7_combat_sweep/`)
  - `manifest.json`, `recrawl.mjs`, `recapture_fix.mjs`, `v6_perf_a18pro_macbook.json`
  - Merged map-sweep frames: `artifacts/v7_map_sweep/merged/` (WebGPU + WebGL2, 0.000% neon-blue/violet)
- **Method:** every browser job run through `./run_slot -- node …` (1 slot). Every sheet and flagged frame inspected visually; no source files under `src/` or `worker/` were modified.

## Verdict

**P0: 0 remaining. P1: 7 remaining. P2: 6 remaining (incl. 1 new regression).** All three V6 audits' P0s are closed and visually confirmed; the interiors pass is the big win — all 22 coarse 20 cm interiors are now fine 6.7 cm kit, the bell tower clock room has a real floor and readable stair, the Cannery stairs are fine steel, the boundary horizon walls on N/W/S are coherent detailed facades, every canopy column stands on a built stone refuge, the Pier 8 crane stairs/deck are rebuilt fine, signage is real text, and all four combat P1s are fixed.

## Remaining P1 (7)

| # | Area | Status | Evidence | What's left |
|---|---|---|---|---|
| 1 | Loft #30 F3 stairwell (IR P1-15) | PARTIAL | `frames/IR_P1_15_loft30_f3.png`, `IR_P1_15_loft30_f3_stair.png` | Blue sky rectangle still visible through roof opening above stairwell |
| 2 | Loft #31 F1 stairwell (IR P1-16) | PARTIAL | `frames/IR_P1_16_loft31_f1.png` | Bright sky opening still visible at stairwell edge |
| 3 | Rooftop stair-to-roof openings (IR P1-29) | PARTIAL | `frames/IR_P1_15_loft30_roof.png`, `IR_P1_15_loft30_f3.png` | Most flat roofs now clean (bakery/gallery/shop/loft34/35), but Loft30/31 stairwell still punches to open sky |
| 4 | Painted Ladies front gable (IR P1-27) | PARTIAL | `frames/IR_P1_27_v00_gable_close.png` | Roof solid, twin brick chimney, fine rail, hole closed — but front gable is still a coarse stair-stepped dark slab silhouette |
| 5 | SoMa alley stairs (SE D10) | PARTIAL | `frames/SE_D10_loft32_alley_east.png`, `SE_D10_loft34_35_alley.png`, `SE_D10_loft30_alley_east.png` | Now finished fine stone flights with handrails (no raw 20 cm, no wall intersection), but still protrude into the 4 m loft32 / loft34-35 alley gaps |
| 6 | East horizon (SE D12) | PARTIAL | `frames/SE_D12_east_block_quay.png`, `SE_D12_east_block_corner.png`, `SE_D12_east_open_horizon.png` | South corner now finished fine facade; block still stands isolated in the bay with open sea south of z=60 |
| 7 | SE water plane seam (SE D13) | PARTIAL | `frames/SE_D13_se_quay_edge.png`, `SE_D13_se_corner_close.png` | Stepped 20 cm shoreline fixed (railed paved quay terrace), but a thin horizontal water-plane seam/band is still visible from the quay edge |

## Remaining P2 (6)

| # | Area | Status | Evidence |
|---|---|---|---|
| 1 | IR P2-02 bare flat roofs (+ Studio terrace pale slab) | STILL | `sheets/sheet_04..09`, `sheet_14/15` |
| 2 | IR P2-03 Fish/Sail mint-slat roofs with open pink gaps | STILL | `frames/IR_P2_03_fish_roof.png`, `IR_P2_03_sail_roof.png` |
| 3 | IR P2-04 Lantern Gate north-court dark empty booth | STILL | `frames/IR_P2_04_gate_north_stall_front.png` |
| 4 | SE D15 opening-cover stalls (gate north slatted box, west plaza standalone storefront slice) | PARTIAL/STILL | `frames/SE_D15_gate_cover_north_side.png`, `SE_D15_cover_west_from_west.png` |
| 5 | Combat D13 Vortex Core VFX | NOT RE-AUDITED | `artifacts/v7_combat_sweep/` has no Vortex capture on `91876ba` |
| 6 | **NEW regression** — `verify_v4_integrated_mvp.mjs`: "Six clock tiers give 36 ticks of warning" FAIL | FAIL | 8 warnings instead of 6 (all dropTick 1396 = +36 ticks; 2 extra warnings have `memberId: -1` from fractured fragments). 48/49 checks passed; all other 48 pass |

## Fixed and visually confirmed

### Interiors & Roofs
- **P0-1** Bell Hall clock room floor + stair: FIXED — chevron steel floor, 3/3 collision probes dy 0.0, readable dark-steel stair to upper deck (`sheet_01`).
- **P0-2** Cannery east/west stairs: FIXED — fine steel flights with stringers, handrails, landings, solid wall/floor contact (`sheet_01/02`).
- **P1-01…P1-22** Bakery #15–17, Gallery #18, Shop #20–29, Loft #30–35/#38, Fish #39, Sail #40, B1: FIXED — all now 6.7 cm interiors with framed windows/muntins, pendants, counters, shelves, furniture, fine stairs (`sheet_02..11`, `sheet_14`).
- **P1-23** Lantern Gate upper halls / stairs: FIXED — red lacquer colonnades, lattice screens, fine balustrades (`sheet_11/12`).
- **P1-24** Gate bar/stools/court tables: FIXED — fine bar with brass rail, red stools, MEWS/FLOWERS stalls (`sheet_12`).
- **P1-25** Bell Hall interior: FIXED — fluted black/gold columns, stone floor, iron balustrades, fine stairs (`sheet_12/13`).
- **P1-26** Bell gallery guard rail: FIXED — iron baluster balustrade on all atrium edges (`sheet_13/14`); 27/27 guard probes blocked in `v7_map_sweep`.
- **P1-28** AI Studio roof: FIXED — opaque bunker replaced by open steel-framed slatted rooflight, planters are stone boxes with voxel planting, ziggurat removed (`sheet_15/16`).
- **P1-27/29** Victorian roofs: most fixed — solid slate roof, twin brick chimney, painted rail, hole closed; gable slab remains (P1 #4).

### Streets & Edges
- **D01/D02/D03** N/W/S horizon walls: FIXED — contiguous detailed multi-storey facades with real storefronts, awnings, cars; seams gone, ground/slope junction clean (`sheet_17..20`). `SE_D01_N_seam_x60.png` camera sits inside a foreground stall (invalid pose); no seam visible in N-wide/N-close.
- **D04** Canopy columns (8 in carriageway): FIXED — columns seated on raised stone refuge islands/benches; east-canopy columns clear of double-yellow on paving (`sheet_20..22`).
- **D05** Pier 8 crane stairs & pier 2 base: FIXED — fine riveted steel stair tower with railings/landings on masonry plinth (`sheet_22`).
- **D06** Pier deck: FIXED — unified warm timber plank deck, no void lanes/comb teeth, tight hinge lines (`sheet_23`).
- **D07** Gibberish signage: FIXED — real `MARKET` fascia, blank ornamental bakery fascia with cross medallions, no hash-stroke glyphs (`sheet_23/24`).
- **D08** Fish Hall awning: FIXED — continuous teal framing/valance with clean brackets, no rod over doorway (`sheet_24/25`).
- **D09** Coarse SoMa/waterfront/Victorian flanks: FIXED — fine dark-steel/glass library with `SOMA` sign, fine teal Fish Hall, fine brick lofts, fine clapboard Victorian flanks with cornice/trim (`sheet_25..27`, `sheet_16/17`).
- **D11** Shop 27 rear + Lantern Alley fire escapes: FIXED — clean red/gold rear storefront with interior; fire escapes slim against upper walls, ground alley clear (`sheet_27`).
- **D14** `BELL` sign backside: FIXED — opaque iron back plate added in `src/voxel/fine_urban_cohesion.ts:376`; no reversed glyphs in any frame.
- **D16** Coarse interior stairs seen through fine doorways: FIXED — interiors now fine (`sheet_24`).

### Combat, Portals, Vehicles, Destruction (`combat_sheet_01..04`, `verify_v7_combat_sweep` + `verify_v7_portals_holes_cars`)
- **D01** Portal view: FIXED — linked portal shows live street through oval, voxel-scale detail check passes.
- **D02** W walk-through: FIXED — 1 traversal, 1.15× exit speed, 0 frames in solid, ends 13.86 m past exit.
- **D03** Grapple facade stop: FIXED — stops outside wall (nearest centre 0.65 m, eyeInSolid 0); close-up frame shows facade, not inside.
- **D04** Structural collapse: FIXED — Shop 20 post: 346 voxels, 3 warnings, 5 islands, 3 cascades; Painted Lady facade: 1207 voxels, 16 warnings, 13 islands, 16 cascades; wreckage visibly detached.
- **P2** carbine brick chips/sparks & vehicle dents, cable-car rocket derail, crater scorch coherent patch (agreement 0.844), indoor/close mortar never blacks out, death cam outside wall (reach 4.71 m), cutter no-overheat on open air, portal edge slide + film, Bell pier damage 159 voxels — all PASS and/or visually confirmed.
- **Combat sweep 37/39:** the two "FAIL" lines are baseline-comparison skips (`skipped: pass --baseline=…`), not failures.

## Merged gate results on `91876ba` (this machine, Apple M-series mini)

| Suite | Result | Key figures |
|---|---|---|
| `verify_v7_map_sweep.mjs --label merged` | **24/24 PASS** | 0.000% neon blue/violet both backends; 457 fine volumes; 15 collision probes settled; 27/27 guard probes blocked; 0 native pointer lock |
| `verify_v7_combat_sweep.mjs` | **37/39** (2 baseline skips) | portal 1 traversal 4.2→4.83 m/s; collapse 3/16 cascades; crater agreement 0.844; death cam reach 4.71 m |
| `verify_v7_portals_holes_cars.mjs` | **31/31 PASS** | portal film mean diff 68.3; kerf 22/23 rays; 66 voxels; derail + holed 1 |
| `verify_v6_cow_instancing_perf.mjs --label v7_merged` | **42/42 PASS** | WebGPU ultra 13.16–21.50 ms; laptop-high 7.68–12.71 ms; WebGL2 ultra 21.37–29.39 ms; mobile 9.76–10.63 ms; fine heap 58,980,996 B (56.25 MiB; dense 199.67 MiB); entity heap 73.00 MiB; 200 instances add 166,184 B heap; 0 native pointer lock |
| `verify_v5_weapons_ammo.mjs` | **PASS** | hero sheet 0.000% neon; 0 pointer lock; 0 console/page errors |
| `verify_v4_integrated_mvp.mjs` | **48/49** | FAIL: clock tier warnings 8 vs expected 6 (all +36 ticks; 2 extra `memberId:-1` warnings) — new regression |
| `verify_v4_online_duel.mjs` | **24/24 PASS** | 0 console/page errors; note `qa/verify_v5_online_duel.mjs` does not exist — the online duel script is `qa/verify_v4_online_duel.mjs` |

## Whiteboard refresh

`node research/build_design_board.mjs` → exit 0, esbuild done 55 ms, wrote `research/design_reference_board.html` **34.71 MB (36,399,387 bytes)** · 134 items · images 33.80 MB · audio 238 KB · 3D bundle 612 KB.

## Apple A18 Pro (MacBook, `ssh peer`, 8 GB RAM, macOS 27.2) hardware benchmark

Synced `~/rumble-bench/` (18 MB source + 114 MB `node_modules`, no `--delete`). Node v26.14.0, Playwright chromium from cache; headless, muted, pointer lock stubbed. `qa/verify_v6_cow_instancing_perf.mjs --label a18pro_macbook` → **42/42 PASS**, `plCalls 0`, 0 console/page errors. Raw JSON copied to `qa/playtest_audits/v7_postfix/v6_perf_a18pro_macbook.json`.

Median GPU frame (ms) per pose, and 200-instance base/load/blast:

| Config | Res | lantern_alley | painted_ladies | studio | bell | quay | aerial | inst base / load / blast | Checks |
|---|---|---:|---:|---:|---:|---:|---:|---|---:|
| **WebGPU desktop-ultra** | 1920×1080 | 42.42 | 37.08 | 28.63 | 24.85 | 43.10 | 38.47 | 45.02 / 44.41 / 44.90 | all PASS |
| **WebGPU laptop-high** | 1600×900 (0.9) | 15.51 | 18.12 | 15.43 | 13.88 | 19.58 | 23.83 | 16.38 / 15.80 / 16.00 | all PASS |
| **WebGL2 desktop-ultra** | 1920×1080 | 54.54 | 54.27 | 45.96 | 41.34 | 48.92 | 73.29 | 93.48 / 78.32 / 78.87 | all PASS |
| **WebGL2 mobile-webgl2** | 1280×720 (0.6) | 19.94 | 20.12 | 21.06 | 18.96 | 21.86 | 19.51 | 19.87 / 19.07 / 20.65 | all PASS |

Peak memory: fine sparse heap **58,980,996 B (56.25 MiB)** for 243 templates vs 199.67 MiB dense; entity heap **73.00 MiB** allocated (capacity 76,546,048 B), 529 entities (0 over budget); 200-instance copy-on-write peak 12 templates / 166,184 B added. At desktop-ultra WebGPU the A18 Pro is roughly 1.5–1.9× slower than the Mac mini; laptop-high WebGPU is 13.9–23.8 ms across all poses; WebGL2 mobile-webgl2 holds ~19–22 ms.

## New regressions observed in V7

1. `verify_v4_integrated_mvp.mjs` clock-tier warning count: 8 warnings (6 tiers + 2 `memberId:-1`) fails the `length === 6` assertion; collapse itself still fires at +36 ticks.
2. Cosmetic: several exterior re-crawl cameras that used to clip (loft35 west, library north) now stand flush against the new fine facades — not a game defect, just pose overlap at the original audit stations.
