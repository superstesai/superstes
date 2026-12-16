// Copies abi + bytecode of the two deployable contracts from contracts/out (forge build) to contracts/artifacts, which
// is committed, so the server can deploy them on the fork from a clean clone. test/artifacts.test.mjs checks they match.
// node scripts/export-artifacts.mjs
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, "$1")), "..");
const OUT = path.join(ROOT, "contracts", "artifacts");
fs.mkdirSync(OUT, { recursive: true });
for (const n of ["SuperstesAccount", "SuperstesFactory"]) {
  const a = JSON.parse(fs.readFileSync(path.join(ROOT, "contracts", "out", `${n}.sol`, `${n}.json`), "utf8"));
  const slim = { contractName: n, compiler: "solc 0.8.28, optimizer 2000 runs, cancun", abi: a.abi, bytecode: { object: a.bytecode.object }, deployedBytecode: { object: a.deployedBytecode.object } };
  fs.writeFileSync(path.join(OUT, `${n}.json`), JSON.stringify(slim) + "\n");
  console.log(`${n}: ${(a.deployedBytecode.object.length - 2) / 2} bytes runtime`);
}
