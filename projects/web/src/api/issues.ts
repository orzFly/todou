import {
  type QueryClient,
  queryOptions,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import type {
  InboxPage,
  IssueBulkCommand,
  IssueCounts,
  IssueListFilter,
  IssueListItem,
  IssueListPage,
  Label,
  Status,
  UserRef,
} from "@todou/shared";
import {
  enumValue,
  ISSUE_BULK_MAX_NUMBERS,
  ISSUE_LIST_PAGE_SIZE,
} from "@todou/shared";
import { useCallback } from "react";
import { z } from "zod";
import {
  afterEarlier,
  type CardChange,
  type DrawnChange,
  drawChange,
  settleChange,
  undrawChange,
} from "@/api/drawn-changes.ts";
import { whenLetGo } from "@/api/held-lists.ts";
import { inboxQuery } from "@/api/inbox.ts";
import {
  type IssuePages,
  LIST_PAGING,
  readIssuePages,
  shareIssuePages,
} from "@/api/issue-pages.ts";
import { issuesEntry } from "@/api/issues-cache.ts";
import { api } from "@/api/queries.ts";
import { invalidateSearchRefQueries } from "@/api/search-refs.ts";
import {
  patchUnreadTotals,
  unreadStatusOf,
  withCard,
} from "@/api/unread-totals.ts";
import {
  applyInvalidation,
  coalesceBatch,
  type Invalidation,
} from "@/api/useUserEvents.ts";
import { type FailureMessage, toastFailure } from "@/lib/failure-toast.ts";
import type { RefusedSave } from "@/lib/use-refused-save.tsx";

export const ID_CSV = /^\d+(,\d+)*$/;

/**
 * A param that is textual even when it looks numeric. The router parses the
 * query string before any schema sees it, so `?q=141` — a reader pasting a
 * card number — arrives as the number 141 and a bare `z.string()` throws
 * the whole route away (T-189).
 */
export const textParam = z.preprocess(
  (v) => (typeof v === "number" ? String(v) : v),
  z.string(),
);

/** URL search params for the list view — shareable filter state. */
export const issueSearchSchema = z.object({
  q: textParam.optional(),
  // "all" is explicit because the absence of the param means "open".
  category: z.enum(["open", "closed", "all"]).optional(),
  status: textParam.refine((v) => ID_CSV.test(v)).optional(),
  label: textParam.refine((v) => ID_CSV.test(v)).optional(),
  assignee: z.coerce.number().int().positive().optional(),
  sort: z.enum(["created", "updated", "number"]).optional(),
  order: z.enum(["asc", "desc"]).optional(),
  // Grouping is the default, so only the opt-out appears in the URL.
  group: z.enum(["none"]).optional(),
  // The trash (T-145) is a mode of the list route, not a route of its own —
  // so it is one param, and the same URL is shareable with whoever else may
  // see it. Present only when on.
  deleted: z.union([z.literal(true), z.literal(1), z.literal("1")]).optional(),
});
export type IssueSearch = z.infer<typeof issueSearchSchema>;

/**
 * The board's address (T-1190) is the list's, less the trash: what narrows a
 * board (`boardFilter`), and what only the list draws, its status, category,
 * order and grouping, which the board takes along for the way back to it.
 */
export const boardSearchSchema = issueSearchSchema.omit({ deleted: true });

/**
 * What a new issue is being opened to quote — the address only. The text
 * itself can be long, and putting a body someone else wrote in the address
 * bar would carry it into history, referrers and shared links; the page
 * fetches it from here instead, which also survives a reload.
 */
export const newIssueSearchSchema = z.object({
  /** The quoted content's project, which need not be the new card's. */
  quote_project: textParam.optional(),
  quote_issue: z.coerce.number().int().positive().optional(),
  /** Absent means the issue body itself is what is quoted. */
  quote_comment: z.coerce.number().int().positive().optional(),
  /**
   * The part of its text that is quoted (T-1299), as `from-to` offsets; absent
   * means all of it, and so does anything that is not a part.
   */
  quote_part: z
    .string()
    .regex(/^\d+-\d+$/)
    .optional()
    .catch(undefined),
  /** A macro to fill the title and body from (T-1002); the quote wins. */
  macro: z.coerce.number().int().positive().optional(),
});
export type NewIssueSearch = z.infer<typeof newIssueSearchSchema>;

/** GitHub-like defaults: open issues, most recently updated first. */
export function effectiveCategory(
  search: IssueSearch,
): "open" | "closed" | "all" {
  return search.category ?? "open";
}

export function effectiveSort(search: IssueSearch): {
  sort: "created" | "updated" | "number";
  order: "asc" | "desc";
} {
  return { sort: search.sort ?? "updated", order: search.order ?? "desc" };
}

/** Grouping applies only to the open-category view; T-88. */
export function effectiveGroup(search: IssueSearch): "status" | "none" {
  return search.group ?? "status";
}

/** Whether the list is a section per status, rather than one flat list. */
export function isGroupedList(search: IssueSearch): boolean {
  return (
    effectiveCategory(search) === "open" && effectiveGroup(search) === "status"
  );
}

type ListParams = {
  q?: string;
  category?: "open" | "closed";
  status?: number[];
  label?: number[];
  assignee?: number;
  sort?: "created" | "updated" | "number";
  order?: "asc" | "desc";
  deleted?: true;
};

/** URL search state → list API params, with the defaults applied. */
export function listParams(search: IssueSearch): ListParams {
  if (search.deleted) {
    // The trash comes back as one flat set the server orders by deletion
    // time. The category tabs, the status/label/assignee filters and the
    // sort controls all describe live work, so none of them is passed on.
    return { q: search.q, deleted: true };
  }
  const category = effectiveCategory(search);
  return {
    q: search.q,
    category: category === "all" ? undefined : category,
    status: csvToIds(search.status),
    label: csvToIds(search.label),
    assignee: search.assignee,
    ...effectiveSort(search),
  };
}

/**
 * What a flat list page under this search state actually filters on (T-279),
 * for the declaration its cache entry carries. Derived from `listParams`
 * rather than from the search state a second time, so the declaration cannot
 * drift from the request that filled the entry; `sort` and `order` are
 * dropped because reordering a set does not change who is in it.
 */
export function listFilter(search: IssueSearch): IssueListFilter {
  const { q, category, status, label, assignee, deleted } = listParams(search);
  return {
    ...(q === undefined ? {} : { q }),
    ...(category === undefined ? {} : { category }),
    ...(status === undefined ? {} : { status }),
    ...(label === undefined ? {} : { label }),
    ...(assignee === undefined ? {} : { assignee }),
    ...(deleted === undefined ? {} : { deleted }),
  };
}

/**
 * The same for one status group of the grouped view, whose query pins the
 * status and ignores the URL's multi-status filter (see `issueGroupQuery`).
 */
export function groupFilter(
  search: IssueSearch,
  statusId: number,
): IssueListFilter {
  return {
    status: [statusId],
    ...(search.q === undefined ? {} : { q: search.q }),
    ...(csvToIds(search.label) === undefined
      ? {}
      : { label: csvToIds(search.label) }),
    ...(search.assignee === undefined ? {} : { assignee: search.assignee }),
  };
}

export function csvToIds(csv?: string): number[] | undefined {
  if (!csv) return undefined;
  return csv.split(",").map(Number);
}

export function idsToCsv(ids: number[]): string | undefined {
  return ids.length === 0 ? undefined : ids.join(",");
}

export function toggleId(ids: number[], id: number): number[] {
  return ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
}

/**
 * One request of a list's paging. One of a page's length names no `limit`:
 * how long a page is belongs to the server.
 */
const listPage =
  (slug: string, params: ListParams) =>
  (cursor: string | undefined, limit: number) =>
    api.listIssues(slug, {
      ...params,
      ...(limit === ISSUE_LIST_PAGE_SIZE ? {} : { limit }),
      ...(cursor === undefined ? {} : { cursor }),
    });

export const issuesQuery = (slug: string, search: IssueSearch) =>
  queryOptions({
    ...issuesEntry(
      ["issues", slug, search],
      { kind: "page", filter: listFilter(search) },
      LIST_PAGING,
    ),
    structuralSharing: shareIssuePages,
    queryFn: (context): Promise<IssuePages> =>
      readIssuePages(context, LIST_PAGING, listPage(slug, listParams(search))),
  });

/**
 * Candidates for the editor's `#`/`T-` completion (T-161): the most recently
 * touched cards of one project, open and closed alike — a ref to a finished
 * card is as legitimate as one to a live card. Cached like the other
 * reference lookups, since completion fires on every keystroke.
 */
export const issueCompletionQuery = (slug: string) =>
  queryOptions({
    queryKey: ["issue-completion", slug],
    queryFn: () =>
      api.listIssues(slug, { sort: "updated", order: "desc", limit: 100 }),
    staleTime: 60_000,
  });

/**
 * What a project is working on right now, for the search box's peek at a
 * project named without a card number (T-263). Open only, because the peek
 * is an invitation to pick up live work rather than a history — and short,
 * because it shares one ten-row panel with everything else on offer.
 */
export const recentOpenIssuesQuery = (slug: string, limit: number) =>
  queryOptions({
    queryKey: ["issue-peek", slug, limit],
    queryFn: () =>
      api.listIssues(slug, {
        category: "open",
        sort: "updated",
        order: "desc",
        limit,
      }),
    staleTime: 60_000,
  });

/** Title/body search behind the same completion, for what the window misses. */
export const issueCompletionSearchQuery = (slug: string, q: string) =>
  queryOptions({
    queryKey: ["issue-completion", slug, "search", q],
    queryFn: () =>
      api.listIssues(slug, { q, sort: "updated", order: "desc", limit: 20 }),
    staleTime: 60_000,
  });

/**
 * One status group of the grouped list view (T-88): the group is its own
 * exact-status query, so each group paginates independently, board-style.
 * The URL's multi-status filter only decides which groups render — it is
 * deliberately absent here.
 */
export const issueGroupQuery = (
  slug: string,
  statusId: number,
  search: IssueSearch,
) =>
  queryOptions({
    // The {group} marker keys the cache under the ["issues", slug] prefix
    // (existing SSE/mutation invalidations cover it) and lets the status
    // mutation recognize status-scoped pages.
    ...issuesEntry(
      [
        "issues",
        slug,
        { group: statusId },
        {
          q: search.q,
          label: search.label,
          assignee: search.assignee,
          ...effectiveSort(search),
        },
      ],
      { kind: "page", filter: groupFilter(search, statusId) },
      LIST_PAGING,
    ),
    structuralSharing: shareIssuePages,
    queryFn: (context): Promise<IssuePages> =>
      readIssuePages(
        context,
        LIST_PAGING,
        listPage(slug, {
          status: [statusId],
          q: search.q,
          label: csvToIds(search.label),
          assignee: search.assignee,
          ...effectiveSort(search),
        }),
      ),
  });

/**
 * The status id a cached page is scoped to — {board: id} columns and
 * {group: id} list groups — or null for mixed-status (flat) pages.
 * Exported for tests.
 */
export function statusScopeOf(queryKey: readonly unknown[]): number | null {
  const marker = queryKey[2];
  if (typeof marker !== "object" || marker === null) return null;
  const scope =
    (marker as { board?: unknown }).board ??
    (marker as { group?: unknown }).group;
  return typeof scope === "number" ? scope : null;
}

/**
 * How many cards the filters keep, by status. Counts span both categories by
 * design — the list's tabs are drawn from them — so the category the list is
 * showing is deliberately absent. The trash is counted by its Keyword alone,
 * as it is listed (T-1137).
 *
 * Keyed under ["issues", slug] on purpose: every existing invalidation of
 * the list (mutations, SSE, reconnect) refreshes the tab counts with it.
 */
export const issueCountsQuery = (slug: string, search: IssueSearch) => {
  const { q, status, label, assignee } = search;
  const { category: _, ...filter } = listFilter(search);
  return queryOptions({
    ...issuesEntry(
      [
        "issues",
        slug,
        "counts",
        search.deleted ? { q, deleted: true } : { q, status, label, assignee },
      ],
      { kind: "counts", filter },
    ),
    queryFn: whenLetGo(() => api.getIssueCounts(slug, filter)),
  });
};

export const issueQuery = (slug: string, number: number) =>
  queryOptions({
    queryKey: ["issue", slug, number],
    queryFn: () => api.getIssue(slug, number),
  });

/** Pure cache patch, exported for tests. */
export function patchIssueStatus(
  page: IssueListPage,
  issueNumber: number,
  status: Status,
): IssueListPage {
  return {
    ...page,
    items: page.items.map((item: IssueListItem) =>
      item.number === issueNumber ? { ...item, status } : item,
    ),
  };
}

/** The inbox spans projects, so a row is named by slug and number together. */
export function patchInboxStatus(
  page: InboxPage,
  slug: string,
  issueNumber: number,
  status: Status,
): InboxPage {
  return {
    ...page,
    items: page.items.map((item) =>
      item.project.slug === slug && item.number === issueNumber
        ? { ...item, status }
        : item,
    ),
  };
}

/** Pure cache patches for status-scoped pages, exported for tests. */
export function removeIssue(
  page: IssueListPage,
  issueNumber: number,
): IssueListPage {
  return {
    ...page,
    items: page.items.filter((item) => item.number !== issueNumber),
  };
}

export function prependIssue(
  page: IssueListPage,
  item: IssueListItem,
): IssueListPage {
  // Never twice: a page read again since another client moved the card may
  // hold it already, and two rows under one key confuse React for good.
  return {
    ...page,
    items: [item, ...removeIssue(page, item.number).items],
  };
}

/**
 * Counts patch for an optimistic status move (exported for tests): the
 * per-status pair shifts by one, and open/closed follow when the move
 * crosses categories. A drained status keeps its 0 entry — the grouped
 * view already treats 0 as "don't render".
 */
export function patchCountsMove(
  counts: IssueCounts,
  from: Status,
  to: Status,
): IssueCounts {
  enumValue(from.category, "from.category");
  enumValue(to.category, "to.category");
  if (from.id === to.id) return counts;
  const by_status = { ...counts.by_status };
  const fromKey = String(from.id);
  const toKey = String(to.id);
  by_status[fromKey] = Math.max(0, (by_status[fromKey] ?? 0) - 1);
  by_status[toKey] = (by_status[toKey] ?? 0) + 1;
  const next = { ...counts, by_status };
  if (from.category !== to.category) {
    if (from.category === "open" || from.category === "closed") {
      next[from.category] = Math.max(0, next[from.category] - 1);
    }
    if (to.category === "open" || to.category === "closed") {
      next[to.category] += 1;
    }
  }
  return next;
}

function commandOf(change: CardChange["change"]): IssueBulkCommand {
  if (change.kind === "status") {
    return { type: "status", status_id: change.status.id };
  }
  if (change.kind === "label") {
    return change.add
      ? { type: "label_add", label_id: change.label.id }
      : { type: "label_remove", label_id: change.label.id };
  }
  return change.add
    ? { type: "assign", user_id: change.user.id }
    : { type: "unassign", user_id: change.user.id };
}

/** What a change writes on each card, by a name two of the same kind share. */
function placesOf({ slug, issueNumbers, change }: CardChange): string[] {
  const field =
    change.kind === "status"
      ? "status"
      : change.kind === "label"
        ? `label ${change.label.id}`
        : `assignee ${change.user.id}`;
  return issueNumbers.map((number) => `${slug}/${number} ${field}`);
}

type Tick = Exclude<CardChange["change"], { kind: "status" }>;
type CardFields = Pick<IssueListItem, "labels" | "assignees">;

const withItem = <T extends { id: number }>(all: T[], item: T, add: boolean) =>
  add
    ? all.some((one) => one.id === item.id)
      ? all
      : [...all, item]
    : all.filter((one) => one.id !== item.id);

/** A card with one label or one person put on it or taken off. */
function withTick<T extends CardFields>(card: T, change: Tick): T {
  return change.kind === "label"
    ? { ...card, labels: withItem(card.labels, change.label, change.add) }
    : { ...card, assignees: withItem(card.assignees, change.user, change.add) };
}

/** Every cache entry that may draw one of these cards, or count it. */
function drawnOn(
  queryClient: QueryClient,
  slug: string,
  issueNumbers: readonly number[],
) {
  return [
    ...queryClient.getQueriesData({ queryKey: ["issues", slug] }),
    ...queryClient.getQueriesData({ queryKey: inboxQuery.queryKey }),
    ...issueNumbers.flatMap((number) =>
      queryClient.getQueriesData({
        queryKey: issueQuery(slug, number).queryKey,
        exact: true,
      }),
    ),
  ];
}

/**
 * Writes one change into every copy of each card: the project's lists, the
 * inbox, and the open card itself. Each copy is changed from what it holds,
 * so a change drawn on top of another keeps it. Returns what puts back the
 * entries it wrote.
 */
function drawIssueChange(
  queryClient: QueryClient,
  { slug, issueNumbers, change }: CardChange,
): () => void {
  const before = drawnOn(queryClient, slug, issueNumbers);
  if (change.kind === "status") {
    for (const issueNumber of inServerOrder(queryClient, slug, issueNumbers)) {
      applyStatusMove(queryClient, slug, issueNumber, change.status);
    }
  } else {
    applyTick(queryClient, slug, issueNumbers, change);
  }
  const written = before.filter(
    ([key, data]) => queryClient.getQueryData(key) !== data,
  );
  return () => {
    for (const [key, data] of written) queryClient.setQueryData(key, data);
  };
}

/** Writes a label or an assignee change into every copy of each card. */
function applyTick(
  queryClient: QueryClient,
  slug: string,
  issueNumbers: readonly number[],
  change: Tick,
) {
  const wanted = new Set(issueNumbers);
  for (const [key, data] of queryClient.getQueriesData<
    IssueListPage | IssueCounts
  >({ queryKey: ["issues", slug] })) {
    if (!data || !("items" in data)) continue;
    if (!data.items.some((item) => wanted.has(item.number))) continue;
    queryClient.setQueryData(key, {
      ...data,
      items: data.items.map((item) =>
        wanted.has(item.number) ? withTick(item, change) : item,
      ),
    });
  }
  const mine = (item: InboxPage["items"][number]) =>
    item.project.slug === slug && wanted.has(item.number);
  const inbox = queryClient.getQueryData(inboxQuery.queryKey);
  if (inbox?.items.some(mine)) {
    queryClient.setQueryData(inboxQuery.queryKey, {
      ...inbox,
      items: inbox.items.map((item) =>
        mine(item) ? withTick(item, change) : item,
      ),
    });
  }
  for (const number of issueNumbers) {
    queryClient.setQueryData(
      issueQuery(slug, number).queryKey,
      (card) => card && withTick(card, change),
    );
  }
}

/**
 * Stops the reads that would land on top of a change about to be drawn. The
 * card's own is left alone while there is no card yet: a page waiting for it
 * would take the cancelled read for a failure.
 */
async function cancelReads(
  queryClient: QueryClient,
  slug: string,
  issueNumbers: readonly number[],
) {
  const wanted = new Set<unknown>(issueNumbers);
  await queryClient.cancelQueries({ queryKey: ["issues", slug] });
  await queryClient.cancelQueries({ queryKey: inboxQuery.queryKey });
  await queryClient.cancelQueries({
    queryKey: ["issue", slug],
    predicate: (query) =>
      wanted.has(query.queryKey[2]) && query.state.data !== undefined,
  });
}

/**
 * The one way a page changes a card's status, labels or assignees (T-1120):
 * from its row, the card's own page, the inbox, a selection or the board.
 *
 * Drawn at once, everywhere the card is shown. The pickers stay open across
 * toggles, and left to the refetch the second of two quick ones would be
 * decided on a card without the first (T-533). What is sent says only what
 * changed, never the whole set, so that two of them can pass each other on
 * the way, and one refused takes nothing else along.
 */
export function useCardChange<V, R>({
  send,
  changeOf,
  failure,
  staleAfter,
}: {
  send: (vars: V) => Promise<R>;
  changeOf: (vars: V) => CardChange;
  failure: (vars: V) => FailureMessage;
  /** What the project's lists have to read again; undefined is all of it. */
  staleAfter?: (vars: V, answer: R) => Invalidation | undefined;
}) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: V) =>
      afterEarlier(queryClient, placesOf(changeOf(vars)), () => send(vars)),
    onMutate: async (vars: V): Promise<DrawnChange> => {
      const what = changeOf(vars);
      await cancelReads(queryClient, what.slug, what.issueNumbers);
      return drawChange(queryClient, what, () =>
        drawIssueChange(queryClient, what),
      );
    },
    onError: (error, vars, drawn) => {
      if (drawn) undrawChange(queryClient, drawn);
      toastFailure(failure(vars), error);
    },
    onSettled: (answer, error, vars, drawn) => {
      const { slug, issueNumbers } = changeOf(vars);
      const lists: Invalidation = (error === null
        ? staleAfter?.(vars, answer as R)
        : undefined) ?? { key: ["issues", slug], scope: "refetch" };
      if (lists.scope !== "refetch") {
        // The verdict speaks for the lists on screen. The others are read
        // when they are next opened, whatever it would make of them.
        queryClient.invalidateQueries({
          queryKey: lists.key,
          type: "inactive",
          refetchType: "none",
        });
      }
      const now = settleChange(queryClient, drawn, [
        lists,
        { key: inboxQuery.queryKey, scope: "refetch" },
        { key: ["user-issues"], scope: "refetch" },
        ...issueNumbers.flatMap((number): Invalidation[] => [
          { key: issueQuery(slug, number).queryKey, scope: "refetch" },
          { key: ["timeline", slug, number], scope: "refetch" },
        ]),
      ]);
      for (const read of coalesceBatch(now)) {
        applyInvalidation(queryClient, read);
      }
    },
  });
}

