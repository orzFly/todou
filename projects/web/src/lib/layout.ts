import { isNotFound, useRouterState } from "@tanstack/react-router";
import { useMemo, useSyncExternalStore } from "react";
import {
  CARD_ROUTE_ID,
  type CardFrom,
  isCardRoute,
  parseCardFrom,
  SPEC_ROUTE_ID,
} from "@/lib/card-from.ts";
import {
  CARD_MIN_W,
  COLUMN_W,
  readLayoutWidth,
  subscribeLayoutWidth,
} from "@/lib/layout-width.ts";
import {
  DEFAULT_SHELL,
  readSkinShell,
  type SkinShell,
  subscribeSkinShell,
} from "@/lib/skin-shell.ts";

/**
 * The matches drawn. A route can answer "not found" for one under it, as the
 * root does for `/admin` to anyone but an instance admin (T-660), and the
 * page it refused to show stays among the matches after it.
 */
export function drawnMatches<M extends { error?: unknown }>(
  matches: readonly M[],
): readonly M[] {
  const end = matches.findIndex((match) => isNotFound(match.error));
  return end === -1 ? matches : matches.slice(0, end + 1);
}

/**
 * Where the shell puts the sidebar, the collection and the card (T-936).
 *
 * The collections are the inbox, a project's list and its board. Above
 * `lg` they stand in the shell's pane, beside the sidebar, and a card opened
 * from one of them (its address says so with `from`) is drawn beside the
 * collection where both fit, and where they do not as a page of its own, the
 * collection waiting under it for the card to close (T-965). The address
 * alone decides, so a click, a middle-click into a new tab, a reload and Back
 * all draw the same address the same way.
 */

export const HOME_ROUTE = "/authed/";
/** An address no route has stops at the root (T-1248). */
export const UNKNOWN_ROUTE = "__root__";
export const PROJECT_ROUTE = "/authed/projects/$slug";
export const MUTED_ROUTE = "/authed/inbox/muted";
export const PROJECTS_ROUTE = "/authed/projects";
export const LIST_ROUTE = "/authed/projects/$slug/";
export const BOARD_ROUTE = "/authed/projects/$slug/board";
export const INSIGHTS_ROUTE = "/authed/projects/$slug/insights";
export const SETTINGS_ROUTE = "/authed/projects/$slug/settings";
export const NEW_ISSUE_ROUTE = "/authed/projects/$slug/issues/new";
export const SEARCH_ROUTE = "/authed/projects/$slug/search";
export const USER_ROUTE = "/authed/users/$ref";

export type Collection =
  | { kind: "inbox" }
  | { kind: "list"; slug: string }
  | { kind: "board"; slug: string };

/**
 * How the card is drawn: in the column the collection leaves (`beside`), as
 * the whole window under the header (`alone`), or as that less the sidebar,
 * which a look may keep (`framed`, T-1075). `null` where there is no card, or
 * the card was not opened from a collection and is drawn as a page like any
 * other.
 */
export type CardMode = "beside" | "alone" | "framed";

/** Whether the card stands in its collection's place, which waits under it. */
export function coversCollection({ card }: Pick<Layout, "card">): boolean {
  return card === "alone" || card === "framed";
}

/**
 * How much room the window has, from the widths a card needs beside the
 * collection: with the sidebar too (`three`), without it (`two`), neither
 * (`float`), and below `lg`, where only one thing is on screen at a time.
 */
export type Tier = "three" | "two" | "float" | "narrow";

export type Layout = {
  sidebar: boolean;
  collection: Collection | null;
  card: CardMode | null;
  tier: Tier;
};

/** Below this the window shows one thing at a time, as it always has. */
export const PANE_MIN_W = 1024;
export const TWO_MIN_W = COLUMN_W + CARD_MIN_W;
const threeMinWidth = (shell: SkinShell) => shell.sidebarWidth + TWO_MIN_W;
export const THREE_MIN_W = threeMinWidth(DEFAULT_SHELL);

