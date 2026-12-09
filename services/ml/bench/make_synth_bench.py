"""Generate synthetic 3.5-min and 10-min 44.1 kHz stereo mixes for Spike S3 GPU benchmarking."""

from pathlib import Path

import numpy as np
import soundfile as sf


def make_mix(duration_sec: float, sr: int = 44100) -> np.ndarray:
    n = int(duration_sec * sr)
    t = np.arange(n, dtype=np.float32) / sr
    rng = np.random.default_rng(42)

    # Bass (55 Hz / 82.4 Hz) + chord pad (220/277/330) + rhythmic pulse + light percussion noise
    bass = 0.25 * np.sin(2 * np.pi * 55.0 * t)
    pad = 0.15 * (
        np.sin(2 * np.pi * 220.0 * t)
        + np.sin(2 * np.pi * 277.18 * t)
        + np.sin(2 * np.pi * 329.63 * t)
    )
    beat_env = 0.5 + 0.5 * np.sin(2 * np.pi * 2.0 * t)
    perc = rng.normal(0.0, 0.04, size=n).astype(np.float32) * (beat_env**4)

    left = np.clip(bass + pad * 0.9 + perc, -0.95, 0.95).astype(np.float32)
    right = np.clip(bass + pad * 1.1 - perc * 0.5, -0.95, 0.95).astype(np.float32)
    return np.stack([left, right], axis=1)


def main() -> None:
    out_dir = Path(__file__).parent / "inputs"
    out_dir.mkdir(parents=True, exist_ok=True)
    sf.write(str(out_dir / "synth-3m30s.wav"), make_mix(210.0), 44100, subtype="PCM_16")
    sf.write(str(out_dir / "synth-10m00s.wav"), make_mix(600.0), 44100, subtype="PCM_16")
    print(f"Wrote synthetic benchmark inputs to {out_dir}")


if __name__ == "__main__":
    main()
