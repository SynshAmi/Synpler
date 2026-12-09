from fastapi.testclient import TestClient

from synpler_ml.main import app


def test_health() -> None:
    client = TestClient(app)
    res = client.get("/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert [m["id"] for m in body["models"]] == ["htdemucs", "htdemucs_6s"]
