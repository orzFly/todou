import { diagnoseQuery, parseQuery } from "@orz/query";
import type { QueryClient } from "@tanstack/react-query";
import { QueryClientProvider } from "@tanstack/react-query";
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
import type {
  Autolink,
  IssueListItem,
  Project,
  ReferenceDirectory,
  SearchItem,
  SearchPage,
} from "@todou/shared";
import { SEARCH_SCHEMA } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recentOpenIssuesQuery } from "../src/api/issues.ts";
import {
  api,
  labelsQuery,
  membersQuery,
  meQuery,
  projectQuery,
  projectsQuery,
  statusesQuery,
} from "../src/api/queries.ts";
import { PROJECT_PEEK } from "../src/api/ref-jump.ts";
import {
  referenceConfigQuery,
  referenceDirectoryQuery,
} from "../src/api/references.ts";
import {
  correctedQuery,
  domainsOf,
  type SearchPageSearch,
  searchFacetsQuery,
  searchPageSchema,
  searchQuery,
  withDomains,
} from "../src/api/search.ts";
import {
  searchCommentLocationQuery as commentLocationQuery,
  searchCommentRefQuery as commentRefQuery,
  searchIssueRefQuery as issueRefQuery,
  type ResolvedCommentRef,
} from "../src/api/search-refs.ts";
import { SearchBox } from "../src/components/search-box.tsx";
import { SearchHighlight } from "../src/components/search-highlight.tsx";
import {
  ReturnViewProvider,
  useRegisterReturnCollection,
} from "../src/components/shared/return-context.tsx";
import type { ReturnView } from "../src/lib/return-view.ts";
import {
  groupByIssue,
  resultsStickyTop,
  SearchPage as SearchPageComponent,
  SearchResults,
  SYNTAX,
} from "../src/pages/search.tsx";
import { partOf } from "./orz-part.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";
import {
  COMMENT_INPUTS,
  COMMENT_SPELLED,
  COMMENT_TARGET,
  COMMENT_TITLE,
  installSearchCommentHTTP,
  movedComment,
  searchJson,
  seedMovedComment,
  seedSearchCommentContext,
} from "./search-comment-fixture.ts";
import { glyphOf } from "./status-glyph.ts";
import { todouLook } from "./todou-look.ts";

const look = await todouLook();

// The box remembers what it was asked to search (T-270), and one case's
// searches would otherwise turn up as history rows in the next one's panel.
afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const status = {
  id: 1,
  name: "Next",
  category: "open" as const,
  color: "#3b82f6",
  position: 1,
  is_default: false,
  remind_once: false,
};

const hit = (over: Partial<SearchItem> = {}): SearchItem => ({
  kind: "issue",
  issue: { number: 141, title: "全文搜索", body_preview: null, status },
  comment_id: null,
  spec_path: null,
  field: "title",
  snippet: { text: "增加项目内全文搜索功能", ranges: [[5, 9]] },
  hidden: false,
  updated_at: "2026-08-30T08:00:00Z",
  ...over,
});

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

const DIRECTORY: ReferenceDirectory = {
  entries: [
    { prefix: "M", slug: "mirror", from: "2020-01-01T00:00:00.000Z", to: null },
    // Every prefix the viewer may see, their own project's included — which
    // is what the server sends, and what the completion pool is built from.
    { prefix: "T", slug: "todou", from: "2020-01-01T00:00:00.000Z", to: null },
  ],
  contested: [],
};

/**
 * Everything a jump offer reads before it can resolve anything: this
 * project's format, the prefix directory, and the projects the viewer may
 * name. Without all three the offer stays empty by design, so a test about
 * a jump has to seed all three.
 */
function seedJumpContext(client: QueryClient, autolinks: Autolink[] = []) {
  client.setQueryData(referenceConfigQuery("todou").queryKey, {
    format: { prefix: "T", history: [] },
    autolinks,
  });
  client.setQueryData(referenceConfigQuery("mirror").queryKey, {
    format: { prefix: "M", history: [] },
    autolinks: [],
  });
  client.setQueryData(referenceDirectoryQuery.queryKey, DIRECTORY);
  client.setQueryData(
    projectsQuery.queryKey,
    ["todou", "mirror"].map(
      (slug): Project => ({
        id: 1,
        slug,
        name: slug === "todou" ? "Todou" : "Mirror",
        icon_url:
          slug === "mirror" ? "/api/projects/2/icon?v=search-jump" : null,
        description: "",
        created_at: "2026-01-01T00:00:00.000Z",
      }),
    ),
  );
  return client;
}

function seeded(
  page: Omit<SearchPage, "diagnostics"> &
    Partial<Pick<SearchPage, "diagnostics">>,
  search: { q?: string; in?: string } = {},
) {
  const client = seedJumpContext(testQueryClient());
  const params = { q: "全文搜索", ...search };
  client.setQueryData(searchQuery("todou", params).queryKey, {
    diagnostics: [],
    ...page,
  });
  return { client, params };
}

describe("search results", () => {
  it("groups hits under their card and links each one where it lives", async () => {
    const { client, params } = seeded({
      items: [
        hit(),
        hit({
          kind: "comment",
          comment_id: 88,
          field: "body",
          snippet: { text: "实测：全文搜索走 GIN", ranges: [[3, 7]] },
        }),
        hit({
          kind: "spec",
          issue: { number: 99, title: "另一张卡", body_preview: null, status },
          spec_path: "design.md",
          field: "body",
          snippet: { text: "全文搜索的定稿", ranges: [[0, 4]] },
        }),
      ],
      has_more: false,
    });
    const { container, findByText } = renderWithProviders(
      <SearchResults slug="todou" search={params} />,
      client,
    );
    await findByText("另一张卡");

    const hrefs = [...container.querySelectorAll("a")].map((a) =>
      a.getAttribute("href"),
    );
    // Group headers plus one link per hit — every one a real href, so
    // middle-click and "open in new tab" work (AGENTS: navigation is links).
    expect(hrefs).toContain("/projects/todou/issues/141");
    expect(hrefs).toContain("/projects/todou/issues/141#comment-88");
    expect(hrefs).toContain("/projects/todou/issues/99/spec?file=design.md");
    expect(hrefs.every((h) => h !== null)).toBe(true);

    // Each group stands on the ground as a card, its rows unframed: a framed
    // list is a frame, which never stands there alone (T-884).
    const groups = container.querySelectorAll("[data-slot=card]");
    expect(groups).toHaveLength(2);
    for (const group of groups) {
      const list = group.querySelector("[data-slot=list]") as HTMLElement;
      partOf(list, "list");
      expect(list.hasAttribute("data-framed")).toBe(false);
    }
  });

  it("marks the matched run inside the snippet", async () => {
    const { client, params } = seeded({ items: [hit()], has_more: false });
    const { container, findAllByText } = renderWithProviders(
      <SearchResults slug="todou" search={params} />,
      client,
    );
    await findAllByText("全文搜索");
    const marks = [...container.querySelectorAll("mark")].map(
      (m) => m.textContent,
    );
    expect(marks).toEqual(["全文搜索"]);
  });

  it("offers a direct jump to the card the query names", async () => {
    const { client } = seeded({ items: [], has_more: false }, { q: "T-141" });
    client.setQueryData(
      issueRefQuery("todou", 141).queryKey,
      refItem(141, "全文搜索"),
    );
    const { findByTitle } = renderWithProviders(
      <SearchResults slug="todou" search={{ q: "T-141" }} />,
      client,
    );
    const link = (await findByTitle("T-141")).closest("a");
    expect(link?.getAttribute("href")).toBe("/projects/todou/issues/141");
    expect(link?.textContent).toContain("全文搜索");
    expect(link?.textContent).toContain("Next");
    const token = link?.querySelector("[data-jump-part][title]");
    expect(token?.textContent).toBe("T-141");
    expect(look.on(token as Element)).toMatchObject(
      look.words("font-mono text-ui leading-4.5"),
    );
    expect(link?.textContent).not.toMatch(/#comment-|comment by/);
    expect(link?.querySelector("[data-jump-byline]")).toBeNull();
  });

  it("offers nothing when there is no such card", async () => {
    // Which is also what an unreadable project and a trashed card look
    // like — the reader learns nothing either way (T-150).
    const { client } = seeded({ items: [], has_more: false }, { q: "T-141" });
    client.setQueryData(issueRefQuery("todou", 141).queryKey, null);
    const { findByText, queryByTitle } = renderWithProviders(
      <SearchResults slug="todou" search={{ q: "T-141" }} />,
      client,
    );
    await findByText(/Nothing matched/);
    expect(queryByTitle("T-141")).toBeNull();
  });

  it("spells a jump across projects so it cannot read as one of ours", async () => {
    const { client } = seeded(
      { items: [], has_more: false },
      { q: "mirror#3" },
    );
    client.setQueryData(
      issueRefQuery("mirror", 3).queryKey,
      refItem(3, "Theirs"),
    );
    const { findByTitle } = renderWithProviders(
      <SearchResults slug="todou" search={{ q: "mirror#3" }} />,
      client,
    );
    const link = (await findByTitle("mirror/M-3")).closest("a");
    expect(link?.getAttribute("href")).toBe("/projects/mirror/issues/3");
  });

  it("offers the external tracker an autolink prefix points at", async () => {
    const { client } = seeded({ items: [], has_more: false }, { q: "GH-76" });
    seedJumpContext(client, [
      {
        id: 1,
        prefix: "GH-",
        url_template: "https://github.com/o/r/issues/<num>",
      },
    ]);
    const { findByTitle } = renderWithProviders(
      <SearchResults slug="todou" search={{ q: "GH-76" }} />,
      client,
    );
    const link = (await findByTitle("GH-76")).closest("a");
    expect(link?.getAttribute("href")).toBe("https://github.com/o/r/issues/76");
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.querySelector("[data-jump-part][title]")?.textContent).toBe(
      "GH-76",
    );
    expect(link?.textContent).not.toMatch(/#comment-|comment by/);
    expect(link?.querySelector("[data-jump-byline]")).toBeNull();
  });

  it("offers the project's home when a shared link names one", async () => {
    // `?q=M-` is where the box's own offer lands when it is shared, so the
    // page has to make the same offer (T-215's rule, one rung further).
    const { client } = seeded({ items: [], has_more: false }, { q: "M-" });
    const { findByTitle } = renderWithProviders(
      <SearchResults slug="todou" search={{ q: "M-" }} />,
      client,
    );
    const link = (await findByTitle("M-")).closest("a");
    expect(link?.getAttribute("href")).toBe("/projects/mirror");
    expect(link?.textContent).toContain("Mirror");
    expect(link?.querySelector("[data-jump-part][title]")?.textContent).toBe(
      "M-",
    );
    expect(link?.textContent).not.toMatch(/#comment-|comment by/);
    expect(link?.querySelector("[data-jump-byline]")).toBeNull();
  });

  it("says so when nothing matched", async () => {
    const { client, params } = seeded({ items: [], has_more: false });
    const { findByText } = renderWithProviders(
      <SearchResults slug="todou" search={params} />,
      client,
    );
    await findByText(/Nothing matched/);
  });

  describe("who wrote each hit (T-815)", () => {
    const botOne = {
      id: 3,
      login: "bot-one",
      display_name: "Bot One",
      kind: "machine" as const,
      avatar_url: null,
      owner: { id: 1, login: "alice" },
    };
    const alice = {
      id: 1,
      login: "alice",
      display_name: "Alice",
      kind: "human" as const,
      avatar_url: null,
      owner: null,
    };
    // With a session, so the badge would be a copy button anywhere else.
    const CODEX = {
      agent: "codex",
      model: "gpt-5.3-codex",
      session_id: "5e1d9a70-3b2c-4f8e-a6d1-9c0b7e2f4a13",
    };
    const WHEN = "2026-11-26T16:05:00.000Z";
    const by = (
      author: typeof botOne | typeof alice,
      agent_context: typeof CODEX | null,
    ): Partial<SearchItem> => ({
      author,
      agent_context,
      created_at: WHEN,
      spec_version: null,
    });
    const codexComment = hit({
      kind: "comment",
      comment_id: 88,
      field: "body",
      snippet: { text: "实测：全文搜索走 GIN", ranges: [[3, 7]] },
      ...by(botOne, CODEX),
    });

    const renderRows = async (items: SearchItem[]) => {
      const { client, params } = seeded({ items, has_more: false });
      const view = renderWithProviders(
        <SearchResults slug="todou" search={params} />,
        client,
      );
      await waitFor(() =>
        expect(
          view.container.querySelectorAll("li[data-return-id]").length,
        ).toBeGreaterThan(0),
      );
      const row = (id: string) => {
        const li = view.container.querySelector<HTMLElement>(
          `li[data-return-id="${id}"]`,
        );
        if (li === null) throw new Error(`no row ${id}`);
        return li;
      };
      return { ...view, row };
    };

    it("draws the writer twice, one copy per layout", async () => {
      const { row } = await renderRows([codexComment]);
      const li = row("141:comment:88");

      const narrow = li.querySelectorAll('[data-byline="narrow"]');
      expect(narrow).toHaveLength(1);
      expect(narrow[0]?.textContent).toContain("Bot One");
      expect(narrow[0]?.textContent).toContain("gpt-5.3-codex");

      const wide = [...li.querySelectorAll('[data-byline="wide"]')];
      expect(wide).toHaveLength(2);
      const named = wide.flatMap((el) => [...el.querySelectorAll(".sr-only")]);
      expect(named.map((el) => el.textContent)).toEqual(["Bot One"]);
      expect(wide.map((el) => el.textContent).join(" ")).toContain(
        "gpt-5.3-codex",
      );

      const times = (els: Element[]) =>
        els.flatMap((el) => [...el.querySelectorAll("time")]);
      for (const copy of [[...narrow], wide]) {
        const stamped = times(copy);
        expect(stamped).toHaveLength(1);
        expect(stamped[0]?.getAttribute("datetime")).toBe(WHEN);
      }
    });

    it("gives a person's hit no agent badge", async () => {
      const { row } = await renderRows([
        hit({
          field: "body",
          snippet: { text: "正文里的全文搜索", ranges: [[4, 8]] },
          ...by(alice, null),
        }),
      ]);
      const li = row("141:issue:body");
      expect(li.querySelector('[data-byline="narrow"]')?.textContent).toContain(
        "Alice",
      );
      expect(
        li.querySelector('[data-testid="agent-context-badge"]'),
      ).toBeNull();
    });

    it("signs the card's first row when the title hit joins it, and only then", async () => {
      const long =
        "When the search page shows a title hit for a card whose title is very long indeed, the snippet is windowed and the first row still has the full title";
      const { container, row, getByText } = await renderRows([
        hit({
          issue: {
            number: 141,
            title: "增加项目内全文搜索功能",
            body_preview: null,
            status,
          },
          ...by(botOne, CODEX),
        }),
        hit({
          issue: { number: 99, title: long, body_preview: null, status },
          snippet: {
            text: `${long.slice(0, 120)}…`,
            ranges: [[9, 15]],
          },
          ...by(botOne, CODEX),
        }),
      ]);

      // Card 141: the title hit is the first row, not a row of its own.
      const first = row("141:issue:title");
      const head = first.querySelector("a");
      expect(head?.textContent).toContain("Next");
      expect(head?.querySelectorAll('[data-byline="wide"]')).toHaveLength(1);
      expect(head?.querySelectorAll('[data-byline="narrow"]')).toHaveLength(1);
      expect(
        container.querySelectorAll('li[data-return-id^="141:"]'),
      ).toHaveLength(1);

      // Card 99: the title is too long to join, so the first row is unsigned
      // and the hit keeps its own signed row.
      const longHead = getByText(long).closest("a");
      expect(longHead?.querySelector("[data-byline]")).toBeNull();
      // However many lines the title takes, the status stands on the first, as
      // the number does.
      expect(longHead?.className).toContain("items-baseline");
      const place = longHead?.lastElementChild;
      expect(place?.textContent).toBe(status.name);
      expect(place?.className).not.toMatch(/\bself-/);
      expect(
        row("99:issue:title").querySelectorAll("[data-byline]"),
      ).toHaveLength(3);
    });

    it("names the spec version beside the file", async () => {
      const { row } = await renderRows([
        hit({
          kind: "spec",
          spec_path: "design.md",
          field: "body",
          snippet: { text: "全文搜索的定稿", ranges: [[0, 4]] },
          ...by(botOne, CODEX),
          spec_version: 2,
        }),
      ]);
      // The row's identity keeps no version, so a remembered position still
      // finds it after the next push (T-407).
      const li = row("141:spec:design.md");
      const where = li.querySelector(".todou-search-hit-meta") as Element;
      expect(where.textContent).toBe("design.md · v2");
      expect(look.on(where)).toMatchObject(look.words("font-mono"));
    });

    it("carries `hidden` in each copy of the byline", async () => {
      const { row } = await renderRows([{ ...codexComment, hidden: true }]);
      const li = row("141:comment:88");
      const marks = [
        ...li.querySelectorAll('[data-testid="hit-hidden-badge"]'),
      ];
      expect(marks).toHaveLength(2);
      expect(
        marks
          .map((m) => m.closest("[data-byline]")?.getAttribute("data-byline"))
          .sort(),
      ).toEqual(["narrow", "wide"]);
    });

    it("draws an older server's hit as before", async () => {
      const { container, row } = await renderRows([
        hit({ kind: "comment", comment_id: 7, field: "body", hidden: true }),
      ]);
      expect(container.querySelector("[data-byline]")).toBeNull();
      expect(
        row("141:comment:7").querySelectorAll(
          '[data-testid="hit-hidden-badge"]',
        ),
      ).toHaveLength(1);
    });

    it("nests nothing interactive inside a hit's link", async () => {
      const { container } = await renderRows([
        hit({
          issue: {
            number: 141,
            title: "增加项目内全文搜索功能",
            body_preview: null,
            status,
          },
          ...by(botOne, CODEX),
        }),
        { ...codexComment, hidden: true },
        hit({
          field: "body",
          snippet: { text: "正文里的全文搜索", ranges: [[4, 8]] },
          ...by(alice, null),
        }),
      ]);
      const links = [...container.querySelectorAll("li[data-return-id] a")];
      expect(links.length).toBeGreaterThan(0);
      expect(
        container.querySelectorAll('[data-testid="agent-context-badge"]')
          .length,
      ).toBeGreaterThan(0);
      for (const link of links) {
        expect(link.querySelector("button, a")).toBeNull();
      }
    });
  });
});

/**
 * A router of its own, because what the box does is navigate — and the
 * shared shim's memory history leaves `window.location` untouched, so
 * reading the router back is the only way to see where it went.
 */
const SEARCH_ORIGIN: ReturnView = {
  v: 1,
  userId: 1,
  snapshotId: "search-comment-origin",
  target: { kind: "board", slug: "todou" },
  pages: [],
  scroll: [],
};

function SearchOrigin() {
  useRegisterReturnCollection(() => SEARCH_ORIGIN);
  return null;
}

function renderBox(
  client: QueryClient = testQueryClient(),
  { boxes = 1, onEscape }: { boxes?: number; onEscape?: () => void } = {},
) {
  const rootRoute = createRootRoute({
    component: () => (
      <ReturnViewProvider viewerId={1}>
        <SearchOrigin />
        <Outlet />
      </ReturnViewProvider>
    ),
  });
  const Boxes = () => (
    <>
      <SearchBox slug="todou" onEscape={onEscape} />
      {boxes > 1 && <SearchBox slug="todou" listAlign="start" />}
    </>
  );
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: Boxes,
  });
  const projectRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/projects/$slug",
    // The box now navigates to a project home as well (T-263).
    component: Boxes,
  });
  const searchRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "search",
    validateSearch: (search: Record<string, unknown>) => search,
    component: Boxes,
  });
  // The box now navigates to a card as well, and the router refuses a
  // destination its tree does not know.
  const issueRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number",
    component: Boxes,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      indexRoute,
      projectRoute.addChildren([searchRoute, issueRoute]),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const utils = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return {
    ...utils,
    router,
    where: () => ({
      pathname: router.state.location.pathname,
      search: router.state.location.search,
    }),
  };
}

