/**
 * What a group of cards has unread, all together: what the head of a list's
 * group, of a board's column or of an inbox project says (T-1140).
 *
 * Added up from the group's own rows where every one of them has been read,
 * so that it never says anything else than they do, a card just read
 * included. Where some have not, only the server knows, and it is asked.
 */

import type { QueryClient } from "@tanstack/react-query";
import type { IssueListItem, IssuesUnread, UnreadTotal } from "@todou/shared";

export const NO_UNREAD: UnreadTotal = { issues: 0, comments: 0, muted: false };

type Row = Pick<IssueListItem, "unread" | "unread_comments"> &
  Partial<Pick<IssueListItem, "muted">>;

export const isUnread = (row: Row): boolean =>
  row.unread || row.unread_comments > 0;

export function sumUnread(rows: readonly Row[]): UnreadTotal {
  const unread = rows.filter(isUnread);
  return {
    issues: unread.length,
    comments: unread.reduce((sum, row) => sum + row.unread_comments, 0),
    muted:
      unread.length > 0 && unread.every((row) => (row.muted ?? null) !== null),
  };
}

const UNREAD = "unread";

/**
 * Where the server's answer for one status is kept: beside the pages of its
 * cards, so that whatever has those read again has this read again too.
 */
export const unreadTotalKey = (
  slug: string,
  statusId: number,
  filters: Record<string, unknown>,
) => ["issues", slug, UNREAD, statusId, filters] as const;

/** The status an entry under `["issues", slug]` holds the totals of, if any. */
export const unreadStatusOf = (key: readonly unknown[]): number | null =>
  key[2] === UNREAD && typeof key[3] === "number" ? key[3] : null;

/** Writes to the totals of one project, by the status each entry is of. */
export function patchUnreadTotals(
  client: QueryClient,
  slug: string,
  change: (total: UnreadTotal, statusId: number) => UnreadTotal,
): void {
  for (const [key, data] of client.getQueriesData<IssuesUnread>({
    queryKey: ["issues", slug, UNREAD],
  })) {
    const statusId = unreadStatusOf(key);
    if (data === undefined || statusId === null) continue;
    const at = String(statusId);
    const next = change(data.by_status[at] ?? NO_UNREAD, statusId);
    client.setQueryData<IssuesUnread>(key, {
      by_status: next.issues === 0 ? {} : { [at]: next },
    });
  }
}

/** A total with a card's own part taken out, or put in. */
export function withCard(
  total: UnreadTotal,
  card: Row,
  sign: 1 | -1,
): UnreadTotal {
  const own = sumUnread([card]);
  if (own.issues === 0) return total;
  return {
    issues: Math.max(0, total.issues + sign * own.issues),
    comments: Math.max(0, total.comments + sign * own.comments),
    muted:
      sign === 1
        ? own.muted && (total.issues === 0 || total.muted)
        : total.muted,
  };
}
