import { queryOptions, useQueries } from "@tanstack/react-query";
import type { UnreadTotal } from "@todou/shared";
import { useMemo } from "react";
import type { IssuePages } from "@/api/issue-pages.ts";
import { csvToIds, type IssueSearch } from "@/api/issues.ts";
import { issuesEntry } from "@/api/issues-cache.ts";
import { api } from "@/api/queries.ts";
import { NO_UNREAD, sumUnread, unreadTotalKey } from "@/api/unread-totals.ts";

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
    queryFn: () => api.getIssuesUnread(slug, matching),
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
}: UnreadOf): UnreadTotal | undefined {
  const whole = page?.next_cursor === null;
  const ask = page === undefined ? long : !whole;
  // None at all rather than one switched off, which would leave an entry with
  // nothing in it for every group there is.
  const told = useQueries({
    queries: (ask ? [0] : []).map(() =>
      groupUnreadQuery(slug, statusId, search),
    ),
  })[0]?.data;
  const items = page?.items;
  return useMemo(() => {
    if (whole && items !== undefined) return sumUnread(items);
    return told && (told.by_status[String(statusId)] ?? NO_UNREAD);
  }, [whole, items, told, statusId]);
}
