// Small text helpers shared by the page and the exporters.

export function formatTs(sec) {
  sec = Math.floor(sec || 0);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const mm = h ? String(m).padStart(2, "0") : String(m);
  return (h ? h + ":" : "") + mm + ":" + String(s).padStart(2, "0");
}

export function formatDate(iso) {
  try {
    return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  } catch { return ""; }
}

// Each run of Hebrew/Aramaic (with the spaces and punctuation between Hebrew words)
// is marked so it can be shown right-to-left. Inside a word, quote marks count as
// Hebrew only as gershayim/geresh (רש"י, ר' at the end), never as English
// quotation marks around a Hebrew quote.
const HEB_WORD = String.raw`[֐-׿](?:[֐-׿]|["'״׳\-](?=[֐-׿]))*['׳]?`;
const HEB_WORD_RE = new RegExp(HEB_WORD, "g");
// what may sit between two Hebrew words of one run
const GAP = /^[\s,.:;!?\-–—־()\[\]"“”„]*$/;
const OPEN = { "(": ")", "[": "]", "“": "”", "„": "“" };
const CLOSE = { ")": "(", "]": "[", "”": "“" };

// Brackets and quotation marks must be whole inside a run (or outside it): a run like
// "רמב״ם (הל׳ ק״ש א:ט" takes in the ")" right after it, or is cut at the lone "(".
// Quotation marks are '"' between words (a '"' between two Hebrew letters is gershayim).
function balanceRuns(s, runs) {
  const out = [];
  const quoteAt = (i) => s[i] === '"' && !(/[֐-׿]/.test(s[i - 1] || "") && /[֐-׿]/.test(s[i + 1] || ""));
  const trim = ([a, b]) => {
    while (a < b && /[\s,.:;\-–—]/.test(s[a])) a++;
    while (b > a && /[\s,.:;\-–—]/.test(s[b - 1])) b--;
    return [a, b];
  };
  const fix = (a, b, depth) => {
    [a, b] = trim([a, b]);
    if (a >= b || !/[֐-׿]/.test(s.slice(a, b))) return;
    if (depth > 20) { out.push([a, b]); return; }
    // brackets: find the first one without its partner inside the run
    const stack = [];
    let bad = -1;
    for (let i = a; i < b && bad < 0; i++) {
      if (OPEN[s[i]] && !(s[i] === "„")) stack.push(i);
      else if (CLOSE[s[i]]) {
        if (stack.length && s[stack[stack.length - 1]] === CLOSE[s[i]]) stack.pop(); else bad = i;
      }
    }
    if (bad < 0 && stack.length) bad = stack[0];
    // quotation marks: an odd number means one is alone
    const quotes = [];
    for (let i = a; i < b; i++) if (quoteAt(i)) quotes.push(i);
    if (bad < 0 && quotes.length % 2) bad = quotes[quotes.length - 1];
    if (bad >= 0) {
      const c = s[bad];
      // its partner is just outside the run: take it in
      if ((CLOSE[c] || (c === '"' && bad === quotes[0])) && s[a - 1] === (CLOSE[c] || '"') && bad < b) return fix(a - 1, b, depth + 1);
      if ((OPEN[c] || c === '"') && s[b] === (OPEN[c] || '"')) return fix(a, b + 1, depth + 1);
      if (c === '"' && s[a - 1] === '"') return fix(a - 1, b, depth + 1);
      // otherwise cut the run there; the mark itself is left outside
      fix(a, bad, depth + 1);
      fix(bad + 1, b, depth + 1);
      return;
    }
    // a whole run between a matching pair of marks ("…", (…)) takes the pair in
    const l = s[a - 1], r = s[b];
    if (l && r && ((OPEN[l] && OPEN[l] === r) || (l === '"' && r === '"'))) return fix(a - 1, b + 1, depth + 1);
    out.push([a, b]);
  };
  for (const [a, b] of runs) fix(a, b, 0);
  return out.sort((x, y) => x[0] - y[0]);
}

// "text" -> [{ text, heb }]
export function splitMixed(text) {
  const s = String(text || "");
  const runs = [];
  for (const m of s.matchAll(HEB_WORD_RE)) {
    const a = m.index, b = m.index + m[0].length;
    const last = runs[runs.length - 1];
    if (last && GAP.test(s.slice(last[1], a))) last[1] = b; else runs.push([a, b]);
  }
  const out = [];
  let at = 0;
  for (const [a, b] of balanceRuns(s, runs)) {
    if (a < at) continue;
    if (a > at) out.push({ text: s.slice(at, a), heb: false });
    out.push({ text: s.slice(a, b), heb: true });
    at = b;
  }
  if (at < s.length) out.push({ text: s.slice(at), heb: false });
  return out;
}

export function appendMixed(parent, text) {
  for (const run of splitMixed(text)) {
    if (run.heb) {
      const s = document.createElement("span");
      s.className = "heb"; s.dir = "rtl"; s.textContent = run.text;
      parent.appendChild(s);
    } else parent.appendChild(document.createTextNode(run.text));
  }
}

// True when the text reads right to left: more Hebrew words than English ones. Words,
// not letters, and not the first letter: English notes are full of short Hebrew terms
// and often open with a Hebrew name or quote.
export function isRtl(text) {
  const s = String(text || "");
  const heb = (s.match(HEB_WORD_RE) || []).length;
  const lat = (s.match(/[A-Za-z]+/g) || []).length;
  return heb > lat * 1.5;   // English words carry the sentence: they count a little more
}

// A summary -> [{ title, paras: [], items: [{ title, paras: [], guessed }] }]
// New summaries mark sections with "# " and point titles with "## ". Older ones are
// plain text: a short line ending in ":" is a section, "1. ..." or "- ..." starts a
// point (its title is then a clipped first sentence, marked guessed: the full text
// stays in paras), and text before any section is the overview.
export function parseSummary(text) {
  const sections = [];
  let sec = null, item = null;
  const newSection = (title) => { sec = { title, paras: [], items: [] }; sections.push(sec); item = null; };
  const lines = String(text || "").split(/\n/).map((l) => l.trim()).filter(Boolean);
  const marked = lines.some((l) => /^#{1,2}\s/.test(l));
  for (const line of lines) {
    if (marked) {
      if (/^#\s/.test(line)) { newSection(line.replace(/^#\s+/, "")); continue; }
      if (!sec) newSection("Overview");
      if (/^##\s/.test(line)) { item = { title: line.replace(/^##\s+/, ""), paras: [] }; sec.items.push(item); continue; }
      (item ? item.paras : sec.paras).push(line.replace(/^\*\*(.*)\*\*$/, "$1"));
      continue;
    }
    if (line.length <= 80 && /:$/.test(line) && !/^(\d+[.)]|[-–•])\s/.test(line)) { newSection(line.slice(0, -1)); continue; }
    if (!sec) newSection("Overview");
    const point = line.match(/^(\d+[.)]|[-–•])\s+(.*)$/);
    // a "- " bullet under a numbered point belongs to that point
    const subBullet = point && !/^\d/.test(point[1]) && item && /^\d/.test(item.title);
    if (point && !subBullet) {
      const title = clipTitle(point[2]);
      // when the title is the whole first sentence, the text below goes on from there
      const rest = title.endsWith("…") ? point[2] : point[2].slice(point[2].split(/(?<=[.?!:;])\s/)[0].length).trim();
      item = { title: (/^\d/.test(point[1]) ? point[1] + " " : "") + title, paras: rest ? [rest] : [], full: [line], guessed: true };
      sec.items.push(item);
      continue;
    }
    if (item && item.guessed) item.full.push(line);
    (item ? item.paras : sec.paras).push(line);
  }
  return sections;
}

function clipTitle(s) {
  const first = s.split(/(?<=[.?!:;])\s/)[0];
  if (first.length <= 70) return first.replace(/[.:;]$/, "");
  const cut = s.slice(0, 70);
  return cut.slice(0, cut.lastIndexOf(" ") > 30 ? cut.lastIndexOf(" ") : 70) + "…";
}

// The summary as readable plain text (for copying, WhatsApp and email).
export function summaryPlain(text) {
  return parseSummary(text).map((sec) => [
    sec.title.toUpperCase(),
    ...sec.paras,
    ...sec.items.map((it) => (it.guessed ? it.full.join("\n") : [it.title, ...it.paras].join("\n"))),
  ].join("\n\n")).join("\n\n");
}

export function safeName(s) {
  return String(s || "shiur").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 90) || "shiur";
}

export function sefariaUrl(ref) {
  return "https://www.sefaria.org/" + encodeURI(ref.trim().replace(/ /g, "_"));
}
