// Agent runtime: accounts on the fork, their compiled rules, the tick loop and the owner actions.
// One tick per account: read prices from the fork pools -> decide per the compiled rules -> build the action ->
// eth_call checkPolicy (on-chain policy) -> sign with the next unused WOTS+ leaf -> simulate execute -> submit through
// the relayer (fork only). Every decision goes to the append-only journal with its reason.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { encodeFunctionData, decodeEventLog } from "viem";
import * as fork from "../fork.mjs";
import { ACCOUNTS, USDG, ROUTER, STOCKS, SYMBOLS, FEES, CHAIN_ID, AGENT_HEIGHT, stockBySymbol, stockByAddress, now, readJson, writeJson } from "../config.mjs";
import { validatePolicy, summarize, PERIOD_SEC } from "../../lib/rules.mjs";
import { TAGS, digest, actionHash, policyHash, pausedHash, rotateHash, withdrawHash } from "../../lib/wots.mjs";
import { newKey, signWith, renameKey, archiveKey, forgetTree, hasKey } from "./keys.mjs";
import * as journal from "./journal.mjs";

const PRICES = path.join(path.dirname(ACCOUNTS), "prices-fork.jsonl");
export const MAX_ACCOUNTS = 500;
const accounts = new Map(); // lower address -> record
export const loop = { lastTick: 0, lastError: "", ticks: 0, running: false };
const err = (status, msg) => Object.assign(new Error(msg), { status });

// ------------------------------------------------------------------ records
const recFile = (a) => path.join(ACCOUNTS, `${a.toLowerCase()}.json`);
export function loadAccounts() {
  accounts.clear();
  for (const f of fs.readdirSync(ACCOUNTS)) if (f.endsWith(".json")) { const r = readJson(path.join(ACCOUNTS, f)); if (r?.address) accounts.set(r.address.toLowerCase(), r); }
  return accounts.size;
}
const save = (r) => writeJson(recFile(r.address), r);
export const getAccount = (a) => accounts.get(String(a).toLowerCase()) || null;
export const listAccounts = () => [...accounts.values()];
function must(a) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(a))) throw err(400, "account must be an address");
  const r = getAccount(a);
  if (!r) throw err(404, "unknown account");
  return r;
}

/** Compiled policy -> the struct, token list and pinned fee tier per token stored on-chain. */
export function onchainPolicy(p) {
  const usd = (x) => BigInt(Math.round(x * 1e6));
  return {
    policy: { quote: USDG, router: ROUTER, maxPerAction: usd(p.caps.perActionUsd), maxPerDay: usd(p.caps.perDayUsd), maxPerWeek: usd(p.caps.perWeekUsd), maxSlippageBps: p.caps.maxSlippageBps },
    tokens: p.tokens.map((s) => stockBySymbol(s).address),
    fees: p.tokens.map((s) => stockBySymbol(s).fee),
  };
}

/** After an anvil restart the old accounts no longer exist on the new fork: mark them lost (kept on disk, off the board). */
export async function reconcile(log = console.log) {
  let lost = 0;
  for (const r of accounts.values()) {
    if (r.status === "lost") continue;
    if ((await fork.rpc("eth_getCode", [r.address, "latest"])) === "0x") { r.status = "lost"; r.lostAt = now(); save(r); lost++; }
  }
  if (lost) log(`[agent] ${lost} account(s) from an earlier fork are not on this fork; marked lost`);
}

// ------------------------------------------------------------------ create
let creating = Promise.resolve();
/**
 * Create an agent account on the fork. owner = { root, pubSeed, height, custody: "browser" | "server" } (server custody
 * only for the demo accounts made by the server itself). rules = { text, policy, compiler }.
 */
