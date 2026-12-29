import { isTouchWebKit } from "@orz/ui/lib/platform";
import type { RefObject } from "react";

/**
 * What a popover hangs from, where that is pinned over the page and the page is
 * scrolled by a script while an iPhone's keyboard is up. For the next 25ms Safari
 * says of all that is pinned that it is off by as far as the page has gone, the
 * scroll's own event comes in the middle of that, and none after it: a popover
 * put in place upon that event was as far out of the window, and stayed there.
 * `pageTop` is as late, and `scrollY` is not, so they say how far off it is
 * (measured on iOS 26.4 and 27.3, T-1297). To go once orz does this for each of
 * its popovers (UI-780).
 */
export const pinnedAnchor = (anchor: RefObject<Element | null>) => ({
  /** What has the popover follow it as it moves or is drawn at another size. */
  get contextElement() {
    return anchor.current ?? undefined;
  },
  getBoundingClientRect(): DOMRect {
    const el = anchor.current;
    if (el === null) return new DOMRect();
    const { x, y, width, height } = el.getBoundingClientRect();
    const vv = window.visualViewport;
    const late = vv && isTouchWebKit() ? vv.pageTop - window.scrollY : 0;
    return new DOMRect(x, y - late, width, height);
  },
});
