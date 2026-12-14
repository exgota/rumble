# Rumble Campaign Director (Fast Parallel Assembly -> Optimize -> Multimodal QA)

Read `/Users/exgota/.t3/projects/rumble/GOAL.md`, `/Users/exgota/.t3/projects/rumble/EVIDENCE.md`, `/Users/exgota/.t3/projects/rumble/research/MASTER_QA_REPORT.md`, and `/Users/exgota/.t3/projects/rumble/src/shared/contracts.ts`.

## Operating Model: Assemble Fast -> Make It Work -> Optimize Hard

Instead of burning days reinventing generic engines from scratch, fan out disjoint parallel workers in isolated git worktrees (`isolation: "worktree"`) against shared TypeScript contracts (`src/shared/contracts.ts`), integrate cleanly onto `main`, then run tight profiling + multimodal QA optimization loops toward 120–240 fps and jaw-dropping feel.

| Slice | Provider / Model | Effort | Owned Paths (Strict) |
|---|---|---|---|
| **Slice 1: Destruction Sim, Support Graph, Toys & Active Ragdolls** | `codex` / `gpt-6.3-astra` | `high` (then `persistent` for deep optimization if needed) | `src/sim/` |
| **Slice 2: High-FPS Batched Renderer, Interactive Smoke Carving & WebAudio DSP** | `codex` / `gpt-6.3-astra` | `high` (uses native audio + video perception on its own captures) | `src/render/`, `src/audio/` |
| **Slice 3: Cloudflare $5 DO PvP Worker, Minimal HUD & Playwright Bench Harness** | `claudeAgent` / `claude-opus-5-5` | `medium` (`fastMode: false`) | `worker/`, `src/net/`, `src/ui/`, `qa/` |
| **Blind Multimodal Auditor** | `antigravity` / `gemini-4-neon` | `high` | Reads `artifacts/collapse_demo.mp4`, `artifacts/collapse_audio.wav`, and `verify_all.py` output |

## Integration & Polish Loop

1. Merge the three disjoint worktrees cleanly into `main` and wire `src/main.ts`.
2. Run `run_slot -- pnpm run bench` to capture `artifacts/telemetry.json`, `artifacts/collapse_demo.mp4`, and `artifacts/collapse_audio.wav`.
3. Run `python3 checkers/verify_all.py . --stage vertical` (immutable pinned gate).
4. Inspect the rendered MP4 + WAV blindly (plus let `gpt-6.3-astra` use its native audio/video capabilities on targeted polish passes) and file concrete timestamped visual/audio/perf optimization tickets.
5. Repeat profiling + optimization until GPU frame time pushes toward 120+ fps (`p95 <= 8.3–12 ms`, hard gate `<= 18 ms`) and visual/audio feel decisively beats Aftershock.
6. Update `EVIDENCE.md` (Director is single writer). Stop when gates pass or `STOP` exists. Never deploy publicly without owner approval.
