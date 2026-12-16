// The local anvil fork of Robinhood Chain (127.0.0.1:5521, forking mainnet through the read-only proxy on 5522).
// Every write in this project goes here; this module refuses any URL that is not a local fork. It boots anvil, deploys
// the SuperstesFactory, relays account transactions (the relayer only pays gas), runs the fork faucet and time warp.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { encodeFunctionData, decodeFunctionResult, decodeErrorResult, encodeDeployData, keccak256, toHex, pad, numberToHex, parseAbi } from "viem";
import { tool } from "./tool.mjs";
import { ROOT, DATA, FORK_URL, FORK_PORT, PROXY_PORT, CHAIN, CHAIN_ID, USDG, ROUTER, STOCKS, now, readJson, writeJson } from "./config.mjs";

if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(FORK_URL)) throw new Error("FORK_URL must be a local anvil fork");

// fresh `forge build` output if present, else the committed copy in contracts/artifacts (scripts/export-artifacts.mjs),
// so `npm start` works from a clean clone without Foundry installed (anvil is still needed for the fork)
const artifact = (name) => readJson(path.join(ROOT, "contracts", "out", `${name}.sol`, `${name}.json`)) || readJson(path.join(ROOT, "contracts", "artifacts", `${name}.json`));
const A = artifact("SuperstesAccount"), F = artifact("SuperstesFactory");
if (!A || !F) throw new Error("contracts not built: run `forge build --root contracts` or `node scripts/export-artifacts.mjs`");
export const ABI = { account: A.abi, factory: F.abi };
const FACTORY_CODE = F.bytecode.object;
export const ERC20 = parseAbi([
  "function balanceOf(address) view returns (uint256)", "function transfer(address,uint256) returns (bool)",
  "function transferFrom(address,address,uint256) returns (bool)", "function approve(address,uint256) returns (bool)",
]);
export const POOL = parseAbi(["function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16, uint16, uint16, uint8, bool)", "function token0() view returns (address)", "function liquidity() view returns (uint128)"]);
export const V3F = parseAbi(["function getPool(address,address,uint24) view returns (address)"]);
export const ROUTER_ABI = parseAbi([
  "function factory() view returns (address)",
  "struct P { address tokenIn; address tokenOut; uint24 fee; address recipient; uint256 amountIn; uint256 amountOutMinimum; uint160 sqrtPriceLimitX96; }",
  "function exactInputSingle(P params) payable returns (uint256)",
]);

// Fork-only actors: deterministic addresses without mainnet history (anvil impersonates them).
const actor = (label) => "0x" + keccak256(toHex("superstes.fork." + label)).slice(-40);
export const DEPLOYER = actor("deployer");
export const RELAYER = actor("relayer"); // pays gas for agent and owner transactions; has no authority over any account
export const WHALE = actor("whale"); // moves pool prices for the "price shock" demo
const DEPLOY_FILE = path.join(DATA, "fork-deploy.json");

export const state = { status: "off", error: "", forkBlock: null, forkBlockAt: null, startedAt: 0, deploy: null, txs: [], verified: [] };

let id = 0;
export async function rpc(method, params = []) {
  const r = await fetch(FORK_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }), signal: AbortSignal.timeout(120e3) });
  const j = await r.json();
  if (j.error) throw Object.assign(new Error(j.error.message || "fork rpc error"), { code: j.error.code, data: j.error.data });
  return j.result;
}
export const forkNow = async () => Number((await rpc("eth_getBlockByNumber", ["latest", false])).timestamp);

export async function receipt(hash) {
  for (let i = 0; i < 1200; i++) {
    const r = await rpc("eth_getTransactionReceipt", [hash]);
    if (r) return r;
    await new Promise((t) => setTimeout(t, 50));
  }
  throw new Error("no receipt for " + hash);
}

