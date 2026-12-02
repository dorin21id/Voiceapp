"use strict";

const $ = (sel, root = document) => root.querySelector(sel);
const view = $("#view");
const player = $("#player");
const fileInput = $("#file-input");

// ---------- iconițe (SVG static) ----------
const ICONS = {
  upload: '<path d="M12 16V4"/><path d="M7 9l5-5 5 5"/><path d="M4 20h16"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0"/><path d="M12 18v3"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  bolt: '<path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z"/>',
  back: '<path d="M15 18l-6-6 6-6"/>',
  check: '<path d="M5 12l5 5L20 7"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6"/><path d="M12 16.5h.01"/>',
  pencil: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/>',
  share: '<path d="M12 3v12"/><path d="M7 8l5-5 5 5"/><path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/>',
  download: '<path d="M12 4v12"/><path d="M7 11l5 5 5-5"/><path d="M5 20h14"/>',
};
const PLAY = '<svg class="icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/></svg>';
const PAUSE = '<svg class="icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>';

function icon(name, cls = "icon") {
  const span = document.createElement("span");
  span.style.display = "contents";
  span.innerHTML = `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
  return span;
}

// ---------- utilitare ----------
async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: opts.body ? { "Content-Type": "application/json" } : undefined,
  });
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).detail || msg; } catch (_) {}
    throw new Error(msg);
  }
  return res.json();
}

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k === "style") Object.assign(e.style, v);
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) e.append(c);
  return e;
}

function fmtTime(s) {
  s = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const mm = String(m).padStart(2, "0"), ss = String(sec).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
function fmtDuration(s) {
  if (!s) return "";
  if (s < 60) return `${Math.round(s)} s`;
  const m = Math.round(s / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
}
function fmtDate(ts) {
  const d = new Date(ts * 1000), now = new Date();
  const time = d.toLocaleTimeString("ro-RO", { hour: "2-digit", minute: "2-digit" });
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  if (diff === 0) return `azi, ${time}`;
  if (diff === 1) return `ieri, ${time}`;
  return d.toLocaleDateString("ro-RO", { day: "numeric", month: "short" }) + `, ${time}`;
}
function fmtRam(mb) {
  if (mb == null) return "";
  return mb >= 1024 ? `${(mb / 1024).toFixed(1).replace(".", ",")} GB` : `${Math.round(mb)} MB`;
}
function plural(n, one, many) { return `${n} ${n === 1 ? one : many}`; }
function toast(text) {
  const t = el("div", { class: "toast", role: "status" }, text);
  document.body.append(t);
  setTimeout(() => t.remove(), 2400);
}
function spk(i) { return `spk-${i % 6}`; }
function speakerName(job, i) {
  return (job.speaker_names && job.speaker_names[String(i)]) || `Speaker ${i + 1}`;
}
function speakerInitial(job, i) {
  const custom = job.speaker_names && job.speaker_names[String(i)];
  return custom ? custom.trim().charAt(0).toUpperCase() : String(i + 1);
}

// ---------- motor ----------
let engine = { state: "off" };
let engineTimer = null;
const engineListeners = new Set();
const ENGINE_STATE = { off: "Oprit", starting: "Pornește…", loading: "Încarcă modelele…", ready: "Pornit · pregătit", working: "Pornit · lucrează" };
const isOn = () => engine.state !== "off";
const isBusy = () => ["starting", "loading", "working"].includes(engine.state);

async function pollEngine() {
  clearTimeout(engineTimer);
  try { engine = await api("/api/engine"); engineListeners.forEach((f) => f()); } catch (_) {}
  engineTimer = setTimeout(pollEngine, isBusy() ? 1500 : 5000);
}

async function toggleEngine() {
  try {
    if (!isOn()) {
      engine = await api("/api/engine/start", { method: "POST" });
    } else {
      if (engine.state === "working" &&
          !confirm("Motorul transcrie acum. Dacă îl oprești, înregistrarea va fi reluată la următoarea pornire. Oprești?")) return;
      engine = await api("/api/engine/stop", { method: "POST" });
      toast("Motor oprit · RAM eliberat");
    }
  } catch (e) { toast(e.message); }
  engineListeners.forEach((f) => f());
  pollEngine();
}

function engineCard() {
  const card = el("section", { class: "engine-card", "aria-label": "Motor de transcriere" });
  const render = () => {
    const on = isOn();
    card.classList.toggle("on", on);
    const total = engine.total_ram_mb || 16384;
    const used = on ? engine.ram_mb : engine.web_ram_mb;
    let note;
    if (!on && engine.last_error) {
      note = el("p", { class: "engine-note error" }, icon("alert"), engine.last_error.error);
    } else if (!on) {
      note = el("p", { class: "engine-note" }, icon("bolt"), "Pornește singur când trimiți o înregistrare.");
    } else if (engine.state === "ready" && engine.stop_at) {
      const min = Math.max(1, Math.ceil((engine.stop_at * 1000 - Date.now()) / 60000));
      note = el("p", { class: "engine-note" }, icon("clock"), `Se oprește singur în ${plural(min, "minut", "minute")} dacă nu primește nimic.`);
    } else if (engine.state === "working") {
      note = el("p", { class: "engine-note" }, icon("mic"), "Transcrie o înregistrare.");
    } else {
      note = el("p", { class: "engine-note" }, icon("clock"), "Prima pornire descarcă modelul (~1,6 GB), apoi durează câteva secunde.");
    }
    const sw = el("button", {
      type: "button", class: `switch${isBusy() && engine.state !== "working" ? " busy" : ""}`,
      "aria-pressed": on ? "true" : "false", "aria-label": on ? "Oprește motorul" : "Pornește motorul",
      onclick: async () => { sw.disabled = true; await toggleEngine(); },
    }, el("span"));
    card.replaceChildren(
      el("div", { class: "engine-top" },
        el("div", {}, el("p", { class: "engine-label" }, "Motor de transcriere"),
          el("p", { class: "engine-state" }, on ? ENGINE_STATE[engine.state] || "Pornit" : "Oprit · RAM liber")),
        sw),
      el("div", {},
        el("div", { class: "meter", role: "img", "aria-label": `RAM folosit: ${fmtRam(used)} din ${fmtRam(total)}` },
          el("span", { style: { width: `${Math.max(1, Math.min(100, ((used || 0) / total) * 100))}%` } })),
        el("div", { class: "meter-legend" }, el("span", {}, used != null ? `${fmtRam(used)} folosiți` : "—"), el("span", {}, `din ${fmtRam(total)}`))),
      note,
    );
  };
  render();
  return { node: card, render };
}

function enginePill() {
  const pill = el("button", { type: "button", class: "pill" });
  const render = () => {
    pill.className = `pill${isOn() ? " on" : ""}${isBusy() ? " busy" : ""}`;
    const label = !isOn() ? "Motor oprit" : engine.state === "working" ? "Motor lucrează" : engine.state === "ready" ? "Motor pornit" : "Motor pornește";
    pill.replaceChildren(el("span", { class: "dot" }), isOn() && engine.ram_mb ? `${label} · ${fmtRam(engine.ram_mb)}` : label);
    pill.setAttribute("aria-label", `${label}. Apasă pentru a ${isOn() ? "opri" : "porni"} motorul.`);
  };
  pill.addEventListener("click", toggleEngine);
  render();
  return { node: pill, render };
}

// ---------- routing ----------
let pageTimer = null;
let viewToken = 0;
let cleanup = [];

function navigate(path, push = true) {
  if (push) history.pushState({}, "", path);
  clearTimeout(pageTimer);
  viewToken++;
  cleanup.forEach((f) => f());
  cleanup = [];
  player.pause();
  const m = location.pathname.match(/^\/j\/([a-f0-9]{12})$/);
  if (m) showJob(m[1]); else showHome();
  window.scrollTo(0, 0);
}
function onEngine(fn) { engineListeners.add(fn); cleanup.push(() => engineListeners.delete(fn)); }
document.addEventListener("click", (e) => {
  const a = e.target.closest("a[data-link]");
  if (a && !e.metaKey && !e.ctrlKey) { e.preventDefault(); navigate(a.getAttribute("href")); }
});
window.addEventListener("popstate", () => navigate(location.pathname, false));

// ---------- acasă ----------
function showHome() {
  document.title = "Transcrieri";
  const token = viewToken;
  const card = engineCard();
  onEngine(card.render);
  const uploadBox = el("div", { hidden: true });
  const list = el("ul", { class: "jobs" });

  view.replaceChildren(
    el("header", { class: "home-head" },
      el("div", {}, el("h1", {}, "Transcrieri"), el("p", {}, "Pe NAS-ul tău · privat")),
      el("button", { type: "button", class: "round-btn", "aria-label": "Încarcă fișier audio", onclick: () => fileInput.click() }, icon("upload"))),
    card.node,
    uploadBox,
    el("div", { class: "hint" }, el("span", { class: "hint-icon" }, icon("mic")),
      el("p", {}, "Voice Memos → ", el("strong", {}, "Share"), " → ", el("strong", {}, "Transcrie"))),
    el("section", {}, el("h2", { class: "section-title" }, "Recente"), list),
  );

  fileInput.value = "";
  fileInput.onchange = () => {
    const file = fileInput.files[0];
    if (!file) return;
    const select = el("select", { "aria-label": "Număr de vorbitori" },
      el("option", { value: "0" }, "Automat"), [1, 2, 3, 4, 5, 6].map((n) => el("option", { value: String(n) }, String(n))));
    const bar = el("span");
    const progress = el("div", { class: "upload-progress", hidden: true }, bar);
    const send = el("button", { type: "button", class: "btn primary" }, "Trimite");
    send.onclick = () => {
      const form = new FormData();
      form.append("file", file);
      form.append("speakers", select.value);
      send.disabled = true; progress.hidden = false;
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/jobs");
      xhr.upload.onprogress = (ev) => { if (ev.lengthComputable) bar.style.width = `${(ev.loaded / ev.total) * 100}%`; };
      xhr.onload = () => {
        if (xhr.status === 201) { pollEngine(); navigate(`/j/${JSON.parse(xhr.responseText).id}`); }
        else { send.disabled = false; progress.hidden = true; toast("Încărcarea a eșuat"); }
      };
      xhr.onerror = () => { send.disabled = false; progress.hidden = true; toast("Eroare de rețea"); };
      xhr.send(form);
    };
    uploadBox.className = "upload-card";
    uploadBox.replaceChildren(
      el("p", { class: "upload-name" }, file.name),
      el("div", { class: "upload-row" }, el("label", {}, "Vorbitori", select), send,
        el("button", { type: "button", class: "link-btn", onclick: () => { uploadBox.hidden = true; fileInput.value = ""; } }, "Renunță")),
      progress);
    uploadBox.hidden = false;
  };

  async function loadJobs() {
    let jobs;
    try { jobs = await api("/api/jobs"); } catch (e) {
      if (token === viewToken) list.replaceChildren(el("li", { class: "empty" }, e.message));
      return;
    }
    if (token !== viewToken) return;
    list.replaceChildren(...(jobs.length ? jobs.map(jobRow) : [el("li", { class: "empty" }, "Nicio înregistrare încă. Trimite una din Voice Memos.")]));
    const active = jobs.some((j) => j.status === "queued" || j.status === "processing");
    pageTimer = setTimeout(loadJobs, active ? 2500 : 15000);
  }
  loadJobs();
}

function jobRow(j) {
  let side, sideClass = "job-side", middle, sub;
  if (j.status === "processing") {
    const pct = Math.round((j.progress || 0) * 100);
    side = `${pct}%`; sideClass += " active";
    middle = el("div", { class: "bar" }, el("span", { style: { width: `${pct}%` } }));
    sub = [j.stage || "Se procesează", j.duration ? `${fmtDuration(j.duration)} de audio` : ""].filter(Boolean).join(" · ");
  } else if (j.status === "queued") {
    side = "În coadă";
    middle = el("div", { class: "bar" }, el("span", { style: { width: "0%" } }));
    sub = engine.state === "off" ? "Așteaptă pornirea motorului" : "Începe în curând";
  } else if (j.status === "error") {
    side = "Eroare"; sideClass += " error";
    sub = j.error || "";
  } else {
    side = fmtDate(j.created_at);
    if (j.speaker_map && j.speaker_map.length) {
      middle = el("div", { class: "spkmap", "aria-hidden": "true" },
        j.speaker_map.map(([s, f]) => el("span", { class: spk(s), style: { flex: String(f) } })));
    }
    sub = [fmtDuration(j.duration), j.speaker_count ? plural(j.speaker_count, "vorbitor", "vorbitori") : ""].filter(Boolean).join(" · ");
  }
  return el("li", {}, el("a", { class: "job", href: `/j/${j.id}`, "data-link": "" },
    el("div", { class: "job-top" }, el("span", { class: "job-title" }, j.title), el("span", { class: sideClass }, side)),
    middle || null,
    sub ? el("span", { class: "job-sub" }, sub) : null));
}

// ---------- o înregistrare ----------
const WAVE = [10, 18, 26, 14, 30, 22, 12, 28, 32, 20, 16, 24, 30, 12, 18, 26, 22, 14, 28, 20, 10, 24, 30, 16, 22, 12, 26, 18];

async function showJob(id) {
  const token = viewToken;
  const pill = enginePill();
  onEngine(pill.render);
  const titleBtn = el("button", { type: "button", title: "Apasă pentru a redenumi" });
  const meta = el("p");
  const body = el("div", { style: { display: "flex", flexDirection: "column", gap: "20px" } });
  view.replaceChildren(
    el("div", { class: "detail-head" },
      el("a", { class: "back", href: "/", "data-link": "" }, icon("back"), "Înregistrări"), pill.node),
    el("div", { class: "title-block" }, el("h1", {}, titleBtn), meta),
    body);

  let job, mode = null, tx = null;
  titleBtn.onclick = async () => {
    const t = prompt("Titlu:", job.title);
    if (t == null || !t.trim()) return;
    job = { ...job, ...(await api(`/api/jobs/${id}`, { method: "PATCH", body: JSON.stringify({ title: t.trim() }) })) };
    titleBtn.textContent = job.title; document.title = job.title;
  };

  async function refresh() {
    try { job = await api(`/api/jobs/${id}`); } catch (e) {
      if (token === viewToken) body.replaceChildren(el("p", { class: "note error" }, e.message));
      return;
    }
    if (token !== viewToken) return;
    document.title = job.title;
    titleBtn.textContent = job.title;
    const parts = [fmtDate(job.created_at), job.duration ? fmtDuration(job.duration) : ""];
    if (job.status === "done" && job.timings && job.timings.total) parts.push(`procesat în ${fmtDuration(job.timings.total)}`);
    meta.textContent = parts.filter(Boolean).join(" · ");

    if (job.status === "done" && job.result) {
      if (mode !== "done") { mode = "done"; tx = renderTranscript(job, body, id); }
    } else {
      mode = job.status;
      renderProgress(job, body, id, refresh);
      pageTimer = setTimeout(refresh, 2000);
    }
  }
  onEngine(() => { if (job && mode !== "done") renderProgress(job, body, id, refresh); });
  cleanup.push(() => tx && tx.destroy());
  refresh();
}

function renderProgress(job, body, id, refresh) {
  const pct = job.status === "processing" ? Math.round((job.progress || 0) * 100) : 0;
  if (job.status === "error") {
    body.replaceChildren(
      el("div", { class: "note error" },
        el("strong", {}, "Transcrierea a eșuat"), job.error || "",
        el("div", {}, el("button", { type: "button", class: "btn", onclick: async () => {
          try { await api(`/api/jobs/${id}/retry`, { method: "POST" }); pollEngine(); refresh(); } catch (e) { toast(e.message); }
        } }, "Reîncearcă"))),
      deleteRow(id));
    return;
  }

  let ringLabel = "Transcriere", action = null;
  if (job.status === "queued") {
    if (engine.state === "off") {
      ringLabel = "Motorul e oprit";
      action = el("button", { type: "button", class: "btn primary", onclick: toggleEngine }, "Pornește motorul");
    } else if (job.queue_position > 1) ringLabel = `În coadă · poziția ${job.queue_position}`;
    else ringLabel = engine.state === "loading" || engine.state === "starting" ? "Se încarcă modelele" : "Începe acum";
  } else if (job.stage) ringLabel = job.stage;

  const stage = job.stage || "";
  const rediarize = job.mode === "rediarize";
  const stepIdx = job.status === "queued" ? -1 : stage.startsWith("Identific") ? 2 : stage.startsWith("Transcri") ? 1 : 0;
  const steps = [
    ["Pregătesc audio"],
    [rediarize ? "Text deja transcris" : "Transcriu textul în română"],
    ["Identific vorbitorii"],
  ].map(([name], i) => {
    const done = i < stepIdx || (rediarize && i === 1 && stepIdx >= 1);
    const active = i === stepIdx && !done;
    const side = done ? "" : active ? `${pct}%` : "urmează";
    return el("li", { class: `step${done ? " done" : ""}${active ? " active" : ""}` },
      el("span", { class: "step-mark" }, done ? icon("check", "icon") : null),
      el("span", { class: "step-name" }, name),
      el("span", { class: "step-side" }, side));
  });
  const doneBars = Math.round(WAVE.length * pct / 100);

  body.replaceChildren(
    el("section", { class: "progress-card" },
      el("div", { class: "ring", style: { "--p": String(pct / 100) }, role: "progressbar", "aria-valuenow": String(pct), "aria-valuemin": "0", "aria-valuemax": "100", "aria-label": ringLabel },
        el("div", { class: "ring-inner" }, el("span", { class: "ring-pct" }, `${pct}%`), el("span", { class: "ring-label" }, ringLabel))),
      el("div", { class: "wave", "aria-hidden": "true" }, WAVE.map((h, i) => el("span", { class: i < doneBars ? "done" : "", style: { height: `${h}px` } }))),
      action),
    el("ol", { class: "steps" }, steps),
    el("p", { class: "note" }, icon("info"), "Poți închide pagina. Transcrierea continuă pe NAS, iar textul apare aici când e gata."));
  // stilul inline nu acceptă proprietăți custom prin Object.assign
  $(".ring", body).style.setProperty("--p", String(pct / 100));
}

function deleteRow(id) {
  return el("div", { class: "footer-actions" }, el("span"),
    el("button", { type: "button", class: "link-btn danger", onclick: async () => {
      if (!confirm("Ștergi definitiv înregistrarea și transcrierea?")) return;
      try { await api(`/api/jobs/${id}`, { method: "DELETE" }); navigate("/"); } catch (e) { toast(e.message); }
    } }, "Șterge"));
}

function renderTranscript(job, body, id) {
  const segs = job.result.segments;
  const duration = job.result.duration || job.duration || 0;
  player.src = `/api/jobs/${id}/audio`;

  // player
  const playBtn = el("button", { type: "button", class: "play", "aria-label": "Redă" });
  playBtn.innerHTML = PLAY;
  const playhead = el("span", { class: "playhead" });
  const map = job.speaker_map && job.speaker_map.length ? job.speaker_map : [[0, 1]];
  let acc = 0;
  const parts = map.map(([s, f]) => { const p = el("span", { class: `part ${spk(s)}`, style: { flex: String(f) } }); p.dataset.start = String(acc); acc += f; return p; });
  const scrub = el("button", { type: "button", class: "scrub", "aria-label": "Derulează" }, parts, playhead);
  const cur = el("span", {}, "00:00");
  const playerBox = el("section", { class: "player" }, playBtn,
    el("div", { class: "track" }, scrub, el("div", { class: "times" }, cur, el("span", {}, fmtTime(duration)))));

  playBtn.onclick = () => { if (player.paused) player.play().catch(() => {}); else player.pause(); };
  scrub.onclick = (e) => {
    const r = scrub.getBoundingClientRect();
    seek(((e.clientX - r.left) / r.width) * (player.duration || duration), false);
  };
  const setIcon = () => { playBtn.innerHTML = player.paused ? PLAY : PAUSE; playBtn.setAttribute("aria-label", player.paused ? "Redă" : "Pauză"); };

  // vorbitori
  const chips = el("div", { class: "chips" });
  // acțiuni
  const actions = el("div", { class: "actions" },
    el("button", { type: "button", class: "action", onclick: copyText }, icon("copy"), "Copiază"),
    navigator.share ? el("button", { type: "button", class: "action", onclick: () => navigator.share({ title: job.title, text: plainText() }).catch(() => {}) }, icon("share"), "Partajează") : null,
    el("a", { class: "action", href: `/api/jobs/${id}/transcript.txt`, download: "" }, icon("download"), "Fișier .txt"));

  // replici
  const segNodes = segs.map((s, i) => el("button", { type: "button", class: `seg ${spk(s.speaker)}`, onclick: () => seek(s.start, true), "data-i": String(i) },
    el("span", { class: "avatar", "data-spk": String(s.speaker) }),
    el("span", { class: "seg-body" },
      el("span", { class: "seg-head" }, el("span", { class: "seg-name", "data-spk": String(s.speaker) }), el("span", { class: "seg-time" }, fmtTime(s.start))),
      el("span", { class: "seg-text" }, s.text))));
  const segList = el("div", { class: "segments" }, segNodes.length ? segNodes : el("p", { class: "empty" }, "Nu s-a detectat vorbire în înregistrare."));

  // refacere vorbitori
  const redoSelect = el("select", { "aria-label": "Număr de vorbitori" }, el("option", { value: "0" }, "Automat"),
    [1, 2, 3, 4, 5, 6].map((n) => el("option", { value: String(n) }, String(n))));
  redoSelect.value = String(job.num_speakers || job.result.speakers.length || 2);
  const redo = el("section", { class: "redo", hidden: true },
    el("p", {}, "Refac doar identificarea vorbitorilor. Textul rămâne, durează puțin. Câți vorbitori sunt?"),
    el("div", { class: "upload-row" }, redoSelect, el("button", { type: "button", class: "btn primary", onclick: async () => {
      try {
        await api(`/api/jobs/${id}/reprocess`, { method: "POST", body: JSON.stringify({ speakers: Number(redoSelect.value) }) });
        pollEngine(); navigate(`/j/${id}`, false);
      } catch (e) { toast(e.message); }
    } }, "Refă")));

  body.replaceChildren(playerBox, chips, actions, redo, segList,
    el("div", { class: "footer-actions" },
      el("button", { type: "button", class: "link-btn", onclick: () => { redo.hidden = !redo.hidden; } }, "Vorbitori greșiți?"),
      deleteRow(id).lastChild));

  function renderNames() {
    chips.replaceChildren(...job.result.speakers.map((i) => el("button", {
      type: "button", class: `chip ${spk(i)}`, "aria-label": `Redenumește ${speakerName(job, i)}`, onclick: () => rename(i),
    }, el("span", { class: "avatar" }, speakerInitial(job, i)), speakerName(job, i), icon("pencil"))));
    for (const n of body.querySelectorAll(".seg .avatar")) n.textContent = speakerInitial(job, Number(n.dataset.spk));
    for (const n of body.querySelectorAll(".seg-name")) n.textContent = speakerName(job, Number(n.dataset.spk));
  }
  async function rename(i) {
    const name = prompt("Numele vorbitorului:", speakerName(job, i));
    if (name == null || !name.trim()) return;
    try {
      const updated = await api(`/api/jobs/${id}`, { method: "PATCH", body: JSON.stringify({ speaker_names: { ...job.speaker_names, [i]: name.trim() } }) });
      job = { ...job, ...updated };
      renderNames();
    } catch (e) { toast(e.message); }
  }
  function plainText() {
    return segs.map((s) => `${speakerName(job, s.speaker)} [${fmtTime(s.start)}]:\n${s.text}`).join("\n\n");
  }
  async function copyText() {
    const text = plainText();
    try { await navigator.clipboard.writeText(text); } catch (_) {
      const ta = el("textarea", { readonly: true, style: { position: "fixed", opacity: "0" } });
      ta.value = text; document.body.append(ta); ta.select(); ta.setSelectionRange(0, text.length);
      document.execCommand("copy"); ta.remove();
    }
    toast("Text copiat");
  }
  function seek(t, play) {
    player.currentTime = Math.max(0, t);
    if (play) player.play().catch(() => {});
    onTime();
  }
  let activeIdx = -1;
  function onTime() {
    const t = player.currentTime || 0;
    const total = player.duration || duration || 1;
    const frac = Math.min(1, t / total);
    playhead.style.left = `${frac * 100}%`;
    for (const p of parts) p.classList.toggle("past", Number(p.dataset.start) <= frac);
    cur.textContent = fmtTime(t);
    let idx = -1;
    for (let i = 0; i < segs.length; i++) if (t >= segs[i].start - 0.05 && t <= segs[i].end + 0.4) { idx = i; break; }
    if (idx !== activeIdx) {
      if (activeIdx >= 0 && segNodes[activeIdx]) segNodes[activeIdx].classList.remove("active");
      if (idx >= 0) segNodes[idx].classList.add("active");
      activeIdx = idx;
    }
  }
  player.addEventListener("timeupdate", onTime);
  player.addEventListener("play", setIcon);
  player.addEventListener("pause", setIcon);
  renderNames();
  onTime();
  return {
    destroy() {
      player.removeEventListener("timeupdate", onTime);
      player.removeEventListener("play", setIcon);
      player.removeEventListener("pause", setIcon);
      player.removeAttribute("src");
    },
  };
}

pollEngine();
navigate(location.pathname, false);
