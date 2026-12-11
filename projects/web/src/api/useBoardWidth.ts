import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { meQuery } from "@/api/queries.ts";
import {
  type BoardWidth,
  boardWidthKey,
  parseBoardWidth,
} from "@/lib/board-width.ts";
import { useStoredString, writeStoredString } from "@/lib/stored-string.ts";

export type BoardWidthSetting = {
  width: BoardWidth;
  setWidth: (width: BoardWidth) => void;
};

/** The board's column width this reader chose in this browser (T-941). */
export function useBoardWidth(): BoardWidthSetting {
  const userId = useQuery(meQuery).data?.id;
  // Until the account arrives there is no key: the columns stand at Medium,
  // and a choice has nowhere to go.
  const key = userId === undefined ? null : boardWidthKey(userId);
  const width = parseBoardWidth(useStoredString(key));
  const setWidth = useCallback(
    (next: BoardWidth) => {
      if (key === null) return;
      writeStoredString(key, next);
    },
    [key],
  );
  return { width, setWidth };
}
