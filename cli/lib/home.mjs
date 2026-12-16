// ~/.superstes: config.json (provider, key, API base), memory.json (the agent's notes for you), state.json (your active
// agent), sessions/ (chat history, one JSONL file per session), keys/ (owner key files, encrypted), history (input
// lines). SUPERSTES_HOME overrides the folder (tests). The config file is written owner-only where the OS allows.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

export const home = () => process.env.SUPERSTES_HOME || path.join(os.homedir(), ".superstes");
export const file = (...p) => path.join(home(), ...p);
const ensure = (d) => fs.mkdirSync(d, { recursive: true, mode: 0o700 });
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };

export const PROVIDERS = ["anthropic", "openai-compatible", "none"];
export const DEFAULT_API = "http://127.0.0.1:5520";

/** Validate a config object; returns { ok, errors, config }. */
export function validateConfig(c = {}) {
  const errors = [];
  const out = { provider: c.provider || "none", api: (c.api || DEFAULT_API).replace(/\/+$/, "") };
  if (!PROVIDERS.includes(out.provider)) errors.push(`provider must be one of ${PROVIDERS.join(", ")}`);
  if (!/^https?:\/\/[^\s]+$/.test(out.api)) errors.push("api must be an http(s) URL");
  if (out.provider === "anthropic") {
    if (c.apiKey && !/^sk-ant-[\w-]{10,}$/.test(c.apiKey)) errors.push("an Anthropic key starts with sk-ant-");
    if (c.apiKey) out.apiKey = c.apiKey;
    out.model = c.model || "claude-haiku-5-5";
  }
  if (out.provider === "openai-compatible") {
    if (!/^https?:\/\/[^\s]+$/.test(c.baseUrl || "")) errors.push("baseUrl must be an http(s) URL");
    out.baseUrl = (c.baseUrl || "").replace(/\/+$/, "");
    if (c.apiKey) out.apiKey = c.apiKey;
    out.model = c.model || "default";
  }
  return { ok: !errors.length, errors, config: out };
}

export const loadConfig = () => read(file("config.json"), null);

/** Write config.json readable by this user only (chmod 600; on Windows an ACL for the current user). */
export function saveConfig(c) {
  const v = validateConfig(c);
  if (!v.ok) throw new Error(v.errors.join("; "));
  ensure(home());
  const f = file("config.json");
  fs.writeFileSync(f, "{}\n", { mode: 0o600 }); // empty first: the ACL is set before any key is written (AUDIT-2 M5)
  let locked = "chmod 600";
  try { fs.chmodSync(f, 0o600); } catch { locked = "default permissions"; }
  if (process.platform === "win32") {
    // grant the signed-in user (DOMAIN\user: a bare name can resolve to the machine account), then prove we can still
    // read it; if not, put the default permissions back rather than lock the owner out
    const who = process.env.USERDOMAIN && process.env.USERNAME ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}` : null;
    try {
      if (!who) throw new Error("no user name");
      execFileSync("icacls", [f, "/inheritance:r", "/grant:r", `${who}:F`], { stdio: "ignore" });
      fs.readFileSync(f);
      locked = `ACL: ${who} only`;
    } catch {
      try { execFileSync("icacls", [f, "/reset"], { stdio: "ignore" }); } catch { /* leave as written */ }
      locked = "default Windows permissions (could not set an owner-only ACL)";
    }
  }
  fs.writeFileSync(f, JSON.stringify(v.config, null, 1) + "\n", { mode: 0o600 });
  return { file: f, locked, config: v.config };
}

/** The engine settings for lib/agent/loop.mjs chatEngine(): config first, then the environment. */
export function engineSettings(cfg = loadConfig(), env = process.env) {
  if (cfg?.provider === "none") return { provider: "none" };
  if (cfg?.provider === "openai-compatible") return { baseUrl: cfg.baseUrl, key: cfg.apiKey, model: cfg.model };
  if (cfg?.provider === "anthropic" && (cfg.apiKey || env.ANTHROPIC_API_KEY)) return { anthropicKey: cfg.apiKey || env.ANTHROPIC_API_KEY, model: cfg.model };
  if (env.LLM_BASE_URL) return { baseUrl: env.LLM_BASE_URL, key: env.LLM_API_KEY, model: env.LLM_MODEL };
  if (env.ANTHROPIC_API_KEY) return { anthropicKey: env.ANTHROPIC_API_KEY, model: env.LLM_MODEL };
  return {};
}

// ------------------------------------------------------------------ memory, state, sessions
export const loadMemory = () => { const m = read(file("memory.json"), []); return Array.isArray(m) ? m.filter((x) => typeof x === "string").slice(0, 20) : []; };
export function saveMemory(notes) { ensure(home()); fs.writeFileSync(file("memory.json"), JSON.stringify(notes.slice(0, 20).map((n) => String(n).slice(0, 200)), null, 1) + "\n", { mode: 0o600 }); return loadMemory(); }
export function memoryOp(op, arg) {
  let m = loadMemory();
  if (op === "add") { const n = String(arg || "").trim(); if (!n || n.length > 200) throw new Error("a note is 1..200 characters"); m = [...m, n].slice(-20); }
  else if (op === "forget") { const i = Number(arg) - 1; if (!Number.isInteger(i) || i < 0 || i >= m.length) throw new Error(`no note ${arg}`); m = m.filter((_, k) => k !== i); }
  else if (op === "clear") m = [];
  else if (op !== "list") throw new Error("memory: list, add <note>, forget <n>, clear");
  return op === "list" ? m : saveMemory(m);
}
export const loadState = () => read(file("state.json"), {});
export function saveState(s) { ensure(home()); fs.writeFileSync(file("state.json"), JSON.stringify(s, null, 1) + "\n", { mode: 0o600 }); }

export function newSession() {
  ensure(file("sessions"));
  const f = file("sessions", new Date().toISOString().replace(/[:.]/g, "-") + ".jsonl");
  return { file: f, append: (row) => fs.appendFileSync(f, JSON.stringify({ at: new Date().toISOString(), ...row }) + "\n", { mode: 0o600 }) };
}
export function lastSessionMessages(limit = 12) {
  try {
    const dir = file("sessions");
    const f = fs.readdirSync(dir).filter((x) => x.endsWith(".jsonl")).sort().pop();
    if (!f) return [];
    return fs.readFileSync(path.join(dir, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).slice(-limit);
  } catch { return []; }
}
export const keysDir = () => { ensure(file("keys")); return file("keys"); };
