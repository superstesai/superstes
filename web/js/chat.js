// The Superstes chat: one component for /app (full, with sidebar and the docked terminal) and the home "Talk to it"
// desk (compact). Streams /api/chat (SSE), draws tool cards, keeps conversations and memory in localStorage (always in
// try/catch), runs slash commands with autocomplete. "Confirm policy" makes the owner's WOTS+ key tree HERE (the seed
// never leaves this browser) and creates the account on the fork, exactly like Manual mode.
import { h, renderCard, cardText, applyMeters } from "./cards.js";
import { md, wireCopy } from "./md.js";

const CHIPS = ["Buy $20 of NVDA every day, max $100 a week", "Show my agent", "Skip a day", "Try to drain it", "What happens on Q-Day?"];
const LS_CONVS = "chat.convs", LS_MEM = "agent.memory", LS_OWNER = "fork.owner.";
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  keys(prefix) { const out = []; try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith(prefix)) out.push(k.slice(prefix.length)); } } catch { /* storage off */ } return out; },
};
const uid = () => Math.random().toString(36).slice(2, 10);
const short = (a) => (a ? `${a.slice(0, 8)}…${a.slice(-4)}` : "");
let SLASH = [];
let INFO = null;
const info = () => (INFO ||= fetch("/api/agent/info").then((r) => r.json()).then((j) => { SLASH = j.slash || []; return j; }).catch(() => ({ engine: "unknown", slash: [] })));

