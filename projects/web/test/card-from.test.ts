import { describe, expect, it } from "vitest";
import { keptFrom, parseCardFrom } from "../src/lib/card-from.ts";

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
  // The collection follows the card to its project (T-965): `list` and
  // `board` name the list and the board of the card's own project.
  for (const from of ["inbox", "list", "board"] as const) {
    it(`hands on from=${from}, whichever project the next card is in`, () => {
      expect(keptFrom({ from })).toBe(from);
    });
  }

  it("keeps nothing where no card is on screen, or it stands alone", () => {
    expect(keptFrom({ from: undefined })).toBeUndefined();
  });
});
