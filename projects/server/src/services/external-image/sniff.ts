const starts = (bytes: Buffer, ...head: number[]) =>
  head.every((byte, i) => bytes[i] === byte);
/** How far into a file its `<svg>` is looked for; editors leave long comments. */
const SVG_HEAD = 64 * 1024;
const ascii = (bytes: Buffer, from: number, to: number) =>
  bytes.toString("latin1", from, to);

/**
 * The image type `bytes` begin as, or null when they are none of the six a
 * browser draws in an `<img>`. Whatever the other host called them is not
 * asked: the answer becomes a header on a host of todou's.
 */
export function imageTypeOf(bytes: Buffer): string | null {
  if (starts(bytes, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) {
    return "image/png";
  }
  if (starts(bytes, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (/^GIF8[79]a$/.test(ascii(bytes, 0, 6))) return "image/gif";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") {
    return "image/webp";
  }
  if (isAvif(bytes)) return "image/avif";
  return isSvg(bytes) ? "image/svg+xml" : null;
}

/** An ISO file whose `ftyp` box names an AVIF brand, first or among the rest. */
function isAvif(bytes: Buffer): boolean {
  if (bytes.length < 16 || ascii(bytes, 4, 8) !== "ftyp") return false;
  const end = Math.min(bytes.readUInt32BE(0), bytes.length, 256);
  for (let at = 8; at + 4 <= end; at += 4) {
    // Bytes 12–16 are the major brand's version, not a brand.
    if (at !== 12 && /^avi[fs]$/.test(ascii(bytes, at, at + 4))) return true;
  }
  return false;
}

/**
 * XML whose root element is `<svg>`: only a byte order mark, white space, a
 * declaration, comments and a doctype may come before it.
 */
function isSvg(bytes: Buffer): boolean {
  const text = bytes.toString("utf8", 0, SVG_HEAD).replace(/^\ufeff/, "");
  let at = 0;
  for (;;) {
    while (/\s/.test(text[at] ?? "")) at++;
    let close: string;
    if (text.startsWith("<?", at)) close = "?>";
    else if (text.startsWith("<!--", at)) close = "-->";
    else if (/^<!doctype\s+svg\b/i.test(text.slice(at, at + 20))) {
      // An internal subset holds `>` of its own.
      const end = text.indexOf(">", at);
      const subset = text.indexOf("[", at);
      close = subset !== -1 && subset < end ? "]>" : ">";
    } else break;
    const end = text.indexOf(close, at + 2);
    if (end === -1) return false;
    at = end + close.length;
  }
  return /^<svg[\s>/]/.test(text.slice(at, at + 5));
}
