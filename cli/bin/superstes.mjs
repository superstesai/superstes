#!/usr/bin/env node
// superstes CLI. Local commands (keygen, compile) need no network. API commands (exposure, agents, run, killtest) talk
// to a running site: --api <url>, or SUPERSTES_API, default http://127.0.0.1:5520 (`npm start` in the repo).
// run and killtest work on the local fork only; there is no mainnet deployment yet.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import * as w from "../lib/wots.mjs";
import { compile } from "../lib/llm.mjs";
import { summarize } from "../lib/rules.mjs";
import { encryptSeed, fingerprint, MIN_PASSPHRASE } from "../lib/keystore.mjs";
import * as H from "../lib/home.mjs";
import { parseTerm } from "../lib/agent/commands.mjs";
import { runTool, httpTransport } from "../lib/agent/tools.mjs";
import { renderCards, table, C } from "../lib/agent/ansi.mjs";
import { runTurn, chatEngine, RULES_LABEL } from "../lib/agent/loop.mjs";

const require = createRequire(import.meta.url);
const PKG = require("../package.json");
const BRAND = require("../lib/brand.json");
const { symbols: SYMBOLS, fees: FEES } = require("../lib/symbols.json");
const MAINNET = "Mainnet: Planned: after the owner deploys. Add --fork to use the local fork of Robinhood Chain.";

const HELP = `${BRAND.npm} ${PKG.version}: ${BRAND.tagline}
${BRAND.pq_line}

Usage: ${BRAND.npm}                    the interactive agent (chat, slash commands, tool cards)
       ${BRAND.npm} <command> [options]

Agent
  setup                    Pick a brain (Anthropic, any OpenAI-compatible URL, or the rules engine) and the site URL
  chat "<message>"         One message to the agent, answer printed, then exit
  skills [name]            The agent's playbooks
  memory [add <note>|forget <n>|clear]   Notes the agent keeps for you (~/.superstes/memory.json)
  jobs                     Your schedules on the site (the server runs them, fork only)
  doctor                   Check Node, config, the site, the fork and the brain

Fork (same commands as the web terminal)
  agent <addr>             One account: balances, caps, one-time keys
  fund <addr> <usdg>       Fork faucet, 1..5000 USDG
  tick <addr>              Run every due rule now (signs with WOTS+)
  skip-day [days]          Move the fork clock, tick every agent
  shock <TOKEN> <pct>      Real swap moves a fork pool price down
  leaves <addr>            One-time keys left
  verify                   Test results, deployment, signed trades
  status                   Every data source behind the site

Classic
  exposure                 Share of sampled stock-token value in accounts whose ECDSA public key is already on chain
  agents                   Agent accounts on the site's fork: rules, spend vs caps, one-time keys left
  keygen                   Make a WOTS+ key tree locally and save its seed encrypted (passphrase from env)
  compile "<rules>"        Compile plain-word rules into the JSON policy the contract enforces
  run --fork               Create an agent account on the local fork, fund it, run ticks across days, pause it
  killtest --fork          Use the demo agent's public ECDSA key to try to drain it; every attempt is a real fork tx
                           (--mode reuse|random: one forged-signature attempt instead)

Options
  --api <url>              Site to talk to (env SUPERSTES_API, default http://127.0.0.1:5520)
  --json                   Print raw JSON
  --height <n>             keygen: tree height, 2^n one-time keys (default 10, 2..16)
  --out <file>             keygen: output file (default ./superstes-key-<fingerprint>.json, never overwritten)
  --rules "<text>"         run: rules for the new account (default: buy $20 of NVDA every day, $100 a week cap)
  --days <n>               run: fork days to skip after the first tick (default 2, max 14)
  --no-llm                 compile: use the rules engine even if an LLM key is set
  --provider, --key, --base-url, --model   setup without questions
  -h, --help               This help
  -v, --version            Version

Environment
  SUPERSTES_KEY_PASSPHRASE   keygen: passphrase (at least ${MIN_PASSPHRASE} characters); never stored, never printed
  ANTHROPIC_API_KEY          compile: use the Anthropic API (model LLM_MODEL, default claude-haiku-5-5)
  LLM_BASE_URL, LLM_API_KEY  compile: any OpenAI-compatible endpoint instead
  Without an LLM key, compile uses the deterministic rules engine and says so.

Tradable symbols: ${SYMBOLS.join(" ")}`;