/** Optimistic inline status change from the list, the inbox and the card. */
export function useIssueStatusMutation() {
  return useCardChange({
    send: (vars: { slug: string; issueNumber: number; status: Status }) =>
      api.updateIssue(vars.slug, vars.issueNumber, {
        status_id: vars.status.id,
      }),
    changeOf: ({ slug, issueNumber, status }) => ({
      slug,
      issueNumbers: [issueNumber],
      change: { kind: "status", status },
    }),
    failure: () => "Couldn't change the status",
  });
}

/**
 * One change to one card or to several at once (T-707, T-775). One request
 * per `ISSUE_BULK_MAX_NUMBERS` cards, and the server applies each all or
 * nothing, so a failure has no half-moved cards to keep and the whole
 * change goes back.
 */
export function useIssueChangeMutation() {
  return useCardChange({
    send: async ({ slug, issueNumbers, change }: CardChange) => {
      const command = commandOf(change);
      for (let i = 0; i < issueNumbers.length; i += ISSUE_BULK_MAX_NUMBERS) {
        await api.bulkIssueCommands(slug, {
          numbers: issueNumbers.slice(i, i + ISSUE_BULK_MAX_NUMBERS),
          commands: [command],
        });
      }
    },
    changeOf: (vars) => vars,
    failure: ({ issueNumbers: { length }, change }) =>
      length > 1
        ? `Couldn't update ${length} issues`
        : `Couldn't change the ${
            change.kind === "status" ? "status" : `${change.kind}s`
          }`,
    staleAfter: ({ slug, issueNumbers, change }) =>
      change.kind === "status"
        ? rowMoves(
            slug,
            issueNumbers.map((number) => ({
              number,
              statusId: change.status.id,
            })),
          )
        : undefined,
  });
}

