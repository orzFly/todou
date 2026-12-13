import type { RefObject } from "react";

/** The card on screen, by project and number. */
export type OpenCard = { slug: string; number: number };

/**
 * What the shell's pane hands the collection it holds (T-936). A collection
 * given one scrolls in the pane's column rather than with the window, and
 * marks the card open beside it or in its place.
 */
export type PaneHost = {
  /** The column the collection scrolls in. */
  scroller: RefObject<HTMLElement | null>;
  current: OpenCard | null;
  /**
   * A card is open beside the collection, so opening another from it takes
   * the card's place in the history rather than adding an entry.
   */
  replace: boolean;
};
