import { describe, expect, it } from "vitest";
import { rangeLookup } from "../src/lib/range-lookup.ts";

type Range = { start: number; end: number; name: string };

const lookup = (ranges: Range[]) =>
  rangeLookup(
    ranges,
    (range) => range.start,
    (range) => range.end,
  );

describe("rangeLookup", () => {
  it("answers what going through all of them would, in their order", () => {
    let seed = 1033;
    const below = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 4294967296) * n);
    };
    for (let round = 0; round < 300; round++) {
      const ranges = Array.from({ length: below(30) }, (_, i): Range => {
        const start = below(60);
        return { start, end: start + below(20), name: `r${i}` };
      });
      const find = lookup(ranges);
      for (let ask = 0; ask < 10; ask++) {
        const from = below(70);
        const to = from + below(10);
        expect(find(from, to)).toEqual(
          ranges.filter((range) => range.start <= to && range.end >= from),
        );
      }
    }
  });

  it("finds a long range from anywhere inside it", () => {
    const whole = { start: 0, end: 1000, name: "whole" };
    const small = Array.from({ length: 50 }, (_, i) => ({
      start: i * 10,
      end: i * 10 + 5,
      name: `s${i}`,
    }));
    expect(lookup([...small, whole])(907, 908)).toEqual([whole]);
    expect(lookup([...small, whole])(5, 5)).toEqual([small[0], whole]);
  });

  it("asks each item where it is once, however often it is asked", () => {
    let asked = 0;
    const find = rangeLookup(
      Array.from({ length: 1000 }, (_, i) => i),
      (at) => {
        asked++;
        return at;
      },
      (at) => at,
    );
    for (let at = 0; at < 1000; at++) expect(find(at, at)).toEqual([at]);
    expect(asked).toBe(1000);
  });
});
