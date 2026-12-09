"""Slow real Demucs model integration test on a 5 s synthetic stereo fixture."""

from __future__ import annotations

import io
import time
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from synpler_ml import main
from synpler_ml.config import Settings
from synpler_ml.jobs import JobManager


def make_5s_mix() -> np.ndarray:
    sr = 44100
    t = np.arange(sr * 5, dtype=np.float32) / sr
    bass = 0.3 * np.sin(2 * np.pi * 60.0 * t)
    chord = 0.2 * np.sin(2 * np.pi * 220.0 * t) + 0.15 * np.sin(2 * np.pi * 330.0 * t)
    mix = np.stack([bass + chord, bass + chord * 0.8], axis=1)
    return np.clip(mix, -0.95, 0.95).astype(np.float32)


@pytest.mark.slow
def test_real_demucs_5s_separation(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("SYNPLER_FAKE_SEPARATOR", raising=False)
    cfg = Settings(work_dir=str(tmp_path / "work"), shifts=0, overlap=0.25)
    main.job_manager = JobManager(cfg)
    monkeypatch.setattr(main, "settings", cfg)

    mix = make_5s_mix()
    buf = io.BytesIO()
    sf.write(buf, mix, 44100, format="WAV", subtype="PCM_16")
    wav_bytes = buf.getvalue()

    with TestClient(main.app) as client:
        res = client.post(
            "/jobs",
            files={"file": ("five.wav", wav_bytes, "audio/wav")},
            data={"model": "htdemucs"},
        )
        assert res.status_code == 202
        jid = res.json()["jobId"]

        payload = {}
        for _ in range(240):
            payload = client.get(f"/jobs/{jid}").json()
            if payload["status"] in ("done", "failed"):
                break
            time.sleep(0.25)

        assert payload["status"] == "done", payload
        stems = payload["stems"]
        assert len(stems) == 4

        reconstructed = np.zeros_like(mix)
        for s in stems:
            dl = client.get(s["url"])
            assert dl.status_code == 200
            stem_arr, sr = sf.read(io.BytesIO(dl.content), always_2d=True, dtype="float32")
            assert sr == 44100
            assert stem_arr.shape == mix.shape
            reconstructed += stem_arr

        # Residual energy should be well below -15 dB relative to source (AC-F7.1)
        src_energy = float(np.mean(mix**2))
        res_energy = float(np.mean((mix - reconstructed) ** 2))
        residual_db = 10.0 * np.log10((res_energy + 1e-12) / (src_energy + 1e-12))
        assert residual_db < -15.0

        assert client.delete(f"/jobs/{jid}").status_code == 204
    main.job_manager = None
