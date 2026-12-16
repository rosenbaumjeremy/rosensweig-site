// Live shiurim: everything the site shows about the shiurim, built from the transcriber's
// database (DB) as it is now. See "Live shiurim" in README.md.
//
//   data/masechtos.json - the list in site/data, plus a card for each new top-level folder
//   data/folders.json, data/library.json, data/s/<id>.json - the shapes site/shim.js loads
//   data/sugyos.json   - the מפתח סוגיות: the hand-written index (site/data/sugyos.json) plus
//                        the shiurim it doesn't have yet in a סוגיא, placed by Gemini (placeNew, on the cron)
//                        and kept in the table rosensweig_sugyos
//   data/ask-notes.json - the notes of the "Ask Claude – Rabbi Rosensweig" page
//                        (its notes.json), which a scheduled task copies there
//
// Only the folder LIBRARY_ROOT of LIBRARY_OWNER and the folders inside it are ever read.
// The only thing written is the site's own table, rosensweig_sugyos.

export const LIVE = /^\/data\/(masechtos\.json|folders\.json|library\.json|sugyos\.json|ask-notes\.json|s\/([0-9a-f-]{36})\.json)$/;

export const SUBTREE =
  "WITH RECURSIVE tree(id) AS (SELECT id FROM folders WHERE id = ?1 AND owner = ?2 " +
  "UNION SELECT f.id FROM folders f JOIN tree t ON f.parent_id = t.id WHERE f.owner = ?2) ";

export function owner(env) {
  return String(env.LIBRARY_OWNER || env.ALLOWED_EMAIL || "").toLowerCase().split(/[\s,;]+/).filter(Boolean)[0] || "";
}

function fresh(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      // new shiurim show within a minute; browsers and Cloudflare keep it that long
      "cache-control": status === 200 ? "public, max-age=60" : "no-store",
    },
  });
}

async function folders(env) {
  const { results } = await env.DB.prepare(
    SUBTREE + "SELECT id, name, parent_id, created_at FROM folders WHERE id IN (SELECT id FROM tree) ORDER BY name COLLATE NOCASE"
  ).bind(env.LIBRARY_ROOT, owner(env)).all();
  return results;
}

// cols: extra columns besides the list's own
async function rows(env, cols = "") {
  const { results } = await env.DB.prepare(
    SUBTREE + "SELECT id, title, source_url, saved_at, duration, folder_id, speaker, image, " +
    "summary IS NOT NULL AS has_summary, sources IS NOT NULL AS has_sources, " +
    "chart IS NOT NULL AS has_chart, talmid IS NOT NULL AS has_talmid, summary, sources" + cols +
    " FROM transcripts WHERE owner = ?2 AND folder_id IN (SELECT id FROM tree) ORDER BY saved_at DESC LIMIT 2000"
  ).bind(env.LIBRARY_ROOT, owner(env)).all();
  return results;
}

async function asset(env, url, path) {
  const r = await env.ASSETS.fetch(new Request(new URL(path, url).href));
  if (!r.ok) throw new Error(path + " " + r.status);
  return r.json();
}

