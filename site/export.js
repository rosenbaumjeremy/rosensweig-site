import { essayHead } from "./essay.js";
// Export: one or more shiurim -> Word (.docx) or PDF, then download or send.
//
// Both formats are built from the same simple document model:
//   { title, blocks: [{ k, text, ... }] }
//   k = "title" | "h1" | "h2" | "p" | "meta" | "daf" | "src" | "break" | "sep" (a rule and some space)
//       | "section" (a page with only the name of a part of the notebook)
// Word files are written by hand (a few XML parts in a zip, no library).
// PDFs use jsPDF (site/vendor) with the Alef font, which has Hebrew and Latin;
// jsPDF's bidi engine puts Hebrew runs in visual order line by line.

import { formatTs, formatDate, splitMixed, isRtl, safeName, sefariaUrl, parseSummary } from "./text.js";
import { parseTalmidText } from "./gemini.js";
import { TYPES } from "./chart.js";
import { chartPictures } from "./chartimg.js";

// ------------------------------------------------------------ document model

// shiurim: [{ title, saved_at, duration, model, summary, talmid, mekorot, chart, segments }]
// include: { summary, talmid, chart, chartPlace ("each" | "appendix"), sources, transcript }
//
// A notebook with one kind of material runs shiur after shiur. With several kinds it is in
// parts (all the essays, then all the summaries…), each opened by a page that only says
// "Essays", "Summaries", "Notes"…. The מראה מקומות, and the flow charts placed "after each
// shiur", go with the summaries (or with the first other part there is).
const PARTS = { essay: "Essays", summary: "Summaries", talmid: "Notes", transcript: "Transcripts", chart: "Flow Charts", sources: "מראה מקומות" };
export function buildDoc(shiurim, include, docTitle) {
  const blocks = [];
  const many = shiurim.length > 1;
  // in a notebook the visual summaries can go after each shiur or all together at the end
  const appendix = many && include.chart && include.chartPlace === "appendix";
  const main = ["essay", "summary", "talmid", "transcript"].filter((k) => include[k]);
  const extra = [include.chart && !appendix && "chart", include.sources && "sources"].filter(Boolean);
  const host = ["summary", "talmid", "transcript", "essay"].find((k) => include[k]);

  if (!many) {
    const s = shiurim[0] || {};
    if (main.length === 1 && include.essay && s.essay) essayTop(s, blocks, { k: "title" });
    else {
      blocks.push({ k: "title", text: s.title || "Shiur" });
      blocks.push({ k: "meta", text: shiurBits(s) });
      if (include.essay && s.essay) essayTop(s, blocks, { k: "h3" }, false);
    }
    if (include.essay) {
      if (s.essay) essayBlocks(s.essay, blocks);
      else blocks.push({ k: "meta", text: "No essay yet." });
    }
    for (const k of ["summary", "talmid", "chart", "sources", "transcript"]) if (include[k]) MATERIAL[k](s, blocks, { many });
    return { title: s.title || docTitle, blocks };
  }

  // the parts: [{ name, kinds }], the first kind being the one the part is called by
  const parts = main.map((k) => ({ name: PARTS[k], kinds: k === host ? [k, ...extra] : [k] }));
  if (!main.length && extra.length) parts.push({ name: PARTS[extra[0]], kinds: extra });
  if (appendix) parts.push({ name: PARTS.chart, kinds: ["chart"] });
  const divided = parts.length > 1;

  // front page: a table of contents (page numbers are filled in by the PDF writer)
  const what = [include.essay && "essays", include.summary && "summaries", include.talmid && "תלמיד מובהק", include.chart && "flow charts", include.sources && "מראה מקומות", include.transcript && "transcripts"]
    .filter(Boolean).join(" · ");
  const entries = [];
  blocks.push({ k: "toc", title: docTitle, sub: `${shiurim.length} shiurim · ${what} · ${formatDate(new Date().toISOString())}`, entries });

  for (const part of parts) {
    if (divided) {
      blocks.push({ k: "section", text: part.name, anchor: entries.length });
      entries.push({ title: part.name, part: true });
    }
    shiurim.forEach((s, i) => {
      // the shiurim run on: only the first starts a new page (after the contents or the
      // part's page); the others follow under a rule, to keep the page count down
      blocks.push({ k: i === 0 ? "break" : "sep" });
      const anchor = entries.length;
      if (part.kinds[0] === "essay" && s.essay) {
        const { title, daf } = essayHead(s.essay);
        entries.push({ n: i + 1, title: title || s.title || "Shiur", daf, sub: s.title || "" });
        essayTop(s, blocks, { k: "h1", anchor });
        essayBlocks(s.essay, blocks);
      } else {
        entries.push({ n: i + 1, title: s.title || "Shiur", sub: [shiurBits(s), s.mekorot && s.mekorot.length ? `${s.mekorot.length} מקורות` : ""].filter(Boolean).join(" · ") });
        blocks.push({ k: "h1", text: s.title || "Shiur", anchor });
        blocks.push({ k: "meta", text: shiurBits(s) });
        if (part.kinds[0] === "essay") blocks.push({ k: "meta", text: "No essay yet." });
      }
      part.kinds.forEach((k, n) => {
        // the part's own page already says what it is
        if (k !== "essay") MATERIAL[k](s, blocks, { many, head: !(divided && n === 0) });
      });
    });
  }
  return { title: docTitle, blocks };
}
const shiurBits = (s) => [s.saved_at ? formatDate(s.saved_at) : "", s.duration ? formatTs(s.duration) : ""].filter(Boolean).join(" · ");

