// The PDF of a notebook (or of one shiur), in the site's own look.
//
// Each shiur is laid out by the browser in a hidden page with the site's stylesheets
// (style.css, site.css, then notebook.css), using the same elements the tabs use. The place of
// every word, box and line is then read off that page and written in the PDF as real text and
// shapes, in the same fonts and colours. So a change to the site's look shows in the PDF too.
//
// Fonts: FrankRuhl is the site's own. The site's English is in fonts of the reader's device
// (Georgia, the system font), which can't be put in a file: the PDF has Gelasio, made to
// Georgia's measures, and Inter. They are in fonts/nb/, cut down to the letters needed.

import { formatTs, formatDate, appendMixed, isRtl, parseSummary, sefariaUrl } from "./text.js";
import { parseTalmidText } from "./gemini.js";
import { essayView } from "./essay.js";
import { renderCard } from "./chart.js";
import { chartPictures } from "./chartimg.js";

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const mixed = (tag, cls, text) => { const e = el(tag, cls); appendMixed(e, text); return e; };

// ------------------------------------------------------------ the material, as the tabs show it

export const KINDS = {
  essay: { c: "gold", label: "Essay" }, summary: { c: "indigo", label: "Summary" }, talmid: { c: "teal", label: "תלמיד מובהק" },
  chart: { c: "purple", label: "Flow Charts" }, sources: { c: "green", label: "מראה מקומות" }, transcript: { c: "blue", label: "Transcript" },
};
const NONE = { essay: "No essay yet.", summary: "No summary yet.", talmid: "No תלמיד מובהק notes yet.", chart: "No flow charts yet.", sources: "No sources listed yet.", transcript: "No transcript." };
export const has = (s, k) => ({ essay: s.essay, summary: s.summary, talmid: s.talmid, chart: s.chart && s.chart.charts && s.chart.charts.length,
  sources: s.mekorot && s.mekorot.length, transcript: s.segments && s.segments.length })[k];

