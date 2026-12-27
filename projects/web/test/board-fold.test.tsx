import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  type IssueListItem,
  type IssueListPage,
  MePrefs,
  type Project,
  type Status,
  type UserRef,
} from "@todou/shared";
import { Suspense } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boardFoldsKey } from "../src/lib/board-folds.ts";
import { BoardRoute } from "../src/pages/board.tsx";
import { layOutColumns } from "./board-layout.ts";
import { partOf } from "./orz-part.ts";
import { stubPointer } from "./pointer.ts";
import { testQueryClient } from "./render.tsx";

const ME = 7;
const PROJECT = 1;
const KEY = boardFoldsKey(ME, PROJECT);

const author: UserRef = {
  id: ME,
  login: "user",
  display_name: "User",
  kind: "human",
  avatar_url: null,
  owner: null,
};

const status = (id: number, name: string, color: string): Status => ({
  id,
  name,
  category: name === "Done" ? "closed" : "open",
  color,
  position: id,
  is_default: id === 1,
  remind_once: false,
});
const todo = status(1, "Todo", "#6b7280");
const next = status(2, "Next", "#06b6d4");
const done = status(3, "Done", "#22c55e");
const statuses = [todo, next, done];

function item(number: number, s: Status): IssueListItem {
  return {
    id: number * 10,
    number,
    title: `card ${number}`,
    body_preview: null,
    status: s,
    author,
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
  };
}

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });

/**
 * A project that remembers status moves and records every PATCH. `unread` is
 * how many comments the reader has yet to see on a card.
 */
function server(unread: Record<number, number> = {}) {
  const cards = new Map<number, Status>([
    [21, todo],
    [22, todo],
    [51, next],
    [61, done],
  ]);
  const patches: { number: number; status_id: number }[] = [];
  const fetchImpl = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = new URL(String(input), "http://test");
    const patch = url.pathname.match(/\/issues\/(\d+)$/);
    if (patch && init?.method === "PATCH") {
      const number = Number(patch[1]);
      const body = JSON.parse(String(init.body)) as { status_id: number };
      patches.push({ number, status_id: body.status_id });
      const moved = statuses.find((s) => s.id === body.status_id) as Status;
      cards.set(number, moved);
      return json({ ...item(number, moved), body: "" });
    }
    if (url.pathname.endsWith("/issues")) {
      const statusId = Number(url.searchParams.get("status"));
      const page: IssueListPage = {
        items: [...cards]
          .filter(([, s]) => s.id === statusId)
          .map(([number, s]) => ({
            ...item(number, s),
            unread: number in unread,
            unread_comments: unread[number] ?? 0,
          })),
        next_cursor: null,
      };
      return json(page);
    }
    if (url.pathname.endsWith("/watchers")) return json({ issues: {} });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { fetch: fetchImpl, patches };
}

/**
 * `localStorage` is a stand-in installed with `vi.stubGlobal`: on happy-dom a
 * spy on the real one, on the prototype or the instance, never fires. Keys
 * that are not folds go through to the real storage.
 */
let stored: Map<string, string>;

function installStorage() {
  const real = globalThis.localStorage;
  stored = new Map();
  const mine = (key: string) => key.startsWith("todou:board-folds:");
  vi.stubGlobal("localStorage", {
    getItem: (key: string) =>
      mine(key) ? (stored.get(key) ?? null) : real.getItem(key),
    setItem: (key: string, value: string) =>
      mine(key) ? stored.set(key, value) : real.setItem(key, value),
    removeItem: (key: string) =>
      mine(key) ? stored.delete(key) : real.removeItem(key),
    clear: () => stored.clear(),
    key: (i: number) => real.key(i),
    get length() {
      return real.length;
    },
  });
}

