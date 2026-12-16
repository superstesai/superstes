// The post-quantum wallet's server side (fork only): balances of any address (an account or an ordinary ECDSA wallet,
// with "exposed" = that address has signed at least one transaction, so its public key is on chain), and a fork faucet
// for USDG, ETH or a stock token to any address (the wallet's Receive and the lifeboat demo). Nothing here signs for
// an account; owner actions stay in runtime.ownerSubmit, signed by the owner's own WOTS+ key.
import * as fork from "./fork.mjs";
import { USDG, STOCKS, stockBySymbol } from "./config.mjs";

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const err = (status, msg) => Object.assign(new Error(msg), { status });
const SHOWN = () => STOCKS.filter((s) => s.verified).slice(0, 12);

/** Balances of USDG, ETH and the verified stock tokens; usd from the fork pool price. */
export async function balances(address) {
  if (!ADDR.test(String(address))) throw err(400, "address must be 0x + 40 hex");
  const [code, nonce, eth] = await Promise.all([fork.rpc("eth_getCode", [address, "latest"]), fork.rpc("eth_getTransactionCount", [address, "latest"]), fork.rpc("eth_getBalance", [address, "latest"])]);
  const rows = [{ symbol: "ETH", address: null, decimals: 18, raw: BigInt(eth).toString(), usd: null }];
  rows.push({ symbol: "USDG", address: USDG, decimals: 6, raw: (await fork.call(USDG, fork.ERC20, "balanceOf", [address])).toString(), usd: null });
  rows[1].usd = Number(rows[1].raw) / 1e6;
  for (const s of SHOWN()) {
    const raw = await fork.call(s.address, fork.ERC20, "balanceOf", [address]);
    if (raw === 0n) continue;
    const price = await fork.poolPrice(s).catch(() => null);
    rows.push({ symbol: s.symbol, address: s.address, decimals: s.decimals, raw: raw.toString(), usd: price ? (Number(raw) / 10 ** s.decimals) * price : null });
  }
  const contract = code && code !== "0x";
  return { address, kind: contract ? "contract" : "ecdsa", exposed: !contract && Number(nonce) > 0, nonce: Number(nonce), balances: rows, totalUsd: rows.reduce((t, r) => t + (r.usd || 0), 0), forkTime: await fork.forkNow() };
}

/** Fork faucet: USDG (1..5000), ETH (0.001..1) or a stock token worth up to $500 at the fork pool price. */
export async function faucet({ address, asset, amount }) {
  if (!ADDR.test(String(address))) throw err(400, "address must be 0x + 40 hex");
  const n = Number(amount);
  if (asset === "USDG") {
    if (!(n >= 1 && n <= 5000)) throw err(400, "USDG amount 1..5000");
    await fork.faucet(address, USDG, BigInt(Math.round(n * 1e6)));
  } else if (asset === "ETH") {
    if (!(n >= 0.001 && n <= 1)) throw err(400, "ETH amount 0.001..1");
    const cur = BigInt(await fork.rpc("eth_getBalance", [address, "latest"]));
    await fork.fundEth(address, cur + BigInt(Math.round(n * 1e6)) * 10n ** 12n);
  } else {
    const s = stockBySymbol(asset);
    if (!s?.verified) throw err(400, "asset: USDG, ETH or a verified stock symbol");
    const price = await fork.poolPrice(s);
    if (!(n > 0 && n * price <= 500)) throw err(400, `${s.symbol}: up to $500 worth (${(500 / price).toFixed(4)} at the fork pool price)`);
    await fork.faucet(address, s.address, BigInt(Math.floor(n * 1e6)) * 10n ** BigInt(s.decimals - 6));
  }
  return balances(address);
}
