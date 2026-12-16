// /wallet: the account as a post-quantum wallet, with or without the agent. The owner key tree is made HERE and kept in
// this browser (localStorage, fork demo) and in an encrypted backup file the owner downloads; it never reaches the
// server. Every owner action (send, swap, agent on/off, key rotation) asks the server to prepare it, checks the
// prepared arguments against what the user asked, recomputes the payload hash, then signs with an unused owner leaf.
import { $, $$, api, post, esc, short, num, utc, toast, busy } from "./site.js";
import * as w from "/lib/wots.mjs";

const CHAIN_ID = 4663;
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const LS = "fork.owner.", BURNED = "fork.burned.";
const TAG_OF = { setPaused: w.TAGS.SET_PAUSED, withdraw: w.TAGS.WITHDRAW, swap: w.TAGS.OWNER_SWAP, rotateOwner: w.TAGS.ROTATE_OWNER };
const PREFERRED = ["NVDA", "TSLA", "AAPL", "MSFT", "AMZN", "GOOGL", "META", "NFLX"];
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); return true; } catch { return false; } },
  del: (k) => { try { localStorage.removeItem(k); } catch { /* storage off */ } },
  keys: (p) => { const o = []; try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith(p)) o.push(k.slice(p.length)); } } catch { /* storage off */ } return o; },
};
let TOKENS = {};
let A = null, seed = null, tree = null, state = null;
const say = (m) => { const s = $("#w-status"); s.hidden = false; s.textContent = m; };

// ------------------------------------------------------------------ the default wallet policy (no agent schedule)
async function walletPolicy() {
  const t = await api("/api/tokens");
  TOKENS = Object.fromEntries(t.tokens.map((x) => [x.symbol, x]));
  const ok = t.tokens.filter((x) => x.verifiedOnFork !== false).map((x) => x.symbol);
  const tokens = [...PREFERRED.filter((s) => ok.includes(s)), ...ok.filter((s) => !PREFERRED.includes(s))].slice(0, 6);
  return { version: 1, quote: "USDG", tokens, caps: { perActionUsd: 500, perDayUsd: 1000, perWeekUsd: 3000, maxSlippageBps: 150 }, schedule: [], stops: [], notes: ["wallet: no agent schedule; owner swaps use the same caps"] };
}
walletPolicy().then((p) => { $("#w-default").textContent = `${p.tokens.join(", ")}; $${p.caps.perActionUsd}/swap, $${p.caps.perDayUsd}/day, $${p.caps.perWeekUsd}/week`; }).catch(() => {});

function fillMine() {
  const m = store.keys(LS).filter((a) => /^0x[0-9a-fA-F]{40}$/.test(a));
  $("#w-mine").innerHTML = m.length ? m.map((a) => `<option value="${esc(a)}">${esc(short(a, 8))}</option>`).join("") : "<option value=''>None in this browser yet</option>";
}
fillMine();

// ------------------------------------------------------------------ create / recover / open
busy($("#w-create"), async () => {
  const st = $("#w-create-status");
  st.textContent = "Making your owner key tree in this browser (64 one-time keys)…";
  await new Promise((r) => setTimeout(r, 30));
  const s = w.randomSeed();
  const t = w.buildTree(s, 6);
  store.set("fork.pending." + t.root, w.toHex(s)); // kept before the request (AUDIT-1 C-M8)
  st.textContent = "Deploying your account on the fork; the server builds the agent's key tree (about 10 s)…";
  const policy = await walletPolicy();
  const r = await post("/api/fork/accounts", { owner: { root: t.root, pubSeed: t.pubSeed, height: 6 }, rules: { text: "wallet: manual, no agent schedule", policy, compiler: "wallet (no agent rules)" }, label: "wallet" });
  store.set(LS + r.account.address, w.toHex(s));
  store.del("fork.pending." + t.root);
  st.textContent = `Created ${short(r.account.address, 8)}, gas ${num(r.account.createGas)}. Download the encrypted backup next.`;
  fillMine();
  await open(r.account.address);
  $("#w-pass").focus();
});
busy($("#w-open"), async () => { if ($("#w-mine").value) await open($("#w-mine").value); });
busy($("#w-recover"), async () => {
  const f = $("#w-file").files[0];
  if (!f) throw new Error("Choose your backup file");
  const b = JSON.parse(await f.text());
  if (b.kind !== "superstes-owner-backup" || !/^0x[0-9a-fA-F]{40}$/.test(b.account)) throw new Error("This is not a Superstes owner backup");
  const s = await decrypt(b, $("#w-pass-r").value);
  const t = w.buildTree(s, b.height);
  const acct = await api("/api/accounts/" + b.account);
  if (!same(t.root, acct.owner.root)) throw new Error("This key is not the account's current owner key (was it rotated after this backup?)");
  store.set(LS + b.account, w.toHex(s));
  fillMine();
  toast("Recovered: the owner key matches the account's root");
  await open(b.account);
});

