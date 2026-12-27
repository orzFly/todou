import { type Cases, deepEqual, equal, ok } from "./assert.ts";

const BOM = "\ufeff";

/** The least time of a few runs, so that a busy machine does not decide. */
function quickest(run: () => unknown): number {
  let least = Number.POSITIVE_INFINITY;
  for (let i = 0; i < 5; i += 1) {
    const start = performance.now();
    run();
    least = Math.min(least, performance.now() - start);
  }
  return least;
}

/** One replacement for any number: the counts are the `buffer` package's. */
const collapsed = (text: string) => text.replace(/\ufffd+/g, "\ufffd");

export const cases: Cases<typeof Buffer> = {
  "UTF-8 of every length converts both ways": async (buffer) => {
    const text = "a\0é\u07ff\u0800你\uffff\u{10000}🥔\u{10ffff}";
    const bytes = [
      0x61, 0x00, 0xc3, 0xa9, 0xdf, 0xbf, 0xe0, 0xa0, 0x80, 0xe4, 0xbd, 0xa0,
      0xef, 0xbf, 0xbf, 0xf0, 0x90, 0x80, 0x80, 0xf0, 0x9f, 0xa5, 0x94, 0xf4,
      0x8f, 0xbf, 0xbf,
    ];
    for (const encoding of [undefined, "utf8", "utf-8"] as const) {
      const encoded = buffer.from(text, encoding);
      deepEqual([...encoded], bytes, `from, ${encoding}`);
      ok(buffer.isBuffer(encoded), `from makes a Buffer, ${encoding}`);
      equal(buffer.byteLength(text, encoding), bytes.length, `${encoding}`);
      equal(encoded.toString(encoding), text, `toString, ${encoding}`);
    }
    equal(buffer.from("").length, 0, "from nothing");
    equal(buffer.byteLength(""), 0, "length of nothing");
    equal(buffer.from("").toString(), "", "nothing to string");
  },

  "a byte order mark stays, first or not": async (buffer) => {
    const text = `${BOM}a${BOM}b${BOM}`;
    equal(buffer.byteLength(text), 11, "byteLength");
    equal(buffer.from(text).toString(), text, "round trip");
    equal(buffer.from(BOM).toString("utf8"), BOM, "alone");
  },

  "a surrogate without its other half becomes U+FFFD": async (buffer) => {
    const text = "\ud800a\udc00b\udc00\ud800c\ud800\ud83e\udd54\ud83e";
    const encoded = buffer.from(text);
    equal(
      encoded.toString(),
      "\ufffda\ufffdb\ufffd\ufffdc\ufffd🥔\ufffd",
      "from",
    );
    equal(buffer.byteLength(text), encoded.length, "byteLength");
  },

  "bytes that are not UTF-8 become U+FFFD and spare the rest": async (
    buffer,
  ) => {
    const text = (...bytes: number[]) => buffer.from(bytes).toString("utf8");
    equal(text(0x61, 0xff, 0xe4, 0xbd, 0xa0), "a\ufffd你", "never a byte");
    equal(text(0x80, 0x61, 0xbf), "\ufffda\ufffd", "continuation alone");
    equal(text(0xc0, 0xaf, 0x61), "\ufffd\ufffda", "overlong");
    equal(text(0xed, 0xa0, 0x80, 0x61), "\ufffd\ufffd\ufffda", "surrogate");
    equal(
      text(0xf4, 0x90, 0x80, 0x80),
      "\ufffd\ufffd\ufffd\ufffd",
      "past U+10FFFF",
    );
    equal(text(0x61, 0xc3), "a\ufffd", "cut off at the end");
    equal(text(0xef, 0xbb, 0xbf, 0xff), `${BOM}\ufffd`, "after a mark");
    for (const cut of [
      [0xe4, 0xbd],
      [0xf0, 0x9f],
      [0xf0, 0x9f, 0xa5],
    ]) {
      equal(
        collapsed(text(...cut, 0xe4, 0xbd, 0xa0, 0x61, 0xc3, 0xa9)),
        "\ufffd你aé",
        `cut off after ${cut.length} bytes`,
      );
    }
  },

  "a character cut between two chunks is whole once they are joined": async (
    buffer,
  ) => {
    const text = `${BOM}é你🥔${BOM}`;
    const whole = buffer.from(text);
    for (let at = 0; at <= whole.length; at += 1) {
      const chunks = [whole.subarray(0, at), whole.subarray(at)];
      equal(buffer.concat(chunks).toString(), text, `cut at ${at}`);
    }
  },

  "toString takes a range of bytes": async (buffer) => {
    const bytes = buffer.from("aé你b");
    equal(bytes.toString("utf8", 1), "é你b", "start");
    equal(bytes.toString("utf8", 1, 3), "é", "start and end");
    equal(bytes.toString("utf8", -4, 99), "aé你b", "past both ends");
    equal(bytes.toString("utf8", 0, -1), "", "end below zero");
    equal(bytes.toString("utf8", 3, 1), "", "end before start");
    equal(bytes.toString("utf8", 99), "", "start past the end");
    equal(bytes.subarray(3).toString("utf8", 0, 3), "你", "of a view");
  },

  "other encodings are as before": async (buffer) => {
    equal(buffer.from("68c3a9", "hex").toString(), "hé", "from hex");
    equal(buffer.from("aMOp", "base64").toString(), "hé", "from base64");
    equal(buffer.from("hé", "latin1").length, 2, "from latin1");
    equal(buffer.byteLength("68c3a9", "hex"), 3, "length of hex");
    equal(buffer.from("hé").toString("hex"), "68c3a9", "to hex");
    equal(buffer.from("hé").toString("base64"), "aMOp", "to base64");
  },

  // Against the runtime's own converters, which is a measure that a slow or
  // busy machine moves on both sides. The package alone is 25 times as slow.
  "text costs about what the runtime's own converters take": async (buffer) => {
    const text = "line of text, 中文 🥔\n".repeat(40_000);
    const bytes = buffer.from(new TextEncoder().encode(text));
    const encode = quickest(() => new TextEncoder().encode(text));
    const decode = quickest(() => new TextDecoder().decode(bytes));
    const within = (what: string, took: number, own: number) =>
      ok(took < own * 6 + 5, `${what}: ${took} ms against ${own} ms`);
    within(
      "byteLength",
      quickest(() => buffer.byteLength(text)),
      encode,
    );
    within(
      "from",
      quickest(() => buffer.from(text)),
      encode,
    );
    within(
      "toString",
      quickest(() => bytes.toString("utf8")),
      decode,
    );
  },
};
