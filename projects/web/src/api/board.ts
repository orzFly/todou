import {
  notifyManager,
  queryOptions,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import {
  ISSUE_LIST_MAX_LIMIT,
  type IssueCounts,
  type IssueListPage,
  type Status,
} from "@todou/shared";
import {
  type IssuePages,
  readIssuePages,
  shareIssuePages,
} from "@/api/issue-pages.ts";
import {
  type IssueSearch,
  invalidateAfterRowMoves,
  issueCountsQuery,
  patchCountsMove,
  prependIssue,
  removeIssue,
} from "@/api/issues.ts";
import { issuesEntry } from "@/api/issues-cache.ts";
import { api } from "@/api/queries.ts";
import { toastFailure } from "@/lib/failure-toast.ts";

/** The server's own ceiling on `limit`. */
export const BOARD_PAGE_SIZE = ISSUE_LIST_MAX_LIMIT;

/** Every page a column has read (T-813). */
export type BoardColumnPage = IssuePages;

/**
 * The counts the board's column headers read: the whole project, the same
 * entry the list page uses while it has no filters.
 */
const BOARD_COUNTS: IssueSearch = {};
export const boardCountsQuery = (slug: string) =>
  issueCountsQuery(slug, BOARD_COUNTS);

export const boardColumnQuery = (slug: string, statusId: number) =>
  queryOptions({
    ...issuesEntry(["issues", slug, { board: statusId }], {
      kind: "page",
      filter: { status: [statusId] },
    }),
    structuralSharing: shareIssuePages,
    queryFn: (context): Promise<BoardColumnPage> =>
      readIssuePages(context, BOARD_PAGE_SIZE, (cursor, limit) =>
        api.listIssues(slug, {
          status: [statusId],
          limit,
          sort: "updated",
          order: "desc",
          ...(cursor === undefined ? {} : { cursor }),
        }),
      ),
  });

/**
 * Pure cross-column move for optimistic updates (exported for tests):
 * removes the issue from the source page and prepends it to the target
 * with its new status.
 */
export function moveIssue(
  source: IssueListPage | undefined,
  target: IssueListPage | undefined,
  issueNumber: number,
  newStatus: Status,
): { source?: IssueListPage; target?: IssueListPage } {
  const item = source?.items.find((i) => i.number === issueNumber);
  return {
    source: source && removeIssue(source, issueNumber),
    target:
      item && target
        ? prependIssue(target, { ...item, status: newStatus })
        : target,
  };
}

export function useBoardMove() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: {
      slug: string;
      issueNumber: number;
      fromStatusId: number;
      toStatus: Status;
    }) =>
      api.updateIssue(vars.slug, vars.issueNumber, {
        status_id: vars.toStatus.id,
      }),
    onMutate: async (vars) => {
      await queryClient.cancelQueries({ queryKey: ["issues", vars.slug] });
      const fromKey = boardColumnQuery(vars.slug, vars.fromStatusId).queryKey;
      const toKey = boardColumnQuery(vars.slug, vars.toStatus.id).queryKey;
      const countsKey = boardCountsQuery(vars.slug).queryKey;
      const snapshot = {
        from: queryClient.getQueryData<IssueListPage>(fromKey),
        to: queryClient.getQueryData<IssueListPage>(toKey),
        counts: queryClient.getQueryData<IssueCounts>(countsKey),
      };
      const moved = moveIssue(
        snapshot.from,
        snapshot.to,
        vars.issueNumber,
        vars.toStatus,
      );
      const from = snapshot.from?.items.find(
        (i) => i.number === vars.issueNumber,
      )?.status;
      // One notification for all three (T-959). Each write notifies in a task
      // of its own, and the board would draw the move once for each.
      notifyManager.batch(() => {
        if (moved.source) queryClient.setQueryData(fromKey, moved.source);
        if (moved.target) queryClient.setQueryData(toKey, moved.target);
        // The headers count from here (T-813), so they move with the card.
        if (snapshot.counts && from) {
          queryClient.setQueryData(
            countsKey,
            patchCountsMove(snapshot.counts, from, vars.toStatus),
          );
        }
      });
      return { snapshot, fromKey, toKey, countsKey };
    },
    onError: (error, _vars, context) => {
      if (context) {
        notifyManager.batch(() => {
          queryClient.setQueryData(context.fromKey, context.snapshot.from);
          queryClient.setQueryData(context.toKey, context.snapshot.to);
          queryClient.setQueryData(context.countsKey, context.snapshot.counts);
        });
      }
      toastFailure("Couldn't move the issue", error);
    },
    onSettled: (data, _error, vars) => {
      invalidateAfterRowMoves(
        queryClient,
        vars.slug,
        data && [{ number: vars.issueNumber, statusId: data.status.id }],
      );
      queryClient.invalidateQueries({
        queryKey: ["issue", vars.slug, vars.issueNumber],
      });
      queryClient.invalidateQueries({
        queryKey: ["timeline", vars.slug, vars.issueNumber],
      });
    },
  });
}
