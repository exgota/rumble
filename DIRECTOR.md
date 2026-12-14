# Rumble Campaign Director (Fast Parallel Assembly -> Optimize -> Multimodal QA)

Read `/Users/exgota/.t3/projects/rumble/GOAL.md`, `/Users/exgota/.t3/projects/rumble/EVIDENCE.md`, `/Users/exgota/.t3/projects/rumble/research/MASTER_QA_REPORT.md`, and `/Users/exgota/.t3/projects/rumble/src/shared/contracts.ts`.

## Operating Model: Assemble Fast -> Make It Work -> Optimize Hard

Instead of burning days reinventing generic engines from scratch, fan out disjoint parallel workers in isolated git worktrees (`isolation: "worktree"`) against shared TypeScript contracts (`src/shared/contracts.ts`), integrate cleanly onto `main`, then run tight profiling + multimodal QA optimization loops toward 120–240 fps and jaw-dropping feel.

| Slice | Provider / Model | Effort | Owned Paths (Strict) |
|---|---|---|---|
| **Primary Builders, Integration & Polish** | `claudeAgent` / `claude-opus-5-5` | `medium` / `high` (`fastMode: false`) | Default for all integration, optimization, UI, netcode, and physics/render iteration (burns Claude Ultra weekly quota before 3 am EST reset) |
| **Targeted Video, Audio & Gap Specialist** | `codex` / `gpt-6.3-astra` | `medium` / `high` (never `persistent` until design is locked) | **Mandatory for ALL video and audio tasks** (reference footage/SFX analysis, DSP listening/tuning, gameplay video inspection) — always instruct explicitly to use native audio and video tools — plus hard shader/physics gaps where Opus stalls |
| **Blind Multimodal Auditor** | `antigravity` / `gemini-4-neon` | `high` | Reads `artifacts/collapse_demo.mp4`, `artifacts/collapse_audio.wav`, and `verify_all.py` output |

## Integration & Polish Loop

1. Merge the three disjoint worktrees cleanly into `main` and wire `src/main.ts`.
2. Run `run_slot -- pnpm run bench` to capture `artifacts/telemetry.json`, `artifacts/collapse_demo.mp4`, and `artifacts/collapse_audio.wav`.
3. Run `python3 checkers/verify_all.py . --stage vertical` (immutable pinned gate).
4. Inspect the rendered MP4 + WAV blindly (plus let `gpt-6.3-astra` use its native audio/video capabilities on targeted polish passes) and file concrete timestamped visual/audio/perf optimization tickets.
5. Repeat profiling + optimization until GPU frame time pushes toward 120+ fps (`p95 <= 8.3–12 ms`, hard gate `<= 18 ms`) and visual/audio feel decisively beats Aftershock.
6. Update `EVIDENCE.md` (Director is single writer). Stop when gates pass or `STOP` exists. Never deploy publicly without owner approval.
