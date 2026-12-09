"""Demucs separation adapter plus test fake separator support."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Protocol

from synpler_ml.audio_io import read_audio_44k_stereo, write_pcm16_wav

MODEL_STEMS: dict[str, list[str]] = {
    "htdemucs": ["vocals", "drums", "bass", "other"],
    "htdemucs_6s": ["vocals", "drums", "bass", "other", "guitar", "piano"],
}

ProgressCallback = Callable[[float, str], None]


class SeparatorError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class SeparatorBackend(Protocol):
    def device_info(self) -> tuple[str, dict[str, object] | None]: ...
    def separate(
        self,
        wav_path: Path,
        stems_dir: Path,
        model_name: str,
        on_progress: ProgressCallback,
    ) -> list[dict[str, object]]: ...


class DemucsSeparator:
    def __init__(
        self,
        requested_device: str = "auto",
        segment_sec: float | None = None,
        shifts: int = 0,
        overlap: float = 0.25,
    ) -> None:
        import torch

        if requested_device == "auto":
            self.device = "cuda" if torch.cuda.is_available() else "cpu"
        else:
            self.device = requested_device
        self.segment_sec = segment_sec
        self.shifts = shifts
        self.overlap = overlap
        self._models: dict[str, object] = {}

    def device_info(self) -> tuple[str, dict[str, object] | None]:
        import torch

        if self.device == "cuda" and torch.cuda.is_available():
            props = torch.cuda.get_device_properties(0)
            return "cuda", {
                "name": props.name,
                "vramTotalMb": round(props.total_memory / (1024 * 1024)),
            }
        return "cpu", None

    def _get_model(self, model_name: str) -> object:
        if model_name not in self._models:
            try:
                from demucs.pretrained import get_model

                m = get_model(model_name)
                m.to(self.device)  # type: ignore[attr-defined]
                m.eval()  # type: ignore[attr-defined]
                self._models[model_name] = m
            except Exception as exc:
                raise SeparatorError(
                    "MODEL_LOAD_FAILED",
                    f"Failed to load model {model_name}: {exc}",
                ) from exc
        return self._models[model_name]

    def separate(
        self,
        wav_path: Path,
        stems_dir: Path,
        model_name: str,
        on_progress: ProgressCallback,
    ) -> list[dict[str, object]]:
        import torch
        from demucs.apply import apply_model

        if model_name not in MODEL_STEMS:
            raise SeparatorError("BAD_AUDIO", f"Unknown model: {model_name}")

        on_progress(0.05, "loading")
        arr, sr = read_audio_44k_stereo(wav_path)
        expected_frames = arr.shape[1]
        model = self._get_model(model_name)
        mix = torch.from_numpy(arr).unsqueeze(0).to(self.device)

        def run_apply(mix_tensor: torch.Tensor, seg: float | None) -> torch.Tensor:
            kwargs: dict[str, object] = {
                "shifts": self.shifts,
                "overlap": self.overlap,
                "split": True,
                "progress": False,
            }
            if seg is not None:
                kwargs["segment"] = seg
            with torch.no_grad():
                return apply_model(model, mix_tensor, **kwargs)

        on_progress(0.15, "separating")
        try:
            stems = run_apply(mix, self.segment_sec)
        except torch.cuda.OutOfMemoryError as oom_exc:
            if self.device != "cuda":
                raise SeparatorError("GPU_OOM", f"Out of memory: {oom_exc}") from oom_exc
            torch.cuda.empty_cache()
            fallback_seg = (self.segment_sec or 7.8) * 0.5
            if fallback_seg < 2.0:
                raise SeparatorError(
                    "GPU_OOM",
                    "GPU out of memory during stem separation. Try a shorter clip.",
                ) from oom_exc
            try:
                stems = run_apply(mix, fallback_seg)
            except torch.cuda.OutOfMemoryError as oom2:
                torch.cuda.empty_cache()
                raise SeparatorError(
                    "GPU_OOM",
                    "GPU out of memory even with smaller segment length. "
                    "Try a shorter clip or CPU mode.",
                ) from oom2

        if self.device == "cuda":
            torch.cuda.synchronize()

        on_progress(0.85, "writing")
        stems_cpu = stems.squeeze(0).cpu().numpy()  # (S, 2, frames)
        stem_names: list[str] = list(getattr(model, "sources", MODEL_STEMS[model_name]))
        out: list[dict[str, object]] = []
        for idx, name in enumerate(stem_names):
            stem_arr = stems_cpu[idx][:, :expected_frames]
            stem_path = stems_dir / f"{name}.wav"
            size_bytes = write_pcm16_wav(stem_path, stem_arr, sr)
            out.append({"name": name, "bytes": size_bytes})

        del stems, mix
        if self.device == "cuda":
            torch.cuda.empty_cache()

        on_progress(1.0, "done")
        return out


class FakeSeparator:
    """Deterministic fast separator for unit/API pytest verification."""

    def __init__(self, mode: str = "normal") -> None:
        self.mode = mode

    def device_info(self) -> tuple[str, dict[str, object] | None]:
        return "cpu", None

    def separate(
        self,
        wav_path: Path,
        stems_dir: Path,
        model_name: str,
        on_progress: ProgressCallback,
    ) -> list[dict[str, object]]:
        import time

        if self.mode == "oom":
            raise SeparatorError("GPU_OOM", "Simulated GPU out of memory.")

        names = MODEL_STEMS.get(model_name, MODEL_STEMS["htdemucs"])
        arr, sr = read_audio_44k_stereo(wav_path)
        gain = 1.0 / len(names)
        on_progress(0.25, "separating")
        if self.mode == "slow":
            for i in range(20):
                time.sleep(0.1)
                on_progress(0.25 + (i + 1) * 0.03, "separating")
        out: list[dict[str, object]] = []
        for name in names:
            stem_path = stems_dir / f"{name}.wav"
            size_bytes = write_pcm16_wav(stem_path, arr * gain, sr)
            out.append({"name": name, "bytes": size_bytes})
        on_progress(1.0, "done")
        return out
