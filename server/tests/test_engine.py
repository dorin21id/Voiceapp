"""Rulează un job complet în proces: Whisper simulat, diarizare reală (dacă modelele există)."""
import io
import os
import subprocess
from pathlib import Path

import pytest

DIAR = Path(os.environ.get("DIARIZATION_DIR", "/opt/diarization"))
WAV = os.environ.get("TEST_WAV")

pytestmark = pytest.mark.skipif(
    not (DIAR / "segmentation.onnx").exists() or not WAV, reason="modele diarizare / TEST_WAV lipsă"
)


def test_full_job_with_fake_asr(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    import importlib

    from app import config, engine, jobs, pipeline

    importlib.reload(config)
    importlib.reload(jobs)
    importlib.reload(pipeline)
    importlib.reload(engine)

    # convertim în m4a ca pe iPhone
    m4a = tmp_path / "memo.m4a"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-i", WAV, "-c:a", "aac", str(m4a)], check=True)

    def fake_transcribe(audio, progress=None):
        dur = len(audio) / pipeline.SAMPLE_RATE
        progress and progress(1.0)
        return [pipeline.Word(t, t + 0.4, f" w{int(t)}") for t in [x * 0.5 for x in range(int(dur * 2))]]

    monkeypatch.setattr(pipeline.transcriber, "transcribe", fake_transcribe)
    store = jobs.JobStore(tmp_path)
    meta = store.create("memo.m4a", open(m4a, "rb"))
    engine.process_job(store, meta["id"])
    m = store.get(meta["id"])
    res = store.load_result(meta["id"])
    assert m["status"] == "done", m
    assert len(res["speakers"]) >= 2
    assert res["segments"][0]["speaker"] == 0
    print(m["timings"], res["speakers"], len(res["segments"]))

    # re-diarizare cu număr fix de vorbitori, fără a mai rula Whisper
    monkeypatch.setattr(pipeline.transcriber, "transcribe", lambda *a, **k: pytest.fail("nu trebuia rulat ASR"))
    store.update(meta["id"], status="queued", mode="rediarize", num_speakers=4)
    engine.process_job(store, meta["id"])
    assert store.load_result(meta["id"])["speakers"] == [0, 1, 2, 3]
