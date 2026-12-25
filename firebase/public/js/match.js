/* The match player: follows a live game or plays a finished one. Nothing on screen just changes:
   cards, pieces, dice and the robber all travel from where they were to where they go. */
const ICON = {
  play: '<path d="M7 4.500v15l13-7.500z" fill="currentColor"/>',
  pause: '<path d="M6 4.500h4.500v15H6zM13.500 4.500H18v15h-4.500z" fill="currentColor"/>',
  prev: '<path d="M6 5h3v14H6zM20 5v14L10 12z" fill="currentColor"/>',
  next: '<path d="M15 5h3v14h-3zM4 5v14l10-7z" fill="currentColor"/>',
  sound: '<path d="M4 9.500v5h3.500L12 18.500v-13L7.500 9.500z" fill="currentColor"/><path d="M15 9.200a4 4 0 0 1 0 5.600M17.600 6.600a7.600 7.600 0 0 1 0 10.800" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  quiet: '<path d="M4 9.500v5h3.500L12 18.500v-13L7.500 9.500z" fill="currentColor"/><path d="M15.500 9.500l5 5M20.500 9.500l-5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  link: '<path d="M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.700-5.700L12 7M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.700 5.700L12 17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
};
const ui = (n) => `<svg class="ui" viewBox="0 0 24 24" aria-hidden="true">${ICON[n]}</svg>`;
const DEV = { knight: "Knight", victoryPoint: "Victory point", roadBuilding: "Road building", yearOfPlenty: "Year of plenty", monopoly: "Monopoly" };
const small = (r) => `<span class="rc sm land-${r}">${icon(r)}</span>`;
const cards = (res) => Object.entries(res || {}).filter(([r, n]) => RES.includes(r) && n > 0)
  .map(([r, n]) => `${n > 1 ? `<b>${Number(n)}</b> ` : ""}${small(r)}`).join(" ");
const list = (res) => Object.entries(res || {}).flatMap(([r, n]) => (RES.includes(r) ? Array(n).fill(r) : []));

const SAY = {
  diceRolled: (e) => `rolled <b>${Number(e.die1) + Number(e.die2)}</b>`,
  settlementBuilt: () => "built a <b>settlement</b>",
  cityBuilt: () => "upgraded to a <b>city</b>",
  setupSettlementPlaced: () => "placed a starting settlement",
  setupRoadPlaced: () => "placed a starting road",
  roadBuilt: () => "built a road",
  freeRoadPlaced: () => "placed a free road",
  devCardBought: () => "bought a development card",
  knightPlayed: () => "played a <b>knight</b>",
  robberMoved: () => "moved the robber",
  resourceStolen: (e, n) => `stole ${RES.includes(e.resource) ? small(e.resource) : "a card"} from ${n(e.target)}`,
  monopolyPlayed: (e) => `took every ${small(RES.includes(e.resource) ? e.resource : "back")} with <b>monopoly</b>`,
  yearOfPlentyPlayed: () => "played <b>year of plenty</b>",
  roadBuildingPlayed: () => "played <b>road building</b>",
  resourcesDiscarded: (e) => `discarded ${cards(e.resources)}`,
  bankTradeExecuted: (e) => `traded the bank ${cards(e.offering)} for ${cards(e.requesting)}`,
  tradeExecuted: (e, n) => `gave ${n(e.partner)} ${cards(e.offering)} for ${cards(e.requesting)}`,
  longestRoadAwarded: () => "took <b>longest road</b>",
  largestArmyAwarded: () => "took <b>largest army</b>",
  playerLeft: () => "left the game",
  gameWon: () => "<b>won the game</b>",
};
// An award can go to nobody: a road was cut, or its holder left, and the rest are tied
const NOBODY = { longestRoadAwarded: "No one holds <b>longest road</b>", largestArmyAwarded: "No one holds <b>largest army</b>" };
const tell = (e, name) => (!SAY[e.type] ? "" : e.player ? `${name(e.player)} ${SAY[e.type](e, name)}` : NOBODY[e.type] || "");
const turnName = (n) => (n ? `Turn ${Number(n)}` : "Setup"); // turns count from 1, at the first roll
const BIG = /Awarded|cityBuilt|settlementBuilt|monopoly|gameWon/;
const PIPS = { 1: [5], 2: [1, 9], 3: [1, 5, 9], 4: [1, 3, 7, 9], 5: [1, 3, 5, 7, 9], 6: [1, 3, 4, 6, 7, 9] };
const FACE = { 1: [0, 0], 2: [-90, 0], 3: [0, -90], 4: [0, 90], 5: [90, 0], 6: [0, 180] }; // the turn that brings each face forward
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const inOut = (t) => (t < .5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);
// How much the page is scaled up on a big monitor. What flies is drawn outside that scaling
const zoom = () => Number(getComputedStyle(document.documentElement).getPropertyValue("--z")) || 1;
const mid = (el) => { const r = el.getBoundingClientRect(); return [r.left + scrollX + r.width / 2, r.top + scrollY + r.height / 2]; };

// Left to right across the window, for the ear
const side = (x) => (x - scrollX) / innerWidth * 2 - 1;
// What a move sounds like when nothing is seen to travel: played very fast, or with animations off
const BRIEF = {
  setupSettlementPlaced: "house", settlementBuilt: "house", cityBuilt: "city", setupRoadPlaced: "road", roadBuilt: "road", freeRoadPlaced: "road", diceRolled: "dice",
  resourcesProduced: "card", setupResourcesGranted: "card", devCardBought: "flip", knightPlayed: "knight", robberMoved: "robber", roadBuildingPlayed: "hammer",
  yearOfPlentyPlayed: "plenty", monopolyPlayed: "monopoly", resourceStolen: "steal", resourcesDiscarded: "discard", bankTradeExecuted: "coin", tradeExecuted: "slide",
  longestRoadAwarded: "longroad", largestArmyAwarded: "army", playerLeft: "leave",
};

// What a point can be, drawn to sit on the race track
const glyph = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
const PIECE = {
  settlement: glyph("M4 21V11l8-8 8 8v10z"), city: glyph("M2 21V8l5-5 5 5v4h10v9z"), road: glyph("M3 17.500L18.500 5.500 21 9 5.500 21z"),
  army: icon("army"), card: glyph("M12 2.500l2.900 6.200 6.800.9-5 4.700 1.300 6.700-6-3.300-6 3.300 1.300-6.700-5-4.700 6.800-.9z"),
};
const WORTH = { settlement: "Settlement, 1 point", city: "City, 2 points", road: "Longest road, 2 points", army: "Largest army, 2 points", card: "Victory point card, 1 point" };

class Match {
  constructor() {
    this.board = new Board($("board"));
    Object.assign(this, { speed: 1, rate: 1, playing: false, events: [], series: [], parts: [], peekAt: null, turns: [], pos: -1, run: 0, wave: 0, seat: null, owed: {} });
    this.air = document.createElement("div"); this.air.id = "air"; document.body.append(this.air);
    const face = (n) => `<span class="f f${n}">${PIPS[n].map((k) => `<i style="grid-area:${Math.ceil(k / 3)}/${(k - 1) % 3 + 1}"></i>`).join("")}</span>`;
    $("dice").innerHTML = `<span class="die"><span class="cube">${[1, 2, 3, 4, 5, 6].map(face).join("")}</span></span>`.repeat(2);
    this.controls();
  }

