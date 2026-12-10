"""FIFO job queue, spawned worker lifecycle, cancellation, and TTL cleanup."""

from __future__ import annotations

import asyncio
from collections import deque
from dataclasses import dataclass, field
import json
import multiprocessing as mp
import os
from pathlib import Path
import shutil
import time
from typing import Any

from synpler_ml.config import Settings
from synpler_ml.worker import worker_loop


@dataclass
class JobRecord:
    job_id: str
    model: str
    input_path: Path
    stems_dir: Path
    status: str = "queued"  # queued | running | done | failed | cancelled
    progress: float = 0.0
    stage: str = "queued"
    error: dict[str, str] | None = None
    stems: list[dict[str, Any]] = field(default_factory=list)
    created_at: float = field(default_factory=time.time)
    finished_at: float | None = None


def load_benchmark_summary(benchmark_path: Path) -> dict[str, Any] | None:
    if not benchmark_path.exists():
        return None
    try:
        payload = json.loads(benchmark_path.read_text(encoding="utf-8"))
        runs = payload.get("runs", [])
        by_model: dict[str, list[float]] = {}
        for r in runs:
            if r.get("status") == "ok" and r.get("device") == "cuda" and r.get("model"):
                m = str(r["model"])
                # Ignore initial cold-download outlier > 60s for synth 10min estimate
                sec_min = float(r.get("secPerAudioMin", 0))
                if 0 < sec_min < 10.0:
                    by_model.setdefault(m, []).append(sec_min)
        if not by_model:
            return None
        return {
            "secondsPerAudioMinute": {
                m: round(sum(vals) / len(vals), 2) for m, vals in by_model.items()
            }
        }
    except Exception:
        return None


