import {
  focusManager,
  type QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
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
  waitFor,
  within,
} from "@testing-library/react";
import type {
  IssueListItem,
  Label,
  Me,
  Project,
  ReferenceDirectory,
} from "@todou/shared";
import { SEARCH_SCHEMA } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  api,
  labelsQuery,
  meQuery,
  projectQuery,
  projectsQuery,
} from "../src/api/queries.ts";
import {
  referenceConfigQuery,
  referenceDirectoryQuery,
} from "../src/api/references.ts";
import { searchIssueRefQuery as issueRefQuery } from "../src/api/search-refs.ts";
import { historyKey } from "../src/components/search-box.tsx";
import { AppShell } from "../src/components/shell.tsx";
import { SearchResults } from "../src/pages/search.tsx";
import { testQueryClient } from "./render.tsx";
import {
  COMMENT_SPELLED,
  COMMENT_TARGET,
  COMMENT_TITLE,
  installSearchCommentHTTP,
  seedSearchCommentContext,
} from "./search-comment-fixture.ts";
import { todouLook } from "./todou-look.ts";

const look = await todouLook();

/**
 * The viewport happy-dom answers `matchMedia` from. Tailwind is not loaded
 * here, so nothing in this file can be told apart by its classes — which
 * half of the header is mounted is exactly what `useMediaQuery` decides, and
 * that is what these cases read.
 */
const happyDom = globalThis as unknown as {
  happyDOM: { setViewport: (viewport: { width?: number }) => void };
};

const me: Me = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human",
  avatar_url: null,
  owner: null,
  email: null,
  is_instance_admin: false,
  created_at: "2026-01-01T00:00:00Z",
};

const status = {
  id: 1,
  name: "Next",
  category: "open" as const,
  color: "#3b82f6",
  position: 1,
  is_default: false,
  remind_once: false,
};

