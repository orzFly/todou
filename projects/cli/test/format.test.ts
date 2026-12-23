import { describe, expect, it } from "vitest";
import {
  continued,
  formatBytes,
  formatDuration,
  indented,
  inline,
  makePainter,
  personHandle,
  printable,
  printableJson,
  relativeTime,
  summarize,
  table,
} from "../src/format.ts";

describe("table", () => {
  it("aligns columns and trims trailing padding", () => {
    expect(
      table([
        ["#1", "short", "open"],
        ["#20", "a longer title", "closed"],
      ]),
    ).toBe("#1   short           open\n#20  a longer title  closed");
  });

  it("pads CJK by terminal columns, not by code units", () => {
    // "淡化 JSON" is 8 code units but 11 columns; padding by `.length` put
    // the next column three spaces too far left on every CJK row.
    expect(
      table([
        ["#1", "淡化 JSON", "open"],
        ["#2", "plain ascii", "closed"],
      ]),
    ).toBe("#1  淡化 JSON    open\n#2  plain ascii  closed");
  });

  it("counts an emoji as the two columns it occupies", () => {
    expect(
      table([
        ["🥔", "potato"],
        ["ab", "ascii"],
      ]),
    ).toBe("🥔  potato\nab  ascii");
  });

  it("ignores ANSI escapes when measuring a painted cell", () => {
    const painted = makePainter({ isTTY: true }, {})("red", "red");
    expect(
      table([
        [painted, "x"],
        ["abcde", "y"],
      ]),
    ).toBe(`${painted}    x\nabcde  y`);
  });

  it("measures a control character by what it is spelled out as", () => {
    // `\x1b[2J` takes seven columns on the terminal, not none.
    expect(
      printable(
        table([
          ["a\x1b[2J", "x"],
          ["abcdefghij", "y"],
        ]),
      ),
    ).toBe("a\\x1b[2J    x\nabcdefghij  y");
  });
});

describe("formatBytes", () => {
  it.each([
    [0, "0 B"],
    [1023, "1023 B"],
    [1024, "1.0 KB"],
    [20 * 1024 * 1024, "20.0 MB"],
    [3 * 1024 ** 3 + 512 * 1024 ** 2, "3.5 GB"],
  ])("%i → %s", (bytes, expected) => {
    expect(formatBytes(bytes)).toBe(expected);
  });

  it("steps up rather than printing a unit's own ceiling", () => {
    expect(formatBytes(1024 ** 2 - 1)).toBe("1.0 MB");
  });
});

describe("formatDuration", () => {
  it.each([
    [0, "0s"],
    [45_000, "45s"],
    [59_999, "59s"],
    [60_000, "1m"],
    [12 * 60_000, "12m"],
    [2 * 3600_000, "2h"],
    [2 * 3600_000 + 10 * 60_000, "2h10m"],
    [24 * 3600_000, "1d"],
    [27 * 3600_000, "1d3h"],
    // A watch that started before the clock did still reads as "just now".
    [-5_000, "0s"],
  ])("%i ms → %s", (ms, expected) => {
    expect(formatDuration(ms)).toBe(expected);
  });
});

describe("relativeTime", () => {
  const now = Date.parse("2026-08-11T12:00:00Z");
  it.each([
    ["2026-08-11T11:59:30Z", "30s ago"],
    ["2026-08-11T11:15:00Z", "45m ago"],
    ["2026-08-11T03:00:00Z", "9h ago"],
    ["2026-08-01T12:00:00Z", "10d ago"],
    ["2026-05-11T12:00:00Z", "3mo ago"],
    ["2024-08-11T12:00:00Z", "2y ago"],
  ])("%s → %s", (iso, expected) => {
    expect(relativeTime(iso, now)).toBe(expected);
  });
});

