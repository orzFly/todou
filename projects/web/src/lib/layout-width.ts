import { useSyncExternalStore } from "react";

/**
 * The widths the shell's layout is worked out from (T-936). The card's is
 * what the card page needs to keep its details beside the timeline (the page
 * moves them into a sheet below a content width of 1024, `LG_UP` in
 * `issue-detail.tsx`) plus `<main>`'s 16px of padding either side.
 */
export const SIDEBAR_W = 240;
export const COLUMN_W = 416;
export const CARD_MIN_W = 1056;
/**
 * The widest a collection standing alone or a card beside one is drawn
 * (T-962), padding included: as wide as a card opened on its own
 * (`max-w-6xl`).
 */
export const CONTENT_MAX_W = 1152;

/**
 * The page's layout width: the window less the scrollbar's gutter, which the
 * root keeps open on every page (`trackPageScrollbarWidth`), and less the
 * window frame's sides (T-974), which the page is drawn inside. A media query
 * measures the window with the gutter in it, and would put a card beside the
 * collection a gutter's width before there is room for it. So would the
 * root's `clientWidth`: Chromium counts a gutter with no scrollbar in it as
 * page. The root's own box is what the page is laid out in.
 *
 * While a dialog or a menu holds the page still, the gutter is handed back
 * and the root widens by it; the width it had stands, as the gutter's
 * measure does, so that opening a dialog never moves the page under it.
 *
 * A document with no layout reports a root 0px wide; the window is the best
 * answer it has.
 */
export function readLayoutWidth(): number {
  if (typeof document === "undefined") return 0;
  const root = document.documentElement;
  const locked = document.body?.hasAttribute("data-scroll-locked") ?? false;
  const box = root.getBoundingClientRect().width;
  const sides = frameSides(frameOf(document));
  if (!locked && box > 0) return box - sides;
  const gutter =
    Number.parseFloat(
      getComputedStyle(root).getPropertyValue("--page-scrollbar-width"),
    ) || 0;
  return window.innerWidth - gutter - sides;
}

/** The shell's window frame, orz's `Pane purpose="viewport"`; none on a chromeless page. */
function frameOf(document: Document): Element | null {
  return document.querySelector('[data-slot="pane"][data-purpose="viewport"]');
}

/** What the frame's sides take from the page: its own padding, as orz pads it per style. */
function frameSides(frame: Element | null): number {
  if (frame === null) return 0;
  const style = getComputedStyle(frame);
  return (
    (Number.parseFloat(style.paddingLeft) || 0) +
    (Number.parseFloat(style.paddingRight) || 0)
  );
}

export function subscribeLayoutWidth(onChange: () => void): () => void {
  window.addEventListener("resize", onChange);
  // The gutter opening or closing changes the root's width without
  // resizing the window. A style that draws the frame's sides another width
  // changes neither, only the frame's own content box.
  const observer =
    typeof ResizeObserver === "undefined"
      ? undefined
      : new ResizeObserver(onChange);
  observer?.observe(document.documentElement);
  const frame = frameOf(document);
  if (frame !== null) observer?.observe(frame);
  return () => {
    window.removeEventListener("resize", onChange);
    observer?.disconnect();
  };
}

export function useLayoutWidth(): number {
  return useSyncExternalStore(subscribeLayoutWidth, readLayoutWidth, () => 0);
}
