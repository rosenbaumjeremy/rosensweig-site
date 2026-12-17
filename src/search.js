// /api/search?q=... : the site's search (the box in the top bar and the one in the Library).
//
// Looks through every shiur in the Rosensweig folders: title, summary, תלמיד מובהק notes,
// essay, מראה מקומות and the transcript. All the words have to be in the shiur, not
// necessarily together; shiurim that have them in the title, or next to each other, come
// first. Hebrew abbreviations are found however they are typed (רמב״ם, רמב"ם, רמבם).
// The answer has a short piece of text around the first hit.

import { SUBTREE, owner } from "./live.js";

const MAX_WORDS = 6;
const HEB = /[\u05D0-\u05EA]/;

// one search word -> the spellings to look for. Quote marks are escaped in the sources,
// which are stored as JSON.
export function spellings(word) {
  const w = word.replace(/[\u0591-\u05C7]/g, "").replace(/[“”„]/g, '"').replace(/[‘’]/g, "'");
  if (!HEB.test(w)) return [w.replace(/"/g, "")].filter(Boolean);
  const bare = w.replace(/["'״׳]/g, "");
  const out = new Set([bare]);
  // gershayim stand before the last letter
  if (bare.length > 2) {
    const a = bare.slice(0, -1), z = bare.slice(-1);
    for (const g of ["״", '"', '\\"']) out.add(a + g + z);
  } else if (bare.length === 2 && /["״]/.test(w)) {
    for (const g of ["״", '"', '\\"']) out.add(bare[0] + g + bare[1]);
  }
  // a geresh, or marks typed somewhere else (הל׳, ע״ב-style), as typed
  if (/["'״׳]/.test(w)) {
    const he = w.replace(/"/g, "״").replace(/'/g, "׳");
    out.add(he).add(he.replace(/״/g, '"').replace(/׳/g, "'")).add(he.replace(/״/g, '\\"').replace(/׳/g, "'"));
  }
  return [...out].filter(Boolean);
}

export function searchWords(q) {
  return [...new Set(String(q || "").slice(0, 100).toLowerCase().split(/[\s,;]+/).filter((w) => /[\p{L}\p{N}]/u.test(w)))].slice(0, MAX_WORDS);
}

const COLS = [  // name shown, column, weight
  ["title", "title", 100], ["summary", "summary", 10], ["essay", "essay", 6],
  ["תלמיד מובהק", "talmid", 6], ["sources", "sources", 4], ["transcript", "words", 1],
];

// hand: the hand-written essays, [{ id, text }] (they are files, not in the database)
export async function search(env, q, hand = []) {
  const words = searchWords(q);
  if (!words.length || words.join("").length < 2) return [];
  const args = [env.LIBRARY_ROOT, owner(env)];
  const bind = (v) => "?" + args.push(v);
  // the words, then (for several) the whole phrase, as lists of bound spellings
  const terms = words.map((w) => spellings(w).map(bind));
  if (words.length > 1) terms.push([bind(String(q).trim().replace(/\s+/g, " ").toLowerCase().slice(0, 100))]);
  // where a term first is in a column (0 = nowhere); max() with one argument would be the aggregate
  const pos = (col, term) => {
    const p = term.map((v) => `instr(${col}, ${v})`);
    return p.length > 1 ? `max(${p.join(", ")})` : p[0];
  };
  const handCte = hand.length
    ? `hand(id, text) AS (VALUES ${hand.map((h) => `(${bind(h.id)}, ${bind(h.text)})`).join(", ")}), `
    : "hand(id, text) AS (SELECT NULL, NULL WHERE 0), ";
  const n = words.length;
  // "src" goes one shiur at a time (its LIMIT keeps SQLite from folding it into "hit"), so each
  // text is lower-cased once and the transcripts are never all in memory together
  const sql = SUBTREE.trimEnd() + ", " + handCte +
    `src AS (SELECT t.id AS id,
       lower(t.title) AS title, lower(coalesce(t.summary, '')) AS summary,
       lower(coalesce(h.text, e.essay, '')) AS essay, lower(coalesce(t.talmid, '')) AS talmid,
       lower(coalesce(t.sources, '')) AS sources,
       lower(coalesce(json_extract(t.data, '$.text'), '')) AS words
     FROM transcripts t LEFT JOIN rosensweig_essays e ON e.id = t.id LEFT JOIN hand h ON h.id = t.id
     WHERE t.owner = ?2 AND t.folder_id IN (SELECT id FROM tree) LIMIT 5000),
     hit AS MATERIALIZED (SELECT id, ` +
    COLS.map(([, c]) => terms.map((term, i) => `${pos(c, term)} AS ${c}_${i}`).join(", ")).join(", ") + ` FROM src)
     SELECT * FROM hit WHERE ` +
    words.map((_, i) => "(" + COLS.map(([, c]) => `${c}_${i} > 0`).join(" OR ") + ")").join(" AND ");
  const { results } = await env.DB.prepare(sql).bind(...args).all();

  const ranked = results.map((r) => {
    let score = 0;
    const where = [];
    for (const [name, c, weight] of COLS) {
      const has = words.filter((_, i) => r[`${c}_${i}`] > 0).length;
      if (!has) continue;
      const phrase = n > 1 && r[`${c}_${n}`] > 0;
      const s = weight * (has === n ? 1 : 0.2) * (phrase ? 3 : 1);
      score += s;
      where.push({ name, c, all: has === n, s, at: phrase ? r[`${c}_${n}`] : r[`${c}_${words.findIndex((_, i) => r[`${c}_${i}`] > 0)}`] });
    }
    const full = where.some((w) => w.all) ? where.filter((w) => w.all) : where;
    // the piece of text shown: from the best part that isn't the title
    const show = full.filter((w) => !["title", "sources"].includes(w.c)).sort((a, b) => b.s - a.s)[0] || null;
    return { id: r.id, score, in: full.map((w) => w.name), show };
  });
  return withSnippets(env, ranked, new Map(hand.map((h) => [h.id, h.text])));
}

async function withSnippets(env, list, hand) {
  if (!list.length) return [];
  const BEFORE = 80, LONG = 240;
  const isHand = (x) => x.show && x.show.c === "essay" && hand.has(x.id);
  const want = list.map((x) => [x.id, x.show && !isHand(x) ? x.show.c : "", x.show ? Math.max(1, x.show.at - BEFORE) : 1]);
  const { results } = await env.DB.prepare(
    "WITH want AS (SELECT value ->> 0 AS id, value ->> 1 AS col, value ->> 2 AS at FROM json_each(?1)) " +
    "SELECT t.id, t.title, t.saved_at, t.duration, t.folder_id, CASE want.col " +
    "WHEN 'summary' THEN substr(t.summary, want.at, ?2) WHEN 'talmid' THEN substr(t.talmid, want.at, ?2) " +
    "WHEN 'essay' THEN substr(e.essay, want.at, ?2) " +
    "WHEN 'words' THEN substr(json_extract(t.data, '$.text'), want.at, ?2) END AS snippet " +
    "FROM want JOIN transcripts t ON t.id = want.id LEFT JOIN rosensweig_essays e ON e.id = t.id"
  ).bind(JSON.stringify(want), LONG).all();
  const info = new Map(results.map((r) => [r.id, r]));
  const byTitle = new Intl.Collator("en", { numeric: true });
  return list.filter((x) => info.has(x.id))
    .sort((a, b) => b.score - a.score || byTitle.compare(info.get(a.id).title, info.get(b.id).title)).map((x) => {
    const { snippet, ...row } = info.get(x.id);
    const text = isHand(x) ? hand.get(x.id).substr(Math.max(0, x.show.at - 1 - BEFORE), LONG) : snippet || "";
    return { ...row, in: x.in, snippet: plain(text, x.show && x.show.at > BEFORE + 1) };
  });
}

// the text without its marks (headings, bullets, footnotes, times), from a whole word to a whole word
function plain(s, cut) {
  if (cut) s = s.replace(/^\S*\s/, "");
  return s.replace(/\[\^\d+\]:?/g, "").replace(/\[\d+(?::\d\d){1,2}\]/g, "").replace(/(^|\n)\s*(#+|[-•>])\s+/g, "$1")
    .replace(/\*+/g, "").replace(/\s+/g, " ").replace(/\s\S*$/, "").trim();
}
