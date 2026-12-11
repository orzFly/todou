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
 * Passed as the column's `className`, where orz's `cn` lets these replace its
 * own `md:flex-1 md:basis-0 md:w-auto`. Below `md` the column stays orz's
 * swipe page, and a folded column stays orz's strip: `data-folded:` outranks
 * a media query.
 */
export const BOARD_WIDTH_CLASS: Record<BoardWidth, string> = {
  narrow: "md:w-72 md:flex-none",
  medium: "md:w-80 md:flex-none",
  wide: "md:w-88 md:flex-none",
};

/**
 * The Appearance sample's column at the width the board would draw. Both
 * prefixes: the sample stands alone at any window width, so it replaces
 * orz's `w-[85%]` as well as its `md:w-auto`.
 */
export const BOARD_WIDTH_SAMPLE_CLASS: Record<BoardWidth, string> = {
  narrow: "w-72 md:w-72",
  medium: "w-80 md:w-80",
  wide: "w-88 md:w-88",
};

export const BOARD_WIDTH_NAME: Record<BoardWidth, string> = {
  narrow: "Narrow",
  medium: "Medium",
  wide: "Wide",
};
