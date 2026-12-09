"""Fast API and job queue tests using a deterministic fake separator."""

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


def make_wav_bytes(duration_sec: float = 1.0, sr: int = 44100) -> bytes:
    frames = int(duration_sec * sr)
    t = np.arange(frames, dtype=np.float32) / sr
    s = 0.25 * np.sin(2 * np.pi * 440.0 * t)
    stereo = np.stack([s, s], axis=1)
    buf = io.BytesIO()
    sf.write(buf, stereo, sr, format="WAV", subtype="PCM_16")
    return buf.getvalue()


@pytest.fixture()
def ml_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("SYNPLER_FAKE_SEPARATOR", "normal")
    cfg = Settings(
        work_dir=str(tmp_path / "work"),
        max_duration_sec=10,
        max_upload_mb=5,
        max_queue=2,
        benchmark_file=str(Path(__file__).resolve().parents[1] / "bench" / "results.json"),
    )
    mgr = JobManager(cfg)
    main.job_manager = mgr
    monkeypatch.setattr(main, "settings", cfg)
    with TestClient(main.app) as client:
        yield client, mgr
    main.job_manager = None


def test_job_lifecycle_stems_and_delete(ml_client):
    client, _mgr = ml_client
    h = client.get("/health")
    assert h.status_code == 200
    assert h.json()["status"] == "ok"

    wav_bytes = make_wav_bytes(1.0)
    res = client.post(
        "/jobs",
        files={"file": ("mix.wav", wav_bytes, "audio/wav")},
        data={"model": "htdemucs"},
    )
    assert res.status_code == 202
    job_id = res.json()["jobId"]

    status_payload = {}
    for _ in range(80):
        poll = client.get(f"/jobs/{job_id}")
        assert poll.status_code == 200
        status_payload = poll.json()
        if status_payload["status"] == "done":
            break
        time.sleep(0.05)

    assert status_payload["status"] == "done"
    stems = status_payload["stems"]
    assert [s["name"] for s in stems] == ["vocals", "drums", "bass", "other"]

    for s in stems:
        dl = client.get(s["url"])
        assert dl.status_code == 200
        data, sr = sf.read(io.BytesIO(dl.content), always_2d=True)
        assert sr == 44100
        assert data.shape == (44100, 2)

    del_res = client.delete(f"/jobs/{job_id}")
    assert del_res.status_code == 204
    assert client.get(f"/jobs/{job_id}").status_code == 404


def test_validation_bad_audio_and_too_long(ml_client):
    client, _mgr = ml_client

    bad = client.post(
        "/jobs",
        files={"file": ("bad.wav", b"not-a-wav", "audio/wav")},
        data={"model": "htdemucs"},
    )
    assert bad.status_code == 400
    assert bad.json()["code"] == "BAD_AUDIO"

    long_wav = make_wav_bytes(12.0)  # > max_duration_sec=10
    too_long = client.post(
        "/jobs",
        files={"file": ("long.wav", long_wav, "audio/wav")},
        data={"model": "htdemucs"},
    )
    assert too_long.status_code == 413
    assert too_long.json()["code"] == "TOO_LONG"


def test_cancel_and_queue_full(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("SYNPLER_FAKE_SEPARATOR", "slow")
    cfg = Settings(
        work_dir=str(tmp_path / "work"),
        max_duration_sec=60,
        max_upload_mb=10,
        max_queue=1,
    )
    mgr = JobManager(cfg)
    main.job_manager = mgr
    monkeypatch.setattr(main, "settings", cfg)

    with TestClient(main.app) as client:
        wav = make_wav_bytes(0.5)
        r1 = client.post(
            "/jobs",
            files={"file": ("a.wav", wav, "audio/wav")},
            data={"model": "htdemucs"},
        )
        r2 = client.post(
            "/jobs",
            files={"file": ("b.wav", wav, "audio/wav")},
            data={"model": "htdemucs"},
        )
        r3 = client.post(
            "/jobs",
            files={"file": ("c.wav", wav, "audio/wav")},
            data={"model": "htdemucs"},
        )
        assert r1.status_code == 202
        assert r2.status_code == 202
        assert r3.status_code == 429

        # Cancel active job terminates worker and deletes files within <= 5s
        t0 = time.monotonic()
        jid1 = r1.json()["jobId"]
        del_r = client.delete(f"/jobs/{jid1}")
        assert del_r.status_code == 204
        assert time.monotonic() - t0 < 5.0
        assert not (Path(cfg.work_dir) / jid1).exists()
    main.job_manager = None


def test_oom_failure_propagates_code(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("SYNPLER_FAKE_SEPARATOR", "oom")
    cfg = Settings(work_dir=str(tmp_path / "work"))
    main.job_manager = JobManager(cfg)
    monkeypatch.setattr(main, "settings", cfg)

    with TestClient(main.app) as client:
        wav = make_wav_bytes(0.5)
        r = client.post(
            "/jobs",
            files={"file": ("a.wav", wav, "audio/wav")},
            data={"model": "htdemucs"},
        )
        jid = r.json()["jobId"]
        payload = {}
        for _ in range(80):
            payload = client.get(f"/jobs/{jid}").json()
            if payload["status"] == "failed":
                break
            time.sleep(0.05)
        assert payload["status"] == "failed"
        assert payload["error"]["code"] == "GPU_OOM"
    main.job_manager = None
