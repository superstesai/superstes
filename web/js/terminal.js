// The Superstes web terminal (xterm.js 5.5.0, vendored in /vendor/xterm). NOT a shell: a fixed command set that
// mirrors the CLI, parsed and run by the server (POST /api/term) on the fork. Tabs, history (up/down), Tab completion,
// copy on select, "Copy as CLI" for the last command. `create` makes the owner key HERE, like the chat.
import { complete, TERM_SPEC } from "/lib/agent/commands.mjs";
import { table, C, renderCard } from "/lib/agent/ansi.mjs";

const PROMPT = C.gold("superstes ›") + " ";
const PROMPT_LEN = 12;
const THEME = { background: "#0a0a0a", foreground: "#d9d4cc", cursor: "#c9a45c", cursorAccent: "#0a0a0a", selectionBackground: "rgba(201,164,92,.35)", black: "#0a0a0a", brightBlack: "#5e5a55", white: "#d9d4cc", brightWhite: "#f2eee8", yellow: "#c9a45c", brightYellow: "#e0c387" };
const MAX_TABS = 4;

// xterm adds <style> elements; the page CSP only allows them with this page's nonce
function allowXtermStyles() {
  const nonce = document.querySelector('meta[name="csp-nonce"]')?.content;
  if (!nonce || document.createElement.__nonced) return;
  const make = document.createElement.bind(document);
  const patched = (tag, o) => { const el = make(tag, o); if (String(tag).toLowerCase() === "style") el.nonce = nonce; return el; };
  patched.__nonced = true;
  document.createElement = patched;
}
const load = (src) => new Promise((ok, no) => { if (document.querySelector(`script[src="${src}"]`)) return ok(); const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = () => no(new Error("could not load " + src)); document.head.append(s); });
async function xterm() {
  allowXtermStyles();
  if (!document.querySelector('link[href="/vendor/xterm/xterm.css"]')) document.head.append(Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/vendor/xterm/xterm.css" }));
  await load("/vendor/xterm/xterm.js");
  await load("/vendor/xterm/addon-fit.js");
  // the canvas renderer draws glyphs on a canvas: no per-cell style attributes, which the page CSP blocks
  await load("/vendor/xterm/addon-canvas.js");
  return { Terminal: window.Terminal, FitAddon: window.FitAddon.FitAddon, CanvasAddon: window.CanvasAddon.CanvasAddon };
}

let INFO = null;
const info = () => (INFO ||= fetch("/api/agent/info").then((r) => r.json()).catch(() => ({ symbols: [], version: "?" })));
const myAddresses = () => { const out = []; try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith("fork.owner.")) out.push(k.slice(11)); } } catch { /* storage off */ } return out; };

