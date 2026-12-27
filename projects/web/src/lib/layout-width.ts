import { useSyncExternalStore } from "react";

/**
 * The widths the shell's layout is worked out from (T-936). The card's is
 * what the card page needs to keep its details beside the timeline (the page
 * moves them into a sheet below a content width of 1024, `LG_UP` in
 * `issue-detail.tsx`) plus `<main>`'s 16px of padding either side. The
 * sidebar's is the look's (`skin-shell.ts`).
 *
 * The column holds most of the 36px between its rows and the card (T-1112):
 * the open row points into them, and the column's scrollbar comes up past the
 * point. `<main>` beside it pads the card the rest, less than 16px.
 */
export const COLUMN_W = 424;
export const CARD_MIN_W = 1056;

/**
 * The page's layout width: the window less the scrollbar's gutter, which the
 * root keeps open on every page (`trackPageScrollbarWidth`). A media query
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
  if (!locked && box > 0) return box;
  const gutter =
    Number.parseFloat(
      getComputedStyle(root).getPropertyValue("--page-scrollbar-width"),
    ) || 0;
  return window.innerWidth - gutter;
}

export function subscribeLayoutWidth(onChange: () => void): () => void {
  window.addEventListener("resize", onChange);
  // The gutter opening or closing changes the root's width without
  // resizing the window.
  const observer =
    typeof ResizeObserver === "undefined"
      ? undefined
      : new ResizeObserver(onChange);
  observer?.observe(document.documentElement);
  return () => {
    window.removeEventListener("resize", onChange);
    observer?.disconnect();
  };
}

export function useLayoutWidth(): number {
  return useSyncExternalStore(subscribeLayoutWidth, readLayoutWidth, () => 0);
}
