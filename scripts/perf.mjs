// Lighthouse numbers for the pages the brief names (mobile = 4x CPU + slow 4G, desktop = default desktop preset).
// node scripts/perf.mjs [base=http://127.0.0.1:5520] [label=run]   -> shots/final/perf-<label>.json + a table on stdout
// Needs lighthouse installed outside the repo: LH_BIN (default D:/Claude/tools/lh/node_modules/.bin/lighthouse.cmd).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE = process.argv[2] || "http://127.0.0.1:5520";
const LABEL = process.argv[3] || "run";
const LH = process.env.LH_BIN || "D:/Claude/tools/lh/node_modules/.bin/lighthouse.cmd";
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PAGES = (process.env.PAGES || "/,/app,/wallet").split(",");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-"));
const rows = [];
for (const p of PAGES) for (const mode of ["mobile", "desktop"]) {
  const out = path.join(tmp, `r.json`);
  const args = [BASE + p, "--quiet", "--output=json", `--output-path=${out}`, "--only-categories=performance",
    "--chrome-flags=--headless=new --no-first-run", ...(mode === "desktop" ? ["--preset=desktop"] : [])];
  try { execFileSync(LH, args, { env: { ...process.env, CHROME_PATH: CHROME }, stdio: "ignore", shell: true, timeout: 240000 }); } catch {}
  const r = JSON.parse(fs.readFileSync(out, "utf8"));
  const a = r.audits;
  const items = a["resource-summary"]?.details?.items || [];
  const kb = (t) => Math.round((items.find((i) => i.resourceType === t)?.transferSize || 0) / 1024);
  rows.push({ page: p, mode, score: Math.round(r.categories.performance.score * 100),
    lcpMs: Math.round(a["largest-contentful-paint"].numericValue), tbtMs: Math.round(a["total-blocking-time"].numericValue),
    cls: +a["cumulative-layout-shift"].numericValue.toFixed(3), mainThreadMs: Math.round(a["mainthread-work-breakdown"].numericValue),
    totalKB: kb("total"), jsKB: kb("script"), imgKB: kb("image"), fontKB: kb("font") });
  console.log(Object.values(rows.at(-1)).join("\t"));
}
fs.mkdirSync("shots/final", { recursive: true });
fs.writeFileSync(`shots/final/perf-${LABEL}.json`, JSON.stringify(rows, null, 2));
