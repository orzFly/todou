import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

/** On a head that stands in for the one its first card has. */
export const STAND_IN = "data-stand-in";
/** On one whose card's own head has gone under the title. */
export const STANDING = "data-standing";

/**
 * How many of `heads`, in the order they stand on the page, are past the place
 * they start from. A sticky box is below its place for as long as its card's
 * own head is under the title, and after that at the foot of its run, so the
 * ones that are past it come first, and a few looks tell how many there are.
 */
export function standing(heads: readonly Element[]): number {
  let from = 0;
  let to = heads.length;
  while (from < to) {
    const middle = (from + to) >> 1;
    const place = heads[middle];
    const strip = place?.firstElementChild;
    const past =
      place !== undefined &&
      strip != null &&
      strip.getBoundingClientRect().top >
        place.getBoundingClientRect().top + 0.5;
    if (past) from = middle + 1;
    else to = middle;
  }
  return from;
}

/**
 * Shows the strip of a run that starts with a comment (T-1161) from the moment
 * that comment's own head goes under the title: the two have the author at one
 * place then, and the name does not move as they change over.
 *
 * Measured against the strip itself and not against a line: what is pinned
 * over it moves, with the header on a phone and with its keyboard. CSS has a
 * query for a box that is stuck, which only Chromium answers.
 */
export function useStandIns(list: RefObject<HTMLElement | null>): void {
  const heads = useRef<Element[]>([]);
  const shown = useRef(0);
  const sizes = useRef<ResizeObserver | null>(null);
  const measured = useRef<Element | null>(null);

  useEffect(() => {
    let frame = 0;
    const look = () => {
      const now = standing(heads.current);
      const was = shown.current;
      shown.current = now;
      for (let i = Math.min(now, was); i < Math.max(now, was); i++) {
        heads.current[i]?.toggleAttribute(STANDING, now > was);
      }
    };
    // In the frame itself, once the header has moved for the same scroll.
    const soon = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(look);
    };
    window.addEventListener("scroll", soon, { passive: true });
    window.addEventListener("resize", soon);
    if (typeof ResizeObserver !== "undefined") {
      sizes.current = new ResizeObserver(soon);
      if (measured.current) sizes.current.observe(measured.current);
    }
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", soon);
      window.removeEventListener("resize", soon);
      sizes.current?.disconnect();
      sizes.current = null;
    };
  }, []);

  // After every render: a run has come, gone or been cut in two, or the list
  // itself has only now taken the place of what waited for it.
  useLayoutEffect(() => {
    const box = list.current;
    if (box !== measured.current) {
      sizes.current?.disconnect();
      if (box) sizes.current?.observe(box);
      measured.current = box;
    }
    heads.current = [...(box?.children ?? [])].filter((el) =>
      el.hasAttribute(STAND_IN),
    );
    shown.current = standing(heads.current);
    heads.current.forEach((head, i) => {
      head.toggleAttribute(STANDING, i < shown.current);
    });
  });
}
