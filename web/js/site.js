// Shared helpers for every page. Pages only talk to /api/* (see docs/API.md).
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

export async function api(path) {
  const r = await fetch(path, { headers: { accept: "application/json" } });
  const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
export async function post(path, body = {}) {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export const short = (h, n = 6) => (h ? `${h.slice(0, n + 2)}…${h.slice(-4)}` : "");
export const usd = (x, d = 2) => (x == null ? "–" : "$" + Number(x).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }));
export const num = (x) => (x == null ? "–" : Number(x).toLocaleString("en-US"));
export const units = (raw, dec, sig = 6) => { const v = Number(raw) / 10 ** dec; return v === 0 ? "0" : v.toLocaleString("en-US", { maximumSignificantDigits: sig }); };
export function utc(sec) {
  if (!sec) return "–";
  return new Date(sec * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC";
}
export function ago(sec) {
  if (!sec) return "never";
  const d = Math.max(0, Math.floor(Date.now() / 1000) - sec);
  return d < 90 ? `${d} s ago` : d < 5400 ? `${Math.round(d / 60)} min ago` : `${Math.round(d / 3600)} h ago`;
}

let tt;
export function toast(msg, bad = false) {
  let el = $("#toast");
  if (!el) { el = Object.assign(document.createElement("div"), { id: "toast" }); el.setAttribute("role", "status"); document.body.append(el); }
  el.textContent = msg;
  el.className = bad ? "bad" : "";
  el.hidden = false;
  clearTimeout(tt);
  tt = setTimeout(() => (el.hidden = true), bad ? 7000 : 4000);
}
export const fail = (e) => toast(e?.message || String(e), true);

/** Run an async click handler with the button disabled. */
export function busy(btn, fn) {
  btn.addEventListener("click", async (ev) => {
    ev.preventDefault();
    if (btn.disabled) return;
    const label = btn.textContent;
    btn.disabled = true;
    try { await fn(ev); } catch (e) { fail(e); } finally { btn.disabled = false; btn.textContent = label; }
  });
}

// mark the current page in the nav
const here = location.pathname.replace(/\/+$/, "") || "/";
for (const a of $$("nav.main a")) if (a.getAttribute("href") === here) a.setAttribute("aria-current", "page");
