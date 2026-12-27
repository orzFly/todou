import { type RefObject, useInsertionEffect, useRef } from "react";

/**
 * The rows that stand ahead of a row they used to follow: what a change that
 * sorts a card to the top of its list has moved. Exported pure for tests.
 */
export function resortedRows(
  before: readonly { id: number }[],
  after: readonly { id: number }[],
): number[] {
  const was = new Map(before.map(({ id }, i) => [id, i]));
  const moved: number[] = [];
  let lowest = Number.POSITIVE_INFINITY;
  for (const { id } of [...after].reverse()) {
    const place = was.get(id);
    if (place === undefined) continue;
    if (place > lowest) moved.push(id);
    lowest = Math.min(lowest, place);
  }
  return moved;
}

/**
 * Keeps a list where the reader has scrolled it when a card in view sorts to
 * the top (T-1119): a comment, a label or a title does that, whoever wrote
 * it. React leaves that card's element where it is and puts every row above
 * it back in after it, so to the browser's scroll anchoring it is the one row
 * that stayed, and the list scrolled to the top along with it. The rows that
 * moved are therefore kept out of the anchoring, until the next change of
 * order. A row is found by the card's id, which `data-return-id` carries.
 *
 * An insertion effect, because a row's own layout effect measures it, and the
 * browser picks its anchor at the first layout after the change.
 */
export function useResortedRows(
  list: RefObject<HTMLElement | null>,
  items: readonly { id: number }[],
): void {
  const drawn = useRef(items);
  const marked = useRef<HTMLElement[]>([]);
  useInsertionEffect(() => {
    const before = drawn.current;
    if (before === items) return;
    drawn.current = items;
    if (
      before.length === items.length &&
      before.every(({ id }, i) => id === items[i]?.id)
    ) {
      return;
    }
    for (const row of marked.current) {
      row.style.removeProperty("overflow-anchor");
    }
    marked.current = resortedRows(before, items).flatMap(
      (id) =>
        list.current?.querySelector<HTMLElement>(`[data-return-id="${id}"]`) ??
        [],
    );
    for (const row of marked.current) {
      row.style.setProperty("overflow-anchor", "none");
    }
  }, [list, items]);
}
