/**
 * What a reference to a card or to a comment wears, in a text and in a row of
 * todou's own: under its words, once pointed at, a ground that comes up without
 * moving a letter (T-1207, T-1217). In a text the words are in the link's blue,
 * in a row in the page's own ink (T-1223).
 *
 * It says nothing of a row's geometry, which T-359 measured to 0.00px: the
 * glyph's size and place there are the row's.
 */
export const RICH_CHIP_SKIN = "todou-rich-chip";

/**
 * About 24 CJK characters or 48 Latin ones at the body's 14px — vscode's
 * 200px cap, widened for a language whose glyphs are twice as wide. Counted
 * in text advance, wherever the title's lines happen to break.
 */
export const REF_TITLE_CAP_EM = 24;

/** A mention's chip: the current `@login` is the only copyable part. */
export const MENTION_CHIP_STRUCTURE = "todou-mention-link";
