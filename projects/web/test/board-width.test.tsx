import { POINTER_FINE } from "@orz/ui/hooks/use-media-query";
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
import { boardWidthKey } from "../src/lib/board-width.ts";
import { MD_UP } from "../src/lib/breakpoints.ts";
import { BoardRoute } from "../src/pages/board.tsx";
import { testQueryClient } from "./render.tsx";

const ME = 7;
const PROJECT = 1;
const KEY = boardWidthKey(ME);

const author: UserRef = {
  id: ME,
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
  color: "#6b7280",
  position: id,
  is_default: id === 1,
});
const statuses = [status(1, "Todo"), status(2, "Next"), status(3, "Done")];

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

/** One card per column; everything else the page asks for is a 404. */
const fetchBoard = (async (input: RequestInfo | URL): Promise<Response> => {
  const url = new URL(String(input), "http://test");
  if (url.pathname.endsWith("/issues")) {
    const s = statuses.find(
      (each) => each.id === Number(url.searchParams.get("status")),
    ) as Status;
    const page: IssueListPage = {
      items: [item(s.id * 10, s)],
      next_cursor: null,
    };
    return json(page);
  }
  if (url.pathname.endsWith("/watchers")) return json({ issues: {} });
  return new Response("{}", { status: 404 });
}) as typeof fetch;

/**
 * `localStorage` is a stand-in installed with `vi.stubGlobal`: on happy-dom a
 * spy on the real one never fires.
 */
let stored: Map<string, string>;

function installStorage() {
  stored = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
    clear: () => stored.clear(),
    key: (i: number) => [...stored.keys()][i] ?? null,
    get length() {
      return stored.size;
    },
  });
}

/** A mouse, on a window `md` wide or not. */
function stubMedia({ md }: { md: boolean }) {
  const real = window.matchMedia.bind(window);
  const answer = (query: string, matches: boolean) => ({
    matches,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  });
  vi.stubGlobal("matchMedia", (query: string) =>
    query === POINTER_FINE
      ? answer(query, true)
      : query === MD_UP
        ? answer(query, md)
        : real(query),
  );
}

