import { isHoldingTarget, usableViewport } from "@orz/ui/hooks/scroll-insets";
import { type RefObject, useEffect } from "react";

/** What the reader does first, after which no hold of the page's has it. */
const INPUTS = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

/** A box at the reading line, and where the line runs through it. */
type Part = {
  el: Element;
  /** How far under the line it begins, or null where the line runs through it. */
  under: number | null;
  /** How much of its height is over the line then. */
  over: number;
};

/** The boxes the reading line runs through or stands on, a unit's first. */
export type ReadingPlace = Part[];

const partAt = (el: Element, line: number): Part => {
  const { top, height } = el.getBoundingClientRect();
  return top >= line
    ? { el, under: top - line, over: 0 }
    : { el, under: null, over: (line - top) / height };
};

/** The first of `from` and those after it that ends below `line`. */
function firstBelow(from: Element | null, line: number): Element | null {
  for (let el = from; el !== null; el = el.nextElementSibling) {
    // The head of a run lies over the units it is of.
    if (el.hasAttribute("data-run-head")) continue;
    const { height, bottom } = el.getBoundingClientRect();
    if (height > 0 && bottom > line) return el;
  }
  return null;
}

/**
 * Where the reader is in `list`: the unit at the top of what they see of it,
 * and in it the paragraph, for a long comment is folded into other lines as it
 * gets wider or narrower. Null while the list begins further down than they
 * see, or has ended.
 *
 * `near` is a unit to look from: a timeline may have hundreds, and this is
 * asked for with every frame of a scroll.
 */
export function readingPlace(
  list: Element,
  near: Element | null = null,
): ReadingPlace | null {
  const { top: line, height } = usableViewport();
  let from = near?.parentElement === list ? near : list.firstElementChild;
  while (from?.previousElementSibling) {
    if (from.getBoundingClientRect().top < line) break;
    from = from.previousElementSibling;
  }
  let el = firstBelow(from, line);
  if (el === null || el.getBoundingClientRect().top >= line + height) {
    return null;
  }
  const place: ReadingPlace = [];
  while (el !== null) {
    const part = partAt(el, line);
    place.push(part);
    // What begins under the line is all there is to say.
    el = part.under === null ? firstBelow(el.firstElementChild, line) : null;
  }
  return place;
}

/** How far the window has to go for the reader to be at `place` again. */
export function wayBack(place: ReadingPlace): number {
  const { top: line } = usableViewport();
  for (const { el, under, over } of place.toReversed()) {
    // Drawn anew for the other width, or not drawn in it.
    if (!el.isConnected) continue;
    const { top, height } = el.getBoundingClientRect();
    if (height === 0) continue;
    return under === null ? top + over * height - line : top - line - under;
  }
  return 0;
}

/**
 * Keeps the reader on what they are reading while the timeline gets another
 * width (T-1243): a phone that folds open, a window pulled wider. Every comment
 * takes another number of lines then, and those over the reader moved them on
 * by a dozen of them. The browser would see to it, but the timeline has told it
 * not to (see `Timeline`).
 *
 * The place is the one the reader scrolled to, through as many widths as there
 * are until they scroll again, so the way back ends where it began. At the end
 * they stay at the end.
 *
 * `drawn`: the list is there, and not what stands in for it.
 */
export function usePlaceAcrossWidths(
  listRef: RefObject<HTMLElement | null>,
  drawn: boolean,
  atEnd: () => boolean,
): void {
  useEffect(() => {
    const list = listRef.current;
    if (!drawn || list === null || typeof ResizeObserver === "undefined") {
      return;
    }
    let place: ReadingPlace | null = null;
    let end = false;
    let width = list.getBoundingClientRect().width;
    /** Where the last way back left the window: its scroll is not the reader's. */
    let put: number | null = null;
    let touched = false;
    let frame = 0;
    const pick = () => {
      frame = 0;
      // Another width is here, and the observer has yet to be told.
      if (!touched || list.getBoundingClientRect().width !== width) return;
      if (put !== null && Math.abs(window.scrollY - put) < 1) return;
      put = null;
      place = readingPlace(list, place?.[0]?.el);
      end = atEnd();
    };
    const observer = new ResizeObserver(() => {
      const now = list.getBoundingClientRect().width;
      // Not drawn at all, under a page that lies over the card.
      if (now === 0 || now === width) return;
      width = now;
      if (place === null || isHoldingTarget()) return;
      if (end) {
        const root = document.documentElement;
        window.scrollTo(0, root.scrollHeight - root.clientHeight);
      } else {
        const by = wayBack(place);
        // Less than a scroll step only shakes the page (T-690).
        if (Math.abs(by) >= 1) window.scrollBy(0, by);
      }
      put = window.scrollY;
    });
    observer.observe(list);
    const controller = new AbortController();
    const later = () => {
      if (frame === 0) frame = requestAnimationFrame(pick);
    };
    for (const type of INPUTS) {
      window.addEventListener(
        type,
        () => {
          if (touched) return;
          touched = true;
          later();
        },
        { capture: true, passive: true, signal: controller.signal },
      );
    }
    window.addEventListener("scroll", later, {
      passive: true,
      signal: controller.signal,
    });
    return () => {
      if (frame !== 0) cancelAnimationFrame(frame);
      observer.disconnect();
      controller.abort();
    };
  }, [listRef, drawn, atEnd]);
}
