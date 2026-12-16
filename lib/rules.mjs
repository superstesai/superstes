// Rule compiler, part 1: the strict JSON policy format, its validator, and the deterministic "rules engine (no LLM)"
// that understands the common plain-word patterns. No dependencies (shared by the server and the CLI).
//
// Compiled policy (what the owner confirms, and what the agent runtime and the on-chain policy are built from):
// {
//   "version": 1,
//   "quote": "USDG",
//   "tokens": ["NVDA"],                                 stock tokens the agent may trade (allowed on-chain)
//   "caps": { "perActionUsd": 20, "perDayUsd": 20, "perWeekUsd": 100, "maxSlippageBps": 100 },   enforced on-chain
//   "schedule": [ { "side": "buy", "symbol": "NVDA", "amountUsd": 20, "every": "day" } ],         run by the agent
//   "stops": [ { "symbol": "NVDA", "dropPct": 15, "window": "day" } ],  agent pauses its schedule for that symbol
//   "notes": [ "..." ]                                   what the compiler assumed or could not use
// }

export const EVERY = ["hour", "day", "week"];
export const PERIOD_SEC = { hour: 3600, day: 86400, week: 7 * 86400 };
const MAX_USD = 100_000;

/** JSON Schema of the compiled policy (used for LLM structured output). */
export const POLICY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["version", "quote", "tokens", "caps", "schedule", "stops", "notes"],
  properties: {
    version: { type: "integer", enum: [1] },
    quote: { type: "string", enum: ["USDG"] },
    tokens: { type: "array", items: { type: "string" } },
    caps: {
      type: "object",
      additionalProperties: false,
      required: ["perActionUsd", "perDayUsd", "perWeekUsd", "maxSlippageBps"],
      properties: {
        perActionUsd: { type: "number" },
        perDayUsd: { type: "number" },
        perWeekUsd: { type: "number" },
        maxSlippageBps: { type: "integer" },
      },
    },
    schedule: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["side", "symbol", "amountUsd", "every"],
        properties: {
          side: { type: "string", enum: ["buy", "sell"] },
          symbol: { type: "string" },
          amountUsd: { type: "number" },
          every: { type: "string", enum: EVERY },
        },
      },
    },
    stops: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["symbol", "dropPct", "window"],
        properties: {
          symbol: { type: "string" },
          dropPct: { type: "number" },
          window: { type: "string", enum: ["day"] },
        },
      },
    },
    notes: { type: "array", items: { type: "string" } },
  },
};

const num = (x) => typeof x === "number" && Number.isFinite(x);
const round2 = (x) => Math.round(x * 100) / 100;

/** Strict check of a compiled policy. Returns { ok, errors, policy } (policy normalized: upper-case symbols, rounding). */
/** Lowest slippage that can fill on a pool with this fee: the fee itself plus a little room for price impact. */
export const minSlippageBps = (fee) => Math.ceil(fee / 100) + 20;

