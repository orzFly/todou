// The `buffer` package converts UTF-8 one character at a time in JavaScript,
// which costs QuickJS a quarter of a second for every megabyte, in each
// direction (T-1106). The runtime's TextEncoder and TextDecoder are C, and
// they answer bad input as Node's Buffer does, where the package does not.
import type { Buffer } from "buffer";

const encoder = new TextEncoder();

// A byte order mark is text to Node's `toString`.
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

function isUtf8(encoding: unknown): boolean {
  return encoding === undefined || encoding === "utf8" || encoding === "utf-8";
}

export function useNativeUtf8(target: typeof Buffer): void {
  const theirs = {
    byteLength: target.byteLength,
    from: target.from as (...args: unknown[]) => Buffer,
    toString: target.prototype.toString as Buffer["toString"],
  };

  target.byteLength = (value, encoding) =>
    typeof value === "string" && isUtf8(encoding)
      ? encoder.encode(value).length
      : theirs.byteLength(value, encoding);

  target.from = ((value: unknown, ...rest: unknown[]) =>
    typeof value === "string" && isUtf8(rest[0])
      ? Object.setPrototypeOf(encoder.encode(value), target.prototype)
      : theirs.from(value, ...rest)) as typeof target.from;

  target.prototype.toString = function (
    this: Buffer,
    encoding?: BufferEncoding,
    start = 0,
    end = this.length,
  ): string {
    return isUtf8(encoding)
      ? decoder.decode(this.subarray(Math.max(0, start), Math.max(0, end)))
      : theirs.toString.call(this, encoding, start, end);
  };
}