// an essay's heading: its Hebrew title, the דף it is on, and which shiur it is
function essayTop(s, blocks, h, withShiur = true) {
  const { title, daf } = essayHead(s.essay);
  blocks.push({ ...h, text: title || s.title || "Shiur", rtl: true });
  if (daf) blocks.push({ k: "daf", text: daf, rtl: true });
  if (withShiur && s.title) blocks.push({ k: "meta", text: s.title });
}

// each kind of material of one shiur; head: false leaves out its heading
const MATERIAL = {
  summary(s, blocks, { head = true }) {
    if (head) blocks.push({ k: "h2", text: "Summary" });
    if (!s.summary) { blocks.push({ k: "meta", text: "No summary yet." }); return; }
    for (const sec of parseSummary(s.summary)) {
      blocks.push({ k: "h3", text: sec.title });
      for (const p of sec.paras) blocks.push({ k: "p", text: p });
      for (const it of sec.items) {
        if (!it.guessed) blocks.push({ k: "pt", text: it.title });
        for (const p of it.guessed ? it.full : it.paras) blocks.push({ k: "p", text: p });
      }
    }
  },
  talmid(s, blocks, { head = true }) {
    if (head) blocks.push({ k: "h2", text: "תלמיד מובהק" });
    if (!s.talmid) { blocks.push({ k: "meta", text: "No תלמיד מובהק notes yet." }); return; }
    // every note follows the language of the notes as a whole (an English note full of
    // Hebrew words still reads left to right)
    const rtl = isRtl(s.talmid);
    for (const sec of parseTalmidText(s.talmid)) {
      if (sec.title) blocks.push({ k: "h3", text: sec.title, rtl });
      for (const p of sec.points) blocks.push({ k: "p", ts: p.time != null ? formatTs(p.time) : undefined, text: p.text, rtl });
    }
  },
  chart(s, blocks, { head = true }) {
    if (head) blocks.push({ k: "h2", text: "Visual summary" });
    // drawn as pictures by prepareCharts() (text if that can't be done)
    if (s.chart && s.chart.charts && s.chart.charts.length) blocks.push({ k: "charts", charts: s.chart.charts });
    else blocks.push({ k: "meta", text: "No visual summary yet." });
  },
  sources(s, blocks, { many, head = true }) {
    if (head) blocks.push({ k: "h2", text: "מראה מקומות" });
    if (!s.mekorot || !s.mekorot.length) { blocks.push({ k: "meta", text: "No sources listed yet." }); return; }
    // in a notebook the sources close each shiur as one running paragraph
    if (many) { blocks.push({ k: "srcpara", text: s.mekorot.map((m, n) => `${n + 1}.\u00A0${m.cited}`).join("   •   ") }); return; }
    s.mekorot.forEach((m, n) => blocks.push({
      k: "src", text: `${n + 1}. ${m.cited}`,
      ref: m.ref || "", url: m.ref ? sefariaUrl(m.ref) : "",
      note: [m.note, m.time != null ? formatTs(m.time) : ""].filter(Boolean).join(" · "),
    }));
  },
  transcript(s, blocks, { head = true }) {
    if (head) blocks.push({ k: "h2", text: "Transcript" });
    for (const seg of s.segments || []) {
      blocks.push({ k: "p", ts: formatTs(seg.start), text: (seg.speaker ? seg.speaker + ": " : "") + seg.text });
    }
  },
};

