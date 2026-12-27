import {
  type QueryClient,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import type {
  InboxItem,
  InboxPage,
  IssueListPage,
  UserIssueItem,
} from "@todou/shared";
import { toast } from "sonner";
import type { IssuePages } from "@/api/issue-pages.ts";
import { api } from "@/api/queries.ts";
import { actsOn } from "@/lib/acts-on.ts";
import { toastFailure } from "@/lib/failure-toast.ts";
import { remindsOnce } from "@/lib/remind-once.ts";

/**
 * What reading a card does to a list row's reminders (T-1001): in a status
 * that reminds once, its spec and questions have now reminded, and their
 * badges go quiet at once.
 */
const remindedOnRead = (item: IssueListPage["items"][number]) =>
  remindsOnce(item.status)
    ? { spec_review_reminded: true, questions_reminded: true }
    : {};

/** What a card's row shows once the card is read. */
const READ = { unread: false, unread_comments: 0, unblocked: false };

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
  ["user-issues"],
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
      ...READ,
      ...remindedOnRead(item),
    })),
  };
}

/**
 * The inbox once the rows `picked` chooses have been read. Mirrors the
 * server's keep-check (`inboxKeepCheck`): being read retires only the unread
 * reason, so a row still waiting on my spec review or carrying open questions
 * stays — it just loses its marker. Rows that had nothing else to say leave.
 * A row's `pending_spec_review` arrives already judged, but `open_questions`
 * is the raw column, so the keep-check's "a closed card's questions wait on
 * nobody" and "nor do they on a reader who cannot answer" (T-1094) have to be
 * applied here.
 *
 * In a status that reminds once (T-1001) the read retires the spec and the
 * questions too: they have now reminded, so nothing else waits and the row
 * leaves like one that had nothing else to say.
 *
 * The one part it cannot mirror is the mute: a muted card is here only
 * because it named me, and once read the server drops it whatever else waits
 * on it, but a row never says it is muted. Such a row stays, unmarked, until
 * the refetch takes it out.
 *
 * `unread_counts` counts all attention rows, including those other reasons,
 * before the per-project limit. Subtract only rows we actually remove:
 * unreturned rows may still need review, so their contribution stays until
 * the authoritative refetch. For a complete project this leaves its exact
 * survivor count; a trimmed project's optimistic count is an upper bound.
 */
function readInboxRows(
  page: InboxPage,
  picked: (item: InboxItem) => boolean,
): InboxPage {
  const counts = { ...page.unread_counts };
  const items = page.items.flatMap((item) => {
    if (!picked(item)) return [item];
    const waiting =
      !remindsOnce(item.status) &&
      (item.pending_spec_review ||
        (item.status.category !== "closed" &&
          item.open_questions > 0 &&
          actsOn(item.project.viewer_role).answers));
    if (!waiting) {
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

/** The inbox after a sweep of one project or all of them, exported for tests. */
export function clearInboxUnread(page: InboxPage, slug?: string): InboxPage {
  return readInboxRows(
    page,
    (item) => slug === undefined || item.project.slug === slug,
  );
}

/**
 * The inbox after some of one project's cards are read (T-953), exported for
 * tests. A row is named by its project and number, never by its id: under
 * dedicated placement every project database numbers its own ids, and two
 * projects' rows share them.
 */
export function readInboxIssues(
  page: InboxPage,
  slug: string,
  numbers: readonly number[],
): InboxPage {
  const read = new Set(numbers);
  return readInboxRows(
    page,
    (item) => item.project.slug === slug && read.has(item.number),
  );
}

/**
 * The optimistic half of reading some of one project's cards: their markers
 * across every cache under ["issues", slug] — list filter pages and board
 * columns share that prefix — and on a user's page (T-1121), and their rows
 * in the inbox, whose counts the navbar shows too. Returns what to put back
 * if the server refuses.
 *
 * The inbox's own read in flight is cancelled with the rest: one sent before
 * the click (a stream event's refetch, say) would otherwise land after it and
 * bring the row back.
 */
async function markReadOptimistically(
  queryClient: QueryClient,
  slug: string,
  numbers: readonly number[],
) {
  await queryClient.cancelQueries({ queryKey: ["issues", slug] });
  await queryClient.cancelQueries({ queryKey: ["inbox"] });
  await queryClient.cancelQueries({
    queryKey: ["user-issues"],
    predicate: (query) => query.state.data !== undefined,
  });
  const lists = queryClient.getQueriesData<IssueListPage>({
    queryKey: ["issues", slug],
  });
  const users = queryClient.getQueriesData<IssuePages<UserIssueItem>>({
    queryKey: ["user-issues"],
  });
  const inboxes = queryClient.getQueriesData<InboxPage>({
    queryKey: ["inbox"],
  });
  for (const [key, data] of lists) {
    // The prefix also matches the tab-counts cache (no `items`); leave
    // anything that isn't a list page untouched.
    if (!data || !("items" in data)) continue;
    let page = data;
    for (const number of numbers) page = clearUnread(page, number);
    queryClient.setQueryData(key, page);
  }
  for (const [key, data] of inboxes) {
    if (!data) continue;
    queryClient.setQueryData(key, readInboxIssues(data, slug, numbers));
  }
  for (const [key, data] of users) {
    if (!data) continue;
    queryClient.setQueryData(key, {
      ...data,
      items: data.items.map((item) =>
        item.project.slug === slug && numbers.includes(item.number)
          ? { ...item, ...READ, ...remindedOnRead(item) }
          : item,
      ),
    });
  }
  return [...lists, ...inboxes, ...users];
}

/**
 * Mark a whole project read, or every project when `slug` is omitted
 * (T-100) — one endpoint, two scopes. Patches the same caches the
 * single-issue action does, across the whole scope. Success toasts the
 * scope with an Undo that puts the sweep back (T-814).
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
    onMutate: async (vars) => ({
      snapshot: await markReadOptimistically(
        queryClient,
        vars.slug,
        vars.numbers,
      ),
    }),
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
        ? {
            ...item,
            ...READ,
            ...remindedOnRead(item),
          }
        : item,
    ),
  };
}

/**
 * Explicit mark-as-read (T-81), the loud sibling of useMarkIssueRead: the
 * passive on-view path may fail silently, a clicked button may not. Clears
 * the marker optimistically, and takes the card's row out of the inbox unless
 * something else still waits there (T-953).
 */
export function useMarkReadAction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: ReadTarget) =>
      api.markIssueRead(vars.slug, vars.number, {}),
    onMutate: async (vars: ReadTarget) => ({
      snapshot: await markReadOptimistically(queryClient, vars.slug, [
        vars.number,
      ]),
    }),
    // Here rather than in a `mutate()` callback: in the inbox the button that
    // read the card leaves with its row as soon as onMutate takes the row
    // out, and TanStack calls those only while the caller is mounted.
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
