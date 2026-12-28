import { queryOptions, useQueries } from "@tanstack/react-query";
import {
  type BulkReadInput,
  ISSUE_BULK_MAX_NUMBERS,
  type UnreadTotal,
} from "@todou/shared";
import { useMemo } from "react";
import { whenLetGo } from "@/api/held-lists.ts";
import type { IssuePages } from "@/api/issue-pages.ts";
import { csvToIds, type IssueSearch } from "@/api/issues.ts";
import { issuesEntry } from "@/api/issues-cache.ts";
import { api } from "@/api/queries.ts";
import {
  isUnread,
  NO_UNREAD,
  sumUnread,
  unreadTotalKey,
} from "@/api/unread-totals.ts";

/** The cards of one status that a list's filters leave in its group. */
export const groupMatching = (statusId: number, search: IssueSearch) => ({
  status: [statusId],
  label: csvToIds(search.label),
  assignee: search.assignee,
  q: search.q,
});

const groupUnreadQuery = (
  slug: string,
  statusId: number,
  search: IssueSearch,
) => {
  const matching = groupMatching(statusId, search);
  return queryOptions({
    ...issuesEntry(unreadTotalKey(slug, statusId, matching), {
      kind: "unread",
      filter: matching,
    }),
    queryFn: whenLetGo(() => api.getIssuesUnread(slug, matching)),
  });
};

export type UnreadOf = {
  slug: string;
  statusId: number;
  /** The filters the group is under. */
  search: IssueSearch;
  /** Its own entry in the cache. */
  page: IssuePages | undefined;
  /**
   * Its first page is not going to be all of it, by what the counts say: the
   * server is asked along with that page, and not once it is here.
   */
  long: boolean;
};

export type GroupUnread = {
  total: UnreadTotal;
  /**
   * What reads as much as the total says and no more (T-1158): what has come
   * since is not in the number, and has not been on the screen. A server that
   * does not say when it read cannot be told either.
   */
  read: Pick<BulkReadInput, "up_to" | "matching">;
};

/**
 * What the cards of one group have unread, those still to be loaded among
 * them. Undefined until it is known.
 */
export function useGroupUnread({
  slug,
  statusId,
  search,
  page,
  long,
}: UnreadOf): GroupUnread | undefined {
  const whole = page?.next_cursor === null;
  const ask = page === undefined ? long : !whole;
  // None at all rather than one switched off, which would leave an entry with
  // nothing in it for every group there is.
  const told = useQueries({
    queries: (ask ? [0] : []).map(() =>
      groupUnreadQuery(slug, statusId, search),
    ),
  })[0]?.data;
  return useMemo(() => {
    const matching = groupMatching(statusId, search);
    if (whole && page !== undefined) {
      const numbers = page.items.filter(isUnread).map(({ number }) => number);
      const named =
        page.as_of !== undefined &&
        numbers.length > 0 &&
        numbers.length <= ISSUE_BULK_MAX_NUMBERS;
      return {
        total: sumUnread(page.items),
        // By name, so that a card that has left the group since is read with
        // the rest, and one that has come is not.
        read: {
          up_to: page.as_of,
          matching: named ? { numbers } : matching,
        },
      };
    }
    return (
      told && {
        total: told.by_status[String(statusId)] ?? NO_UNREAD,
        read: { up_to: told.as_of, matching },
      }
    );
  }, [whole, page, told, statusId, search]);
}