export function createAccount({ owner, rules, label = "", demo = false, serverOwner = false, relayer = null }) {
  const job = creating.then(() => _create({ owner, rules, label, demo, serverOwner, relayer }));
  creating = job.catch(() => {});
  return job;
}
async function _create({ owner, rules, label, demo, serverOwner, relayer }) {
  if (fork.state.status !== "ready") throw err(503, "the local fork is not running");
  if ([...accounts.values()].filter((r) => r.status !== "lost").length >= MAX_ACCOUNTS) throw err(429, "fork demo is full");
  const v = validatePolicy(rules?.policy, SYMBOLS, { fees: FEES });
  if (!v.ok) throw err(400, "policy: " + v.errors.slice(0, 4).join("; "));
  for (const s of v.policy.tokens) if (!stockBySymbol(s)?.verified) throw err(400, `${s}: pool not verified on this fork`);
  const pid = "pending-" + crypto.randomBytes(6).toString("hex");
  let ownerKey = owner;
  if (serverOwner) ownerKey = { ...(await newKey(pid, "owner", 6)), custody: "server" };
  else {
    if (!/^0x[0-9a-f]{64}$/i.test(owner?.root) || !/^0x[0-9a-f]{64}$/i.test(owner?.pubSeed) || !(owner.height >= 2 && owner.height <= 8)) throw err(400, "owner key: root, pubSeed (32-byte hex) and height 2..8");
    ownerKey = { root: owner.root, pubSeed: owner.pubSeed, height: owner.height, custody: "browser" };
  }
  const agentKey = await newKey(pid, "agent", AGENT_HEIGHT);
  const { policy, tokens, fees } = onchainPolicy(v.policy);
  const salt = "0x" + crypto.randomBytes(32).toString("hex");
  const tree = (k) => ({ root: k.root, pubSeed: k.pubSeed, height: k.height });
  const args = [salt, tree(agentKey), tree(ownerKey), policy, tokens, fees];
  const address = await fork.call(fork.state.deploy.factory, fork.ABI.factory, "predict", args);
  const rc = await fork.write(relayer || fork.RELAYER, fork.state.deploy.factory, fork.ABI.factory, "create", args, "create account");
  const id = address.toLowerCase();
  renameKey(pid, id, "agent");
  if (serverOwner) renameKey(pid, id, "owner");
  const r = {
    address, label: String(label).slice(0, 40), demo, createdAt: now(), createTx: rc.transactionHash, createGas: Number(rc.gasUsed), salt,
    owner: ownerKey, agent: { ...agentKey, epoch: 0 },
    rules: { text: String(rules.text || "").slice(0, 2000), policy: v.policy, compiler: String(rules.compiler || "rules engine (no LLM)").slice(0, 80), confirmedAt: now() },
    runtime: { lastRun: {}, nextLeaf: 0 }, status: "active", relayer: relayer || null,
  };
  accounts.set(id, r);
  save(r);
  journal.append({ account: address, kind: "created", reason: `account created on the fork; rules compiled by ${r.rules.compiler}: ${summarize(v.policy)}`, tx: rc.transactionHash, gasUsed: Number(rc.gasUsed), forkTime: await fork.forkNow() });
  return r;
}

// ------------------------------------------------------------------ reads
const usd = (raw) => Number(raw) / 1e6;
export async function accountState(a) {
  const r = must(a);
  if (r.status === "lost") return { ...publicRecord(r), onchain: null };
  const A = fork.ABI.account;
  const c = (fn, args = []) => fork.call(r.address, A, fn, args);
  const [pol, paused, spentToday, spentWeek, leavesLeft, ownerLeft, nonce, ownerNonce, agentEpoch, ownerEpoch] = await Promise.all([
    c("policy"), c("paused"), c("spentToday"), c("spentThisWeek"), c("agentLeavesLeft"), c("ownerLeavesLeft"), c("nonce"), c("ownerNonce"), c("agentEpoch"), c("ownerEpoch"),
  ]);
  const tokens = await c("allowedTokens");
  const balances = [{ symbol: "USDG", address: USDG, decimals: 6, raw: (await fork.call(USDG, fork.ERC20, "balanceOf", [r.address])).toString() }];
  for (const t of tokens) {
    const s = stockByAddress(t);
    balances.push({ symbol: s?.symbol || t, address: t, decimals: s?.decimals || 18, raw: (await fork.call(t, fork.ERC20, "balanceOf", [r.address])).toString() });
  }
  const total = 1 << r.agent.height;
  return {
    ...publicRecord(r),
    onchain: {
      policy: { maxPerActionUsd: usd(pol.maxPerAction), maxPerDayUsd: usd(pol.maxPerDay), maxPerWeekUsd: usd(pol.maxPerWeek), maxSlippageBps: Number(pol.maxSlippageBps), router: pol.router, quote: pol.quote, tokens: tokens.map((t) => stockByAddress(t)?.symbol || t) },
      paused, spentTodayUsd: usd(spentToday), spentThisWeekUsd: usd(spentWeek), agentLeavesLeft: Number(leavesLeft), agentLeavesTotal: total,
      leavesWarning: Number(leavesLeft) <= total / 10, ownerLeavesLeft: Number(ownerLeft), nonce: Number(nonce), ownerNonce: Number(ownerNonce),
      agentEpoch: Number(agentEpoch), ownerEpoch: Number(ownerEpoch), balances, forkTime: await fork.forkNow(), chainId: CHAIN_ID,
    },
  };
}
export function publicRecord(r) {
  // never the key material: only roots, public seeds and heights
  return { address: r.address, label: r.label, demo: r.demo, status: r.status, createdAt: r.createdAt, createTx: r.createTx, createGas: r.createGas, owner: { root: r.owner.root, pubSeed: r.owner.pubSeed, height: r.owner.height, custody: r.owner.custody }, agent: { root: r.agent.root, pubSeed: r.agent.pubSeed, height: r.agent.height, epoch: r.agent.epoch }, rules: r.rules, summary: summarize(r.rules.policy), pendingRotation: r.pendingRotation ? { root: r.pendingRotation.root, pubSeed: r.pendingRotation.pubSeed, height: r.pendingRotation.height } : null };
}