  open(info) { // info: {id, live, players, mode, board, order, goal, completedAt}
    clearTimeout(this.timer); this.timer = null;
    this.unsub?.(); this.unsub = null;
    this.run++; this.calm();
    const again = this.info?.id === info.id;
    Object.assign(this, { info, events: [], series: [], parts: [], peekAt: null, turns: [], pos: -1, lost: false, rate: 1, seat: null });
    this.names = Object.fromEntries(info.players.map((p) => [p.color, p]));
    this.head = newState(info.order, info.board);
    this.state = newState(info.order, info.board);
    this.board.load(info.board);
    const el = $("board");
    el.classList.remove("deal"); void el.offsetWidth; el.classList.toggle("deal", !again);
    $("log").innerHTML = ""; $("now").innerHTML = "";
    this.buildPlayers(); this.drawPlayers(); this.drawRace(); this.status(); this.restDice();
    if (!again && !REDUCED && this.inView()) Sound.play("deal", { keep: true });
    document.dispatchEvent(new CustomEvent("match", { detail: info }));
  }

  // stay: this match was on live. Its replay takes over where the viewer is
  async replay(id, auto = true, stay = false) {
    const run = ++this.run, d = await replayOf(id);
    if (run !== this.run) return;
    const { pos, seat, playing } = this;
    this.open({
      id, live: false, players: d.players, mode: { 2: "1v1", 3: "3p", 4: "4p" }[d.turnOrder.length],
      board: d.board, order: d.turnOrder, goal: d.config?.victoryPoints || 10, completedAt: d.completedAt, aborted: d.status === "aborted", winner: d.winnerBotId,
    });
    this.push(d.events);
    if (stay) {
      if (seat) this.sit(seat);
      this.seek(pos);
      if (playing && this.pos < this.events.length - 1) this.play(); else this.pause();
      return;
    }
    // Open on a placed board, not an empty island
    const first = this.events.findIndex((e) => e.type === "diceRolled");
    this.seek(first < 0 ? this.events.length - 1 : first - 1);
    if (auto && !REDUCED) this.play(); else this.pause();
  }

  live(id, g) {
    this.open({
      id, live: true, players: g.players, mode: g.mode, board: JSON.parse(g.boardJson),
      order: JSON.parse(g.turnOrderJson), goal: JSON.parse(g.configJson || "{}").victoryPoints || 10,
    });
    let first = true;
    this.unsub = db.collection("games").doc(id).collection("events").orderBy("seq").onSnapshot((snap) => {
      this.push(snap.docChanges().filter((c) => c.type === "added").map((c) => JSON.parse(c.doc.data().eventJson)));
      if (first) { first = false; this.seek(this.events.length - 1); this.play(); }
      else if (this.playing && !this.timer) this.tick();
    }, () => { this.lost = true; this.status(); });
  }

  push(evs) {
    for (const e of evs) {
      applyEvent(this.head, e);
      this.events.push(e);
      this.turns.push(this.head.turn);
      this.parts.push(this.partsOf(this.head));
      this.series.push(this.head.order.map((c) => this.head.players[c].vp + this.head.players[c].hiddenVp));
    }
    this.drawRace();
  }

  play() {
    this.playing = true;
    if (!this.info.live && this.pos >= this.events.length - 1) this.seek(0);
    clearTimeout(this.timer);
    this.tick(); this.status();
  }
  pause() { this.playing = false; clearTimeout(this.timer); this.timer = null; this.status(); }
  behind() { return this.info.live && this.events.length - 1 - this.pos > 120; }

  tick() {
    this.timer = null;
    if (!this.playing) return;
    if (this.pos >= this.events.length - 1) {
      if (!this.info.live) this.pause();
      return;
    }
    let ev;
    do { ev = this.events[++this.pos]; applyEvent(this.state, ev); } while (!PACE[ev.type] && this.pos < this.events.length - 1);
    // A live match that has run ahead is caught up with, not left behind
    this.rate = this.info.live ? Math.max(1, (this.events.length - 1 - this.pos) / 30) : this.speed;
    const idle = ev.type === "resourcesProduced" && !Object.values(ev.production || {}).some((r) => list(r).length);
    this.show(ev);
    this.timer = setTimeout(() => this.tick(), (idle ? 300 : PACE[ev.type] || 0) / this.rate);
  }

  seek(to) {
    to = Math.min(this.events.length - 1, Math.max(0, to)); // -1 while a new match has no moves yet
    if (to < this.pos) { this.state = newState(this.info.order, this.info.board); this.pos = -1; }
    while (this.pos < to) applyEvent(this.state, this.events[++this.pos]);
    this.calm(); this.jumping = true;
    $("winner")?.remove();
    $("log").innerHTML = "";
    for (const e of this.events.slice(Math.max(0, to - 60), to + 1)) this.say(e, true);
    this.settle(); this.restDice();
    $("log").scrollTop = $("log").scrollHeight;
    if (this.state.winner) this.crown();
    this.jumping = false;
  }
  // Drop whatever is in the air
  calm() { this.wave++; this.owed = {}; this.air.replaceChildren(); Sound.hush(); }
  settle() { this.board.render(this.state); this.drawPlayers(); this.cursor(); this.status(); }

  turn(dir) {
    let i = this.pos + dir;
    while (i > 0 && i < this.events.length - 1 && this.events[i].type !== "diceRolled") i += dir;
    this.pause(); this.seek(i);
  }

  /* ---- Motion ---- */
  inView() { const box = $("board").getBoundingClientRect(); return !document.hidden && box.bottom >= 0 && box.top <= innerHeight; }
  // after: milliseconds at normal speed, as the animations count
  sound(name, { after = 0, ...o } = {}) { Sound.play(name, { ...o, after: after / 1000 / this.rate }); }
  note(step, { after = 0, ...o } = {}) { Sound.note(step, { ...o, after: after / 1000 / this.rate }); }

  async show(ev) {
    const wave = ++this.wave, seen = this.inView(), run = this.run;
    this.owed = {};
    this.cursor(); this.status();
    if (this.rate > 4.5 || REDUCED || !seen) {
      // At full speed only what matters is heard
      if (seen && (ev.player || ev.type === "resourcesProduced") && (this.rate <= 4.5 || BIG.test(ev.type))) { this.sound(BRIEF[ev.type]); if (ev.type === "diceRolled" && ev.die1 + ev.die2 === 7) this.seven(); }
      this.say(ev); this.settle();
      if (ev.type === "diceRolled") this.restDice();
    } else {
      // The total is not given away before the dice land
      if (ev.type === "diceRolled") $("now").innerHTML = `<span>${this.name(ev.player)} is rolling</span>`; else this.say(ev);
      this.drawTurn();
      await this.act(ev, () => wave === this.wave);
      if (wave === this.wave) this.settle();
    }
    if (ev.type === "gameWon" && run === this.run) { this.crown(true); document.dispatchEvent(new CustomEvent("finished")); }
  }