/** Enter in the box: it is no form of its own, so nothing is submitted. */
function submit(container: HTMLElement) {
  const input = container.querySelector<HTMLInputElement>('input[name="q"]');
  if (!input) throw new Error("no search box rendered");
  fireEvent.keyDown(input, { key: "Enter" });
}

/** The box only offers anything while it has focus, so a test has to give it some. */
async function typeInto(
  utils: Awaited<ReturnType<typeof renderBox>>,
  value: string,
): Promise<HTMLInputElement> {
  const input = (await utils.findByLabelText(
    "Search this project",
  )) as HTMLInputElement;
  input.focus();
  fireEvent.focusIn(input);
  fireEvent.change(input, { target: { value } });
  return input;
}

const optionsOf = (container: HTMLElement) => [
  ...container.querySelectorAll('[role="option"]'),
];

/**
 * A row's words, leaving out what it hides from a reader: `textContent`
 * would put a project icon's fallback letters ahead of the spelling.
 */
const wordsOf = (row: Element | undefined) =>
  [...(row?.children ?? [])]
    .filter((part) => !part.hasAttribute("aria-hidden"))
    .map((part) => part.textContent);

const listboxOf = (container: HTMLElement) =>
  container.querySelector('[role="listbox"]');

/** An image the avatar reads as already loaded, so it draws the `<img>`. */
class LoadedImage extends EventTarget {
  complete = true;
  naturalWidth = 20;
  crossOrigin: string | null = null;
  referrerPolicy = "";
  src = "";
}

function seedBox(autolinks: Autolink[] = []): QueryClient {
  const client = seedJumpContext(testQueryClient(), autolinks);
  client.setQueryData(projectQuery("todou").queryKey, {
    id: 1,
    slug: "todou",
    name: "Todou",
    description: "",
    created_at: "2026-01-01T00:00:00.000Z",
  });
  return client;
}

describe("SearchBox", () => {
  it("offers search when there are no completions or matching history", async () => {
    const utils = renderBox(seedBox());
    const input = await typeInto(utils, "无匹配关键词");
    const action = await utils.findByRole("option", {
      name: /Search for “无匹配关键词”/,
    });
    expect(optionsOf(utils.container)).toEqual([action]);
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(action.getAttribute("href")).toBe(
      "/projects/todou/search?q=%E6%97%A0%E5%8C%B9%E9%85%8D%E5%85%B3%E9%94%AE%E8%AF%8D",
    );
    fireEvent.click(action);
    await waitFor(() =>
      expect(utils.where()).toEqual({
        pathname: "/projects/todou/search",
        search: { q: "无匹配关键词" },
      }),
    );
  });

  it("can dismiss and reopen a search-only panel", async () => {
    const utils = renderBox(seedBox());
    const input = await typeInto(utils, "无匹配关键词");
    await waitFor(() => expect(optionsOf(utils.container)).toHaveLength(1));
    fireEvent.keyDown(input, { key: "Escape" });
    expect(listboxOf(utils.container)).toBeNull();
    fireEvent.change(input, { target: { value: "另一个关键词" } });
    await waitFor(() => expect(optionsOf(utils.container)).toHaveLength(1));
    fireEvent.blur(input);
    expect(listboxOf(utils.container)).toBeNull();
  });

  it.each(["", "   "])(
    "keeps syntax hints and the search-page link for blank input %j",
    async (value) => {
      const utils = renderBox(seedBox());
      const input = await typeInto(utils, value);
      await waitFor(() => expect(listboxOf(utils.container)).not.toBeNull());
      const rows = optionsOf(utils.container);
      expect(rows[0]?.textContent).toContain("search page");
      expect(rows[0]?.getAttribute("href")).toBe("/projects/todou/search");
      expect(
        rows.slice(1).map((row) => row.textContent?.split(":")[0]),
      ).toEqual([...SEARCH_SCHEMA.keys]);
      expect(utils.container.textContent).not.toContain("Search for");
      fireEvent.keyDown(input, { key: "Escape" });
      expect(listboxOf(utils.container)).toBeNull();
    },
  );

  it("submits to the results page, trimming what it sends", async () => {
    const { container, findByLabelText, where, router } = renderBox();
    const input = (await findByLabelText(
      "Search this project",
    )) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "  中文分词  " } });
    submit(container);
    await waitFor(() =>
      expect(where()).toEqual({
        pathname: "/projects/todou/search",
        search: { q: "中文分词" },
      }),
    );
    expect(router.state.location.hash).toBe("");
    expect(container.textContent).not.toMatch(/#comment-|comment by/);
    expect(container.querySelector("[data-jump-byline]")).toBeNull();
  });

  it("does not navigate on an empty query", async () => {
    const { container, findByLabelText, where } = renderBox();
    await findByLabelText("Search this project");
    submit(container);
    fireEvent.change(await findByLabelText("Search this project"), {
      target: { value: "   " },
    });
    submit(container);
    expect(where().pathname).toBe("/");
  });

  it("takes focus on `/`", async () => {
    const { findByLabelText } = renderBox();
    const input = await findByLabelText("Search this project");
    expect(document.activeElement).not.toBe(input);
    fireEvent.keyDown(window, { key: "/" });
    await waitFor(() => expect(document.activeElement).toBe(input));
  });

  it("leaves `/` alone while another field has focus", async () => {
    const { findByLabelText } = renderBox();
    const input = await findByLabelText("Search this project");
    const other = document.createElement("textarea");
    document.body.append(other);
    other.focus();
    fireEvent.keyDown(other, { key: "/" });
    expect(document.activeElement).toBe(other);
    expect(document.activeElement).not.toBe(input);
    other.remove();
  });
});

