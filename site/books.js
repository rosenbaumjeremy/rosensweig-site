// The ספרים tab (#books, #books/<מסכת>): ready-made notebooks, one PDF per מסכת, in three sets:
// the essays only, the תלמיד מובהק notes only, and the flow charts only (with one more of all the
// מסכתות's flow charts together). The row of מסכתות at the top shows one מסכת's books only.
//
// The files are in books/, with books/index.json saying which shiurim each one has; they are made
// by tools/build_books.py with makeBook() below, which lays them out like any notebook on the site
// (export.js, notebook.js). When the live library has shiurim that a file doesn't have yet, its
// card says so and makes an up-to-date file in the browser.
//
// A מסכת's "booksSkip" in data/masechtos.json is a pattern of titles left out of its books.
import { buildDoc, makePdf } from "./export.js";
import { loadEssay } from "./essay.js";

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

const KINDS = [
  { k: "essay", c: "gold", ico: "i-essay", name: "Essays", he: "מאמרים", about: "השיעורים כתובים כמאמרים. המאמרים נכתבו בבינה מלאכותית ולא נבדקו על ידי הרב." },
  { k: "talmid", c: "teal", ico: "i-pen", name: "תלמיד מובהק", he: "תלמיד מובהק", about: "רשימות תלמיד מובהק, לפי מהלך השיעור." },
  { k: "chart", c: "purple", ico: "i-flow", name: "Flow Charts", he: "Flow Charts", about: "תרשימי המהלך של כל שיעור: קושיות, תירוצים ומחלוקות." },
];
const ALL = "all";   // the book of all the מסכתות (flow charts)

const getJson = (p) => fetch(p).then((r) => (r.ok ? r.json() : null)).catch(() => null);
let dataP = null;
// the מסכתות with their shiurim, in order
const masechtos = () => (dataP = dataP || (async () => {
  const { rows, list } = await window.__viewerData.view();
  return list.map((m) => {
    const skip = m.booksSkip ? new RegExp(m.booksSkip) : null;
    return { ...m, rows: rows.filter((r) => m.ids.has(r.folder_id) && !(skip && skip.test(r.title))) };
  }).filter((m) => m.rows.length);
})().catch((e) => { dataP = null; throw e; }));

// the rows a book can have. essays: the Set of shiurim that have an essay, or null if not known
const rowsFor = (kind, ms, essays) => ms.flatMap((m) => m.rows)
  .filter((r) => (kind === "talmid" ? r.has_talmid : kind === "chart" ? r.has_chart : !essays || essays.has(r.id)));

const bookTitle = (kind, m) => (m ? "מסכת " + m.he : "כל המסכתות") + " – " + KINDS.find((x) => x.k === kind).name;

// -> { file, ids }: a book made now from the library as it is
export async function makeBook(kind, key, onProgress = () => {}) {
  const all = await masechtos();
  const ms = key === ALL ? all : all.filter((m) => m.key === key);
  const rows = rowsFor(kind, ms, null), got = new Array(rows.length);
  let next = 0, done = 0;
  const work = async () => {
    while (next < rows.length) {
      const i = next++, r = rows[i];
      if (kind === "essay") got[i] = { ...r, essay: await loadEssay(r.id) };
      else {
        const { extra } = await window.__viewerData.item(r.id);
        let chart = extra.chart;
        try { if (typeof chart === "string") chart = JSON.parse(chart); } catch { chart = null; }
        got[i] = { ...r, talmid: extra.talmid, chart };
      }
      onProgress(++done / rows.length * 0.3);
    }
  };
  await Promise.all([work(), work(), work(), work()]);
  const shiurim = got.filter((s) => (kind === "chart" ? s.chart && s.chart.charts && s.chart.charts.length : s[kind]));
  if (!shiurim.length) throw new Error("nothing to put in this book yet");
  const doc = buildDoc(shiurim, { [kind]: true, chartPlace: "each" }, bookTitle(kind, key === ALL ? null : ms[0]));
  doc.progress = (i) => onProgress(0.3 + 0.7 * i / doc.items.length);
  return { file: await makePdf(doc), ids: shiurim.map((s) => s.id) };
}
window.__makeBook = makeBook;   // tools/build_books.py

// ------------------------------------------------------------ the page

const mb = (n) => (n / 1048576 >= 1 ? (n / 1048576).toFixed(1) + " MB" : Math.round(n / 1024) + " KB");
const made = new Map();   // books made in this visit: id -> { url, n }