  act(ev, now) {
    const c = ev.player, t = 1 / this.rate, cost = COST[ev.type], bank = mid($("bank"));
    const home = () => mid(this.row(c).querySelector(".nm"));
    const pay = (res, heard = .7) => Promise.all(list(res).map((r, i, all) => this.fly(this.card(this.sees(c) ? r : "back"), this.slot(c, this.sees(c) ? r : "back", all.slice(0, i).filter((x) => x === r).length), bank, { ms: 480, lift: 34, sm: 1.2, s1: .8, delay: i * 60, off: "slide", land: "card", loud: heard / Math.sqrt(all.length) })));
    // Cards on their way are owed to the hand until they land in it. Production and trades are public, so they fly face up
    const gain = (who, res, from, { delay = 0, ...o } = {}) => {
      const owed = this.owed[who] = this.owed[who] || {}, rs = list(res);
      for (const r of rs) owed[r] = (owed[r] || 0) + 1;
      return Promise.all(rs.map((r, i) => this.fly(this.card(r), typeof from === "function" ? from(r, i) : from, () => this.slot(who, this.sees(who) ? r : "back"), { sm: 1.2, off: "slide", land: "card", bend: 1 + Math.min(i, 5) * .05, loud: 1 / Math.sqrt(rs.length), ...o, delay: delay + i * 80 })
        .then(() => { if (now()) { owed[r]--; this.drawHand(who, true); } })));
    };
    const place = (what, art, at, turn = 0) => this.fly(this.art(art), home(), () => this.board.page(at), { off: "lift", land: what, touch: 1, ms: 640, lift: 70, s0: .55, sm: 1.45, r0: turn - 50, r1: turn })
      .then(() => { if (!now()) return; for (const el of this.board.render(this.state)) this.board.thump(el); this.drawScores(); });

    switch (ev.type) {
      case "diceRolled":
        return this.throwDice(home(), ev).then(() => { if (!now()) return;
          const lit = this.board.roll(ev.die1 + ev.die2);
          this.say(ev);
          this.total(ev.die1 + ev.die2, true);
          if (ev.die1 + ev.die2 === 7) this.seven();
          // The tiles that pay ring as they lift
          lit.forEach((x, i) => this.note(i * 2, { gain: .45, after: 40 + i * 70, x: side(x) }));
        });
      case "resourcesProduced": {
        const due = Object.fromEntries(Object.entries(ev.production || {}).map(([k, r]) => [k, { ...r }])), all = [], heard = new Set();
        for (const s of this.board.sources(this.state, ev.diceTotal)) {
          const n = Math.min(s.n, due[s.color]?.[s.res] || 0), at = this.board.page(s.xy);
          if (!n) continue;
          due[s.color][s.res] -= n;
          if (!heard.has(s.res)) this.sound(s.res, { x: side(at[0]), after: heard.size * 90 + 30 }); // the land itself, once a roll
          heard.add(s.res);
          all.push(gain(s.color, { [s.res]: n }, (r, k) => [at[0] + (k - (n - 1) / 2) * 20, at[1]], { rise: 44, ms: 950, delay: all.length * 45, loud: .8 / Math.sqrt(all.length + n), bend: 1 + Math.min(all.length, 6) * .04 }));
        }
        this.drawHands();
        return Promise.all(all);
      }
      case "setupResourcesGranted": {
        const b = [...this.state.buildings].reverse().find((x) => x.player === c), tiles = b ? this.board.around(b.v) : [];
        list(ev.resources).forEach((r, i) => this.sound(r, { after: 30 + i * 90 }));
        const go = gain(c, ev.resources, (r) => { const i = tiles.findIndex((x) => TERRAIN[x.terrain] === r); return this.board.page(i < 0 ? [0, 0] : hexXY(tiles.splice(i, 1)[0].location)); }, { rise: 40, ms: 800 });
        this.drawHand(c);
        return go;
      }
      case "setupSettlementPlaced": case "settlementBuilt": case "cityBuilt": case "setupRoadPlaced": case "roadBuilt": case "freeRoadPlaced": {
        const off = cost && pay(cost), road = ev.vertices && roadAt({ va: ev.vertices[0], vb: ev.vertices[1] });
        this.drawHand(c);
        return Promise.all([off, wait(cost ? 260 * t : 0).then(() => (road ? place("road", roadArt(c), [road.x, road.y], road.turn) : place(ev.type === "cityBuilt" ? "city" : "house", building(ev.type === "cityBuilt", c), vertXY(ev.vertex))))]);
      }
      case "devCardBought": {
        const off = pay(cost), kind = this.sees(c) && ev.card ? ev.card : "dev";
        this.owed[c] = { [ev.card || "dev"]: 1 };
        this.drawHand(c);
        return Promise.all([off, wait(380 * t).then(() => this.fly(this.card(kind), bank, () => this.slot(c, kind), { ms: 620, lift: 60, off: "slide", land: "flip" })).then(() => this.paid(c, now))]);
      }
      case "robberMoved": return ev.location ? this.haunt(ev.location, 820) : Promise.resolve();
      case "knightPlayed": return this.reveal(c, "knight").then(() => { if (now() && ev.location) { this.drawScores(); return this.haunt(ev.location, 780); } });
      case "roadBuildingPlayed": return this.reveal(c, "roadBuilding");
      case "yearOfPlentyPlayed": {
        const got = {};
        for (const r of Array.isArray(ev.resources) ? ev.resources : list(ev.resources)) got[r] = (got[r] || 0) + 1;
        this.owed[c] = { ...got };
        return this.reveal(c, "yearOfPlenty").then(() => { if (!now()) return; this.owed[c] = {}; return gain(c, got, bank); });
      }
      case "monopolyPlayed": {
        const from = Object.entries(ev.collected || {}).flatMap(([who, n]) => Array.from({ length: n }, (_, i) => this.slot(who, this.sees(who) ? ev.resource : "back", i)));
        this.owed[c] = { [ev.resource]: from.length };
        return this.reveal(c, "monopoly").then(() => {
          if (!now()) return;
          this.owed[c] = {};
          const go = gain(c, { [ev.resource]: from.length }, (r, i) => from[i]);
          this.drawHands();
          return go;
        });
      }
      case "resourceStolen": {
        const open = ev.resource && (!this.seat || this.seat === c || this.seat === ev.target), r = open ? ev.resource : "back", from = this.slot(ev.target, this.sees(ev.target) ? r : "back");
        this.owed[c] = { [ev.resource || "back"]: 1 };
        this.drawHand(ev.target); this.drawHand(c);
        return this.fly(this.card(r), from, () => this.slot(c, this.sees(c) ? r : "back"), { ms: 820, lift: 46, sm: 1.5, off: "steal", land: "card" }).then(() => this.paid(c, now));
      }
      case "resourcesDiscarded": { const off = pay(ev.resources, 0); this.sound("discard", { x: side(home()[0]) }); this.drawHand(c); return off; }
      case "bankTradeExecuted": {
        const off = pay(ev.offering), go = gain(c, ev.requesting, bank, { delay: 430 });
        this.sound("coin", { after: 400, x: side(bank[0]) });
        this.drawHand(c);
        return Promise.all([off, go]);
      }
      case "tradeExecuted": {
        const spots = (who, res) => list(res).map((r, i) => this.slot(who, this.sees(who) ? r : "back", i)), out = spots(c, ev.offering), back = spots(ev.partner, ev.requesting);
        const go = [gain(ev.partner, ev.offering, (r, i) => out[i], { ms: 760 }), gain(c, ev.requesting, (r, i) => back[i], { ms: 760 })];
        this.drawHand(c); this.drawHand(ev.partner);
        this.note(2, { after: 700, gain: .4 }); this.note(4, { after: 790, gain: .4 }); // a deal, agreed
        return Promise.all(go);
      }
      case "longestRoadAwarded": case "largestArmyAwarded": {
        if (!c) return Promise.resolve();
        const el = document.createElement("div"), road = ev.type === "longestRoadAwarded";
        el.className = "award"; el.textContent = road ? "Longest road" : "Largest army";
        this.sound(road ? "longroad" : "army");
        if (road) { this.board.focus(c); setTimeout(() => this.board.focus(null), 1500 * t); }
        return this.fly(el, this.board.page([0, 0]), () => mid(this.row(c).querySelector(".tags")), { ms: 1250, rise: 24, lift: 30, s1: .7, sm: 1.25 });
      }
      case "turnEnded": this.sound("turn"); return Promise.resolve();
      case "playerLeft": this.sound("leave"); return Promise.resolve();
      default: return Promise.resolve();
    }
  }
  // The robber goes up without a sound and comes down with one
  haunt(to, ms) {
    const from = this.board.robberAt, moved = this.board.robber(to, ms / this.rate), x = side(this.board.page(hexXY(to))[0]);
    if (from && from.key !== this.board.robberAt.key) { this.sound("lift", { x, bend: .7 }); this.sound("robber", { x, after: ms }); }
    return moved;
  }
  paid(c, now) { if (now()) { this.owed[c] = {}; this.drawHand(c, true); } }

