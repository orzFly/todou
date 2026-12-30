import { isHoldingTarget, usableViewport } from "@orz/ui/hooks/scroll-insets";
import { type RefObject, useCallback, useEffect, useRef } from "react";
import { heldOf } from "@/lib/in-hand.ts";
import { isText } from "./use-place-across-widths.ts";

/** Inputs that hand the page to the reader; the set `@orz/ui`'s landing hold uses. */
const INPUTS = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
/** What does something when it is pressed. */
const CONTROL =
  "button, a[href], summary, label, [role=menuitem], [role=option]";
/** For how long after a press what changes is taken for its doing. */
const PRESS_MS = 500;
/** How long the page is left alone after it moved before it is looked at. */
const RESTING_MS = 100;
/** How much of what is in sight is remembered: a change may take some of it. */
const MANY = 24;

/** A unit of the timeline, and where it stood in the viewport. */
type ReadingAnchor = { el: Element; top: number };

/**
 * The first unit of `list` showing in the strip no overlay covers.
 *
 * None when the timeline is off screen: the reader is in the description, and
 * a unit thousands of pixels below them would drag them down with it (T-977).
 * A placeholder is gone once its unit is revealed, and a unit still behind one
 * has no height to hold on to (T-690). The head of a run lies over units, and
 * starts where the first of them does, which may be far above the reader.
 */
export function readingAnchor(list: HTMLElement): ReadingAnchor | null {
  const usable = usableViewport();
  for (const child of list.children) {
    if (child.hasAttribute("data-unfilled")) continue;
    if (child.hasAttribute("data-run-head")) continue;
    const box = child.getBoundingClientRect();
    if (box.height === 0 || box.bottom <= usable.top) continue;
    // Every later unit sits lower still.
    if (box.top >= usable.top + usable.height) return null;
    return { el: child, top: box.top };
  }
  return null;
}

/** Scroll the window so `anchor` stands where it stood when picked. */
export function restoreAnchor(anchor: ReadingAnchor | null): void {
  if (!anchor?.el.isConnected) return;
  const delta = anchor.el.getBoundingClientRect().top - anchor.top;
  if (delta !== 0) window.scrollBy(0, delta);
}

/** Something the reader sees, and where it stood in the viewport. */
type Seen = {
  el: Element;
  top: number;
  /**
   * What it says, and the entry it is in. A paragraph is known by its words:
   * where others come in before it, React hands them its element.
   */
  words?: string;
  entry?: Element | null;
};

/** Pinned to the window, or lying over the entries of a run. */
const isPinned = (el: Element) =>
  el.hasAttribute("data-run-head") ||
  /sticky|fixed/.test(getComputedStyle(el).position);

/** The words of `page` in the strip no overlay covers, from the top down. */
function wordsInSight(page: Element): Seen[] {
  const { top, height } = usableViewport();
  const seen: Seen[] = [];
  const look = (parent: Element) => {
    for (const el of parent.children) {
      if (seen.length === MANY) return;
      const box = el.getBoundingClientRect();
      if (box.height === 0 || box.bottom <= top || box.top >= top + height)
        continue;
      // A placeholder is gone once its unit is revealed (T-690).
      if (el.hasAttribute("data-unfilled") || isPinned(el)) continue;
      if (!isText(el) && el.childElementCount > 0) look(el);
      // One for a line: a code block has dozens of words in each.
      else if (box.top !== seen.at(-1)?.top)
        seen.push({
          el,
          top: box.top,
          words: el.textContent ?? "",
          entry: el.closest("[data-unit], .todou-issue-description"),
        });
    }
  };
  look(page);
  return seen;
}

/** Where it stands now; null for what is gone, or cannot be told from others. */
function topOf({ el, words, entry }: Seen): number | null {
  let now: Element | undefined = el;
  if (words !== undefined && !(el.isConnected && el.textContent === words)) {
    const same = [...(entry?.querySelectorAll(el.localName) ?? [])].filter(
      (other) => other.textContent === words,
    );
    now = same.length === 1 ? same[0] : undefined;
  }
  if (!now?.isConnected) return null;
  const { top, height } = now.getBoundingClientRect();
  return height === 0 ? null : top;
}

/** How far the first of `seen` that is still there has moved. */
function movedBy(seen: Seen[]): number | null {
  for (const one of seen) {
    const top = topOf(one);
    if (top !== null) return top - one.top;
  }
  return null;
}

/** Whether it is where it was, but for less than a scroll step (T-690). */
function isStill(seen: Seen[] | null): boolean {
  const by = seen && movedBy(seen);
  return by !== null && Math.abs(by) < 1;
}

