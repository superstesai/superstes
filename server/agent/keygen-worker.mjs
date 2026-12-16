// Builds a WOTS+ key tree off the main thread. Input: { seed: Uint8Array, height }. Output: { tree } (public part only).
import { parentPort, workerData } from "node:worker_threads";
import { buildTree, treeToJson } from "../../lib/wots.mjs";

try {
  const seed = new Uint8Array(workerData.seed);
  const t = buildTree(seed, workerData.height);
  seed.fill(0);
  parentPort.postMessage({ tree: treeToJson(t) });
} catch (e) {
  parentPort.postMessage({ error: String(e.message || e) });
}
