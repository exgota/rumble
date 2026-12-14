# Rumble | San Francisco in section

**Choose direction 3. Give the city the color separation of a California travel poster, then let the player cut through it like an architectural model.** Keep real sunlight on the rails and physical depth in the windows. Save granular detail for the instant a wall breaks.

The signature image is a white pyramid sliding sideways above its own base. In the widening diagonal gap you can see the blue bay. A red cable car is still coming uphill. The gap tells the story even with sound off, the HUD hidden and the video paused.

This is a proposed production specification. Timings, sizes and visual tests below are targets. No redesigned build has been measured.

## What the references actually show

- [001](official_clips/showcase/frame_001.jpg). The yellow cab on the left and dark first-person silhouette on the right bracket the hotel entrance. Crosswalk stripes lead to the green MERIDIAN canopy. The wet road repeats the white office block and red support as broken vertical strokes. That contrast makes an ordinary intersection look expensive. Above the canopy the repeated window grids start to merge. Cover the signs and the 8 AVE street furniture and very little identifies the block beyond a familiar New York street kit. Repetition is visible. Asset reuse is an inference.
- [012](official_clips/showcase/frame_012.jpg). The low camera puts a wrecked white car under a horizontal viaduct. NORTH PIER and RELAY FM establish two depths and give scale to the orange plume. The plume briefly swallows the key object. The impact readout, stunt commands and persistent shortcut row take three bites out of the rubble silhouette.
- [013](official_clips/showcase/frame_013.jpg). The better action still. A torn cylinder presents a black oval to camera, its ladder pitched against the horizontal floors. The missing span explains where it came from. A single clear falling shape buys more than another burst of fire. The brown-gray pile below has little distinction between street, structure and debris.
- [006](official_clips/showcase/frame_006.jpg), checked separately against the [QA report](MASTER_QA_REPORT.md). Brown dust covers the aim point and most of the left side. The right facade and tool survive. Calling 012 or 013 a total whiteout would overstate the evidence.
- [Live tools capture](/Users/exgota/.t3/userdata/attachments/fac9bce3-c8eb-485a-a77a-1d587e576567-0ecf4bed-59df-4947-8937-c3c133596edc.png). The arched windows, fluted columns and deep brick reveals at the edges are worth studying. The selected portal pictogram reads immediately. Thirteen outlined tiles leave a lone Gravity tile in row five. A condensed display face, utility keycaps, sales links and the host's separate social rail compete with the architecture. The capture says V for grapple while 001 shows Alt. Different captures establish inconsistency across versions.

**Keep** the low viewpoint, reflective street, readable destination and one airborne silhouette. **Replace** the dense signposting with a slope, a moving scale reference and a skyline recognizable in silhouette.

## Three treatments of the same downhill shot

Compare at 320 × 180 after one second. Each treatment gets the same camera, one cut, a portal pair and a carved dust bank. Estimates assume a complete static distribution below 12 MB raw, including code. WebGL2 is the shipping baseline. WebGPU is an optional renderer experiment.

### 1. Hyper-real golden hour

Wet blacktop mirrors a gold strip of sky. Photographic masonry, recessed sash windows and enamel trim put the Painted Ladies in the near field. A worn cable car crosses the reflection. The Transamerica spire clears a volumetric fog shelf while the curved Salesforce crown reflects it. A hairline white cut and lens-like portals bend the otherwise credible image. Light shafts make the smoke tunnel especially convincing.

**First second:** strongest intact postcard. The illusion breaks first at a flat interior, a rigid sheet of windows or a portal that reflects the wrong street. Amber fog also competes with hot debris. **Cost:** target 11.7 MB using shared PBR tiles, a small prefiltered HDRI, ACES filmic and threshold bloom. WebGL2 would need quarter-resolution fog with temporal reuse and a single reflection plane. Moving rubble invalidates both histories. WebGPU could bin fog lights in compute, but still pays for overdraw and texture traffic. Lowest confidence at 120 Hz during collapse. Choose this only if the intact city is the product.

### 2. Tactile lit micro-voxel city

A sunlit physical model. Build stoops and cornices from chamfered modules with baked crevice occlusion and warm bounce. Step the Pyramid in fine courses, wrap Salesforce in continuous curved glass bands, articulate the cable car in brass and red enamel. Keep a smooth hill under the wheels. A mathematically flat slice interrupts the tiny courses. Portal rims pick up individual chips. Gold dust curls around a clear bore.