// ------------------------------------------------------------------ prices on the fork (what trades execute against)
let priceRows = null;
function loadPrices() {
  if (priceRows) return priceRows;
  priceRows = [];
  if (fs.existsSync(PRICES)) for (const l of fs.readFileSync(PRICES, "utf8").split("\n")) if (l.trim()) try { priceRows.push(JSON.parse(l)); } catch {}
  return priceRows;
}
export async function samplePrice(symbol) {
  const s = stockBySymbol(symbol);
  const price = await fork.poolPrice(s);
  // tagged with the fork it came from: a restarted fork never inherits another fork's history (AUDIT-1 C-M4)
  const row = { t: await fork.forkNow(), sym: s.symbol, price, fb: fork.state.forkBlock };
  const rows = loadPrices();
  rows.push(row);
  if (rows.length > 50_000) rows.splice(0, rows.length - 25_000);
  fs.appendFileSync(PRICES, JSON.stringify(row) + "\n");
  return row;
}
/** Drawdown from the highest sample in the last 24 h of fork time. */
export function drawdown24h(symbol, t, price) {
  const win = loadPrices().filter((r) => r.fb === fork.state.forkBlock && r.sym === symbol && r.t >= t - 86400 && r.t <= t);
  const high = win.reduce((m, r) => Math.max(m, r.price), price);
  return { high, pct: high > 0 ? ((high - price) / high) * 100 : 0, samples: win.length };
}

// ------------------------------------------------------------------ tick
async function nextLeaf(r) {
  let leaf = r.runtime.nextLeaf || 0;
  const total = 1 << r.agent.height;
  while (leaf < total && (await fork.call(r.address, fork.ABI.account, "isAgentLeafUsed", [BigInt(leaf)]))) leaf++;
  if (leaf >= total) throw err(409, "agent key tree exhausted: the owner must rotate the agent key");
  return leaf;
}

async function buildAction(r, item, forkTime) {
  const s = stockBySymbol(item.symbol);
  const deadline = BigInt(forkTime + 600);
  if (item.side === "buy") {
    const amountIn = BigInt(Math.round(item.amountUsd * 1e6));
    return { tokenIn: USDG, tokenOut: s.address, fee: s.fee, amountIn, deadline };
  }
  const bal = await fork.call(s.address, fork.ERC20, "balanceOf", [r.address]);
  const price = await fork.poolPrice(s);
  let amountIn = BigInt(Math.floor((item.amountUsd / price) * 1e6)) * 10n ** BigInt(s.decimals - 6);
  if (amountIn > bal) amountIn = bal;
  if (amountIn === 0n) return null;
  return { tokenIn: s.address, tokenOut: USDG, fee: s.fee, amountIn, deadline };
}

