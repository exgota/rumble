# Aftershock | Public playtest evidence, December 13, 2026

**Prioritize collapse sound and frame pacing.** One uploader and a viewer independently disliked the effects in the same thread. Performance reports range from smooth play to single-digit FPS. Preserve the instant reset and progressive breakage. These are recommendations for a tech demo. No defect was reproduced locally.

## Audio and visuals

[@davidprocha7708 (46 minutes ago)](https://www.youtube.com/watch?v=YSTMONsqac4&lc=UgxHP2ZWzAIj6Gzh-7p4AaABAg) criticized the effects. Uploader [@NotTheAverageGamerz (43 minutes ago)](https://www.youtube.com/watch?v=YSTMONsqac4&lc=UgxHP2ZWzAIj6Gzh-7p4AaABAg.AeNmHJn59cXAeNmcTTqULc) singled out simultaneous falling debris. Both compared the game to Teardown. Compare one impact with a sustained collapse at fixed gain. Check overlapping voices and repeated samples before adjusting master volume. [@sourc3C (2 hours ago)](https://www.youtube.com/watch?v=Z2BXd8CsTGI&lc=Ugw2hSf72t6eUdRXJAt4AaABAg) disliked the visuals relative to modern shooters, while [@mrburns366 (36 minutes ago)](https://www.youtube.com/watch?v=YSTMONsqac4&lc=Ugye2oYJtRkugWFuNnd4AaABAg.AeNBCpbcZVnAeNnQrEOm4M) liked the look. Neither identified a rendering defect.

## Performance, FPS and loading

[@Anton-e7u7g (1 day ago)](https://www.youtube.com/watch?v=QGWNaB3tPwk&lc=UgynvgoeAgiUh0E-Rx94AaABAg) reported 5 FPS without hardware details. [@FOXBATIC (1 day ago)](https://www.youtube.com/watch?v=QGWNaB3tPwk&lc=Ugx6vy1pGN_MDEYyuu14AaABAg) reported slowdown on a 3050 laptop. [@markussssss05 (1 day ago)](https://www.youtube.com/watch?v=QGWNaB3tPwk&lc=UgwjrcHF-6gUjOulEuR4AaABAg) reported desktop lag. Separate accounts, unknown settings. Conversely [@JMac1980 (2 days ago)](https://www.youtube.com/watch?v=-pgxbOjHsNA&lc=UgxUUmN-DrPuFnau0E14AaABAg) reported smooth MacBook play and [@MrDanimal66601 (9 hours ago)](https://www.youtube.com/watch?v=Z2BXd8CsTGI&lc=UgyAMeChNxdzHJFGdCt4AaABAg) praised performance after trying it. [@beastinfury5429 (2 days ago)](https://www.youtube.com/watch?v=-pgxbOjHsNA&lc=UgxDOCerFMs7ENf2UGp4AaABAg) expressed disbelief, without a measurement. Compare cold start, idle, first collapse and sustained rubble on the same map. Record frame times and hardware. No timed load failure surfaced.

Uploader [@SomethingBigAI (2 days ago)](https://www.youtube.com/watch?v=-pgxbOjHsNA&lc=UgxUUmN-DrPuFnau0E14AaABAg.AeI9FilPYzuAeIA2qzAOcq) reported roughly 10,000 players and qualified how well the game was holding up. This supplies no server telemetry or per-room count. [@AIWorkflowZone (1 day ago)](https://www.youtube.com/watch?v=-pgxbOjHsNA&lc=UgwKJvu19tITu1CMN2p4AaABAg) praised apparent performance in the demo.

## Physics and destruction

[@spaikushaNe200 (19 hours ago)](https://www.youtube.com/watch?v=QGWNaB3tPwk&lc=UgyfAwWLXKIUUSZjEcR4AaABAg) preferred Teardown physics. [@starsclub1999 (15 hours ago)](https://www.youtube.com/watch?v=QGWNaB3tPwk&lc=UgwlpaXPpwAF5iwnvnp4AaABAg.AeKB40H7GjNAeMCnoa7dEK) claimed preauthored collapses without evidence. Test the perception by removing opposite supports on fresh copies of one structure and comparing fall direction. [archidbkb, Reddit, 21m ago at capture](https://www.reddit.com/r/TopologyAI/comments/1yiql2h/comment/19tzj31czzy5e/) also recognized Teardown. Similarity alone establishes no implementation detail.

## Controls, camera and HUD

No specific failure identified. Inspect the street-driving and water clips below for camera obstruction and readable prompts during viewpoint changes. These are proposed checks.

## Winch, grapple and vehicles

The winch chapter below presents a building split as a highlight. Check whether both anchors follow separated pieces and whether releasing restores control. No verified grapple or vehicle defect in the sampled comments.

## Heist softlocks

No reproducible lock reported in this sample. Test objective recovery after the train derails or a required object becomes inaccessible. Verify restart clears mission state. [Mike Pearl, Gizmodo, Dec 13, 12:45 pm ET](https://gizmodo.com/is-this-the-first-ai-generated-video-game-thats-actually-fun-2000852178) broadly describes unfinished modes without identifying a heist blocker. He compares the immediate destruction to Rampage and reports playing on a 2022 MacBook Air.

## What to keep

[@mattstopa9436 (2 days ago)](https://www.youtube.com/watch?v=-pgxbOjHsNA&lc=UgwwqipfFBDxdA-dneB4AaABAg) explicitly returned for repeated play. [@Frabbi01GTA (1 day ago)](https://www.youtube.com/watch?v=-pgxbOjHsNA&lc=UgxGheNbqloujuh9j354AaABAg) was enthusiastic and speculated about GTA. [@MARKULECHKAPURP (1 day ago)](https://www.youtube.com/watch?v=QGWNaB3tPwk&lc=UgxYnt3QBjN3v-p7qbp4AaABAg.AeK4YsJlIV8AeKAHspbRJn) values Teardown’s missions and mods but sees Aftershock as casual entertainment. For a demo, let players repeat the same collapse from a different angle before adding missions.

## Footage and sound measurements

Each clip lasts 24 seconds. FFmpeg volumedetect measures the published mix including commentary and encoding. Peaks cannot establish game-engine clipping. Visual review used sampled frames. Chapter names come from the uploaders.

- [NotTheAverageGamerz 3:00](https://www.youtube.com/watch?v=YSTMONsqac4&t=180s) · [Dense debris and dust beside buildings](web_clips/city_collapse.mp4) · mean -18.7 / peak 0.0 dBFS

- [NotTheAverageGamerz 4:05](https://www.youtube.com/watch?v=YSTMONsqac4&t=245s) · [Waterline and partially submerged view](web_clips/dam_water.mp4) · mean -16.7 / peak 0.0 dBFS

- [NotTheAverageGamerz 8:00](https://www.youtube.com/watch?v=YSTMONsqac4&t=480s) · [Third-person car and street geometry](web_clips/street_driving.mp4) · mean -16.3 / peak 0.0 dBFS

- [offmylawn 4:00](https://www.youtube.com/watch?v=Z2BXd8CsTGI&t=240s) · [Uploader labels this chapter a winch split. Inspect attachment and separation.](web_clips/winch_chapter.mp4) · mean -21.8 / peak -1.5 dBFS

- [offmylawn 10:58](https://www.youtube.com/watch?v=Z2BXd8CsTGI&t=658s) · [Bulldozer and crane chapter. Inspect camera visibility.](web_clips/construction_site.mp4) · mean -21.1 / peak -1.6 dBFS

- [КАМИФЛЕКС 2:05](https://www.youtube.com/watch?v=QGWNaB3tPwk&t=125s) · [Phone footage intercut with desktop gameplay](web_clips/phone_comparison.mp4) · mean -12.7 / peak -0.5 dBFS

## Coverage and limits

Read all 72 comments and replies on [Shumer’s review, Aftershock starts at 10:08](https://www.youtube.com/watch?v=-pgxbOjHsNA&t=608s). No specific gameplay defect there. The separate 6:24 physics chapter was excluded. Supplemental comments were screened for relevant terms and context. Russian comments are paraphrased in English. YouTube supplies relative publication ages here, without exact clock times. Links target comment IDs. No playback time was inferred for untimed remarks.

- [Mr and Mrs Linux](https://www.youtube.com/watch?v=B0hIaoqHlCQ) · 20261213 · 0 comments returned

- [Matt Shumer | Something Big is Happening](https://www.youtube.com/watch?v=-pgxbOjHsNA) · 20261211 · 72 comments returned

- [NotTheAverageGamerz](https://www.youtube.com/watch?v=YSTMONsqac4) · 20261213 · 10 comments returned

- [КАМИФЛЕКС](https://www.youtube.com/watch?v=QGWNaB3tPwk) · 20261212 · 283 comments returned

- [offmylawn](https://www.youtube.com/watch?v=Z2BXd8CsTGI) · 20261213 · 15 comments returned

Searched Reddit, Hacker News, YouTube and web coverage. No relevant Hacker News thread surfaced. A Teapawt mirror returned a browser challenge and was excluded. No Chrome or Grok access. Clips are inspection references, not proof of specific bugs.

