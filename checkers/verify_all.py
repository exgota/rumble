#!/usr/bin/env python3
"""Immutable Rumble verification gate for static Pages.dev builds, Collapse Bench
telemetry, and captured gameplay video/audio artifacts.

Usage:
  python3 checkers/verify_all.py <run_dir> [--stage bench|vertical]

Expected layout inside <run_dir>:
  dist/index.html                Static Cloudflare Pages.dev build output
  artifacts/telemetry.json       Raw per-frame & physics soak telemetry
  artifacts/collapse_demo.mp4    Captured 1280x720+ gameplay collapse video (>=10s)
  artifacts/collapse_audio.wav   Captured collapse audio track (>=10s)
"""

import argparse
import gzip
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile


MAX_GZIP_BYTES = 15 * 1024 * 1024  # 15 MB hard ceiling for fast Pages.dev boot
EXTERNAL_SCRIPT_RE = re.compile(r"<script[^>]+src=['\"]https?://", re.I)


def percentile(values: list[float], p: float) -> float:
    if not values:
        return float("inf")
    s = sorted(values)
    idx = (len(s) - 1) * (p / 100.0)
    lo = math.floor(idx)
    hi = math.ceil(idx)
    if lo == hi:
        return s[lo]
    return s[lo] + (s[hi] - s[lo]) * (idx - lo)


def check_bundle(dist_dir: Path) -> dict:
    errors: list[str] = []
    warnings: list[str] = []
    index_html = dist_dir / "index.html"
    if not dist_dir.is_dir():
        return {"passed": False, "errors": [f"missing dist directory: {dist_dir}"], "warnings": []}
    if not index_html.is_file() or index_html.stat().st_size == 0:
        errors.append("missing or empty dist/index.html")
    else:
        html_text = index_html.read_text(errors="replace")
        if EXTERNAL_SCRIPT_RE.search(html_text):
            errors.append("dist/index.html loads external http(s) <script> dependency (must be self-contained for Pages.dev)")

    raw_bytes = 0
    gzip_bytes = 0
    file_count = 0
    wasm_files: list[str] = []
    for root, _, files in os.walk(dist_dir):
        for fname in files:
            fpath = Path(root) / fname
            data = fpath.read_bytes()
            raw_bytes += len(data)
            gzip_bytes += len(gzip.compress(data, compresslevel=6))
            file_count += 1
            if fname.endswith(".wasm"):
                wasm_files.append(str(fpath.relative_to(dist_dir)))

    if gzip_bytes > MAX_GZIP_BYTES:
        errors.append(f"total gzip bundle size {gzip_bytes / (1024*1024):.2f} MB exceeds 15.00 MB ceiling")
    if file_count == 0:
        errors.append("dist/ contains zero files")
    if not wasm_files:
        warnings.append("no .wasm binary found in dist/ (allowed only for WebGPU-compute-first architecture)")

    return {
        "passed": len(errors) == 0,
        "file_count": file_count,
        "raw_mb": round(raw_bytes / (1024 * 1024), 3),
        "gzip_mb": round(gzip_bytes / (1024 * 1024), 3),
        "wasm_files": wasm_files,
        "errors": errors,
        "warnings": warnings,
    }


