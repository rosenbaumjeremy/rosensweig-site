import { SAMPLE_RATE, decodeToMono, splitPoints, opusSupported, encodeOpusOgg, encodeWav } from "./audio.js";
import { fetchSources, buildPrompt, transcribeChunk, analyze, makeChart, cleanChart, linkSources, sefariaText, onGeminiWait, writeTalmid, parseTalmidText, talmidPlain,
  analysisRequest, talmidRequest, chartRequest } from "./gemini.js";
import { renderChart, renderCard, legend } from "./chart.js";
import { initRoutine, showRoutine } from "./routine.js";
import { formatTs, formatDate, appendMixed, isRtl, sefariaUrl, parseSummary, summaryPlain } from "./text.js";
import { initAsk, sync as syncAsk } from "./ask.js";
import { buildDoc, makeDocx, makePdf, preloadPdf, downloadFile, canShareFiles } from "./export.js";
import { showBatch } from "./batch.js";
import { loadEssay, essayView, essayPlain } from "./essay.js";

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

const PARALLEL = 4;
let pickedFile = null;
let localAudio = null;      // object URL of the file chosen on this visit
let current = null;         // the shiur on screen (or just transcribed)
let folders = [];           // [{ id, name }]
let lib = null;             // library rows (with summaries), null = reload
const transcriptCache = new Map(); // id -> segments, for combined exports
let busy = false;           // a transcription is running

// ------------------------------------------------------------------ helpers

function setStatus(text) {
  $("statusText").textContent = text || "";
  $("status").hidden = !text;
}
function setError(text) {
  $("error").textContent = text || "";
  $("error").hidden = !text;
  if (text) window.scrollTo({ top: 0, behavior: "smooth" });
}
let toastTimer = 0;
function toast(text, action) {
  const t = $("toast");
  t.textContent = text;
  if (action) {
    const b = el("button", "", action.label);
    b.addEventListener("click", () => { t.hidden = true; action.run(); });
    t.appendChild(b);
  }
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), action ? 12000 : 3500);
}
function titleFrom(src) {
  try {
    const last = decodeURIComponent(src.split("?")[0].split("/").pop() || src);
    return last.replace(/\.[a-z0-9]{2,4}$/i, "").replace(/[-_]+/g, " ")
      .replace(/^\d{5,}\s+/, "").trim() || "Untitled";
  } catch { return src; }
}
async function api(path, opts = {}) {
  const r = await fetch(path, opts);
  if (!r.ok) {
    let msg = `${r.status}`;
    try { msg = (await r.json()).detail || msg; } catch {}
    throw new Error(msg);
  }
  return r.json();
}
const sendJson = (method, body) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const folderName = (id) => (folders.find((f) => f.id === id) || {}).name || "";
// Folders form a tree: parent_id is the folder a folder sits in (none = top level).
const parentOf = (f) => (f.parent_id && folders.some((x) => x.id === f.parent_id) ? f.parent_id : null);
const subfolders = (id) => folders.filter((f) => parentOf(f) === (id || null));
function folderTree() {           // [{ f, depth }] in display order
  const out = [];
  const walk = (id, depth) => { for (const f of subfolders(id)) { out.push({ f, depth }); walk(f.id, depth + 1); } };
  walk(null, 0);
  return out;
}
function folderAndBelow(id) {     // the folder's id and every folder inside it
  const ids = new Set([id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const f of folders) if (!ids.has(f.id) && ids.has(parentOf(f))) { ids.add(f.id); grew = true; }
  }
  return ids;
}
function folderPath(id) {         // "Gemara › Shabbos"
  const names = [];
  for (let f = folders.find((x) => x.id === id), n = 0; f && n < 50; f = folders.find((x) => x.id === parentOf(f)), n++) names.unshift(f.name);
  return names.join(" › ");
}
function parseChart(v) {
  try { return cleanChart(typeof v === "string" ? JSON.parse(v) : v); } catch { return null; }
}
function parseSources(v) {
  if (!v) return null;
  if (Array.isArray(v)) return v;
  try { return JSON.parse(v); } catch { return null; }
}

// Text with the search words marked (Hebrew runs still right-to-left). Each word by itself,
// and Hebrew with or without its quote marks (רמב״ם for רמבם), as the search finds them.
function wordsPattern(q) {
  const esc = (c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const words = q.split(/[\s,;]+/).map((w) => w.replace(/["'“”‘’״׳]/g, "")).filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map((w) => [...w].map(esc).join(/[\u05D0-\u05EA]/.test(w) ? "[\"'״׳]?" : "['’]?"));
  return words.length ? new RegExp(words.join("|"), "gi") : null;
}
function appendMarked(parent, text, q) {
  const re = q && wordsPattern(q);
  if (!re) return appendMixed(parent, text);
  let i = 0;
  for (const hit of text.matchAll(re)) {
    if (hit.index > i) appendMixed(parent, text.slice(i, hit.index));
    const m = el("mark");
    appendMixed(m, hit[0]);
    parent.appendChild(m);
    i = hit.index + hit[0].length;
  }
  if (i < text.length) appendMixed(parent, text.slice(i));
}

// ------------------------------------------------------------------ routing

function route() {
  let [view, arg, at] = (location.hash.slice(1) || "home").split("/");
  if (view !== "s" && view !== "library" && view !== "sugyos" && view !== "books") { view = "home"; arg = ""; }
  document.querySelectorAll("[data-nav]").forEach((a) =>
    a.classList.toggle("on", a.dataset.nav === (view === "s" || view === "sugyos" ? "library" : view)));
  for (const v of ["new", "shiur", "library", "batch", "home", "sugyos", "books"]) $("view-" + v).hidden = true;
  if (view === "sugyos") { setError(""); syncAsk(false); window.__showSugyos(arg); return renderSgFolders(); }
  if (view === "books") { setError(""); syncAsk(false); $("view-books").hidden = false; updateSelBar(); return window.__showBooks(arg); }
  if (view === "home") { setError(""); syncAsk(false); window.__showHome(); return renderHomeFolders(); }
  setError("");
  syncAsk(false);
  if (view === "s" && arg) return showShiur(arg, at ? Number(at) : null);
  if (view === "batch") return showBatch();
  if (view === "library") return showLibrary(decodeURIComponent(arg || "all"));
  $("view-new").hidden = false;
  loadRecent();
  showRoutine();
}
window.addEventListener("hashchange", route);

// "Use paid key": remembered in this browser; gemini.js reads it for every request
try { $("usePaidKey").checked = localStorage.getItem("usePaidKey") === "1"; } catch {}
$("usePaidKey").addEventListener("change", (e) => {
  try { localStorage.setItem("usePaidKey", e.target.checked ? "1" : "0"); } catch {}
  toast(e.target.checked ? "Using the paid key" : "Free key first again");
});
// batch.js saved shiurim: the library list is loaded again next time
window.addEventListener("library-changed", () => { lib = null; });

async function loadFolders() {
  try { folders = await api("/api/folders"); } catch { folders = []; }
  fillFolderSelect($("saveFolder"), $("saveFolder").value || "", "No folder");
}

function fillFolderSelect(sel, value, noneLabel, placeholder) {
  sel.innerHTML = "";
  if (placeholder) sel.appendChild(new Option(placeholder, "__"));
  sel.appendChild(new Option(noneLabel, ""));
  for (const { f, depth } of folderTree()) sel.appendChild(new Option("\u00A0\u00A0\u00A0\u00A0".repeat(depth) + (depth ? "↳ " : "") + f.name, f.id));
  sel.appendChild(new Option("+ New folder…", "__new"));
  sel.value = value == null ? "__" : value;
}

async function createFolder(parent) {
  const name = (prompt(parent ? `Name of the new folder inside “${folderName(parent)}”:` : "Name of the new folder:") || "").trim();
  if (!name) return null;
  try {
    const f = await api("/api/folders", sendJson("POST", { name, parent: parent || "" }));
    await loadFolders();
    toast(parent ? `Folder “${name}” created in “${folderName(parent)}”` : `Folder “${name}” created`);
    return f.id;
  } catch (e) { setError("Could not create the folder: " + e.message); return null; }
}

// ---------------------------------------------------------------- new shiur

// Page link → { download_url, title, site } (see src/extract.js).
async function resolveLink(url) {
  const r = await fetch("/api/resolve?url=" + encodeURIComponent(url));
  let data = {};
  try { data = await r.json(); } catch {}
  if (!r.ok || !data.download_url) throw new Error(data.detail || `Could not open that link (${r.status})`);
  return data;
}

const urlInput = $("audioUrl"), goBtn = $("go"), fileInput = $("fileInput");
$("uploadBtn").addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", () => {
  pickedFile = fileInput.files[0] || null;
  pickedIsRecording = false;
  $("fileName").textContent = pickedFile ? pickedFile.name : "";
  if (pickedFile) {
    urlInput.value = "";
    if (localAudio) URL.revokeObjectURL(localAudio);
    localAudio = URL.createObjectURL(pickedFile);
  }
});
urlInput.addEventListener("input", () => {
  if (urlInput.value.trim()) { pickedFile = null; pickedIsRecording = false; fileInput.value = ""; $("fileName").textContent = ""; }
});
urlInput.addEventListener("keydown", (e) => { if (e.key === "Enter") run(); });
goBtn.addEventListener("click", run);
$("saveFolder").addEventListener("change", async (e) => {
  if (e.target.value === "__new") e.target.value = (await createFolder()) || "";
  fillFolderSelect(e.target, e.target.value, "No folder");
});

// A question with a few answers; resolves to the chosen value, or "" if closed (× or Esc).
function choose(title, text, buttons) {
  const d = $("askDlg");
  $("askTitle").textContent = title;
  $("askText").textContent = text;
  const box = $("askBtns");
  box.innerHTML = "";
  for (const b of buttons) {
    const btn = el("button", "btn" + (b.ghost ? " ghost" : ""), b.label);
    btn.type = "submit"; btn.value = b.value;
    box.appendChild(btn);
  }
  d.returnValue = "";
  d.showModal();
  box.firstChild.focus();
  return new Promise((done) => d.addEventListener("close", () => done(d.returnValue), { once: true }));
}

// After the transcript: summary, visual summary and תלמיד מובהק notes, each ticked or not
// (remembered on this device). -> { summary, chart, talmid }, or null when cancelled.
const EXTRAS = ["summary", "chart", "talmid"];
function chooseExtras() {
  const d = $("extrasDlg"), f = d.querySelector("form");
  let saved = { summary: true, chart: true, talmid: false };
  try { saved = { ...saved, ...JSON.parse(localStorage.getItem("extras") || "{}") }; } catch {}
  for (const k of EXTRAS) f.elements[k].checked = !!saved[k];
  d.returnValue = "";
  d.showModal();
  d.querySelector('[value="go"]').focus();
  return new Promise((done) => d.addEventListener("close", () => {
    if (d.returnValue !== "go") return done(null);
    const want = Object.fromEntries(EXTRAS.map((k) => [k, f.elements[k].checked]));
    try { localStorage.setItem("extras", JSON.stringify(want)); } catch {}
    done(want);
  }, { once: true }));
}
$("extrasAll").addEventListener("click", () => EXTRAS.forEach((k) => ($("extrasDlg").querySelector("form").elements[k].checked = true)));
$("extrasNone").addEventListener("click", () => EXTRAS.forEach((k) => ($("extrasDlg").querySelector("form").elements[k].checked = false)));

// "Gemini is busy, trying again in 20 s" while a request waits to be retried
onGeminiWait((msg) => {
  if (!msg) { $("toast").hidden = true; return; }
  toast(msg);
  clearTimeout(toastTimer);   // stays up for the whole wait
});

// ------------------------------------------------------------------ recording
// Records the shiur in the browser. Every 5 seconds the new audio is also kept in
// IndexedDB, so a reload, crash or dead battery doesn't lose it: the next visit
// offers it back. It is cleared once the shiur is transcribed and saved.
const recDb = () => new Promise((resolve, reject) => {
  const q = indexedDB.open("shiur-recording", 1);
  q.onupgradeneeded = () => { q.result.createObjectStore("chunks", { autoIncrement: true }); q.result.createObjectStore("meta"); };
  q.onsuccess = () => resolve(q.result);
  q.onerror = () => reject(q.error);
});
async function recStore(stores, mode, fn) {
  const db = await recDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let out;
    fn(t, (v) => (out = v));
    t.oncomplete = () => { db.close(); resolve(out); };
    t.onerror = () => { db.close(); reject(t.error); };
  });
}
const recClear = () => recStore(["chunks", "meta"], "readwrite", (t) => { t.objectStore("chunks").clear(); t.objectStore("meta").clear(); });
const recSaveChunk = (blob) => recStore(["chunks"], "readwrite", (t) => { t.objectStore("chunks").add(blob); });
const recSaveMeta = (m) => recStore(["meta"], "readwrite", (t) => { t.objectStore("meta").put(m, "current"); });
const recLoad = () => recStore(["chunks", "meta"], "readonly", (t, done) => {
  const out = {};
  t.objectStore("chunks").getAll().onsuccess = (e) => { out.chunks = e.target.result; };
  t.objectStore("meta").get("current").onsuccess = (e) => { out.meta = e.target.result; done(out); };
});

