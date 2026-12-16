// GET /api/ornaments: the real post-quantum numbers behind the home page ornaments (BRIEF-UI2). Everything comes from
// the fork and the journal; nothing is estimated. Cached 15 s.
//   hero   the kill-test demo account's agent key tree: 1,024 one-time keys, which are used, the next one
//   eye    the WOTS+ digits of the last real trade signature: 67 hash chains, each walked to that depth
//   tree   the Merkle path of that signature: leaf index, the 10 auth-path hashes, the root on-chain, the tx
//   kill   attempts, reverts, drained, the last revert reasons (fork receipts)
//   finale attacks reverted, days the demo agent has traded (fork time), leaves left
import * as fork from "./fork.mjs";
import * as runtime from "./agent/runtime.mjs";
import * as journal from "./agent/journal.mjs";
import * as killtest from "./killtest.mjs";
import { CHAIN_ID } from "./config.mjs";
import { TAGS, digest, actionHash, digits, rootFromSig } from "../lib/wots.mjs";

let cache = { at: 0, body: null };
const short = (h) => (h ? `${h.slice(0, 10)}…${h.slice(-6)}` : null);

function lastSignature() {
  // the latest trade on the fork whose account is still on this fork
  const t = journal.entries({ kinds: ["trade"], limit: 50 }).find((x) => x.sig && x.action && runtime.getAccount(x.account)?.status !== "lost");
  if (!t) return null;
  const a = { ...t.action, amountIn: BigInt(t.action.amountIn), minOut: BigInt(t.action.minOut), deadline: BigInt(t.action.deadline) };
  const msg = digest(TAGS.EXECUTE, CHAIN_ID, t.account, BigInt(t.nonce), BigInt(t.leaf), actionHash(a));
  const r = runtime.getAccount(t.account);
  // the digits shown are only worth showing if this message is what was signed: recompute the root from the signature
  let verified = false;
  try { verified = !!r && rootFromSig(msg, t.sig, r.agent.pubSeed, t.leaf, t.authPath).toLowerCase() === String(r.agent.root).toLowerCase(); } catch { verified = false; }
  if (!verified) return null;
  return { verified, account: t.account, leaf: t.leaf, tx: t.tx, gasUsed: t.gasUsed, forkTime: t.forkTime, msg, digits: digits(msg), authPath: (t.authPath || []).map(short), root: r?.agent?.root || null, height: r?.agent?.height || 10 };
}

async function build() {
  const out = { at: Math.floor(Date.now() / 1000), network: "local fork of Robinhood Chain", hero: null, eye: null, tree: null, kill: null, finale: null };
  const demo = killtest.demoAccount();
  if (demo && demo.status !== "lost" && fork.state.status === "ready") {
    const s = await runtime.accountState(demo.address);
    const total = s.onchain.agentLeavesTotal, left = s.onchain.agentLeavesLeft;
    // which leaves: the journal's signed (and burned) leaves of this key epoch, checked against the chain's count
    const used = [...new Set(journal.entries({ account: demo.address, limit: 500 }).filter((x) => x.leaf != null && (x.kind === "trade" || x.kind === "error")).map((x) => x.leaf))].sort((a, b) => a - b);
    out.hero = { account: demo.address, total, used: total - left, usedLeaves: used.slice(0, total), next: demo.runtime?.nextLeaf ?? used.length, epoch: s.onchain.agentEpoch, root: demo.agent.root };
    const k = await killtest.payload();
    out.kill = { account: demo.address, counts: k.counts, recent: (k.recent || []).slice(0, 6).map(({ label, status, reason, tx, at }) => ({ label, status, reason, tx, at })) };
    const trades = journal.entries({ account: demo.address, kinds: ["trade"], limit: 500 });
    const first = trades.at(-1), now = s.onchain.forkTime;
    out.finale = { reverted: k.counts.reverted, drained: k.counts.succeeded, attempts: k.counts.attempts, trades: trades.length, daysTrading: first?.forkTime ? Math.max(0, Math.floor((now - first.forkTime) / 86400)) : 0, leavesLeft: left, leavesTotal: total };
  }
  const sig = lastSignature();
  if (sig) {
    out.eye = { verified: true, chains: 67, w: 16, digits: sig.digits, leaf: sig.leaf, tx: sig.tx, account: sig.account };
    out.tree = { verified: true, leaf: sig.leaf, height: sig.height, authPath: sig.authPath, root: sig.root, rootShort: short(sig.root), tx: sig.tx, account: sig.account, gasUsed: sig.gasUsed };
  }
  return out;
}

export async function payload() {
  if (cache.body && Date.now() - cache.at < 15_000) return cache.body;
  const body = await build();
  cache = { at: Date.now(), body };
  return body;
}