/**
 * The order to apply a bulk status move in, so the cards stand as the refetch
 * will draw them (T-941): each one lands on top of the last, so the one the
 * server puts lowest goes first. A request stamps every card it moves with one
 * time and a column breaks that tie by id, highest on top; a later request's
 * cards are newer, so they go after. Drawn the other way round, a board's
 * dropped cards swapped places a frame or two after landing.
 */
function inServerOrder(
  queryClient: QueryClient,
  slug: string,
  issueNumbers: readonly number[],
): number[] {
  const ids = new Map<number, number>();
  for (const [, data] of queryClient.getQueriesData<
    IssueListPage | IssueCounts
  >({ queryKey: ["issues", slug] })) {
    if (!data || !("items" in data)) continue;
    for (const item of data.items) ids.set(item.number, item.id);
  }
  const order: number[] = [];
  for (let i = 0; i < issueNumbers.length; i += ISSUE_BULK_MAX_NUMBERS) {
    const request = issueNumbers.slice(i, i + ISSUE_BULK_MAX_NUMBERS);
    order.push(
      ...request.sort((a, b) => (ids.get(a) ?? 0) - (ids.get(b) ?? 0)),
    );
  }
  return order;
}

/**
 * One optimistic move, written into the cache as it stands now rather than
 * into a snapshot, so a bulk move can apply it card after card and each
 * application sees the last.
 */
