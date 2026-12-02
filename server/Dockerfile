FROM python:3.12-slim

WORKDIR /srv
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Modelele de diarizare (mici, ~45 MB) sunt incluse în imagine.
# Modelul Whisper (~1.6 GB) se descarcă la prima pornire a motorului în volumul /models.
COPY download_models.py .
RUN python download_models.py /opt/diarization

COPY app ./app

ENV DATA_DIR=/data \
    MODELS_DIR=/models \
    DIARIZATION_DIR=/opt/diarization \
    HF_HOME=/models/hf \
    PYTHONUNBUFFERED=1

EXPOSE 8000
HEALTHCHECK --interval=60s --timeout=5s \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://localhost:8000/health', timeout=4)"
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]