/** One decision for one schedule item. Returns the journal row. */
async function runItem(r, idx, item, forkTime) {
  const base = { account: r.address, item: idx, rule: `${item.side} $${item.amountUsd} ${item.symbol}/${item.every}`, forkTime };
  // stop rules
  const px = await samplePrice(item.symbol);
  for (const st of r.rules.policy.stops.filter((x) => x.symbol === item.symbol)) {
    const dd = drawdown24h(item.symbol, forkTime, px.price);
    if (dd.pct >= st.dropPct) return journal.append({ ...base, kind: "skip", reason: `stop rule: ${item.symbol} is ${dd.pct.toFixed(1)}% below its 24 h high on the fork pool ($${px.price.toFixed(2)} vs $${dd.high.toFixed(2)}), limit ${st.dropPct}%`, price: px.price });
  }
  const partial = await buildAction(r, item, forkTime);
  if (!partial) return journal.append({ ...base, kind: "skip", reason: `nothing to sell: the account holds no ${item.symbol}`, price: px.price });
  const pol = r.rules.policy.caps;
  const have = await fork.call(partial.tokenIn, fork.ERC20, "balanceOf", [r.address]);
  if (have < partial.amountIn) return journal.append({ ...base, kind: "skip", reason: `not enough ${partial.tokenIn.toLowerCase() === USDG.toLowerCase() ? "USDG" : item.symbol} in the account for this trade (no key used)`, price: px.price });
  // reference = max(spot, 10-min TWAP) on the pinned pool: the same number the contract's slippage floor uses
  const ref = await fork.call(r.address, fork.ABI.account, "referenceOut", [partial.tokenIn, partial.tokenOut, partial.fee, partial.amountIn]);
  const action = { ...partial, minOut: (ref * BigInt(10_000 - pol.maxSlippageBps)) / 10_000n };
  if (action.minOut === 0n) return journal.append({ ...base, kind: "skip", reason: "amount too small for the pool", price: px.price });
  // 1. on-chain policy first (eth_call); a refusal costs no key
  try {
    await fork.call(r.address, fork.ABI.account, "checkPolicy", [action]);
  } catch (e) {
    return journal.append({ ...base, kind: "refused", reason: `on-chain policy refused before signing: ${fork.decodeRevert(e)}`, price: px.price });
  }
  // 2. sign with the next unused leaf. The leaf is burned (saved as used) BEFORE the signature exists, so a failed or
  //    refused submit can never lead to a second signature from the same one-time key (AUDIT-1 C-C1 / S-H1).
  const leaf = await nextLeaf(r);
  r.runtime.nextLeaf = leaf + 1;
  save(r);
  const nonce = await fork.call(r.address, fork.ABI.account, "nonce");
  const msg = digest(TAGS.EXECUTE, CHAIN_ID, r.address, nonce, leaf, actionHash(action));
  const { sig, path: authPath } = signWith(r.address.toLowerCase(), "agent", leaf, msg);
  const data = encodeFunctionData({ abi: fork.ABI.account, functionName: "execute", args: [action, BigInt(leaf), sig, authPath] });
  // 3. simulate + submit through the relayer (it only pays gas)
  let rc;
  try {
    rc = await fork.send(r.relayer || fork.RELAYER, r.address, data, `execute ${item.side} ${item.symbol}`);
  } catch (e) {
    return journal.append({ ...base, kind: "error", reason: `execute would revert, not sent; leaf ${leaf} is burned and will not sign again: ${e.revert || e.message}`, leaf, price: px.price });
  }
  const ev = rc.logs.map((l) => { try { return await_decode(l); } catch { return null; } }).find((x) => x?.eventName === "Executed");
  const out = ev ? ev.args.amountOut : null;
  const sDec = stockBySymbol(item.symbol).decimals;
  const fmt = (v, d) => (Number(v) / 10 ** d).toPrecision(6);
  const row = journal.append({
    ...base, kind: "trade",
    reason: item.side === "buy"
      ? `scheduled buy: ${fmt(action.amountIn, 6)} USDG -> ${out != null ? fmt(out, sDec) : "?"} ${item.symbol}`
      : `scheduled sell: ${fmt(action.amountIn, sDec)} ${item.symbol} -> ${out != null ? fmt(out, 6) : "?"} USDG`,
    leaf, authPathLen: authPath.length, nonce: Number(nonce), gasUsed: Number(rc.gasUsed), tx: rc.transactionHash, block: Number(rc.blockNumber),
    amountIn: action.amountIn.toString(), minOut: action.minOut.toString(), amountOut: out?.toString() ?? null, notionalUsd: ev ? Number(ev.args.notional) / 1e6 : null, price: px.price,
    sig, authPath, action: { ...action, amountIn: action.amountIn.toString(), minOut: action.minOut.toString(), deadline: action.deadline.toString() },
  });
  const left = (1 << r.agent.height) - (leaf + 1);
  if (left <= (1 << r.agent.height) / 10) journal.append({ account: r.address, kind: "warning", reason: `only ${left} one-time keys left (${Math.round((left / (1 << r.agent.height)) * 100)}%): the owner should rotate the agent key tree`, forkTime });
  return row;
}
const await_decode = (l) => decodeEventLog({ abi: fork.ABI.account, data: l.data, topics: l.topics });

