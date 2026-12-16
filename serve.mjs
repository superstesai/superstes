// Local server: the plain site from web/ (web-launched/ once the admin flips Launched), the /api/* the pages read, and
// the local fork stack: read-only mainnet proxy (5522) -> anvil fork of Robinhood Chain (5521) -> contracts + agents.
// Mainnet is only ever read. Every write goes to the local fork. `npm start`, then http://127.0.0.1:5520.
import http from "node:http";
import fs from "node:fs";
import zlib from "node:zlib";
import crypto, { createHash } from "node:crypto";
import path from "node:path";
import { loadEnv } from "./server/env.mjs";
import { tail as errorTail } from "./server/errlog.mjs";

loadEnv();
const { ROOT, PORT, HOST, PROXY_PORT, FORK_PORT, BRAND, CHAIN, SYMBOLS, FEES, STOCKS, TICK_MS, now, readJson } = await import("./server/config.mjs");
const { initRpc, upstream, probe, rpcState } = await import("./server/rpc.mjs");
const { startMainnetProxy } = await import("./server/proxy.mjs");
const fork = await import("./server/fork.mjs");
const runtime = await import("./server/agent/runtime.mjs");
const journal = await import("./server/agent/journal.mjs");
const { passphrase } = await import("./server/agent/keys.mjs");
const killtest = await import("./server/killtest.mjs");
const exposure = await import("./server/exposure.mjs");
const prices = await import("./server/prices.mjs");
const { compile, llmConfig } = await import("./lib/llm.mjs");
const { summarize } = await import("./lib/rules.mjs");
const { handleAdmin, siteConfig, tokenLive, ops, setStatusProvider, LAUNCH_PLACEHOLDER } = await import("./server/admin.mjs");
const chat = await import("./server/chat.mjs");
const ornaments = await import("./server/ornaments.mjs");
const wallet = await import("./server/wallet.mjs");

