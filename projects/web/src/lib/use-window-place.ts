import { useRouter } from "@tanstack/react-router";
import { useLayoutEffect, useRef } from "react";
import {
  readWindowPlace,
  updateReturnEntry,
} from "@/lib/return-view-history.ts";
import { placedByShell } from "@/lib/scroll-restoration.ts";
import { holdWindow } from "@/lib/window-hold.ts";

/** How long after the last scroll event the entry is rewritten; T-407's value. */
const SCROLL_IDLE_MS = 150;

/**
 * Keep the history entry of a page that is neither a collection nor a card
 * saying how far down it is scrolled, and put the window back there when the
 * reader returns to the entry or reloads it (T-1139).
 *
 * Not from the moment the entry is stepped onto: the page left stays up until
 * the one returned to is drawn. The router says when that is, just after it
 * has put the window at the top, and before anything is painted.
 */
export function useWindowPlace(viewerId: number | undefined): void {
  const router = useRouter();
  const viewer = useRef(viewerId);
  viewer.current = viewerId;
  useLayoutEffect(() => {
    /** The entry was stepped onto or reloaded, and its page is not drawn yet. */
    let arriving = true;
    let stop: (() => void) | null = null;
    const letGo = () => {
      stop?.();
      stop = null;
    };
    /** The page drawn is the entry's own, and this hook's to put back. */
    const shown = (): boolean => {
      const { resolvedLocation, matches } = router.state;
      const { location } = router.history;
      return (
        resolvedLocation?.state.__TSR_index === location.state.__TSR_index &&
        resolvedLocation?.pathname === location.pathname &&
        placedByShell(matches.at(-1)?.routeId)
      );
    };
    const land = () => {
      if (!arriving || !shown()) return;
      arriving = false;
      letGo();
      const place = readWindowPlace(router);
      if (place === null) return;
      stop = holdWindow(router, {
        put: () => window.scrollTo(0, place.y),
        stands: () => readWindowPlace(router) !== null,
        letGo: () => {
          stop = null;
        },
      });
    };
    land();
    const stopRendered = router.subscribe("onRendered", land);
    const stopEntry = router.history.subscribe(({ action }) => {
      if (action.type !== "REPLACE") arriving = action.type !== "PUSH";
    });

    let idle: ReturnType<typeof setTimeout> | undefined;
    const persist = () => {
      // `updateReturnEntry` reads the entry back for an account before writing
      // it, and with none it would drop the return snapshots kept on it.
      if (viewer.current === undefined) return;
      // Being put back, the entry says it already, and what the window shows
      // is the page still arriving.
      if (arriving || stop !== null || !shown()) return;
      const place = {
        path: router.history.location.pathname,
        y: Math.max(0, Math.round(window.scrollY)),
      };
      // Every write makes the router load the current match again.
      if ((readWindowPlace(router)?.y ?? 0) === place.y) return;
      updateReturnEntry(router, viewer.current, (previous) => ({
        ...previous,
        windowPlace: place,
      }));
    };
    const onScroll = () => {
      if (idle !== undefined) clearTimeout(idle);
      idle = setTimeout(persist, SCROLL_IDLE_MS);
    };
    const controller = new AbortController();
    window.addEventListener("scroll", onScroll, {
      passive: true,
      signal: controller.signal,
    });
    // A click leaves after the press, and a mouse's back button presses too.
    window.addEventListener("pointerdown", persist, {
      capture: true,
      passive: true,
      signal: controller.signal,
    });
    window.addEventListener("pagehide", persist, { signal: controller.signal });
    return () => {
      if (idle !== undefined) clearTimeout(idle);
      controller.abort();
      stopRendered();
      stopEntry();
      letGo();
    };
  }, [router]);
}