const VIEW = {
  essay: (s) => essayView(s.essay),
  summary(s) {
    const box = el("div", "sumview");
    box.dir = "auto";
    for (const sec of parseSummary(s.summary)) {
      const d = el("details", "sum-sec"); d.open = true;
      const head = el("summary");
      head.appendChild(mixed("b", "", sec.title));
      if (sec.items.length) head.appendChild(el("span", "sum-n", String(sec.items.length)));
      const inner = el("div", "sum-inner");
      for (const p of sec.paras) inner.appendChild(mixed("p", "sum-p", p));
      for (const it of sec.items) {
        const di = el("details", "sum-item"); di.open = true;
        const hs = el("summary"); hs.appendChild(mixed("b", "", it.title));
        const body = el("div", "sum-body");
        for (const p of it.paras) body.appendChild(mixed("p", "sum-p", p));
        di.append(hs, body);
        inner.appendChild(di);
      }
      d.append(head, inner);
      box.appendChild(d);
    }
    return box;
  },
  talmid(s) {
    const box = el("div", "talmid");
    box.dir = isRtl(s.talmid) ? "rtl" : "ltr";
    for (const sec of parseTalmidText(s.talmid)) {
      const d = el("section", "tm-sec");
      if (sec.title) {
        const h = el("h3");
        if (sec.time != null) h.appendChild(el("span", "timebtn", formatTs(sec.time)));
        h.appendChild(mixed("span", "", sec.title));
        d.appendChild(h);
      }
      const ul = el("ul");
      for (const p of sec.points) {
        const li = el("li");
        li.appendChild(el("i", "nb-dot"));
        if (p.time != null) li.appendChild(el("span", "timebtn", formatTs(p.time)));
        appendMixed(li, p.text);
        ul.appendChild(li);
      }
      d.appendChild(ul);
      box.appendChild(d);
    }
    return box;
  },
  async chart(s) {
    const box = el("div");
    const charts = s.chart.charts;
    for (let i = 0; i < charts.length; i++) {
      const c = charts[i];
      if (c.kind !== "card") {
        // an older flow chart: as a picture
        for (const p of await chartPictures([c])) for (const sl of p.slices) {
          const im = el("div", "nb-img"); im.style.height = Math.round(sl.h * 720 / sl.w) + "px"; im._jpeg = sl.bytes; box.appendChild(im);
        }
        continue;
      }
      const d = renderCard(c, i + 1, { open: true });
      d.querySelectorAll(".kc-time").forEach((b) => b.prepend(el("i", "nb-play", "▶ ")));
      d.querySelectorAll(".kc-fork").forEach((f) => { f.append(el("i", "nb-l v")); if (!f.classList.contains("one")) f.append(el("i", "nb-l h")); });
      d.querySelectorAll(".kc-br").forEach((b) => b.append(el("i", "nb-l")));
      d.querySelectorAll(".kc-res").forEach((r) => r.append(el("i", "nb-arrow", "↓")));
      box.appendChild(d);
    }
    return box;
  },
  sources(s) {
    const ol = el("ol", "mekorot");
    s.mekorot.forEach((m, i) => {
      const li = el("li"), row = el("div", "makor");
      const linked = m.ref && m.checked;
      const cited = el(linked ? "a" : "div", "makor-cited", m.cited);
      cited.lang = "he";
      if (linked) cited.href = sefariaUrl(m.ref);
      const sub = el("div", "makor-sub");
      if (m.note) sub.appendChild(mixed("span", "", m.note));
      const time = el("span", "makor-time");
      if (m.time != null) time.appendChild(el("span", "timebtn", "▶ " + formatTs(m.time)));
      row.append(el("span", "makor-n", String(i + 1)), cited, time, sub);
      li.appendChild(row);
      ol.appendChild(li);
    });
    return ol;
  },
  transcript(s) {
    const box = el("div");
    for (const seg of s.segments) {
      const row = el("div", "para"), text = el("span", "para-text");
      text.dir = isRtl(seg.text) ? "rtl" : "ltr";
      if (seg.speaker) text.appendChild(el("span", "speaker", seg.speaker + ":"));
      if (seg.speaker) text.append(" ");
      appendMixed(text, seg.text);
      row.append(el("span", "para-ts", formatTs(seg.start)), text);
      box.appendChild(row);
    }
    return box;
  },
};

export const shiurBits = (s) => [s.saved_at ? formatDate(s.saved_at) : "", s.duration ? formatTs(s.duration) : ""].filter(Boolean).join(" · ");

// one shiur's panels: [{ k, label }] one under the other
async function shiurNode(item) {
  const { s, kinds } = item, box = el("div");
  const ledByEssay = kinds[0].k === "essay" && s.essay;
  for (let i = 0; i < kinds.length; i++) {
    const { k, label } = kinds[i];
    const panel = el("div", "nb-panel c-" + KINDS[k].c);
    if (i === 0 && !ledByEssay) {
      panel.appendChild(mixed("h1", "nb-h1", s.title || "Shiur"));
      panel.appendChild(el("p", "nb-meta", shiurBits(s)));
    }
    if (i === 0 && ledByEssay && s.title) panel.appendChild(el("p", "nb-which", s.title));
    if (label) panel.appendChild(mixed("div", "nb-label", KINDS[k].label));
    panel.appendChild(has(s, k) ? await VIEW[k](s) : el("p", "nb-none", NONE[k]));
    box.appendChild(panel);
  }
  return box;
}