describe("SearchBox · the jump offer", () => {
  it("offers the card a ref names, and Enter follows it", async () => {
    const client = seedBox();
    client.setQueryData(
      issueRefQuery("todou", 141).queryKey,
      refItem(141, "全文搜索"),
    );
    const utils = renderBox(client);
    await typeInto(utils, "T-141");

    await waitFor(() => expect(optionsOf(utils.container)).toHaveLength(2));
    const [card, search] = optionsOf(utils.container);
    expect(card?.getAttribute("href")).toBe("/projects/todou/issues/141");
    expect(card?.textContent).toContain("T-141");
    expect(card?.textContent).toContain("全文搜索");
    expect(card?.textContent).toContain("Next");
    expect(card?.querySelector("[data-jump-part][title]")?.textContent).toBe(
      "T-141",
    );
    expect(card?.textContent).not.toMatch(/#comment-|comment by/);
    expect(card?.querySelector("[data-jump-byline]")).toBeNull();
    expect(search?.textContent).toBe("Search for “T-141”");
    // Offered, not chosen: nothing is preselected (T-262), and Enter reaches
    // the card by resolving the reference rather than by following a
    // highlight the reader never asked for.
    expect(card?.getAttribute("aria-selected")).toBe("false");
    expect(search?.textContent).toContain("Search for “T-141”");

    submit(utils.container);
    await waitFor(() =>
      expect(utils.where().pathname).toBe("/projects/todou/issues/141"),
    );
  });

  it("searches for the ref as text when the reader arrows past the card", async () => {
    const client = seedBox();
    client.setQueryData(
      issueRefQuery("todou", 141).queryKey,
      refItem(141, "全文搜索"),
    );
    const utils = renderBox(client);
    const input = await typeInto(utils, "T-141");
    await waitFor(() => expect(optionsOf(utils.container)).toHaveLength(2));

    // Twice: the first press lands on the card, since nothing was selected.
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    submit(utils.container);
    await waitFor(() =>
      expect(utils.where()).toEqual({
        pathname: "/projects/todou/search",
        search: { q: "T-141" },
      }),
    );
  });

  it("searches for the ref as text when the reader clicks the search row", async () => {
    const client = seedBox();
    client.setQueryData(
      issueRefQuery("todou", 141).queryKey,
      refItem(141, "全文搜索"),
    );
    const utils = renderBox(client);
    await typeInto(utils, "T-141");
    await waitFor(() => expect(optionsOf(utils.container)).toHaveLength(2));
    const search = optionsOf(utils.container)[1] as HTMLElement;
    expect(search.textContent).toBe("Search for “T-141”");

    fireEvent.click(search);
    await waitFor(() =>
      expect(utils.where()).toEqual({
        pathname: "/projects/todou/search",
        search: { q: "T-141" },
      }),
    );
  });

  it("takes nothing back off the list once ArrowUp leaves the first row", async () => {
    const client = seedBox();
    client.setQueryData(
      issueRefQuery("todou", 141).queryKey,
      refItem(141, "全文搜索"),
    );
    const utils = renderBox(client);
    const input = await typeInto(utils, "T-141");
    await waitFor(() => expect(optionsOf(utils.container)).toHaveLength(2));

    fireEvent.keyDown(input, { key: "ArrowDown" });
    await waitFor(() =>
      expect(input.getAttribute("aria-activedescendant")).not.toBeNull(),
    );
    fireEvent.keyDown(input, { key: "ArrowUp" });
    // Back to where the box started: no highlight, and no `activedescendant`
    // for a screen reader to announce.
    await waitFor(() =>
      expect(input.getAttribute("aria-activedescendant")).toBeNull(),
    );
  });

  it("closes on Escape and stays closed until the query changes", async () => {
    const client = seedBox();
    client.setQueryData(
      issueRefQuery("todou", 141).queryKey,
      refItem(141, "全文搜索"),
    );
    client.setQueryData(
      issueRefQuery("todou", 1411).queryKey,
      refItem(1411, "另一张"),
    );
    const utils = renderBox(client);
    const input = await typeInto(utils, "T-141");
    await waitFor(() => expect(listboxOf(utils.container)).not.toBeNull());

    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(listboxOf(utils.container)).toBeNull());

    fireEvent.change(input, { target: { value: "T-1411" } });
    await waitFor(() => expect(listboxOf(utils.container)).not.toBeNull());
  });

  it("searches after Escape, so hiding the offer means something", async () => {
    const client = seedBox();
    client.setQueryData(
      issueRefQuery("todou", 141).queryKey,
      refItem(141, "全文搜索"),
    );
    const utils = renderBox(client);
    const input = await typeInto(utils, "T-141");
    await waitFor(() => expect(listboxOf(utils.container)).not.toBeNull());

    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(listboxOf(utils.container)).toBeNull());
    submit(utils.container);
    await waitFor(() =>
      expect(utils.where()).toEqual({
        pathname: "/projects/todou/search",
        search: { q: "T-141" },
      }),
    );
  });

  it("reaches the card even when Enter beats the context it needs", async () => {
    // The box asks nothing until it is typed in, so a reader who pastes and
    // hits Enter in one beat submits before the project's own format has
    // arrived. Reading that as "not a reference" would make the destination
    // a function of the network.
    const client = seedBox();
    let land: (directory: ReferenceDirectory) => void = () => {};
    const deferred = new Promise<ReferenceDirectory>((resolve) => {
      land = resolve;
    });
    client.removeQueries({ queryKey: referenceDirectoryQuery.queryKey });
    void client.prefetchQuery({
      ...referenceDirectoryQuery,
      queryFn: () => deferred,
    });
    client.setQueryData(
      issueRefQuery("todou", 141).queryKey,
      refItem(141, "全文搜索"),
    );
    const utils = renderBox(client);
    await typeInto(utils, "T-141");
    // The search action stays available while the jump context is loading.
    expect(optionsOf(utils.container)).toHaveLength(1);
    expect(optionsOf(utils.container)[0]?.textContent).toContain("Search for");
    submit(utils.container);

    land(DIRECTORY);
    await waitFor(() =>
      expect(utils.where().pathname).toBe("/projects/todou/issues/141"),
    );
  });

  it("offers only search when there is no such card", async () => {
    const client = seedBox();
    client.setQueryData(
      issueRefQuery("todou", 141).queryKey,
      refItem(141, "全文搜索"),
    );
    client.setQueryData(issueRefQuery("todou", 999).queryKey, null);
    const utils = renderBox(client);
    // Start with a resolved card, then verify its jump offer is removed.
    const input = await typeInto(utils, "T-141");
    await waitFor(() => expect(optionsOf(utils.container)).toHaveLength(2));

    fireEvent.change(input, { target: { value: "T-999" } });
    await waitFor(() => expect(optionsOf(utils.container)).toHaveLength(1));
    expect(optionsOf(utils.container)[0]?.textContent).toContain(
      "Search for “T-999”",
    );

    submit(utils.container);
    await waitFor(() =>
      expect(utils.where()).toEqual({
        pathname: "/projects/todou/search",
        search: { q: "T-999" },
      }),
    );
  });

  it("waits for a lookup in flight rather than guessing where Enter goes", async () => {
    const client = seedBox();
    let land: (item: IssueListItem | null) => void = () => {};
    const deferred = new Promise<IssueListItem | null>((resolve) => {
      land = resolve;
    });
    void client.prefetchQuery({
      ...issueRefQuery("todou", 141),
      queryFn: () => deferred,
    });
    const utils = renderBox(client);
    const input = await typeInto(utils, "T-141");
    await waitFor(() => expect(optionsOf(utils.container)).toHaveLength(2));
    // A placeholder, not a link: there is nothing to point at yet.
    const [placeholder] = optionsOf(utils.container);
    expect(placeholder?.tagName).toBe("DIV");
    expect(placeholder?.getAttribute("aria-selected")).toBe("false");

    // Pasting and hitting Enter in the same beat must reach the same place
    // as waiting for the row first — the destination is not the network's
    // to decide.
    submit(utils.container);
    await waitFor(() => expect(input.getAttribute("aria-busy")).toBe("true"));
    expect(utils.where().pathname).toBe("/");

    land(refItem(141, "全文搜索"));
    await waitFor(() =>
      expect(utils.where().pathname).toBe("/projects/todou/issues/141"),
    );
  });

  it("falls back to searching when the awaited card turns out missing", async () => {
    const client = seedBox();
    let land: (item: IssueListItem | null) => void = () => {};
    const deferred = new Promise<IssueListItem | null>((resolve) => {
      land = resolve;
    });
    void client.prefetchQuery({
      ...issueRefQuery("todou", 141),
      queryFn: () => deferred,
    });
    const utils = renderBox(client);
    const input = await typeInto(utils, "T-141");
    await waitFor(() => expect(optionsOf(utils.container)).toHaveLength(2));
    submit(utils.container);
    await waitFor(() => expect(input.getAttribute("aria-busy")).toBe("true"));
    expect(utils.where().pathname).toBe("/");

    land(null);
    await waitFor(() =>
      expect(utils.where()).toEqual({
        pathname: "/projects/todou/search",
        search: { q: "T-141" },
      }),
    );
  });

  it("names the project in both the jump and the search row when the card is elsewhere", async () => {
    const client = seedBox();
    client.setQueryData(
      issueRefQuery("mirror", 3).queryKey,
      refItem(3, "Theirs"),
    );
    const utils = renderBox(client);
    await typeInto(utils, "mirror#3");
    await waitFor(() => expect(optionsOf(utils.container)).toHaveLength(2));
    const [card, search] = optionsOf(utils.container);
    expect(card?.textContent).toContain("mirror/M-3");
    expect(card?.getAttribute("href")).toBe("/projects/mirror/issues/3");
    // Without this the reader cannot tell the search will stay here.
    expect(search?.textContent).toContain("in Todou");
  });

  it("opens an autolink's target in a new tab", async () => {
    const client = seedBox([
      {
        id: 1,
        prefix: "GH-",
        url_template: "https://github.com/o/r/issues/<num>",
      },
    ]);
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const utils = renderBox(client);
    await typeInto(utils, "GH-76");
    await waitFor(() => expect(optionsOf(utils.container)).toHaveLength(2));
    const [external] = optionsOf(utils.container);
    expect(external?.getAttribute("href")).toBe(
      "https://github.com/o/r/issues/76",
    );
    expect(external?.getAttribute("target")).toBe("_blank");
    expect(external?.getAttribute("rel")).toBe("noreferrer");
    expect(
      external?.querySelector("[data-jump-part][title]")?.textContent,
    ).toBe("GH-76");
    expect(external?.textContent).not.toMatch(/#comment-|comment by/);
    expect(external?.querySelector("[data-jump-byline]")).toBeNull();

    const box = utils.container.querySelector("input") as HTMLInputElement;
    act(() => box.focus());
    submit(utils.container);
    await waitFor(() =>
      expect(open).toHaveBeenCalledWith(
        "https://github.com/o/r/issues/76",
        "_blank",
        "noreferrer",
      ),
    );
    // Opening a tab is not leaving this page, nor the box (T-1181).
    expect(utils.where().pathname).toBe("/");
    expect(document.activeElement).toBe(box);
    open.mockRestore();
  });

  it("offers both readings of #76 when # is also the autolink prefix", async () => {
    // docs/external-trackers.md's recommended mirror setup, where the two
    // are equally plausible and picking one for the reader is a guess.
    const client = seedBox([
      {
        id: 1,
        prefix: "#",
        url_template: "https://github.com/o/r/issues/<num>",
      },
    ]);
    client.setQueryData(
      issueRefQuery("todou", 76).queryKey,
      refItem(76, "Ours"),
    );
    const utils = renderBox(client);
    await typeInto(utils, "#76");
    await waitFor(() => expect(optionsOf(utils.container)).toHaveLength(3));
    const [card, external] = optionsOf(utils.container);
    expect(card?.getAttribute("href")).toBe("/projects/todou/issues/76");
    expect(card?.getAttribute("aria-selected")).toBe("false");
    expect(external?.getAttribute("href")).toBe(
      "https://github.com/o/r/issues/76",
    );
  });

  it("offers the external link alone when there is no card behind #76", async () => {
    const client = seedBox([
      {
        id: 1,
        prefix: "#",
        url_template: "https://github.com/o/r/issues/<num>",
      },
    ]);
    client.setQueryData(issueRefQuery("todou", 76).queryKey, null);
    const utils = renderBox(client);
    await typeInto(utils, "#76");
    await waitFor(() => expect(optionsOf(utils.container)).toHaveLength(2));
    const [external] = optionsOf(utils.container);
    expect(external?.getAttribute("href")).toBe(
      "https://github.com/o/r/issues/76",
    );
    expect(external?.getAttribute("aria-selected")).toBe("false");
  });

  it("keeps the first Escape for the offer it closes", async () => {
    const onEscape = vi.fn();
    const client = seedBox();
    client.setQueryData(
      issueRefQuery("todou", 141).queryKey,
      refItem(141, "全文搜索"),
    );
    const utils = renderBox(client, { onEscape });
    const input = await typeInto(utils, "T-141");
    await waitFor(() => expect(listboxOf(utils.container)).not.toBeNull());

    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(listboxOf(utils.container)).toBeNull());
    expect(onEscape).not.toHaveBeenCalled();
  });

  it("hands Escape to its host once there is no offer left", async () => {
    const onEscape = vi.fn();
    const utils = renderBox(seedBox(), { onEscape });
    const input = await typeInto(utils, "plain words");
    expect(optionsOf(utils.container)).toHaveLength(1);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onEscape).not.toHaveBeenCalled();
    expect(listboxOf(utils.container)).toBeNull();

    fireEvent.keyDown(input, { key: "Escape" });
    expect(onEscape).toHaveBeenCalledTimes(1);
  });

  it("gives two boxes on one page listboxes of their own", async () => {
    const client = seedBox();
    client.setQueryData(
      issueRefQuery("todou", 141).queryKey,
      refItem(141, "全文搜索"),
    );
    const utils = renderBox(client, { boxes: 2 });
    // The header mounts one box now, but the id is the box's own business:
    // a written one would put the same `aria-controls` on every instance.
    const inputs = await utils.findAllByLabelText("Search this project");
    const ids = inputs.map((input) => input.getAttribute("aria-controls"));
    expect(new Set(ids).size).toBe(2);
  });
});

describe("SearchHighlight", () => {
  it("skips a range the previous one already covered", async () => {
    // Two terms hitting the same run — painting the second from behind the
    // cursor would emit the overlap twice.
    const { container } = renderWithProviders(
      <SearchHighlight
        snippet={{
          text: "searching",
          ranges: [
            [0, 9],
            [0, 6],
          ],
        }}
      />,
    );
    await waitFor(() => expect(container.textContent).toBe("searching"));
    expect(container.querySelectorAll("mark")).toHaveLength(1);
  });

  it("renders unmatched text as-is", async () => {
    const { container } = renderWithProviders(
      <SearchHighlight snippet={{ text: "plain", ranges: [] }} />,
    );
    await waitFor(() => expect(container.textContent).toBe("plain"));
    expect(container.querySelector("mark")).toBeNull();
  });

  it("marks a match in the primary, which no theme's card is drawn in (T-1085)", async () => {
    const { container } = renderWithProviders(
      <SearchHighlight snippet={{ text: "a needle", ranges: [[2, 8]] }} />,
    );
    await waitFor(() => expect(container.textContent).toBe("a needle"));
    expect(look.on(container.querySelector("mark") as Element)).toMatchObject(
      look.words("bg-primary/15 text-foreground"),
    );
  });
});

