import {
  defaultScheduler,
  notifyManager,
  QueryClientProvider,
  useQueries,
  useQuery,
} from "@tanstack/react-query";
import { act, render, renderHook, waitFor } from "@testing-library/react";
import type {
  Issue,
  IssueCounts,
  IssueListItem,
  IssueListPage,
  Status,
} from "@todou/shared";
import { Profiler, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  boardColumnQuery,
  boardCountsQuery,
  useBoardMove,
} from "../src/api/board.ts";
import { useBulkIssueMutation } from "../src/api/issues.ts";
import { issuesEntry } from "../src/api/issues-cache.ts";
import { api } from "../src/api/queries.ts";
import { testQueryClient } from "./render.tsx";

afterEach(() => vi.restoreAllMocks());

const status = (id: number): Status => ({
  id,
  name: `s${id}`,
  category: "open",
  color: "#000000",
  position: id,
  is_default: false,
  remind_once: false,
});

const card = (number: number, s: Status): IssueListItem => ({
  id: number * 10,
  number,
  title: `issue ${number}`,
  body_preview: null,
  status: s,
  author: {
    id: 1,
    login: "user",
    display_name: "User",
    kind: "human",
    avatar_url: null,
    owner: null,
  },
  assignees: [],
  labels: [],
  created_at: "2026-08-11T00:00:00Z",
  updated_at: "2026-08-11T00:00:00Z",
  body_edited_at: null,
  open_questions: 0,
  spec_version: null,
  spec_review_status: null,
  spec_unresolved_comments: 0,
  deleted_at: null,
  deleted_by: null,
  unread: false,
  unread_comments: 0,
  unblocked: false,
  spec_review_reminded: false,
  questions_reminded: false,
  muted: null,
  blocked_by: [],
  blocks: [],
  moves: [],
});

const STATUSES = [status(1), status(2), status(3), status(4)];

/**
 * A board of four live columns, card 7 in the first, plus a counts entry
 * nobody is watching — the list page's, left behind in the cache.
 */
function setup(update: () => Promise<Issue>) {
  const client = testQueryClient();
  const fetched: number[] = [];
  vi.spyOn(api, "listIssues").mockImplementation(async (_slug, query) => {
    const raw = query?.status;
    const id = Array.isArray(raw) ? Number(raw[0]) : 0;
    fetched.push(id);
    return { items: [], next_cursor: null };
  });
  vi.spyOn(api, "updateIssue").mockImplementation(update);
  for (const s of STATUSES) {
    client.setQueryData(boardColumnQuery("p", s.id).queryKey, {
      items: s.id === 1 ? [card(7, s)] : [],
      next_cursor: null,
    });
  }
  const counts = issuesEntry(["issues", "p", "counts"], {
    kind: "counts",
    filter: {},
  });
  client.setQueryData(counts.queryKey, { counts: [] });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const view = renderHook(
    () => {
      useQueries({
        queries: STATUSES.map((s) => ({
          ...boardColumnQuery("p", s.id),
          staleTime: Number.POSITIVE_INFINITY,
        })),
      });
      return useBoardMove();
    },
    { wrapper },
  );
  // The counts entry is only ever read on another page; observing it once and
  // letting go makes it the inactive entry that page leaves behind.
  renderHook(
    () =>
      useQuery({
        ...counts,
        queryFn: async () => ({ counts: [] }),
        staleTime: Number.POSITIVE_INFINITY,
      }),
    { wrapper },
  ).unmount();
  return { client, fetched, view, countsKey: counts.queryKey };
}

const move = { slug: "p", issueNumber: 7, fromStatusId: 1 };

describe("a board move's refetch (T-691)", () => {
  it("re-reads the column the card landed in and no other", async () => {
    const { client, fetched, view, countsKey } = setup(async () => ({
      ...card(7, STATUSES[2]),
      body: "",
    }));
    await act(async () => {
      await view.result.current.mutateAsync({ ...move, toStatus: STATUSES[2] });
    });
    await waitFor(() => expect(fetched).toEqual([3]));
    // Not on screen, so not fetched — but its next mount has to.
    expect(client.getQueryState(countsKey)?.isInvalidated).toBe(true);
  });

  it("re-reads every column when the move failed", async () => {
    const { fetched, view } = setup(async () => {
      throw new Error("nope");
    });
    await act(async () => {
      await view.result.current
        .mutateAsync({ ...move, toStatus: STATUSES[2] })
        .catch(() => {});
    });
    await waitFor(() => expect(fetched.sort()).toEqual([1, 2, 3, 4]));
  });
});

