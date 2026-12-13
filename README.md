# Rabbi Rosensweig על הש״ס

Rabbi Michael Rosensweig's shiurim — transcript, תלמיד מובהק notes, summary, visual summary
and מראה מקומות — on a site of their own. It is the shiur transcriber's page, with everything
for transcribing, writing, renaming, moving and deleting taken out; reading, searching,
Export & send, Create notebook and שקלא וטריא are as they are there.

## How it works
- `site/` holds the transcriber's page files (`app.js`, `chart.js`, `export.js`, `style.css`…),
  copied from the live transcriber, plus:
  - `site.css` – hides the transcriber-only controls;
  - `shim.js` – the page asks for `/api/folders`, `/api/transcripts`, `/api/search`… as on the
    transcriber; `shim.js` answers those in the browser from `site/data/`;
  - `gemini.js` – cut down: Sefaria texts, chart/notes helpers, and שקלא וטריא via `/api/gemini`.
- `site/data/` – a copy of the shiurim from the transcriber's library (the
  "Rabbi Michael Rosensweig" folder and its subfolders):
  `folders.json`, `library.json` (the list, with summaries and sources, as
  `/api/transcripts?full=1` returns it) and `s/<id>.json` (each shiur's
  `/api/transcripts/<id>` and `/extra`).
- `src/index.js` – the worker: serves `site/`, optionally behind Cloudflare Access (the same
  check as the transcriber), and relays `/api/gemini` with the secret key.
- Audio plays from YUTorah's own links, as on the transcriber.

## Putting it online (one time)
1. Cloudflare dashboard → Workers & Pages → Create → Import a repository → this repo.
   Build command: none. Deploy command: `npx wrangler deploy`. From then on, pushing to
   `main` deploys it.
2. Workers & Pages → rosensweig-site → Settings → Variables and Secrets → add the secret
   `GEMINI_API_KEY` (for שקלא וטריא).
3. The site is open to everyone; only שקלא וטריא needs a sign-in. Cloudflare Access app
   `rosensweig-site` (Zero Trust → Access controls → Applications) protects `/signin`, with
   the policy "Rosensweig site - ask". The worker answers questions only for the emails in
   `ALLOWED_EMAIL` (`wrangler.jsonc`). To let someone else ask, add their email to both the
   policy and `ALLOWED_EMAIL`.

## The home page, מסכתות and his picture
- `site/data/masechtos.json` lists the מסכתות, in the order they show: Hebrew and English
  name, סדר, and `match`, the words in a top-level folder's name that make it that מסכת's
  folder. The home page shows a card for each. The folders (on the home page and in the
  Library) are the transcriber's own, from `folders.json`, without the "Rabbi Michael
  Rosensweig" folder they sit in; on the home page ▸ opens a folder's subfolders. To add a מסכת,
  add a line, e.g.
  `{ "key": "kesubos", "he": "כתובות", "en": "Kesubos", "seder": "נשים", "match": "\\b(Kesubos|Ketubot|Kesuvos)\\b" }`.
  A מסכת with no folder yet shows as "Coming soon". Shiurim in other folders show as "Other".
- His picture: put a photo you have permission to use at `site/rabbi.jpg` (portrait, about
  400×480). Until it's there, the home page shows his initials.

## Updating the shiurim
The data is a copy, so new shiurim and summaries in the transcriber don't appear by
themselves. To refresh: open the transcriber, export the "Rabbi Michael Rosensweig"
folder (the same requests as listed above), replace `site/data/`, and push.

## מפתח סוגיות (the "סוגיות" tab)
The סוגיות button under Folders (with לפי מסכת and מפתח מושגים under it) opens an index of the סוגיות in the shiurim: per מסכת in daf order, each
סוגיא with its topics and the shiurim that learn it ("פירוט" shows each shiur's flow), and a
מפתח מושגים across the מסכתות. It is drawn by `site/sugyos.js` from `site/data/sugyos.json`.
The index is written by hand in `tools/build_sugyos.py` (short keys: K5 = Kiddushin 5, BM, KT,
Y, S, SD); after new shiurim are added to `site/data/`, add them there and run
`python3 tools/build_sugyos.py` — it lists any shiur that is in no סוגיא yet.