// The essay (site/data/essays/<id>.md) as blocks, after its heading (essayTop): its sections as headings, the
// paragraphs, quotations in Hebrew, and its notes at the end. Footnote marks stay as [n].
function essayBlocks(md, blocks) {
  const plain = (t) => t.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/\*([^*]+)\*/g, "$1").replace(/\[\^(\d+)\]/g, "[$1]").trim();
  const notes = [];
  let para = [];
  const flush = () => { if (para.length) blocks.push({ k: "p", text: plain(para.join(" ")) }); para = []; };
  md.replace(/\r/g, "").split("\n").forEach((l, i) => {
    let m;
    if ((m = l.match(/^\[\^(\d+)\]:\s*(.*)$/))) { flush(); notes.push(`${m[1]}. ${plain(m[2])}`); return; }
    if (!l.trim()) return flush();
    if (/^#\s/.test(l) || (i < 5 && /^דף:/.test(l))) return flush();
    if ((m = l.match(/^##\s+(.*)/))) { flush(); blocks.push({ k: "pt", text: plain(m[1]) }); return; }
    if ((m = l.match(/^\*([^*].*)\*$/)) && i < 4) { flush(); blocks.push({ k: "why", text: plain(m[1]) }); return; }
    if ((m = l.match(/^>\s?(.*)/))) { flush(); blocks.push({ k: "p", text: plain(m[1]), rtl: isRtl(m[1]) }); return; }
    para.push(l.trim());
  });
  flush();
  if (notes.length) {
    blocks.push({ k: "pt", text: isRtl(notes.join(" ")) ? "הערות" : "Notes" });
    blocks.push({ k: "srcpara", text: notes.join("   ") });
  }
}

// The visual summary as text: each study card (question, opinions, נפקא מינה) or,
// for older flow charts, their boxes in order. Emoji are left out: the PDF font has none.
const noEmoji = (t) => String(t || "").replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}]\uFE0F?/gu, "").replace(/\s+/g, " ").trim();
const at = (sec) => (sec != null ? ` (${formatTs(sec)})` : "");
function chartBlocks(charts, blocks) {
  charts.forEach((c, i) => {
    const num = charts.length > 1 ? `${i + 1}. ` : "";
    if (c.kind === "card") {
      blocks.push({ k: "h3", text: num + noEmoji(c.title) });
      if (c.case && c.case !== c.title) blocks.push({ k: "pt", text: noEmoji(c.case) + at(c.time) });
      else if (c.time != null) blocks.push({ k: "why", text: formatTs(c.time) });
      if (c.principle) blocks.push({ k: "why", text: noEmoji(c.principle) });
      const who = (p, n) => noEmoji(p.holders) || (c.positions.length > 1 ? `Opinion ${n + 1}` : "");
      c.positions.forEach((p, n) => {
        const name = who(p, n);
        if (name || p.time != null) blocks.push({ k: "pt", text: (name || "") + at(p.time) });
        blocks.push({ k: "p", text: noEmoji(p.ruling) });
        if (p.reason) blocks.push({ k: "why", text: noEmoji(p.reason) });
      });
      if (c.cases.length) {
        blocks.push({ k: "pt", text: c.positions.length > 1 ? "נפקא מינה" : "למעשה" });
        for (const x of c.cases) {
          blocks.push({ k: "p", text: "• " + noEmoji(x.case) + at(x.time) });
          if (x.outcomes.length) x.outcomes.forEach((o, n) => blocks.push({ k: "why", text: `${who(c.positions[n], n) || "—"}: ${noEmoji(o) || "—"}` }));
          else blocks.push({ k: "why", text: noEmoji(x.shared) });
        }
      }
    } else {
      // an older flow chart: its boxes in order
      if (num || c.title) blocks.push({ k: "h3", text: num + noEmoji(c.title || "Topic") });
      for (const n of c.nodes) blocks.push({ k: "p", text: `${TYPES[n.type] || n.type}: ${noEmoji(n.label)}${at(n.time)}` });
    }
  });
}

// Replaces each visual summary with its pictures (page-sized slices), as in the
// "Visual summary" tab. If they can't be drawn, the cards are written out as text.
export async function prepareCharts(doc) {
  const out = [];
  for (const b of doc.blocks) {
    if (b.k !== "charts") { out.push(b); continue; }
    try {
      const pics = await chartPictures(b.charts);
      for (const p of pics) {
        if (p.kind !== "card" && (pics.length > 1 || p.title)) {
          out.push({ k: "h3", text: (pics.length > 1 ? p.num + ". " : "") + noEmoji(p.title || "Topic") });
        }
        p.slices.forEach((sl) => out.push({ k: "img", ...sl, alt: p.title || "Visual summary" }));
      }
    } catch (e) {
      console.warn("visual summary as text:", e);
      chartBlocks(b.charts, out);
    }
  }
  doc.blocks = out;
  return doc;
}

// ----------------------------------------------------------------- docx

const xmlEsc = (s) => String(s)
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function runs(text, extra = "") {
  return splitMixed(text).map((r) =>
    `<w:r><w:rPr>${extra}${r.heb ? "<w:rtl/>" : ""}</w:rPr><w:t xml:space="preserve">${xmlEsc(r.text)}</w:t></w:r>`
  ).join("");
}

