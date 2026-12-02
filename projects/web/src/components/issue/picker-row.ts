import { useState } from "react";

/**
 * The row geometry of the status pickers that are not yet orz `FilterMenu`s
 * — the Status menu, the bulk status menu, the filter bar and the header
 * search (T-739). Labels and every user picker take FilterMenu's own row
 * since T-798.
 *
 * One constant rather than a matching set of class strings, because nothing
 * else would make a row in one the same height as a row in another.
 *
 * `min-h-7.5` is 30px, the narrow row the user chose on T-739.
 * `label-status-rendering.test.ts` holds every status row to it.
 */
export const PICKER_ROW = "min-h-7.5 gap-2 px-2 py-1 text-sm";

/**
 * Sample selection at each open/query/candidate refresh, never on a toggle.
 * Candidate IDs (not array identity) distinguish new/deleted rows from a
 * parent render or a refetch returning the same list. Each partition retains
 * source order. Returning live items keeps renamed rows and avatars fresh.
 */
export function usePickerOrder<T>(
  items: T[],
  selectedIds: number[],
  idOf: (item: T) => number,
  open: boolean,
  query = "",
) {
  const candidates = JSON.stringify(items.map(idOf));
  const [snapshot, setSnapshot] = useState(() => ({
    open,
    query,
    candidates,
    selection: new Set(selectedIds),
  }));
  let selection = snapshot.selection;
  if (
    snapshot.open !== open ||
    snapshot.query !== query ||
    snapshot.candidates !== candidates
  ) {
    selection = new Set(selectedIds);
    // Synchronize during render so children never commit the previous order.
    // Selection alone is not a boundary; state survives discarded memo caches.
    setSnapshot({ open, query, candidates, selection });
  }
  return [
    ...items.filter((item) => selection.has(idOf(item))),
    ...items.filter((item) => !selection.has(idOf(item))),
  ];
}
