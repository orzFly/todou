import {
  notifyManager,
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
import { z } from "zod";
import { inboxQuery } from "@/api/inbox.ts";
import {
  type IssuePages,
  readIssuePages,
  shareIssuePages,
} from "@/api/issue-pages.ts";
import { issuesEntry } from "@/api/issues-cache.ts";
import { api } from "@/api/queries.ts";
import { invalidateSearchRefQueries } from "@/api/search-refs.ts";
import { applyInvalidation } from "@/api/useUserEvents.ts";
import { toastFailure } from "@/lib/failure-toast.ts";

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
 * One request of a list's paging. The first page names no `limit`: how long a
 * page is belongs to the server.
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
    ...issuesEntry(["issues", slug, search], {
      kind: "page",
      filter: listFilter(search),
    }),
    structuralSharing: shareIssuePages,
    queryFn: (context): Promise<IssuePages> =>
      readIssuePages(
        context,
        ISSUE_LIST_PAGE_SIZE,
        listPage(slug, listParams(search)),
      ),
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
    ),
    structuralSharing: shareIssuePages,
    queryFn: (context): Promise<IssuePages> =>
      readIssuePages(
        context,
        ISSUE_LIST_PAGE_SIZE,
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
 * Keyed under ["issues", slug] on purpose: every existing invalidation of
 * the list (mutations, SSE, reconnect) refreshes the tab counts with it.
 */
export const issueCountsQuery = (slug: string, search: IssueSearch) =>
  queryOptions({
    ...issuesEntry(
      [
        "issues",
        slug,
        "counts",
        {
          q: search.q,
          status: search.status,
          label: search.label,
          assignee: search.assignee,
        },
      ],
      {
        kind: "counts",
        // Counts span both categories by design — the tabs are drawn from
        // them — so the category the list is showing is deliberately absent.
        filter: {
          ...(search.q === undefined ? {} : { q: search.q }),
          ...(csvToIds(search.status) === undefined
            ? {}
            : { status: csvToIds(search.status) }),
          ...(csvToIds(search.label) === undefined
            ? {}
            : { label: csvToIds(search.label) }),
          ...(search.assignee === undefined
            ? {}
            : { assignee: search.assignee }),
        },
      },
    ),
    queryFn: () =>
      api.getIssueCounts(slug, {
        q: search.q,
        status: csvToIds(search.status),
        label: csvToIds(search.label),
        assignee: search.assignee,
      }),
  });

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

/** Optimistic inline status change from the list/board views. */
export function useIssueStatusMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: { slug: string; issueNumber: number; status: Status }) =>
      api.updateIssue(vars.slug, vars.issueNumber, {
        status_id: vars.status.id,
      }),
    onMutate: async (vars) => {
      const context = await snapshotStatusMove(queryClient, vars.slug);
      // One notification for every page written, as a bulk move's (T-959):
      // the row leaves one group and stands in the other in the same render.
      notifyManager.batch(() =>
        applyStatusMove(queryClient, vars.slug, vars.issueNumber, vars.status),
      );
      return context;
    },
    onError: (error, _vars, context) => {
      restoreStatusMove(queryClient, context);
      toastFailure("Couldn't change the status", error);
    },
    onSettled: (_data, _error, vars) =>
      invalidateAfterStatusMove(queryClient, vars.slug, [vars.issueNumber]),
  });
}

/** One change applied to every card of a selection (T-707, T-775). */
export type BulkChange =
  | { kind: "status"; status: Status }
  | { kind: "label"; label: Label; add: boolean }
  | { kind: "assignee"; user: UserRef; add: boolean };

function commandOf(change: BulkChange): IssueBulkCommand {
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

/** A row's labels or assignees after `change`, for the optimistic patch. */
function rowPatchOf(
  row: IssueListItem,
  change: Exclude<BulkChange, { kind: "status" }>,
): Partial<Pick<IssueListItem, "labels" | "assignees">> {
  if (change.kind === "label") {
    const rest = row.labels.filter((l) => l.id !== change.label.id);
    return { labels: change.add ? [...rest, change.label] : rest };
  }
  const rest = row.assignees.filter((u) => u.id !== change.user.id);
  return { assignees: change.add ? [...rest, change.user] : rest };
}

/**
 * Writes one change into every list page holding each card, from the row as
 * it stands in that page, so the set a burst of toggles builds on is the
 * one already on screen.
 */
function applyRowChange(
  queryClient: QueryClient,
  slug: string,
  issueNumbers: readonly number[],
  change: Exclude<BulkChange, { kind: "status" }>,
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
        wanted.has(item.number)
          ? { ...item, ...rowPatchOf(item, change) }
          : item,
      ),
    });
  }
}

/**
 * One change for several cards at once (T-707, T-775): the list's and the
 * board's multi-select. One request per `ISSUE_BULK_MAX_NUMBERS` cards, and
 * the server applies each all or nothing, so a failure has no half-moved
 * cards to keep and the whole optimistic patch goes back.
 *
 * Shares the `issue-row` mutation key with the single-card pickers: the bulk
 * pickers stay open across toggles too, and only the last write of a burst
 * may refetch, or an earlier refetch paints a later toggle back out.
 */
