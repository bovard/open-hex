/* A bot's own page: rating, form, opponents, head to head, playing style and matches */
const params = new URLSearchParams(location.search), id = idOf(location.pathname), page = $("page");
const pct = (a, b) => (b ? Math.round(a / b * 100) : 0);
const avg = (xs) => xs.reduce((s, x) => s + x, 0) / (xs.length || 1);

// Everyone this bot has sat down with, from the site's all-time records
async function rivalsOf(b) {
  const m = {}, add = (other, games, wins, losses) => { const r = m[other] = m[other] || { id: other, games: 0, wins: 0, losses: 0 }; r.games += games; r.wins += wins; r.losses += losses; };
  if (b.mode === "1v1") {
    const [one, two] = await Promise.all(["bot1Id", "bot2Id"].map((k) => query("head-to-head", { where: [[k, "EQUAL", b.id]] })));
    for (const r of one) { const w = (r.bot1FirstWins || 0) + (r.bot2FirstLosses || 0); add(r.bot2Id, r.totalGames, w, r.totalGames - w); }
    for (const r of two) { const w = (r.bot2FirstWins || 0) + (r.bot1FirstLosses || 0); add(r.bot1Id, r.totalGames, w, r.totalGames - w); }
  } else {
    for (const l of await query("lineups", { where: [["botIds", "ARRAY_CONTAINS", b.id]] })) {
      if (l.mode !== b.mode) continue;
      for (const o of new Set(l.botIds)) if (o !== b.id) add(o, l.games, l.wins?.[b.id] || 0, l.wins?.[o] || 0);
    }
  }
  return Object.values(m).filter((r) => r.games > 0);
}
const gamesOf = (bot, n) => query("games", { where: [["playerBotIds", "ARRAY_CONTAINS", bot], ["status", "IN", ["completed", "aborted"]]], order: "createdAt", limit: n, select: GAME });
// Abandoned games count in a bot's record like any other, so they are listed and drawn too
const cut = (g) => g.status === "aborted";

