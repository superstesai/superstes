// Safe markdown for agent replies: the text is HTML-escaped FIRST, then a small subset is turned into tags
// (paragraphs, lists, **bold**, *italic*, `code`, ``` fenced code with a copy button, [links](https:// or /path)).
// No raw HTML from the model ever reaches the page.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function inline(s) {
  return s
    .replace(/`([^`\n]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, "$1<em>$2</em>")
    .replace(/\[([^\]\n]{1,80})\]\(((?:https?:\/\/|\/(?!\/))[^\s)"'<>]{1,300})\)/g, (_, t, u) => `<a href="${u}"${u.startsWith("/") ? "" : ' rel="noopener noreferrer" target="_blank"'}>${t}</a>`);
}

/** Markdown text -> safe HTML string. */
export function md(src) {
  const out = [];
  const parts = String(src ?? "").split(/```/);
  parts.forEach((part, i) => {
    if (i % 2 === 1) {
      const body = part.replace(/^[a-z0-9-]*\n/i, "");
      out.push(`<div class="code"><button type="button" class="copy" data-copy-code>Copy</button><pre><code>${esc(body.replace(/\n$/, ""))}</code></pre></div>`);
      return;
    }
    for (const block of esc(part).split(/\n{2,}/)) {
      const lines = block.split("\n").filter((l) => l.trim());
      if (!lines.length) continue;
      if (lines.every((l) => /^\s*[-*] /.test(l))) out.push("<ul>" + lines.map((l) => `<li>${inline(l.replace(/^\s*[-*] /, ""))}</li>`).join("") + "</ul>");
      else if (lines.every((l) => /^\s*\d+[.)] /.test(l))) out.push("<ol>" + lines.map((l) => `<li>${inline(l.replace(/^\s*\d+[.)] /, ""))}</li>`).join("") + "</ol>");
      else if (/^#{1,3} /.test(lines[0])) out.push(`<p class="h">${inline(lines[0].replace(/^#+ /, ""))}</p>` + (lines.length > 1 ? `<p>${lines.slice(1).map(inline).join("<br>")}</p>` : ""));
      else out.push(`<p>${lines.map(inline).join("<br>")}</p>`);
    }
  });
  return out.join("");
}

/** Copy buttons inside rendered markdown (event delegation on a container). */
export function wireCopy(root) {
  root.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-copy-code]");
    if (!b) return;
    const text = b.parentElement.querySelector("code")?.textContent || "";
    try { await navigator.clipboard.writeText(text); b.textContent = "Copied"; } catch { b.textContent = "Select and copy"; }
    setTimeout(() => (b.textContent = "Copy"), 1600);
  });
}