function applyStatusMove(
  queryClient: QueryClient,
  slug: string,
  issueNumber: number,
  status: Status,
) {
  const entries = queryClient.getQueriesData<IssueListPage | IssueCounts>({
    queryKey: ["issues", slug],
  });
  // The pre-move row, from whichever page holds it: its old status
  // drives the counts patch and the source-group removal below.
  let moved: IssueListItem | undefined;
  for (const [, data] of entries) {
    if (data && "items" in data) {
      moved = data.items.find((i) => i.number === issueNumber);
      if (moved) break;
    }
  }
  for (const [key, data] of entries) {
    if (!data || unreadStatusOf(key) !== null) continue;
    if (!("items" in data)) {
      // Counts page: keep the group headers and segment totals in step.
      if (moved) {
        queryClient.setQueryData(
          key,
          patchCountsMove(data, moved.status, status),
        );
      }
      continue;
    }
    const scope = statusScopeOf(key);
    if (scope === null) {
      // Mixed-status (flat) page: the row stays, only its pill changes.
      queryClient.setQueryData(
        key,
        patchIssueStatus(data, issueNumber, status),
      );
    } else if (scope === status.id && moved) {
      // Target group/column of the move (any cached filter variant).
      if (moved.status.id !== status.id) {
        queryClient.setQueryData(key, prependIssue(data, { ...moved, status }));
      }
    } else if (scope !== status.id) {
      queryClient.setQueryData(key, removeIssue(data, issueNumber));
    }
  }
  const card = moved;
  if (card !== undefined && card.status.id !== status.id) {
    patchUnreadTotals(queryClient, slug, (total, statusId) =>
      statusId === card.status.id
        ? withCard(total, card, -1)
        : statusId === status.id
          ? withCard(total, card, 1)
          : total,
    );
  }
  // The inbox shows the pill too (T-561). The row stays put: whether a
  // closed card still belongs there is the server's call on refetch.
  const inbox = queryClient.getQueryData(inboxQuery.queryKey);
  if (inbox) {
    queryClient.setQueryData(
      inboxQuery.queryKey,
      patchInboxStatus(inbox, slug, issueNumber, status),
    );
  }
  queryClient.setQueryData(
    issueQuery(slug, issueNumber).queryKey,
    (card) => card && { ...card, status },
  );
}

