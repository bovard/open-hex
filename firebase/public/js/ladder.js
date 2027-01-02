/* Shared by the home page and the rankings */
const RECENT_HOURS = 24; // both open on the bots that played in the last this many hours
const within = (b, hours) => !!b.last && Date.now() - when(b.last) <= hours * 36e5;
// A mode's ranked bots (bots), and every bot registered for it (full), unranked ones last
async function ladderOf(m) {
  const t = await Bots.top(m), rest = [...(await Bots.all()).values()].filter((b) => b.mode === m && !t.bots.includes(b));
  return { ...t, full: [...t.bots, ...rest.sort((a, b) => !!b.games - !!a.games || b.rating - a.rating)] };
}
function chart(t) {
  const lo = Math.floor((Math.min(...t.bots.map((b) => b.rating - (b.se || 0))) - 40) / 100) * 100, hi = Math.max(...t.bots.map((b) => b.rating + (b.se || 0))) + 12, h = (v) => (v - lo) / (hi - lo) * 100;
  let ticks = "";
  for (let v = lo; v <= hi; v += 100) ticks += `<div class="tick" style="bottom:${h(v)}%"><span>${num(v)}</span></div>`;
  return `<div class="scroll" tabindex="0" role="group" aria-label="Rating chart; the table below lists the same numbers"><div class="chart" style="--n:${t.bots.length}"><div class="plot">${ticks}${t.bots.map((b, i) => `<div class="col" style="--h:${h(b.rating)}%;--d:${i * 35}ms"><div class="bar"></div>${b.se ? `<div class="err" style="bottom:${h(b.rating - b.se)}%;height:${h(b.rating + b.se) - h(b.rating - b.se)}%"></div>` : ""}<span class="val" style="bottom:calc(${h(b.rating + (b.se || 0))}% + 3px)">${num(b.rating)}</span><div class="tip"><b>${esc(b.name)}</b><br>${b.wr}% won over ${num(b.games)} games${b.se ? `<br>Give or take ${Math.round(b.se)} points` : ""}</div></div>`).join("")}</div>
    <div class="names">${t.bots.map((b) => `<a href="${botUrl(b.id)}">${esc(b.name)}</a>`).join("")}</div></div></div><p class="note">The scale starts at ${num(lo)}. Thin lines show how far each rating could be off.</p>`;
}
