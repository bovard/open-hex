/* A match, taken apart: everything here is counted from the match's own moves */
const ODDS = [0, 0, 1, 2, 3, 4, 5, 6, 5, 4, 3, 2, 1]; // ways in 36 to roll each total
const TOTALS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const one = (n) => (Math.round(n * 10) / 10).toLocaleString("en-US");
const tint = (c) => (c === "white" ? "var(--white)" : pcol(c));
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const count = (res) => sum(Object.values(res || {}));
const whois = (info, c) => `<span class="who" style="--c:${tint(c)}">${esc(info.names[c].name)}</span>`;

function analyse(info, events) {
  const s = newState(info.order, info.board);
  const tiles = info.board.tiles.map((t) => ({ t, at: hexXY(t.location), key: vkey(t.location), res: TERRAIN[t.terrain], paid: 0, blocked: 0, by: {} }));
  const P = Object.fromEntries(info.order.map((c) => [c, {
    rolls: Array(13).fill(0), got: Object.fromEntries(RES.map((r) => [r, 0])), fair: 0, blocked: 0, stole: 0, robbed: 0, thrown: 0, mono: 0,
    offers: 0, bank: 0, gave: 0, took: 0, road: 0, town: 0, city: 0, dev: 0, knight: 0, played: 0,
  }]));
  const out = { s, tiles, P, rolls: [], series: [], turns: [], moments: [], changes: 0, deals: 0 };
  const beside = new Map();
  const touch = (b) => {
    if (!beside.has(b.at)) { const [x, y] = vertXY(b.v); beside.set(b.at, tiles.filter(({ at }) => Math.hypot(x - at[0], y - at[1]) < S * 1.1)); }
    return beside.get(b.at);
  };
  const scores = () => s.order.map((c) => s.players[c].vp + s.players[c].hiddenVp);
  let leader = null, rolled = false, city = false;
  events.forEach((e, i) => {
    const p = P[e.player], road = s.order.find((c) => s.players[c].longestRoad), army = s.order.find((c) => s.players[c].largestArmy), rob = s.robber && vkey(s.robber);
    if (e.type === "diceRolled") {
      const total = e.die1 + e.die2;
      rolled = true; p.rolls[total]++;
      out.rolls.push({ i, total, c: e.player });
      for (const b of s.buildings) for (const t of touch(b)) {
        if (!t.res || !t.t.number) continue;
        const n = b.city ? 2 : 1;
        if (t.key !== rob) P[b.player].fair += n * ODDS[t.t.number] / 36;
        else if (t.t.number === total) { P[b.player].blocked += n; t.blocked += n; }
      }
    }
    if (e.type === "resourcesProduced") {
      const due = {};
      for (const [c, r] of Object.entries(e.production || {})) { due[c] = { ...r }; for (const [k, n] of Object.entries(r)) if (P[c] && k in P[c].got) P[c].got[k] += n; }
      for (const b of s.buildings) for (const t of touch(b)) {
        if (t.t.number !== e.diceTotal || !t.res || t.key === rob) continue;
        const n = Math.min(b.city ? 2 : 1, due[b.player]?.[t.res] || 0);
        if (n) { due[b.player][t.res] -= n; t.paid += n; t.by[b.player] = (t.by[b.player] || 0) + n; }
      }
    }
    if (/roadBuilt|setupRoadPlaced|freeRoadPlaced/.test(e.type)) p.road++;
    if (/settlementBuilt|setupSettlementPlaced/.test(e.type)) p.town++;
    if (e.type === "cityBuilt") p.city++;
    if (e.type === "devCardBought") p.dev++;
    if (e.type === "knightPlayed") p.knight++;
    if (/roadBuildingPlayed|yearOfPlentyPlayed|monopolyPlayed/.test(e.type)) p.played++;
    if (e.type === "monopolyPlayed") p.mono += count(e.collected);
    if (e.type === "resourceStolen") { p.stole++; if (P[e.target]) P[e.target].robbed++; }
    if (e.type === "resourcesDiscarded") p.thrown += count(e.resources);
    if (e.type === "tradeProposed") p.offers++;
    if (e.type === "bankTradeExecuted") { p.bank++; p.gave += count(e.offering); p.took += count(e.requesting); }
    if (e.type === "tradeExecuted") out.deals++;
    applyEvent(s, e);
    const now = scores(), top = Math.max(...now), first = now.filter((v) => v === top).length === 1 ? s.order[now.indexOf(top)] : null;
    out.series.push(now); out.turns.push(s.turn);
    // What turned the match
    const took = rolled && first && first !== leader;
    if (took && leader) out.changes++;
    if (first) leader = first;
    const say = (c, text, note = "") => out.moments.push({ i, turn: s.turn, html: `${whois(info, c)} ${text}`, note });
    const score = took ? `In front ${top} to ${Math.max(...now.filter((v, k) => s.order[k] !== first))}` : "";
    const award = (name, had) => say(e.player, had && had !== e.player ? `takes <b>${name}</b> from ${whois(info, had)}` : `claims <b>${name}</b>`, score || "2 points");
    const BY = { cityBuilt: "builds a <b>city</b>", settlementBuilt: "builds a <b>settlement</b>", devCardBought: "buys a <b>victory point</b> card" };
    if (e.type === "gameWon") say(e.player, "<b>wins the match</b>", `${top} points`);
    else if (e.type === "longestRoadAwarded" && e.player) award("longest road", road);
    else if (e.type === "largestArmyAwarded" && e.player) award("largest army", army);
    else if (took) say(first, (first === e.player && BY[e.type]) || "moves in front", score);
    else if (e.type === "monopolyPlayed" && count(e.collected) > 2) say(e.player, `takes <b>${count(e.collected)} ${esc(e.resource)}</b> with monopoly`);
    else if (e.type === "cityBuilt" && !city) say(e.player, "builds the <b>first city</b>");
    else if (e.type === "resourcesDiscarded" && count(e.resources) >= 6) say(e.player, `throws away <b>${count(e.resources)} cards</b> to a 7`);
    if (e.type === "cityBuilt") city = true;
  });
  for (const c of s.order) P[c].dice = count(P[c].got);
  return out;
}