/**
 * What settled moves ask of the project's lists (T-691). A broad refetch here
 * re-read every column of the board, one request each, to learn that two of
 * them changed. A move names only the status, so each row's verdict is the
 * same one the change feed would give it (T-279): the column holding the card
 * refetches, a column it left whose optimistic copy already dropped it does
 * not.
 *
 * For a move that was made. A failed one has no row to judge with, and the
 * rollback may have restored a page that the server moved anyway, so it keeps
 * the broad refetch.
 */
export const rowMoves = (
  slug: string,
  rows: readonly { number: number; statusId: number }[],
): Invalidation => ({
  key: ["issues", slug],
  scope: {
    issueRows: rows.map((row) => ({
      verdict: "fields",
      number: row.number,
      row: { kind: "fields", status_id: row.statusId },
    })),
  },
});

/**
 * Everything a delete or a restore can move: the card itself, every list and
 * count page of the project (the trash is one of them), and the inbox, which
 * a deleted card drops straight out of.
 */
function invalidateAfterTrashMove(
  queryClient: ReturnType<typeof useQueryClient>,
  slug: string,
  issueNumber: number,
  refs = true,
): void {
  queryClient.invalidateQueries({ queryKey: ["issues", slug] });
  queryClient.invalidateQueries({ queryKey: ["issue", slug, issueNumber] });
  queryClient.invalidateQueries({ queryKey: ["inbox"] });
  if (refs) {
    // Search needs a current destination. Already rendered rich links keep
    // their session snapshot rather than restarting decoration requests.
    void invalidateSearchRefQueries(queryClient, { slug, issueNumber });
  }
}

