import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
  type IssueCounts,
  type IssueListItem,
  type IssueListPage,
  MePrefs,
  type Project,
  type Status,
  type UserRef,
} from "@todou/shared";
import { Suspense } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prefsQuery } from "../src/api/prefs.ts";
import { BoardRoute } from "../src/pages/board.tsx";
import { layOutColumns } from "./board-layout.ts";
import { stubPointer } from "./pointer.ts";
import { testQueryClient } from "./render.tsx";

// The board page reads the column width exactly once per render, and a card's
// content reads the board's ref placement exactly once per render; nothing
// else on the board does either, so the call counts are the renders.
const renders = vi.hoisted(() => ({ page: 0, content: 0 }));
vi.mock("../src/api/useBoardWidth.ts", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/api/useBoardWidth.ts")>();
  return {
    ...actual,
    useBoardWidth: (() => {
      renders.page++;
      return actual.useBoardWidth();
    }) as typeof actual.useBoardWidth,
  };
});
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

vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // A bulk move says what it did with a plain `toast()` (T-797).
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  }),
}));

const author: UserRef = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human",
  avatar_url: null,
  owner: null,
};

const status = (id: number, name: string): Status => ({
  id,
  name,
  category: name === "Done" ? "closed" : "open",
  color: "#123456",
  position: id,
  is_default: id === 1,
  remind_once: false,
});
const todo = status(1, "Todo");
const next = status(2, "Next");
const done = status(3, "Done");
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
 * A project whose columns read back in the order the board shows them after
 * a move: the cards a move lands on top, a request's cards highest id first,
 * as the server orders a column (`updated_at desc, id desc`). So the refetch
 * after a move brings nothing new, and every render a test counts is the
 * move's own.
 */
function server() {
  const cards = new Map<number, { status: Status; stamp: number }>([
    [21, { status: todo, stamp: 4 }],
    [22, { status: todo, stamp: 3 }],
    [51, { status: next, stamp: 2 }],
    [52, { status: next, stamp: 1 }],
    [61, { status: done, stamp: 0 }],
  ]);
  let clock = 10;
  const settled = { requests: 0 };
  const move = (numbers: number[], statusId: number) => {
    const to = statuses.find((s) => s.id === statusId) as Status;
    clock++;
    for (const number of numbers)
      cards.set(number, { status: to, stamp: clock });
    settled.requests++;
    return to;
  };
  const fetchImpl = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = new URL(String(input), "http://test");
    if (url.pathname.endsWith("/issues/bulk") && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as {
        numbers: number[];
        commands: { status_id: number }[];
      };
      const to = move(body.numbers, body.commands[0]?.status_id as number);
      return json({ issues: body.numbers.map((n) => item(n, to)) });
    }
    const patch = url.pathname.match(/\/issues\/(\d+)$/);
    if (patch && init?.method === "PATCH") {
      const number = Number(patch[1]);
      const body = JSON.parse(String(init.body)) as { status_id: number };
      const to = move([number], body.status_id);
      return json({ ...item(number, to), body: "" });
    }
    if (url.pathname.endsWith("/issues/counts")) {
      const by_status: Record<string, number> = {};
      for (const { status: s } of cards.values()) {
        by_status[String(s.id)] = (by_status[String(s.id)] ?? 0) + 1;
      }
      const all = [...cards.values()];
      const counts: IssueCounts = {
        open: all.filter(({ status: s }) => s.category === "open").length,
        closed: all.filter(({ status: s }) => s.category === "closed").length,
        by_status,
      };
      return json(counts);
    }
    if (url.pathname.endsWith("/issues")) {
      const statusId = Number(url.searchParams.get("status"));
      const page: IssueListPage = {
        items: [...cards]
          .filter(([, card]) => card.status.id === statusId)
          .sort(([a, x], [b, y]) => y.stamp - x.stamp || b - a)
          .map(([number, card]) => item(number, card.status)),
        next_cursor: null,
      };
      return json(page);
    }
    if (url.pathname.endsWith("/watchers")) return json({ issues: {} });
    if (url.pathname.endsWith("/me/prefs")) return json(MePrefs.parse({}));
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { fetch: fetchImpl, settled };
}