const WEB = path.join(ROOT, "web");
const WEB_LAUNCHED = path.join(ROOT, "web-launched");
const NOBLE = path.join(ROOT, "node_modules", "@noble", "hashes", "esm");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8", ".sol": "text/plain; charset=utf-8", ".avif": "image/avif", ".webp": "image/webp", ".jpg": "image/jpeg", ".woff2": "font/woff2", ".tgz": "application/gzip", ".zip": "application/zip", ".sh": "text/plain; charset=utf-8", ".ps1": "text/plain; charset=utf-8", ".webmanifest": "application/manifest+json" };
const PAGES = { "/": "index.html", "/app": "app.html", "/killtest": "killtest.html", "/exposure": "exposure.html", "/agents": "agents.html", "/verify": "verify.html", "/status": "status.html", "/docs": "docs.html", "/manifesto": "manifesto.html", "/terminal": "terminal.html", "/download": "download.html", "/wallet": "wallet.html", "/app/manual": "manual.html" };
const SOURCES = { "SuperstesAccount.sol": "contracts/src/SuperstesAccount.sol", "SuperstesFactory.sol": "contracts/src/SuperstesFactory.sol", "WotsVerifier.sol": "contracts/src/WotsVerifier.sol", "Interfaces.sol": "contracts/src/Interfaces.sol", "SuperstesAccount.t.sol": "contracts/test/SuperstesAccount.t.sol", "Fork.t.sol": "contracts/test/Fork.t.sol", "Helpers.sol": "contracts/test/Helpers.sol", "Deploy.s.sol": "contracts/script/Deploy.s.sol", "wots.mjs": "lib/wots.mjs", "rules.mjs": "lib/rules.mjs", "runtime.mjs": "server/agent/runtime.mjs", "killtest.mjs": "server/killtest.mjs", "exposure.mjs": "server/exposure.mjs" };
const RPC_METHODS = new Set(["eth_call", "eth_blockNumber", "eth_chainId", "eth_getBlockByNumber", "eth_getCode", "eth_getBalance"]);
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`, ...String(process.env.ALLOWED_HOSTS || "").split(",").map((s) => s.trim()).filter(Boolean)]);
const STARTED = now();
const big = (_, v) => (typeof v === "bigint" ? v.toString() : v);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fail = (status, msg, expose = false) => Object.assign(new Error(msg), { status, expose });

// ------------------------------------------------------------------ http helpers
function send(res, status, body, type, cache = "no-store") {
  const headers = { "content-type": type, "cache-control": cache, "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin" };
  // style elements made by vendored code (xterm.js) need this response's nonce; style attributes stay blocked
  if (type.startsWith("text/html")) Object.assign(headers, { "content-security-policy": "default-src 'self'; img-src 'self' data:; style-src 'self'" + (res.cspNonce ? ` 'nonce-${res.cspNonce}'` : "") + "; script-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'", "x-frame-options": "DENY" });
  res.writeHead(status, headers);
  res.end(body);
}
const json = (res, obj, status = 200) => send(res, status, JSON.stringify(obj, big), "application/json; charset=utf-8");
async function body(req) {
  if (!/^application\/json/.test(req.headers["content-type"] || "")) throw fail(415, "send application/json");
  const parts = [];
  let n = 0;
  for await (const d of req) { n += d.length; if (n > 64e3) throw fail(413, "request too large"); parts.push(d); }
  try { return JSON.parse(Buffer.concat(parts).toString() || "{}"); } catch { throw fail(400, "bad JSON"); }
}
function sameOrigin(req) {
  const o = req.headers.origin;
  if (!o) return req.headers["sec-fetch-site"] ? ["same-origin", "none"].includes(req.headers["sec-fetch-site"]) : true;
  try { return new URL(o).host === req.headers.host; } catch { return false; }
}
// simple per-IP limiter for the write endpoints (fork demo)
const hits = new Map();
// the agent's own tool calls come from 127.0.0.1 with the internal header: count them against the visitor's IP
const clientIp = (req) => (req.headers["x-superstes-internal"] === chat.INTERNAL && req.headers["x-superstes-ip"] ? String(req.headers["x-superstes-ip"]).slice(0, 64) : req.socket.remoteAddress || "?");
function limit(req, key, max, windowMs = 60_000) {
  const ip = clientIp(req);
  const k = ip + key, t = Date.now();
  const h = (hits.get(k) || []).filter((x) => t - x < windowMs);
  if (h.length >= max) throw fail(429, "too many requests, slow down");
  h.push(t);
  hits.set(k, h);
  if (hits.size > 10_000) hits.clear();
}
const needFork = () => {
  // FORK=0 (small servers): the site runs on read-only mainnet data and says so, instead of a bare "fork is off"
  if (process.env.FORK === "0") throw fail(503, "demo chain offline on this server: the local fork that runs agents, the wallet and the kill test is not running here. Mainnet data on this site is read-only and live.", true);
  if (fork.state.status !== "ready") throw fail(503, `the demo chain (local fork) is ${fork.state.status}${fork.state.error ? ": " + fork.state.error : ""}`, true);
};

// ------------------------------------------------------------------ payloads
const brandPayload = () => {
  const { name, tagline, one_liner, story, root, pq_line, domain, x, chain, palette } = BRAND;
  const cfg = siteConfig();
  return { name, tagline, one_liner, story, root, pq_line, domain, x, chain, palette, ...(tokenLive(cfg) ? { ticker: BRAND.ticker, ca: cfg.ca, buyUrl: cfg.buyUrl } : {}) };
};

async function agentsPayload() {
  const rows = [];
  for (const r of runtime.listAccounts().filter((x) => x.status !== "lost")) {
    let s = null;
    try { s = fork.state.status === "ready" ? (await runtime.accountState(r.address)).onchain : null; } catch { s = null; }
    const last = journal.entries({ account: r.address, limit: 1, kinds: ["trade", "refused", "skip", "owner", "error", "attack"] })[0] || null;
    rows.push({
      address: r.address, label: r.label, demo: r.demo, summary: summarize(r.rules.policy), compiler: r.rules.compiler, createdAt: r.createdAt,
      status: !s ? "fork offline" : s.paused ? "paused" : s.leavesWarning ? "low keys" : "active",
      spentTodayUsd: s?.spentTodayUsd ?? null, spentThisWeekUsd: s?.spentThisWeekUsd ?? null,
      caps: s ? { perActionUsd: s.policy.maxPerActionUsd, perDayUsd: s.policy.maxPerDayUsd, perWeekUsd: s.policy.maxPerWeekUsd, maxSlippageBps: s.policy.maxSlippageBps } : null,
      leavesLeft: s?.agentLeavesLeft ?? null, leavesTotal: s?.agentLeavesTotal ?? null, trades: s?.nonce ?? null,
      lastAction: last ? { kind: last.kind, reason: last.reason, tx: last.tx || null, at: last.at, forkTime: last.forkTime ?? null } : null,
    });
  }
  return { network: "local fork of Robinhood Chain", factory: fork.state.deploy?.factory || null, forkTime: fork.state.status === "ready" ? await fork.forkNow() : null, count: rows.length, agents: rows.sort((a, b) => b.createdAt - a.createdAt) };
}

async function statusPayload() {
  const exp = exposure.get();
  const llm = llmConfig();
  let proxy = { ok: false };
  try { const t0 = Date.now(); const r = await fetch(`http://127.0.0.1:${PROXY_PORT}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }), signal: AbortSignal.timeout(6000) }); const j = await r.json(); proxy = { ok: !!j.result, block: Number(j.result), ms: Date.now() - t0 }; } catch (e) { proxy = { ok: false, error: String(e.message).slice(0, 80) }; }
  let forkHead = null;
  try { if (fork.state.status === "ready") forkHead = { block: Number(await fork.rpc("eth_blockNumber")), time: await fork.forkNow() }; } catch { /* reported below */ }
  return {
    now: now(), server: { startedAt: STARTED, port: PORT },
    sources: [
      { name: "Robinhood Chain mainnet RPC (read-only)", ok: true, detail: await probe().catch((e) => ({ error: e.message })), state: rpcState() },
      { name: `read-only mainnet proxy :${PROXY_PORT}`, ok: proxy.ok, detail: proxy },
      { name: `anvil fork :${FORK_PORT}`, ok: fork.state.status === "ready", detail: { status: fork.state.status, error: fork.state.error, forkBlock: fork.state.forkBlock, forkStartedAt: fork.state.startedAt, head: forkHead, factory: fork.state.deploy?.factory } },
      { name: "stock prices (mainnet pool mids)", ok: !prices.state.error && prices.state.at > 0, lastUpdate: prices.state.at, error: prices.state.error, detail: { block: prices.state.block, symbols: Object.keys(prices.state.prices).length } },
      { name: "Q-Day exposure sample", ok: !!exp && !exposure.status.lastError, lastUpdate: exp?.measuredAt || null, error: exposure.status.lastError, detail: exp ? { tokens: exp.totals.tokens, sampled: exp.totals.sampled, tookMs: exp.tookMs } : null },
      { name: "agent tick loop", ok: !runtime.loop.lastError, lastUpdate: runtime.loop.lastTick || null, error: runtime.loop.lastError, detail: { ticks: runtime.loop.ticks, everySec: TICK_MS / 1000, accounts: runtime.listAccounts().filter((r) => r.status !== "lost").length } },
      { name: "rule compiler", ok: true, detail: llm ? { mode: llm.kind, model: llm.model } : { mode: "rules engine (no LLM)", why: "no LLM key configured" } },
      { name: "decision journal", ok: journal.verifyJournal().ok, detail: journal.verifyJournal() },
    ],
  };
}

