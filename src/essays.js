// The Essay tab, written by Gemini in batch mode (half price) — README.md → "Essays".
//
// Nothing is sent to Gemini except by a button (home page: the next 25; Library: the selected
// shiurim). Every cron run (every 10 minutes) only does step 1:
//   1. asks Gemini about the batches it sent that aren't finished; when one is, saves each
//      essay (checked: a title, sections, a note for every footnote) in rosensweig_essays;
//   2. (buttons only) sends a batch with the next PER_RUN shiurim (not already in a waiting batch) that have תלמיד מובהק notes and no essay yet — in shiur order, with the same
//      instructions the essays in site/data/essays/ were written with, and Shabbos 1 as the model.
// A shiur whose essay failed is sent again in the next batch, up to MAX_TRIES times.
// An essay file in site/data/essays/ (listed in its index.json) always wins: those shiurim are never sent to Gemini.
// Batches use their own key, GEMINI_BATCH_KEY (a paid project: the free tier has no batch mode).
// Nothing else reads it: שקלא וטריא and the sugya placement keep GEMINI_API_KEY / GEMINI_FREE_KEY.
// To have one written again, delete its row:
//   npx wrangler d1 execute shiur-transcriber --remote --command "DELETE FROM rosensweig_essays WHERE id = '<shiur id>'"

import { SUBTREE, owner } from "./live.js";
import { hebrewTitle, withHead } from "../site/essay.js";

const TABLES = [
  "CREATE TABLE IF NOT EXISTS rosensweig_essays (id TEXT PRIMARY KEY, essay TEXT, model TEXT, " +
    "tries INTEGER NOT NULL DEFAULT 0, error TEXT, written_at TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS rosensweig_essay_batches (name TEXT PRIMARY KEY, ids TEXT NOT NULL, state TEXT NOT NULL, " +
    "created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
];
// The shiur transcriber writes its essays in the same table, for any shiur in its library;
// what this site shows or counts is only the shiurim in the Rosensweig folders.
const OURS = "id IN (SELECT id FROM transcripts WHERE owner = ?2 AND folder_id IN (SELECT id FROM tree))";
const MODEL = "gemini-flash-latest";
const API = "https://generativelanguage.googleapis.com/v1beta/";
const MODEL_ESSAY = "/data/essays/9775132d-72c4-4e69-b74d-5a21b5b830c8.md"; // Shabbos 1
const MAX_TRIES = 3;
const MAX_BATCH_BYTES = 15_000_000;   // Gemini takes up to 20 MB of inline requests per batch
const PER_RUN = 25;                   // shiurim sent per cron run (a few batches can wait at once)
const TRANSCRIPT_CHARS = 60000;
const FINAL = ["succeeded", "failed", "cancelled", "expired"];
const batchState = (s) => String(s || "").replace(/^(JOB|BATCH)_STATE_/, "").toLowerCase();

// /data/essays/<id>.md that isn't a file in site/: the one Gemini wrote, if any, with its
// Hebrew title and דף from data/essays/meta.json where that has them
export async function essayFromDb(env, id, origin) {
  if (!env.DB) return null;
  try {
    const row = await env.DB.prepare(SUBTREE + "SELECT essay FROM rosensweig_essays WHERE id = ?3 AND essay IS NOT NULL AND " + OURS)
      .bind(env.LIBRARY_ROOT, owner(env), id).first();
    if (!row) return null;
    let meta = {};
    try { meta = (await (await env.ASSETS.fetch(new Request(new URL("/data/essays/meta.json", origin).href))).json())[id] || {}; } catch {}
    return new Response(withHead(row.essay, meta), { headers: { "content-type": "text/markdown; charset=utf-8", "cache-control": "public, max-age=300" } });
  } catch { return null; } // the tables are made by the first cron run
}

