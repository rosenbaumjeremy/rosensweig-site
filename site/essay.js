// The "Essay" tab: each shiur written up as a journal article (site/data/essays/<id>.md).
// The files are plain markdown: "# " title, "*...*" subtitle line, "## " section heads,
// "> " quoted sources, footnote marks "[^n]" with their notes "[^n]: ..." at the end.
// A shiur with no file simply has no Essay tab.
// Hebrew inside English sentences. Each Hebrew run is its own right-to-left span, and the
// punctuation of the English sentence stays outside it: "יצאת: חלב ודם" is two runs and a
// colon, not one run (which the browser would turn around), and "יום טוב. שבת" is two runs
// and a period. A quotation (״…״, "…", '…') is one run with its marks. A daf mark (סט:, לז.)
// stays with its daf when English goes on after it ("on סט:, whether", "סט. concludes").
const L = "\u05D0-\u05EA";
const HEB = `[\u0591-\u05F2](?:[\u0591-\u05F2]|[״׳"'](?=[${L}]))*׳?`;
const WORD = new RegExp(HEB, "g");
const QUOTE = new RegExp(`(^|[^${L}\\w])([״"“'])((?:[^״"”'\n]|(?<=[${L}])[״"'](?=[${L}]))*?[\u0591-\u05F2׳])([״"”'])(?![${L}])`, "g");
function hebRuns(text) {
  const runs = [];
  for (const m of text.matchAll(QUOTE)) {
    if (/[A-Za-z]/.test(m[3]) || !/[\u05D0-\u05EA]/.test(m[3])) continue;
    const a = m.index + m[1].length;
    runs.push([a, a + m[2].length + m[3].length + m[4].length]);
  }
  const inQuote = (i) => runs.some(([a, b]) => i >= a && i < b);
  for (const m of text.matchAll(WORD)) {
    const a = m.index, b = a + m[0].length;
    if (inQuote(a)) continue;
    const last = runs.length && runs[runs.length - 1];
    if (last && !last.q && last[1] <= a && /^[ \u00A0\-–־]+$/.test(text.slice(last[1], a))) last[1] = b;
    else { const r = [a, b]; r.q = false; runs.push(r); }
  }
  runs.forEach((r) => { if (r.q === undefined) r.q = true; });
  // a daf mark stays inside when the English sentence goes on after it
  for (const r of runs) {
    if (r.q) continue;
    const c = text[r[1]], after = text.slice(r[1] + 1, r[1] + 3);
    if ((c === "." || c === ":") && (/^[,;)\]]/.test(after) || /^ [a-z]/.test(after))) r[1] += 1;
  }
  return runs.sort((x, y) => x[0] - y[0]);
}
function appendMixed(parent, text) {
  let at = 0;
  for (const [a, b] of hebRuns(text)) {
    if (a < at) continue;
    if (a > at) parent.appendChild(document.createTextNode(text.slice(at, a)));
    const sp = document.createElement("span");
    sp.className = "heb"; sp.dir = "rtl"; sp.textContent = text.slice(a, b);
    parent.appendChild(sp);
    at = b;
  }
  if (at < text.length) parent.appendChild(document.createTextNode(text.slice(at)));
}
export { hebRuns };

const cache = new Map();   // id -> Promise<string|null>

export function loadEssay(id) {
  if (!id) return Promise.resolve(null);
  if (!cache.has(id)) {
    cache.set(id, fetch(`data/essays/${id}.md`)
      .then((r) => (r.ok && !/text\/html/i.test(r.headers.get("content-type") || "") ? r.text() : null))
      .catch(() => null));
  }
  return cache.get(id);
}

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

// inline text: **bold**, *italic*, [^n] footnote marks; Hebrew runs get their own direction
function inline(parent, text, notes) {
  const re = /(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|\[\^\d+\])/g;
  let at = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > at) appendMixed(parent, text.slice(at, m.index));
    const t = m[0];
    if (t.startsWith("[^")) {
      const n = t.slice(2, -1);
      const sup = el("sup", "es-fn");
      const a = el("a", "", n);
      a.href = "#"; a.id = "es-ref-" + n; a.title = notes.get(n) || "";
      a.addEventListener("click", (e) => { e.preventDefault(); const d = document.getElementById("es-note-" + n); if (d) { d.scrollIntoView({ behavior: "smooth", block: "center" }); d.classList.remove("flash"); void d.offsetWidth; d.classList.add("flash"); } });
      sup.appendChild(a);
      parent.appendChild(sup);
    } else {
      const b = el(t.startsWith("**") ? "strong" : "em");
      appendMixed(b, t.replace(/^\*+|\*+$/g, ""));
      parent.appendChild(b);
    }
    at = m.index + t.length;
  }
  if (at < text.length) appendMixed(parent, text.slice(at));
}

