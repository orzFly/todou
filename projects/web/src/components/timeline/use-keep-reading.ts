import { usableViewport } from "@orz/ui/hooks/scroll-insets";
import { type RefObject, useEffect, useRef, useState } from "react";

const INPUTS = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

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

/**
 * Keep what the reader is looking at in place while the timeline fills in
 * above it (T-602).
 *
 * The timeline's own scroll anchoring is off (see `Timeline`), and a fill
 * grows the list above the reader twice over: once as the filled units replace
 * their placeholders, and again moments later as their code blocks swap their
 * plain text for the highlighted view. Until the reader's first input the page's
 * hold owns the viewport, so this only starts then; it ends at the first input
 * after the fill completes, the late resizes having had their chance.
 *
 * The anchor is picked at the input as well as on scroll: a click or a key
 * lets the hold go without scrolling, and the fill would otherwise grow the
 * page under a reader nothing is keeping in place (T-977).
 */
export function useKeepReading(
  listRef: RefObject<HTMLElement | null>,
  filling: boolean,
): void {
  const [active, setActive] = useState(false);
  const started = useRef(false);
  if (filling && !started.current) {
    started.current = true;
    setActive(true);
  }
  const fillingRef = useRef(filling);
  fillingRef.current = filling;

  useEffect(() => {
    const list = listRef.current;
    if (!active || !list || typeof ResizeObserver === "undefined") return;
    let touched = false;
    let anchor: ReadingAnchor | null = null;
    const pick = () => {
      if (!touched) return;
      anchor = readingAnchor(list);
    };
    const onInput = () => {
      if (!fillingRef.current && touched) {
        setActive(false);
        return;
      }
      touched = true;
      pick();
    };
    const observer = new ResizeObserver(() => restoreAnchor(anchor));
    observer.observe(list);
    const controller = new AbortController();
    for (const type of INPUTS) {
      window.addEventListener(type, onInput, {
        capture: true,
        passive: true,
        signal: controller.signal,
      });
    }
    window.addEventListener("scroll", pick, {
      passive: true,
      signal: controller.signal,
    });
    return () => {
      observer.disconnect();
      controller.abort();
    };
  }, [active, listRef]);
}
