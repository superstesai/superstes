// Admin panel proof: log in with ADMIN-PASSWORD.txt, wait for live status + kit, shoot at 1440 and 390, set a banner and
// check it shows on /docs, then clear it. Prints console errors per page. node scripts/admin-shots.mjs [base]
import fs from "node:fs";
import crypto from "node:crypto";
import { chromium } from "playwright-core";
const BASE = process.argv[2] || "http://127.0.0.1:5520";
// the file holds a note line and the password; pick the token that matches ADMIN_HASH in .env
const HASH = fs.readFileSync(".env", "utf8").match(/^ADMIN_HASH=scrypt:([0-9a-f]+):([0-9a-f]+)/m);
const PW = fs.readFileSync("ADMIN-PASSWORD.txt", "utf8").split(/\s+/).find((t) => t && crypto.scryptSync(t, Buffer.from(HASH[1], "hex"), 64).toString("hex") === HASH[2]);
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe" });
for (const [w, h] of [[1440, 900], [390, 844]]) {
  const c = await browser.newContext({ viewport: { width: w, height: h }, ignoreHTTPSErrors: true });
  const p = await c.newPage();
  const errors = [];
  p.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(BASE + "/admin");
  await p.fill("#pw", PW);
  await p.click("#login-form button[type=submit]");
  await p.waitForSelector("#editor:not([hidden])", { timeout: 15000 });
  await p.waitForFunction(() => !document.querySelector("#status").textContent.includes("loading"), null, { timeout: 30000 });
  await p.waitForTimeout(1000);
  await p.screenshot({ path: `shots/final/admin-${w}.png`, fullPage: true });
  if (w === 1440) {
    await p.fill("#banner", "The demo chain restarts nightly. Mainnet is untouched.");
    await p.click("#cfg-form button[type=submit]");
    await p.waitForTimeout(800);
    const d = await c.newPage();
    d.on("pageerror", (e) => errors.push(String(e)));
    await d.goto(BASE + "/docs", { waitUntil: "networkidle" });
    const shown = await d.textContent(".ops-banner").catch(() => null);
    await d.screenshot({ path: "shots/final/admin-banner-docs-1440.png" });
    console.log("banner on /docs:", shown);
    await p.fill("#banner", "");
    await p.click("#cfg-form button[type=submit]");
    await p.waitForTimeout(800);
  }
  console.log(w, "status:", (await p.textContent("#status")).replace(/\s+/g, " ").slice(0, 300), "| kit items:", await p.locator("#kit li").count(), "| errors:", errors.length, errors.slice(0, 3));
  await c.close();
}
await browser.close();