const refItem = (number: number, title: string): IssueListItem => ({
  id: number,
  number,
  title,
  body_preview: null,
  status,
  author: {
    id: 1,
    login: "alice",
    display_name: "Alice",
    kind: "human",
    avatar_url: null,
    owner: null,
  },
  assignees: [],
  labels: [],
  created_at: "2026-08-30T08:00:00Z",
  updated_at: "2026-08-30T08:00:00Z",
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

/** Everything the header reads before it can render, plus one card to jump to. */
function seeded(): QueryClient {
  const client = testQueryClient();
  client.setQueryData(["auth-mode"], { mode: "single" });
  client.setQueryData(meQuery.queryKey, me);
  const project: Project = {
    id: 1,
    slug: "todou",
    name: "Todou",
    description: "",
    created_at: "2026-01-01T00:00:00.000Z",
  };
  client.setQueryData(projectQuery("todou").queryKey, project);
  client.setQueryData(projectsQuery.queryKey, [project]);
  client.setQueryData(referenceConfigQuery("todou").queryKey, {
    format: { prefix: "T", history: [] },
    autolinks: [],
  });
  const directory: ReferenceDirectory = {
    entries: [],
    contested: [],
  };
  client.setQueryData(referenceDirectoryQuery.queryKey, directory);
  client.setQueryData(
    issueRefQuery("todou", 141).queryKey,
    refItem(141, "全文搜索"),
  );
  return client;
}

function renderShellAt(
  width: number,
  {
    at = "/projects/todou",
    page = "x",
  }: { at?: string; page?: React.ReactNode } = {},
) {
  happyDom.happyDOM.setViewport({ width });
  const client = seeded();
  const rootRoute = createRootRoute();
  const Shell = () => (
    <QueryClientProvider client={client}>
      <AppShell me={me}>{page}</AppShell>
    </QueryClientProvider>
  );
  const projectRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/projects/$slug",
    component: Shell,
    validateSearch: (s: Record<string, unknown>) => s,
  });
  const children = [
    "board",
    "settings",
    "issues/new",
    "issues/$number",
    "search",
  ].map((path) =>
    createRoute({
      getParentRoute: () => projectRoute,
      path,
      component: Shell,
      ...(path === "search"
        ? { validateSearch: (s: Record<string, unknown>) => s }
        : {}),
    }),
  );
  const router = createRouter({
    routeTree: rootRoute.addChildren([projectRoute.addChildren(children)]),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  return { ...render(<RouterProvider router={router} />), client, router };
}

const boxes = (root: ParentNode) => root.querySelectorAll("input[name='q']");
const toggle = (root: ParentNode) =>
  root.querySelector('button[aria-label="Search"]');

/** The header's rows; the project row is mounted below `sm` only. */
function rows(view: { container: HTMLElement }) {
  const row = (name: string) =>
    view.container.querySelector(`header [data-shell-row="${name}"]`);
  return {
    first: row("primary") as Element,
    project: row("project") ?? document.createElement("div"),
  };
}

afterEach(() => {
  happyDom.happyDOM.setViewport({ width: 1024 });
  localStorage.clear();
});

describe("the header's search, wide", () => {
  it("seats the box between the two clusters, and folds nothing", async () => {
    const view = renderShellAt(1280);
    await view.findByLabelText("Search this project");

    const row = rows(view).first;
    // The box's slot: the element the row lays out, the box floating in it.
    const search = (row.querySelector("search") as Element)
      .parentElement as Element;
    // A sibling of the tabs, which is what lets the row's flex give way in
    // order: the box grows into what the tabs leave.
    expect(search.parentElement).toBe(row);
    expect(row.querySelector('nav[aria-label="Project"]')?.parentElement).toBe(
      row,
    );
    const name = row.querySelector('a[href="/projects/todou"]') as Element;
    const inbox = row.querySelector('a[aria-label^="Inbox"]') as Element;
    const follows = (a: Element, b: Element) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(name, search)).toBe(true);
    expect(follows(search, inbox)).toBe(true);

    expect(toggle(view.container)).toBeNull();
    expect(boxes(view.container)).toHaveLength(1);
  });
});

describe("the header's search, on the search page", () => {
  it.each([1280, 390])(
    "stands aside at %dpx for the page's own box",
    async (width) => {
      const view = renderShellAt(width, { at: "/projects/todou/search" });
      await view.findAllByRole("link", { name: "List" });
      expect(boxes(view.container)).toHaveLength(0);
      expect(toggle(view.container)).toBeNull();
    },
  );

  it("sends `/` to the page's box, the only one there is", async () => {
    const view = renderShellAt(1280, {
      at: "/projects/todou/search",
      page: <SearchResults slug="todou" search={{}} />,
    });
    const input = await view.findByLabelText("Search this project");
    expect(boxes(view.container)).toHaveLength(1);
    expect(input.closest("header")).toBeNull();
    fireEvent.keyDown(window, { key: "/" });
    await waitFor(() => expect(document.activeElement).toBe(input));
  });
});

describe("the header's search, once it has jumped (T-1181)", () => {
  async function typed(text: string) {
    const view = renderShellAt(1280);
    const input = (await view.findByLabelText(
      "Search this project",
    )) as HTMLInputElement;
    act(() => input.focus());
    fireEvent.change(input, { target: { value: text } });
    return { view, input };
  }

  it.each(["Enter", "a click"])(
    "leaves the keys to the card, after %s",
    async (how) => {
      const { view, input } = await typed("T-141");
      const row = await waitFor(() => {
        const link = view.container.querySelector(
          '[role="listbox"] a[href="/projects/todou/issues/141"]',
        );
        expect(link).not.toBeNull();
        return link as HTMLElement;
      });
      expect(document.activeElement).toBe(input);
      if (how === "Enter") fireEvent.keyDown(input, { key: "Enter" });
      else fireEvent.click(row);
      await waitFor(() =>
        expect(view.router.state.location.pathname).toBe(
          "/projects/todou/issues/141",
        ),
      );
      expect(document.activeElement).toBe(document.body);
      expect(view.container.querySelector('[role="listbox"]')).toBeNull();
    },
  );
});

describe("dismissed header reference searches", () => {
  it.each(["Escape", "blur"])(
    "stops hidden polling after %s and resumes on focus",
    async (dismiss) => {
      const view = renderShellAt(1280);
      const input = (await view.findByLabelText(
        "Search this project",
      )) as HTMLInputElement;
      const list = vi.spyOn(api, "listIssues").mockResolvedValue({
        items: [refItem(141, "全文搜索")],
        next_cursor: null,
      });
      // Advance polling timers while keeping the cached context fresh, so
      // this test isolates reference observers from unrelated header queries.
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
      });
      focusManager.setFocused(true);
      const advance = async (ms: number) => {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(ms);
        });
      };
      const query = view.client.getQueryCache().find({
        queryKey: issueRefQuery("todou", 141).queryKey,
        exact: true,
      });
      const jumpRow = () =>
        view.container.querySelector(
          '[role="listbox"] a[href="/projects/todou/issues/141"]',
        );
      try {
        fireEvent.focusIn(input);
        fireEvent.change(input, { target: { value: "#141" } });
        await advance(1);
        expect(jumpRow()?.textContent).toContain("全文搜索");
        expect(query?.isActive()).toBe(true);

        if (dismiss === "Escape") fireEvent.keyDown(input, { key: "Escape" });
        else fireEvent.blur(input);
        await advance(1);
        expect(input.value).toBe("#141");
        expect(jumpRow()).toBeNull();
        expect(query?.isActive()).toBe(false);
        await advance(60_001);
        expect(list).not.toHaveBeenCalled();
        expect(query?.isActive()).toBe(false);

        fireEvent.blur(input);
        fireEvent.focusIn(input);
        await advance(1);
        expect(input.value).toBe("#141");
        expect(query?.isActive()).toBe(true);
        expect(jumpRow()?.textContent).toContain("全文搜索");
      } finally {
        view.unmount();
        await view.client.cancelQueries();
        view.client.clear();
        vi.clearAllTimers();
        vi.useRealTimers();
        focusManager.setFocused(undefined);
        list.mockRestore();
      }
    },
  );
});

