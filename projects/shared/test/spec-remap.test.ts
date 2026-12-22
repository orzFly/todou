import { diffLines } from "diff";
import { describe, expect, it } from "vitest";
import {
  remapLineRange,
  type UnchangedRegion,
  unchangedRegions,
} from "../src/spec-remap.ts";

describe("remapLineRange", () => {
  const TEN = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n");

  it("keeps identical bodies as-is", () => {
    expect(remapLineRange(TEN, TEN, 2, 3)).toEqual({
      outdated: false,
      start: 2,
      end: 3,
    });
  });

  it("shifts ranges below an insertion", () => {
    const withHeader = `header a\nheader b\n${TEN}`;
    expect(remapLineRange(TEN, withHeader, 4, 5)).toEqual({
      outdated: false,
      start: 6,
      end: 7,
    });
  });

  it("keeps ranges above a change untouched", () => {
    const tailEdit = TEN.replace("line 9", "line nine");
    expect(remapLineRange(TEN, tailEdit, 2, 3)).toEqual({
      outdated: false,
      start: 2,
      end: 3,
    });
  });

  it("outdates ranges overlapping an edit", () => {
    const midEdit = TEN.replace("line 3", "line three");
    expect(remapLineRange(TEN, midEdit, 2, 4).outdated).toBe(true);
  });

  it("outdates ranges split by an insertion inside them", () => {
    const lines = TEN.split("\n");
    lines.splice(2, 0, "inserted");
    expect(remapLineRange(TEN, lines.join("\n"), 2, 4).outdated).toBe(true);
  });

  it("outdates ranges whose lines were deleted", () => {
    const lines = TEN.split("\n");
    lines.splice(1, 2);
    expect(remapLineRange(TEN, lines.join("\n"), 2, 3).outdated).toBe(true);
  });
});

/** The regions with every pause taken, and how many there were. */
function settle(oldBody: string, newBody: string) {
  const work = unchangedRegions(oldBody, newBody);
  let pauses = 0;
  let step = work.next();
  for (; !step.done; step = work.next()) pauses++;
  return { regions: step.value, pauses };
}

function regionsOfJsdiff(oldBody: string, newBody: string): UnchangedRegion[] {
  const regions: UnchangedRegion[] = [];
  let oldPos = 1;
  let newPos = 1;
  for (const { added, removed, count } of diffLines(oldBody, newBody)) {
    if (!added && !removed) {
      regions.push({
        from: oldPos,
        to: oldPos + count - 1,
        shift: newPos - oldPos,
      });
    }
    if (!added) oldPos += count;
    if (!removed) newPos += count;
  }
  return regions;
}

const lines = (count: number, line: (i: number) => string) =>
  Array.from({ length: count }, (_, i) => `${line(i)}\n`).join("");

describe("unchangedRegions", () => {
  const pairs: Array<[string, string, string]> = [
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
      expect(settle(before, after).regions).toEqual(
        regionsOfJsdiff(before, after),
      );
    });
  }

  it("finds what jsdiff finds in a thousand random edits", () => {
    let seed = 617;
    const below = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 4294967296) * n);
    };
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
      if (pair[0] === pair[1]) continue;
      expect(settle(...pair).regions, JSON.stringify(pair)).toEqual(
        regionsOfJsdiff(...pair),
      );
    }
  });

  it("places what is left of 5,400 lines when all the rest was rewritten", () => {
    const kept = lines(10, (i) => `kept ${i}`);
    const before = lines(5390, (i) => `a${i}`) + kept;
    const after = lines(5380, (i) => `b${i}`) + kept;
    expect(remapLineRange(before, after, 5392, 5394)).toEqual({
      outdated: false,
      start: 5382,
      end: 5384,
    });
  });

  // Two files of the largest size a push accepts. Without the limit this is
  // hours of work (T-617).
  it("gives up on versions too far apart, and pauses on the way", () => {
    const size = 1_048_576;
    const before = lines(150_000, (i) => `a${i}`).slice(0, size);
    const after = lines(150_000, (i) => `b${i}`).slice(0, size);
    const { regions, pauses } = settle(before, after);
    expect(regions).toBeNull();
    expect(pauses).toBeGreaterThan(20);
    expect(remapLineRange(before, after, 1, 1).outdated).toBe(true);
  });

  it("aligns a file of the largest size when little of it changed", () => {
    const before = lines(150_000, (i) => `${i}`);
    const after = `new\n${before.replace("\n70000\n", "\nchanged\n")}`;
    expect(settle(before, after).regions).toEqual([
      { from: 1, to: 70_000, shift: 1 },
      { from: 70_002, to: 150_000, shift: 1 },
    ]);
  });
});