class JobManager:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.work_dir = Path(settings.work_dir)
        self.work_dir.mkdir(parents=True, exist_ok=True)
        self.jobs: dict[str, JobRecord] = {}
        self.queue: deque[str] = deque()
        self.active_job_id: str | None = None

        self.device: str = "cpu"
        self.gpu_info: dict[str, object] | None = None
        if not os.environ.get("SYNPLER_FAKE_SEPARATOR", "").strip() and settings.device in (
            "auto",
            "cuda",
        ):
            try:
                import torch

                if torch.cuda.is_available():
                    props = torch.cuda.get_device_properties(0)
                    self.device = "cuda"
                    self.gpu_info = {
                        "name": props.name,
                        "vramTotalMb": round(props.total_memory / (1024 * 1024)),
                    }
            except Exception:
                pass
        self.benchmark = load_benchmark_summary(Path(settings.benchmark_file))

        self._ctx = mp.get_context("spawn")
        self._proc: mp.Process | None = None
        self._task_q: Any = None
        self._event_q: Any = None
        self._pump_task: asyncio.Task[None] | None = None
        self._ttl_task: asyncio.Task[None] | None = None
        self._stopping = False

    def start(self) -> None:
        self._stopping = False
        self._spawn_worker()
        self._pump_task = asyncio.create_task(self._pump_events())
        self._ttl_task = asyncio.create_task(self._cleanup_loop())

    async def stop(self) -> None:
        self._stopping = True
        for t in (self._pump_task, self._ttl_task):
            if t:
                t.cancel()
                try:
                    await t
                except asyncio.CancelledError:
                    pass
        self._kill_worker()

    def _spawn_worker(self) -> None:
        self._task_q = self._ctx.Queue()
        self._event_q = self._ctx.Queue()
        cfg = {
            "device": self.settings.device,
            "segment_sec": self.settings.segment_sec,
            "shifts": self.settings.shifts,
            "overlap": self.settings.overlap,
        }
        proc = self._ctx.Process(
            target=worker_loop,
            args=(self._task_q, self._event_q, cfg),
            daemon=True,
        )
        proc.start()
        self._proc = proc

    def _kill_worker(self) -> None:
        proc = self._proc
        self._proc = None
        if proc and proc.is_alive():
            proc.terminate()
            proc.join(timeout=2.0)
            if proc.is_alive():
                proc.kill()
                proc.join(timeout=1.0)

    def _maybe_dispatch_next(self) -> None:
        if self.active_job_id is not None or not self.queue:
            return
        while self.queue:
            next_id = self.queue.popleft()
            rec = self.jobs.get(next_id)
            if not rec or rec.status == "cancelled":
                continue
            self.active_job_id = next_id
            rec.status = "running"
            rec.stage = "separating"
            rec.progress = 0.02
            if not self._proc or not self._proc.is_alive():
                self._spawn_worker()
            self._task_q.put(
                {
                    "jobId": rec.job_id,
                    "inputPath": str(rec.input_path),
                    "stemsDir": str(rec.stems_dir),
                    "model": rec.model,
                }
            )
            break

    async def _pump_events(self) -> None:
        while not self._stopping:
            await asyncio.sleep(0.05)
            eq = self._event_q
            if eq is None:
                continue
            while not eq.empty():
                try:
                    ev = eq.get_nowait()
                except Exception:
                    break
                etype = ev.get("type")
                if etype == "ready":
                    self.device = str(ev.get("device", "cpu"))
                    self.gpu_info = ev.get("gpu")
                    continue

                jid = str(ev.get("jobId", ""))
                rec = self.jobs.get(jid)
                if not rec or rec.status == "cancelled":
                    continue

                if etype == "progress":
                    rec.progress = float(ev.get("progress", rec.progress))
                    rec.stage = str(ev.get("stage", rec.stage))
                elif etype == "done":
                    rec.status = "done"
                    rec.progress = 1.0
                    rec.stage = "done"
                    rec.stems = [
                        {
                            "name": s["name"],
                            "url": f"/jobs/{jid}/stems/{s['name']}",
                            "bytes": s["bytes"],
                        }
                        for s in ev.get("stems", [])
                    ]
                    rec.finished_at = time.time()
                    if self.active_job_id == jid:
                        self.active_job_id = None
                    self._maybe_dispatch_next()
                elif etype == "error":
                    rec.status = "failed"
                    rec.error = {
                        "code": str(ev.get("code", "INTERNAL")),
                        "message": str(ev.get("message", "Separation failed")),
                    }
                    rec.finished_at = time.time()
                    if self.active_job_id == jid:
                        self.active_job_id = None
                    self._maybe_dispatch_next()

            # Detect unexpected worker crash mid-job
            if self.active_job_id and self._proc and not self._proc.is_alive():
                rec = self.jobs.get(self.active_job_id)
                if rec and rec.status == "running":
                    rec.status = "failed"
                    rec.error = {
                        "code": "INTERNAL",
                        "message": "ML worker crashed unexpectedly; please retry.",
                    }
                    rec.finished_at = time.time()
                self.active_job_id = None
                self._spawn_worker()
                self._maybe_dispatch_next()

    async def _cleanup_loop(self) -> None:
        while not self._stopping:
            await asyncio.sleep(30.0)
            cutoff = time.time() - self.settings.result_ttl_sec
            expired = [
                jid
                for jid, rec in self.jobs.items()
                if rec.finished_at is not None and rec.finished_at < cutoff
            ]
            for jid in expired:
                self._delete_job_files(jid)
                self.jobs.pop(jid, None)

    def _delete_job_files(self, job_id: str) -> None:
        job_dir = self.work_dir / job_id
        if job_dir.exists():
            shutil.rmtree(job_dir, ignore_errors=True)

    def enqueue(self, job_id: str, model: str, input_path: Path, stems_dir: Path) -> JobRecord:
        rec = JobRecord(
            job_id=job_id,
            model=model,
            input_path=input_path,
            stems_dir=stems_dir,
        )
        self.jobs[job_id] = rec
        self.queue.append(job_id)
        self._maybe_dispatch_next()
        return rec

    def queue_position(self, job_id: str) -> int | None:
        try:
            return list(self.queue).index(job_id) + 1
        except ValueError:
            return None

    def cancel_or_delete(self, job_id: str) -> bool:
        rec = self.jobs.get(job_id)
        if not rec:
            return False

        if self.active_job_id == job_id:
            rec.status = "cancelled"
            rec.error = {"code": "CANCELLED", "message": "Job cancelled by user."}
            rec.finished_at = time.time()
            self.active_job_id = None
            self._kill_worker()
            self._spawn_worker()
            self._maybe_dispatch_next()
        elif rec.status == "queued":
            rec.status = "cancelled"
            rec.finished_at = time.time()
            try:
                self.queue.remove(job_id)
            except ValueError:
                pass

        self._delete_job_files(job_id)
        self.jobs.pop(job_id, None)
        return True