export function validatePolicy(p, symbols, { fees } = {}) {
  const errors = [];
  const known = new Set(symbols.map((s) => s.toUpperCase()));
  if (!p || typeof p !== "object" || Array.isArray(p)) return { ok: false, errors: ["policy must be an object"] };
  const extra = Object.keys(p).filter((k) => !POLICY_SCHEMA.required.includes(k));
  if (extra.length) errors.push("unknown fields: " + extra.join(", "));
  if (p.version !== 1) errors.push("version must be 1");
  if (p.quote !== "USDG") errors.push("quote must be USDG");
  const tokens = Array.isArray(p.tokens) ? [...new Set(p.tokens.map((t) => String(t).toUpperCase()))] : [];
  if (!Array.isArray(p.tokens)) errors.push("tokens must be a list");
  for (const t of tokens) if (!known.has(t)) errors.push(`unknown token ${t}`);
  if (tokens.length > 16) errors.push("at most 16 tokens");
  const c = p.caps || {};
  for (const k of ["perActionUsd", "perDayUsd", "perWeekUsd"]) if (!num(c[k]) || c[k] <= 0 || c[k] > MAX_USD) errors.push(`caps.${k} must be a number in (0, ${MAX_USD}]`);
  if (!Number.isInteger(c.maxSlippageBps) || c.maxSlippageBps < 10 || c.maxSlippageBps > 2000) errors.push("caps.maxSlippageBps must be an integer 10..2000");
  if (num(c.perActionUsd) && num(c.perDayUsd) && c.perActionUsd > c.perDayUsd) errors.push("caps: per action must be <= per day");
  if (num(c.perDayUsd) && num(c.perWeekUsd) && c.perDayUsd > c.perWeekUsd) errors.push("caps: per day must be <= per week");
  // the contract's slippage floor is measured before the pool fee, so a limit at or below the fee can never fill
  if (fees && Number.isInteger(c.maxSlippageBps)) for (const t of tokens) if (fees[t] && c.maxSlippageBps < minSlippageBps(fees[t])) errors.push(`caps.maxSlippageBps ${c.maxSlippageBps} is too low for ${t}: its pool fee is ${fees[t] / 100} bps, so use at least ${minSlippageBps(fees[t])}`);
  const schedule = Array.isArray(p.schedule) ? p.schedule : (errors.push("schedule must be a list"), []);
  if (schedule.length > 16) errors.push("at most 16 schedule items");
  const sched = schedule.map((s, i) => {
    const sym = String(s?.symbol || "").toUpperCase();
    if (!["buy", "sell"].includes(s?.side)) errors.push(`schedule[${i}].side must be buy or sell`);
    if (!tokens.includes(sym)) errors.push(`schedule[${i}].symbol ${sym} is not in tokens`);
    if (!num(s?.amountUsd) || s.amountUsd < 1 || s.amountUsd > MAX_USD) errors.push(`schedule[${i}].amountUsd must be 1..${MAX_USD}`);
    if (!EVERY.includes(s?.every)) errors.push(`schedule[${i}].every must be hour, day or week`);
    if (num(s?.amountUsd) && num(c.perActionUsd) && s.amountUsd > c.perActionUsd) errors.push(`schedule[${i}] amount $${s.amountUsd} is above the per-action cap $${c.perActionUsd}: it could never run`);
    return { side: s?.side, symbol: sym, amountUsd: round2(Number(s?.amountUsd)), every: s?.every };
  });
  const stopsIn = Array.isArray(p.stops) ? p.stops : (errors.push("stops must be a list"), []);
  const stops = stopsIn.map((s, i) => {
    const sym = String(s?.symbol || "").toUpperCase();
    if (!tokens.includes(sym)) errors.push(`stops[${i}].symbol ${sym} is not in tokens`);
    if (!num(s?.dropPct) || s.dropPct <= 0 || s.dropPct >= 100) errors.push(`stops[${i}].dropPct must be in (0, 100)`);
    if (s?.window !== "day") errors.push(`stops[${i}].window must be day`);
    return { symbol: sym, dropPct: Number(s?.dropPct), window: "day" };
  });
  const notes = Array.isArray(p.notes) ? p.notes.map(String).slice(0, 20) : [];
  const policy = {
    version: 1, quote: "USDG", tokens,
    caps: { perActionUsd: round2(c.perActionUsd), perDayUsd: round2(c.perDayUsd), perWeekUsd: round2(c.perWeekUsd), maxSlippageBps: c.maxSlippageBps },
    schedule: sched, stops, notes,
  };
  return { ok: errors.length === 0, errors, policy };
}

// ------------------------------------------------------------------ deterministic rules engine
const MONEY = String.raw`\$?\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:[.,]\d+)?)\s*(k)?\s*(?:usd|usdg|dollars?|bucks)?`;
const PER = String.raw`(?:a|an|per|each|every|/|in a|in one|in any)\s*(hour|day|week|trade|action|order|buy|swap)`;
// "1,000" / "1,500.50" are thousands groups; "2,5" is a decimal comma
const money = (n, k) => Number(/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(String(n)) ? String(n).replace(/,/g, "") : String(n).replace(",", ".")) * (k ? 1000 : 1);
const unitOf = (w) => ({ hour: "hour", day: "day", week: "week", trade: "action", action: "action", order: "action", buy: "action", swap: "action", daily: "day", weekly: "week", hourly: "hour" })[w.toLowerCase()];

/**
 * Plain words -> compiled policy, for the patterns people actually write:
 *   "buy $20 of NVDA every day" / "buy 20 dollars of TSLA weekly" / "sell $50 of AAPL every week"
 *   "never more than $100 a week" / "max $40 per day" / "at most $25 per trade"
 *   "stop if NVDA drops 15% in a day" / "pause NVDA if it falls 10%"
 *   "max slippage 0.5%"
 */
