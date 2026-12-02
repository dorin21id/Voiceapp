# Voiceapp: transcrieri cu vorbitori, local pe NAS

Trimiți un memo din **Voice Memos → Share** de pe iPhone. NAS-ul îl transcrie în română și
separă vorbitorii (Speaker 1, Speaker 2…), iar tu primești o pagină web cu textul.
Totul rulează local, fără servicii în cloud.

```
iPhone: Voice Memos → Share → „Transcrie” (Scurtătură Apple)
        │ trimite .m4a prin Tailscale
        ▼
NAS (Docker): server web (~50 MB, mereu pornit)
              motor de transcriere (~2–2,5 GB RAM, pornit doar când e nevoie)
                 ├─ Whisper large-v3-turbo (faster-whisper, int8, CPU) → text
                 └─ sherpa-onnx (pyannote segmentation + speaker embedding) → cine vorbește
        ▼
Safari: transcrierea, cu vorbitori redenumibili, redare audio, copiere / .txt
```

## Butonul de pornire/oprire (RAM)

Comutatorul **Motor** din colțul paginii pornește sau oprește procesul care ține modelele
în memorie.

- **Oprit:** procesul nu există, deci RAM-ul e liber. Rămâne doar serverul web, cu ~50 MB.
- **Pornire automată:** când trimiți o înregistrare, motorul pornește singur.
- **Oprire automată:** după `IDLE_STOP_MINUTES` minute fără nimic de procesat (implicit 10),
  motorul se oprește singur.
- Dacă îl oprești în timpul unei transcrieri, înregistrarea e reluată la următoarea pornire.

## Instalare pe NAS (UGREEN DXP4800 Plus)

1. **Copiază proiectul pe NAS.** Pe GitHub alegi *Code → Download ZIP*, dezarhivezi pe Mac,
   apoi copiezi folderul în Finder (SMB) într-un share de pe NAS, de exemplu
   `docker/voiceapp`.
2. **Activează SSH** în UGOS: *Panou de control → Terminal → SSH*.
3. **Conectează-te și pornește aplicația**:
   ```bash
   ssh utilizator@IP-NAS
   cd /volume1/docker/voiceapp        # calea unde ai copiat folderul
   sudo docker compose up -d --build  # prima dată durează câteva minute
   ```
   Ca alternativă, în aplicația **Docker** din UGOS: *Proiect → Creează*, alegi folderul
   `voiceapp` (conține `docker-compose.yml`) și pornești proiectul.
4. **Deschide** `http://IP-NAS:8765` în browser. Prin Tailscale poți folosi IP-ul `100.x.y.z`
   al NAS-ului sau numele MagicDNS (de exemplu `http://dxp4800plus:8765`).
5. **Prima pornire a motorului** descarcă modelul Whisper (~1,6 GB) în `./models`.
   Durează câteva minute și se face o singură dată.

Actualizare după modificări în cod: `sudo docker compose up -d --build`.
Loguri: `sudo docker logs -f voiceapp`. Fiecare transcriere afișează și cât a durat.

## Scurtătura din iPhone („Transcrie”)

În aplicația **Scurtături (Shortcuts)** → **+**:

1. Apasă ⓘ (sau numele scurtăturii) → activează **Afișează în foaia de partajare**
   (*Show in Share Sheet*). La tipuri de intrare lasă **Fișiere** și **Media**.
2. Adaugă acțiunea **Obține conținutul URL-ului** (*Get Contents of URL*):
   - URL: `http://ADRESA-NAS:8765/api/jobs`
   - Metodă: **POST**
   - Corp cerere: **Formular** (*Form*). Adaugi un câmp de tip **Fișier**, cu cheia `file`
     și valoarea **Intrarea scurtăturii** (*Shortcut Input*).
   - *Opțional:* un câmp **Text** cu cheia `speakers` și valoarea `2`, dacă știi dinainte
     câți vorbitori sunt. Fără el, numărul e detectat automat.
3. Adaugă **Obține valoarea din dicționar** (*Get Dictionary Value*): cheia `url`.
4. Adaugă **Deschide URL-urile** (*Open URLs*).
5. Denumește scurtătura **Transcrie**.

Folosire: Voice Memos → înregistrarea → **Share** → **Transcrie**. Se deschide Safari cu
progresul, iar când transcrierea e gata textul apare automat. Tailscale trebuie să fie activ
pe telefon.

Poți adăuga pagina pe ecranul principal: Safari → Share → *Adaugă pe ecranul principal*.

## Setări (`docker-compose.yml`)

| Variabilă | Implicit | Ce face |
|---|---|---|
| `WHISPER_MODEL` | `large-v3-turbo` | `large-v3` e puțin mai precis, dar de ~2–3 ori mai lent. `medium` e mai rapid, dar mai slab în română. |
| `IDLE_STOP_MINUTES` | `10` | Oprire automată după atâtea minute fără activitate (`0` = niciodată) |
| `AUTO_START` | `1` | Motorul pornește singur când primește o înregistrare |
| `CPU_THREADS` | `0` | Fire de execuție pentru CPU (`0` = toate) |
| `WHISPER_BEAM_SIZE` | `5` | `1` = mai rapid, dar puțin mai puțin precis |
| `CLUSTER_THRESHOLD` | `0.5` | Pragul de separare a vorbitorilor. Mai mic dă mai mulți vorbitori. |
| `mem_limit` | `6g` | Limita de RAM a containerului |

## Dacă vorbitorii nu sunt separați corect

Pe pagina transcrierii apeși **„Vorbitori greșiți?”**, alegi numărul real de vorbitori și
apeși **Refă**. Se reface doar identificarea vorbitorilor, care durează câteva secunde
sau minute. Textul nu se mai transcrie din nou.

## Securitate

Aplicația nu are parolă și se bazează pe faptul că e accesibilă doar din rețeaua ta și din
Tailscale. **Nu deschide portul 8765 pe router.** Ca să o limitezi strict la Tailscale,
schimbă în `docker-compose.yml` linia `ports` în `"100.x.y.z:8765:8000"`, unde
`100.x.y.z` e IP-ul Tailscale al NAS-ului.

*Opțional, HTTPS:* dacă Tailscale rulează direct pe NAS, comanda
`tailscale serve --bg 8765` oferă `https://<nas>.<tailnet>.ts.net`. Prin HTTPS apare și
butonul **Partajează** în pagină.

## Dezvoltare

```bash
cd server
python -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt pytest httpx
python download_models.py ./diar
DIARIZATION_DIR=./diar TEST_WAV=/cale/la/test.wav python -m pytest -q tests
```

Structura:
- `server/app/main.py`: API-ul și pornirea/oprirea motorului
- `server/app/engine.py`: motorul, care rulează ca proces separat
- `server/app/pipeline.py`: Whisper, diarizarea și unirea lor
- `server/app/jobs.py`: stocarea pe disc
- `server/app/static/`: interfața web
