// The pinned scroll story (GSAP + ScrollTrigger + Lenis), split out of home.js so the first load stays light: desktops
// load it after first paint when the browser is idle, phones on the first touch/scroll (it is prefetched after load).
// Bundled to web/js/story.js by scripts/build-ui.mjs.
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import Lenis from "lenis";
import { $, $$, num } from "../web/js/site.js";

let story, counters, coverPoint;
const PHONE = matchMedia("(max-width: 720px)").matches;
/** ctx = { story, counters, PHONE, coverPoint, revealOnEntry, done } from home.js */
export function startStory(ctx) {
  ({ story, counters, coverPoint } = ctx);
  story_(ctx);
}
// ------------------------------------------------------------------ scroll story

// Set up after load, one step per task, so no single long task blocks input (TBT); phones scroll natively (Lenis
// does not smooth touch), desktops get Lenis on GSAP's ticker.
function story_({ revealOnEntry, done }) {
  gsap.registerPlugin(ScrollTrigger);
  const steps = [smoothScroll, heroToEye, qday, keytree, chapters, () => revealOnEntry([$("#hero"), $("#keytree"), $("#kill"), $("#finale")], ScrollTrigger), () => { cursor(); ScrollTrigger.refresh(); document.fonts?.ready.then(() => ScrollTrigger.refresh()); done?.(); }];
  const run = () => { const s = steps.shift(); if (!s) return; s(); setTimeout(run, 0); };
  setTimeout(run, 0);
}
function smoothScroll() {
  if (PHONE) return;
  const lenis = new Lenis({ lerp: 0.1, anchors: true, smoothWheel: true });
  lenis.on("scroll", ScrollTrigger.update);
  gsap.ticker.add((t) => lenis.raf(t * 1000));
  gsap.ticker.lagSmoothing(0);
  window.__lenis = lenis;
}
function chapters() {
  ScrollTrigger.create({ trigger: "#kill", start: "top 60%", end: "bottom 40%", onEnter: () => (story.flare = 1), onUpdate: (s) => (story.p.kill = s.progress) });
  ScrollTrigger.create({ trigger: "#finale", start: "top bottom", end: "bottom bottom", onUpdate: (s) => (story.p.finale = s.progress) });
  // which chapter holds the middle of the screen
  for (const s of $$(".chapter")) ScrollTrigger.create({ trigger: s, start: "top 50%", end: "bottom 50%", onToggle: (st) => st.isActive && (story.chapter = s.dataset.chapter) });
}

// the medallion eye at the bottom of the hero art (image coords) and the iris of eye-detail (image coords)
const MEDALLION = PHONE ? [0.5, 0.88] : [0.5, 0.905];
const IRIS = [0.48, 0.415];
function heroToEye() {
  const zoom = $("#hero-zoom"), hero = $("#hero");
  const img = $("#hero-img");
  // zoom origin = the medallion eye; it travels to where the iris of the close-up sits
  const origin = () => {
    gsap.set(zoom, { clearProps: "transform" });
    const hr = hero.getBoundingClientRect();
    const m = coverPoint(img, MEDALLION[0], MEDALLION[1]);
    const iw = 1600, ih = 1600, s = Math.max(hr.width / iw, hr.height / ih);
    const ix = (hr.width - iw * s) * 0.5 + IRIS[0] * iw * s, iy = (hr.height - ih * s) * 0.42 + IRIS[1] * ih * s;
    return { ox: m.x - hr.left, oy: m.y - hr.top, dx: ix - (m.x - hr.left), dy: iy - (m.y - hr.top), ix, iy };
  };
  let o = origin();
  const tl = gsap.timeline({ defaults: { ease: "none" } });
  tl.to(".hero-copy, .hero-card, .corner, .hero-orn-cap", { autoAlpha: 0, y: -30, duration: 0.18 }, 0)
    .to("#hero-title", { autoAlpha: 0, duration: 0.2 }, 0.04)
    .fromTo(zoom, { scale: 1, x: 0, y: 0 }, {
      scale: () => (PHONE ? 9 : 11), x: () => o.dx, y: () => o.dy,
      transformOrigin: () => `${o.ox}px ${o.oy}px`, duration: 0.62, ease: "power2.in",
    }, 0.02)
    .fromTo("#eye-layer", { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.2 }, 0.5)
    .fromTo("#eye-layer .eye-art", { scale: 1.5, transformOrigin: () => `${o.ix}px ${o.iy}px` }, { scale: 1, duration: 0.4, ease: "power2.out" }, 0.5)
    .fromTo(".eye-copy", { autoAlpha: 0, y: 40 }, { autoAlpha: 1, y: 0, duration: 0.18 }, 0.74)
    .to({}, { duration: 0.08 });
  ScrollTrigger.create({
    trigger: hero, start: "top top", end: "+=150%", pin: true, scrub: 0.6, animation: tl, invalidateOnRefresh: true,
    onRefreshInit: () => (o = origin()),
    // the eye's ornament (one signature's 67 chains) lights once the zoom has arrived
    onUpdate: (s) => { story.p.hero = s.progress; $("#eye-layer").classList.toggle("orn-in", s.progress > 0.62); },
  });
}

function qday() {
  const tl = gsap.timeline({ defaults: { ease: "none" } });
  tl.fromTo(".qart", { scale: 1 }, { scale: 1.12, duration: 1 }, 0)
    .to(".cracks path", { strokeDashoffset: 0, duration: 0.5, stagger: 0.07 }, 0.12)
    .fromTo(".q-copy", { autoAlpha: 0.2, y: 30 }, { autoAlpha: 1, y: 0, duration: 0.2 }, 0)
    .fromTo(".q-count", { autoAlpha: 0, y: 30 }, { autoAlpha: 1, y: 0, duration: 0.2 }, 0.12);
  ScrollTrigger.create({
    trigger: "#qday", start: "top top", end: "+=150%", pin: true, scrub: 0.6, animation: tl,
    onUpdate: (s) => { story.p.qday = s.progress; counters(s.progress); },
  });
}

function keytree() {
  const steps = $$("#kt-steps li");
  let shown = -1;
  ScrollTrigger.create({
    trigger: "#keytree", start: "top top", end: "+=150%", pin: true, scrub: true,
    onUpdate: (s) => {
      const p = s.progress;
      story.p.keytree = p;
      const level = Math.max(1, Math.min(10, Math.ceil(p * 1.25 * 10)));
      if (level !== shown) {
        shown = level;
        $("#kt-level").textContent = `Level ${String(level).padStart(2, "0")} of 10`;
        $("#kt-keys").textContent = `${num(2 ** level)} one-time keys`;
      }
      steps.forEach((li, i) => li.classList.toggle("on", p >= [0, 0.3, 0.6][i]));
    },
  });
}

function cursor() {
  if (!matchMedia("(pointer: fine)").matches) return;
  const c = $(".cursor");
  const x = gsap.quickTo(c, "x", { duration: 0.35, ease: "power3" }), y = gsap.quickTo(c, "y", { duration: 0.35, ease: "power3" });
  addEventListener("pointermove", (e) => { x(e.clientX); y(e.clientY); c.classList.add("on"); }, { passive: true });
  document.addEventListener("pointerleave", () => c.classList.remove("on"));
  document.addEventListener("pointerover", (e) => c.classList.toggle("hot", !!e.target.closest("a, button")));
}