export function useBulkIssueMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["issue-row", "bulk"],
    mutationFn: async (vars: {
      slug: string;
      issueNumbers: readonly number[];
      change: BulkChange;
    }) => {
      const command = commandOf(vars.change);
      for (
        let i = 0;
        i < vars.issueNumbers.length;
        i += ISSUE_BULK_MAX_NUMBERS
      ) {
        await api.bulkIssueCommands(vars.slug, {
          numbers: vars.issueNumbers.slice(i, i + ISSUE_BULK_MAX_NUMBERS),
          commands: [command],
        });
      }
    },
    onMutate: async (vars) => {
      const context = await snapshotStatusMove(queryClient, vars.slug);
      const { change } = vars;
      // One notification for every page written (T-959). Each write notifies
      // in a task of its own, and a board would draw the move once for each.
      notifyManager.batch(() => {
        if (change.kind === "status") {
          const order = inServerOrder(
            queryClient,
            vars.slug,
            vars.issueNumbers,
          );
          for (const issueNumber of order) {
            applyStatusMove(queryClient, vars.slug, issueNumber, change.status);
          }
        } else {
          applyRowChange(queryClient, vars.slug, vars.issueNumbers, change);
        }
      });
      return context;
    },
    onError: (error, vars, context) => {
      restoreStatusMove(queryClient, context);
      const n = vars.issueNumbers.length;
      toastFailure(`Couldn't update ${n} issue${n === 1 ? "" : "s"}`, error);
    },
    onSettled: (_data, error, vars) => {
      for (const issueNumber of vars.issueNumbers) {
        queryClient.invalidateQueries({
          queryKey: ["issue", vars.slug, issueNumber],
        });
      }
      const { change } = vars;
      if (change.kind === "status") {
        // The board drops several cards through here, and a whole-project
        // refetch would re-read every one of its columns for it (T-708).
        queryClient.invalidateQueries({ queryKey: inboxQuery.queryKey });
        invalidateAfterRowMoves(
          queryClient,
          vars.slug,
          error
            ? undefined
            : vars.issueNumbers.map((number) => ({
                number,
                statusId: change.status.id,
              })),
        );
        return;
      }
      // Still counts itself while its own onSettled runs.
      if (queryClient.isMutating({ mutationKey: ["issue-row"] }) > 1) return;
      queryClient.invalidateQueries({ queryKey: ["issues", vars.slug] });
    },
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

async function snapshotStatusMove(queryClient: QueryClient, slug: string) {
  await queryClient.cancelQueries({ queryKey: ["issues", slug] });
  await queryClient.cancelQueries({ queryKey: inboxQuery.queryKey });
  return {
    snapshots: queryClient.getQueriesData<IssueListPage | IssueCounts>({
      queryKey: ["issues", slug],
    }),
    inbox: queryClient.getQueryData(inboxQuery.queryKey),
  };
}

function restoreStatusMove(
  queryClient: QueryClient,
  context: Awaited<ReturnType<typeof snapshotStatusMove>> | undefined,
) {
  notifyManager.batch(() => {
    for (const [key, data] of context?.snapshots ?? []) {
      queryClient.setQueryData(key, data);
    }
    if (context?.inbox) {
      queryClient.setQueryData(inboxQuery.queryKey, context.inbox);
    }
  });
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
    if (!data) continue;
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
  // The inbox shows the pill too (T-561). The row stays put: whether a
  // closed card still belongs there is the server's call on refetch.
  const inbox = queryClient.getQueryData(inboxQuery.queryKey);
  if (inbox) {
    queryClient.setQueryData(
      inboxQuery.queryKey,
      patchInboxStatus(inbox, slug, issueNumber, status),
    );
  }
}

function invalidateAfterStatusMove(
  queryClient: QueryClient,
  slug: string,
  issueNumbers: readonly number[],
) {
  queryClient.invalidateQueries({ queryKey: inboxQuery.queryKey });
  queryClient.invalidateQueries({ queryKey: ["issues", slug] });
  for (const issueNumber of issueNumbers) {
    queryClient.invalidateQueries({ queryKey: ["issue", slug, issueNumber] });
  }
}

/**
 * What settled moves ask of the project's lists (T-691). A broad refetch here
 * re-read every column of the board, one request each, to learn that two of
 * them changed. A move names only the status, so each row's verdict is the
 * same one the change feed would give it (T-279): the column holding the card
 * refetches, a column it left whose optimistic copy already dropped it does
 * not. Pages that are not on screen are marked stale for their next mount,
 * whatever the verdict makes of them.
 *
 * A failed move (`rows` absent) has no row to judge with, and the rollback
 * may have restored a page that the server moved anyway, so it keeps the
 * broad refetch.
 */
