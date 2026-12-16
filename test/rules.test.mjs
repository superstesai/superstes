import test from "node:test";
import assert from "node:assert/strict";
import { compileRules, validatePolicy, summarize } from "../lib/rules.mjs";
import { compile, llmConfig } from "../lib/llm.mjs";

const SYMS = ["NVDA", "TSLA", "AAPL", "AMZN"];

test("the brief's example compiles", () => {
  const r = compileRules("buy $20 of NVDA every day, never more than $100 a week, stop if NVDA drops 15% in a day", SYMS);
  assert.ok(r.ok, r.errors.join("; "));
  assert.deepEqual(r.policy.schedule, [{ side: "buy", symbol: "NVDA", amountUsd: 20, every: "day" }]);
  assert.equal(r.policy.caps.perWeekUsd, 100);
  assert.equal(r.policy.caps.perActionUsd, 20);
  assert.equal(r.policy.caps.perDayUsd, 20);
  assert.deepEqual(r.policy.stops, [{ symbol: "NVDA", dropPct: 15, window: "day" }]);
  assert.deepEqual(r.policy.tokens, ["NVDA"]);
  assert.match(summarize(r.policy), /buy \$20 NVDA\/day/);
});

test("several clauses, weekly sells, explicit caps and slippage", () => {
  const r = compileRules("Buy 50 dollars of TSLA weekly. Sell $30 of AAPL every week; max $60 per trade; at most $80 a day; max slippage 0.5%", SYMS);
  assert.ok(r.ok, r.errors.join("; "));
  assert.equal(r.policy.schedule.length, 2);
  assert.equal(r.policy.schedule[1].side, "sell");
  assert.deepEqual(r.policy.caps, { perActionUsd: 60, perDayUsd: 80, perWeekUsd: 560, maxSlippageBps: 50 });
});

test("unknown tokens and nonsense become notes, not trades", () => {
  const r = compileRules("buy $10 of DOGE every day and make me rich", SYMS);
  assert.equal(r.policy.schedule.length, 0);
  assert.ok(r.policy.notes.some((n) => /DOGE/.test(n)));
});

test("validator refuses bad shapes", () => {
  const bad = validatePolicy({ version: 1, quote: "USDG", tokens: ["NVDA"], caps: { perActionUsd: 50, perDayUsd: 20, perWeekUsd: 100, maxSlippageBps: 100 }, schedule: [{ side: "buy", symbol: "TSLA", amountUsd: 20, every: "day" }], stops: [], notes: [], extra: 1 }, SYMS);
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => /unknown fields/.test(e)));
  assert.ok(bad.errors.some((e) => /per action must be <= per day/.test(e)));
  assert.ok(bad.errors.some((e) => /not in tokens/.test(e)));
});

test("no key -> rules engine label; LLM config from env", async () => {
  assert.equal(llmConfig({}), null);
  assert.equal(llmConfig({ ANTHROPIC_API_KEY: "x" }).model, "claude-haiku-5-5");
  assert.equal(llmConfig({ LLM_BASE_URL: "http://127.0.0.1:1/v1/" }).kind, "openai-compatible");
  const r = await compile("buy $5 of AAPL every hour", SYMS, { env: {} });
  assert.equal(r.compiler, "rules engine (no LLM)");
  assert.equal(r.policy.caps.perDayUsd, 120);
});

test("a failing LLM endpoint falls back to the rules engine and says so", async () => {
  const r = await compile("buy $5 of AAPL every day", SYMS, { env: { LLM_BASE_URL: "http://127.0.0.1:9/v1" } });
  assert.equal(r.compiler, "rules engine (no LLM)");
  assert.match(r.llmError, /failed/);
  assert.ok(r.ok);
});

// ------------------------------------------------------------------ AUDIT-1 C-H3 / C-H4 / C-H5 / C-M9 regressions
const SYMS2 = ["NVDA", "TSLA", "AMD", "MSTR", "BE", "NU"];
const FEES = { NVDA: 500, TSLA: 3000, AMD: 3000, MSTR: 10000, BE: 3000, NU: 10000 };

test("thousands separators are grouping, not decimals", () => {
  const r = compileRules("buy $1,000 of NVDA every week, never more than $1,500 a week", SYMS2);
  assert.equal(r.policy.schedule[0].amountUsd, 1000);
  assert.equal(r.policy.caps.perWeekUsd, 1500);
  assert.equal(compileRules("buy $2,5 of NVDA every day", SYMS2).policy.schedule[0].amountUsd, 2.5);
});

test("a cap or stop joined with 'and' after a buy is not dropped", () => {
  const r = compileRules("buy $20 of NVDA daily and never more than $100 a week and stop if it drops 10%", SYMS2);
  assert.equal(r.policy.caps.perWeekUsd, 100);
  assert.deepEqual(r.policy.stops, [{ symbol: "NVDA", dropPct: 10, window: "day" }]);
});

test("a second trade in the same clause is flagged, not silently lost", () => {
  const r = compileRules("buy $20 of NVDA and $10 of TSLA every day", SYMS2);
  assert.ok(r.policy.notes.some((n) => /TSLA/.test(n)), r.policy.notes.join(" | "));
});

test("default slippage covers the pool fee; a slippage below the fee is an error", () => {
  const r = compileRules("buy $20 of MSTR every day", SYMS2, { fees: FEES });
  assert.ok(r.ok, r.errors.join("; "));
  assert.ok(r.policy.caps.maxSlippageBps >= 150, String(r.policy.caps.maxSlippageBps));
  const bad = compileRules("buy $20 of MSTR every day, max slippage 0.5%", SYMS2, { fees: FEES });
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join(" "), /MSTR.*fee/);
  assert.equal(compileRules("buy $20 of NVDA every day", SYMS2, { fees: FEES }).policy.caps.maxSlippageBps, 100);
});

test("a stop naming two tokens protects both; English words are not tickers", () => {
  const r = compileRules("buy $20 of NVDA every day, buy $10 of AMD every day, stop if AMD or NVDA drops 10%", SYMS2);
  assert.deepEqual(r.policy.stops.map((s) => s.symbol).sort(), ["AMD", "NVDA"]);
  const w = compileRules("buy $20 of NVDA every day, stop if it would be down 10%", SYMS2);
  assert.deepEqual(w.policy.stops.map((s) => s.symbol), ["NVDA"]);
  assert.deepEqual(w.policy.tokens, ["NVDA"]);
});

test("'twice a day' is flagged instead of compiled as daily", () => {
  const r = compileRules("buy $20 of NVDA twice a day", SYMS2);
  assert.equal(r.policy.schedule.length, 0);
  assert.ok(r.policy.notes.some((n) => /twice/.test(n)));
});
