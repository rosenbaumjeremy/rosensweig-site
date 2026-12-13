// The flow chart of a shiur ("Visual summary" tab): boxes for questions, sources,
// answers, opinions and conclusions, joined by arrows. Boxes are HTML (so Hebrew wraps
// and reads right to left properly); the arrows are an SVG drawn underneath.
// Layout: each box goes in a row below the boxes that lead to it; boxes in a row are
// ordered next to their parents. Clicking a box plays the shiur from that moment.

import { appendMixed, formatTs, isRtl } from "./text.js";

export const TYPES = {
  topic: "Topic", question: "Question", source: "Source", answer: "Answer",
  objection: "Objection", opinion: "Opinion", conclusion: "Conclusion", halacha: "Halacha",
};

const GAP_Y = 58, PAD = 16;
let marks = 0;
let GAP_X = 28;

// The direction of a box's text, from its letters. Not dir="auto": that skips the
// Hebrew runs (each is its own right-to-left span), so a Hebrew sentence would be read
// as left to right and its closing . ? : would show at the start, on the right.
const dirOf = (text) => (isRtl(text) ? "rtl" : "ltr");

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

// -> rows: [[node index...]] top to bottom
export function layers(chart) {
  const idx = new Map(chart.nodes.map((n, i) => [n.id, i]));
  const parents = chart.nodes.map(() => []);
  for (const e of chart.edges) {
    const a = idx.get(e.from), b = idx.get(e.to);
    if (a < b) parents[b].push(a);          // arrows back up the shiur don't push a box down
  }
  const rank = [];
  chart.nodes.forEach((_, i) => {
    rank[i] = parents[i].length ? Math.max(...parents[i].map((p) => rank[p] + 1))
      : i === 0 ? 0 : rank[i - 1] + 1;    // a box with no arrow in goes after the one before it
  });
  const rows = [];
  rank.forEach((r, i) => (rows[r] = rows[r] || []).push(i));
  const compact = rows.filter(Boolean);
  // order each row by where its parents sit (one pass, top down)
  const pos = new Map();
  compact.forEach((row) => {
    const key = (i) => (parents[i].length ? parents[i].reduce((s, p) => s + (pos.get(p) ?? 0), 0) / parents[i].length : i / 1000);
    row.sort((a, b) => key(a) - key(b) || a - b);
    row.forEach((i, k) => pos.set(i, k - (row.length - 1) / 2));
  });
  return compact;
}

