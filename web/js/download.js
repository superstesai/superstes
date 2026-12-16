// /download: file names, sizes, hashes and build time from /download/manifest.json (made by `npm run build`); the
// install lines carry this site's own origin.
import { $, $$ } from "./site.js";
import { wireCopy } from "./md.js";

const O = location.origin;
const kb = (n) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${(n / 1024).toFixed(1)} KB`);
const set = (k, v) => { for (const el of $$(`[data-f="${k}"]`)) el.textContent = v; };

for (const c of $$("[data-cmd]")) c.textContent = c.dataset.cmd === "sh" ? `curl -fsSL ${O}/install.sh | bash` : `iex (irm ${O}/install.ps1)`;
wireCopy(document.body);
document.body.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-copy]");
  if (!b) return;
  try { await navigator.clipboard.writeText(b.previousElementSibling.textContent); b.textContent = "Copied"; } catch { b.textContent = "Select it"; }
  setTimeout(() => (b.textContent = "Copy"), 1500);
});

function quick(m) {
  const tgz = m?.files.find((f) => f.kind === "cli")?.name || "superstes-<version>.tgz";
  const q = {
    win: `# PowerShell: download, check, install\niex (irm ${O}/install.ps1)\n\n# or by hand\nirm ${O}/download/${tgz} -OutFile ${tgz}\ncertutil -hashfile ${tgz} SHA256\nnpm i -g .\\${tgz}\n\nsuperstes setup\nsuperstes`,
    mac: `curl -fsSL ${O}/install.sh | bash\n\n# or by hand\ncurl -fsSLO ${O}/download/${tgz}\nshasum -a 256 ${tgz}\nnpm i -g ./${tgz}\n\nsuperstes setup\nsuperstes`,
    lin: `curl -fsSL ${O}/install.sh | bash\n\n# or by hand\ncurl -fsSLO ${O}/download/${tgz}\nsha256sum ${tgz}\nnpm i -g ./${tgz}\n\nsuperstes setup\nsuperstes`,
    "v-win": `certutil -hashfile ${tgz} SHA256\n# or\nGet-FileHash ${tgz} -Algorithm SHA256`,
    "v-nix": `shasum -a 256 ${tgz}     # macOS\nsha256sum ${tgz}         # Linux`,
  };
  for (const [k, v] of Object.entries(q)) $(`[data-q="${k}"]`).textContent = v;
}

// OS tabs: arrows move, the active tab follows
const tabs = $$('[role="tab"]');
function pick(t) {
  for (const x of tabs) { const on = x === t; x.setAttribute("aria-selected", String(on)); x.tabIndex = on ? 0 : -1; $("#" + x.getAttribute("aria-controls")).hidden = !on; }
  t.focus();
}
for (const t of tabs) {
  t.addEventListener("click", () => pick(t));
  t.addEventListener("keydown", (e) => { const i = tabs.indexOf(t); if (e.key === "ArrowRight") pick(tabs[(i + 1) % tabs.length]); if (e.key === "ArrowLeft") pick(tabs[(i + tabs.length - 1) % tabs.length]); });
}
const ua = navigator.userAgent;
if (/Mac/.test(ua)) pick($("#t-mac")); else if (/Linux|X11/.test(ua) && !/Android/.test(ua)) pick($("#t-lin"));
document.activeElement?.blur?.();

try {
  const r = await fetch("/download/manifest.json", { cache: "no-store" });
  if (!r.ok) throw new Error("no manifest");
  const m = await r.json();
  const cli = m.files.find((f) => f.kind === "cli"), src = m.files.find((f) => f.kind === "source");
  set("version", m.version);
  set("commit", m.commit);
  set("built", new Date(m.builtAt).toISOString().replace("T", " ").slice(0, 16) + " UTC");
  set("cli-name", cli.name); set("cli-size", kb(cli.bytes)); set("cli-sha", cli.sha256);
  set("src-name", src.name); set("src-size", kb(src.bytes)); set("src-sha", src.sha256);
  $('[data-f="cli-href"]').href = "/download/" + cli.name;
  $('[data-f="src-href"]').href = "/download/" + src.name;
  if (m.github) { const a = Object.assign(document.createElement("a"), { href: m.github, rel: "noopener", textContent: "Repository on GitHub" }); $('[data-f="github"]').append(a); }
  quick(m);
} catch {
  $("#dl-missing").hidden = false;
  for (const a of $$(".dl-card .btn")) { a.removeAttribute("href"); a.setAttribute("aria-disabled", "true"); }
  quick(null);
}
