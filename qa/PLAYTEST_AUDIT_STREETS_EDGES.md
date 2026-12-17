# Playtest Audit — Streets, Edges, Storefronts & Waterfront (Bell Exchange)

**Target:** `main` @ `d41ed46` — *feat: merge six V6 tracks with sparse 4x4x4 entity bricks and 256 entity rows*  
**Build served by:** live Vite dev server, `http://127.0.0.1:5173/?inspect&offline=1&nolock=1` (verified HTTP 200)  
**Backend observed:** WebGPU (`apple metal-3`), quality `desktop-ultra`, 5,969,676 solid voxels, 9,484 chunks, 594,406 quads, 273 fine volumes / 151 fine templates on boot.  
**Viewport:** `1280 × 720` for every still, 34–78° vertical FOV, camera eye = `street(x) + 1.65 m` (or `+1.65 m` over pier deck at `y = 2.8`).  
**Date:** 2026-12-15  
**Auditor role:** brutal, zero-mercy human-emulating vision QA playtester.

---

## 1. Verdict & Defect Counts

**Verdict: NOT shippable as a cohesive city block.** Bell Exchange has genuinely strong hero assets (Bell Hall, Cannery, SoMa studio, Lantern Gate, fine Nob Hill fronts), but the perimeter is a set of fake storefront walls that fall apart at seams, 8 of 16 tram-canopy columns stand in live traffic lanes (two directly on the double-yellow centreline), the Pier 8 crane access stairs are an exploded mass of 20 cm voxel slabs, and most SoMa/waterfront lots plus every Victorian flank are still bare 20 cm masonry boxes.

| Severity | Defect classes | Headline |
|---|---:|---|
| **P0** | **5** | Fake map-edge walls/seams on N, W, S; 8 canopy columns in carriageway/on centreline; exploded Pier 8 crane stair towers |
| **P1** | **8** | Pier deck patchwork/gaps; gibberish hash-stroke signage on 13 parcels; fish-hall awning seam & loose braces; coarse 20 cm SoMa/waterfront/Victorian flanks; 4 alley-blocking 20 cm staircases; shop-27 fire escape across storefront; incomplete/floating east horizon block; SE stepped shoreline & water-plane seams |
| **P2** | **3** | Freestanding opening-cover “market” slabs; mirrored `BELL` street-sign backside; coarse 20 cm interior stair flights visible through fine doorways |
| **TOTAL** | **16 defect classes** | **5 P0 / 8 P1 / 3 P2** |

### Quantified sub-instances
- **4** fake perimeter walls / horizon continuations (N `z=0`, W `x=0`, S `z=179.2`, E `x=192` partial).
- **2** exposed raw 20 cm horizon-block seams with stair-stepped black arch cutouts: N at `x=60`, S at `x=60` (plus abrupt block terminations N `x=180`, S `x=120`, E block end `z=60`).
- **8 / 16** tram-canopy columns inside live carriageway: 4 in tram tracks/road, 4 in cab road (2 literally on the double-yellow line).
- **13 parcels** with hash-stroke gibberish fascia/blade lettering: 3 bakeries + 10 Chinatown shops.
- **4** SoMa alley passages obstructed/collided by raw 20 cm exterior stairs.
- **9** coarse 20 cm building exteriors on SoMa/waterfront (lots 30, 31, 32, 34, 35, 38 lofts; 33 library; 39 fish hall; 40 sail hall) + **15** Victorian houses whose side/rear walls are plain 20 cm boxes while their fronts are fine.
- **2** freestanding 2.6 m-tall opening-cover installations wrapped as storefront slices.

---

## 2. Method & macOS Safety Compliance

- **Only headless Chromium** via Playwright `chromium.launch({ headless: true, channel: 'chromium', args: ['--mute-audio', '--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'] })`.
- **Pointer lock blocked** in every browser context with `addInitScript(() => { Element.prototype.requestPointerLock = () => Promise.resolve(); })`; URL also carried `?nolock=1`. No visible window, no OS mouse capture, no audio.
- Every browser job was run through `/Users/exgota/.t3/projects/rumble/run_slot -- node <script>`.
- **No game source files were edited.** All writes are confined to `/Users/exgota/.t3/projects/rumble/qa/playtest_audits/streets_edges/` and this report.
- Camera pose = `window.rumble.surveyView(surveyFrom, surveyTo, fov)` in inspection mode; all overlays hidden only via DOM `style.display = 'none'` on non-canvas children so screenshots show the raw scene.
- `18` `requestAnimationFrame`s per still for temporal convergence. Console errors: `0` during the 150-shot crawl.

