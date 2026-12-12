import { useRouterState } from "@tanstack/react-router";
import { useMemo, useSyncExternalStore } from "react";
import { type CardFrom, isCardRoute, parseCardFrom } from "@/lib/card-from.ts";
import {
  CARD_MIN_W,
  COLUMN_W,
  readLayoutWidth,
  SIDEBAR_W,
  subscribeLayoutWidth,
} from "@/lib/layout-width.ts";

/**
 * Where the shell puts the sidebar, the collection and the card (T-936).
 *
 * The collections are the inbox, a project's list and its board. Above
 * `lg` they stand in the shell's pane, beside the sidebar, and a card opened
 * from one of them (its address says so with `from`) is drawn with the
 * collection still on screen: beside it where both fit, over it where they
 * do not. The address alone decides, so a click, a middle-click into a new
 * tab, a reload and Back all draw the same address the same way.
 */

export const HOME_ROUTE = "/authed/";
export const MUTED_ROUTE = "/authed/inbox/muted";
export const PROJECTS_ROUTE = "/authed/projects";
export const LIST_ROUTE = "/authed/projects/$slug/";
export const BOARD_ROUTE = "/authed/projects/$slug/board";
const INSIGHTS_ROUTE = "/authed/projects/$slug/insights";
const SETTINGS_ROUTE = "/authed/projects/$slug/settings";

export type Collection =
  | { kind: "inbox" }
  | { kind: "list"; slug: string }
  | { kind: "board"; slug: string };

/**
 * How the card is drawn: in the column the collection leaves (`beside`),
 * over the collection (`over`), or as the whole screen on a narrow window
 * (`alone`). `null` where there is no card, or the card was not opened from
 * a collection and is drawn as a page like any other.
 */
export type CardMode = "beside" | "over" | "alone";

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
export const THREE_MIN_W = SIDEBAR_W + COLUMN_W + CARD_MIN_W;
export const TWO_MIN_W = COLUMN_W + CARD_MIN_W;

export function tierOf(width: number): Tier {
  if (width >= THREE_MIN_W) return "three";
  if (width >= TWO_MIN_W) return "two";
  if (width >= PANE_MIN_W) return "float";
  return "narrow";
}

/** The pages that stand beside the sidebar and hold no collection of their own. */
function besideSidebar(routeId: string): boolean {
  return (
    routeId === MUTED_ROUTE ||
    routeId === PROJECTS_ROUTE ||
    routeId === INSIGHTS_ROUTE ||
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

const NOTHING = { sidebar: false, collection: null, card: null };

export function layoutOf({
  routeId,
  params,
  search,
  width,
}: {
  routeId: string | undefined;
  params: { slug?: string };
  search: { from?: unknown };
  width: number;
}): Layout {
  const from = isCardRoute(routeId) ? parseCardFrom(search.from) : undefined;
  return layoutIn(routeId, params.slug, from, tierOf(width));
}

function layoutIn(
  routeId: string | undefined,
  slug: string | undefined,
  from: CardFrom | undefined,
  tier: Tier,
): Layout {
  if (tier === "narrow") {
    return { ...NOTHING, card: from === undefined ? null : "alone", tier };
  }
  if (from !== undefined) {
    const collection = collectionOf(from, slug);
    if (collection === null) return { ...NOTHING, tier };
    // The board is as wide as the window lets it be, and stays that way
    // under a card.
    if (from === "board" || tier === "float") {
      return { sidebar: true, collection, card: "over", tier };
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
  }
  if (routeId !== undefined && besideSidebar(routeId)) {
    return { sidebar: true, collection: null, card: null, tier };
  }
  return { ...NOTHING, tier };
}

const KEY_SEP = "\n";

const readTier = () => tierOf(readLayoutWidth());

/**
 * The tier rather than the width, so dragging the window through the widths
 * of one tier re-renders nothing.
 */
export function useTier(): Tier {
  return useSyncExternalStore(subscribeLayoutWidth, readTier, () => "narrow");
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
      const deepest = state.matches.at(-1);
      if (deepest === undefined) return "";
      const slug = (deepest.params as { slug?: string }).slug ?? "";
      const from = isCardRoute(deepest.routeId)
        ? (parseCardFrom((deepest.search as { from?: unknown }).from) ?? "")
        : "";
      return [deepest.routeId, slug, from].join(KEY_SEP);
    },
  });
  const tier = useTier();
  return useMemo(() => {
    const [routeId = "", slug = "", from = ""] = key.split(KEY_SEP);
    return layoutIn(
      routeId === "" ? undefined : routeId,
      slug === "" ? undefined : slug,
      parseCardFrom(from),
      tier,
    );
  }, [key, tier]);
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
