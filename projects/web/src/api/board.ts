import { queryOptions } from "@tanstack/react-query";
import { ISSUE_LIST_MAX_LIMIT, type Status } from "@todou/shared";
import {
  type IssuePages,
  type Paging,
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

/**
 * The server's own ceiling on `limit`, so a card held in reserve would be a
 * second request for every long column. What a move leaves short is the end
 * of a hundred cards, which is seldom on screen while it is read (T-1136).
 */
export const COLUMN_PAGING: Paging = {
  pageSize: ISSUE_LIST_MAX_LIMIT,
  reserve: 0,
};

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
    ...issuesEntry(
      ["issues", slug, { board: statusId }],
      { kind: "page", filter: { status: [statusId] } },
      COLUMN_PAGING,
    ),
    structuralSharing: shareIssuePages,
    queryFn: (context): Promise<BoardColumnPage> =>
      readIssuePages(context, COLUMN_PAGING, (cursor, limit) =>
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
