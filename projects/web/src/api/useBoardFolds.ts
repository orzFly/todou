import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { meQuery, projectQuery, statusesQuery } from "@/api/queries.ts";
import {
  boardFoldsKey,
  boardFoldsValue,
  parseBoardFolds,
} from "@/lib/board-folds.ts";

/**
 * Folds that storage refused (private mode, a full quota): kept for as long
 * as the page stays open, so the column the reader just folded stays folded.
 */
const unsaved = new Map<string, string>();

/** `storage` reaches the other tabs only; this tab's writes ring these. */
const ownWrites = new Set<() => void>();

function subscribe(callback: () => void) {
  window.addEventListener("storage", callback);
  ownWrites.add(callback);
  return () => {
    window.removeEventListener("storage", callback);
    ownWrites.delete(callback);
  };
}

function readFolds(key: string | null): string | null {
  if (key === null) return null;
  const held = unsaved.get(key);
  if (held !== undefined) return held;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export type BoardFolds = {
  folded: ReadonlySet<number>;
  /** Replaces the folds with these status ids, as orz's `Board` hands them. */
  setFolded: (statusIds: readonly number[]) => void;
};

/**
 * The board columns this reader folded in this browser (T-915). The snapshot
 * stays the raw string, as in `useProjectOrder`: parsing inside it would mint
 * a new array per call and spin `useSyncExternalStore` forever.
 */
export function useBoardFolds(slug: string): BoardFolds {
  const userId = useQuery(meQuery).data?.id;
  const projectId = useQuery(projectQuery(slug)).data?.id;
  const statuses = useQuery(statusesQuery(slug)).data;
  // Until both ids arrive there is no key: nothing reads as folded, and a
  // fold has nowhere to go.
  const key =
    userId === undefined || projectId === undefined
      ? null
      : boardFoldsKey(userId, projectId);
  const raw = useSyncExternalStore(subscribe, () => readFolds(key));
  const folded = useMemo(() => new Set(parseBoardFolds(raw)), [raw]);
  const known = useMemo(() => statuses?.map((status) => status.id), [statuses]);
  const setFolded = useCallback(
    (statusIds: readonly number[]) => {
      if (key === null) return;
      const next = boardFoldsValue(statusIds, known);
      try {
        localStorage.setItem(key, next);
        unsaved.delete(key);
      } catch {
        unsaved.set(key, next);
      }
      for (const callback of ownWrites) callback();
    },
    [key, known],
  );
  return { folded, setFolded };
}
