// One ornament per chapter, each one a real post-quantum fact from /api/ornaments (BRIEF-UI2). They scroll with their
// section (no fixed layer), reveal when the section enters, and say what they are in a tiny mono caption. With no API
// they stay as static line work and the caption says "live data unavailable": no number is ever made up.
//   hero   1,024 ticks around the halo = the demo agent's 1,024 one-time WOTS+ keys; used ones lit, the next one pulses
//   eye    67 hash chains around the iris, each walked to the depth of the last real signature's digit
//   tree   the Merkle path of that signature: leaf, 10 auth-path nodes, root
//   kill   rings around the guardian that flare only when the fork reports a new reverted attack
//   finale the single star: attacks reverted, days trading, leaves left
const NS = "http://www.w3.org/2000/svg";
const TAU = Math.PI * 2;
// style goes through the CSSOM: the page CSP blocks style attributes
const el = (tag, attrs = {}, parent) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "style") for (const decl of String(v).split(";")) { const [p, val] = decl.split(":"); if (p && val) e.style.setProperty(p.trim(), val.trim()); }
    else e.setAttribute(k, v);
  }
  if (parent) parent.append(e);
  return e;
};
const num = (x) => Number(x).toLocaleString("en-US");
const UNAVAILABLE = "live data unavailable";

/** An SVG that covers an object-fit: cover image exactly (viewBox = the image's own pixels), so ornaments sit on the art. */
function anchored(img, w, h, ox, oy, cls) {
  const svg = el("svg", { viewBox: `0 0 ${w} ${h}`, class: "orn " + cls, "aria-hidden": "true", focusable: "false" });
  const place = () => {
    const box = img.parentElement.getBoundingClientRect(), host = svg.parentElement?.getBoundingClientRect();
    if (!host || !box.width) return;
    const s = Math.max(box.width / w, box.height / h), rw = w * s, rh = h * s;
    // layout box only (offsets are unscaled): the zoom transforms of the chapter apply to the svg like to the art
    const left = img.parentElement.offsetLeft + (img.parentElement.offsetWidth - rw) * ox, top = img.parentElement.offsetTop + (img.parentElement.offsetHeight - rh) * oy;
    svg.style.left = left + "px"; svg.style.top = top + "px"; svg.style.width = rw + "px"; svg.style.height = rh + "px";
  };
  new ResizeObserver(place).observe(img.parentElement);
  return { svg, place };
}

// ------------------------------------------------------------------ hero: the key ring
function ticksPath(cx, cy, r, total, pick, len) {
  let d = "";
  for (let i = 0; i < total; i++) {
    if (!pick(i)) continue;
    const a = (i / total) * TAU - Math.PI / 2, l = len(i);
    const c = Math.cos(a), s = Math.sin(a);
    d += `M${(cx + c * r).toFixed(1)} ${(cy + s * r).toFixed(1)}L${(cx + c * (r + l)).toFixed(1)} ${(cy + s * (r + l)).toFixed(1)}`;
  }
  return d;
}
const tickLen = (k) => (i) => (i % 128 === 0 ? 16 * k : i % 32 === 0 ? 10 * k : i % 8 === 0 ? 6 * k : 3 * k);
export function heroRing(svg, { cx, cy, r, k = 1 }, data) {
  svg.replaceChildren();
  const total = data?.total || 1024;
  const used = new Set(data?.usedLeaves || []);
  el("circle", { cx, cy, r: r - 4 * k, fill: "none", stroke: "#c9a45c", "stroke-width": 0.8 * k, opacity: 0.5, class: "o-draw", pathLength: 1 }, svg);
  el("path", { d: ticksPath(cx, cy, r, total, (i) => !used.has(i), tickLen(k)), fill: "none", stroke: "#c9a45c", "stroke-width": 1.1 * k, opacity: data ? 0.34 : 0.45, class: "o-fade" }, svg);
  if (data) {
    el("path", { d: ticksPath(cx, cy, r, total, (i) => used.has(i), (i) => tickLen(k)(i) + 10 * k), fill: "none", stroke: "#e8c77e", "stroke-width": 2.4 * k, class: "o-fade lit" }, svg);
    const a = (data.next / total) * TAU - Math.PI / 2;
    el("circle", { cx: cx + Math.cos(a) * (r + 22 * k), cy: cy + Math.sin(a) * (r + 22 * k), r: 5 * k, fill: "#e8c77e", class: "o-pulse" }, svg);
  }
  return svg;
}
export const heroCaption = (d) => (d ? `${num(d.total)} one-time keys · ${num(d.used)} used · next: leaf ${num(d.next)}` : `1,024 one-time keys · ${UNAVAILABLE}`);

