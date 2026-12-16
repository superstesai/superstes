// Home: live numbers from /api/*, the pinned scroll story (Lenis + GSAP ScrollTrigger) and, on capable desktops only,
// the lazy WebGL layer (/js/gl.js). Bundled to web/js/home.js by scripts/build-ui.mjs.
// Every chapter works without this file: static art, stacked sections, real numbers filled in when the API answers.
import { $, $$, api, esc, short, usd, num, utc } from "../web/js/site.js";
import { mountOrnaments, revealOnEntry } from "./ornaments.js";

const root = document.documentElement;
const MOTION = root.classList.contains("motion");
const PHONE = matchMedia("(max-width: 720px)").matches;
// shared with the WebGL module: which chapter is on screen and how far through it we are
export const story = { chapter: "hero", p: { hero: 0, qday: 0, keytree: 0, kill: 0, finale: 0 }, flare: 0, attempts: null };
const facts = { exposure: null };

// ------------------------------------------------------------------ live data
async function exposure() {
  try {
    const e = await api("/api/exposure");
    if (e.pending) { $("#exp-line").textContent = "The first sample is being measured (about 3 minutes after the server starts)."; setTimeout(exposure, 20000); return; }
    const t = e.totals;
    facts.exposure = t;
    $("#exp-share").textContent = t.exposedSharePct + "%";
    $("#exp-line").textContent = `${num(t.sampled)} holders of ${t.tokens} tokens, measured ${utc(e.measuredAt)}`;
    $("#q-meta").textContent = `${usd(t.exposedValueUsd, 0)} of ${usd(t.sampleValueUsd, 0)} sampled, ${t.exposed} of ${t.eoa} personal accounts. ${e.chain}, block ${num(e.head)}, ${utc(e.measuredAt)}.`;
    counters(MOTION ? story.p.qday : 1);
  } catch (err) {
    $("#exp-line").textContent = "Exposure sample unavailable right now: " + err.message;
    $("#q-meta").textContent = "Exposure sample unavailable right now.";
  }
}
function counters(p) {
  const t = facts.exposure;
  if (!t) return;
  const k = Math.min(1, p / 0.7);
  const e = 1 - Math.pow(1 - k, 3);
  $("#q-share").textContent = (Number(t.exposedSharePct) * e).toFixed(1) + "%";
  $("#q-value").textContent = usd(Number(t.exposedValueUsd) * e, 0);
  $("#q-accts").textContent = `${Math.round(t.exposed * e)} of ${t.eoa}`;
}

async function killtest() {
  try {
    const k = await api("/api/killtest");
    if (k.relayer?.privateKey) $("#kl-key").textContent = short(k.relayer.privateKey, 6);
    $("#kl-att").textContent = num(k.counts.attempts);
    $("#kl-rev").textContent = num(k.counts.reverted);
    $("#kl-succ").textContent = num(k.counts.succeeded);
    const last = k.recent?.[0];
    $("#kl-meta").textContent = last ? `Last attempt ${utc(last.at)}: ${last.label}, ${last.status}.` : "No attempts yet. Be the first.";
    if (story.attempts != null && k.counts.attempts > story.attempts) story.flare = 1;
    story.attempts = k.counts.attempts;
  } catch (err) {
    $("#kl-meta").textContent = "Kill test counts unavailable: " + err.message;
  }
}

async function agents() {
  try {
    const g = await api("/api/agents");
    $("#live-meta").textContent = `${g.count} account(s) on the fork. Fork time ${utc(g.forkTime)}.`;
    if (g.agents[0]?.leavesTotal) $("#kt-leaves").textContent = num(g.agents[0].leavesTotal);
    const rows = g.agents.slice(0, 6);
    $("#live-rows").innerHTML = rows.length ? rows.map((a) => {
      const pct = a.caps?.perDayUsd ? Math.min(100, (100 * (a.spentTodayUsd || 0)) / a.caps.perDayUsd) : 0;
      return `<tr>
        <td><a href="/app/manual?account=${esc(a.address)}">${esc(short(a.address, 4))}</a>${a.label ? `<br><span class="dim">${esc(a.label)}</span>` : ""}</td>
        <td>${esc(a.summary)}</td>
        <td class="num">${usd(a.spentTodayUsd)} / ${usd(a.caps?.perDayUsd)}<span class="bar"><b data-pct="${pct.toFixed(1)}"></b></span></td>
        <td class="num">${num(a.leavesLeft)} / ${num(a.leavesTotal)}</td>
        <td>${a.lastAction ? `<span class="pill">${esc(a.lastAction.kind)}</span> <span class="dim">${esc(String(a.lastAction.reason).slice(0, 70))}</span>` : "<span class='dim'>none yet</span>"}</td></tr>`;
    }).join("") : `<tr><td colspan="5">No agents yet. <a href="/app">Create the first one on the fork</a>.</td></tr>`;
    for (const b of $$("#live-rows .bar b")) b.style.width = b.dataset.pct + "%"; // CSSOM: allowed by the page CSP
    if (g.count > rows.length) $("#live-meta").textContent += ` Showing ${rows.length}.`;
  } catch (err) {
    $("#live-rows").innerHTML = `<tr><td colspan="5">The board is unavailable right now (${esc(err.message)}).</td></tr>`;
  }
}

let gasDone = false;
async function gas() {
  if (gasDone) return;
  gasDone = true;
  try {
    const v = await api("/api/verify");
    const g = (v.trades || []).map((t) => Number(t.gasUsed)).filter((x) => x > 0).sort((a, b) => a - b);
    if (g.length >= 3) {
      $("#kt-gas").textContent = num(g[Math.floor(g.length / 2)]);
      $("#kt-src").textContent = `Gas: median of the last ${g.length} trades on the fork, from /api/verify.`;
    }
  } catch { /* keep the measured number from docs/GAS.md */ }
}

