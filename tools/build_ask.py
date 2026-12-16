# Builds the files of the "שאלו את Claude" page (a Claude artifact, linked from the site's top bar)
# from the live site, so that everything on the site can be asked about:
#   notes.json        a summary note and a תלמיד מובהק note per shiur (the worker's /data/ask-notes.json)
#   essays.json       the essays, a note per section, with its footnotes
#   index.json        the סוגיות index (a note per מסכת), מפתח מושגים, מפתח מקורות, ספרים, and what is on the site
#   transcripts.json  which file has each shiur's transcript;  t/*.json  the transcripts, five to a file
#   additions.json    empty: notes added since (tools/ask_additions.py) go there
#
#   python3 tools/build_ask.py OUT [OLD]
#
# OLD: a folder with the page's files as they are now; then it prints only the files that changed.
# The page's own index.html and config.json are kept in tools/ask-page/ and copied as they are.
# Needs playwright and Chrome, as tools/build_books.py does.
import concurrent.futures, filecmp, functools, http.server, json, os, re, shutil, sys, threading
from playwright.sync_api import sync_playwright
from build_books import Quiet, SITE, live

PACK = 5   # transcripts in a file
HERE = os.path.dirname(os.path.abspath(__file__))


def data(path):
    st, _, body = live("data/" + path)
    if st != 200:
        sys.exit(f"could not read data/{path} ({st}); nothing written")
    return json.loads(body)


def dump(path, rows):  # a JSON array with a record to a line
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write("[\n" + ",\n".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) for r in rows) + "\n]\n")


def essay_notes(md, nid, h, w):
    """The essay in parts of one or more of its sections, each with the footnotes it uses."""
    foot = dict(re.findall(r"^\[\^([^\]]+)\]:\s*(.*)$", md, re.M))
    md = re.sub(r"^\[\^[^\]]+\]:.*$", "", md, flags=re.M).strip()
    m = re.match(r"#\s+(.*)\n", md)
    title = m.group(1).strip() if m else ""
    body = md[m.end():] if m else md
    parts = [["", ""]]
    for piece in re.split(r"^(?=## )", body, flags=re.M):
        head, text = "", piece
        if piece.startswith("## "):
            head, _, text = piece[3:].partition("\n")
        text = text.strip()
        if parts[-1][1] and (len(parts[-1][1]) < 1200 or len(parts[-1][1]) + len(text) < 3500):
            parts[-1][0] += (" · " if parts[-1][0] and head else "") + head
            parts[-1][1] += ("\n\n" + head if head else "") + "\n" + text
        else:
            parts.append([head, text])
    out = []
    for i, (head, text) in enumerate([p for p in parts if p[1]], 1):
        used = [k for k in dict.fromkeys(re.findall(r"\[\^([^\]]+)\]", text)) if k in foot]
        text = re.sub(r"\[\^([^\]]+)\]", r"(\1)", re.sub(r"^#+\s*", "", text, flags=re.M))
        text = re.sub(r"(?<!\*)\*(?!\*)|\*\*", "", text)
        if used:
            text += "\nFootnotes: " + " | ".join(f"({k}) {foot[k]}" for k in used)
        name = title + (" – " + head if head else "")
        out.append({"id": f"{nid}-e{i}", "k": "essay", "h": h, "w": w,
                    "t": {"he": name + " — מאמר", "en": name + " — essay"}, "x": {"en": text}})
    return out


