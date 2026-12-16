// /app: rules -> compiled policy -> owner key made HERE (browser) -> account on the fork -> fund, tick, skip a day ->
// owner actions signed HERE with the owner's WOTS+ key tree. The owner seed stays in this browser (localStorage,
// fork demo only) and is never sent; the server only receives the public root, signatures and auth paths.
import { $, api, post, esc, short, usd, num, units, utc, toast, busy } from "./site.js";
import * as w from "/lib/wots.mjs";

const LS = "fork.owner.";
const BURNED = "fork.burned."; // owner leaves this browser has ever signed with, per account (never sign twice)
// What this browser checks on its own before it signs, instead of trusting the server's intent (AUDIT-1 S-H2)
const CHAIN_ID = 4663;
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const ROUTER = "0xCaf681a66D020601342297493863E78C959E5cb2";
const TAG_OF = { setPolicy: w.TAGS.SET_POLICY, setPaused: w.TAGS.SET_PAUSED, withdraw: w.TAGS.WITHDRAW, rotateAgent: w.TAGS.ROTATE_AGENT };
let TOKENS = {}; // symbol -> { address, fee } (from /api/tokens, matched against config/chain.json by the server)
api("/api/tokens").then((t) => { TOKENS = Object.fromEntries(t.tokens.map((x) => [x.symbol, x])); }).catch(() => {});
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
let compiled = null;
let A = null; // account address
let ownerTree = null, ownerSeed = null, custody = "browser";
let last = null;

// ------------------------------------------------------------------ my accounts (this browser)
function mine() {
  const out = [];
  for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith(LS)) out.push(k.slice(LS.length)); }
  return out;
}
function fillMine() {
  const m = mine();
  $("#mine").innerHTML = m.length ? m.map((a) => `<option value="${esc(a)}">${esc(short(a, 8))}</option>`).join("") : "<option value=''>No accounts in this browser yet</option>";
  $("#s-open").hidden = false;
}
fillMine();

// ------------------------------------------------------------------ 1. compile
busy($("#b-compile"), async () => {
  $("#b-compile").textContent = "Compiling…";
  const r = await post("/api/compile", { text: $("#rules").value });
  compiled = r;
  $("#compiled").hidden = false;
  $("#compiler").textContent = "Compiled by: " + r.compiler + (r.llmError ? ` (${r.llmError})` : "");
  $("#c-json").textContent = JSON.stringify(r.policy, null, 2);
  $("#c-summary").textContent = r.ok ? summary(r.policy) : "This policy cannot be used yet:";
  $("#c-notes").innerHTML = [...(r.errors || []).map((e) => `<p class="note warn">${esc(e)}</p>`), ...(r.policy?.notes || []).map((n) => `<p class="note">${esc(n)}</p>`)].join("");
  $("#b-create").disabled = !r.ok;
});
const summary = (p) => `${p.schedule.map((s) => `${s.side} $${s.amountUsd} of ${s.symbol} every ${s.every}`).join("; ") || "no recurring trade"}. Caps: $${p.caps.perActionUsd} per trade, $${p.caps.perDayUsd} per UTC day, $${p.caps.perWeekUsd} per week, slippage ${p.caps.maxSlippageBps / 100}%.${p.stops.length ? " Stops: " + p.stops.map((s) => `${s.symbol} down ${s.dropPct}% in 24 h`).join(", ") + "." : ""}`;

// ------------------------------------------------------------------ create (owner key made in the browser)
busy($("#b-create"), async () => {
  if (!compiled?.ok) throw new Error("Compile valid rules first");
  const st = $("#create-status");
  st.textContent = "Making your owner key tree in this browser (64 one-time keys)…";
  await new Promise((r) => setTimeout(r, 30));
  const seed = w.randomSeed();
  const tree = w.buildTree(seed, 6);
  // keep the seed before the request: if the response is lost after the tx is mined, the key is not (AUDIT-1 C-M8)
  localStorage.setItem("fork.pending." + tree.root, w.toHex(seed));
  st.textContent = "Creating the account on the fork; the server builds the agent's 1,024-key tree (about 10 s)…";
  const r = await post("/api/fork/accounts", { owner: { root: tree.root, pubSeed: tree.pubSeed, height: 6 }, rules: { text: $("#rules").value, policy: compiled.policy, compiler: compiled.compiler } });
  localStorage.setItem(LS + r.account.address, w.toHex(seed));
  localStorage.removeItem("fork.pending." + tree.root);
  st.textContent = `Created ${r.account.address} (tx ${short(r.account.createTx, 8)}, gas ${num(r.account.createGas)}).`;
  fillMine();
  await open(r.account.address);
  toast("Account created on the fork");
});
busy($("#b-open"), async () => { if ($("#mine").value) await open($("#mine").value); });

async function open(addr) {
  A = addr;
  const hex = localStorage.getItem(LS + addr);
  ownerSeed = hex ? w.fromHex(hex) : null;
  ownerTree = ownerSeed ? w.buildTree(ownerSeed, 6) : null;
  $("#s-acct").hidden = false;
  $("#s-owner").hidden = false;
  await refresh();
  $("#s-acct").scrollIntoView({ block: "start" });
}

