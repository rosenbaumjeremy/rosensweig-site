// מפתח סוגיות: the index of סוגיות (the סוגיות button under Folders, with לפי מסכת, מפתח
// מושגים and מפתח מקורות under it), from
// data/sugyos.json (written by tools/build_sugyos.py). Each סוגיא lists its topics and the
// shiurim that learn it; "פירוט" shows each shiur's flow, and the filter searches all of it.
(function () {
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  // search ignores quote marks, geresh/gershayim, niqqud and case
  const norm = (s) => String(s || "").toLowerCase().replace(/[֑-ׇ]/g, "").replace(/["'״׳`”“’‘\-–—:.,()]/g, " ").replace(/\s+/g, " ").trim();
  let data = null, got = null, drawn = false, mode = "m", cGroup = "ab";

  const load = () => (data = data || fetch("data/sugyos.json").then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }).then((d) => (got = d)));

  // in a סוגיא of the shiur's own מסכת: "שיעור 5"; otherwise "קידושין 5"
  // (two series on one מסכת, both with a שיעור 1: the one whose title has its year says it)
  const YEARS = { 5783: "תשפ״ג", 5784: "תשפ״ד", 5785: "תשפ״ה", 5786: "תשפ״ו", 5787: "תשפ״ז", 5788: "תשפ״ח", 5789: "תשפ״ט" };
  let twice = null;
  function yearOf(sh) {
    if (!twice) {
      const seen = new Map();
      for (const x of Object.values((got || {}).shiurim || {})) { const k = x.m + " " + x.n; seen.set(k, (seen.get(k) || 0) + 1); }
      twice = new Set([...seen].filter(([, n]) => n > 1).map(([k]) => k.replace(/ \S+$/, "")));
    }
    const y = twice.has(sh.m) && (String(sh.title).match(/\b57\d\d\b/) || [])[0];
    return y ? " " + (YEARS[y] || y) : "";
  }
  function chip(id, sh, here) {
    const a = el("a", "sg-chip", (here && sh.m !== here ? sh.m : "שיעור") + " " + sh.n + yearOf(sh));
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
      const t = el("a", "sg-shiur-t", sh.m + " – שיעור " + sh.n + yearOf(sh)); t.href = "#s/" + id;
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


  // מפתח מושגים: each concept lists the shiurim given in sugyos.json, and every shiur in the
  // (live) library whose summary is about it: one of its words in the overview or the flow
  // headings, or twice in the rest of the summary. New shiurim are picked up by themselves.
  let hits = null;
  const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  function termRe(term) {
    const t = norm(term), end = /\s$/.test(term) || t.length <= 3;
    return new RegExp("(?:^|[^a-z\u05d0-\u05ea])(?:[ובהלמשכד]{0,2})" + esc(t) + (end ? "(?![a-z\u05d0-\u05ea])" : ""), "g");
  }
  function conceptHits(D) {
    return (hits = hits || (async () => {
      let rows = [];
      try { rows = await window.__viewerData.library(); } catch {}
      const pats = (D.titles || []).map(([p, m]) => [new RegExp(p), m]);
      const live = new Map(rows.map((r) => [r.id, r]));
      const info = (id) => {
        if (D.shiurim[id]) return D.shiurim[id];
        const r = live.get(id); if (!r) return null;
        for (const [re, m] of pats) { const x = String(r.title).trim().match(re); if (x) return { n: Number(x[1]), m, title: r.title }; }
        const n = window.__shiurNumber(r.title) || undefined;
        return { n: n ? Number(n) : r.title, m: "שונות", title: r.title };
      };
      const texts = rows.filter((r) => r.summary).map((r) => {
        const s = String(r.summary);
        const strong = s.split("# Flow")[0] + " " + (s.match(/^## .+$/gm) || []).join(" ");
        return { id: r.id, strong: " " + norm(strong), body: " " + norm(s) };
      });
      // order: by מסכת as on the index, then by number
      const order = new Map(D.masechtos.map((m, i) => [m.he, i]));
      const rank = (id) => { const x = info(id) || {}; return [order.has(x.m) ? order.get(x.m) : 99, typeof x.n === "number" ? x.n : 999]; };
      const found = (c) => {
        const res = c.terms.map(termRe), out = new Set(c.ids.filter((id) => info(id)));
        for (const t of texts) {
          if (out.has(t.id)) continue;
          if (res.some((re) => { re.lastIndex = 0; return re.test(t.strong); })) { out.add(t.id); continue; }
          let n = 0; for (const re of res) { re.lastIndex = 0; n += (t.body.match(re) || []).length; }
          if (n >= 2) out.add(t.id);
        }
        return [...out].sort((a, b) => { const x = rank(a), y = rank(b); return x[0] - y[0] || x[1] - y[1]; });
      };
      return { info, found };
    })());
  }

  // ------------------------------------------------------------ מפתח מקורות
  // Every source in the shiurim's מראה מקומות, grouped by work (רמב״ם, תוספות, גמרא…), then by
  // book (מסכת, הלכות, חומש), then each reference with the shiurim that cite it.
  const C = window.__srcCatalog;
  const GEM = { א: 1, ב: 2, ג: 3, ד: 4, ה: 5, ו: 6, ז: 7, ח: 8, ט: 9, י: 10, כ: 20, ך: 20, ל: 30, מ: 40, ם: 40, נ: 50, ן: 50, ס: 60, ע: 70, פ: 80, ף: 80, צ: 90, ץ: 90, ק: 100, ר: 200, ש: 300, ת: 400 };
  const isNum = (w) => {
    const t = w.replace(/[״׳"'.:,]/g, "");
    if (/^\d+$/.test(t)) return true;
    if (w.includes("-")) return w.split("-").every((x) => !x || isNum(x));   // ק״י-קי״א
    if (!t || t.length > 4 || /[^א-ת]/.test(t) || /^(קמא|בתרא|ציצית|עדות|טוב|פסח|חטא|נגע|בא|נח|שרה|חיי|יבום)$/.test(t)) return false;   // words, not numbers
    if (/[״׳"']/.test(w)) return true;                     // ל״א, ט׳
    const v = [...t].map((c) => GEM[c]);
    // a number's letters go down (קכ״ג), only ת repeats (תת): בבא, רות, שבת are words
    return v.every((x, i) => i === 0 || x < v[i - 1] || (x === 400 && v[i - 1] === 400));
  };
  const isLoc = (w) => /[.:]$|:|^[א-ת״׳]+\.[אב]$/.test(w) || /^(כותרת|ע״[אב]|פרק|פ״|סימן|סי׳|ס״ק|סק״|ד״ה|דף|אות|עמוד|שם|הלכה|משנה|פרשה|שער|מצוה|מצות|מצוות|חלק|ח״[אבג]|שורש|נתיב|כלל|רמז|שאילתא|שמעתא|סעיף|הקדמה|קונטרס|בית)$/.test(w) || isNum(w);
  function parseCited(raw) {
    const full = String(raw || "").replace(/\s+/g, " ").trim();
    const t = C.N(full).replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
    const al = C.ALIASES.find((x) => t === x.txt || t.startsWith(x.txt + " "));
    let work, cat, rest, lead = "";
    if (al) { work = al.name; cat = al.cat; rest = t.slice(al.txt.length).trim(); lead = al.book; }
    else if (C.TANACH.some((b) => t.startsWith(b.split(" ")[0] + " "))) { work = "תנ״ך"; cat = 0; rest = t; }
    else {   // not in the catalog yet: its name is the words before the first place
      const w = t.split(" "); let n = 0;
      while (n < w.length && n < 4 && !isLoc(w[n])) n++;
      work = w.slice(0, Math.max(1, n)).join(" "); cat = C.CATS.length - 1; rest = w.slice(Math.max(1, n)).join(" ");
    }
    rest = rest.replace(/(^|\s)(מדפי|בדפי|דפי) הרי״ף(?=\s|$)/g, " ").replace(/\s*עם (פירוש|ביאור) .*$/, "").replace(/ -( |$)/g, " ")
      .replace(/^(על הרי״ף|על הרמב״ם|על רמב״ם|על מסכת|על התורה|לתורה|שולחן ערוך|שו״ע|מסכת|על)(\s|$)/, "").replace(/\s+/g, " ").trim();
    rest = rest.replace(/^\/ (פירוש הנצי״ב|נימוקי יוסף|תוספות|מגן אבות)?\s*/, "").replace(/(^|\s)אלף(?=\s|$)/g, "$1א")
      .replace(/^(כותרת|הקדמה) ל?(הל׳|הלכות) (.+)$/, "הל׳ $3 $1").replace(/^כותרת ל?(הל׳|הלכות)/, "הל׳");
    // the ספר המצוות, and the רמב״ן's השגות on it: עשין and לאוין
    if (work === "ספר המצוות" || lead === "השגות לספר המצוות") rest = rest.replace(/^(לא תעשה|לאו|לאווין)(?=\s|$)/, "לאוין").replace(/^(מצות עשה|עשין עשה|עשה)(?=\s|$)/, "עשין");
    const w = rest ? rest.split(" ") : [];
    if (w.length && C.SECTIONS[w[0]]) w.splice(0, 1, ...C.SECTIONS[w[0]].split(" "));
    const book = [];
    let i = 0;
    if (w[0] === "הל׳" || w[0] === "הלכות") { book.push("הל׳"); i = 1; if (w[1] && !/[.:]/.test(w[1])) book.push(w[i++]); }
    for (; i < w.length && !isLoc(w[i]); i++) book.push(w[i]);
    if (C.TWO_PART.has(book.join(" ")) && /^[אב]׳?$/.test(w[i] || "")) { book.push(w[i].replace("׳", "")); i++; }
    let bk = book.join(" ").replace(/ואבידה/g, "ואבדה").replace(/זכייה/g, "זכיה").replace(/ כותרת$/, "").replace(/[\s·-]+$/, "").trim();
    // the רמב״ם's הלכות by their full names
    bk = bk.replace(/^הל׳ יום טוב$/, "הל׳ שביתת יום טוב").replace(/^הל׳ יבום$/, "הל׳ יבום וחליצה").replace(/^הל׳ (לולב|סוכה|שופר)$/, "הל׳ שופר וסוכה ולולב")
      .replace(/^הל׳ (חנוכה|מגילה)$/, "הל׳ מגילה וחנוכה").replace(/^הל׳ שמטה/, "הל׳ שמיטה").replace(/^הל׳ תפלה$/, "הל׳ תפילה וברכת כהנים").replace(/^הל׳ ספר תורה$/, "הל׳ תפילין ומזוזה וספר תורה").replace(/^הל׳ שאר אבות הטומאה$/, "הל׳ שאר אבות הטומאות");
    if (lead) bk = bk ? lead + " · " + bk : lead;
    return { work, cat, book: bk, loc: w.slice(i).join(" "), full };
  }
  // one way to write each kind of reference: a daf as לא. / לא: (עמוד א / ב), a chapter and
  // halacha / siman and se'if as ד:א, numbers without gershayim; a ד״ה stays after it
  const bare = (w) => w.replace(/[״׳"']/g, "");
  function normLoc(loc) {
    let t = String(loc || "").trim();
    if (!t) return "";
    let dh = "";
    const at = t.search(/ ?ד״ה /);
    if (at >= 0) { dh = " " + t.slice(at).trim(); t = t.slice(0, at).trim(); }
    t = t.replace(/^פ(?=[י-ל]״[א-ת]:)/, "").replace(/^דף /, "").replace(/([.:])[-–] ?ע״([אב])/, "$1-ע״$2").replace(/^([א-ת״׳"']+)\.-ע״ב/, "$1.-$1:").replace(/\b(עמוד|ע׳) ?([אב])׳?/g, "ע״$2");
    let m;
    // daf: "ל״א ע״א", "כ. ע״א", "עג ע״ב", "ל״א."
    if ((m = t.match(/^([א-ת״׳"']+)[.:]? ?ע״([אב])(.*)$/))) return bare(m[1]) + (m[2] === "א" ? "." : ":") + m[3] + dh;
    if ((m = t.match(/^([א-ת״׳"']+)([.:])(.*)$/)) && !/^[א-ת״׳]+:[א-ת]/.test(t)) return bare(m[1]) + m[2] + m[3] + dh;
    // פרק X סימן/הלכה/משנה Y, פ״X ה״Y, X ס״ק Y, סימן X ס״ק Y
    if ((m = t.match(/^(?:פרק |פ״)([א-ת״׳"']+),? ?(?:סימן |סי׳ |הלכה |הל׳ |משנה |ה״|מ״|ס״)([א-ת״׳"']+)(.*)$/))) return bare(m[1]) + ":" + bare(m[2]) + m[3] + dh;
    if ((m = t.match(/^(?:סימן |סי׳ )?([א-ת״׳"']+),? ?(?:ס״ק|סק״|סעיף|סע׳) ?([א-ת״׳"']+)(.*)$/))) return bare(m[1]) + ":" + bare(m[2]) + m[3] + dh;
    if ((m = t.match(/^(?:פרק |פ״|סימן |סי׳ )([א-ת״׳"']+)(.*)$/))) return bare(m[1]) + m[2] + dh;
    // X:Y with gershayim inside: "כ״ב:כ״ט"
    if ((m = t.match(/^([א-ת״׳"']+):([א-ת״׳"']+)(.*)$/))) return bare(m[1]) + ":" + bare(m[2]) + m[3] + dh;
    return t + dh;
  }
  let srcData = null;
  const loadSources = () => (srcData = srcData || fetch("data/library.json").then((r) => r.json()).then((lib) => {
    const works = new Map();
    for (const it of lib) {
      let src = it.sources;
      try { if (typeof src === "string") src = JSON.parse(src); } catch { src = []; }
      for (const s of src || []) {
        if (!s || !s.cited) continue;
        const p = parseCited(s.cited);
        if (!works.has(p.work)) works.set(p.work, { he: p.work, cat: p.cat, order: C.order(p.work), n: 0, books: new Map() });
        const W = works.get(p.work); W.n++;
        if (!W.books.has(p.book)) W.books.set(p.book, new Map());
        const loc = normLoc(p.loc);
        const refs = W.books.get(p.book), key = loc || "—";
        if (!refs.has(key)) refs.set(key, { loc, full: p.full, ids: new Set() });
        refs.get(key).ids.add(it.id);
      }
    }
    // in the traditional order: by category, then the catalog's order (roughly by period)
    return [...works.values()].sort((a, b) => a.cat - b.cat || (a.order < 0 ? 1e4 : a.order) - (b.order < 0 ? 1e4 : b.order) || a.he.localeCompare(b.he, "he"));
  }));
  const locKey = (loc) => { // ב. < ב: < ג. … : by the first number in the reference, then by עמוד
    const w = String(loc || "").split(" ")[0] || "";
    const t = w.replace(/[״׳"'.:,]/g, "").split(/[:]/)[0];
    const v = /^\d+$/.test(t) ? Number(t) : [...t].reduce((s, c) => s + (GEM[c] || 0), 0);
    return v * 2 + (/:/.test(w) && !/:[א-ת]/.test(w) ? 1 : 0);
  };
  async function drawSources(body, jump, D, info) {
    const works = await loadSources();
    let catBox = null, catNo = -1;
    for (const [wi, W] of works.entries()) {
      if (W.cat !== catNo) {
        catNo = W.cat;
        catBox = el("div", "sg-src-cat"); catBox.id = "sg-k" + catNo;
        const ch = el("h3", "sg-src-cat-h", C.CATS[catNo]);
        catBox.appendChild(ch);
        body.appendChild(catBox);
        const j = el("a", "sg-jumpa", C.CATS[catNo]); j.href = "#sugyos/s";
        const box = catBox;
        j.addEventListener("click", (e) => { e.preventDefault(); box.classList.remove("closed"); box.scrollIntoView({ behavior: "smooth", block: "start" }); });
        jump.appendChild(j);
      }
      const sec = el("section", "sg-mas sg-src closed"); sec.id = "sg-s" + wi;
      const h = el("h3", "sg-mas-h"); h.append(el("span", "sg-mas-he", W.he), el("span", "sg-mas-en", W.n + " ציטוטים"));
      sec.appendChild(h);
      const books = [...W.books].sort((a, b) => C.compareBooks(a[0], b[0]));
      const single = books.length === 1;
      for (const [book, refs] of books) {
        const grp = el("div", "sg-src-group" + (book && !single ? " closed" : ""));
        if (book) { const bh = el("div", "sg-src-book"); bh.append(book + " ", el("span", "sg-count", String(refs.size))); grp.appendChild(bh); }
        sec.appendChild(grp);
        for (const r of [...refs.values()].sort((a, b) => locKey(a.loc) - locKey(b.loc) || a.loc.localeCompare(b.loc, "he"))) {
          const row = el("div", "sg-row sg-concept");
          const nm = el("div", "sg-name"); nm.append((r.loc || book || W.he) + " ", el("span", "sg-count", String(r.ids.size)));
          row.appendChild(nm);
          const chips = el("div", "sg-chips");
          let last = null;
          for (const id of [...r.ids].sort((a, b) => { const x = info(a), y = info(b); return (x && y) ? (x.m.localeCompare(y.m, "he") || x.n - y.n) : 0; })) {
            const sh = info(id); if (!sh) continue;
            if (sh.m !== last) { chips.appendChild(el("span", "sg-chip-m", sh.m)); last = sh.m; }
            chips.appendChild(chip(id, sh));
          }
          row.appendChild(chips);
          row.dataset.q = norm(r.full + " " + W.he + " " + book + (C.CATS[W.cat] === "רמב״ם" ? " רמב״ם" : ""));
          row.dataset.deep = "";
          grp.appendChild(row);
        }
      }
      catBox.appendChild(sec);
    }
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
        j.addEventListener("click", (e) => { e.preventDefault(); sec.classList.remove("closed"); sec.scrollIntoView({ behavior: "smooth", block: "start" }); });
        jump.appendChild(j);
      }
    } else if (mode === "s") {
      const { info } = await conceptHits(D);
      await drawSources(body, jump, D, info);
    } else {
      const { info, found } = await conceptHits(D);
      // default: one list by א–ב, in sections by first letter; or grouped by subject
      let groups;
      if (cGroup === "ab") {
        const all = [];
        for (const cat of D.concepts) for (const c of cat.items) all.push({ ...c, cat: cat.he });
        all.sort((x, y) => x.he.localeCompare(y.he, "he"));
        const byLetter = new Map();
        for (const c of all) { const k = c.he.replace(/^[^\u05d0-\u05ea]+/, "")[0] || "#"; if (!byLetter.has(k)) byLetter.set(k, []); byLetter.get(k).push(c); }
        groups = [...byLetter].map(([k, items]) => ({ he: k, items, letter: true }));
      } else groups = D.concepts.map((cat) => ({ he: cat.he, items: cat.items.map((c) => ({ ...c, cat: cat.he })) }));
      for (const [ci, g] of groups.entries()) {
        const sec = el("section", "sg-mas sg-cat" + (g.letter ? " sg-letter" : "")); sec.id = "sg-c" + ci;
        const h = el("h3", "sg-mas-h"); h.append(el("span", "sg-mas-he", g.he), el("span", "sg-mas-en", g.items.length + " מושגים"));
        sec.appendChild(h);
        for (const c of g.items) {
          const ids = found(c);
          if (!ids.length) continue;
          const row = el("div", "sg-row sg-concept");
          const nm = el("div", "sg-name"); nm.append(c.he + " ", el("span", "sg-count", String(ids.length)));
          if (g.letter) nm.appendChild(el("div", "sg-cat-tag", c.cat));
          row.appendChild(nm);
          const chips = el("div", "sg-chips");
          let last = null;
          for (const id of ids) {
            const sh = info(id); if (!sh) continue;
            if (sh.m !== last) { chips.appendChild(el("span", "sg-chip-m", sh.m)); last = sh.m; }
            chips.appendChild(chip(id, sh));
          }
          row.appendChild(chips);
          row.dataset.q = norm(c.he + " " + c.cat + " " + c.terms.join(" "));
          row.dataset.deep = "";
          sec.appendChild(row);
        }
        body.appendChild(sec);
        const j = el("a", "sg-jumpa" + (g.letter ? " sg-jump-letter" : ""), g.he); j.href = "#sugyos/c";
        j.addEventListener("click", (e) => { e.preventDefault(); sec.classList.remove("closed"); sec.scrollIntoView({ behavior: "smooth", block: "start" }); });
        jump.appendChild(j);
      }
    }
    // every index opens with everything closed
    fold(true);
    drawn = true;
    filter();
  }

  const FOLDABLE = "#sgBody .sg-mas, #sgBody .sg-src-cat, #sgBody .sg-src-group";
  function fold(close) {
    document.querySelectorAll(FOLDABLE).forEach((x) => {
      if (x.classList.contains("sg-src-group") && !x.querySelector(".sg-src-book")) return;   // a work with one book
      x.classList.toggle("closed", close);
    });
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
    document.querySelectorAll("#sgBody .sg-src-group").forEach((g) => { g.hidden = !g.querySelector(".sg-row:not([hidden])"); });
    document.querySelectorAll("#sgBody .sg-src-cat").forEach((c) => { c.hidden = !c.querySelector(".sg-row:not([hidden])"); });
    // while searching, everything that matches is open; clearing the search closes it again
    $("sgBody").classList.toggle("searching", !!words.length);
    document.querySelectorAll("#sgBody .sg-mas").forEach((sec) => { sec.hidden = !sec.querySelector(".sg-row:not([hidden])"); });
    $("sgEmpty").hidden = shown > 0;
  }

  const LEAD = {
    m: "כל הסוגיות שנלמדו בשיעורים, לפי סדר הדפים בכל מסכת. לחצו על שיעור לפתוח אותו, או על \"פירוט\" לראות את מהלך כל שיעור.",
    c: "מושגים ונושאים, עם כל השיעורים שעוסקים בהם. המספר ליד כל מושג הוא מספר השיעורים.",
    s: "כל המקורות שצוטטו במראה המקומות של השיעורים, לפי ספר: גמרא, תוספות, רשב״א וכו׳. הרמב״ם במדור משלו, לפי ספריו ולפי סדר ההלכות. בתוך כל ספר הסידור לפי מסכת, הלכות או חומש. המספר הוא מספר השיעורים שמצטטים את המקור.",
  };

  function show(arg) {
    const want = arg === "c" ? "c" : arg === "s" ? "s" : "m";
    for (const v of ["view-new", "view-shiur", "view-library", "view-batch", "view-home"]) { const x = $(v); if (x) x.hidden = true; }
    $("view-sugyos").hidden = false;
    $("sgTitle").textContent = want === "c" ? "מפתח מושגים" : want === "s" ? "מפתח מקורות" : "מפתח סוגיות";
    $("sgLead").textContent = LEAD[want];
    $("sgGroup").hidden = want !== "c";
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
    const a3 = el("a", null, "מפתח מקורות"); a3.href = "#sugyos/s"; a3.dataset.sg = "s";
    sub.append(a1, a2, a3);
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

  // the מושגים and מקורות indexes as data, with the same lists as on the page (tools/build_ask.py)
  window.__sugyosAll = async () => {
    const D = await load(), { found } = await conceptHits(D);
    return {
      concepts: D.concepts.map((c) => ({ he: c.he, items: c.items.map((x) => ({ he: x.he, terms: x.terms, ids: found(x) })).filter((x) => x.ids.length) })),
      works: (await loadSources()).map((W) => ({ he: W.he, cat: C.CATS[W.cat], n: W.n,
        books: [...W.books].sort((a, b) => C.compareBooks(a[0], b[0])).map(([he, refs]) => ({ he,
          refs: [...refs.values()].sort((a, b) => locKey(a.loc) - locKey(b.loc) || a.loc.localeCompare(b.loc, "he")).map((r) => ({ loc: r.loc, ids: [...r.ids] })) })) })),
    };
  };

  $("sgFilter").addEventListener("input", filter);
  $("sgOpenAll").addEventListener("click", () => fold(false));
  $("sgCloseAll").addEventListener("click", () => fold(true));
  // every section (מסכת, letter, work) and every book opens and closes from its heading
  $("sgBody").addEventListener("click", (e) => {
    const h = e.target.closest(".sg-mas-h, .sg-src-book, .sg-src-cat-h");
    if (!h || e.target.closest("a")) return;
    const box = h.classList.contains("sg-mas-h") ? h.closest(".sg-mas") : h.parentElement;
    box.classList.toggle("closed");
  });
  document.querySelectorAll("#sgGroup button").forEach((b) => b.addEventListener("click", () => {
    if (cGroup === b.dataset.g) return;
    cGroup = b.dataset.g;
    document.querySelectorAll("#sgGroup button").forEach((x) => x.classList.toggle("on", x === b));
    draw().catch(() => {});
  }));
})();