describe("the header's search, narrow", () => {
  it("offers an icon and no box until it is asked for", async () => {
    const view = renderShellAt(390);
    await view.findAllByRole("link", { name: "List" });

    const button = toggle(view.container) as Element;
    expect(button).not.toBeNull();
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(boxes(view.container)).toHaveLength(0);
  });

  it("expands into a focused box, with a way back out", async () => {
    const view = renderShellAt(390);
    await view.findAllByRole("link", { name: "List" });

    fireEvent.click(toggle(view.container) as Element);
    const input = await view.findByLabelText("Search this project");
    expect(boxes(view.container)).toHaveLength(1);
    expect(document.activeElement).toBe(input);
    expect(
      view.container.querySelector('button[aria-label="Close search"]'),
    ).not.toBeNull();
    // Where the icon was, not the row above it: the box has to open in place.
    expect(boxes(rows(view).project)).toHaveLength(1);
    expect(boxes(rows(view).first)).toHaveLength(0);
  });

  // Safari on a phone scrolls the page to a field that is focused any other
  // way, and leaves it there (T-1236).
  it("asks for the page to be left where it is", async () => {
    const view = renderShellAt(390);
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    fireEvent.click(await view.findByRole("button", { name: "Search" }));
    const box = await view.findByLabelText("Search this project");
    expect(document.activeElement).toBe(box);
    const asked = focus.mock.calls.filter(
      (_, i) => focus.mock.contexts[i] === box,
    );
    expect(asked).toEqual([[{ preventScroll: true }]]);
  });

  it("expands on `/` without going through the icon first", async () => {
    const view = renderShellAt(390);
    await view.findAllByRole("link", { name: "List" });

    fireEvent.keyDown(window, { key: "/" });
    const input = await view.findByLabelText("Search this project");
    await waitFor(() => expect(document.activeElement).toBe(input));
  });

  it("steps out of the offer first and the overlay second", async () => {
    const view = renderShellAt(390);
    await view.findAllByRole("link", { name: "List" });
    fireEvent.click(toggle(view.container) as Element);
    const input = await view.findByLabelText("Search this project");
    fireEvent.focusIn(input);
    fireEvent.change(input, { target: { value: "T-141" } });
    await waitFor(() =>
      expect(view.container.querySelector('[role="listbox"]')).not.toBeNull(),
    );

    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() =>
      expect(view.container.querySelector('[role="listbox"]')).toBeNull(),
    );
    expect(boxes(view.container)).toHaveLength(1);

    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(boxes(view.container)).toHaveLength(0));
    expect(toggle(view.container)).not.toBeNull();
  });

  it("hands focus back to the icon once Escape closes the overlay", async () => {
    const view = renderShellAt(390);
    await view.findAllByRole("link", { name: "List" });
    fireEvent.click(toggle(view.container) as Element);
    const input = await view.findByLabelText("Search this project");
    await waitFor(() => expect(document.activeElement).toBe(input));

    // The first press is the panel's, the second the overlay's.
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() =>
      expect(view.container.querySelector('[role="listbox"]')).toBeNull(),
    );
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(boxes(view.container)).toHaveLength(0));
    expect(document.activeElement).toBe(toggle(view.container));
  });

  it("hands focus back to the icon from the close button too", async () => {
    const view = renderShellAt(390);
    await view.findAllByRole("link", { name: "List" });
    fireEvent.click(toggle(view.container) as Element);
    await view.findByLabelText("Search this project");
    const close = view.container.querySelector(
      'button[aria-label="Close search"]',
    ) as HTMLButtonElement;
    close.focus();
    fireEvent.click(close);
    await waitFor(() => expect(boxes(view.container)).toHaveLength(0));
    expect(document.activeElement).toBe(toggle(view.container));
  });

  it("leaves focus where Tab sent it out of the overlay", async () => {
    const view = renderShellAt(390);
    await view.findAllByRole("link", { name: "List" });
    fireEvent.click(toggle(view.container) as Element);
    await view.findByLabelText("Search this project");
    const close = view.container.querySelector(
      'button[aria-label="Close search"]',
    ) as HTMLButtonElement;
    close.focus();
    // The next stop after the close button, outside the overlay.
    const next = view.container.querySelector(
      'header a[href="/projects/todou/issues/new"]',
    ) as HTMLAnchorElement;
    next.focus();
    await waitFor(() => expect(boxes(view.container)).toHaveLength(0));
    expect(document.activeElement).toBe(next);
  });

  it("names both icons in a tooltip as well as to a screen reader", async () => {
    const view = renderShellAt(390);
    await view.findAllByRole("link", { name: "List" });
    const icon = toggle(view.container) as HTMLButtonElement;
    fireEvent.focus(icon);
    await waitFor(() =>
      expect(
        view.getAllByRole("tooltip").map((tip) => tip.textContent),
      ).toEqual(["Search"]),
    );
  });
});

