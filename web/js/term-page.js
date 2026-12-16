// /terminal: the full-size terminal window.
import "./site.js";
import { mountTerminal } from "./terminal.js";

const el = document.getElementById("term");
mountTerminal(el).then(() => el.querySelector(".term-loading")?.remove()).catch((e) => { el.querySelector("[data-screens]").textContent = "The terminal could not load: " + e.message; });