const tally = (rolls) => { const by = Array(13).fill(0); for (const r of rolls) by[r.total]++; return by; };
const diff = (n) => { const v = Math.round(n); return v === 0 ? "as expected" : `${Math.abs(v)} ${v > 0 ? "more" : "fewer"} than expected`; };

function topOf(info, a) {
  const win = a.s.winner, end = a.series.at(-1), ranked = [...info.order].sort((x, y) => end[info.order.indexOf(y)] - end[info.order.indexOf(x)]), given = info.order.find((c) => info.winner && info.names[c].botId === info.winner);
  const list = (cs) => cs.map((c) => `<a href="${botUrl(info.names[c].botId)}">${esc(info.names[c].name)}</a>`).join(", ");
  setPage({ title: win ? `${info.names[win].name} wins` : info.order.map((c) => info.names[c].name).join(" v "), index: false });
  $("head").innerHTML = `<p class="lab">${NAME[info.mode] || esc(info.mode)}${info.live && !win ? ", live now" : info.completedAt ? `, ${when(info.completedAt).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}` : ""}</p>
    <h1>${win ? `${esc(info.names[win].name)} wins` : info.aborted ? "Match abandoned" : "Match in progress"}</h1><p class="sub">${win ? `Beat ${list(ranked.filter((c) => c !== win))} in ${plural(a.s.turn, "turn")}.` : `${list(info.order)}${info.aborted ? `. Stopped ${a.s.turn ? `on turn ${a.s.turn}` : "before the first turn"}${given ? `, and the win was awarded to ${list([given])}` : ""}.` : ""}`}</p>${info.live ? "" : `<a class="more" href="/api/games/${encodeURIComponent(info.id)}/replay" download="${esc(info.id)}.json">Download replay JSON</a>`}`;
}