// An essay's title is Hebrew only: the Hebrew phrase before the colon ("וכתב לה ספר כריתות:
// עדי חתימה… and the Nature of…" → "וכתב לה ספר כריתות"), or the Hebrew words before the English.
export function hebrewTitle(t) {
  t = String(t || "").trim();
  if (!/[A-Za-z]/.test(t)) return t;
  const pre = t.split(/:\s/)[0];
  if (/[\u05D0-\u05EA]/.test(pre) && !/[A-Za-z]/.test(pre)) return pre.trim();
  const lead = (t.match(/^[^A-Za-z]*/) || [""])[0].replace(/[\s:,;–-]+$/, "").replace(/\s+(and|the|of)$/i, "").trim();
  if (/[\u05D0-\u05EA]/.test(lead)) return lead;
  const runs = t.match(/[\u0590-\u05FF][\u0590-\u05FF\s״׳"'־-]*/g) || [];
  return runs.sort((a, b) => b.length - a.length)[0]?.trim() || t;
}

// An essay starts "# title", then "דף: <מסכת and daf>", then its "*subtitle*" (the דף line can be missing).
const DAF = /^[*_\s]*דף\s*:[*_\s]*(.+?)[*_\s]*$/;
export function essayHead(md) {
  const top = String(md || "").replace(/\r/g, "").split("\n").filter((l) => l.trim()).slice(0, 4);
  const t = top.find((l) => /^#\s+/.test(l)), d = top.find((l) => DAF.test(l));
  return { title: t ? hebrewTitle(t.replace(/^#\s+/, "")) : "", daf: d ? d.match(DAF)[1] : "" };
}
// The essay with its head put right: the title in Hebrew only and the דף line under it.
// meta: its entry in data/essays/meta.json, if any. Its title replaces only the English-subtitled
// one Gemini first gave (or the one in "was"); an essay written again keeps its new title.
export function withHead(md, meta = {}) {
  const raw = (String(md).match(/^#\s+(.*)$/m) || ["", ""])[1].trim();
  const head = essayHead(md);
  const title = meta.title && (/[A-Za-z]/.test(raw) || raw === meta.was) ? meta.title : head.title;
  const daf = meta.daf || head.daf;
  const lines = String(md).replace(/\r/g, "").split("\n");
  const at = lines.findIndex((l) => /^#\s+/.test(l));
  if (at < 0) return md;
  const rest = lines.slice(at + 1);
  const d = rest.findIndex((l) => DAF.test(l));
  if (d >= 0 && d < 5) rest.splice(d, 1);
  while (rest.length && !rest[0].trim()) rest.shift();
  return ["# " + title, ...(daf ? ["דף: " + daf] : []), ...rest].join("\n");
}

export function essayView(md) {
  const lines = md.replace(/\r/g, "").split("\n");
  const notes = new Map();
  const body = [];
  for (const l of lines) {
    const fn = l.match(/^\[\^(\d+)\]:\s*(.*)$/);
    if (fn) notes.set(fn[1], fn[2]); else body.push(l);
  }
  const art = el("article", "essay");
  art.dir = "ltr";
  // paragraphs = runs of non-empty lines
  let para = [];
  const flush = () => {
    if (!para.length) return;
    const text = para.join(" ").trim();
    para = [];
    if (!text) return;
    const p = el("p");
    inline(p, text, notes);
    art.appendChild(p);
  };
  let quote = [];
  const flushQuote = () => {
    if (!quote.length) return;
    const q = el("blockquote");
    const text = quote.join(" ").trim();
    q.dir = /^[\s"״׳'(\[]*[֐-׿]/.test(text) ? "rtl" : "ltr";
    inline(q, text, notes);
    art.appendChild(q);
    quote = [];
  };
  let first = true;
  for (const raw of body) {
    const l = raw.trimEnd();
    if (/^>\s?/.test(l)) { flush(); quote.push(l.replace(/^>\s?/, "")); continue; }
    flushQuote();
    if (!l.trim()) { flush(); continue; }
    let m;
    if ((m = l.match(/^#\s+(.*)/))) { flush(); const h = el("h2", "es-title"); h.dir = "rtl"; inline(h, hebrewTitle(m[1]), notes); art.appendChild(h); continue; }
    if ((m = l.match(/^##\s+(.*)/))) { flush(); const h = el("h3", "es-head"); inline(h, m[1], notes); art.appendChild(h); continue; }
    if (first && art.children.length === 1 && (m = l.match(DAF))) { flush(); const d = el("p", "es-daf", m[1]); d.dir = "rtl"; d.lang = "he"; art.appendChild(d); continue; }
    if (first && (m = l.match(/^\*([^*].*)\*$/)) && art.children.length <= 2) { flush(); const s = el("p", "es-sub"); inline(s, m[1], notes); art.appendChild(s); continue; }
    para.push(l);
    first = false;
  }
  flush(); flushQuote();
  if (notes.size) {
    const heb = [...notes.values()].filter((t) => /^[^A-Za-z]*[\u0590-\u05FF]/.test(t)).length > notes.size / 2;
    const h = el("h3", "es-head es-notes-h", heb ? "הערות" : "Notes");
    // the notes as one running paragraph, to keep them short on the page
    const box = el("p", "es-notes");
    if (heb) { h.dir = box.dir = "rtl"; box.classList.add("heb-notes"); }
    art.appendChild(h);
    for (const [n, t] of notes) {
      const one = el("span", "es-note");
      one.id = "es-note-" + n;
      const back = el("a", "es-num", n + ".");
      back.href = "#"; back.title = "Back to the text";
      back.addEventListener("click", (e) => { e.preventDefault(); const r = document.getElementById("es-ref-" + n); if (r) r.scrollIntoView({ behavior: "smooth", block: "center" }); });
      one.append(back, " ");
      inline(one, t, new Map());
      box.append(one, " ");
    }
    art.appendChild(box);
  }
  return art;
}

// essay text as plain text, for Copy
export function essayPlain(md) {
  return md.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/\*([^*]+)\*/g, "$1").replace(/^#+\s*/gm, "").replace(/^>\s?/gm, "");
}
