// The committed contract artifacts (used by `npm start` from a clean clone) must match a fresh forge build when one exists.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => { try { return JSON.parse(fs.readFileSync(new URL("../" + p, import.meta.url), "utf8")); } catch { return null; } };

test("contracts/artifacts match contracts/out", (t) => {
  for (const n of ["SuperstesAccount", "SuperstesFactory"]) {
    const committed = read(`contracts/artifacts/${n}.json`);
    assert.ok(committed?.bytecode?.object?.length > 1000, `${n} artifact committed`);
    const fresh = read(`contracts/out/${n}.sol/${n}.json`);
    if (!fresh) { t.diagnostic(`no forge build output for ${n}; skipped the comparison`); continue; }
    assert.equal(committed.bytecode.object, fresh.bytecode.object, `${n} bytecode: run node scripts/export-artifacts.mjs`);
    assert.deepEqual(committed.abi, fresh.abi);
  }
});
