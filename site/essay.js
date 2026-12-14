// The "Essay" tab: each shiur written up as a journal article (site/data/essays/<id>.md).
// The files are plain markdown: "# " title, "*...*" subtitle line, "## " section heads,
// "> " quoted sources, footnote marks "[^n]" with their notes "[^n]: ..." at the end.
// A shiur with no file simply has no Essay tab.
import { appendMixed } from "./text.js";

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
    if ((m = l.match(/^#\s+(.*)/))) { flush(); const h = el("h2", "es-title"); inline(h, m[1], notes); art.appendChild(h); continue; }
    if ((m = l.match(/^##\s+(.*)/))) { flush(); const h = el("h3", "es-head"); inline(h, m[1], notes); art.appendChild(h); continue; }
    if (first && (m = l.match(/^\*([^*].*)\*$/)) && art.children.length === 1) { flush(); const s = el("p", "es-sub"); inline(s, m[1], notes); art.appendChild(s); continue; }
    para.push(l);
    first = false;
  }
  flush(); flushQuote();
  if (notes.size) {
    const heb = [...notes.values()].filter((t) => /^[^A-Za-z]*[\u0590-\u05FF]/.test(t)).length > notes.size / 2;
    const h = el("h3", "es-head es-notes-h", heb ? "הערות" : "Notes");
    const ol = el("ol", "es-notes");
    if (heb) { h.dir = ol.dir = "rtl"; ol.classList.add("heb-notes"); }
    art.appendChild(h);
    for (const [n, t] of notes) {
      const li = el("li");
      li.id = "es-note-" + n; li.value = Number(n);
      inline(li, t, new Map());
      const back = el("a", "es-back", " ↩");
      back.href = "#"; back.title = "Back to the text";
      back.addEventListener("click", (e) => { e.preventDefault(); const r = document.getElementById("es-ref-" + n); if (r) r.scrollIntoView({ behavior: "smooth", block: "center" }); });
      li.appendChild(back);
      ol.appendChild(li);
    }
    art.appendChild(ol);
  }
  return art;
}

// essay text as plain text, for Copy
export function essayPlain(md) {
  return md.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/\*([^*]+)\*/g, "$1").replace(/^#+\s*/gm, "").replace(/^>\s?/gm, "");
}
