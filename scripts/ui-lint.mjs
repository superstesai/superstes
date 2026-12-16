// slop-lint (web-craft) on every page as served. The page CSP forbids inline <style>, so each page's linked CSS is
// inlined into a lint copy in data/lint/ (the lint only reads inline CSS); the HTML is otherwise byte-for-byte what
// the server sends. node scripts/ui-lint.mjs [base]
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const BASE = process.argv[2] || "http://127.0.0.1:5520";
const LINT = process.env.SLOP_LINT || "C:/Users/Pongo/.claude/skills/web-craft/slop-lint.cjs";
const PAGES = ["/", "/app", "/app/manual", "/terminal", "/download", "/wallet", "/killtest", "/exposure", "/agents", "/verify", "/status", "/docs", "/manifesto", "/admin", "/nope"];
const dir = path.resolve("data/lint");
fs.mkdirSync(dir, { recursive: true });
const files = [];
for (const p of PAGES) {
  let html = await (await fetch(BASE + p)).text();
  for (const m of [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)]) {
    const css = await (await fetch(BASE + m[1])).text();
    html = html.replace(m[0], `<style>/* ${m[1]} */\n${css}</style>`);
  }
  const f = path.join(dir, (p === "/" ? "home" : p.slice(1).replaceAll("/", "-")) + ".html");
  fs.writeFileSync(f, html);
  files.push(f);
}
let out;
try { out = execFileSync(process.execPath, [LINT, ...files], { encoding: "utf8" }); } catch (e) { out = e.stdout; process.exitCode = 1; }
console.log(out.replaceAll(dir + path.sep, "").trim());
