import {
  type QueryClient,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import {
  type BulkReadInput,
  INBOX_REASONS,
  type InboxItem,
  type InboxPage,
  type IssueListItem,
  type IssueListPage,
  type IssuesUnread,
  isInboxFor,
  type UserIssueItem,
} from "@todou/shared";
import { toast } from "sonner";
import type { IssuePages } from "@/api/issue-pages.ts";
import { api } from "@/api/queries.ts";
import {
  patchUnreadTotals,
  unreadStatusOf,
  unreadTotalKey,
  withCard,
} from "@/api/unread-totals.ts";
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
  ...slugs: readonly (string | undefined)[]
): ReadonlyArray<ReadonlyArray<unknown>> => [
  ...slugs.map((slug) => (slug === undefined ? ["issues"] : ["issues", slug])),
  ["inbox"],
  ["user-issues"],
];

/** What a single-issue mark-read was aimed at, fixed at its `mutate()` call. */
export type ReadTarget = {
  slug: string;
  number: number;
  /** When what the reader saw of it was read; now, where left out. */
  upTo?: string;
};

/**
 * The bulk sweep's scope; an absent slug is every project. `scope` names it
 * in the toast.
 */
export type BulkReadTarget = {
  slug: string | undefined;
  scope: string;
  /** When what the reader saw of it was read (T-1158); now, where left out. */
  upTo?: string;
  /** Only the cards of one of the project's groups (T-1140). */
  group?: ReadGroup;
  /** Only the cards a tab of the inbox shows, by project (T-1177). */
  cards?: readonly ReadCards[];
};

export type ReadCards = {
  slug: string;
  /** When what the reader saw of them was read. */
  upTo: string | undefined;
  /** Which to read, as the server is to pick them. */
  picked: NonNullable<BulkReadInput["matching"]>;
  /** Those of them that are here, to draw as read at once. */
  numbers: readonly number[];
};

