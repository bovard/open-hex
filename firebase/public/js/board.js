/* The board: original artwork, drawn as SVG. Laid out pointy-top, as players know it.
   One rule for everything on it: a matte face, a darker edge below it, and a motif cut in
   two tones of the same colour. No shading, no outlines on the land. */
const S = 50, SQ3 = Math.sqrt(3), NS = "http://www.w3.org/2000/svg", VW = 584, VH = 536;
// Player colours: face, edge
const PC = {
  red: ["#df4a3c", "#9c2a20"], blue: ["#3f7ee6", "#23509f"], white: ["#fdf9ef", "#bdb29b"], orange: ["#f3922c", "#b0610f"],
  green: ["#3fa65a", "#256b38"], brown: ["#8d6040", "#573723"],
};
const pcol = (c) => (PC[c] || ["#999", "#444"])[0];
const EDGE = "#211d1a";
// Cube coordinates to pixels: the guide's flat-top layout, turned 30 degrees
function hexXY(h) {
  const fx = 1.5 * h.x, fy = -(SQ3 / 2 * h.x + SQ3 * h.y);
  return [S * (fx * SQ3 / 2 - fy / 2), S * (fx / 2 + fy * SQ3 / 2)];
}
function vertXY(v) {
  const { x, y, z } = v;
  const hs = x + y + z === 1 ? [[x, y - 1], [x - 1, y], [x, y]] : [[x - 1, y], [x, y - 1], [x - 1, y - 1]];
  const ps = hs.map(([a, b]) => hexXY({ x: a, y: b }));
  return [(ps[0][0] + ps[1][0] + ps[2][0]) / 3, (ps[0][1] + ps[1][1] + ps[2][1]) / 3];
}
const corner = (cx, cy, r, i) => [cx + r * Math.cos(Math.PI / 180 * (60 * i + 30)), cy + r * Math.sin(Math.PI / 180 * (60 * i + 30))];
const corners = (cx, cy, r) => [0, 1, 2, 3, 4, 5].map((i) => corner(cx, cy, r, i).map((n) => n.toFixed(1)).join(",")).join(" ");
// A hexagon cut by hand: soft corners, no two quite alike, the same one every time
function cutHex(cx, cy, r, seed) {
  const off = (k) => ((Math.sin(seed * 91.7 + k * 47.3) * 9973) % 1) * 1.1;
  const p = [0, 1, 2, 3, 4, 5].map((i) => corner(cx, cy, r, i).map((n, k) => n + off(i * 2 + k)));
  const to = (a, b, d) => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]); return [a[0] + (b[0] - a[0]) * d / l, a[1] + (b[1] - a[1]) * d / l]; };
  const f = (q) => q.map((n) => n.toFixed(1)).join(" ");
  return p.map((c, i) => `${i ? "L" : "M"}${f(to(c, p[(i + 5) % 6], 7))}Q${f(c)} ${f(to(c, p[(i + 1) % 6], 7))}`).join("") + "z";
}