function facts(info, a) {
  const luck = info.order.map((c) => [c, a.P[c].dice - a.P[c].fair]).sort((x, y) => y[1] - x[1])[0], by = tally(a.rolls), most = by.indexOf(Math.max(...by));
  const think = sum(Object.values(info.think || {}).map((t) => t.totalMs || 0)), box = (l, v, s) => `<div><dt>${l}</dt><dd>${v}<small>${s}</small></dd></div>`;
  return `<dl class="facts">${box("Length", a.s.turn, a.s.turn === 1 ? "turn" : "turns")}${box("Lead changed", a.changes, a.changes === 1 ? "time" : "times")}
    ${a.rolls.length ? box("Most common roll", most, `came up ${plural(by[most], "time")}`) : box("Most common roll", "–", "no rolls yet")}
    ${luck[1] >= .5 ? box("Luckiest with the dice", `+${Math.round(luck[1])}`, `${Math.round(luck[1]) === 1 ? "card" : "cards"}, ${esc(info.names[luck[0]].name)}`) : box("Luckiest with the dice", "Nobody", "no one beat the odds")}
    ${a.deals || !think ? box("Deals between bots", a.deals, `from ${plural(sum(info.order.map((c) => a.P[c].offers)), "offer")}`) : box("Thinking time", `${one(think / 1000)}s`, "all bots together")}</dl>`;
}

/* Points over time */
const TALL = 300, GAP = 22;
function points(info, a) {
  const n = Math.max(1, a.series.length - 1), end = a.series.at(-1), top = Math.max(info.goal, ...end), y = (v) => 100 - v / top * 100, order = info.order;
  const lines = order.map((c, k) => {
    let last = a.series[0][k], d = `M0 ${y(last)}`;
    a.series.forEach((s, i) => { if (s[k] !== last) { last = s[k]; d += `H${(i / n * 100).toFixed(2)}V${y(last).toFixed(2)}`; } });
    // Bots on the same score run side by side, not on top of each other
    return `<path d="${d}H100" style="stroke:${tint(c)};translate:0 ${(k - (order.length - 1) / 2) * .6}px"/>`;
  }).join("");
  const tags = order.map((c, k) => ({ c, v: end[k], y: y(end[k]) / 100 * TALL })).sort((p, q) => p.y - q.y);
  tags.forEach((t, i) => { if (i) t.y = Math.max(t.y, tags[i - 1].y + GAP); });
  for (let i = tags.length - 1, floor = TALL; i >= 0; i--, floor -= GAP) tags[i].y = Math.min(tags[i].y, floor);
  let grid = "", marks = "";
  for (let v = 0; v <= top; v += top > 12 ? 5 : 2) grid += `<div class="tick" style="bottom:${v / top * 100}%"><span>${v}</span></div>`;
  const last = a.turns.at(-1) || 0, step = [5, 10, 20, 25, 50, 100].find((x) => last / x <= 8) || 200;
  for (let t = step; t <= last; t += step) marks += `<span style="left:${a.turns.findIndex((x) => x >= t) / n * 100}%">${t === step ? "Turn " : ""}${t}</span>`;
  return `<section class="st" id="points"><h2>How the lead changed</h2><p class="dimt">Points through the match. First to ${Number(info.goal)} wins. Click anywhere to watch that moment.</p>
    <div class="legend">${order.map((c) => whois(info, c)).join("")}</div>
    <div class="steps"><div class="plot2" id="plot">${grid}<svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="${esc(order.map((c, k) => `${info.names[c].name} ${end[k]} points`).join(", "))}">${lines}</svg><i class="vline"></i><div class="peek"></div></div>
    <div class="ends-n">${tags.map((t) => `<span style="top:${t.y}px"><b>${t.v}</b> ${whois(info, t.c)}</span>`).join("")}</div><div class="xs">${marks}</div></div></section>`;
}

