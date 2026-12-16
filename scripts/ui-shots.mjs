// UI screenshots for BRIEF-UI.md: every page at 1440 and 390 (full page, reduced motion so pinned chapters stack), plus
// the home story with motion ON at scroll stops (1440 with WebGL, 390 without), into shots/ui/. Prints console errors and
// horizontal overflow per page. node scripts/ui-shots.mjs [base] [only-home]
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const BASE = process.argv[2] || "http://127.0.0.1:5520";
const ONLY_HOME = process.argv[3] === "home";
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const OUT = path.resolve("shots/ui");
fs.mkdirSync(OUT, { recursive: true });
const PAGES = ["/", "/app", "/killtest", "/exposure", "/agents", "/verify", "/status", "/docs", "/manifesto", "/admin", "/nope"];
const browser = await chromium.launch({ executablePath: CHROME, args: ["--enable-gpu-rasterization", "--ignore-gpu-blocklist", "--use-angle=d3d11"] });
const report = [];

async function ctx(width, reduced) {
  const c = await browser.newContext({ viewport: { width, height: width < 500 ? 844 : 900 }, deviceScaleFactor: 1, isMobile: width < 500, hasTouch: width < 500, reducedMotion: reduced ? "reduce" : "no-preference" });
  const page = await c.newPage();
  page.errors = [];
  page.on("console", (m) => { if (m.type() === "error") page.errors.push(m.text()); });
  page.on("pageerror", (e) => page.errors.push(String(e)));
  return page;
}

// home story frames, motion on
for (const width of [1440, 390]) {
  const page = await ctx(width, false);
  await page.goto(BASE + "/", { waitUntil: "networkidle" }).catch(() => {});
  await page.waitForTimeout(width > 500 ? 5000 : 2500);
  const H = await page.evaluate(() => document.documentElement.scrollHeight);
  const stops = await page.evaluate(() => {
    const top = (s) => document.querySelector(s).getBoundingClientRect().top + scrollY;
    const vh = innerHeight;
    return { hero: 0, eyeMid: top("#hero") + vh * 0.75, eye: top("#hero") + vh * 1.45, qday: top("#qday") + vh * 0.05, qdayEnd: top("#qday") + vh * 1.2, tree: top("#keytree") + vh * 0.4, treeEnd: top("#keytree") + vh * 1.4, kill: top("#kill"), live: top("#live"), token: top("#token"), finale: top("#finale") + vh * 0.0, footer: document.documentElement.scrollHeight - vh };
  });
  for (const [name, y] of Object.entries(stops)) {
    await page.evaluate((y) => (window.__lenis ? window.__lenis.scrollTo(y, { immediate: true, force: true }) : scrollTo(0, y)), y);
    await page.waitForTimeout(1600);
    await page.screenshot({ path: path.join(OUT, `story-${name}-${width}.png`) });
  }
  const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  report.push({ page: "/ story", width, errors: page.errors, overflow: over, height: H, gl: await page.evaluate(() => document.documentElement.className) });
  await page.context().close();
}

if (!ONLY_HOME) for (const width of [1440, 390]) {
  const page = await ctx(width, true);
  for (const p of PAGES) {
    await page.goto(BASE + p, { waitUntil: "networkidle" }).catch(() => {});
    await page.waitForTimeout(p === "/verify" || p === "/status" ? 2500 : 1200);
    // walk the page once so lazy art loads before the full-page capture
    await page.evaluate(async () => { for (let y = 0; y < document.documentElement.scrollHeight; y += innerHeight * 0.8) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 120)); } scrollTo(0, 0); });
    await page.waitForTimeout(900);
    const name = p === "/" ? "home" : p.slice(1);
    await page.screenshot({ path: path.join(OUT, `${name}-${width}.png`), fullPage: true });
    const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    report.push({ page: p, width, errors: page.errors.filter((e) => !(p === "/nope" && /404/.test(e))), overflow: over });
    page.errors = [];
  }
  await page.context().close();
}
await browser.close();
for (const r of report) console.log(`${r.page.padEnd(12)} @${r.width}  errors ${r.errors.length}  overflow ${r.overflow}px${r.gl ? "  html." + r.gl.replace(/ /g, ".") : ""}${r.errors.length ? "\n   " + r.errors.slice(0, 3).join("\n   ") : ""}`);
