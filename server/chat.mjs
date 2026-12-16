// The Superstes agent on the server: POST /api/chat (SSE stream), POST /api/term (the web terminal), skills, docs
// search, schedules (/api/jobs). Tools reach the site's own API over HTTP with an internal header, so every tool call
// passes the same validation, fork checks and per-IP rate limits as a direct call from the visitor's browser.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { ROOT, DATA, SYMBOLS, STOCKS, now, readJson, writeJson } from "./config.mjs";
import { runTurn, chatEngine, MAX_MESSAGE, RULES_LABEL } from "../lib/agent/loop.mjs";
import { httpTransport, runTool } from "../lib/agent/tools.mjs";
import { parseTerm, cliLine, TERM_SPEC, SLASH_SPEC } from "../lib/agent/commands.mjs";
import { renderCards, C } from "../lib/agent/ansi.mjs";
import { ops } from "./admin.mjs";

/** Shared secret for the server's calls to itself; lets the rate limiter see the visitor's IP, not 127.0.0.1. */
export const INTERNAL = crypto.randomBytes(24).toString("hex");
const VERIFIED = STOCKS.filter((s) => s.verified !== false).map((s) => s.symbol);
const PKG = readJson(path.join(ROOT, "cli", "package.json"), { version: "0.0.0" });

// ------------------------------------------------------------------ persona, skills, docs
export const SOUL = fs.readFileSync(path.join(ROOT, "agent", "SOUL.md"), "utf8");
const SKILL_DIR = path.join(ROOT, "agent", "skills");
export const SKILLS = fs.readdirSync(SKILL_DIR).filter((f) => f.endsWith(".md")).sort().map((f) => {
  const body = fs.readFileSync(path.join(SKILL_DIR, f), "utf8");
  return { name: f.slice(0, -3), summary: (body.match(/^summary:\s*(.+)$/m) || [])[1] || "", body };
});

const strip = (h) => h.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\{\{[a-z_]+\}\}/g, "").replace(/\s+/g, " ").trim();
function docIndex() {
  const out = [];
  const md = (file, href) => {
    const t = fs.readFileSync(path.join(ROOT, file), "utf8");
    for (const part of t.split(/^#{1,3}\s+/m).filter((x) => x.trim())) {
      const [title, ...rest] = part.split("\n");
      out.push({ title: title.trim(), text: rest.join(" ").replace(/[|`*]/g, " ").replace(/\s+/g, " ").trim(), href });
    }
  };
  const html = (file, href) => {
    const t = fs.readFileSync(path.join(ROOT, file), "utf8");
    for (const m of t.matchAll(/<h2[^>]*?(?:id="([^"]+)")?[^>]*>([\s\S]*?)<\/h2>([\s\S]*?)(?=<h2|<\/main>)/g)) out.push({ title: strip(m[2]), text: strip(m[3]), href: href + (m[1] ? "#" + m[1] : "") });
  };
  html("web/docs.html", "/docs");
  html("web/manifesto.html", "/manifesto");
  md("docs/API.md", "/docs#api");
  md("docs/GAS.md", "/verify");
  for (const s of SKILLS) out.push({ title: "Skill: " + s.name, text: s.body.replace(/^---[\s\S]*?---/, "").replace(/[#`*]/g, " ").replace(/\s+/g, " ").trim(), href: "/app" });
  return out.filter((d) => d.text.length > 20);
}
const DOCS = docIndex();
export function searchDocs(q) {
  const terms = String(q).toLowerCase().match(/[a-z0-9+-]{2,}/g) || [];
  if (!terms.length) return [];
  const STOP = new Set(["the", "and", "what", "how", "does", "is", "are", "to", "of", "a", "on", "in", "it", "my", "do", "you", "can", "for", "with", "this", "that", "happens"]);
  const keep = terms.filter((t) => !STOP.has(t));
  return DOCS.map((d) => {
    const hay = (d.title + " " + d.text).toLowerCase();
    let score = 0;
    for (const t of keep) { const n = hay.split(t).length - 1; if (n) score += 1 + Math.min(n, 5) * 0.3 + (d.title.toLowerCase().includes(t) ? 2 : 0); }
    return { ...d, score: d.href === "/docs#api" || d.href === "/verify" ? score * 0.6 : score };
  }).filter((d) => d.score > 0).sort((a, b) => b.score - a.score).slice(0, 5).map(({ title, text, href }) => ({ title, text: text.slice(0, 420), href }));
}

// ------------------------------------------------------------------ schedules (fork only)
const JOBS_FILE = path.join(DATA, "jobs.json");
let jobs = readJson(JOBS_FILE, []);
const saveJobs = () => writeJson(JOBS_FILE, jobs);
const MAX_JOBS = 200;
const publicJob = ({ id, account, at, action, createdAt, lastRun, lastResult }) => ({ type: "job", id, account, at, action, createdAt, lastRun: lastRun || null, lastResult: lastResult || null });

export function addJob({ account, at, action }, runtime) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(account))) throw Object.assign(new Error("account must be an address"), { status: 400 });
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(at))) throw Object.assign(new Error("at must be HH:MM (UTC)"), { status: 400 });
  if (!["tick", "skip-day"].includes(action)) throw Object.assign(new Error("action must be tick or skip-day"), { status: 400 });
  if (!runtime.getAccount(account)) throw Object.assign(new Error("unknown account on this fork"), { status: 404 });
  if (jobs.length >= MAX_JOBS) throw Object.assign(new Error("the fork demo has the maximum number of schedules"), { status: 429 });
  if (jobs.filter((j) => j.account.toLowerCase() === account.toLowerCase()).length >= 3) throw Object.assign(new Error("at most 3 schedules per account"), { status: 429 });
  const j = { id: crypto.randomBytes(4).toString("hex"), account, at, action, createdAt: now() };
  jobs = [...jobs, j];
  saveJobs();
  return publicJob(j);
}
export function cancelJob(id) {
  const before = jobs.length;
  jobs = jobs.filter((j) => j.id !== id);
  if (jobs.length === before) throw Object.assign(new Error("no such job"), { status: 404 });
  saveJobs();
  return { ok: true, id };
}
export const listJobs = (account) => jobs.filter((j) => !account || j.account.toLowerCase() === String(account).toLowerCase()).map(publicJob);