export function tierOf(width: number, shell: SkinShell = DEFAULT_SHELL): Tier {
  if (width >= threeMinWidth(shell)) return "three";
  if (width >= TWO_MIN_W) return "two";
  if (width >= PANE_MIN_W) return "float";
  return "narrow";
}

/**
 * The pages that stand beside the sidebar and hold no collection of their
 * own: Muted, All projects, a person's page, and every page a project's header
 * leads to besides its list and board (T-936, T-973, T-1186), and an address
 * no page has, in a project or out of one. A card is not one of them, nor its
 * spec: whether those do is a matter of room.
 */
function besideSidebar(routeId: string): boolean {
  return (
    routeId === UNKNOWN_ROUTE ||
    routeId === PROJECT_ROUTE ||
    routeId === MUTED_ROUTE ||
    routeId === PROJECTS_ROUTE ||
    routeId === USER_ROUTE ||
    routeId === INSIGHTS_ROUTE ||
    routeId === NEW_ISSUE_ROUTE ||
    routeId === SEARCH_ROUTE ||
    routeId === SETTINGS_ROUTE ||
    routeId.startsWith(`${SETTINGS_ROUTE}/`)
  );
}

function collectionOf(
  from: CardFrom,
  slug: string | undefined,
): Collection | null {
  if (from === "inbox") return { kind: "inbox" };
  return slug === undefined ? null : { kind: from, slug };
}

/**
 * Which of a card alone and its spec leave the sidebar where it is: `both`,
 * the `card` only, or neither. A spec has a column of files before its text,
 * and gives none of its width away for the sidebar (T-1186).
 */
type Keeps = "both" | "card" | "neither";

function keepsSidebar(width: number, shell: SkinShell): Keeps {
  if (!shell.cardKeepsSidebar) return "neither";
  const room = width - shell.sidebarWidth;
  if (room >= Math.max(CARD_MIN_W, shell.pageMaxWidth)) return "both";
  return room >= CARD_MIN_W ? "card" : "neither";
}

const isSpec = (routeId: string | undefined) => routeId === SPEC_ROUTE_ID;

const NOTHING = { sidebar: false, collection: null, card: null };

export function layoutOf({
  routeId,
  params,
  search,
  width,
  shell = DEFAULT_SHELL,
}: {
  routeId: string | undefined;
  params: { slug?: string };
  search: { from?: unknown };
  width: number;
  shell?: SkinShell;
}): Layout {
  const from = isCardRoute(routeId) ? parseCardFrom(search.from) : undefined;
  return layoutIn(
    routeId,
    params.slug,
    from,
    tierOf(width, shell),
    keepsSidebar(width, shell),
  );
}

function layoutIn(
  routeId: string | undefined,
  slug: string | undefined,
  from: CardFrom | undefined,
  tier: Tier,
  keeps: Keeps,
): Layout {
  const framed = keeps === "both" || (keeps === "card" && !isSpec(routeId));
  if (tier === "narrow") {
    return { ...NOTHING, card: from === undefined ? null : "alone", tier };
  }
  if (from !== undefined) {
    const collection = collectionOf(from, slug);
    if (collection === null) return { ...NOTHING, tier };
    // The board is as wide as the window lets it be, and stays that way
    // under a card. The pane keeps holding the collection under a card
    // alone, so it comes back as it was left.
    if (from === "board" || tier === "float") {
      const card = framed ? "framed" : "alone";
      return { sidebar: true, collection, card, tier };
    }
    return { sidebar: tier === "three", collection, card: "beside", tier };
  }
  switch (routeId) {
    case HOME_ROUTE:
      return { sidebar: true, collection: { kind: "inbox" }, card: null, tier };
    case LIST_ROUTE:
    case BOARD_ROUTE:
      return slug === undefined
        ? { ...NOTHING, tier }
        : {
            sidebar: true,
            collection: {
              kind: routeId === LIST_ROUTE ? "list" : "board",
              slug,
            },
            card: null,
            tier,
          };
    case CARD_ROUTE_ID:
    case SPEC_ROUTE_ID:
      return { ...NOTHING, sidebar: framed, tier };
    default:
      return routeId !== undefined && besideSidebar(routeId)
        ? { sidebar: true, collection: null, card: null, tier }
        : { ...NOTHING, tier };
  }
}

