"""Tests for Native Messaging host framing and ML backend PNA/CORS headers."""

from __future__ import annotations

import io
import json
import struct

from fastapi.testclient import TestClient

from synpler_ml.main import app
from synpler_ml.native_host import encode_native_message, handle_request, read_native_message


def test_native_message_framing_roundtrip() -> None:
    payload = {"action": "ensure_started", "requestId": 7}
    framed = encode_native_message(payload)
    length = struct.unpack("<I", framed[:4])[0]
    assert length == len(framed) - 4
    parsed = read_native_message(io.BytesIO(framed))
    assert parsed == payload


def test_native_host_ping_status_and_ensure_started() -> None:
    assert handle_request({"action": "ping"}) == {"ok": True, "installed": True}

    calls = {"checks": 0, "spawns": 0}

    def fake_health() -> dict[str, object] | None:
        calls["checks"] += 1
        return {"status": "ok", "device": "cuda"} if calls["checks"] >= 2 else None

    def fake_spawn() -> None:
        calls["spawns"] += 1

    res = handle_request(
        {"action": "ensure_started"},
        health_fn=fake_health,
        spawn_fn=fake_spawn,
        wait_timeout_sec=2.0,
    )
    assert res["ok"] is True
    assert res["running"] is True
    assert res["started"] is True
    assert calls["spawns"] == 1

    # Already running avoids spawning a duplicate server
    already = handle_request(
        {"action": "ensure_started"},
        health_fn=lambda: {"status": "ok", "device": "cuda"},
        spawn_fn=fake_spawn,
    )
    assert already["alreadyRunning"] is True
    assert calls["spawns"] == 1


def test_ml_private_network_access_preflight(monkeypatch) -> None:
    monkeypatch.setenv("SYNPLER_FAKE_SEPARATOR", "normal")
    with TestClient(app) as client:
        resp = client.options(
            "/health",
            headers={
                "Origin": "chrome-extension://" + ("a" * 32),
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Private-Network": "true",
            },
        )
        assert resp.status_code == 200, resp.text
        assert resp.headers.get("access-control-allow-private-network") == "true"
        raw = client.get("/health")
        assert raw.status_code == 200
        assert json.loads(raw.text)["status"] == "ok"
