// Lazy WebGL entry (desktop only, loaded after first paint by /js/home.js). One renderer, in the hero only: the depth
// shader with the live key ring, the title and the head. No fixed layer follows the page any more (BRIEF-UI2): every
// other chapter carries its own SVG ornament. Any failure leaves the static art and the SVG ornaments in place.
import { heroGL } from "./hero.js";

export async function start(ctx) {
  await heroGL(ctx);
}