// One lock for everything that signs or moves fork time (ticks, warps, owner actions, rotation): no two of them
// interleave, so a leaf, a nonce or a deadline is never read stale (AUDIT-1 C-M1, C-M6).
let lockChain = Promise.resolve();
export function withLock(fn) {
  const job = lockChain.then(fn);
  lockChain = job.catch(() => {});
  return job;
}

/** Run every due schedule item of one account. */
export const tickAccount = (a, opts) => { must(a); return withLock(() => _tickAccount(a, opts)); };
async function _tickAccount(a, { force = false } = {}) {
  const r = must(a);
  if (r.status === "lost") return [];
  const out = [];
  {
    const forkTime = await fork.forkNow();
    const paused = await fork.call(r.address, fork.ABI.account, "paused");
    const due = r.rules.policy.schedule.map((it, i) => [i, it]).filter(([i, it]) => force || !r.runtime.lastRun[i] || forkTime - r.runtime.lastRun[i] >= PERIOD_SEC[it.every] - 60);
    if (paused) {
      if (due.length) out.push(journal.append({ account: r.address, kind: "skip", reason: "account paused by its owner (on-chain flag): no trade", forkTime }));
      for (const [i] of due) r.runtime.lastRun[i] = forkTime;
    } else {
      for (const [i, it] of due) {
        let row;
        try { row = await runItem(r, i, it, forkTime); } catch (e) { row = journal.append({ account: r.address, kind: "error", item: i, reason: String(e.message).slice(0, 200), forkTime }); }
        out.push(row);
        // an error (RPC trouble, a revert at submit) retries next tick instead of losing the period (AUDIT-1 C-M2)
        if (row.kind !== "error") r.runtime.lastRun[i] = forkTime;
      }
    }
    r.runtime.lastTick = forkTime;
    save(r);
  }
  return out;
}

async function _tickAll() {
  const out = [];
  for (const r of accounts.values()) {
    if (r.status !== "active") continue;
    // one broken account never stops the others (AUDIT-1 C-H6)
    try { out.push(...(await _tickAccount(r.address))); } catch (e) {
      if ((await fork.rpc("eth_getCode", [r.address, "latest"]).catch(() => "")) === "0x") { r.status = "lost"; r.lostAt = now(); save(r); }
      out.push(journal.append({ account: r.address, kind: "error", reason: `tick failed: ${String(e.message).slice(0, 160)}`, forkTime: null }));
    }
  }
  loop.lastTick = now();
  loop.ticks++;
  loop.lastError = "";
  return out;
}
export async function tickAll() {
  if (loop.running || fork.state.status !== "ready") return [];
  loop.running = true;
  try { return await withLock(_tickAll); } catch (e) { loop.lastError = String(e.message).slice(0, 200); return []; } finally { loop.running = false; }
}
/** Move fork time forward and tick every account, as one locked step. */
export const warpAndTick = (seconds) => withLock(async () => ({ forkTime: await fork.warp(seconds), decisions: await _tickAll() }));
export function startLoop(ms) {
  setInterval(() => tickAll().catch((e) => { loop.lastError = e.message; }), ms).unref();
}