  // Move something through the air along a curve. `to` may be a function, so it is measured on take-off
  // off and land: what it sounds like when it leaves and arrives. touch: how far through it is when it is seen to arrive
  fly(node, from, to, { ms = 600, delay = 0, lift = 50, rise = 0, s0 = 1, s1 = 1, sm = 1.15, r0 = 0, r1 = 0, off, land, touch = .94, loud = 1, bend = 1 } = {}) {
    const end = typeof to === "function" ? to() : to, up = rise ? .34 : 0, a = [from[0], from[1] - rise], c = [(a[0] + end[0]) / 2, Math.min(a[1], end[1]) - lift], z = node.dataset.sized ? 1 : zoom(), frames = [];
    const at = (x, y, s, r, opacity, offset) => frames.push({ transform: `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) translate(-50%,-50%) rotate(${r.toFixed(1)}deg) scale(${(s * z).toFixed(3)})`, opacity, offset });
    // Cards coming off a tile rise and hang a moment before they leave
    if (rise) for (let i = 0; i <= 6; i++) { const e = 1 - (1 - i / 6) ** 3; at(from[0], from[1] - rise * e, .35 + (sm - .35) * e, 0, Math.min(1, e * 2), up * .75 * i / 6); }
    for (let i = 0; i <= 16; i++) {
      const k = i / 16, e = inOut(k), q = 1 - e, s = rise ? sm + (s1 - sm) * e : s0 + (s1 - s0) * e + Math.sin(Math.PI * e) * (sm - Math.max(s0, s1));
      at(q * q * a[0] + 2 * q * e * c[0] + e * e * end[0], q * q * a[1] + 2 * q * e * c[1] + e * e * end[1], s, r0 + (r1 - r0) * e, 1, up + (1 - up) * k);
    }
    if (off && loud) this.sound(off, { after: delay + ms * up, x: side(from[0]), gain: loud });
    if (land && loud) this.sound(land, { after: delay + ms * touch, x: side(end[0]), gain: loud, bend });
    node.classList.add("fly");
    this.air.append(node);
    const drop = () => node.remove();
    return node.animate(frames, { duration: ms / this.rate, delay: delay / this.rate, fill: "both" }).finished.then(drop, drop);
  }
  card(kind) {
    const e = document.createElement("span"), face = RES.includes(kind) || DEV[kind];
    e.className = `rc land-${RES.includes(kind) || kind === "back" ? kind : "dev"}`;
    e.innerHTML = icon(kind === "dev" ? "dev" : face ? kind : "back");
    return e;
  }
  art(svg) {
    const e = document.createElement("span"), w = 60 * this.board.scale;
    e.dataset.sized = 1;
    e.innerHTML = `<svg viewBox="-30 -30 60 60" width="${w}" height="${w}">${svg}</svg>`;
    return e;
  }
  // A development card is played: it comes up to the middle of the board to be read
  reveal(color, kind) {
    const z = zoom(), e = this.card(kind), at = this.board.page([0, -10]), from = this.slot(color, this.sees(color) && this.held(color, kind) ? kind : "dev");
    this.drawHand(color);
    e.classList.add("big", "fly"); e.insertAdjacentHTML("beforeend", `<b>${DEV[kind]}</b>`);
    this.air.append(e);
    this.sound("flip", { after: 120 });
    this.sound({ knight: "knight", roadBuilding: "hammer", yearOfPlenty: "plenty", monopoly: "monopoly" }[kind], { after: 380 });
    if (kind === "yearOfPlenty") [0, 2, 4].forEach((n, i) => this.note(n, { after: 400 + i * 90, gain: .5 }));
    const T = (p, s, r = 0) => `translate(${p[0]}px,${p[1]}px) translate(-50%,-50%) perspective(600px) rotateY(${r}deg) scale(${s * z})`, drop = () => e.remove();
    return e.animate([{ transform: T(from, .28, 180), easing: "cubic-bezier(.2,.8,.2,1)" }, { transform: T(at, 1), offset: .42 }, { transform: T(at, 1.03), offset: .84, opacity: 1, easing: "ease-in" }, { transform: T([at[0], at[1] - 24], .92), opacity: 0 }], { duration: 1200 / this.rate, fill: "both" }).finished.then(drop, drop);
  }
  held(c, kind) { return [...this.handOf(c).children].some((n) => n.dataset.r === kind); }

  faceUp(n) { const [x, y] = FACE[n] || [0, 0]; return `rotateX(-18deg) rotateY(20deg) rotateX(${x}deg) rotateY(${y}deg)`; }
  restDice() {
    const d = this.state.dice;
    $("dice").classList.toggle("off", !d); this.total(d ? d[0] + d[1] : 0);
    if (d) document.querySelectorAll("#dice .cube").forEach((c, i) => { c.style.transform = this.faceUp(d[i]); });
  }
  // What the dice came to, above them once they lie still
  total(n, fresh) {
    let el = $("total");
    if (!el) { el = document.createElement("b"); el.id = "total"; el.setAttribute("aria-hidden", "true"); $("dice").append(el); }
    el.textContent = n || ""; el.hidden = !n; el.classList.toggle("seven", n === 7);
    if (n && fresh && !REDUCED) el.animate([{ scale: .3, opacity: 0 }, { scale: 1.25, opacity: 1, offset: .55 }, { scale: 1 }], { duration: 360 / this.rate, easing: "cubic-bezier(.2,.8,.3,1)" });
  }
  // A seven pays nobody and wakes the robber: a deep knock, and two low bells that fall and do not agree
  seven() {
    this.sound("robber", { bend: .55, gain: .9 });
    this.sound("note", { bend: 2 ** (-11 / 12), gain: 1.3, after: 60 });
    this.sound("note", { bend: 2 ** (-17 / 12), gain: 1.6, after: 300 });
    this.sound("note", { bend: 2 ** (-16 / 12), gain: .8, after: 300, x: .4 });
  }
  throwDice(from, ev) {
    $("dice").classList.remove("off"); this.total(0);
    return Promise.all([...document.querySelectorAll("#dice .die")].map((d, i) => {
      const to = mid(d), z = d.getBoundingClientRect().width / d.offsetWidth, dx = (from[0] - to[0]) / z, dy = (from[1] - to[1]) / z, cube = d.firstElementChild, end = this.faceUp([ev.die1, ev.die2][i]), duration = (760 + i * 110) / this.rate, fs = [];
      cube.style.transform = end;
      cube.animate([{ transform: `rotateX(${560 + i * 130}deg) rotateY(${-480 + i * 200}deg) ${end}` }, { transform: `rotateX(0deg) rotateY(0deg) ${end}` }], { duration, easing: "cubic-bezier(.15,.6,.35,1)" });
      for (let k = 0; k <= 16; k++) { const t = k / 16, e = 1 - (1 - t) ** 2, hop = Math.abs(Math.cos(t * Math.PI * 2.5)) * (1 - t) ** 1.5 * Math.min(1, t * 6); fs.push({ transform: `translate(${dx * (1 - e)}px,${dy * (1 - e) - hop * 80}px) scale(${1 + hop * .3})` }); }
      // Each die touches the table three times, softer every time
      [[.2, 1], [.6, .55], [.98, .25]].forEach(([k, gain]) => this.sound("dice", { after: (760 + i * 110) * k, gain, x: side(from[0] + (to[0] - from[0]) * k), bend: 1 + i * .09 }));
      return d.animate(fs, { duration }).finished.catch(() => {});
    }));
  }

