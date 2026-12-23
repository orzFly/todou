import { describe, expect, it } from "vitest";
import {
  BOARD_WIDTH_CLASS,
  BOARD_WIDTH_NAME,
  BOARD_WIDTH_SAMPLE_CLASS,
  BOARD_WIDTHS,
  boardWidthKey,
  DEFAULT_BOARD_WIDTH,
  parseBoardWidth,
} from "../src/lib/board-width.ts";

describe("the board's column width (T-941)", () => {
  it("is kept per account, across every project", () => {
    expect(boardWidthKey(7)).toBe("todou:board-width:v1:7");
  });

  it("reads each width as itself", () => {
    for (const width of BOARD_WIDTHS) {
      expect(parseBoardWidth(width)).toBe(width);
    }
  });

  it("reads nothing stored, and anything else, as Medium", () => {
    expect(DEFAULT_BOARD_WIDTH).toBe("medium");
    for (const raw of [null, "", "Wide", "huge", " wide", '"wide"']) {
      expect(parseBoardWidth(raw)).toBe("medium");
    }
  });

  it("stands every column at 288, 320 or 352px from md up", () => {
    expect(BOARD_WIDTH_CLASS).toEqual({
      narrow: "md:not-data-folded:w-72 md:flex-none",
      medium: "md:not-data-folded:w-80 md:flex-none",
      wide: "md:not-data-folded:w-88 md:flex-none",
    });
    expect(BOARD_WIDTHS.map((width) => BOARD_WIDTH_NAME[width])).toEqual([
      "Narrow",
      "Medium",
      "Wide",
    ]);
  });

  it("says nothing of a folded column's width, which orz draws as a strip", () => {
    // A class passed to orz's column wins over the strip's own width too, so
    // one that names no state would open the strip up (T-1038).
    for (const width of BOARD_WIDTHS) {
      const sizes = BOARD_WIDTH_CLASS[width]
        .split(" ")
        .filter((name) => /(^|:)(min-|max-)?w-/.test(name));
      expect(sizes).toHaveLength(1);
      expect(sizes[0]).toContain("not-data-folded:");
    }
  });
});

describe("the Appearance sample's column (T-941)", () => {
  it("stands at the board's width at any window width", () => {
    expect(BOARD_WIDTH_SAMPLE_CLASS).toEqual({
      narrow: "w-72",
      medium: "w-80",
      wide: "w-88",
    });
  });
});
