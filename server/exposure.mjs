// Q-Day exposure meter, ported from PERMAFROST (ref-pfrost/server/exposure.mjs) to Robinhood Chain stock tokens.
// For a SAMPLE of the largest recent holders of each stock token: how much of the sampled value sits in ordinary ECDSA
// accounts whose public key is already on chain (they have sent at least one transaction, so the key can be recovered
// from any of their signatures). Read-only mainnet RPC; cached 10 minutes. Aggregates only: no address is stored,
// returned or looked up on request (owner rule: no scanners).
import fs from "node:fs";
import path from "node:path";
import { encodeFunctionData, parseAbi } from "viem";
import { rpc } from "./rpc.mjs";
import { multicall } from "./prices.mjs";
import * as prices from "./prices.mjs";
import { DATA, CHAIN, stockBySymbol, now } from "./config.mjs";

const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const BAL = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const CHUNK = 10_000, MAX_SPAN = 2_000_000, WANT = 600, SAMPLE = 40;
export const METHOD = {
  tokens: "the most traded Robinhood Chain stock tokens (" + CHAIN.exposureSymbols.join(", ") + ")",
  sample: `top ${SAMPLE} balances per token among addresses that received it in recent Transfer logs`,
  window: `Transfer logs walked back from the head in ${CHUNK.toLocaleString("en-US")}-block chunks until ${WANT} distinct recipients or ${MAX_SPAN.toLocaleString("en-US")} blocks`,
  exposed: "an ECDSA account (no code, or an EIP-7702 delegation) with nonce > 0: it has signed a transaction, so its public key can be recovered from chain data",
  value: "balance x the token's live pool mid in USDG (1 USDG = $1)",
  privacy: "aggregates only; no address is stored or returned",
  refresh: "every 10 minutes",
};
const FILE = path.join(DATA, "exposure.json");
let state = null;
try { state = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, "utf8")) : null; } catch { state = null; } // a damaged cache is re-measured, never fatal
let running = false;
export const status = { lastError: "", lastRun: 0 };

async function recipients(token, head) {
  const seen = new Set();
  let to = head, span = 0, chunk = CHUNK;
  while (seen.size < WANT && span < MAX_SPAN) {
    const from = Math.max(0, to - chunk + 1);
    let logs;
    try {
      logs = await rpc("eth_getLogs", [{ address: token, topics: [TRANSFER], fromBlock: "0x" + from.toString(16), toBlock: "0x" + to.toString(16) }]);
    } catch (e) {
      if (/exceed|too many|narrow|range|limit/i.test(e.message) && chunk > 500) { chunk = Math.floor(chunk / 4); continue; }
      throw e;
    }
    for (const l of logs) if (l.topics[2]) seen.add("0x" + l.topics[2].slice(26));
    span += to - from + 1;
    to = from - 1;
    if (to <= 0) break;
  }
  seen.delete("0x0000000000000000000000000000000000000000");
  return { list: [...seen], blocks: span };
}

async function measure(sym, head, price) {
  const t = stockBySymbol(sym);
  const { list, blocks } = await recipients(t.address, head);
  const bals = await multicall(list.map((a) => ({ target: t.address, data: encodeFunctionData({ abi: BAL, functionName: "balanceOf", args: [a] }) })));
  const ranked = list.map((a, i) => ({ a, b: bals[i].success ? BigInt(bals[i].returnData) : 0n })).filter((x) => x.b > 0n).sort((x, y) => (y.b > x.b ? 1 : y.b < x.b ? -1 : 0)).slice(0, SAMPLE);
  let eoa = 0, exposed = 0, contracts = 0, sampleUnits = 0, exposedUnits = 0;
  for (const { a, b } of ranked) {
    const [code, nonce] = await Promise.all([rpc("eth_getCode", [a, "latest"]), rpc("eth_getTransactionCount", [a, "latest"])]);
    const units = Number(b) / 10 ** t.decimals;
    sampleUnits += units;
    const isEoa = code === "0x" || code.toLowerCase().startsWith("0xef0100");
    if (!isEoa) { contracts++; continue; }
    eoa++;
    if (Number(nonce) > 0) { exposed++; exposedUnits += units; }
  }
  return {
    symbol: sym, recipientsSeen: list.length, blocksScanned: blocks, sampled: ranked.length, contracts, eoa, exposed, price,
    sampleValueUsd: price == null ? null : Math.round(sampleUnits * price), exposedValueUsd: price == null ? null : Math.round(exposedUnits * price),
  };
}

export async function refresh(log = console.log) {
  if (running) return state;
  running = true;
  const t0 = Date.now();
  try {
    const head = Number(await rpc("eth_blockNumber"));
    const p = await prices.get();
    const rows = [];
    for (const sym of CHAIN.exposureSymbols) {
      try { rows.push(await measure(sym, head, p.prices[sym] ?? null)); } catch (e) { log(`[exposure] ${sym}: ${String(e.message).slice(0, 100)}`); rows.push({ symbol: sym, error: "read failed this round" }); }
    }
    const ok = rows.filter((r) => !r.error);
    if (!ok.length) throw new Error("no token could be measured");
    const sum = (k) => ok.reduce((s, r) => s + (r[k] || 0), 0);
    const sv = sum("sampleValueUsd"), ev = sum("exposedValueUsd");
    state = {
      label: "sample, refreshed every 10 min", method: METHOD, chain: "Robinhood Chain mainnet (chain id 4663)", head, measuredAt: now(), tookMs: Date.now() - t0,
      totals: { tokens: ok.length, sampled: sum("sampled"), contracts: sum("contracts"), eoa: sum("eoa"), exposed: sum("exposed"), sampleValueUsd: sv, exposedValueUsd: ev, exposedSharePct: sv > 0 ? Math.round((ev / sv) * 1000) / 10 : null },
      tokens: rows,
    };
    fs.writeFileSync(FILE, JSON.stringify(state, null, 1));
    status.lastError = "";
    log(`[exposure] ${state.totals.exposedSharePct}% of $${sv.toLocaleString("en-US")} sampled value is in exposed ECDSA accounts (${state.totals.exposed}/${state.totals.eoa} EOAs), ${state.tookMs} ms`);
  } catch (e) {
    status.lastError = String(e.message).slice(0, 160);
  } finally {
    running = false;
    status.lastRun = now();
  }
  return state;
}

export const get = () => state;
export function start(ms = 10 * 60_000, log) {
  const stale = !state || now() - state.measuredAt > ms / 1000;
  if (stale) refresh(log).catch(() => {});
  setInterval(() => refresh(log).catch(() => {}), ms).unref();
}
