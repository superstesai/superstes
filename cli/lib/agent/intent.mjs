// "rules engine (no LLM)": a deterministic intent router. Plain messages -> the same tools the LLM would call, and a
// templated reply whose every number comes from the tool result. Used when no LLM key is configured, and as the
// fallback when the LLM call fails. No dependencies.

const ADDR_RX = /0x[0-9a-fA-F]{40}/;
const money = (s) => { const m = String(s).match(/\$\s?(\d+(?:[.,]\d+)?)|(\d+(?:[.,]\d+)?)\s*(?:usdg|usd|dollars?)\b/i); return m ? Number((m[1] || m[2]).replace(",", ".")) : null; };
const fmtUsd = (v) => (v == null ? "-" : "$" + Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 }));
const has = (s, rx) => rx.test(s);

/**
 * Route one message. ctx = { account, symbols }. Returns { calls: [{ tool, args }], server?, reply(results) } or
 * { calls: [], reply } for a pure answer.
 */
export function route(text, { account = null, symbols = [] } = {}) {
  const s = String(text || "").trim();
  const lo = s.toLowerCase();
  const addr = (s.match(ADDR_RX) || [])[0] || null;
  const target = addr || account;
  const sym = (s.match(/\b[A-Z]{2,6}\b/g) || []).find((x) => symbols.includes(x)) || null;
  const pct = (s.match(/(\d+(?:[.,]\d+)?)\s*%/) || [])[1];

  // schedule: "every day at 14:00 (UTC) run my rules"
  const at = s.match(/\bevery\s+day\s+at\s+([01]?\d|2[0-3])[:.]([0-5]\d)\b/i);
  if (at && !/\b(buy|sell)\b/i.test(s)) {
    if (!target) return say("I need an agent to schedule. Compile rules and press Confirm policy first, then ask again.");
    const hhmm = `${at[1].padStart(2, "0")}:${at[2]}`;
    const action = /skip|warp/i.test(s) ? "skip-day" : "tick";
    return { calls: [], server: { name: "schedule", args: { account: target, at: hhmm, action } }, reply: (r) => r.server?.error ? `Not scheduled: ${r.server.error}` : `Scheduled: every day at ${hhmm} UTC the server runs ${action === "tick" ? "your rules (a tick)" : "a one-day skip"} on the fork. Job ${r.server.job.id}; /jobs lists it.` };
  }

  // rules in plain words -> policy card
  if (has(lo, /\b(buy|sell|dca)\b/) && (money(s) != null || /\d/.test(s)) && !has(lo, /\bhow\b|\bwhat\b|\?$/)) {
    return { calls: [{ tool: "compile_rules", args: { text: s.slice(0, 2000) } }], reply: ([r]) => {
      if (r.error) return `I could not compile that: ${r.error}`;
      const p = r.data.policy;
      if (!r.data.ok) return `Read with the ${r.data.compiler}. It cannot be used yet: ${r.data.errors.slice(0, 2).join("; ")}.`;
      return `Compiled by the ${r.data.compiler}. The contract will enforce ${fmtUsd(p.caps.perActionUsd)} per trade, ${fmtUsd(p.caps.perDayUsd)} per UTC day and ${fmtUsd(p.caps.perWeekUsd)} per week. Read it, then press Confirm policy: your owner key is made on this device.`;
    } };
  }

  // a question about the kill test reads it; it does not attack
  if (has(lo, /\b(kill ?test|attacks?|attempts?|drain)\b/) && has(lo, /\b(how many|how often|count|status|stats|so far|ever)\b|\?$/) && !has(lo, /^(try|go|now|please)\b|\b(try to|attack it|drain it now)\b/)) {
    return { calls: [{ tool: "killtest_status", args: {} }], reply: ([r]) => r.error || !r.data.counts ? "The kill-test account is not ready on the fork yet." : `All time on this fork: ${r.data.counts.attempts} attempts, ${r.data.counts.reverted} reverted, ${r.data.counts.succeeded} succeeded. Its ECDSA key is public on purpose; the WOTS+ check is what holds.` };
  }
  // attacks
  if (has(lo, /\b(drain|attack|hack|steal|rob|kill ?test|break it|exploit)\b/)) {
    const mode = has(lo, /\b(replay|reuse|reused)\b/) ? "reuse" : has(lo, /\b(forge|forged|random|fake)\b/) ? "random" : "drain";
    return { calls: [{ tool: "killtest_attempt", args: { mode } }], reply: ([r]) => {
      if (r.error) return `The attack did not run: ${r.error}`;
      const c = r.data.counts, a = r.data.attempts;
      const rev = a.filter((x) => x.status === "reverted").length;
      const why = [...new Set(a.map((x) => x.reason).filter(Boolean))].join(", ");
      return `${a.length} real transaction${a.length > 1 ? "s" : ""} on the fork, ${rev} reverted${why ? ` (${why})` : ""}. All time: ${c.attempts} attempts, ${c.reverted} reverted, ${c.succeeded} succeeded.`;
    } };
  }

  // Q-Day
  if (has(lo, /\bq-?day\b|quantum|shor|ecdsa/)) {
    return { calls: [{ tool: "exposure_stats", args: {} }, { tool: "docs_search", args: { query: "Q-Day ECDSA public key quantum" } }], reply: ([e]) => {
      const d = e.data;
      const head = "On Q-Day a quantum computer derives an ECDSA private key from its public key. Every wallet whose public key is already on chain can be emptied, and so can every agent that signs with ECDSA.";
      if (e.error || d?.pending) return head + " I have no live exposure measurement right now.";
      return `${head} Right now ${d.exposedSharePct}% of the sampled stock-token value on Robinhood Chain (${fmtUsd(d.exposedValueUsd)} of ${fmtUsd(d.sampleValueUsd)}) sits in accounts whose key is already exposed. I sign with one-time WOTS+ hash keys instead.`;
    } };
  }

  if (has(lo, /\b(skip|next|fast.?forward|advance|warp)\b.*\b(day|days|tomorrow)\b|\btomorrow\b/)) {
    const n = Number((lo.match(/(\d+(?:\.\d+)?)\s*days?/) || [])[1] || 1);
    const days = n > 0 && n <= 7 ? n : 1;
    return { calls: [{ tool: "skip_day", args: { days } }], reply: ([r]) => r.error ? `Could not move the clock: ${r.error}` : `Fork clock moved ${days} day${days === 1 ? "" : "s"}. ${r.data.decisions.length ? `${r.data.decisions.length} decision${r.data.decisions.length > 1 ? "s" : ""} for ${account ? "your agent" : "the agents"}: ${r.data.decisions.map((d) => d.kind).join(", ")}.` : "No decision for your agent this time."}` };
  }

  if (has(lo, /\b(fund|faucet|deposit|top ?up|add (some )?usdg)\b/)) {
    if (!target) return say("Which account? Confirm a policy first, or paste an address.");
    const usd = Math.min(5000, Math.max(1, money(s) ?? (Number((s.match(/\b(\d{1,4})\b/) || [])[1]) || 200)));
    return { calls: [{ tool: "fund_on_fork", args: { address: target, usd } }], reply: ([r]) => r.error ? `Not funded: ${r.error}` : `Fork faucet: +${usd} USDG. Balance now ${r.data.balanceUsdg} USDG. Nothing was bought; it is fork state.` };
  }

  if (has(lo, /\b(drop|crash|shock|dump)\b/) && sym && pct) {
    return { calls: [{ tool: "price_shock", args: { symbol: sym, pct: Math.min(50, Math.max(1, Number(pct.replace(",", ".")))) } }], reply: ([r]) => r.error ? `No shock: ${r.error}` : `${sym} on the fork pool: ${fmtUsd(r.data.before)} -> ${fmtUsd(r.data.after)}, moved by a real swap. A stop rule on ${sym} will now refuse to trade.` };
  }

  if (has(lo, /\b(tick|run (my )?rules|trade now|execute|run it|run now)\b/)) {
    if (!target) return say("No agent yet. Compile rules and press Confirm policy, then I can run them.");
    return { calls: [{ tool: "run_tick", args: { address: target } }], reply: ([r]) => {
      if (r.error) return `Tick failed: ${r.error}`;
      const ds = r.data.decisions;
      if (!ds.length) return "Nothing was due: each rule runs once per period. Skip a day to move the fork clock.";
      const t = ds.find((d) => d.kind === "trade");
      return t ? `Signed and sent: leaf ${t.leaf}, auth path ${t.authPathLen} hashes, ${Number(t.gasUsed).toLocaleString("en-US")} gas.` : `No trade: ${ds[0].reason}`;
    } };
  }

  if (has(lo, /\b(leaves|keys left|one-?time keys|key tree)\b/) && target) {
    return { calls: [{ tool: "leaves_left", args: { address: target } }], reply: ([r]) => r.error ? `Could not read the keys: ${r.error}` : `${r.data.left} of ${r.data.total} agent one-time keys left, ${r.data.ownerLeft} of ${r.data.ownerTotal} owner keys.` };
  }

  if (has(lo, /\b(show|see|check|open|how is|status of)\b.*\b(my )?(agent|account|wallet|balance)\b|\bmy (agent|account|balance)\b/) || (addr && !has(lo, /\b(fund|tick)\b/))) {
    if (!target) return { calls: [{ tool: "list_agents", args: {} }], reply: ([r]) => r.error ? `Could not read the board: ${r.error}` : `You have no agent in this conversation yet. ${r.data.count} agent account${r.data.count === 1 ? "" : "s"} on the fork right now; write rules to make yours.` };
    return { calls: [{ tool: "account_status", args: { address: target } }], reply: ([r]) => {
      if (r.error) return `Could not read it: ${r.error}`;
      const o = r.data.onchain;
      if (!o) return "That account is not on the current fork.";
      return `${o.paused ? "Paused" : "Active"}. Spent ${fmtUsd(o.spentTodayUsd)} of ${fmtUsd(o.policy.maxPerDayUsd)} today, ${fmtUsd(o.spentThisWeekUsd)} of ${fmtUsd(o.policy.maxPerWeekUsd)} this week. ${o.agentLeavesLeft} of ${o.agentLeavesTotal} one-time keys left.`;
    } };
  }

  if (has(lo, /\b(agents|board|accounts|who is trading)\b/)) return { calls: [{ tool: "list_agents", args: {} }], reply: ([r]) => r.error ? `Could not read the board: ${r.error}` : `${r.data.count} agent account${r.data.count === 1 ? "" : "s"} on the fork.` };
  if (has(lo, /\b(exposure|exposed)\b/)) return { calls: [{ tool: "exposure_stats", args: {} }], reply: ([r]) => r.error || r.data.pending ? "No measurement yet." : `${r.data.exposedSharePct}% of sampled stock-token value is exposed (${r.data.sampled} holders sampled).` };
  if (has(lo, /\b(status|health|uptime)\b/)) return { calls: [{ tool: "site_status", args: {} }], reply: ([r]) => r.error ? r.error : `${r.data.sources.filter((x) => x.ok).length} of ${r.data.sources.length} sources ok.` };
  if (has(lo, /\b(verify|proof|evidence|tests?)\b/)) return { calls: [{ tool: "verify_evidence", args: {} }], reply: () => "The evidence, as recorded on this machine:" };
  if (has(lo, /\b(skills?|playbooks?)\b/)) return { calls: [{ tool: "list_skills", args: {} }], reply: () => "Playbooks I follow. Open one with /skills <name>." };
  if (has(lo, /\b(pause|withdraw|send|rotate|transfer)\b/)) {
    return { calls: [{ tool: "read_skill", args: { name: has(lo, /rotate/) ? "rotate-keys" : "pause-and-withdraw" } }], reply: () => "That is an owner action: it is signed with your owner WOTS+ key on your device, not by me. Open the wallet (/wallet) or Manual mode to sign it." };
  }
  if (has(lo, /^(hi|hello|hey|gm|yo)\b|who are you|what are you|what is (this|superstes)/)) {
    return say("Superstes: an agent account that trades Robinhood Chain stock tokens on your rules, and signs every move with a one-time hash-based key a quantum computer cannot forge. Try: \"Buy $20 of NVDA every day, max $100 a week\".");
  }
  if (has(lo, /^(help|\?)$|what can you do/)) return say("I compile rules into an on-chain policy, run them on the fork (tick, skip a day), show your account and one-time keys, and let you attack the public demo account. Type /help for every command.");
  // anything else: search the docs and answer with the passage
  return { calls: [{ tool: "docs_search", args: { query: s.slice(0, 200) } }], reply: ([r]) => (r.error || !r.data.hits.length ? "I am the rules engine (no LLM) and did not understand that. Try one of the suggestions, or /help." : `From the docs, "${r.data.hits[0].title}":`) };
}
const say = (text) => ({ calls: [], reply: () => text });
