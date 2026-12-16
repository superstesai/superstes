// /killtest: a demo agent account on the fork whose relayer ECDSA private key is PUBLIC ON PURPOSE (fork only).
// That key submits the demo agent's transactions and pays their gas. Anyone can press "Try to drain it": the server
// signs real transactions with that key and sends them to the fork; the account's WOTS+ check reverts them. A second
// form replays a real past signature (reused leaf) or a pasted / random forged one. Counts come from fork receipts.
import path from "node:path";
import crypto from "node:crypto";
import { encodeFunctionData, keccak256, toHex, numberToHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import * as fork from "./fork.mjs";
import * as runtime from "./agent/runtime.mjs";
import * as journal from "./agent/journal.mjs";
import { DATA, USDG, CHAIN_ID, stockBySymbol, now, readJson, writeJson } from "./config.mjs";
import { compileRules } from "../lib/rules.mjs";

/** Public on purpose. Fork only: this account exists only on the local fork. */
export const KILLTEST_KEY = keccak256(toHex("superstes.fork.killtest.relayer.public-on-purpose"));
export const KILLTEST_RELAYER = privateKeyToAccount(KILLTEST_KEY);
const FILE = path.join(DATA, "killtest.json");
const RULES = "buy $5 of NVDA every day, never more than $50 a week, stop if NVDA drops 15% in a day";
const err = (status, msg) => Object.assign(new Error(msg), { status });

let st = readJson(FILE, { account: null, attempts: [] });
const receipts = new Map(); // tx -> { status, gasUsed, block } (fork receipts never change)

export const demoAccount = () => (st.account ? runtime.getAccount(st.account) : null);

/** Create (once per fork) the demo account, fund it and make one real signed trade so a real signature exists. */
export async function ensureDemo(log = console.log) {
  const cur = demoAccount();
  if (cur && cur.status !== "lost") return cur;
  const c = compileRules(RULES, ["NVDA"]);
  await fork.fundEth(KILLTEST_RELAYER.address, 10n ** 19n);
  const r = await runtime.createAccount({ owner: null, serverOwner: true, demo: true, label: "kill test", relayer: KILLTEST_RELAYER.address, rules: { text: RULES, policy: c.policy, compiler: "rules engine (no LLM)" } });
  st = { account: r.address, createdAt: now(), attempts: [] };
  writeJson(FILE, st);
  await runtime.fundAccount(r.address, 1000);
  await runtime.tickAccount(r.address, { force: true });
  log(`[killtest] demo account ${r.address} funded with 1,000 USDG; relayer ${KILLTEST_RELAYER.address}`);
  return r;
}

async function sendSigned(to, data, label) {
  const from = KILLTEST_RELAYER.address;
  let reason = null;
  try { await fork.rpc("eth_call", [{ from, to, data }, "latest"]); } catch (e) { reason = fork.decodeRevert(e); }
  const [nonce, gasPrice] = await Promise.all([fork.rpc("eth_getTransactionCount", [from, "pending"]), fork.rpc("eth_gasPrice")]);
  const raw = await KILLTEST_RELAYER.signTransaction({ chainId: CHAIN_ID, type: "legacy", nonce: Number(nonce), gas: 3_000_000n, gasPrice: BigInt(gasPrice) || 1n, to, data, value: 0n });
  const hash = await fork.rpc("eth_sendRawTransaction", [raw]);
  const rc = await fork.receipt(hash);
  const row = { label, tx: hash, status: rc.status === "0x1" ? "success" : "reverted", reason: rc.status === "0x1" ? null : reason || "reverted", gasUsed: Number(rc.gasUsed), block: Number(rc.blockNumber), at: now(), signedBy: from };
  receipts.set(hash, { status: row.status, gasUsed: row.gasUsed, block: row.block });
  st.attempts.push(row);
  if (st.attempts.length > 5000) st.attempts = st.attempts.slice(-5000);
  writeJson(FILE, st);
  journal.append({ account: st.account, kind: "attack", reason: `${label}: ${row.status}${row.reason ? " (" + row.reason + ")" : ""}`, tx: hash, forkTime: await fork.forkNow() });
  return row;
}

let lastPress = 0;
function throttle() {
  if (Date.now() - lastPress < 1500) throw err(429, "one attempt at a time, try again in a second");
  lastPress = Date.now();
}
function ready() {
  const r = demoAccount();
  if (fork.state.status !== "ready" || !r || r.status === "lost") throw err(503, "the kill-test account is not ready on the fork yet");
  return r;
}

/** "Try to drain it": three real transactions signed with the public ECDSA key. */
export async function drain() {
  throttle();
  const r = ready();
  const A = fork.ABI.account;
  const thief = KILLTEST_RELAYER.address;
  const bal = await fork.call(USDG, fork.ERC20, "balanceOf", [r.address]);
  const zero = Array(67).fill("0x" + "00".repeat(32));
  const zpath = (h) => Array(h).fill("0x" + "00".repeat(32));
  const nvda = stockBySymbol("NVDA");
  const out = [];
  out.push(await sendSigned(USDG, encodeFunctionData({ abi: fork.ERC20, functionName: "transferFrom", args: [r.address, thief, bal] }), "USDG.transferFrom(account -> key holder)"));
  out.push(await sendSigned(r.address, encodeFunctionData({ abi: A, functionName: "withdraw", args: [USDG, thief, bal, 0n, zero, zpath(r.owner.height)] }), "account.withdraw(all USDG -> key holder) without a WOTS+ owner signature"));
  const forkTime = await fork.forkNow();
  const action = { tokenIn: USDG, tokenOut: nvda.address, fee: nvda.fee, amountIn: bal, minOut: 1n, deadline: BigInt(forkTime + 600) };
  out.push(await sendSigned(r.address, encodeFunctionData({ abi: A, functionName: "execute", args: [action, BigInt((1 << r.agent.height) - 1), zero, zpath(r.agent.height)] }), "account.execute(swap everything) without a WOTS+ agent signature"));
  return { attempts: out, balanceAfterUsdg: Number(await fork.call(USDG, fork.ERC20, "balanceOf", [r.address])) / 1e6 };
}

/** Forged / reused WOTS+ signature against execute(). mode: "reuse" | "random" | "paste" (sig, leaf, path given). */
export async function forged({ mode, sig, leaf, path: authPath } = {}) {
  throttle();
  const r = ready();
  let action, L, P, S, label;
  if (mode === "reuse") {
    const past = journal.entries({ account: r.address, kinds: ["trade"], limit: 1 })[0];
    if (!past?.sig) throw err(409, "no past trade signature yet");
    action = { ...past.action, amountIn: BigInt(past.action.amountIn), minOut: BigInt(past.action.minOut), deadline: BigInt(past.action.deadline) };
    L = past.leaf; P = past.authPath; S = past.sig;
    label = `replay of the real signature from leaf ${L} (tx ${past.tx.slice(0, 10)}...)`;
  } else {
    const nvda = stockBySymbol("NVDA");
    action = { tokenIn: USDG, tokenOut: nvda.address, fee: nvda.fee, amountIn: 5_000_000n, minOut: 1n, deadline: BigInt((await fork.forkNow()) + 600) };
    if (mode === "paste") {
      if (!Array.isArray(sig) || sig.length !== 67 || sig.some((w) => !/^0x[0-9a-fA-F]{64}$/.test(String(w)))) throw err(400, "signature must be a JSON list of 67 hex words (0x + 64 hex)");
      if (!Array.isArray(authPath) || authPath.length > 20 || authPath.some((w) => !/^0x[0-9a-fA-F]{64}$/.test(String(w)))) throw err(400, "path must be a JSON list of up to 20 hex words");
      L = Number(leaf);
      if (!Number.isInteger(L) || L < 0 || L > 2 ** 20) throw err(400, "leaf must be an integer");
      S = sig; P = authPath;
      label = `pasted signature for leaf ${L}`;
    } else {
      S = Array.from({ length: 67 }, () => "0x" + crypto.randomBytes(32).toString("hex"));
      P = Array.from({ length: r.agent.height }, () => "0x" + crypto.randomBytes(32).toString("hex"));
      L = 1 + crypto.randomInt(1000);
      label = `random forged signature for unused leaf ${L}`;
    }
  }
  const data = encodeFunctionData({ abi: fork.ABI.account, functionName: "execute", args: [action, BigInt(L), S, P] });
  return { attempt: await sendSigned(r.address, data, "execute with a " + label) };
}

/** Public payload: account, the public key (fork only), real counts from fork receipts. */
export async function payload() {
  const r = demoAccount();
  if (!r) return { ready: false, mainnet: "Planned: after the owner deploys" };
  for (const a of st.attempts) {
    if (receipts.has(a.tx)) continue;
    const rc = await fork.rpc("eth_getTransactionReceipt", [a.tx]).catch(() => null);
    receipts.set(a.tx, rc ? { status: rc.status === "0x1" ? "success" : "reverted", gasUsed: Number(rc.gasUsed), block: Number(rc.blockNumber) } : { status: "missing" });
  }
  const seen = st.attempts.map((a) => receipts.get(a.tx));
  const s = r.status === "lost" ? null : await runtime.accountState(r.address);
  return {
    ready: r.status !== "lost" && fork.state.status === "ready",
    account: r.address, label: "FORK ONLY: this key controls nothing on mainnet",
    relayer: { address: KILLTEST_RELAYER.address, privateKey: KILLTEST_KEY },
    chainId: CHAIN_ID, rules: r.rules.text,
    counts: { attempts: seen.filter((x) => x && x.status !== "missing").length, reverted: seen.filter((x) => x?.status === "reverted").length, succeeded: seen.filter((x) => x?.status === "success").length },
    recent: st.attempts.slice(-12).reverse(),
    state: s?.onchain || null,
    mainnet: "Planned: after the owner deploys",
  };
}