// ------------------------------------------------------------------ eye: one WOTS+ signature as 67 hash chains
function eyeRing(svg, { cx, cy, r0, r1 }, data) {
  svg.replaceChildren();
  el("circle", { cx, cy, r: r1 + 18, fill: "none", stroke: "#c9a45c", "stroke-width": 1.4, opacity: 0.7, class: "o-draw", pathLength: 1 }, svg);
  const g = el("g", { class: "o-fade" }, svg);
  const W = 16, seg = (r1 - r0) / (W - 1);
  for (let i = 0; i < 67; i++) {
    const a = (i / 67) * TAU - Math.PI / 2, c = Math.cos(a), s = Math.sin(a);
    const depth = data ? data.digits[i] : 0;
    el("line", { x1: cx + c * r0, y1: cy + s * r0, x2: cx + c * r1, y2: cy + s * r1, stroke: "#c9a45c", "stroke-width": 1.2, opacity: 0.22 }, g);
    if (depth > 0) el("line", { x1: cx + c * r0, y1: cy + s * r0, x2: cx + c * (r0 + seg * depth), y2: cy + s * (r0 + seg * depth), stroke: "#e8c77e", "stroke-width": 3.2, "stroke-linecap": "round", class: "chain", style: `--d:${(i % 23) * 18}ms` }, g);
  }
  // the four-point star on the iris
  el("path", { d: `M${cx} ${cy - 46}L${cx + 6} ${cy - 6}L${cx + 46} ${cy}L${cx + 6} ${cy + 6}L${cx} ${cy + 46}L${cx - 6} ${cy + 6}L${cx - 46} ${cy}L${cx - 6} ${cy - 6}Z`, fill: "#e8c77e", class: "o-pulse" }, svg);
}
const eyeCaption = (d) => (d ? `a hash-based signature: 67 chains, no elliptic curve · leaf ${num(d.leaf)}` : `a hash-based signature: 67 chains, no elliptic curve · ${UNAVAILABLE}`);

// ------------------------------------------------------------------ key tree: the Merkle path of that signature
function merkle(svg, data) {
  svg.replaceChildren();
  const H = 10, W = 1000, top = 26, row = 30, xOf = (L, i) => ((i + 0.5) / 2 ** L) * W;
  const y = (L) => top + L * row;
  const faint = el("g", { stroke: "#c9a45c", "stroke-width": 1, opacity: 0.22, fill: "none" }, svg);
  for (let L = 1; L <= 6; L++) for (let i = 0; i < 2 ** L; i++) el("line", { x1: xOf(L - 1, i >> 1), y1: y(L - 1), x2: xOf(L, i), y2: y(L) }, faint);
  // 1,024 leaves as a hairline comb at the bottom
  let d = "";
  for (let i = 0; i < 1024; i += 2) d += `M${xOf(H, i).toFixed(1)} ${y(H)}v6`;
  el("path", { d, fill: "none", stroke: "#c9a45c", "stroke-width": 0.6, opacity: 0.35 }, svg);
  if (!data) return;
  const path = el("g", { class: "o-path" }, svg);
  let i = data.leaf;
  for (let L = H; L >= 1; L--) {
    const parent = i >> 1, sib = i ^ 1;
    el("line", { x1: xOf(L, i), y1: y(L), x2: xOf(L - 1, parent), y2: y(L - 1), stroke: "#e8c77e", "stroke-width": 2.2, pathLength: 1, class: "seg", style: `--d:${(H - L) * 90}ms` }, path);
    el("circle", { cx: xOf(L, sib), cy: y(L), r: 4.5, fill: "#0a0a0a", stroke: "#c9a45c", "stroke-width": 1.4, class: "sib", style: `--d:${(H - L) * 90 + 60}ms` }, path);
    i = parent;
  }
  el("circle", { cx: xOf(H, data.leaf), cy: y(H), r: 6, fill: "#e8c77e", class: "o-pulse" }, path);
  el("circle", { cx: xOf(0, 0), cy: y(0), r: 7, fill: "#e8c77e" }, path);
}

// ------------------------------------------------------------------ kill: rings that flare on a real revert
function killRings(svg, { cx, cy, r }) {
  svg.replaceChildren();
  for (const [k, w, o] of [[1, 1.2, 0.7], [1.32, 0.8, 0.45], [1.7, 2.2, 0.5]]) el("circle", { cx, cy, r: r * k, fill: "none", stroke: "#c9a45c", "stroke-width": w, opacity: o, class: "o-draw ring", pathLength: 1, ...(k === 1.7 ? { "stroke-dasharray": "0.004 0.012" } : {}) }, svg);
}
const killCaption = (d) => (d ? `${num(d.counts.attempts)} attempts · ${num(d.counts.reverted)} reverted · ${num(d.counts.succeeded)} drained${d.recent[0]?.reason ? ` · last: ${d.recent[0].reason}` : ""}` : `kill test · ${UNAVAILABLE}`);

