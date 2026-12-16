// Builds web/download/ for the /download page (part of `npm run build`):
//   superstes-<version>.tgz        `npm pack` of cli/ (the exact package `npm i -g` installs)
//   superstes-source-<commit>.zip  `git archive` of the tracked files at HEAD, without screenshots, the owner's
//                                  original art and the style references (large, not source)
//   checksums.txt                  SHA-256 per file (what install.sh / install.ps1 verify)
//   manifest.json                  version, sizes, hashes, commit, build time (UTC) for the page
// web/download/ is gitignored: it is rebuilt from the repository, never edited.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "web", "download");
const brand = JSON.parse(fs.readFileSync(path.join(root, "brand.json"), "utf8"));
const pkg = JSON.parse(fs.readFileSync(path.join(root, "cli", "package.json"), "utf8"));
const EXCLUDE = ["shots", "web/art/src", "ref"];
const sha256 = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const run = (cmd, args, cwd = root) => execFileSync(cmd, args, { cwd, encoding: "utf8" });
// npm is a .cmd on Windows: one quoted command line through the shell (fixed arguments, no user input)
const npm = (args, cwd) => execFileSync(["npm", ...args.map((a) => JSON.stringify(a))].join(" "), { cwd, encoding: "utf8", shell: true });

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

// 1. the CLI tarball
const packed = JSON.parse(npm(["pack", "--json", "--pack-destination", out], path.join(root, "cli")))[0];
const tgz = `superstes-${pkg.version}.tgz`;
if (packed.filename !== tgz) fs.renameSync(path.join(out, packed.filename), path.join(out, tgz));

// 2. the source zip (tracked files only)
const commit = run("git", ["rev-parse", "--short=10", "HEAD"]).trim();
const zip = `superstes-source-${commit}.zip`;
run("git", ["archive", "--format=zip", "-o", path.join(out, zip), "HEAD", "--", ".", ...EXCLUDE.map((p) => `:(exclude)${p}`)]);

// 3. checksums + manifest
const files = [
  { name: tgz, kind: "cli", note: `npm pack of cli/ (${packed.entryCount} files)` },
  { name: zip, kind: "source", note: `git archive of ${commit}, tracked files; without ${EXCLUDE.join(", ")}` },
].map((f) => ({ ...f, bytes: fs.statSync(path.join(out, f.name)).size, sha256: sha256(path.join(out, f.name)) }));
fs.writeFileSync(path.join(out, "checksums.txt"), files.map((f) => `${f.sha256}  ${f.name}`).join("\n") + "\n");
const manifest = { name: brand.npm, version: pkg.version, node: pkg.engines.node, commit, builtAt: new Date().toISOString(), github: brand.github || null, published: false, files };
fs.writeFileSync(path.join(out, "manifest.json"), JSON.stringify(manifest, null, 1) + "\n");
for (const f of files) console.log(`${f.name}  ${(f.bytes / 1024).toFixed(1)} KB  sha256 ${f.sha256}`);
console.log(`web/download/: checksums.txt, manifest.json (commit ${commit})`);
