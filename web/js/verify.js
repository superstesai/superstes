import { $, api, esc, short, num, utc, busy } from "./site.js";
const v = await api("/api/verify");
const d = v.deploy;
$("#v-deploy").innerHTML = d ? `<table><tbody><tr><td>SuperstesFactory</td><td class="mono break">${esc(d.factory)}</td></tr><tr><td>Deploy tx</td><td class="mono break">${esc(d.tx)}</td></tr><tr><td>Deploy gas</td><td class="num">${num(d.gasUsed)}</td></tr><tr><td>Fork of mainnet block</td><td class="num">${num(d.forkBlock)}</td></tr><tr><td>Router (Uniswap SwapRouter02)</td><td class="mono break">${esc(d.router)}</td></tr><tr><td>Quote token (USDG)</td><td class="mono break">${esc(d.quote)}</td></tr><tr><td>Deployed</td><td>${utc(d.deployedAt)}</td></tr></tbody></table>` : "<p>The fork is not running.</p>";
$("#v-gas").textContent = v.gas || "Not generated yet: run node scripts/verify-artifacts.mjs";
$("#v-unit").textContent = v.forgeUnit || "Not generated yet";
$("#v-fork").textContent = v.forgeFork || "Not generated yet";
$("#v-npm").textContent = v.npm || "Not generated yet";
$("#v-addr").innerHTML = (v.verifiedAddresses || []).map((x) => `<tr><td>${esc(x.what)}</td><td class="mono">${esc(short(x.address, 8))}</td><td><span class="pill ${x.ok ? "ok" : "bad"}">${x.ok ? "ok" : "failed"}</span> <span class="dim">${esc(x.value || "")}</span></td></tr>`).join("");
$("#v-src").innerHTML = v.sources.map((s) => `<li><a href="/source/${esc(s)}">${esc(s)}</a></li>`).join("");
$("#v-trades").innerHTML = v.trades.length ? v.trades.map((t) => `<tr><td>${esc(t.rule)}</td><td class="num">${t.leaf}</td><td class="num">${t.authPathLen}</td><td class="num">${num(t.gasUsed)}</td><td class="mono">${esc(short(t.tx, 6))}</td><td><button class="ghost" data-tx="${esc(t.tx)}">Trace</button></td></tr>`).join("") : "<tr><td colspan='6'>No trades yet.</td></tr>";
for (const b of document.querySelectorAll("button[data-tx]")) busy(b, async () => {
  const t = await api("/api/verify/trace?tx=" + b.dataset.tx);
  const lines = [];
  const walk = (c, d) => { lines.push(`${"  ".repeat(d)}${c.type} ${c.to} ${c.input} gas ${c.gasUsed}${c.error ? " ERROR " + c.error : ""}`); (c.calls || []).forEach((x) => walk(x, d + 1)); };
  walk(t, 0);
  $("#v-trace").hidden = false;
  $("#v-trace").textContent = `callTracer, tx ${b.dataset.tx}\n` + lines.join("\n");
});
