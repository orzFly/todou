import {
  type QueryClient,
  queryOptions,
  useQueryClient,
} from "@tanstack/react-query";
import type { InboxItem, InboxPage, UnreadTotal } from "@todou/shared";
import { useEffect } from "react";
import { whenLetGo } from "@/api/held-lists.ts";
import { api } from "@/api/queries.ts";
import { sumUnread } from "@/api/unread-totals.ts";

export const inboxQuery = queryOptions({
  queryKey: ["inbox"],
  queryFn: whenLetGo(() => api.getInbox()),
});

/**
 * How many inbox lists each client is drawing right now. The query itself is
 * always read, by the badge in the header, and the badge is drawn from less
 * than a row is: a change to a card's status or title is a request only
 * where the row that shows them is on screen (T-1119).
 */
const drawn = new WeakMap<QueryClient, number>();

/** Whether an inbox list is on screen, and not only the badge. */
export const inboxRowsDrawn = (client: QueryClient): boolean =>
  (drawn.get(client) ?? 0) > 0;

/** Says so, for as long as the list is mounted. */
export function useInboxRowsDrawn(): void {
  const client = useQueryClient();
  useEffect(() => {
    drawn.set(client, (drawn.get(client) ?? 0) + 1);
    return () => {
      drawn.set(client, (drawn.get(client) ?? 0) - 1);
    };
  }, [client]);
}

/**
 * What each project of the inbox has unread, by slug (T-1140): all of it,
 * whatever tab is on screen, since that is what its Mark read reads. A project
 * with more rows than the server sent says the count of all of them itself.
 */
export function inboxUnread(page: InboxPage): Map<string, UnreadTotal> {
  return new Map(
    groupInboxItems(page.items).map(({ project: { slug }, items }) => {
      const here = sumUnread(items);
      const whole = (page.unread_counts[slug] ?? 0) <= items.length;
      const told = page.unread_comment_counts?.[slug];
      return [
        slug,
        whole || told === undefined ? here : { ...here, comments: told },
      ];
    }),
  );
}

export type InboxGroup = { project: InboxItem["project"]; items: InboxItem[] };

/**
 * Fold the flat /me/inbox payload into per-project groups. Items arrive
 * sorted by last_activity_at desc, so the first sighting of a project is
 * its newest row: insertion order doubles as the group order, and rows
 * keep the server order within each group.
 */
export function groupInboxItems(items: InboxItem[]): InboxGroup[] {
  const groups = new Map<string, InboxGroup>();
  for (const item of items) {
    const group = groups.get(item.project.slug);
    if (group) {
      group.items.push(item);
    } else {
      groups.set(item.project.slug, {
        project: item.project,
        items: [item],
      });
    }
  }
  return [...groups.values()];
}

/** Exact per-project row counts, even when the payload is trimmed. */
export function unreadCounts(
  page: InboxPage | undefined,
): Record<string, number> {
  return page?.unread_counts ?? {};
}

/** Cross-project total for the navbar; unavailable inbox data counts as zero. */
export function unreadTotal(page: InboxPage | undefined): number {
  return Object.values(unreadCounts(page)).reduce(
    (sum, count) => sum + count,
    0,
  );
}

// The 30s /activity poll that used to signal this query (T-112) is gone:
// the shell's user-level SSE stream covers every readable project (T-122),
// and reconnect compensation invalidates ["inbox"] after a drop. Read
// positions and preferences still write no change event, but each one now
// sends the account's own opt-in connections a `me` event (T-275), so a
// mark-read on another machine reaches this query without waiting for the
// focus refetch.
