// Append-only decision journal (data/journal.jsonl). One JSON line per decision with its reason. Lines are never
// rewritten; each carries a hash of the previous line so an edit in the middle is detectable (`verifyJournal`).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DATA, now } from "../config.mjs";

const FILE = process.env.JOURNAL_FILE || path.join(DATA, "journal.jsonl");
let rows = [];
let last = "0".repeat(16);
let seq = 0;
const h = (s) => crypto.createHash("sha256").update(s).digest("hex").slice(0, 16);

export function loadJournal() {
  rows = [];
  if (fs.existsSync(FILE)) for (const l of fs.readFileSync(FILE, "utf8").split("\n")) if (l.trim()) { try { rows.push(JSON.parse(l)); last = h(l); } catch { /* torn line */ } }
  seq = rows.length ? rows.at(-1).seq : 0;
  // a crash mid-append can leave a torn last line: start the next append on a fresh line (AUDIT-1 C-M7)
  if (fs.existsSync(FILE)) { const t = fs.readFileSync(FILE, "utf8"); if (t.length && !t.endsWith("\n")) fs.appendFileSync(FILE, "\n"); }
  return rows.length;
}

const big = (_, v) => (typeof v === "bigint" ? v.toString() : v);
export function append(entry) {
  const row = { seq: ++seq, at: now(), prev: last, ...entry };
  const line = JSON.stringify(row, big);
  fs.appendFileSync(FILE, line + "\n");
  last = h(line);
  rows.push(JSON.parse(line));
  if (rows.length > 20000) rows = rows.slice(-10000);
  return row;
}

export const entries = ({ account, limit = 100, kinds } = {}) => {
  const a = account?.toLowerCase();
  const out = [];
  for (let i = rows.length - 1; i >= 0 && out.length < limit; i--) {
    const r = rows[i];
    if (a && r.account?.toLowerCase() !== a) continue;
    if (kinds && !kinds.includes(r.kind)) continue;
    out.push(r);
  }
  return out;
};

export function verifyJournal() {
  if (!fs.existsSync(FILE)) return { ok: true, lines: 0 };
  let prev = "0".repeat(16), n = 0;
  for (const l of fs.readFileSync(FILE, "utf8").split("\n")) {
    if (!l.trim()) continue;
    let r;
    try { r = JSON.parse(l); } catch { return { ok: false, lines: n, brokenAt: `torn line after ${n} entries` }; }
    if (r.prev !== prev) return { ok: false, lines: n, brokenAt: r.seq };
    prev = h(l);
    n++;
  }
  return { ok: true, lines: n };
}
