// The home page: Rabbi Rosensweig, the מסכתות (from data/masechtos.json, with what the
// library holds for each), and everything that can be done on the site.
(function () {
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const hours = (s) => { const h = s / 3600; return h >= 10 ? Math.round(h) + " hours" : h >= 1 ? (Math.round(h * 10) / 10) + " hours" : Math.round(s / 60) + " min"; };
  let drawn = false;

  async function draw() {
    const data = window.__viewerData;
    if (!data) return;
    const { rows, list, conf } = await data.view();
    const box = $("homeMasechtos");
    box.innerHTML = "";
    for (const m of list) {
      const mine = rows.filter((r) => r.folder_id === m.id);
      const a = el("a", "mcard" + (mine.length ? "" : " empty"));
      a.href = mine.length ? "#library/" + m.id : "#home";
      a.addEventListener("click", () => setTimeout(() => window.scrollTo(0, 0), 60));
      const top = el("div", "mcard-top");
      const he = el("span", "mcard-he", m.he); he.lang = "he";
      top.append(he, el("span", "mcard-seder", "סדר " + m.seder));
      a.append(top, el("div", "mcard-en", m.en));
      if (mine.length) {
        const nums = mine.map((r) => (String(r.title).match(/(\d+)\s*$/) || [])[1]).filter(Boolean).map(Number);
        const summarized = mine.filter((r) => r.has_summary).length;
        a.appendChild(el("div", "mcard-meta", `${mine.length} shiurim · ${hours(mine.reduce((n, r) => n + (r.duration || 0), 0))}`));
        if (nums.length > 1) a.appendChild(el("div", "mcard-meta", `Shiurim ${Math.min(...nums)}–${Math.max(...nums)}`));
        const bar = el("div", "mcard-bar"); const fill = el("span"); fill.style.width = Math.round(100 * summarized / mine.length) + "%"; bar.appendChild(fill);
        a.append(bar, el("div", "mcard-meta small", `${summarized} of ${mine.length} summarized`));
      } else a.appendChild(el("div", "mcard-meta", "Coming soon"));
      box.appendChild(a);
    }
    const other = rows.filter((r) => r.folder_id === "m-other");
    if (other.length) {
      const a = el("a", "mcard"); a.href = "#library/m-other";
      a.append(el("div", "mcard-he", "שונות"), el("div", "mcard-en", "Other shiurim"), el("div", "mcard-meta", `${other.length} shiurim`));
      box.appendChild(a);
    }
    drawn = true;
  }

  function show() {
    for (const v of ["view-new", "view-shiur", "view-library", "view-batch"]) { const x = $(v); if (x) x.hidden = true; }
    $("view-home").hidden = false;
    document.querySelectorAll("[data-nav]").forEach((a) => a.classList.toggle("on", a.dataset.nav === "home"));
    if (!drawn) draw().catch(() => {});
  }
  window.__showHome = show;

  // the picture at the top left, in place of the transcriber's microphone: the file
  // data/masechtos.json names; until it is there, his initials
  (async () => {
    const data = window.__viewerData;
    if (!data) return;
    const { conf } = await data.view();
    const r = conf.rabbi || {}, mark = $("brandMark");
    if (!mark || !r.photo) return;
    const img = new Image();
    img.alt = r.name || "";
    img.onload = () => { mark.textContent = ""; mark.classList.add("has-photo"); mark.appendChild(img); };
    img.src = r.photo;
  })().catch(() => {});

  $("homeSearch").addEventListener("submit", (e) => {
    e.preventDefault();
    const q = $("homeSearchInput").value.trim();
    if (!q) return;
    $("libSearch").value = q;
    $("libSearch").dispatchEvent(new Event("input"));
    location.hash = "#library";
  });
})();
