// WOTS+ key trees for Superstes (browser + Node, one dependency: @noble/hashes keccak).
// Same spec as contracts/src/WotsVerifier.sol (copied from PERMAFROST) and contracts/test/Helpers.sol:
//   n = 32 bytes, w = 16, 64 message digits + 3 checksum digits = 67 chains of 15 steps
//   mask(i, j)  = keccak256(pubSeed ++ uint256(i << 8 | j))
//   F(x)        = keccak256(pubSeed ++ (x xor mask(i, j)))
//   pubSeed     = keccak256(seed ++ "superstes.pubSeed")
//   leafSeed(l) = keccak256(seed ++ uint32be(l));  sk(l, i) = keccak256(leafSeed(l) ++ uint8(i))
//   pkHash(l)   = keccak256(pubSeed ++ pk[0] ++ ... ++ pk[66])
//   tree        = leaves pkHash(0..2^h-1); parent = keccak256(left ++ right); auth path = siblings bottom-up
//   message     = keccak256(abi.encode(tag, chainId, account, nonce, leafIndex, payloadHash))
import { keccak_256 } from "@noble/hashes/sha3";

export const LEN = 67;
export const W = 16;
const enc = new TextEncoder();

// ------------------------------------------------------------------ bytes
export const keccak = (b) => keccak_256(b);
export function toHex(b) {
  let s = "0x";
  for (const x of b) s += x.toString(16).padStart(2, "0");
  return s;
}
export function fromHex(h) {
  const s = String(h).replace(/^0x/, "");
  if (s.length % 2 || /[^0-9a-f]/i.test(s)) throw new Error("bad hex");
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16);
  return out;
}
export function concat(...parts) {
  const n = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
const b32 = (h) => { const b = typeof h === "string" ? fromHex(h) : h; if (b.length !== 32) throw new Error("expected 32 bytes"); return b; };
export const keccakHex = (...parts) => toHex(keccak(concat(...parts.map((p) => (typeof p === "string" ? fromHex(p) : p)))));
export const tagOf = (s) => toHex(keccak(enc.encode(s)));

// ABI words (static types only)
export function uintWord(v) {
  let x = BigInt(v);
  if (x < 0n || x >= 1n << 256n) throw new Error("uint out of range");
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) { out[i] = Number(x & 255n); x >>= 8n; }
  return out;
}
export function addrWord(a) {
  const b = fromHex(a);
  if (b.length !== 20) throw new Error("bad address " + a);
  const out = new Uint8Array(32);
  out.set(b, 12);
  return out;
}
export const boolWord = (v) => uintWord(v ? 1 : 0);
export const encodeWords = (...words) => concat(...words);

// ------------------------------------------------------------------ WOTS+
export function digits(msgHash) {
  const m = b32(msgHash);
  const d = new Array(LEN);
  let csum = 0;
  for (let i = 0; i < 64; i++) {
    d[i] = (m[i >> 1] >> (i & 1 ? 0 : 4)) & 15;
    csum += 15 - d[i];
  }
  d[64] = (csum >> 8) & 15;
  d[65] = (csum >> 4) & 15;
  d[66] = csum & 15;
  return d;
}

export const pubSeedOf = (seed) => keccak(concat(b32(seed), enc.encode("superstes.pubSeed")));

/** The 67 x 15 chain masks of a public seed (shared by every leaf of a tree, so computed once). */
export function masksOf(pubSeed) {
  const ps = b32(pubSeed);
  const buf = new Uint8Array(64);
  buf.set(ps, 0);
  const out = [];
  for (let i = 0; i < LEN; i++) {
    const row = [];
    for (let j = 0; j < 15; j++) {
      buf.fill(0, 32);
      buf[62] = i;
      buf[63] = j;
      row.push(keccak(buf));
    }
    out.push(row);
  }
  return out;
}

/** Walk chain i of value x from position `from` to `to`. */
export function chain(x, i, from, to, pubSeed, masks) {
  const buf = new Uint8Array(64);
  buf.set(b32(pubSeed), 0);
  let v = x;
  for (let j = from; j < to; j++) {
    const m = masks[i][j];
    for (let k = 0; k < 32; k++) buf[32 + k] = v[k] ^ m[k];
    v = keccak(buf);
  }
  return v;
}

function leafSeed(seed, leaf) {
  const b = new Uint8Array(36);
  b.set(b32(seed), 0);
  b[32] = (leaf >>> 24) & 255; b[33] = (leaf >>> 16) & 255; b[34] = (leaf >>> 8) & 255; b[35] = leaf & 255;
  return keccak(b);
}
function skOf(ls, i) {
  const b = new Uint8Array(33);
  b.set(ls, 0);
  b[32] = i;
  return keccak(b);
}

export function leafPkHash(seed, leaf, pubSeed, masks) {
  const ls = leafSeed(seed, leaf);
  const parts = [b32(pubSeed)];
  for (let i = 0; i < LEN; i++) parts.push(chain(skOf(ls, i), i, 0, 15, pubSeed, masks));
  return keccak(concat(...parts));
}

/** Sign msgHash with leaf `leaf`: 67 hex words. */
export function signLeaf(seed, leaf, msgHash, pubSeed = pubSeedOf(seed), masks = masksOf(pubSeed)) {
  const d = digits(msgHash);
  const ls = leafSeed(seed, leaf);
  const sig = [];
  for (let i = 0; i < LEN; i++) sig.push(toHex(chain(skOf(ls, i), i, 0, d[i], pubSeed, masks)));
  ls.fill(0);
  return sig;
}