async function open(addr) {
  A = addr;
  const hex = store.get(LS + addr);
  if (!hex) throw new Error("The owner key for this account is not in this browser");
  seed = w.fromHex(hex);
  $("#w-main").hidden = false;
  await refresh();
  tree = w.buildTree(seed, state.owner.height);
  if (!same(tree.root, state.owner.root)) say("The owner key in this browser does not match this account's current owner root. Recover it from a newer backup.");
  qr(A);
  $("#w-main").scrollIntoView({ block: "start" });
}

// ------------------------------------------------------------------ state
async function refresh() {
  const [s, b] = await Promise.all([api("/api/accounts/" + A), api("/api/wallet/balances?address=" + A)]);
  state = s;
  const o = s.onchain;
  $("#h-acct").textContent = s.address;
  $("#w-meta").textContent = `Created ${utc(s.createdAt)} · owner key in this browser · ${s.summary}`;
  if (!o) { $("#w-bal").innerHTML = "<tr><td colspan='3'>This account is not on the current fork (the fork was restarted).</td></tr>"; return; }
  $("#w-agent-state").textContent = o.paused ? "agent off (paused on-chain)" : s.rules.policy.schedule.length ? "agent on" : "agent on, no rules yet";
  $("#w-agent-state").className = "pill " + (o.paused ? "" : "ok");
  $("#w-agent-toggle").textContent = o.paused ? "Switch the agent on" : "Switch the agent off";
  $("#w-bal").innerHTML = b.balances.map((x) => `<tr><td>${esc(x.symbol)}</td><td class="num">${fmt(x.raw, x.decimals)}</td><td class="num">${x.usd != null ? "$" + x.usd.toFixed(2) : "–"}</td></tr>`).join("");
  $("#s-token").innerHTML = b.balances.filter((x) => BigInt(x.raw) > 0n).map((x) => `<option value="${esc(x.symbol)}" data-dec="${x.decimals}">${esc(x.symbol)}</option>`).join("") || "<option value=''>Nothing to send yet</option>";
  $("#x-sym").innerHTML = s.rules.policy.tokens.map((t) => `<option>${esc(t)}</option>`).join("");
  $("#k-owner").innerHTML = meter(o.ownerLeavesLeft, 1 << s.owner.height, `epoch ${o.ownerEpoch}`);
  $("#k-agent").innerHTML = meter(o.agentLeavesLeft, o.agentLeavesTotal, `epoch ${o.agentEpoch}`);
  for (const i of $$(".meter-bar i[data-w]")) i.style.width = i.dataset.w + "%";
  const sigs = s.journal.filter((j) => j.leaf != null && (j.kind === "trade" || j.kind === "owner")).slice(0, 8);
  $("#k-sigs").innerHTML = sigs.length ? sigs.map((j) => `<tr><td class="num">${utc(j.forkTime)}</td><td>${esc(j.kind === "owner" ? "owner " + (j.op || "") : "agent trade")}</td><td>${j.kind === "owner" ? "owner" : "agent"}</td><td class="num">#${j.leaf}</td><td class="mono">${j.tx ? `<a href="/verify?tx=${esc(j.tx)}">${esc(short(j.tx, 6))}</a>` : ""}</td></tr>`).join("") : "<tr><td colspan='5' class='dim'>No signatures yet.</td></tr>";
}
const fmt = (raw, dec) => { const v = Number(raw) / 10 ** dec; return v === 0 ? "0" : v.toLocaleString("en-US", { maximumSignificantDigits: 6 }); };
const meter = (left, total, note) => `<div class="meter" role="meter" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${left}" aria-label="one-time keys left"><span class="meter-l">${esc(note)}</span><span class="meter-bar"><i data-w="${Math.round((left / total) * 100)}"></i></span><span class="meter-n mono">${num(left)} / ${num(total)}</span></div>`;

