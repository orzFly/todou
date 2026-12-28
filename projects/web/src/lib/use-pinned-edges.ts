import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";

/**
 * How far a page goes under what is pinned until the fade there is whole. As
 * long as the fade itself: it is drawn as it comes to be needed, and does not
 * jump in over a line somebody is reading.
 */
export const FADE = 20;

/** To the pixel, so that nothing is written for less. */
export const share = (px: number) =>
  Math.round(Math.min(Math.max(px, 0), FADE)) / FADE;

/** No edge is longer. */
const LONGEST = 2 * FADE;

/** How much of a `PinnedEdge` is drawn, and how far down it is. */
export function drawEdge(
  edge: Element | null | undefined,
  share: number,
  length = LONGEST,
) {
  if (!(edge instanceof HTMLElement)) return;
  // One box, which nothing is laid out by and nothing inherits from.
  const opacity = String(share);
  if (edge.style.opacity !== opacity) edge.style.opacity = opacity;
  // Nothing off its sides, where it may reach further than its box.
  const clip =
    length < LONGEST
      ? `inset(0px -20px calc(100% - ${Math.floor(length)}px))`
      : "";
  if (edge.style.clipPath !== clip) edge.style.clipPath = clip;
}

/**
 * Calls `look` in every frame in which what `box` is in has scrolled, or it
 * has changed its size: in the frame itself, once the header has moved for the
 * same scroll. It is the window that scrolls it, or a pane.
 */
export function useLookOnScroll(
  box: RefObject<HTMLElement | null>,
  look: () => void,
): void {
  const latest = useRef(look);
  latest.current = look;
  const sizes = useRef<ResizeObserver | null>(null);
  const measured = useRef<Element | null>(null);

  useEffect(() => {
    let frame = 0;
    const soon = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => latest.current());
    };
    const onScroll = ({ target }: Event) => {
      if (!(target instanceof Node) || target.contains(box.current)) soon();
    };
    const scroll = { capture: true, passive: true };
    window.addEventListener("scroll", onScroll, scroll);
    window.addEventListener("resize", soon);
    if (typeof ResizeObserver !== "undefined") {
      sizes.current = new ResizeObserver(() => latest.current());
      if (measured.current) sizes.current.observe(measured.current);
    }
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll, scroll);
      window.removeEventListener("resize", soon);
      sizes.current?.disconnect();
      sizes.current = null;
    };
  }, [box]);

  // After every render: the box itself may only now have taken the place of
  // what waited for it.
  useLayoutEffect(() => {
    if (box.current === measured.current) return;
    sizes.current?.disconnect();
    measured.current = box.current;
    if (measured.current) sizes.current?.observe(measured.current);
  });
}

/**
 * The page fading out under a bar and under the heads that pin below it, one
 * at a time (T-1200). `root` holds them, the bar first, each with a
 * `PinnedEdge` last in it and with what goes under it next after it.
 *
 * A head's fade ends where its part of the page does, which has another ground
 * than the gap that follows. The bar's is drawn over a head that is leaving
 * and is gone again as the next one arrives, which is to be read at its full
 * strength from first to last.
 */
export function usePinnedEdges(root: RefObject<HTMLElement | null>): void {
  const look = () => {
    // Not drawn, under a card in its place: it is found as it was left.
    if (!root.current?.getClientRects().length) return;
    // The browser keeps this list, where a query goes through every row.
    const [bar, ...heads] =
      root.current.getElementsByClassName("todou-pinned-edge");
    if (bar === undefined) return;
    const pinned = bar.parentElement;
    const foot = bottom(pinned);
    let gone = foot - top(pinned?.nextElementSibling);
    let room = FADE;
    // All the reading first: a write between two of them costs a layout.
    const parts = heads.map((edge) => {
      const head = edge.parentElement;
      const past = foot - top(head);
      if (past > 0.5) gone = past;
      else room = Math.min(room, -past);
      const at = top(edge);
      return {
        edge,
        under: at - top(head?.nextElementSibling),
        left: bottom(head?.parentElement?.lastElementChild) - at,
      };
    });
    drawEdge(bar, share(Math.min(gone, room)));
    for (const { edge, under, left } of parts) {
      drawEdge(edge, left > 0 ? share(under) : 0, Math.max(left, 0));
    }
  };
  useLookOnScroll(root, look);
}

/** The box of `at`, or of what it holds where it draws none of its own. */
function box(at: Element | null | undefined): DOMRect | undefined {
  let drawn = at;
  while (drawn?.getClientRects().length === 0) drawn = drawn.firstElementChild;
  return drawn?.getBoundingClientRect();
}
const top = (at: Element | null | undefined) =>
  box(at)?.top ?? Number.POSITIVE_INFINITY;
const bottom = (at: Element | null | undefined) =>
  box(at)?.bottom ?? Number.NEGATIVE_INFINITY;

/** What a press under way began on. */
let pressed: EventTarget | null = null;
const letGo = () => {
  pressed = null;
};
const press = ({ target }: Event) => {
  pressed = target;
};
// As this is loaded and not as something is drawn: orz measures the insets at
// the same events, and has to find this set by then.
const first = { capture: true, passive: true };
window.addEventListener("pointerdown", press, first);
window.addEventListener("pointerup", letGo, first);
window.addEventListener("pointercancel", letGo, first);
// The window's own alone: a press takes the focus from something as well.
window.addEventListener("blur", letGo);

/**
 * The fade under `bar` as one more overlay for `useScrollInsets`, so that what
 * is brought into view stops clear of it.
 *
 * But none while the bar itself has the focus or a press began in it: a caret
 * or a drag over the words up there lies within the length that the fade adds,
 * and the browser would scroll the page away under it. orz leaves out the
 * overlay it is in, and cannot tell that the fade belongs to that one. Asked
 * each time it measures: to have it measure again would undo what it does for
 * a focus that is on its way.
 */
export function useClearOfEdge(
  bar: RefObject<HTMLElement | null>,
  edge: RefObject<HTMLElement | null>,
): RefObject<HTMLElement | null> {
  return useMemo(
    () => ({
      get current() {
        const inUse = [pressed, document.activeElement].some(
          (at) => at instanceof Node && bar.current?.contains(at),
        );
        return inUse ? null : edge.current;
      },
    }),
    [bar, edge],
  );
}
