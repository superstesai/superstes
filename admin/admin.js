// Admin: log in once, then every save uses the session cookie (no password per edit). Text goes in with textContent only.
"use strict";
(() => {
  const $ = (id) => document.getElementById(id);
  const TEXT_FIELDS = ["ca", "buyUrl", "github", "banner"];
  const FLAGS = ["launched", "chatLlmPaused", "faucetPaused"];
  const form = $("cfg-form");
  let timer = null;

  async function api(path, body) {
    const opts = body === undefined ? { cache: "no-store" } : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
    const r = await fetch(path, { credentials: "same-origin", ...opts });
    const j = await r.json().catch(() => ({ ok: false, error: `server answered ${r.status}` }));
    return { status: r.status, ...j };
  }
  function say(el, text, kind) { el.textContent = text; el.className = `msg ${kind || ""}`; }
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const n = (x) => (x == null ? "–" : Number(x).toLocaleString("en-US"));

  function show(view) {
    $("login").hidden = view !== "login";
    $("editor").hidden = view !== "editor";
    $("logout").hidden = view !== "editor";
    clearInterval(timer);
    if (view === "login") $("pw").focus();
    else timer = setInterval(() => { if (!document.hidden) loadStatus(); }, 15000);
  }

  function fill(cfg, live) {
    for (const k of TEXT_FIELDS) form.elements[k].value = cfg[k] || "";
    for (const f of FLAGS) form.elements[f].checked = !!cfg.flags?.[f];
    $("state").textContent = live ? `Site now: LAUNCHED, token UI on (CA ${cfg.ca.slice(0, 6)}…${cfg.ca.slice(-4)})` : "Site now: pre-launch, no ticker / CA / buy button";
    $("state").className = `state ${live ? "on" : ""}`;
    $("updated").textContent = cfg.updatedAt ? `Last saved ${new Date(cfg.updatedAt).toISOString().replace("T", " ").slice(0, 16)} UTC` : "Not saved yet (showing defaults).";
  }

  async function loadStatus() {
    const s = await api("/api/admin/status").catch(() => ({ ok: false, error: "network error" }));
    if (s.status === 401) return show("login");
    const dl = $("status");
    if (!s.ok) { dl.replaceChildren(el("dt", { textContent: "Status" }), el("dd", { textContent: s.error || "unavailable" })); return; }
    const rows = [
      ["Demo chain", s.server?.demoChain],
      ["Mainnet head", n(s.chain?.mainnetHead)],
      ["Fork block / head", `${n(s.chain?.forkBlock)} / ${n(s.chain?.forkHead)}`],
      ["Relayer gas (fork)", s.relayer?.ethOnFork == null ? "–" : `${s.relayer.ethOnFork.toFixed(4)} ETH`],
      ["Kill-test relayer gas", s.relayer?.killtestEthOnFork == null ? "–" : `${s.relayer.killtestEthOnFork.toFixed(4)} ETH`],
      ["Agents", `${n(s.agents?.active)} active of ${n(s.agents?.total)} · ${n(s.agents?.ticks)} ticks`],
      ["Kill test", s.killtest ? `${n(s.killtest.attempts)} attempts · ${n(s.killtest.reverted)} reverted · ${n(s.killtest.succeeded)} drained` : "–"],
      ["Chat LLM", `${s.llm?.configured ? "configured" : "no key (rules engine)"}${s.llm?.paused ? " · PAUSED" : ""} · ${n(s.llm?.turnsToday)} of ${n(s.llm?.dailyCap)} turns today`],
      ["Faucet", s.ops?.faucetPaused ? "PAUSED" : "on"],
      ["Server", `up ${Math.round((s.server?.uptimeSec || 0) / 60)} min · ${n(s.server?.rssMB)} MB · node ${s.server?.node || "?"}`],
      ["Read at", s.at ? s.at.replace("T", " ").slice(0, 19) + " UTC" : "–"],
    ];
    dl.replaceChildren(...rows.flatMap(([k, v]) => [el("dt", { textContent: k }), el("dd", { textContent: String(v ?? "–") })]));
    $("llm-note").hidden = !s.llm?.note;
    $("llm-note").textContent = s.llm?.note || "";
    const errs = s.errors || [];
    $("errors").textContent = errs.length ? errs.map((e) => `${e.at.slice(11, 19)} ${e.level.padEnd(5)} ${e.text}`).join("\n") : "No warnings or errors since the server started.";
  }

  async function loadKit() {
    const k = await api("/api/admin/kit").catch(() => ({ ok: false, posts: [] }));
    const list = $("kit");
    if (!k.posts?.length) { list.replaceChildren(el("li", { className: "mute", textContent: k.note || "No posts yet." })); return; }
    if (k.profile?.url) $("kit-profile").replaceChildren("Profile: ", el("a", { href: k.profile.url, rel: "noopener", target: "_blank", textContent: k.profile.url }));
    list.replaceChildren(...k.posts.map((p) => el("li", {},
      el("p", { className: "kit-id", textContent: `${p.section} · ${p.id}` }),
      el("p", { className: "kit-text", textContent: p.text }),
      el("a", { className: "kit-go", href: p.intent, rel: "noopener", target: "_blank", textContent: "Open on X" }))));
  }

  async function loadEditor() {
    const r = await api("/api/config");
    if (!r.admin) return show("login");
    fill(r.admin, r.launched);
    show("editor");
    loadStatus();
    loadKit();
  }

  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.submitter;
    btn.disabled = true;
    say($("login-msg"), "Checking…");
    const r = await api("/api/admin/login", { password: $("pw").value }).catch(() => ({ ok: false, error: "network error" }));
    btn.disabled = false;
    if (!r.ok) return say($("login-msg"), r.error || "login failed", "bad");
    $("pw").value = "";
    say($("login-msg"), "");
    await loadEditor();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.submitter;
    const body = { flags: {} };
    for (const k of TEXT_FIELDS) body[k] = form.elements[k].value.trim();
    for (const f of FLAGS) body.flags[f] = form.elements[f].checked;
    btn.disabled = true;
    say($("cfg-msg"), "Saving…");
    const r = await api("/api/admin/config", body).catch(() => ({ ok: false, error: "network error" }));
    btn.disabled = false;
    if (r.status === 401) { say($("login-msg"), "Session expired. Log in again.", "bad"); return show("login"); }
    if (!r.ok) return say($("cfg-msg"), r.error || "save failed", "bad");
    const live = r.config.flags.launched && /^0x[0-9a-fA-F]{40}$/.test(r.config.ca);
    fill(r.config, live);
    say($("cfg-msg"), live ? "Saved. The site shows the token now." : "Saved. The site stays pre-launch.", "ok");
    loadStatus();
  });

  $("refresh").addEventListener("click", loadStatus);
  $("logout").addEventListener("click", async () => {
    await api("/api/admin/logout", {}).catch(() => {});
    say($("cfg-msg"), "");
    show("login");
  });

  api("/api/admin/session")
    .then((s) => {
      if (!s.ready) say($("login-msg"), "Admin is not configured on this server.", "bad");
      return s.ok ? loadEditor() : show("login");
    })
    .catch(() => show("login"));
})();