// ------------------------------------------------------------------ owner actions
const OPS = {
  setPolicy: { tag: TAGS.SET_POLICY, fn: "setPolicy" },
  setPaused: { tag: TAGS.SET_PAUSED, fn: "setPaused" },
  withdraw: { tag: TAGS.WITHDRAW, fn: "withdraw" },
  rotateAgent: { tag: TAGS.ROTATE_AGENT, fn: "rotateAgent" },
  rotateOwner: { tag: TAGS.ROTATE_OWNER, fn: "rotateOwner" },
  swap: { tag: TAGS.OWNER_SWAP, fn: "ownerSwap" },
};

/** The swap action a client signed, checked for shape, pair, pinned pool and a live deadline (the contract checks the rest). */
function signedAction(a, side, s, forkTime) {
  const big = (v, name) => { if (!/^[0-9]{1,78}$/.test(String(v ?? ""))) throw err(400, `swap: action.${name} must be a whole number`); return BigInt(String(v)); };
  const [tin, tout] = side === "buy" ? [USDG, s.address] : [s.address, USDG];
  if (String(a?.tokenIn).toLowerCase() !== tin.toLowerCase() || String(a?.tokenOut).toLowerCase() !== tout.toLowerCase()) throw err(400, "swap: action tokens do not match side and symbol");
  if (Number(a.fee) !== s.fee) throw err(400, "swap: action fee is not the pinned pool");
  const action = { tokenIn: tin, tokenOut: tout, fee: s.fee, amountIn: big(a.amountIn, "amountIn"), minOut: big(a.minOut, "minOut"), deadline: big(a.deadline, "deadline") };
  if (action.deadline <= BigInt(forkTime)) throw err(409, "swap: the signed swap has expired; sign a new one (a new owner key will be used)");
  if (action.deadline > BigInt(forkTime + 3600)) throw err(400, "swap: deadline too far ahead");
  if (action.amountIn === 0n || action.minOut === 0n) throw err(400, "swap: zero amount");
  return action;
}

