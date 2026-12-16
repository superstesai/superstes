// JSON-RPC to Robinhood Chain. Some networks block the RPC host by DNS, so the host is resolved over
// DNS-over-HTTPS and called by IP with the right SNI. 
import https from "node:https";
import http from "node:http";
import { custom } from "viem";

const sleep = (ms) => new Promise((t) => setTimeout(t, ms));

async function lookup(host) {
  try {
    const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${host}&type=A`, { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(4000) });
    return (await r.json()).Answer?.filter((x) => x.type === 1).at(-1)?.data || null;
  } catch {
    return null;
  }
}

export function createRpc(rpcUrl) {
  const url = new URL(rpcUrl);
  let ip = null;
  let id = 0;

  async function init() {
    if (url.protocol === "https:") ip = (await lookup(url.hostname)) || ip || (url.hostname.endsWith("robinhood.com") ? "104.20.46.209" : null);
    if (url.protocol !== "https:") return;
    setInterval(async () => { ip = (await lookup(url.hostname)) || ip; }, 30 * 60e3).unref();
  }

  /** Raw POST of a JSON-RPC body (string) → { status, body: Buffer } */
  function upstream(body) {
    const local = url.protocol === "http:";
    return new Promise((ok, bad) => {
      const opts = local
        ? { host: url.hostname, port: url.port || 80, path: url.pathname, method: "POST" }
        : { host: ip || url.hostname, servername: url.hostname, port: 443, path: url.pathname || "/", method: "POST" };
      const req = (local ? http : https).request(
        { ...opts, timeout: 25e3, headers: { host: url.host, "content-type": "application/json", "content-length": Buffer.byteLength(body) } },
        (res) => {
          const parts = [];
          res.on("data", (d) => parts.push(d));
          res.on("end", () => ok({ status: res.statusCode, body: Buffer.concat(parts) }));
        },
      );
      req.on("timeout", () => req.destroy(new Error("rpc timeout")));
      req.on("error", bad);
      req.end(body);
    });
  }

  async function rpc(method, params = []) {
    for (let i = 0; ; i++) {
      try {
        const r = await upstream(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }));
        if ((r.status === 429 || r.status >= 500) && i < 4) { await sleep(500 * (i + 1)); continue; }
        const j = JSON.parse(r.body.toString());
        if (j.error) {
          const e = new Error(j.error.message || "rpc error");
          e.code = j.error.code;
          e.data = j.error.data;
          throw e;
        }
        return j.result;
      } catch (e) {
        if (e.code !== undefined || i >= 4) throw e;
        await sleep(500 * (i + 1));
      }
    }
  }

  return { init, upstream, rpc, transport: custom({ request: ({ method, params }) => rpc(method, params) }) };
}

// Robinhood Chain mainnet (read-only use: eth_call, blockNumber, storage reads). Never used to send transactions.
// Two endpoints: the official RPC gets 4 s; when it times out, drops or answers 429/5xx/403, the publicnode mirror serves the
// request and stays the first choice for 5 minutes. If the mirror fails too, the official one is tried again.
export function createFailover(officialUrl, mirrorUrl, { patience = 4000, stickMs = 5 * 60e3 } = {}) {
  const official = createRpc(officialUrl), mirror = mirrorUrl ? createRpc(mirrorUrl) : null;
  const state = { using: "official", switchedAt: 0, lastError: "", mirrorServed: 0 };
  let stickUntil = 0, id = 0;
  const bad = (r) => r.status === 429 || r.status === 403 || r.status >= 500;
  const withTimeout = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error("rpc timeout")), ms).unref())]);

  async function upstream(body) {
    const order = !mirror ? [official] : Date.now() < stickUntil ? [mirror, official] : [official, mirror];
    let last, reply = null;
    for (const ep of order) {
      try {
        const r = await withTimeout(ep.upstream(body), ep === official && mirror ? patience : 25e3);
        if (bad(r)) { reply = r; throw new Error("status " + r.status); }
        if (ep === mirror) state.mirrorServed++;
        if (ep === official && mirror) { stickUntil = 0; state.using = "official"; }
        return r;
      } catch (e) {
        last = e;
        state.lastError = `${ep === official ? "official" : "mirror"}: ${e.message}`;
        if (ep === official && mirror) { if (state.using !== "mirror") state.switchedAt = Date.now(); state.using = "mirror"; stickUntil = Date.now() + stickMs; }
        else stickUntil = 0;
      }
    }
    if (reply) return reply;
    throw last;
  }

  async function rpc(method, params = []) {
    for (let i = 0; ; i++) {
      try {
        const r = await upstream(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }));
        if (bad(r)) throw new Error("rpc status " + r.status);
        const j = JSON.parse(r.body.toString());
        if (j.error) throw Object.assign(new Error(j.error.message || "rpc error"), { code: j.error.code ?? -32000, data: j.error.data });
        return j.result;
      } catch (e) {
        if (e.code !== undefined && typeof e.code === "number") throw e;
        if (i >= 3) throw e;
        await sleep(400 * (i + 1));
      }
    }
  }
  /** One read from each endpoint on its own, so the status page can say which of them answers and how far behind it is. */
  async function probe() {
    const one = async (ep) => {
      const t0 = Date.now();
      try {
        const r = await withTimeout(ep.upstream(JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "eth_getBlockByNumber", params: ["latest", false] })), 6000);
        if (bad(r)) throw new Error("status " + r.status);
        const b = JSON.parse(r.body.toString()).result;
        return { block: Number(b.number), ageSec: Math.max(0, Math.floor(Date.now() / 1000) - Number(b.timestamp)), ms: Date.now() - t0 };
      } catch (e) { return { error: String(e.message).slice(0, 100), ms: Date.now() - t0 }; }
    };
    const [o, m] = await Promise.all([one(official), mirror ? one(mirror) : null]);
    const top = Math.max(o.block || 0, m?.block || 0);
    for (const x of [o, m]) if (x?.block) x.lag = top - x.block;
    return { official: { host: new URL(officialUrl).host, ...o }, mirror: m && { host: new URL(mirrorUrl).host, ...m } };
  }
  return { probe, init: () => Promise.all([official.init(), mirror?.init()]), upstream, rpc, state: () => ({ ...state }), transport: custom({ request: ({ method, params }) => rpc(method, params) }) };
}

const main = createFailover(process.env.MAINNET_RPC || "https://rpc.mainnet.chain.robinhood.com", process.env.MAINNET_MIRROR || "https://robinhood-rpc.publicnode.com");
export const initRpc = main.init;
export const upstream = main.upstream;
export const rpc = main.rpc;
export const rpcState = main.state;
export const probe = main.probe;
export const transport = main.transport;