function mountBoard({
  md = true,
  role = "writer",
}: {
  md?: boolean;
  role?: Project["viewer_role"];
} = {}) {
  vi.stubGlobal("fetch", fetchBoard);
  stubMedia({ md });
  const project: Project = {
    id: PROJECT,
    slug: "alpha",
    name: "Alpha",
    description: "",
    created_at: "2026-01-01T00:00:00Z",
    viewer_role: role,
  };
  const client = testQueryClient();
  client.setQueryData(["me"], author);
  client.setQueryData(["me-prefs"], MePrefs.parse({}));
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

const columnClasses = () =>
  statuses.map((s) => screen.getByTestId(`column-${s.name}`).className);

/** Every column stands at this width, and none shares out the row. */
function expectColumns(width: string) {
  for (const className of columnClasses()) {
    const classes = className.split(/\s+/);
    expect(classes).toContain(width);
    expect(classes).toContain("md:flex-none");
    expect(classes).not.toContain("md:flex-1");
    expect(classes).not.toContain("md:basis-0");
  }
}

const moreButton = () =>
  screen.queryByRole("button", { name: /^More actions/ });

/** The ⋯'s row for the width: its name, then the width in use. */
const widthItem = () =>
  screen
    .queryAllByRole("menuitem")
    .find((entry) => entry.textContent?.startsWith("Column width")) ?? null;

/** Radix opens the ⋯ on pointerdown, not on click. */
async function openMore() {
  fireEvent.pointerDown(moreButton() as HTMLElement, {
    button: 0,
    pointerType: "mouse",
  });
  await waitFor(() => expect(widthItem()).not.toBeNull());
  return widthItem() as HTMLElement;
}

async function openWidthMenu() {
  fireEvent.click(await openMore());
  await waitFor(() =>
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(3),
  );
}

const checkedWidth = () =>
  screen
    .getAllByRole("menuitemradio")
    .filter((entry) => entry.getAttribute("aria-checked") === "true")
    .map((entry) => entry.textContent);

beforeEach(() => {
  installStorage();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the board's column width (T-941)", () => {
  it("stands every column at Medium when nothing is stored", async () => {
    mountBoard();
    await screen.findByText("card 10");
    expectColumns("md:not-data-folded:w-80");
    // The selection bar's idle state carries the ⋯ too.
    expect(screen.getByRole("checkbox", { name: "Select all" })).toBeTruthy();
    expect(moreButton()).not.toBeNull();
  });

  it("stands every column at the stored width", async () => {
    stored.set(KEY, "wide");
    mountBoard();
    await screen.findByText("card 10");
    expectColumns("md:not-data-folded:w-88");
  });

  it("reads a width it does not know as Medium", async () => {
    stored.set(KEY, "huge");
    mountBoard();
    await screen.findByText("card 10");
    expectColumns("md:not-data-folded:w-80");
  });

  it("leaves a folded column orz's strip", async () => {
    stored.set(KEY, "wide");
    stored.set(boardFoldsKey(ME, PROJECT), "[3]");
    mountBoard();
    await screen.findByText("card 10");
    const doneColumn = screen.getByTestId("column-Done");
    expect(doneColumn.hasAttribute("data-folded")).toBe(true);
    // The width is orz's own there: the one the reader chose is written for an
    // open column alone.
    expect(
      doneColumn.className.split(/\s+/).filter((c) => /(^|:)w-/.test(c)),
    ).toEqual(["md:not-data-folded:w-88"]);
    expect(screen.getByTestId("column-Todo").hasAttribute("data-folded")).toBe(
      false,
    );
  });
});

describe("Column width in the ⋯ (T-941)", () => {
  it("is in the ⋯ whatever the room, and never on the bar", async () => {
    mountBoard();
    await screen.findByText("card 10");
    expect(screen.queryByRole("button", { name: /Column width/ })).toBeNull();

    const item = await openMore();

    expect(item.textContent).toBe("Column widthMedium");
    expect(item.querySelector("[data-slot=toolbar-active-mark]")).toBeNull();
  });

  it("checks the width in use in its submenu", async () => {
    mountBoard();
    await screen.findByText("card 10");

    await openWidthMenu();

    expect(
      screen.getAllByRole("menuitemradio").map((entry) => entry.textContent),
    ).toEqual(["Narrow", "Medium", "Wide"]);
    expect(checkedWidth()).toEqual(["Medium"]);
  });

  it("widens every column and keeps the choice when Wide is picked", async () => {
    mountBoard();
    await screen.findByText("card 10");
    await openWidthMenu();

    fireEvent.click(screen.getByRole("menuitemradio", { name: "Wide" }));

    await waitFor(() => expectColumns("md:not-data-folded:w-88"));
    expect(stored.get(KEY)).toBe("wide");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    const item = await openMore();
    expect(item.textContent).toBe("Column widthWide");
    // Marked as set away from Medium.
    expect(
      item.querySelector("[data-slot=toolbar-active-mark]"),
    ).not.toBeNull();
  });

  it("follows a width picked in another tab", async () => {
    mountBoard();
    await screen.findByText("card 10");

    stored.set(KEY, "narrow");
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
    });

    await waitFor(() => expectColumns("md:not-data-folded:w-72"));
    expect((await openMore()).textContent).toBe("Column widthNarrow");
  });

  it("is in the ⋯ of a reader who cannot select cards", async () => {
    mountBoard({ role: "reader" });
    await screen.findByText("card 10");
    // The plain bar, not the selection bar's idle state.
    expect(screen.queryByRole("checkbox", { name: "Select all" })).toBeNull();
    expect((await openMore()).textContent).toBe("Column widthMedium");
  });

  it("keeps no ⋯ of its own below md, where a column is a swipe page", async () => {
    mountBoard({ md: false });
    await screen.findByText("card 10");
    expect(moreButton()).toBeNull();
    expect(widthItem()).toBeNull();
  });
});
