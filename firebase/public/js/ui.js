/* Shared by every page: data, small helpers, and what happens under the pointer */
// Firebase config: replace with your project's config
const firebaseConfig = {
  apiKey: "AIzaSyA2uNXw2pq-cjv5lKYEO305pQPqVyF8Oto",
  authDomain: "open-hex.firebaseapp.com",
  projectId: "open-hex",
  storageBucket: "open-hex.firebasestorage.app",
  messagingSenderId: "1060048530612",
  appId: "1:1060048530612:web:4e87ee9dfabf8b9545bbe1",
};
if (window.firebase) firebase.initializeApp(firebaseConfig); // the guide's pages don't load it
const db = window.firebase?.firestore();
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// Animations are on unless someone turns them off here; the match offers that to devices asking for less motion
const ASKS_LESS = matchMedia("(prefers-reduced-motion: reduce)").matches;
let REDUCED = document.documentElement.dataset.motion === "off";
function setMotion(on) {
  REDUCED = !on;
  document.documentElement.dataset.motion = on ? "on" : "off";
  try { localStorage.setItem("motion", on ? "on" : "off"); } catch {}
}
const when = (ts) => (ts?.toDate ? ts.toDate() : new Date(ts));
function ago(ts) {
  const m = Math.floor((Date.now() - when(ts)) / 60000);
  if (!(m >= 1)) return "just now";
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.floor(m / 60)} h ago`;
  const d = Math.floor(m / 1440);
  return d === 1 ? "yesterday" : d < 60 ? `${d} days ago` : `${Math.floor(d / 30)} months ago`;
}
const num = (n) => Number(n).toLocaleString("en-US");
const plural = (n, w) => `${num(n)} ${w}${n === 1 ? "" : "s"}`;
const MODES = ["1v1", "3p", "4p"], NAME = { "1v1": "1v1", "3p": "3 players", "4p": "4 players" }, LADDER = { "1v1": "1v1", "3p": "3-player", "4p": "4-player" }, SEATS = { "1v1": 2, "3p": 3, "4p": 4 };
const HUE = { "1v1": "--v1", "3p": "--v3", "4p": "--v4" };
const botUrl = (id) => `/bots/${encodeURIComponent(id)}`;
const gameUrl = (id) => `/games/${encodeURIComponent(id)}`;
// The last part of an address: the bot of /bots/<id>, the match of /games/<id>
const idOf = (path) => { try { return decodeURIComponent(path.split("/")[2] || ""); } catch { return ""; } };
// Only bots that played within this many days are rated (firebase/functions/config.py ACTIVE_DAYS)
const ACTIVE_DAYS = 30;

/* What the tab and search engines see, for pages named by their data. path: the canonical address */
const SITE_URL = "https://openhex.io";
function setPage({ title, description, path = location.pathname.replace(/\/+$/, ""), index = true }) {
  const tag = (sel, make, attr, value) => {
    let el = document.head.querySelector(sel);
    if (!el) { el = document.createElement(make[0]); el.setAttribute(make[1], make[2]); document.head.append(el); }
    el.setAttribute(attr, value);
  };
  document.title = `${title} | OpenHex`;
  if (description) tag('meta[name="description"]', ["meta", "name", "description"], "content", description);
  tag('link[rel="canonical"]', ["link", "rel", "canonical"], "href", SITE_URL + path);
  if (!index) tag('meta[name="robots"]', ["meta", "name", "robots"], "content", "noindex");
}
const seats = (m) => `<span class="seats" aria-hidden="true">${"<i></i>".repeat(SEATS[m])}</span>`;
const chev = '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5.500l6.500 6.500L9 18.500" fill="none" stroke="currentColor" stroke-width="1.700" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const swap = (fn) => { if (document.startViewTransition && !REDUCED) document.startViewTransition(fn); else fn(); };
const broke = (el) => () => { el.innerHTML = '<p class="none">Couldn\'t load this. Reload to try again.</p>'; };
// The server ends a game whose bot stopped answering, and the best placed of the others gets the win
const abandoned = (winner) => `Abandoned${winner ? `, win awarded to ${esc(winner)}` : ""}`;
const beaten = (g) => g.players.filter((p) => p.botId !== g.winnerBotId).map((p) => esc(p.name)).join(", ");

/* Reads that take only the fields asked for: a game's board alone is 3 KB */
const DOCS = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/(default)/documents`;
const plain = (v) => ("mapValue" in v ? fieldsOf(v.mapValue) : "arrayValue" in v ? (v.arrayValue.values || []).map(plain)
  : "integerValue" in v ? Number(v.integerValue) : "nullValue" in v ? null : Object.values(v)[0]);