describe("the pinned query box (T-454)", () => {
  it("pins the box, and nothing else on the page, under the header", async () => {
    const { client, params } = seeded({ items: [hit()], has_more: false });
    const { container, findByLabelText, getByRole } = renderWithProviders(
      <SearchResults slug="todou" search={params} />,
      client,
    );
    const input = (await findByLabelText(
      "Search this project",
    )) as HTMLInputElement;
    const row = input.closest(".sm\\:sticky") as HTMLElement;
    // The breakpoint `resultsStickyTop` is told about below.
    expect(row).not.toBeNull();
    // Measured, because the header is two rows tall below `sm`.
    expect(row.style.top).toBe("55px");
    // The heading, the toggles and the count scroll away with the results.
    expect(getByRole("heading", { level: 1 }).closest(".sm\\:sticky")).toBe(
      null,
    );
    await waitFor(() =>
      expect(container.querySelector("button[aria-pressed]")).not.toBeNull(),
    );
    expect(
      container.querySelector("button[aria-pressed]")?.closest(".sm\\:sticky"),
    ).toBeNull();
  });

  it("counts the box's row into the restore offset only where it pins", () => {
    // A restore that ignored a pinned row would land its target behind it,
    // which is the bug the measured offset exists to prevent (T-407).
    expect(resultsStickyTop(57, 36, true)).toBe(93);
    expect(resultsStickyTop(97, 36, false)).toBe(97);
  });
});

describe("groupByIssue", () => {
  it("keeps a card where its best hit ranked", () => {
    const groups = groupByIssue([
      hit({ issue: { number: 2, title: "b", body_preview: null, status } }),
      hit({ issue: { number: 1, title: "a", body_preview: null, status } }),
      hit({
        issue: { number: 2, title: "b", body_preview: null, status },
        kind: "comment",
        comment_id: 5,
      }),
    ]);
    expect(groups.map((g) => g.issue.number)).toEqual([2, 1]);
    expect(groups[0]?.hits).toHaveLength(2);
  });
});

describe("search params", () => {
  it("accepts only the three domains, in any combination", () => {
    expect(searchPageSchema.parse({ in: "issues,specs" }).in).toBe(
      "issues,specs",
    );
    expect(searchPageSchema.safeParse({ in: "events" }).success).toBe(false);
    expect(domainsOf({ in: "comments,specs" })).toEqual(["comments", "specs"]);
    expect(domainsOf({})).toEqual([]);
  });

  it("survives a query the router already read as a number", () => {
    // `?q=141` — a pasted card number, the very case the jump offer exists
    // for — reaches validateSearch as a number, and a bare z.string() there
    // throws the whole route away instead of rendering the page.
    expect(searchPageSchema.parse({ q: 141 }).q).toBe("141");
    expect(searchPageSchema.parse({ status: 3 }).status).toBe("3");
    expect(searchPageSchema.parse({}).q).toBeUndefined();
  });

  it("reads the domains out of `is:` before it looks at `?in=`", () => {
    expect(domainsOf({ q: "is:comment 部署" })).toEqual(["comments"]);
    expect(domainsOf({ q: "is:spec,comment" })).toEqual(["comments", "specs"]);
    expect(domainsOf({ q: "-is:spec" })).toEqual(["issues", "comments"]);
    // `is:` wins over an older link's `?in=`, and `?in=` still answers alone.
    expect(domainsOf({ q: "is:comment", in: "specs" })).toEqual(["comments"]);
    expect(domainsOf({ q: "部署", in: "specs" })).toEqual(["specs"]);
    expect(domainsOf({ q: "部署" })).toEqual([]);
  });

  it("writes the domains back into the query, and only when they narrow", () => {
    expect(withDomains("部署", ["comments"])).toBe("部署 is:comment");
    expect(withDomains("is:spec 部署", ["comments"])).toBe("部署 is:comment");
    // All three is what no `is:` already means; spelling it out is noise in
    // a URL somebody is going to paste.
    expect(withDomains("is:spec 部署", ["issues", "comments", "specs"])).toBe(
      "部署",
    );
    expect(withDomains("is:spec 部署", [])).toBe("部署");
    expect(withDomains("", ["specs"])).toBe("is:spec");
    // Everything else in the query survives untouched, quotes and all.
    expect(withDomains('is:spec label:"kind:bug" 慢', ["comments"])).toBe(
      'label:"kind:bug" 慢 is:comment',
    );
  });
});

/** A project whose labels, statuses, members and facets are already known. */
function seedPools(client: QueryClient): QueryClient {
  client.setQueryData(labelsQuery("todou").queryKey, [
    { id: 1, name: "area:web", color: "#111111" },
    { id: 2, name: "kind:bug", color: "#222222" },
  ]);
  client.setQueryData(statusesQuery("todou").queryKey, [status]);
  client.setQueryData(membersQuery("todou").queryKey, [
    {
      user: {
        id: 1,
        login: "alice",
        display_name: "Alice",
        kind: "human",
        avatar_url: null,
        owner: null,
      },
      role: "writer",
      created_at: "2026-01-01T00:00:00.000Z",
    },
  ]);
  client.setQueryData(searchFacetsQuery("todou", true).queryKey, {
    harnesses: [{ agent: "codex", count: 12 }],
    sessions: [
      {
        session_id: "sess-a",
        agent: "codex",
        count: 3,
        last_seen: "2026-09-01T00:00:00.000Z",
      },
    ],
  });
  return client;
}

const rowTexts = (container: HTMLElement) =>
  optionsOf(container).map((o) => o.textContent ?? "");

/** Mirror's open cards, for the peek under a project's home row (T-263). */
function seedPeek(client: QueryClient, count = 3): QueryClient {
  client.setQueryData(recentOpenIssuesQuery("mirror", PROJECT_PEEK).queryKey, {
    items: Array.from({ length: count }, (_, i) =>
      refItem(i + 1, `卡 ${i + 1}`),
    ),
    next_cursor: null,
  });
  return client;
}

/**
 * The results page mounted on its own route, so a chip's `navigate()` lands
 * somewhere the assertions can read.
 */
function renderPage(
  page: Omit<SearchPage, "diagnostics"> &
    Partial<Pick<SearchPage, "diagnostics">>,
  search: SearchPageSearch,
) {
  const client = seedJumpContext(testQueryClient());
  client.setQueryData(searchQuery("todou", search).queryKey, {
    diagnostics: [],
    ...page,
  });
  const rootRoute = createRootRoute();
  const projectRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/projects/$slug",
  });
  const searchRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "search",
    validateSearch: (raw: Record<string, unknown>) => raw as SearchPageSearch,
    component: () => (
      <SearchResults slug="todou" search={searchRoute.useSearch()} />
    ),
  });
  const issueRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number",
  });
  const entry = `/projects/todou/search?${new URLSearchParams(
    Object.entries(search).map(([k, v]) => [k, String(v)]),
  )}`;
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      projectRoute.addChildren([searchRoute, issueRoute]),
    ]),
    history: createMemoryHistory({ initialEntries: [entry] }),
  });
  const utils = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return {
    ...utils,
    client,
    router,
    where: () => ({
      pathname: router.state.location.pathname,
      search: router.state.location.search as SearchPageSearch,
    }),
  };
}

const chip = (container: HTMLElement, label: string) =>
  [...container.querySelectorAll("button")].find(
    (b) => b.textContent === label,
  ) as HTMLButtonElement;

describe("the results page · qualifiers", () => {
  it("says what went wrong with the query, above the results", async () => {
    const utils = renderPage(
      {
        items: [],
        has_more: false,
        diagnostics: [
          {
            severity: "error",
            key: "label",
            value: "不存在",
            message: 'no label named "不存在" in this project',
            suggestion: "kind:bug",
          },
          {
            severity: "note",
            key: "harness",
            value: "claud",
            message: '"claud" is not a harness todou knows',
            suggestion: null,
          },
        ],
      },
      { q: "label:不存在 慢" },
    );
    await utils.findByText(/no label named/);
    await utils.findByText(/is not a harness/);
    // The suggestion is offered, not applied.
    await utils.findByText("kind:bug");
    // Still a results page, not an error page.
    await utils.findByText(/Nothing matched/);
  });

  it("writes a chip into the query rather than into `?in=`", async () => {
    const utils = renderPage({ items: [], has_more: false }, { q: "部署" });
    await utils.findByRole("group", { name: "Search in" });
    fireEvent.click(chip(utils.container, "Comments"));
    await waitFor(() =>
      expect(utils.where().search).toEqual({ q: "部署 is:comment" }),
    );
  });

  it("folds an older link's `?in=` into the query on the first click", async () => {
    const utils = renderPage(
      { items: [], has_more: false },
      { q: "部署", in: "comments" },
    );
    // Arriving on the old link, the chip it selected is the one shown.
    await waitFor(() =>
      expect(
        chip(utils.container, "Comments").getAttribute("aria-pressed"),
      ).toBe("true"),
    );
    expect(chip(utils.container, "Specs").getAttribute("aria-pressed")).toBe(
      "false",
    );

    fireEvent.click(chip(utils.container, "Specs"));
    await waitFor(() =>
      expect(utils.where().search).toEqual({ q: "部署 is:comment,spec" }),
    );
  });

  it("spells the syntax out where there is nothing to show yet", async () => {
    const utils = renderPage({ items: [], has_more: false }, { q: "" });
    await utils.findByText("harness:codex");
    await utils.findByText("which agent wrote the matched text");
  });

  it("offers no jump for a query that carries a qualifier", async () => {
    const utils = renderPage(
      { items: [], has_more: false },
      { q: "label:kind:bug T-141" },
    );
    utils.client.setQueryData(
      issueRefQuery("todou", 141).queryKey,
      refItem(141, "全文搜索"),
    );
    await utils.findByText(/Nothing matched/);
    expect(utils.queryByText("全文搜索")).toBeNull();
  });
});

describe("the results page · load failure (T-376)", () => {
  it("offers Retry and recovers with a fresh search alone", async () => {
    const params = { q: "全文搜索" };
    const spy = vi
      .spyOn(api, "search")
      .mockRejectedValueOnce(new Error("index rebuilding"));
    const client = seedJumpContext(testQueryClient());
    renderWithProviders(<SearchResults slug="todou" search={params} />, client);

    expect(await screen.findByText("Couldn't load the results")).toBeTruthy();
    expect(screen.getByText("index rebuilding")).toBeTruthy();
    spy.mockResolvedValueOnce({
      diagnostics: [],
      items: [hit()],
      has_more: false,
    });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText("1 hit");
    // The recovered list renders the hit; nothing else on the page had
    // to reload for that to happen (the one spy counts the requests).
    expect(screen.queryByText("Couldn't load the results")).toBeNull();
  });
});

