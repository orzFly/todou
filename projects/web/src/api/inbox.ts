import {
  type QueryClient,
  queryOptions,
  useQueryClient,
} from "@tanstack/react-query";
import {
  type InboxItem,
  type InboxPage,
  type InboxReason,
  isInboxFor,
  type UnreadTotal,
  waitsOnReader,
} from "@todou/shared";
import { useEffect } from "react";
import { whenLetGo } from "@/api/held-lists.ts";
import { api } from "@/api/queries.ts";
import type { ReadCards } from "@/api/reads.ts";
import { isUnread, sumUnread } from "@/api/unread-totals.ts";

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
 * What each project of the inbox has unread, by slug (T-1140), and of the
 * cards there for `reason` where a tab shows only those (T-1177): what its
 * Mark read reads. Of a project with more rows than it sent, the server says
 * the count of all of them itself.
 */
export function inboxUnread(
  page: InboxPage,
  reason?: InboxReason,
): Map<string, UnreadTotal> {
  return new Map(
    groupInboxItems(page.items).map(({ project: { slug }, items }) => {
      const here = sumUnread(
        reason === undefined
          ? items
          : items.filter((item) => isInboxFor(item, reason)),
      );
      const whole = (page.unread_counts[slug] ?? 0) <= items.length;
      const told =
        reason === undefined
          ? page.unread_comment_counts?.[slug]
          : page.unread_comments_by_reason?.[slug]?.[reason];
      return [
        slug,
        whole || told === undefined ? here : { ...here, comments: told },
      ];
    }),
  );
}

/**
 * The unread cards that a tab shows, by project: what its Mark read reads
 * (T-1177), up to when they were read (T-1158). By name, so that a card that
 * has left the tab since is read with the rest, and one that has come is not.
 * Where the server left rows out it picks them itself, by the same reason; an
 * older one says no counts by reason, and there it is the rows on the page.
 */
export function inboxCards(
  page: InboxPage,
  reason: InboxReason,
): Map<string, ReadCards> {
  return new Map(
    groupInboxItems(page.items).flatMap(({ project: { slug }, items }) => {
      const numbers = items
        .filter((item) => isUnread(item) && isInboxFor(item, reason))
        .map(({ number }) => number);
      const cut = page.unread_comments_by_reason?.[slug] !== undefined;
      if (numbers.length === 0 && !cut) return [];
      return [
        [
          slug,
          {
            slug,
            upTo: page.as_of?.[slug],
            picked: cut ? { inbox: reason } : { numbers },
            numbers,
          },
        ],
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

/**
 * The same groups as they are drawn: in each, what waits on the reader comes
 * before the rest (T-1193). The groups themselves, and the rows on either side
 * of that line, stay in the order they came.
 */
export const inboxGroups = (
  items: InboxItem[],
  waits: (item: InboxItem) => boolean = waitsOnReader,
): InboxGroup[] =>
  groupInboxItems(items).map(({ project, items: rows }) => ({
    project,
    items: [
      ...rows.filter((row) => waits(row)),
      ...rows.filter((row) => !waits(row)),
    ],
  }));

/** Every card that waits on the reader, in the order the inbox shows them. */
export const waitingCards = (page: InboxPage | undefined): InboxItem[] =>
  inboxGroups(page?.items ?? [])
    .flatMap((group) => group.items)
    .filter((item) => waitsOnReader(item));

/** What the reader did on a card: answered so many questions, or reviewed. */
export type DealtWith = { answered: number } | { reviewed: true };

/**
 * The card that waits on the reader after one they have dealt with (T-1189):
 * the next one down the inbox as it stood when they did (`before`), from its
 * end the first again, and only one that still waits. None while the card
 * itself waits on them for something else.
 */
export function nextWaiting(
  before: readonly InboxItem[],
  now: readonly InboxItem[],
  card: { slug: string; number: number },
  did: DealtWith,
): InboxItem | null {
  const same = (one: { slug: string; number: number }) => (item: InboxItem) =>
    item.project.slug === one.slug && item.number === one.number;
  const at = before.findIndex(same(card));
  const own = before[at];
  if (own !== undefined) {
    const still =
      "answered" in did
        ? own.open_questions > did.answered || isInboxFor(own, "specs")
        : isInboxFor(own, "questions");
    if (still) return null;
  }
  const others = now.filter((item) => !same(card)(item));
  for (const { project, number } of [
    ...before.slice(at + 1),
    ...before.slice(0, Math.max(at, 0)),
  ]) {
    const found = others.find(same({ slug: project.slug, number }));
    if (found !== undefined) return found;
  }
  return others[0] ?? null;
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