function qr(text) {
  const q = window.qrcode(0, "M");
  q.addData(text);
  q.make();
  const n = q.getModuleCount(), svg = $("#w-qr");
  svg.setAttribute("viewBox", `-2 -2 ${n + 4} ${n + 4}`);
  let d = "";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
  svg.innerHTML = `<rect x="-2" y="-2" width="${n + 4}" height="${n + 4}" fill="#d9d4cc"/><path d="${d}" fill="#0a0a0a"/>`;
}

// ------------------------------------------------------------------ owner signatures (made here)
async function sign(op, params, check) {
  if (!seed || !tree) throw new Error("Open a wallet first");
  const it = await post(`/api/fork/accounts/${A}/owner-intent`, { op, params });
  check(it.args);
  const x = it.args;
  const local = op === "setPaused" ? w.pausedHash(x.on)
    : op === "withdraw" ? w.withdrawHash(x.token, x.to, BigInt(x.amount))
    : op === "swap" ? w.actionHash({ ...x.action, amountIn: BigInt(x.action.amountIn), minOut: BigInt(x.action.minOut), deadline: BigInt(x.action.deadline) })
    : w.rotateHash(x.key);
  if (local !== it.payloadHash) throw new Error("The server's payload does not match what this browser computed. Not signing.");
  const burned = JSON.parse(store.get(BURNED + A) || "[]");
  let leaf = 0;
  while (it.usedOwnerLeaves.includes(leaf) || burned.includes(leaf)) leaf++;
  if (leaf >= 1 << tree.height) throw new Error("All owner keys are used: rotate the owner key tree");
  store.set(BURNED + A, JSON.stringify([...burned, leaf])); // burned before the signature exists
  const msg = w.digest(TAG_OF[op], CHAIN_ID, A, it.ownerNonce, leaf, local); // tag and chain id from this code
  say(`Signing ${op} with owner key ${leaf} in this browser…`);
  await new Promise((r) => setTimeout(r, 20));
  const sig = w.signLeaf(seed, leaf, msg);
  // submit exactly what was signed: for a swap that is the prepared action (AUDIT-2 H1)
  const sent = op === "swap" ? { ...params, action: x.action } : params;
  const r = await post(`/api/fork/accounts/${A}/owner`, { op, params: sent, leaf, sig, path: w.authPath(tree, leaf) });
  say(`${op}: done. Owner key ${leaf}, auth path ${tree.height} hashes, gas ${num(r.gasUsed)}, tx ${short(r.tx, 8)}.`);
  return r;
}
const refuse = (why) => { throw new Error(`The prepared transaction differs from what you asked (${why}). Not signing.`); };

