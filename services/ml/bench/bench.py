"""Spike S3 benchmark script for Demucs on RTX 4050 (6 GB VRAM).

Usage:
  python bench/bench.py --inputs <folder> [--models htdemucs htdemucs_6s] [--out bench/results.json]
"""

from __future__ import annotations

import argparse
import json
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

import numpy as np
import psutil
import soundfile as sf
import torch
from demucs.apply import apply_model
from demucs.pretrained import get_model


def sample_nvidia_smi_mb() -> float | None:
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
            text=True,
            timeout=2,
        )
        return float(out.strip().splitlines()[0])
    except Exception:
        return None


def load_audio_44k_stereo(path: Path) -> tuple[torch.Tensor, int, float]:
    data, sr = sf.read(str(path), always_2d=True, dtype="float32")
    if data.shape[1] == 1:
        data = np.repeat(data, 2, axis=1)
    elif data.shape[1] > 2:
        data = data[:, :2]
    tensor = torch.from_numpy(data.T).contiguous()  # (2, frames)
    if sr != 44100:
        import torchaudio

        tensor = torchaudio.functional.resample(tensor, sr, 44100)
        sr = 44100
    duration_sec = tensor.shape[1] / sr
    return tensor, sr, duration_sec


def run_single(
    model_name: str,
    audio: torch.Tensor,
    duration_sec: float,
    device: str,
    segment: float | None,
    shifts: int,
    overlap: float,
) -> dict[str, Any]:
    proc = psutil.Process()
    peak_ram_mb = proc.memory_info().rss / (1024 * 1024)
    peak_smi_mb = sample_nvidia_smi_mb() or 0.0
    stop_event = threading.Event()

    def monitor() -> None:
        nonlocal peak_ram_mb, peak_smi_mb
        while not stop_event.is_set():
            ram = proc.memory_info().rss / (1024 * 1024)
            if ram > peak_ram_mb:
                peak_ram_mb = ram
            if device == "cuda":
                smi = sample_nvidia_smi_mb()
                if smi is not None and smi > peak_smi_mb:
                    peak_smi_mb = smi
            stop_event.wait(0.25)

    mon = threading.Thread(target=monitor, daemon=True)
    mon.start()

    try:
        if device == "cuda":
            torch.cuda.empty_cache()
            torch.cuda.reset_peak_memory_stats()

        t0 = time.perf_counter()
        model = get_model(model_name)
        model.to(device)
        model.eval()

        mix = audio.unsqueeze(0).to(device)  # (1, 2, frames)
        kwargs: dict[str, Any] = {
            "shifts": shifts,
            "overlap": overlap,
            "split": True,
            "progress": False,
        }
        if segment is not None:
            kwargs["segment"] = segment

        with torch.no_grad():
            stems = apply_model(model, mix, **kwargs)  # (1, S, 2, frames)
        if device == "cuda":
            torch.cuda.synchronize()
        wall_sec = time.perf_counter() - t0

        torch_peak_vram_mb = (
            torch.cuda.max_memory_allocated() / (1024 * 1024) if device == "cuda" else 0.0
        )

        # Residual check: sum of stems vs input
        reconstructed = stems.sum(dim=1).squeeze(0).cpu()
        orig = audio.cpu()
        src_energy = float((orig**2).mean().item())
        res_energy = float(((orig - reconstructed) ** 2).mean().item())
        residual_db = 10.0 * np.log10((res_energy + 1e-12) / (src_energy + 1e-12))

        del stems, mix, model
        if device == "cuda":
            torch.cuda.empty_cache()

        return {
            "status": "ok",
            "model": model_name,
            "device": device,
            "segment": segment if segment is not None else "default",
            "shifts": shifts,
            "overlap": overlap,
            "durationSec": round(duration_sec, 2),
            "wallSec": round(wall_sec, 3),
            "secPerAudioMin": round(wall_sec / (duration_sec / 60.0), 3),
            "torchPeakVramMb": round(torch_peak_vram_mb, 1),
            "nvidiaSmiPeakMb": round(peak_smi_mb, 1),
            "peakRamMb": round(peak_ram_mb, 1),
            "residualDb": round(residual_db, 2),
        }
    except Exception as exc:
        return {
            "status": "error",
            "model": model_name,
            "device": device,
            "segment": segment if segment is not None else "default",
            "shifts": shifts,
            "overlap": overlap,
            "durationSec": round(duration_sec, 2),
            "error": str(exc),
        }
    finally:
        stop_event.set()
        mon.join(timeout=1.0)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--inputs", type=Path, required=True, help="Folder of WAV/FLAC/MP3 inputs")
    parser.add_argument("--out", type=Path, default=Path("bench/results.json"))
    parser.add_argument("--models", nargs="+", default=["htdemucs", "htdemucs_6s"])
    parser.add_argument("--segments", nargs="+", default=["default", "6", "4"])
    parser.add_argument("--shifts", nargs="+", type=int, default=[0, 1])
    parser.add_argument("--overlap", type=float, default=0.25)
    parser.add_argument("--cpu-compare", action="store_true", help="Run 1st input on CPU too")
    args = parser.parse_args()

    files = sorted(
        p for p in args.inputs.iterdir() if p.suffix.lower() in {".wav", ".flac", ".mp3", ".ogg"}
    )
    if not files:
        raise SystemExit(f"No audio files found in {args.inputs}")

    device = "cuda" if torch.cuda.is_available() else "cpu"
    results: list[dict[str, Any]] = []

    for file_idx, fpath in enumerate(files):
        audio, _sr, dur = load_audio_44k_stereo(fpath)
        print(f"\n=== Input [{file_idx+1}/{len(files)}]: {fpath.name} ({dur:.1f}s) ===")
        for model_name in args.models:
            for seg_raw in args.segments:
                seg = None if seg_raw == "default" else float(seg_raw)
                for sh in args.shifts:
                    res = run_single(model_name, audio, dur, device, seg, sh, args.overlap)
                    res["file"] = fpath.name
                    results.append(res)
                    print(json.dumps(res))

        if args.cpu_compare and file_idx == 0 and device == "cuda":
            res_cpu = run_single("htdemucs", audio, dur, "cpu", 6.0, 0, args.overlap)
            res_cpu["file"] = fpath.name
            results.append(res_cpu)
            print("CPU compare:", json.dumps(res_cpu))

    args.out.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "gpuName": torch.cuda.get_device_name(0) if torch.cuda.is_available() else None,
        "torchVersion": torch.__version__,
        "cudaVersion": torch.version.cuda,
        "runs": results,
    }
    args.out.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    print(f"\nSaved benchmark results to {args.out}")


if __name__ == "__main__":
    main()
