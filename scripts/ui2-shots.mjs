// BRIEF-UI2 screenshots into shots/ui2/: the chat (empty, with a policy card, with a trade card), the terminal (help +
// a table), the download page, the wallet, at 1440 and 390. Prints console errors and horizontal overflow per shot.
// node scripts/ui2-shots.mjs [base] [only]   (only = comma list of shot names)
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const BASE = process.argv[2] || "http://127.0.0.1:5520";
const ONLY = (process.argv[3] || "").split(",").filter(Boolean);
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const OUT = path.resolve("shots/ui2");
fs.mkdirSync(OUT, { recursive: true });
for (let i = 0; i < 180; i++) { const h = await fetch(BASE + "/healthz").then((r) => r.json()).catch(() => ({})); if (h.fork === "ready") break; await new Promise((r) => setTimeout(r, 1000)); }
const browser = await chromium.launch({ executablePath: CHROME });
const report = [];

async function page(width) {
  const c = await browser.newContext({ viewport: { width, height: width < 500 ? 844 : 900 }, deviceScaleFactor: 1, isMobile: width < 500, hasTouch: width < 500, reducedMotion: "reduce" });
  const p = await c.newPage();
  p.errors = [];
  p.on("console", (m) => { if (m.type() === "error") p.errors.push(m.text()); });
  p.on("pageerror", (e) => p.errors.push(String(e)));
  return p;
}
const overflow = (p) => p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
async function shot(p, name, full = false) {
  await p.screenshot({ path: path.join(OUT, name + ".png"), fullPage: full });
  report.push({ name, errors: p.errors.slice(), overflow: await overflow(p) });
  p.errors.length = 0;
}
async function chatSay(p, text) {
  await p.fill("#chat-input", text);
  await p.press("#chat-input", "Enter");
  await p.waitForFunction(() => !document.querySelector(".msg.streaming"), null, { timeout: 120_000 });
  await p.waitForTimeout(300);
}