describe("the results page · saved data (T-415)", () => {
  it("keeps a cold failed search and disabled Retry in place until the answer arrives", async () => {
    const params = { q: "全文搜索" };
    const first = deferred<SearchPage>();
    const search = vi.spyOn(api, "search").mockReturnValue(first.promise);
    const client = seedJumpContext(testQueryClient());
    const view = renderWithProviders(
      <SearchResults slug="todou" search={params} />,
      client,
    );
    await waitFor(() => expect(search).toHaveBeenCalledTimes(1));
    expect(view.queryByText("1 hit")).toBeNull();
    await act(async () => {
      first.reject(
        Object.assign(new Error("cold search unavailable"), { status: 500 }),
      );
    });
    const message = await view.findByText("Couldn't load the results");
    expect(view.getByText("cold search unavailable")).toBeTruthy();
    expect(view.queryByText("1 hit")).toBeNull();

    const retry = deferred<SearchPage>();
    search.mockReturnValue(retry.promise);
    const failure = message.closest('[role="status"]') as HTMLElement;
    fireEvent.click(within(failure).getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(
        (
          within(failure).getByRole("button", {
            name: "Retry",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true),
    );
    expect(view.getByText("Couldn't load the results")).toBeTruthy();
    expect(view.getByText("cold search unavailable")).toBeTruthy();

    await act(async () => {
      retry.resolve({ diagnostics: [], items: [hit()], has_more: false });
    });
    await view.findByText("1 hit");
    expect(
      view.container.querySelector('li > a[href="/projects/todou/issues/141"]'),
    ).not.toBeNull();
    expect(view.queryByText("Couldn't load the results")).toBeNull();
  });

  it("keeps the hit count and concrete hit under a failed 500 refresh, then Retry recovers them", async () => {
    const { client, params } = seeded({
      diagnostics: [],
      items: [hit()],
      has_more: false,
    });
    const search = vi.spyOn(api, "search").mockResolvedValue({
      diagnostics: [],
      items: [hit()],
      has_more: false,
    });
    const view = renderWithProviders(
      <SearchResults slug="todou" search={params} />,
      client,
    );
    await view.findByText("1 hit");
    expect(
      view.container.querySelector('li > a[href="/projects/todou/issues/141"]'),
    ).not.toBeNull();

    search.mockRejectedValue(
      Object.assign(new Error("index rebuilding"), { status: 500 }),
    );
    await act(async () => {
      await client.refetchQueries({
        queryKey: searchQuery("todou", params).queryKey,
      });
    });
    const warning = await view.findByText(/Couldn't refresh these results/);
    expect(view.getByText("1 hit")).toBeTruthy();
    const cachedHit = view.container.querySelector(
      'a[href="/projects/todou/issues/141"]',
    );
    expect(cachedHit?.textContent).toContain("全文搜索");
    expect(view.container.textContent).toContain("增加项目内全文搜索功能");

    search.mockResolvedValue({
      diagnostics: [],
      items: [
        hit({
          issue: {
            number: 142,
            title: "Fresh result",
            body_preview: null,
            status,
          },
          snippet: { text: "New matching text", ranges: [[0, 3]] },
        }),
      ],
      has_more: false,
    });
    const notice = warning.closest('[role="status"]') as HTMLElement;
    fireEvent.click(within(notice).getByRole("button", { name: "Retry" }));
    await view.findByText("Fresh result");
    expect(view.getByText("1 hit")).toBeTruthy();
    expect(view.queryByText(/Couldn't refresh these results/)).toBeNull();
    expect(
      view.container.querySelector('li > a[href="/projects/todou/issues/141"]'),
    ).toBeNull();

    search.mockRejectedValue(
      Object.assign(new Error("search forbidden"), { status: 403 }),
    );
    await act(async () => {
      await client.refetchQueries({
        queryKey: searchQuery("todou", params).queryKey,
      });
    });
    await view.findByText("search forbidden");
    expect(view.getByText("Couldn't load the results")).toBeTruthy();
    expect(view.queryByText("Fresh result")).toBeNull();
    expect(view.queryByText("1 hit")).toBeNull();
  });

  it("shows a new search's loading state instead of the previous query's failure", async () => {
    const beta = deferred<SearchPage>();
    const search = vi
      .spyOn(api, "search")
      .mockRejectedValueOnce(
        Object.assign(new Error("failure only for alpha"), { status: 503 }),
      )
      .mockReturnValue(beta.promise);
    const client = seedJumpContext(testQueryClient());
    const root = createRootRoute();
    const route = createRoute({
      getParentRoute: () => root,
      path: "/",
      validateSearch: (value: Record<string, unknown>) => ({
        q: String(value.q ?? ""),
      }),
      component: () => (
        <SearchResults slug="todou" search={route.useSearch()} />
      ),
    });
    const router = createRouter({
      routeTree: root.addChildren([route]),
      history: createMemoryHistory({ initialEntries: ["/?q=alpha"] }),
    });
    const view = render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await view.findByText("failure only for alpha");

    await act(async () => {
      await router.navigate({ href: "/?q=beta" });
    });
    await waitFor(() =>
      expect(
        (view.getByLabelText("Search this project") as HTMLInputElement).value,
      ).toBe("beta"),
    );
    await waitFor(() => expect(search).toHaveBeenCalledTimes(2));
    expect(
      client.getQueryState(searchQuery("todou", { q: "beta" }).queryKey)
        ?.status,
    ).toBe("pending");
    expect(view.queryByText("failure only for alpha")).toBeNull();
    // The results' own shape, the one the route draws for them too (T-762).
    expect(view.getByTestId("search-results-skeleton")).toBeTruthy();
  });
});

describe("SearchBox · qualifier completion", () => {
  it("keeps search first when what was typed completes nothing", async () => {
    // The whole ordering rule: the reader is writing a query, so an offer
    // has to earn its place above the thing they came to do.
    const utils = renderBox(seedPools(seedBox()));
    await typeInto(utils, "部署 ");
    await waitFor(() => expect(listboxOf(utils.container)).not.toBeNull());
    expect(rowTexts(utils.container)[0]).toContain("Search for");
    // The full table is still there, below, because that is how the syntax
    // gets discovered.
    expect(rowTexts(utils.container).join("\n")).toContain("harness:");
  });

  it("lifts a key above search once it is really a prefix", async () => {
    const utils = renderBox(seedPools(seedBox()));
    await typeInto(utils, "har");
    await waitFor(() =>
      expect(rowTexts(utils.container)[0]).toContain("harness:"),
    );
    expect(rowTexts(utils.container)[1]).toContain("Search for");
  });

  it("offers a project's own values once the colon is typed", async () => {
    const utils = renderBox(seedPools(seedBox()));
    const input = await typeInto(utils, "label:");
    input.setSelectionRange(6, 6);
    fireEvent.select(input);
    await waitFor(() =>
      expect(rowTexts(utils.container)[0]).toContain("area:web"),
    );
    expect(rowTexts(utils.container)[1]).toContain("kind:bug");
    expect(rowTexts(utils.container)[2]).toContain("Search for");
  });

  it("gives each offer one line and no more", async () => {
    const utils = renderBox(seedPools(seedBox()));
    await typeInto(utils, "har");
    await waitFor(() =>
      expect(rowTexts(utils.container)[0]).toContain("harness:"),
    );
    const row = optionsOf(utils.container)[0] as HTMLElement;
    expect(row.querySelectorAll("div, p, br")).toHaveLength(0);
  });

  it("takes an offer on Tab, and never the search row", async () => {
    const utils = renderBox(seedPools(seedBox()));
    const input = await typeInto(utils, "部署 har");
    await waitFor(() =>
      expect(rowTexts(utils.container)[0]).toContain("harness:"),
    );
    fireEvent.keyDown(input, { key: "Tab" });
    await waitFor(() => expect(input.value).toBe("部署 harness:"));
    expect(utils.where().pathname).toBe("/");
  });

  it("lets an unaimed Tab leave a box with nothing to complete", async () => {
    // The key table under an empty word is for reading; taking its first
    // row turned a held Tab into `is:body is:body …` without end (T-615).
    const utils = renderBox(seedPools(seedBox()));
    const input = await typeInto(utils, "部署 ");
    await waitFor(() =>
      expect(rowTexts(utils.container).join("\n")).toContain("is:"),
    );
    expect(fireEvent.keyDown(input, { key: "Tab" })).toBe(true);
    expect(input.value).toBe("部署 ");
  });

  it("finishes a key and its value, then lets Tab go", async () => {
    const utils = renderBox(seedPools(seedBox()));
    const input = await typeInto(utils, "is");
    await waitFor(() => expect(rowTexts(utils.container)[0]).toContain("is:"));
    fireEvent.keyDown(input, { key: "Tab" });
    await waitFor(() => expect(input.value).toBe("is:"));
    await waitFor(() => expect(rowTexts(utils.container)[0]).toContain("body"));
    fireEvent.keyDown(input, { key: "Tab" });
    await waitFor(() => expect(input.value).toBe("is:body "));
    await waitFor(() =>
      expect(rowTexts(utils.container)[0]).toContain("Search for"),
    );
    expect(fireEvent.keyDown(input, { key: "Tab" })).toBe(true);
    expect(input.value).toBe("is:body ");
  });

  it("rewrites the query when an offer is clicked", async () => {
    const utils = renderBox(seedPools(seedBox()));
    const input = await typeInto(utils, "label:kind");
    input.setSelectionRange(10, 10);
    fireEvent.select(input);
    await waitFor(() =>
      expect(rowTexts(utils.container)[0]).toContain("kind:bug"),
    );
    fireEvent.click(optionsOf(utils.container)[0] as Element);
    // With the space that ends the word, so the next term can just be typed.
    await waitFor(() => expect(input.value).toBe("label:kind:bug "));
  });

  it("gives every row the full width of the panel", async () => {
    // A `<button>` row resolves `width: auto` to fit-content and shrank to a
    // pill beside its full-width neighbours (T-268). happy-dom has no layout
    // engine, so this only holds the two kinds of row to one width rule; the
    // width itself is measured in a browser.
    const utils = renderBox(seedPools(seedBox()));
    const input = await typeInto(utils, "label:kind");
    input.setSelectionRange(10, 10);
    fireEvent.select(input);
    await waitFor(() =>
      expect(rowTexts(utils.container)[0]).toContain("kind:bug"),
    );
    const [completion, search] = optionsOf(utils.container);
    expect(completion?.tagName).toBe("BUTTON");
    for (const row of [completion, search]) partOf(row, "query-box-option");
  });

  it("keeps the browser's own drop-down out of the way", async () => {
    // Two drop-downs cover each other, and the browser's knows neither the
    // syntax nor this project's labels (T-268).
    const utils = renderBox(seedPools(seedBox()));
    const input = await utils.findByLabelText("Search this project");
    expect(input.getAttribute("autocomplete")).toBe("off");
  });

  it("offers twenty rows at most, however many values there are", async () => {
    // Forty labels opened a panel taller than the window, which then gave
    // the page its own scrollbar (T-268). The budget went to twenty with
    // T-270; the panel's own height cap is what holds a short window.
    const client = seedPools(seedBox());
    client.setQueryData(
      labelsQuery("todou").queryKey,
      Array.from({ length: 40 }, (_, i) => ({
        id: i + 1,
        name: `area:${i}`,
        color: "#111111",
      })),
    );
    const utils = renderBox(client);
    const input = await typeInto(utils, "label:");
    input.setSelectionRange(6, 6);
    fireEvent.select(input);
    await waitFor(() =>
      expect(rowTexts(utils.container)[0]).toContain("area:0"),
    );
    // Twenty offers plus the search row, which is never spent.
    expect(optionsOf(utils.container)).toHaveLength(21);
    expect(rowTexts(utils.container).at(-1)).toContain("Search for");
  });

  it("stops offering a jump once the query carries a qualifier", async () => {
    // `label:kind:bug T-141` cannot honestly offer a card: following it
    // would drop the label the reader just typed.
    const client = seedPools(seedBox());
    client.setQueryData(
      issueRefQuery("todou", 141).queryKey,
      refItem(141, "全文搜索"),
    );
    const utils = renderBox(client);
    const input = await typeInto(utils, "T-141");
    await waitFor(() =>
      expect(rowTexts(utils.container).join("\n")).toContain("全文搜索"),
    );

    fireEvent.change(input, { target: { value: "label:kind:bug T-141" } });
    await waitFor(() =>
      expect(rowTexts(utils.container).join("\n")).not.toContain("全文搜索"),
    );
  });

  it("submits the query as typed when nothing is highlighted", async () => {
    const utils = renderBox(seedPools(seedBox()));
    await typeInto(utils, "harness:codex is:comment 部署");
    submit(utils.container);
    await waitFor(() =>
      expect(utils.where()).toEqual({
        pathname: "/projects/todou/search",
        search: { q: "harness:codex is:comment 部署" },
      }),
    );
  });

  it("completes a project's prefix from a word typed without the shift key", async () => {
    const utils = renderBox(seedPools(seedBox()));
    await typeInto(utils, "mi");
    await waitFor(() =>
      expect(rowTexts(utils.container)[0]).toContain("mirror/"),
    );
    // Above the search row, and still not chosen for the reader.
    expect(rowTexts(utils.container)[1]).toContain("Search for");
    const input = await utils.findByLabelText("Search this project");
    expect(input.getAttribute("aria-activedescendant")).toBeNull();
  });

  it("takes the completion on Tab and leaves the caret ready for a number", async () => {
    const client = seedPeek(seedPools(seedBox()));
    const utils = renderBox(client);
    const input = await typeInto(utils, "m");
    // `metadata:` shares this first letter (T-282). The box puts the app's
    // rows before the schema's, so the project ref leads and the key follows.
    await waitFor(() => expect(rowTexts(utils.container)[0]).toContain("M-"));
    expect(rowTexts(utils.container)[1]).toContain("metadata:");

    // Nothing is highlighted until the first ArrowDown, which lands on row
    // zero: the project ref.
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Tab" });
    // No trailing space: what follows a prefix is the number, and Tab must
    // leave the caret where it can be typed.
    await waitFor(() => expect(input.value).toBe("M-"));
    expect(input.selectionStart).toBe(2);
  });

  it("draws a project it completes with the project's icon, spelling first (T-743)", async () => {
    vi.stubGlobal("Image", LoadedImage);
    const utils = renderBox(seedPools(seedBox()));
    await typeInto(utils, "mi");
    await waitFor(() =>
      expect(rowTexts(utils.container)[0]).toContain("mirror/"),
    );
    const [row] = optionsOf(utils.container);
    expect(
      row?.querySelector("[data-slot=avatar] img")?.getAttribute("src"),
    ).toBe("/api/projects/2/icon?v=search-jump");
    expect(wordsOf(row)).toEqual(["mirror/", "Mirror"]);
  });

  it("offers the project's home first once its name is complete", async () => {
    vi.stubGlobal("Image", LoadedImage);
    const client = seedPeek(seedPools(seedBox()));
    const utils = renderBox(client);
    await typeInto(utils, "M-");
    await waitFor(() =>
      expect(rowTexts(utils.container)[0]).toContain("Mirror"),
    );
    const [home] = optionsOf(utils.container);
    expect(home?.getAttribute("href")).toBe("/projects/mirror");
    expect(home?.textContent).toContain("M-");
    expect(home?.querySelector("[data-jump-part][title]")?.textContent).toBe(
      "M-",
    );
    expect(home?.textContent).not.toMatch(/#comment-|comment by/);
    expect(home?.querySelector("[data-jump-byline]")).toBeNull();
    expect(home?.querySelector("img")?.getAttribute("src")).toBe(
      "/api/projects/2/icon?v=search-jump",
    );
    // Enter with nothing arrowed onto follows it: searching the literal
    // `M-` would only find text that happens to spell it.
    submit(utils.container);
    await waitFor(() =>
      expect(utils.where().pathname).toBe("/projects/mirror"),
    );
  });

  it("lists what the named project is working on, under its home row", async () => {
    const client = seedPeek(seedPools(seedBox()), PROJECT_PEEK);
    const utils = renderBox(client);
    await typeInto(utils, "mirror/");
    await waitFor(() =>
      expect(rowTexts(utils.container).join("\n")).toContain("卡 1"),
    );
    const texts = rowTexts(utils.container);
    expect(texts[0]).toContain("mirror/");
    expect(texts[1]).toContain("mirror/1");
    // Five cards at most, then the search row — the ten-row budget is
    // shared, not added to (T-268).
    expect(optionsOf(utils.container)).toHaveLength(2 + PROJECT_PEEK);
    expect(texts.at(-1)).toContain("Search for");
    const card = optionsOf(utils.container)[1] as Element;
    expect(card.getAttribute("href")).toBe("/projects/mirror/issues/1");
    expect(card.textContent).not.toMatch(/#comment-|comment by/);
    expect(card.querySelector("[data-jump-byline]")).toBeNull();
  });

  it("spells those cards the way the box is being typed in", async () => {
    // The same five cards, named by prefix instead of by slug: the row is
    // the reader's own keystrokes with the number filled in, so it neither
    // repeats the home row above it nor makes them retype the name.
    const client = seedPeek(seedPools(seedBox()), PROJECT_PEEK);
    const utils = renderBox(client);
    await typeInto(utils, "M-");
    await waitFor(() =>
      expect(rowTexts(utils.container).join("\n")).toContain("卡 1"),
    );
    const texts = rowTexts(utils.container);
    expect(texts[0]).toContain("M-");
    expect(texts[1]).toContain("M-1");
    expect(texts[1]).not.toContain("mirror/");
    expect(optionsOf(utils.container)[1]?.getAttribute("href")).toBe(
      "/projects/mirror/issues/1",
    );
  });

  it("keeps the panel within ten rows when a project has more open cards", async () => {
    const client = seedPeek(seedPools(seedBox()), 40);
    const utils = renderBox(client);
    await typeInto(utils, "mirror/");
    await waitFor(() =>
      expect(rowTexts(utils.container).join("\n")).toContain("卡 1"),
    );
    expect(optionsOf(utils.container).length).toBeLessThanOrEqual(11);
  });

  it("gives every peeked card's ref the longest one's width (T-879)", async () => {
    const client = seedPools(seedBox());
    client.setQueryData(
      recentOpenIssuesQuery("mirror", PROJECT_PEEK).queryKey,
      {
        items: [refItem(10, "卡 10"), refItem(9, "卡 9")],
        next_cursor: null,
      },
    );
    const utils = renderBox(client);
    await typeInto(utils, "mirror/");
    await waitFor(() =>
      expect(rowTexts(utils.container).join("\n")).toContain("卡 9"),
    );
    const tokens = optionsOf(utils.container)
      .slice(0, 3)
      .map((row) => row.querySelector<HTMLElement>("[data-jump-part]"));
    expect(tokens.map((token) => token?.textContent)).toEqual([
      "mirror/",
      "mirror/10",
      "mirror/9",
    ]);
    // `mirror/10` is nine characters. The home row names a project, not a
    // card, and keeps its own width.
    expect(tokens.map((token) => token?.style.minWidth)).toEqual([
      "",
      "9ch",
      "9ch",
    ]);
  });

  it("searches, rather than jumping, when the query is more than a name", async () => {
    const utils = renderBox(seedPeek(seedPools(seedBox())));
    await typeInto(utils, "M- 部署");
    submit(utils.container);
    await waitFor(() =>
      expect(utils.where()).toEqual({
        pathname: "/projects/todou/search",
        search: { q: "M- 部署" },
      }),
    );
  });

  it("keeps completing projects behind a qualifier, but offers no jump", async () => {
    // `hasQualifier` shuts the jump off, because following it would drop
    // the filter. Completion is the other path and stays open.
    const utils = renderBox(seedPeek(seedPools(seedBox())));
    await typeInto(utils, "label:kind:bug mi");
    await waitFor(() =>
      expect(rowTexts(utils.container).join("\n")).toContain("mirror/"),
    );
    expect(
      optionsOf(utils.container).some(
        (o) => o.getAttribute("href") === "/projects/mirror",
      ),
    ).toBe(false);
  });

  it("points an empty box at the search page rather than at an empty search", async () => {
    const utils = renderBox(seedPools(seedBox()));
    const input = await utils.findByLabelText("Search this project");
    input.focus();
    fireEvent.focusIn(input);
    await waitFor(() => expect(listboxOf(utils.container)).not.toBeNull());
    const [first] = optionsOf(utils.container);
    expect(first?.textContent).toContain("search page");
    expect(first?.textContent).not.toContain("Search for");
    // A blank query, not `?q=` — the page's own empty state is the syntax
    // help, and that is what this row is for.
    expect(first?.getAttribute("href")).toBe("/projects/todou/search");
  });

  it("paints the query behind the input, character for character", async () => {
    const utils = renderBox(seedPools(seedBox()));
    await typeInto(utils, "label:不存在 慢");
    const mirror = utils.container.querySelector("[aria-hidden] span");
    await waitFor(() => expect(mirror?.textContent).toBe("label:不存在 慢"));
    // The label does not exist in this project, and the mirror says so.
    expect(mirror?.querySelector('[data-verdict="invalid"]')?.textContent).toBe(
      "不存在",
    );
  });
});

/** The actual page route, including the return state its links carry. */
function renderCommentPage(
  client: QueryClient,
  q: string,
  items: SearchItem[] = [],
) {
  client.setQueryData(searchQuery("todou", { q }).queryKey, {
    items,
    has_more: false,
    diagnostics: [],
  });
  const rootRoute = createRootRoute();
  const authedRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: "authed",
    component: () => (
      <ReturnViewProvider viewerId={1}>
        <Outlet />
      </ReturnViewProvider>
    ),
  });
  const projectRoute = createRoute({
    getParentRoute: () => authedRoute,
    path: "projects/$slug",
  });
  const searchRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "search",
    validateSearch: searchPageSchema,
    component: SearchPageComponent,
  });
  const issueRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number",
  });
  const specRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number/spec",
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        projectRoute.addChildren([searchRoute, issueRoute, specRoute]),
      ]),
    ]),
    history: createMemoryHistory({
      initialEntries: [`/projects/todou/search?${new URLSearchParams({ q })}`],
    }),
  });
  return {
    ...render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
    router,
  };
}

