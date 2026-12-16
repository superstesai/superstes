// Smoke test: runs the real bin in a child process. No network: API commands are pointed at a tiny local stub server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decryptSeed } from "../lib/keystore.mjs";
import * as w from "../lib/wots.mjs";

const BIN = fileURLToPath(new URL("../bin/superstes.mjs", import.meta.url));
const PKG = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));

function cli(args, env = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [BIN, ...args], { env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT || "", ...env } });
    let stdout = "", stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

test("--version and --help", async () => {
  const v = await cli(["--version"]);
  assert.equal(v.code, 0);
  assert.equal(v.stdout.trim(), PKG.version);
  const h = await cli(["--help"]);
  assert.equal(h.code, 0);
  for (const c of ["exposure", "agents", "keygen", "compile", "run --fork", "killtest --fork"]) assert.match(h.stdout, new RegExp(c));
});

test("unknown command and option fail", async () => {
  assert.equal((await cli(["nope"])).code, 64);
  const r = await cli(["compile", "--bogus"]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /unknown option/);
});

test("compile uses the rules engine without a key and prints the policy", async () => {
  const r = await cli(["compile", "--json", "buy $20 of NVDA every day, never more than $100 a week"]);
  assert.equal(r.code, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.compiler, "rules engine (no LLM)");
  assert.equal(j.policy.caps.perWeekUsd, 100);
  assert.deepEqual(j.policy.schedule[0], { side: "buy", symbol: "NVDA", amountUsd: 20, every: "day" });
});

test("keygen needs a passphrase, writes an encrypted file, never prints the seed, never overwrites", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "superstes-cli-"));
  const out = path.join(dir, "k.json");
  assert.equal((await cli(["keygen", "--height", "3", "--out", out])).code, 1);
  const pass = "a passphrase long enough";
  const r = await cli(["keygen", "--height", "3", "--out", out, "--json"], { SUPERSTES_KEY_PASSPHRASE: pass });
  assert.equal(r.code, 0, r.stderr);
  const info = JSON.parse(r.stdout);
  const file = JSON.parse(fs.readFileSync(out, "utf8"));
  assert.equal(file.root, info.root);
  assert.equal(file.leaves, 8);
  const seed = decryptSeed(file, pass);
  assert.equal(w.buildTree(seed, 3).root, info.root, "decrypted seed rebuilds the same root");
  assert.ok(!r.stdout.includes(w.toHex(seed).slice(2)), "seed not printed");
  assert.ok(!JSON.stringify(file).includes(w.toHex(seed).slice(2)), "seed not stored in clear");
  const again = await cli(["keygen", "--height", "3", "--out", out], { SUPERSTES_KEY_PASSPHRASE: pass });
  assert.equal(again.code, 1);
  assert.match(again.stderr, /refusing to overwrite/);
});

test("run and killtest without --fork say mainnet is planned and exit 2", async () => {
  for (const c of ["run", "killtest"]) {
    const r = await cli([c]);
    assert.equal(r.code, 2);
    assert.match(r.stdout, /Planned: after the owner deploys/);
  }
});

test("exposure and agents read the API (stub server)", async () => {
  const srv = http.createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/exposure") return res.end(JSON.stringify({ measuredAt: "2026-12-16T00:00:00Z", head: 1, chain: "test chain", method: { sample: "stub" }, totals: { exposedSharePct: 5.4, exposedValueUsd: 10, sampleValueUsd: 100, exposed: 3, eoa: 4, sampled: 8, tokens: 1 }, tokens: [{ symbol: "NVDA", sampled: 8, eoa: 4, exposed: 3, exposedValueUsd: 10 }] }));
    if (req.url === "/api/agents") return res.end(JSON.stringify({ count: 1, factory: "0xf", forkTime: 1797422400, agents: [{ address: "0xabc", status: "active", summary: "buy $20 NVDA/day", compiler: "rules engine (no LLM)", caps: { perDayUsd: 20, perWeekUsd: 100 }, spentTodayUsd: 20, spentThisWeekUsd: 40, leavesLeft: 1022, leavesTotal: 1024, trades: 2 }] }));
    res.statusCode = 404; res.end("{}");
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const api = `http://127.0.0.1:${srv.address().port}`;
  try {
    const e = await cli(["exposure", "--api", api]);
    assert.equal(e.code, 0, e.stderr);
    assert.match(e.stdout, /5\.4% of sampled stock-token value/);
    assert.match(e.stdout, /Aggregates only/);
    const g = await cli(["agents"], { SUPERSTES_API: api });
    assert.equal(g.code, 0, g.stderr);
    assert.match(g.stdout, /1022 \/ 1024/);
  } finally { srv.close(); }
  const down = await cli(["agents", "--api", "http://127.0.0.1:9"]);
  assert.equal(down.code, 1);
  assert.match(down.stderr, /cannot reach/);
});
