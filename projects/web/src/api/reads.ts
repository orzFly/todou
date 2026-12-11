import {
  type QueryClient,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import type { InboxPage, IssueListPage } from "@todou/shared";
import { toast } from "sonner";
import { api } from "@/api/queries.ts";
import { toastFailure } from "@/lib/failure-toast.ts";

/**
 * Read positions write no timeline entry, no change event and no /activity
 * row, so a mark-read is invisible to every signal that travels by project.
 * The mutating client says so itself: it is the party that knows, and while
 * the stream is down it is the only one (the server's `me` event, T-275,
 * covers the account's *other* tabs and cannot cover a disconnected one).
 * Every mark-read, single or bulk, goes through here; an undefined slug is
 * the cross-project scope.
 */
const readInvalidations = (
  slug?: string,
): ReadonlyArray<ReadonlyArray<unknown>> => [
  slug === undefined ? ["issues"] : ["issues", slug],
  ["inbox"],
];

/** What a single-issue mark-read was aimed at, fixed at its `mutate()` call. */
export type ReadTarget = { slug: string; number: number };

/**
 * The bulk sweep's scope; an absent slug is every project. `scope` names it
 * in the toast.
 */
export type BulkReadTarget = { slug: string | undefined; scope: string };

/**
 * Advance my last-seen position on an issue (T-46). Best-effort by design:
 * failures only warn — read state must never block the page, and the next
 * visit retries naturally.
 */
export function useMarkIssueRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: ReadTarget) =>
      api.markIssueRead(vars.slug, vars.number, {}),
    onError: (error) => console.warn("mark-read failed", error),
    onSettled: (_data, _error, vars) => {
      for (const queryKey of readInvalidations(vars.slug)) {
        queryClient.invalidateQueries({ queryKey });
      }
    },
  });
}

/** Pure cache patch, exported for tests. */
export function clearAllUnread(page: IssueListPage): IssueListPage {
  return {
    ...page,
    items: page.items.map((item) => ({
      ...item,
      unread: false,
      unread_comments: 0,
      unblocked: false,
    })),
  };
}

/**
 * The inbox after a sweep, exported for tests. Mirrors the server's
 * keep-check: being read retires only the unread reason, so a row still
 * waiting on my spec review or carrying open questions stays — it just
 * loses its marker. Rows that had nothing else to say leave.
 *
 * `unread_counts` counts all attention rows, including those other reasons,
 * before the per-project limit. Subtract only rows we actually remove:
 * unreturned rows may still need review, so their contribution stays until
 * the authoritative refetch. For a complete project this leaves its exact
 * survivor count; a trimmed project's optimistic count is an upper bound.
 */
export function clearInboxUnread(page: InboxPage, slug?: string): InboxPage {
  const counts = { ...page.unread_counts };
  const items = page.items.flatMap((item) => {
    if (slug !== undefined && item.project.slug !== slug) return [item];
    if (!item.pending_spec_review && item.open_questions === 0) {
      const project = item.project.slug;
      const count = counts[project];
      if (count !== undefined) {
        if (count <= 1) delete counts[project];
        else counts[project] = count - 1;
      }
      return [];
    }
    return [
      {
        ...item,
        unread: false,
        unread_comments: 0,
        mentions_you: false,
        unblocked: false,
      },
    ];
  });
  return { ...page, items, unread_counts: counts };
}

/**
 * Mark a whole project read, or every project when `slug` is omitted
 * (T-100) — one endpoint, two scopes. Patches the same caches the
 * single-issue action does, plus the inbox itself: without it the page
 * would keep rendering rows the sweep just emptied until the refetch
 * lands. Success toasts the scope with an Undo that puts the sweep back
 * (T-814).
 */
export function useMarkAllReadAction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: BulkReadTarget) =>
      api.markAllRead(vars.slug === undefined ? {} : { projects: [vars.slug] }),
    onMutate: async (vars: BulkReadTarget) => {
      const issuesKey =
        vars.slug === undefined ? ["issues"] : ["issues", vars.slug];
      await queryClient.cancelQueries({ queryKey: issuesKey });
      await queryClient.cancelQueries({ queryKey: ["inbox"] });
      const lists = queryClient.getQueriesData<IssueListPage>({
        queryKey: issuesKey,
      });
      const inboxes = queryClient.getQueriesData<InboxPage>({
        queryKey: ["inbox"],
      });
      for (const [key, data] of lists) {
        // The prefix also matches the tab-counts cache (no `items`); leave
        // anything that isn't a list page untouched.
        if (!data || !("items" in data)) continue;
        queryClient.setQueryData(key, clearAllUnread(data));
      }
      for (const [key, data] of inboxes) {
        if (!data) continue;
        queryClient.setQueryData(key, clearInboxUnread(data, vars.slug));
      }
      return { lists, inboxes };
    },
    onError: (error, vars, context) => {
      for (const [key, data] of [
        ...(context?.lists ?? []),
        ...(context?.inboxes ?? []),
      ]) {
        queryClient.setQueryData(key, data);
      }
      toastFailure(`Couldn't mark ${vars.scope} as read`, error);
    },
    // Here rather than in a `mutate()` callback: TanStack calls those only
    // while the calling component is mounted, and an inbox group header's
    // button leaves with its group as soon as the optimistic clear empties
    // it, before the request is back. Nothing visibly changes when the scope
    // was already clean either, so the toast also keeps the click from
    // reading as a dead button.
    onSuccess: (result, vars) => {
      toast.success(`Marked ${vars.scope} as read`, {
        action: {
          label: "Undo",
          onClick: () => void undoMarkAllRead(queryClient, vars, result.undo),
        },
      });
    },
    onSettled: (_data, _error, vars) => {
      for (const queryKey of readInvalidations(vars.slug)) {
        queryClient.invalidateQueries({ queryKey });
      }
    },
  });
}

