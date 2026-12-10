"""FastAPI entry point for Synpler ML Service."""

from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated
from uuid import uuid4

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse

from synpler_ml import __version__
from synpler_ml.audio_io import AudioValidationError, validate_wav_file
from synpler_ml.config import settings
from synpler_ml.jobs import JobManager
from synpler_ml.separation import MODEL_STEMS

job_manager: JobManager | None = None


def get_manager() -> JobManager:
    global job_manager
    if job_manager is None:
        job_manager = JobManager(settings)
    return job_manager


@asynccontextmanager
async def lifespan(_app: FastAPI):
    mgr = get_manager()
    mgr.start()
    try:
        yield
    finally:
        await mgr.stop()


app = FastAPI(title="Synpler ML Service", version=__version__, lifespan=lifespan)

origins = [o.strip() for o in settings.allowed_origins.split(",") if o.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_origin_regex=r"^chrome-extension://[a-z]{32}$",
    allow_private_network=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def verify_token(authorization: Annotated[str | None, Header()] = None) -> None:
    expected = settings.api_token.strip()
    if not expected:
        return
    if not authorization or authorization != f"Bearer {expected}":
        raise HTTPException(status_code=401, detail="Invalid or missing ML API token.")


@app.get("/health")
def health(mgr: JobManager = Depends(get_manager)) -> dict[str, object]:
    payload: dict[str, object] = {
        "status": "ok",
        "version": __version__,
        "device": mgr.device,
        "busy": mgr.active_job_id is not None,
        "queueLength": len(mgr.queue),
        "models": [
            {"id": "htdemucs", "stems": MODEL_STEMS["htdemucs"]},
            {"id": "htdemucs_6s", "stems": MODEL_STEMS["htdemucs_6s"]},
        ],
        "limits": {
            "maxDurationSec": settings.max_duration_sec,
            "maxUploadMb": settings.max_upload_mb,
        },
    }
    if mgr.gpu_info:
        payload["gpu"] = mgr.gpu_info
    if mgr.benchmark:
        payload["benchmark"] = mgr.benchmark
    return payload


@app.post("/jobs", status_code=202, dependencies=[Depends(verify_token)])
async def create_job(
    file: Annotated[UploadFile, File()],
    model: Annotated[str, Form()] = settings.default_model,
    mgr: JobManager = Depends(get_manager),
) -> JSONResponse:
    if model not in MODEL_STEMS:
        return JSONResponse(
            status_code=400,
            content={"code": "BAD_AUDIO", "message": f"Unsupported model: {model}"},
        )

    active_and_queued = len(mgr.queue) + (1 if mgr.active_job_id else 0)
    if len(mgr.queue) >= settings.max_queue or active_and_queued >= settings.max_queue + 1:
        return JSONResponse(
            status_code=429,
            content={"code": "QUEUE_FULL", "message": "Separation queue is full. Please retry shortly."},
        )

    job_id = uuid4().hex[:12]
    job_dir = Path(settings.work_dir) / job_id
    stems_dir = job_dir / "stems"
    job_dir.mkdir(parents=True, exist_ok=True)
    input_path = job_dir / "input.wav"

    max_bytes = settings.max_upload_mb * 1024 * 1024
    written = 0
    try:
        with input_path.open("wb") as f:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                written += len(chunk)
                if written > max_bytes:
                    raise AudioValidationError(
                        "TOO_LARGE",
                        f"Upload exceeds {settings.max_upload_mb} MB limit.",
                        413,
                    )
                f.write(chunk)

        validate_wav_file(input_path, settings.max_duration_sec, settings.max_upload_mb)
    except AudioValidationError as exc:
        mgr._delete_job_files(job_id)
        return JSONResponse(
            status_code=exc.status_code,
            content={"code": exc.code, "message": exc.message},
        )
    except Exception as exc:
        mgr._delete_job_files(job_id)
        return JSONResponse(
            status_code=400,
            content={"code": "BAD_AUDIO", "message": f"Failed to read audio: {exc}"},
        )

    mgr.enqueue(job_id, model, input_path, stems_dir)
    return JSONResponse(status_code=202, content={"jobId": job_id})


@app.get("/jobs/{job_id}", dependencies=[Depends(verify_token)])
def get_job(job_id: str, mgr: JobManager = Depends(get_manager)) -> JSONResponse:
    rec = mgr.jobs.get(job_id)
    if not rec:
        return JSONResponse(
            status_code=404,
            content={"code": "NOT_FOUND", "message": "Job not found or expired."},
        )

    body: dict[str, object] = {
        "jobId": rec.job_id,
        "status": rec.status,
        "progress": rec.progress,
        "stage": rec.stage,
    }
    if rec.status == "queued":
        pos = mgr.queue_position(job_id)
        if pos is not None:
            body["queuePosition"] = pos
    if rec.error:
        body["error"] = rec.error
    if rec.status == "done":
        body["stems"] = rec.stems
    return JSONResponse(status_code=200, content=body)


@app.get("/jobs/{job_id}/stems/{stem_name}", dependencies=[Depends(verify_token)])
def download_stem(
    job_id: str,
    stem_name: str,
    mgr: JobManager = Depends(get_manager),
) -> Response:
    rec = mgr.jobs.get(job_id)
    if not rec or rec.status != "done":
        raise HTTPException(status_code=404, detail="Stem not ready.")
    stem_file = rec.stems_dir / f"{stem_name}.wav"
    if not stem_file.exists():
        raise HTTPException(status_code=404, detail="Stem file missing.")
    return FileResponse(path=stem_file, media_type="audio/wav", filename=f"{stem_name}.wav")


@app.delete("/jobs/{job_id}", status_code=204, dependencies=[Depends(verify_token)])
def delete_job(job_id: str, mgr: JobManager = Depends(get_manager)) -> Response:
    existed = mgr.cancel_or_delete(job_id)
    if not existed:
        return Response(status_code=404)
    return Response(status_code=204)
