// The neko build's UTF-8 (T-1106) against Node's own Buffer, whose place the
// `buffer` package takes there. The runtime's converters, which are not the
// ones this runs on, are held to by the "Buffer" conformance cases.
import { createRequire } from "node:module";
import { expect, it } from "vitest";
import { useNativeUtf8 } from "../neko/utf8.ts";

const require = createRequire(import.meta.url);

// The slash is what tells the package from Node's module of that name.
const ours: typeof Buffer = require("buffer/").Buffer;
useNativeUtf8(ours);

/** Every sequence of up to `length` of these. */
function* sequences<T>(of: T[], length: number): Generator<T[]> {
  yield [];
  if (length === 0) return;
  for (const rest of sequences(of, length - 1)) {
    for (const one of of) yield [one, ...rest];
  }
}

it("reads any bytes as Node does", () => {
  const edges = [
    0x61, 0x80, 0x90, 0xa0, 0xbb, 0xbf, 0xc0, 0xc3, 0xe0, 0xe4, 0xed, 0xef,
    0xf0, 0xf4, 0xff,
  ];
  const different = [];
  for (const bytes of sequences(edges, 4)) {
    const text = ours.from(bytes).toString();
    if (text !== Buffer.from(bytes).toString()) different.push(bytes);
  }
  expect(different).toEqual([]);
});

it("reads any range as Node does", () => {
  const bytes = [...Buffer.from("\ufeffé你🥔\ufeffab")];
  const at = [undefined, ...Array(bytes.length + 5).keys()].map((n) =>
    n === undefined ? n : n - 2,
  );
  const different = [];
  for (const start of at) {
    for (const end of at) {
      const text = ours.from(bytes).toString("utf8", start, end);
      if (text !== Buffer.from(bytes).toString("utf8", start, end)) {
        different.push([start, end]);
      }
    }
  }
  expect(different).toEqual([]);
});

it("writes any text as Node does", () => {
  const units = [
    0x61, 0xe9, 0x4f60, 0xd800, 0xdbff, 0xdc00, 0xdfff, 0xfeff, 0xffff,
  ];
  const different = [];
  for (const codes of sequences(units, 5)) {
    const text = String.fromCharCode(...codes);
    const bytes = Buffer.from(text);
    if (
      !bytes.equals(ours.from(text)) ||
      ours.byteLength(text) !== bytes.length
    ) {
      different.push(codes);
    }
  }
  expect(different).toEqual([]);
});
