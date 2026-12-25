/* A match as a list of decisions: what each bot chose, what else the rules allowed, and what the position was.
   Counted from the match's own moves. Nothing here says whether a move was good. No drawing here either. */
const PRICE = { settlement: { wood: 1, brick: 1, sheep: 1, wheat: 1 }, city: { wheat: 2, ore: 3 }, road: { wood: 1, brick: 1 }, dev: { sheep: 1, wheat: 1, ore: 1 } };
const WAYS = [0, 0, 1, 2, 3, 4, 5, 6, 5, 4, 3, 2, 1]; // ways in 36 to roll each total
const ekey = (a, b) => [vkey(a), vkey(b)].sort().join("|");
const tally3 = (res) => Object.values(res || {}).reduce((a, b) => a + b, 0);

/* The board as corners and edges */
function mapOf(board) {
  const at = new Map(board.tiles.map((t) => [`${t.location.x},${t.location.y}`, t])), corners3 = new Map(), edges = new Map();
  const tilesOf = ({ x, y, z }) => (x + y + z === 1 ? [[x, y - 1], [x - 1, y], [x, y]] : [[x - 1, y], [x, y - 1], [x - 1, y - 1]]).map((p) => at.get(p.join())).filter(Boolean);
  const next = (v) => { const d = v.x + v.y + v.z === 1 ? 1 : -1; return [{ ...v, x: v.x + d }, { ...v, y: v.y + d }, { ...v, z: v.z + d }]; };
  for (const t of board.tiles) for (let dx = -1; dx <= 2; dx++) for (let dy = -1; dy <= 2; dy++) for (const sum3 of [1, 2]) {
    const v = { x: t.location.x + dx, y: t.location.y + dy }; v.z = sum3 - v.x - v.y;
    if (!corners3.has(vkey(v))) { const ts = tilesOf(v); if (ts.length) corners3.set(vkey(v), { v, tiles: ts, port: null, near: [] }); }
  }
  for (const c of corners3.values()) for (const w of next(c.v)) {
    if (!corners3.has(vkey(w))) continue;
    // Two corners share an edge of the board when they share a tile
    if (!c.tiles.some((t) => corners3.get(vkey(w)).tiles.includes(t))) continue;
    c.near.push(vkey(w)); edges.set(ekey(c.v, w), { a: c.v, b: w });
  }
  for (const p of board.ports || []) for (const v of p.vertices) { const c = corners3.get(vkey(v)); if (c) c.port = p; }
  return { corners: corners3, edges };
}
const worth = (c) => c.tiles.reduce((s, t) => s + (TERRAIN[t.terrain] ? WAYS[t.number] || 0 : 0), 0);
const landOf = (c) => c.tiles.filter((t) => TERRAIN[t.terrain]).map((t) => ({ res: TERRAIN[t.terrain], n: t.number })).sort((a, b) => WAYS[b.n] - WAYS[a.n]);
function income(s, map, c) {
  const rob = s.robber && vkey(s.robber), out = { free: 0, all: 0, by: {} };
  for (const b of s.buildings) if (b.player === c) for (const t of map.corners.get(b.at)?.tiles || []) {
    const r = TERRAIN[t.terrain], n = (b.city ? 2 : 1) * (WAYS[t.number] || 0);
    if (!r) continue;
    out.all += n; out.by[r] = (out.by[r] || 0) + n;
    if (vkey(t.location) !== rob) out.free += n;
  }
  return out;
}
const can = (p, price) => Object.entries(price).every(([r, n]) => (p.hand[r] || 0) >= n);
function rateOf(s, map, c, r) {
  let rate = 4;
  for (const b of s.buildings) { const q = b.player === c && map.corners.get(b.at)?.port; if (q && (!q.resource || q.resource === r)) rate = Math.min(rate, q.rate); }
  return rate;
}