let rec = null;               // the recording in progress
let pickedIsRecording = false; // the chosen "file" is a recording (cleared from storage once saved)
const clock = (s) => { s = Math.floor(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(s % 60).padStart(2, "0"); };
const recSeconds = () => rec ? rec.elapsed + (rec.paused ? 0 : (Date.now() - rec.since) / 1000) : 0;

function recordingFile(chunks, mime, started) {
  const type = (mime || (chunks[0] && chunks[0].type) || "audio/webm").split(";")[0];
  const ext = type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm";
  const d = started ? new Date(started) : new Date();
  const when = d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) + " " +
    d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }).replace(":", ".");
  return new File(chunks, `Shiur recording, ${when}.${ext}`, { type });
}

// Put a recording where a chosen file goes, with a link to keep a copy, then transcribe.
function useRecording(file, seconds) {
  pickedFile = file;
  pickedIsRecording = true;
  fileInput.value = "";
  urlInput.value = "";
  if (localAudio) URL.revokeObjectURL(localAudio);
  localAudio = URL.createObjectURL(file);
  const box = $("fileName");
  box.textContent = `${file.name.replace(/\.[a-z0-9]+$/i, "")}${seconds ? " (" + clock(seconds) + ")" : ""} · `;
  const a = el("a", "", "Download the recording");
  a.href = localAudio;
  a.download = file.name;
  box.appendChild(a);
  $("recRecover").hidden = true;
  run();
}

async function startRecording() {
  if (busy || rec) return;
  setError("");
  // only one recording is kept on the device: an untranscribed one is replaced only if you say so
  if ((!$("recRecover").hidden || pickedIsRecording) &&
      !(await areYouSure("Start a new recording?", "The earlier recording hasn't been transcribed yet. Starting a new one discards it (download it first if you want to keep it).", "Start new recording"))) return;
  // a new recording replaces whatever file or recording was chosen before
  pickedFile = null; pickedIsRecording = false; fileInput.value = ""; $("fileName").textContent = "";
  $("recRecover").hidden = true;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
    return setError("This browser can't record audio. Record with your phone's voice recorder and use “choose an audio file” instead.");
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true } });
  } catch (e) {
    return setError(e && e.name === "NotAllowedError"
      ? "The microphone was not allowed. Allow the microphone for this site (in the address bar or Settings) and press Record again."
      : "Couldn't open the microphone: " + ((e && e.message) || e));
  }
  const mime = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg;codecs=opus"].find((m) => MediaRecorder.isTypeSupported(m)) || "";
  let mr;
  try { mr = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 48000 } : undefined); }
  catch { mr = new MediaRecorder(stream); }
  const started = new Date().toISOString();
  try { await recClear(); await recSaveMeta({ mime: mr.mimeType || mime, started, seconds: 0 }); } catch {}
  rec = { mr, stream, chunks: [], elapsed: 0, since: Date.now(), paused: false, started, mime: mr.mimeType || mime };
  mr.ondataavailable = (e) => {
    if (!e.data || !e.data.size) return;
    rec.chunks.push(e.data);
    recSaveChunk(e.data).catch(() => {});
    recSaveMeta({ mime: rec.mime, started, seconds: Math.round(recSeconds()) }).catch(() => {});
  };
  mr.onstop = finishRecording;
  mr.start(5000);

  // screen stays on (asked again whenever the page comes back into view)
  rec.wake = async () => { try { if (rec && navigator.wakeLock && document.visibilityState === "visible") rec.lock = await navigator.wakeLock.request("screen"); } catch {} };
  rec.wake();
  document.addEventListener("visibilitychange", rec.wake);

  // a small sound-level bar, so you can see it is hearing the speaker
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const an = ctx.createAnalyser();
    an.fftSize = 512;
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Uint8Array(an.fftSize);
    rec.ctx = ctx;
    rec.meter = setInterval(() => {
      an.getByteTimeDomainData(buf);
      let peak = 0;
      for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
      $("recLevel").style.width = rec && rec.paused ? "0" : Math.min(100, Math.round(peak / 128 * 160)) + "%";
    }, 120);
  } catch {}
  rec.tick = setInterval(() => { $("recTime").textContent = clock(recSeconds()); }, 500);

  $("recTime").textContent = "0:00";
  $("recState").textContent = "Recording";
  $("recPause").textContent = "Pause";
  $("recorder").classList.remove("paused");
  $("recorder").hidden = $("recNote").hidden = false;
  $("recBtn").disabled = goBtn.disabled = true;
}

function stopRecording() {
  if (!rec) return;
  $("recStop").disabled = true;
  $("recState").textContent = "Finishing…";
  if (rec.mr.state !== "inactive") rec.mr.stop(); else finishRecording();
}

function finishRecording() {
  if (!rec) return;
  const r = rec;
  const seconds = recSeconds();
  rec = null;
  clearInterval(r.tick); clearInterval(r.meter);
  r.stream.getTracks().forEach((t) => t.stop());
  if (r.ctx) r.ctx.close().catch(() => {});
  if (r.lock) r.lock.release().catch(() => {});
  document.removeEventListener("visibilitychange", r.wake);
  $("recorder").hidden = $("recNote").hidden = true;
  $("recBtn").disabled = goBtn.disabled = false;
  $("recStop").disabled = false;
  if (!r.chunks.length) return setError("Nothing was recorded. Check that the microphone works and try again.");
  useRecording(recordingFile(r.chunks, r.mime, r.started), seconds);
}

$("recBtn").addEventListener("click", startRecording);
$("recStop").addEventListener("click", stopRecording);
$("recPause").addEventListener("click", () => {
  if (!rec) return;
  if (rec.paused) {
    rec.mr.resume(); rec.since = Date.now(); rec.paused = false;
  } else {
    rec.mr.pause(); rec.elapsed += (Date.now() - rec.since) / 1000; rec.paused = true;
  }
  $("recPause").textContent = rec.paused ? "Resume" : "Pause";
  $("recState").textContent = rec.paused ? "Paused" : "Recording";
  $("recorder").classList.toggle("paused", rec.paused);
});
// leaving the page mid-recording asks first (the audio so far is kept either way)
window.addEventListener("beforeunload", (e) => { if (rec) { e.preventDefault(); e.returnValue = ""; } });

// A recording left from an earlier visit (reload, crash, battery) is offered back.
async function checkLeftoverRecording() {
  let saved;
  try { saved = await recLoad(); } catch { return; }
  if (!saved || !saved.chunks || !saved.chunks.length || rec) return;
  const m = saved.meta || {};
  const when = m.started ? new Date(m.started).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "earlier";
  $("recRecoverText").textContent = `A recording from ${when}${m.seconds ? " (about " + clock(m.seconds) + ")" : ""} was kept on this device but not transcribed yet.`;
  $("recRecover").hidden = false;
  $("recUse").onclick = () => useRecording(recordingFile(saved.chunks, m.mime, m.started), m.seconds);
  $("recDiscard").onclick = async () => {
    if (!(await areYouSure("Discard this recording?", "It hasn't been transcribed, and it can't be brought back.", "Discard recording"))) return;
    await recClear().catch(() => {});
    $("recRecover").hidden = true;
  };
}
checkLeftoverRecording();