/** Every minute: run the jobs whose HH:MM (UTC, wall clock) has come and that have not run today. Journaled by the runtime. */
export function startScheduler({ runtime, fork, log = console.log }) {
  const step = async () => {
    if (fork.state.status !== "ready") return;
    const d = new Date();
    const hhmm = d.toISOString().slice(11, 16), day = d.toISOString().slice(0, 10);
    for (const j of jobs) {
      if (j.at > hhmm || j.lastDay === day) continue;
      j.lastDay = day;
      j.lastRun = now();
      try {
        if (!runtime.getAccount(j.account) || runtime.getAccount(j.account).status === "lost") { j.lastResult = "account not on this fork"; continue; }
        const ds = j.action === "tick" ? await runtime.tickAccount(j.account) : (await runtime.warpAndTick(86400)).decisions.filter((x) => String(x.account).toLowerCase() === j.account.toLowerCase());
        j.lastResult = ds.length ? ds.map((x) => x.kind).join(", ") : "nothing due";
      } catch (e) { j.lastResult = "error: " + String(e.message).slice(0, 100); }
      log(`[jobs] ${j.id} ${j.action} ${j.account}: ${j.lastResult}`);
    }
    saveJobs();
  };
  setInterval(() => step().catch(() => {}), 60_000).unref();
}

// ------------------------------------------------------------------ handlers
const clip = (s, n) => String(s ?? "").slice(0, n);
function cleanContext(c) {
  const account = /^0x[0-9a-fA-F]{40}$/.test(String(c?.account || "")) ? c.account : null;
  const memory = Array.isArray(c?.memory) ? c.memory.slice(0, 20).map((m) => clip(m, 200)).filter(Boolean) : [];
  return { account, memory };
}
function cleanHistory(h) {
  if (!Array.isArray(h)) return [];
  return h.slice(-16).filter((x) => x && (x.role === "user" || x.role === "assistant")).map((x) => ({ role: x.role, text: clip(x.text, 4000) }));
}

// LLM spend guard (AUDIT-2 M1): one chat at a time per IP, and a daily cap of LLM turns for the whole server; past
// it the rules engine answers (it costs nothing).
const LLM_DAILY = +(process.env.CHAT_DAILY_LLM_TURNS || 2000);
const spend = { day: "", turns: 0 };
const inflight = new Set();
function llmAllowed() {
  const d = new Date().toISOString().slice(0, 10);
  if (spend.day !== d) { spend.day = d; spend.turns = 0; }
  return spend.turns++ < LLM_DAILY;
}
/** LLM turns used today vs the daily cap (admin panel). */
export const llmUsage = () => ({ day: spend.day || new Date().toISOString().slice(0, 10), turnsToday: spend.day === new Date().toISOString().slice(0, 10) ? spend.turns : 0, dailyCap: LLM_DAILY });
export function engineNow(env = process.env) {
  if (env.LLM_BASE_URL) return chatEngine({ baseUrl: env.LLM_BASE_URL, key: env.LLM_API_KEY, model: env.LLM_MODEL });
  if ((env.LLM_PROVIDER || "anthropic") === "anthropic" && env.ANTHROPIC_API_KEY) return chatEngine({ anthropic: true, model: env.LLM_MODEL });
  return null;
}