// ------------------------------------------------------------------ state
async function refresh() {
  if (!A) return;
  const s = await api("/api/accounts/" + A);
  last = s;
  custody = s.owner.custody;
  $("#a-addr").textContent = s.address;
  $("#a-meta").textContent = `Rules: ${s.summary}. Compiled by ${s.rules.compiler}. Created ${utc(s.createdAt)}.`;
  const o = s.onchain;
  if (!o) { $("#a-bal").innerHTML = "<tr><td>This account is not on the current fork (the fork was restarted).</td></tr>"; return; }
  $("#a-bal").innerHTML = o.balances.map((b) => `<tr><td>${esc(b.symbol)}</td><td class="num">${units(b.raw, b.decimals)}</td></tr>`).join("");
  $("#a-caps").innerHTML = `<tr><td>Today</td><td class="num">${usd(o.spentTodayUsd)} / ${usd(o.policy.maxPerDayUsd)}</td></tr><tr><td>This week</td><td class="num">${usd(o.spentThisWeekUsd)} / ${usd(o.policy.maxPerWeekUsd)}</td></tr><tr><td>Per trade</td><td class="num">${usd(o.policy.maxPerActionUsd)}</td></tr><tr><td>Slippage</td><td class="num">${o.policy.maxSlippageBps / 100}%</td></tr><tr><td>Status</td><td>${o.paused ? '<span class="pill bad">paused</span>' : '<span class="pill ok">active</span>'}</td></tr>`;
  $("#a-keys").innerHTML = `<tr><td>Agent keys left</td><td class="num">${num(o.agentLeavesLeft)} / ${num(o.agentLeavesTotal)}${o.leavesWarning ? ' <span class="pill bad">rotate soon</span>' : ""}</td></tr><tr><td>Trades signed</td><td class="num">${o.nonce}</td></tr><tr><td>Owner keys left</td><td class="num">${o.ownerLeavesLeft} / ${1 << s.owner.height}</td></tr><tr><td>Agent key epoch</td><td class="num">${o.agentEpoch}</td></tr><tr><td>Fork time</td><td class="num">${utc(o.forkTime)}</td></tr>`;
  $("#a-journal").innerHTML = s.journal.length ? s.journal.map((j) => `<tr><td class="num">${utc(j.forkTime)}</td><td><span class="pill ${j.kind === "trade" || j.kind === "owner" ? "ok" : j.kind === "refused" || j.kind === "error" ? "bad" : ""}">${esc(j.kind)}</span></td><td>${esc(j.reason)}</td><td class="num">${j.leaf ?? ""}</td><td class="num">${j.authPathLen ?? ""}</td><td class="num">${j.gasUsed ? num(j.gasUsed) : ""}</td><td class="mono">${j.tx ? esc(short(j.tx, 6)) : ""}</td></tr>`).join("") : "<tr><td colspan='7'>No decisions yet.</td></tr>";
  const c = s.rules.policy.caps;
  $("#o-act").value = c.perActionUsd; $("#o-day").value = c.perDayUsd; $("#o-week").value = c.perWeekUsd; $("#o-slip").value = c.maxSlippageBps;
  $("#w-token").innerHTML = o.balances.map((b) => `<option value="${esc(b.symbol)}" data-dec="${b.decimals}">${esc(b.symbol)}</option>`).join("");
  $("#o-custody").textContent = custody === "server"
    ? "This is the server's demo account: its owner key is held by the server and its owner actions are not available to visitors."
    : ownerTree ? "Your owner key tree lives in this browser only (localStorage, fork demo). Each action below is signed here with one unused owner key; the server only relays it." : "This account's owner key is not in this browser, so you cannot sign owner actions for it here.";
}

// ------------------------------------------------------------------ run
busy($("#b-fund"), async () => { await post(`/api/fork/accounts/${A}/fund`, { usd: 100 }); toast("+100 USDG from the fork faucet"); await refresh(); });
busy($("#b-tick"), async () => { $("#b-tick").textContent = "Ticking…"; const r = await post(`/api/fork/accounts/${A}/tick`, {}); toast(r.decisions.length ? r.decisions.map((d) => d.kind).join(", ") : "Nothing due right now (each rule runs once per period)"); await refresh(); });
busy($("#b-warp"), async () => { $("#b-warp").textContent = "Skipping…"; const r = await post("/api/fork/warp", { days: 1 }); toast(`Fork clock now ${utc(r.forkTime)}`); await refresh(); });
busy($("#b-shock"), async () => {
  const sym = last?.rules.policy.tokens[0] || "NVDA";
  const r = await post("/api/fork/shock", { symbol: sym, pct: 20 });
  toast(`${r.symbol} on the fork pool: $${r.before.toFixed(2)} -> $${r.after.toFixed(2)}`);
  await refresh();
});

