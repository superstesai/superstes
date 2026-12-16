// Outsider click-through in headless Chrome (playwright-core + installed Chrome) against a running `npm start`.
// Every page at 1440 and 390 wide: 0 console errors, no horizontal scroll, every internal link answers 200. Then the
// real flows: the chat on /app (chips, policy card, Confirm with a browser-made owner key, fund, tick -> trade card,
// slash menu, Esc), /api/chat SSE and /api/term without an LLM key, /terminal, /download + installers, Manual mode
// (/app/manual: compile, create, fund, tick, skip a day, pause signed in the browser), /killtest (drain, replay,
// random), /exposure. Screenshots to shots/<page>-<width>.png. node scripts/e2e-ui.mjs [base]
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const BASE = process.argv[2] || "http://127.0.0.1:5520";
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const SHOTS = path.resolve("shots");
fs.mkdirSync(SHOTS, { recursive: true });
const PAGES = ["/", "/app", "/app/manual", "/wallet", "/terminal", "/download", "/killtest", "/exposure", "/agents", "/verify", "/status", "/docs", "/manifesto", "/nope"];
const results = [];
const ok = (name, cond, detail = "") => { results.push({ name, ok: !!cond, detail }); console.log(`${cond ? "PASS" : "FAIL"} ${name}${detail ? "  " + detail : ""}`); if (!cond) process.exitCode = 1; };

const browser = await chromium.launch({ executablePath: CHROME });
async function newPage(width) {
  const ctx = await browser.newContext({ viewport: { width, height: width < 500 ? 844 : 900 }, deviceScaleFactor: 1, isMobile: width < 500, hasTouch: width < 500, reducedMotion: "reduce" });
  const page = await ctx.newPage();
  page.errors = [];
  page.on("console", (m) => { if (m.type() === "error") page.errors.push(m.text()); });
  page.on("pageerror", (e) => page.errors.push(String(e)));
  return page;
}
const noHScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const settle = (page, ms = 1500) => page.waitForLoadState("networkidle").catch(() => {}).then(() => page.waitForTimeout(ms));

