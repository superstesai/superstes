// Local JSON-RPC proxy to Robinhood Chain mainnet for tools that cannot pin an IP (anvil --fork-url, cast).
// Read-only use; transactions are refused. node server/proxy.mjs [port=5522]
import http from "node:http";
import { initRpc, upstream } from "./rpc.mjs";

// The public RPC keeps state for roughly the last 6,000 blocks (about 10 minutes). anvil reads untouched slots lazily at
// the fork block, so on a longer run those reads are answered at the latest block instead. Chainlink rounds are
// append-only, so every round read this way is still the real one.
const STATE = { eth_getStorageAt: 2, eth_getBalance: 1, eth_getCode: 1, eth_getTransactionCount: 1 };
function atLatest(body) {
  const j = JSON.parse(body);
  for (const m of Array.isArray(j) ? j : [j]) if (m.method in STATE) m.params[STATE[m.method]] = "latest";
  return JSON.stringify(j);
}

/** Dropped connections, 429 and 5xx are retried: one lost packet must not fail a fork transaction. */
async function retry(body) {
  for (let i = 0; ; i++) {
    try {
      const r = await upstream(body);
      if ((r.status !== 429 && r.status < 500) || i >= 7) return r;
    } catch (e) { if (i >= 7) throw e; }
    await new Promise((t) => setTimeout(t, Math.min(5000, 300 * 2 ** i)));
  }
}

export async function startMainnetProxy(port = 5522) {
  await initRpc();
  const server = http.createServer(async (req, res) => {
    // browsers never talk to this proxy (DNS-rebinding / drive-by protection): any request with an Origin is refused
    if (req.headers.origin || req.method !== "POST") {
      res.writeHead(403, { "content-type": "application/json" });
      return res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "proxy: local tools only" } }));
    }
    const parts = [];
    try { for await (const d of req) parts.push(d); } catch { return res.destroy(); }
    const body = Buffer.concat(parts).toString();
    // parse, then refuse any write or signing method by name (a raw-text match could be dodged with JSON escapes)
    let methods = [];
    try { methods = [].concat(JSON.parse(body)).map((x) => String(x?.method ?? "")); } catch { methods = ["<unparseable>"]; }
    if (methods.some((m) => m === "<unparseable>" || /^(eth_send|eth_sign|personal_|wallet_|eth_submit)/.test(m))) {
      res.writeHead(403, { "content-type": "application/json" });
      return res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "mainnet proxy is read-only" } }));
    }
    try {
      let r = await retry(body);
      if (/historical state|Archive requests/.test(r.body.toString("utf8", 0, 4000))) r = await retry(atLatest(body));
      res.writeHead(r.status, { "content-type": "application/json" });
      res.end(r.body);
    } catch (e) {
      res.writeHead(502);
      res.end(String(e.message));
    }
  });
  await new Promise((ok, no) => { server.once("error", no); server.listen(port, "127.0.0.1", ok); });
  return server;
}

if (process.argv[1]?.endsWith("proxy.mjs")) {
  const port = +(process.argv[2] || 5522);
  await startMainnetProxy(port);
  console.log(`mainnet rpc proxy (read-only) on http://127.0.0.1:${port}`);
}