function mountBoard(
  { fetch }: { fetch: typeof globalThis.fetch },
  prefs: Partial<MePrefs> = {},
) {
  vi.stubGlobal("fetch", fetch);
  stubPointer("fine");
  const project: Project = {
    id: PROJECT,
    slug: "alpha",
    name: "Alpha",
    description: "",
    created_at: "2026-01-01T00:00:00Z",
    viewer_role: "writer",
  };
  const client = testQueryClient();
  client.setQueryData(["me"], author);
  client.setQueryData(["me-prefs"], { ...MePrefs.parse({}), ...prefs });
  client.setQueryData(["project", "alpha"], project);
  client.setQueryData(["statuses", "alpha"], statuses);
  client.setQueryData(["labels", "alpha"], []);
  client.setQueryData(["members", "alpha"], []);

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
    history: createMemoryHistory({
      initialEntries: ["/projects/alpha/board"],
    }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const column = (name: string) =>
  screen.getByTestId(`column-${name}`) as HTMLElement;

/** What the board draws a column's colour on. */
const boardTint = () =>
  partOf(document.querySelector("[data-slot=board]"), "board").tint;

const cardsIn = (name: string) =>
  [...column(name).querySelectorAll("[data-slot=board-card] a")].map(
    (a) => a.textContent,
  );

const button = (name: string) => screen.getByRole("button", { name });

const columnBox = (name: string) =>
  screen.queryByLabelText(`select every issue in ${name}`);

const ticked = () =>
  [
    ...document.querySelectorAll(
      "[data-slot=board-card-select] [role=checkbox]",
    ),
  ]
    .filter((box) => box.getAttribute("aria-checked") === "true")
    .map((box) => box.getAttribute("aria-label"));

let undoColumns: () => void = () => undefined;
beforeEach(() => {
  installStorage();
  undoColumns = layOutColumns();
});

afterEach(() => {
  undoColumns();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("folding a board column (T-915)", () => {
  it("draws a folded column with no cards and no select-all, and offers to unfold it", async () => {
    mountBoard(server());
    await screen.findByText("card 21");
    expect(columnBox("Todo")).not.toBeNull();

    fireEvent.click(button("Fold Todo"));

    await waitFor(() => expect(cardsIn("Todo")).toEqual([]));
    expect(columnBox("Todo")).toBeNull();
    expect(button("Unfold Todo")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Fold Todo" })).toBeNull();
    expect(stored.get(KEY)).toBe("[1]");
    // The column still says how many cards it holds.
    expect(within(column("Todo")).getByText("2")).toBeTruthy();
    // The other columns are untouched.
    expect(cardsIn("Next")).toEqual(["card 51"]);
  });

  it("adds a column's unread up on its head, and folded, says it and offers no more than to unfold (T-1140)", async () => {
    mountBoard(server({ 21: 3, 22: 2 }));
    await screen.findByText("card 21");
    const read = () =>
      within(column("Todo")).queryByRole("button", {
        name: "Mark Todo as read",
      });
    expect(read()?.textContent).toBe("5");
    expect(
      screen.queryByRole("button", { name: "Mark Next as read" }),
    ).toBeNull();

    fireEvent.click(button("Fold Todo"));
    await waitFor(() => expect(cardsIn("Todo")).toEqual([]));
    expect(read()).toBeNull();
    expect(within(column("Todo")).getByText("5")).toBeTruthy();
    expect(within(column("Todo")).getAllByRole("button")).toEqual([
      button("Unfold Todo"),
    ]);
  });

  it("keeps the fold across a remount", async () => {
    const first = mountBoard(server());
    await screen.findByText("card 21");
    fireEvent.click(button("Fold Todo"));
    await waitFor(() => expect(cardsIn("Todo")).toEqual([]));
    first.unmount();

    mountBoard(server());
    await screen.findByText("card 51");
    expect(button("Unfold Todo")).toBeTruthy();
    expect(cardsIn("Todo")).toEqual([]);
  });

  it("brings the cards back when unfolded", async () => {
    stored.set(KEY, "[1]");
    mountBoard(server());
    await screen.findByText("card 51");
    expect(cardsIn("Todo")).toEqual([]);

    fireEvent.click(button("Unfold Todo"));

    await waitFor(() =>
      expect(cardsIn("Todo")).toEqual(["card 21", "card 22"]),
    );
    expect(columnBox("Todo")).not.toBeNull();
    expect(stored.get(KEY)).toBe("[]");
  });

  it("moves a card into a folded column with Alt and an arrow", async () => {
    stored.set(KEY, "[3]");
    const api = server();
    mountBoard(api);
    const title = await screen.findByRole("link", { name: "card 51" });

    act(() => title.focus());
    fireEvent.keyDown(title, { key: "ArrowRight", altKey: true });

    await waitFor(() =>
      expect(api.patches).toEqual([{ number: 51, status_id: done.id }]),
    );
    expect(cardsIn("Next")).toEqual([]);
    expect(cardsIn("Done")).toEqual([]);
  });

  it("ignores a stored id that names no status", async () => {
    stored.set(KEY, "[99]");
    mountBoard(server());
    await screen.findByText("card 21");
    for (const name of ["Todo", "Next", "Done"]) {
      expect(button(`Fold ${name}`)).toBeTruthy();
    }
  });

  it("drops a column's cards from the selection when another tab folds it", async () => {
    mountBoard(server());
    await screen.findByText("card 21");
    fireEvent.click(screen.getByLabelText("select #21"));
    fireEvent.click(screen.getByLabelText("select #51"));
    expect(ticked()).toEqual(["select #21", "select #51"]);

    stored.set(KEY, "[1]");
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
    });

    await waitFor(() => expect(cardsIn("Todo")).toEqual([]));
    expect(ticked()).toEqual(["select #51"]);
    expect(screen.getByText("1 selected")).toBeTruthy();
  });
});

describe("a board column's status colour (T-915)", () => {
  it("wears its status's colour, on the header alone by default", async () => {
    mountBoard(server());
    await screen.findByText("card 21");
    expect(column("Next").getAttribute("data-color")).not.toBeNull();
    expect(boardTint()).toBe("header");
    // The stored colour itself, which the header's dot is drawn in too.
    expect(
      column("Next").style.getPropertyValue("--orz-board-column-color"),
    ).toBe(next.color);
  });

  it("tints the whole column when the account chose it", async () => {
    mountBoard(server(), { board_column_tint: "column" });
    await screen.findByText("card 21");
    expect(boardTint()).toBe("column");
  });
});
