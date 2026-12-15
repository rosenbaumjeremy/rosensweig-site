// The visual summary as pictures, for the PDF and Word exports: each study card and
// flow chart is drawn on a canvas in the same look as the "Visual summary" tab
// (same colours, boxes and connecting lines), then cut into page-sized slices.
// Drawn by hand rather than copied from the page, so Hebrew stays right to left on
// every browser (iPhone included) and nothing depends on the page being open.

import { formatTs, isRtl } from "./text.js";
import { TYPES, layers } from "./chart.js";

const CW = 900;          // drawing width in CSS pixels (scaled to the page width)
const SCALE = 2;         // pixels per CSS pixel, for sharp text
const FONT = "ExportSans, FrankRuhl, Arial, sans-serif";   // the site's

const C = {
  ink: "#1e1c1a", muted: "#6c6862", line: "#e2ded6", card: "#ffffff",
  blue: ["#3b82f6", "#eaf1fe", "#1d4ed8"], green: ["#10b981", "#e6f6ef", "#047857"],
  purple: ["#a855f7", "#f3ecfe", "#7e22ce"], orange: ["#e08a1e", "#fcf1e2", "#b45309"],
  pink: ["#ec4899", "#fceaf2", "#be185d"], indigo: ["#6366f1", "#eceefe", "#4338ca"],
};
const OPINION = [C.blue, C.pink, C.orange, C.purple];       // .p0 .. .p3
const NODE = {                                                 // [border, fill, label colour]
  topic: C.indigo, question: C.blue, source: C.green, answer: C.purple,
  objection: C.pink, opinion: C.orange,
  conclusion: [C.indigo[0], C.indigo[0], "#ffffff"], halacha: [C.green[2], C.green[2], "#ffffff"],
};

let fontsReady = null;
function loadFonts() {
  if (!fontsReady) {
    fontsReady = Promise.all([
      new FontFace("ExportSans", "url(fonts/nb/Sans-400.ttf)", { weight: "400" }),
      new FontFace("ExportSans", "url(fonts/nb/Sans-700.ttf)", { weight: "700" }),
    ].map((f) => f.load().then((ok) => document.fonts.add(ok))).concat([400, 700].map((w) => document.fonts.load(w + ' 16px FrankRuhl', 'א')))).catch(() => {});
  }
  return fontsReady;
}

const alpha = (hex, a) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
};

// ------------------------------------------------------------ text on canvas

function font(ctx, size, bold) { ctx.font = `${bold ? 700 : 400} ${size}px ${FONT}`; }

function wrap(ctx, text, maxW) {
  const lines = [];
  for (const para of String(text || "").split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? line + " " + word : word;
      if (line && ctx.measureText(next).width > maxW) { lines.push(line); line = word; } else line = next;
    }
    if (line) lines.push(line);
  }
  return lines;
}

// A block of text: { text, size, bold, color } wrapped to w. align: "center" | "start".
// rtl decides which side "start" is and how each line is ordered.
function textBlock(ctx, t, w) {
  font(ctx, t.size, t.bold);
  const lines = wrap(ctx, t.text, w);
  return { ...t, lines, lh: Math.round(t.size * 1.4), h: lines.length * Math.round(t.size * 1.4) };
}
function drawText(ctx, b, x, y, w, align, rtl) {
  font(ctx, b.size, b.bold);
  ctx.fillStyle = b.color || C.ink;
  ctx.textBaseline = "middle";
  const lineRtl = b.rtl != null ? b.rtl : rtl;
  ctx.direction = lineRtl ? "rtl" : "ltr";
  let ax, ta;
  if (align === "center") { ax = x + w / 2; ta = "center"; }
  else if (lineRtl) { ax = x + w; ta = "right"; }
  else { ax = x; ta = "left"; }
  ctx.textAlign = ta;
  b.lines.forEach((line, i) => ctx.fillText(line, ax, y + i * b.lh + b.lh / 2));
  return y + b.h;
}

