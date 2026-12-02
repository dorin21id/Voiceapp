"""Serverul web (ușor, mereu pornit). Modelele grele rulează în motor (app/engine.py),
pornit și oprit din interfață.
"""

from __future__ import annotations

import json
import logging
import os
import signal
import subprocess
import sys
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles

from . import config
from .jobs import ERROR, QUEUED, JobStore, to_text

log = logging.getLogger("web")
STATIC = Path(__file__).parent / "static"
AUTO_START = os.getenv("AUTO_START", "1").strip().lower() in {"1", "true", "yes", "da", "on"}

store = JobStore(config.DATA_DIR)


def _rss_mb(pid: int) -> Optional[float]:
    """Memoria RAM folosită de un proces (MB)."""
    try:
        with open(f"/proc/{pid}/status") as f:
            for line in f:
                if line.startswith("VmRSS:"):
                    return round(int(line.split()[1]) / 1024, 1)
    except OSError:
        return None
    return None


def _total_ram_mb() -> Optional[float]:
    try:
        with open("/proc/meminfo") as f:
            for line in f:
                if line.startswith("MemTotal:"):
                    return round(int(line.split()[1]) / 1024)
    except OSError:
        return None
    return None


class EngineManager:
    def __init__(self) -> None:
        self.proc: Optional[subprocess.Popen] = None
        self.lock = threading.Lock()
        self.state_file = config.DATA_DIR / "engine.json"

    def alive(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def status(self) -> dict:
        return {**self._status(), "total_ram_mb": _total_ram_mb()}

    def _status(self) -> dict:
        with self.lock:
            if not self.alive():
                if self.proc is not None:  # motorul s-a oprit singur (inactivitate sau eroare)
                    self.proc = None
                    store.requeue_interrupted()
                last_error = None
                try:
                    last_error = json.loads((config.DATA_DIR / "engine-error.json").read_text())
                except (OSError, json.JSONDecodeError):
                    pass
                return {"state": "off", "ram_mb": None, "web_ram_mb": _rss_mb(os.getpid()),
                        "last_error": last_error}
            info = {}
            try:
                info = json.loads(self.state_file.read_text())
                if info.get("pid") != self.proc.pid:
                    info = {}
            except (OSError, json.JSONDecodeError):
                pass
            return {
                "state": info.get("state", "starting"),
                "job_id": info.get("job_id"),
                "stop_at": info.get("stop_at"),
                "ram_mb": _rss_mb(self.proc.pid),
                "web_ram_mb": _rss_mb(os.getpid()),
            }

    def start(self) -> None:
        with self.lock:
            if self.alive():
                return
            self.state_file.unlink(missing_ok=True)
            (config.DATA_DIR / "engine-error.json").unlink(missing_ok=True)
            log.info("Pornesc motorul")
            self.proc = subprocess.Popen(
                [sys.executable, "-m", "app.engine"], cwd=str(Path(__file__).parent.parent)
            )

    def stop(self) -> None:
        with self.lock:
            if not self.alive():
                self.proc = None
                return
            log.info("Opresc motorul")
            self.proc.send_signal(signal.SIGTERM)
            try:
                self.proc.wait(timeout=15)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait()
            self.proc = None
            store.requeue_interrupted()


engine = EngineManager()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [web] %(message)s", stream=sys.stdout)
    store.requeue_interrupted()
    if AUTO_START and store.queued():
        engine.start()
    yield
    engine.stop()


app = FastAPI(title="Voiceapp", lifespan=lifespan)


def _job_or_404(job_id: str) -> dict:
    meta = store.get(job_id)
    if meta is None:
        raise HTTPException(404, "Transcrierea nu există")
    return meta


def _queue_position(job_id: str) -> Optional[int]:
    ids = [m["id"] for m in store.queued()]
    return ids.index(job_id) + 1 if job_id in ids else None


# --- motor -------------------------------------------------------------------
@app.get("/api/engine")
def engine_status():
    return engine.status()


@app.post("/api/engine/start")
def engine_start():
    engine.start()
    return engine.status()


@app.post("/api/engine/stop")
def engine_stop():
    engine.stop()
    return engine.status()


# --- transcrieri -------------------------------------------------------------
@app.post("/api/jobs", status_code=201)
async def create_job(request: Request):
    """Primește un fișier audio.

    - multipart/form-data cu câmpul `file` (+ opțional `speakers`, `title`)  ← Scurtătura iOS / formularul web
    - sau corpul cererii = fișierul brut, cu `?filename=...&speakers=...`
    """
    ctype = request.headers.get("content-type", "")
    params = request.query_params
    speakers = params.get("speakers", "0")
    title = params.get("title", "")
    if ctype.startswith("multipart/form-data"):
        form = await request.form(max_part_size=10 * 1024 * 1024)
        upload = form.get("file")
        if upload is None or not hasattr(upload, "file"):
            raise HTTPException(400, "Lipsește câmpul 'file'")
        speakers = str(form.get("speakers") or speakers)
        title = str(form.get("title") or title)
        meta = store.create(upload.filename or "inregistrare.m4a", upload.file, title, _int(speakers))
    else:
        import tempfile

        with tempfile.SpooledTemporaryFile(max_size=8 * 1024 * 1024) as tmp:
            async for chunk in request.stream():
                tmp.write(chunk)
            if tmp.tell() == 0:
                raise HTTPException(400, "Fișier gol")
            tmp.seek(0)
            meta = store.create(params.get("filename", "inregistrare.m4a"), tmp, title, _int(speakers))

    if AUTO_START:
        engine.start()
    base = str(request.base_url).rstrip("/")
    return {"id": meta["id"], "url": f"{base}/j/{meta['id']}", "status": meta["status"]}


def _int(value) -> int:
    try:
        return max(0, min(20, int(value)))
    except (TypeError, ValueError):
        return 0


@app.get("/api/jobs")
def list_jobs():
    return store.list()


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str):
    meta = _job_or_404(job_id)
    return {**meta, "queue_position": _queue_position(job_id), "result": store.load_result(job_id)}


