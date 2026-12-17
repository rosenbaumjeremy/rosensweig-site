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
New top-level folders get a card by themselves: the worker serves `data/masechtos.json` as
the list below plus every top-level folder (in the transcriber's "Rabbi Michael Rosensweig"
folder) that it doesn't cover. A folder named for a masechta, in any usual spelling, gets its
Hebrew name, סדר and place in Shas order (`SHAS` in `src/live.js`); any other folder gets a card
with its own name. Adding a line below is only needed to change a name or spelling.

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

## Live shiurim (no exporting)
The site reads the shiurim straight from the transcriber's database. `wrangler.jsonc` binds
the transcriber's D1 database (`DB`), and `src/live.js` answers these from it, so the pages
are unchanged:
- `data/folders.json`, `data/library.json`, `data/s/<id>.json` – in the same shapes as the
  files, for `shim.js`. A shiur transcribed or moved into the "Rabbi Michael Rosensweig" folder
  (or any folder inside it), with its summary, תלמיד מובהק notes and visual summary, shows within
  a minute (answers are cached for 60 seconds). Renaming, moving out and deleting show the same way.
- `data/sugyos.json` – the מפתח סוגיות (below): the hand-written index, plus every shiur it
  doesn't have yet. Every 10 minutes (cron) the worker asks Gemini (`gemini-flash-latest`, the
  `GEMINI_API_KEY` secret) to place up to four such shiurim, in shiur order, that have a summary: in an existing
  סוגיא or a new one (with its daf, put in daf order), with its topics. (The מפתח מושגים
  already picks up new shiurim by itself, from their summaries.) Each shiur is asked about once; the answers are kept in the table
  `rosensweig_sugyos` (in the same database). What you write by hand in `tools/build_sugyos.py`
  always wins: a shiur in the hand-written index is never placed by Gemini. To have one placed
  again, delete its row: `npx wrangler d1 execute shiur-transcriber --remote --command
  "DELETE FROM rosensweig_sugyos WHERE id = '<shiur id>'"`.
- `data/ask-notes.json` – the notes of the "Ask Claude – Rabbi Rosensweig" page (its
  `notes.json`: a summary note and a תלמיד מובהק note per shiur). Claude pages can't fetch other
  sites, so a daily scheduled task in Claude ("Rosensweig Ask page – daily notes") runs
  `tools/ask_additions.py`: the notes that are new or changed since the page's fixed `notes.json`
  go in its `additions.json`, which it publishes when it has changed. A note there replaces the
  one with its id.

It only reads the shiurim: every query is limited to the folder `LIBRARY_ROOT` of
`LIBRARY_OWNER` (`wrangler.jsonc` → `vars`) and the folders inside it; nothing outside them is
ever returned. The only thing it writes is its own table, `rosensweig_sugyos`.
The copies in `site/data/` stay as a fallback: if the database can't be read, or
`LIBRARY_ROOT` is left empty, the site shows them as before. To refresh the copies: export the
folder from the transcriber (as listed above), replace `site/data/`, and push.

