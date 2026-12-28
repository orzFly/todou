import { describe, expect, it } from "vitest";
import { declaredHtmlCharset, isUtf8Text } from "../src/html-encoding.ts";

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(
    parts.flatMap((part) =>
      typeof part === "string" ? [...new TextEncoder().encode(part)] : part,
    ),
  );

describe("the encoding a page names for itself (T-1246)", () => {
  it.each([
    ["none", bytes("<title>t</title><p>"), null],
    ["none, in an empty file", bytes(), null],
    ["its meta", bytes('<meta charset="GBK">'), "gbk"],
    ["a meta with no quotes", bytes("<META CHARSET=shift_jis>"), "shift_jis"],
    [
      "the older meta",
      bytes(
        '<meta http-equiv="Content-Type" content="text/html; charset=big5">',
      ),
      "big5",
    ],
    ["a name no browser knows", bytes("<meta charset=nonesuch>"), null],
    [
      "the next one after such a name",
      bytes("<meta charset=nonesuch><meta charset=euc-kr>"),
      "euc-kr",
    ],
    [
      "UTF-16 in a page that is not, which browsers read as UTF-8",
      bytes("<meta charset=utf-16>"),
      "utf-8",
    ],
    [
      "one past where browsers look",
      bytes(" ".repeat(1024), "<meta charset=gbk>"),
      null,
    ],
    [
      "the mark of UTF-8, over its meta",
      bytes([0xef, 0xbb, 0xbf], "<meta charset=gbk>"),
      "utf-8",
    ],
    ["the mark of UTF-16, small end first", bytes([0xff, 0xfe]), "utf-16le"],
    ["the mark of UTF-16, big end first", bytes([0xfe, 0xff]), "utf-16be"],
  ])("%s", (_what, page, charset) => {
    expect(declaredHtmlCharset(page)).toBe(charset);
  });
});

describe("whether a text is in UTF-8 (T-1246)", () => {
  it.each([
    ["ASCII", bytes("<p>words"), true],
    ["UTF-8", bytes("<p>", [0xe4, 0xb8, 0xad]), true],
    ["GBK", bytes("<p>", [0xd6, 0xd0]), false],
    ["Shift_JIS", bytes("<p>", [0x93, 0xfa, 0x96, 0x7b]), false],
    ["ISO-2022-JP", bytes("<p>\x1b$BF|K\\\x1b(B"), false],
    ["a log with colours in it", bytes("\x1b[31mred\x1b(B\x1b[m"), true],
  ])("%s", (_what, text, utf8) => {
    expect(isUtf8Text(text)).toBe(utf8);
  });

  it("lets a cut text end inside a character, and no other", () => {
    const half = bytes("<p>", [0xe4, 0xb8]);
    expect(isUtf8Text(half, true)).toBe(true);
    expect(isUtf8Text(half)).toBe(false);
    expect(isUtf8Text(bytes([0xe4, 0xb8], "<p>"), true)).toBe(false);
  });
});
