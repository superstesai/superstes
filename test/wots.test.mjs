import test from "node:test";
import assert from "node:assert/strict";
import * as w from "../lib/wots.mjs";

// Vectors printed by contracts/test/SuperstesAccount.t.sol::test_jsVectors (Solidity reference signer).
const SEED = w.keccak(new TextEncoder().encode("superstes.vector"));
const SOL = {
  pubSeed: "0xbdcd6e3c6860859f00a15b246b3094c3662f7567bed7f0942bdbe5d3eb348ef3",
  leaf0: "0x0a48011702fb65556a3992104349aa7ba2ebf120e3f07552b21bc113ecc97b70",
  root2: "0x828437cc0913fb68efc3ef39a4a99e8a9b272750a63cba5a7d119c856878451e",
};

test("JS key tree matches the Solidity reference signer", () => {
  const t = w.buildTree(SEED, 2);
  assert.equal(t.pubSeed, SOL.pubSeed);
  assert.equal(w.toHex(t.levels[0][0]), SOL.leaf0);
  assert.equal(t.root, SOL.root2);
});

test("sign -> pkHashFromSig -> auth path gives the root; tamper fails", () => {
  const t = w.buildTree(SEED, 2);
  const msg = w.keccakHex(new TextEncoder().encode("hello"));
  for (const leaf of [0, 3]) {
    const sig = w.signLeaf(SEED, leaf, msg);
    assert.equal(w.rootFromSig(msg, sig, t.pubSeed, leaf, w.authPath(t, leaf)), t.root);
    assert.notEqual(w.rootFromSig(msg, sig, t.pubSeed, leaf ^ 1, w.authPath(t, leaf ^ 1)), t.root);
  }
  const sig = w.signLeaf(SEED, 1, msg);
  const other = w.keccakHex(new TextEncoder().encode("hellp"));
  assert.notEqual(w.rootFromSig(other, sig, t.pubSeed, 1, w.authPath(t, 1)), t.root);
});

test("digits + checksum", () => {
  const d = w.digits("0x" + "ff".repeat(32));
  assert.deepEqual(d.slice(64), [0, 0, 0]);
  const z = w.digits("0x" + "00".repeat(32));
  assert.deepEqual(z.slice(64), [3, 12, 0]); // 960 = 0x3c0
});

test("tree json round trip + tags", () => {
  const t = w.buildTree(SEED, 2);
  const back = w.treeFromJson(JSON.parse(JSON.stringify(w.treeToJson(t))));
  assert.equal(back.root, t.root);
  assert.equal(w.TAGS.EXECUTE, w.tagOf("Superstes.Execute.v1"));
  assert.throws(() => w.treeFromJson({ ...w.treeToJson(t), root: "0x" + "11".repeat(32) }), /root mismatch/);
});

test("abi words", () => {
  assert.equal(w.toHex(w.uintWord(1n)), "0x" + "00".repeat(31) + "01");
  assert.equal(w.toHex(w.addrWord("0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168")).slice(-40), "5fc5360d0400a0fd4f2af552add042d716f1d168");
  assert.throws(() => w.uintWord(-1n));
});

test("policyHash matches the Solidity vector (test_policyHashVector) and needs one fee per token", async () => {
  const w = await import("../lib/wots.mjs");
  const a = (x) => "0x" + x.padStart(40, "0");
  const p = { quote: a("1111"), router: a("2222"), maxPerAction: 1, maxPerDay: 2, maxPerWeek: 3, maxSlippageBps: 4 };
  assert.equal(w.policyHash(p, [a("3333"), a("4444")], [500, 10000]), "0xf9974b2599bc5e1d7720e62e4228e32a42c3861240139a2ccaec93a454c7ca2e");
  assert.throws(() => w.policyHash(p, [a("3333")], []));
});
