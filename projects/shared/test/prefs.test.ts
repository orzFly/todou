import { describe, expect, it } from "vitest";
import { MePrefs, MePrefsPatch } from "../src/schemas/prefs.ts";

describe("board preferences (T-915)", () => {
  it("defaults to the ref after the title", () => {
    expect(MePrefs.parse({}).ref_placement_board).toBe("after");
  });

  it("keeps a stored own_line placement over the new default", () => {
    expect(
      MePrefs.parse({ ref_placement_board: "own_line" }).ref_placement_board,
    ).toBe("own_line");
  });

  it("fills no default into a patch", () => {
    expect(MePrefsPatch.parse({})).toEqual({});
  });

  it("drops the retired keys from a patch, and keeps the rest (T-1168, T-1207)", () => {
    expect(
      MePrefsPatch.parse({
        board_column_tint: "header",
        boxed_ref_links: false,
        ref_placement_board: "before",
      }),
    ).toEqual({ ref_placement_board: "before" });
  });

  it("still refuses any other key it does not know, and a body that is no object", () => {
    for (const body of [{ potato: 1 }, null, "column", []]) {
      expect(MePrefsPatch.safeParse(body).success).toBe(false);
    }
  });
});

describe("outside content preferences (T-1021)", () => {
  it("are off until stored, and absent from a patch that names neither", () => {
    const prefs = MePrefs.parse({});
    expect(prefs.load_external_images).toBe(false);
    expect(prefs.html_network_access).toBe(false);
    expect(MePrefsPatch.parse({ html_network_access: true })).toEqual({
      html_network_access: true,
    });
  });
});
