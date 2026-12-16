// Tool cards for the chat (the same cards the CLI and the web terminal draw with box characters). Built with DOM
// nodes and textContent only: nothing from the server or the model is parsed as HTML.
import { md } from "./md.js";

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
const usd = (v) => (v == null ? "–" : "$" + Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const num = (v) => (v == null ? "–" : Number(v).toLocaleString("en-US"));
const short = (x, n = 6) => (x && x.length > 2 * n ? `${x.slice(0, n + 2)}…${x.slice(-4)}` : x || "–");
const utc = (t) => (t ? new Date(t < 1e12 ? t * 1000 : t).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "–");
const txLink = (tx) => (tx ? h("a", { href: `/verify?tx=${encodeURIComponent(tx)}`, class: "mono", title: tx }, short(tx, 8)) : "–");
const acctLink = (a) => h("a", { href: `/agents#${a}`, class: "mono", title: a }, short(a, 6));

function frame(kind, meta, ...body) {
  return h("section", { class: `tc tc-${kind.toLowerCase().replace(/[^a-z]+/g, "-")}` },
    h("header", { class: "tc-h" }, h("span", { class: "tc-k" }, kind), meta ? h("span", { class: "tc-m" }, meta) : null),
    h("div", { class: "tc-b" }, ...body));
}
const kv = (rows) => h("dl", { class: "tc-kv" }, rows.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]));
const badge = (s) => h("span", { class: `pill ${/^(reverted|ok|success|active|trade)$/i.test(s) ? "ok" : /^(fail|error|refused|paused)$/i.test(s) ? "bad" : ""}` }, s);
const meter = (left, total, label) => h("div", { class: "meter", role: "meter", "aria-valuemin": 0, "aria-valuemax": total, "aria-valuenow": left, "aria-label": label },
  h("span", { class: "meter-l" }, label), h("span", { class: "meter-bar" }, h("i", { style: null, "data-w": Math.round((left / total) * 100) })), h("span", { class: "meter-n mono" }, `${num(left)} / ${num(total)}`));
// CSP forbids inline style attributes: widths are set through the CSSOM after render
export function applyMeters(root) { for (const i of root.querySelectorAll(".meter-bar i[data-w]")) i.style.width = i.dataset.w + "%"; }