## Search
The box in the top bar, and the one in the Library, search every shiur: title, summary,
תלמיד מובהק notes, essay, מראה מקומות and transcript. The worker does it (`src/search.js`,
`/api/search?q=`), straight from the database, only in the Rosensweig folders. All the words
have to be in the shiur; titles and whole phrases come first; Hebrew abbreviations are found
however they are typed (רמב״ם, רמב"ם, רמבם). If the worker can't answer, `shim.js` searches in
the browser instead (slow: it loads every shiur).

## שאלו את Claude (the Ask page)
A Claude artifact, linked from the top bar, that answers from everything on the site: summaries,
תלמיד מובהק notes, essays (in parts), the indexes of סוגיות, מושגים and מקורות, the ספרים, and the
transcripts, which it loads only when a question needs them and cites by the minute. Its page and
settings are in `tools/ask-page/`. To bring it all up to date: `python3 tools/build_ask.py OUT OLD`
(OUT: a new folder; OLD: the page's files as they are now, to see which changed), then publish OUT's
files to the artifact from Claude. Between builds `tools/ask_additions.py` can add new summaries and
notes alone, through `additions.json` (the daily scheduled task, when it is on).

## מפתח סוגיות (the "סוגיות" tab)
The סוגיות button under Folders (with לפי מסכת and מפתח מושגים under it) opens an index of the סוגיות in the shiurim: per מסכת in daf order, each
סוגיא with its topics and the shiurim that learn it ("פירוט" shows each shiur's flow), and a
מפתח מושגים across the מסכתות. It is drawn by `site/sugyos.js` from `site/data/sugyos.json`.
The index is written by hand in `tools/build_sugyos.py` (short keys: K5 = Kiddushin 5, BM, KT,
Y, GT, SH = YIJE Shabbos, S = YIJE 5787 Shabbos, P, BZ = Beitza, BK, BB = Bava Basra, SN, SV = Shevuos, CH, SD); it puts the
סוגיות in daf order by itself. After new shiurim are added to `site/data/`, add them there and run
`python3 tools/build_sugyos.py` — it lists any shiur that is in no סוגיא yet.
The מפתח מושגים (about 300 concepts by subject) is in `tools/concepts.py`: each concept has the
shiurim always listed and the words to look for; the page also lists every shiur in the live
library whose summary is about it, so new shiurim appear there without a rebuild.
Writing new shiurim in by hand is optional: they are placed automatically (see "Live shiurim"),
and what is written by hand overrides that.

In the מפתח מקורות the רמב״ם has a section of his own (משנה תורה, ספר המצוות, פירוש המשניות…),
between the ראשונים and the מפרשי הרמב״ם. New works and spellings go in `site/sources-catalog.js`;
a citation it doesn't know shows under אחרים.

A shiur's number is the one before " - its subject" in the title ("Beitza 15 - ... part 1" is 15),
or else the last number in it (`window.__shiurNumber` in `site/shim.js`, `numberOf` in `src/`).

## ספרים (the ספרים tab)
Ready-made notebooks as PDFs, one per מסכת, in three sets: only the essays, only the תלמיד מובהק
notes, only the flow charts (and one with the flow charts of all the מסכתות). The row of מסכתות at
the top shows one מסכת's books; `#books/sanhedrin` links to it.
- The files are in `site/books/`, with `index.json` (which shiurim each has). To bring them up to
  date: `python3 tools/build_books.py` (needs `pip install playwright` and Chrome), then push. It
  takes the shiurim and essays from the live site and makes again only the books whose shiurim
  changed; `--all` makes every one (after a change to how notebooks look, or to essays' text).
- Between builds, a card whose מסכת has newer shiurim or essays says so, and its button makes an
  up-to-date file in the reader's browser (`site/books.js`).
- `booksSkip` in `site/data/masechtos.json` leaves shiurim out of a מסכת's books by title: שבת's
  leave out the YIJE 5787 series.
- `/data/essays/have.json` (the worker) lists the shiurim that have an essay.

## Essays (the Essay tab)
Each shiur can have an Essay tab: the shiur written up as a journal article in Rabbi
Rosensweig's voice, written by AI and labelled so on the page (`site/essay.js`).
- `site/data/essays/<id>.md` – essays written by hand (Claude): the Shabbos shiurim. A file here
  always wins; list its id in `site/data/essays/index.json` too, so Gemini skips that shiur.
- Everything else is written by Gemini in **batch mode** (half price), by the cron
  (`src/essays.js`): every 10 minutes it saves the essays of any finished batch in the table
  `rosensweig_essays`, and each run sends a batch with the next 25 shiurim that has
  תלמיד מובהק notes and no essay yet (new shiurim included). The instructions are the user's
  request word for word plus the rules the hand-written essays followed, with Shabbos 1 as the
  model. Each essay is checked (title, sections, a note for every footnote); one that fails is
  sent again, up to 3 times.
- Titles are Hebrew only, and the line under the title is the daf ("דף: גיטין ב: – ג."). The
  instructions ask Gemini for both, and `clean()` drops any English from a title. The first 138
  essays came with English subtitles and no daf: `site/data/essays/meta.json` has their Hebrew
  title and daf, put in as they are served (`withHead` in `site/essay.js`). A `daf` there always
  wins; a `title` there gives way to the new title when an essay is written again.
- In a notebook each essay is headed by its Hebrew title, its daf and the shiur, also in the
  table of contents. A notebook with several kinds of material is in parts, each opened by a
  page that says only "Essays", "Summaries", "Notes"….
- The shiur transcriber shows and writes the same essays, in the same table. An essay it writes
  for a shiur in the Rosensweig folder shows here too; essays of any other shiur in that table
  are never served or counted here. If the instructions (`PROMPT`) change, change them in the
  transcriber's `site/essay-prompt.js` as well.
- Key: the batches use `GEMINI_BATCH_KEY` (a paid Gemini project; set it in Cloudflare →
  rosensweig-site → Settings → Variables and Secrets). Nothing else reads it.
- Progress: `/data/essays/status.json`. To stop sending, set `ESSAYS` to `"0"` in
  `wrangler.jsonc`. To have one rewritten, delete its row (see the top of `src/essays.js`).

## Notebooks and exports (PDF and Word)
They look like the site: `site/notebook.js` lays each shiur out in a hidden page with the site's
own `style.css` and `site.css` (plus `notebook.css`, for what paper needs) and writes the words,
boxes and colours in the PDF where the browser put them. A change to the site's look shows in the
PDF by itself. Word files (`site/export.js`) have the same fonts and colours as Word styles, set
there by hand. The site's English is in the reader's own Georgia and system font, which can't be
put in a PDF: it has Gelasio (made to Georgia's measures) and Inter instead. The fonts are in
`site/fonts/nb/` (all under the SIL Open Font License), cut down to the letters needed.
