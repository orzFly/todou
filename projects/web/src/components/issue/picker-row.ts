import { useState } from "react";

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
