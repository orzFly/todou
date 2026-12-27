import { queryOptions } from "@tanstack/react-query";
import { ISSUE_LIST_MAX_LIMIT, type Status } from "@todou/shared";
import {
  type IssuePages,
  readIssuePages,
  shareIssuePages,
} from "@/api/issue-pages.ts";
import {
  type IssueSearch,
  issueCountsQuery,
  rowMoves,
  useCardChange,
} from "@/api/issues.ts";
import { issuesEntry } from "@/api/issues-cache.ts";
import { api } from "@/api/queries.ts";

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

/** A card dropped in another column, or moved there by keyboard. */
export function useBoardMove() {
  return useCardChange({
    send: (vars: { slug: string; issueNumber: number; toStatus: Status }) =>
      api.updateIssue(vars.slug, vars.issueNumber, {
        status_id: vars.toStatus.id,
      }),
    changeOf: ({ slug, issueNumber, toStatus }) => ({
      slug,
      issueNumbers: [issueNumber],
      change: { kind: "status", status: toStatus },
    }),
    failure: () => "Couldn't move the issue",
    staleAfter: ({ slug, issueNumber }, { status }) =>
      rowMoves(slug, [{ number: issueNumber, statusId: status.id }]),
  });
}