const fieldsOf = (d) => Object.fromEntries(Object.entries(d.fields || {}).map(([k, v]) => [k, plain(v)]));
async function query(from, { where = [], order, limit, select } = {}) {
  const val = (v) => (Array.isArray(v) ? { arrayValue: { values: v.map(val) } } : { [typeof v === "number" ? "integerValue" : "stringValue"]: v });
  const fs = where.map(([f, op, v]) => ({ fieldFilter: { field: { fieldPath: f }, op, value: val(v) } }));
  const r = await fetch(`${DOCS}:runQuery`, { method: "POST", body: JSON.stringify({ structuredQuery: {
    from: [{ collectionId: from }], limit, select: select && { fields: select.map((f) => ({ fieldPath: `\`${f}\`` })) },
    where: fs.length > 1 ? { compositeFilter: { op: "AND", filters: fs } } : fs[0],
    orderBy: order && [{ field: { fieldPath: order }, direction: "DESCENDING" }],
  } }) });
  if (!r.ok) throw new Error(`${from} ${r.status}`);
  return (await r.json()).filter((x) => x.document).map((x) => ({ id: x.document.name.split("/").pop(), ...fieldsOf(x.document) }));
}
// What a list of games shows of each. Everything but the board, the settings and the clocks
const GAME = ["players", "status", "winnerBotId", "winnerName", "createdAt", "completedAt", "turnNumber", "mode"];
const finishedGames = (n) => query("games", { where: [["status", "IN", ["completed", "aborted"]]], order: "completedAt", limit: n, select: GAME });
const activeGames = async (mode) => (await query("games", { where: [["status", "EQUAL", "active"], ...(mode ? [["mode", "EQUAL", mode]] : [])], select: GAME }))
  .sort((a, b) => when(b.createdAt) - when(a.createdAt));
// One match whole, with its board
const gameDoc = async (id) => (await db.collection("games").doc(id).get({ source: "server" })).data();
const once = (fn) => { let p; return () => p || (p = fn().catch((e) => { p = null; throw e; })); };
const Bots = {
  all: once(async () => {
    // From the server, which keeps the list for a minute: reading them all here would cost a read for each bot on every page
    const r = await fetch("/api/site/bots");
    if (!r.ok) throw new Error(`bots ${r.status}`);
    const list = await r.json();
    return new Map(list.map((b) => {
      const m = b.mode || "1v1", games = b[`games${m}`] || 0, wins = b[`wins${m}`] || 0;
      return [b.id, { id: b.id, name: b.name, mode: m, about: b.description || "", rating: Math.round(b[`elo${m}`] || 1500), se: b[`eloSe${m}`], rank: b[`rank${m}`] || null, games, wins, wr: games ? Math.round(wins / games * 100) : 0, time: b[`turns${m}`] ? b[`turnMs${m}`] / b[`turns${m}`] / 1000 : null, fastest: b[`turnMinMs${m}`] / 1000, slowest: b[`turnMaxMs${m}`] / 1000, last: b.lastGameAt, listened: b.listenedAt, joined: b.createdAt, out: b.sitsOutUntil, trading: b[`trading${m}`] || null }];
    }));
  }),
  // Ranked bots, strongest first. A mode nobody has played lately has none: then its best of all time
  async top(mode, n) {
    const bots = [...(await this.all()).values()].filter((b) => b.mode === mode && b.games > 0), ranked = bots.filter((b) => b.rank).sort((a, b) => a.rank - b.rank);
    return { mode, quiet: !ranked.length, bots: (ranked.length ? ranked : bots.sort((a, b) => b.rating - a.rating)).slice(0, n) };
  },
};
// A bot that kept making offers after it ran out isn't matched for a while: how long still, or "" if it may be
const outFor = (b) => { const m = b.out ? Math.ceil((when(b.out) - Date.now()) / 6e4) : 0; return m > 90 ? `${Math.round(m / 60)} h` : m > 0 ? `${m} min` : ""; };
const sitsOut = (b) => (outFor(b) ? `<a class="sits" href="/guide#sitting-out" title="Not matched for a while: it kept making offers after it ran out">Sitting out, ${outFor(b)} left</a>` : "");
// How long a bot takes over one of its own turns, in seconds: shown beside its rating. The quickest comes first
const turnTime = (b) => (b.time == null ? "–" : `${b.time < 10 ? b.time.toFixed(1) : num(Math.round(b.time))} s`);
const sorted = (x, y, by) => (by === "time" ? (x.time ?? Infinity) - (y.time ?? Infinity) || 0 : y[by] - x[by]);
/* A finished game's replay. Rejects with .missing when there is no such game, .live when it is still being played */
const RECORD = ["players", "status", "winnerBotId", "completedAt", "durationStats"];
async function loadReplay(id, signal) {
  const at = encodeURIComponent(id), r = await fetch(`/api/games/${at}/replay`, { signal }).catch(() => null), d = r?.ok ? await r.json().catch(() => null) : null;
  if (d?.players && d.status && d.completedAt) return d;
  // Without a stored replay the API can answer with the moves alone, or not at all: the game's own document has the rest
  const g = await fetch(`${DOCS}/games/${at}?${RECORD.map((f) => `mask.fieldPaths=${f}`).join("&")}`, { signal }), doc = g.ok ? fieldsOf(await g.json()) : {};
  if (g.status === 404) throw Object.assign(new Error("No such game"), { missing: true });
  if (doc.status && !["completed", "aborted"].includes(doc.status)) throw Object.assign(new Error("Still being played"), { live: true });
  if (!d || !g.ok) throw new Error(`replay ${r?.status}, game ${g.status}`);
  for (const f of RECORD) d[f] ??= doc[f];
  return d;
}
// Each is downloaded once. signal: this caller may stop waiting; the download stops when nobody is left waiting for it
const replays = new Map();
function replayOf(id, signal) {
  let r = replays.get(id);
  if (!r) {
    const stop = new AbortController(), forget = () => { if (replays.get(id) === r) replays.delete(id); };
    r = { waiting: 0, got: loadReplay(id, stop.signal), leave: () => { if (!--r.waiting && !r.done) { forget(); stop.abort(); } } };
    replays.set(id, r);
    r.got.then(() => { r.done = true; }, forget);
  }
  r.waiting++;
  signal?.addEventListener("abort", r.leave, { once: true });
  return r.got;
}
// The state a finished game ended in, for previews
function finalOf(r) { const s = newState(r.turnOrder, r.board); for (const e of r.events) applyEvent(s, e); return s; }