// ------------------------------------------------------------------ finale: the one star
function finStar(svg, { cx, cy }) {
  svg.replaceChildren();
  el("circle", { cx, cy, r: 70, fill: "none", stroke: "#c9a45c", "stroke-width": 0.8, opacity: 0.45, class: "o-draw", pathLength: 1 }, svg);
  el("path", { d: `M${cx} ${cy - 60}L${cx + 5} ${cy - 5}L${cx + 60} ${cy}L${cx + 5} ${cy + 5}L${cx} ${cy + 60}L${cx - 5} ${cy + 5}L${cx - 60} ${cy}L${cx - 5} ${cy - 5}Z`, fill: "#e8c77e", class: "o-pulse" }, svg);
}
const finCaption = (d) => (d ? `still standing · ${num(d.reverted)} attacks reverted · ${num(d.daysTrading)} day${d.daysTrading === 1 ? "" : "s"} trading · ${num(d.leavesLeft)} leaves left` : `still standing · ${UNAVAILABLE}`);

// ------------------------------------------------------------------ mount
const caption = (id, text) => { const c = document.getElementById(id); if (c) c.textContent = text; };
const PHONE = () => matchMedia("(max-width: 720px)").matches;

/** Build every ornament, fetch the data, refresh every 20 s while the tab is visible. Returns { data, onHeroData }. */
export function mountOrnaments() {
  const q = (s) => document.querySelector(s);
  const state = { data: null, listeners: [] };
  // hero rings live in the art's own coordinates (desktop 1600x900, phone 900x1600, both object-fit cover 50% 50%)
  const heroDesk = q("#orn-hero-desk"), heroPhone = q("#orn-hero-phone");
  const eye = anchored(q("#eye-layer img"), 1600, 1600, 0.5, 0.42, "orn-eye");
  q("#eye-layer").insertBefore(eye.svg, q("#eye-layer .eye-copy"));
  const kill = anchored(q(".kart img"), 1600, 900, 0.72, PHONE() ? 0 : 0.5, "orn-kill");
  q("#kill").insertBefore(kill.svg, q("#kill .kill-inner"));
  const fin = anchored(q("#fin-img"), 1600, 686, 0.5, 0.5, "orn-fin");
  q("#finale").insertBefore(fin.svg, q("#finale .fin-inner"));
  const tree = q("#orn-tree");

  let lastReverted = null;
  function draw(d) {
    heroRing(heroDesk, { cx: 800, cy: 282, r: 286, k: 1 }, d?.hero);
    heroRing(heroPhone, { cx: 450, cy: 512, r: 196, k: 0.8 }, d?.hero);
    caption("orn-hero-cap", heroCaption(d?.hero));
    eyeRing(eye.svg, { cx: 773, cy: 664, r0: 128, r1: 262 }, d?.eye);
    caption("orn-eye-cap", eyeCaption(d?.eye));
    merkle(tree, d?.tree);
    const tc = q("#orn-tree-cap");
    if (tc) {
      tc.replaceChildren();
      if (d?.tree) {
        tc.append(`leaf ${num(d.tree.leaf)} · auth path ${d.tree.authPath.length} hashes · root ${d.tree.rootShort} · `);
        tc.append(Object.assign(document.createElement("a"), { href: `/verify?tx=${d.tree.tx}`, textContent: `tx ${d.tree.tx.slice(0, 10)}… (fork)` }));
      } else tc.textContent = `the Merkle path of the last signature · ${UNAVAILABLE}`;
    }
    killRings(kill.svg, { cx: 1141, cy: 170, r: 150 });
    caption("orn-kill-cap", killCaption(d?.kill));
    finStar(fin.svg, { cx: 795, cy: 122 });
    caption("orn-fin-cap", finCaption(d?.finale));
    for (const p of [eye, kill, fin]) p.place();
    // flare only when the fork reports a new reverted attempt since the last look
    const rev = d?.kill?.counts?.reverted;
    if (rev != null && lastReverted != null && rev > lastReverted) { kill.svg.classList.remove("flare"); void kill.svg.getBoundingClientRect(); kill.svg.classList.add("flare"); }
    if (rev != null) lastReverted = rev;
    for (const f of state.listeners) f(d);
  }
  async function load() {
    try {
      const r = await fetch("/api/ornaments", { headers: { accept: "application/json" } });
      if (!r.ok) throw new Error("HTTP " + r.status);
      state.data = await r.json();
    } catch { state.data = null; }
    draw(state.data);
  }
  // build after the first frame is on screen, so the ornaments never delay the hero's first paint
  requestAnimationFrame(() => setTimeout(() => { draw(null); load(); }, 0));
  setInterval(() => { if (!document.hidden) load(); }, 20_000);
  return { state, onData: (f) => { state.listeners.push(f); if (state.data) f(state.data); } };
}

/** Reveal: add .in when a section enters (each entry replays), remove when it leaves. */
export function revealOnEntry(sections, ScrollTrigger) {
  for (const s of sections) {
    if (!s) continue;
    const on = () => s.classList.add("orn-in"), off = () => s.classList.remove("orn-in");
    if (ScrollTrigger) ScrollTrigger.create({ trigger: s, start: "top 75%", end: "bottom 25%", onEnter: on, onEnterBack: on, onLeave: off, onLeaveBack: off });
    else s.classList.add("orn-in");
  }
}