async function run() {
  const url = urlInput.value.trim();
  if (busy || (!url && !pickedFile)) return;
  if (url && !/^https?:\/\//i.test(url)) return setError("The link must start with http:// or https://");
  const want = await chooseExtras();
  if (!want) return;
  setError("");
  busy = true;
  goBtn.disabled = true;
  const model = $("model").value;
  const notes = $("notes").value.trim();
  const refs = $("sources").value.trim();
  const script = $("scriptStyle").value;
  const folderId = $("saveFolder").value || "";

  try {
    let sources = { text: "", found: [] };
    if (refs) {
      setStatus("Fetching source text from Sefaria…");
      sources = await fetchSources(refs);
    }

    let bytes, sourceLabel, title, audioSrc, audioUrl = "", speaker = "", image = "";
    if (pickedFile) {
      setStatus("Reading file…");
      bytes = await pickedFile.arrayBuffer();
      sourceLabel = "";
      title = titleFrom(pickedFile.name);
      audioSrc = localAudio;
    } else {
      // A page link from a Torah website (YUTorah, TorahAnytime, OU...) is turned
      // into its audio file first; a direct audio link comes back unchanged.
      setStatus("Finding the audio…");
      const found = await resolveLink(url);
      audioUrl = found.download_url;
      setStatus(found.site ? `Downloading audio from ${found.site}…` : "Downloading audio…");
      const r = await fetch("/api/audio?url=" + encodeURIComponent(audioUrl));
      if (!r.ok) {
        let msg = `Could not download audio (${r.status})`;
        try { msg = (await r.json()).detail || msg; } catch {}
        throw new Error(msg);
      }
      bytes = await r.arrayBuffer();
      sourceLabel = url;
      title = found.title || titleFrom(audioUrl);
      speaker = found.speaker || "";
      image = found.image || "";
      audioSrc = audioUrl;
    }

    setStatus("Decoding audio…");
    let audio;
    try { audio = await decodeToMono(bytes); }
    catch (e) {
      console.error("decode failed", e);
      throw new Error(`This browser could not decode that audio file (${(e && (e.message || e.name)) || e}). Try an mp3 or m4a.`);
    }
    bytes = null;
    const duration = audio.length / SAMPLE_RATE;
    if (duration < 1) throw new Error("The audio is empty.");

    const opus = await opusSupported();
    // 20-minute parts halve the request count (the Gemini free tier is counted in
    // requests per day). WAV is ~4x bigger, so it has to stay in 4-minute parts.
    const spans = splitPoints(audio, opus ? 1200 : 240);
    const prompt = buildPrompt(script, sources.text, notes);
    const results = new Array(spans.length);
    let done = 0, next = 0;
    const show = () => setStatus(`Transcribing — ${done} of ${spans.length} part${spans.length > 1 ? "s" : ""} done…`);
    show();

    async function worker() {
      while (next < spans.length) {
        const i = next++;
        const [a, b] = spans[i];
        const piece = audio.subarray(a, b);
        const blob = opus ? await encodeOpusOgg(piece) : encodeWav(piece);
        results[i] = await transcribeChunk(blob, prompt, model, a / SAMPLE_RATE, (b - a) / SAMPLE_RATE);
        done++;
        show();
      }
    }
    await Promise.all(Array.from({ length: Math.min(PARALLEL, spans.length) }, worker));

    const segments = results.flat();
    segments.forEach((s, i) => { s.end = i + 1 < segments.length ? segments[i + 1].start : Math.round(duration * 100) / 100; });
    const text = segments.map((s) => (s.speaker ? s.speaker + ": " : "") + s.text).join("\n\n");

    const t = {
      title, source_url: sourceLabel, audio_url: audioUrl, model: model === "pro" ? "Gemini Pro" : "Gemini Flash",
      duration: Math.round(duration * 100) / 100, sources: sources.found, notes, segments, text,
      saved_at: new Date().toISOString(), speaker, image,
    };
    setStatus("Saving…");
    try {
      const q = new URLSearchParams({ title, source: sourceLabel, duration: String(t.duration), folder: folderId, speaker, image });
      const r = await api("/api/transcripts?" + q, { method: "POST", body: JSON.stringify(t) });
      t.id = r.id;
      if (pickedIsRecording) { recClear().catch(() => {}); pickedIsRecording = false; }
    } catch {
      setError("Transcribed, but could not save it to the library.");
    }
    t.folder_id = folderId || null;
    t.audio = audioSrc;
    t.summary = null;
    t.mekorot = null;
    t.talmid = null;
    lib = null;
    current = t;
    location.hash = "#s/" + (t.id || "local");
    if (want.summary) runAnalysis(t, model, false, { chart: want.chart });
    else if (want.chart) runChart(t);
    if (want.talmid) runTalmid(t, model);
  } catch (err) {
    setError(err.message || String(err));
  } finally {
    busy = false;
    goBtn.disabled = false;
    setStatus("");
  }
}

// the home page's folder list: the same tree as the transcriber's home page
// the Folders list beside the סוגיות index (sugyos.js)
async function renderSgFolders() {
  try { if (!lib) await loadLib(); } catch {}
  renderFolderTree($("sgFolderList"), null);
}

async function renderHomeFolders() {
  try { if (!lib) await loadLib(); } catch {}
  renderFolderTree($("homeFolderList"), null, true);
}

async function loadRecent() {
  try {
    if (!lib) await loadLib(); else freshenLib();
    const box = $("recentList");
    box.innerHTML = "";
    $("recentBlock").hidden = !lib.length;
    for (const it of lib.slice(0, 5)) box.appendChild(itemRow(it, { select: false }));
  } catch { $("recentBlock").hidden = true; }
  renderFolderTree($("homeFolderList"), null, true);
}

// ------------------------------------------------- summary + מראה מקומות

// One Gemini request writes both; with keepSummary an existing summary stays.
// opts.chart === false: without the flow chart (it was not asked for)
async function runAnalysis(t, model, keepSummary = false, opts = {}) {
  if (t.analyzing) return;
  t.analyzing = true;
  t.analysisError = "";
  if (current === t) renderPanels();
  try {
    const res = await analyze(t.segments, model || $("model").value, opts);
    if (!(keepSummary && t.summary)) t.summary = res.summary;
    if (res.chart) t.chart = res.chart;
    // each source is looked up on Sefaria, so only real refs get a link
    t.linking = true;
    if (current === t) renderPanels();
    t.mekorot = await linkSources(res.sources);
    t.linking = false;
    if (t.id) {
      const puts = [fetch(`/api/transcripts/${t.id}/sources`, { method: "PUT", body: JSON.stringify(t.mekorot) })];
      if (res.chart) puts.push(fetch(`/api/transcripts/${t.id}/chart`, { method: "PUT", body: JSON.stringify(res.chart) }));
      if (!(keepSummary && t.summary !== res.summary)) {
        puts.push(fetch(`/api/transcripts/${t.id}/summary`, { method: "PUT", body: t.summary }));
      }
      await Promise.all(puts);
      lib = null;
    }
  } catch (err) {
    t.analysisError = err.message || String(err);
  } finally {
    t.analyzing = false;
    t.linking = false;
    if (current === t) {
      renderPanels();
      if (!t.analysisError) {
        const n = (t.mekorot || []).length;
        toast(`${keepSummary ? "Found" : "Summary written ·"} ${n} source${n === 1 ? "" : "s"} for מראה מקומות`);
      }
    }
  }
}

// A flow chart for a shiur summarized before charts existed (one Gemini request).
async function runChart(t) {
  if (t.charting || t.analyzing) return;
  t.charting = true; t.chartError = "";
  if (current === t) renderPanels();
  try {
    t.chart = await makeChart(t.segments, $("model").value);
    if (t.id) await fetch(`/api/transcripts/${t.id}/chart`, { method: "PUT", body: JSON.stringify(t.chart) });
  } catch (err) {
    t.chartError = err.message || String(err);
  } finally {
    t.charting = false;
    if (current === t) renderPanels();
  }
}

// תלמיד מובהק: a student's notes on the shiur (one Gemini request of its own).
async function runTalmid(t, model) {
  if (t.writingNotes) return;
  t.writingNotes = true; t.talmidError = "";
  if (current === t) renderPanels();
  try {
    t.talmid = await writeTalmid(t.segments, model || $("model").value, { speaker: t.speaker });
    if (t.id) await fetch(`/api/transcripts/${t.id}/talmid`, { method: "PUT", body: t.talmid });
  } catch (err) {
    t.talmidError = err.message || String(err);
  } finally {
    t.writingNotes = false;
    if (current === t) {
      renderPanels();
      if (!t.talmidError) toast("תלמיד מובהק notes written");
    }
  }
}

// Source lists saved before the Sefaria check get checked once, then saved again.
async function checkLinks(t) {
  if (t.linking || !t.mekorot || !t.mekorot.some((m) => !m.checked)) return;
  t.linking = true;
  if (current === t) renderPanels();
  try {
    await linkSources(t.mekorot);
    if (t.id) {
      await fetch(`/api/transcripts/${t.id}/sources`, { method: "PUT", body: JSON.stringify(t.mekorot) });
      lib = null;
    }
  } finally {
    t.linking = false;
    if (current === t) renderPanels();
  }
}

// ---------------------------------------------------------------- one shiur

const player = $("player");
let activeTab = "transcript";
let textLang = localStorage.getItem("textLang") || "he"; // Sefaria text: he | en | both

// at: seconds to start from (a time clicked in the Library's flow charts)
async function showShiur(id, at = null) {
  $("view-shiur").hidden = false;
  if (!(current && (current.id === id || (id === "local" && !current.id)))) {
    $("shiurTitle").textContent = "Loading…";
    $("shiurMeta").textContent = "";
    $("segments").innerHTML = "";
    try {
      const [data, extra] = await Promise.all([api("/api/transcripts/" + id), api(`/api/transcripts/${id}/extra`)]);
      current = {
        ...data, id, title: extra.title || data.title, folder_id: extra.folder_id,
        summary: extra.summary, mekorot: parseSources(extra.sources), chart: parseChart(extra.chart), talmid: extra.talmid || null,
        speaker: extra.speaker || data.speaker || "", image: extra.image ?? data.image ?? null,
        page_url: extra.source_url || data.source_url || "",
        // older transcripts only have source_url, which was always the audio itself
        audio: data.audio_url || data.source_url || null,
      };
      transcriptCache.set(id, current.segments);
    } catch (err) {
      $("shiurTitle").textContent = "";
      return setError("Could not load that shiur: " + err.message);
    }
  }
  renderShiur();
  window.scrollTo({ top: 0 });
  if (at != null && !isNaN(at)) {
    if (current.audio) { player.currentTime = at; player.play().catch(() => {}); }
    jumpTo(at);
  }
  findPicture(current);
}

// Shiurim saved before pictures were kept: look up the lecturer's photo once, from the
// shiur page link (no Gemini involved), and remember it ("" = looked, none found).
async function findPicture(t) {
  if (!t.id || t.image != null || !/^https?:\/\//i.test(t.page_url || "")) return;
  if (/\.(mp3|m4a|mp4|aac|ogg|opus|wav|flac|webm)(?:$|[?#])/i.test(t.page_url)) { t.image = ""; return; }
  let found = {};
  try { found = await resolveLink(t.page_url); } catch { return; }
  t.image = found.image || "";
  if (!t.speaker && found.speaker) t.speaker = found.speaker;
  api("/api/transcripts/" + t.id, sendJson("PATCH", { image: t.image, speaker: found.speaker || "" })).catch(() => {});
  if (lib) { const it = lib.find((x) => x.id === t.id); if (it) { it.image = t.image; it.speaker = t.speaker; } }
  if (current === t) renderShiur();
}

function renderShiur() {
  const t = current;
  $("shiurTitle").textContent = t.title || "Shiur";
  const pic = $("shiurPic");
  if (t.image) { if (pic.getAttribute("src") !== t.image) pic.src = t.image; pic.alt = t.speaker || ""; pic.hidden = false; }
  else { pic.removeAttribute("src"); pic.hidden = true; }
  pic.onerror = () => { pic.hidden = true; };
  const bits = [t.speaker, "Duration " + formatTs(t.duration)];
  if (t.sources && t.sources.length) bits.push("Spelling from: " + t.sources.join(", "));
  $("shiurMeta").textContent = bits.filter(Boolean).join(" · ");
  fillFolderSelect($("shiurFolder"), t.folder_id || "", "Not in a folder");
  $("shiurFolder").disabled = $("renameBtn").disabled = $("shiurDelete").disabled = !t.id;

  if (t.audio) {
    if (player.getAttribute("src") !== t.audio) player.src = t.audio;
    $("playerPanel").hidden = false;
    $("noAudioNote").hidden = true;
    let pl = $("pageLink");
    if (!pl) { pl = el("a", "pagelink", "YUTorah ↗"); pl.id = "pageLink"; pl.target = "_blank"; pl.rel = "noopener"; $("playerPanel").appendChild(pl); }
    pl.hidden = !t.page_url; if (t.page_url) pl.href = t.page_url;
  } else {
    player.removeAttribute("src");
    $("playerPanel").hidden = true;
    $("noAudioNote").hidden = false;
  }

  const box = $("segments");
  box.innerHTML = "";
  t.segments.forEach((seg) => {
    const row = el("div", "para");
    const ts = el("span", "para-ts", formatTs(seg.start));
    const body = el("span", "para-text");
    body.dir = "auto";
    if (seg.speaker) body.appendChild(el("span", "speaker", seg.speaker + ":"));
    appendMixed(body, seg.text);
    row.append(ts, body);
    row.addEventListener("click", () => playAt(seg.start));
    box.appendChild(row);
  });
  renderPanels();
  setTab(activeTab);
  renderNeighbors(t);
  checkLinks(t);
  syncAsk(true);
}

// Previous / next shiur: the shiurim of the same folder, in the Library's order (by number).
async function renderNeighbors(t) {
  const boxes = [$("shiurNavTop"), $("shiurNavBottom")];
  boxes.forEach((b) => { b.hidden = true; b.innerHTML = ""; });
  if (!t.id) return;
  try { if (!lib) await loadLib(); } catch { return; }
  if (current !== t) return;
  const here = lib.find((x) => x.id === t.id);
  const folder = here ? here.folder_id : t.folder_id;
  const list = lib.filter((x) => x.folder_id === folder);
  const i = list.findIndex((x) => x.id === t.id);
  if (i < 0) return;
  const prev = list[i - 1], next = list[i + 1];
  if (!prev && !next) return;
  for (const box of boxes) {
    const link = (it, cls, arrow, label) => {
      if (!it) { box.appendChild(el("span", "nav-gap")); return; }
      const a = el("a", "nav-link " + cls);
      a.href = "#s/" + it.id;
      a.title = label + ": " + it.title;
      const small = el("span", "nav-what", (cls === "prev" ? arrow + " " : "") + label + (cls === "next" ? " " + arrow : ""));
      const name = el("span", "nav-title", it.title);
      a.append(small, name);
      box.appendChild(a);
    };
    link(prev, "prev", "←", "Previous shiur");
    link(next, "next", "→", "Next shiur");
    box.hidden = false;
  }
}

// From the Ask sidebar: show that moment in the transcript and play the audio from there.
function jumpTo(sec) {
  if (!current) return;
  setTab("transcript");
  const segs = current.segments, rows = $("segments").children;
  let n = 0;
  for (let i = 0; i < segs.length && segs[i].start <= sec + 0.5; i++) n = i;
  const row = rows[n];
  if (row) {
    row.scrollIntoView({ behavior: "smooth", block: "center" });
    row.classList.remove("flash"); void row.offsetWidth; row.classList.add("flash");
  }
  playAt(sec);
}
initAsk({ getShiur: () => current, jumpTo });
initRoutine({
  fillFolders: (sel) => fillFolderSelect(sel, sel.value || $("saveFolder").value || "", "Not in a folder"),
  toast,
  onDone: () => { lib = null; loadRecent(); },
});

function playAt(sec) {
  if (!player.getAttribute("src")) return;
  player.currentTime = sec;
  player.play();
}
player.addEventListener("timeupdate", () => {
  if (!current || $("view-shiur").hidden) return;
  const rows = $("segments").children, segs = current.segments, t = player.currentTime;
  let n = -1;
  for (let i = 0; i < segs.length && segs[i].start <= t; i++) n = i;
  for (let i = 0; i < rows.length; i++) rows[i].classList.toggle("now", i === n);
});

function setTab(name) {
  activeTab = name;
  if (name === "chart") requestAnimationFrame(drawChart);
  document.querySelectorAll(".subtabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === name));
  document.querySelectorAll(".tabpanel").forEach((p) => (p.hidden = p.dataset.panel !== name));
}
document.querySelectorAll(".subtabs button").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));

function pendingBox(text) {
  const d = el("div", "pending");
  d.append(el("div", "spinner"), el("span", "", text));
  return d;
}
function makeBox(text) {
  const d = el("div", "makebox");
  d.appendChild(el("div", "", text.replace(/ yet\.$/, " yet — coming soon.")));
  return d;
}

// A summary as collapsible sections (bold headers) holding collapsible points (bold
// titles). Everything starts closed; with a search, the parts holding a hit open.
function summaryView(text, q = "") {
  const box = el("div", "sumview");
  box.dir = "auto";
  const addParas = (parent, paras) => {
    for (const p of paras) {
      const d = el("p", "sum-p");
      appendMarked(d, p, q);
      parent.appendChild(d);
    }
  };
  for (const sec of parseSummary(text)) {
    const d = el("details", "sum-sec");
    const head = el("summary");
    const h = el("b");
    appendMixed(h, sec.title);
    head.appendChild(h);
    if (sec.items.length) head.appendChild(el("span", "sum-n", String(sec.items.length)));
    d.appendChild(head);
    const inner = el("div", "sum-inner");
    addParas(inner, sec.paras);
    for (const it of sec.items) {
      const di = el("details", "sum-item");
      const hs = el("summary");
      const b = el("b");
      appendMixed(b, it.title);
      hs.appendChild(b);
      di.appendChild(hs);
      const body = el("div", "sum-body");
      addParas(body, it.paras);
      di.appendChild(body);
      inner.appendChild(di);
    }
    d.appendChild(inner);
    box.appendChild(d);
  }
  if (q) box.querySelectorAll("mark").forEach((m) => {
    for (let p = m.parentElement; p && p !== box; p = p.parentElement) if (p.tagName === "DETAILS") p.open = true;
  });
  return box;
}

// "Expand all" / "Collapse all" for every summary inside root
function expandButtons(root) {
  const mk = (label, open) => {
    const b = el("button", "btn ghost small", label);
    b.addEventListener("click", () => root.querySelectorAll("details.sum-sec, details.sum-item").forEach((d) => (d.open = open)));
    return b;
  };
  return [mk("Expand all", true), " ", mk("Collapse all", false)];
}

// The chart is laid out from the boxes' real sizes, so it is drawn when its tab shows.
function drawChart() {
  if (!current || !current.chart) return;
  current.chart.charts.forEach((c, i) => {
    if (c.kind === "card") return;   // cards are plain HTML, drawn with the panel
    const box = $("chartStage" + i);
    if (!box || box.offsetParent === null) return;
    renderChart(box, c, {
      hasAudio: !!current.audio,
      onNode: (n) => (current.audio ? playAt(n.time) : jumpTo(n.time)),
    });
  });
}
let chartResize = 0;
window.addEventListener("resize", () => {
  clearTimeout(chartResize);
  chartResize = setTimeout(() => { if (activeTab === "chart") drawChart(); }, 150);
});

function renderChartPanel(t) {
  const area = $("chartArea");
  area.innerHTML = "";
  if (t.chartError) area.appendChild(el("div", "banner error", t.chartError));
  if (t.chart) {
    const tools = el("div", "panel-tools");
    const charts = t.chart.charts;
    const flows = charts.filter((c) => c.kind !== "card");
    tools.appendChild(flows.length ? legend(flows) : el("span", "muted small",
      charts.length > 1 ? `The shiur's ${charts.length} key questions.` : "The shiur's key question."));
    const redo = el("button", "btn ghost small", t.charting ? "Redrawing…" : "Redraw");
    redo.hidden = true;
    redo.disabled = !!(t.charting || t.analyzing);
    redo.addEventListener("click", () => {
      if (confirm("Make a new visual summary? (uses one Gemini request)")) runChart(t);
    });
    tools.appendChild(redo);
    area.appendChild(tools);
    const onTime = (sec) => (t.audio ? playAt(sec) : jumpTo(sec));
    charts.forEach((c, i) => {
      if (c.kind === "card") {
        // the first card starts open; with only a couple, all do
        area.appendChild(renderCard(c, i + 1, { onTime, hasAudio: !!t.audio, open: i === 0 || charts.length <= 2 }));
        return;
      }
      // with several topics, each chart has its title above it
      if (charts.length > 1 || c.title) {
        const h = el("h3", "fc-title");
        if (charts.length > 1) h.appendChild(el("span", "fc-num", String(i + 1)));
        const name = el("span");
        name.dir = isRtl(c.title || "") ? "rtl" : "ltr";
        appendMixed(name, c.title || "Topic " + (i + 1));
        h.appendChild(name);
        area.appendChild(h);
      }
      const stage = el("div", "fc-wrap");
      stage.id = "chartStage" + i;
      area.appendChild(stage);
    });
    area.append(
      el("p", "muted small fc-hint", (flows.length ? "Click a box or a time" : "Click a time") +
        (t.audio ? " to hear that part of the shiur." : " to see it in the transcript.")));
    if (activeTab === "chart") requestAnimationFrame(drawChart);
  } else if (t.analyzing || t.charting) {
    area.appendChild(pendingBox("Drawing the flow charts…"));
  } else if (t.summary) {
    area.appendChild(makeBox("This shiur was summarized before flow charts existed.", "Make the flow chart", () => runChart(t)));
  } else {
    area.appendChild(makeBox("No summary yet.", "Write summary, מראה מקומות & flow chart", () => runAnalysis(t)));
  }
}

// The Essay tab: the shiur written up as a journal article, when there is one.
function renderEssayPanel(t) {
  const area = $("essayArea"), tab = document.querySelector('.subtabs [data-tab="essay"]');
  area.innerHTML = "";
  tab.hidden = true;
  loadEssay(t.id).then((md) => {
    if (current !== t) return;
    area.innerHTML = "";
    if (!md) { tab.hidden = true; if (activeTab === "essay") setTab("transcript"); return; }
    tab.hidden = false;
    const tools = el("div", "panel-tools");
    tools.appendChild(el("span", "muted small", "The shiur written up as an article, from the recording and the notes. Written by Claude (AI) in Rabbi Rosensweig's style; not written or reviewed by him."));
    const copy = el("button", "btn ghost small", "Copy");
    copy.addEventListener("click", async () => { await navigator.clipboard.writeText(essayPlain(md)); toast("Essay copied"); });
    tools.appendChild(copy);
    area.append(tools, essayView(md));
  });
}

function renderTalmidPanel(t) {
  const area = $("talmidArea");
  area.innerHTML = "";
  if (t.talmidError) area.appendChild(el("div", "banner error", t.talmidError));
  if (t.talmid) {
    const tools = el("div", "panel-tools");
    tools.appendChild(el("span", "muted small", "A student's notes, in the order of the shiur. Click a time " +
      (t.audio ? "to hear that part." : "to see it in the transcript.")));
    const right = el("span");
    const copy = el("button", "btn ghost small", "Copy");
    copy.addEventListener("click", async () => { await navigator.clipboard.writeText(talmidPlain(t.talmid)); toast("Notes copied"); });
    const redo = el("button", "btn ghost small", t.writingNotes ? "Rewriting…" : "Rewrite");
    redo.hidden = true;
    redo.disabled = !!t.writingNotes;
    redo.addEventListener("click", () => {
      if (confirm("Write new תלמיד מובהק notes? (uses one Gemini request)")) runTalmid(t);
    });
    right.append(copy, " ", redo);
    tools.appendChild(right);
    area.appendChild(tools);
    const box = el("div", "talmid");
    box.dir = isRtl(t.talmid) ? "rtl" : "ltr";
    const timeBtn = (sec) => {
      const b = el("button", "timebtn", formatTs(sec));
      b.title = t.audio ? "Play from here" : "Show in the transcript";
      b.addEventListener("click", () => (t.audio ? playAt(sec) : jumpTo(sec)));
      return b;
    };
    for (const sec of parseTalmidText(t.talmid)) {
      const d = el("section", "tm-sec");
      if (sec.title) {
        const h = el("h3");
        if (sec.time != null) h.appendChild(timeBtn(sec.time));
        const name = el("span");
        appendMixed(name, sec.title);
        h.appendChild(name);
        d.appendChild(h);
      }
      const ul = el("ul");
      for (const p of sec.points) {
        const li = el("li");
        if (p.time != null) li.appendChild(timeBtn(p.time));
        appendMixed(li, p.text);
        ul.appendChild(li);
      }
      d.appendChild(ul);
      box.appendChild(d);
    }
    area.appendChild(box);
  } else if (t.writingNotes) {
    area.appendChild(pendingBox("Writing the תלמיד מובהק notes (a minute or two)…"));
  } else {
    area.appendChild(makeBox("No תלמיד מובהק notes yet: a student's notes that follow the shiur step by step.",
      "Write the תלמיד מובהק notes", () => runTalmid(t)));
  }
}

function renderPanels() {
  const t = current;
  renderChartPanel(t);
  renderTalmidPanel(t);
  renderEssayPanel(t);
  const sum = $("summaryArea"), src = $("sourcesArea");
  sum.innerHTML = ""; src.innerHTML = "";
  $("srcCount").textContent = t.mekorot && t.mekorot.length ? t.mekorot.length : "";
  const working = "Writing the summary, flow chart and מראה מקומות (about a minute)…";
  if (t.analysisError) {
    const e = el("div", "banner error", t.analysisError);
    sum.appendChild(e.cloneNode(true)); src.appendChild(e);
  }

  // Summary
  if (t.summary) {
    const tools = el("div", "panel-tools");
    tools.appendChild(el("span", "muted small", "Written by Gemini from the transcript."));
    const right = el("span");
    const copy = el("button", "btn ghost small", "Copy");
    copy.addEventListener("click", async () => { await navigator.clipboard.writeText(summaryPlain(t.summary)); toast("Summary copied"); });
    const redo = el("button", "btn ghost small", t.analyzing ? "Rewriting…" : "Rewrite");
    redo.hidden = true;
    redo.disabled = !!t.analyzing;
    redo.addEventListener("click", () => {
      if (confirm("Write a new summary, source list and flow chart? (uses one Gemini request)")) runAnalysis(t);
    });
    const body = summaryView(t.summary);
    right.append(...expandButtons(body), " ", copy, " ", redo);
    tools.appendChild(right);
    sum.append(tools, body);
  } else if (t.analyzing) sum.appendChild(pendingBox(working));
  else sum.appendChild(makeBox("No summary yet.", "Write summary, מראה מקומות & flow chart", () => runAnalysis(t)));

  // מראה מקומות
  if (t.mekorot && t.mekorot.length) {
    const tools = el("div", "panel-tools");
    tools.appendChild(el("span", "muted small", t.linking
      ? "Looking the sources up on Sefaria…"
      : "Sources cited in the shiur, in order. Linked ones open in Sefaria; click a time to hear it."));
    const copy = el("button", "btn ghost small", "Copy list");
    copy.addEventListener("click", async () => {
      await navigator.clipboard.writeText(t.mekorot.map((m, i) => `${i + 1}. ${m.cited}${m.ref ? " (" + m.ref + ")" : ""}`).join("\n"));
      toast("List copied");
    });
    // which language of the Sefaria text to show (remembered on this device)
    const langSeg = el("div", "seg seg-sm");
    langSeg.setAttribute("role", "group");
    langSeg.setAttribute("aria-label", "Text language");
    for (const [v, label] of [["he", "עברית"], ["en", "English"], ["both", "Both"]]) {
      const b = el("button", textLang === v ? "on" : "", label);
      b.title = "Show the Sefaria text in " + (v === "both" ? "Hebrew and English" : label);
      b.addEventListener("click", () => {
        textLang = v;
        localStorage.setItem("textLang", v);
        langSeg.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
        src.dataset.lang = v;
      });
      langSeg.appendChild(b);
    }
    src.dataset.lang = textLang;
    const right = el("span", "tools-right");
    right.append(el("span", "muted small", "Text:"), langSeg, copy);
    tools.appendChild(right);
    const ol = el("ol", "mekorot");
    t.mekorot.forEach((m, i) => {
      const li = el("li");
      const row = el("div", "makor");
      li.appendChild(row);
      row.appendChild(el("span", "makor-n", String(i + 1)));
      // the Hebrew citation itself opens the source in Sefaria (no separate English ref)
      const linked = m.ref && m.checked;
      const cited = el(linked ? "a" : "div", "makor-cited", m.cited);
      cited.lang = "he";
      if (linked) {
        cited.href = sefariaUrl(m.ref); cited.target = "_blank"; cited.rel = "noopener";
        cited.title = "Open in Sefaria: " + m.ref;
      }
      row.appendChild(cited);
      const timeCell = el("span", "makor-time");
      if (m.time != null && t.audio) {
        const tb = el("button", "timebtn", "▶ " + formatTs(m.time));
        tb.addEventListener("click", () => playAt(m.time));
        timeCell.appendChild(tb);
      } else if (m.time != null) timeCell.appendChild(el("span", "muted small", formatTs(m.time)));
      // the text itself, from Sefaria, opened under the row (fetched the first time only)
      if (m.ref && m.checked) {
        const tb = el("button", "textbtn", "Text ▾");
        tb.title = "Show the text from Sefaria";
        const box = el("div", "makor-text");
        box.hidden = true;
        tb.addEventListener("click", async () => {
          box.hidden = !box.hidden;
          tb.textContent = box.hidden ? "Text ▾" : "Text ▴";
          if (box.hidden || box.dataset.loaded) return;
          box.dataset.loaded = "1";
          box.appendChild(pendingBox("Loading from Sefaria…"));
          showSefariaText(box, m.ref);
        });
        timeCell.prepend(tb);
        li.appendChild(box);
      }
      row.appendChild(timeCell);
      const sub = el("div", "makor-sub");
      if (!linked && m.checked) {
        // Sefaria couldn't match it exactly: offer its search instead
        const a = el("a", "searchlink", "Search Sefaria ↗");
        a.href = "https://www.sefaria.org/search?q=" + encodeURIComponent(m.cited.replace(/\s+ד["״]ה.*$/, ""));
        a.target = "_blank"; a.rel = "noopener";
        sub.appendChild(a);
      }
      if (m.note) sub.appendChild(el("span", "", m.note));
      row.appendChild(sub);
      ol.appendChild(li);
    });
    src.append(tools, ol);
  } else if (t.analyzing) src.appendChild(pendingBox(t.linking ? "Looking the sources up on Sefaria…" : working));
  else if (t.mekorot) src.appendChild(el("div", "makebox", "No sources were cited in this shiur."));
  else src.appendChild(makeBox("The sources haven't been listed yet.", "Find מראה מקומות", () => runAnalysis(t, null, true)));
}

// Hebrew segments, each followed by its English where Sefaria has one.
async function showSefariaText(box, ref) {
  try {
    const t = await sefariaText(ref);
    box.innerHTML = "";
    if (!t.he.length && !t.en.length) throw new Error("Sefaria has no text for this reference.");
    const n = Math.max(t.he.length, t.en.length);
    for (let i = 0; i < n; i++) {
      const seg = el("div", "stx-seg");
      if (t.he[i]) { const h = el("p", "stx-he", t.he[i]); h.lang = "he"; h.dir = "rtl"; seg.appendChild(h); }
      if (t.en[i]) { const e = el("p", "stx-en", t.en[i]); e.dir = "auto"; seg.appendChild(e); }
      if (!t.he[i]) seg.classList.add("no-he");
      if (!t.en[i]) seg.classList.add("no-en");
      box.appendChild(seg);
    }
    const foot = el("div", "stx-foot");
    if (t.more) foot.appendChild(el("span", "", `Showing the first ${t.he.length || t.en.length} parts. `));
    const a = el("a", "", "Open in Sefaria ↗");
    a.href = sefariaUrl(ref); a.target = "_blank"; a.rel = "noopener";
    foot.appendChild(a);
    foot.appendChild(el("span", "", " · Text: " + [t.heVersion, t.enVersion].filter(Boolean).join(" / ")));
    box.appendChild(foot);
  } catch (e) {
    box.innerHTML = "";
    box.appendChild(el("div", "muted small", "Couldn't load the text: " + (e.message || e)));
    delete box.dataset.loaded;
  }
}

$("copyTranscript").addEventListener("click", async () => {
  if (!current) return;
  await navigator.clipboard.writeText(current.text || current.segments.map((s) => s.text).join("\n\n"));
  toast("Transcript copied");
});
$("renameBtn").addEventListener("click", async () => {
  if (!current || !current.id) return;
  const name = (prompt("Rename this shiur:", current.title) || "").trim();
  if (!name || name === current.title) return;
  try {
    await api("/api/transcripts/" + current.id, sendJson("PATCH", { title: name }));
    current.title = name; lib = null;
    $("shiurTitle").textContent = name;
  } catch (e) { setError("Could not rename: " + e.message); }
});
$("shiurFolder").addEventListener("change", async (e) => {
  if (!current || !current.id) return;
  let v = e.target.value;
  if (v === "__new") v = (await createFolder()) || current.folder_id || "";
  try {
    await api("/api/transcripts/" + current.id, sendJson("PATCH", { folder_id: v }));
    current.folder_id = v || null; lib = null;
    fillFolderSelect(e.target, v, "Not in a folder");
    toast(v ? `Moved to “${folderName(v)}”` : "Taken out of its folder");
  } catch (err) { setError("Could not move it: " + err.message); }
});
// "Are you sure?" before anything is deleted. Cancel has the focus, so Enter or Esc keeps everything.
function areYouSure(title, text, okLabel) {
  const d = $("sureDlg");
  $("sureTitle").textContent = title;
  $("sureText").textContent = text;
  $("sureOk").textContent = okLabel;
  d.returnValue = "";
  d.showModal();
  d.querySelector('[value="no"]').focus();
  return new Promise((done) => d.addEventListener("close", () => done(d.returnValue === "yes"), { once: true }));
}

$("shiurDelete").addEventListener("click", async () => {
  if (!current || !current.id) return;
  if (!(await areYouSure(`Delete “${current.title}”?`, "Its transcript, summary and מראה מקומות will be gone for good. This can't be undone.", "Delete shiur"))) return;
  await fetch("/api/transcripts/" + current.id, { method: "DELETE" });
  lib = null; current = null;
  location.hash = "#library";
});
$("shiurExport").addEventListener("click", () => {
  const t = current;
  if (!t) return;
  openExport({
    what: t.title,
    docTitle: t.title,
    defaults: { summary: true, talmid: !!t.talmid, chart: !!t.chart, sources: true, transcript: activeTab === "transcript" },
    get: async () => [t],
  });
});

// ------------------------------------------------------------------ library

let libFolder = "all";
let libMode = localStorage.getItem("libMode") || "list";
const selected = new Set();
let searchQ = "", searchHits = null, searchTimer = 0;

// Once per device: notes written with "the Rav" get the speaker's name (see /api/talmid/names).
async function renameTalmidOnce() {
  try {
    if (localStorage.getItem("talmidNames") === "1") return;
    const r = await api("/api/talmid/names", { method: "POST" });
    localStorage.setItem("talmidNames", "1");
    if (r.updated) toast(`תלמיד מובהק: ${r.updated} shiur${r.updated === 1 ? "'s notes now use" : "im's notes now use"} the speaker's name`);
  } catch {}
}

let libLoadedAt = 0;
async function loadLib() {
  await renameTalmidOnce();
  const rows = await api("/api/transcripts?full=1");
  libLoadedAt = Date.now();
  lib = rows.map((r) => ({ ...r, mekorot: parseSources(r.sources) }));
  return lib;
}

async function showLibrary(folder) {
  $("view-library").hidden = false;
  libFolder = folder;
  try {
    if (!lib) await loadLib(); else freshenLib();
  } catch (e) { return setError("Could not load the library: " + e.message); }
  for (const id of [...selected]) if (!lib.some((it) => it.id === id)) selected.delete(id);
  renderFolders();
  renderLib();
}

// The list kept in memory is shown at once, then checked against the server, so a shiur
// added or changed elsewhere (another device, another tab) appears without a reload.
let freshening = false;
async function freshenLib() {
  if (freshening || Date.now() - libLoadedAt < 15000) return;
  freshening = true;
  const before = JSON.stringify(lib);
  try {
    await Promise.all([loadLib(), loadFolders()]);
    if (JSON.stringify(lib) === before) return;
    if (!$("view-library").hidden) {
      for (const id of [...selected]) if (!lib.some((it) => it.id === id)) selected.delete(id);
      renderFolders(); renderLib(); updateSelBar();
    } else if (!$("view-new").hidden) loadRecent();
  } catch {} finally { freshening = false; }
}

// The folder list on the left (library and home page). Counts include subfolders.
// With collapsible (the home page), subfolders stay hidden until their parent's ▸ is clicked.
const openHomeFolders = new Set();
function renderFolderTree(box, active, collapsible = false) {
  box.innerHTML = "";
  const items = lib || [];
  const count = (fn) => items.filter(fn).length;
  const row = (key, name, n, depth = 0, toggle = null) => {
    const a = el("a", "frow" + (active === key ? " on" : "") + (depth ? " sub" : ""));
    a.href = "#library/" + encodeURIComponent(key);
    if (depth) a.style.paddingInlineStart = 10 + depth * 16 + "px";
    const label = el("span", "fname", name);
    label.dir = "auto";
    if (toggle) {
      const wrap = el("span", "fname-wrap");
      wrap.append(toggle, label);
      a.append(wrap, el("span", "n", lib ? String(n) : ""));
    } else a.append(label, el("span", "n", lib ? String(n) : ""));
    if (key !== "all") {
      a.addEventListener("dragover", (e) => { e.preventDefault(); a.classList.add("drop"); });
      a.addEventListener("dragleave", () => a.classList.remove("drop"));
      a.addEventListener("drop", (e) => {
        e.preventDefault(); a.classList.remove("drop");
        const ids = (e.dataTransfer.getData("text/plain") || "").split(",").filter(Boolean);
        if (ids.length) moveTo(ids, key === "none" ? "" : key);
      });
    }
    box.appendChild(a);
  };
  row("all", "All shiurim", items.length);
  // every shiur here is in a folder, so "Not in a folder" only shows if one is not
  if (count((it) => !it.folder_id)) row("none", "Not in a folder", count((it) => !it.folder_id));
  if (folders.length) box.appendChild(el("div", "fsep"));
  for (const { f, depth } of folderTree()) {
    // hidden while any folder above it is closed
    if (collapsible) {
      let hidden = false;
      for (let p = parentOf(f), n = 0; p && n < 50; p = parentOf(folders.find((x) => x.id === p) || {}), n++)
        if (!openHomeFolders.has(p)) { hidden = true; break; }
      if (hidden) continue;
    }
    let toggle = null;
    if (collapsible && subfolders(f.id).length) {
      const isOpen = openHomeFolders.has(f.id);
      toggle = el("button", "ftoggle" + (isOpen ? " open" : ""), "▸");
      toggle.type = "button";
      toggle.title = isOpen ? "Hide subfolders" : "Show subfolders";
      toggle.setAttribute("aria-expanded", String(isOpen));
      toggle.addEventListener("click", (e) => {
        e.preventDefault(); e.stopPropagation();
        if (isOpen) openHomeFolders.delete(f.id); else openHomeFolders.add(f.id);
        renderFolderTree(box, active, collapsible);
      });
    }
    const inside = folderAndBelow(f.id);
    row(f.id, (depth ? "↳ " : "📁 ") + f.name, count((it) => inside.has(it.folder_id)), depth, toggle);
  }
}

function renderFolders() {
  renderFolderTree($("folderList"), libFolder);

  const isFolder = folders.some((f) => f.id === libFolder);
  $("libTitle").textContent = searchQ ? `Search: “${searchQ}”`
    : libFolder === "all" ? "All shiurim" : libFolder === "none" ? "Not in a folder" : folderPath(libFolder);
  $("folderActions").hidden = !isFolder || !!searchQ;
  fillFolderSelect($("selMove"), null, "Not in a folder", "Choose…");
  document.querySelectorAll(".seg button").forEach((b) => b.classList.toggle("on", b.dataset.mode === libMode));
}

function visibleItems() {
  if (searchQ && searchHits) {
    const byId = new Map(lib.map((it) => [it.id, it]));
    return searchHits.map((h) => ({ ...(byId.get(h.id) || h), hit: h })).filter((it) => it.saved_at);
  }
  if (libFolder === "all") return lib;
  if (libFolder === "none") return lib.filter((it) => !it.folder_id);
  const inside = folderAndBelow(libFolder);   // a folder shows its subfolders' shiurim too
  return lib.filter((it) => inside.has(it.folder_id));
}

function renderLib() {
  const box = $("libList");
  box.innerHTML = "";
  // the folders inside this one, as tiles to open
  const subs = !searchQ && folders.some((f) => f.id === libFolder) ? subfolders(libFolder) : [];
  if (subs.length) {
    const wrap = el("div", "subtiles");
    for (const f of subs) {
      const inside = folderAndBelow(f.id);
      const a = el("a", "subtile");
      a.href = "#library/" + f.id;
      const nm = el("span", "", "📁 " + f.name); nm.dir = "auto";
      a.append(nm, el("span", "n", String(lib.filter((it) => inside.has(it.folder_id)).length)));
      wrap.appendChild(a);
    }
    box.appendChild(wrap);
  }
  const items = visibleItems();
  if (searchQ && !searchHits) {
    $("libCount").textContent = "";
    box.appendChild(pendingBox("Searching…"));
    return updateSelBar();
  }
  $("libCount").textContent = searchQ
    ? `${items.length} shiur${items.length === 1 ? "" : "im"} found (titles, summaries, notes, essays, sources and transcripts)`
    : `${items.length} shiur${items.length === 1 ? "" : "im"}`;
  if (!items.length) {
    box.appendChild(el("div", "empty", searchQ ? "Nothing found." : lib.length ? "This folder is empty. Select shiurim and use “Move to”, or drag them onto a folder." : "No shiurim yet. Transcribe one on “New shiur”."));
  }
  chartSlots = [];
  talmidSlots = [];
  for (const it of items) box.appendChild(itemRow(it, { select: true, mode: libMode, q: searchQ }));
  if (libMode === "charts") fillLibCharts(chartSlots);
  if (["talmid", "both"].includes(libMode)) fillLibTalmid(talmidSlots);
  const ex = $("libExpand");
  ex.innerHTML = "";
  ex.hidden = !["summaries", "both"].includes(libMode) || !items.some((it) => it.summary);
  if (!ex.hidden) ex.append(...expandButtons(box));
  updateSelBar();
}

function itemRow(it, { select, mode = "list", q = "" }) {
  const row = el("div", "item" + (selected.has(it.id) ? " sel" : ""));
  if (select) {
    const cb = el("input");
    cb.type = "checkbox";
    cb.checked = selected.has(it.id);
    cb.setAttribute("aria-label", "Select " + it.title);
    cb.addEventListener("change", () => {
      cb.checked ? selected.add(it.id) : selected.delete(it.id);
      row.classList.toggle("sel", cb.checked);
      updateSelBar();
    });
    row.appendChild(cb);
    row.draggable = true;
    row.addEventListener("dragstart", (e) => {
      const ids = selected.has(it.id) ? [...selected] : [it.id];
      e.dataTransfer.setData("text/plain", ids.join(","));
    });
  }
  if (it.image) {
    const pic = el("img", "item-pic");
    pic.src = it.image; pic.alt = ""; pic.loading = "lazy"; pic.referrerPolicy = "no-referrer";
    pic.onerror = () => pic.remove();
    row.appendChild(pic);
  }
  const main = el("div", "item-main");
  const title = el("a", "item-title");
  title.href = "#s/" + it.id;
  appendMarked(title, it.title, q);
  main.appendChild(title);
  const meta = el("div", "item-meta");
  meta.appendChild(el("span", "", formatTs(it.duration)));
  if (it.folder_id && libFolder !== it.folder_id) meta.appendChild(el("span", "chip folder", "📁 " + folderPath(it.folder_id)));
  if (it.summary || it.has_summary) meta.appendChild(el("span", "chip", "Summary"));
  if (it.mekorot && it.mekorot.length) meta.appendChild(el("span", "chip", `${it.mekorot.length} מקורות`));
  if (it.hit) meta.appendChild(el("span", "", "· found in " + it.hit.in.join(", ")));
  main.appendChild(meta);

  if (it.hit && it.hit.snippet && mode === "list") {
    const sn = el("div", "snippet");
    sn.dir = "auto";
    appendMarked(sn, "…" + it.hit.snippet + "…", q);
    main.appendChild(sn);
  }
  if (mode === "overviews") {
    const ov = overviewOf(it.summary);
    if (ov.length) {
      const box = el("div", "item-body sumview overview");
      box.dir = "auto";
      for (const p of ov) { const d = el("p", "sum-p"); d.dir = "auto"; appendMarked(d, p, q); box.appendChild(d); }
      main.appendChild(box);
    } else main.appendChild(el("div", "item-body muted", it.summary ? "This summary has no overview." : "No summary yet — coming soon."));
  }
  if (mode === "summaries" || mode === "both") {
    if (it.summary) {
      const v = summaryView(it.summary, q);
      // the Summaries view shows every summary in full; "Collapse all" folds them
      if (mode === "summaries") v.querySelectorAll("details").forEach((d) => (d.open = true));
      main.appendChild(v);
    } else main.appendChild(el("div", "item-body muted", "No summary yet — coming soon."));
  }
  if (mode === "charts") {
    const box = el("div", "item-body lib-chart");
    box.appendChild(pendingBox("Loading the flow chart…"));
    main.appendChild(box);
    chartSlots.push({ it, box });
  }
  if (mode === "talmid") {
    const box = el("div", "item-body");
    box.appendChild(pendingBox("Loading the notes…"));
    main.appendChild(box);
    talmidSlots.push({ it, box, open: true });
  }
  if (mode === "both") {
    // "All": the notes folded under the summary, then the sources and the transcript
    const nd = el("details");
    nd.appendChild(el("summary", "", "תלמיד מובהק"));
    const nbox = el("div", "item-body");
    nd.appendChild(nbox);
    nd.hidden = true;              // shown once the shiur turns out to have notes
    main.appendChild(nd);
    talmidSlots.push({ it, box: nbox, details: nd });
    if (it.mekorot && it.mekorot.length) {
      const d = el("details");
      d.appendChild(el("summary", "", `מראה מקומות (${it.mekorot.length})`));
      const ol = el("ol");
      ol.dir = "rtl"; ol.lang = "he";
      for (const m of it.mekorot) ol.appendChild(el("li", "seg-mini", m.cited));
      d.appendChild(ol);
      main.appendChild(d);
    }
    const d = el("details");
    d.appendChild(el("summary", "", "Transcript"));
    d.addEventListener("toggle", async () => {
      if (!d.open || d.dataset.loaded) return;
      d.dataset.loaded = "1";
      const wait = pendingBox("Loading…");
      d.appendChild(wait);
      try {
        const segs = await getSegments(it.id);
        wait.remove();
        for (const s of segs) {
          const p = el("p", "seg-mini");
          p.dir = "auto";
          p.appendChild(el("span", "muted small", formatTs(s.start) + "  "));
          appendMarked(p, (s.speaker ? s.speaker + ": " : "") + s.text, q);
          d.appendChild(p);
        }
      } catch (e) { wait.textContent = "Could not load: " + e.message; }
    });
    main.appendChild(d);
  }
  row.appendChild(main);
  return row;
}

// "תלמיד מובהק" and "All" views: each shiur's notes, fetched a few at a time (they are not
// in the library list). A time opens the shiur at that moment.
let talmidSlots = [];
async function fillLibTalmid(slots) {
  const extras = await getExtras(slots.map((s) => s.it.id)).catch(() => new Map());
  if (slots !== talmidSlots) return;          // the view changed meanwhile
  for (const { it, box, details } of slots) {
    box.innerHTML = "";
    const notes = (extras.get(it.id) || {}).talmid;
    if (!notes) {
      if (!details) box.appendChild(el("div", "muted", "No תלמיד מובהק notes yet — coming soon."));
      continue;
    }
    if (details) details.hidden = false;
    box.appendChild(talmidView(notes, (sec) => { location.hash = `#s/${it.id}/${Math.floor(sec)}`; }, searchQ));
  }
}

// The notes text as sections of points, each time a button (onTime(seconds)).
function talmidView(text, onTime, q = "") {
  const box = el("div", "talmid");
  box.dir = isRtl(text) ? "rtl" : "ltr";
  const timeBtn = (sec) => {
    const b = el("button", "timebtn", formatTs(sec));
    b.addEventListener("click", () => onTime(sec));
    return b;
  };
  for (const sec of parseTalmidText(text)) {
    const d = el("section", "tm-sec");
    if (sec.title) {
      const h = el("h3");
      if (sec.time != null) h.appendChild(timeBtn(sec.time));
      const name = el("span");
      appendMarked(name, sec.title, q);
      h.appendChild(name);
      d.appendChild(h);
    }
    const ul = el("ul");
    for (const p of sec.points) {
      const li = el("li");
      if (p.time != null) li.appendChild(timeBtn(p.time));
      appendMarked(li, p.text, q);
      ul.appendChild(li);
    }
    d.appendChild(ul);
    box.appendChild(d);
  }
  return box;
}

// The overview of a summary: its "Overview" section (or the text before the first
// section in older summaries).
function overviewOf(summary) {
  if (!summary) return [];
  const secs = parseSummary(summary);
  const ov = secs.find((s) => /^overview$|^סקירה/i.test(s.title.trim())) || (secs[0] && !secs[0].items.length ? secs[0] : null);
  return ov ? ov.paras : [];
}

// "Flow charts" view: each shiur's visual summary under its title, fetched a few at a
// time. Clicking a box or a time opens the shiur there.
let chartSlots = [];
async function fillLibCharts(slots) {
  const extras = await getExtras(slots.map((s) => s.it.id)).catch(() => new Map());
  const charts = new Map([...extras].map(([id, x]) => [id, x.chart]));
  if (slots !== chartSlots) return;          // the view changed meanwhile
  for (const { it, box } of slots) {
    box.innerHTML = "";
    const chart = charts.get(it.id);
    if (!chart) {
      box.appendChild(el("div", "muted", it.summary || it.has_summary
        ? "No flow charts yet." : "No summary or flow charts yet — coming soon."));
      continue;
    }
    const open = (sec) => { location.hash = `#s/${it.id}/${Math.floor(sec || 0)}`; };
    const flows = chart.charts.filter((c) => c.kind !== "card");
    if (flows.length) box.appendChild(legend(flows));
    chart.charts.forEach((c, i) => {
      if (c.kind === "card") {
        box.appendChild(renderCard(c, i + 1, { onTime: open, hasAudio: true, open: true }));
        return;
      }
      if (chart.charts.length > 1 || c.title) {
        const h = el("h3", "fc-title");
        if (chart.charts.length > 1) h.appendChild(el("span", "fc-num", String(i + 1)));
        const name = el("span");
        name.dir = isRtl(c.title || "") ? "rtl" : "ltr";
        appendMixed(name, c.title || "Topic " + (i + 1));
        h.appendChild(name);
        box.appendChild(h);
      }
      const stage = el("div", "fc-wrap");
      box.appendChild(stage);
      // laid out from the boxes' real sizes, so drawn once it is on the page
      requestAnimationFrame(() => renderChart(stage, c, { hasAudio: true, onNode: (n) => open(n.time) }));
    });
  }
}

// each shiur's visual summary, fetched fresh (a few at a time) so a redrawn chart is current
// each shiur's flow chart and תלמיד מובהק notes (not in the library list), a few at a time
async function getExtras(ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 6) {
    await Promise.all(ids.slice(i, i + 6).map(async (id) => {
      const x = await api(`/api/transcripts/${id}/extra`);
      out.set(id, { chart: parseChart(x.chart), talmid: x.talmid || null });
    }));
  }
  return out;
}

async function getSegments(id) {
  if (!transcriptCache.has(id)) transcriptCache.set(id, (await api("/api/transcripts/" + id)).segments);
  return transcriptCache.get(id);
}

// ------------------------------------------- Library → Write notes… (many shiurim at once)
// Only what is missing is written. "Now": a request per shiur and kind, two shiurim at a
// time, from this page. "Half price": sent as Gemini batch jobs of up to 10 shiurim (the
// Batch page saves them when they are done, like its own summary batches).
const wForm = $("writeForm"), wDlg = $("writeDlg");
const WRITE_KINDS = ["talmid", "summary", "chart"];
let writeIds = [], writing = false;

function writeNeeds() {
  const items = writeIds.map((id) => (lib || []).find((x) => x.id === id)).filter(Boolean);
  return {
    items,
    talmid: items.filter((it) => !it.has_talmid),
    summary: items.filter((it) => !it.has_summary),
    chart: items.filter((it) => it.has_summary && !it.has_chart),
  };
}

// rough cost at today's Gemini Flash prices, per hour of shiur (₪)
const PER_HOUR = { talmid: 0.09, summary: 0.09, chart: 0.06 };
function showWriteCounts() {
  const need = writeNeeds();
  const ids = { talmid: "wNeedTalmid", summary: "wNeedSummary", chart: "wNeedChart" };
  let cost = 0;
  for (const k of WRITE_KINDS) {
    const box = wForm.elements[k];
    $(ids[k]).textContent = `(${need[k].length} of ${need.items.length} need it)`;
    box.disabled = writing || !need[k].length;
    if (!need[k].length) box.checked = false;
    if (box.checked) cost += need[k].reduce((h, it) => h + (it.duration || 0) / 3600, 0) * PER_HOUR[k];
  }
  const half = wForm.elements.how.value === "batch";
  $("writeCost").textContent = cost ? `About ₪${(half ? cost / 2 : cost).toFixed(2)} at today's prices (Gemini Flash prices double on 1 January).` : "";
  $("writeGo").disabled = writing || !WRITE_KINDS.some((k) => wForm.elements[k].checked);
}
wForm.addEventListener("change", showWriteCounts);

$("selWrite").addEventListener("click", () => {
  if (!writing) {
    writeIds = [...selected];
    $("writeProgress").hidden = true;
    $("writeProgress").innerHTML = "";
  }
  showWriteCounts();
  wDlg.showModal();
});

$("writeGo").addEventListener("click", async () => {
  const need = writeNeeds();
  const kinds = WRITE_KINDS.filter((k) => wForm.elements[k].checked);
  // shiur -> what it needs of what was ticked
  const jobs = need.items.map((it) => ({ it, kinds: kinds.filter((k) => need[k].includes(it)) })).filter((x) => x.kinds.length);
  if (!jobs.length) return;
  const prog = $("writeProgress");
  prog.hidden = false;
  prog.innerHTML = "";
  const line = el("div", "");
  prog.appendChild(line);
  writing = true;
  showWriteCounts();
  try {
    if (wForm.elements.how.value === "batch") await writeAsBatch(jobs, line);
    else await writeNow(jobs, line, prog);
  } catch (e) {
    prog.appendChild(el("div", "bad", e.message || String(e)));
  } finally {
    writing = false;
    lib = null;
    await loadLib().catch(() => {});
    showWriteCounts();
    if (!$("view-library").hidden) renderLib();
  }
});

async function writeNow(jobs, line, prog) {
  const model = $("model").value;
  const total = jobs.reduce((n, j) => n + j.kinds.length, 0);
  let written = 0, failed = 0, next = 0, finished = false;
  const show = () => { if (finished) return; line.textContent = `Writing… ${written + failed} of ${total} done${failed ? `, ${failed} failed` : ""}. Keep this page open.`; };
  show();
  const one = async ({ it, kinds }) => {
    const segments = await getSegments(it.id);
    for (const k of kinds) {
      try {
        if (k === "talmid") {
          const notes = await writeTalmid(segments, model, { speaker: it.speaker });
          await fetch(`/api/transcripts/${it.id}/talmid`, { method: "PUT", body: notes });
        } else if (k === "summary") {
          const res = await analyze(segments, model);
          const mekorot = await linkSources(res.sources);
          await Promise.all([
            fetch(`/api/transcripts/${it.id}/summary`, { method: "PUT", body: res.summary }),
            fetch(`/api/transcripts/${it.id}/sources`, { method: "PUT", body: JSON.stringify(mekorot) }),
            ...(res.chart ? [fetch(`/api/transcripts/${it.id}/chart`, { method: "PUT", body: JSON.stringify(res.chart) })] : []),
          ]);
        } else {
          const chart = await makeChart(segments, model);
          await fetch(`/api/transcripts/${it.id}/chart`, { method: "PUT", body: JSON.stringify(chart) });
        }
        written++;
      } catch (e) {
        failed++;
        show();
        const what = { talmid: "notes", summary: "summary", chart: "visual summary" }[k];
        prog.appendChild(el("div", "bad small", `“${it.title}” – ${what}: ${e.message || e}`));
        if (/busy|429|limit/i.test(e.message || "")) throw new Error("Gemini is busy or its limit is reached, so the rest was stopped. Try the rest later (or as a batch).");
      }
      show();
    }
  };
  let stopped = false;
  const worker = async () => { while (next < jobs.length && !stopped) await one(jobs[next++]); };
  try {
    await Promise.all([worker(), worker()].map((w) => w.catch((e) => { stopped = true; throw e; })));
  } finally {
    finished = true;
    line.textContent = `${stopped ? "Stopped" : "Done"}: ${written} written${failed ? `, ${failed} failed` : ""}.`;
    if (!wDlg.open) toast(line.textContent);
  }
}

async function writeAsBatch(jobs, line) {
  const model = $("model").value;
  let sent = 0;
  for (let i = 0; i < jobs.length; i += 10) {
    const group = jobs.slice(i, i + 10);
    const requests = [], meta = [];
    for (const { it, kinds } of group) {
      line.textContent = `Preparing ${sent + meta.length + 1} of ${jobs.length}…`;
      const segments = await getSegments(it.id);
      const want = { summary: kinds.includes("summary"), chart: kinds.includes("chart"), talmid: kinds.includes("talmid") };
      if (want.summary) requests.push({ key: it.id, request: analysisRequest(segments) });
      if (want.chart) requests.push({ key: it.id + "#chart", request: chartRequest(segments) });
      if (want.talmid) requests.push({ key: it.id + "#talmid", request: talmidRequest(segments, { speaker: it.speaker }) });
      meta.push({ id: it.id, title: it.title, ...want });
    }
    await api("/api/batches", sendJson("POST", {
      kind: "analyze", model, display_name: "Library: " + meta[0].title, requests, meta: { items: meta },
    }));
    sent += meta.length;
  }
  line.innerHTML = "";
  line.append(`Sent ${sent} shiur${sent === 1 ? "" : "im"} to Gemini at half price. They come back within 24 hours and are saved while the `);
  const a = el("a", "", "Batch page");
  a.href = "#batch";
  a.addEventListener("click", () => wDlg.close());
  line.append(a, " is open.");
}

function updateSelBar() {
  const n = selected.size;
  $("selBar").hidden = !n || $("view-library").hidden;
  $("selCount").textContent = `${n} selected`;
}

document.querySelectorAll(".seg button").forEach((b) => b.addEventListener("click", () => {
  libMode = b.dataset.mode;
  localStorage.setItem("libMode", libMode);
  renderFolders();
  renderLib();
}));
$("newFolder").addEventListener("click", async () => {
  const id = await createFolder();
  if (id) location.hash = "#library/" + id;
});
$("addSubfolder").addEventListener("click", async () => {
  const id = await createFolder(libFolder);
  if (id) location.hash = "#library/" + id;
});
$("homeNewFolder").addEventListener("click", async () => {
  const id = await createFolder();
  if (id) renderFolderTree($("homeFolderList"), null, true);
});
$("renameFolder").addEventListener("click", async () => {
  const name = (prompt("Rename folder:", folderName(libFolder)) || "").trim();
  if (!name) return;
  try {
    await api("/api/folders/" + libFolder, sendJson("PATCH", { name }));
    await loadFolders();
    renderFolders(); renderLib();
  } catch (e) { setError("Could not rename the folder: " + e.message); }
});
$("deleteFolder").addEventListener("click", async () => {
  const name = folderName(libFolder);
  const f = folders.find((x) => x.id === libFolder);
  const up = f && parentOf(f);
  const where = up ? `“${folderName(up)}”` : "“Not in a folder”";
  const hasSubs = subfolders(libFolder).length > 0;
  if (!(await areYouSure(`Delete the folder “${name}”?`,
    `Nothing inside is deleted: its shiurim${hasSubs ? " and subfolders" : ""} move to ${where}.`, "Delete folder"))) return;
  await fetch("/api/folders/" + libFolder, { method: "DELETE" });
  await loadFolders();
  lib = null;
  location.hash = up ? "#library/" + up : "#library";
});

async function moveTo(ids, folderId) {
  try {
    await Promise.all(ids.map((id) => api("/api/transcripts/" + id, sendJson("PATCH", { folder_id: folderId }))));
    for (const it of lib) if (ids.includes(it.id)) it.folder_id = folderId || null;
    toast(`${ids.length} moved to ${folderId ? "“" + folderName(folderId) + "”" : "Not in a folder"}`);
    renderFolders(); renderLib();
  } catch (e) { setError("Could not move them: " + e.message); }
}
$("selMove").addEventListener("change", async (e) => {
  let v = e.target.value;
  if (v === "__") return;
  if (v === "__new") { v = await createFolder(); if (v == null) return renderFolders(); }
  moveTo([...selected], v);
});
$("selAll").addEventListener("click", () => { for (const it of visibleItems()) selected.add(it.id); renderLib(); });
$("selClear").addEventListener("click", () => { selected.clear(); renderLib(); });
$("selDelete").addEventListener("click", async () => {
  const n = selected.size;
  if (!(await areYouSure(`Delete ${n} shiur${n === 1 ? "" : "im"}?`, "Their transcripts, summaries and מראה מקומות will be gone for good. This can't be undone.", `Delete ${n}`))) return;
  await Promise.all([...selected].map((id) => fetch("/api/transcripts/" + id, { method: "DELETE" })));
  selected.clear();
  lib = null;
  showLibrary(libFolder);
});
$("selExport").addEventListener("click", () => {
  // in title order ("Shiur 2" before "Shiur 10"); the dialog lets you rearrange them
  const ordered = sortNotebook(lib.filter((it) => selected.has(it.id)), "title");
  const where = libFolder !== "all" && libFolder !== "none" ? folderName(libFolder) : "";
  openExport({
    what: `A notebook of ${ordered.length} shiurim in one file`,
    docTitle: where ? `${where} — notebook` : `Shiur notebook (${ordered.length})`,
    heading: "Create notebook",
    defaults: { summary: true, talmid: false, chart: true, sources: true, transcript: false },
    order: ordered,
    get: async (include) => {
      // the library list has no charts: each shiur's is fetched (a few at a time)
      const extras = include.chart || include.talmid ? await getExtras(ordered.map((it) => it.id)) : new Map();
      const out = [];
      for (const it of ordered) {
        const x = extras.get(it.id) || {};
        out.push({ ...it, chart: x.chart || null, talmid: x.talmid || null, segments: include.transcript ? await getSegments(it.id) : [] });
      }
      return out;
    },
  });
});

// Write essays: send the selected shiurim to Gemini as a batch (src/essays.js)
$("selEssays").addEventListener("click", async () => {
  const ids = [...selected], b = $("selEssays");
  if (!ids.length) return;
  if (!(await areYouSure(`Write essays for ${ids.length} shiur${ids.length === 1 ? "" : "im"}?`,
    "They go to Gemini as one batch (half price) and appear in each shiur's Essay tab, usually within a few hours. A shiur that already has an essay gets a new one; the hand-written ones are kept.",
    "Send to Gemini"))) return;
  b.disabled = true;
  try {
    const r = await fetch("/api/essays/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids }) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) { location.href = "/signin?back=" + encodeURIComponent(location.hash || "#library"); return; }
    if (!r.ok) throw new Error(j.detail || r.status);
    toast(`Sent ${j.sent || 0} to Gemini` + (j.skipped ? ` · ${j.skipped} skipped (hand-written, already waiting, or no notes yet)` : ""));
  } catch (e) { setError("Could not send: " + e.message); }
  b.disabled = false;
});

// search: the library box, and the box in the top bar (which opens the library)
function setSearch(q) {
  searchQ = q.trim();
  searchHits = null;
  clearTimeout(searchTimer);
  if (searchQ.length < 2) { searchQ = ""; if (lib) { renderFolders(); renderLib(); } return; }
  if (lib) { renderFolders(); renderLib(); }
  const asked = searchQ;
  searchTimer = setTimeout(async () => {
    try {
      const hits = await api("/api/search?q=" + encodeURIComponent(asked));
      if (asked !== searchQ) return;
      searchHits = hits;
    } catch (e) {
      searchHits = [];
      setError("Search failed: " + e.message);
    }
    if (!$("view-library").hidden) { renderFolders(); renderLib(); }
  }, 300);
}
$("libSearch").addEventListener("input", (e) => setSearch(e.target.value));
$("topSearch").addEventListener("submit", (e) => {
  e.preventDefault();
  const q = $("topSearchInput").value;
  $("libSearch").value = q;
  setSearch(q);
  if ($("view-library").hidden) location.hash = "#library";
  $("topSearchInput").value = "";
});

// ---------------------------------------------------------- export dialog

let exportJob = null;
const dlg = $("exportDlg"), form = $("exportForm");

// Notebook order: by title with numbers read as numbers, or by the date saved.
const titleOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
function sortNotebook(items, how) {
  const byDate = (a, b) => String(a.saved_at).localeCompare(String(b.saved_at));
  return items.slice().sort(how === "date" ? byDate : (a, b) => titleOrder.compare(a.title || "", b.title || "") || byDate(a, b));
}
function renderOrder() {
  const list = exportJob.order, box = $("orderList");
  box.innerHTML = "";
  list.forEach((it, i) => {
    const li = el("li");
    li.appendChild(el("span", "on-n", String(i + 1)));
    const t = el("span", "on-t");
    t.dir = "auto";
    t.textContent = it.title || "Shiur";
    t.appendChild(el("small", "", " " + formatDate(it.saved_at)));
    li.appendChild(t);
    const move = (to) => { list.splice(to, 0, list.splice(i, 1)[0]); renderOrder(); box.children[to].querySelector(to < i ? ".up" : ".down")?.focus(); };
    const up = el("button", "iconbtn up", "↑"); up.type = "button"; up.title = "Move up"; up.setAttribute("aria-label", "Move up");
    const dn = el("button", "iconbtn down", "↓"); dn.type = "button"; dn.title = "Move down"; dn.setAttribute("aria-label", "Move down");
    up.disabled = i === 0; dn.disabled = i === list.length - 1;
    up.addEventListener("click", () => move(i - 1));
    dn.addEventListener("click", () => move(i + 1));
    li.append(up, dn);
    box.appendChild(li);
  });
}
document.querySelectorAll("[data-sort]").forEach((b) => b.addEventListener("click", () => {
  const sorted = sortNotebook(exportJob.order, b.dataset.sort);
  exportJob.order.splice(0, exportJob.order.length, ...sorted);  // same array, so get() follows it
  renderOrder();
}));

// where the flow charts go: only a notebook (several shiurim) has the choice
function showChartPlace() {
  $("chartPlace").hidden = !(exportJob && exportJob.order && exportJob.order.length > 1 && form.elements.chart.checked);
}
form.elements.chart.addEventListener("change", showChartPlace);

function openExport(job) {
  exportJob = job;
  $("orderBox").hidden = !(job.order && job.order.length > 1);
  if (!$("orderBox").hidden) renderOrder();
  $("exportWhat").textContent = job.what;
  $("exportTitle").textContent = job.heading || "Export & send";
  for (const k of ["summary", "talmid", "chart", "sources", "transcript"]) form.elements[k].checked = !!job.defaults[k];
  showChartPlace();
  $("exportNote").textContent = canShareFiles()
    ? "WhatsApp and Email open your device's share menu with the file attached — pick WhatsApp or your mail app there."
    : "";
  dlg.showModal();
  preloadPdf().catch(() => {});
}

async function buildFile() {
  const include = {
    summary: form.elements.summary.checked,
    talmid: form.elements.talmid.checked,
    chart: form.elements.chart.checked,
    chartPlace: form.elements.chartPlace.value,
    sources: form.elements.sources.checked,
    transcript: form.elements.transcript.checked,
    essay: form.elements.essay.checked,
  };
  if (!include.essay && !include.summary && !include.talmid && !include.chart && !include.sources && !include.transcript) throw new Error("Choose at least one thing to include.");
  const shiurim = await exportJob.get(include);
  if (include.essay) for (const s of shiurim) s.essay = await loadEssay(s.id);
  const doc = buildDoc(shiurim, include, exportJob.docTitle);
  const file = form.elements.format.value === "pdf" ? await makePdf(doc) : await makeDocx(doc);
  // a short text version for WhatsApp / email bodies when a file can't be attached directly
  let text = shiurim.map((s) => s.title).join("\n");
  if (shiurim.length === 1 && include.summary && shiurim[0].summary) text += "\n\n" + summaryPlain(shiurim[0].summary);
  if (shiurim.length === 1 && include.talmid && shiurim[0].talmid) text += "\n\n" + talmidPlain(shiurim[0].talmid);
  if (text.length > 1800) text = text.slice(0, 1800) + "…";
  return { file, text, title: doc.title };
}

async function shareFile(out) {
  await navigator.share({ files: [out.file], title: out.title });
}

dlg.querySelectorAll("[data-act]").forEach((btn) => btn.addEventListener("click", async () => {
  const act = btn.dataset.act;
  const note = $("exportNote");
  const share = act !== "download" && canShareFiles();
  // opened now, while the click still counts, so the popup isn't blocked
  const waWin = act === "whatsapp" && !share ? window.open("about:blank", "_blank") : null;
  dlg.querySelectorAll("[data-act]").forEach((b) => (b.disabled = true));
  note.textContent = "Preparing the file…";
  try {
    const out = await buildFile();
    if (act === "download") {
      downloadFile(out.file);
      note.textContent = `Downloaded ${out.file.name}`;
    } else if (share) {
      try {
        await shareFile(out);
        dlg.close();
        toast("Sent");
      } catch (e) {
        if (e.name === "AbortError") note.textContent = "";
        else if (e.name === "NotAllowedError") {
          // the file took too long and the browser no longer counts the click: ask again
          dlg.close();
          toast(`${out.file.name} is ready.`, { label: "Send", run: () => shareFile(out).catch(() => {}) });
        } else throw e;
      }
    } else {
      downloadFile(out.file);
      if (act === "whatsapp") {
        if (waWin) waWin.location.href = "https://wa.me/?text=" + encodeURIComponent(out.text);
        note.textContent = `${out.file.name} was downloaded. WhatsApp opened with the text — attach the file there with 📎.`;
      } else {
        location.href = "mailto:?subject=" + encodeURIComponent(out.title) + "&body=" + encodeURIComponent(out.text);
        note.textContent = `${out.file.name} was downloaded. Your mail app opened — attach the file to the message.`;
      }
    }
  } catch (e) {
    if (waWin) waWin.close();
    note.textContent = "Could not make the file: " + (e.message || e);
  } finally {
    dlg.querySelectorAll("[data-act]").forEach((b) => (b.disabled = false));
  }
}));

// ------------------------------------------------------------------- start

window.addEventListener("beforeunload", (e) => { if (busy) e.preventDefault(); });
loadFolders().then(route);
// whose library this is (each signed-in person has their own)
api("/api/me").then((r) => { if (r.email) $("who").textContent = r.email; }).catch(() => {});
