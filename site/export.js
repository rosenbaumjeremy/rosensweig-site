// Export: one or more shiurim -> Word (.docx) or PDF, then download or send. Both look like the
// site: the same fonts, colours and arrangement as each shiur's tabs.
//
// buildDoc() says what goes in the file and in what order:
//   { title, sub, entries, items }
//   items: { part, anchor }               a page with only the name of a part ("Essays")
//          { s, kinds: [{ k, label }], anchor }   one shiur's material (label: with its tab's name)
//   entries: the contents page ({ title, n, daf, sub, anchor } or { title, part, anchor })
// The PDF is written by notebook.js, which lays the shiurim out with the site's own stylesheets.
// Word files are written by hand here (a few XML parts in a zip, no library).

import { formatTs, formatDate, splitMixed, isRtl, safeName, sefariaUrl, parseSummary } from "./text.js";
import { parseTalmidText } from "./gemini.js";
import { essayHead } from "./essay.js";
import { chartPictures } from "./chartimg.js";
import { notebookPdf, preloadPdf, fontBytes, has, shiurBits, KINDS } from "./notebook.js";
export { preloadPdf };

// ------------------------------------------------------------ what goes in

// shiurim: [{ title, saved_at, duration, summary, talmid, mekorot, chart, segments, essay }]
// include: { essay, summary, talmid, chart, chartPlace ("each" | "appendix"), sources, transcript }
//
// A notebook with one kind of material runs shiur after shiur. With several kinds it is in
// parts (all the essays, then all the summaries…), each opened by a page that only says
// "Essays", "Summaries", "Notes"…. The מראה מקומות, and the flow charts placed "after each
// shiur", go with the summaries (or with the first other part there is).
const PARTS = { essay: "Essays", summary: "Summaries", talmid: "Notes", transcript: "Transcripts", chart: "Flow Charts", sources: "מראה מקומות" };
// as the site says above each essay: once, on the contents page (or after a single shiur)
const ABOUT = "The essays are the shiurim written up as articles, from the recordings and the notes. Written by AI in Rabbi Rosensweig's style; not written or reviewed by him.";
export function buildDoc(shiurim, include, docTitle) {
  const many = shiurim.length > 1;
  if (!many) {
    const s = shiurim[0] || {};
    const ks = ["essay", "summary", "talmid", "chart", "sources", "transcript"].filter((k) => include[k]);
    return { title: s.title || docTitle, about: include.essay && s.essay ? ABOUT : "", items: [{ s, kinds: ks.map((k) => ({ k, label: k !== "essay" && ks.length > 1 })) }] };
  }
  // in a notebook the flow charts can go after each shiur or all together at the end
  const appendix = include.chart && include.chartPlace === "appendix";
  const main = ["essay", "summary", "talmid", "transcript"].filter((k) => include[k]);
  const extra = [include.chart && !appendix && "chart", include.sources && "sources"].filter(Boolean);
  const host = ["summary", "talmid", "transcript", "essay"].find((k) => include[k]);
  const parts = main.map((k) => (k === host ? [k, ...extra] : [k]));
  if (!main.length && extra.length) parts.push(extra);
  if (appendix) parts.push(["chart"]);
  const divided = parts.length > 1;

  const what = [include.essay && "essays", include.summary && "summaries", include.talmid && "תלמיד מובהק", include.chart && "flow charts", include.sources && "מראה מקומות", include.transcript && "transcripts"]
    .filter(Boolean).join(" · ");
  const entries = [], items = [];
  const entry = (e) => { e.anchor = entries.length; entries.push(e); return e.anchor; };
  for (const ks of parts) {
    if (divided) items.push({ part: PARTS[ks[0]], anchor: entry({ title: PARTS[ks[0]], part: true }) });
    shiurim.forEach((s, i) => {
      const title = s.title || "Shiur";
      const head = ks[0] === "essay" && s.essay ? essayHead(s.essay) : null;
      const anchor = entry(head ? { n: i + 1, title: head.title || title, daf: head.daf, sub: title } : { n: i + 1, title, sub: shiurBits(s) });
      // an essay needs no name, nor does what the part's own page has just named
      items.push({ s, anchor, kinds: ks.map((k, n) => ({ k, label: k !== "essay" && !(divided && n === 0) })) });
    });
  }
  return { title: docTitle, sub: `${shiurim.length} shiurim · ${what} · ${formatDate(new Date().toISOString())}`, about: include.essay ? ABOUT : "", entries, items };
}

