// Live stock-token prices on Robinhood Chain mainnet (read-only): the mid of each token's deepest Uniswap V3 USDG pool
// from slot0 (the source JATTE and OBSIGN use; 1 USDG = $1). Multicall3 in one eth_call. Cached 60 s.
import { encodeFunctionData, decodeFunctionResult, parseAbi } from "viem";
import { rpc } from "./rpc.mjs";
import { CHAIN, STOCKS, now } from "./config.mjs";

const MC = parseAbi(["struct Call3 { address target; bool allowFailure; bytes callData; }", "struct Result { bool success; bytes returnData; }", "function aggregate3(Call3[] calls) payable returns (Result[] returnData)"]);
const POOL = parseAbi(["function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16, uint16, uint16, uint8, bool)", "function token0() view returns (address)"]);
export const state = { at: 0, block: null, prices: {}, error: "", source: "Uniswap V3 stock/USDG pool mid (slot0) on Robinhood Chain mainnet, deepest pool per token" };

export async function multicall(calls, rpcFn = rpc) {
  const out = [];
  for (let i = 0; i < calls.length; i += 200) {
    const slice = calls.slice(i, i + 200);
    const data = await rpcFn("eth_call", [{ to: CHAIN.multicall3, data: encodeFunctionData({ abi: MC, functionName: "aggregate3", args: [slice.map((c) => ({ target: c.target, allowFailure: true, callData: c.data }))] }) }, "latest"]);
    out.push(...decodeFunctionResult({ abi: MC, functionName: "aggregate3", data }));
  }
  return out;
}

export function midFromSlot0(sqrtPriceX96, stockIs0, decimals) {
  const sq = Number(sqrtPriceX96) / 2 ** 96;
  const raw = sq * sq;
  return (stockIs0 ? raw : 1 / raw) * 10 ** (decimals - 6);
}

let inflight = null;
export async function refresh() {
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const calls = STOCKS.flatMap((s) => [{ target: s.pool, data: encodeFunctionData({ abi: POOL, functionName: "slot0" }) }, { target: s.pool, data: encodeFunctionData({ abi: POOL, functionName: "token0" }) }]);
      const [res, block] = await Promise.all([multicall(calls), rpc("eth_blockNumber")]);
      const prices = {};
      STOCKS.forEach((s, i) => {
        const a = res[2 * i], b = res[2 * i + 1];
        if (!a.success || !b.success) return;
        const sqrtP = decodeFunctionResult({ abi: POOL, functionName: "slot0", data: a.returnData })[0];
        const t0 = decodeFunctionResult({ abi: POOL, functionName: "token0", data: b.returnData });
        prices[s.symbol] = midFromSlot0(sqrtP, t0.toLowerCase() === s.address.toLowerCase(), s.decimals);
      });
      Object.assign(state, { at: now(), block: Number(block), prices, error: "" });
    } catch (e) {
      state.error = String(e.message).slice(0, 160);
    } finally { inflight = null; }
    return state;
  })();
  return inflight;
}
export async function get() {
  if (now() - state.at > 60) await refresh();
  return state;
}