@app.patch("/api/jobs/{job_id}")
async def patch_job(job_id: str, request: Request):
    _job_or_404(job_id)
    body = await request.json()
    fields = {}
    if isinstance(body.get("title"), str) and body["title"].strip():
        fields["title"] = body["title"].strip()[:200]
    if isinstance(body.get("speaker_names"), dict):
        fields["speaker_names"] = {
            str(k): str(v).strip()[:60] for k, v in body["speaker_names"].items() if str(v).strip()
        }
    return store.update(job_id, **fields)


@app.post("/api/jobs/{job_id}/reprocess")
async def reprocess(job_id: str, request: Request):
    """Refă doar identificarea vorbitorilor (rapid), opțional cu un număr fix de vorbitori."""
    meta = _job_or_404(job_id)
    if meta["status"] in (QUEUED, "processing"):
        raise HTTPException(409, "Transcrierea este deja în lucru")
    try:
        body = await request.json()
    except ValueError:
        body = {}
    if not isinstance(body, dict):
        body = {}
    mode = "rediarize" if store.load_words(job_id) is not None else "full"
    store.update(
        job_id, status=QUEUED, mode=mode, stage="", progress=0.0, error=None,
        num_speakers=_int(body.get("speakers", meta.get("num_speakers", 0))), speaker_names={},
    )
    if AUTO_START:
        engine.start()
    return store.get(job_id)


@app.post("/api/jobs/{job_id}/retry")
def retry(job_id: str):
    meta = _job_or_404(job_id)
    if meta["status"] != ERROR:
        raise HTTPException(409, "Doar transcrierile eșuate pot fi reîncercate")
    store.update(job_id, status=QUEUED, mode="full", stage="", progress=0.0, error=None)
    if AUTO_START:
        engine.start()
    return store.get(job_id)


@app.delete("/api/jobs/{job_id}")
def delete_job(job_id: str):
    meta = _job_or_404(job_id)
    if meta["status"] == "processing" and engine.alive():
        raise HTTPException(409, "Nu pot șterge în timpul procesării. Oprește motorul întâi.")
    store.delete(job_id)
    return {"ok": True}


@app.get("/api/jobs/{job_id}/transcript.txt")
def transcript_txt(job_id: str):
    meta = _job_or_404(job_id)
    result = store.load_result(job_id)
    if not result:
        raise HTTPException(404, "Transcrierea nu este gata")
    return PlainTextResponse(to_text(meta, result), headers={
        "Content-Disposition": f"attachment; filename=\"transcriere-{job_id}.txt\""
    })


@app.get("/api/jobs/{job_id}/audio")
def audio(job_id: str):
    _job_or_404(job_id)
    path = store.audio_path(job_id)
    if not path:
        raise HTTPException(404)
    return FileResponse(path)


@app.get("/health")
def health():
    return {"ok": True, "time": time.time()}


# --- interfața web -----------------------------------------------------------
app.mount("/static", StaticFiles(directory=STATIC), name="static")


@app.get("/")
@app.get("/j/{job_id}")
def index(job_id: str = ""):
    return FileResponse(STATIC / "index.html", headers={"Cache-Control": "no-cache"})


@app.exception_handler(KeyError)
async def bad_id(_req, _exc):
    return JSONResponse({"detail": "ID invalid"}, status_code=404)