const ear = (x, y, r, s = 1) => `<g transform="translate(${x} ${y}) rotate(${r}) scale(${s})"><path d="M-1.200 2h2.400v18h-2.400z" fill="var(--k)"/><path d="M0-15l2.800 5L0-5.500-2.800-10zM-1-5l-5.500-4.500L-5-3-1 0zM1-5l5.500-4.500L5-3 1 0zM-1 1l-5.500-4.500L-5 3-1 6zM1 1l5.500-4.500L5 3 1 6zM-1 7l-5.500-4.500L-5 9-1 12zM1 7l5.500-4.500L5 9 1 12z" fill="var(--l)"/></g>`;
const pine = (x, y, s, o = 1) => `<path transform="translate(${x} ${y}) scale(${s})" opacity="${o}" d="M-2 17v-5h-9.500l5.800-7.500h-3.600l5.300-7.200h-3L0-17 7-4.800H4l5.500 7.300H5.800L11.500 12H2v5z" fill="var(--k)"/>`;
const bricks = [[-17, 8], [-5.500, 8.500], [6, 8], [-11.500, 0], [0, -.5], [-5.800, -8.500]].map(([x, y]) => `<path d="M${x} ${y}h10.500v7h-10.500z" fill="var(--k)"/><path d="M${x} ${y}h10.500v4.800h-10.500z" fill="var(--l)"/>`).join("");
const SPRITE = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
<symbol id="i-wood" viewBox="-20 -20 40 40">${pine(-11.500, 4, .72, .5)}${pine(11.500, 4, .72, .5)}${pine(0, 0, 1.050)}</symbol>
<symbol id="i-brick" viewBox="-20 -20 40 40">${bricks}</symbol>
<symbol id="i-sheep" viewBox="-20 -20 40 40"><path d="M-7 7h3.400v9H-7zM-1.500 7h3.400v9h-3.400zM5 7h3.400v9H5zM10 6h3.400v9H10z" fill="var(--k)"/><path d="M-8-6l4-5 6 1 5-2 5 4 4 2 1 6-3 4 0 4-6 2-5-2-6 2-5-3-3 0-1-6z" fill="var(--l)"/><path d="M-9.500-9l-7 2-2.500 5 2.500 4.500 5 .5 4-4z" fill="var(--k)"/></symbol>
<symbol id="i-wheat" viewBox="-20 -20 40 40">${ear(-10, 2, -17, .82)}${ear(10, 2, 17, .82)}${ear(0, -2, 0, 1.050)}</symbol>
<symbol id="i-ore" viewBox="-20 -20 40 40"><path d="M-18 14l3-12 7-5 4-9 8-4 7 8 2 8 5 6 1 8z" fill="var(--k)"/><path d="M-4-12l8-4 7 8-6 4-8-1zM-15 2l7-5 5 3-2 7-9 2zM5 4l8-4 5 6-4 5-8-1z" fill="var(--l)"/></symbol>
<symbol id="i-desert" viewBox="-20 -20 40 40"><path d="M-3.500 17v-9H-9l-4-4v-9h5v7h4.500v-14l3.500-3 3.500 3v10H8v-8h5v9l-4 4H3.500v13z" fill="var(--k)"/><path d="M-18 17h36v2.500h-36z" fill="var(--k)" opacity=".5"/></symbol>
<symbol id="i-back" viewBox="-20 -20 40 40"><path d="M0-13l11.300 6.500v13L0 13l-11.300-6.500v-13z" fill="none" stroke="var(--l)" stroke-width="3.500" stroke-linejoin="round"/></symbol>
<symbol id="i-knight" viewBox="-20 -20 40 40"><g fill="#c4c7cb" stroke="#393645" stroke-width="1.8"><ellipse cy="12" rx="12" ry="5" fill="#96969f"/><rect x="-10" y="-5" width="20" height="18" rx="8"/><circle cy="-8" r="9"/></g></symbol>
<symbol id="i-army" viewBox="-20 -20 40 40"><g transform="translate(-12 -4) scale(.61)"><g fill="#c4c7cb" stroke="#393645" stroke-width="1.8"><ellipse cy="12" rx="12" ry="5" fill="#96969f"/><rect x="-10" y="-5" width="20" height="18" rx="8"/><circle cy="-8" r="9"/></g></g><g transform="translate(12 -4) scale(.61)"><g fill="#c4c7cb" stroke="#393645" stroke-width="1.8"><ellipse cy="12" rx="12" ry="5" fill="#96969f"/><rect x="-10" y="-5" width="20" height="18" rx="8"/><circle cy="-8" r="9"/></g></g><g transform="translate(0 6) scale(.61)"><g fill="#c4c7cb" stroke="#393645" stroke-width="1.8"><ellipse cy="12" rx="12" ry="5" fill="#96969f"/><rect x="-10" y="-5" width="20" height="18" rx="8"/><circle cy="-8" r="9"/></g></g></symbol>
<symbol id="i-dev" viewBox="-20 -20 40 40"><circle r="18" fill="#54bade" stroke="#fff" stroke-width="2"/><path d="M-16 6Q0-4 16 5A17 17 0 0 1-16 6" fill="#a6d43e"/><g transform="rotate(42)" stroke="#37263a" stroke-width="1.6"><rect x="-3" y="-9" width="6" height="25" rx="2" fill="#bc5426"/><path d="M-12-13H7l6 7-8-2v3h-17z" fill="#e2e6ec"/></g></symbol>
<symbol id="i-victoryPoint" viewBox="-20 -20 40 40"><text x="0" y="-6" text-anchor="middle" font-family="system-ui" font-size="15" font-weight="900" fill="#fff">+1</text><path fill="#c8edff" d="M-10-3H10Q10 8 2 10V14H9V18H-9V14H-2V10Q-10 8-10-3"/><path fill="none" stroke="#c8edff" stroke-width="3" d="M-9-1H-16Q-16 7-6 7M9-1H16Q16 7 6 7"/></symbol>
<symbol id="i-roadBuilding" viewBox="-20 -20 40 40"><text x="0" y="-5" text-anchor="middle" font-family="system-ui" font-size="15" font-weight="900" fill="#fff">&#215;2</text><path fill="#606573" stroke="#eee" d="M-6-2H6V19H-6Z"/><path stroke="white" stroke-width="2" stroke-dasharray="4 3" d="M0 0V18"/></symbol>
<symbol id="i-yearOfPlenty" viewBox="-20 -20 40 40"><text x="0" y="-6" text-anchor="middle" font-family="system-ui" font-size="15" font-weight="900" fill="#fff">+2</text><g fill="#1477b1" stroke="#b3efff" stroke-width="1.5"><rect x="-15" y="-3" width="18" height="21" rx="2" transform="rotate(-12)"/><rect x="-2" y="-4" width="18" height="22" rx="2"/></g><text x="3" y="13" font-size="17" font-weight="bold" fill="white">?</text></symbol>
<symbol id="i-monopoly" viewBox="-20 -20 40 40"><g transform="translate(0 -15) scale(.8)"><g fill="#1477b1" stroke="#b3efff" stroke-width="1.5"><rect x="-15" y="-3" width="18" height="21" rx="2" transform="rotate(-12)"/><rect x="-2" y="-4" width="18" height="22" rx="2"/></g></g><path fill="#b5ed78" d="M-5 6L0 0 5 6H2V10H-2V6Z"/><g fill="white"><circle cx="-11" cy="12" r="5"/><circle cx="11" cy="12" r="5"/><circle cy="15" r="5"/></g></symbol>
<symbol id="i-road" viewBox="-20 -20 40 40"><path d="M-15 9L-3-5 5 3 15-9" fill="none" stroke="currentColor" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/></symbol>
<symbol id="i-eye" viewBox="-20 -20 40 40"><path d="M-17 0C-10-13 10-13 17 0 10 13-10 13-17 0z" fill="none" stroke="currentColor" stroke-width="3.200" stroke-linejoin="round"/><circle r="5" fill="currentColor"/></symbol>
<symbol id="logo" viewBox="0 0 40 40"><path d="M27 7.900L20 3.800 6 11.900v16.200l14 8.100 14-8.100V18" fill="none" stroke="currentColor" stroke-width="6" stroke-linejoin="round" stroke-linecap="round"/><circle cx="32.500" cy="9.500" r="4" fill="var(--pip,currentColor)"/></symbol>
</defs></svg>`;
document.body.insertAdjacentHTML("afterbegin", SPRITE);
const icon = (id, cls = "") => `<svg class="ic ${cls}" viewBox="0 0 40 40" aria-hidden="true"><use href="#i-${id}"/></svg>`;

// Paper grain, made once; it takes the plastic look off flat colour
const GRAIN = (() => {
  const c = document.createElement("canvas"), n = c.width = c.height = 180, x = c.getContext("2d"), d = x.createImageData(n, n);
  for (let i = 0; i < d.data.length; i += 4) { const v = Math.random(); d.data[i] = d.data[i + 1] = d.data[i + 2] = v > .5 ? 255 : 0; d.data[i + 3] = Math.abs(v - .5) * 38; }
  x.putImageData(d, 0, 0);
  return c.toDataURL();
})();

/* Pieces: the same block cut in five shapes */
const HOUSE = "M-10 9V-3L0-12.500 10-3V9z", CITY = "M-15.500 10.500V-4l7.800-9.500L0-4v2h14.500v12.500z";
const PAWN = "M-11 14c0-7 4.500-9 6-15.500a8 8 0 1 1 10 0C6.500 5 11 7 11 14z";
const block = (d, face, side, edge = EDGE) => `<g stroke="${edge}" stroke-width="3.800" stroke-linejoin="round" fill="${side}"><path d="${d}" transform="translate(0 4)"/><path d="${d}"/></g><path d="${d}" transform="translate(0 4)" fill="${side}"/><path d="${d}" transform="translate(0 2)" fill="${side}"/><path d="${d}" fill="${face}"/>`;
const building = (city, color) => { const [c, d] = PC[color] || ["#999", "#444"]; return block(city ? CITY : HOUSE, c, d); };
const ROAD = S * .66; // length of a road piece; it lies along x until turned
const roadArt = (color) => { const [c, d] = PC[color] || ["#999", "#444"], h = ROAD / 2; return `<g stroke-linecap="round"><path d="M${-h} 0H${h}M${-h} 2.500H${h}" stroke="${EDGE}" stroke-width="12"/><path d="M${-h} 2.500H${h}" stroke="${d}" stroke-width="8.200"/><path d="M${-h} 0H${h}" stroke="${c}" stroke-width="8.200"/></g>`; };
const roadAt = (r) => { const a = vertXY(r.va), b = vertXY(r.vb); let turn = Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI; if (turn > 90) turn -= 180; if (turn <= -90) turn += 180; return { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, turn }; };
const mapRoads = (roads) => roads.map((r) => { const q = roadAt(r); return `<g transform="translate(${q.x} ${q.y}) rotate(${q.turn})">${roadArt(r.player)}</g>`; }).join("");
const pips = (n) => 6 - Math.abs(7 - n);
const token = (n, x, y) => {
  const ink = n === 6 || n === 8 ? "#b23526" : "#2b2622", k = pips(n);
  return `<g class="tok"><circle cx="${x}" cy="${y + 2.600}" r="17.500" fill="#bda877"/><circle cx="${x}" cy="${y}" r="17.500" fill="#fcf5e3"/><text x="${x}" y="${y + 6}" text-anchor="middle" font-size="22" font-weight="700" letter-spacing="-.8" fill="${ink}">${n}</text>${Array.from({ length: k }, (_, i) => `<circle cx="${x + (i - (k - 1) / 2) * 4.200}" cy="${y + 11.500}" r="1.450" fill="${ink}"/>`).join("")}</g>`;
};

function svgEl(markup) {
  const g = document.createElementNS(NS, "g");
  g.innerHTML = markup;
  return g.firstElementChild;
}
const layer = (cls, body, label) => `<svg class="layer ${cls}" viewBox="${-VW / 2} ${-VH / 2} ${VW} ${VH}" ${label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"'}>${body}</svg>`;

class Board {
  constructor(el) { this.el = el; this.pieces = new Map(); }

  load(board) {
    this.board = board;
    this.pieces.clear();
    this.robberAt = null;
    const at = board.tiles.map((t) => ({ t, p: hexXY(t.location) }));
    const island = (w, color, extra = "") => `<g fill="${color}" stroke="${color}" stroke-width="${w}" stroke-linejoin="round" ${extra}>${at.map(({ p }) => `<polygon points="${corners(p[0], p[1], S)}"/>`).join("")}</g>`;
    // Depth lines around the coast, as on an old sea chart
    const chart = [[96, 93], [64, 61], [38, 35]].map(([a, b]) => island(a, "var(--shore)") + island(b, "var(--sea)")).join("");
    this.ports = (board.ports || []).map((pt) => {
      const [a, b] = pt.vertices.map(vertXY), mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, d = Math.hypot(mx, my);
      return { ...pt, a, b, x: mx + mx / d * 43, y: my + my / d * 41, keys: pt.vertices.map(vkey) };
    });
    const pier = (p, [x, y]) => `<path class="pier" d="M${x} ${y}L${x + (p.x - x) * .62} ${y + (p.y + 8 - y) * .62}"/>`;
    const ships = this.ports.map((p, i) => `<g transform="translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})"><g class="ship" data-port="${i}" style="--d:${-i * .7}s">
      <path d="M-1.500-31h3V16h-3z" fill="#5a3d28"/><path d="M1-31l11 3.500L1-24z" class="${p.resource ? `land-${p.resource}` : ""}" fill="${p.resource ? "var(--f)" : "#cb473c"}"/>
      <path d="M-18 13h36c-1 7-5 10-9 10H-9c-4 0-8-3-9-10z" fill="#5a3d28"/><path d="M-18 13h36l-1.500 4.500h-33z" fill="#8d6443"/>
      <path d="M-18-22Q0-26 18-22 22-6 18 10 0 6-18 10-14-6-18-22z" fill="#fcf5e3"/>
      ${p.resource ? `<g class="land-${p.resource}"><path d="M-18-22Q0-26 18-22 20-14 19.800-5.500 0-9-15.800-5.500-15-14-18-22z" fill="var(--f)"/><use href="#i-${p.resource}" x="-7.500" y="-23.500" width="17" height="17"/></g><text x="1" y="6.500" text-anchor="middle" font-size="14" font-weight="700" letter-spacing="-.3" fill="#2b2622">${Number(p.rate)}:1</text>`
        : `<text x="1" y="-.5" text-anchor="middle" font-size="19" font-weight="700" letter-spacing="-.6" fill="#2b2622">${Number(p.rate)}:1</text>`}</g></g>`).join("");
    const tiles = at.map(({ t, p: [x, y] }, i) => {
      const n = t.number, res = TERRAIN[t.terrain] || "desert", big = n ? 33 : 46;
      const face = cutHex(x, y, S - 2.800, i + 1);
      return `<g class="tile land-${res}" data-i="${i}" data-n="${n || ""}" data-h="${vkey(t.location)}" style="--d:${i * 24}ms"><path d="${face}" transform="translate(0 3.500)" fill="var(--s)"/>
        <g class="top"><path class="face" d="${face}" fill="var(--f)"/><path d="${face}" fill="url(#grain)"/><use href="#i-${res}" x="${x - big / 2}" y="${n ? y - 41 : y - big / 2}" width="${big}" height="${big}"/>${n ? token(n, x, y + 13) : ""}</g></g>`;
    }).join("");
    this.el.innerHTML = layer("water-l", `${chart}<g class="ports">${this.ports.map((p) => pier(p, p.a) + pier(p, p.b)).join("")}${ships}</g>`)
      + layer("land-l", `<defs><pattern id="grain" width="90" height="90" patternUnits="userSpaceOnUse"><image href="${GRAIN}" width="90" height="90"/></pattern></defs>${island(15, "var(--sand-d)", 'transform="translate(0 5)"')}${island(15, "var(--sand)")}<g class="tiles">${tiles}</g>`, "Game board")
      + layer("piece-l", `<g class="glow"></g><g class="roads"></g><g class="builds"></g><g class="spot"></g><g class="robber" style="opacity:0"><g transform="scale(.95)">${block(PAWN, "#34302d", "#171412", "#fcf5e3")}</g></g>`);
    this.svg = this.el.querySelector(".piece-l");
    this.land = this.el.querySelector(".land-l");
    this.rob = this.svg.querySelector(".robber");
  }

  // Draw what the state holds. Returns the pieces that were not there before
  render(state) {
    const want = new Map(), fresh = [];
    for (const r of state.roads) want.set(`r${r.a}|${r.b}`, r);
    for (const b of state.buildings) want.set(`b${b.at}${b.city ? "c" : ""}`, b);
    for (const [k, el] of this.pieces) if (!want.has(k)) { el.remove(); this.pieces.delete(k); }
    for (const [k, o] of want) {
      if (this.pieces.has(k)) continue;
      const road = k[0] === "r", p = road ? roadAt(o) : null, [x, y] = road ? [p.x, p.y] : vertXY(o.v);
      const el = svgEl(`<g class="pc" data-p="${o.player}" data-k="${k}" transform="translate(${x} ${y})${road ? ` rotate(${p.turn})` : ""}"><g>${road ? roadArt(o.player) : building(o.city, o.player)}</g></g>`);
      this.svg.querySelector(road ? ".roads" : ".builds").append(el);
      this.pieces.set(k, el);
      fresh.push(el);
    }
    if (state.robber) this.robber(state.robber);
    return fresh;
  }

  // The robber lifts, crosses the board and comes down; its tile then goes quiet
  robber(to, ms) {
    const key = vkey(to), from = this.robberAt, [x, y] = hexXY(to).map((n, i) => n + (i ? 4 : -30));
    if (from?.key === key) return Promise.resolve();
    this.robberAt = { key, x, y };
    this.rob.style.opacity = 1;
    this.rob.style.transform = `translate(${x}px,${y}px)`;
    const quiet = () => { for (const t of this.land.querySelectorAll(".tile")) t.classList.toggle("blocked", t.dataset.h === this.robberAt.key); };
    this.rob.getAnimations().forEach((a) => a.cancel());
    if (!ms || !from) { quiet(); return Promise.resolve(); }
    const mid = (k, up, s) => `translate(${from.x + (x - from.x) * k}px,${from.y + (y - from.y) * k - up}px) scale(${s})`;
    for (const t of this.land.querySelectorAll(".blocked")) t.classList.remove("blocked");
    return this.rob.animate([
      { transform: mid(0, 0, 1), easing: "cubic-bezier(.3,0,.4,1)" }, { transform: mid(0, 24, 1.18), offset: .22, easing: "cubic-bezier(.5,0,.3,1)" },
      { transform: mid(1, 24, 1.18), offset: .78, easing: "cubic-bezier(.6,0,1,1)" }, { transform: mid(1, 0, 1) },
    ], { duration: ms }).finished.then(quiet, quiet);
  }

  // A piece coming down: squash, and a ring around it so the eye finds it
  thump(el) {
    const [x, y] = el.getAttribute("transform").match(/-?[\d.]+(e-?\d+)?/g).map(Number);
    el.firstElementChild.animate([{ transform: "scale(1.12,.78)" }, { transform: "scale(.96,1.08)", offset: .45 }, { transform: "none" }], { duration: 260, easing: "ease-out" });
    this.svg.querySelector(".spot").innerHTML = `<circle cx="${x}" cy="${y}" r="26"/>`;
  }

  // Lift the tiles a roll pays out on. Returns where they are, across the page
  roll(total) {
    for (const t of this.land.querySelectorAll(".tile.hit")) t.classList.remove("hit");
    if (!total) return [];
    void this.land.getBoundingClientRect();
    return [...this.land.querySelectorAll(`.tile[data-n="${Number(total)}"]:not(.blocked)`)].map((t) => { t.classList.add("hit"); const r = t.getBoundingClientRect(); return r.left + r.width / 2 + scrollX; });
  }

  // Which tiles a building touches
  around(at) {
    const [bx, by] = vertXY(at);
    return this.board.tiles.filter((t) => { const [x, y] = hexXY(t.location); return Math.hypot(bx - x, by - y) < S * 1.1; });
  }
  // Where each produced card comes from: [{color, res, n, xy}]
  sources(state, total) {
    return state.buildings.flatMap((b) => this.around(b.v)
      .filter((t) => t.number === total && TERRAIN[t.terrain] && !(state.robber && vkey(state.robber) === vkey(t.location)))
      .map((t) => ({ color: b.player, res: TERRAIN[t.terrain], n: b.city ? 2 : 1, xy: hexXY(t.location) })));
  }

  // A point on the board, in page pixels
  page([x, y]) {
    const r = this.svg.getBoundingClientRect();
    return [r.left + scrollX + (x + VW / 2) / VW * r.width, r.top + scrollY + (y + VH / 2) / VH * r.height];
  }
  get scale() { return this.svg.getBoundingClientRect().width / VW; }

  focus(color) {
    this.el.classList.toggle("focus", !!color);
    for (const el of this.pieces.values()) el.classList.toggle("on", el.dataset.p === color);
  }

  // A still, small board for previews
  static picture(board, state) {
    const at = board.tiles.map((t, i) => ({ t, i, p: hexXY(t.location) }));
    return `<svg viewBox="-236 -216 472 436" aria-hidden="true"><g fill="var(--sand)" stroke="var(--sand)" stroke-width="13" stroke-linejoin="round">${at.map(({ p }) => `<polygon points="${corners(p[0], p[1], S)}"/>`).join("")}</g>
      ${at.map(({ t, i, p }) => `<g class="land-${TERRAIN[t.terrain] || "desert"}"><path d="${cutHex(p[0], p[1], S - 2.500, i + 1)}" fill="var(--f)"/>${t.number ? `<text x="${p[0]}" y="${p[1] + 9}" text-anchor="middle" font-size="26" font-weight="700" fill="#211d1a" opacity=".62">${t.number}</text>` : ""}</g>`).join("")}
      ${state ? mapRoads(state.roads) + state.buildings.map((b) => `<g transform="translate(${vertXY(b.v)}) scale(1.150)">${building(b.city, b.player)}</g>`).join("") : ""}</svg>`;
  }
}