function para(style, inner, rtl) {
  return `<w:p><w:pPr><w:pStyle w:val="${style}"/>${rtl ? "<w:bidi/>" : ""}</w:pPr>${inner}</w:p>`;
}

export function makeDocx(doc) {
  const rels = [];
  const body = [];
  const media = {};
  let pics = 0;
  for (const b of doc.blocks) {
    if (b.k === "img") {
      // a picture as wide as the text (6.67 in), its height in proportion
      pics++;
      const id = "rIdP" + pics, name = `chart${pics}.jpeg`;
      media["word/media/" + name] = b.bytes;
      rels.push(`<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${name}"/>`);
      const cx = 6096000, cy = Math.round(cx * b.h / b.w);
      const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
      body.push(`<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="80" w:after="160"/></w:pPr><w:r><w:drawing>` +
        `<wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${pics}" name="Chart ${pics}" descr="${xmlEsc(b.alt || "")}"/>` +
        `<wp:cNvGraphicFramePr><a:graphicFrameLocks ${A} noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
        `<a:graphic ${A}><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
        `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${pics}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr>` +
        `<pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
        `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>` +
        `</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`);
      continue;
    }
    if (b.k === "break") { body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>'); continue; }
    if (b.k === "section") {
      body.push(`<w:p><w:pPr><w:pStyle w:val="Part"/></w:pPr><w:bookmarkStart w:id="${b.anchor}" w:name="shiur_${b.anchor}"/>${runs(b.text)}<w:bookmarkEnd w:id="${b.anchor}"/></w:p>`);
      continue;
    }
    if (b.k === "sep") {
      body.push('<w:p><w:pPr><w:keepNext/><w:pBdr><w:top w:val="single" w:sz="6" w:space="6" w:color="B8924A"/></w:pBdr>' +
        '<w:spacing w:before="480" w:after="0"/></w:pPr></w:p>');
      continue;
    }
    if (b.k === "toc") {
      body.push(para("Title", runs(b.title), isRtl(b.title)));
      body.push(para("Meta", runs(b.sub), false));
      body.push(para("Heading2", runs("Contents"), false));
      b.entries.forEach((e, i) => {
        const num = e.part ? "" : `<w:r><w:t xml:space="preserve">${e.n}.  </w:t></w:r>`;
        body.push(`<w:p><w:pPr><w:pStyle w:val="${e.part ? "TocPart" : "TocEntry"}"/></w:pPr>${num}` +
          `<w:hyperlink w:anchor="shiur_${i}" w:history="1">${runs(e.title, e.part ? "" : '<w:rStyle w:val="TocLink"/>')}</w:hyperlink></w:p>`);
        // the daf is one right-to-left run, marks and all, so "צ. – צ:" keeps its order
        const daf = e.daf ? `<w:r><w:rPr><w:rtl/></w:rPr><w:t xml:space="preserve">\u200F${xmlEsc(e.daf)}\u200F</w:t></w:r>` : "";
        if (daf || e.sub) body.push(para("TocSub", daf + (daf && e.sub ? runs("  ·  ") : "") + runs(e.sub || ""), false));
      });
      continue;
    }
    if (b.anchor != null) {
      // a bookmark, so the contents page can link here
      body.push(`<w:p><w:pPr><w:pStyle w:val="Heading1"/>${isRtl(b.text) ? "<w:bidi/>" : ""}</w:pPr>` +
        `<w:bookmarkStart w:id="${b.anchor}" w:name="shiur_${b.anchor}"/>${runs(b.text)}<w:bookmarkEnd w:id="${b.anchor}"/></w:p>`);
      continue;
    }
    const style = { title: "Title", h1: "Heading1", h2: "Heading2", h3: "Heading3", pt: "PointTitle", p: "Normal", meta: "Meta", why: "Meta", daf: "Daf" }[b.k];
    if (b.k === "srcpara") { body.push(para("SourcePara", runs(b.text), true)); continue; }
    if (b.k === "src") {
      body.push(para("Source", runs(b.text), true));
      let inner = "";
      if (b.url) {
        const id = "rIdL" + rels.length;
        rels.push(`<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${xmlEsc(b.url)}" TargetMode="External"/>`);
        inner += `<w:hyperlink r:id="${id}"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr><w:t xml:space="preserve">${xmlEsc(b.ref)}</w:t></w:r></w:hyperlink>`;
        if (b.note) inner += runs(" · ");
      }
      if (b.note) inner += runs(b.note);
      if (inner) body.push(para("SourceNote", inner, false));
      continue;
    }
    const lines = String(b.text || "").split("\n");
    for (const line of lines) {
      let inner = b.ts ? `<w:r><w:rPr><w:rStyle w:val="Time"/></w:rPr><w:t xml:space="preserve">[${b.ts}]  </w:t></w:r>` : "";
      inner += runs(line);
      body.push(para(style, inner, b.rtl != null ? b.rtl : !b.ts && isRtl(line)));
    }
  }

  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>${body.join("")}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`;

  const font = (latin, cs) => `<w:rFonts w:ascii="${latin}" w:hAnsi="${latin}" w:cs="${cs}"/>`;
  const sz = (half) => `<w:sz w:val="${half}"/><w:szCs w:val="${half}"/>`;
  const pstyle = (id, name, ppr, rpr) =>
    `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr>${ppr}</w:pPr><w:rPr>${rpr}</w:rPr></w:style>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr>${font("Calibri", "Arial")}<w:color w:val="1E1C1A"/>${sz(23)}</w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
${pstyle("Title", "Title", '<w:spacing w:after="80"/>', `<w:b/><w:bCs/><w:color w:val="16305C"/>${sz(40)}`)}
${pstyle("Heading1", "heading 1", '<w:keepNext/><w:spacing w:before="240" w:after="60"/><w:outlineLvl w:val="0"/>', `<w:b/><w:bCs/><w:color w:val="16305C"/>${sz(32)}`)}
${pstyle("Heading2", "heading 2", '<w:keepNext/><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="2" w:color="B8924A"/></w:pBdr><w:spacing w:before="280" w:after="100"/><w:outlineLvl w:val="1"/>', `<w:b/><w:bCs/><w:color w:val="8A6A2E"/>${sz(26)}`)}
${pstyle("Heading3", "heading 3", '<w:keepNext/><w:spacing w:before="200" w:after="60"/><w:outlineLvl w:val="2"/>', `<w:b/><w:bCs/><w:color w:val="16305C"/>${sz(24)}`)}
${pstyle("PointTitle", "Point title", '<w:keepNext/><w:spacing w:before="120" w:after="20"/>', `<w:b/><w:bCs/>${sz(23)}`)}
${pstyle("Meta", "Meta", '<w:spacing w:after="160"/>', `<w:color w:val="6C6862"/>${sz(19)}`)}
${pstyle("Daf", "Daf", '<w:keepNext/><w:spacing w:after="40"/>', `<w:b/><w:bCs/><w:color w:val="8A6A2E"/>${sz(26)}`)}
${pstyle("Part", "Part of the notebook", '<w:pageBreakBefore/><w:spacing w:before="5600" w:after="0"/><w:jc w:val="center"/><w:outlineLvl w:val="0"/>', `<w:b/><w:bCs/><w:color w:val="16305C"/>${sz(72)}`)}
${pstyle("TocPart", "Contents part", '<w:keepNext/><w:spacing w:before="280" w:after="0"/>', `<w:b/><w:bCs/><w:color w:val="8A6A2E"/>${sz(26)}`)}
${pstyle("Source", "Source", '<w:keepNext/><w:spacing w:before="120" w:after="0"/>', `${font("Calibri", "David")}<w:b/><w:bCs/>${sz(26)}`)}
${pstyle("SourcePara", "Sources paragraph", '<w:spacing w:before="60" w:after="160" w:line="320" w:lineRule="auto"/><w:jc w:val="both"/>', `${font("Calibri", "David")}${sz(24)}`)}
${pstyle("SourceNote", "Source note", '<w:spacing w:after="80"/>', `<w:color w:val="6C6862"/>${sz(19)}`)}
${pstyle("TocEntry", "Contents entry", '<w:keepNext/><w:spacing w:before="140" w:after="0"/><w:ind w:left="360" w:hanging="360"/>', `<w:b/><w:bCs/>${sz(24)}`)}
${pstyle("TocSub", "Contents detail", '<w:spacing w:after="40"/><w:ind w:left="360"/>', `<w:color w:val="6C6862"/>${sz(18)}`)}
<w:style w:type="character" w:styleId="TocLink"><w:name w:val="Contents link"/><w:rPr><w:color w:val="16305C"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="16305C"/><w:u w:val="single"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Time"><w:name w:val="Time"/><w:rPr><w:color w:val="8A867E"/>${sz(18)}</w:rPr></w:style>
</w:styles>`;

  const files = {
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/_rels/document.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${rels.join("")}</Relationships>`,
    "word/document.xml": document,
    "word/styles.xml": styles,
    ...media,
  };
  return new File([zip(files)], safeName(doc.title) + ".docx",
    { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
}

// Minimal zip writer (stored, no compression): enough for a .docx. Contents are
// text or bytes (pictures).
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function zip(files) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameB = enc.encode(name), data = content instanceof Uint8Array ? content : enc.encode(content), crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true);
    local.setUint16(8, 0, true); local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true); local.setUint32(22, data.length, true);
    local.setUint16(26, nameB.length, true);
    parts.push(new Uint8Array(local.buffer), nameB, data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true); cen.setUint32(16, crc, true);
    cen.setUint32(20, data.length, true); cen.setUint32(24, data.length, true);
    cen.setUint16(28, nameB.length, true); cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), nameB);
    offset += 30 + nameB.length + data.length;
  }
  const cenSize = central.reduce((n, p) => n + p.length, 0);
  const count = Object.keys(files).length;
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, count, true); end.setUint16(10, count, true);
  end.setUint32(12, cenSize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: "application/zip" });
}

