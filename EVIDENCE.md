# Rumble Campaign Evidence & Scoreboard

**Single writer:** Director only. Workers read this file; never edit it.

## Phase 1 Baseline (Aftershock Competitive Teardown — Dec 13, 2026)

Source report: [research/MASTER_QA_REPORT.md](research/MASTER_QA_REPORT.md)

| Metric / Defect Class | Aftershock Observed Baseline | Rumble Target Gate (`verify_all.py`) |
|---|---|---|
| Collapse frame pacing | 5 FPS reports; live lag on RTX 4080 Super, RTX 3050 laptop, iPhone 17 Pro Max | GPU `p95 <= 18.0 ms` (`<= 16.7 ms` stretch), `<= 150` peak draw calls |
| Collapse audio | Harsh comb-filtered stacked collision buzz (`@NotTheAverageGamerz`, `@pogorskii`); X showcase `-41.5 LUFS`; iPhone silent | Procedural WebAudio DSP w/ voice caps + limiter; `max <= -1.0 dBFS`, `mean > -42 dBFS`, `DR >= 5 dB` |
| Viewport readability | 100% solid orange flash (`@indigox` f10) & opaque gray dust wallout (`@pogorskii`) | Depth-faded near-plane culling; `< 2` flat/washed frames (`luma std >= 10.0`) |
| Camera / collision | Camera clips under map into cyan void (`@indigox` f8) | `camera_underworld_events == 0`, `tunneling_events == 0` |
| Structural physics | Floating cantilevered overhangs, z-fighting slab soup, rubble jitter | Directional support-graph buckling, `>= 85%` sleeping at 8s, deterministic seed hash match |
| Controls / exploits | Weapon-switch cooldown bypass (`1` <-> `4`), conflicting keybinds | Persistent per-tool cooldowns, unified minimal HUD, zero-leak `R` reset (`<= 30 MB` / 3 resets) |
| Hosting / bundle | Hosted on Spawn runtime (1,114 versions over 5 days) | 100% static Cloudflare `pages.dev` bundle, `<= 15 MB` gzip (`< 8 MB` target), zero backend |

---

## Stage 1 — Collapse Bench Bake-Off Scoreboard

| Run ID | Lane / Architecture | `verify_all.py` | Backend | p95 ms | Draw Calls | Gzip MB | Sleeping @8s | Audio (Mean/Max dBFS) | Blind Multimodal Verdict | Status |
|---|---|---|---|---:|---:|---:|---:|---|---|---|
| *(none yet)* | — | — | — | — | — | — | — | — | — | Ready to launch |

---

## Stage 2 — Vertical Slice Integration Log

| Build | Commit | `verify_all.py` | Backend | Avg FPS | p50 / p95 / p99 ms | Draw Calls | Gzip MB | Sleeping @8s | Reset Leak | Audio (Mean/Max/DR) | Multimodal Audit |
|---|---|---|---|---:|---|---:|---:|---:|---|---|---|
| **v1 Integrated Baseline** | `main` (v1) | **PASS** | ANGLE Metal (Apple M4) | ~532 | 1.0 / 5.7 / 9.6 | 82 | 0.882 | 100% | 0.0 MB | -18.4 / -1.8 / 16.6 dB | **Pass with polish targets**: train-through-tower collapse & audio already beat Aftershock; next pass upgrades PBR detail, fireballs/embers/smoke-carving contrast, organic debris SFX, and ragdoll exaggeration. |

---

## Retired Dead Ends & Decisions

*(Logged automatically as lanes report back.)*
