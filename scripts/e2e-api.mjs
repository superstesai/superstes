// End-to-end check of the /app flow through the HTTP API only (what the browser does), against a running `npm start`:
// compile rules -> owner key tree made locally (as the browser does) -> create account on the fork -> fund -> tick ->
// skip a day -> owner pause signed locally -> tick refuses -> unpause -> change caps -> withdraw -> price shock -> stop rule.
// node scripts/e2e-api.mjs [base=http://127.0.0.1:5520]
import * as w from "../lib/wots.mjs";

const BASE = process.argv[2] || "http://127.0.0.1:5520";
const results = [];
const ok = (name, cond, detail = "") => { results.push({ name, ok: !!cond, detail }); console.log(`${cond ? "PASS" : "FAIL"} ${name}${detail ? "  " + detail : ""}`); if (!cond) process.exitCode = 1; };
async function api(p, body) {
  const r = await fetch(BASE + p, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  const j = await r.json();
  if (!r.ok) throw new Error(`${p}: ${r.status} ${j.error}`);
  return j;
}

// owner key: generated and kept here, like the browser keeps it
const ownerSeed = w.randomSeed();
const ownerTree = w.buildTree(ownerSeed, 6);
let ownerLeaf = 0;
async function ownerAction(account, op, params) {
  const it = await api(`/api/fork/accounts/${account}/owner-intent`, { op, params });
  // recompute the payload hash locally (never sign what the server says blindly)
  const local = op === "setPaused" ? w.pausedHash(it.args.on)
    : op === "withdraw" ? w.withdrawHash(it.args.token, it.args.to, BigInt(it.args.amount))
    : op === "setPolicy" ? w.policyHash(it.args.policy, it.args.tokens, it.args.fees)
    : w.rotateHash(it.args.key);
  if (local !== it.payloadHash) throw new Error("payload hash mismatch: refusing to sign");
  while (it.usedOwnerLeaves.includes(ownerLeaf)) ownerLeaf++;
  const msg = w.digest({ setPaused: w.TAGS.SET_PAUSED, withdraw: w.TAGS.WITHDRAW, setPolicy: w.TAGS.SET_POLICY, rotateAgent: w.TAGS.ROTATE_AGENT }[op], 4663, account, it.ownerNonce, ownerLeaf, local);
  const sig = w.signLeaf(ownerSeed, ownerLeaf, msg);
  const r = await api(`/api/fork/accounts/${account}/owner`, { op, params, leaf: ownerLeaf, sig, path: w.authPath(ownerTree, ownerLeaf) });
  ownerLeaf++;
  return r;
}

for (let i = 0; i < 180; i++) { const h = await fetch(BASE + "/healthz").then((r) => r.json()).catch(() => ({})); if (h.fork === "ready") break; await new Promise((t) => setTimeout(t, 1000)); }
// re-runnable: move past any earlier price shock so the 24 h stop window starts clean
await api("/api/fork/warp", { days: 2 });
const c = await api("/api/compile", { text: "buy $20 of NVDA every day, never more than $50 a week, stop if NVDA drops 15% in a day" });
ok("compile", c.ok && c.policy.caps.perWeekUsd === 50, c.compiler);
const t0 = Date.now();
const created = await api("/api/fork/accounts", { owner: { root: ownerTree.root, pubSeed: ownerTree.pubSeed, height: 6 }, rules: { text: "e2e", policy: c.policy, compiler: c.compiler }, label: "e2e" });
const A = created.account.address;
ok("create account on the fork", /^0x[0-9a-fA-F]{40}$/.test(A), `${A} in ${Date.now() - t0} ms`);
await api(`/api/fork/accounts/${A}/fund`, { usd: 200 });
let s = await api(`/api/accounts/${A}`);
ok("funded 200 USDG", s.onchain.balances[0].raw === "200000000");
let d = await api(`/api/fork/accounts/${A}/tick`, {});
const trade = d.decisions.find((x) => x.kind === "trade");
ok("tick -> trade signed with a WOTS+ leaf", trade && trade.leaf === 0 && trade.authPathLen === 10 && trade.gasUsed > 0, trade ? `gas ${trade.gasUsed} tx ${trade.tx.slice(0, 12)}` : JSON.stringify(d.decisions));
d = await api(`/api/fork/accounts/${A}/tick`, {});
ok("second tick same day: nothing due", d.decisions.length === 0);
const warp = await api("/api/fork/warp", { days: 1 });
const t2 = warp.decisions.find((x) => x.account === A && x.kind === "trade");
ok("skip 1 day -> next buy with leaf 1", t2 && t2.leaf === 1, t2?.reason);
await api("/api/fork/warp", { days: 1 });
const w3 = await api("/api/fork/warp", { days: 1 });
const r3 = w3.decisions.find((x) => x.account === A);
s = await api(`/api/accounts/${A}`);
ok("week cap enforced on-chain (refused before signing) or new week", r3 && (r3.kind === "refused" ? /WeekCapExceeded/.test(r3.reason) : r3.kind === "trade"), `${r3?.kind}: ${r3?.reason}`);
const p1 = await ownerAction(A, "setPaused", { on: true });
ok("owner pause (signed locally, browser-style)", p1.ok, `owner leaf ${p1.leaf}, gas ${p1.gasUsed}`);
const w4 = await api("/api/fork/warp", { days: 7 });
const r4 = w4.decisions.find((x) => x.account === A);
ok("paused account does not trade", r4 && r4.kind === "skip" && /paused/.test(r4.reason));
await ownerAction(A, "setPaused", { on: false });
const pol = await ownerAction(A, "setPolicy", { caps: { perActionUsd: 25, perDayUsd: 25, perWeekUsd: 120 } });
s = await api(`/api/accounts/${A}`);
ok("owner set caps", pol.ok && s.onchain.policy.maxPerWeekUsd === 120);
// AUDIT-1 regressions
const kt = await api("/api/killtest");
const steal = await fetch(`${BASE}/api/fork/accounts/${kt.account}/owner`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "withdraw", params: { token: "USDG", to: "0x000000000000000000000000000000000000dEaD", amountRaw: "1" }, serverSign: true }) });
ok("demo account owner actions refused over the API (C-H1)", steal.status === 403, `HTTP ${steal.status}`);
const badAmt = await fetch(`${BASE}/api/fork/accounts/${A}/owner-intent`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "withdraw", params: { token: "USDG", to: "0x000000000000000000000000000000000000dEaD", amountRaw: "1.5" } }) });
ok("malformed amount -> 400, not 500 (C-L1)", badAmt.status === 400, `HTTP ${badAmt.status}`);
const empty = await api("/api/fork/accounts", { owner: { root: ownerTree.root, pubSeed: ownerTree.pubSeed, height: 6 }, rules: { text: "e2e unfunded", policy: c.policy, compiler: c.compiler }, label: "e2e-unfunded" });
const e1 = (await api(`/api/fork/accounts/${empty.account.address}/tick`, {})).decisions[0];
const es = await api(`/api/accounts/${empty.account.address}`);
ok("unfunded account: skipped before signing, no one-time key spent (C-C1)", e1?.kind === "skip" && /not enough USDG/.test(e1.reason) && es.onchain.agentLeavesLeft === 1024, `${e1?.kind}: ${e1?.reason}`);

const shock = await api("/api/fork/shock", { symbol: "NVDA", pct: 20 });
ok("price shock on the fork pool", shock.after < shock.before * 0.85, `${shock.before.toFixed(2)} -> ${shock.after.toFixed(2)}`);
const w5 = await api(`/api/fork/accounts/${A}/tick`, { force: true });
const r5 = w5.decisions.find((x) => x.account === A);
ok("stop rule: NVDA -20% in 24 h -> skip", r5 && r5.kind === "skip" && /stop rule/.test(r5.reason), r5?.reason);
const bal = s.onchain.balances.find((b) => b.symbol === "USDG").raw;
const wd = await ownerAction(A, "withdraw", { token: "USDG", to: "0x000000000000000000000000000000000000dEaD", amountRaw: bal });
s = await api(`/api/accounts/${A}`);
ok("owner withdraw all USDG", wd.ok && s.onchain.balances[0].raw === "0");
const board = await api("/api/agents");
ok("account on the agents board", board.agents.some((x) => x.address === A));
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed`);
