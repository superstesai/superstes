import test from "node:test";
import assert from "node:assert/strict";
import { encryptSeed, decryptSeed } from "../lib/keystore.mjs";
import { randomSeed } from "../lib/wots.mjs";

test("seed encrypts and decrypts; wrong passphrase and tampering fail; no plaintext in the file", () => {
  const seed = randomSeed();
  const f = encryptSeed(seed, "correct horse battery", { root: "0xabc" });
  assert.deepEqual(decryptSeed(f, "correct horse battery"), seed);
  assert.throws(() => decryptSeed(f, "wrong passphrase!!"), /wrong passphrase/);
  assert.throws(() => decryptSeed({ ...f, ct: f.ct.replace(/^./, (c) => (c === "0" ? "1" : "0")) }, "correct horse battery"), /wrong passphrase|damaged/);
  assert.ok(!JSON.stringify(f).includes(Buffer.from(seed).toString("hex")));
  assert.throws(() => encryptSeed(seed, "short"), /at least 12/);
});
