// Copies the shared code and facts the CLI needs into cli/lib (the npm package cannot reach outside its folder):
// lib/{wots,rules,keystore,llm}.mjs, lib/agent/*.mjs, agent/SOUL.md + skills, brand.json and the symbol list.
// test/cli-sync.test.mjs fails if these copies drift. node scripts/sync-cli.mjs
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, "$1")), "..");
const OUT = path.join(ROOT, "cli", "lib");
fs.mkdirSync(OUT, { recursive: true });
for (const f of ["wots.mjs", "rules.mjs", "keystore.mjs", "llm.mjs"]) fs.copyFileSync(path.join(ROOT, "lib", f), path.join(OUT, f));
fs.copyFileSync(path.join(ROOT, "brand.json"), path.join(OUT, "brand.json"));
// the agent: tool registry, router, parsers, loop, ANSI cards; persona and skills
export const AGENT_FILES = ["tools.mjs", "intent.mjs", "commands.mjs", "loop.mjs", "ansi.mjs"];
fs.mkdirSync(path.join(OUT, "agent", "persona", "skills"), { recursive: true });
for (const f of AGENT_FILES) fs.copyFileSync(path.join(ROOT, "lib", "agent", f), path.join(OUT, "agent", f));
fs.copyFileSync(path.join(ROOT, "agent", "SOUL.md"), path.join(OUT, "agent", "persona", "SOUL.md"));
for (const f of fs.readdirSync(path.join(ROOT, "agent", "skills"))) fs.copyFileSync(path.join(ROOT, "agent", "skills", f), path.join(OUT, "agent", "persona", "skills", f));
const chain = JSON.parse(fs.readFileSync(path.join(ROOT, "config", "chain.json"), "utf8"));
fs.writeFileSync(path.join(OUT, "symbols.json"), JSON.stringify({ chainId: chain.chainId, quote: "USDG", symbols: chain.stocks.map((s) => s.symbol), fees: Object.fromEntries(chain.stocks.map((s) => [s.symbol, s.fee])) }, null, 1) + "\n");
console.log("cli/lib synced: wots, rules, keystore, llm, brand.json, symbols.json, agent/ (registry, router, parsers, loop, ansi, persona, skills)");
