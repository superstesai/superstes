// Paths, ports, brand and chain config shared by the server modules.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DATA = path.join(ROOT, "data");
export const KEYS = path.join(DATA, "keys");
export const ACCOUNTS = path.join(DATA, "accounts");
for (const d of [DATA, KEYS, ACCOUNTS]) fs.mkdirSync(d, { recursive: true });

export const PORT = +(process.env.PORT || 5520);
export const HOST = process.env.HOST || "127.0.0.1";
export const FORK_PORT = +(process.env.FORK_PORT || 5521);
export const PROXY_PORT = +(process.env.PROXY_PORT || 5522);
export const FORK_URL = `http://127.0.0.1:${FORK_PORT}`;

export const BRAND = JSON.parse(fs.readFileSync(path.join(ROOT, "brand.json"), "utf8"));
export const CHAIN = JSON.parse(fs.readFileSync(path.join(ROOT, "config", "chain.json"), "utf8"));
export const CHAIN_ID = CHAIN.chainId;
export const USDG = CHAIN.quote.address;
export const ROUTER = CHAIN.router.address;
export const STOCKS = CHAIN.stocks;
export const FEES = Object.fromEntries(CHAIN.stocks.map((s) => [s.symbol, s.fee]));
export const SYMBOLS = STOCKS.map((s) => s.symbol);
export const stockBySymbol = (s) => STOCKS.find((x) => x.symbol === String(s).toUpperCase()) || null;
export const stockByAddress = (a) => STOCKS.find((x) => x.address.toLowerCase() === String(a).toLowerCase()) || null;

export const AGENT_HEIGHT = +(process.env.AGENT_TREE_HEIGHT || 10); // 1,024 one-time keys per agent key tree
export const OWNER_HEIGHT = 6; // 64 one-time owner keys (owner actions are rare)
export const TICK_MS = +(process.env.TICK_MS || 60_000);

export const now = () => Math.floor(Date.now() / 1000);
export const readJson = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
export function writeJson(f, v) {
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x), 1));
  fs.renameSync(tmp, f);
}