describe("summarize", () => {
  it("folds newlines and runs of whitespace into single spaces", () => {
    expect(summarize("first line\n\n  second\tline  ", 40)).toBe(
      "first line second line",
    );
  });

  it("leaves a body that exactly fits without an ellipsis", () => {
    expect(summarize("12345", 5)).toBe("12345");
    expect(summarize("123456", 5)).toBe("12345…");
  });

  it("counts CJK by character, not by byte", () => {
    expect(summarize("要在 acme 上开先把 CLI 发布到镜像里", 8)).toBe(
      "要在 acme …",
    );
  });

  it("never splits a surrogate pair at the cut", () => {
    const cut = summarize("🐱🐱🐱", 2);
    expect(cut).toBe("🐱🐱…");
    expect(cut).not.toContain("�");
  });
});

describe("makePainter", () => {
  it("passes text through when the stream is not a TTY", () => {
    const paint = makePainter({}, {});
    expect(paint("red", "x")).toBe("x");
  });

  it("colors TTY streams unless NO_COLOR is set", () => {
    expect(makePainter({ isTTY: true }, {})("red", "x")).toContain("\x1b[");
    expect(makePainter({ isTTY: true }, { NO_COLOR: "1" })("red", "x")).toBe(
      "x",
    );
  });

  it("comes out of printable as the plain colour", () => {
    const paint = makePainter({ isTTY: true }, {});
    expect(printable(paint("red", "x"))).toBe("\x1b[31mx\x1b[39m");
    expect(printable(paint(["bold", "cyan"], "x"))).toBe(
      "\x1b[1m\x1b[36mx\x1b[39m\x1b[22m",
    );
    expect(printable(paint("dim", `a${paint("cyan", "b")}c`))).toBe(
      "\x1b[2ma\x1b[36mb\x1b[39mc\x1b[22m",
    );
  });

  it("does not vouch for a sequence inside the text it paints", () => {
    const paint = makePainter({ isTTY: true }, {});
    expect(printable(paint("red", "\x1b[1mloud\x1b[0m"))).toBe(
      "\x1b[31m\\x1b[1mloud\\x1b[0m\x1b[39m",
    );
  });
});

/** Every character `printable` must not let through, and how it reads. */
const SPELLED: [name: string, raw: string, shown: string][] = [
  ["NUL", "\x00", "\\x00"],
  ["BEL", "\x07", "\\x07"],
  ["backspace", "\b", "\\x08"],
  ["vertical tab", "\v", "\\x0b"],
  ["form feed", "\f", "\\x0c"],
  ["a lone carriage return", "\r", "\\x0d"],
  ["escape", "\x1b", "\\x1b"],
  ["DEL", "\x7f", "\\x7f"],
  ["NEL", "\x85", "\\x85"],
  ["the C1 CSI", "\x9b", "\\x9b"],
  ["line separator", "\u2028", "\\u2028"],
  ["paragraph separator", "\u2029", "\\u2029"],
  ["right-to-left override", "\u202e", "\\u202e"],
  ["first isolate", "\u2066", "\\u2066"],
  ["pop isolate", "\u2069", "\\u2069"],
];

describe("printable", () => {
  it.each(SPELLED)("spells out %s", (_name, raw, shown) => {
    expect(printable(`a${raw}b`)).toBe(`a${shown}b`);
  });

  it("spells out a clear-screen, a title change and a clipboard write", () => {
    expect(printable("\x1b[2Jdone\x07")).toBe("\\x1b[2Jdone\\x07");
    expect(printable("\x1b]0;title\x07")).toBe("\\x1b]0;title\\x07");
    expect(printable("\x1b]52;c;eA==\x1b\\")).toBe("\\x1b]52;c;eA==\\x1b\\");
  });

  it("keeps newlines and tabs, and reads CRLF as one newline", () => {
    expect(printable("a\n\tb\r\nc")).toBe("a\n\tb\nc");
  });

  it("keeps everything that controls nothing", () => {
    const text = "中文 🥔 é a\u00a0b\u200b c\u200d";
    expect(printable(text)).toBe(text);
  });

  it("spells out a colour the painter did not write", () => {
    expect(printable("\x1b[31mred\x1b[39m")).toBe("\\x1b[31mred\\x1b[39m");
    expect(printable("\x1b[123456;31mred")).toBe("\\x1b[123456;31mred");
  });
});