// /data/essays/status.json: how far the essays are (counts and batch states only)
export async function essayStatus(env) {
  const head = { "content-type": "application/json", "cache-control": "no-store" };
  try {
    const e = await env.DB.prepare(SUBTREE + "SELECT SUM(essay IS NOT NULL) AS written, " +
      "SUM(essay IS NULL AND IFNULL(model, '') != 'file') AS failed_so_far, MAX(written_at) AS last FROM rosensweig_essays WHERE " + OURS)
      .bind(env.LIBRARY_ROOT, owner(env)).first();
    const { results: b } = await env.DB.prepare("SELECT state, json_array_length(ids) AS shiurim, created_at, updated_at FROM rosensweig_essay_batches ORDER BY created_at").all();
    const { results: errs } = await env.DB.prepare("SELECT error, COUNT(*) AS n FROM rosensweig_essays WHERE essay IS NULL AND error IS NOT NULL GROUP BY error").all();
    return new Response(JSON.stringify({ essays: e, batches: b, errors: errs }, null, 1), { headers: head });
  } catch { return new Response(JSON.stringify({ essays: null, note: "nothing sent yet: the first cron run makes the tables" }), { headers: head }); }
}

// /data/essays/have.json: the ids of the shiurim that have an essay (the ספרים tab, site/books.js)
export async function essayIds(env, origin) {
  try {
    const { results } = await env.DB.prepare(SUBTREE + "SELECT id FROM rosensweig_essays WHERE essay IS NOT NULL AND " + OURS)
      .bind(env.LIBRARY_ROOT, owner(env)).all();
    const ids = [...new Set([...results.map((r) => r.id), ...(await handWritten(env, origin))])];
    return new Response(JSON.stringify(ids), { headers: { "content-type": "application/json", "cache-control": "public, max-age=60" } });
  } catch { return new Response("Not found", { status: 404 }); }
}

// the essays written by hand: site/data/essays/index.json (one request, not one per shiur)
const handWritten = async (env, origin) => {
  try { return new Set(await (await env.ASSETS.fetch(new Request(new URL("/data/essays/index.json", origin).href))).json()); }
  catch { return new Set(); }
};
// their texts, for the search: [{ id, text }], read once per worker instance
let handTexts = null;
export async function handEssays(env, origin) {
  if (handTexts) return handTexts;
  const out = [];
  for (const id of await handWritten(env, origin)) {
    const r = await env.ASSETS.fetch(new Request(new URL(`/data/essays/${id}.md`, origin).href));
    if (r.ok && !/text\/html/i.test(r.headers.get("content-type") || "")) out.push({ id, text: await r.text() });
  }
  return out.length ? (handTexts = out) : out;
}
// the shiur's number: the one before " - its subject" ("Beitza 15 - davar she'esh lo matirin part 1" is
// 15), or else the last one in the title
const numberOf = (title) => { const t = String(title), m = t.match(/(?:^|\D)(\d{1,3})\s+[-–—]\s/) || t.match(/(\d+)\s*$/) || t.match(/(\d+)(?!.*\d)/); return m ? Number(m[1]) : 0; };

async function gem(r) {
  const text = await r.text();
  let data = null;
  try { data = JSON.parse(text); } catch {}
  if (!r.ok) {
    // Gemini's reasons, when it gives them (billing, region, model), not just "Precondition check failed"
    const e = (data && data.error) || {};
    const why = (e.details || []).flatMap((d) => [d.reason, d.description, ...(d.violations || []).map((v) => v.description || v.type), ...(d.links || []).map((l) => l.description)]).filter(Boolean);
    throw new Error(`Gemini ${r.status} ${e.status || ""}: ${(e.message || text).slice(0, 300)}${why.length ? " (" + [...new Set(why)].join("; ").slice(0, 300) + ")" : ""}`);
  }
  return data || {};
}
function inlinedResponses(j) {
  for (const s of [j.response && j.response.inlinedResponses, j.metadata && j.metadata.output && j.metadata.output.inlinedResponses,
    j.output && j.output.inlinedResponses, j.dest && j.dest.inlinedResponses]) {
    if (Array.isArray(s)) return s;
    if (s && Array.isArray(s.inlinedResponses)) return s.inlinedResponses;
  }
  return null;
}

async function saveResult(env, id, essay, error) {
  const now = new Date().toISOString();
  await env.DB.prepare(
    "INSERT INTO rosensweig_essays (id, essay, model, tries, error, written_at) VALUES (?, ?, ?, 1, ?, ?) " +
    "ON CONFLICT(id) DO UPDATE SET essay = excluded.essay, model = excluded.model, tries = tries + 1, error = excluded.error, written_at = excluded.written_at"
  ).bind(id, essay, MODEL, error, now).run();
}

