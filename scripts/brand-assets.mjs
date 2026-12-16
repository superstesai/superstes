// The keytree logo (owner pick, BRIEF-FINAL step 3) as site assets, from brand/logos/superstes/:
//   web/art/mark.svg (flat mark, marble), web/art/mark-gold.svg (chat avatar, panels), web/favicon.svg,
//   web/favicon-32.png (flat mark, crisp at 32), web/apple-touch-icon.png (180), web/icon-192.png, web/icon-512.png
//   (the poster logo), web/og.png (1200x630, lockup-dark style). node scripts/brand-assets.mjs
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const ROOT = path.resolve(".");
const BR = path.join(ROOT, "brand/logos/superstes");
const brand = JSON.parse(fs.readFileSync("brand.json", "utf8"));
const D = fs.readFileSync(path.join(BR, "mark-keytree.svg"), "utf8").match(/ d="([^"]+)"/)[1];
const MARBLE = brand.palette.marble, GOLD = brand.palette.gold_rare, BLACK = brand.palette.black;
const svg = (fill, extra = "") => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"${extra}><path fill="${fill}" d="${D}"/></svg>\n`;

fs.writeFileSync("web/art/mark.svg", svg(MARBLE));
fs.writeFileSync("web/art/mark-gold.svg", svg(GOLD));
// favicon: the flat mark on the site black, with a little air around it
fs.writeFileSync("web/favicon.svg", `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-14 -14 128 128"><rect x="-14" y="-14" width="128" height="128" rx="18" fill="${BLACK}"/><path fill="${MARBLE}" d="${D}"/></svg>\n`);

const b64 = (f) => "data:image/png;base64," + fs.readFileSync(f).toString("base64");
const font = (f) => "data:font/woff2;base64," + fs.readFileSync(path.join(ROOT, "web/fonts", f)).toString("base64");
const browser = await chromium.launch({ executablePath: CHROME });
async function render(w, h, html, out) {
  const p = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  await p.setContent(html, { waitUntil: "load" });
  await p.evaluate(() => document.fonts.ready);
  await p.screenshot({ path: out, omitBackground: false });
  await p.close();
  console.log(out, (fs.statSync(out).size / 1024).toFixed(1), "KB");
}
const poster = b64(path.join(BR, "final/logo-poster-keytree-zoom1.3-1080.png"));
for (const [n, out] of [[180, "web/apple-touch-icon.png"], [192, "web/icon-192.png"], [512, "web/icon-512.png"]]) {
  await render(n, n, `<body style="margin:0;background:${BLACK}"><img src="${poster}" style="width:${n}px;height:${n}px;display:block">`, out);
}
await render(32, 32, `<body style="margin:0;background:${BLACK}"><div style="width:32px;height:32px;background:${BLACK};display:grid;place-items:center">${svg(MARBLE, ' width="24" height="24" shape-rendering="crispEdges"')}</div>`, "web/favicon-32.png");

// og: the lockup-dark layout at 1200x630, with the domain in tiny spaced caps
await render(1200, 630, `<!doctype html><meta charset="utf-8"><style>
@font-face{font-family:B;src:url(${font("bodoni-moda.woff2")});font-weight:400 900}
@font-face{font-family:BI;src:url(${font("bodoni-moda-italic.woff2")});font-style:italic;font-weight:400 900}
@font-face{font-family:M;src:url(${font("jetbrains-mono-500.woff2")})}
html,body{margin:0;width:1200px;height:630px;background:${BLACK};overflow:hidden}
body{background:radial-gradient(80% 90% at 22% 50%,#16140f 0,${BLACK} 70%)}
.w{position:absolute;left:96px;top:0;bottom:0;display:flex;align-items:center;gap:48px}
svg{width:196px;height:196px;flex:none}
h1{font:800 112px/1 B,serif;font-variation-settings:"opsz" 96;letter-spacing:.06em;color:${MARBLE};margin:0}
hr{border:0;border-top:1px solid ${GOLD};margin:22px 0 0 4px;width:100%}
p{font:italic 400 32px/1 BI,serif;color:${GOLD};margin:20px 0 0 4px}
.d{position:absolute;left:96px;right:96px;bottom:54px;display:flex;justify-content:space-between;font:500 14px/1 M,monospace;letter-spacing:.32em;text-transform:uppercase;color:#8c8780}
.f{position:absolute;inset:28px;border:1px solid rgba(201,164,92,.28)}
</style><div class="f"></div><div class="w">${svg(MARBLE)}<div><h1>SUPERSTES</h1><hr><p>${brand.tagline}</p></div></div>
<div class="d"><span>${brand.domain}</span><span>post-quantum agent wallet</span></div>`, "web/og.png");
await browser.close();