def check_telemetry(telemetry_path: Path, stage: str) -> dict:
    errors: list[str] = []
    warnings: list[str] = []
    if not telemetry_path.is_file():
        return {"passed": False, "errors": [f"missing telemetry file: {telemetry_path}"], "warnings": []}

    try:
        data = json.loads(telemetry_path.read_text())
    except Exception as exc:
        return {"passed": False, "errors": [f"invalid telemetry JSON: {exc}"], "warnings": []}

    required = [
        "seed",
        "renderer_backend",
        "duration_sec",
        "frame_times_ms",
        "peak_draw_calls",
        "peak_active_rigid_bodies",
        "chunks_detached",
        "sleeping_ratio_at_8s",
        "tunneling_events",
        "nan_or_inf_events",
        "camera_underworld_events",
        "console_errors",
        "page_errors",
        "reset_heap_growth_mb",
        "determinism_hash_match",
    ]
    missing = [k for k in required if k not in data]
    if missing:
        errors.append(f"missing telemetry fields: {missing}")
        return {"passed": False, "errors": errors, "warnings": warnings}

    frames = data["frame_times_ms"]
    if not isinstance(frames, list) or len(frames) < 240:
        errors.append(f"frame_times_ms must contain >= 240 raw frame samples (got {len(frames) if isinstance(frames, list) else type(frames).__name__})")
        p50 = p95 = p99 = float("inf")
    else:
        numeric_frames = [float(x) for x in frames if isinstance(x, (int, float)) and math.isfinite(x) and x > 0]
        if len(numeric_frames) != len(frames):
            errors.append("frame_times_ms contains non-positive or non-finite values")
        p50 = percentile(numeric_frames, 50)
        p95 = percentile(numeric_frames, 95)
        p99 = percentile(numeric_frames, 99)

    backend = str(data["renderer_backend"]).lower()
    is_software = "swiftshader" in backend or "software" in backend
    p95_limit = 33.4 if is_software else 18.0
    if is_software:
        warnings.append(f"telemetry captured on software renderer ({backend}); GPU run required before crowning champion")
    if p95 > p95_limit:
        errors.append(f"p95 frame time {p95:.2f} ms exceeds {p95_limit:.1f} ms limit for {backend}")

    if float(data["duration_sec"]) < 10.0:
        errors.append(f"duration_sec {data['duration_sec']} < 10.0s")
    if int(data["peak_draw_calls"]) > 150:
        errors.append(f"peak_draw_calls {data['peak_draw_calls']} > 150")
    if int(data["peak_active_rigid_bodies"]) < 150:
        errors.append(f"peak_active_rigid_bodies {data['peak_active_rigid_bodies']} < 150 (insufficient structural fracture)")
    if int(data["chunks_detached"]) < 80:
        errors.append(f"chunks_detached {data['chunks_detached']} < 80 (building did not meaningfully collapse)")
    if float(data["sleeping_ratio_at_8s"]) < 0.85:
        errors.append(f"sleeping_ratio_at_8s {data['sleeping_ratio_at_8s']:.3f} < 0.85 (rubble failed to settle)")
    if int(data["tunneling_events"]) != 0:
        errors.append(f"tunneling_events = {data['tunneling_events']} (must be 0)")
    if int(data["nan_or_inf_events"]) != 0:
        errors.append(f"nan_or_inf_events = {data['nan_or_inf_events']} (must be 0)")
    if int(data["camera_underworld_events"]) != 0:
        errors.append(f"camera_underworld_events = {data['camera_underworld_events']} (must be 0)")
    if int(data["console_errors"]) != 0 or int(data["page_errors"]) != 0:
        errors.append(f"runtime JS errors detected: console={data['console_errors']} page={data['page_errors']}")
    if float(data["reset_heap_growth_mb"]) > 30.0:
        errors.append(f"reset_heap_growth_mb {data['reset_heap_growth_mb']:.2f} MB > 30.0 MB across 3 resets")
    if data["determinism_hash_match"] is not True:
        errors.append("determinism_hash_match must be true across matched seed runs")

    if stage == "vertical":
        if int(data.get("ragdoll_knockbacks_observed", 0)) < 1:
            errors.append("vertical stage requires ragdoll_knockbacks_observed >= 1")
        if int(data.get("heist_or_setpiece_triggers", 0)) < 1:
            errors.append("vertical stage requires heist_or_setpiece_triggers >= 1")

    return {
        "passed": len(errors) == 0,
        "renderer_backend": data["renderer_backend"],
        "frame_count": len(frames) if isinstance(frames, list) else 0,
        "p50_ms": round(p50, 2) if math.isfinite(p50) else None,
        "p95_ms": round(p95, 2) if math.isfinite(p95) else None,
        "p99_ms": round(p99, 2) if math.isfinite(p99) else None,
        "peak_draw_calls": data["peak_draw_calls"],
        "peak_active_rigid_bodies": data["peak_active_rigid_bodies"],
        "chunks_detached": data["chunks_detached"],
        "sleeping_ratio_at_8s": data["sleeping_ratio_at_8s"],
        "errors": errors,
        "warnings": warnings,
    }