/* Dice */
let whose = "all";
function dice(info, a) {
  const pick = whose === "all" ? a.rolls : a.rolls.filter((r) => r.c === whose), total = pick.length, by = tally(pick), fair = (t) => total * ODDS[t] / 36, max = Math.max(1, ...by, fair(7)) * 1.12;
  const off = [...TOTALS].sort((x, y) => by[y] - fair(y) - by[x] + fair(x)), about = (t) => `${plural(by[t], "time")}, about ${Math.round(fair(t))} expected`;
  return `<h2>Dice</h2><p class="dimt">${total < 8 ? "Too few rolls to say much yet." : `<b>${off[0]}</b> ran hot: ${about(off[0])}. <b>${off.at(-1)}</b> ran cold: ${about(off.at(-1))}.`}</p>
    <div class="seg" role="group" aria-label="Whose rolls"><button data-who="all" aria-pressed="${whose === "all"}">Everyone</button>${info.order.map((c) => `<button data-who="${c}" aria-pressed="${whose === c}">${whois(info, c)}</button>`).join("")}</div>
    <div class="dice" role="img" aria-label="${TOTALS.map((t) => `${t}: ${plural(by[t], "time")}`).join(", ")}">${TOTALS.map((t) => `<div class="dc" data-t="${t}" data-n="${by[t]}" data-f="${one(fair(t))}"><div class="well"><b style="bottom:calc(${(fair(t) > by[t] && fair(t) - by[t] < max * .11 ? fair(t) : by[t]) / max * 100}% + 4px)">${by[t]}</b><i style="height:${by[t] / max * 100}%"></i><u style="bottom:${fair(t) / max * 100}%"></u></div><span>${t}</span></div>`).join("")}</div>
    <p class="key"><u></u>What fair dice would give over ${plural(total, "roll")}</p>
    <details><summary>Every roll in order</summary><div class="rolls">${pick.map((r) => `<button data-go="${r.i}" style="--c:${tint(r.c)}" aria-label="${esc(info.names[r.c].name)} rolled ${r.total}, turn ${a.turns[r.i]}">${r.total}</button>`).join("")}</div></details>`;
}

/* Luck: cards the dice paid, against what each bot's places on the board were worth */
function fortune(info, a) {
  const max = Math.max(1, ...info.order.flatMap((c) => [a.P[c].dice, a.P[c].fair])), d = (c) => a.P[c].dice - a.P[c].fair, by = [...info.order].sort((x, y) => d(y) - d(x)), name = (c) => `<b>${esc(info.names[c].name)}</b>`;
  const line = Math.abs(d(by[0]) - d(by.at(-1))) < 2 ? "The dice treated everyone about the same." : `The dice were kindest to ${name(by[0])} and hardest on ${name(by.at(-1))}.`;
  return `<h2>Luck</h2><p class="dimt">${line}</p><div class="lucks">${info.order.map((c) => `<div data-luck="${c}"><p>${whois(info, c)}<span>${diff(d(c))}</span></p><div class="lk"><i style="width:${a.P[c].dice / max * 100}%;background:${tint(c)}"></i><u style="left:${a.P[c].fair / max * 100}%"></u><b style="left:${Math.max(a.P[c].dice, a.P[c].fair) / max * 100}%">${a.P[c].dice}</b></div></div>`).join("")}</div>
    <p class="key"><u></u>Cards expected from where each bot had built and where the robber stood</p>`;
}