**First second:** strongest close-up when a bay window unbuttons into painted timber, glass and plaster. At distance the stair steps soften the Pyramid and turn the houses into a toy shelf. **Cost:** target 8.8 MB through generated modules, merged hidden faces and instanced chips. WebGL2 can draw the intact block cheaply if distant courses collapse to normal maps. WebGPU could compact visible fragments, but thousands of separate physics bodies would still sink the frame. Medium confidence. Borrow its fracture edges and leave the grid out of the skyline.

### 3. High-contrast graphic city

A deep slate hill cuts into pale marine air. Terracotta gables descend like stairs. Two rails converge on a vermilion car. A white taper and cobalt round tower occupy separate windows of sky. A violet line crosses both the architecture and the warm fog. Portals are rings with moving direction marks. A carved tunnel shows actual street color at its center.

**First second:** strongest action frame because the building, cut and missing material remain three different values. Flat shading would make it look unfinished. Spend geometry on reveals, undersides and glints. **Cost:** target 9.6 MB. WebGL2 needs one sun, baked local occlusion, analytic haze and bounded particles. WebGPU can reuse the same assets and move particle culling to compute if profiling warrants it. Highest confidence at 120 Hz. This is the production direction.

## Compose the playable block

Use a deliberately compressed city. This sightline combines neighborhoods for play. State that in map copy. Both skyline targets must be reachable by the slice.

- Start at eye height 1.65 m, vertical field of view 68°, pitch 13° down. Run the street downhill at 18% for 92 m with a level intersection and a second drop. Step building pads individually. Break the grade over 6 m at each transition so wheels stay planted.
- At 16:9 place the rail vanishing point near (46%, 46%), the car at (38%, 70%) and the Pyramid tip at (55%, 12%). Put the rounded crown at (73%, 20%). Tune geometry against the camera. Leave at least 5% of frame width of sky between towers. The centered 9:16 crop retains x = 34.2–65.8%. Keep the car and cut inside it. Let the blue tower leave the crop.
- Put the first cuttable bay 12 m away, the Pyramid face at 106 m and the blue tower at 138 m. Scale their heights to the shot. Give the Pyramid a forked shoulder, white ribs and an open diamond base. Give Salesforce a rounded, narrowing crown and horizontal silver fins. Preserve these silhouettes through every level of detail.
- On the left, alternate three projecting bays, patterned gables, colored clapboard and tall stairs. On the right, a dark storefront frames the sunlit intersection. One enamel destination board reads BAY. The car has open running boards, a cream roof and a visible bell. Its reflection moves through puddles before the car crests the hill.
- Make the exposed section legible. Alternate pale floor plates, dark lift shafts and two warm room colors. Snap timber along the grain, leave a white aggregate edge on concrete and shed glass in narrow fans. Keep the largest moving mass intact until contact. A severed floor must reveal daylight where a window used to be.

## Color and light

Hex values are sRGB art inputs. Convert color inputs to linear once. Keep roughness, normals, masks and depth in data space. Tune against a fixed exposure reference frame.

| Role | Colors | Use |
|---|---|---|
| Sky | #398AC8 to #BFE4EF | Zenith to horizon |
| Marine fog and lit dust | #C6DCE1, #FFD49B | Cool distance, warm local volume |
| Sun and shadow bounce | #FFDBA1, #7598BB | Warm edges, blue open shade |
| Asphalt and rail | #202E40, #D5DFE1 | Dark street, thin bright guides |
| Pyramid and Salesforce | #FFF3D8, #174EAE | Warm ivory and cobalt |
| Painted Ladies | #C4543D, #E8A64C, #559F95 | Terracotta, ochre, patinated green |
| Car and trim | #D63121, #FFE8BC | Vermilion and cream |
| Section | #FFBB70, #E88D78, #28324A | Rooms and shaft |
| Slice | #9850FF, #68F4FF, #FFFCDA | Violet wake, cyan edge, white-hot core |
| Portals | #00DACA, #FF8B24 | Single notch and double notch |
| HUD | #FFF8E8, #111E2C | Paper and ink |

### Three.js render recipe