function verifyPayload() {
  const read = (f) => { const p = path.join(ROOT, "verify", f); return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null; };
  const trades = journal.entries({ kinds: ["trade"], limit: 30 }).map(({ account, tx, gasUsed, leaf, authPathLen, rule, block, forkTime }) => ({ account, tx, gasUsed, leaf, authPathLen, rule, block, forkTime }));
  return { forgeUnit: read("forge-unit.txt"), forgeFork: read("forge-fork.txt"), gas: read("gas.txt"), npm: read("npm-test.txt"), generatedAt: readJson(path.join(ROOT, "verify", "meta.json")), deploy: fork.state.deploy, verifiedAddresses: fork.state.verified, trades, sources: Object.keys(SOURCES), journal: journal.verifyJournal() };
}

// ------------------------------------------------------------------ api
async function api(req, res, p, url) {
  const m = req.method;
  const seg = p.split("/").filter(Boolean); // ["api", ...]
  if (m === "POST" && !sameOrigin(req)) throw fail(403, "cross-origin request refused");
  if (p === "/api/brand") return json(res, brandPayload());
  if (p === "/api/tokens") return json(res, { quote: CHAIN.quote, router: CHAIN.router, tokens: STOCKS.map(({ symbol, name, address, decimals, pool, fee, verified }) => ({ symbol, name, address, decimals, pool, fee, verifiedOnFork: verified ?? null })) });
  if (p === "/api/prices") return json(res, await prices.get());
  if (p === "/api/exposure") { const e = exposure.get(); return json(res, e ? e : { pending: true, method: exposure.METHOD, error: exposure.status.lastError || null }); }
  if (p === "/api/status") return json(res, await statusPayload());
  if (p === "/api/verify") return json(res, verifyPayload());
  if (p === "/api/verify/trace") {
    limit(req, "trace", 20);
    needFork();
    const tx = url.searchParams.get("tx") || "";
    if (!/^0x[0-9a-f]{64}$/i.test(tx)) throw fail(400, "tx hash");
    const t = await fork.rpc("debug_traceTransaction", [tx, { tracer: "callTracer" }]);
    const slim = (c, d = 0) => ({ type: c.type, from: c.from, to: c.to, gasUsed: Number(c.gasUsed), input: String(c.input).slice(0, 10), error: c.error || null, calls: d < 3 ? (c.calls || []).map((x) => slim(x, d + 1)) : undefined });
    return json(res, slim(t));
  }
  if (p === "/api/agents") return json(res, await agentsPayload());
  if (p === "/api/journal") {
    const a = url.searchParams.get("account");
    return json(res, { entries: journal.entries({ account: a || undefined, limit: Math.min(500, +url.searchParams.get("limit") || 100) }).map(({ sig, authPath, ...r }) => r) });
  }
  if (seg[1] === "accounts" && seg[2] && seg.length === 3 && m === "GET") {
    const s = await runtime.accountState(seg[2]);
    return json(res, { ...s, journal: journal.entries({ account: seg[2], limit: 60 }).map(({ sig, authPath, ...r }) => r) });
  }
  if (p === "/api/compile" && m === "POST") {
    limit(req, "compile", 30);
    const b = await body(req);
    const text = String(b.text || "").trim();
    if (!text || text.length > 2000) throw fail(400, "write your rules (1..2000 characters)");
    return json(res, await compile(text, SYMBOLS.filter((s) => STOCKS.find((x) => x.symbol === s)?.verified !== false), { llm: b.llm !== false && !ops().llmPaused, fees: FEES }));
  }
  if (p === "/api/killtest" && m === "GET") return json(res, await killtest.payload());
  if (p === "/api/wallet/balances" && m === "GET") { limit(req, "bal", 60); needFork(); return json(res, await wallet.balances(url.searchParams.get("address"))); }
  if (p === "/api/fork/faucet" && m === "POST") { limit(req, "faucet", 20); if (ops().faucetPaused) throw fail(503, "the fork faucet is paused by the operator for now", true); needFork(); return json(res, { ok: true, ...(await wallet.faucet(await body(req))) }); }
  if (p === "/api/ornaments" && m === "GET") { limit(req, "orn", 60); return json(res, await ornaments.payload()); }
  if (p === "/api/killtest/drain" && m === "POST") { limit(req, "kt", 20); needFork(); return json(res, await killtest.drain()); }
  if (p === "/api/killtest/forged" && m === "POST") { limit(req, "kt", 20); needFork(); return json(res, await killtest.forged(await body(req))); }

  // fork writes
  if (seg[1] === "fork" && m === "POST") {
    needFork();
    if (p === "/api/fork/accounts") {
      limit(req, "create", 6, 10 * 60_000);
      const b = await body(req);
      const r = await runtime.createAccount({ owner: b.owner, rules: b.rules, label: b.label || "" });
      return json(res, { ok: true, account: runtime.publicRecord(r) });
    }
    if (p === "/api/fork/warp") {
      limit(req, "warp", 20);
      const b = await body(req);
      const days = Number(b.days ?? 1);
      if (!(days > 0 && days <= 7)) throw fail(400, "days must be > 0 and <= 7");
      const { forkTime, decisions } = await runtime.warpAndTick(Math.round(days * 86400));
      return json(res, { ok: true, forkTime, decisions: decisions.map(({ sig, authPath, ...r }) => r) });
    }
    if (p === "/api/fork/shock") {
      limit(req, "shock", 10);
      const b = await body(req);
      const s = STOCKS.find((x) => x.symbol === String(b.symbol || "").toUpperCase() && x.verified);
      const pct = Number(b.pct);
      if (!s || !(pct >= 1 && pct <= 50)) throw fail(400, "symbol (verified stock) and pct 1..50");
      return json(res, { ok: true, symbol: s.symbol, ...(await fork.priceShock(s, pct)) });
    }
    if (seg[2] === "accounts" && seg[3]) {
      const a = seg[3], op = seg[4];
      const b = await body(req);
      if (op === "fund") { limit(req, "fund", 20); return json(res, { ok: true, ...(await runtime.fundAccount(a, b.usd)) }); }
      if (op === "tick") { limit(req, "tick", 30); const d = await runtime.tickAccount(a, { force: !!b.force }); return json(res, { ok: true, decisions: d.map(({ sig, authPath, ...r }) => r) }); }
      if (op === "owner-intent") { limit(req, "intent", 30); return json(res, await runtime.ownerIntent(a, String(b.op), b.params || {})); }
      // public owner submits are always signed by the caller; server-held demo owner keys are not reachable here
      if (op === "owner") { limit(req, "owner", 20); return json(res, await runtime.ownerSubmit(a, { op: String(b.op), params: b.params, leaf: b.leaf, sig: b.sig, path: b.path })); }
    }
  }
  if (await chat.handleAgent(req, res, p, url, { json, body, limit, fail, needFork, ip: clientIp, port: PORT, runtime })) return;
  throw fail(404, "unknown endpoint");
}