function rounded(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// a small orange "▶ 1:05" chip; returns its width
function chipW(ctx, sec) { font(ctx, 11.5, true); return ctx.measureText("▶ " + formatTs(sec)).width + 14; }
function drawChip(ctx, sec, cx, cy) {
  const w = chipW(ctx, sec);
  ctx.fillStyle = C.orange[1];
  rounded(ctx, cx - w / 2, cy - 10, w, 20, 10); ctx.fill();
  font(ctx, 11.5, true);
  ctx.fillStyle = C.orange[2]; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.direction = "ltr";
  ctx.fillText("▶ " + formatTs(sec), cx, cy + 1);
  return w;
}

// Runs a layout twice: once to measure (no canvas drawing), once to draw.
// draw(ctx, paint) returns { h, breaks: [y...] }; paint is false while measuring.
function render(draw, width = CW) {
  const probe = document.createElement("canvas").getContext("2d");
  const size = draw(probe, false, width);
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(size.w || width) * SCALE;
  canvas.height = Math.ceil(size.h) * SCALE;
  const ctx = canvas.getContext("2d");
  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  draw(ctx, true, size.w || width);
  return { canvas, w: size.w || width, h: size.h, breaks: size.breaks };
}

// ------------------------------------------------------------- study card

function drawCard(c, n) {
  const words = [c.title, c.case, c.principle, ...c.positions.flatMap((p) => [p.holders, p.ruling, p.reason]),
    ...c.cases.flatMap((x) => [x.case, x.shared, ...x.outcomes])].join(" ");
  const rtl = isRtl(words);
  return (ctx, paint, W) => {
    const breaks = [];
    const P = 20, inner = W - 2 * P;
    let y = 0;

    // header: the number, the title and the question under it, on a soft purple band
    const numW = 34;
    const title = textBlock(ctx, { text: c.title, size: 18, bold: true, rtl: isRtl(c.title) }, inner - numW - 12);
    const sub = c.case && c.case !== c.title
      ? textBlock(ctx, { text: c.case, size: 14, color: C.muted, rtl: isRtl(c.case) }, inner - numW - 12) : null;
    const headH = Math.max(numW, title.h + (sub ? sub.h + 2 : 0)) + 28;
    if (paint) {
      ctx.fillStyle = C.purple[1]; ctx.fillRect(0, 0, W, headH);
      const cx = rtl ? W - P - numW / 2 : P + numW / 2, cy = headH / 2;
      ctx.fillStyle = C.purple[0]; ctx.beginPath(); ctx.arc(cx, cy, numW / 2, 0, 7); ctx.fill();
      font(ctx, 14, true); ctx.fillStyle = "#fff"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.direction = "ltr";
      ctx.fillText(String(n), cx, cy + 1);
      const tx = rtl ? P : P + numW + 12, tw = inner - numW - 12;
      let ty = (headH - title.h - (sub ? sub.h + 2 : 0)) / 2;
      ty = drawText(ctx, title, tx, ty, tw, "start", rtl);
      if (sub) drawText(ctx, sub, tx, ty + 2, tw, "start", rtl);
      ctx.strokeStyle = C.line; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(0, headH + 0.5); ctx.lineTo(W, headH + 0.5); ctx.stroke();
    }
    y = headH + 20;
    breaks.push(y - 10);

    // the question box
    const qW = Math.min(520, inner);
    const qx = (W - qW) / 2;
    const qText = textBlock(ctx, { text: c.case || c.title, size: 16, bold: true }, qW - 28);
    const qRule = c.principle ? textBlock(ctx, { text: c.principle, size: 14, color: C.muted }, qW - 28) : null;
    const qH = 20 + qText.h + (qRule ? qRule.h + 2 : 0) + (c.time != null ? 26 : 0);
    if (paint) {
      ctx.fillStyle = C.card; ctx.strokeStyle = C.ink; ctx.lineWidth = 2;
      rounded(ctx, qx, y, qW, qH, 12); ctx.fill(); ctx.stroke();
      let ty = drawText(ctx, qText, qx + 14, y + 10, qW - 28, "center", isRtl(qText.text));
      if (qRule) ty = drawText(ctx, qRule, qx + 14, ty + 2, qW - 28, "center", isRtl(qRule.text));
      if (c.time != null) drawChip(ctx, c.time, W / 2, ty + 13);
    }
    y += qH;

    // the opinions, joined to the question by lines
    const m = c.positions.length;
    const gap = 14;
    const colW = m > 1 ? (inner - gap * (m - 1)) / m : Math.min(520, inner);
    const colX = (i) => {
      if (m === 1) return (W - colW) / 2;
      const k = rtl ? m - 1 - i : i;            // in Hebrew the first opinion is on the right
      return P + k * (colW + gap);
    };
    const ops = c.positions.map((p, i) => {
      const who = p.holders ? textBlock(ctx, { text: "📗 " + p.holders, size: 13, bold: true, color: OPINION[i][2] }, colW - 24) : null;
      const view = textBlock(ctx, { text: p.ruling, size: 16, bold: true }, colW - 24);
      const why = p.reason ? textBlock(ctx, { text: p.reason, size: 14, color: C.muted }, colW - 24) : null;
      const h = 20 + (who ? who.h + 3 : 0) + (p.time != null ? 24 : 0) + view.h + (why ? why.h + 3 : 0);
      return { p, who, view, why, h };
    });
    const opH = Math.max(...ops.map((o) => o.h));
    const forkTop = y, opTop = y + 30;
    if (paint) {
      ctx.strokeStyle = C.line; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(W / 2, forkTop); ctx.lineTo(W / 2, forkTop + 15); ctx.stroke();
      if (m > 1) {
        const xs = ops.map((_, i) => colX(i) + colW / 2);
        ctx.beginPath(); ctx.moveTo(Math.min(...xs), forkTop + 15); ctx.lineTo(Math.max(...xs), forkTop + 15); ctx.stroke();
      }
      ops.forEach((o, i) => {
        const x = colX(i), col = OPINION[i];
        ctx.strokeStyle = C.line; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(x + colW / 2, forkTop + 15); ctx.lineTo(x + colW / 2, opTop); ctx.stroke();
        ctx.fillStyle = col[1]; ctx.strokeStyle = col[0]; ctx.lineWidth = 2;
        rounded(ctx, x, opTop, colW, opH, 12); ctx.fill(); ctx.stroke();
        let ty = opTop + 10;
        if (o.who) ty = drawText(ctx, o.who, x + 12, ty, colW - 24, "center", isRtl(o.p.holders)) + 3;
        if (o.p.time != null) { drawChip(ctx, o.p.time, x + colW / 2, ty + 11); ty += 24; }
        ty = drawText(ctx, o.view, x + 12, ty, colW - 24, "center", isRtl(o.p.ruling));
        if (o.why) drawText(ctx, o.why, x + 12, ty + 3, colW - 24, "center", isRtl(o.p.reason));
      });
    }
    y = opTop + opH;
    breaks.push(y + 10);

    // נפקא מינה: each case, then what each opinion rules in it (or one shared ruling)
    if (c.cases.length) {
      y += 22;
      const head = textBlock(ctx, { text: m > 1 ? "🔀 נפקא מינה" : "🔀 למעשה", size: 15, bold: true, color: C.pink[2], rtl: true }, inner);
      if (paint) drawText(ctx, head, P, y, inner, "center", true);
      y += head.h + 4;
      for (const x of c.cases) {
        breaks.push(y);
        y += 8;
        const label = (x.icon ? x.icon + " " : "") + x.case;
        font(ctx, 14, true);
        const chip = x.time != null ? chipW(ctx, x.time) + 8 : 0;
        const pillText = textBlock(ctx, { text: label, size: 14, bold: true }, Math.min(inner - 40, 640) - chip);
        const pillW = Math.min(inner, Math.max(...pillText.lines.map((l) => (font(ctx, 14, true), ctx.measureText(l).width))) + 28 + chip);
        const pillH = pillText.h + 10;
        if (paint) {
          const px = (W - pillW) / 2;
          ctx.fillStyle = C.card; ctx.strokeStyle = C.muted; ctx.lineWidth = 1; ctx.setLineDash([4, 3]);
          rounded(ctx, px, y, pillW, pillH, Math.min(pillH / 2, 16)); ctx.fill(); ctx.stroke(); ctx.setLineDash([]);
          const rtlCase = isRtl(x.case);
          const tx = rtlCase ? px + 14 + chip : px + 14;
          drawText(ctx, pillText, tx, y + 5, pillW - 28 - chip, "center", rtlCase);
          if (chip) drawChip(ctx, x.time, rtlCase ? px + 14 + (chip - 8) / 2 : px + pillW - 14 - (chip - 8) / 2, y + pillH / 2);
        }
        y += pillH + 18;
        const results = x.outcomes.length
          ? x.outcomes.map((o, i) => ({ text: o || "—", col: OPINION[i], x: colX(i), w: colW }))
          : [{ text: x.shared, col: C.green, x: P, w: inner }];
        const blocks = results.map((r) => {
          const [headText, ...rest] = r.text.split(/\s+[–—-]\s+/);
          const t = textBlock(ctx, { text: headText, size: 14, bold: true, color: r.col[2] }, r.w - 20);
          const more = rest.length ? textBlock(ctx, { text: rest.join(" – "), size: 14 }, r.w - 20) : null;
          return { ...r, t, more, h: 18 + t.h + (more ? more.h : 0) };
        });
        const rh = Math.max(...blocks.map((b) => b.h));
        if (paint) {
          for (const b of blocks) {
            font(ctx, 15, true); ctx.fillStyle = b.col[0]; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.direction = "ltr";
            ctx.fillText("↓", b.x + b.w / 2, y - 9);
            ctx.fillStyle = C.card; ctx.strokeStyle = C.line; ctx.lineWidth = 1;
            rounded(ctx, b.x, y, b.w, rh, 10); ctx.fill(); ctx.stroke();
            ctx.save(); rounded(ctx, b.x, y, b.w, rh, 10); ctx.clip();
            ctx.fillStyle = b.col[0]; ctx.fillRect(b.x, y, b.w, 3); ctx.restore();
            const ty = drawText(ctx, b.t, b.x + 10, y + 9, b.w - 20, "center", isRtl(b.t.text));
            if (b.more) drawText(ctx, b.more, b.x + 10, ty, b.w - 20, "center", isRtl(b.more.text));
          }
        }
        y += rh;
      }
    }
    y += 20;
    if (paint) {   // the card's outline
      ctx.strokeStyle = C.line; ctx.lineWidth = 1.5;
      rounded(ctx, 0.75, 0.75, W - 1.5, y - 1.5, 14); ctx.stroke();
    }
    return { h: y, breaks };
  };
}

// ------------------------------------------------------- box-and-arrow chart

function drawFlow(chart) {
  const rows = layers(chart);
  const most = Math.max(...rows.map((r) => r.length));
  const order = new Map(chart.nodes.map((n, i) => [n.id, i]));
  const PAD = 18, GX = 28, GY = 58;
  const loop = chart.edges.some((e) => order.get(e.to) < order.get(e.from)) ? 56 : 0;
  const BW = Math.round(Math.max(150, Math.min(230, (CW - PAD * 2 - loop - GX * (most - 1)) / most)));
  const width = Math.max(CW, most * BW + (most - 1) * GX + PAD * 2 + loop);
  return (ctx, paint, W) => {
    const breaks = [];
    // the legend: the kinds of box used
    const used = Object.keys(TYPES).filter((k) => chart.nodes.some((n) => n.type === k));
    font(ctx, 13, false);
    let lx = PAD;
    if (paint) {
      for (const k of used) {
        ctx.fillStyle = NODE[k][0]; rounded(ctx, lx, PAD + 2, 11, 11, 3); ctx.fill();
        ctx.fillStyle = C.muted; ctx.textAlign = "left"; ctx.textBaseline = "middle"; ctx.direction = "ltr";
        ctx.fillText(TYPES[k], lx + 16, PAD + 8);
        lx += 16 + ctx.measureText(TYPES[k]).width + 16;
      }
    }
    let y = PAD + 30;
    const boxes = chart.nodes.map((n) => {
      const label = textBlock(ctx, { text: n.label, size: 15, bold: n.type === "conclusion" || n.type === "halacha" }, BW - 26);
      return { n, label, h: 18 + 16 + 4 + label.h };
    });
    const at = [];
    for (const row of rows) {
      breaks.push(y - GY / 2);
      const rowW = row.length * BW + (row.length - 1) * GX;
      let x = (W - loop - rowW) / 2;
      const h = Math.max(...row.map((i) => boxes[i].h));
      for (const i of row) { at[i] = { x, y, w: BW, h: boxes[i].h }; x += BW + GX; }
      y += h + GY;
    }
    const H = y - GY + PAD;
    if (!paint) return { w: W, h: H, breaks };

    // arrows first, under the boxes
    const idx = new Map(chart.nodes.map((n, i) => [n.id, i]));
    const grey = alpha(C.muted, 0.7);
    const labels = [];
    for (const e of chart.edges) {
      const a = at[idx.get(e.from)], b = at[idx.get(e.to)];
      if (!a || !b) continue;
      ctx.strokeStyle = grey; ctx.fillStyle = grey; ctx.lineWidth = 1.6;
      let x2, y2, ang, mx, my;
      ctx.beginPath();
      if (b.y > a.y) {
        const x1 = a.x + a.w / 2, y1 = a.y + a.h; x2 = b.x + b.w / 2; y2 = b.y - 2;
        const k = (y2 - y1) / 2;
        ctx.setLineDash([]);
        ctx.moveTo(x1, y1); ctx.bezierCurveTo(x1, y1 + k, x2, y2 - k, x2, y2);
        ang = Math.PI / 2; mx = (x1 + x2) / 2; my = (y1 + y2) / 2;
      } else {
        const x1 = a.x + a.w, y1 = a.y + a.h / 2; x2 = b.x + b.w + 2; y2 = b.y + b.h / 2;
        const out = Math.max(x1, x2) + 36;
        ctx.setLineDash([5, 4]);
        ctx.moveTo(x1, y1); ctx.bezierCurveTo(out, y1, out, y2, x2, y2);
        ang = Math.PI; mx = out - 9; my = (y1 + y2) / 2;
      }
      ctx.stroke(); ctx.setLineDash([]);
      ctx.save(); ctx.translate(x2, y2); ctx.rotate(ang);
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(-8, -4.5); ctx.lineTo(-8, 4.5); ctx.closePath(); ctx.fill();
      ctx.restore();
      if (e.label) labels.push({ text: e.label, x: mx, y: my });
    }
    boxes.forEach((b, i) => {
      const { x, y: by, w, h } = at[i];
      const [edge, fill, text] = NODE[b.n.type] || NODE.answer;
      const strong = b.n.type === "conclusion" || b.n.type === "halacha";
      const rtl = isRtl(b.n.label);
      ctx.fillStyle = fill; ctx.strokeStyle = strong ? edge : alpha(edge, 0.45); ctx.lineWidth = 1;
      rounded(ctx, x, by, w, h, 12); ctx.fill(); ctx.stroke();
      // the coloured edge on the side the text starts from
      ctx.save(); rounded(ctx, x, by, w, h, 12); ctx.clip();
      ctx.fillStyle = edge; ctx.fillRect(rtl ? x + w - 4 : x, by, 4, h); ctx.restore();
      font(ctx, 11, true); ctx.fillStyle = text; ctx.textBaseline = "middle"; ctx.direction = "ltr";
      ctx.textAlign = "left"; ctx.fillText((TYPES[b.n.type] || b.n.type).toUpperCase(), x + 13, by + 16);
      if (b.n.time != null) {
        font(ctx, 11, true); ctx.textAlign = "right"; ctx.fillText("▶ " + formatTs(b.n.time), x + w - 11, by + 16);
      }
      drawText(ctx, { ...b.label, color: strong ? "#ffffff" : C.ink }, x + 13, by + 28, w - 26, "start", rtl);
    });
    for (const l of labels) {
      font(ctx, 11, false);
      const tw = ctx.measureText(l.text).width + 14;
      ctx.fillStyle = C.card; ctx.strokeStyle = C.line; ctx.lineWidth = 1;
      rounded(ctx, l.x - tw / 2, l.y - 9, tw, 18, 9); ctx.fill(); ctx.stroke();
      ctx.fillStyle = C.muted; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.direction = isRtl(l.text) ? "rtl" : "ltr";
      ctx.fillText(l.text, l.x, l.y + 1);
    }
    return { w: W, h: H, breaks };
  };
}

// ----------------------------------------------------------------- slices

// Cuts a tall drawing into pieces no taller than ratio × its width, at the gaps
// between sections where possible. -> [{ bytes (JPEG), w, h }] in CSS pixels
async function slices(r, ratio) {
  const maxH = Math.floor(r.w * ratio);
  const out = [];
  let top = 0;
  while (top < r.h - 1) {
    let end = Math.min(r.h, top + maxH);
    if (end < r.h) {
      const ok = (r.breaks || []).filter((b) => b > top + maxH * 0.35 && b <= end);
      if (ok.length) end = Math.max(...ok);
    }
    const piece = document.createElement("canvas");
    piece.width = r.canvas.width;
    piece.height = Math.ceil((end - top) * SCALE);
    piece.getContext("2d").drawImage(r.canvas, 0, Math.floor(top * SCALE), piece.width, piece.height, 0, 0, piece.width, piece.height);
    const blob = await new Promise((res) => piece.toBlob(res, "image/jpeg", 0.88));
    out.push({ bytes: new Uint8Array(await blob.arrayBuffer()), w: r.w, h: end - top });
    top = end;
  }
  return out;
}

// charts (from cleanChart) -> [{ title, slices: [{ bytes, w, h }] }], one per chart.
// ratio: the page's height / width, so each slice fits on a page.
export async function chartPictures(charts, ratio = 1.45) {
  await loadFonts();
  const out = [];
  let n = 0;
  for (const c of charts) {
    n++;
    const r = c.kind === "card" ? render(drawCard(c, n)) : render(drawFlow(c));
    out.push({ kind: c.kind || "flow", title: c.kind === "card" ? "" : c.title, num: n, slices: await slices(r, ratio) });
  }
  return out;
}
