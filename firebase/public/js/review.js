/* Review: a finished match, one decision at a time. What the bot held, what it could have done, what it did,
   and every offer it made. It counts and shows; it never says a move was good or bad. */
const DID = {
  start: "placed a starting settlement", startRoad: "placed a starting road", roll: "rolled", robber: "moved the robber", knight: "played a knight", settlement: "built a settlement",
  city: "upgraded to a city", road: "built a road", dev: "bought a development card", monopoly: "played monopoly", yearOfPlenty: "played year of plenty", roadBuilding: "played road building",
  bank: "traded with the bank", talk: "went looking for a trade", end: "ended the turn",
};
const CHOICE = { start: "Place a settlement", startRoad: "Place a road", robber: "Move the robber", settlement: "Build a settlement", city: "Upgrade to a city", road: "Build a road", dev: "Buy a development card", knight: "Play a knight", roadBuilding: "Play road building", yearOfPlenty: "Play year of plenty", monopoly: "Play monopoly", bank: "Trade with the bank" };
const pct = (v) => (v > 0 && v < .01 ? "<1%" : v < 1 && v > .99 ? ">99%" : `${Math.round(v * 100)}%`);
const fan = (res, big = "") => `<span class="fan ${big}">${list(res).map((r) => `<span class="rc land-${r}">${icon(r)}</span>`).join("")}</span>`;
const spoken = (res) => Object.entries(res || {}).filter(([, n]) => n).map(([r, n]) => `${n} ${r}`).join(", ") || "nothing";