busy($("#w-agent-toggle"), async () => {
  const on = !state.onchain.paused; // pause = agent off
  await sign("setPaused", { on }, (x) => { if (x.on !== on) refuse("pause flag"); });
  await refresh();
});
busy($("#s-go"), async () => {
  const opt = $("#s-token").selectedOptions[0];
  if (!opt?.value) throw new Error("Nothing to send");
  const dec = +opt.dataset.dec, to = $("#s-to").value.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(to)) throw new Error("Enter the recipient address (0x + 40 hex)");
  const raw = toRaw($("#s-amt").value, dec);
  const want = opt.value === "ETH" ? "0x0000000000000000000000000000000000000000" : opt.value === "USDG" ? USDG : TOKENS[opt.value]?.address;
  await sign("withdraw", { token: opt.value, to, amountRaw: raw }, (x) => { if (!same(x.token, want)) refuse("token"); if (!same(x.to, to)) refuse("recipient"); if (String(x.amount) !== raw) refuse("amount"); });
  await refresh();
});
busy($("#x-go"), async () => {
  const side = $("#x-side").value, sym = $("#x-sym").value, usd = Number($("#x-usd").value);
  if (!(usd >= 1 && usd <= 5000)) throw new Error("Amount in USD: 1..5000");
  const t = TOKENS[sym];
  await sign("swap", { side, symbol: sym, amountUsd: usd }, (x) => {
    const a = x.action;
    const [tin, tout] = side === "buy" ? [USDG, t.address] : [t.address, USDG];
    if (!same(a.tokenIn, tin) || !same(a.tokenOut, tout)) refuse("tokens");
    if (Number(a.fee) !== t.fee) refuse("pool");
    if (side === "buy" && a.amountIn !== String(Math.round(usd * 1e6))) refuse("amount");
    if (!(BigInt(a.minOut) > 0n)) refuse("minimum out");
  });
  await refresh();
});
busy($("#k-rotate"), async () => {
  const s = w.randomSeed();
  const t = w.buildTree(s, 6);
  store.set("fork.pending-owner." + A, w.toHex(s)); // the new seed exists before the switch is signed
  await sign("rotateOwner", { key: { root: t.root, pubSeed: t.pubSeed, height: 6 } }, (x) => { if (!same(x.key.root, t.root) || !same(x.key.pubSeed, t.pubSeed) || x.key.height !== 6) refuse("new key"); });
  store.set(LS + A, w.toHex(s));
  store.del("fork.pending-owner." + A);
  store.del(BURNED + A); // a new owner tree starts a fresh bitmap
  seed = s; tree = t;
  say("Owner key rotated: the old tree can no longer sign. Download a new backup now; the old file no longer opens this account.");
  await refresh();
  $("#w-pass").focus();
});
function toRaw(v, dec) {
  const [i, f = ""] = String(v).trim().split(".");
  if (!/^\d+$/.test(i || "") || !/^\d*$/.test(f) || f.length > dec) throw new Error("Enter an amount like 10 or 2.5");
  const raw = (BigInt(i) * 10n ** BigInt(dec) + BigInt((f || "0").padEnd(dec, "0"))).toString();
  if (raw === "0") throw new Error("Amount must be more than 0");
  return raw;
}

// ------------------------------------------------------------------ receive (fork faucet)
for (const b of $$("[data-faucet]")) busy(b, async () => {
  const [asset, amount] = b.dataset.faucet.split(":");
  await post("/api/fork/faucet", { address: A, asset, amount: Number(amount) });
  toast(`+${amount} ${asset} on the fork`);
  await refresh();
});

// ------------------------------------------------------------------ backup (encrypted in this browser)
const enc = new TextEncoder();
const hex = (u) => [...new Uint8Array(u)].map((x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));
async function keyFrom(pass, salt, iterations) {
  const base = await crypto.subtle.importKey("raw", enc.encode(pass), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
busy($("#w-backup"), async () => {
  const pass = $("#w-pass").value;
  if (pass.length < 12) throw new Error("Use a passphrase of at least 12 characters");
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyFrom(pass, salt, 600_000), seed);
  const file = { kind: "superstes-owner-backup", v: 1, account: A, chainId: CHAIN_ID, root: tree.root, pubSeed: tree.pubSeed, height: tree.height, kdf: { name: "PBKDF2", hash: "SHA-256", iterations: 600_000, salt: hex(salt) }, cipher: { name: "AES-GCM", iv: hex(iv), ct: hex(ct) }, createdAt: new Date().toISOString() };
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([JSON.stringify(file, null, 1)], { type: "application/json" })), download: `superstes-owner-${A.slice(2, 10)}.json` });
  document.body.append(a); a.click(); a.remove();
  $("#w-pass").value = "";
  toast("Backup downloaded. Keep the file and the passphrase apart.");
});
async function decrypt(b, pass) {
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unhex(b.cipher.iv) }, await keyFrom(pass, unhex(b.kdf.salt), b.kdf.iterations), unhex(b.cipher.ct));
    return new Uint8Array(pt);
  } catch { throw new Error("Wrong passphrase, or the file was changed"); }
}