// ------------------------------------------------------------------ every page, both widths
const links = new Set();
for (const width of [1440, 390]) {
  const page = await newPage(width);
  for (const p of PAGES) {
    await page.goto(BASE + p);
    await settle(page, p === "/verify" || p === "/status" || p === "/terminal" ? 3000 : 1200);
    const name = p === "/" ? "home" : p.slice(1).replace(/\//g, "-");
    await page.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`), fullPage: true });
    ok(`${p} @${width}: no console errors`, page.errors.length === 0 || (p === "/nope" && page.errors.every((e) => /404/.test(e))), page.errors.slice(0, 2).join(" | "));
    ok(`${p} @${width}: no horizontal scroll`, await noHScroll(page));
    page.errors = [];
    for (const h of await page.$$eval("a[href^='/']", (as) => as.map((a) => a.getAttribute("href")))) links.add(h.split("#")[0]);
  }
  await page.context().close();
}
for (const l of links) {
  const r = await fetch(BASE + l);
  ok(`link ${l}`, r.status === 200 || l === "/nope", "HTTP " + r.status);
}

// ------------------------------------------------------------------ the chat (/app) and the agent endpoints
{
  // /api/chat without an LLM key: SSE events, rules engine label, a card, then done
  const r = await fetch(BASE + "/api/chat", { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ text: "What happens on Q-Day?" }) });
  const ev = (await r.text()).split("\n\n").filter((x) => x.startsWith("data: ")).map((x) => JSON.parse(x.slice(6)));
  ok("/api/chat SSE: rules engine (no LLM) answers with cards", r.headers.get("content-type").startsWith("text/event-stream") && ev[0]?.engine === "rules engine (no LLM)" && ev.some((e) => e.type === "card") && ev.at(-1)?.type === "done", `${ev.length} events`);
  const big = await fetch(BASE + "/api/chat", { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ text: "x".repeat(2001) }) });
  ok("/api/chat refuses a message over 2,000 characters", big.status === 400, "HTTP " + big.status);
  const t = await (await fetch(BASE + "/api/term", { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ line: "rm -rf /", cols: 80 }) })).json();
  ok("/api/term: not a shell", /unknown command "rm", type help/.test(t.ansi), t.ansi.replace(/\x1b\[[0-9;]*m/g, ""));
  const a = await (await fetch(BASE + "/api/term", { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ line: "agents", cols: 90 }) })).json();
  ok("/api/term agents: box-drawn table + CLI line", a.ansi.includes("┌") && a.cli === "npx superstes agents");
}
{
  const page = await newPage(1440);
  await page.goto(BASE + "/app");
  await settle(page);
  await page.evaluate(() => localStorage.removeItem("chat.convs"));
  await page.reload();
  await settle(page);
  ok("/app chat: empty state with 5 suggestion chips", (await page.$$(".chat-empty .chip")).length === 5);
  await page.fill("#chat-input", "/");
  ok("/app chat: slash menu opens on /", await page.isVisible(".slash-menu"));
  await page.press("#chat-input", "Escape");
  ok("/app chat: Esc closes the slash menu", !(await page.isVisible(".slash-menu")));
  await page.fill("#chat-input", "");
  await page.click(".chat-empty .chip >> nth=0");
  await page.waitForSelector(".tc-policy .confirm", { timeout: 60000 });
  ok("/app chat: chip -> POLICY card", true, (await page.textContent(".tc-policy .tc-m")) || "");
  await page.click(".tc-policy .confirm");
  await page.waitForSelector(".tc-kv >> text=create tx", { timeout: 120000 });
  ok("/app chat: Confirm makes the owner key here and creates the account", await page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith("fork.owner."))));
  for (const msg of ["Fund it with $200", "Run my rules now"]) {
    await page.fill("#chat-input", msg);
    await page.press("#chat-input", "Enter");
    await page.waitForFunction(() => !document.querySelector(".msg.streaming"), null, { timeout: 120000 });
  }
  ok("/app chat: tick -> TRADE card with leaf, auth path and tx", await page.isVisible(".tc-trade >> text=WOTS+ leaf"));
  ok("/app chat: no console errors", page.errors.length === 0, page.errors.join(" | "));
  await page.context().close();
  const small = await newPage(390);
  await small.goto(BASE + "/app");
  await settle(small);
  await small.click("[data-side-toggle]");
  ok("/app @390: conversations drawer opens", await small.evaluate(() => document.querySelector(".chat-side").classList.contains("open")));
  await small.keyboard.press("Escape");
  ok("/app @390: Esc closes the drawer", await small.evaluate(() => !document.querySelector(".chat-side").classList.contains("open")));
  await small.context().close();
}
{
  const page = await newPage(1440);
  await page.goto(BASE + "/terminal");
  await page.waitForSelector(".xterm-screen", { timeout: 20000 });
  await page.click(".term-screen");
  for (const line of ["help", "agents", "status"]) { await page.keyboard.type(line); await page.keyboard.press("Enter"); await page.waitForTimeout(1500); }
  const text = await page.evaluate(() => document.querySelector(".xterm-rows")?.textContent || document.querySelector(".xterm-accessibility")?.textContent || "");
  ok("/terminal: help, agents, status run; Copy as CLI line set", (await page.textContent("[data-cli]")).startsWith("npx superstes"), text.slice(0, 60));
  ok("/terminal: no console errors (canvas renderer, CSP nonce)", page.errors.length === 0, page.errors.slice(0, 2).join(" | "));
  await page.context().close();
}
{
  const page = await newPage(1440);
  await page.goto(BASE + "/download");
  await settle(page);
  const sh = await page.textContent('[data-cmd="sh"]');
  ok("/download: install line carries this origin", sh === `curl -fsSL ${BASE}/install.sh | bash`, sh);
  const m = await (await fetch(BASE + "/download/manifest.json")).json();
  const sums = await (await fetch(BASE + "/download/checksums.txt")).text();
  ok("/download: checksums.txt lists the CLI tarball shown on the page", sums.includes(m.files[0].sha256) && (await page.textContent('[data-f="cli-sha"]')) === m.files[0].sha256, m.files[0].name);
  const inst = await (await fetch(BASE + "/install.sh")).text();
  ok("/install.sh: origin written in, checksum checked before npm i -g", inst.includes(BASE) && inst.indexOf("SHA-256 mismatch") < inst.indexOf("npm install --global"));
  await page.context().close();
}

// ------------------------------------------------------------------ Manual mode (/app/manual) at 390 (the harder width)
// re-runnable: move past any earlier price shock so the 24 h stop window starts clean
await fetch(BASE + "/api/fork/warp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ days: 2 }) });
{
  const page = await newPage(390);
  await page.goto(BASE + "/app/manual");
  await settle(page);
  await page.click("#b-compile");
  await page.waitForSelector("#compiled:not([hidden])");
  ok("/app/manual compile shows JSON", (await page.textContent("#c-json")).includes('"perWeekUsd": 100'), await page.textContent("#compiler"));
  await page.click("#b-create");
  await page.waitForSelector("#s-acct:not([hidden])", { timeout: 120000 });
  await page.waitForFunction(() => /0x[0-9a-fA-F]{40}/.test(document.querySelector("#a-addr").textContent));
  const addr = await page.textContent("#a-addr");
  ok("/app/manual account created (owner key made in the browser)", /^0x[0-9a-fA-F]{40}$/.test(addr), addr);
  await page.click("#b-fund");
  await page.waitForFunction(() => /100/.test(document.querySelector("#a-bal").textContent), null, { timeout: 30000 });
  await page.click("#b-tick");
  await page.waitForFunction(() => document.querySelector("#a-journal").textContent.includes("scheduled buy"), null, { timeout: 60000 });
  ok("/app/manual tick -> trade in the journal", true, (await page.textContent("#a-journal tr")).slice(0, 120));
  await page.click("#b-warp");
  await page.waitForFunction(() => document.querySelectorAll("#a-journal .pill.ok").length >= 2, null, { timeout: 60000 });
  ok("/app/manual skip 1 day -> second trade", true);
  await page.screenshot({ path: path.join(SHOTS, "app-flow-390.png"), fullPage: true });
  await page.click("#b-pause");
  await page.waitForFunction(() => /done/.test(document.querySelector("#o-status").textContent), null, { timeout: 60000 });
  ok("/app/manual pause signed in the browser", /Signed in this browser with owner key 0/.test(await page.textContent("#o-status")), await page.textContent("#o-status"));
  await page.waitForFunction(() => document.querySelector("#a-caps").textContent.includes("paused"));
  // caps and withdraw: the browser checks the server's intent against what was typed, then signs (AUDIT-1 S-H2)
  await page.fill("#o-week", "120");
  await page.evaluate(() => (document.querySelector("#o-status").textContent = ""));
  await page.click("#b-caps");
  await page.waitForFunction(() => /done|differs|Error/i.test(document.querySelector("#o-status").textContent) || document.querySelector(".toast"), null, { timeout: 60000 });
  await page.waitForFunction(() => document.querySelector("#a-caps").textContent.includes("$120.00"), null, { timeout: 30000 }).catch(() => {});
  ok("/app/manual caps changed, signed in the browser after the intent check", (await page.textContent("#a-caps")).includes("$120.00"), await page.textContent("#o-status"));
  await page.fill("#w-amt", "1");
  await page.fill("#w-to", "0x000000000000000000000000000000000000dEaD");
  await page.evaluate(() => (document.querySelector("#o-status").textContent = ""));
  await page.click("#b-withdraw");
  await page.waitForFunction(() => /done/.test(document.querySelector("#o-status").textContent), null, { timeout: 60000 }).catch(() => {});
  ok("/app/manual withdraw 1 USDG signed in the browser after the intent check", /withdraw: done/.test(await page.textContent("#o-status")), await page.textContent("#o-status"));
  ok("/app/manual no console errors in the flow", page.errors.length === 0, page.errors.join(" | "));
  ok("/app/manual flow: no horizontal scroll", await noHScroll(page));
  await page.context().close();
  const big = await newPage(1440);
  await big.goto(BASE + "/app/manual?account=" + addr);
  await settle(big, 2500);
  await big.screenshot({ path: path.join(SHOTS, "app-flow-1440.png"), fullPage: true });
  ok("/app/manual reopen from localStorage-less context shows state", (await big.textContent("#a-addr")) === addr);
  await big.context().close();
}

// ------------------------------------------------------------------ /killtest
for (const width of [1440, 390]) {
  const page = await newPage(width);
  await page.goto(BASE + "/killtest");
  await settle(page);
  ok(`/killtest @${width}: key printed`, /^0x[0-9a-f]{64}$/.test(await page.textContent("#k-key")));
  const before = Number((await page.textContent("#k-att")).replace(/,/g, ""));
  await page.click("#b-drain");
  await page.waitForFunction((b) => Number(document.querySelector("#k-att").textContent.replace(/,/g, "")) >= b + 3, before, { timeout: 60000 });
  await page.waitForTimeout(1600);
  await page.click("#b-reuse");
  await page.waitForFunction((b) => Number(document.querySelector("#k-att").textContent.replace(/,/g, "")) >= b + 4, before, { timeout: 60000 });
  await page.waitForTimeout(1600);
  await page.click("#b-random");
  await page.waitForFunction((b) => Number(document.querySelector("#k-att").textContent.replace(/,/g, "")) >= b + 5, before, { timeout: 60000 });
  const att = Number((await page.textContent("#k-att")).replace(/,/g, "")), rev = Number((await page.textContent("#k-rev")).replace(/,/g, ""));
  ok(`/killtest @${width}: every attempt reverted`, att === rev && (await page.textContent("#k-succ")) === "0", `${rev}/${att}`);
  await page.screenshot({ path: path.join(SHOTS, `killtest-after-${width}.png`), fullPage: true });
  ok(`/killtest @${width}: no console errors`, page.errors.length === 0, page.errors.join(" | "));
  await page.context().close();
}

// ------------------------------------------------------------------ /exposure
{
  const page = await newPage(1440);
  await page.goto(BASE + "/exposure");
  await settle(page);
  const share = await page.textContent("#e-share");
  ok("/exposure shows a measured share", /%$/.test(share), share + " " + (await page.textContent("#e-line")).slice(0, 140));
  await page.context().close();
}

await browser.close();
const pass = results.filter((r) => r.ok).length;
console.log(`\n${pass}/${results.length} passed`);
fs.writeFileSync(path.join("data", "e2e-ui.json"), JSON.stringify({ at: new Date().toISOString(), base: BASE, pass, total: results.length, results }, null, 1));
