// The `buffer` package converts UTF-8 one character at a time in JavaScript,
// which costs QuickJS a quarter of a second for every megabyte, in each
// direction (T-1106). The runtime's TextEncoder and TextDecoder are C.
import type { Buffer } from "buffer";

const encoder = new TextEncoder();

// Not with the defaults, under which txiki's decoder loses text: it drops
// every U+FEFF, not only a leading one, and after a character that was cut
// off it reads the next one wrong. `fatal` leaves bad bytes to the package.
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function isUtf8(encoding: unknown): boolean {
  return encoding === undefined || encoding === "utf8" || encoding === "utf-8";
}

/**
 * Whether the package and TextEncoder make the same bytes of a text. They
 * part on one that ends in two leading surrogates: the package loses the last.
 */
function encodesAlike(text: string): boolean {
  return !/^[\ud800-\udbff]{2}$/.test(text.slice(-2));
}

/** Every result stays the package's own, byte for byte; only the time goes. */
export function useNativeUtf8(target: typeof Buffer): void {
  const theirs = {
    byteLength: target.byteLength,
    from: target.from as (...args: unknown[]) => Buffer,
    toString: target.prototype.toString as Buffer["toString"],
  };

  target.byteLength = (value, encoding) =>
    typeof value === "string" && isUtf8(encoding) && encodesAlike(value)
      ? encoder.encode(value).length
      : theirs.byteLength(value, encoding);

  target.from = ((value: unknown, ...rest: unknown[]) =>
    typeof value === "string" && isUtf8(rest[0]) && encodesAlike(value)
      ? Object.setPrototypeOf(encoder.encode(value), target.prototype)
      : theirs.from(value, ...rest)) as typeof target.from;

  target.prototype.toString = function (
    this: Buffer,
    encoding?: BufferEncoding,
    start = 0,
    end = this.length,
  ): string {
    if (isUtf8(encoding)) {
      try {
        const bytes = this.subarray(Math.max(0, start), Math.max(0, end));
        return decoder.decode(bytes);
      } catch {
        // Not UTF-8, which the package has its own reading of.
      }
    }
    return theirs.toString.call(this, encoding, start, end);
  };
}