def check_media(video_path: Path, audio_path: Path) -> dict:
    errors: list[str] = []
    warnings: list[str] = []
    video_info: dict = {}
    audio_info: dict = {}

    if not video_path.is_file() or video_path.stat().st_size == 0:
        errors.append(f"missing or empty video: {video_path}")
    else:
        probe = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=width,height,avg_frame_rate,codec_name:format=duration",
                "-of",
                "json",
                str(video_path),
            ],
            capture_output=True,
            text=True,
        )
        if probe.returncode != 0:
            errors.append(f"ffprobe failed on video: {probe.stderr.strip()}")
        else:
            pdata = json.loads(probe.stdout)
            streams = pdata.get("streams", [])
            if not streams:
                errors.append("no video stream found in collapse_demo.mp4")
            else:
                st = streams[0]
                width = int(st.get("width", 0))
                height = int(st.get("height", 0))
                dur = float(pdata.get("format", {}).get("duration", 0.0))
                rate_str = st.get("avg_frame_rate", "0/1")
                num, den = (rate_str.split("/") + ["1"])[:2]
                fps = float(num) / max(float(den), 1.0)
                video_info = {
                    "width": width,
                    "height": height,
                    "duration_sec": round(dur, 2),
                    "fps": round(fps, 2),
                    "codec": st.get("codec_name"),
                }
                if width < 1280 or height < 720:
                    errors.append(f"video resolution {width}x{height} below 1280x720 minimum")
                if dur < 10.0:
                    errors.append(f"video duration {dur:.2f}s < 10.0s")
                if fps < 24.0:
                    errors.append(f"video fps {fps:.2f} < 24.0")

                # Anti-washout / near-plane blinding check across 10 sampled frames
                with tempfile.TemporaryDirectory() as tmp:
                    out_pat = str(Path(tmp) / "f_%02d.ppm")
                    sample_fps = max(0.2, min(1.0, 10.0 / max(dur, 1.0)))
                    subprocess.run(
                        [
                            "ffmpeg",
                            "-v",
                            "error",
                            "-i",
                            str(video_path),
                            "-vf",
                            f"fps={sample_fps:.4f},scale=160:90",
                            "-frames:v",
                            "10",
                            out_pat,
                        ],
                        check=False,
                    )
                    low_var_frames = 0
                    stds: list[float] = []
                    for ppm in sorted(Path(tmp).glob("f_*.ppm")):
                        raw = ppm.read_bytes()
                        # Parse P6 header (magic, dims, maxval)
                        parts = raw.split(None, 3)
                        if len(parts) == 4:
                            pix = parts[3]
                            # Sample every 3rd byte (luminance proxy across R,G,B)
                            vals = pix[::3]
                            if vals:
                                mean = sum(vals) / len(vals)
                                var = sum((v - mean) ** 2 for v in vals) / len(vals)
                                std = math.sqrt(var)
                                stds.append(round(std, 2))
                                if std < 10.0:
                                    low_var_frames += 1
                    video_info["sampled_frame_luma_stds"] = stds
                    if low_var_frames >= 2:
                        errors.append(
                            f"detected {low_var_frames} near-flat/blinded frames (std < 10.0; likely near-plane smoke/flash washout)"
                        )

    if not audio_path.is_file() or audio_path.stat().st_size == 0:
        errors.append(f"missing or empty audio: {audio_path}")
    else:
        aprobe = subprocess.run(
            ["ffmpeg", "-i", str(audio_path), "-af", "volumedetect", "-f", "null", "-"],
            capture_output=True,
            text=True,
        )
        stderr = aprobe.stderr
        mean_m = re.search(r"mean_volume:\s*([-\d.]+)\s*dB", stderr)
        max_m = re.search(r"max_volume:\s*([-\d.]+)\s*dB", stderr)
        if not mean_m or not max_m:
            errors.append("could not parse ffmpeg volumedetect from collapse_audio.wav")
        else:
            mean_db = float(mean_m.group(1))
            max_db = float(max_m.group(1))
            dyn_range = round(max_db - mean_db, 2)
            audio_info = {
                "mean_dbfs": mean_db,
                "max_dbfs": max_db,
                "dynamic_range_db": dyn_range,
            }
            if max_db > -0.9:
                errors.append(f"audio max_volume {max_db:.1f} dBFS exceeds -1.0 dBFS limiter ceiling (clipping risk)")
            if mean_db < -42.0:
                errors.append(f"audio mean_volume {mean_db:.1f} dBFS is too quiet / effectively silent")
            if dyn_range < 5.0:
                errors.append(f"audio dynamic range {dyn_range:.1f} dB < 5.0 dB (flat static buzz risk)")

    return {
        "passed": len(errors) == 0,
        "video": video_info,
        "audio": audio_info,
        "errors": errors,
        "warnings": warnings,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run_dir", type=Path, help="Path to run directory containing dist/ and artifacts/")
    parser.add_argument("--stage", choices=["bench", "vertical"], default="bench")
    args = parser.parse_args()

    run_dir = args.run_dir.resolve()
    bundle = check_bundle(run_dir / "dist")
    telemetry = check_telemetry(run_dir / "artifacts" / "telemetry.json", args.stage)
    media = check_media(
        run_dir / "artifacts" / "collapse_demo.mp4",
        run_dir / "artifacts" / "collapse_audio.wav",
    )

    passed_all = bool(bundle["passed"] and telemetry["passed"] and media["passed"])
    report = {
        "run_dir": str(run_dir),
        "stage": args.stage,
        "passed_all": passed_all,
        "bundle": bundle,
        "telemetry": telemetry,
        "media": media,
    }
    print(json.dumps(report, indent=2))
    return 0 if passed_all else 1


if __name__ == "__main__":
    sys.exit(main())
