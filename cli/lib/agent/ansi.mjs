// Cards -> ANSI text with box-drawing frames, for the CLI and the web terminal (xterm.js). Same cards as the web chat.
// Palette from brand.json: bone text, stone hints, antique gold for frames, prompts and badges. No dependencies.

const rgb = (r, g, b) => (s) => `\x1b[38;2;${r};${g};${b}m${s}\x1b[39m`;
export const C = {
  gold: rgb(201, 164, 92), bone: rgb(217, 212, 204), dim: rgb(140, 135, 128),
  bold: (s) => `\x1b[1m${s}\x1b[22m`,
  ok: (s) => `\x1b[48;2;201;164;92m\x1b[38;2;10;10;10m ${s} \x1b[0m`,
  bad: (s) => `\x1b[48;2;60;56;52m\x1b[38;2;217;212;204m ${s} \x1b[0m`,
  okWord: (s) => `\x1b[48;2;201;164;92m\x1b[38;2;10;10;10m${s}\x1b[0m`,
  badWord: (s) => `\x1b[48;2;60;56;52m\x1b[38;2;217;212;204m${s}\x1b[0m`,
};
export const plain = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, "");
const vlen = (s) => [...plain(s)].length;
const pad = (s, n) => s + " ".repeat(Math.max(0, n - vlen(s)));
const cut = (s, n) => { const p = String(s ?? ""); return [...p].length > n ? [...p].slice(0, Math.max(1, n - 1)).join("") + "…" : p; };
const usd = (v) => (v == null ? "-" : "$" + Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const short = (h, n = 8) => (h && h.length > n * 2 ? `${h.slice(0, n + 2)}…${h.slice(-4)}` : h || "-");
const utc = (t) => (t ? new Date((t < 1e12 ? t * 1000 : t)).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "-");
/** Word-wrap to width, at most n lines (the last one ends with … if cut). */
const wrap = (text, width, n) => { const out = [""]; for (const word of String(text).split(/\s+/)) { const cur = out[out.length - 1]; if ((cur + " " + word).trim().length <= width) out[out.length - 1] = (cur + " " + word).trim(); else out.push(cut(word, width)); } return out.length > n ? [...out.slice(0, n - 1), cut(out[n - 1] + " …", width)] : out; };

/** A framed box: title in the top rule, lines inside. */
export function box(title, lines, width) {
  const w = Math.max(24, width);
  const inner = w - 4;
  const head = title ? `${C.gold("┌─")} ${C.gold(C.bold(cut(title.toUpperCase(), inner - 4)))} ${C.gold("─".repeat(Math.max(0, w - vlen(title) - 5)) + "┐")}` : C.gold("┌" + "─".repeat(w - 2) + "┐");
  const body = lines.map((l) => `${C.gold("│")} ${pad(vlen(l) > inner ? cut(plain(l), inner) : l, inner)} ${C.gold("│")}`);
  return [head, ...body, C.gold("└" + "─".repeat(w - 2) + "┘")].join("\n");
}
const kv = (rows, inner) => {
  const k = Math.min(22, Math.max(...rows.map(([a]) => vlen(a)), 4));
  return rows.map(([a, b]) => `${C.dim(pad(cut(a, k), k))}  ${C.bone(cut(b, inner - k - 2))}`);
};

/** A table with box-drawing rules. badges: index of a column holding ok/fail words. */
export function table(head, rows, width, badges = -1) {
  const n = head.length;
  const natural = head.map((h, i) => Math.max(vlen(h), ...rows.map((r) => vlen(String(r[i] ?? "")))));
  const avail = Math.max(n * 4, width - (3 * n + 1));
  const cols = natural.slice();
  while (cols.reduce((a, b) => a + b, 0) > avail) { const i = cols.indexOf(Math.max(...cols)); cols[i]--; }
  const line = (l, m, r) => C.gold(l + cols.map((c) => "─".repeat(c + 2)).join(m) + r);
  const cell = (v, i, isHead) => {
    const s = cut(String(v ?? ""), cols[i]);
    if (isHead) return C.gold(pad(s.toUpperCase(), cols[i]));
    // badges inside a table: background on the word only, so the column keeps its width
    if (i === badges) return /^(ok|success|active)$/i.test(s) ? pad(C.okWord(s), cols[i]) : /^(fail|reverted|paused|error)$/i.test(s) ? pad(C.badWord(s), cols[i]) : pad(C.bone(s), cols[i]);
    return pad(/^[\d$.,%\-\s/]+$/.test(s) ? C.bone(s) : C.bone(s), cols[i]);
  };
  const row = (r, h) => C.gold("│") + r.map((v, i) => " " + cell(v, i, h) + " ").join(C.gold("│")) + C.gold("│");
  return [line("┌", "┬", "┐"), row(head, true), line("├", "┼", "┤"), ...rows.map((r) => row(r, false)), line("└", "┴", "┘")].join("\n");
}

/** Strip control characters (ESC, C0, DEL) from every string in a card before it is drawn (AUDIT-2 L2). */
const clean = (v) => (typeof v === "string" ? v.replace(/[\x00-\x1f\x7f-\x9f]/g, " ") : Array.isArray(v) ? v.map(clean) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)])) : v);

