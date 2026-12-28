import {
  infiniteQueryOptions,
  type QueryClient,
  queryOptions,
  useInfiniteQuery,
} from "@tanstack/react-query";
import type { TimelineEvent, TimelineItem, TimelinePage } from "@todou/shared";
import { drainPaged } from "@todou/shared";
import { api } from "@/api/queries.ts";

export const TIMELINE_PAGE_LIMIT = 50;

/** The server's ceiling on `limit`; one request covers any card we have. */
const DRAIN_PAGE_LIMIT = 100;

/**
 * Every comment on the card, however folded the page is (T-307). What the
 * reader can see is a head window and a tail window with an unloaded gap
 * between them, so a `/hide-all` computed from the rendered items would
 * silently miss the middle.
 *
 * No `include_hidden`: the selection needs `hidden_at`, `component`,
 * `resolved_at` and the author, never a body, and a blanked body is a
 * smaller response. `question_answered` and `question_withdrawn` ride along
 * because they are the only events `selectHidable` reads.
 *
 * Keyed under the card's timeline prefix so the existing
 * `invalidateQueries(["timeline", slug, number])` reaches it.
 */
export function allCommentsQuery(slug: string, issueNumber: number) {
  return queryOptions({
    queryKey: ["timeline", slug, issueNumber, "all"] as const,
    queryFn: async (): Promise<TimelineItem[]> => {
      const { items } = await drainPaged<TimelineItem>(
        "timeline",
        undefined,
        (after) =>
          api.getTimeline(slug, issueNumber, {
            after,
            types: "comment,question_answered,question_withdrawn",
            limit: DRAIN_PAGE_LIMIT,
          }),
      );
      return items;
    },
  });
}

/**
 * Every page this app reads carries the hidden bodies (T-281). Revealing a
 * run is a view toggle here, not a read: one person looking at one card is
 * the whole budget, and the cost worth saving is the round trip, not the
 * bytes. It also keeps `total_count` in the relation the fold arithmetic
 * already assumes — rows and count stay exactly as they were.
 *
 * A constant, so it is not part of any query key.
 */
export const READS = {
  include_hidden: true,
  limit: TIMELINE_PAGE_LIMIT,
} as const;

export type TimelinePageParam =
  | { dir: "init" }
  | { dir: "init-head" }
  | { dir: "before"; cursor: string }
  | { dir: "after"; cursor: string };

/**
 * Later pages may be empty (SSE-triggered forward polls), so the next
 * cursor is the newest non-null one across all pages — exported for tests.
 */
export function latestNextCursor(pages: TimelinePage[]): string | null {
  for (let i = pages.length - 1; i >= 0; i--) {
    const cursor = pages[i]?.next_cursor;
    if (cursor) return cursor;
  }
  return null;
}

/**
 * The newest window of the timeline (T-30 splits the old single query into
 * tail + head around a folded middle). Initial page is the newest one;
 * SSE invalidations refetch it and pick up appended items.
 */
export function timelineTailOptions(slug: string, issueNumber: number) {
  return infiniteQueryOptions({
    queryKey: ["timeline", slug, issueNumber, "tail"],
    initialPageParam: { dir: "init" } as TimelinePageParam,
    queryFn: ({ pageParam }) => {
      if (pageParam.dir === "before") {
        return api.getTimeline(slug, issueNumber, {
          ...READS,
          before: pageParam.cursor,
        });
      }
      if (pageParam.dir === "after") {
        return api.getTimeline(slug, issueNumber, {
          ...READS,
          after: pageParam.cursor,
        });
      }
      // Chat-style initial position: land on the newest page.
      return api.getTimeline(slug, issueNumber, { ...READS, last: true });
    },
    getPreviousPageParam: (firstPage): TimelinePageParam | undefined =>
      firstPage.prev_cursor
        ? { dir: "before", cursor: firstPage.prev_cursor }
        : undefined,
    getNextPageParam: (_lastPage, allPages): TimelinePageParam | undefined => {
      const cursor = latestNextCursor(allPages);
      return cursor ? { dir: "after", cursor } : undefined;
    },
  });
}

export function useTimelineTail(slug: string, issueNumber: number) {
  return useInfiniteQuery(timelineTailOptions(slug, issueNumber));
}

/**
 * The newest comment the page has read of the card, 0 where it has none, and
 * null where the page has not read the end of its timeline.
 */
export function newestComment(
  queryClient: QueryClient,
  slug: string,
  issueNumber: number,
): number | null {
  const tail = queryClient.getQueryData(
    timelineTailOptions(slug, issueNumber).queryKey,
  );
  if (tail === undefined) return null;
  return Math.max(
    0,
    ...tail.pages.flatMap(({ items }) =>
      items.map((item) => (item.type === "comment" ? item.id : 0)),
    ),
  );
}

/**
 * The head of the timeline: forward from the opened event, growing one
 * chunk per fetchNextPage — that is the fold block's "Load more". The gap
 * side has no server end-flag (next_cursor stays non-null so pollers can
 * continue), so callers gate expansion on the remaining count instead.
 */
