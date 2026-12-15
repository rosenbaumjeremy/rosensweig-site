// Home page: the "Send essays to Gemini" button, for the signed-in owner only (src/essays.js).
(function () {
  const $ = (id) => document.getElementById(id);
  const say = (t) => { $("essayState").textContent = t; };
  async function status() {
    try {
      const s = await (await fetch("data/essays/status.json", { cache: "no-store" })).json();
      const e = s.essays || {}, waiting = (s.batches || []).filter((b) => !["saved", "failed", "cancelled", "expired"].includes(b.state));
      say(`${e.written || 0} written by Gemini · ${waiting.length} batch${waiting.length === 1 ? "" : "es"} waiting` +
        (e.failed_so_far ? ` · ${e.failed_so_far} failed (sent again)` : ""));
    } catch { say(""); }
  }
  // always shown, marked "requires sign-in to use": pressing it without being signed in goes to
  // the sign-in page, and the worker sends only for the emails in ALLOWED_EMAIL
  (function () {
    $("essaySend").hidden = false;
    status();
    $("essayGo").addEventListener("click", async () => {
      const b = $("essayGo");
      b.disabled = true; say("Sending…");
      try {
        const r = await fetch("/api/essays/send", { method: "POST" });
        const j = await r.json();
        if (r.status === 401) { location.href = "/signin?back=%23home"; return; }
        if (!r.ok) throw new Error(j.detail || r.status);
        say(`Sent ${j.sent || 0} shiurim · saved ${j.saved || 0} essays · ${j.waiting || 0} batches still with Gemini. Press again for the next 25.`);
      } catch (err) { say("Could not send: " + err.message); }
      b.disabled = false;
    });
  })();
})();