// ------------------------------------------------------------------ lifeboat: ECDSA wallet -> this account
let eoa = null, before = null;
const eth = () => window.ethereum;
busy($("#b-connect"), async () => {
  if (!A) throw new Error("Open your wallet first");
  if (!eth()) throw new Error("No browser wallet found. On the fork, any EIP-1193 wallet set to RPC http://127.0.0.1:5521, chain id 4663, works.");
  [eoa] = await eth().request({ method: "eth_requestAccounts" });
  const chain = parseInt(await eth().request({ method: "eth_chainId" }), 16);
  if (chain !== CHAIN_ID) {
    try { await eth().request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x" + CHAIN_ID.toString(16) }] }); } catch { throw new Error(`The wallet is on chain ${chain}; switch it to the fork (chain id ${CHAIN_ID}).`); }
  }
  $("#b-conn").textContent = `Connected ${short(eoa, 6)}`;
  await boat();
});
async function boat() {
  const [e, me] = await Promise.all([api("/api/wallet/balances?address=" + eoa), api("/api/wallet/balances?address=" + A)]);
  const movable = e.balances.filter((x) => x.symbol !== "ETH" && BigInt(x.raw) > 0n);
  $("#b-pick").hidden = false;
  $("#b-rows").innerHTML = movable.length
    ? movable.map((x, i) => `<tr><td><input type="checkbox" id="bm-${i}" data-token="${esc(x.address)}" data-raw="${esc(x.raw)}" data-sym="${esc(x.symbol)}" ${x.symbol !== "USDG" ? "checked" : ""} aria-label="Move ${esc(x.symbol)}"></td><td><label for="bm-${i}">${esc(x.symbol)}</label></td><td class="num">${fmt(x.raw, x.decimals)}</td><td class="num">${x.usd != null ? "$" + x.usd.toFixed(2) : "–"}</td></tr>`).join("")
    : `<tr><td colspan="4">No tokens in this wallet. <button type="button" class="ghost" id="b-seed">Fork faucet: give it 0.5 NVDA and 100 USDG</button></td></tr>`;
  $("#b-seed")?.addEventListener("click", async () => { await post("/api/fork/faucet", { address: eoa, asset: "NVDA", amount: 0.5 }); await post("/api/fork/faucet", { address: eoa, asset: "USDG", amount: 100 }); await boat(); });
  $("#b-view").hidden = false;
  before ||= { exp: e.totalUsd, prot: me.totalUsd };
  const arrow = (a, b) => (Math.abs(a - b) < 0.005 ? "$" + b.toFixed(2) : `$${a.toFixed(2)} → $${b.toFixed(2)}`);
  $("#b-exp").textContent = arrow(before.exp, e.totalUsd);
  $("#b-exp-note").textContent = e.exposed ? `exposed: this address has signed ${e.nonce} transaction(s), its public key is on chain` : "not yet exposed (no outgoing transaction yet); its first one will publish the key";
  $("#b-prot").textContent = arrow(before.prot, me.totalUsd);
}
busy($("#b-move"), async () => {
  const picks = $$("#b-rows input:checked");
  if (!picks.length) throw new Error("Select at least one token");
  for (const p of picks) {
    const data = "0xa9059cbb" + A.slice(2).toLowerCase().padStart(64, "0") + BigInt(p.dataset.raw).toString(16).padStart(64, "0");
    say(`Moving ${p.dataset.sym}: confirm in your wallet…`);
    const tx = await eth().request({ method: "eth_sendTransaction", params: [{ from: eoa, to: p.dataset.token, data }] });
    for (let i = 0; i < 60; i++) { const rc = await eth().request({ method: "eth_getTransactionReceipt", params: [tx] }); if (rc) { if (rc.status !== "0x1") throw new Error(`${p.dataset.sym} transfer reverted`); break; } await new Promise((r) => setTimeout(r, 500)); }
  }
  say("Moved. These tokens now answer only to your hash signature.");
  await boat();
  await refresh();
});

const want = new URLSearchParams(location.search).get("account");
if (want && store.get(LS + want)) open(want).catch((e) => toast(e.message, true));
