import {
  createLink,
  type LinkComponentProps,
  type ParsedLocation,
  type RegisteredRouter,
  useLocation,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import { type ComponentPropsWithRef, useCallback, useMemo } from "react";
import {
  type CardFrom,
  type CardPlace,
  keptFrom,
  parseCardFrom,
} from "@/lib/card-from.ts";

/**
 * Every link to a card or to its spec, and every `navigate()` to one, goes
 * through here (T-936), because each has to decide the same thing: whether
 * the card it opens keeps the collection the reader is in (`from`). A row in
 * a collection names its own; a link inside a card hands on the card's. The
 * decision cannot live in the router: a search middleware sees the address
 * being left but not the project of the card being opened.
 *
 * `from` goes only where a click in this tab goes. A link's `href` never
 * carries it (T-963): a new tab, a bookmark or a copied link opens the card
 * on its own, not beside a collection the reader never sees there.
 *
 * A collection's link to the page already drawn takes that page's own entry
 * rather than adding one (T-995). The router adds no entry only when the
 * address and the `state` both match, and they never do here: the link hands
 * over a freshly worked-out `state` (T-407), and the collection writes its
 * view into the current entry at the pointerdown before the click, so without
 * this a click on the open card's own row would leave Back on the same card.
 *
 * The two route strings are spelled nowhere else in `src`, which
 * `test/card-link-census.test.ts` holds, so a link that skips the decision
 * cannot be written by accident.
 */
export const CARD_ROUTE = "/projects/$slug/issues/$number";
export const SPEC_ROUTE = "/projects/$slug/issues/$number/spec";

type RouterStateLike = {
  matches: readonly {
    fullPath: string;
    search: unknown;
  }[];
};

/** The place as one string, so a selection of it compares by value. */
function placeKey(state: RouterStateLike): string {
  const deepest = state.matches.at(-1);
  if (
    deepest === undefined ||
    (deepest.fullPath !== CARD_ROUTE && deepest.fullPath !== SPEC_ROUTE)
  ) {
    return "";
  }
  return parseCardFrom((deepest.search as { from?: unknown }).from) ?? "";
}

function placeOf(key: string): CardPlace {
  return { from: parseCardFrom(key) };
}

/**
 * The card on screen and the collection it was opened from, read off the
 * matches drawn rather than the address being headed to, as the layout is:
 * the links of a card still waiting to be replaced are that card's links.
 */
function useCardPlace(): CardPlace {
  // A card's hundred links re-render only when the place itself changes.
  const key = useRouterState({ select: placeKey });
  return useMemo(() => placeOf(key), [key]);
}

/**
 * Whether `to` for this card is the page drawn now, read off the deepest
 * match as `useOpenCard` reads it.
 */
function useDrawn(
  to: typeof CARD_ROUTE | typeof SPEC_ROUTE,
  slug: string,
  number: string,
): boolean {
  // A boolean, so picking another card re-renders only the links to the card
  // left and the card opened, not every row of the collection (T-982).
  return useRouterState({
    select: (state) => {
      const deepest = state.matches.at(-1);
      if (deepest === undefined || deepest.fullPath !== to) return false;
      const params = deepest.params as { slug?: string; number?: string };
      return params.slug === slug && params.number === number;
    },
  });
}

type SearchRecord = Record<string, unknown>;
type SearchInput = SearchRecord | ((previous: SearchRecord) => SearchRecord);

function withFrom(
  search: SearchInput | undefined,
  from: CardFrom | undefined,
): SearchInput {
  // Spelled out even when absent: a `search` updater carried the previous
  // address's `from` along, and a link that should drop it has to say so.
  if (typeof search === "function") {
    return (previous) => ({ ...search(previous), from });
  }
  return { ...search, from };
}

/**
 * For `navigate()`, which cannot take a component: the search another card
 * opens with, `{}` when it keeps no `from`.
 */
export function useCardSearch(): () => { from?: CardFrom } {
  // Read when it is asked, which is mostly at a click or after a write, and
  // without a router to ask (a dialog drawn on its own) it keeps nothing.
  const router = useRouter({ warn: false });
  return useCallback(() => {
    if (router === null || router === undefined) return {};
    const from = keptFrom(placeOf(placeKey(router.state)));
    return from === undefined ? {} : { from };
  }, [router]);
}

type TargetProps = {
  slug: string;
  number: number | string;
  /**
   * The collection this link opens the card in. A collection's own rows say
   * so; anything else leaves it out and keeps what the card on screen has.
   */
  from?: CardFrom;
  search?: SearchInput;
};

type CardLinkProps = Omit<
  LinkComponentProps<"a", RegisteredRouter, string, typeof CARD_ROUTE>,
  "to" | "params" | "search" | "from"
> &
  TargetProps &
  Pick<ComponentPropsWithRef<typeof AddressAnchor>, "downPage">;

type SpecLinkProps = Omit<
  LinkComponentProps<"a", RegisteredRouter, string, typeof SPEC_ROUTE>,
  "to" | "params" | "search" | "from"
> &
  TargetProps;

function useTargetFrom(from: CardFrom | undefined) {
  const place = useCardPlace();
  return from ?? keptFrom(place);
}

/**
 * The anchor the router draws, its `href` swapped for `address`. The router
 * writes the `href` it works out after the props it is handed, so passing a
 * plain `href` to its `Link` would be overwritten; everything else it worked
 * out — the click it takes over, preloading, `aria-current` — stays.
 */
function AddressAnchor({
  address,
  href,
  disabled: _disabled,
  downPage = false,
  ...anchor
}: ComponentPropsWithRef<"a"> & {
  address: string;
  disabled?: boolean;
  /**
   * It leads down the page it stands on, so it is not the place that is open:
   * orz rings the `LinkCard` that is. So does one with a `hash`, unless it says
   * otherwise: the time of every comment was read as the current page (T-1165).
   */
  downPage?: boolean;
}) {
  // The router leaves `href` out only for a disabled link, which goes nowhere.
  return (
    <a
      {...anchor}
      {...(downPage ? { "aria-current": undefined } : {})}
      href={href === undefined ? undefined : address}
    />
  );
}

const AddressLink = createLink(AddressAnchor);

/**
 * The `href` of a link to `to`: the same target the click goes to, with its
 * `from` left out.
 */
function useAddress(
  to: typeof CARD_ROUTE | typeof SPEC_ROUTE,
  params: { slug: string; number: string },
  search: SearchInput | undefined,
  hash: CardLinkProps["hash"],
): string {
  const router = useRouter();
  const select = (location: ParsedLocation) =>
    router.history.createHref(
      router.buildLocation({
        _fromLocation: location,
        to,
        params,
        hash,
        search: withFrom(search, undefined),
      }).publicHref,
    ) || "/";
  // Read off the store the router reads its own `href` from, so a `search`
  // updater follows the address the same way the click's target does.
  return useLocation({ select });
}

/** A link to a card. */
export function CardLink({
  slug,
  number,
  from,
  search,
  ...link
}: CardLinkProps) {
  const kept = useTargetFrom(from);
  const params = { slug, number: String(number) };
  const drawn = useDrawn(CARD_ROUTE, params.slug, params.number);
  const address = useAddress(CARD_ROUTE, params, search, link.hash);
  return (
    <AddressLink
      {...link}
      replace={link.replace ?? (from !== undefined && drawn)}
      to={CARD_ROUTE}
      params={params}
      search={withFrom(search, kept) as never}
      address={address}
      downPage={link.downPage ?? link.hash !== undefined}
    />
  );
}

/** A link to a card's spec. */
export function SpecLink({
  slug,
  number,
  from,
  search,
  ...link
}: SpecLinkProps) {
  const kept = useTargetFrom(from);
  const params = { slug, number: String(number) };
  const drawn = useDrawn(SPEC_ROUTE, params.slug, params.number);
  const address = useAddress(SPEC_ROUTE, params, search, link.hash);
  return (
    <AddressLink
      {...link}
      replace={link.replace ?? (from !== undefined && drawn)}
      to={SPEC_ROUTE}
      params={params}
      search={withFrom(search, kept) as never}
      address={address}
      downPage={link.hash !== undefined}
    />
  );
}