export async function makePdf(doc) {
  return new File([await notebookPdf(doc)], safeName(doc.title) + ".pdf", { type: "application/pdf" });
}

// ----------------------------------------------------------------------- docx

// the site's colours (style.css), by the names notebook.js gives each tab
const INK = "1E1C1A", NAVY = "16305C", MUTED = "6C6862", LINE = "E2DED6", ORANGE = "B45309", ORANGE_SOFT = "FCF1E2";
const TAB = { // [line, soft, text]
  gold: ["B8924A", "F6EFE0", "8A6A2C"], indigo: ["6366F1", "ECEEFE", "4338CA"], teal: ["0D9488", "E3F5F3", "0F766E"],
  purple: ["A855F7", "F3ECFE", "7E22CE"], green: ["10B981", "E6F6EF", "047857"], blue: ["3B82F6", "EAF1FE", "1D4ED8"],
};

const xmlEsc = (s) => String(s)
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const run = (text, rpr = "", rtl = false) => `<w:r><w:rPr>${rpr}${rtl ? "<w:rtl/>" : ""}</w:rPr><w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r>`;
const runs = (text, rpr = "") => splitMixed(text).map((r) => run(r.text, rpr, r.heb)).join("");
const para = (style, inner, rtl, ppr = "") => `<w:p><w:pPr><w:pStyle w:val="${style}"/>${ppr}${rtl ? "<w:bidi/>" : ""}</w:pPr>${inner}</w:p>`;
// (the mark before a number keeps it after the Hebrew word it follows, not before it)
const LRM = "\u200E";
const time = (sec) => run(LRM + "\u00A0" + formatTs(sec) + "\u00A0", '<w:rStyle w:val="Time"/>') + run("  ");
// **bold**, *italic* and footnote marks in an essay
const inline = (text) => text.split(/(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|\[\^\d+\])/).filter(Boolean).map((t) => {
  const fn = t.match(/^\[\^(\d+)\]$/);
  if (fn) return run(LRM + fn[1], '<w:rStyle w:val="Mark"/>');
  if (/^\*\*[^*]+\*\*$/.test(t)) return runs(t.slice(2, -2), "<w:b/><w:bCs/>");
  if (/^\*[^*]+\*$/.test(t)) return runs(t.slice(1, -1), "<w:i/><w:iCs/>");
  return runs(t);
}).join("");

