// /app: the chat, plus a docked terminal that loads only when opened.
import "./site.js";
import { mountChat } from "./chat.js";

const chat = mountChat(document.getElementById("chat"));
const dock = document.getElementById("dock");
const toggle = document.getElementById("dock-toggle");
let term = null;

async function setDock(open) {
  dock.hidden = !open;
  toggle.setAttribute("aria-expanded", String(open));
  document.body.classList.toggle("docked", open);
  if (open) {
    try { term ||= await (await import("./terminal.js")).mountTerminal(dock.querySelector(".term-window"), { compact: true }); term.focus(); } catch (e) { dock.querySelector("[data-screens]").textContent = "The terminal could not load: " + e.message; }
  } else { toggle.focus(); chat.focus(); }
}
toggle.addEventListener("click", () => setDock(dock.hidden));
document.getElementById("dock-close").addEventListener("click", () => setDock(false));
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !dock.hidden && dock.contains(document.activeElement) && !document.activeElement.closest(".xterm")) setDock(false); });
const q = new URLSearchParams(location.search).get("q");
if (q && q.length <= 2000) chat.send(q);