// ------------------------------------------------------------------ owner actions (signed here)
async function owner(op, params) {
  const st = $("#o-status");
  if (custody === "server") throw new Error("This demo account's owner key is held by the server; its owner actions are not available here.");
  if (!ownerTree) throw new Error("The owner key for this account is not in this browser");
  st.textContent = "Preparing…";
  const it = await post(`/api/fork/accounts/${A}/owner-intent`, { op, params });
  checkIntent(op, params, it.args);
  const local = op === "setPaused" ? w.pausedHash(it.args.on) : op === "withdraw" ? w.withdrawHash(it.args.token, it.args.to, BigInt(it.args.amount)) : op === "setPolicy" ? w.policyHash(it.args.policy, it.args.tokens, it.args.fees) : w.rotateHash(it.args.key);
  if (local !== it.payloadHash) throw new Error("The server's payload does not match what this browser computed. Not signing.");
  const burned = JSON.parse(localStorage.getItem(BURNED + A) || "[]");
  let leaf = 0;
  while (it.usedOwnerLeaves.includes(leaf) || burned.includes(leaf)) leaf++;
  if (leaf >= 1 << 6) throw new Error("All owner keys are used: rotate the owner key");
  // burn the leaf in this browser BEFORE the signature exists: a failed submit never leads to a second signature
  localStorage.setItem(BURNED + A, JSON.stringify([...burned, leaf]));
  // the tag and chain id come from this browser's code, not from the server
  const msg = w.digest(TAG_OF[op], CHAIN_ID, A, it.ownerNonce, leaf, local);
  st.textContent = `Signing with owner key ${leaf} in this browser…`;
  await new Promise((r) => setTimeout(r, 20));
  const sig = w.signLeaf(ownerSeed, leaf, msg);
  const r = await post(`/api/fork/accounts/${A}/owner`, { op, params, leaf, sig, path: w.authPath(ownerTree, leaf) });
  st.textContent = `${op}: done. Signed in this browser with owner key ${leaf} (auth path ${ownerTree.height} hashes), tx ${short(r.tx, 8)}, gas ${num(r.gasUsed)}.`;
  await refresh();
}
/** The server's intent must say exactly what the user asked for; otherwise nothing is signed. */
function checkIntent(op, params, x) {
  const bad = (why) => { throw new Error(`The server's ${op} differs from what you asked (${why}). Not signing.`); };
  if (op === "setPaused" && x.on !== !!params.on) bad("pause flag");
  if (op === "withdraw") {
    const want = params.token === "ETH" ? "0x0000000000000000000000000000000000000000" : params.token === "USDG" ? USDG : TOKENS[params.token]?.address;
    if (!want || !same(x.token, want)) bad("token");
    if (!same(x.to, params.to)) bad("recipient");
    if (String(x.amount) !== String(params.amountRaw)) bad("amount");
  }
  if (op === "setPolicy") {
    const p = x.policy, c = params.caps, raw = (v) => String(Math.round(Number(v) * 1e6));
    if (!same(p.quote, USDG) || !same(p.router, ROUTER)) bad("quote token or router");
    if (p.maxPerAction !== raw(c.perActionUsd) || p.maxPerDay !== raw(c.perDayUsd) || p.maxPerWeek !== raw(c.perWeekUsd) || p.maxSlippageBps !== Math.round(Number(c.maxSlippageBps))) bad("caps");
    const tokens = last.rules.policy.tokens;
    if (x.tokens.length !== tokens.length || tokens.some((s, i) => !TOKENS[s] || !same(TOKENS[s].address, x.tokens[i]) || TOKENS[s].fee !== x.fees[i])) bad("token list or pinned pools");
  }
  if (op === "rotateAgent" && (!/^0x[0-9a-f]{64}$/i.test(x.key?.root) || x.key.height !== 10)) bad("new agent key");
}

busy($("#b-caps"), () => owner("setPolicy", { caps: { perActionUsd: $("#o-act").value, perDayUsd: $("#o-day").value, perWeekUsd: $("#o-week").value, maxSlippageBps: $("#o-slip").value } }));
busy($("#b-pause"), () => owner("setPaused", { on: true }));
busy($("#b-unpause"), () => owner("setPaused", { on: false }));
busy($("#b-rotate"), () => owner("rotateAgent", {}));
busy($("#b-withdraw"), async () => {
  const opt = $("#w-token").selectedOptions[0];
  if (!opt) throw new Error("Nothing to withdraw");
  const dec = +opt.dataset.dec;
  const parts = String($("#w-amt").value).trim().split(".");
  const [i, f = ""] = parts;
  if (parts.length > 2 || !/^\d+$/.test(i || "") || !/^\d*$/.test(f) || f.length > dec) throw new Error("Enter an amount like 10 or 2.5");
  const raw = (BigInt(i) * 10n ** BigInt(dec) + BigInt((f || "0").padEnd(dec, "0"))).toString();
  await owner("withdraw", { token: opt.value, to: $("#w-to").value.trim(), amountRaw: raw });
});

const want = new URLSearchParams(location.search).get("account");
if (want) open(want).catch((e) => toast(e.message, true));