  /* ---- Words ---- */
  name(c) { return `<span class="who" style="--c:${pcol(c)}">${esc(this.names[c]?.name || c)}</span>`; }
  say(ev, quiet) {
    if (ev.type === "resourceStolen" && this.seat && this.seat !== ev.player && this.seat !== ev.target) ev = { ...ev, resource: null };
    const log = $("log"), li = document.createElement("li"), html = tell(ev, (c) => this.name(c)), now = $("now");
    if (!html) return;
    li.innerHTML = html;
    now.innerHTML = `<span>${html}</span>`;
    if (!quiet && !REDUCED && this.rate < 5) now.firstChild.animate([{ transform: "translateY(60%)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 240, easing: "cubic-bezier(.2,.8,.2,1)" });
    if (BIG.test(ev.type)) li.classList.add("big");
    if (!quiet) li.classList.add("new");
    const follow = !quiet && log.scrollHeight - log.scrollTop - log.clientHeight <= 4;
    log.append(li);
    while (log.children.length > 60) log.firstChild.remove();
    if (follow) log.scrollTop = log.scrollHeight;
  }

  /* ---- Players and their cards ---- */
  row(c) { return document.querySelector(`#players [data-c="${c}"]`); }
  handOf(c) { return this.seat === c ? $("tray").querySelector(".hand") : this.row(c).querySelector(".hand"); }
  // Spectators see every hand. From a bot's seat, only its own
  sees(c) { return !this.seat || this.seat === c; }
  // Page position of a card in a hand, or of where it would go
  slot(c, kind, i = 0) {
    const h = this.handOf(c), same = [...h.children].filter((x) => x.dataset.r === kind), el = same[same.length - 1 - i] || same[0];
    if (el) return mid(el);
    const r = h.getBoundingClientRect(), last = h.lastElementChild?.getBoundingClientRect();
    return [Math.min(r.right - 16, last ? last.right + 18 : r.left + 16) + scrollX, r.top + scrollY + r.height / 2];
  }
  holding(c) {
    const p = this.state.players[c], o = this.owed[c] || {}, out = [], devs = Object.keys(DEV), add = (kind, n) => { for (let i = 0; i < n; i++) out.push(kind); };
    if (this.sees(c)) {
      for (const r of RES) add(r, (p.hand[r] || 0) - (o[r] || 0));
      add("back", p.unknown - (o.back || 0));
      for (const d of devs) add(d, (p.dev[d] || 0) - (o[d] || 0));
      add("dev", p.devUnknown - (o.dev || 0));
    } else {
      const due = (ks) => ks.reduce((s, k) => s + (o[k] || 0), 0);
      add("back", handSize(p) - due([...RES, "back"])); add("dev", devSize(p) - due([...devs, "dev"]));
    }
    return out;
  }
  drawHand(c, landed) {
    const el = this.handOf(c), hand = this.holding(c), w = this.seat === c ? 46 : 31, seen = {}, isDev = (k) => k === "dev" || !!DEV[k];
    // Same cards overlap, different ones sit apart; a big hand closes up until it fits
    let x = 0;
    const xs = hand.map((k, i) => { if (i) x += k === hand[i - 1] ? w * .42 : w + (isDev(k) && !isDev(hand[i - 1]) ? 12 : 4); return x; });
    const fit = Math.min(1, Math.max(.1, (el.clientWidth - w) / (x || 1))), old = new Map([...el.children].map((n) => [n.dataset.k, n]));
    hand.forEach((k, i) => {
      const key = `${k}${seen[k] = (seen[k] || 0) + 1}`, at = `${(xs[i] * fit).toFixed(1)}px`;
      let n = old.get(key);
      old.delete(key);
      if (!n) {
        n = this.card(k);
        n.dataset.k = key; n.dataset.r = k;
        n.style.setProperty("--x", at);
        if (landed) n.animate([{ scale: "1.18" }, { scale: "1" }], { duration: 240, easing: "ease-out" });
      }
      n.style.setProperty("--x", at); n.style.zIndex = i;
      if (el.children[i] !== n) el.insertBefore(n, el.children[i] || null);
    });
    for (const n of old.values()) n.remove();
    el.setAttribute("aria-label", hand.length ? Object.entries(seen).map(([k, n]) => `${n} ${DEV[k] || (k === "dev" ? "hidden development card" : k === "back" ? "hidden card" : k)}`).join(", ") : "No cards");
  }
  drawHands() { for (const c of this.state.order) this.drawHand(c); }

  buildPlayers() {
    const s = this.state, box = $("players"), nm = (c) => esc(this.names[c]?.name || c);
    box.dataset.n = s.order.length;
    box.innerHTML = `<i class="mark" aria-hidden="true"></i>${s.order.map((c) => `<article class="pl" data-c="${esc(c)}" style="--c:${pcol(c)}">
      <a class="nm" href="${botUrl(this.names[c]?.botId || "")}">${nm(c)}</a>
      <div class="vp"><b></b><small>/${Number(this.info.goal)}</small></div>
      <p class="tags"><span class="t-road"></span><span class="t-army"></span></p>
      <button class="seat" data-seat="${esc(c)}" aria-pressed="false" aria-label="Watch from ${nm(c)}'s seat">${icon("eye")}</button>
      <div class="hand" role="img"></div></article>`).join("")}`;
    for (const el of box.querySelectorAll(".pl")) {
      el.onmouseenter = el.onfocusin = () => this.board.focus(el.dataset.c);
      el.onmouseleave = el.onfocusout = () => this.board.focus(null);
    }
    $("tray").hidden = true; $("tray").querySelector(".hand").replaceChildren();
  }
  sit(c) {
    this.seat = this.seat === c ? null : c;
    this.calm();
    for (const h of document.querySelectorAll("#players .hand,#tray .hand")) h.replaceChildren();
    $("tray").hidden = !this.seat;
    $("seated").innerHTML = this.seat ? `Watching as ${this.name(c)}` : "";
    for (const b of document.querySelectorAll("#players [data-seat]")) b.setAttribute("aria-pressed", b.dataset.seat === this.seat);
    this.settle();
  }

  drawTurn() {
    const s = this.state, el = this.row(s.current);
    for (const p of document.querySelectorAll("#players .pl")) p.classList.toggle("turn", p === el && !s.winner);
    if (el) $("players").querySelector(".mark").style.cssText = `height:${el.offsetHeight}px;transform:translateY(${el.offsetTop}px);--c:${pcol(s.current)}`;
  }
  drawScores() {
    const s = this.state;
    for (const c of s.order) {
      const p = s.players[c], el = this.row(c), b = el.querySelector(".vp b"), v = p.vp + (this.sees(c) ? p.hiddenVp : 0), was = b.textContent;
      if (was !== String(v)) {
        b.textContent = v;
        if (was !== "" && !REDUCED) {
          b.animate([{ transform: `translateY(${v > was ? 70 : -70}%)`, opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 340, easing: "cubic-bezier(.2,1.4,.4,1)" });
          if (this.playing && !this.jumping && this.inView()) {
            // Points ring higher the closer they bring a bot to winning, and fall when they are lost
            const top = (x) => Math.round(x * 10 / this.info.goal);
            if (v > was) this.note(top(v), { after: 60, gain: .8, x: .5 }); else { this.note(top(was), { gain: .4, x: .5 }); this.note(top(v), { after: 130, gain: .4, x: .5 }); }
          }
          if (v > was && this.playing) {
            const i = document.createElement("i");
            i.className = "plus"; i.textContent = `+${v - was}`; i.onanimationend = () => i.remove();
            el.append(i);
          }
        }
      }
      const tag = (q, held, text, n) => { const x = el.querySelector(q); x.classList.toggle("held", held); x.textContent = n ? text : ""; };
      tag(".t-road", p.longestRoad, p.longestRoad ? `Longest road ${p.road}` : `Road ${p.road}`, p.road);
      const army = el.querySelector(".t-army");
      army.classList.toggle("held", p.largestArmy);
      army.innerHTML = icon("army") + p.knights;
      army.setAttribute("aria-label", (p.largestArmy ? "Largest army, " : "") + plural(p.knights, "knight"));
      army.title = army.getAttribute("aria-label");
      el.classList.toggle("gone", p.left);
      el.classList.toggle("won", s.winner === c);
    }
    this.drawRows();
  }
  drawBank() {
    const { counts, left } = this.bankStock();
    const bank = $("bank");
    bank.replaceChildren(...[...RES, "dev"].map((r, i) => {
      const card = this.card(r), badge = document.createElement("b");
      badge.textContent = r === "dev" ? left : counts?.[i] ?? "?";
      card.append(badge);
      return card;
    }));
    bank.setAttribute("aria-label", "Bank. " + RES.map((r, i) => r + " " + (counts?.[i] ?? "unknown")).join(", ") + ", development cards " + left);
  }
  drawPlayers() { this.drawBank(); this.drawScores(); this.drawHands(); this.drawTurn(); }

  /* The race: every point a bot holds is a piece on its track, as wide as it is worth. First across wins. */
  drawRace() {
    const el = $("race"), { goal, order } = this.info, n = Math.max(1, this.series.length - 1);
    if (el.dataset.for !== this.info.id) {
      el.dataset.for = this.info.id;
      el.innerHTML = `<p class="race-h"><b>Race to ${Number(goal)} points</b><span id="lead" aria-live="off"></span></p>${order.map((c) => `<div class="lap" data-c="${c}" style="--c:${pcol(c)};--e:${(PC[c] || ["", "#444"])[1]}"><span class="who">${esc(this.names[c].name)}</span><div class="rail" style="--goal:${Number(goal)}"></div><b class="pts"></b></div>`).join("")}`;
    }
    // Where points changed hands, marked on the timeline
    const from = Math.max(0, this.events.findIndex((e) => e.type === "diceRolled"));
    let dots = "";
    this.series.forEach((s, i) => { if (i > from) s.forEach((v, k) => { if (v > this.series[i - 1][k]) dots += `<i style="left:${i / n * 100}%;--c:${order[k] === "white" ? "var(--white)" : pcol(order[k])}"></i>`; }); });
    $("dots").innerHTML = dots;
    $("scrub").max = n;
    this.cursor(); this.drawRows();
  }

  // What each bot's points are made of. A settlement keeps its place when it grows into a city
  partsOf(s) {
    return s.order.map((c) => {
      const p = s.players[c], own = s.buildings.filter((b) => b.player === c).map((b, i) => [`b${i}`, b.city ? "city" : "settlement", b.city ? 2 : 1]);
      if (p.longestRoad) own.push(["road", "road", 2]);
      if (p.largestArmy) own.push(["army", "army", 2]);
      const cards = p.vp + p.hiddenVp - own.reduce((t, x) => t + x[2], 0);
      for (let i = 0; i < cards; i++) own.push([`v${i}`, "card", 1]);
      return own;
    });
  }

  drawRows() {
    const el = $("race"), i = this.peekAt ?? Math.max(0, this.pos), parts = this.parts[i], s = this.series[i], { goal, order } = this.info;
    if (el.dataset.for !== this.info.id || !s) return;
    const top = Math.max(...s), scale = Math.max(goal, top), ahead = order.filter((c, k) => s[k] === top), next = Math.max(0, ...s.filter((v) => v < top)), won = this.events.slice(0, i + 1).findLast((e) => e.type === "gameWon");
    el.querySelectorAll(".lap").forEach((lap, k) => {
      const rail = lap.querySelector(".rail"), had = new Map([...rail.children].filter((x) => !x.classList.contains("gone")).map((x) => [x.dataset.k, x]));
      let x = 0;
      for (const [key, kind, size] of parts[k]) {
        let t = had.get(key);
        if (!t) {
          t = document.createElement("span"); t.dataset.k = key; t.style.left = `${x / scale * 100}%`; t.style.width = 0;
          rail.append(t); void t.offsetWidth;
        }
        had.delete(key);
        if (t.dataset.kind !== kind) { t.dataset.kind = kind; t.className = "pt"; t.innerHTML = PIECE[kind]; }
        t.style.left = `${x / scale * 100}%`; t.style.width = `${size / scale * 100}%`;
        x += size;
      }
      // Points lost, such as longest road, shrink away
      for (const t of had.values()) { t.classList.add("gone"); t.style.width = 0; setTimeout(() => t.remove(), REDUCED ? 0 : 400); }
      lap.classList.toggle("top", s[k] === top && ahead.length < order.length);
      lap.querySelector(".pts").textContent = s[k];
    });
    const says = won ? `${this.name(won.player)} wins` : ahead.length === order.length ? `All level on ${top}` : ahead.length > 1 ? `${ahead.length} bots tied in front, ${plural(goal - top, "point")} to go` : `${this.name(ahead[0])} leads by ${top - next}, ${plural(goal - top, "point")} to go`;
    $("lead").innerHTML = says;
  }

  cursor() {
    const at = Math.max(0, this.pos), s = this.series[at] || [];
    $("scrub").value = at;
    $("scrub").setAttribute("aria-valuetext", `${turnName(this.state.turn)}. ${this.info.order.map((c, k) => `${this.names[c].name} ${s[k] || 0}`).join(", ")}`);
    $("time").style.setProperty("--at", `${at / Math.max(1, this.series.length - 1) * 100}%`);
  }

  // The timeline: drag to move; pointing at it shows the race as it stood then
  timeline() {
    const track = $("time"), inp = $("scrub"), peek = track.querySelector(".peek");
    inp.oninput = () => { this.peekAt = null; this.resume = this.resume || this.playing; this.pause(); hold(); const was = this.state.turn; this.seek(Number(inp.value)); if (this.state.turn !== was) Sound.play("turn", { keep: true }); };
    inp.onchange = () => { if (this.resume) { this.resume = false; this.play(); } };
    track.onpointermove = (e) => {
      if (e.pointerType === "touch" || !this.series.length) return;
      const r = track.getBoundingClientRect(), k = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), n = this.series.length - 1, near = Math.ceil(n * 6 / r.width);
      let i = Math.round(k * n), hit = -1;
      // Close to a mark, read the mark
      for (let d = 0; d <= near && hit < 0; d++) for (const j of [i - d, i + d]) if (hit < 0 && j > 0 && j <= n) { const w = this.series[j].findIndex((v, x) => v > this.series[j - 1][x]); if (w >= 0) { i = j; hit = w; } }
      const ev = this.events[i], c = this.info.order[hit];
      const how = hit < 0 ? "" : ev.type === "devCardBought" ? "bought a <b>victory point</b> card" : ev.player === c && SAY[ev.type] ? SAY[ev.type](ev, (x) => this.name(x)) : "scored";
      peek.innerHTML = `<b>${turnName(this.turns[i])}</b>${how ? ` ${this.name(c)} ${how}` : ""}`;
      track.style.setProperty("--p", `${k * 100}%`); track.style.setProperty("--k", `${-k * 100}%`);
      track.classList.add("on");
      if (!e.buttons && this.peekAt !== i) { this.peekAt = i; this.drawRows(); }
    };
    track.onpointerleave = () => { track.classList.remove("on"); if (this.peekAt != null) { this.peekAt = null; this.drawRows(); } };
  }

  controls() {
    const el = $("controls");
    el.innerHTML = `<button data-a="prev" aria-label="Previous turn">${ui("prev")}</button><button data-a="play" class="main" aria-label="Play"></button><button data-a="next" aria-label="Next turn">${ui("next")}</button>
      <button data-a="speed" aria-label="Playback speed"></button><button data-a="sound"></button><button data-a="live">Jump to live</button><div id="time" class="track"><div class="bar-t"><i></i></div><div id="dots" aria-hidden="true"></div><i class="knob"></i><div class="peek" aria-hidden="true"></div><input id="scrub" type="range" min="0" step="1" aria-label="Match position"></div><button data-a="share">${ui("link")}<span>Share</span></button>`;
    this.timeline();
    const act = {
      play: () => { if (this.playing) { hold(); this.pause(); } else this.play(); },
      prev: () => { hold(); this.turn(-1); },
      next: () => { hold(); this.turn(1); },
      speed: () => { this.speed = { 1: 2, 2: 4, 4: 8, 8: 1 }[this.speed]; this.status(); },
      sound: () => Sound.toggle(),
      live: () => { if (!OWN_PAGE) chosen = null; this.seek(this.events.length - 1); this.play(); player.focus({ preventScroll: true }); },
      share: async () => {
        const t = el.querySelector("[data-a=share] span");
        try { await navigator.clipboard.writeText(location.origin + gameUrl(this.info.id)); t.textContent = "Link copied"; } catch { t.textContent = "Couldn't copy"; }
        t.className = "said";
        setTimeout(() => { t.textContent = "Share"; t.className = ""; }, 1600);
      },
    };
    el.onclick = (e) => { const b = e.target.closest("button"); if (!b || !this.info) return; if (b.dataset.a !== "sound") Sound.play("click", { keep: true }); if (!this.step?.(b.dataset.a)) act[b.dataset.a](); };
    // The keys belong to whoever is in the player, and there not to what uses them itself. A click on the board puts you in it
    const player = document.querySelector("#watch .pan");
    player.tabIndex = -1;
    const ask = document.createElement("span"); // a click anywhere does it, so this only says so
    ask.id = "ask"; ask.setAttribute("aria-hidden", "true"); ask.innerHTML = `${ui("sound")}Click for sound`;
    $("dice").parentElement.append(ask);
    const speaker = () => {
      const b = el.querySelector("[data-a=sound]"), on = Sound.ready();
      b.innerHTML = ui(on ? "sound" : "quiet"); b.title = on ? "Turn sound off (M)" : "Turn sound on (M)"; b.setAttribute("aria-label", "Sound"); b.setAttribute("aria-pressed", on);
      ask.hidden = !Sound.waiting;
    };
    document.addEventListener("sound", speaker); speaker();
    player.addEventListener("keydown", (e) => {
      if (!this.info || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.target.closest(`input,textarea,select,summary,[contenteditable],#log${e.key === " " ? ",button,a" : ""}`)) return;
      const a = { " ": "play", ArrowLeft: "prev", ArrowRight: "next", m: "sound" }[e.key];
      if (a) { e.preventDefault(); if (!this.step?.(a)) act[a](); } // step: review goes by decisions, not turns
    });
    document.addEventListener("click", (e) => { const b = e.target.closest("[data-seat]"); if (b && this.info) { Sound.play("click", { keep: true }); this.sit(b.dataset.seat || this.seat); } });
    new ResizeObserver(() => { if (this.info) { this.drawHands(); this.drawTurn(); } }).observe($("players"));
  }

  status() {
    const i = this.info, c = $("controls"), p = c.querySelector(".main"), st = this.playing ? "pause" : "play";
    if (p.dataset.s !== st) { p.dataset.s = st; p.innerHTML = ui(st); p.setAttribute("aria-label", this.playing ? "Pause" : "Play"); }
    const sp = c.querySelector("[data-a=speed]");
    sp.textContent = `${this.speed}×`; sp.hidden = i.live;
    c.querySelector("[data-a=live]").hidden = !(i.live && (!this.playing || this.behind()));
    const now = i.live && this.playing && !this.behind() && !this.state.winner && !this.lost;
    const label = this.lost ? "Connection lost" : this.state.winner ? "Final" : now ? "Live" : i.live ? "Paused" : "Replay";
    const html = `<span class="pill ${now ? "live" : ""}">${label}</span><span>${esc(NAME[i.mode] || i.mode)}</span><span>${turnName(this.state.turn)}</span>${i.live ? "" : `<span>${i.aborted ? "Abandoned" : "Finished"} ${ago(i.completedAt)}</span>`}${OWN_PAGE ? "" : `<a class="more" href="${gameUrl(i.id)}">Match analysis ${chev}</a>`}${ASKS_LESS ? `<button class="more" data-motion title="This device asks websites for less motion">Turn ${REDUCED ? "on" : "off"} animations</button>` : ""}`;
    if ($("state").dataset.h !== html) { $("state").dataset.h = html; $("state").innerHTML = html; }
  }

  crown(fresh) {
    $("winner")?.remove();
    const c = this.state.winner;
    $("board").insertAdjacentHTML("beforeend", `<div id="winner" style="--c:${pcol(c)}"><i></i><span>Winner</span><b class="serif">${esc(this.names[c]?.name || c)}</b></div>`);
    if (fresh && this.inView()) { this.calm(); Sound.play("win", { keep: true }); }
    if (!fresh || REDUCED || document.hidden) return;
    Sound.play("confetti", { after: .05, keep: true });
    const [x, y] = this.board.page([0, 0]);
    for (let i = 0; i < 26; i++) {
      const h = document.createElement("i"), a = i / 26 * Math.PI * 2, d = 120 + (i * 53 % 150);
      h.className = "fly conf"; h.style.background = PC[c]?.[i % 2] || "#999";
      this.air.append(h);
      const p = (k, down, r) => `translate(${x + Math.cos(a) * d * k}px,${y + Math.sin(a) * d * .7 * k + down}px) rotate(${r}deg)`, drop = () => h.remove();
      h.animate([{ transform: p(.2, 0, 0), opacity: 1, easing: "cubic-bezier(.1,.8,.3,1)" }, { transform: p(1, -50, 180), opacity: 1, offset: .4, easing: "cubic-bezier(.5,0,1,1)" }, { transform: p(1.15, 190, 400), opacity: 0 }], { duration: 1900 + (i * 97 % 500), fill: "both" }).finished.then(drop, drop);
    }
  }

  /* What things on the board say when you point at them */
  onTile(el) {
    const t = this.board.board.tiles[el.dataset.i], res = TERRAIN[t.terrain], n = t.number, got = {};
    if (!res) return "<b>Desert</b><p>Pays nothing</p>";
    for (const b of this.state.buildings) if (this.board.around(b.v).includes(t)) got[b.player] = (got[b.player] || 0) + (b.city ? 2 : 1);
    const who = el.classList.contains("blocked") ? "<p>The robber is here, so nobody collects</p>" : Object.entries(got).map(([c, k]) => `<p>${this.name(c)} gets ${k}</p>`).join("") || "<p>Nobody has built here</p>";
    return `<b class="cap1">${res} on ${n}</b><p class="dimt">Comes up ${pips(n)} rolls in 36</p>${who}`;
  }
  onPort(el) {
    const p = this.board.ports[el.dataset.port], own = this.state.buildings.find((b) => p.keys.includes(b.at));
    return `<b>${p.resource ? `Swap ${p.rate} ${p.resource} for any card` : `Swap any ${p.rate} matching cards for one`}</b><p>${own ? `${this.name(own.player)} trades here` : "Nobody trades here yet"}</p>`;
  }
  onPiece(el) {
    const k = el.dataset.k, b = k[0] === "b" && this.state.buildings.find((x) => k === `b${x.at}${x.city ? "c" : ""}`), who = this.name(el.dataset.p);
    if (!b) return `${who}<p>Longest run of roads: ${this.state.players[el.dataset.p].road}</p>`;
    const ts = this.board.around(b.v).filter((t) => TERRAIN[t.terrain]).sort((x, y) => x.number - y.number);
    return `${who}<p>${b.city ? "City, 2 cards each time" : "Settlement, 1 card each time"}</p><p class="row">${ts.map((t) => `<span>${small(TERRAIN[t.terrain])} on <b>${t.number}</b></span>`).join("")}</p>`;
  }
  bankStock() {
    const all = Object.values(this.state.players), sure = !this.seat && all.every((p) => !p.unknown), bought = this.events.slice(0, this.pos + 1).filter((e) => e.type === "devCardBought").length;
    const counts = sure ? RES.map(r => 19 - all.reduce((n, p) => n + (p.hand[r] || 0), 0)) : null;
    return { counts, left: 25 - bought, total: 95 - all.reduce((n, p) => n + handSize(p), 0) };
  }
  onBank() {
    const { counts, left, total } = this.bankStock();
    return `<b>The bank</b>${counts ? `<p class="row">${RES.map((r,i) => `<span>${small(r)} <b>${counts[i]}</b></span>`).join("")}</p>` : `<p>${total} resource cards</p>`}<p>${plural(left, "development card")} left</p>`;
  }
}

/* What to watch: a match's own page shows that match and no other. The home page: a live one, else the latest finished one */
const OWN_PAGE = document.documentElement.dataset.page === "match";
let liveGames = [], recentGames = [], chosen = OWN_PAGE ? idOf(location.pathname) : null, waiting = null;
const match = new Match();
hint("#board .tile", (el) => match.onTile(el), 90);
hint("#board .ship", (el) => match.onPort(el));
hint("#board .pc", (el) => match.onPiece(el));
hint("#bank", () => match.onBank());
hint(".hand .rc", ({ dataset: { r } }) => (r === "back" || r === "dev" ? `<b>${r === "dev" ? "Development card" : "Face-down card"}</b><p>${match.seat ? "Can't be seen from this seat" : "Hidden while the match is live"}</p>` : `<b class="cap1">${DEV[r] || r}</b>`), 120);
hint(".seat", (el) => (el.getAttribute("aria-pressed") === "true" ? "Show every hand again" : "Watch from this seat"), 200);
// Once someone takes the controls, the page stops choosing matches for them
function hold() { chosen = match.info.id; }
const fail = () => { if (!match.info) $("state").textContent = "The match feed isn't answering. Reload to try again."; };
async function recent(n) {
  recentGames = (await finishedGames(n)).filter((g) => g.status === "completed");
  document.dispatchEvent(new CustomEvent("recent", { detail: recentGames }));
  if (!match.info) pick();
}
function drawLive() {
  $("livelist").innerHTML = liveGames.filter((g) => g.id !== match.info?.id)
    .map((g) => `<a href="${gameUrl(g.id)}" data-live="${esc(g.id)}"><i></i><span>Live now: ${g.players.map((p) => esc(p.name)).join(" v ")}</span></a>`).join("");
}
async function pick() {
  if (!OWN_PAGE && !chosen) {
    if (liveGames.length) {
      if (!match.info?.live || match.state.winner || !liveGames.some((g) => g.id === match.info.id)) match.live(liveGames[0].id, liveGames[0]);
    } else if (recentGames.length && (!match.info || match.info.live || match.state.winner)) {
      await match.replay(recentGames[0].id).catch(fail);
    }
  }
  drawLive();
}
// A live match someone picked can stop without a winner: its replay says so. Else the page moves on
async function ended() {
  const id = chosen;
  if (id && await replayOf(id).catch(() => null) && chosen === id && match.info.live) await match.replay(id, false, true);
  await pick();
}
async function watch(id) {
  clearTimeout(waiting);
  chosen = id;
  const g = liveGames.find((x) => x.id === id);
  if (g) match.live(id, g); else await match.replay(id).catch(fail);
  drawLive();
}
// On the home page a live match opens in place; anywhere else, or in a new tab, it is a link like any other
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-live]");
  if (!b || OWN_PAGE || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  watch(b.dataset.live);
  $("board").scrollIntoView({ behavior: REDUCED ? "auto" : "smooth", block: "center" });
});
document.addEventListener("click", (e) => {
  if (!e.target.closest("[data-motion]:not(html)") || !match.info) return;
  setMotion(REDUCED);
  match.calm(); match.settle();
  if (!REDUCED) match.play();
  $("state").querySelector("[data-motion]").focus({ preventScroll: true });
});
document.addEventListener("finished", () => {
  if (OWN_PAGE) return;
  clearTimeout(waiting);
  if (!chosen) waiting = setTimeout(async () => { await recent(24).catch(() => {}); pick(); }, 12000);
});
const fresh = (g) => Date.now() - when(g.createdAt) < 3 * 36e5;
// A match's own page only links to the others, so now and then is enough
async function others() {
  if (!document.hidden) await activeGames().then((gs) => { liveGames = gs.filter(fresh).slice(0, 4); drawLive(); }, () => {});
  setTimeout(others, 30000);
}
// The home page plays them, so it follows them whole: a match starts there from its board
if (OWN_PAGE) others();
else db.collection("games").where("status", "==", "active").limit(4).onSnapshot((snap) => {
  const ids = () => liveGames.map((g) => g.id).join(), before = ids();
  liveGames = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((g) => g.boardJson && fresh(g))
    .sort((a, b) => when(b.createdAt) - when(a.createdAt));
  if (ids() === before && match.info) return;
  // A match that just ended finishes on screen before the page moves on
  if (match.info?.live && !liveGames.some((g) => g.id === match.info.id)) {
    if (!match.state.winner) { clearTimeout(waiting); waiting = setTimeout(ended, 30000); }
    drawLive();
  } else pick();
}, fail);

/* A match's own page: its replay, or the match itself until it ends */
async function start() {
  try {
    if (!chosen) throw Object.assign(new Error("No match in this address"), { missing: true });
    await match.replay(chosen);
  } catch (e) {
    if (e.live) follow(); else document.dispatchEvent(new CustomEvent("nomatch", { detail: e }));
  }
}
// The match's own document says when it ends: the list of live matches is short and may not have it
function follow() {
  const lost = (e) => {
    if (match.info) { match.lost = true; match.status(); return; }
    stop();
    document.dispatchEvent(new CustomEvent("nomatch", { detail: e }));
  };
  const stop = db.collection("games").doc(chosen).onSnapshot((d) => {
    const g = d.data();
    if (!g) return lost(new Error("No answer")); // offline: it was there a moment ago
    if (g.status === "active") { if (!match.info) match.live(d.id, g); return; }
    stop();
    if (match.info) over(g.status === "aborted"); else start();
  }, lost);
}
// Its last moves arrive just after it is marked finished, and whoever is following sees them out before the replay takes over
async function over(aborted) {
  const since = Date.now(), end = () => match.events.length - 1;
  while ((!aborted && match.events[end()]?.type !== "gameWon" && Date.now() - since < 30000) || (match.playing && match.pos < end())) await wait(500);
  if (match.playing && match.state.winner) await wait(5000);
  while (!await match.replay(chosen, false, true).then(() => true, () => false)) { match.lost = true; match.status(); await wait(15000); }
}
// Once the whole page is here: the analysis listens for the match
if (OWN_PAGE) document.addEventListener("DOMContentLoaded", start);
hint(".pt", (el) => {
  const k = [...$("race").querySelectorAll(".lap")].indexOf(el.closest(".lap")), { k: key, kind } = el.dataset, at = match.peekAt ?? Math.max(0, match.pos);
  let i = at;
  while (i > 0 && match.parts[i - 1][k].some((p) => p[0] === key && p[1] === kind)) i--;
  return `<b>${WORTH[kind]}</b><p>Held since ${match.turns[i] ? `turn ${match.turns[i]}` : "the start"}</p>`;
});
