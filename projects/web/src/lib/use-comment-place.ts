import { usableViewport } from "@orz/ui/hooks/scroll-insets";
import { VIEWPORT_CHROME_EVENT } from "@orz/ui/hooks/viewport-chrome";
import { isTouchWebKit } from "@orz/ui/lib/platform";
import { type RefObject, useCallback, useLayoutEffect, useRef } from "react";
import { smoothly } from "@/lib/smoothly.ts";

/** Where something is now, from the window's top; null once it is drawn nowhere. */
export type Whereabouts = () => { top: number; bottom: number } | null;

/** What is commented on, and how much of it was in sight, from its own top. */
type Passage = { where: Whereabouts; from: number; to: number };

/** Between the passage, as it is brought out, and the box under it. */
const APART = 8;

/** How long after a wheel or a finger the page may still be gliding. */
const GLIDE_MS = 600;

/**
 * How long a keyboard on its way, or the page under it, has to have stood
 * still. An iPhone says that one is there up to 220ms after the focus, and once
 * more 170ms later, and undoes a scroll the page makes meanwhile.
 */
const STILL_MS = 300;

/** What of it no bar covers, nor a keyboard; null for none. */
function inSight(where: Whereabouts): Passage | null {
  const at = where();
  if (at === null) return null;
  const { top, height } = usableViewport();
  const from = Math.max(top, at.top) - at.top;
  const to = Math.min(top + height, at.bottom) - at.top;
  return to > from ? { where, from, to } : null;
}

/**
 * The page's place while a comment is written in a box over its foot. What of
 * the passage was in sight stays in sight over the box, and over the keyboard
 * that comes up with it on a phone. Once the box is gone the page is back where
 * it was, whoever moved it, unless that was the reader (T-1236).
 *
 * Tell the answer where the passage is before the box opens, or is aimed at
 * another one.
 */
export function useCommentPlace(
  open: boolean,
  host: RefObject<HTMLElement | null>,
): (where: Whereabouts) => void {
  const passage = useRef<Passage | null>(null);
  /** Where the page was as the box opened, until the reader moves it. */
  const before = useRef<number | null>(null);
  /** When the reader last did what may scroll the page. */
  const byHand = useRef(Number.NEGATIVE_INFINITY);
  const isOpen = useRef(open);

  useLayoutEffect(() => {
    // Not for one that was open as the page was drawn, which has still to be
    // put where the reader left it.
    if (open && !isOpen.current) before.current = window.scrollY;
    isOpen.current = open;
    if (!open) {
      const y = before.current;
      before.current = null;
      passage.current = null;
      if (y !== null && y !== window.scrollY)
        window.scrollTo({ top: y, behavior: "instant" });
      return;
    }
    const settle = () => {
      const at = passage.current?.where() ?? null;
      if (passage.current === null || at === null) return;
      const { from, to } = passage.current;
      const { top, height } = usableViewport();
      // Held sideways, a phone has nothing left over the box.
      if (height <= 0) return;
      const over = at.top + from - top;
      const under = at.top + to - (top + height);
      // One that no longer fits is read from its top.
      const by =
        over < 0 ? over : under > 0 ? Math.min(under + APART, over) : 0;
      if (Math.abs(by) < 1) return;
      byHand.current = Number.NEGATIVE_INFINITY;
      window.scrollBy({ top: by, behavior: smoothly() });
    };
    let still = 0;
    const settleSoon = () => {
      window.clearTimeout(still);
      still = window.setTimeout(settle, STILL_MS);
    };
    byHand.current = Number.NEGATIVE_INFINITY;
    if (isTouchWebKit()) settleSoon();
    else settle();
    const controller = new AbortController();
    const options = {
      capture: true,
      passive: true,
      signal: controller.signal,
    };
    const hand = () => {
      byHand.current = performance.now();
    };
    // In the box, a press and a key are for the box.
    const outside = ({ target }: Event) => {
      if (!host.current?.contains(target as Node)) hand();
    };
    window.addEventListener("wheel", hand, options);
    window.addEventListener("touchmove", hand, options);
    window.addEventListener("pointerdown", outside, options);
    window.addEventListener("keydown", outside, options);
    window.addEventListener(
      "scroll",
      ({ target }) => {
        if (target !== document) return;
        if (performance.now() - byHand.current > GLIDE_MS) return;
        hand();
        before.current = null;
        passage.current = null;
      },
      options,
    );
    // The keyboard is up some time after the box, and may come and go.
    window.addEventListener(VIEWPORT_CHROME_EVENT, settleSoon, options);
    return () => {
      window.clearTimeout(still);
      controller.abort();
    };
  }, [open, host]);

  return useCallback((where) => {
    passage.current = inSight(where);
  }, []);
}
