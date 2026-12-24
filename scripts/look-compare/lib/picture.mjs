/** Two screenshots, held against each other by their pixels. */
import { inflateSync } from "node:zlib";

/**
 * The least a channel has to differ by, of 255. Chromium paints in tiles on
 * several threads, and where they meet the edge of a glyph comes out up to 17
 * off from one time to the next. A colour that is a shade off is found by its
 * computed style; the picture is for what covers what.
 */
const FAINT = 40;

/** The pixels of a PNG as Chromium writes one: 8 bits, RGB or RGBA. */
function decode(png) {
  let width = 0;
  let height = 0;
  let depth = 0;
  const data = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    const type = png.toString("latin1", at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      depth = body[9] === 6 ? 4 : 3;
    } else if (type === "IDAT") data.push(body);
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  const row = width * depth;
  const out = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (row + 1)];
    const from = y * (row + 1) + 1;
    const to = y * row;
    for (let x = 0; x < row; x++) {
      const left = x >= depth ? out[to + x - depth] : 0;
      const up = y > 0 ? out[to + x - row] : 0;
      let guess = 0;
      if (filter === 1) guess = left;
      else if (filter === 2) guess = up;
      else if (filter === 3) guess = (left + up) >> 1;
      else if (filter === 4) {
        // Paeth's: whichever of the three is nearest to left + up - corner.
        const corner = x >= depth && y > 0 ? out[to + x - row - depth] : 0;
        const toLeft = Math.abs(up - corner);
        const toUp = Math.abs(left - corner);
        const toCorner = Math.abs(left + up - 2 * corner);
        if (toLeft <= toUp && toLeft <= toCorner) guess = left;
        else guess = toUp <= toCorner ? up : corner;
      }
      out[to + x] = raw[from + x] + guess;
    }
  }
  return { width, height, depth, pixels: out };
}

/**
 * How many pixels of two base64 PNGs a person could tell apart, those in
 * `boxes` left out: words that lie a fraction of a pixel over are drawn anew,
 * and whatever really moved is found by its box.
 */
export function pixelsApart(a, b, boxes) {
  if (a === b) return 0;
  const [x, y] = [a, b].map((png) => decode(Buffer.from(png, "base64")));
  if (x.width !== y.width || x.height !== y.height || x.depth !== y.depth) {
    return Math.max(x.width * x.height, y.width * y.height);
  }
  const leftOut = (at) => {
    const pixel = at / x.depth;
    const left = pixel % x.width;
    const top = Math.floor(pixel / x.width);
    return boxes.some(
      ([bx, by, width, height]) =>
        left >= bx - 2 &&
        left <= bx + width + 2 &&
        top >= by - 2 &&
        top <= by + height + 2,
    );
  };
  let apart = 0;
  for (let at = 0; at < x.pixels.length; at += x.depth) {
    for (let channel = 0; channel < 3; channel++) {
      if (Math.abs(x.pixels[at + channel] - y.pixels[at + channel]) > FAINT) {
        if (!leftOut(at)) apart++;
        break;
      }
    }
  }
  return apart;
}
