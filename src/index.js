// Rabbi Rosensweig על הש״ס — worker.
//
// The pages are the shiur transcriber's own (site/), showing a copy of Rabbi Rosensweig's
// shiurim from the transcriber's library (site/data/). This worker only:
//   1. serves the pages, open to everyone,
//   2. relays שקלא וטריא questions to Gemini (/api/gemini), adding the secret key, for
//      people signed in through Cloudflare Access whose email is in ALLOWED_EMAIL only.
//      Access protects /signin (and /api/gemini); signing in there leaves its cookie on
//      the site, which comes with every question.
// Everything else the pages ask for at /api/... is answered in the browser (site/shim.js).

const GEMINI = "https://generativelanguage.googleapis.com/v1beta/models/";
const MODELS = { lite: "gemini-flash-lite-latest", flash: "gemini-flash-latest" };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // Access sends the user to /signin; once signed in, back to where they were
    if (url.pathname === "/signin") {
      const back = url.searchParams.get("back") || "";
      return Response.redirect(url.origin + "/" + (back.startsWith("#") ? back : ""), 302);
    }
    if (url.pathname === "/api/me") {
      const auth = await checkAccess(request, env, url);
      return json(auth.ok && auth.email ? { email: auth.email } : {});
    }
    if (url.pathname === "/api/gemini" && request.method === "POST") {
      const auth = env.ASK_PUBLIC === "1" ? { ok: true } : await checkAccess(request, env, url);
      if (!auth.ok || (!auth.email && env.ASK_PUBLIC !== "1")) {
        return json({ detail: "שקלא וטריא is for signed-in users.", signin: "/signin" }, 401);
      }
      const { paid, free } = geminiKeys(env);
      if (!paid && !free) return json({ detail: "GEMINI_API_KEY secret is not set on the worker" }, 500);
      const model = MODELS[url.searchParams.get("model")] || MODELS.lite;
      try {
        const { r, used } = await generate(env, model, await request.arrayBuffer(), false);
        return new Response(r.body, { status: r.status, headers: { "content-type": r.headers.get("content-type") || "application/json", "x-key": used } });
      } catch (err) {
        return json({ detail: "Could not reach Gemini: " + ((err && err.message) || err) }, 502);
      }
    }
    if (url.pathname.startsWith("/api/")) return json({ detail: "Not found" }, 404);
    // The shiurim, live from the transcriber's database (see "Live shiurim" in README.md);
    // if that isn't set up or fails, the copies in site/data/ are served as before.
    const live = env.DB && env.LIBRARY_ROOT && request.method === "GET" && url.pathname.match(LIVE);
    if (live) {
      try {
        const r = await liveData(env, live);
        if (r) return r;
      } catch (err) {
        console.log("live data failed, serving the copy:", (err && err.message) || err);
      }
    }
    return env.ASSETS.fetch(request);
  },
};

// ------------------------------------------------------------- live shiurim
// The transcriber keeps its library in D1; this worker is bound to the same database (DB)
// and only ever reads it: the folder LIBRARY_ROOT ("Rabbi Michael Rosensweig") of
// LIBRARY_OWNER, its subfolders, and the shiurim in them. Anything outside that is never
// returned. It answers the three files site/shim.js loads, in the same shapes.

const LIVE = /^\/data\/(folders\.json|library\.json|s\/([0-9a-f-]{36})\.json)$/;
const SUBTREE =
  "WITH RECURSIVE tree(id) AS (SELECT id FROM folders WHERE id = ?1 AND owner = ?2 " +
  "UNION SELECT f.id FROM folders f JOIN tree t ON f.parent_id = t.id WHERE f.owner = ?2) ";

function liveOwner(env) {
  return String(env.LIBRARY_OWNER || env.ALLOWED_EMAIL || "").toLowerCase().split(/[\s,;]+/).filter(Boolean)[0] || "";
}

function fresh(data) {
  return new Response(JSON.stringify(data), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      // new shiurim show within a minute; browsers and Cloudflare keep it that long
      "cache-control": "public, max-age=60",
    },
  });
}

async function liveData(env, m) {
  const root = env.LIBRARY_ROOT, owner = liveOwner(env);
  if (!owner) return null;
  const db = env.DB;
  if (m[1] === "folders.json") {
    const { results } = await db.prepare(
      SUBTREE + "SELECT id, name, parent_id, created_at FROM folders WHERE id IN (SELECT id FROM tree) ORDER BY name COLLATE NOCASE"
    ).bind(root, owner).all();
    if (!results.length) return null; // root folder not found: keep the copy
    return fresh({ root, folders: results });
  }
  if (m[1] === "library.json") {
    const { results } = await db.prepare(
      SUBTREE + "SELECT id, title, source_url, saved_at, duration, folder_id, speaker, image, " +
      "summary IS NOT NULL AS has_summary, sources IS NOT NULL AS has_sources, " +
      "chart IS NOT NULL AS has_chart, talmid IS NOT NULL AS has_talmid, summary, sources " +
      "FROM transcripts WHERE owner = ?2 AND folder_id IN (SELECT id FROM tree) ORDER BY saved_at DESC LIMIT 2000"
    ).bind(root, owner).all();
    if (!results.length) return null;
    return fresh(results);
  }
  // one shiur: { data, extra }, only if it sits in the Rosensweig folders
  const row = await db.prepare(
    SUBTREE + "SELECT data, title, folder_id, summary, sources, chart, talmid, speaker, image, source_url " +
    "FROM transcripts WHERE id = ?3 AND owner = ?2 AND folder_id IN (SELECT id FROM tree)"
  ).bind(root, owner, m[2]).first();
  if (!row) return new Response(JSON.stringify({ detail: "Shiur not found" }), { status: 404, headers: { "content-type": "application/json" } });
  const { data, ...extra } = row;
  return fresh({ data: JSON.parse(data), extra });
}