describe("a board move's counts (T-813)", () => {
  const seedCounts = (client: ReturnType<typeof testQueryClient>) => {
    const key = boardCountsQuery("p").queryKey;
    client.setQueryData<IssueCounts>(key, {
      open: 1,
      closed: 0,
      by_status: { "1": 1 },
    });
    return () => client.getQueryData<IssueCounts>(key)?.by_status;
  };

  it("moves the card's count the moment it is dropped", async () => {
    let land: (issue: Issue) => void = () => undefined;
    const { client, view } = setup(
      () =>
        new Promise<Issue>((resolve) => {
          land = resolve;
        }),
    );
    const byStatus = seedCounts(client);
    let settled: Promise<unknown> = Promise.resolve();
    act(() => {
      settled = view.result.current.mutateAsync({
        ...move,
        toStatus: STATUSES[2],
      });
    });
    // Before the server has answered: the drop itself moved it.
    await waitFor(() => expect(byStatus()).toEqual({ "1": 0, "3": 1 }));
    await act(async () => {
      land({ ...card(7, STATUSES[2]), body: "" });
      await settled;
    });
    expect(byStatus()).toEqual({ "1": 0, "3": 1 });
  });

  it("puts the count back when the move fails", async () => {
    const { client, view } = setup(async () => {
      throw new Error("nope");
    });
    const byStatus = seedCounts(client);
    await act(async () => {
      await view.result.current
        .mutateAsync({ ...move, toStatus: STATUSES[2] })
        .catch(() => {});
    });
    expect(byStatus()).toEqual({ "1": 1 });
  });
});

describe("a move's optimistic writes (T-959)", () => {
  // A browser runs each notification in a task of its own, and React renders
  // after each. Here two things would hide that: act holds every update to
  // the end of its scope, and happy-dom runs every zero-delay timer in one
  // loop, with no microtask between them for React to render in. So the
  // updates land outside act, and each notification gets a timer of its own.
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  let actEnvironment: boolean | undefined;
  beforeEach(() => {
    actEnvironment = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = false;
    notifyManager.setScheduler((callback) => setTimeout(callback, 1));
  });
  afterEach(() => {
    env.IS_REACT_ACT_ENVIRONMENT = actEnvironment;
    notifyManager.setScheduler(defaultScheduler);
  });

  /**
   * Columns 1 and 3 and the counts, each read by a component of its own, as
   * the board's columns and page read them; every commit after the drop is
   * counted. The move is made from a separate hook, so its own pending state
   * commits nothing here, and the server never answers, so every commit is
   * the drop's own.
   */
  function watchMove() {
    const client = testQueryClient();
    vi.spyOn(api, "updateIssue").mockReturnValue(new Promise(() => {}));
    vi.spyOn(api, "bulkIssueCommands").mockReturnValue(new Promise(() => {}));
    client.setQueryData(boardColumnQuery("p", 1).queryKey, {
      items: [card(7, STATUSES[0]), card(8, STATUSES[0])],
      next_cursor: null,
    });
    client.setQueryData(boardColumnQuery("p", 3).queryKey, {
      items: [card(9, STATUSES[2])],
      next_cursor: null,
    });
    client.setQueryData<IssueCounts>(boardCountsQuery("p").queryKey, {
      open: 3,
      closed: 0,
      by_status: { "1": 2, "3": 1 },
    });
    const forever = { staleTime: Number.POSITIVE_INFINITY };
    const Column = ({ statusId }: { statusId: number }) => {
      useQuery({ ...boardColumnQuery("p", statusId), ...forever });
      return null;
    };
    const Counts = () => {
      useQuery({ ...boardCountsQuery("p"), ...forever });
      return null;
    };
    const commits = { count: 0 };
    render(
      <QueryClientProvider client={client}>
        <Profiler id="board" onRender={() => commits.count++}>
          <Column statusId={1} />
          <Column statusId={3} />
          <Counts />
        </Profiler>
      </QueryClientProvider>,
    );
    const mutations = renderHook(
      () => ({ move: useBoardMove(), bulk: useBulkIssueMutation() }),
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );
    const column = (statusId: number) =>
      client
        .getQueryData<IssueListPage>(boardColumnQuery("p", statusId).queryKey)
        ?.items.map((issue) => issue.number);
    return { commits, mutations, column };
  }

  /** Long enough for every write's notification, each a task of its own. */
  const drain = () => new Promise((resolve) => setTimeout(resolve, 50));

  it("reach the board in one commit for a single card", async () => {
    const { commits, mutations, column } = watchMove();
    const before = commits.count;
    mutations.result.current.move.mutate({ ...move, toStatus: STATUSES[2] });
    await drain();
    expect(column(3)).toEqual([7, 9]);
    expect(commits.count - before).toBe(1);
  });

  it("reach the board in one commit for a selection", async () => {
    const { commits, mutations, column } = watchMove();
    const before = commits.count;
    mutations.result.current.bulk.mutate({
      slug: "p",
      issueNumbers: [7, 8],
      change: { kind: "status", status: STATUSES[2] },
    });
    await drain();
    expect(column(3)).toEqual([8, 7, 9]);
    expect(commits.count - before).toBe(1);
  });
});