/**
 * T-215's jump row meeting T-231's tombstones. `useJumpRows` resolves a card
 * through a search query with its own cache, sharing the network batcher used
 * by <IssueLink>. The probe that turns a moved card's ref into a live one is
 * inherited rather than repeated. The reader typed the tombstone's address;
 * the row answers with the card's, so following it costs no redirect (T-274).
 */
describe("the header's search, a card that moved away", () => {
  afterEach(() => vi.unstubAllGlobals());

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  it("offers the card at the address it lives at now", async () => {
    vi.stubGlobal("fetch", (async (input: unknown) => {
      const url = String(input);
      // The list excludes tombstones, so 123 comes back a miss.
      if (url.includes("numbers=")) {
        return json({ items: [], next_cursor: null });
      }
      if (url.includes("/projects/todou/issues/123")) {
        return json({ moved_to: { slug: "b", number: 45 } }, 301);
      }
      if (url.includes("/projects/b/issues/45")) {
        return json({ ...refItem(45, "Landed in B"), body: "" });
      }
      return json({ error: { code: "not_found", message: "no" } }, 404);
    }) as typeof fetch);

    const view = renderShellAt(1280);
    const input = await view.findByLabelText("Search this project");
    fireEvent.focusIn(input);
    fireEvent.change(input, { target: { value: "T-123" } });

    const row = await waitFor(() => {
      const found = view.container.querySelector(
        '[role="listbox"] a[href="/projects/b/issues/45"]',
      );
      if (found === null) throw new Error("no jump row yet");
      return found;
    });
    expect(row.textContent).toContain("Landed in B");
  });
});