/* The land: what each tile paid */
function land(info, a) {
  const max = Math.max(1, ...a.tiles.map((t) => t.paid)), best = [...a.tiles].sort((x, y) => y.paid - x.paid)[0], rob = a.tiles.filter((t) => t.res).sort((x, y) => y.blocked - x.blocked)[0], name = (t) => `<b>${t.res} on ${t.t.number}</b>`;
  return `<h2>The board</h2><p class="dimt">${best.paid ? `The best tile was ${name(best)}, paying ${plural(best.paid, "card")}.` : "No tile has paid out yet."}${rob?.blocked ? ` The robber hurt most on ${name(rob)}, blocking ${plural(rob.blocked, "card")}.` : ""}</p>
    <svg class="land" viewBox="-236 -222 472 446" role="img" aria-label="Cards paid by each tile">${a.tiles.map((t, i) => `<g class="tl land-${t.res || "desert"}" data-tile="${i}"><path d="${cutHex(t.at[0], t.at[1], S - 2, i + 1)}" style="fill:color-mix(in srgb,var(--f) ${t.res ? Math.round(18 + t.paid / max * 82) : 12}%,var(--deep))"/>${t.res ? `<text x="${t.at[0]}" y="${t.at[1] + 8}" class="${t.paid / max > .45 ? "on" : ""}">${t.paid}</text>` : ""}</g>`).join("")}
      <g class="map-roads" pointer-events="none">${mapRoads(a.s.roads)}</g>
      ${a.s.buildings.map((b) => `<g transform="translate(${vertXY(b.v)}) scale(.9)" pointer-events="none">${building(b.city, b.player)}</g>`).join("")}</svg><p class="note">Numbers are cards paid out. Stronger colour means more.</p>`;
}

/* Bot by bot */
function compare(info, a) {
  const P = info.order.map((c) => a.P[c]), end = a.series.at(-1), think = info.order.map((c) => info.think?.[info.names[c].botId]), parts = match.partsOf(a.s), has = (k, kind) => parts[k].filter((x) => x[1] === kind).length;
  // best: 1 the most is good, -1 the least is good, 0 neither
  const row = (l, f, best = 1, show = num) => {
    const v = P.map(f), known = v.filter((x) => x != null), m = best > 0 ? Math.max(...known) : Math.min(...known), lone = known.length > 1 && known.filter((y) => y === m).length === 1;
    return known.some(Boolean) ? `<tr><th scope="row">${l}</th>${v.map((x) => `<td class="${best && lone && x === m ? "best" : ""}">${x == null ? "–" : show(x)}</td>`).join("")}</tr>` : "";
  };
  const group = (t, ...rows) => (rows.join("") ? `<tbody><tr class="gr"><th colspan="${P.length + 1}" scope="colgroup">${t}</th></tr>${rows.join("")}</tbody>` : "");
  return `<section class="st" id="bots"><h2>Bot by bot</h2><p class="dimt">Bright marks the best in a row.</p><div class="scroll" tabindex="0"><table class="cmp"><thead><tr><td></td>${info.order.map((c) => `<th scope="col"><a href="${botUrl(info.names[c].botId)}">${whois(info, c)}</a></th>`).join("")}</tr></thead>
    ${group("Points", row("Final score", (p, k) => end[k]), row("Settlements on the board", (p, k) => has(k, "settlement"), 0), row("Cities on the board", (p, k) => has(k, "city")), row("Longest stretch of road", (p, k) => a.s.players[info.order[k]].road), row("Knights played", (p) => p.knight), row("Victory point cards", (p, k) => has(k, "card")))}
    ${group("Cards from the dice", ...RES.map((r) => row(`${small(r)} <span class="cap1">${r}</span>`, (p) => p.got[r])), row("All cards", (p) => p.dice), row("Expected", (p) => Math.round(p.fair), 0))}
    ${group("Robber", row("Cards stolen", (p) => p.stole), row("Cards lost to thieves", (p) => p.robbed, -1), row("Cards the robber blocked", (p) => p.blocked, -1), row("Cards thrown away on a 7", (p) => p.thrown, -1), row("Sevens rolled", (p) => p.rolls[7], 0))}
    ${group("Trading with the bank", row("Trades", (p) => p.bank, 0), row("Cards paid per card", (p) => (p.took ? p.gave / p.took : null), -1, one))}
    ${group("Building", row("Roads built", (p) => p.road, 0), row("Settlements built", (p) => p.town), row("Cities built", (p) => p.city), row("Development cards bought", (p) => p.dev, 0), row("Other special cards played", (p) => p.played, 0), row("Cards taken by monopoly", (p) => p.mono))}
    ${think.some(Boolean) ? group("Thinking time", row("Average move", (p, k) => (think[k]?.count ? think[k].totalMs / think[k].count : null), -1, (v) => `${num(Math.round(v))} ms`), row("Longest move", (p, k) => think[k]?.maxMs ?? null, -1, (v) => `${num(Math.round(v))} ms`), row("Whole match", (p, k) => think[k]?.totalMs ?? null, -1, (v) => `${one(v / 1000)} s`)) : ""}</table></div></section>`;
}

