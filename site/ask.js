// "Ask" sidebar on a shiur's page: a conversation with Gemini about this one shiur,
// grounded in its timestamped transcript, summary and מראה מקומות. Times in an answer
// ([12:34], [1:02:03], [12:05-14:30]) become buttons that play the audio from there.
// Each shiur's conversation is kept on this device (localStorage), per shiur.

import { askShiur } from "./gemini.js";
import { appendMixed } from "./text.js";

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

const KEEP = 40;                 // messages kept per shiur
const NARROW = "(max-width: 1279px)";  // below this the sidebar covers the page
const SUGGESTIONS = [
  "What is the main question of this shiur, and how is it resolved?",
  "Which sources are brought, and where in the shiur?",
  "What is the practical הלכה, if any?",
  "Quiz me on this shiur.",
];
const TS = /\[((?:\d{1,2}:)?\d{1,3}:\d{2})(?:\s*[-–—]\s*((?:\d{1,2}:)?\d{1,3}:\d{2}))?\]/g;

let opts = null;                 // { getShiur, jumpTo }
let open = localStorage.getItem("askOpen") === "1";
const threads = new Map();       // key -> { messages: [], pending: bool, error: "" }

const keyOf = (s) => "ask:" + (s && s.id ? s.id : "local");
const secs = (ts) => ts.split(":").map(Number).reduce((t, n) => t * 60 + n, 0);

function thread(s) {
  const k = keyOf(s);
  if (!threads.has(k)) {
    let messages = [];
    if (s && s.id) { try { messages = JSON.parse(localStorage.getItem(k) || "[]"); } catch {} }
    threads.set(k, { messages: Array.isArray(messages) ? messages : [], pending: false, error: "" });
  }
  return threads.get(k);
}
function save(s, th) {
  if (!s || !s.id) return;      // a shiur not saved yet: the conversation lives only in memory
  try { localStorage.setItem(keyOf(s), JSON.stringify(th.messages.slice(-KEEP))); } catch {}
}

// ------------------------------------------------------------------ rendering

