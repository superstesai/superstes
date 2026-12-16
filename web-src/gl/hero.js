// Hero depth: one full-screen shader draws, in order, the art with a 2.5D parallax (depth map + mouse), the live key
// ring (the 1,024 one-time keys of the demo agent, rasterised from the page's own SVG ornament whenever its data
// changes), the marble title IN FRONT of the wings, and the head cut-out IN FRONT of the title (same displacement as the
// art, so it stays aligned), plus a slow breathing light on the halo and a pulse on the next unused key.
// The title and the ring are drawn into 2D canvases on resize or new data only, never per frame.
import * as THREE from "three";

const VERT = `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const FRAG = `
precision highp float;
uniform sampler2D tArt, tDepth, tTitle, tHead, tRing;
uniform vec2 uRes, uImg, uMouse, uNext;
uniform float uTime, uTitle, uRing, uHasNext;
varying vec2 vUv;
vec3 art(vec2 p) { return texture2D(tArt, vec2(p.x, 1.0 - p.y)).rgb; }
void main() {
  vec2 s = vec2(vUv.x, 1.0 - vUv.y);
  float sc = max(uRes.x / uImg.x, uRes.y / uImg.y);
  vec2 size = uImg * sc;
  vec2 ip = (s * uRes - (uRes - size) * 0.5) / size;
  ip = (ip - 0.5) / 1.035 + 0.5;                       // overscan: parallax never shows an edge
  float d = texture2D(tDepth, vec2(ip.x, 1.0 - ip.y)).r;
  vec2 q = ip + uMouse * vec2(0.011, 0.008) * (d - 0.38);
  vec3 col = art(q);
  vec2 hc = vec2(0.5, 0.313);
  float r = length((q - hc) * vec2(uImg.x / uImg.y, 1.0));
  float breath = 0.5 + 0.5 * sin(uTime * 0.85);
  vec3 gold = vec3(0.79, 0.64, 0.36);
  col += gold * (smoothstep(0.36, 0.0, r) * 0.085 * breath + smoothstep(0.05, 0.0, abs(r - 0.27)) * 0.05 * breath);
  // the key ring sits with the halo (far): it moves like the halo, behind the title and the head
  vec2 rq = ip + uMouse * vec2(0.011, 0.008) * (0.3 - 0.38);
  vec4 ring = texture2D(tRing, vec2(rq.x, 1.0 - rq.y));
  col = mix(col, ring.rgb * 1.15, ring.a * uRing * 0.92);
  float nd = length((rq - uNext) * vec2(uImg.x / uImg.y, 1.0));
  col += vec3(1.0, 0.86, 0.55) * smoothstep(0.009, 0.0, nd) * (0.55 + 0.45 * sin(uTime * 3.4)) * uHasNext * uRing;
  // title in front of everything in the art...
  vec4 tt = texture2D(tTitle, vUv + uMouse * vec2(-0.0022, 0.0016));
  vec3 titled = mix(col, tt.rgb, tt.a * uTitle);
  // ...except the head: the same pixels as the art, at the art's own displacement
  float head = texture2D(tHead, vec2(q.x, 1.0 - q.y)).a;
  gl_FragColor = vec4(mix(titled, col, head), 1.0);
}`;

export async function heroGL({ story, orn }) {
  const zoom = document.querySelector("#hero-zoom"), img = document.querySelector("#hero-img"), title = document.querySelector("#hero-title");
  if (!img.complete) await img.decode().catch(() => {});
  const canvas = Object.assign(document.createElement("canvas"), { id: "hero-gl" });
  canvas.setAttribute("aria-hidden", "true");
  zoom.appendChild(canvas);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: "high-performance" });
  const dpr = Math.min(devicePixelRatio || 1, 1.5);
  renderer.setPixelRatio(dpr);
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace; // textures pass through untouched: sRGB in, sRGB out

  const loader = new THREE.TextureLoader();
  const flat = (t) => { t.minFilter = THREE.LinearFilter; t.generateMipmaps = false; return t; };
  const [tArt, tHead] = await Promise.all([loader.loadAsync(img.currentSrc || img.src), loader.loadAsync("/art/hero-desktop-head.webp")]); // same files the page uses (cached)
  flat(tArt); flat(tHead);
  const tDepth = flat(loader.load("/art/hero-desktop-depth.webp"));
  const tc = document.createElement("canvas");
  const tTitle = flat(new THREE.CanvasTexture(tc));
  const rc = Object.assign(document.createElement("canvas"), { width: 1600, height: 900 });
  const tRing = flat(new THREE.CanvasTexture(rc));
  const marble = new Image();
  marble.src = "/art/marble-title.webp";
  await Promise.all([marble.decode().catch(() => {}), document.fonts.load('900 120px "Bodoni Moda"').catch(() => {})]);

  const u = {
    tArt: { value: tArt }, tDepth: { value: tDepth }, tTitle: { value: tTitle }, tHead: { value: tHead }, tRing: { value: tRing },
    uRes: { value: new THREE.Vector2(1, 1) }, uImg: { value: new THREE.Vector2(img.naturalWidth || 1600, img.naturalHeight || 900) },
    uMouse: { value: new THREE.Vector2() }, uNext: { value: new THREE.Vector2(-1, -1) }, uTime: { value: 0 }, uTitle: { value: 0 }, uRing: { value: 0 }, uHasNext: { value: 0 },
  };
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms: u, vertexShader: VERT, fragmentShader: FRAG, depthTest: false, depthWrite: false })));
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  // the ring: 1,024 one-time keys from /api/ornaments (the same data and geometry as the SVG ornament)
  let ringAt = 0;
  function drawRing(data) {
    // the same ring as the page's SVG ornament (#orn-hero-desk), drawn straight into the art's coordinates
    const g = rc.getContext("2d"), h = data?.hero, total = h?.total || 1024, used = new Set(h?.usedLeaves || []);
    const cx = 800, cy = 282, r = 286;
    g.clearRect(0, 0, 1600, 900);
    g.strokeStyle = "rgba(201,164,92,.5)"; g.lineWidth = 0.8; g.beginPath(); g.arc(cx, cy, r - 4, 0, Math.PI * 2); g.stroke();
    const len = (i) => (i % 128 === 0 ? 16 : i % 32 === 0 ? 10 : i % 8 === 0 ? 6 : 3);
    for (const lit of [false, true]) {
      g.strokeStyle = lit ? "#e8c77e" : `rgba(201,164,92,${h ? 0.42 : 0.5})`; g.lineWidth = lit ? 2.4 : 1.1; g.beginPath();
      for (let i = 0; i < total; i++) {
        if (used.has(i) !== lit) continue;
        const a = (i / total) * Math.PI * 2 - Math.PI / 2, l = len(i) + (lit ? 10 : 0), c = Math.cos(a), s = Math.sin(a);
        g.moveTo(cx + c * r, cy + s * r); g.lineTo(cx + c * (r + l), cy + s * (r + l));
      }
      g.stroke();
    }
    tRing.needsUpdate = true;
    if (h) {
      const a = (h.next / total) * Math.PI * 2 - Math.PI / 2;
      u.uNext.value.set((cx + Math.cos(a) * (r + 22)) / 1600, (cy + Math.sin(a) * (r + 22)) / 900);
      u.uHasNext.value = 1;
    }
    ringAt = performance.now();
  }
  drawRing(null);
  orn?.onData((d) => drawRing(d));

  function drawTitle() {
    const W = zoom.offsetWidth, H = zoom.offsetHeight;
    const cw = Math.round(W * dpr), ch = Math.round(H * dpr);
    if (cw !== tc.width || ch !== tc.height) { tc.width = cw; tc.height = ch; tTitle.dispose(); } // GPU storage is immutable: reallocate
    const ctx = tc.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const fs = parseFloat(getComputedStyle(title).fontSize);
    ctx.font = `900 ${fs}px "Bodoni Moda"`;
    if ("letterSpacing" in ctx) ctx.letterSpacing = "0px";
    ctx.textBaseline = "alphabetic";
    const pat = marble.naturalWidth ? ctx.createPattern(marble, "repeat") : "#ece7df";
    if (pat.setTransform) pat.setTransform(new DOMMatrix().scale((fs * 7) / marble.naturalWidth));
    for (const s of title.children) {
      const ch = s.textContent.toUpperCase(); // the DOM letters are uppercased by CSS
      const m = ctx.measureText(ch);
      const asc = m.fontBoundingBoxAscent, desc = m.fontBoundingBoxDescent;
      const x = title.offsetLeft + s.offsetLeft, y = title.offsetTop + s.offsetTop + (s.offsetHeight - (asc + desc)) / 2 + asc;
      // a dark edge and a soft shadow separate the letters from the bright wings
      ctx.shadowColor = "rgba(10,10,10,.62)"; ctx.shadowBlur = 26; ctx.shadowOffsetY = 10;
      ctx.fillStyle = "#e9e4dc"; ctx.fillText(ch, x, y);
      ctx.shadowColor = "rgba(10,10,10,.55)"; ctx.shadowBlur = 2; ctx.shadowOffsetY = 2;
      ctx.fillText(ch, x, y);
      ctx.shadowColor = "transparent"; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
      // bright marble: opaque #e9e4dc base, the texture only as faint veins, then a thin dark edge
      ctx.globalAlpha = 0.3; ctx.fillStyle = pat; ctx.fillText(ch, x, y); ctx.globalAlpha = 1;
      ctx.lineWidth = Math.max(1.2, fs / 180); ctx.strokeStyle = "rgba(18,16,14,.9)"; ctx.strokeText(ch, x, y);
    }
    // light from the halo above
    const top = title.offsetTop, h = title.offsetHeight;
    const g = ctx.createLinearGradient(0, top, 0, top + h);
    g.addColorStop(0, "rgba(255,252,246,.16)"); g.addColorStop(0.65, "rgba(0,0,0,0)"); g.addColorStop(1, "rgba(10,10,10,.08)");
    ctx.globalCompositeOperation = "source-atop"; ctx.fillStyle = g; ctx.fillRect(0, top, W, h); ctx.globalCompositeOperation = "source-over";
    tTitle.needsUpdate = true;
  }
  function size() {
    renderer.setSize(zoom.offsetWidth, zoom.offsetHeight, false);
    u.uRes.value.set(zoom.offsetWidth, zoom.offsetHeight);
    drawTitle();
  }

  const mouse = new THREE.Vector2(), target = new THREE.Vector2();
  addEventListener("pointermove", (e) => { target.set((e.clientX / innerWidth) * 2 - 1, (e.clientY / innerHeight) * 2 - 1); }, { passive: true });
  let visible = true, last = 0, t0 = performance.now();
  new IntersectionObserver(([e]) => (visible = e.isIntersecting)).observe(document.querySelector("#hero"));
  let rt;
  addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(size, 150); });
  size();
  document.documentElement.classList.add("gl-hero");

  // render on demand: 30 fps while something moves (mouse, fade-ins, scroll), 10 fps when only the next-leaf pulse
  // is alive, asleep off-screen or in a hidden tab
  let lastP = -1;
  function frame(now) {
    requestAnimationFrame(frame);
    if (!visible || document.hidden || now - last < 33) return;
    const busy = Math.abs(target.x - mouse.x) + Math.abs(target.y - mouse.y) > 0.002 || u.uTitle.value < 1 || u.uRing.value < 1 || story.p.hero !== lastP;
    if (!busy && now - last < 100) return;
    lastP = story.p.hero;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    mouse.lerp(target, 1 - Math.exp(-dt * 4));
    u.uMouse.value.copy(mouse);
    u.uTime.value = (now - t0) / 1000;
    const p = story.p.hero;
    const out = 1 - Math.min(1, Math.max(0, (p - 0.04) / 0.2));
    u.uTitle.value = Math.min(1, (now - t0) / 1400) * out;
    u.uRing.value = Math.min(1, (now - ringAt) / 1600);
    renderer.render(scene, cam);
  }
  requestAnimationFrame(frame);
}
