// `superstes` with no arguments: the interactive terminal agent. node:readline + ANSI only. Banner, slash-command
// completion (Tab), multi-line input (end a line with \), streaming replies, tool cards drawn with box characters,
// Ctrl+C stops a reply (twice on an empty line quits), history in ~/.superstes/sessions/.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { runTurn, chatEngine, RULES_LABEL } from "./agent/loop.mjs";
import { httpTransport } from "./agent/tools.mjs";
import { SLASH_SPEC, slashComplete } from "./agent/commands.mjs";
import { renderCard, table, C } from "./agent/ansi.mjs";
import * as w from "./wots.mjs";
import { encryptSeed, fingerprint, MIN_PASSPHRASE } from "./keystore.mjs";
import * as H from "./home.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
export const SOUL = fs.readFileSync(path.join(here, "agent", "persona", "SOUL.md"), "utf8");
export const SKILLS = fs.readdirSync(path.join(here, "agent", "persona", "skills")).filter((f) => f.endsWith(".md")).sort().map((f) => {
  const body = fs.readFileSync(path.join(here, "agent", "persona", "skills", f), "utf8");
  return { name: f.slice(0, -3), summary: (body.match(/^summary:\s*(.+)$/m) || [])[1] || "", body };
});

const WORDMARK = [
  "  ███ █ █ ███ ███ ███  ██ ███ ███  ██",
  "  █▄▄ █ █ █▄█ █▄▄ █▄▀  ▀▄  █  █▄▄  ▀▄",
  "  ▄▄█ ▀▄▀ █   █▄▄ █ █ ▄▄▀  █  █▄▄ ▄▄▀",
];
// the keytree mark: eight keys around the one-time star
const GLYPH = ["■ ■ ■", "■ ✦ ■", "■ ■ ■"];

export function banner({ version, engine, api, account }) {
  const lines = WORDMARK.map((l, i) => "  " + C.gold(GLYPH[i]) + C.bone(l));
  lines.push("", `  ${C.dim("version")} ${C.bone(version)}   ${C.dim("brain")} ${C.bone(engine)}   ${C.dim("network")} ${C.bone("fork of Robinhood Chain")}`);
  lines.push(`  ${C.dim("site")} ${C.bone(api)}   ${C.dim("agent")} ${C.bone(account || "none yet")}`);
  lines.push("", C.dim("  Plain words in. /help for commands. Tab completes. End a line with \\ for more lines. Ctrl+C stops a reply."), "");
  return lines.join("\n");
}

/** Make and save an owner key tree (encrypted) and create the account on the site's fork from a policy card. */
export async function confirmPolicy(card, { t, ask, out }) {
  let pass = process.env.SUPERSTES_KEY_PASSPHRASE || "";
  if (pass.length < MIN_PASSPHRASE) pass = await ask(`passphrase for the owner key file (min ${MIN_PASSPHRASE} chars, not shown): `, true);
  if (pass.length < MIN_PASSPHRASE) throw new Error(`passphrase too short (min ${MIN_PASSPHRASE})`);
  out(C.dim("making your owner key tree here (64 one-time keys)…"));
  const seed = w.randomSeed();
  const tree = w.buildTree(seed, 6);
  const fp = fingerprint(seed);
  const pending = path.join(H.keysDir(), `pending-${fp}.json`);
  fs.writeFileSync(pending, JSON.stringify(encryptSeed(seed, pass, { kind: "wots-tree", role: "owner", height: 6, root: tree.root, pubSeed: tree.pubSeed }), null, 1), { mode: 0o600, flag: "wx" });
  seed.fill(0);
  const r = await t.post("/api/fork/accounts", { owner: { root: tree.root, pubSeed: tree.pubSeed, height: 6 }, rules: { text: card.rulesText, policy: card.policy, compiler: card.compiler }, label: "cli" });
  const a = r.account.address;
  const final = path.join(H.keysDir(), `owner-${a}.json`);
  fs.renameSync(pending, final);
  H.saveState({ ...H.loadState(), account: a });
  return { address: a, tx: r.account.createTx, gas: r.account.createGas, keyFile: final };
}