const Review = {
  on: false, k: 0, view: null, steps: [], odds: null, tab: "move", span: "turn", run: 0, playing: false,

  /* ---- The match, taken apart once ---- */
  load() {
    const m = match, info = m.info;
    this.id = info.id; this.full = m.events.slice(); this.map = mapOf(info.board); this.view = null; this.k = 0;
    this.steps = stepsOf(info, this.full);
    const s = newState(info.order, info.board);
    this.line = []; let i = 0;
    for (const x of this.steps) {
      while (i <= x.to) applyEvent(s, this.full[i++]);
      this.line.push(ODDS_W[info.order.length] && s.turn ? chances(s, this.map, info) : null);
    }
    const first = this.line.findIndex(Boolean), even = info.order.map(() => 1 / info.order.length);
    this.line = this.line.map((v, k) => v || (k < first || first < 0 ? even : this.line[k - 1]));
    this.key = this.moments();
  },
  // The steps after which the chances had moved most, no two in the same turn
  moments() {
    if (!ODDS_W[match.info.order.length]) return [];
    const by = new Map();
    this.steps.forEach((x, k) => {
      if (!k || !x.turn) return;
      const d = this.line[k].map((v, j) => v - this.line[k - 1][j]), j = d.reduce((b, v, q) => (Math.abs(v) > Math.abs(d[b]) ? q : b), 0), was = by.get(x.turn);
      if (!was || Math.abs(d[j]) > Math.abs(was.d)) by.set(x.turn, { k, d: d[j], c: match.info.order[j] });
    });
    return [...by.values()].sort((a, b) => Math.abs(b.d) - Math.abs(a.d)).slice(0, 10).filter((x) => Math.abs(x.d) >= .03).sort((a, b) => a.k - b.k);
  },
  before(k = this.k, events = match.events) {
    const s = newState(match.info.order, match.info.board);
    for (let i = 0; i < this.steps[k].from; i++) applyEvent(s, events[i]);
    return s;
  },

  /* ---- Going somewhere ---- */
  open(k = 0) {
    if (!match.info || match.info.live) return;
    match.pause();
    if (match.seat) match.sit(match.seat);
    if (this.id !== match.info.id) this.load();
    this.on = true; $("watch").classList.add("rv"); this.tabs();
    this.go(k);
    match.drawHands(); match.drawTurn();
  },
  close() {
    this.stop(); this.on = false;
    if (this.view) this.see(null, true);
    $("watch").classList.remove("rv"); this.mark(null); this.tabs();
    history.replaceState(null, "", location.pathname);
    match.seek(match.pos); match.drawHands();
  },
  stop() { this.run++; this.playing = false; match.playing = false; },
  go(k) {
    this.stop();
    this.k = Math.max(0, Math.min(this.steps.length - 1, k));
    match.seek(this.steps[this.k].to);
    this.draw();
  },
  // The next decision, seen as it happens. Pressing again before it is over goes straight on
  async forward(stay = false) {
    if (this.k >= this.steps.length - 1) { this.stop(); this.draw(); return false; }
    if (!stay) { const mid2 = this.moving; this.stop(); if (mid2) match.seek(this.steps[this.k].to); }
    const run = this.run, x = this.steps[++this.k];
    this.moving = true; this.draw(true);
    for (let i = x.from; i <= x.to; i++) {
      const e = match.events[i];
      match.pos = i; applyEvent(match.state, e);
      if (!PACE[e.type]) continue;
      match.playing = true; match.rate = 1;
      await match.show(e);
      if (run !== this.run) return false;
      if (i < x.to && e.type !== "diceRolled") await wait(160);
      if (run !== this.run) return false;
    }
    match.playing = false; this.moving = false;
    match.settle(); this.draw();
    return true;
  },
  // By itself, resting on every decision and stopping where the match turned
  async play() {
    if (this.playing) { this.stop(); this.go(this.k); return; }
    this.stop(); if (this.k >= this.steps.length - 1) this.go(0);
    this.playing = true; this.controls();
    const run = this.run;
    while (run === this.run) {
      if (!await this.forward(true) || run !== this.run) return;
      if (this.key.some((x) => x.k === this.k) || this.k >= this.steps.length - 1) break;
      const x = this.steps[this.k];
      await wait({ roll: 700, end: 700, talk: 2600, start: 1600 }[x.kind] || 1500);
    }
    if (run === this.run) { this.playing = false; this.draw(); }
  },
  act(name) {
    if (!this.on) return false;
    if (name === "prev") this.go(this.k - 1); else if (name === "next") this.forward(); else if (name === "play") this.play(); else return false;
    return true;
  },
  at(i) { this.go(Math.max(0, this.steps.findIndex((x) => x.to >= i))); },
  // Whose eyes: null is everything
  see(c, quiet) {
    this.stop(); this.view = c;
    const m = match, evs = c ? through(this.full, c) : this.full;
    Object.assign(m, { events: [], series: [], parts: [], turns: [], head: newState(m.info.order, m.info.board), state: newState(m.info.order, m.info.board), pos: -1 });
    m.push(evs);
    if (!quiet) this.go(this.k); else m.seek(this.steps[this.k].to);
  },

  /* ---- What it shows ---- */
  tabs() {
    const o = match.info?.order || [];
    $("rv-top").innerHTML = `<div class="seg" role="group" aria-label="Way of watching"><button data-rv="watch" aria-pressed="${!this.on}">Watch</button><button data-rv="review" aria-pressed="${this.on}" ${!match.info || match.info.live ? "disabled title=\"Ready once the match is over\"" : ""}>Review</button></div>
      ${this.on ? `<div class="eyes"><span id="eyes-l">What you see</span><div class="seg" role="group" aria-labelledby="eyes-l"><button data-eye="" aria-pressed="${!this.view}">Everything</button>${o.map((c) => `<button data-eye="${esc(c)}" aria-pressed="${this.view === c}">${whois(match, c)}</button>`).join("")}</div></div>
      <button class="cp" data-rv="copy">${ui("copy")}<span>Copy for AI agent</span></button>` : `<p class="dimt">Review goes through a finished match one decision at a time.</p>`}`;
  },
  draw(busy = false) {
    if (!this.on) return;
    const x = this.steps[this.k];
    if (this.last !== x.kind + x.k) { this.tab = x.kind === "talk" ? "offers" : "move"; this.last = x.kind + x.k; }
    history.replaceState(null, "", `${location.pathname}#step-${this.k + 1}`);
    if (!busy) $("now").innerHTML = `<span>${this.title(x)}</span>`;
    this.panel(busy); this.controls(); this.chart(); this.story(); this.tabs2();
  },
  tabs2() { for (const b of document.querySelectorAll("#rv-top [data-eye]")) b.setAttribute("aria-pressed", (b.dataset.eye || null) === this.view); },
  title(x) {
    const more = match.events.slice(x.from, x.to + 1).map((q) => ({ longestRoadAwarded: "took longest road", largestArmyAwarded: "took largest army", gameWon: "won the match" })[q.player === x.player || q.winner === x.player ? q.type : ""]).filter(Boolean);
    return this.plain(x) + (more.length ? `, ${more.length > 1 ? `${more.slice(0, -1).join(", ")} and ${more.at(-1)}` : `and ${more[0]}`}` : "");
  },
  plain(x) {
    const e = x.first, who = whois(match, x.player);
    if (x.kind === "roll") return `${who} rolled ${Number(e.die1) + Number(e.die2)}`;
    if (x.kind === "bank") return `${who} traded the bank ${spoken(e.offering)} for ${spoken(e.requesting)}`;
    if (x.kind === "talk") { const d = offersOf(this.full, x.from, x.to).filter((o) => o.deal); return `${who} ${d.length ? `made ${plural(d.length, "deal")}` : "asked around and got no deal"}`; }
    if (x.kind === "monopoly") return `${who} played monopoly on ${esc(e.resource)}`;
    if (/robber|knight/.test(x.kind)) { const st = match.events.slice(x.from, x.to + 1).find((q) => q.type === "resourceStolen"); return `${who} ${DID[x.kind]}${st ? `, and stole ${esc(st.resource || "a card")} from ${whois(match, st.target)}` : ""}`; }
    return `${who} ${DID[x.kind]}`;
  },
  panel(busy) {
    const x = this.steps[this.k], el = $("rv-now"), s = this.before(), turn = this.steps.filter((y) => y.turn === x.turn), offers = offersOf(this.full, turn[0].from, this.steps[this.k].to);
    this.offers = offers;
    el.classList.toggle("wide", this.tab === "offers"); $("watch").classList.toggle("off-open", this.tab === "offers");
    el.innerHTML = `<div class="rv-h"><p class="lab">${x.turn ? `Turn ${x.turn}, step ${turn.indexOf(x) + 1} of ${turn.length}` : "Setup"}</p><h2>${this.title(x)}</h2></div>
      ${offers.length || this.span === "match" && this.tab === "offers" ? `<div class="seg rv-t" role="group" aria-label="Panel"><button data-tab="move" aria-pressed="${this.tab === "move"}">Decision</button><button data-tab="offers" aria-pressed="${this.tab === "offers"}">Offers this turn <b>${offers.length}</b></button></div>` : ""}
      <div class="rv-b" tabindex="0" aria-label="${this.tab === "offers" ? "Offers" : "Decision"}">${this.tab === "offers" ? this.market(s, x) : this.decision(s, x)}</div>`;
    this.mark(busy ? null : this.tab === "offers" ? null : this.open3);
  },
  // Cards as they were just before the choice
  hand(p) {
    const out = [...RES.flatMap((r) => Array(p.hand[r] || 0).fill(r)), ...Array(p.unknown).fill("back")], dev = [...Object.entries(p.dev).flatMap(([d, n]) => Array(n).fill(d)), ...Array(p.devUnknown).fill("dev")];
    return `<div class="fan big" role="img" aria-label="${esc(`${out.length} cards: ${spoken(p.hand)}${p.unknown ? `, ${p.unknown} unknown` : ""}. ${dev.length} development cards`)}">${out.map((r) => `<span class="rc land-${r}">${icon(r)}</span>`).join("")}${dev.map((d) => `<span class="rc land-dev" title="${esc(DEV[d] || "Development card")}">${icon(d)}</span>`).join("") || ""}${out.length + dev.length ? "" : '<span class="dimt">No cards</span>'}</div>`;
  },
  // A bot can work out another's choices only from cards it knows. Where the robber or a first settlement may go is on the board for all
  hides(s, x) { const p = s.players[x.player]; return !!this.view && this.view !== x.player && !/^(start|startRoad|robber)$/.test(x.kind) && p.unknown + p.devUnknown > 0; },
  decision(s, x) {
    const c = x.player, p = s.players[c], m = this.map, e = x.first, hidden = this.hides(s, x);
    this.open3 = null;
    let html = "";
    if (x.kind === "roll") {
      const evs = match.events.slice(x.from, x.to + 1), got = evs.find((q) => q.type === "resourcesProduced"), lost = evs.filter((q) => q.type === "resourcesDiscarded"), rows = Object.entries(got?.production || {}).filter(([, r]) => list(r).length);
      return `${rows.map(([w, r]) => `<div class="ln"><span>${whois(match, w)}</span>${fan(r)}</div>`).join("") || (lost.length ? "" : `<p class="dimt">${e.die1 + e.die2 === 7 ? "Nobody had too many cards." : "Nobody collected."}</p>`)}${lost.map((q) => `<div class="ln"><span>${whois(match, q.player)} threw away</span>${fan(q.resources)}</div>`).join("")}${this.swing()}`;
    }
    html += `<h3>In hand before</h3>${this.hand(p)}${this.swing()}`;
    if (hidden) return `${html}<p class="dimt pad">${whois(match, this.view)} can't see what ${whois(match, c)} could do with these cards.</p>`;
    let groups;
    const friendly = match.info.order.length === 2;
    if (x.kind === "start") groups = [{ what: "start", spots: spots(s, m, c, "start") }];
    else if (x.kind === "startRoad") { const b = s.buildings.findLast((q) => q.player === c); groups = [{ what: "startRoad", spots: spots(s, m, c, "road").filter((q) => vkey(q.a) === b.at || vkey(q.b) === b.at) }]; }
    else if (x.kind === "robber") groups = [{ what: "robber", spots: robberSpots(s, m, match.info.board, c, friendly) }];
    else {
      groups = options(s, m, x);
      if (x.kind === "knight") { const g = groups.find((q) => q.what === "knight"); if (g) g.spots = knightSpots(s, m, match.info.board, c, friendly); }
    }
    const done = e.vertex ? vkey(e.vertex) : e.vertices ? ekey(...e.vertices) : e.location ? vkey(e.location) : null, mine = x.kind;
    this.open3 = { groups, done, c, kind: mine };
    const land = (l) => l.map((t) => `<span class="ln-t">${small(t.res)}<b>${t.n}</b></span>`).join("");
    const spotRow = (g) => (q, i) => {
      const did = q.k === done, last = did && g.what === mine;
      const hit = q.hit && Object.entries(q.hit).filter(([, n]) => n).map(([w, n]) => `<span class="who bl" style="--c:${tint(w)}" title="${esc(match.names[w].name)}"><span class="sr">${esc(match.names[w].name)} </span>${w === c ? "itself " : ""}${n * q.pips}</span>`).join("");
      return `<li><button data-spot="${esc(q.k)}" data-of="${g.what}" class="${last ? "did" : ""}">${q.land ? land(q.land) || "No land" : q.res ? `<span class="ln-t">${small(q.res)}<b>${q.n}</b></span>` : "Desert"}<span class="nt">${q.hit ? hit || "nobody" : `${q.pips} in 36${q.port ? `, ${q.port.rate}:1 ${esc(q.port.resource || "any")} port` : ""}`}</span>${last ? "<em>Played</em>" : ""}</button></li>`;
    };
    html += `<h3>${mine === "start" ? `Free corners, most dice rolls first` : /robber|knight/.test(mine) ? "Where the robber could go" : "What it could do"}</h3>`;
    if (/robber|knight/.test(mine)) html += `<p class="nt">Cards each bot would lose there in 36 rolls</p>`;
    html += groups.length ? `<ul class="opts">${groups.map((g) => {
      const l = [...g.spots], rank = (q) => (q.hit ? Object.entries(q.hit).reduce((t, [w, n]) => t + (w === c ? -1 : 1) * n * q.pips, 0) : q.pips || 0), rows = l[0]?.a ? [] : l.sort((a, b) => rank(b) - rank(a)), at = rows.findIndex((q) => q.k === done), few = rows.slice(0, rows.length > 7 ? 6 : 7);
      if (g.what === mine && at >= few.length) few.push(rows[at]);
      const n = l.length, played = g.what === mine;
      return `<li class="${played ? "did" : ""}"><button class="op" data-of="${g.what}">${CHOICE[g.what]}<span class="nt">${g.bank ? g.bank.map((b) => `${b.rate} ${b.r}`).join(" or ") : n ? plural(n, /robber|knight/.test(g.what) ? "tile" : g.what === "road" || g.what === "startRoad" ? "place" : "corner") : ""}</span>${played && at < 0 ? "<em>Played</em>" : ""}</button>${few.length && (played || few.length < 5 || groups.length < 3) ? `<ul class="sp">${few.map(spotRow(g)).join("")}</ul>${played && at >= 0 && rows.length > few.length ? `<p class="nt pad">${place(rows.map(rank), rank(rows[at]))}</p>` : ""}` : ""}</li>`;
    }).join("")}</ul>` : `<p class="dimt">${x.rolled ? "Nothing it could pay for." : "Roll the dice."}</p>`;
    if (mine === "talk") html += `<p class="dimt pad">It asked the others for a trade instead.</p>`;
    if (mine === "end" && groups.length) html += `<p class="dimt pad">It stopped here and kept ${plural(handSize(p), "card")}.</p>`;
    return html;
  },
  swing() {
    if (!ODDS_W[match.info.order.length] || !this.k) return "";
    const a = this.line[this.k - 1], b = this.line[this.k], o = match.info.order;
    return `<h3>Chance of winning</h3><div class="ch">${o.map((c, i) => { const d = Math.round(b[i] * 100) - Math.round(a[i] * 100); return `<div><span>${whois(match, c)}</span><b>${pct(b[i])}</b><span class="nt">${d ? `${d > 0 ? "up" : "down"} ${Math.abs(d)}` : "same"}</span></div>`; }).join("")}</div>`;
  },

  /* Offers, big enough to read */
  market(s, x) {
    const o = match.info.order, all = this.span === "match", src = all ? offersOf(this.full, 0, this.full.length - 1) : this.offers, seen2 = [], by = new Map();
    for (const q of src) {
      const t = this.turnAt(q.i), key = [t, q.by, q.counter != null, JSON.stringify(q.give), JSON.stringify(q.want), q.deal].join();
      if (by.has(key) && !q.deal) { const w = by.get(key); w.n++; Object.assign(w.said, q.said); } else { const w = { ...q, said: { ...q.said }, n: 1, t }; by.set(key, w); seen2.push(w); }
    }
    let turn = null;
    const card = (q) => `${all && q.t !== turn ? (turn = q.t, `<h3 class="mt-t">Turn ${q.t}</h3>`) : ""}<article class="of ${q.deal ? "deal" : ""}"><div class="of-h">${whois(match, q.by)}<span class="nt">${q.counter != null ? "counter-offer" : "offer"}${q.n > 1 ? `, made ${q.n} times` : ""}</span></div>
      <div class="sw"><div><small>Gives</small>${fan(q.give, "big")}</div><i aria-hidden="true">${ui("swap")}</i><div><small>Wants</small>${fan(q.want, "big")}</div></div>
      <div class="of-f">${q.deal ? `<b class="ok">Deal with ${whois(match, q.deal)}</b>` : o.filter((c) => c !== q.by && c in q.said).map((c) => `<span class="${q.said[c] ? "yes" : "no"}">${whois(match, c)} ${q.said[c] ? "said yes" : "said no"}</span>`).join("") || '<span class="nt">No answer</span>'}</div></article>`;
    const deals = src.filter((q) => q.deal).length;
    return `<div class="mk"><p>${plural(src.length, "offer")}, ${deals ? plural(deals, "deal") : "no deal"}</p><div class="seg" role="group" aria-label="Which offers"><button data-span="turn" aria-pressed="${!all}">This turn</button><button data-span="match" aria-pressed="${all}">Whole match</button></div></div>
      ${all ? "" : `<div class="hs">${o.map((c) => `<div>${whois(match, c)}${this.hand(s.players[c]).replace("fan big", "fan")}</div>`).join("")}</div>`}
      <div class="ofs">${seen2.map(card).join("") || '<p class="dimt">No offers.</p>'}</div>`;
  },
  turnAt(i) { return this.steps.find((x) => x.to >= i)?.turn || 0; },

  /* The places it could have gone, lit on the board */
  mark(o, only) {
    match.board.svg?.querySelector(".could")?.remove();
    if (!o) return;
    const g = document.createElementNS(NS, "g"), did = o.done;
    g.setAttribute("class", "could");
    g.innerHTML = o.groups.flatMap((x) => x.spots.map((q) => {
      const on = q.k === did && x.what === o.kind, cls = `${x.what} ${on ? "on" : ""}`, id = `data-sp="${esc(q.k)}" data-of="${x.what}"`;
      if (q.a) { const r = roadAt({ va: q.a, vb: q.b }); return `<path class="cr ${cls}" ${id} d="M${-ROAD / 2} 0H${ROAD / 2}" transform="translate(${r.x} ${r.y}) rotate(${r.turn})"/>`; }
      const [cx, cy] = q.hit ? hexXY(q.at) : vertXY(q.at);
      return `<circle class="cc ${cls}" ${id} cx="${cx}" cy="${cy}" r="${q.hit ? 30 : x.what === "city" ? 21 : on ? 19 : 7}"/>`;
    })).join("");
    match.board.svg.insertBefore(g, match.board.svg.querySelector(".robber"));
  },
  light(of, spot) {
    const g = match.board.svg?.querySelector(".could");
    if (!g) return;
    g.classList.toggle("pick", !!of);
    for (const e of g.children) e.classList.toggle("lit", !!of && e.dataset.of === of && (!spot || e.dataset.sp === spot));
  },

  controls() {
    const x = this.steps[this.k], n = this.steps.length;
    if (!$("rv-ctl").children.length) $("rv-ctl").innerHTML = `<button data-act="prev" aria-label="Previous decision">${ui("prev")}</button><button data-act="next" class="main">Next decision ${ui("next")}</button><button data-act="play"></button><button data-a="sound" hidden></button><span id="rv-pos"></span>`;
    const pl = $("rv-ctl").querySelector("[data-act=play]"), html = this.playing ? `${ui("pause")}<span>Pause</span>` : `${ui("play")}<span>Play to the next big moment</span>`;
    if (pl.dataset.h !== html) { pl.dataset.h = html; pl.innerHTML = html; }
    $("rv-ctl").querySelector("[data-act=prev]").disabled = !this.k; $("rv-ctl").querySelector("[data-act=next]").disabled = this.k >= n - 1;
    $("rv-pos").textContent = `${x.turn ? `Turn ${x.turn}` : "Setup"} · ${this.k + 1} of ${n}`;
  },

  /* Chances through the match. Every point is a decision */
  chart() {
    const el = $("rv-line"), info = match.info, n = this.steps.length - 1, has = !!ODDS_W[info.order.length], X = (k) => k / n * 100;
    if (el.dataset.id !== info.id) {
      el.dataset.id = info.id;
      const goal = info.goal, val = has ? this.line : this.steps.map((x) => match.series[x.to].map((v) => v / goal));
      this.val = val;
      const turns = [], every = Math.max(5, Math.ceil(this.steps.at(-1).turn / 8 / 5) * 5);
      this.steps.forEach((x, k) => { if (x.turn && x.turn % every === 0 && this.steps[k - 1]?.turn !== x.turn) turns.push([k, x.turn]); });
      el.innerHTML = `<div class="rl-h"><h3>${has ? "Chance of winning" : "Points"}</h3><p class="nt">${has ? `How often bots in a similar position went on to win, learned from ${ODDS_W.games} finished matches. It shows when a match turned, not whose fault it was.` : "Out of the points needed to win."}</p></div>
        <div class="rl"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${[0, 50, 100].map((v) => `<path class="g" d="M0 ${100 - v}H100"/>`).join("")}${info.order.map((c, j) => `<path style="stroke:${tint(c)}" d="M${val.map((v, k) => `${X(k).toFixed(2)} ${(100 - v[j] * 100).toFixed(1)}`).join("L")}"/>`).join("")}</svg>
        ${this.key.map((m) => `<button class="mm" data-k="${m.k}" style="left:${X(m.k)}%;top:${100 - val[m.k][info.order.indexOf(m.c)] * 100}%;--c:${tint(m.c)}" aria-label="Turn ${this.steps[m.k].turn}: ${esc(match.names[m.c].name)} ${m.d > 0 ? "up" : "down"} ${Math.round(Math.abs(m.d) * 100)} points"></button>`).join("")}<i class="cur"></i><input type="range" min="0" max="${n}" aria-label="Decision"></div><div class="rl-x">${turns.map(([k, t]) => `<span style="left:${X(k)}%">Turn ${t}</span>`).join("")}</div>`;
      el.querySelector("input").oninput = (e) => this.go(Number(e.target.value));
    }
    el.querySelector(".cur").style.left = `${X(this.k)}%`;
    const r = el.querySelector("input"); r.value = this.k; r.setAttribute("aria-valuetext", `${this.steps[this.k].turn ? `Turn ${this.steps[this.k].turn}` : "Setup"}, ${match.names[this.steps[this.k].player].name} ${DID[this.steps[this.k].kind]}`);
    for (const b of el.querySelectorAll(".mm")) b.classList.toggle("on", Number(b.dataset.k) === this.k);
  },

  /* What became of each bot, in numbers */
  story() {
    const el = $("rv-story"), info = match.info, o = info.order, has = !!ODDS_W[o.length];
    const id = info.id + (this.view || "");
    if (el.dataset.id !== id) {
      el.dataset.id = id;
      const a = analyse({ ...info, names: match.names }, this.full), end = a.series.at(-1), win = a.s.winner, even = 1 / o.length, off = offersOf(this.full, 0, this.full.length - 1);
      const rows = o.map((c, j) => {
        const p = a.P[c], luck = Math.round(p.dice - p.fair), gap = end[o.indexOf(win)] - end[j], out = { c, j, bits: [] };
        if (has) {
          // The last time it still had half an even share
          const k = this.line.findLastIndex((v) => v[j] >= even / 2), top = this.line.reduce((b, v, q) => ((c === win ? v[j] < this.line[b][j] : v[j] > this.line[b][j]) ? q : b), 0);
          if (c !== win && k >= 0 && k < this.steps.length - 1) { let q = k + 1; out.fell = q; }
          out.top = top;
        }
        const drops = has ? this.steps.map((x, k) => ({ k, d: k ? this.line[k][j] - this.line[k - 1][j] : 0 })).filter((x) => x.d <= -.03).sort((x, y) => x.d - y.d).slice(0, 3) : [];
        out.html = `<article class="sy" style="--c:${tint(c)}"><h3>${whois(match, c)}<span class="nt">${c === win ? `won with ${end[j]}` : win ? `lost by ${gap}, ${end[j]} points` : `${end[j]} points`}</span></h3><dl>
          ${has ? `<div><dt>${c === win ? "Lowest chance" : "Best chance"}</dt><dd><button data-k="${out.top}">${pct(this.line[out.top][j])} on turn ${this.steps[out.top].turn || "0"}</button></dd></div>` : ""}
          ${out.fell ? `<div><dt>Slipped for good</dt><dd><button data-k="${out.fell}">Turn ${this.steps[out.fell].turn}</button></dd></div>` : ""}
          <div><dt>Dice</dt><dd>${Math.abs(luck) < 1 ? "As expected" : `${plural(Math.abs(luck), "card")} ${luck > 0 ? "more" : "fewer"} than expected`}</dd></div>
          <div><dt>Robber and sevens</dt><dd>${plural(p.blocked, "card")} blocked, ${p.robbed} stolen, ${p.thrown} thrown away</dd></div>
          <div><dt>Offers</dt><dd>${off.filter((q) => q.by === c).length} made, ${off.filter((q) => q.deal && (q.by === c || q.deal === c)).length} deals</dd></div></dl>
          ${drops.length ? `<p class="lab">Biggest drops</p><ul>${drops.map((x) => `<li><button data-k="${x.k}"><b>down ${Math.round(-x.d * 100)}</b><span>${this.title(this.steps[x.k])}</span><span class="nt">Turn ${this.steps[x.k].turn}</span></button></li>`).join("")}</ul>` : ""}</article>`;
        return out;
      });
      el.innerHTML = `<h2>How it went for each bot</h2><p class="dimt">${has ? "Click anything to see it on the board. A drop can be a choice, the dice, or what somebody else did. Slipped for good is where its chance fell under half of an even share and stayed there." : "Counted from the match's own moves."}</p><div class="sys">${rows.map((r) => r.html).join("")}</div>`;
    }
  },

  /* The position in words and data, for an engine or an AI agent */
  brief() {
    const x = this.steps[this.k], info = match.info, s = this.before(), nm = (c) => match.names[c].name, w = [], evs = match.events, url = `https://openhex.io${gameUrl(info.id)}`, c = x.player, plain3 = (h) => { const t = document.createElement("template"); t.innerHTML = h; return t.content.textContent; };
    const cards = (p) => `${spoken(Object.fromEntries(RES.map((r) => [r, p.hand[r] || 0])))}${p.unknown ? `, ${p.unknown} unknown` : ""}`;
    w.push(`# OpenHex position for analysis`, ``, `Match: ${url}#step-${this.k + 1}`, `Every move as JSON: https://openhex.io/api/games/${info.id}/replay (this decision is at events[${x.from}], positions count from 0)`,
      `Game: ${NAME[info.mode] || info.mode}, first to ${info.goal} points. Seats in order: ${info.order.map((q) => `${nm(q)} (${q})`).join(", ")}`,
      `Seen: ${this.view ? `only what ${nm(this.view)} (${this.view}) could know` : "everything, including cards other bots could not see"}`, ``,
      `## The decision`, `${x.turn ? `Turn ${x.turn}` : "Setup"}. ${nm(c)} (${c}) to decide.${x.rolled && s.dice ? ` Dice this turn: ${s.dice.join(" + ")}.` : ""}`, ``, `| Bot | Points | Cards | Development cards | Knights | Longest run of roads |`, `|---|---|---|---|---|---|`,
      ...info.order.map((q) => { const p = s.players[q]; return `| ${nm(q)} (${q}) | ${p.vp + p.hiddenVp}${p.longestRoad ? ", longest road" : ""}${p.largestArmy ? ", largest army" : ""} | ${cards(p)} | ${Object.entries(p.dev).filter(([, n]) => n).map(([d, n]) => `${n} ${DEV[d]}`).join(", ") || "none"}${p.devUnknown ? `, ${p.devUnknown} hidden` : ""} | ${p.knights} | ${p.road} |`; }), ``);
    if (!this.hides(s, x) && x.kind !== "roll") {
      this.decision(s, x);
      const say = (q) => (q.a ? `edge ${vkey(q.a)} to ${vkey(q.b)}` : q.hit ? `tile ${q.k} (${q.res || "desert"}${q.n ? ` ${q.n}` : ""}; blocks ${Object.entries(q.hit).map(([h, n]) => `${nm(h)} ${n * q.pips}/36`).join(", ") || "nobody"})` : `corner ${q.k} (${q.land.map((t) => `${t.res} ${t.n}`).join(", ")}; ${q.pips}/36${q.port ? `; ${q.port.rate}:1 ${q.port.resource || "any"} port` : ""})`);
      w.push(`## What the rules allowed`, ...(this.open3?.groups.length ? this.open3.groups.map((g) => `- ${CHOICE[g.what]}${g.bank ? `: ${g.bank.map((b) => `${b.rate} ${b.r} for 1`).join("; ")}` : g.spots.length ? `: ${g.spots.map(say).join(" | ")}` : ""}`) : x.rolled ? ["- Nothing it could pay for"] : []), ...(!s.turn || x.kind === "robber" ? [] : x.rolled ? ["- Offer a trade to the other bots", "- End the turn"] : ["- Roll the dice"]), ``);
    }
    w.push(`## What it did`, `${plain3(this.title(x))}`, "```json", ...evs.slice(x.from, x.to + 1).filter((e) => !e.type.startsWith("trade") || x.to - x.from < 12 || e.type === "tradeExecuted").map((e) => JSON.stringify(e)), "```", ``);
    if (this.offers?.length) w.push(`## Offers this turn`, ...this.offers.map((q) => `- ${nm(q.by)} ${q.counter != null ? "counter-offered" : "offered"} ${spoken(q.give)} for ${spoken(q.want)}: ${q.deal ? `deal with ${nm(q.deal)}` : Object.entries(q.said).map(([h, y]) => `${nm(h)} ${y ? "yes" : "no"}`).join(", ") || "no answer"}`), ``);
    if (ODDS_W[info.order.length] && this.k) w.push(`## Chance of winning`, `How often bots in similar positions won. A rough estimate from past matches, not an engine's judgement${this.view ? ", and worked out from all cards" : ""}.`, ...info.order.map((q, j) => `- ${nm(q)}: ${pct(this.line[this.k - 1][j])} before, ${pct(this.line[this.k][j])} after`), ``);
    const next3 = this.steps.slice(this.k + 1, this.k + 13);
    if (next3.length) w.push(`## What happened next`, ...next3.map((y) => `- Turn ${y.turn}: ${plain3(this.title(y))}`), ``);
    w.push(`## Position before the decision`, "Corners and tiles are cube coordinates, as in the OpenHex API.", "```json", JSON.stringify({
      seenBy: this.view || "everyone", turn: s.turn, player: c, dice: x.rolled ? s.dice : null, robber: s.robber, board: { tiles: info.board.tiles, ports: info.board.ports },
      buildings: s.buildings.map((b) => ({ player: b.player, type: b.city ? "city" : "settlement", vertex: b.v })), roads: s.roads.map((r) => ({ player: r.player, vertices: [r.va, r.vb] })),
      players: info.order.map((q) => { const p = s.players[q]; return { color: q, name: nm(q), points: p.vp + p.hiddenVp, hand: Object.fromEntries(RES.filter((r) => p.hand[r]).map((r) => [r, p.hand[r]])), unknownCards: p.unknown, devCards: Object.fromEntries(Object.entries(p.dev).filter(([, n]) => n)), unknownDevCards: p.devUnknown, knightsPlayed: p.knights, longestRoad: p.longestRoad, largestArmy: p.largestArmy }; }),
    }), "```", ``, `## Question`, `Look at this decision from ${nm(c)}'s side. What were the real alternatives, what would you have played and why, and what in the bot's logic would have to change to find it?`);
    return w.join("\n");
  },
};