export function invalidateAfterRowMoves(
  queryClient: QueryClient,
  slug: string,
  rows: readonly { number: number; statusId: number }[] | undefined,
): void {
  const key = ["issues", slug];
  if (rows === undefined) {
    queryClient.invalidateQueries({ queryKey: key });
    return;
  }
  queryClient.invalidateQueries({
    queryKey: key,
    type: "inactive",
    refetchType: "none",
  });
  applyInvalidation(queryClient, {
    key,
    scope: {
      issueRows: rows.map((row) => ({
        verdict: "fields",
        number: row.number,
        row: { kind: "fields", status_id: row.statusId },
      })),
    },
  });
}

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
    onError: (error) => toastFailure("Couldn't add the block", error),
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

/** Move an issue to another project (T-231). */
export function useMoveIssueMutation() {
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
    onError: (error, vars) =>
      toastFailure(`Couldn't move the issue to ${vars.toProject}`, error),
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

/** Pure cache patch for a row's labels or assignees, exported for tests. */
export function patchIssueItem(
  page: IssueListPage,
  issueNumber: number,
  patch: Partial<Pick<IssueListItem, "labels" | "assignees">>,
): IssueListPage {
  return {
    ...page,
    items: page.items.map((item) =>
      item.number === issueNumber ? { ...item, ...patch } : item,
    ),
  };
}

/**
 * The inbox's copy of a label or assignee edit, the row named by slug and
 * number as in `patchInboxStatus`.
 */
export function patchInboxItem(
  page: InboxPage,
  slug: string,
  issueNumber: number,
  patch: Partial<Pick<IssueListItem, "labels" | "assignees">>,
): InboxPage {
  return {
    ...page,
    items: page.items.map((item) =>
      item.project.slug === slug && item.number === issueNumber
        ? { ...item, ...patch }
        : item,
    ),
  };
}

/**
 * Label and assignee edits from a list row, a board card or an inbox row
 * (T-533, T-962).
 *
 * Optimistic because both pickers stay open across toggles, and each toggle
 * computes the next set from the row on screen. Left to the refetch, a second
 * toggle made before the first one's answer lands is computed from the set
 * the first one replaced, and its write takes the first one's change back out.
 *
 * Only the last write of a burst refetches: an earlier one's refetch can land
 * between a later write's patch and its answer and paint the row back.
 */
function useIssueRowMutation<V extends { slug: string; issueNumber: number }>(
  field: string,
  send: (vars: V) => Promise<unknown>,
  patchOf: (vars: V) => Partial<Pick<IssueListItem, "labels" | "assignees">>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["issue-row", field],
    mutationFn: send,
    onMutate: async (vars: V) => {
      await queryClient.cancelQueries({ queryKey: ["issues", vars.slug] });
      await queryClient.cancelQueries({ queryKey: inboxQuery.queryKey });
      const snapshots = queryClient.getQueriesData<IssueListPage | IssueCounts>(
        { queryKey: ["issues", vars.slug] },
      );
      const inbox = queryClient.getQueryData(inboxQuery.queryKey);
      const patch = patchOf(vars);
      for (const [key, data] of snapshots) {
        if (data && "items" in data) {
          queryClient.setQueryData(
            key,
            patchIssueItem(data, vars.issueNumber, patch),
          );
        }
      }
      if (inbox) {
        queryClient.setQueryData(
          inboxQuery.queryKey,
          patchInboxItem(inbox, vars.slug, vars.issueNumber, patch),
        );
      }
      return { snapshots, inbox };
    },
    onError: (error, _vars, context) => {
      for (const [key, data] of context?.snapshots ?? []) {
        queryClient.setQueryData(key, data);
      }
      if (context?.inbox) {
        queryClient.setQueryData(inboxQuery.queryKey, context.inbox);
      }
      toastFailure(`Couldn't change the ${field}`, error);
    },
    onSettled: (_data, _error, vars) => {
      queryClient.invalidateQueries({
        queryKey: ["issue", vars.slug, vars.issueNumber],
      });
      // Still counts itself while its own onSettled runs.
      if (queryClient.isMutating({ mutationKey: ["issue-row"] }) > 1) return;
      queryClient.invalidateQueries({ queryKey: ["issues", vars.slug] });
      queryClient.invalidateQueries({ queryKey: inboxQuery.queryKey });
    },
  });
}

export function useIssueLabelsMutation() {
  return useIssueRowMutation(
    "labels",
    (vars: { slug: string; issueNumber: number; labels: Label[] }) =>
      api.updateIssue(vars.slug, vars.issueNumber, {
        label_ids: vars.labels.map((label) => label.id),
      }),
    (vars) => ({ labels: vars.labels }),
  );
}

export function useIssueAssigneesMutation() {
  return useIssueRowMutation(
    "assignees",
    (vars: { slug: string; issueNumber: number; assignees: UserRef[] }) =>
      api.updateIssue(vars.slug, vars.issueNumber, {
        assignee_ids: vars.assignees.map((user) => user.id),
      }),
    (vars) => ({ assignees: vars.assignees }),
  );
}

/** The set after toggling `item` in or out, by id. */
export function toggledById<T extends { id: number }>(
  current: T[],
  item: T,
): T[] {
  return current.some((c) => c.id === item.id)
    ? current.filter((c) => c.id !== item.id)
    : [...current, item];
}