const moments = (a) => (a.moments.length ? `<section class="st" id="moments"><h2>Turning points</h2><ol class="moms">${a.moments.map((m) => `<li><button data-go="${m.i}"><span class="tn">Turn ${m.turn}</span><span>${m.html}</span><span class="nt">${m.note}</span><span class="go">Watch ${chev}</span></button></li>`).join("")}</ol></section>` : "");

function everyMove(info, events, a) {
  const name = (c) => whois(info, c);
  let html = "", turn = -1;
  events.forEach((e, i) => {
    const says = tell(e, name);
    if (!says) return;
    // A knight can come before the roll, so a turn starts at its first move
    if (a.turns[i] !== turn) { turn = a.turns[i]; html += `<li class="t">${turnName(turn)}</li>`; }
    html += `<li><button data-go="${i}">${says}</button></li>`;
  });
  return html;
}

/* Actions the server turned down: the first place to look when a bot misbehaves */
function refused() {
  const bad = draw.refused || [], type = (j) => { try { return JSON.parse(j).type; } catch { return ""; } };
  return bad.length ? `<section class="st" id="refused"><h2>Rejected actions</h2><p class="dimt">${plural(bad.length, "action")} the server turned down, with the reason it gave.</p><div class="scroll" tabindex="0"><table><thead><tr class="lab"><th>Bot</th><th>Action</th><th>Reason</th></tr></thead><tbody>${bad.map((l) => `<tr><td>${esc(l.botName)}</td><td><code>${esc(type(l.actionJson) || "?")}</code></td><td>${esc(l.error)}</td></tr>`).join("")}</tbody></table></div></section>` : "";
}

