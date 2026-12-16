// BRIEF-FINAL hero title proof: shots/final/hero-<w>.png at 1440, 1920 and 390 (motion on: WebGL on desktop, static
// on phones), hero-static-<w>.png (reduced motion), title width as a share of the viewport, and hero-vs-ref.png
// (our 1440 hero next to ref/style-seraphim.jpg). Prints console errors and horizontal overflow per shot.
// node scripts/final-shots.mjs [base]
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const BASE = process.argv[2] || "http://127.0.0.1:5520";
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const OUT = path.resolve("shots/final");
fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ executablePath: CHROME, args: ["--enable-gpu-rasterization", "--ignore-gpu-blocklist", "--use-angle=d3d11"] });
const rows = [];
for (const [width, height] of [[1440, 900], [1920, 1080], [390, 844]]) {
  for (const reduced of [false, true]) {
    const phone = width < 500;
    const c = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, isMobile: phone, hasTouch: phone, reducedMotion: reduced ? "reduce" : "no-preference" });
    const p = await c.newPage();
    const errors = [];
    p.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    p.on("pageerror", (e) => errors.push(String(e)));
    await p.goto(BASE + "/", { waitUntil: "networkidle" });
    await p.waitForTimeout(phone || reduced ? 2500 : 7000);
    const m = await p.evaluate(() => {
      const t = document.querySelector("#hero-title");
      const spans = [...t.children].map((s) => s.getBoundingClientRect());
      const left = Math.min(...spans.map((r) => r.left)), right = Math.max(...spans.map((r) => r.right));
      const cs = getComputedStyle(t);
      return { widthPct: +((100 * (right - left)) / innerWidth).toFixed(1), fontPx: parseFloat(cs.fontSize), weight: cs.fontWeight, gl: document.documentElement.classList.contains("gl-hero"), overflow: document.documentElement.scrollWidth - innerWidth };
    });
    const name = `hero-${reduced ? "static-" : ""}${width}`;
    await p.screenshot({ path: path.join(OUT, name + ".png") });
    rows.push({ name, ...m, errors: errors.length, errorText: errors.slice(0, 3) });
    console.log(name, JSON.stringify(m), "errors", errors.length, errors.slice(0, 2).join(" | "));
    await c.close();
  }
}
// side by side with the reference poster
const c = await browser.newContext({ viewport: { width: 2200, height: 1100 }, deviceScaleFactor: 1 });
const p = await c.newPage();
const b64 = (f) => "data:image/" + (f.endsWith(".png") ? "png" : "jpeg") + ";base64," + fs.readFileSync(f).toString("base64");
await p.setContent(`<body style="margin:0;background:#0a0a0a;display:flex;gap:20px;padding:20px;align-items:center;font:14px monospace;color:#c9a45c">
<figure style="margin:0"><img src="${b64(path.join(OUT, "hero-1440.png"))}" style="height:1000px;width:auto;max-width:1460px;object-fit:contain"><figcaption>superstes.cloud hero, 1440</figcaption></figure>
<figure style="margin:0"><img src="${b64("ref/style-seraphim.jpg")}" style="height:1000px"><figcaption>ref/style-seraphim.jpg</figcaption></figure></body>`);
await p.screenshot({ path: path.join(OUT, "hero-vs-ref.png") });
fs.writeFileSync(path.join(OUT, "hero-title.json"), JSON.stringify(rows, null, 2));
await browser.close();