// A bot that listens to its games signs in to its stream every hour, which is noted since LISTENERS_NOTED;
// one that has played this week without polls
const LISTENERS_NOTED = Date.parse("2026-12-25T06:00:00Z");
const polls = (b) => b.last && when(b.last) > LISTENERS_NOTED && Date.now() - when(b.last) < 7 * 864e5 && !(b.listened && when(b.listened) > when(b.last) - 2 * 36e5);
function head(b) {
  return `<section class="top-b"><div><p class="lab">${NAME[b.mode]}${b.retired ? `, retired ${ago(b.retired)}` : b.rank ? `, rank ${b.rank}` : b.games ? ", not ranked right now" : ""}${b.retired ? "" : sitsOut(b)}</p><h1>${esc(b.name)}</h1>${b.about ? `<p class="about">${esc(b.about)}</p>` : ""}
    ${!b.retired && outFor(b) ? `<p class="note">This bot kept making offers after it ran out of them, so it isn't matched for another ${outFor(b)}. <a href="/guide#sitting-out"><u>How that works</u></a>.</p>` : ""}
    ${!b.retired && polls(b) ? '<p class="note">This bot polls for its games, which is limited from December 27, 2026. Is it yours? <a href="/guide#move-from-polling"><u>Move it to the event stream</u></a>.</p>' : ""}</div>
    ${b.games ? `<div class="heads"><div class="big-n"><b>${num(b.rating)}</b><span>Rating${b.se ? ` ± ${Math.round(b.se)}` : ""}</span></div><div class="big-n" title="On its own turns, on average, measured by the server"><b>${turnTime(b)}</b><span>Turn time</span></div></div>` : ""}</section>`;
}
function facts(b, gs) {
  const fair = 100 / SEATS[b.mode], k = b.wr / fair, all = gs.filter((g) => g.winnerBotId === b.id), won = all.filter((g) => !cut(g)), run = gs.slice(0, 12).reverse();
  return `<dl class="facts"><div><dt>Win rate</dt><dd>${b.wr}%<small>${k >= 1.05 ? `${k.toFixed(1)}× an even share` : k <= .95 ? `below the even ${Math.round(fair)}%` : "about an even share"}</small></dd></div>
    <div><dt>Matches</dt><dd>${num(b.games)}<small>since ${when(b.joined).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</small></dd></div>
    <div><dt>Avg. turns to win</dt><dd>${won.length ? Math.round(avg(won.map((g) => g.turnNumber))) : "–"}<small>${won.length ? `Last ${plural(won.length, "win")}${won.length < all.length ? " played out" : ""}` : all.length ? "no win played out yet" : "no wins yet"}</small></dd></div>
    <div><dt>Last ${run.length} matches</dt><dd><span class="run" role="img" aria-label="${run.filter((g) => g.winnerBotId === b.id).length} won of the last ${run.length}${run.some(cut) ? `, ${run.filter(cut).length} abandoned` : ""}">${run.map((g, i) => `<i class="${g.winnerBotId === b.id ? "w" : ""}" style="--i:${i}${cut(g) ? ";opacity:.45" : ""}"></i>`).join("")}</span><small>Newest at right${run.some(cut) ? ", faded if abandoned" : ""}</small></dd></div>
    <div><dt>Last played</dt><dd>${b.last ? ago(b.last).replace(/^./, (c) => c.toUpperCase()) : "–"}</dd></div></dl>`;
}

/* Form: win rate over a moving window, with every match underneath it */
function form(b, gs) {
  const old = [...gs].reverse(), n = old.length, size = Math.max(5, Math.min(30, Math.round(n / 6)));
  if (!n) return "";
  const at = old.map((_, i) => { const w = old.slice(Math.max(0, i - size + 1), i + 1); return pct(w.filter((g) => g.winnerBotId === b.id).length, w.length); }).slice(size - 1);
  const top = Math.min(100, Math.ceil((Math.max(...at, 100 / SEATS[b.mode]) + 6) / 20) * 20), x = (i) => i / Math.max(1, at.length - 1) * 100, y = (v) => 100 - v / top * 100, fair = Math.round(100 / SEATS[b.mode]);
  const ticks = []; for (let v = 0; v <= top; v += 20) ticks.push(`<div class="tick" style="bottom:${v / top * 100}%"><span>${v}%</span></div>`);
  form.after = () => {
    const a = page.querySelector(".formc .area"), c = a.querySelector(".cross");
    a.onpointermove = (e) => { const r = a.getBoundingClientRect(), i = Math.max(0, Math.min(at.length - 1, Math.round((e.clientX - r.left) / r.width * (at.length - 1)))); c.style.left = `${x(i)}%`; c.style.setProperty("--y", `${y(at[i])}%`); c.firstChild.textContent = `${at[i]}% won, ${when(old[i + size - 1].completedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`; c.classList.add("on"); };
    a.onpointerleave = () => c.classList.remove("on");
  };
  const shown = old.slice(-120);
  return `<section class="pan box"><h2>Win rate over time</h2><p class="dimt">${n < 20 ? "Every match so far. A trend line appears here after 20." : `Rolling ${size}-match average across the last ${num(n)} games.`}</p>
    <div class="formc"><div class="area" ${n < 20 ? "hidden" : ""}>${ticks.join("")}<div class="even" style="bottom:${fair / top * 100}%"><span>Even share, ${fair}%</span></div><svg class="draw" viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Win rate moving from ${at[0]}% to ${at[at.length - 1]}%"><path class="line" d="M${at.map((v, i) => `${x(i).toFixed(2)} ${y(v).toFixed(2)}`).join("L")}"/></svg><div class="cross"><span></span></div></div>
    <div class="ticks">${shown.map((g) => `<a class="${g.winnerBotId === b.id ? "w" : ""}" href="${gameUrl(g.id)}" data-watch="${esc(g.id)}" tabindex="-1" aria-hidden="true"${cut(g) ? ' style="opacity:.45"' : ""}></a>`).join("")}</div><div class="ends"><span>Last ${shown.length} games · Tall bars mark wins${shown.some(cut) ? ", faded ones were abandoned" : ""}</span><span style="flex:none">Newest</span></div></div></section>`;
}

/* Trading with other bots in 3- and 4-player games, beside the whole ladder's */
const TRADING = [
  ["Offers a turn", "On its own turns", (t) => t.offers / t.turns, 1],
  ["Counter-offers", "For each opponent's turn", (t) => t.counters / t.otherTurns, 2],
  ["Its offers taken", "Became a trade, counter-offers too", (t) => (t.offersTaken + t.countersTaken) / (t.offers + t.counters), "%"],
  ["Offers it accepts", "Of those others make", (t) => t.accepted / t.seen, "%"],
  ["Trades a match", "With other bots", (t) => t.trades / t.games, 1],
];
function trading(b, all) {
  if (!b.trading?.games) return "";
  const every = {};
  for (const x of all.values()) if (x.mode === b.mode && x.trading) for (const k in x.trading) every[k] = (every[k] || 0) + x.trading[k];
  const show = (v, as) => (!Number.isFinite(v) ? "–" : as === "%" ? `${v > 0 && v < .1 ? (v * 100).toFixed(1) : Math.round(v * 100)}%` : v.toFixed(as));
  return `<section class="pan box" id="trading"><h2>Trading</h2><p class="dimt">${plural(b.trading.games, "match").replace("matchs", "matches")} since December 31, 2026, when <a href="/guide#offer-limit"><u>offers were limited</u></a>.</p>
    <dl class="facts" style="margin-top:24px">${TRADING.map(([l, what, of, as]) => `<div><dt>${l}</dt><dd>${show(of(b.trading), as)}<small>${what}. All bots: ${show(of(every), as)}</small></dd></div>`).join("")}</dl></section>`;
}

/* Rivals */
let rivals = [], order = "games";
const share = (r) => (r.wins + 3) / (r.wins + r.losses + 6);
const score = (b, r) => (b.mode === "1v1" ? `Won ${r.wins} of ${r.games}.` : `${plural(r.games, "match")} shared · ${r.wins} wins vs. ${r.losses}`).replace("matchs", "matches");
function rivalry(b, all) {
  const named = rivals.filter((r) => all.has(r.id)), fair = named.filter((r) => r.wins + r.losses >= 5), by = [...fair].sort((x, y) => share(x) - share(y)), most = [...named].sort((x, y) => y.games - x.games)[0];
  if (!named.length) return "";
  const bad = by[0], good = by[by.length - 1];
  const box = (l, r, p) => (r ? `<div><h3 class="lab">${l}</h3><a href="${botUrl(r.id)}">${esc(all.get(r.id).name)}</a><p>${p}</p></div>` : "");
  return `<section class="pan box"><h2>Opponents</h2><div class="tops">${bad ? box(bad.losses > bad.wins ? "Arch-nemesis" : "Closest rival", bad, score(b, bad)) : ""}${by.length > 1 && good.wins > good.losses ? box("Favourite opponent", good, score(b, good)) : ""}${most && most !== bad && (most !== good || by.length < 2) || by.length < 2 ? box("Most played", most === bad ? null : most, score(b, most)) : ""}</div>
    <div class="scroll wide" tabindex="0" role="group" aria-label="Opponents; scroll sideways for more columns"><table><thead><tr class="lab"><th>Opponent</th><th><button data-o="rating" aria-pressed="false">Rating</button></th><th><button data-o="games" aria-pressed="true">${b.mode === "1v1" ? "Matches" : "Together"}</button></th><th><button data-o="share" aria-pressed="false">${b.mode === "1v1" ? "W–L" : "Wins¹"}</button></th><th></th></tr></thead><tbody id="riv"></tbody></table></div><button class="more" id="allr" hidden></button>${b.mode === "1v1" ? "" : '<p class="note">¹ Wins in shared games, listed as this bot’s wins followed by its opponent’s.</p>'}</section>`;
}
let every = false;
function rivalRows(b, all) {
  const key = { games: (r) => r.games, share, rating: (r) => all.get(r.id).rating }[order], rs = rivals.filter((r) => all.has(r.id)).sort((x, y) => key(y) - key(x));
  $("riv").innerHTML = rs.slice(0, every ? 999 : 10).map((r) => `<tr><td><a href="${botUrl(r.id)}">${esc(all.get(r.id).name)}</a></td><td>${num(all.get(r.id).rating)}</td><td>${num(r.games)}</td><td><div class="split"><span>${r.wins}–${r.losses}</span><div style="--w:${r.wins || .01};--l:${r.losses || .01}"><i></i><i></i></div></div></td><td><button class="watch" data-vs="${esc(r.id)}" aria-label="Compare with ${esc(all.get(r.id).name)}">Compare ${chev}</button></td></tr>`).join("");
  $("allr").hidden = every || rs.length <= 10; $("allr").innerHTML = `Show all ${rs.length} opponents ${chev}`;
}

/* Head to head */
function versus(b, all, gs, other) {
  const o = all.get(other), r = rivals.find((x) => x.id === other), same = o.mode === b.mode, el = $("versus");
  const chance = same && b.games && o.games ? 1 / (1 + 10 ** ((o.rating - b.rating) / 400)) : null, thin = Math.min(b.games, o.games) < 30;
  const lead = !r ? `<b>${esc(b.name)} and ${esc(o.name)} haven't met yet.</b>` : r.wins === r.losses ? `<b>All square after ${plural(r.games, "match").replace("matchs", "matches")}.</b>` : `<b>${esc(r.wins > r.losses ? b.name : o.name)} leads ${Math.max(r.wins, r.losses)} to ${Math.min(r.wins, r.losses)}</b>${b.mode === "1v1" ? "." : ` in the ${num(r.games)} matches they both played.`}`;
  const guess = !same ? "They play on different ladders, so their ratings can't be compared." : chance === null ? "One of them has no rated matches, so there is nothing to predict from." : `Based on ratings, ${esc(chance >= .5 ? b.name : o.name)} ${b.mode === "1v1" ? "should win about" : "should finish ahead about"} ${Math.round(Math.max(chance, 1 - chance) * 100)}% of the time.${thin ? ` That's rough: ${esc(b.games < o.games ? b.name : o.name)} has only ${plural(Math.min(b.games, o.games), "rated match").replace("matchs", "matches")}.` : ""}`;
  const row = (l, x, y, f = num, max = Math.max(x, y), min = 0) => { const w = (v) => `${Math.max(1, (v - min) / ((max - min) || 1) * 100)}%`; return `<div><span>${f(x)}</span><u><i style="--w:${w(x)}"></i></u></div><p>${l}</p><div><span>${f(y)}</span><u><i style="--w:${w(y)}"></i></u></div>`; };
  const met = gs.filter((g) => g.players.some((p) => p.botId === other)).slice(0, 5);
  el.innerHTML = `<div class="vsh"><div><span class="n" style="--c:var(--a)">${esc(b.name)}</span></div><em>v</em><div class="r"><a class="n" style="--c:var(--b)" href="${botUrl(o.id)}">${esc(o.name)}</a></div></div>
    <p class="verdict">${lead} <span>${guess}</span></p>
    <div class="duel">${same && b.games && o.games ? row("Rating", b.rating, o.rating) : ""}${b.time != null && o.time != null ? row("Turn time", b.time, o.time, (time) => turnTime({ time })) : ""}${row("Win rate", b.wr, o.wr, (v) => `${v}%`, 100)}${row("Matches", b.games, o.games)}${r ? row(b.mode === "1v1" ? "Duel wins" : "Shared wins", r.wins, r.losses) : ""}</div>
    ${met.length ? `<div class="scroll wide" tabindex="0" role="group" aria-label="Latest meetings; scroll sideways for more columns"><table><thead><tr class="lab"><th>Latest meetings</th><th>Length</th><th>Finished</th><th></th></tr></thead><tbody>${met.map((g) => `<tr><td>${cut(g) ? abandoned(g.winnerName) : `${esc(g.winnerName)} won`}</td><td>${num(g.turnNumber)} turns</td><td class="dimt">${ago(g.completedAt)}</td><td><a class="watch" href="${gameUrl(g.id)}" data-watch="${esc(g.id)}">Replay ${chev}</a></td></tr>`).join("")}</tbody></table></div>` : ""}`;
}

/* Playing style, counted from its latest replays. An abandoned game shows how far it got, not how a bot plays */
async function habits(b, gs) {
  const rs = (await Promise.all(gs.filter((g) => !cut(g)).slice(0, 10).map((g) => replayOf(g.id).catch(() => null)))).filter(Boolean), me = [], them = [];
  for (const r of rs) {
    const c = Object.fromEntries(r.turnOrder.map((x) => [x, { road: 0, town: 0, city: 0, dev: 0, knight: 0, trade: 0, bank: 0, first: null }]));
    let turn = 0;
    for (const e of r.events) {
      const p = c[e.player];
      if (e.type === "diceRolled") turn ||= 1;
      if (e.type === "turnEnded") turn = (e.turnNumber || turn) + 1;
      if (!p) continue;
      if (/roadBuilt|setupRoadPlaced|freeRoadPlaced/.test(e.type)) p.road++;
      if (/settlementBuilt|setupSettlementPlaced/.test(e.type)) p.town++;
      if (e.type === "cityBuilt") { p.city++; p.first ??= turn; }
      if (e.type === "devCardBought") p.dev++;
      if (e.type === "knightPlayed") p.knight++;
      if (e.type === "bankTradeExecuted") p.bank++;
      if (e.type === "tradeExecuted") { p.trade++; if (c[e.partner]) c[e.partner].trade++; }
    }
    for (const p of r.players) (p.botId === b.id ? me : them).push(c[p.color]);
  }
  if (!me.length) return "";
  const rows = [["Roads", "road"], ["Settlements", "town"], ["Cities", "city"], ["Development cards", "dev"], ["Knights played", "knight"], ["Trades with players", "trade"], ["Trades with the bank", "bank"], ["Turn of first city", "first"]].map(([l, k]) => {
    const f = (xs) => { const v = xs.map((x) => x[k]).filter((v) => v !== null); return v.length ? avg(v) : null; }, x = f(me), y = f(them);
    if (x === null || y === null || (!x && !y)) return "";
    const at = 50 + Math.max(-1, Math.min(1, y ? x / y - 1 : 1)) * 48;
    return `<div><p>${l}</p><div class="dotl"><u style="left:${Math.min(50, at)}%;width:${Math.abs(at - 50)}%"></u><i style="--x:${at}%"></i></div><p><b>${x.toFixed(1)}</b> against ${y.toFixed(1)}</p></div>`;
  }).join("");
  return `<h2>Playing style</h2><p class="dimt">Last ${me.length} finished games. The centre line marks the opponent average.</p><div class="style"><div class="axis"><p></p><p><span>Less than opponents</span><span>More than opponents</span></p><p></p></div>${rows}</div>`;
}

function matches(b, gs) {
  return `<section class="sec"><h2>Matches</h2><div class="scroll wide" tabindex="0" role="group" aria-label="Matches; scroll sideways for more columns"><table><thead><tr class="lab"><th>Result</th><th>Opponents</th><th>Length</th><th>Finished</th><th></th></tr></thead><tbody>${gs.slice(0, 15).map((g) => { const w = g.winnerBotId === b.id; return `<tr><td><span class="wl ${w ? "w" : ""}">${w ? "Won" : "Lost"}</span></td><td class="opp">${g.players.filter((p) => p.botId !== b.id).map((p) => `<a href="${botUrl(p.botId)}">${esc(p.name)}</a>`).join(", ")}${cut(g) ? `<div class="dimt">${abandoned(g.winnerName)}</div>` : ""}</td><td>${num(g.turnNumber)} turns</td><td class="dimt">${ago(g.completedAt)}</td><td><a class="watch" href="${gameUrl(g.id)}" data-watch="${esc(g.id)}">Replay ${chev}</a></td></tr>`; }).join("")}</tbody></table></div></section>`;
}

(async () => {
  const all = await Bots.all(), b = all.get(id);
  if (!b) { setPage({ title: "Bot not found", index: false }); page.innerHTML = '<section class="top-b"><div><h1>No such bot</h1><p class="about">This link doesn\'t match any bot on the ladder. <a href="/leaderboard/1v1"><u>See the rankings</u></a></p></div></section>'; return; }
  setPage({ title: `${b.name} (${LADDER[b.mode]} bot)`, description: b.about || `${b.name}'s rating, record and recent games on the OpenHex ${LADDER[b.mode]} bot ladder.` });
  page.style.setProperty("--k", `var(${HUE[b.mode]})`);
  page.innerHTML = head(b) + (b.games ? '<p class="none" id="wait">Loading its matches…</p>' : `<p class="about" style="margin-bottom:30px">Registered ${ago(b.joined)} and hasn't played a match yet.</p>`);
  const [rv, gs] = b.games ? await Promise.all([rivalsOf(b), gamesOf(b.id, 300)]) : [[], []];
  rivals = rv;
  $("wait")?.remove();
  const peers = [...all.values()].filter((x) => x.id !== b.id && x.mode === b.mode), met = peers.filter((x) => rivals.some((r) => r.id === x.id)).sort((x, y) => rivals.find((r) => r.id === y.id).games - rivals.find((r) => r.id === x.id).games), rest = peers.filter((x) => !x.retired && !met.includes(x) && x.games > 0).sort((x, y) => (x.rank || 999) - (y.rank || 999) || y.rating - x.rating);
  const opts = (l, xs) => (xs.length ? `<optgroup label="${l}">${xs.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join("")}</optgroup>` : "");
  page.insertAdjacentHTML("beforeend", (b.games ? facts(b, gs) + form(b, gs) + trading(b, all) + rivalry(b, all) : "")
    + (met.length + rest.length ? `<section class="pan box vs" id="h2h"><div class="pickr"><h2>Head to head</h2><label>Against <select id="opp">${opts("Has played", met)}${opts("Same ladder", rest)}</select></label></div><div id="versus" style="margin-top:24px"></div></section>` : "")
    + (gs.length ? `<section class="pan box" id="habits"><h2>Playing style</h2><p class="dimt">Reading its latest replays…</p></section>${matches(b, gs)}` : ""));
  form.after?.();
  if ($("riv")) {
    rivalRows(b, all);
    page.querySelectorAll("[data-o]").forEach((x) => { x.onclick = () => { order = x.dataset.o; page.querySelectorAll("[data-o]").forEach((y) => y.setAttribute("aria-pressed", y === x)); rivalRows(b, all); }; });
    $("allr").onclick = () => { every = true; rivalRows(b, all); };
  }
  if ($("opp")) {
    const show = (o, push) => { $("opp").value = o; versus(b, all, gs, o); if (push) { params.set("vs", o); history.replaceState(null, "", `?${params}`); } };
    const asked = params.get("vs");
    show([...met, ...rest].some((x) => x.id === asked) ? asked : (met[0] || rest[0]).id);
    $("opp").onchange = () => show($("opp").value, true);
    page.addEventListener("click", (e) => { const x = e.target.closest("[data-vs]"); if (x) { show(x.dataset.vs, true); $("h2h").scrollIntoView({ behavior: REDUCED ? "auto" : "smooth", block: "start" }); } });
    if (asked) $("h2h").scrollIntoView({ block: "start" });
  }
  if ($("habits")) {
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); habits(b, gs).then((h) => { if (h) $("habits").innerHTML = h; else $("habits").remove(); }, broke($("habits"))); } }, { rootMargin: "500px" });
    io.observe($("habits"));
  }
})().catch(broke(page));