// -> Response, or null to serve the copy in site/data/
export async function liveData(env, url, m) {
  if (!owner(env)) return null;
  if (m[1] === "masechtos.json") {
    const [f, conf] = await Promise.all([folders(env), asset(env, url, "/data/masechtos.json")]);
    return f.length ? fresh(withFolders(conf, f, env.LIBRARY_ROOT)) : null;
  }
  if (m[1] === "folders.json") {
    const f = await folders(env);
    return f.length ? fresh({ root: env.LIBRARY_ROOT, folders: f }) : null;
  }
  if (m[1] === "library.json") {
    const r = await rows(env);
    return r.length ? fresh(r) : null;
  }
  if (m[1] === "sugyos.json") {
    const [f, r, base, conf, placed] = await Promise.all([
      folders(env), rows(env), asset(env, url, "/data/sugyos.json"), asset(env, url, "/data/masechtos.json"), placements(env),
    ]);
    return r.length ? fresh(buildSugyos(base, r, f, conf, placed, env.LIBRARY_ROOT)) : null;
  }
  if (m[1] === "ask-notes.json") {
    const [f, r, conf] = await Promise.all([folders(env), rows(env, ", chart, talmid"), asset(env, url, "/data/masechtos.json")]);
    return r.length ? fresh(buildNotes(r, f, conf, env.LIBRARY_ROOT)) : null;
  }
  // one shiur: { data, extra }, only if it sits in the Rosensweig folders
  const row = await env.DB.prepare(
    SUBTREE + "SELECT data, title, folder_id, summary, sources, chart, talmid, speaker, image, source_url " +
    "FROM transcripts WHERE id = ?3 AND owner = ?2 AND folder_id IN (SELECT id FROM tree)"
  ).bind(env.LIBRARY_ROOT, owner(env), m[2]).first();
  if (!row) return fresh({ detail: "Shiur not found" }, 404);
  const { data, ...extra } = row;
  return fresh({ data: JSON.parse(data), extra });
}

// ------------------------------------------------------------- which מסכת
// As the site's Library does it (shim.js): the top-level folder (under LIBRARY_ROOT) that a
// מסכת's `match` names; failing that, the shiur's title.
function masechtaOf(conf, flist, root) {
  conf = withFolders(conf, flist, root);
  const byId = new Map(flist.map((f) => [f.id, f]));
  const top = (id) => { let f = byId.get(id), n = 0; while (f && f.parent_id && f.parent_id !== root && n++ < 50) f = byId.get(f.parent_id); return f; };
  const list = conf.masechtos.map((m) => ({ ...m, re: new RegExp(m.match, "i") }));
  return (row) => {
    const f = top(row.folder_id);
    return (f && list.find((m) => m.re.test(f.name) || f.name.trim().toLowerCase() === m.en.toLowerCase())) ||
      list.find((m) => m.re.test(row.title || "")) || null;
  };
}
// the shiur's number: the one before " - its subject" ("Beitza 15 - davar she'esh lo matirin part 1" is
// 15), or else the last one in the title
const numberOf = (title) => { const t = String(title), m = t.match(/(?:^|\D)(\d{1,3})\s+[-–—]\s/) || t.match(/(\d+)\s*$/) || t.match(/(\d+)(?!.*\d)/); return m ? Number(m[1]) : 0; };

// ------------------------------------------------------------- מפתח סוגיות

