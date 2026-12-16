// Smoke test every page and the public APIs on a deployed site: status codes, console errors, horizontal overflow.
// node scripts/smoke.mjs <base> [--host <Host header>]   e.g. https://superstes.cloud  or  http://<server-ip> --host superstes.cloud
import { chromium } from "playwright-core";
const BASE = process.argv[2] || "http://127.0.0.1:5520";
const hi = process.argv.indexOf("--host");
const HOST = hi > 0 ? process.argv[hi + 1] : null;
const PAGES = ["/", "/app", "/app/manual", "/wallet", "/terminal", "/download", "/killtest", "/exposure", "/agents", "/verify", "/status", "/docs", "/manifesto", "/admin"];
const APIS = ["/api/status", "/api/config", "/api/killtest", "/api/ornaments", "/api/agent/info", "/download/manifest.json", "/install.sh", "/install.ps1", "/favicon.svg", "/og.png", "/site.webmanifest", "/robots.txt"];
const headers = HOST ? { host: HOST } : {};
let bad = 0;
for (const p of APIS) {
  const r = await fetch(BASE + p, { headers }).catch((e) => ({ status: "ERR " + e.message }));
  if (r.status !== 200) bad++;
  console.log(`api ${p} ${r.status}`);
}
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe" });
for (const [w, h] of [[1440, 900], [390, 844]]) {
  const c = await browser.newContext({ viewport: { width: w, height: h }, extraHTTPHeaders: headers, ignoreHTTPSErrors: true, isMobile: w < 500, hasTouch: w < 500 });
  for (const p of PAGES) {
    const page = await c.newPage();
    const errors = [];
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 160)); });
    page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
    const r = await page.goto(BASE + p, { waitUntil: "networkidle", timeout: 60000 }).catch((e) => ({ status: () => "ERR " + e.message.slice(0, 80) }));
    await page.waitForTimeout(1500);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth).catch(() => "?");
    if (r.status() !== 200 || errors.length || overflow > 0) bad++;
    console.log(`page ${w} ${p} ${r.status()} errors=${errors.length} overflow=${overflow}${errors.length ? " " + JSON.stringify(errors.slice(0, 2)) : ""}`);
    await page.close();
  }
  await c.close();
}
await browser.close();
console.log(bad ? `SMOKE: ${bad} problem(s)` : "SMOKE: all pages and APIs 200, 0 console errors, 0 overflow");
