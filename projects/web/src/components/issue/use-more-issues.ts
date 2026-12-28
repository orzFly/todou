import {
  hashKey,
  type QueryKey,
  type UseQueryResult,
  useQueryClient,
} from "@tanstack/react-query";
import { type RefObject, useRef, useState } from "react";
import {
  hasMoreIssues,
  type IssuePages,
  isFillFailure,
  LIST_PAGING,
  loadMoreIssues,
  refillIssues,
} from "@/api/issue-pages.ts";
import { useCancelReturnRestore } from "@/components/shared/return-context.tsx";

export type MoreIssues = {
  pending: boolean;
  error: Error | null;
  /** One more page, with none of the meaning a reader's click carries. */
  loadNextPage: () => void;
  /** The reader's own control. */
  onLoadMore: () => void;
  focusRequested: RefObject<boolean>;
};

/**
 * The Load more of a list whose pages share one cache entry (T-813, T-1119).
 * The reader's button and the return restore's replay both load a page; only
 * the button retires the restore, because paging past what was remembered
 * means the reader has taken the view over, and asks for the focus hand-off a
 * failure owes a click (T-411): a replayed page is not a click and may not
 * move the focus.
 */
export function useMoreIssues(
  queryKey: QueryKey,
  list: Pick<UseQueryResult<IssuePages>, "dataUpdatedAt" | "error">,
): MoreIssues {
  const queryClient = useQueryClient();
  const cancelRestore = useCancelReturnRestore();
  const focusRequested = useRef(false);
  const inFlight = useRef<string | null>(null);
  // What was asked of one list says nothing about the next one a filter
  // change brings, so the state is kept with the key it is about.
  const key = hashKey(queryKey);
  const [state, setState] = useState<{
    key: string;
    pending: boolean;
    error: Error | null;
    failedAt: number;
  } | null>(null);
  const mine = state?.key === key ? state : null;
  // Any read of the list that lands after the failure has brought it up to
  // date, so the failed page is no longer what its foot shows. The time is
  // read only while there is a failure: once read, every write redraws the
  // list, one that changes nothing included.
  const failedPage =
    mine !== null && mine.error !== null && mine.failedAt === list.dataUpdatedAt
      ? mine.error
      : null;
  const error = failedPage ?? (isFillFailure(list.error) ? list.error : null);

  function loadNextPage() {
    if (inFlight.current === key) return;
    inFlight.current = key;
    setState({
      key,
      pending: true,
      error: mine?.error ?? null,
      failedAt: mine?.failedAt ?? 0,
    });
    const settle = (error: Error | null) =>
      setState((current) =>
        current?.key !== key
          ? current
          : {
              key,
              pending: false,
              error,
              failedAt:
                error === null
                  ? 0
                  : (queryClient.getQueryState(queryKey)?.dataUpdatedAt ?? 0),
            },
      );
    // Where the page asked for is up and only what follows it is missing, a
    // retry may not bring a page more.
    const read = isFillFailure(error) ? refillIssues : loadMoreIssues;
    read(queryClient, queryKey)
      .then(
        () => settle(null),
        (caught: unknown) =>
          settle(caught instanceof Error ? caught : new Error(String(caught))),
      )
      .finally(() => {
        if (inFlight.current === key) inFlight.current = null;
      });
  }

  function onLoadMore() {
    // A Retry after a replayed page failed is the restore continuing, not the
    // reader taking over: cancelling there would stop the range at the page
    // that broke even though the retry succeeded (T-407).
    if (error === null) cancelRestore();
    focusRequested.current = true;
    loadNextPage();
  }

  return {
    pending: mine?.pending ?? false,
    error,
    loadNextPage,
    onLoadMore,
    focusRequested,
  };
}

/**
 * What a list's rows can still be read to, for the driver that puts a
 * returning reader back (T-407). A failed page closes the lane only for the
 * moment: the restore stays owed the page, and the reader's Retry is what
 * completes it. `exhausted` is the separate question, whether a further page
 * exists at all. The rows a filter change keeps up meanwhile are the last
 * filter's, and how deep that one was read says nothing here.
 */
export function returnLane(
  list: {
    data?: IssuePages;
    isPlaceholderData: boolean;
    isError: boolean;
  },
  more: MoreIssues,
  narrowing = false,
) {
  const exhausted =
    list.data === undefined || !hasMoreIssues(list.data, LIST_PAGING);
  return {
    loaded: list.isPlaceholderData ? 0 : (list.data?.pages ?? 1) - 1,
    canLoadMore:
      !exhausted && !more.pending && more.error === null && !narrowing,
    exhausted,
    failed: more.error !== null || (list.data === undefined && list.isError),
    loadMore: more.loadNextPage,
  };
}