function mountBoard(fetchImpl: typeof fetch): QueryClient {
  vi.stubGlobal("fetch", fetchImpl);
  stubPointer("fine");
  const project: Project = {
    id: 1,
    slug: "alpha",
    name: "Alpha",
    description: "",
    created_at: "2026-01-01T00:00:00Z",
    viewer_role: "writer",
  };
  const client = testQueryClient();
  client.setQueryData(["me"], author);
  // Held, as a signed-in page holds them: a read that keeps failing would be
  // retried by each card a move mounts, and redraw the page each time.
  client.setQueryData(prefsQuery.queryKey, MePrefs.parse({}));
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
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return client;
}

const column = (name: string) =>
  screen.getByTestId(`column-${name}`) as HTMLElement;

const cardsIn = (name: string) =>
  [...column(name).querySelectorAll("[data-slot=board-card]")].map((card) =>
    Number(card.getAttribute("data-sweep-key")),
  );

const titleOf = (number: number) =>
  within(
    document.querySelector<HTMLElement>(
      `[data-slot=board-card][data-sweep-key="${number}"]`,
    ) as HTMLElement,
  ).getByRole("link", { name: `card ${number}` });

/** Every request answered, every read and write over, and a beat for what follows. */
async function settle(client: QueryClient) {
  await waitFor(() => {
    expect(client.isFetching()).toBe(0);
    expect(client.isMutating()).toBe(0);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
  await waitFor(() => {
    expect(client.isFetching()).toBe(0);
    expect(client.isMutating()).toBe(0);
  });
}

async function boardReady(client: QueryClient) {
  await screen.findByText("card 61");
  await settle(client);
  renders.page = 0;
  renders.content = 0;
}

let undoColumns: () => void = () => undefined;
beforeEach(() => {
  undoColumns = layOutColumns();
  localStorage.clear();
});

afterEach(() => {
  undoColumns();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("what a move draws (T-959)", () => {
  it("draws the page once and no card's content but the moved one's", async () => {
    const { fetch, settled } = server();
    const client = mountBoard(fetch);
    await boardReady(client);

    // The first of Todo, so the card under it moves up, onto the top of
    // Next, so both cards there move down.
    const title = titleOf(21);
    act(() => title.focus());
    fireEvent.keyDown(title, { key: "ArrowRight", altKey: true });
    await waitFor(() => expect(settled.requests).toBe(1));
    await settle(client);

    expect(cardsIn("Next")).toEqual([21, 51, 52]);
    expect(cardsIn("Todo")).toEqual([22]);
    expect.soft(renders.page).toBe(1);
    expect.soft(renders.content).toBe(1);
  });

  it("draws the page once to clear the ticks and once for the move, and no card's content but the moved ones'", async () => {
    const { fetch, settled } = server();
    const client = mountBoard(fetch);
    await screen.findByText("card 61");
    fireEvent.click(screen.getByLabelText("select #21"));
    fireEvent.click(screen.getByLabelText("select #22"));
    await settle(client);
    renders.page = 0;
    renders.content = 0;

    const title = titleOf(21);
    act(() => title.focus());
    fireEvent.keyDown(title, { key: "ArrowRight", altKey: true });
    await waitFor(() => expect(settled.requests).toBe(1));
    await settle(client);

    expect(cardsIn("Next")).toEqual([22, 21, 51, 52]);
    expect(cardsIn("Todo")).toEqual([]);
    expect.soft(renders.page).toBe(2);
    expect.soft(renders.content).toBe(2);
  });

  it("draws the page once for a move while a column is folded", async () => {
    const { fetch, settled } = server();
    const client = mountBoard(fetch);
    await screen.findByText("card 61");
    fireEvent.click(screen.getByRole("button", { name: "Fold Done" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Fold Done" })).toBeNull(),
    );
    await settle(client);
    renders.page = 0;
    renders.content = 0;

    const title = titleOf(21);
    act(() => title.focus());
    fireEvent.keyDown(title, { key: "ArrowRight", altKey: true });
    await waitFor(() => expect(settled.requests).toBe(1));
    await settle(client);

    expect(cardsIn("Next")).toEqual([21, 51, 52]);
    expect.soft(renders.page).toBe(1);
  });
});
