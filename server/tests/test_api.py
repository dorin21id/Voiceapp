import io
import os
import time
from pathlib import Path

import pytest


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("AUTO_START", "0")
    monkeypatch.setenv("PRELOAD_MODELS", "0")
    import importlib

    from app import config, jobs, main

    importlib.reload(config)
    importlib.reload(jobs)
    importlib.reload(main)
    from fastapi.testclient import TestClient

    with TestClient(main.app) as c:
        c.main = main
        yield c


def test_upload_multipart_and_raw(client):
    r = client.post("/api/jobs", files={"file": ("Strada Mare 3.m4a", b"abc", "audio/mp4")}, data={"speakers": "2"})
    assert r.status_code == 201
    body = r.json()
    assert body["url"].endswith(f"/j/{body['id']}")
    job = client.get(f"/api/jobs/{body['id']}").json()
    assert job["title"] == "Strada Mare 3" and job["num_speakers"] == 2 and job["status"] == "queued"
    assert job["queue_position"] == 1

    r = client.post("/api/jobs?filename=x.wav", content=b"rawbytes")
    assert r.status_code == 201
    assert len(client.get("/api/jobs").json()) == 2
    assert client.get(f"/api/jobs/{r.json()['id']}/audio").content == b"rawbytes"


def test_rename_and_txt(client):
    main = client.main
    jid = client.post("/api/jobs", files={"file": ("a.m4a", b"x")}).json()["id"]
    main.store.save_result(jid, {"segments": [
        {"speaker": 0, "start": 0, "end": 2, "text": "Bună."},
        {"speaker": 1, "start": 65, "end": 70, "text": "Salut."}], "speakers": [0, 1], "duration": 70})
    main.store.update(jid, status="done")
    client.patch(f"/api/jobs/{jid}", json={"speaker_names": {"0": "Ion"}, "title": "Ședință"})
    txt = client.get(f"/api/jobs/{jid}/transcript.txt").text
    assert txt == "Ședință\n\nIon [00:00]:\nBună.\n\nSpeaker 2 [01:05]:\nSalut.\n"


def test_bad_ids_are_404(client):
    assert client.get("/api/jobs/../../etc").status_code == 404
    assert client.get("/api/jobs/zzzzzzzzzzzz").status_code == 404
    assert client.get("/api/jobs/0123456789ab").status_code == 404


def test_engine_start_stop_frees_process(client):
    assert client.get("/api/engine").json()["state"] == "off"
    s = client.post("/api/engine/start").json()
    assert s["state"] in ("starting", "ready")
    pid = client.main.engine.proc.pid
    for _ in range(50):
        s = client.get("/api/engine").json()
        if s["state"] == "ready":
            break
        time.sleep(0.2)
    assert s["state"] == "ready" and s["ram_mb"] > 0
    s = client.post("/api/engine/stop").json()
    assert s["state"] == "off" and s["ram_mb"] is None
    assert not Path(f"/proc/{pid}").exists()


def test_index_served_for_job_route(client):
    assert "Transcrieri" in client.get("/j/0123456789ab").text
    assert client.get("/static/app.js").status_code == 200
