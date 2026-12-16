// Launch gate (OBSIGN's pattern): web/ never contains the ticker, CA or buy link. This builds web-launched/: the same
// pages with the token strip switched on and placeholder CA / buy URL. When the admin panel sets Launched (with a valid
// CA), serve.mjs serves web-launched/ with the saved CA and buy URL swapped in, so launch day needs no rebuild.
// `npm run build`.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const brand = JSON.parse(fs.readFileSync(path.join(root, "brand.json"), "utf8"));
const { LAUNCH_PLACEHOLDER } = await import("../server/admin.mjs");
const src = path.join(root, "web"), out = path.join(root, "web-launched");
const next = out + ".next";
fs.rmSync(next, { recursive: true, force: true });
fs.mkdirSync(path.join(next, "partials"), { recursive: true });
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const strip = `<div class="token-strip"><span>$${esc(brand.ticker)}</span><span>CA <span class="mono break">${LAUNCH_PLACEHOLDER.ca}</span></span><a href="${LAUNCH_PLACEHOLDER.buy}" rel="noopener">Buy $${esc(brand.ticker)}</a></div>`;
// home blocks behind the launch gate: the pre-launch text between <!--@ca--> / <!--@tokensec--> markers is swapped here
const ca = `<span class="cap">$${esc(brand.ticker)} CA</span><span class="break" data-ca>${LAUNCH_PLACEHOLDER.ca}</span><button type="button" class="ghost" data-copy="${LAUNCH_PLACEHOLDER.ca}">Copy</button>`;
const tokensec = `
        <h2 id="token-h">$${esc(brand.ticker)} is live.</h2>
        <p>The token trades on Pons. The address below comes from the launch settings on the server; check it before you buy.</p>
        <dl>
          <dt>Ticker</dt><dd>$${esc(brand.ticker)}</dd>
          <dt>Contract</dt><dd class="mono break">${LAUNCH_PLACEHOLDER.ca}</dd>
          <dt>Chain</dt><dd>${esc(brand.chain)}</dd>
          <dt>Buy</dt><dd><a href="${LAUNCH_PLACEHOLDER.buy}" rel="noopener">Buy $${esc(brand.ticker)} on Pons</a></dd>
        </dl>
      `;
const gate = (html) => html.replace(/<!--@ca-->[\s\S]*?<!--\/@ca-->/g, ca).replace(/<!--@tokensec-->[\s\S]*?<!--\/@tokensec-->/g, tokensec);
const tickerRx = new RegExp("\\$" + brand.ticker + "\\b|\\b" + brand.ticker + "\\b");
let pages = 0;
for (const f of fs.readdirSync(src)) {
  if (!f.endsWith(".html")) continue;
  const html = fs.readFileSync(path.join(src, f), "utf8");
  if (tickerRx.test(html)) throw new Error(`web/${f}: ticker found in the pre-launch tree`);
  fs.writeFileSync(path.join(next, f), gate(html));
  pages++;
}
for (const f of fs.readdirSync(path.join(src, "partials"))) {
  const html = fs.readFileSync(path.join(src, "partials", f), "utf8");
  if (tickerRx.test(html)) throw new Error(`web/partials/${f}: ticker found in the pre-launch tree`);
  fs.writeFileSync(path.join(next, "partials", f), html.replace("<!--@token-->", strip));
}
fs.rmSync(out, { recursive: true, force: true });
fs.renameSync(next, out);
console.log(`web-launched/: ${pages} pages, token strip on (CA and buy URL are placeholders, swapped at serve time once Launched)`);