// ------------------------------------------------------------------ pdf

let pdfReady = null;
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src; s.onload = resolve; s.onerror = () => reject(new Error("Could not load " + src));
    document.head.appendChild(s);
  });
}
async function fontB64(url) {
  const buf = new Uint8Array(await (await fetch(url)).arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return btoa(bin);
}
// Loads jsPDF and the fonts once (started early so a Send click stays fast).
export function preloadPdf() {
  if (!pdfReady) {
    pdfReady = (async () => {
      if (!window.jspdf) await loadScript("vendor/jspdf.umd.min.js");
      const [reg, bold] = await Promise.all([fontB64("fonts/Alef-Regular.ttf"), fontB64("fonts/Alef-Bold.ttf")]);
      return { jsPDF: window.jspdf.jsPDF, reg, bold };
    })().catch((e) => { pdfReady = null; throw e; });
  }
  return pdfReady;
}

const NAVY = [22, 48, 92], GOLD = [138, 106, 46], INK = [30, 28, 26], MUTED = [108, 104, 98];
const PDF_STYLE = {
  title: { size: 20, bold: true, color: NAVY, after: 4 },
  h1: { size: 16, bold: true, color: NAVY, before: 6, after: 2 },
  h2: { size: 12.5, bold: true, color: GOLD, before: 12, after: 4, rule: true },
  h3: { size: 11.5, bold: true, color: NAVY, before: 8, after: 2 },
  pt: { size: 10.5, bold: true, color: INK, before: 4, after: 0 },
  p: { size: 10.5, color: INK, after: 5 },
  meta: { size: 9, color: MUTED, after: 8 },
  why: { size: 9.5, color: MUTED, after: 4 },
  src: { size: 12, bold: true, color: INK, before: 5 },
  note: { size: 9, color: MUTED, after: 3 },
  daf: { size: 12, bold: true, color: GOLD, after: 2 },
  srcpara: { size: 11.5, color: INK, before: 2, after: 10 },
};

// ---- right-to-left text in the PDF
// jsPDF's own reordering mirrors no brackets and misplaces quotes, so each line is put in
// visual (left-to-right drawing) order here and drawn as is. Hebrew runs (splitMixed keeps
// their brackets and quotes whole) are reversed with brackets mirrored; numbers and English
// inside them keep their order.
const MIRROR = { "(": ")", ")": "(", "[": "]", "]": "[", "{": "}", "}": "{", "<": ">", ">": "<", "“": "”", "”": "“", "«": "»", "»": "«" };
const LTR_ATOM = /[A-Za-z0-9](?:[A-Za-z0-9.,:'’\-]|\s(?=[A-Za-z0-9]))*/g;
function reverseRtl(text) {
  const parts = [];
  let at = 0;
  for (const m of text.matchAll(LTR_ATOM)) {
    for (const ch of text.slice(at, m.index)) parts.push(MIRROR[ch] || ch);
    parts.push(m[0]);
    at = m.index + m[0].length;
  }
  for (const ch of text.slice(at)) parts.push(MIRROR[ch] || ch);
  return parts.reverse().join("");
}
// a logical line -> the string to draw from left to right
function visualLine(line, rtl) {
  if (!/[֐-׿]/.test(line)) return line;
  if (rtl) return reverseRtl(line);
  return splitMixed(line).map((r) => (r.heb ? reverseRtl(r.text) : r.text)).join("");
}
const VISUAL = { isInputVisual: true, isOutputVisual: true, isInputRtl: false, isOutputRtl: false };

// emoji at the start of a paragraph (with its variation selector / joiners), and any emoji
const LEAD_EMOJI = /^\s*(?:(?:\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}])(?:\uFE0F|\u200D|\p{Extended_Pictographic})*\s*)+/u;
const noEmojiKeep = (t) => String(t || "").replace(/(?:\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}])(?:\uFE0F|\u200D|\p{Extended_Pictographic})*\s?/gu, "");