function frontNode(doc) {
  const box = el("div", "nb-front");
  box.append(mixed("h1", "", doc.title), mixed("p", "nb-meta", doc.sub));
  if (doc.about) box.append(el("p", "nb-meta", doc.about));
  box.append(el("div", "nb-contents", "Contents"));
  for (const e of doc.entries) {
    const g = el("div", "nb-entry"), row = el("div", "nb-toc" + (e.part ? " part" : ""));
    if (!e.part) row.appendChild(el("span", "n", e.n + "."));
    const t = el("span", "t", e.title);
    t.dir = isRtl(e.title) ? "rtl" : "ltr";
    const p = el("span", "p", "000");
    p._page = e.anchor;
    row._link = e.anchor;
    row.append(t, el("span", "d"), p);
    g.appendChild(row);
    if (e.daf || e.sub) {
      const sub = el("div", "nb-tocsub");
      if (e.daf) { const d = el("span", "daf", e.daf); d.dir = "rtl"; sub.appendChild(d); }
      if (e.sub) appendMixed(sub, e.sub);
      g.appendChild(sub);
    }
    box.appendChild(g);
  }
  return box;
}

// ------------------------------------------------------------ the hidden page

let framePromise = null;
function frame() {
  if (!framePromise) {
    framePromise = (async () => {
      const f = document.createElement("iframe");
      f.setAttribute("aria-hidden", "true");
      f.tabIndex = -1;
      // wide, so the site's phone layout doesn't apply
      f.style.cssText = "position:fixed;left:-12000px;top:0;width:1000px;height:1200px;border:0;visibility:hidden;pointer-events:none";
      const css = ["style.css", "site.css", "notebook.css"].map((h) => `<link rel="stylesheet" href="${new URL(h, location.href.split("#")[0]).href}">`).join("");
      f.srcdoc = `<!DOCTYPE html><html lang="en"><head>${css}</head><body><div class="nb"></div></body></html>`;
      await new Promise((ok, no) => { f.onload = ok; f.onerror = no; document.body.appendChild(f); });
      const d = f.contentDocument;
      await Promise.all(["400 16px NBSans", "600 16px NBSans", "700 16px NBSans", "400 16px NBSerif", "700 16px NBSerif", "italic 400 16px NBSerif",
        "400 16px FrankRuhl", "700 16px FrankRuhl"].map((x) => d.fonts.load(x, "Aא")));
      return f;
    })().catch((e) => { framePromise = null; throw e; });
  }
  return framePromise;
}

// ------------------------------------------------------------ fonts

const FILES = ["Sans-400", "Sans-600", "Sans-700", "Serif-400", "Serif-700", "Serif-400i", "Heb-400", "Heb-600", "Heb-700"];
let pdfReady = null;
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src; s.onload = resolve; s.onerror = () => reject(new Error("Could not load " + src));
    document.head.appendChild(s);
  });
}
export async function fontBytes(name) { return new Uint8Array(await (await fetch(`fonts/nb/${name}.ttf`)).arrayBuffer()); }
function b64(buf) {
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return btoa(bin);
}
// Loads jsPDF and the fonts once (started early so a Send click stays fast).
export function preloadPdf() {
  if (!pdfReady) {
    pdfReady = (async () => {
      const [fonts] = await Promise.all([
        Promise.all(FILES.map(async (n) => [n, b64(await fontBytes(n))])),
        window.jspdf ? null : loadScript("vendor/jspdf.umd.min.js"), frame(),
      ]);
      return { jsPDF: window.jspdf.jsPDF, fonts };
    })().catch((e) => { pdfReady = null; throw e; });
  }
  return pdfReady;
}
const FAMILY = { NBSans: "Sans", NBSerif: "Serif", FrankRuhl: "Heb" };
function fontFor(fam, weight, italic) {
  if (fam === "Serif") return italic && weight < 600 ? "Serif-400i" : weight < 600 ? "Serif-400" : "Serif-700";
  return fam + (weight < 550 ? "-400" : weight < 650 ? "-600" : "-700");
}

// ------------------------------------------------------------ reading the page

const EMOJI = /(?:\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}])(?:️|‍|[\u{1F3FB}-\u{1F3FF}]|\p{Extended_Pictographic})*/uy;
const TEXTY = /[←-⇿■-◿™©®]/;   // ▶ ↓ ↗: letters of the font, not pictures
const HEBREW = /[֐-׿]/;
const MIRROR = { "(": ")", ")": "(", "[": "]", "]": "[", "{": "}", "}": "{", "<": ">", ">": "<", "“": "”", "”": "“", "«": "»", "»": "«" };

