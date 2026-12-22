import { coalescedWordDiff } from "@orz/ui-code/word-diff";
import { describe, expect, it } from "vitest";
import { boundedWordDiff } from "../src/lib/bounded-word-diff.ts";

const sentence = (mine: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${mine}${i}`).join(" ");

describe("boundedWordDiff", () => {
  it("compares words as before while there is room", () => {
    const compare = boundedWordDiff();
    for (const [before, after] of [
      ["the quick brown fox", "the slow brown fox"],
      ["一句改了几个字的中文", "一句改过几个词的中文"],
      [sentence("a", 300), sentence("b", 300)],
      ["", "new"],
      ["same", "same"],
    ] as const) {
      expect(compare(before, after)).toEqual(coalescedWordDiff(before, after));
    }
  });

  it("shows a paragraph it has no room for as rewritten between what is left of it", () => {
    const before = `Kept head. ${sentence("a", 200)} kept tail.`;
    const after = `Kept head. ${sentence("b", 100)} kept tail.`;
    const { ins, del } = boundedWordDiff(500)(before, after);
    expect(ins.map((r) => after.slice(r.start, r.end))).toEqual([
      sentence("b", 100),
    ]);
    expect(del.map((r) => before.slice(r.from, r.to))).toEqual([
      sentence("a", 200),
    ]);
    expect(del[0]?.at).toBe("Kept head. ".length);
  });

  it("goes on comparing words after a paragraph it had no room for", () => {
    const compare = boundedWordDiff(500);
    compare(sentence("a", 200), sentence("b", 200));
    const small = ["the quick brown fox", "the slow brown fox"] as const;
    expect(compare(...small)).toEqual(coalescedWordDiff(...small));
  });

  it("spends one allowance over the whole document", () => {
    const compare = boundedWordDiff(3000);
    // Shares its spaces, so words compared and all of it rewritten differ.
    const pair = [
      "a1 long b1 long c1 long",
      "a2 long b2 long c2 long",
    ] as const;
    const whole = { ins: 1, del: 1 };
    const marks = () => {
      const { ins, del } = compare(...pair);
      return { ins: ins.length, del: del.length };
    };
    expect(marks()).not.toEqual(whole);
    for (let i = 0; i < 300; i++) marks();
    expect(marks()).toEqual(whole);
  });

  // 10 s and more without the limit (T-1030).
  it("answers for a very long paragraph without holding the page", () => {
    const start = performance.now();
    boundedWordDiff()(sentence("a", 20_000), sentence("b", 20_000));
    expect(performance.now() - start).toBeLessThan(5000);
  });
});
