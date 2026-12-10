"""Chrome Native Messaging host for starting/checking Synpler's local ML backend."""

from __future__ import annotations

import json
import os
import struct
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any
from urllib.error import URLError
from urllib.request import urlopen

DEFAULT_ML_URL = "http://127.0.0.1:8765"
NATIVE_HOST_NAME = "com.synpler.ml_host"


def encode_native_message(payload: dict[str, Any]) -> bytes:
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    return struct.pack("<I", len(raw)) + raw


def read_native_message(stream: Any) -> dict[str, Any] | None:
    len_bytes = stream.read(4)
    if not len_bytes or len(len_bytes) < 4:
        return None
    msg_len = struct.unpack("<I", len_bytes)[0]
    if msg_len == 0 or msg_len > 1024 * 1024:
        return None
    body = stream.read(msg_len)
    if not body or len(body) < msg_len:
        return None
    parsed = json.loads(body.decode("utf-8"))
    return parsed if isinstance(parsed, dict) else None


def write_native_message(stream: Any, payload: dict[str, Any]) -> None:
    stream.write(encode_native_message(payload))
    stream.flush()


def check_ml_health(
    base_url: str = DEFAULT_ML_URL,
    timeout_sec: float = 1.0,
) -> dict[str, Any] | None:
    try:
        with urlopen(f"{base_url.rstrip('/')}/health", timeout=timeout_sec) as resp:
            if resp.status == 200:
                data = json.loads(resp.read().decode("utf-8"))
                return data if isinstance(data, dict) else None
    except (URLError, OSError, ValueError):
        return None
    return None


def resolve_ml_root() -> Path:
    return Path(__file__).resolve().parent.parent


def resolve_python_executable(ml_root: Path) -> Path:
    if sys.platform == "win32":
        pythonw = ml_root / ".venv" / "Scripts" / "pythonw.exe"
        if pythonw.exists():
            return pythonw
        py_win = ml_root / ".venv" / "Scripts" / "python.exe"
        if py_win.exists():
            return py_win
    else:
        py_nix = ml_root / ".venv" / "bin" / "python"
        if py_nix.exists():
            return py_nix
    return Path(sys.executable)


def spawn_ml_server(ml_root: Path, port: int = 8765) -> None:
    python_exe = resolve_python_executable(ml_root)
    work_dir = ml_root / ".work"
    work_dir.mkdir(parents=True, exist_ok=True)
    log_path = work_dir / "ml-server.log"

    cmd = [
        str(python_exe),
        "-m",
        "uvicorn",
        "synpler_ml.main:app",
        "--host",
        "127.0.0.1",
        "--port",
        str(port),
    ]
    kwargs: dict[str, Any] = {
        "cwd": str(ml_root),
        "stdin": subprocess.DEVNULL,
    }
    if sys.platform == "win32":
        flags = (
            getattr(subprocess, "DETACHED_PROCESS", 0)
            | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
            | getattr(subprocess, "CREATE_NO_WINDOW", 0)
        )
        kwargs["creationflags"] = flags
    else:
        kwargs["start_new_session"] = True

    with log_path.open("ab") as log_file:
        kwargs["stdout"] = log_file
        kwargs["stderr"] = log_file
        subprocess.Popen(cmd, **kwargs)


def handle_request(
    msg: dict[str, Any],
    *,
    health_fn: Callable[[], dict[str, Any] | None] = check_ml_health,
    spawn_fn: Callable[[], None] | None = None,
    wait_timeout_sec: float = 20.0,
) -> dict[str, Any]:
    action = str(msg.get("action", "")).strip()
    if action == "ping":
        return {"ok": True, "installed": True}

    if action == "status":
        health = health_fn()
        return {"ok": True, "running": health is not None, "health": health}

    if action == "ensure_started":
        existing = health_fn()
        if existing is not None:
            return {"ok": True, "running": True, "alreadyRunning": True, "health": existing}

        try:
            if spawn_fn is not None:
                spawn_fn()
            else:
                spawn_ml_server(resolve_ml_root())
        except Exception as exc:
            return {"ok": False, "running": False, "error": f"Failed starting ML service: {exc}"}

        deadline = time.monotonic() + wait_timeout_sec
        while time.monotonic() < deadline:
            health = health_fn()
            if health is not None:
                return {"ok": True, "running": True, "started": True, "health": health}
            time.sleep(0.25)

        return {
            "ok": False,
            "running": False,
            "error": "ML service process launched but did not respond on port 8765 within timeout.",
        }

    return {"ok": False, "error": f"Unknown native host action: {action}"}


def main() -> int:
    if sys.platform == "win32":
        import msvcrt

        msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)
        msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)

    while True:
        msg = read_native_message(sys.stdin.buffer)
        if msg is None:
            break
        res = handle_request(msg)
        write_native_message(sys.stdout.buffer, res)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
