import { type RefObject, useLayoutEffect, useRef } from "react";
import {
  drawEdge,
  FADE,
  share,
  useLookOnScroll,
} from "@/lib/use-pinned-edges.ts";

/** On a head that stands in for the one its first card has. */
export const STAND_IN = "data-stand-in";
/** On one that is past where it starts, with the page going by under it. */
export const STANDING = "data-standing";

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
      drawEdge(edgeOf(all[i]), i < now ? 1 : 0);
    }
    if (now > 0) drawEdge(edgeOf(all[now - 1]), share(past(all[now - 1])));
    // The next card's own head, about to be stood in for, is not to fade and
    // then be back at its full strength.
    const edge = title?.current;
    const next = all[now];
    if (edge) {
      const near = next?.hasAttribute(STAND_IN)
        ? next.getBoundingClientRect().top - edge.getBoundingClientRect().top
        : FADE;
      drawEdge(edge, share(near));
    }
  });

  useLookOnScroll(list, () => look.current());

  // After every render: a run has come, gone or been cut in two.
  useLayoutEffect(() => {
    heads.current = [...(list.current?.children ?? [])].filter((el) =>
      el.hasAttribute("data-run-head"),
    );
    look.current(true);
  });
}
