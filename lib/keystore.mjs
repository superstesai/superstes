// Encrypted-at-rest key seeds (Node). scrypt(passphrase) -> AES-256-GCM. The file holds only ciphertext, salt, nonce,
// the public root and a fingerprint; the seed itself never leaves memory unencrypted and is never logged.
import crypto from "node:crypto";

const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const MIN_PASSPHRASE = 12;

export function fingerprint(seed) {
  return crypto.createHash("sha256").update(Buffer.from(seed)).update("superstes.fp").digest("hex").slice(0, 8);
}

export function encryptSeed(seed, passphrase, meta = {}) {
  if (typeof passphrase !== "string" || passphrase.length < MIN_PASSPHRASE) throw new Error(`passphrase must be at least ${MIN_PASSPHRASE} characters`);
  if (!(seed instanceof Uint8Array) || seed.length !== 32) throw new Error("seed must be 32 bytes");
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(passphrase, salt, 32, SCRYPT);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from("superstes.seed.v1"));
  const ct = Buffer.concat([c.update(Buffer.from(seed)), c.final()]);
  key.fill(0);
  return { v: 1, kdf: "scrypt", N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, cipher: "aes-256-gcm", salt: salt.toString("hex"), iv: iv.toString("hex"), ct: ct.toString("hex"), tag: c.getAuthTag().toString("hex"), fingerprint: fingerprint(seed), ...meta };
}

export function decryptSeed(file, passphrase) {
  if (!file || file.v !== 1 || file.cipher !== "aes-256-gcm") throw new Error("not a superstes key file");
  const key = crypto.scryptSync(String(passphrase || ""), Buffer.from(file.salt, "hex"), 32, { N: file.N, r: file.r, p: file.p, maxmem: SCRYPT.maxmem });
  const d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(file.iv, "hex"));
  d.setAAD(Buffer.from("superstes.seed.v1"));
  d.setAuthTag(Buffer.from(file.tag, "hex"));
  let out;
  try { out = Buffer.concat([d.update(Buffer.from(file.ct, "hex")), d.final()]); } catch { throw new Error("wrong passphrase or damaged key file"); } finally { key.fill(0); }
  return new Uint8Array(out);
}