/* Put it on the page, and keep a live match up to date */
let study = null, seen = 0;
const about = () => ({ ...match.info, names: match.names, think: draw.think });
function draw() {
  const info = about(), events = match.events, el = $("study");
  if (!events.length) return;
  const a = study = Object.assign(analyse(info, events), { id: info.id }), open = el.querySelector("#dice-s details")?.open, down = el.querySelector(".moves")?.scrollTop || 0, more = el.querySelector("#trading details")?.open;
  seen = events.length;
  topOf(info, a);
  el.innerHTML = `${facts(info, a)}${points(info, a)}${trading(info, events, a)}<div class="duo"><section class="st" id="dice-s">${dice(info, a)}</section><section class="st" id="luck">${fortune(info, a)}</section></div>
    ${moments(a)}${compare(info, a)}<div class="duo"><section class="st" id="land">${land(info, a)}</section><section class="st" id="moves"><h2>Every move</h2><p class="dimt">Click a move to watch it.</p><ol class="moves" tabindex="0" aria-label="Every move">${everyMove(info, events, a)}</ol></section></div>${refused()}`;
  if (open) el.querySelector("#dice-s details").open = true;
  if (more) el.querySelector("#trading details")?.setAttribute("open", "");
  el.querySelector(".moves").scrollTop = down;
  const plot = $("plot"), peek = plot.querySelector(".peek"), n = a.series.length - 1;
  const at = (e) => { const r = plot.getBoundingClientRect(); return Math.round(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * n); };
  plot.onpointermove = (e) => {
    const i = at(e), k = i / Math.max(1, n);
    plot.style.setProperty("--p", `${k * 100}%`); plot.style.setProperty("--k", `${-k * 100}%`);
    peek.innerHTML = `<b>${turnName(a.turns[i])}</b>${info.order.map((c, x) => [c, a.series[i][x]]).sort((x, y) => y[1] - x[1]).map(([c, v]) => `<p>${whois(info, c)}<b>${v}</b></p>`).join("")}`;
    plot.classList.add("on");
  };
  plot.onpointerleave = () => plot.classList.remove("on");
  plot.onclick = (e) => jump(at(e));
}
function jump(i) {
  hold(); if (Review.on) Review.at(i); else { match.pause(); match.seek(i); }
  $("watch").scrollIntoView({ behavior: REDUCED ? "auto" : "smooth", block: "start" });
}
$("study").addEventListener("click", (e) => {
  const go = e.target.closest("[data-go]"), who = e.target.closest("[data-who]");
  if (go) jump(Number(go.dataset.go));
  if (who) {
    const open = $("dice-s").querySelector("details").open;
    whose = who.dataset.who; $("dice-s").innerHTML = dice(about(), study); $("dice-s").querySelector("details").open = open;
    $("dice-s").querySelector(`[data-who=${whose}]`).focus({ preventScroll: true });
  }
});
hint(".dc", ({ dataset: d }) => {
  const t = Number(d.t), paid = [...new Set(study.tiles.filter((x) => x.t.number === t && x.res).map((x) => x.res))];
  return `<b>${t} came up ${plural(Number(d.n), "time")}</b><p>Fair dice would give about ${d.f}.${t === 7 ? " Nobody collects and the robber moves." : paid.length ? ` Pays ${paid.join(" and ")}.` : ""}</p>`;
});
hint("[data-luck]", ({ dataset: { luck: c } }) => { const p = study.P[c]; return `<b>${esc(match.names[c].name)}</b><p>${plural(p.dice, "card")} from the dice, ${one(p.fair)} expected.${p.blocked ? ` The robber blocked ${p.blocked} more.` : ""}</p>`; });
hint("[data-tile]", ({ dataset: { tile } }) => {
  const t = study.tiles[tile];
  if (!t.res) return "<b>Desert</b><p>Pays nothing</p>";
  return `<b class="cap1">${t.res} on ${t.t.number}</b><p>Paid ${plural(t.paid, "card")}${t.blocked ? `, ${t.blocked} blocked by the robber` : ""}</p>${Object.entries(t.by).map(([c, n]) => `<p>${whois({ names: match.names }, c)} ${n}</p>`).join("")}`;
});
document.addEventListener("match", ({ detail: i }) => {
  const shown = () => match.info === i; // answers for a match that has been replaced are dropped
  draw.think = draw.refused = null; seen = 0;
  if (study?.id !== i.id) { study = null; whose = "all"; $("study").replaceChildren(); }
  db.collection("games").doc(i.id).collection("actionLog").where("success", "==", false).get().then((snap) => {
    if (!shown()) return;
    draw.refused = snap.docs.map((d) => d.data()).sort((x, y) => when(x.createdAt) - when(y.createdAt));
    if (study) draw();
  }).catch(() => {});
  if (!i.live) replayOf(i.id).then((r) => { if (shown()) { draw.think = r.durationStats; draw(); } }).catch(() => { if (shown()) broke($("study"))(); });
});
document.addEventListener("nomatch", ({ detail: e }) => {
  const retried = !!$("retry"), all = '<a href="/games"><u>See recent matches</u></a>';
  $("watch").hidden = true;
  setPage({ title: e.missing ? "Match not found" : "Match not loaded", index: false });
  if (e.missing) { $("head").innerHTML = `<h1>No such match</h1><p class="sub">This link doesn't point to a match. ${all}</p>`; return; }
  $("head").innerHTML = `<h1>Couldn't load this match</h1><p class="sub">The server didn't send it, or the connection dropped. The match itself may be fine. ${all}</p><button class="more" id="retry">Try again</button>`;
  const b = $("retry");
  b.onclick = () => { b.disabled = true; b.textContent = "Trying again…"; $("watch").hidden = false; start(); };
  if (retried) b.focus();
});
setInterval(() => { if (match.info?.live && match.events.length !== seen) draw(); }, 4000);