export type ReadGroup = {
  statusId: number;
  /** Which cards the group holds, as its totals are kept by. */
  matching: NonNullable<BulkReadInput["matching"]>;
  /** Which of them to read, as the server is to pick them. */
  picked: BulkReadInput["matching"];
  /** Those of them that are here, to draw as read at once. */
  numbers: readonly number[];
};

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
  const comments = { ...page.unread_comment_counts };
  const byReason = { ...page.unread_comments_by_reason };
  const items = page.items.flatMap((item) => {
    if (!picked(item)) return [item];
    const said = comments[item.project.slug];
    if (said !== undefined) {
      comments[item.project.slug] = Math.max(0, said - item.unread_comments);
    }
    const each = byReason[item.project.slug];
    if (each !== undefined) {
      byReason[item.project.slug] = Object.fromEntries(
        INBOX_REASONS.map((reason) => [
          reason,
          Math.max(
            0,
            (each[reason] ?? 0) -
              (isInboxFor(item, reason) ? item.unread_comments : 0),
          ),
        ]),
      );
    }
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
  return {
    ...page,
    items,
    unread_counts: counts,
    ...(page.unread_comment_counts && { unread_comment_counts: comments }),
    ...(page.unread_comments_by_reason && {
      unread_comments_by_reason: byReason,
    }),
  };
}

/** The inbox after a sweep of one project or all of them, exported for tests. */
export function clearInboxUnread(page: InboxPage, slug?: string): InboxPage {
  const read = readInboxRows(
    page,
    (item) => slug === undefined || item.project.slug === slug,
  );
  // The rows past the limit are read with the rest, and are not here to say.
  const others = <T>(counts: Record<string, T>) =>
    Object.fromEntries(
      Object.entries(counts).filter(
        ([of]) => slug !== undefined && of !== slug,
      ),
    );
  const {
    unread_comment_counts: comments,
    unread_comments_by_reason: byReason,
  } = read;
  return {
    ...read,
    ...(comments && { unread_comment_counts: others(comments) }),
    ...(byReason && { unread_comments_by_reason: others(byReason) }),
  };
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

/** The same for cards of several projects, exported for tests. */
export const readInboxCards = (
  page: InboxPage,
  cards: readonly Pick<ReadCards, "slug" | "numbers">[],
): InboxPage =>
  cards.reduce(
    (left, { slug, numbers }) => readInboxIssues(left, slug, numbers),
    page,
  );

/**
 * The optimistic half of reading some cards of a project, or of several: their
 * markers across every cache under ["issues", slug] — list filter pages and
 * board columns share that prefix — and on a user's page (T-1121), and their
 * rows in the inbox, whose counts the navbar shows too. Returns what to put
 * back if the server refuses.
 *
 * The inbox's own read in flight is cancelled with the rest: one sent before
 * the click (a stream event's refetch, say) would otherwise land after it and
 * bring the row back.
 */
async function markReadOptimistically(
  queryClient: QueryClient,
  cards: readonly Pick<ReadCards, "slug" | "numbers">[],
) {
  for (const { slug } of cards) {
    await queryClient.cancelQueries({ queryKey: ["issues", slug] });
  }
  await queryClient.cancelQueries({ queryKey: ["inbox"] });
  await queryClient.cancelQueries({
    queryKey: ["user-issues"],
    predicate: (query) => query.state.data !== undefined,
  });
  const users = queryClient.getQueriesData<IssuePages<UserIssueItem>>({
    queryKey: ["user-issues"],
  });
  const inboxes = queryClient.getQueriesData<InboxPage>({
    queryKey: ["inbox"],
  });
  const lists = cards.flatMap(({ slug, numbers }) =>
    markListsRead(queryClient, slug, numbers),
  );
  for (const [key, data] of inboxes) {
    if (!data) continue;
    queryClient.setQueryData(key, readInboxCards(data, cards));
  }
  for (const [key, data] of users) {
    if (!data) continue;
    queryClient.setQueryData(key, {
      ...data,
      items: data.items.map((item) =>
        cards.some(
          ({ slug, numbers }) =>
            item.project.slug === slug && numbers.includes(item.number),
        )
          ? { ...item, ...READ, ...remindedOnRead(item) }
          : item,
      ),
    });
  }
  return [...lists, ...inboxes, ...users];
}

/** One project's part of that, in its lists; what was in them. */
function markListsRead(
  queryClient: QueryClient,
  slug: string,
  numbers: readonly number[],
) {
  const lists = queryClient.getQueriesData<IssueListPage>({
    queryKey: ["issues", slug],
  });
  const cards = new Map<number, IssueListItem>();
  for (const [, data] of lists) {
    if (!data || !("items" in data)) continue;
    for (const item of data.items) {
      if (numbers.includes(item.number)) cards.set(item.number, item);
    }
  }
  patchUnreadTotals(queryClient, slug, (total, statusId) =>
    [...cards.values()]
      .filter((card) => card.status.id === statusId)
      .reduce((left, card) => withCard(left, card, -1), total),
  );
  for (const [key, data] of lists) {
    // The prefix also matches the tab-counts cache (no `items`); leave
    // anything that isn't a list page untouched.
    if (!data || !("items" in data)) continue;
    let page = data;
    for (const number of numbers) page = clearUnread(page, number);
    queryClient.setQueryData(key, page);
  }
  return lists;
}

/**
 * Reads cards of several projects, all of them or none: one request takes one
 * project's, up to one moment. Returns what undoes each.
 */
async function readCards(cards: readonly ReadCards[]): Promise<string[]> {
  const answers = await Promise.allSettled(
    cards.map(({ slug, upTo, picked }) =>
      api.markAllRead({ projects: [slug], up_to: upTo, matching: picked }),
    ),
  );
  const undos = answers.flatMap((answer) =>
    answer.status === "fulfilled" ? [answer.value.undo] : [],
  );
  const refused = answers.find((answer) => answer.status === "rejected");
  if (refused === undefined) return undos;
  await Promise.allSettled(undos.map((undo) => api.undoMarkAllRead({ undo })));
  throw refused.reason;
}

/**
 * Mark a whole project read, one of its groups, what a tab of the inbox shows,
 * or every project when `slug` is omitted (T-100, T-1140, T-1177) — one endpoint. Patches the same caches the
 * single-issue action does, across the whole scope. Success toasts the
 * scope with an Undo that puts the sweep back (T-814).
 */
export function useMarkAllReadAction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (vars: BulkReadTarget): Promise<readonly string[]> => {
      if (vars.cards !== undefined) return readCards(vars.cards);
      const { undo } = await api.markAllRead(
        vars.slug === undefined
          ? {}
          : {
              projects: [vars.slug],
              up_to: vars.upTo,
              matching: vars.group?.picked,
            },
      );
      return [undo];
    },
    onMutate: async (vars: BulkReadTarget) => {
      if (vars.cards !== undefined) {
        return markReadOptimistically(queryClient, vars.cards);
      }
      if (vars.slug !== undefined && vars.group !== undefined) {
        const { slug, group } = vars;
        const before = await markReadOptimistically(queryClient, [
          { slug, numbers: group.numbers },
        ]);
        const own = unreadTotalKey(slug, group.statusId, group.matching);
        queryClient.setQueryData<IssuesUnread>(
          own,
          (totals) => totals && { by_status: {} },
        );
        return before;
      }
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
        if (data !== undefined && unreadStatusOf(key) !== null) {
          queryClient.setQueryData<IssuesUnread>(key, { by_status: {} });
        }
        // The prefix also matches the tab-counts cache (no `items`); leave
        // anything that isn't a list page untouched.
        if (!data || !("items" in data)) continue;
        queryClient.setQueryData(key, clearAllUnread(data));
      }
      for (const [key, data] of inboxes) {
        if (!data) continue;
        queryClient.setQueryData(key, clearInboxUnread(data, vars.slug));
      }
      return [...lists, ...inboxes];
    },
    onError: (error, vars, before) => {
      for (const [key, data] of before ?? []) {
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
    onSuccess: (undos, vars) => {
      toast.success(
        `Marked ${vars.scope} as read`,
        // A tab with nothing in it has read nothing to put back.
        undos.length === 0
          ? undefined
          : {
              action: {
                label: "Undo",
                onClick: () => void undoMarkAllRead(queryClient, vars, undos),
              },
            },
      );
    },
    onSettled: (_data, _error, vars) => {
      for (const queryKey of readInvalidations(...projectsOf(vars))) {
        queryClient.invalidateQueries({ queryKey });
      }
    },
  });
}

