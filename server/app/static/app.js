"use strict";

const $ = (sel, root = document) => root.querySelector(sel);
const view = $("#view");

// ---------- utilitare ----------
async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: opts.body && !(opts.body instanceof FormData) ? { "Content-Type": "application/json" } : undefined,
  });
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).detail || msg; } catch (_) {}
    throw new Error(msg);
  }
  return res.json();
}

function fmtTime(s) {
  s = Math.floor(s || 0);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const mm = String(m).padStart(2, "0"), ss = String(sec).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
function fmtDuration(s) {
  if (!s) return "";
  const m = Math.floor(s / 60), sec = Math.round(s % 60);
  return m ? `${m} min ${sec} s` : `${sec} s`;
}
function fmtDate(ts) {
  return new Date(ts * 1000).toLocaleString("ro-RO", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}
function fmtRam(mb) {
  if (mb == null) return "";
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB RAM` : `${Math.round(mb)} MB RAM`;
}
function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const c of children) if (c != null) e.append(c);
  return e;
}
function toast(text) {
  const t = el("div", { class: "toast", role: "status" }, text);
  document.body.append(t);
  setTimeout(() => t.remove(), 2200);
}
function speakerName(meta, i) {
  return (meta.speaker_names && meta.speaker_names[String(i)]) || `Speaker ${i + 1}`;
}
const STATUS_LABEL = { queued: "În așteptare", processing: "Se procesează", done: "Gata", error: "Eroare" };

// ---------- motor (on/off) ----------
const engineBtn = $("#engine");
const engineDetail = $("#engine-detail");
let engine = { state: "off" };
let engineTimer = null;

const ENGINE_LABEL = {
  off: "Oprit", starting: "Pornește…", loading: "Încarcă…", ready: "Pornit", working: "Lucrează",
};

function renderEngine() {
  const s = engine.state;
  engineBtn.dataset.state = s;
  engineBtn.dataset.on = s === "off" ? "0" : "1";
  $(".engine-text", engineBtn).textContent = `Motor: ${ENGINE_LABEL[s] || s}`;
  engineBtn.setAttribute("aria-label", s === "off" ? "Pornește motorul de transcriere" : "Oprește motorul de transcriere");
  let detail = "";
  if (s === "off") {
    detail = engine.last_error
      ? `Motorul s-a oprit cu eroare: ${engine.last_error.error}`
      : "Oprit: RAM-ul e liber. Pornește singur când trimiți o înregistrare.";
  }
  else if (s === "starting" || s === "loading") detail = `Se încarcă modelele… ${fmtRam(engine.ram_mb)}`;
  else if (s === "working") detail = `Transcrie · ${fmtRam(engine.ram_mb)}`;
  else if (s === "ready") {
    detail = `Pregătit · ${fmtRam(engine.ram_mb)}`;
    if (engine.stop_at) {
      const min = Math.max(0, Math.ceil((engine.stop_at * 1000 - Date.now()) / 60000));
      detail += ` · se oprește singur în ${min} min`;
    }
  }
  engineDetail.textContent = detail;
}

async function pollEngine() {
  clearTimeout(engineTimer);
  try { engine = await api("/api/engine"); renderEngine(); } catch (_) {}
  const fast = ["starting", "loading", "working"].includes(engine.state);
  engineTimer = setTimeout(pollEngine, fast ? 1500 : 5000);
}

engineBtn.addEventListener("click", async () => {
  engineBtn.disabled = true;
  try {
    if (engine.state === "off") {
      engine = await api("/api/engine/start", { method: "POST" });
    } else {
      if (engine.state === "working" &&
          !confirm("Motorul transcrie acum. Dacă îl oprești, înregistrarea va fi reluată la următoarea pornire. Oprești?")) {
        return;
      }
      engine = await api("/api/engine/stop", { method: "POST" });
      toast("Motor oprit, RAM eliberat");
    }
    renderEngine();
  } catch (e) {
    toast(e.message);
  } finally {
    engineBtn.disabled = false;
    pollEngine();
  }
});

// ---------- routing ----------
let pageTimer = null;
let viewToken = 0;
function navigate(path, push = true) {
  if (push) history.pushState({}, "", path);
  clearTimeout(pageTimer);
  viewToken++;
  const m = location.pathname.match(/^\/j\/([a-f0-9]{12})$/);
  if (m) showJob(m[1]); else showHome();
  window.scrollTo(0, 0);
}
document.addEventListener("click", (e) => {
  const a = e.target.closest("a[data-link]");
  if (a && !e.metaKey && !e.ctrlKey) { e.preventDefault(); navigate(a.getAttribute("href")); }
});
window.addEventListener("popstate", () => navigate(location.pathname, false));

// ---------- pagina principală ----------
function showHome() {
  document.title = "Transcrieri";
  view.replaceChildren($("#tpl-home").content.cloneNode(true));
  const form = $("#upload-form");
  const fileInput = $("input[type=file]", form);
  fileInput.addEventListener("change", () => {
    $(".file-label", form).textContent = fileInput.files[0] ? fileInput.files[0].name : "Alege fișier audio";
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!fileInput.files[0]) return;
    const bar = $(".upload-progress", form);
    const btn = $("button[type=submit]", form);
    bar.hidden = false; btn.disabled = true;
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/jobs");
    xhr.upload.onprogress = (ev) => { if (ev.lengthComputable) bar.value = ev.loaded / ev.total; };
    xhr.onload = () => {
      btn.disabled = false; bar.hidden = true;
      if (xhr.status === 201) { navigate(`/j/${JSON.parse(xhr.responseText).id}`); pollEngine(); }
      else toast("Încărcarea a eșuat");
    };
    xhr.onerror = () => { btn.disabled = false; bar.hidden = true; toast("Eroare de rețea"); };
    xhr.send(new FormData(form));
  });
  loadJobs();
}

async function loadJobs() {
  const token = viewToken;
  const list = $("#jobs");
  if (!list) return;
  let jobs;
  try { jobs = await api("/api/jobs"); } catch (e) { if (token !== viewToken) return; list.replaceChildren(el("li", { class: "empty" }, e.message)); return; }
  if (token !== viewToken) return;
  if (!jobs.length) {
    list.replaceChildren(el("li", { class: "empty" }, "Nicio înregistrare încă."));
  } else {
    list.replaceChildren(...jobs.map((j) => {
      const sub = [fmtDate(j.created_at), fmtDuration(j.duration)].filter(Boolean).join(" · ");
      const label = j.status === "processing" ? `${Math.round((j.progress || 0) * 100)}%` : STATUS_LABEL[j.status];
      return el("li", {}, el("a", { href: `/j/${j.id}`, "data-link": "" },
        el("div", {}, el("div", { class: "name" }, j.title), el("div", { class: "sub" }, sub)),
        el("span", { class: `badge ${j.status}` }, label)));
    }));
  }
  if (jobs.some((j) => j.status === "queued" || j.status === "processing")) {
    pageTimer = setTimeout(loadJobs, 3000);
  }
}

// ---------- pagina unei transcrieri ----------
async function showJob(id) {
  const token = viewToken;
  view.replaceChildren($("#tpl-job").content.cloneNode(true));
  $("#player").src = `/api/jobs/${id}/audio`;
  $("#act-txt").href = `/api/jobs/${id}/transcript.txt`;
  let job;
  let rendered = false;

  async function refresh() {
    try { job = await api(`/api/jobs/${id}`); } catch (e) {
      view.replaceChildren(el("a", { href: "/", class: "back", "data-link": "" }, "‹ Toate înregistrările"), el("p", {}, e.message));
      return;
    }
    if (token !== viewToken) return; // am navigat în altă parte
    document.title = job.title;
    $("#title").textContent = job.title;
    $("#meta").textContent = [fmtDate(job.created_at), fmtDuration(job.duration),
      job.timings && job.timings.total ? `procesat în ${fmtDuration(job.timings.total)}` : ""].filter(Boolean).join(" · ");
    renderStatus(job);
    if (job.status === "done" && job.result) {
      if (!rendered) { renderTranscript(job); rendered = true; } else renderSpeakers(job);
    } else {
      rendered = false;
      $("#transcript").replaceChildren(); $("#speakers").replaceChildren(); $("#actions").hidden = true;
    }
    if (job.status === "queued" || job.status === "processing") pageTimer = setTimeout(refresh, 2000);
  }

  function renderStatus(j) {
    const box = $("#status");
    box.hidden = j.status === "done";
    $("#status-start").hidden = !(j.status === "queued" && engine.state === "off");
    $("#status-retry").hidden = j.status !== "error";
    $("#status-progress").hidden = j.status === "error";
    $("#status-progress").value = j.progress || 0;
    let text = "";
    if (j.status === "queued") {
      text = engine.state === "off" ? "În așteptare: motorul este oprit."
        : j.queue_position > 1 ? `În coadă (poziția ${j.queue_position}).`
        : engine.state === "ready" || engine.state === "working" ? "Începe imediat…" : "Se încarcă modelele…";
    } else if (j.status === "processing") {
      text = `${j.stage || "Se procesează"}… ${Math.round((j.progress || 0) * 100)}%`;
    } else if (j.status === "error") {
      text = `Eroare: ${j.error}`;
    }
    $("#status-text").textContent = text;
  }

  function renderSpeakers(j) {
    const box = $("#speakers");
    box.replaceChildren(...j.result.speakers.map((i) =>
      el("button", { type: "button", class: `chip s${i % 6}`, title: "Apasă pentru a redenumi", onclick: () => renameSpeaker(i) },
        speakerName(j, i))));
    for (const n of document.querySelectorAll(".seg-name")) n.textContent = speakerName(j, Number(n.dataset.spk));
  }

  function renderTranscript(j) {
    $("#actions").hidden = false;
    renderSpeakers(j);
    const segs = j.result.segments;
    if (!segs.length) { $("#transcript").replaceChildren(el("p", { class: "empty" }, "Nu s-a detectat vorbire.")); return; }
    $("#transcript").replaceChildren(...segs.map((s, idx) => el("div", { class: `seg s${s.speaker % 6}`, "data-idx": idx },
      el("div", { class: "seg-head" },
        el("span", { class: `seg-name s${s.speaker % 6}`, "data-spk": s.speaker }, speakerName(j, s.speaker)),
        el("button", { type: "button", class: "seg-time", onclick: () => seek(s.start), "aria-label": `Redă de la ${fmtTime(s.start)}` }, fmtTime(s.start))),
      el("p", {}, s.text))));
  }

  function seek(t) { const p = $("#player"); p.currentTime = t; p.play().catch(() => {}); }

  async function renameSpeaker(i) {
    const name = prompt("Numele vorbitorului:", speakerName(job, i));
    if (name == null || !name.trim()) return;
    job = { ...job, ...(await api(`/api/jobs/${id}`, { method: "PATCH", body: JSON.stringify({ speaker_names: { ...job.speaker_names, [i]: name.trim() } }) })) };
    renderSpeakers(job);
  }

  function plainText() {
    return job.result.segments.map((s) => `${speakerName(job, s.speaker)} [${fmtTime(s.start)}]:\n${s.text}`).join("\n\n");
  }

  $("#title").addEventListener("click", async () => {
    const t = prompt("Titlu:", job.title);
    if (t == null || !t.trim()) return;
    job = { ...job, ...(await api(`/api/jobs/${id}`, { method: "PATCH", body: JSON.stringify({ title: t.trim() }) })) };
    $("#title").textContent = job.title; document.title = job.title;
  });

  $("#act-copy").addEventListener("click", async () => {
    const text = plainText();
    try {
      await navigator.clipboard.writeText(text);
    } catch (_) { // http fără HTTPS: clipboard API indisponibil
      const ta = el("textarea", { readonly: "" }); ta.value = text;
      ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.append(ta); ta.select(); ta.setSelectionRange(0, text.length);
      document.execCommand("copy"); ta.remove();
    }
    toast("Text copiat");
  });

  if (navigator.share) {
    $("#act-share").hidden = false;
    $("#act-share").addEventListener("click", () => navigator.share({ title: job.title, text: plainText() }).catch(() => {}));
  }

  $("#act-more").addEventListener("click", () => {
    $("#redo").hidden = !$("#redo").hidden;
    $("#redo-n").value = String(job.num_speakers || job.result.speakers.length || 2);
  });
  $("#redo-go").addEventListener("click", async () => {
    try {
      await api(`/api/jobs/${id}/reprocess`, { method: "POST", body: JSON.stringify({ speakers: Number($("#redo-n").value) }) });
      $("#redo").hidden = true; rendered = false; pollEngine(); refresh();
    } catch (e) { toast(e.message); }
  });

  $("#status-start").addEventListener("click", async () => {
    engine = await api("/api/engine/start", { method: "POST" }); renderEngine(); pollEngine(); refresh();
  });
  $("#status-retry").addEventListener("click", async () => {
    try { await api(`/api/jobs/${id}/retry`, { method: "POST" }); pollEngine(); refresh(); } catch (e) { toast(e.message); }
  });

  $("#act-delete").addEventListener("click", async () => {
    if (!confirm("Ștergi definitiv înregistrarea și transcrierea?")) return;
    try { await api(`/api/jobs/${id}`, { method: "DELETE" }); navigate("/"); } catch (e) { toast(e.message); }
  });

  // evidențiază segmentul redat
  $("#player").addEventListener("timeupdate", () => {
    if (!job || !job.result) return;
    const t = $("#player").currentTime;
    const idx = job.result.segments.findIndex((s) => t >= s.start && t <= s.end + 0.3);
    for (const n of document.querySelectorAll(".seg.playing")) if (Number(n.dataset.idx) !== idx) n.classList.remove("playing");
    if (idx >= 0) { const n = document.querySelector(`.seg[data-idx="${idx}"]`); if (n) n.classList.add("playing"); }
  });

  refresh();
}

pollEngine();
navigate(location.pathname, false);
