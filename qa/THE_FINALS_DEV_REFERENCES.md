# THE FINALS developer reference for Rumble

**Scope:** public developer interviews, talks, portfolios, studio updates and workflow writeups relevant to Rumble. This is a maintained, best-effort index, not a complete archive. It does not reproduce transcripts or imply that Rumble uses Embark's implementation. The **Try in Rumble** sections are proposals, not test results. Season notes describe the named release, not necessarily the current arena.

## Start here

1. [Arena Updates: A Deep Dive](https://www.reachthefinals.com/patchnotes/arenaupdates830) for specific route experiments, including changes in metres and why they happened.
2. [Meet the Makers: Maps](https://open.spotify.com/episode/70uz2NmOEyViX2cMNe2Q4h) for pace, believable places, daily testing and what players actually did. [Indexed transcript mirror](https://www.thefinals.wiki/wiki/Meet_The_Makers%CB%90_Maps).
3. [Making the Procedural Buildings of THE FINALS](https://www.sidefx.com/community/making-the-procedural-buildings-of-the-finals-using-houdini/) for blockout-to-asset workflow, collision and destruction.
4. [Engineering Mayhem, GDC](https://www.gdcvault.com/play/1034307/Engineering-Mayhem-Technical-Deep-Dive) for the technical topics to investigate, not for algorithm details inferred from the session abstract.
5. [Cashout: a closer look](https://www.reachthefinals.com/patchnotes/cashoutblog) for a practical example of publishing a design hypothesis, measuring outcomes and reporting where it did not work.

## Arena flow, movement and objective placement

| Source | What the developers documented |
| --- | --- |
| [Meet the Makers: Maps](https://open.spotify.com/episode/70uz2NmOEyViX2cMNe2Q4h), Joakim Stigsson and Midas de Laat, 2023 | Believable places organized around how the game plays, not perfect replicas of street networks. Distances depend on mode and player count. Repeated tests, streams and heatmaps surfaced unintended falls and other route behavior. Start near 05:41 and 16:47 in the [transcript](https://www.thefinals.wiki/wiki/Meet_The_Makers%CB%90_Maps). |
| [Meet the Makers: Direction and Design](https://open.spotify.com/episode/0vnDpe0uQgE4e3XDvEWjEa), Gustav Tilleby and Matt Lowe, 2023 | Monaco and Seoul deliberately differ in scale and encounter rhythm. Different zones should support different styles, and how many approaches are available from the start is a design variable. [Transcript around 21–24 minutes](https://www.thefinals.wiki/wiki/Meet_The_Makers%CB%90_Direction_and_Design). |
| [Arena Updates: A Deep Dive](https://www.reachthefinals.com/patchnotes/arenaupdates830), 2025-10-02 | Seoul's Hospital Roof crossing was shortened from 60 m to 36 m to bring gadget crossings into reach. Other changes used side access and patches of cover. HORIZON gained an under-bridge route and segmented cover. NOZOMI/CITADEL received more dependable crossing options. |
| [Season 8 / Kyoto](https://www.reachthefinals.com/patchnotes/800) | Some interiors and basement access were simplified; fixed rooftop access, objective placement and climbable debris were adjusted. More doors are not automatically better. |
| [PRIME TIME arena reworks](https://www.reachthefinals.com/patchnotes/12-00) and [official Maps walkthrough](https://www.youtube.com/watch?v=TPfoKvvuPz8) | Monaco, Seoul and Skyway were revised with different additions to interiors, cover, approaches and objective spaces. Use the footage and release notes together; older overheads are not authoritative for new routes. |
| [Season 6: Las Vegas Stadium](https://www.reachthefinals.com/patchnotes/s6teaser) | Distinguishable casino identities coexist with clearer exits and less clutter along the principal routes. A strong local visual language need not come from increasing arena size. |
| [Season 11: Galaxy Estates](https://www.reachthefinals.com/patchnotes/11-00) | The speed tunnel connects areas, anti-gravity columns handle vertical travel, and collapsing towers can make new paths. Do not assume a transport shortcut and vertical access need to be the same mechanic. |
| [Official Fangwai City walkthrough](https://www.youtube.com/watch?v=13V-gLzcSeE), Joakim Stigsson | A first-party visual reference for studying how a released arena organizes landmarks, districts and traversal. No unverified timecodes. |
| [Cashout experiments](https://www.reachthefinals.com/patchnotes/cashoutblog), Matt Lowe | The team tracked what spawn and objective changes did to third-party encounters. Improvements in the opening wave did not automatically extend to later waves. |
| [Playstyles and new-player testing](https://www.reachthefinals.com/patchnotes/playstyles), Matt Lowe | New players verbalized where they were confused. The team compared onboarding contexts rather than interpreting experienced-player familiarity as proof. |
| [Midas de Laat: Noodling](https://midas.blog/a-key-to-my-level-design-process-noodling/) | An individual designer's workflow: explore questions in a rough playable space rather than expecting a paper plan to answer them. [Barbican field notes](https://midas.blog/barbican/) show one way to study layered routes and architectural eras. |

**Try in Rumble:** Test travel time and real grapple reach on the intended build and loadouts, not straight-line distances in a render. Give Bell Hall staggered landing options, a normal stair or indoor ascent and an exit off the roof. Run the Slipway bridge intact and removed; let a first-time player find the dock route without markers. Record route choice, time to first encounter, misreads, falls and repeat spawn failures separately. A visually different neighborhood is useful if it is also a navigational cue.

## World building, references and authoring

| Source | What the developers documented |
| --- | --- |
| [World Building: Creating Arenas](https://www.youtube.com/watch?v=M64Q7AYWK1g), official maps-team episode | Use as the studio's public overview of arena creation. Check the footage before treating any technique as specified. |
| [Making the Procedural Buildings](https://www.sidefx.com/community/making-the-procedural-buildings-of-the-finals-using-houdini/), Adrian Björkerud | A shared blockout informs walls, floors, windows, doors and roof pieces. Collision and occluders are produced downstream. Watertight, prefractured assets are prepared offline, with traversal and complete interiors in mind. |
| [Embark Asset Processor](https://www.sidefx.com/learn/talks/embark-asset-processor/), Erik Hallberg | Artists invoke processing from a Blender interface while Houdini handles background operations. The useful distinction is a simple artist-facing workflow around repeatable validation and asset generation. |
| [Embark Landscape Creation](https://www.sidefx.com/learn/talks/embark-landscape-creation/), Darko Pracic | Describes an Embark terrain workflow using LiDAR and shared 3D tools. This is terrain workflow evidence, not a claim about the source of every shipped arena. |
| [Las Vegas exteriors](https://pixelgoat.artstation.com/projects/eRQdaZ), Robert Berg; [Las Vegas interiors](https://lenzmonath.artstation.com/projects/m8JOO9), Lenz Monath | Fremont Street field reference supports the exteriors. Interior work proceeds from whitebox to modular sets, with destruction and performance influencing what ships. |
| [Bernal environment work](https://lenzmonath.artstation.com/projects/zx3mPQ), Lenz Monath; [Bernal theater and buildings](https://awgebert.artstation.com/projects/qJN8Zz), Andrew Gebert | Field reference, a shared material library and varied repeatable houses support the place. Early massing, modular kits, destruction conversion and optimization are separate steps. |
| [Fangwai City environment art](https://lenzmonath.artstation.com/projects/vbkZNd), Lenz Monath | Different real references can be combined into a believable fictional district while working with level design. |
| [Fortune Stadium](https://blackice.artstation.com/projects/RKelbA), Andrei Popescu | A rough shared layout and distinct architectural forms can lead players before the addition of many props. |
| [Kyoto environment work](https://pixelgoat.artstation.com/projects/eR4bmJ), Robert Berg; [Season 5 changes](https://www.reachthefinals.com/patchnotes/500) | Field scans and seasonal vegetation establish place. The studio later reduced bamboo clutter and tuned solid cover rather than abandoning the theme. |
| [Original Tilleby/Stigsson interview](https://www.theverge.com/2023/12/7/23991851/the-finals-embark-studios-launch-xbox-ps5-pc-steam-available-now) | A direct interview through a third-party publication: interconnected Vegas interiors, the implications of destruction for spaces behind facades, and frequent collaboration between art and level design. |

**Try in Rumble:** Lock street grade, curb and door thresholds before splitting a district among authors. Check sightlines and openings at player height, then detail one block end to end. A house's public-facing bay windows, stoop, width and roof rhythm can sell San Francisco without making every building a landmark. Keep a single source for visible mass, collision and support IDs. Rumble's browser stack does not need to change engines to use these ideas.

## Destruction, replication, performance and sound

| Source | What the developers documented |
| --- | --- |
| [Engineering Mayhem, GDC 2024](https://www.gdcvault.com/play/1034307/Engineering-Mayhem-Technical-Deep-Dive), Måns Isaksson | Public technical session listing covers authoring/fracture, structural analysis, physics, network replication and rendering. The listing is not an implementation spec. |
| [Creating a Dynamism Shooter](https://www.youtube.com/watch?v=hjUyrAGlHJI), Gustav Tilleby Silow | Player agency and systems reacting to each other are the point, not rubble as spectacle on its own. |
| [A New Chapter](https://www.reachthefinals.com/patchnotes/a-new-chapter) and [PRIME TIME](https://www.reachthefinals.com/patchnotes/12-00) | A sagging floor can become a route, and warnings give players a chance to react. Updates describe hinging, sagging, sound/visual warnings and audio occlusion work. |
| [Season 8](https://www.reachthefinals.com/patchnotes/800) | Cascading impacts and connected debris began with a bounded rollout; replay presentation records key movement, interaction and destruction events. |
| [Launch release](https://pdf.irpocket.com/C3659/BbNL/FM7o/n7FT.pdf#page=2) and [Meet the Makers: Movement](https://open.spotify.com/episode/2Mqvug5uMGg65U8yxvIarS) | Embark describes server-side movement/destruction for its game. The interview distinguishes replicated gameplay motion from presentation that supports responsiveness. That precedent does not replace Rumble's own authority model. |
| [Patch 8.9.0 performance notes](https://www.reachthefinals.com/patchnotes/890) | The team reports specific tuning for shader caching, memory/page faults, simpler meshes and threading on lower-core CPUs, alongside separate synchronization fixes. |
| [Meet the Makers: Audio](https://open.spotify.com/episode/5ciiOdwOaDP2s15jF8FUgd) and [official sound-making episode](https://www.youtube.com/watch?v=zds54ehEFkE) | Recordings and layers establish place, but useful cues need space in time and frequency. See the [transcript mirror](https://www.thefinals.wiki/wiki/Meet_The_Makers%CB%90_Audio) around 04:13–05:13 for the cue-mix discussion. |

**Try in Rumble:** Keep intact, unstable and settled states visually and audibly distinguishable. Still-camera flicker, browser GPU frame time and CPU fixed-tick collapse spikes are separate measurements. Extend the seeded collapse benchmark through settlement; time support, detach, settle and mesh application separately and record maximum as well as p95. Do not compare simultaneous graphics work to an isolated CPU run. Check four actually rendered network clients, including respawn occupancy and rejoining at a known ordered-edit point. Verify that traversal/collision agrees rather than trying to synchronize every cosmetic particle. Listen to cues in context, including a noisy lobby, a roof and the waterfront.

## Related Rumble material

- [Visual discovery audit](PLAYTEST_DISCOVERY_2026_12_16.md): historical baseline and timing limitations, not signoff.
- [Fracture bench](bench_fracture.mjs): read what the timer wraps before interpreting it as a fixed-tick or settle result.
- [Network protocol](../src/net/v4/wire_protocol.ts) and [mesh scheduler](../src/voxel/mesh_scheduler.ts): check current ownership and instrumentation before changing architecture.
- [Sound design matrix](../research/V8_SOUND_DESIGN_MATRIX.md): check existing cue priorities before proposing another mixer.

## More direct interviews and case studies

- [Stigsson on reproducing real buildings](https://www.reddit.com/r/thefinals/comments/1it1icj/comment/mdnmddw/) and [on map authoring](https://www.reddit.com/r/thefinals/comments/1it1icj/comment/mdnjdjt/) (developer AMA): preserve the recognizable qualities, adapt individual details and layout for the game, and iterate across disciplines. This describes Embark's practice, not legal advice.
- [Tilleby on combining places and styles](https://www.reddit.com/r/thefinals/comments/1it1icj/comment/mdnlik1/) (same AMA): the game-show framing allows places to be recombined without pretending to reproduce their real geography.
- [Stigsson on mode-specific chokepoints](https://www.reddit.com/r/thefinals/comments/1fud56f/comment/lq00cjg/): a choke that works in Fortune Stadium for one mode can work against an attack/defend layout. See also [Starlight Hollow's season notes](https://www.reachthefinals.com/patchnotes/10-00) and [official walkthrough](https://www.youtube.com/watch?v=luCYDXcy6j0).
- [Stigsson on HORIZON's visual language](https://www.linkedin.com/posts/joakim-stigsson-18002028_for-season-2-of-the-finals-we-created-a-map-activity-7416911565788024832-RvGx) and [Monaco and procedural workflows](https://www.linkedin.com/posts/joakim-stigsson-18002028_its-been-long-overdue-but-ive-finally-had-activity-7416557970009976832-3d_N): first-person production notes; sparse voxel environments lean on composition, materials and lighting to read without props.
- [Official Bernal reveal](https://www.reachthefinals.com/patchnotes/s5teaser) and [Fangwai release notes](https://www.reachthefinals.com/patchnotes/900): illustrations of a skyline cue organizing a town and of multiple neighborhoods drawing from different real places.
- [Game Informer developer interview](https://gameinformer.com/video-interview/2023/12/20/inside-the-48-hours-leading-up-to-the-finals-stealth-release), [Game Developer launch interview](https://www.gamedeveloper.com/audio/embark-studios-ai-let-devs-do-more-with-less-when-making-the-finals), [MP1st studio Q&A](https://mp1st.com/news/the-finals-interview-embark-talks-balancing-destruction-and-more): interviews about recognizable architecture, players making routes, and preserving structural foundations or routes that should not be erased.
- [AUTOMATON group interview](https://automaton-media.com/articles/interviewsjp/20240314-285795/): Japanese-language direct interview on HORIZON, combining traits from earlier arenas within one strong visual premise.
- [Pocket Tactics Vegas studio interview](https://www.pockettactics.com/the-finals/las-vegas-update): revisiting maps in response to feedback rather than treating the first version as definitive.

## Adding sources later

Prefer a developer's original talk, studio notes, a named portfolio or an original interview. Note map variant and release/date when verifiable, and link a particular minute or heading only after checking it. Label listing-only entries and transcript mirrors. Add what the developers actually showed, then a separate Rumble test it suggests. Do not copy entire interviews, import proprietary assets, or judge repeatable layout success from renders alone.
