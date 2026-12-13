// The page code is the shiur transcriber's own (app.js and the rest), which asks its server
// for the library at /api/...; here those requests are answered in the browser from the
// files in data/ (see README.md). Only /api/gemini (שקלא וטריא) goes to the worker.
(function () {
  const realFetch = window.fetch.bind(window);
  const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  const getJson = (p) => realFetch(p).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
  let lib = null, meta = null;
  const items = new Map();
  const library = () => (lib = lib || getJson("data/library.json"));
  const folders = () => (meta = meta || getJson("data/folders.json"));
  const item = (id) => {
    if (!items.has(id)) items.set(id, getJson("data/s/" + id + ".json").catch((e) => { items.delete(id); throw e; }));
    return items.get(id);
  };

  // the same search the server does: title, summary, sources, then the transcript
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
    return out.sort((a, b) => String(b.saved_at).localeCompare(String(a.saved_at)));
  }

  async function answer(url, method) {
    const path = url.pathname;
    if (method !== "GET" && method !== "HEAD") {
      if (path === "/api/talmid/names") return json({ updated: 0 });
      return json({ detail: "This site only shows shiurim; nothing can be changed here." }, 403);
    }
    if (path === "/api/me") return json({});
    if (path === "/api/folders") return json((await folders()).folders);
    if (path === "/api/search") return json(await search(url.searchParams.get("q") || ""));
    if (path.startsWith("/api/queue") || path.startsWith("/api/batches")) return json([]);
    if (path === "/api/transcripts") {
      const rows = await library();
      if (url.searchParams.get("full") === "1") return json(rows);
      return json(rows.map(({ summary, sources, ...r }) => r));
    }
    let m = path.match(/^\/api\/transcripts\/([0-9a-f-]{36})(\/extra)?$/);
    if (m) {
      try { const it = await item(m[1]); return json(m[2] ? it.extra : it.data); }
      catch { return json({ detail: "Shiur not found" }, 404); }
    }
    return json({ detail: "Not available on this site" }, 404);
  }

  window.fetch = function (input, init) {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw, location.href);
    if (url.origin === location.origin && url.pathname.startsWith("/api/") && url.pathname !== "/api/gemini") {
      const method = ((init && init.method) || (input && input.method) || "GET").toUpperCase();
      return answer(url, method);
    }
    return realFetch(input, init);
  };
  window.__viewerData = { library, folders, item };
})();
