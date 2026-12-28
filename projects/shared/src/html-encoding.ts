/**
 * How far into a page a browser looks for the encoding it names (HTML,
 * "prescan a byte stream to determine its encoding").
 */
const PRESCAN_BYTES = 1024;

/** A `<meta>` that names the page's encoding, in either of its spellings. */
const META_CHARSET = /<meta[^>]*?charset\s*=\s*["']?\s*([\w.:-]+)/gi;

/**
 * The encoding an HTML file names for itself, by its byte order mark or its
 * `<meta>`, or null where it names none a browser knows. `bytes` may be no
 * more than the file's start.
 */
export function declaredHtmlCharset(bytes: Uint8Array): string | null {
  const [a, b, c] = bytes;
  if (a === 0xef && b === 0xbb && c === 0xbf) return "utf-8";
  if (a === 0xfe && b === 0xff) return "utf-16be";
  if (a === 0xff && b === 0xfe) return "utf-16le";
  // One byte to a character: the tag is ASCII whatever encoding it names.
  const start = new TextDecoder("latin1").decode(
    bytes.subarray(0, PRESCAN_BYTES),
  );
  for (const [, label] of start.matchAll(META_CHARSET)) {
    const encoding = encodingNamed(label ?? "");
    // The tag was read a byte to a letter, so UTF-16 it is not, and browsers
    // take the claim for UTF-8.
    if (encoding !== null) {
      return encoding.startsWith("utf-16") ? "utf-8" : encoding;
    }
  }
  return null;
}

function encodingNamed(label: string): string | null {
  try {
    return new TextDecoder(label).encoding;
  } catch {
    return null;
  }
}

/**
 * Whether `bytes` are a text in UTF-8. Text in another encoding is next to
 * never valid as it, but for ISO-2022-JP, all of whose bytes are ASCII: the
 * escape that switches it to Japanese gives it away. With `cut`, `bytes` are
 * the start of a longer text and may end inside a character.
 */
export function isUtf8Text(bytes: Uint8Array, cut = false): boolean {
  for (let at = bytes.indexOf(ESC); at !== -1; at = bytes.indexOf(ESC, at + 1))
    if (bytes[at + 1] === DOLLAR) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: cut });
    return true;
  } catch {
    return false;
  }
}

const ESC = 0x1b;
const DOLLAR = 0x24;