// An emoji as a PNG, drawn with the device's own colour emoji font (cached).
const emojiCache = new Map();
function emojiImage(e) {
  if (emojiCache.has(e)) return emojiCache.get(e);
  let url = null;
  try {
    const c = document.createElement("canvas");
    c.width = c.height = 72;
    const ctx = c.getContext("2d");
    ctx.font = '60px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", "Twemoji Mozilla", sans-serif';
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(e, 36, 40);
    url = c.toDataURL("image/png");
  } catch {}
  emojiCache.set(e, url);
  return url;
}

export async function makePdf(doc) {
  const { jsPDF, reg, bold } = await preloadPdf();
  const pdf = new jsPDF({ unit: "pt", format: "a4" });
  pdf.addFileToVFS("Alef-Regular.ttf", reg); pdf.addFont("Alef-Regular.ttf", "Alef", "normal");
  pdf.addFileToVFS("Alef-Bold.ttf", bold); pdf.addFont("Alef-Bold.ttf", "Alef", "bold");
  pdf.setProperties({ title: doc.title });
  const W = pdf.internal.pageSize.getWidth(), H = pdf.internal.pageSize.getHeight();
  const M = 54, width = W - 2 * M;
  let y = M;

  function write(text, st, opt = {}) {
    pdf.setFont("Alef", st.bold ? "bold" : "normal");
    pdf.setFontSize(st.size);
    pdf.setTextColor(...st.color);
    const lh = st.size * 1.5;
    if (y > M) y += st.before || 0;
    const indent = opt.indent || 0;
    // The PDF font has no emoji: one at the start of a paragraph (the notes' ❓ 📜 💡…) is
    // drawn as a small picture, with the text hanging beside it; any others are left out.
    const lead = String(text).match(LEAD_EMOJI);
    const icon = lead ? lead[0].trim() : "";
    text = noEmojiKeep(lead ? String(text).slice(lead[0].length) : text);
    const iw = icon ? st.size * 1.45 : 0;
    const rtl = opt.rtl != null ? opt.rtl : isRtl(text);
    const lines = pdf.splitTextToSize(String(text), width - indent - iw);
    lines.forEach((line, i) => {
      if (y + lh > H - M) { pdf.addPage(); y = M; }
      const w = pdf.getTextWidth(line);
      const x = rtl ? W - M - iw - w : M + indent + iw;
      if (i === 0 && icon) {
        const img = emojiImage(icon);
        const sz = st.size * 1.1;
        if (img) pdf.addImage(img, "PNG", rtl ? W - M - sz : M + indent, y + (st.size * 1.2 - sz) / 2 + 1, sz, sz, undefined, "FAST");
      }
      pdf.text(visualLine(line, rtl), x, y + st.size, VISUAL);
      if (opt.url) pdf.link(x, y, w, lh, { url: opt.url });
      if (i === 0 && opt.ts) {
        pdf.setFontSize(8); pdf.setTextColor(...MUTED);
        pdf.text(opt.ts, M, y + st.size, VISUAL);
        pdf.setFontSize(st.size); pdf.setTextColor(...st.color);
      }
      y += lh;
    });
    if (st.rule) {
      pdf.setDrawColor(184, 146, 74); pdf.setLineWidth(0.6);
      pdf.line(M, y + 1, W - M, y + 1);
      y += 4;
    }
    y += st.after || 0;
  }

  // Contents: the entries are laid out first, so the right number of pages is kept
  // free at the front; they are drawn at the end, once each shiur's page is known.
  const toc = doc.blocks.find((b) => b.k === "toc");
  const tocPlan = [];        // [{ page, y, entry, lines, i }]
  const startPage = [];      // shiur index -> page number
  if (toc) {
    write(toc.title, PDF_STYLE.title);
    write(toc.sub, PDF_STYLE.meta);
    write("Contents", PDF_STYLE.h2);
    let page = 1, ty = y + 4;  // the list starts right under the heading
    pdf.setFont("Alef", "bold"); pdf.setFontSize(12.5);
    toc.entries.forEach((e, i) => {
      const lines = pdf.splitTextToSize(e.part ? e.title : `${e.n}.  ${e.title}`, width - 50);
      if (e.part && ty > M) ty += 8;
      const h = lines.length * 18 + (e.sub || e.daf ? 14 : 0) + 10;
      // a part's name stays with its first entry
      if (ty + h + (e.part ? 42 : 0) > H - M) { page++; ty = M; }
      tocPlan.push({ page, y: ty, entry: e, lines, i });
      ty += h;
    });
    for (let p = 0; p < page; p++) pdf.addPage();
    y = M;
  }

  for (const b of doc.blocks) {
    if (b.k === "toc") continue;
    if (b.k === "break") { if (y > M) { pdf.addPage(); y = M; } continue; }
    if (b.k === "section") {
      // a page of its own, with only the part's name
      if (y > M) pdf.addPage();
      startPage[b.anchor] = pdf.getNumberOfPages();
      pdf.setFont("Alef", "bold"); pdf.setFontSize(36); pdf.setTextColor(...NAVY);
      const t = visualLine(b.text, isRtl(b.text));
      pdf.text(t, (W - pdf.getTextWidth(t)) / 2, H / 2 - 10, VISUAL);
      y = H;   // whatever comes next starts a new page
      continue;
    }
    if (b.k === "sep") {
      // the next shiur goes on this page if its title and a few lines fit, else on a new one
      if (y > H - M - 140) { pdf.addPage(); y = M; continue; }
      y += 22;
      pdf.setDrawColor(184, 146, 74); pdf.setLineWidth(1.2);
      pdf.line(M, y, W - M, y);
      y += 14;
      continue;
    }
    if (b.anchor != null) startPage[b.anchor] = pdf.getNumberOfPages();
    if (b.k === "srcpara") { write(b.text, PDF_STYLE.srcpara, { rtl: true }); continue; }
    if (b.k === "img") {
      // as wide as the text; a slice that doesn't fit what is left of the page starts a new one
      const w = width, h = b.h * width / b.w;
      if (y + h > H - M && y > M) { pdf.addPage(); y = M; }
      pdf.addImage(b.bytes, "JPEG", M, y + 2, w, h, undefined, "FAST");
      y += h + 10;
      continue;
    }
    if (b.k === "src") {
      write(b.text, PDF_STYLE.src, { rtl: true });
      if (b.ref) write(b.ref, { ...PDF_STYLE.note, color: NAVY, after: 0 }, { url: b.url, rtl: false });
      if (b.note) write(b.note, PDF_STYLE.note, { rtl: false });
      continue;
    }
    if (b.ts) { write(b.text, PDF_STYLE.p, { indent: 40, ts: b.ts, rtl: b.rtl }); continue; }
    for (const line of String(b.text || "").split("\n")) write(line, PDF_STYLE[b.k] || PDF_STYLE.p, { rtl: b.rtl });
  }

  if (toc) {
    for (const t of tocPlan) {
      pdf.setPage(t.page);
      const page = String(startPage[t.i] || "");
      pdf.setFont("Alef", "bold"); pdf.setFontSize(12.5); pdf.setTextColor(...(t.entry.part ? GOLD : NAVY));
      t.lines.forEach((line, k) => pdf.text(visualLine(line, false), M, t.y + 13 + k * 18, VISUAL));
      // dotted leader to the page number
      const lastY = t.y + 13 + (t.lines.length - 1) * 18;
      const endX = M + pdf.getTextWidth(t.lines[t.lines.length - 1]) + 6;
      pdf.setFont("Alef", "normal"); pdf.setTextColor(...MUTED);
      const pw = pdf.getTextWidth(page);
      const dots = Math.floor((W - M - pw - 8 - endX) / pdf.getTextWidth(" ."));
      if (dots > 1) pdf.text(" .".repeat(dots), endX, lastY);
      pdf.setTextColor(...INK);
      pdf.text(page, W - M - pw, lastY);
      if (t.entry.sub || t.entry.daf) {
        // the daf first, right to left on its own so "צ. – צ:" keeps its order
        const sub = [t.entry.daf && visualLine(t.entry.daf, true), t.entry.sub && visualLine(t.entry.sub, false)].filter(Boolean).join("  ·  ");
        pdf.setFontSize(9); pdf.setTextColor(...MUTED);
        pdf.text(sub, M + 22, lastY + 14, VISUAL);
      }
      const h = t.lines.length * 18 + (t.entry.sub || t.entry.daf ? 14 : 0);
      if (startPage[t.i]) pdf.link(M, t.y, width, h, { pageNumber: startPage[t.i] });
    }
  }

  const n = pdf.getNumberOfPages();
  pdf.setFont("Alef", "normal"); pdf.setFontSize(8); pdf.setTextColor(...MUTED);
  for (let i = 1; i <= n; i++) {
    pdf.setPage(i);
    pdf.text(`${i} / ${n}`, W / 2, H - 26, { align: "center" });
  }
  return new File([pdf.output("blob")], safeName(doc.title) + ".pdf", { type: "application/pdf" });
}

// ---------------------------------------------------------- download / send

export function downloadFile(file) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

// Can this device hand a file to other apps (WhatsApp, Mail...) through the share sheet?
export function canShareFiles() {
  try {
    return !!(navigator.canShare &&
      navigator.canShare({ files: [new File(["x"], "x.pdf", { type: "application/pdf" })] }));
  } catch { return false; }
}