// ------------------------------------------------------------------ args
function parse(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") o.help = true;
    else if (a === "-v" || a === "--version") o.version = true;
    else if (["--fork", "--json", "--no-llm"].includes(a)) o[a.slice(2)] = true;
    else if (["--api", "--height", "--out", "--rules", "--days", "--mode", "--provider", "--key", "--base-url", "--model"].includes(a)) { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); o[a.slice(2)] = argv[++i]; }
    else if (a.startsWith("--")) throw new Error(`unknown option ${a}`);
    else o._.push(a);
  }
  return o;
}

process.stdout.on("error", (e) => { if (e.code === "EPIPE") process.exit(0); throw e; });
// colour only on a terminal (NO_COLOR or a pipe -> plain text)
const COLOR = !!process.stdout.isTTY && !process.env.NO_COLOR;
const ANSI = /\x1b\[[0-9;]*m/g;
const out = (s = "") => process.stdout.write((COLOR ? String(s) : String(s).replace(ANSI, "")) + "\n");
const units = (raw, dec) => { const s = BigInt(raw).toString().padStart(dec + 1, "0"); const f = s.slice(-dec).replace(/0+$/, "").slice(0, 6); return s.slice(0, -dec) + (f ? "." + f : ""); };
const usd = (v) => (v == null ? "-" : "$" + Number(v).toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 }));
const utc = (t) => (t ? new Date(typeof t === "number" && t < 1e12 ? t * 1000 : t).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "-");