/** Reject split, duplicated, hidden, or author-contaminated identity tokens. */
function expectCommentOffer(row: HTMLElement) {
  const token = within(row).getByText(COMMENT_SPELLED, { exact: true });
  expect(token.tagName).toBe("SPAN");
  expect(token.childNodes).toHaveLength(1);
  expect(token.firstChild?.nodeType).toBe(Node.TEXT_NODE);
  expect(token.closest("[hidden], [aria-hidden='true']")).toBeNull();
  expect(row.textContent?.split(COMMENT_SPELLED)).toHaveLength(2);
  const byline = row.querySelector("[data-jump-byline]");
  expect(byline?.textContent).toContain("Alice");
  expect(token.parentElement?.contains(byline ?? null)).toBe(false);
  expect(row.textContent).not.toContain("· by");
  expect(row.textContent).not.toContain("comment by");
  expect(row.textContent).not.toContain("#comment-1837");
  expect(within(row).getByText(COMMENT_TITLE)).toBeTruthy();
  expect(within(row).getByText("Next")).toBeTruthy();
  expect(row.getAttribute("href")).toBe(COMMENT_TARGET);
}

describe("search consumers · migrated comments (T-434)", () => {
  it.each(COMMENT_INPUTS)(
    "offers and clicks the final full target for %s through HTTP aliases",
    async (q) => {
      const client = seedSearchCommentContext(testQueryClient());
      const requested = installSearchCommentHTTP(refItem(30, COMMENT_TITLE));
      const view = renderBox(client);
      const input = await typeInto(view, q);
      const token = await view.findByText(COMMENT_SPELLED, { exact: true });
      const row = token.closest("a") as HTMLAnchorElement;
      expect(row.getAttribute("role")).toBe("option");
      expectCommentOffer(row);
      expect(input.getAttribute("aria-activedescendant")).toBeNull();
      expect(row.getAttribute("aria-selected")).toBe("false");
      expect(requested).toContain(
        q.startsWith("T-")
          ? "/projects/todou/issues/141/comments/1837"
          : "/projects/todou/comments/1837",
      );
      expect(
        requested.filter(
          (path) => path === "/projects/mirror/issues/30/comments/900",
        ),
      ).toHaveLength(1);
      expect(requested).not.toContain(
        "/projects/mirror/issues/30/comments/1837",
      );
      if (q.startsWith("#comment-")) {
        expect(
          client.getQueryData(commentLocationQuery("todou", 1837).queryKey),
        ).toMatchObject({
          slug: "mirror",
          issue_number: 30,
          comment: { id: 900 },
        });
        expect(
          client.getQueryData(commentRefQuery("mirror", 30, 900).queryKey),
        ).toBeUndefined();
      }
      fireEvent.click(row, { ctrlKey: true });
      expect(view.router.state.location.pathname).toBe("/");
      expect(listboxOf(view.container)).not.toBeNull();
      fireEvent.click(row, { button: 0 });
      await waitFor(() =>
        expect(view.router.state.location.href).toBe(COMMENT_TARGET),
      );
      expect(view.router.state.location.state).toMatchObject({
        todouReturn: { origin: SEARCH_ORIGIN },
      });
    },
  );

  it.each(COMMENT_INPUTS)(
    "Enter waits for the real destination promise for %s",
    async (q) => {
      const client = seedSearchCommentContext(testQueryClient());
      const response = deferred<Response>();
      const requested = installSearchCommentHTTP(
        refItem(30, COMMENT_TITLE),
        () => response.promise,
      );
      const view = renderBox(client);
      const input = await typeInto(view, q);
      await waitFor(() =>
        expect(requested).toContain("/projects/mirror/issues/30/comments/900"),
      );
      expect(input.getAttribute("aria-activedescendant")).toBeNull();
      const pending = view.getByRole("option", {
        name: "Looking up the card…",
      });
      expect(pending.tagName).toBe("DIV");
      expect(view.container.querySelector("a[href*='#comment-']")).toBeNull();
      expect(view.queryByText(COMMENT_TITLE)).toBeNull();
      expect(view.container.querySelector("[data-jump-byline]")).toBeNull();
      // A form submit is the browser's Enter default action. With no selected
      // row it must execute jumpDestinationPromise, not the ready-row shortcut.
      submit(view.container);
      await waitFor(() => expect(input.getAttribute("aria-busy")).toBe("true"));
      expect(view.router.state.location.pathname).toBe("/");
      const { at: _at, ...comment } = movedComment();
      response.resolve(searchJson(comment));
      await waitFor(() =>
        expect(view.router.state.location.href).toBe(COMMENT_TARGET),
      );
      expect(view.router.state.location.hash).toBe("comment-900");
      expect(view.router.state.location.state).toMatchObject({
        todouReturn: { origin: SEARCH_ORIGIN },
      });
      expect(
        requested.filter(
          (path) => path === "/projects/mirror/issues/30/comments/900",
        ),
      ).toHaveLength(1);
    },
  );

  it.each(COMMENT_INPUTS)(
    "SearchPage's banner displays and clicks the same final target for %s",
    async (q) => {
      const client = seedSearchCommentContext(testQueryClient());
      installSearchCommentHTTP(refItem(30, COMMENT_TITLE));
      const view = renderCommentPage(client, q);
      const token = await view.findByText(COMMENT_SPELLED, { exact: true });
      const row = token.closest("a") as HTMLAnchorElement;
      expectCommentOffer(row);
      fireEvent.click(row, { button: 0 });
      await waitFor(() =>
        expect(view.router.state.location.href).toBe(COMMENT_TARGET),
      );
      expect(view.router.state.location.state).toMatchObject({
        todouReturn: {
          origin: {
            userId: 1,
            target: { kind: "search", slug: "todou", search: { q } },
          },
        },
      });
    },
  );

  it.each(["null", "error", "parent mismatch", "ID mismatch"] as const)(
    "withholds both offers and searches on Enter after a %s comment",
    async (failure) => {
      const client = seedMovedComment(
        testQueryClient(),
        refItem(30, COMMENT_TITLE),
      );
      const query = commentRefQuery("todou", 141, 1837);
      const note = movedComment();
      if (failure === "null") client.setQueryData(query.queryKey, null);
      if (failure === "parent mismatch") {
        client.setQueryData<ResolvedCommentRef | null>(query.queryKey, () => ({
          ...note,
          at: { ...note.at, number: 31 },
        }));
      }
      if (failure === "ID mismatch") {
        client.setQueryData<ResolvedCommentRef | null>(query.queryKey, () => ({
          ...note,
          id: 901,
        }));
      }
      if (failure === "error") {
        client.removeQueries({ queryKey: query.queryKey });
        installSearchCommentHTTP(refItem(30, COMMENT_TITLE), () =>
          searchJson(
            { error: { code: "unavailable", message: "offline" } },
            500,
          ),
        );
      }
      const view = renderBox(client);
      const page = renderCommentPage(client, "T-141#comment-1837");
      await typeInto(view, "T-141#comment-1837");
      await page.findByText(/Nothing matched/);
      await waitFor(() =>
        expect(client.getQueryState(query.queryKey)?.status).toBe(
          failure === "error" ? "error" : "success",
        ),
      );
      for (const root of [view, page]) {
        expect(root.container.querySelector("a[href*='#comment-']")).toBeNull();
        expect(root.queryByText(COMMENT_TITLE)).toBeNull();
        expect(root.container.querySelector("[data-jump-byline]")).toBeNull();
      }
      submit(view.container);
      await waitFor(() =>
        expect(view.where()).toEqual({
          pathname: "/projects/todou/search",
          search: { q: "T-141#comment-1837" },
        }),
      );
      expect(view.router.state.location.hash).toBe("");
    },
  );

  it("withdraws both ready offers during invalidation, refusal, and recovery", async () => {
    const client = seedMovedComment(
      testQueryClient(),
      refItem(30, COMMENT_TITLE),
    );
    const response = deferred<Response>();
    installSearchCommentHTTP(
      refItem(30, COMMENT_TITLE),
      () => response.promise,
    );
    const view = renderBox(client);
    const page = renderCommentPage(client, "T-141#comment-1837");
    await typeInto(view, "T-141#comment-1837");
    await within(view.container).findByText(COMMENT_SPELLED, { exact: true });
    await within(page.container).findByText(COMMENT_SPELLED, { exact: true });
    const query = commentRefQuery("todou", 141, 1837);
    let refresh!: Promise<void>;
    act(() => {
      refresh = client.invalidateQueries({ queryKey: query.queryKey });
    });
    await waitFor(() => {
      for (const root of [view, page]) {
        expect(root.container.querySelector("a[href*='#comment-']")).toBeNull();
        expect(root.queryByText(COMMENT_TITLE)).toBeNull();
        expect(root.container.querySelector("[data-jump-byline]")).toBeNull();
      }
    });
    expect(
      view.getByRole("option", { name: "Looking up the card…" }).tagName,
    ).toBe("DIV");
    response.resolve(
      searchJson({ error: { code: "forbidden", message: "no" } }, 403),
    );
    await act(() => refresh);
    await waitFor(() => expect(client.getQueryData(query.queryKey)).toBeNull());
    for (const root of [view, page]) {
      expect(root.container.querySelector("a[href*='#comment-']")).toBeNull();
    }
    installSearchCommentHTTP(refItem(30, COMMENT_TITLE));
    await act(() => client.invalidateQueries({ queryKey: query.queryKey }));
    for (const root of [view, page]) {
      const token = await within(root.container).findByText(COMMENT_SPELLED, {
        exact: true,
      });
      expectCommentOffer(token.closest("a") as HTMLAnchorElement);
    }
  });

  it.each(["refused", "moved again"] as const)(
    "reconfirms a selected comment invalidated in the submit task: %s",
    async (outcome) => {
      const client = seedMovedComment(
        testQueryClient(),
        refItem(30, COMMENT_TITLE),
      );
      const view = renderBox(client);
      const input = await typeInto(view, "T-141#comment-1837");
      const token = await view.findByText(COMMENT_SPELLED, { exact: true });
      const row = token.closest("a") as HTMLAnchorElement;
      fireEvent.keyDown(input, { key: "ArrowDown" });
      expect(row.getAttribute("aria-selected")).toBe("true");
      expect(input.getAttribute("aria-activedescendant")).toBe(row.id);

      const response = deferred<Response>();
      const requested = installSearchCommentHTTP(
        refItem(31, "Moved once more"),
        () => response.promise,
        901,
      );
      const visited: string[] = [];
      const unsubscribe = view.router.subscribe("onResolved", () => {
        visited.push(view.router.state.location.href);
      });
      act(() => {
        void client.invalidateQueries({
          queryKey: commentRefQuery("todou", 141, 1837).queryKey,
          refetchType: "none",
        });
        void client.invalidateQueries({
          queryKey: issueRefQuery("todou", 141).queryKey,
          refetchType: "none",
        });
        // Deliberately submit before React can remove the selected ready row.
        expect(row.getAttribute("href")).toBe(COMMENT_TARGET);
        expect(row.getAttribute("aria-selected")).toBe("true");
        submit(view.container);
      });
      await waitFor(() => expect(input.getAttribute("aria-busy")).toBe("true"));
      await waitFor(() =>
        expect(requested).toContain("/projects/mirror/issues/31/comments/901"),
      );
      expect(view.router.state.location.pathname).toBe("/");
      expect(visited).not.toContain(COMMENT_TARGET);

      const { at: _at, ...comment } = movedComment();
      response.resolve(
        outcome === "refused"
          ? searchJson({ error: { code: "forbidden", message: "no" } }, 403)
          : searchJson({ ...comment, id: 901 }),
      );
      if (outcome === "refused") {
        await waitFor(() =>
          expect(view.where()).toEqual({
            pathname: "/projects/todou/search",
            search: { q: "T-141#comment-1837" },
          }),
        );
        expect(view.router.state.location.hash).toBe("");
      } else {
        await waitFor(() =>
          expect(view.router.state.location.href).toBe(
            "/projects/mirror/issues/31#comment-901",
          ),
        );
        expect(view.router.state.location.state).toMatchObject({
          todouReturn: { origin: SEARCH_ORIGIN },
        });
      }
      expect(visited).not.toContain(COMMENT_TARGET);
      unsubscribe();
    },
  );

  it("searches when Enter follows an already cached background comment error", async () => {
    const client = seedMovedComment(
      testQueryClient(),
      refItem(30, COMMENT_TITLE),
    );
    const view = renderBox(client);
    await typeInto(view, "T-141#comment-1837");
    await view.findByText(COMMENT_SPELLED, { exact: true });
    installSearchCommentHTTP(refItem(30, COMMENT_TITLE), () =>
      searchJson({ error: { code: "unavailable", message: "offline" } }, 500),
    );
    const query = commentRefQuery("todou", 141, 1837);
    await act(() => client.invalidateQueries({ queryKey: query.queryKey }));
    await waitFor(() => {
      expect(client.getQueryState(query.queryKey)?.status).toBe("error");
      expect(client.getQueryState(query.queryKey)?.fetchStatus).toBe("idle");
      expect(view.queryByText(COMMENT_SPELLED, { exact: true })).toBeNull();
    });
    // TanStack retains the old successful data after a background error.
    expect(client.getQueryData(query.queryKey)).toMatchObject({
      id: 900,
      at: { slug: "mirror", number: 30, commentId: 900 },
    });
    expect(view.container.querySelector("a[href*='#comment-']")).toBeNull();
    expect(view.router.state.location.pathname).toBe("/");
    // Only now press Enter: this cannot pass merely by joining the failed request.
    submit(view.container);
    await waitFor(() =>
      expect(view.where()).toEqual({
        pathname: "/projects/todou/search",
        search: { q: "T-141#comment-1837" },
      }),
    );
    expect(view.router.state.location.hash).toBe("");
  });
});