export function mountChat(root, { compact = false } = {}) {
  let convs = store.get(LS_CONVS, []).filter((c) => c && Array.isArray(c.messages)).slice(0, 30);
  let cur = null;
  let ctrl = null;

  // ------------------------------------------------------------------ DOM
  const thread = h("div", { class: "thread", role: "log", "aria-live": "polite", "aria-label": "Conversation" });
  const empty = h("div", { class: "chat-empty" },
    h("p", { class: "cap gold" }, "Superstes agent · fork of Robinhood Chain"),
    h(compact ? "h3" : "h1", { class: "marble chat-title" }, "Talk to it."),
    h("p", { class: "aside" }, "Plain words in. A policy the contract enforces, trades signed with one-time hash keys, attacks that revert. Every number below comes from the fork."),
    h("div", { class: "chips" }, CHIPS.map((t) => h("button", { type: "button", class: "chip", onclick: () => send(t) }, t))));
  const input = h("textarea", { id: compact ? "desk-input" : "chat-input", rows: 1, placeholder: "Write your rules, or ask. / for commands", "aria-label": "Message the agent", maxlength: 2000, spellcheck: "true" });
  const sendBtn = h("button", { type: "submit", class: "send", "aria-label": "Send" }, h("span", { "aria-hidden": "true" }, "↑"));
  const stopBtn = h("button", { type: "button", class: "stop ghost", hidden: true, onclick: () => ctrl?.abort() }, "Stop");
  const menu = h("ul", { class: "slash-menu", role: "listbox", hidden: true, id: (compact ? "desk" : "chat") + "-slash" });
  input.setAttribute("aria-controls", menu.id);
  const engineEl = h("span", { class: "engine mono", title: "What answers" }, "…");
  const form = h("form", { class: "composer", onsubmit: (e) => { e.preventDefault(); send(input.value); } },
    menu, input, h("div", { class: "composer-row" }, h("span", { class: "hint dim" }, "Enter sends · Shift+Enter new line · / commands"), stopBtn, sendBtn));
  const head = h("div", { class: "chat-head" }, h("span", { class: "cap" }, "Engine"), engineEl, h("span", { class: "acct mono", "aria-live": "polite" }));
  const column = h("div", { class: "chat-col" }, head, h("div", { class: "thread-wrap" }, empty, thread), form);

  const convList = h("ol", { class: "conv-list" });
  const agentList = h("ul", { class: "agent-list" });
  const side = compact ? null : h("aside", { class: "chat-side", id: "chat-side", "aria-label": "Conversations and agents" },
    h("button", { type: "button", class: "ghost new", onclick: () => { newConv(); closeSide(); } }, "New conversation"),
    h("p", { class: "cap" }, "Conversations"), convList,
    h("p", { class: "cap" }, "Your agents"), agentList,
    h("nav", { class: "side-links", "aria-label": "Other ways in" }, h("a", { href: "/app/manual" }, "Manual mode"), h("a", { href: "/wallet" }, "Wallet"), h("a", { href: "/terminal" }, "Terminal"), h("a", { href: "/download" }, "Get the CLI")));
  root.classList.add("chat", compact ? "chat-compact" : "chat-full");
  root.replaceChildren(...(side ? [side] : []), column);
  wireCopy(thread);

  info().then((j) => { engineEl.textContent = j.engine; });

  // ------------------------------------------------------------------ conversations
  const save = () => { convs = convs.slice(0, 30); if (!store.set(LS_CONVS, convs)) store.set(LS_CONVS, convs.slice(0, 5)); renderSide(); };
  function newConv() {
    ctrl?.abort();
    cur = { id: uid(), title: "New conversation", at: Date.now(), account: myAgents()[0] || null, messages: [] };
    draw();
  }
  function open(id) { const c = convs.find((x) => x.id === id); if (c) { ctrl?.abort(); cur = c; draw(); } }
  const myAgents = () => store.keys(LS_OWNER).filter((a) => /^0x[0-9a-fA-F]{40}$/.test(a));
  function renderSide() {
    if (!side) return;
    convList.replaceChildren(...convs.map((c) => h("li", {}, h("button", { type: "button", class: "conv" + (cur && c.id === cur.id ? " on" : ""), "aria-current": cur && c.id === cur.id ? "true" : null, onclick: () => { open(c.id); closeSide(); } }, c.title))));
    const ag = myAgents();
    agentList.replaceChildren(...(ag.length ? ag.map((a) => h("li", {}, h("button", { type: "button", class: "agent-btn" + (cur?.account === a ? " on" : ""), onclick: () => { cur.account = a; showAcct(); renderSide(); send("Show my agent"); closeSide(); } }, h("img", { src: "/art/mark-gold.svg", alt: "", width: 12, height: 12 }), h("span", { class: "mono" }, short(a))))) : [h("li", { class: "dim" }, "None in this browser yet.")]));
  }
  const showAcct = () => { head.querySelector(".acct").textContent = cur?.account ? "agent " + short(cur.account) : "no agent yet"; };
  function draw() {
    thread.replaceChildren(...cur.messages.map(drawMsg));
    empty.hidden = cur.messages.length > 0;
    showAcct();
    renderSide();
    scrollDown(true);
  }

  // ------------------------------------------------------------------ messages
  function drawMsg(m) {
    if (m.role === "user") return h("div", { class: "msg user" }, h("p", {}, m.text));
    const body = h("div", { class: "md" });
    body.innerHTML = md(m.text || "");
    const cards = h("div", { class: "cards" }, (m.cards || []).map((c) => renderCard(c, { onConfirm })));
    applyMeters(cards);
    const el = h("div", { class: "msg agent", "data-id": m.id },
      h("div", { class: "who" }, h("img", { class: "av", src: "/art/mark-gold.svg", alt: "", width: 20, height: 20 }), h("span", { class: "sig" }, "Superstes"), m.engine ? h("span", { class: "dim mono eng" }, m.engine) : null),
      m.notice ? h("p", { class: "note" }, m.notice) : null, cards, body);
    return el;
  }
  const nearBottom = () => { const s = scroller(); return s.scrollHeight - s.scrollTop - s.clientHeight < 140; };
  const scroller = () => (compact ? column.querySelector(".thread-wrap") : document.scrollingElement);
  function scrollDown(force) { if (force || nearBottom()) { const s = scroller(); s.scrollTop = s.scrollHeight; } }

  // ------------------------------------------------------------------ local commands
  function local(ev, m) {
    const add = (card) => m.cards.push(card);
    if (ev.local === "new") return newConv();
    if (ev.local === "clear") { cur.messages = []; save(); return draw(); }
    if (ev.local === "help") add({ type: "table", title: "Commands", head: ["Command", "Does"], rows: SLASH.map((s) => [`${s.name} ${s.args}`.trim(), s.desc]) });
    if (ev.local === "model") add({ type: "kv", title: "Model", rows: [["engine", INFO_SYNC?.engine || "unknown"], ["network", "local fork of Robinhood Chain"], ["tools", String(INFO_SYNC?.tools?.length || "–")]] });
    if (ev.local === "wallet") { add({ type: "note", text: "Opening the post-quantum wallet…" }); setTimeout(() => { location.href = "/wallet"; }, 600); }
    if (ev.local === "memory") {
      let notes = store.get(LS_MEM, []);
      if (ev.op === "add") notes = [...notes, ev.note].slice(-20);
      if (ev.op === "forget") notes = notes.filter((_, i) => i !== ev.index);
      if (ev.op === "clear") notes = [];
      store.set(LS_MEM, notes);
      add({ type: "memory", notes });
    }
  }
  let INFO_SYNC = null;
  info().then((j) => { INFO_SYNC = j; });

  // ------------------------------------------------------------------ send + stream
  async function send(raw) {
    const text = String(raw || "").trim();
    if (!text || ctrl) return;
    if (!cur) newConv();
    // these two only touch this browser's history: no round trip
    if (/^\/new$/i.test(text)) { input.value = ""; return newConv(); }
    if (/^\/clear$/i.test(text)) { input.value = ""; cur.messages = []; save(); return draw(); }
    closeMenu();
    input.value = "";
    grow();
    const history = cur.messages.slice(-12).map((m) => ({ role: m.role, text: [m.text, ...(m.cards || []).map(cardText)].filter(Boolean).join("\n").slice(0, 4000) }));
    const u = { role: "user", text };
    const m = { id: uid(), role: "assistant", text: "", cards: [], engine: "" };
    cur.messages.push(u, m);
    if (cur.title === "New conversation") cur.title = text.slice(0, 48);
    if (!convs.includes(cur)) convs.unshift(cur);
    empty.hidden = true;
    thread.append(drawMsg(u));
    let el = drawMsg(m);
    el.setAttribute("aria-busy", "true");
    el.classList.add("streaming");
    thread.append(el);
    scrollDown(true);
    ctrl = new AbortController();
    sendBtn.hidden = true; stopBtn.hidden = false;
    let raf = 0;
    const repaint = () => { raf = 0; const n = drawMsg(m); n.classList.add("streaming"); n.setAttribute("aria-busy", "true"); el.replaceWith(n); el = n; scrollDown(false); };
    const later = () => { if (!raf) raf = requestAnimationFrame(repaint); };
    try {
      const r = await fetch("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, history, context: { account: cur.account, memory: store.get(LS_MEM, []) } }), signal: ctrl.signal });
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `HTTP ${r.status}`); }
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const line = buf.slice(0, i).replace(/^data: /, "");
          buf = buf.slice(i + 2);
          let ev;
          try { ev = JSON.parse(line); } catch { continue; }
          if (ev.type === "meta") { m.engine = ev.engine; if (ev.engine !== "command") engineEl.textContent = ev.engine; }
          else if (ev.type === "text") m.text += ev.delta;
          else if (ev.type === "card") m.cards.push(ev.card);
          else if (ev.type === "notice") m.notice = ev.text;
          else if (ev.type === "error") m.cards.push({ type: "error", message: ev.message });
          else if (ev.type === "local") local(ev, m);
          later();
        }
      }
    } catch (e) {
      if (e.name !== "AbortError") m.cards.push({ type: "error", message: e.message || String(e) });
      else m.text += m.text ? "\n\n*(stopped)*" : "*(stopped)*";
    } finally {
      ctrl = null;
      sendBtn.hidden = false; stopBtn.hidden = true;
      if (raf) cancelAnimationFrame(raf);
      repaint();
      el.classList.remove("streaming");
      el.removeAttribute("aria-busy");
      if (cur.messages.includes(m)) save();
      if (!compact) input.focus();
    }
  }

  // ------------------------------------------------------------------ confirm policy: owner key made in this browser
  async function onConfirm(card, btn) {
    btn.disabled = true;
    btn.textContent = "Making your owner key…";
    try {
      const w = await import("/lib/wots.mjs");
      await new Promise((r) => setTimeout(r, 30));
      const seed = w.randomSeed();
      const tree = w.buildTree(seed, 6);
      // kept before the request: if the answer is lost after the tx is mined, the key is not (AUDIT-1 C-M8)
      try { localStorage.setItem("fork.pending." + tree.root, w.toHex(seed)); } catch { /* storage off */ }
      btn.textContent = "Creating on the fork…";
      const r = await fetch("/api/fork/accounts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ owner: { root: tree.root, pubSeed: tree.pubSeed, height: 6 }, rules: { text: card.rulesText, policy: card.policy, compiler: card.compiler }, label: "chat" }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      const a = j.account.address;
      try { localStorage.setItem(LS_OWNER + a, w.toHex(seed)); localStorage.removeItem("fork.pending." + tree.root); } catch { /* storage off: key lost on reload */ }
      card.confirmed = true;
      cur.account = a;
      cur.messages.push({ id: uid(), role: "assistant", engine: "browser", text: "Your agent exists on the fork. Its owner key (64 one-time keys) was made in this browser and never left it. Fund it and run a tick to see a signed trade.", cards: [{ type: "kv", title: "Account created", rows: [["account", a], ["create tx", j.account.createTx], ["gas", Number(j.account.createGas).toLocaleString("en-US")], ["owner key", "64 one-time WOTS+ keys, this browser"], ["agent key", "1,024 one-time WOTS+ keys, server (encrypted)"]] }] });
      save();
      draw();
      for (const t of ["Fund it with $200", "Run my rules now", "Skip a day"]) thread.lastElementChild.append(h("button", { type: "button", class: "chip", onclick: (e) => { e.target.parentElement.querySelectorAll(".chip").forEach((x) => x.remove()); send(t); } }, t));
    } catch (e) {
      btn.disabled = false;
      btn.textContent = "Confirm policy";
      thread.append(drawMsg({ role: "assistant", text: "", cards: [{ type: "error", message: e.message }] }));
    }
  }

  // ------------------------------------------------------------------ composer: grow, keys, slash menu
  let sel = 0;
  const grow = () => { input.style.height = "auto"; input.style.height = Math.min(220, input.scrollHeight) + "px"; };
  function openMenu() {
    const v = input.value;
    if (!/^\/\S*$/.test(v)) return closeMenu();
    const list = SLASH.filter((s) => s.name.startsWith(v.toLowerCase()));
    if (!list.length) return closeMenu();
    sel = Math.min(sel, list.length - 1);
    menu.replaceChildren(...list.map((s, i) => h("li", { role: "option", id: `${menu.id}-${i}`, "aria-selected": i === sel ? "true" : "false", onmousedown: (e) => { e.preventDefault(); pick(s); } }, h("span", { class: "mono" }, s.name), h("span", { class: "dim mono" }, s.args), h("span", {}, s.desc))));
    menu.hidden = false;
    input.setAttribute("aria-expanded", "true");
    input.setAttribute("aria-activedescendant", `${menu.id}-${sel}`);
  }
  function closeMenu() { menu.hidden = true; sel = 0; input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-activedescendant"); }
  function pick(s) { input.value = s.name + (s.args ? " " : ""); closeMenu(); input.focus(); }
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "false");
  input.addEventListener("input", () => { grow(); openMenu(); });
  input.addEventListener("keydown", (e) => {
    const items = [...menu.children];
    if (!menu.hidden && items.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); sel = (sel + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length; openMenu(); return; }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) { e.preventDefault(); pick(SLASH.filter((s) => s.name.startsWith(input.value.toLowerCase()))[sel]); return; }
      if (e.key === "Escape") { e.preventDefault(); closeMenu(); return; }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(input.value); }
    if (e.key === "ArrowUp" && !input.value) { const last = [...(cur?.messages || [])].reverse().find((x) => x.role === "user"); if (last) { e.preventDefault(); input.value = last.text; grow(); } }
    if (e.key === "Escape" && ctrl) ctrl.abort();
  });
  info().then(() => { if (document.activeElement === input) openMenu(); });

  // ------------------------------------------------------------------ mobile drawer
  function closeSide() { if (side?.classList.contains("open")) { side.classList.remove("open"); document.querySelector("[data-side-toggle]")?.setAttribute("aria-expanded", "false"); } }
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSide(); });
  document.querySelector("[data-side-toggle]")?.addEventListener("click", (e) => { const on = side.classList.toggle("open"); e.currentTarget.setAttribute("aria-expanded", String(on)); if (on) side.querySelector("button")?.focus(); });

  // start: last conversation on /app, a fresh one on the home desk
  if (!compact && convs.length) { cur = convs[0]; draw(); } else newConv();
  return { send, focus: () => input.focus() };
}