/** Mount a tabbed terminal window into el. Returns { focus, dispose }. */
export async function mountTerminal(el, { compact = false } = {}) {
  const { Terminal, FitAddon, CanvasAddon } = await xterm();
  const tabsBar = el.querySelector("[data-tabs]");
  const screens = el.querySelector("[data-screens]");
  const cliOut = el.querySelector("[data-cli]");
  const copyBtn = el.querySelector("[data-copy-cli]");
  const addBtn = el.querySelector("[data-add-tab]");
  const tabs = [];
  let active = null;

  copyBtn?.addEventListener("click", async () => { const t = cliOut.textContent; if (!t) return; try { await navigator.clipboard.writeText(t); copyBtn.textContent = "Copied"; } catch { copyBtn.textContent = "Select it"; } setTimeout(() => (copyBtn.textContent = "Copy as CLI"), 1500); });

  function newTab() {
    if (tabs.length >= MAX_TABS) return;
    const n = (tabs.at(-1)?.n || 0) + 1;
    const box = document.createElement("div");
    box.className = "term-screen";
    box.id = `term-${n}`;
    box.setAttribute("role", "tabpanel");
    screens.append(box);
    const term = new Terminal({ theme: THEME, fontFamily: '"JetBrains Mono", ui-monospace, Consolas, monospace', fontSize: compact ? 12.5 : 13.5, lineHeight: 1.12, cursorBlink: true, cursorStyle: "bar", scrollback: 4000, allowProposedApi: false, convertEol: true });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(box);
    try { term.loadAddon(new CanvasAddon()); } catch { /* no 2D canvas: the DOM renderer stays */ }
    const tab = { n, term, fit, box, line: "", pos: 0, hist: [], hi: -1, busy: false, lastPolicy: null };
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "term-tab";
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-controls", box.id);
    btn.innerHTML = `<span>session ${n}</span>`;
    const x = document.createElement("span");
    x.className = "x";
    x.setAttribute("aria-label", `close session ${n}`);
    x.textContent = "×";
    x.addEventListener("click", (e) => { e.stopPropagation(); closeTab(tab); });
    btn.append(x);
    btn.addEventListener("click", () => show(tab));
    tab.btn = btn;
    tabsBar.insertBefore(btn, addBtn);
    tabs.push(tab);
    term.onSelectionChange(() => { const s = term.getSelection(); if (s) navigator.clipboard?.writeText(s).catch(() => {}); });
    term.onData((d) => onData(tab, d));
    // Tab completes inside the terminal, so Esc is the way out for keyboard users (no focus trap)
    term.attachCustomKeyEventHandler((e) => { if (e.key === "Escape" && e.type === "keydown") { tab.btn.focus(); return false; } return true; });
    show(tab);
    banner(tab);
    return tab;
  }
  function closeTab(tab) {
    if (tabs.length === 1) return;
    tab.term.dispose(); tab.box.remove(); tab.btn.remove();
    tabs.splice(tabs.indexOf(tab), 1);
    if (active === tab) show(tabs.at(-1));
  }
  function show(tab) {
    active = tab;
    for (const t of tabs) { t.box.hidden = t !== tab; t.btn.setAttribute("aria-selected", String(t === tab)); t.btn.tabIndex = t === tab ? 0 : -1; }
    requestAnimationFrame(() => { try { tab.fit.fit(); } catch { /* hidden */ } tab.term.focus(); });
  }
  addBtn?.addEventListener("click", () => newTab());
  const ro = new ResizeObserver(() => { try { active?.fit.fit(); } catch { /* hidden */ } });
  ro.observe(screens);

  // ------------------------------------------------------------------ output helpers
  const w = (tab, s) => tab.term.write(String(s).replace(/\r?\n/g, "\r\n"));
  const prompt = (tab) => { tab.line = ""; tab.pos = 0; w(tab, "\r\n" + PROMPT); };
  async function banner(tab) {
    const i = await info();
    w(tab, [
      C.gold("   ■ ■ ■"),
      C.gold("   ■ ✦ ■   ") + C.bone("S U P E R S T E S"),
      C.gold("   ■ ■ ■"),
      C.dim(`   terminal ${i.version || ""} · ${i.network || "local fork of Robinhood Chain"} · ${i.engine || ""}`),
      C.dim("   not a shell: a fixed command set, run on the fork. type ") + C.bone("help") + C.dim(", Tab completes, ↑ ↓ history."),
    ].join("\n"));
    prompt(tab);
  }
  function redraw(tab) {
    // rewrite the input line after the prompt and put the cursor back
    w(tab, "\r\x1b[2K" + PROMPT + tab.line);
    const back = tab.line.length - tab.pos;
    if (back > 0) w(tab, `\x1b[${back}D`);
  }

  // ------------------------------------------------------------------ input
  async function onData(tab, d) {
    if (tab.busy) { if (d === "\x03") w(tab, C.dim(" (still running on the fork…)")); return; }
    if (d === "\r") return run(tab);
    if (d === "\x7f" || d === "\b") { if (tab.pos > 0) { tab.line = tab.line.slice(0, tab.pos - 1) + tab.line.slice(tab.pos); tab.pos--; redraw(tab); } return; }
    if (d === "\x03") { w(tab, C.dim("^C")); return prompt(tab); }
    if (d === "\x0c") { tab.term.clear(); return redraw(tab); }
    if (d === "\t") return tabComplete(tab);
    if (d === "\x1b[A" || d === "\x1b[B") {
      if (!tab.hist.length) return;
      tab.hi = d === "\x1b[A" ? Math.min(tab.hist.length - 1, tab.hi + 1) : Math.max(-1, tab.hi - 1);
      tab.line = tab.hi < 0 ? "" : tab.hist[tab.hist.length - 1 - tab.hi];
      tab.pos = tab.line.length;
      return redraw(tab);
    }
    if (d === "\x1b[D") { if (tab.pos > 0) { tab.pos--; w(tab, d); } return; }
    if (d === "\x1b[C") { if (tab.pos < tab.line.length) { tab.pos++; w(tab, d); } return; }
    if (d === "\x1b[H" || d === "\x01") { tab.pos = 0; return redraw(tab); }
    if (d === "\x1b[F" || d === "\x05") { tab.pos = tab.line.length; return redraw(tab); }
    if (d.startsWith("\x1b")) return;
    const text = d.replace(/[\r\n]+/g, " ").replace(/[\x00-\x1f]/g, "");
    if (!text) return;
    if (tab.line.length + text.length > 400) return;
    tab.line = tab.line.slice(0, tab.pos) + text + tab.line.slice(tab.pos);
    tab.pos += text.length;
    redraw(tab);
  }
  async function tabComplete(tab) {
    const i = await info();
    const before = tab.line.slice(0, tab.pos);
    const opts = complete(before, { addresses: myAddresses(), symbols: i.symbols || [] });
    if (!opts.length) return;
    const last = before.split(/\s+/).pop();
    if (opts.length === 1) {
      const add = opts[0].slice(last.length) + " ";
      tab.line = before + add + tab.line.slice(tab.pos);
      tab.pos += add.length;
      return redraw(tab);
    }
    let common = opts[0];
    for (const o of opts) while (!o.toLowerCase().startsWith(common.toLowerCase())) common = common.slice(0, -1);
    if (common.length > last.length) { const add = common.slice(last.length); tab.line = before + add + tab.line.slice(tab.pos); tab.pos += add.length; return redraw(tab); }
    w(tab, "\r\n" + C.dim(opts.join("   ")));
    w(tab, "\r\n" + PROMPT + tab.line);
  }

  // ------------------------------------------------------------------ run
  async function run(tab) {
    const line = tab.line.trim();
    w(tab, "\r\n");
    if (!line) return prompt(tab);
    tab.hist = [...tab.hist.filter((x) => x !== line), line].slice(-100);
    tab.hi = -1;
    tab.busy = true;
    const cols = tab.term.cols;
    try {
      const cmd = line.split(/\s+/)[0].toLowerCase();
      if (cmd === "help") w(tab, C.gold(C.bold("COMMANDS")) + C.dim("  (Tab completes · ↑ ↓ history · Ctrl+L clears)") + "\n" + table(["command", "arguments", "does"], TERM_SPEC.map((c) => [c.name, c.args, c.desc]), Math.min(cols, 110)));
      else if (cmd === "clear" && line === "clear") { tab.term.clear(); w(tab, "\r\x1b[2K"); }
      else if (cmd === "version" && line === "version") { const i = await info(); w(tab, renderCard({ type: "kv", title: "Version", rows: [["superstes", i.version], ["network", i.network], ["engine", i.engine], ["tools", String(i.tools?.length)], ["xterm.js", "5.5.0"]] }, cols)); }
      else if (cmd === "create" && line === "create") await create(tab, cols);
      else {
        const r = await fetch("/api/term", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ line, cols }) });
        const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
        if (!r.ok) w(tab, C.bad("error") + " " + C.bone(j.error || `HTTP ${r.status}`));
        else {
          w(tab, j.ansi || "");
          const pol = (j.cards || []).find((c) => c.type === "policy" && c.ok);
          if (pol) tab.lastPolicy = pol;
        }
        if (j.cli && cliOut) { cliOut.textContent = j.cli; copyBtn.hidden = false; }
        if (j.cli) w(tab, "\n" + C.dim("cli  ") + C.dim(j.cli));
      }
    } catch (e) {
      w(tab, C.bad("error") + " " + C.bone(e.message || String(e)));
    } finally {
      tab.busy = false;
      prompt(tab);
    }
  }

  async function create(tab, cols) {
    const pol = tab.lastPolicy;
    if (!pol) return w(tab, C.dim('compile your rules first, e.g. ') + C.bone('compile "buy $20 of NVDA every day, never more than $100 a week"'));
    const wots = await import("/lib/wots.mjs");
    w(tab, C.dim("making your owner key tree in this browser (64 one-time keys)…\n"));
    await new Promise((r) => setTimeout(r, 30));
    const seed = wots.randomSeed();
    const tree = wots.buildTree(seed, 6);
    try { localStorage.setItem("fork.pending." + tree.root, wots.toHex(seed)); } catch { /* storage off */ }
    w(tab, C.dim("creating the account on the fork; the server builds the agent's 1,024-key tree…\n"));
    const r = await fetch("/api/fork/accounts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ owner: { root: tree.root, pubSeed: tree.pubSeed, height: 6 }, rules: { text: pol.rulesText, policy: pol.policy, compiler: pol.compiler }, label: "terminal" }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    try { localStorage.setItem("fork.owner." + j.account.address, wots.toHex(seed)); localStorage.removeItem("fork.pending." + tree.root); } catch { /* storage off */ }
    tab.lastPolicy = null;
    w(tab, renderCard({ type: "kv", title: "Account created", rows: [["account", j.account.address], ["create tx", j.account.createTx], ["gas", Number(j.account.createGas).toLocaleString("en-US")], ["owner key", "64 one-time keys, this browser"]] }, cols));
    w(tab, "\n" + C.dim("next: ") + C.bone(`fund ${j.account.address} 200`) + C.dim("  then  ") + C.bone(`tick ${j.account.address}`));
  }

  newTab();
  return { focus: () => active?.term.focus(), dispose: () => { ro.disconnect(); for (const t of tabs) t.term.dispose(); } };
}
