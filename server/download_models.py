"""Descarcă modelele de diarizare (sherpa-onnx, ~45 MB) în directorul dat."""

import io
import sys
import tarfile
import urllib.request
from pathlib import Path

BASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download"
SEGMENTATION = f"{BASE}/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2"
EMBEDDING = f"{BASE}/speaker-recongition-models/3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx"


def fetch(url: str) -> bytes:
    with urllib.request.urlopen(url, timeout=300) as r:
        return r.read()


def main(dest: Path) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    with tarfile.open(fileobj=io.BytesIO(fetch(SEGMENTATION)), mode="r:bz2") as tar:
        member = next(m for m in tar.getmembers() if m.name.endswith("/model.onnx"))
        (dest / "segmentation.onnx").write_bytes(tar.extractfile(member).read())
    (dest / "embedding.onnx").write_bytes(fetch(EMBEDDING))
    for f in sorted(dest.iterdir()):
        print(f"{f.name}: {f.stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main(Path(sys.argv[1] if len(sys.argv) > 1 else "/opt/diarization"))
