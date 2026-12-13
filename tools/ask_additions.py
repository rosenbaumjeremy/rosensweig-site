# Keeps the "Ask Claude – Rabbi Rosensweig" page (a Claude artifact) up to date.
# The page has notes.json (fixed) and additions.json ({"notes": [...]}): the notes that are new
# or changed since notes.json. A note in additions.json takes the place of the one with its id.
# The site's worker builds all the notes live at /data/ask-notes.json (src/live.js).
#
#   python3 tools/ask_additions.py LIVE.json NOTES.json ADDITIONS.json|- OUT.json
#
# LIVE.json: a download of https://rosensweig-site.dailylearning.workers.dev/data/ask-notes.json
# NOTES.json, ADDITIONS.json: the page's files now ("-" if it has no additions.json yet).
# Writes OUT.json and prints "nothing new" when it is the same as ADDITIONS.json,
# otherwise one line saying what changed (then publish OUT.json as additions.json).
import json, sys


def load(p, default):
    if p == "-":
        return default
    with open(p, encoding="utf-8") as f:
        return json.load(f)


def main():
    if len(sys.argv) != 5:
        sys.exit(__doc__ or "usage: ask_additions.py LIVE.json NOTES.json ADDITIONS.json|- OUT.json")
    live, notes, adds = load(sys.argv[1], None), load(sys.argv[2], []), load(sys.argv[3], {"notes": []})
    if not isinstance(live, list) or len(live) < 0.8 * len(notes):
        sys.exit(f"the live notes look wrong ({len(live) if isinstance(live, list) else 'not a list'} vs {len(notes)} in notes.json); nothing written")
    for n in live:
        if not (isinstance(n, dict) and n.get("id") and n.get("h") and isinstance(n.get("x"), dict)):
            sys.exit("a live note is malformed; nothing written")
    base = {n["id"]: n for n in notes}
    out = [n for n in live if base.get(n["id"]) != n]
    new = sum(1 for n in out if n["id"] not in base)
    with open(sys.argv[4], "w", encoding="utf-8") as f:
        json.dump({"notes": out}, f, ensure_ascii=False, separators=(",", ":"))
    if out == (adds.get("notes") or []):
        print("nothing new")
    else:
        titles = sorted({n["t"]["en"].split(" — ")[0] for n in out})
        print(f"{new} new and {len(out) - new} changed notes ({len(out)} in additions.json): " + ", ".join(titles[-12:]))


if __name__ == "__main__":
    main()
