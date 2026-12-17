// The page code is the shiur transcriber's own (app.js and the rest), which asks its server
// for the library at /api/...; here those requests are answered in the browser from the
// files in data/ (see README.md). Only /api/gemini (שקלא וטריא) goes to the worker.
(function () {
  const realFetch = window.fetch.bind(window);
  const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  const getJson = (p) => realFetch(p).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
  let lib = null, arr = null;
  const items = new Map();
  const libraryRaw = () => (lib = lib || getJson("data/library.json"));
  // ---- מסכתות: the library is arranged by מסכת (data/masechtos.json): each מסכת is a
  // folder, and each shiur goes in the מסכת its title names; anything else goes in "Other".
  let conf = null;
  const masechtos = () => (conf = conf || getJson("data/masechtos.json"));
  // The folders are the transcriber's own (data/folders.json), without the
  // "Rabbi Michael Rosensweig" folder they all sit in: its subfolders are the top level.
  // Each מסכת in masechtos.json is the top-level folder its `match` names (for the home cards).
  async function arranged() {
    const [rows, c, fj] = await Promise.all([libraryRaw(), masechtos(), getJson("data/folders.json").catch(() => ({ folders: [] }))]);
    const root = fj.root || null;
    const raw = (fj.folders || []).filter((f) => f.id !== root);
    const ids = new Set(raw.map((f) => f.id));
    const folders = raw.map((f) => ({ ...f, parent_id: f.parent_id && f.parent_id !== root && ids.has(f.parent_id) ? f.parent_id : null }));
    const below = (id) => { const s = new Set([id]); let grew = true; while (grew) { grew = false; for (const f of folders) if (f.parent_id && s.has(f.parent_id) && !s.has(f.id)) { s.add(f.id); grew = true; } } return s; };
    const tops = folders.filter((f) => !f.parent_id);
    const list = c.masechtos.map((m, i) => {
      const re = new RegExp(m.match, "i");
      const f = tops.find((x) => re.test(x.name) || x.name.trim().toLowerCase() === m.en.toLowerCase());
      return { ...m, order: i, re, id: f ? f.id : "m-" + m.key, ids: f ? below(f.id) : new Set() };
    });
    // top-level folders in the order of masechtos.json, then the rest by date
    const rank = (f) => { const i = list.findIndex((m) => m.id === f.id); return i < 0 ? 999 : i; };
    folders.sort((a, b) => rank(a) - rank(b) || String(a.created_at).localeCompare(String(b.created_at)));
    // the shiur's number: the one before " - its subject" ("Beitza 15 - ... part 1" is 15), or else the last
    const num = (t) => { t = String(t); const m = t.match(/(?:^|\D)(\d{1,3})\s+[-–—]\s/) || t.match(/(\d+)\s*$/) || t.match(/(\d+)(?!.*\d)/); return m ? Number(m[1]) : 0; };
    window.__shiurNumber = num;
    const placed = rows.map((r) => ({ ...r, folder_id: r.folder_id && ids.has(r.folder_id) ? r.folder_id : null, _n: num(r.title) }));
    placed.sort((a, b) => a._n - b._n || String(a.title).localeCompare(String(b.title)));
    return { rows: placed.map(({ _n, ...r }) => r), folders, conf: c, list };
  }
  const view = () => (arr = arr || arranged());
  const library = async () => (await view()).rows;
  const folderOf = async (id) => ((await library()).find((r) => r.id === id) || {}).folder_id || null;
  const item = (id) => {
    if (!items.has(id)) items.set(id, getJson("data/s/" + id + ".json").catch((e) => { items.delete(id); throw e; }));
    return items.get(id);
  };

  // a plain search in the browser, for when the worker's can't be reached: title, summary, sources, then the transcript
  async function search(q) {
    const needle = q.trim().toLowerCase();
    if (needle.length < 2) return [];
    const rows = await library();
    const all = await Promise.all(rows.map((r) => item(r.id).catch(() => null)));
    const out = [];
    rows.forEach((r, i) => {
      const it = all[i];
      const summary = r.summary || "", sources = typeof r.sources === "string" ? r.sources : JSON.stringify(r.sources || "");
      const segs = it ? it.data.segments || [] : [];
      const text = segs.map((s) => s.text).join(" ");
      const t = (r.title || "").toLowerCase().includes(needle), s = summary.toLowerCase().indexOf(needle),
        m = sources.toLowerCase().includes(needle), d = text.toLowerCase().indexOf(needle);
      if (!t && s < 0 && !m && d < 0) return;
      const cut = (txt, at) => txt.substr(Math.max(0, at - 80), 220).replace(/\s+/g, " ").trim();
      out.push({
        id: r.id, title: r.title, saved_at: r.saved_at, duration: r.duration, folder_id: r.folder_id,
        in: [t && "title", s >= 0 && "summary", m && "sources", d >= 0 && "transcript"].filter(Boolean),
        snippet: s >= 0 ? cut(summary, s) : d >= 0 ? cut(text, d) : "",
      });
    });
    return out;
  }

  async function answer(url, method) {
    const path = url.pathname;
    if (method !== "GET" && method !== "HEAD") {
      if (path === "/api/talmid/names") return json({ updated: 0 });
      return json({ detail: "This site only shows shiurim; nothing can be changed here." }, 403);
    }
    if (path === "/api/me") return json({});
    if (path === "/api/folders") return json((await view()).folders);
    if (path === "/api/search") {
      // the worker searches (src/search.js); here only if it can't: that loads every shiur
      const r = await realFetch(url.href).catch(() => null);
      if (!r || !r.ok) return json(await search(url.searchParams.get("q") || ""));
      const byId = new Map((await library()).map((x) => [x.id, x]));
      return json((await r.json()).filter((h) => byId.has(h.id)).map((h) => ({ ...h, folder_id: byId.get(h.id).folder_id })));
    }
    if (path.startsWith("/api/queue") || path.startsWith("/api/batches")) return json([]);
    if (path === "/api/transcripts") {
      const rows = await library();
      if (url.searchParams.get("full") === "1") return json(rows);
      return json(rows.map(({ summary, sources, ...r }) => r));
    }
    let m = path.match(/^\/api\/transcripts\/([0-9a-f-]{36})(\/extra)?$/);
    if (m) {
      try {
        const it = await item(m[1]);
        return json(m[2] ? { ...it.extra, folder_id: await folderOf(m[1]) } : it.data);
      }
      catch { return json({ detail: "Shiur not found" }, 404); }
    }
    return json({ detail: "Not available on this site" }, 404);
  }

  window.fetch = function (input, init) {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw, location.href);
    if (url.origin === location.origin && url.pathname.startsWith("/api/") && url.pathname !== "/api/gemini" && url.pathname !== "/api/essays/send") {
      const method = ((init && init.method) || (input && input.method) || "GET").toUpperCase();
      return answer(url, method);
    }
    return realFetch(input, init);
  };
  window.__viewerData = { library, view, item };
})();