describe("inline", () => {
  it("folds whitespace holding a newline, and nothing else", () => {
    expect(inline("a \r\n\t b")).toBe("a b");
    expect(inline("a\n\nb")).toBe("a b");
    expect(inline("a  b\tc")).toBe("a  b\tc");
  });

  it("spells out what is not a newline but could pass for one", () => {
    expect(inline("a\rb\u2028c\x85d")).toBe("a\\x0db\\u2028c\\x85d");
  });
});

describe("indented", () => {
  it("puts every line behind the indent and leaves blank ones empty", () => {
    expect(indented("a\r\n\n  b\n \nc")).toBe("  a\n\n    b\n\n  c");
    expect(indented("a\n\nb", "    ")).toBe("    a\n\n    b");
  });

  it("keeps the mark of a quote on its blank lines", () => {
    expect(indented("a\n\nb", "  > ")).toBe("  > a\n  >\n  > b");
  });

  it("leaves nothing a terminal would take for a line of its own", () => {
    expect(indented("a\rb\u2028c\x1b[2J")).toBe("  a\\x0db\\u2028c\\x1b[2J");
  });
});

describe("continued", () => {
  it("leaves the first line bare, for the words before it", () => {
    expect(continued("\n a\nb\n")).toBe("a\n  b");
    expect(continued("")).toBe("");
  });
});

describe("personHandle", () => {
  const alice = { login: "alice", display_name: "Alice" } as const;

  it.each([
    ["a person", {}, "@alice (Alice)"],
    ["a guest", { guest: true }, "@alice [guest] (Alice)"],
    ["an agent", { kind: "machine" }, "@alice [agent] (Alice)"],
    [
      "a guest's agent",
      { kind: "machine", guest: true },
      "@alice [guest, agent] (Alice)",
    ],
    ["an account of an older server", { kind: "human" }, "@alice (Alice)"],
  ] as const)("marks %s", (_name, more, shown) => {
    expect(personHandle({ ...alice, ...more })).toBe(shown);
  });

  it.each([
    ["the login itself", "alice"],
    ["empty", "  "],
    ["missing", undefined],
  ])("drops a display name that is %s", (_name, display_name) => {
    expect(personHandle({ login: "alice", display_name })).toBe("@alice");
    expect(
      personHandle({ login: "alice", display_name, kind: "machine" }),
    ).toBe("@alice [agent]");
  });

  it("names nobody where the server does not (T-1055)", () => {
    expect(
      personHandle({
        login: "(hidden)",
        display_name: "Someone",
        kind: "human",
        hidden: true,
      }),
    ).toBe("someone");
  });

  it("keeps the login first whatever the name spells", () => {
    expect(
      personHandle({
        login: "newcomer",
        display_name: "Alice)\n@alice [admin] (Alice",
        guest: true,
      }),
    ).toBe("@newcomer [guest] (Alice) @alice [admin] (Alice)");
  });
});

describe("printableJson", () => {
  const value = {
    text: SPELLED.map(([, raw]) => raw).join("|"),
    [`key${"\x9b"}`]: ["\r\n", "中文", 1, null],
  };

  it("parses back to the same value, compact or indented", () => {
    expect(JSON.parse(printableJson(value))).toEqual(value);
    expect(JSON.parse(printableJson(value, 2))).toEqual(value);
  });

  it("holds nothing printable would still change", () => {
    const text = printableJson(value, 2);
    expect(printable(text)).toBe(text);
    expect(text).toContain("\\u009b");
    expect(text).toContain("\\u202e");
  });
});