/** Move an issue to the trash (T-145). */
export function useDeleteIssueMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: { slug: string; issueNumber: number }) =>
      api.deleteIssue(vars.slug, vars.issueNumber),
    onError: (error) =>
      toastFailure("Couldn't move the issue to the trash", error),
    onSettled: (_data, _error, vars) =>
      invalidateAfterTrashMove(queryClient, vars.slug, vars.issueNumber),
  });
}

export function useRestoreIssueMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: { slug: string; issueNumber: number }) =>
      api.restoreIssue(vars.slug, vars.issueNumber),
    onError: (error) => toastFailure("Couldn't restore the issue", error),
    onSettled: (_data, _error, vars) =>
      invalidateAfterTrashMove(queryClient, vars.slug, vars.issueNumber),
  });
}

/**
 * Both ends of a block edge move when one does, and either end may be a card
 * from another project — so the card, every list and the inbox are refetched
 * rather than patched. The badge is read off the card's own response, and a
 * cache patched by hand here would be the one place it could disagree.
 *
 * Exported for the new-issue page, which declares a card's edges after the
 * card it hangs them on has been created (T-458) and so has no mutation of
 * its own to settle.
 */
export function invalidateAfterBlock(
  queryClient: ReturnType<typeof useQueryClient>,
  slug: string,
  issueNumber: number,
): void {
  queryClient.invalidateQueries({ queryKey: ["issue", slug, issueNumber] });
  queryClient.invalidateQueries({ queryKey: ["issues"] });
  queryClient.invalidateQueries({ queryKey: ["inbox"] });
  queryClient.invalidateQueries({
    queryKey: ["timeline", slug, issueNumber],
  });
}

