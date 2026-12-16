// Re-runs the evidence shown on /verify and writes it to verify/: forge unit tests, forge fork tests (against the
// read-only proxy, so `npm start` or `npm run proxy` must be up), the gas report and `npm test`. Output is verbatim
// (colour codes stripped). node scripts/verify-artifacts.mjs [--skip-fork]
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, "$1")), "..");
const OUT = path.join(ROOT, "verify");
fs.mkdirSync(OUT, { recursive: true });
const CONTRACTS = path.join(ROOT, "contracts");
const FORK_RPC = process.env.FORK_RPC || "http://127.0.0.1:5522";
const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");

function run(name, cmd, args, opts = {}) {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { encoding: "utf8", shell: process.platform === "win32" && cmd === "npm", maxBuffer: 64 << 20, ...opts });
  const out = strip(`$ ${[cmd, ...args].join(" ")}\n${r.stdout || ""}${r.stderr || ""}`);
  fs.writeFileSync(path.join(OUT, name), out);
  console.log(`${name}: exit ${r.status} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  return { file: name, exit: r.status, seconds: (Date.now() - t0) / 1000 };
}

const results = [];
results.push(run("forge-unit.txt", "forge", ["test", "--no-match-contract", "Fork", "-vv"], { cwd: CONTRACTS }));
if (!process.argv.includes("--skip-fork")) results.push(run("forge-fork.txt", "forge", ["test", "--match-contract", "Fork", "-vv"], { cwd: CONTRACTS, env: { ...process.env, FORK_RPC } }));
results.push(run("gas.txt", "forge", ["test", "--no-match-contract", "Fork", "--gas-report"], { cwd: CONTRACTS }));
results.push(run("npm-test.txt", "npm", ["test"], { cwd: ROOT }));
const forge = spawnSync("forge", ["--version"], { encoding: "utf8", shell: process.platform === "win32" }).stdout.trim().split("\n")[0];
fs.writeFileSync(path.join(OUT, "meta.json"), JSON.stringify({ at: new Date().toISOString(), node: process.version, forge, forkRpc: FORK_RPC + " (read-only proxy of the Robinhood Chain mainnet RPC)", results }, null, 1));
if (results.some((r) => r.exit !== 0)) process.exitCode = 1;