/* One floating card for every hover. Register: hint(selector, (element, put, signal) => html or promise, delay, always).
   A card follows an open one at once, unless it always waits. signal: aborted when the pointer has moved on */
const hints = [];
const hint = (sel, fn, wait = 60, always = false) => hints.push({ sel, fn, wait, always });
(() => {
  const el = document.createElement("div");
  el.id = "tip"; el.setAttribute("role", "status");
  document.body.append(el);
  let on = null, timer = null, run = 0, going = null;
  const place = (x, y) => {
    const { offsetWidth: w, offsetHeight: h } = el, gap = 16;
    const left = x + gap + w > innerWidth - 8 ? x - gap - w : x + gap, top = Math.min(y + gap, innerHeight - h - 8);
    el.style.transform = `translate(${Math.max(8, left)}px,${Math.max(8, top)}px)`;
  };
  const drop = () => { clearTimeout(timer); going?.abort(); going = null; };
  const hide = () => { drop(); run++; on = null; el.classList.remove("on"); };
  const open = (t, h, x, y) => {
    on = t; drop();
    if (h.always) el.classList.remove("on"); // not the last match's score beside this one
    const mine = ++run, was = el.classList.contains("on"), { signal } = going = new AbortController();
    timer = setTimeout(async () => {
      const put = (html) => {
        if (mine !== run) return;
        if (!html) return hide();
        el.innerHTML = html;
        if (!was) { el.style.transition = "none"; place(el.x ?? x, el.y ?? y); void el.offsetWidth; el.style.transition = ""; }
        place(el.x ?? x, el.y ?? y); el.classList.add("on");
      };
      const got = h.fn(t, put, signal);
      if (got?.then) got.then(put, () => put("")); else put(got);
    }, was ? 0 : h.wait);
  };
  const find = (target) => { for (const h of hints) { const t = target.closest?.(h.sel); if (t) return [t, h]; } return []; };
  document.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch") return;
    el.x = e.clientX; el.y = e.clientY;
    const [t, h] = find(e.target);
    if (t !== on) { if (t) open(t, h, e.clientX, e.clientY); else if (on) hide(); } else if (on) place(e.clientX, e.clientY);
  });
  document.addEventListener("focusin", (e) => {
    if (!e.target.matches(":focus-visible")) return;
    const [t, h] = find(e.target), r = e.target.getBoundingClientRect();
    if (t) { el.x = r.left; el.y = r.bottom; open(t, h, r.left, r.bottom); } else hide();
  });
  // What was pointed at may be gone: a card leaves a hand, a match replaces another
  setInterval(() => { if (on && !on.isConnected) hide(); }, 250);
  document.addEventListener("focusout", hide);
  document.addEventListener("pointerdown", hide);
  addEventListener("scroll", hide, { passive: true });
  addEventListener("keydown", (e) => { if (e.key === "Escape") hide(); });
  document.documentElement.addEventListener("pointerleave", hide);
})();
const luck = (b) => b.wr / (100 / SEATS[b.mode]);
hint("[data-bot],a[href^='/bots/']", async (a) => {
  const id = a.dataset.bot || idOf(new URL(a.href).pathname), b = (await Bots.all()).get(id);
  if (!b || a.closest("[data-nohint]")) return "";
  return `<div class="t-bot"><span class="lab">${b.rank ? `Rank ${b.rank}, ` : ""}${NAME[b.mode]}</span><b class="serif">${esc(b.name)}</b>
    <dl><div><dt>Rating</dt><dd>${b.games ? num(b.rating) : "–"}</dd></div><div><dt>Won</dt><dd>${b.games ? `${b.wr}%` : "–"}</dd></div><div><dt>Games</dt><dd>${num(b.games)}</dd></div></dl>${b.about ? `<p>${esc(b.about.length > 130 ? `${b.about.slice(0, 128)}…` : b.about)}</p>` : ""}</div>`;
}, 160);
// A finished match: the board it ended on, and the final score
hint("[data-watch]", async (el, put, signal) => {
  const r = await replayOf(el.dataset.watch, signal), s = finalOf(r), name = Object.fromEntries(r.players.map((p) => [p.color, p.name]));
  return `<div class="t-match">${Board.picture(r.board, s)}<ul>${[...s.order].map((c) => ({ c, v: s.players[c].vp + s.players[c].hiddenVp })).sort((a, b) => b.v - a.v || (b.c === s.winner) - (a.c === s.winner))
    .map(({ c, v }) => `<li><span class="who" style="--c:${pcol(c)}">${esc(name[c])}</span><b>${v}</b></li>`).join("")}</ul>${r.status === "aborted" ? `<p>${abandoned(r.players.find((p) => p.botId === r.winnerBotId)?.name)}</p>` : ""}</div>`;
}, 220, true); // each card is a whole replay to download