// ------------------------------------------------------------------ access
// The same check as the transcriber's: with ACCESS_TEAM, ACCESS_AUD and ALLOWED_EMAIL set,
// every request must carry a valid Cloudflare Access login of an allowed email. With them
// left empty the site is public.

let certCache = { team: "", at: 0, keys: [] };

async function getKeys(team, force) {
  if (!force && certCache.team === team && Date.now() - certCache.at < 3600_000) return certCache.keys;
  const r = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!r.ok) throw new Error("could not load Access certificates");
  const data = await r.json();
  certCache = { team, at: Date.now(), keys: data.keys || [] };
  return certCache.keys;
}

function b64urlBytes(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

// ALLOWED_EMAIL holds one email or several, separated by commas. The first one is
// the original owner: transcripts saved before libraries were separated are theirs.
function allowedEmails(env) {
  return String(env.ALLOWED_EMAIL || "").toLowerCase().split(/[\s,;]+/).filter(Boolean);
}
function isLocalDev(env, url) {
  return (url.hostname === "localhost" || url.hostname === "127.0.0.1") && env.DEV_NO_AUTH === "1";
}
function primaryEmail(env, url) {
  return allowedEmails(env)[0] || (isLocalDev(env, url) ? "dev@local" : "");
}

// -> { ok, email } where email is who is signed in (each person has their own library)
async function checkAccess(request, env, url) {
  if (isLocalDev(env, url)) {
    // local testing only: x-dev-email pretends to be someone else
    const as = (request.headers.get("x-dev-email") || "").trim().toLowerCase();
    return { ok: true, email: as || primaryEmail(env, url) };
  }

  const team = (env.ACCESS_TEAM || "").replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const aud = env.ACCESS_AUD || "";
  const allowed = allowedEmails(env);
  if (!team || !aud || !allowed.length) {
    return { ok: false, message: "Cloudflare Access is not set up (ACCESS_TEAM, ACCESS_AUD and ALLOWED_EMAIL are all needed)." };
  }

  const denied = { ok: false, message: "Access denied." };
  // the header Access adds on its own paths, or its cookie from signing in at /signin
  const cookie = (request.headers.get("cookie") || "").match(/(?:^|;\s*)CF_Authorization=([^;]+)/);
  const token = request.headers.get("cf-access-jwt-assertion") || (cookie && cookie[1]);
  if (!token) return denied;
  const parts = token.split(".");
  if (parts.length !== 3) return denied;
  try {
    const dec = new TextDecoder();
    const header = JSON.parse(dec.decode(b64urlBytes(parts[0])));
    const payload = JSON.parse(dec.decode(b64urlBytes(parts[1])));
    if (header.alg !== "RS256") return denied;

    let keys = await getKeys(team, false);
    let jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) {
      keys = await getKeys(team, true);
      jwk = keys.find((k) => k.kid === header.kid);
    }
    if (!jwk) return denied;

    const key = await crypto.subtle.importKey(
      "jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]
    );
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5", key, b64urlBytes(parts[2]),
      new TextEncoder().encode(parts[0] + "." + parts[1])
    );
    if (!valid) return denied;

    const now = Math.floor(Date.now() / 1000);
    const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!auds.includes(aud)) return denied;
    if (payload.iss !== `https://${team}`) return denied;
    if (!payload.exp || payload.exp < now) return denied;
    const email = String(payload.email || "").toLowerCase();
    if (!email || !allowed.includes(email)) return denied;
    return { ok: true, email };
  } catch {
    return denied;
  }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

// ------------------------------------------------------------- gemini keys

// trimmed: a secret pasted or piped in can carry an invisible line break
function geminiKeys(env) {
  return { paid: (env.GEMINI_API_KEY || "").trim(), free: (env.GEMINI_FREE_KEY || "").trim() };
}

// Once the free key's daily limit is used up, skip it for a while instead of asking
// it first every time (per worker instance; it only saves a quick refused call).
const freeResting = new Map(); // model -> time (ms) until the free key is tried again

// The free tier said no because of its limits (or the model isn't free): try the paid key.
function freeRefused(status, text) {
  if (status === 429 || status === 403) return true;
  return status === 400 && /billing|free.?tier|quota|not available/i.test(text);
}

// -> { r: Response, used: "free" | "paid" }
async function generate(env, model, body, paidOnly) {
  const { paid, free } = geminiKeys(env);
  const send = (key) => fetch(`${GEMINI}${model}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": key },
    body: body.slice(0),
  });
  if (free && !(paidOnly && paid) && !((freeResting.get(model) || 0) > Date.now())) {
    const r = await send(free);
    if (r.ok || !paid) return { r, used: "free" };
    const text = await r.text();
    if (!freeRefused(r.status, text)) {
      return { r: new Response(text, { status: r.status, headers: r.headers }), used: "free" };
    }
    if (/per.?day/i.test(text)) freeResting.set(model, Date.now() + 3600_000);
  }
  return { r: await send(paid), used: "paid" };
}

