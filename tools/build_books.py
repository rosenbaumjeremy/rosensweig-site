# Makes the notebooks of the ספרים tab: site/books/<מסכת>-<essay|talmid|chart>.pdf, the flow charts
# of all the מסכתות together (all-chart.pdf), and site/books/index.json, which says what is in each.
# The pages are laid out by the site itself (makeBook in site/books.js) in a browser, from this
# folder's code and the live site's shiurim and essays. Only books whose shiurim changed are made
# again; --all makes every one (after a change to how notebooks look), and names make just those:
#   python3 tools/build_books.py            python3 tools/build_books.py sanhedrin-essay shabbos-chart
# Needs: pip install playwright, and Chrome (or: playwright install chromium).
import base64, functools, hashlib, http.server, json, os, shutil, sys, threading, time, urllib.request
from playwright.sync_api import sync_playwright

SITE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "site")
BOOKS = os.path.join(SITE, "books")
LIVE = os.environ.get("SITE_URL", "https://rosensweig-site.dailylearning.workers.dev/").rstrip("/") + "/"
MAX = 25 * 1024 * 1024   # Cloudflare takes no larger file

kept = {}
def live(path):  # -> (status, type, bytes)
    if path not in kept:
        for n in range(4):
            try:
                with urllib.request.urlopen(urllib.request.Request(LIVE + path, headers={"user-agent": "Mozilla/5.0 build_books"}), timeout=60) as r:
                    kept[path] = (200, r.headers.get("content-type", ""), r.read())
                break
            except urllib.error.HTTPError as e:
                if e.code == 404:
                    kept[path] = (404, "text/plain", b"")
                    break
                if n == 3: raise
            except OSError:
                if n == 3: raise
            time.sleep(2 * (n + 1))
    return kept[path]


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass


def main():
    want = [a for a in sys.argv[1:] if not a.startswith("-")]
    again = "--all" in sys.argv
    os.makedirs(BOOKS, exist_ok=True)
    index = os.path.join(BOOKS, "index.json")
    books = json.load(open(index, encoding="utf-8"))["books"] if os.path.exists(index) else {}
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=SITE))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    with sync_playwright() as p:
        br = p.chromium.launch(executable_path=shutil.which("google-chrome") or shutil.which("chromium") or None)
        page = br.new_page(viewport={"width": 1280, "height": 900})
        page.set_default_timeout(0)
        page.on("pageerror", lambda e: print("page error:", e))

        def data(route):
            path = route.request.url.split("/", 3)[3].split("?")[0]
            if path == "data/masechtos.json": return route.continue_()   # this folder's own
            st, ct, body = live(path)
            route.fulfill(status=st, content_type=ct or "application/octet-stream", body=body)
        page.route("**/data/**", data)
        page.goto(f"http://127.0.0.1:{srv.server_port}/#books")
        page.wait_for_function("window.__makeBook && window.__viewerData")
        ms = page.evaluate("async () => { const v = await window.__viewerData.view(); return v.list.map((m) => ({ key: m.key,"
                           " rows: v.rows.filter((r) => m.ids.has(r.folder_id) && !(m.booksSkip && new RegExp(m.booksSkip).test(r.title))) })); }")
        ms = [m for m in ms if m["rows"]]
        jobs = [(m["key"], k) for k in ("essay", "talmid", "chart") for m in ms] + [("all", "chart")]
        for key, kind in jobs:
            name = f"{key}-{kind}"
            if want and name not in want: continue
            rows = [r["id"] for m in ms if key in ("all", m["key"]) for r in m["rows"]]
            have = {"essay": lambda i: live(f"data/essays/{i}.md")[0] == 200,
                    "talmid": lambda i: next(r for m in ms for r in m["rows"] if r["id"] == i)["has_talmid"],
                    "chart": lambda i: next(r for m in ms for r in m["rows"] if r["id"] == i)["has_chart"]}[kind]
            ids = [i for i in rows if have(i)]
            old = books.get(name)
            if not ids: continue
            if not again and not want and old and old["ids"] == ids and os.path.exists(os.path.join(BOOKS, old["file"])): continue
            t = time.time()
            r = page.evaluate("""async ([kind, key]) => {
              const { file, ids } = await window.__makeBook(kind, key);
              const buf = new Uint8Array(await file.arrayBuffer()); let s = "";
              for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
              return { ids, b64: btoa(s) }; }""", [kind, key])
            pdf = base64.b64decode(r["b64"])
            pages = pdf.count(b"/Type /Page\n") or pdf.count(b"/Type /Page")
            print(f"{name}: {len(r['ids'])} shiurim, {pages} pages, {len(pdf) / 1048576:.1f} MB, {time.time() - t:.0f} s", flush=True)
            if len(pdf) > MAX:
                print("  too large for Cloudflare (25 MB): not kept")
                continue
            open(os.path.join(BOOKS, name + ".pdf"), "wb").write(pdf)
            books[name] = {"file": name + ".pdf", "v": hashlib.sha1(pdf).hexdigest()[:8], "pages": pages, "bytes": len(pdf), "ids": r["ids"]}
            json.dump({"books": books}, open(index, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
        br.close()
    srv.shutdown()


if __name__ == "__main__":
    main()
