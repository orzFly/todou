import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { meQuery, projectQuery, statusesQuery } from "@/api/queries.ts";
import {
  boardFoldsKey,
  boardFoldsValue,
  parseBoardFolds,
} from "@/lib/board-folds.ts";
import { useStoredString, writeStoredString } from "@/lib/stored-string.ts";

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
  const raw = useStoredString(key);
  const folded = useMemo(() => new Set(parseBoardFolds(raw)), [raw]);
  const known = useMemo(() => statuses?.map((status) => status.id), [statuses]);
  const setFolded = useCallback(
    (statusIds: readonly number[]) => {
      if (key === null) return;
      writeStoredString(key, boardFoldsValue(statusIds, known));
    },
    [key, known],
  );
  return { folded, setFolded };
}
