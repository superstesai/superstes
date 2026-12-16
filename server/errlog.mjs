// Keeps the last 200 console.error / console.warn lines in memory for the admin panel's "error log tail". The lines
// still go to stderr (journald on the VPS) as before. Import once, first, in serve.mjs.
const MAX = 200;
const lines = [];
for (const level of ["error", "warn"]) {
  const orig = console[level].bind(console);
  console[level] = (...args) => {
    try {
      const text = args.map((a) => (a instanceof Error ? a.message : typeof a === "string" ? a : JSON.stringify(a))).join(" ");
      lines.push({ at: new Date().toISOString(), level, text: text.slice(0, 500) });
      if (lines.length > MAX) lines.splice(0, lines.length - MAX);
    } catch { /* never break logging */ }
    orig(...args);
  };
}
/** The newest n lines, oldest first. */
export const tail = (n = 40) => lines.slice(-n);
