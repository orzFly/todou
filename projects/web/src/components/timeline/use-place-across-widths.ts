import { isHoldingTarget, usableViewport } from "@orz/ui/hooks/scroll-insets";
import { type RefObject, useEffect } from "react";

/**
 * What the reader does first, after which no hold of the page's has it, and
 * without which a scroll is not theirs just after the page got another width.
 */
const INPUTS = [
  "wheel",
  "touchstart",
  "touchmove",
  "pointerdown",
  "keydown",
] as const;

/**
 * For how long after the last change of the window a scroll that nobody made is
 * the browser's. 0.4 s after an iPhone Duo was folded shut, with nothing else
 * changing, Safari put the page half as far down as it was.
 */
const SETTLING_MS = 1000;

/**
 * A box at the reading line, and where the line is in it: how far over its top,
 * how much of its height is over the line, or, in the room under all that is in
 * it, which is as high at any width, how far over its bottom.
 */
type Part = { el: Element } & (
  | { under: number }
  | { over: number }
  | { left: number }
);

/** The boxes the reading line runs through or stands on, a unit's first. */
export type ReadingPlace = Part[];

/** Whether it has words of its own, and so is folded into lines as one. */
const isText = (el: Element) =>
  [...el.childNodes].some(
    (node) => node.nodeType === Node.TEXT_NODE && node.nodeValue?.trim(),
  );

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
    const { top, height, bottom } = el.getBoundingClientRect();
    if (top >= line) {
      place.push({ el, under: top - line });
      break;
    }
    const inner: Element | null = isText(el)
      ? null
      : firstBelow(el.firstElementChild, line);
    const isFoot = inner === null && !isText(el) && el.childElementCount > 0;
    place.push(
      isFoot
        ? { el, left: bottom - line }
        : { el, over: (line - top) / height },
    );
    el = inner;
  }
  return place;
}

/** How far the window has to go for the reader to be at `place` again. */
export function wayBack(place: ReadingPlace): number {
  const { top: line } = usableViewport();
  for (const part of place.toReversed()) {
    // Drawn anew for the other width, or not drawn in it.
    if (!part.el.isConnected) continue;
    const { top, height, bottom } = part.el.getBoundingClientRect();
    if (height === 0) continue;
    if ("under" in part) return top - line - part.under;
    if ("left" in part) return bottom - line - part.left;
    return top + part.over * height - line;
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
 * they stay at the end. A scroll of the browser's own while the window settles
 * is not one of theirs, and is taken back.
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
    /** Until when a scroll without an input before it is not the reader's. */
    let settling = 0;
    let touched = false;
    let frame = 0;
    const isPut = () => put !== null && Math.abs(window.scrollY - put) < 1;
    const pick = () => {
      frame = 0;
      // Another width is here, and the observer has yet to be told.
      if (!touched || list.getBoundingClientRect().width !== width) return;
      if (isPut()) return;
      put = null;
      place = readingPlace(list, place?.[0]?.el);
      end = atEnd();
    };
    const goBack = (to: ReadingPlace) => {
      if (end) {
        const root = document.documentElement;
        window.scrollTo(0, root.scrollHeight - root.clientHeight);
      } else {
        const by = wayBack(to);
        // Less than a scroll step only shakes the page (T-690).
        if (Math.abs(by) >= 1) window.scrollBy(0, by);
      }
      put = window.scrollY;
    };
    const observer = new ResizeObserver(() => {
      const now = list.getBoundingClientRect().width;
      // Not drawn at all, under a page that lies over the card.
      if (now === 0 || now === width) return;
      width = now;
      if (place === null || isHoldingTarget()) return;
      settling = performance.now() + SETTLING_MS;
      goBack(place);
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
          settling = 0;
          if (touched) return;
          touched = true;
          later();
        },
        { capture: true, passive: true, signal: controller.signal },
      );
    }
    window.addEventListener(
      "resize",
      () => {
        // Its height goes on changing after its width is there.
        const now = performance.now();
        if (now < settling) settling = now + SETTLING_MS;
      },
      { signal: controller.signal },
    );
    window.addEventListener(
      "scroll",
      () => {
        if (performance.now() >= settling || place === null) later();
        else if (!isPut() && !isHoldingTarget()) goBack(place);
      },
      { passive: true, signal: controller.signal },
    );
    return () => {
      if (frame !== 0) cancelAnimationFrame(frame);
      observer.disconnect();
      controller.abort();
    };
  }, [listRef, drawn, atEnd]);
}
