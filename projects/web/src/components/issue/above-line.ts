import { type RefObject, useLayoutEffect } from "react";

/**
 * Whether a row's blocks and labels go up onto a line of their own (T-990):
 * only when there is one of them to move, and the byline's items and the gaps
 * between them would not fit on one line. Laid out in fractions of a pixel,
 * a sum of measured widths can call a line that the browser breaks a fit;
 * then the right-hand group drops away from the status and nothing brings it
 * back. Within a pixel is called a miss: moving the group once too often
 * costs nothing.
 *
 * `null` for a byline that is not drawn, a collapsed pane's: there is nothing
 * to decide on, and what it was last decided stands.
 */
export function goesAbove({
  widths,
  gap,
  width,
  movable,
}: {
  widths: readonly number[];
  gap: number;
  width: number;
  movable: boolean;
}): boolean | null {
  if (width === 0) return null;
  if (!movable) return false;
  const total =
    widths.reduce((sum, item) => sum + item, 0) +
    gap * Math.max(0, widths.length - 1);
  return total > width - 1;
}

const ABOVE = "data-above";
const LABEL_PICKER = "data-label-picker";

const boxes = new Map<Element, HTMLElement>();
let observer: ResizeObserver | null = null;

/**
 * An item's share of the line. A status menu opening the byline reaches back
 * into the row's padding by a negative margin (`MENU_LEADS` in
 * `issue-row.tsx`), which the line does not pay for; an `ml-auto` margin is
 * the line's leftover, not the item's, which is why only a negative margin
 * counts.
 */
function itemWidth(item: Element): number {
  const style = getComputedStyle(item);
  return (
    item.getBoundingClientRect().width +
    Math.min(0, Number.parseFloat(style.marginLeft) || 0) +
    Math.min(0, Number.parseFloat(style.marginRight) || 0)
  );
}

/**
 * The box's own items are counted whether or not it is up: each is as wide
 * on either line, so the answer does not depend on the one it gave last time,
 * and a row never flips back and forth.
 */
function measure(byline: Element, box: HTMLElement): boolean | null {
  const widths: number[] = [];
  for (const child of byline.children) {
    const items = child === box ? box.children : [child];
    for (const item of items) widths.push(itemWidth(item));
  }
  return goesAbove({
    widths,
    gap: Number.parseFloat(getComputedStyle(byline).columnGap) || 0,
    width: byline.getBoundingClientRect().width,
    movable: [...box.children].some((item) => !item.hasAttribute(LABEL_PICKER)),
  });
}

/**
 * Every byline is read before any box is moved: a write between two reads
 * would lay the page out again for the second one.
 */
function placeEach(bylines: Iterable<Element>) {
  const decided: [HTMLElement, boolean][] = [];
  for (const byline of bylines) {
    const box = boxes.get(byline);
    if (box === undefined) continue;
    const above = measure(byline, box);
    if (above !== null) decided.push([box, above]);
  }
  for (const [box, above] of decided) box.toggleAttribute(ABOVE, above);
}

function place(entries: readonly ResizeObserverEntry[]) {
  placeEach(entries.map(({ target }) => target));
}

/**
 * Decides now, for every byline inside `root`, what the observer would
 * decide once it next calls back (T-1008). For the commit that changes the
 * collection's width: the observer only calls back after the view
 * transition has taken its new picture, and a row above the one kept in
 * place that grows or shrinks then moves it. The observer still comes with
 * the new sizes afterwards; the answer does not depend on the one given last
 * time, so it changes nothing.
 */
export function placeAboveLines(root: Element) {
  placeEach([...boxes.keys()].filter((byline) => root.contains(byline)));
}

/**
 * A web font changes every width without changing a byline's own size, which
 * is all the observer watches; observing again is what has each one measured.
 */
function remeasureAll() {
  for (const byline of boxes.keys()) {
    observer?.unobserve(byline);
    observer?.observe(byline);
  }
}

function register(byline: Element, box: HTMLElement) {
  if (typeof ResizeObserver === "undefined") return;
  if (observer === null) {
    observer = new ResizeObserver(place);
    document.fonts?.addEventListener("loadingdone", remeasureAll);
  }
  boxes.set(byline, box);
  observer.observe(byline);
}

function unregister(byline: Element) {
  if (!boxes.delete(byline)) return;
  observer?.unobserve(byline);
  if (boxes.size > 0) return;
  observer?.disconnect();
  observer = null;
  document.fonts?.removeEventListener("loadingdone", remeasureAll);
}

/**
 * Hands a row's byline and the box of its blocks and labels to the page's
 * one observer. Registered again after every render, so a row whose blocks,
 * labels, status or people changed is measured again before the frame that
 * shows the change is drawn; a row is memoized, so that is about all that
 * renders it.
 */
export function useAboveLine(
  byline: RefObject<HTMLElement | null>,
  box: RefObject<HTMLElement | null>,
) {
  useLayoutEffect(() => {
    const line = byline.current;
    const moving = box.current;
    if (line === null || moving === null) return;
    register(line, moving);
    return () => unregister(line);
  });
}
