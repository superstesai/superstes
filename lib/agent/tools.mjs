// The Superstes agent's tool registry: ONE list used by the web chat (/api/chat), the web terminal (/api/term) and the
// CLI, so all three behave the same. Every tool is a thin wrapper over the site's own HTTP API (docs/API.md), reached
// through a transport { get(path), post(path, body) }. Every argument is validated here before any request, and again
// by the endpoint. Tools return { data, cards }: data goes back to the model, cards are what the user sees.
// No dependencies (the CLI ships a copy of this file).

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const err = (msg) => Object.assign(new Error(msg), { status: 400, toolArg: true });

/** Argument specs -> validator and JSON schema. */
const T = {
  address: { type: "string", description: "agent account address, 0x + 40 hex", check: (v) => ADDR.test(String(v)) || "must be an address (0x + 40 hex)" },
  text: (max) => ({ type: "string", check: (v) => (typeof v === "string" && v.trim().length > 0 && v.length <= max) || `must be text, 1..${max} characters` }),
  num: (min, max) => ({ type: "number", check: (v) => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max) || `must be a number ${min}..${max}` }),
  oneOf: (list) => ({ type: "string", enum: list, check: (v) => list.includes(v) || `must be one of ${list.join(", ")}` }),
  symbol: { type: "string", description: "stock token symbol, e.g. NVDA", check: (v, ctx) => (typeof v === "string" && ctx.symbols.includes(v.toUpperCase())) || "must be a tradable stock token symbol" },
};

export function validateArgs(tool, args, ctx) {
  if (args == null) args = {};
  if (typeof args !== "object" || Array.isArray(args)) throw err(`${tool.name}: arguments must be an object`);
  const out = {};
  for (const k of Object.keys(args)) if (!tool.args[k]) throw err(`${tool.name}: unknown argument "${k}"`);
  for (const [k, spec] of Object.entries(tool.args)) {
    let v = args[k];
    if (v == null || v === "") {
      if (spec.optional) continue;
      throw err(`${tool.name}: "${k}" is required`);
    }
    if (spec.type === "number" && typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v))) v = Number(v);
    if (k === "symbol" && typeof v === "string") v = v.toUpperCase();
    const ok = spec.check(v, ctx);
    if (ok !== true) throw err(`${tool.name}: "${k}" ${ok}`);
    out[k] = v;
  }
  return out;
}
const opt = (s, description) => ({ ...s, optional: true, ...(description ? { description } : {}) });
const req = (s, description) => ({ ...s, ...(description ? { description } : {}) });

// ------------------------------------------------------------------ card helpers
const decisionCard = (d) => d.kind === "trade"
  ? { type: "trade", account: d.account, rule: d.rule, reason: d.reason, price: d.price ?? null, notionalUsd: d.notionalUsd ?? null, leaf: d.leaf, authPathLen: d.authPathLen, gasUsed: d.gasUsed, tx: d.tx, forkTime: d.forkTime ?? null }
  : { type: "decision", account: d.account || null, kind: d.kind, reason: d.reason, forkTime: d.forkTime ?? null };
const slimDecision = ({ kind, reason, leaf, authPathLen, gasUsed, tx, price, notionalUsd, account }) => ({ kind, reason, leaf, authPathLen, gasUsed, tx, price, notionalUsd, account });
const units = (raw, dec) => { const s = BigInt(raw).toString().padStart(dec + 1, "0"); const f = s.slice(-dec).replace(/0+$/, "").slice(0, 6); return s.slice(0, -dec) + (f ? "." + f : ""); };

function balanceCard(s) {
  const o = s.onchain;
  if (!o) return { type: "note", text: `${s.address} is not on the current fork (the fork was restarted).` };
  return {
    type: "balance", account: s.address, label: s.label || "", summary: s.summary, paused: o.paused,
    balances: o.balances.map((b) => ({ symbol: b.symbol, amount: units(b.raw, b.decimals) })),
    spentTodayUsd: o.spentTodayUsd, perDayUsd: o.policy.maxPerDayUsd, spentThisWeekUsd: o.spentThisWeekUsd, perWeekUsd: o.policy.maxPerWeekUsd, perActionUsd: o.policy.maxPerActionUsd, trades: o.nonce, forkTime: o.forkTime,
  };
}
const leavesCard = (s) => s.onchain && { type: "leaves", account: s.address, left: s.onchain.agentLeavesLeft, total: s.onchain.agentLeavesTotal, ownerLeft: s.onchain.ownerLeavesLeft, ownerTotal: 1 << s.owner.height, epoch: s.onchain.agentEpoch, warning: s.onchain.leavesWarning };

