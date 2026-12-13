/**
 * The collection a card was opened from (T-936), carried on the address of
 * the card and of its spec as `?from=`. It decides how the card is laid out:
 * beside the collection or on a page of its own. Nothing else reads it, and
 * the address names the same card with or without it.
 */
export type CardFrom = "inbox" | "list" | "board";

const CARD_FROMS: readonly CardFrom[] = ["inbox", "list", "board"];

/** The route ids of a card and of its spec, the two that take `from`. */
export const CARD_ROUTE_ID = "/authed/projects/$slug/issues/$number";
export const SPEC_ROUTE_ID = "/authed/projects/$slug/issues/$number/spec";

export function isCardRoute(routeId: string | undefined): boolean {
  return routeId === CARD_ROUTE_ID || routeId === SPEC_ROUTE_ID;
}

/** Anything but the three values is no `from` at all: a card on its own. */
export function parseCardFrom(value: unknown): CardFrom | undefined {
  return CARD_FROMS.find((each) => each === value);
}

/** Where the reader stands: the `from` of the card on screen. */
export type CardPlace = { from: CardFrom | undefined };

/**
 * The `from` a link to another card keeps from the card on screen: all of
 * it, whichever project that card is in (T-965). `list` and `board` name the
 * list and the board of the card's own project, so the collection follows the
 * card there rather than the card leaving the collection.
 */
export function keptFrom(current: CardPlace): CardFrom | undefined {
  return current.from;
}