/**
 * Put back a Mark all read (T-814). A plain function, not a hook: by the time
 * Undo is clicked the button that swept may have unmounted, or the user may be
 * on another page. No optimistic restore — the sweep's snapshot may be stale
 * by then (another tab read a card, a comment arrived), so the refetch is
 * what shows the real state.
 */
export async function undoMarkAllRead(
  queryClient: QueryClient,
  { slug, scope }: BulkReadTarget,
  undo: string,
): Promise<void> {
  try {
    await api.undoMarkAllRead({ undo });
  } catch (error) {
    toastFailure(`Couldn't undo marking ${scope} as read`, error);
  } finally {
    for (const queryKey of readInvalidations(slug)) {
      queryClient.invalidateQueries({ queryKey });
    }
  }
}

/** A selection's mark-read (T-775): useMarkReadAction for several cards. */
export function useMarkIssuesReadAction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: { slug: string; numbers: readonly number[] }) =>
      api.markIssuesRead(vars.slug, { numbers: [...vars.numbers] }),
    onMutate: async (vars) => {
      await queryClient.cancelQueries({ queryKey: ["issues", vars.slug] });
      const snapshot = queryClient.getQueriesData<IssueListPage>({
        queryKey: ["issues", vars.slug],
      });
      for (const [key, data] of snapshot) {
        if (!data || !("items" in data)) continue;
        let page = data;
        for (const number of vars.numbers) page = clearUnread(page, number);
        queryClient.setQueryData(key, page);
      }
      return { snapshot };
    },
    onError: (error, vars, context) => {
      for (const [key, data] of context?.snapshot ?? []) {
        queryClient.setQueryData(key, data);
      }
      const n = vars.numbers.length;
      toastFailure(
        `Couldn't mark ${n} issue${n === 1 ? "" : "s"} as read`,
        error,
      );
    },
    onSettled: (_data, _error, vars) => {
      for (const queryKey of readInvalidations(vars.slug)) {
        queryClient.invalidateQueries({ queryKey });
      }
    },
  });
}

/** Pure cache patch, exported for tests. */
export function clearUnread(
  page: IssueListPage,
  issueNumber: number,
): IssueListPage {
  return {
    ...page,
    items: page.items.map((item) =>
      item.number === issueNumber
        ? { ...item, unread: false, unread_comments: 0, unblocked: false }
        : item,
    ),
  };
}

/**
 * Explicit mark-as-read (T-81), the loud sibling of useMarkIssueRead: the
 * passive on-view path may fail silently, a clicked button may not. Clears
 * the marker optimistically across every cache under ["issues", slug] —
 * list filter pages and board columns share that prefix.
 */
export function useMarkReadAction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: ReadTarget) =>
      api.markIssueRead(vars.slug, vars.number, {}),
    onMutate: async (vars: ReadTarget) => {
      await queryClient.cancelQueries({ queryKey: ["issues", vars.slug] });
      const snapshot = queryClient.getQueriesData<IssueListPage>({
        queryKey: ["issues", vars.slug],
      });
      for (const [key, data] of snapshot) {
        // The prefix also matches the tab-counts cache (no `items`); leave
        // anything that isn't a list page untouched.
        if (!data || !("items" in data)) continue;
        queryClient.setQueryData(key, clearUnread(data, vars.number));
      }
      return { snapshot };
    },
    onError: (error, _vars, context) => {
      for (const [key, data] of context?.snapshot ?? []) {
        queryClient.setQueryData(key, data);
      }
      toastFailure("Couldn't mark the issue as read", error);
    },
    onSettled: (_data, _error, vars) => {
      for (const queryKey of readInvalidations(vars.slug)) {
        queryClient.invalidateQueries({ queryKey });
      }
    },
  });
}
