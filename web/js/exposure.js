import { $, api, esc, usd, num, utc } from "./site.js";
async function load() {
  const e = await api("/api/exposure");
  const m = e.method || {};
  $("#e-method").innerHTML = Object.entries(m).map(([k, v]) => `<dt class="label">${esc(k)}</dt><dd>${esc(v)}</dd>`).join("");
  if (e.pending) { $("#e-line").textContent = "The first sample is being measured (about 3 minutes after the server starts)."; return setTimeout(load, 20000); }
  const t = e.totals;
  $("#e-share").textContent = t.exposedSharePct + "%";
  $("#e-line").textContent = `of the sampled value (${usd(t.exposedValueUsd, 0)} of ${usd(t.sampleValueUsd, 0)}) is held by ECDSA accounts whose public key is already on chain. ${t.exposed} of ${t.eoa} sampled personal accounts have exposed keys. Sample: ${num(t.sampled)} holders of ${t.tokens} tokens, ${e.chain}, head block ${num(e.head)}, measured ${utc(e.measuredAt)} in ${Math.round(e.tookMs / 1000)} s.`;
  $("#e-rows").innerHTML = e.tokens.map((r) => r.error ? `<tr><td>${esc(r.symbol)}</td><td colspan="8" class="dim">${esc(r.error)}</td></tr>` : `<tr><td>${esc(r.symbol)}</td><td class="num">${r.sampled}</td><td class="num">${r.contracts}</td><td class="num">${r.eoa}</td><td class="num">${r.exposed}</td><td class="num">${usd(r.exposedValueUsd, 0)}</td><td class="num">${usd(r.sampleValueUsd, 0)}</td><td class="num">${usd(r.price)}</td><td class="num">${num(r.blocksScanned)}</td></tr>`).join("");
}
load().catch((e) => ($("#e-line").textContent = "Unavailable: " + e.message));