export async function interactive({ version, api, symbols }) {
  const cfg = H.loadConfig();
  const engine = chatEngine(H.engineSettings(cfg));
  const t = httpTransport(api);
  const state = H.loadState();
  let session = H.newSession();
  let history = [];
  let ctrl = null;
  let lastPolicy = null;
  const color = !!process.stdout.isTTY && !process.env.NO_COLOR;
  const out = (s = "") => process.stdout.write((color ? String(s) : String(s).replace(/\x1b\[[0-9;]*m/g, "")) + "\n");
  const width = () => Math.min(process.stdout.columns || 90, 100);

  out(banner({ version, engine: engine?.label || RULES_LABEL, api, account: state.account }));
  if (!cfg) out(C.dim("  no config yet: `superstes setup` picks a brain (Anthropic, any OpenAI-compatible URL, or the rules engine).\n"));

  const histFile = H.file("history");
  let saved = [];
  try { saved = fs.readFileSync(histFile, "utf8").split("\n").filter(Boolean).slice(-200).reverse(); } catch { /* first run */ }
  const rl = readline.createInterface({
    input: process.stdin, output: process.stdout, terminal: !!process.stdout.isTTY, history: saved, historySize: 200,
    completer: (line) => (line.startsWith("/") ? [slashComplete(line.split(" ")[0]).map((x) => x + " "), line] : [[], line]),
  });
  let muted = false;
  const origWrite = rl._writeToOutput?.bind(rl);
  if (origWrite) rl._writeToOutput = (s) => { if (!muted || /\n/.test(s)) origWrite(s); };
  const ask = (q, hide = false) => new Promise((res) => { rl.question(C.gold(q), (a) => { muted = false; if (hide) out(""); res(a.trim()); }); muted = hide; });
  let closed = false;
  const prompt = () => { if (closed) return; rl.setPrompt(C.gold("superstes ›") + " "); rl.prompt(); };

  let lastSigint = 0;
  rl.on("SIGINT", () => {
    if (ctrl) { ctrl.abort(); out(C.dim("\n(stopped)")); return; }
    if (Date.now() - lastSigint < 1500) { rl.close(); return; }
    lastSigint = Date.now();
    out(C.dim("\n(Ctrl+C again to quit)"));
    prompt();
  });
  // one turn at a time: lines typed (or piped) during a reply wait their turn
  let queue = Promise.resolve();
  rl.on("close", () => { closed = true; }, { once: true });
  rl.on("close", () => queue.then(() => { out(C.dim("\nThe witness logs off. History: " + session.file)); process.exit(0); }));

  let buffer = [];
  rl.on("line", (line) => {
    try { fs.mkdirSync(H.home(), { recursive: true }); fs.appendFileSync(histFile, line + "\n", { mode: 0o600 }); } catch { /* history is optional */ }
    if (line.endsWith("\\")) { buffer.push(line.slice(0, -1)); rl.setPrompt(C.dim("        … ")); return rl.prompt(); }
    const text = [...buffer, line].join("\n").trim();
    buffer = [];
    if (!text) return prompt();
    queue = queue.then(async () => {
      try { await turn(text); } catch (e) { out(C.bad("error") + " " + C.bone(e.message)); }
      prompt();
    });
  });

  async function local(ev) {
    if (ev.local === "help") return out(table(["command", "arguments", "does"], SLASH_SPEC.map((s) => [s.name, s.args, s.desc]), width()));
    if (ev.local === "clear") return console.clear();
    if (ev.local === "new") { history = []; session = H.newSession(); return out(C.dim("new conversation: " + session.file)); }
    if (ev.local === "model") return out(renderCard({ type: "kv", title: "Model", rows: [["brain", engine?.label || RULES_LABEL], ["config", cfg ? H.file("config.json") : "none (superstes setup)"], ["site", api]] }, width()));
    if (ev.local === "wallet") return out(renderCard({ type: "kv", title: "Wallet", rows: [["agent", H.loadState().account || "none yet"], ["owner keys", H.keysDir()], ["open", `${api}/wallet`]] }, width()));
    if (ev.local === "memory") { const notes = ev.op === "add" ? H.memoryOp("add", ev.note) : ev.op === "forget" ? H.memoryOp("forget", ev.index + 1) : H.memoryOp(ev.op); return out(renderCard({ type: "kv", title: `Memory · ${notes.length} notes`, rows: notes.length ? notes.map((n, i) => [String(i + 1), n]) : [["", "no notes; /memory add <note>"]] }, width())); }
  }

  async function turn(text) {
    ctrl = new AbortController();
    const cards = [];
    let reply = "";
    let midLine = false;
    session.append({ role: "user", text });
    const emit = (ev) => {
      if (ev.type === "meta" && ev.engine !== "command") { out(C.gold("✦ SUPERSTES ") + C.dim(ev.engine)); }
      else if (ev.type === "text") { process.stdout.write(color ? C.bone(ev.delta) : ev.delta); reply += ev.delta; midLine = !ev.delta.endsWith("\n"); }
      else if (ev.type === "tool") out(C.dim(`  → ${ev.name}`));
      else if (ev.type === "card") { if (midLine) { out(); midLine = false; } cards.push(ev.card); out(renderCard(ev.card, width())); if (ev.card.type === "policy" && ev.card.ok) lastPolicy = ev.card; }
      else if (ev.type === "notice") out(C.dim("  " + ev.text));
      else if (ev.type === "error") out(C.bad("error") + " " + C.bone(ev.message));
      else if (ev.type === "local") pendingLocal = ev;
    };
    let pendingLocal = null;
    const server = async (name, args) => {
      if (name === "schedule") { const r = await t.post("/api/jobs", args); return { job: r.job, cards: [r.job] }; }
      if (name === "cancel") { await t.post(`/api/jobs/${args.id}/cancel`, {}); return { cards: [{ type: "note", text: `job ${args.id} cancelled` }] }; }
      const r = await t.get("/api/jobs" + (args.account ? "?account=" + args.account : ""));
      return { cards: r.jobs.length ? r.jobs : [{ type: "note", text: "no schedules yet" }] };
    };
    await runTurn({ text, history, context: { account: H.loadState().account || null, memory: H.loadMemory() }, transport: t, symbols, engine, soul: SOUL, skills: SKILLS, server, emit, signal: ctrl.signal });
    ctrl = null;
    if (midLine) out();
    if (pendingLocal) await local(pendingLocal);
    history = [...history, { role: "user", text }, { role: "assistant", text: reply }].slice(-16);
    session.append({ role: "assistant", text: reply, cards });
    if (lastPolicy && cards.includes(lastPolicy)) {
      const yes = (await ask("confirm this policy and create your agent on the fork? [y/N] ")).toLowerCase() === "y";
      if (yes) {
        const r = await confirmPolicy(lastPolicy, { t, ask, out });
        out(renderCard({ type: "kv", title: "Account created", rows: [["account", r.address], ["create tx", r.tx], ["gas", Number(r.gas).toLocaleString("en-US")], ["owner key file", r.keyFile]] }, width()));
        out(C.dim("next: /fund 200, then /tick"));
      }
      lastPolicy = null;
    }
  }
  prompt();
}
