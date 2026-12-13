// מפתח סוגיות: the index of סוגיות (the "סוגיות" tab next to Library), from
// data/sugyos.json (written by tools/build_sugyos.py). Each סוגיא lists its topics and the
// shiurim that learn it; "פירוט" shows each shiur's flow, and the filter searches all of it.
(function () {
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  // search ignores quote marks, geresh/gershayim, niqqud and case
  const norm = (s) => String(s || "").toLowerCase().replace(/[֑-ׇ]/g, "").replace(/["'״׳`”“’‘\-–—:.,()]/g, " ").replace(/\s+/g, " ").trim();
  let data = null, drawn = false, mode = "m";

  const load = () => (data = data || fetch("data/sugyos.json").then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }));

  // in a סוגיא of the shiur's own מסכת: "שיעור 5"; otherwise "קידושין 5"
  function chip(id, sh, here) {
    const a = el("a", "sg-chip", (here && sh.m !== here ? sh.m : "שיעור") + " " + sh.n);
    a.href = "#s/" + id;
    a.title = sh.title + (sh.overview ? "\n\n" + sh.overview : "");
    return a;
  }

  function sugyaRow(s, D, mName) {
    const row = el("div", "sg-row");
    const head = el("div", "sg-head");
    if (s.daf) head.appendChild(el("span", "sg-daf", s.daf));
    head.appendChild(el("span", "sg-name", s.he));
    row.appendChild(head);
    if (s.topics && s.topics.length) row.appendChild(el("div", "sg-topics", s.topics.join(" · ")));
    const chips = el("div", "sg-chips");
    for (const id of s.shiurim) if (D.shiurim[id]) chips.appendChild(chip(id, D.shiurim[id], mName));
    const more = el("button", "sg-more", "פירוט ▾"); more.type = "button";
    chips.appendChild(more);
    row.appendChild(chips);
    const det = el("div", "sg-detail"); det.hidden = true;
    for (const id of s.shiurim) {
      const sh = D.shiurim[id]; if (!sh) continue;
      const box = el("div", "sg-shiur");
      const t = el("a", "sg-shiur-t", sh.m + " – שיעור " + sh.n); t.href = "#s/" + id;
      box.appendChild(t);
      if (sh.flow && sh.flow.length) {
        // the flow headings are mostly English with Hebrew terms: numbered left to right,
        // each line in its own direction
        const ol = el("ol", "sg-flow"); ol.dir = "ltr";
        for (const h of sh.flow) { const li = el("li"); const t = el("span", null, h); t.dir = "auto"; li.appendChild(t); li.dataset.q = norm(h); ol.appendChild(li); }
        box.appendChild(ol);
      }
      det.appendChild(box);
    }
    row.appendChild(det);
    more.addEventListener("click", () => { det.hidden = !det.hidden; more.textContent = det.hidden ? "פירוט ▾" : "פירוט ▴"; });
    // what the filter looks at: the name, daf, topics, and each shiur's title, overview and flow
    row.dataset.q = norm([s.he, s.daf, ...(s.topics || [])].join(" "));
    row.dataset.deep = norm(s.shiurim.map((id) => { const x = D.shiurim[id] || {}; return [x.title, x.overview, ...(x.flow || [])].join(" "); }).join(" "));
    return row;
  }

  async function draw() {
    const D = await load();
    const body = $("sgBody"), jump = $("sgJump");
    body.innerHTML = ""; jump.innerHTML = "";
    if (mode === "m") {
      for (const m of D.masechtos) {
        const sec = el("section", "sg-mas"); sec.id = "sg-" + m.key;
        const h = el("h3", "sg-mas-h"); h.append(el("span", "sg-mas-he", "מסכת " + m.he), el("span", "sg-mas-en", m.en));
        sec.appendChild(h);
        for (const s of m.sugyos) sec.appendChild(sugyaRow(s, D, m.he));
        body.appendChild(sec);
        const j = el("a", "sg-jumpa", m.he); j.href = "#sugyos";
        j.addEventListener("click", (e) => { e.preventDefault(); sec.scrollIntoView({ behavior: "smooth", block: "start" }); });
        jump.appendChild(j);
      }
    } else {
      const grid = el("div", "sg-concepts");
      for (const c of D.concepts) {
        const row = el("div", "sg-row sg-concept");
        row.appendChild(el("div", "sg-name", c.he));
        const chips = el("div", "sg-chips");
        let last = null;
        for (const id of c.shiurim) {
          const sh = D.shiurim[id]; if (!sh) continue;
          if (sh.m !== last) { chips.appendChild(el("span", "sg-chip-m", sh.m)); last = sh.m; }
          chips.appendChild(chip(id, sh));
        }
        row.appendChild(chips);
        row.dataset.q = norm(c.he); row.dataset.deep = "";
        grid.appendChild(row);
      }
      body.appendChild(grid);
    }
    drawn = true;
    filter();
  }

  function filter() {
    const q = norm($("sgFilter").value);
    const words = q ? q.split(" ") : [];
    let shown = 0;
    document.querySelectorAll("#sgBody .sg-row").forEach((row) => {
      const hit = (field) => words.every((w) => (row.dataset[field] || "").includes(w));
      const top = !words.length || hit("q");
      const deep = !top && words.length && words.every((w) => row.dataset.q.includes(w) || row.dataset.deep.includes(w));
      row.hidden = !(top || deep);
      if (!row.hidden) shown++;
      // a match only inside a shiur's flow opens פירוט and marks the lines that match
      const det = row.querySelector(".sg-detail"), more = row.querySelector(".sg-more");
      if (det) {
        det.querySelectorAll("li").forEach((li) => li.classList.toggle("sg-hit", !!words.length && words.some((w) => li.dataset.q.includes(w))));
        if (deep) { det.hidden = false; det.dataset.auto = "1"; if (more) more.textContent = "פירוט ▴"; }
        else if (det.dataset.auto === "1") { det.hidden = true; det.dataset.auto = ""; if (more) more.textContent = "פירוט ▾"; }
      }
    });
    document.querySelectorAll("#sgBody .sg-mas").forEach((sec) => { sec.hidden = !sec.querySelector(".sg-row:not([hidden])"); });
    $("sgEmpty").hidden = shown > 0;
  }

  const LEAD = {
    m: "כל הסוגיות שנלמדו בשיעורים, לפי סדר הדפים בכל מסכת. לחצו על שיעור לפתוח אותו, או על \"פירוט\" לראות את מהלך כל שיעור.",
    c: "מושגים שעולים בכמה מסכתות, עם השיעורים שעוסקים בהם.",
  };

  function show(arg) {
    const want = arg === "c" ? "c" : "m";
    for (const v of ["view-new", "view-shiur", "view-library", "view-batch", "view-home"]) { const x = $(v); if (x) x.hidden = true; }
    $("view-sugyos").hidden = false;
    $("sgTitle").textContent = want === "c" ? "מפתח מושגים" : "מפתח סוגיות";
    $("sgLead").textContent = LEAD[want];
    $("sgJump").hidden = want !== "m";
    markSide(want);
    if (!drawn || want !== mode) {
      mode = want;
      draw().catch(() => { $("sgBody").textContent = "The index could not be loaded."; });
    }
    window.scrollTo(0, 0);
  }

  // the סוגיות buttons under Folders (Home, Library and here)
  function sideBlock() {
    const box = el("div", "sg-side"); box.dir = "rtl"; box.lang = "he";
    const main = el("a", "sg-side-main", "סוגיות"); main.href = "#sugyos/m";
    const sub = el("div", "sg-side-sub");
    const a1 = el("a", null, "לפי מסכת"); a1.href = "#sugyos/m"; a1.dataset.sg = "m";
    const a2 = el("a", null, "מפתח מושגים"); a2.href = "#sugyos/c"; a2.dataset.sg = "c";
    sub.append(a1, a2);
    box.append(main, sub);
    return box;
  }
  function markSide(m) {
    const on = !$("view-sugyos").hidden;
    document.querySelectorAll(".sg-side").forEach((b) => {
      b.querySelector(".sg-side-main").classList.toggle("on", on);
      b.querySelectorAll("[data-sg]").forEach((a) => a.classList.toggle("on", on && a.dataset.sg === m));
    });
  }
  for (const id of ["view-home", "view-library", "view-sugyos"]) {
    const aside = document.querySelector("#" + id + " .folders");
    if (aside) aside.appendChild(sideBlock());
  }
  window.addEventListener("hashchange", () => { if (!location.hash.startsWith("#sugyos")) markSide(); });

  window.__showSugyos = show;

  $("sgFilter").addEventListener("input", filter);
})();
