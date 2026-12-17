# Rumble discovery sweep | 16 December 2026

**Final independent sweep at d39bedb.** No new S1 or S2 reproduced. A clean sweep covers the routes and interactions below. It does not establish that every combination of damage, input and network timing works.

## Additional defects repaired

### 17 · S1 · An open loadout picker locks input after respawn

**Repro.** Die, press M during the death camera and leave the picker open until the respawn timer expires. The player returns and the HUD reappears, but movement and firing stop.

**Cause and fix.** Closing the overlay left its nested picker visible in state. The input gate still saw an active swap. Commit d39bedb closes both in the same call. The Node check reproduced a closed overlay with swapping still true before the fix. Afterwards both flags were false. In Chromium, W moved the respawned player 2.28 m in 600 ms.

### 18 · S2 · Upper flights start behind railings

**Repro.** Walk up a Victorian or multi-storey industrial stair, cross the landing to start the next storey, then reverse. An end rail covers the next flight's first tread. Ground floors work.

**Cause and fix.** Templates continued the well guard across the next flight. Commit 2f811c7 leaves that entrance open and keeps the guards along the drop. Steering now accounts for momentum before a right-angle turn. The tester separated 64 initial steering failures from physical obstructions.

### 19 · S2 · Lantern Gate and Bell Hall stairs lack landing clearance

**Repro.** Approach the two Lantern Gate hall flights from the outer walls. Their original 0.4 m clearance cannot fit the 0.6 m player. The west Bell Hall upper flight also intersects facade detail near the foot.

**Cause and fix.** Commit 2f811c7 moves the flights clear of walls and keeps supporting posts outside the walking paths. Both directions pass with the new survey coordinates.

### 20 · S2 · The library vault crosses the upper flight

**Repro.** Climb the east library switchback toward the glazed link. The roof and ribs occupy head space above the returning flight. The west stair also arrives partly over the gallery well.

**Cause and fix.** Commit 2f811c7 extends the west landing and raises the barrel vault and its fine lining by 2.2 m above a matching wall extension. The simulation now walks both flights both ways.

### 21 · S2 · Fire escape rails and braces intrude into the flight

**Repro.** Walk between the upper decks of lots 22, 24 and 26. The outer rail crosses the walking envelope and there is no clear turn at the lower end.

**Cause and fix.** Commit 2f811c7 seats the rail on the outside edge, clears the brace and extends the lower landing. All six directions pass.

### 22 · S2 · Industrial stair trim and furniture obstruct alley access

**Repro.** Follow the 0.8 m east flights along the wall, then walk through the doorway. Raised pilasters and window sills pinch the path. Uphill west doors open into cuts, a stairwell, a sofa or a tree guard.

**Cause and fix.** Commit 2f811c7 recesses trim beside the flights, aligns door bays and uphill approaches, moves the sitting group and keeps tree guards with their trees. All 64 industrial doorway walks pass.

## Remaining S3 and S4 observations

- **S3 · Manual reload feedback.** In a match, reload a partially used magazine. The timer advances while the HUD progress bar remains absent because it checks for an empty magazine.
- **S3 · Cutter cooldown feedback.** Overheat the cutter. Heat stays at maximum through the lockout so the gauge holds at zero and then jumps to full.
- **S3 · M hint.** Help advertises LOADOUT without saying the picker is available during the death camera. Pressing M while alive does not open it.
- **S3 · Team feed.** In 2v2, a teammate's elimination of an opponent is omitted. The local kill banner also uses the generic rival label.
- **S4 · Settings terminology.** The Fog button advances the whole weather blend to its warmest, haziest endpoint. It also changes sunlight and exposure.
- **S4 · Opening stalls and roof dressing.** The freestanding cover and several sparse decks remain recognizable as gameplay structures. Further dressing would need to preserve sightlines and grapple space.

The countdown still holds input behind the picker. The flow specification leaves this beat in progress. The five extra toy IDs are not bound, consistent with the deliberate six-slot change in 95dd97d. Neither was treated as a new defect.

## Repair ledger

