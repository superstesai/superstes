// Command parsing shared by the web chat, the web terminal and the CLI: slash commands (/help, /fund 100 ...) and the
// terminal command set (help, agents, fund <addr> <usdg> ...). Strict: a fixed whitelist, typed arguments, no eval.
// A parsed command is one of: { tool, args } (run through the tool registry), { local } (handled by the client:
// clear, new, create, memory, model, wallet, help), { server } (jobs, schedule) or { error }. No dependencies.

const ADDR = /^0x[0-9a-fA-F]{40}$/;

/** Split a line into words; "double" or 'single' quotes keep spaces. Max 400 chars, max 12 words. */
export function tokenize(line) {
  const s = String(line ?? "");
  if (s.length > 400) return { error: "line too long (max 400 characters)" };
  const out = [];
  const rx = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = rx.exec(s))) out.push(m[1] ?? m[2] ?? m[3]);
  if (out.length > 12) return { error: "too many words (max 12)" };
  return { words: out };
}

// ------------------------------------------------------------------ terminal (and CLI) commands
// args: <x> required, [x] optional. complete: values offered on Tab for that position.
export const TERM_SPEC = [
  { name: "help", args: "", desc: "this table" },
  { name: "exposure", args: "", desc: "Q-Day exposure on mainnet (aggregates)" },
  { name: "agents", args: "", desc: "agent accounts on the fork" },
  { name: "agent", args: "<addr>", desc: "one account: balances, caps, keys" },
  { name: "compile", args: '"<rules>"', desc: "plain words -> on-chain policy" },
  { name: "create", args: "", desc: "make an account from the last compile (owner key made here)" },
  { name: "fund", args: "<addr> <usdg>", desc: "fork faucet, 1..5000 USDG" },
  { name: "tick", args: "<addr>", desc: "run every due rule now (signs with WOTS+)" },
  { name: "skip-day", args: "[days]", desc: "move the fork clock, tick every agent" },
  { name: "shock", args: "<TOKEN> <pct>", desc: "real swap moves a fork pool price down" },
  { name: "killtest", args: "[drain|reuse|random]", desc: "attack the public kill-test account", complete: [["drain", "reuse", "random"]] },
  { name: "leaves", args: "<addr>", desc: "one-time keys left" },
  { name: "verify", args: "", desc: "test results, deployment, signed trades" },
  { name: "status", args: "", desc: "every data source, ok or failing" },
  { name: "version", args: "", desc: "versions and network" },
  { name: "clear", args: "", desc: "clear the screen" },
];
export const TERM_NAMES = TERM_SPEC.map((c) => c.name);

const fail = (error) => ({ error });
const needAddr = (cmd, a) => (ADDR.test(a || "") ? null : fail(`${cmd}: give an account address (0x + 40 hex). Try: agents`));
const numArg = (cmd, v, min, max, what) => { const n = Number(v); return Number.isFinite(n) && n >= min && n <= max ? n : fail(`${cmd}: ${what} must be a number ${min}..${max}`); };

