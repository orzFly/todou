import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import type {
  IssueListItem,
  MemberRole,
  Project,
  ReferenceConfig,
  Status,
} from "@todou/shared";
import { Suspense } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boardColumnQuery } from "../src/api/board.ts";
import { api, statusesQuery } from "../src/api/queries.ts";
import { referenceConfigQuery } from "../src/api/references.ts";
import { BoardRoute } from "../src/pages/board.tsx";
import { columnMiddle, layOutColumns } from "./board-layout.ts";
import { testQueryClient } from "./render.tsx";

// Each render of a card's content reads the board's ref placement exactly
// once, and each render of a column registers its pagination lane exactly
// once; nothing else on a bare board does either, so the call counts are the
// renders.
const renders = vi.hoisted(() => ({ content: 0, columns: 0 }));
vi.mock("../src/api/prefs.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/api/prefs.ts")>();
  return {
    ...actual,
    useRefPlacement: ((
      surface: Parameters<typeof actual.useRefPlacement>[0],
    ) => {
      if (surface === "board") renders.content++;
      return actual.useRefPlacement(surface);
    }) as typeof actual.useRefPlacement,
  };
});
vi.mock(
  "../src/components/shared/return-context.tsx",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../src/components/shared/return-context.tsx")
      >();
    return {
      ...actual,
      useRegisterReturnLane: (
        lane: Parameters<typeof actual.useRegisterReturnLane>[0],
      ) => {
        renders.columns++;
        return actual.useRegisterReturnLane(lane);
      },
    };
  },
);

let undoColumns: () => void = () => undefined;
beforeEach(() => {
  undoColumns = layOutColumns();
});
afterEach(() => {
  undoColumns();
  vi.restoreAllMocks();
});

