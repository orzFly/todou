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
  type QueryClient,
  type QueryFunctionContext,
  type QueryKey,
  replaceEqualDeep,
} from "@tanstack/react-query";
import { ISSUE_LIST_MAX_LIMIT, type IssueListItem } from "@todou/shared";

/** A list that spans projects says on each card which one it is in. */
type Listed = IssueListItem & { project?: { id: number } };

type Page<T> = { items: T[]; next_cursor: string | null };

export type IssuePages<T extends Listed = IssueListItem> = Page<T> & {
  /** How many pages `items` came from; absent means one. */
  pages?: number;
};

/** Each project's database numbers its cards on its own. */
const keyOf = ({ id, project }: Listed) =>
  project === undefined ? id : `${project.id}/${id}`;

/**
 * How deep each list has been asked to read, beside its cache entry rather
 * than in it: a Load more has to raise it before the fetch that honours it,
 * and writing the entry itself would clear the `isInvalidated` flag the
 * query function decides on. Keyed by the `Query` so the depth is collected
 * with the entry it describes.
 */
const wanted = new WeakMap<object, number>();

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
 */
export async function readIssuePages<T extends Listed>(
  context: QueryFunctionContext,
  pageSize: number,
  read: (cursor: string | undefined, limit: number) => Promise<Page<T>>,
): Promise<IssuePages<T>> {
  const query = held<T>(context.client, context.queryKey);
  const data = query?.state.data;
  const want = Math.max(1, (query && wanted.get(query)) ?? data?.pages ?? 1);
  // One page onto what is on screen, when what is on screen is still
  // current. After a change it is not: a card may have moved up out of the
  // pages already read, and appending from the old cursor would leave the gap
  // it left behind.
  if (
    query !== undefined &&
    data !== undefined &&
    !query.state.isInvalidated &&
    data.next_cursor !== null &&
    (data.pages ?? 1) === want - 1
  ) {
    const next = await read(data.next_cursor, pageSize);
    return {
      items: withoutRepeats([...data.items, ...next.items]),
      next_cursor: next.next_cursor,
      pages: want,
    };
  }
  // From the top, each cursor taken from the answer this pass just read, so
  // the pages join up however the list changed since last time. As many pages
  // to a request as the server answers with: this pass runs on every change
  // to a card the list holds.
  const perRequest = Math.max(1, Math.floor(ISSUE_LIST_MAX_LIMIT / pageSize));
  const items: T[] = [];
  let cursor: string | undefined;
  let next_cursor: string | null = null;
  let pages = 0;
  while (pages < want) {
    if (pages > 0) context.signal.throwIfAborted();
    const ask = Math.min(want - pages, perRequest);
    const page = await read(cursor, ask * pageSize);
    items.push(...page.items);
    next_cursor = page.next_cursor;
    if (next_cursor === null) {
      pages += Math.max(1, Math.ceil(page.items.length / pageSize));
      break;
    }
    pages += ask;
    cursor = next_cursor;
  }
  return { items: withoutRepeats(items), next_cursor, pages };
}

/**
 * One more page of a list: its Load more and the return restore's replay
 * alike. The fetch it starts replaces one already in flight, so a change-feed
 * refetch landing meanwhile cannot drop the page; the promise then settles
 * with whichever fetch finally brought it. A failure leaves the list as it
 * was and rejects.
 */
export async function loadMoreIssues(
  client: QueryClient,
  queryKey: QueryKey,
): Promise<void> {
  const query = held(client, queryKey);
  const data = query?.state.data;
  if (query === undefined || data === undefined || data.next_cursor === null) {
    return;
  }
  // From what is committed rather than from what was last asked for, so a
  // second click while the first is still out asks for the same page.
  wanted.set(query, (data.pages ?? 1) + 1);
  try {
    await client.refetchQueries(
      { queryKey, exact: true },
      { throwOnError: true },
    );
  } catch (error) {
    wanted.set(query, query.state.data?.pages ?? 1);
    throw error;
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
