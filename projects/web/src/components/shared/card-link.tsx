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
 * The two route strings are spelled nowhere else in `src`, which
 * `test/card-link-census.test.ts` holds, so a link that skips the decision
 * cannot be written by accident.
 */
export const CARD_ROUTE = "/projects/$slug/issues/$number";
export const SPEC_ROUTE = "/projects/$slug/issues/$number/spec";

const ENTRY_SEP = "\n";

type RouterStateLike = {
  matches: readonly {
    fullPath: string;
    search: unknown;
    params: unknown;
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
  const from = parseCardFrom((deepest.search as { from?: unknown }).from);
  const slug = (deepest.params as { slug?: string }).slug;
  return from === undefined || slug === undefined
    ? ""
    : `${from}${ENTRY_SEP}${slug}`;
}

function placeOf(key: string): CardPlace {
  if (key === "") return { from: undefined, slug: undefined };
  const at = key.indexOf(ENTRY_SEP);
  return {
    from: parseCardFrom(key.slice(0, at)),
    slug: key.slice(at + ENTRY_SEP.length),
  };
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
 * For `navigate()`, which cannot take a component: the search a card in
 * `targetSlug` opens with, `{}` when it keeps no `from`.
 */
export function useCardSearch(): (targetSlug: string) => { from?: CardFrom } {
  // Read when it is asked, which is mostly at a click or after a write, and
  // without a router to ask (a dialog drawn on its own) it keeps nothing.
  const router = useRouter({ warn: false });
  return useCallback(
    (targetSlug: string) => {
      if (router === null || router === undefined) return {};
      const place = placeOf(placeKey(router.state));
      const from = keptFrom(place, targetSlug);
      return from === undefined ? {} : { from };
    },
    [router],
  );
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
  TargetProps;

type SpecLinkProps = Omit<
  LinkComponentProps<"a", RegisteredRouter, string, typeof SPEC_ROUTE>,
  "to" | "params" | "search" | "from"
> &
  TargetProps;

function useTargetFrom(slug: string, from: CardFrom | undefined) {
  const place = useCardPlace();
  return from ?? keptFrom(place, slug);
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
  ...anchor
}: ComponentPropsWithRef<"a"> & { address: string; disabled?: boolean }) {
  // The router leaves `href` out only for a disabled link, which goes nowhere.
  return <a {...anchor} href={href === undefined ? undefined : address} />;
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
  const kept = useTargetFrom(slug, from);
  const params = { slug, number: String(number) };
  const address = useAddress(CARD_ROUTE, params, search, link.hash);
  return (
    <AddressLink
      {...link}
      to={CARD_ROUTE}
      params={params}
      search={withFrom(search, kept) as never}
      address={address}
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
  const kept = useTargetFrom(slug, from);
  const params = { slug, number: String(number) };
  const address = useAddress(SPEC_ROUTE, params, search, link.hash);
  return (
    <AddressLink
      {...link}
      to={SPEC_ROUTE}
      params={params}
      search={withFrom(search, kept) as never}
      address={address}
    />
  );
}
