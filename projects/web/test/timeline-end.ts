import { vi } from "vitest";

/**
 * Where the end of the timeline sits, in viewport coordinates (T-917).
 *
 * Following the end asks whether the timeline's own last edge is on screen,
 * and happy-dom lays nothing out: every rect is zero, which reads as a reader
 * always at the end and would leave no case able to scroll away from it. A
 * test that models the page's scroll position models this edge beside it.
 */
export function stubTimelineEnd(bottom: () => number): void {
  const original = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      if (!this.matches("[data-testid=timeline-scroll]")) {
        return original.call(this);
      }
      const y = bottom();
      return {
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 0,
        bottom: y,
        width: 0,
        height: y,
        toJSON: () => ({}),
      } as DOMRect;
    },
  );
}
