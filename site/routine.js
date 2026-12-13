// "Daily routine" card on the home page: paste shiur links, one is transcribed each
// day from 10:30 Israel time by the worker (src/routine.js) and waits in the Library soon after.

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

let opts = null;        // { fillFolders(select), toast(text), onDone() }
let items = [], today = "";
let showAllDone = false;
let refresh = 0;

async function call(path, init) {
  const r = await fetch(path, init);
  if (!r.ok) {
    let msg = String(r.status);
    try { msg = (await r.json()).detail || msg; } catch {}
    throw new Error(msg);
  }
  return r.json();
}

function dayLabel(day) {
  const d = new Date(day + "T12:00:00Z");
  const t = new Date(today + "T12:00:00Z");
  const diff = Math.round((d - t) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  return d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}
function shortUrl(u) {
  try { const x = new URL(u); return x.hostname.replace(/^www\./, "") + x.pathname.replace(/\/$/, ""); } catch { return u; }
}
const STAGES = { resolve: "finding the audio", wait_file: "uploading", transcribe: "transcribing", analyze: "writing the summary" };

function render() {
  const list = $("routineList");
  list.innerHTML = "";
  const open = items.filter((i) => i.status !== "done");
  const done = items.filter((i) => i.status === "done").sort((a, b) => (b.done_at || "").localeCompare(a.done_at || ""));
  const shownDone = showAllDone ? done : done.slice(0, 3);
  $("routineSum").textContent = open.length
    ? `${open.length} to go${open.length ? " · last on " + dayLabel(open[open.length - 1].run_on) : ""}` : done.length ? "All done" : "";

  for (const it of [...open, ...shownDone.reverse()]) {
    const li = el("li", "rt-item rt-" + it.status);
    li.appendChild(el("span", "rt-day", it.status === "done" ? "✓" : dayLabel(it.run_on)));
    const main = el("span", "rt-main");
    const name = it.status === "done" && it.transcript_id ? el("a", "rt-title", it.title || shortUrl(it.url)) : el("span", "rt-title", it.title || shortUrl(it.url));
    if (name.tagName === "A") name.href = "#s/" + it.transcript_id;
    name.dir = "auto";
    main.appendChild(name);
    const sub = el("span", "rt-sub");
    if (it.status === "working") sub.textContent = "Working: " + (STAGES[it.stage] || "starting") + "…" + (it.error ? " (Gemini busy, trying again)" : "");
    else if (it.status === "failed") sub.textContent = "Couldn't finish: " + (it.error || "unknown error");
    else if (it.status === "done") sub.textContent = "In your Library";
    else sub.textContent = it.title ? shortUrl(it.url) : "Waiting";
    main.appendChild(sub);
    li.appendChild(main);

    const acts = el("span", "rt-acts");
    if (it.status === "failed" || (it.status === "waiting" && it.run_on > today)) {
      const b = el("button", "btn ghost small", it.status === "failed" ? "Try again" : "Do today");
      b.title = it.status === "failed" ? "Start this one again, today" : "Move this one to today";
      b.addEventListener("click", async () => {
        b.disabled = true;
        try { await call(`/api/queue/${it.id}/now`, { method: "POST" }); await load(); }
        catch (e) { opts.toast("Couldn't change it: " + e.message); b.disabled = false; }
      });
      acts.appendChild(b);
    }
    if (it.status !== "done") {
      const x = el("button", "iconbtn rt-x", "×");
      x.title = "Take it off the routine";
      x.setAttribute("aria-label", "Take it off the routine");
      x.addEventListener("click", async () => {
        if (!confirm("Take this shiur off the routine?")) return;
        try { await call("/api/queue/" + it.id, { method: "DELETE" }); await load(); }
        catch (e) { opts.toast("Couldn't remove it: " + e.message); }
      });
      acts.appendChild(x);
    }
    li.appendChild(acts);
    list.appendChild(li);
  }
  if (done.length > 3) {
    const more = el("li", "rt-more");
    const b = el("button", "linkbtn", showAllDone ? "Show fewer finished" : `Show all ${done.length} finished`);
    b.addEventListener("click", () => { showAllDone = !showAllDone; render(); });
    more.appendChild(b);
    list.appendChild(more);
  }
  $("routineEmpty").hidden = items.length > 0;
  $("routineShift").hidden = !items.some((i) => i.status === "waiting");

  // while one is being worked on, look again every minute (only while this page shows)
  clearTimeout(refresh);
  if (items.some((i) => i.status === "working" || (i.status === "waiting" && i.run_on <= today))) {
    refresh = setTimeout(() => { if (!$("view-new").hidden && !document.hidden) load(); }, 60_000);
  }
}

async function load() {
  try {
    const was = new Set(items.filter((i) => i.status === "done").map((i) => i.id));
    const r = await call("/api/queue");
    items = r.items || [];
    today = r.today;
    if (!$("routineStart").value) $("routineStart").value = today;
    $("routineStart").min = today;
    if (items.some((i) => i.status === "done" && !was.has(i.id)) && was.size) opts.onDone();
    render();
  } catch (e) {
    $("routineList").innerHTML = "";
    $("routineList").appendChild(el("li", "rt-sub", "Couldn't load the routine: " + e.message));
  }
}

export function showRoutine() {
  opts.fillFolders($("routineFolder"));
  load();
}

function setCollapsed(c) {
  $("routineCard").classList.toggle("collapsed", c);
  $("routineBody").hidden = c;
  $("routineToggle").setAttribute("aria-expanded", String(!c));
  $("routineToggle").title = c ? "Show the daily routine" : "Hide the daily routine";
  try { localStorage.setItem("routineCollapsed", c ? "1" : "0"); } catch {}
}

export function initRoutine(o) {
  opts = o;
  let collapsed = false;
  try { collapsed = localStorage.getItem("routineCollapsed") === "1"; } catch {}
  setCollapsed(collapsed);
  $("routineToggle").addEventListener("click", () => setCollapsed(!$("routineCard").classList.contains("collapsed")));
  $("routineUrls").addEventListener("input", () => {
    const n = $("routineUrls").value.split(/\s+/).filter((u) => /^https?:\/\//i.test(u)).length;
    $("routineAddBtn").textContent = n ? `Add ${n} shiur${n === 1 ? "" : "im"} to the routine` : "Add to the routine";
  });
  for (const [id, days] of [["routineEarlier", -1], ["routineLater", 1]]) {
    $(id).addEventListener("click", async () => {
      const btns = [$("routineEarlier"), $("routineLater")];
      btns.forEach((b) => { b.disabled = true; });
      try {
        await call("/api/queue/shift", {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ days }),
        });
        opts.toast(days < 0 ? "Moved everything one day earlier" : "Moved everything one day later");
        await load();
      } catch (err) {
        opts.toast("Couldn't move them: " + err.message);
      } finally {
        btns.forEach((b) => { b.disabled = false; });
      }
    });
  }
  $("routineForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const urls = $("routineUrls").value.split(/\s+/).filter((u) => /^https?:\/\//i.test(u));
    if (!urls.length) return opts.toast("Paste at least one link (starting with https://)");
    const btn = $("routineAddBtn");
    btn.disabled = true;
    btn.textContent = "Adding (looking up the titles)…";
    try {
      const r = await call("/api/queue", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ urls, start: $("routineStart").value, folder: $("routineFolder").value, model: $("routineModel").value, talmid: $("routineTalmid").checked }),
      });
      $("routineUrls").value = "";
      $("routineUrls").dispatchEvent(new Event("input"));
      opts.toast(`Added ${r.added} shiur${r.added === 1 ? "" : "im"}: one a day, from 10:30`);
      await load();
    } catch (err) {
      opts.toast("Couldn't add them: " + err.message);
    } finally {
      btn.disabled = false;
      $("routineUrls").dispatchEvent(new Event("input"));
    }
  });
}
