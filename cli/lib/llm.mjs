// Rule compiler, part 2: the LLM compiler behind the same interface as the rules engine.
//   LLM_PROVIDER=anthropic + ANTHROPIC_API_KEY  -> Anthropic Messages API (official SDK), model LLM_MODEL or claude-haiku-5-5,
//                                                 structured output constrained to POLICY_SCHEMA
//   LLM_BASE_URL (+ LLM_API_KEY, LLM_MODEL)     -> any OpenAI-compatible /chat/completions endpoint, json_schema format
//   neither                                     -> the deterministic rules engine, labelled "rules engine (no LLM)"
// Whatever the LLM returns is validated with validatePolicy(); an invalid or failed answer falls back to the rules engine
// and says so. Keys are read from the environment only, never stored or logged.
import { POLICY_SCHEMA, validatePolicy, compileRules } from "./rules.mjs";

export const DEFAULT_MODEL = "claude-haiku-5-5";

export function llmConfig(env = process.env) {
  if (env.LLM_BASE_URL) return { kind: "openai-compatible", baseUrl: env.LLM_BASE_URL.replace(/\/+$/, ""), model: env.LLM_MODEL || "default", key: env.LLM_API_KEY || "" };
  if ((env.LLM_PROVIDER || "anthropic") === "anthropic" && env.ANTHROPIC_API_KEY) return { kind: "anthropic", model: env.LLM_MODEL || DEFAULT_MODEL };
  return null;
}

const SYSTEM = (symbols) => `You compile an investor's plain-word trading rules into a strict JSON policy for an on-chain agent account on Robinhood Chain.
The agent trades stock tokens against the USDG stablecoin (1 USDG = $1) through a Uniswap router.
Tradable symbols: ${symbols.join(", ")}. Use only these; if the rules name anything else, leave it out and explain in notes.
Fields:
- tokens: every symbol used in schedule or stops.
- caps.perActionUsd / perDayUsd / perWeekUsd: USD limits enforced on-chain (perAction <= perDay <= perWeek). If the rules give no cap, derive the tightest cap that still lets the schedule run, and say so in notes. Days and weeks are UTC calendar days and Monday-start weeks.
- caps.maxSlippageBps: integer basis points (100 = 1%), default 100 if not given; it includes the pool fee.
- schedule: recurring trades {side buy|sell, symbol, amountUsd, every hour|day|week}.
- stops: {symbol, dropPct, window "day"}: the agent stops trading that symbol while its price is down dropPct or more over 24 h.
- notes: short sentences on every assumption you made and every rule you could not express. Never invent rules the investor did not write.`;

async function viaAnthropic(cfg, text, symbols) {
  let Anthropic;
  try { ({ default: Anthropic } = await import("@anthropic-ai/sdk")); } catch { throw new Error("@anthropic-ai/sdk is not installed"); }
  const client = new Anthropic(); // reads ANTHROPIC_API_KEY from the environment
  const response = await client.messages.create({
    model: cfg.model,
    max_tokens: 4000,
    system: SYSTEM(symbols),
    output_config: { effort: "low", format: { type: "json_schema", schema: POLICY_SCHEMA } },
    messages: [{ role: "user", content: text }],
  });
  if (response.stop_reason === "refusal") throw new Error("the model declined");
  const block = response.content.find((b) => b.type === "text");
  if (!block) throw new Error("no text in the model answer");
  return JSON.parse(block.text);
}

async function viaOpenAiCompatible(cfg, text, symbols) {
  const r = await fetch(cfg.baseUrl + "/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", ...(cfg.key ? { authorization: "Bearer " + cfg.key } : {}) },
    body: JSON.stringify({
      model: cfg.model,
      messages: [{ role: "system", content: SYSTEM(symbols) }, { role: "user", content: text }],
      response_format: { type: "json_schema", json_schema: { name: "superstes_policy", strict: true, schema: POLICY_SCHEMA } },
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!r.ok) throw new Error(`LLM endpoint HTTP ${r.status}`);
  const j = await r.json();
  return JSON.parse(j.choices?.[0]?.message?.content || "null");
}

/** Compile plain words. Returns { ok, errors, policy, compiler } where compiler names what produced the policy. */
export async function compile(text, symbols, { env = process.env, llm = true, fees } = {}) {
  const cfg = llm ? llmConfig(env) : null;
  if (!cfg) return { ...compileRules(text, symbols, { fees }), compiler: "rules engine (no LLM)" };
  const label = cfg.kind === "anthropic" ? `LLM: anthropic ${cfg.model}` : `LLM: ${new URL(cfg.baseUrl).host} ${cfg.model}`;
  try {
    const raw = cfg.kind === "anthropic" ? await viaAnthropic(cfg, text, symbols) : await viaOpenAiCompatible(cfg, text, symbols);
    const v = validatePolicy(raw, symbols, { fees });
    if (v.ok) return { ...v, compiler: label };
    const fb = compileRules(text, symbols, { fees });
    return { ...fb, compiler: "rules engine (no LLM)", llmError: `${label} returned an invalid policy: ${v.errors.slice(0, 3).join("; ")}` };
  } catch (e) {
    const fb = compileRules(text, symbols, { fees });
    return { ...fb, compiler: "rules engine (no LLM)", llmError: `${label} failed: ${String(e.message).slice(0, 160)}` };
  }
}