/** Prepare an owner action: the exact on-chain arguments, the payload hash and (for a leaf) the digest to sign. */
export async function ownerIntent(a, op, params) {
  const r = must(a);
  if (!params || typeof params !== "object") params = {};
  if (r.status === "lost") throw err(410, "account is not on this fork");
  if (!OPS[op]) throw err(400, "op must be setPolicy, setPaused, withdraw, rotateAgent, rotateOwner or swap");
  let args, payloadHash, newPolicy = null;
  if (op === "setPolicy") {
    const caps = { ...r.rules.policy.caps, ...pickCaps(params.caps) };
    const v = validatePolicy({ ...r.rules.policy, caps }, SYMBOLS, { fees: FEES });
    if (!v.ok) throw err(400, v.errors.slice(0, 3).join("; "));
    newPolicy = v.policy;
    const { policy, tokens, fees } = onchainPolicy(v.policy);
    args = { policy: strPolicy(policy), tokens, fees };
    payloadHash = policyHash(policy, tokens, fees);
  } else if (op === "setPaused") {
    args = { on: !!params.on };
    payloadHash = pausedHash(args.on);
  } else if (op === "withdraw") {
    const token = params.token === "ETH" ? "0x0000000000000000000000000000000000000000" : params.token === "USDG" ? USDG : stockBySymbol(params.token)?.address;
    if (!token) throw err(400, "token: USDG, ETH or a stock symbol");
    if (!/^0x[0-9a-fA-F]{40}$/.test(String(params.to))) throw err(400, "to must be an address");
    if (!/^[0-9]{1,78}$/.test(String(params.amountRaw ?? ""))) throw err(400, "amountRaw must be a whole number of raw token units");
    const amount = BigInt(String(params.amountRaw));
    if (amount <= 0n) throw err(400, "amountRaw must be > 0 (raw token units)");
    args = { token, to: params.to, amount: amount.toString() };
    payloadHash = withdrawHash(token, params.to, amount);
  } else if (op === "rotateOwner") {
    // the new owner tree is made by the owner (browser / CLI); only its public root, pubSeed and height come here
    const k = params.key || {};
    if (!/^0x[0-9a-f]{64}$/i.test(k.root) || !/^0x[0-9a-f]{64}$/i.test(k.pubSeed) || !(Number.isInteger(k.height) && k.height >= 2 && k.height <= 8)) throw err(400, "key: root, pubSeed (32-byte hex) and height 2..8");
    args = { key: { root: k.root, pubSeed: k.pubSeed, height: k.height } };
    payloadHash = rotateHash(args.key);
  } else if (op === "swap") {
    // an owner-signed swap through the pinned pool: same caps and slippage floor as the agent (checked on-chain)
    const side = params.side === "sell" ? "sell" : params.side === "buy" ? "buy" : null;
    const s = stockBySymbol(params.symbol);
    const usdAmt = Number(params.amountUsd);
    if (!side || !s?.verified) throw err(400, "swap: side buy|sell and a verified stock symbol");
    if (!r.rules.policy.tokens.includes(s.symbol)) throw err(400, `swap: ${s.symbol} is not on this account's allow-list (change the policy first)`);
    if (!(usdAmt >= 1 && usdAmt <= 5000)) throw err(400, "swap: amountUsd 1..5000");
    const forkTime = await fork.forkNow();
    let action;
    if (params.action) {
      // submit: the exact action the owner signed (AUDIT-2 H1). Rebuilding it here (new deadline, new minOut) would
      // change the payload hash, revert with BadSignature and publish a signature for nothing.
      action = signedAction(params.action, side, s, forkTime);
    } else {
      const partial = await buildAction(r, { side, symbol: s.symbol, amountUsd: usdAmt }, forkTime);
      if (!partial) throw err(400, `swap: the account holds no ${s.symbol} to sell`);
      const ref = await fork.call(r.address, fork.ABI.account, "referenceOut", [partial.tokenIn, partial.tokenOut, partial.fee, partial.amountIn]);
      // 60% of the allowed slippage: a small price move between signing and mining does not revert the swap
      const slip = BigInt(Math.floor(r.rules.policy.caps.maxSlippageBps * 0.6));
      action = { ...partial, minOut: (ref * (10_000n - slip)) / 10_000n };
    }
    args = { action: { ...action, amountIn: action.amountIn.toString(), minOut: action.minOut.toString(), deadline: action.deadline.toString() }, side, symbol: s.symbol };
    payloadHash = actionHash(action);
  } else {
    if (!r.pendingRotation) {
      const pid = "rot-" + r.address.toLowerCase();
      r.pendingRotation = { ...(await newKey(pid, "agent", AGENT_HEIGHT)), id: pid };
      save(r);
    }
    const k = r.pendingRotation;
    args = { key: { root: k.root, pubSeed: k.pubSeed, height: k.height } };
    payloadHash = rotateHash(k);
  }
  const ownerNonce = Number(await fork.call(r.address, fork.ABI.account, "ownerNonce"));
  const flags = await Promise.all(Array.from({ length: 1 << r.owner.height }, (_, i) => fork.call(r.address, fork.ABI.account, "isOwnerLeafUsed", [BigInt(i)])));
  const used = flags.flatMap((f, i) => (f ? [i] : []));
  return { account: r.address, op, tag: OPS[op].tag, args, payloadHash, ownerNonce, chainId: CHAIN_ID, usedOwnerLeaves: used, custody: r.owner.custody, newPolicy };
}
const pickCaps = (c = {}) => Object.fromEntries(["perActionUsd", "perDayUsd", "perWeekUsd", "maxSlippageBps"].filter((k) => c[k] != null && c[k] !== "").map((k) => [k, k === "maxSlippageBps" ? Math.round(Number(c[k])) : Number(c[k])]));
const strPolicy = (p) => ({ ...p, maxPerAction: p.maxPerAction.toString(), maxPerDay: p.maxPerDay.toString(), maxPerWeek: p.maxPerWeek.toString() });

/**
 * Submit an owner action. Either the browser signed it (leaf, sig, path from the owner's own key tree in the browser),
 * or, for demo accounts whose owner key is held by the server, serverSign = true.
 */