| Audit | Local commit | Observation |
|---|---|---|
| Baseline | a719085 | All five required regressions failed before any game edits. Two Bell runs matched hash 118bffb6edc73b54. |
| 01 | 75c3187 | Pair retests and flat terrain contacts cut the sustained stall. The pair change alone retained the baseline hash. Ground contacts changed the replay, which remained deterministic. |
| 02 | c7b7e29 | 290 dry approaches, 60 waterfront probes and four high-momentum routes passed. 2817641 moved the online test's forced water deaths off the newly fenced north road. |
| 03 | ff1b304, 0b0ebcb | Three blasts matched the bed height. A further tunnel breach test went from 1,920 empty backing samples to zero. |
| 04 | b036f1c | All 112 shop entrance and exit walks and 30 porch walks passed. |
| 05 | 67e1f5e | Spiral clear in both directions, 2,592 screened rays and 16 clear pads. |
| 06 | a064aa8 | Browser diagrams show six Solo slots and reset, two match slots and reload, plus sprint and slide. Solo R remains immediate reset. |
| 07 | 55160b6 | Launcher retained 2 rounds and 48 ticks across an immediate swap. Q and wheel restored the expected magazine. Reset restored 3 rounds. |
| 08 | 63c2d1f | First Bell detail publication fell from 107.2 to 4.7 ms with 840 voxels removed on each run. Follow-up publication fell from 45.5 to 1.2 ms. |
| 09 | 19b4fbf | A controlled near-eye blast left the aiming point visible. Structural islands still use the opaque path. |
| 10 | 33260b1 | Two paused JPEGs 500 ms apart matched byte for byte. The live lobby uses a fixed projection sample. |
| 11 | 86b5ef6 | The visible arms now use torso sockets and the arm bodies drive orientation. The standing dummy showed joined shoulders. |
| 12 | c6e24cb | A Solo bay loss showed BAY DUNK without a rival. Dry removals use the existing elimination cause. |
| 13 | e77975a | WebGPU High used 1,600 px and five bloom levels. Low used 960 px and four levels before and after reload. |
| 14 | cb4ca04 | Maximum absolute shaper output measured −1.0005 dBFS. The offline browser mix checker now asserts the limit per mix. |
| 15 | 6d05e88 | The staged car appeared on the bend. The passing car crossed the foreground and registered one bell after unlock. |
| 16 | 92f27f1 | Camera rises over the city while the actor leaves view, then joins the walk at the assigned spawn. All 16 pad paths sampled at 60 Hz ended at the requested eye and heading with no solid samples. Solo arrived in 5.26 s. The old 400 ms timing assertion now checks the 5.25 s take. |

## V7 and discovery verification

The V7 report is absent from this branch. I read the version in local git object f8e4e50. Commit 9355d29 already addressed the gable, bulkheads, alley width, wharf and water sheet. Inspection showed the finished gable, joined wharf, enclosed stair houses, continuous Fish and Sail decks and stocked court stalls. The roof grid found no uncovered stairwell samples. The six distinct clock warnings arrived 36 ticks before the drop, including in the original integrated assertion. The moving water view was sampled, not exhaustively checked at every distance.

The final Node suite passed 32 checks including 192 switchback, gallery and crane walks, two spiral directions, six fire escape directions and 176 door directions. The independent tester reran it after the last input fix and reviewed browser logs. The final WebGPU and WebGL2 portal, cutting and vehicle suite passed 31/31 with no console or page errors. The integrated suite passed 49/49 and the local two-tab duel passed 24/24 during the repair loop. The simulation suite passed 9/9 on seed 1946, including 15/15 replay checkpoints across four render cadences. Four selected bot checks passed. Browser sweeps exercised the six live tools, controls, settings, picker, death, leave, rematch, Solo, 1v1 and a four-player local 2v2. The duel used two local clients. No four-client online match or real pointer lock was exercised.

**Timing limit.** A final Bell run measured 3.33 ms median, 6.93 ms p95 and 200.42 ms worst, with 25 detachments, zero active islands after the additional settling window and hash 6996dc68ad29d386. The last repeat under concurrent WebGL2 testing measured 7.78 ms p95 with an isolated 259 ms spike and the same hash. Profiling attributed the largest remaining ticks to detaching building members and settling fine geometry. The sustained overlap stall is gone. A worst-frame guarantee, full release benchmark, speaker routing, fresh playback of every audio mix and exhaustive motion analysis are outside these measurements.
