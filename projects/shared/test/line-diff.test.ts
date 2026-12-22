import { diffArrays, diffLines } from "diff";
import { describe, expect, it } from "vitest";
import {
  alignItems,
  alignLines,
  countChangedLines,
  type DiffPart,
  linesWithEnds,
  stepsBetween,
} from "../src/line-diff.ts";

const bare = (parts: ReturnType<typeof diffLines>): DiffPart[] =>
  parts.map(({ count, added, removed }) => ({ count, added, removed }));

const lines = (count: number, line: (i: number) => string) =>
  Array.from({ length: count }, (_, i) => `${line(i)}\n`).join("");

/** A generator of small numbers that runs the same way every time. */
function numbers(seed: number) {
  let at = seed;
  return (below: number) => {
    at = (Math.imul(at, 1664525) + 1013904223) >>> 0;
    return Math.floor((at / 4294967296) * below);
  };
}

/** The new text put together from the parts, taking unchanged lines from the old one. */
function replay(oldBody: string, newBody: string, parts: DiffPart[]): string {
  const olds = linesWithEnds(oldBody);
  const news = linesWithEnds(newBody);
  const out: string[] = [];
  let oldPos = 0;
  let newPos = 0;
  for (const { count, added, removed } of parts) {
    if (added) out.push(...news.slice(newPos, newPos + count));
    else if (!removed) out.push(...olds.slice(oldPos, oldPos + count));
    if (!added) oldPos += count;
    if (!removed) newPos += count;
  }
  expect(oldPos).toBe(olds.length);
  return out.join("");
}

describe("alignLines", () => {
  const pairs: Array<[string, string, string]> = [
    ["nothing on either side", "", ""],
    ["the same text", "a\nb\n", "a\nb\n"],
    ["nothing left", "a\nb\n", ""],
    ["nothing before", "", "a\nb\n"],
    ["lines added at the end", "a\nb\n", "a\nb\nc\nd\n"],
    ["lines cut from the end", "a\nb\nc\nd\n", "a\nb\n"],
    ["lines added at the start", "a\nb\n", "c\nd\na\nb\n"],
    ["a last line without its newline", "a\nb\n", "a\nb"],
    ["one line ending in CRLF", "a\nb\r\nc\n", "a\nb\nc\n"],
    ["the same line over and over", "a\na\nb\na\n", "a\nb\na\na\n"],
    ["two blocks swapped", "a\nb\n\nc\nd\n", "c\nd\n\na\nb\n"],
  ];
  for (const [name, before, after] of pairs) {
    it(`finds what jsdiff finds: ${name}`, () => {
      expect(alignLines(before, after)).toEqual(bare(diffLines(before, after)));
    });
  }

  it("finds what jsdiff finds in a thousand random edits", () => {
    const below = numbers(1030);
    for (let round = 0; round < 1000; round++) {
      const words = [2, 4, 40][below(3)] as number;
      const some = (count: number) =>
        Array.from({ length: count }, () => `w${below(words)}\n`);
      const before = some(below(60));
      const after = [...before];
      for (let edit = below(8); edit > 0; edit--) {
        after.splice(below(after.length + 1), below(5), ...some(below(5)));
      }
      const pair = [before.join(""), after.join("")] as const;
      const parts = bare(diffLines(...pair));
      expect(alignLines(...pair), JSON.stringify(pair)).toEqual(parts);
      const total = (kind: "added" | "removed") =>
        parts.reduce((sum, part) => sum + (part[kind] ? part.count : 0), 0);
      expect(countChangedLines(...pair), JSON.stringify(pair)).toEqual({
        added: total("added"),
        removed: total("removed"),
      });
    }
  });

  // Two files of the largest size a push accepts. Without the limit this is
  // hours of work.
  it("still finds what was kept of a file of the largest size", () => {
    const kept = lines(1000, (i) => `kept ${i}`);
    const before = lines(70_000, (i) => `a${i}`) + kept + "a\n";
    const after = "b\n" + lines(140_000, (i) => `b${i}`) + kept;
    expect(alignLines(before, after)).toEqual([
      { count: 70_000, added: false, removed: true },
      { count: 140_001, added: true, removed: false },
      { count: 1000, added: false, removed: false },
      { count: 1, added: false, removed: true },
    ]);
    expect(countChangedLines(before, after)).toEqual({
      added: 140_001,
      removed: 70_001,
    });
  });

  it("answers where many repeated lines surround what was rewritten", () => {
    const text = (mine: string) =>
      lines(12_000, (i) =>
        i % 3 === 0 ? `${mine}${i}` : i % 3 === 1 ? "" : "- ",
      );
    const before = text("a");
    const after = `intro\n${text("b")}`;
    const parts = alignLines(before, after);
    expect(replay(before, after, parts)).toBe(after);
    expect(countChangedLines(before, after)).toEqual({
      added: 4001,
      removed: 4000,
    });
  });

  it("keeps the two ends when thousands of lines changed places", () => {
    const before = `top\n${lines(9000, (i) => `l${i}`)}end\n`;
    const after = `top\n${lines(9000, (i) => `l${8999 - i}`)}end\n`;
    expect(alignLines(before, after)).toEqual([
      { count: 1, added: false, removed: false },
      { count: 9000, added: false, removed: true },
      { count: 9000, added: true, removed: false },
      { count: 1, added: false, removed: false },
    ]);
  });
});

describe("alignItems", () => {
  it("finds what jsdiff finds, empty items included", () => {
    const below = numbers(211);
    const some = () =>
      Array.from(
        { length: below(12) },
        () => ["", "a", "b", "c"][below(4)] ?? "",
      );
    for (let round = 0; round < 1000; round++) {
      const olds = some();
      const news = some();
      expect(alignItems(olds, news), JSON.stringify([olds, news])).toEqual(
        diffArrays(olds, news).map(({ count, added, removed }) => ({
          count,
          added,
          removed,
        })),
      );
    }
  });
});

describe("stepsBetween", () => {
  it("counts more the further apart two lists are, up to the limit", () => {
    const a = Array.from({ length: 100 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 100 }, (_, i) => `b${i}`);
    expect(stepsBetween(a, a, 1000)).toBe(0);
    expect(stepsBetween(a, [...a, "b"], 1000)).toBeLessThan(5);
    expect(stepsBetween(a, b, 20_000)).toBeGreaterThan(5000);
    expect(stepsBetween(a, b, 1000)).toBeNull();
  });
});