// ------------------------------------------------------------------ static
function fillBrand(html, base = WEB) {
  const b = BRAND;
  const part = (n) => { const f = path.join(base, "partials", n + ".html"); return fs.existsSync(f) ? fs.readFileSync(f, "utf8") : ""; };
  html = html.replace(/<!--@(head|header|footer)-->/g, (_, n) => part(n));
  // the operator's maintenance line (admin panel), in the HTML itself so it never shifts the layout
  const banner = ops().banner;
  html = html.replace("<!--@banner-->", banner ? `<p class="ops-banner" role="status">${esc(banner)}</p>` : "");
  return html.replace(/\{\{(name|tagline|one_liner|story|root|pq_line|domain|x|chain)\}\}/g, (_, k) => esc(b[k] ?? ""));
}
// gzip for static text (pages, CSS, JS, SVG); cached per file version. Additive: same bytes after decoding.
const GZ = new Map();
function sendStatic(req, res, status, body, type, cache) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  if (buf.length < 1400 || !/text|javascript|svg|json/.test(type) || !/\bgzip\b/.test(req.headers["accept-encoding"] || "")) return send(res, status, buf, type, cache);
  const key = createHash("sha1").update(buf).digest("base64"); // content hash: a rebuilt file never gets a stale copy
  let z = GZ.get(key);
  if (!z) { z = zlib.gzipSync(buf, { level: 9 }); if (GZ.size > 400) GZ.clear(); GZ.set(key, z); }
  res.setHeader("content-encoding", "gzip");
  res.setHeader("vary", "accept-encoding");
  return send(res, status, z, type, cache);
}
function serveStatic(req, res, p) {
  const cfg = siteConfig();
  const launched = tokenLive(cfg) && fs.existsSync(WEB_LAUNCHED);
  const html = (f) => {
    res.cspNonce = crypto.randomBytes(16).toString("base64");
    const t = fillBrand(fs.readFileSync(f, "utf8"), path.dirname(f)).replaceAll("{{nonce}}", res.cspNonce);
    return launched ? t.replaceAll(LAUNCH_PLACEHOLDER.ca, esc(cfg.ca)).replaceAll(LAUNCH_PLACEHOLDER.buy, esc(cfg.buyUrl)) : t;
  };
  if (PAGES[p]) return sendStatic(req, res, 200, html(path.join(launched ? WEB_LAUNCHED : WEB, PAGES[p])), TYPES[".html"]);
  if (p.startsWith("/vendor/noble-hashes/")) {
    const f = path.join(NOBLE, p.slice("/vendor/noble-hashes/".length));
    if (!f.startsWith(NOBLE + path.sep) || !f.endsWith(".js") || !fs.existsSync(f)) return send(res, 404, "not found", TYPES[".txt"]);
    // noble's own bare self-imports (e.g. '@noble/hashes/crypto') become relative paths for the browser
    return send(res, 200, fs.readFileSync(f, "utf8").replace(/(["'])@noble\/hashes\/([a-z0-9_]+)(?:\.js)?\1/g, "$1./$2.js$1"), TYPES[".js"], "public, max-age=3600");
  }
  // the same WOTS+ code the server uses, for signing in the browser (bare import rewritten to the vendored noble file)
  // the agent's command parser and ANSI cards, for the web terminal (no imports of their own)
  if (p === "/lib/agent/commands.mjs" || p === "/lib/agent/ansi.mjs") return send(res, 200, fs.readFileSync(path.join(ROOT, p)), TYPES[".mjs"], "no-cache");
  if (p === "/lib/wots.mjs" || p === "/lib/rules.mjs") return send(res, 200, fs.readFileSync(path.join(ROOT, p), "utf8").replace('from "@noble/hashes/sha3"', 'from "/vendor/noble-hashes/sha3.js"'), TYPES[".mjs"], "no-cache");
  // one-line installers: the site's own origin is written into them (the Host header is already on the allow-list)
  if (p === "/install.sh" || p === "/install.ps1") {
    const proto = req.headers["x-forwarded-proto"] === "https" ? "https" : "http";
    const origin = `${proto}://${String(req.headers.host).replace(/[^a-z0-9.:-]/gi, "")}`;
    return sendStatic(req, res, 200, fs.readFileSync(path.join(WEB, p), "utf8").replaceAll("{{origin}}", origin), TYPES[path.extname(p)], "no-cache");
  }
  if (p.startsWith("/source/")) {
    const f = SOURCES[p.slice(8)];
    if (!f) return json(res, { error: "unknown source file" }, 404);
    return send(res, 200, fs.readFileSync(path.join(ROOT, f)), TYPES[".txt"]);
  }
  // the GitHub link can be set later from the admin panel, without a rebuild
  if (p === "/download/manifest.json" && fs.existsSync(path.join(WEB, "download", "manifest.json"))) {
    const m = JSON.parse(fs.readFileSync(path.join(WEB, "download", "manifest.json"), "utf8"));
    if (ops().github) m.github = ops().github;
    return send(res, 200, JSON.stringify(m), TYPES[".json"], "no-cache");
  }
  let rel;
  try { rel = decodeURIComponent(p); } catch { rel = "/__bad__"; }
  const f = path.join(WEB, rel);
  // owner originals in web/art/src stay unserved (the pages use the web versions in web/art)
  if (f.toLowerCase().startsWith(path.join(WEB, "art", "src").toLowerCase() + path.sep)) return send(res, 404, html(path.join(WEB, "404.html")), TYPES[".html"]);
  const cache = /^[\\/](art|fonts)[\\/]/.test(f.slice(WEB.length)) ? "public, max-age=86400" : "no-cache";
  if (f.startsWith(WEB + path.sep) && fs.existsSync(f) && fs.statSync(f).isFile() && !f.endsWith(".html")) return sendStatic(req, res, 200, fs.readFileSync(f), TYPES[path.extname(f)] || "application/octet-stream", cache);
  return send(res, 404, html(path.join(WEB, "404.html")), TYPES[".html"]);
}

async function handle(req, res) {
  const url = new URL(req.url, "http://x");
  const p = url.pathname.replace(/\/+$/, "") || "/";
  try {
    if (!ALLOWED_HOSTS.has(String(req.headers.host))) return send(res, 421, "unknown host", TYPES[".txt"]);
    if (await handleAdmin(req, res, p)) return;
    if (p === "/rpc") {
      if (req.method !== "POST") return json(res, { error: "POST only" }, 405);
      limit(req, "rpc", 60);
      const raw = JSON.stringify(await body(req));
      const list = [].concat(JSON.parse(raw));
      if (list.length > 10 || list.some((x) => !RPC_METHODS.has(x?.method))) return json(res, { jsonrpc: "2.0", id: null, error: { code: -32601, message: "read-only proxy: method not allowed" } }, 403);
      const r = await upstream(raw);
      return send(res, r.status, r.body, "application/json");
    }
    if (p === "/healthz") return json(res, { ok: true, now: now(), fork: fork.state.status });
    if (p.startsWith("/api/")) return await api(req, res, p, url);
    if (req.method !== "GET" && req.method !== "HEAD") return json(res, { error: "method not allowed" }, 405);
    return serveStatic(req, res, p);
  } catch (e) {
    const status = e.status || 500;
    // 5xx stay hidden unless the message was written for visitors (expose: e.g. "demo chain offline")
    const show = status < 500 || e.expose;
    if (!show) console.error("[api]", p, e.message);
    return json(res, { error: show ? String(e.message || e).slice(0, 300) : "internal error (logged on the server)" }, status);
  }
}

// ------------------------------------------------------------------ boot
process.on("unhandledRejection", (e) => console.error("[unhandled]", e?.message || e));
// the admin panel's live status (owner only, behind the session cookie)
setStatusProvider(async () => {
  const bal = async (a) => { try { return Number(BigInt(await fork.rpc("eth_getBalance", [a, "latest"]))) / 1e18; } catch { return null; } };
  let head = null, chainHead = null;
  try { if (fork.state.status === "ready") head = Number(await fork.rpc("eth_getBlockByNumber", ["latest", false]).then((b) => b.number)); } catch { /* off */ }
  try { const pr = await probe(); chainHead = Math.max(pr.official?.block || 0, pr.mirror?.block || 0) || null; } catch { /* unreachable */ }
  const k = await killtest.payload().catch(() => null);
  const accts = runtime.listAccounts();
  const mem = process.memoryUsage();
  return {
    server: { startedAt: STARTED, uptimeSec: Math.round(process.uptime()), rssMB: Math.round(mem.rss / 1048576), node: process.version, demoChain: process.env.FORK === "0" ? "offline (read-only mainnet data)" : fork.state.status },
    chain: { mainnetHead: chainHead, forkBlock: fork.state.forkBlock, forkHead: head, factory: fork.state.deploy?.factory || null },
    relayer: { address: fork.RELAYER, ethOnFork: fork.state.status === "ready" ? await bal(fork.RELAYER) : null, killtestRelayer: killtest.KILLTEST_RELAYER.address, killtestEthOnFork: fork.state.status === "ready" ? await bal(killtest.KILLTEST_RELAYER.address) : null },
    agents: { total: accts.length, active: accts.filter((r) => r.status !== "lost").length, ticks: runtime.loop.ticks, lastTick: runtime.loop.lastTick || null, lastError: runtime.loop.lastError || null },
    killtest: k ? { attempts: k.counts.attempts, reverted: k.counts.reverted, succeeded: k.counts.succeeded } : null,
    llm: { ...chat.llmUsage(), configured: !!chat.engineNow(), paused: ops().llmPaused, note: chat.engineNow() ? null : "no LLM key on this server: the chat runs the rules engine (no LLM). Add ANTHROPIC_API_KEY to /etc/superstes/site.env and restart to turn it on." },
    errors: errorTail(40),
  };
});
passphrase();
journal.loadJournal();
await initRpc();
http.createServer(handle).listen(PORT, HOST, () => console.log(`${BRAND.name} on http://${HOST}:${PORT}`));
prices.refresh().catch(() => {});
if (process.env.EXPOSURE !== "0") exposure.start(10 * 60_000);
if (process.env.FORK !== "0") {
  (async () => {
    await startMainnetProxy(PROXY_PORT).catch((e) => { if (e.code !== "EADDRINUSE") throw e; console.log(`[proxy] reusing :${PROXY_PORT}`); });
    await fork.startFork();
    runtime.loadAccounts();
    await runtime.reconcile();
    await killtest.ensureDemo().catch((e) => console.error("[killtest] demo failed:", e.message));
    runtime.startLoop(TICK_MS);
    chat.startScheduler({ runtime, fork });
  })().catch((e) => console.error("[fork] failed:", e.message));
}