// One line of an answer: text with Hebrew runs, **bold**, and time buttons.
function appendLine(parent, line) {
  let i = 0;
  for (const m of line.matchAll(TS)) {
    appendBold(parent, line.slice(i, m.index));
    const b = el("button", "ask-ts", m[2] ? `${m[1]}–${m[2]}` : m[1]);
    b.type = "button";
    b.title = "Play from " + m[1];
    const at = secs(m[1]);
    b.addEventListener("click", () => {
      if (window.matchMedia(NARROW).matches) setOpen(false);
      opts.jumpTo(at);
    });
    parent.appendChild(b);
    i = m.index + m[0].length;
  }
  appendBold(parent, line.slice(i));
}
function appendBold(parent, text) {
  text.split(/\*\*(.+?)\*\*/g).forEach((part, n) => {
    if (!part) return;
    if (n % 2) { const b = el("strong"); appendMixed(b, part); parent.appendChild(b); }
    else appendMixed(parent, part.replace(/^#+\s+/, ""));
  });
}

// An answer reads right to left only when it is written in Hebrew: English answers
// are full of Hebrew terms, so only a clear majority of Hebrew letters counts.
function answerDir(text) {
  const heb = (text.match(/[א-ת]/g) || []).length, lat = (text.match(/[A-Za-z]/g) || []).length;
  return heb > lat * 3 ? "rtl" : "ltr";
}

function renderAnswer(box, text) {
  box.dir = answerDir(String(text));
  let list = null;
  for (const raw of String(text).split(/\n/)) {
    const line = raw.trim();
    if (!line) { list = null; continue; }
    const bullet = line.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (bullet) {
      if (!list) { list = el(/^\d/.test(line) ? "ol" : "ul"); box.appendChild(list); }
      const li = el("li");
      appendLine(li, bullet[1]);
      list.appendChild(li);
    } else {
      list = null;
      const p = el("p");
      appendLine(p, line);
      box.appendChild(p);
    }
  }
}

function render() {
  const s = opts.getShiur();
  const log = $("askLog");
  log.innerHTML = "";
  if (!s) return;
  const th = thread(s);
  $("askClear").hidden = !th.messages.length || th.pending;

  if (!th.messages.length && !th.pending) {
    const intro = el("div", "ask-intro");
    intro.appendChild(el("p", "", "Ask anything about this shiur. Answers come from its transcript, and the times in them play the recording from that moment."));
    const sug = el("div", "ask-sugs");
    for (const q of SUGGESTIONS) {
      const b = el("button", "ask-sug");
      b.type = "button";
      appendMixed(b, q);
      b.addEventListener("click", () => send(q));
      sug.appendChild(b);
    }
    intro.appendChild(sug);
    log.appendChild(intro);
  }
  for (const m of th.messages) {
    const d = el("div", "ask-msg " + (m.role === "model" ? "bot" : "me"));
    if (m.role === "model") renderAnswer(d, m.text);
    else { d.dir = "auto"; appendMixed(d, m.text); }
    log.appendChild(d);
  }
  if (th.pending) {
    const d = el("div", "ask-msg bot pending");
    d.append(el("div", "spinner"), el("span", "", "Reading the shiur…"));
    log.appendChild(d);
  }
  if (th.error && th.signin) {
    // not signed in: sign in through Cloudflare Access, then come back to this shiur
    const d = el("div", "ask-err ask-signin", th.error + " ");
    const a = el("a", "btn small", "Sign in");
    a.href = "/signin?back=" + encodeURIComponent(location.hash || "");
    d.appendChild(a);
    log.appendChild(d);
  } else if (th.error) {
    const d = el("div", "ask-err", th.error);
    const retry = el("button", "linkbtn", "Try again");
    retry.type = "button";
    retry.addEventListener("click", () => {
      const last = th.messages[th.messages.length - 1];
      if (last && last.role === "user") { th.messages.pop(); send(last.text); }
    });
    d.append(" ", retry);
    log.appendChild(d);
  }
  $("askInput").disabled = $("askSend").disabled = th.pending;
  log.scrollTop = log.scrollHeight;
}

// ------------------------------------------------------------------ asking

async function send(question) {
  const s = opts.getShiur();
  question = String(question || "").trim();
  if (!s || !question) return;
  const th = thread(s);
  if (th.pending) return;
  const history = th.messages.slice();
  th.messages.push({ role: "user", text: question });
  th.pending = true; th.error = ""; th.signin = false;
  $("askInput").value = "";
  fitInput();
  render();
  try {
    const answer = await askShiur(s, history, question);
    th.messages.push({ role: "model", text: answer });
    save(s, th);
  } catch (err) {
    th.signin = !!(err && err.signin);
    th.error = th.signin ? err.message : "Couldn't get an answer: " + ((err && err.message) || err);
  }
  th.pending = false;
  // the person may have moved to another shiur meanwhile: only redraw if this one is showing
  if (opts.getShiur() === s) render();
}

function fitInput() {
  const t = $("askInput");
  t.style.height = "auto";
  t.style.height = Math.min(t.scrollHeight, 160) + "px";
}

// ------------------------------------------------------------------ open / close

function setOpen(v) {
  open = v;
  try { localStorage.setItem("askOpen", v ? "1" : "0"); } catch {}
  sync(true);
  if (v && !window.matchMedia("(pointer: coarse)").matches) $("askInput").focus();
}

// Called by the page on every route change and whenever another shiur is shown.
export function sync(onShiurPage) {
  const show = open && onShiurPage && !$("view-shiur").hidden;
  $("askPanel").hidden = !show;
  document.body.classList.toggle("ask-open", show);
  $("askToggle").setAttribute("aria-expanded", String(show));
  if (show) render();
}

export function initAsk(o) {
  opts = o;
  $("askToggle").addEventListener("click", () => setOpen(!open || $("askPanel").hidden));
  $("askClose").addEventListener("click", () => setOpen(false));
  $("askClear").addEventListener("click", () => {
    const s = opts.getShiur();
    if (!s) return;
    const th = thread(s);
    th.messages = []; th.error = "";
    try { localStorage.removeItem(keyOf(s)); } catch {}
    render();
  });
  $("askForm").addEventListener("submit", (e) => { e.preventDefault(); send($("askInput").value); });
  $("askInput").addEventListener("input", fitInput);
  $("askInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send($("askInput").value); }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("askPanel").hidden && window.matchMedia(NARROW).matches) setOpen(false);
  });
}