describe("search hits · comment identity (T-434)", () => {
  it("labels each comment ID while preserving snippets, hidden flags, grouping, and other hit kinds", async () => {
    const client = seedJumpContext(testQueryClient());
    const getComment = vi.spyOn(api, "getComment");
    const locateComment = vi.spyOn(api, "locateComment");
    const items = [
      hit({ snippet: { text: "Title match", ranges: [[0, 5]] } }),
      hit({ field: "body", snippet: { text: "Body match", ranges: [[0, 4]] } }),
      hit({
        kind: "comment",
        field: "body",
        comment_id: 88,
        snippet: { text: "Visible match", ranges: [[0, 7]] },
      }),
      hit({
        kind: "comment",
        field: "body",
        comment_id: 89,
        hidden: true,
        snippet: { text: "Hidden match", ranges: [[0, 6]] },
      }),
      hit({
        kind: "comment",
        field: "body",
        snippet: { text: "Legacy match", ranges: [] },
      }),
      hit({
        kind: "spec",
        spec_path: "design.md",
        field: "body",
        snippet: { text: "Spec match", ranges: [[0, 4]] },
      }),
      hit({
        kind: "spec",
        issue: { number: 99, title: "Other card", body_preview: null, status },
        field: "body",
        snippet: { text: "Legacy spec", ranges: [] },
      }),
    ];
    const view = renderCommentPage(client, "match", items);
    await view.findByText("#comment-88", { exact: true });
    const cases = [
      ["title", "/projects/todou/issues/141", "Title match", "Title", false],
      ["body", "/projects/todou/issues/141", "Body match", "Body", false],
      [
        "#comment-88",
        "/projects/todou/issues/141#comment-88",
        "Visible match",
        "Visible",
        false,
      ],
      [
        "#comment-89",
        "/projects/todou/issues/141#comment-89",
        "Hidden match",
        "Hidden",
        true,
      ],
      ["comment", "/projects/todou/issues/141", "Legacy match", null, false],
      [
        "design.md",
        "/projects/todou/issues/141/spec?file=design.md",
        "Spec match",
        "Spec",
        false,
      ],
      ["spec", "/projects/todou/issues/99/spec", "Legacy spec", null, false],
    ] as const;
    for (const [label, href, snippet, mark, hidden] of cases) {
      const row = view
        .getByText(label, { exact: true })
        .closest("a") as HTMLAnchorElement;
      expect(row.firstElementChild?.textContent).toBe(label);
      expect(row.getAttribute("href")).toBe(href);
      expect(row.textContent).toContain(snippet);
      expect(row.querySelector("mark")?.textContent ?? null).toBe(mark);
      expect(
        row.querySelector("[data-testid='hit-hidden-badge']") !== null,
      ).toBe(hidden);
      if (!label.startsWith("#comment-")) {
        expect(row.textContent).not.toMatch(/#comment-|comment by/);
        expect(row.querySelector("[data-jump-byline]")).toBeNull();
      }
    }
    expect(view.getAllByText("全文搜索", { exact: true })).toHaveLength(1);
    expect(view.getAllByText("Next", { exact: true })).toHaveLength(2);
    expect(view.queryByText("#comment-null")).toBeNull();
    expect(getComment).not.toHaveBeenCalled();
    expect(locateComment).not.toHaveBeenCalled();
    fireEvent.click(
      view.getByText("#comment-88").closest("a") as HTMLAnchorElement,
    );
    await waitFor(() =>
      expect(view.router.state.location.href).toBe(
        "/projects/todou/issues/141#comment-88",
      ),
    );
    expect(view.router.state.location.state).toMatchObject({
      todouReturn: {
        origin: {
          target: { kind: "search", slug: "todou", search: { q: "match" } },
        },
      },
    });
  });
});

describe("correctedQuery", () => {
  it("puts the suggestion where the diagnosed value was", () => {
    expect(
      correctedQuery("deploy state:opne", {
        key: "state",
        value: "opne",
        suggestion: "open",
      }),
    ).toBe("deploy state:open");
  });

  it("has nothing to correct in a diagnostic about a whole expression", () => {
    expect(
      correctedQuery("label:a", {
        key: "label",
        value: null,
        suggestion: "kind:bug",
      }),
    ).toBeNull();
  });

  it("has nothing to correct when the query does not spell the value", () => {
    expect(
      correctedQuery("state:closed", {
        key: "state",
        value: "opne",
        suggestion: "open",
      }),
    ).toBeNull();
    // The right value under another key is not the one diagnosed.
    expect(
      correctedQuery("label:opne", {
        key: "state",
        value: "opne",
        suggestion: "open",
      }),
    ).toBeNull();
  });

  it("quotes a suggestion that would otherwise split", () => {
    expect(
      correctedQuery("status:Progres 慢", {
        key: "status",
        value: "Progres",
        suggestion: "In Progress",
      }),
    ).toBe('status:"In Progress" 慢');
    expect(
      correctedQuery('-status:"In Progres",Next', {
        key: "status",
        value: "In Progres",
        suggestion: "In Progress",
      }),
    ).toBe('-status:"In Progress",Next');
  });
});

describe("the results page · layout (T-796)", () => {
  it("is headed Search and holds the query in its own box", async () => {
    const utils = renderPage(
      { items: [hit()], has_more: false },
      { q: "全文" },
    );
    const heading = await utils.findByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("Search");
    const input = utils.getByLabelText(
      "Search this project",
    ) as HTMLInputElement;
    expect(input.value).toBe("全文");
  });

  it("takes the box up when `?q=` changes underneath it", async () => {
    const utils = renderPage({ items: [], has_more: false }, { q: "alpha" });
    const input = (await utils.findByLabelText(
      "Search this project",
    )) as HTMLInputElement;
    expect(input.value).toBe("alpha");
    await act(async () => {
      await utils.router.navigate({
        to: "/projects/$slug/search",
        params: { slug: "todou" },
        search: { q: "beta" },
      });
    });
    await waitFor(() => expect(input.value).toBe("beta"));
  });

  it("links a suggestion to the corrected query, and leaves one it cannot place as text", async () => {
    const utils = renderPage(
      {
        items: [],
        has_more: false,
        diagnostics: [
          {
            severity: "error",
            key: "state",
            value: "opne",
            message: '"opne" is not a state (open, closed)',
            suggestion: "open",
          },
          {
            severity: "error",
            key: "label",
            value: null,
            message: "too many labels",
            suggestion: "kind:bug",
          },
        ],
      },
      { q: "部署 state:opne", in: "comments" },
    );
    const open = await utils.findByText("open", { selector: "code" });
    const link = open.closest("a") as HTMLAnchorElement;
    expect(link).not.toBeNull();
    expect(utils.getByText("kind:bug", { selector: "code" }).closest("a")).toBe(
      null,
    );
    fireEvent.click(link);
    // The same page, every other parameter as it was.
    await waitFor(() =>
      expect(utils.where()).toEqual({
        pathname: "/projects/todou/search",
        search: { q: "部署 state:open", in: "comments" },
      }),
    );
  });

  it("marks the box invalid and lets an error say why nothing matched", async () => {
    const utils = renderPage(
      {
        items: [],
        has_more: false,
        diagnostics: [
          {
            severity: "error",
            key: "state",
            value: "opne",
            message: '"opne" is not a state (open, closed)',
            suggestion: "open",
          },
        ],
      },
      { q: "state:opne" },
    );
    const message = await utils.findByText(/is not a state/);
    const input = utils.getByLabelText("Search this project");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const describedBy = document.getElementById(
      input.getAttribute("aria-describedby") ?? "",
    );
    expect(describedBy?.contains(message)).toBe(true);
    await utils.findByText("Nothing matched");
    expect(utils.queryByText(/not searchable/)).toBeNull();
  });

  it("says what is never searchable when a clean query matches nothing", async () => {
    const utils = renderPage({ items: [], has_more: false }, { q: "部署" });
    await utils.findByText("Nothing matched");
    utils.getByText(
      "Trashed cards, and every spec version but the newest, are not searchable.",
    );
    expect(
      utils.getByLabelText("Search this project").hasAttribute("aria-invalid"),
    ).toBe(false);
  });

  it("draws no empty state under a jump to the card the query names", async () => {
    const utils = renderPage({ items: [], has_more: false }, { q: "T-141" });
    utils.client.setQueryData(
      issueRefQuery("todou", 141).queryKey,
      refItem(141, "全文搜索"),
    );
    await utils.findByTitle("T-141");
    expect(utils.queryByText("Nothing matched")).toBeNull();
  });

  it("offers no range before anything is asked", async () => {
    const utils = renderPage({ items: [], has_more: false }, { q: "" });
    await utils.findByText("harness:codex");
    expect(utils.queryByRole("group", { name: "Search in" })).toBeNull();
  });

  it("presses no toggle for all three, and only the one asked for", async () => {
    const all = renderPage({ items: [hit()], has_more: false }, { q: "部署" });
    const group = await all.findByRole("group", { name: "Search in" });
    expect(
      within(group)
        .getAllByRole("button")
        .map((b) => [b.textContent, b.getAttribute("aria-pressed")]),
    ).toEqual([
      ["Issues", "false"],
      ["Comments", "false"],
      ["Specs", "false"],
    ]);
    all.unmount();

    const one = renderPage(
      { items: [hit()], has_more: false },
      { q: "部署 is:comment" },
    );
    const narrowed = await one.findByRole("group", { name: "Search in" });
    expect(
      within(narrowed)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-pressed")),
    ).toEqual(["false", "true", "false"]);
  });

  it("counts hits beside the range, and says nothing of none", async () => {
    const some = renderPage({ items: [hit()], has_more: true }, { q: "部署" });
    const count = await some.findByText("1+ hits");
    const group = some.getByRole("group", { name: "Search in" });
    expect(count.parentElement).toBe(group.parentElement);
    some.unmount();

    const none = renderPage({ items: [], has_more: false }, { q: "部署" });
    await none.findByText("Nothing matched");
    expect(none.queryByText(/\bhits?\b/)).toBeNull();
  });

  it("marks a title hit in the card's own row, which keeps its place", async () => {
    const title = "全文  搜索功能";
    const { client, params } = seeded({
      items: [
        hit({
          issue: { number: 141, title, body_preview: null, status },
          snippet: { text: "全文 搜索功能", ranges: [[3, 5]] },
        }),
        hit({
          issue: { number: 141, title, body_preview: null, status },
          kind: "comment",
          comment_id: 88,
          field: "body",
          snippet: { text: "实测搜索", ranges: [[2, 4]] },
        }),
      ],
      has_more: false,
    });
    const { container, findByText } = renderWithProviders(
      <SearchResults slug="todou" search={params} />,
      client,
    );
    await findByText("#comment-88");
    const first = container.querySelector(
      'li > a[href="/projects/todou/issues/141"]',
    ) as HTMLElement;
    expect(first.querySelector("mark")?.textContent).toBe("搜索");
    expect(first.textContent).toContain("全文 搜索功能");
    // The id the title hit's own row had (T-407), on the row it now lives in.
    expect(first.parentElement?.getAttribute("data-return-id")).toBe(
      "141:issue:title",
    );
    // One row for the card, one for the comment; no row repeats the title.
    expect(container.querySelectorAll("[data-return-id]")).toHaveLength(2);
    // The card's ref and the comment's location label, both monospace (T-757).
    const [ref, where] = [...container.querySelectorAll("li > a")].map(
      (a) =>
        a.querySelector(".todou-search-hit-meta, .todou-issue-ref") as Element,
    );
    expect(ref.textContent).toBe("T-141");
    expect(look.on(ref)).toMatchObject(
      look.words("font-mono text-ui leading-4.5"),
    );
    expect(where.textContent).toBe("#comment-88");
    expect(look.on(where)).toMatchObject(look.words("font-mono text-ui-sm"));
  });

  it("keeps a windowed title hit on a row of its own", async () => {
    const title = `${"长".repeat(100)} 搜索 ${"尾".repeat(40)}`;
    const { client, params } = seeded({
      items: [
        hit({
          issue: { number: 141, title, body_preview: null, status },
          snippet: {
            text: `…${"长".repeat(60)} 搜索 ${"尾".repeat(40)}`,
            ranges: [[62, 64]],
          },
        }),
      ],
      has_more: false,
    });
    const { container, findByText } = renderWithProviders(
      <SearchResults slug="todou" search={params} />,
      client,
    );
    await findByText("title");
    const first = container.querySelector(
      'li > a[href="/projects/todou/issues/141"]',
    ) as HTMLElement;
    expect(first.textContent).toContain(title);
    expect(first.querySelector("mark")).toBeNull();
    expect(first.parentElement?.hasAttribute("data-return-id")).toBe(false);
    expect(
      container.querySelector('[data-return-id="141:issue:title"] mark')
        ?.textContent,
    ).toBe("搜索");
  });
});

describe("the syntax help", () => {
  it("gives every key an example that parses as one qualifier of it, with nothing to diagnose", () => {
    expect(Object.keys(SYNTAX)).toEqual([...SEARCH_SCHEMA.keys]);
    for (const key of SEARCH_SCHEMA.keys) {
      const [example] = SYNTAX[key];
      const parts = parseQuery(SEARCH_SCHEMA, example);
      expect(parts, example).toHaveLength(1);
      expect(parts[0], example).toMatchObject({ kind: "filter", key });
      expect(diagnoseQuery(SEARCH_SCHEMA, parts), example).toEqual([]);
    }
  });
});

describe("SearchBox · todou's own rows on QueryBox (T-796)", () => {
  it("finishes a project's prefix on Enter and stays in the box", async () => {
    const utils = renderBox(seedPools(seedBox()));
    const input = await typeInto(utils, "m");
    await waitFor(() => expect(rowTexts(utils.container)[0]).toContain("M-"));

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(input.value).toBe("M-"));
    expect(input.selectionStart).toBe(2);
    expect(utils.where().pathname).toBe("/");
    // Still being written, so the panel stays open on what it now names.
    expect(listboxOf(utils.container)).not.toBeNull();
  });

  it("finishes a project's prefix on a click too, without submitting", async () => {
    const utils = renderBox(seedPools(seedBox()));
    const input = await typeInto(utils, "m");
    const row = await waitFor(() => {
      const found = optionsOf(utils.container).find(
        (o) => wordsOf(o)[0] === "M-",
      );
      expect(found).toBeDefined();
      return found as HTMLElement;
    });
    fireEvent.click(row);
    await waitFor(() => expect(input.value).toBe("M-"));
    expect(utils.where().pathname).toBe("/");
  });

  it("follows a plain click on a jump the way Enter does, and leaves a modified one to the browser", async () => {
    const client = seedBox();
    client.setQueryData(
      issueRefQuery("todou", 141).queryKey,
      refItem(141, "全文搜索"),
    );
    const utils = renderBox(client);
    const input = await typeInto(utils, "T-141");
    const card = await waitFor(() => {
      const found = listboxOf(utils.container)?.querySelector(
        'a[href="/projects/todou/issues/141"]',
      );
      expect(found).not.toBeNull();
      return found as HTMLAnchorElement;
    });

    fireEvent.click(card, { metaKey: true });
    expect(utils.where().pathname).toBe("/");
    expect(listboxOf(utils.container)).not.toBeNull();
    expect(input.value).toBe("T-141");

    fireEvent.click(card);
    await waitFor(() =>
      expect(utils.where().pathname).toBe("/projects/todou/issues/141"),
    );
  });

  it("empties itself once a jump has taken the reader to a card", async () => {
    const client = seedBox();
    client.setQueryData(
      issueRefQuery("todou", 141).queryKey,
      refItem(141, "全文搜索"),
    );
    const utils = renderBox(client);
    await typeInto(utils, "T-141");
    submit(utils.container);
    await waitFor(() =>
      expect(utils.where().pathname).toBe("/projects/todou/issues/141"),
    );
    await waitFor(() =>
      expect(
        (utils.getByLabelText("Search this project") as HTMLInputElement).value,
      ).toBe(""),
    );
  });

  it("draws labels as chips and statuses as pills, with no tag in front", async () => {
    const utils = renderBox(seedPools(seedBox()));
    const input = await typeInto(utils, "label:");
    input.setSelectionRange(6, 6);
    fireEvent.select(input);
    await waitFor(() =>
      expect(rowTexts(utils.container)[0]).toContain("area:web"),
    );
    const [web] = optionsOf(utils.container);
    expect(web?.querySelector("svg")).toBeNull();
    expect(
      web?.querySelector(".font-mono, .todou-issue-ref, .todou-issue-ref-face"),
    ).toBeNull();

    fireEvent.change(input, { target: { value: "status:" } });
    input.setSelectionRange(7, 7);
    fireEvent.select(input);
    await waitFor(() => expect(rowTexts(utils.container)[0]).toBe("Next"));
    const [next] = optionsOf(utils.container);
    expect(next?.querySelectorAll("svg")).toHaveLength(1);
    expect(glyphOf(next)).not.toBeNull();
  });

  it("offers `@me` once, as the viewer, and a member with their avatar", async () => {
    const client = seedPools(seedBox());
    client.setQueryData(meQuery.queryKey, {
      id: 1,
      login: "alice",
      display_name: "Alice",
      kind: "human",
      avatar_url: null,
      owner: null,
      email: null,
      is_instance_admin: false,
      created_at: "2026-01-01T00:00:00Z",
    });
    const utils = renderBox(client);
    const input = await typeInto(utils, "assignee:");
    input.setSelectionRange(9, 9);
    fireEvent.select(input);
    const mine = () =>
      optionsOf(utils.container).filter((o) => o.textContent?.includes("@me"));
    await waitFor(() => expect(mine()).toHaveLength(1));
    // Drawn as the viewer: their avatar, and their name beside `@me`.
    const [me] = mine();
    expect(me?.querySelector('[data-slot="avatar"]')?.textContent).toBe("A");
    expect(me?.textContent).toContain("Alice");

    fireEvent.change(input, { target: { value: "assignee:al" } });
    input.setSelectionRange(11, 11);
    fireEvent.select(input);
    await waitFor(() =>
      expect(rowTexts(utils.container)[0]).toContain("alice"),
    );
    const alice = optionsOf(utils.container)[0];
    expect(alice?.querySelector('[data-slot="avatar"]')?.textContent).toBe("A");
    expect(alice?.textContent).toContain("Alice");
  });

  // The column centres what it holds and sizes an avatar with its badge
  // together. A bot hung beside the avatar needed padding that pulled every
  // avatar 3px off the column and still left the bot 3px from the login
  // (T-893).
  it("puts a member's avatar straight in the icon column, an agent's a hexagon that says so", async () => {
    const client = seedPools(seedBox());
    client.setQueryData(membersQuery("todou").queryKey, [
      ...(client.getQueryData(membersQuery("todou").queryKey) ?? []),
      {
        user: {
          id: 2,
          login: "bot-one",
          display_name: "Bot One",
          kind: "machine",
          avatar_url: null,
          owner: null,
        },
        role: "writer",
        created_at: "2026-01-01T00:00:00.000Z",
      },
    ]);
    const utils = renderBox(client);
    const input = await typeInto(utils, "assignee:");
    input.setSelectionRange(9, 9);
    fireEvent.select(input);
    const row = (login: string) =>
      optionsOf(utils.container).find((o) => o.textContent?.includes(login));
    await waitFor(() => expect(row("bot-one")).toBeDefined());

    for (const login of ["alice", "bot-one"]) {
      const avatar = row(login)?.querySelector('[data-slot="avatar"]');
      expect(avatar?.parentElement?.dataset.slot).toBe("query-value-leading");
    }
    const avatarOf = (login: string) =>
      row(login)?.querySelector('[data-slot="avatar"]') as HTMLElement;
    expect(partOf(avatarOf("bot-one"), "avatar").shape).toBe("hexagon");
    expect(partOf(avatarOf("alice"), "avatar").shape).toBe("circle");
    // The word for the shape stays in the column, which is hidden whole.
    expect(within(avatarOf("bot-one")).getByLabelText("agent")).toBeTruthy();
    expect(within(avatarOf("alice")).queryByLabelText("agent")).toBeNull();
  });

  it("reads the history a reader kept before the box moved to QueryBox", async () => {
    localStorage.setItem(
      "todou:search-history:v1:1",
      JSON.stringify({
        todou: [{ q: "label:kind:bug", t: Date.now() - 60_000 }],
      }),
    );
    const client = seedBox();
    client.setQueryData(meQuery.queryKey, {
      id: 1,
      login: "alice",
      display_name: "Alice",
      kind: "human",
      avatar_url: null,
      owner: null,
      email: null,
      is_instance_admin: false,
      created_at: "2026-01-01T00:00:00Z",
    });
    const utils = renderBox(client);
    const input = (await utils.findByLabelText(
      "Search this project",
    )) as HTMLInputElement;
    input.focus();
    fireEvent.focusIn(input);
    await waitFor(() =>
      expect(rowTexts(utils.container)[0]).toBe("label:kind:bug"),
    );
  });

  it("shows `/` on an empty box nobody is in, and names the shortcut", async () => {
    const utils = renderBox(seedBox());
    const input = (await utils.findByLabelText(
      "Search this project",
    )) as HTMLInputElement;
    expect(input.getAttribute("aria-keyshortcuts")).toBe("/");
    const kbd = () => utils.container.querySelector("kbd");
    expect(kbd()?.textContent).toBe("/");
    expect(kbd()?.getAttribute("aria-hidden")).toBe("true");

    input.focus();
    fireEvent.focusIn(input);
    await waitFor(() => expect(kbd()).toBeNull());
    fireEvent.blur(input);
    await waitFor(() => expect(kbd()).not.toBeNull());
    fireEvent.change(input, { target: { value: "x" } });
    await waitFor(() => expect(kbd()).toBeNull());
  });
});

