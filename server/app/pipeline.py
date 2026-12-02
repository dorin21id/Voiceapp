"""Pipeline: audio -> cuvinte cu timestamp (Whisper) -> vorbitori (sherpa-onnx) -> segmente.

Modelele se încarcă o singură dată (lazy) și rămân în memorie.
"""

from __future__ import annotations

import logging
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Optional

import numpy as np

from . import config

log = logging.getLogger(__name__)

SAMPLE_RATE = 16000
Progress = Callable[[float], None]


@dataclass
class Word:
    start: float
    end: float
    text: str


@dataclass
class Turn:
    start: float
    end: float
    speaker: int


def load_audio(path: Path) -> np.ndarray:
    """Decodează orice format (m4a, mp3, wav...) în mono 16 kHz float32.

    Folosește PyAV (vine cu faster-whisper și include ffmpeg), deci nu e nevoie de ffmpeg în sistem.
    """
    from faster_whisper.audio import decode_audio

    try:
        audio = decode_audio(str(path), sampling_rate=SAMPLE_RATE)
    except Exception as e:  # noqa: BLE001
        raise RuntimeError(f"Nu pot citi fișierul audio: {e}") from e
    if audio.size == 0:
        raise RuntimeError("Fișierul audio este gol.")
    return np.ascontiguousarray(audio, dtype=np.float32)


class Transcriber:
    def __init__(self) -> None:
        self._model = None
        self._lock = threading.Lock()

    def load(self):
        with self._lock:
            if self._model is None:
                from faster_whisper import WhisperModel

                log.info("Încarc Whisper '%s' (%s)...", config.WHISPER_MODEL, config.WHISPER_COMPUTE_TYPE)
                self._model = WhisperModel(
                    config.WHISPER_MODEL,
                    device="cpu",
                    compute_type=config.WHISPER_COMPUTE_TYPE,
                    cpu_threads=config.CPU_THREADS,
                    download_root=str(config.MODELS_DIR / "whisper"),
                )
                log.info("Whisper încărcat.")
        return self._model

    def transcribe(self, audio: np.ndarray, progress: Optional[Progress] = None) -> list[Word]:
        model = self.load()
        duration = len(audio) / SAMPLE_RATE
        segments, _info = model.transcribe(
            audio,
            language=config.LANGUAGE,
            beam_size=config.WHISPER_BEAM_SIZE,
            word_timestamps=True,
            vad_filter=True,
            condition_on_previous_text=False,
            initial_prompt=config.INITIAL_PROMPT or None,
        )
        words: list[Word] = []
        for seg in segments:  # generator: transcrierea se face pe măsură ce iterăm
            if seg.words:
                words.extend(Word(w.start, w.end, w.word) for w in seg.words)
            elif seg.text.strip():
                words.append(Word(seg.start, seg.end, " " + seg.text.strip()))
            if progress and duration > 0:
                progress(min(seg.end / duration, 1.0))
        return words


class Diarizer:
    def __init__(self) -> None:
        self._cache: dict[int, object] = {}
        self._lock = threading.Lock()

    def _get(self, num_speakers: int):
        import sherpa_onnx

        with self._lock:
            if num_speakers not in self._cache:
                threads = config.CPU_THREADS or 4
                cfg = sherpa_onnx.OfflineSpeakerDiarizationConfig(
                    segmentation=sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
                        pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(
                            model=str(config.SEGMENTATION_MODEL)
                        ),
                        num_threads=threads,
                    ),
                    embedding=sherpa_onnx.SpeakerEmbeddingExtractorConfig(
                        model=str(config.EMBEDDING_MODEL), num_threads=threads
                    ),
                    clustering=sherpa_onnx.FastClusteringConfig(
                        num_clusters=num_speakers if num_speakers > 0 else -1,
                        threshold=config.CLUSTER_THRESHOLD,
                    ),
                    min_duration_on=0.3,
                    min_duration_off=0.5,
                )
                if not cfg.validate():
                    raise RuntimeError(
                        "Configurație diarizare invalidă. Verifică modelele din "
                        f"{config.DIARIZATION_DIR}"
                    )
                self._cache[num_speakers] = sherpa_onnx.OfflineSpeakerDiarization(cfg)
            return self._cache[num_speakers]

    def load(self) -> None:
        self._get(0)

    def diarize(
        self, audio: np.ndarray, num_speakers: int = 0, progress: Optional[Progress] = None
    ) -> list[Turn]:
        if num_speakers == 1:
            return [Turn(0.0, len(audio) / SAMPLE_RATE, 0)]
        sd = self._get(num_speakers)

        def cb(done: int, total: int) -> int:
            if progress and total:
                progress(done / total)
            return 0

        result = sd.process(audio, callback=cb).sort_by_start_time()
        return [Turn(r.start, r.end, r.speaker) for r in result]


def _speaker_for(word: Word, turns: list[Turn]) -> int:
    """Vorbitorul cu cea mai mare suprapunere; dacă nu există, cel mai apropiat în timp."""
    best, best_overlap = None, 0.0
    for t in turns:
        overlap = min(word.end, t.end) - max(word.start, t.start)
        if overlap > best_overlap:
            best, best_overlap = t.speaker, overlap
    if best is not None:
        return best
    if not turns:
        return 0
    mid = (word.start + word.end) / 2
    nearest = min(turns, key=lambda t: 0.0 if t.start <= mid <= t.end else min(abs(mid - t.start), abs(mid - t.end)))
    return nearest.speaker


def build_segments(words: list[Word], turns: list[Turn], paragraph_gap: float = config.PARAGRAPH_GAP) -> list[dict]:
    """Grupează cuvintele consecutive ale aceluiași vorbitor în segmente.

    Vorbitorii sunt renumerotați în ordinea apariției (0 = primul care vorbește).
    """
    segments: list[dict] = []
    relabel: dict[int, int] = {}
    for w in words:
        if not w.text.strip():
            continue
        raw = _speaker_for(w, turns)
        spk = relabel.setdefault(raw, len(relabel))
        last = segments[-1] if segments else None
        if last and last["speaker"] == spk and w.start - last["end"] <= paragraph_gap:
            last["text"] += w.text
            last["end"] = w.end
        else:
            segments.append({"speaker": spk, "start": w.start, "end": w.end, "text": w.text})
    for s in segments:
        s["text"] = s["text"].strip()
        s["start"] = round(s["start"], 2)
        s["end"] = round(s["end"], 2)
    return segments


transcriber = Transcriber()
diarizer = Diarizer()