// CA copy (launched build only renders the button)
for (const b of $$("[data-copy]")) b.addEventListener("click", () => navigator.clipboard?.writeText(b.dataset.copy).then(() => (b.textContent = "Copied")));

// live numbers after the first frame (the hero paints first; the API calls never hold it back)
requestAnimationFrame(() => setTimeout(() => { exposure(); killtest(); agents(); }, 0));
const orn = mountOrnaments();
for (const o of $$("[data-origin]")) o.textContent = location.origin;

// the chat desk: its CSS and JS load only when it comes near the screen (never on the first paint)
const desk = $("#desk-chat");
new IntersectionObserver((es, io) => {
  if (!es.some((e) => e.isIntersecting)) return;
  io.disconnect();
  const css = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/css/agent.css" });
  const ready = new Promise((r) => { css.onload = r; css.onerror = r; });
  document.head.append(css);
  Promise.all([ready, import("/js/chat.js")]).then(([, m]) => m.mountChat(desk, { compact: true })).catch((e) => { desk.querySelector(".altar-wait").textContent = "The chat could not load (" + e.message + "). Open the full app instead."; });
}, { rootMargin: "600px 0px" }).observe(desk);
const near = new IntersectionObserver((es) => es.forEach((e) => {
  if (!e.isIntersecting) return;
  if (e.target.id === "keytree") gas();
}), { rootMargin: "400px" });
near.observe($("#keytree"));
// refresh while visible; stop when the tab is hidden
setInterval(() => { if (!document.hidden) { killtest(); agents(); } }, 20000);

/** Where an image point lands on screen for an object-fit: cover image (object-position from CSS). */
export function coverPoint(img, u, v, ox = 0.5, oy = 0.5) {
  const r = img.getBoundingClientRect();
  const iw = img.naturalWidth || +img.getAttribute("width"), ih = img.naturalHeight || +img.getAttribute("height");
  const s = Math.max(r.width / iw, r.height / ih);
  const w = iw * s, h = ih * s;
  return { x: r.left + (r.width - w) * ox + u * w, y: r.top + (r.height - h) * oy + v * h, s, w, h };
}

// ------------------------------------------------------------------ WebGL: desktop, capable, after first paint
// no usable GPU (driver missing or blocklisted): Chrome falls back to a CPU rasterizer and the shader eats every frame
function softwareGPU() {
  try {
    const g = document.createElement("canvas").getContext("webgl");
    if (!g) return true;
    const info = g.getExtension("WEBGL_debug_renderer_info");
    const name = info ? g.getParameter(info.UNMASKED_RENDERER_WEBGL) : "";
    g.getExtension("WEBGL_lose_context")?.loseContext();
    return /swiftshader|basic render|llvmpipe|software/i.test(name);
  } catch { return true; }
}
function bootGL() {
  const cores = navigator.hardwareConcurrency || 8;
  const save = navigator.connection?.saveData;
  if (cores <= 4 || save || innerWidth < 900 || (navigator.deviceMemory && navigator.deviceMemory < 4) || softwareGPU()) return;
  const go = () => import("/js/gl.js").then((m) => m.start({ story, coverPoint, orn })).catch((e) => console.warn("[gl] off:", e.message));
  idle(go, 2500);
}

// ------------------------------------------------------------------ the scroll story, loaded late
// Desktops: after load, when the browser is idle. Phones: the chunk is prefetched after load and runs on the first
// touch, scroll, wheel or key (the hero is already complete without it: CSS entrance, static art, live numbers).
let storyOn = false;
function loadStory() {
  if (storyOn) return;
  storyOn = true;
  import("/js/story.js").then((m) => m.startStory({ story, counters, PHONE, coverPoint, revealOnEntry, done: () => { if (!PHONE) bootGL(); } }))
    .catch((e) => { console.warn("[story] off:", e.message); document.documentElement.classList.remove("motion"); revealOnEntry([$("#hero"), $("#eye-layer"), $("#keytree"), $("#kill"), $("#finale")], null); });
}
function afterLoad(fn) { if (document.readyState === "complete") fn(); else addEventListener("load", fn, { once: true }); }
const idle = (fn, t) => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: t }) : setTimeout(fn, 300));

// below-the-fold art: real sources only when a picture comes within one screen of the viewport (native lazy loading
// fetches 1,250-2,500 px ahead, i.e. on the first load). Starts after the first frame, when the browser is idle.
function late(img) {
  for (const s of img.parentElement.querySelectorAll("source[data-srcset]")) { s.srcset = s.dataset.srcset; s.removeAttribute("data-srcset"); }
  if (img.dataset.src) { img.src = img.dataset.src; img.removeAttribute("data-src"); }
}
afterLoad(() => requestAnimationFrame(() => setTimeout(() => idle(() => {
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { io.unobserve(e.target); late(e.target); } }), { rootMargin: "100% 0px" });
  for (const img of $$("img[data-late]")) io.observe(img);
}, 2000), 0)));

// start last: the constants above must exist before the story runs
if (MOTION && !PHONE) afterLoad(() => idle(loadStory, 1500));
else if (MOTION) {
  afterLoad(() => idle(() => document.head.append(Object.assign(document.createElement("link"), { rel: "prefetch", href: "/js/story.js", as: "script" })), 3000));
  for (const ev of ["touchstart", "pointerdown", "wheel", "keydown", "scroll"]) addEventListener(ev, loadStory, { once: true, passive: true });
}
else { counters(1); revealOnEntry([$("#hero"), $("#eye-layer"), $("#keytree"), $("#kill"), $("#finale")], null); }
