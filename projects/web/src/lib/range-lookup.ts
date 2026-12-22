/** Finds the items reaching into `[from, to]`, both ends included. */
export type RangeLookup<T> = (from: number, to: number) => T[];

/**
 * Items looked up by where they are, answered in the order they were given.
 * Every text node of a document asks which marks touch it, and a rewritten
 * document has as many marks as text nodes, so going through all of them each
 * time adds up to seconds (T-1033).
 */
export function rangeLookup<T>(
  items: readonly T[],
  startOf: (item: T) => number,
  endOf: (item: T) => number,
): RangeLookup<T> {
  const sorted = items
    .map((item, order) => ({
      item,
      order,
      start: startOf(item),
      end: endOf(item),
      /** The furthest any item up to and including this one reaches. */
      reach: 0,
    }))
    .sort((a, b) => a.start - b.start);
  let reach = Number.NEGATIVE_INFINITY;
  for (const entry of sorted) {
    reach = Math.max(reach, entry.end);
    entry.reach = reach;
  }
  return (from, to) => {
    let low = 0;
    let high = sorted.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((sorted[middle]?.start ?? 0) <= to) low = middle + 1;
      else high = middle;
    }
    const found: typeof sorted = [];
    for (let i = low - 1; i >= 0; i--) {
      const entry = sorted[i];
      if (entry === undefined || entry.reach < from) break;
      if (entry.end >= from) found.push(entry);
    }
    return found.sort((a, b) => a.order - b.order).map((entry) => entry.item);
  };
}
