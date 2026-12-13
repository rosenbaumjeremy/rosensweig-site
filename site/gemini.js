// The transcriber's gemini.js, cut down to what this site uses: reading Sefaria texts,
// the chart and notes helpers, and שקלא וטריא (one Gemini request through the worker,
// /api/gemini). Nothing here transcribes or writes.

const NO = () => { throw new Error("This site only shows shiurim; it doesn't write anything."); };
export const fetchSources = NO, buildPrompt = NO, transcribeChunk = NO, analyze = NO, makeChart = NO,
  linkSources = async (l) => l, writeTalmid = NO, analysisRequest = NO, talmidRequest = NO, chartRequest = NO,
  transcribeRequest = NO, transcribeFile = NO, segmentsFromResponse = NO, analysisFromResponse = NO,
  talmidFromResponse = NO, chartFromResponse = NO, summarize = NO;
export function onGeminiWait() {}
export const RESPONSE_SCHEMA = {};
export function responseText() { return ""; }

function flatten(node, out = []) {
  if (typeof node === "string") out.push(node);
  else if (Array.isArray(node)) node.forEach((n) => flatten(n, out));
  return out;
}

// ---------------------------------------------------------------- Sefaria
const MAX_SHOWN = 80;
export async function sefariaText(ref) {
  const r = await fetch("https://www.sefaria.org/api/v3/texts/" + encodeURIComponent(ref) +
    "?version=hebrew&version=english&return_format=text_only");
  if (!r.ok) throw new Error(`Sefaria answered ${r.status}`);
  const data = await r.json();
  const pick = (lang) => (data.versions || []).find((v) => v.language === lang);
  const clean = (v) => (v ? flatten(v.text).map((t) => t.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").trim()).filter(Boolean) : []);
  const he = clean(pick("he")), en = clean(pick("en"));
  const more = he.length > MAX_SHOWN || en.length > MAX_SHOWN;
  return {
    ref: data.ref || ref, he: he.slice(0, MAX_SHOWN), en: en.slice(0, MAX_SHOWN), more,
    heVersion: (pick("he") || {}).versionTitle || "", enVersion: (pick("en") || {}).versionTitle || "",
  };
}

// ---------------------------------------------------------------- unchanged helpers
const NODE_TYPES = ["topic", "question", "source", "answer", "objection", "opinion", "conclusion", "halacha"];
const HE_TITLES = ["הרב", "הגאון", "הרבנית", "ר'", "ר׳", "רבי", "ד\"ר", "ד״ר"];
const TITLES = { rabbi: "Rabbi", rav: "Rav", harav: "Rav", "ha-rav": "Rav", hagaon: "Rav", rebbetzin: "Rebbetzin",
  rebbitzen: "Rebbetzin", rabbanit: "Rabbanit", dr: "Dr.", "dr.": "Dr.", prof: "Prof.", "prof.": "Prof.",
  mrs: "Mrs.", "mrs.": "Mrs.", ms: "Ms.", "ms.": "Ms.", mr: "Mr.", "mr.": "Mr.", "r'": "Rabbi", "r.": "Rabbi" };

export function parseTs(ts) {
  const nums = (String(ts || "").match(/\d+(?:\.\d+)?/g) || []).map(Number).slice(-3);
  return nums.reduce((t, n) => t * 60 + n, 0);
}

export function timedText(segments) {
  return segments.map((s) => {
    const t = Math.floor(s.start || 0);
    const ts = Math.floor(t / 60) + ":" + String(t % 60).padStart(2, "0");
    return `[${ts}] ${s.speaker ? s.speaker + ": " : ""}${s.text}`;
  }).join("\n");
}

export function speakerShort(name) {
  let s = String(name || "").replace(/\s*\(.*?\)\s*/g, " ")
    .replace(/\b(shlit["״']?a|zt["״']?l|z["״']?l|jr\.?|sr\.?)(?=\s|$|,)/gi, "")
    .replace(/שליט["״]א|זצ["״]ל|ז["״]ל/g, "").replace(/[,\s]+$/, "").trim();
  if (!s || /\s(and|&|ו)\s|,|\//i.test(s)) return "";
  const words = s.split(/\s+/);
  const heb = /[א-ת]/.test(s);
  let title = "";
  if (heb && HE_TITLES.includes(words[0])) title = words.shift();
  else if (TITLES[words[0].toLowerCase()]) title = TITLES[words.shift().toLowerCase()];
  if (!title && words.length >= 1 && /^rosh$/i.test(words[0])) return "";
  if (!words.length) return "";
  const last = words[words.length - 1];
  return `${title || (heb ? "הרב" : "Rabbi")} ${last}`;
}

export function talmidWithName(text, speaker) {
  const short = speakerShort(speaker);
  if (!short || !text) return text;
  return String(text).replace(/\b[Tt]he Rav\b/g, short);
}
export function talmidBody() { NO(); }
export function parseTalmid() { NO(); }

export function parseTalmidText(text) {
  const out = [];
  const take = (s) => {
    const m = s.match(/^\[(\d+(?::\d{1,2}){1,2})\]\s*/);
    return m ? { time: parseTs(m[1]), text: s.slice(m[0].length) } : { time: null, text: s };
  };
  for (const raw of String(text || "").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (/^#\s/.test(line)) { const h = take(line.replace(/^#\s+/, "")); out.push({ title: h.text, time: h.time, points: [] }); continue; }
    if (!out.length) out.push({ title: "", time: null, points: [] });
    out[out.length - 1].points.push(take(line.replace(/^[-•]\s+/, "")));
  }
  return out;
}

export function talmidPlain(text) {
  return parseTalmidText(text).map((sec) => [
    sec.title,
    ...sec.points.map((p) => "• " + p.text),
  ].filter(Boolean).join("\n")).join("\n\n");
}

export function cleanChart(c) {
  if (!c) return null;
  const list = Array.isArray(c.charts) ? c.charts : Array.isArray(c.nodes) ? [{ title: "", ...c }] : [];
  const charts = list.slice(0, 8).map((x) => (x && Array.isArray(x.positions) ? cleanCard(x) : cleanOne(x))).filter(Boolean);
  return charts.length ? { charts } : null;
}

const str = (v, n) => String(v || "").trim().slice(0, n);
const secs = (t) => (typeof t === "number" ? t : t ? parseTs(t) : null);

function cleanCard(c) {
  const positions = c.positions.slice(0, 4).map((p) => ({
    holders: str(p && p.holders, 120), ruling: str(p && p.ruling, 120), reason: str(p && p.reason, 200), time: secs(p && p.time),
  })).filter((p) => p.ruling);
  if (!positions.length) return null;
  const cases = (Array.isArray(c.cases) ? c.cases : []).slice(0, 6).map((x) => {
    let outcomes = (Array.isArray(x && x.outcomes) ? x.outcomes : []).map((o) => str(o, 120));
    let shared = str(x && x.shared, 200);
    if (outcomes.length !== positions.length || positions.length < 2) {
      if (!shared) shared = outcomes.find(Boolean) || "";
      outcomes = [];
    } else if (outcomes.every((o) => o === outcomes[0])) { shared = shared || outcomes[0]; outcomes = []; }
    return { icon: str(x && x.icon, 8), case: str(x && x.case, 200), outcomes, shared, time: secs(x && x.time) };
  }).filter((x) => x.case && (x.outcomes.length || x.shared));
  return {
    kind: "card", title: str(c.title, 120) || str(c.case, 120), case: str(c.case, 200),
    principle: str(c.principle, 120), time: secs(c.time), positions, cases,
  };
}

function cleanOne(c) {
  if (!c || !Array.isArray(c.nodes)) return null;
  const nodes = [], ids = new Set();
  for (const n of c.nodes.slice(0, 40)) {
    const id = String((n && n.id) || "").trim(), label = String((n && n.label) || "").trim();
    if (!id || !label || ids.has(id)) continue;
    ids.add(id);
    const time = typeof n.time === "number" ? n.time : n.time ? parseTs(n.time) : null;
    nodes.push({ id, type: NODE_TYPES.includes(n.type) ? n.type : "answer", label: label.slice(0, 200), time });
  }
  const seen = new Set();
  const edges = (Array.isArray(c.edges) ? c.edges : []).map((e) => ({
    from: String((e && e.from) || "").trim(), to: String((e && e.to) || "").trim(),
    label: String((e && e.label) || "").trim().slice(0, 40),
  })).filter((e) => {
    const k = e.from + ">" + e.to;
    if (e.from === e.to || !ids.has(e.from) || !ids.has(e.to) || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return nodes.length >= 2 ? { title: String(c.title || "").trim().slice(0, 120), nodes, edges } : null;
}

// ---------------------------------------------------------------- שקלא וטריא (Claude)
const ASK_RULES = `You are a chavrusa helping someone review a Torah shiur they have the recording of.
Everything you know about the shiur is below: its timestamped transcript (English mixed with
Hebrew and Aramaic), and, when there is one, its summary and list of sources (מראה מקומות).

How to answer:
- Answer only from this shiur. If the shiur doesn't say, say so plainly; you may then add
  general knowledge, clearly marked as not from the shiur.
- Back up what you say with the moment in the recording, written as [m:ss] or [h:mm:ss]
  exactly as in the transcript (a range: [12:05-14:30]). Every claim about what the speaker
  said gets one. The page turns these into buttons that go to that moment.
- Answer in the language of the question. Hebrew and Aramaic terms and quotes go in Hebrew
  script, with ״ and ׳ for abbreviations (רש״י, ד״ה), never the keyboard " or '.
- Be concise: a few short paragraphs at most. Plain text; "- " for a list; no headings,
  no other markdown.
- To quote the speaker, quote the transcript word for word.
- If asked to quiz or test, ask one question at a time and wait for the answer.`;

export async function askShiur(shiur, history, question, model = "lite") {
  const parts = [ASK_RULES, "", `Title: ${shiur.title || "Untitled"}`];
  if (shiur.speaker) parts.push(`Speaker: ${shiur.speaker}`);
  if (shiur.duration) {
    const d = Math.floor(shiur.duration);
    parts.push(`Length: ${Math.floor(d / 60)}:${String(d % 60).padStart(2, "0")}`);
  }
  if ((shiur.summary || "").trim()) parts.push("", "=== SUMMARY ===", shiur.summary.trim());
  const mk = (shiur.mekorot || []).filter((m) => m && m.cited);
  if (mk.length) {
    parts.push("", "=== SOURCES (מראה מקומות) ===");
    for (const m of mk) {
      const t = m.time != null ? Math.floor(m.time) : null;
      const ts = t != null ? `[${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}] ` : "";
      parts.push(`- ${ts}${m.cited}${m.note ? " — " + m.note : ""}`);
    }
  }
  parts.push("", "=== TRANSCRIPT ===", timedText(shiur.segments || []));
  const contents = history.slice(-12).map((m) => ({ role: m.role === "model" ? "model" : "user", parts: [{ text: m.text }] }));
  contents.push({ role: "user", parts: [{ text: question }] });
  const body = (thinking) => JSON.stringify({
    systemInstruction: { parts: [{ text: parts.join("\n") }] },
    contents,
    generationConfig: { maxOutputTokens: 2048, ...(thinking ? { thinkingConfig: { thinkingLevel: "low" } } : {}) },
  });
  const call = async (thinking) => {
    const r = await fetch("/api/gemini?model=" + model, { method: "POST", headers: { "content-type": "application/json" }, body: body(thinking) });
    const text = await r.text();
    if (r.status === 429) throw new Error("Gemini's limit was reached for now — try again in a little while.");
    if (r.status === 401) { const e = new Error("שקלא וטריא is for signed-in users."); e.signin = true; throw e; }
    if (!r.ok) {
      let msg = text; try { msg = JSON.parse(text).detail || (JSON.parse(text).error || {}).message || text; } catch {}
      throw new Error(`(${r.status}) ${String(msg).slice(0, 300)}`);
    }
    return JSON.parse(text);
  };
  let data;
  try { data = await call(true); }
  catch (err) { if (!/\(400\)/.test(err.message) || !/think/i.test(err.message)) throw err; data = await call(false); }
  const cand = (data.candidates || [])[0] || {};
  const text = ((cand.content || {}).parts || []).filter((p) => !p.thought).map((p) => p.text || "").join("").trim();
  if (!text) throw new Error("Gemini returned an empty answer — try asking again.");
  return text;
}
