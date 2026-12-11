import { cn } from "@orz/ui";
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
      narrow: "md:w-72 md:flex-none",
      medium: "md:w-80 md:flex-none",
      wide: "md:w-88 md:flex-none",
    });
    expect(BOARD_WIDTHS.map((width) => BOARD_WIDTH_NAME[width])).toEqual([
      "Narrow",
      "Medium",
      "Wide",
    ]);
  });

  it("replaces orz's share of the row, and leaves its phone page and strip", () => {
    // The sizing classes orz's `BoardColumn` draws, as of this card.
    const orz =
      "w-[85%] md:w-auto md:flex-1 md:basis-0 md:min-w-56 md:max-w-[28rem] data-folded:w-10 data-folded:flex-none";
    const merged = cn(orz, BOARD_WIDTH_CLASS.wide).split(" ");
    expect(merged).toEqual(
      expect.arrayContaining([
        "md:w-88",
        "md:flex-none",
        "w-[85%]",
        "data-folded:w-10",
        "data-folded:flex-none",
      ]),
    );
    for (const gone of ["md:w-auto", "md:flex-1", "md:basis-0"]) {
      expect(merged).not.toContain(gone);
    }
  });
});

describe("the Appearance sample's column (T-941)", () => {
  it("stands at the board's width at any window width, inside its frame", () => {
    const orz =
      "w-[85%] md:w-auto md:flex-1 md:basis-0 md:min-w-56 md:max-w-[28rem] data-folded:w-10 data-folded:flex-none";
    for (const [width, w] of [
      ["narrow", "w-72"],
      ["medium", "w-80"],
      ["wide", "w-88"],
    ] as const) {
      const merged = cn(
        orz,
        `${BOARD_WIDTH_SAMPLE_CLASS[width]} max-w-full md:max-w-full md:flex-none md:basis-auto`,
      ).split(" ");
      expect(merged).toEqual(
        expect.arrayContaining([w, `md:${w}`, "max-w-full", "md:max-w-full"]),
      );
      for (const gone of ["w-[85%]", "md:w-auto", "md:max-w-[28rem]"]) {
        expect(merged).not.toContain(gone);
      }
    }
  });
});