function card(kind, m, book, have, lacking = 0) {
  const K = KINDS.find((x) => x.k === kind), id = (m ? m.key : ALL) + "-" + kind;
  const box = el("article", "bk c-" + K.c);
  const cover = el("div", "bk-cover");
  const ico = document.createElementNS("http://www.w3.org/2000/svg", "svg"); ico.setAttribute("class", "ico"); ico.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use"); use.setAttribute("href", "#" + K.ico); ico.appendChild(use);
  cover.append(el("span", "bk-he", m ? m.he : "כל המסכתות"), el("span", "bk-kind", K.name), ico);
  const meta = el("p", "bk-meta"), acts = el("div", "bk-acts"), note = el("p", "bk-note");
  note.setAttribute("aria-live", "polite");
  const name = bookTitle(kind, m);
  const links = (url, n, facts, file) => {
    meta.textContent = "";
    [n === 1 ? "שיעור אחד" : n + " שיעורים", ...facts].forEach((t, i) => {
      if (i) meta.append(" · ");
      const b = el("bdi", "nowrap", t); meta.appendChild(b);
    });
    acts.innerHTML = "";
    const open = el("a", "btn small", "פתיחה"); open.href = url; open.target = "_blank"; open.rel = "noopener"; open.setAttribute("aria-label", "פתיחה: " + name);
    const dl = el("a", "btn ghost small", "הורדה"); dl.href = url; dl.download = file; dl.setAttribute("aria-label", "הורדה: " + name);
    acts.append(open, dl);
  };
  const fresh = made.get(id), file = name.replace(/ – /, " - ") + ".pdf";
  if (fresh) links(fresh.url, fresh.n, ["מעודכן"], file);
  else if (book) links("books/" + book.file + "?v=" + book.v, book.ids.length, [book.pages + " עמודים", mb(book.bytes)], file);
  const inBook = new Set(fresh ? fresh.ids : book ? book.ids : []);
  const extra = have.filter((r) => !inBook.has(r.id)).length;
  const gone = inBook.size && [...inBook].some((x) => !have.some((r) => r.id === x));
  if (extra || gone) {
    if (!book && !fresh) meta.textContent = have.length === 1 ? "שיעור אחד" : have.length + " שיעורים";
    else note.textContent = extra ? (extra === 1 ? "יש שיעור חדש שעוד לא בקובץ." : `יש ${extra} שיעורים חדשים שעוד לא בקובץ.`) : "הרשימה השתנתה מאז שהקובץ נעשה.";
    const b = el("button", "linkbtn bk-make", book || fresh ? "הכנת קובץ מעודכן" : "הכנת הקובץ"); b.type = "button";
    b.addEventListener("click", async () => {
      b.disabled = true;
      try {
        const r = await makeBook(kind, m ? m.key : ALL, (p) => { note.textContent = "מכין את הקובץ… " + Math.round(p * 100) + "%"; });
        made.set(id, { url: URL.createObjectURL(r.file), n: r.ids.length, ids: r.ids });
        box.replaceWith(card(kind, m, book, have, lacking));
      } catch (e) { note.textContent = "הקובץ לא נעשה. נסו שוב."; b.disabled = false; console.warn(e); }
    });
    box.append(cover, meta, acts, note, b);
  } else box.append(cover, meta, acts);
  if (lacking) box.appendChild(el("p", "bk-note", lacking === 1 ? "לשיעור אחד עוד אין מאמר." : `ל־${lacking} שיעורים עוד אין מאמר.`));
  return box;
}

let loaded = null;
async function show(key) {
  const body = $("bkBody"), bar = $("bkFilter");
  if (!loaded) body.textContent = "טוען…";
  try {
    loaded = loaded || Promise.all([masechtos(), getJson("books/index.json"), getJson("data/essays/have.json")]);
    const [ms, index, have] = await loaded;
    const books = (index && index.books) || {}, essays = have ? new Set(have) : null;
    const pick = ms.find((m) => m.key === key) || null;
    bar.innerHTML = "";
    for (const m of [null, ...ms]) {
      const a = el("a", "bk-chip" + ((m && m.key) === (pick && pick.key) || (!m && !pick) ? " on" : ""), m ? m.he : "הכל");
      a.href = "#books" + (m ? "/" + m.key : "");
      if (a.classList.contains("on")) a.setAttribute("aria-current", "true");
      bar.appendChild(a);
    }
    body.innerHTML = "";
    body.classList.toggle("one", !!pick);
    for (const K of KINDS) {
      const sec = el("section", "bk-set c-" + K.c), grid = el("div", "bk-grid");
      const h = el("h3", "bk-h", K.he === K.name ? K.name : K.he + " "); if (K.he !== K.name) h.appendChild(el("span", "bk-h-en", K.name));
      const about = el("p", "bk-about", K.about);
      // with no list of essays (the copies are being served), what the files have is taken as it is
      const rowsOf = (list, book) => (K.k === "essay" && !essays ? rowsFor("essay", list, new Set(book ? book.ids : [])) : rowsFor(K.k, list, essays));
      const all = books[ALL + "-" + K.k];
      if (!pick && all) grid.appendChild(card(K.k, null, all, rowsOf(ms, all)));
      for (const m of pick ? [pick] : ms) {
        const b = books[m.key + "-" + K.k], rows = rowsOf([m], b);
        if (b || rows.length) grid.appendChild(card(K.k, m, b, rows, K.k === "essay" && essays ? m.rows.length - rows.length : 0));
      }
      if (!grid.children.length) grid.appendChild(el("p", "muted", "עוד אין."));
      sec.append(h, about, grid);
      body.appendChild(sec);
    }
  } catch (e) { loaded = null; body.textContent = "הספרים לא נטענו. נסו לרענן את הדף."; console.warn(e); }
}
window.__showBooks = show;
