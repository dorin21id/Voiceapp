"""Stocarea transcrierilor pe disc. Folosită atât de serverul web cât și de motor (proces separat).

Structură:  DATA_DIR/jobs/<id>/
    audio.<ext>     fișierul original
    meta.json       stare, progres, titlu, nume vorbitori
    words.json      cuvintele cu timestamp de la Whisper (pentru re-diarizare rapidă)
    result.json     segmentele finale (vorbitor + text)
"""

from __future__ import annotations

import fcntl
import json
import os
import re
import shutil
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import BinaryIO, Iterator, Optional

ID_RE = re.compile(r"^[a-f0-9]{12}$")

QUEUED, PROCESSING, DONE, ERROR = "queued", "processing", "done", "error"


def _write_json(path: Path, data) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
    os.replace(tmp, path)


def _read_json(path: Path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return None


class JobStore:
    def __init__(self, data_dir: Path) -> None:
        self.root = Path(data_dir) / "jobs"
        self.root.mkdir(parents=True, exist_ok=True)

    # --- căi ---------------------------------------------------------------
    def dir(self, job_id: str) -> Path:
        if not ID_RE.match(job_id):
            raise KeyError(job_id)
        return self.root / job_id

    def audio_path(self, job_id: str) -> Optional[Path]:
        d = self.dir(job_id)
        for p in d.glob("audio.*"):
            return p
        return None

    @contextmanager
    def _locked(self, job_id: str) -> Iterator[None]:
        with open(self.dir(job_id) / ".lock", "a") as lf:
            fcntl.flock(lf, fcntl.LOCK_EX)
            try:
                yield
            finally:
                fcntl.flock(lf, fcntl.LOCK_UN)

    # --- operații ----------------------------------------------------------
    def create(self, filename: str, src: BinaryIO, title: str = "", num_speakers: int = 0) -> dict:
        job_id = uuid.uuid4().hex[:12]
        d = self.root / job_id
        d.mkdir(parents=True)
        ext = Path(filename).suffix.lower().lstrip(".")
        ext = ext if re.fullmatch(r"[a-z0-9]{1,5}", ext or "") else "bin"
        with open(d / f"audio.{ext}", "wb") as out:
            shutil.copyfileobj(src, out, length=1024 * 1024)
        meta = {
            "id": job_id,
            "filename": filename,
            "title": title.strip() or Path(filename).stem or "Înregistrare",
            "created_at": time.time(),
            "status": QUEUED,
            "mode": "full",
            "stage": "",
            "progress": 0.0,
            "error": None,
            "duration": None,
            "num_speakers": max(0, int(num_speakers)),
            "speaker_names": {},
            "timings": {},
        }
        _write_json(d / "meta.json", meta)
        return meta

    def get(self, job_id: str) -> Optional[dict]:
        try:
            return _read_json(self.dir(job_id) / "meta.json")
        except KeyError:
            return None

    def update(self, job_id: str, **fields) -> Optional[dict]:
        with self._locked(job_id):
            meta = self.get(job_id)
            if meta is None:
                return None
            meta.update(fields)
            _write_json(self.dir(job_id) / "meta.json", meta)
            return meta

    def list(self) -> list[dict]:
        metas = []
        for d in self.root.iterdir():
            if d.is_dir() and ID_RE.match(d.name):
                m = _read_json(d / "meta.json")
                if m:
                    metas.append(m)
        return sorted(metas, key=lambda m: m["created_at"], reverse=True)

    def delete(self, job_id: str) -> bool:
        d = self.dir(job_id)
        if not d.exists():
            return False
        shutil.rmtree(d)
        return True

    def queued(self) -> list[dict]:
        """Joburile în așteptare, cele mai vechi primele."""
        return sorted((m for m in self.list() if m["status"] == QUEUED), key=lambda m: m["created_at"])

    def requeue_interrupted(self) -> int:
        """Joburile rămase 'processing' (motor oprit în timpul lucrului) revin în coadă."""
        n = 0
        for m in self.list():
            if m["status"] == PROCESSING:
                self.update(m["id"], status=QUEUED, stage="", progress=0.0)
                n += 1
        return n

    # --- rezultate ---------------------------------------------------------
    def save_words(self, job_id: str, words: list[dict]) -> None:
        _write_json(self.dir(job_id) / "words.json", words)

    def load_words(self, job_id: str) -> Optional[list[dict]]:
        return _read_json(self.dir(job_id) / "words.json")

    def save_result(self, job_id: str, result: dict) -> None:
        _write_json(self.dir(job_id) / "result.json", result)

    def load_result(self, job_id: str) -> Optional[dict]:
        return _read_json(self.dir(job_id) / "result.json")


def speaker_map(segments: list[dict], duration: float, buckets: int = 48) -> list[list]:
    """Rezumat compact „cine a vorbit când”: [[vorbitor, fracție], ...] pentru bara colorată din listă."""
    if not segments or not duration:
        return []
    step = duration / buckets
    cells: list[int] = []
    for i in range(buckets):
        lo, hi = i * step, (i + 1) * step
        talk: dict[int, float] = {}
        for seg in segments:
            overlap = min(hi, seg["end"]) - max(lo, seg["start"])
            if overlap > 0:
                talk[seg["speaker"]] = talk.get(seg["speaker"], 0.0) + overlap
        cells.append(max(talk, key=talk.get) if talk else (cells[-1] if cells else segments[0]["speaker"]))
    runs: list[list] = []
    for spk in cells:
        if runs and runs[-1][0] == spk:
            runs[-1][1] += 1
        else:
            runs.append([spk, 1])
    return [[spk, round(n / buckets, 3)] for spk, n in runs]


def speaker_name(meta: dict, idx: int) -> str:
    return meta.get("speaker_names", {}).get(str(idx)) or f"Speaker {idx + 1}"


def fmt_time(seconds: float) -> str:
    s = int(seconds)
    h, m, s = s // 3600, (s % 3600) // 60, s % 60
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m:02d}:{s:02d}"


def to_text(meta: dict, result: dict) -> str:
    lines = [meta["title"], ""]
    for seg in result.get("segments", []):
        lines.append(f"{speaker_name(meta, seg['speaker'])} [{fmt_time(seg['start'])}]:")
        lines.append(seg["text"])
        lines.append("")
    return "\n".join(lines).rstrip() + "\n"
