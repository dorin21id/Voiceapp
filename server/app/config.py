"""Configurare din variabile de mediu (setate în docker-compose.yml)."""

import os
from pathlib import Path


def _bool(name: str, default: bool) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "da", "on"}


DATA_DIR = Path(os.getenv("DATA_DIR", "/data"))
MODELS_DIR = Path(os.getenv("MODELS_DIR", "/models"))
DIARIZATION_DIR = Path(os.getenv("DIARIZATION_DIR", "/opt/diarization"))

# Whisper
WHISPER_MODEL = os.getenv("WHISPER_MODEL", "large-v3-turbo")
WHISPER_COMPUTE_TYPE = os.getenv("WHISPER_COMPUTE_TYPE", "int8")
WHISPER_BEAM_SIZE = int(os.getenv("WHISPER_BEAM_SIZE", "5"))
LANGUAGE = os.getenv("LANGUAGE", "ro")
INITIAL_PROMPT = os.getenv(
    "INITIAL_PROMPT",
    "Transcriere în limba română, cu diacritice corecte (ă, â, î, ș, ț) și punctuație.",
)
# 0 = automat (toate nucleele)
CPU_THREADS = int(os.getenv("CPU_THREADS", "0"))

# Diarizare (cine vorbește)
CLUSTER_THRESHOLD = float(os.getenv("CLUSTER_THRESHOLD", "0.5"))
SEGMENTATION_MODEL = DIARIZATION_DIR / "segmentation.onnx"
EMBEDDING_MODEL = DIARIZATION_DIR / "embedding.onnx"

# Încarcă modelele la pornire (prima transcriere nu mai așteaptă descărcarea)
PRELOAD_MODELS = _bool("PRELOAD_MODELS", True)

# O pauză mai lungă de atât (secunde) începe un paragraf nou chiar dacă vorbește aceeași persoană
PARAGRAPH_GAP = float(os.getenv("PARAGRAPH_GAP", "2.5"))
