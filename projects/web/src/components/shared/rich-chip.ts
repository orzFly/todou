/**
 * What a rich reference wears inside a markdown body, where orz's `LinkChip`
 * does not draw it: an issue's reference (T-800) and an attachment (T-794) are
 * that chip, a comment's reference and a mention are ours.
 *
 * Nothing here reaches a timeline event row. T-359 measured that row's
 * geometry to 0.00px and these classes must not be able to reopen it.
 */

/** The box round a comment's reference, for a reader who wants one. */
export const RICH_CHIP_SKIN = "todou-rich-chip";

/**
 * About 24 CJK characters or 48 Latin ones at the body's 14px — vscode's
 * 200px cap, widened for a language whose glyphs are twice as wide. Counted
 * in text advance, wherever the title's lines happen to break.
 */
export const REF_TITLE_CAP_EM = 24;

/** A mention's chip: the current `@login` is the only copyable part. */
export const MENTION_CHIP_STRUCTURE = "todou-mention-link";