/** What the contract computes: walk each signature chain to its end and hash the public key. */
export function pkHashFromSig(msgHash, sig, pubSeed, masks = masksOf(pubSeed)) {
  if (!Array.isArray(sig) || sig.length !== LEN) throw new Error("signature must be 67 words");
  const d = digits(msgHash);
  const parts = [b32(pubSeed)];
  for (let i = 0; i < LEN; i++) parts.push(chain(b32(sig[i]), i, d[i], 15, pubSeed, masks));
  return keccak(concat(...parts));
}

// ------------------------------------------------------------------ Merkle key tree
const hash2 = (a, b) => keccak(concat(a, b));

/** Build the full tree: levels[0] = leaf pkHashes ... levels[height] = [root]. onProgress(done, total) per leaf. */
export function buildTree(seed, height, onProgress) {
  if (!(height >= 1 && height <= 20)) throw new Error("height must be 1..20");
  const pubSeed = pubSeedOf(seed);
  const masks = masksOf(pubSeed);
  const n = 1 << height;
  const leaves = [];
  for (let l = 0; l < n; l++) {
    leaves.push(leafPkHash(seed, l, pubSeed, masks));
    if (onProgress && (l % 32 === 31 || l === n - 1)) onProgress(l + 1, n);
  }
  return treeFromLeaves(leaves, pubSeed, height);
}

export function treeFromLeaves(leaves, pubSeed, height) {
  const levels = [leaves.map(b32)];
  while (levels.at(-1).length > 1) {
    const cur = levels.at(-1), up = [];
    for (let i = 0; i < cur.length; i += 2) up.push(hash2(cur[i], cur[i + 1]));
    levels.push(up);
  }
  return { height, pubSeed: toHex(b32(pubSeed)), root: toHex(levels.at(-1)[0]), levels };
}

/** Serializable public part of a tree (leaf hashes only; the root is recomputed on load). */
export const treeToJson = (t) => ({ height: t.height, pubSeed: t.pubSeed, root: t.root, leaves: t.levels[0].map(toHex) });
export function treeFromJson(j) {
  const t = treeFromLeaves(j.leaves.map(fromHex), fromHex(j.pubSeed), j.height);
  if (j.root && t.root !== j.root) throw new Error("tree file: root mismatch");
  return t;
}

export function authPath(tree, leaf) {
  const out = [];
  let idx = leaf;
  for (let k = 0; k < tree.height; k++) { out.push(toHex(tree.levels[k][idx ^ 1])); idx >>= 1; }
  return out;
}

export function rootFromSig(msgHash, sig, pubSeed, leaf, path) {
  let node = pkHashFromSig(msgHash, sig, pubSeed);
  let idx = leaf;
  for (const p of path) { node = idx & 1 ? hash2(b32(p), node) : hash2(node, b32(p)); idx >>= 1; }
  return toHex(node);
}

// ------------------------------------------------------------------ Superstes messages (match SuperstesAccount.sol)
export const TAGS = Object.freeze({
  EXECUTE: tagOf("Superstes.Execute.v1"),
  SET_POLICY: tagOf("Superstes.SetPolicy.v1"),
  SET_PAUSED: tagOf("Superstes.SetPaused.v1"),
  ROTATE_AGENT: tagOf("Superstes.RotateAgent.v1"),
  ROTATE_OWNER: tagOf("Superstes.RotateOwner.v1"),
  WITHDRAW: tagOf("Superstes.Withdraw.v1"),
  OWNER_SWAP: tagOf("Superstes.OwnerSwap.v1"), // payload = actionHash(action), signed by the OWNER tree
});

export const digest = (tag, chainId, account, nonce, leaf, payloadHash) =>
  toHex(keccak(encodeWords(b32(tag), uintWord(chainId), addrWord(account), uintWord(nonce), uintWord(leaf), b32(payloadHash))));

export const actionHash = (a) =>
  toHex(keccak(encodeWords(addrWord(a.tokenIn), addrWord(a.tokenOut), uintWord(a.fee), uintWord(a.amountIn), uintWord(a.minOut), uintWord(a.deadline))));

/** keccak256(abi.encode(quote, router, maxPerAction, maxPerDay, maxPerWeek, maxSlippageBps, keccak(packed tokens), keccak(packed fees))) */
export function policyHash(p, tokens, fees) {
  if (!Array.isArray(fees) || fees.length !== tokens.length) throw new Error("policyHash: one pinned fee per token");
  const tokensHash = keccak(concat(...tokens.map(addrWord)));
  const feesHash = keccak(concat(...fees.map((f) => uintWord(f))));
  return toHex(keccak(encodeWords(addrWord(p.quote), addrWord(p.router), uintWord(p.maxPerAction), uintWord(p.maxPerDay), uintWord(p.maxPerWeek), uintWord(p.maxSlippageBps), tokensHash, feesHash)));
}
export const pausedHash = (on) => toHex(keccak(boolWord(on)));
export const rotateHash = (k) => toHex(keccak(encodeWords(b32(k.root), b32(k.pubSeed), uintWord(k.height))));
export const withdrawHash = (token, to, amount) => toHex(keccak(encodeWords(addrWord(token), addrWord(to), uintWord(amount))));

export function randomSeed() {
  const s = new Uint8Array(32);
  globalThis.crypto.getRandomValues(s);
  return s;
}