1. Keep the existing WebGLRenderer and 2,073,600-pixel ceiling. Use a linear RGBA16F scene target with depth texture when renderable. Otherwise use RGBA8 with pre-exposed lighting and a separate emissive mask. Disable automatic renderer tone mapping for intermediate passes.
2. Set the sun 23° above the horizon, 55° left of the downhill view, illuminating the right-hand facades. In a custom linear shader start with diffuse multipliers 2.1 direct, 0.48 sky and 0.20 ground. Use a continuous soft knee across the terminator. Multiply baked vertex occlusion into indirect light only, floor 0.55. Use one texel-snapped 2048² PCF shadow map over the nearest 76 m, update on motion. Beyond it use authored recess shading and cheap contact decals under moving masses.
3. Use GGX highlights with dielectric F0 0.04. Set plaster roughness 0.78, painted timber 0.52, glass 0.16, dry street 0.82 and puddles 0.19. Give near trim 12 mm bevels. Shade opaque panes with an environment lookup plus a seeded interior rectangle. No transparent window stacks. Sample a 128 px prefiltered sky cube. Bake out the sun disk to avoid a second highlight.
4. Restrict wetness to gutters, wheel tracks and low spots covering about 22% of the visible road. Render a 480 × 270 mirrored view for the dominant slope only, clipped at its plane. Include the car and major facades. Other grades use the sky cube. Distort by at most two reflection texels. Fade to the probe across the grade break.
5. Apply distance haze in the opaque shader using 1 − exp(−0.003 × max(distance − 32, 0)), capped at 0.34. Add a low bay fog shelf behind the playable street. Keep all tunnel-forming fog in the interactive layer below. No full-screen sepia grade, chromatic aberration, motion blur or camera exposure pumping.

### GPU allocation per displayed frame

Proposed Apple M4 and desktop target at 1920 × 1080 internal resolution during collapse. Charge all auxiliary views on the same frame. These are engineering allocations, not benchmark results.

| Ordered work | ms | Peak draws |
|---|---:|---:|
| Sun shadow | 0.85 | 18 |
| Wet street reflection | 0.50 | 10 |
| Portal destination atlas | 0.65 | 16 |
| Sky, opaque city, haze, moving structure | 2.45 | 54 |
| Chips, seam, rings and trails | 0.60 | 14 |
| Half-resolution smoke accumulation | 0.65 | 4 |
| Depth-aware smoke resolve | 0.30 | 1 |
| First-person model with separate depth | 0.20 | 5 |
| Bright extract at ¼ width and height | 0.12 | 1 |
| Two separable five-tap bloom passes | 0.24 | 2 |
| Bloom add, ACES filmic and sRGB output | 0.32 | 1 |
| FXAA on display values | 0.27 | 1 |
| **Total** | **7.15** | **127** |

Leave 1.15 ms and 23 draws in reserve. Start bloom at linear luminance 1.6, knee 0.3, gain 0.12. Restrict it to tagged emissive surfaces. Use exposure 1.0. Apply output transfer once. Draw DOM type after FXAA.

The [existing report](../artifacts/verify_report.json) records 5.7 ms p95, 9.6 ms p99, 82 peak draws and 2.52 MB raw on M4. It does not establish GPU pass costs for this design. Record disjoint-safe asynchronous GPU queries where available, CPU submission, simulation, display intervals and missed refreshes separately. Measure total p95 directly. Do not sum pass percentiles.

Keep 60 Hz Rapier fixed steps and interpolate on every animation frame. Budget 3 ms per simulation tick and 2 ms main-thread submission, in parallel with GPU work. At sustained overload reduce reflection cadence, portal pixels, then internal resolution in 10% steps to 70%. Preserve silhouettes, aiming and smoke holes. For 144 Hz target 6.94 ms and for 240 Hz 4.17 ms. Try probe-only streets and 720p at 240 Hz. Uncapped rendering alone proves neither rate.

## Asset and fracture pipeline

| Static distribution allocation | Raw MB |
|---|---:|
| Runtime, physics, slice worker and decoders | 3.20 |
| Two landmark GLBs and Victorian kit | 1.80 |
| Vehicle, street props and instruments | 1.10 |
| Shared material atlases and detail normals | 2.40 |
| Prefiltered environment and noise | 0.65 |
| UI, procedural audio data and notices | 0.45 |
| **Total** | **9.60** |

Measure the complete dist directory including deferred assets. Hold below 12 MB raw and pursue the [project goal](../GOAL.md) below 8 MB gzip. No runtime CDN. Verify each Poly Haven source individually as CC0 before baking a coastal sky, asphalt or plaster tile. Record URL, creator, license evidence and digest. Apply the same check to each landmark GLB. If provenance is missing, generate original tapered and lathed models. No external asset is assumed cleared here.

