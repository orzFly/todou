import {
  notifyManager,
  type Query,
  type QueryClient,
  queryOptions,
  replaceEqualDeep,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import type {
  IssueCounts,
  IssueListItem,
  IssueListPage,
  Status,
} from "@todou/shared";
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
export const BOARD_PAGE_SIZE = 100;

/**
 * Every page a column has read, in its one cache entry (T-813). Keeping them
 * together is what lets the optimistic patches and the change feed's verdicts,
 * all of which walk `items`, reach a card on the fifth page exactly as they
 * reach one on the first.
 */
export type BoardColumnPage = IssueListPage & {
  /** How many server pages `items` came from; absent means one. */
  pages?: number;
};

/**
 * The counts the board's column headers read: the whole project, the same
 * entry the list page uses while it has no filters.
 */
const BOARD_COUNTS: IssueSearch = {};
export const boardCountsQuery = (slug: string) =>
  issueCountsQuery(slug, BOARD_COUNTS);

/**
 * How deep each column has been asked to read, beside its cache entry rather
 * than in it: a Load more has to raise it before the fetch that honours it,
 * and writing the entry itself would clear the `isInvalidated` flag the
 * query function decides on. Keyed by the `Query` so the depth is collected
 * with the entry it describes.
 */
const wanted = new WeakMap<Query<BoardColumnPage>, number>();

function columnPage(slug: string, statusId: number, cursor?: string) {
  return api.listIssues(slug, {
    status: [statusId],
    limit: BOARD_PAGE_SIZE,
    sort: "updated",
    order: "desc",
    ...(cursor === undefined ? {} : { cursor }),
  });
}

/** The first copy of each card wins; React keys a column by card id. */
function withoutRepeats(items: IssueListItem[]): IssueListItem[] {
  const seen = new Set<number>();
  return items.filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

const isColumnPage = (data: unknown): data is BoardColumnPage =>
  typeof data === "object" &&
  data !== null &&
  Array.isArray((data as { items?: unknown }).items);

/**
 * react-query's structural sharing, matching a column's cards by id rather
 * than by place (T-959). By place, a card landing on top lines every card
 * below it up against a different one, and each comes out a new object with
 * nothing changed, so every card under it draws its content again.
 */
export function shareColumnPage(oldData: unknown, newData: unknown): unknown {
  if (!isColumnPage(oldData) || !isColumnPage(newData)) {
    return replaceEqualDeep(oldData, newData);
  }
  const before = new Map(oldData.items.map((item) => [item.id, item]));
  const shared = newData.items.map((item) => {
    const held = before.get(item.id);
    return held === undefined ? item : replaceEqualDeep(held, item);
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

export const boardColumnQuery = (slug: string, statusId: number) =>
  queryOptions({
    ...issuesEntry(["issues", slug, { board: statusId }], {
      kind: "page",
      filter: { status: [statusId] },
    }),
    structuralSharing: shareColumnPage,
    queryFn: async (context): Promise<BoardColumnPage> => {
      // `signal` is read only between pages, never up front. Reading it tells
      // react-query to cancel this fetch whenever its last observer leaves,
      // and StrictMode's remount does exactly that while the first page is
      // out: the page went out twice, in one batch.
      const { client, queryKey } = context;
      const query = client
        .getQueryCache()
        .find<BoardColumnPage>({ queryKey, exact: true });
      const held = query?.state.data;
      const want = Math.max(
        1,
        (query && wanted.get(query)) ?? held?.pages ?? 1,
      );
      // One page onto what is on screen, when what is on screen is still
      // current. After a change it is not: a card may have moved up out of
      // the pages already read, and appending from the old cursor would
      // leave the gap it left behind.
      if (
        query !== undefined &&
        held !== undefined &&
        !query.state.isInvalidated &&
        held.next_cursor !== null &&
        (held.pages ?? 1) === want - 1
      ) {
        const next = await columnPage(slug, statusId, held.next_cursor);
        return {
          items: withoutRepeats([...held.items, ...next.items]),
          next_cursor: next.next_cursor,
          pages: want,
        };
      }
      // From the top, each cursor taken from the page this pass just read,
      // so the pages join up however the column changed since last time.
      const items: IssueListItem[] = [];
      let cursor: string | undefined;
      let next_cursor: string | null = null;
      let pages = 0;
      while (pages < want) {
        if (pages > 0) context.signal.throwIfAborted();
        const page = await columnPage(slug, statusId, cursor);
        items.push(...page.items);
        next_cursor = page.next_cursor;
        pages += 1;
        if (next_cursor === null) break;
        cursor = next_cursor;
      }
      return { items: withoutRepeats(items), next_cursor, pages };
    },
  });

/**
 * One more page of a column: the board's Load more and the return restore's
 * replay alike. The fetch it starts replaces one already in flight, so a
 * change-feed refetch landing meanwhile cannot drop the page; the promise
 * then settles with whichever fetch finally brought it. A failure leaves the
 * column as it was and rejects.
 */
export async function loadMoreBoardColumn(
  client: QueryClient,
  slug: string,
  statusId: number,
): Promise<void> {
  const { queryKey } = boardColumnQuery(slug, statusId);
  const query = client
    .getQueryCache()
    .find<BoardColumnPage>({ queryKey, exact: true });
  const held = query?.state.data;
  if (query === undefined || held === undefined || held.next_cursor === null) {
    return;
  }
  // From what is committed rather than from what was last asked for, so a
  // second click while the first is still out asks for the same page.
  wanted.set(query, (held.pages ?? 1) + 1);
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
        // The headers count from here (T-813), and the settle below will not
        // refetch it: it judges the counts against the copy just moved, which
        // already carries the new status.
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