// ------------------------------------------------------------------ the registry
export const TOOLS = [
  {
    name: "list_agents", description: "List the agent accounts on the fork with their rules, spend vs caps and one-time keys left.", args: {},
    async run(_, { t }) {
      const g = await t.get("/api/agents");
      const rows = g.agents.slice(0, 12).map((a) => ({ address: a.address, status: a.status, summary: a.summary, spentTodayUsd: a.spentTodayUsd, perDayUsd: a.caps?.perDayUsd ?? null, leavesLeft: a.leavesLeft, leavesTotal: a.leavesTotal, trades: a.trades }));
      return { data: { count: g.count, forkTime: g.forkTime, agents: rows }, cards: [{ type: "agents", count: g.count, forkTime: g.forkTime, rows }] };
    },
  },
  {
    name: "account_status", description: "Read one agent account: balances, policy caps, spent today/this week, paused flag, one-time keys left.", args: { address: req(T.address) },
    async run({ address }, { t }) {
      const s = await t.get("/api/accounts/" + address);
      const cards = [balanceCard(s), leavesCard(s)].filter(Boolean);
      return { data: { address: s.address, summary: s.summary, rules: s.rules?.text, compiler: s.rules?.compiler, owner: s.owner?.custody, onchain: s.onchain && { ...s.onchain, balances: cards[0].balances } }, cards };
    },
  },
  {
    name: "leaves_left", description: "One-time WOTS+ keys left on an account (agent and owner key trees).", args: { address: req(T.address) },
    async run({ address }, { t }) {
      const s = await t.get("/api/accounts/" + address);
      const c = leavesCard(s);
      if (!c) return { data: { address, onFork: false }, cards: [{ type: "note", text: "This account is not on the current fork." }] };
      return { data: c, cards: [c] };
    },
  },
  {
    name: "compile_rules", description: "Compile the user's plain-word trading rules into the strict policy JSON the contract enforces. Creates nothing; the owner confirms the policy on their own device.", args: { text: req(T.text(2000), "the rules in plain words") },
    async run({ text }, { t }) {
      const r = await t.post("/api/compile", { text });
      const card = { type: "policy", rulesText: text, ok: r.ok, compiler: r.compiler, llmError: r.llmError || null, errors: r.errors || [], policy: r.policy, notes: r.policy?.notes || [] };
      return { data: { ok: r.ok, compiler: r.compiler, errors: r.errors, policy: r.policy }, cards: [card] };
    },
  },
  {
    name: "fund_on_fork", description: "Fork faucet: write USDG into an account's fork balance (1..5000). Nothing is bought.", args: { address: req(T.address), usd: req(T.num(1, 5000), "amount in USDG") },
    async run({ address, usd }, { t }) {
      const r = await t.post(`/api/fork/accounts/${address}/fund`, { usd });
      return { data: { address, added: usd, balanceUsdg: r.balanceUsdg }, cards: [{ type: "kv", title: "Fork faucet", rows: [["account", address], ["added", `${usd} USDG`], ["USDG balance", String(r.balanceUsdg)]] }] };
    },
  },
  {
    name: "run_tick", description: "Run every due rule of an account now: price from the fork pool, stop rules, on-chain policy check, WOTS+ signature with the next unused leaf, relayer submit.", args: { address: req(T.address), force: opt({ type: "boolean", check: (v) => typeof v === "boolean" || "must be true or false" }, "run every rule even if not due") },
    async run({ address, force }, { t }) {
      const r = await t.post(`/api/fork/accounts/${address}/tick`, { force: !!force });
      const cards = r.decisions.length ? r.decisions.map(decisionCard) : [{ type: "note", text: "Nothing due right now: each rule runs once per period. Skip a day to move the fork clock." }];
      return { data: { decisions: r.decisions.map(slimDecision) }, cards };
    },
  },
  {
    name: "skip_day", description: "Move the fork clock forward (default 1 day, max 7) and tick every agent account.", args: { days: opt(T.num(0.01, 7), "days to skip, default 1") },
    async run({ days = 1 }, { t, account }) {
      const r = await t.post("/api/fork/warp", { days });
      const mine = account ? r.decisions.filter((d) => String(d.account).toLowerCase() === account.toLowerCase()) : r.decisions;
      const cards = [{ type: "kv", title: "Fork clock", rows: [["skipped", `${days} day${days === 1 ? "" : "s"}`], ["fork time", new Date(r.forkTime * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC"], ["decisions (all agents)", String(r.decisions.length)]] }, ...mine.slice(0, 6).map(decisionCard)];
      return { data: { forkTime: r.forkTime, decisions: mine.slice(0, 12).map(slimDecision), allAgents: r.decisions.length }, cards };
    },
  },
  {
    name: "price_shock", description: "Real swap into a token's fork pool by a fork-only account, moving its price down pct (1..50). Use it to test stop rules.", args: { symbol: req(T.symbol), pct: req(T.num(1, 50), "percent to move the price down") },
    async run({ symbol, pct }, { t }) {
      const r = await t.post("/api/fork/shock", { symbol, pct });
      return { data: r, cards: [{ type: "kv", title: `Price shock · ${r.symbol}`, rows: [["before", `$${Number(r.before).toFixed(2)}`], ["after", `$${Number(r.after).toFixed(2)}`], ["moved by", "a real swap into the fork pool"]] }] };
    },
  },
  {
    name: "killtest_attempt", description: "Attack the public kill-test account on the fork: drain (3 txs signed with its public ECDSA key), reuse (replay a real signature), random (forged signature).", args: { mode: req(T.oneOf(["drain", "reuse", "random"])) },
    async run({ mode }, { t }) {
      const r = mode === "drain" ? await t.post("/api/killtest/drain", {}) : await t.post("/api/killtest/forged", { mode });
      const attempts = (r.attempts || [r.attempt]).map(({ label, status, reason, tx, gasUsed }) => ({ label, status, reason, tx, gasUsed }));
      const k = await t.get("/api/killtest");
      const card = { type: "killtest", mode, attempts, counts: k.counts, account: k.account, balanceAfterUsdg: r.balanceAfterUsdg ?? null };
      return { data: { attempts, counts: k.counts, balanceAfterUsdg: r.balanceAfterUsdg ?? null }, cards: [card] };
    },
  },
  {
    name: "killtest_status", description: "The public kill-test account: its address, rules and all-time attempt counts read from fork receipts.", args: {},
    async run(_, { t }) {
      const k = await t.get("/api/killtest");
      if (!k.account) return { data: { ready: false }, cards: [{ type: "note", text: "The kill-test account is not ready on the fork yet." }] };
      return { data: { account: k.account, rules: k.rules, counts: k.counts, relayer: k.relayer.address }, cards: [{ type: "killtest", mode: "status", attempts: (k.recent || []).slice(0, 4).map(({ label, status, reason, tx }) => ({ label, status, reason, tx })), counts: k.counts, account: k.account }] };
    },
  },
  {
    name: "exposure_stats", description: "Q-Day exposure on Robinhood Chain mainnet: the share of sampled stock-token value held by accounts whose ECDSA public key is already on chain (aggregates only).", args: {},
    async run(_, { t }) {
      const e = await t.get("/api/exposure");
      if (e.pending) return { data: { pending: true }, cards: [{ type: "note", text: "No exposure measurement yet; the first run takes a few minutes after the site starts." }] };
      const x = e.totals;
      return { data: { measuredAt: e.measuredAt, block: e.head, ...x }, cards: [{ type: "exposure", sharePct: x.exposedSharePct, exposedValueUsd: x.exposedValueUsd, sampleValueUsd: x.sampleValueUsd, exposed: x.exposed, eoa: x.eoa, sampled: x.sampled, tokens: x.tokens, measuredAt: e.measuredAt, block: e.head }] };
    },
  },
  {
    name: "docs_search", description: "Search the Superstes docs (API, gas, limits, how WOTS+ works, the manifesto) and return the best matching passages.", args: { query: req(T.text(200)) },
    async run({ query }, { t }) {
      const r = await t.get("/api/docs/search?q=" + encodeURIComponent(query));
      return { data: { hits: r.hits.map(({ title, text }) => ({ title, text })) }, cards: [{ type: "docs", query, hits: r.hits.slice(0, 3) }] };
    },
  },
  {
    name: "site_status", description: "Health of every data source behind the site: mainnet RPC, read-only proxy, the anvil fork, prices, exposure sample, tick loop, rule compiler, journal hash chain.", args: {},
    async run(_, { t }) {
      const s = await t.get("/api/status");
      const rows = s.sources.map((x) => [x.name, x.ok ? "ok" : "fail", x.error ? String(x.error).slice(0, 60) : x.lastUpdate ? new Date((x.lastUpdate < 1e12 ? x.lastUpdate * 1000 : x.lastUpdate)).toISOString().slice(11, 16) + " UTC" : ""]);
      return { data: { sources: s.sources.map(({ name, ok, error }) => ({ name, ok, error })) }, cards: [{ type: "table", title: "Status", head: ["source", "state", "detail"], rows, badges: 1 }] };
    },
  },
  {
    name: "verify_evidence", description: "Evidence that the code does what it says: forge test results, the fork deployment, recent trades with tx, gas, leaf and auth path length, journal hash chain.", args: {},
    async run(_, { t }) {
      const v = await t.get("/api/verify");
      const line = (txt, rx) => (String(txt || "").match(rx) || [""])[0].trim();
      const rows = [
        ["forge unit", line(v.forgeUnit, /.*tests? passed.*|Suite result.*$/im) || (v.forgeUnit ? "recorded" : "not recorded")],
        ["forge fork", line(v.forgeFork, /.*tests? passed.*|Suite result.*$/im) || (v.forgeFork ? "recorded" : "not recorded")],
        ["factory (fork)", v.deploy?.factory || "not deployed"],
        ["trades with evidence", String(v.trades.length)],
        ["journal hash chain", v.journal?.ok ? `ok (${v.journal.lines} entries)` : "broken"],
      ];
      return { data: { rows, trades: v.trades.slice(0, 5) }, cards: [{ type: "kv", title: "Verify", rows }, ...v.trades.slice(0, 2).map((x) => ({ type: "trade", account: x.account, rule: x.rule, reason: "verified trade on the fork", leaf: x.leaf, authPathLen: x.authPathLen, gasUsed: x.gasUsed, tx: x.tx, forkTime: x.forkTime }))] };
    },
  },
  {
    name: "list_skills", description: "List the agent's skill playbooks.", args: {},
    async run(_, { t }) {
      const r = await t.get("/api/agent/skills");
      return { data: r, cards: [{ type: "table", title: "Skills", head: ["skill", "what it does"], rows: r.skills.map((s) => [s.name, s.summary]) }] };
    },
  },
  {
    name: "read_skill", description: "Read one skill playbook to follow it step by step.", args: { name: req(T.oneOf(["dca-setup", "rebalance", "pause-and-withdraw", "rotate-keys", "kill-test"])) },
    async run({ name }, { t }) {
      const r = await t.get("/api/agent/skills/" + name);
      return { data: r, cards: [{ type: "skill", name: r.name, body: r.body }] };
    },
  },
];
export const TOOL = Object.fromEntries(TOOLS.map((x) => [x.name, x]));

/** JSON schema of a tool's arguments, for the LLM. */
export function inputSchema(tool) {
  const properties = {};
  for (const [k, s] of Object.entries(tool.args)) properties[k] = { type: s.type, ...(s.enum ? { enum: s.enum } : {}), ...(s.description ? { description: s.description } : {}) };
  return { type: "object", properties, required: Object.entries(tool.args).filter(([, s]) => !s.optional).map(([k]) => k), additionalProperties: false };
}

/** Validate and run one tool. Never throws: an error becomes { error, cards: [error card] }. */
export async function runTool(name, args, ctx) {
  const tool = TOOL[name];
  if (!tool) return { error: `unknown tool ${name}`, cards: [{ type: "error", message: `unknown tool ${name}` }] };
  try {
    const clean = validateArgs(tool, args, ctx);
    return await tool.run(clean, ctx);
  } catch (e) {
    const message = String(e.message || e).slice(0, 300);
    return { error: message, cards: [{ type: "error", tool: name, message }] };
  }
}

/** HTTP transport for the CLI (and for the server calling itself). */
export function httpTransport(base, headers = {}) {
  const go = async (p, init) => {
    let r;
    try { r = await fetch(base + p, init); } catch (e) { throw new Error(`cannot reach ${base} (${e.cause?.code || e.message})`); }
    const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  };
  return {
    get: (p) => go(p, { headers: { accept: "application/json", ...headers } }),
    post: (p, body) => go(p, { method: "POST", headers: { "content-type": "application/json", origin: base, ...headers }, body: JSON.stringify(body ?? {}) }),
  };
}
