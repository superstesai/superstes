// The terminal agent: config file, memory, slash commands, `chat` on the rules engine (no LLM), `doctor`, fork commands
// and a scripted interactive session. The site is a tiny local stub server; ~/.superstes is a temp dir.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateConfig, saveConfig, loadConfig, memoryOp, engineSettings } from "../lib/home.mjs";
import { parseSlash, slashComplete } from "../lib/agent/commands.mjs";
import { chatEngine } from "../lib/agent/loop.mjs";

const BIN = fileURLToPath(new URL("../bin/superstes.mjs", import.meta.url));
const A = "0x" + "cd".repeat(20);
const tmpHome = () => fs.mkdtempSync(path.join(os.tmpdir(), "superstes-home-"));

function run(args, { env = {}, input = null } = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [BIN, ...args], { env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT || "", ...env } });
    let stdout = "", stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("close", (code) => resolve({ code, stdout, stderr }));
    if (input != null) p.stdin.end(input); else p.stdin.end();
  });
}

async function stub() {
  const seen = [];
  const srv = http.createServer(async (req, res) => {
    let body = "";
    for await (const d of req) body += d;
    seen.push({ method: req.method, url: req.url, body });
    const j = (o, s = 200) => { res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
    if (req.url === "/healthz") return j({ ok: true, fork: "ready" });
    if (req.url === "/api/killtest/drain") return j({ attempts: [{ label: "USDG.transferFrom", status: "reverted", reason: "InsufficientAllowance", tx: "0x1" }, { label: "withdraw", status: "reverted", reason: "BadSignature", tx: "0x2" }], balanceAfterUsdg: 1000 });
    if (req.url === "/api/killtest") return j({ account: A, counts: { attempts: 12, reverted: 12, succeeded: 0 }, recent: [] });
    if (req.url === "/api/agents") return j({ count: 1, forkTime: 1797400000, agents: [{ address: A, label: "x", status: "active", summary: "buy $20 NVDA/day", caps: { perDayUsd: 20 }, spentTodayUsd: 0, leavesLeft: 1024, leavesTotal: 1024, trades: 0 }] });
    if (req.url.startsWith("/api/jobs")) return j({ jobs: [] });
    return j({ error: "unknown endpoint" }, 404);
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${srv.address().port}`, seen, close: () => srv.close() };
}

test("config: validation, owner-only file, engine choice", () => {
  assert.equal(validateConfig({ provider: "bogus" }).ok, false);
  assert.match(validateConfig({ provider: "anthropic", apiKey: "nope" }).errors[0], /sk-ant-/);
  assert.match(validateConfig({ provider: "openai-compatible", baseUrl: "ftp://x" }).errors[0], /baseUrl/);
  assert.equal(validateConfig({ provider: "none", api: "http://127.0.0.1:5520/" }).config.api, "http://127.0.0.1:5520");
  const home = tmpHome();
  process.env.SUPERSTES_HOME = home;
  try {
    const r = saveConfig({ provider: "openai-compatible", baseUrl: "http://127.0.0.1:11434/v1/", model: "qwen", apiKey: "k" });
    assert.equal(loadConfig().baseUrl, "http://127.0.0.1:11434/v1");
    if (process.platform !== "win32") assert.equal(fs.statSync(r.file).mode & 0o777, 0o600);
    assert.equal(chatEngine(engineSettings(loadConfig(), {})).kind, "openai-compatible");
    saveConfig({ provider: "none" });
    assert.equal(chatEngine(engineSettings(loadConfig(), { ANTHROPIC_API_KEY: "sk-ant-x" })), null, "provider none wins over the environment");
    assert.equal(chatEngine(engineSettings(null, { ANTHROPIC_API_KEY: "sk-ant-xxxxxxxxxxxx" })).model, "claude-haiku-5-5");
  } finally { delete process.env.SUPERSTES_HOME; }
});

test("memory: add, forget, clear, limits", () => {
  process.env.SUPERSTES_HOME = tmpHome();
  try {
    assert.deepEqual(memoryOp("add", "prefers NVDA"), ["prefers NVDA"]);
    assert.deepEqual(memoryOp("add", "max $50 a week"), ["prefers NVDA", "max $50 a week"]);
    assert.deepEqual(memoryOp("forget", "1"), ["max $50 a week"]);
    assert.throws(() => memoryOp("add", "x".repeat(201)), /1\.\.200/);
    assert.throws(() => memoryOp("forget", "9"), /no note 9/);
    assert.deepEqual(memoryOp("clear"), []);
  } finally { delete process.env.SUPERSTES_HOME; }
});

test("slash commands in the CLI copy", () => {
  assert.deepEqual(parseSlash("/tick", { account: A }), { tool: "run_tick", args: { address: A } });
  assert.deepEqual(slashComplete("/me"), ["/memory"]);
});

test("chat on the rules engine (no LLM) and --json", async () => {
  const s = await stub();
  try {
    const env = { SUPERSTES_API: s.url, SUPERSTES_HOME: tmpHome() };
    const r = await run(["chat", "try", "to", "drain", "it"], { env });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /rules engine \(no LLM\)/);
    assert.match(r.stdout, /KILL TEST/);
    assert.match(r.stdout, /12 attempts, 12 reverted, 0 succeeded/);
    assert.doesNotMatch(r.stdout, /\x1b\[/, "no colour codes in a pipe");
    const j = await run(["chat", "--json", "show", "the", "agents"], { env });
    const ev = JSON.parse(j.stdout);
    assert.ok(ev.some((e) => e.type === "card" && e.card.type === "agents"));
  } finally { s.close(); }
});

test("fork commands validate before any request", async () => {
  const s = await stub();
  try {
    const r = await run(["fund", A, "99999"], { env: { SUPERSTES_API: s.url, SUPERSTES_HOME: tmpHome() } });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /1\.\.5000/);
    assert.equal(s.seen.length, 0);
  } finally { s.close(); }
});

test("setup with flags writes the config; doctor reports", async () => {
  const s = await stub();
  const home = tmpHome();
  try {
    const env = { SUPERSTES_HOME: home };
    const r = await run(["setup", "--provider", "none", "--api", s.url], { env });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /rules engine \(no LLM\)/);
    const d = await run(["doctor", "--json"], { env });
    const rows = JSON.parse(d.stdout);
    assert.deepEqual(rows.map((x) => x[0]), ["node", "config", "brain", "site", "fork", "home"]);
    assert.ok(rows.every((x) => x[1] === "ok"), d.stdout);
    const bad = await run(["setup", "--provider", "anthropic", "--key", "nope"], { env });
    assert.equal(bad.code, 1);
  } finally { s.close(); }
});

test("interactive session (scripted): banner, slash commands, a turn, history file", async () => {
  const s = await stub();
  const home = tmpHome();
  try {
    const r = await run([], { env: { SUPERSTES_TUI: "1", SUPERSTES_API: s.url, SUPERSTES_HOME: home }, input: "/memory add prefers NVDA\nshow the agents\n/model\n" });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /brain rules engine \(no LLM\)/);
    assert.match(r.stdout, /MEMORY · 1 NOTES/);
    assert.match(r.stdout, /1 agent account/);
    assert.match(r.stdout, /MODEL/);
    const files = fs.readdirSync(path.join(home, "sessions"));
    assert.equal(files.length, 1);
    const rows = fs.readFileSync(path.join(home, "sessions", files[0]), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(rows.map((x) => x.role), ["user", "assistant", "user", "assistant", "user", "assistant"]);
  } finally { s.close(); }
});
