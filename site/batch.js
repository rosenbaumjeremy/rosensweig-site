// Batch: many shiurim at half price.
//
// 1. Prepare (this page, one shiur at a time): find and download the audio, cut it into
//    ~20-minute parts at quiet moments, compress each to Opus and upload it to Gemini's
//    Files API (/api/files).
// 2. Every GROUP shiurim become one Gemini batch job (/api/batches). From here nothing
//    depends on this page: Gemini works on it within 24 hours, often much sooner.
// 3. Check (this page, by itself every few minutes while open, or "Check now"): when a job
//    is done its transcripts are put together and saved to the library like a normal
//    transcription. If summaries were asked for, they go as a second batch job.
// A part that failed in the batch is asked again at once (normal price). Uploaded audio
// stays with Gemini for 48 hours, and a job that waits longer than that expires.

import { SAMPLE_RATE, decodeToMono, splitPoints, opusSupported, encodeOpusOgg } from "./audio.js";
import {
  buildPrompt, transcribeRequest, transcribeFile, segmentsFromResponse,
  analysisRequest, analysisFromResponse, analyze, linkSources,
  talmidRequest, talmidFromResponse, writeTalmid, chartFromResponse, makeChart,
} from "./gemini.js";

const GROUP = 10;                 // shiurim per batch job
const MAX_JOB_BYTES = 15_000_000; // Gemini takes up to 20 MB of requests in one job
const CHECK_EVERY = 3 * 60_000;

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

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
const libraryChanged = () => window.dispatchEvent(new Event("library-changed"));