function apiBase(o) {
  const b = (o.api || process.env.SUPERSTES_API || H.loadConfig()?.api || "http://127.0.0.1:5520").replace(/\/+$/, "");
  if (!/^https?:\/\//.test(b)) throw new Error("--api must be an http(s) URL");
  return b;
}
async function api(o, p, body) {
  const base = apiBase(o);
  let r;
  try {
    r = await fetch(base + p, body ? { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify(body) } : {});
  } catch (e) {
    throw new Error(`cannot reach ${base} (${e.cause?.code || e.message}). Start the site with \`npm start\` in the repo, or pass --api <url>.`);
  }
  const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
  if (!r.ok) throw new Error(`${p}: ${j.error || "HTTP " + r.status}`);
  return j;
}
async function waitFork(o) {
  for (let i = 0; i < 120; i++) {
    const h = await api(o, "/healthz");
    if (h.fork === "ready") return;
    if (h.fork === "off") throw new Error("the site runs without a fork (FORK=0)");
    if (h.fork === "error") throw new Error("the site's fork failed to start; see /status");
    if (i === 0) out("waiting for the fork to be ready…");
    await new Promise((t) => setTimeout(t, 1000));
  }
  throw new Error("fork not ready after 120 s");
}

// ------------------------------------------------------------------ commands
async function exposure(o) {
  const e = await api(o, "/api/exposure");
  if (o.json) return out(JSON.stringify(e, null, 1));
  if (e.pending) return out(`No measurement yet${e.error ? ` (last error: ${e.error})` : ""}. The first run takes about 3 minutes after the site starts.`);
  const t = e.totals;
  out(`${t.exposedSharePct}% of sampled stock-token value sits in ECDSA accounts whose public key is already on chain`);
  out(`${usd(t.exposedValueUsd)} of ${usd(t.sampleValueUsd)}; ${t.exposed} of ${t.eoa} sampled personal accounts exposed; ${t.sampled} holders sampled across ${t.tokens} tokens`);
  out(`Measured ${utc(e.measuredAt)} at ${e.chain || "Robinhood Chain"} block ${e.head}. Aggregates only.`);
  out("");
  out("token   sampled  personal  exposed  exposed value");
  for (const k of e.tokens) out(`${k.symbol.padEnd(7)} ${String(k.sampled).padStart(7)}  ${String(k.eoa).padStart(8)}  ${String(k.exposed).padStart(7)}  ${usd(k.exposedValueUsd).padStart(13)}`);
  out("");
  out(`Method: ${e.method?.sample || ""}`);
}

async function agents(o) {
  const g = await api(o, "/api/agents");
  if (o.json) return out(JSON.stringify(g, null, 1));
  out(`${g.count} agent account(s) on the fork. Factory ${g.factory || "not deployed"}. Fork time ${utc(g.forkTime)}.`);
  for (const a of g.agents) {
    out("");
    out(`${a.address}  ${a.status}${a.label ? "  " + a.label : ""}`);
    out(`  ${a.summary}  [${a.compiler}]`);
    out(`  today ${usd(a.spentTodayUsd)} / ${usd(a.caps?.perDayUsd)}   week ${usd(a.spentThisWeekUsd)} / ${usd(a.caps?.perWeekUsd)}   one-time keys left ${a.leavesLeft} / ${a.leavesTotal}   trades ${a.trades}`);
    if (a.lastAction) out(`  last: ${a.lastAction.kind}: ${a.lastAction.reason}`);
  }
}

async function keygen(o) {
  const height = Number(o.height ?? 10);
  if (!Number.isInteger(height) || height < 2 || height > 16) throw new Error("--height must be an integer 2..16");
  const pass = process.env.SUPERSTES_KEY_PASSPHRASE || "";
  if (pass.length < MIN_PASSPHRASE) throw new Error(`set SUPERSTES_KEY_PASSPHRASE (at least ${MIN_PASSPHRASE} characters); the seed is saved encrypted with it`);
  const seed = w.randomSeed();
  const t0 = Date.now();
  const tree = w.buildTree(seed, height);
  const fp = fingerprint(seed);
  const file = path.resolve(o.out || `superstes-key-${fp}.json`);
  if (fs.existsSync(file)) throw new Error(`${file} exists; refusing to overwrite a key file`);
  const body = { ...encryptSeed(seed, pass, { kind: "wots-tree", height, root: tree.root, pubSeed: tree.pubSeed, leaves: 2 ** height, createdAt: new Date().toISOString() }) };
  seed.fill(0);
  fs.writeFileSync(file, JSON.stringify(body, null, 1) + "\n", { mode: 0o600, flag: "wx" });
  if (o.json) return out(JSON.stringify({ file, height, leaves: 2 ** height, root: tree.root, pubSeed: tree.pubSeed, fingerprint: fp, ms: Date.now() - t0 }));
  out(`WOTS+ key tree: ${2 ** height} one-time keys, height ${height}, built locally in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  out(`root      ${tree.root}`);
  out(`pubSeed   ${tree.pubSeed}`);
  out(`saved     ${file}  (seed encrypted: scrypt + AES-256-GCM, fingerprint ${fp})`);
  out("The seed was not printed and is not stored anywhere else. Lose the file or the passphrase and the key is gone.");
}

async function compileCmd(o) {
  const text = o._.slice(1).join(" ").trim();
  if (!text) throw new Error('give the rules in quotes: superstes compile "buy $20 of NVDA every day, never more than $100 a week"');
  const r = await compile(text, SYMBOLS, { llm: !o["no-llm"], fees: FEES });
  if (o.json) return out(JSON.stringify(r, null, 1));
  out(`compiler: ${r.compiler}${r.llmError ? `  (${r.llmError})` : ""}`);
  if (!r.ok) { out("errors:"); for (const e of r.errors) out("  " + e); process.exitCode = 1; return; }
  out(`summary:  ${summarize(r.policy)}`);
  out(JSON.stringify(r.policy, null, 1));
  out("Caps above are what the contract enforces; read them before you confirm.");
}

async function run(o) {
  if (!o.fork) { out(MAINNET); process.exitCode = 2; return; }
  const days = Math.min(14, Math.max(0, Number(o.days ?? 2) | 0));
  await waitFork(o);
  const text = o.rules || "buy $20 of NVDA every day, never more than $100 a week, stop if NVDA drops 15% in a day";
  const c = await api(o, "/api/compile", { text });
  if (!c.ok) throw new Error("rules did not compile: " + c.errors.join("; "));
  out(`rules:    ${text}`);
  out(`policy:   ${summarize(c.policy)}  [${c.compiler}]`);
  // owner key: made here, only its public root leaves this process (as the browser does on /app)
  const ownerSeed = w.randomSeed();
  const ownerTree = w.buildTree(ownerSeed, 6);
  const created = await api(o, "/api/fork/accounts", { owner: { root: ownerTree.root, pubSeed: ownerTree.pubSeed, height: 6 }, rules: { text, policy: c.policy, compiler: c.compiler }, label: "cli" });
  const A = created.account.address;
  out(`account:  ${A} (fork). Owner key: 64 one-time keys made in this process, root ${ownerTree.root.slice(0, 18)}…`);
  const fundUsd = Math.min(5000, Math.max(100, (c.policy.caps.perWeekUsd || 100) * 2));
  await api(o, `/api/fork/accounts/${A}/fund`, { usd: fundUsd });
  out(`funded:   ${fundUsd} USDG from the fork faucet`);
  const show = (ds) => { for (const d of ds.filter((x) => !x.account || x.account === A)) out(`  ${d.kind.padEnd(8)} ${d.reason}${d.leaf != null ? `  leaf ${d.leaf}, auth path ${d.authPathLen}, gas ${d.gasUsed}, tx ${d.tx}` : ""}`); };
  out("tick:");
  show((await api(o, `/api/fork/accounts/${A}/tick`, {})).decisions);
  for (let i = 1; i <= days; i++) { out(`skip 1 day (${i}/${days}):`); show((await api(o, "/api/fork/warp", { days: 1 })).decisions); }
  // owner pause, signed here
  const it = await api(o, `/api/fork/accounts/${A}/owner-intent`, { op: "setPaused", params: { on: true } });
  if (w.pausedHash(it.args.on) !== it.payloadHash) throw new Error("server payload hash does not match; refusing to sign");
  const leaf = 0;
  if (it.args.on !== true) throw new Error("server intent is not a pause; refusing to sign");
  const sig = w.signLeaf(ownerSeed, leaf, w.digest(w.TAGS.SET_PAUSED, 4663, A, it.ownerNonce, leaf, it.payloadHash)); // tag + chain id from this code, not the server
  const p = await api(o, `/api/fork/accounts/${A}/owner`, { op: "setPaused", params: { on: true }, leaf, sig, path: w.authPath(ownerTree, leaf) });
  ownerSeed.fill(0);
  out(`owner:    paused, signed here with owner key ${leaf} (gas ${p.gasUsed}, tx ${p.tx})`);
  const s = await api(o, `/api/accounts/${A}`);
  out(`state:    ${s.onchain.balances.map((b) => `${units(b.raw, b.decimals)} ${b.symbol}`).join(", ")}; agent keys left ${s.onchain.agentLeavesLeft}`);
  out(`Open ${apiBase(o)}/app/manual?account=${A} to see it. The owner seed is not saved, so this account cannot be managed after this command; it is a fork demo.`);
}

async function killtest(o) {
  if (!o.fork) { out(MAINNET); process.exitCode = 2; return; }
  if (o.mode && o.mode !== "drain") {
    if (!["reuse", "random"].includes(o.mode)) throw new Error("--mode is drain, reuse or random");
    return fork(o, "killtest " + o.mode);
  }
  await waitFork(o);
  let k = await api(o, "/api/killtest");
  for (let i = 0; !k.account && i < 60; i++) { await new Promise((t) => setTimeout(t, 2000)); k = await api(o, "/api/killtest"); }
  if (!k.account) throw new Error("the demo account is not ready yet");
  out(`demo agent account   ${k.account}`);
  out(`relayer ECDSA key    ${k.relayer.privateKey}  (public on purpose, fork only)`);
  out(`relayer address      ${k.relayer.address}`);
  out(`rules                ${k.rules}`);
  out("");
  const d = await api(o, "/api/killtest/drain", {});
  for (const a of d.attempts) out(`${a.status.padEnd(9)} ${a.label}: ${a.reason || ""}  tx ${a.tx || "-"}`);
  await new Promise((t) => setTimeout(t, 1600));
  for (const mode of ["reuse", "random"]) {
    const r = await api(o, "/api/killtest/forged", { mode });
    out(`${r.attempt.status.padEnd(9)} ${r.attempt.label}: ${r.attempt.reason || ""}  tx ${r.attempt.tx || "-"}`);
    await new Promise((t) => setTimeout(t, 1600));
  }
  k = await api(o, "/api/killtest");
  out("");
  out(`all-time on this fork: ${k.counts.attempts} attempts, ${k.counts.reverted} reverted, ${k.counts.succeeded} succeeded. Balance after: ${d.balanceAfterUsdg} USDG.`);
  out(k.mainnet);
  if (k.counts.succeeded > 0) process.exitCode = 1;
}

// ------------------------------------------------------------------ the agent (lib/agent, shared with the site)
const width = () => Math.min(process.stdout.columns || 90, 100);
const quote = (x) => (/\s/.test(x) ? `"${x}"` : x);
/** Terminal-style commands (agent, fund, tick, ...): the same parser and tool registry as the web terminal. */
async function fork(o, line) {
  const cmd = parseTerm(line ?? o._.map(quote).join(" "), { symbols: SYMBOLS });
  if (cmd.error) throw new Error(cmd.error);
  const r = await runTool(cmd.tool, cmd.args, { t: httpTransport(apiBase(o)), symbols: SYMBOLS });
  if (o.json) out(JSON.stringify(r.error ? { error: r.error } : r.data, null, 1));
  else out(renderCards(r.cards, width()));
  if (r.error) process.exitCode = 1;
}
const loadTui = () => import("../lib/tui.mjs");

async function chat(o) {
  const text = o._.slice(1).join(" ").trim();
  if (!text) throw new Error('give a message: superstes chat "show my agent"');
  const { SOUL, SKILLS } = await loadTui();
  const engine = chatEngine(H.engineSettings());
  let mid = false;
  const events = [];
  const emit = (ev) => {
    events.push(ev);
    if (ev.type === "error") process.exitCode = 1;
    if (o.json) return;
    if (ev.type === "meta" && ev.engine !== "command") out(C.gold("✦ SUPERSTES ") + C.dim(ev.engine));
    else if (ev.type === "text") { process.stdout.write(COLOR ? ev.delta : ev.delta.replace(ANSI, "")); mid = !ev.delta.endsWith("\n"); }
    else if (ev.type === "card") { if (mid) { out(); mid = false; } out(renderCards([ev.card], width())); }
    else if (ev.type === "error") out("error: " + ev.message);
  };
  await runTurn({ text, context: { account: H.loadState().account || null, memory: H.loadMemory() }, transport: httpTransport(apiBase(o)), symbols: SYMBOLS, engine, soul: SOUL, skills: SKILLS, emit });
  if (o.json) out(JSON.stringify(events.filter((e) => e.type !== "text").concat([{ type: "reply", text: events.filter((e) => e.type === "text").map((e) => e.delta).join("") }])));
  else if (mid) out();
}

async function skills(o) {
  const { SKILLS } = await loadTui();
  const name = o._[1];
  if (!name) { for (const s of SKILLS) out(`${s.name.padEnd(20)} ${s.summary}`); return; }
  const s = SKILLS.find((x) => x.name === name);
  if (!s) throw new Error(`no skill ${name}; try: ${SKILLS.map((x) => x.name).join(", ")}`);
  out(s.body.replace(/^---[\s\S]*?---\s*/, ""));
}

async function memory(o) {
  const [, op = "list", ...rest] = o._;
  const notes = H.memoryOp(op, op === "add" ? rest.join(" ") : rest[0]);
  if (o.json) return out(JSON.stringify(notes));
  if (!notes.length) return out('no notes. superstes memory add "never more than $50 a week"');
  notes.forEach((n, i) => out(`${String(i + 1).padStart(2)}  ${n}`));
  out(`(${H.file("memory.json")})`);
}

async function jobs(o) {
  const st = H.loadState();
  const r = await api(o, "/api/jobs" + (st.account ? "?account=" + st.account : ""));
  if (o.json) return out(JSON.stringify(r, null, 1));
  out(r.jobs.length ? renderCards(r.jobs, width()) : "no schedules yet. In the agent: /schedule 14:00 tick (every day, UTC, fork only)");
}

async function doctor(o) {
  const rows = [];
  const add = (name, ok, detail) => rows.push([name, ok ? "ok" : "fail", detail]);
  const major = Number(process.versions.node.split(".")[0]);
  add("node", major >= 20, process.versions.node + (major >= 20 ? "" : " (need >= 20)"));
  const cfg = H.loadConfig();
  add("config", true, cfg ? `${H.file("config.json")} (${cfg.provider})` : "none yet: superstes setup (rules engine until then)");
  const e = chatEngine(H.engineSettings(cfg));
  add("brain", true, e ? e.label : RULES_LABEL);
  let h = null;
  try { h = await api(o, "/healthz"); add("site", true, apiBase(o)); } catch (err) { add("site", false, err.message.slice(0, 80)); }
  add("fork", h?.fork === "ready", h ? h.fork : "unknown (site unreachable)");
  try { fs.mkdirSync(H.home(), { recursive: true }); fs.accessSync(H.home(), fs.constants.W_OK); add("home", true, H.home()); } catch { add("home", false, H.home() + " is not writable"); }
  if (o.json) out(JSON.stringify(rows));
  else out(table(["check", "state", "detail"], rows, width(), 1));
  if (rows.some((r) => r[1] === "fail")) process.exitCode = 1;
}

async function setup(o) {
  const ans = { provider: o.provider, apiKey: o.key, baseUrl: o["base-url"], model: o.model, api: o.api };
  if (!o.provider) {
    if (!process.stdin.isTTY) throw new Error("setup needs a terminal, or flags: --provider anthropic|openai-compatible|none [--key ...] [--base-url ...] [--model ...] [--api ...]");
    const readline = await import("node:readline/promises");
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    out(C.gold("✦ superstes setup") + C.dim("  (Enter keeps the default in brackets)"));
    const pick = (await rl.question("brain: 1 Anthropic  2 OpenAI-compatible URL  3 rules engine, no LLM [3] ")).trim() || "3";
    ans.provider = { 1: "anthropic", 2: "openai-compatible", 3: "none" }[pick] || "none";
    if (ans.provider === "anthropic") { ans.apiKey = (await rl.question("Anthropic API key (sk-ant-..., empty = use ANTHROPIC_API_KEY): ")).trim() || undefined; ans.model = (await rl.question("model [claude-haiku-5-5]: ")).trim() || undefined; }
    if (ans.provider === "openai-compatible") { ans.baseUrl = (await rl.question("base URL (e.g. http://127.0.0.1:11434/v1): ")).trim(); ans.apiKey = (await rl.question("API key (empty if none): ")).trim() || undefined; ans.model = (await rl.question("model: ")).trim() || undefined; }
    ans.api = (await rl.question(`site URL [${H.DEFAULT_API}]: `)).trim() || undefined;
    rl.close();
  }
  const r = H.saveConfig(ans);
  out(`saved ${r.file} (${r.locked})`);
  out(`brain: ${chatEngine(H.engineSettings(r.config))?.label || RULES_LABEL}; site: ${r.config.api}`);
  out("The key stays in that file on this machine; it is sent only to the provider you picked.");
}

// ------------------------------------------------------------------ main
const COMMANDS = { exposure, agents, keygen, compile: compileCmd, run, killtest, setup, chat, skills, memory, jobs, doctor,
  agent: (o) => fork(o), fund: (o) => fork(o), tick: (o) => fork(o), "skip-day": (o) => fork(o), shock: (o) => fork(o), leaves: (o) => fork(o), verify: (o) => fork(o), status: (o) => fork(o) };
try {
  const o = parse(process.argv.slice(2));
  if (o.version) out(PKG.version);
  else if (!o._.length && !o.help && ((process.stdin.isTTY && process.stdout.isTTY) || process.env.SUPERSTES_TUI === "1")) await (await loadTui()).interactive({ version: PKG.version, api: apiBase(o), symbols: SYMBOLS });
  else if (o.help || !o._.length) out(HELP);
  else if (!COMMANDS[o._[0]]) { process.stderr.write(`unknown command ${o._[0]}\n\n${HELP}\n`); process.exitCode = 64; }
  else await COMMANDS[o._[0]](o);
} catch (e) {
  process.stderr.write(`error: ${e.message}\n`);
  process.exitCode = process.exitCode || 1;
}