/** Parse one terminal line. symbols: tradable stock symbols. */
export function parseTerm(line, { symbols = [] } = {}) {
  const t = tokenize(line);
  if (t.error) return fail(t.error);
  const [cmd0, ...a] = t.words;
  if (!cmd0) return { local: "noop" };
  const cmd = cmd0.toLowerCase();
  const extra = (n) => (a.length > n ? fail(`${cmd}: too many arguments. Usage: ${cmd} ${TERM_SPEC.find((x) => x.name === cmd).args}`.trim()) : null);
  switch (cmd) {
    case "help": case "version": case "clear": case "create": return extra(0) || { local: cmd };
    case "exposure": return extra(0) || { tool: "exposure_stats", args: {} };
    case "agents": return extra(0) || { tool: "list_agents", args: {} };
    case "verify": return extra(0) || { tool: "verify_evidence", args: {} };
    case "status": return extra(0) || { tool: "site_status", args: {} };
    case "agent": return extra(1) || needAddr(cmd, a[0]) || { tool: "account_status", args: { address: a[0] } };
    case "leaves": return extra(1) || needAddr(cmd, a[0]) || { tool: "leaves_left", args: { address: a[0] } };
    case "tick": return extra(1) || needAddr(cmd, a[0]) || { tool: "run_tick", args: { address: a[0] } };
    case "compile": {
      const text = a.join(" ").trim();
      return text ? { tool: "compile_rules", args: { text } } : fail('compile: give the rules in quotes, e.g. compile "buy $20 of NVDA every day, never more than $100 a week"');
    }
    case "fund": {
      const e = extra(2) || needAddr(cmd, a[0]);
      if (e) return e;
      const n = numArg(cmd, a[1], 1, 5000, "usdg");
      return n.error ? n : { tool: "fund_on_fork", args: { address: a[0], usd: n } };
    }
    case "skip-day": {
      const e = extra(1);
      if (e) return e;
      const n = a[0] == null ? 1 : numArg(cmd, a[0], 0.01, 7, "days");
      return n.error ? n : { tool: "skip_day", args: { days: n } };
    }
    case "shock": {
      const e = extra(2);
      if (e) return e;
      const sym = String(a[0] || "").toUpperCase();
      if (!symbols.includes(sym)) return fail(`shock: TOKEN must be a stock token symbol (${symbols.slice(0, 6).join(", ")}…)`);
      const n = numArg(cmd, a[1], 1, 50, "pct");
      return n.error ? n : { tool: "price_shock", args: { symbol: sym, pct: n } };
    }
    case "killtest": {
      const e = extra(1);
      if (e) return e;
      const mode = (a[0] || "drain").toLowerCase();
      return ["drain", "reuse", "random"].includes(mode) ? { tool: "killtest_attempt", args: { mode } } : fail("killtest: mode is drain, reuse or random");
    }
    default: return fail(`unknown command "${cmd0.slice(0, 40)}", type help`);
  }
}