def index_notes(S, allx, notes, conf, books, lib):
    ids = {n["h"][2:]: n["id"] for n in notes if not n["id"].endswith("-t")}
    by = {n["id"]: n for n in notes}
    def ref(i):
        n = by.get(ids.get(i))
        return f"{n['w']['he']} [{n['id']}]" if n else None
    refs = lambda l: "; ".join(x for x in map(ref, l) if x)
    out = []
    keys = {m["he"]: m for m in conf["masechtos"]}
    for m in S["masechtos"]:
        lines = [f"{s['daf'] + ' – ' if s['daf'] else ''}{s['he']}. נושאים: {' · '.join(s.get('topics') or [])}. שיעורים: {refs(s['shiurim'])}" for s in m["sugyos"]]
        out.append({"id": "sugyos-" + m["key"], "k": "index", "h": "sugyos/m", "w": {"he": "מפתח סוגיות", "en": "Index of sugyos"},
                    "t": {"he": f"הסוגיות במסכת {m['he']} לפי סדר הדף", "en": f"The sugyos of {m.get('en') or m['he']}, in daf order"},
                    "x": {"he": f"{len(m['sugyos'])} סוגיות במסכת {m['he']}:\n" + "\n".join(lines)}})
    for i, c in enumerate(allx["concepts"], 1):
        out.append({"id": f"concepts-{i}", "k": "index", "h": "sugyos/c", "w": {"he": "מפתח מושגים", "en": "Index of concepts"},
                    "t": {"he": f"מפתח מושגים – {c['he']}", "en": f"Concepts: {c['he']}"},
                    "x": {"he": "\n".join(f"{x['he']} ({', '.join([t.strip() for t in x['terms'] if re.match('[a-z]', t)] + [str(len(x['ids'])) + ' שיעורים'])}): {refs(x['ids'])}" for x in c["items"])}})
    n = 0
    for W in allx["works"]:
        # a note per book of a large work; the small books of a work, and small works, together
        groups, cur, size = [], [], 0
        for b in W["books"]:
            text = [f"{(b['he'] + ' ') if b['he'] else ''}{r['loc']}: {refs(r['ids'])}" for r in b["refs"]]
            ln = sum(map(len, text))
            if cur and size + ln > 5000:
                groups.append(cur); cur, size = [], 0
            cur.append((b["he"], text)); size += ln
        if cur:
            groups.append(cur)
        for g in groups:
            n += 1
            names = [x[0] for x in g if x[0]]
            he = W["he"] + (f" – {', '.join(names)}" if names else "")
            if W["cat"] == "רמב״ם" and "רמב״ם" not in he:
                he = "רמב״ם " + he
            out.append({"id": f"src-{n}", "k": "index", "h": "sugyos/s", "w": {"he": "מפתח מקורות", "en": "Index of sources"},
                        "t": {"he": f"מראי מקומות: {he}", "en": f"Sources cited: {he}"},
                        "x": {"he": f"{W['cat']} · {W['he']}: היכן הוזכר בשיעורים\n" + "\n".join(t for _, ts in g for t in ts)}})
    names = {"essay": "Essays (מאמרים)", "talmid": "תלמיד מובהק", "chart": "Flow Charts"}
    lines = []
    for k, b in books.items():
        key, kind = k.rsplit("-", 1)
        he = "כל המסכתות" if key == "all" else next((m["he"] for m in conf["masechtos"] if m["key"] == key), key)
        lines.append(f"{he} – {names[kind]}: {len(b['ids'])} שיעורים, {b['pages']} עמודים")
    out.append({"id": "site-books", "k": "index", "h": "books", "w": {"he": "ספרים", "en": "Books (ספרים tab)"},
                "t": {"he": "הספרים להורדה (PDF) באתר", "en": "The ready-made PDF books on the site"},
                "x": {"he": "לכל מסכת שלושה ספרים: מאמרים, רשימות תלמיד מובהק ותרשימי Flow Charts.\n" + "\n".join(lines)}})
    per = []
    for m in S["masechtos"]:
        mine = [by[ids[i]] for i in ids if by[ids[i]]["w"]["he"].startswith(m["he"] + " ·")]
        hrs = sum((r.get("duration") or 0) for r in lib if r["id"] in {x["h"][2:] for x in mine}) / 3600
        per.append(f"{m['he']} ({m.get('en') or ''}): {len(mine)} shiurim, {hrs:.0f} hours, {len(m['sugyos'])} sugyos. Shiurim: " +
                   "; ".join(f"{x['t']['en'].rsplit(' — ', 1)[0]} [{x['id']}]" for x in mine))
    out.append({"id": "site-about", "k": "index", "h": "home", "w": {"he": "על האתר", "en": "About the site"},
                "t": {"he": "מה יש באתר: המסכתות, מספר השיעורים ורשימתם", "en": "What is on the site: the masechtos, how many shiurim, and the list of shiurim"},
                "x": {"en": f"{len(ids)} shiurim of Rabbi Michael Rosensweig on {len(S['masechtos'])} masechtos (מסכתות). Each shiur's page has the recording, transcript, summary, flow charts, "
                      "sources (מראה מקומות), תלמיד מובהק notes and an essay written by AI from the shiur. The site also has an index of sugyos by masechta, an index of concepts (מושגים), "
                      "an index of sources (מקורות), and PDF books (ספרים).\n" + "\n".join(per)}})
    return out