export function compileRules(text, symbols, { fees } = {}) {
  const src = String(text || "").slice(0, 2000);
  const known = new Set(symbols.map((s) => s.toUpperCase()));
  const notes = [];
  const schedule = [];
  const stops = [];
  const caps = {};
  const KW = String.raw`(?:buy|sell|never|max|maximum|at most|no more|not more|stop|pause|halt|don'?t|do not|slippage|limit|cap|up to)\b`;
  const clauses = src.split(new RegExp(String.raw`[\n;](?!\d)|\.(?!\d)|,\s*(?=(?:and\s+|but\s+)?${KW})|\s+(?:and|but)\s+(?=${KW})|\band then\b|\bthen\b`, "i")).map((s) => s.trim()).filter(Boolean);
  // tickers: upper case as written, or 3+ letters (so "be", "nu", "it" in a sentence are not tokens)
  const symsIn = (s) => [...new Set((s.match(/\b([A-Za-z]{1,6})\b/g) || []).filter((x) => known.has(x.toUpperCase()) && (x === x.toUpperCase() || x.length >= 3)).map((x) => x.toUpperCase()))];

  for (const c of clauses) {
    let used = false;
    // recurring buys / sells
    const rx = new RegExp(String.raw`\b(buy|sell|dca)\s+(?:in\s+)?${MONEY}\s*(?:of|worth of|in|into)?\s+([A-Za-z]{1,6})\b(.*)`, "i");
    const m = c.match(rx);
    if (m) {
      const side = m[1].toLowerCase() === "sell" ? "sell" : "buy";
      const amountUsd = money(m[2], m[3]);
      const sym = m[4].toUpperCase();
      const rest = m[5] || "";
      const ev = rest.match(/\b(?:every|each|per|a|once a)\s+(hour|day|week)\b|\b(hourly|daily|weekly)\b/i);
      const more = new RegExp(String.raw`${MONEY}\s*(?:of|worth of|in|into)?\s+([A-Za-z]{1,6})\b`, "i").exec(rest);
      if (more) notes.push(`"${c}": only the first trade was read (${side} $${amountUsd} of ${sym}); write "${m[1]} $${more[1]} of ${more[3].toUpperCase()} ..." as its own rule`);
      if (!known.has(sym)) notes.push(`"${c}": ${sym} is not a Robinhood Chain stock token this agent can trade; skipped`);
      else if (/\b(?:twice|two times|\d+\s*times)\b/i.test(rest)) notes.push(`"${c}": "twice" / "N times" per period is not supported (one trade per hour, day or week); skipped`);
      else if (!ev) notes.push(`"${c}": no repeat interval (every hour/day/week); skipped`);
      else { schedule.push({ side, symbol: sym, amountUsd, every: unitOf(ev[1] || ev[2]) }); used = true; }
      continue;
    }
    // caps
    const capRx = new RegExp(String.raw`(?:never(?:\s+spend)?\s+more\s+than|no\s+more\s+than|not\s+more\s+than|at\s+most|max(?:imum)?(?:\s+of)?|up\s+to|limit(?:\s+of)?|cap(?:\s+of)?|don'?t\s+(?:spend|trade)\s+more\s+than|do\s+not\s+(?:spend|trade)\s+more\s+than)\s*${MONEY}\s*${PER}`, "i");
    const cm = c.match(capRx);
    if (cm) {
      const u = unitOf(cm[3]);
      const key = { action: "perActionUsd", day: "perDayUsd", week: "perWeekUsd", hour: null }[u];
      if (key) { caps[key] = money(cm[1], cm[2]); used = true; } else notes.push(`"${c}": hourly caps are not supported on-chain; use per trade, day or week`);
      continue;
    }
    // stops
    const sm = c.match(/\b(?:stop|pause|halt|freeze)\b.*?\b(?:drops?|falls?|dips?|declines?|(?:is|be|are|goes) down|loses?)\s*(?:by\s+)?(?:more\s+than\s+)?(\d+(?:[.,]\d+)?)\s*%/i)
      || c.match(/\b(?:if|when)\b.*?\b(?:drops?|falls?|dips?|declines?|(?:is|be|are|goes) down|loses?)\s*(?:by\s+)?(?:more\s+than\s+)?(\d+(?:[.,]\d+)?)\s*%.*\b(?:stop|pause|halt)\b/i);
    if (sm) {
      const named = symsIn(c.replace(/\b(?:stop|pause|halt|if|when|it|in|a|day|drops?|falls?)\b/gi, " "));
      const syms = named.length ? named : schedule.map((s) => s.symbol);
      if (!syms.length) notes.push(`"${c}": no stock token named; skipped`);
      for (const s of [...new Set(syms)]) stops.push({ symbol: s, dropPct: Number(sm[1].replace(",", ".")), window: "day" });
      if (/\b(?:week|hour)\b/i.test(c)) notes.push(`"${c}": stops are checked over the last 24 h only`);
      used = true;
      continue;
    }
    const sl = c.match(/slippage\D{0,20}(\d+(?:[.,]\d+)?)\s*%/i) || c.match(/(\d+(?:[.,]\d+)?)\s*%\s*(?:max\s+)?slippage/i);
    if (sl) { caps.maxSlippageBps = Math.round(Number(sl[1].replace(",", ".")) * 100); used = true; continue; }
    if (!used) notes.push(`"${c}": not understood by the rules engine; ignored`);
  }

  // defaults the owner sees and confirms
  const perDayFrom = (s) => (s.every === "hour" ? s.amountUsd * 24 : s.amountUsd);
  const maxAmt = schedule.reduce((m, s) => Math.max(m, s.amountUsd), 0);
  if (caps.perActionUsd == null) { caps.perActionUsd = maxAmt || 25; notes.push(`per-action cap not given: set to $${caps.perActionUsd} (the largest scheduled trade)`); }
  if (caps.perDayUsd == null) {
    const d = schedule.reduce((s, x) => s + perDayFrom(x), 0) || caps.perActionUsd;
    caps.perDayUsd = Math.max(caps.perActionUsd, caps.perWeekUsd != null ? Math.min(d, caps.perWeekUsd) : d);
    notes.push(`per-day cap not given: set to $${caps.perDayUsd}`);
  }
  if (caps.perWeekUsd == null) { caps.perWeekUsd = round2(caps.perDayUsd * 7); notes.push(`per-week cap not given: set to $${caps.perWeekUsd} (7 x per day)`); }
  if (caps.maxSlippageBps == null) {
    const worst = Math.max(0, ...schedule.map((x) => fees?.[x.symbol] || 0));
    caps.maxSlippageBps = Math.max(100, worst ? minSlippageBps(worst) + 30 : 0);
    notes.push(`max slippage not given: ${caps.maxSlippageBps / 100}% (includes the pool fee)`);
  }
  if (caps.perActionUsd > caps.perDayUsd) { caps.perActionUsd = caps.perDayUsd; notes.push(`per-action cap lowered to the per-day cap $${caps.perDayUsd}`); }
  if (caps.perDayUsd > caps.perWeekUsd) { caps.perDayUsd = caps.perWeekUsd; notes.push(`per-day cap lowered to the per-week cap $${caps.perWeekUsd}`); }
  if (caps.perActionUsd > caps.perDayUsd) caps.perActionUsd = caps.perDayUsd;
  if (!schedule.length) notes.push("no recurring trade found: the agent will only hold and obey the caps");
  // a stop only matters for a token the agent trades; stop-only tokens are not added to the on-chain allow-list
  const traded = new Set(schedule.map((s) => s.symbol));
  for (const st of stops.filter((x) => !traded.has(x.symbol))) notes.push(`stop on ${st.symbol} ignored: the agent does not trade ${st.symbol}`);
  const keptStops = stops.filter((x) => traded.has(x.symbol)).filter((x, i, a) => a.findIndex((y) => y.symbol === x.symbol) === i);
  const tokens = [...traded];
  return validatePolicy({ version: 1, quote: "USDG", tokens, caps, schedule, stops: keptStops, notes }, symbols, { fees });
}

/** One-line human summary (board, CLI). */
export function summarize(p) {
  const s = p.schedule.map((x) => `${x.side} $${x.amountUsd} ${x.symbol}/${x.every}`).join(", ") || "no schedule";
  const st = p.stops.length ? `; stop ${p.stops.map((x) => `${x.symbol} -${x.dropPct}%/day`).join(", ")}` : "";
  return `${s}; caps $${p.caps.perActionUsd}/trade, $${p.caps.perDayUsd}/day, $${p.caps.perWeekUsd}/week, slippage ${p.caps.maxSlippageBps / 100}%${st}`;
}