// the shiur's overview and the headings of its flow, as tools/build_sugyos.py takes them
function shiurInfo(row, mas) {
  const summ = row.summary || "";
  const overview = summ.split("# Flow")[0].replace("# Overview", "").trim();
  const flow = [...summ.split("# Conclusions")[0].matchAll(/^## (.+)$/gm)].map((h) => h[1].replace(/^\d+\.\s*/, "").trim());
  return { n: numberOf(row.title), m: mas.he, title: row.title, overview, flow };
}

// Hebrew daf ("סז:", "ג. ; יג.") -> a number to sort by (first daf named), or null
const GEM = { א: 1, ב: 2, ג: 3, ד: 4, ה: 5, ו: 6, ז: 7, ח: 8, ט: 9, י: 10, כ: 20, ך: 20, ל: 30, מ: 40, ם: 40, נ: 50, ן: 50, ס: 60, ע: 70, פ: 80, ף: 80, צ: 90, ץ: 90, ק: 100, ר: 200, ש: 300, ת: 400 };
export function dafValue(daf) {
  const m = String(daf || "").match(/([א-ת]+)[״"׳']?([א-ת])?\s*([.:])/) || String(daf || "").match(/([א-ת]+)/);
  if (!m) return null;
  const word = (m[1] + (m[2] || "")).replace(/[^א-ת]/g, "");
  let n = 0;
  for (const c of word) n += GEM[c] || 0;
  return n ? n * 2 + (m[3] === ":" ? 1 : 0) : null;
}

export function buildSugyos(base, list, flist, conf, placed, root) {
  conf = withFolders(conf, flist, root);
  const mOf = masechtaOf(conf, flist, root);
  const live = new Map(list.map((r) => [r.id, r]));
  const shiurim = {};
  for (const r of list) { const mas = mOf(r); if (mas) shiurim[r.id] = shiurInfo(r, mas); }
  // the hand-written index, without shiurim that are gone
  const keep = (ids) => ids.filter((id) => shiurim[id]);
  const masechtos = conf.masechtos.map((m) => {
    const b = (base.masechtos || []).find((x) => x.key === m.key);
    return { key: m.key, he: m.he, en: m.en, sugyos: b ? b.sugyos.map((s) => ({ ...s, shiurim: keep(s.shiurim) })).filter((s) => s.shiurim.length) : [] };
  });
  const used = new Set();
  for (const m of masechtos) for (const s of m.sugyos) s.shiurim.forEach((id) => used.add(id));
  // then Gemini's placements of the shiurim the hand-written index doesn't have, in shiur order
  const todo = placed.filter((p) => live.has(p.id) && shiurim[p.id] && !used.has(p.id) && p.masechta)
    .sort((a, b) => shiurim[a.id].n - shiurim[b.id].n);
  for (const p of todo) {
    const mas = masechtos.find((m) => m.key === p.masechta);
    if (!mas) continue;
    const topics = safeList(p.topics);
    let s = mas.sugyos.find((x) => x.he === p.sugya);
    if (s) {
      s.shiurim.push(p.id);
      for (const t of topics.slice(0, 4)) if (!s.topics.includes(t)) s.topics.push(t);
    } else {
      s = { daf: p.daf || "", he: p.sugya, shiurim: [p.id], topics };
      const v = dafValue(s.daf);
      let at = mas.sugyos.length;
      if (v != null) {
        // after the last סוגיא whose daf comes before it
        let last = -1;
        mas.sugyos.forEach((x, i) => { const w = dafValue(x.daf); if (w != null && w <= v) last = i; });
        at = last + 1;
        while (at < mas.sugyos.length && dafValue(mas.sugyos[at].daf) == null) at++;
      }
      mas.sugyos.splice(at, 0, s);
    }
    used.add(p.id);
  }
  // the מפתח מושגים is the hand-written one as it is: the page itself adds the live shiurim
  // whose summaries match each concept's words (sugyos.js)
  return { ...base, masechtos: masechtos.filter((m) => m.sugyos.length), shiurim };
}

function safeList(v) {
  try { const a = typeof v === "string" ? JSON.parse(v) : v; return Array.isArray(a) ? a.map(String).filter(Boolean) : []; } catch { return []; }
}

// ---- placing new shiurim (cron)

const TABLE = "CREATE TABLE IF NOT EXISTS rosensweig_sugyos (id TEXT PRIMARY KEY, masechta TEXT, daf TEXT, " +
  "sugya TEXT, topics TEXT, concepts TEXT, placed_at TEXT NOT NULL)";

async function placements(env) {
  try {
    const { results } = await env.DB.prepare("SELECT * FROM rosensweig_sugyos").all();
    return results;
  } catch { return []; } // the table is made by the first cron run
}

// Every cron run (every 10 minutes): place up to `max` shiurim that have a summary but are in no סוגיא yet.
// Each is asked about once; a shiur of no known מסכת is recorded as such and skipped.
export async function placeNew(env, origin, generate, max = 4) {
  if (!env.DB || !env.LIBRARY_ROOT || !owner(env)) return [];
  await env.DB.prepare(TABLE).run();
  const url = new URL(origin);
  const [f, list, base, conf, placed] = await Promise.all([
    folders(env), rows(env), asset(env, url, "/data/sugyos.json"), asset(env, url, "/data/masechtos.json"), placements(env),
  ]);
  const mOf = masechtaOf(conf, f, env.LIBRARY_ROOT);
  const done = new Set(placed.map((p) => p.id));
  for (const m of base.masechtos || []) for (const s of m.sugyos) s.shiurim.forEach((id) => done.add(id));
  // in shiur order within each series, so each one sees where the one before it went
  const series = (t) => String(t || "").replace(/(^|\D)\d{1,3}\s+[-–—]\s.*$/, "$1").replace(/\d+\s*$/, "").trim();
  const todo = list.filter((r) => r.summary && !done.has(r.id))
    .sort((a, b) => series(a.title).localeCompare(series(b.title)) || numberOf(a.title) - numberOf(b.title)).slice(0, max);
  const out = [];
  for (const r of todo) {
    const mas = mOf(r);
    const save = (p) => env.DB.prepare(
      "INSERT OR REPLACE INTO rosensweig_sugyos (id, masechta, daf, sugya, topics, concepts, placed_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).bind(r.id, p.masechta, p.daf || "", p.sugya || "", JSON.stringify(p.topics || []), JSON.stringify(p.concepts || []), new Date().toISOString()).run();
    if (!mas) { await save({ masechta: "" }); out.push({ id: r.id, title: r.title, skipped: "no מסכת" }); continue; }
    // what the index has now for this מסכת, with what was placed before
    const now = buildSugyos(base, list, f, conf, placed, env.LIBRARY_ROOT);
    const sug = ((now.masechtos.find((m) => m.key === mas.key) || {}).sugyos) || [];
    const p = await askGemini(env, generate, r, mas, sug);
    if (!p) { out.push({ id: r.id, title: r.title, failed: true }); continue; } // tried again next run
    await save(p);
    placed.push({ id: r.id, ...p, topics: JSON.stringify(p.topics), concepts: "[]" });
    out.push({ id: r.id, title: r.title, sugya: p.sugya });
  }
  return out;
}

async function askGemini(env, generate, r, mas, sug) {
  let sources = [];
  try { sources = JSON.parse(r.sources || "[]").map((s) => s.cited).filter(Boolean); } catch {}
  const prompt = `You keep the index of סוגיות (מפתח סוגיות) for Rabbi Michael Rosensweig's Gemara shiurim on מסכת ${mas.he} (${mas.en}).
A new shiur needs to be placed in the index.

THE INDEX FOR ${mas.he} NOW (number. [daf] name — topics):
${sug.length ? sug.map((s, i) => `${i + 1}. [${s.daf || "—"}] ${s.he} — ${s.topics.join("; ")}`).join("\n") : "(empty: this is the first shiur on this מסכת)"}

THE NEW SHIUR: ${r.title}
SUMMARY:
${String(r.summary || "").slice(0, 9000)}

מראה מקומות: ${sources.slice(0, 40).join("; ")}

Decide:
- sugya: the number of the סוגיא in the index above that this shiur continues or belongs to, or 0 if it learns a סוגיא that is not there yet. Shiurim usually continue the סוגיא of the shiur before them.
- new_daf / new_name: only when sugya is 0. The daf in Hebrew like the index ("סז:", "ג. – ד:", several separated by " ; "), or "" for an introduction or a topic not on one daf; the name in Hebrew in the same style as the index ("X – Y").
- topics: 3 to 8 short Hebrew topics of this shiur, in the style of the index.`;
  const body = JSON.stringify({
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.2,
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          sugya: { type: "INTEGER" }, new_daf: { type: "STRING" }, new_name: { type: "STRING" },
          topics: { type: "ARRAY", items: { type: "STRING" } },
        },
        required: ["sugya", "topics"],
      },
    },
  });
  try {
    const { r: res } = await generate(env, "gemini-flash-latest", new TextEncoder().encode(body).buffer, false);
    if (!res.ok) { console.log("Gemini", res.status, (await res.text()).slice(0, 300)); return null; }
    const j = await res.json();
    const a = JSON.parse(j.candidates[0].content.parts.map((p) => p.text || "").join(""));
    const pick = sug[Number(a.sugya) - 1];
    const name = pick ? pick.he : String(a.new_name || "").trim();
    if (!name) return null;
    return {
      masechta: mas.key, sugya: name.slice(0, 200), daf: pick ? pick.daf : String(a.new_daf || "").trim().slice(0, 60),
      topics: safeList(a.topics).slice(0, 8).map((t) => t.slice(0, 120)),
    };
  } catch (err) {
    console.log("placing failed:", (err && err.message) || err);
    return null;
  }
}

// ------------------------------------------------------------- Ask Claude notes
// The "Ask Claude – Rabbi Rosensweig" page's notes.json: for each shiur a summary note
// (summary, visual summary cards, מראה מקומות; id like yev-12) and its תלמיד מובהק notes
// (yev-12-t), as plain text, with where it is on the site (h: the shiur's page).

const PREFIX = { kiddushin: "kid", yevamos: "yev", kesuvos: "ket", bavametzia: "bm", shabbos: "shab", gittin: "git", shevuos: "shev" };

const plain = (md) => String(md || "").split("\n").map((l) => l.replace(/^#+\s*/, "")).join("\n").trim();

function chartText(chart) {
  let c;
  try { c = typeof chart === "string" ? JSON.parse(chart) : chart; } catch { return ""; }
  const cards = (c && Array.isArray(c.charts) ? c.charts : []).filter((x) => x && x.title);
  return cards.map((x) => {
    const head = `Flow chart: ${x.title}${x.case ? " — " + x.case : ""}${x.principle ? ` (principle: ${x.principle})` : ""}`;
    const pos = (x.positions || []).map((p) => `- ${[].concat(p.holders || []).join(" · ")}: ${p.ruling || ""}${p.reason ? " — " + p.reason : ""}`);
    const cases = (x.cases || []).map((k) => `- נפקא מינה: ${k.case || ""} → ${k.shared || (k.outcomes || []).join(" / ")}`);
    return [head, ...pos, ...cases].join("\n");
  }).join("\n");
}

function sourcesText(sources) {
  let s;
  try { s = typeof sources === "string" ? JSON.parse(sources) : sources; } catch { return ""; }
  if (!Array.isArray(s) || !s.length) return "";
  return "מראה מקומות:\n" + s.map((x) => `- ${x.cited || x.ref || ""}${x.note ? " — " + x.note : ""}`).join("\n");
}

const talmidText = (t) => String(t || "").split("\n").map((l) => l.replace(/^#+\s*/, "").replace(/^(-\s*)?\[\d+(?::\d+){1,2}\]\s*/, "$1")).join("\n").trim();

export function buildNotes(list, flist, conf, root) {
  conf = withFolders(conf, flist, root);
  const mOf = masechtaOf(conf, flist, root);
  const order = new Map(conf.masechtos.map((m, i) => [m.key, i]));
  const items = list.map((r) => ({ r, mas: mOf(r), n: numberOf(r.title) })).filter((x) => x.mas && (x.r.summary || x.r.talmid));
  items.sort((a, b) => order.get(a.mas.key) - order.get(b.mas.key) || a.n - b.n || String(a.r.title).localeCompare(String(b.r.title)));
  const taken = new Set(), out = [];
  const yije = new Set(items.filter((x) => /^YIJE\b/i.test(x.r.title)).map((x) => x.mas.key));
  // two series on one מסכת, both with a שיעור 1: the one whose title has its year says it
  const YEARS = { 5783: "תשפ״ג", 5784: "תשפ״ד", 5785: "תשפ״ה", 5786: "תשפ״ו", 5787: "תשפ״ז", 5788: "תשפ״ח", 5789: "תשפ״ט" };
  const times = new Map();
  for (const x of items) { const k = x.mas.key + " " + x.n; times.set(k, (times.get(k) || 0) + 1); }
  const twice = new Set([...times].filter(([, c]) => c > 1).map(([k]) => k.split(" ")[0]));
  for (const { r, mas, n } of items) {
    // the main series of the מסכת: YIJE's where it has one; other shiurim there get "-d" and a note
    const main = /^YIJE\b/i.test(r.title) || !yije.has(mas.key);
    const y = twice.has(mas.key) && (String(r.title).match(/\b57\d\d\b/) || [])[0];
    let id = `${PREFIX[mas.key] || mas.key}${main ? "" : "-d"}-${n}`;
    for (let k = 2; taken.has(id); k++) id = `${PREFIX[mas.key] || mas.key}${main ? "" : "-d"}-${n}-${k}`;
    taken.add(id);
    const w = main ? { he: `${mas.he} · שיעור ${n}${y ? " (" + (YEARS[y] || y) + ")" : ""}`, en: `${mas.en} · shiur ${n}${y ? " (" + y + ")" : ""}` }
      : { he: `${mas.he} · שיעור ${n} (שיעור ${mas.he})`, en: `${mas.en} · shiur ${n} (${mas.en} shiur)` };
    const h = "s/" + r.id;
    if (r.summary) {
      out.push({ id, h, w, t: { en: `${r.title} — summary`, he: `${r.title} — סיכום` },
        x: { en: [plain(r.summary), chartText(r.chart), sourcesText(r.sources)].filter(Boolean).join("\n") } });
    }
    if (r.talmid) {
      out.push({ id: id + "-t", h, w, t: { en: `${r.title} — תלמיד מובהק notes`, he: `${r.title} — תלמיד מובהק` }, x: { en: talmidText(r.talmid) } });
    }
  }
  return out;
}

// ------------------------------------------------------------- the מסכתות
// data/masechtos.json, plus a card for every top-level folder (under LIBRARY_ROOT) that it
// doesn't list: a masechta's name (in any usual spelling) gets its Hebrew name and סדר and its
// place in Shas order; any other folder gets a card with its own name, at the end.

// [key, Hebrew, English, סדר, other spellings]
const SHAS = [
  ["berachos", "ברכות", "Berachos", "זרעים", "Berakhot|Brachot|Berachot|Brachos"],
  ["shabbos", "שבת", "Shabbos", "מועד", "Shabbat|Shabbath|Shabbes"],
  ["eruvin", "עירובין", "Eruvin", "מועד", "Eiruvin|Erubin"],
  ["pesachim", "פסחים", "Pesachim", "מועד", "Pesahim|Psachim"],
  ["shekalim", "שקלים", "Shekalim", "מועד", "Shkalim"],
  ["yoma", "יומא", "Yoma", "מועד", ""],
  ["sukkah", "סוכה", "Sukkah", "מועד", "Succah|Sukka|Sukah"],
  ["beitzah", "ביצה", "Beitzah", "מועד", "Beitza|Beitsah|Betzah|Beitzo"],
  ["roshhashanah", "ראש השנה", "Rosh Hashanah", "מועד", "Rosh Hashana|Rosh HaShanah|Rosh HaShana"],
  ["taanis", "תענית", "Taanis", "מועד", "Taanit|Ta'anit|Ta'anis"],
  ["megillah", "מגילה", "Megillah", "מועד", "Megilla|Megilah"],
  ["moedkatan", "מועד קטן", "Moed Katan", "מועד", "Mo'ed Katan|Moed Kattan"],
  ["chagigah", "חגיגה", "Chagigah", "מועד", "Chagiga|Hagigah"],
  ["yevamos", "יבמות", "Yevamos", "נשים", "Yevamot|Yevamoth|Yebamot"],
  ["kesuvos", "כתובות", "Kesuvos", "נשים", "Ketuvot|Ketubot|Kesubos|Kethuboth|Kesubot"],
  ["nedarim", "נדרים", "Nedarim", "נשים", ""],
  ["nazir", "נזיר", "Nazir", "נשים", ""],
  ["sotah", "סוטה", "Sotah", "נשים", "Sota"],
  ["gittin", "גיטין", "Gittin", "נשים", "Gitin|Gitten"],
  ["kiddushin", "קידושין", "Kiddushin", "נשים", "Kidushin|Qiddushin"],
  ["bavakamma", "בבא קמא", "Bava Kamma", "נזיקין", "Bava Kama|Baba Kamma|Baba Kama|Bava Qamma"],
  ["bavametzia", "בבא מציעא", "Bava Metzia", "נזיקין", "Bava Metziah|Baba Metzia|Bava Metsia|Baba Metziah"],
  ["bavabasra", "בבא בתרא", "Bava Basra", "נזיקין", "Bava Batra|Baba Basra|Baba Batra"],
  ["sanhedrin", "סנהדרין", "Sanhedrin", "נזיקין", ""],
  ["makkos", "מכות", "Makkos", "נזיקין", "Makkot|Makot|Makos"],
  ["shevuos", "שבועות", "Shevuos", "נזיקין", "Shevuot|Shvuot|Shevuoth|Shvuos|Shavuos|Shavuot"],
  ["avodahzarah", "עבודה זרה", "Avodah Zarah", "נזיקין", "Avoda Zara|Avodah Zara|Avoda Zarah"],
  ["horayos", "הוריות", "Horayos", "נזיקין", "Horayot|Horiyos|Horiyot"],
  ["zevachim", "זבחים", "Zevachim", "קדשים", "Zevahim|Zbachim"],
  ["menachos", "מנחות", "Menachos", "קדשים", "Menachot|Menahot"],
  ["chullin", "חולין", "Chullin", "קדשים", "Chulin|Hullin"],
  ["bechoros", "בכורות", "Bechoros", "קדשים", "Bechorot|Bekhorot"],
  ["arachin", "ערכין", "Arachin", "קדשים", "Arakhin|Erchin"],
  ["temurah", "תמורה", "Temurah", "קדשים", "Temura"],
  ["kereisos", "כריתות", "Kereisos", "קדשים", "Keritot|Kerisos|Kreisos"],
  ["meilah", "מעילה", "Meilah", "קדשים", "Me'ilah|Meila"],
  ["tamid", "תמיד", "Tamid", "קדשים", ""],
  ["niddah", "נדה", "Niddah", "טהרות", "Nidah|Nida|Nidda"],
];
const shasRe = (s) => new RegExp("^\\s*(" + [s[2], ...(s[4] ? s[4].split("|") : [])].map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "[\\s-]*")).join("|") + ")\\s*$", "i");

export function withFolders(conf, flist, root) {
  const tops = flist.filter((f) => f.parent_id === root && f.id !== root);
  const list = conf.masechtos.map((m) => ({ ...m }));
  const covered = (f) => list.some((m) => new RegExp(m.match, "i").test(f.name) || f.name.trim().toLowerCase() === String(m.en).toLowerCase());
  const rank = (key) => SHAS.findIndex((s) => s[0] === key);
  const extra = [];
  for (const f of tops.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))) {
    if (covered(f)) continue;
    const s = SHAS.find((x) => shasRe(x).test(f.name) || f.name.trim() === x[1]);
    if (s && list.some((m) => m.key === s[0])) continue;
    const name = f.name.trim();
    const m = s
      ? { key: s[0], he: s[1], en: s[2], seder: s[3], match: "\\b" + shasRe(s).source.replace(/^\^\\s\*|\\s\*\$$/g, "") + "\\b", auto: true }
      : { key: "f-" + f.id.slice(0, 8), he: name, en: name, seder: "", match: "^" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", auto: true };
    // the folder's own name always matches it
    if (s && !new RegExp(m.match, "i").test(name)) m.match = "(" + m.match + "|^" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$)";
    if (s) {
      // after the last מסכת that comes before it in Shas
      let at = 0;
      list.forEach((x, i) => { const r = rank(x.key); if (r >= 0 && r < rank(s[0])) at = i + 1; });
      list.splice(at, 0, m);
    } else extra.push(m);
  }
  return { ...conf, masechtos: list.concat(extra) };
}