export const ownerSubmit = (a, body, opts) => { must(a); return withLock(() => _ownerSubmit(a, body, opts)); };
async function _ownerSubmit(a, { op, params, leaf, sig, path: authPath } = {}, { serverSign = false } = {}) {
  const r = must(a);
  // server-held owner keys (the kill-test demo) are never driven from the public API (AUDIT-1 C-H1 / S-M1)
  if (r.owner.custody === "server" && !serverSign) throw err(403, "this is a demo account with a server-held owner key; its owner actions are not available over the API");
  const intent = await ownerIntent(a, op, params);
  let L = Number(leaf);
  if (serverSign) {
    if (r.owner.custody !== "server") throw err(403, "this account's owner key is in the owner's browser; the server cannot sign for it");
    const burned = (r.runtime.ownerBurned ||= []);
    L = 0;
    while (intent.usedOwnerLeaves.includes(L) || burned.includes(L)) L++;
    if (L >= 1 << r.owner.height) throw err(409, "owner key tree exhausted");
    burned.push(L);
    save(r);
    const msg = digest(intent.tag, CHAIN_ID, r.address, intent.ownerNonce, L, intent.payloadHash);
    ({ sig, path: authPath } = signWith(r.address.toLowerCase(), "owner", L, msg));
  } else {
    if (!Number.isInteger(L) || L < 0 || L >= 1 << r.owner.height) throw err(400, "leaf out of range");
    if (!Array.isArray(sig) || sig.length !== 67 || sig.some((w) => !/^0x[0-9a-fA-F]{64}$/.test(w))) throw err(400, "sig must be 67 32-byte hex words");
    if (!Array.isArray(authPath) || authPath.length !== r.owner.height || authPath.some((w) => !/^0x[0-9a-fA-F]{64}$/.test(w))) throw err(400, `path must be ${r.owner.height} 32-byte hex words`);
  }
  const x = intent.args;
  const tail = [BigInt(L), sig, authPath];
  const callArgs = op === "setPolicy" ? [{ ...x.policy, maxPerAction: BigInt(x.policy.maxPerAction), maxPerDay: BigInt(x.policy.maxPerDay), maxPerWeek: BigInt(x.policy.maxPerWeek) }, x.tokens, x.fees, ...tail]
    : op === "setPaused" ? [x.on, ...tail]
    : op === "withdraw" ? [x.token, x.to, BigInt(x.amount), ...tail]
    : op === "swap" ? [{ ...x.action, amountIn: BigInt(x.action.amountIn), minOut: BigInt(x.action.minOut), deadline: BigInt(x.action.deadline) }, ...tail]
    : [x.key, ...tail];
  const rc = await fork.write(r.relayer || fork.RELAYER, r.address, fork.ABI.account, OPS[op].fn, callArgs, `owner ${op}`);
  if (op === "setPolicy") r.rules.policy = intent.newPolicy;
  if (op === "rotateOwner") { r.owner = { ...x.key, custody: r.owner.custody }; r.runtime.ownerBurned = []; }
  if (op === "rotateAgent") {
    archiveKey(r.address.toLowerCase(), "agent", "epoch" + r.agent.epoch);
    renameKey(r.pendingRotation.id, r.address.toLowerCase(), "agent");
    forgetTree(r.address.toLowerCase(), "agent");
    r.agent = { root: r.pendingRotation.root, pubSeed: r.pendingRotation.pubSeed, height: r.pendingRotation.height, epoch: r.agent.epoch + 1 };
    r.runtime.nextLeaf = 0;
    delete r.pendingRotation;
  }
  save(r);
  const row = journal.append({ account: r.address, kind: "owner", reason: `owner ${op} (${serverSign ? "signed by the server: demo owner key" : "signed in the owner's browser"}) with owner leaf ${L}`, op, args: x, leaf: L, authPathLen: authPath.length, tx: rc.transactionHash, gasUsed: Number(rc.gasUsed), forkTime: await fork.forkNow() });
  return { ok: true, tx: rc.transactionHash, gasUsed: Number(rc.gasUsed), leaf: L, journal: row };
}

/** Fork faucet for an account: USDG written into its balance (fork only). */
export async function fundAccount(a, usdAmount) {
  const r = must(a);
  const n = Number(usdAmount);
  if (!(n > 0 && n <= 5000)) throw err(400, "amount must be 1..5000 USDG");
  const bal = await fork.faucet(r.address, USDG, BigInt(Math.round(n * 1e6)));
  journal.append({ account: r.address, kind: "funded", reason: `fork faucet: +${n} USDG (written into the fork state, not bought)`, forkTime: await fork.forkNow() });
  return { balanceUsdg: Number(bal) / 1e6 };
}

export { hasKey, STOCKS };
