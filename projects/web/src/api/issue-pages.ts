/**
 * Every page a list of cards has read, in its one cache entry (T-813,
 * T-1119, T-1121): a board column, a status group, a flat list and a user's
 * cards alike. Keeping them together is what lets the optimistic patches and
 * the change feed's
 * verdicts, all of which walk `items`, reach a card on the fifth page exactly
 * as they reach one on the first. A page held anywhere else is a copy nothing
 * writes to: the card moves, and its old row stays behind.
 */

import {
  type Query,
  type QueryClient,
  type QueryFunctionContext,
  type QueryKey,
  replaceEqualDeep,
} from "@tanstack/react-query";
import {
  ISSUE_LIST_MAX_LIMIT,
  ISSUE_LIST_PAGE_SIZE,
  type IssueListItem,
} from "@todou/shared";
import { heldUntil } from "@/api/held-lists.ts";
import { classifyReadFailure } from "@/lib/http-status.ts";

/** A list that spans projects says on each card which one it is in. */
type Listed = IssueListItem & { project?: { id: number } };

type Page<T> = {
  items: T[];
  next_cursor: string | null;
  /** When the server read it: the last of the pages' where there are several. */
  as_of?: string;
};

export type IssuePages<T extends Listed = IssueListItem> = Page<T> & {
  /** How many pages `items` came from; absent means one. */
  pages?: number;
};

/** How a list is paged; its query says so in `meta`, through `pagedMeta`. */
export type Paging = {
  pageSize: number;
  /**
   * Rows read past the last page shown, and not drawn (T-1136). They take the
   * places of rows that are moved out, in the frame those leave: read only
   * once the move is answered, they left every group below to jump up and
   * then back down.
   */
  reserve: number;
};

/** A project's own lists, grouped or flat, and a user's cards. */
export const LIST_PAGING: Paging = {
  pageSize: ISSUE_LIST_PAGE_SIZE,
  reserve: ISSUE_LIST_PAGE_SIZE,
};

/**
 * How many cards a list this deep holds. The reserve stops where it would
 * take one more request to read: a pass from the top runs on every change to
 * a card the list holds.
 */
export function heldAt(pages: number, { pageSize, reserve }: Paging): number {
  const shown = pages * pageSize;
  const requests = Math.ceil(shown / ISSUE_LIST_MAX_LIMIT);
  return Math.min(shown + reserve, requests * ISSUE_LIST_MAX_LIMIT);
}

const PAGING = "paging";

export const pagedMeta = (paging: Paging): Record<string, unknown> => ({
  [PAGING]: paging,
});

const pagingOf = (query: { meta?: Record<string, unknown> }) =>
  query.meta?.[PAGING] as Paging | undefined;

/** What a list draws of what it holds. */
export function shownIssues<T extends Listed>(
  { items, pages = 1 }: IssuePages<T>,
  { pageSize }: Paging,
): T[] {
  const shown = pages * pageSize;
  return items.length > shown ? items.slice(0, shown) : items;
}

/** Whether Load more has anything to show, here or on the server. */
export const hasMoreIssues = (
  { items, next_cursor, pages = 1 }: IssuePages<Listed>,
  { pageSize }: Paging,
): boolean => next_cursor !== null || items.length > pages * pageSize;

/** Each project's database numbers its cards on its own. */
const keyOf = ({ id, project }: Listed) =>
  project === undefined ? id : `${project.id}/${id}`;

/**
 * How deep each list has been asked to read, beside its cache entry rather
 * than in it: a Load more has to raise it before the fetch that honours it,
 * and writing the entry itself would clear the `isInvalidated` flag the
 * query function decides on. Keyed by the `Query` so the depth is collected
 * with the entry it describes.
 *
 * `fill` says that the read under way is for rows the list is short of, not
 * for the whole of it.
 */
type Ask = { pages: number; fill: boolean };
const asked = new WeakMap<object, Ask>();

/**
 * What a read for missing rows failed with. The rows on screen are none the
 * worse for it, so it is answered at the foot of the list, as a Load more's
 * failure is; the query reports the two of them and a failed refresh alike.
 * One that was refused is not among them: that says the rows may no longer
 * be shown either.
 */