const ALL_ABIS = () => [...ABI.account, ...ABI.factory];
// common token errors (USDG reverts with InsufficientAllowance(); OpenZeppelin v5 tokens with ERC20InsufficientAllowance)
const TOKEN_ERRORS = parseAbi(["error Error(string)", "error InsufficientAllowance()", "error InsufficientBalance()", "error ERC20InsufficientAllowance(address spender, uint256 allowance, uint256 needed)", "error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)"]);
/** Decoded custom error name + args, or a short message. */
export function decodeRevert(e) {
  let data = e?.data?.data ?? e?.data;
  if (typeof data === "object" && data?.data) data = data.data;
  if (typeof data === "string" && data.startsWith("0x") && data.length >= 10) {
    try {
      const { errorName, args } = decodeErrorResult({ abi: ALL_ABIS(), data });
      return errorName + (args?.length ? `(${args.map(String).join(", ")})` : "");
    } catch { /* not ours */ }
    try {
      const { errorName, args } = decodeErrorResult({ abi: TOKEN_ERRORS, data });
      return errorName === "Error" ? `Error("${args[0]}")` : errorName + (args?.length ? `(${args.map(String).join(", ")})` : "");
    } catch { /* unknown */ }
    return "revert " + data.slice(0, 10);
  }
  const m = String(e?.message || e).match(/execution reverted:?\s*(.*)/i);
  return (m ? m[1] || "execution reverted" : String(e?.message || e)).slice(0, 160);
}

/** Simulate first (surfaces the revert reason), then send from an impersonated fork actor. Returns the receipt. */
export async function send(from, to, data, label, { value = 0n, gas = 12_000_000n } = {}) {
  try {
    await rpc("eth_call", [{ from, to, data, value: numberToHex(value) }, "latest"]);
  } catch (e) {
    throw Object.assign(new Error(`${label}: ${decodeRevert(e)}`), { revert: decodeRevert(e), status: 409 });
  }
  const hash = await rpc("eth_sendTransaction", [{ from, to: to || undefined, data, value: numberToHex(value), gas: numberToHex(gas) }]);
  const rc = await receipt(hash);
  const row = { label, hash, from, to, block: Number(rc.blockNumber), gasUsed: Number(rc.gasUsed), ok: rc.status === "0x1", at: now() };
  state.txs.unshift(row);
  state.txs.length = Math.min(state.txs.length, 300);
  if (!row.ok) throw Object.assign(new Error(`${label} reverted on the fork`), { status: 409 });
  return rc;
}
export async function call(to, abi, functionName, args = [], from) {
  const data = await rpc("eth_call", [{ to, data: encodeFunctionData({ abi, functionName, args }), ...(from ? { from } : {}) }, "latest"]);
  return decodeFunctionResult({ abi, functionName, data });
}
export const write = (from, to, abi, functionName, args, label) => send(from, to, encodeFunctionData({ abi, functionName, args }), label || functionName);

// ------------------------------------------------------------------ faucet (fork only)
const slotCache = new Map();
async function balanceSlot(token) {
  if (slotCache.has(token)) return slotCache.get(token);
  const probe = "0x00000000000000000000000000000000c1a99e01";
  for (let slot = 0; slot < 64; slot++) {
    for (const order of [0, 1]) {
      const key = order ? keccak256(pad(numberToHex(slot)) + pad(probe).slice(2)) : keccak256(pad(probe) + pad(numberToHex(slot)).slice(2));
      const before = await rpc("eth_getStorageAt", [token, key, "latest"]);
      await rpc("anvil_setStorageAt", [token, key, pad(numberToHex(123456789n))]);
      const bal = await call(token, ERC20, "balanceOf", [probe]);
      await rpc("anvil_setStorageAt", [token, key, before]);
      if (bal === 123456789n) {
        const s = (who) => (order ? keccak256(pad(numberToHex(slot)) + pad(who).slice(2)) : keccak256(pad(who) + pad(numberToHex(slot)).slice(2)));
        slotCache.set(token, s);
        return s;
      }
    }
  }
  slotCache.set(token, null);
  return null;
}
/** Write `amount` more of `token` into `to` (storage write on the fork; nothing is bought or minted on mainnet). */
export async function faucet(to, token, amount) {
  const key = await balanceSlot(token);
  if (!key) return faucetFromPools(to, token, amount);
  const k = key(to);
  const cur = BigInt(await rpc("eth_getStorageAt", [token, k, "latest"]));
  await rpc("anvil_setStorageAt", [token, k, pad(numberToHex(cur + amount))]);
  const bal = await call(token, ERC20, "balanceOf", [to]);
  if (bal < amount) throw new Error("faucet write did not take for " + token);
  return bal;
}
/** Tokens whose balances live in a non-standard slot (the stock tokens): move up to `amount` out of the token's own
 *  V3 USDG pools (anvil impersonates the pool; fork only). Returns the new balance of `to` (may be less than asked). */