export async function makeDocx(doc) {
  const rels = [], body = [], media = {};
  let pics = 0;
  const link = (url, inner) => {
    const id = "rIdL" + rels.length;
    rels.push(`<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${xmlEsc(url)}" TargetMode="External"/>`);
    return `<w:hyperlink r:id="${id}">${inner}</w:hyperlink>`;
  };
  // a bookmark, so the contents page can link here
  const mark = (anchor, inner) => (anchor == null ? inner : `<w:bookmarkStart w:id="${anchor}" w:name="shiur_${anchor}"/>${inner}<w:bookmarkEnd w:id="${anchor}"/>`);

  const WRITE = {
    essay(s, anchor, named) {
      const { title, daf } = essayHead(s.essay);
      if (named && s.title) body.push(para("EssayShiur", runs(s.title)));
      body.push(para("EssayTitle", mark(anchor, runs(title)), true));
      if (daf) body.push(para("Daf", run(daf, "", true), true));
      const notes = [];
      let text = [], quote = [], started = false;
      const flush = () => {
        if (text.length) { body.push(para("EssayText", inline(text.join(" ")))); started = true; }
        if (quote.length) { const q = quote.join(" "); body.push(para("EssayQuote", inline(q), isRtl(q), `<w:pBdr><w:${isRtl(q) ? "right" : "left"} w:val="single" w:sz="18" w:space="8" w:color="${TAB.gold[0]}"/></w:pBdr>`)); started = true; }
        text = []; quote = [];
      };
      for (const l of s.essay.replace(/\r/g, "").split("\n")) {
        let m;
        if ((m = l.match(/^\[\^(\d+)\]:\s*(.*)$/))) { flush(); notes.push([m[1], m[2]]); }
        else if (!l.trim() || /^#\s/.test(l) || (!started && /^דף:/.test(l))) flush();
        else if ((m = l.match(/^##\s+(.*)/))) { flush(); body.push(para("EssayHead", inline(m[1]))); started = true; }
        else if (!started && (m = l.match(/^\*([^*].*)\*$/))) { flush(); body.push(para("EssaySub", inline(m[1]))); }
        else if ((m = l.match(/^>\s?(.*)/))) { if (text.length) flush(); quote.push(m[1]); }
        else { if (quote.length) flush(); text.push(l.trim()); }
      }
      flush();
      if (notes.length) {
        const rtl = isRtl(notes.map((n) => n[1]).join(" "));
        body.push(para("NotesHead", runs(rtl ? "הערות" : "Notes"), rtl));
        body.push(para("EssayNotes", notes.map(([n, t]) => run(n + ". ", `<w:b/><w:bCs/><w:color w:val="${TAB.gold[2]}"/>`, rtl) + (rtl ? run(t, "", true) : runs(t)) + run("  ", "", rtl)).join(""), rtl));
      }
    },
    summary(s) {
      const rtl = isRtl(s.summary);
      for (const sec of parseSummary(s.summary)) {
        body.push(para("SumSection", runs(sec.title), rtl));
        for (const p of sec.paras) body.push(para("SumText", runs(p), rtl));
        for (const it of sec.items) {
          body.push(para("SumItem", runs(it.title), rtl));
          for (const p of it.paras) body.push(para("SumText", runs(p), rtl));
        }
      }
    },
    talmid(s) {
      const rtl = isRtl(s.talmid);
      for (const sec of parseTalmidText(s.talmid)) {
        if (sec.title) body.push(para("NoteHead", (sec.time != null ? time(sec.time) : "") + runs(sec.title), rtl));
        for (const p of sec.points) body.push(para("Note", run("•\u00A0\u00A0", `<w:color w:val="${TAB.teal[0]}"/>`) + (p.time != null ? time(p.time) : "") + runs(p.text), rtl));
      }
    },
    async chart(s) {
      // the cards as pictures
      for (const p of await chartPictures(s.chart.charts, 1.2)) for (const b of p.slices) {
        // as wide as the text (6.67 in), its height in proportion
        pics++;
        const id = "rIdP" + pics, name = `chart${pics}.jpeg`;
        media["word/media/" + name] = b.bytes;
        rels.push(`<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${name}"/>`);
        const cx = 6096000, cy = Math.round(cx * b.h / b.w);
        const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
        body.push(`<w:p><w:pPr><w:spacing w:before="80" w:after="160"/><w:jc w:val="center"/></w:pPr><w:r><w:drawing>` +
          `<wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${pics}" name="Chart ${pics}" descr="${xmlEsc(p.title || "Flow chart")}"/>` +
          `<wp:cNvGraphicFramePr><a:graphicFrameLocks ${A} noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
          `<a:graphic ${A}><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
          `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${pics}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr>` +
          `<pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
          `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>` +
          `</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`);
      }
    },
    sources(s) {
      s.mekorot.forEach((m, n) => {
        const linked = m.ref && m.checked;
        // the citation is one right-to-left run, so its daf mark stays in place
        const cited = run("\u200F" + m.cited + "\u200F", `<w:rStyle w:val="${linked ? "CitedLink" : "Cited"}"/>`, true);
        body.push(para("Source", run(` ${n + 1} `, '<w:rStyle w:val="SourceNo"/>') + run("   ") + (linked ? link(sefariaUrl(m.ref), cited) : cited) + run("   ") +
          (m.note ? runs(m.note, `<w:color w:val="${MUTED}"/><w:sz w:val="18"/><w:szCs w:val="20"/>`) + run("   ") : "") + (m.time != null ? time(m.time) : "")));
      });
    },
    transcript(s) {
      for (const seg of s.segments) {
        body.push(para("Transcript", run(formatTs(seg.start) + "\t", `<w:color w:val="${MUTED}"/><w:sz w:val="17"/>`) +
          (seg.speaker ? run(seg.speaker + ": ", `<w:b/><w:bCs/><w:color w:val="${MUTED}"/>`) : "") + runs(seg.text), isRtl(seg.text)));
      }
    },
  };
  const NONE = "Not written yet.";

  if (doc.entries) {
    body.push(para("Title", runs(doc.title), isRtl(doc.title)), para("Meta", runs(doc.sub)), ...(doc.about ? [para("Meta", runs(doc.about))] : []), para("Contents", run("Contents")));
    for (const e of doc.entries) {
      const num = e.part ? "" : run(e.n + ".\t", `<w:color w:val="${MUTED}"/>`);
      body.push(para(e.part ? "TocPart" : "TocEntry", num + `<w:hyperlink w:anchor="shiur_${e.anchor}" w:history="1">${runs(e.title)}</w:hyperlink>`));
      // the daf is one right-to-left run, marks and all, so "צ. – צ:" keeps its order
      const daf = e.daf ? run("\u200F" + e.daf + "\u200F", `<w:b/><w:bCs/><w:color w:val="${TAB.gold[2]}"/><w:szCs w:val="22"/>`, true) + run("   ") : "";
      if (daf || e.sub) body.push(para("TocSub", daf + runs(e.sub || "")));
    }
  }
  let newPage = !!doc.entries;
  for (const it of doc.items) {
    if (it.part) { body.push(para("Part", mark(it.anchor, runs(it.part)))); newPage = true; continue; }
    const { s, kinds } = it;
    for (let i = 0; i < kinds.length; i++) {
      const { k, label } = kinds[i], c = TAB[KINDS[k].c];
      // each kind of material opens with its tab's coloured line
      body.push(`<w:p><w:pPr><w:keepNext/>${i === 0 && newPage ? "<w:pageBreakBefore/>" : ""}<w:pBdr><w:top w:val="single" w:sz="24" w:space="1" w:color="${c[0]}"/></w:pBdr>` +
        `<w:spacing w:before="${i === 0 && newPage ? 0 : 440}" w:after="0" w:line="160" w:lineRule="exact"/></w:pPr></w:p>`);
      const led = i === 0 && k === "essay" && s.essay;
      if (i === 0 && !led) body.push(para("Heading1", mark(it.anchor, runs(s.title || "Shiur")), isRtl(s.title || "")), para("Meta", runs(shiurBits(s))));
      if (label) body.push(para("Heading2", runs(` ${KINDS[k].label} `, `<w:color w:val="${c[2]}"/><w:shd w:val="clear" w:color="auto" w:fill="${c[1]}"/>`)));
      if (!has(s, k)) body.push(para("Meta", run(NONE)));
      else if (k === "essay") WRITE.essay(s, led ? it.anchor : null, led);
      else await WRITE[k](s);
    }
    newPage = false;
  }
  if (doc.about && !doc.entries) body.push(para("Meta", runs(doc.about)));

  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"', R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const document = `${XML}<w:document ${W} ${R} xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>${body.join("")}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`;

  // [style, paragraph, latin font, Hebrew size, latin size, colour, bold, italic]: sizes in half
  // points, 1.4 for each of the site's px; Hebrew a little larger than the English, as there
  const HEB = "Frank Ruhl Libre", SANS = "Inter", SERIF = "Georgia";
  const sp = (before, after, line = 0) => `<w:spacing w:before="${before}" w:after="${after}"${line ? ` w:line="${line}" w:lineRule="auto"` : ""}/>`;
  const st = (id, ppr, font, he, en, color = INK, b = 0, i = 0, level = -1) =>
    `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${{ Heading1: "heading 1", Heading2: "heading 2" }[id] || id}"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr>${ppr}${level >= 0 ? `<w:outlineLvl w:val="${level}"/>` : ""}</w:pPr>` +
    `<w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${HEB}"/>${b ? "<w:b/><w:bCs/>" : ""}${i ? "<w:i/><w:iCs/>" : ""}<w:color w:val="${color}"/><w:sz w:val="${en}"/><w:szCs w:val="${he}"/></w:rPr></w:style>`;
  const ch = (id, rpr) => `<w:style w:type="character" w:styleId="${id}"><w:name w:val="${id}"/><w:rPr>${rpr}</w:rPr></w:style>`;
  const shade = (c) => `<w:shd w:val="clear" w:color="auto" w:fill="${c}"/>`;
  const J = '<w:jc w:val="both"/>', C = '<w:jc w:val="center"/>', K = "<w:keepNext/>";
  const styles = `${XML}<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${SANS}" w:hAnsi="${SANS}" w:cs="${HEB}"/><w:color w:val="${INK}"/><w:sz w:val="21"/><w:szCs w:val="23"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr>${sp(0, 110, 336)}</w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>` +
    st("Title", sp(0, 40, 280), HEB, 48, 48, NAVY, 1) +
    st("Meta", sp(0, 200, 280), SANS, 20, 18, MUTED) +
    st("Contents", K + `<w:pBdr><w:bottom w:val="single" w:sz="12" w:space="4" w:color="${TAB.gold[0]}"/></w:pBdr>` + sp(300, 120, 280), HEB, 31, 31, NAVY, 1) +
    st("TocPart", K + sp(260, 0, 280), HEB, 30, 30, TAB.gold[2], 1) +
    st("TocEntry", K + '<w:tabs><w:tab w:val="left" w:pos="480"/></w:tabs>' + sp(120, 0, 280) + '<w:ind w:left="480" w:hanging="480"/>', HEB, 26, 26, NAVY, 1) +
    st("TocSub", sp(0, 40, 280) + '<w:ind w:left="480"/>', SANS, 20, 18, MUTED) +
    st("Part", "<w:pageBreakBefore/>" + sp(5600, 0, 280) + C, HEB, 84, 84, NAVY, 1, 0, 0) +
    st("Heading1", K + sp(120, 40, 280), HEB, 42, 42, NAVY, 1, 0, 0) +
    st("Heading2", K + sp(60, 120, 280), SANS, 22, 20, INK, 1, 0, 1) +
    st("EssayShiur", K + sp(100, 60, 280) + C, SANS, 20, 18, MUTED) +
    st("EssayTitle", K + sp(0, 80, 290) + C, SERIF, 44, 42, INK, 1, 0, 0) +
    st("Daf", K + sp(0, 100, 290) + C, SERIF, 25, 24, TAB.gold[2], 1) +
    st("EssaySub", K + sp(0, 340, 320) + C, SERIF, 25, 24, "4B4948", 0, 1) +
    st("EssayHead", K + sp(400, 110, 300), SERIF, 28, 27, TAB.gold[2], 1, 0, 1) +
    st("EssayText", sp(0, 190, 372) + J, SERIF, 25, 24) +
    st("EssayQuote", shade(TAB.gold[1]) + sp(80, 260, 380) + '<w:ind w:left="180" w:right="180"/>', SERIF, 28, 24) +
    st("NotesHead", K + `<w:pBdr><w:top w:val="single" w:sz="4" w:space="12" w:color="D2D2D1"/></w:pBdr>` + sp(400, 80, 300), SERIF, 24, 22, TAB.gold[2], 1) +
    st("EssayNotes", sp(0, 160, 330) + J, SERIF, 22, 20) +
    st("SumSection", K + `<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="4" w:color="${LINE}"/></w:pBdr>` + sp(240, 120, 300), SANS, 25, 22, NAVY, 1, 0, 1) +
    st("SumItem", K + sp(160, 40, 320), SANS, 23, 21, INK, 1, 0, 2) +
    st("SumText", sp(0, 110, 350), SANS, 23, 21) +
    st("NoteHead", K + sp(280, 90, 300), SANS, 25, 22, TAB.teal[2], 1, 0, 1) +
    st("Note", sp(0, 70, 340) + '<w:ind w:left="280" w:hanging="200"/>', SANS, 23, 21) +
    st("Source", `<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="3" w:color="${LINE}"/></w:pBdr>` + sp(50, 50, 290), SANS, 20, 18, INK) +
    st("Transcript", '<w:tabs><w:tab w:val="left" w:pos="820"/></w:tabs>' + sp(0, 170, 350) + '<w:ind w:left="820" w:hanging="820"/>', SANS, 23, 21) +
    ch("Time", `<w:rFonts w:ascii="${SANS}" w:hAnsi="${SANS}"/><w:b w:val="0"/><w:bCs w:val="0"/><w:color w:val="${ORANGE}"/><w:sz w:val="17"/><w:szCs w:val="17"/>${shade(ORANGE_SOFT)}`) +
    ch("Mark", `<w:b/><w:bCs/><w:color w:val="${TAB.gold[2]}"/><w:vertAlign w:val="superscript"/>`) +
    ch("SourceNo", `<w:b/><w:color w:val="${TAB.green[2]}"/><w:sz w:val="16"/>${shade(TAB.green[1])}`) +
    ch("Cited", `<w:b/><w:bCs/><w:color w:val="${INK}"/><w:sz w:val="24"/><w:szCs w:val="24"/>`) +
    ch("CitedLink", `<w:b/><w:bCs/><w:color w:val="${NAVY}"/><w:sz w:val="24"/><w:szCs w:val="24"/>`) + "</w:styles>";

  // the site's fonts go in the file (Georgia is on every computer with Word)
  const hex = (n) => n.toString(16).toUpperCase().padStart(2, "0");
  const fonts = [], fontRels = [];
  for (const [family, files] of [[SANS, ["Sans-400", "Sans-700"]], [HEB, ["Heb-400", "Heb-700"]]]) {
    const tags = [];
    for (let i = 0; i < files.length; i++) {
      // embedded fonts are stored with their first 32 bytes mixed with a key
      const data = (await fontBytes(files[i])).slice(), key = crypto.getRandomValues(new Uint8Array(16));
      for (let b = 0; b < 32; b++) data[b] ^= key[15 - (b % 16)];
      const h = [...key].map(hex).join(""), id = "rIdF" + (fontRels.length + 1);
      media[`word/fonts/font${fontRels.length + 1}.odttf`] = data;
      tags.push(`<w:${i ? "embedBold" : "embedRegular"} r:id="${id}" w:fontKey="{${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}}"/>`);
      fontRels.push(`<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/font" Target="fonts/font${fontRels.length + 1}.odttf"/>`);
    }
    fonts.push(`<w:font w:name="${family}">${tags.join("")}</w:font>`);
  }

  const REL = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`, T = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/", CT = "application/vnd.openxmlformats-officedocument.wordprocessingml.";
  const files = {
    "[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="odttf" ContentType="application/vnd.openxmlformats-officedocument.obfuscatedFont"/>` +
      ["document:document.main", "styles:styles", "fontTable:fontTable", "settings:settings"].map((x) => { const [f, t] = x.split(":"); return `<Override PartName="/word/${f}.xml" ContentType="${CT}${t}+xml"/>`; }).join("") + "</Types>",
    "_rels/.rels": `${XML}${REL}<Relationship Id="rId1" Type="${T}officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/_rels/document.xml.rels": `${XML}${REL}${["styles", "fontTable", "settings"].map((x) => `<Relationship Id="rId_${x}" Type="${T}${x}" Target="${x}.xml"/>`).join("")}${rels.join("")}</Relationships>`,
    "word/document.xml": document,
    "word/styles.xml": styles,
    "word/settings.xml": `${XML}<w:settings ${W}><w:embedTrueTypeFonts/></w:settings>`,
    "word/fontTable.xml": `${XML}<w:fonts ${W} ${R}>${fonts.join("")}</w:fonts>`,
    "word/_rels/fontTable.xml.rels": `${XML}${REL}${fontRels.join("")}</Relationships>`,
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