// Where a value stands in a list, ties said as ties
function place(all, v) {
  const n = all.filter((x) => x > v).length + 1, tied = all.filter((x) => x === v).length - 1;
  return `${n === 1 ? "Highest" : `Number ${n}`} of ${all.length} by this count${tied ? `, level with ${plural(tied, "other")}` : ""}`;
}

// Chances from a position: each bot gets a score, and the scores are turned into shares
function chances(s, map, info) {
  if (s.winner) return info.order.map((c) => (c === s.winner ? 1 : 0));
  const w = ODDS_W[info.order.length], z = signs(s, map, info.goal).map((f) => f.reduce((t, v, i) => t + v * w[i], 0)), top = Math.max(...z), e = z.map((v, i) => (s.players[info.order[i]].left ? 0 : Math.exp(v - top))), all = e.reduce((a, b) => a + b, 0);
  return e.map((v) => v / all);
}

ICON.copy = '<path d="M9 9h11v11H9zM5 15H4V4h11v1" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>';
ICON.swap = '<path d="M4 8h14l-4-4M20 16H6l4 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>';
{
  const pan = document.querySelector("#watch .pan"), add = (id, where, el, tag = "div") => { const e = document.createElement(tag); e.id = id; el[where](e); return e; };
  add("rv-top", "before", pan); add("rv-now", "append", pan); add("rv-ctl", "prepend", pan.querySelector(".dock")); add("rv-line", "append", pan); add("rv-story", "after", pan, "section");
  match.step = (name) => Review.act(name);
  $("watch").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    const d = b.dataset;
    if (d.rv === "watch" && Review.on) Review.close();
    if (d.rv === "review" && !Review.on) Review.open(match.pos > 0 && match.pos < match.events.length - 1 ? stepsOf(match.info, match.events).findIndex((x) => x.to >= match.pos) : 0);
    if (d.rv === "copy") { const t = b.querySelector("span"); navigator.clipboard.writeText(Review.brief()).then(() => { t.textContent = "Copied"; }, () => { t.textContent = "Couldn't copy"; }).then(() => setTimeout(() => { t.textContent = "Copy for AI agent"; }, 1800)); }
    if ("eye" in d) Review.see(d.eye || null);
    if (d.act) Review.act(d.act);
    if (d.k) { Review.go(Number(d.k)); if (b.closest("#rv-story")) $("watch").scrollIntoView({ behavior: REDUCED ? "auto" : "smooth", block: "start" }); }
    if (d.tab || d.span) { if (d.tab) Review.tab = d.tab; if (d.span) Review.span = d.span; Review.panel(); $("rv-now").querySelector(d.tab ? `[data-tab=${d.tab}]` : `[data-span=${d.span}]`)?.focus({ preventScroll: true }); }
  });
  for (const on of ["pointerover", "focusin"]) $("rv-now").addEventListener(on, (e) => { const b = e.target.closest("[data-of]"); Review.light(b?.dataset.of, b?.dataset.spot); });
  for (const on of ["pointerleave", "focusout"]) $("rv-now").addEventListener(on, () => Review.light());
  hint(".could [data-sp]", (el) => { const g = Review.open3?.groups.find((x) => x.what === el.dataset.of), q = g?.spots.find((x) => x.k === el.dataset.sp); return q ? `<b>${CHOICE[g.what]}</b>${q.land ? `<p class="row">${q.land.map((t) => `<span>${small(t.res)} on <b>${t.n}</b></span>`).join("")}</p><p class="dimt">${q.pips} rolls in 36 pay here</p>` : ""}` : ""; });
  // A link to another step of the match already open
  addEventListener("hashchange", () => { const at = /^#step-(\d+)$/.exec(location.hash); if (at && match.info && !match.info.live) Review.open(Number(at[1]) - 1); });
  document.addEventListener("match", ({ detail: i }) => {
    if (Review.on && Review.id !== i.id) { Review.on = false; $("watch").classList.remove("rv"); }
    setTimeout(() => { Review.tabs(); const at = /^#step-(\d+)$/.exec(location.hash); if (at && !i.live && match.events.length && !Review.on) Review.open(Number(at[1]) - 1); });
  });
}