describe("the search page's box after a submit", () => {
  it("keeps its panel shut over the results it just asked for", async () => {
    vi.spyOn(api, "search").mockResolvedValue({
      diagnostics: [],
      items: [hit()],
      has_more: false,
    });
    const utils = renderPage({ items: [], has_more: false }, { q: "alpha" });
    const input = (await utils.findByLabelText(
      "Search this project",
    )) as HTMLInputElement;
    input.focus();
    fireEvent.focusIn(input);
    fireEvent.change(input, { target: { value: "全文搜索" } });
    await waitFor(() => expect(listboxOf(utils.container)).not.toBeNull());

    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(utils.where().search).toEqual({ q: "全文搜索" }),
    );
    await utils.findByText("1 hit");
    expect(document.activeElement).toBe(input);
    expect(listboxOf(utils.container)).toBeNull();
  });

  it("arrives from another page with the query in it, unfocused and shut", async () => {
    const utils = renderPage(
      { items: [hit()], has_more: false },
      { q: "全文" },
    );
    const input = (await utils.findByLabelText(
      "Search this project",
    )) as HTMLInputElement;
    await utils.findByText("1 hit");
    expect(input.value).toBe("全文");
    expect(document.activeElement).not.toBe(input);
    expect(listboxOf(utils.container)).toBeNull();
  });
});
