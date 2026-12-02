"""Motorul de transcriere: proces separat, pornit/oprit din interfața web.

Când procesul se oprește, tot RAM-ul ocupat de modele este eliberat.

    python -m app.engine
"""

from __future__ import annotations

import logging
import os
import signal
import sys
import time
from dataclasses import asdict

from . import config
from .jobs import DONE, ERROR, PROCESSING, JobStore, _write_json, speaker_map

log = logging.getLogger("engine")

STATE_FILE = config.DATA_DIR / "engine.json"
ERROR_FILE = config.DATA_DIR / "engine-error.json"
IDLE_STOP_MINUTES = float(os.getenv("IDLE_STOP_MINUTES", "10"))
POLL_SECONDS = 1.0


def friendly_error(e: Exception) -> str:
    text = f"{type(e).__name__}: {e}"
    if any(k in text for k in ("LocalEntryNotFound", "ConnectError", "huggingface", "Hub")):
        return ("Nu am putut descărca modelul Whisper (~1,6 GB). Verifică dacă NAS-ul are acces "
                "la internet (huggingface.co), apoi pornește din nou motorul.")
    if isinstance(e, MemoryError):
        return "Memorie insuficientă pentru model. Încearcă WHISPER_MODEL=medium."
    return text[:300]


def set_state(state: str, **extra) -> None:
    _write_json(STATE_FILE, {"state": state, "pid": os.getpid(), "since": time.time(), **extra})


def process_job(store: JobStore, job_id: str) -> None:
    from . import pipeline  # import greu: doar în motor

    meta = store.update(job_id, status=PROCESSING, stage="Pregătesc audio", progress=0.0, error=None)
    if meta is None:
        return
    set_state("working", job_id=job_id)
    timings: dict[str, float] = {}
    t0 = time.time()
    audio = pipeline.load_audio(store.audio_path(job_id))
    duration = len(audio) / pipeline.SAMPLE_RATE
    timings["decode"] = round(time.time() - t0, 1)

    words = store.load_words(job_id) if meta.get("mode") == "rediarize" else None
    if words is None:
        store.update(job_id, stage="Transcriere", duration=duration)
        last = [0.0]

        def on_asr(p: float) -> None:
            if p - last[0] >= 0.01:
                last[0] = p
                store.update(job_id, progress=round(0.85 * p, 3))

        t = time.time()
        words = [asdict(w) for w in pipeline.transcriber.transcribe(audio, on_asr)]
        timings["transcribe"] = round(time.time() - t, 1)
        store.save_words(job_id, words)

    store.update(job_id, stage="Identific vorbitorii", progress=0.85)
    t = time.time()
    turns = pipeline.diarizer.diarize(
        audio,
        num_speakers=meta.get("num_speakers", 0),
        progress=lambda p: store.update(job_id, progress=round(0.85 + 0.15 * p, 3)),
    )
    timings["diarize"] = round(time.time() - t, 1)

    segments = pipeline.build_segments([pipeline.Word(**w) for w in words], turns)
    speakers = sorted({s["speaker"] for s in segments})
    store.save_result(job_id, {"segments": segments, "speakers": speakers, "duration": duration})
    timings["total"] = round(time.time() - t0, 1)
    store.update(
        job_id, status=DONE, stage="", progress=1.0, mode="full", timings=timings, duration=duration,
        speaker_count=len(speakers), speaker_map=speaker_map(segments, duration),
    )
    log.info("Job %s gata: %.0fs audio în %.0fs %s", job_id, duration, timings["total"], timings)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [motor] %(message)s", stream=sys.stdout)

    def on_term(*_):
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, on_term)
    signal.signal(signal.SIGINT, on_term)

    store = JobStore(config.DATA_DIR)
    n = store.requeue_interrupted()
    if n:
        log.info("%d joburi întrerupte au revenit în coadă", n)

    try:
        if config.PRELOAD_MODELS:
            set_state("loading")
            from . import pipeline

            pipeline.diarizer.load()
            pipeline.transcriber.load()
        ERROR_FILE.unlink(missing_ok=True)

        def ready(since: float) -> None:
            stop_at = since + IDLE_STOP_MINUTES * 60 if IDLE_STOP_MINUTES > 0 else None
            set_state("ready", stop_at=stop_at)

        idle_since = time.time()
        ready(idle_since)
        while True:
            queue = store.queued()
            if queue:
                job_id = queue[0]["id"]
                try:
                    process_job(store, job_id)
                except Exception as e:  # noqa: BLE001 - un job stricat nu oprește motorul
                    log.exception("Job %s eșuat", job_id)
                    store.update(job_id, status=ERROR, stage="", error=str(e))
                idle_since = time.time()
                ready(idle_since)
                continue
            if IDLE_STOP_MINUTES > 0 and time.time() - idle_since > IDLE_STOP_MINUTES * 60:
                log.info("Inactiv %.0f minute: mă opresc ca să eliberez RAM-ul.", IDLE_STOP_MINUTES)
                break
            time.sleep(POLL_SECONDS)
    except Exception as e:  # noqa: BLE001 - de ex. modelul Whisper nu s-a putut descărca
        log.exception("Motorul s-a oprit din cauza unei erori")
        _write_json(ERROR_FILE, {"error": friendly_error(e), "time": time.time()})
        raise SystemExit(1)
    finally:
        try:
            STATE_FILE.unlink()
        except FileNotFoundError:
            pass


if __name__ == "__main__":
    main()
