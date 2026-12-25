/* What the board sounds like: wood, paper and stone on a table, and one soft bell for points.
   Every sound is in one file, fetched only once the page may be heard. */
const Sound = (() => {
  // Where each begins in audio/board.mp3, and its length in seconds. Those heard often have several takes
  const AT = {
    dice: [[0.12, 0.1], [0.34, 0.055], [0.515, 0.06]], slide: [[0.695, 0.26], [1.075, 0.26], [1.455, 0.26]],
    card: [[1.835, 0.13], [2.085, 0.13], [2.335, 0.13]], wood: [[2.585, 0.2]], brick: [[2.905, 0.18]], sheep: [[3.205, 0.2]],
    wheat: [[3.525, 0.3]], ore: [[3.945, 0.2]], house: [[4.265, 0.2], [4.585, 0.2], [4.905, 0.2]],
    road: [[5.225, 0.16], [5.505, 0.16], [5.785, 0.16]], city: [[6.065, 0.42], [6.605, 0.42]], lift: [[7.145, 0.3]],
    flip: [[7.565, 0.28], [7.965, 0.28]], knight: [[8.365, 0.65]], hammer: [[9.135, 0.5]], plenty: [[9.755, 1.1]],
    monopoly: [[10.975, 0.95]], robber: [[12.045, 0.45]], steal: [[12.615, 0.22]], discard: [[12.955, 0.4]], coin: [[13.475, 0.32]],
    longroad: [[13.915, 1.75]], army: [[15.785, 1.6]], win: [[17.505, 2.6]], confetti: [[20.225, 1.1]], note: [[21.445, 1.1]],
    turn: [[22.665, 0.1]], leave: [[22.885, 0.45]], deal: [[23.455, 0.85]], click: [[24.425, 0.07]],
  };
  // How loud each is next to the others: what happens every turn stays under what happens once a game
  const LEVEL = {
    dice: .5, slide: .16, card: .26, wood: .3, brick: .22, sheep: .5, wheat: .16, ore: .16, house: .75, road: .55, city: 1, lift: .14, flip: .3,
    knight: .35, hammer: .5, plenty: .25, monopoly: .4, robber: .95, steal: .4, discard: .4, coin: .25, longroad: .8, army: .65, win: .95,
    confetti: .3, note: .4, turn: .14, leave: .4, deal: .35, click: .2,
  };
  const STEADY = /note|longroad|army|win/; // in tune, so never bent. The rest differ a little each time
  const SCALE = [0, 2, 4, 7, 9], NOTE = -5; // G major without its two tense notes; the bell was recorded on C
  const VOICES = 28;
  let ctx = null, out = null, data = null, want = "on";
  const live = new Set(), last = {}, take = {};
  try { want = localStorage.getItem("sound") || "on"; } catch {}
  const ready = () => want === "on" && ctx?.state === "running" && !!data;
  const told = () => document.dispatchEvent(new CustomEvent("sound"));

  // Sound is on from the start, but most browsers keep a page quiet until it is clicked or typed in
  function start() {
    if (!ctx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return false;
      ctx = new Ctx({ latencyHint: "interactive" });
      ctx.onstatechange = () => { if (ctx.state === "running") load(); told(); };
      // Many things can land at once: the limiter keeps their sum from distorting
      const soft = ctx.createDynamicsCompressor();
      soft.threshold.value = -14; soft.ratio.value = 6; soft.attack.value = .003; soft.release.value = .16;
      out = ctx.createGain(); out.gain.value = 1.8;
      out.connect(soft).connect(ctx.destination);
    }
    return true;
  }
  const load = () => wake.file ||= fetch("/audio/board.mp3").then((r) => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
    .then((b) => new Promise((ok, no) => { ctx.decodeAudioData(b, ok, no); })).then((d) => { data = d; told(); }).catch(() => { wake.file = null; });
  function wake() {
    if (want !== "on" || !start()) return Promise.resolve();
    const run = ctx.state === "running" || document.hidden ? null : ctx.resume().catch(() => {});
    return Promise.all([run, load()]);
  }

  // x: -1 left to 1 right. after: seconds from now. bend: 1 is as recorded. keep: hush() leaves it alone
  function play(name, { gain = 1, x = 0, after = 0, bend = 1, keep = false } = {}) {
    if (!ready() || document.hidden || !AT[name]) return;
    const at = ctx.currentTime + Math.max(0, after);
    // Two of the same in the same instant are only louder, not clearer
    if (!STEADY.test(name) && Math.abs(at - (last[name] ?? -1)) < .015) return;
    if (live.size >= VOICES) return;
    last[name] = at;
    const i = take[name] = AT[name].length > 1 ? ((take[name] ?? 0) + 1 + Math.floor(Math.random() * (AT[name].length - 1))) % AT[name].length : 0;
    const src = ctx.createBufferSource(), g = ctx.createGain(), pan = ctx.createStereoPanner?.();
    src.buffer = data;
    src.playbackRate.value = bend * (STEADY.test(name) ? 1 : .96 + Math.random() * .08);
    g.gain.value = LEVEL[name] * gain * (STEADY.test(name) ? 1 : .88 + Math.random() * .24);
    if (pan) { pan.pan.value = Math.max(-1, Math.min(1, x)) * .55; src.connect(g).connect(pan).connect(out); } else src.connect(g).connect(out);
    const one = { src, g, at, keep };
    live.add(one);
    src.onended = () => live.delete(one);
    src.start(at, ...AT[name][i]);
  }
  // A step up the scale is a step up in points
  function note(step, o = {}) {
    const n = SCALE.length, semis = NOTE + SCALE[((step % n) + n) % n] + 12 * Math.floor(step / n);
    play("note", { ...o, bend: 2 ** (semis / 12) });
  }
  // What was coming is called off, and what is sounding fades
  function hush() {
    if (!ctx) return;
    const now = ctx.currentTime;
    for (const v of live) {
      if (v.keep) continue;
      if (v.at <= now) v.g.gain.setTargetAtTime(0, now, .03);
      try { v.src.stop(v.at > now ? 0 : now + .15); } catch {}
    }
  }
  // Chrome lets a page be heard from the moment the button goes down, so what counts is how it was before that
  let pressed = null;
  for (const on of ["pointerdown", "keydown"]) document.addEventListener(on, () => { pressed = ready(); }, true);
  async function toggle() {
    const on = !(pressed ?? ready());
    pressed = null;
    want = on ? "on" : "off";
    try { localStorage.setItem("sound", want); } catch {}
    if (!on) for (const v of live) { try { v.src.stop(); } catch {} }
    told();
    if (on) { await wake(); note(2, { keep: true }); note(4, { after: .09, keep: true }); }
  }
  // Nothing plays on in a tab nobody is looking at
  document.addEventListener("visibilitychange", () => { if (ctx) (document.hidden ? ctx.suspend() : ctx.resume()).catch(() => {}); });
  // The first click or key anywhere will do. The speaker button and its key decide for themselves
  for (const on of ["click", "keydown"]) document.addEventListener(on, (e) => { if (e.key !== "m" && !e.target.closest?.("[data-a=sound]")) wake(); }, true);
  // On a page reached from another of ours, browsers often allow it straight away
  if (want === "on" && start() && ctx.state === "running") load();
  return { play, note, hush, wake, toggle, ready, get waiting() { return want === "on" && !!ctx && ctx.state !== "running" && !document.hidden; } };
})();
