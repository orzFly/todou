import { describe, expect, it } from "vitest";
import { MePrefs, MePrefsPatch } from "../src/schemas/prefs.ts";

describe("board preferences (T-915)", () => {
  it("defaults to a header-only tint and the ref after the title", () => {
    const prefs = MePrefs.parse({});
    expect(prefs.board_column_tint).toBe("header");
    expect(prefs.ref_placement_board).toBe("after");
  });

  it("keeps a stored own_line placement over the new default", () => {
    expect(
      MePrefs.parse({ ref_placement_board: "own_line" }).ref_placement_board,
    ).toBe("own_line");
  });

  it("accepts a column tint in a patch and refuses a value outside the enum", () => {
    expect(MePrefsPatch.parse({ board_column_tint: "column" })).toEqual({
      board_column_tint: "column",
    });
    expect(MePrefsPatch.safeParse({ board_column_tint: "none" }).success).toBe(
      false,
    );
  });

  it("leaves the tint out of a patch that does not name it", () => {
    expect(MePrefsPatch.parse({})).toEqual({});
  });
});
