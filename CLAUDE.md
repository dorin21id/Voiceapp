# Voiceapp: context pentru Claude

Răspunde întotdeauna în **limba română**.

## Ce este

Aplicație de transcriere cu identificarea vorbitorilor (Speaker 1, Speaker 2…), care rulează
**local, pe NAS-ul utilizatorului**. Fluxul: iPhone → Voice Memos → Share → Scurtătura Apple
„Transcrie” → POST la NAS → pagina web cu transcrierea se deschide în Safari.

## Decizii deja luate (nu le relua fără motiv)

- **Hardware:** UGREEN **DXP4800 Plus** (Intel Pentium Gold 8505: 5 nuclee, 6 fire, AVX2, fără GPU), 16 GB RAM, UGOS Pro, Docker.
- **Limbă:** înregistrările sunt mereu în **română**. Durată tipică 1–10 min, maxim ~30 min.
- **Acces:** utilizatorul e mereu conectat la NAS prin **Tailscale**. Fără porturi deschise pe router și fără autentificare în aplicație.
- **Fără aplicație iOS nativă:** contul Apple Developer expiră, iar Safari nu suportă Web Share Target. Se folosesc **Shortcuts + interfață web**.
- **RAM:** modelele nu stau încărcate permanent. Serverul web (~50 MB) e mereu pornit, iar **motorul** de transcriere (~2–2,5 GB) e un **proces separat**, pornit și oprit din pagină (comutatorul „Motor”). Pornește singur la upload (`AUTO_START`) și se oprește după `IDLE_STOP_MINUTES` (implicit 10) de inactivitate.
- **ASR:** faster-whisper, `large-v3-turbo`, int8 pe CPU, `language="ro"`, `word_timestamps=True`, VAD activ, `condition_on_previous_text=False`, plus un prompt inițial pentru diacritice. Alternativa: `large-v3` (mai precis, de ~2–3 ori mai lent).
- **Diarizare:** **sherpa-onnx** (pyannote segmentation 3.0 + embedding 3D-Speaker ERes2Net), **nu** pyannote/torch: fără token Hugging Face, imagine mică, rapid pe CPU (~6 s pentru 1 min audio). Detectarea automată poate supraestima numărul de vorbitori, de aceea există „Vorbitori greșiți?”, care reface doar diarizarea folosind `words.json`.
- **Design:** canvas Claude Design https://claude.ai/artifact/EZkCRbYdBEn8FdPQdgjuYP. Gri deschis, accent indigo `#4B4EFC`, titluri Space Grotesk, text Inter (fonturi incluse local, OFL), mod întunecat automat, câte o culoare pe vorbitor (diferită și ca luminozitate).

## Structura

```
docker-compose.yml          port 8765 → 8000, volume ./data și ./models, mem_limit 6g
server/Dockerfile           python:3.12-slim, FĂRĂ apt (PyAV decodează audio; modelele de diarizare se descarcă cu download_models.py)
server/app/main.py          FastAPI: API + EngineManager (pornește/oprește `python -m app.engine`)
server/app/engine.py        motorul: preia joburile din coadă (fișiere), scrie engine.json / engine-error.json
server/app/pipeline.py      load_audio (PyAV), Transcriber, Diarizer, build_segments (cuvânt → vorbitor după suprapunere)
server/app/jobs.py          JobStore pe disc: data/jobs/<id>/{audio.*, meta.json, words.json, result.json}, fcntl lock; speaker_map, to_text
server/app/static/          interfața web (vanilla JS, fără build)
server/tests/               pytest
```

API: `POST /api/jobs` (multipart cu `file` [+ `speakers`, `title`] sau corp brut cu `?filename=`), răspunde cu `{id, url}`.
Apoi: `GET /api/jobs`, `GET|PATCH|DELETE /api/jobs/{id}`, `POST /api/jobs/{id}/reprocess|retry`, `/transcript.txt`, `/audio`,
`GET /api/engine`, `POST /api/engine/start|stop`.

## Capcane cunoscute

- **`av==15.1.0` e fixat intenționat:** faster-whisper 1.2.1 cade cu `av>=16` (`metadata_errors`).
- Modelul Whisper (~1,6 GB) se descarcă din Hugging Face la **prima pornire a motorului**, în `./models`. Fără internet, eroarea apare tradusă în pagină.
- La pornire, serverul web pune înapoi în coadă joburile rămase `processing` (motorul nu mai rulează). Comportamentul e intenționat.
- Pe HTTP simplu (fără HTTPS), `navigator.clipboard` și `navigator.share` nu sunt disponibile. Copierea are fallback, iar „Partajează” apare doar pe HTTPS (de exemplu cu `tailscale serve`).
- În sandbox-ul cloud al Claude Code, Hugging Face și serverele Debian sunt blocate: Whisper nu se poate testa acolo, doar pe NAS.

## Teste

```bash
cd server
python -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt pytest httpx
python download_models.py ./diar
DIARIZATION_DIR=./diar TEST_WAV=/cale/la/test.wav python -m pytest -q tests
```
`test_engine.py` rulează diarizarea reală cu Whisper simulat și e sărit dacă lipsesc modelele sau `TEST_WAV`.
Un WAV de test cu 4 vorbitori: https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/0-four-speakers-zh.wav

## Stadiu / următorii pași

- [x] Server, motor on/off, interfață cu noul design, teste
- [ ] Instalare pe NAS și primul test real (de măsurat: timpul de procesare, calitatea textului în română, corectitudinea separării vorbitorilor)
- [ ] Scurtătura iOS creată de utilizator (pașii sunt în README.md)
- Idei pentru mai târziu: rezumat cu un LLM local (opțional, lent pe acest CPU), căutare în transcrieri, HTTPS prin `tailscale serve`
