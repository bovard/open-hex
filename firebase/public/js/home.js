/* The home page: the latest matches, who leads each ladder, and the rankings */
document.addEventListener("recent", ({ detail: gs }) => {
  $("recent").innerHTML = gs.slice(0, 10).map((g) => `<tr><td><b>${esc(g.winnerName)}</b></td><td class="opp dimt">${beaten(g)}</td><td>${NAME[g.mode] || esc(g.mode)}</td><td>${Number(g.turnNumber)} turns</td><td class="dimt">${ago(g.completedAt)}</td><td><a class="watch" href="${gameUrl(g.id)}" data-watch="${esc(g.id)}">Replay ${chev}</a></td></tr>`).join("");
});
recent(24).catch(broke($("recent")));

/* Who holds the frontier: the best ranked bot on each ladder that played in the last RECENT_HOURS hours */
function holders() {
  const active = all.filter((t) => !t.quiet).map((t) => ({ mode: t.mode, b: lately(t).find((b) => b.rank) })).filter((t) => t.b);
  $("leaders").innerHTML = active.length ? `<h2 class="lab">Ladder leaders, last ${RECENT_HOURS} hours</h2>` + active.map(({ mode, b }) => `<a href="${botUrl(b.id)}"><span>${NAME[mode]}</span><b>${esc(b.name)}</b><strong>${num(b.rating)}</strong></a>`).join("") : "";
}

fetch("/api/stats").then((r) => r.json()).then((s) => { $("tally").innerHTML = `<b>${num(s.completed_games)}</b> games played by <b>${num(s.bots)}</b> bots. <b>${num(s.active_games)}</b> live now, <b>${num(s.queue)}</b> in the queue.`; }).catch(() => {});

/* The ladder */
let all = [], shown = 0, sort = "rating", every = false;
const FEW = 15;
// The bots that played in the last RECENT_HOURS hours, best first; the rest are in the full standings
const lately = (t) => t.full.filter((b) => within(b, RECENT_HOURS));
// The top of those, all of them, or every bot whose name matches, however long ago it played. Bots without a rank come last
function rows(t) {
  const q = $("find").value.trim().toLowerCase(), active = lately(t), places = placesIn(active), top = active.slice(0, FEW), rated = top.filter((b) => b.games).map((b) => b.rating), lo = Math.min(...rated) - 60, hi = Math.max(...rated);
  const list = q ? t.full.filter((b) => b.name.toLowerCase().includes(q)) : every ? active : top;
  const by = (x, y) => (sort === "rating" ? 0 : sorted(x, y, sort)) || t.full.indexOf(x) - t.full.indexOf(y);
  $("more").hidden = !!q || active.length <= top.length;
  $("more").innerHTML = every ? "Show the top 15" : `Show all ${active.length} active bots ${chev}`;
  return [...list].sort(by).map((b) => {
    const r = places.get(b);
    return `<tr><td><span class="rk rk${r || 0}">${r || "–"}</span><a href="${botUrl(b.id)}">${esc(b.name)}</a></td>${b.games ? `<td><div class="cell"><b>${num(b.rating)}</b><div class="mt"><i style="width:${rated.length ? Math.min(100, Math.max(0, (b.rating - lo) / (hi - lo) * 100)) : 0}%"></i></div></div></td><td>${turnTime(b)}</td><td>${b.wr}%</td>` : '<td class="dimt">–</td>'.repeat(3)}<td>${num(b.games)}</td><td class="dimt">${b.last ? ago(b.last) : "–"}</td></tr>`;
  }).join("") || `<tr><td colspan="6" class="dimt" style="text-align:left">${q ? `No ${NAME[t.mode]} bot has that in its name.` : `No bots have played in the last ${RECENT_HOURS} hours. <a href="/leaderboard/${t.mode}/${t.quiet ? "all" : "month"}"><u>${t.quiet ? "Show all bots" : `Show the last ${ACTIVE_DAYS} days`}</u></a>`}</td></tr>`;
}
function ladder() {
  const t = all[shown], charted = lately(t).filter((b) => t.bots.includes(b)).slice(0, FEW), head = (k, l) => `<th><button data-s="${k}" aria-pressed="${sort === k}">${l}</button></th>`;
  $("tabs").innerHTML = all.map((x, i) => `<button role="tab" id="tab${i}" tabindex="${i === shown ? 0 : -1}" aria-controls="panel" aria-selected="${i === shown}" data-k="${i}">${seats(x.mode)}${NAME[x.mode]}</button>`).join("");
  $("panel").setAttribute("aria-labelledby", `tab${shown}`);
  $("panel").style.setProperty("--k", `var(${HUE[t.mode]})`);
  $("panel").innerHTML = t.bots.length ? `<p class="note" style="margin:12px 0 20px">Bots that played in the last ${RECENT_HOURS} hours, placed among themselves.${t.quiet ? ` All-time ratings: no ranked games in ${ACTIVE_DAYS} days.` : ""}</p>
    <div class="scroll wide" tabindex="0" role="group" aria-label="The rankings; scroll sideways for more columns"><table><thead><tr class="lab"><th>Bot</th>${head("rating", "Rating")}${head("time", "Turn time")}${head("wr", "Win rate")}${head("games", "Games")}<th>Last played</th></tr></thead><tbody id="rows"></tbody></table></div><p class="note">Turn time is how long a bot takes over one of its own turns, on average, measured by the server. It includes the network.</p><div class="onward"><button class="more" id="more"></button><a class="more" href="/leaderboard/${t.mode}">Full standings ${chev}</a></div>${charted.length > 1 ? `<details><summary>Rating chart and uncertainty</summary>${chart({ ...t, bots: charted })}</details>` : ""}` : '<p class="none">No games on this ladder yet.</p>';
  if (t.bots.length) $("rows").innerHTML = rows(t);
}
$("find").oninput = () => { if (all[shown]?.bots.length) $("rows").innerHTML = rows(all[shown]); };
$("tabs").onclick = (e) => { const b = e.target.closest("button"); if (b) { shown = Number(b.dataset.k); sort = "rating"; every = false; ladder(); $(`tab${shown}`).focus({ preventScroll: true }); } };
$("tabs").onkeydown = (e) => {
  const next = { ArrowLeft: (shown + all.length - 1) % all.length, ArrowRight: (shown + 1) % all.length, Home: 0, End: all.length - 1 }[e.key];
  if (next === undefined) return;
  e.preventDefault();
  $(`tab${next}`).click();
};
$("panel").onclick = (e) => {
  if (e.target.closest("#more")) {
    every = !every; $("rows").innerHTML = rows(all[shown]);
    if (!every) $("rank").scrollIntoView();
    return;
  }
  const b = e.target.closest("[data-s]");
  if (!b) return;
  sort = b.dataset.s;
  document.querySelectorAll("[data-s]").forEach((x) => x.setAttribute("aria-pressed", x === b));
  $("rows").innerHTML = rows(all[shown]);
};
Promise.all(MODES.map(ladderOf)).then((r) => { all = r; ladder(); holders(); glide($("tabs"), "button", "[aria-selected=true]"); }).catch(broke($("panel")));