def main():
    if len(sys.argv) < 2:
        sys.exit("usage: build_ask.py OUT [OLD]")
    out, old = sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else None
    shutil.rmtree(out, ignore_errors=True)
    os.makedirs(out)
    notes, S, conf, lib = data("ask-notes.json"), data("sugyos.json"), data("masechtos.json"), data("library.json")
    if len(notes) < 1.8 * len(lib):
        sys.exit(f"only {len(notes)} notes for {len(lib)} shiurim; nothing written")
    main_notes = [n for n in notes if not n["id"].endswith("-t")]
    with concurrent.futures.ThreadPoolExecutor(6) as ex:
        list(ex.map(live, [f"data/{p}" for n in main_notes for p in (f"s/{n['h'][2:]}.json", f"essays/{n['h'][2:]}.md")]))
    dump(f"{out}/notes.json", notes)

    essays = []
    for n in main_notes:
        st, _, body = live(f"data/essays/{n['h'][2:]}.md")
        if st == 200:
            essays += essay_notes(body.decode("utf-8"), n["id"], n["h"], n["w"])
    dump(f"{out}/essays.json", essays)

    packs, where = {}, []
    for n in main_notes:
        seg = data(n["h"] + ".json")["data"].get("segments") or []
        key = n["id"].rsplit("-", 1)[0] if not re.search(r"-\d+-\d+$", n["id"]) else n["id"].rsplit("-", 2)[0] + "b"
        l = packs.setdefault(key, [[]])
        if len(l[-1]) == PACK:
            l.append([])
        l[-1].append({"id": n["id"], "s": [[int(s.get("start") or 0), (s.get("text") or "").strip()] for s in seg if (s.get("text") or "").strip()]})
        where.append({"id": n["id"], "f": f"t/{key}-{len(l)}.json"})
    for key, l in packs.items():
        for i, rows in enumerate(l, 1):
            dump(f"{out}/t/{key}-{i}.json", rows)
    dump(f"{out}/transcripts.json", where)

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=SITE))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    with sync_playwright() as p:
        br = p.chromium.launch(executable_path=shutil.which("google-chrome") or shutil.which("chromium") or None)
        page = br.new_page()
        def serve(route):
            st, ct, body = live(route.request.url.split("/", 3)[3].split("?")[0])
            route.fulfill(status=st, content_type=ct or "application/octet-stream", body=body)
        page.route("**/data/**", serve)
        page.goto(f"http://127.0.0.1:{srv.server_port}/")
        page.wait_for_function("window.__sugyosAll && window.__viewerData")
        allx = page.evaluate("() => window.__sugyosAll()")
        br.close()
    srv.shutdown()
    books = json.load(open(os.path.join(SITE, "books", "index.json"), encoding="utf-8"))["books"]
    index = index_notes(S, allx, notes, conf, books, lib)
    dump(f"{out}/index.json", index)
    with open(f"{out}/additions.json", "w") as f:
        f.write('{"notes":[]}')
    for f in ("index.html", "config.json"):
        shutil.copy(os.path.join(HERE, "ask-page", f), out)

    files = sorted(os.path.relpath(os.path.join(d, f), out) for d, _, fs in os.walk(out) for f in fs)
    size = sum(os.path.getsize(os.path.join(out, f)) for f in files)
    print(f"{len(main_notes)} shiurim: {len(notes)} summary and תלמיד מובהק notes, {len(essays)} essay parts, {len(index)} index notes, "
          f"{len(where)} transcripts; {len(files)} files, {size / 1048576:.1f} MB")
    if old:
        ch = [f for f in files if not (os.path.exists(os.path.join(old, f)) and filecmp.cmp(os.path.join(out, f), os.path.join(old, f), shallow=False))]
        print("changed: " + (", ".join(ch) or "nothing"))


if __name__ == "__main__":
    main()
