// Head cut-outs for the hero (BRIEF-UI2: the title sits in front of the wings but BEHIND the head). The head is
// segmented once with @imgly/background-removal-node in the tools dir (crop.cjs + seg.mjs there, model "medium"), which
// writes seg-<name>.png (alpha) and seg-<name>.json (crop box). This script turns them into full-frame transparent WebPs
// that line up pixel for pixel with the hero art: web/art/hero-desktop-head.webp (1600 wide) and
// web/art/hero-mobile-head.webp (900 wide). Gold halo rays the segmenter let through are removed (saturated pixels),
// faint alpha is dropped and the edge is feathered about 2 px. node scripts/art-head.mjs (TOOLS=... as build-ui.mjs)
import path from "node:path";
import fs from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tools = process.env.TOOLS || "D:/Claude/tools/superstes-ui";
const sharp = createRequire(path.join(tools, "package.json"))("sharp");
const SRC = path.join(root, "web", "art", "src");
const OUT = path.join(root, "web", "art");

for (const [name, W] of [["hero-desktop", 1600], ["hero-mobile", 900]]) {
  const { box, full } = JSON.parse(fs.readFileSync(path.join(tools, `seg-${name}.json`), "utf8"));
  const seg = await sharp(path.join(tools, `seg-${name}.png`)).toColourspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = seg.info;
  const px = seg.data;
  const alpha = Buffer.alloc(width * height);
  for (let i = 0; i < width * height; i++) {
    const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2], a = px[i * 4 + 3] / 255;
    const sat = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
    const gold = Math.min(1, Math.max(0, (sat - 0.2) / 0.12)); // marble is sepia (sat ~0.12); the halo rays are gold (sat 0.3+)
    let v = a * (1 - gold);
    v = v < 0.35 ? 0 : Math.min(1, (v - 0.35) / 0.4);
    alpha[i] = Math.round(v * 255);
  }
  // feather the edge, then place the crop on a transparent frame the size of the original art
  const soft = await sharp(alpha, { raw: { width, height, channels: 1 } }).blur(1.6).extractChannel(0).raw().toBuffer(); // keep one channel (raw output may expand to sRGB)
  const rgb = await sharp(path.join(SRC, name + ".jpg")).extract(box).removeAlpha().toColourspace("srgb").raw().toBuffer(); // the art may be stored as greyscale: force 3 channels
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) { rgba[i * 4] = rgb[i * 3]; rgba[i * 4 + 1] = rgb[i * 3 + 1]; rgba[i * 4 + 2] = rgb[i * 3 + 2]; rgba[i * 4 + 3] = soft[i]; }
  const head = await sharp(rgba, { raw: { width, height, channels: 4 } }).png().toBuffer();
  const frame = await sharp({ create: { width: full[0], height: full[1], channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([{ input: head, left: box.left, top: box.top }]).png().toBuffer();
  const out = path.join(OUT, `${name}-head.webp`);
  await sharp(frame).resize({ width: W }).webp({ quality: 78, alphaQuality: 80, effort: 6 }).toFile(out);
  console.log(`${path.relative(root, out)}  ${(fs.statSync(out).size / 1024).toFixed(1)} KB  (crop ${box.width}x${box.height} at ${box.left},${box.top} of ${full.join("x")})`);
}
