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
 * The page's layout width: the window less the scrollbar's gutter, which the
 * root keeps open (`trackPageScrollbarWidth`). A media query measures the
 * window with the gutter in it, and would put a card beside the collection a
 * scrollbar's width before there is room for it.
 *
 * A document with no layout reports a root 0px wide; the window is the best
 * answer it has.
 */
export function readLayoutWidth(): number {
  if (typeof document === "undefined") return 0;
  return document.documentElement.clientWidth || window.innerWidth;
}

export function subscribeLayoutWidth(onChange: () => void): () => void {
  window.addEventListener("resize", onChange);
  // The gutter opening or closing changes the width without resizing the
  // window.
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
