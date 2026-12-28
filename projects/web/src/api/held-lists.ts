/**
 * A list that keeps still while the reader aims at something in it (T-1158).
 *
 * The heads of its groups stand where the rows above them leave them, and in
 * the inbox the groups change places as well, so that a change by anybody else
 * puts another group's Mark read under a mouse that has not moved. While the
 * list is held, what the server says of it is asked for as ever, and kept: the
 * answer is written once the list is let go, with nothing left to wait for.
 *
 * Kept from the cache and not from the drawing of it, so that what the reader
 * does meanwhile, which is written there ahead of the server, is drawn at once
 * and by itself.
 */

import {
  partialMatchKey,
  type QueryClient,
  type QueryFunctionContext,
  type QueryKey,
} from "@tanstack/react-query";

type Hold = {
  /** What the list is drawn from, by prefix. */
  keys: readonly QueryKey[];
  over: Promise<void>;
};

/**
 * What a project's lists and its board are drawn from. Who watches a card
 * stands in its row, which may take one line more for it.
 */
export const projectLists = (slug: string): QueryKey[] => [
  ["issues", slug],
  ["statuses", slug],
  ["watchers", slug],
];

/** What the inbox is. */
export const INBOX_LISTS: readonly QueryKey[] = [
  ["inbox"],
  ["statuses"],
  ["watchers"],
];

const holds = new WeakMap<QueryClient, Hold>();

/** Holds what is read under these keys. Returns what lets it go. */
export function holdLists(
  client: QueryClient,
  keys: readonly QueryKey[],
): () => void {
  let end = () => {};
  const over = new Promise<void>((resolve) => {
    end = resolve;
  });
  const hold = { keys, over };
  holds.set(client, hold);
  return () => {
    if (holds.get(client) === hold) holds.delete(client);
    end();
  };
}

/**
 * Until an answer for this entry may be written; undefined where it may be
 * already. One with nothing in it yet waits for nobody: it is another list
 * than the one that was held.
 */
export function heldUntil(
  client: QueryClient,
  queryKey: QueryKey,
): Promise<void> | undefined {
  const hold = holds.get(client);
  if (hold === undefined) return undefined;
  if (!hold.keys.some((key) => partialMatchKey(queryKey, key))) {
    return undefined;
  }
  return client.getQueryData(queryKey) === undefined ? undefined : hold.over;
}

/**
 * A `queryFn` whose answer waits while the list it is of is held, a failure
 * too: the notice of one stands over the list, and pushes it down.
 */
export const whenLetGo =
  <T>(read: () => Promise<T>) =>
  async ({
    client,
    queryKey,
  }: Pick<QueryFunctionContext, "client" | "queryKey">): Promise<T> => {
    try {
      return await read();
    } finally {
      await heldUntil(client, queryKey);
    }
  };