Bake transforms in meters, weld seams, give each cuttable cell closed thickness, indexed triangles, normals and UVs. Split assemblies at structural joints. Keep decorative trim attached to its parent. Use a shared atlas with material IDs, instanced repeated bays and merged static blocks. Budget 24k, 8k and 1.5k triangles per landmark at projected heights above 500 px, 150–500 px and below 150 px. Swap with 15% hysteresis. Preserve the same support IDs at every level.

**Resolve the slicing dependency first.** The [published manifest](https://registry.npmjs.org/three-pinata/0.1.1) declares MIT and Three 0.150.1 through 0.164.0. [Rumble](../package.json) requests ^0.172.0. The [published archive](https://registry.npmjs.org/three-pinata/-/three-pinata-0.1.1.tgz) exposes fracture at the root and declares the plane operation internally in lib/fracture/Slice.d.ts. The [upstream notes](https://raw.githubusercontent.com/nyan-left/three-pinata/main/README.md) list worker offload, multiple groups and tangents as unfinished.

- Isolate a pinned MIT source adaptation in a worker, retain notices and use the game's Three version. Prove a box, concave bay and tapered tower survive oblique and grazing cuts before committing. Check finite vertices, closed caps, winding, conserved volume within 1% and repeatability. Avoid a second Three runtime.
- Query a bounded swept rectangle against the structural spatial index. Transform the world plane into each cell's local space with the inverse world matrix via Plane.applyMatrix4. Convert with Fragment.fromGeometry, call slice with local unit normal, coplanar point, unit UV scale, zero offset and the verified convex flag. Rebuild cap normals and planar UVs. Shade the cut-face group separately. Never slice a city-sized mesh.
- Limit exact visual cuts to 24 intersected cells of at most 1,200 triangles each, ranked by projected area with stable ID ties. Use pooled transferable arrays. For overflow, errors or late results, clip paired proxy solids analytically against the same plane and cap the intersection polygon. Keep an intact side for a grazing cut with negligible volume.
- Determine support breaks and convex proxy colliders from the authoritative plane and cell data independently of worker completion. Split only crossed links, flood from grounded nodes and compound connected free masses in Rapier. Transfer parent motion at each new center of mass. Cosmetic chips never own support. Recycle sleeping visuals and check at least 85% sleeping at eight seconds. Reset invalidates pending jobs by generation ID.

## Signature actions

### Charged Spatial Slice

**Hold once, release once.** The player draws a continuous division through the city. Avoid repeated pulses.

| Time | Picture and interaction |
|---|---|
| Hold 0–0.70 s | Two fine brackets converge around a clear center. A depth-tested guide traces the actual intersection on reachable surfaces. Start at 18° rising to the right. Let aim steer the plane and a secondary drag rotate it. Short releases scale reach from 20 to 160 m. Full charge holds without firing. |
| Release, tick 0 | Lock origin, forward vector and roll. Sweep a 32 m wide rectangle along forward for up to 160 m. Bound the plane to that footprint. A cyan leading edge travels the length in 50 ms, leaving a violet wake. Cut smoke with the same rectangle. |
| Ticks 0–20 | Hold affected structural connections for exactly 21 ticks, 0.35 s total including the sweep. Show a 2 px ivory seam with a 5 px violet fringe at 1080p, scaled by derivatives. Dim local ambience 9 dB. Camera, car, unrelated physics and input continue. Keep the seam attached to moving targets. |
| Tick 21 | Release cut links together. Flash the exposed caps for 65 ms. Sound the low boom. Give freed masses a 1.8 m/s initial slide down the cut and a 0.35 m/s separation along its normal. Apply an off-center impulse toward the unsupported edge, capped at 0.45 rad/s added rotation. |
| 0.35–2.5 s | A hairline becomes a wedge of sky. Let remaining supports catch or buckle. Heavy contact starts dust at the impact points. A fully supported side stays up. No scripted tilt through intact columns. |

At 12 m show chipped trim and two distinct cap materials. At 138 m preserve the bright line, then the sky wedge. The whole action must read without a screen flash or forced camera movement.

### Momentum Portals

Place A with one inward notch and B with two outward notches. Reverse the chevrons for reverse travel. Over 120 ms draw a thin ellipse from the marked edge, then reveal the destination. Use two 320 × 320 atlas tiles with transformed cameras, exit-plane clipping, no recursion, no particles and no viewmodel. Skip hidden apertures. A closed or invalid link shows a broken outline with a slash.

On front-to-back swept crossing, verify the object's projected bounds fit and the exit is clear. Transform pose by exit frame × local 180° up-axis turn × inverse entry frame. Rotate linear and angular velocity by its rotation only. Preserve speed. Block reentry until the object clears the exit plane. Render a clipped duplicate during overlap. Pull the rim tight for 80 ms, leave a 140 ms streak along the outgoing velocity and pan the sound from entry to exit. Demonstrate with a downhill car emerging upward beside the Pyramid.

### Interactive smoke carving

Accumulate local optical depth in a half-resolution target. Fade density by smoothstep(3.5 m, 6 m, camera distance), soften at opaque intersections over 0.6 m and cap **combined** opacity at 0.48 in the resolve. Keep the sky shelf out of this buffer. Use depth-aware upsampling.

Store the latest eight world-space cuts. Evaluate distance to a capsule for a moving trail, a bounded thin box for the slice and an expanding sphere for impact. Start with radii 0.45 m for a tracer, 1.4 m for a heavy trail and 3 m for an impact. Give the slice a 0.65 m half-thickness. Multiply density by the minimum smoothstep across cuts with a 0.25 m feather. Light only the surviving rim gold for 90 ms. Keep holes clear for 0.22 s, then refill over 0.65 s. Strafe sideways to verify parallax. The opening must reveal real moving objects behind it.

## Interface, instrument and sound

Use the parallel rail lines as the recurring graphic. They converge during charge, separate at release and terminate in portal notches. Reserve circles for portals.

- **Type.** Use system-ui at 650 weight, 18/21 px for the current tool and 15/19 px at 550 for objectives. Use ui-monospace at 13/16 px with tabular figures for distance and cooldown. Draw the RUMBLE wordmark as original condensed enamel lettering with one diagonal split across the counters. Show it only on entry and reset.
- **Play.** Inset 24 CSS px plus safe areas. Top left holds one objective and one progress number. Lower left shows the active tool and a thin cooldown rule. Center uses two 10 px strokes separated by 8 px with a 1 px dark keyline. Keep only one contextual instruction, gone after successful use. Move frame statistics to diagnostics. Bind hints from the live input map and preserve cooldown across switches.
- **Selection.** Reveal a left-aligned 304 px route list on demand with one line per available tool, an active notch, input glyph and time remaining. Keep the street visible. On touch use a bottom sheet, 48 px targets and text labels. Give keyboard focus a double rule. Reduced motion removes shake and peripheral streaks. Every state has a shape or text cue.
- **First person.** A municipal surveying instrument in ivory enamel, dark rubber and brushed brass. Two offset ceramic fins frame a luminous slot. A mechanical pointer travels along an engraved scale while charging. Keep the model below the lower-right third, under 12% of screen area. The fins part at release and return over 180 ms. No floating holographic panel.
- **Sound.** Synthesize a cable bell with 760, 1,216 and 2,074 Hz partials decaying over 0.9, 0.45 and 0.18 s. Reuse the first two as a quiet rising charge. At release cut to a dry tick, then the held breath. At 350 ms drop a 76→42 Hz body over 240 ms, a 35 ms concrete crack and a 1.6 s low-passed rolling tail. Portal entry descends a fifth and exit answers upward. Keep a soft rail rhythm audible between events.
- **Mix.** Gate small contacts below 2 m/s normal speed. Merge contacts per structure in 60 ms windows. Cap low impacts at 3 voices, masonry at 6, glass at 4 and sustained groans at 2. Steal the quietest with a 10 ms fade. Use a 5 ms look-ahead limiter at −1.2 dBFS. Check recorded peak ≤ −1 dBFS, mean > −42 dBFS and dynamic range ≥ 6 dB. Listen for stacked clicks and verify the boom on laptop speakers.

## First prototype and acceptance

Build one downhill sightline first. Freeze the same seed and camera for intact, seam, open gap and first contact. Review at 1080p, 320 × 180 and a centered 9:16 crop. Hide all type. Ask a fresh viewer which city, which piece is moving and what caused it. If the answer needs a caption, adjust silhouette and spacing before adding textures.

Then test a near bay cut, a distant tower cut in both directions, a car through a portal and a sideways move through carved dust during collapse. Inspect the actual clip and listen to the mix. Verify matching support outcomes across refresh rates, continuous control through the 350 ms delay, stable reset and no opaque washout. Run the existing vertical checker unchanged and report GPU p95, display pacing, peak draws, raw and gzip bytes separately. A passing checker cannot establish that the skyline reads.
