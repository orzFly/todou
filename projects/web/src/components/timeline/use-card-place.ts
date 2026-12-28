import { type HistoryLocation, useRouter } from "@tanstack/react-router";
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useReturnViewer } from "@/components/shared/return-context.tsx";
import {
  type CardPlace,
  placeCard,
  sampleCardPlace,
} from "@/lib/card-place.ts";
import { isQuestionLandingHash } from "@/lib/question-landing.ts";
import { readCardPlace, updateReturnEntry } from "@/lib/return-view-history.ts";
import { isViewerStep } from "@/lib/viewer-history.ts";
import { holdWindow } from "@/lib/window-hold.ts";

/** How long after the last scroll event the entry is rewritten; T-407's value. */
const SCROLL_IDLE_MS = 150;

export type CardPlacing = {
  /** The place the entry carries, until the card is first drawn at it. */
  arrived: CardPlace | null;
  /** The place being put back and held right now. */
  placing: CardPlace | null;
  /**
   * A `#comment-`/`#event-` anchor on the entry is to stand aside: the reader
   * followed it here once, read on, and left from somewhere else.
   */
  yieldAnchor: boolean;
  /** Put `place` back and hold it there until the reader's first input. */
  start: (place: CardPlace) => void;
};

/**
 * Keep this card's history entry saying where the reader stands in it, and
 * put them back there when they return to the entry (T-1005).
 */
export function useCardPlace({
  slug,
  issueNumber,
  listRef,
  onPlace,
}: {
  slug: string;
  issueNumber: number;
  listRef: RefObject<HTMLElement | null>;
  /** Called as each place is first put back. */
  onPlace?: (place: CardPlace) => void;
}): CardPlacing {
  const router = useRouter();
  const viewerId = useReturnViewer();
  const card = `${slug}/${issueNumber}`;
  // The address this card was drawn for. During a move the card stays up for
  // a while after the history has gone on, and what it wrote then would land
  // on the next page's entry.
  const [pathname] = useState(() => router.history.location.pathname);
  const placeHere = useCallback((): CardPlace | null => {
    // The question landing owns this entry, and replaces it in a moment.
    if (isQuestionLandingHash(router.history.location.hash)) return null;
    const place = readCardPlace(router);
    return place?.card === card ? place : null;
  }, [router, card]);
  // Read while rendering: the first pass of the timeline is drawn from it.
  // Until it is put back, so the anchor stands aside from the first render
  // the timeline is drawn in, and no longer afterwards: an anchor the reader
  // follows later, inside this card, is theirs.
  const [arrived, setArrived] = useState(placeHere);
  const [placing, setPlacing] = useState<CardPlace | null>(null);
  const holding = useRef(false);
  const latestOnPlace = useRef(onPlace);
  latestOnPlace.current = onPlace;

  const start = useCallback((place: CardPlace) => {
    setArrived(null);
    // A copy, so putting back the place already held starts it over.
    setPlacing({ ...place });
  }, []);

  useEffect(() => {
    // `updateReturnEntry` reads the entry back for an account before writing
    // it, and with none it would drop the return snapshots kept on it.
    if (viewerId === undefined) return;
    let idle: ReturnType<typeof setTimeout> | undefined;
    const persist = () => {
      // The entry already says where the hold is putting the reader, and
      // what the window shows meanwhile is the page still arriving.
      if (holding.current) return;
      const list = listRef.current;
      if (list === null) return;
      const { location } = router.history;
      if (location.pathname !== pathname) return;
      if (isQuestionLandingHash(location.hash)) return;
      const place = sampleCardPlace(list, card);
      // Every write makes the router load the current match again.
      if (JSON.stringify(place) === JSON.stringify(readCardPlace(router))) {
        return;
      }
      updateReturnEntry(router, viewerId, (previous) => ({
        ...previous,
        place,
      }));
    };
    const onScroll = () => {
      if (idle !== undefined) clearTimeout(idle);
      idle = setTimeout(persist, SCROLL_IDLE_MS);
    };
    // Not on keys: sampling reads the layout, which typing would then pay for
    // on every key. A key that scrolls is heard as the scroll.
    const controller = new AbortController();
    // The page's own scroll only: a scroller inside it moves nothing here.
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
    };
  }, [router, viewerId, listRef, pathname, card]);

  // Back and Forward between two entries of this card leave it mounted: a
  // `#comment-` link inside it adds one. So does an address of the card opened
  // from outside the page, on an entry that says nothing of a place.
  useEffect(() => {
    const { history } = router;
    let previous = history.location;
    const at = (location: HistoryLocation) => ({
      pathname: location.pathname,
      search: router.options.parseSearch(location.search),
      state: location.state,
    });
    return history.subscribe(({ location, action }) => {
      const from = previous;
      previous = location;
      if (action.type === "PUSH" || action.type === "REPLACE") return;
      if (location.pathname !== pathname) return;
      // The page stands still across an attachment viewer's steps.
      if (isViewerStep(at(from), at(location))) return;
      const place = placeHere();
      // Nothing is drawn yet: the first drawing lands on what is said now.
      if (listRef.current === null) setArrived(place);
      else if (place !== null) start(place);
    });
  }, [router, pathname, placeHere, start, listRef]);

  // An effect on the place rather than a hold begun once from the landing:
  // Strict Mode cleans every effect up just after it mounts, and a hold let
  // go by that cleanup is never taken again — on a development build the card
  // then landed wherever the page's growth left it.
  useLayoutEffect(() => {
    const place = placing;
    if (place === null) return;
    holding.current = true;
    const stop = holdWindow(router, {
      put: () => {
        const list = listRef.current;
        if (list !== null) placeCard(list, place);
      },
      stands: () => placeHere() !== null,
      letGo: () => {
        holding.current = false;
        // Not a newer place started in the same batch.
        setPlacing((current) => (current === place ? null : current));
      },
    });
    latestOnPlace.current?.(place);
    return () => {
      holding.current = false;
      stop();
    };
  }, [placing, router, listRef, placeHere]);

  return {
    arrived,
    placing,
    yieldAnchor: placing !== null || arrived !== null,
    start,
  };
}