/** The projects a sweep is of; one undefined is every project. */
const projectsOf = ({ slug, cards }: BulkReadTarget) =>
  cards === undefined ? [slug] : cards.map((of) => of.slug);

/**
 * Put back a Mark all read (T-814). A plain function, not a hook: by the time
 * Undo is clicked the button that swept may have unmounted, or the user may be
 * on another page. No optimistic restore — the sweep's snapshot may be stale
 * by then (another tab read a card, a comment arrived), so the refetch is
 * what shows the real state.
 */
export async function undoMarkAllRead(
  queryClient: QueryClient,
  target: BulkReadTarget,
  undos: readonly string[],
): Promise<void> {
  const answers = await Promise.allSettled(
    undos.map((undo) => api.undoMarkAllRead({ undo })),
  );
  const refused = answers.find((answer) => answer.status === "rejected");
  if (refused !== undefined) {
    toastFailure(
      `Couldn't undo marking ${target.scope} as read`,
      refused.reason,
    );
  }
  for (const queryKey of readInvalidations(...projectsOf(target))) {
    queryClient.invalidateQueries({ queryKey });
  }
}

/** A selection's mark-read (T-775): useMarkReadAction for several cards. */
export function useMarkIssuesReadAction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: { slug: string; numbers: readonly number[] }) =>
      api.markIssuesRead(vars.slug, { numbers: [...vars.numbers] }),
    onMutate: async (vars) => ({
      snapshot: await markReadOptimistically(queryClient, [vars]),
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
      api.markIssueRead(
        vars.slug,
        vars.number,
        vars.upTo === undefined ? {} : { up_to: vars.upTo },
      ),
    onMutate: async (vars: ReadTarget) => ({
      snapshot: await markReadOptimistically(queryClient, [
        { slug: vars.slug, numbers: [vars.number] },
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