// only: the shiur ids chosen in the Library; sending: false = only collect finished batches (the cron)
export async function runEssays(env, origin, only = null, sending = true) {
  // its own key, read nowhere else: שקלא וטריא and the sugya placement never use it
  const key = (env.GEMINI_BATCH_KEY || "").trim();
  if (!key) throw new Error("No GEMINI_BATCH_KEY yet: add your paid Gemini key under that name in Cloudflare (rosensweig-site → Settings → Variables and Secrets).");
  if (!env.DB || !env.LIBRARY_ROOT || !owner(env)) return { skipped: true };
  for (const t of TABLES) await env.DB.prepare(t).run();
  const hdr = { "x-goog-api-key": key };
  const out = { saved: 0, failed: 0, sent: 0, waiting: 0 };

  // 1. batches already sent
  const { results: open } = await env.DB.prepare("SELECT * FROM rosensweig_essay_batches WHERE state NOT IN ('succeeded','failed','cancelled','expired','saved')").all();
  for (const b of open) {
    const j = await gem(await fetch(API + b.name, { headers: hdr }));
    const md = j.metadata || {};
    const state = batchState(md.state || j.state) || (j.done ? (j.error ? "failed" : "succeeded") : b.state);
    const ids = JSON.parse(b.ids);
    if (state === "succeeded") {
      const list = inlinedResponses(j) || [];
      for (let i = 0; i < list.length; i++) {
        const x = list[i];
        const id = (x.metadata && x.metadata.key) || ids[i];
        if (!id) continue;
        let essay = null, error = null;
        try {
          if (x.error) throw new Error(x.error.message || JSON.stringify(x.error).slice(0, 200));
          const parts = (x.response && x.response.candidates && x.response.candidates[0] && x.response.candidates[0].content && x.response.candidates[0].content.parts) || [];
          essay = clean(parts.filter((p) => !p.thought).map((p) => p.text || "").join(""));
        } catch (err) { error = String((err && err.message) || err).slice(0, 500); }
        await saveResult(env, String(id), essay, error);
        essay ? out.saved++ : out.failed++;
      }
      await env.DB.prepare("UPDATE rosensweig_essay_batches SET state = 'saved', updated_at = ? WHERE name = ?").bind(new Date().toISOString(), b.name).run();
    } else {
      if (FINAL.includes(state)) for (const id of ids) { await saveResult(env, id, null, "batch " + state); out.failed++; }
      await env.DB.prepare("UPDATE rosensweig_essay_batches SET state = ?, updated_at = ? WHERE name = ?").bind(state, new Date().toISOString(), b.name).run();
      if (!FINAL.includes(state)) out.waiting++;
    }
  }

  if (!sending) return out;
  // 2. send the shiurim that still need an essay (only when a button was pressed)
  const { results: list } = await env.DB.prepare(
    SUBTREE + "SELECT id, title FROM transcripts WHERE owner = ?2 AND folder_id IN (SELECT id FROM tree) " +
    "AND talmid IS NOT NULL AND summary IS NOT NULL"
  ).bind(env.LIBRARY_ROOT, owner(env)).all();
  const { results: had } = await env.DB.prepare("SELECT id, essay, tries FROM rosensweig_essays").all();
  // chosen by hand: sent even if it has an essay (it is written again) or failed before
  const skip = only ? new Set() : new Set(had.filter((h) => h.essay || h.tries >= MAX_TRIES).map((h) => h.id));
  const chosen = only ? new Set(only) : null;
  const { results: waiting } = await env.DB.prepare("SELECT ids FROM rosensweig_essay_batches WHERE state NOT IN ('succeeded','failed','cancelled','expired','saved')").all();
  for (const w of waiting) for (const id of JSON.parse(w.ids)) skip.add(id);   // already in a batch
  const files = await handWritten(env, origin);
  const series = (t) => String(t || "").replace(/(^|\D)\d{1,3}\s+[-–—]\s.*$/, "$1").replace(/\d+\s*$/, "").trim();
  const todo = [];
  const limit = chosen ? 200 : PER_RUN;
  for (const r of list.filter((r) => !skip.has(r.id) && (!chosen || chosen.has(r.id)))
    .sort((a, b) => series(a.title).localeCompare(series(b.title)) || numberOf(a.title) - numberOf(b.title))) {
    if (files.has(r.id)) continue;   // written by hand: never ask Gemini
    if (todo.length >= limit) break;
    todo.push(r);
  }
  if (chosen) out.skipped = only.length - todo.length;   // written by hand, already waiting, or no notes yet
  if (!todo.length) return out;
  const model = await (await env.ASSETS.fetch(new Request(new URL(MODEL_ESSAY, origin).href))).text();
  let batch = [], bytes = 0;
  const send = async () => {
    if (!batch.length) return;
    const job = await gem(await fetch(`${API}models/${MODEL}:batchGenerateContent`, {
      method: "POST",
      headers: { ...hdr, "content-type": "application/json" },
      body: JSON.stringify({ batch: { display_name: "rosensweig essays", input_config: { requests: { requests: batch } } } }),
    }));
    const name = job.name || (job.metadata && job.metadata.name);
    if (!name) throw new Error("Gemini did not return a batch name");
    const now = new Date().toISOString();
    await env.DB.prepare("INSERT INTO rosensweig_essay_batches (name, ids, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .bind(name, JSON.stringify(batch.map((x) => x.metadata.key)), batchState((job.metadata && job.metadata.state) || job.state) || "pending", now, now).run();
    out.sent += batch.length;
    batch = []; bytes = 0;
  };
  for (const r of todo) {
    const req = { request: await essayRequest(env, r.id, model), metadata: { key: r.id } };
    const size = JSON.stringify(req).length * 2;   // generous: Hebrew is 2 bytes a letter
    if (bytes + size > MAX_BATCH_BYTES) await send();
    batch.push(req); bytes += size;
  }
  await send();
  return out;
}

// one shiur's request: the instructions, the model essay and the shiur's material.
// The transcript comes from the database already cut (json_extract), so the worker
// never parses the whole shiur.
async function essayRequest(env, id, model) {
  const row = await env.DB.prepare(
    SUBTREE + "SELECT title, summary, sources, talmid, substr(json_extract(data, '$.text'), 1, " + TRANSCRIPT_CHARS + ") AS transcript " +
    "FROM transcripts WHERE id = ?3 AND owner = ?2 AND folder_id IN (SELECT id FROM tree)"
  ).bind(env.LIBRARY_ROOT, owner(env), id).first();
  let sources = "";
  try { sources = JSON.parse(row.sources || "[]").map((s) => s.cited).filter(Boolean).join("\n"); } catch {}
  const fill = { MODEL: model, TITLE: row.title || "", SUMMARY: row.summary || "", TALMID: row.talmid || "",
    SOURCES: sources, TRANSCRIPT: row.transcript || "" };
  const prompt = PROMPT.replace(/\{(MODEL|TITLE|SUMMARY|TALMID|SOURCES|TRANSCRIPT)\}/g, (_, k) => fill[k]);
  return { contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { temperature: 0.6, maxOutputTokens: 24000 } };
}

// the essay alone, checked: a title, sections, and a note for every footnote mark
function clean(text) {
  let s = String(text || "").replace(/^\s*```(?:markdown|md)?\s*\n/i, "").replace(/\n```\s*$/, "").trim();
  const at = s.search(/^# /m);
  if (at < 0) throw new Error("no title");
  s = s.slice(at).trim() + "\n";
  // Hebrew only, whatever Gemini wrote
  const title = hebrewTitle(s.slice(2, s.indexOf("\n")));
  if (!/[\u05D0-\u05EA]/.test(title)) throw new Error("no Hebrew title");
  s = withHead(s);
  if (!/^## /m.test(s)) throw new Error("no sections");
  const words = s.split(/\s+/).length;
  if (words < 900) throw new Error("too short: " + words + " words");
  const refs = new Set([...s.matchAll(/\[\^(\d+)\](?!:)/g)].map((m) => m[1]));
  const notes = new Set([...s.matchAll(/^\[\^(\d+)\]:/gm)].map((m) => m[1]));
  for (const n of refs) if (!notes.has(n)) throw new Error("footnote " + n + " has no note");
  return s;
}

// The user's request, word for word, then the instructions the hand-written essays followed.
const PROMPT = `The request:
"For the Rosensweig-site add another tab for each shiur that has the shiur written up, assuming the writer is Rabbi Rosensweig and submitting an article to a torah journal. Please use his voice when writing the essays."

You are writing one of these essays: this shiur of Rabbi Michael Rosensweig (YIJE, Young Israel of Jamaica Estates), written up as if Rabbi Rosensweig himself had written it and submitted it as an article to a Torah journal (Beit Yitzchak, Kol Torah and the like). Write in his voice.

THE MODEL ESSAY (another shiur in this series; its voice and form were approved; match them closely):
<model_essay>
{MODEL}
</model_essay>

VOICE AND FORM
- Formal, elevated English of a rosh yeshiva writing for a journal: measured, analytic, first person used sparingly ("I believe", "perhaps", "it would appear"). Characteristic moves: framing the conceptual question ("Is this merely a technical din, or does it reflect…"), the dialectic, "it is noteworthy / striking / instructive", two understandings (תרי דיני, גדר, חלות, מעשה vs. תוצאה, גברא vs. חפצא), how a נפקא מינה proves the חקירה, tying back to the opening theme.
- Hebrew terms, names of ראשונים/אחרונים and quotations in Hebrew script (no transliteration).
- The title line "# " is in Hebrew only: no English words and no English subtitle after a colon. Take a phrase from the sugya; if the phrase is a general one that several shiurim on the same sugya could carry, add a short Hebrew subtitle after a colon that names this shiur's own subject (e.g. "אין אשה נקנית בחליפין: כסף של הנאה, דעת המתחייב ותורת כסף").
- The line right under the title is "דף: " and the daf in the Gemara that this shiur learns, in Hebrew, with the name of the מסכת, "." for עמוד א and ":" for עמוד ב (e.g. "דף: קידושין ג.", "דף: גיטין ב: – ג.", "דף: יבמות ג: ; נד:"). Give the daf of the sugya being learned, not every daf cited, and only as the shiur's material gives it. For an introduction that learns no daf: "דף: גיטין – מבוא".
- Then an italic subtitle line "*...*" (English, it may hold Hebrew terms), a short introduction, Roman-numeral sections "## I. ...", and a closing section drawing the threads together. Quoted גמרא/ראשונים lines may stand as "> " block quotes (Hebrew, short).
- Footnotes "[^n]" in the text, with "[^n]: source" lines at the end, the references in Hebrew (e.g. "[^3]: רמב״ן דברים ה:טו."). Use ״ and ׳ in Hebrew abbreviations. Every [^n] must have its note.
- Restraint. His written style is measured, not effusive. Do not use superlatives or praise words for the sources or the ideas ("profound", "brilliant", "exquisite", "remarkable", "powerful", "astonishing", "triumph", "ultimate"); let the analysis carry the weight. Use "striking", "noteworthy" or "instructive" at most once or twice in the whole essay. No modern rhetorical glosses that the shiur did not make.
- Length: about 1,800–2,600 words. Prose, not bullet points. No timestamps, no emojis. Do not write "the shiur", "the speaker", or about students or audience questions as such: a student's question becomes "One might ask…". Do not mention notes, a recording, a transcript or AI.

ACCURACY (most important)
- Everything in the essay must come from this shiur's material below: the תלמיד מובהק notes (your main source, step by step), the summary (structure and conclusions), the מראה מקומות and the transcript (to check a point).
- Do not add sources, positions, proofs or chiddushim that are not there, and do not cite a source that the shiur did not cite. If a point is unclear, check the transcript or leave it out. Keep every מחלוקת and distinction as the shiur presents it.
- Do not declare a winner the shiur did not declare. Where the shiur leaves two approaches standing, the conclusion leaves them standing (it may say what each one reveals). Where the shiur does decide, say so as it does.
- Footnotes: cite a source with the precise location (daf, perek/halacha, siman, ד״ה) only as the shiur's material gives it (the מראה מקומות list, the notes or the transcript). If the material names a source without its location, cite it by name only (e.g. "[^7]: רמב״ם, הל׳ גירושין.") and never fill in a location from memory.
- Include every step of the shiur's argument that the notes record, especially the sources a ראשון or אחרון cites in turn (e.g. the אבני מלואים citing the חלקת מחוקק). Check the notes section by section before finishing.
- You may organize, connect and phrase the material as an essay, and draw explicit links the shiur itself draws (including to earlier shiurim or masechtos it mentions).

OUTPUT: the essay only, in Markdown, starting with the "# " title line (Hebrew only), then the "דף: " line, and ending with the footnote lines. Nothing before or after it.

THE SHIUR: {TITLE}

<summary>
{SUMMARY}
</summary>

<talmid_muvhak_notes>
{TALMID}
</talmid_muvhak_notes>

<mareh_mekomos>
{SOURCES}
</mareh_mekomos>

<transcript>
{TRANSCRIPT}
</transcript>
`;