/* What the rules allowed in this position. s: the state just before the choice */
function spots(s, map, c, what) {
  const taken = new Map(s.buildings.map((b) => [b.at, b])), mine = s.roads.filter((r) => r.player === c), out = [];
  const free = (k) => !taken.has(k) && !map.corners.get(k).near.some((n) => taken.has(n));
  if (what === "start") return [...map.corners].filter(([k]) => free(k)).map(([k, q]) => ({ k, at: q.v, what: "settlement", pips: worth(q), land: landOf(q), port: q.port }));
  if (what === "settlement") {
    if (s.buildings.filter((b) => b.player === c && !b.city).length >= 5) return out;
    return [...new Set(mine.flatMap((r) => [r.a, r.b]))].filter((k) => map.corners.has(k) && free(k)).map((k) => { const q = map.corners.get(k); return { k, at: q.v, what, pips: worth(q), land: landOf(q), port: q.port }; });
  }
  if (what === "city") {
    if (s.buildings.filter((b) => b.player === c && b.city).length >= 4) return out;
    return s.buildings.filter((b) => b.player === c && !b.city).map((b) => { const q = map.corners.get(b.at); return { k: b.at, at: q.v, what, pips: worth(q), land: landOf(q), port: null }; });
  }
  if (what === "road") {
    if (mine.length >= 15) return out;
    const used = new Set(s.roads.map((r) => [r.a, r.b].sort().join("|"))), ends = new Set(mine.flatMap((r) => [r.a, r.b]));
    const joins = (k) => { const b = taken.get(k); return b ? b.player === c : ends.has(k); };
    for (const [k, e] of map.edges) if (!used.has(k) && (joins(vkey(e.a)) || joins(vkey(e.b)))) out.push({ k, a: e.a, b: e.b, what });
  }
  return out;
}
function robberSpots(s, map, board, c, friendly) {
  const seen3 = (p) => s.players[p].vp, out = [];
  for (const t of board.tiles) {
    const k = vkey(t.location);
    if (s.robber && k === vkey(s.robber)) continue;
    const hit = {};
    let kept = false;
    for (const b of s.buildings) if (map.corners.get(b.at)?.tiles.includes(t)) { hit[b.player] = (hit[b.player] || 0) + (b.city ? 2 : 1); if (friendly && seen3(b.player) <= 2) kept = true; }
    if (kept) continue;
    out.push({ k, at: t.location, what: "robber", res: TERRAIN[t.terrain] || null, n: t.number, hit, pips: TERRAIN[t.terrain] ? WAYS[t.number] || 0 : 0 });
  }
  return out;
}
/* Where a knight may send it. A knight that takes largest army moves two points first, and the friendly robber goes by points */
function knightSpots(s, map, board, c, friendly) {
  const n = s.players[c].knights + 1, holder = s.order.find((q) => s.players[q].largestArmy);
  if (!friendly || holder === c || n < 3 || (holder && n <= s.players[holder].knights)) return robberSpots(s, map, board, c, friendly);
  const players = { ...s.players, [c]: { ...s.players[c], vp: s.players[c].vp + 2 } };
  if (holder) players[holder] = { ...players[holder], vp: players[holder].vp - 2 };
  return robberSpots({ ...s, players }, map, board, c, friendly);
}
/* Everything a bot could do at this step of its turn. Before the dice only a development card can be played */
function options(s, map, { player: c, rolled, held, deck, stock }) {
  const p = s.players[c], out = [], add = (what, list) => { if (list.length) out.push({ what, spots: list }); }, roads = spots(s, map, c, "road");
  if (rolled) {
    if (can(p, PRICE.city)) add("city", spots(s, map, c, "city"));
    if (can(p, PRICE.settlement)) add("settlement", spots(s, map, c, "settlement"));
    if (can(p, PRICE.road)) add("road", roads);
    if (can(p, PRICE.dev) && deck > 0) out.push({ what: "dev", spots: [] });
  }
  for (const d of ["knight", "roadBuilding", "yearOfPlenty", "monopoly"]) {
    if (!held[d] || (d === "roadBuilding" && !roads.length) || (d === "yearOfPlenty" && tally3(stock) < 2)) continue;
    out.push({ what: d, spots: [] });
  }
  const bank = rolled ? RES.map((r) => ({ r, rate: rateOf(s, map, c, r), n: p.hand[r] || 0 })).filter((x) => x.n >= x.rate && RES.some((q) => q !== x.r && stock[q] > 0)) : [];
  if (bank.length) out.push({ what: "bank", spots: [], bank });
  return out;
}

/* The match cut into steps, one decision each. from and to are positions in its events.
   held: development cards it may play now. deck and stock: what the bank still has */
