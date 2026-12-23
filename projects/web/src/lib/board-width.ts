/**
 * How wide the board's columns stand from `md` up (T-941), chosen on the
 * board and kept in this browser. Every column one width, so the board
 * scrolls sideways once they do not fit, instead of the columns sharing
 * whatever the window has.
 */
export type BoardWidth = "narrow" | "medium" | "wide";

export const BOARD_WIDTHS: readonly BoardWidth[] = ["narrow", "medium", "wide"];

export const DEFAULT_BOARD_WIDTH: BoardWidth = "medium";

/**
 * Per account and not per project: the width that suits depends on the
 * screen, not on what is on the board.
 */
export function boardWidthKey(userId: number): string {
  return `todou:board-width:v1:${userId}`;
}

/** Anything not one of the widths, nothing stored included, is Medium. */
export function parseBoardWidth(raw: string | null): BoardWidth {
  return BOARD_WIDTHS.find((width) => width === raw) ?? DEFAULT_BOARD_WIDTH;
}

/**
 * Passed as the column's `className`, which wins over the width orz draws a
 * column at in every state it has. Below `md` the column stays orz's swipe
 * page, and a folded one stays orz's strip, so the width says it is not for
 * that one (T-1038).
 */
export const BOARD_WIDTH_CLASS: Record<BoardWidth, string> = {
  narrow: "md:not-data-folded:w-72 md:flex-none",
  medium: "md:not-data-folded:w-80 md:flex-none",
  wide: "md:not-data-folded:w-88 md:flex-none",
};

/**
 * The Appearance sample's column at the width the board would draw, whatever
 * the window's: the sample stands alone, never folded.
 */
export const BOARD_WIDTH_SAMPLE_CLASS: Record<BoardWidth, string> = {
  narrow: "w-72",
  medium: "w-80",
  wide: "w-88",
};

export const BOARD_WIDTH_NAME: Record<BoardWidth, string> = {
  narrow: "Narrow",
  medium: "Medium",
  wide: "Wide",
};
