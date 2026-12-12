/**
 * The collection a card was opened from (T-936), carried on the address of
 * the card and of its spec as `?from=`. It decides how the card is laid out:
 * beside the collection, over it, or alone. Nothing else reads it, and the
 * address names the same card with or without it.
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

/** Where the reader stands: the `from` and project of the card on screen. */
export type CardPlace = {
  from: CardFrom | undefined;
  slug: string | undefined;
};

/**
 * The `from` a link to a card in `targetSlug` keeps from the card on screen.
 * The inbox spans every project, so it goes along wherever the link goes; a
 * project's list or board only holds that project's cards, and a card from
 * another project was never in it.
 */
export function keptFrom(
  current: CardPlace,
  targetSlug: string,
): CardFrom | undefined {
  switch (current.from) {
    case "inbox":
      return "inbox";
    case "list":
    case "board":
      return current.slug === targetSlug ? current.from : undefined;
    case undefined:
      return undefined;
  }
}
