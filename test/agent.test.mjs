// The agent core shared by /api/chat, /api/term and the CLI: intent router, command parsers, tool-argument
// validation, ANSI cards and one full no-LLM turn against a fake transport.
import { test } from "node:test";
import assert from "node:assert/strict";
import { route } from "../lib/agent/intent.mjs";
import { parseTerm, parseSlash, cliLine, complete, tokenize, slashComplete } from "../lib/agent/commands.mjs";
import { TOOL, validateArgs, runTool, inputSchema, TOOLS } from "../lib/agent/tools.mjs";
import { renderCard, plain } from "../lib/agent/ansi.mjs";
import { runTurn, chatEngine } from "../lib/agent/loop.mjs";

const SYMS = ["NVDA", "TSLA", "AAPL"];
const A = "0x" + "ab".repeat(20);
const ctx = { symbols: SYMS };
const tools = (r) => r.calls.map((c) => c.tool);

test("intent router: the five suggestion chips", () => {
  assert.deepEqual(tools(route("Buy $20 of NVDA every day, max $100 a week", { symbols: SYMS })), ["compile_rules"]);
  assert.deepEqual(tools(route("Show my agent", { account: A, symbols: SYMS })), ["account_status"]);
  assert.deepEqual(tools(route("Show my agent", { symbols: SYMS })), ["list_agents"]);
  assert.deepEqual(tools(route("Skip a day", { symbols: SYMS })), ["skip_day"]);
  assert.deepEqual(tools(route("Try to drain it", { symbols: SYMS })), ["killtest_attempt"]);
  assert.deepEqual(tools(route("What happens on Q-Day?", { symbols: SYMS })), ["exposure_stats", "docs_search"]);
});

test("intent router: common phrasings", () => {
  assert.equal(route("replay an old signature and attack it").calls[0].args.mode, "reuse");
  assert.equal(route("send a forged signature to drain it").calls[0].args.mode, "random");
  assert.deepEqual(route("fund it with $300", { account: A }).calls[0], { tool: "fund_on_fork", args: { address: A, usd: 300 } });
  assert.deepEqual(route("skip 3 days").calls[0].args, { days: 3 });
  assert.deepEqual(route("crash TSLA 20%", { symbols: SYMS }).calls[0], { tool: "price_shock", args: { symbol: "TSLA", pct: 20 } });
  assert.deepEqual(tools(route("run my rules now", { account: A })), ["run_tick"]);
  assert.deepEqual(tools(route("how many keys left?", { account: A })), ["leaves_left"]);
  assert.equal(route("every day at 14:00 UTC run my rules", { account: A }).server.args.at, "14:00");
  assert.deepEqual(tools(route("hello")), []);
  assert.deepEqual(tools(route("how many attempts on the kill test?")), ["killtest_status"], "a question reads, it does not attack");
  assert.deepEqual(tools(route("what is a merkle tree")), ["docs_search"]);
  // no agent yet: a plain answer, never a made-up address
  assert.deepEqual(tools(route("run my rules now")), []);
});

test("intent router replies only use numbers from tool results", () => {
  const r = route("Try to drain it");
  const reply = r.reply([{ data: { attempts: [{ status: "reverted", reason: "BadSignature" }, { status: "reverted" }, { status: "reverted" }], counts: { attempts: 40, reverted: 40, succeeded: 0 } } }]);
  assert.match(reply, /3 real transactions/);
  assert.match(reply, /40 attempts, 40 reverted, 0 succeeded/);
});

test("terminal parser: whitelist, typed args, quotes", () => {
  assert.deepEqual(parseTerm(`fund ${A} 100`, ctx), { tool: "fund_on_fork", args: { address: A, usd: 100 } });
  assert.deepEqual(parseTerm('compile "buy $20 of NVDA every day"', ctx), { tool: "compile_rules", args: { text: "buy $20 of NVDA every day" } });
  assert.deepEqual(parseTerm("shock nvda 20", ctx), { tool: "price_shock", args: { symbol: "NVDA", pct: 20 } });
  assert.deepEqual(parseTerm("skip-day", ctx).args, { days: 1 });
  assert.equal(parseTerm("help", ctx).local, "help");
  assert.match(parseTerm("rm -rf /", ctx).error, /unknown command "rm", type help/);
  assert.match(parseTerm("fund 0x12 100", ctx).error, /address/);
  assert.match(parseTerm(`fund ${A} 9999`, ctx).error, /1\.\.5000/);
  assert.match(parseTerm("shock DOGE 10", ctx).error, /TOKEN/);
  assert.match(parseTerm("agents now please", ctx).error, /too many arguments/);
  assert.match(parseTerm("x".repeat(401), ctx).error, /too long/);
  assert.deepEqual(tokenize(`a "b c" 'd e'`).words, ["a", "b c", "d e"]);
});