/** Where the router is, as much of it as the layout reads. */
export type Place = {
  routeId: string | undefined;
  params: { slug?: string; number?: string };
  search: { from?: unknown };
};

/**
 * The collection a place is, whatever the window's width: home is the
 * inbox, a project's list route and board route are its list and board.
 */
function collectionAt(place: Place): Collection | null {
  const slug = place.params.slug;
  switch (place.routeId) {
    case HOME_ROUTE:
      return { kind: "inbox" };
    case LIST_ROUTE:
      return slug === undefined ? null : { kind: "list", slug };
    case BOARD_ROUTE:
      return slug === undefined ? null : { kind: "board", slug };
    default:
      return null;
  }
}

/** The collection a card at this place was opened from, if it is one. */
function openedFrom(place: Place): Collection | null {
  if (!isCardRoute(place.routeId)) return null;
  const from = parseCardFrom(place.search.from);
  return from === undefined ? null : collectionOf(from, place.params.slug);
}

const sameCollection = (a: Collection | null, b: Collection | null) =>
  a !== null &&
  b !== null &&
  a.kind === b.kind &&
  (a.kind === "inbox" || a.slug === (b as { slug: string }).slug);

/**
 * A card opening from the collection on screen, or closing back to it; `null`
 * for every other navigation, a card to a card among them.
 */
export function cardMove(
  previous: Place,
  next: Place,
): "open" | "close" | null {
  const opened = openedFrom(next);
  if (opened !== null && sameCollection(collectionAt(previous), opened)) {
    return "open";
  }
  const closed = openedFrom(previous);
  if (closed !== null && sameCollection(collectionAt(next), closed)) {
    return "close";
  }
  return null;
}

/**
 * How far the collection's content moves sideways when a card opens beside
 * it (T-962): from where it stands centred on its own, its widest beside the
 * sidebar, to the left edge of its column — which is the window's own left
 * edge at `two`, where the sidebar makes way too.
 */
export function collectionShift(
  width: number,
  tier: Tier,
  { sidebarWidth, contentMaxWidth }: SkinShell = DEFAULT_SHELL,
): number {
  const margin = Math.max(0, (width - sidebarWidth - contentMaxWidth) / 2);
  if (tier === "three") return margin;
  if (tier === "two") return sidebarWidth + margin;
  return 0;
}

/**
 * The view transition types of one navigation (T-936): a card opening from
 * the collection on screen, or closing back to it, drawn by how the card
 * stands at this tier. Every other navigation has none, and plays nothing.
 */
export function transitionTypes(
  previous: Place,
  next: Place,
  tier: Tier,
): string[] | false {
  const move = cardMove(previous, next);
  if (move === null) return false;
  const opening = move === "open";
  const card = layoutOf({
    ...(opening ? next : previous),
    width: widthOf(tier),
  }).card;
  if (card === "beside") {
    return [`card-${opening ? "open" : "close"}-${tier}`];
  }
  // A card alone slides in from the right over the collection, and back out.
  return [opening ? "card-slide-in" : "card-slide-out"];
}

/** A width inside `tier`, for asking `layoutOf` about it. */
function widthOf(tier: Tier): number {
  switch (tier) {
    case "three":
      return THREE_MIN_W;
    case "two":
      return TWO_MIN_W;
    case "float":
      return PANE_MIN_W;
    case "narrow":
      return 0;
  }
}

const KEY_SEP = "\n";

const readTier = () => tierOf(readLayoutWidth(), readSkinShell());
const readKeeps = () => keepsSidebar(readLayoutWidth(), readSkinShell());

/** Both the window's width and the look that is on decide the layout. */
function subscribeLayout(onChange: () => void): () => void {
  const stops = [subscribeLayoutWidth(onChange), subscribeSkinShell(onChange)];
  return () => {
    for (const stop of stops) stop();
  };
}

/**
 * The tier rather than the width, so dragging the window through the widths
 * of one tier re-renders nothing.
 */
