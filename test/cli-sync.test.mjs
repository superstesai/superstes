// The CLI ships copies of lib/ and brand.json (an npm package cannot import outside its folder). Fail if they drift:
// fix with `node scripts/sync-cli.mjs`.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL("../" + p, import.meta.url), "utf8");

test("cli/lib copies match lib/ and brand.json", () => {
  for (const f of ["wots.mjs", "rules.mjs", "keystore.mjs", "llm.mjs"]) assert.equal(read("cli/lib/" + f), read("lib/" + f), f);
  assert.equal(read("cli/lib/brand.json"), read("brand.json"));
  for (const f of ["tools.mjs", "intent.mjs", "commands.mjs", "loop.mjs", "ansi.mjs"]) assert.equal(read("cli/lib/agent/" + f), read("lib/agent/" + f), "agent/" + f);
  assert.equal(read("cli/lib/agent/persona/SOUL.md"), read("agent/SOUL.md"));
  for (const f of fs.readdirSync(new URL("../agent/skills", import.meta.url))) assert.equal(read("cli/lib/agent/persona/skills/" + f), read("agent/skills/" + f), f);
  const chain = JSON.parse(read("config/chain.json"));
  assert.deepEqual(JSON.parse(read("cli/lib/symbols.json")).symbols, chain.stocks.map((s) => s.symbol));
});

test("cli package: name from brand.json, files whitelist, bin, node >= 20", () => {
  const pkg = JSON.parse(read("cli/package.json"));
  const brand = JSON.parse(read("brand.json"));
  assert.equal(pkg.name, brand.npm);
  assert.deepEqual(pkg.files, ["bin/", "lib/", "README.md", "LICENSE"]);
  assert.equal(pkg.bin[brand.npm], "bin/superstes.mjs");
  assert.equal(pkg.engines.node, ">=20");
  assert.ok(!pkg.private, "publishable shape (not published)");
});