const JOINS = /^(resourcesProduced|resourcesDiscarded|setupResourcesGranted|resourceStolen|longestRoadAwarded|largestArmyAwarded|freeRoadPlaced|gameWon|playerLeft)$/;
const STEP = {
  setupSettlementPlaced: "start", setupRoadPlaced: "startRoad", diceRolled: "roll", robberMoved: "robber", knightPlayed: "knight", settlementBuilt: "settlement", cityBuilt: "city",
  roadBuilt: "road", devCardBought: "dev", monopolyPlayed: "monopoly", yearOfPlentyPlayed: "yearOfPlenty", roadBuildingPlayed: "roadBuilding", bankTradeExecuted: "bank",
  tradeProposed: "talk", turnEnded: "end",
};
function stepsOf(info, events) {
  const s = newState(info.order, info.board), out = [];
  let mover = info.order[0], bought = {}, played = false, rolled = false, deck = 25;
  events.forEach((e, i) => {
    const last = out.at(-1), kind = STEP[e.type], talk = e.type.startsWith("trade");
    if (e.type === "diceRolled") mover = e.player;
    if (last && ((talk && last.kind === "talk") || JOINS.test(e.type) || (talk && !kind))) last.to = i;
    else if (kind) {
      const c = kind === "talk" ? mover : e.player, p = s.players[c], held = {};
      for (const d of ["knight", "roadBuilding", "yearOfPlenty", "monopoly"]) held[d] = played ? 0 : Math.max(0, (p.dev[d] || 0) - (bought[d] || 0));
      out.push({ kind, player: c, from: i, to: i, turn: s.turn || (kind === "roll" ? 1 : 0), held, rolled, deck, first: e,
        stock: Object.fromEntries(RES.map((r) => [r, 19 - s.order.reduce((n, q) => n + (s.players[q].hand[r] || 0), 0)])) });
    } else if (last) last.to = i;
    if (e.type === "diceRolled") rolled = true;
    if (e.type === "devCardBought") deck--;
    if (e.type === "devCardBought" && e.card) bought[e.card] = (bought[e.card] || 0) + 1;
    if (/^(knight|monopoly|yearOfPlenty|roadBuilding)Played$/.test(e.type)) played = true;
    if (e.type === "turnEnded") { bought = {}; played = false; rolled = false; }
    applyEvent(s, e);
  });
  return out.map((x, k) => ({ ...x, k }));
}

/* Every offer made in a stretch of moves, with the answers it got */
function offersOf(events, from, to) {
  const out = [], by = new Map();
  for (let i = from; i <= to; i++) {
    const e = events[i], o = by.get(e.tradeId);
    if (e.type === "tradeProposed") { const x = { i, id: e.tradeId, by: e.player, give: e.offering, want: e.requesting, counter: e.counterTo ?? null, said: {}, deal: null }; by.set(e.tradeId, x); out.push(x); }
    else if (o && e.type === "tradeAccepted") o.said[e.player] = true;
    else if (o && e.type === "tradeRejected") o.said[e.player] = false;
    else if (o && e.type === "tradeExecuted") o.deal = e.partner;
  }
  return out;
}

/* What one bot could know: its own cards, and of the others only what was played in the open */
const through = (events, c) => events.map((e) => {
  if (e.type === "devCardBought" && e.player !== c && e.card) { const { card, ...rest } = e; return rest; }
  if (e.type === "resourceStolen" && e.player !== c && e.target !== c && e.resource) { const { resource, ...rest } = e; return rest; }
  return e;
});

/* How bots in a similar position went on to do. Weights learned from finished matches; see oddsOf */
function signs(s, map, goal) {
  const top = Math.max(1, ...s.order.map((c) => s.players[c].vp + s.players[c].hiddenVp)), late = top / goal;
  return s.order.map((c) => {
    const p = s.players[c], inc = income(s, map, c), vp = (p.vp + p.hiddenVp) / goal, kinds = Object.keys(inc.by).length / 5;
    const f = [vp, inc.free / 36, inc.all / 36, kinds, Math.min(handSize(p), 12) / 12, (devSize(p) - (p.dev.victoryPoint || 0)) / 5, p.knights / 5, p.road / 10, p.longestRoad ? 1 : 0, p.largestArmy ? 1 : 0, s.current === c ? 1 : 0];
    return [...f, ...f.map((v) => v * late)];
  });
}
if (typeof module !== "undefined") module.exports = { mapOf, spots, robberSpots, knightSpots, options, stepsOf, offersOf, through, signs, income, rateOf };
