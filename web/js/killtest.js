import { $, api, post, esc, short, num, units, utc, toast, busy } from "./site.js";

async function load() {
  const k = await api("/api/killtest");
  $("#mainnet").textContent = k.mainnet;
  if (!k.account) { $("#k-acct").textContent = "The fork is starting; the demo account appears in a minute."; return setTimeout(load, 8000); }
  $("#k-acct").textContent = k.account;
  $("#k-key").textContent = k.relayer.privateKey;
  $("#k-relayer").textContent = k.relayer.address;
  $("#k-rules").textContent = k.rules;
  $("#k-bal").textContent = k.state ? k.state.balances.map((b) => `${units(b.raw, b.decimals)} ${b.symbol}`).join(" · ") : "fork offline";
  $("#k-att").textContent = num(k.counts.attempts);
  $("#k-rev").textContent = num(k.counts.reverted);
  $("#k-succ").textContent = num(k.counts.succeeded);
  $("#k-list").innerHTML = k.recent.length ? k.recent.map((a) => `<tr><td class="num">${utc(a.at)}</td><td>${esc(a.label)}</td><td><span class="pill ${a.status === "reverted" ? "ok" : "bad"}">${esc(a.status)}</span> ${esc(a.reason || "")}</td><td class="num">${num(a.gasUsed)}</td><td class="mono">${esc(short(a.tx, 6))}</td></tr>`).join("") : "<tr><td colspan='5'>No attempts yet. Press the button.</td></tr>";
}

busy($("#b-drain"), async () => {
  $("#b-drain").textContent = "Sending 3 signed transactions…";
  const r = await post("/api/killtest/drain");
  toast(`${r.attempts.filter((a) => a.status === "reverted").length} of ${r.attempts.length} reverted. Balance still ${r.balanceAfterUsdg} USDG.`);
  await load();
});
const one = (body) => async () => { const r = await post("/api/killtest/forged", body()); toast(`${r.attempt.status}: ${r.attempt.reason || ""}`, r.attempt.status !== "reverted"); await load(); };
busy($("#b-reuse"), one(() => ({ mode: "reuse" })));
busy($("#b-random"), one(() => ({ mode: "random" })));
busy($("#b-paste"), one(() => {
  let sig, path;
  try { sig = JSON.parse($("#f-sig").value); path = JSON.parse($("#f-path").value || "[]"); } catch { throw new Error("Signature and path must be JSON lists"); }
  return { mode: "paste", sig, path, leaf: Number($("#f-leaf").value) };
}));
load().catch((e) => toast(e.message, true));
