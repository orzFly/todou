import { useRouterState } from "@tanstack/react-router";
import { useLayoutEffect } from "react";
import { CARD_ROUTE_ID } from "@/lib/card-from.ts";
import {
  BOARD_ROUTE,
  HOME_ROUTE,
  LIST_ROUTE,
  SEARCH_ROUTE,
  USER_ROUTE,
} from "@/lib/layout.ts";

/**
 * Whether the browser restores the window's scroll when the reader comes
 * back to this page's history entry (T-962).
 *
 * A collection says no. Back from a card opened from it is decided by the
 * entry being returned to, so it has to be `manual` before the card is
 * opened: set on the card's entry, or on `popstate`, it comes too late, and
 * the browser scrolls the card that is still on screen to where the
 * collection stood just before the transition captures it. Where the
 * collection stands in its own scroller, nothing needs restoring; where it
 * is the page, T-407's return view puts the window back.
 *
 * A card says no as well, and puts itself back (T-1005). The browser knows
 * only `scrollY`, which it applies to a card whose units above the first
 * pass are still placeholders of another height, at a moment of its own
 * choosing — before or after the card has put the reader back, and after
 * it the browser's is the wrong place.
 *
 * The search results and a user's page keep the browser's restore, which their
 * return view turns off for as long as it has something to put back. A new
 * entry inherits the value of the one before it, so they have to say so.
 *
 * Every other page says no and is put back by the shell (T-1139): the browser
 * has scrolled by the time a page that is read or loaded first is drawn, and
 * the router then puts the window at its top.
 */
export function scrollRestorationFor(
  routeId: string | undefined,
): ScrollRestoration {
  switch (routeId) {
    case undefined:
    case SEARCH_ROUTE:
    case USER_ROUTE:
      return "auto";
    default:
      return "manual";
  }
}

/** Whether the shell puts the window back on this page: see `useWindowPlace`. */
export function placedByShell(routeId: string | undefined): boolean {
  switch (routeId) {
    case HOME_ROUTE:
    case LIST_ROUTE:
    case BOARD_ROUTE:
    case CARD_ROUTE_ID:
      return false;
    default:
      return scrollRestorationFor(routeId) === "manual";
  }
}

const SEP = "\n";

/**
 * Keep the current history entry's `scrollRestoration` to the page on
 * screen. By the page drawn and the entry it was resolved for, never the
 * address the router is heading to: the history has already moved by then,
 * and a page that is still up would set its own value on the entry it is
 * leaving for — on Back from a card, `auto` on the collection's.
 */
export function useScrollRestoration(): void {
  const key = useRouterState({
    select: (state) =>
      [
        state.matches.at(-1)?.routeId ?? "",
        state.resolvedLocation?.state.__TSR_key ?? "",
      ].join(SEP),
  });
  useLayoutEffect(() => {
    if (!("scrollRestoration" in window.history)) return;
    const [routeId] = key.split(SEP);
    window.history.scrollRestoration = scrollRestorationFor(routeId);
  }, [key]);
}