/** The same line as a CLI command. */
export function cliLine(line) {
  const t = tokenize(line);
  if (t.error || !t.words.length) return "";
  const [c, ...a] = t.words;
  const q = (w) => (/[\s"'$]/.test(w) ? `"${w.replace(/"/g, '\\"')}"` : w);
  const cmd = c.toLowerCase();
  if (cmd === "killtest") return `npx superstes killtest --fork${a[0] && a[0] !== "drain" ? " --mode " + a[0] : ""}`;
  if (cmd === "create") return "npx superstes run --fork";
  if (cmd === "clear") return "";
  return ["npx superstes", cmd, ...a.map(q)].join(" ");
}

/** Tab completion: commands for the first word, listed values / known addresses / symbols after it. */
export function complete(line, { addresses = [], symbols = [] } = {}) {
  const parts = String(line).split(/\s+/);
  const last = parts[parts.length - 1] || "";
  if (parts.length === 1) return TERM_NAMES.filter((n) => n.startsWith(last.toLowerCase()));
  const spec = TERM_SPEC.find((x) => x.name === parts[0].toLowerCase());
  if (!spec) return [];
  const pos = parts.length - 2;
  const want = (spec.args.match(/<[^>]+>|\[[^\]]+\]|"[^"]+"/g) || [])[pos] || "";
  const pool = spec.complete?.[pos] || (/addr/.test(want) ? addresses : /TOKEN/.test(want) ? symbols : []);
  return pool.filter((v) => v.toLowerCase().startsWith(last.toLowerCase()));
}

// ------------------------------------------------------------------ slash commands (chat, CLI chat)
export const SLASH_SPEC = [
  { name: "/help", args: "", desc: "every command" },
  { name: "/new", args: "", desc: "start a new conversation" },
  { name: "/agents", args: "", desc: "agent accounts on the fork" },
  { name: "/agent", args: "[addr]", desc: "your agent (or any account)" },
  { name: "/policy", args: '"<rules>"', desc: "compile rules into a policy card" },
  { name: "/fund", args: "[usdg]", desc: "fork faucet for your agent (default 200)" },
  { name: "/tick", args: "", desc: "run your agent's due rules now" },
  { name: "/skip-day", args: "[days]", desc: "move the fork clock and tick" },
  { name: "/killtest", args: "[drain|reuse|random]", desc: "attack the public demo account" },
  { name: "/leaves", args: "[addr]", desc: "one-time keys left" },
  { name: "/memory", args: "[add <note>|forget <n>|clear]", desc: "notes the agent keeps for you" },
  { name: "/skills", args: "[name]", desc: "playbooks the agent follows" },
  { name: "/schedule", args: "<HH:MM> [tick|skip-day]", desc: "every day at HH:MM UTC, fork only" },
  { name: "/jobs", args: "[cancel <id>]", desc: "your schedules" },
  { name: "/wallet", args: "", desc: "the post-quantum wallet" },
  { name: "/model", args: "", desc: "which brain answers" },
  { name: "/status", args: "", desc: "every data source" },
  { name: "/clear", args: "", desc: "clear the screen" },
];
export const SLASH_NAMES = SLASH_SPEC.map((c) => c.name);
export const slashComplete = (prefix) => SLASH_NAMES.filter((n) => n.startsWith(String(prefix).toLowerCase()));

/** Parse a slash command. account: the user's active agent address (or null). */
export function parseSlash(line, { account = null } = {}) {
  const t = tokenize(line);
  if (t.error) return fail(t.error);
  const [c0, ...a] = t.words;
  const c = String(c0 || "").toLowerCase();
  const mine = (cmd, v) => { const x = v || account; return x && ADDR.test(x) ? x : null; };
  const noAgent = (cmd) => fail(`${cmd}: no agent yet in this conversation. Compile rules and press Confirm policy, or give an address.`);
  switch (c) {
    case "/help": case "/new": case "/clear": case "/model": case "/wallet": return { local: c.slice(1) };
    case "/agents": return { tool: "list_agents", args: {} };
    case "/status": return { tool: "site_status", args: {} };
    case "/agent": { const x = mine(c, a[0]); return x ? { tool: "account_status", args: { address: x } } : a[0] ? fail("/agent: not an address") : noAgent(c); }
    case "/leaves": { const x = mine(c, a[0]); return x ? { tool: "leaves_left", args: { address: x } } : noAgent(c); }
    case "/tick": { const x = mine(c); return x ? { tool: "run_tick", args: { address: x } } : noAgent(c); }
    case "/fund": {
      const x = mine(c);
      if (!x) return noAgent(c);
      const n = a[0] == null ? 200 : Number(a[0]);
      return n >= 1 && n <= 5000 ? { tool: "fund_on_fork", args: { address: x, usd: n } } : fail("/fund: amount 1..5000 USDG");
    }
    case "/skip-day": { const n = a[0] == null ? 1 : Number(a[0]); return n > 0 && n <= 7 ? { tool: "skip_day", args: { days: n } } : fail("/skip-day: days 0..7"); }
    case "/killtest": { const m = (a[0] || "drain").toLowerCase(); return ["drain", "reuse", "random"].includes(m) ? { tool: "killtest_attempt", args: { mode: m } } : fail("/killtest: drain, reuse or random"); }
    case "/policy": { const text = a.join(" ").trim(); return text ? { tool: "compile_rules", args: { text } } : fail('/policy: write the rules after it, e.g. /policy buy $20 of NVDA every day, max $100 a week'); }
    case "/skills": return a[0] ? { tool: "read_skill", args: { name: a[0].toLowerCase() } } : { tool: "list_skills", args: {} };
    case "/memory": {
      const sub = (a[0] || "list").toLowerCase();
      if (sub === "list" || sub === "clear") return { local: "memory", op: sub };
      if (sub === "add") { const note = a.slice(1).join(" ").trim(); return note && note.length <= 200 ? { local: "memory", op: "add", note } : fail("/memory add <note> (1..200 characters)"); }
      if (sub === "forget") { const n = Number(a[1]); return Number.isInteger(n) && n >= 1 ? { local: "memory", op: "forget", index: n - 1 } : fail("/memory forget <number>"); }
      return fail("/memory: list, add <note>, forget <n> or clear");
    }
    case "/schedule": {
      const x = mine(c);
      if (!x) return noAgent(c);
      const at = String(a[0] || "");
      const action = (a[1] || "tick").toLowerCase();
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) return fail("/schedule HH:MM [tick|skip-day], e.g. /schedule 14:00 tick (every day, UTC, fork only)");
      if (!["tick", "skip-day"].includes(action)) return fail("/schedule: action is tick or skip-day");
      return { server: "schedule", args: { account: x, at, action } };
    }
    case "/jobs": {
      if ((a[0] || "").toLowerCase() === "cancel") return /^[a-f0-9]{8}$/.test(a[1] || "") ? { server: "cancel", args: { id: a[1] } } : fail("/jobs cancel <id>");
      return { server: "jobs", args: { account: account || null } };
    }
    default: return fail(`unknown command ${c.slice(0, 30)}. Type /help`);
  }
}
