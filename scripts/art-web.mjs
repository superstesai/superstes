// Web versions of the owner art in web/art/src (never served): AVIF + WebP + JPG at 2400/1600/900, plus the derived
// layers the home page needs: depth maps for the 2.5D hero, wing cut-outs (alpha WebP) that sit over the title, a marble
// crop for the letters, and a static grain tile. sharp is not a repo dependency: it lives in the tools dir.
// node scripts/art-web.mjs   (TOOLS=D:\Claude\tools\superstes-ui by default)
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(process.env.TOOLS || "D:/Claude/tools/superstes-ui", "package.json"));
const sharp = require("sharp");
const SRC = path.join(root, "web/art/src"), OUT = path.join(root, "web/art");
const WIDTHS = [2400, 1600, 900];
const ART = { "hero-desktop": 2400, "hero-mobile": 1600, "eye-detail": 2400, keytree: 1600, qday: 2400, killtest: 2400, finale: 2400 };
const sizes = {};

for (const [name, max] of Object.entries(ART)) {
  for (const w of WIDTHS.filter((x) => x <= max)) {
    const base = sharp(path.join(SRC, name + ".jpg")).resize({ width: w });
    const q = w >= 2400 ? 0 : w >= 1600 ? 1 : 2;
    await base.clone().avif({ quality: [46, 50, 52][q], effort: 6 }).toFile(path.join(OUT, `${name}-${w}.avif`));
    await base.clone().webp({ quality: [70, 74, 76][q], effort: 6 }).toFile(path.join(OUT, `${name}-${w}.webp`));
    await base.clone().jpeg({ quality: [70, 74, 76][q], mozjpeg: true, progressive: true }).toFile(path.join(OUT, `${name}-${w}.jpg`));
    for (const ext of ["avif", "webp", "jpg"]) sizes[`${name}-${w}.${ext}`] = fs.statSync(path.join(OUT, `${name}-${w}.${ext}`)).size;
  }
}

// a 720 px phone hero (Lighthouse's phone is 412 css px at 1.75x)
for (const ext of ["avif", "webp", "jpg"]) {
  const b = sharp(path.join(SRC, "hero-mobile.jpg")).resize({ width: 720 });
  await (ext === "avif" ? b.avif({ quality: 48, effort: 6 }) : ext === "webp" ? b.webp({ quality: 72, effort: 6 }) : b.jpeg({ quality: 74, mozjpeg: true, progressive: true })).toFile(path.join(OUT, "hero-mobile-720." + ext));
  sizes["hero-mobile-720." + ext] = fs.statSync(path.join(OUT, "hero-mobile-720." + ext)).size;
}

// grey luminance at a working size
async function lum(name, w) {
  const { data, info } = await sharp(path.join(SRC, name + ".jpg")).resize({ width: w }).greyscale().raw().toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height };
}
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// depth: blurred luminance (marble is near, black sky is far) + a soft body falloff from the figure's axis
for (const [name, cx, cy] of [["hero-desktop", 0.5, 0.42], ["hero-mobile", 0.5, 0.45]]) {
  const W = 512;
  const blurred = await sharp(path.join(SRC, name + ".jpg")).resize({ width: W }).greyscale().blur(9).raw().toBuffer({ resolveWithObject: true });
  const { data, info } = blurred;
  const out = Buffer.alloc(info.width * info.height);
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
    const i = y * info.width + x, dx = x / info.width - cx, dy = (y / info.height - cy) * (info.height / info.width);
    const radial = Math.max(0, 1 - Math.hypot(dx, dy) / 0.55);
    out[i] = Math.round(255 * Math.min(1, 0.55 * smooth(40, 200, data[i]) + 0.45 * radial));
  }
  await sharp(out, { raw: { width: info.width, height: info.height, channels: 1 } }).blur(4).webp({ quality: 80 }).toFile(path.join(OUT, `${name}-depth.webp`));
  sizes[`${name}-depth.webp`] = fs.statSync(path.join(OUT, `${name}-depth.webp`)).size;
}

// wing cut-outs: the bright marble (wings, hair, face) as an alpha layer, only in the band where the title sits.
// Placed over the title with the same cover crop, it puts part of the word BEHIND the angel like the poster.
for (const [name, band, w] of [["hero-desktop", [0.06, 0.62], 1600]]) { // phones get no wings layer (title sits above the wings there)
  const rgb = await sharp(path.join(SRC, name + ".jpg")).resize({ width: w }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const L = await sharp(path.join(SRC, name + ".jpg")).resize({ width: w }).greyscale().blur(1.2).raw().toBuffer();
  const { width, height } = rgb.info;
  const D = await sharp(path.join(OUT, `${name}-depth.webp`)).resize({ width, height, fit: "fill" }).greyscale().raw().toBuffer(); // same depth the shader uses
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const fy = y / height;
    const bandA = smooth(band[0], band[0] + 0.05, fy) * (1 - smooth(band[1] - 0.06, band[1], fy));
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const a = bandA * smooth(128, 168, L[i]) * smooth(128, 158, D[i]);
      rgba[i * 4] = rgb.data[i * 3]; rgba[i * 4 + 1] = rgb.data[i * 3 + 1]; rgba[i * 4 + 2] = rgb.data[i * 3 + 2];
      rgba[i * 4 + 3] = Math.round(a * 255);
    }
  }
  const img = sharp(rgba, { raw: { width, height, channels: 4 } });
  await img.clone().webp({ quality: 72, alphaQuality: 70, effort: 6 }).toFile(path.join(OUT, `${name}-wings.webp`));
  sizes[`${name}-wings.webp`] = fs.statSync(path.join(OUT, `${name}-wings.webp`)).size;
}

// marble for the inside of the letters: a light crop of the robe, flattened to the brand marble tone
await sharp(path.join(SRC, "eye-detail.jpg")).extract({ left: 640, top: 1120, width: 1360, height: 680 }).resize({ width: 1400 })
  .greyscale().linear(1.05, 4).tint({ r: 217, g: 212, b: 204 }).resize({ width: 900 }).webp({ quality: 60 }).toFile(path.join(OUT, "marble.webp"));
sizes["marble.webp"] = fs.statSync(path.join(OUT, "marble.webp")).size;

// static grain tile (no animated canvas)
{
  const N = 128, g = Buffer.alloc(N * N * 2);
  let s = 7;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < N * N; i++) { g[i * 2] = rnd() > 0.5 ? 255 : 0; g[i * 2 + 1] = Math.round(rnd() * 5) * 7; } // few alpha levels: compresses well
  await sharp(g, { raw: { width: N, height: N, channels: 2 } }).png({ compressionLevel: 9 }).toFile(path.join(OUT, "grain.png"));
  sizes["grain.png"] = fs.statSync(path.join(OUT, "grain.png")).size;
}

for (const [f, b] of Object.entries(sizes)) console.log(f.padEnd(28), (b / 1024).toFixed(0).padStart(5), "KB");