/**
 * Keeps the reader's place as the card changes its height under them (T-1312):
 * somebody edits, hides or deletes a comment further up, a picture or a
 * highlight comes late, the timeline fills in (T-602).
 *
 * Where the browser anchors the page itself, that is nearly all done by the
 * time this looks, and nothing is left to do. Safari does so from 27.0 on, and
 * before it all of this is done here. What no browser knows:
 *
 * - The paragraph that is read, once the comment it is in was edited: it may
 *   stand in another element.
 * - What the reader has in hand. That stays, and not what is at the top of the
 *   window, with something between the two changing.
 * - The end. Who is there stays there, whatever changes over the last entry.
 *
 * What the reader does to the page themselves goes by the first line alone, as
 * the browser has it: what they pressed for is to be seen, wherever that comes.
 *
 * Until their first input the page's hold has it, and again from `leave` on,
 * for one that is begun later. `take` is for a hold that was let go without an
 * input, and for a change of what is to be kept: with `seam`, what is below it
 * goes before what is above.
 */
export function useKeepReading(
  pageOf: () => Element | null,
  listRef: RefObject<HTMLElement | null>,
  drawn: boolean,
  atEnd: () => boolean,
  seam: RefObject<Element | null>,
): { take: () => void; leave: () => void } {
  const hold = useRef({ take: () => {}, leave: () => {} });
  useEffect(() => {
    const page = pageOf();
    if (!drawn || page === null || typeof ResizeObserver === "undefined") {
      return;
    }
    let isReaders = false;
    let seen: Seen[] | null = null;
    /** The window, and how large the page was, as `seen` was taken. */
    let y = 0;
    let { width, height } = page.getBoundingClientRect();
    let pressed = Number.NEGATIVE_INFINITY;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sincePress = () => performance.now() - pressed;

    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(pick, RESTING_MS);
    };
    const pick = () => {
      clearTimeout(timer);
      if (!isReaders) return;
      // Changed, and the observer has yet to be told.
      if (page.getBoundingClientRect().height !== height) keep();
      const lines = wordsInSight(page);
      const below = seam.current;
      if (below !== null) {
        const isBelow = ({ el }: Seen) =>
          below.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING;
        // From the bottom: the one next to the seam is drawn another way where
        // the two sides come to be one run.
        seen = [...lines.filter(isBelow).reverse(), ...lines];
      } else if (sincePress() < PRESS_MS) {
        seen = lines.slice(0, 1);
        timer = setTimeout(pick, PRESS_MS - sincePress());
      } else {
        const last = atEnd() ? listRef.current?.lastElementChild : null;
        seen = [...heldOf(page), ...(last ? [last] : [])]
          .map((el) => ({ el, top: el.getBoundingClientRect().top }))
          // Of one that begins further up, the line that is read goes first.
          .filter(({ el, top }) => el !== last || top >= usableViewport().top);
        seen.push(...lines);
      }
      y = window.scrollY;
    };
    const keep = () => {
      const now = page.getBoundingClientRect();
      const isWider = now.width !== width;
      ({ width, height } = now);
      // Another width is for `usePlaceAcrossWidths`, and under a page that lies
      // over the card the window is that page's.
      if (isWider || isHoldingTarget() || page.closest("[inert]") !== null) {
        seen = null;
        return;
      }
      if (seen === null) return;
      const by = movedBy(seen);
      if (by !== null && !isStill(seen)) {
        // It is where it was in the card, so the window was scrolled for them:
        // to the line they write, as a phone's keyboard comes over it.
        if (Math.abs(by + window.scrollY - y) < 1) {
          seen = null;
          return;
        }
        window.scrollTo(0, Math.round(window.scrollY + by));
      }
      y = window.scrollY;
    };

    const observer = new ResizeObserver(() => {
      keep();
      later();
    });
    observer.observe(page);
    const controller = new AbortController();
    const options = {
      capture: true,
      passive: true,
      signal: controller.signal,
    };
    for (const type of INPUTS) {
      window.addEventListener(
        type,
        () => {
          if (isReaders) return;
          isReaders = true;
          pick();
        },
        options,
      );
    }
    window.addEventListener(
      "click",
      ({ target }) => {
        if (!(target instanceof Element) || !target.closest(CONTROL)) return;
        pressed = performance.now();
        pick();
      },
      options,
    );
    document.addEventListener("focusin", later, options);
    document.addEventListener("selectionchange", later, options);
    window.addEventListener(
      "scroll",
      () => {
        // The browser scrolls too, to anchor the page or for one that got
        // shorter than that. It tells of that before the observer hears of the
        // change, and then this has yet to do its part.
        const isTheirs =
          page.getBoundingClientRect().height === height && !isStill(seen);
        if (isTheirs) seen = null;
        later();
      },
      // Not what a scroller within the page tells.
      { passive: true, signal: controller.signal },
    );
    hold.current = {
      take: () => {
        isReaders = true;
        pressed = Number.NEGATIVE_INFINITY;
        pick();
      },
      leave: () => {
        isReaders = false;
        seen = null;
      },
    };
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      controller.abort();
      hold.current = { take: () => {}, leave: () => {} };
    };
  }, [pageOf, listRef, drawn, atEnd, seam]);
  return {
    take: useCallback(() => hold.current.take(), []),
    leave: useCallback(() => hold.current.leave(), []),
  };
}