describe("the header's search, a migrated comment (T-434)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [1280, "T-141#comment-1837"],
    [390, "#comment-1837"],
  ] as const)("keeps the final comment identity at %spx", async (width, q) => {
    installSearchCommentHTTP(refItem(30, COMMENT_TITLE));
    const view = renderShellAt(width);
    seedSearchCommentContext(view.client);
    await view.findAllByRole("link", { name: "List" });
    if (width === 390) fireEvent.click(toggle(view.container) as Element);
    const input = await view.findByLabelText("Search this project");
    fireEvent.focusIn(input);
    fireEvent.change(input, { target: { value: q } });
    const token = await view.findByText(COMMENT_SPELLED, { exact: true });
    const row = token.closest("a") as HTMLAnchorElement;
    expect(token.childNodes).toHaveLength(1);
    expect(token.firstChild?.nodeType).toBe(Node.TEXT_NODE);
    expect(row.textContent?.split(COMMENT_SPELLED)).toHaveLength(2);
    const byline = row.querySelector("[data-jump-byline]");
    expect(byline?.textContent).toContain("Alice");
    expect(token.parentElement?.contains(byline ?? null)).toBe(false);
    expect(row.textContent).not.toContain("· by");
    expect(row.textContent).not.toMatch(/comment by|#comment-1837/);
    expect(within(row).getByText(COMMENT_TITLE)).toBeTruthy();
    expect(within(row).getByText("Next")).toBeTruthy();
    expect(row.getAttribute("href")).toBe(COMMENT_TARGET);
    expect(boxes(view.container)).toHaveLength(1);
    fireEvent.click(row, { button: 0 });
    await waitFor(() =>
      expect(view.router.state.location.href).toBe(COMMENT_TARGET),
    );
    expect(readHistory(me.id).todou ?? []).toEqual([]);
  });
});

/**
 * The box inside its slot — the element that floats. Tailwind is not loaded
 * here, so the width is only readable as a class name, and the ground off the
 * compiled sheet.
 */
const control = (input: Element) => input.closest("search") as HTMLElement;
const OPAQUE = look.words("rounded-control bg-background");

describe("the search box's focus float (T-454)", () => {
  it("borrows the nav's width while it is being typed into, and gives it back", async () => {
    const view = renderShellAt(1280);
    const input = await view.findByLabelText("Search this project");
    expect(control(input).className).toContain("w-full");

    fireEvent.focus(input);
    await waitFor(() => expect(control(input).className).toContain("w-80"));
    expect(control(input).className).not.toContain("w-full");
    // Opaque while it stands on the nav's text.
    expect(look.on(control(input))).toMatchObject(OPAQUE);

    // Text in the box is not a reason to keep standing on the nav: the reader
    // has moved on, and nothing marks a box that stayed open as dismissable.
    fireEvent.change(input, { target: { value: "label:bug" } });
    fireEvent.blur(input);
    await waitFor(() => expect(control(input).className).toContain("w-full"));
    expect(look.on(control(input))).not.toHaveProperty("background-color");
  });

  it("stays in its slot where the host has no width to lend", async () => {
    // The phone's box already fills an overlay across the whole row, so
    // floating it would be growing over itself.
    const view = renderShellAt(390);
    fireEvent.click(await view.findByRole("button", { name: "Search" }));
    const input = await view.findByLabelText("Search this project");
    fireEvent.focus(input);
    expect(control(input).className).toContain("w-full");
    expect(look.on(control(input))).not.toHaveProperty("background-color");
  });
});

