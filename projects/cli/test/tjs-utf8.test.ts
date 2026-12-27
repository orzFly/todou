// The tjs build's UTF-8 (T-1106) against the `buffer` package it speeds up:
// two copies of the package, one of them left alone. What Node's own Buffer
// answers is no measure here, since the package puts another number of U+FFFD
// for a character that was cut off. The runtime's converters, which are not
// the ones this runs on, are held to by the "Buffer" conformance cases.
import { createRequire } from "node:module";
import { expect, it } from "vitest";
import { useNativeUtf8 } from "../tjs/utf8.ts";

const require = createRequire(import.meta.url);

function packageCopy(): typeof Buffer {
  // The slash is what tells the package from Node's module of that name.
  const file = require.resolve("buffer/");
  delete require.cache[file];
  return require(file).Buffer;
}

const plain = packageCopy();
const native = packageCopy();
useNativeUtf8(native);

/** Every sequence of up to `length` of these. */
function* sequences<T>(of: T[], length: number): Generator<T[]> {
  yield [];
  if (length === 0) return;
  for (const rest of sequences(of, length - 1)) {
    for (const one of of) yield [one, ...rest];
  }
}

it("reads any bytes as the package does", () => {
  const edges = [
    0x61, 0x80, 0x90, 0xa0, 0xbb, 0xbf, 0xc0, 0xc3, 0xe0, 0xe4, 0xed, 0xef,
    0xf0, 0xf4, 0xff,
  ];
  const different = [];
  for (const bytes of sequences(edges, 4)) {
    const text = native.from(bytes).toString();
    if (text !== plain.from(bytes).toString()) different.push(bytes);
  }
  expect(different).toEqual([]);
});

it("reads any range as the package does", () => {
  const bytes = [...plain.from("\ufeffé你🥔\ufeffab")];
  const at = [undefined, ...Array(bytes.length + 5).keys()].map((n) =>
    n === undefined ? n : n - 2,
  );
  const different = [];
  for (const start of at) {
    for (const end of at) {
      const text = native.from(bytes).toString("utf8", start, end);
      if (text !== plain.from(bytes).toString("utf8", start, end)) {
        different.push([start, end]);
      }
    }
  }
  expect(different).toEqual([]);
});

it("writes any text as the package does", () => {
  const units = [
    0x61, 0xe9, 0x4f60, 0xd800, 0xdbff, 0xdc00, 0xdfff, 0xfeff, 0xffff,
  ];
  const different = [];
  for (const codes of sequences(units, 5)) {
    const text = String.fromCharCode(...codes);
    const bytes = plain.from(text);
    if (
      !bytes.equals(native.from(text)) ||
      native.byteLength(text) !== bytes.length
    ) {
      different.push(codes);
    }
  }
  expect(different).toEqual([]);
});