function titleFrom(src) {
  try {
    const last = decodeURIComponent(src.split("?")[0].split("/").pop() || src);
    return last.replace(/\.[a-z0-9]{2,4}$/i, "").replace(/[-_]+/g, " ").replace(/^\d{5,}\s+/, "").trim() || "Untitled";
  } catch { return src; }
}
const hhmm = (sec) => {
  const m = Math.round(sec / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
};

let jobs = [];              // from /api/batches
let preparing = false;
let checking = false;
let timer = 0;
const picked = [];          // files chosen with the file button

// ------------------------------------------------------------------ the page

export function showBatch() {
  $("view-batch").hidden = false;
  loadFolderSelect();
  refreshJobs(true);
  clearInterval(timer);
  timer = setInterval(() => { if (!$("view-batch").hidden) refreshJobs(true); }, CHECK_EVERY);
}

async function loadFolderSelect() {
  const sel = $("bFolder");
  const keep = sel.value;
  let folders = [];
  try { folders = await api("/api/folders"); } catch {}
  const byId = new Map(folders.map((f) => [f.id, f]));
  const pathOf = (f) => {
    const names = [];
    for (let x = f, n = 0; x && n < 50; x = byId.get(x.parent_id), n++) names.unshift(x.name);
    return names.join(" › ");
  };
  sel.innerHTML = "";
  sel.appendChild(new Option("No folder", ""));
  folders.map((f) => [pathOf(f), f.id]).sort((a, b) => a[0].localeCompare(b[0]))
    .forEach(([name, id]) => sel.appendChild(new Option(name, id)));
  sel.value = keep && [...sel.options].some((o) => o.value === keep) ? keep : "";
}

$("bFiles").addEventListener("change", () => {
  for (const f of $("bFiles").files) picked.push(f);
  $("bFiles").value = "";
  showPicked();
});
$("bChoose").addEventListener("click", () => $("bFiles").click());
function showPicked() {
  $("bPicked").textContent = picked.length ? `${picked.length} file${picked.length > 1 ? "s" : ""} chosen` : "";
}
$("bLinks").addEventListener("input", countInputs);
function countInputs() {
  const n = links().length + picked.length;
  $("bStart").textContent = n ? `Send ${n} shiur${n > 1 ? "im" : ""} as a batch` : "Send as a batch";
}
function links() {
  return [...new Set($("bLinks").value.split(/\s+/).map((s) => s.trim()).filter((s) => /^https?:\/\//i.test(s)))];
}

function setBatchError(text) {
  $("bError").textContent = text || "";
  $("bError").hidden = !text;
}

// One line per shiur while preparing.
function progressLine(label) {
  const row = el("div", "bp-row");
  const name = el("span", "bp-name", label);
  const state = el("span", "bp-state muted", "waiting");
  row.append(name, state);
  $("bProgress").appendChild(row);
  return {
    name: (t) => { name.textContent = t; },
    set: (t, cls) => { state.textContent = t; state.className = "bp-state " + (cls || "muted"); },
  };
}

// ------------------------------------------------------------------ prepare

async function uploadPart(blob, name) {
  const q = new URLSearchParams({ mime: blob.type, name });
  return api("/api/files?" + q, { method: "POST", body: blob });
}

// One shiur -> { title, source_url, audio_url, speaker, image, duration, parts: [{ uri, mime, offset, length }] }
async function prepare(src, line) {
  let bytes, title, source_url = "", audio_url = "", speaker = "", image = "";
  if (src.file) {
    line.set("reading the file…");
    bytes = await src.file.arrayBuffer();
    title = titleFrom(src.file.name);
  } else {
    line.set("finding the audio…");
    const r = await fetch("/api/resolve?url=" + encodeURIComponent(src.url));
    let found = {};
    try { found = await r.json(); } catch {}
    if (!r.ok || !found.download_url) throw new Error(found.detail || `could not open the link (${r.status})`);
    audio_url = found.download_url;
    source_url = src.url;
    title = found.title || titleFrom(audio_url);
    speaker = found.speaker || "";
    image = found.image || "";
    line.name(title);
    line.set("downloading…");
    const a = await fetch("/api/audio?url=" + encodeURIComponent(audio_url));
    if (!a.ok) {
      let msg = `could not download the audio (${a.status})`;
      try { msg = (await a.json()).detail || msg; } catch {}
      throw new Error(msg);
    }
    bytes = await a.arrayBuffer();
  }

  line.set("decoding…");
  let audio;
  try { audio = await decodeToMono(bytes); }
  catch (e) {
    console.error("decode failed", e);
    throw new Error(`this browser could not decode the audio (${(e && (e.message || e.name)) || e})`);
  }
  bytes = null;
  const duration = audio.length / SAMPLE_RATE;
  if (duration < 1) throw new Error("the audio is empty");

  const spans = splitPoints(audio, 1200);
  const parts = [];
  for (let i = 0; i < spans.length; i++) {
    const [a, b] = spans[i];
    line.set(`uploading part ${i + 1} of ${spans.length}…`);
    const blob = await encodeOpusOgg(audio.subarray(a, b));
    const f = await uploadPart(blob, `${title} (${i + 1}/${spans.length})`);
    parts.push({ uri: f.uri, mime: f.mimeType || blob.type, offset: a / SAMPLE_RATE, length: (b - a) / SAMPLE_RATE });
  }
  line.set(`ready · ${hhmm(duration)}`, "ok");
  return { title, source_url, audio_url, speaker, image, duration: Math.round(duration * 100) / 100, parts };
}

// The request keys of a transcription job, in order: "item:part".
const partKeys = (items) => items.flatMap((it, i) => it.parts.map((_, j) => `${i}:${j}`));

async function submitTranscribe(items, options) {
  const prompt = buildPrompt(options.script, "", options.notes);
  const requests = items.flatMap((it, i) => it.parts.map((p, j) => ({ key: `${i}:${j}`, request: transcribeRequest(p.uri, p.mime, prompt) })));
  const first = items[0].title, more = items.length - 1;
  return api("/api/batches", sendJson("POST", {
    kind: "transcribe", model: options.model,
    display_name: more ? `${first} + ${more} more` : first,
    requests, meta: { options, items },
  }));
}

$("bStart").addEventListener("click", start);
async function start() {
  if (preparing) return;
  setBatchError("");
  const sources = [...links().map((url) => ({ url })), ...picked.map((file) => ({ file }))];
  if (!sources.length) return setBatchError("Paste some shiur links (one per line) or choose audio files.");
  if (!(await opusSupported())) {
    return setBatchError("This browser can't compress audio to Opus, which batches need. Use Chrome or Edge.");
  }
  // links already sent in an earlier batch are skipped
  const sent = new Set(jobs.filter((j) => j.kind === "transcribe")
    .flatMap((j) => (j.meta.items || []).map((it) => it.source_url)).filter(Boolean));
  const todo = sources.filter((s) => !s.url || !sent.has(s.url));
  const skipped = sources.length - todo.length;

  const options = {
    model: $("bModel").value, script: $("bScript").value, notes: $("bNotes").value.trim(),
    folder: $("bFolder").value || "", summarize: $("bSummarize").checked, talmid: $("bTalmid").checked,
  };
  preparing = true;
  $("bStart").disabled = true;
  $("bProgress").innerHTML = "";
  $("bProgressBox").hidden = false;
  $("bProgressNote").textContent = (skipped ? `${skipped} link${skipped > 1 ? "s were" : " was"} already sent in an earlier batch and ${skipped > 1 ? "are" : "is"} skipped. ` : "") +
    "Keep this page open while the audio is prepared. Every " + GROUP + " shiurim are sent off as they are ready, so closing the page only loses the group in progress.";

  const lines = todo.map((s) => progressLine(s.file ? s.file.name : s.url));
  let group = [], sentCount = 0, failed = 0;
  const flush = async () => {
    if (!group.length) return;
    // keep each job under Gemini's size limit
    const size = JSON.stringify(group.map((x) => x.item)).length + group.reduce((n, x) => n + x.item.parts.length, 0) * 12_000;
    const groups = size > MAX_JOB_BYTES ? [group.slice(0, group.length >> 1), group.slice(group.length >> 1)] : [group];
    for (const g of groups) {
      await submitTranscribe(g.map((x) => x.item), options);
      g.forEach((x) => x.line.set("sent to Gemini ✓", "ok"));
      sentCount += g.length;
    }
    group = [];
    refreshJobs(false);
  };
  try {
    for (let i = 0; i < todo.length; i++) {
      try {
        const item = await prepare(todo[i], lines[i]);
        group.push({ item, line: lines[i] });
      } catch (e) {
        failed++;
        lines[i].set("✗ " + (e.message || e), "bad");
      }
      if (group.length >= GROUP) await flush();
    }
    await flush();
    $("bLinks").value = "";
    picked.length = 0;
    showPicked();
    countInputs();
    $("bProgressNote").textContent = `${sentCount} shiur${sentCount === 1 ? "" : "im"} sent to Gemini` +
      (failed ? `, ${failed} could not be prepared (see above)` : "") +
      (skipped ? `, ${skipped} skipped (already sent before)` : "") +
      ". Gemini answers within 24 hours, often much sooner. You can close this page; come back and the transcripts are saved when you open it.";
  } catch (e) {
    setBatchError("Sending the batch failed: " + (e.message || e) + (sentCount ? ` (${sentCount} shiurim were already sent)` : ""));
  } finally {
    preparing = false;
    $("bStart").disabled = false;
  }
}

// ------------------------------------------------------------------ jobs

const STATE_TEXT = {
  pending: "Waiting at Gemini", running: "Gemini is working on it", succeeded: "Done",
  failed: "Failed", cancelled: "Cancelled", expired: "Expired (took over 48 hours)",
};

async function refreshJobs(check) {
  try { jobs = await api("/api/batches"); } catch (e) { $("bJobs").textContent = "Could not load the batches: " + e.message; return; }
  renderJobs();
  if (!check || checking) return;
  checking = true;
  let saved = false;
  try {
    for (const j of jobs) {
      if (j.done === 1) continue;
      if (["pending", "running", "unspecified", ""].includes(j.state || "")) {
        try { Object.assign(j, await api(`/api/batches/${j.id}`)); } catch {}
        renderJobs();
      }
      if (j.state === "succeeded" && j.done !== 1) { await saveResults(j); saved = true; }
    }
  } finally {
    checking = false;
    // saving can start a summaries batch: show it
    if (saved) { try { const errs = new Map(jobs.map((j) => [j.id, j.error])); jobs = await api("/api/batches"); jobs.forEach((j) => { j.error = errs.get(j.id) || ""; }); } catch {} }
    renderJobs();
  }
}

function jobCounts(j) {
  if (j.kind === "transcribe") {
    const items = j.meta.items || [];
    const hours = items.reduce((t, it) => t + (it.duration || 0), 0);
    return `${items.length} shiur${items.length === 1 ? "" : "im"} · ${hhmm(hours)}`;
  }
  const items = j.meta.items || [];
  const n = items.length;
  const what = [items.some((x) => x.summary !== false) && "summaries", items.some((x) => x.chart) && "visual summaries",
    items.some((x) => x.talmid) && "תלמיד מובהק notes"].filter(Boolean).join(", ") || "summaries";
  return `${what} for ${n} shiur${n === 1 ? "" : "im"}`;
}

function renderJobs() {
  const box = $("bJobs");
  box.innerHTML = "";
  if (!jobs.length) { box.appendChild(el("p", "muted small", "No batches yet.")); return; }
  for (const j of jobs) {
    const row = el("div", "bj-row");
    const left = el("div", "bj-main");
    const title = el("div", "bj-title", j.kind === "transcribe" ? "Transcripts" : "Summaries & notes");
    title.appendChild(el("span", "muted small", " · " + jobCounts(j)));
    left.appendChild(title);
    const when = new Date(j.created_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    let stateText = STATE_TEXT[j.state] || j.state || "Sent";
    if (j.done === 1) stateText = j.kind === "transcribe" ? "Saved to the library ✓" : "Saved ✓";
    else if (j.done === 2 || j.saving) stateText = j.progress || "Saving…";
    const st = j.stats || {};
    const nums = st.requestCount ? ` · ${st.successfulRequestCount || 0}/${st.requestCount} answered` +
      (Number(st.failedRequestCount) ? `, ${st.failedRequestCount} failed` : "") : "";
    left.appendChild(el("div", "muted small", `${when} · ${stateText}${j.done === 1 ? "" : nums}`));
    if (j.error) left.appendChild(el("div", "small bad", j.error));
    if (j.kind === "transcribe" && j.meta.items) {
      const d = el("details", "bj-items");
      d.appendChild(el("summary", "small muted", "Shiurim"));
      const saved = j.meta.saved || {};
      j.meta.items.forEach((it, i) => {
        const li = el("div", "small");
        if (saved[i] && saved[i] !== "failed") {
          const a = el("a", "", it.title);
          a.href = "#s/" + saved[i];
          li.appendChild(a);
        } else {
          li.textContent = it.title + (saved[i] === "failed" ? " — failed" : "");
        }
        d.appendChild(li);
      });
      left.appendChild(d);
    }
    row.appendChild(left);

    const btns = el("div", "bj-btns");
    const open = !["succeeded", "failed", "cancelled", "expired"].includes(j.state);
    if (open || (j.state === "succeeded" && j.done !== 1)) {
      const b = el("button", "btn ghost small", j.state === "succeeded" ? "Save now" : "Check now");
      b.disabled = checking;
      b.addEventListener("click", () => refreshJobs(true));
      btns.appendChild(b);
    }
    if (open) {
      const c = el("button", "btn ghost small danger", "Cancel");
      c.addEventListener("click", async () => {
        if (!confirm("Cancel this batch at Gemini? Shiurim it already finished are not charged again, but nothing from it will be saved.")) return;
        try { await api(`/api/batches/${j.id}/cancel`, { method: "POST" }); } catch (e) { setBatchError(e.message); }
        refreshJobs(false);
      });
      btns.appendChild(c);
    } else if (j.done === 1 || j.state !== "succeeded") {
      const x = el("button", "btn ghost small", "Remove");
      x.title = "Remove it from this list (the saved shiurim stay in the library)";
      x.addEventListener("click", async () => {
        try { await api(`/api/batches/${j.id}`, { method: "DELETE" }); } catch {}
        refreshJobs(false);
      });
      btns.appendChild(x);
    }
    row.appendChild(btns);
    box.appendChild(row);
  }
}

// ------------------------------------------------------------------ save results

async function saveResults(j) {
  const claim = await api(`/api/batches/${j.id}`, sendJson("PATCH", { claim: true })).catch(() => ({ ok: false }));
  if (!claim.ok) return;      // another tab is saving it
  j.saving = true;
  j.error = "";
  renderJobs();
  try {
    const full = await api(`/api/batches/${j.id}?results=1`);
    const responses = full.responses || [];
    const keysInOrder = j.kind === "transcribe" ? partKeys(j.meta.items || []) : analyzeKeys(j.meta.items || []);
    const byKey = new Map(responses.map((r) => [r.key != null ? r.key : keysInOrder[r.index], r]));
    if (j.kind === "transcribe") await saveTranscripts(j, byKey);
    else await saveSummaries(j, byKey);
    await api(`/api/batches/${j.id}`, sendJson("PATCH", { done: true }));
    j.done = 1;
  } catch (e) {
    j.error = "Saving stopped: " + (e.message || e) + ". Press “Save now” to carry on.";
    await api(`/api/batches/${j.id}`, sendJson("PATCH", { release: true })).catch(() => {});
    j.done = 0;
  } finally {
    j.saving = false;
    j.progress = "";
    renderJobs();
  }
}

// the requests of a summaries batch, in the order they were sent
// (older batches have only summaries: their items carry no flags)
function analyzeKeys(items) {
  return items.flatMap((x) => [...(x.summary !== false ? [x.id] : []), ...(x.chart ? [x.id + "#chart"] : []),
    ...(x.talmid ? [x.id + "#talmid"] : [])]);
}

async function markSaved(j, key, value) {
  j.meta.saved = { ...(j.meta.saved || {}), [key]: value };
  await api(`/api/batches/${j.id}`, sendJson("PATCH", { saved: { [key]: value } }));
}

async function saveTranscripts(j, byKey) {
  const { options, items } = j.meta;
  const prompt = buildPrompt(options.script, "", options.notes);
  const toSummarize = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const done = (j.meta.saved || {})[i];
    if (done) { if (done !== "failed") toSummarize.push(done); continue; }
    j.progress = `Saving ${i + 1} of ${items.length}…`;
    renderJobs();
    const results = [];
    try {
      for (let p = 0; p < it.parts.length; p++) {
        const part = it.parts[p];
        const r = byKey.get(`${i}:${p}`);
        try {
          if (!r || r.error || !r.response) throw new Error("no answer");
          results.push(segmentsFromResponse(r.response, part.offset, part.length));
        } catch {
          // this part failed in the batch: ask once more now (normal price)
          results.push(await transcribeFile(part.uri, part.mime, prompt, j.model, part.offset, part.length));
        }
      }
    } catch (e) {
      await markSaved(j, i, "failed");
      j.error = `“${it.title}” could not be transcribed: ${e.message || e}`;
      continue;
    }
    const segments = results.flat();
    segments.forEach((s, k) => { s.end = k + 1 < segments.length ? segments[k + 1].start : it.duration; });
    const t = {
      title: it.title, source_url: it.source_url, audio_url: it.audio_url,
      model: (j.model === "pro" ? "Gemini Pro" : "Gemini Flash") + " · batch",
      duration: it.duration, sources: [], notes: options.notes, segments,
      text: segments.map((s) => (s.speaker ? s.speaker + ": " : "") + s.text).join("\n\n"),
      saved_at: new Date().toISOString(), speaker: it.speaker, image: it.image,
    };
    const q = new URLSearchParams({ title: it.title, source: it.source_url, duration: String(it.duration),
      folder: options.folder || "", speaker: it.speaker || "", image: it.image || "" });
    const saved = await api("/api/transcripts?" + q, { method: "POST", body: JSON.stringify(t) });
    await markSaved(j, i, saved.id);
    toSummarize.push(saved.id);
    libraryChanged();
  }

  if ((options.summarize || options.talmid) && toSummarize.length && !(j.meta.saved || {}).summaries) {
    j.progress = "Sending the summaries as a batch…";
    renderJobs();
    const requests = [], meta = [];
    for (const id of toSummarize) {
      const t = await api(`/api/transcripts/${id}`);
      if (options.summarize) requests.push({ key: id, request: analysisRequest(t.segments || []) });
      if (options.talmid) requests.push({ key: id + "#talmid", request: talmidRequest(t.segments || [], { speaker: t.speaker }) });
      meta.push({ id, title: t.title, summary: !!options.summarize, talmid: !!options.talmid });
    }
    await api("/api/batches", sendJson("POST", {
      kind: "analyze", model: options.model,
      display_name: (options.summarize ? "Summaries: " : "תלמיד מובהק: ") + meta[0].title,
      requests, meta: { items: meta },
    }));
    await markSaved(j, "summaries", "sent");
  }
}

// One shiur's תלמיד מובהק notes from the batch (asked again now, at normal price, if they failed)
async function saveTalmid(id, r, model) {
  let notes = r && r.response ? talmidFromResponse(r.response) : null;
  if (!notes) {
    const t = await api(`/api/transcripts/${id}`);
    notes = await writeTalmid(t.segments || [], model, { speaker: t.speaker });
  }
  const put = await fetch(`/api/transcripts/${id}/talmid`, { method: "PUT", body: notes });
  if (put.status === 404) throw new Error("not found");
}

// One shiur's visual summary from the batch (asked again now if it failed)
async function saveChart(id, r, model) {
  let chart = r && r.response ? chartFromResponse(r.response) : null;
  if (!chart) chart = await makeChart((await api(`/api/transcripts/${id}`)).segments || [], model);
  await fetch(`/api/transcripts/${id}/chart`, { method: "PUT", body: JSON.stringify(chart) });
}

async function saveSummaries(j, byKey) {
  const items = j.meta.items || [];
  for (let i = 0; i < items.length; i++) {
    const { id, title } = items[i];
    if ((j.meta.saved || {})[id]) continue;
    j.progress = `Saving ${i + 1} of ${items.length}…`;
    renderJobs();
    try {
      if (items[i].talmid) await saveTalmid(id, byKey.get(id + "#talmid"), j.model);
      if (items[i].chart) await saveChart(id, byKey.get(id + "#chart"), j.model);
      if (items[i].summary === false) { await markSaved(j, id, "ok"); libraryChanged(); continue; }
      const r = byKey.get(id);
      let res = r && r.response ? analysisFromResponse(r.response) : null;
      if (!res) {
        // cut short or failed in the batch: ask again now (normal price)
        const t = await api(`/api/transcripts/${id}`);
        res = await analyze(t.segments || [], j.model);
      }
      const mekorot = await linkSources(res.sources);
      const puts = [
        fetch(`/api/transcripts/${id}/summary`, { method: "PUT", body: res.summary }),
        fetch(`/api/transcripts/${id}/sources`, { method: "PUT", body: JSON.stringify(mekorot) }),
      ];
      if (res.chart) puts.push(fetch(`/api/transcripts/${id}/chart`, { method: "PUT", body: JSON.stringify(res.chart) }));
      await Promise.all(puts);
      await markSaved(j, id, "ok");
    } catch (e) {
      if (/not found/i.test(e.message || "")) { await markSaved(j, id, "gone"); continue; } // deleted meanwhile
      j.error = `The summary of “${title}” could not be made: ${e.message || e}`;
      await markSaved(j, id, "failed");
    }
    libraryChanged();
  }
}

countInputs();
