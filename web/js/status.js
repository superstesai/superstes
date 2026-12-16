import { $, api, esc, utc, ago } from "./site.js";
async function load() {
  const s = await api("/api/status");
  $("#s-rows").innerHTML = s.sources.map((x) => `<tr><td>${esc(x.name)}</td><td><span class="pill ${x.ok ? "ok" : "bad"}">${x.ok ? "ok" : "down"}</span></td><td>${x.lastUpdate ? `${utc(x.lastUpdate)}<br><span class="dim">${ago(x.lastUpdate)}</span>` : "–"}</td><td><pre class="mini">${esc(JSON.stringify({ ...(x.error ? { error: x.error } : {}), ...x.detail, ...(x.state ? { failover: x.state } : {}) }, null, 1))}</pre></td></tr>`).join("");
}
load().catch((e) => ($("#s-rows").innerHTML = `<tr><td colspan="4">${esc(e.message)}</td></tr>`));
setInterval(() => load().catch(() => {}), 30000);