async function motionPage(width) {
  const c = await browser.newContext({ viewport: { width, height: width < 500 ? 844 : 900 }, deviceScaleFactor: 1, isMobile: width < 500, hasTouch: width < 500, reducedMotion: "no-preference" });
  const p = await c.newPage();
  p.errors = [];
  p.on("console", (m) => { if (m.type() === "error") p.errors.push(m.text()); });
  p.on("pageerror", (e) => p.errors.push(String(e)));
  return p;
}
const scrollTo = (p, y) => p.evaluate((y) => (window.__lenis ? window.__lenis.scrollTo(y, { immediate: true, force: true }) : scrollTo(0, y)), y);
const SHOTS = {
  // the hero title fix: WebGL on desktop (title in front of the wings, behind the head), static on phones, parallax frames
  async hero(width) {
    const p = await motionPage(width);
    await p.goto(BASE + "/", { waitUntil: "networkidle" });
    await p.waitForTimeout(width > 500 ? 6500 : 3000);
    await shot(p, `hero-title-${width}`);
    if (width > 500) {
      for (const [i, [x, y]] of [[200, 150], [1240, 760], [720, 450]].entries()) { await p.mouse.move(x, y, { steps: 8 }); await p.waitForTimeout(1600); await p.screenshot({ path: path.join(OUT, `hero-title-parallax-${i + 1}.png`), clip: { x: 220, y: 120, width: 1000, height: 380 } }); }
      const H = await p.evaluate(() => innerHeight);
      await scrollTo(p, H * 0.5); await p.waitForTimeout(1500); await p.screenshot({ path: path.join(OUT, "hero-title-zoom-1440.png") });
    }
    // static path: reduced motion (no WebGL): same layering with the head picture
    const s = await page(width);
    await s.goto(BASE + "/", { waitUntil: "networkidle" });
    await s.waitForTimeout(1500);
    await shot(s, `hero-title-static-${width}`);
    await p.context().close(); await s.context().close();
  },
  async ornaments(width) {
    const p = await page(width);
    await p.goto(BASE + "/", { waitUntil: "networkidle" });
    await p.waitForTimeout(2500);
    for (const id of ["eye-layer", "keytree", "kill", "finale"]) {
      await p.evaluate((id) => document.getElementById(id).scrollIntoView({ block: "start" }), id);
      await p.waitForTimeout(1800);
      await shot(p, `orn-${id}-${width}`);
    }
    await p.context().close();
  },
  async desk(width) {
    const p = await page(width);
    await p.goto(BASE + "/", { waitUntil: "networkidle" });
    await p.evaluate(() => document.getElementById("desk").scrollIntoView({ block: "start" }));
    await p.waitForSelector("#desk-input", { timeout: 20_000 });
    await p.fill("#desk-input", "Try to drain it");
    await p.press("#desk-input", "Enter");
    await p.waitForFunction(() => !document.querySelector(".msg.streaming") && document.querySelector(".tc-kill-test"), null, { timeout: 120_000 });
    await p.waitForTimeout(400);
    await p.evaluate(() => document.getElementById("desk").scrollIntoView({ block: "start" }));
    await shot(p, `home-desk-${width}`);
    await p.evaluate(() => document.getElementById("get").scrollIntoView({ block: "start" }));
    await p.waitForTimeout(400);
    await shot(p, `home-download-${width}`);
    await p.context().close();
  },
  async chat(width) {
    const p = await page(width);
    await p.goto(BASE + "/app", { waitUntil: "networkidle" });
    await p.evaluate(() => localStorage.clear());
    await p.reload({ waitUntil: "networkidle" });
    await shot(p, `chat-empty-${width}`);
    await chatSay(p, "Buy $20 of NVDA every day, max $100 a week");
    await shot(p, `chat-policy-${width}`);
    await p.click(".tc-policy .confirm");
    await p.waitForSelector(".tc-kv >> text=create tx", { timeout: 120_000 });
    await chatSay(p, "Fund it with $200");
    await chatSay(p, "Run my rules now");
    await p.evaluate(() => document.querySelector(".tc-trade, .tc-decision")?.scrollIntoView({ block: "center" }));
    await shot(p, `chat-trade-${width}`);
    await chatSay(p, "/leaves");
    await chatSay(p, "Try to drain it");
    await shot(p, `chat-full-${width}`, true);
    await p.context().close();
  },
  async terminal(width) {
    const p = await page(width);
    await p.goto(BASE + "/terminal", { waitUntil: "networkidle" });
    await p.waitForSelector(".xterm-screen", { timeout: 20_000 });
    await p.waitForTimeout(600);
    await p.click(".term-screen");
    for (const line of ["help", "agents"]) { await p.keyboard.type(line); await p.keyboard.press("Enter"); await p.waitForTimeout(2500); }
    await p.evaluate(() => document.getElementById("term").scrollIntoView({ block: "start" }));
    await shot(p, `terminal-${width}`);
    await p.context().close();
  },
  async download(width) {
    const p = await page(width);
    await p.goto(BASE + "/download", { waitUntil: "networkidle" });
    await shot(p, `download-${width}`, true);
    await p.context().close();
  },
  // the wallet flow on the fork: create -> receive (faucet) -> send -> swap -> lifeboat -> rotate the owner key
  async wallet(width) {
    const p = await page(width);
    // an ordinary ECDSA wallet for the lifeboat: an EIP-1193 provider that forwards to the fork (anvil auto-impersonates)
    const EOA = "0x00000000000000000000000000000000000B0a75";
    await p.exposeFunction("__forkRpc", async (method, params) => {
      const r = await fetch("http://127.0.0.1:5521", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
      const j = await r.json();
      if (j.error) throw new Error(j.error.message);
      return j.result;
    });
    await p.addInitScript((eoa) => { window.ethereum = { request: async ({ method, params = [] }) => (method === "eth_requestAccounts" || method === "eth_accounts" ? [eoa] : window.__forkRpc(method, params)) }; }, EOA);
    await fetch(BASE + "/api/fork/faucet", { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ address: EOA, asset: "ETH", amount: 0.5 }) });
    await p.goto(BASE + "/wallet", { waitUntil: "networkidle" });
    await shot(p, `wallet-start-${width}`);
    const status = () => p.locator("#w-status").textContent();
    const waitIdle = (sel) => p.waitForFunction((s) => !document.querySelector(s).disabled, sel, { timeout: 120_000 });
    await p.click("#w-create");
    await p.waitForSelector("#w-main:not([hidden])", { timeout: 120_000 });
    await p.waitForFunction(() => document.querySelector("#w-qr path"), null, { timeout: 20_000 });
    await shot(p, `wallet-create-${width}`);
    await p.click('[data-faucet="USDG:200"]'); await waitIdle('[data-faucet="USDG:200"]');
    await p.waitForTimeout(500);
    await p.evaluate(() => document.getElementById("h-bal").scrollIntoView({ block: "start" }));
    await shot(p, `wallet-receive-${width}`);
    await p.selectOption("#s-token", "USDG");
    await p.fill("#s-amt", "12.5");
    await p.fill("#s-to", "0x000000000000000000000000000000000000dEaD");
    await p.click("#s-go"); await waitIdle("#s-go");
    report.push({ name: `wallet-send-${width}`, errors: (await status()).includes("withdraw: done") ? [] : ["send: " + (await status())], overflow: null });
    await p.fill("#x-usd", "25");
    await p.click("#x-go"); await waitIdle("#x-go");
    const sw = await status();
    report.push({ name: `wallet-swap-${width}`, errors: sw.includes("swap: done") ? [] : ["swap: " + sw], overflow: null });
    await p.evaluate(() => document.getElementById("h-swap").scrollIntoView({ block: "start" }));
    await shot(p, `wallet-send-swap-${width}`);
    await p.click("#b-connect"); await waitIdle("#b-connect");
    await p.waitForSelector("#b-rows tr", { timeout: 20_000 });
    if (await p.locator("#b-seed").count()) { await p.click("#b-seed"); await p.waitForSelector("#b-rows input", { timeout: 60_000 }); }
    await p.click("#b-move"); await waitIdle("#b-move");
    await p.waitForTimeout(800);
    await p.evaluate(() => document.getElementById("h-boat").scrollIntoView({ block: "start" }));
    await shot(p, `wallet-lifeboat-${width}`);
    await p.click("#k-rotate"); await waitIdle("#k-rotate");
    const rot = await status();
    report.push({ name: `wallet-rotate-${width}`, errors: rot.includes("Owner key rotated") ? [] : ["rotate: " + rot], overflow: null });
    await p.evaluate(() => document.getElementById("h-keys").scrollIntoView({ block: "start" }));
    await shot(p, `wallet-keys-${width}`);
    // backup -> recover in a fresh browser
    await p.fill("#w-pass", "correct horse battery staple");
    const [dl] = await Promise.all([p.waitForEvent("download"), p.click("#w-backup")]);
    const file = path.join(OUT, `../../data/backup-${width}.json`);
    await dl.saveAs(file);
    const addr = await p.locator("#h-acct").textContent();
    await shot(p, `wallet-${width}`, true);
    const q = await page(width);
    await q.goto(BASE + "/wallet", { waitUntil: "networkidle" });
    await q.setInputFiles("#w-file", file);
    await q.fill("#w-pass-r", "correct horse battery staple");
    await q.click("#w-recover");
    await q.waitForSelector("#w-main:not([hidden])", { timeout: 60_000 });
    const got = await q.locator("#h-acct").textContent();
    report.push({ name: `wallet-recover-${width}`, errors: got === addr ? [] : [`recover opened ${got}, expected ${addr}`], overflow: null });
    await q.context().close();
    await p.context().close();
  },
};
for (const [name, fn] of Object.entries(SHOTS)) {
  if (ONLY.length && !ONLY.includes(name)) continue;
  for (const width of [1440, 390]) {
    try { await fn(width); } catch (e) { report.push({ name: `${name}-${width}`, errors: ["SCRIPT: " + e.message.split("\n")[0]], overflow: null }); }
  }
}
await browser.close();
for (const r of report) console.log(`${r.name.padEnd(22)} errors ${r.errors.length}  overflow ${r.overflow}px${r.errors.length ? "\n  " + r.errors.join("\n  ") : ""}`);