/** Handle /api/chat, /api/term, /api/agent/*, /api/docs/search, /api/jobs. Returns true when handled. */
export async function handleAgent(req, res, p, url, h) {
  const { json, body, limit, fail, port, runtime } = h;
  const ip = h.ip(req);
  const transport = () => httpTransport(`http://127.0.0.1:${port}`, { "x-superstes-internal": INTERNAL, "x-superstes-ip": ip });
  const server = async (name, args) => {
    if (name === "schedule") { const j = addJob(args, runtime); return { job: j, cards: [j] }; }
    if (name === "cancel") { const r = cancelJob(args.id); return { ...r, cards: [{ type: "note", text: `Job ${r.id} cancelled.` }] }; }
    const list = listJobs(args.account);
    return { jobs: list, cards: list.length ? list : [{ type: "note", text: "No schedules yet. /schedule 14:00 tick makes one (every day, UTC, fork only)." }] };
  };

  if (p === "/api/agent/info" && req.method === "GET") {
    const e = ops().llmPaused ? null : engineNow();
    return json(res, { engine: e ? e.label : RULES_LABEL, model: e?.model || null, version: PKG.version, network: "local fork of Robinhood Chain", tools: (await import("../lib/agent/tools.mjs")).TOOLS.map((t) => t.name), slash: SLASH_SPEC, terminal: TERM_SPEC, symbols: VERIFIED, soul: SOUL }), true;
  }
  if (p === "/api/agent/skills" && req.method === "GET") return json(res, { skills: SKILLS.map(({ name, summary }) => ({ name, summary })) }), true;
  if (p.startsWith("/api/agent/skills/") && req.method === "GET") {
    const s = SKILLS.find((x) => x.name === p.slice(18));
    if (!s) throw fail(404, "no such skill");
    return json(res, { name: s.name, summary: s.summary, body: s.body }), true;
  }
  if (p === "/api/docs/search" && req.method === "GET") {
    limit(req, "docs", 60);
    const q = clip(url.searchParams.get("q"), 200);
    if (!q.trim()) throw fail(400, "q");
    return json(res, { q, hits: searchDocs(q) }), true;
  }
  if (p === "/api/jobs" && req.method === "GET") return json(res, { jobs: listJobs(url.searchParams.get("account")) }), true;
  if (p === "/api/jobs" && req.method === "POST") { limit(req, "jobs", 10); h.needFork(); return json(res, { ok: true, job: addJob(await body(req), runtime) }), true; }
  if (/^\/api\/jobs\/[a-f0-9]{8}\/cancel$/.test(p) && req.method === "POST") { limit(req, "jobs", 10); return json(res, cancelJob(p.split("/")[3])), true; }

  if (p === "/api/term" && req.method === "POST") {
    limit(req, "term", 60);
    const b = await body(req);
    const line = clip(b.line, 400);
    const cols = Math.max(40, Math.min(160, Number(b.cols) || 80));
    const cmd = parseTerm(line, { symbols: VERIFIED });
    const cli = cliLine(line);
    if (cmd.error) return json(res, { ansi: C.bad("error") + " " + C.bone(cmd.error), cards: [{ type: "error", message: cmd.error }], cli: "" }), true;
    if (cmd.local) return json(res, { local: cmd.local, cli }), true;
    const r = await runTool(cmd.tool, cmd.args, { t: transport(), symbols: VERIFIED, account: null });
    return json(res, { ansi: renderCards(r.cards, cols), cards: r.cards, cli, ok: !r.error }), true;
  }

  if (p === "/api/chat" && req.method === "POST") {
    limit(req, "chat", 20);
    const b = await body(req);
    const text = String(b.text ?? "").trim();
    if (!text || text.length > MAX_MESSAGE) throw fail(400, `message must be 1..${MAX_MESSAGE} characters`);
    if (inflight.has(ip)) throw fail(429, "one message at a time: wait for the answer, or press Stop");
    inflight.add(ip);
    res.on("close", () => inflight.delete(ip));
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "x-accel-buffering": "no" });
    const ac = new AbortController();
    res.on("close", () => { if (!res.writableEnded) ac.abort(); });
    const emit = (ev) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(ev)}\n\n`); };
    const engine = engineNow() && !text.startsWith("/") && !ops().llmPaused && llmAllowed() ? engineNow() : null;
    try { await runTurn({ text, history: cleanHistory(b.history), context: cleanContext(b.context), transport: transport(), symbols: VERIFIED, engine, soul: SOUL, skills: SKILLS, server, emit, signal: ac.signal }); } finally { inflight.delete(ip); }
    if (!res.writableEnded) res.end();
    return true;
  }
  return false;
}
