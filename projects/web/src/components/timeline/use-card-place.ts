import { useRouter } from "@tanstack/react-router";
import { type RefObject, useEffect, useState } from "react";
import { useReturnViewer } from "@/components/shared/return-context.tsx";
import { sampleCardPlace } from "@/lib/card-place.ts";
import { isQuestionLandingHash } from "@/lib/question-landing.ts";
import { readCardPlace, updateReturnEntry } from "@/lib/return-view-history.ts";

/** How long after the last scroll event the entry is rewritten; T-407's value. */
const SCROLL_IDLE_MS = 150;

/**
 * Keep this card's history entry saying where the reader stands in it
 * (T-1005).
 */
export function useCardPlace({
  slug,
  issueNumber,
  listRef,
}: {
  slug: string;
  issueNumber: number;
  listRef: RefObject<HTMLElement | null>;
}): void {
  const router = useRouter();
  const viewerId = useReturnViewer();
  const card = `${slug}/${issueNumber}`;
  // The address this card was drawn for. During a move the card stays up for
  // a while after the history has gone on, and what it wrote then would land
  // on the next page's entry.
  const [pathname] = useState(() => router.history.location.pathname);

  useEffect(() => {
    // `updateReturnEntry` reads the entry back for an account before writing
    // it, and with none it would drop the return snapshots kept on it.
    if (viewerId === undefined) return;
    let idle: ReturnType<typeof setTimeout> | undefined;
    const persist = () => {
      const list = listRef.current;
      if (list === null) return;
      const { location } = router.history;
      if (location.pathname !== pathname) return;
      // The question landing replaces this entry with its target in a moment.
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
}