### Volumetric crawl totals
| Pass | Entries | Valid eye-level frames | Discarded probes |
|---|---:|---:|---:|
| Initial 150-shot crawl (`crawl.mjs`, 25 contact sheets) | 150 | 141 | 9 (`#010, #031, #042, #061, #078, #105, #106, #108, #109` — camera inside solids/walls; excluded or re-shot) |
| Targeted follow-up (`extra.mjs`, 13 sheets) | 75 | 69 | 6 (inside lots; re-shot in final pass) |
| Final corrections & comparison (`finalize.mjs`, 12 frames) | 12 | 11 | 1 (`fin_water_seam_quay` inside loft38; replaced by #150/#020) |
| **Total** | **237** | **221 valid frames** | **16 discarded** |

**221 valid eye-level frames at 219 distinct `(x,z)` camera stations**, 38 input contact sheets (25 crawl + 13 follow-up), 1 side-by-side VisDev comparison board, and 35 defect derivatives/crops. Every single sheet and defect derivative was inspected visually.

### Evidence locations
- Root: `/Users/exgota/.t3/projects/rumble/qa/playtest_audits/streets_edges/`
  - `crawl.mjs`, `extra.mjs`, `finalize.mjs`, `crawl_meta.json`, `extra_meta.json`, `final_meta.json`
  - `shots/` — 150 full-res initial frames (`NNN_id.png`)
  - `extra_shots/` — 75 follow-up frames
  - `final_shots/` — 12 final correction frames
  - `sheets/sheet_01.png … sheet_25.png`, `extra_sheets/extra_01.png … extra_13.png`
  - `compare_visdev_vs_game.png`
  - `defects/f01…f17` — labelled full-res defect closeups / montages

### Coordinate convention
All positions below are **survey metres** `(x, y, z)` as used by `city_survey.ts` (`ORIGIN_X=-96`, `ORIGIN_Z=-105.6`, `street(x)=5.2` on the level, climbing to `14.2` at `x≤10`, falling to `2.8` at `x≥156`). World = `(x-96, y, z-105.6)`. Yaw: `0°=north(-Z)`, `90°=east(+X)`, `180°=south(+Z)`, `-90°=west(-X)`; pitch positive = up.

---

## 3. Coverage Map (219 distinct stations)

| Zone | Stations (valid) | What was checked | Sheets |
|---|---:|---|---|
| **Perimeter N/W/S/E, all ends & corners** | 34 | Looking straight across N `z=0` (x=4,56,60,65,96,120,150,174), W `x=0` (z=4,20,30,59,60,88,119,150), S `z=179.2` (x=40,60,90,114,118,120,140,174,176), E `x=192` from quay/pier, and all corners | `sheet_01–02`, `extra_01–04`, `final` |
| **Nob Hill: painted ladies, bakeries, gallery, crest** | 31 | Rows z8–22 and z28–42 (N/S faces, gables, alley z22–28), bakeries z46–56 (N/S faces, west gables, gap x22–26, west cover), gallery x56–66 (N/E/W), crest paving z57–114, hill slope | `sheet_03–06` |
| **Chinatown: Lantern Gate + 10 shops + alleys** | 38 | Gate N/S/W/E, portals, arcade, courtyard; shops 20–29 all N/S faces; alleys x148–152 and x162–166 lantern alley (both directions); rear east shop27 x188; quay edge | `sheet_06–10`, `extra_05`, `extra_07–09`, `extra_11` |
| **SoMa: studio, library, lofts, fish, sail** | 43 | Studio 4 faces + doorway; library 4 faces + east stair; lofts 30,31,32,34,35,38 (N/S/E faces); alleys x18–22, x32–38, x36–40, x56–60; fish 4 faces + south shades; sail S face + steps; fish/sail street | `sheet_10–14`, `extra_08–10`, `extra_13` |
| **Bell Hall island & 4 tram/cab canopies** | 44 | Hall N/S/E/W faces + 4 diagonal corners; each canopy from ≥4 sides; every column base measured against `tramCircuit` / `cabCircuit` and photographed | `sheet_14–17`, `sheet_19`, `extra_06–08` |
| **Overhead crossings / skybridges / gantry** | 18 | Garden Bridge underside + sides + south junction; Lib–Studio glass bridge; Studio–Fish glass bridge; Gate–Shop iron bridge; Bakery–Gallery iron bridge; Pier crane gantry from pier 0/1/2 | `sheet_15–16`, `sheet_18–19`, `sheet_21–22`, `extra_12` |
| **Waterfront: Cannery, Pier 8 (3 decks), quay, shoreline** | 27 | Cannery 4 corners + 4 faces; pier 0 land approach + on-deck + hinge lines x166/169.8/173.8 + all edges; pier 1 both ends; pier 2 both ends; quay z64→z177; open-water horizon; SE corner | `sheet_22–25`, `extra_12–13`, `final` |
| **Total** | **221 frames / 219 stations** | | 38 sheets |

---

## 4. Side-by-Side vs VisDev 1 Reference

Board: `/Users/exgota/.t3/projects/rumble/qa/playtest_audits/streets_edges/compare_visdev_vs_game.png`  
Reference: `/Users/exgota/.t3/projects/rumble/research/visdev/visdev_1_sf_establishing.jpg`

**What VisDev 1 establishes:** warm golden-hour marine haze, steep narrow canyon with continuous 4-storey Painted Lady/Victorian street walls tight on both sides, a cable car on dual centre tracks, Transamerica pyramid framed on the vanishing point, Bay Bridge fading in the haze, wet reflective asphalt, overhead catenary wires.

**Where the build meets it:** the fine 6.67 cm architecture reads well where it exists — Bell Hall (#090–#097, #102/#103), the Cannery’s red brick + arched steel windows + sawtooth corner (#128–#135), the Loft/Studio glass curtain wall (#064–#067, #089), Lantern Gate (#036–#043), and fine Nob Hill fronts (#017–#020, #057–#060). Actual English signage that works: `NEWS`, `FLOWERS`, `CAFE`, `MARKET`, `MUNI`, `SOMA`, front-facing `BELL`.

**Where it breaks cohesion (tie to defects below):**
1. **No horizon continuity.** The reference has depth layers (street → Transamerica → Bay Bridge). The game replaces the N/W/S map edges with flat 60 m pastel storefront billboards at 0–14 m (D01–D03); the east horizon has only one submerged block and open water seams (D12–D13).
2. **Foreground flank walls are bare boxes.** Crest views (#016, #035) are dominated by a plain beige 20 cm flank on the left and the fake horizon wall behind rather than tightly framed Painted Ladies; contrast with the reference’s detailed side elevations (D09).
3. **Street furniture sits in the street.** Columns in the tram/cab lanes and double-yellow line (D04) destroy the reference’s clean street section.
4. **Material palette on Pier 8 is candy-striped** orange/blue/cream 20 cm planks, far from weathered timber (D06), and the crane access stairs are an unbuilt-looking voxel pile (D05).
5. **Default daylight (weather 0) is cold noon blue** rather than golden-hour warm haze; lighting mood is a deliberate setting, noted as art-direction divergence, not counted as a geometry defect.

---

## 5. P0 Defects (5 classes)

### D01 — Fake north map-edge wall + exposed coarse seam at `x=60` (P0)
- **Location (survey):** north edge plane `z=0`, spanning `x=0…180` (three 60 m storefront blocks centred x≈30/90/150, depth back to `z=-24`); seam at `x=60, z=0, y≈5…17`.  
  **World:** `z=-105.6`, `x=-96…84`; seam world `(-36, 5…17, -105.6)`.
- **Camera poses:** `ext_N_boundary_x96_wide`: survey `(96,14)`, yaw `0°`, pitch `0°`, fov 72 → world `(0, 6.85, -91.6)`; close `(96,7)` yaw `0°`, pitch `+2°`; seam `fin_N_seam_x60_valid`: survey `(56,5)`, yaw `8°`, pitch `0°`, fov 74 → world `(-40, y, -100.6)`.
- **Evidence:**  
  `/Users/exgota/.t3/projects/rumble/qa/playtest_audits/streets_edges/defects/f01_north_edge_wall_seam_x60.png`  
  `/Users/exgota/.t3/projects/rumble/qa/playtest_audits/streets_edges/defects/f01b_north_wall_wide.png`  
  `extra_shots/001_ext_N_boundary_x96_wide.png`, `extra_shots/002_ext_N_boundary_x96_close.png`, `extra_shots/006_ext_N_east_end.png`, `final_shots/fin_NE_corner_water.png`
- **What is wrong:**  
  - A flat 6-storey pastel storefront wall is pasted across the entire north boundary at `z=0`. From the road end at `(96,14)` it fills the full 72° frame with no roof/sky, no side street, no continuation, and no entrance steps; from `(96,7)` it is a curtain 7 m away. Its shop bays are closed glazing/brown bulkheads rendered into a single flat plane.
  - At `x=60` the two adjacent horizon blocks have different base heights (`y=10` vs `y=4.8`) and do not join: the raw **20 cm massing side wall** of block 1 is exposed, showing a giant white tile grid and a **stair-stepped black arch cutout** beside the fine wall of block 2, with a vertical seam/depth mismatch.
  - At the NE corner (`x=180, z=0..-24`) the third block ends in raw 20 cm tiled side wall then open water/bay bridge; the map corner is unfinished (`fin_NE_corner_water.png`).
- **Code pointer:** `src/game/city/exchange_scenery.ts:11–46` (`extendCityView`, blocks at `point(30,10,-12)`, `point(90,4.8,-12)`, `point(150,4.8,-12)`), `horizonMassing()` at lines 84–142 (black vault cutouts at 20 cm).

### D02 — Fake west map-edge wall directly abutting crest/hill (P0)
- **Location (survey):** plane `x=0`, `z=-1…179` (three 60 m blocks at `z≈29/89/149`, base `y=13.8`).  
  **World:** `x=-96`, `z=-105.6…73.6`.
- **Camera poses:** `ext_W_boundary_z88_wide`: survey `(8,88)`, yaw `-90°`, pitch `+2°`, fov 72 → world `(-88, 15.85, -17.6)`; seams `(8,59)` and `(8,119)`, yaw `-90°`, pitch `0°`; base `(6,95)`, yaw `-80°`, pitch `-2°`.
- **Evidence:**  
  `defects/f02_west_edge_wall.png` (`extra_shots/007_ext_W_boundary_z88_wide.png`)  
  `defects/f02b_west_edge_meets_slope.png` (`final_shots/fin_west_border_base.png`)  
  `extra_shots/009_ext_W_seam_z119.png`, `extra_shots/010_ext_W_north_corner.png`, `extra_shots/075_ext_nob_west_wall_slope.png`
- **What is wrong:** A continuous pastel shopfront wall spans the full west edge 2–8 m west of the crest paving, with flat dark glazing and no doors/steps; at its base the sloping stone crest simply runs into the flat blue-grey tiled plinth, with a hard triangular cut where ground meets podium. From the crest `(8,88)` it fills the entire frame — the player reads it as a building across a nonexistent street, not a district edge.
- **Code pointer:** `exchange_scenery.ts:39–42` (`place(point(-12, 13.8, 29+60*i), Math.PI/2)`), `horizonStreetWall()`.

### D03 — Fake south map-edge wall, seam at `x=60`, abrupt termination at `x=120` (P0)
- **Location (survey):** plane `z=179.2`, blocks spanning `x=0…60` and `x=60…120` (fronts at `z=179.2`, massing to `z=203.2`); exposed coarse side seam at `x=60, z=179.2, y≈4.8…14`; east block ends at `x=120` into water.  
  **World:** `z=73.6`, `x=-96…24`; seam `(-36, 4.8…14, 73.6)`; end `(24, y, 73.6)`.
- **Camera poses:** `fin_S_edge_x40`: survey `(40,174.3)`, yaw `180°`, pitch `+2°`, fov 72 → world `(-56, 9.1, 68.7)`; `ext_S_seam_x60`: `(60,172)` yaw `180°` pitch `0°`; `ext_S_east_end_x120`: `(114,170)` yaw `180°` pitch `0°`; `fin_S_edge_open_east`: `(118,172.5)` yaw `160°` pitch `-1°`.
- **Evidence:**  
  `defects/f03_south_edge_wall_seam_x60.png` (`extra_shots/012_ext_S_seam_x60.png`)  
  `defects/f03b_south_edge_end_x120.png` (`extra_shots/014_ext_S_east_end_x120.png`)  
  `extra_shots/011_ext_S_boundary_wide_x90.png`, `final_shots/fin_S_edge_x40.png`, `final_shots/fin_S_edge_open_east.png`
- **What is wrong:** Same 60 m pastel storefront billboard wall across the south edge. At `x=60` the raw 20 cm blue-grey tiled massing side wall (with another stair-stepped black arch) is exposed beside the fine shopfront, with a visible vertical seam. At `x=120` the pastel storefront row ends in a crisp vertical cut and drops straight to open water/paving with no return wall, no quay wall and no horizon continuation; the paving simply stops into the bay.
- **Code pointer:** `exchange_scenery.ts:43–44` (`place(point(30,10,191.2), Math.PI)`, `place(point(90,4.8,191.2), Math.PI)`).

### D04 — Tram/cab canopy corner columns stand in live carriageway (8 columns, 2 on double-yellow centreline) (P0)
- **Locations (survey column centres, all `y=5.2` base; world `y=5.2`):**

| Canopy | Column survey `(x,z)` | World `(x,z)` | Road measurement |
|---|---|---|---|
| North canopy `[96,62.8]` | `(89.4, 67.2)` SW | `(-6.6, -38.4)` | `tramOffset = -2.8` inside tram road (half-width 3.6) |
| North canopy | `(102.6, 67.2)` SE | `(6.6, -38.4)` | `tramOffset = -2.8` inside tram road |
| South canopy `[96,113.2]` | `(89.4, 108.8)` NW | `(-6.6, 3.2)` | `tramOffset = -2.8` inside tram road |
| South canopy | `(102.6, 108.8)` NE | `(6.6, 3.2)` | `tramOffset = -2.8` inside tram road |
| West cab canopy `[71.8,88]` | `(75.2, 80.4)` NE | `(-20.8, -25.2)` | `cabOffset = 2.0` inside cab road (half-width 3.0) |
| West cab canopy | `(75.2, 95.6)` SE | `(-20.8, -10.0)` | `cabOffset = 2.0` inside cab road |
| East cab canopy `[120.2,88]` | `(116.8, 80.4)` NW | `(20.8, -25.2)` | `cabOffset = 2.0` — **on double-yellow centreline** |
| East cab canopy | `(116.8, 95.6)` SW | `(20.8, -10.0)` | `cabOffset = 2.0` — **on double-yellow centreline** |

- **Camera poses / evidence:**  
  `extra_shots/044_ext_ce_corner_nw.png` `(114,77.5)` yaw `136°` pitch `-14°` — column plinth sits on wet asphalt with double-yellow line running into its base.  
  `extra_shots/045_ext_ce_corner_sw.png` `(114,98.5)` yaw `44°` pitch `-14°` — same at `(116.8,95.6)`.  
  `extra_shots/032_ext_cn_corner_nw.png` `(87.5,65.5)` yaw `132°` pitch `-14°` — column base on wet asphalt with tram rail curving next to it.  
  `extra_shots/033_ext_cn_corner_ne.png` `(104.5,65.5)` yaw `-132°` pitch `-14°`; `extra_shots/034_ext_cs_corner_nw.png` `(87.5,112)` yaw `31°`; `extra_shots/035_ext_cs_corner_ne.png` `(104.5,112)` yaw `-31°`.  
  `shots/099_canopy_north_from_east.png`, `shots/102_canopy_south_from_west.png`, `shots/098_canopy_north_from_west.png`.  
  Montage: `defects/f04_canopy_columns_in_road.png`.
- **What is wrong:** The 4 outer profiles stand on paving, but every road-facing corner column base sits directly on the asphalt/tram/cab lane; the east canopy’s two columns are planted on the double-yellow centreline where cabs drive (`shots/041`, `extra_shots/039`, `extra_shots/040` show cabs passing beside/through the canopy shadow line). The light paving pad stops inside the column line, leaving plinths stranded in the road with no curb, island, bollards or refuge.
- **Code pointer:** canopy placement `src/voxel/fine_bell_waterfront.ts:679–685` (`tramCanopy(14,9.6)` at `[96,62.8]`, `[96,113.2]`; `tramCanopy(16,7.6)` at `[71.8,88]`, `[120.2,88]`), with post loop at lines 582–587; no station/refuge slab is ever built around them.

### D05 — Pier 8 crane access stairs & base platforms are exploded 20 cm voxel slabs (P0)
- **Location (survey):** two coarse stair towers/platforms around the crane legs: `x=173.2…178.8`, `z=89…93` (pier 0) and `z=118…122` (pier 2), `y≈2.8…12.6`; crane frames at `(176,94)` and `(176,118)`.  
  **World:** x `77.2…82.8`, z `-16.6…-12.6` and `12.4…16.4`.
- **Camera poses:** `ext_pier_crane_stairs_full`: survey `(170,86)`, yaw `135°`, pitch `+8°`, fov 74, yOverride 2.8 → world `(74, 4.45, -19.6)`; `ext_pier2_crane_base`: `(176,122)`, yaw `0°`, pitch `-2°`; `ext_pier0_deck_east_end`: `(178,88)` yaw `-90°`.
- **Evidence:**  
  `defects/f05_crane_stairs_full.png` (`extra_shots/068_ext_pier_crane_stairs_full.png`)  
  `defects/f05b_crane_base_pier2.png` (`extra_shots/067_ext_pier2_crane_base.png`)  
  `shots/126_crane_gantry_from_pier0.png`, `shots/139_pier0_deck_east_end.png`, `shots/141_pier0_deck_north_edge.png`, `shots/143_pier1_north_look.png`, `shots/145_pier2_look_west.png`, `extra_shots/066_ext_pier0_west_edge_teeth.png`
- **What is wrong:** The red gantry frames/hook are fine, but the access stairs are built from raw 20 cm `b.stairs` cores that sit alongside/beside the fine crane with no matching fine skin. Result: a chaotic upward zigzag of disconnected light-blue/steel/wood slabs with **0.4 m step gaps, missing stringers/rails, floating landing blocks and beige planks poking through the gantry top**. On pier 2 the base is a bare 5.6 × 4 × 0.4 m dark-blue box slab with a notched top, overlapping deck planks and a crooked wooden post; on pier 0 the staircase descends right across the hinged leaves and blocks the view from every pier 0/1/2 angle.
- **Code pointer:** `src/voxel/city_waterfront.ts:65–82` (coarse `b.box(173.2,2.8,z,178.8,3.2,z+4,iron)`, `b.stairs(174.2, 2.8+i*4, z-1, steel)`, post at `177.5`), while `src/voxel/fine_bell_waterfront.ts:1305–1312` (`craneFrame`) only builds the laced legs/girder and never covers the stairs/platform.

---

## 6. P1 Defects (8 classes)

### D06 — Pier 8 deck & hinged leaves: candy-stripe 20 cm patchwork, missing planks, comb-tooth edges (P1)
- **Location (survey):** all three decks — pier 0 `x160…182, z80…96`; pier 1 `x182…190, z76…102`; pier 2 `x160…184, z116…126`; hinge lines at `x=166, 169.8, 173.8` on pier 0.  
  **World:** x `64…94`, z `-29.6…-3.6` and `10.4…20.4`.
- **Camera poses:** `(164,84)` yaw `90°` pitch `-14°`; `(168,91)` yaw `90°` pitch `-14°`; `(170,86)` yaw `75°` pitch `-12°`; `(166,80)` yaw `140°` pitch `-8°`; all `yOverride=2.8`, eye `4.45`.
- **Evidence:**  
  `defects/f06_pier_deck_patchwork.png` (`extra_shots/066_ext_pier0_west_edge_teeth.png`)  
  `defects/f06b_pier_deck_gaps.png` (`extra_shots/065_ext_pier0_deck_gap.png`)  
  `shots/137_pier0_hinged_leaves.png`, `shots/138_pier0_hinge_joint_close.png`, `extra_shots/063_ext_pier0_hinge_166.png`, `extra_shots/064_ext_pier0_hinge_170.png`
- **What is wrong:**  
  - Deck reads as horizontal candy-striping: 20 cm planks in saturated pale blue-grey (`slate`), orange-brown (`walnut`), yellow-tan (`oak`) and cream (`trim`) arranged as 2.4 m strips; at eye level every board is a thick 20 cm slab.  
  - The fine top board layer deliberately drops `lane === 2` and `butt` cells (`fine_bell_waterfront.ts:1231`), leaving continuous 6.7 cm void lanes and random butt gaps that expose the darker coarse layer below — from deck height it looks like missing boards across all three piers.  
  - Hinge lines (`x=166,169.8,173.8`) and pier edges show a **comb/tooth silhouette** of jagged plank ends; pieces near the crane base are torn, stepped and interpenetrate stairs/crates.  
  - Similar jagged plank teeth appear on pier 2 (#144/#145).
- **Code pointer:** coarse stripe pattern `city_waterfront.ts:43–54`; missing lanes `fine_bell_waterfront.ts:1214–1240` (`m = lane === 2 || butt ? 0 : plank` at line 1231; `outside` edge comb at 1225–1227).

### D07 — Gibberish hash-stroke signage on 13 parcels (all bakeries + all Chinatown shops) (P1)
- **Location (survey):**  
  - **Bakeries (Edwardian fine facades):** lot 15 `x8…22,z46…56` (west gable `x=8`, N/S faces); lot 16 `x26…38,z46…56` (west `x=26`, N/S); lot 17 `x56…66,z46…56` (west `x=56`, N/S).  
  - **Chinatown shops (fine facades):** lot 20 `x80…94,z50…56`; lot 21 `x98…112,z50…56`; lot 22 `x128…146,z8…28`; lot 23 `x150…162,z8…24`; lot 24 `x166…184,z12…28`; lot 25 `x134…148,z32…42`; lot 26 `x152…162,z28…44`; lot 27 `x166…188,z32…46`; lot 28 `x144…160,z48…56`; lot 29 `x164…184,z50…62`.  
  - **World:** subtract `(96, 105.6)` from every bound (e.g. shop 25 world `x38…52, z-73.6…-63.6`).
- **Camera poses / evidence:**  
  `extra_shots/060_ext_bakery16_west_face.png` `(24.5,51)` yaw `90°` pitch `3°` — fascia glyphs read like rune blocks (`C3B5 / 226`).  
  `shots/026_bakery_row_north_faces.png` `(26,44)` yaw `180°` pitch `3°` — sign reads `SOGA`-like nonsense.  
  `shots/048_chinatown_row_south_faces.png` `(140,45)` yaw `0°` pitch `4°` — random gold-character blocks.  
  `extra_shots/061_ext_chinatown_shop25_south.png` `(141,44.5)` yaw `0°` — two signboards of hash-stroke glyphs.  
  `shots/046_chinatown_row_north_faces.png`, `shots/052–059`, `extra_shots/016_ext_E_block_from_quay.png`, `extra_shots/047_ext_shop27_rear_east.png`.  
  Montage: `defects/f07_gibberish_signs_montage.png`; crop `defects/cand_gibberish_sign_060b.png`.
- **What is wrong:** Every bakery and Chinatown fascia (both street faces, plus Chinatown blade signs at `u0=3`) is filled by `lettering()`, which writes random 4×rows stroke patterns derived from `hash3` instead of letters or characters. There is no legible word anywhere on these 13 buildings — just faux-glyph blocks (`SOGA`, `C3B5`, `DHS`-like clusters). Because real enamel signs elsewhere read perfectly (`NEWS`, `FLOWERS`, `CAFE`, `MARKET`, `MUNI`, `SOMA`), the garbage lettering reads as broken font/asset generation, not stylization. The blade signs in Chinatown are vertical strings of the same random hash blocks.
- **Code pointer:** `src/voxel/fine_nob_chinatown.ts:1362–1375` (`lettering()` uses `hash3(...) > 0.3` stroke patterns; called for Edwardian fascia at 1331 and Chinatown signboard at 1391; blade sign hash at 1422).

### D08 — Fish hall south canvas shades: stepped/cut-off seam and loose diagonal braces over doorway (P1)
- **Location (survey):** fish hall south elevation `z=158`, awning bay `x≈142.5…149`, mounted `y=6.6…7.8` (lot base 4.2 + 2.4), projecting to `z≈156.5`.  
  **World:** `z=52.4`, x `46.5…53`, y `6.6…7.8`.
- **Camera poses:** `shots/081_soma_fish_south_shades.png` survey `(140,161)` yaw `0°` pitch `3°` fov 74 → world `(44, 6.05, 55.4)`; `fin_fish_shades_wide` survey `(140,159.8)` yaw `0°` pitch `4°` fov 76.
- **Evidence:**  
  `defects/f08_fish_awning_seam.png` (crop of `shots/081_soma_fish_south_shades.png`)  
  `final_shots/fin_fish_shades_wide.png`, `final_shots/fin_fish_shades_oblique.png`, `shots/081_soma_fish_south_shades.png`
- **What is wrong:** The 8 separate 3 m canvas shades (`canvas()` template) do not meet cleanly: at the doorway bay the right-hand shade is offset/overlapped in a stepped, cut-off corner, with its diagonal brass arm and valance sticking out over the open doorway with no wall/shopfront behind it. A long diagonal yellow-green support rod hangs across the doorway opening and window, and the shade ends look chopped rather than mounted to a fascia. The stepped/overlapped corner is the first thing visible from the street `z=158–162`.
- **Code pointer:** `src/voxel/fine_urban_cohesion.ts:516–541` (`awnings` template + per-index mounts at `lot.base + 2.4` every 3 m along south elevation only); `canvas()` lines 129–142.

### D09 — Coarse 20 cm exteriors remain on all SoMa/waterfront lots + all Victorian side/rear walls (P1)
- **Locations (survey):**
  - Coarse `masonry()` 20 cm lots: loft 30 `x6…18,z126…146`; loft 31 `x22…36,z126…148`; loft 32 `x8…32,z154…172`; loft 33 library `x40…58,z128…154`; loft 34 `x38…56,z160…172`; loft 35 `x60…66,z154…172`; loft 38 `x134…158,z128…144`; fish 39 `x128…154,z148…158`; sail 40 `x128…146,z162…174`.  
    **World:** x `-90…62`, z `20.4…68.4`.
  - Victorian side/rear walls at 20 cm: all 15 `victorian` lots `0–14` (rows `z8…22`, `z28…42`, `x20…35.6,z80…96`); front (south) is fine `paintedFront`, but west/east/north flanks are raw 20 cm body boxes with 0.4 m trim and single-color glass rectangles. Most glaring at lot 13 west flank `x20,z80…96` (world `-76, z-25.6…-9.6`), lot 14 `x28…35.6`, and row 1 west gable lot 0 `x8,z8…22`.
- **Camera poses / evidence:**  
  `defects/f09_coarse_20cm_facades.png` (montage of `extra_shots/074`, `shots/079`, `shots/082`, `shots/087`).  
  `shots/068–088` range: library `(49,124)`/`(36,140)`/`(61,140)`/`(49,158)`; loft north `(22,122)` yaw `180°`; loft south `(30,175)` yaw `0°`; loft 35 west `(57,164)` yaw `90°`; fish west `(124,153)` yaw `90°`; fish south `(140,161)` yaw `0°`; fish north `(140,145)` yaw `180°`; sail `(138,177)` yaw `0°`; loft 38 `(146,147)`/`(159,138)`/`(146,125)`; `extra_shots/053–056, 074`.  
  `defects/f17_coarse_victorian_flank.png` (`shots/035_nob_crest_terrace.png` crop + `shots/023_nob_row1_west_gable.png`); `shots/016`, `shots/033`.
- **What is wrong:** Every SoMa/waterfront building uses the plain 20 cm `masonry()` generator: blocky 20 cm window muntins, smooth single-material walls, flat giant concrete plinths occupying the lower 2 m, chunky 0.4 m sills/lintels, and large open holes for doors. In `extra_shots/074` the lower-right lintel/sill slabs visibly float out of the wall; in `shots/087` the bottom third is an unarticulated grey concrete band; in `shots/082` the lower right window shows a jagged broken-looking interior silhouette. At the same time, Nob Hill/Chinatown/Bell Hall/Cannery are 6.67 cm detailed — the transition at x≈58/66 and across the plaza is jarring. The coarse 20 cm Victorian flanks (`#035`, `#023`) read as unfinished beige boxes beside the highly detailed southern fronts.
- **Code pointer:** `src/voxel/city_blocks.ts:129–133, 121–189` (`fine = cafe || purpose === 'gallery'`; lofts/fish/sail/library fall through to `masonry()`), `city_blocks.ts:44–88`; `city_victorian.ts:39–49` (side walls/plain windows in 20 cm boxes), fine front only via `paintedFront`.

### D10 — Coarse 20 cm exterior entry stairs protrude into narrow alleys / intersect opposite walls (4 alleys) (P1)
- **Locations (survey):**
  1. **Loft 31 east stairs:** `x36…38.4`, `z≈136…138.4` (door centre `z≈137.2`), 2.4 m deep into 4 m gap `x36…40`. **World:** x `-60…-57.6`, z `30.4…32.8`.
  2. **Loft 32 east stairs:** `x32…36.4`, `z≈161.8…164.2`, 4.4 m deep into 6 m gap `x32…38`, leaves only ~1.6 m squeeze. **World:** x `-64…-59.6`, z `56.2…58.6`.
  3. **Loft 34 east stairs:** `x56…60.8`, `z≈165.8…168.2`, 4.8 m run across the entire 4 m gap `x56…60` and **0.8 m into loft 35’s west wall**. **World:** x `-40…-35.2`, z `60.2…62.6`.
  4. **Loft 30 east stairs:** `x18…20`, `z≈134…136.4` in gap `x18…22` (2 of 4 m). **World:** x `-78…-76`, z `28.4…30.8`.
  - Also library east stairs `x58…62, z≈138…140.8` (4 m long, 20 cm blocks) protrude into the open plaza; loft 38 east stairs `x158…160, z≈135…137.5` consume the 2 m shore strip to the water line.
- **Camera poses / evidence:**  
  `defects/f10_alley_stairs_blocking.png` (`extra_shots/050` from `(37.5,169)` yaw `0°`; `extra_shots/052` from `(59,158)` yaw `180°`; `shots/074` from `(38,130)` yaw `180°`; `shots/077` closeup from `(35,162)`).  
  `shots/073_soma_loft_alley_x20.png`, `extra_shots/053_ext_library_east_stairs_wide.png`, `extra_shots/055_ext_loft38_east_side_stairs.png`.
- **What is wrong:** Because `masonry()` generates a 2.4 m-wide, 0.4 m-deep-per-step exterior stair on every face whose lot base is above street level, the downhill-facing east doors of steep lots dump huge blocky stone stairs directly into the 2–6 m alleys. Loft 34’s staircase physically intersects loft 35’s wall across the alley (`f10` top-right); loft 32’s stair fills most of the gap and is a jagged 20 cm stepped mass (`f10` top-left); loft 31’s stair makes the narrow alley read as a broken staircase chute (`f10` bottom-left). These stairs also expose raw 20 cm voxel sides with no nosings/railings/cheek walls.
- **Code pointer:** `city_blocks.ts:67–71` — `for (let step = 0; step < Math.round(5 * (base - street(outer))); step++) face(center-1.2, y-0.4-step*0.2, step*0.4, center+1.2, ..., step*0.4+0.4, stone)` on every side.

### D11 — Shop 27 fire escape hangs across storefront/signboard; Lantern Alley fire escapes choke the 4 m alley (P1)
- **Location (survey):** Chinatown shop 27 east face `x=188…189.67, z32…46, y=5.2…10.4` (world `92…93.67, z-73.6…-59.6`); Lantern Alley fire escapes on shop 26 / 27 faces `x=162` and `x=166`, protruding to `x=163.67` / `x≈164.33` (1.67 m into 4 m alley).  
- **Camera poses / evidence:**  
  `defects/f11_fire_escape_shop27.png` (`extra_shots/047_ext_shop27_rear_east.png`: camera `(190.8,39)`, yaw `-90°`, pitch `4°`, fov 74 → world `(94.8, 4.45, -66.6)` — 2.8 m from rear wall).  
  `shots/050_chinatown_lantern_alley_s.png` (`(164,30.5)` yaw `180°` pitch `4°` → world `(68, 6.85, -75.1)`); `shots/051_chinatown_lantern_alley_n.png` (`(164,44.5)` yaw `0°`).  
  Crop: `defects/cand_lantern_alley_full_050.png`.
- **What is wrong:** At `(190.8,39)` the east-face fire escape reads as a broken diagonal cascade of big pale-blue/white blocks floating across the shop signboard and display window; the stair has almost no visible stringers/railings at this angle, its lowest flight ends in mid-air above a dark box at ground level, and it crosses directly over the gold fascia and entrance bay. In Lantern Alley the same fine fire-escape generation produces a heavy dark soffit and staircase/landing slabs occupying nearly half the alley width, with ground-level treads/landing feet poking into the walking path (shots #050/#051).
- **Code pointer:** `src/voxel/fine_nob_chinatown.ts:1452–1600` (`fireEscape()` placed on the east face of every Chinatown shop with `floors > 1`; shallow `SIDE_REACH` not applied to the fire-escape stair box).

### D12 — East horizon: one submerged/floating horizon block, exposed 20 cm side, no continuation south of `z=60` (P1)
- **Location (survey):** horizon block occupies `x=192…216, z=0…60` (world `x=96…120, z=-105.6…-45.6`), front facing west at `x=192`, base sitting directly in open bay; south end `z=60` exposed; east/south-east horizon `z=60…179, x=148…192+` empty water.  
- **Camera poses:** `extra_shots/018_ext_E_open_horizon.png` survey `(180,88)` yaw `90°` pitch `0°` fov 72, yOverride 2.8 (world `(84, 4.45, -17.6)`); `extra_shots/066` `(166,80)` yaw `140°`; `shots/011_perim_E_from_pier1.png` `(188,88)` yaw `90°`; `fin_NE_corner_water.png` `(176,4)` yaw `50°`.
- **Evidence:**  
  `defects/f12_east_horizon_block.png` (`extra_shots/018_ext_E_open_horizon.png`)  
  `defects/f06_pier_deck_patchwork.png` (left horizon block)  
  `extra_shots/006_ext_N_east_end.png`, `final_shots/fin_NE_corner_water.png`, `shots/011_perim_E_from_pier1.png`
- **What is wrong:** The east side has only one horizon block, planted out in the bay at `x=192…216, z0…60`. From Pier 8 it reads as an isolated 5-storey building standing in/emerging from open water: its podium base is hidden below the water plane, its south side at `z=60` is a raw coarse 20 cm wall with no fine facade return, and past `z=60` the east and south-east horizon is completely empty flat sea (only the thin Bay Bridge approach line). Combined with the north-east block termination (D01), the bay-side map edge looks unfinished rather than a city waterfront.
- **Code pointer:** `exchange_scenery.ts:45` — only `place(point(204, 2.4, 30), -Math.PI/2)` for the east side; no blocks for `z>60`.

### D13 — SE waterfront: stepped 20 cm shoreline, flat paving cut to water, triangular water-plane seams (P1)
- **Location (survey):** south-east land/water cut around `x148…160, z162…179.2` (shoreline function `max(148, min(160, 316-z))`), quay corner at `(148–160, 174–179.2)`, adjacent open water z>162.  
  **World:** `x=52…64, z=56.4…73.6`.
- **Camera poses:** `fin_SE_corner_close`: survey `(145,175.8)` yaw `140°` pitch `-5°` fov 70 → world `(49, 5.2, 70.2)`; `ext_SE_quay_edge_close`: `(144,174)` yaw `150°` pitch `-8°`; `shots/150_waterfront_south_edge_land.png`: `(140,177)` yaw `120°` pitch `-3°` fov 74; `extra_shots/020_ext_SE_quay_edge_close.png`.
- **Evidence:**  
  `defects/f13_se_water_seams.png` (`final_shots/fin_SE_corner_close.png`)  
  `defects/f13b_se_quay_edge.png` (`extra_shots/020_ext_SE_quay_edge_close.png`)  
  `shots/150_waterfront_south_edge_land.png`, `shots/007_perim_S_east_water.png`, `final_shots/fin_S_edge_open_east.png`
- **What is wrong:** The land ends in a stair-stepped 20 cm voxel diagonal at the shoreline (visible white stone coping stepping in 20 cm increments), with flat stone paving cut straight to the water plane — no seawall face, railing, coping or beach transition. Beyond it, the water surface shows large overlapping rectangular/triangular plane seams (`fin_SE_corner_close`, `#150`, `#020`), including a dark wedge at left and a hard horizontal seam across the lower third, and a faint horizon band line. Combined with the south horizon-block gap east of `x=120` (D03), the entire south-east corner reads as a raw map cut.
- **Code pointer:** `city_survey.ts:14–16` (`shoreline` piecewise cut) + `city_streets.ts:61–83` (`water` cells set at row 13, quay condition `x >= shoreline(z)-0.8` makes a 0.2 m grid diagonal); water plane entities in `exchange_scenery.ts:12–23` / WGSL analytic bay water.

---

## 7. P2 Defects (3 classes)

### D14 — Mirrored `BELL` street-sign backside at `(150,117)` (P2)
- **Location (survey):** signal assembly at `(150, 2.8…8.2, 117)`, sign board `y≈6.4…6.9`; world `(54, 6.4…6.9, 11.4)`.
- **Camera pose:** `fin_cannery_signal_back`: survey `(153,122)`, yaw `0°`, pitch `+8°`, fov 70 → world `(57, 4.45, 16.4)`; also `shots/147` from `(157,126)`.
- **Evidence:** `final_shots/fin_cannery_signal_back.png`, crop `defects/f15_mirrored_bell_sign.png`, `shots/147_quay_south_look_north.png`.
- **What is wrong:** Approaching from the main quay/SoMa south, the black signal pole’s `BELL` board displays **`LLEB`** — the cream voxel glyphs show through the sign back in mirror image, so it reads as reversed gibberish against the Cannery brick wall. The sign faces north; the back is not blank/opaque dark.
- **Code pointer:** `src/voxel/fine_urban_cohesion.ts:336–346` (`signal` template with one-layer `enamel(brush,'BELL',13,55,4,pine)`) placed at `(150,117,turn 2)` lines 452–457.

### D15 — Freestanding opening-cover “storefront slices” in Gate courtyard & west plaza (P2)
- **Location (survey):**  
  - North opening cover: `x=95…97, z=30…40, y=5.2…8.8` (10 m long, 2 m thick, 3.6 m tall), inside Lantern Gate courtyard. **World:** `x=-1…1, z=-75.6…-65.6`.
  - West opening cover: `x=42…52, z=87…93, y=5.2…8.8`, freestanding in open ground west of gallery. **World:** `x=-54…-44, z=-18.6…-12.6`.
- **Camera poses:** gate blank end `extra_shots/028_ext_gate_cover_north_side.png` `(96,28)` yaw `180°` pitch `4°`; `extra_shots/029_ext_gate_cover_south_side.png` `(96,44)` yaw `0°`; west stalls `extra_shots/022_ext_cover_west_from_west.png` `(38,88)` yaw `90°` pitch `2°`; `extra_shots/021` `(47,96)` yaw `0°`.
- **Evidence:** `defects/f14_cover_west_stalls.png`, `defects/f14b_cover_gate_blank_end.png`, `shots/037–043`.
- **What is wrong:** The sightline “opening covers” are 2.6–3.6 m-tall boxes wrapped as 2.6 m-tall shopfront panels. In the Gate courtyard the north cover is a long slatted box splitting the courtyard axis; from the main north portal you face its blank wooden end wall with planter boxes instead of a shop/arcade (reads as a billboard back). In the west plaza the cover is a standalone 5-bay `CAFE` stall row with nothing behind/above it, sitting in an empty lot as a cut-off storefront slice. They are readable only when viewed from the correct side; from behind/end they are obvious wrappers.
- **Code pointer:** `city_streets.ts:105–123` (`openingCover` builds solid 2×10×2.6 cores at all four openings), `fine_urban_cohesion.ts:243–295` (`buildCohesiveOpeningCover` wraps four sides with `frontage()` panels and never adds a roof/back enclosure).

### D16 — Coarse 20 cm interior stair flights visible through fine-facade doorways (P2)
- **Location (survey):** inside Chinatown shop 25 `x134…148,z32…42` (door on north `z=32`, stair at interior west side `x≈134.8, z33.8…`), same pattern in shops 22–24/26–29; fish hall west door `x=128,z≈153` (world `32, 47.4`).  
- **Camera poses:** `extra_shots/062_ext_chinatown_shop25_north.png` survey `(141,30)` yaw `180°` pitch `3°` fov 74 (world `(45, 6.85, -75.6)`); `extra_shots/073_ext_fish_west_door_nonclip.png` survey `(125,153)` yaw `90°` pitch `3°` (world `(29, 6.05, 47.4)`); `extra_shots/061`.
- **Evidence:** `extra_shots/062_ext_chinatown_shop25_north.png`, crop `defects/f16_interior_stairs_shop25.png`; `extra_shots/073_ext_fish_west_door_nonclip.png`, `defects/cand_fish_west_door_073.png`.
- **What is wrong:** Fine 6.67 cm facades leave the doorway clear so the player looks straight at the 20 cm interior stair core: huge 20 cm treads float in a staircase silhouette with 0.4 m risers/gaps and no finished stringers. Through shop 25’s north window/door the staircase fills half the opening like an unfinished blockout; through the fish hall west doorway the screen shows a bright orange-tan zigzag of raw steps. The fine exterior + coarse interior mismatch is immediately visible at eye level.
- **Code pointer:** coarse interiors `city_blocks.ts:134–146, 157–176` (`b.stairs(x+0.8, y, z+1.8, ...)`); fine facade leaves doors open `fine_nob_chinatown.ts:1181–1184, 1283–1295`.

---

## 8. Checked and Found Clean / Not Defects (avoid false-positive chases)

- **Bell Hall itself:** all 4 faces, 4 diagonals, clock dials, copper spire, arcades, fine brick/stone, doorways — cohesive, no obvious gaps or coplanar z-fighting. `shots/090–097`.
- **Cannery fine facades:** all 4 corners and faces read well; fine brickwork, arched steel windows, sawtooth bays, corner returns meet the ground cleanly (`shots/128–135`). `extra_shots/069` shows no signage on the east face (the `BELL` seen from the quay belongs to the street signal at `(150,117)`, D14).
- **SoMa studio curtain wall:** all 4 faces, corner columns, ground-floor open bays, light court glimpse are coherent; glass/shingle facade is fine-scale (`shots/062–067`, `extra_shots/072`).
- **Lantern Gate / market frontages:** readable `FLOWERS`, `NEWS`, `CAFE`, `MARKET` signs on cover wraps work from the front; gate portals/roof/lanterns cohesive from all 4 sides (the only issue is the blank back end wall, D15).
- **Wet asphalt dark patches** at tram/cab junction (`shots/084`, `#146`) are puddles/reflective wet asphalt, **not holes**.
- **Thin white line across the bay horizon** behind the crane (`#127`, `#147`, `#149`) is the far-field Bay Bridge approach viaduct from `bay_bridge.ts`, not a floating fence. It is intentional.
- **Small red-roofed floating objects** near the quay (`#149`, `#150`) are the four small bay boats/skiffs built at `city_waterfront.ts:92–108`, not random debris.
- **Library east entry stair** (`extra_shots/053`) is steep/blocky but proportional to its door and does **not** collide with a neighbouring facade; only its 20 cm grading is covered under D09/D10.
- **Fish hall sail/south steps** (`extra_shots/056`) and **fish east steps** (`extra_shots/054`) sit cleanly against their doorways; no gap under step AABBs at eye level.
- **Canopy outer columns** (north z58.4 pair, south z117.6 pair, west x68.4 pair, east x123.6 pair) stand on paving and are clean (`extra_shots/030,031,036,037,046`); only the 8 inner columns in D04 are defective.
- **Nob Hill fine fronts** (south faces of rows z8–22, z28–42, bakeries, gallery) have clean sloped-door thresholds, porches, stoops, awnings and bay windows; no cut-off awnings on bakeries (`shots/057–059`). The only awnings with a visible broken seam are the fish hall south shades (D08).
- **Residual probe artifacts:** initial shots `#010, #031, #042, #061, #078, #105, #106, #108, #109`, follow-up `ext_N_seam_x60`, `ext_S_x40_wide`, `ext_S_open_east_gap`, `ext_SE_quay_corner`, `ext_loft32_stair_block_side`, `ext_fish_south_shades_wide`, and `fin_water_seam_quay` were taken with the camera inside a solid/cover/building plane or on a wall boundary. Their images (e.g. the giant “floating slab” in `#010`, dark wood panel `#031`, giant wooden beam `#078`) are camera-clipping artifacts and are **explicitly excluded** from defects 1–16.

---

## 9. Severity Roll-Up & Recommended Fix Order

1. **D04 (P0)** — move the four canopies or add proper station islands/curbs so all 16 column bases are on a raised refuge clear of rails and traffic lanes; the east canopy columns currently stand on the double-yellow line.
2. **D05 + D06 (P0/P1)** — replace coarse `b.stairs`/platform with fine-skinned crane access stairs and proper railings/stringers; unify pier deck plank tones (walnut/oak/grey-brown only, no saturated blue/cream), close the `lane===2`/`butt` voids, and clean hinge/edge tooth geometry.
3. **D01–D03 + D12–D13 (P0/P1)** — replace flat 60 m horizon billboards at `z=0`, `x=0`, `z=179.2` with coherent backing blocks that join at seams and meet the ground/slope, close the N/S seam `x=60` by matching block bases or capping seams, return walls at `x=120/180`, continue east bay horizon meaningfully (or explicitly design a clean seawall/bay rim), fix the 20 cm stepped SE shoreline and water-plane seams.
4. **D07 (P1)** — replace `lettering()` hash strokes with real dictionaries (e.g. `BAKERY`, `TEA`, `HERBS`, `NOODLES`, `BOOKS`, `LANTERN`) or intentional non-Latin glyph bitmaps; ensure sign boards are opaque on back side (also fixes D14).
5. **D08 (P1)** — align fish hall shades into one continuous sloped canopy or neatly terminated individual bays with brackets anchored to the wall/fascia; remove rods crossing the doorway.
6. **D09 + D10 (P1)** — promote SoMa/waterfront facades and Victorian flanks to fine facades (or at least add fine skins), and prevent exterior stairs from entering alleys: put stairs on the downhill/street face only, make them interior, or cut them to the available gap width with cheek walls/railings.
7. **D11 (P1)** — re-seat shop-27 fire escape on the wall face above ground-floor height with a proper drop ladder and real stringers/railings, or move to the alley face; narrow over-alley landings.
8. **D15 + D16 (P2)** — close the backs/ends of opening-cover stalls with roof/wall cladding (or make them true freestanding kiosks with roofs); skin visible interior stairs in the first 15 m beyond open doors or close the doors.

---

## 10. Reproduce

```bash
# All commands use the CPU slot limiter and headless muted Chromium with pointer lock stubbed.
cd /Users/exgota/.t3/projects/rumble
./run_slot -- node qa/playtest_audits/streets_edges/crawl.mjs      # 150 shots, 25 contact sheets
./run_slot -- node qa/playtest_audits/streets_edges/extra.mjs      # 75 targeted shots, 13 sheets, column/rail analysis
./run_slot -- node qa/playtest_audits/streets_edges/finalize.mjs   # 12 corrections + VisDev compare board
```

**Report:** `/Users/exgota/.t3/projects/rumble/qa/PLAYTEST_AUDIT_STREETS_EDGES.md`  
**Contact sheets:** `/Users/exgota/.t3/projects/rumble/qa/playtest_audits/streets_edges/sheets/` and `.../extra_sheets/`  
**Comparison board:** `/Users/exgota/.t3/projects/rumble/qa/playtest_audits/streets_edges/compare_visdev_vs_game.png`  
**Defect closeups:** `/Users/exgota/.t3/projects/rumble/qa/playtest_audits/streets_edges/defects/`