export function useTier(): Tier {
  return useSyncExternalStore(subscribeLayout, readTier, () => "narrow");
}

/** What a control hung beside the page's column takes of what is there. */
const HUNG_W = 32;

/**
 * Whether the column of a page, centred beside the sidebar or without it,
 * leaves room at its side to hang a control in (T-461, T-1186).
 */
export function gutterFits(
  width: number,
  sidebar: boolean,
  { sidebarWidth, pageMaxWidth }: SkinShell = DEFAULT_SHELL,
): boolean {
  const room = width - (sidebar ? sidebarWidth : 0);
  return (room - pageMaxWidth) / 2 >= HUNG_W;
}

/** The same of the page on screen, by where the shell has put it. */
export function useGutterFits({ sidebar, card }: Layout): boolean {
  // Under a page alone the sidebar is still mounted, and not drawn.
  const drawn = sidebar && card !== "alone";
  return useSyncExternalStore(
    subscribeLayout,
    () => gutterFits(readLayoutWidth(), drawn, readSkinShell()),
    () => false,
  );
}

/**
 * The layout of the screen the router is drawing.
 *
 * Read off the matches on screen, not the address the router is heading to:
 * while a page still waits on its data the previous one stays up, and it
 * keeps its layout until the next one takes over.
 */
export function useLayout(): Layout {
  // One string, so the selection compares by value and a render of the
  // router that leaves the screen where it is re-renders nothing here.
  const key = useRouterState({
    select: (state) => {
      const deepest = drawnMatches(state.matches).at(-1);
      if (deepest === undefined) return "";
      const slug = (deepest.params as { slug?: string }).slug ?? "";
      const from = isCardRoute(deepest.routeId)
        ? (parseCardFrom((deepest.search as { from?: unknown }).from) ?? "")
        : "";
      return [deepest.routeId, slug, from].join(KEY_SEP);
    },
  });
  const tier = useTier();
  const keeps = useSyncExternalStore<Keeps>(
    subscribeLayout,
    readKeeps,
    () => "neither",
  );
  return useMemo(() => {
    const [routeId = "", slug = "", from = ""] = key.split(KEY_SEP);
    return layoutIn(
      routeId === "" ? undefined : routeId,
      slug === "" ? undefined : slug,
      parseCardFrom(from),
      tier,
      keeps,
    );
  }, [key, tier, keeps]);
}

/**
 * The collection the card on screen was opened from, at any width: where the
 * card stands alone it is where the card's way back goes.
 */
export function useCardCollection(): Collection | null {
  const key = useRouterState({
    select: (state) => {
      const deepest = state.matches.at(-1);
      if (deepest === undefined || !isCardRoute(deepest.routeId)) return "";
      const from = parseCardFrom((deepest.search as { from?: unknown }).from);
      const slug = (deepest.params as { slug?: string }).slug ?? "";
      return from === undefined ? "" : [from, slug].join(KEY_SEP);
    },
  });
  return useMemo(() => {
    if (key === "") return null;
    const [from = "", slug = ""] = key.split(KEY_SEP);
    const parsed = parseCardFrom(from);
    return parsed === undefined
      ? null
      : collectionOf(parsed, slug === "" ? undefined : slug);
  }, [key]);
}

/**
 * The card on screen, whether as itself or as its spec: the collection beside
 * it marks its row. `null` anywhere else.
 */
export function useOpenCard(): { slug: string; number: number } | null {
  // A string, so the selection compares by value and a render of the router
  // that leaves the card where it is re-renders nothing here.
  const key = useRouterState({
    select: (state) => {
      const deepest = state.matches.at(-1);
      if (deepest === undefined || !isCardRoute(deepest.routeId)) return null;
      const params = deepest.params as { slug?: string; number?: string };
      return params.slug === undefined || params.number === undefined
        ? null
        : `${params.slug}/${params.number}`;
    },
  });
  return useMemo(() => {
    if (key === null) return null;
    const at = key.lastIndexOf("/");
    return { slug: key.slice(0, at), number: Number(key.slice(at + 1)) };
  }, [key]);
}
