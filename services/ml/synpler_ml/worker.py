"""Long-lived spawn worker process holding model weights and processing jobs sequentially."""

from __future__ import annotations

import os
from multiprocessing.queues import Queue
from pathlib import Path
from typing import Any

from synpler_ml.separation import DemucsSeparator, FakeSeparator, SeparatorBackend, SeparatorError


def _create_backend(cfg: dict[str, Any]) -> SeparatorBackend:
    fake_mode = os.environ.get("SYNPLER_FAKE_SEPARATOR", "").strip()
    if fake_mode:
        return FakeSeparator(mode=fake_mode)
    return DemucsSeparator(
        requested_device=str(cfg.get("device", "auto")),
        segment_sec=cfg.get("segment_sec"),
        shifts=int(cfg.get("shifts", 0)),
        overlap=float(cfg.get("overlap", 0.25)),
    )


def worker_loop(task_queue: Queue[Any], event_queue: Queue[Any], cfg: dict[str, Any]) -> None:
    backend = _create_backend(cfg)
    dev_name, gpu_info = backend.device_info()
    event_queue.put({"type": "ready", "device": dev_name, "gpu": gpu_info})

    while True:
        task = task_queue.get()
        if task is None:
            break

        job_id = str(task["jobId"])
        wav_path = Path(str(task["inputPath"]))
        stems_dir = Path(str(task["stemsDir"]))
        model_name = str(task["model"])

        def emit_progress(frac: float, stage: str, active_job_id: str = job_id) -> None:
            event_queue.put(
                {
                    "type": "progress",
                    "jobId": active_job_id,
                    "progress": round(frac, 3),
                    "stage": stage,
                }
            )

        try:
            stems = backend.separate(wav_path, stems_dir, model_name, emit_progress)
            event_queue.put({"type": "done", "jobId": job_id, "stems": stems})
        except SeparatorError as exc:
            event_queue.put(
                {
                    "type": "error",
                    "jobId": job_id,
                    "code": exc.code,
                    "message": exc.message,
                }
            )
        except Exception as exc:
            event_queue.put(
                {
                    "type": "error",
                    "jobId": job_id,
                    "code": "INTERNAL",
                    "message": str(exc),
                }
            )
