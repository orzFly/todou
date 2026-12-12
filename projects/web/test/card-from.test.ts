import { describe, expect, it } from "vitest";
import {
  type CardFrom,
  keptFrom,
  parseCardFrom,
} from "../src/lib/card-from.ts";

describe("parseCardFrom", () => {
  it("takes the three collections and nothing else", () => {
    expect(parseCardFrom("inbox")).toBe("inbox");
    expect(parseCardFrom("list")).toBe("list");
    expect(parseCardFrom("board")).toBe("board");
    for (const other of ["", "x", "Inbox", "search", 1, null, undefined, {}]) {
      expect(parseCardFrom(other)).toBeUndefined();
    }
  });
});

describe("keptFrom", () => {
  const cases: {
    from: CardFrom | undefined;
    target: string;
    kept: CardFrom | undefined;
  }[] = [
    // The inbox spans every project.
    { from: "inbox", target: "alpha", kept: "inbox" },
    { from: "inbox", target: "beta", kept: "inbox" },
    // A list or a board holds one project's cards.
    { from: "list", target: "alpha", kept: "list" },
    { from: "list", target: "beta", kept: undefined },
    { from: "board", target: "alpha", kept: "board" },
    { from: "board", target: "beta", kept: undefined },
    // A card on its own hands nothing on.
    { from: undefined, target: "alpha", kept: undefined },
    { from: undefined, target: "beta", kept: undefined },
  ];
  for (const { from, target, kept } of cases) {
    it(`from=${from} on alpha, to a card in ${target}: ${kept}`, () => {
      expect(keptFrom({ from, slug: "alpha" }, target)).toBe(kept);
    });
  }

  it("keeps nothing where no card is on screen", () => {
    expect(
      keptFrom({ from: undefined, slug: undefined }, "alpha"),
    ).toBeUndefined();
  });
});
