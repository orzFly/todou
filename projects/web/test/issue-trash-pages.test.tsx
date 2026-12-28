import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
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
import type { IssueCounts, IssueListItem, Status } from "@todou/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issueSearchSchema } from "../src/api/issues.ts";
import { api } from "../src/api/queries.ts";
import { TrashView } from "../src/pages/issue-list.tsx";
import { pageOnItsOwn, testQueryClient } from "./render.tsx";

/**
 * A trash of more than a page (T-1137): it is read on with Load more, and
 * narrowed by the project list's own Keyword.
 */

const AUTHOR = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};

const TODO: Status = {
  id: 2,
  name: "Todo",
  category: "open",
  color: "#123456",
  position: 1,
  is_default: true,
  remind_once: false,
};

const card = (number: number, title: string): IssueListItem => ({
  id: 1000 + number,
  number,
  title,
  body_preview: null,
  body_edited_at: null,
  status: TODO,
  author: AUTHOR,
  assignees: [],
  labels: [],
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  open_questions: 0,
  spec_version: null,
  spec_review_status: null,
  spec_unresolved_comments: 0,
  deleted_at: "2026-02-01T00:00:00Z",
  deleted_by: AUTHOR,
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

const range = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => from + i);

type Read = { q?: string; cursor?: string; limit?: number; deleted?: boolean };

/** `count` trashed cards, the last one thrown away first in the list. */
function serve(count: number) {
  const server = {
    cards: range(1, count).map((n) => card(n, `card ${n}`)),
    /** Words of a card's body, which a list row does not carry. */
    bodies: new Map<number, string>(),
    reads: [] as Read[],
    counted: [] as Read[],
    onRead: (_: Read): Promise<void> | void => {},
    onCount: (_: Read): Promise<void> | void => {},
  };
  const matching = (q = "") =>
    server.cards.filter((c) =>
      `${c.title}\n${server.bodies.get(c.number) ?? ""}`
        .toLowerCase()
        .includes(q.toLowerCase()),
    );
  vi.spyOn(api, "listIssues").mockImplementation((async (
    _slug: string,
    query: Read,
  ) => {
    server.reads.push(query);
    await server.onRead(query);
    const all = matching(query.q);
    const from = query.cursor === undefined ? 0 : Number(query.cursor);
    const rest = all.filter((c) => c.number > from);
    const items = rest.slice(0, query.limit ?? 30);
    return {
      items,
      next_cursor:
        items.length < rest.length ? String(items.at(-1)?.number) : null,
    };
  }) as never);
  vi.spyOn(api, "getIssueCounts").mockImplementation((async (
    _slug: string,
    query: Read,
  ): Promise<IssueCounts> => {
    server.counted.push(query);
    await server.onCount(query);
    const all = matching(query.q).length;
    // Closed cards go to the trash as well.
    return { open: all - 1, closed: 1, by_status: {} };
  }) as never);
  vi.spyOn(api, "restoreIssue").mockImplementation((async (
    _slug: string,
    number: number,
  ) => {
    server.cards = server.cards.filter((c) => c.number !== number);
    return {};
  }) as never);
  return server;
}

const failed = (status: number) =>
  Object.assign(new Error("the server had a problem"), { status });

async function mount(
  count: number,
  {
    entry = "/projects/p?deleted=true",
    set,
  }: {
    entry?: string;
    set?: (server: ReturnType<typeof serve>) => void;
  } = {},
) {
  const server = serve(count);
  set?.(server);
  pageOnItsOwn();
  const client: QueryClient = testQueryClient();
  client.setQueryData(["me"], { ...AUTHOR, email: null });
  client.setQueryData(["project", "p"], {
    id: 1,
    slug: "p",
    name: "P",
    description: "",
    created_at: "2026-01-01T00:00:00Z",
    viewer_role: "admin",
  });
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const listRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/projects/$slug",
    validateSearch: (search: Record<string, unknown>) =>
      issueSearchSchema.parse(search),
    component: function Trash() {
      return <TrashView slug="p" search={listRoute.useSearch()} />;
    },
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([listRoute]),
    history: createMemoryHistory({ initialEntries: [entry] }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const settled = () => waitFor(() => expect(client.isFetching()).toBe(0));
  await screen.findByRole("heading", { level: 1, name: "Trash" });
  await settled();
  const rows = () =>
    [...view.container.querySelectorAll<HTMLElement>("[data-return-id]")].map(
      (row) => Number(row.dataset.returnId) - 1000,
    );
  const more = () => screen.queryByRole("button", { name: "Load more" });
  const restore = async (number: number) => {
    const row = view.container.querySelector(
      `[data-return-id="${1000 + number}"]`,
    );
    const button = [...(row?.querySelectorAll("button") ?? [])].find(
      (b) => b.textContent === "Restore",
    );
    await act(async () => fireEvent.click(button as HTMLElement));
    await settled();
  };
  return { ...view, server, client, router, settled, rows, more, restore };
}

const keyword = () => screen.getByRole("button", { name: /^Keyword/ });

function type(value: string) {
  const name = "Title or body contains";
  if (screen.queryByRole("searchbox", { name }) === null) {
    fireEvent.click(keyword());
  }
  fireEvent.change(screen.getByRole("searchbox", { name }), {
    target: { value },
  });
}

/** Past the box's own wait, and what it then asks for. */
const answered = async (view: Awaited<ReturnType<typeof mount>>) => {
  await act(() => new Promise((resolve) => setTimeout(resolve, 350)));
  await view.settled();
};

const wordInAddress = (view: Awaited<ReturnType<typeof mount>>) =>
  (view.router.state.location.search as { q?: string }).q;

beforeEach(() => {
  pageOnItsOwn();
});
afterEach(() => vi.restoreAllMocks());

describe("a trash longer than a page", () => {
  it("is read on to its end, and says how many are left", async () => {
    const view = await mount(75);
    expect(view.rows()).toEqual(range(1, 30));
    expect(view.container.textContent).toContain("45 more");

    fireEvent.click(view.more() as HTMLElement);
    await waitFor(() => expect(view.rows()).toEqual(range(1, 60)));
    await view.settled();
    expect(view.container.textContent).toContain("15 more");

    fireEvent.click(view.more() as HTMLElement);
    await waitFor(() => expect(view.rows()).toEqual(range(1, 75)));
    expect(view.more()).toBeNull();
    expect(view.container.textContent).not.toMatch(/\d more/);
  });

  it("offers nothing further where a page holds them all", async () => {
    const view = await mount(30);
    expect(view.rows()).toEqual(range(1, 30));
    expect(view.more()).toBeNull();
  });

  it("brings up the next card as one is restored, as deep as it was", async () => {
    const view = await mount(95);
    fireEvent.click(view.more() as HTMLElement);
    await waitFor(() => expect(view.rows()).toHaveLength(60));
    await view.settled();
    await view.restore(3);
    expect(view.rows()).toEqual([1, 2, ...range(4, 58)]);
    expect(view.container.textContent).toContain("34 more");
  });

  it("answers a page that failed at the foot, with a Retry", async () => {
    const view = await mount(200);
    let broken = true;
    view.server.onRead = () => {
      if (broken) throw failed(500);
    };
    // The first is here already; what stands behind it could not be read.
    fireEvent.click(view.more() as HTMLElement);
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(view.rows()).toEqual(range(1, 60));
    expect(view.container.textContent).toContain("Couldn't load more");
    expect(view.container.textContent).not.toContain("Couldn't load the trash");

    broken = false;
    fireEvent.click(retry);
    await waitFor(() => expect(view.more()).not.toBeNull());
    expect(view.rows()).toEqual(range(1, 60));
    expect(view.container.textContent).toContain("140 more");
  });

  it("keeps its rows when it could not be read again, and says so", async () => {
    const view = await mount(45);
    view.server.onRead = () => {
      throw failed(500);
    };
    await act(async () => {
      await view.client.invalidateQueries({ queryKey: ["issues", "p"] });
    });
    await screen.findByRole("button", { name: "Retry" });
    expect(view.rows()).toEqual(range(1, 30));
  });

  it("still reads on when the number left could not be read", async () => {
    const view = await mount(45, {
      set: (server) => {
        server.onCount = () => {
          throw failed(500);
        };
      },
    });
    expect(view.container.textContent).not.toMatch(/\d more/);
    fireEvent.click(view.more() as HTMLElement);
    await waitFor(() => expect(view.rows()).toEqual(range(1, 45)));
  });
});

describe("the trash's Keyword", () => {
  it("narrows what is here at once, then asks for the rest", async () => {
    const view = await mount(75);
    view.server.reads.length = 0;
    view.server.counted.length = 0;
    type("card 7");
    // 70 and on are not among the cards that are here.
    expect(view.rows()).toEqual([7]);
    expect(view.more()).toBeNull();
    expect(view.server.reads).toEqual([]);

    await answered(view);
    expect(view.rows()).toEqual([7, ...range(70, 6)]);
    expect(wordInAddress(view)).toBe("card 7");
    expect(view.router.state.location.search).toMatchObject({ deleted: true });
    expect(view.server.reads).toEqual([
      { q: "card 7", deleted: true, limit: 60 },
    ]);
    expect(view.server.counted).toEqual([{ q: "card 7", deleted: true }]);
  });

  it("counts and pages the cards it keeps", async () => {
    const view = await mount(200);
    type("card 1");
    await answered(view);
    // 1, 10 to 19, 100 to 199.
    expect(view.rows()).toHaveLength(30);
    expect(view.container.textContent).toContain("81 more");
    fireEvent.click(view.more() as HTMLElement);
    await waitFor(() => expect(view.rows()).toHaveLength(60));
    await view.settled();
    expect(view.container.textContent).toContain("51 more");
  });

  it("finds a card by its body, as the project list does", async () => {
    const view = await mount(75, {
      set: (server) => server.bodies.set(71, "a wheelbarrow"),
    });
    type("wheelbarrow");
    expect(view.rows()).toEqual([]);
    expect(view.container.textContent).toContain("Searching…");
    await answered(view);
    expect(view.rows()).toEqual([71]);
  });

  it("says none match, and Clear filters brings the trash back", async () => {
    const view = await mount(3);
    type("nowhere");
    await answered(view);
    expect(screen.getByText("No issues match")).toBeTruthy();
    expect(screen.queryByText("The trash is empty")).toBeNull();
    const clear = screen.getByRole("link", { name: "Clear filters" });
    await act(async () => fireEvent.click(clear));
    await view.settled();
    expect(view.rows()).toEqual([1, 2, 3]);
    expect(view.router.state.location.search).toEqual({ deleted: true });
    expect(keyword().textContent).toBe("Keyword");
  });

  it("is there when the address carries the word", async () => {
    const view = await mount(75, {
      entry: "/projects/p?q=card+7&deleted=true",
    });
    expect(view.rows()).toEqual([7, ...range(70, 6)]);
    expect(keyword().textContent).toContain("“card 7”");
  });

  it("stays, and what is typed in it, while the first read is out", async () => {
    let answer = () => {};
    const view = await mount(3, {
      set: (server) => {
        const held = new Promise<void>((resolve) => {
          answer = resolve;
        });
        server.onRead = () => held;
        // `mount` waits for what is out, so it is let go in the background.
        setTimeout(() => {
          type("card 2");
          answer();
        }, 50);
      },
    });
    expect(
      screen.getByRole<HTMLInputElement>("searchbox", {
        name: "Title or body contains",
      }).value,
    ).toBe("card 2");
    await answered(view);
    expect(view.rows()).toEqual([2]);
  });

  it("is the one filter the trash has", async () => {
    await mount(3);
    const bar = screen.getByRole("toolbar", { name: "Trash" });
    const commands = [
      ...within(bar).queryAllByRole("link"),
      ...within(bar).queryAllByRole("button"),
    ];
    expect(
      commands.map((el) => el.getAttribute("aria-label") ?? el.textContent),
    ).toEqual(["Back to Issues", "Keyword"]);
    // The way back stands ahead of the title, as on a card (T-1184).
    expect(
      [...bar.querySelectorAll("a, h1")].map((el) => el.tagName).slice(0, 2),
    ).toEqual(["A", "H1"]);
  });
});
