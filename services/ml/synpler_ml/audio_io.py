"""WAV validation, 44.1 kHz stereo normalization, and PCM16 writing."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
import soundfile as sf


class AudioValidationError(Exception):
    def __init__(self, code: str, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code


@dataclass
class WavInfo:
    sample_rate: int
    channels: int
    frames: int
    duration_sec: float


def validate_wav_file(wav_path: Path, max_duration_sec: int, max_upload_mb: int) -> WavInfo:
    if not wav_path.exists():
        raise AudioValidationError("BAD_AUDIO", "Audio file missing.", 400)

    size_bytes = wav_path.stat().st_size
    if size_bytes > max_upload_mb * 1024 * 1024:
        raise AudioValidationError(
            "TOO_LARGE",
            f"Upload exceeds {max_upload_mb} MB limit.",
            413,
        )

    try:
        info = sf.info(str(wav_path))
    except Exception as exc:
        raise AudioValidationError(
            "BAD_AUDIO",
            f"Invalid or corrupted audio file: {exc}",
            400,
        ) from exc

    if info.frames <= 0 or info.samplerate <= 0:
        raise AudioValidationError("BAD_AUDIO", "Audio file contains no samples.", 400)

    duration_sec = info.frames / info.samplerate
    if duration_sec > max_duration_sec + 0.5:
        raise AudioValidationError(
            "TOO_LONG",
            f"Audio is {duration_sec:.1f}s long (max {max_duration_sec}s).",
            413,
        )

    return WavInfo(
        sample_rate=info.samplerate,
        channels=info.channels,
        frames=info.frames,
        duration_sec=duration_sec,
    )


def read_audio_44k_stereo(wav_path: Path) -> tuple[np.ndarray, int]:
    """Return float32 numpy array of shape (2, frames) at 44100 Hz."""
    data, sr = sf.read(str(wav_path), always_2d=True, dtype="float32")
    if data.shape[1] == 1:
        data = np.repeat(data, 2, axis=1)
    elif data.shape[1] > 2:
        data = data[:, :2]

    arr = np.ascontiguousarray(data.T)  # (2, frames)
    if sr != 44100:
        import torch
        import torchaudio

        t = torch.from_numpy(arr)
        resampled = torchaudio.functional.resample(t, sr, 44100)
        arr = resampled.numpy()
        sr = 44100
    return arr, sr


def write_pcm16_wav(out_path: Path, stem_2ch: np.ndarray, sample_rate: int = 44100) -> int:
    """Write float32 (2, frames) numpy array as 16-bit PCM WAV, return byte count."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    clipped = np.clip(stem_2ch.T, -1.0, 1.0)
    sf.write(str(out_path), clipped, sample_rate, subtype="PCM_16")
    return out_path.stat().st_size
