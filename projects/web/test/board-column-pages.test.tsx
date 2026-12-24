import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { fireEvent, render, waitFor, within } from "@testing-library/react";
import type {
  IssueCounts,
  IssueListItem,
  ReferenceConfig,
  Status,
} from "@todou/shared";
import { Suspense } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, statusesQuery } from "../src/api/queries.ts";
import { referenceConfigQuery } from "../src/api/references.ts";
import { BoardRoute } from "../src/pages/board.tsx";
import { testQueryClient } from "./render.tsx";

afterEach(() => vi.restoreAllMocks());

const DONE: Status = {
  id: 9,
  name: "Done",
  category: "closed",
  color: "#22c55e",
  position: 9,
  is_default: false,
  remind_once: false,
};

const card = (n: number): IssueListItem => ({
  id: n,
  number: n,
  title: `issue ${n}`,
  body_preview: null,
  status: DONE,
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
  created_at: "2026-11-01T00:00:00Z",
  updated_at: "2026-11-01T00:00:00Z",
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

/**
 * A board with one column of `stored` cards, served a hundred at a time, and
 * a counts endpoint answering `counts` — or failing, or never answering.
 */
function mountBoard({
  stored,
  counts,
}: {
  stored: number;
  counts: number | "fail" | "pending";
}) {
  const server = {
    cards: Array.from({ length: stored }, (_, i) => card(i + 1)),
    cursors: [] as (string | undefined)[],
    failOn: undefined as string | undefined,
  };
  vi.spyOn(api, "listIssues").mockImplementation(async (_slug, query) => {
    const cursor = (query as { cursor?: string } | undefined)?.cursor;
    server.cursors.push(cursor);
    if (cursor !== undefined && cursor === server.failOn) {
      throw new Error("page refused");
    }
    const offset = cursor === undefined ? 0 : Number(cursor.slice(1));
    const items = server.cards.slice(offset, offset + 100);
    const end = offset + items.length;
    return {
      items,
      next_cursor: end < server.cards.length ? `c${end}` : null,
    };
  });
  vi.spyOn(api, "getIssueCounts").mockImplementation(
    (): Promise<IssueCounts> => {
      if (counts === "fail") return Promise.reject(new Error("no counts"));
      if (counts === "pending") return new Promise(() => undefined);
      return Promise.resolve({
        open: 0,
        closed: counts,
        by_status: { [String(DONE.id)]: counts },
      });
    },
  );

  const client = testQueryClient();
  client.setQueryData(statusesQuery("p").queryKey, [DONE]);
  client.setQueryData(referenceConfigQuery("p").queryKey, {
    format: { prefix: "T", history: [] },
    autolinks: [],
  } satisfies ReferenceConfig);

  // BoardRoute reads its params strictly from "/authed/projects/$slug".
  const rootRoute = createRootRoute();
  const authedRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: "authed",
  });
  const projectRoute = createRoute({
    getParentRoute: () => authedRoute,
    path: "/projects/$slug",
  });
  const boardRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "board",
    component: () => (
      <Suspense fallback={<div>loading board</div>}>
        <BoardRoute />
      </Suspense>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([projectRoute.addChildren([boardRoute])]),
    ]),
    history: createMemoryHistory({ initialEntries: ["/projects/p/board"] }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );

  const column = () => view.getByTestId("column-Done");
  /** The number beside the column's name, or null when it shows none. */
  const count = () => {
    const heading = within(column()).getByRole("heading", { name: "Done" });
    const header = heading.parentElement as HTMLElement;
    return (
      header.querySelector(":scope > .todou-group-count")?.textContent ?? null
    );
  };
  /** The cards drawn in the column; the column carries the attribute too. */
  const cards = () => column().querySelectorAll("[data-return-id]").length;
  const loadMore = () =>
    within(column()).queryByRole("button", { name: "Load more" });
  return { view, server, column, count, cards, loadMore };
}

describe("a board column's header counts the whole status (T-813)", () => {
  it("shows the status's total, not the hundred cards read so far", async () => {
    const board = mountBoard({ stored: 729, counts: 729 });
    await waitFor(() => expect(board.cards()).toBe(100));
    await waitFor(() => expect(board.count()).toBe("729"));
  });

  it("shows no number while the total is unknown and the column is not read to the end", async () => {
    const board = mountBoard({ stored: 729, counts: "fail" });
    await waitFor(() => expect(board.cards()).toBe(100));
    await waitFor(() =>
      expect(vi.mocked(api.getIssueCounts)).toHaveBeenCalled(),
    );
    // A failed counts read has settled once the column has; give it the turn.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(board.count()).toBeNull();
  });

  it("counts a column read to the end before the total arrives", async () => {
    const board = mountBoard({ stored: 3, counts: "pending" });
    await waitFor(() => expect(board.cards()).toBe(3));
    expect(board.count()).toBe("3");
  });
});

describe("a board column loads more at its foot (T-813)", () => {
  it("offers the rest a hundred at a time", async () => {
    const board = mountBoard({ stored: 729, counts: 729 });
    await waitFor(() =>
      expect(within(board.column()).getByText("629 more")).toBeTruthy(),
    );
    board.server.cursors.length = 0;
    fireEvent.click(board.loadMore() as HTMLElement);
    await waitFor(() => expect(board.cards()).toBe(200));
    expect(board.server.cursors).toEqual(["c100"]);
    expect(within(board.column()).getByText("529 more")).toBeTruthy();
    expect(board.count()).toBe("729");
  });

  it("stops offering once the column is read to the end", async () => {
    const board = mountBoard({ stored: 150, counts: 150 });
    await waitFor(() => expect(board.loadMore()).not.toBeNull());
    fireEvent.click(board.loadMore() as HTMLElement);
    await waitFor(() => expect(board.cards()).toBe(150));
    expect(board.loadMore()).toBeNull();
    expect(within(board.column()).queryByText(/ more$/)).toBeNull();
  });

  it("answers a failed page at the foot, and its Retry loads it", async () => {
    const board = mountBoard({ stored: 729, counts: 729 });
    await waitFor(() => expect(board.loadMore()).not.toBeNull());
    board.server.failOn = "c100";
    fireEvent.click(board.loadMore() as HTMLElement);
    const failure = await within(board.column()).findByText(
      "Couldn't load more.",
    );
    expect(failure.getAttribute("title")).toBe("page refused");
    const retry = within(board.column()).getByRole("button", {
      name: /retry/i,
    });
    await waitFor(() => expect(document.activeElement).toBe(retry));
    expect(
      within(board.column()).queryByText(/Couldn't load this column/),
    ).toBeNull();
    expect(board.cards()).toBe(100);
    board.server.failOn = undefined;
    fireEvent.click(retry);
    await waitFor(() => expect(board.cards()).toBe(200));
    expect(within(board.column()).queryByText(/Couldn't load more/)).toBeNull();
  });

  it("offers nothing when the counts say every card is already here", async () => {
    // The server still hands back a cursor, as it does when the last page
    // ends exactly on the page boundary.
    const board = mountBoard({ stored: 101, counts: 100 });
    await waitFor(() => expect(board.cards()).toBe(100));
    await waitFor(() => expect(board.count()).toBe("100"));
    expect(board.loadMore()).toBeNull();
  });
});