const fillFailures = new WeakSet<object>();

export const isFillFailure = (error: Error | null): error is Error =>
  error !== null && fillFailures.has(error);

type Held = Query<IssuePages>;

const held = <T extends Listed>(client: QueryClient, queryKey: QueryKey) =>
  client.getQueryCache().find<IssuePages<T>>({ queryKey, exact: true });

/** The first copy of each card wins; React keys a list by card. */
function withoutRepeats<T extends Listed>(items: T[]): T[] {
  const seen = new Set<unknown>();
  return items.filter((item) => {
    const key = keyOf(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * What a paged list's `queryFn` does. `read` asks the server for `limit`
 * cards from `cursor` on.
 *
 * `context.signal` is read only between requests, never up front. Reading it
 * tells react-query to cancel this fetch whenever its last observer leaves,
 * and StrictMode's remount does exactly that while the first page is out: the
 * page went out twice, in one batch.
 *
 * While the list is held (T-1158) the answer waits, but not one the reader
 * asked for: a page deeper than what is here, or rows to follow it.
 */
export async function readIssuePages<T extends Listed>(
  context: QueryFunctionContext,
  paging: Paging,
  read: (cursor: string | undefined, limit: number) => Promise<Page<T>>,
): Promise<IssuePages<T>> {
  const query = held<T>(context.client, context.queryKey);
  const data = query?.state.data;
  const ask = query && asked.get(query);
  const want = Math.max(1, ask?.pages ?? data?.pages ?? 1);
  // Onto what is held, when what is held is still current: a card moved out
  // since does not shift what follows the cursor, which names a card's place
  // and not a count. After any other change it is not: a card may have moved
  // up out of the pages already read, and appending from the old cursor would
  // leave the gap it left behind. Otherwise from the top, each cursor taken
  // from the answer this pass just read, so the pages join up however the
  // list changed since last time.
  const onto =
    data !== undefined &&
    query?.state.isInvalidated === false &&
    data.next_cursor !== null &&
    (ask?.fill || (data.pages ?? 1) === want - 1)
      ? data
      : null;
  const items = onto === null ? [] : [...onto.items];
  let next_cursor = onto === null ? null : onto.next_cursor;
  let as_of = onto?.as_of;
  let missing = heldAt(want, paging) - items.length;
  try {
    for (let first = true; missing > 0; first = false) {
      if (!first) context.signal.throwIfAborted();
      const limit = Math.min(ISSUE_LIST_MAX_LIMIT, missing);
      const page = await read(next_cursor ?? undefined, limit);
      items.push(...page.items);
      missing -= limit;
      next_cursor = page.next_cursor;
      as_of = page.as_of ?? as_of;
      if (next_cursor === null) break;
    }
  } catch (error) {
    if (
      ask?.fill &&
      error instanceof Error &&
      classifyReadFailure(error) === "transient"
    ) {
      fillFailures.add(error);
    }
    throw error;
  } finally {
    if (onto === null && want <= (data?.pages ?? 1)) {
      await heldUntil(context.client, context.queryKey);
    }
  }
  const pages =
    onto === null && next_cursor === null
      ? Math.min(want, Math.max(1, Math.ceil(items.length / paging.pageSize)))
      : want;
  return { items: withoutRepeats(items), next_cursor, pages, as_of };
}

/**
 * Has a list read what `ask` says. The fetch it starts replaces one already
 * in flight, so a change-feed refetch landing meanwhile cannot drop the page;
 * the promise then settles with whichever fetch finally brought it. A failure
 * leaves the list as it was and rejects.
 */
async function readAs(client: QueryClient, query: Held, ask: Ask) {
  // Unless a later ask has taken this one's place.
  const leave = (pages: number) => {
    if (asked.get(query) === ask) asked.set(query, { pages, fill: false });
  };
  asked.set(query, ask);
  try {
    await client.refetchQueries(
      { queryKey: query.queryKey, exact: true },
      { throwOnError: true },
    );
    leave(ask.pages);
  } catch (error) {
    leave(query.state.data?.pages ?? 1);
    throw error;
  }
}

/** Reads what a list is short of, as deep as it already is. */
const fill = (client: QueryClient, query: Held) =>
  readAs(client, query, { pages: query.state.data?.pages ?? 1, fill: true });

/**
 * One more page of a list: its Load more and the return restore's replay
 * alike. A page that is here already is shown at once, and the promise waits
 * for the cards that take its place in the reserve.
 */
export async function loadMoreIssues(
  client: QueryClient,
  queryKey: QueryKey,
): Promise<void> {
  const query = held(client, queryKey);
  const data = query?.state.data;
  const paging = query && pagingOf(query);
  if (query === undefined || data === undefined || paging === undefined) return;
  if (!hasMoreIssues(data, paging)) return;
  // From what is committed rather than from what was last asked for, so a
  // second click while the first is still out asks for the same page.
  const pages = (data.pages ?? 1) + 1;
  if (
    data.next_cursor !== null &&
    data.items.length < pages * paging.pageSize
  ) {
    return readAs(client, query, { pages, fill: false });
  }
  asked.set(query, { pages, fill: false });
  const { isInvalidated, dataUpdatedAt, fetchStatus } = query.state;
  client.setQueryData<IssuePages>(
    queryKey,
    { ...data, pages },
    { updatedAt: dataUpdatedAt },
  );
  // Writing the entry says it is current, which this knows nothing about.
  if (isInvalidated) query.invalidate();
  // A read already out would land with one page fewer.
  if (data.next_cursor !== null || isInvalidated || fetchStatus !== "idle") {
    await fill(client, query);
  }
}

/** Once more what `isFillFailure` says went wrong, and no page deeper. */
export async function refillIssues(
  client: QueryClient,
  queryKey: QueryKey,
): Promise<void> {
  const query = held(client, queryKey);
  if (query !== undefined) await fill(client, query);
}

/**
 * Tops up every list on screen that holds fewer cards than it means to while
 * the server has more. A list that only lost cards has nothing in it to read
 * again (T-691), so this asks for the missing ones alone. A list being read
 * already comes back whole.
 */
export function fillShortLists(client: QueryClient, queryKey: QueryKey): void {
  for (const query of client
    .getQueryCache()
    .findAll({ queryKey, type: "active" }) as Held[]) {
    const paging = pagingOf(query);
    const { data, fetchStatus } = query.state;
    if (paging === undefined || data === undefined) continue;
    if (fetchStatus !== "idle" || data.next_cursor === null) continue;
    if (data.items.length >= heldAt(data.pages ?? 1, paging)) continue;
    // Said by the list, whose query holds the failure.
    fill(client, query).catch(() => {});
  }
}

const isPages = (data: unknown): data is IssuePages =>
  typeof data === "object" &&
  data !== null &&
  Array.isArray((data as { items?: unknown }).items);

/**
 * react-query's structural sharing, matching a list's cards by id rather than
 * by place (T-959). By place, a card landing on top lines every card below it
 * up against a different one, and each comes out a new object with nothing
 * changed, so every card under it draws its content again.
 */
export function shareIssuePages(oldData: unknown, newData: unknown): unknown {
  if (!isPages(oldData) || !isPages(newData)) {
    return replaceEqualDeep(oldData, newData);
  }
  const before = new Map(oldData.items.map((item) => [keyOf(item), item]));
  const shared = newData.items.map((item) => {
    const was = before.get(keyOf(item));
    return was === undefined ? item : replaceEqualDeep(was, item);
  });
  const items =
    shared.length === oldData.items.length &&
    shared.every((item, i) => item === oldData.items[i])
      ? oldData.items
      : shared;
  const { items: _oldItems, ...oldRest } = oldData;
  const { items: _newItems, ...newRest } = newData;
  const rest = replaceEqualDeep(oldRest, newRest);
  return rest === oldRest && items === oldData.items
    ? oldData
    : { ...rest, items };
}