async function faucetFromPools(to, token, amount) {
  let need = amount;
  for (const fee of [500, 3000, 10000]) {
    if (need <= 0n) break;
    const pool = await call(CHAIN.v3Factory, V3F, "getPool", [token, USDG, fee]);
    if (/^0x0+$/.test(pool)) continue;
    const have = await call(token, ERC20, "balanceOf", [pool]);
    const take = have * 95n / 100n < need ? (have * 95n) / 100n : need;
    if (take <= 0n) continue;
    await fundEth(pool, 10n ** 18n);
    await write(pool, token, ERC20, "transfer", [to, take], "faucet from pool (fork)");
    need -= take;
  }
  return call(token, ERC20, "balanceOf", [to]);
}
export const fundEth = (who, wei = 10n ** 19n) => rpc("anvil_setBalance", [who, numberToHex(wei)]);

/** Fork time warp: move the fork clock forward and mine a block. */
export async function warp(seconds) {
  await rpc("evm_increaseTime", [numberToHex(BigInt(seconds))]);
  await rpc("evm_mine", []);
  return forkNow();
}

// ------------------------------------------------------------------ pools and prices on the fork
/** USDG per whole stock token from the pool's slot0 (spot, before fee). */
export async function poolPrice(stock, reader = call) {
  const [s0, t0] = await Promise.all([reader(stock.pool, POOL, "slot0"), reader(stock.pool, POOL, "token0")]);
  const sq = Number(s0[0]) / 2 ** 96;
  const raw = sq * sq; // token1 raw per token0 raw
  const stockIs0 = t0.toLowerCase() === stock.address.toLowerCase();
  const usdgPerStockRaw = stockIs0 ? raw : 1 / raw;
  return usdgPerStockRaw * 10 ** (stock.decimals - 6);
}

/** Move a stock pool's price down (or up) by about pct through a real swap on the fork (a fork actor sells into the pool). */
export async function priceShock(stock, pct) {
  const s0 = await call(stock.pool, POOL, "slot0");
  const t0 = (await call(stock.pool, POOL, "token0")).toLowerCase();
  const stockIs0 = t0 === stock.address.toLowerCase();
  // price of stock in USDG falls by pct: if stock is token0, price1/0 falls -> sqrtP * sqrt(1-p); else rises -> / sqrt(1-p)
  const f = Math.sqrt(1 - pct / 100);
  const target = BigInt(Math.floor(Number(s0[0]) * (stockIs0 ? f : 1 / f)));
  await fundEth(WHALE);
  const big = await faucet(WHALE, stock.address, 10n ** BigInt(stock.decimals) * 1_000_000n);
  await write(WHALE, stock.address, ERC20, "approve", [ROUTER, big], "whale approve (fork)");
  const before = await poolPrice(stock);
  await write(WHALE, ROUTER, ROUTER_ABI, "exactInputSingle", [{ tokenIn: stock.address, tokenOut: USDG, fee: stock.fee, recipient: WHALE, amountIn: big, amountOutMinimum: 0n, sqrtPriceLimitX96: target }], `price shock ${stock.symbol} -${pct}% (fork)`);
  // give the unused tokens back to the pool they were taken from, so it can still serve buys
  const left = await call(stock.address, ERC20, "balanceOf", [WHALE]);
  if (left > 0n) await write(WHALE, stock.address, ERC20, "transfer", [stock.pool, left], "return unused shock tokens (fork)");
  return { before, after: await poolPrice(stock) };
}