export function timelineHeadOptions(slug: string, issueNumber: number) {
  return infiniteQueryOptions({
    queryKey: ["timeline", slug, issueNumber, "head"],
    initialPageParam: { dir: "init-head" } as TimelinePageParam,
    queryFn: ({ pageParam }) => {
      if (pageParam.dir === "after") {
        return api.getTimeline(slug, issueNumber, {
          ...READS,
          after: pageParam.cursor,
        });
      }
      // No cursor: forward from the very beginning.
      return api.getTimeline(slug, issueNumber, { ...READS });
    },
    getNextPageParam: (_lastPage, allPages): TimelinePageParam | undefined => {
      const cursor = latestNextCursor(allPages);
      return cursor ? { dir: "after", cursor } : undefined;
    },
  });
}

export function useTimelineHead(
  slug: string,
  issueNumber: number,
  enabled: boolean,
) {
  return useInfiniteQuery({
    ...timelineHeadOptions(slug, issueNumber),
    enabled,
  });
}

function openedIn(pages: TimelinePage[] | undefined): TimelineEvent | null {
  for (const page of pages ?? []) {
    for (const item of page.items) {
      if (item.type === "event" && item.event_type === "opened") return item;
    }
  }
  return null;
}

/**
 * The card's `opened` event, taken out of the timeline the page is already
 * reading — the harness and session behind the description, which the body
 * header wears beside its author.
 *
 * No read of its own. The tail window reaches the start of any card that fits
 * one page, and where it does not `needsHead` turns on the head query, which
 * begins at the very beginning; between them the event always arrives. Both
 * observers here are disabled, so this hook only ever watches what `Timeline`
 * fetches, and a caller mounted without one simply never resolves.
 *
 * `pending` is the difference between "not here yet" and "this card has
 * none", which is what lets a header hold a place for a badge that is coming
 * instead of growing one under the reader a moment later.
 */
export function useOpenedEvent(
  slug: string,
  issueNumber: number,
): { event: TimelineEvent | null; pending: boolean } {
  const tail = useInfiniteQuery({
    ...timelineTailOptions(slug, issueNumber),
    enabled: false,
  });
  const head = useInfiniteQuery({
    ...timelineHeadOptions(slug, issueNumber),
    enabled: false,
  });
  const fromTail = openedIn(tail.data?.pages);
  if (fromTail !== null) return { event: fromTail, pending: false };
  const firstTail = tail.data?.pages[0];
  if (firstTail === undefined) return { event: null, pending: true };
  // The tail reached the start and the event was not in it, so there is none
  // to wait for — a card old enough to predate the event, or one whose
  // `opened` was left behind by a move.
  if (!needsHead(firstTail)) return { event: null, pending: false };
  const fromHead = openedIn(head.data?.pages);
  return {
    event: fromHead,
    pending: fromHead === null && head.data === undefined,
  };
}

/** The head query runs only when the newest page did not reach the start. */
export function needsHead(firstTailPage: TimelinePage | undefined): boolean {
  return Boolean(firstTailPage && firstTailPage.prev_cursor !== null);
}

export function flattenTimeline(pages: TimelinePage[]): TimelineItem[] {
  const seen = new Set<string>();
  const items: TimelineItem[] = [];
  for (const page of pages) {
    for (const item of page.items) {
      const key = `${item.type}:${item.id}`;
      if (!seen.has(key)) {
        seen.add(key);
        items.push(item);
      }
    }
  }
  return items;
}

/**
 * Both sides of the fold, deduplicated across the seam: a chunk that walked
 * into the tail's range would otherwise render those items twice (and
 * collide as React keys).
 */
export function mergeFolded(
  headPages: TimelinePage[],
  tailPages: TimelinePage[],
): { above: TimelineItem[]; below: TimelineItem[] } {
  const above = flattenTimeline(headPages);
  const seen = new Set(above.map((item) => `${item.type}:${item.id}`));
  const below = flattenTimeline(tailPages).filter(
    (item) => !seen.has(`${item.type}:${item.id}`),
  );
  return { above, below };
}

/**
 * Items still folded between the two sides. Self-consistent under churn:
 * an appended item raises the total and the rendered tail together; a
 * deletion inside the gap lowers only the total. Clamped — a transiently
 * stale total (head and tail responses race) must not un-fold the seam.
 */
export function remainingCount(
  totalCount: number,
  above: TimelineItem[],
  below: TimelineItem[],
): number {
  return Math.max(0, totalCount - above.length - below.length);
}

/**
 * Follow new items at the end only while the end of the timeline is on
 * screen, hidden behind the composer or not (T-917). `listBottom` is the
 * timeline's own bottom edge in viewport coordinates.
 *
 * The timeline's end rather than the document's: the composer below it grows
 * and shrinks on its own — folding, a longer draft, a failed send's row — and
 * moves the document's end with no move from the reader. A distance from the
 * document's end would also take in readers who have never seen the end: on a
 * card under two screens, one within a screen of it is the reader at the top.
 *
 * The extra pixel is a scroll step: positions snap to a CSS pixel in Chromium
 * and a device pixel in Firefox, so an end resting on the bottom edge can
 * measure a fraction below it.
 */
export function shouldFollowBottom(
  listBottom: number,
  viewportHeight: number,
): boolean {
  return listBottom <= viewportHeight + 1;
}