/** Declare that one card waits for another (T-377). */
export function useAddBlockMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    // The two directions answer with differently named fields, and neither is
    // read here: the invalidation below refetches the card, which is where
    // every surface reads its edges from.
    mutationFn: async (vars: {
      slug: string;
      issueNumber: number;
      direction: "blocked_by" | "blocks";
      ref: string;
    }): Promise<void> => {
      if (vars.direction === "blocked_by") {
        await api.addIssueBlockedBy(vars.slug, vars.issueNumber, vars.ref);
        return;
      }
      await api.addIssueBlocks(vars.slug, vars.issueNumber, vars.ref);
    },
    onSettled: (_data, _error, vars) =>
      invalidateAfterBlock(queryClient, vars.slug, vars.issueNumber),
  });
}

export function useRemoveBlockMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: {
      slug: string;
      issueNumber: number;
      direction: "blocked_by" | "blocks";
      edgeId: number;
    }) =>
      vars.direction === "blocked_by"
        ? api.removeIssueBlockedBy(vars.slug, vars.issueNumber, vars.edgeId)
        : api.removeIssueBlocks(vars.slug, vars.issueNumber, vars.edgeId),
    onError: (error) => toastFailure("Couldn't remove the block", error),
    onSettled: (_data, _error, vars) =>
      invalidateAfterBlock(queryClient, vars.slug, vars.issueNumber),
  });
}