// a computed colour -> [r, g, b] on white paper, or null if it can't be seen
function colour(c, opacity = 1) {
  let m = c.match(/^rgba?\(([^)]+)\)/), v, a;
  if (m) { v = m[1].split(/[\s,/]+/).filter(Boolean).map(Number); a = v.length > 3 ? v[3] : 1; }
  else if ((m = c.match(/^color\(srgb ([^)]+)\)/))) { v = m[1].split(/[\s/]+/).filter(Boolean).map(Number); a = v.length > 3 ? v[3] : 1; v = v.map((x) => x * 255); }
  else return null;
  a *= opacity;
  if (!(a > 0.004)) return null;
  return v.slice(0, 3).map((x) => Math.round(255 - (255 - x) * a));
}

// Every box, word and picture in root: { boxes, words, solid }, in px from root's top left.
// solid: [top, bottom] stretches no page may end in.
function read(root, win, glyphs) {
  const o = root.getBoundingClientRect(), ox = o.left, oy = o.top;
  const boxes = [], words = [], solid = [];
  const ctx = (read.ctx = read.ctx || win.document.createElement("canvas").getContext("2d"));
  const ascents = (read.ascents = read.ascents || new Map());
  const range = win.document.createRange();
  const keep = (a, b) => { if (b > a) solid.push([a - oy, b - oy]); };

  const walk = (e, opacity, linkUrl) => {
    const cs = win.getComputedStyle(e);
    if (cs.display === "none") return;
    opacity *= Number(cs.opacity);
    if (e.tagName === "A" && /^https?:/.test(e.href) && !(e.getAttribute("href") || "").startsWith("#")) linkUrl = e.href;
    const r = e.getBoundingClientRect();
    // the element's own box
    const bg = colour(cs.backgroundColor, opacity);
    const side = (s) => { const w = parseFloat(cs[`border${s}Width`]), st = cs[`border${s}Style`]; const c = w > 0 && st !== "none" && st !== "hidden" ? colour(cs[`border${s}Color`], opacity) : null; return c ? { w, c, st } : null; };
    const b = [side("Top"), side("Right"), side("Bottom"), side("Left")];
    if (bg || b.some(Boolean)) {
      const rad = (k, q) => { const v = cs[`border${k}Radius`].split(" ")[0]; return Math.min(/%$/.test(v) ? parseFloat(v) / 100 * q.width : parseFloat(v) || 0, q.width / 2, q.height / 2); };
      for (const q of cs.display === "inline" ? e.getClientRects() : [r]) {
        if (q.width <= 0) continue;
        boxes.push({ x: q.left - ox, y: q.top - oy, w: q.width, h: q.height, bg, b, r: [rad("TopLeft", q), rad("TopRight", q), rad("BottomRight", q), rad("BottomLeft", q)] });
      }
    }
    if (e._jpeg) { boxes.push({ x: r.left - ox, y: r.top - oy, w: r.width, h: r.height, jpeg: e._jpeg }); keep(r.top, r.bottom); }
    if (e._link != null) words.push({ link: e._link, x: r.left - ox, y: r.top - oy, w: r.width, h: r.height });
    if (e._page != null) { words.push({ page: e._page, x: r.right - ox, y: r.top - oy, h: r.height, size: parseFloat(cs.fontSize) }); return; }
    // what stays together on a page
    const lh = parseFloat(cs.lineHeight) || 24, cl = e.classList;
    if (/^H[1-6]$/.test(e.tagName) || e.tagName === "SUMMARY" || cl.contains("nb-label") || cl.contains("nb-which") || cl.contains("kc-case") || cl.contains("nb-none")) keep(r.top, r.bottom + (cl.contains("nb-none") ? 0 : 70));
    else if (cl.contains("es-title") || cl.contains("es-daf") || cl.contains("es-sub") || cl.contains("nb-meta")) keep(r.top, r.bottom + 70);
    else if (["kc-q", "kc-op", "kc-res", "makor", "nb-entry"].some((c) => cl.contains(c))) keep(r.top, r.bottom);
    else if (cl.contains("kc")) { if (r.height < 900) keep(r.top, r.bottom); }
    else if (["P", "LI", "BLOCKQUOTE"].includes(e.tagName) || cl.contains("para-text")) {
      if (r.height < lh * 3.5 || (e.tagName === "BLOCKQUOTE" && r.height < 260)) keep(r.top, r.bottom);
      else { keep(r.top, r.top + 2 * lh - 2); keep(r.bottom - 2 * lh + 2, r.bottom); }
    }
    for (const n of e.childNodes) {
      if (n.nodeType === 1) walk(n, opacity, linkUrl);
      else if (n.nodeType === 3 && n.data.trim()) text(n, cs, opacity, linkUrl);
    }
  };

  const text = (n, cs, opacity, url) => {
    const s = n.data, color = colour(cs.color, opacity);
    if (!color) return;
    const size = parseFloat(cs.fontSize), weight = Number(cs.fontWeight) || 400, italic = cs.fontStyle !== "normal";
    const fams = cs.fontFamily.split(",").map((f) => FAMILY[f.trim().replace(/["']/g, "")]).filter(Boolean);
    if (!fams.length) fams.push("Sans", "Heb");
    const fontOf = (ch) => { const cp = ch.codePointAt(0); return fams.concat("Sans", "Heb").map((f) => fontFor(f, weight, italic)).find((f) => glyphs(f, cp)); };
    const rtl = cs.direction === "rtl", anyHeb = HEBREW.test(s);
    // the line of letters, below the top of the text's own rectangle
    const first = cs.fontFamily + "|" + size + "|" + weight + "|" + cs.fontStyle;
    if (!ascents.has(first)) { ctx.font = `${cs.fontStyle} ${weight} ${size}px ${cs.fontFamily}`; ascents.set(first, Math.round(ctx.measureText("x").fontBoundingBoxAscent)); }
    const asc = ascents.get(first);
    const put = (str, q, width) => {
      const font = fontOf(str[0] === "(" ? str[str.length - 1] : str[0]) || fontOf(str[0]);
      if (font) words.push({ t: str, x: q.left - ox, y: q.top - oy, h: q.height, w: width, base: q.top - oy + asc, size, font, color, url, slant: italic && !font.startsWith("Serif") });
      solid.push([q.top - oy, q.bottom - oy]);
    };
    const rectOf = (a, b) => { range.setStart(n, a); range.setEnd(n, b); const q = range.getClientRects(); return q.length ? q[q.length - 1] : null; };

    for (const m of s.matchAll(/\S+/g)) {
      const a = m.index, word = m[0];
      if (!anyHeb && !rtl && /^[\x21-\x7E¡-ɏ‐-‧‰-›]+$/.test(word)) {
        range.setStart(n, a); range.setEnd(n, a + word.length);
        const qs = range.getClientRects();
        if (qs.length === 1) { put(word, qs[0], qs[0].width); continue; }
      }
      // letter by letter, in the order the browser put them in
      const cells = [];
      for (let i = 0; i < word.length;) {
        EMOJI.lastIndex = i;
        const em = EMOJI.exec(word);
        const ch = em && !/^[\d#*]/.test(em[0]) && !TEXTY.test(em[0]) ? em[0] : String.fromCodePoint(word.codePointAt(i));
        let len = ch.length;
        while (i + len < word.length && /[֑-ׇֽֿׁׂׅׄ̀-ͯ️]/.test(word[i + len])) len++;
        const full = word.slice(i, i + len), q = rectOf(a + i, a + i + len);
        i += len;
        if (!q || /^[​-‏‪-‮⁠-⁩️]+$/.test(full)) continue;
        if (ch === (em && em[0]) && !TEXTY.test(ch)) { words.push({ emoji: ch, x: q.left - ox, y: q.top - oy, h: q.height, w: q.width, size }); solid.push([q.top - oy, q.bottom - oy]); continue; }
        cells.push({ t: full.replace(/️/g, ""), q });
      }
      cells.forEach((c, i) => {
        if (!MIRROR[c.t]) return;
        const p = cells[i - 1], x = cells[i + 1];
        const back = p && p.q.top === c.q.top ? p.q.left > c.q.left : x && x.q.top === c.q.top ? x.q.left < c.q.left : rtl;
        if (back) c.t = MIRROR[c.t];
      });
      // neighbours in one font are written together
      cells.sort((x, y) => x.q.top - y.q.top || x.q.left - y.q.left);
      let run = null;
      const flush = () => { if (run) put(run.t, run.q, run.end - run.q.left); run = null; };
      for (const c of cells) {
        const f = fontOf(c.t);
        if (run && run.f === f && run.q.top === c.q.top && Math.abs(run.end - c.q.left) < 0.6) { run.t += c.t; run.end = c.q.right; }
        else { flush(); run = { t: c.t, q: c.q, f, end: c.q.right }; }
      }
      flush();
    }
  };
  walk(root, 1, null);
  return { boxes, words, solid: solid.sort((x, y) => x[0] - y[0]), height: root.getBoundingClientRect().height };
}

// An emoji as a PNG, drawn with the device's own colour emoji font (cached).
const emojiCache = new Map();
function emojiImage(e) {
  if (emojiCache.has(e)) return emojiCache.get(e);
  let url = null;
  try {
    const c = document.createElement("canvas");
    c.width = c.height = 72;
    const x = c.getContext("2d");
    x.font = '60px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", "Twemoji Mozilla", sans-serif';
    x.textAlign = "center"; x.textBaseline = "middle";
    x.fillText(e, 36, 40);
    url = c.toDataURL("image/png");
  } catch {}
  emojiCache.set(e, url);
  return url;
}

// ------------------------------------------------------------ writing the PDF

const M = 54;   // margins, in points
// doc: { title, sub, entries, items } from buildDoc() in export.js -> a Blob
export async function notebookPdf(doc) {
  const { jsPDF, fonts } = await preloadPdf();
  const f = await frame(), win = f.contentWindow, host = win.document.querySelector(".nb");
  const pdf = new jsPDF({ unit: "pt", format: "a4", compress: true });
  for (const [n, data] of fonts) { pdf.addFileToVFS(n + ".ttf", data); pdf.addFont(n + ".ttf", n, "normal"); }
  pdf.setProperties({ title: doc.title });
  const W = pdf.internal.pageSize.getWidth(), H = pdf.internal.pageSize.getHeight();
  const S = (W - 2 * M) / 720, PH = (H - 2 * M) / S;   // points per px; a page's height in px
  const cmaps = {};
  const glyphs = (font, cp) => {
    if (!cmaps[font]) { pdf.setFont(font, "normal"); cmaps[font] = pdf.getFont().metadata; }
    return cmaps[font].characterToGlyph(cp);
  };
  const startPage = [], later = [];
  let y = 0;   // where the next thing goes on the last page, in px
  const VISUAL = { isInputVisual: true, isOutputVisual: true, isInputRtl: false, isOutputRtl: false };
  const pages = () => pdf.getNumberOfPages();
  const newPage = () => { pdf.addPage(); y = 0; };

  // a box with round corners, clockwise from the top left
  const path = (x, yy, w, h, r, style) => {
    const k = 0.4477, [a, b, c, d] = r;
    pdf.lines([[w - a - b, 0], [b * (1 - k), 0, b, b * k, b, b], [0, h - b - c], [0, c * (1 - k), -c * k, c, -c, c],
      [-(w - c - d), 0], [-d * (1 - k), 0, -d, -d * k, -d, -d], [0, -(h - d - a)], [0, -a * (1 - k), a * k, -a, a, -a]], x + a, yy, [1, 1], style, true);
  };
  const X = (v) => M + v * S;
  function drawBox(b, t0, t1, top) {
    const cutT = b.y < t0 - 0.5, cutB = b.y + b.h > t1 + 0.5;
    const ya = Math.max(b.y, t0), yb = Math.min(b.y + b.h, t1);
    if (yb <= ya) return;
    const x = X(b.x), yy = top + (ya - t0) * S, w = b.w * S, h = (yb - ya) * S;
    if (b.jpeg) { pdf.addImage(b.jpeg, "JPEG", x, yy, w, h, undefined, "FAST"); return; }
    const r = [cutT ? 0 : b.r[0] * S, cutT ? 0 : b.r[1] * S, cutB ? 0 : b.r[2] * S, cutB ? 0 : b.r[3] * S];
    if (b.bg) { pdf.setFillColor(...b.bg); path(x, yy, w, h, r, "F"); }
    const [t, ri, bo, l] = b.b, all = b.b.every(Boolean);
    // sides alike (but maybe a thicker, coloured top): one outline
    const base = all && [ri, bo, l].every((q) => q.w === ri.w && String(q.c) === String(ri.c)) ? ri : null;
    if (base && !cutT && !cutB) {
      const lw = base.w * S;
      pdf.setDrawColor(...base.c); pdf.setLineWidth(lw);
      pdf.setLineDashPattern(base.st === "dashed" ? [3 * S, 3 * S] : [], 0);
      path(x + lw / 2, yy + lw / 2, w - lw, h - lw, r.map((q) => Math.max(0, q - lw / 2)), "S");
      pdf.setLineDashPattern([], 0);
      if (t.w !== base.w || String(t.c) !== String(base.c)) { pdf.setFillColor(...t.c); const in_ = r[0] * 0.35; pdf.rect(x + in_, yy, w - 2 * in_, t.w * S, "F"); }
      return;
    }
    const line = (q, x1, y1, w1, h1) => {
      if (!q) return;
      if (q.st === "dotted" && h1 < w1) { pdf.setDrawColor(...q.c); pdf.setLineWidth(h1); pdf.setLineDashPattern([h1, 3 * h1], 0); pdf.line(x1, y1 + h1 / 2, x1 + w1, y1 + h1 / 2); pdf.setLineDashPattern([], 0); return; }
      pdf.setFillColor(...q.c); pdf.rect(x1, y1, w1, h1, "F");
    };
    if (!cutT) line(t, x, yy, w, t ? t.w * S : 0);
    if (!cutB) line(bo, x, yy + h - (bo ? bo.w * S : 0), w, bo ? bo.w * S : 0);
    const side = (q, left) => {
      if (!q) return;
      const ra = cutT ? 0 : r[left ? 0 : 1], rb = cutB ? 0 : r[left ? 3 : 2];
      line(q, left ? x : x + w - q.w * S, yy + ra * 0.5, q.w * S, h - (ra + rb) * 0.5);
    };
    side(l, true); side(ri, false);
  }
  let font = "", size = 0, ink = "";
  const setText = (fnt, sz, c) => {
    if (fnt !== font || pdf.getFont().fontName !== fnt) { pdf.setFont(fnt, "normal"); font = fnt; }
    if (sz !== size) { pdf.setFontSize(sz); size = sz; }
    if (String(c) !== ink) { pdf.setTextColor(...c); ink = String(c); }
  };
  const SLANT = new pdf.Matrix(1, 0, 0.2, 1, 0, 0);
  function drawWord(w, t0, top) {
    const yy = (v) => top + (v - t0) * S;
    if (w.link != null || w.page != null) { later.push({ ...w, on: pages(), top: yy(w.y) }); return; }
    if (w.emoji) {
      const img = emojiImage(w.emoji), sz = Math.min(w.w, w.size * 1.15) * S;
      if (img) pdf.addImage(img, "PNG", X(w.x) + (w.w * S - sz) / 2, yy(w.y + w.h / 2) - sz / 2, sz, sz, w.emoji, "FAST");
      return;
    }
    setText(w.font, w.size * S, w.color);
    // (the slant also moves the text right, by its height on the page: taken off here)
    if (w.slant) pdf.text(w.t, X(w.x) - 0.2 * (H - yy(w.base)), yy(w.base), { ...VISUAL, angle: SLANT });
    else pdf.text(w.t, X(w.x), yy(w.base), VISUAL);
    if (w.url) pdf.link(X(w.x), yy(w.y), w.w * S, w.h * S, { url: w.url });
  }

  // lays a node out, and writes it from here on, page by page
  async function add(node) {
    host.replaceChildren(node);
    const got = read(node, win, glyphs);
    host.replaceChildren();
    let t0 = 0;
    const total = got.height, starts = got.solid.map((s) => s[0]);
    for (;;) {
      const room = PH - y;
      let cut = total;
      if (total - t0 > room + 0.5) {
        cut = t0 + room;
        for (let moved = true; moved;) {
          moved = false;
          for (const [a, b] of got.solid) {
            if (a >= cut) break;
            if (b > cut + 0.5 && a < cut - 0.5 && b - a < PH) { cut = a; moved = true; break; }
          }
        }
        if (cut <= t0 + 1) {
          if (y > 0) { newPage(); continue; }
          cut = t0 + room;
        }
      }
      const top = M + y * S;
      for (const b of got.boxes) if (b.y < cut && b.y + b.h > t0) drawBox(b, t0, cut, top);
      for (const w of got.words) if (w.y + w.h / 2 >= t0 && w.y + w.h / 2 < cut) drawWord(w, t0, top);
      if (cut >= total) { y += total - t0; return; }
      newPage();
      // the space between paragraphs isn't carried over to the new page
      const next = starts.find((a) => a >= cut - 0.5);
      t0 = next != null && next - cut < 60 ? Math.max(cut, next - 2) : cut;
    }
  }

  let fresh = true;
  if (doc.entries) { await add(frontNode(doc)); newPage(); }
  for (const [i, it] of doc.items.entries()) {
    if (doc.progress) doc.progress(i);
    if (it.part) {
      if (y > 0) newPage();
      startPage[it.anchor] = pages();
      const n = mixed("div", "nb-part", it.part);
      n.style.height = Math.floor(PH - 60) + "px";
      await add(n);
      newPage();
      fresh = true;
      continue;
    }
    const node = await shiurNode(it);
    // the next shiur goes on this page if its title and a few lines fit, else on a new one
    if (!fresh && y > PH - 260) newPage();
    if (it.anchor != null) startPage[it.anchor] = pages();
    await add(node);
    fresh = false;
    // let the page breathe (and the "Preparing…" note show) between shiurim
    await new Promise((ok) => setTimeout(ok));
  }

  if (doc.about && !doc.entries) await add(el("p", "nb-meta", doc.about));

  // the contents' page numbers and links, now that they are known
  for (const w of later) {
    pdf.setPage(w.on);
    if (w.link != null) { if (startPage[w.link]) pdf.link(X(w.x), w.top, w.w * S, w.h * S, { pageNumber: startPage[w.link] }); continue; }
    const t = String(startPage[w.page] || "");
    font = ""; size = 0; ink = "";
    setText("Sans-400", w.size * S, [30, 28, 26]);
    pdf.text(t, X(w.x), w.top + w.h * S * 0.77, { align: "right" });
  }
  const n = pages();
  for (let i = 1; i <= n; i++) {
    pdf.setPage(i);
    pdf.setFont("Sans-400", "normal"); pdf.setFontSize(8); pdf.setTextColor(108, 104, 98);
    pdf.text(`${i} / ${n}`, W / 2, H - 26, { align: "center" });
  }
  return pdf.output("blob");
}