/** One card -> ANSI string. */
export function renderCard(card, width = 80) {
  const c = clean(card);
  const w = Math.min(width, 96);
  const inner = w - 4;
  switch (c.type) {
    case "policy": {
      const p = c.policy || {};
      const lines = [C.dim("compiler ") + C.bone(c.compiler || "-")];
      if (!c.ok) lines.push(C.bad("cannot be used"), ...(c.errors || []).map((e) => C.bone("· " + e)));
      if (p.caps) lines.push(...kv([["per trade", usd(p.caps.perActionUsd)], ["per UTC day", usd(p.caps.perDayUsd)], ["per week", usd(p.caps.perWeekUsd)], ["max slippage", `${p.caps.maxSlippageBps / 100}%`], ["schedule", (p.schedule || []).map((s) => `${s.side} $${s.amountUsd} ${s.symbol}/${s.every}`).join(", ") || "none"], ["stops", (p.stops || []).map((s) => `${s.symbol} -${s.dropPct}%/24h`).join(", ") || "none"]], inner));
      for (const n of (c.notes || []).slice(0, 4)) lines.push(C.dim("note  " + cut(n, inner - 6)));
      if (c.ok) lines.push(C.gold("› confirm: ") + C.bone("create (makes your owner key here)"));
      return box("Policy", lines, w);
    }
    case "trade": return box("Trade · signed", kv([["rule", c.rule || "-"], ["result", c.reason || "-"], ["price", c.price != null ? usd(c.price) : "-"], ["WOTS+ leaf", String(c.leaf ?? "-")], ["auth path", c.authPathLen != null ? `${c.authPathLen} hashes` : "-"], ["gas", c.gasUsed != null ? Number(c.gasUsed).toLocaleString("en-US") : "-"], ["tx (fork)", short(c.tx, 10)]], inner), w);
    case "decision": return box(`Decision · ${c.kind}`, [C.bone(cut(c.reason, inner))], w);
    case "killtest": {
      const lines = (c.attempts || []).map((a) => `${a.status === "reverted" ? C.ok("reverted") : C.bad(a.status)} ${C.bone(cut(a.label, inner - 22))}` + (a.reason ? "\n" + C.dim("   " + cut(a.reason, inner - 3)) : "")).join("\n").split("\n");
      const k = c.counts || {};
      lines.push(C.gold(`${k.attempts ?? "-"} attempts · ${k.reverted ?? "-"} reverted · ${k.succeeded ?? "-"} drained`));
      return box("Kill test", lines, w);
    }
    case "balance": return box(`Account ${short(c.account, 6)}`, kv([["status", c.paused ? "paused" : "active"], ...c.balances.map((b) => [b.symbol, b.amount]), ["today", `${usd(c.spentTodayUsd)} / ${usd(c.perDayUsd)}`], ["this week", `${usd(c.spentThisWeekUsd)} / ${usd(c.perWeekUsd)}`], ["trades signed", String(c.trades)]], inner), w);
    case "leaves": {
      const bar = (l, t) => { const n = Math.max(0, Math.round((l / t) * 24)); return C.gold("█".repeat(n)) + C.dim("░".repeat(24 - n)); };
      return box("One-time keys", [`${C.dim("agent ")} ${bar(c.left, c.total)} ${C.bone(`${c.left} / ${c.total}`)}`, `${C.dim("owner ")} ${bar(c.ownerLeft, c.ownerTotal)} ${C.bone(`${c.ownerLeft} / ${c.ownerTotal}`)}`, ...(c.warning ? [C.bad("rotate soon")] : [])], w);
    }
    case "agents": return `${C.dim(`${c.count} agent account(s) on the fork · fork time ${utc(c.forkTime)}`)}\n` + table(["account", "status", "rules", "today", "keys"], c.rows.map((r) => [short(r.address, 6), r.status, r.summary, `${usd(r.spentTodayUsd)}/${usd(r.perDayUsd)}`, `${r.leavesLeft ?? "-"}/${r.leavesTotal ?? "-"}`]), w, 1);
    case "exposure": return box("Q-Day exposure · mainnet", kv([["exposed share", `${c.sharePct}%`], ["exposed value", `${usd(c.exposedValueUsd)} of ${usd(c.sampleValueUsd)}`], ["personal accounts", `${c.exposed} of ${c.eoa} exposed`], ["sample", `${c.sampled} holders, ${c.tokens} tokens`], ["measured", `${utc(c.measuredAt)}, block ${c.block}`]], inner), w);
    case "docs": return box(`Docs · ${c.query}`, c.hits.length ? c.hits.flatMap((h) => [C.gold(cut(h.title, inner)), ...wrap(h.text, inner, 2).map((l) => C.bone(l))]) : [C.dim("no match")], w);
    case "kv": return box(c.title, kv(c.rows, inner), w);
    case "table": return (c.title ? C.gold(C.bold(c.title.toUpperCase())) + "\n" : "") + table(c.head, c.rows, w, c.badges ?? -1);
    case "skill": return box(`Skill · ${c.name}`, String(c.body).replace(/^---[\s\S]*?---\s*/, "").split("\n").filter((l) => l.trim()).map((l) => (l.startsWith("#") ? C.gold(l.replace(/^#+\s*/, "")) : C.bone(cut(l.replace(/\*\*|`/g, ""), inner)))), w);
    case "job": return box("Schedule", kv([["job", c.id], ["account", short(c.account, 6)], ["runs", `every day at ${c.at} UTC`], ["action", c.action], ["last run", c.lastRun ? utc(c.lastRun) : "not yet"]], inner), w);
    case "note": return C.dim("· " + c.text);
    case "error": return C.bad("error") + " " + C.bone(c.message);
    default: return C.dim(JSON.stringify(c).slice(0, inner));
  }
}
export const renderCards = (cards, width) => cards.map((c) => renderCard(c, width)).join("\n");