/* A highlight that glides to whatever is under the pointer, and home again */
function glide(box, item, home) {
  if (box.querySelector(":scope>.gl")) return;
  box.classList.add("glides");
  const g = document.createElement("i");
  g.className = "gl"; g.setAttribute("aria-hidden", "true");
  const to = (t) => { if (!t) { g.style.opacity = 0; return; } g.style.cssText = `opacity:1;width:${t.offsetWidth}px;height:${t.offsetHeight}px;transform:translate(${t.offsetLeft}px,${t.offsetTop}px)`; };
  const back = () => { if (!g.isConnected) box.prepend(g); to(box.querySelector(home)); };
  box.prepend(g);
  box.addEventListener("pointerover", (e) => { const t = e.target.closest(item); if (t && box.contains(t)) to(t); });
  box.addEventListener("pointerleave", back);
  new MutationObserver(back).observe(box, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-selected", "class", "aria-current"] });
  new ResizeObserver(back).observe(box);
  back();
}
document.querySelectorAll("nav.main").forEach((n) => glide(n, "a", "a.on"));
document.querySelectorAll(".btn").forEach((b) => { b.innerHTML = `<span data-t="${esc(b.textContent)}">${esc(b.textContent)}</span>`; });

/* For bot owners, on every page until they close it: offers are limited, and may have an any card, from
   2026-12-31 20:00 UTC (TRADE_RULES_FROM in firebase/functions/config.py). Some time after that, delete
   this and .switch in edition.css */
(() => {
  try { if (localStorage.getItem("update-2026-12-31") === "closed") return; } catch {}
  const el = document.createElement("aside");
  el.className = "switch"; el.setAttribute("aria-label", "Notice for bot owners");
  el.innerHTML = `<div class="in"><p><b>Run a bot? Please update it for December 31.</b> New trade rules start at 20:00 UTC, and we're asking every bot to move to the <a href="/accumulator">game state accumulator</a>: it keeps the game up to date from the events, so your turns are faster. Later, asking for the state will be limited. <a href="/updates">Update notes</a></p>
    <button type="button" aria-label="Close this notice"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3l10 10M13 3L3 13" fill="none" stroke="currentColor" stroke-width="1.700" stroke-linecap="round"/></svg></button></div>`;
  el.querySelector("button").onclick = () => { el.remove(); try { localStorage.setItem("update-2026-12-31", "closed"); } catch {} };
  document.querySelector("header").before(el);
})();

/* Light and dark: the new theme opens out from the button */
$("theme").onclick = (e) => {
  const root = document.documentElement, t = root.dataset.theme === "light" ? "dark" : "light";
  const set = () => { root.dataset.theme = t; try { localStorage.setItem("theme", t); } catch {} };
  if (!document.startViewTransition || REDUCED) return set();
  const r = e.currentTarget.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, far = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  root.classList.add("reveal");
  const v = document.startViewTransition(set);
  v.ready.then(() => root.animate({ clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(${far}px at ${x}px ${y}px)`] }, { duration: 520, easing: "cubic-bezier(.4,0,.2,1)", pseudoElement: "::view-transition-new(root)" })).catch(() => {});
  v.finished.finally(() => root.classList.remove("reveal"));
};