const status = (id: number, name: string): Status => ({
  id,
  name,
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

function renderBoard(role: MemberRole = "writer") {
  const todo = status(1, "Todo");
  const next = status(2, "Next");
  const done = status(3, "Done");
  const client = testQueryClient();
  client.setDefaultOptions({
    queries: { retry: false, staleTime: Infinity },
    mutations: { retry: false },
  });
  client.setQueryData(statusesQuery("p").queryKey, [todo, next, done]);
  client.setQueryData(["project", "p"], {
    id: 1,
    slug: "p",
    name: "P",
    description: "",
    created_at: "2026-01-01T00:00:00Z",
    viewer_role: role,
  } satisfies Project);
  client.setQueryData(["labels", "p"], []);
  client.setQueryData(["members", "p"], []);
  client.setQueryData(boardColumnQuery("p", todo.id).queryKey, {
    items: [1, 2, 3, 4].map((n) => card(n, todo)),
    next_cursor: null,
  });
  client.setQueryData(boardColumnQuery("p", next.id).queryKey, {
    items: [9].map((n) => card(n, next)),
    next_cursor: null,
  });
  client.setQueryData(boardColumnQuery("p", done.id).queryKey, {
    items: [5, 6, 7, 8].map((n) => card(n, done)),
    next_cursor: null,
  });
  client.setQueryData(referenceConfigQuery("p").queryKey, {
    format: { prefix: "P", history: [] },
    autolinks: [],
  } satisfies ReferenceConfig);
  vi.spyOn(api, "getMutes").mockResolvedValue({ issues: [], projects: [] });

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
  const issueRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number",
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        projectRoute.addChildren([boardRoute, issueRoute]),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: ["/projects/p/board"] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const mouse = {
  pointerId: 1,
  pointerType: "mouse",
  isPrimary: true,
  button: 0,
  buttons: 1,
};

const ghost = () =>
  document.querySelector<HTMLElement>("[data-slot=board-ghost]");

/** Over the middle of column `index`, and a pause there for the board. */
async function hover(index: number) {
  fireEvent.pointerMove(document, { ...mouse, ...columnMiddle(index) });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

/** Columns' and cards' follow-up renders (overlay scrollbars, watchers). */
const quiet = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });

describe("board drag re-renders (T-691)", () => {
  it("draws no card and no column again while a card is dragged across the board", async () => {
    const view = renderBoard();
    const title = await view.findByRole("link", { name: /issue 1$/ });
    await quiet();

    renders.content = 0;
    renders.columns = 0;
    fireEvent.pointerDown(title, { ...mouse, ...columnMiddle(0, 40) });
    fireEvent.pointerMove(document, { ...mouse, ...columnMiddle(0, 80) });
    await waitFor(() => expect(ghost()).not.toBeNull());
    // Over Next, then Done: the place opens in each, and the cards there
    // move down for it.
    await hover(1);
    await hover(2);
    await waitFor(() =>
      expect(
        view
          .getByTestId("column-Done")
          .querySelector("[data-slot=board-placeholder]"),
      ).not.toBeNull(),
    );
    // Eight cards on the board: before T-691 each of them re-rendered at
    // least twice here. The copy under the pointer is the card's own DOM.
    expect(renders.content).toBe(0);
    expect(renders.columns).toBe(0);

    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.pointerUp(document, { ...mouse, ...columnMiddle(2) });
    await waitFor(() => expect(ghost()).toBeNull());
    await waitFor(() =>
      expect(view.getAllByRole("link", { name: /issue 1$/ })).toHaveLength(1),
    );
    // The card the drag lifted out of its column, back in it.
    expect(renders.content).toBe(1);
    expect(renders.columns).toBe(0);
  });

  it("carries a selection without drawing the cards it carries again (T-708)", async () => {
    const view = renderBoard();
    await view.findByRole("link", { name: /issue 1$/ });
    await quiet();
    fireEvent.click(view.getByLabelText("select P-1"));
    fireEvent.click(view.getByLabelText("select P-6"));
    await quiet();

    renders.content = 0;
    renders.columns = 0;
    const title = view.getByRole("link", { name: /issue 1$/ });
    fireEvent.pointerDown(title, { ...mouse, ...columnMiddle(0, 40) });
    fireEvent.pointerMove(document, { ...mouse, ...columnMiddle(0, 80) });
    await waitFor(() =>
      expect(ghost()?.querySelector(":scope > span")?.textContent).toBe("2"),
    );
    await hover(1);
    await hover(2);
    expect(renders.content).toBe(0);
    expect(renders.columns).toBe(0);

    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.pointerUp(document, { ...mouse, ...columnMiddle(2) });
    await waitFor(() => expect(ghost()).toBeNull());
    await waitFor(() => {
      expect(view.getAllByRole("link", { name: /issue 1$/ })).toHaveLength(1);
      expect(view.getAllByRole("link", { name: /issue 6$/ })).toHaveLength(1);
    });
    // The two lifted cards, back where they were.
    expect(renders.content).toBe(2);
    expect(renders.columns).toBe(0);
  });
});

describe("a board whose cards the reader may not move (T-1090)", () => {
  it.each(["reader", "guest", "reporter"] as const)(
    "lifts no card for a %s, by the pointer or by key",
    async (role) => {
      const update = vi.spyOn(api, "updateIssue");
      const view = renderBoard(role);
      const title = await view.findByRole("link", { name: /issue 1$/ });
      await quiet();
      fireEvent.pointerDown(title, { ...mouse, ...columnMiddle(0, 40) });
      fireEvent.pointerMove(document, { ...mouse, ...columnMiddle(0, 80) });
      fireEvent.pointerMove(document, { ...mouse, ...columnMiddle(1) });
      await quiet();
      expect(ghost()).toBeNull();
      fireEvent.pointerUp(document, { ...mouse, ...columnMiddle(1) });

      act(() => title.focus());
      fireEvent.keyDown(title, { key: "ArrowRight", altKey: true });
      await quiet();
      expect(update).not.toHaveBeenCalled();
      expect(
        view.getByTestId("column-Todo").querySelector("a[href$='/issues/1']"),
      ).not.toBeNull();
    },
  );
});