// Draws chart into box. onNode(node) is called when a box is clicked.
export function renderChart(box, chart, { onNode, hasAudio } = {}) {
  box.innerHTML = "";
  // boxes are as wide as fits the widest row on screen (between 132 and 214 px);
  // past that the chart scrolls sideways
  const rows = layers(chart);
  const most = Math.max(...rows.map((r) => r.length));
  // arrows that loop back up go around the right-hand side: keep room for them
  const order = new Map(chart.nodes.map((n, i) => [n.id, i]));
  const small = box.clientWidth < 520;
  GAP_X = small ? 16 : 28;
  const loop = chart.edges.some((e) => order.get(e.to) < order.get(e.from)) ? (small ? 44 : 56) : 0;
  const W = Math.round(Math.max(116, Math.min(214, (box.clientWidth - PAD * 2 - loop - GAP_X * (most - 1)) / most)));
  const stage = el("div", "fc-stage");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.classList.add("fc-arrows");
  stage.appendChild(svg);
  box.appendChild(stage);

  const cards = chart.nodes.map((n) => {
    const c = el(n.time != null ? "button" : "div", "fc-node t-" + n.type);
    if (n.time != null) {
      c.type = "button";
      c.title = (hasAudio ? "Play from " : "Show in the transcript at ") + formatTs(n.time);
      c.addEventListener("click", () => onNode && onNode(n));
    }
    c.style.width = W + "px";
    const head = el("span", "fc-type", TYPES[n.type] || n.type);
    if (n.time != null) head.appendChild(el("span", "fc-time", formatTs(n.time)));
    const label = el("span", "fc-label");
    label.dir = dirOf(n.label);
    appendMixed(label, n.label);
    c.append(head, label);
    stage.appendChild(c);
    return c;
  });

  // place the boxes row by row, each row centred
  const widest = Math.max(...rows.map((r) => r.length * W + (r.length - 1) * GAP_X));
  const stageW = Math.max(widest + PAD * 2 + loop, box.clientWidth);
  const at = [];
  let y = PAD;
  for (const row of rows) {
    const rowW = row.length * W + (row.length - 1) * GAP_X;
    let x = (stageW - loop - rowW) / 2;
    let h = 0;
    for (const i of row) h = Math.max(h, cards[i].offsetHeight);
    for (const i of row) {
      at[i] = { x, y, w: W, h: cards[i].offsetHeight };
      cards[i].style.left = x + "px";
      cards[i].style.top = y + "px";
      x += W + GAP_X;
    }
    y += h + GAP_Y;
  }
  const stageH = y - GAP_Y + PAD;
  stage.style.width = stageW + "px";
  stage.style.height = stageH + "px";
  svg.setAttribute("width", stageW);
  svg.setAttribute("height", stageH);
  svg.setAttribute("viewBox", `0 0 ${stageW} ${stageH}`);

  const NS = "http://www.w3.org/2000/svg";
  const mark = "fcArrow" + (++marks);
  svg.innerHTML = `<defs><marker id="${mark}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" class="fc-head"/></marker></defs>`;
  const idx = new Map(chart.nodes.map((n, i) => [n.id, i]));
  for (const e of chart.edges) {
    const a = at[idx.get(e.from)], b = at[idx.get(e.to)];
    if (!a || !b) continue;
    const p = document.createElementNS(NS, "path");
    let d, mx, my;
    if (b.y > a.y) {                         // downwards: bottom of one box to top of the next
      const x1 = a.x + a.w / 2, y1 = a.y + a.h, x2 = b.x + b.w / 2, y2 = b.y - 2;
      const k = (y2 - y1) / 2;
      d = `M${x1} ${y1} C${x1} ${y1 + k} ${x2} ${y2 - k} ${x2} ${y2}`;
      mx = (x1 + x2) / 2; my = (y1 + y2) / 2;
    } else {                                 // back up or sideways: around the right-hand side
      const x1 = a.x + a.w, y1 = a.y + a.h / 2, x2 = b.x + b.w + 2, y2 = b.y + b.h / 2;
      const out = Math.max(x1, x2) + 36;
      d = `M${x1} ${y1} C${out} ${y1} ${out} ${y2} ${x2} ${y2}`;
      mx = out - 9; my = (y1 + y2) / 2;
      p.classList.add("back");
    }
    p.setAttribute("d", d);
    p.setAttribute("marker-end", `url(#${mark})`);
    svg.appendChild(p);
    if (e.label) {
      const t = el("span", "fc-edge", e.label);
      t.dir = dirOf(e.label);
      t.style.left = mx + "px";
      t.style.top = my + "px";
      stage.appendChild(t);
    }
  }
}

// The legend: the kinds of box that appear in these charts.
export function legend(charts) {
  const box = el("div", "fc-legend");
  const used = new Set(charts.flatMap((c) => c.nodes.map((n) => n.type)));
  for (const [k, name] of Object.entries(TYPES)) {
    if (!used.has(k)) continue;
    const s = el("span", "fc-key t-" + k);
    s.append(el("i"), name);
    box.appendChild(s);
  }
  return box;
}

// ------------------------------------------------------------------ study cards

