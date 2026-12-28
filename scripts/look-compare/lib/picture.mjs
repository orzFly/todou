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
export function decode(png) {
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
 * Per pixel and channel, the least and the most there is in the three by three
 * around it.
 */
function around({ width, height, depth, pixels }) {
  const row = width * depth;
  const wide = [Buffer.from(pixels), Buffer.from(pixels)];
  for (let y = 0; y < height; y++) {
    for (let at = y * row; at < (y + 1) * row; at++) {
      const left = at - depth >= y * row ? pixels[at - depth] : pixels[at];
      const right =
        at + depth < (y + 1) * row ? pixels[at + depth] : pixels[at];
      wide[0][at] = Math.min(left, pixels[at], right);
      wide[1][at] = Math.max(left, pixels[at], right);
    }
  }
  const [least, most] = wide.map((line) => Buffer.from(line));
  for (let at = 0; at < pixels.length; at++) {
    const up = at - row >= 0 ? at - row : at;
    const down = at + row < pixels.length ? at + row : at;
    least[at] = Math.min(wide[0][up], wide[0][at], wide[0][down]);
    most[at] = Math.max(wide[1][up], wide[1][at], wide[1][down]);
  }
  return { least, most };
}

/**
 * How many pixels of two base64 PNGs a person could tell apart, those in
 * `boxes` left out. A pixel is told apart by what the other picture has in it
 * and next to it: words after a chip that is a tenth of a pixel wider are
 * drawn that much over, in a line whose own box is where it was. Whatever
 * really moved is found by its box.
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
  const [nearX, nearY] = [around(x), around(y)];
  const beyond = (value, { least, most }, at) =>
    value < least[at] - FAINT || value > most[at] + FAINT;
  let apart = 0;
  for (let at = 0; at < x.pixels.length; at += x.depth) {
    for (let channel = at; channel < at + 3; channel++) {
      if (x.pixels[channel] === y.pixels[channel]) continue;
      if (
        beyond(x.pixels[channel], nearY, channel) ||
        beyond(y.pixels[channel], nearX, channel)
      ) {
        if (!leftOut(at)) apart++;
        break;
      }
    }
  }
  return apart;
}