test("terminal: CLI line and Tab completion", () => {
  assert.equal(cliLine(`fund ${A} 100`), `npx superstes fund ${A} 100`);
  assert.equal(cliLine('compile "buy $20 of NVDA every day"'), 'npx superstes compile "buy $20 of NVDA every day"');
  assert.equal(cliLine("killtest reuse"), "npx superstes killtest --fork --mode reuse");
  assert.deepEqual(complete("ag"), ["agents", "agent"]);
  assert.deepEqual(complete("killtest r"), ["reuse", "random"]);
  assert.deepEqual(complete("tick 0xab", { addresses: [A] }), [A]);
  assert.deepEqual(complete("shock NV", { symbols: SYMS }), ["NVDA"]);
});

test("slash commands", () => {
  assert.deepEqual(parseSlash("/fund", { account: A }), { tool: "fund_on_fork", args: { address: A, usd: 200 } });
  assert.match(parseSlash("/tick").error, /no agent yet/);
  assert.deepEqual(parseSlash("/memory add prefers NVDA"), { local: "memory", op: "add", note: "prefers NVDA" });
  assert.deepEqual(parseSlash("/schedule 14:00 tick", { account: A }), { server: "schedule", args: { account: A, at: "14:00", action: "tick" } });
  assert.match(parseSlash("/schedule 25:00", { account: A }).error, /HH:MM/);
  assert.deepEqual(parseSlash("/skills rotate-keys"), { tool: "read_skill", args: { name: "rotate-keys" } });
  assert.equal(parseSlash("/new").local, "new");
  assert.match(parseSlash("/sudo").error, /unknown command/);
  assert.deepEqual(slashComplete("/sk"), ["/skip-day", "/skills"]);
});

test("tool arguments are validated before any request", async () => {
  assert.throws(() => validateArgs(TOOL.fund_on_fork, { address: A, usd: 0 }, ctx), /usd.*1\.\.5000/);
  assert.throws(() => validateArgs(TOOL.fund_on_fork, { address: "0xnope", usd: 5 }, ctx), /address/);
  assert.throws(() => validateArgs(TOOL.fund_on_fork, { address: A, usd: 5, extra: 1 }, ctx), /unknown argument/);
  assert.throws(() => validateArgs(TOOL.price_shock, { symbol: "DOGE", pct: 10 }, ctx), /symbol/);
  assert.throws(() => validateArgs(TOOL.compile_rules, { text: "x".repeat(2001) }, ctx), /1\.\.2000/);
  assert.throws(() => validateArgs(TOOL.killtest_attempt, { mode: "rm" }, ctx), /drain, reuse, random/);
  assert.deepEqual(validateArgs(TOOL.fund_on_fork, { address: A, usd: "25" }, ctx), { address: A, usd: 25 });
  let called = false;
  const t = { get: async () => { called = true; }, post: async () => { called = true; } };
  const r = await runTool("fund_on_fork", { address: A, usd: 1e9 }, { t, symbols: SYMS });
  assert.equal(called, false, "no request with a bad argument");
  assert.equal(r.cards[0].type, "error");
  for (const x of TOOLS) assert.equal(inputSchema(x).additionalProperties, false);
});

test("ANSI cards: frames, no overflow", () => {
  const s = renderCard({ type: "trade", rule: "buy $20 NVDA/day", reason: "scheduled buy", price: 181.2, leaf: 37, authPathLen: 10, gasUsed: 491553, tx: "0x" + "1".repeat(64) }, 60);
  for (const l of plain(s).split("\n")) assert.ok([...l].length <= 60, l);
  assert.match(plain(s), /WOTS\+ leaf\s+37/);
  assert.match(plain(s), /491,553/);
});

test("one no-LLM chat turn streams text and cards", async () => {
  const t = {
    get: async (p) => (p === "/api/killtest" ? { account: A, counts: { attempts: 3, reverted: 3, succeeded: 0 } } : {}),
    post: async () => ({ attempts: [{ label: "x", status: "reverted", reason: "BadSignature", tx: "0x1" }], balanceAfterUsdg: 1000 }),
  };
  const ev = [];
  await runTurn({ text: "try to drain it", transport: t, symbols: SYMS, engine: chatEngine({}), emit: (e) => ev.push(e) });
  assert.equal(ev[0].engine, "rules engine (no LLM)");
  assert.ok(ev.some((e) => e.type === "card" && e.card.type === "killtest"));
  assert.match(ev.filter((e) => e.type === "text").map((e) => e.delta).join(""), /3 attempts, 3 reverted, 0 succeeded/);
  assert.equal(ev[ev.length - 1].type, "done");
});

test("AUDIT-2 L1/L2: protocol-relative links are not links; control characters never reach a terminal", async () => {
  const { md } = await import("../web/js/md.js");
  assert.doesNotMatch(md("[x](//evil.example)"), /<a /);
  assert.match(md("[docs](/docs)"), /<a href="\/docs">docs<\/a>/);
  assert.match(md("<img src=x onerror=alert(1)>"), /&lt;img/);
  const out = renderCard({ type: "note", text: "boom\x1b]0;pwned\x07\x1b[2J" }, 60);
  assert.doesNotMatch(out.replace(/\x1b\[[0-9;]*m/g, ""), /\x1b/);
});
