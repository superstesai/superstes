// Prints the two admin secrets for .env or /etc/obsign/site.env: `node scripts/admin-hash.mjs <password>`.
// Use the same scrypt settings as server/admin.mjs (64-byte key, 16-byte salt).
import crypto from "node:crypto";

const pw = process.argv[2];
if (!pw || pw.length < 12) {
  console.error("usage: node scripts/admin-hash.mjs <password of 12+ characters>");
  process.exit(1);
}
const salt = crypto.randomBytes(16);
console.log(`ADMIN_HASH=scrypt:${salt.toString("hex")}:${crypto.scryptSync(pw, salt, 64).toString("hex")}`);
console.log(`SESSION_SECRET=${crypto.randomBytes(32).toString("hex")}`);
