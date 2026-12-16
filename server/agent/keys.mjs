// Agent (and demo-owner) key trees on the server. The 32-byte seed is generated here, encrypted at rest with the
// passphrase from SUPERSTES_KEY_PASSPHRASE (scrypt + AES-256-GCM), never logged and never returned by any API.
// Only the public tree (leaf pkHashes, root, pubSeed) is stored in the clear.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { Worker } from "node:worker_threads";
import { KEYS, ROOT } from "../config.mjs";
import { encryptSeed, decryptSeed, MIN_PASSPHRASE } from "../../lib/keystore.mjs";
import { treeFromJson, signLeaf, authPath, toHex } from "../../lib/wots.mjs";

/** The passphrase comes from the environment. If it is missing, one is generated once into .env (gitignored). */
export function passphrase(log = console.log) {
  let p = process.env.SUPERSTES_KEY_PASSPHRASE;
  if (p && p.length >= MIN_PASSPHRASE) return p;
  p = crypto.randomBytes(24).toString("base64url");
  fs.appendFileSync(path.join(ROOT, ".env"), `\nSUPERSTES_KEY_PASSPHRASE=${p}\n`, { mode: 0o600 });
  process.env.SUPERSTES_KEY_PASSPHRASE = p;
  log("[keys] SUPERSTES_KEY_PASSPHRASE was not set: generated one into .env (local fork use)");
  return p;
}

const safeId = (s) => { if (!/^[0-9a-zA-Zx._-]{1,80}$/.test(s)) throw new Error("bad key id"); return s; };

/** Build a tree in a worker thread (a 1,024-leaf tree is ~8 s of hashing). Resolves the public tree json. */
export function buildTreeAsync(seed, height) {
  return new Promise((ok, no) => {
    const w = new Worker(new URL("./keygen-worker.mjs", import.meta.url), { workerData: { seed, height } });
    w.once("message", (m) => (m.error ? no(new Error(m.error)) : ok(m.tree)));
    w.once("error", no);
  });
}

/** New key: random seed -> tree (worker) -> encrypted seed file + public tree file under `id` (e.g. a pending id). */
export async function newKey(id, kind, height) {
  safeId(id);
  const seed = new Uint8Array(crypto.randomBytes(32));
  const tree = await buildTreeAsync(seed, height);
  fs.writeFileSync(path.join(KEYS, `${id}.${kind}.key.json`), JSON.stringify(encryptSeed(seed, passphrase(), { kind, root: tree.root, height })), { mode: 0o600 });
  fs.writeFileSync(path.join(KEYS, `${id}.${kind}.tree.json`), JSON.stringify(tree));
  seed.fill(0);
  return { root: tree.root, pubSeed: tree.pubSeed, height };
}

export function renameKey(fromId, toId, kind) {
  for (const part of ["key", "tree"]) fs.renameSync(path.join(KEYS, `${safeId(fromId)}.${kind}.${part}.json`), path.join(KEYS, `${safeId(toId)}.${kind}.${part}.json`));
}
export function archiveKey(id, kind, suffix) {
  for (const part of ["key", "tree"]) {
    const f = path.join(KEYS, `${safeId(id)}.${kind}.${part}.json`);
    if (fs.existsSync(f)) fs.renameSync(f, path.join(KEYS, `${id}.${kind}-${suffix}.${part}.json`));
  }
}
export const hasKey = (id, kind) => fs.existsSync(path.join(KEYS, `${safeId(id)}.${kind}.key.json`));

const treeCache = new Map();
export function loadTree(id, kind) {
  const k = `${id}.${kind}`;
  if (!treeCache.has(k)) treeCache.set(k, treeFromJson(JSON.parse(fs.readFileSync(path.join(KEYS, `${safeId(id)}.${kind}.tree.json`), "utf8"))));
  return treeCache.get(k);
}
export const forgetTree = (id, kind) => treeCache.delete(`${id}.${kind}`);

/** Sign msgHash with leaf `leaf` of the stored key. Returns { sig, path } (the seed is decrypted, used and wiped). */
export function signWith(id, kind, leaf, msgHash) {
  const f = JSON.parse(fs.readFileSync(path.join(KEYS, `${safeId(id)}.${kind}.key.json`), "utf8"));
  const seed = decryptSeed(f, passphrase());
  try {
    const tree = loadTree(id, kind);
    const sig = signLeaf(seed, leaf, msgHash, tree.pubSeed);
    return { sig, path: authPath(tree, leaf) };
  } finally { seed.fill(0); }
}
export { toHex };
