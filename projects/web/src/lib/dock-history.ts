import { useMediaQuery } from "@orz/ui/hooks/use-media-query";
import {
  type AnyRouter,
  type HistoryState,
  type RouterHistory,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import { useLayoutEffect, useMemo } from "react";
import { LG_UP } from "@/lib/breakpoints.ts";

/**
 * Whether a screen is drawn beside the home page's dock (T-904): the inbox
 * and the left column stay put while a card or its spec fills the rest.
 *
 * Home always is. A card or a spec is when it was reached from a screen that
 * was, by a navigation inside the app; reached any other way (an address
 * typed, a link from outside, a new tab) it is the card page as it always
 * was. That is a fact about one history entry rather than about an address,
 * so it is kept in the entry's state, as T-407 keeps its return snapshot
 * (`return-view-history.ts`): Back, Forward and reload then find each entry
 * as the reader left it.
 */

/** The one key this feature owns in an entry's state. */
export const DOCK_KEY = "todouDock";

/** Home's route id. */
export const HOME_ROUTE = "/authed/";
const CARD_ROUTES: ReadonlySet<string> = new Set([
  "/authed/projects/$slug/issues/$number",
  "/authed/projects/$slug/issues/$number/spec",
]);

/** The routes that can be drawn beside the dock: home, a card and its spec. */
export function isDockRoute(routeId: string | undefined): boolean {
  return (
    routeId !== undefined &&
    (routeId === HOME_ROUTE || CARD_ROUTES.has(routeId))
  );
}

function tagged(state: unknown): boolean {
  return (
    typeof state === "object" &&
    state !== null &&
    (state as Record<string, unknown>)[DOCK_KEY] === true
  );
}

/** Whether the entry holding `routeId` with `state` is drawn beside the dock. */
function entryDocked(routeId: string | undefined, state: unknown): boolean {
  if (routeId === HOME_ROUTE) return true;
  return routeId !== undefined && CARD_ROUTES.has(routeId) && tagged(state);
}

function routeOf(router: AnyRouter, pathname: string): string | undefined {
  return router.getMatchedRoutes(pathname)[2]?.id;
}

/**
 * Keep every entry's mark true to how it was reached. Returns the
 * unsubscribe.
 *
 * The mark is written while the history is still announcing the navigation,
 * before the router has read the new entry, so the first render of a card
 * opened from the inbox already finds it. Written any later, that render
 * would draw the card without the dock and take the inbox down with it, and
 * the inbox would come back at the top of its list.
 *
 * A browser that will not take the write (a full quota, a hardened
 * environment) is left with the one screen that needs no mark: home.
 */
export function watchDockHistory(router: AnyRouter): () => void {
  const history: RouterHistory = router.history;
  let current = entryDocked(
    routeOf(router, history.location.pathname),
    history.location.state,
  );
  return history.subscribe(({ location, action }) => {
    const routeId = routeOf(router, location.pathname);
    if (action.type !== "PUSH" && action.type !== "REPLACE") {
      // Back, Forward and Go land on an entry that was marked when it was
      // made, and say nothing about how the reader got to it this time.
      current = entryDocked(routeId, location.state);
      return;
    }
    const card = routeId !== undefined && CARD_ROUTES.has(routeId);
    const want = card && current;
    current = routeId === HOME_ROUTE || want;
    // Off a card the mark means nothing, whatever a link copied into it.
    if (!card || want === tagged(location.state)) return;
    const { [DOCK_KEY]: _previous, ...rest } =
      location.state as unknown as Record<string, unknown>;
    const next = (want ? { ...rest, [DOCK_KEY]: true } : rest) as HistoryState;
    try {
      // Not a navigation: `ignoreBlocker`, or a reader with a draft open
      // would be asked to leave it once for the move and again for the mark.
      history.replace(location.href, next, { ignoreBlocker: true });
      // Now rather than in the history's own microtask, so a browser that
      // refuses the write refuses it where this `catch` can hear.
      history.flush();
    } catch {
      current = false;
    }
  });
}

/**
 * Whether the screen the router is drawing is drawn beside the dock, before
 * asking whether the window has room for one.
 *
 * Read off the matches on screen, not the address the router is heading to:
 * while a page still waits on its data the previous one stays up, and it
 * keeps the dock it had until the next one takes over. The entry those
 * matches belong to is the address the router is at once its path is theirs,
 * and the last one it settled on before that.
 */
export function useDockEntry(): boolean {
  return useRouterState({
    select: (state) => {
      const deepest = state.matches.at(-1);
      if (deepest === undefined) return false;
      if (deepest.routeId === HOME_ROUTE) return true;
      if (!CARD_ROUTES.has(deepest.routeId)) return false;
      const location =
        trimSlash(deepest.pathname) === trimSlash(state.location.pathname)
          ? state.location
          : (state.resolvedLocation ?? state.location);
      return entryDocked(deepest.routeId, location.state);
    },
  });
}

/**
 * The card on screen beside the dock, whether as itself or as its spec: the
 * inbox marks its row. `null` on home.
 */
export function useDockCard(): { slug: string; number: number } | null {
  // A string, so the selection compares by value and a render of the router
  // that leaves the card where it is re-renders nothing here.
  const key = useRouterState({
    select: (state) => {
      const deepest = state.matches.at(-1);
      if (deepest === undefined || !CARD_ROUTES.has(deepest.routeId)) {
        return null;
      }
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

const trimSlash = (path: string) =>
  path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;

/**
 * The shell's one question: draw the dock? Mounted once, in the shell, which
 * is also what keeps the entries marked for as long as anyone is signed in.
 * A window narrower than `lg` has no room for it whatever the entry says,
 * and gets it back, at the same address, when it widens again.
 */
export function useDocked(): boolean {
  const router = useRouter();
  useLayoutEffect(() => watchDockHistory(router), [router]);
  const entry = useDockEntry();
  const wide = useMediaQuery(LG_UP);
  return entry && wide;
}