// One key question as a card, Morenu style: the question and its principle, the
// opinions side by side (each its own colour), then the נפקא מינות with what each
// opinion rules, or one shared ruling. Times play the shiur from there.
export function renderCard(c, n, { onTime, hasAudio, open } = {}) {
  const d = el("details", "kc");
  d.open = !!open;
  // a card written in Hebrew reads right to left: first opinion on the right
  const words = [c.title, c.case, c.principle, ...c.positions.flatMap((p) => [p.holders, p.ruling, p.reason]),
    ...c.cases.flatMap((x) => [x.case, x.shared, ...x.outcomes])].join(" ");
  d.dir = isRtl(words) ? "rtl" : "ltr";
  const sum = el("summary");
  sum.appendChild(el("span", "kc-n", String(n)));
  const t = el("span", "kc-t");
  t.dir = dirOf(c.title);
  appendMixed(t, c.title);
  sum.appendChild(t);
  if (c.case && c.case !== c.title) {
    const q = el("span", "kc-sub");
    q.dir = dirOf(c.case);
    appendMixed(q, c.case);
    sum.appendChild(q);
  }
  d.appendChild(sum);

  const time = (sec) => {
    if (sec == null) return null;
    const b = el("button", "kc-time", formatTs(sec));
    b.type = "button";
    b.title = (hasAudio ? "Play from " : "Show in the transcript at ") + formatTs(sec);
    b.addEventListener("click", (e) => { e.stopPropagation(); onTime && onTime(sec); });
    return b;
  };
  const mixed = (cls, text) => { const s = el("span", cls); s.dir = dirOf(text); appendMixed(s, text); return s; };

  const body = el("div", "kc-body");
  const many = c.positions.length;
  // the question
  const q = el("div", "kc-q");
  q.appendChild(mixed("kc-q-text", c.case || c.title));
  if (c.principle) q.appendChild(mixed("kc-q-rule", c.principle));
  const qt = time(c.time);
  if (qt) q.appendChild(qt);
  body.appendChild(q);

  // the opinions
  const fork = el("div", "kc-fork" + (many > 1 ? "" : " one"));
  fork.style.setProperty("--n", many);
  c.positions.forEach((p, i) => {
    const br = el("div", "kc-br");
    const op = el("div", "kc-op p" + i);
    if (p.holders || p.time != null) {
      const who = el("span", "kc-who");
      if (p.holders) who.appendChild(mixed("", "📗 " + p.holders));
      const pt = time(p.time);
      if (pt) who.appendChild(pt);
      op.appendChild(who);
    }
    op.appendChild(mixed("kc-view", p.ruling));
    if (p.reason) op.appendChild(mixed("kc-why", p.reason));
    br.appendChild(op);
    fork.appendChild(br);
  });
  body.appendChild(fork);

  // נפקא מינה
  if (c.cases.length) {
    const nm = el("div", "kc-nm");
    nm.style.setProperty("--n", many);
    nm.appendChild(el("div", "kc-nmh", many > 1 ? "🔀 נפקא מינה" : "🔀 למעשה"));
    for (const x of c.cases) {
      const cs = el("div", "kc-case");
      const pill = el("span", "kc-pill");
      pill.appendChild(mixed("", (x.icon ? x.icon + " " : "") + x.case));
      const ct = time(x.time);
      if (ct) pill.appendChild(ct);
      cs.appendChild(pill);
      nm.appendChild(cs);
      const res = (cls, text) => {
        const r = el("div", "kc-res " + cls);
        r.dir = dirOf(text);
        const [head, ...rest] = text.split(/\s+[–—-]\s+/);
        const b = el("b"); appendMixed(b, head); r.appendChild(b);
        if (rest.length) { r.appendChild(document.createTextNode(" – ")); appendMixed(r, rest.join(" – ")); }
        return r;
      };
      if (x.outcomes.length) x.outcomes.forEach((o, i) => nm.appendChild(res("p" + i, o || "—")));
      else nm.appendChild(res("all", x.shared));
    }
    body.appendChild(nm);
  }
  d.appendChild(body);
  return d;
}