/** One card -> element. opts.onConfirm(card, button) for policy cards. */
export function renderCard(c, opts = {}) {
  switch (c.type) {
    case "policy": {
      const p = c.policy || {};
      const caps = p.caps || {};
      const human = c.ok ? `${(p.schedule || []).map((s) => `${s.side} $${s.amountUsd} of ${s.symbol} every ${s.every}`).join("; ") || "no recurring trade"}.${(p.stops || []).length ? " Stops: " + p.stops.map((s) => `${s.symbol} down ${s.dropPct}% in 24 h`).join(", ") + "." : ""}` : "This policy cannot be used yet.";
      const btn = h("button", { type: "button", class: "confirm", disabled: !c.ok || c.confirmed ? true : null }, c.confirmed ? "Confirmed" : "Confirm policy");
      if (opts.onConfirm && c.ok && !c.confirmed) btn.addEventListener("click", () => opts.onConfirm(c, btn));
      return frame("Policy", c.compiler,
        h("p", { class: "tc-sum" }, human),
        ...(c.errors || []).map((e) => h("p", { class: "note warn" }, e)),
        c.ok ? kv([["Per trade", usd(caps.perActionUsd)], ["Per UTC day", usd(caps.perDayUsd)], ["Per week", usd(caps.perWeekUsd)], ["Max slippage", `${(caps.maxSlippageBps || 0) / 100}%`], ["Tokens", (p.tokens || []).join(", ") || "–"]]) : null,
        (c.notes || []).length ? h("details", {}, h("summary", {}, `${c.notes.length} compiler note${c.notes.length > 1 ? "s" : ""}`), h("ul", {}, c.notes.map((n) => h("li", {}, n)))) : null,
        h("details", {}, h("summary", {}, "Policy JSON"), h("pre", {}, JSON.stringify(p, null, 2))),
        h("div", { class: "tc-act" }, btn, h("span", { class: "dim" }, "The caps are written into your account contract. Your owner key is made on this device.")));
    }
    case "trade":
      return frame("Trade", "signed with WOTS+",
        h("p", { class: "tc-sum" }, c.reason || c.rule || ""),
        kv([["Rule", c.rule || "–"], ["Amount", c.notionalUsd != null ? usd(c.notionalUsd) : "–"], ["Pool price", c.price != null ? usd(c.price) : "–"], ["WOTS+ leaf", c.leaf != null ? `#${c.leaf}` : "–"], ["Auth path", c.authPathLen != null ? `${c.authPathLen} hashes` : "–"], ["Gas", num(c.gasUsed)], ["Tx (fork)", txLink(c.tx)]]));
    case "decision": return frame("Decision", null, h("p", { class: "tc-sum" }, badge(c.kind), " ", c.reason));
    case "killtest": {
      const k = c.counts || {};
      return frame("Kill test", c.mode === "status" ? "public demo account" : `attack: ${c.mode}`,
        h("ol", { class: "tc-att" }, (c.attempts || []).map((a) => h("li", {}, badge(a.status), h("span", {}, a.label), a.reason ? h("span", { class: "dim mono" }, a.reason) : null, a.tx ? txLink(a.tx) : null))),
        h("p", { class: "tc-count mono" }, `${num(k.attempts)} attempts · ${num(k.reverted)} reverted · ${num(k.succeeded)} drained`));
    }
    case "balance":
      return frame("Balance", c.paused ? "paused" : "active",
        h("p", { class: "tc-sum" }, acctLink(c.account), c.summary ? h("span", { class: "dim" }, " · " + c.summary) : null),
        kv([...c.balances.map((b) => [b.symbol, h("span", { class: "mono" }, b.amount)]), ["Today", `${usd(c.spentTodayUsd)} of ${usd(c.perDayUsd)}`], ["This week", `${usd(c.spentThisWeekUsd)} of ${usd(c.perWeekUsd)}`], ["Trades signed", num(c.trades)]]));
    case "leaves":
      return frame("Leaves left", c.warning ? "rotate soon" : `agent key epoch ${c.epoch}`, meter(c.left, c.total, "Agent one-time keys"), meter(c.ownerLeft, c.ownerTotal, "Owner one-time keys"));
    case "agents":
      return frame("Agents", `${c.count} on the fork`, c.rows.length ? h("div", { class: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, ["Account", "Status", "Rules", "Today", "Keys"].map((x) => h("th", {}, x)))), h("tbody", {}, c.rows.map((r) => h("tr", {}, h("td", {}, acctLink(r.address)), h("td", {}, badge(r.status)), h("td", {}, r.summary), h("td", { class: "num" }, `${usd(r.spentTodayUsd)} / ${usd(r.perDayUsd)}`), h("td", { class: "num" }, `${num(r.leavesLeft)} / ${num(r.leavesTotal)}`)))))) : h("p", { class: "dim" }, "No agent accounts yet."));
    case "exposure":
      return frame("Q-Day exposure", "mainnet, aggregates",
        h("p", { class: "tc-big mono" }, `${c.sharePct}%`),
        h("p", { class: "tc-sum" }, "of sampled stock-token value sits in accounts whose ECDSA public key is already on chain."),
        kv([["Exposed value", `${usd(c.exposedValueUsd)} of ${usd(c.sampleValueUsd)}`], ["Personal accounts", `${num(c.exposed)} of ${num(c.eoa)} exposed`], ["Sample", `${num(c.sampled)} holders, ${num(c.tokens)} tokens`], ["Measured", `${utc(c.measuredAt)} · block ${num(c.block)}`]]));
    case "docs":
      return frame("Docs", c.query, c.hits.length ? h("ul", { class: "tc-docs" }, c.hits.map((x) => h("li", {}, h("a", { href: x.href }, x.title), h("p", {}, x.text.length > 260 ? x.text.slice(0, 260) + "…" : x.text)))) : h("p", { class: "dim" }, "No match in the docs."));
    case "kv": return frame(c.title, null, kv(c.rows.map(([k, v]) => [k, /^0x[0-9a-f]{64}$/i.test(v) ? txLink(v) : v])));
    case "table":
      return frame(c.title || "Table", null, h("div", { class: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, c.head.map((x) => h("th", {}, x)))), h("tbody", {}, c.rows.map((r) => h("tr", {}, r.map((v, i) => h("td", {}, i === c.badges ? badge(String(v)) : String(v)))))))));
    case "skill": { const d = h("div", { class: "md" }); d.innerHTML = md(String(c.body).replace(/^---[\s\S]*?---\s*/, "")); return frame("Skill", c.name, d); }
    case "job": return frame("Schedule", `job ${c.id}`, kv([["Account", acctLink(c.account)], ["Runs", `every day at ${c.at} UTC (fork)`], ["Action", c.action], ["Last run", c.lastRun ? `${utc(c.lastRun)}: ${c.lastResult}` : "not yet"]]));
    case "memory": return frame("Memory", `${c.notes.length} note${c.notes.length === 1 ? "" : "s"} on this device`, c.notes.length ? h("ol", { class: "tc-mem" }, c.notes.map((n) => h("li", {}, n))) : h("p", { class: "dim" }, "No notes. /memory add <note> keeps one (e.g. \"never more than $50 a week\")."));
    case "note": return h("p", { class: "tc-note note" }, c.text);
    case "error": return h("p", { class: "tc-err", role: "alert" }, h("span", { class: "pill bad" }, "error"), " ", c.message);
    default: return h("pre", {}, JSON.stringify(c, null, 2));
  }
}

/** One line per card, so the model sees what the user saw in earlier turns. */
export function cardText(c) {
  switch (c.type) {
    case "policy": return `[policy card: ${c.ok ? "ok" : "invalid"}, caps ${JSON.stringify(c.policy?.caps || {})}${c.confirmed ? ", confirmed" : ""}]`;
    case "trade": return `[trade: ${c.reason}; leaf ${c.leaf}; gas ${c.gasUsed}; tx ${c.tx}]`;
    case "killtest": return `[kill test: ${c.counts?.attempts} attempts, ${c.counts?.reverted} reverted]`;
    case "balance": return `[account ${c.account}: ${c.balances.map((b) => b.amount + " " + b.symbol).join(", ")}]`;
    case "created": return `[account created: ${c.account}]`;
    case "error": return `[error: ${c.message}]`;
    default: return c.type === "note" ? `[${c.text}]` : "";
  }
}
