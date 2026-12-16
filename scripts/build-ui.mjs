// Bundles the home script (live data + ornaments), the lazy scroll story (GSAP + ScrollTrigger + Lenis) and the lazy WebGL module (three.js, tree-shaken) from web-src/
// into web/js/. esbuild and the libraries live in the tools dir, not in the repo: node scripts/build-ui.mjs
// (TOOLS=D:\Claude\tools\superstes-ui by default). Output is committed, so the site runs without this step.
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tools = process.env.TOOLS || "D:/Claude/tools/superstes-ui";
const require = createRequire(path.join(tools, "package.json"));
const esbuild = require("esbuild");
const common = { bundle: true, format: "esm", minify: process.env.DEV ? false : true, target: "es2020", legalComments: "eof", nodePaths: [path.join(tools, "node_modules")], logLevel: "info", metafile: true };
const r1 = await esbuild.build({ ...common, entryPoints: [path.join(root, "web-src/home.js")], outfile: path.join(root, "web/js/home.js"), external: ["/js/gl.js", "/js/chat.js", "/js/story.js"] });
const r3 = await esbuild.build({ ...common, entryPoints: [path.join(root, "web-src/story.js")], outfile: path.join(root, "web/js/story.js") });
const r2 = await esbuild.build({ ...common, entryPoints: [path.join(root, "web-src/gl/index.js")], outfile: path.join(root, "web/js/gl.js") });
for (const r of [r1, r2, r3]) for (const [f, o] of Object.entries(r.metafile.outputs)) console.log(f, (o.bytes / 1024).toFixed(1), "KB");