/**
 * What a move would do, without doing it. Keyed on the destination so
 * switching projects in the dialog re-previews rather than showing the
 * previous answer.
 */
export function movePreviewQuery(
  slug: string,
  issueNumber: number,
  toProject: string | null,
) {
  return queryOptions({
    queryKey: ["move-preview", slug, issueNumber, toProject],
    queryFn: () =>
      api.moveIssue(slug, issueNumber, {
        to_project: toProject as string,
        dry_run: true,
      }),
    enabled: toProject !== null,
    // A preview the user is about to act on: never served stale.
    staleTime: 0,
  });
}

/**
 * Move an issue to another project (T-231). `refused` is the dialog's, where a
 * move that is refused is said while that dialog is open.
 */
export function useMoveIssueMutation(
  refused: Pick<RefusedSave<never>, "sending" | "refuse">,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: {
      slug: string;
      issueNumber: number;
      toProject: string;
    }) =>
      api.moveIssue(vars.slug, vars.issueNumber, {
        to_project: vars.toProject,
        dry_run: false,
      }),
    onMutate: refused.sending,
    onError: (error, vars, sent) =>
      refused.refuse(
        sent,
        `Couldn't move the issue to ${vars.toProject}`,
        error,
      ),
    onSettled: (result, _error, vars) => {
      // Both ends move: refresh the affected pages and search destinations.
      invalidateAfterTrashMove(queryClient, vars.slug, vars.issueNumber, false);
      if (result) {
        invalidateAfterTrashMove(
          queryClient,
          result.moved_to.slug,
          result.moved_to.number as number,
          false,
        );
      }
      // Historical slug and numeric project-id addresses cannot all be
      // enumerated here. A move invalidates both known ends and any older
      // address that can redirect through them.
      void invalidateSearchRefQueries(queryClient);
    },
  });
}

/** What the label and assignee pickers do on a card of this project. */
export function useCardTicks(
  slug: string,
  members: readonly { user: UserRef }[],
) {
  const { mutate } = useIssueChangeMutation();
  const onToggleLabel = useCallback(
    (card: Pick<IssueListItem, "number" | "labels">, label: Label) =>
      mutate({
        slug,
        issueNumbers: [card.number],
        change: {
          kind: "label",
          label,
          add: !card.labels.some((l) => l.id === label.id),
        },
      }),
    [mutate, slug],
  );
  const onToggleAssignee = useCallback(
    (card: Pick<IssueListItem, "number" | "assignees">, userId: number) => {
      const assigned = card.assignees.find((u) => u.id === userId);
      const user = assigned ?? members.find((m) => m.user.id === userId)?.user;
      if (user === undefined) return;
      mutate({
        slug,
        issueNumbers: [card.number],
        change: { kind: "assignee", user, add: assigned === undefined },
      });
    },
    [mutate, members, slug],
  );
  return { onToggleLabel, onToggleAssignee };
}
