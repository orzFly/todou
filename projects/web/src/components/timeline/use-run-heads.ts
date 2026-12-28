import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

/** On a head that stands in for the one its first card has. */
export const STAND_IN = "data-stand-in";
/** On one that is past where it starts, with the page going by under it. */
export const STANDING = "data-standing";

/**
 * How far a page goes under what is pinned until the fade there is whole. As
 * long as the fade itself: it is drawn as it comes to be needed, and does not
 * jump in over a line somebody is reading.
 */
const FADE = 20;

/**
 * How many of `heads`, in the order they stand on the page, are past the place
 * they start from. A sticky box is below its place for as long as the page
 * goes by under it, and after that at the foot of its run, so the ones that
 * are past it come first, and a few looks tell how many there are.
 */
export function standing(heads: readonly Element[]): number {
  let from = 0;
  let to = heads.length;
  while (from < to) {
    const middle = (from + to) >> 1;
    if (past(heads[middle]) > 0.5) from = middle + 1;
    else to = middle;
  }
  return from;
}

/** How far a head's strip is below the place it starts from. */
function past(head: Element | undefined): number {
  const strip = head?.firstElementChild;
  if (head === undefined || strip == null) return 0;
  return strip.getBoundingClientRect().top - head.getBoundingClientRect().top;
}

/** To the pixel, so that nothing is written for less. */
const share = (px: number) =>
  Math.round(Math.min(Math.max(px, 0), FADE)) / FADE;

function draw(edge: Element | null | undefined, share: number) {
  if (!(edge instanceof HTMLElement)) return;
  const opacity = String(share);
  // One box, which nothing is laid out by and nothing inherits from.
  if (edge.style.opacity !== opacity) edge.style.opacity = opacity;
}

/** The `PinnedEdge` that hangs from a head's strip. */
const edgeOf = (head: Element | undefined) =>
  head?.firstElementChild?.lastElementChild;

/**
 * What the heads of the runs do as the page scrolls (T-1161, T-1198): the
 * strip of a run that starts with a comment shows from the moment that
 * comment's own head goes under the title, where the two have the author at
 * one place, so that the name does not move as they change over; and the page
 * fades out under whatever is pinned lowest, the strip, or `title` where none
 * stands.
 *
 * Measured against the strips themselves and not against a line: what is
 * pinned over them moves, with the header on a phone and with its keyboard.
 * CSS has a query for a box that is stuck, which only Chromium answers.
 */
export function useRunHeads(
  list: RefObject<HTMLElement | null>,
  title?: RefObject<HTMLElement | null>,
): void {
  const heads = useRef<Element[]>([]);
  const stood = useRef(0);
  const sizes = useRef<ResizeObserver | null>(null);
  const measured = useRef<Element | null>(null);

  /** `whole`: what each of them was before is not known. */
  const look = useRef((whole = false) => {
    const all = heads.current;
    const now = standing(all);
    const was = stood.current;
    stood.current = now;
    const from = whole ? 0 : Math.min(now, was);
    const to = whole ? all.length : Math.max(now, was);
    for (let i = from; i < to; i++) {
      all[i]?.toggleAttribute(STANDING, i < now);
      draw(edgeOf(all[i]), i < now ? 1 : 0);
    }
    if (now > 0) draw(edgeOf(all[now - 1]), share(past(all[now - 1])));
    // The next card's own head, about to be stood in for, is not to fade and
    // then be back at its full strength.
    const edge = title?.current;
    const next = all[now];
    if (edge) {
      const near = next?.hasAttribute(STAND_IN)
        ? next.getBoundingClientRect().top - edge.getBoundingClientRect().top
        : FADE;
      draw(edge, share(near));
    }
  });

  useEffect(() => {
    let frame = 0;
    // In the frame itself, once the header has moved for the same scroll.
    const soon = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => look.current());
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
      el.hasAttribute("data-run-head"),
    );
    look.current(true);
  });
}