// ------------------------------------------------------------------ lifecycle
let anvil = null;
export async function startFork(log = console.log) {
  state.status = "starting";
  try {
    try { await rpc("eth_chainId"); log(`[fork] reusing anvil already on :${FORK_PORT}`); } catch {
      const args = ["--fork-url", `http://127.0.0.1:${PROXY_PORT}`, "--port", String(FORK_PORT), "--host", "127.0.0.1", "--chain-id", String(CHAIN_ID), "--auto-impersonate", "--silent", "--timeout", "60000", "--no-rate-limit", "--block-base-fee-per-gas", "0"];
      anvil = spawn(tool("anvil"), args, { stdio: "ignore" });
      anvil.on("error", (e) => { state.status = "error"; state.error = "anvil could not start (install Foundry or set ANVIL in .env): " + e.message; });
      anvil.on("exit", (c) => { state.status = "off"; state.error = "anvil exited " + c; });
      process.on("exit", () => anvil?.kill());
      for (let i = 0; ; i++) {
        if (state.status === "error" || state.status === "off") throw new Error(state.error);
        try { await rpc("eth_chainId"); break; } catch { if (i > 240) throw new Error("anvil did not start in 120 s"); await new Promise((t) => setTimeout(t, 500)); }
      }
    }
    state.forkBlock = Number(await rpc("eth_blockNumber"));
    state.forkBlockAt = await forkNow();
    for (const a of [DEPLOYER, RELAYER]) await fundEth(a, 10n ** 20n);
    await verifyAddresses(log);
    state.deploy = await deploy();
    state.startedAt = now();
    state.status = "ready";
    state.error = "";
    log(`[fork] ready at fork block ${state.forkBlock}: SuperstesFactory ${state.deploy.factory}`);
  } catch (e) {
    state.status = "error";
    state.error = String(e.message).slice(0, 200);
    throw e;
  }
}

/** Brief rule: verify every address on the fork before use. Router -> factory, each pool -> getPool + liquidity + code. */
async function verifyAddresses(log) {
  const out = [];
  const routerFactory = (await call(ROUTER, ROUTER_ABI, "factory")).toLowerCase();
  if (routerFactory !== CHAIN.v3Factory.toLowerCase()) throw new Error("router factory mismatch on the fork");
  out.push({ what: "SwapRouter02.factory()", address: ROUTER, ok: true, value: routerFactory });
  if ((await rpc("eth_getCode", [USDG, "latest"])) === "0x") throw new Error("USDG has no code on the fork");
  out.push({ what: "USDG code", address: USDG, ok: true });
  for (const s of STOCKS) {
    try {
      const p = await call(CHAIN.v3Factory, V3F, "getPool", [s.address, USDG, s.fee]);
      const liq = await call(s.pool, POOL, "liquidity");
      const ok = p.toLowerCase() === s.pool.toLowerCase() && liq > 0n;
      out.push({ what: `${s.symbol}/USDG pool fee ${s.fee}`, address: s.pool, ok, value: ok ? "liquidity " + liq : "mismatch" });
      s.verified = ok;
    } catch (e) { out.push({ what: `${s.symbol} pool`, address: s.pool, ok: false, value: e.message.slice(0, 60) }); s.verified = false; }
  }
  state.verified = out;
  log(`[fork] verified router + USDG + ${out.filter((x) => x.ok).length - 2}/${STOCKS.length} stock pools on the fork`);
}

async function deploy() {
  const prev = readJson(DEPLOY_FILE);
  const codeHash = keccak256(FACTORY_CODE);
  if (prev && prev.codeHash === codeHash && (await rpc("eth_getCode", [prev.factory, "latest"])) !== "0x") return { ...prev, reused: true };
  const rc = await send(DEPLOYER, null, encodeDeployData({ abi: ABI.factory, bytecode: FACTORY_CODE, args: [] }), "deploy SuperstesFactory");
  const out = {
    network: "local anvil fork of Robinhood Chain mainnet", chainId: CHAIN_ID, forkBlock: state.forkBlock, factory: rc.contractAddress,
    tx: rc.transactionHash, block: Number(rc.blockNumber), gasUsed: Number(rc.gasUsed), codeHash, deployer: DEPLOYER, relayer: RELAYER,
    router: ROUTER, quote: USDG, deployedAt: now(),
  };
  writeJson(DEPLOY_FILE, out);
  return out;
}
