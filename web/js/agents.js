import { $, api, esc, short, usd, num, utc } from "./site.js";
async function load() {
  const g = await api("/api/agents");
  $("#g-meta").textContent = `${g.count} account(s). Factory ${g.factory || "not deployed yet"}. Fork time ${utc(g.forkTime)}.`;
  $("#g-rows").innerHTML = g.agents.length ? g.agents.map((a) => `<tr>
    <td class="mono"><a href="/app?account=${esc(a.address)}">${esc(short(a.address, 6))}</a>${a.label ? `<br><span class="dim">${esc(a.label)}</span>` : ""}</td>
    <td>${esc(a.summary)}<br><span class="dim">${esc(a.compiler)}</span></td>
    <td class="num">${usd(a.spentTodayUsd)} / ${usd(a.caps?.perDayUsd)}</td>
    <td class="num">${usd(a.spentThisWeekUsd)} / ${usd(a.caps?.perWeekUsd)}</td>
    <td class="num">${num(a.leavesLeft)} / ${num(a.leavesTotal)}</td>
    <td class="num">${num(a.trades)}</td>
    <td>${a.lastAction ? `<span class="pill">${esc(a.lastAction.kind)}</span> ${esc(a.lastAction.reason)}<br><span class="dim">${utc(a.lastAction.forkTime)}</span>` : "–"}</td>
    <td><span class="pill ${a.status === "active" ? "ok" : "bad"}">${esc(a.status)}</span></td></tr>`).join("") : "<tr><td colspan='8'>No agents yet. <a href='/app'>Create one</a>.</td></tr>";
}
load().catch((e) => ($("#g-rows").innerHTML = `<tr><td colspan="8">${esc(e.message)}</td></tr>`));
setInterval(() => load().catch(() => {}), 30000);