describe("the header's project row", () => {
  it("carries the tabs, then the search, then the create button", async () => {
    const view = renderShellAt(390);
    await view.findAllByRole("link", { name: "List" });
    const { first, project } = rows(view);

    // Every module, in order; which of them fold into the `⋯` is the tabs'
    // own measurement, which needs a layout this DOM does not have.
    const labels = [...project.querySelectorAll("nav a")].map((a) =>
      a.textContent?.trim(),
    );
    expect(labels).toEqual(["List", "Board", "Insights", "Settings"]);
    expect(first.querySelector("nav")).toBeNull();
    // The search is this project's, so it keeps the project's own company
    // rather than the account cluster's.
    const icon = toggle(project) as Element;
    expect(icon).not.toBeNull();
    expect(toggle(first)).toBeNull();
    const create = project.querySelector(
      'a[aria-label="New issue"]',
    ) as Element;
    expect(
      icon.compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(boxes(project)).toHaveLength(0);
  });

  it("gives the icon back to the first row once there is no project row", async () => {
    // 640–767: one row, so the account cluster is the only place left — and
    // the icon still lands immediately before the create button there.
    const view = renderShellAt(700);
    await view.findAllByRole("link", { name: "List" });
    const { first, project } = rows(view);

    const icon = toggle(first) as Element;
    expect(icon).not.toBeNull();
    expect(toggle(project)).toBeNull();
    expect(
      view.container.querySelector('[data-shell-row="project"]'),
    ).toBeNull();
    const create = first.querySelector(
      'a[href="/projects/todou/issues/new"]',
    ) as Element;
    expect(
      icon.compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(boxes(view.container)).toHaveLength(0);
  });
});

/**
 * Seeded relative to now: the history keeps 90 days, and a fixed date would
 * age out of it and leave every case below with nothing to offer.
 */
function seedHistory(entries: string[], slug = "todou") {
  const now = Date.now();
  localStorage.setItem(
    historyKey(me.id),
    JSON.stringify({
      [slug]: entries.map((q, i) => ({ q, t: now - i * 1000 })),
    }),
  );
}

/** Every project's history as stored, in the format the box writes. */
function readHistory(userId: number): Record<string, { q: string }[]> {
  return JSON.parse(localStorage.getItem(historyKey(userId)) ?? "{}");
}

const remembered = (slug = "todou") =>
  (readHistory(me.id)[slug] ?? []).map((e) => e.q);

/** The qualifier keys the box always offers, and `orderRows`' own limit. */
const KEY_COUNT = SEARCH_SCHEMA.keys.length;
const ROW_BUDGET = 20;

type View = { container: HTMLElement };
const panel = (view: View) => view.container.querySelector('[role="listbox"]');
const options = (view: View) => [
  ...(panel(view)?.querySelectorAll('[role="option"]') ?? []),
];
const historyRows = (view: View) =>
  options(view).filter((o) =>
    o.querySelector('[data-slot="query-history-remove"]'),
  );

async function openedOn(entries: string[]) {
  seedHistory(entries);
  const view = renderShellAt(1280);
  const input = (await view.findByLabelText(
    "Search this project",
  )) as HTMLInputElement;
  fireEvent.focusIn(input);
  await waitFor(() =>
    expect(historyRows(view)).toHaveLength(
      Math.min(entries.length, ROW_BUDGET - KEY_COUNT),
    ),
  );
  return { view, input };
}

describe("the search box's own history", () => {
  it("fills a focused empty box with history, the search page, then the keys", async () => {
    const { view, input } = await openedOn(["label:area:web", "补全 面板"]);

    const texts = options(view).map((o) => o.textContent);
    expect(texts.slice(0, 2)).toEqual(["label:area:web", "补全 面板"]);
    expect(texts[2]).toContain("search page");
    // The full key table is the only place the syntax can be discovered, so
    // it is what history is not allowed to push out. Counted off the
    // registry, so a new qualifier does not fail a test about history.
    expect(texts.slice(3)).toHaveLength(KEY_COUNT);
    expect(input.getAttribute("aria-activedescendant")).toBeNull();
  });

  it("takes what the key list leaves and no more", async () => {
    const { view } = await openedOn(
      Array.from({ length: 20 }, (_, i) => `查询 ${i}`),
    );
    // Twenty rows plus the search row, and the key table takes its share
    // first; history gets whatever is left.
    expect(historyRows(view)).toHaveLength(ROW_BUDGET - KEY_COUNT);
    expect(options(view)).toHaveLength(ROW_BUDGET + 1);
    expect(options(view).slice(-KEY_COUNT)).toHaveLength(KEY_COUNT);
  });

  it("stands aside entirely once the completions have spent the budget", async () => {
    seedHistory(["bug"]);
    const view = renderShellAt(1280);
    const labels: Label[] = Array.from({ length: 25 }, (_, i) => ({
      id: i + 1,
      name: `label-${i}`,
      color: "#3b82f6",
    }));
    view.client.setQueryData(labelsQuery("todou").queryKey, labels);
    const input = await view.findByLabelText("Search this project");
    fireEvent.focusIn(input);
    fireEvent.change(input, { target: { value: "label:" } });

    await waitFor(() => expect(options(view)).toHaveLength(21));
    expect(historyRows(view)).toHaveLength(0);
  });

  it("lifts a prefix hit above the search row and leaves a substring below", async () => {
    seedHistory(["补全 面板 排序", "搜索框 补全"]);
    const view = renderShellAt(1280);
    const input = await view.findByLabelText("Search this project");
    fireEvent.focusIn(input);
    fireEvent.change(input, { target: { value: "补全" } });

    await waitFor(() => expect(historyRows(view)).toHaveLength(2));
    const texts = options(view).map((o) => o.textContent);
    expect(texts[0]).toBe("补全 面板 排序");
    expect(texts[1]).toContain("Search for");
    expect(texts[2]).toBe("搜索框 补全");
  });

  it("runs the remembered search, and moves that entry back to the front", async () => {
    const { view } = await openedOn(["bug", "spec"]);

    // The row is the link, so a modified click opens the results elsewhere.
    const link = historyRows(view)[1] as HTMLAnchorElement;
    expect(link.tagName).toBe("A");
    expect(link.getAttribute("href")).toBe("/projects/todou/search?q=spec");
    expect(link.textContent).toBe("spec");
    expect(link.textContent).not.toMatch(/#comment-|comment by/);
    expect(link.querySelector("[data-jump-byline]")).toBeNull();
    fireEvent.click(link);

    await waitFor(() =>
      expect(view.router.state.location.pathname).toBe(
        "/projects/todou/search",
      ),
    );
    expect(remembered()).toEqual(["spec", "bug"]);
  });

  it("loads a highlighted entry back into the box on Tab", async () => {
    const { view, input } = await openedOn(["label:area:web"]);

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Tab" });

    await waitFor(() => expect(input.value).toBe("label:area:web"));
    expect(input.selectionStart).toBe("label:area:web".length);
    expect(view.router.state.location.pathname).toBe("/projects/todou");
  });

  it("forgets the highlighted entry on Shift+Delete, panel still open", async () => {
    const { view, input } = await openedOn(["bug", "spec"]);

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Delete", shiftKey: true });

    await waitFor(() => expect(historyRows(view)).toHaveLength(1));
    expect(panel(view)).not.toBeNull();
    expect(remembered()).toEqual(["spec"]);
  });

  it("forgets an entry from its own button, and goes nowhere", async () => {
    const { view } = await openedOn(["bug", "spec"]);

    const button = historyRows(view)[0]?.querySelector(
      '[data-slot="query-history-remove"]',
    ) as HTMLElement;
    fireEvent.click(button);

    await waitFor(() => expect(historyRows(view)).toHaveLength(1));
    expect(remembered()).toEqual(["spec"]);
    expect(view.router.state.location.pathname).toBe("/projects/todou");
  });

  it("remembers a query as it is submitted", async () => {
    const view = renderShellAt(1280);
    const input = await view.findByLabelText("Search this project");
    fireEvent.focusIn(input);
    fireEvent.change(input, { target: { value: "全文搜索" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(remembered()).toEqual(["全文搜索"]));
  });

  it("remembers nothing about an input that turned out to be a jump", async () => {
    // A ref is navigation, not a search: `T-141` is quicker to retype than to
    // find, and the card has better ways back.
    const view = renderShellAt(1280);
    const input = await view.findByLabelText("Search this project");
    fireEvent.focusIn(input);
    fireEvent.change(input, { target: { value: "T-141" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() =>
      expect(view.router.state.location.pathname).toBe(
        "/projects/todou/issues/141",
      ),
    );
    expect(readHistory(me.id)).toEqual({});
  });

  it("keeps one project's history out of another's box", async () => {
    seedHistory(["theirs"], "accel");
    const view = renderShellAt(1280);
    const input = await view.findByLabelText("Search this project");
    fireEvent.focusIn(input);

    await waitFor(() => expect(panel(view)).not.toBeNull());
    expect(historyRows(view)).toHaveLength(0);
  });
});
